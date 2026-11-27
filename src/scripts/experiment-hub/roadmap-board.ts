import type {
  HubRoadmapBoardSpec,
  HubRoadmapNode,
  HubRoadmapReportTab,
  HubRoadmapStatus,
  HubRoadmapTrack,
} from '../../data/experiment-hub-types';
import { buildActionToolbar, el } from './exports';
import { currentTheme } from './theme';

const SVG_NS = 'http://www.w3.org/2000/svg';

const STATUS_META: Record<HubRoadmapStatus, { label: string; short: string }> = {
  complete: { label: '已完成 · 可成文', short: '已完成' },
  running: { label: '运行中 · 实时同步', short: '运行中' },
  partial: { label: '部分就绪 · 汇合中', short: '进行中' },
  reserved: { label: '预留 · 待排期推进', short: '预留' },
  deferred: { label: '暂缓 · 留作后续', short: '暂缓' },
};

function trackColors(theme: 'dark' | 'light'): Record<HubRoadmapTrack['colorKey'], { stroke: string; fill: string; badgeBg: string; badgeInk: string }> {
  if (theme === 'light') {
    return {
      emerald: { stroke: '#157d56', fill: '#eef9f4', badgeBg: 'rgba(21,125,86,0.12)', badgeInk: '#0f6042' },
      cyan: { stroke: '#0f6b8a', fill: '#edf6fa', badgeBg: 'rgba(15,107,138,0.12)', badgeInk: '#0b5169' },
      violet: { stroke: '#6d39c4', fill: '#f4f0fc', badgeBg: 'rgba(109,57,196,0.11)', badgeInk: '#54299c' },
      amber: { stroke: '#b85d15', fill: '#fdf4ec', badgeBg: 'rgba(184,93,21,0.12)', badgeInk: '#8f460d' },
      gold: { stroke: '#8f6920', fill: '#faf6eb', badgeBg: 'rgba(143,105,32,0.13)', badgeInk: '#6b4d12' },
      slate: { stroke: '#5d7083', fill: '#f2f5f8', badgeBg: 'rgba(93,112,131,0.12)', badgeInk: '#435566' },
    };
  }
  return {
    emerald: { stroke: '#6bd7a0', fill: '#10261f', badgeBg: 'rgba(107,215,160,0.16)', badgeInk: '#8ce6b8' },
    cyan: { stroke: '#69cfe2', fill: '#10232d', badgeBg: 'rgba(105,207,226,0.16)', badgeInk: '#8dddf0' },
    violet: { stroke: '#b996f6', fill: '#1d1830', badgeBg: 'rgba(185,150,246,0.16)', badgeInk: '#d2b8fc' },
    amber: { stroke: '#edb27e', fill: '#281e15', badgeBg: 'rgba(237,178,126,0.16)', badgeInk: '#f7c89c' },
    gold: { stroke: '#d8bc82', fill: '#262015', badgeBg: 'rgba(216,188,130,0.17)', badgeInk: '#ebd4a2' },
    slate: { stroke: '#8ea1b0', fill: '#172129', badgeBg: 'rgba(142,161,176,0.15)', badgeInk: '#b0c2d0' },
  };
}

function statusStrokeColor(status: HubRoadmapStatus, theme: 'dark' | 'light', fallback: string): string {
  if (status === 'running') return theme === 'light' ? '#0284c7' : '#38bdf8';
  if (status === 'complete') return theme === 'light' ? '#157d56' : '#6bd7a0';
  if (status === 'partial') return theme === 'light' ? '#b85d15' : '#edb27e';
  if (status === 'deferred') return theme === 'light' ? '#7b8c9c' : '#6e8190';
  return fallback;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function wrapSvgLines(text: string, maxUnits: number): string[] {
  const lines: string[] = [];
  let cur = '';
  let units = 0;
  for (const ch of text) {
    const w = /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 1.85 : 1;
    if (units + w > maxUnits && cur.length > 0) {
      lines.push(cur.trim());
      cur = ch;
      units = w;
      if (lines.length === 2) break;
    } else {
      cur += ch;
      units += w;
    }
  }
  if (cur.trim() && lines.length < 2) lines.push(cur.trim());
  if (lines.length === 2 && text.length > lines.join('').length + 1) {
    lines[1] = lines[1].slice(0, Math.max(1, lines[1].length - 1)) + '…';
  }
  return lines;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderRoadmapBoard(
  spec: HubRoadmapBoardSpec,
  registerRedraw: (fn: () => void) => void,
  onNavigateSameHub: (batchId: string, recordId: string) => void,
  linkUrl: () => string,
): HTMLElement {
  const outer = el('div', 'hub-roadmap-root');

  /* ==================== 1. Interactive Multi-Track Branch Graph Section ==================== */
  const graphSec = el('section', 'hub-section hub-roadmap-graph-sec');
  graphSec.id = 'release-roadmap-graph';

  const head = el('div', 'hub-section-head');
  const titleWrap = el('div');
  const titleLine = el('div', 'hub-roadmap-title-row');
  titleLine.append(
    el('h3', '', spec.title),
    el('span', 'hub-roadmap-route-badge', spec.routeBadge),
  );
  titleWrap.append(titleLine, el('p', 'hub-section-sub', spec.subtitle));

  let isFullscreen = false;
  let zoomMode: 'fit' | 'manual' = 'fit';
  let zoomScale = 1;
  let svgNaturalW = 2220;
  let svgNaturalH = 810;
  let activeFilter = 'all';
  const defaultSelected =
    spec.nodes.find((n) => n.status === 'running')?.id
    ?? spec.nodes.find((n) => n.id === 'X2')?.id
    ?? spec.nodes[0]?.id
    ?? '';
  let selectedId = defaultSelected;
  let currentSvgEl: SVGSVGElement | null = null;

  const MIN_ZOOM = 0.4;
  const MAX_ZOOM = 2.4;
  const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * 100) / 100));

  const fsBtn = el('button', 'hub-btn primary', '⤢ 全屏分支图');
  fsBtn.type = 'button';

  const zoomGroup = el('div', 'hub-roadmap-zoom-group');
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.setAttribute('aria-label', '分支图缩放控制');
  const zoomOutBtn = el('button', 'hub-roadmap-zoom-btn', '−');
  zoomOutBtn.type = 'button';
  zoomOutBtn.title = '缩小 (Zoom Out)';
  const zoomReadout = el('span', 'hub-roadmap-zoom-readout', '100%');
  zoomReadout.title = '当前缩放比例';
  const zoomInBtn = el('button', 'hub-roadmap-zoom-btn', '＋');
  zoomInBtn.type = 'button';
  zoomInBtn.title = '放大 (Zoom In)';
  const zoomFitBtn = el('button', 'hub-roadmap-zoom-btn is-text', '适应');
  zoomFitBtn.type = 'button';
  zoomFitBtn.title = '自适应铺满当前宽度';
  const zoomOneBtn = el('button', 'hub-roadmap-zoom-btn is-text', '100%');
  zoomOneBtn.type = 'button';
  zoomOneBtn.title = '重置为 100% 原始清晰字号';
  zoomGroup.append(zoomOutBtn, zoomReadout, zoomInBtn, zoomFitBtn, zoomOneBtn);

  const computeFitScale = (): number => {
    const measured = svgWrap.clientWidth;
    const avail = Math.max(360, (measured > 60 ? measured : 1080) - 18);
    return clampZoom(avail / svgNaturalW);
  };

  const applyZoom = (anchorClient?: { x: number; y: number }) => {
    if (!currentSvgEl) return;
    const prevScale = Number(currentSvgEl.dataset.appliedScale || zoomScale);
    const targetScale = zoomMode === 'fit' ? computeFitScale() : clampZoom(zoomScale);
    zoomScale = targetScale;

    let relX = 0;
    let relY = 0;
    let offsetX = 0;
    let offsetY = 0;
    if (anchorClient) {
      const rect = svgWrap.getBoundingClientRect();
      offsetX = anchorClient.x - rect.left;
      offsetY = anchorClient.y - rect.top;
      relX = (svgWrap.scrollLeft + offsetX) / Math.max(0.01, prevScale);
      relY = (svgWrap.scrollTop + offsetY) / Math.max(0.01, prevScale);
    }

    const wPx = Math.round(svgNaturalW * targetScale);
    const hPx = Math.round(svgNaturalH * targetScale);
    currentSvgEl.style.width = `${wPx}px`;
    currentSvgEl.style.height = `${hPx}px`;
    currentSvgEl.style.minWidth = `${wPx}px`;
    currentSvgEl.dataset.appliedScale = String(targetScale);

    if (anchorClient) {
      svgWrap.scrollLeft = Math.max(0, Math.round(relX * targetScale - offsetX));
      svgWrap.scrollTop = Math.max(0, Math.round(relY * targetScale - offsetY));
    }

    zoomReadout.textContent = `${Math.round(targetScale * 100)}%`;
    zoomFitBtn.setAttribute('aria-pressed', String(zoomMode === 'fit'));
    zoomOneBtn.setAttribute('aria-pressed', String(zoomMode === 'manual' && Math.abs(targetScale - 1) < 0.015));
    zoomOutBtn.disabled = targetScale <= MIN_ZOOM + 0.005;
    zoomInBtn.disabled = targetScale >= MAX_ZOOM - 0.005;
    svgWrap.dataset.zoomed = String(wPx > svgWrap.clientWidth + 4 || hPx > svgWrap.clientHeight + 4);
  };

  const stepZoom = (delta: number, anchor?: { x: number; y: number }) => {
    const base = zoomMode === 'fit' ? computeFitScale() : zoomScale;
    zoomMode = 'manual';
    zoomScale = clampZoom(base + delta);
    applyZoom(anchor);
  };

  zoomOutBtn.addEventListener('click', () => stepZoom(-0.2));
  zoomInBtn.addEventListener('click', () => stepZoom(0.2));
  zoomFitBtn.addEventListener('click', () => {
    zoomMode = 'fit';
    applyZoom();
  });
  zoomOneBtn.addEventListener('click', () => {
    zoomMode = 'manual';
    zoomScale = 1;
    applyZoom();
  });

  const setFullscreen = (next: boolean) => {
    isFullscreen = next;
    graphSec.classList.toggle('roadmap-fullscreen', isFullscreen);
    fsBtn.textContent = isFullscreen ? '⤡ 退出全屏' : '⤢ 全屏分支图';
    if (window.parent !== window) {
      try { window.parent.postMessage({ type: 'wnc-module-fullscreen', active: isFullscreen }, location.origin); } catch {}
    }
    requestAnimationFrame(() => applyZoom());
  };
  fsBtn.addEventListener('click', () => setFullscreen(!isFullscreen));

  const onEsc = (ev: KeyboardEvent) => {
    if (!graphSec.isConnected) {
      document.removeEventListener('keydown', onEsc, true);
      return;
    }
    if (ev.key === 'Escape' && isFullscreen) {
      ev.preventDefault();
      ev.stopPropagation();
      setFullscreen(false);
    }
  };
  document.addEventListener('keydown', onEsc, true);

  const exportSvg = () => {
    if (!currentSvgEl) return;
    const clone = currentSvgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', SVG_NS);
    clone.removeAttribute('style');
    const bg = currentTheme() === 'light' ? '#fafcfe' : '#0b161f';
    const rect = svgEl('rect', { x: 0, y: 0, width: clone.getAttribute('data-w') || String(svgNaturalW), height: clone.getAttribute('data-h') || String(svgNaturalH), fill: bg });
    clone.insertBefore(rect, clone.firstChild);
    const serializer = new XMLSerializer();
    triggerDownload('sc2ba-route-a-experiment-roadmap.svg', serializer.serializeToString(clone), 'image/svg+xml; charset=utf-8');
  };

  const toolbar = el('div', 'hub-toolbar');
  toolbar.append(
    zoomGroup,
    fsBtn,
    buildActionToolbar({
      linkUrl,
      downloads: [
        { label: '分支推进图 SVG', run: exportSvg },
        { label: '全量节点与进度 JSON', run: () => triggerDownload('route-a-roadmap.json', JSON.stringify(spec, null, 2), 'application/json; charset=utf-8') },
      ],
    }),
  );
  head.append(titleWrap, toolbar);

  // Live banner + filter controls
  const controlBar = el('div', 'hub-roadmap-controls');
  const liveBanner = el('div', 'hub-roadmap-live-pill');
  liveBanner.append(el('span', 'hub-roadmap-pulse-dot'), el('span', '', spec.liveSummary));

  const filterBar = el('div', 'hub-roadmap-filters');
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '分支与状态筛选');
  const filterDefs: { id: string; label: string }[] = [
    { id: 'all', label: '全部节点' },
    { id: 'complete', label: '已完成可成文' },
    { id: 'running', label: '运行中' },
    { id: 'reserved', label: '预留待推进' },
    { id: 'track-x', label: '轨道 X (SC2BA 13图)' },
    { id: 'track-y', label: '轨道 Y (原6图补强)' },
    { id: 'track-z', label: '轨道 Z (VDN闭环)' },
    { id: 'route-a', label: '路线 A 汇合' },
  ];
  const filterButtons = new Map<string, HTMLButtonElement>();
  for (const f of filterDefs) {
    const b = el('button', 'hub-roadmap-filter-btn', f.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(f.id === activeFilter));
    b.addEventListener('click', () => {
      activeFilter = f.id;
      for (const [k, btn] of filterButtons) btn.setAttribute('aria-pressed', String(k === activeFilter));
      paintSvg();
    });
    filterButtons.set(f.id, b);
    filterBar.append(b);
  }
  controlBar.append(liveBanner, filterBar);

  // Legend row
  const legendBar = el('div', 'hub-roadmap-legend');
  for (const item of [
    { cls: 'complete', text: '实线绿标：已完成可成文' },
    { cls: 'running', text: '脉冲蓝框：Codex 实时执行中（20s 自动同步）' },
    { cls: 'partial', text: '琥珀半成：阶段就绪待汇合' },
    { cls: 'reserved', text: '虚线框：已预留待启动' },
    { cls: 'deferred', text: '灰虚线：明确暂缓池' },
  ]) {
    const sp = el('span', 'hub-roadmap-legend-item');
    sp.append(el('i', `dot-${item.cls}`), el('span', '', item.text));
    legendBar.append(sp);
  }
  legendBar.append(el('span', 'hub-roadmap-zoom-hint', '提示：点击 ＋/－ 或 100% 缩放，支持 Ctrl+滚轮缩放与画布拖拽平移'));

  const svgWrap = el('div', 'hub-roadmap-svg-wrap');
  const inspector = el('div', 'hub-roadmap-inspector');

  // Ctrl + Wheel zoom centered on pointer
  svgWrap.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    const step = ev.deltaY < 0 ? 0.15 : -0.15;
    stepZoom(step, { x: ev.clientX, y: ev.clientY });
  }, { passive: false });

  // Drag-to-pan inside zoomed canvas (preserves click selection on nodes)
  let panState: { id: number; startX: number; startY: number; scrollLeft: number; scrollTop: number; moved: boolean } | null = null;
  let suppressClickUntil = 0;
  svgWrap.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    if (svgWrap.scrollWidth <= svgWrap.clientWidth + 2 && svgWrap.scrollHeight <= svgWrap.clientHeight + 2) return;
    panState = {
      id: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      scrollLeft: svgWrap.scrollLeft,
      scrollTop: svgWrap.scrollTop,
      moved: false,
    };
  });
  svgWrap.addEventListener('pointermove', (ev) => {
    if (!panState || panState.id !== ev.pointerId) return;
    const dx = ev.clientX - panState.startX;
    const dy = ev.clientY - panState.startY;
    if (!panState.moved && Math.hypot(dx, dy) > 5) {
      panState.moved = true;
      svgWrap.dataset.panning = 'true';
      try { svgWrap.setPointerCapture(ev.pointerId); } catch {}
    }
    if (panState.moved) {
      svgWrap.scrollLeft = panState.scrollLeft - dx;
      svgWrap.scrollTop = panState.scrollTop - dy;
    }
  });
  const endPan = () => {
    if (panState?.moved) suppressClickUntil = Date.now() + 180;
    panState = null;
    delete svgWrap.dataset.panning;
  };
  svgWrap.addEventListener('pointerup', endPan);
  svgWrap.addEventListener('pointercancel', endPan);
  svgWrap.addEventListener('lostpointercapture', endPan);

  new ResizeObserver(() => {
    if (zoomMode === 'fit' && currentSvgEl) applyZoom();
  }).observe(svgWrap);

  const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));
  const trackMap = new Map(spec.tracks.map((t) => [t.id, t]));

  const matchesFilter = (n: HubRoadmapNode): boolean => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'complete') return n.status === 'complete';
    if (activeFilter === 'running') return n.status === 'running' || n.status === 'partial';
    if (activeFilter === 'reserved') return n.status === 'reserved';
    if (activeFilter === 'track-x') return n.trackId === 'track-x' || n.id === 'M4' || n.id === 'R1';
    if (activeFilter === 'track-y') return n.trackId === 'track-y' || n.id === 'M3' || n.id === 'R1';
    if (activeFilter === 'track-z') return n.trackId === 'track-z' || n.id === 'M4' || n.id === 'R1';
    if (activeFilter === 'route-a') return n.trackId === 'route-a' || n.status === 'complete';
    return true;
  };

  // Connected lineage set for selected node (ancestors + descendants)
  const computeLineage = (rootId: string): Set<string> => {
    const out = new Set<string>([rootId]);
    const walkUp = (id: string) => {
      const node = nodeMap.get(id);
      if (!node) return;
      for (const p of node.parents) {
        if (!out.has(p)) {
          out.add(p);
          walkUp(p);
        }
      }
    };
    const walkDown = (id: string) => {
      for (const cand of spec.nodes) {
        if (cand.parents.includes(id) && !out.has(cand.id)) {
          out.add(cand.id);
          walkDown(cand.id);
        }
      }
    };
    walkUp(rootId);
    walkDown(rootId);
    return out;
  };

  const renderInspector = () => {
    const node = nodeMap.get(selectedId) ?? spec.nodes[0];
    if (!node) return;
    const track = trackMap.get(node.trackId);
    const meta = STATUS_META[node.status];

    inspector.replaceChildren();
    const top = el('div', 'hub-roadmap-ins-head');
    const left = el('div');
    const codeRow = el('div', 'hub-roadmap-ins-codes');
    const codeChip = el('span', 'hub-batch-code', node.code);
    const statusChip = el('span', `hub-roadmap-status-pill is-${node.status}`, meta.label);
    const trackChip = el('span', 'hub-roadmap-meta-chip', track?.label ?? node.trackId);
    const secChip = el('span', 'hub-roadmap-meta-chip', `论文落点：${node.paperSection}`);
    codeRow.append(codeChip, statusChip, trackChip, secChip);
    if (node.priority) codeRow.append(el('span', 'hub-roadmap-meta-chip', `优先级：${node.priority}`));
    left.append(codeRow, el('h4', 'hub-roadmap-ins-title', node.title));

    const actions = el('div', 'hub-toolbar');
    if (node.linkSameHub) {
      const btn = el('button', 'hub-btn primary', `${node.linkSameHub.label} →`);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (isFullscreen) setFullscreen(false);
        onNavigateSameHub(node.linkSameHub!.batchId, node.linkSameHub!.recordId);
      });
      actions.append(btn);
    }
    if (node.linkExternalHub) {
      const a = el('a', 'hub-btn ghost', `${node.linkExternalHub.label} ↗`);
      a.href = node.linkExternalHub.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      actions.append(a);
    }
    top.append(left, actions);

    const summaryP = el('p', 'hub-roadmap-ins-summary', node.summary);

    const metaRow = el('div', 'hub-roadmap-ins-meta');
    metaRow.append(
      el('span', '', `平台：${node.platform}`),
      ...(node.estimate ? [el('span', '', `规模/预估：${node.estimate}`)] : []),
      ...(node.progressText ? [el('span', 'hub-roadmap-ins-prog-text', `当前实测进度：${node.progressText}`)] : []),
      ...(node.parents.length
        ? [el('span', '', `前置依赖：${node.parents.map((p) => nodeMap.get(p)?.code ?? p).join(' + ')}`)]
        : [el('span', '', '起点：主干根基实验')]),
    );

    inspector.append(top, summaryP, metaRow);

    if (typeof node.progressPct === 'number') {
      const barWrap = el('div', 'hub-roadmap-progress-wrap');
      const trackBar = el('div', 'hub-roadmap-progress-bar');
      const fill = el('i');
      fill.style.width = `${Math.max(0, Math.min(100, node.progressPct))}%`;
      fill.dataset.status = node.status;
      trackBar.append(fill);
      barWrap.append(trackBar, el('span', 'hub-roadmap-progress-num', `${Math.round(node.progressPct)}%`));
      inspector.append(barWrap);
    }

    const cols = el('div', 'hub-roadmap-ins-cols');
    if (node.findings?.length) {
      const box = el('div', 'hub-roadmap-ins-box');
      box.append(el('h5', '', node.status === 'complete' ? '已验证核心结论（可成文）' : '核心问题与预期结论'));
      const ul = el('ul');
      for (const f of node.findings) ul.append(el('li', '', f));
      box.append(ul);
      cols.append(box);
    }
    if (node.deliverables?.length) {
      const box = el('div', 'hub-roadmap-ins-box');
      box.append(el('h5', '', '核心产出与挂载资产'));
      const ul = el('ul');
      for (const d of node.deliverables) ul.append(el('li', '', d));
      box.append(ul);
      cols.append(box);
    }
    if (cols.childElementCount) inspector.append(cols);
  };

  const paintSvg = () => {
    const theme = currentTheme();
    const palette = trackColors(theme);
    const ink = theme === 'light' ? '#142130' : '#e2ebec';
    const muted = theme === 'light' ? '#516578' : '#8ea3b0';
    const laneBgEven = theme === 'light' ? 'rgba(20,33,48,0.025)' : 'rgba(255,255,255,0.02)';
    const laneLine = theme === 'light' ? '#dde5ee' : '#1e303c';
    const stageLine = theme === 'light' ? '#cfdbe7' : '#263b48';
    const stageText = theme === 'light' ? '#43586c' : '#8fa5b4';

    const leftGutter = 208;
    const topHeader = 48;
    const laneH = 128;
    const colStep = 200;
    const nodeW = 176;
    const nodeH = 94;
    const maxCol = Math.max(...spec.nodes.map((n) => n.col), 8);
    const totalW = leftGutter + (maxCol + 1) * colStep + 26;
    const totalH = topHeader + spec.tracks.length * laneH + 18;
    svgNaturalW = totalW;
    svgNaturalH = totalH;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${totalW} ${totalH}`,
      class: 'hub-roadmap-svg',
      role: 'img',
      'aria-label': 'HRL-IM/CBS 与 SC2BA 路线 A 实验推进分支图',
      'data-w': totalW,
      'data-h': totalH,
    });

    // Defs: arrowheads
    const defs = svgEl('defs');
    for (const [k, c] of Object.entries(palette)) {
      const mk = svgEl('marker', {
        id: `rm-arrow-${k}`,
        viewBox: '0 0 10 10',
        refX: 8.5,
        refY: 5,
        markerWidth: 6.5,
        markerHeight: 6.5,
        orient: 'auto-start-reverse',
      });
      mk.append(svgEl('path', { d: 'M 1 1.5 L 9 5 L 1 8.5 z', fill: c.stroke }));
      defs.append(mk);
    }
    svg.append(defs);

    // Stage phase backdrop bands
    const phases: { label: string; c0: number; c1: number }[] = [
      { label: '阶段 I · 已封板基础干线（可直接成文）', c0: 0, c1: 3 },
      { label: '阶段 II · 多轨道并行推进（实时实验 + 预留补强）', c0: 4, c1: 6 },
      { label: '阶段 III · 路线 A 论文 2.0 汇合定稿与投稿', c0: 7, c1: maxCol },
    ];
    for (let i = 0; i < phases.length; i++) {
      const ph = phases[i];
      const x0 = leftGutter + ph.c0 * colStep - 10;
      const x1 = leftGutter + (ph.c1 + 1) * colStep - 12;
      if (i > 0) {
        svg.append(svgEl('line', {
          x1: x0, y1: 10, x2: x0, y2: totalH - 10,
          stroke: stageLine, 'stroke-width': 1.2, 'stroke-dasharray': '4 4',
        }));
      }
      const headerBg = svgEl('rect', {
        x: x0 + 4, y: 8, width: x1 - x0 - 8, height: 28, rx: 4,
        fill: theme === 'light' ? 'rgba(15,107,138,0.06)' : 'rgba(105,207,226,0.07)',
      });
      svg.append(headerBg);
      const t = svgEl('text', {
        x: x0 + 14, y: 26.5, fill: stageText,
        'font-size': 13, 'font-weight': 600,
        'font-family': 'IBM Plex Mono, Microsoft YaHei, sans-serif',
      });
      t.textContent = ph.label;
      svg.append(t);
    }

    // Swimlane rows & left labels
    for (const tr of spec.tracks) {
      const yTop = topHeader + tr.lane * laneH;
      const colSpec = palette[tr.colorKey];
      if (tr.lane % 2 === 1) {
        svg.append(svgEl('rect', { x: 0, y: yTop, width: totalW, height: laneH, fill: laneBgEven }));
      }
      svg.append(svgEl('line', { x1: 0, y1: yTop + laneH, x2: totalW, y2: yTop + laneH, stroke: laneLine, 'stroke-width': 1 }));
      // Left lane rail indicator
      svg.append(svgEl('rect', { x: 8, y: yTop + 16, width: 4.5, height: laneH - 32, rx: 2, fill: colSpec.stroke }));
      const lbl = svgEl('text', {
        x: 22, y: yTop + 44, fill: ink,
        'font-size': 14.2, 'font-weight': 700,
        'font-family': 'Microsoft YaHei, PingFang SC, sans-serif',
      });
      lbl.textContent = tr.shortLabel;
      svg.append(lbl);
      const subLines = wrapSvgLines(tr.subtitle, 21);
      subLines.forEach((line, li) => {
        const sub = svgEl('text', {
          x: 22, y: yTop + 65 + li * 17, fill: muted,
          'font-size': 11.8,
          'font-family': 'Microsoft YaHei, PingFang SC, sans-serif',
        });
        sub.textContent = line;
        svg.append(sub);
      });
    }

    // Node geometry helper
    const posOf = (n: HubRoadmapNode) => {
      const tr = trackMap.get(n.trackId);
      const lane = tr?.lane ?? 0;
      const x = leftGutter + n.col * colStep;
      const y = topHeader + lane * laneH + (laneH - nodeH) / 2;
      return { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2, lane };
    };

    const lineage = computeLineage(selectedId);

    // Draw edges first (behind nodes)
    const edgeGroup = svgEl('g', { class: 'rm-edges' });
    for (const child of spec.nodes) {
      const cPos = posOf(child);
      const cTrack = trackMap.get(child.trackId);
      const cColor = palette[cTrack?.colorKey ?? 'cyan'];
      const childMatched = matchesFilter(child);

      for (const pid of child.parents) {
        const parent = nodeMap.get(pid);
        if (!parent) continue;
        const pPos = posOf(parent);
        const parentMatched = matchesFilter(parent);
        const onLineage = lineage.has(pid) && lineage.has(child.id);
        const active = activeFilter === 'all' ? true : (childMatched && parentMatched);

        const x1 = pPos.x + nodeW;
        const y1 = pPos.cy;
        const x2 = cPos.x;
        const y2 = cPos.cy;

        let d: string;
        if (pPos.lane === cPos.lane && child.col === parent.col + 1) {
          d = `M ${x1} ${y1} L ${x2 - 2} ${y2}`;
        } else if (pPos.lane === cPos.lane) {
          // Same lane jump over intermediate node
          const arcY = y1 - nodeH / 2 - 11;
          d = `M ${x1} ${y1} C ${x1 + 22} ${y1}, ${x1 + 22} ${arcY}, ${x1 + 44} ${arcY} L ${x2 - 44} ${arcY} C ${x2 - 22} ${arcY}, ${x2 - 22} ${y2}, ${x2 - 2} ${y2}`;
        } else if (child.col - parent.col <= 1) {
          const midX = (x1 + x2) / 2;
          d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2 - 2} ${y2}`;
        } else {
          // Clean multi-column branch/merge rail along lane seam
          const railY = pPos.lane < cPos.lane
            ? topHeader + (pPos.lane + 1) * laneH - 7
            : topHeader + pPos.lane * laneH + 7;
          const bend1 = x1 + 24;
          const bend2 = x2 - 28;
          d = `M ${x1} ${y1} C ${bend1} ${y1}, ${bend1} ${railY}, ${bend1 + 18} ${railY} L ${bend2 - 18} ${railY} C ${bend2} ${railY}, ${bend2} ${y2}, ${x2 - 2} ${y2}`;
        }

        const isDashed = child.status === 'reserved' || child.status === 'deferred';
        const path = svgEl('path', {
          d,
          fill: 'none',
          stroke: cColor.stroke,
          'stroke-width': onLineage ? 2.6 : 1.7,
          'stroke-dasharray': isDashed ? '5 4' : 'none',
          opacity: active ? (onLineage ? 0.96 : 0.52) : 0.14,
          'marker-end': `url(#rm-arrow-${cTrack?.colorKey ?? 'cyan'})`,
        });
        edgeGroup.append(path);
      }
    }
    svg.append(edgeGroup);

    // Draw nodes
    const nodeGroup = svgEl('g', { class: 'rm-nodes' });
    for (const n of spec.nodes) {
      const p = posOf(n);
      const tr = trackMap.get(n.trackId);
      const colSpec = palette[tr?.colorKey ?? 'cyan'];
      const stStroke = statusStrokeColor(n.status, theme, colSpec.stroke);
      const isSelected = n.id === selectedId;
      const active = matchesFilter(n);

      const g = svgEl('g', {
        class: `rm-node is-${n.status}${isSelected ? ' is-selected' : ''}`,
        transform: `translate(${p.x}, ${p.y})`,
        opacity: active ? 1 : 0.24,
        tabindex: 0,
        role: 'button',
        'aria-label': `${n.code} ${n.title} (${STATUS_META[n.status].short})`,
      });
      g.style.cursor = 'pointer';

      if (n.status === 'running') {
        g.append(svgEl('rect', {
          x: -3, y: -3, width: nodeW + 6, height: nodeH + 6, rx: 9,
          fill: 'none', stroke: stStroke, 'stroke-width': 2,
          class: 'rm-pulse-ring',
        }));
      }

      if (isSelected) {
        g.append(svgEl('rect', {
          x: -4, y: -4, width: nodeW + 8, height: nodeH + 8, rx: 10,
          fill: 'none', stroke: theme === 'light' ? '#0f6b8a' : '#f3d49b', 'stroke-width': 2.2,
        }));
      }

      // Main card rectangle
      g.append(svgEl('rect', {
        x: 0, y: 0, width: nodeW, height: nodeH, rx: 7,
        fill: colSpec.fill,
        stroke: stStroke,
        'stroke-width': isSelected ? 2 : (n.status === 'complete' || n.status === 'running' ? 1.8 : 1.3),
        'stroke-dasharray': n.status === 'reserved' || n.status === 'deferred' ? '4 3' : 'none',
      }));

      // Top bar: node code + status pill
      const codeTxt = svgEl('text', {
        x: 10, y: 19, fill: colSpec.badgeInk,
        'font-size': 12, 'font-weight': 700,
        'font-family': 'IBM Plex Mono, Consolas, monospace',
      });
      codeTxt.textContent = n.code;
      g.append(codeTxt);

      const pillW = 54;
      g.append(svgEl('rect', {
        x: nodeW - pillW - 8, y: 6, width: pillW, height: 17, rx: 8.5,
        fill: colSpec.badgeBg, stroke: stStroke, 'stroke-width': 0.9,
      }));
      const pillTxt = svgEl('text', {
        x: nodeW - pillW / 2 - 8, y: 18, fill: stStroke,
        'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 600,
        'font-family': 'Microsoft YaHei, sans-serif',
      });
      pillTxt.textContent = STATUS_META[n.status].short;
      g.append(pillTxt);

      // Node short title (1-2 lines)
      const lines = wrapSvgLines(n.shortTitle, 18);
      lines.forEach((line, idx) => {
        const t = svgEl('text', {
          x: 10, y: 39 + idx * 16.5, fill: ink,
          'font-size': 13, 'font-weight': 600,
          'font-family': 'Microsoft YaHei, PingFang SC, sans-serif',
        });
        t.textContent = line;
        g.append(t);
      });

      // Bottom progress bar or progress label
      if (typeof n.progressPct === 'number') {
        const barW = nodeW - 20;
        g.append(svgEl('rect', {
          x: 10, y: nodeH - 11, width: barW, height: 4.5, rx: 2.25,
          fill: theme === 'light' ? 'rgba(20,33,48,0.1)' : 'rgba(255,255,255,0.12)',
        }));
        g.append(svgEl('rect', {
          x: 10, y: nodeH - 11, width: Math.max(5, Math.round((barW * Math.max(0, Math.min(100, n.progressPct))) / 100)),
          height: 4.5, rx: 2.25, fill: stStroke,
        }));
      }
      if (n.progressText) {
        const pt = svgEl('text', {
          x: 10, y: nodeH - (typeof n.progressPct === 'number' ? 18 : 10), fill: muted,
          'font-size': 10.6,
          'font-family': 'IBM Plex Mono, Microsoft YaHei, monospace',
        });
        pt.textContent = n.progressText.length > 20 ? n.progressText.slice(0, 19) + '…' : n.progressText;
        g.append(pt);
      }

      const selectThis = () => {
        if (Date.now() < suppressClickUntil) return;
        selectedId = n.id;
        paintSvg();
        renderInspector();
      };
      g.addEventListener('click', selectThis);
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectThis();
        }
      });
      nodeGroup.append(g);
    }
    svg.append(nodeGroup);

    const prevLeft = svgWrap.scrollLeft;
    const prevTop = svgWrap.scrollTop;
    currentSvgEl = svg;
    svgWrap.replaceChildren(svg);
    applyZoom();
    svgWrap.scrollLeft = prevLeft;
    svgWrap.scrollTop = prevTop;
  };

  graphSec.append(head, controlBar, legendBar, svgWrap, inspector);
  outer.append(graphSec);

  /* ==================== 2. Tabbed Route A Master Synthesis Report ==================== */
  if (spec.reportTabs.length) {
    const repSec = el('section', 'hub-section hub-roadmap-report-sec');
    repSec.id = 'release-route-a-report';
    const repHead = el('div', 'hub-section-head');
    const repTitleBox = el('div');
    repTitleBox.append(
      el('h3', '', '路线 A · 系统梳理报告（已完成可成文 / 章节映射 / 预留轨道 / 投稿与收口）'),
      el('p', 'hub-section-sub', '按路线 A（单篇大改升级 2.0 冲 T2 期刊）组织全部已有实验证据、机理发现、待跑预留轨道与投稿检查项'),
    );
    repHead.append(repTitleBox, buildActionToolbar({ linkUrl: () => linkUrl().replace(/#.*$/, '') + '#release-route-a-report' }));

    let activeTabId = spec.reportTabs[0].id;
    const tabBar = el('div', 'hub-roadmap-tabs');
    tabBar.setAttribute('role', 'tablist');
    const tabButtons = new Map<string, HTMLButtonElement>();
    const tabBody = el('div', 'hub-roadmap-tab-body');

    const renderTab = (tab: HubRoadmapReportTab) => {
      tabBody.replaceChildren();
      if (tab.subtitle) tabBody.append(el('p', 'hub-footnote', tab.subtitle));
      if (tab.blocks?.length) {
        const grid = el('div', 'hub-roadmap-blocks');
        for (const blk of tab.blocks) {
          const card = el('article', 'hub-roadmap-block');
          if (blk.tone) card.dataset.tone = blk.tone;
          const bh = el('div', 'hub-roadmap-block-head');
          bh.append(el('span', 'hub-roadmap-block-badge', blk.badge), el('h4', '', blk.title));
          card.append(bh, el('p', 'hub-roadmap-block-sum', blk.summary));
          if (blk.metrics?.length) {
            const mrow = el('div', 'hub-roadmap-block-metrics');
            for (const m of blk.metrics) {
              const cell = el('div');
              cell.append(el('span', '', m.label), el('strong', '', m.value));
              mrow.append(cell);
            }
            card.append(mrow);
          }
          if (blk.bullets.length) {
            const ul = el('ul');
            for (const li of blk.bullets) ul.append(el('li', '', li));
            card.append(ul);
          }
          if (blk.link) {
            if (blk.link.sameBatch && blk.link.sameRecord) {
              const b = el('button', 'hub-btn ghost', `${blk.link.label} →`);
              b.type = 'button';
              b.style.justifySelf = 'start';
              b.addEventListener('click', () => onNavigateSameHub(blk.link!.sameBatch!, blk.link!.sameRecord!));
              card.append(b);
            } else if (blk.link.href) {
              const a = el('a', 'hub-btn ghost', `${blk.link.label} ↗`);
              a.href = blk.link.href;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              a.style.justifySelf = 'start';
              card.append(a);
            }
          }
          grid.append(card);
        }
        tabBody.append(grid);
      }
      if (tab.table) {
        const wrap = el('div', 'hub-table-wrap');
        const tbl = el('table', tab.table.wrapCells ? 'hub-table wrap-cells' : 'hub-table');
        const thead = tbl.createTHead().insertRow();
        for (const col of tab.table.columns) {
          const th = el('th', '', col);
          th.scope = 'col';
          thead.append(th);
        }
        const tbody = tbl.createTBody();
        for (const row of tab.table.rows) {
          const tr = tbody.insertRow();
          for (const cell of row) tr.append(el('td', '', cell));
        }
        wrap.append(tbl);
        tabBody.append(wrap);
      }
    };

    for (const tab of spec.reportTabs) {
      const btn = el('button', 'hub-roadmap-tab-btn', tab.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(tab.id === activeTabId));
      btn.addEventListener('click', () => {
        activeTabId = tab.id;
        for (const [k, b] of tabButtons) b.setAttribute('aria-selected', String(k === activeTabId));
        renderTab(tab);
      });
      tabButtons.set(tab.id, btn);
      tabBar.append(btn);
    }

    renderTab(spec.reportTabs[0]);
    repSec.append(repHead, tabBar, tabBody);
    outer.append(repSec);
  }

  paintSvg();
  renderInspector();
  registerRedraw(() => {
    paintSvg();
  });

  // Clean up keydown listener if disconnected later via MutationObserver? Handled gently via isFullscreen guard
  void onEsc;
  return outer;
}
