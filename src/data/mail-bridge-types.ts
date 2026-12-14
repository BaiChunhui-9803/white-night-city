export type MailBridgeModelTier = '' | 'flash' | 'pro' | 'flash_lite';

export interface MailBridgeAuthStatus {
  address: string;
  smtpHost: string;
  smtpPort: number;
  imapHost: string;
  imapPort: number;
  secretConfigured: boolean;
  smtpOk: boolean | null;
  imapOk: boolean | null;
  smtpDetail: string | null;
  imapDetail: string | null;
  checkedAt: string | null;
}

export interface MailBridgeServiceSettings {
  pollSeconds: number;
  archiveFolder: string;
  autoFileInbound: boolean;
  autoStart: boolean;
  model: MailBridgeModelTier;
  updatedAt: string | null;
}

export interface MailBridgeSidecarStatus {
  id: string;
  name: string;
  installed: boolean;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  managedBy: 'wnc' | 'external' | 'none';
  pollSeconds: number;
  archiveFolder: string;
  autoFileInbound: boolean;
  watchedFolders: string[];
  folderWatermarks: Record<string, { lastUid: number; uidvalidity: string | null }>;
  processedCount: number;
  stateUpdatedAt: string | null;
  logLines: string[];
  logUpdatedAt: string | null;
  settings: MailBridgeServiceSettings;
  dashboardHref: string;
}

export interface MailThreadRecord {
  messageId: string;
  conversationId: string;
  shortId: string;
  projectId: string | null;
  subject: string;
  folder: string;
  inReplyTo: string | null;
  sentAt: string | null;
  attachments: string[];
  linkedFromInbound: boolean;
}

export interface MailSentRecord {
  ts: string;
  source: string;
  from: string;
  to: string[];
  subject: string;
  bodyPreview: string | null;
  messageId: string;
  inReplyTo: string | null;
  conversationId: string | null;
  shortId: string | null;
  folder: string;
  verified: boolean;
  filed: boolean;
  flagged: boolean;
  attachments: Array<{ filename: string; bytes?: number; mime?: string }>;
  ok: boolean;
  error: string | null;
}

export interface MailAuditRecord {
  ts: string;
  folder: string;
  uid: number | null;
  from: string | null;
  messageId: string;
  subject: string;
  bodyPreview: string | null;
  attachments: string[];
  tier: string;
  mode: string;
  event?: string | null;
  inReplyTo?: string | null;
  conversationId: string | null;
  filedTo: string | null;
  ok: boolean;
  reason: string | null;
}

export type MailServiceEventAction =
  | 'start'
  | 'stop'
  | 'restart'
  | 'save-settings'
  | 'check-auth'
  | 'poll-once'
  | 'send-mail'
  | 'clear-log';

export interface MailServiceEventRecord {
  ts: string;
  action: MailServiceEventAction;
  ok: boolean;
  summary: string;
  detail: string | null;
  pid: number | null;
}

export type MailHistoryKind = 'outbound' | 'inbound' | 'service';

export interface MailHistoryItem {
  id: string;
  kind: MailHistoryKind;
  ts: string;
  ok: boolean;
  title: string;
  subtitle: string;
  bodyPreview: string | null;
  folder: string | null;
  messageId: string | null;
  conversationId: string | null;
  shortId: string | null;
  tier: string | null;
  mode: string | null;
  attachments: string[];
  flagged: boolean;
  source: string | null;
  error: string | null;
}

export interface MailHistoryStats {
  totalOutbound: number;
  totalInbound: number;
  totalServiceEvents: number;
  totalErrors: number;
  activeThreads: number;
}

export interface MailFolderMessage {
  uid: number;
  folder: string;
  messageId: string;
  inReplyTo: string | null;
  subject: string;
  from: string;
  fromName: string | null;
  date: string | null;
  sizeBytes: number;
  seen: boolean;
  flagged: boolean;
  direction: 'outbound' | 'inbound';
  conversationId: string | null;
}

export interface MailFolderSnapshot {
  folder: string;
  exists: boolean;
  total: number;
  unread: number;
  watchedFolders: string[];
  messages: MailFolderMessage[];
  syncedAt: string | null;
  error: string | null;
}

export interface MailBridgeSnapshot {
  generatedAt: string;
  workflow: MailWorkflowSource;
  auth: MailBridgeAuthStatus;
  sidecar: MailBridgeSidecarStatus;
  threads: MailThreadRecord[];
  sentHistory: MailSentRecord[];
  audits: MailAuditRecord[];
  serviceEvents: MailServiceEventRecord[];
  history: MailHistoryItem[];
  historyStats: MailHistoryStats;
  folderView: MailFolderSnapshot | null;
  presetFolders: string[];
}

export interface AgentMessageReceipt {
  id: string;
  title: string;
  sentAt: number;
  status: 'recorded' | 'pending' | 'received' | 'read';
  receivedAt?: number;
  step?: number;
}

// The timeline carries sanitized excerpts and opaque lookups for individual prompts.
export interface MailWorkInput {
  kind: 'direct' | 'edit' | 'scheduled' | 'agent' | 'agentReply' | 'mail' | 'queued';
  at: number;
  sentAt?: number;
  summary?: string;
  receipt?: AgentMessageReceipt;
  promptRef?: string;
}

export interface MailWorkTurn {
  agent: 'codex' | 'antigravity';
  taskId: string;
  title: string;
  summary?: string;
  inputs?: MailWorkInput[];
  promptRef?: string;
  handoff?: { key: string; step: number; at: number };
  directionId: string | null;
  direction: string | null;
  turnId: string;
  start: number;
  end: number;
  observed: number;
  exchange: boolean;
}

export interface MailWorkReview {
  key: string;
  codexId: string | null;
  agyId: string | null;
  step: number;
  phase: string;
  pending: boolean;
  cards: Array<{ step: number; subject: string; messageId: string; action: string; at: number }>;
  state: { step: number; handoffStep?: number; at: number; decision: string; agy: string; codex: string; phase: string; pending: boolean } | null;
  handoffs: Array<{ step: number; kind: string; status: string; at: number; receivedAt?: number }>;
}

export interface MailWorkflowSource {
  turns: MailWorkTurn[];
  markers?: Array<{ messageId: string; at: number; kind: 'received' | 'working' | 'response' | 'error'; detail?: string }>;
  reviews: MailWorkReview[];
  syncedAt: number | null;
  unavailable: string[];
}

export interface MailPollResult {
  ok: boolean;
  dryRun: boolean;
  event: string;
  watchedFolders: string[];
  eventsCount: number;
  events: Array<Record<string, unknown>>;
  error?: string;
}

export interface MailSendResult {
  ok: boolean;
  from: string;
  to: string[];
  subject: string;
  messageId: string | null;
  conversationId: string | null;
  targetFolder: string | null;
  verified: boolean;
  filed: boolean;
  flagged: boolean;
  attachments: Array<{ filename: string; bytes: number; mime: string }>;
  wncReceiptRecorded: boolean;
  error?: string;
}
