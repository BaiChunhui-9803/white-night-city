import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import type { ExperimentSnapshot } from '../data/experiment-console.ts';
import { refreshServices } from '../data/refresh.ts';
import { experimentConsoleConfigs } from './experiment-console-config.ts';
import { experimentRefreshControls, refreshControl } from './refresh-control.ts';
export {
  evaluateRollingDispatchGuard,
  type RollingDispatchGuardVerdict,
  type RollingGuardSampleLike,
  type RollingGuardTier,
} from './experiment-rolling-guard.ts';

export type PerfSampleSource = 'hot' | 'cold' | 'manual';

export interface PerfGpuPoint {
  index: number;
  util_pct: number;
  used_mib: number;
  total_mib: number;
  free_mib: number;
  vram_pct: number;
  temp_c: number | null;
  self_procs: number;
  other_procs: number;
  crowding_pct: number;
  usability: 'idle' | 'own_usable' | 'shared_usable' | 'relay_standby' | 'busy' | 'blocked';
}

export interface ServerPerfSample {
  id: number;
  server_id: string;
  ts_ms: number;
  source: PerfSampleSource;
  cpu_util_pct: number | null;
  cpu_load1: number | null;
  cpu_cores: number | null;
  cpu_load_ratio: number | null;
  cpu_pressure_pct: number;
  mem_used_pct: number | null;
  mem_free_gib: number | null;
  mem_total_gib: number | null;
  gpu_avg_util_pct: number | null;
  gpu_avg_vram_pct: number | null;
  gpu_available_count: number;
  gpu_total_count: number;
  self_procs: number;
  other_procs: number;
  crowding_pct: number;
  gpus: PerfGpuPoint[];
}

export interface ServerPerfHistoryPayload {
  server_id: string;
  hours: number;
  hot_seconds: number;
  cold_seconds: number;
  auto_enabled: boolean;
  samples: ServerPerfSample[];
}

export interface TelemetryLikeForPerf {
  server_id: string;
  checked_at: string;
  cpu: {
    cores: number;
    load1: number;
    load_ratio: number;
    mem_free_gib: number;
    mem_total_gib: number;
    by_user: { is_self: boolean; procs: number; cpu_pct: number }[];
  };
  gpus: {
    index: number;
    used_mib: number;
    free_mib: number;
    total_mib: number;
    util_pct: number;
    temp_c: number | null;
    self_procs: number;
    other_procs: number;
    usability: 'idle' | 'own_usable' | 'shared_usable' | 'relay_standby' | 'busy' | 'blocked';
  }[];
}

const RETENTION_MS = 7 * 24 * 3600 * 1000;
const MAX_SAMPLES_PER_SERVER = 5000;
const DEFAULT_MIN_FREE_MIB = 4096;
const DEFAULT_MAX_CPU_LOAD_RATIO = 2.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function computeGpuCrowdingPct(input: {
  util_pct: number;
  used_mib: number;
  total_mib: number;
  free_mib: number;
  self_procs: number;
  other_procs: number;
}): number {
  const total = Math.max(1, input.total_mib);
  const vramPct = clamp((input.used_mib / total) * 100, 0, 100);
  const headroomPressure = input.free_mib <= DEFAULT_MIN_FREE_MIB
    ? 100
    : clamp((1 - (input.free_mib - DEFAULT_MIN_FREE_MIB) / Math.max(1, total - DEFAULT_MIN_FREE_MIB)) * 100, 0, 100);
  const coTenancyBonus = input.other_procs > 0 && input.self_procs > 0
    ? 14
    : input.other_procs > 0
      ? 6
      : 0;
  const procDensityBonus = Math.min(12, Math.max(0, input.self_procs + input.other_procs - 4) * 1.5);
  const score = 0.45 * clamp(input.util_pct, 0, 100)
    + 0.35 * vramPct
    + 0.20 * headroomPressure
    + coTenancyBonus
    + procDensityBonus;
  return round1(clamp(score, 0, 100));
}

export function computeClusterCrowdingPct(input: {
  gpus: readonly Pick<PerfGpuPoint, 'crowding_pct' | 'usability'>[];
  cpu_pressure_pct: number;
  mem_used_pct: number | null;
}): number {
  const cpuP = clamp(input.cpu_pressure_pct, 0, 100);
  if (input.gpus.length > 0) {
    const avgGpuCrowd = input.gpus.reduce((sum, g) => sum + g.crowding_pct, 0) / input.gpus.length;
    const busyPct = (input.gpus.filter((g) => g.usability === 'busy' || g.crowding_pct >= 80).length / input.gpus.length) * 100;
    return round1(clamp(0.55 * avgGpuCrowd + 0.25 * busyPct + 0.20 * cpuP, 0, 100));
  }
  const memP = clamp(input.mem_used_pct ?? 0, 0, 100);
  return round1(clamp(0.75 * cpuP + 0.25 * memP, 0, 100));
}

function openPerfDb(): DatabaseSync {
  const dir = contentDirectory();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'experiment-perf-history.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS server_perf_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      source TEXT NOT NULL,
      cpu_util_pct REAL,
      cpu_load1 REAL,
      cpu_cores INTEGER,
      cpu_load_ratio REAL,
      cpu_pressure_pct REAL NOT NULL,
      mem_used_pct REAL,
      mem_free_gib REAL,
      mem_total_gib REAL,
      gpu_avg_util_pct REAL,
      gpu_avg_vram_pct REAL,
      gpu_available_count INTEGER NOT NULL DEFAULT 0,
      gpu_total_count INTEGER NOT NULL DEFAULT 0,
      self_procs INTEGER NOT NULL DEFAULT 0,
      other_procs INTEGER NOT NULL DEFAULT 0,
      crowding_pct REAL NOT NULL,
      gpus_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_server_perf_srv_ts ON server_perf_history(server_id, ts_ms DESC);
  `);
  return db;
}

interface PerfSampleInsert {
  server_id: string;
  ts_ms: number;
  source: PerfSampleSource;
  cpu_util_pct: number | null;
  cpu_load1: number | null;
  cpu_cores: number | null;
  cpu_load_ratio: number | null;
  cpu_pressure_pct: number;
  mem_used_pct: number | null;
  mem_free_gib: number | null;
  mem_total_gib: number | null;
  gpu_avg_util_pct: number | null;
  gpu_avg_vram_pct: number | null;
  gpu_available_count: number;
  gpu_total_count: number;
  self_procs: number;
  other_procs: number;
  crowding_pct: number;
  gpus: PerfGpuPoint[];
  richness: number; // 2 = live telemetry (with per-user procs & loadavg), 1 = snapshot
}

function savePerfSample(sample: PerfSampleInsert): ServerPerfSample {
  const db = openPerfDb();
  try {
    const latest = db.prepare(`
      SELECT id, ts_ms, source, cpu_load_ratio, self_procs, other_procs
      FROM server_perf_history
      WHERE server_id = ?
      ORDER BY ts_ms DESC, id DESC
      LIMIT 1
    `).get(sample.server_id) as {
      id: number;
      ts_ms: number;
      source: string;
      cpu_load_ratio: number | null;
      self_procs: number;
      other_procs: number;
    } | undefined;

    const dedupWindowMs = sample.source === 'manual' ? 4_000 : 12_000;
    const latestRichness = latest && latest.cpu_load_ratio !== null ? 2 : 1;
    const gpusJson = JSON.stringify(sample.gpus);

    // Avoid polluting the hot timeline with sparser legacy snapshots when rich telemetry just ran
    if (latest && sample.richness < latestRichness && sample.source === 'hot' && Math.abs(sample.ts_ms - latest.ts_ms) < 55_000) {
      return {
        id: latest.id,
        server_id: sample.server_id,
        ts_ms: latest.ts_ms,
        source: latest.source as PerfSampleSource,
        cpu_util_pct: sample.cpu_util_pct,
        cpu_load1: sample.cpu_load1,
        cpu_cores: sample.cpu_cores,
        cpu_load_ratio: latest.cpu_load_ratio,
        cpu_pressure_pct: sample.cpu_pressure_pct,
        mem_used_pct: sample.mem_used_pct,
        mem_free_gib: sample.mem_free_gib,
        mem_total_gib: sample.mem_total_gib,
        gpu_avg_util_pct: sample.gpu_avg_util_pct,
        gpu_avg_vram_pct: sample.gpu_avg_vram_pct,
        gpu_available_count: sample.gpu_available_count,
        gpu_total_count: sample.gpu_total_count,
        self_procs: latest.self_procs,
        other_procs: latest.other_procs,
        crowding_pct: sample.crowding_pct,
        gpus: sample.gpus,
      };
    }

    let rowId: number;
    if (latest && Math.abs(sample.ts_ms - latest.ts_ms) < dedupWindowMs) {
      // Update in place if incoming sample is at least as rich (e.g. live telemetry enriches snapshot)
      if (sample.richness >= latestRichness) {
        db.prepare(`
          UPDATE server_perf_history
          SET ts_ms = ?, source = ?, cpu_util_pct = ?, cpu_load1 = ?, cpu_cores = ?, cpu_load_ratio = ?,
              cpu_pressure_pct = ?, mem_used_pct = ?, mem_free_gib = ?, mem_total_gib = ?,
              gpu_avg_util_pct = ?, gpu_avg_vram_pct = ?, gpu_available_count = ?, gpu_total_count = ?,
              self_procs = ?, other_procs = ?, crowding_pct = ?, gpus_json = ?
          WHERE id = ?
        `).run(
          sample.ts_ms, sample.source, sample.cpu_util_pct, sample.cpu_load1, sample.cpu_cores, sample.cpu_load_ratio,
          sample.cpu_pressure_pct, sample.mem_used_pct, sample.mem_free_gib, sample.mem_total_gib,
          sample.gpu_avg_util_pct, sample.gpu_avg_vram_pct, sample.gpu_available_count, sample.gpu_total_count,
          sample.self_procs, sample.other_procs, sample.crowding_pct, gpusJson, latest.id,
        );
      }
      rowId = latest.id;
    } else {
      const info = db.prepare(`
        INSERT INTO server_perf_history (
          server_id, ts_ms, source, cpu_util_pct, cpu_load1, cpu_cores, cpu_load_ratio,
          cpu_pressure_pct, mem_used_pct, mem_free_gib, mem_total_gib,
          gpu_avg_util_pct, gpu_avg_vram_pct, gpu_available_count, gpu_total_count,
          self_procs, other_procs, crowding_pct, gpus_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sample.server_id, sample.ts_ms, sample.source, sample.cpu_util_pct, sample.cpu_load1, sample.cpu_cores, sample.cpu_load_ratio,
        sample.cpu_pressure_pct, sample.mem_used_pct, sample.mem_free_gib, sample.mem_total_gib,
        sample.gpu_avg_util_pct, sample.gpu_avg_vram_pct, sample.gpu_available_count, sample.gpu_total_count,
        sample.self_procs, sample.other_procs, sample.crowding_pct, gpusJson,
      );
      rowId = Number(info.lastInsertRowid);

      // Prune old rows beyond retention or cap
      const cutoff = sample.ts_ms - RETENTION_MS;
      db.prepare('DELETE FROM server_perf_history WHERE server_id = ? AND ts_ms < ?').run(sample.server_id, cutoff);
      db.prepare(`
        DELETE FROM server_perf_history
        WHERE server_id = ? AND id NOT IN (
          SELECT id FROM server_perf_history WHERE server_id = ? ORDER BY ts_ms DESC, id DESC LIMIT ?
        )
      `).run(sample.server_id, sample.server_id, MAX_SAMPLES_PER_SERVER);
    }

    return {
      id: rowId,
      server_id: sample.server_id,
      ts_ms: sample.ts_ms,
      source: sample.source,
      cpu_util_pct: sample.cpu_util_pct,
      cpu_load1: sample.cpu_load1,
      cpu_cores: sample.cpu_cores,
      cpu_load_ratio: sample.cpu_load_ratio,
      cpu_pressure_pct: sample.cpu_pressure_pct,
      mem_used_pct: sample.mem_used_pct,
      mem_free_gib: sample.mem_free_gib,
      mem_total_gib: sample.mem_total_gib,
      gpu_avg_util_pct: sample.gpu_avg_util_pct,
      gpu_avg_vram_pct: sample.gpu_avg_vram_pct,
      gpu_available_count: sample.gpu_available_count,
      gpu_total_count: sample.gpu_total_count,
      self_procs: sample.self_procs,
      other_procs: sample.other_procs,
      crowding_pct: sample.crowding_pct,
      gpus: sample.gpus,
    };
  } finally {
    db.close();
  }
}

export function recordPerfFromTelemetry(
  telemetry: TelemetryLikeForPerf,
  source: PerfSampleSource = 'hot',
  tsOverrideMs?: number,
): ServerPerfSample {
  const parsedTs = Date.parse(telemetry.checked_at);
  const tsMs = tsOverrideMs ?? (Number.isFinite(parsedTs) ? parsedTs : Date.now());
  const gpus: PerfGpuPoint[] = telemetry.gpus.map((g) => {
    const vramPct = g.total_mib > 0 ? round1(clamp((g.used_mib / g.total_mib) * 100, 0, 100)) : 0;
    const crowding = computeGpuCrowdingPct({
      util_pct: g.util_pct,
      used_mib: g.used_mib,
      total_mib: g.total_mib,
      free_mib: g.free_mib,
      self_procs: g.self_procs,
      other_procs: g.other_procs,
    });
    return {
      index: g.index,
      util_pct: round1(clamp(g.util_pct, 0, 100)),
      used_mib: Math.round(g.used_mib),
      total_mib: Math.round(g.total_mib),
      free_mib: Math.round(g.free_mib),
      vram_pct: vramPct,
      temp_c: g.temp_c,
      self_procs: g.self_procs,
      other_procs: g.other_procs,
      crowding_pct: crowding,
      usability: g.usability,
    };
  });

  const memTot = telemetry.cpu.mem_total_gib;
  const memFree = telemetry.cpu.mem_free_gib;
  const memUsedPct = memTot > 0 ? round1(clamp(((memTot - memFree) / memTot) * 100, 0, 100)) : null;
  const cpuPressure = round1(clamp((telemetry.cpu.load_ratio / DEFAULT_MAX_CPU_LOAD_RATIO) * 100, 0, 100));
  const totalCpuPct = telemetry.cpu.by_user.reduce((acc, u) => acc + u.cpu_pct, 0);
  const approxCpuUtil = telemetry.cpu.cores > 0 ? round1(clamp(totalCpuPct / telemetry.cpu.cores, 0, 100)) : null;

  const gpuAvgUtil = gpus.length > 0 ? round1(gpus.reduce((s, g) => s + g.util_pct, 0) / gpus.length) : null;
  const gpuAvgVram = gpus.length > 0 ? round1(gpus.reduce((s, g) => s + g.vram_pct, 0) / gpus.length) : null;
  const gpuAvail = gpus.filter((g) => g.usability === 'idle' || g.usability === 'own_usable' || g.usability === 'shared_usable').length;
  const selfProcs = gpus.length > 0
    ? gpus.reduce((s, g) => s + g.self_procs, 0)
    : telemetry.cpu.by_user.filter((u) => u.is_self).reduce((s, u) => s + u.procs, 0);
  const otherProcs = gpus.length > 0
    ? gpus.reduce((s, g) => s + g.other_procs, 0)
    : telemetry.cpu.by_user.filter((u) => !u.is_self).reduce((s, u) => s + u.procs, 0);
  const crowding = computeClusterCrowdingPct({
    gpus,
    cpu_pressure_pct: cpuPressure,
    mem_used_pct: memUsedPct,
  });

  return savePerfSample({
    server_id: telemetry.server_id,
    ts_ms: tsMs,
    source,
    cpu_util_pct: approxCpuUtil,
    cpu_load1: round1(telemetry.cpu.load1),
    cpu_cores: telemetry.cpu.cores,
    cpu_load_ratio: Math.round(telemetry.cpu.load_ratio * 1000) / 1000,
    cpu_pressure_pct: cpuPressure,
    mem_used_pct: memUsedPct,
    mem_free_gib: round1(memFree),
    mem_total_gib: round1(memTot),
    gpu_avg_util_pct: gpuAvgUtil,
    gpu_avg_vram_pct: gpuAvgVram,
    gpu_available_count: gpuAvail,
    gpu_total_count: gpus.length,
    self_procs: selfProcs,
    other_procs: otherProcs,
    crowding_pct: crowding,
    gpus,
    richness: 2,
  });
}

export function recordPerfFromSnapshot(
  serverId: string,
  snapshot: ExperimentSnapshot,
  source: PerfSampleSource = 'cold',
  tsOverrideMs?: number,
): ServerPerfSample | null {
  if (snapshot.connection !== 'online') return null;
  const obsMs = snapshot.observedAt ? Date.parse(snapshot.observedAt) : NaN;
  const tsMs = tsOverrideMs ?? (Number.isFinite(obsMs) ? obsMs : Date.now());
  const res = snapshot.resources;
  const memTotGib = res.memory.total !== null && res.memory.total > 0 ? round1(res.memory.total / 1024 ** 3) : null;
  const memFreeGib = res.memory.free !== null ? round1(res.memory.free / 1024 ** 3) : null;
  const memUsedPct = memTotGib && memFreeGib !== null ? round1(clamp(((memTotGib - memFreeGib) / memTotGib) * 100, 0, 100)) : null;
  const cpuUtil = res.cpu.value !== null ? round1(clamp(res.cpu.value, 0, 100)) : null;
  const cpuPressure = cpuUtil ?? 0;

  const gpus: PerfGpuPoint[] = (res.gpus ?? []).map((g) => {
    const total = g.totalMiB ?? 24564;
    const used = g.usedMiB ?? 0;
    const free = Math.max(0, total - used);
    const util = g.utilization ?? 0;
    const vramPct = total > 0 ? round1(clamp((used / total) * 100, 0, 100)) : 0;
    const otherApprox = g.owners.length;
    const usability: PerfGpuPoint['usability'] = g.tone === 'green' || (used < 500 && util <= 10)
      ? 'idle'
      : (free >= DEFAULT_MIN_FREE_MIB && util <= 75)
        ? 'shared_usable'
        : 'busy';
    const crowding = computeGpuCrowdingPct({
      util_pct: util,
      used_mib: used,
      total_mib: total,
      free_mib: free,
      self_procs: 0,
      other_procs: otherApprox,
    });
    return {
      index: g.index,
      util_pct: round1(clamp(util, 0, 100)),
      used_mib: Math.round(used),
      total_mib: Math.round(total),
      free_mib: Math.round(free),
      vram_pct: vramPct,
      temp_c: null,
      self_procs: 0,
      other_procs: otherApprox,
      crowding_pct: crowding,
      usability,
    };
  });

  const gpuAvgUtil = gpus.length > 0 ? round1(gpus.reduce((s, g) => s + g.util_pct, 0) / gpus.length) : null;
  const gpuAvgVram = gpus.length > 0 ? round1(gpus.reduce((s, g) => s + g.vram_pct, 0) / gpus.length) : null;
  const gpuAvail = gpus.filter((g) => g.usability !== 'busy').length;
  const crowding = computeClusterCrowdingPct({
    gpus,
    cpu_pressure_pct: cpuPressure,
    mem_used_pct: memUsedPct,
  });

  return savePerfSample({
    server_id: serverId,
    ts_ms: tsMs,
    source,
    cpu_util_pct: cpuUtil,
    cpu_load1: null,
    cpu_cores: res.cpu.threads,
    cpu_load_ratio: null,
    cpu_pressure_pct: cpuPressure,
    mem_used_pct: memUsedPct,
    mem_free_gib: memFreeGib,
    mem_total_gib: memTotGib,
    gpu_avg_util_pct: gpuAvgUtil,
    gpu_avg_vram_pct: gpuAvgVram,
    gpu_available_count: gpuAvail,
    gpu_total_count: gpus.length,
    self_procs: 0,
    other_procs: gpus.reduce((s, g) => s + g.other_procs, 0),
    crowding_pct: crowding,
    gpus,
    richness: 1,
  });
}

function resolveRefreshCadence(serverId: string): { hot_seconds: number; cold_seconds: number; auto_enabled: boolean } {
  const defaults = refreshServices['experiment-servers'];
  try {
    const configs = experimentConsoleConfigs();
    const match = configs.find((c) => c.id === serverId) ?? configs.find((c) => c.device === serverId);
    if (match) {
      const ctrl = experimentRefreshControls([{ id: match.id, label: match.label }])[0];
      if (ctrl) {
        return {
          hot_seconds: ctrl.activeSeconds ?? defaults.activeSeconds,
          cold_seconds: ctrl.seconds ?? defaults.seconds,
          auto_enabled: ctrl.enabled,
        };
      }
    }
    const global = refreshControl('experiment-servers');
    return {
      hot_seconds: defaults.activeSeconds,
      cold_seconds: global.seconds,
      auto_enabled: global.enabled,
    };
  } catch {
    return {
      hot_seconds: defaults.activeSeconds,
      cold_seconds: defaults.seconds,
      auto_enabled: defaults.enabled,
    };
  }
}

export function readServerPerfHistory(
  serverId: string = 'gpu',
  hoursInput: number = 12,
  maxPoints: number = 240,
): ServerPerfHistoryPayload {
  const hours = Number.isFinite(hoursInput) ? clamp(hoursInput, 0.25, 168) : 12;
  const sinceMs = Date.now() - Math.round(hours * 3600 * 1000);
  const cadence = resolveRefreshCadence(serverId);
  const db = openPerfDb();
  try {
    const rows = db.prepare(`
      SELECT * FROM server_perf_history
      WHERE server_id = ? AND ts_ms >= ?
      ORDER BY ts_ms ASC, id ASC
    `).all(serverId, sinceMs) as unknown as {
      id: number;
      server_id: string;
      ts_ms: number;
      source: PerfSampleSource;
      cpu_util_pct: number | null;
      cpu_load1: number | null;
      cpu_cores: number | null;
      cpu_load_ratio: number | null;
      cpu_pressure_pct: number;
      mem_used_pct: number | null;
      mem_free_gib: number | null;
      mem_total_gib: number | null;
      gpu_avg_util_pct: number | null;
      gpu_avg_vram_pct: number | null;
      gpu_available_count: number;
      gpu_total_count: number;
      self_procs: number;
      other_procs: number;
      crowding_pct: number;
      gpus_json: string;
    }[];

    const decoded: ServerPerfSample[] = rows.map((r) => {
      let gpus: PerfGpuPoint[] = [];
      try {
        const parsed = JSON.parse(r.gpus_json);
        if (Array.isArray(parsed)) gpus = parsed as PerfGpuPoint[];
      } catch {
        gpus = [];
      }
      return {
        id: r.id,
        server_id: r.server_id,
        ts_ms: r.ts_ms,
        source: r.source,
        cpu_util_pct: r.cpu_util_pct,
        cpu_load1: r.cpu_load1,
        cpu_cores: r.cpu_cores,
        cpu_load_ratio: r.cpu_load_ratio,
        cpu_pressure_pct: r.cpu_pressure_pct,
        mem_used_pct: r.mem_used_pct,
        mem_free_gib: r.mem_free_gib,
        mem_total_gib: r.mem_total_gib,
        gpu_avg_util_pct: r.gpu_avg_util_pct,
        gpu_avg_vram_pct: r.gpu_avg_vram_pct,
        gpu_available_count: r.gpu_available_count,
        gpu_total_count: r.gpu_total_count,
        self_procs: r.self_procs,
        other_procs: r.other_procs,
        crowding_pct: r.crowding_pct,
        gpus,
      };
    });

    // Uniform downsampling when history exceeds maxPoints (always preserving first & latest point)
    let samples = decoded;
    if (decoded.length > maxPoints && maxPoints >= 4) {
      const step = (decoded.length - 1) / (maxPoints - 1);
      samples = [];
      for (let i = 0; i < maxPoints; i++) {
        samples.push(decoded[Math.round(i * step)]);
      }
    }

    return {
      server_id: serverId,
      hours,
      ...cadence,
      samples,
    };
  } finally {
    db.close();
  }
}
