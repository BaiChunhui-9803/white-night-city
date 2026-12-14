import { execFile, spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, normalize, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readMailWorkflowSource } from './mail-workflow-source.ts';
import { enrichMailWorkflow } from './mail-workflow-activity.ts';
import type {
  MailAuditRecord,
  MailBridgeAuthStatus,
  MailBridgeModelTier,
  MailBridgeServiceSettings,
  MailBridgeSidecarStatus,
  MailBridgeSnapshot,
  MailFolderMessage,
  MailFolderSnapshot,
  MailHistoryItem,
  MailHistoryStats,
  MailPollResult,
  MailSendResult,
  MailSentRecord,
  MailServiceEventAction,
  MailServiceEventRecord,
  MailThreadRecord,
} from '../data/mail-bridge-types.ts';

const execFileAsync = promisify(execFile);

const HOME = process.env.WNC_MAIL_HOME || homedir();
const DEFAULT_PYTHON = process.env.WNC_PYTHON_BIN || 'D:\\CodeEnv\\anaconda3\\python.exe';
const PYTHON_EXEC_ENV = {
  ...process.env,
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1',
};

const STATE_DIR = join(HOME, '.gemini', 'config', 'sidecars', 'email-163-reply-bridge', 'state');

export const MAIL_BRIDGE_PATHS = {
  secretFile: join(HOME, '.secrets', 'netease_163_smtp.json'),
  sendScript: join(HOME, '.gemini', 'config', 'skills', 'email-163-smtp', 'scripts', 'send_163_email.py'),
  listScript: join(HOME, '.gemini', 'config', 'skills', 'email-163-smtp', 'scripts', 'list_163_folder.py'),
  sidecarDir: join(HOME, '.gemini', 'config', 'sidecars', 'email-163-reply-bridge'),
  sidecarConfig: join(HOME, '.gemini', 'config', 'sidecars', 'email-163-reply-bridge', 'sidecar.json'),
  bridgeScript: join(HOME, '.gemini', 'config', 'sidecars', 'email-163-reply-bridge', 'imap_reply_bridge.py'),
  stateDir: STATE_DIR,
  threadRegistry: join(STATE_DIR, 'thread_registry.json'),
  bridgeState: join(STATE_DIR, 'bridge_state.json'),
  auditLog: join(STATE_DIR, 'dispatch_audit.jsonl'),
  sentHistory: join(STATE_DIR, 'sent_history.jsonl'),
  serviceSettings: join(STATE_DIR, 'service_settings.json'),
  serviceEvents: join(STATE_DIR, 'service_events.jsonl'),
  daemonLog: join(STATE_DIR, 'bridge_daemon.log'),
  daemonPid: join(STATE_DIR, 'bridge_daemon.pid.json'),
} as const;

export const PRESET_FOLDERS = [
  'Antigravity',
  'Antigravity/Paper',
  'Antigravity/Experiments',
  'Antigravity/Daily',
  'INBOX',
];

const DEFAULT_SETTINGS: MailBridgeServiceSettings = {
  pollSeconds: 30,
  archiveFolder: 'Antigravity',
  autoFileInbound: true,
  autoStart: false,
  model: '',
  updatedAt: null,
};

export class MailBridgeInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'MailBridgeInputError';
    this.status = status;
  }
}

let cachedAuthCheck: {
  smtpOk: boolean | null;
  imapOk: boolean | null;
  smtpDetail: string | null;
  imapDetail: string | null;
  checkedAt: string;
} | null = null;

let cachedFolderView: MailFolderSnapshot | null = null;
let cachedProcProbe: {
  at: number;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  managedBy: 'wnc' | 'external' | 'none';
} | null = null;
let manuallyStopped = false;
let lastAutoEnsureAt = 0;

function resolvePythonBin(): string {
  if (existsSync(DEFAULT_PYTHON)) return DEFAULT_PYTHON;
  return 'python';
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function appendServiceEvent(
  event: Omit<MailServiceEventRecord, 'ts'>,
  eventsPath = MAIL_BRIDGE_PATHS.serviceEvents,
): void {
  try {
    mkdirSync(dirname(eventsPath), { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    appendFileSync(eventsPath, line + '\n', 'utf8');
  } catch {
    // Non-fatal logging failure
  }
}

function readTailLines(filePath: string, maxLines = 60): { lines: string[]; updatedAt: string | null } {
  if (!existsSync(filePath)) return { lines: [], updatedAt: null };
  try {
    const st = statSync(filePath);
    const maxBytes = 64 * 1024;
    const len = Math.min(st.size, maxBytes);
    const start = Math.max(0, st.size - len);
    const buf = Buffer.alloc(len);
    const fd = openSync(filePath, 'r');
    try {
      readSync(fd, buf, 0, len, start);
    } finally {
      closeSync(fd);
    }
    const text = buf.toString('utf8').replace(/\r\n/g, '\n');
    const allLines = text.split('\n');
    if (start > 0 && allLines.length > 1) allLines.shift();
    const nonEmpty = allLines.filter((l) => l.trim().length > 0);
    return {
      lines: nonEmpty.slice(-maxLines),
      updatedAt: new Date(st.mtimeMs).toISOString(),
    };
  } catch {
    return { lines: [], updatedAt: null };
  }
}

function readSidecarDefaultsFromJson(): Partial<MailBridgeServiceSettings> {
  const cfg = readJsonFile<Record<string, unknown>>(MAIL_BRIDGE_PATHS.sidecarConfig);
  const args = Array.isArray(cfg?.args) ? cfg.args.map(String) : [];
  const out: Partial<MailBridgeServiceSettings> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--poll-seconds' && args[i + 1]) {
      const n = Number(args[i + 1]);
      if (Number.isFinite(n) && n >= 10) out.pollSeconds = Math.floor(n);
    }
    if (args[i] === '--archive-folder' && args[i + 1]) out.archiveFolder = args[i + 1];
    if (args[i] === '--no-auto-file') out.autoFileInbound = false;
    if (args[i] === '--model' && args[i + 1]) {
      const m = args[i + 1];
      if (m === 'flash' || m === 'pro' || m === 'flash_lite') out.model = m;
    }
  }
  return out;
}

export function readServiceSettings(settingsPath = MAIL_BRIDGE_PATHS.serviceSettings): MailBridgeServiceSettings {
  const sidecarDefaults = readSidecarDefaultsFromJson();
  const saved = readJsonFile<Record<string, unknown>>(settingsPath);
  const pollRaw = typeof saved?.pollSeconds === 'number'
    ? saved.pollSeconds
    : (sidecarDefaults.pollSeconds ?? DEFAULT_SETTINGS.pollSeconds);
  const pollSeconds = Math.max(10, Math.min(3600, Math.floor(pollRaw)));
  const archiveFolder = typeof saved?.archiveFolder === 'string' && saved.archiveFolder.trim()
    ? saved.archiveFolder.trim()
    : (sidecarDefaults.archiveFolder ?? DEFAULT_SETTINGS.archiveFolder);
  const autoFileInbound = typeof saved?.autoFileInbound === 'boolean'
    ? saved.autoFileInbound
    : (sidecarDefaults.autoFileInbound ?? DEFAULT_SETTINGS.autoFileInbound);
  const autoStart = typeof saved?.autoStart === 'boolean' ? saved.autoStart : DEFAULT_SETTINGS.autoStart;
  const rawModel = saved?.model ?? sidecarDefaults.model ?? '';
  const model: MailBridgeModelTier = (rawModel === 'flash' || rawModel === 'pro' || rawModel === 'flash_lite') ? rawModel : '';
  const updatedAt = typeof saved?.updatedAt === 'string' ? saved.updatedAt : null;

  return { pollSeconds, archiveFolder, autoFileInbound, autoStart, model, updatedAt };
}

export function writeServiceSettings(
  patch: {
    pollSeconds?: unknown;
    archiveFolder?: unknown;
    autoFileInbound?: unknown;
    autoStart?: unknown;
    model?: unknown;
  },
  settingsPath = MAIL_BRIDGE_PATHS.serviceSettings,
): MailBridgeServiceSettings {
  const current = readServiceSettings(settingsPath);
  let pollSeconds = current.pollSeconds;
  if (patch.pollSeconds !== undefined) {
    const n = Number(patch.pollSeconds);
    if (!Number.isFinite(n) || n < 10 || n > 3600) {
      throw new MailBridgeInputError('轮询间隔需在 10 到 3600 秒之间。');
    }
    pollSeconds = Math.floor(n);
  }
  const archiveFolder = patch.archiveFolder !== undefined
    ? validateFolderName(patch.archiveFolder)
    : current.archiveFolder;
  const autoFileInbound = typeof patch.autoFileInbound === 'boolean'
    ? patch.autoFileInbound
    : current.autoFileInbound;
  const autoStart = typeof patch.autoStart === 'boolean' ? patch.autoStart : current.autoStart;

  let model: MailBridgeModelTier = current.model;
  if (patch.model !== undefined) {
    const m = String(patch.model ?? '').trim();
    if (m !== '' && m !== 'flash' && m !== 'pro' && m !== 'flash_lite') {
      throw new MailBridgeInputError('模型档位仅支持默认、flash、pro 或 flash_lite。');
    }
    model = m;
  }

  const next: MailBridgeServiceSettings = {
    pollSeconds,
    archiveFolder,
    autoFileInbound,
    autoStart,
    model,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(settingsPath, next);
  return next;
}

/**
 * Strictly reads ONLY non-secret connection metadata from the private config file.
 * The authorization code (`auth_code`) is never returned, serialized, or logged.
 */
export function readSanitizedAuthMetadata(secretFilePath = MAIL_BRIDGE_PATHS.secretFile): MailBridgeAuthStatus {
  const defaults = {
    address: 'bch980311@163.com',
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    imapHost: 'imap.163.com',
    imapPort: 993,
  };
  let secretConfigured = false;
  let address = defaults.address;
  let smtpHost = defaults.smtpHost;
  let smtpPort = defaults.smtpPort;
  let imapHost = defaults.imapHost;
  let imapPort = defaults.imapPort;

  const raw = readJsonFile<Record<string, unknown>>(secretFilePath);
  if (raw) {
    if (typeof raw.address === 'string' && raw.address.trim()) address = raw.address.trim();
    if (typeof raw.smtp_host === 'string' && raw.smtp_host.trim()) smtpHost = raw.smtp_host.trim();
    if (typeof raw.smtp_port === 'number' && Number.isFinite(raw.smtp_port)) smtpPort = raw.smtp_port;
    if (typeof raw.imap_host === 'string' && raw.imap_host.trim()) imapHost = raw.imap_host.trim();
    if (typeof raw.imap_port === 'number' && Number.isFinite(raw.imap_port)) imapPort = raw.imap_port;
    secretConfigured = typeof raw.auth_code === 'string' && raw.auth_code.trim().length > 0;
  } else if (process.env.NETEASE_163_SMTP_AUTH?.trim()) {
    secretConfigured = true;
  }

  return {
    address,
    smtpHost,
    smtpPort,
    imapHost,
    imapPort,
    secretConfigured,
    smtpOk: cachedAuthCheck?.smtpOk ?? null,
    imapOk: cachedAuthCheck?.imapOk ?? null,
    smtpDetail: cachedAuthCheck?.smtpDetail ?? null,
    imapDetail: cachedAuthCheck?.imapDetail ?? null,
    checkedAt: cachedAuthCheck?.checkedAt ?? null,
  };
}

export function parseThreadRegistry(filePath = MAIL_BRIDGE_PATHS.threadRegistry): MailThreadRecord[] {
  const raw = readJsonFile<Record<string, unknown>>(filePath);
  const byMid = raw?.by_message_id;
  if (!byMid || typeof byMid !== 'object') return [];
  const items: MailThreadRecord[] = [];
  for (const [messageId, val] of Object.entries(byMid as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const rec = val as Record<string, unknown>;
    const conversationId = typeof rec.conversation_id === 'string' ? rec.conversation_id : '';
    if (!conversationId) continue;
    const shortId = typeof rec.short_id === 'string' && rec.short_id
      ? rec.short_id
      : conversationId.replace(/-/g, '').slice(0, 8).toLowerCase();
    items.push({
      messageId,
      conversationId,
      shortId,
      projectId: typeof rec.project_id === 'string' ? rec.project_id : null,
      subject: typeof rec.subject === 'string' ? rec.subject : '(无主题)',
      folder: typeof rec.folder === 'string' && rec.folder.trim() ? rec.folder.trim() : 'Antigravity',
      inReplyTo: typeof rec.in_reply_to === 'string' ? rec.in_reply_to : null,
      sentAt: typeof rec.sent_at === 'string'
        ? rec.sent_at
        : (typeof rec.updated_at === 'string' ? rec.updated_at : null),
      attachments: Array.isArray(rec.attachments)
        ? rec.attachments.filter((x): x is string => typeof x === 'string')
        : [],
      linkedFromInbound: Boolean(rec.linked_from_inbound),
    });
  }
  items.sort((a, b) => (Date.parse(b.sentAt ?? '') || 0) - (Date.parse(a.sentAt ?? '') || 0));
  return items;
}

export function parseSentHistory(
  historyPath = MAIL_BRIDGE_PATHS.sentHistory,
  threads: MailThreadRecord[] = [],
  limit = 60,
): MailSentRecord[] {
  const records: MailSentRecord[] = [];
  const seenMessageIds = new Set<string>();

  if (existsSync(historyPath)) {
    try {
      const lines = readFileSync(historyPath, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
      for (const line of lines.slice(-Math.max(1, limit * 2)).reverse()) {
        try {
          const raw = JSON.parse(line) as Record<string, unknown>;
          const messageId = typeof raw.message_id === 'string' ? raw.message_id : '';
          if (messageId) seenMessageIds.add(messageId);
          const convId = typeof raw.conversation_id === 'string' && raw.conversation_id ? raw.conversation_id : null;
          const shortId = typeof raw.short_id === 'string' && raw.short_id
            ? raw.short_id
            : (convId ? convId.replace(/-/g, '').slice(0, 8).toLowerCase() : null);
          const rawAtts = Array.isArray(raw.attachments) ? raw.attachments : [];
          const attachments = rawAtts.map((a) => {
            if (typeof a === 'string') return { filename: a };
            const obj = (a && typeof a === 'object') ? (a as Record<string, unknown>) : {};
            return {
              filename: String(obj.filename ?? ''),
              bytes: typeof obj.bytes === 'number' ? obj.bytes : undefined,
              mime: typeof obj.mime === 'string' ? obj.mime : undefined,
            };
          }).filter((a) => a.filename.length > 0);

          records.push({
            ts: typeof raw.ts === 'string' ? raw.ts : '',
            source: typeof raw.source === 'string' ? raw.source : 'agent-skill',
            from: typeof raw.from === 'string' ? raw.from : 'bch980311@163.com',
            to: Array.isArray(raw.to) ? raw.to.map(String) : ['bch980311@163.com'],
            subject: typeof raw.subject === 'string' ? raw.subject : '(无主题)',
            bodyPreview: typeof raw.body_preview === 'string' && raw.body_preview.trim() ? raw.body_preview.trim() : null,
            messageId,
            inReplyTo: typeof raw.in_reply_to === 'string' ? raw.in_reply_to : null,
            conversationId: convId,
            shortId,
            folder: typeof raw.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : 'Antigravity',
            verified: Boolean(raw.verified),
            filed: Boolean(raw.filed),
            flagged: Boolean(raw.flagged),
            attachments,
            ok: raw.ok !== false,
            error: typeof raw.error === 'string' ? raw.error : null,
          });
        } catch {
          // Ignore malformed JSONL row
        }
      }
    } catch {
      // Ignore read failure
    }
  }

  // Hydrate any legacy outbound thread registry records that predate sent_history.jsonl
  for (const t of threads) {
    if (t.linkedFromInbound || (t.messageId && seenMessageIds.has(t.messageId))) continue;
    records.push({
      ts: t.sentAt ?? '',
      source: 'thread-registry',
      from: 'bch980311@163.com',
      to: ['bch980311@163.com'],
      subject: t.subject,
      bodyPreview: null,
      messageId: t.messageId,
      inReplyTo: t.inReplyTo,
      conversationId: t.conversationId,
      shortId: t.shortId,
      folder: t.folder,
      verified: true,
      filed: t.folder.toUpperCase() !== 'INBOX',
      flagged: false,
      attachments: t.attachments.map((filename) => ({ filename })),
      ok: true,
      error: null,
    });
  }

  records.sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0));
  return records.slice(0, limit);
}

export function parseAuditLog(filePath = MAIL_BRIDGE_PATHS.auditLog, limit = 60): MailAuditRecord[] {
  if (!existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter((line) => line.trim().length > 0);
    const tail = lines.slice(-Math.max(1, limit)).reverse();
    const out: MailAuditRecord[] = [];
    for (const line of tail) {
      try {
        const raw = JSON.parse(line) as Record<string, unknown>;
        const dispatch = (raw.dispatch && typeof raw.dispatch === 'object')
          ? (raw.dispatch as Record<string, unknown>)
          : raw;
        const route = (raw.route && typeof raw.route === 'object')
          ? (raw.route as Record<string, unknown>)
          : {};
        const rawAtts = Array.isArray(raw.attachments)
          ? raw.attachments
          : (Array.isArray(dispatch.attachments) ? dispatch.attachments : []);
        out.push({
          ts: typeof raw.ts === 'string' ? raw.ts : '',
          folder: typeof raw.folder === 'string' ? raw.folder : 'INBOX',
          uid: typeof raw.uid === 'number' ? raw.uid : null,
          from: typeof raw.from === 'string' ? raw.from : null,
          messageId: typeof raw.message_id === 'string' ? raw.message_id : '',
          subject: typeof raw.subject === 'string' ? raw.subject : '(无主题)',
          bodyPreview: typeof raw.body_preview === 'string'
            ? raw.body_preview
            : (typeof dispatch.cleaned_preview === 'string' ? dispatch.cleaned_preview : null),
          attachments: rawAtts.map((x) => String(x)).filter(Boolean),
          tier: String(dispatch.tier ?? route.tier ?? raw.tier ?? 'unknown'),
          mode: String(dispatch.mode ?? route.mode ?? raw.mode ?? 'unknown'),
          event: typeof dispatch.event === 'string' ? dispatch.event : null,
          inReplyTo: typeof raw.in_reply_to === 'string' ? raw.in_reply_to : null,
          conversationId: typeof (dispatch.conversation_id ?? route.conversation_id) === 'string'
            ? String(dispatch.conversation_id ?? route.conversation_id)
            : null,
          filedTo: typeof raw.filed_to === 'string'
            ? raw.filed_to
            : (typeof dispatch.target_folder === 'string' ? dispatch.target_folder : null),
          ok: dispatch.ok !== false && raw.ok !== false,
          reason: typeof (dispatch.error ?? route.reason ?? raw.reason) === 'string'
            ? String(dispatch.error ?? route.reason ?? raw.reason)
            : null,
        });
      } catch {
        // Ignore malformed audit line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function parseServiceEvents(filePath = MAIL_BRIDGE_PATHS.serviceEvents, limit = 60): MailServiceEventRecord[] {
  if (!existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
    const out: MailServiceEventRecord[] = [];
    for (const line of lines.slice(-Math.max(1, limit)).reverse()) {
      try {
        const raw = JSON.parse(line) as Record<string, unknown>;
        const action = String(raw.action ?? 'poll-once') as MailServiceEventAction;
        out.push({
          ts: typeof raw.ts === 'string' ? raw.ts : '',
          action,
          ok: raw.ok !== false,
          summary: typeof raw.summary === 'string' ? raw.summary : action,
          detail: typeof raw.detail === 'string' ? raw.detail : null,
          pid: typeof raw.pid === 'number' ? raw.pid : null,
        });
      } catch {
        // Ignore corrupt line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function buildUnifiedHistory(
  sentHistory: MailSentRecord[],
  audits: MailAuditRecord[],
  serviceEvents: MailServiceEventRecord[],
  threads: MailThreadRecord[],
  limit = 120,
): { history: MailHistoryItem[]; stats: MailHistoryStats } {
  const items: MailHistoryItem[] = [];

  for (let i = 0; i < sentHistory.length; i++) {
    const s = sentHistory[i];
    const dest = s.to.join(', ');
    const fileLabel = s.filed ? `自动归档至 ${s.folder}` : (s.verified ? `送达 ${s.folder}` : s.folder);
    items.push({
      id: `out-${s.messageId || i}-${s.ts}`,
      kind: 'outbound',
      ts: s.ts,
      ok: s.ok,
      title: s.subject,
      subtitle: `发给 ${dest} · ${fileLabel} · 来源 ${s.source}`,
      bodyPreview: s.bodyPreview,
      folder: s.folder,
      messageId: s.messageId || null,
      conversationId: s.conversationId,
      shortId: s.shortId,
      tier: null,
      mode: s.inReplyTo ? 'reply' : 'send',
      attachments: s.attachments.map((a) => a.filename),
      flagged: s.flagged,
      source: s.source,
      error: s.error,
    });
  }

  for (let i = 0; i < audits.length; i++) {
    const a = audits[i];
    const shortId = a.conversationId ? a.conversationId.replace(/-/g, '').slice(0, 8).toLowerCase() : null;
    items.push({
      id: `in-${a.messageId || a.uid || i}-${a.ts}`,
      kind: 'inbound',
      ts: a.ts,
      ok: a.ok,
      title: a.subject,
      subtitle: `来自 ${a.from ?? '163 邮箱'} · ${a.folder}${a.filedTo ? ` → ${a.filedTo}` : ''} · ${a.tier} (${a.mode})`,
      bodyPreview: a.bodyPreview,
      folder: a.filedTo ?? a.folder,
      messageId: a.messageId || null,
      conversationId: a.conversationId,
      shortId,
      tier: a.tier,
      mode: a.mode,
      attachments: a.attachments,
      flagged: false,
      source: 'imap-bridge',
      error: a.ok ? null : a.reason,
    });
  }

  for (let i = 0; i < serviceEvents.length; i++) {
    const e = serviceEvents[i];
    items.push({
      id: `svc-${e.action}-${i}-${e.ts}`,
      kind: 'service',
      ts: e.ts,
      ok: e.ok,
      title: e.summary,
      subtitle: `操作：${e.action}${e.pid ? ` · PID ${e.pid}` : ''}`,
      bodyPreview: e.detail,
      folder: null,
      messageId: null,
      conversationId: null,
      shortId: null,
      tier: null,
      mode: e.action,
      attachments: [],
      flagged: false,
      source: 'wnc-service',
      error: e.ok ? null : (e.detail ?? e.summary),
    });
  }

  items.sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0));

  const stats: MailHistoryStats = {
    totalOutbound: sentHistory.length,
    totalInbound: audits.length,
    totalServiceEvents: serviceEvents.length,
    totalErrors: items.filter((it) => !it.ok).length,
    activeThreads: threads.length,
  };

  return { history: items.slice(0, limit), stats };
}

async function probeSidecarProcess(force = false): Promise<{
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  managedBy: 'wnc' | 'external' | 'none';
}> {
  const now = Date.now();
  if (!force && cachedProcProbe && now - cachedProcProbe.at < 5_000) {
    return {
      running: cachedProcProbe.running,
      pid: cachedProcProbe.pid,
      startedAt: cachedProcProbe.startedAt,
      managedBy: cachedProcProbe.managedBy,
    };
  }
  if (process.platform !== 'win32') {
    cachedProcProbe = { at: now, running: false, pid: null, startedAt: null, managedBy: 'none' };
    return { running: false, pid: null, startedAt: null, managedBy: 'none' };
  }
  try {
    const cmd = "$p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*imap_reply_bridge.py*' -and $_.CommandLine -notlike '*--once*' -and $_.CommandLine -notlike '*--self-test*' } | Select-Object -First 1 ProcessId, CreationDate; if ($p) { [PSCustomObject]@{ pid = $p.ProcessId; startedAt = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') } else { $null } } | ConvertTo-Json -Compress }";
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      timeout: 4_500,
      windowsHide: true,
    });
    const trimmed = stdout.trim();
    if (!trimmed) {
      cachedProcProbe = { at: now, running: false, pid: null, startedAt: null, managedBy: 'none' };
      return { running: false, pid: null, startedAt: null, managedBy: 'none' };
    }
    const parsed = JSON.parse(trimmed) as { pid?: number; startedAt?: string | null };
    const pid = typeof parsed.pid === 'number' && parsed.pid > 0 ? parsed.pid : null;
    if (!pid) {
      cachedProcProbe = { at: now, running: false, pid: null, startedAt: null, managedBy: 'none' };
      return { running: false, pid: null, startedAt: null, managedBy: 'none' };
    }
    const pidMeta = readJsonFile<{ pid?: number; startedAt?: string }>(MAIL_BRIDGE_PATHS.daemonPid);
    const managedBy: 'wnc' | 'external' = pidMeta?.pid === pid ? 'wnc' : 'external';
    const startedAt = typeof parsed.startedAt === 'string' && parsed.startedAt
      ? parsed.startedAt
      : (pidMeta?.pid === pid && typeof pidMeta.startedAt === 'string' ? pidMeta.startedAt : null);

    cachedProcProbe = { at: now, running: true, pid, startedAt, managedBy };
    return { running: true, pid, startedAt, managedBy };
  } catch {
    cachedProcProbe = { at: now, running: false, pid: null, startedAt: null, managedBy: 'none' };
    return { running: false, pid: null, startedAt: null, managedBy: 'none' };
  }
}

export async function startMailBridgeService(): Promise<{
  ok: boolean;
  alreadyRunning: boolean;
  pid: number | null;
  message: string;
}> {
  manuallyStopped = false;
  if (!existsSync(MAIL_BRIDGE_PATHS.bridgeScript)) {
    throw new MailBridgeInputError('未找到 imap_reply_bridge.py 守护脚本。', 500);
  }
  const auth = readSanitizedAuthMetadata();
  if (!auth.secretConfigured) {
    throw new MailBridgeInputError('未检测到 163 邮箱授权码配置，请先完成凭据配置后再启动守护服务。', 400);
  }

  const existing = await probeSidecarProcess(true);
  if (existing.running && existing.pid) {
    return {
      ok: true,
      alreadyRunning: true,
      pid: existing.pid,
      message: `163 回信守护已在运行（PID ${existing.pid}，${existing.managedBy === 'wnc' ? '白夜城托管' : '外部托管'}）。`,
    };
  }

  const settings = readServiceSettings();
  mkdirSync(MAIL_BRIDGE_PATHS.stateDir, { recursive: true });
  const py = resolvePythonBin();
  const args: string[] = [
    '-u',
    MAIL_BRIDGE_PATHS.bridgeScript,
    '--poll-seconds', String(settings.pollSeconds),
    '--archive-folder', settings.archiveFolder,
  ];
  if (!settings.autoFileInbound) args.push('--no-auto-file');
  if (settings.model) args.push('--model', settings.model);

  appendFileSync(
    MAIL_BRIDGE_PATHS.daemonLog,
    `\n[${new Date().toISOString()}] === White Night City starting 163 Mail Bridge daemon (poll=${settings.pollSeconds}s, folder=${settings.archiveFolder}, autoFile=${settings.autoFileInbound}) ===\n`,
    'utf8',
  );

  const logFd = openSync(MAIL_BRIDGE_PATHS.daemonLog, 'a');
  let childPid: number | null = null;
  try {
    const child = spawn(py, args, {
      cwd: MAIL_BRIDGE_PATHS.sidecarDir,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env: PYTHON_EXEC_ENV,
    });
    childPid = child.pid ?? null;
    child.unref();
  } finally {
    closeSync(logFd);
  }

  const startedAt = new Date().toISOString();
  if (childPid) {
    atomicWriteJson(MAIL_BRIDGE_PATHS.daemonPid, {
      pid: childPid,
      startedAt,
      pollSeconds: settings.pollSeconds,
      archiveFolder: settings.archiveFolder,
      autoFileInbound: settings.autoFileInbound,
      model: settings.model,
    });
  }

  // Brief wait to verify the process stayed alive
  await new Promise((r) => setTimeout(r, 700));
  const verified = await probeSidecarProcess(true);
  const ok = verified.running;
  const pid = verified.pid ?? childPid;
  const message = ok
    ? `已启动 163 零 Token 远端回信守护（PID ${pid}，间隔 ${settings.pollSeconds}s，自动归档目录 ${settings.archiveFolder}）。`
    : '启动请求已发出，但守护进程未能保持存活，请展开下方守护日志查看具体错误。';

  appendServiceEvent({
    action: 'start',
    ok,
    summary: ok ? `启动回信守护成功（PID ${pid}）` : '启动回信守护失败',
    detail: `poll=${settings.pollSeconds}s, folder=${settings.archiveFolder}, autoFile=${settings.autoFileInbound}${settings.model ? `, model=${settings.model}` : ''}`,
    pid,
  });

  return { ok, alreadyRunning: false, pid, message };
}

export async function stopMailBridgeService(): Promise<{
  ok: boolean;
  stoppedPids: number[];
  message: string;
}> {
  manuallyStopped = true;
  const proc = await probeSidecarProcess(true);
  if (!proc.running || !proc.pid) {
    try { if (existsSync(MAIL_BRIDGE_PATHS.daemonPid)) unlinkSync(MAIL_BRIDGE_PATHS.daemonPid); } catch { /* ignore */ }
    appendServiceEvent({
      action: 'stop',
      ok: true,
      summary: '停止回信守护（当前无运行进程）',
      detail: null,
      pid: null,
    });
    return { ok: true, stoppedPids: [], message: '当前没有正在运行的 163 回信守护进程。' };
  }

  const targetPid = proc.pid;
  try {
    if (process.platform === 'win32') {
      try {
        await execFileAsync('taskkill.exe', ['/PID', String(targetPid), '/T', '/F'], {
          timeout: 8_000,
          windowsHide: true,
        });
      } catch {
        process.kill(targetPid);
      }
    } else {
      process.kill(targetPid);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : '未知错误';
    appendServiceEvent({
      action: 'stop',
      ok: false,
      summary: `停止回信守护失败（PID ${targetPid}）`,
      detail,
      pid: targetPid,
    });
    throw new MailBridgeInputError(`无法停止守护进程 (PID ${targetPid})：${detail}`, 500);
  }

  try { if (existsSync(MAIL_BRIDGE_PATHS.daemonPid)) unlinkSync(MAIL_BRIDGE_PATHS.daemonPid); } catch { /* ignore */ }
  cachedProcProbe = null;
  appendFileSync(
    MAIL_BRIDGE_PATHS.daemonLog,
    `[${new Date().toISOString()}] === White Night City stopped 163 Mail Bridge daemon (PID ${targetPid}) ===\n`,
    'utf8',
  );
  appendServiceEvent({
    action: 'stop',
    ok: true,
    summary: `已停止回信守护（PID ${targetPid}）`,
    detail: proc.managedBy === 'external' ? '停止了外部启动的守护实例' : '停止了白夜城托管的守护实例',
    pid: targetPid,
  });

  return {
    ok: true,
    stoppedPids: [targetPid],
    message: `已停止 163 回信守护进程（PID ${targetPid}）。`,
  };
}

export async function restartMailBridgeService(): Promise<{
  ok: boolean;
  pid: number | null;
  message: string;
}> {
  await stopMailBridgeService();
  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline) {
    const p = await probeSidecarProcess(true);
    if (!p.running) break;
    await new Promise((r) => setTimeout(r, 350));
  }
  const started = await startMailBridgeService();
  appendServiceEvent({
    action: 'restart',
    ok: started.ok,
    summary: started.ok ? `重启回信守护成功（PID ${started.pid}）` : '重启回信守护失败',
    detail: started.message,
    pid: started.pid,
  });
  return {
    ok: started.ok,
    pid: started.pid,
    message: started.ok ? `已重启：${started.message}` : started.message,
  };
}

export async function saveAndApplyMailBridgeSettings(input: {
  pollSeconds?: unknown;
  archiveFolder?: unknown;
  autoFileInbound?: unknown;
  autoStart?: unknown;
  model?: unknown;
  restartIfRunning?: unknown;
}): Promise<{ ok: boolean; settings: MailBridgeServiceSettings; restarted: boolean; message: string }> {
  const settings = writeServiceSettings(input);
  const proc = await probeSidecarProcess(true);
  let restarted = false;

  appendServiceEvent({
    action: 'save-settings',
    ok: true,
    summary: '更新回信守护服务配置',
    detail: `poll=${settings.pollSeconds}s, folder=${settings.archiveFolder}, autoFile=${settings.autoFileInbound}, autoStart=${settings.autoStart}, model=${settings.model || 'default'}`,
    pid: proc.pid,
  });

  if (proc.running && input.restartIfRunning !== false) {
    const res = await restartMailBridgeService();
    restarted = res.ok;
    return {
      ok: res.ok,
      settings,
      restarted,
      message: res.ok
        ? `配置已保存并已重启回信守护（PID ${res.pid}），新参数已即时生效。`
        : `配置已保存，但重启守护未成功：${res.message}`,
    };
  }

  return {
    ok: true,
    settings,
    restarted: false,
    message: `服务配置已保存（轮询 ${settings.pollSeconds}s · 目录 ${settings.archiveFolder} · ${settings.autoStart ? '随白夜城自启' : '手动启动'}）。`,
  };
}

export function clearMailBridgeDaemonLog(): { ok: boolean; message: string } {
  mkdirSync(MAIL_BRIDGE_PATHS.stateDir, { recursive: true });
  writeFileSync(
    MAIL_BRIDGE_PATHS.daemonLog,
    `[${new Date().toISOString()}] === Log cleared from White Night City ===\n`,
    'utf8',
  );
  appendServiceEvent({
    action: 'clear-log',
    ok: true,
    summary: '已清空回信守护运行日志',
    detail: null,
    pid: null,
  });
  return { ok: true, message: '已清空守护运行日志。' };
}

export async function ensureMailBridgeBackgroundRunning(): Promise<{ ok: boolean; started: boolean; running: boolean }> {
  if (process.env.WNC_DISABLE_MAIL_BRIDGE_AUTOSTART === '1' || process.platform !== 'win32' || manuallyStopped) {
    return { ok: true, started: false, running: false };
  }
  const now = Date.now();
  if (now - lastAutoEnsureAt < 30_000) {
    return { ok: true, started: false, running: false };
  }
  const settings = readServiceSettings();
  if (!settings.autoStart) return { ok: true, started: false, running: false };
  const auth = readSanitizedAuthMetadata();
  if (!auth.secretConfigured || !existsSync(MAIL_BRIDGE_PATHS.bridgeScript)) {
    return { ok: false, started: false, running: false };
  }

  lastAutoEnsureAt = now;
  const proc = await probeSidecarProcess(true);
  if (proc.running) return { ok: true, started: false, running: true };
  const started = await startMailBridgeService().catch(() => null);
  return {
    ok: Boolean(started?.ok),
    started: Boolean(started && !started.alreadyRunning),
    running: Boolean(started?.ok),
  };
}

function readSidecarConfigAndState(proc: {
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  managedBy: 'wnc' | 'external' | 'none';
}): MailBridgeSidecarStatus {
  const cfg = readJsonFile<Record<string, unknown>>(MAIL_BRIDGE_PATHS.sidecarConfig);
  const state = readJsonFile<Record<string, unknown>>(MAIL_BRIDGE_PATHS.bridgeState);
  const settings = readServiceSettings();
  const logTail = readTailLines(MAIL_BRIDGE_PATHS.daemonLog, 60);

  const folderWatermarks: Record<string, { lastUid: number; uidvalidity: string | null }> = {};
  const rawFolders = state?.folders;
  if (rawFolders && typeof rawFolders === 'object') {
    for (const [folderName, val] of Object.entries(rawFolders as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const entry = val as Record<string, unknown>;
      const uidNum = typeof entry.last_seen_uid === 'number'
        ? entry.last_seen_uid
        : (typeof entry.last_uid === 'number' ? entry.last_uid : 0);
      folderWatermarks[folderName] = {
        lastUid: uidNum,
        uidvalidity: typeof entry.uidvalidity === 'string' ? entry.uidvalidity : null,
      };
    }
  }

  const watchedFolders = cachedFolderView?.watchedFolders?.length
    ? cachedFolderView.watchedFolders
    : (Object.keys(folderWatermarks).length ? Object.keys(folderWatermarks) : ['INBOX', settings.archiveFolder]);

  return {
    id: 'email-163-reply-bridge',
    name: typeof cfg?.name === 'string' ? cfg.name : '163 邮箱远程回信任务桥',
    installed: Boolean(existsSync(MAIL_BRIDGE_PATHS.bridgeScript)),
    running: proc.running,
    pid: proc.pid,
    startedAt: proc.startedAt,
    managedBy: proc.managedBy,
    pollSeconds: settings.pollSeconds,
    archiveFolder: settings.archiveFolder,
    autoFileInbound: settings.autoFileInbound,
    watchedFolders,
    folderWatermarks,
    processedCount: Array.isArray(state?.processed_message_ids) ? state.processed_message_ids.length : 0,
    stateUpdatedAt: typeof state?.updated_at === 'string' ? state.updated_at : null,
    logLines: logTail.lines,
    logUpdatedAt: logTail.updatedAt,
    settings,
    dashboardHref: 'sidecar://dashboard',
  };
}

function parseLastJsonLine(raw: string): Record<string, unknown> {
  const lines = raw.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      // keep scanning
    }
  }
  throw new Error('Bridge script did not return valid JSON output.');
}

export function validateAttachmentPaths(rawPaths: unknown): string[] {
  if (rawPaths === undefined || rawPaths === null) return [];
  if (!Array.isArray(rawPaths)) throw new MailBridgeInputError('attachments must be an array of file paths.');
  if (rawPaths.length > 8) throw new MailBridgeInputError('单次最多附加 8 个本地文件。');

  const blockedSecretsDir = normalize(resolve(join(HOME, '.secrets'))).toLowerCase();
  const validated: string[] = [];

  for (const item of rawPaths) {
    if (typeof item !== 'string') throw new MailBridgeInputError('Attachment path must be a string.');
    const trimmed = item.trim();
    if (!trimmed) continue;
    const resolved = normalize(resolve(trimmed));
    const lower = resolved.toLowerCase();
    if (lower === blockedSecretsDir || lower.startsWith(blockedSecretsDir + '\\') || lower.startsWith(blockedSecretsDir + '/')) {
      throw new MailBridgeInputError('安全策略禁止将 .secrets 目录中的凭据文件作为邮件附件发送。', 403);
    }
    if (lower.includes('netease_163_smtp.json')) {
      throw new MailBridgeInputError('安全策略禁止附加邮箱密钥配置文件。', 403);
    }
    if (!existsSync(resolved)) {
      throw new MailBridgeInputError(`附件文件不存在：${resolved}`);
    }
    const st = statSync(resolved);
    if (!st.isFile()) {
      throw new MailBridgeInputError(`附件路径不是普通文件：${resolved}`);
    }
    validated.push(resolved);
  }
  return validated;
}

export function validateFolderName(rawFolder: unknown): string {
  if (rawFolder === undefined || rawFolder === null || rawFolder === '') return 'Antigravity';
  if (typeof rawFolder !== 'string') throw new MailBridgeInputError('folder must be a string.');
  const trimmed = rawFolder.trim();
  if (!trimmed || trimmed.length > 64 || /["\r\n\\]/.test(trimmed)) {
    throw new MailBridgeInputError('目标文件夹名称包含非法字符或过长。');
  }
  if (!/^[A-Za-z0-9_./ -]+$/.test(trimmed)) {
    throw new MailBridgeInputError('目标文件夹名称仅支持英文、数字、斜杠（子目录）、下划线与连字符。');
  }
  return trimmed;
}

export async function runAuthCheck(): Promise<MailBridgeAuthStatus> {
  if (!existsSync(MAIL_BRIDGE_PATHS.sendScript)) {
    throw new MailBridgeInputError('未找到 send_163_email.py 脚本。', 500);
  }
  const py = resolvePythonBin();
  let stdout = '';
  try {
    const res = await execFileAsync(py, [MAIL_BRIDGE_PATHS.sendScript, '--check-auth'], {
      timeout: 25_000,
      windowsHide: true,
      env: PYTHON_EXEC_ENV,
    });
    stdout = res.stdout;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    stdout = e.stdout || '';
    if (!stdout.trim()) {
      const msg = (e.stderr || e.message || 'SMTP/IMAP check failed').slice(0, 300);
      appendServiceEvent({ action: 'check-auth', ok: false, summary: 'SMTP/IMAP 连通测试失败', detail: msg, pid: null });
      throw new Error(msg);
    }
  }
  const parsed = parseLastJsonLine(stdout);
  const ok = Boolean(parsed.smtp_ok) && Boolean(parsed.imap_ok);
  cachedAuthCheck = {
    smtpOk: Boolean(parsed.smtp_ok),
    imapOk: Boolean(parsed.imap_ok),
    smtpDetail: typeof parsed.smtp_detail === 'string' ? parsed.smtp_detail : null,
    imapDetail: typeof parsed.imap_detail === 'string' ? parsed.imap_detail : null,
    checkedAt: new Date().toISOString(),
  };
  appendServiceEvent({
    action: 'check-auth',
    ok,
    summary: ok ? 'SMTP/IMAP 连通测试正常' : 'SMTP/IMAP 连通测试存在异常',
    detail: `SMTP=${cachedAuthCheck.smtpOk ? 'OK' : (cachedAuthCheck.smtpDetail ?? 'FAIL')} · IMAP=${cachedAuthCheck.imapOk ? 'OK' : (cachedAuthCheck.imapDetail ?? 'FAIL')}`,
    pid: null,
  });
  return readSanitizedAuthMetadata();
}

export async function fetchFolderView(folder = 'Antigravity', limit = 20): Promise<MailFolderSnapshot> {
  const safeFolder = validateFolderName(folder);
  const safeLimit = Math.max(1, Math.min(40, Math.floor(limit || 20)));
  if (!existsSync(MAIL_BRIDGE_PATHS.listScript)) {
    const fallback: MailFolderSnapshot = {
      folder: safeFolder,
      exists: false,
      total: 0,
      unread: 0,
      watchedFolders: ['INBOX', 'Antigravity'],
      messages: [],
      syncedAt: new Date().toISOString(),
      error: '未找到 list_163_folder.py 检查脚本。',
    };
    cachedFolderView = fallback;
    return fallback;
  }
  const py = resolvePythonBin();
  try {
    const { stdout } = await execFileAsync(
      py,
      [MAIL_BRIDGE_PATHS.listScript, '--folder', safeFolder, '--limit', String(safeLimit)],
      { timeout: 25_000, windowsHide: true, env: PYTHON_EXEC_ENV },
    );
    const parsed = parseLastJsonLine(stdout);
    const registryThreads = parseThreadRegistry();
    const byMid = new Map(registryThreads.map((t) => [t.messageId, t]));
    const rawMessages = Array.isArray(parsed.messages) ? parsed.messages : [];
    const messages: MailFolderMessage[] = rawMessages.map((item) => {
      const m = item as Record<string, unknown>;
      const messageId = typeof m.message_id === 'string' ? m.message_id : '';
      const reg = messageId ? byMid.get(messageId) : undefined;
      const inferredOutbound = m.direction === 'outbound' || Boolean(reg && !reg.linkedFromInbound);
      return {
        uid: typeof m.uid === 'number' ? m.uid : 0,
        folder: typeof m.folder === 'string' ? m.folder : safeFolder,
        messageId,
        inReplyTo: typeof m.in_reply_to === 'string' ? m.in_reply_to : null,
        subject: typeof m.subject === 'string' ? m.subject : '(无主题)',
        from: typeof m.from === 'string' ? m.from : '',
        fromName: typeof m.from_name === 'string' ? m.from_name : null,
        date: typeof m.date === 'string' ? m.date : null,
        sizeBytes: typeof m.size_bytes === 'number' ? m.size_bytes : 0,
        seen: Boolean(m.seen),
        flagged: Boolean(m.flagged),
        direction: inferredOutbound ? 'outbound' : 'inbound',
        conversationId: typeof m.conversation_id === 'string' && m.conversation_id
          ? m.conversation_id
          : (reg?.conversationId ?? null),
      };
    });
    const view: MailFolderSnapshot = {
      folder: typeof parsed.folder === 'string' ? parsed.folder : safeFolder,
      exists: Boolean(parsed.exists),
      total: typeof parsed.total === 'number' ? parsed.total : messages.length,
      unread: typeof parsed.unread === 'number' ? parsed.unread : 0,
      watchedFolders: Array.isArray(parsed.watched_folders)
        ? parsed.watched_folders.map(String)
        : ['INBOX', 'Antigravity'],
      messages,
      syncedAt: new Date().toISOString(),
      error: null,
    };
    cachedFolderView = view;
    return view;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const failed: MailFolderSnapshot = {
      folder: safeFolder,
      exists: false,
      total: 0,
      unread: 0,
      watchedFolders: cachedFolderView?.watchedFolders ?? ['INBOX', 'Antigravity'],
      messages: cachedFolderView?.folder === safeFolder ? cachedFolderView.messages : [],
      syncedAt: new Date().toISOString(),
      error: (e.stderr || e.message || '读取云端文件夹失败').slice(0, 260),
    };
    cachedFolderView = failed;
    return failed;
  }
}

export async function triggerPollOnce(options: { dryRun?: boolean } = {}): Promise<MailPollResult> {
  if (!existsSync(MAIL_BRIDGE_PATHS.bridgeScript)) {
    throw new MailBridgeInputError('未找到 imap_reply_bridge.py。', 500);
  }
  const settings = readServiceSettings();
  const py = resolvePythonBin();
  const args = [
    MAIL_BRIDGE_PATHS.bridgeScript,
    '--once',
    '--archive-folder', settings.archiveFolder,
  ];
  if (!settings.autoFileInbound) args.push('--no-auto-file');
  if (settings.model) args.push('--model', settings.model);
  if (options.dryRun) args.push('--dry-run');

  try {
    const { stdout } = await execFileAsync(py, args, {
      timeout: 45_000,
      windowsHide: true,
      env: PYTHON_EXEC_ENV,
    });
    const parsed = parseLastJsonLine(stdout);
    const events = Array.isArray(parsed.events) ? (parsed.events as Array<Record<string, unknown>>) : [];
    const watched = Array.isArray(parsed.watched_folders) ? parsed.watched_folders.map(String) : ['INBOX', settings.archiveFolder];
    const ok = Boolean(parsed.ok);
    appendServiceEvent({
      action: 'poll-once',
      ok,
      summary: `${options.dryRun ? '安全演练' : '手动拉取回信'}完成（命中 ${events.length} 条）`,
      detail: `监听目录：${watched.join(', ')}`,
      pid: null,
    });
    return {
      ok,
      dryRun: Boolean(options.dryRun),
      event: typeof parsed.event === 'string' ? parsed.event : 'idle',
      watchedFolders: watched,
      eventsCount: events.length,
      events,
    };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || 'IMAP poll failed').slice(0, 300);
    appendServiceEvent({
      action: 'poll-once',
      ok: false,
      summary: `${options.dryRun ? '安全演练' : '手动拉取回信'}失败`,
      detail,
      pid: null,
    });
    return {
      ok: false,
      dryRun: Boolean(options.dryRun),
      event: 'error',
      watchedFolders: ['INBOX', settings.archiveFolder],
      eventsCount: 0,
      events: [],
      error: detail,
    };
  }
}

export interface SendMailInput {
  to?: unknown;
  subject: unknown;
  body?: unknown;
  folder?: unknown;
  flag?: unknown;
  inReplyTo?: unknown;
  conversationId?: unknown;
  attachments?: unknown;
}

export async function sendMailViaBridge(input: SendMailInput): Promise<MailSendResult> {
  if (!existsSync(MAIL_BRIDGE_PATHS.sendScript)) {
    throw new MailBridgeInputError('未找到 send_163_email.py 脚本。', 500);
  }
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  if (!subject) throw new MailBridgeInputError('请填写邮件主题。');
  if (subject.length > 200) throw new MailBridgeInputError('邮件主题不能超过 200 个字符。');

  const body = typeof input.body === 'string' ? input.body : '';
  if (body.length > 24_000) throw new MailBridgeInputError('邮件正文长度不能超过 24,000 字符。');

  const folder = validateFolderName(input.folder);
  const flag = Boolean(input.flag);
  const attachments = validateAttachmentPaths(input.attachments);

  const toRaw = typeof input.to === 'string' ? input.to.trim() : '';
  const recipients = toRaw
    ? toRaw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)
    : [];
  for (const addr of recipients) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
      throw new MailBridgeInputError(`收件人邮箱格式无效：${addr}`);
    }
  }

  const inReplyTo = typeof input.inReplyTo === 'string' ? input.inReplyTo.trim() : '';
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId.trim() : '';
  if (conversationId && !/^[0-9a-f-]{8,64}$/i.test(conversationId)) {
    throw new MailBridgeInputError('会话 ID 格式无效。');
  }

  const args: string[] = [
    MAIL_BRIDGE_PATHS.sendScript,
    '--source', 'wnc-ui',
    '--subject', subject,
    '--body', body || `${subject}\n`,
    '--folder', folder,
  ];
  if (folder === 'INBOX') args.push('--no-archive');
  if (flag) args.push('--flag');
  if (recipients.length > 0) args.push('--to', ...recipients);
  if (inReplyTo) args.push('--in-reply-to', inReplyTo);
  if (conversationId) args.push('--conversation-id', conversationId);
  if (attachments.length > 0) args.push('--attach', ...attachments);

  const py = resolvePythonBin();
  let stdout = '';
  try {
    const res = await execFileAsync(py, args, {
      timeout: 55_000,
      windowsHide: true,
      env: PYTHON_EXEC_ENV,
    });
    stdout = res.stdout;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    stdout = e.stdout || '';
    if (!stdout.trim()) {
      const msg = (e.stderr || e.message || '发信失败').slice(0, 320);
      appendServiceEvent({ action: 'send-mail', ok: false, summary: `发信失败：${subject}`, detail: msg, pid: null });
      throw new Error(msg);
    }
  }

  const parsed = parseLastJsonLine(stdout);
  const ver = (parsed.inbox_verification && typeof parsed.inbox_verification === 'object')
    ? (parsed.inbox_verification as Record<string, unknown>)
    : {};
  const receipt = (parsed.wnc_receipt && typeof parsed.wnc_receipt === 'object')
    ? (parsed.wnc_receipt as Record<string, unknown>)
    : {};
  const attList = Array.isArray(parsed.attachments)
    ? parsed.attachments.map((a) => {
      const item = a as Record<string, unknown>;
      return {
        filename: String(item.filename ?? ''),
        bytes: typeof item.bytes === 'number' ? item.bytes : 0,
        mime: String(item.mime ?? 'application/octet-stream'),
      };
    })
    : [];

  const result: MailSendResult = {
    ok: Boolean(parsed.ok),
    from: typeof parsed.from === 'string' ? parsed.from : readSanitizedAuthMetadata().address,
    to: Array.isArray(parsed.to) ? parsed.to.map(String) : recipients,
    subject: typeof parsed.subject === 'string' ? parsed.subject : subject,
    messageId: typeof parsed.message_id === 'string' ? parsed.message_id : null,
    conversationId: typeof parsed.conversation_id === 'string' ? parsed.conversation_id : null,
    targetFolder: typeof ver.folder === 'string'
      ? ver.folder
      : (typeof parsed.target_folder === 'string' ? parsed.target_folder : folder),
    verified: Boolean(ver.verified),
    filed: Boolean(ver.filed),
    flagged: Boolean(ver.flagged ?? flag),
    attachments: attList,
    wncReceiptRecorded: Boolean(receipt.recorded),
    error: typeof parsed.error === 'string' ? parsed.error : undefined,
  };

  appendServiceEvent({
    action: 'send-mail',
    ok: result.ok,
    summary: result.ok ? `发信成功：${result.subject}` : `发信失败：${result.subject}`,
    detail: result.ok
      ? `收件 ${result.to.join(', ')} · 目录 ${result.targetFolder ?? folder}${result.attachments.length ? ` · 附件 ${result.attachments.length} 个` : ''}`
      : (result.error ?? 'SMTP 投递失败'),
    pid: null,
  });

  return result;
}

export async function buildMailBridgeSnapshot(options: {
  probeAuth?: boolean;
  syncFolder?: string | null;
  forceProc?: boolean;
} = {}): Promise<MailBridgeSnapshot> {
  if (options.probeAuth) {
    try { await runAuthCheck(); } catch { /* reflect error in snapshot metadata */ }
  }
  if (options.syncFolder) {
    await fetchFolderView(options.syncFolder, 20);
  }
  const proc = await probeSidecarProcess(Boolean(options.forceProc));
  const auth = readSanitizedAuthMetadata();
  const sidecar = readSidecarConfigAndState(proc);
  const threads = parseThreadRegistry();
  const sentHistory = parseSentHistory(MAIL_BRIDGE_PATHS.sentHistory, threads, 60);
  const audits = parseAuditLog(MAIL_BRIDGE_PATHS.auditLog, 60);
  const serviceEvents = parseServiceEvents(MAIL_BRIDGE_PATHS.serviceEvents, 60);
  const { history, stats } = buildUnifiedHistory(sentHistory, audits, serviceEvents, threads, 120);
  const { source: workflow, handoffMarkers } = readMailWorkflowSource();
  try {
    await enrichMailWorkflow(workflow, audits, handoffMarkers);
  } catch {
    workflow.unavailable.push('会话摘要');
  }

  return {
    generatedAt: new Date().toISOString(),
    workflow,
    auth,
    sidecar,
    threads,
    sentHistory,
    audits,
    serviceEvents,
    history,
    historyStats: stats,
    folderView: cachedFolderView,
    presetFolders: PRESET_FOLDERS,
  };
}

export function readLatestMailBridgeTimestamp(): number | null {
  let latest = 0;
  const check = (iso: string | null | undefined) => {
    const ms = Date.parse(iso ?? '');
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  };
  for (const t of parseThreadRegistry()) check(t.sentAt);
  for (const s of parseSentHistory(MAIL_BRIDGE_PATHS.sentHistory, [], 5)) check(s.ts);
  for (const a of parseAuditLog(MAIL_BRIDGE_PATHS.auditLog, 5)) check(a.ts);
  for (const e of parseServiceEvents(MAIL_BRIDGE_PATHS.serviceEvents, 5)) check(e.ts);
  const state = readJsonFile<Record<string, unknown>>(MAIL_BRIDGE_PATHS.bridgeState);
  if (typeof state?.updated_at === 'string') check(state.updated_at);
  return latest > 0 ? latest : null;
}
