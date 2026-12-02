import type {
  HubBarChartSpec,
  HubBoxStat,
  HubBoxplotSpec,
  HubHeatmapSpec,
  HubLineChartSpec,
  HubLiveMMProgress,
} from '../../data/experiment-hub-types';
import { buildActionToolbar, canvasPngChoice, dataChoices, el } from './exports';
import { canvasPalette, currentTheme, seriesColor } from './theme';

const numFmt = new Intl.NumberFormat('zh-CN');
const fmtNum = (n: number) => numFmt.format(n);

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

function drawLine(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function makeLegend(items: { label: string; colorKey: string; dashed?: boolean }[]): HTMLElement {
  const wrap = el('div', 'hub-legend');
  for (const item of items) {
    const span = el('span', 'hub-legend-item');
    const swatch = el('i', 'hub-legend-swatch');
    swatch.style.background = seriesColor(item.colorKey);
    if (item.dashed) swatch.style.opacity = '0.6';
    span.append(swatch, item.label);
    wrap.append(span);
  }
  return wrap;
}

/* ==================== 1. Line Chart ==================== */

export function renderLineChart(
  spec: HubLineChartSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = spec.id;
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(el('h3', '', spec.title));
  const subEl = spec.subtitle || spec.views?.some((v) => v.subtitle) ? el('p', 'hub-section-sub', spec.views?.[0]?.subtitle ?? spec.subtitle ?? '') : null;
  if (subEl) titleBox.append(subEl);

  const box = el('div', 'hub-chart-box');
  const legendHost = el('div');
  const canvasWrap = el('div', 'hub-canvas-wrap');
  const canvas = el('canvas', 'hub-canvas');
  canvas.style.minWidth = '420px';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', spec.title);
  canvasWrap.append(canvas);
  const readout = el('div', 'hub-chart-readout');

  let activeViewIdx = 0;
  const currentView = () => (spec.views?.length ? spec.views[activeViewIdx] : undefined);
  const currentSeries = () => (currentView()?.series ?? spec.series);
  const currentYLabel = () => (currentView()?.yLabel ?? spec.yLabel);
  const currentYUnit = () => {
    const v = currentView();
    if (!v) return spec.yUnit;
    if (v.yUnit !== undefined) return v.yUnit;
    return activeViewIdx > 0 && !currentYLabel().includes('%') ? '' : spec.yUnit;
  };

  const controls = el('div', 'hub-toolbar');
  if (spec.views && spec.views.length > 1) {
    const select = el('select', 'hub-select');
    select.setAttribute('aria-label', '曲线视图');
    spec.views.forEach((v, i) => select.append(new Option(v.label, String(i))));
    select.addEventListener('change', () => {
      activeViewIdx = Number(select.value);
      draw();
    });
    controls.append(select);
  }
  controls.append(buildActionToolbar({
    linkUrl,
    downloads: [
      canvasPngChoice(canvas, spec.id),
      ...dataChoices(spec.id, () => {
        const hasBand = currentSeries().some((s) => s.points.some((pt) => pt.yLow !== undefined && pt.yHigh !== undefined));
        const rows: (string | number)[][] = [];
        for (const s of currentSeries()) {
          for (const pt of s.points) {
            if (hasBand) {
              rows.push([s.label, pt.x, pt.xLabel ?? String(pt.x), pt.y, pt.yLow ?? '', pt.yHigh ?? '', pt.detail ?? '']);
            } else {
              rows.push([s.label, pt.x, pt.xLabel ?? String(pt.x), pt.y, pt.detail ?? '']);
            }
          }
        }
        return hasBand
          ? { columns: ['series', 'x', 'x_label', 'y', 'y_low', 'y_high', 'detail'], rows }
          : { columns: ['series', 'x', 'x_label', 'y', 'detail'], rows };
      }),
    ],
  }));
  head.append(titleBox, controls);

  const draw = () => {
    const v = currentView();
    if (subEl) subEl.textContent = v?.subtitle ?? spec.subtitle ?? '';
    const series = currentSeries();
    legendHost.replaceChildren(makeLegend(series.map((s) => ({ label: s.label, colorKey: s.colorKey, dashed: s.dashed }))));
    const setup = setupCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const allPts = series.flatMap((s) => s.points);
    if (!allPts.length) return;

    const xs = allPts.map((p) => p.x);
    const ys = allPts.flatMap((p) => [
      p.y,
      ...(p.yLow !== undefined ? [p.yLow] : []),
      ...(p.yHigh !== undefined ? [p.yHigh] : []),
    ]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const unit = currentYUnit();
    let actualYMin: number;
    let actualYMax: number;
    if (v?.yMin !== undefined || v?.yMax !== undefined) {
      actualYMin = v.yMin ?? Math.floor(Math.min(...ys) / 5) * 5;
      actualYMax = v.yMax ?? Math.ceil(Math.max(...ys) / 5) * 5;
    } else if (spec.views && activeViewIdx > 0 && unit === '') {
      actualYMin = Math.max(0, Math.floor(Math.min(...ys) * 0.9));
      actualYMax = Math.ceil(Math.max(...ys) * 1.08);
    } else {
      const yLo = spec.yMin !== undefined ? spec.yMin : Math.floor(Math.min(...ys) / 5) * 5;
      const yHi = spec.yMax !== undefined ? spec.yMax : Math.ceil(Math.max(...ys) / 5) * 5;
      actualYMin = Number.isFinite(yLo) ? yLo : 0;
      actualYMax = Number.isFinite(yHi) ? yHi : 100;
    }
    const ySpan = Math.max(1e-6, actualYMax - actualYMin);
    const xSpan = Math.max(1e-6, maxX - minX);

    const pad = { left: 56, right: 32, top: 24, bottom: 38 };
    const toX = (val: number) => pad.left + ((val - minX) / xSpan) * (width - pad.left - pad.right);
    const clampY = (val: number) => Math.max(actualYMin, Math.min(actualYMax, val));
    const toY = (val: number) => height - pad.bottom - ((val - actualYMin) / ySpan) * (height - pad.top - pad.bottom);

    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    const steps = 5;
    for (let i = 0; i <= steps; i++) {
      const val = actualYMin + (ySpan * i) / steps;
      const y = toY(val);
      ctx.strokeStyle = i === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      drawLine(ctx, pad.left, y, width - pad.right, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.text;
      ctx.fillText(`${Math.round(val * 10) / 10}${unit}`, pad.left - 8, y);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(currentYLabel(), pad.left, 11);

    // X ticks from the series spanning the widest X range, with pixel-distance collision guard
    const refSeries = series.reduce((best, s) => {
      const bMax = best.points.length ? best.points[best.points.length - 1].x : -Infinity;
      const sMax = s.points.length ? s.points[s.points.length - 1].x : -Infinity;
      return sMax > bMax ? s : best;
    }, series[0]);
    const refPts = refSeries.points;
    const plotW = Math.max(60, width - pad.left - pad.right);
    const maxTicks = Math.max(2, Math.floor(plotW / 86));
    const stride = Math.max(1, Math.ceil(refPts.length / maxTicks));
    const endX = refPts.length ? toX(refPts[refPts.length - 1].x) : width - pad.right;
    let lastTickX = -Infinity;
    refPts.forEach((pt, idx) => {
      const isLast = idx === refPts.length - 1;
      if (idx % stride !== 0 && !isLast) return;
      const x = toX(pt.x);
      if (!isLast && endX - x < 64) return;
      if (!isLast && x - lastTickX < 64) return;
      const label = pt.xLabel ?? String(pt.x);
      ctx.fillStyle = pal.text;
      if (isLast) {
        ctx.textAlign = 'right';
        ctx.fillText(label, Math.min(width - 6, x + 22), height - 16);
      } else if (idx === 0) {
        ctx.textAlign = 'left';
        ctx.fillText(label, Math.max(4, x - 14), height - 16);
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(label, x, height - 16);
      }
      lastTickX = x;
    });

    // Pass 1: Translucent mean ± SD error bands rendered beneath all lines
    for (const s of series) {
      const color = seriesColor(s.colorKey);
      let segStart = -1;
      const flushBand = (startIdx: number, endIdx: number) => {
        if (endIdx - startIdx < 1) return;
        ctx.save();
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.16;
        ctx.beginPath();
        for (let i = startIdx; i <= endIdx; i++) {
          const pt = s.points[i];
          const x = toX(pt.x);
          const yHi = toY(clampY(pt.yHigh!));
          if (i === startIdx) ctx.moveTo(x, yHi);
          else ctx.lineTo(x, yHi);
        }
        for (let i = endIdx; i >= startIdx; i--) {
          const pt = s.points[i];
          ctx.lineTo(toX(pt.x), toY(clampY(pt.yLow!)));
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      for (let i = 0; i < s.points.length; i++) {
        const hasBandPt = s.points[i].yLow !== undefined && s.points[i].yHigh !== undefined;
        if (hasBandPt && segStart === -1) segStart = i;
        else if (!hasBandPt && segStart !== -1) {
          flushBand(segStart, i - 1);
          segStart = -1;
        }
      }
      if (segStart !== -1) flushBand(segStart, s.points.length - 1);
    }

    // Pass 2: Crisp mean curves on top
    for (const s of series) {
      if (!s.points.length) continue;
      const color = seriesColor(s.colorKey);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2.25;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (s.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      s.points.forEach((pt, idx) => {
        const x = toX(pt.x);
        const y = toY(clampY(pt.y));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      const hideDenseDots = Boolean(s.hideDots) || s.points.length > 35;
      if (hideDenseDots) {
        const lastPt = s.points[s.points.length - 1];
        drawDot(ctx, toX(lastPt.x), toY(clampY(lastPt.y)), 3.3);
      } else {
        for (const pt of s.points) drawDot(ctx, toX(pt.x), toY(clampY(pt.y)), 3.1);
      }
    }

    const latestSummaries = series.map((s) => {
      const last = s.points[s.points.length - 1];
      return `${s.label} 末档 ${last.y.toFixed(2)}${unit}${last.detail ? ` (${last.detail})` : ''}`;
    });
    readout.textContent = latestSummaries.join('  ｜  ');
  };

  box.append(legendHost, canvasWrap, readout);
  section.append(head, box);
  new ResizeObserver(draw).observe(canvasWrap);
  registerRedraw(draw);
  requestAnimationFrame(draw);
  return section;
}

/* ==================== 2. Boxplot Chart ==================== */

export function renderBoxplot(
  spec: HubBoxplotSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = spec.id;
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(el('h3', '', spec.title));
  if (spec.subtitle) titleBox.append(el('p', 'hub-section-sub', spec.subtitle));

  let modeIdx = 0;
  let selectedGroup = 0;
  let geometry: { left: number; groupW: number } | null = null;

  const box = el('div', 'hub-chart-box');
  const legendHost = el('div');
  const canvasWrap = el('div', 'hub-canvas-wrap');
  const canvas = el('canvas', 'hub-canvas');
  canvas.style.minWidth = '520px';
  canvas.style.cursor = 'pointer';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', spec.title);
  canvasWrap.append(canvas);

  const readout = el('div', 'hub-chart-readout');
  const pickerLabel = el('label', '', '查看项 ');
  const picker = el('select', 'hub-select');
  spec.groups.forEach((g, idx) => picker.append(new Option(g.label, String(idx))));
  const summaryOut = el('output');
  pickerLabel.append(picker);
  readout.append(pickerLabel, summaryOut);

  const controls = el('div', 'hub-toolbar');
  const modeButtons: HTMLButtonElement[] = [];
  if (spec.modes.length > 1) {
    const seg = el('div', 'hub-tabs');
    spec.modes.forEach((m, idx) => {
      const btn = el('button', 'hub-tab', m.label);
      btn.type = 'button';
      btn.setAttribute('aria-selected', String(idx === 0));
      btn.addEventListener('click', () => {
        modeIdx = idx;
        modeButtons.forEach((b, i) => b.setAttribute('aria-selected', String(i === modeIdx)));
        draw();
      });
      modeButtons.push(btn);
      seg.append(btn);
    });
    controls.append(seg);
  }
  controls.append(buildActionToolbar({
    linkUrl,
    downloads: [
      canvasPngChoice(canvas, spec.id),
      ...dataChoices(spec.id, () => {
        const mode = spec.modes[modeIdx];
        const rows: (string | number)[][] = [];
        for (const g of spec.groups) {
          for (const k of mode.keys) {
            const st = g.series[k.key];
            if (!st) continue;
            rows.push([g.label, k.label, st.low, st.q1, st.median, st.q3, st.high, st.interval95?.[0] ?? '', st.interval95?.[1] ?? '']);
          }
        }
        return { columns: ['group', 'series', 'low', 'q1', 'median', 'q3', 'high', 'ci95_low', 'ci95_high'], rows };
      }),
    ],
  }));
  head.append(titleBox, controls);

  const drawSingleBox = (
    ctx: CanvasRenderingContext2D,
    x: number,
    toY: (v: number) => number,
    w: number,
    stat: HubBoxStat,
    color: string,
  ) => {
    const yQ3 = toY(stat.q3);
    const yQ1 = toY(stat.q1);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    drawLine(ctx, x, toY(stat.high), x, yQ3);
    drawLine(ctx, x, yQ1, x, toY(stat.low));
    drawLine(ctx, x - w * 0.32, toY(stat.high), x + w * 0.32, toY(stat.high));
    drawLine(ctx, x - w * 0.32, toY(stat.low), x + w * 0.32, toY(stat.low));
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = color;
    ctx.fillRect(x - w / 2, yQ3, w, Math.max(1.5, yQ1 - yQ3));
    ctx.globalAlpha = 1;
    ctx.strokeRect(x - w / 2, yQ3, w, Math.max(1.5, yQ1 - yQ3));
    ctx.fillStyle = color;
    ctx.fillRect(x - w / 2, toY(stat.median) - 1.1, w, 2.2);
    if (stat.outliers?.length) {
      ctx.globalAlpha = 0.55;
      for (const o of stat.outliers) drawDot(ctx, x, toY(o), 1.6);
      ctx.globalAlpha = 1;
    }
  };

  const draw = () => {
    const mode = spec.modes[modeIdx];
    legendHost.replaceChildren(makeLegend(mode.keys.map((k) => ({ label: k.label, colorKey: k.colorKey }))));
    const gSel = spec.groups[selectedGroup];
    summaryOut.textContent = mode.keys
      .map((k) => {
        const st = gSel?.series[k.key];
        if (!st) return `${k.label} 无数据`;
        const ci = st.interval95 ? ` · 95%CI [${st.interval95[0].toFixed(1)}, ${st.interval95[1].toFixed(1)}]` : '';
        return `${k.label} 中位数 ${st.median.toFixed(1)}${mode.unit} (Q1–Q3 ${st.q1.toFixed(1)}–${st.q3.toFixed(1)})${ci}`;
      })
      .join('  ｜  ');

    const setup = setupCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const pad = { left: 52, right: 16, top: 24, bottom: 38 };
    const yMin = mode.yMin ?? 0;
    const yMax = mode.yMax ?? 100;
    const toY = (v: number) => height - pad.bottom - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * (height - pad.top - pad.bottom);
    const groupW = (width - pad.left - pad.right) / Math.max(1, spec.groups.length);
    geometry = { left: pad.left, groupW };

    ctx.fillStyle = pal.highlight;
    ctx.fillRect(pad.left + groupW * selectedGroup + 1, pad.top, groupW - 2, height - pad.bottom - pad.top);

    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 5; i++) {
      const tick = yMin + ((yMax - yMin) * i) / 5;
      const y = toY(tick);
      ctx.strokeStyle = tick === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      drawLine(ctx, pad.left, y, width - pad.right, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.text;
      ctx.fillText(String(Math.round(tick)), pad.left - 8, y);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(mode.yLabel, pad.left, 11);

    const kCount = mode.keys.length;
    const boxW = Math.min(24, (groupW * 0.72) / Math.max(1, kCount));
    spec.groups.forEach((g, idx) => {
      const cx = pad.left + (idx + 0.5) * groupW;
      ctx.textAlign = 'center';
      ctx.fillStyle = idx === selectedGroup ? pal.textStrong : pal.text;
      ctx.fillText(g.label, cx, height - 16);
      mode.keys.forEach((k, offset) => {
        const st = g.series[k.key];
        if (!st) return;
        const x = kCount === 1 ? cx : cx + (offset - (kCount - 1) / 2) * (boxW + 5);
        drawSingleBox(ctx, x, toY, boxW, st, seriesColor(k.colorKey));
      });
    });
  };

  picker.addEventListener('change', () => {
    selectedGroup = Number(picker.value);
    draw();
  });
  canvas.addEventListener('click', (event) => {
    if (!geometry) return;
    const idx = Math.floor((event.clientX - canvas.getBoundingClientRect().left - geometry.left) / geometry.groupW);
    if (idx >= 0 && idx < spec.groups.length) {
      selectedGroup = idx;
      picker.value = String(idx);
      draw();
    }
  });

  box.append(legendHost, canvasWrap, readout);
  section.append(head, box);
  if (spec.footnote) section.append(el('p', 'hub-footnote', spec.footnote));
  new ResizeObserver(draw).observe(canvasWrap);
  registerRedraw(draw);
  requestAnimationFrame(draw);
  return section;
}

/* ==================== 3. Grouped / Diverging Bar Chart ==================== */

export function renderBarChart(
  spec: HubBarChartSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = spec.id;
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(el('h3', '', spec.title));
  if (spec.subtitle) titleBox.append(el('p', 'hub-section-sub', spec.subtitle));

  const box = el('div', 'hub-chart-box');
  const legendHost = el('div');
  const canvasWrap = el('div', 'hub-canvas-wrap');
  const canvas = el('canvas', 'hub-canvas');
  canvas.style.minWidth = '420px';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', spec.title);
  canvasWrap.append(canvas);

  const controls = buildActionToolbar({
    linkUrl,
    downloads: [
      canvasPngChoice(canvas, spec.id),
      ...dataChoices(spec.id, () => {
        const rows: (string | number)[][] = [];
        for (const g of spec.groups) {
          for (const b of g.bars) rows.push([g.label, b.label, b.value]);
        }
        return { columns: ['group', 'series', 'value'], rows };
      }),
    ],
  });
  head.append(titleBox, controls);

  const draw = () => {
    const uniqLegend = new Map<string, { label: string; colorKey: string }>();
    for (const g of spec.groups) for (const b of g.bars) if (!uniqLegend.has(b.label)) uniqLegend.set(b.label, { label: b.label, colorKey: b.colorKey });
    legendHost.replaceChildren(makeLegend([...uniqLegend.values()]));

    const setup = setupCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const vals = spec.groups.flatMap((g) => g.bars.map((b) => b.value));
    const yMin = spec.yMin ?? Math.min(0, ...vals);
    const yMax = spec.yMax ?? Math.ceil(Math.max(10, ...vals) * 1.12);
    const pad = { left: 54, right: 16, top: 36, bottom: 44 };
    const toY = (v: number) => height - pad.bottom - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * (height - pad.top - pad.bottom);

    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const val = yMin + ((yMax - yMin) * i) / ticks;
      const y = toY(val);
      ctx.strokeStyle = Math.abs(val) < 1e-6 ? pal.axis : pal.grid;
      ctx.lineWidth = Math.abs(val) < 1e-6 ? 1.4 : 1;
      drawLine(ctx, pad.left, y, width - pad.right, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.text;
      ctx.fillText(`${Math.round(val * 10) / 10}${spec.yUnit}`, pad.left - 8, y);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(spec.yLabel, pad.left, 10);

    const groupW = (width - pad.left - pad.right) / Math.max(1, spec.groups.length);
    const yZero = toY(0);
    let prevLabelY = Infinity;
    let prevLabelX = -Infinity;
    spec.groups.forEach((g, gIdx) => {
      const cx = pad.left + (gIdx + 0.5) * groupW;
      ctx.textAlign = 'center';
      ctx.fillStyle = pal.text;
      ctx.font = '10.5px Consolas, monospace';
      const maxLabelW = Math.max(44, groupW - 8);
      if (ctx.measureText(g.label).width > maxLabelW) {
        // Wrap cleanly into 2 lines: algorithm name on line 1, "(n/3)" seed count on line 2
        const mSeed = g.label.match(/^(.*?)\s*(\([^)]*\))$/);
        let line1 = mSeed ? mSeed[1].replace(/\s*\(Ours\)$/, '').trim() : g.label;
        const line2 = mSeed ? mSeed[2] : '';
        if (ctx.measureText(line1).width > maxLabelW) {
          line1 = line1.replace(/^PyMARL\s+/i, '');
        }
        ctx.fillText(line1, cx, height - 25);
        if (line2) {
          ctx.font = '9.5px Consolas, monospace';
          ctx.fillText(line2, cx, height - 11);
        }
      } else {
        ctx.fillText(g.label, cx, height - 18);
      }

      const bCount = g.bars.length;
      const barGap = groupW < 72 ? 2 : 3;
      const bw = Math.max(4, Math.min(34, (groupW * 0.78 - barGap * Math.max(0, bCount - 1)) / Math.max(1, bCount)));
      g.bars.forEach((b, bIdx) => {
        const x = cx + (bIdx - (bCount - 1) / 2) * (bw + barGap);
        const yVal = toY(b.value);
        const top = Math.min(yVal, yZero);
        const h = Math.max(1.5, Math.abs(yZero - yVal));
        ctx.fillStyle = seriesColor(b.colorKey);
        ctx.globalAlpha = 0.85;
        ctx.fillRect(x - bw / 2, top, bw, h);
        ctx.globalAlpha = 1;
        if (bw < 8.5 && bCount > 2 && bIdx === 0) return;
        ctx.fillStyle = pal.textStrong;
        ctx.font = bw < 13 ? '8.5px Consolas, monospace' : bw < 22 ? '9px Consolas, monospace' : '10px Consolas, monospace';
        const valText = bw < 13 ? `${b.value > 0 && spec.zeroLine ? '+' : ''}${Math.round(b.value)}` : `${b.value > 0 && spec.zeroLine ? '+' : ''}${b.value}`;
        let labelY = b.value >= 0 ? top - 6 : top + h + 9;
        // Stagger adjacent top value labels across bars & groups when narrow and similar in height
        if (b.value >= 0 && Math.abs(x - prevLabelX) < 22 && Math.abs(labelY - prevLabelY) < 9) {
          labelY = Math.max(20, labelY - 9);
        }
        ctx.fillText(valText, x, labelY);
        prevLabelX = x;
        prevLabelY = labelY;
      });
    });
  };

  box.append(legendHost, canvasWrap);
  section.append(head, box);
  new ResizeObserver(draw).observe(canvasWrap);
  registerRedraw(draw);
  requestAnimationFrame(draw);
  return section;
}

/* ==================== 4. Interactive 8x8 Heatmap Matrix ==================== */

export function renderHeatmap(
  spec: HubHeatmapSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = spec.id;
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(el('h3', '', spec.title));
  if (spec.subtitle) titleBox.append(el('p', 'hub-section-sub', spec.subtitle));

  head.append(titleBox, buildActionToolbar({
    linkUrl,
    downloads: dataChoices(spec.id, () => ({
      columns: ['policy', 'opponent', 'win_rate_pct', 'wins', 'losses', 'draws', 'games'],
      rows: spec.cells.map((c) => [c.policy.toUpperCase(), c.opponent.toUpperCase(), Number((c.winRate * 100).toFixed(2)), c.wins, c.losses, c.draws, c.games]),
    })),
  }));

  const cellMap = new Map(spec.cells.map((c) => [`${c.policy}/${c.opponent}`, c]));
  const tableWrap = el('div', 'hub-table-wrap');
  const table = el('table', 'hub-matrix-table');
  const detail = el('dl', 'hub-match-detail');
  const buttons: { btn: HTMLButtonElement; rate: number }[] = [];
  let selectedBtn: HTMLButtonElement | null = null;

  const heatColor = (rate: number): { bg: string; ink: string } => {
    const light = currentTheme() === 'light';
    const stops = light
      ? [[243, 214, 219], [228, 236, 245], [22, 134, 108]]
      : [[91, 49, 87], [38, 64, 100], [23, 124, 112]];
    const idx = rate < 0.5 ? 0 : 1;
    const frac = Math.max(0, Math.min(1, 2 * rate - idx));
    const rgb = stops[idx].map((s, ch) => Math.round(s + (stops[idx + 1][ch] - s) * frac));
    const ink = light ? (rate > 0.72 ? '#ffffff' : '#13202e') : '#f5f9fc';
    return { bg: `rgb(${rgb.join(',')})`, ink };
  };

  const recolor = () => {
    for (const item of buttons) {
      const c = heatColor(item.rate);
      item.btn.style.setProperty('--heat', c.bg);
      item.btn.style.setProperty('--heat-ink', c.ink);
    }
  };

  const showCell = (c: HubHeatmapSpec['cells'][number], btn: HTMLButtonElement) => {
    if (selectedBtn) selectedBtn.setAttribute('aria-pressed', 'false');
    selectedBtn = btn;
    btn.setAttribute('aria-pressed', 'true');
    const items: [string, string][] = [
      ['对阵', `${c.policy.toUpperCase()} vs ${c.opponent.toUpperCase()}`],
      ['胜率 (含平局分母)', `${(c.winRate * 100).toFixed(1)}%`],
      ['合计 · 胜 / 负 / 平', `${fmtNum(c.wins)} / ${fmtNum(c.losses)} / ${fmtNum(c.draws)} (${fmtNum(c.games)} 局)`],
      ...(c.redWins !== undefined ? [['行策略执红 · 胜 / 负 / 平', `${c.redWins} / ${c.redLosses} / ${c.redDraws}`] as [string, string]] : []),
      ...(c.blueWins !== undefined ? [['行策略执蓝 · 胜 / 负 / 平', `${c.blueWins} / ${c.blueLosses} / ${c.blueDraws}`] as [string, string]] : []),
    ];
    detail.replaceChildren(...items.map(([k, v]) => {
      const d = el('div');
      d.append(el('dt', '', k), el('dd', '', v));
      return d;
    }));
  };

  const thead = table.createTHead().insertRow();
  thead.append(el('th', '', '行 \\ 列'), ...spec.policies.map((p) => el('th', '', p.toUpperCase())));
  const tbody = table.createTBody();
  for (const p of spec.policies) {
    const tr = tbody.insertRow();
    const rh = el('th', '', p.toUpperCase());
    rh.scope = 'row';
    tr.append(rh);
    for (const opp of spec.policies) {
      const td = tr.insertCell();
      if (p === opp) {
        td.append(el('span', 'hub-matrix-diag', '—'));
        continue;
      }
      const match = cellMap.get(`${p}/${opp}`);
      if (!match) continue;
      const btn = el('button', 'hub-matrix-cell', `${(match.winRate * 100).toFixed(1)}%`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => showCell(match, btn));
      buttons.push({ btn, rate: match.winRate });
      td.append(btn);
      if (!selectedBtn) showCell(match, btn);
    }
  }
  recolor();
  tableWrap.append(table);
  section.append(head, tableWrap, detail);

  if (spec.ranking?.length) {
    const rankBox = el('div', 'hub-chart-box');
    rankBox.append(el('strong', '', '等权对手平均胜率排行'));
    const ol = el('ol', 'hub-ranking-list');
    for (const r of spec.ranking) {
      const li = el('li');
      const bar = el('span', 'hub-rank-bar');
      const fill = el('i');
      fill.style.width = `${(r.meanWinRate * 100).toFixed(1)}%`;
      bar.append(fill);
      li.append(el('span', '', r.policy.toUpperCase()), bar, el('strong', '', `${(r.meanWinRate * 100).toFixed(2)}%`));
      ol.append(li);
    }
    rankBox.append(ol);
    section.append(rankBox);
  }

  registerRedraw(recolor);
  return section;
}

/* ==================== 5. HRL-IMCBS Live MM 3-Chart Suite (v08/v09) ==================== */

const MM_METHODS = [
  { key: 'im', name: 'Original IM hash', colorKey: 'amber' },
  { key: 'im-medoid-32', name: 'IM-medoid-32', colorKey: 'violet' },
  { key: 'independent-raw-medoid-32', name: 'Unit-set-32', colorKey: 'emerald' },
  { key: 'grid-zero-medoid-32', name: 'IM-CNN-32', colorKey: 'cyan' },
];

const quantile = (sorted: number[], q: number) => {
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  return sorted[lo] + (sorted[Math.ceil(idx)] - sorted[lo]) * (idx - lo);
};

export function renderLiveMM(
  payload: HubLiveMMProgress,
  recordSlug: string,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = 'release-live';
  const methods = MM_METHODS.filter((m) => payload.methods.includes(m.key));
  const stepLabel = (s: number) => (s % 1000 === 0 ? `${s / 1000}k` : fmtNum(s));
  const rate = (r: { wins: number; episodes: number }) => (100 * r.wins) / r.episodes;

  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(
    el('h3', '', '实时实验图表（自动 20 秒同步本地检查点）'),
    el('p', 'hub-section-sub', payload.updatedAt ? `最近心跳 ${payload.updatedAt.slice(0, 19).replace('T', ' ')}` : '直接读取本地 state_runs 检查点'),
  );
  const topTools = el('div', 'hub-toolbar');

  const stepSelect = el('select', 'hub-select');
  payload.steps.forEach((s) => stepSelect.append(new Option(`冻结档 ${stepLabel(s)}`, String(s))));
  stepSelect.value = String(payload.steps[payload.steps.length - 1] ?? 40000);
  if (payload.overview) topTools.append(stepSelect);

  const mapSelect = el('select', 'hub-select');
  const trainScenes = payload.scenes.filter((s) => payload.showBars || s.key !== 'sce-1');
  trainScenes.forEach((s) => mapSelect.append(new Option(`训练场景 ${s.label}`, s.key)));
  const firstWithTrain = trainScenes.find((s) => s.training.length) ?? trainScenes[0];
  if (firstWithTrain) mapSelect.value = firstWithTrain.key;
  if (payload.overview) topTools.append(mapSelect);

  head.append(titleBox, topTools);
  const legendHost = el('div');

  // 1) Bar Chart (v09 4-encoder average frozen win rate)
  const barBox = el('div', 'hub-chart-box');
  barBox.hidden = !payload.showBars;
  const barHead = el('div', 'hub-section-head');
  barHead.append(el('strong', '', '冻结胜率柱状图'));
  const cohortSel = el('select', 'hub-select');
  cohortSel.append(new Option('已产生胜率的种子', 'available'), new Option('共同验收种子', 'paired'));
  const barCanvas = el('canvas', 'hub-canvas');
  const barStatus = el('p', 'hub-footnote');
  const barTools = el('div', 'hub-toolbar');
  barTools.append(cohortSel, buildActionToolbar({
    linkUrl,
    downloads: [canvasPngChoice(barCanvas, `${recordSlug}-bars`)],
  }));
  barHead.append(barTools);
  barBox.append(barHead, barCanvas, barStatus);

  // 2) Training line chart
  const trainBox = el('div', 'hub-chart-box');
  const trainHead = el('div', 'hub-section-head');
  trainHead.append(el('strong', '', '训练窗口胜率折线（细线为逐种子，粗线为中位数，虚线为运行中）'));
  const trainCanvas = el('canvas', 'hub-canvas');
  const trainStatus = el('p', 'hub-footnote');
  trainHead.append(buildActionToolbar({
    linkUrl,
    downloads: [canvasPngChoice(trainCanvas, `${recordSlug}-training`)],
  }));
  trainBox.append(trainHead, trainCanvas, trainStatus);

  // 3) Frozen Boxplot
  const boxBox = el('div', 'hub-chart-box');
  const boxHead = el('div', 'hub-section-head');
  boxHead.append(el('strong', '', '冻结评测逐种子箱线图'));
  const metricSel = el('select', 'hub-select');
  metricSel.append(new Option('冻结胜率 (%)', 'wins'), new Option('配对差 (Original IM hash − IM-CNN-32)', 'delta'));
  const boxCanvas = el('canvas', 'hub-canvas');
  const groupSel = el('select', 'hub-select');
  const boxStatus = el('output', 'hub-footnote');
  const boxTools = el('div', 'hub-toolbar');
  boxTools.append(metricSel, buildActionToolbar({
    linkUrl,
    downloads: [canvasPngChoice(boxCanvas, `${recordSlug}-boxplot`)],
  }));
  boxHead.append(boxTools);
  const boxFooter = el('div', 'hub-chart-readout');
  boxFooter.append(groupSel, boxStatus);
  boxBox.append(boxHead, boxCanvas, boxFooter);

  const frozenGroups = (verifiedOnly: boolean) => {
    const ok = (r: { verified: boolean }) => !verifiedOnly || r.verified !== false;
    if (payload.overview) {
      const st = Number(stepSelect.value);
      return payload.scenes.map((sc) => ({ key: sc.key, label: sc.label, rows: sc.frozen.filter((r) => r.step === st && ok(r)) }));
    }
    const sc = payload.scenes[0];
    return payload.steps.map((st) => ({ key: String(st), label: stepLabel(st), rows: sc.frozen.filter((r) => r.step === st && ok(r)) }));
  };

  const initGroups = frozenGroups(false);
  initGroups.forEach((g) => groupSel.append(new Option(g.label, g.key)));
  groupSel.value = initGroups[initGroups.length - 1]?.key ?? '';

  const drawAxes = (canvas: HTMLCanvasElement, labels: string[], ticks: number[], unit: string) => {
    const setup = setupCanvas(canvas);
    if (!setup) return null;
    const { ctx, width, height } = setup;
    const pal = canvasPalette();
    const left = 52;
    const right = width - 14;
    const top = 18;
    const bottom = height - 34;
    const size = (right - left) / Math.max(1, labels.length);
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const x = (i: number) => left + (i + 0.5) * size;
    const y = (v: number) => bottom - ((v - lo) / Math.max(1e-6, hi - lo)) * (bottom - top);
    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const tick of ticks) {
      const py = y(tick);
      ctx.strokeStyle = tick === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      drawLine(ctx, left, py, right, py);
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.text;
      ctx.fillText(`${tick}${unit}`, left - 7, py);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = pal.text;
    labels.forEach((lbl, i) => ctx.fillText(lbl, x(i), bottom + 17));
    return { ctx, x, y, size };
  };

  const drawAll = () => {
    legendHost.replaceChildren(makeLegend(methods.map((m) => ({ label: m.name, colorKey: m.colorKey }))));

    // Bars
    if (payload.showBars) {
      const groups = frozenGroups(false);
      const pairedOnly = cohortSel.value === 'paired';
      const seriesPerGroup = groups.map((g) => {
        const byM = methods.map((m) => ({ ...m, rows: g.rows.filter((r) => r.method === m.key) }));
        const common = new Set(
          byM[0].rows
            .filter((r) => r.verified && byM.every((s) => s.rows.some((o) => o.seed === r.seed && o.verified)))
            .map((r) => r.seed),
        );
        return byM.map((s) => {
          const rows = pairedOnly ? s.rows.filter((r) => common.has(r.seed) && r.verified) : s.rows;
          const avg = rows.length ? rows.reduce((acc, r) => acc + rate(r), 0) / rows.length : null;
          return { ...s, rows, avg, provisional: rows.some((r) => !r.verified) };
        });
      });
      const hasAny = seriesPerGroup.some((s) => s.some((x) => x.rows.length > 0));
      barCanvas.hidden = !hasAny;
      if (!hasAny) {
        barStatus.textContent = pairedOnly ? '等待四种编码在同一检查点产生共同验收种子。' : '等待首个检查点完成冻结评测。';
      } else {
        const gIdx = Math.max(0, groups.findIndex((g) => g.key === groupSel.value));
        barStatus.textContent =
          groups[gIdx].label + ' · ' +
          seriesPerGroup[gIdx]
            .map((s) => (s.avg === null ? `${s.name} 等待中` : `${s.name} ${s.avg.toFixed(1)}% (n=${s.rows.length}/${payload.seedCount}${s.provisional ? ' 含待验收' : ''})`))
            .join(' · ');
        const plot = drawAxes(barCanvas, groups.map((g) => g.label), [0, 25, 50, 75, 100], '%');
        if (plot) {
          const bw = Math.min((plot.size * 0.82) / methods.length, 48);
          seriesPerGroup.forEach((ser, gi) => {
            ser.forEach((item, mi) => {
              if (item.avg === null) return;
              const x = plot.x(gi) + (mi - (ser.length - 1) / 2) * bw;
              const top = plot.y(item.avg);
              plot.ctx.fillStyle = seriesColor(item.colorKey);
              plot.ctx.globalAlpha = item.provisional ? 0.42 : 0.84;
              plot.ctx.fillRect(x - bw * 0.42, top, bw * 0.84, Math.max(1.5, plot.y(0) - top));
              plot.ctx.globalAlpha = 1;
            });
          });
        }
      }
    }

    // Training lines
    const activeScene = payload.scenes.find((s) => s.key === mapSelect.value) ?? payload.scenes[0];
    const pts = activeScene?.training ?? [];
    trainCanvas.hidden = !pts.length;
    trainStatus.textContent = pts.length
      ? `${activeScene.label} · ` + methods.map((m) => `${m.name} ${new Set(pts.filter((r) => r.method === m.key).map((r) => r.seed)).size}/${payload.seedCount} 种子`).join(' · ')
      : `${activeScene?.label ?? ''} 等待首次 Q 训练检查点。`;
    if (pts.length) {
      const plot = drawAxes(trainCanvas, payload.steps.map(stepLabel), [0, 25, 50, 75, 100], '%');
      if (plot) {
        const idxMap = new Map(payload.steps.map((s, i) => [s, i]));
        const trace = (rows: { step: number; val: number; verified: boolean }[], lw: number, alpha: number) => {
          plot.ctx.globalAlpha = alpha;
          plot.ctx.lineWidth = lw;
          let prev: { i: number; x: number; y: number; verified: boolean } | null = null;
          for (const r of rows) {
            const i = idxMap.get(r.step);
            if (i === undefined) continue;
            const px = plot.x(i);
            const py = plot.y(r.val);
            if (prev && prev.i === i - 1) {
              plot.ctx.setLineDash(prev.verified && r.verified ? [] : [4, 3]);
              drawLine(plot.ctx, prev.x, prev.y, px, py);
            }
            drawDot(plot.ctx, px, py, lw * 1.15 + 1);
            prev = { i, x: px, y: py, verified: r.verified };
          }
          plot.ctx.setLineDash([]);
          plot.ctx.globalAlpha = 1;
        };
        for (const m of methods) {
          const rows = pts.filter((r) => r.method === m.key);
          const bySeed = new Map<string, { step: number; val: number; verified: boolean }[]>();
          for (const r of rows) {
            if (!bySeed.has(r.seed)) bySeed.set(r.seed, []);
            bySeed.get(r.seed)!.push({ step: r.step, val: rate(r), verified: r.verified });
          }
          plot.ctx.strokeStyle = plot.ctx.fillStyle = seriesColor(m.colorKey);
          for (const ser of bySeed.values()) trace(ser, 0.9, 0.36);
          const medSeries = payload.steps.flatMap((st) => {
            const co = rows.filter((r) => r.step === st);
            if (!co.length) return [];
            const sorted = co.map(rate).sort((a, b) => a - b);
            return [{ step: st, val: quantile(sorted, 0.5), verified: co.every((r) => r.verified) }];
          });
          trace(medSeries, 2.3, 1);
        }
      }
    }

    // Frozen boxplots
    const vGroups = frozenGroups(true);
    const isDelta = metricSel.value === 'delta';
    const allSeries = vGroups.map((g) => {
      if (!isDelta) {
        return methods.map((m) => ({
          ...m,
          vals: g.rows.filter((r) => r.method === m.key).map(rate),
        }));
      }
      const baseMap = new Map(g.rows.filter((r) => r.method === 'grid-zero-medoid-32').map((r) => [r.seed, r]));
      const deltas = g.rows
        .filter((r) => r.method === 'im' && baseMap.has(r.seed))
        .map((r) => rate(r) - rate(baseMap.get(r.seed)!));
      return [{ key: 'delta', name: 'Original IM hash − IM-CNN-32', colorKey: 'cyan', vals: deltas }];
    });
    const flatVals = allSeries.flatMap((s) => s.flatMap((x) => x.vals));
    boxCanvas.hidden = !flatVals.length;
    if (!flatVals.length) {
      boxStatus.textContent = isDelta ? '等待同种子配对冻结评测完成。' : '等待首个种子的冻结评测验收。';
    } else {
      const gi = Math.max(0, vGroups.findIndex((g) => g.key === groupSel.value));
      const unit = isDelta ? ' pp' : '%';
      boxStatus.textContent =
        vGroups[gi].label + ' · ' +
        allSeries[gi]
          .map((s) => (s.vals.length ? `${s.name} n=${s.vals.length}, 中位 ${quantile([...s.vals].sort((a, b) => a - b), 0.5).toFixed(1)}${unit}` : `${s.name} 等待中`))
          .join(' · ');
      const bound = Math.max(10, Math.ceil(Math.max(...flatVals.map(Math.abs)) / 10) * 10);
      const ticks = isDelta ? [-bound, -bound / 2, 0, bound / 2, bound] : [0, 25, 50, 75, 100];
      const plot = drawAxes(boxCanvas, vGroups.map((g) => g.label), ticks, isDelta ? '' : '%');
      if (plot) {
        allSeries.forEach((ser, gIdx) => {
          const spacing = Math.min((plot.size * 0.82) / Math.max(1, ser.length), 44);
          const w = spacing * 0.72;
          ser.forEach((item, mIdx) => {
            if (!item.vals.length) return;
            const sorted = [...item.vals].sort((a, b) => a - b);
            const q1 = quantile(sorted, 0.25);
            const med = quantile(sorted, 0.5);
            const q3 = quantile(sorted, 0.75);
            const iqr = q3 - q1;
            const inside = sorted.filter((v) => v >= q1 - 1.5 * iqr && v <= q3 + 1.5 * iqr);
            const lo = inside[0] ?? sorted[0];
            const hi = inside[inside.length - 1] ?? sorted[sorted.length - 1];
            const cx = plot.x(gIdx) + (mIdx - (ser.length - 1) / 2) * spacing;
            const col = seriesColor(item.colorKey);
            plot.ctx.strokeStyle = plot.ctx.fillStyle = col;
            plot.ctx.lineWidth = 1.25;
            drawLine(plot.ctx, cx, plot.y(lo), cx, plot.y(q1));
            drawLine(plot.ctx, cx, plot.y(q3), cx, plot.y(hi));
            drawLine(plot.ctx, cx - w * 0.28, plot.y(lo), cx + w * 0.28, plot.y(lo));
            drawLine(plot.ctx, cx - w * 0.28, plot.y(hi), cx + w * 0.28, plot.y(hi));
            plot.ctx.globalAlpha = 0.22;
            plot.ctx.fillRect(cx - w / 2, plot.y(q3), w, Math.max(1.5, plot.y(q1) - plot.y(q3)));
            plot.ctx.globalAlpha = 1;
            plot.ctx.strokeRect(cx - w / 2, plot.y(q3), w, Math.max(1.5, plot.y(q1) - plot.y(q3)));
            drawLine(plot.ctx, cx - w / 2, plot.y(med), cx + w / 2, plot.y(med));
            plot.ctx.globalAlpha = 0.75;
            item.vals.forEach((v, k) => drawDot(plot.ctx, cx + ((k + 0.5) / item.vals.length - 0.5) * w * 0.65, plot.y(v), 2.1));
            plot.ctx.globalAlpha = 1;
          });
        });
      }
    }
  };

  for (const sel of [stepSelect, mapSelect, cohortSel, metricSel, groupSel]) sel.addEventListener('change', drawAll);
  section.append(head, legendHost, barBox, trainBox, boxBox);
  const ro = new ResizeObserver(drawAll);
  ro.observe(trainBox);
  registerRedraw(drawAll);
  requestAnimationFrame(drawAll);
  return section;
}
