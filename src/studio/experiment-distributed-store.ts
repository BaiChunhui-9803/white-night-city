import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import { experimentConsoleConfigs, experimentIdentityPath, type ExperimentSshConfig } from './experiment-console-config.ts';
import { resolveHubRoots } from './experiment-hub.ts';
import { passwordSshBuffer } from './experiment-password-ssh.ts';

export type DistributedArmState = 'running' | 'blocked' | 'completed' | 'queued';
export type DistributedBatchId = 'v14_dyim_v3' | 'v13_dyim_scale' | 'v12_dyim_v2' | 'v11_40k_10seed' | 'v10_all13';

export function normalizeDistributedBatchId(raw: unknown): DistributedBatchId {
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
  const defaultTrack = batchId === 'v14_dyim_v3'
    ? (method === 'arena-pk'
      ? 'v14-PK'
      : method.startsWith('ab-')
        ? 'v14-Ablation'
        : method.startsWith('im-')
          ? 'v14-Sensitivity'
          : 'v14-Main')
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

function buildCanonicalGroups(batchId: DistributedBatchId): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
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
  { id: 'v14_dyim_v3', shortLabel: 'v14 DyIM-v3' },
  { id: 'v13_dyim_scale', shortLabel: 'v13 大规模' },
  { id: 'v12_dyim_v2', shortLabel: 'v12 对照PK' },
  { id: 'v11_40k_10seed', shortLabel: 'v11 40k扩展' },
  { id: 'v10_all13', shortLabel: 'v10 初版验证' },
];

function readSingleDistributedBoard(batchId: DistributedBatchId): Omit<DistributedBoardPayload, 'all_versions'> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const isV14 = batchId === 'v14_dyim_v3';
  const isV13 = batchId === 'v13_dyim_scale';
  const isV12 = batchId === 'v12_dyim_v2';
  const isHrlV2 = isV14 || isV13 || isV12;
  const runsDir = isHrlV2 ? join(sc2baRoot, 'hrl_v2', 'runs', batchId) : join(sc2baRoot, 'bch', 'runs', batchId);
  const manifestPath = join(
    runsDir,
    isV14 ? 'v14_queue_manifest.json' : isV13 ? 'v13_queue_manifest.json' : isV12 ? 'v12_queue_manifest.json' : 'v11_queue_manifest.json',
  );
  const manifestRaw = readJsonSafe<{
    created_at?: string;
    train_steps?: number;
    seeds?: number[];
    methods?: string[];
    groups?: ManifestGroup[];
  }>(manifestPath);
  const canonical = buildCanonicalGroups(batchId);
  const groups = Array.isArray(manifestRaw?.groups) && manifestRaw.groups.length > 0 ? [...manifestRaw.groups] : [...canonical.groups];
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
  const configuredWorkers = isV14 ? config.server_workers : isHrlV2 ? config.cpu_workers : config.local_workers;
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
    basis = `基于 ${activeWorkers} 路实时${isV14 ? '局速' : '步速'}（${Math.round(stepsPerSec)} ${isV14 ? '局' : '步'}/秒）`;
  } else {
    const priorSecPerStep = isV14 ? 0.18 : isHrlV2 ? 0.012 : 0.024;
    const totalRemWork = remTrainSteps * priorSecPerStep + remPkCount * 180;
    estimatedRemainingSeconds = Math.max(0, Math.round(totalRemWork / assumedWorkers));
    estimatedFinishAt = timingStatus === 'running' ? new Date(nowMs + estimatedRemainingSeconds * 1000).toISOString() : null;
    basis = timingStatus === 'not_started'
      ? `尚未启动（按 ${assumedWorkers} 路基准并发理论预估）`
      : `冷启动基准预估（${assumedWorkers} 路并发 · 首轮${isV14 ? '局数' : '步数'}回传后自动校准）`;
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

  const totalV14Arms = groups.reduce((s, g) => s + g.methods.length, 0);
  const batchLabel = isV14
    ? `v14 DyIM-v3 可微势力场与单元融合（${totalV14Arms} arms · 按局数${totalV14Arms > 309 ? ' · Core+Ext' : ''}）`
    : isV13
      ? 'v13 DyIM-CHRL 大规模正式训练（10 种子 × 19 场景 + 消融 + PK · 1,920 arms）'
      : isV12
        ? 'v12 DyIM-CHRL 路线B对照与PK（CPU 服务器 · 20 arms）'
        : batchId === 'v10_all13'
          ? 'v10 初版验证（3 种子 × 8,000 步 · 444 arms）'
          : 'v11 正式扩展（10 种子 × 40,000 步 · 1,480 arms）';

  const commands = isV14 ? {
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
  const current = readSingleDistributedBoard(batchId);
  const allVersions: DistributedVersionSummary[] = ALL_DISTRIBUTED_BATCHES.map(({ id, shortLabel }) => {
    const snap = id === batchId ? current : readSingleDistributedBoard(id);
    return {
      batch_id: id,
      short_label: shortLabel,
      completed: snap.counts.completed,
      running: snap.counts.running,
      blocked: snap.counts.blocked,
      queued: snap.counts.queued,
      total: snap.counts.total,
      timing: snap.timing,
    };
  });
  return { ...current, all_versions: allVersions };
}

type ResolvedSshTarget =
  | { kind: 'cli'; sshArgs: string[]; target: string }
  | { kind: 'password'; server: Extract<ExperimentSshConfig, { auth: 'password' }> };

function resolveSshTarget(serverId: 'cpu' | 'gpu'): ResolvedSshTarget | null {
  const srv = experimentConsoleConfigs().find((s) => s.id === serverId);
  if (!srv) return null;
  if (srv.type === 'ssh') {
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
  // Legacy GPU console stores TARGET / port in its local server.py
  const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=4'];
  let target = 'baichunhui2202210396@10.33.101.35';
  let port = 23082;
  try {
    const src = readFileSync(join(srv.directory, 'server.py'), 'utf8');
    const mTarget = src.match(/TARGET\s*=\s*['"]([^'"]+)['"]/);
    const mPort = src.match(/'-p',\s*'(\d+)'/);
    if (mTarget?.[1]) target = mTarget[1];
    if (mPort?.[1]) port = Number(mPort[1]);
  } catch {
    // use default BatchMode target
  }
  sshArgs.push('-p', String(port));
  return { kind: 'cli', sshArgs, target };
}

const SYNC_ARM_FILE_NAMES = new Set([
  'status.json',
  'done.json',
  'report.json',
  'learning_curve.json',
  'pk_matrix.json',
  'pk_summary.csv',
  'codebook_evolution.jsonl',
  'train_log.jsonl',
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
    'names = []',
    'for pat in cfg["top_globs"]:',
    '    names.extend(glob.glob(pat))',
    'remote_arm_dirs = set()',
    'if os.path.isdir("arms"):',
    '    for fname in cfg["arm_files"]:',
    '        found = glob.glob("arms/*/*/*/*/" + fname)',
    '        names.extend(found)',
    '        if fname in ("status.json", "done.json"):',
    '            for f in found:',
    '                remote_arm_dirs.add(os.path.dirname(f).replace("\\\\", "/"))',
    'selected = []',
    'for rel in sorted(set(names)):',
    '    try:',
    '        st = os.stat(rel)',
    '    except OSError:',
    '        continue',
    '    prev = local_idx.get(rel)',
    '    if prev is not None:',
    '        p_size, p_mtime = prev[0], prev[1]',
    '        if st.st_size == p_size and int(st.st_mtime) <= p_mtime + 2:',
    '            continue',
    '        if rel.endswith(".jsonl") and not os.path.isfile(os.path.join(os.path.dirname(rel), "done.json")):',
    '            if (st.st_size - p_size) < 16384 and (int(st.st_mtime) - p_mtime) < 90:',
    '                continue',
    '    selected.append((rel, st.st_mtime))',
    'manifest_bytes = json.dumps({"active_arm_dirs": sorted(remote_arm_dirs)}).encode("utf-8")',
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

async function syncFromSingleServer(
  serverId: 'cpu' | 'gpu',
  batchId: 'v12_dyim_v2' | 'v13_dyim_scale' | 'v14_dyim_v3',
  localOut: string,
): Promise<number> {
  const resolved = resolveSshTarget(serverId);
  if (!resolved) return 0;
  const remoteDir = `/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/${batchId}`;
  const topGlobs = batchId === 'v14_dyim_v3'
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
    ? await passwordSshBuffer(resolved.server, remoteCmd, stdinScript, { timeoutMs: 120_000, maxBytes: 128 * 1024 * 1024 })
    : await runCliSshBuffer(resolved.sshArgs, resolved.target, remoteCmd, stdinScript, serverId);

  if (!tarBytes || tarBytes.length === 0) return 0;

  const tmpTar = join(localOut, `.sync_${serverId}_${batchId}.tar.gz`);
  writeFileSync(tmpTar, tarBytes);
  let listOut = '';
  try {
    listOut = await new Promise<string>((resolveOut, reject) => {
      execFile('tar', ['-xzvf', tmpTar, '-C', localOut], {
        encoding: 'utf8',
        timeout: 45_000,
        windowsHide: true,
      }, (err, stdout, stderr) => {
        if (err) reject(new Error(`解压同步归档失败：${stderr || err.message}`));
        else resolveOut(`${stdout}\n${stderr}`);
      });
    });
  } finally {
    try {
      unlinkSync(tmpTar);
    } catch {
      // ignore cleanup errors
    }
  }

  // Reconcile stale local status.json files that were reset/requeued back to queued on this remote server
  const remoteStateManifest = join(localOut, '.remote_arm_states.json');
  let prunedStale = 0;
  if (existsSync(remoteStateManifest)) {
    try {
      const parsed = JSON.parse(readFileSync(remoteStateManifest, 'utf8')) as { active_arm_dirs?: string[] };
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
  }).length + prunedStale;
}

export async function syncCpuBatchFromServer(
  batchId: 'v12_dyim_v2' | 'v13_dyim_scale' | 'v14_dyim_v3' = 'v13_dyim_scale',
): Promise<{ ok: true; synced_files: number }> {
  const roots = resolveHubRoots();
  const sc2baRoot = process.env.WNC_SC2BA_ROOT || roots.sc2baLab;
  const localOut = join(sc2baRoot, 'hrl_v2', 'runs', batchId);
  mkdirSync(localOut, { recursive: true });

  let syncedFiles = 0;
  if (batchId === 'v14_dyim_v3') {
    const errors: string[] = [];
    let gpuOk = false;
    let cpuSynced = 0;
    try {
      syncedFiles += await syncFromSingleServer('gpu', batchId, localOut);
      gpuOk = true;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
    try {
      cpuSynced = await syncFromSingleServer('cpu', batchId, localOut);
      syncedFiles += cpuSynced;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
    if (!gpuOk && cpuSynced === 0) {
      throw new Error(errors.join(' | ') || '无法连接 GPU/CPU 服务器同步 v14 进度。');
    }
  } else {
    const cpu = experimentConsoleConfigs().find((s) => s.id === 'cpu' && s.type === 'ssh');
    if (!cpu || cpu.type !== 'ssh') throw new Error('未在控制台找到已注册的 CPU 服务器配置。');
    syncedFiles += await syncFromSingleServer('cpu', batchId, localOut);
  }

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
    for (const sc of V14_SC2BA_CORE5) {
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
  } else {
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

  return { ok: true, synced_files: syncedFiles };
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
