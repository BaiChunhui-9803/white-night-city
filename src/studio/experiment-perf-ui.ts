import type { ServerLiveTelemetry, V15DispatchPolicy } from './experiment-distributed-store';
import type { PerfGpuPoint, PerfSampleSource, ServerPerfHistoryPayload, ServerPerfSample } from './experiment-perf-store';
import { evaluateRollingDispatchGuard } from './experiment-rolling-guard';
import { agencyScene, sceneHash } from '../data/interiors';
import { refreshLabel } from '../data/refresh';

export type PerfChannelId = 'overview' | 'cpu' | `gpu:${number}`;

export interface PerfSeriesDef {
  key: string;
  label: string;
  color: string;
  fill?: string;
  dashed?: boolean;
  strokeWidth?: number;
  values: (number | null)[];
}

export interface PerfThresholdLine {
  yPct: number;
  label: string;
  color: string;
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v.toFixed(1)}%`;
}

function fmtClockShort(ms: number, includeDate: boolean): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  return includeDate ? `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${hm}` : hm;
}

function sourceLabel(src: PerfSampleSource): string {
  if (src === 'cold') return '冷采集';
  if (src === 'manual') return '手动采样';
  return '热采集';
}

export function crowdingVerdict(pct: number | null | undefined): {
  label: string;
  short: string;
  tone: 'idle' | 'balanced' | 'warm' | 'hot';
  color: string;
} {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return { label: '待采样', short: '—', tone: 'idle', color: '#8ba8a1' };
  }
  if (pct < 45) return { label: '宽松低拥挤', short: '宽松', tone: 'idle', color: '#38c172' };
  if (pct < 75) return { label: '高效均衡', short: '均衡', tone: 'balanced', color: '#4da3ff' };
  if (pct < 90) return { label: '偏拥挤', short: '偏挤', tone: 'warm', color: '#e2bd6b' };
  return { label: '重度拥挤', short: '拥挤', tone: 'hot', color: '#e06b6b' };
}

function avgOf(values: (number | null)[]): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!valid.length) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function maxOf(values: (number | null)[]): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!valid.length) return null;
  return Math.max(...valid);
}

function gpuPointOf(sample: ServerPerfSample, gpuIndex: number): PerfGpuPoint | undefined {
  return sample.gpus.find((g) => g.index === gpuIndex);
}

function renderMiniSparkline(values: (number | null)[], color: string, secondary?: (number | null)[]): string {
  const w = 56;
  const h = 24;
  const pts: { x: number; y: number }[] = [];
  const validCount = values.filter((v) => v !== null && Number.isFinite(v)).length;
  const n = values.length;
  if (validCount === 0) {
    return `<svg class="perf-mini-svg" viewBox="0 0 ${w} ${h}" aria-hidden="true"><line x1="1" y1="${h - 2}" x2="${w - 1}" y2="${h - 2}" stroke="#274147" stroke-width="1"/></svg>`;
  }
  const mapX = (i: number) => (n <= 1 ? w - 4 : 2 + (i / (n - 1)) * (w - 4));
  const mapY = (v: number) => h - 2 - (Math.max(0, Math.min(100, v)) / 100) * (h - 4);

  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) continue;
    pts.push({ x: mapX(i), y: mapY(v) });
  }
  let linePath = '';
  let areaPath = '';
  if (pts.length === 1) {
    const p = pts[0];
    linePath = `M 2 ${p.y.toFixed(1)} L ${w - 2} ${p.y.toFixed(1)}`;
    areaPath = `${linePath} L ${w - 2} ${h - 1} L 2 ${h - 1} Z`;
  } else {
    linePath = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${h - 1} L ${pts[0].x.toFixed(1)} ${h - 1} Z`;
  }

  let secPath = '';
  if (secondary && secondary.length === n) {
    const spts: { x: number; y: number }[] = [];
    for (let i = 0; i < n; i++) {
      const v = secondary[i];
      if (v === null || !Number.isFinite(v)) continue;
      spts.push({ x: mapX(i), y: mapY(v) });
    }
    if (spts.length >= 2) {
      secPath = `<path d="${spts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')}" fill="none" stroke="#f0a94c" stroke-width="1.1" stroke-opacity="0.85" />`;
    }
  }

  return `
    <svg class="perf-mini-svg" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <line x1="1" y1="${mapY(75).toFixed(1)}" x2="${w - 1}" y2="${mapY(75).toFixed(1)}" stroke="#294348" stroke-dasharray="2 2" stroke-width="0.7" />
      <path d="${areaPath}" fill="${color}" fill-opacity="0.18" />
      <path d="${linePath}" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round" />
      ${secPath}
    </svg>`;
}

function buildMainChartSvg(
  samples: ServerPerfSample[],
  series: PerfSeriesDef[],
  thresholds: PerfThresholdLine[],
  includeDate: boolean,
  uidPrefix: string,
): { svg: string; xCoords: number[]; padL: number; padR: number; padT: number; padB: number; width: number; height: number } {
  const width = 760;
  const height = 252;
  const padL = 36;
  const padR = 14;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const yOf = (pct: number) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const n = samples.length;
  const minTs = n > 0 ? samples[0].ts_ms : Date.now() - 3600_000;
  const maxTs = n > 0 ? samples[n - 1].ts_ms : Date.now();
  const spanMs = maxTs - minTs;
  const xCoords: number[] = samples.map((s, i) => {
    if (n <= 1) return padL + plotW * 0.92;
    if (spanMs > 1000) return padL + ((s.ts_ms - minTs) / spanMs) * plotW;
    return padL + (i / (n - 1)) * plotW;
  });

  // Subtle crowding danger bands (75-90% amber tint, 90-100% red tint)
  const y90 = yOf(90);
  const y75 = yOf(75);
  const y100 = yOf(100);
  const bands = `
    <rect x="${padL}" y="${y100.toFixed(1)}" width="${plotW}" height="${(y90 - y100).toFixed(1)}" fill="rgba(224, 107, 107, 0.065)" />
    <rect x="${padL}" y="${y90.toFixed(1)}" width="${plotW}" height="${(y75 - y90).toFixed(1)}" fill="rgba(226, 189, 107, 0.045)" />
  `;

  // Task-Manager oscilloscope gridlines
  const hTicks = [0, 25, 50, 75, 100];
  const hGrid = hTicks.map((t) => {
    const y = yOf(t).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="#1b343b" stroke-width="1" />
      <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" class="perf-axis-txt">${t}%</text>`;
  }).join('');

  const vCount = 6;
  const vGrid = Array.from({ length: vCount + 1 }, (_, idx) => {
    const x = padL + (idx / vCount) * plotW;
    const tMs = n > 1 && spanMs > 0 ? minTs + (idx / vCount) * spanMs : maxTs - ((vCount - idx) / vCount) * 30 * 60_000;
    const anchor = idx === 0 ? 'start' : idx === vCount ? 'end' : 'middle';
    return `
      <line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#172e34" stroke-width="1" />
      <text x="${x.toFixed(1)}" y="${height - 6}" text-anchor="${anchor}" class="perf-axis-txt">${esc(fmtClockShort(tMs, includeDate))}</text>`;
  }).join('');

  // Threshold dashed reference lines
  const thresholdSvg = thresholds.map((th) => {
    const y = yOf(th.yPct).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="${th.color}" stroke-width="1.1" stroke-dasharray="5 4" stroke-opacity="0.82" />
      <text x="${padL + plotW - 4}" y="${(Number(y) - 3).toFixed(1)}" text-anchor="end" fill="${th.color}" class="perf-ref-txt">${esc(th.label)}</text>`;
  }).join('');

  // Gradients & curves
  const defs = series.filter((s) => s.fill).map((s, idx) => `
    <linearGradient id="${uidPrefix}-grad-${idx}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${s.color}" stop-opacity="0.28" />
      <stop offset="100%" stop-color="${s.color}" stop-opacity="0.02" />
    </linearGradient>`).join('');

  let gradCounter = 0;
  const curvesSvg = series.map((s) => {
    const gradId = s.fill ? `${uidPrefix}-grad-${gradCounter++}` : '';
    const segments: { x: number; y: number; i: number }[][] = [];
    let cur: { x: number; y: number; i: number }[] = [];
    for (let i = 0; i < n; i++) {
      const v = s.values[i];
      if (v === null || !Number.isFinite(v)) {
        if (cur.length) { segments.push(cur); cur = []; }
        continue;
      }
      cur.push({ x: xCoords[i], y: yOf(v), i });
    }
    if (cur.length) segments.push(cur);
    if (!segments.length) return '';

    const parts: string[] = [];
    for (const seg of segments) {
      if (seg.length === 1) {
        const p = seg[0];
        parts.push(`<line x1="${padL}" y1="${p.y.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${s.color}" stroke-width="1.2" stroke-dasharray="3 3" stroke-opacity="0.65" />`);
        parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" fill="${s.color}" stroke="#09141a" stroke-width="1.2" />`);
      } else {
        const dLine = seg.map((p, k) => `${k === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
        if (gradId) {
          const dArea = `${dLine} L ${seg[seg.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${seg[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
          parts.push(`<path d="${dArea}" fill="url(#${gradId})" />`);
        }
        parts.push(`<path d="${dLine}" fill="none" stroke="${s.color}" stroke-width="${s.strokeWidth ?? 1.8}" ${s.dashed ? 'stroke-dasharray="5 3"' : ''} stroke-linejoin="round" stroke-linecap="round" />`);
      }
    }

    // Sample cadence dots when point count is readable (solid=hot/manual, hollow=cold)
    if (n >= 2 && n <= 48 && !s.dashed) {
      for (const seg of segments) {
        for (const p of seg) {
          const isCold = samples[p.i].source === 'cold';
          parts.push(isCold
            ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#09141a" stroke="${s.color}" stroke-width="1.3" />`
            : `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="1.9" fill="${s.color}" />`);
        }
      }
    }
    return parts.join('');
  }).join('');

  const singleNote = n <= 1
    ? `<text x="${padL + 10}" y="${padT + 18}" class="perf-empty-txt">${n === 0 ? '尚无历史采样点，正在采集首个样本…' : '已记录首个实时点：页面开启期间将按热频自动绘制连续趋势，关闭后由后台冷频低耗留档'}</text>`
    : '';

  const svg = `
    <svg class="perf-main-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="服务器利用率与拥挤度趋势图">
      <defs>${defs}</defs>
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#09141a" stroke="#28464d" stroke-width="1" />
      ${bands}
      ${hGrid}
      ${vGrid}
      ${thresholdSvg}
      ${curvesSvg}
      ${singleNote}
      <g class="perf-hover-layer" style="display:none;">
        <line class="perf-crosshair" x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#8dd8c2" stroke-width="1" stroke-dasharray="3 2" />
        ${series.map((s) => `<circle class="perf-hover-dot" data-series-key="${esc(s.key)}" cx="0" cy="0" r="3.8" fill="${s.color}" stroke="#09141a" stroke-width="1.5" />`).join('')}
      </g>
      <rect class="perf-hit-rect" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" />
    </svg>`;

  return { svg, xCoords, padL, padR, padT, padB, width, height };
}

export interface PerfMonitorRenderInput {
  serverId: 'gpu' | 'cpu' | 'local';
  history: ServerPerfHistoryPayload | null;
  telemetry: ServerLiveTelemetry | null;
  policy: V15DispatchPolicy | null;
  selectedChannel: PerfChannelId;
  hours: number;
  open: boolean;
  hotSecondsOverride?: number;
  coldSecondsOverride?: number;
  autoEnabledOverride?: boolean;
}

export function renderPerfMonitorSection(input: PerfMonitorRenderInput): string {
  const { serverId, history, telemetry, policy, hours, open } = input;
  const samples = history?.samples ?? [];
  const latest = samples.length ? samples[samples.length - 1] : null;

  const hasGpus = (telemetry?.gpus.length ?? 0) > 0 || (latest?.gpus.length ?? 0) > 0;
  let channel: PerfChannelId = input.selectedChannel;
  if (!hasGpus && (channel === 'overview' || channel.startsWith('gpu:'))) {
    channel = 'cpu';
  }
  const gpuIndices: number[] = telemetry?.gpus.length
    ? telemetry.gpus.map((g) => g.index)
    : latest?.gpus.length
      ? latest.gpus.map((g) => g.index)
      : [];

  if (channel.startsWith('gpu:')) {
    const gNum = Number(channel.slice(4));
    if (!gpuIndices.includes(gNum)) channel = hasGpus ? 'overview' : 'cpu';
  }

  const hotSec = input.hotSecondsOverride ?? history?.hot_seconds ?? 60;
  const coldSec = input.coldSecondsOverride ?? history?.cold_seconds ?? 3600;
  const autoOn = input.autoEnabledOverride ?? history?.auto_enabled ?? true;
  const includeDate = hours >= 24;

  // Build left rail items (Windows Task Manager style)
  interface RailItem {
    id: PerfChannelId;
    title: string;
    sub: string;
    spark: string;
    verdict: ReturnType<typeof crowdingVerdict>;
    relayCount: number;
  }
  const allStandbyRelays = (telemetry?.relay_queue ?? []).filter((r) => r.state === 'standby');
  const railItems: RailItem[] = [];
  if (hasGpus) {
    const utilSeries = samples.map((s) => s.gpu_avg_util_pct);
    const crowdSeries = samples.map((s) => s.crowding_pct);
    const curUtil = latest?.gpu_avg_util_pct ?? (telemetry?.gpus.length ? telemetry.gpus.reduce((a, g) => a + g.util_pct, 0) / telemetry.gpus.length : null);
    const curCrowd = latest?.crowding_pct ?? null;
    const v = crowdingVerdict(curCrowd);
    railItems.push({
      id: 'overview',
      title: '集群总览',
      sub: `算力 ${curUtil !== null ? `${Math.round(curUtil)}%` : '—'} · 拥挤 ${curCrowd !== null ? `${Math.round(curCrowd)}%` : '—'}${allStandbyRelays.length ? ` · 接力×${allStandbyRelays.length}` : ''}`,
      spark: renderMiniSparkline(utilSeries, '#38c172', crowdSeries),
      verdict: v,
      relayCount: allStandbyRelays.length,
    });
  }
  {
    const cpuPSeries = samples.map((s) => s.cpu_pressure_pct);
    const curRatio = telemetry?.cpu.load_ratio ?? latest?.cpu_load_ratio ?? null;
    const curMem = telemetry && telemetry.cpu.mem_total_gib > 0
      ? ((telemetry.cpu.mem_total_gib - telemetry.cpu.mem_free_gib) / telemetry.cpu.mem_total_gib) * 100
      : latest?.mem_used_pct ?? null;
    const curCpuP = latest?.cpu_pressure_pct ?? (curRatio !== null ? Math.min(100, (curRatio / 1.75) * 100) : null);
    railItems.push({
      id: 'cpu',
      title: 'CPU / 内存',
      sub: curRatio !== null
        ? `负载 ${curRatio.toFixed(2)}× · 内存 ${curMem !== null ? `${Math.round(curMem)}%` : '—'}`
        : `CPU ${latest?.cpu_util_pct != null ? `${Math.round(latest.cpu_util_pct)}%` : '—'} · 内存 ${curMem !== null ? `${Math.round(curMem)}%` : '—'}`,
      spark: renderMiniSparkline(cpuPSeries, '#4da3ff'),
      verdict: crowdingVerdict(curCpuP),
      relayCount: 0,
    });
  }
  for (const gIdx of gpuIndices) {
    const liveGpu = telemetry?.gpus.find((g) => g.index === gIdx);
    const latestGpu = latest ? gpuPointOf(latest, gIdx) : undefined;
    const utilVals = samples.map((s) => gpuPointOf(s, gIdx)?.util_pct ?? null);
    const crowdVals = samples.map((s) => gpuPointOf(s, gIdx)?.crowding_pct ?? null);
    const curUtil = liveGpu?.util_pct ?? latestGpu?.util_pct ?? null;
    const curFreeG = liveGpu ? (liveGpu.free_mib / 1024).toFixed(1) : latestGpu ? (latestGpu.free_mib / 1024).toFixed(1) : '?';
    const curCrowd = latestGpu?.crowding_pct ?? null;
    const v = crowdingVerdict(curCrowd);
    const gRelays = (liveGpu?.relay_jobs ?? []).filter((r) => r.state === 'standby').length;
    railItems.push({
      id: `gpu:${gIdx}`,
      title: `GPU ${gIdx}`,
      sub: `${curUtil !== null ? `${Math.round(curUtil)}%` : '—'} · 余 ${curFreeG}G${gRelays > 0 ? ` · 接力×${gRelays}` : ''}`,
      spark: renderMiniSparkline(utilVals, gRelays > 0 ? '#a87cff' : v.color, crowdVals),
      verdict: v,
      relayCount: gRelays,
    });
  }

  // Build selected channel series, thresholds, title & stats
  let channelTitle = '';
  let channelSubtitle = '';
  let currentCrowding: number | null = null;
  let series: PerfSeriesDef[] = [];
  let thresholds: PerfThresholdLine[] = [];
  let statCells: { label: string; value: string; sub: string; accent?: string }[] = [];

  const minFreeMib = policy?.min_gpu_free_mib ?? 4096;
  const maxSharedUtil = policy?.max_gpu_util_pct ?? 80;
  const maxCpuRatio = policy?.max_cpu_load_ratio ?? 1.75;

  if (channel === 'overview') {
    const utilVals = samples.map((s) => s.gpu_avg_util_pct);
    const vramVals = samples.map((s) => s.gpu_avg_vram_pct);
    const crowdVals = samples.map((s) => s.crowding_pct);
    const cpuVals = samples.map((s) => s.cpu_pressure_pct);
    currentCrowding = latest?.crowding_pct ?? null;
    const hostLabel = serverId === 'local' ? '本机 Windows' : serverId.toUpperCase();
    channelTitle = `集群综合性能 · ${hostLabel} (${gpuIndices.length} 卡 + ${telemetry?.cpu.cores ?? latest?.cpu_cores ?? '?'} 核)`;
    channelSubtitle = '评估调度后的算力吃满度（绿/蓝）与集群拥挤度（琥珀/红）协同变化';
    series = [
      { key: 'util', label: 'GPU 平均算力', color: '#38c172', fill: '1', strokeWidth: 2.0, values: utilVals },
      { key: 'vram', label: 'GPU 显存占用', color: '#4da3ff', fill: '1', strokeWidth: 1.7, values: vramVals },
      { key: 'crowd', label: '综合拥挤度', color: '#f0a94c', strokeWidth: 2.2, values: crowdVals },
      { key: 'cpu', label: 'CPU 负载压力', color: '#b892ff', dashed: true, strokeWidth: 1.4, values: cpuVals },
    ];
    thresholds = [
      { yPct: 90, label: '90% 高拥挤线', color: '#e06b6b' },
      { yPct: 75, label: '75% 拥挤警戒', color: '#d9b563' },
    ];
    const availNow = telemetry?.gpus.length
      ? telemetry.gpus.filter((g) => g.usability === 'idle' || g.usability === 'own_usable' || g.usability === 'shared_usable').length
      : (latest?.gpu_available_count ?? 0);
    const totalG = telemetry?.gpus.length || latest?.gpu_total_count || gpuIndices.length;
    const selfProcsNow = telemetry?.gpus.length
      ? telemetry.gpus.reduce((s, g) => s + g.self_procs, 0)
      : (latest?.self_procs ?? 0);
    const otherProcsNow = telemetry?.gpus.length
      ? telemetry.gpus.reduce((s, g) => s + g.other_procs, 0)
      : (latest?.other_procs ?? 0);
    const ratioNow = telemetry?.cpu.load_ratio ?? latest?.cpu_load_ratio;
    const memUsedNow = telemetry && telemetry.cpu.mem_total_gib > 0
      ? ((telemetry.cpu.mem_total_gib - telemetry.cpu.mem_free_gib) / telemetry.cpu.mem_total_gib) * 100
      : latest?.mem_used_pct;
    statCells = [
      { label: 'GPU 平均算力', value: fmtPct(latest?.gpu_avg_util_pct), sub: `窗均值 ${fmtPct(avgOf(utilVals))} · 峰值 ${fmtPct(maxOf(utilVals))}`, accent: '#38c172' },
      { label: 'GPU 显存占用', value: fmtPct(latest?.gpu_avg_vram_pct), sub: `窗均值 ${fmtPct(avgOf(vramVals))} · 峰值 ${fmtPct(maxOf(vramVals))}`, accent: '#4da3ff' },
      { label: '综合拥挤度', value: fmtPct(currentCrowding), sub: `窗均值 ${fmtPct(avgOf(crowdVals))} · 峰值 ${fmtPct(maxOf(crowdVals))}`, accent: crowdingVerdict(currentCrowding).color },
      { label: '当前可用 GPU', value: `${availNow} / ${totalG}`, sub: `本人进程 ${selfProcsNow} · 他用户 ${otherProcsNow}` },
      { label: 'CPU 负载压力', value: ratioNow != null ? `${ratioNow.toFixed(2)}×` : fmtPct(latest?.cpu_util_pct), sub: `压力 ${fmtPct(latest?.cpu_pressure_pct)} · 内存 ${fmtPct(memUsedNow)}`, accent: '#b892ff' },
    ];
  } else if (channel === 'cpu') {
    const cpuVals = samples.map((s) => s.cpu_pressure_pct);
    const memVals = samples.map((s) => s.mem_used_pct);
    const crowdVals = samples.map((s) => s.crowding_pct);
    currentCrowding = latest?.cpu_pressure_pct ?? null;
    const cores = telemetry?.cpu.cores ?? latest?.cpu_cores ?? '?';
    const hostLabel = serverId === 'local' ? '本机 Windows' : `${serverId.toUpperCase()} 服务器`;
    channelTitle = `${hostLabel} · CPU 负载与内存性能 (${cores} 核)`;
    channelSubtitle = `CPU 负载压力以调度上限 ${maxCpuRatio}× 为 100% 标定，配合内存占用评估 CPU 队列拥挤度`;
    series = [
      { key: 'cpu', label: 'CPU 负载压力', color: '#38c172', fill: '1', strokeWidth: 2.0, values: cpuVals },
      { key: 'mem', label: '内存占用率', color: '#4da3ff', fill: '1', strokeWidth: 1.7, values: memVals },
      { key: 'crowd', label: '综合拥挤度', color: '#f0a94c', strokeWidth: 2.0, values: crowdVals },
    ];
    thresholds = [
      { yPct: 85, label: '85% 警戒线', color: '#d9b563' },
    ];
    const ratioNow = telemetry?.cpu.load_ratio ?? latest?.cpu_load_ratio;
    const memFreeG = telemetry?.cpu.mem_free_gib ?? latest?.mem_free_gib;
    const memTotG = telemetry?.cpu.mem_total_gib ?? latest?.mem_total_gib;
    statCells = [
      { label: 'CPU 负载比', value: ratioNow != null ? `${ratioNow.toFixed(2)}×` : fmtPct(latest?.cpu_util_pct), sub: `上限 ${maxCpuRatio}× · Load1 ${telemetry?.cpu.load1 ?? latest?.cpu_load1 ?? '—'}`, accent: '#38c172' },
      { label: 'CPU 压力指数', value: fmtPct(latest?.cpu_pressure_pct), sub: `窗均值 ${fmtPct(avgOf(cpuVals))} · 峰值 ${fmtPct(maxOf(cpuVals))}`, accent: crowdingVerdict(latest?.cpu_pressure_pct).color },
      { label: '内存占用率', value: fmtPct(latest?.mem_used_pct), sub: memFreeG != null && memTotG != null ? `余 ${memFreeG} / ${memTotG} GiB` : '—', accent: '#4da3ff' },
      { label: '综合拥挤度', value: fmtPct(latest?.crowding_pct), sub: `窗均值 ${fmtPct(avgOf(crowdVals))} · 峰值 ${fmtPct(maxOf(crowdVals))}`, accent: '#f0a94c' },
    ];
  } else {
    const gIdx = Number(channel.slice(4));
    const liveGpu = telemetry?.gpus.find((g) => g.index === gIdx);
    const latestGpu = latest ? gpuPointOf(latest, gIdx) : undefined;
    const utilVals = samples.map((s) => gpuPointOf(s, gIdx)?.util_pct ?? null);
    const vramVals = samples.map((s) => gpuPointOf(s, gIdx)?.vram_pct ?? null);
    const crowdVals = samples.map((s) => gpuPointOf(s, gIdx)?.crowding_pct ?? null);
    currentCrowding = latestGpu?.crowding_pct ?? null;
    const totalMib = liveGpu?.total_mib ?? latestGpu?.total_mib ?? 24564;
    const vramLimitPct = Math.round(Math.max(0, Math.min(100, ((totalMib - minFreeMib) / Math.max(1, totalMib)) * 100)));
    channelTitle = `GPU ${gIdx} · ${liveGpu?.name ?? 'RTX 4090'}${liveGpu?.temp_c != null ? ` (${liveGpu.temp_c}°C)` : ''}`;
    channelSubtitle = liveGpu?.usability_reason ?? '单卡算力利用率、显存占用与拥挤度变化趋势';
    series = [
      { key: 'util', label: '算力利用率', color: '#38c172', fill: '1', strokeWidth: 2.0, values: utilVals },
      { key: 'vram', label: '显存占用率', color: '#4da3ff', fill: '1', strokeWidth: 1.7, values: vramVals },
      { key: 'crowd', label: '单卡拥挤度', color: '#f0a94c', strokeWidth: 2.1, values: crowdVals },
    ];
    thresholds = [
      { yPct: vramLimitPct, label: `显存保护线 (${vramLimitPct}%)`, color: '#e06b6b' },
      { yPct: maxSharedUtil, label: `${policy?.util_window_minutes ?? 5}分钟准入线 (${maxSharedUtil}%)`, color: '#d9b563' },
    ];
    const capPerGpu = policy?.max_workers_per_gpu ?? 8;
    const max5m = liveGpu?.util_5m_max;
    const gRelays = (liveGpu?.relay_jobs ?? []).filter((r) => r.state === 'standby');
    statCells = [
      { label: '当前算力', value: fmtPct(liveGpu?.util_pct ?? latestGpu?.util_pct), sub: max5m != null ? `近${policy?.util_window_minutes ?? 5}分峰值 ${max5m}% / ${maxSharedUtil}%` : `窗均值 ${fmtPct(avgOf(utilVals))} · 峰值 ${fmtPct(maxOf(utilVals))}`, accent: max5m != null && max5m < maxSharedUtil ? '#38c172' : '#d9b563' },
      { label: '显存占用', value: fmtPct(latestGpu?.vram_pct ?? (liveGpu ? (liveGpu.used_mib / liveGpu.total_mib) * 100 : null)), sub: liveGpu ? `余 ${(liveGpu.free_mib / 1024).toFixed(1)} / ${(liveGpu.total_mib / 1024).toFixed(1)} GiB` : '—', accent: '#4da3ff' },
      { label: '单卡拥挤度', value: fmtPct(currentCrowding), sub: `窗均值 ${fmtPct(avgOf(crowdVals))} · 峰值 ${fmtPct(maxOf(crowdVals))}`, accent: crowdingVerdict(currentCrowding).color },
      { label: '进程 / 上限', value: `本人 ${liveGpu?.self_procs ?? latestGpu?.self_procs ?? 0}/${capPerGpu} · 他 ${liveGpu?.other_procs ?? latestGpu?.other_procs ?? 0}`, sub: gRelays.length > 0 ? `接力预发待命 ${gRelays.length} 路 (0 算力)` : (liveGpu?.other_users.length ? `他用户：${liveGpu.other_users.slice(0, 2).join(', ')}` : '本人独享 · 支持接力预发'), accent: gRelays.length > 0 ? '#c3a4ff' : undefined },
    ];
  }

  const verdict = crowdingVerdict(currentCrowding);
  const rollingGuard = evaluateRollingDispatchGuard(samples, { windowMinutes: 30 });
  const uidPrefix = `perf-${serverId}-${channel.replace(':', '-')}`;
  const chart = buildMainChartSvg(samples, series, thresholds, includeDate, uidPrefix);
  const timeWindows: { h: number; label: string }[] = [
    { h: 0.5, label: '30分' },
    { h: 2, label: '2小时' },
    { h: 12, label: '12小时' },
    { h: 24, label: '24小时' },
    { h: 168, label: '7天' },
  ];

  // Serialize lightweight hover payload into data attribute
  const hoverMeta = samples.map((s, idx) => ({
    t: fmtClockShort(s.ts_ms, includeDate),
    src: sourceLabel(s.source),
    x: Number(chart.xCoords[idx].toFixed(1)),
    vals: series.map((ser) => ser.values[idx]),
  }));
  const hoverJson = esc(JSON.stringify({
    series: series.map((ser) => ({ key: ser.key, label: ser.label, color: ser.color })),
    points: hoverMeta,
    padT: chart.padT,
    plotH: chart.height - chart.padT - chart.padB,
  }));

  const coldCount = samples.filter((s) => s.source === 'cold').length;
  const hotCount = samples.length - coldCount;
  const agencyHref = '/' + sceneHash(agencyScene);
  const channelRelays = channel === 'overview'
    ? allStandbyRelays
    : channel.startsWith('gpu:')
      ? allStandbyRelays.filter((r) => Number(r.gpu_index) === Number(channel.slice(4)))
      : [];

  return `
    <details class="perf-monitor" id="perf-monitor-panel" ${open ? 'open' : ''}>
      <summary class="perf-summary">
        <div class="perf-summary-left">
          <strong>性能趋势监视器（利用率 &amp; 拥挤度）</strong>
          <span class="perf-verdict-pill" data-tone="${verdict.tone}">${verdict.label}${currentCrowding !== null ? ` · ${currentCrowding.toFixed(0)}%` : ''}</span>
          <span class="perf-verdict-pill" data-tone="${rollingGuard.tone}" title="${esc(rollingGuard.reason)}">动态守卫：${esc(rollingGuard.label)}</span>
          ${allStandbyRelays.length > 0 ? `<span class="perf-verdict-pill" data-tone="relay">接力预发：${allStandbyRelays.length} 路待命（0 算力）</span>` : ''}
        </div>
        <span class="perf-cadence-note">
          ${autoOn ? `热频 ${esc(refreshLabel(hotSec))}（页面开启） · 冷频 ${esc(refreshLabel(coldSec))}（后台留档）` : '自动采样已关闭（仅手动采样）'} · 样本 ${samples.length} 点（热 ${hotCount} / 冷 ${coldCount}）
        </span>
      </summary>

      <div class="perf-layout">
        <aside class="perf-rail" aria-label="选择性能曲线设备">
          ${railItems.map((item) => `
            <button type="button" class="perf-rail-item" data-perf-channel="${esc(item.id)}" data-relay="${String(item.relayCount > 0)}" aria-current="${String(channel === item.id)}">
              <div class="perf-rail-spark">${item.spark}</div>
              <div class="perf-rail-meta">
                <div class="perf-rail-top">
                  <strong>${esc(item.title)}</strong>
                  ${item.relayCount > 0
                    ? `<i class="perf-rail-dot" data-tone="relay" title="已有 ${item.relayCount} 路接力预发任务待命（0 算力占位）">接力${item.relayCount}</i>`
                    : `<i class="perf-rail-dot" data-tone="${item.verdict.tone}" title="拥挤等级：${esc(item.verdict.label)}">${item.verdict.short}</i>`}
                </div>
                <small>${esc(item.sub)}</small>
              </div>
            </button>`).join('')}
        </aside>

        <div class="perf-canvas" data-perf-hover="${hoverJson}">
          <header class="perf-canvas-head">
            <div>
              <h4>${esc(channelTitle)}</h4>
              <p>${esc(channelSubtitle)}</p>
            </div>
            <div class="perf-window-switch" role="group" aria-label="选择历史时间窗">
              ${timeWindows.map((w) => `
                <button type="button" class="perf-win-btn" data-perf-hours="${w.h}" aria-pressed="${String(hours === w.h)}">${w.label}</button>`).join('')}
            </div>
          </header>

          <div class="perf-legend-bar">
            <div class="perf-legend-items">
              ${series.map((s) => {
                const lastVal = s.values.length ? s.values[s.values.length - 1] : null;
                return `
                  <span class="perf-legend-item" data-legend-key="${esc(s.key)}">
                    <i class="perf-legend-swatch ${s.dashed ? 'is-dashed' : ''}" style="--swatch:${s.color}"></i>
                    <span>${esc(s.label)}</span>
                    <strong data-legend-val="${esc(s.key)}">${fmtPct(lastVal)}</strong>
                  </span>`;
              }).join('')}
            </div>
            <span class="perf-cursor-readout" data-perf-readout>
              ${latest ? `最新 ${esc(fmtClockShort(latest.ts_ms, includeDate))} · ${esc(sourceLabel(latest.source))}` : '等待样本'}
            </span>
          </div>

          <div class="perf-svg-wrap">
            ${chart.svg}
          </div>

          ${channelRelays.length > 0 ? `
            <div class="perf-relay-box" role="status">
              <div class="perf-relay-head">
                <strong>接力预派发待命队列（${channelRelays.length} 路 · 0 算力 / 0 显存占位）</strong>
                <small>单人独享卡当前进程完结后立即自动接棒启动</small>
              </div>
              <ul class="perf-relay-list">
                ${channelRelays.map((r) => `
                  <li class="perf-relay-item">
                    <span class="tele-relay-pill">GPU ${r.gpu_index} · ${r.source === 'auto' ? '自动接力' : '手动预发'}</span>
                    <strong>${esc(r.batch_id.split('_')[0])} / ${esc(r.arm_key)}</strong>
                    <small>${esc(r.note)}</small>
                  </li>`).join('')}
              </ul>
            </div>` : ''}

          <div class="perf-stats-row">
            ${statCells.map((c) => `
              <div class="perf-stat-cell">
                <span class="perf-stat-label">${esc(c.label)}</span>
                <strong class="perf-stat-val" ${c.accent ? `style="color:${c.accent}"` : ''}>${esc(c.value)}</strong>
                <small>${esc(c.sub)}</small>
              </div>`).join('')}
          </div>

          <footer class="perf-foot-note">
            <span>动态守卫（近 ${rollingGuard.window_minutes} 分 · ${rollingGuard.sample_count} 点）：${esc(rollingGuard.reason)}（建议并发 CPU ${rollingGuard.recommended_cpu_workers} 路 / 单 GPU ${rollingGuard.recommended_gpu_workers_per_card} 路）</span>
            <a class="text-link" href="${agencyHref}">调整冷/热频率 ↗</a>
          </footer>
        </div>
      </div>
    </details>`;
}

export function bindPerfMonitorHover(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLElement>('.perf-canvas[data-perf-hover]');
  if (!canvas) return;
  const raw = canvas.dataset.perfHover;
  if (!raw) return;
  let meta: {
    series: { key: string; label: string; color: string }[];
    points: { t: string; src: string; x: number; vals: (number | null)[] }[];
    padT: number;
    plotH: number;
  };
  try {
    meta = JSON.parse(raw);
  } catch {
    return;
  }
  if (!meta.points.length) return;

  const svg = canvas.querySelector<SVGSVGElement>('.perf-main-svg');
  const hit = canvas.querySelector<SVGRectElement>('.perf-hit-rect');
  const hoverLayer = canvas.querySelector<SVGGElement>('.perf-hover-layer');
  const crosshair = canvas.querySelector<SVGLineElement>('.perf-crosshair');
  const readout = canvas.querySelector<HTMLElement>('[data-perf-readout]');
  if (!svg || !hit || !hoverLayer || !crosshair || !readout) return;

  const defaultReadout = readout.textContent ?? '';
  const defaultVals = new Map<string, string>();
  meta.series.forEach((s) => {
    const el = canvas.querySelector<HTMLElement>(`[data-legend-val="${s.key}"]`);
    if (el) defaultVals.set(s.key, el.textContent ?? '—');
  });

  const yOf = (pct: number) => meta.padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * meta.plotH;

  hit.addEventListener('mousemove', (ev) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const vb = svg.viewBox.baseVal;
    const svgX = ((ev.clientX - rect.left) / rect.width) * vb.width;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < meta.points.length; i++) {
      const d = Math.abs(meta.points[i].x - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const pt = meta.points[bestIdx];
    hoverLayer.style.display = '';
    crosshair.setAttribute('x1', String(pt.x));
    crosshair.setAttribute('x2', String(pt.x));
    meta.series.forEach((s, sIdx) => {
      const val = pt.vals[sIdx];
      const dot = hoverLayer.querySelector<SVGCircleElement>(`[data-series-key="${s.key}"]`);
      const valEl = canvas.querySelector<HTMLElement>(`[data-legend-val="${s.key}"]`);
      if (dot) {
        if (val !== null && Number.isFinite(val)) {
          dot.style.display = '';
          dot.setAttribute('cx', String(pt.x));
          dot.setAttribute('cy', yOf(val).toFixed(1));
        } else {
          dot.style.display = 'none';
        }
      }
      if (valEl) valEl.textContent = fmtPct(val);
    });
    readout.textContent = `${pt.t} · ${pt.src}`;
  });

  hit.addEventListener('mouseleave', () => {
    hoverLayer.style.display = 'none';
    readout.textContent = defaultReadout;
    meta.series.forEach((s) => {
      const valEl = canvas.querySelector<HTMLElement>(`[data-legend-val="${s.key}"]`);
      if (valEl) valEl.textContent = defaultVals.get(s.key) ?? '—';
    });
  });
}
