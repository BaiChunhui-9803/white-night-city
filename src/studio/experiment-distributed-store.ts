import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { cpus as osCpus, freemem as osFreemem, totalmem as osTotalmem, userInfo as osUserInfo } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { contentDirectory } from '../db/content.ts';
import { experimentConsoleConfigs, experimentIdentityPath, type ExperimentSshConfig } from './experiment-console-config.ts';
import { resolveHubRoots } from './experiment-hub.ts';
import { passwordSshBuffer } from './experiment-password-ssh.ts';
import {
  evaluateRollingDispatchGuard,
  readServerPerfHistory,
  recordPerfFromTelemetry,
  type PerfSampleSource,
  type RollingGuardTier,
  type ServerPerfHistoryPayload,
} from './experiment-perf-store.ts';
import {
  isCriticalFaultMessage,
  isServerSkipped,
  readSkippedServerIds,
  recordServerFailure,
  recordServerHealthy,
  serverSkipReason,
} from './experiment-server-filter.ts';

export type DistributedArmState = 'running' | 'blocked' | 'completed' | 'queued';
export type DistributedBatchId =
  | 'v29_ab_no_engage_full19'
  | 'v28_scheme2_pk'
  | 'v27_v23r_anneal_tail'
  | 'v26_baselines_fair_parity'
  | 'v25_dyim_targeted_scale'
  | 'v24_dyim_extra3seeds'
  | 'v23_underbudget_resume_3x'
  | 'v23_underbudget_scratch_3x'
  | 'v22_codebook_cap_and_gate'
  | 'v21_locked_pk'
  | 'v20_gentle_anneal'
  | 'v19_fixed_capacity'
  | 'v18_codebook_ops_ablation'
  | 'v17_custom_formations'
  | 'v16_pymarl_baselines'
  | 'v15_anneal_eval'
  | 'v14_dyim_v3'
  | 'v13_dyim_scale'
  | 'v12_dyim_v2'
  | 'v11_40k_10seed'
  | 'v10_all13';

export function normalizeDistributedBatchId(raw: unknown): DistributedBatchId {
  if (raw === 'v29_ab_no_engage_full19' || raw === 'v29' || raw === 'v29_noe' || raw === 'v29_no_engage') return 'v29_ab_no_engage_full19';
  if (raw === 'v28_scheme2_pk' || raw === 'v28' || raw === 'v28_pk') return 'v28_scheme2_pk';
  if (raw === 'v27_v23r_anneal_tail' || raw === 'v27' || raw === 'v27_anneal' || raw === 'v27_tail') return 'v27_v23r_anneal_tail';
  if (raw === 'v26_baselines_fair_parity' || raw === 'v26' || raw === 'v26_baselines') return 'v26_baselines_fair_parity';
  if (raw === 'v25_dyim_targeted_scale' || raw === 'v25' || raw === 'v25_scale') return 'v25_dyim_targeted_scale';
  if (raw === 'v24_dyim_extra3seeds' || raw === 'v24' || raw === 'v24_extra3') return 'v24_dyim_extra3seeds';
  if (raw === 'v23_underbudget_resume_3x' || raw === 'v23r' || raw === 'v23_resume') return 'v23_underbudget_resume_3x';
  if (raw === 'v23_underbudget_scratch_3x' || raw === 'v23s' || raw === 'v23_scratch') return 'v23_underbudget_scratch_3x';
  if (raw === 'v22_codebook_cap_and_gate' || raw === 'v22') return 'v22_codebook_cap_and_gate';
  if (raw === 'v21_locked_pk' || raw === 'v21') return 'v21_locked_pk';
  if (raw === 'v20_gentle_anneal' || raw === 'v20') return 'v20_gentle_anneal';
  if (raw === 'v19_fixed_capacity' || raw === 'v19') return 'v19_fixed_capacity';
  if (raw === 'v18_codebook_ops_ablation' || raw === 'v18') return 'v18_codebook_ops_ablation';
  if (raw === 'v17_custom_formations' || raw === 'v17') return 'v17_custom_formations';
  if (raw === 'v16_pymarl_baselines' || raw === 'v16') return 'v16_pymarl_baselines';
  if (raw === 'v15_anneal_eval' || raw === 'v15') return 'v15_anneal_eval';
  if (raw === 'v14_dyim_v3' || raw === 'v14') return 'v14_dyim_v3';
  if (raw === 'v13_dyim_scale' || raw === 'v13') return 'v13_dyim_scale';
  if (raw === 'v12_dyim_v2' || raw === 'v12') return 'v12_dyim_v2';
  if (raw === 'v10_all13' || raw === 'v10') return 'v10_all13';
  return 'v11_40k_10seed';
}

export interface GpuHoldRecord {
  server_id: string;
  gpu_index: number;
  status: 'requested' | 'active' | 'released' | 'expired';
  ttl_min: number;
  mem_mb: number;
  remote_pid: number | null;
  started_at: string;
  expires_at: string;
  remaining_min: number;
  note: string;
  updated_at: string;
  hold_command: string;
  release_command: string;
}

export interface DistributedArmItem {
  queue_index: number;
  group_index: number;
  arm_key: string;
  track: string;
  scenario: string;
  regime: string;
  method: string;
  seed: number;
  state: DistributedArmState;
  host_id: string | null;
  direction: 'forward' | 'backward' | null;
  gpu: number | null;
  steps: number;
  target_steps: number;
  all9_win_rate: number | null;
  wall_seconds: number | null;
  error: string;
  updated_at: string | null;
}

export interface DistributedDispatchConfig {
  batch_id: DistributedBatchId;
  local_workers: number;
  server_id: string;
  server_gpus: number[];
  server_workers: number;
  enable_cpu_server: boolean;
  cpu_workers: number;
  auto_release_holds: boolean;
  updated_at: string;
}

export interface DistributedScenarioSummary {
  scenario: string;
  total: number;
  completed: number;
  running: number;
  blocked: number;
  queued: number;
}

export interface DistributedTimingInfo {
  status: 'running' | 'paused' | 'completed' | 'not_started';
  started_at: string | null;
  last_activity_at: string | null;
  elapsed_seconds: number;
  cumulative_arm_seconds: number;
  estimated_remaining_seconds: number | null;
  estimated_finish_at: string | null;
  active_workers: number;
  assumed_workers: number;
  avg_arm_seconds: number | null;
  basis: string;
}

export interface DistributedVersionSummary {
  batch_id: DistributedBatchId;
  short_label: string;
  completed: number;
  running: number;
  blocked: number;
  queued: number;
  total: number;
  timing: DistributedTimingInfo;
}

export interface DistributedBoardPayload {
  batch_id: DistributedBatchId;
  batch_label: string;
  runs_dir: string;
  manifest_exists: boolean;
  train_steps: number;
  seeds: number[];
  methods: string[];
  counts: {
    total: number;
    completed: number;
    running: number;
    blocked: number;
    queued: number;
  };
  timing: DistributedTimingInfo;
  all_versions: DistributedVersionSummary[];
  convergence: {
    total_groups: number;
    forward_completed_arms: number;
    forward_running_arms: number;
    forward_blocked_arms: number;
    forward_frontier_group: number;
    backward_completed_arms: number;
    backward_running_arms: number;
    backward_blocked_arms: number;
    backward_frontier_group: number;
    untouched_groups: number;
  };
  scenarios: DistributedScenarioSummary[];
  arms: DistributedArmItem[];
  gpu_holds: GpuHoldRecord[];
  skipped_servers?: string[];
  config: DistributedDispatchConfig;
  commands: {
    init_manifest: string;
    local_forward: string;
    server_backward: string;
    cpu_backward: string;
  };
}

const ALL13_SCENARIOS = [
  '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
  '5m_vs_6m', '10m_vs_11m', 'MMM2',
  '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s',
] as const;

const CORE4_SCENARIOS = ['3m', '8m', '2s3z', 'MMM'] as const;
const V13_SYMMETRIC_PK_SCENARIOS = ['3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM'] as const;
const V13_LEGACY_MM_SCENARIOS = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] as const;
const V14_SEEDS = [101, 202, 303] as const;
const V14_SC2BA_CORE5 = ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
const V14_SC2BA_SENS4 = ['3m', '2s3z', 'MMM', '3s5z'] as const;
const V14_LEGACY_CORE1 = ['MM8m'] as const;
const V14_EPISODE_BUDGET: Record<string, number> = {
  '3m': 12000,
  '2s3z': 15000,
  'MMM': 15000,
  '3s5z': 20000,
  '1c3s5z': 20000,
  'MM8m': 20000,
};
const V14_ABLATION_METHODS = ['ab-no-im', 'ab-fixed-im1ch', 'ab-no-engage', 'ab-no-unit-fusion', 'ab-fixed-k', 'ab-no-guid'] as const;
const V14_SENSITIVITY_METHODS = ['im-ring', 'im-gauss-s15', 'im-gauss-s30', 'im-gauss-s50', 'im-ana-weight', 'im-equal-1ch'] as const;
const B1_NET_REGIMES = ['fixed-bot', 'fixed-qmix', 'fixed-dop', 'fixed-vdn', 'fixed-coma', 'pool-algos8'] as const;
const FOUR_METHODS = ['im-hash', 'im-medoid', 'unit-set', 'im-grid'] as const;
const V11_SEEDS = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];
const V10_SEEDS = [101, 202, 303];

const SERVER_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VALID_STATES = new Set<DistributedArmState>(['running', 'blocked', 'completed', 'queued']);

function openDb(): DatabaseSync {
  const dir = contentDirectory();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'experiment-distributed.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS gpu_holds (
      server_id TEXT NOT NULL,
      gpu_index INTEGER NOT NULL,
      status TEXT NOT NULL,
      ttl_min INTEGER NOT NULL,
      mem_mb INTEGER NOT NULL,
      remote_pid INTEGER,
      started_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (server_id, gpu_index)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS distributed_arms (
      batch_id TEXT NOT NULL,
      arm_key TEXT NOT NULL,
      track TEXT NOT NULL,
      scenario TEXT NOT NULL,
      regime TEXT NOT NULL,
      method TEXT NOT NULL,
      seed INTEGER NOT NULL,
      state TEXT NOT NULL,
      host_id TEXT,
      direction TEXT,
      gpu INTEGER,
      steps INTEGER NOT NULL DEFAULT 0,
      target_steps INTEGER NOT NULL DEFAULT 40000,
      all9_win_rate REAL,
      wall_seconds REAL,
      error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (batch_id, arm_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS distributed_config (
      batch_id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `);
  return db;
}

function defaultConfig(batchId: DistributedBatchId): DistributedDispatchConfig {
  if (batchId === 'v21_locked_pk') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [4],
      server_workers: 6,
      enable_cpu_server: true,
      cpu_workers: 12,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v29_ab_no_engage_full19') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [],
      server_workers: 16,
      enable_cpu_server: true,
      cpu_workers: 16,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v28_scheme2_pk') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
      server_workers: 24,
      enable_cpu_server: true,
      cpu_workers: 36,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v27_v23r_anneal_tail') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
      server_workers: 24,
      enable_cpu_server: true,
      cpu_workers: 24,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v26_baselines_fair_parity') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
      server_workers: 24,
      enable_cpu_server: true,
      cpu_workers: 72,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v25_dyim_targeted_scale') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
      server_workers: 24,
      enable_cpu_server: true,
      cpu_workers: 60,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v24_dyim_extra3seeds') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
      server_workers: 60,
      enable_cpu_server: true,
      cpu_workers: 36,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x') {
    return {
      batch_id: batchId,
      local_workers: 2,
      server_id: 'gpu',
      server_gpus: [5, 6, 7],
      server_workers: 9,
      enable_cpu_server: true,
      cpu_workers: 24,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v22_codebook_cap_and_gate' || batchId === 'v20_gentle_anneal' || batchId === 'v19_fixed_capacity' || batchId === 'v18_codebook_ops_ablation') {
    return {
      batch_id: batchId,
      local_workers: 4,
      server_id: 'gpu',
      server_gpus: [4],
      server_workers: 6,
      enable_cpu_server: true,
      cpu_workers: 12,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v17_custom_formations' || batchId === 'v16_pymarl_baselines') {
    return {
      batch_id: batchId,
      local_workers: 1,
      server_id: 'gpu',
      server_gpus: [4],
      server_workers: 12,
      enable_cpu_server: true,
      cpu_workers: 36,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v15_anneal_eval') {
    return {
      batch_id: batchId,
      local_workers: 1,
      server_id: 'gpu',
      server_gpus: [4],
      server_workers: 8,
      enable_cpu_server: false,
      cpu_workers: 16,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v14_dyim_v3') {
    return {
      batch_id: batchId,
      local_workers: 1,
      server_id: 'gpu',
      server_gpus: [4],
      server_workers: 24,
      enable_cpu_server: false,
      cpu_workers: 24,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v13_dyim_scale') {
    return {
      batch_id: batchId,
      local_workers: 1,
      server_id: 'cpu',
      server_gpus: [],
      server_workers: 24,
      enable_cpu_server: true,
      cpu_workers: 24,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  if (batchId === 'v12_dyim_v2') {
    return {
      batch_id: batchId,
      local_workers: 1,
      server_id: 'cpu',
      server_gpus: [],
      server_workers: 8,
      enable_cpu_server: true,
      cpu_workers: 8,
      auto_release_holds: false,
      updated_at: new Date().toISOString(),
    };
  }
  return {
    batch_id: batchId,
    local_workers: 6,
    server_id: 'gpu',
    server_gpus: [0],
    server_workers: 8,
    enable_cpu_server: false,
    cpu_workers: 12,
    auto_release_holds: true,
    updated_at: new Date().toISOString(),
  };
}

export function readDistributedConfig(batchId: DistributedBatchId = 'v11_40k_10seed'): DistributedDispatchConfig {
  const db = openDb();
  try {
    const row = db.prepare('SELECT config_json FROM distributed_config WHERE batch_id = ?').get(batchId) as { config_json?: string } | undefined;
    if (!row?.config_json) return defaultConfig(batchId);
    const parsed = JSON.parse(row.config_json) as Partial<DistributedDispatchConfig>;
    return {
      ...defaultConfig(batchId),
      ...parsed,
      batch_id: batchId,
      server_gpus: Array.isArray(parsed.server_gpus)
        ? parsed.server_gpus.filter((n) => Number.isInteger(n) && n >= 0 && n <= 15)
        : [0],
    };
  } catch {
    return defaultConfig(batchId);
  } finally {
    db.close();
  }
}

export function saveDistributedConfig(input: Record<string, unknown>): DistributedDispatchConfig {
  const batchId = normalizeDistributedBatchId(input.batch_id);
  const prev = readDistributedConfig(batchId);
  const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const rawGpus = Array.isArray(input.server_gpus) ? input.server_gpus : prev.server_gpus;
  const gpus = [...new Set(rawGpus.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 15))].sort((a, b) => a - b);
  const serverId = typeof input.server_id === 'string' && SERVER_ID_RE.test(input.server_id) ? input.server_id : prev.server_id;
  const next: DistributedDispatchConfig = {
    batch_id: batchId,
    local_workers: clampInt(input.local_workers, 1, 24, prev.local_workers),
    server_id: serverId,
    server_gpus: gpus,
    server_workers: clampInt(input.server_workers, 1, 64, prev.server_workers),
    enable_cpu_server: input.enable_cpu_server === undefined ? prev.enable_cpu_server : Boolean(input.enable_cpu_server),
    cpu_workers: clampInt(input.cpu_workers, 1, 96, prev.cpu_workers),
    auto_release_holds: input.auto_release_holds === undefined ? prev.auto_release_holds : Boolean(input.auto_release_holds),
    updated_at: new Date().toISOString(),
  };
  const db = openDb();
  try {
    db.prepare(`
      INSERT INTO distributed_config (batch_id, config_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(batch_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
    `).run(batchId, JSON.stringify(next), next.updated_at);
  } finally {
    db.close();
  }
  return next;
}

function hydrateHold(row: {
  server_id: string;
  gpu_index: number;
  status: string;
  ttl_min: number;
  mem_mb: number;
  remote_pid: number | null;
  started_at: string;
  expires_at: string;
  note: string;
  updated_at: string;
}): GpuHoldRecord {
  const nowMs = Date.now();
  const expMs = Date.parse(row.expires_at);
  const expired = (row.status === 'requested' || row.status === 'active') && Number.isFinite(expMs) && expMs <= nowMs;
  const status = (expired ? 'expired' : row.status) as GpuHoldRecord['status'];
  const remainingMin = status === 'requested' || status === 'active'
    ? Math.max(0, Math.ceil((expMs - nowMs) / 60_000))
    : 0;
  const safeNote = row.note.replace(/["'`$\\]/g, '').slice(0, 80);
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const holdCmdPrefix = `python3 ${remoteBase}/deployment/gpu_hold.py --state-dir ${remoteBase}/.wnc_gpu_holds`;
  return {
    server_id: row.server_id,
    gpu_index: row.gpu_index,
    status,
    ttl_min: row.ttl_min,
    mem_mb: row.mem_mb,
    remote_pid: row.remote_pid,
    started_at: row.started_at,
    expires_at: row.expires_at,
    remaining_min: remainingMin,
    note: row.note,
    updated_at: row.updated_at,
    hold_command: `${holdCmdPrefix} hold --gpu ${row.gpu_index} --ttl-min ${row.ttl_min} --mem-mb ${row.mem_mb}${safeNote ? ` --note "${safeNote}"` : ''}`,
    release_command: `${holdCmdPrefix} release --gpu ${row.gpu_index}`,
  };
}

export function listGpuHolds(): GpuHoldRecord[] {
  const db = openDb();
  try {
    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE gpu_holds SET status = 'expired', updated_at = ? WHERE status IN ('requested', 'active') AND expires_at <= ?`).run(nowIso, nowIso);
    const rows = db.prepare('SELECT * FROM gpu_holds ORDER BY server_id, gpu_index').all() as unknown as Parameters<typeof hydrateHold>[0][];
    return rows.map(hydrateHold);
  } finally {
    db.close();
  }
}

export function requestGpuHold(input: {
  server_id?: unknown;
  gpu_index?: unknown;
  ttl_min?: unknown;
  mem_mb?: unknown;
  note?: unknown;
}): GpuHoldRecord {
  const serverId = typeof input.server_id === 'string' && SERVER_ID_RE.test(input.server_id) ? input.server_id : '';
  if (!serverId) throw new Error('请选择有效的服务器 ID。');
  const gpuIndex = Number(input.gpu_index);
  if (!Number.isInteger(gpuIndex) || gpuIndex < 0 || gpuIndex > 15) throw new Error('请选择有效的 GPU 卡号（0–15）。');
  const ttlMin = Math.min(480, Math.max(5, Number.isInteger(Number(input.ttl_min)) ? Number(input.ttl_min) : 60));
  const memMb = Math.min(20480, Math.max(128, Number.isInteger(Number(input.mem_mb)) ? Number(input.mem_mb) : 1024));
  const note = String(input.note ?? 'SC2BA v11 实验前预占').trim().slice(0, 160);
  const now = new Date();
  const expires = new Date(now.getTime() + ttlMin * 60_000);
  const startedIso = now.toISOString();
  const expiresIso = expires.toISOString();

  const db = openDb();
  try {
    db.prepare(`
      INSERT INTO gpu_holds (server_id, gpu_index, status, ttl_min, mem_mb, remote_pid, started_at, expires_at, note, updated_at)
      VALUES (?, ?, 'requested', ?, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT(server_id, gpu_index) DO UPDATE SET
        status = 'requested',
        ttl_min = excluded.ttl_min,
        mem_mb = excluded.mem_mb,
        remote_pid = NULL,
        started_at = excluded.started_at,
        expires_at = excluded.expires_at,
        note = excluded.note,
        updated_at = excluded.updated_at
    `).run(serverId, gpuIndex, ttlMin, memMb, startedIso, expiresIso, note, startedIso);
    const row = db.prepare('SELECT * FROM gpu_holds WHERE server_id = ? AND gpu_index = ?').get(serverId, gpuIndex) as unknown as Parameters<typeof hydrateHold>[0];
    return hydrateHold(row);
  } finally {
    db.close();
  }
}

export function syncGpuHold(input: {
  server_id?: unknown;
  gpu_index?: unknown;
  status?: unknown;
  remote_pid?: unknown;
  ttl_min?: unknown;
  mem_mb?: unknown;
  expires_at?: unknown;
  note?: unknown;
}): GpuHoldRecord {
  const serverId = typeof input.server_id === 'string' && SERVER_ID_RE.test(input.server_id) ? input.server_id : '';
  const gpuIndex = Number(input.gpu_index);
  if (!serverId || !Number.isInteger(gpuIndex) || gpuIndex < 0 || gpuIndex > 15) {
    throw new Error('无效的服务器 ID 或 GPU 卡号。');
  }
  const allowed = new Set(['requested', 'active', 'released', 'expired']);
  const status = typeof input.status === 'string' && allowed.has(input.status) ? input.status : 'active';
  const pid = Number.isInteger(Number(input.remote_pid)) && Number(input.remote_pid) > 0 ? Number(input.remote_pid) : null;
  const ttlMin = Number.isInteger(Number(input.ttl_min)) && Number(input.ttl_min) >= 5 ? Math.min(480, Number(input.ttl_min)) : 60;
  const memMb = Number.isInteger(Number(input.mem_mb)) && Number(input.mem_mb) >= 128 ? Math.min(20480, Number(input.mem_mb)) : null;
  const now = new Date();
  const expiresIso = typeof input.expires_at === 'string' && Number.isFinite(Date.parse(input.expires_at))
    ? input.expires_at
    : new Date(now.getTime() + ttlMin * 60_000).toISOString();
  const note = String(input.note ?? '').trim().slice(0, 160);
  const nowIso = now.toISOString();

  const db = openDb();
  try {
    db.prepare(`
      INSERT INTO gpu_holds (server_id, gpu_index, status, ttl_min, mem_mb, remote_pid, started_at, expires_at, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(server_id, gpu_index) DO UPDATE SET
        status = excluded.status,
        ttl_min = excluded.ttl_min,
        mem_mb = CASE WHEN ? IS NOT NULL THEN excluded.mem_mb ELSE gpu_holds.mem_mb END,
        remote_pid = excluded.remote_pid,
        started_at = excluded.started_at,
        expires_at = excluded.expires_at,
        note = CASE WHEN excluded.note <> '' THEN excluded.note ELSE gpu_holds.note END,
        updated_at = excluded.updated_at
    `).run(serverId, gpuIndex, status, ttlMin, memMb ?? 1024, pid, nowIso, expiresIso, note, nowIso, memMb);
    const row = db.prepare('SELECT * FROM gpu_holds WHERE server_id = ? AND gpu_index = ?').get(serverId, gpuIndex) as unknown as Parameters<typeof hydrateHold>[0];
    return hydrateHold(row);
  } finally {
    db.close();
  }
}

export function releaseGpuHold(serverIdInput: unknown, gpuIndexInput: unknown): GpuHoldRecord | null {
  const serverId = typeof serverIdInput === 'string' && SERVER_ID_RE.test(serverIdInput) ? serverIdInput : '';
  const gpuIndex = Number(gpuIndexInput);
  if (!serverId || !Number.isInteger(gpuIndex) || gpuIndex < 0 || gpuIndex > 15) {
    throw new Error('无效的服务器 ID 或 GPU 卡号。');
  }
  const nowIso = new Date().toISOString();
  const db = openDb();
  try {
    db.prepare(`UPDATE gpu_holds SET status = 'released', remote_pid = NULL, updated_at = ? WHERE server_id = ? AND gpu_index = ?`)
      .run(nowIso, serverId, gpuIndex);
    const row = db.prepare('SELECT * FROM gpu_holds WHERE server_id = ? AND gpu_index = ?').get(serverId, gpuIndex) as unknown as Parameters<typeof hydrateHold>[0] | undefined;
    return row ? hydrateHold(row) : null;
  } finally {
    db.close();
  }
}

export function reportDistributedArm(input: Record<string, unknown>): { ok: true; arm_key: string; state: DistributedArmState } {
  const batchId = normalizeDistributedBatchId(input.batch_id);
  const armKey = String(input.arm_key ?? '').trim().slice(0, 160);
  if (!armKey || !/^[A-Za-z0-9_/-]+$/.test(armKey)) throw new Error('Invalid arm_key.');
  const state = String(input.state ?? '') as DistributedArmState;
  if (!VALID_STATES.has(state)) throw new Error('Invalid arm state (expected running|blocked|completed|queued).');
  const scenario = String(input.scenario ?? armKey.split('/')[0] ?? '').trim().slice(0, 64);
  const regime = String(input.regime ?? armKey.split('/')[1] ?? '').trim().slice(0, 64);
  const method = String(input.method ?? armKey.split('/')[2] ?? '').trim().slice(0, 64);
  const defaultTrack = batchId === 'v29_ab_no_engage_full19'
    ? (scenario === '8m' || scenario === '25m' ? 'v29-Sym7-noE' : 'v29-Asym6-noE')
    : batchId === 'v28_scheme2_pk'
    ? (regime === 'pk-full14' || method === 'arena-pk-full14' ? 'v28-P1-Full14' : 'v28-P0-Core5')
    : batchId === 'v27_v23r_anneal_tail'
    ? 'v27-AnnealTail-4k'
    : batchId === 'v26_baselines_fair_parity'
    ? (method.endsWith('-scale') ? 'v26-ScaleParity-Scratch' : 'v26-ExtraSeeds-1x')
    : batchId === 'v25_dyim_targeted_scale'
    ? (method === 'dyim-v3-scale-resume'
      ? 'v25-Scale-Resume'
      : method === 'dyim-v3-scale-scratch'
        ? 'v25-Scale-Scratch'
        : 'v25-MoreSeeds-Scratch')
    : batchId === 'v24_dyim_extra3seeds'
    ? (['MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8', 'MM8m'].includes(scenario)
      ? 'v24-MM6'
      : ((scenario === '5m_vs_6m' || scenario === '10m_vs_11m' || scenario === 'MMM2' || scenario === '25m') && regime === 'pool-all9')
        || (scenario === '3s5z_vs_3s6z' && regime === 'fixed-bot')
        ? 'v24-UnderBudget-3x'
        : regime === 'pool-all9' ? 'v24-SC2BA-Pool' : 'v24-SC2BA-Bot')
    : (batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x')
    ? (scenario === '25m' ? 'v23-PoolAll9-Swarm' : scenario === '3s5z_vs_3s6z' ? 'v23-FixedBot-Zero' : 'v23-PoolAll9-Hard')
    : batchId === 'v22_codebook_cap_and_gate'
    ? (method === 'ab-no-warmup-gate' ? 'v22-NoWarmupGate' : 'v22-CapRelax')
    : batchId === 'v21_locked_pk'
    ? (regime === 'pk-mm6-full7' || method === 'arena-pk-mm6-full7'
      ? 'v21-P2-MM6-Full7'
      : regime === 'pk-full14' || method === 'arena-pk-full14' ? 'v21-P1-Full14' : 'v21-P0-Core5')
    : batchId === 'v20_gentle_anneal'
      ? 'v20-GentleAnneal'
      : batchId === 'v19_fixed_capacity'
        ? 'v19-FixedK'
        : batchId === 'v18_codebook_ops_ablation'
          ? 'v18-CodebookOps'
          : batchId === 'v17_custom_formations'
    ? (method === 'dyim-v3-zero'
      ? 'v17-P0-ZeroAnneal'
      : ['5m_vs_6m', '10m_vs_11m', 'MMM2'].includes(scenario)
        ? 'v17-P0-UnderBudget'
        : !scenario.includes('_tight') && !scenario.includes('_surr') && !scenario.includes('_rand')
          ? 'v17-P0-EgateSMAC'
          : ['dyim-v3-egate', 'dyim-v3', 'onpolicy-mappo', 'pymarl-qmix'].includes(method)
            ? (regime === 'pool-all9' ? 'v17-P1-Pool' : 'v17-P1-Bot')
            : (regime === 'pool-all9' ? 'v17-P2-Pool' : 'v17-P2-Bot'))
    : batchId === 'v16_pymarl_baselines'
    ? (scenario.startsWith('MM') && scenario !== 'MM8m'
      ? 'v16-Ext-Legacy5'
      : (V14_SC2BA_CORE5 as readonly string[]).includes(scenario) || scenario === 'MM8m'
        ? 'v16-Core'
        : 'v16-Ext-SC2BA8')
    : (batchId === 'v15_anneal_eval' || batchId === 'v14_dyim_v3')
    ? (method === 'arena-pk'
      ? (batchId === 'v15_anneal_eval' ? 'v15-PK' : 'v14-PK')
      : method.startsWith('ab-')
        ? (batchId === 'v15_anneal_eval' ? 'v15-Ablation' : 'v14-Ablation')
        : method.startsWith('im-')
          ? (batchId === 'v15_anneal_eval' ? 'v15-Sensitivity' : 'v14-Sensitivity')
          : (batchId === 'v15_anneal_eval' ? 'v15-Main' : 'v14-Main'))
    : batchId === 'v13_dyim_scale'
    ? (method === 'arena-pk'
      ? 'v13-PK'
      : ['dyim-curr', 'dyim-fixed-k', 'dyim-no-guid', 'dyim-im1ch', 'dyim-cont'].includes(method)
        ? 'v13-Ablation'
        : scenario.startsWith('MM') ? 'v13-Main-MM' : 'v13-Main-SC2BA')
    : batchId === 'v12_dyim_v2'
      ? (method === 'arena-pk' ? 'v12-D' : method === 'dyim-312' ? 'v12-A' : method.startsWith('dyim') ? 'v12-B' : 'v12-C')
      : (regime === 'pool-all9' ? (batchId === 'v10_all13' ? 'v10-A1' : 'v11-A1') : (batchId === 'v10_all13' ? 'v10-B1' : 'v11-B1'));
  const track = String(input.track ?? defaultTrack).slice(0, 32);
  const seed = Number.isInteger(Number(input.seed)) ? Number(input.seed) : Number((armKey.match(/seed_(\d+)/) ?? [])[1] ?? 0);
  const hostId = typeof input.host_id === 'string' && input.host_id.trim() ? input.host_id.trim().slice(0, 64) : null;
  const direction = input.direction === 'forward' || input.direction === 'backward' ? input.direction : null;
  const gpu = input.gpu !== null && input.gpu !== undefined && Number.isInteger(Number(input.gpu)) ? Number(input.gpu) : null;
  const steps = Number.isFinite(Number(input.steps)) ? Math.max(0, Math.round(Number(input.steps))) : 0;
  const targetSteps = Number.isFinite(Number(input.target_steps)) && Number(input.target_steps) > 0
    ? Math.round(Number(input.target_steps))
    : (batchId === 'v10_all13' ? 8000 : 40000);
  const all9 = input.all9_win_rate !== null && input.all9_win_rate !== undefined && Number.isFinite(Number(input.all9_win_rate))
    ? Number(input.all9_win_rate)
    : null;
  const wallSeconds = input.wall_seconds !== null && input.wall_seconds !== undefined && Number.isFinite(Number(input.wall_seconds))
    ? Number(input.wall_seconds)
    : null;
  const error = String(input.error ?? '').trim().slice(0, 800);
  const nowIso = new Date().toISOString();

  const db = openDb();
  try {
    db.prepare(`
      INSERT INTO distributed_arms
        (batch_id, arm_key, track, scenario, regime, method, seed, state, host_id, direction, gpu, steps, target_steps, all9_win_rate, wall_seconds, error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(batch_id, arm_key) DO UPDATE SET
        state = excluded.state,
        host_id = COALESCE(excluded.host_id, distributed_arms.host_id),
        direction = COALESCE(excluded.direction, distributed_arms.direction),
        gpu = excluded.gpu,
        steps = excluded.steps,
        target_steps = excluded.target_steps,
        all9_win_rate = COALESCE(excluded.all9_win_rate, distributed_arms.all9_win_rate),
        wall_seconds = COALESCE(excluded.wall_seconds, distributed_arms.wall_seconds),
        error = excluded.error,
        updated_at = excluded.updated_at
    `).run(batchId, armKey, track, scenario, regime, method, seed, state, hostId, direction, gpu, steps, targetSteps, all9, wallSeconds, error, nowIso);
  } finally {
    db.close();
  }
  invalidateVersionSummaryCache(batchId);
  return { ok: true, arm_key: armKey, state };
}

export function retryBlockedArm(batchIdInput: unknown, armKeyInput: unknown): { ok: true; arm_key: string } {
  const batchId = normalizeDistributedBatchId(batchIdInput);
  const armKey = String(armKeyInput ?? '').trim();
  if (!armKey) throw new Error('请选择需要重试的任务键。');
  const db = openDb();
  try {
    db.prepare(`UPDATE distributed_arms SET state = 'queued', error = '', steps = 0, updated_at = ? WHERE batch_id = ? AND arm_key = ?`)
      .run(new Date().toISOString(), batchId, armKey);
  } finally {
    db.close();
  }
  invalidateVersionSummaryCache(batchId);
  return { ok: true, arm_key: armKey };
}

interface ManifestGroup {
  index: number;
  track: string;
  scenario: string;
  regime: string;
  seed: number;
  methods: string[];
  train_steps: number;
}

function buildCanonicalV12Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const specs: [string, string, string, string, number, number][] = [
    ['v12-A', 'MM8', 'fixed-bot', 'dyim-312', 101, 40000],
    ['v12-B', '3m', 'pool-all9', 'dyim-resume', 101, 160000],
    ['v12-B', '3m', 'fixed-bot', 'dyim-resume', 101, 160000],
    ['v12-B', '3m', 'pool-all9', 'dyim-curr', 101, 160000],
    ['v12-B', '2s3z', 'pool-all9', 'dyim-resume', 101, 120000],
    ['v12-B', '2s3z', 'fixed-bot', 'dyim-resume', 101, 120000],
    ['v12-C', '3m', 'pool-all9', 'pymarl-qmix', 101, 160000],
    ['v12-C', '3m', 'fixed-bot', 'pymarl-qmix', 101, 160000],
    ['v12-C', '3m', 'pool-all9', 'onpolicy-mappo', 101, 160000],
    ['v12-C', '3m', 'fixed-bot', 'onpolicy-mappo', 101, 160000],
    ['v12-C', '2s3z', 'pool-all9', 'pymarl-qmix', 101, 40000],
    ['v12-C', '2s3z', 'fixed-bot', 'pymarl-qmix', 101, 40000],
    ['v12-C', '2s3z', 'pool-all9', 'onpolicy-mappo', 101, 40000],
    ['v12-C', '2s3z', 'fixed-bot', 'onpolicy-mappo', 101, 40000],
    ['v12-C', 'MM4m', 'fixed-bot', 'pymarl-qmix', 101, 40000],
    ['v12-C', 'MM8', 'fixed-bot', 'pymarl-qmix', 101, 40000],
    ['v12-C', 'MM4m', 'fixed-bot', 'onpolicy-mappo', 101, 40000],
    ['v12-C', 'MM8', 'fixed-bot', 'onpolicy-mappo', 101, 40000],
    ['v12-D', '3m', 'pk-round-robin', 'arena-pk', 2026, 400],
    ['v12-D', '2s3z', 'pk-round-robin', 'arena-pk', 2026, 240],
  ];
  const groups: ManifestGroup[] = specs.map(([track, scenario, regime, method, seed, train_steps], idx) => ({
    index: idx,
    track,
    scenario,
    regime,
    seed,
    methods: [method],
    train_steps,
  }));
  return {
    trainSteps: 160000,
    seeds: [101, 2026],
    methods: ['dyim-312', 'dyim-resume', 'dyim-curr', 'pymarl-qmix', 'onpolicy-mappo', 'arena-pk'],
    groups,
  };
}

function buildCanonicalV13Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const seed of V11_SEEDS) {
    for (const sc of ALL13_SCENARIOS) {
      for (const regime of ['pool-all9', 'fixed-bot'] as const) {
        for (const method of ['dyim-chrl', 'pymarl-qmix', 'onpolicy-mappo'] as const) {
          groups.push({ index: idx++, track: 'v13-Main-SC2BA', scenario: sc, regime, seed, methods: [method], train_steps: 160000 });
        }
      }
    }
    for (const sc of V13_LEGACY_MM_SCENARIOS) {
      for (const method of ['dyim-chrl', 'pymarl-qmix', 'onpolicy-mappo'] as const) {
        groups.push({ index: idx++, track: 'v13-Main-MM', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: 120000 });
      }
    }
    for (const sc of ALL13_SCENARIOS) {
      groups.push({ index: idx++, track: 'v13-Ablation', scenario: sc, regime: 'pool-all9', seed, methods: ['dyim-curr'], train_steps: 160000 });
    }
    for (const sc of V13_SYMMETRIC_PK_SCENARIOS) {
      groups.push({ index: idx++, track: 'v13-PK', scenario: sc, regime: 'pk-round-robin', seed, methods: ['arena-pk'], train_steps: 400 });
    }
    for (const sc of ALL13_SCENARIOS) {
      for (const method of ['dyim-fixed-k', 'dyim-no-guid', 'dyim-im1ch', 'dyim-cont'] as const) {
        groups.push({ index: idx++, track: 'v13-Ablation', scenario: sc, regime: 'pool-all9', seed, methods: [method], train_steps: 160000 });
      }
    }
    for (const sc of V13_LEGACY_MM_SCENARIOS) {
      for (const method of ['dyim-fixed-k', 'dyim-no-guid', 'dyim-im1ch', 'dyim-cont'] as const) {
        groups.push({ index: idx++, track: 'v13-Ablation', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: 120000 });
      }
    }
  }
  return {
    trainSteps: 160000,
    seeds: [...V11_SEEDS],
    methods: ['dyim-chrl', 'pymarl-qmix', 'onpolicy-mappo', 'dyim-curr', 'dyim-fixed-k', 'dyim-no-guid', 'dyim-im1ch', 'dyim-cont', 'arena-pk'],
    groups,
  };
}

function buildCanonicalV14Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const seed of V14_SEEDS) {
    for (const sc of V14_SC2BA_CORE5) {
      const ep = V14_EPISODE_BUDGET[sc] ?? 15000;
      for (const method of ['dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix'] as const) {
        groups.push({ index: idx++, track: 'v14-Main', scenario: sc, regime: 'pool-all9', seed, methods: [method], train_steps: ep });
      }
      for (const method of ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix'] as const) {
        groups.push({ index: idx++, track: 'v14-Main', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: ep });
      }
    }
    for (const sc of V14_SC2BA_CORE5) {
      groups.push({ index: idx++, track: 'v14-PK', scenario: sc, regime: 'pk-round-robin', seed, methods: ['arena-pk'], train_steps: 480 });
    }
    for (const sc of V14_LEGACY_CORE1) {
      const ep = V14_EPISODE_BUDGET[sc] ?? 20000;
      for (const method of ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix'] as const) {
        groups.push({ index: idx++, track: 'v14-Main', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: ep });
      }
    }
    for (const sc of V14_SC2BA_CORE5) {
      const ep = V14_EPISODE_BUDGET[sc] ?? 15000;
      for (const method of V14_ABLATION_METHODS) {
        groups.push({ index: idx++, track: 'v14-Ablation', scenario: sc, regime: 'pool-all9', seed, methods: [method], train_steps: ep });
      }
    }
    for (const sc of V14_LEGACY_CORE1) {
      const ep = V14_EPISODE_BUDGET[sc] ?? 20000;
      for (const method of V14_ABLATION_METHODS) {
        groups.push({ index: idx++, track: 'v14-Ablation', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: ep });
      }
    }
    for (const sc of V14_SC2BA_SENS4) {
      const ep = V14_EPISODE_BUDGET[sc] ?? 15000;
      for (const method of V14_SENSITIVITY_METHODS) {
        groups.push({ index: idx++, track: 'v14-Sensitivity', scenario: sc, regime: 'pool-all9', seed, methods: [method], train_steps: ep });
      }
    }
  }
  return {
    trainSteps: 20000,
    seeds: [...V14_SEEDS],
    methods: [
      'dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix', 'arena-pk',
      ...V14_ABLATION_METHODS, ...V14_SENSITIVITY_METHODS,
    ],
    groups,
  };
}

const V16_PYMARL_METHODS = ['pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;
const V14_EXT_LEGACY5 = ['MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8'] as const;
const V14_EXT_SC2BA8 = ['5z_vs_3s', '3z_vs_3s', '8m', '5m_vs_6m', '10m_vs_11m', '3s5z_vs_3s6z', '25m', 'MMM2'] as const;
const V14_ALL_EP_BUDGETS: Record<string, number> = {
  'MM4': 4000, 'MM4dist': 4000, 'MM4distm': 4000, 'MM4m': 8000, 'MM8': 10000, 'MM8m': 20000,
  '3m': 12000, '8m': 12000, '25m': 15000, '2s3z': 15000, '3s5z': 20000, '1c3s5z': 20000, 'MMM': 15000,
  '5m_vs_6m': 12000, '10m_vs_11m': 15000, 'MMM2': 15000, '3s5z_vs_3s6z': 20000, '3z_vs_3s': 10000, '5z_vs_3s': 8000,
};

function buildCanonicalV16Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  const totalEp = (sc: string) => {
    const base = V14_ALL_EP_BUDGETS[sc] ?? 15000;
    return base + (base <= 4000 ? 2000 : 4000);
  };
  for (const seed of V14_SEEDS) {
    for (const sc of V14_SC2BA_CORE5) {
      for (const regime of ['pool-all9', 'fixed-bot'] as const) {
        for (const method of V16_PYMARL_METHODS) {
          groups.push({ index: idx++, track: 'v16-Core', scenario: sc, regime, seed, methods: [method], train_steps: totalEp(sc) });
        }
      }
    }
    for (const sc of V14_LEGACY_CORE1) {
      for (const method of V16_PYMARL_METHODS) {
        groups.push({ index: idx++, track: 'v16-Core', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: totalEp(sc) });
      }
    }
    for (const sc of V14_EXT_LEGACY5) {
      for (const method of V16_PYMARL_METHODS) {
        groups.push({ index: idx++, track: 'v16-Ext-Legacy5', scenario: sc, regime: 'fixed-bot', seed, methods: [method], train_steps: totalEp(sc) });
      }
    }
    for (const sc of V14_EXT_SC2BA8) {
      for (const regime of ['pool-all9', 'fixed-bot'] as const) {
        for (const method of V16_PYMARL_METHODS) {
          groups.push({ index: idx++, track: 'v16-Ext-SC2BA8', scenario: sc, regime, seed, methods: [method], train_steps: totalEp(sc) });
        }
      }
    }
  }
  return {
    trainSteps: 24000,
    seeds: [...V14_SEEDS],
    methods: [...V16_PYMARL_METHODS],
    groups,
  };
}

const V17_P0_ZERO_ANNEAL_SCENARIOS = ['3m', '8m', '25m', 'MMM', '3s5z', '1c3s5z'] as const;
const V17_P0_EGATE_SMAC_SCENARIOS = ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
const V17_P0_UNDERBUDGET_EPISODES: Record<string, number> = {
  '5m_vs_6m': 24000,
  '10m_vs_11m': 28000,
  MMM2: 30000,
};
const V17_CUSTOM_SCENARIOS = [
  '8m_rand', '8m_randm', 'MMM_rand', 'MMM_randm', '3s5z_rand', '3s5z_randm', '1c3s5z_rand', '1c3s5z_randm',
  '8m_tight', '8m_tightm', '8m_surr', '8m_surrm',
  'MMM_tight', 'MMM_tightm', 'MMM_surr', 'MMM_surrm',
  '3s5z_tight', '3s5z_tightm', '3s5z_surr', '3s5z_surrm',
  '1c3s5z_tight', '1c3s5z_tightm', '1c3s5z_surr', '1c3s5z_surrm',
] as const;
const V17_P1_METHODS = ['dyim-v3-egate', 'onpolicy-mappo', 'pymarl-qmix'] as const;
const V17_P2_METHODS = ['pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;

function buildCanonicalV17Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  const v14Ep: Record<string, number> = { '3m': 12000, '8m': 12000, '2s3z': 15000, '25m': 15000, MMM: 15000, '3s5z': 20000, '1c3s5z': 20000 };
  const totalEp = (sc: string) => (sc.startsWith('8m_') ? 12000 : 15000);
  // Priority 0 (51 arms): Small-scale pilots & brand-new experiments run FIRST
  for (const seed of V14_SEEDS) {
    for (const sc of V17_P0_ZERO_ANNEAL_SCENARIOS) {
      groups.push({ index: idx++, track: 'v17-P0-ZeroAnneal', scenario: sc, regime: 'pool-all9', seed, methods: ['dyim-v3-zero'], train_steps: (v14Ep[sc] ?? 15000) + 4000 + 3000 });
    }
  }
  for (const seed of V14_SEEDS) {
    for (const sc of V17_P0_EGATE_SMAC_SCENARIOS) {
      groups.push({ index: idx++, track: 'v17-P0-EgateSMAC', scenario: sc, regime: 'pool-all9', seed, methods: ['dyim-v3-egate'], train_steps: (v14Ep[sc] ?? 15000) + 4000 });
    }
  }
  for (const seed of V14_SEEDS) {
    for (const [sc, ep] of Object.entries(V17_P0_UNDERBUDGET_EPISODES)) {
      for (const method of ['dyim-v3-egate', 'onpolicy-mappo'] as const) {
        groups.push({ index: idx++, track: 'v17-P0-UnderBudget', scenario: sc, regime: 'pool-all9', seed, methods: [method], train_steps: ep });
      }
    }
  }
  // Priority 1 (432 arms): DyIM-egate, R-MAPPO, QMIX x 3 seeds on 24 custom mirrored/random formations
  for (const [regime, track] of [['fixed-bot', 'v17-P1-Bot'], ['pool-all9', 'v17-P1-Pool']] as const) {
    for (const seed of V14_SEEDS) {
      for (const sc of V17_CUSTOM_SCENARIOS) {
        for (const method of V17_P1_METHODS) {
          groups.push({ index: idx++, track, scenario: sc, regime, seed, methods: [method], train_steps: totalEp(sc) });
        }
      }
    }
  }
  // Priority 2 (576 arms): VDN, IQL, QTRAN, COMA x 3 seeds (unlocks when P0+P1 remaining <= 5%)
  for (const [regime, track] of [['fixed-bot', 'v17-P2-Bot'], ['pool-all9', 'v17-P2-Pool']] as const) {
    for (const seed of V14_SEEDS) {
      for (const sc of V17_CUSTOM_SCENARIOS) {
        for (const method of V17_P2_METHODS) {
          groups.push({ index: idx++, track, scenario: sc, regime, seed, methods: [method], train_steps: totalEp(sc) });
        }
      }
    }
  }
  return {
    trainSteps: 15000,
    seeds: [...V14_SEEDS],
    methods: ['dyim-v3-zero', ...V17_P1_METHODS, ...V17_P2_METHODS],
    groups,
  };
}

const V21_SYM7_SCENARIOS = ['3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM'] as const;
const V21_MM6_SCENARIOS = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] as const;

function buildCanonicalV21Groups(): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  // Priority 0 (21 arenas, SMAC Sym-7): 5x5 locked direct replacement for Fig. 15 (320 matches/arena)
  for (const seed of V14_SEEDS) {
    for (const sc of V21_SYM7_SCENARIOS) {
      groups.push({ index: idx++, track: 'v21-P0-Core5', scenario: sc, regime: 'pk-core5', seed, methods: ['arena-pk-core5'], train_steps: 320 });
    }
  }
  // Priority 1 (21 arenas, SMAC Sym-7): 14x14 full dual-pipeline round-robin across all 7 Table V/VI baselines (1,456 matches/arena)
  for (const seed of V14_SEEDS) {
    for (const sc of V21_SYM7_SCENARIOS) {
      groups.push({ index: idx++, track: 'v21-P1-Full14', scenario: sc, regime: 'pk-full14', seed, methods: ['arena-pk-full14'], train_steps: 1456 });
    }
  }
  // Priority 2 (18 arenas, MM-6 separate tight-contact suite): 7x7 canonical MM-6 baselines (420 matches/arena)
  for (const seed of V14_SEEDS) {
    for (const sc of V21_MM6_SCENARIOS) {
      groups.push({ index: idx++, track: 'v21-P2-MM6-Full7', scenario: sc, regime: 'pk-mm6-full7', seed, methods: ['arena-pk-mm6-full7'], train_steps: 420 });
    }
  }
  return {
    trainSteps: 1456,
    seeds: [...V14_SEEDS],
    methods: ['arena-pk-core5', 'arena-pk-full14', 'arena-pk-mm6-full7'],
    groups,
  };
}

function buildCanonicalV28Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const sym6 = ['3m', '8m', '2s3z', '3s5z', '1c3s5z', 'MMM'];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const sc of sym6) {
    for (const seed of V14_SEEDS) {
      groups.push({ index: idx++, track: 'v28-P0-Core5', scenario: sc, regime: 'pk-core5', seed, methods: ['arena-pk-core5'], train_steps: 320 });
    }
  }
  for (const sc of sym6) {
    for (const seed of V14_SEEDS) {
      groups.push({ index: idx++, track: 'v28-P1-Full14', scenario: sc, regime: 'pk-full14', seed, methods: ['arena-pk-full14'], train_steps: 1456 });
    }
  }
  return { trainSteps: 1456, seeds: [...V14_SEEDS], methods: ['arena-pk-core5', 'arena-pk-full14'], groups };
}

function buildCanonicalV27Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const methods = ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix', 'pymarl-vdn', 'pymarl-qtran', 'pymarl-coma', 'pymarl-iql'];
  const scSpec: [string, number][] = [
    ['5m_vs_6m', 40000],
    ['10m_vs_11m', 49000],
    ['MMM2', 49000],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const m of methods) {
    for (const [sc, ep] of scSpec) {
      for (const seed of V14_SEEDS) {
        groups.push({ index: idx++, track: 'v27-AnnealTail-4k', scenario: sc, regime: 'pool-all9', seed, methods: [m], train_steps: ep });
      }
    }
  }
  return { trainSteps: 49000, seeds: [...V14_SEEDS], methods, groups };
}

function buildCanonicalV26Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const extraSeeds = [404, 505, 606];
  const scaleSeeds = [707, 808, 909];
  const base1xMethods = ['pymarl-iql', 'pymarl-vdn', 'pymarl-qmix', 'pymarl-coma', 'pymarl-qtran', 'onpolicy-mappo'];
  const scaleMethods = ['pymarl-iql-scale', 'pymarl-vdn-scale', 'pymarl-qmix-scale', 'pymarl-coma-scale', 'pymarl-qtran-scale', 'onpolicy-mappo-scale'];
  const extraSpec: [string, string, number][] = [
    ['3m', 'fixed-bot', 16000],
    ['8m', 'fixed-bot', 16000],
    ['2s3z', 'pool-all9', 19000],
    ['MMM', 'pool-all9', 19000],
    ['3s5z', 'pool-all9', 24000],
    ['1c3s5z', 'pool-all9', 24000],
  ];
  const scaleSpec: [string, string, number][] = [
    ['MMM', 'pool-all9', 34000],
    ['5m_vs_6m', 'fixed-bot', 40000],
    ['10m_vs_11m', 'fixed-bot', 49000],
    ['25m', 'fixed-bot', 49000],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const [sc, reg, ep] of extraSpec) {
    for (const m of base1xMethods) {
      for (const seed of extraSeeds) {
        groups.push({ index: idx++, track: 'v26-ExtraSeeds-1x', scenario: sc, regime: reg, seed, methods: [m], train_steps: ep });
      }
    }
  }
  for (const [sc, reg, ep] of scaleSpec) {
    for (const m of scaleMethods) {
      for (const seed of scaleSeeds) {
        groups.push({ index: idx++, track: 'v26-ScaleParity-Scratch', scenario: sc, regime: reg, seed, methods: [m], train_steps: ep });
      }
    }
  }
  return { trainSteps: 34000, seeds: [404, 505, 606, 707, 808, 909], methods: [...base1xMethods, ...scaleMethods], groups };
}

function buildCanonicalV25Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const scratchSeeds = [707, 808, 909];
  const resumeSeeds = [404, 505, 606];
  const methods = ['dyim-v3', 'dyim-v3-scale-resume', 'dyim-v3-scale-scratch'];
  const moreSeedsSpec: [string, string, number][] = [
    ['8m', 'pool-all9', 16000],
    ['MMM', 'pool-all9', 19000],
    ['3s5z', 'pool-all9', 24000],
    ['1c3s5z', 'pool-all9', 24000],
    ['3m', 'fixed-bot', 16000],
    ['2s3z', 'fixed-bot', 19000],
    ['5m_vs_6m', 'fixed-bot', 16000],
    ['10m_vs_11m', 'fixed-bot', 19000],
    ['3s5z', 'fixed-bot', 24000],
    ['1c3s5z', 'fixed-bot', 24000],
    ['25m', 'fixed-bot', 19000],
    ['MMM2', 'fixed-bot', 19000],
  ];
  const scaleSpec: [string, string, number][] = [
    ['5m_vs_6m', 'fixed-bot', 40000],
    ['10m_vs_11m', 'fixed-bot', 49000],
    ['25m', 'fixed-bot', 49000],
    ['3s5z', 'fixed-bot', 64000],
    ['1c3s5z', 'fixed-bot', 64000],
    ['MMM', 'pool-all9', 34000],
    ['1c3s5z', 'pool-all9', 44000],
    ['5m_vs_6m', 'pool-all9', 64000],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const [sc, reg, ep] of moreSeedsSpec) {
    for (const seed of scratchSeeds) {
      groups.push({ index: idx++, track: 'v25-MoreSeeds-Scratch', scenario: sc, regime: reg, seed, methods: ['dyim-v3'], train_steps: ep });
    }
  }
  for (const [sc, reg, ep] of scaleSpec) {
    for (const seed of resumeSeeds) {
      groups.push({ index: idx++, track: 'v25-Scale-Resume', scenario: sc, regime: reg, seed, methods: ['dyim-v3-scale-resume'], train_steps: ep });
    }
  }
  for (const [sc, reg, ep] of scaleSpec) {
    for (const seed of scratchSeeds) {
      groups.push({ index: idx++, track: 'v25-Scale-Scratch', scenario: sc, regime: reg, seed, methods: ['dyim-v3-scale-scratch'], train_steps: ep });
    }
  }
  return { trainSteps: 40000, seeds: [404, 505, 606, 707, 808, 909], methods, groups };
}

function buildCanonicalV24Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const seeds = [404, 505, 606];
  const methods = ['dyim-v3'];
  const scSpec: [string, string, number, string][] = [
    ['5z_vs_3s', 'pool-all9', 12000, 'v24-SC2BA-Pool'],
    ['5z_vs_3s', 'fixed-bot', 12000, 'v24-SC2BA-Bot'],
    ['3z_vs_3s', 'pool-all9', 14000, 'v24-SC2BA-Pool'],
    ['3z_vs_3s', 'fixed-bot', 14000, 'v24-SC2BA-Bot'],
    ['3m', 'pool-all9', 16000, 'v24-SC2BA-Pool'],
    ['3m', 'fixed-bot', 16000, 'v24-SC2BA-Bot'],
    ['8m', 'pool-all9', 16000, 'v24-SC2BA-Pool'],
    ['8m', 'fixed-bot', 16000, 'v24-SC2BA-Bot'],
    ['2s3z', 'pool-all9', 19000, 'v24-SC2BA-Pool'],
    ['2s3z', 'fixed-bot', 19000, 'v24-SC2BA-Bot'],
    ['MMM', 'pool-all9', 19000, 'v24-SC2BA-Pool'],
    ['MMM', 'fixed-bot', 19000, 'v24-SC2BA-Bot'],
    ['3s5z', 'pool-all9', 24000, 'v24-SC2BA-Pool'],
    ['3s5z', 'fixed-bot', 24000, 'v24-SC2BA-Bot'],
    ['1c3s5z', 'pool-all9', 24000, 'v24-SC2BA-Pool'],
    ['1c3s5z', 'fixed-bot', 24000, 'v24-SC2BA-Bot'],
    ['5m_vs_6m', 'pool-all9', 40000, 'v24-UnderBudget-3x'],
    ['5m_vs_6m', 'fixed-bot', 16000, 'v24-SC2BA-Bot'],
    ['10m_vs_11m', 'pool-all9', 49000, 'v24-UnderBudget-3x'],
    ['10m_vs_11m', 'fixed-bot', 19000, 'v24-SC2BA-Bot'],
    ['25m', 'pool-all9', 49000, 'v24-UnderBudget-3x'],
    ['25m', 'fixed-bot', 19000, 'v24-SC2BA-Bot'],
    ['MMM2', 'pool-all9', 49000, 'v24-UnderBudget-3x'],
    ['MMM2', 'fixed-bot', 19000, 'v24-SC2BA-Bot'],
    ['3s5z_vs_3s6z', 'pool-all9', 24000, 'v24-SC2BA-Pool'],
    ['3s5z_vs_3s6z', 'fixed-bot', 64000, 'v24-UnderBudget-3x'],
    ['MM4', 'fixed-bot', 6000, 'v24-MM6'],
    ['MM4dist', 'fixed-bot', 6000, 'v24-MM6'],
    ['MM4distm', 'fixed-bot', 6000, 'v24-MM6'],
    ['MM4m', 'fixed-bot', 12000, 'v24-MM6'],
    ['MM8', 'fixed-bot', 14000, 'v24-MM6'],
    ['MM8m', 'fixed-bot', 24000, 'v24-MM6'],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const seed of seeds) {
    for (const [sc, reg, ep, track] of scSpec) {
      groups.push({ index: idx++, track, scenario: sc, regime: reg, seed, methods: ['dyim-v3'], train_steps: ep });
    }
  }
  return { trainSteps: 19000, seeds, methods, groups };
}

function buildCanonicalV23Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const methods = ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix', 'pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'];
  const scSpec: [string, string, number, string][] = [
    ['5m_vs_6m', 'pool-all9', 36000, 'v23-PoolAll9-Hard'],
    ['10m_vs_11m', 'pool-all9', 45000, 'v23-PoolAll9-Hard'],
    ['MMM2', 'pool-all9', 45000, 'v23-PoolAll9-Hard'],
    ['25m', 'pool-all9', 45000, 'v23-PoolAll9-Swarm'],
    ['3s5z_vs_3s6z', 'fixed-bot', 60000, 'v23-FixedBot-Zero'],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const seed of V14_SEEDS) {
    for (const [sc, reg, ep, track] of scSpec) {
      for (const m of methods) {
        groups.push({ index: idx++, track, scenario: sc, regime: reg, seed, methods: [m], train_steps: ep });
      }
    }
  }
  return { trainSteps: 45000, seeds: [...V14_SEEDS], methods, groups };
}

function buildCanonicalV18To20Groups(batchId: 'v18_codebook_ops_ablation' | 'v19_fixed_capacity' | 'v20_gentle_anneal' | 'v22_codebook_cap_and_gate'): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const groups: ManifestGroup[] = [];
  let idx = 0;
  if (batchId === 'v22_codebook_cap_and_gate') {
    const capMaps: [string, number][] = [['1c3s5z', 20000], ['3s5z', 20000], ['3s5z_vs_3s6z', 20000], ['MMM2', 15000]];
    for (const [sc, ep] of capMaps) {
      for (const m of ['dyim-v3-kmax64', 'dyim-v3-kmax96']) {
        for (const seed of V14_SEEDS) {
          const steps = sc === '3s5z_vs_3s6z' && seed === 303 ? 25000 : ep;
          groups.push({ index: idx++, track: 'v22-CapRelax', scenario: sc, regime: 'pool-all9', seed, methods: [m], train_steps: steps });
        }
      }
    }
    const gateMaps: [string, string, number][] = [
      ['MM8m', 'fixed-bot', 20000],
      ['MMM', 'pool-all9', 15000],
      ['1c3s5z', 'pool-all9', 20000],
      ['3s5z_vs_3s6z', 'pool-all9', 20000],
    ];
    for (const [sc, reg, ep] of gateMaps) {
      for (const seed of V14_SEEDS) {
        const steps = sc === '3s5z_vs_3s6z' && seed === 303 ? 25000 : ep;
        groups.push({ index: idx++, track: 'v22-NoWarmupGate', scenario: sc, regime: reg, seed, methods: ['ab-no-warmup-gate'], train_steps: steps });
      }
    }
    return { trainSteps: 20000, seeds: [...V14_SEEDS], methods: ['dyim-v3-kmax64', 'dyim-v3-kmax96', 'ab-no-warmup-gate'], groups };
  }
  if (batchId === 'v20_gentle_anneal') {
    const scEp: [string, number][] = [['3m', 16000], ['2s3z', 19000], ['3s5z', 24000], ['1c3s5z', 24000], ['MMM', 19000]];
    for (const [sc, ep] of scEp) {
      for (const seed of V14_SEEDS) {
        groups.push({ index: idx++, track: 'v20-GentleAnneal', scenario: sc, regime: 'pool-all9', seed, methods: ['dyim-v3-t040'], train_steps: ep });
      }
    }
    return { trainSteps: 19000, seeds: [...V14_SEEDS], methods: ['dyim-v3-t040'], groups };
  }
  if (batchId === 'v19_fixed_capacity') {
    const scEp: [string, number][] = [['MMM', 15000], ['1c3s5z', 20000]];
    const methods = ['ab-fixed-k16', 'ab-fixed-k32', 'ab-fixed-k48'];
    for (const [sc, ep] of scEp) {
      for (const m of methods) {
        for (const seed of V14_SEEDS) {
          groups.push({ index: idx++, track: 'v19-FixedK', scenario: sc, regime: 'pool-all9', seed, methods: [m], train_steps: ep });
        }
      }
    }
    return { trainSteps: 20000, seeds: [...V14_SEEDS], methods, groups };
  }
  // v18_codebook_ops_ablation (30 arms)
  const scMethods: [string, number, string[]][] = [
    ['MMM', 15000, ['ab-no-split', 'ab-no-merge', 'ab-no-prune']],
    ['1c3s5z', 20000, ['ab-no-split', 'ab-no-merge', 'ab-no-prune']],
    ['3s5z_vs_3s6z', 20000, ['ab-no-split', 'ab-no-merge', 'ab-no-prune', 'ab-fixed-k']],
  ];
  for (const [sc, ep, ms] of scMethods) {
    for (const m of ms) {
      for (const seed of V14_SEEDS) {
        groups.push({ index: idx++, track: 'v18-CodebookOps', scenario: sc, regime: 'pool-all9', seed, methods: [m], train_steps: ep });
      }
    }
  }
  return { trainSteps: 20000, seeds: [...V14_SEEDS], methods: ['ab-no-split', 'ab-no-merge', 'ab-no-prune', 'ab-fixed-k'], groups };
}

function buildCanonicalV29Groups(): {
  trainSteps: number;
  seeds: number[];
  methods: string[];
  groups: ManifestGroup[];
} {
  const methods = ['ab-no-engage'];
  const scSpec: [string, number, string][] = [
    ['5z_vs_3s', 8000, 'v29-Asym6-noE'],
    ['3z_vs_3s', 10000, 'v29-Asym6-noE'],
    ['5m_vs_6m', 12000, 'v29-Asym6-noE'],
    ['10m_vs_11m', 15000, 'v29-Asym6-noE'],
    ['MMM2', 15000, 'v29-Asym6-noE'],
    ['3s5z_vs_3s6z', 20000, 'v29-Asym6-noE'],
    ['8m', 12000, 'v29-Sym7-noE'],
    ['25m', 15000, 'v29-Sym7-noE'],
  ];
  const groups: ManifestGroup[] = [];
  let idx = 0;
  for (const [sc, ep, track] of scSpec) {
    for (const seed of V14_SEEDS) {
      groups.push({ index: idx++, track, scenario: sc, regime: 'pool-all9', seed, methods, train_steps: ep });
    }
  }
  return { trainSteps: 20000, seeds: [...V14_SEEDS], methods, groups };
}

function buildCanonicalGroups(batchId: DistributedBatchId): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
  if (batchId === 'v29_ab_no_engage_full19') {
    return buildCanonicalV29Groups();
  }
  if (batchId === 'v28_scheme2_pk') {
    return buildCanonicalV28Groups();
  }
  if (batchId === 'v27_v23r_anneal_tail') {
    return buildCanonicalV27Groups();
  }
  if (batchId === 'v26_baselines_fair_parity') {
    return buildCanonicalV26Groups();
  }
  if (batchId === 'v25_dyim_targeted_scale') {
    return buildCanonicalV25Groups();
  }
  if (batchId === 'v24_dyim_extra3seeds') {
    return buildCanonicalV24Groups();
  }
  if (batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x') {
    return buildCanonicalV23Groups();
  }
  if (batchId === 'v21_locked_pk') {
    return buildCanonicalV21Groups();
  }
  if (batchId === 'v22_codebook_cap_and_gate' || batchId === 'v20_gentle_anneal' || batchId === 'v19_fixed_capacity' || batchId === 'v18_codebook_ops_ablation') {
    return buildCanonicalV18To20Groups(batchId);
  }
  if (batchId === 'v17_custom_formations') {
    return buildCanonicalV17Groups();
  }
  if (batchId === 'v16_pymarl_baselines') {
    return buildCanonicalV16Groups();
  }
  if (batchId === 'v15_anneal_eval') {
    const base = buildCanonicalV14Groups();
    const groups = base.groups
      .filter((g) => !g.methods.includes('arena-pk'))
      .map((g, idx) => ({
        ...g,
        index: idx,
        track: g.track.startsWith('v14-') ? `v15-${g.track.slice(4)}` : g.track,
        train_steps: g.train_steps + (g.train_steps <= 4000 ? 2000 : 4000),
      }));
    return {
      trainSteps: base.trainSteps + 4000,
      seeds: base.seeds,
      methods: base.methods.filter((m) => m !== 'arena-pk'),
      groups,
    };
  }
  if (batchId === 'v14_dyim_v3') return buildCanonicalV14Groups();
  if (batchId === 'v13_dyim_scale') return buildCanonicalV13Groups();
  if (batchId === 'v12_dyim_v2') return buildCanonicalV12Groups();
  const isV10 = batchId === 'v10_all13';
  const seeds = isV10 ? [...V10_SEEDS] : [...V11_SEEDS];
  const trainSteps = isV10 ? 8000 : 40000;
  const methods = [...FOUR_METHODS];
  const groups: ManifestGroup[] = [];
  let idx = 0;

  for (const sc of ALL13_SCENARIOS) {
    for (const seed of seeds) {
      groups.push({
        index: idx++,
        track: isV10 ? 'v10-A1' : 'v11-A1',
        scenario: sc,
        regime: 'pool-all9',
        seed,
        methods,
        train_steps: trainSteps,
      });
    }
  }
  for (const sc of CORE4_SCENARIOS) {
    for (const regime of B1_NET_REGIMES) {
      for (const seed of seeds) {
        groups.push({
          index: idx++,
          track: isV10 ? 'v10-B1' : 'v11-B1',
          scenario: sc,
          regime,
          seed,
          methods,
          train_steps: trainSteps,
        });
      }
    }
  }
  return { trainSteps, seeds, methods, groups };
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readLatestEpisodeFromLogs(armDir: string): { episodes: number; mtimeMs: number } | null {
  let bestEp = -1;
  let bestMtime = 0;
  for (const fn of ['codebook_evolution.jsonl', 'train_log.jsonl']) {
    const p = join(armDir, fn);
    if (!existsSync(p)) continue;
    try {
      const st = statSync(p);
      if (st.size <= 0) continue;
      const raw = readFileSync(p, 'utf8');
      const tail = raw.length > 4096 ? raw.slice(-4096) : raw;
      const lines = tail.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      if (!lines.length) continue;
      const last = JSON.parse(lines[lines.length - 1]) as { episodes?: unknown; total_episodes?: unknown };
      const ep = typeof last.episodes === 'number'
        ? last.episodes
        : (typeof last.total_episodes === 'number' ? last.total_episodes : -1);
      if (ep > bestEp) {
        bestEp = Math.round(ep);
        bestMtime = st.mtimeMs;
      }
    } catch {
      // ignore partial line write
    }
  }
  return bestEp >= 0 ? { episodes: bestEp, mtimeMs: bestMtime } : null;
}

function parseIsoMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function safeMtimeMs(filePath: string): number | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function fmtSecCompact(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}m${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

const ALL_DISTRIBUTED_BATCHES: readonly { id: DistributedBatchId; shortLabel: string }[] = [
  { id: 'v29_ab_no_engage_full19', shortLabel: 'v29 no-E全19补齐' },
  { id: 'v28_scheme2_pk', shortLabel: 'v28 方案2对称PK' },
  { id: 'v27_v23r_anneal_tail', shortLabel: 'v27 3×退火补齐' },
  { id: 'v26_baselines_fair_parity', shortLabel: 'v26 基准公平对齐' },
  { id: 'v25_dyim_targeted_scale', shortLabel: 'v25 DyIM定向扩训' },
  { id: 'v24_dyim_extra3seeds', shortLabel: 'v24 DyIM扩3种' },
  { id: 'v23_underbudget_resume_3x', shortLabel: 'v23 欠训续训3×' },
  { id: 'v23_underbudget_scratch_3x', shortLabel: 'v23 欠训重训3×' },
  { id: 'v22_codebook_cap_and_gate', shortLabel: 'v22 上限与门控' },
  { id: 'v21_locked_pk', shortLabel: 'v21 双主线PK' },
  { id: 'v20_gentle_anneal', shortLabel: 'v20 温和退火' },
  { id: 'v19_fixed_capacity', shortLabel: 'v19 固定容量' },
  { id: 'v18_codebook_ops_ablation', shortLabel: 'v18 单算子消融' },
  { id: 'v17_custom_formations', shortLabel: 'v17 镜像自定义' },
  { id: 'v16_pymarl_baselines', shortLabel: 'v16 PyMARL基准' },
  { id: 'v15_anneal_eval', shortLabel: 'v15 退火+冻结' },
  { id: 'v14_dyim_v3', shortLabel: 'v14 DyIM-v3' },
  { id: 'v13_dyim_scale', shortLabel: 'v13 大规模' },
  { id: 'v12_dyim_v2', shortLabel: 'v12 对照PK' },
  { id: 'v11_40k_10seed', shortLabel: 'v11 40k扩展' },
  { id: 'v10_all13', shortLabel: 'v10 初版验证' },
];

const versionSummaryCache = new Map<DistributedBatchId, { expiresAt: number; summary: DistributedVersionSummary }>();

function invalidateVersionSummaryCache(batchId?: DistributedBatchId): void {
  if (batchId) versionSummaryCache.delete(batchId);
  else versionSummaryCache.clear();
}

function readSingleDistributedBoard(batchId: DistributedBatchId): Omit<DistributedBoardPayload, 'all_versions'> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const isV29 = batchId === 'v29_ab_no_engage_full19';
  const isV28 = batchId === 'v28_scheme2_pk';
  const isV27 = batchId === 'v27_v23r_anneal_tail';
  const isV26 = batchId === 'v26_baselines_fair_parity';
  const isV25 = batchId === 'v25_dyim_targeted_scale';
  const isV24 = batchId === 'v24_dyim_extra3seeds';
  const isV23Resume = batchId === 'v23_underbudget_resume_3x';
  const isV23Scratch = batchId === 'v23_underbudget_scratch_3x';
  const isV23 = isV23Resume || isV23Scratch;
  const isV22 = batchId === 'v22_codebook_cap_and_gate';
  const isV21 = batchId === 'v21_locked_pk';
  const isV20 = batchId === 'v20_gentle_anneal';
  const isV19 = batchId === 'v19_fixed_capacity';
  const isV18 = batchId === 'v18_codebook_ops_ablation';
  const isMechBatch = isV29 || isV28 || isV27 || isV26 || isV25 || isV24 || isV23 || isV22 || isV20 || isV19 || isV18;
  const isV17 = batchId === 'v17_custom_formations';
  const isV16 = batchId === 'v16_pymarl_baselines';
  const isV15 = batchId === 'v15_anneal_eval';
  const isV14 = batchId === 'v14_dyim_v3';
  const isEpBatch = (isMechBatch && !isV28) || isV17 || isV16 || isV15 || isV14;
  const isV13 = batchId === 'v13_dyim_scale';
  const isV12 = batchId === 'v12_dyim_v2';
  const isHrlV2 = isV21 || isMechBatch || isV17 || isV16 || isV15 || isV14 || isV13 || isV12;
  const runsDir = isHrlV2 ? join(sc2baRoot, 'hrl_v2', 'runs', batchId) : join(sc2baRoot, 'bch', 'runs', batchId);
  const manifestPath = join(
    runsDir,
    isV21
      ? 'v21_queue_manifest.json'
      : isMechBatch
        ? 'manifest.json'
        : isV17 ? 'v17_queue_manifest.json' : isV16 ? 'v16_queue_manifest.json' : isV15 ? 'v15_queue_manifest.json' : isV14 ? 'v14_queue_manifest.json' : isV13 ? 'v13_queue_manifest.json' : isV12 ? 'v12_queue_manifest.json' : 'v11_queue_manifest.json',
  );
  const manifestRaw = readJsonSafe<{
    created_at?: string;
    train_steps?: number;
    seeds?: number[];
    methods?: string[];
    groups?: ManifestGroup[];
    arms?: {
      key: string;
      track?: string;
      scenario?: string;
      regime?: string;
      method?: string;
      seed?: number;
      train_episodes?: number;
      target_matches?: number;
      config?: { scenario?: string; regime?: string; seed?: number; train_episodes?: number; train_steps?: number };
    }[];
  }>(manifestPath);
  const canonical = buildCanonicalGroups(batchId);
  const mechGroupsFromManifest: ManifestGroup[] = isMechBatch && Array.isArray(manifestRaw?.arms) && manifestRaw.arms.length > 0
    ? manifestRaw.arms.map((a, idx) => {
        const parts = String(a.key ?? '').split('/');
        const sc = a.scenario ?? a.config?.scenario ?? parts[0] ?? 'unknown';
        const reg = a.regime ?? a.config?.regime ?? parts[1] ?? 'pool-all9';
        const met = a.method ?? parts[2] ?? 'dyim-v3';
        const sd = Number(a.seed ?? a.config?.seed ?? (parts[3]?.replace(/^seed_/, '') || 101));
        const ep = Number(a.target_matches ?? a.train_episodes ?? a.config?.train_episodes ?? a.config?.train_steps ?? canonical.trainSteps);
        const trk = isV28
          ? String(a.track || (reg === 'pk-full14' || met === 'arena-pk-full14' ? 'v28-P1-Full14' : 'v28-P0-Core5'))
          : isV27
          ? String(a.track || 'v27-AnnealTail-4k')
          : isV26
          ? String(a.track || (met.endsWith('-scale') ? 'v26-ScaleParity-Scratch' : 'v26-ExtraSeeds-1x'))
          : isV25
          ? String(a.track || (met === 'dyim-v3-scale-resume' ? 'v25-Scale-Resume' : met === 'dyim-v3-scale-scratch' ? 'v25-Scale-Scratch' : 'v25-MoreSeeds-Scratch'))
          : isV24
          ? String(a.track || (['MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8', 'MM8m'].includes(sc) ? 'v24-MM6' : (reg === 'pool-all9' ? 'v24-SC2BA-Pool' : 'v24-SC2BA-Bot')))
          : isV23
          ? String(a.track || (sc === '25m' ? 'v23-PoolAll9-Swarm' : sc === '3s5z_vs_3s6z' ? 'v23-FixedBot-Zero' : 'v23-PoolAll9-Hard'))
          : isV22
          ? (a.track === 'B_warmup_gate_ablation' || met === 'ab-no-warmup-gate' ? 'v22-NoWarmupGate' : 'v22-CapRelax')
          : isV20 ? 'v20-GentleAnneal' : isV19 ? 'v19-FixedK' : 'v18-CodebookOps';
        return { index: idx, track: trk, scenario: sc, regime: reg, seed: sd, methods: [met], train_steps: ep };
      })
    : [];
  const groups = Array.isArray(manifestRaw?.groups) && manifestRaw.groups.length > 0
    ? [...manifestRaw.groups]
    : mechGroupsFromManifest.length > 0
      ? mechGroupsFromManifest
      : [...canonical.groups];
  // When v14_ext_queue_manifest.json is present on disk (CPU extension queue), merge its non-duplicate groups
  if (isV14) {
    const extManifestRaw = readJsonSafe<{ groups?: ManifestGroup[] }>(join(runsDir, 'v14_ext_queue_manifest.json'));
    if (Array.isArray(extManifestRaw?.groups) && extManifestRaw.groups.length > 0) {
      const seenArms = new Set<string>();
      for (const g of groups) {
        for (const m of g.methods) seenArms.add(`${g.scenario}/${g.regime}/${m}/seed_${g.seed}`);
      }
      let nextGid = groups.length;
      for (const g of extManifestRaw.groups) {
        const freshMethods = g.methods.filter((m) => !seenArms.has(`${g.scenario}/${g.regime}/${m}/seed_${g.seed}`));
        if (!freshMethods.length) continue;
        for (const m of freshMethods) seenArms.add(`${g.scenario}/${g.regime}/${m}/seed_${g.seed}`);
        groups.push({ ...g, index: nextGid++, methods: freshMethods });
      }
    }
  }
  const trainSteps = manifestRaw?.train_steps ?? canonical.trainSteps;
  const seeds = Array.isArray(manifestRaw?.seeds) && manifestRaw.seeds.length > 0 ? manifestRaw.seeds : canonical.seeds;
  const methods = Array.isArray(manifestRaw?.methods) && manifestRaw.methods.length > 0 ? manifestRaw.methods : canonical.methods;

  const db = openDb();
  const dbRows = new Map<string, {
    state: DistributedArmState;
    host_id: string | null;
    direction: 'forward' | 'backward' | null;
    gpu: number | null;
    steps: number;
    target_steps: number;
    all9_win_rate: number | null;
    wall_seconds: number | null;
    error: string;
    updated_at: string;
  }>();
  try {
    const rows = db.prepare('SELECT * FROM distributed_arms WHERE batch_id = ?').all(batchId) as unknown as {
      arm_key: string;
      state: DistributedArmState;
      host_id: string | null;
      direction: 'forward' | 'backward' | null;
      gpu: number | null;
      steps: number;
      target_steps: number;
      all9_win_rate: number | null;
      wall_seconds: number | null;
      error: string;
      updated_at: string;
    }[];
    for (const r of rows) dbRows.set(r.arm_key, r);
  } finally {
    db.close();
  }

  const arms: DistributedArmItem[] = [];
  const counts = { total: 0, completed: 0, running: 0, blocked: 0, queued: 0 };
  const byScenario = new Map<string, DistributedScenarioSummary>();
  let fwdCompleted = 0;
  let fwdRunning = 0;
  let fwdBlocked = 0;
  let fwdFrontier = -1;
  let bwdCompleted = 0;
  let bwdRunning = 0;
  let bwdBlocked = 0;
  let bwdFrontier = groups.length;
  const touchedGroups = new Set<number>();

  // Timing accumulators
  let minStartMs: number | null = null;
  let maxActivityMs: number | null = null;
  let cumulativeArmSeconds = 0;
  let completedTrainCount = 0;
  let sumCompletedTrainWall = 0;
  let sumCompletedTrainSteps = 0;
  let completedPkCount = 0;
  let sumCompletedPkWall = 0;
  let remTrainSteps = 0;
  let remPkCount = 0;
  let sumRunningTrainSteps = 0;

  let queueIndex = 0;
  const armsRoot = join(runsDir, 'arms');
  const diskExists = existsSync(armsRoot);
  const liveProgressMap = isEpBatch
    ? (readJsonSafe<Record<string, [number, number]>>(join(runsDir, '.live_progress.json')) ?? {})
    : {};
  const winNightRunningMap = new Map<string, { episodes: number; target: number; device: string; pid: number; updated: string }>();
  if (isMechBatch) {
    const wnRaw = readJsonSafe<{
      updated?: string;
      running?: { batch?: string; key?: string; episodes?: number; target?: number; device?: string; pid?: number; updated?: string }[];
    }>(join(sc2baRoot, 'hrl_v2', 'runs', 'v18_codebook_ops_ablation', 'windows_night_status.json'));
    const wnAgeMs = wnRaw?.updated ? (Date.now() - Date.parse(wnRaw.updated)) : Number.POSITIVE_INFINITY;
    if (wnRaw?.running && wnAgeMs < 10 * 60 * 1000) {
      for (const r of wnRaw.running) {
        if (r.batch === batchId && r.key) {
          winNightRunningMap.set(r.key, {
            episodes: Number(r.episodes ?? 0),
            target: Number(r.target ?? 0),
            device: String(r.device ?? 'cpu'),
            pid: Number(r.pid ?? 0),
            updated: String(r.updated ?? wnRaw.updated ?? ''),
          });
        }
      }
    }
  }

  for (const g of groups) {
    for (const method of g.methods) {
      const armKey = `${g.scenario}/${g.regime}/${method}/seed_${g.seed}`;
      const armDir = diskExists ? join(armsRoot, g.scenario, g.regime, method, `seed_${g.seed}`) : '';
      const donePath = armDir ? join(armDir, 'done.json') : '';
      const hasDone = Boolean(donePath && existsSync(donePath));
      const dbHit = dbRows.get(armKey);

      let state: DistributedArmState = 'queued';
      let hostId: string | null = dbHit?.host_id ?? null;
      let direction: 'forward' | 'backward' | null = dbHit?.direction ?? null;
      let gpu: number | null = dbHit?.gpu ?? null;
      let steps = dbHit?.steps ?? 0;
      let targetSteps = dbHit?.target_steps ?? g.train_steps ?? trainSteps;
      let all9: number | null = dbHit?.all9_win_rate ?? null;
      let wallS: number | null = dbHit?.wall_seconds ?? null;
      let error = dbHit?.error ?? '';
      let updatedAt: string | null = dbHit?.updated_at ?? null;
      let armEndMs: number | null = null;

      if (hasDone) {
        state = 'completed';
        steps = targetSteps;
        error = '';
        const doneRaw = readJsonSafe<{
          host_id?: string;
          direction?: 'forward' | 'backward';
          gpu_index?: number | null;
          wall_seconds?: number;
          train_steps?: number;
          train_episodes?: number;
          completed_at?: string;
          all9_win_rate?: number | null;
          bot_win_rate?: number | null;
          ranking?: { policy: string; mean_win_rate: number }[];
        }>(donePath);
        const rep = readJsonSafe<{
          host_id?: string;
          direction?: 'forward' | 'backward';
          gpu_index?: number | null;
          wall_seconds?: number;
          actual_train_steps?: number;
          train_steps?: number;
          train_episodes?: number;
          test?: { all9_win_rate?: number };
          final_eval?: { all9_win_rate?: number; bot_win_rate?: number | null };
        }>(join(armDir, 'report.json'));
        const defaultHost = isV14 ? 'gpu-server' : isHrlV2 ? 'cpu-server' : 'local-win';
        const defaultDir = isV12 ? 'backward' : 'forward';
        const statusFallback = (gpu === null || !hostId)
          ? readJsonSafe<{ host_id?: string; direction?: 'forward' | 'backward'; gpu?: number | null }>(join(armDir, 'status.json'))
          : null;
        hostId = rep?.host_id ?? doneRaw?.host_id ?? statusFallback?.host_id ?? hostId ?? defaultHost;
        direction = rep?.direction ?? doneRaw?.direction ?? statusFallback?.direction ?? direction ?? defaultDir;
        if (rep?.gpu_index !== undefined && rep.gpu_index !== null) gpu = rep.gpu_index;
        else if (doneRaw?.gpu_index !== undefined && doneRaw.gpu_index !== null) gpu = doneRaw.gpu_index;
        else if (statusFallback?.gpu !== undefined && statusFallback.gpu !== null) gpu = statusFallback.gpu;
        if (typeof rep?.wall_seconds === 'number') wallS = rep.wall_seconds;
        else if (typeof doneRaw?.wall_seconds === 'number') wallS = doneRaw.wall_seconds;
        if (isV14) {
          if (typeof rep?.train_episodes === 'number') steps = rep.train_episodes;
          else if (typeof doneRaw?.train_episodes === 'number') steps = doneRaw.train_episodes;
        } else if (typeof rep?.actual_train_steps === 'number') steps = rep.actual_train_steps;
        else if (typeof rep?.train_steps === 'number') steps = rep.train_steps;
        else if (typeof doneRaw?.train_steps === 'number') steps = doneRaw.train_steps;
        if (typeof rep?.test?.all9_win_rate === 'number') {
          all9 = Number((rep.test.all9_win_rate * 100).toFixed(2));
        } else if (rep?.final_eval) {
          const wr = g.scenario.startsWith('MM') ? rep.final_eval.bot_win_rate : rep.final_eval.all9_win_rate;
          if (typeof wr === 'number') all9 = Number((wr * 100).toFixed(2));
        } else if (Array.isArray(doneRaw?.ranking) && doneRaw.ranking.length > 0) {
          all9 = Number((doneRaw.ranking[0].mean_win_rate * 100).toFixed(2));
        } else if (typeof doneRaw?.all9_win_rate === 'number') {
          const wr = g.scenario.startsWith('MM') ? doneRaw.bot_win_rate : doneRaw.all9_win_rate;
          if (typeof wr === 'number') all9 = Number((wr * 100).toFixed(2));
        }
        armEndMs = parseIsoMs(doneRaw?.completed_at) ?? safeMtimeMs(donePath) ?? parseIsoMs(updatedAt);
        if (!updatedAt && armEndMs !== null) updatedAt = new Date(armEndMs).toISOString();
      } else {
        const statusPath = armDir ? join(armDir, 'status.json') : '';
        const diskStatus = statusPath
          ? readJsonSafe<{
              state?: DistributedArmState;
              host_id?: string;
              direction?: 'forward' | 'backward';
              gpu?: number | null;
              steps?: number;
              target_steps?: number;
              all9_win_rate?: number | null;
              wall_seconds?: number | null;
              error?: string;
              updated_at?: string;
            }>(statusPath)
          : null;
        if (diskStatus && diskStatus.state && VALID_STATES.has(diskStatus.state)) {
          const diskTime = diskStatus.updated_at ? Date.parse(diskStatus.updated_at) : 0;
          const dbTime = dbHit?.updated_at ? Date.parse(dbHit.updated_at) : 0;
          if (!dbHit || diskTime >= dbTime) {
            state = diskStatus.state;
            hostId = diskStatus.host_id ?? hostId;
            direction = diskStatus.direction ?? direction;
            gpu = diskStatus.gpu ?? gpu;
            steps = diskStatus.steps ?? steps;
            targetSteps = diskStatus.target_steps ?? targetSteps;
            all9 = diskStatus.all9_win_rate ?? all9;
            wallS = diskStatus.wall_seconds ?? wallS;
            error = diskStatus.error ?? error;
            updatedAt = diskStatus.updated_at ?? updatedAt;
          } else {
            state = dbHit.state;
          }
        } else if (dbHit) {
          state = dbHit.state;
        }
        const wnHit = winNightRunningMap.get(armKey);
        if (wnHit && state !== 'completed') {
          state = 'running';
          hostId = 'local-win';
          direction = 'forward';
          gpu = wnHit.device === 'cuda' ? 0 : null;
          if (wnHit.episodes > steps) steps = wnHit.episodes;
          if (wnHit.target > 0) targetSteps = wnHit.target;
          if (wnHit.updated) updatedAt = wnHit.updated;
        }
        if (state === 'running' && armDir && isEpBatch) {
          const relArm = `arms/${g.scenario}/${g.regime}/${method}/seed_${g.seed}`;
          const remoteLive = liveProgressMap[relArm];
          if (remoteLive && remoteLive[0] > steps) {
            steps = targetSteps > 0 ? Math.min(targetSteps, remoteLive[0]) : remoteLive[0];
            const remoteMs = remoteLive[1] * 1000;
            if (remoteMs > (parseIsoMs(updatedAt) ?? 0)) {
              updatedAt = new Date(remoteMs).toISOString();
            }
          }
          const liveLog = readLatestEpisodeFromLogs(armDir);
          if (liveLog && liveLog.episodes > steps) {
            steps = targetSteps > 0 ? Math.min(targetSteps, liveLog.episodes) : liveLog.episodes;
            if (liveLog.mtimeMs > (parseIsoMs(updatedAt) ?? 0)) {
              updatedAt = new Date(liveLog.mtimeMs).toISOString();
            }
          }
        }
        if (state !== 'queued') {
          armEndMs = parseIsoMs(updatedAt) ?? safeMtimeMs(statusPath);
        }
      }

      const isPk = method === 'arena-pk';
      if (state === 'completed') {
        if (wallS !== null && Number.isFinite(wallS) && wallS > 0) {
          cumulativeArmSeconds += wallS;
          if (isPk) {
            completedPkCount++;
            sumCompletedPkWall += wallS;
          } else if (targetSteps > 0) {
            completedTrainCount++;
            sumCompletedTrainWall += wallS;
            sumCompletedTrainSteps += targetSteps;
          }
        }
        if (armEndMs !== null) {
          if (maxActivityMs === null || armEndMs > maxActivityMs) maxActivityMs = armEndMs;
          const inferredStart = wallS !== null && wallS > 0 ? armEndMs - wallS * 1000 : armEndMs;
          if (minStartMs === null || inferredStart < minStartMs) minStartMs = inferredStart;
        }
      } else {
        if (isPk) {
          remPkCount++;
        } else {
          const doneSteps = state === 'running' ? Math.min(targetSteps, Math.max(0, steps)) : 0;
          remTrainSteps += Math.max(0, targetSteps - doneSteps);
          if (state === 'running') sumRunningTrainSteps += doneSteps;
        }
        if (state !== 'queued' && armEndMs !== null) {
          if (maxActivityMs === null || armEndMs > maxActivityMs) maxActivityMs = armEndMs;
          const inferredStart = wallS !== null && wallS > 0 ? armEndMs - wallS * 1000 : armEndMs;
          if (minStartMs === null || inferredStart < minStartMs) minStartMs = inferredStart;
        }
      }

      counts.total++;
      counts[state]++;

      let scSum = byScenario.get(g.scenario);
      if (!scSum) {
        scSum = { scenario: g.scenario, total: 0, completed: 0, running: 0, blocked: 0, queued: 0 };
        byScenario.set(g.scenario, scSum);
      }
      scSum.total++;
      scSum[state]++;

      if (state !== 'queued') {
        touchedGroups.add(g.index);
        if (direction === 'backward') {
          if (state === 'completed') bwdCompleted++;
          else if (state === 'running') bwdRunning++;
          else if (state === 'blocked') bwdBlocked++;
          if (g.index < bwdFrontier) bwdFrontier = g.index;
        } else {
          if (state === 'completed') fwdCompleted++;
          else if (state === 'running') fwdRunning++;
          else if (state === 'blocked') fwdBlocked++;
          if (g.index > fwdFrontier) fwdFrontier = g.index;
        }
      }

      arms.push({
        queue_index: queueIndex++,
        group_index: g.index,
        arm_key: armKey,
        track: g.track,
        scenario: g.scenario,
        regime: g.regime,
        method,
        seed: g.seed,
        state,
        host_id: hostId,
        direction,
        gpu,
        steps,
        target_steps: targetSteps,
        all9_win_rate: all9,
        wall_seconds: wallS,
        error,
        updated_at: updatedAt,
      });
    }
  }

  const config = readDistributedConfig(batchId);
  const holds = listGpuHolds();

  // Compute batch elapsed time & ETA
  const nowMs = Date.now();
  const manifestCreatedMs = parseIsoMs(manifestRaw?.created_at);
  let startedAtMs = minStartMs;
  if (counts.completed + counts.running + counts.blocked > 0) {
    if (
      manifestCreatedMs !== null
      && startedAtMs !== null
      && manifestCreatedMs <= startedAtMs
      && (
        (counts.completed === 0 && (startedAtMs - manifestCreatedMs) <= 6 * 3600_000)
        || (startedAtMs - manifestCreatedMs) <= 10 * 60_000
      )
    ) {
      startedAtMs = manifestCreatedMs;
    } else if (startedAtMs === null && manifestCreatedMs !== null) {
      startedAtMs = manifestCreatedMs;
    }
  }

  const timingStatus: DistributedTimingInfo['status'] = counts.total > 0 && counts.completed === counts.total
    ? 'completed'
    : counts.running > 0
      ? 'running'
      : (counts.completed > 0 || counts.blocked > 0)
        ? 'paused'
        : 'not_started';

  const activeWorkers = counts.running;
  const configuredWorkers = isEpBatch ? config.server_workers : isHrlV2 ? config.cpu_workers : config.local_workers;
  const assumedWorkers = Math.max(1, activeWorkers > 0 ? activeWorkers : configuredWorkers);

  let elapsedSeconds = 0;
  if (timingStatus === 'running' && startedAtMs !== null) {
    elapsedSeconds = Math.max(0, Math.round((nowMs - startedAtMs) / 1000));
  } else if ((timingStatus === 'completed' || timingStatus === 'paused') && startedAtMs !== null && maxActivityMs !== null && maxActivityMs >= startedAtMs) {
    elapsedSeconds = Math.max(0, Math.round((maxActivityMs - startedAtMs) / 1000));
  } else if (cumulativeArmSeconds > 0) {
    elapsedSeconds = Math.round(cumulativeArmSeconds / assumedWorkers);
  }

  const avgArmSeconds = completedTrainCount > 0 ? Math.round(sumCompletedTrainWall / completedTrainCount) : null;
  let estimatedRemainingSeconds: number | null = null;
  let estimatedFinishAt: string | null = null;
  let basis = '';

  if (timingStatus === 'completed') {
    estimatedRemainingSeconds = 0;
    estimatedFinishAt = maxActivityMs !== null ? new Date(maxActivityMs).toISOString() : null;
    basis = completedTrainCount > 0
      ? `全部 ${counts.total} arms 已完成（单 arm 均值 ${fmtSecCompact(avgArmSeconds ?? 0)}）`
      : `全部 ${counts.total} arms 已完成`;
  } else if (completedTrainCount > 0 && sumCompletedTrainSteps > 0) {
    const secPerStep = sumCompletedTrainWall / sumCompletedTrainSteps;
    const pkSecEach = completedPkCount > 0 ? sumCompletedPkWall / completedPkCount : 180;
    const totalRemWork = remTrainSteps * secPerStep + remPkCount * pkSecEach;
    estimatedRemainingSeconds = Math.max(0, Math.round(totalRemWork / assumedWorkers));
    estimatedFinishAt = timingStatus === 'running' ? new Date(nowMs + estimatedRemainingSeconds * 1000).toISOString() : null;
    basis = timingStatus === 'running'
      ? `基于 ${completedTrainCount} 个已完成实测（均值 ${fmtSecCompact(avgArmSeconds ?? 0)}/arm · ${activeWorkers} 路并发）`
      : `已暂停 · 按 ${assumedWorkers} 路并发续跑估算（基于 ${completedTrainCount} 个已完成实测）`;
  } else if (timingStatus === 'running' && sumRunningTrainSteps > 0 && elapsedSeconds >= 30) {
    const stepsPerSec = sumRunningTrainSteps / elapsedSeconds;
    const pkRem = (remPkCount * 180) / assumedWorkers;
    estimatedRemainingSeconds = Math.max(0, Math.round(remTrainSteps / stepsPerSec + pkRem));
    estimatedFinishAt = new Date(nowMs + estimatedRemainingSeconds * 1000).toISOString();
    basis = `基于 ${activeWorkers} 路实时${isEpBatch ? '局速' : '步速'}（${Math.round(stepsPerSec)} ${isEpBatch ? '局' : '步'}/秒）`;
  } else {
    const priorSecPerStep = isEpBatch ? 0.18 : isHrlV2 ? 0.012 : 0.024;
    const totalRemWork = remTrainSteps * priorSecPerStep + remPkCount * 180;
    estimatedRemainingSeconds = Math.max(0, Math.round(totalRemWork / assumedWorkers));
    estimatedFinishAt = timingStatus === 'running' ? new Date(nowMs + estimatedRemainingSeconds * 1000).toISOString() : null;
    basis = timingStatus === 'not_started'
      ? `尚未启动（按 ${assumedWorkers} 路基准并发理论预估）`
      : `冷启动基准预估（${assumedWorkers} 路并发 · 首轮${isEpBatch ? '局数' : '步数'}回传后自动校准）`;
  }

  const timing: DistributedTimingInfo = {
    status: timingStatus,
    started_at: startedAtMs !== null ? new Date(startedAtMs).toISOString() : null,
    last_activity_at: maxActivityMs !== null ? new Date(maxActivityMs).toISOString() : null,
    elapsed_seconds: elapsedSeconds,
    cumulative_arm_seconds: Math.round(cumulativeArmSeconds),
    estimated_remaining_seconds: estimatedRemainingSeconds,
    estimated_finish_at: estimatedFinishAt,
    active_workers: activeWorkers,
    assumed_workers: assumedWorkers,
    avg_arm_seconds: avgArmSeconds,
    basis,
  };

  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const gpuArg = config.server_gpus.length ? ` --gpus ${config.server_gpus.join(',')}` : '';
  const holdReleaseArg = config.auto_release_holds && config.server_gpus.length
    ? ` --gpu-hold-script ${remoteBase}/deployment/gpu_hold.py`
    : '';

  const totalEpArms = groups.reduce((s, g) => s + g.methods.length, 0);
  const batchLabel = isV29
    ? `v29 Pillar-1 原生 no-E (ab-no-engage) 全19场景补齐（${totalEpArms} arms · Asym-6 全6图 + Sym-7 8m/25m × 种子 101/202/303 · v14 同口径 T=1.0）`
    : isV28
    ? `v28 方案2对称锁定冻结 PK（${totalEpArms} 擂台 · 更新 6 张 Sym-7 场景 [3m/8m/2s3z/3s5z/1c3s5z/MMM]：18 Core5 5×5 + 18 Full14 14×14 · 31,968 局 · CPU/GPU 自动调度）`
    : isV27
    ? `v27 v23r 欠训 3× 同规则 +4k 退火尾段补齐（${totalEpArms} arms · 5m_vs_6m/10m_vs_11m/MMM2 × 7 算法 × 种子 101/202/303 · 余弦退火 T:1.0→0.08 + 每500局冻结评估 · GPU 优先自动调度）`
    : isV26
    ? `v26 六基线同规模同种子公平对照批（${totalEpArms} arms · R-MAPPO/QMIX/VDN/IQL/QTRAN/COMA × 9 场景：72 扩规模2×/3× [707/808/909] + 108 增种子1× [404/505/606] · CPU 自动派发）`
    : isV25
    ? `v25 DyIM-v3 定向增种扩训批（${totalEpArms} arms · 零架构改动 · 10 场景：36 增种子1× [707/808/909] + 24 续训扩规模 [404/505/606→2×/3×/5×] + 24 重训扩规模 [707/808/909] · CPU主跑+GPU自动接力）`
    : isV24
    ? `v24 DyIM-v3 全机制扩增 3 种子批（${totalEpArms} arms · 19 场景 × 双体制 × 种子 404/505/606 · 两阶段同口径直并 Fig.12–14/Table III–V · 5 欠训场景对齐 v23 3× + 4k 退火）`
    : isV23Resume
    ? `v23 欠训场景 3× 续训批（${totalEpArms} arms · 5 欠训场景 × 7 满配算法 × 3 种子 · 从 1× 基准权重续训至 3× 局数）`
    : isV23Scratch
      ? `v23 欠训场景 3× 从头训练批（${totalEpArms} arms · 5 欠训场景 × 7 满配算法 × 3 种子 · 0 局从头训练至 3× 局数）`
      : isV22
    ? `v22 码本上限放宽与预热门控对照（${totalEpArms} arms · Track A K_max∈{64,96} [24] + Track B 无预热门控 [12]）`
    : isV21
    ? `v21 双主线锁定冻结两两对抗 PK（${totalEpArms} 擂台 · SMAC Sym-7 [P0 5×5 + P1 14×14 · 42擂台] + MM-6 [P2 7×7 · 18擂台] · 44,856 局）`
    : isV20
      ? `v20 温和退火温度补测（${totalEpArms} arms · T=0.40 · 与 v14/v15/v17 构成四档温度倒U全谱）`
      : isV19
        ? `v19 动态码本固定容量扫频（${totalEpArms} arms · K∈{16,32,48} 静态上限对照）`
        : isV18
          ? `v18 动态码本单算子独立开关消融（${totalEpArms} arms · 禁用 Split / Merge / Prune / Fixed-K）`
          : isV17
    ? `v17 先导验证 + 自定义镜像/随机站位（${totalEpArms} arms · P0 51先导 → P1 432 [DyIM-egate/MAPPO/QMIX] → 剩≤5%解锁 P2 576）`
    : isV16
    ? `v16 PyMARL 多基准对比：VDN / IQL / QTRAN / COMA（${totalEpArms} arms · 19 场景 v14+v15 同口径）`
    : isV15
      ? `v15 末段退火 + 每500局冻结评估（${totalEpArms} arms · 续训自 v14）`
      : isV14
        ? `v14 DyIM-v3 可微势力场与单元融合（${totalEpArms} arms · 按局数${totalEpArms > 309 ? ' · Core+Ext' : ''}）`
        : isV13
          ? 'v13 DyIM-CHRL 大规模正式训练（10 种子 × 19 场景 + 消融 + PK · 1,920 arms）'
          : isV12
            ? 'v12 DyIM-CHRL 路线B对照与PK（CPU 服务器 · 20 arms）'
            : batchId === 'v10_all13'
              ? 'v10 初版验证（3 种子 × 8,000 步 · 444 arms）'
              : 'v11 正式扩展（10 种子 × 40,000 步 · 1,480 arms）';

  const commands = isV21 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v21_locked_pk init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v21_locked_pk run --tracks v21-P0-Core5 --direction forward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v21_pk_gpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v21_locked_pk run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '4'} --host-id gpu-server-v21 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v21_pk_gpu.log"`,
    cpu_backward: `tmux new-session -d -s v21_pk_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v21_locked_pk run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server-v21 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v21_pk_cpu.log"`,
  } : isV29 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v29_distributed init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v29_distributed run --direction forward --workers ${config.local_workers} --device cpu --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v29_ab_no_engage_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -u -m hrl_v2.v29_distributed run --direction forward --workers 16 --device cpu --stagger-s 3.0 --host-id gpu-server-cpu --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v29_cpu.log"`,
    cpu_backward: `tmux new-session -d -s v29_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v29_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v29_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v29_cpu -- ${remoteBase}/.venv/bin/python -m hrl_v2.v29_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --stagger-s 3.0 --host-id cpu-server-v29 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v29_cpu.log"`,
  } : isV28 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v28_scheme2_pk init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v28_scheme2_pk run --direction forward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s gpu_auto_dispatch "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/_runtime/gpu_auto_dispatch/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/_runtime/gpu_auto_dispatch/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.gpu_auto_dispatcher daemon --poll-s 15 2>&1 | tee -a ${remoteBase}/deployment-logs/gpu_auto_dispatch.log"`,
    cpu_backward: `tmux new-session -d -s cpu_auto_dispatch "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/_runtime/cpu_auto_dispatch/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/_runtime/cpu_auto_dispatch/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.cpu_auto_dispatcher daemon --poll-s 20 2>&1 | tee -a ${remoteBase}/deployment-logs/cpu_auto_dispatch.log"`,
  } : isV27 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v27_distributed init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v27_distributed run --direction forward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s gpu_auto_dispatch "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/_runtime/gpu_auto_dispatch/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/_runtime/gpu_auto_dispatch/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.gpu_auto_dispatcher daemon --poll-s 15 2>&1 | tee -a ${remoteBase}/deployment-logs/gpu_auto_dispatch.log"`,
    cpu_backward: `tmux new-session -d -s v27_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v27_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v27_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v27_cpu -- ${remoteBase}/.venv/bin/python -m hrl_v2.v27_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --stagger-s 2.0 --host-id cpu-server-v27 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v27_cpu.log"`,
  } : isV26 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v26_distributed init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v26_distributed run --direction forward --host-role all --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v26_gpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v26_gpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v26_gpu/tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v26_gpu/tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v26_gpu/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v26_distributed run --direction backward --host-role gpu --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '0,1,2,3,4,5,6,7'} --stagger-s 2.0 --host-id gpu-server-v26 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v26_gpu.log"`,
    cpu_backward: `tmux new-session -d -s cpu_auto_dispatch "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/_runtime/cpu_auto_dispatch/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/_runtime/cpu_auto_dispatch/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.cpu_auto_dispatcher daemon --poll-s 20 2>&1 | tee -a ${remoteBase}/deployment-logs/cpu_auto_dispatch.log"`,
  } : isV25 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v25_distributed init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v25_distributed run --direction forward --host-role all --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v25_gpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_gpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_gpu/tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_gpu/tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_gpu/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v25_distributed run --direction backward --host-role gpu --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '0,1,2,3,4,5,6,7'} --stagger-s 2.0 --host-id gpu-server-v25 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v25_gpu.log"`,
    cpu_backward: `tmux new-session -d -s v25_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v25_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v25_cpu -- ${remoteBase}/.venv/bin/python -m hrl_v2.v25_distributed run --direction forward --host-role cpu --workers ${config.cpu_workers} --device cpu --stagger-s 2.0 --host-id cpu-server-v25 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v25_cpu.log"`,
  } : isV24 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v24_distributed init"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v24_distributed run --direction forward --host-role all --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v24_gpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_gpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_gpu/tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_gpu/tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_gpu/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v24_distributed run --direction forward --host-role gpu --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '0,1,2,3,4,5,6,7'} --stagger-s 2.0 --host-id gpu-server-v24 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v24_gpu.log"`,
    cpu_backward: `tmux new-session -d -s v24_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v24_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v24_cpu -- ${remoteBase}/.venv/bin/python -m hrl_v2.v24_distributed run --direction forward --host-role cpu --workers ${config.cpu_workers} --device cpu --stagger-s 2.0 --host-id cpu-server-v24 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v24_cpu.log"`,
  } : isV23 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v23_distributed init --mode both"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v23_distributed run --direction forward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s ${isV23Resume ? 'v23_res_gpu' : 'v23_scr_gpu'} "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v23_distributed run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '5,6,7'} --host-id gpu-server-${isV23Resume ? 'v23r' : 'v23s'} --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/${isV23Resume ? 'v23_res_gpu' : 'v23_scr_gpu'}.log"`,
    cpu_backward: `tmux new-session -d -s ${isV23Resume ? 'v23_res_cpu' : 'v23_scr_cpu'} "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/${isV23Resume ? 'v23_res_cpu' : 'v23_scr_cpu'}/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/${isV23Resume ? 'v23_res_cpu' : 'v23_scr_cpu'}/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session ${isV23Resume ? 'v23_res_cpu' : 'v23_scr_cpu'} -- ${remoteBase}/.venv/bin/python -m hrl_v2.v23_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server-${isV23Resume ? 'v23r' : 'v23s'} --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/${isV23Resume ? 'v23_res_cpu' : 'v23_scr_cpu'}.log"`,
  } : isMechBatch ? {
    init_manifest: `powershell -NoProfile -Command "Get-Content '${manifestPath}' | Select-Object -First 20"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v18_v20_runner run --direction forward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s ${batchId.split('_')[0]}_gpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v18_v20_runner run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '4'} --host-id gpu-server-${batchId.split('_')[0]} --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/${batchId.split('_')[0]}_gpu.log"`,
    cpu_backward: `tmux new-session -d -s ${batchId.split('_')[0]}_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v18_v20_runner run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server-${batchId.split('_')[0]} --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/${batchId.split('_')[0]}_cpu.log"`,
  } : isV17 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v17_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v17_distributed run --direction backward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v17_auto "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v17_distributed run --direction forward --workers ${config.server_workers} --auto-schedule --host-id gpu-server-v17-auto --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v17_auto.log"`,
    cpu_backward: `tmux new-session -d -s v17_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v17_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v17_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py v17 --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v17_cpu --max-workers ${config.cpu_workers} --direction backward --host-id cpu-server --wnc-url '' 2>&1 | tee ${remoteBase}/deployment-logs/v17_cpu.log"`,
  } : isV16 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v16_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v16_distributed run --direction backward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v16_gpu4 "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v16_distributed run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '4'} --host-id gpu-server-v16-gpu4 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v16_gpu4.log"`,
    cpu_backward: `tmux new-session -d -s v16_cpu "cd ${remoteBase} && mkdir -p ${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v16_cpu/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/_runtime/v16_cpu/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -B ${remoteBase}/deployment/cpu_polite_dispatch.py exec --repo-root ${remoteBase} --out-root ${remoteBase}/hrl_v2/runs/${batchId} --session v16_cpu -- ${remoteBase}/.venv/bin/python -m hrl_v2.v16_distributed run --direction forward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v16_cpu.log"`,
  } : isV15 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v15_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v15_distributed run --direction backward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v15_gpu4 "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v15_distributed run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '4'} --qmix-on-cpu --wait-v14 --host-id gpu-server-v15-gpu4 --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v15_gpu4.log"`,
    cpu_backward: `tmux new-session -d -s v15_cpu "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TEMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp TMP=${remoteBase}/hrl_v2/runs/${batchId}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v15_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --wait-v14 --host-id gpu-server-v15-cpu --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v15_cpu.log"`,
  } : isV14 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v14_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v14_distributed run --direction backward --workers ${config.local_workers} --device cuda --gpus 0 --host-id local-win --out-root ${runsDir}"`,
    server_backward: `tmux new-session -d -s v14_gpu4 "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp TEMP=${remoteBase}/.tmp TMP=${remoteBase}/.tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v14_distributed run --direction forward --workers ${config.server_workers} --device cuda --gpus ${config.server_gpus.join(',') || '4'} --host-id gpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v14_gpu4.log"`,
    cpu_backward: `tmux new-session -d -s v14_cpu "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp TEMP=${remoteBase}/.tmp TMP=${remoteBase}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v14_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v14_cpu.log"`,
  } : isV13 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v13_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v13_distributed run --direction backward --workers ${config.local_workers} --device cuda --host-id local-win --out-root ${runsDir}"`,
    server_backward: `PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp CUDA_VISIBLE_DEVICES="" OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v13_distributed run --direction forward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId}`,
    cpu_backward: `tmux new-session -d -s v13_dyim "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp TEMP=${remoteBase}/.tmp TMP=${remoteBase}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v13_distributed run --direction forward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v13_cpu.log"`,
  } : isV12 ? {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v12_distributed init --out-root ${runsDir}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m hrl_v2.v12_distributed run --direction forward --workers ${config.local_workers} --device cuda --host-id local-win --out-root ${runsDir}"`,
    server_backward: `PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp CUDA_VISIBLE_DEVICES="" OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v12_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId}`,
    cpu_backward: `tmux new-session -d -s v12_dyim "cd ${remoteBase} && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 TMPDIR=${remoteBase}/.tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 ${remoteBase}/.venv/bin/python -m hrl_v2.v12_distributed run --direction backward --workers ${config.cpu_workers} --device cpu --host-id cpu-server --out-root ${remoteBase}/hrl_v2/runs/${batchId} 2>&1 | tee ${remoteBase}/deployment-logs/v12_cpu.log"`,
  } : {
    init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m bch.v11_distributed init --out-root ${runsDir} --train-steps ${trainSteps} --eval-every ${Math.round(trainSteps / 5)}"`,
    local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m bch.v11_distributed run --direction forward --workers ${config.local_workers} --host-id local-win --out-root ${runsDir}"`,
    server_backward: `${remoteBase}/.venv/bin/python -m bch.v11_distributed run --direction backward --workers ${config.server_workers}${gpuArg}${holdReleaseArg} --host-id ${config.server_id}-server --out-root ${remoteBase}/bch/runs/${batchId} --encoders-root ${remoteBase}/bch/runs/v10_all13/encoders --wnc-url ""`,
    cpu_backward: `${remoteBase}/.venv/bin/python -m bch.v11_distributed run --direction backward --workers ${config.cpu_workers} --host-id cpu-server --out-root ${remoteBase}/bch/runs/${batchId} --encoders-root ${remoteBase}/bch/runs/v10_all13/encoders --wnc-url ""`,
  };

  return {
    batch_id: batchId,
    batch_label: batchLabel,
    runs_dir: runsDir,
    manifest_exists: Boolean(manifestRaw),
    train_steps: trainSteps,
    seeds,
    methods,
    counts,
    timing,
    convergence: {
      total_groups: groups.length,
      forward_completed_arms: fwdCompleted,
      forward_running_arms: fwdRunning,
      forward_blocked_arms: fwdBlocked,
      forward_frontier_group: fwdFrontier,
      backward_completed_arms: bwdCompleted,
      backward_running_arms: bwdRunning,
      backward_blocked_arms: bwdBlocked,
      backward_frontier_group: bwdFrontier,
      untouched_groups: Math.max(0, groups.length - touchedGroups.size),
    },
    scenarios: [...byScenario.values()],
    arms,
    gpu_holds: holds,
    config,
    commands,
  };
}

export function readDistributedBoard(batchInput?: string | null): DistributedBoardPayload {
  const batchId = normalizeDistributedBatchId(batchInput);
  const nowMs = Date.now();
  const current = readSingleDistributedBoard(batchId);
  const currentSummaryMeta = ALL_DISTRIBUTED_BATCHES.find((b) => b.id === batchId);
  if (currentSummaryMeta) {
    versionSummaryCache.set(batchId, {
      expiresAt: nowMs + 45_000,
      summary: {
        batch_id: batchId,
        short_label: currentSummaryMeta.shortLabel,
        completed: current.counts.completed,
        running: current.counts.running,
        blocked: current.counts.blocked,
        queued: current.counts.queued,
        total: current.counts.total,
        timing: current.timing,
      },
    });
  }
  const allVersions: DistributedVersionSummary[] = ALL_DISTRIBUTED_BATCHES.map(({ id, shortLabel }) => {
    if (id === batchId) {
      return versionSummaryCache.get(batchId)!.summary;
    }
    const cached = versionSummaryCache.get(id);
    if (cached && cached.expiresAt > nowMs) {
      return cached.summary;
    }
    const snap = readSingleDistributedBoard(id);
    const summary: DistributedVersionSummary = {
      batch_id: id,
      short_label: shortLabel,
      completed: snap.counts.completed,
      running: snap.counts.running,
      blocked: snap.counts.blocked,
      queued: snap.counts.queued,
      total: snap.counts.total,
      timing: snap.timing,
    };
    versionSummaryCache.set(id, { expiresAt: nowMs + 45_000, summary });
    return summary;
  });
  return { ...current, all_versions: allVersions, skipped_servers: readSkippedServerIds() };
}

type ResolvedSshTarget =
  | { kind: 'cli'; sshArgs: string[]; target: string }
  | { kind: 'password'; server: Extract<ExperimentSshConfig, { auth: 'password' }> };

function resolveSshTarget(serverId: 'cpu' | 'gpu'): ResolvedSshTarget | null {
  const srv = experimentConsoleConfigs().find((s) => s.id === serverId);
  if (!srv && serverId !== 'gpu') return null;
  if (srv?.type === 'ssh') {
    if (srv.auth === 'password') {
      return { kind: 'password', server: srv };
    }
    const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=4'];
    const idPath = srv.identity ? experimentIdentityPath(srv.identity) : null;
    if (srv.port) sshArgs.push('-p', String(srv.port));
    if (idPath) sshArgs.push('-i', idPath);
    const target = srv.username ? `${srv.username}@${srv.host}` : srv.host;
    return { kind: 'cli', sshArgs, target };
  }
  // Legacy / default BatchMode GPU server target
  const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=4'];
  let target = 'baichunhui2202210396@10.33.101.35';
  let port = 23082;
  if (srv?.type === 'legacy') {
    try {
      const src = readFileSync(join(srv.directory, 'server.py'), 'utf8');
      const mTarget = src.match(/TARGET\s*=\s*['"]([^'"]+)['"]/);
      const mPort = src.match(/'-p',\s*'(\d+)'/);
      if (mTarget?.[1]) target = mTarget[1];
      if (mPort?.[1]) port = Number(mPort[1]);
    } catch {
      // use default BatchMode target
    }
  }
  sshArgs.push('-p', String(port));
  return { kind: 'cli', sshArgs, target };
}

const SYNC_ARM_FILE_NAMES = new Set([
  'status.json',
  'done.json',
  'report.json',
  'report_v14_milestone.json',
  'learning_curve.json',
  'pk_matrix.json',
  'pk_summary.csv',
  'frozen_eval_500.jsonl',
]);

function collectLocalSyncIndex(localOut: string): Record<string, [number, number]> {
  const index: Record<string, [number, number]> = {};
  if (!existsSync(localOut)) return index;
  const recordFile = (full: string) => {
    try {
      const st = statSync(full);
      if (!st.isFile()) return;
      const rel = relative(localOut, full).replace(/\\/g, '/');
      index[rel] = [st.size, Math.floor(st.mtimeMs / 1000)];
    } catch {
      // ignore races
    }
  };
  try {
    for (const entry of readdirSync(localOut, { withFileTypes: true })) {
      if (entry.isFile() && (entry.name.endsWith('.json') || entry.name.endsWith('.jsonl'))) {
        recordFile(join(localOut, entry.name));
      }
    }
  } catch {
    // ignore
  }
  const armsDir = join(localOut, 'arms');
  if (!existsSync(armsDir)) return index;
  const walkArms = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 4) walkArms(full, depth + 1);
      } else if (entry.isFile() && depth === 4 && SYNC_ARM_FILE_NAMES.has(entry.name)) {
        recordFile(full);
      }
    }
  };
  walkArms(armsDir, 0);
  return index;
}

// Build remote atomic incremental tar.gz bundler script (piped directly to `python3 -` with zero shell quoting):
// - Never traverses .tmp/ or launcher_logs/ (eliminates 45s NFS stalls & missing-dir errors)
// - Skips unchanged files by (size, mtime) against localIndex embedded cleanly as base64 JSON
// - Reads each file into memory before tarfile.addfile (eliminates GNU tar exit-code-1 "file changed as we read it")
// - Uses compresslevel=1 for fast streaming over busy servers
function buildRemoteSyncScript(payload: {
  remote_dir: string;
  top_globs: string[];
  arm_files: string[];
  local_index: Record<string, [number, number]>;
}): string {
  const cfgB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return [
    'import base64, glob, gzip, io, json, os, sys, tarfile',
    `cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))`,
    'root = cfg["remote_dir"]',
    'if not os.path.isdir(root):',
    '    sys.exit(0)',
    'os.chdir(root)',
    'local_idx = cfg.get("local_index", {})',
    'wanted_set = set(cfg["arm_files"])',
    'names = []',
    'for pat in cfg["top_globs"]:',
    '    names.extend(glob.glob(pat))',
    'remote_arm_dirs = set()',
    'live_progress = {}',
    'def read_tail_ep(arm_rel):',
    '    best_ep = -1',
    '    best_mt = 0',
    '    for lfn in ("codebook_evolution.jsonl", "train_log.jsonl"):',
    '        lp = os.path.join(arm_rel, lfn)',
    '        try:',
    '            st = os.stat(lp)',
    '            if st.st_size <= 0: continue',
    '            with open(lp, "rb") as lf:',
    '                if st.st_size > 2048: lf.seek(st.st_size - 2048)',
    '                raw = lf.read().decode("utf-8", "ignore")',
    '            for ln in reversed(raw.splitlines()):',
    '                ln = ln.strip()',
    '                if not ln.startswith("{"): continue',
    '                obj = json.loads(ln)',
    '                ep = obj.get("episodes") if isinstance(obj.get("episodes"), (int, float)) else obj.get("total_episodes")',
    '                if isinstance(ep, (int, float)) and ep > best_ep:',
    '                    best_ep = int(round(ep))',
    '                    best_mt = int(st.st_mtime)',
    '                break',
    '        except Exception:',
    '            pass',
    '    if best_ep >= 0:',
    '        live_progress[arm_rel] = [best_ep, best_mt]',
    'if os.path.isdir("arms"):',
    '    for s_ent in os.scandir("arms"):',
    '        if not s_ent.is_dir(follow_symlinks=False): continue',
    '        for r_ent in os.scandir(s_ent.path):',
    '            if not r_ent.is_dir(follow_symlinks=False): continue',
    '            for m_ent in os.scandir(r_ent.path):',
    '                if not m_ent.is_dir(follow_symlinks=False): continue',
    '                for sd_ent in os.scandir(m_ent.path):',
    '                    if not sd_ent.is_dir(follow_symlinks=False): continue',
    '                    arm_rel = sd_ent.path.replace("\\\\", "/")',
    '                    has_done = False',
    '                    has_status = False',
    '                    try:',
    '                        for f_ent in os.scandir(sd_ent.path):',
    '                            if not f_ent.is_file(follow_symlinks=False): continue',
    '                            fn = f_ent.name',
    '                            if fn == "done.json": has_done = True',
    '                            elif fn == "status.json": has_status = True',
    '                            if fn in wanted_set:',
    '                                names.append(arm_rel + "/" + fn)',
    '                    except OSError:',
    '                        continue',
    '                    if has_done or has_status:',
    '                        remote_arm_dirs.add(arm_rel)',
    '                    if has_status and not has_done:',
    '                        read_tail_ep(arm_rel)',
    'selected = []',
    'for rel in sorted(set(names)):',
    '    try:',
    '        st = os.stat(rel)',
    '    except OSError:',
    '        continue',
    '    prev = local_idx.get(rel)',
    '    if prev is not None:',
    '        p_size, p_mtime = prev[0], prev[1]',
    '        if st.st_size == p_size and int(st.st_mtime) <= p_mtime + 1:',
    '            continue',
    '    selected.append((rel, st.st_mtime))',
    'manifest_bytes = json.dumps({"active_arm_dirs": sorted(remote_arm_dirs), "live_progress": live_progress}).encode("utf-8")',
    'with gzip.GzipFile(fileobj=sys.stdout.buffer, mode="wb", compresslevel=1) as gz:',
    '    with tarfile.open(fileobj=gz, mode="w|") as tf:',
    '        mi = tarfile.TarInfo(name=".remote_arm_states.json")',
    '        mi.size = len(manifest_bytes)',
    '        tf.addfile(mi, io.BytesIO(manifest_bytes))',
    '        for rel, mtime in selected:',
    '            try:',
    '                with open(rel, "rb") as fh:',
    '                    data = fh.read()',
    '            except OSError:',
    '                continue',
    '            ti = tarfile.TarInfo(name=rel)',
    '            ti.size = len(data)',
    '            ti.mtime = int(mtime)',
    '            tf.addfile(ti, io.BytesIO(data))',
    '',
  ].join('\n');
}

function runCliSshBuffer(
  sshArgs: string[],
  target: string,
  remoteCmd: string,
  stdinPayload: string,
  serverId: string,
): Promise<Buffer> {
  return new Promise<Buffer>((resolveBuf, reject) => {
    const child = spawn('ssh', [...sshArgs, target, remoteCmd], {
      windowsHide: true,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const maxBytes = 128 * 1024 * 1024;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`SSH (${serverId}) 同步超时（>120s），请稍后重试。`));
    }, 120_000);

    const done = (err?: Error, buf?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolveBuf(buf ?? Buffer.alloc(0));
    };

    child.stdout.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        child.kill();
        done(new Error(`SSH (${serverId}) 同步数据超过 128MB 上限。`));
        return;
      }
      outChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errChunks.length < 32) errChunks.push(chunk);
    });
    child.on('error', (err) => {
      done(new Error(`SSH (${serverId}) 启动失败：${err.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        const detail = Buffer.concat(errChunks).toString('utf8').trim().slice(0, 220);
        done(new Error(`SSH (${serverId}) 同步失败（exit ${code ?? '?'}）：${detail || '远端未返回详情'}`));
      } else {
        done(undefined, Buffer.concat(outChunks));
      }
    });
    child.stdin.on('error', () => {
      // ignore EPIPE if ssh exits early
    });
    child.stdin.end(stdinPayload, 'utf8');
  });
}

type SyncableHrlBatchId =
  | 'v12_dyim_v2'
  | 'v13_dyim_scale'
  | 'v14_dyim_v3'
  | 'v15_anneal_eval'
  | 'v16_pymarl_baselines'
  | 'v17_custom_formations'
  | 'v18_codebook_ops_ablation'
  | 'v19_fixed_capacity'
  | 'v20_gentle_anneal'
  | 'v21_locked_pk'
  | 'v22_codebook_cap_and_gate'
  | 'v23_underbudget_resume_3x'
  | 'v23_underbudget_scratch_3x'
  | 'v24_dyim_extra3seeds'
  | 'v25_dyim_targeted_scale'
  | 'v26_baselines_fair_parity'
  | 'v27_v23r_anneal_tail'
  | 'v28_scheme2_pk'
  | 'v29_ab_no_engage_full19';

async function syncFromSingleServer(
  serverId: 'cpu' | 'gpu',
  batchId: SyncableHrlBatchId,
  localOut: string,
): Promise<number> {
  const resolved = resolveSshTarget(serverId);
  if (!resolved) return 0;
  const remoteDir = `/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/${batchId}`;
  const topGlobs = batchId === 'v21_locked_pk'
    ? ['v21_*manifest*.json', 'v21_summary.json', 'v21_checkpoint_audit.json']
    : (batchId === 'v29_ab_no_engage_full19' || batchId === 'v28_scheme2_pk' || batchId === 'v27_v23r_anneal_tail' || batchId === 'v26_baselines_fair_parity' || batchId === 'v25_dyim_targeted_scale' || batchId === 'v24_dyim_extra3seeds' || batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x' || batchId === 'v22_codebook_cap_and_gate' || batchId === 'v20_gentle_anneal' || batchId === 'v19_fixed_capacity' || batchId === 'v18_codebook_ops_ablation')
      ? ['manifest.json', 'remote_status.json', 'placement.json']
      : batchId === 'v17_custom_formations'
    ? ['v17_*manifest*.json', 'v17_run_summary*.json', 'v17_dispatch_policy.json', 'v17_scheduler_decisions.jsonl']
    : batchId === 'v16_pymarl_baselines'
    ? ['v16_*manifest*.json', 'v16_run_summary*.json', 'v16_dispatch_policy.json', 'v16_scheduler_decisions.jsonl']
    : batchId === 'v15_anneal_eval'
      ? ['v15_*manifest*.json', 'v15_run_summary*.json', 'v15_dispatch_policy.json', 'v15_scheduler_decisions.jsonl']
      : batchId === 'v14_dyim_v3'
        ? ['v14_*manifest*.json', 'v14_run_summary*.json', 'v14_budget_adaptations.jsonl']
        : batchId === 'v13_dyim_scale'
          ? ['v13_*manifest*.json', 'v13_run_summary*.json']
          : ['v12_*manifest*.json', 'v12_run_summary*.json'];

  const localIndex = collectLocalSyncIndex(localOut);
  const stdinScript = buildRemoteSyncScript({
    remote_dir: remoteDir,
    top_globs: topGlobs,
    arm_files: [...SYNC_ARM_FILE_NAMES],
    local_index: localIndex,
  });
  const remoteCmd = 'python3 -';

  const tarBytes = resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, remoteCmd, stdinScript, { timeoutMs: 60_000, maxBytes: 128 * 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, remoteCmd, stdinScript, serverId);

  if (!tarBytes || tarBytes.length === 0) return 0;

  const stateFileTag = `.remote_arm_states_${serverId}.json`;
  const tmpTar = join(localOut, `.sync_${serverId}_${batchId}.tar.gz`);
  writeFileSync(tmpTar, tarBytes);
  let listOut = '';
  try {
    // Extract archive into a per-server state staging or directly with non-colliding manifest
    const tmpStage = join(localOut, `.stage_${serverId}`);
    mkdirSync(tmpStage, { recursive: true });
    listOut = await new Promise<string>((resolveOut, reject) => {
      execFile('tar', ['-xzvf', tmpTar, '-C', tmpStage], {
        encoding: 'utf8',
        timeout: 45_000,
        windowsHide: true,
      }, (err, stdout, stderr) => {
        if (err) reject(new Error(`解压同步归档失败：${stderr || err.message}`));
        else resolveOut(`${stdout}\n${stderr}`);
      });
    });
    // Move extracted files atomically into localOut so concurrent gpu + cpu syncs never collide on .remote_arm_states.json
    const moveTree = (srcDir: string, dstDir: string) => {
      mkdirSync(dstDir, { recursive: true });
      for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
        const sFull = join(srcDir, ent.name);
        const dFull = ent.name === '.remote_arm_states.json' ? join(localOut, stateFileTag) : join(dstDir, ent.name);
        if (ent.isDirectory()) {
          moveTree(sFull, dFull);
        } else if (ent.isFile()) {
          writeFileSync(dFull, readFileSync(sFull));
          try { unlinkSync(sFull); } catch { /* ignore */ }
        }
      }
    };
    moveTree(tmpStage, localOut);
  } finally {
    try {
      unlinkSync(tmpTar);
    } catch {
      // ignore cleanup errors
    }
  }

  // Merge server-side tail live_progress & reconcile stale local status.json files
  const remoteStateManifest = join(localOut, stateFileTag);
  let prunedStale = 0;
  let updatedProgress = 0;
  if (existsSync(remoteStateManifest)) {
    try {
      const parsed = JSON.parse(readFileSync(remoteStateManifest, 'utf8')) as {
        active_arm_dirs?: string[];
        live_progress?: Record<string, [number, number]>;
      };
      if (parsed.live_progress && typeof parsed.live_progress === 'object') {
        const progPath = join(localOut, '.live_progress.json');
        const curProg = readJsonSafe<Record<string, [number, number]>>(progPath) ?? {};
        for (const [armRel, pair] of Object.entries(parsed.live_progress)) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const prev = curProg[armRel];
          if (!prev || pair[0] > prev[0] || pair[1] > prev[1]) {
            curProg[armRel] = [Number(pair[0]), Number(pair[1])];
            updatedProgress++;
          }
        }
        writeFileSync(progPath, JSON.stringify(curProg), 'utf8');
      }
      const remoteActive = new Set((parsed.active_arm_dirs ?? []).map((p) => p.replace(/\\/g, '/')));
      const hostPrefix = serverId === 'gpu' ? 'gpu-server' : 'cpu-server';
      const armsDir = join(localOut, 'arms');
      const pruneWalk = (dir: string, depth: number) => {
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (depth < 4) pruneWalk(full, depth + 1);
          } else if (entry.isFile() && depth === 4 && entry.name === 'status.json') {
            if (existsSync(join(dir, 'done.json'))) continue;
            const relDir = relative(localOut, dir).replace(/\\/g, '/');
            if (remoteActive.has(relDir)) continue;
            const st = readJsonSafe<{ host_id?: string }>(full);
            const hid = String(st?.host_id ?? '');
            if (hid.startsWith(hostPrefix)) {
              try {
                unlinkSync(full);
                prunedStale++;
              } catch {
                // ignore unlink race
              }
            }
          }
        }
      };
      if (existsSync(armsDir) && remoteActive.size > 0) pruneWalk(armsDir, 0);
    } catch {
      // ignore manifest parse issue
    } finally {
      try {
        unlinkSync(remoteStateManifest);
      } catch {
        // ignore
      }
    }
  }

  return listOut.split(/\r?\n/).filter((l) => {
    const t = l.trim();
    return (t.endsWith('.json') || t.endsWith('.jsonl') || t.endsWith('.csv')) && !t.endsWith('.remote_arm_states.json');
  }).length + prunedStale + updatedProgress;
}

export async function syncCpuBatchFromServer(
  batchId: SyncableHrlBatchId = 'v13_dyim_scale',
): Promise<{ ok: true; synced_files: number; synced_servers?: string[]; skipped_servers?: string[] }> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const localOut = join(sc2baRoot, 'hrl_v2', 'runs', batchId);
  mkdirSync(localOut, { recursive: true });

  let syncedFiles = 0;
  const syncedServers: string[] = [];
  const skippedServers: string[] = [];
  if (
    batchId === 'v14_dyim_v3'
    || batchId === 'v15_anneal_eval'
    || batchId === 'v16_pymarl_baselines'
    || batchId === 'v17_custom_formations'
    || batchId === 'v18_codebook_ops_ablation'
    || batchId === 'v19_fixed_capacity'
    || batchId === 'v20_gentle_anneal'
    || batchId === 'v21_locked_pk'
    || batchId === 'v22_codebook_cap_and_gate'
    || batchId === 'v23_underbudget_resume_3x'
    || batchId === 'v23_underbudget_scratch_3x'
    || batchId === 'v24_dyim_extra3seeds'
    || batchId === 'v25_dyim_targeted_scale'
    || batchId === 'v26_baselines_fair_parity'
    || batchId === 'v27_v23r_anneal_tail'
    || batchId === 'v28_scheme2_pk'
    || batchId === 'v29_ab_no_engage_full19'
  ) {
    const candidateServers: ('gpu' | 'cpu')[] = ['gpu', 'cpu'];
    const activeServers = candidateServers.filter((srv) => {
      if (isServerSkipped(srv)) {
        skippedServers.push(srv);
        return false;
      }
      return true;
    });
    if (activeServers.length > 0) {
      // Run active non-skipped server SSH syncs in parallel while completely bypassing skipped servers
      const settled = await Promise.allSettled(
        activeServers.map((srv) => syncFromSingleServer(srv, batchId, localOut).then((count) => ({ srv, count }))),
      );
      const errors: string[] = [];
      let anyOk = false;
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          syncedFiles += item.value.count;
          syncedServers.push(item.value.srv);
          anyOk = true;
        } else {
          errors.push(item.reason instanceof Error ? item.reason.message : String(item.reason));
        }
      }
      if (!anyOk) {
        throw new Error(errors.join(' | ') || `无法连接已启用服务器（${activeServers.join('/').toUpperCase()}）同步 ${batchId} 进度。`);
      }
    }
  } else {
    if (isServerSkipped('cpu')) {
      skippedServers.push('cpu');
    } else {
      const cpu = experimentConsoleConfigs().find((s) => s.id === 'cpu' && s.type === 'ssh');
      if (!cpu || cpu.type !== 'ssh') throw new Error('未在控制台找到已注册的 CPU 服务器配置。');
      syncedFiles += await syncFromSingleServer('cpu', batchId, localOut);
      syncedServers.push('cpu');
    }
  }
  invalidateVersionSummaryCache(batchId);

  // Also mirror any completed PK matrices into hrl_v2/runs/pk/ for dyim-chrl-v2 web hub auto-discovery
  if (batchId === 'v12_dyim_v2') {
    for (const sc of ['3m', '2s3z']) {
      const srcPk = join(localOut, 'arms', sc, 'pk-round-robin', 'arena-pk', 'seed_2026', 'pk_matrix.json');
      if (existsSync(srcPk)) {
        const dstDir = join(sc2baRoot, 'hrl_v2', 'runs', 'pk', `${sc}_v12_round_robin`);
        mkdirSync(dstDir, { recursive: true });
        for (const fname of ['pk_matrix.json', 'pk_summary.csv', 'done.json']) {
          const fSrc = join(localOut, 'arms', sc, 'pk-round-robin', 'arena-pk', 'seed_2026', fname);
          if (existsSync(fSrc)) writeFileSync(join(dstDir, fname), readFileSync(fSrc));
        }
      }
    }
  } else if (batchId === 'v14_dyim_v3') {
    for (const sc of [...V14_SC2BA_CORE5, '8m', '25m']) {
      for (const seed of V14_SEEDS) {
        const srcDir = join(localOut, 'arms', sc, 'pk-round-robin', 'arena-pk', `seed_${seed}`);
        if (existsSync(join(srcDir, 'pk_matrix.json'))) {
          const dstDir = join(sc2baRoot, 'hrl_v2', 'runs', 'pk', `v14_${sc}_s${seed}`);
          mkdirSync(dstDir, { recursive: true });
          for (const fname of ['pk_matrix.json', 'pk_summary.csv', 'done.json']) {
            const fSrc = join(srcDir, fname);
            if (existsSync(fSrc)) writeFileSync(join(dstDir, fname), readFileSync(fSrc));
          }
        }
      }
    }
  } else if (batchId === 'v13_dyim_scale') {
    for (const sc of V13_SYMMETRIC_PK_SCENARIOS) {
      for (const seed of V11_SEEDS) {
        const srcDir = join(localOut, 'arms', sc, 'pk-round-robin', 'arena-pk', `seed_${seed}`);
        if (existsSync(join(srcDir, 'pk_matrix.json'))) {
          const dstDir = join(sc2baRoot, 'hrl_v2', 'runs', 'pk', `v13_${sc}_s${seed}`);
          mkdirSync(dstDir, { recursive: true });
          for (const fname of ['pk_matrix.json', 'pk_summary.csv', 'done.json']) {
            const fSrc = join(srcDir, fname);
            if (existsSync(fSrc)) writeFileSync(join(dstDir, fname), readFileSync(fSrc));
          }
        }
      }
    }
  }

  return { ok: true, synced_files: syncedFiles, synced_servers: syncedServers, skipped_servers: skippedServers };
}

export interface RepairBlockedResult {
  ok: true;
  batch_id: DistributedBatchId;
  blocked_found: number;
  by_category: Record<string, number>;
  gpu_arms: string[];
  cpu_arms: string[];
  pk_wait_arms: string[];
  gpu_session: string | null;
  cpu_session: string | null;
  synced_files: number;
}

export async function repairBlockedBatch(batchInput?: unknown): Promise<RepairBlockedResult> {
  const batchId = normalizeDistributedBatchId(batchInput ?? 'v14_dyim_v3');
  if (batchId === 'v15_anneal_eval' || batchId === 'v16_pymarl_baselines' || batchId === 'v17_custom_formations') {
    let serverKey: 'gpu' | 'cpu' = batchId === 'v16_pymarl_baselines' ? 'cpu' : 'gpu';
    if (serverKey === 'gpu' && isServerSkipped('gpu') && !isServerSkipped('cpu')) {
      serverKey = 'cpu';
    }
    if (isServerSkipped(serverKey)) {
      throw new Error(`${serverKey.toUpperCase()} 服务器已在 Web 端勾选屏蔽，已避开远端修复命令。`);
    }
    const resolved = resolveSshTarget(serverKey);
    if (!resolved) {
      throw new Error(`未找到已注册的 ${serverKey.toUpperCase()} 服务器配置，无法远端修复 ${batchId} 阻碍任务。`);
    }
    const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
    const remoteOut = `${remoteBase}/hrl_v2/runs/${batchId}`;
    const mod = batchId === 'v17_custom_formations'
      ? 'hrl_v2.v17_distributed'
      : batchId === 'v15_anneal_eval'
        ? 'hrl_v2.v15_distributed'
        : 'hrl_v2.v16_distributed';
    const remoteCmd = `cd ${remoteBase} && PYTHONPATH=${remoteBase} ${remoteBase}/.venv/bin/python -m ${mod} repair-blocked --apply --out-root ${remoteOut}`;
    const rawBuf = resolved.kind === 'password'
      ? await passwordSshBuffer(resolved.server, remoteCmd, '', { timeoutMs: 60_000, maxBytes: 4 * 1024 * 1024 })
      : await runCliSshBuffer(resolved.sshArgs, resolved.target, remoteCmd, '', serverKey);
    const rawText = rawBuf.toString('utf8').trim();
    const lastJsonLine = rawText.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '{}';
    const parsed = JSON.parse(lastJsonLine) as {
      blocked_found?: number;
      by_category?: Record<string, number>;
      arms?: string[];
    };
    const db = openDb();
    try {
      db.prepare(`
        UPDATE distributed_arms
        SET state = 'queued', error = '', updated_at = ?
        WHERE batch_id = ? AND state = 'blocked'
      `).run(new Date().toISOString(), batchId);
    } finally {
      db.close();
    }
    const syncRes = await syncCpuBatchFromServer(batchId);
    const armsList = parsed.arms ?? [];
    return {
      ok: true,
      batch_id: batchId,
      blocked_found: Number(parsed.blocked_found ?? 0),
      by_category: parsed.by_category ?? {},
      gpu_arms: serverKey === 'gpu' ? armsList : [],
      cpu_arms: serverKey === 'cpu' ? armsList : [],
      pk_wait_arms: [],
      gpu_session: null,
      cpu_session: null,
      synced_files: syncRes.synced_files,
    };
  }
  if (batchId !== 'v14_dyim_v3') {
    // Non-v14 batches: reset local SQLite blocked arms back to queued
    const db = openDb();
    let changed = 0;
    try {
      const info = db.prepare(`
        UPDATE distributed_arms
        SET state = 'queued', error = '', updated_at = ?
        WHERE batch_id = ? AND state = 'blocked'
      `).run(new Date().toISOString(), batchId);
      changed = Number(info.changes ?? 0);
    } finally {
      db.close();
    }
    return {
      ok: true,
      batch_id: batchId,
      blocked_found: changed,
      by_category: changed > 0 ? { LOCAL_RESET: changed } : {},
      gpu_arms: [],
      cpu_arms: [],
      pk_wait_arms: [],
      gpu_session: null,
      cpu_session: null,
      synced_files: 0,
    };
  }

  if (isServerSkipped('gpu')) {
    throw new Error('GPU 服务器已在 Web 端勾选屏蔽，已避开远端 v14 修复命令。');
  }
  const resolved = resolveSshTarget('gpu');
  if (!resolved) throw new Error('未找到已注册的 GPU 服务器配置，无法远端修复 v14 阻碍任务。');
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const remoteOut = `${remoteBase}/hrl_v2/runs/v14_dyim_v3`;
  const remoteCmd = `cd ${remoteBase} && PYTHONPATH=${remoteBase} ${remoteBase}/.venv/bin/python -m hrl_v2.v14_distributed repair-blocked --apply --cpu-workers 5 --gpu-workers 2 --out-root ${remoteOut}`;

  const rawBuf = resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, remoteCmd, '', { timeoutMs: 60_000, maxBytes: 4 * 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, remoteCmd, '', 'gpu');

  const rawText = rawBuf.toString('utf8').trim();
  const lastJsonLine = rawText.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '{}';
  const parsed = JSON.parse(lastJsonLine) as {
    blocked_found?: number;
    by_category?: Record<string, number>;
    gpu_arms?: string[];
    cpu_arms?: string[];
    pk_wait_arms?: string[];
    gpu_session?: string | null;
    cpu_session?: string | null;
  };

  const syncRes = await syncCpuBatchFromServer('v14_dyim_v3');
  return {
    ok: true,
    batch_id: batchId,
    blocked_found: Number(parsed.blocked_found ?? 0),
    by_category: parsed.by_category ?? {},
    gpu_arms: parsed.gpu_arms ?? [],
    cpu_arms: parsed.cpu_arms ?? [],
    pk_wait_arms: parsed.pk_wait_arms ?? [],
    gpu_session: parsed.gpu_session ?? null,
    cpu_session: parsed.cpu_session ?? null,
    synced_files: syncRes.synced_files,
  };
}

export async function syncV12FromCpuServer(): Promise<{ ok: true; synced_files: number }> {
  return syncCpuBatchFromServer('v12_dyim_v2');
}

/* ==================== v15 Live Deterministic Auto-Scheduler Policy & Per-GPU/CPU Process Telemetry ==================== */

export type V15DispatchMode = 'auto' | 'manual' | 'cpu_only' | 'paused';

export interface V15DispatchPolicy {
  mode: V15DispatchMode;
  active_batch?: DistributedBatchId;
  fallback_batches?: DistributedBatchId[];
  allowed_gpus: number[];
  blocked_gpus: number[];
  shared_allow_gpus: number[];
  allow_shared_other_user_gpus: boolean;
  prefer_own_cards: boolean;
  min_gpu_free_mib: number;
  max_gpu_util_pct: number;
  util_window_minutes: number;
  ramp_step_interval_s: number;
  vram_per_worker_mib: number;
  max_workers_per_gpu: number;
  max_total_gpu_workers: number;
  relay_enabled: boolean;
  relay_trigger_progress_pct: number;
  max_relay_per_gpu: number;
  qmix_on_cpu: boolean;
  cpu_fallback_enabled: boolean;
  max_cpu_load_ratio: number;
  max_cpu_workers: number;
  updated_at?: string;
  updated_by?: string;
}

export interface GpuRelayJob {
  id: string;
  batch_id: string;
  arm_key: string;
  gpu_index: number;
  state: 'standby' | 'launching' | 'handed_off';
  source: 'auto' | 'manual';
  trigger_progress_pct: number | null;
  queued_at: string;
  updated_at: string;
  note: string;
}

export interface GpuProcessItem {
  pid: number;
  user: string;
  is_self: boolean;
  vram_mib: number;
  cpu_pct: number;
  elapsed: string;
  tag: string;
  cmd: string;
}

export interface GpuLiveCard {
  index: number;
  name: string;
  used_mib: number;
  free_mib: number;
  total_mib: number;
  util_pct: number;
  temp_c: number | null;
  self_procs: number;
  other_procs: number;
  other_users: string[];
  usability: 'idle' | 'own_usable' | 'shared_usable' | 'relay_standby' | 'busy' | 'blocked';
  shared_approved: boolean;
  usability_reason: string;
  util_5m_max?: number | null;
  util_5m_avg?: number | null;
  util_5m_samples?: number;
  util_5m_all_under_80?: boolean;
  max_arm_progress_pct?: number | null;
  relay_ready?: boolean;
  relay_jobs?: GpuRelayJob[];
  processes: GpuProcessItem[];
}

export interface CpuUserSummary {
  user: string;
  is_self: boolean;
  procs: number;
  cpu_pct: number;
  mem_gib: number;
}

export interface CpuProcessItem {
  pid: number;
  user: string;
  is_self: boolean;
  cpu_pct: number;
  mem_gib: number;
  elapsed: string;
  tag: string;
  cmd: string;
}

export interface BatchQueueCounts {
  ready_idle: number;
  running: number;
  completed: number;
  total: number;
}

export interface ServerLiveTelemetry {
  server_id: 'gpu' | 'cpu' | 'local';
  self_user: string;
  checked_at: string;
  skipped?: boolean;
  skip_reason?: string;
  v15_queue?: {
    ready_idle: number;
    running: number;
    completed: number;
    v14_done: number;
  };
  batch_queues?: Record<string, BatchQueueCounts>;
  cpu: {
    cores: number;
    load1: number;
    load5: number;
    load15: number;
    load_ratio: number;
    mem_free_gib: number;
    mem_total_gib: number;
    by_user: CpuUserSummary[];
    top_processes: CpuProcessItem[];
    tmux_sessions: string[];
  };
  gpus: GpuLiveCard[];
  relay_queue?: GpuRelayJob[];
}

export interface V15SchedulerDecision {
  ts: string;
  arm_key: string;
  device: string;
  gpu: number | null;
  reason: string;
}

const DEFAULT_V15_POLICY: V15DispatchPolicy = {
  mode: 'auto',
  active_batch: 'v24_dyim_extra3seeds',
  fallback_batches: ['v25_dyim_targeted_scale'],
  allowed_gpus: [0, 1, 2, 3, 4, 5, 6, 7],
  blocked_gpus: [],
  shared_allow_gpus: [],
  allow_shared_other_user_gpus: true,
  prefer_own_cards: false,
  min_gpu_free_mib: 4096,
  max_gpu_util_pct: 80,
  util_window_minutes: 5,
  ramp_step_interval_s: 25,
  vram_per_worker_mib: 900,
  max_workers_per_gpu: 8,
  max_total_gpu_workers: 64,
  relay_enabled: true,
  relay_trigger_progress_pct: 85,
  max_relay_per_gpu: 2,
  qmix_on_cpu: true,
  cpu_fallback_enabled: false,
  max_cpu_load_ratio: 2.0,
  max_cpu_workers: 16,
};

function v15LocalPolicyPath(): string {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  return join(sc2baRoot, 'hrl_v2', 'runs', 'gpu_dispatch_policy.json');
}

function v15LegacyLocalPolicyPath(): string {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  return join(sc2baRoot, 'hrl_v2', 'runs', 'v15_anneal_eval', 'v15_dispatch_policy.json');
}

function v15LocalDecisionsPath(): string {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  return join(sc2baRoot, 'hrl_v2', 'runs', 'v15_anneal_eval', 'v15_scheduler_decisions.jsonl');
}

function normalizeGpuIndexList(raw: unknown, fallback: number[]): number[] {
  if (!Array.isArray(raw)) return [...fallback];
  const nums = raw
    .map((x) => Number(x))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 15);
  return [...new Set(nums)].sort((a, b) => a - b);
}

export function normalizeV15Policy(raw: Record<string, unknown> | null | undefined, base: V15DispatchPolicy = DEFAULT_V15_POLICY): V15DispatchPolicy {
  const src = raw ?? {};
  const modeRaw = src.mode;
  const mode: V15DispatchMode = modeRaw === 'manual' || modeRaw === 'cpu_only' || modeRaw === 'paused' || modeRaw === 'auto'
    ? modeRaw
    : base.mode;
  const clampInt = (v: unknown, def: number, lo: number, hi: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
  };
  const clampFloat = (v: unknown, def: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(Math.max(lo, Math.min(hi, n)) * 100) / 100 : def;
  };
  return {
    mode,
    active_batch: typeof src.active_batch === 'string' && src.active_batch.trim()
      ? normalizeDistributedBatchId(src.active_batch)
      : (base.active_batch ?? 'v24_dyim_extra3seeds'),
    fallback_batches: Array.isArray(src.fallback_batches)
      ? [...new Set(src.fallback_batches.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => normalizeDistributedBatchId(x)))]
      : (Array.isArray(base.fallback_batches) ? [...base.fallback_batches] : ['v25_dyim_targeted_scale']),
    allowed_gpus: normalizeGpuIndexList(src.allowed_gpus, base.allowed_gpus),
    blocked_gpus: normalizeGpuIndexList(src.blocked_gpus, base.blocked_gpus),
    shared_allow_gpus: normalizeGpuIndexList(src.shared_allow_gpus, base.shared_allow_gpus),
    allow_shared_other_user_gpus: typeof src.allow_shared_other_user_gpus === 'boolean' ? src.allow_shared_other_user_gpus : base.allow_shared_other_user_gpus,
    prefer_own_cards: typeof src.prefer_own_cards === 'boolean' ? src.prefer_own_cards : base.prefer_own_cards,
    min_gpu_free_mib: clampInt(src.min_gpu_free_mib, base.min_gpu_free_mib, 1500, 22000),
    max_gpu_util_pct: clampInt(src.max_gpu_util_pct, base.max_gpu_util_pct, 10, 100),
    util_window_minutes: clampInt(src.util_window_minutes, base.util_window_minutes, 1, 30),
    ramp_step_interval_s: clampInt(src.ramp_step_interval_s, base.ramp_step_interval_s, 5, 300),
    vram_per_worker_mib: clampInt(src.vram_per_worker_mib, base.vram_per_worker_mib, 400, 8000),
    max_workers_per_gpu: clampInt(src.max_workers_per_gpu, base.max_workers_per_gpu, 1, 8),
    max_total_gpu_workers: clampInt(src.max_total_gpu_workers, base.max_total_gpu_workers, 1, 64),
    relay_enabled: typeof src.relay_enabled === 'boolean' ? src.relay_enabled : base.relay_enabled,
    relay_trigger_progress_pct: clampInt(src.relay_trigger_progress_pct, base.relay_trigger_progress_pct, 50, 99),
    max_relay_per_gpu: clampInt(src.max_relay_per_gpu, base.max_relay_per_gpu, 1, 4),
    qmix_on_cpu: typeof src.qmix_on_cpu === 'boolean' ? src.qmix_on_cpu : base.qmix_on_cpu,
    cpu_fallback_enabled: typeof src.cpu_fallback_enabled === 'boolean' ? src.cpu_fallback_enabled : base.cpu_fallback_enabled,
    max_cpu_load_ratio: clampFloat(src.max_cpu_load_ratio, base.max_cpu_load_ratio, 0.3, 4.0),
    max_cpu_workers: clampInt(src.max_cpu_workers, base.max_cpu_workers, 0, 64),
    updated_at: typeof src.updated_at === 'string' ? src.updated_at : base.updated_at,
    updated_by: typeof src.updated_by === 'string' ? src.updated_by : base.updated_by,
  };
}

export function readV15DispatchPolicy(): V15DispatchPolicy {
  const raw = readJsonSafe<Record<string, unknown>>(v15LocalPolicyPath())
    ?? readJsonSafe<Record<string, unknown>>(v15LegacyLocalPolicyPath());
  return normalizeV15Policy(raw);
}

export function readV15RecentDecisions(limit = 16): V15SchedulerDecision[] {
  const p = v15LocalDecisionsPath();
  if (!existsSync(p)) return [];
  try {
    const lines = readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out: V15SchedulerDecision[] = [];
    for (const ln of lines.slice(-limit)) {
      try {
        const obj = JSON.parse(ln) as Partial<V15SchedulerDecision>;
        if (obj.arm_key) {
          out.push({
            ts: String(obj.ts ?? ''),
            arm_key: String(obj.arm_key),
            device: String(obj.device ?? ''),
            gpu: typeof obj.gpu === 'number' ? obj.gpu : null,
            reason: String(obj.reason ?? ''),
          });
        }
      } catch {
        // ignore malformed line
      }
    }
    return out.reverse();
  } catch {
    return [];
  }
}

export function classifyGpuUsability(
  gpu: Omit<GpuLiveCard, 'usability' | 'shared_approved' | 'usability_reason'>,
  policy: V15DispatchPolicy,
  hist5m?: { max_util_5m?: number | null; avg_util_5m?: number | null; samples?: number; max_arm_progress_pct?: number | null },
  relayJobs: GpuRelayJob[] = [],
): {
  usability: GpuLiveCard['usability'];
  shared_approved: boolean;
  usability_reason: string;
  util_5m_max: number | null;
  util_5m_avg: number | null;
  util_5m_samples: number;
  util_5m_all_under_80: boolean;
  max_arm_progress_pct: number | null;
  relay_ready: boolean;
  relay_jobs: GpuRelayJob[];
} {
  const allowed = policy.allowed_gpus.includes(gpu.index);
  const blocked = policy.blocked_gpus.includes(gpu.index);
  const sharedApproved = policy.allow_shared_other_user_gpus || policy.shared_allow_gpus.includes(gpu.index);
  const util5mMax = hist5m?.max_util_5m != null && Number.isFinite(hist5m.max_util_5m)
    ? Math.round(hist5m.max_util_5m * 10) / 10
    : Math.round(gpu.util_pct * 10) / 10;
  const util5mAvg = hist5m?.avg_util_5m != null && Number.isFinite(hist5m.avg_util_5m)
    ? Math.round(hist5m.avg_util_5m * 10) / 10
    : Math.round(gpu.util_pct * 10) / 10;
  const util5mSamples = Math.max(1, Number(hist5m?.samples ?? 1));
  const util5mUnderLimit = util5mMax < policy.max_gpu_util_pct && gpu.util_pct < policy.max_gpu_util_pct;
  const maxProg = hist5m?.max_arm_progress_pct != null && Number.isFinite(hist5m.max_arm_progress_pct)
    ? Math.round(hist5m.max_arm_progress_pct * 10) / 10
    : null;
  const standbyRelays = relayJobs.filter((r) => r.state === 'standby');
  const soleOwner = gpu.other_procs === 0 && gpu.self_procs > 0;
  const relayReady = soleOwner && policy.relay_enabled && (
    standbyRelays.length > 0
    || (maxProg !== null && maxProg >= policy.relay_trigger_progress_pct)
  );
  const meta = {
    util_5m_max: util5mMax,
    util_5m_avg: util5mAvg,
    util_5m_samples: util5mSamples,
    util_5m_all_under_80: util5mUnderLimit,
    max_arm_progress_pct: maxProg,
    relay_ready: relayReady,
    relay_jobs: relayJobs,
  };

  if (!allowed || blocked) {
    return {
      ...meta,
      usability: 'blocked',
      shared_approved: sharedApproved,
      usability_reason: '已从自动派发中禁用（仍可在下方人工指定派发）',
    };
  }
  if (gpu.other_procs === 0 && gpu.used_mib < 500 && gpu.util_pct <= 10) {
    return {
      ...meta,
      usability: 'idle',
      shared_approved: true,
      usability_reason: `完全空闲 · 余 ${(gpu.free_mib / 1024).toFixed(1)} GiB · 支持逐个派发至上限 ${policy.max_workers_per_gpu} 路`,
    };
  }
  if (gpu.other_procs === 0) {
    if (standbyRelays.length > 0) {
      return {
        ...meta,
        usability: 'relay_standby',
        shared_approved: true,
        usability_reason: `本人独享卡 (${gpu.self_procs}/${policy.max_workers_per_gpu}) · 🟣 已预派发 ${standbyRelays.length} 路接力待命（0 算力占位 · 当前任务完结自动接棒）`,
      };
    }
    const atCap = gpu.self_procs >= policy.max_workers_per_gpu;
    const freeOk = gpu.free_mib >= policy.min_gpu_free_mib;
    if (!atCap && freeOk && util5mUnderLimit) {
      return {
        ...meta,
        usability: 'own_usable',
        shared_approved: true,
        usability_reason: `本人独享 (${gpu.self_procs}/${policy.max_workers_per_gpu}) · 近${policy.util_window_minutes}分算力峰值 ${util5mMax}% < ${policy.max_gpu_util_pct}% · 可逐个追加 +1`,
      };
    }
    if (relayReady) {
      return {
        ...meta,
        usability: 'relay_standby',
        shared_approved: true,
        usability_reason: `本人独享 (${gpu.self_procs}/${policy.max_workers_per_gpu}) · 最快收尾 ${maxProg}% ≥ ${policy.relay_trigger_progress_pct}% · 可零算力预派发接力`,
      };
    }
    const whyOwn = atCap
      ? `已达单卡上限 ${gpu.self_procs}/${policy.max_workers_per_gpu}`
      : !freeOk
        ? `显存余量 ${(gpu.free_mib / 1024).toFixed(1)} GiB < ${(policy.min_gpu_free_mib / 1024).toFixed(1)} GiB`
        : `近${policy.util_window_minutes}分算力峰值 ${util5mMax}% ≥ ${policy.max_gpu_util_pct}%`;
    return {
      ...meta,
      usability: 'busy',
      shared_approved: true,
      usability_reason: `本人独享 (${whyOwn}) · 暂不追加活跃进程（支持紫色接力预派发）`,
    };
  }
  // Other users are present on this GPU
  const freeOk = gpu.free_mib >= policy.min_gpu_free_mib;
  const capOk = gpu.self_procs < policy.max_workers_per_gpu;
  if (freeOk && capOk && util5mUnderLimit) {
    return {
      ...meta,
      usability: 'shared_usable',
      shared_approved: sharedApproved,
      usability_reason: sharedApproved
        ? `共享可用 (${gpu.self_procs}/${policy.max_workers_per_gpu}) · 近${policy.util_window_minutes}分算力峰值 ${util5mMax}% < ${policy.max_gpu_util_pct}% · 可逐个追加 (${gpu.other_users.join(', ')})`
        : `近${policy.util_window_minutes}分算力峰值 ${util5mMax}% < ${policy.max_gpu_util_pct}%，开启共享或人工派发可用`,
    };
  }
  const why = !capOk
    ? `本卡已达上限 ${gpu.self_procs}/${policy.max_workers_per_gpu}`
    : !freeOk && !util5mUnderLimit
      ? `显存仅余 ${(gpu.free_mib / 1024).toFixed(1)} GiB 且近${policy.util_window_minutes}分峰值 ${util5mMax}%`
      : !freeOk
        ? `显存仅余 ${(gpu.free_mib / 1024).toFixed(1)} GiB < ${(policy.min_gpu_free_mib / 1024).toFixed(1)} GiB`
        : `近${policy.util_window_minutes}分算力峰值 ${util5mMax}% ≥ ${policy.max_gpu_util_pct}%`;
  return {
    ...meta,
    usability: 'busy',
    shared_approved: sharedApproved,
    usability_reason: `${why}（${gpu.other_users.join(', ')}）→ 自动避让`,
  };
}

interface LocalTrackedSession {
  session: string;
  batch_id: DistributedBatchId;
  device: 'cuda' | 'cpu';
  pid: number;
  count: number;
  concurrency: number;
  log_path: string;
  started_at: string;
}

function localSessionsPath(sc2baRoot: string): string {
  return join(sc2baRoot, 'deployment-logs', 'local_sessions.json');
}

function readLocalTrackedSessions(sc2baRoot: string): LocalTrackedSession[] {
  const raw = readJsonSafe<LocalTrackedSession[]>(localSessionsPath(sc2baRoot));
  return Array.isArray(raw) ? raw : [];
}

function writeLocalTrackedSessions(sc2baRoot: string, list: LocalTrackedSession[]): void {
  const p = localSessionsPath(sc2baRoot);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(list.slice(-30), null, 2), 'utf8');
}

function execFileStdout(cmd: string, args: string[], timeoutMs = 6000): Promise<string> {
  return new Promise<string>((resolveOut) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolveOut(err ? '' : String(stdout ?? ''));
    });
  });
}

function tagLocalProcess(name: string, cmdline: string): string {
  const c = `${name} ${cmdline}`;
  if (/SC2_x64/i.test(name) || /SC2_x64/i.test(cmdline)) return 'SC2_x64 仿真器';
  if (/v29_ab_no_engage_full19|v29_distributed/i.test(c)) return 'v29 no-E全19补齐';
  if (/v28_scheme2_pk/i.test(c)) return 'v28 方案2对称PK';
  if (/v27_v23r_anneal_tail|v27_distributed/i.test(c)) return 'v27 3×退火补齐';
  if (/v26_baselines_fair_parity/i.test(c)) return 'v26 基准公平对齐';
  if (/v25_dyim_targeted_scale/i.test(c)) return 'v25 DyIM定向扩训';
  if (/v24_dyim_extra3seeds/i.test(c)) return 'v24 DyIM扩3种';
  if (/v23_underbudget_resume_3x/i.test(c)) return 'v23 欠训续训3×';
  if (/v23_underbudget_scratch_3x/i.test(c)) return 'v23 欠训重训3×';
  if (/v22_codebook_cap_and_gate/i.test(c)) return 'v22 上限与门控';
  if (/v21_locked_pk/i.test(c)) return 'v21-PK 队列';
  if (/v20_gentle_anneal/i.test(c)) return 'v20 温和退火';
  if (/v19_fixed_capacity/i.test(c)) return 'v19 固定容量';
  if (/v18_codebook_ops_ablation/i.test(c)) return 'v18 单算子消融';
  if (/v17_custom_formations|v17_distributed/i.test(c)) return 'v17 镜像自定义';
  if (/v16_pymarl_baselines|v16_distributed/i.test(c)) return 'v16 PyMARL基准';
  if (/v15_anneal_eval|v15_distributed/i.test(c)) return 'v15 退火评估';
  if (/v14_dyim_v3|v14_distributed/i.test(c)) return 'v14 DyIM-v3';
  if (/windows_night|night_queue/i.test(c)) return '本机夜间混合队列';
  if (/hrl_v2\.trainer|hrl_v2\.run_|hrl_v2\.v18_v20/i.test(c)) return 'DyIM 训练进程';
  return name.replace(/\.exe$/i, '') || 'proc';
}

export async function probeLocalHostTelemetry(
  policyInput?: V15DispatchPolicy,
  sampleSource: PerfSampleSource = 'hot',
  historyHours: number = 12,
): Promise<{
  telemetry: ServerLiveTelemetry;
  policy: V15DispatchPolicy;
  recent_decisions: V15SchedulerDecision[];
  perf_history: ServerPerfHistoryPayload;
}> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const policy = policyInput ?? readV15DispatchPolicy();
  const selfUser = (() => {
    try {
      return osUserInfo().username || 'local-win';
    } catch {
      return 'local-win';
    }
  })();
  const cores = Math.max(1, osCpus().length);
  const memTotalGib = Math.round((osTotalmem() / (1024 ** 3)) * 10) / 10;
  const memFreeGib = Math.round((osFreemem() / (1024 ** 3)) * 10) / 10;

  // Query local NVIDIA GPU + active compute apps + Windows CPU/process table in parallel
  const psScript = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$cpuLoad = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average',
    'if ($null -eq $cpuLoad) { $cpuLoad = 0 }',
    '$cim = @{}',
    'Get-CimInstance Win32_Process -Filter "Name=\'python.exe\' OR Name=\'SC2_x64.exe\' OR Name=\'powershell.exe\' OR Name=\'pwsh.exe\' OR Name=\'node.exe\'" | ForEach-Object { $cim[[int]$_.ProcessId] = [string]$_.CommandLine }',
    '$allProcs = @(Get-Process)',
    '$top = @($allProcs | Sort-Object WorkingSet64 -Descending | Select-Object -First 28)',
    '$exp = @($allProcs | Where-Object { $_.ProcessName -match "^(python|SC2_x64)$" })',
    '$seen = @{}',
    '$merged = @()',
    'foreach ($p in ($exp + $top)) { if (-not $seen.ContainsKey($p.Id)) { $seen[$p.Id] = $true; $merged += $p } }',
    '$procs = @($merged | ForEach-Object {',
    '  $p = $_',
    '  $cl = if ($cim.ContainsKey($p.Id)) { $cim[$p.Id] } else { "" }',
    '  $el = ""',
    '  try { $ts = (Get-Date) - $p.StartTime; $el = ("{0:00}:{1:00}:{2:00}" -f [int]$ts.TotalHours, $ts.Minutes, $ts.Seconds) } catch {}',
    '  [PSCustomObject]@{ pid = $p.Id; name = $p.ProcessName; ws_mb = [math]::Round($p.WorkingSet64 / 1MB, 1); cpu_s = [math]::Round(($p.CPU + 0), 1); elapsed = $el; cmd = $cl }',
    '})',
    '@{ cpu_pct = [math]::Round([double]$cpuLoad, 1); procs = $procs } | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');

  const [gpuCsv, appsCsv, psOut] = await Promise.all([
    execFileStdout('nvidia-smi', ['--query-gpu=index,name,memory.used,memory.free,memory.total,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], 5000),
    execFileStdout('nvidia-smi', ['--query-compute-apps=gpu_uuid,pid,process_name,used_gpu_memory', '--format=csv,noheader,nounits'], 5000),
    execFileStdout('powershell', ['-NoProfile', '-Command', psScript], 7000),
  ]);
  const gpuUuidCsv = gpuCsv
    ? await execFileStdout('nvidia-smi', ['--query-gpu=index,uuid', '--format=csv,noheader'], 4000)
    : '';

  let cpuPctTotal = 0;
  let winProcs: { pid: number; name: string; ws_mb: number; cpu_s: number; elapsed: string; cmd: string }[] = [];
  if (psOut.trim()) {
    try {
      const parsed = JSON.parse(psOut.trim()) as {
        cpu_pct?: number;
        procs?: { pid?: number; name?: string; ws_mb?: number; cpu_s?: number; elapsed?: string; cmd?: string }[];
      };
      cpuPctTotal = Number(parsed.cpu_pct ?? 0);
      if (Array.isArray(parsed.procs)) {
        winProcs = parsed.procs.map((p) => ({
          pid: Number(p.pid ?? 0),
          name: String(p.name ?? ''),
          ws_mb: Number(p.ws_mb ?? 0),
          cpu_s: Number(p.cpu_s ?? 0),
          elapsed: String(p.elapsed ?? ''),
          cmd: String(p.cmd ?? ''),
        }));
      }
    } catch {
      // keep safe defaults
    }
  }

  const procByPid = new Map(winProcs.map((p) => [p.pid, p]));
  const alivePids = new Set(winProcs.map((p) => p.pid));

  const uuidToIdx = new Map<string, number>();
  for (const ln of gpuUuidCsv.split(/\r?\n/)) {
    const parts = ln.split(',').map((s) => s.trim());
    if (parts.length >= 2 && /^\d+$/.test(parts[0])) uuidToIdx.set(parts[1], Number(parts[0]));
  }
  const appsByGpu = new Map<number, GpuProcessItem[]>();
  const guiAppsCountByGpu = new Map<number, number>();
  const isComputeGpuProc = (procName: string, cmd: string): boolean => {
    const s = `${procName} ${cmd}`;
    return /python|SC2_x64|ollama|llama|torch|comfy|cuda/i.test(s);
  };
  for (const ln of appsCsv.split(/\r?\n/)) {
    const parts = ln.split(',').map((s) => s.trim());
    if (parts.length < 4) continue;
    const gIdx = uuidToIdx.get(parts[0]) ?? 0;
    const pid = Number(parts[1]);
    const procName = parts[2] || '';
    const vram = Number(parts[3]);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const pinfo = procByPid.get(pid);
    const fullName = pinfo?.name || procName;
    const fullCmd = pinfo?.cmd || procName;
    // On Windows WDDM, nvidia-smi --query-compute-apps also lists desktop GUI / browser / Explorer apps;
    // keep only real compute/experiment processes in self_procs & process table, and track GUI apps separately.
    if (!isComputeGpuProc(fullName, fullCmd)) {
      guiAppsCountByGpu.set(gIdx, (guiAppsCountByGpu.get(gIdx) ?? 0) + 1);
      continue;
    }
    const list = appsByGpu.get(gIdx) ?? [];
    list.push({
      pid,
      user: selfUser,
      is_self: true,
      vram_mib: Number.isFinite(vram) ? Math.round(vram) : 0,
      cpu_pct: 0,
      elapsed: pinfo?.elapsed ?? '',
      tag: tagLocalProcess(fullName, fullCmd),
      cmd: (pinfo?.cmd || fullName || `PID ${pid}`).slice(0, 180),
    });
    appsByGpu.set(gIdx, list);
  }

  const gpus: GpuLiveCard[] = [];
  for (const ln of gpuCsv.split(/\r?\n/)) {
    const parts = ln.split(',').map((s) => s.trim());
    if (parts.length < 7 || !/^\d+$/.test(parts[0])) continue;
    const idx = Number(parts[0]);
    const used = Math.round(Number(parts[2]) || 0);
    const free = Math.round(Number(parts[3]) || 0);
    const tot = Math.round(Number(parts[4]) || 0);
    const util = Math.round(Number(parts[5]) || 0);
    const temp = Number.isFinite(Number(parts[6])) ? Math.round(Number(parts[6])) : null;
    const procs = appsByGpu.get(idx) ?? [];
    const guiCnt = guiAppsCountByGpu.get(idx) ?? 0;
    const usable = free >= 1500 ? (procs.length === 0 && used < 500 && util <= 10 ? 'idle' : 'own_usable') : 'busy';
    gpus.push({
      index: idx,
      name: parts[1] || 'Local GPU',
      used_mib: used,
      free_mib: free,
      total_mib: tot,
      util_pct: util,
      temp_c: temp,
      self_procs: procs.length,
      other_procs: 0,
      other_users: [],
      usability: usable,
      shared_approved: true,
      usability_reason: usable === 'idle'
        ? `本机独享空闲 · 余 ${(free / 1024).toFixed(1)} GiB`
        : usable === 'own_usable'
          ? `本机独享可用 (${procs.length} 实验/算力进程${guiCnt > 0 ? `，另含 ${guiCnt} 桌面 GUI` : ''}) · 余 ${(free / 1024).toFixed(1)} GiB · 算力 ${util}%`
          : `本机显存余量偏低 (${(free / 1024).toFixed(1)} GiB)`,
      processes: procs,
    });
  }

  // Active local sessions: existing windows_night_status.json + WNC tracked local sessions
  const activeSessions: string[] = [];
  const wnRaw = readJsonSafe<{ pid?: number; updated?: string; running?: { batch?: string; key?: string }[] }>(
    join(sc2baRoot, 'hrl_v2', 'runs', 'v18_codebook_ops_ablation', 'windows_night_status.json'),
  );
  if (wnRaw?.pid && wnRaw.updated && (Date.now() - Date.parse(wnRaw.updated)) < 10 * 60 * 1000) {
    const runCnt = Array.isArray(wnRaw.running) ? wnRaw.running.length : 0;
    activeSessions.push(`win_night_queue:PID${wnRaw.pid} (${runCnt}跑)`);
  }
  const tracked = readLocalTrackedSessions(sc2baRoot);
  const stillAlive: LocalTrackedSession[] = [];
  for (const s of tracked) {
    let alive = alivePids.has(s.pid);
    if (!alive && s.pid > 0) {
      try {
        process.kill(s.pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }
    if (alive) {
      stillAlive.push(s);
      activeSessions.push(`${s.session}:PID${s.pid}`);
    }
  }
  if (stillAlive.length !== tracked.length) {
    writeLocalTrackedSessions(sc2baRoot, stillAlive);
  }

  // Compute local batch queue summaries directly from local boards
  const localQueueBatches: DistributedBatchId[] = [
    'v29_ab_no_engage_full19',
    'v28_scheme2_pk',
    'v27_v23r_anneal_tail',
    'v26_baselines_fair_parity',
    'v25_dyim_targeted_scale',
    'v24_dyim_extra3seeds',
    'v23_underbudget_resume_3x',
    'v23_underbudget_scratch_3x',
    'v22_codebook_cap_and_gate',
    'v21_locked_pk',
    'v20_gentle_anneal',
    'v19_fixed_capacity',
    'v18_codebook_ops_ablation',
    'v17_custom_formations',
    'v16_pymarl_baselines',
    'v15_anneal_eval',
    'v14_dyim_v3',
  ];
  const batchQueues: Record<string, BatchQueueCounts> = {};
  for (const bid of localQueueBatches) {
    const cached = versionSummaryCache.get(bid);
    const snap = cached && cached.expiresAt > Date.now()
      ? cached.summary
      : (() => {
          const b = readSingleDistributedBoard(bid);
          return { completed: b.counts.completed, running: b.counts.running, queued: b.counts.queued, total: b.counts.total };
        })();
    batchQueues[bid] = {
      ready_idle: snap.queued,
      running: snap.running,
      completed: snap.completed,
      total: snap.total,
    };
  }

  const relevantProcs = winProcs
    .filter((p) => /python|SC2_x64|node|powershell|pwsh/i.test(p.name) || p.ws_mb >= 250)
    .slice(0, 20);
  const topProcesses: CpuProcessItem[] = relevantProcs.map((p) => ({
    pid: p.pid,
    user: selfUser,
    is_self: true,
    cpu_pct: Math.round(cpuPctTotal / Math.max(1, relevantProcs.length)),
    mem_gib: Math.round((p.ws_mb / 1024) * 100) / 100,
    elapsed: p.elapsed || '—',
    tag: tagLocalProcess(p.name, p.cmd),
    cmd: (p.cmd || p.name).slice(0, 180),
  }));

  const loadRatio = Math.round((cpuPctTotal / 100) * 1000) / 1000;
  const load1 = Math.round(loadRatio * cores * 100) / 100;
  const sc2Count = winProcs.filter((p) => /SC2_x64/i.test(p.name)).length;
  const pyCount = winProcs.filter((p) => /python/i.test(p.name)).length;
  const totalProcMem = Math.round((Math.max(0, memTotalGib - memFreeGib)) * 10) / 10;

  const telemetry: ServerLiveTelemetry = {
    server_id: 'local',
    self_user: selfUser,
    checked_at: new Date().toISOString(),
    batch_queues: batchQueues,
    cpu: {
      cores,
      load1,
      load5: load1,
      load15: load1,
      load_ratio: loadRatio,
      mem_free_gib: memFreeGib,
      mem_total_gib: memTotalGib,
      by_user: [
        {
          user: `${selfUser} (SC2×${sc2Count} · Py×${pyCount})`,
          is_self: true,
          procs: sc2Count + pyCount,
          cpu_pct: Math.round(cpuPctTotal),
          mem_gib: totalProcMem,
        },
      ],
      top_processes: topProcesses,
      tmux_sessions: activeSessions,
    },
    gpus,
  };

  recordPerfFromTelemetry(telemetry, sampleSource);
  const perfHistory = readServerPerfHistory('local', historyHours);
  return {
    telemetry,
    policy,
    recent_decisions: [],
    perf_history: perfHistory,
  };
}

export async function probeServerLiveTelemetry(
  serverId: 'gpu' | 'cpu' | 'local' = 'gpu',
  policyInput?: V15DispatchPolicy,
  sampleSource: PerfSampleSource = 'hot',
  historyHours: number = 12,
): Promise<{
  telemetry: ServerLiveTelemetry;
  policy: V15DispatchPolicy;
  recent_decisions: V15SchedulerDecision[];
  perf_history: ServerPerfHistoryPayload;
}> {
  if (serverId === 'local') {
    return probeLocalHostTelemetry(policyInput, sampleSource, historyHours);
  }
  if (isServerSkipped(serverId)) {
    const policy = policyInput ?? readV15DispatchPolicy();
    const reason = serverSkipReason(serverId) ?? `${serverId.toUpperCase()} 服务器已在 Web 端勾选屏蔽，已跳过 SSH 探测。`;
    const telemetry: ServerLiveTelemetry = {
      server_id: serverId,
      self_user: 'skipped',
      checked_at: new Date().toISOString(),
      skipped: true,
      skip_reason: reason,
      cpu: {
        cores: 0,
        load1: 0,
        load5: 0,
        load15: 0,
        load_ratio: 0,
        mem_free_gib: 0,
        mem_total_gib: 0,
        by_user: [],
        top_processes: [],
        tmux_sessions: [],
      },
      gpus: [],
    };
    const perf_history = readServerPerfHistory(serverId, historyHours);
    return { telemetry, policy, recent_decisions: readV15RecentDecisions(16), perf_history };
  }
  const resolved = resolveSshTarget(serverId);
  if (!resolved) throw new Error(`未找到已注册的 ${serverId.toUpperCase()} 服务器 SSH 配置。`);

  const script = [
    'import getpass, json, os, pwd, re, subprocess',
    'from datetime import datetime, timezone',
    'self_user = getpass.getuser()',
    'cores = max(1, os.cpu_count() or 1)',
    'try:',
    '    l1, l5, l15 = os.getloadavg()',
    'except Exception:',
    '    l1 = l5 = l15 = 0.0',
    'mem_free = mem_tot = 0.0',
    'try:',
    '    for ln in open("/proc/meminfo", encoding="utf-8"):',
    '        if ln.startswith("MemTotal:"): mem_tot = int(ln.split()[1]) / 1048576.0',
    '        elif ln.startswith("MemAvailable:"): mem_free = int(ln.split()[1]) / 1048576.0',
    'except Exception:',
    '    pass',
    'def tag_cmd(cmd):',
    '    if "cpu_auto_dispatcher" in cmd:',
    '        return "CPU 自动调度守护 (SCHED_IDLE)"',
    '    if "gpu_auto_dispatcher" in cmd:',
    '        return "GPU 自动调度/接力守护"',
    '    if "v29_ab_no_engage_full19" in cmd or "v29_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v29-noE补齐 " + (m.group(1) if m else "runner")',
    '    if "v28_scheme2_pk" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v28对称PK " + (m.group(1) if m else "runner")',
    '    if "v27_v23r_anneal_tail" in cmd or "v27_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v27退火补齐 " + (m.group(1) if m else "runner")',
    '    if "v26_baselines_fair_parity" in cmd or "v26_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v26基线对齐 " + (m.group(1) if m else "runner")',
    '    if "v25_dyim_targeted_scale" in cmd or "v25_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v25定向扩训 " + (m.group(1) if m else "runner")',
    '    if "v24_dyim_extra3seeds" in cmd or "v24_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v24扩3种 " + (m.group(1) if m else "runner")',
    '    if "v23_underbudget_resume_3x" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v23续训 " + (m.group(1) if m else "runner")',
    '    if "v23_underbudget_scratch_3x" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v23重训 " + (m.group(1) if m else "runner")',
    '    if "v22_codebook_cap_and_gate" in cmd:',
    '        return "v22 上限与门控"',
    '    if "v21_locked_pk" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v21-PK " + (m.group(1) if m else "runner")',
    '    if "v20_gentle_anneal" in cmd:',
    '        return "v20 温和退火"',
    '    if "v19_fixed_capacity" in cmd:',
    '        return "v19 固定容量"',
    '    if "v18_codebook_ops_ablation" in cmd:',
    '        return "v18 单算子消融"',
    '    if "v17_custom_formations" in cmd or "v17_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v17 " + (m.group(1) if m else "runner")',
    '    if "v16_pymarl_baselines" in cmd or "v16_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v16 " + (m.group(1) if m else "runner")',
    '    if "v15_anneal_eval" in cmd or "v15_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v15 " + (m.group(1) if m else "runner")',
    '    if "v14_dyim_v3" in cmd or "v14_distributed" in cmd:',
    '        m = re.search(r"arms/([^ ]+)", cmd)',
    '        return "v14 " + (m.group(1) if m else "runner")',
    '    if "SC2_x64" in cmd:',
    '        return "SC2_x64 仿真器"',
    '    if "jupyter" in cmd or "ipykernel" in cmd:',
    '        return "Jupyter / Notebook"',
    '    if "gpu_hold.py" in cmd:',
    '        return "WNC GPU 预占"',
    '    parts = cmd.split()',
    '    for tok in parts:',
    '        if tok.endswith(".py"):',
    '            return os.path.basename(tok)',
    '    return os.path.basename(parts[0]) if parts else "proc"',
    'ps_map = {}',
    'by_user = {}',
    'top_procs = []',
    'try:',
    '    ps_out = subprocess.check_output(["ps", "-eo", "pid=,user:32=,pcpu=,rss=,etime=,args="], text=True, timeout=8)',
    '    for ln in ps_out.splitlines():',
    '        m = re.match(r"^\\s*(\\d+)\\s+(\\S+)\\s+([\\d.]+)\\s+(\\d+)\\s+(\\S+)\\s+(.*)$", ln)',
    '        if not m: continue',
    '        pid, user, pcpu, rss_kb, etime, args = int(m.group(1)), m.group(2), float(m.group(3)), int(m.group(4)), m.group(5), m.group(6).strip()',
    '        mem_g = rss_kb / 1048576.0',
    '        ps_map[pid] = (user, pcpu, mem_g, etime, args)',
    '        if pcpu >= 1.0 or mem_g >= 0.5:',
    '            u = by_user.setdefault(user, {"user": user, "is_self": user == self_user, "procs": 0, "cpu_pct": 0.0, "mem_gib": 0.0})',
    '            u["procs"] += 1',
    '            u["cpu_pct"] += pcpu',
    '            u["mem_gib"] += mem_g',
    '        if pcpu >= 8.0:',
    '            top_procs.append({"pid": pid, "user": user, "is_self": user == self_user, "cpu_pct": round(pcpu, 1), "mem_gib": round(mem_g, 2), "elapsed": etime, "tag": tag_cmd(args), "cmd": args[:220]})',
    'except Exception:',
    '    pass',
    'by_user_list = sorted(by_user.values(), key=lambda x: x["cpu_pct"], reverse=True)[:10]',
    'for u in by_user_list:',
    '    u["cpu_pct"] = round(u["cpu_pct"], 1)',
    '    u["mem_gib"] = round(u["mem_gib"], 2)',
    'top_procs.sort(key=lambda x: x["cpu_pct"], reverse=True)',
    'top_procs = top_procs[:14]',
    'tmux_list = []',
    'try:',
    '    tmux_list = [ln.split(":")[0].strip() for ln in subprocess.check_output(["tmux", "ls"], text=True, stderr=subprocess.DEVNULL, timeout=4).splitlines() if ln.strip()]',
    'except Exception:',
    '    pass',
    'gpus = []',
    'uuid_map = {}',
    'try:',
    '    g_out = subprocess.check_output(["nvidia-smi", "--query-gpu=index,uuid,name,memory.used,memory.free,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"], text=True, timeout=6)',
    '    for ln in g_out.strip().splitlines():',
    '        p = [x.strip() for x in ln.split(",")]',
    '        if len(p) < 8: continue',
    '        idx = int(p[0])',
    '        uuid_map[p[1]] = idx',
    '        gpus.append({"index": idx, "name": p[2], "used_mib": int(float(p[3])), "free_mib": int(float(p[4])), "total_mib": int(float(p[5])), "util_pct": float(p[6]), "temp_c": int(float(p[7])) if p[7].replace(".","",1).isdigit() else None, "self_procs": 0, "other_procs": 0, "other_users": [], "processes": []})',
    '    g_by_idx = {g["index"]: g for g in gpus}',
    '    a_out = subprocess.check_output(["nvidia-smi", "--query-compute-apps=gpu_uuid,pid,used_gpu_memory,process_name", "--format=csv,noheader,nounits"], text=True, timeout=6)',
    '    for ln in a_out.strip().splitlines():',
    '        if not ln.strip(): continue',
    '        p = [x.strip() for x in ln.split(",", 3)]',
    '        if len(p) < 3: continue',
    '        gidx = uuid_map.get(p[0])',
    '        if gidx is None or gidx not in g_by_idx: continue',
    '        pid = int(p[1])',
    '        vram = int(float(p[2])) if p[2].replace(".","",1).isdigit() else 0',
    '        pname = p[3] if len(p) > 3 else ""',
    '        if pid in ps_map:',
    '            user, pcpu, _mg, etime, cmd = ps_map[pid]',
    '        else:',
    '            try:',
    '                user = pwd.getpwuid(os.stat(f"/proc/{pid}").st_uid).pw_name',
    '                cmd = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\\x00", b" ").decode("utf-8", "replace").strip()',
    '            except Exception:',
    '                user, cmd = "unknown", pname',
    '            pcpu, etime = 0.0, "?"',
    '        is_self = (user == self_user)',
    '        g = g_by_idx[gidx]',
    '        if is_self: g["self_procs"] += 1',
    '        else:',
    '            g["other_procs"] += 1',
    '            if user not in g["other_users"]: g["other_users"].append(user)',
    '        g["processes"].append({"pid": pid, "user": user, "is_self": is_self, "vram_mib": vram, "cpu_pct": round(pcpu, 1), "elapsed": etime, "tag": tag_cmd(cmd or pname), "cmd": (cmd or pname)[:220]})',
    '    for g in gpus:',
    '        g["processes"].sort(key=lambda x: (x["is_self"], -x["vram_mib"]))',
    'except Exception:',
    '    pass',
    'remote_policy = None',
    'for pp in ("/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/gpu_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v17_custom_formations/v17_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v16_pymarl_baselines/v16_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v15_anneal_eval/v15_dispatch_policy.json"):',
    '    if os.path.isfile(pp):',
    '        try:',
    '            remote_policy = json.load(open(pp, encoding="utf-8"))',
    '            break',
    '        except Exception: pass',
    'remote_hist_5m = {}',
    'try:',
    '    hp = "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/.gpu_util_history_5m.json"',
    '    if os.path.isfile(hp):',
    '        remote_hist_5m = json.load(open(hp, encoding="utf-8")).get("summary") or {}',
    'except Exception:',
    '    remote_hist_5m = {}',
    'remote_relay = []',
    'try:',
    '    rp = "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/.gpu_relay_queue.json"',
    '    if os.path.isfile(rp):',
    '        rq = json.load(open(rp, encoding="utf-8"))',
    '        remote_relay = rq.get("items") if isinstance(rq, dict) else (rq if isinstance(rq, list) else [])',
    'except Exception:',
    '    remote_relay = []',
    'remote_decisions = []',
    'for dp in ("/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/gpu_scheduler_decisions.jsonl", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v17_custom_formations/v17_scheduler_decisions.jsonl", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v16_pymarl_baselines/v16_scheduler_decisions.jsonl", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v15_anneal_eval/v15_scheduler_decisions.jsonl"):',
    '    if os.path.isfile(dp):',
    '        try:',
    '            for ln in open(dp, encoding="utf-8").read().splitlines()[-12:]:',
    '                if ln.strip(): remote_decisions.append(json.loads(ln))',
    '        except Exception: pass',
    'remote_decisions.sort(key=lambda x: str(x.get("ts", "")))',
    'remote_decisions = remote_decisions[-16:]',
    'v15_queue = None',
    'batch_queues = {}',
    'import time as _tm',
    'now_ts = _tm.time()',
    'def scan_batch_queue(b_id, mf_name, parent_arms=None, allowed_methods=None, required_host=None):',
    '    b_root = f"/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/{b_id}"',
    '    mp_p = os.path.join(b_root, mf_name)',
    '    if not os.path.isfile(mp_p): return None',
    '    try:',
    '        mdata = json.load(open(mp_p, encoding="utf-8"))',
    '        groups = list(mdata.get("groups", []))',
    '        if not groups and isinstance(mdata.get("arms"), list):',
    '            for a in mdata["arms"]:',
    '                if required_host and a.get("assigned_host") and a.get("assigned_host") not in (required_host, "any"):',
    '                    continue',
    '                parts = str(a.get("key", "")).split("/")',
    '                if len(parts) >= 4:',
    '                    groups.append({"scenario": parts[0], "regime": parts[1], "methods": [parts[2]], "seed": parts[3].replace("seed_", "")})',
    '        if b_id == "v14_dyim_v3":',
    '            ext_p = os.path.join(b_root, "v14_ext_queue_manifest.json")',
    '            if os.path.isfile(ext_p):',
    '                seen = set()',
    '                for g in groups:',
    '                    for m in g.get("methods", []): seen.add(f"{g.get(\'scenario\')}/{g.get(\'regime\')}/{m}/seed_{g.get(\'seed\')}")',
    '                for g in json.load(open(ext_p, encoding="utf-8")).get("groups", []):',
    '                    fm = [m for m in g.get("methods", []) if f"{g.get(\'scenario\')}/{g.get(\'regime\')}/{m}/seed_{g.get(\'seed\')}" not in seen]',
    '                    if fm: groups.append({**g, "methods": fm})',
    '        arms_d = os.path.join(b_root, "arms")',
    '        q_done = q_run = q_ready = q_tot = q_parent = 0',
    '        p01_tot = p01_done = 0',
    '        if b_id == "v17_custom_formations":',
    '            for g in groups:',
    '                prio = int(g.get("priority", (g.get("spec") or {}).get("priority", 1)))',
    '                if prio <= 1:',
    '                    methods = g.get("methods") or ([g["spec"]["method"]] if isinstance(g.get("spec"), dict) and "method" in g["spec"] else [])',
    '                    sc = g.get("scenario") or (g.get("spec") or {}).get("scenario", "")',
    '                    rg = g.get("regime") or (g.get("spec") or {}).get("regime", "")',
    '                    sd = g.get("seed") or (g.get("spec") or {}).get("seed", 101)',
    '                    for m in methods:',
    '                        p01_tot += 1',
    '                        if os.path.isfile(os.path.join(arms_d, sc, rg, m, f"seed_{sd}", "done.json")): p01_done += 1',
    '        v17_p2_unlocked = (b_id != "v17_custom_formations") or (p01_tot == 0) or ((p01_tot - p01_done) <= int(p01_tot * float(mdata.get("p2_unlock_remaining_frac", 0.05)) + 1e-9))',
    '        for g in groups:',
    '            prio = int(g.get("priority", (g.get("spec") or {}).get("priority", 1)))',
    '            methods = g.get("methods") or ([g["spec"]["method"]] if isinstance(g.get("spec"), dict) and "method" in g["spec"] else [])',
    '            sc = g.get("scenario") or (g.get("spec") or {}).get("scenario", "")',
    '            rg = g.get("regime") or (g.get("spec") or {}).get("regime", "")',
    '            sd = g.get("seed") or (g.get("spec") or {}).get("seed", 101)',
    '            for m in methods:',
    '                if allowed_methods is not None and m not in allowed_methods:',
    '                    continue',
    '                q_tot += 1',
    '                rel = os.path.join(sc, rg, m, f"seed_{sd}")',
    '                ad = os.path.join(arms_d, rel)',
    '                if os.path.isfile(os.path.join(ad, "done.json")):',
    '                    q_done += 1',
    '                    q_parent += 1',
    '                    continue',
    '                if b_id == "v17_custom_formations" and prio >= 2 and not v17_p2_unlocked:',
    '                    continue',
    '                if parent_arms is not None and not os.path.isfile(os.path.join(parent_arms, rel, "done.json")):',
    '                    continue',
    '                q_parent += 1',
    '                is_run = False',
    '                st_p = os.path.join(ad, "status.json")',
    '                if os.path.isfile(st_p):',
    '                    try:',
    '                        if json.load(open(st_p, encoding="utf-8")).get("state") == "running" and (now_ts - os.path.getmtime(st_p)) < 14400:',
    '                            is_run = True',
    '                    except Exception: pass',
    '                lk_p = os.path.join(ad, ".claim.lock")',
    '                if not is_run and os.path.isfile(lk_p) and (now_ts - os.path.getmtime(lk_p)) < 14400:',
    '                    is_run = True',
    '                if is_run: q_run += 1',
    '                else: q_ready += 1',
    '        return {"ready_idle": q_ready, "running": q_run, "completed": q_done, "total": q_tot, "parent_done": q_parent}',
    '    except Exception:',
    '        return None',
    `q29 = scan_batch_queue("v29_ab_no_engage_full19", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q29: batch_queues["v29_ab_no_engage_full19"] = {k: q29[k] for k in ("ready_idle", "running", "completed", "total")}',
    `q28 = scan_batch_queue("v28_scheme2_pk", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q28: batch_queues["v28_scheme2_pk"] = {k: q28[k] for k in ("ready_idle", "running", "completed", "total")}',
    `q27 = scan_batch_queue("v27_v23r_anneal_tail", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q27: batch_queues["v27_v23r_anneal_tail"] = {k: q27[k] for k in ("ready_idle", "running", "completed", "total")}',
    `q26 = scan_batch_queue("v26_baselines_fair_parity", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q26: batch_queues["v26_baselines_fair_parity"] = {k: q26[k] for k in ("ready_idle", "running", "completed", "total")}',
    `q25 = scan_batch_queue("v25_dyim_targeted_scale", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q25: batch_queues["v25_dyim_targeted_scale"] = {k: q25[k] for k in ("ready_idle", "running", "completed", "total")}',
    `q24 = scan_batch_queue("v24_dyim_extra3seeds", "manifest.json", None, None, ${JSON.stringify(serverId)})`,
    'if q24: batch_queues["v24_dyim_extra3seeds"] = {k: q24[k] for k in ("ready_idle", "running", "completed", "total")}',
    `v23_allowed = ${serverId === 'gpu' ? '{"dyim-v3", "onpolicy-mappo"}' : '{"pymarl-qmix", "pymarl-vdn", "pymarl-iql", "pymarl-qtran", "pymarl-coma"}'}`,
    'q23r = scan_batch_queue("v23_underbudget_resume_3x", "manifest.json", None, v23_allowed)',
    'if q23r: batch_queues["v23_underbudget_resume_3x"] = {k: q23r[k] for k in ("ready_idle", "running", "completed", "total")}',
    'q23s = scan_batch_queue("v23_underbudget_scratch_3x", "manifest.json", None, v23_allowed)',
    'if q23s: batch_queues["v23_underbudget_scratch_3x"] = {k: q23s[k] for k in ("ready_idle", "running", "completed", "total")}',
    'q21 = scan_batch_queue("v21_locked_pk", "v21_queue_manifest.json", None)',
    'if q21: batch_queues["v21_locked_pk"] = {k: q21[k] for k in ("ready_idle", "running", "completed", "total")}',
    'q17 = scan_batch_queue("v17_custom_formations", "v17_queue_manifest.json", None)',
    'if q17: batch_queues["v17_custom_formations"] = {k: q17[k] for k in ("ready_idle", "running", "completed", "total")}',
    'q16 = scan_batch_queue("v16_pymarl_baselines", "v16_queue_manifest.json", None)',
    'if q16: batch_queues["v16_pymarl_baselines"] = {k: q16[k] for k in ("ready_idle", "running", "completed", "total")}',
    'q15 = scan_batch_queue("v15_anneal_eval", "v15_queue_manifest.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v14_dyim_v3/arms")',
    'if q15:',
    '    batch_queues["v15_anneal_eval"] = {k: q15[k] for k in ("ready_idle", "running", "completed", "total")}',
    '    v15_queue = {"ready_idle": q15["ready_idle"], "running": q15["running"], "completed": q15["completed"], "v14_done": q15["parent_done"]}',
    'q14 = scan_batch_queue("v14_dyim_v3", "v14_queue_manifest.json", None)',
    'if q14: batch_queues["v14_dyim_v3"] = {k: q14[k] for k in ("ready_idle", "running", "completed", "total")}',
    'print(json.dumps({"self_user": self_user, "checked_at": datetime.now(timezone.utc).isoformat(), "v15_queue": v15_queue, "batch_queues": batch_queues, "cpu": {"cores": cores, "load1": round(l1, 2), "load5": round(l5, 2), "load15": round(l15, 2), "load_ratio": round(l1 / cores, 3), "mem_free_gib": round(mem_free, 1), "mem_total_gib": round(mem_tot, 1), "by_user": by_user_list, "top_processes": top_procs, "tmux_sessions": tmux_list}, "gpus": gpus, "remote_policy": remote_policy, "remote_hist_5m": remote_hist_5m, "remote_relay": remote_relay, "remote_decisions": list(reversed(remote_decisions))}, ensure_ascii=False))',
    '',
  ].join('\n');

  let rawBuf: Buffer;
  try {
    rawBuf = resolved.kind === 'password'
      ? await passwordSshBuffer(resolved.server, 'python3 -', script, { timeoutMs: 25_000, maxBytes: 4 * 1024 * 1024 })
      : await runCliSshBuffer(resolved.sshArgs, resolved.target, 'python3 -', script, serverId);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    recordServerFailure(serverId, errMsg, { critical: isCriticalFaultMessage(errMsg), minGapMs: 15_000 });
    throw err;
  }

  const rawText = rawBuf.toString('utf8').trim();
  const lastJsonLine = rawText.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '{}';
  const parsed = JSON.parse(lastJsonLine) as {
    self_user?: string;
    checked_at?: string;
    v15_queue?: ServerLiveTelemetry['v15_queue'];
    batch_queues?: Record<string, BatchQueueCounts>;
    cpu?: ServerLiveTelemetry['cpu'];
    gpus?: Omit<GpuLiveCard, 'usability' | 'shared_approved' | 'usability_reason'>[];
    remote_policy?: Record<string, unknown> | null;
    remote_hist_5m?: Record<string, { max_util_5m?: number | null; avg_util_5m?: number | null; samples?: number; max_arm_progress_pct?: number | null }>;
    remote_relay?: GpuRelayJob[];
    remote_decisions?: V15SchedulerDecision[];
  };

  const policy = policyInput ?? (parsed.remote_policy ? normalizeV15Policy(parsed.remote_policy) : readV15DispatchPolicy());
  if (parsed.remote_policy) {
    try {
      const lp = v15LocalPolicyPath();
      mkdirSync(join(lp, '..'), { recursive: true });
      writeFileSync(lp, JSON.stringify(policy, null, 2) + '\n', 'utf8');
    } catch {
      // ignore local cache write issue
    }
  }

  // Fallback 5-minute window stats from local SQLite perf history if remote daemon has not populated yet
  const localWinCutoff = Date.now() - policy.util_window_minutes * 60_000;
  const localRecent = readServerPerfHistory(serverId, 0.5).samples.filter((s) => s.ts_ms >= localWinCutoff);
  const relayQueue: GpuRelayJob[] = Array.isArray(parsed.remote_relay) ? parsed.remote_relay : [];

  const gpus: GpuLiveCard[] = (parsed.gpus ?? []).map((g) => {
    const rHist = parsed.remote_hist_5m?.[String(g.index)];
    let h5 = rHist;
    if (!h5 && localRecent.length > 0) {
      const pts = localRecent.map((s) => s.gpus.find((p) => p.index === g.index)?.util_pct).filter((v): v is number => typeof v === 'number');
      if (pts.length > 0) {
        const all = [...pts, g.util_pct];
        h5 = {
          max_util_5m: Math.max(...all),
          avg_util_5m: all.reduce((a, b) => a + b, 0) / all.length,
          samples: all.length,
        };
      }
    }
    const cardRelays = relayQueue.filter((r) => Number(r.gpu_index) === g.index && r.state !== 'handed_off');
    return {
      ...g,
      ...classifyGpuUsability(g, policy, h5, cardRelays),
    };
  });

  const telemetry: ServerLiveTelemetry = {
    server_id: serverId,
    self_user: parsed.self_user ?? 'unknown',
    checked_at: parsed.checked_at ?? new Date().toISOString(),
    ...(parsed.v15_queue ? { v15_queue: parsed.v15_queue } : {}),
    ...(parsed.batch_queues ? { batch_queues: parsed.batch_queues } : {}),
    cpu: parsed.cpu ?? {
      cores: 1, load1: 0, load5: 0, load15: 0, load_ratio: 0,
      mem_free_gib: 0, mem_total_gib: 0, by_user: [], top_processes: [], tmux_sessions: [],
    },
    gpus,
    relay_queue: relayQueue,
  };
  try {
    recordPerfFromTelemetry(telemetry, sampleSource);
  } catch {
    // non-blocking performance history recording
  }
  if (serverId === 'gpu' && gpus.length === 0) {
    recordServerFailure(serverId, 'GPU 透视未读取到任何显卡（nvidia-smi 异常或无可用卡）', { critical: true });
  } else {
    recordServerHealthy(serverId);
  }
  const perf_history = readServerPerfHistory(serverId, historyHours);
  const recentDecisions = parsed.remote_decisions?.length ? parsed.remote_decisions : readV15RecentDecisions(16);
  return { telemetry, policy, recent_decisions: recentDecisions, perf_history };
}

export async function saveAndPushGlobalDispatchPolicy(
  input: Record<string, unknown>,
): Promise<{ ok: true; policy: V15DispatchPolicy; pushed_remote: boolean; remote_error?: string }> {
  const current = readV15DispatchPolicy();
  const next: V15DispatchPolicy = {
    ...normalizeV15Policy(input, current),
    updated_at: new Date().toISOString(),
    updated_by: 'wnc-console',
  };
  const localPath = v15LocalPolicyPath();
  mkdirSync(join(localPath, '..'), { recursive: true });
  writeFileSync(localPath, JSON.stringify(next, null, 2) + '\n', 'utf8');

  // Also mirror to local v15, v16 & v17 policy paths
  try {
    const roots = resolveHubRoots();
    const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
    for (const [bDir, pName] of [
      ['v15_anneal_eval', 'v15_dispatch_policy.json'],
      ['v16_pymarl_baselines', 'v16_dispatch_policy.json'],
      ['v17_custom_formations', 'v17_dispatch_policy.json'],
    ]) {
      const dstP = join(sc2baRoot, 'hrl_v2', 'runs', bDir, pName);
      mkdirSync(join(dstP, '..'), { recursive: true });
      writeFileSync(dstP, JSON.stringify(next, null, 2) + '\n', 'utf8');
    }
  } catch {
    // ignore local mirror error
  }

  const requestedSrv: 'gpu' | 'cpu' = input.server === 'cpu' ? 'cpu' : 'gpu';
  const targetSrv: 'gpu' | 'cpu' | null = !isServerSkipped(requestedSrv)
    ? requestedSrv
    : !isServerSkipped('cpu')
      ? 'cpu'
      : !isServerSkipped('gpu')
        ? 'gpu'
        : null;
  if (!targetSrv) {
    return { ok: true, policy: next, pushed_remote: false, remote_error: '远端服务器均已在 Web 端屏蔽，策略仅保存在本地。' };
  }
  const resolved = resolveSshTarget(targetSrv);
  if (!resolved) {
    return { ok: true, policy: next, pushed_remote: false, remote_error: '未找到服务器 SSH 配置，仅保存在本地。' };
  }
  const payloadB64 = Buffer.from(JSON.stringify(next, null, 2) + '\n', 'utf8').toString('base64');
  const script = [
    'import base64, os',
    `raw = base64.b64decode("${payloadB64}")`,
    'for p in ("/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/gpu_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v15_anneal_eval/v15_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v16_pymarl_baselines/v16_dispatch_policy.json", "/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v17_custom_formations/v17_dispatch_policy.json"):',
    '    os.makedirs(os.path.dirname(p), exist_ok=True)',
    '    tmp = p + ".tmp"',
    '    open(tmp, "wb").write(raw)',
    '    os.replace(tmp, p)',
    'print("OK")',
    '',
  ].join('\n');
  try {
    if (resolved.kind === 'password') {
      await passwordSshBuffer(resolved.server, 'python3 -', script, { timeoutMs: 25_000, maxBytes: 1024 * 1024 });
    } else {
      await runCliSshBuffer(resolved.sshArgs, resolved.target, 'python3 -', script, targetSrv);
    }
    return { ok: true, policy: next, pushed_remote: true };
  } catch (err) {
    return {
      ok: true,
      policy: next,
      pushed_remote: false,
      remote_error: err instanceof Error ? err.message : String(err),
    };
  }
}

export const saveAndPushV15DispatchPolicy = saveAndPushGlobalDispatchPolicy;

export async function launchGlobalAutoScheduler(
  batchInput?: unknown,
  _workersInput?: unknown,
  serverInput?: unknown,
): Promise<{ ok: true; session: string; batch_id: DistributedBatchId; already_running: boolean }> {
  const batchId = normalizeDistributedBatchId(batchInput ?? 'v24_dyim_extra3seeds');
  const targetSrv: 'gpu' | 'cpu' = serverInput === 'cpu' ? 'cpu' : 'gpu';
  if (isServerSkipped(targetSrv)) {
    throw new Error(`${targetSrv.toUpperCase()} 服务器已在 Web 端勾选屏蔽，已阻止启动远端自动调度。`);
  }
  const resolved = resolveSshTarget(targetSrv);
  if (!resolved) throw new Error(`未找到 ${targetSrv.toUpperCase()} 服务器 SSH 配置。`);
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';

  // GPU uses gpu_auto_dispatcher (5-min <80% + purple relay); CPU uses cpu_auto_dispatcher (SCHED_IDLE tiered rolling guard)
  const sess = targetSrv === 'gpu' ? 'gpu_auto_dispatch' : 'cpu_auto_dispatch';
  const daemonMod = targetSrv === 'gpu' ? 'hrl_v2.gpu_auto_dispatcher daemon --poll-s 15' : 'hrl_v2.cpu_auto_dispatcher daemon --poll-s 20';
  const rt = `${remoteBase}/hrl_v2/runs/_runtime/${sess}`;
  const cpuPolicyPatchLines = targetSrv === 'cpu'
    ? [
        'import json as _j, os as _os',
        `cp_p = "${remoteBase}/hrl_v2/runs/cpu_dispatch_policy.json"`,
        'cur_cp = _j.load(open(cp_p, encoding="utf-8")) if _os.path.isfile(cp_p) else {}',
        `cur_cp["mode"] = "auto"; cur_cp["active_batch"] = ${JSON.stringify(batchId)}`,
        '_os.makedirs(_os.path.dirname(cp_p), exist_ok=True)',
        'open(cp_p + ".tmp", "w", encoding="utf-8").write(_j.dumps(cur_cp, ensure_ascii=False, indent=2) + "\\n")',
        '_os.replace(cp_p + ".tmp", cp_p)',
      ]
    : [];
  const script = [
    'import subprocess',
    ...cpuPolicyPatchLines,
    `sess = "${sess}"`,
    'exists = subprocess.run(["tmux", "has-session", "-t", sess], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0',
    'if exists:',
    '    print("ALREADY")',
    'else:',
    `    cmd = "cd ${remoteBase} && mkdir -p ${rt}/home ${rt}/cache ${rt}/config ${rt}/data ${rt}/state ${rt}/mpl ${rt}/torch ${rt}/tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 HOME=${rt}/home XDG_CACHE_HOME=${rt}/cache XDG_CONFIG_HOME=${rt}/config XDG_DATA_HOME=${rt}/data XDG_STATE_HOME=${rt}/state MPLCONFIGDIR=${rt}/mpl TORCH_HOME=${rt}/torch TMPDIR=${rt}/tmp TEMP=${rt}/tmp TMP=${rt}/tmp ${targetSrv === 'cpu' ? "CUDA_VISIBLE_DEVICES='' " : ''}OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 ${remoteBase}/.venv/bin/python -m ${daemonMod} 2>&1 | tee -a ${remoteBase}/deployment-logs/${sess}.log"`,
    '    subprocess.run(["tmux", "new-session", "-d", "-s", sess, cmd], check=True)',
    '    print("STARTED")',
    '',
  ].join('\n');
  const rawBuf = resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, 'python3 -', script, { timeoutMs: 25_000, maxBytes: 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, 'python3 -', script, targetSrv);
  const txt = rawBuf.toString('utf8');
  return { ok: true, session: sess, batch_id: batchId, already_running: txt.includes('ALREADY') };
}

export async function stageGpuRelayJob(input: Record<string, unknown>): Promise<{ ok: true; staged: GpuRelayJob[] }> {
  if (isServerSkipped('gpu')) {
    throw new Error('GPU 服务器已在顶部屏蔽，无法预派发接力任务。');
  }
  const resolved = resolveSshTarget('gpu');
  if (!resolved) throw new Error('未找到 GPU 服务器 SSH 配置。');
  const batchId = normalizeDistributedBatchId(input.batch_id ?? 'v24_dyim_extra3seeds');
  const gpuIdx = Math.round(Number(input.gpu_index));
  if (!Number.isInteger(gpuIdx) || gpuIdx < 0 || gpuIdx > 15) throw new Error('请选择有效的 GPU 编号。');
  const count = Math.max(1, Math.min(4, Math.round(Number(input.count ?? 1) || 1)));
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const rt = `${remoteBase}/hrl_v2/runs/_runtime/relay_cli`;
  const cmd = `cd ${remoteBase} && mkdir -p ${rt}/tmp && PYTHONPATH=${remoteBase} TMPDIR=${rt}/tmp ${remoteBase}/.venv/bin/python -m hrl_v2.gpu_auto_dispatcher stage-relay --batch ${batchId} --gpu ${gpuIdx} --count ${count}`;
  const rawBuf = resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, cmd, '', { timeoutMs: 25_000, maxBytes: 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, cmd, '', 'gpu');
  const lastJson = rawBuf.toString('utf8').trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '{}';
  const parsed = JSON.parse(lastJson) as { ok?: boolean; staged?: GpuRelayJob[] };
  return { ok: true, staged: parsed.staged ?? [] };
}

export async function cancelGpuRelayJob(input: Record<string, unknown>): Promise<{ ok: true; cancelled: boolean; id: string }> {
  if (isServerSkipped('gpu')) {
    throw new Error('GPU 服务器已在顶部屏蔽，无法取消接力任务。');
  }
  const resolved = resolveSshTarget('gpu');
  if (!resolved) throw new Error('未找到 GPU 服务器 SSH 配置。');
  const relayId = String(input.id ?? '').trim();
  if (!/^relay_[0-9]+_[a-f0-9]+$/.test(relayId)) throw new Error('无效的接力任务 ID。');
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const rt = `${remoteBase}/hrl_v2/runs/_runtime/relay_cli`;
  const cmd = `cd ${remoteBase} && mkdir -p ${rt}/tmp && PYTHONPATH=${remoteBase} TMPDIR=${rt}/tmp ${remoteBase}/.venv/bin/python -m hrl_v2.gpu_auto_dispatcher cancel-relay --id ${relayId}`;
  const rawBuf = resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, cmd, '', { timeoutMs: 25_000, maxBytes: 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, cmd, '', 'gpu');
  const lastJson = rawBuf.toString('utf8').trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '{}';
  const parsed = JSON.parse(lastJson) as { ok?: boolean };
  return { ok: true, cancelled: Boolean(parsed.ok), id: relayId };
}

export async function launchV15AutoScheduler(workersInput?: unknown): Promise<{ ok: true; session: string; already_running: boolean }> {
  const res = await launchGlobalAutoScheduler('v15_anneal_eval', workersInput, 'gpu');
  return { ok: true, session: res.session, already_running: res.already_running };
}

export interface ManualDispatchCommandOptions {
  batchId: DistributedBatchId;
  serverId: 'gpu' | 'cpu';
  device: 'cuda' | 'cpu';
  gpuIndices: number[];
  count: number;
  concurrency: number;
  session: string;
  hostId: string;
  remoteBase?: string;
  skipQmixOnGpu?: boolean;
  politeGuard?: boolean;
}

export function buildManualDispatchCommand(opts: ManualDispatchCommandOptions): {
  runnerCmd: string;
  politeGuard: boolean;
} {
  const {
    batchId,
    serverId,
    device,
    gpuIndices,
    count,
    concurrency,
    session,
    hostId,
  } = opts;
  const remoteBase = opts.remoteBase ?? '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const dirFlag = serverId === 'cpu' ? 'backward' : 'forward';
  const politeGuard = serverId === 'cpu' && opts.politeGuard !== false;
  const guardScript = `${remoteBase}/deployment/cpu_polite_dispatch.py`;
  const devFlagsBase = device === 'cuda' ? `--device cuda --gpus ${gpuIndices.join(',')}` : '--device cpu';

  const makeDirectEnvPrefix = (remoteOut: string) => {
    const rt = `${remoteOut}/_runtime/${session}`;
    return `cd ${remoteBase} && mkdir -p ${rt}/home ${rt}/cache ${rt}/config ${rt}/data ${rt}/state ${rt}/mpl ${rt}/torch ${rt}/tmp ${remoteOut}/.tmp ${remoteBase}/deployment-logs && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 HOME=${rt}/home XDG_CACHE_HOME=${rt}/cache XDG_CONFIG_HOME=${rt}/config XDG_DATA_HOME=${rt}/data XDG_STATE_HOME=${rt}/state MPLCONFIGDIR=${rt}/mpl TORCH_HOME=${rt}/torch TMPDIR=${rt}/tmp TEMP=${rt}/tmp TMP=${rt}/tmp ${device === 'cpu' ? "CUDA_VISIBLE_DEVICES='' " : ''}OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True,max_split_size_mb:128`;
  };

  const makePoliteEnvPrefix = (remoteOut: string) => {
    const rt = `${remoteOut}/_runtime/${session}`;
    return `cd ${remoteBase} && mkdir -p ${rt}/home ${rt}/cache ${rt}/config ${rt}/data ${rt}/state ${rt}/mpl ${rt}/torch ${rt}/tmp ${remoteBase}/deployment-logs ${remoteBase}/deployment && PYTHONPATH=${remoteBase} SC2PATH=${remoteBase}/.sc2 HOME=${rt}/home XDG_CACHE_HOME=${rt}/cache XDG_CONFIG_HOME=${rt}/config XDG_DATA_HOME=${rt}/data XDG_STATE_HOME=${rt}/state MPLCONFIGDIR=${rt}/mpl TORCH_HOME=${rt}/torch TMPDIR=${rt}/tmp TEMP=${rt}/tmp TMP=${rt}/tmp CUDA_VISIBLE_DEVICES='' OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUTF8=1 PYTHONUNBUFFERED=1`;
  };

  let runnerCmd = '';
  if (batchId === 'v21_locked_pk') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v21_locked_pk`;
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v21_locked_pk run --direction ${dirFlag} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --host-id ${hostId} --out-root ${remoteOut} --wnc-url ''`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v29_ab_no_engage_full19') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v29_ab_no_engage_full19`;
    const v29Dir = serverId === 'gpu' ? 'forward' : 'backward';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v29_distributed run --direction ${v29Dir} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 3.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v28_scheme2_pk') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v28_scheme2_pk`;
    const v28Dir = serverId === 'gpu' ? 'forward' : 'backward';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v28_scheme2_pk run --direction ${v28Dir} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 2.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v27_v23r_anneal_tail') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v27_v23r_anneal_tail`;
    const v27Dir = serverId === 'gpu' ? 'forward' : 'backward';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v27_distributed run --direction ${v27Dir} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 2.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v26_baselines_fair_parity') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v26_baselines_fair_parity`;
    const hostRole = serverId === 'gpu' ? 'gpu' : 'cpu';
    const v26Dir = serverId === 'gpu' ? 'backward' : 'forward';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v26_distributed run --direction ${v26Dir} --host-role ${hostRole} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 2.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v25_dyim_targeted_scale') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v25_dyim_targeted_scale`;
    const hostRole = serverId === 'gpu' ? 'gpu' : 'cpu';
    const v25Dir = serverId === 'gpu' ? 'backward' : 'forward';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v25_distributed run --direction ${v25Dir} --host-role ${hostRole} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 2.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v24_dyim_extra3seeds') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v24_dyim_extra3seeds`;
    const hostRole = serverId === 'gpu' ? 'gpu' : 'cpu';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v24_distributed run --direction forward --host-role ${hostRole} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --stagger-s 2.0 --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/${batchId}`;
    const v23Methods = serverId === 'gpu'
      ? 'dyim-v3,onpolicy-mappo'
      : 'pymarl-qmix,pymarl-vdn,pymarl-iql,pymarl-qtran,pymarl-coma';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v23_distributed run --direction forward --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --only-methods ${v23Methods} --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v22_codebook_cap_and_gate' || batchId === 'v20_gentle_anneal' || batchId === 'v19_fixed_capacity' || batchId === 'v18_codebook_ops_ablation') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/${batchId}`;
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v18_v20_runner run --direction ${dirFlag} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --host-id ${hostId} --out-root ${remoteOut}`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v17_custom_formations') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v17_custom_formations`;
    if (politeGuard) {
      runnerCmd = `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} v17 --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} --max-arms ${count} --max-workers ${concurrency} --direction ${dirFlag} --host-id ${hostId} --allow-p2 --wnc-url '' 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
    } else {
      runnerCmd = `${makeDirectEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -m hrl_v2.v17_distributed run --direction ${dirFlag} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --host-id ${hostId} --out-root ${remoteOut} --ignore-p2-gate --wnc-url '' 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
    }
  } else if (batchId === 'v16_pymarl_baselines') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v16_pymarl_baselines`;
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v16_distributed run --direction ${dirFlag} --workers ${concurrency} --max-arms ${count} ${devFlagsBase} --host-id ${hostId} --out-root ${remoteOut} --wnc-url ''`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v15_anneal_eval') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v15_anneal_eval`;
    const skipQmixOnGpu = opts.skipQmixOnGpu === undefined ? true : Boolean(opts.skipQmixOnGpu);
    const devFlags = device === 'cuda'
      ? `--device cuda --gpus ${gpuIndices.join(',')}${skipQmixOnGpu ? ' --skip-methods pymarl-qmix' : ' --qmix-on-cpu'}`
      : '--device cpu';
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v15_distributed run --direction ${dirFlag} --workers ${concurrency} --max-arms ${count} ${devFlags} --host-id ${hostId} --v14-root ${remoteBase}/hrl_v2/runs/v14_dyim_v3 --out-root ${remoteOut} --wnc-url ''`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else if (batchId === 'v14_dyim_v3') {
    const remoteOut = `${remoteBase}/hrl_v2/runs/v14_dyim_v3`;
    const pyCmd = `${remoteBase}/.venv/bin/python -m hrl_v2.v14_distributed run --direction ${dirFlag} --workers ${concurrency} ${devFlagsBase} --host-id ${hostId} --out-root ${remoteOut} --wnc-url ''`;
    runnerCmd = politeGuard
      ? `${makePoliteEnvPrefix(remoteOut)} ${remoteBase}/.venv/bin/python -B ${guardScript} exec --repo-root ${remoteBase} --out-root ${remoteOut} --session ${session} -- ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`
      : `${makeDirectEnvPrefix(remoteOut)} ${pyCmd} 2>&1 | tee ${remoteBase}/deployment-logs/${session}.log`;
  } else {
    throw new Error(`批次 ${batchId} 已归档或不支持在线派发，请选择 v17 / v16 / v15 / v14。`);
  }

  return { runnerCmd, politeGuard };
}

function loadLocalCpuPoliteGuardScript(): { b64: string; sha256: string } | null {
  try {
    const candidates = [
      resolve(dirname(fileURLToPath(import.meta.url)), '../../scripts/cpu_polite_dispatch.py'),
      resolve(process.cwd(), 'scripts/cpu_polite_dispatch.py'),
    ];
    for (const p of candidates) {
      if (existsSync(p)) {
        const raw = readFileSync(p);
        return {
          b64: raw.toString('base64'),
          sha256: createHash('sha256').update(raw).digest('hex'),
        };
      }
    }
  } catch {
    // Fallback cleanly if script is unavailable in bundled mode
  }
  return null;
}

export async function dispatchLocalManualBatch(input: Record<string, unknown>): Promise<{
  ok: true;
  batch_id: DistributedBatchId;
  server: 'local';
  session: string;
  target: string;
  count: number;
  concurrency: number;
  polite_guard: boolean;
}> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const batchId = normalizeDistributedBatchId(input.batch_id ?? 'v18_codebook_ops_ablation');
  const rawTargets: string[] = Array.isArray(input.targets)
    ? input.targets.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [String(input.target ?? 'local-gpu').trim().toLowerCase()];
  const useGpu = rawTargets.includes('local-gpu') || (!rawTargets.includes('local-cpu') && input.device !== 'cpu');
  const device: 'cuda' | 'cpu' = useGpu ? 'cuda' : 'cpu';

  const countRaw = Math.round(Number(input.count ?? 4));
  const count = Number.isFinite(countRaw) ? Math.max(1, Math.min(100, countRaw)) : 4;
  const concRaw = input.concurrency !== undefined && input.concurrency !== '' ? Math.round(Number(input.concurrency)) : Math.min(count, useGpu ? 2 : 4);
  const concurrency = Number.isFinite(concRaw) ? Math.max(1, Math.min(count, 8, concRaw)) : Math.min(count, 4);

  const runsDir = join(sc2baRoot, 'hrl_v2', 'runs', batchId);
  const logsDir = join(sc2baRoot, 'deployment-logs');
  mkdirSync(logsDir, { recursive: true });
  const now = new Date();
  const hhmmss = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
  const shortBatch = batchId.split('_')[0];
  const session = `${shortBatch}_loc_${useGpu ? 'gpu0' : 'cpu'}_${hhmmss}`;
  const logPath = join(logsDir, `${session}.log`);
  const pyExe = 'C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe';

  let pyMod = '';
  let extraArgs: string[] = [];
  if (batchId === 'v21_locked_pk') {
    pyMod = 'hrl_v2.v21_locked_pk';
    extraArgs = ['--tracks', 'v21-P0-Core5', '--wnc-url', ''];
  } else if (batchId === 'v29_ab_no_engage_full19') {
    pyMod = 'hrl_v2.v29_distributed';
  } else if (batchId === 'v28_scheme2_pk') {
    pyMod = 'hrl_v2.v28_scheme2_pk';
  } else if (batchId === 'v27_v23r_anneal_tail') {
    pyMod = 'hrl_v2.v27_distributed';
  } else if (batchId === 'v26_baselines_fair_parity') {
    pyMod = 'hrl_v2.v26_distributed';
    extraArgs = ['--host-role', 'all'];
  } else if (batchId === 'v25_dyim_targeted_scale') {
    pyMod = 'hrl_v2.v25_distributed';
    extraArgs = ['--host-role', 'all'];
  } else if (batchId === 'v24_dyim_extra3seeds') {
    pyMod = 'hrl_v2.v24_distributed';
    extraArgs = ['--host-role', 'all'];
  } else if (batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x') {
    pyMod = 'hrl_v2.v23_distributed';
  } else if (batchId === 'v22_codebook_cap_and_gate' || batchId === 'v20_gentle_anneal' || batchId === 'v19_fixed_capacity' || batchId === 'v18_codebook_ops_ablation') {
    pyMod = 'hrl_v2.v18_v20_runner';
  } else if (batchId === 'v17_custom_formations') {
    pyMod = 'hrl_v2.v17_distributed';
    extraArgs = ['--ignore-p2-gate', '--wnc-url', ''];
  } else if (batchId === 'v16_pymarl_baselines') {
    pyMod = 'hrl_v2.v16_distributed';
    extraArgs = ['--wnc-url', ''];
  } else if (batchId === 'v15_anneal_eval') {
    pyMod = 'hrl_v2.v15_distributed';
    extraArgs = ['--wnc-url', ''];
  } else if (batchId === 'v14_dyim_v3') {
    pyMod = 'hrl_v2.v14_distributed';
    extraArgs = ['--wnc-url', ''];
  } else {
    throw new Error(`批次 ${batchId} 暂不支持本机一键派发。`);
  }

  const pyArgs = [
    '-m', pyMod, 'run',
    '--direction', 'forward',
    '--workers', String(concurrency),
    '--max-arms', String(count),
    '--device', device,
    ...(useGpu ? ['--gpus', '0'] : []),
    '--host-id', 'local-win',
    '--out-root', runsDir,
    ...extraArgs,
  ];
  const psCmd = [
    `$env:PYTHONUTF8='1'`,
    `$env:PYTHONIOENCODING='utf-8'`,
    `$env:PYTHONPATH='${sc2baRoot}'`,
    `$env:PATH="C:\\Users\\Binich\\.conda\\envs\\smacv2;C:\\Users\\Binich\\.conda\\envs\\smacv2\\Scripts;$env:PATH"`,
    ...(useGpu ? [] : [`$env:CUDA_VISIBLE_DEVICES=''`]),
    `& '${pyExe}' ${pyArgs.map((a) => `'${a.replace(/'/g, "''")}'`).join(' ')} *>> '${logPath.replace(/'/g, "''")}'`,
  ].join('; ');

  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
    cwd: sc2baRoot,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  const pid = child.pid ?? 0;
  const existing = readLocalTrackedSessions(sc2baRoot);
  existing.push({
    session,
    batch_id: batchId,
    device,
    pid,
    count,
    concurrency,
    log_path: logPath,
    started_at: new Date().toISOString(),
  });
  writeLocalTrackedSessions(sc2baRoot, existing);
  invalidateVersionSummaryCache(batchId);

  return {
    ok: true,
    batch_id: batchId,
    server: 'local',
    session,
    target: useGpu ? '本机 Windows GPU 0 (RTX 4070)' : '本机 Windows CPU',
    count,
    concurrency,
    polite_guard: false,
  };
}

export async function stopLocalSession(sessionOrPid: unknown): Promise<{ ok: true; stopped: string }> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const raw = String(sessionOrPid ?? '').trim();
  if (!raw) throw new Error('请指定要停止的本机会话名称或 PID。');

  const pidMatch = /:PID(\d+)/i.exec(raw) ?? /^(\d+)$/.exec(raw);
  const tracked = readLocalTrackedSessions(sc2baRoot);
  const hit = tracked.find((s) => raw.startsWith(s.session) || (pidMatch && s.pid === Number(pidMatch[1])));
  const targetPid = hit?.pid ?? (pidMatch ? Number(pidMatch[1]) : 0);
  if (!targetPid || targetPid <= 0) {
    throw new Error(`未解析到有效本机 PID：${raw}`);
  }
  await execFileStdout('taskkill', ['/PID', String(targetPid), '/T', '/F'], 6000);
  if (hit) {
    writeLocalTrackedSessions(sc2baRoot, tracked.filter((s) => s.pid !== targetPid));
  }
  return { ok: true, stopped: `${hit?.session ?? raw} (PID ${targetPid})` };
}

export async function dispatchGlobalManualBatch(input: Record<string, unknown>): Promise<{
  ok: true;
  batch_id: DistributedBatchId;
  server: 'gpu' | 'cpu' | 'local';
  session: string;
  target: string;
  count: number;
  concurrency: number;
  polite_guard: boolean;
  guard_tier?: RollingGuardTier;
  guard_label?: string;
}> {
  const batchId = normalizeDistributedBatchId(input.batch_id ?? 'v15_anneal_eval');
  const rawTargetsPreview: string[] = Array.isArray(input.targets)
    ? input.targets.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [String(input.target ?? '').trim().toLowerCase()];
  if (
    input.server === 'local'
    || rawTargetsPreview.some((t) => t === 'local-gpu' || t === 'local-cpu' || t === 'local')
  ) {
    return dispatchLocalManualBatch({ ...input, batch_id: batchId });
  }
  const rawServer = input.server === 'cpu' ? 'cpu' : 'gpu';

  // Accept either `targets: string[]` (multi-card selection) or single `target: string`
  const rawTargets: string[] = Array.isArray(input.targets)
    ? input.targets.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [String(input.target ?? (rawServer === 'cpu' ? 'cpu' : 'gpu:4')).trim().toLowerCase()];

  let serverId: 'gpu' | 'cpu' = rawServer;
  let device: 'cuda' | 'cpu' = 'cuda';
  const gpuIndices: number[] = [];

  for (const tok of rawTargets) {
    if (tok === 'cpu-server') {
      serverId = 'cpu';
      device = 'cpu';
    } else if (tok === 'cpu') {
      device = 'cpu';
    } else {
      const m = /^gpu[:_-]?(\d{1,2})$/.exec(tok) ?? /^(\d{1,2})$/.exec(tok);
      if (m) {
        const idx = Number(m[1]);
        if (Number.isInteger(idx) && idx >= 0 && idx <= 15 && !gpuIndices.includes(idx)) {
          gpuIndices.push(idx);
        }
      }
    }
  }
  if (serverId === 'cpu') {
    device = 'cpu';
  } else if (gpuIndices.length > 0) {
    device = 'cuda';
  } else if (device !== 'cpu') {
    throw new Error('请至少选择一张 GPU 卡（GPU 0~7）或 CPU 节点。');
  }

  if (isServerSkipped(serverId)) {
    throw new Error(`${serverId.toUpperCase()} 服务器已在 Web 端勾选屏蔽，无法向其派发任务（请在顶部取消屏蔽或改选已启用的 CPU 服务器）。`);
  }
  const resolved = resolveSshTarget(serverId);
  if (!resolved) throw new Error(`未找到 ${serverId.toUpperCase()} 服务器 SSH 配置，无法派发。`);

  let rollingGuard = evaluateRollingDispatchGuard([]);
  try {
    const recentHist = readServerPerfHistory(serverId, 0.5, 60);
    rollingGuard = evaluateRollingDispatchGuard(recentHist.samples, { windowMinutes: 30 });
  } catch {
    // Non-blocking fallback to balanced default
  }

  const countRaw = Math.round(Number(input.count ?? 8));
  const count = Number.isFinite(countRaw) ? Math.max(1, Math.min(400, countRaw)) : 8;
  const maxConcCap = serverId === 'cpu'
    ? 160
    : device === 'cpu'
      ? 32
      : Math.min(48, Math.max(12, gpuIndices.length * 10));
  const tierDefaultConc = serverId === 'cpu'
    ? rollingGuard.recommended_cpu_workers
    : device === 'cpu'
      ? Math.max(4, Math.round(16 * Math.max(0.25, rollingGuard.scale_multiplier)))
      : Math.min(maxConcCap, Math.max(4, gpuIndices.length * rollingGuard.recommended_gpu_workers_per_card));
  const defaultConc = Math.min(count, tierDefaultConc);
  const concRaw = input.concurrency !== undefined && input.concurrency !== '' ? Math.round(Number(input.concurrency)) : defaultConc;
  const concurrency = Number.isFinite(concRaw) ? Math.max(1, Math.min(count, maxConcCap, concRaw)) : defaultConc;

  const now = new Date();
  const hhmmss = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
  const shortBatch = batchId.split('_')[0];
  const targetSlug = serverId === 'cpu' ? 'cpusrv' : device === 'cpu' ? 'cpu' : `gpu${gpuIndices.join('_')}`;
  const session = `${shortBatch}_m_${targetSlug}_${hhmmss}`;
  const hostId = serverId === 'cpu' ? 'cpu-server' : `gpu-server-${shortBatch}-m-${targetSlug}`;
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';

  const { runnerCmd, politeGuard } = buildManualDispatchCommand({
    batchId,
    serverId,
    device,
    gpuIndices,
    count,
    concurrency,
    session,
    hostId,
    remoteBase,
    skipQmixOnGpu: input.skip_qmix_on_gpu === undefined ? true : Boolean(input.skip_qmix_on_gpu),
    politeGuard: input.polite_guard === undefined ? undefined : Boolean(input.polite_guard),
  });

  const guardBootstrapLines: string[] = [];
  if (politeGuard) {
    const localGuard = loadLocalCpuPoliteGuardScript();
    if (localGuard) {
      guardBootstrapLines.push(
        'import base64, hashlib, os',
        'from pathlib import Path',
        `guard_dst = Path(${JSON.stringify(`${remoteBase}/deployment/cpu_polite_dispatch.py`)})`,
        'guard_dst.parent.mkdir(parents=True, exist_ok=True)',
        `want_sha = ${JSON.stringify(localGuard.sha256)}`,
        'cur_sha = hashlib.sha256(guard_dst.read_bytes()).hexdigest() if guard_dst.is_file() else ""',
        'if cur_sha != want_sha:',
        `    raw = base64.b64decode(${JSON.stringify(localGuard.b64)})`,
        '    tmp = guard_dst.with_suffix(".py.tmp")',
        '    tmp.write_bytes(raw)',
        '    os.replace(tmp, guard_dst)',
      );
    }
  }

  const v23PreflightLines: string[] = (batchId === 'v29_ab_no_engage_full19' || batchId === 'v28_scheme2_pk' || batchId === 'v27_v23r_anneal_tail' || batchId === 'v26_baselines_fair_parity' || batchId === 'v25_dyim_targeted_scale' || batchId === 'v24_dyim_extra3seeds' || batchId === 'v23_underbudget_resume_3x' || batchId === 'v23_underbudget_scratch_3x')
    ? [
        'import json as _j, os as _os',
        `b_root = ${JSON.stringify(`${remoteBase}/hrl_v2/runs/${batchId}`)}`,
        `is_v24_or_v25 = ${(batchId === 'v24_dyim_extra3seeds' || batchId === 'v25_dyim_targeted_scale' || batchId === 'v26_baselines_fair_parity' || batchId === 'v27_v23r_anneal_tail' || batchId === 'v28_scheme2_pk' || batchId === 'v29_ab_no_engage_full19') ? 'True' : 'False'}`,
        `req_host = ${JSON.stringify(serverId)}`,
        `allowed = ${serverId === 'gpu' ? '{"dyim-v3", "onpolicy-mappo"}' : '{"pymarl-qmix", "pymarl-vdn", "pymarl-iql", "pymarl-qtran", "pymarl-coma"}'}`,
        'm_p = _os.path.join(b_root, "manifest.json")',
        'claimable = 0',
        'scope_tot = 0',
        'if _os.path.isfile(m_p):',
        '    now_t = time.time()',
        '    for a in _j.load(open(m_p, encoding="utf-8")).get("arms", []):',
        '        parts = str(a.get("key", "")).split("/")',
        '        if len(parts) < 4: continue',
        '        if is_v24_or_v25:',
        '            if a.get("assigned_host") and a.get("assigned_host") not in (req_host, "any"): continue',
        '        else:',
        '            if parts[2] not in allowed: continue',
        '        scope_tot += 1',
        '        ad = _os.path.join(b_root, "arms", *parts)',
        '        if _os.path.isfile(_os.path.join(ad, "done.json")): continue',
        '        st_p = _os.path.join(ad, "status.json")',
        '        busy = False',
        '        if _os.path.isfile(st_p):',
        '            try:',
        '                if _j.load(open(st_p, encoding="utf-8")).get("state") == "running" and (now_t - _os.path.getmtime(st_p)) < 1200:',
        '                    busy = True',
        '            except Exception: pass',
        '        lk_p = _os.path.join(ad, ".claim.lock")',
        '        if not busy and _os.path.isfile(lk_p) and (now_t - _os.path.getmtime(lk_p)) < 1200:',
        '            busy = True',
        '        if not busy: claimable += 1',
        'if scope_tot > 0 and claimable == 0:',
        '    print(f"EMPTY_QUEUE:{scope_tot}")',
        '    raise SystemExit(0)',
      ]
    : [];

  const script = [
    'import subprocess, time',
    ...guardBootstrapLines,
    ...v23PreflightLines,
    `sess = "${session}"`,
    `cmd = ${JSON.stringify(runnerCmd)}`,
    'subprocess.run(["tmux", "new-session", "-d", "-s", sess, cmd], check=True)',
    'time.sleep(1.5)',
    'print("DISPATCHED:" + sess)',
    '',
  ].join('\n');

  const rawDispatchOut = (resolved.kind === 'password'
    ? await passwordSshBuffer(resolved.server, 'python3 -', script, { timeoutMs: 25_000, maxBytes: 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, 'python3 -', script, serverId)
  ).toString('utf8');
  const emptyMatch = /EMPTY_QUEUE:(\d+)/.exec(rawDispatchOut);
  if (emptyMatch) {
    throw new Error(`${batchId} 在 ${serverId.toUpperCase()} 服务器上已无待认领臂（本服务器负责的 ${emptyMatch[1]} 臂已全部在跑或完结；看板中剩余排队臂归属另一服务器或另一批次）。`);
  }
  invalidateVersionSummaryCache(batchId);

  const targetLabel = serverId === 'cpu'
    ? '独立 CPU 服务器'
    : device === 'cpu'
      ? 'GPU 服务器 CPU'
      : gpuIndices.map((g) => `GPU ${g}`).join(' + ');

  return {
    ok: true,
    batch_id: batchId,
    server: serverId,
    session,
    target: targetLabel,
    count,
    concurrency,
    polite_guard: politeGuard,
    guard_tier: rollingGuard.tier,
    guard_label: rollingGuard.label,
  };
}

export async function dispatchV15ManualBatch(input: Record<string, unknown>): Promise<{
  ok: true;
  session: string;
  target: string;
  count: number;
  concurrency: number;
}> {
  const res = await dispatchGlobalManualBatch({ batch_id: 'v15_anneal_eval', ...input });
  return {
    ok: true,
    session: res.session,
    target: res.target,
    count: res.count,
    concurrency: res.concurrency,
  };
}
