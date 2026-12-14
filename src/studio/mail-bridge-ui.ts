import '../styles/mail-bridge.css';
import '../styles/mail-workflow.css';
import { createWorkflowView } from './mail-workflow-ui';
import type {
  MailBridgeModelTier,
  MailBridgeSnapshot,
  MailFolderMessage,
  MailHistoryItem,
  MailThreadRecord,
} from '../data/mail-bridge-types';
import { element } from '../scripts/render-record';

const ENDPOINT = '/studio/mail-bridge.json';

type ActiveTab = 'workflow' | 'overview' | 'history' | 'service';
type HistoryFilter = 'all' | 'outbound' | 'inbound' | 'service' | 'error';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatUptime(startedAt: string | null): string {
  if (!startedAt) return '—';
  const ms = Date.now() - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return '刚刚启动';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  if (hr < 24) return `${hr} 小时 ${remMin} 分`;
  const days = Math.floor(hr / 24);
  return `${days} 天 ${hr % 24} 小时`;
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function makeBadge(label: string, tone: 'ok' | 'warn' | 'danger' | 'muted'): HTMLElement {
  const badge = element('span', 'mb-badge');
  badge.dataset.tone = tone;
  const dot = element('span', 'mb-badge-dot');
  dot.setAttribute('aria-hidden', 'true');
  badge.append(dot, document.createTextNode(label));
  return badge;
}

function makePill(text: string, tone?: 'out' | 'in' | 'svc' | 'star' | 'unread' | 'err'): HTMLElement {
  const pill = element('span', 'mb-pill', text);
  if (tone) pill.dataset.tone = tone;
  return pill;
}

function makeKpi(label: string, value: string | number, tone?: 'ok' | 'warn' | 'danger'): HTMLElement {
  const box = element('div', 'mb-kpi');
  if (tone) box.dataset.tone = tone;
  box.append(element('span', 'mb-kpi-label', label), element('span', 'mb-kpi-value', String(value)));
  return box;
}

export function mountMailBridge(root: HTMLElement): () => void {
  const lifetime = new AbortController();
  const host = element('div', 'mb-console');
  root.append(host);

  let snapshot: MailBridgeSnapshot | null = null;
  let busy = false;
  let generation = 0;
  let polling = false;
  let loadingFolder = false;
  let activeTab: ActiveTab = 'workflow';
  const workflowView = createWorkflowView(prefillReply, lifetime.signal);
  let activeFolder = 'Antigravity';
  let historyFilter: HistoryFilter = 'all';
  let historySearch = '';
  let feedbackText = '';
  let feedbackTone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral';
  let autoPollTimer: ReturnType<typeof setInterval> | null = null;

  // Compose form state
  let formTo = '';
  let formSubject = '';
  let formBody = '';
  let formFolder = 'Antigravity';
  let formFlag = false;
  let formInReplyTo = '';
  let formConversationId = '';
  let formAttachments = '';

  // Service settings draft state
  let settingsSyncedFromServer = false;
  let draftPollSeconds = 30;
  let draftArchiveFolder = 'Antigravity';
  let draftAutoFileInbound = true;
  let draftAutoStart = false;
  let draftModel: MailBridgeModelTier = '';

  function syncSettingsDraft(snap: MailBridgeSnapshot, force = false) {
    if (settingsSyncedFromServer && !force) return;
    draftPollSeconds = snap.sidecar.settings.pollSeconds;
    draftArchiveFolder = snap.sidecar.settings.archiveFolder;
    draftAutoFileInbound = snap.sidecar.settings.autoFileInbound;
    draftAutoStart = snap.sidecar.settings.autoStart;
    draftModel = snap.sidecar.settings.model;
    settingsSyncedFromServer = true;
  }

  function setFeedback(text: string, tone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral') {
    feedbackText = text;
    feedbackTone = tone;
  }

  async function requestGet(query = ''): Promise<MailBridgeSnapshot | null> {
    const res = await fetch(`${ENDPOINT}${query}`, {
      signal: lifetime.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const data = await res.json() as { snapshot?: MailBridgeSnapshot; error?: string };
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data.snapshot ?? null;
  }

  async function requestPost(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      signal: lifetime.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json() as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
    return data;
  }

  async function runAction(label: string, fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    generation++;
    setFeedback(`正在执行：${label}…`, 'neutral');
    render();
    try {
      await fn();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setFeedback(err instanceof Error ? err.message : `${label}失败。`, 'error');
    } finally {
      busy = false;
      if (host.isConnected) render();
    }
  }

  async function loadFolderIfNeeded() {
    if (loadingFolder || activeTab !== 'overview' || snapshot?.folderView || !snapshot?.auth.secretConfigured) return;
    loadingFolder = true;
    const folder = activeFolder;
    const ticket = generation;
    try {
      const synced = await requestGet('?sync=1&folder=' + encodeURIComponent(folder));
      if (!host.isConnected || !synced?.folderView || ticket !== generation || activeFolder !== folder) return;
      snapshot.folderView = synced.folderView;
      // Only replace the inbox so an in-progress reply keeps its focus and selection.
      host.querySelector('.mb-folder-inspector')?.replaceWith(renderFolderInspectorCard(snapshot));
    } catch (err) {
      if (host.isConnected && ticket === generation && activeTab === 'overview') {
        const message = err instanceof Error ? err.message : '无法读取文件夹';
        host.querySelector('.mb-folder-inspector .mb-empty')?.replaceChildren(message);
      }
    } finally {
      loadingFolder = false;
    }
  }

  function prefillReply(opts: {
    subject: string;
    messageId: string;
    conversationId: string | null;
    folder: string;
  }) {
    const cleanSubj = opts.subject.replace(/^(?:(?:re|fw|fwd|回复|答复)\s*[:：]\s*)+/i, '').trim();
    formSubject = cleanSubj ? `Re: ${cleanSubj}` : 'Re: Antigravity';
    formInReplyTo = opts.messageId;
    formConversationId = opts.conversationId ?? '';
    formFolder = opts.folder || snapshot?.sidecar.archiveFolder || 'Antigravity';
    activeTab = 'overview';
    setFeedback(
      `已自动填充回复上下文（${formConversationId ? `会话 ${formConversationId.slice(0, 8)}` : '按 Message-ID 串线'}），可直接撰写正文发送。`,
      'ok',
    );
    render();
    host.querySelector<HTMLTextAreaElement>('.mb-form textarea')?.focus();
  }

  function filterHistoryItems(items: MailHistoryItem[]): MailHistoryItem[] {
    const q = historySearch.trim().toLowerCase();
    return items.filter((it) => {
      if (historyFilter === 'outbound' && it.kind !== 'outbound') return false;
      if (historyFilter === 'inbound' && it.kind !== 'inbound') return false;
      if (historyFilter === 'service' && it.kind !== 'service') return false;
      if (historyFilter === 'error' && it.ok) return false;
      if (!q) return true;
      const haystack = [
        it.title,
        it.subtitle,
        it.bodyPreview ?? '',
        it.folder ?? '',
        it.messageId ?? '',
        it.conversationId ?? '',
        it.shortId ?? '',
        it.tier ?? '',
        it.mode ?? '',
        it.error ?? '',
        ...it.attachments,
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderStatusCard(snap: MailBridgeSnapshot): HTMLElement {
    const card = element('section', 'mb-card');
    const top = element('div', 'mb-top-bar');
    const pills = element('div', 'mb-status-group');

    const managedLabel = snap.sidecar.managedBy === 'wnc'
      ? '白夜城托管'
      : snap.sidecar.managedBy === 'external'
        ? '外部托管'
        : '';

    pills.append(
      makeBadge(
        `${snap.auth.address} · ${snap.auth.secretConfigured ? '授权码已配置' : '未配置授权码'}`,
        snap.auth.secretConfigured ? 'ok' : 'danger',
      ),
      makeBadge(
        snap.sidecar.running
          ? `回信守护运行中 · PID ${snap.sidecar.pid}${managedLabel ? ` (${managedLabel})` : ''} · ${formatUptime(snap.sidecar.startedAt)}`
          : (snap.sidecar.installed ? '回信守护已停止' : '回信守护未安装'),
        snap.sidecar.running ? 'ok' : 'warn',
      ),
      makeBadge(
        `SMTP :${snap.auth.smtpPort} ${snap.auth.smtpOk === true ? '连通' : snap.auth.smtpOk === false ? '异常' : '待测'}`,
        snap.auth.smtpOk === true ? 'ok' : snap.auth.smtpOk === false ? 'danger' : 'muted',
      ),
      makeBadge(
        `IMAP :${snap.auth.imapPort} ${snap.auth.imapOk === true ? '连通' : snap.auth.imapOk === false ? '异常' : '待测'}`,
        snap.auth.imapOk === true ? 'ok' : snap.auth.imapOk === false ? 'danger' : 'muted',
      ),
      makeBadge(
        `归档：${snap.sidecar.archiveFolder} · ${snap.sidecar.settings.autoStart ? '随白夜城自启' : '手动启停'}`,
        snap.sidecar.settings.autoStart ? 'ok' : 'muted',
      ),
    );

    const actions = element('div', 'mb-actions');

    if (!snap.sidecar.running) {
      const startBtn = element('button', 'mb-button', '启动回信守护');
      startBtn.type = 'button';
      startBtn.dataset.primary = 'true';
      startBtn.disabled = busy || !snap.sidecar.installed || !snap.auth.secretConfigured;
      startBtn.addEventListener('click', () => {
        void runAction('启动 163 零 Token 回信守护', async () => {
          const res = await requestPost({ action: 'start-service' });
          if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
          setFeedback(String(res.message ?? '守护已启动。'), res.ok ? 'ok' : 'error');
        });
      });
      actions.append(startBtn);
    } else {
      const restartBtn = element('button', 'mb-button', '重启守护');
      restartBtn.type = 'button';
      restartBtn.disabled = busy;
      restartBtn.addEventListener('click', () => {
        void runAction('重启 163 回信守护', async () => {
          const res = await requestPost({ action: 'restart-service' });
          if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
          setFeedback(String(res.message ?? '守护已重启。'), res.ok ? 'ok' : 'error');
        });
      });

      const stopBtn = element('button', 'mb-button', '停止守护');
      stopBtn.type = 'button';
      stopBtn.dataset.danger = 'true';
      stopBtn.disabled = busy;
      stopBtn.addEventListener('click', () => {
        void runAction('停止 163 回信守护', async () => {
          const res = await requestPost({ action: 'stop-service' });
          if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
          setFeedback(String(res.message ?? '守护已停止。'), res.ok ? 'warn' : 'error');
        });
      });
      actions.append(restartBtn, stopBtn);
    }

    const pollLiveBtn = element('button', 'mb-button', '立即拉取回信');
    pollLiveBtn.type = 'button';
    pollLiveBtn.disabled = busy;
    pollLiveBtn.addEventListener('click', () => {
      void runAction('立即拉取 163 远端回信', async () => {
        const res = await requestPost({ action: 'poll-now', dryRun: false });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '回信拉取完成。'), res.ok ? 'ok' : 'error');
      });
    });

    const checkBtn = element('button', 'mb-button', '测试连通');
    checkBtn.type = 'button';
    checkBtn.disabled = busy;
    checkBtn.addEventListener('click', () => {
      void runAction('测试 SMTP/IMAP 连通', async () => {
        const res = await requestPost({ action: 'check-auth' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '连通检查已完成。'), res.ok ? 'ok' : 'error');
      });
    });

    const refreshBtn = element('button', 'mb-button', '刷新');
    refreshBtn.type = 'button';
    refreshBtn.disabled = busy;
    refreshBtn.addEventListener('click', () => {
      if (activeTab === 'workflow') {
        void runAction('更新 Codex 和 agy 的工作轮次', async () => {
          const response = await fetch('/studio/dispatch.json', {
            method: 'POST', signal: lifetime.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'sync-agents', agent: 'all' }),
          });
          const result = await response.json() as { partial?: boolean; error?: string };
          const current = await requestGet();
          if (current) snapshot = current;
          if (!response.ok) throw new Error(result.error || '无法更新本机会话轮次');
          if (activeTab === 'workflow') {
            setFeedback(result.partial ? '部分轮次未能读取，已显示可用记录。' : '', 'warn');
          }
        });
        return;
      }
      void runAction('刷新服务状态与历史记录', async () => {
        const res = await requestPost({ action: 'refresh' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback('已刷新服务进程状态、日志与全部历史记录。', 'ok');
      });
    });

    actions.append(pollLiveBtn, checkBtn, refreshBtn);
    top.append(pills, actions);
    if (activeTab === 'service') card.append(top);

    if (feedbackText) {
      const fb = element('div', 'mb-feedback', feedbackText);
      fb.dataset.tone = feedbackTone;
      fb.setAttribute('role', 'status');
      card.append(fb);
    }

    const tabs = element('div', 'mb-tabs');
    tabs.setAttribute('role', 'tablist');
    const tabDefs: Array<{ id: ActiveTab; label: string }> = [
      { id: 'workflow', label: '协作时间轴' },
      { id: 'overview', label: '写信与收件' },
      { id: 'history', label: '邮件历史' },
      { id: 'service', label: '服务与日志' },
    ];
    for (const td of tabDefs) {
      const btn = element('button', 'mb-tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(activeTab === td.id));
      btn.append(document.createTextNode(td.label));
      btn.addEventListener('click', () => {
        activeTab = td.id;
        setFeedback('');
        render();
        host.querySelector<HTMLElement>('.mb-tab[aria-selected="true"]')?.focus({ preventScroll: true });
      });
      tabs.append(btn);
    }
    const nav = element('div', 'mb-navigation');
    nav.append(tabs);
    if (activeTab !== 'service') {
      const info = element('div', 'mw-sync');
      const updated = snap.workflow?.syncedAt;
      if (activeTab === 'workflow' && updated) {
        const clock = element('span', '', '轮次同步 ' + formatDateTime(new Date(updated).toISOString()).slice(11, 16));
        clock.title = formatDateTime(new Date(updated).toISOString());
        info.append(clock);
      }
      info.append(refreshBtn);
      nav.append(info);
    }
    card.classList.add('mb-navigation-card');
    card.prepend(nav);

    return card;
  }

  function renderComposeCard(snap: MailBridgeSnapshot): HTMLElement {
    const card = element('section', 'mb-card');
    const head = element('div', 'mb-card-head');
    const titles = element('div');
    titles.append(
      element('h3', 'mb-card-title', '快捷写信与自动归档'),
      element('p', 'mb-card-sub', `默认发给自己（${snap.auth.address}），投递后自动移入指定云端目录、保留未读状态并记入历史账本。`),
    );
    head.append(titles);
    card.append(head);

    const form = element('form', 'mb-form');
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const attachments = formAttachments
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      void runAction('通过 163 SMTP 发送并归档邮件', async () => {
        const res = await requestPost({
          action: 'send-mail',
          to: formTo,
          subject: formSubject,
          body: formBody,
          folder: formFolder,
          flag: formFlag,
          inReplyTo: formInReplyTo || undefined,
          conversationId: formConversationId || undefined,
          attachments,
        });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        if (res.ok) {
          formSubject = '';
          formBody = '';
          formAttachments = '';
          formInReplyTo = '';
          formConversationId = '';
          formFlag = false;
        }
        setFeedback(String(res.message ?? '发信已完成。'), res.ok ? 'ok' : 'error');
      });
    });

    if (formInReplyTo || formConversationId) {
      const ctxBar = element('div', 'mb-thread-pill');
      const ctxText = element(
        'span',
        '',
        `回复串线：${formConversationId ? `会话 ${formConversationId.slice(0, 8)}` : '未指定会话'}${formInReplyTo ? ` · In-Reply-To ${formInReplyTo.slice(0, 36)}…` : ''}`,
      );
      const clearBtn = element('button', 'mb-button', '清除回复绑定');
      clearBtn.type = 'button';
      clearBtn.dataset.small = 'true';
      clearBtn.addEventListener('click', () => {
        formInReplyTo = '';
        formConversationId = '';
        render();
      });
      ctxBar.append(ctxText, clearBtn);
      form.append(ctxBar);
    }

    const subjField = element('div', 'mb-field');
    subjField.append(element('label', 'mb-label', '邮件主题 (Subject)'));
    const subjInput = document.createElement('input');
    subjInput.className = 'mb-input';
    subjInput.type = 'text';
    subjInput.required = true;
    subjInput.placeholder = '例如：实验进度汇总 / 图5修改确认';
    subjInput.value = formSubject;
    subjInput.addEventListener('input', () => { formSubject = subjInput.value; });
    subjField.append(subjInput);

    const row = element('div', 'mb-field-row');
    const folderField = element('div', 'mb-field');
    folderField.append(element('label', 'mb-label', '自动归档云端目录'));
    const folderSelect = document.createElement('select');
    folderSelect.className = 'mb-select';
    const folderChoices = Array.from(new Set([
      ...snap.presetFolders,
      ...(snap.folderView?.watchedFolders ?? []),
      formFolder,
    ].filter(Boolean)));
    for (const f of folderChoices) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f === 'INBOX' ? 'INBOX（保留在收件箱）' : `${f}（自动归档并保留未读）`;
      if (f === formFolder) opt.selected = true;
      folderSelect.append(opt);
    }
    folderSelect.addEventListener('change', () => { formFolder = folderSelect.value; });
    folderField.append(folderSelect);

    const toField = element('div', 'mb-field');
    toField.append(element('label', 'mb-label', '收件人（留空默认发给自己）'));
    const toInput = document.createElement('input');
    toInput.className = 'mb-input';
    toInput.type = 'text';
    toInput.placeholder = snap.auth.address;
    toInput.value = formTo;
    toInput.addEventListener('input', () => { formTo = toInput.value; });
    toField.append(toInput);
    row.append(folderField, toField);

    const bodyField = element('div', 'mb-field');
    bodyField.append(element('label', 'mb-label', '正文内容 (Plain Text)'));
    const bodyTa = document.createElement('textarea');
    bodyTa.className = 'mb-textarea';
    bodyTa.placeholder = '输入正文内容；若绑定了会话 ID，将自动附加 [AGY-SID:...] 串线尾注。';
    bodyTa.value = formBody;
    bodyTa.addEventListener('input', () => { formBody = bodyTa.value; });
    bodyField.append(bodyTa);

    const attField = element('div', 'mb-field');
    attField.append(element('label', 'mb-label', '本地附件路径（可选，每行一个绝对路径，单次 ≤ 45 MB）'));
    const attTa = document.createElement('textarea');
    attTa.className = 'mb-textarea';
    attTa.dataset.compact = 'true';
    attTa.placeholder = '例如：D:\\Binich\\project\\SC2BA-Lab\\...\\fig_mech_frontline_attn_full19.png';
    attTa.value = formAttachments;
    attTa.addEventListener('input', () => { formAttachments = attTa.value; });
    attField.append(attTa);

    const checkRow = element('div', 'mb-check-row');
    const flagLabel = document.createElement('label');
    const flagCb = document.createElement('input');
    flagCb.type = 'checkbox';
    flagCb.checked = formFlag;
    flagCb.addEventListener('change', () => { formFlag = flagCb.checked; });
    flagLabel.append(flagCb, document.createTextNode('加挂 IMAP 红旗标星 (\\Flagged)'));

    const sendBtn = element('button', 'mb-button', busy ? '正在投递…' : '发送并自动归档');
    sendBtn.type = 'submit';
    sendBtn.dataset.primary = 'true';
    sendBtn.disabled = busy || !snap.auth.secretConfigured;

    checkRow.append(flagLabel, sendBtn);
    form.append(subjField, row, bodyField, attField, checkRow);
    card.append(form);
    return card;
  }

  function renderFolderMessageRow(msg: MailFolderMessage): HTMLElement {
    const item = element('article', 'mb-item');
    item.dataset.unread = String(!msg.seen);

    const top = element('div', 'mb-item-top');
    top.append(element('span', 'mb-item-subject', msg.subject));

    const badges = element('div', 'mb-actions');
    if (!msg.seen) badges.append(makePill('未读', 'unread'));
    if (msg.flagged) badges.append(makePill('★ 标星', 'star'));
    badges.append(makePill(msg.direction === 'outbound' ? 'Agent 发出' : '来信/回信', msg.direction === 'outbound' ? 'out' : 'in'));
    if (msg.conversationId) badges.append(makePill(`SID:${msg.conversationId.replace(/-/g, '').slice(0, 8)}`));
    top.append(badges);

    const meta = element('div', 'mb-item-meta');
    meta.append(
      element('span', '', `时间：${formatDateTime(msg.date)}`),
      element('span', '', `发件：${msg.from || '—'}`),
      element('span', '', `大小：${formatBytes(msg.sizeBytes)}`),
      element('span', '', `UID：${msg.uid}`),
    );

    const actions = element('div', 'mb-item-actions');
    const replyBtn = element('button', 'mb-button', '以此封邮件串线回复');
    replyBtn.type = 'button';
    replyBtn.dataset.small = 'true';
    replyBtn.addEventListener('click', () => {
      prefillReply({
        subject: msg.subject,
        messageId: msg.messageId,
        conversationId: msg.conversationId,
        folder: msg.folder,
      });
    });
    actions.append(replyBtn);

    if (msg.conversationId) {
      const shortId = msg.conversationId.replace(/-/g, '').slice(0, 8);
      const copyBtn = element('button', 'mb-button', `复制 [AGY:${shortId}]`);
      copyBtn.type = 'button';
      copyBtn.dataset.small = 'true';
      copyBtn.addEventListener('click', () => {
        void copyText(`[AGY:${shortId}]`).then((ok) => {
          setFeedback(ok ? `已复制定向标签 [AGY:${shortId}]。` : '复制失败，请手动复制。', ok ? 'ok' : 'warn');
          render();
        });
      });
      actions.append(copyBtn);
    }

    item.append(top, meta, actions);
    return item;
  }

  function renderFolderInspectorCard(snap: MailBridgeSnapshot): HTMLElement {
    const card = element('section', 'mb-card mb-folder-inspector');
    const fv = snap.folderView;

    const head = element('div', 'mb-card-head');
    const titles = element('div');
    titles.append(
      element('h3', 'mb-card-title', `云端文件夹实时视图 (${fv?.folder ?? activeFolder})`),
      element(
        'p',
        'mb-card-sub',
        fv
          ? `只读 BODY.PEEK 模式（绝不改变未读状态）· 共 ${fv.total} 封，未读 ${fv.unread} 封 · 同步于 ${formatDateTime(fv.syncedAt)}`
          : '点击目录按钮即可从 imap.163.com 只读拉取最新邮件头。',
      ),
    );
    const syncNowBtn = element('button', 'mb-button', '同步当前目录');
    syncNowBtn.type = 'button';
    syncNowBtn.dataset.small = 'true';
    syncNowBtn.disabled = busy;
    syncNowBtn.addEventListener('click', () => {
      void runAction(`只读同步 ${activeFolder}`, async () => {
        const res = await requestPost({ action: 'list-folder', folder: activeFolder, limit: 20 });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '目录已同步。'), res.ok ? 'ok' : 'warn');
      });
    });
    head.append(titles, syncNowBtn);

    const tabs = element('div', 'mb-folder-tabs');
    const tabNames = Array.from(new Set([
      ...(fv?.watchedFolders ?? snap.sidecar.watchedFolders),
      snap.sidecar.archiveFolder,
      'Antigravity',
      'INBOX',
    ]));
    for (const folderName of tabNames) {
      const btn = element('button', 'mb-button', folderName);
      btn.type = 'button';
      btn.dataset.small = 'true';
      btn.dataset.active = String(activeFolder === folderName);
      btn.disabled = busy;
      btn.addEventListener('click', () => {
        activeFolder = folderName;
        void runAction(`只读同步 ${folderName}`, async () => {
          const res = await requestPost({ action: 'list-folder', folder: folderName, limit: 20 });
          if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
          setFeedback(String(res.message ?? `已切换至 ${folderName}`), res.ok ? 'ok' : 'warn');
        });
      });
      tabs.append(btn);
    }
    card.append(head, tabs);

    if (fv?.error) {
      card.append(element('div', 'mb-feedback', `同步错误：${fv.error}`));
    } else if (!fv) {
      card.append(element('div', 'mb-empty', '尚未拉取云端邮件列表。点击上方文件夹名称即可只读查看邮件头（不会将未读邮件标为已读）。'));
    } else if (fv.messages.length === 0) {
      card.append(element('div', 'mb-empty', `${fv.folder} 目录当前为空（exists=${String(fv.exists)}）。`));
    } else {
      const list = element('div', 'mb-list');
      for (const msg of fv.messages) {
        list.append(renderFolderMessageRow(msg));
      }
      card.append(list);
    }

    const ruleHead = element('div', 'mb-card-head');
    ruleHead.append(element('h3', 'mb-card-title', '远端回信 4 级会话分发规则'));
    const rules = element('div', 'mb-rules-grid');
    const ruleItems: Array<[string, string]> = [
      ['Tier 1 · 显式指令覆盖', '主题含 [AGY:new] 强开新会话；[AGY:0554b078] 定向注入该会话。'],
      ['Tier 2 · RFC 邮件头直连', '在手机/电脑直接点「回复」，按 In-Reply-To / References 100% 续接原会话。'],
      ['Tier 3 · 尾注与主题兜底', '客户端丢头时，自动识别引用正文 [AGY-SID:...] 或 Re: 主题精准还原。'],
      ['Tier 4 · 主动发号施令', '向自己发新邮件且主题带 [AGY]，自动新开会话并在完成后自动归档。'],
    ];
    for (const [title, desc] of ruleItems) {
      const box = element('div', 'mb-rule-box');
      box.append(element('strong', '', title), element('span', '', desc));
      rules.append(box);
    }
    card.append(ruleHead, rules);
    return card;
  }

  function renderHistoryItemCard(it: MailHistoryItem): HTMLElement {
    const item = element('article', 'mb-item');
    item.dataset.kind = it.kind;
    item.dataset.ok = String(it.ok);

    const top = element('div', 'mb-item-top');
    top.append(element('span', 'mb-item-subject', it.title));

    const pills = element('div', 'mb-actions');
    if (it.kind === 'outbound') pills.append(makePill('Agent 发信', 'out'));
    else if (it.kind === 'inbound') pills.append(makePill('远端回信分发', 'in'));
    else pills.append(makePill('服务运维', 'svc'));

    if (!it.ok) pills.append(makePill('异常', 'err'));
    if (it.flagged) pills.append(makePill('★ 标星', 'star'));
    if (it.folder) pills.append(makePill(it.folder));
    if (it.shortId) pills.append(makePill(`SID:${it.shortId}`));
    if (it.tier) pills.append(makePill(it.tier));
    top.append(pills);

    const sub = element('div', 'mb-item-sub', it.subtitle);
    item.append(top, sub);

    if (it.bodyPreview) {
      item.append(element('div', 'mb-item-preview', it.bodyPreview));
    }

    const meta = element('div', 'mb-item-meta');
    meta.append(element('span', '', `时间：${formatDateTime(it.ts)}`));
    if (it.conversationId) meta.append(element('span', '', `会话：${it.conversationId}`));
    if (it.messageId) meta.append(element('span', '', `Message-ID：${it.messageId}`));
    if (it.attachments.length > 0) meta.append(element('span', '', `附件：${it.attachments.join(', ')}`));
    if (it.error) meta.append(element('span', '', `错误：${it.error}`));
    item.append(meta);

    if (it.kind !== 'service' && (it.messageId || it.conversationId)) {
      const actions = element('div', 'mb-item-actions');
      if (it.messageId) {
        const replyBtn = element('button', 'mb-button', '以此线程续写/回复');
        replyBtn.type = 'button';
        replyBtn.dataset.small = 'true';
        replyBtn.addEventListener('click', () => {
          prefillReply({
            subject: it.title,
            messageId: it.messageId ?? '',
            conversationId: it.conversationId,
            folder: it.folder ?? snapshot?.sidecar.archiveFolder ?? 'Antigravity',
          });
        });
        actions.append(replyBtn);
      }
      if (it.shortId) {
        const copyBtn = element('button', 'mb-button', `复制 [AGY:${it.shortId}]`);
        copyBtn.type = 'button';
        copyBtn.dataset.small = 'true';
        copyBtn.addEventListener('click', () => {
          void copyText(`[AGY:${it.shortId}]`).then((ok) => {
            setFeedback(ok ? `已复制 [AGY:${it.shortId}]。` : '复制失败。', ok ? 'ok' : 'warn');
            render();
          });
        });
        actions.append(copyBtn);
      }
      item.append(actions);
    }

    return item;
  }

  function renderThreadRow(thread: MailThreadRecord): HTMLElement {
    const item = element('article', 'mb-item');
    const top = element('div', 'mb-item-top');
    top.append(element('span', 'mb-item-subject', thread.subject));

    const pills = element('div', 'mb-actions');
    pills.append(
      makePill(`SID:${thread.shortId}`, 'out'),
      makePill(thread.folder),
      ...(thread.linkedFromInbound ? [makePill('入站回信绑定', 'in')] : []),
    );
    top.append(pills);

    const meta = element('div', 'mb-item-meta');
    meta.append(
      element('span', '', `会话：${thread.conversationId}`),
      element('span', '', `登记：${formatDateTime(thread.sentAt)}`),
      ...(thread.attachments.length > 0 ? [element('span', '', `附件：${thread.attachments.join(', ')}`)] : []),
    );

    const actions = element('div', 'mb-item-actions');
    const useBtn = element('button', 'mb-button', '按此线程发信');
    useBtn.type = 'button';
    useBtn.dataset.small = 'true';
    useBtn.addEventListener('click', () => {
      prefillReply({
        subject: thread.subject,
        messageId: thread.messageId,
        conversationId: thread.conversationId,
        folder: thread.folder,
      });
    });

    const copyTagBtn = element('button', 'mb-button', `复制 [AGY:${thread.shortId}]`);
    copyTagBtn.type = 'button';
    copyTagBtn.dataset.small = 'true';
    copyTagBtn.addEventListener('click', () => {
      void copyText(`[AGY:${thread.shortId}]`).then((ok) => {
        setFeedback(ok ? `已复制 [AGY:${thread.shortId}]，可在任意邮件主题前使用。` : '复制失败。', ok ? 'ok' : 'warn');
        render();
      });
    });

    actions.append(useBtn, copyTagBtn);
    item.append(top, meta, actions);
    return item;
  }

  function renderOverviewTab(snap: MailBridgeSnapshot): HTMLElement[] {
    const mainGrid = element('div', 'mb-main-grid');
    mainGrid.append(renderComposeCard(snap), renderFolderInspectorCard(snap));

    // Compact recent history preview + quick jump to full History tab
    const recentCard = element('section', 'mb-card');
    const head = element('div', 'mb-card-head');
    const titles = element('div');
    titles.append(
      element('h3', 'mb-card-title', `最近历史记录（展示最新 ${Math.min(5, snap.history.length)} / 共 ${snap.history.length} 条）`),
      element('p', 'mb-card-sub', '汇总 Agent 发信记录、远端回信分发审计与服务启停运维事件。'),
    );
    const jumpActions = element('div', 'mb-actions');
    const viewAllBtn = element('button', 'mb-button', '查看完整历史记录 →');
    viewAllBtn.type = 'button';
    viewAllBtn.dataset.small = 'true';
    viewAllBtn.addEventListener('click', () => {
      activeTab = 'history';
      render();
    });
    const manageBtn = element('button', 'mb-button', '服务配置与日志 →');
    manageBtn.type = 'button';
    manageBtn.dataset.small = 'true';
    manageBtn.addEventListener('click', () => {
      activeTab = 'service';
      render();
    });
    jumpActions.append(viewAllBtn, manageBtn);
    head.append(titles, jumpActions);
    recentCard.append(head);

    if (snap.history.length === 0) {
      recentCard.append(element('div', 'mb-empty', '尚无历史记录。发送邮件、测试连通或启停回信守护后将自动记录。'));
    } else {
      const list = element('div', 'mb-list');
      for (const it of snap.history.slice(0, 5)) {
        list.append(renderHistoryItemCard(it));
      }
      recentCard.append(list);
    }

    return [mainGrid, recentCard];
  }

  function renderHistoryTab(snap: MailBridgeSnapshot): HTMLElement[] {
    const stats = snap.historyStats;
    const kpiCard = element('section', 'mb-card');
    const kpiGrid = element('div', 'mb-kpi-grid');
    kpiGrid.append(
      makeKpi('Agent 发信记录', stats.totalOutbound, 'ok'),
      makeKpi('远端回信分发', stats.totalInbound, stats.totalInbound > 0 ? 'ok' : undefined),
      makeKpi('已绑定会话线程', stats.activeThreads),
      makeKpi('服务运维记录', stats.totalServiceEvents),
      makeKpi('异常事件', stats.totalErrors, stats.totalErrors > 0 ? 'danger' : 'ok'),
    );
    kpiCard.append(kpiGrid);

    const explorer = element('section', 'mb-card');
    const head = element('div', 'mb-card-head');
    const titles = element('div');
    titles.append(
      element('h3', 'mb-card-title', '统一历史记录时间线'),
      element('p', 'mb-card-sub', '可按类型筛选或搜索主题、会话 ID、Message-ID、附件名与正文摘要。'),
    );
    head.append(titles);

    const filterBar = element('div', 'mb-filter-bar');
    const filterGroup = element('div', 'mb-actions');
    const filterDefs: Array<{ id: HistoryFilter; label: string; count: number }> = [
      { id: 'all', label: '全部', count: snap.history.length },
      { id: 'outbound', label: '发信记录', count: stats.totalOutbound },
      { id: 'inbound', label: '回信分发', count: stats.totalInbound },
      { id: 'service', label: '服务运维', count: stats.totalServiceEvents },
      { id: 'error', label: '仅看异常', count: stats.totalErrors },
    ];

    const listHost = element('div', 'mb-list');
    const renderFilteredList = () => {
      listHost.replaceChildren();
      const filtered = filterHistoryItems(snap.history);
      if (filtered.length === 0) {
        listHost.append(element('div', 'mb-empty', historySearch.trim()
          ? `未找到匹配「${historySearch.trim()}」的历史记录。`
          : '当前筛选分类下暂无历史记录。'));
        return;
      }
      for (const item of filtered) {
        listHost.append(renderHistoryItemCard(item));
      }
    };

    for (const fd of filterDefs) {
      const btn = element('button', 'mb-button', `${fd.label} (${fd.count})`);
      btn.type = 'button';
      btn.dataset.small = 'true';
      btn.dataset.active = String(historyFilter === fd.id);
      btn.addEventListener('click', () => {
        historyFilter = fd.id;
        for (const sibling of filterGroup.querySelectorAll<HTMLButtonElement>('button')) {
          sibling.dataset.active = String(sibling === btn);
        }
        renderFilteredList();
      });
      filterGroup.append(btn);
    }

    const searchInput = document.createElement('input');
    searchInput.className = 'mb-input mb-search';
    searchInput.type = 'search';
    searchInput.placeholder = '搜索主题 / 会话 ID / Message-ID / 附件名…';
    searchInput.value = historySearch;
    searchInput.addEventListener('input', () => {
      historySearch = searchInput.value;
      renderFilteredList();
    });

    filterBar.append(filterGroup, searchInput);
    renderFilteredList();
    explorer.append(head, filterBar, listHost);

    // Registered thread registry card below
    const threadCard = element('section', 'mb-card');
    const tHead = element('div', 'mb-card-head');
    const tTitles = element('div');
    tTitles.append(
      element('h3', 'mb-card-title', `已登记会话线程账本 (${snap.threads.length})`),
      element('p', 'mb-card-sub', 'thread_registry.json 维护的 Message-ID ↔ Antigravity Conversation-ID 映射关系，直接回复任意已登记邮件均可精准命中会话。'),
    );
    tHead.append(tTitles);
    threadCard.append(tHead);

    if (snap.threads.length === 0) {
      threadCard.append(element('div', 'mb-empty', '尚无已登记的发信线程。'));
    } else {
      const tList = element('div', 'mb-list');
      for (const th of snap.threads) tList.append(renderThreadRow(th));
      threadCard.append(tList);
    }

    return [kpiCard, explorer, threadCard];
  }

  function renderServiceTab(snap: MailBridgeSnapshot): HTMLElement[] {
    syncSettingsDraft(snap, false);

    const grid = element('div', 'mb-main-grid');

    // Left: Runtime Telemetry & Lifecycle Controls
    const runtimeCard = element('section', 'mb-card');
    const rHead = element('div', 'mb-card-head');
    const rTitles = element('div');
    rTitles.append(
      element('h3', 'mb-card-title', '回信守护服务运行状态'),
      element('p', 'mb-card-sub', '纯本地 Python IMAP 轮询进程，闲置期间零 Token 消耗；支持在白夜城直接启停与自动托管。'),
    );
    rHead.append(rTitles);

    const kpiGrid = element('div', 'mb-kpi-grid');
    kpiGrid.append(
      makeKpi('当前状态', snap.sidecar.running ? '运行中' : '已停止', snap.sidecar.running ? 'ok' : 'warn'),
      makeKpi('进程 PID', snap.sidecar.pid ?? '—'),
      makeKpi('运行时长', snap.sidecar.running ? formatUptime(snap.sidecar.startedAt) : '—'),
      makeKpi('托管方式', snap.sidecar.managedBy === 'wnc' ? '白夜城托管' : snap.sidecar.managedBy === 'external' ? '外部启动' : '未运行'),
      makeKpi('已去重邮件', snap.sidecar.processedCount),
      makeKpi('轮询间隔', `${snap.sidecar.pollSeconds}s`),
    );

    const ctrlRow = element('div', 'mb-actions');
    const startBtn = element('button', 'mb-button', '启动守护');
    startBtn.type = 'button';
    startBtn.dataset.primary = 'true';
    startBtn.disabled = busy || snap.sidecar.running || !snap.sidecar.installed || !snap.auth.secretConfigured;
    startBtn.addEventListener('click', () => {
      void runAction('启动 163 零 Token 回信守护', async () => {
        const res = await requestPost({ action: 'start-service' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '守护已启动。'), res.ok ? 'ok' : 'error');
      });
    });

    const restartBtn = element('button', 'mb-button', '重启守护');
    restartBtn.type = 'button';
    restartBtn.disabled = busy || !snap.sidecar.installed || !snap.auth.secretConfigured;
    restartBtn.addEventListener('click', () => {
      void runAction('重启 163 回信守护', async () => {
        const res = await requestPost({ action: 'restart-service' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '守护已重启。'), res.ok ? 'ok' : 'error');
      });
    });

    const stopBtn = element('button', 'mb-button', '停止守护');
    stopBtn.type = 'button';
    stopBtn.dataset.danger = 'true';
    stopBtn.disabled = busy || !snap.sidecar.running;
    stopBtn.addEventListener('click', () => {
      void runAction('停止 163 回信守护', async () => {
        const res = await requestPost({ action: 'stop-service' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '守护已停止。'), res.ok ? 'warn' : 'error');
      });
    });

    const dryBtn = element('button', 'mb-button', '安全演练 (Dry-Run)');
    dryBtn.type = 'button';
    dryBtn.disabled = busy;
    dryBtn.addEventListener('click', () => {
      void runAction('安全演练 IMAP 路由', async () => {
        const res = await requestPost({ action: 'poll-now', dryRun: true });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '演练完成。'), res.ok ? 'ok' : 'warn');
      });
    });

    ctrlRow.append(startBtn, restartBtn, stopBtn, dryBtn);

    // Folder UID watermarks
    const wmTitle = element('div', 'mb-label', `监听目录与 UID 水位线（最近更新：${formatDateTime(snap.sidecar.stateUpdatedAt)}）`);
    const wmGrid = element('div', 'mb-watermarks');
    const wmEntries = Object.entries(snap.sidecar.folderWatermarks);
    if (wmEntries.length === 0) {
      for (const f of snap.sidecar.watchedFolders) {
        const box = element('div', 'mb-wm-item');
        box.append(element('strong', '', f), element('span', '', '尚未初始化水位（首次启动或拉取后自动记录）'));
        wmGrid.append(box);
      }
    } else {
      for (const [folderName, wm] of wmEntries) {
        const box = element('div', 'mb-wm-item');
        box.append(
          element('strong', '', folderName),
          element('span', '', `Last UID: ${wm.lastUid}`),
          element('span', '', `UIDVALIDITY: ${wm.uidvalidity ?? '—'}`),
        );
        wmGrid.append(box);
      }
    }

    runtimeCard.append(rHead, kpiGrid, ctrlRow, wmTitle, wmGrid);

    // Right: Persistent Service Configuration Form
    const cfgCard = element('section', 'mb-card');
    const cHead = element('div', 'mb-card-head');
    const cTitles = element('div');
    cTitles.append(
      element('h3', 'mb-card-title', '服务运行参数配置'),
      element('p', 'mb-card-sub', `保存至 service_settings.json；若守护正在运行，保存后将自动重启使配置立即生效。上次保存：${formatDateTime(snap.sidecar.settings.updatedAt)}`),
    );
    cHead.append(cTitles);

    const cfgForm = element('form', 'mb-form');
    cfgForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void runAction('保存并应用回信守护配置', async () => {
        const res = await requestPost({
          action: 'save-settings',
          pollSeconds: draftPollSeconds,
          archiveFolder: draftArchiveFolder,
          autoFileInbound: draftAutoFileInbound,
          autoStart: draftAutoStart,
          model: draftModel,
          restartIfRunning: true,
        });
        if (res.snapshot) {
          snapshot = res.snapshot as MailBridgeSnapshot;
          syncSettingsDraft(snapshot, true);
        }
        setFeedback(String(res.message ?? '服务配置已保存。'), res.ok ? 'ok' : 'error');
      });
    });

    const row1 = element('div', 'mb-field-row');
    const pollField = element('div', 'mb-field');
    pollField.append(element('label', 'mb-label', 'IMAP 轮询间隔（秒，10~3600）'));
    const pollInput = document.createElement('input');
    pollInput.className = 'mb-input';
    pollInput.type = 'number';
    pollInput.min = '10';
    pollInput.max = '3600';
    pollInput.value = String(draftPollSeconds);
    pollInput.addEventListener('input', () => {
      const n = Number(pollInput.value);
      if (Number.isFinite(n)) draftPollSeconds = n;
    });
    pollField.append(pollInput);

    const archField = element('div', 'mb-field');
    archField.append(element('label', 'mb-label', '默认自动归档云端目录'));
    const archSelect = document.createElement('select');
    archSelect.className = 'mb-select';
    const archChoices = Array.from(new Set([...snap.presetFolders.filter((f) => f !== 'INBOX'), draftArchiveFolder]));
    for (const f of archChoices) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f;
      if (f === draftArchiveFolder) opt.selected = true;
      archSelect.append(opt);
    }
    archSelect.addEventListener('change', () => { draftArchiveFolder = archSelect.value; });
    archField.append(archSelect);
    row1.append(pollField, archField);

    // Quick poll interval buttons
    const presetRow = element('div', 'mb-actions');
    presetRow.append(element('span', 'mb-label', '快捷轮询档位：'));
    for (const sec of [15, 30, 60, 120]) {
      const b = element('button', 'mb-button', `${sec}s`);
      b.type = 'button';
      b.dataset.small = 'true';
      b.dataset.active = String(draftPollSeconds === sec);
      b.addEventListener('click', () => {
        draftPollSeconds = sec;
        pollInput.value = String(sec);
        for (const sib of presetRow.querySelectorAll<HTMLButtonElement>('button')) {
          sib.dataset.active = String(sib === b);
        }
      });
      presetRow.append(b);
    }

    const modelField = element('div', 'mb-field');
    modelField.append(element('label', 'mb-label', '远端回信分发默认模型档位（可选）'));
    const modelSelect = document.createElement('select');
    modelSelect.className = 'mb-select';
    const modelOpts: Array<[MailBridgeModelTier, string]> = [
      ['', '继承 Antigravity 默认模型'],
      ['flash', 'flash（响应最快，适合日常巡检）'],
      ['pro', 'pro（深度分析与论文/代码任务）'],
      ['flash_lite', 'flash_lite（极轻快速回复）'],
    ];
    for (const [val, label] of modelOpts) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (val === draftModel) opt.selected = true;
      modelSelect.append(opt);
    }
    modelSelect.addEventListener('change', () => { draftModel = modelSelect.value as MailBridgeModelTier; });
    modelField.append(modelSelect);

    const cbGroup = element('div', 'mb-form');
    const cb1Row = element('div', 'mb-check-row');
    const cb1Label = document.createElement('label');
    const cb1 = document.createElement('input');
    cb1.type = 'checkbox';
    cb1.checked = draftAutoFileInbound;
    cb1.addEventListener('change', () => { draftAutoFileInbound = cb1.checked; });
    cb1Label.append(cb1, document.createTextNode('自动将匹配的入站回信从 INBOX 移入归档目录（保持收件箱整洁）'));
    cb1Row.append(cb1Label);

    const cb2Row = element('div', 'mb-check-row');
    const cb2Label = document.createElement('label');
    const cb2 = document.createElement('input');
    cb2.type = 'checkbox';
    cb2.checked = draftAutoStart;
    cb2.addEventListener('change', () => { draftAutoStart = cb2.checked; });
    cb2Label.append(cb2, document.createTextNode('随白夜城启动自动在后台拉起 163 回信守护'));
    cb2Row.append(cb2Label);
    cbGroup.append(cb1Row, cb2Row);

    const saveRow = element('div', 'mb-actions');
    const saveBtn = element('button', 'mb-button', snap.sidecar.running ? '保存配置并重启守护' : '保存服务配置');
    saveBtn.type = 'submit';
    saveBtn.dataset.primary = 'true';
    saveBtn.disabled = busy;
    saveRow.append(saveBtn);

    cfgForm.append(row1, presetRow, modelField, cbGroup, saveRow);
    cfgCard.append(cHead, cfgForm);

    grid.append(runtimeCard, cfgCard);

    // Bottom: Live Daemon Log Viewer + Service Operations Log
    const logGrid = element('div', 'mb-ledger-grid');

    const logCard = element('section', 'mb-card');
    const lHead = element('div', 'mb-card-head');
    const lTitles = element('div');
    lTitles.append(
      element('h3', 'mb-card-title', `守护实时运行日志 (${snap.sidecar.logLines.length} 行)`),
      element('p', 'mb-card-sub', `bridge_daemon.log · 更新于 ${formatDateTime(snap.sidecar.logUpdatedAt)}`),
    );
    const lActions = element('div', 'mb-actions');
    const refreshLogBtn = element('button', 'mb-button', '刷新日志');
    refreshLogBtn.type = 'button';
    refreshLogBtn.dataset.small = 'true';
    refreshLogBtn.disabled = busy;
    refreshLogBtn.addEventListener('click', () => {
      void runAction('刷新守护日志', async () => {
        const res = await requestPost({ action: 'refresh' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback('已刷新守护运行日志。', 'ok');
      });
    });
    const clearLogBtn = element('button', 'mb-button', '清空日志');
    clearLogBtn.type = 'button';
    clearLogBtn.dataset.small = 'true';
    clearLogBtn.disabled = busy;
    clearLogBtn.addEventListener('click', () => {
      void runAction('清空守护运行日志', async () => {
        const res = await requestPost({ action: 'clear-log' });
        if (res.snapshot) snapshot = res.snapshot as MailBridgeSnapshot;
        setFeedback(String(res.message ?? '日志已清空。'), 'ok');
      });
    });
    lActions.append(refreshLogBtn, clearLogBtn);
    lHead.append(lTitles, lActions);
    logCard.append(lHead);

    const logBox = element(
      'pre',
      'mb-log-box',
      snap.sidecar.logLines.length > 0
        ? snap.sidecar.logLines.join('\n')
        : '尚无守护输出日志。点击「启动守护」后，IMAP 轮询、水位初始化与远端回信分发输出将实时记录在此。',
    );
    logCard.append(logBox);

    const opsCard = element('section', 'mb-card');
    const oHead = element('div', 'mb-card-head');
    const oTitles = element('div');
    oTitles.append(
      element('h3', 'mb-card-title', `服务启停与操作日志 (${snap.serviceEvents.length})`),
      element('p', 'mb-card-sub', '记录每次启停守护、修改配置、测试连通与手动巡检的结果。'),
    );
    oHead.append(oTitles);
    opsCard.append(oHead);

    if (snap.serviceEvents.length === 0) {
      opsCard.append(element('div', 'mb-empty', '尚无服务运维操作记录。'));
    } else {
      const opsList = element('div', 'mb-list');
      for (const ev of snap.serviceEvents.slice(0, 15)) {
        const item = element('article', 'mb-item');
        item.dataset.kind = 'service';
        item.dataset.ok = String(ev.ok);
        const top = element('div', 'mb-item-top');
        top.append(element('span', 'mb-item-subject', ev.summary));
        const pills = element('div', 'mb-actions');
        pills.append(
          makePill(ev.action, 'svc'),
          makePill(ev.ok ? '正常' : '失败', ev.ok ? 'out' : 'err'),
          ...(ev.pid ? [makePill(`PID ${ev.pid}`)] : []),
        );
        top.append(pills);
        const meta = element('div', 'mb-item-meta');
        meta.append(
          element('span', '', `时间：${formatDateTime(ev.ts)}`),
          ...(ev.detail ? [element('span', '', ev.detail)] : []),
        );
        item.append(top, meta);
        opsList.append(item);
      }
      opsCard.append(opsList);
    }

    logGrid.append(logCard, opsCard);
    return [grid, logGrid];
  }

  function render() {
    workflowView.saveScroll(host);
    host.replaceChildren();
    if (!snapshot) {
      const loading = element('section', 'mb-card');
      loading.append(element('p', 'mb-card-sub', feedbackText || '正在读取协作任务与邮件记录…'));
      host.append(loading);
      return;
    }

    const parts: HTMLElement[] = [renderStatusCard(snapshot)];
    if (activeTab === 'workflow') parts.push(workflowView.render(snapshot));
    else if (activeTab === 'overview') parts.push(...renderOverviewTab(snapshot));
    else if (activeTab === 'history') parts.push(...renderHistoryTab(snapshot));
    else parts.push(...renderServiceTab(snapshot));

    host.append(...parts);
    workflowView.restoreScroll(host);
    if (activeTab === 'overview' && !busy) void loadFolderIfNeeded();
  }

  function editing() {
    const focused = document.activeElement;
    if (host.querySelector('.mw-reader[open]')) return true;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode?.parentElement?.closest('.mw-prompt')) return true;
    return focused && host.contains(focused) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName);
  }

  // Poll local receipts only. A manual refresh also updates the stored session index.
  autoPollTimer = setInterval(() => {
    if (!snapshot || busy || polling || loadingFolder || document.hidden || !host.isConnected || editing()) return;
    const ticket = generation;
    polling = true;
    void requestGet()
      .then((snap) => {
        if (!host.isConnected || !snap || busy || ticket !== generation || editing()) return;
        snapshot = snap;
        render();
      })
      .catch(() => { /* Keep the previous snapshot until the next local read. */ })
      .finally(() => { polling = false; });
  }, 15_000);

  render();
  void requestGet('?refresh=1')
    .then((snap) => {
      if (!host.isConnected || !snap) return;
      snapshot = snap;
      syncSettingsDraft(snap, true);
      activeFolder = snap.sidecar.archiveFolder || 'Antigravity';
      formFolder = activeFolder;
      render();
    })
    .catch((err) => {
      if (!host.isConnected || (err as Error)?.name === 'AbortError') return;
      setFeedback(err instanceof Error ? err.message : '无法读取协作记录。', 'error');
      render();
    });

  return () => {
    if (autoPollTimer) clearInterval(autoPollTimer);
    lifetime.abort();
    host.remove();
  };
}
