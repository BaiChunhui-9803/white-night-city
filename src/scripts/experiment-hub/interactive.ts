import type { HubCasesSpec, HubLayersSpec, HubPlanNode } from '../../data/experiment-hub-types';
import { buildActionToolbar, canvasPngChoice, dataChoices, el } from './exports';
import { canvasPalette, currentTheme } from './theme';

/* ==================== 1. Synchronized Dual 3-Layer 3D Potential Fire Density Viewer ==================== */

interface LayerScene {
  episode: string;
  bounds: [number, number, number, number];
  extent: [number, number, number, number];
  influence_scale: number;
  influence: number[][];
  contact: number[][];
  palettes: Record<string, string[]>;
  units: { label: string; side: 'friendly' | 'enemy'; x: number; y: number; world_x: number; world_y: number; envelope_radius: number }[];
}

export function renderLayers3D(
  spec: HubLayersSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: (extra?: Record<string, string>) => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = 'release-layers';
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(
    el('h3', '', '同一开局的三层 3D 潜在火力密度视图（交互版 + 白底论文版同步）'),
    el('p', 'hub-section-sub', '拖拽任一画布或微调方位角、仰角与层间距，双视图实时联动；支持逐层选色与当前视角 PDF / 300 DPI PNG 导出'),
  );
  const actionsHost = el('div', 'hub-toolbar');
  head.append(titleBox, actionsHost);
  const status = el('p', 'hub-footnote', '正在读取三层 3D 图层数据…');
  const content = el('div');
  content.hidden = true;
  section.append(head, status, content);

  const defaults = { azimuth: 34, elevation: 26, spacing: 15 };
  const state = { ...defaults };
  const inputs: Record<string, { range: HTMLInputElement; num: HTMLInputElement }> = {};

  const ctrlGrid = el('div', 'hub-layers-controls');
  const makeCam = (key: keyof typeof defaults, label: string, min: number, max: number) => {
    const wrap = el('div', 'hub-camera-ctrl');
    wrap.append(el('span', '', label));
    const steppers = el('div', 'hub-steppers');
    const minus = el('button', 'hub-btn ghost', '−');
    minus.type = 'button';
    const num = el('input');
    num.type = 'number';
    num.min = String(min);
    num.max = String(max);
    num.step = '0.1';
    num.value = String(defaults[key]);
    const plus = el('button', 'hub-btn ghost', '+');
    plus.type = 'button';
    steppers.append(minus, num, plus);
    const range = el('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = '0.1';
    range.value = String(defaults[key]);
    wrap.append(steppers, range);
    inputs[key] = { range, num };

    const setVal = (v: number) => {
      const clamped = Math.max(min, Math.min(max, Math.round(v * 10) / 10));
      state[key] = clamped;
      range.value = String(clamped);
      num.value = String(clamped);
      paintBoth();
    };
    range.addEventListener('input', () => setVal(Number(range.value)));
    num.addEventListener('change', () => setVal(Number(num.value)));
    minus.addEventListener('click', () => setVal(state[key] - 0.5));
    plus.addEventListener('click', () => setVal(state[key] + 0.5));
    return wrap;
  };

  ctrlGrid.append(
    makeCam('azimuth', '方位角 (°)', -180, 180),
    makeCam('elevation', '仰角 (°)', 16, 52),
    makeCam('spacing', '层间距', 4, 44),
  );

  const unitWrap = el('label', 'hub-field', '定位单位');
  const unitSelect = el('select', 'hub-select');
  unitWrap.append(unitSelect);
  const resetBtn = el('button', 'hub-btn ghost', '重置视角');
  resetBtn.type = 'button';
  ctrlGrid.append(unitWrap, resetBtn);

  const views = el('div', 'hub-layers-views');
  const figInter = el('figure');
  const canvasInter = el('canvas', 'hub-layer-canvas');
  figInter.append(el('figcaption', '', '交互版（随面板深/浅主题适配）'), canvasInter);
  const figPaper = el('figure');
  const canvasPaper = el('canvas', 'hub-layer-canvas');
  figPaper.append(el('figcaption', '', '白底论文展示版（独立逐层配色）'), canvasPaper);
  views.append(figInter, figPaper);

  const paletteField = el('fieldset', 'hub-paper-palettes');
  paletteField.append(el('legend', '', '论文展示版逐层配色'));
  const palGrid = el('div', 'hub-palette-grid');
  const palSelects: Record<'units' | 'influence' | 'contact', HTMLSelectElement> = {
    units: el('select', 'hub-select'),
    influence: el('select', 'hub-select'),
    contact: el('select', 'hub-select'),
  };
  const palScales: Record<'influence' | 'contact', HTMLElement> = {
    influence: el('div', 'hub-palette-scale'),
    contact: el('div', 'hub-palette-scale'),
  };
  for (const [k, lbl] of [
    ['units', '顶层 · 兵位与射程包络'],
    ['influence', '中层 · 带符号势力图'],
    ['contact', '下层 · 潜在火力密度'],
  ] as const) {
    const col = el('div');
    const lab = el('label', 'hub-field', lbl);
    for (const opt of spec.palettes.groups[k]) palSelects[k].append(new Option(opt.label, opt.id));
    palSelects[k].value = spec.palettes.defaults[k];
    lab.append(palSelects[k]);
    col.append(lab);
    if (k !== 'units') {
      col.append(palScales[k]);
      const lrow = el('div', 'hub-palette-labels');
      lrow.append(...(k === 'influence' ? [el('span', '', '负'), el('span', '', '0'), el('span', '', '正')] : [el('span', '', '低'), el('span', '', '高')]));
      col.append(lrow);
    }
    palGrid.append(col);
  }
  paletteField.append(palGrid);

  const unitMeta = el('p', 'hub-footnote');
  const formulaNote = el('details', 'hub-details');
  const formulaText = el('p', 'hub-footnote');
  formulaNote.append(el('summary', '', '潜在火力密度的计算口径'), formulaText);

  content.append(ctrlGrid, views, paletteField, unitMeta, formulaNote);

  let scene: LayerScene | null = null;
  let drag: { id: number; x: number; y: number; az: number; elv: number } | null = null;

  const corners = ([l, r, b, t]: [number, number, number, number]): [number, number][] => [[l, b], [r, b], [r, t], [l, t]];

  const resolvePaperColors = () => {
    if (!scene) return null;
    const uOpt = spec.palettes.groups.units.find((o) => o.id === palSelects.units.value) ?? spec.palettes.groups.units[0];
    const pick = (k: 'influence' | 'contact') => {
      const opt = spec.palettes.groups[k].find((o) => o.id === palSelects[k].value) ?? spec.palettes.groups[k][0];
      return opt.source ? scene!.palettes[opt.source] : (opt.colors ?? scene!.palettes.magma);
    };
    return {
      units: { friendly: uOpt.friendly, enemy: uOpt.enemy },
      influence: pick('influence'),
      contact: pick('contact'),
    };
  };

  const updateSwatches = () => {
    const c = resolvePaperColors();
    if (!c) return;
    palScales.influence.style.backgroundImage = `linear-gradient(to right, ${c.influence.join(',')})`;
    palScales.contact.style.backgroundImage = `linear-gradient(to right, ${c.contact.join(',')})`;
  };

  const paintOne = (canvas: HTMLCanvasElement, paperMode: boolean) => {
    if (!scene) return;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    if (width < 120 || height < 120) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const useLight = paperMode || currentTheme() === 'light';
    const theme = useLight
      ? { bg: '#ffffff', guide: '#bac6d1', base: '#f8fafc', rim: '#8294a6', top: '#f1f5f9', topRim: '#71849a', text: '#142739', label: '#1d3246', markerRim: '#304457', sel: '#b46910' }
      : { bg: '#0b1724', guide: '#30526a', base: '#152a3c', rim: '#53718a', top: '#182f42', topRim: '#627c93', text: '#eff6fc', label: '#cbdcea', markerRim: '#0b1724', sel: '#fcdb8c' };

    const colors = paperMode
      ? resolvePaperColors()!
      : { units: { friendly: '#78bcfc', enemy: '#f6ae76' }, influence: scene.palettes.RdBu, contact: scene.palettes.magma };

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.lineWidth = 1;
    const labelFont = `600 ${width < 430 ? 10 : 12}px system-ui, sans-serif`;
    ctx.font = labelFont;
    const gutter = Math.ceil(ctx.measureText('潜在火力密度').width) + 16;

    const az = (state.azimuth * Math.PI) / 180;
    const elv = (state.elevation * Math.PI) / 180;
    const cos = Math.cos(az);
    const sin = Math.sin(az);
    const near = Math.sin(elv);
    const rise = Math.cos(elv);
    const [leftB, rightB, bottomB, topB] = scene.bounds;
    const mx = (leftB + rightB) / 2;
    const my = (bottomB + topB) / 2;
    const gap = state.spacing;
    const raw = (x: number, y: number, z: number): [number, number] => [
      (x - mx) * cos - (y - my) * sin,
      ((x - mx) * sin + (y - my) * cos) * near - z * rise,
    ];
    const frame = corners(scene.bounds);
    const lim = [0, 2 * gap].flatMap((z) => frame.map(([x, y]) => raw(x, y, z)));
    const minU = Math.min(...lim.map((p) => p[0]));
    const maxU = Math.max(...lim.map((p) => p[0]));
    const minV = Math.min(...lim.map((p) => p[1]));
    const maxV = Math.max(...lim.map((p) => p[1]));
    const availW = width - gutter - 16;
    const scale = Math.min(availW / (maxU - minU), (height - 40) / (maxV - minV));
    const proj = (x: number, y: number, z: number): [number, number] => {
      const [u, v] = raw(x, y, z);
      return [gutter + availW / 2 + (u - (minU + maxU) / 2) * scale, height / 2 + (v - (minV + maxV) / 2) * scale];
    };
    const projPlane = (pts: [number, number][], z: number) => pts.map(([x, y]) => proj(x, y, z));
    const poly = (pts: [number, number][], fill: string, stroke?: string) => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
    };

    for (const [x, y] of frame) {
      const a = proj(x, y, 0);
      const b = proj(x, y, 2 * gap);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      ctx.strokeStyle = theme.guide; ctx.stroke();
    }

    const [extL, , extB] = scene.extent;
    const infMax = Math.max(1, ...scene.influence.flat().map(Math.abs));
    const conMax = Math.max(1e-9, ...scene.contact.flat());

    const drawGrid = (mat: number[][], z: number, colorOf: (v: number) => string) => {
      poly(projPlane(frame, z), theme.base, theme.rim);
      mat.forEach((row, i) => {
        row.forEach((val, j) => {
          const x0 = extL + j;
          const y0 = extB + i;
          poly(projPlane(corners([x0, x0 + 1, y0, y0 + 1]), z), colorOf(val));
        });
      });
    };
    drawGrid(scene.contact, 0, (v) => colors.contact[Math.max(0, Math.min(255, Math.round((255 * v) / conMax)))]);
    drawGrid(scene.influence, gap, (v) => colors.influence[Math.max(0, Math.min(255, Math.round(255 * (0.5 + v / (2 * infMax)))))]);
    poly(projPlane(frame, 2 * gap), theme.top, theme.topRim);

    for (const side of ['friendly', 'enemy'] as const) {
      ctx.beginPath();
      for (const u of scene.units.filter((it) => it.side === side)) {
        const circle: [number, number][] = Array.from({ length: 64 }, (_, i) => [
          u.x + u.envelope_radius * Math.cos((i * Math.PI) / 32),
          u.y + u.envelope_radius * Math.sin((i * Math.PI) / 32),
        ]);
        const pts = projPlane(circle, 2 * gap);
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
      }
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = colors.units[side];
      ctx.fill('nonzero');
      ctx.globalAlpha = 1;
    }

    const sel = scene.units.find((u) => u.label === unitSelect.value);
    if (sel) {
      const pts = [0, gap, 2 * gap].map((z) => proj(sel.x, sel.y, z));
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.strokeStyle = theme.sel; ctx.stroke();
      for (const p of pts.slice(0, 2)) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, Math.PI * 2);
        ctx.strokeStyle = theme.sel; ctx.stroke();
      }
    }

    ctx.font = '600 11px system-ui, sans-serif';
    for (const u of scene.units) {
      const [px, py] = proj(u.x, u.y, 2 * gap);
      ctx.beginPath(); ctx.arc(px, py, 4.8, 0, Math.PI * 2);
      ctx.fillStyle = colors.units[u.side]; ctx.fill();
      ctx.strokeStyle = theme.markerRim; ctx.stroke();
      ctx.fillStyle = theme.text;
      ctx.fillText(u.label, px + 7, py - 4);
    }

    ctx.font = labelFont;
    ctx.fillStyle = theme.label;
    for (const [lbl, z] of [['潜在火力密度', 0], ['势力图', gap], ['兵位射程', 2 * gap]] as const) {
      const [, py] = proj(mx, my, z);
      const edge = Math.min(...projPlane(frame, z).map((p) => p[0]));
      ctx.fillText(lbl, Math.max(6, edge - 8 - ctx.measureText(lbl).width), py + 3);
    }
  };

  const paintBoth = () => {
    if (!scene || content.hidden) return;
    paintOne(canvasInter, false);
    paintOne(canvasPaper, true);
    const sel = scene.units.find((u) => u.label === unitSelect.value);
    unitMeta.textContent = sel
      ? `${sel.label} · 世界坐标 (${sel.world_x.toFixed(2)}, ${sel.world_y.toFixed(2)}) · 射程包络半径 ${sel.envelope_radius.toFixed(2)}`
      : '三层共用同一组平面坐标，层高仅用于错开展示。点击或拖动任意画布可 3D 旋转。';
  };

  for (const c of [canvasInter, canvasPaper]) {
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      window.getSelection()?.removeAllRanges();
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, az: state.azimuth, elv: state.elevation };
      c.setPointerCapture(ev.pointerId);
      c.dataset.dragging = '';
    });
    c.addEventListener('pointermove', (ev) => {
      if (!drag || drag.id !== ev.pointerId) return;
      const nextAz = ((((drag.az + 0.65 * (ev.clientX - drag.x)) + 180) % 360) + 360) % 360 - 180;
      const nextEl = Math.max(16, Math.min(52, drag.elv + 0.32 * (ev.clientY - drag.y)));
      state.azimuth = Math.round(nextAz * 10) / 10;
      state.elevation = Math.round(nextEl * 10) / 10;
      inputs.azimuth.range.value = inputs.azimuth.num.value = String(state.azimuth);
      inputs.elevation.range.value = inputs.elevation.num.value = String(state.elevation);
      paintBoth();
    });
    c.addEventListener('lostpointercapture', () => { drag = null; delete c.dataset.dragging; });
    new ResizeObserver(paintBoth).observe(c);
  }

  unitSelect.addEventListener('change', paintBoth);
  for (const k of ['units', 'influence', 'contact'] as const) {
    palSelects[k].addEventListener('change', () => {
      updateSwatches();
      paintBoth();
    });
  }
  resetBtn.addEventListener('click', () => {
    for (const k of Object.keys(defaults) as (keyof typeof defaults)[]) {
      state[k] = defaults[k];
      inputs[k].range.value = inputs[k].num.value = String(defaults[k]);
    }
    paintBoth();
  });

  const paperQuery = () => new URLSearchParams({
    azimuth: String(state.azimuth),
    elevation: String(state.elevation),
    spacing: String(state.spacing),
    unit: unitSelect.value,
    units_palette: palSelects.units.value,
    influence_palette: palSelects.influence.value,
    contact_palette: palSelects.contact.value,
  }).toString();

  void fetch(spec.dataUrl)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<LayerScene>; })
    .then((data) => {
      scene = data;
      unitSelect.replaceChildren(new Option('全部兵位', ''), ...data.units.map((u) => new Option(u.label, u.label)));
      formulaText.textContent = `图取自 ${data.episode} 的开局帧（12,000 局开局矩阵逐格一致）。势力值先除以 ${data.influence_scale} 归一化；每格潜在火力密度 = 半径 5 格内正势力总和 × 该格负势力绝对值。`;
      updateSwatches();
      content.hidden = false;
      status.hidden = true;
      actionsHost.replaceChildren(buildActionToolbar({
        linkUrl: () => linkUrl({ azimuth: String(state.azimuth), elevation: String(state.elevation), spacing: String(state.spacing) }),
        downloads: [
          canvasPngChoice(canvasInter, 'mm4-three-layers-interactive', '交互版 PNG'),
          canvasPngChoice(canvasPaper, 'mm4-three-layers-paper-preview', '论文版快速 PNG'),
          ...(spec.paperPdfBaseUrl ? [{ label: '论文版矢量 PDF（按当前视角）', href: () => `${spec.paperPdfBaseUrl}&${paperQuery()}` }] : []),
          ...(spec.paperPngBaseUrl ? [{ label: '论文版 300 DPI PNG（按当前视角）', href: () => `${spec.paperPngBaseUrl}&${paperQuery()}` }] : []),
          { label: '图层数据 JSON', href: spec.dataUrl + '&download=1' },
          ...(spec.cellsCsvUrl ? [{ label: '逐格数据 CSV', href: spec.cellsCsvUrl }] : []),
        ],
      }));
      paintBoth();
    })
    .catch((err) => {
      status.textContent = `三层图数据暂不可用（${err instanceof Error ? err.message : '加载失败'}）。`;
    });

  registerRedraw(paintBoth);
  return section;
}

/* ==================== 2. Interactive Combat Case Replay (v04-01) ==================== */

interface CombatCase {
  id: string;
  seed: string;
  episode: number;
  tracks: Record<'im' | 'raw', {
    outcome: string;
    frames: {
      step: number;
      friendly_hp: number;
      enemy_hp: number;
      influence_scale: number;
      armies: { red_army: [number, number, number][]; blue_army: [number, number, number][] };
      window: number[][];
      actual?: { code: number; grouping: string; macro: string };
      next_hp_margin_delta?: number;
      encodings: Record<'im' | 'raw', {
        code: number;
        distance: number;
        representative: [string, number];
        latent: number[];
        actions: string[];
        q_values: number[] | null;
      }>;
    }[];
  }>;
}

export function renderCombatCases(
  spec: HubCasesSpec,
  registerRedraw: (fn: () => void) => void,
  linkUrl: () => string,
): HTMLElement {
  const section = el('section', 'hub-section');
  section.id = 'release-cases';
  const head = el('div', 'hub-section-head');
  const titleBox = el('div');
  titleBox.append(
    el('h3', '', '实战案例逐帧回放（从原始兵位、势力矩阵到 32 维嵌入与 Q 值决策）'),
    el('p', 'hub-section-sub', '在同一实战对局中逐步核对图像 CNN 与 Unit-set 的编码结果、最近代表与上层分组 Q 值'),
  );
  const actionsHost = el('div', 'hub-toolbar');
  head.append(titleBox, actionsHost);
  const status = el('p', 'hub-footnote', '正在读取实战案例记录…');
  const body = el('div');
  body.hidden = true;
  section.append(head, status, body);

  const controls = el('div', 'hub-layers-controls');
  const caseSel = el('select', 'hub-select');
  const trackSel = el('select', 'hub-select');
  trackSel.append(new Option('图像 CNN 轨迹', 'im'), new Option('Raw / Unit-set 轨迹', 'raw'));
  const frameInput = el('input');
  frameInput.type = 'range';
  frameInput.min = '0';
  frameInput.value = '0';
  const frameLabel = el('span', '', '0 / 0');

  const f1 = el('label', 'hub-field', '配对回合'); f1.append(caseSel);
  const f2 = el('label', 'hub-field', '实战轨迹'); f2.append(trackSel);
  const f3 = el('label', 'hub-field'); f3.append(el('span', '', '决策帧 '), frameLabel, frameInput);
  controls.append(f1, f2, f3);

  const outcomeLine = el('p', 'hub-footnote');
  const grid = el('div', 'hub-case-grid');
  const armCanvas = el('canvas', 'hub-canvas'); armCanvas.width = 380; armCanvas.height = 220; armCanvas.style.height = '220px';
  const matCanvas = el('canvas', 'hub-canvas'); matCanvas.width = 380; matCanvas.height = 220; matCanvas.style.height = '220px';
  const c1 = el('div', 'hub-case-card'); c1.append(el('h4', '', '原始单位状态（数字为血量）'), armCanvas);
  const c2 = el('div', 'hub-case-card'); const matMeta = el('p', 'hub-footnote'); c2.append(el('h4', '', '图像分支的势力矩阵'), matCanvas, matMeta);
  grid.append(c1, c2);

  const actualLine = el('p', 'hub-headline');
  const encGrid = el('div', 'hub-case-grid');
  const qWrap = el('div', 'hub-table-wrap');
  const qTable = el('table', 'hub-table');
  qTable.innerHTML = '<thead><tr><th>分组动作</th><th>图像 CNN Q 值</th><th>Raw / Unit-set Q 值</th></tr></thead><tbody></tbody>';
  qWrap.append(qTable);

  body.append(controls, outcomeLine, grid, actualLine, encGrid, qWrap);

  let cases: CombatCase[] = [];
  const outcomes: Record<string, string> = { Win: '胜', Loss: '负', Dogfall: '平' };

  const redraw = () => {
    const ex = cases.find((c) => c.id === caseSel.value);
    if (!ex) return;
    const track = ex.tracks[trackSel.value as 'im' | 'raw'];
    frameInput.max = String(track.frames.length - 1);
    const idx = Math.max(0, Math.min(track.frames.length - 1, Number(frameInput.value) || 0));
    frameInput.value = String(idx);
    const frame = track.frames[idx];
    frameLabel.textContent = `${frame.step} / ${track.frames.length - 1}`;
    outcomeLine.textContent = `本条轨迹结局：${outcomes[track.outcome] ?? track.outcome} · 当前我方 ${frame.friendly_hp} HP / 敌方 ${frame.enemy_hp} HP`;
    actualLine.textContent = frame.actual
      ? `实际选码 ${frame.actual.code} · 分组 ${frame.actual.grouping} · 宏动作 ${frame.actual.macro} · 下一步 HP 差变化 ${(frame.next_hp_margin_delta ?? 0) >= 0 ? '+' : ''}${frame.next_hp_margin_delta ?? 0}`
      : '终局帧：记录本局结束时的单位状态。';

    const pal = canvasPalette();
    // Armies
    const aCtx = armCanvas.getContext('2d')!;
    aCtx.fillStyle = pal.bg;
    aCtx.fillRect(0, 0, armCanvas.width, armCanvas.height);
    const allUnits = ex.tracks.im.frames.concat(ex.tracks.raw.frames).flatMap((f) => f.armies.red_army.concat(f.armies.blue_army));
    const xs = allUnits.map((p) => p[0]);
    const ys = allUnits.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const scale = Math.min((armCanvas.width - 48) / Math.max(0.08, maxX - minX), (armCanvas.height - 48) / Math.max(0.08, maxY - minY));
    const toX = (x: number) => armCanvas.width / 2 + (x - (minX + maxX) / 2) * scale;
    const toY = (y: number) => armCanvas.height / 2 - (y - (minY + maxY) / 2) * scale;
    aCtx.font = '600 11px system-ui, sans-serif';
    aCtx.textAlign = 'center';
    aCtx.textBaseline = 'middle';
    for (const [side, col] of [['red_army', pal.series.cyan], ['blue_army', pal.series.amber]] as const) {
      for (const [x, y, hp] of frame.armies[side]) {
        aCtx.beginPath(); aCtx.arc(toX(x), toY(y), 11, 0, Math.PI * 2);
        aCtx.fillStyle = col; aCtx.fill();
        aCtx.fillStyle = currentTheme() === 'light' ? '#ffffff' : '#091117';
        aCtx.fillText(String(Math.round(45 * hp)), toX(x), toY(y));
      }
    }

    // Matrix
    const mCtx = matCanvas.getContext('2d')!;
    mCtx.fillStyle = pal.bg;
    mCtx.fillRect(0, 0, matCanvas.width, matCanvas.height);
    const rows = frame.window.length;
    const cols = frame.window[0]?.length ?? 1;
    const cell = Math.min((matCanvas.width - 18) / cols, (matCanvas.height - 18) / rows);
    const ox = (matCanvas.width - cols * cell) / 2;
    const oy = (matCanvas.height - rows * cell) / 2;
    frame.window.forEach((row, i) => row.forEach((val, j) => {
      const alpha = Math.min(1, Math.abs(val) / frame.influence_scale);
      if (!alpha) return;
      mCtx.fillStyle = val > 0 ? `rgba(80,175,245,${alpha})` : `rgba(240,145,78,${alpha})`;
      mCtx.fillRect(ox + j * cell, oy + i * cell, cell + 0.2, cell + 0.2);
    }));
    matMeta.textContent = `${rows} × ${cols} 数值裁剪窗口，归一化后居中补零至 128 × 128。`;

    // Encodings & Q table
    encGrid.replaceChildren(...(['im', 'raw'] as const).map((k) => {
      const d = frame.encodings[k];
      const card = el('div', 'hub-case-card');
      card.append(
        el('h4', '', `${k === 'im' ? '图像 CNN' : 'Raw / Unit-set'} · 码字 ${d.code}`),
        el('p', 'hub-footnote', `最近代表距离 ${d.distance.toFixed(3)} · ${d.representative[0]} / 帧 ${d.representative[1]}`),
      );
      const det = el('details', 'hub-details');
      det.append(el('summary', '', '32 维嵌入向量'), el('pre', '', d.latent.map((v) => v.toFixed(3)).join(', ')));
      card.append(det);
      return card;
    }));

    const tbody = qTable.tBodies[0];
    tbody.replaceChildren(...frame.encodings.im.actions.map((act, i) => {
      const tr = el('tr');
      tr.append(el('td', '', act));
      for (const k of ['im', 'raw'] as const) {
        const q = frame.encodings[k].q_values;
        const best = q && q[i] === Math.max(...q);
        tr.append(el('td', best ? 'best-q' : '', q ? q[i].toFixed(3) : '未见键'));
      }
      return tr;
    }));
  };

  caseSel.addEventListener('change', () => { frameInput.value = '0'; redraw(); });
  trackSel.addEventListener('change', redraw);
  frameInput.addEventListener('input', redraw);

  void fetch(spec.dataUrl)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ cases: CombatCase[] }>; })
    .then((data) => {
      cases = data.cases ?? [];
      if (!cases.length) throw new Error('暂无案例数据');
      caseSel.replaceChildren(...cases.map((c) => new Option(`${c.seed} · 第 ${c.episode} 局 · 图像 ${outcomes[c.tracks.im.outcome] ?? c.tracks.im.outcome} / Raw ${outcomes[c.tracks.raw.outcome] ?? c.tracks.raw.outcome}`, c.id)));
      status.hidden = true;
      body.hidden = false;
      actionsHost.replaceChildren(buildActionToolbar({
        linkUrl,
        downloads: [
          { label: '实战案例 JSON', href: spec.dataUrl + '&download=1' },
          ...dataChoices('combat-case-q-values', () => {
            const rows = [...qTable.tBodies[0].rows].map((r) => [...r.cells].map((c) => c.textContent ?? ''));
            return { columns: ['分组动作', '图像 CNN Q 值', 'Raw / Unit-set Q 值'], rows };
          }),
        ],
      }));
      redraw();
    })
    .catch((err) => {
      status.textContent = `实战案例暂不可用（${err instanceof Error ? err.message : '加载失败'}）。`;
    });

  registerRedraw(redraw);
  return section;
}

/* ==================== 3. Research Plan Tree ==================== */

const STATUS_LABELS: Record<HubPlanNode['status'], string> = {
  evidence: '已有依据',
  question: '核心问题',
  current: '当前推进',
  planned: '后续计划',
  complete: '已验收',
  running: '进行中',
};

export function renderResearchTree(
  root: HubPlanNode,
  onNavigate: (batchId: string, recordId: string) => void,
): HTMLElement {
  const ul = el('ul', 'hub-tree');

  const buildNode = (node: HubPlanNode): HTMLLIElement => {
    const li = el('li');
    const card = el('article', 'hub-tree-node');
    card.dataset.status = node.status;
    const head = el('div', 'hub-tree-head');
    head.append(el('strong', '', node.title), el('span', 'hub-tree-badge', STATUS_LABELS[node.status] ?? node.status));
    card.append(head);
    if (node.text) card.append(el('p', 'hub-footnote', node.text));
    if (node.linkBatch && node.linkRecord) {
      const btn = el('button', 'hub-btn ghost', `${node.linkLabel ?? '跳转到对应实验记录'} →`);
      btn.type = 'button';
      btn.style.justifySelf = 'start';
      btn.addEventListener('click', () => onNavigate(node.linkBatch!, node.linkRecord!));
      card.append(btn);
    }
    li.append(card);
    if (node.children?.length) {
      const sub = el('ul');
      for (const child of node.children) sub.append(buildNode(child));
      li.append(sub);
    }
    return li;
  };

  ul.append(buildNode(root));
  return ul;
}
