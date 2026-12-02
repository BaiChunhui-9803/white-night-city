import type {
  HubCoverageMatrixCell,
  HubCoverageMatrixColumn,
  HubCoverageMatrixRow,
  HubCoverageMatrixSpec,
  HubCoverageSpotlightCatalog,
  HubMethodSpotlightBundle,
  HubScenarioPkSeedArena,
  HubSeedTrace,
} from '../../data/experiment-hub-types';
import { buildActionToolbar, canvasPngChoice, copyText, dataChoices, el } from './exports';
import { canvasPalette, currentTheme, seriesColor } from './theme';

export interface SpotlightSelection {
  mat: HubCoverageMatrixSpec;
  row: HubCoverageMatrixRow;
  col: HubCoverageMatrixColumn;
  cell: HubCoverageMatrixCell;
  seed: number | null;
}

export interface SpotlightWorkbenchCallbacks {
  registerRedraw: (fn: () => void) => void;
  makeLink: (anchor?: string, extra?: Record<string, string>) => string;
  onSelectSeed: (seed: number | null) => void;
  onSelectColumnInRow: (colId: string, seed: number | null) => void;
  onCopyNote: (label: string) => void;
}

export interface SpotlightWorkbenchHandle {
  element: HTMLElement;
  update: (sel: SpotlightSelection | null) => void;
}

const SEED_STATE_LABEL: Record<string, string> = {
  done: '已完结',
  milestone: '达里程碑',
  running: '运行中',
  queued: '排队中',
  blocked: '异常阻塞',
  missing: '缺失',
};

const SEED_STATE_SYM: Record<string, string> = {
  done: '✓',
  milestone: '◈',
  running: '●',
  queued: '○',
  blocked: '!',
  missing: '—',
};

function mean(xs: number[]): number {
  if (!xs.length) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const mu = mean(xs);
  let sq = 0;
  for (const x of xs) sq += (x - mu) * (x - mu);
  return Math.sqrt(sq / xs.length);
}

function fmtSigned(v: number, digits = 1): string {
  const s = v.toFixed(digits);
  return v >= 0 ? `+${s}` : s;
}

function interpTuplePts(pts: [number, number][], targetX: number): number | null {
  if (!pts.length) return null;
  if (targetX < pts[0][0] || targetX > pts[pts.length - 1][0]) return null;
  if (pts.length === 1) return pts[0][1];
  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= targetX) lo = mid;
    else hi = mid;
  }
  const p0 = pts[lo];
  const p1 = pts[hi];
  if (p1[0] <= p0[0]) return p1[1];
  const t = (targetX - p0[0]) / (p1[0] - p0[0]);
  return p0[1] + t * (p1[1] - p0[1]);
}

function setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; width: number; height: number } | null {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(rect.width, canvas.clientWidth);
  const height = Math.max(rect.height, canvas.clientHeight);
  if (width < 80 || height < 80) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pal = canvasPalette();
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);
  return { ctx, width, height };
}

interface AggGridPoint {
  x: number;
  mu: number;
  sd: number;
  lo1: number;
  hi1: number;
  minV: number;
  maxV: number;
  n: number;
}

function filterSeedPts(
  sd: HubSeedTrace,
  curveKind: 'r100' | 'frozen',
  capBaseOnly: boolean,
  fallbackSplitEp: number,
): [number, number][] {
  const src = curveKind === 'r100' ? sd.r100Pts : sd.frozenPts;
  if (!src?.length) return [];
  if (!capBaseOnly) return src;
  const cap = (sd.baseSplitEp || fallbackSplitEp) + 65;
  return src.filter(([x]) => x <= cap);
}

function aggregateBundleCurve(
  bundle: HubMethodSpotlightBundle,
  curveKind: 'r100' | 'frozen',
  capBaseOnly: boolean,
): { grid: AggGridPoint[]; seedFiltered: { seed: number; state: string; pts: [number, number][] }[] } {
  const seedFiltered: { seed: number; state: string; pts: [number, number][] }[] = [];
  for (const sd of bundle.seeds) {
    const pts = filterSeedPts(sd, curveKind, capBaseOnly, bundle.baseSplitEp);
    if (pts.length) seedFiltered.push({ seed: sd.seed, state: sd.state, pts });
  }
  if (!seedFiltered.length) return { grid: [], seedFiltered: [] };

  const minX = Math.min(...seedFiltered.map((c) => c.pts[0][0]));
  const rawMaxX = Math.max(...seedFiltered.map((c) => c.pts[c.pts.length - 1][0]));
  const commonEndX = Math.min(...seedFiltered.map((c) => c.pts[c.pts.length - 1][0]));
  const maxX = rawMaxX - commonEndX <= 360 && commonEndX > minX ? commonEndX : rawMaxX;
  const startX = minX <= 80 ? 0 : minX;

  const xsSet = new Set<number>([startX, maxX]);
  if (!capBaseOnly && bundle.baseSplitEp > startX && bundle.baseSplitEp < maxX) {
    xsSet.add(bundle.baseSplitEp);
  }
  if (commonEndX > startX && commonEndX < maxX) xsSet.add(commonEndX);
  const steps = 56;
  for (let i = 1; i < steps; i++) {
    xsSet.add(Math.round(startX + ((maxX - startX) * i) / steps));
  }
  for (const sc of seedFiltered) {
    for (const [px] of sc.pts) {
      if (px >= startX && px <= maxX && curveKind === 'frozen') xsSet.add(px);
    }
  }
  const xs = [...xsSet].sort((a, b) => a - b);

  const grid: AggGridPoint[] = [];
  for (const x of xs) {
    const vals: number[] = [];
    for (const sc of seedFiltered) {
      const v = interpTuplePts(sc.pts, x);
      if (v !== null) vals.push(v);
    }
    if (!vals.length) continue;
    const mu = mean(vals);
    const sd = std(vals);
    grid.push({
      x,
      mu,
      sd,
      lo1: Math.max(0, mu - sd),
      hi1: Math.min(100, mu + sd),
      minV: Math.min(...vals),
      maxV: Math.max(...vals),
      n: vals.length,
    });
  }
  return { grid, seedFiltered };
}

function pickSeedMetric(
  sd: HubSeedTrace,
  curveKind: 'r100' | 'frozen',
  capBaseOnly: boolean,
): number | null {
  if (curveKind === 'r100') {
    if (capBaseOnly) return sd.baseR100Wr ?? (sd.r100Pts.length ? sd.r100Pts[sd.r100Pts.length - 1][1] : null);
    return sd.annealR100Wr ?? sd.baseR100Wr ?? (sd.r100Pts.length ? sd.r100Pts[sd.r100Pts.length - 1][1] : null);
  }
  if (capBaseOnly) return sd.baseFrozenWr ?? (sd.frozenPts.length ? sd.frozenPts[sd.frozenPts.length - 1][1] : null);
  return sd.annealFrozenWr ?? sd.baseFrozenWr ?? (sd.frozenPts.length ? sd.frozenPts[sd.frozenPts.length - 1][1] : null);
}

export function createCoverageSpotlightWorkbench(
  catalog: HubCoverageSpotlightCatalog | undefined,
  cbs: SpotlightWorkbenchCallbacks,
): SpotlightWorkbenchHandle {
  const wrap = el('div', 'hub-spot-panel');
  wrap.id = 'matrix-spotlight-workbench';

  let currentSel: SpotlightSelection | null = null;
  let curveKind: 'r100' | 'frozen' = 'r100';
  let manualCurveKind = false;
  let horizonMode: 'auto' | 'base' | 'full' = 'auto';
  let pinnedBundleKeys = new Set<string>();
  let hoverEp: number | null = null;

  const headRow = el('div', 'hub-spot-head');
  const titleWrap = el('div', 'hub-spot-title-wrap');
  const controlsWrap = el('div', 'hub-spot-controls');
  headRow.append(titleWrap, controlsWrap);

  const noteBanner = el('div', 'hub-spot-banner');
  const seedBar = el('div', 'hub-spot-seed-bar');
  const peerLegend = el('div', 'hub-spot-peer-legend');

  const chartsGrid = el('div', 'hub-spot-grid');
  const leftCard = el('div', 'hub-chart-box hub-spot-chart-card');
  const leftHead = el('div', 'hub-spot-subhead');
  const leftCanvasWrap = el('div', 'hub-canvas-wrap');
  const leftCanvas = el('canvas', 'hub-canvas hub-spot-canvas');
  leftCanvas.setAttribute('role', 'img');
  leftCanvasWrap.append(leftCanvas);
  const leftReadout = el('div', 'hub-chart-readout');
  leftCard.append(leftHead, leftCanvasWrap, leftReadout);

  const rightCard = el('div', 'hub-chart-box hub-spot-chart-card');
  const rightHead = el('div', 'hub-spot-subhead');
  const rightCanvasWrap = el('div', 'hub-canvas-wrap');
  const rightCanvas = el('canvas', 'hub-canvas hub-spot-bar-canvas');
  rightCanvas.setAttribute('role', 'img');
  rightCanvasWrap.append(rightCanvas);
  const rightReadout = el('div', 'hub-chart-readout');
  rightCard.append(rightHead, rightCanvasWrap, rightReadout);
  chartsGrid.append(leftCard, rightCard);

  const oppHost = el('div', 'hub-spot-opp-host');
  const pkHost = el('div', 'hub-spot-pk-host');
  const seedTableWrap = el('div', 'hub-table-wrap');
  const cliHost = el('div');

  wrap.append(headRow, noteBanner, seedBar, peerLegend, chartsGrid, oppHost, pkHost, seedTableWrap, cliHost);

  let barHitBoxes: { x0: number; x1: number; meth: string; colId?: string }[] = [];
  let leftPlotMeta: { padL: number; padR: number; minX: number; maxX: number; width: number } | null = null;

  const resolveContext = () => {
    if (!currentSel || !catalog) return null;
    const { mat, row, col, cell, seed } = currentSel;
    const sc = row.scenario;
    const isMm = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'].includes(sc);
    const reg: 'fixed-bot' | 'pool-all9' = col.regime ?? (isMm ? 'fixed-bot' : 'pool-all9');
    const meth = col.method ?? 'dyim-v3';
    const groupKind = col.peerGroupKind ?? 'main';
    const targetKey = `${sc}|${reg}|${meth}`;
    const rawPeers = catalog.peerGroups[`${sc}|${reg}|${groupKind}`] ?? catalog.peerGroups[`${sc}|${reg}|main`] ?? [];
    const peerKeys = [...new Set([...rawPeers, ...(catalog.bundles[targetKey] ? [targetKey] : []), ...[...pinnedBundleKeys].filter((k) => k.startsWith(`${sc}|${reg}|`))])];
    const peerBundles = peerKeys.map((k) => catalog.bundles[k]).filter((b): b is HubMethodSpotlightBundle => Boolean(b));
    const targetBundle = catalog.bundles[targetKey];
    const capBaseOnly = horizonMode === 'base' || (horizonMode === 'auto' && col.stage === 'base');
    return { mat, row, col, cell, seed, sc, reg, meth, groupKind, targetKey, peerBundles, targetBundle, capBaseOnly };
  };

  const drawLeftCurve = () => {
    const ctxData = resolveContext();
    const setup = setupCanvas(leftCanvas);
    if (!setup || !ctxData) return;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const light = currentTheme() === 'light';
    const { sc, reg, seed, targetKey, peerBundles, targetBundle, capBaseOnly } = ctxData;

    if (!peerBundles.length) {
      ctx.fillStyle = pal.text;
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('该场景/规制暂无可绘制的训练曲线数据', width / 2, height / 2);
      return;
    }

    const bundleAggs = peerBundles
      .map((b) => ({ bundle: b, ...aggregateBundleCurve(b, curveKind, capBaseOnly) }))
      .filter((a) => a.grid.length > 0);

    if (!bundleAggs.length) {
      ctx.fillStyle = pal.text;
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${sc} (${reg}) 当前正在排队或尚未产出首批曲线点`, width / 2, height / 2);
      return;
    }

    const minX = 0;
    const maxX = Math.max(1000, ...bundleAggs.map((a) => a.grid[a.grid.length - 1].x));
    const pad = { left: 50, right: 20, top: 30, bottom: 38 };
    leftPlotMeta = { padL: pad.left, padR: pad.right, minX, maxX, width };

    const toX = (x: number) => pad.left + ((x - minX) / Math.max(1, maxX - minX)) * (width - pad.left - pad.right);
    const toY = (y: number) => height - pad.bottom - (Math.max(0, Math.min(100, y)) / 100) * (height - pad.top - pad.bottom);

    // Y grid + axis labels
    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 5; i++) {
      const val = i * 20;
      const y = toY(val);
      ctx.strokeStyle = i === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'right';
      ctx.fillText(`${val}%`, pad.left - 7, y);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(curveKind === 'r100' ? 'Rolling-100 胜率 (%)' : '阶段性冻结胜率 (%)', pad.left, 12);

    // X axis ticks
    const tickCount = Math.max(3, Math.min(6, Math.floor((width - pad.left - pad.right) / 88)));
    for (let i = 0; i <= tickCount; i++) {
      const xv = Math.round(((maxX * i) / tickCount) / 500) * 500;
      const x = toX(i === tickCount ? maxX : xv);
      const labelEp = i === tickCount ? maxX : xv;
      ctx.fillStyle = pal.text;
      ctx.textAlign = i === 0 ? 'left' : i === tickCount ? 'right' : 'center';
      ctx.fillText(`${labelEp.toLocaleString('en-US')}`, x, height - 14);
    }

    // Optional vertical v14 -> v15 annealing start split marker
    const splitEp = targetBundle?.baseSplitEp ?? peerBundles[0]?.baseSplitEp ?? 0;
    if (!capBaseOnly && splitEp > 0 && splitEp < maxX - 300) {
      const sx = toX(splitEp);
      ctx.save();
      ctx.strokeStyle = light ? 'rgba(124, 58, 237, 0.5)' : 'rgba(196, 181, 253, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(sx, pad.top);
      ctx.lineTo(sx, height - pad.bottom);
      ctx.stroke();
      ctx.fillStyle = light ? '#6d28d9' : '#c4b5fd';
      ctx.font = '10px Consolas, monospace';
      ctx.textAlign = sx > width - 130 ? 'right' : 'left';
      ctx.fillText(`▾退火起点 ${Math.round(splitEp / 1000)}k`, sx + (sx > width - 130 ? -4 : 4), pad.top + 8);
      ctx.restore();
    }

    // Layer 1: Background Peer Comparison Curves (non-target, non-pinned)
    for (const agg of bundleAggs) {
      if (agg.bundle.key === targetKey || pinnedBundleKeys.has(agg.bundle.key)) continue;
      const colHex = seriesColor(agg.bundle.colorKey);
      ctx.save();
      ctx.strokeStyle = colHex;
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 1.6;
      if (agg.bundle.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      agg.grid.forEach((pt, idx) => {
        const px = toX(pt.x);
        const py = toY(pt.mu);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Layer 2: Pinned Overlay Curves (if user pinned extra curves for multi-highlight)
    for (const agg of bundleAggs) {
      if (agg.bundle.key === targetKey || !pinnedBundleKeys.has(agg.bundle.key)) continue;
      const colHex = seriesColor(agg.bundle.colorKey);
      ctx.save();
      ctx.fillStyle = colHex;
      ctx.globalAlpha = 0.11;
      ctx.beginPath();
      agg.grid.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.hi1));
        else ctx.lineTo(toX(pt.x), toY(pt.hi1));
      });
      for (let i = agg.grid.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(agg.grid[i].x), toY(agg.grid[i].lo1));
      }
      ctx.closePath();
      ctx.fill();

      ctx.globalAlpha = 0.88;
      ctx.strokeStyle = colHex;
      ctx.lineWidth = 2.4;
      if (agg.bundle.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      agg.grid.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.mu));
        else ctx.lineTo(toX(pt.x), toY(pt.mu));
      });
      ctx.stroke();
      ctx.restore();
    }

    // Layer 3–6: Target Cell Bundle (Min-Max Envelope + Mean±1SD Error Band + Individual Seed Strands + Spotlighted Seed!)
    const targetAgg = bundleAggs.find((a) => a.bundle.key === targetKey);
    if (targetAgg && targetAgg.grid.length > 0) {
      const baseColor = seriesColor(targetAgg.bundle.colorKey);
      const tGrid = targetAgg.grid;

      // 3a) Outer Min-Max Envelope (when >= 3 seeds or visible spread)
      if (targetAgg.seedFiltered.length >= 2) {
        ctx.save();
        ctx.fillStyle = baseColor;
        ctx.globalAlpha = 0.08;
        ctx.beginPath();
        tGrid.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.maxV));
          else ctx.lineTo(toX(pt.x), toY(pt.maxV));
        });
        for (let i = tGrid.length - 1; i >= 0; i--) {
          ctx.lineTo(toX(tGrid[i].x), toY(tGrid[i].minV));
        }
        ctx.closePath();
        ctx.fill();

        // Mean ± 1 SD Band
        ctx.globalAlpha = 0.24;
        ctx.beginPath();
        tGrid.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.hi1));
          else ctx.lineTo(toX(pt.x), toY(pt.hi1));
        });
        for (let i = tGrid.length - 1; i >= 0; i--) {
          ctx.lineTo(toX(tGrid[i].x), toY(tGrid[i].lo1));
        }
        ctx.closePath();
        ctx.fill();

        // ±1 SD crisp border hairlines
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        for (const key of ['hi1', 'lo1'] as const) {
          ctx.beginPath();
          tGrid.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt[key]));
            else ctx.lineTo(toX(pt.x), toY(pt[key]));
          });
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3b) All individual seed trajectories inside the band (thin strands)
      for (const scItem of targetAgg.seedFiltered) {
        if (seed !== null && scItem.seed === seed) continue;
        ctx.save();
        ctx.strokeStyle = baseColor;
        ctx.globalAlpha = seed === null ? 0.42 : 0.22;
        ctx.lineWidth = seed === null ? 1.2 : 1.0;
        ctx.beginPath();
        scItem.pts.forEach(([px, py], idx) => {
          if (idx === 0) ctx.moveTo(toX(px), toY(py));
          else ctx.lineTo(toX(px), toY(py));
        });
        ctx.stroke();
        ctx.restore();
      }

      // 3c) Target Multi-Seed Mean Curve
      ctx.save();
      if (seed === null) {
        ctx.strokeStyle = baseColor;
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = 7.5;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        tGrid.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.mu));
          else ctx.lineTo(toX(pt.x), toY(pt.mu));
        });
        ctx.stroke();
      }
      ctx.globalAlpha = seed === null ? 1 : 0.85;
      ctx.strokeStyle = baseColor;
      ctx.lineWidth = seed === null ? 3.3 : 2.1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (seed !== null) ctx.setLineDash([6, 4]);
      ctx.beginPath();
      tGrid.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(toX(pt.x), toY(pt.mu));
        else ctx.lineTo(toX(pt.x), toY(pt.mu));
      });
      ctx.stroke();
      ctx.setLineDash([]);
      const endMeanPt = tGrid[tGrid.length - 1];
      ctx.fillStyle = baseColor;
      ctx.beginPath();
      ctx.arc(toX(endMeanPt.x), toY(endMeanPt.mu), seed === null ? 4.4 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 3d) Spotlighted Individual Seed Strand inside the Mean ± SD Band!
      const selSeedObj = seed !== null ? targetAgg.seedFiltered.find((s) => s.seed === seed) : undefined;
      if (selSeedObj && selSeedObj.pts.length > 0) {
        const seedAccent = light ? '#b45309' : '#fbbf24';

        // Deviation fill between seed_k and group mean μ(x)
        if (targetAgg.seedFiltered.length >= 2) {
          ctx.save();
          ctx.fillStyle = seedAccent;
          ctx.globalAlpha = 0.14;
          ctx.beginPath();
          const overlapXs = tGrid.filter((g) => g.x >= selSeedObj.pts[0][0] && g.x <= selSeedObj.pts[selSeedObj.pts.length - 1][0]);
          overlapXs.forEach((g, idx) => {
            const sv = interpTuplePts(selSeedObj.pts, g.x) ?? g.mu;
            if (idx === 0) ctx.moveTo(toX(g.x), toY(sv));
            else ctx.lineTo(toX(g.x), toY(sv));
          });
          for (let i = overlapXs.length - 1; i >= 0; i--) {
            ctx.lineTo(toX(overlapXs[i].x), toY(overlapXs[i].mu));
          }
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Outer contrast halo + crisp spotlight seed curve
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = pal.bg;
        ctx.lineWidth = 6.2;
        ctx.beginPath();
        selSeedObj.pts.forEach(([px, py], idx) => {
          if (idx === 0) ctx.moveTo(toX(px), toY(py));
          else ctx.lineTo(toX(px), toY(py));
        });
        ctx.stroke();

        ctx.strokeStyle = seedAccent;
        ctx.lineWidth = 3.1;
        ctx.beginPath();
        selSeedObj.pts.forEach(([px, py], idx) => {
          if (idx === 0) ctx.moveTo(toX(px), toY(py));
          else ctx.lineTo(toX(px), toY(py));
        });
        ctx.stroke();

        // Vertex dots along the spotlighted seed curve
        const dotStride = Math.max(1, Math.ceil(selSeedObj.pts.length / 14));
        ctx.fillStyle = seedAccent;
        selSeedObj.pts.forEach(([px, py], idx) => {
          if (idx % dotStride !== 0 && idx !== selSeedObj.pts.length - 1) return;
          ctx.beginPath();
          ctx.arc(toX(px), toY(py), idx === selSeedObj.pts.length - 1 ? 5.0 : 2.6, 0, Math.PI * 2);
          ctx.fill();
        });

        // Terminal callout badge for spotlighted seed vs Mean ± SD
        const [lastSX, lastSY] = selSeedObj.pts[selSeedObj.pts.length - 1];
        const meanAtSeedEnd = interpTuplePts(tGrid.map((g) => [g.x, g.mu]), lastSX);
        const sdAtSeedEnd = interpTuplePts(tGrid.map((g) => [g.x, g.sd]), lastSX) ?? 0;
        const delta = meanAtSeedEnd !== null ? lastSY - meanAtSeedEnd : null;
        const zStr = delta !== null && sdAtSeedEnd > 0.2 ? ` (${fmtSigned(delta / sdAtSeedEnd, 2)} SD)` : '';
        const calloutText = delta !== null
          ? `★ seed_${seed}: ${lastSY.toFixed(1)}% (Δ均值 ${fmtSigned(delta, 1)} pp${zStr})`
          : `★ seed_${seed}: ${lastSY.toFixed(1)}%`;

        ctx.font = 'bold 10.5px Consolas, monospace';
        const tw = ctx.measureText(calloutText).width + 12;
        const tx = Math.max(pad.left + 4, Math.min(width - pad.right - tw - 2, toX(lastSX) - tw + 8));
        const ty = toY(lastSY) > pad.top + 30 ? toY(lastSY) - 24 : toY(lastSY) + 10;
        ctx.fillStyle = light ? 'rgba(255, 251, 235, 0.94)' : 'rgba(28, 25, 23, 0.92)';
        ctx.strokeStyle = seedAccent;
        ctx.lineWidth = 1.3;
        ctx.fillRect(tx, ty, tw, 18);
        ctx.strokeRect(tx, ty, tw, 18);
        ctx.fillStyle = seedAccent;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(calloutText, tx + 6, ty + 9);
        ctx.restore();
      } else if (seed === null) {
        // Callout badge for spotlighted algorithm mean
        const calloutText = `★ ${targetAgg.bundle.label}: ${endMeanPt.mu.toFixed(1)}% ± ${endMeanPt.sd.toFixed(1)}% (n=${endMeanPt.n})`;
        ctx.save();
        ctx.font = 'bold 10.5px Consolas, monospace';
        const tw = ctx.measureText(calloutText).width + 12;
        const tx = Math.max(pad.left + 4, Math.min(width - pad.right - tw - 2, toX(endMeanPt.x) - tw + 6));
        const ty = toY(endMeanPt.mu) > pad.top + 30 ? toY(endMeanPt.mu) - 24 : toY(endMeanPt.mu) + 10;
        ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.9)';
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 1.3;
        ctx.fillRect(tx, ty, tw, 18);
        ctx.strokeRect(tx, ty, tw, 18);
        ctx.fillStyle = baseColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(calloutText, tx + 6, ty + 9);
        ctx.restore();
      }
    }

    // Hover crosshair & live readout
    const refEp = hoverEp !== null ? Math.max(minX, Math.min(maxX, hoverEp)) : maxX;
    if (hoverEp !== null) {
      const hx = toX(refEp);
      ctx.save();
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
    }

    const readoutParts: string[] = [`局数 ${Math.round(refEp).toLocaleString('en-US')}`];
    if (targetAgg && targetAgg.grid.length > 0) {
      const muAt = interpTuplePts(targetAgg.grid.map((g) => [g.x, g.mu]), refEp);
      const sdAt = interpTuplePts(targetAgg.grid.map((g) => [g.x, g.sd]), refEp) ?? 0;
      const minAt = interpTuplePts(targetAgg.grid.map((g) => [g.x, g.minV]), refEp);
      const maxAt = interpTuplePts(targetAgg.grid.map((g) => [g.x, g.maxV]), refEp);
      if (muAt !== null) {
        readoutParts.push(
          `★ ${targetAgg.bundle.label} 均值 ${muAt.toFixed(1)}% ± ${sdAt.toFixed(1)}%` +
            (minAt !== null && maxAt !== null && targetAgg.seedFiltered.length >= 2 ? ` [包络 ${minAt.toFixed(1)}–${maxAt.toFixed(1)}%]` : ''),
        );
      }
      if (seed !== null) {
        const sObj = targetAgg.seedFiltered.find((s) => s.seed === seed);
        const sVal = sObj ? interpTuplePts(sObj.pts, refEp) : null;
        if (sVal !== null && muAt !== null) {
          const d = sVal - muAt;
          const z = sdAt > 0.2 ? `, ${fmtSigned(d / sdAt, 2)}σ` : '';
          readoutParts.push(`seed_${seed} = ${sVal.toFixed(1)}% (较均值 ${fmtSigned(d, 1)} pp${z})`);
        } else if (seed !== null) {
          readoutParts.push(`seed_${seed} 在该局数尚无曲线点`);
        }
      }
    }
    const peerSnaps: string[] = [];
    for (const agg of bundleAggs) {
      if (agg.bundle.key === targetKey) continue;
      const v = interpTuplePts(agg.grid.map((g) => [g.x, g.mu]), refEp);
      if (v !== null) peerSnaps.push(`${agg.bundle.label} ${v.toFixed(1)}%`);
    }
    if (peerSnaps.length) readoutParts.push(`同图对比：${peerSnaps.slice(0, 6).join(' · ')}`);
    leftReadout.textContent = readoutParts.join('  ｜  ');
  };

  const drawRightBarWithSeedDots = () => {
    const ctxData = resolveContext();
    const setup = setupCanvas(rightCanvas);
    barHitBoxes = [];
    if (!setup || !ctxData) return;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const light = currentTheme() === 'light';
    const { mat, seed, meth, peerBundles, capBaseOnly } = ctxData;

    if (!peerBundles.length) return;

    const pad = { left: 46, right: 14, top: 32, bottom: 48 };
    const toY = (v: number) => height - pad.bottom - (Math.max(0, Math.min(100, v)) / 100) * (height - pad.top - pad.bottom);
    const yZero = toY(0);

    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const val = i * 25;
      const y = toY(val);
      ctx.strokeStyle = i === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'right';
      ctx.fillText(`${val}%`, pad.left - 6, y);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(
      curveKind === 'r100'
        ? (capBaseOnly ? '基础末段 R100 + 逐种子散点' : '退火末段 R100 + 逐种子散点')
        : (capBaseOnly ? '基础终局冻结胜率 + 逐种子散点' : '退火终局冻结胜率 + 逐种子散点'),
      pad.left,
      12,
    );

    const groupW = (width - pad.left - pad.right) / Math.max(1, peerBundles.length);
    const seedAccent = light ? '#b45309' : '#fbbf24';

    peerBundles.forEach((b, idx) => {
      const cx = pad.left + (idx + 0.5) * groupW;
      const isTarget = b.method === meth;
      const colMatch = mat.columns.find((c) => c.method === b.method && (c.regime ?? b.regime) === b.regime);
      barHitBoxes.push({ x0: pad.left + idx * groupW, x1: pad.left + (idx + 1) * groupW, meth: b.method, colId: colMatch?.id });

      const seedVals: { seed: number; val: number }[] = [];
      for (const sd of b.seeds) {
        const v = pickSeedMetric(sd, curveKind, capBaseOnly);
        if (typeof v === 'number' && Number.isFinite(v)) seedVals.push({ seed: sd.seed, val: v });
      }
      const mu = seedVals.length ? mean(seedVals.map((s) => s.val)) : 0;
      const sdVal = seedVals.length >= 2 ? std(seedVals.map((s) => s.val)) : 0;
      const bw = Math.max(12, Math.min(34, groupW * 0.56));
      const colHex = seriesColor(b.colorKey);

      // Spotlight column frame for target algorithm
      if (isTarget) {
        ctx.save();
        ctx.fillStyle = colHex;
        ctx.globalAlpha = 0.09;
        ctx.fillRect(cx - groupW * 0.44, pad.top - 4, groupW * 0.88, height - pad.top - pad.bottom + 4);
        ctx.strokeStyle = colHex;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(cx - groupW * 0.44, pad.top - 4, groupW * 0.88, height - pad.top - pad.bottom + 4);
        ctx.restore();
      }

      if (seedVals.length > 0) {
        const top = toY(mu);
        const h = Math.max(1.5, yZero - top);
        ctx.save();
        ctx.fillStyle = colHex;
        ctx.globalAlpha = isTarget ? 0.84 : 0.36;
        ctx.fillRect(cx - bw / 2, top, bw, h);
        if (isTarget) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = colHex;
          ctx.lineWidth = 1.6;
          ctx.strokeRect(cx - bw / 2, top, bw, h);
        }

        // ±1 SD error whisker
        if (seedVals.length >= 2 && sdVal > 0.1) {
          const yHi = toY(Math.min(100, mu + sdVal));
          const yLo = toY(Math.max(0, mu - sdVal));
          ctx.globalAlpha = isTarget ? 0.95 : 0.45;
          ctx.strokeStyle = pal.textStrong;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(cx, yHi);
          ctx.lineTo(cx, yLo);
          ctx.moveTo(cx - 4, yHi);
          ctx.lineTo(cx + 4, yHi);
          ctx.moveTo(cx - 4, yLo);
          ctx.lineTo(cx + 4, yLo);
          ctx.stroke();
        }

        // Individual seed scatter dots overlaid on each bar!
        let focusDotCoords: { dx: number; dy: number; seed: number; val: number } | null = null;
        seedVals.forEach((sv, sIdx) => {
          const jitter = seedVals.length > 1 ? ((sIdx / (seedVals.length - 1)) - 0.5) * Math.min(bw * 0.65, 16) : 0;
          const dx = cx + jitter;
          const dy = toY(sv.val);
          const isFocusSeed = seed !== null && sv.seed === seed;

          ctx.globalAlpha = isFocusSeed ? 1 : (isTarget ? 0.92 : 0.48);
          ctx.beginPath();
          ctx.arc(dx, dy, isFocusSeed && isTarget ? 5.2 : isFocusSeed ? 3.8 : 3.0, 0, Math.PI * 2);
          ctx.fillStyle = isFocusSeed ? seedAccent : pal.bg;
          ctx.fill();
          ctx.lineWidth = isFocusSeed ? 2.0 : 1.3;
          ctx.strokeStyle = isFocusSeed ? pal.bg : (isTarget ? pal.textStrong : colHex);
          ctx.stroke();

          if (isFocusSeed && isTarget) {
            focusDotCoords = { dx, dy, seed: sv.seed, val: sv.val };
          }
        });

        // Draw crisp opaque pill for focused seed cleanly above all dots/whiskers in the column
        if (focusDotCoords !== null) {
          const f = focusDotCoords as { dx: number; dy: number; seed: number; val: number };
          const maxColVal = Math.max(mu + sdVal, ...seedVals.map((sv) => sv.val));
          const pillY = Math.max(20, toY(Math.min(100, maxColVal)) - 18);
          const lbl = `s${f.seed}:${f.val.toFixed(1)}`;
          ctx.globalAlpha = 1;
          ctx.font = 'bold 9.5px Consolas, monospace';
          const tw = ctx.measureText(lbl).width + 8;
          const px = Math.max(pad.left + 2, Math.min(width - pad.right - tw - 2, cx - tw / 2));
          ctx.strokeStyle = seedAccent;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(f.dx, f.dy - 5);
          ctx.lineTo(cx, pillY + 7);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = light ? 'rgba(255, 251, 235, 0.96)' : 'rgba(28, 25, 23, 0.95)';
          ctx.fillRect(px, pillY - 7, tw, 14);
          ctx.strokeRect(px, pillY - 7, tw, 14);
          ctx.fillStyle = seedAccent;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(lbl, px + tw / 2, pillY);
        }

        // Mean label above bar (when no focus seed badge on target)
        if (!(isTarget && seed !== null)) {
          ctx.globalAlpha = isTarget ? 1 : 0.72;
          ctx.fillStyle = isTarget ? pal.textStrong : pal.text;
          ctx.font = isTarget ? 'bold 10px Consolas, monospace' : '9.5px Consolas, monospace';
          ctx.textAlign = 'center';
          const maxColVal = Math.max(mu + sdVal, ...seedVals.map((sv) => sv.val));
          ctx.fillText(`${mu.toFixed(1)}`, cx, Math.max(20, toY(Math.min(100, maxColVal)) - 9));
        }
        ctx.restore();
      } else {
        ctx.save();
        ctx.fillStyle = pal.text;
        ctx.globalAlpha = 0.45;
        ctx.font = '9px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('待产', cx, yZero - 10);
        ctx.restore();
      }

      // X-axis algorithm label + (done/planned)
      const shortLbl = b.label
        .replace(/\s*\(Ours\)$/, '')
        .replace(/\s*\(ab\)$/, '')
        .replace(/^DyIM-curr$/, 'DyIM-c')
        .replace(/^R-MAPPO$/, 'MAPPO');
      ctx.save();
      ctx.fillStyle = isTarget ? pal.textStrong : pal.text;
      ctx.font = isTarget ? 'bold 10px Consolas, monospace' : '9.5px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(shortLbl, cx, height - 26);
      ctx.font = '9px Consolas, monospace';
      ctx.globalAlpha = 0.75;
      ctx.fillText(`(${seedVals.length}/${b.plannedSeeds})`, cx, height - 12);
      ctx.restore();
    });

    const targetB = peerBundles.find((b) => b.method === meth);
    if (targetB) {
      const vals = targetB.seeds
        .map((sd) => ({ seed: sd.seed, v: pickSeedMetric(sd, curveKind, capBaseOnly) }))
        .filter((x): x is { seed: number; v: number } => typeof x.v === 'number');
      rightReadout.textContent = vals.length
        ? `${targetB.label} 各子分布：` + vals.map((x) => `${seed === x.seed ? '★' : ''}seed_${x.seed}=${x.v.toFixed(1)}%`).join(' · ')
        : `${targetB.label} 正在运行或排队中（可点击右侧其它算法柱切换对比聚焦）`;
    } else {
      rightReadout.textContent = '点击右侧任意算法柱可切换当前高亮聚焦算法';
    }
  };

  leftCanvas.addEventListener('mousemove', (ev) => {
    if (!leftPlotMeta) return;
    const rect = leftCanvas.getBoundingClientRect();
    const rx = ev.clientX - rect.left;
    const frac = (rx - leftPlotMeta.padL) / Math.max(1, leftPlotMeta.width - leftPlotMeta.padL - leftPlotMeta.padR);
    if (frac < 0 || frac > 1) {
      if (hoverEp !== null) {
        hoverEp = null;
        drawLeftCurve();
      }
      return;
    }
    hoverEp = leftPlotMeta.minX + frac * (leftPlotMeta.maxX - leftPlotMeta.minX);
    drawLeftCurve();
  });
  leftCanvas.addEventListener('mouseleave', () => {
    if (hoverEp !== null) {
      hoverEp = null;
      drawLeftCurve();
    }
  });

  rightCanvas.style.cursor = 'pointer';
  rightCanvas.addEventListener('click', (ev) => {
    const rect = rightCanvas.getBoundingClientRect();
    const rx = ev.clientX - rect.left;
    const hit = barHitBoxes.find((b) => rx >= b.x0 && rx <= b.x1);
    if (hit?.colId && currentSel) {
      cbs.onSelectColumnInRow(hit.colId, currentSel.seed);
    }
  });

  const renderPkSubpanel = (sc: string, colId: string, selectedSeed: number | null) => {
    pkHost.replaceChildren();
    if (colId !== 'pk-v14-6x6' || !catalog?.pkByScenario?.[sc]) return;
    const pkBundle = catalog.pkByScenario[sc];
    if (!pkBundle.v14Arenas.length) return;

    const targetArena: HubScenarioPkSeedArena | undefined = selectedSeed !== null
      ? pkBundle.v14Arenas.find((a) => a.seed === selectedSeed)
      : undefined;

    const policies = pkBundle.v14Arenas[0].policies;
    const pairMap = new Map<string, { wins: number; games: number }>();
    const arenasUsed = targetArena ? [targetArena] : pkBundle.v14Arenas;
    for (const ar of arenasUsed) {
      for (const c of ar.cells) {
        const k = `${c.policy}|${c.opponent}`;
        const cur = pairMap.get(k) ?? { wins: 0, games: 0 };
        cur.wins += c.wins;
        cur.games += c.games;
        pairMap.set(k, cur);
      }
    }

    const box = el('div', 'hub-chart-box');
    const title = targetArena
      ? `${sc} · v14 6×6 镜像对弈单种子矩阵（★ 当前聚焦 seed_${targetArena.seed} · ${targetArena.totalMatches} 场互换红蓝）`
      : `${sc} · v14 6×6 镜像对弈多子聚合矩阵（${pkBundle.v14Arenas.length} 种子合计 ${arenasUsed.reduce((s, a) => s + a.totalMatches, 0)} 场；点击上方 101/202/303 可切换单种子擂台）`;
    box.append(el('strong', '', title));

    const tw = el('div', 'hub-table-wrap');
    const tbl = el('table', 'hub-table');
    const thRow = tbl.createTHead().insertRow();
    thRow.append(el('th', '', '行策略 \\ 列对手'), ...policies.map((p) => el('th', '', p)));
    const tb = tbl.createTBody();
    for (const p of policies) {
      const tr = tb.insertRow();
      tr.append(el('td', '', p));
      for (const opp of policies) {
        if (p === opp) {
          tr.append(el('td', '', '—'));
        } else {
          const rec = pairMap.get(`${p}|${opp}`);
          tr.append(el('td', '', rec && rec.games > 0 ? `${((rec.wins / rec.games) * 100).toFixed(1)}%` : '—'));
        }
      }
    }
    tw.append(tbl);
    box.append(tw);
    pkHost.append(box);
  };

  const redrawCanvases = () => {
    drawLeftCurve();
    drawRightBarWithSeedDots();
  };

  const renderAll = () => {
    const ctxData = resolveContext();
    titleWrap.replaceChildren();
    controlsWrap.replaceChildren();
    noteBanner.replaceChildren();
    seedBar.replaceChildren();
    peerLegend.replaceChildren();
    seedTableWrap.replaceChildren();
    cliHost.replaceChildren();
    oppHost.replaceChildren();
    pkHost.replaceChildren();

    if (!ctxData) {
      titleWrap.append(
        el('h4', 'hub-spot-title', '矩阵联动对比检视台（点击上方任意单元格或单元格内的种子按钮）'),
        el('p', 'hub-section-sub', '点击单元格可将该算法注册在同规制多算法对比图中醒目高亮；点击格内具体种子可突出该种子在均值 ± 1 SD 误差带中的位置。'),
      );
      chartsGrid.hidden = true;
      seedTableWrap.hidden = true;
      return;
    }

    const { mat, col, cell, seed, sc, reg, targetKey, peerBundles, targetBundle, capBaseOnly } = ctxData;
    chartsGrid.hidden = false;

    const focusDesc = seed !== null
      ? `★ 当前聚焦：${sc} × ${col.label} (${reg}) — 醒目突出 seed_${seed} 在多子均值 ± 1 SD 误差带中的位置`
      : `★ 当前聚焦：${sc} × ${col.label} (${reg}) — 在 ${peerBundles.length} 算法同规制对比图中醒目高亮均值 ± 1 SD 曲线`;

    titleWrap.append(
      el('h4', 'hub-spot-title', focusDesc),
      el('p', 'hub-section-sub', `${mat.tabLabel} ｜ 状态：${cell.badgeText}${cell.metricText ? ` · 冻结 ${cell.metricText}` : ''}${cell.r100Text ? ` · ${cell.r100Text}` : ''}`),
    );

    // Controls: Curve Kind (R100 vs Frozen) + Horizon (Base vs Full Annealed) + Pin Overlay + Export
    const kindGroup = el('div', 'hub-cov-ctrl-group');
    for (const [kid, klbl] of [
      ['r100', 'Rolling-100 训练曲线'],
      ['frozen', '阶段性冻结曲线'],
    ] as const) {
      const b = el('button', 'hub-cov-pill', klbl);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(curveKind === kid));
      b.addEventListener('click', () => {
        curveKind = kid;
        manualCurveKind = true;
        renderAll();
      });
      kindGroup.append(b);
    }

    const horGroup = el('div', 'hub-cov-ctrl-group');
    for (const [hid, hlbl] of [
      ['base', '基础预算段 (同v14)'],
      ['full', '含退火全程 (至v15/16)'],
    ] as const) {
      const activeHor = capBaseOnly ? 'base' : 'full';
      const b = el('button', 'hub-cov-pill', hlbl);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(activeHor === hid));
      b.addEventListener('click', () => {
        horizonMode = hid;
        renderAll();
      });
      horGroup.append(b);
    }

    if (targetBundle) {
      const isPinned = pinnedBundleKeys.has(targetKey);
      const pinBtn = el('button', 'hub-cov-pill', isPinned ? '📌 已锁定叠加 (取消)' : '📌 锁定当前曲线叠加');
      pinBtn.type = 'button';
      pinBtn.setAttribute('aria-pressed', String(isPinned));
      pinBtn.title = '锁定后点击同一场景下其它算法/消融变体，可同时保持多条醒目高亮曲线与误差带';
      pinBtn.addEventListener('click', () => {
        if (pinnedBundleKeys.has(targetKey)) pinnedBundleKeys.delete(targetKey);
        else pinnedBundleKeys.add(targetKey);
        renderAll();
      });
      horGroup.append(pinBtn);
      if (pinnedBundleKeys.size > 0) {
        const clrBtn = el('button', 'hub-cov-pill', `清空叠加(${pinnedBundleKeys.size})`);
        clrBtn.type = 'button';
        clrBtn.addEventListener('click', () => {
          pinnedBundleKeys.clear();
          renderAll();
        });
        horGroup.append(clrBtn);
      }
    }

    const exportTools = buildActionToolbar({
      linkUrl: () => cbs.makeLink('matrix-spotlight-workbench', { matrix: mat.id }),
      downloads: [
        canvasPngChoice(leftCanvas, `spotlight-${sc}-${reg}-${col.id}`),
        ...dataChoices(`spotlight-seeds-${sc}-${reg}-${col.id}`, () => ({
          columns: ['scenario', 'regime', 'method', 'seed', 'state', 'episodes', 'base_frozen_wr', 'anneal_frozen_wr', 'base_r100_wr', 'anneal_r100_wr', 'std_wr', 'near_wr'],
          rows: (targetBundle?.seeds ?? []).map((sd) => [
            sc, reg, targetBundle?.method ?? '', sd.seed, sd.state, sd.episodes,
            sd.baseFrozenWr ?? '', sd.annealFrozenWr ?? '', sd.baseR100Wr ?? '', sd.annealR100Wr ?? '', sd.stdWr ?? '', sd.nearWr ?? '',
          ]),
        })),
      ],
    });
    controlsWrap.append(kindGroup, horGroup, exportTools);

    if (cell.note) {
      noteBanner.hidden = false;
      noteBanner.textContent = cell.note;
    } else {
      noteBanner.hidden = true;
    }

    // Seed selector bar (synchronized two-way with matrix cell seed pills!)
    const seedList = targetBundle?.seeds ?? (cell.seeds?.map((s) => ({
      seed: s.seed,
      state: s.state,
      episodes: s.episodes ?? 0,
      targetEpisodes: s.targetEpisodes,
      baseFrozenWr: s.frozenWr ?? null,
      annealFrozenWr: s.frozenWr ?? null,
      baseR100Wr: s.r100Wr ?? null,
      annealR100Wr: s.r100Wr ?? null,
      stdWr: null,
      nearWr: s.nearWr ?? null,
      r100Pts: [],
      frozenPts: [],
    })) ?? []);

    if (seedList.length > 0) {
      seedBar.hidden = false;
      seedBar.append(el('span', 'hub-cov-ctrl-label', `种子误差带定位 (${seedList.length} 种子)：`));

      const allBtn = el('button', 'hub-spot-seed-pill', `均值 ± 1 SD 全览 (n=${seedList.length})`);
      allBtn.type = 'button';
      allBtn.setAttribute('aria-pressed', String(seed === null));
      allBtn.addEventListener('click', () => cbs.onSelectSeed(null));
      seedBar.append(allBtn);

      const validVals = seedList
        .map((sd) => pickSeedMetric(sd, curveKind, capBaseOnly))
        .filter((v): v is number => typeof v === 'number');
      const grpMean = validVals.length ? mean(validVals) : null;

      for (const sd of seedList) {
        const mVal = pickSeedMetric(sd, curveKind, capBaseOnly);
        const diffStr = mVal !== null && grpMean !== null && validVals.length >= 2
          ? ` (${fmtSigned(mVal - grpMean, 1)})`
          : '';
        const valStr = mVal !== null ? ` · ${mVal.toFixed(1)}%${diffStr}` : '';
        const sb = el(
          'button',
          'hub-spot-seed-pill',
          `${SEED_STATE_SYM[sd.state] ?? ''} seed_${sd.seed}${valStr}`,
        );
        sb.type = 'button';
        sb.dataset.s = sd.state;
        sb.setAttribute('aria-pressed', String(seed === sd.seed));
        sb.addEventListener('click', () => cbs.onSelectSeed(seed === sd.seed ? null : sd.seed));
        seedBar.append(sb);
      }
    } else {
      seedBar.hidden = true;
    }

    // Interactive Peer Comparison Legend (click any peer algorithm to switch spotlight within this scenario!)
    if (peerBundles.length > 0) {
      peerLegend.hidden = false;
      peerLegend.append(el('span', 'hub-cov-ctrl-label', '同图对比算法 (点击可切换聚焦)：'));
      for (const b of peerBundles) {
        const isTgt = b.key === targetKey;
        const isPin = pinnedBundleKeys.has(b.key);
        const colMatch = mat.columns.find((c) => c.method === b.method && (c.regime ?? b.regime) === b.regime);
        const chip = el('button', 'hub-spot-legend-btn');
        chip.type = 'button';
        chip.setAttribute('aria-pressed', String(isTgt));
        if (isPin && !isTgt) chip.dataset.pinned = 'true';
        const sw = el('i', 'hub-legend-swatch');
        sw.style.background = seriesColor(b.colorKey);
        const doneCnt = b.seeds.filter((s) => (capBaseOnly ? s.baseFrozenWr !== null || s.r100Pts.length > 0 : s.state === 'done')).length;
        chip.append(sw, `${isTgt ? '★ ' : isPin ? '📌 ' : ''}${b.label} (${doneCnt}/${b.plannedSeeds})`);
        chip.addEventListener('click', () => {
          if (colMatch) cbs.onSelectColumnInRow(colMatch.id, seed);
        });
        peerLegend.append(chip);
      }
    } else {
      peerLegend.hidden = true;
    }

    leftHead.replaceChildren(
      el(
        'strong',
        '',
        `${sc} (${reg}) — 多算法对比曲线 + ${targetBundle?.label ?? col.label} 均值 ± 1 SD 误差带${seed !== null ? ` [★ 高亮 seed_${seed}]` : ''}`,
      ),
      el('span', 'hub-footnote', '背景淡线=同规制对比基线 · 阴影带=选中算法多子 ±1 SD（外圈虚线包络=Min–Max）· 悬停查任意局数偏差'),
    );
    rightHead.replaceChildren(
      el('strong', '', `${sc} (${reg}) — 同规制终局横评柱 + 逐种子散点分布`),
      el('span', 'hub-footnote', '散点圆圈代表各独立随机种子在均值柱附近的离散位置，点击柱体可切换聚焦算法'),
    );

    // Per-seed detailed comparison table (clickable rows!)
    if (seedList.length > 0) {
      seedTableWrap.hidden = false;
      const tbl = el('table', 'hub-table hub-spot-seed-table');
      const hr = tbl.createTHead().insertRow();
      hr.append(
        el('th', '', '种子编号 (点击定位误差带)'),
        el('th', '', '状态'),
        el('th', '', '累计训练局数'),
        el('th', '', '基础预算冻结'),
        el('th', '', '退火终局冻结'),
        el('th', '', '基础 / 退火末段 R100'),
        el('th', '', '较本组均值偏差 Δ (z-score)'),
        el('th', '', 'Seen std / OOD near'),
      );
      const tb = tbl.createTBody();
      const metricVals = seedList
        .map((sd) => pickSeedMetric(sd, curveKind, capBaseOnly))
        .filter((v): v is number => typeof v === 'number');
      const muRef = metricVals.length ? mean(metricVals) : null;
      const sdRef = metricVals.length >= 2 ? std(metricVals) : 0;

      for (const sd of seedList) {
        const tr = tb.insertRow();
        if (seed === sd.seed) tr.dataset.activeSeed = 'true';
        tr.style.cursor = 'pointer';
        tr.addEventListener('click', () => cbs.onSelectSeed(seed === sd.seed ? null : sd.seed));

        const vCur = pickSeedMetric(sd, curveKind, capBaseOnly);
        const deltaStr = vCur !== null && muRef !== null && metricVals.length >= 2
          ? `${fmtSigned(vCur - muRef, 1)} pp${sdRef > 0.2 ? ` (${fmtSigned((vCur - muRef) / sdRef, 2)} SD)` : ''}`
          : '—';

        tr.append(
          el('td', '', `${seed === sd.seed ? '★ ' : ''}seed_${sd.seed}`),
          el('td', '', `${SEED_STATE_SYM[sd.state] ?? ''} ${SEED_STATE_LABEL[sd.state] ?? sd.state}`),
          el('td', '', sd.episodes > 0 ? `${sd.episodes.toLocaleString('en-US')}${sd.targetEpisodes ? ` / ${sd.targetEpisodes.toLocaleString('en-US')}` : ''} 局` : '—'),
          el('td', '', sd.baseFrozenWr !== null && sd.baseFrozenWr !== undefined ? `${sd.baseFrozenWr.toFixed(1)}%` : '—'),
          el('td', '', sd.annealFrozenWr !== null && sd.annealFrozenWr !== undefined ? `${sd.annealFrozenWr.toFixed(1)}%` : '—'),
          el(
            'td',
            '',
            `${sd.baseR100Wr !== null && sd.baseR100Wr !== undefined ? `${sd.baseR100Wr.toFixed(1)}%` : '—'} / ${sd.annealR100Wr !== null && sd.annealR100Wr !== undefined ? `${sd.annealR100Wr.toFixed(1)}%` : '—'}`,
          ),
          el('td', '', deltaStr),
          el(
            'td',
            '',
            sd.stdWr !== null && sd.stdWr !== undefined && sd.nearWr !== null && sd.nearWr !== undefined
              ? `${sd.stdWr.toFixed(1)}% / ${sd.nearWr.toFixed(1)}%`
              : '—',
          ),
        );
      }
      seedTableWrap.append(tbl);
    } else {
      seedTableWrap.hidden = true;
    }

    // 9-Opponent Breakdown Strip for SC2BA cells (reflects active seed or multi-seed mean!)
    const renderOppStrip = () => {
      if (!targetBundle) { oppHost.hidden = true; return; }
      const useBaseOpp = capBaseOnly;
      const pickOppMap = (sd: HubSeedTrace): Record<string, number> | undefined =>
        useBaseOpp ? (sd.basePerOpp ?? sd.annealPerOpp) : (sd.annealPerOpp ?? sd.basePerOpp);
      const srcSeeds = seed !== null
        ? targetBundle.seeds.filter((s) => s.seed === seed)
        : targetBundle.seeds;
      const maps = srcSeeds.map(pickOppMap).filter((m): m is Record<string, number> => Boolean(m && Object.keys(m).length > 1));
      if (!maps.length) { oppHost.hidden = true; return; }

      oppHost.hidden = false;
      const OPP_KEYS = ['bot', 'qmix', 'vdn', 'dop', 'fop', 'qplex', 'coma', 'iql', 'qtran'] as const;
      const OPP_LBL: Record<string, string> = {
        bot: 'Bot', qmix: 'QMIX', vdn: 'VDN', dop: 'DOP', fop: 'FOP',
        qplex: 'QPLEX', coma: 'COMA', iql: 'IQL', qtran: 'QTRAN',
      };
      const vals: { opp: string; wr: number }[] = [];
      for (const opp of OPP_KEYS) {
        const vs = maps.map((m) => m[opp]).filter((v): v is number => typeof v === 'number');
        if (vs.length) vals.push({ opp, wr: mean(vs) });
      }
      if (!vals.length) { oppHost.hidden = true; return; }

      const all9 = mean(vals.map((v) => v.wr));
      const rl8Vals = vals.filter((v) => v.opp !== 'bot').map((v) => v.wr);
      const rl8 = rl8Vals.length ? mean(rl8Vals) : all9;
      const sorted = [...vals.map((v) => v.wr)].sort((a, b) => a - b);
      const ex1 = sorted.length > 1 ? mean(sorted.slice(1)) : all9;
      const ex2 = sorted.length > 2 ? mean(sorted.slice(2)) : ex1;

      const box = el('div', 'hub-spot-opp-box');
      const oh = el('div', 'hub-spot-opp-head');
      oh.append(
        el(
          'strong',
          '',
          `9 对手分项胜率（${targetBundle.label} · ${seed !== null ? `seed_${seed}` : `${maps.length} 种子均值`} · ${useBaseOpp ? '基础预算' : '退火终局'}）`,
        ),
        el('span', 'hub-spot-opp-pills', `All-9 ${all9.toFixed(1)}% · RL-8 ${rl8.toFixed(1)}% · ExW1 ${ex1.toFixed(1)}% · ExW2 ${ex2.toFixed(1)}%`),
      );
      const grid = el('div', 'hub-spot-opp-grid');
      for (const item of vals) {
        const card = el('div', 'hub-spot-opp-chip');
        card.dataset.band = item.wr >= 75 ? 'hi' : item.wr >= 45 ? 'mid' : item.wr >= 15 ? 'lo' : 'zero';
        const barBg = el('div', 'hub-spot-opp-bar');
        const fill = el('i');
        fill.style.width = `${Math.max(0, Math.min(100, item.wr)).toFixed(1)}%`;
        barBg.append(fill);
        card.append(
          el('span', 'hub-spot-opp-name', OPP_LBL[item.opp] ?? item.opp),
          el('strong', 'hub-spot-opp-val', `${item.wr.toFixed(1)}%`),
          barBg,
        );
        grid.append(card);
      }
      box.append(oh, grid);
      oppHost.replaceChildren(box);
    };
    renderOppStrip();

    renderPkSubpanel(sc, col.id, seed);

    if (cell.cliHint) {
      const cliRow = el('div', 'hub-cov-cli', `补跑/巡检命令（点击复制）：${cell.cliHint}`);
      cliRow.style.cursor = 'pointer';
      cliRow.addEventListener('click', () => {
        void copyText(cell.cliHint!);
        cbs.onCopyNote(`${sc}/${col.label} 命令`);
      });
      cliHost.append(cliRow);
    }

    requestAnimationFrame(redrawCanvases);
  };

  new ResizeObserver(redrawCanvases).observe(leftCanvasWrap);
  new ResizeObserver(redrawCanvases).observe(rightCanvasWrap);
  cbs.registerRedraw(redrawCanvases);

  return {
    element: wrap,
    update: (sel: SpotlightSelection | null) => {
      const prevColId = currentSel?.col.id;
      currentSel = sel;
      if (sel && !manualCurveKind && sel.col.id !== prevColId) {
        curveKind = sel.col.id === 'probe-500ep' ? 'frozen' : 'r100';
      }
      renderAll();
    },
  };
}
