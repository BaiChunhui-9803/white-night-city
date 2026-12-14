import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contentDirectory } from '../db/content.ts';
import type { ServerExcludeSource, ServerRecoveryProbeReport } from '../data/experiment-console.ts';

export interface ServerHealthRecord {
  serverId: string;
  state: 'active' | 'excluded';
  excludeSource?: ServerExcludeSource;
  consecutiveFailures: number;
  lastFailureAt?: string | null;
  lastFailureReason?: string | null;
  lastSuccessAt?: string | null;
  lastProbe?: ServerRecoveryProbeReport | null;
}

export interface ExperimentServerFilterState {
  skippedServers: string[];
  reasons: Record<string, string>;
  health: Record<string, ServerHealthRecord>;
  updatedAt: string | null;
}

const VALID_SERVER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DEFAULT_AUTO_EXCLUDE_THRESHOLD = 2;

const CRITICAL_FAULT_PATTERNS = [
  /input\/output error/i,
  /errno\s*5\b/i,
  /read-only file system/i,
  /fatal python error/i,
  /nvidia-smi has failed/i,
  /unable to determine the device handle/i,
  /gpu is lost/i,
  /xid\s+\d+/i,
  /permission denied \(publickey/i,
  /connection refused/i,
];

export function isCriticalFaultMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return CRITICAL_FAULT_PATTERNS.some((pattern) => pattern.test(message));
}

function filterFilePath(): string {
  return join(contentDirectory(), 'experiment-server-filter.json');
}

function normalizeServerId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return VALID_SERVER_ID.test(trimmed) ? trimmed : null;
}

function normalizeReasons(raw: unknown, allowed: Set<string>): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = normalizeServerId(k);
    if (!id || !allowed.has(id)) continue;
    if (typeof v === 'string' && v.trim()) {
      out[id] = v.trim().slice(0, 280);
    }
  }
  return out;
}

function normalizeHealth(
  raw: unknown,
  skippedSet: Set<string>,
  reasons: Record<string, string>,
): Record<string, ServerHealthRecord> {
  const out: Record<string, ServerHealthRecord> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const id = normalizeServerId(k);
      if (!id || !v || typeof v !== 'object') continue;
      const rec = v as Partial<ServerHealthRecord>;
      const isSkipped = skippedSet.has(id);
      out[id] = {
        serverId: id,
        state: isSkipped ? 'excluded' : 'active',
        excludeSource: isSkipped
          ? (rec.excludeSource === 'auto-fault' ? 'auto-fault' : 'manual')
          : undefined,
        consecutiveFailures: Number.isInteger(rec.consecutiveFailures) && (rec.consecutiveFailures ?? 0) >= 0
          ? Number(rec.consecutiveFailures)
          : 0,
        lastFailureAt: typeof rec.lastFailureAt === 'string' ? rec.lastFailureAt : null,
        lastFailureReason: typeof rec.lastFailureReason === 'string' ? rec.lastFailureReason.slice(0, 280) : null,
        lastSuccessAt: typeof rec.lastSuccessAt === 'string' ? rec.lastSuccessAt : null,
        lastProbe: rec.lastProbe && typeof rec.lastProbe === 'object' ? rec.lastProbe : null,
      };
    }
  }
  for (const id of skippedSet) {
    if (!out[id]) {
      out[id] = {
        serverId: id,
        state: 'excluded',
        excludeSource: 'manual',
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastFailureReason: reasons[id] ?? null,
        lastSuccessAt: null,
        lastProbe: null,
      };
    }
  }
  return out;
}

export function readServerFilter(): ExperimentServerFilterState {
  const path = filterFilePath();
  if (!existsSync(path)) {
    return { skippedServers: [], reasons: {}, health: {}, updatedAt: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ExperimentServerFilterState>;
    const rawList = Array.isArray(parsed?.skippedServers) ? parsed.skippedServers : [];
    const normalized = [...new Set(rawList.map(normalizeServerId).filter((v): v is string => v !== null))].sort();
    const allowed = new Set(normalized);
    const reasons = normalizeReasons(parsed?.reasons, allowed);
    const health = normalizeHealth(parsed?.health, allowed, reasons);
    return {
      skippedServers: normalized,
      reasons,
      health,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch {
    return { skippedServers: [], reasons: {}, health: {}, updatedAt: null };
  }
}

export function readSkippedServerIds(): string[] {
  return readServerFilter().skippedServers;
}

export function isServerSkipped(serverId: string): boolean {
  const id = normalizeServerId(serverId);
  if (!id) return false;
  return readServerFilter().skippedServers.includes(id);
}

export function serverSkipReason(serverId: string): string | null {
  const id = normalizeServerId(serverId);
  if (!id) return null;
  const state = readServerFilter();
  if (!state.skippedServers.includes(id)) return null;
  return state.reasons[id] ?? '已在 Web 端勾选屏蔽（维护/故障避让），已跳过检测与命令。';
}

export function serverHealthRecord(serverId: string): ServerHealthRecord | null {
  const id = normalizeServerId(serverId);
  if (!id) return null;
  return readServerFilter().health[id] ?? null;
}

function writeFilterAtomic(state: ExperimentServerFilterState): ExperimentServerFilterState {
  const path = filterFilePath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
  return state;
}

export function setServerSkipped(
  serverId: string,
  skipped: boolean,
  reason?: string,
  source: ServerExcludeSource = 'manual',
): ExperimentServerFilterState {
  const id = normalizeServerId(serverId);
  if (!id) throw new Error('Invalid server id.');
  const current = readServerFilter();
  const nextSet = new Set(current.skippedServers);
  const nextReasons = { ...current.reasons };
  const nextHealth = { ...current.health };
  const prev = nextHealth[id] ?? {
    serverId: id,
    state: 'active',
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    lastSuccessAt: null,
    lastProbe: null,
  };
  const nowIso = new Date().toISOString();

  if (skipped) {
    nextSet.add(id);
    const resolvedReason = (typeof reason === 'string' && reason.trim())
      ? reason.trim().slice(0, 280)
      : (nextReasons[id] ?? '已在 Web 端勾选屏蔽（维护/故障避让），已跳过检测与命令。');
    nextReasons[id] = resolvedReason;
    nextHealth[id] = {
      ...prev,
      serverId: id,
      state: 'excluded',
      excludeSource: source,
      lastFailureAt: source === 'auto-fault' ? nowIso : prev.lastFailureAt ?? null,
      lastFailureReason: source === 'auto-fault' ? resolvedReason : prev.lastFailureReason ?? null,
    };
  } else {
    nextSet.delete(id);
    delete nextReasons[id];
    nextHealth[id] = {
      ...prev,
      serverId: id,
      state: 'active',
      excludeSource: undefined,
      consecutiveFailures: 0,
      lastSuccessAt: nowIso,
    };
  }

  const skippedServers = [...nextSet].sort();
  return writeFilterAtomic({
    skippedServers,
    reasons: normalizeReasons(nextReasons, nextSet),
    health: normalizeHealth(nextHealth, nextSet, nextReasons),
    updatedAt: nowIso,
  });
}

export function saveSkippedServerIds(
  skippedInput: unknown,
  reasonsInput?: Record<string, string>,
): ExperimentServerFilterState {
  if (!Array.isArray(skippedInput)) throw new Error('skippedServers must be an array of server IDs.');
  const current = readServerFilter();
  const normalized = [...new Set(skippedInput.map(normalizeServerId).filter((v): v is string => v !== null))].sort();
  const allowed = new Set(normalized);
  const mergedReasons: Record<string, string> = { ...current.reasons, ...(reasonsInput ?? {}) };
  for (const id of normalized) {
    if (!mergedReasons[id]) {
      mergedReasons[id] = '已在 Web 端勾选屏蔽（维护/故障避让），已跳过检测与命令。';
    }
  }
  const cleanReasons = normalizeReasons(mergedReasons, allowed);
  return writeFilterAtomic({
    skippedServers: normalized,
    reasons: cleanReasons,
    health: normalizeHealth(current.health, allowed, cleanReasons),
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Dynamic health tracking: record a healthy observation for a server
 * (clears consecutive failure streak and auto-heals stale 'auto-fault' exclusions
 * caused by brief concurrent network blips, while strictly preserving 'manual' exclusions).
 */
export function recordServerHealthy(serverId: string): ExperimentServerFilterState {
  const id = normalizeServerId(serverId);
  if (!id) return readServerFilter();
  const current = readServerFilter();
  const prev = current.health[id];
  const nowIso = new Date().toISOString();
  const isSkipped = current.skippedServers.includes(id);
  const shouldAutoHeal = isSkipped && prev?.excludeSource === 'auto-fault';

  // Avoid unnecessary disk churn if already clean and recently updated
  if (
    !shouldAutoHeal
    && prev
    && prev.state === 'active'
    && prev.consecutiveFailures === 0
    && prev.lastSuccessAt
    && Date.now() - Date.parse(prev.lastSuccessAt) < 30_000
  ) {
    return current;
  }
  const skippedSet = new Set(current.skippedServers);
  const nextReasons = { ...current.reasons };
  if (shouldAutoHeal) {
    skippedSet.delete(id);
    delete nextReasons[id];
  }
  const stillSkipped = skippedSet.has(id);
  const nextHealth: Record<string, ServerHealthRecord> = {
    ...current.health,
    [id]: {
      ...(prev ?? { serverId: id, state: 'active', consecutiveFailures: 0, lastProbe: null }),
      serverId: id,
      state: stillSkipped ? 'excluded' : 'active',
      excludeSource: stillSkipped ? (prev?.excludeSource ?? 'manual') : undefined,
      consecutiveFailures: 0,
      lastSuccessAt: nowIso,
    },
  };
  const skippedServers = [...skippedSet].sort();
  return writeFilterAtomic({
    skippedServers,
    reasons: normalizeReasons(nextReasons, skippedSet),
    health: normalizeHealth(nextHealth, skippedSet, nextReasons),
    updatedAt: nowIso,
  });
}

/**
 * Dynamic Normal → Fault transition:
 * Tracks consecutive probe/refresh failures on an active server.
 * Auto-excludes the server into skippedServers when a critical fault occurs
 * or consecutiveFailures reaches the threshold (default 2).
 *
 * When `minGapMs > 0` is supplied for non-critical transient errors, simultaneous
 * failures arriving within the same burst window are coalesced into a single count
 * so one brief campus network blip across parallel UI requests cannot trigger an
 * immediate false-positive lockout.
 */
export function recordServerFailure(
  serverId: string,
  reason: string,
  options: { critical?: boolean; threshold?: number; minGapMs?: number } = {},
): { autoExcluded: boolean; consecutiveFailures: number; coalesced?: boolean; state: ExperimentServerFilterState } {
  const id = normalizeServerId(serverId);
  const current = readServerFilter();
  if (!id) return { autoExcluded: false, consecutiveFailures: 0, state: current };

  const threshold = Math.max(1, Math.round(options.threshold ?? DEFAULT_AUTO_EXCLUDE_THRESHOLD));
  const minGapMs = Math.max(0, Math.round(options.minGapMs ?? 0));
  const cleanReason = (reason || '服务器探针失败').trim().slice(0, 220);
  const critical = options.critical ?? isCriticalFaultMessage(cleanReason);
  const prev = current.health[id] ?? {
    serverId: id,
    state: current.skippedServers.includes(id) ? 'excluded' : 'active',
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    lastSuccessAt: null,
    lastProbe: null,
  };
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const prevFailMs = prev.lastFailureAt ? Date.parse(prev.lastFailureAt) : NaN;
  const coalesced = !critical
    && minGapMs > 0
    && prev.consecutiveFailures >= 1
    && Number.isFinite(prevFailMs)
    && (nowMs - prevFailMs) >= 0
    && (nowMs - prevFailMs) < minGapMs;

  const nextFailures = coalesced ? prev.consecutiveFailures : prev.consecutiveFailures + 1;
  const alreadySkipped = current.skippedServers.includes(id);
  const shouldAutoExclude = !alreadySkipped && (critical || nextFailures >= threshold);

  const nextSet = new Set(current.skippedServers);
  const nextReasons = { ...current.reasons };
  if (shouldAutoExclude) {
    nextSet.add(id);
    nextReasons[id] = critical
      ? `自动排除（致命故障）：${cleanReason}`
      : `自动排除（连续异常 ${nextFailures} 次）：${cleanReason}`;
  }

  const isExcludedNow = nextSet.has(id);
  const nextHealth: Record<string, ServerHealthRecord> = {
    ...current.health,
    [id]: {
      ...prev,
      serverId: id,
      state: isExcludedNow ? 'excluded' : 'active',
      excludeSource: shouldAutoExclude
        ? 'auto-fault'
        : isExcludedNow
          ? (prev.excludeSource ?? 'manual')
          : undefined,
      consecutiveFailures: nextFailures,
      lastFailureAt: coalesced ? (prev.lastFailureAt ?? nowIso) : nowIso,
      lastFailureReason: cleanReason,
    },
  };

  const skippedServers = [...nextSet].sort();
  const saved = writeFilterAtomic({
    skippedServers,
    reasons: normalizeReasons(nextReasons, nextSet),
    health: normalizeHealth(nextHealth, nextSet, nextReasons),
    updatedAt: nowIso,
  });

  return {
    autoExcluded: shouldAutoExclude,
    consecutiveFailures: nextFailures,
    ...(coalesced ? { coalesced: true } : {}),
    state: saved,
  };
}

/**
 * Dynamic Fault → Normal (or Stay Excluded) transition driven by the two-layer recovery probe:
 * - restored=true (Layer 1 & Layer 2 both passed): removes from skippedServers & resumes monitoring
 * - restored=false (Layer 1 or Layer 2 failed): keeps in skippedServers with updated diagnosis
 */
export function recordRecoveryProbeResult(report: ServerRecoveryProbeReport): ExperimentServerFilterState {
  const id = normalizeServerId(report.serverId);
  if (!id) throw new Error('Invalid server id.');
  const current = readServerFilter();
  const nextSet = new Set(current.skippedServers);
  const nextReasons = { ...current.reasons };
  const prev = current.health[id] ?? {
    serverId: id,
    state: nextSet.has(id) ? 'excluded' : 'active',
    excludeSource: nextSet.has(id) ? 'manual' : undefined,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    lastSuccessAt: null,
    lastProbe: null,
  };

  if (report.restored) {
    nextSet.delete(id);
    delete nextReasons[id];
  } else {
    nextSet.add(id);
    nextReasons[id] = report.message.slice(0, 280);
  }

  const nextHealth: Record<string, ServerHealthRecord> = {
    ...current.health,
    [id]: {
      ...prev,
      serverId: id,
      state: report.restored ? 'active' : 'excluded',
      excludeSource: report.restored ? undefined : (prev.excludeSource ?? 'auto-fault'),
      consecutiveFailures: report.restored ? 0 : Math.max(1, prev.consecutiveFailures),
      lastSuccessAt: report.restored ? report.checkedAt : prev.lastSuccessAt ?? null,
      lastFailureAt: report.restored ? prev.lastFailureAt ?? null : report.checkedAt,
      lastFailureReason: report.restored ? prev.lastFailureReason ?? null : report.message.slice(0, 280),
      lastProbe: report,
    },
  };

  const skippedServers = [...nextSet].sort();
  return writeFilterAtomic({
    skippedServers,
    reasons: normalizeReasons(nextReasons, nextSet),
    health: normalizeHealth(nextHealth, nextSet, nextReasons),
    updatedAt: report.checkedAt,
  });
}
