import { createHash } from 'node:crypto';
import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { safeThreadTitle, validConversationId } from '../data/agents.ts';
import type { AgentMessageReceipt, MailWorkflowSource, MailWorkReview, MailAuditRecord, MailWorkInput, MailWorkTurn } from '../data/mail-bridge-types.ts';
import { antigravityHome, antigravityTranscriptFor, antigravityTurnId, extractAntigravityUserText } from './antigravity-index.ts';
import { logsSince, scanFile } from './codex-activity.ts';
import { displayExcerpt, recordedMessage, redactMessage } from './dispatch-qa.ts';

type Marker = NonNullable<MailWorkflowSource['markers']>[number];
type LogPrompt = { path: string; offset: number; size: number; kind: 'codex' | 'agy' | 'agent' | 'handoff' };
type PromptLocation = LogPrompt | { kind: 'receipt'; path: string };
type PromptIndex = Map<string, PromptLocation>;
type Activity = {
  prompts: PromptIndex;
  summaries: Map<string, string>;
  inputs: Map<string, MailWorkInput[]>;
  markers: Marker[];
  deliveries: Map<string, { turnId: string; at: number; promptRef?: string }>;
  received: Map<string, { turnId: string; at: number; step: number }[]>;
  partial?: boolean;
};
type Log = Parameters<typeof scanFile>[0];
const cache = new Map<string, { signature: string; activity: Promise<Activity> }>();
let visiblePrompts: PromptIndex = new Map();

// Keep offsets, not conversation bodies, between local timeline refreshes.
function promptKey(location: PromptLocation, record: string) {
  return createHash('sha256').update(JSON.stringify(location)).update('\0').update(record).digest('hex');
}

function indexLine(index: PromptIndex, path: string, kind: LogPrompt['kind'], offset: number, line: string) {
  const location = { path, kind, offset, size: Buffer.byteLength(line) };
  const key = promptKey(location, line);
  index.set(key, location);
  return key;
}

const handoffPrefix = /^【论文邮件交接 ([a-z0-9_-]{1,100})】/i;
const envelopePattern = /^\[Message\]\s+timestamp=(\S+) sender=(\S+) priority=\S+ content=([\s\S]*)/m;
const stripEnvelope = (raw: string) => raw.replace(/\s*<\/SYSTEM_MESSAGE>\s*$/i, '');

function promptText(text: string) {
  const cleaned = redactMessage(text.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, ''))
    .replace(/((?:密码|口令|验证码|密钥|令牌|授权码|私钥|凭据|auth_code|x-secret|secret|passcode|token|cookie)\s*["']?\s*[:：=为]\s*)[^\r\n]+/gi, '$1[已隐藏]')
    .replace(/(\bBearer\s+)\S+/gi, '$1[已隐藏]')
    .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, '$1[已隐藏]@');
  return cleaned || null;
}

export async function readMailWorkflowPrompt(ref: string): Promise<string | null> {
  const loc = visiblePrompts.get(ref);
  if (!loc) return null;
  try {
    if (loc.kind === 'receipt') {
      const message = await messageFile(loc.path);
      if (promptKey(loc, JSON.stringify(message)) !== ref) return null;
      return promptText(message.content);
    }
    const stat = await lstat(loc.path);
    if (!stat.isFile() || stat.isSymbolicLink() || loc.offset + loc.size > stat.size) return null;
    const file = await open(loc.path, 'r');
    const bytes = Buffer.alloc(loc.size);
    try {
      const result = await file.read(bytes, 0, loc.size, loc.offset);
      if (result.bytesRead !== loc.size) return null;
    } finally { await file.close(); }
    const line = bytes.toString('utf8');
    if (promptKey(loc, line) !== ref) return null;
    const event = JSON.parse(line);
    if (loc.kind === 'agy') return promptText(extractAntigravityUserText(event.content));
    if (loc.kind === 'agent') {
      const envelope = envelopePattern.exec(event.content);
      return envelope ? promptText(stripEnvelope(envelope[3])) : null;
    }
    const text = recordedMessage(event.payload.item?.content ?? event.payload.message).trim();
    return promptText(loc.kind === 'handoff' ? text.replace(handoffPrefix, '') : text);
  } catch { return null; }
}

function summary(value: unknown) {
  const first = recordedMessage(value).trim().split(/\r?\n/, 1)[0];
  if (!first || /^(?:[<{[]|#\s*AGENTS\.md|Another language model|You are |Command:|Tool call|【论文邮件交接)/i.test(first)) return '';
  if (/密码|口令|验证码|密钥|令牌|授权码|\b(?:password|passcode|secret|cookie|authorization|bearer|token|api[_ -]?key)\b|BEGIN .*PRIVATE KEY/i.test(first)) return '';
  const text = first.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[\w.+-]+@[\w.-]+/g, '…')
    .replace(/^\s*(?:#+|-|\*)\s+/, '').replace(/\*\*/g, '');
  return safeThreadTitle(displayExcerpt(text) ?? '', 90);
}

function inputSummary(value: string) {
  // Metadata and bridge prompts never become snippets, even on older rollouts.
  const clean = value.trim().replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').trim();
  if (!clean || /^(?:<|#\s*AGENTS\.md|Another language model|You are |Command:|Tool call|【论文邮件交接|\[远端邮件触发指令)/i.test(clean)) return;
  if (/密码|口令|验证码|密钥|令牌|授权码|私钥|凭据|\b(?:password|passcode|secret|cookie|authorization|bearer|token|api[_ -]?key)\b|BEGIN .*PRIVATE KEY/i.test(clean)) return;
  const excerpt = displayExcerpt(clean);
  if (!excerpt) return;
  return safeThreadTitle(excerpt.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[\w.+-]+@[\w.-]+/g, '…').replace(/\r?\n+/g, ' · ').replace(/\s+/g, ' ')
    .replace(/\b([a-f0-9]{8})(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gi, '$1…'), 160)
    .replaceAll('[link]', '[链接]').replaceAll('[redacted]', '[已隐藏]') || undefined;
}

function codexReader(path: string, { summaries, deliveries, inputs, prompts }: Activity) {
  const triggers = new Map<string, string>();
  const completed = new Set<string>();
  const representations = new Map<string, { type: string; text: string }>();
  return (line: string, current: string | null, offset: number) => {
    if (!/"(?:task_started|turn_context|item_completed|user_message|task_complete|turn_aborted)"/.test(line)) return current;
    const event = JSON.parse(line);
    const data = event?.payload;
    if (!data || (event.type !== 'event_msg' && event.type !== 'turn_context')) return current;
    const id = validConversationId(data.turn_id) ?? current;
    if (event.type === 'turn_context') return id;
    if (!id) return null;
    const at = Date.parse(event.timestamp);
    if (data.type === 'task_started') {
      const trigger = data.turn_attribution?.turn_trigger ?? data.turn_trigger;
      if (typeof trigger === 'string') triggers.set(id, trigger);
      if (Number.isFinite(at) && /^automation_/.test(trigger)) inputs.set(id, [{ at, kind: 'scheduled' }]);
      return id;
    }
    const item = data.type === 'item_completed' ? data.item : null;
    const question = item?.type === 'UserMessage' ? item.content : data.type === 'user_message' ? data.message : null;
    if (question) {
      const text = recordedMessage(question).trim();
      const marker = handoffPrefix.exec(text)?.[1];
      if (marker && Number.isFinite(at) && !['composer', 'edit_user_message'].includes(triggers.get(id) ?? '')) {
        const promptRef = text.replace(handoffPrefix, '').trim() ? indexLine(prompts, path, 'handoff', offset, line) : undefined;
        deliveries.set(marker, { turnId: id, at, promptRef });
        return id;
      }
      if (/^(?:#\s*AGENTS\.md|<environment_context>|Another language model|<system|<developer|<turn_aborted)/i.test(text)) return id;
      // Modern logs can record the same item in both legacy and structured form.
      const itemId = validConversationId(item?.id);
      if (itemId && completed.has(itemId)) return id;
      if (itemId) completed.add(itemId);
      const previous = representations.get(id);
      if (previous && previous.type !== data.type && previous.text === text) {
        representations.delete(id);
        return id;
      }
      representations.set(id, { type: data.type, text });
      const trigger = triggers.get(id);
      const kind = trigger === 'composer' ? 'direct' : trigger === 'edit_user_message' ? 'edit'
        : trigger === 'queue' ? 'queued' : undefined;
      if (kind && Number.isFinite(at)) {
        const list = inputs.get(id) ?? [];
        const excerpt = inputSummary(text);
        list.push({ kind, at, summary: excerpt, promptRef: excerpt ? indexLine(prompts, path, 'codex', offset, line) : undefined });
        inputs.set(id, list);
        return id;
      }
    }
    if (!inputs.has(id) && (question || data.type === 'task_complete')) {
      const text = summary(question || data.last_agent_message);
      if (text && !summaries.has(id)) summaries.set(id, text);
    }
    if (data.type === 'task_complete' || data.type === 'turn_aborted') {
      representations.delete(id);
      return null;
    }
    return id;
  };
}

const agentPrefix = /^(?:【Codex (?:协作|同步)|\[Codex (?:协作|同步))/i;

// Transcripts omit the UUID and round timestamps down to seconds. Only
// reconcile an exact body in the same second and the same verified recipient.
function messageKey(at: number, body: string) {
  return Math.floor(at / 1000) + ':' + createHash('sha256').update(body.trim().replace(/\r\n/g, '\n')).digest('hex');
}

async function messageFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) return {};
  const value = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function agentReceipts(id: string, since: number, prompts: PromptIndex) {
  const root = join(antigravityHome(), 'brain', id, '.system_generated', 'messages');
  const records: { key: string; receipt: AgentMessageReceipt; promptRef: string }[] = [];
  const stat = await lstat(root).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return records;
  const read = await messageFile(join(root, 'read.json')).catch(() => ({}));
  const pending = new Set(await readdir(join(root, 'undelivered')).catch(() => []));
  const files = (await readdir(root, { withFileTypes: true })).filter(f =>
    f.isFile() && f.name.endsWith('.json') && validConversationId(f.name.slice(0, -5)));
  // Read flags change independently of the transcript. Keep the snapshot limited to receipt metadata.
  for (let start = 0; start < files.length; start += 12) {
    await Promise.all(files.slice(start, start + 12).map(async file => {
      const path = join(root, file.name);
      const message = await messageFile(path).catch(() => null);
      const mid = validConversationId(message?.id);
      const sentAt = Date.parse(message?.timestamp);
      if (!mid || file.name !== mid + '.json' || message.recipient !== id || message.sender !== 'system' ||
          !Number.isFinite(sentAt) || sentAt < since || typeof message.content !== 'string' || !agentPrefix.test(message.content)) return;
      const title = typeof message.renderDetails?.messageTitle === 'string' && inputSummary(message.renderDetails.messageTitle);
      const status = pending.has(mid) ? 'pending' : read[mid] === true ? 'read' : 'recorded';
      const location = { kind: 'receipt', path } as const;
      const promptRef = promptKey(location, JSON.stringify(message));
      prompts.set(promptRef, location);
      records.push({ key: messageKey(sentAt, message.content), promptRef, receipt: {
        id: mid, sentAt, status, title: title || 'Codex 协作消息',
      } });
    }));
  }
  return records.sort((a, b) => a.receipt.sentAt - b.receipt.sentAt);
}

function agyReader(id: string, path: string, messageIds: string[], { markers, summaries, inputs, received, prompts }: Activity) {
  let anchor = '';
  let seen = new Set<Marker['kind']>();
  const recorded = new Set<string>();
  let collaboration = '';
  function append(turn: string, input: MailWorkInput, content: string) {
    // AGY may reuse an index for a revised request. Only identical entries
    // with the same timestamp represent the same message.
    const key = [turn, input.at, input.kind, createHash('sha256').update(content).digest('hex')].join(':');
    if (recorded.has(key)) return;
    recorded.add(key);
    const list = inputs.get(turn) ?? [];
    list.push(input);
    inputs.set(turn, list);
  }
  return (line: string, current: string | null, offset: number) => {
    const step = JSON.parse(line);
    const type = step?.type;
    const content = typeof step?.content === 'string' ? step.content : '';
    const at = Date.parse(step?.created_at);
    function mark(kind: Marker['kind'], detail?: string) {
      if (!anchor || !Number.isFinite(at) || seen.has(kind)) return;
      markers.push({ messageId: anchor, at, kind, detail });
      seen.add(kind);
    }
    // A fresh instruction ends the previous mail's evidence window, even within a single turn.
    if (type === 'SYSTEM_MESSAGE') {
      collaboration = '';
      anchor = messageIds.find((mid) => content.includes(mid)) ?? '';
      seen = new Set();
      mark('received');
      // Use the system envelope, never a quoted instruction in ordinary user text.
      const envelope = envelopePattern.exec(content);
      if (!anchor && envelope && Number.isFinite(at) && Number.isSafeInteger(step.step_index)) {
        const [, sent, sender, raw] = envelope;
        const body = stripEnvelope(raw);
        const agent = sender === 'system' && agentPrefix.test(body);
        const job = sender.startsWith(id + '/task-') && !/^Task id "/.test(body);
        if (agent || job) {
          const sentAt = Date.parse(sent);
          const turn = antigravityTurnId(id, step.step_index);
          append(turn, {
            kind: agent ? 'agent' : 'scheduled', at,
            sentAt: Number.isFinite(sentAt) && sentAt < at ? sentAt : undefined,
            promptRef: agent ? indexLine(prompts, path, 'agent', offset, line) : undefined,
          }, content);
          if (agent) {
            collaboration = turn;
            if (Number.isFinite(sentAt)) {
              const key = messageKey(sentAt, body);
              const list = received.get(key) ?? [];
              if (!list.some(r => r.turnId === turn)) list.push({ turnId: turn, at, step: step.step_index });
              received.set(key, list);
            }
          }
        }
      }
      return null;
    }
    if (type === 'USER_INPUT') {
      anchor = '';
      collaboration = '';
      if (step.source === 'SYSTEM' || !Number.isSafeInteger(step.step_index)) return null;
      const turn = antigravityTurnId(id, step.step_index);
      const request = extractAntigravityUserText(content);
      const relayed = /^\[远端邮件触发指令/.test(request) ||
        (request.includes('原邮件 Message-ID') && messageIds.some(mid => request.includes(mid)));
      if (Number.isFinite(at) && (relayed || step.source === 'USER_EXPLICIT')) {
        const excerpt = relayed ? undefined : inputSummary(request);
        append(turn, { kind: relayed ? 'mail' : 'direct', at, summary: excerpt,
          promptRef: excerpt ? indexLine(prompts, path, 'agy', offset, line) : undefined }, request);
      } else {
        const text = summary(request);
        if (text) summaries.set(turn, text);
      }
      return turn;
    }
    if (type === 'ERROR_MESSAGE') mark('error');
    if (type === 'PLANNER_RESPONSE' || type === 'GENERIC') {
      if (type === 'PLANNER_RESPONSE' && !step.tool_calls?.length && content.trim() && (!step.status || step.status === 'DONE')) {
        const text = summary(content);
        if (current && text && !inputs.has(current) && !summaries.has(current)) summaries.set(current, text);
        if (collaboration && Number.isFinite(at)) {
          append(collaboration, { kind: 'agentReply', at, summary: text || undefined }, content);
          collaboration = '';
        }
        mark('response', text || undefined);
        anchor = '';
      } else if (step.status !== 'CANCELLED' && step.status !== 'CANCELED') {
        mark('working');
      }
    }
    return current;
  };
}

async function collect(file: Log, id: string, messageIds: string[] | null) {
  const result: Activity = { prompts: new Map(), summaries: new Map(), inputs: new Map(), markers: [], deliveries: new Map(), received: new Map() };
  const consume = messageIds ? agyReader(id, file.path, messageIds, result) : codexReader(file.path, result);
  const scan = await scanFile(file, undefined, 128 * 1024 * 1024, (line, turn, offset) => {
    try { return consume(line, turn, offset); } catch { return null; }
  });
  result.partial = scan.limited;
  return result;
}

export async function enrichMailWorkflow(
  source: MailWorkflowSource, audits: MailAuditRecord[],
  handoffMarkers: Map<MailWorkReview['handoffs'][number], string>,
): Promise<void> {
  const codex = new Set<string>();
  const agy = new Set<string>();
  for (const review of source.reviews) {
    if (review.codexId) codex.add(review.codexId);
    if (review.agyId) agy.add(review.agyId);
  }
  for (const audit of audits) {
    if (audit.conversationId && audit.ok) agy.add(audit.conversationId);
  }
  const files = codex.size ? logsSince(new Date(0)).files : [];
  const active = new Set<string>();
  const prompts: PromptIndex = new Map();
  source.markers = [];
  for (const id of [...codex, ...agy]) {
    if (!validConversationId(id)) continue;
    const linked = agy.has(id);
    const transcript = linked ? antigravityTranscriptFor(id) : null;
    const match = new RegExp('-' + id + '(?:_[a-f0-9-]+)?\\.jsonl$', 'i');
    const logs = linked ? (transcript ? [transcript] : []) : files.filter((file) => match.test(basename(file.path)));
    const mids = linked ? audits.filter((a) => a.ok && a.conversationId === id && a.messageId && a.event !== 'dry_run')
      .map((a) => a.messageId).sort() : null;
    const turns = new Map(source.turns.filter(t => t.taskId === id).map(t => [t.turnId, t]));
    const template = [...turns.values()].at(-1);
    // The dispatch index is a snapshot. A just-sent message can precede the next
    // index refresh. Merge by stable turn id without writing to dispatch.sqlite.
    function getTurn(turnId: string, at: number) {
      const existing = turns.get(turnId);
      if (existing) return existing;
      const turn: MailWorkTurn = {
        taskId: id, turnId, agent: linked ? 'antigravity' : 'codex',
        title: template?.title || (linked ? 'agy 会话' : 'Codex 会话'),
        direction: template?.direction ?? null, directionId: template?.directionId ?? null,
        start: at, observed: at, end: 0, exchange: false,
      };
      turns.set(turnId, turn);
      source.turns.push(turn);
      return turn;
    }
    const since = Date.now() - 30 * 86_400_000;
    let received: Activity['received'] | undefined;
    for (const file of logs) {
      active.add(file.path);
      const signature = JSON.stringify([id, file.size, file.modified, mids]);
      let hit = cache.get(file.path);
      if (hit?.signature !== signature) {
        hit = { signature, activity: collect(file, id, mids) };
        cache.set(file.path, hit);
      }
      try {
        const activity = await hit.activity;
        if (linked) received = activity.received;
        if (activity.partial) source.unavailable.push(linked ? '部分 agy 轮次摘要' : '部分 Codex 轮次摘要');
        for (const [turnId, inputs] of [...activity.inputs].slice(-160)) {
          if (!turns.has(turnId) && inputs[0].at < since) continue;
          const turn = getTurn(turnId, inputs[0].at);
          // Newest rollout wins when an edited conversation has multiple files.
          turn.inputs ??= inputs;
          for (const input of turn.inputs) {
            const location = input.promptRef && activity.prompts.get(input.promptRef);
            if (input.promptRef && location) prompts.set(input.promptRef, location);
          }
        }
        for (const turn of turns.values()) {
          const text = activity.summaries.get(turn.turnId);
          if (turn.inputs) turn.summary = turn.inputs[0].summary;
          else if (text && !turn.summary) turn.summary = text;
        }
        // An exact user-message marker proves entry into this thread, independently of the listener's receipt.
        for (const review of source.reviews) {
          if (review.codexId !== id) continue;
          for (const entry of review.handoffs) {
            const delivery = activity.deliveries.get(handoffMarkers.get(entry) ?? '');
            if (!delivery) continue;
            entry.receivedAt ??= delivery.at;
            const turn = getTurn(delivery.turnId, delivery.at);
            turn.handoff ??= { key: review.key, step: entry.step, at: delivery.at };
            if (delivery.promptRef && turn.handoff.at === delivery.at) {
              turn.promptRef = delivery.promptRef;
              prompts.set(delivery.promptRef, activity.prompts.get(delivery.promptRef)!);
            }
          }
        }
        source.markers.push(...activity.markers);
      } catch {
        cache.delete(file.path);
        source.unavailable.push(linked ? 'AGY 轮次摘要' : 'Codex 轮次摘要');
      }
    }
    if (linked) {
      try {
        const receipts = await agentReceipts(id, since, prompts);
        const used = new Map<string, number>();
        for (const { key, receipt, promptRef } of receipts) {
          const index = used.get(key) ?? 0;
          const hit = received?.get(key)?.[index];
          used.set(key, index + 1);
          if (hit) {
            receipt.receivedAt = Math.max(hit.at, receipt.sentAt);
            receipt.step = hit.step;
            if (receipt.status !== 'read') receipt.status = 'received';
          }
          const at = receipt.receivedAt ?? receipt.sentAt;
          const turn = getTurn(hit?.turnId ?? receipt.id, at);
          const input: MailWorkInput = {
            kind: 'agent', at, sentAt: receipt.sentAt, receipt, promptRef, summary: receipt.title,
          };
          // Keep an eventual reply, and never mutate the cached transcript.
          turn.inputs = [input, ...(turn.inputs ?? []).filter(i => i.kind !== 'agent')];
          turn.summary = receipt.title;
        }
      } catch {
        source.unavailable.push('agy 消息回执');
      }
    }
  }
  for (const path of cache.keys()) if (!active.has(path)) cache.delete(path);
  visiblePrompts = prompts;
}
