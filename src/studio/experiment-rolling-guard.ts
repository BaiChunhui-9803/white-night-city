export type RollingGuardTier = 'relaxed' | 'balanced' | 'cautious' | 'throttled';

export interface RollingGuardSampleLike {
  ts_ms: number;
  crowding_pct: number;
  cpu_pressure_pct: number;
  mem_free_gib: number | null;
  mem_total_gib: number | null;
}

export interface RollingDispatchGuardVerdict {
  tier: RollingGuardTier;
  label: string;
  short: string;
  tone: 'idle' | 'balanced' | 'warm' | 'hot';
  scale_multiplier: number;
  recommended_cpu_workers: number;
  recommended_gpu_workers_per_card: number;
  recommended_wave_step: number;
  window_minutes: number;
  sample_count: number;
  avg_crowding_pct: number | null;
  p80_crowding_pct: number | null;
  avg_cpu_pressure_pct: number | null;
  min_mem_free_gib: number | null;
  reason: string;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function percentileNum(vals: number[], q: number): number {
  if (!vals.length) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Pure (browser- and Node-safe) evaluator for rolling-window tiered dynamic dispatch.
 * Ignores isolated 1-sample transients via window mean + p80, while scaling up
 * dispatch capacity when sustained pressure stays relaxed or balanced.
 */
export function evaluateRollingDispatchGuard(
  samples: readonly RollingGuardSampleLike[],
  options?: { windowMinutes?: number; nowMs?: number },
): RollingDispatchGuardVerdict {
  const windowMinutes = Math.max(5, Math.min(180, options?.windowMinutes ?? 30));
  const nowMs = options?.nowMs ?? (samples.length ? samples[samples.length - 1].ts_ms : Date.now());
  const cutoff = nowMs - windowMinutes * 60_000;
  const recent = samples.filter((s) => s.ts_ms >= cutoff);
  const active = recent.length >= 2 ? recent : samples.slice(-Math.min(samples.length, 10));

  if (!active.length) {
    return {
      tier: 'balanced',
      label: '均衡 · 中等规模',
      short: '均衡',
      tone: 'balanced',
      scale_multiplier: 0.72,
      recommended_cpu_workers: 64,
      recommended_gpu_workers_per_card: 8,
      recommended_wave_step: 6,
      window_minutes: windowMinutes,
      sample_count: 0,
      avg_crowding_pct: null,
      p80_crowding_pct: null,
      avg_cpu_pressure_pct: null,
      min_mem_free_gib: null,
      reason: '暂无近窗采样，采用默认均衡规模',
    };
  }

  const crowdVals = active.map((s) => s.crowding_pct).filter((v) => Number.isFinite(v));
  const cpuVals = active.map((s) => s.cpu_pressure_pct).filter((v) => Number.isFinite(v));
  const memVals = active
    .map((s) => s.mem_free_gib)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const avgCrowd = crowdVals.length ? round1(crowdVals.reduce((a, b) => a + b, 0) / crowdVals.length) : 0;
  const p80Crowd = crowdVals.length ? round1(percentileNum(crowdVals, 0.8)) : 0;
  const avgCpu = cpuVals.length ? round1(cpuVals.reduce((a, b) => a + b, 0) / cpuVals.length) : 0;
  const minMem = memVals.length ? round1(Math.min(...memVals)) : null;

  const latestTotalMem = active[active.length - 1].mem_total_gib;
  const isLargeServer = latestTotalMem !== null && latestTotalMem >= 128;
  const memEmergency = isLargeServer && minMem !== null && minMem < 48;

  if (memEmergency || avgCrowd >= 86 || p80Crowd >= 93) {
    return {
      tier: 'throttled',
      label: '拥挤限流 · 暂缓新增',
      short: '限流',
      tone: 'hot',
      scale_multiplier: 0.0,
      recommended_cpu_workers: 12,
      recommended_gpu_workers_per_card: 2,
      recommended_wave_step: 1,
      window_minutes: windowMinutes,
      sample_count: active.length,
      avg_crowding_pct: avgCrowd,
      p80_crowding_pct: p80Crowd,
      avg_cpu_pressure_pct: avgCpu,
      min_mem_free_gib: minMem,
      reason: memEmergency
        ? `近窗可用内存低至 ${minMem} GiB，触发应急限流（保活已有任务）`
        : `近 ${windowMinutes} 分均拥挤 ${avgCrowd}% / P80 ${p80Crowd}%，暂缓新增`,
    };
  }

  if (avgCrowd < 45 && p80Crowd < 58 && (!isLargeServer || minMem === null || minMem >= 110)) {
    return {
      tier: 'relaxed',
      label: '宽松 · 大规模派发',
      short: '宽松',
      tone: 'idle',
      scale_multiplier: 1.0,
      recommended_cpu_workers: 96,
      recommended_gpu_workers_per_card: 10,
      recommended_wave_step: 8,
      window_minutes: windowMinutes,
      sample_count: active.length,
      avg_crowding_pct: avgCrowd,
      p80_crowding_pct: p80Crowd,
      avg_cpu_pressure_pct: avgCpu,
      min_mem_free_gib: minMem,
      reason: `近 ${windowMinutes} 分持续宽松（均拥挤 ${avgCrowd}% / P80 ${p80Crowd}%），支持全速大规模派发`,
    };
  }

  if (avgCrowd < 72 && p80Crowd < 82 && (!isLargeServer || minMem === null || minMem >= 72)) {
    return {
      tier: 'balanced',
      label: '均衡 · 中等规模派发',
      short: '均衡',
      tone: 'balanced',
      scale_multiplier: 0.72,
      recommended_cpu_workers: 64,
      recommended_gpu_workers_per_card: 8,
      recommended_wave_step: 6,
      window_minutes: windowMinutes,
      sample_count: active.length,
      avg_crowding_pct: avgCrowd,
      p80_crowding_pct: p80Crowd,
      avg_cpu_pressure_pct: avgCpu,
      min_mem_free_gib: minMem,
      reason: `近 ${windowMinutes} 分运行均衡（均拥挤 ${avgCrowd}% / P80 ${p80Crowd}%），支持中等规模平滑派发`,
    };
  }

  return {
    tier: 'cautious',
    label: '偏紧 · 小规模补位',
    short: '偏紧',
    tone: 'warm',
    scale_multiplier: 0.4,
    recommended_cpu_workers: 28,
    recommended_gpu_workers_per_card: 4,
    recommended_wave_step: 2,
    window_minutes: windowMinutes,
    sample_count: active.length,
    avg_crowding_pct: avgCrowd,
    p80_crowding_pct: p80Crowd,
    avg_cpu_pressure_pct: avgCpu,
    min_mem_free_gib: minMem,
    reason: `近 ${windowMinutes} 分负载偏紧（均拥挤 ${avgCrowd}% / P80 ${p80Crowd}%），自动缩至小规模谨慎补位`,
  };
}
