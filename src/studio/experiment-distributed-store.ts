import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import { resolveHubRoots } from './experiment-hub.ts';

export type DistributedArmState = 'running' | 'blocked' | 'completed' | 'queued';
export type DistributedBatchId = 'v11_40k_10seed' | 'v10_all13';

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
  const batchId: DistributedBatchId = input.batch_id === 'v10_all13' ? 'v10_all13' : 'v11_40k_10seed';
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
  const batchId: DistributedBatchId = input.batch_id === 'v10_all13' ? 'v10_all13' : 'v11_40k_10seed';
  const armKey = String(input.arm_key ?? '').trim().slice(0, 160);
  if (!armKey || !/^[A-Za-z0-9_/-]+$/.test(armKey)) throw new Error('Invalid arm_key.');
  const state = String(input.state ?? '') as DistributedArmState;
  if (!VALID_STATES.has(state)) throw new Error('Invalid arm state (expected running|blocked|completed|queued).');
  const scenario = String(input.scenario ?? armKey.split('/')[0] ?? '').trim().slice(0, 64);
  const regime = String(input.regime ?? armKey.split('/')[1] ?? '').trim().slice(0, 64);
  const method = String(input.method ?? armKey.split('/')[2] ?? '').trim().slice(0, 64);
  const track = String(input.track ?? (regime === 'pool-all9' ? (batchId === 'v10_all13' ? 'v10-A1' : 'v11-A1') : (batchId === 'v10_all13' ? 'v10-B1' : 'v11-B1'))).slice(0, 32);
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
  const batchId: DistributedBatchId = batchIdInput === 'v10_all13' ? 'v10_all13' : 'v11_40k_10seed';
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

function buildCanonicalGroups(batchId: DistributedBatchId): { trainSteps: number; seeds: number[]; methods: string[]; groups: ManifestGroup[] } {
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

export function readDistributedBoard(batchInput?: string | null): DistributedBoardPayload {
  const batchId: DistributedBatchId = batchInput === 'v10_all13' ? 'v10_all13' : 'v11_40k_10seed';
  const roots = resolveHubRoots();
  const runsDir = join(roots.sc2baLab, 'bch', 'runs', batchId);
  const manifestPath = join(runsDir, 'v11_queue_manifest.json');
  const manifestRaw = readJsonSafe<{ train_steps?: number; seeds?: number[]; methods?: string[]; groups?: ManifestGroup[] }>(manifestPath);
  const canonical = buildCanonicalGroups(batchId);
  const groups = Array.isArray(manifestRaw?.groups) && manifestRaw.groups.length > 0 ? manifestRaw.groups : canonical.groups;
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

  let queueIndex = 0;
  const armsRoot = join(runsDir, 'arms');
  const diskExists = existsSync(armsRoot);

  for (const g of groups) {
    for (const method of g.methods) {
      const armKey = `${g.scenario}/${g.regime}/${method}/seed_${g.seed}`;
      const armDir = diskExists ? join(armsRoot, g.scenario, g.regime, method, `seed_${g.seed}`) : '';
      const hasDone = Boolean(armDir && existsSync(join(armDir, 'done.json')));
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

      if (hasDone) {
        state = 'completed';
        steps = targetSteps;
        error = '';
        const rep = readJsonSafe<{
          host_id?: string;
          direction?: 'forward' | 'backward';
          gpu_index?: number | null;
          wall_seconds?: number;
          actual_train_steps?: number;
          test?: { all9_win_rate?: number };
        }>(join(armDir, 'report.json'));
        if (rep) {
          hostId = rep.host_id ?? hostId ?? 'local-win';
          direction = rep.direction ?? direction ?? 'forward';
          if (rep.gpu_index !== undefined) gpu = rep.gpu_index;
          if (typeof rep.wall_seconds === 'number') wallS = rep.wall_seconds;
          if (typeof rep.actual_train_steps === 'number') steps = rep.actual_train_steps;
          if (typeof rep.test?.all9_win_rate === 'number') all9 = Number((rep.test.all9_win_rate * 100).toFixed(2));
        } else {
          hostId = hostId ?? 'local-win';
          direction = direction ?? 'forward';
        }
      } else {
        const diskStatus = armDir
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
            }>(join(armDir, 'status.json'))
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
  const remoteBase = '/data/Share/Student/2020/BaiChunhui/SC2BA-Lab';
  const gpuArg = config.server_gpus.length ? ` --gpus ${config.server_gpus.join(',')}` : '';
  const holdReleaseArg = config.auto_release_holds && config.server_gpus.length
    ? ` --gpu-hold-script ${remoteBase}/deployment/gpu_hold.py`
    : '';

  return {
    batch_id: batchId,
    batch_label: batchId === 'v10_all13'
      ? 'v10 初版验证（3 种子 × 8,000 步 · 444 arms）'
      : 'v11 正式扩展（10 种子 × 40,000 步 · 1,480 arms）',
    runs_dir: runsDir,
    manifest_exists: Boolean(manifestRaw),
    train_steps: trainSteps,
    seeds,
    methods,
    counts,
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
    commands: {
      init_manifest: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m bch.v11_distributed init --out-root ${runsDir} --train-steps ${trainSteps} --eval-every ${Math.round(trainSteps / 5)}"`,
      local_forward: `powershell -NoProfile -Command "$env:PYTHONUTF8='1'; $env:PYTHONPATH='${roots.sc2baLab}'; C:\\Users\\Binich\\.conda\\envs\\smacv2\\python.exe -m bch.v11_distributed run --direction forward --workers ${config.local_workers} --host-id local-win --out-root ${runsDir}"`,
      server_backward: `${remoteBase}/.venv/bin/python -m bch.v11_distributed run --direction backward --workers ${config.server_workers}${gpuArg}${holdReleaseArg} --host-id ${config.server_id}-server --out-root ${remoteBase}/bch/runs/${batchId} --encoders-root ${remoteBase}/bch/runs/v10_all13/encoders --wnc-url ""`,
      cpu_backward: `${remoteBase}/.venv/bin/python -m bch.v11_distributed run --direction backward --workers ${config.cpu_workers} --host-id cpu-server --out-root ${remoteBase}/bch/runs/${batchId} --encoders-root ${remoteBase}/bch/runs/v10_all13/encoders --wnc-url ""`,
    },
  };
}
