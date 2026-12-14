import type { AgentProvider } from './agents.ts';
import type { RepositorySection } from './repository-catalog.ts';

export const experimentMaps = ['1c3s5z', 'MMM', '3s5z', '3s5z_vs_3s6z', '2s3z', 'MMM2'] as const;
export const experimentAlgorithms = ['mappo', 'rmappo'] as const;
export const experimentModes = {
  qualify_or_train: 'Qualify or train',
  qualify_only: 'Qualify existing models',
  train: 'Train',
} as const;

export const smacTaskType = 'smac-training';
export const generalTaskType = 'general';

export type TaskParameter = string | number | boolean | number[];

export interface ExperimentTaskField {
  key: string;
  label: string;
  type: 'text' | 'integer' | 'number' | 'boolean' | 'choice';
  required?: boolean;
  min?: number;
  max?: number;
  choices?: string[];
}

export interface ExperimentTaskType {
  id: string;
  label: string;
  fields: ExperimentTaskField[];
}

export type ResourceTone = 'green' | 'yellow' | 'red' | 'unknown';
export type ExperimentDevice = 'cpu' | 'gpu';

export interface ExperimentProject {
  repository: string;
  panel: string | null;
}

export interface ExperimentProjectOption {
  repository: string;
  title: string;
  sections: RepositorySection[];
  panels: { id: string; title: string }[];
}

export interface ExperimentConversation {
  id: string;
  title: string;
  provider?: AgentProvider;
}

export interface ExperimentGroup {
  id: string;
  title: string;
  purpose: string;
  conversationId: string | null;
  conversationTitle?: string;
  conversationProvider?: AgentProvider;
  created: number;
}

export interface ExperimentCodexReference {
  conversationId: string;
  provider?: AgentProvider;
  turnId: string;
  title: string;
  question: string;
  answer: string;
  at: number;
  method: 'receipt' | 'reference';
}

export interface ExperimentPhase {
  name: string;
  from: string;
  to: string | null;
  status: 'running' | 'complete' | 'resumed' | 'interrupted' | 'recorded';
  code: number | null;
}

export interface ExperimentAdmission {
  device: ExperimentDevice;
  available: boolean;
  freeSlots?: number;
  algorithms: string[];
  modes: string[];
  recipes?: { algorithm: string; modes: string[]; maps: string[] }[];
  taskTypes?: ExperimentTaskType[];
}

export interface ExperimentTimes {
  registeredAt: string | null;
  startedAt: string | null;
  trainingAt: string | null;
  endedAt: string | null;
}

export interface ExperimentIdentity {
  id: string;
  provider: string;
  title?: string;
  taskType?: string;
  notes?: string;
  parameters?: Record<string, TaskParameter>;
  map?: string;
  algorithm?: string;
  label?: string;
  status: string;
  times: ExperimentTimes;
  phases?: ExperimentPhase[];
  project?: ExperimentProject;
}

export interface ExperimentJob extends ExperimentIdentity {
  archived: boolean;
  mode?: string;
  phase: string;
  device: string;
  directory: string;
  error: string;
  seeds?: number[];
  progress: { seed: string; steps: number; target: number | null; checkpoint: number | null; unit?: string }[];
  qualification: { wins: number; episodes: number; passed: boolean | null }[];
}

export interface ExperimentArchive extends ExperimentIdentity {
  recordId: string;
  archived: boolean;
  archivedAt: string | null;
  events: { action: 'archive' | 'restore'; at: string; actor: string; note: string }[];
}

export interface ExperimentGpu {
  index: number;
  utilization: number | null;
  usedMiB: number | null;
  totalMiB: number | null;
  tone: ResourceTone;
  owners: string[];
}

export interface ExperimentSnapshot {
  connection: 'online' | 'cached' | 'offline';
  observedAt: string | null;
  issue: string | null;
  instance?: string;
  admission?: ExperimentAdmission;
  scheduler: { status: string; next: string | null; verified: boolean | null; paused: boolean; managed: boolean; workers: number | null };
  resources: {
    cpu: { value: number | null; threads: number | null; iowait: number | null; checkedAt: string | null; tone: ResourceTone };
    memory: { free: number | null; total: number | null; tone: ResourceTone };
    disk: { free: number | null; total: number | null; tone: ResourceTone };
    gpuTone: ResourceTone;
    availableGpus: number | null;
    lastAvailableGpus?: number | null;
    checkedAt: string | null;
    gpus: ExperimentGpu[];
  };
  jobs: ExperimentJob[];
  archives: ExperimentArchive[];
  events: { at: string; jobId: string; kind: string }[];
  profiles: Record<string, { epochs: number | null; miniBatches: number | null; rolloutThreads: number | null; episodeLength: number | null }>;
}

export type ServerExcludeSource = 'manual' | 'auto-fault';

export interface ServerProbeLayerResult {
  ok: boolean;
  summary: string;
  detail?: string;
  durationMs: number;
}

export interface ServerRecoveryProbeReport {
  serverId: string;
  checkedAt: string;
  trigger: 'manual' | 'scheduled';
  layer1: ServerProbeLayerResult;
  layer2: ServerProbeLayerResult | null;
  outcome: 'restored' | 'excluded_layer1' | 'excluded_layer2';
  restored: boolean;
  message: string;
}

export interface ExperimentServer {
  id: string;
  label: string;
  device: ExperimentDevice;
  type: 'legacy' | 'ssh';
  addressLine?: string;
  refresh?: ExperimentRefreshStatus;
  monitorOnly?: boolean;
  skipped?: boolean;
  skipReason?: string | null;
  excludeSource?: ServerExcludeSource | null;
  consecutiveFailures?: number;
  lastProbe?: ServerRecoveryProbeReport | null;
  setup?: ExperimentServerSetup;
  snapshot: ExperimentSnapshot | null;
}

export interface ExperimentRefreshStatus { enabled: boolean; seconds: number; activeSeconds: number; lastAttempt: number | null }

export interface ExperimentServerSetup {
  host: string;
  username: string;
  port?: number;
  auth: 'key' | 'password';
  identity?: string;
  fingerprint?: string;
  worker: string | null;
  config: string | null;
  hasPassword: boolean;
}

export type ExperimentRequestState = 'planned' | 'waiting' | 'submitting' | 'submitted' | 'review' | 'cancelled';
export interface ExperimentRequest {
  spec: ExperimentSubmission;
  preference: string[];
  project: ExperimentProject | null;
  state: ExperimentRequestState;
  target: string | null;
  targetKey: string | null;
  note: string;
  created: number;
  updated: number;
}

export interface ExperimentBoard {
  configured: boolean;
  refresh: ExperimentRefreshStatus;
  recoveryProbe?: {
    enabled: boolean;
    seconds: number;
    lastRun: { at: number; outcome: 'success' | 'partial' | 'failed' } | null;
    watcherActive?: boolean;
    nextCheckAt?: number | null;
  };
  snapshot: ExperimentSnapshot | null;
  servers: ExperimentServer[];
  skippedServers?: string[];
  requests: ExperimentRequest[];
  projects: ExperimentProjectOption[];
  taskTypes: ExperimentTaskType[];
  groups: ExperimentGroup[];
  groupMembership: Record<string, string>;
  serverOrder?: string[] | null;
  passwordStorage?: boolean;
  openSshIdentities?: string[];
  codexReferences?: Record<string, ExperimentCodexReference>;
}

export interface ExperimentSubmission {
  id: string;
  title: string;
  taskType: string;
  notes: string;
  parameters: Record<string, TaskParameter>;
}

export interface LegacySmacSubmission {
  id: string;
  map: typeof experimentMaps[number];
  algorithm: typeof experimentAlgorithms[number];
  mode: keyof typeof experimentModes;
  seeds: number[];
  steps: number;
  label: string;
  allow_mmm2_training: boolean;
}
