import { validConversationId } from './agents.ts';
import type { AgentProvider } from './agents.ts';
import type { MailBridgeSnapshot, MailWorkInput, MailWorkTurn, MailWorkReview } from './mail-bridge-types.ts';

export interface TimelineMail {
  subject: string;
  messageId: string;
  conversationId: string | null;
  folder: string;
  preview: string | null;
  attachments: string[];
  inReplyTo: string | null;
  dispatch: string | null;
}

export interface WorkflowEvent {
  id: string;
  at: number;
  end?: number;
  kind: 'work' | 'input' | 'delivery' | 'inbound' | 'outbound' | 'handoff' | 'activity';
  mode: 'manual' | 'auto' | 'unknown';
  input?: MailWorkInput['kind'];
  receipt?: MailWorkInput['receipt'];
  promptRef?: string;
  sentAt?: number;
  agent?: AgentProvider;
  session?: string;
  sessionTitle?: string;
  label: string;
  detail?: string;
  failed?: boolean;
  mail?: TimelineMail;
  origins?: string[];
  follows?: string;
}

export interface WorkflowTask {
  id: string;
  kind: 'all' | 'review' | 'thread' | 'direction' | 'session';
  title: string;
  events: WorkflowEvent[];
  status: string;
  statusAt?: number;
  codex: Set<string>;
  antigravity: Set<string>;
}

type Source = Pick<MailBridgeSnapshot, 'workflow' | 'sentHistory' | 'audits' | 'threads'> &
  { auth?: { address: string } };
const minute = 60_000;
const pendingReceipt = new Set(['submitting', 'queued', 'needs_resume', 'resume_ended', 'await_receipt']);

function group(id: string, kind: WorkflowTask['kind'], title: string): WorkflowTask {
  return { id, kind, title, status: '', events: [], codex: new Set(), antigravity: new Set() };
}

function normalSubject(text: string) {
  return text.replace(/^(?:(?:re|fw|fwd|回复|答复|转发)\s*[:：]\s*)+/i, '').trim();
}

const statusNames: Record<string, string> = {
  wait_codex: '等待 Codex 空闲', wait_agy: '等待 agy 处理完毕', ready: '等待交给 Codex',
  submitting: '已发起交接', turn_error: 'Codex 本轮出错', queued: '已排入 Codex 队列', accepted: 'Codex 已接收交接',
  turn_completed: 'Codex 已完成本轮', await_receipt: '等待交接服务回执',
  needs_resume: '等待恢复 Codex 会话', resume_ended: '等待核对 Codex 回执',
  cli_error: 'Codex 投递失败', check_error: '交接检查异常', listener_error: '交接监听异常',
};

function reviewStatus(review: MailWorkReview, step: number, task: WorkflowTask) {
  const state = review.state;
  const last = task.events.filter(e => e.kind === 'handoff').at(-1);
  const receipt = review.handoffs.filter(e => e.step === step).at(-1);
  const current = review.step === step;
  if (current && review.phase === 'complete') return '审阅完成';
  if (current && review.phase === 'paused') return '已暂停';
  const receivedAt = receipt?.receivedAt;
  if (receipt && receivedAt && pendingReceipt.has(receipt.status) &&
      !task.events.some(e => e.mail && e.at > Math.max(receipt.at, receivedAt))) {
    task.statusAt = receivedAt;
    return 'Codex 已接收交接';
  }
  if (state && state.step === review.step && (state.handoffStep || state.step) === step &&
      state.phase === review.phase && state.pending === review.pending &&
      state.at >= Math.max(last?.at ?? 0, ...task.events.filter(e => e.mail).map(e => e.at))) {
    task.statusAt = state.at;
    if (state.decision === 'wait_agy' && state.agy === 'RUN_STATE_RUNNING') return 'agy 处理中 · 待交接';
    if (statusNames[state.decision]) return statusNames[state.decision];
  }
  if (last) {
    task.statusAt = last.at;
    return last.label;
  }
  if (!current) return '';
  return review.pending ? '等待处理回信' : '等待回信';
}

function workEvents(turn: MailWorkTurn): WorkflowEvent[] {
  const at = turn.handoff?.at || turn.start || turn.end || turn.observed;
  const id = 'work:' + turn.taskId + ':' + turn.turnId;
  const target = turn.agent === 'codex' ? 'Codex' : 'agy';
  const labels = {
    direct: '我 → ' + target, edit: '我 → ' + target + ' · 编辑重发', scheduled: '定时任务',
    agent: 'Codex → agy · 已送达', agentReply: '已生成协作回复', mail: '邮件 → agy', queued: '队列消息',
  };
  const states = { pending: '待投递', recorded: '已提交', received: '已进入会话', read: '已读' };
  const events: WorkflowEvent[] = (turn.inputs ?? []).map((input, index) => {
    const receipt = input.receipt;
    const pending = receipt?.status === 'pending' || receipt?.status === 'recorded';
    return {
      id: receipt ? 'agent:' + turn.taskId + ':' + receipt.id : id + ':input:' + index,
      at: input.at, sentAt: input.sentAt, receipt, agent: turn.agent, session: turn.taskId, sessionTitle: turn.title,
      kind: input.kind === 'agent' ? (pending ? 'handoff' : 'delivery') : input.kind === 'agentReply' ? 'activity' : 'input',
      input: input.kind, promptRef: input.promptRef,
      mode: input.kind === 'direct' || input.kind === 'edit' ? 'manual' : input.kind === 'queued' ? 'unknown' : 'auto',
      label: receipt ? 'Codex → agy · ' + states[receipt.status] : labels[input.kind], detail: input.summary,
    };
  });
  if (turn.handoff || !events.length) events.push({
    id, at, end: turn.end, mode: turn.handoff ? 'auto' : 'unknown',
    agent: turn.agent, session: turn.taskId, sessionTitle: turn.title, kind: turn.handoff ? 'delivery' : 'work', promptRef: turn.promptRef,
    label: turn.handoff ? 'agy → Codex · 已送达' : turn.title || '未命名会话', detail: turn.summary,
  });
  return events;
}

function mailEvents(s: Source): WorkflowEvent[] {
  const registry = new Map(s.threads.map(t => [t.messageId, t]));
  const events: WorkflowEvent[] = [];
  for (const item of s.sentHistory) {
    const thread = registry.get(item.messageId);
    const at = Date.parse(item.ts) || Date.parse(thread?.sentAt || '') || 0;
    const id = 'out:' + (item.messageId || at + ':' + events.length);
    events.push({
      id, at, kind: 'outbound', failed: !item.ok,
      mode: item.source === 'wnc-ui' ? 'manual' : ['dyim-review', 'agent-skill'].includes(item.source) ? 'auto' : 'unknown',
      label: !item.ok ? '发信失败' : item.verified ? '发信 · 已核实送达' : '发信 · 已发送',
      mail: {
        subject: item.subject, conversationId: item.conversationId || thread?.conversationId || null,
        messageId: item.messageId, folder: item.folder, preview: item.bodyPreview,
        inReplyTo: item.inReplyTo || thread?.inReplyTo || null, dispatch: null,
        attachments: item.attachments.map(a => a.filename),
      },
    });
  }
  const dispatchLabels: Record<string, string> = {
    sent_to_agy: '已交给 agy', supplement: '已向 agy 补充要求', earlier_step: '补充先前任务',
    already_dispatched: '已处理过', empty_reply: '空回信', pause: '暂停', resume: '恢复', skip: '跳过',
  };
  for (const item of s.audits) {
    const thread = registry.get(item.messageId);
    const at = Date.parse(item.ts) || 0;
    const label = dispatchLabels[item.event ?? ''] ||
      (['send_message', 'send_message_as_user', 'new_conversation'].includes(item.mode) ? '已分发到 agy' : '已记录');
    events.push({
      id: 'in:' + (item.messageId || item.folder + ':' + item.uid + ':' + at),
      mode: item.from && item.from.trim().toLowerCase() === s.auth?.address.trim().toLowerCase() ? 'manual' : 'unknown',
      at, kind: 'inbound', failed: !item.ok, label: item.ok ? '收信 · ' + label : '收信 · 分发失败',
      mail: {
        subject: item.subject, conversationId: item.conversationId || thread?.conversationId || null,
        messageId: item.messageId, folder: item.filedTo || item.folder, preview: item.bodyPreview,
        inReplyTo: item.inReplyTo || thread?.inReplyTo || null, dispatch: item.event || null,
        attachments: item.attachments,
      },
    });
  }
  // Retried dispatches share a Message-ID. Keep one receipt for the most recent outcome.
  const unique = new Map<string, WorkflowEvent>();
  for (const event of events) {
    const previous = unique.get(event.id);
    if (!previous || event.at > previous.at) unique.set(event.id, event);
  }
  return [...unique.values()].sort((a, b) => a.at - b.at);
}

function mailGroups(s: Source): WorkflowTask[] {
  const groups = new Map<string, WorkflowTask>();
  const byMessage = new Map<string, WorkflowTask>();
  const bySubject = new Map<string, Set<WorkflowTask>>();
  const reviewSteps = new Map<WorkflowTask, { review: MailWorkReview; step: number }>();
  const events = mailEvents(s);
  const byId = new Map(events.filter(e => e.mail!.messageId).map(e => [e.mail!.messageId, e]));
  const subjectKey = (mail: TimelineMail) => mail.conversationId + '\0' + normalSubject(mail.subject).toLowerCase();

  for (const review of s.workflow.reviews) {
    for (const card of review.cards) {
      const id = 'review:' + review.key + ':' + card.step;
      const task = groups.get(id) ?? group(id, 'review', normalSubject(card.subject) || '审阅任务 ' + card.step);
      groups.set(id, task);
      reviewSteps.set(task, { review, step: card.step });
      byMessage.set(card.messageId, task);
      if (review.codexId) task.codex.add(review.codexId);
      if (review.agyId) task.antigravity.add(review.agyId);
      if (!byId.has(card.messageId)) {
        const fallback: WorkflowEvent = {
          id: 'out:' + card.messageId, kind: 'outbound', mode: 'auto', at: card.at, label: '发信 · 审阅记录',
          mail: { subject: card.subject, messageId: card.messageId, conversationId: review.agyId,
            inReplyTo: null, folder: '', attachments: [], dispatch: null, preview: null },
        };
        events.push(fallback);
        byId.set(card.messageId, fallback);
      }
    }
  }

  // An explicit reply chain wins. Never collapse different subjects just because a session is reused.
  function assign(event: WorkflowEvent, visited = new Set<string>()): WorkflowTask {
    const mail = event.mail!;
    const known = byMessage.get(mail.messageId);
    if (known) return known;
    visited.add(event.id);
    // Some inbound registry rows store their own ID as the reply target for future outgoing mail.
    if (mail.inReplyTo === mail.messageId) mail.inReplyTo = null;
    const parent = mail.inReplyTo ? byId.get(mail.inReplyTo) : undefined;
    if (parent && !visited.has(parent.id)) {
      const task = assign(parent, visited);
      byMessage.set(parent.mail!.messageId, task);
      return task;
    }
    const candidates = bySubject.get(subjectKey(mail));
    if (!mail.inReplyTo && mail.conversationId && normalSubject(mail.subject) && candidates?.size === 1 &&
        (event.kind === 'inbound' || mail.subject.trim() !== normalSubject(mail.subject))) {
      return [...candidates][0];
    }
    const id = 'thread:' + (mail.inReplyTo || mail.messageId || event.id);
    const task = groups.get(id) ?? group(id, 'thread', normalSubject(mail.subject) || '无主题邮件');
    groups.set(id, task);
    return task;
  }

  for (const event of events.sort((a, b) => a.at - b.at)) {
    const mail = event.mail!;
    const task = assign(event);
    task.events.push(event);
    if (mail.messageId) byMessage.set(mail.messageId, task);
    const key = subjectKey(mail);
    if (!bySubject.has(key)) bySubject.set(key, new Set());
    bySubject.get(key)!.add(task);
    const id = validConversationId(mail.conversationId);
    if (id) {
      const owner = s.workflow.turns.find(t => t.taskId === id)?.agent ?? 'antigravity';
      task[owner].add(id);
    }
  }

  for (const event of events) {
    const parent = event.mail?.inReplyTo && byMessage.get(event.mail.inReplyTo);
    if (parent && parent !== byMessage.get(event.mail!.messageId)) event.follows = parent.id;
  }

  const markerLabels = { received: '收到邮件任务', working: '开始处理回信', response: '已生成回复', error: '处理时出现错误' };
  for (const marker of s.workflow.markers ?? []) {
    const task = byMessage.get(marker.messageId);
    const mailEvent = byId.get(marker.messageId);
    if (!task || !mailEvent || mailEvent.failed) continue;
    // The audit is written after dispatch. The recipient can record the same handoff a few seconds earlier.
    if (marker.kind === 'received' && marker.at <= mailEvent.at + 30_000) {
      if (marker.at < mailEvent.at) {
        mailEvent.detail = '分发记录写入时间 ' + new Date(mailEvent.at).toLocaleTimeString('zh-CN', { hour12: false });
        mailEvent.at = marker.at;
      }
      if (mailEvent.mail?.dispatch === 'already_dispatched') mailEvent.label = '收信 · agy 已收到';
      continue;
    }
    task.events.push({
      id: 'agy:' + marker.messageId + ':' + marker.kind + ':' + marker.at,
      kind: 'activity', mode: 'auto', at: marker.at, agent: 'antigravity', label: markerLabels[marker.kind],
      session: validConversationId(mailEvent.mail?.conversationId) ?? undefined,
      failed: marker.kind === 'error', detail: marker.detail,
    });
  }
  for (const [task, {review, step}] of reviewSteps) {
    for (const event of review.handoffs.filter(h => h.step === step)) {
      task.events.push({
        id: task.id + ':' + event.at + ':' + event.kind + ':' + event.status, kind: 'handoff', mode: 'auto', at: event.at,
        label: event.receivedAt && pendingReceipt.has(event.status) ? '服务投递记录 · 已核实接收'
          : statusNames[event.status] || '交接状态更新', agent: 'codex', session: review.codexId ?? undefined,
        failed: ['cli_error', 'turn_error'].includes(event.status),
      });
    }
    task.status = reviewStatus(review, step, task);
    const lastHandoff = task.events.filter(e => e.kind === 'handoff').at(-1);
    if (lastHandoff && task.statusAt && task.statusAt > lastHandoff.at && task.status !== lastHandoff.label) {
      lastHandoff.detail = '后续状态 · ' + task.status;
    }
  }
  return [...groups.values()];
}

export function buildWorkflows(s: Source): WorkflowTask[] {
  const threads = mailGroups(s);
  const sessions = new Map<string, WorkflowTask>();
  const directions = new Map<string, WorkflowTask>();
  const bySession = new Map<string, { turn: MailWorkTurn; items: WorkflowEvent[] }[]>();
  const sessionDirections = new Map<string, WorkflowTask>();
  for (const turn of s.workflow.turns) {
    if (!validConversationId(turn.taskId) || !(turn.start || turn.observed || turn.end)) continue;
    const items = workEvents(turn);
    if (!bySession.has(turn.taskId)) bySession.set(turn.taskId, []);
    bySession.get(turn.taskId)!.push({ turn, items });
    const task = sessions.get(turn.taskId) ?? group('session:' + turn.taskId, 'session', turn.title || '未命名会话');
    task[turn.agent].add(turn.taskId);
    task.events.push(...items);
    sessions.set(turn.taskId, task);
    if (turn.directionId && turn.direction) {
      const dir = directions.get(turn.directionId) ?? group('direction:' + turn.directionId, 'direction', turn.direction);
      dir[turn.agent].add(turn.taskId);
      dir.events.push(...items);
      directions.set(turn.directionId, dir);
      sessionDirections.set(turn.taskId, dir);
    }
  }
  const shared = [...directions.values()].filter(d => d.codex.size && d.antigravity.size);
  const combined = group('all', 'all', '全部协作');
  const linked = threads.filter(t => t.codex.size || t.antigravity.size);
  const links = new Map<string, WorkflowEvent>();
  for (const task of linked) {
    const first = Math.min(...task.events.filter(e => e.mail && e.at).map(e => e.at));
    const last = Math.max(...task.events.map(e => e.at));
    const targets = new Set<WorkflowTask>();
    const work: WorkflowEvent[] = [];
    for (const agent of ['codex', 'antigravity'] as const) {
      for (const id of task[agent]) {
        combined[agent].add(id);
        const session = sessions.get(id);
        const direction = sessionDirections.get(id);
        if (session) targets.add(session);
        if (direction) targets.add(direction);
        // A long-running session can span many reviews. Its start is context only for the nearby one.
        for (const { turn, items } of bySession.get(id) ?? []) {
          for (const event of items) {
            if (event.kind === 'delivery' && turn.handoff && !event.input) {
              if (task.id === 'review:' + turn.handoff.key + ':' + turn.handoff.step) work.push(event);
              continue;
            }
            if ((event.input || turn.exchange || turn.summary) && event.at >= first - 30 * minute && event.at <= last + 30 * minute) {
              work.push(event);
            }
          }
        }
      }
    }
    for (const event of task.events) {
      event.origins = [task.id];
      for (const target of targets) {
        if (event.agent && event.session && !target[event.agent].has(event.session)) continue;
        target.events.push(event);
      }
      links.set(event.id, event);
    }
    for (const event of work) {
      const previous = links.get(event.id);
      if (previous) previous.origins!.push(task.id);
      else {
        event.origins = [task.id];
        links.set(event.id, event);
      }
      task.events.push(event);
    }
  }
  // Direct conversation continues when email is off. Only explicitly bound
  // conversations belong here. Other chats stay in their own session views.
  for (const review of s.workflow.reviews) {
    if (review.codexId) combined.codex.add(review.codexId);
    if (review.agyId) combined.antigravity.add(review.agyId);
  }
  for (const id of [...combined.codex, ...combined.antigravity]) {
    for (const { items } of bySession.get(id) ?? []) {
      for (const event of items) {
        if (event.input || event.kind === 'delivery') links.set(event.id, event);
      }
    }
  }
  combined.events = [...links.values()];
  const tasks = [...threads, ...shared, ...sessions.values()];
  if (linked.length > 1 || combined.events.some(e => e.input || e.kind === 'delivery')) tasks.unshift(combined);
  for (const task of tasks) task.events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const rank = { all: 0, review: 1, thread: 1, direction: 2, session: 3 };
  return tasks.sort((a, b) => rank[a.kind] - rank[b.kind] || latest(b) - latest(a));
}

export function latest(task: WorkflowTask) {
  return task.events.reduce((last, e) => Math.max(last, e.at, e.end || 0), 0);
}
