import { agentConversationHref, agentLabel, validConversationId } from '../data/agents';
import type { MailBridgeSnapshot } from '../data/mail-bridge-types';
import { buildWorkflows, latest, type WorkflowEvent, type WorkflowTask, type TimelineMail } from '../data/mail-workflow';
import { element } from '../scripts/render-record';

type Lane = 'codex' | 'antigravity' | 'mail';
type Mode = WorkflowEvent['mode'];
const modeName = { manual: '手动', auto: '自动', unknown: '未判定' };
function modeDescription(event: WorkflowEvent) {
  if (event.receipt) {
    return {
      pending: '消息在 agy 的待投递队列中，尚未进入对话。',
      recorded: '已在目标会话找到消息原件，等待接收记录。',
      received: '已在目标会话中核对消息内容和时间，尚无已读标记。',
      read: 'agy 已读，处理进度以回复为准。',
    }[event.receipt.status];
  }
  if (event.kind === 'inbound' && event.mode === 'manual') return '本人邮箱来信，投递给模型由服务自动完成';
  if (event.mode === 'unknown') return '缺少可核实的发起记录，未按内容推断';
  if (event.mode === 'manual') return event.mail ? '从白夜城写信界面发出' : '本人在会话中发送';
  if (event.input === 'agent') return '模型之间直接交接，未经过邮件';
  if (event.input === 'scheduled') return '由定时任务触发';
  return '由模型或服务处理';
}
const laneName = { codex: 'Codex', antigravity: 'agy', mail: '邮件' };
const laneOf = (event: WorkflowEvent): Lane => event.agent ?? 'mail';
const pad = (n: number) => String(n).padStart(2, '0');
const time = (ms: number) => ms ? new Date(ms).toTimeString().slice(0, 5) : '时间未知';
function day(ms: number) {
  if (!ms) return '日期未知';
  const d = new Date(ms);
  return pad(d.getMonth() + 1) + '月' + pad(d.getDate()) + '日';
}
const groups = { direction: '共同工作方向', session: '单独会话' };

function button(text: string, name: string, action: () => void) {
  const b = element('button', name, text);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}

function laneTag(lane: Lane, label = laneName[lane]) {
  const tag = element('span', 'mw-lane', label);
  tag.dataset.lane = lane;
  return tag;
}

function duration(start: number, end?: number) {
  if (!end || end <= start) return '';
  const minutes = Math.floor((end - start) / 60_000);
  if (!minutes) return '不足 1 分钟';
  return minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分钟';
}

function addConversationLink(parent: HTMLElement, event: WorkflowEvent, recipient = false) {
  if (!event.agent || !event.session) return;
  const link = element('a', recipient ? 'mw-link mw-recipient' : 'mw-link');
  if (recipient) {
    link.append(element('span', '', '接收会话'), element('strong', '', event.sessionTitle || laneName[event.agent]),
      element('code', '', event.session.slice(0, 8)), element('span', '', '↗'));
  } else link.textContent = '打开会话 ↗';
  link.href = agentConversationHref(event.session, event.agent);
  link.title = agentLabel(event.agent) + ' · ' + event.session;
  parent.append(link);
}

function copyControl(label: string, source: HTMLElement) {
  const copy = button('复制', 'mw-link', async () => {
    try {
      await navigator.clipboard.writeText(source.textContent ?? '');
      copy.textContent = '已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      copy.textContent = '已选中';
    }
    window.setTimeout(() => { copy.textContent = '复制'; }, 1800);
  });
  copy.setAttribute('aria-label', '复制' + label);
  return copy;
}

function referenceRow(label: string, value: string) {
  const row = element('div', 'mw-proof');
  const code = element('code', '', value);
  row.append(element('span', '', label), copyControl(label, code), code);
  return row;
}

function promptBody(text: string) {
  const body = element('div', 'mw-prompt-body', text);
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-label', '发送的 Prompt 正文');
  body.dir = 'auto';
  return body;
}

function openReader(container: HTMLElement, source: HTMLElement) {
  const dialog = element('dialog', 'mw-reader');
  dialog.setAttribute('aria-label', '发送的 Prompt');
  const header = element('header', 'mw-prompt-head');
  const body = promptBody(source.textContent ?? '');
  const close = button('关闭', 'mw-link', () => dialog.close());
  header.append(element('strong', '', '发送的 Prompt'), copyControl('Prompt', body), close);
  dialog.append(header, body);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  container.append(dialog);
  dialog.showModal();
  body.focus({ preventScroll: true });
  const travel = source.scrollHeight - source.clientHeight;
  if (travel > 0) body.scrollTop = source.scrollTop / travel * (body.scrollHeight - body.clientHeight);
}

function createPromptCard(ref: string, signal: AbortSignal) {
  const panel = element('section', 'mw-prompt');
  panel.setAttribute('aria-label', '发送的 Prompt');
  const header = element('header', 'mw-prompt-head');
  const title = element('strong', '', '发送的 Prompt');
  const status = element('p', 'mw-prompt-status');
  status.setAttribute('role', 'status');
  const retry = button('重试', 'mw-link', () => void load());
  header.append(title, retry);
  panel.append(header, status);

  async function load() {
    panel.setAttribute('aria-busy', 'true');
    retry.hidden = true;
    status.textContent = '正在读取原文…';
    try {
      const params = new URLSearchParams({ view: 'prompt', ref });
      const response = await fetch('/studio/mail-bridge.json?' + params, { cache: 'no-store', signal });
      const data = await response.json() as { prompt?: string; error?: string };
      if (signal.aborted) return;
      if (!response.ok || !data.prompt) throw new Error(data.error || '暂时无法读取这条消息。');
      const body = promptBody(data.prompt);
      const enlarge = button('放大阅读', 'mw-link', () => openReader(panel, body));
      enlarge.setAttribute('aria-haspopup', 'dialog');
      header.append(enlarge, copyControl('Prompt', body));
      status.replaceWith(body);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = error instanceof Error ? error.message : '暂时无法读取这条消息。';
      retry.hidden = false;
    } finally {
      panel.setAttribute('aria-busy', 'false');
    }
  }
  void load();
  return panel;
}

function receiptHref(id: string) {
  const url = new URL(location.origin + location.pathname);
  url.searchParams.set('agent', 'codex');
  url.searchParams.set('handoff', id);
  url.hash = 'observer/records/mailbox';
  return url.href;
}

function eventBody(event: WorkflowEvent, reply: (mail: TimelineMail) => void, prompt?: HTMLElement) {
  const body = element('div', event.receipt ? 'mw-detail mw-receipt-detail' : 'mw-detail');
  if (prompt) body.append(prompt);
  let proof = body;
  let proofTitle: HTMLElement | undefined;
  if (prompt && event.receipt) {
    const disclosure = element('details', 'mw-delivery-proof');
    proofTitle = element('summary', '', '交接详情');
    proof = element('div', 'mw-proof-content');
    disclosure.append(proofTitle, proof);
    body.append(disclosure);
  }
  const note = element('p', 'mw-source-note', modeDescription(event));
  note.setAttribute('role', 'status');
  proof.append(note);
  if (event.sentAt) {
    const received = event.receipt ? event.receipt.receivedAt : event.at;
    const hms = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
    const stamp = (ms: number) => (day(ms) === day(event.at) ? '' : day(ms) + ' ') + hms(ms);
    const times = stamp(event.sentAt) + ' 发出' + (received ? ' → ' + stamp(received) + ' 送达' : '');
    if (proofTitle) proofTitle.append(element('span', 'mw-delivery-time', times));
    else body.append(element('p', '', times));
  }
  if (event.session && (event.input || event.kind === 'delivery' || event.kind === 'handoff')) {
    proof.append(referenceRow('会话 ID', event.session));
  }
  if (event.receipt) {
    proof.append(referenceRow('消息 ID', event.receipt.id));
    if (event.receipt.step != null) proof.append(element('p', '', '会话记录 · 第 ' + event.receipt.step + ' 步'));
    const links = element('div', 'mw-proof-links');
    const link = element('a', 'mw-link', '这条交接的链接 ↗');
    link.href = receiptHref(event.receipt.id);
    link.target = '_blank';
    link.rel = 'noopener';
    links.append(link);
    addConversationLink(links, event);
    proof.append(links);
    return body;
  }
  const mail = event.mail;
  if (mail) {
    if (mail.preview) body.append(element('p', 'mw-preview', mail.preview));
    if (event.detail) body.append(element('p', '', event.detail));
    if (mail.attachments.length) body.append(element('p', '', '附件 · ' + mail.attachments.join('、')));
    if (mail.folder) body.append(element('p', '', '文件夹 · ' + mail.folder));
    if (mail.messageId) {
      body.append(element('p', 'mw-id', 'Message-ID · ' + mail.messageId));
      body.append(button('沿此线程回复', 'mw-link', () => reply(mail)));
    }
  } else {
    if (event.kind === 'handoff' && event.detail && !event.receipt) body.append(element('p', '', event.detail));
    if (event.kind === 'work') {
      if (event.detail) body.append(element('p', '', '会话 · ' + event.label));
      const range = event.end ? time(event.at) + ' – ' + day(event.end) + ' ' + time(event.end) : time(event.at) + ' 开始';
      body.append(element('p', '', '会话轮次 · ' + day(event.at) + ' ' + range));
    }
    addConversationLink(body, event);
  }
  return body;
}

function taskCounts(task: WorkflowTask) {
  const counts = { codex: 0, antigravity: 0, mail: 0 };
  for (const item of task.events) counts[laneOf(item)]++;
  return counts;
}

// In the combined view, long breaks between tasks would hide adjacent mail and work markers.
function overview(task: WorkflowTask, visible: WorkflowEvent[], jump: (event: WorkflowEvent) => void) {
  const events = visible.filter(e => e.at > 0);
  const plot = element('div', 'mw-overview');
  plot.setAttribute('role', 'group');
  plot.setAttribute('aria-label', '交接轴');
  if (!events.length) return plot;
  const byOrder = task.kind === 'all';
  const start = events[0].at;
  const end = byOrder ? events[events.length - 1].at : Math.max(...events.map(e => e.end || e.at));
  const span = Math.max(1, end - start);
  const ruler = element('div', 'mw-ruler');
  const tracks = element('div', 'mw-tracks');
  const labels = element('div', 'mw-tracknames');
  // Give each ordered input its own pointer target. This also avoids turning a
  // dense row of manual messages into one continuous line on phones.
  if (byOrder) {
    tracks.style.setProperty('--mw-count', String(events.length - 1));
    ruler.dir = 'rtl';
    tracks.dir = 'ltr';
  }
  const ticks = element('div', 'mw-scale');
  const crossDay = day(start) !== day(end);
  const positions = new Map(events.map((e, i) => [e, events.length === 1 ? .5 : byOrder ? i / (events.length - 1) : (e.at - start) / span]));
  const divisions = events.length === 1 ? 0 : byOrder ? Math.max(1, Math.floor((events.length - 1) / 12)) : 4;
  if (!divisions) ticks.style.justifyContent = 'center';
  for (let n = 0; n <= divisions; n++) {
    const at = !divisions ? start : byOrder ? events[Math.round(n * (events.length - 1) / divisions)].at : start + span * n / divisions;
    const label = crossDay ? day(at) + (byOrder || span < 3 * 86_400_000 ? ' ' + time(at) : '') : time(at);
    ticks.append(element('span', '', label));
  }
  const caption = element('span', 'mw-caption', byOrder ? '交接轴' : crossDay ? '活动分布' : day(start));
  caption.title = byOrder ? '按发生顺序等距排列，可左右滚动，点击节点定位记录' : '横轴表示实际时间，点击节点定位记录';
  labels.append(caption);
  tracks.append(ticks);
  for (const lane of ['codex', 'mail', 'antigravity'] as const) {
    const items = events.filter(e => laneOf(e) === lane);
    if (!items.length) continue;
    const bar = element('div', 'mw-trackline');
    bar.dataset.lane = lane;
    for (const event of items) {
      const mark = button('', 'mw-mark', () => jump(event));
      const label = day(event.at) + ' ' + time(event.at) + ' · ' + modeName[event.mode] + ' · ' + laneName[lane] + ' · ' + event.label +
        (event.mail ? ' · ' + event.mail.subject : event.detail ? ' · ' + event.detail : '');
      mark.setAttribute('aria-label', label);
      mark.title = label;
      mark.tabIndex = -1;
      mark.dataset.kind = event.kind;
      mark.dataset.mode = event.mode;
      mark.style.left = positions.get(event)! * 100 + '%';
      if (!byOrder && event.end && event.end > event.at) mark.style.width = (event.end - event.at) / span * 100 + '%';
      if (event.failed) mark.dataset.failed = 'true';
      bar.append(mark);
    }
    labels.append(laneTag(lane));
    tracks.append(bar);
  }
  ruler.append(tracks);
  plot.append(labels, ruler);
  if (byOrder && events.length > 12) {
    for (const step of [-1, 1]) {
      const earlier = step === -1;
      const move = button(earlier ? '‹' : '›', 'mw-shift', () => {
        ruler.scrollBy({ left: step * Math.max(100, ruler.clientWidth - 48) });
      });
      move.title = earlier ? '查看更早的节点' : '查看更晚的节点';
      move.setAttribute('aria-label', move.title);
      if (earlier) plot.insertBefore(move, ruler);
      else plot.append(move);
    }
    plot.classList.add('mw-scrollable');
  }
  return plot;
}

export function createWorkflowView(reply: (mail: TimelineMail) => void, signal: AbortSignal) {
  let requested = validConversationId(new URLSearchParams(location.search).get('handoff'));
  let selected = '';
  let search = '';
  let lane: Lane | 'all' = 'all';
  let mode: Mode | 'all' = 'all';
  let newest = true;
  let limit = 36;
  let sessionsOpen = false;
  const expanded = new Set<string>();
  const prompts = new Map<string, HTMLElement>();
  const openProofs = new Set<string>();
  let promptFocus: HTMLElement | null = null;
  let scrollTop = 0;
  let axisLeft = 0;
  let listTop = 0;
  let anchor: { id: string; offset: number } | undefined;

  function saveScroll(host: HTMLElement) {
    const ruler = host.querySelector('.mw-ruler');
    if (ruler) axisLeft = ruler.scrollLeft;
    const list = host.querySelector('.mw-tasks');
    const stream = host.querySelector('.mw-stream');
    if (list) listTop = list.scrollTop;
    if (stream) {
      promptFocus = stream.querySelector<HTMLElement>('.mw-prompt :focus');
      for (const body of stream.querySelectorAll<HTMLElement>('.mw-prompt > .mw-prompt-body')) {
        body.dataset.scroll = String(body.scrollTop);
      }
      scrollTop = stream.scrollTop;
      const top = stream.getBoundingClientRect().top;
      const visible = [...stream.querySelectorAll<HTMLElement>('.mw-event')].filter(e => {
        const box = e.getBoundingClientRect();
        return box.bottom > top && box.top < top + stream.clientHeight;
      });
      // A queued card can move to the top after delivery. Keep it in view
      // when expanded rather than anchoring on a sliver of its previous neighbor.
      const row = scrollTop > 0 && (visible.find(e => e.querySelector('.mw-prompt, .mw-receipt-detail'))
        || visible.find(e => e.getBoundingClientRect().bottom > top + 12));
      anchor = row ? { id: row.dataset.event!, offset: row.getBoundingClientRect().top - top } : undefined;
    }
  }

  function render(snap: MailBridgeSnapshot) {
    const tasks = buildWorkflows(snap);
    const byId = new Map(tasks.map(t => [t.id, t]));
    const threads = tasks.filter(t => t.kind === 'review' || t.kind === 'thread');
    const linked = threads.filter(t => t.codex.size || t.antigravity.size);
    const panel = element('section', 'mw-panel');
    panel.setAttribute('aria-label', 'Codex 和 agy 协作记录');
    const issues = snap.workflow.unavailable;
    if (issues.length) panel.append(element('p', 'mw-warning', issues.join('、') + '暂不可用，已显示其余记录。'));
    if (!tasks.length) {
      panel.append(element('p', 'mb-empty', '暂时没有会话轮次或邮件记录。可在「写信与收件」查看邮箱。'));
      return panel;
    }

    let current = byId.get(selected) ?? tasks[0];
    if (requested) {
      const target = tasks.find(t => t.events.some(e => e.receipt?.id === requested));
      if (target) {
        current = target;
        const index = current.events.findIndex(e => e.receipt?.id === requested);
        const row = current.events[index];
        limit = Math.max(limit, current.events.length - index);
        expanded.add(row.id);
        anchor = { id: row.id, offset: 8 };
        requested = null;
      } else {
        panel.append(element('p', 'mw-warning', '当前记录中没有这条交接。请检查消息 ID 或等待本机记录更新。'));
      }
    }
    selected = current.id;
    const visibleRefs = new Set(current.events.filter(event => expanded.has(event.id)).map(event => event.promptRef));
    for (const ref of prompts.keys()) if (!visibleRefs.has(ref)) prompts.delete(ref);
    const layout = element('div', 'mw-layout');
    const side = element('aside', 'mw-side');
    const heading = element('div', 'mw-side-heading');
    heading.append(element('h3', '', '任务与会话'));
    const searchBox = element('input', 'mw-search');
    searchBox.type = 'search';
    searchBox.placeholder = '搜索任务、邮件或会话';
    searchBox.setAttribute('aria-label', searchBox.placeholder);
    searchBox.value = search;
    const taskList = element('div', 'mw-tasks');
    const mobileTasks = element('select', 'mw-mobile-tasks');
    mobileTasks.setAttribute('aria-label', '切换任务');
    const main = element('div', 'mw-main');
    side.append(heading, searchBox, taskList, mobileTasks);
    layout.append(side, main);
    panel.append(layout);

    function choose(task: WorkflowTask) {
      requested = null;
      current = task;
      selected = task.id;
      if (task.kind === 'session') sessionsOpen = true;
      expanded.clear();
      prompts.clear();
      openProofs.clear();
      scrollTop = 0;
      limit = 36;
      lane = 'all';
      mode = 'all';
      axisLeft = 0;
      listTop = taskList.scrollTop;
      showTasks();
      showMain();
      if (taskList.clientWidth) taskList.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
    }

    function showTasks() {
      const q = search.trim().toLowerCase();
      const filtered = tasks.filter(task => {
        if (!q || task.title.toLowerCase().includes(q)) return true;
        if (task.kind === 'all') return task.events.some(e => e.receipt?.id.includes(q));
        if ([...task.codex, ...task.antigravity].some(id => id.includes(q))) return true;
        return task.events.some(e => [e.label, e.detail, e.receipt?.id, e.mail?.subject, e.mail?.messageId, ...(e.mail?.attachments ?? [])]
          .some(v => v?.toLowerCase().includes(q)));
      });
      if (q) filtered.sort((a, b) => Number(b.title.toLowerCase().includes(q)) - Number(a.title.toLowerCase().includes(q)));
      taskList.replaceChildren();
      mobileTasks.replaceChildren();
      if (!filtered.length) {
        taskList.append(element('p', 'mw-no-match', '没有匹配的任务'));
        mobileTasks.append(new Option('没有匹配的任务', ''));
      } else if (!filtered.includes(current)) mobileTasks.append(new Option('选择搜索结果', ''));
      const sections = [
        { name: '协作任务', items: filtered.filter(t => t.kind === 'all' || t.kind === 'review' || t.kind === 'thread') },
        { name: groups.direction, items: filtered.filter(t => t.kind === 'direction') },
        { name: groups.session, items: filtered.filter(t => t.kind === 'session') },
      ];
      for (const section of sections) {
        if (!section.items.length) continue;
        const fold = section.name === groups.session && !q && sections.some(s => s !== section && s.items.length);
        const count = section.items.filter(t => t.kind !== 'all').length;
        const groupLabel = count ? section.name + ' · ' + count : section.name;
        const opt = element('optgroup');
        opt.label = groupLabel;
        mobileTasks.append(opt);
        if (fold) {
          const toggle = button(groupLabel + (sessionsOpen ? '  −' : '  +'), 'mw-group mw-fold', () => {
            sessionsOpen = !sessionsOpen;
            listTop = taskList.scrollTop;
            showTasks();
          });
          toggle.setAttribute('aria-expanded', String(sessionsOpen));
          taskList.append(toggle);
        } else taskList.append(element('h4', 'mw-group', groupLabel));
        for (const task of section.items) {
          opt.append(new Option(task.title, task.id, false, current === task));
          if (fold && !sessionsOpen && current !== task) continue;
          const b = button('', 'mw-task', () => choose(task));
          b.setAttribute('aria-current', String(task === current));
          b.dataset.kind = task.kind;
          b.title = task.title;
          const counts = taskCounts(task);
          const sub = element('div', 'mw-task-sub');
          if (task.codex.size) sub.append(laneTag('codex'));
          if (task.antigravity.size) sub.append(laneTag('antigravity'));
          if (counts.mail) sub.append(element('span', 'mw-mail-count', counts.mail + ' 封'));
          const last = latest(task);
          if (last) sub.append(element('time', '', day(last)));
          b.append(element('strong', '', task.title), sub);
          taskList.append(b);
        }
      }
      taskList.scrollTop = listTop;
    }

    function buttonForTask(task: WorkflowTask, content?: HTMLElement, prefix = '') {
      const b = button('', content ? 'mw-state-link' : 'mw-topic', () => {
        search = '';
        searchBox.value = '';
        choose(task);
        taskList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
      });
      b.title = '查看任务 · ' + task.title;
      if (content) b.append(content);
      else b.append(element('span', '', prefix + task.title), element('span', '', '→'));
      return b;
    }

    function showMain() {
      const counts = taskCounts(current);
      if (lane !== 'all' && !counts[lane]) lane = 'all';
      const head = element('div', 'mw-heading');
      const title = element('div', 'mw-title');
      title.append(element('h3', '', current.title));
      const allTasks = current.kind === 'all';
      const state = allTasks ? linked.filter(t => t.statusAt).sort((a, b) => b.statusAt! - a.statusAt!)[0] : current;
      const lastTransfer = allTasks ? current.events.findLast(e => e.kind === 'delivery' || e.input === 'agent') : null;
      if (lastTransfer && lastTransfer.at >= (state?.statusAt ?? 0)) {
        const status = element('span', 'mw-status', '最近交接 · ' + lastTransfer.label + ' ' + time(lastTransfer.at));
        status.title = day(lastTransfer.at) + ' ' + time(lastTransfer.at) + ' · 查看交接记录';
        const locate = button('', 'mw-state-link', () => jump(lastTransfer));
        locate.append(status);
        title.append(locate);
      } else if (state?.status) {
        const label = state.status === '等待回信' && !snap.sidecar.running ? '邮件监听已停 · 保留原进度' : state.status;
        const status = element('span', 'mw-status', (allTasks ? '最近交接 · ' : '') + label);
        if (state.statusAt) status.title = state.title + ' · ' + day(state.statusAt) + ' ' + time(state.statusAt);
        if (allTasks) title.append(buttonForTask(state, status));
        else title.append(status);
      }
      const connected = element('div', 'mw-context');
      if (allTasks) {
        const sent = current.events.filter(e => e.kind === 'outbound').length;
        connected.append(element('span', '', linked.length + ' 个任务 · 发信 ' + sent + ' · 收信 ' + (counts.mail - sent)));
      } else if (current.kind === 'direction') connected.append(element('span', '', '同方向会话 · ' + (current.codex.size + current.antigravity.size) + ' 个'));
      else if (current.kind !== 'session') connected.append(element('span', '', current.kind === 'review' ? '交接任务' : '邮件线程'));
      for (const agent of ['codex', 'antigravity'] as const) {
        const ids = [...current[agent]];
        if (ids.length === 1) {
          const link = element('a', 'mw-link', laneName[agent] + ' 会话 ↗');
          link.href = agentConversationHref(ids[0], agent);
          link.title = (current.events.find(e => e.session === ids[0] && e.sessionTitle)?.sessionTitle || laneName[agent]) + ' · ' + ids[0];
          connected.append(link);
        }
      }
      if (allTasks || current.kind === 'review' || current.kind === 'thread') {
        const note = element('span', 'mw-context-note', allTasks ? '含绑定会话的直接消息' : '含同期会话');
        note.title = allTasks ? '汇总绑定会话中的本人输入、自动任务和交接记录。圆点代表手动，方块代表自动。'
          : '展示从首封邮件前 30 分钟到最后一个节点后 30 分钟内的会话。同期活动仅作参考。';
        connected.append(note);
      }
      head.append(title, connected);
      const controls = element('div', 'mw-controls');
      const stream = element('div', 'mw-stream');
      stream.setAttribute('role', 'region');
      stream.setAttribute('aria-label', '任务时间轴');
      stream.tabIndex = 0;
      const filters = element('div', 'mw-filters');
      const order = button(newest ? '↓ 最新在前' : '↑ 时间正序', 'mw-order', () => {
        newest = !newest;
        scrollTop = 0;
        limit = 36;
        showMain();
        main.querySelector<HTMLElement>('.mw-order')?.focus({ preventScroll: true });
      });
      order.title = '切换时间排序';
      const all = current.events;
      const origins = element('div', 'mw-filters mw-modes');
      origins.setAttribute('role', 'group');
      origins.setAttribute('aria-label', '按发起方式筛选');
      const inLane = all.filter(e => lane === 'all' || laneOf(e) === lane);
      if (mode !== 'all' && !inLane.some(e => e.mode === mode)) mode = 'all';
      const filtered = inLane.filter(e => mode === 'all' || e.mode === mode);
      for (const key of ['all', 'manual', 'auto', 'unknown'] as const) {
        const count = key === 'all' ? inLane.length : inLane.filter(e => e.mode === key).length;
        if (!count) continue;
        const label = key === 'all' ? '全部来源' : modeName[key] + ' ' + count;
        const b = button(label, 'mw-filter mw-mode', () => {
          mode = key;
          axisLeft = 0;
          scrollTop = 0;
          limit = 36;
          showMain();
          main.querySelector<HTMLElement>('.mw-mode[aria-pressed="true"]')?.focus({ preventScroll: true });
        });
        b.dataset.mode = key;
        b.setAttribute('aria-pressed', String(mode === key));
        origins.append(b);
      }
      for (const key of ['all', 'codex', 'antigravity', 'mail'] as const) {
        const n = key === 'all' ? all.length : counts[key];
        if (!n && key !== 'all') continue;
        const b = button((key === 'all' ? '全部' : laneName[key]) + ' ' + n, 'mw-filter', () => {
          lane = key;
          axisLeft = 0;
          scrollTop = 0;
          limit = 36;
          showMain();
          main.querySelector<HTMLElement>('.mw-filter[aria-pressed="true"]')?.focus({ preventScroll: true });
        });
        b.dataset.lane = key;
        b.setAttribute('aria-pressed', String(lane === key));
        filters.append(b);
      }
      controls.append(filters, origins, order);

      function drawStream() {
        stream.replaceChildren();
        let previous = '';
        const shown = newest ? filtered.slice(-limit).reverse() : filtered.slice(0, limit);
        for (const event of shown) {
          const date = day(event.at);
          if (previous !== date) {
            const sep = element('div', 'mw-day', date);
            stream.append(sep);
            previous = date;
          }
          const row = element('article', 'mw-event');
          row.dataset.lane = laneOf(event);
          row.dataset.kind = event.kind;
          row.dataset.mode = event.mode;
          row.dataset.event = event.id;
          row.dataset.failed = String(!!event.failed);
          const precise = event.kind === 'delivery' || event.kind === 'handoff';
          const stamp = precise && event.at ? new Date(event.at).toTimeString().slice(0, 8) : time(event.at);
          const clock = element('time', 'mw-time', stamp);
          if (event.at) {
            clock.dateTime = new Date(event.at).toISOString();
            clock.title = new Date(event.at).toLocaleString('zh-CN', { hour12: false });
          }
          const block = element('div', 'mw-block');
          const toggle = button('', 'mw-open', () => {
            if (expanded.has(event.id)) {
              expanded.delete(event.id);
              openProofs.delete(event.id);
              if (event.promptRef) prompts.delete(event.promptRef);
            } else expanded.add(event.id);
            updateDetail();
            if (expanded.has(event.id)) {
              const region = stream.getBoundingClientRect();
              const bounds = row.getBoundingClientRect();
              const overflow = bounds.bottom - region.bottom + 8;
              if (overflow > 0) stream.scrollTop += Math.max(0, Math.min(overflow, bounds.top - region.top - 6));
            }
          });
          if (event.promptRef && !event.receipt) toggle.dataset.prompt = 'true';
          const first = element('span', 'mw-meta');
          const badge = element('span', 'mw-badge', modeName[event.mode]);
          badge.dataset.mode = event.mode;
          badge.title = modeDescription(event);
          first.append(badge);
          if (event.mail) {
            first.append(element('span', 'mw-envelope'), element('strong', '', event.label));
            if (event.mail.attachments.length) first.append(element('span', 'mw-attachment', event.mail.attachments.length + ' 个附件'));
          } else if (event.agent) {
            const contextual = allTasks || current.kind === 'review' || current.kind === 'thread';
            const shared = allTasks && (event.origins?.length ?? 0) > 1;
            const workLabel = shared ? '同期 ' + event.origins!.length + ' 项任务' : contextual ? '关联会话' : '工作轮次';
            if (event.mode === 'manual' || event.kind === 'delivery' || event.input === 'agent') {
              first.append(element('strong', '', event.label));
            } else {
              first.append(laneTag(event.agent), element('span', '', event.kind === 'work' ? workLabel : event.label));
            }
            const span = duration(event.at, event.end);
            if (span) first.append(element('span', 'mw-duration', span));
          }
          first.append(element('span', 'mw-chevron'));
          const summary = event.mail?.subject || (event.kind === 'work' ? (event.detail || event.label) : event.detail)
            || (event.mode === 'manual' ? '消息内容已隐藏' : '');
          const visibleSummary = (event.kind !== 'handoff' || event.receipt) && summary;
          toggle.append(first);
          if (visibleSummary) toggle.append(element('span', 'mw-summary', visibleSummary));
          toggle.setAttribute('aria-label', [time(event.at), modeName[event.mode], event.agent && laneName[event.agent], event.label, summary !== event.label && summary].filter(Boolean).join(' · '));
          block.append(toggle);
          if (event.kind === 'delivery' || event.input === 'agent') addConversationLink(block, event, true);
          const origins = (event.origins ?? []).flatMap(id => byId.get(id) ?? []).filter(t => t !== current);
          const showOrigin = !event.mail && event.kind !== 'delivery' && origins.length === 1 && (event.kind !== 'work' || allTasks);
          if (showOrigin) block.append(buttonForTask(origins[0]));
          const previousTask = event.follows && byId.get(event.follows);
          if (previousTask) block.append(buttonForTask(previousTask, undefined, '承接 · '));
          function updateDetail() {
            const open = expanded.has(event.id);
            toggle.setAttribute('aria-expanded', String(open));
            block.querySelector('.mw-detail')?.remove();
            if (open) {
              let prompt: HTMLElement | undefined;
              if (event.promptRef) {
                prompt = prompts.get(event.promptRef) ?? createPromptCard(event.promptRef, signal);
                prompts.set(event.promptRef, prompt);
              }
              const detail = eventBody(event, reply, prompt);
              const proof = detail.querySelector<HTMLDetailsElement>('.mw-delivery-proof');
              if (proof) {
                proof.open = openProofs.has(event.id);
                proof.addEventListener('toggle', () => {
                  if (!proof.isConnected) return;
                  if (proof.open) openProofs.add(event.id);
                  else openProofs.delete(event.id);
                });
              }
              if (!showOrigin && (event.kind !== 'work' || allTasks)) {
                for (const task of origins) detail.prepend(buttonForTask(task));
              }
              block.append(detail);
            }
          }
          updateDetail();
          row.append(clock, block);
          stream.append(row);
        }
        if (!filtered.length) stream.append(element('p', 'mb-empty', '当前筛选下暂无记录'));
        if (filtered.length > limit) {
          stream.append(button('再看 ' + Math.min(filtered.length - limit, 36) + ' 条', 'mw-more', () => {
            const top = stream.scrollTop;
            limit += 36;
            drawStream();
            stream.scrollTop = top;
          }));
        }
      }

      function jump(event: WorkflowEvent) {
        const visible = filtered.includes(event) ? filtered : all;
        axisLeft = visible === all ? 0 : main.querySelector('.mw-ruler')?.scrollLeft ?? 0;
        if (visible === all) { lane = 'all'; mode = 'all'; }
        const index = newest ? visible.length - 1 - visible.indexOf(event) : visible.indexOf(event);
        if (event.receipt) expanded.add(event.id);
        limit = Math.max(limit, index + 1);
        showMain();
        const updated = main.querySelector<HTMLElement>('.mw-stream')!;
        const row = updated.querySelectorAll<HTMLElement>('.mw-event')[index];
        if (row) {
          updated.scrollTop += row.getBoundingClientRect().top - updated.getBoundingClientRect().top - 30;
          row.dataset.located = 'true';
          row.querySelector('button')?.focus({ preventScroll: true });
        }
      }

      main.replaceChildren(head, overview(current, filtered, jump), controls, stream);
      drawStream();
      stream.scrollTop = scrollTop;
      const ruler = main.querySelector('.mw-ruler');
      if (ruler) ruler.scrollLeft = axisLeft;
    }

    mobileTasks.addEventListener('change', () => {
      const task = byId.get(mobileTasks.value);
      if (task) choose(task);
    });
    searchBox.addEventListener('input', () => {
      search = searchBox.value;
      listTop = 0;
      showTasks();
    });
    searchBox.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      const firstMatch = [...mobileTasks.options].find(option => option.value);
      const task = firstMatch && byId.get(firstMatch.value);
      if (task) choose(task);
    });
    showTasks();
    showMain();
    return panel;
  }

  function restoreScroll(host: HTMLElement) {
    const ruler = host.querySelector('.mw-ruler');
    if (ruler) ruler.scrollLeft = axisLeft;
    const list = host.querySelector('.mw-tasks');
    const stream = host.querySelector('.mw-stream');
    if (list) list.scrollTop = listTop;
    if (stream) {
      if (promptFocus && stream.contains(promptFocus)) promptFocus.focus({ preventScroll: true });
      promptFocus = null;
      for (const body of stream.querySelectorAll<HTMLElement>('.mw-prompt-body[data-scroll]')) {
        body.scrollTop = Number(body.dataset.scroll);
      }
      stream.scrollTop = scrollTop;
      if (anchor) {
        const row = [...stream.querySelectorAll<HTMLElement>('.mw-event')].find(e => e.dataset.event === anchor?.id);
        if (row) {
          stream.scrollTop += row.getBoundingClientRect().top - stream.getBoundingClientRect().top - anchor.offset;
          if (row.querySelector('.mw-proof')) row.dataset.located = 'true';
        }
      }
    }
  }
  return { render, saveScroll, restoreScroll };
}
