import '../styles/resource-relay.css';
import { parseRoadmapTable } from '../data/roadmap-diagram';
import { formatReportTime } from '../data/module-catalog';
import { reportBuilderScene, sceneHash } from '../data/interiors';
import {
  computeHandleCoords,
  computePanelCoords,
  defaultTrayLayout,
  handleBounds,
  isCustomTrayLayout,
  normalizePanelPos,
  parseTrayLayout,
  relayDragType,
  resolveHandleDrop,
  type RelayCapture,
  type RelayKind,
  type RelayResource,
  type TrayLayoutState,
} from '../data/resource-relay';
import { downloadBlob } from '../scripts/download';
import { element } from '../scripts/render-record';
import {
  addRelayResource,
  addRelayToReport,
  clearRelayResources,
  readRelayDraft,
  relayResourceCount,
  relayResources,
  removeRelayResource,
  restoreRelayResources,
  watchRelay,
} from './resource-relay';
import { relayFeedbackEvent, relayOpenEvent } from './relay-control';

const reportHref = '/' + sceneHash(reportBuilderScene);
const layoutStorageKey = 'wnight-relay-layout-v1';
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

const kindMeta: Record<RelayKind, { label: string; tone: string }> = {
  Attendance: { label: '考勤', tone: 'sage' },
  'Codex activity': { label: 'Codex', tone: 'sky' },
  'Git activity': { label: 'Git', tone: 'sky' },
  Roadmap: { label: '路线图', tone: 'amber' },
  Note: { label: '笔记', tone: 'sage' },
  Image: { label: '图片', tone: 'teal' },
  Table: { label: '表格', tone: 'amber' },
};

const icons = {
  grip: `<svg viewBox="0 0 10 14" width="9" height="13" aria-hidden="true" fill="currentColor">
    <circle cx="2.5" cy="2.5" r="1.15"/><circle cx="7.5" cy="2.5" r="1.15"/>
    <circle cx="2.5" cy="7" r="1.15"/><circle cx="7.5" cy="7" r="1.15"/>
    <circle cx="2.5" cy="11.5" r="1.15"/><circle cx="7.5" cy="11.5" r="1.15"/>
  </svg>`,
  chevron: `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M7.5 2.5 4 6l3.5 3.5"/>
  </svg>`,
  pin: `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5.5 2.5h5l-.8 4 2.3 2.3v1.2H4V8.8l2.3-2.3-.8-4Z"/>
    <path d="M8 10v4"/>
  </svg>`,
  reset: `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 8a5 5 0 1 0 1.4-3.5L3 6"/>
    <path d="M3 2.8V6h3.2"/>
  </svg>`,
  close: `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
    <path d="M4 4l8 8M12 4l-8 8"/>
  </svg>`,
};

function readLayout(): TrayLayoutState {
  try { return parseTrayLayout(localStorage.getItem(layoutStorageKey)); }
  catch { return { ...defaultTrayLayout }; }
}

function writeLayout(layout: TrayLayoutState) {
  try { localStorage.setItem(layoutStorageKey, JSON.stringify(layout)); } catch {}
}

function itemSearchHaystack(item: RelayResource) {
  const parts = [item.title, item.kind, kindMeta[item.kind]?.label ?? '', item.detail];
  for (const section of item.sections) {
    parts.push(section.title, section.scope);
    if (section.paragraphs?.length) parts.push(section.paragraphs.join(' '));
  }
  return parts.join(' ').toLowerCase();
}

function itemPlainText(item: RelayResource) {
  const blocks: string[] = [];
  for (const section of item.sections) {
    const lines: string[] = [];
    if (section.title && section.title !== item.title) lines.push(section.title);
    if (section.paragraphs?.length) lines.push(section.paragraphs.join('\n'));
    if (section.columns.length && section.rows.length) {
      lines.push(section.columns.join('\t'));
      for (const row of section.rows) lines.push(row.join('\t'));
    }
    if (section.note) lines.push(section.note);
    if (lines.length) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n') || item.title;
}

function itemHasCopyableText(item: RelayResource) {
  return item.sections.some((section) => Boolean(section.paragraphs?.length || section.rows.length || section.note));
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
  }
  const probe = document.createElement('textarea');
  probe.value = text;
  probe.setAttribute('readonly', '');
  probe.style.cssText = 'position:fixed;inset:-9999px auto auto -9999px;opacity:0;';
  document.body.append(probe);
  probe.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  probe.remove();
  return ok;
}

export function mountResourceRelay() {
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  const layout = readLayout();

  const shell = element('div', 'relay-shell');
  const handle = element('button', 'relay-handle');
  handle.type = 'button';
  handle.setAttribute('aria-label', '打开资源托盘');
  handle.setAttribute('aria-controls', 'resource-tray');
  handle.setAttribute('aria-expanded', 'false');
  handle.title = '点击打开资源托盘 (Alt+Shift+R) · 按住可拖动位置';
  handle.innerHTML = `
    <span class="relay-handle-grip">${icons.grip}</span>
    <span class="relay-handle-label">Tray</span>
    <span class="relay-handle-count" data-empty="true">0</span>
    <span class="relay-handle-chevron">${icons.chevron}</span>
  `;

  const panel = element('section', 'relay-panel');
  panel.id = 'resource-tray';
  panel.setAttribute('popover', 'manual');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'resource-tray-title');
  panel.innerHTML = `
    <header class="relay-panel-header" data-relay-drag-panel title="按住标题栏拖动面板 · 双击吸附回按钮旁">
      <div class="relay-header-title">
        <span class="relay-grip">${icons.grip}</span>
        <h2 id="resource-tray-title">资源托盘</h2>
        <span class="relay-count-badge" data-relay-count>0</span>
      </div>
      <div class="relay-header-controls">
        <button type="button" class="relay-icon-btn" data-relay-pin aria-pressed="false" aria-label="固定面板" title="固定面板（点击外部不自动收起）">${icons.pin}</button>
        <button type="button" class="relay-icon-btn" data-relay-reset-pos hidden aria-label="复位托盘位置" title="复位托盘与面板到右侧默认位置">${icons.reset}</button>
        <button type="button" class="relay-icon-btn" data-relay-close aria-label="关闭资源托盘" title="收起 (Esc)">${icons.close}</button>
      </div>
    </header>
    <div class="relay-toolbar">
      <a class="relay-toolbar-link" data-relay-report>报告构建器 ↗</a>
      <div class="relay-toolbar-right">
        <button type="button" class="relay-toolbar-btn" data-relay-toggle-manual aria-expanded="false">+ 添加素材</button>
        <button type="button" class="relay-toolbar-btn relay-danger-btn" data-relay-clear hidden>清空</button>
      </div>
    </div>
    <div class="relay-manual" data-relay-manual hidden>
      <form aria-label="添加素材到资源托盘">
        <div class="relay-kind-tabs" role="radiogroup" aria-label="素材类型">
          <button type="button" class="relay-kind-tab" data-kind-choice="Note" aria-pressed="true">笔记</button>
          <button type="button" class="relay-kind-tab" data-kind-choice="Image" aria-pressed="false">图片</button>
          <button type="button" class="relay-kind-tab" data-kind-choice="Table" aria-pressed="false">表格</button>
        </div>
        <select data-relay-kind hidden aria-hidden="true" tabindex="-1">
          <option value="Note">Note</option>
          <option value="Image">Image</option>
          <option value="Table">Table</option>
        </select>
        <label><span>标题</span><input data-relay-title maxlength="120" placeholder="输入素材标题…" required /></label>
        <label data-relay-text><span>内容</span><textarea rows="4" maxlength="12000" placeholder="输入或粘贴文本内容（Ctrl+Enter 快速加入）"></textarea></label>
        <label data-relay-image hidden>
          <span>图片文件（PNG / JPEG / WebP，也支持 Ctrl+V 粘贴）</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" />
          <span class="relay-image-picked" data-relay-image-name></span>
        </label>
        <div class="relay-manual-actions">
          <button type="button" class="relay-ghost-btn" data-relay-manual-cancel>取消</button>
          <button type="submit" class="relay-add" data-relay-add aria-label="添加素材到托盘">加入托盘</button>
        </div>
      </form>
    </div>
    <div class="relay-filter-bar" data-relay-filter-bar hidden>
      <input type="search" data-relay-search placeholder="筛选标题、类型或内容…" aria-label="筛选托盘素材" />
      <button type="button" class="relay-search-clear" data-relay-search-clear hidden aria-label="清空筛选">×</button>
    </div>
    <ul class="relay-items" aria-label="托盘中的素材"></ul>
    <footer class="relay-panel-footer">
      <span class="relay-footer-hint">卡片可拖入报告构建器 · 标题栏可拖动</span>
      <span class="relay-shortcut-hint" aria-hidden="true"><kbd>Alt</kbd><kbd>Shift</kbd><kbd>R</kbd></span>
    </footer>
    <div class="relay-drop-overlay" data-relay-drop-overlay hidden>松开鼠标以添加图片到托盘</div>
  `;

  const feedback = element('div', 'relay-feedback');
  feedback.setAttribute('popover', 'manual');
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  const feedbackText = element('span', 'relay-feedback-text');
  const feedbackUndo = element('button', 'relay-feedback-undo', '撤销');
  feedbackUndo.type = 'button';
  feedbackUndo.hidden = true;
  feedback.append(feedbackText, feedbackUndo);

  shell.append(handle, panel, feedback);
  document.body.append(shell);

  const find = <T extends HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const handleCount = handle.querySelector<HTMLElement>('.relay-handle-count')!;
  const panelHeader = find<HTMLElement>('[data-relay-drag-panel]');
  const countBadge = find<HTMLElement>('[data-relay-count]');
  const pinBtn = find<HTMLButtonElement>('[data-relay-pin]');
  const resetPosBtn = find<HTMLButtonElement>('[data-relay-reset-pos]');
  const closeBtn = find<HTMLButtonElement>('[data-relay-close]');
  const report = find<HTMLAnchorElement>('[data-relay-report]');
  report.href = reportHref;
  const toggleManualBtn = find<HTMLButtonElement>('[data-relay-toggle-manual]');
  const clearBtn = find<HTMLButtonElement>('[data-relay-clear]');
  const manualBox = find<HTMLElement>('[data-relay-manual]');
  const manualForm = find<HTMLFormElement>('.relay-manual form');
  const kind = find<HTMLSelectElement>('[data-relay-kind]');
  const kindTabs = [...panel.querySelectorAll<HTMLButtonElement>('[data-kind-choice]')];
  const nameInput = find<HTMLInputElement>('[data-relay-title]');
  const contentInput = find<HTMLTextAreaElement>('textarea');
  const fileInput = find<HTMLInputElement>('[type=file]');
  const imageNameHint = find<HTMLElement>('[data-relay-image-name]');
  const submitBtn = find<HTMLButtonElement>('[type=submit]');
  const filterBar = find<HTMLElement>('[data-relay-filter-bar]');
  const searchInput = find<HTMLInputElement>('[data-relay-search]');
  const searchClearBtn = find<HTMLButtonElement>('[data-relay-search-clear]');
  const list = find<HTMLUListElement>('.relay-items');
  const dropOverlay = find<HTMLElement>('[data-relay-drop-overlay]');

  const previewUrls = new Set<string>();
  const expandedIds = new Set<string>();
  let allItems: RelayResource[] = [];
  let draftIds = new Set<string>();
  let pastedFile: File | null = null;
  let ticket = 0;
  let knownCount: number | null = null;
  let dismissTimer: ReturnType<typeof setTimeout> | undefined;
  let pulseTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let clearConfirmTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingUndo: (() => Promise<void>) | null = null;
  let feedbackHovered = false;
  let draggingHandle = false;
  let draggingPanel = false;
  let suppressClickUntil = 0;
  let clearArmed = false;
  let externalDragDepth = 0;

  const isOpen = () => panel.matches(':popover-open');
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  function revokePreviews() {
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls.clear();
  }

  function hideToast() {
    clearTimeout(dismissTimer);
    if (feedback.matches(':popover-open')) {
      try { feedback.hidePopover(); } catch {}
    }
    feedbackText.textContent = '';
    pendingUndo = null;
    feedbackUndo.hidden = true;
    handle.title = '点击打开资源托盘 (Alt+Shift+R) · 按住可拖动位置';
  }

  function showToast(message: string, undo?: () => Promise<void>) {
    clearTimeout(dismissTimer);
    pendingUndo = undo ?? null;
    feedbackText.textContent = message;
    feedbackUndo.hidden = !pendingUndo;
    feedback.dataset.side = layout.dock === 'left' ? 'left' : 'right';
    try {
      if (feedback.matches(':popover-open')) feedback.hidePopover();
      feedback.showPopover();
    } catch {}
    handle.title = message + ' · 按住可拖动位置';
    scheduleToastDismiss();
  }

  function scheduleToastDismiss() {
    clearTimeout(dismissTimer);
    if (feedbackHovered || !feedback.matches(':popover-open')) return;
    dismissTimer = setTimeout(hideToast, pendingUndo ? 5500 : 3200);
  }

  feedback.addEventListener('pointerenter', () => {
    feedbackHovered = true;
    clearTimeout(dismissTimer);
  }, options);
  feedback.addEventListener('pointerleave', () => {
    feedbackHovered = false;
    scheduleToastDismiss();
  }, options);
  feedbackUndo.addEventListener('click', () => {
    const action = pendingUndo;
    if (!action) return;
    pendingUndo = null;
    feedbackUndo.hidden = true;
    void action().then(() => showToast('已恢复移除的素材。')).catch((error) => showToast((error as Error).message));
  }, options);

  function syncLayoutButtons() {
    pinBtn.setAttribute('aria-pressed', String(layout.pinned));
    pinBtn.dataset.active = String(layout.pinned);
    pinBtn.title = layout.pinned ? '已固定面板（点击取消固定）' : '固定面板（点击外部不自动收起）';
    pinBtn.setAttribute('aria-label', layout.pinned ? '取消固定面板' : '固定面板');
    panel.dataset.pinned = String(layout.pinned);
    resetPosBtn.hidden = !isCustomTrayLayout(layout);
    feedback.dataset.side = layout.dock === 'left' ? 'left' : 'right';
  }

  function applyHandlePosition(animate = false) {
    const vp = viewport();
    clearTimeout(settleTimer);
    handle.dataset.dock = layout.dock;
    const rect = handle.getBoundingClientRect();
    const size = { width: rect.width || (layout.dock === 'float' ? 78 : 32), height: rect.height || (layout.dock === 'float' ? 30 : 68) };
    const coords = computeHandleCoords(layout, size, vp);
    handle.style.top = coords.top + 'px';
    if (animate) {
      handle.dataset.settling = 'true';
      if (coords.dock === 'right') {
        handle.style.right = 'auto';
        handle.style.left = Math.round(Math.max(0, vp.width - size.width)) + 'px';
        settleTimer = setTimeout(() => {
          delete handle.dataset.settling;
          if (!draggingHandle && layout.dock === 'right') {
            handle.style.left = 'auto';
            handle.style.right = '0px';
          }
        }, 220);
      } else {
        handle.style.left = (coords.dock === 'left' ? 0 : coords.left) + 'px';
        handle.style.right = 'auto';
        settleTimer = setTimeout(() => { delete handle.dataset.settling; }, 220);
      }
    } else {
      delete handle.dataset.settling;
      if (coords.dock === 'right') {
        handle.style.left = 'auto';
        handle.style.right = '0px';
      } else if (coords.dock === 'left') {
        handle.style.left = '0px';
        handle.style.right = 'auto';
      } else {
        handle.style.left = coords.left + 'px';
        handle.style.right = 'auto';
      }
    }
    syncLayoutButtons();
  }

  function applyPanelPosition(animate = false) {
    if (!isOpen()) return;
    const hRect = handle.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();
    const size = { width: pRect.width || 336, height: pRect.height || 260 };
    const pos = computePanelCoords(layout, hRect, size, viewport());
    if (animate) {
      panel.dataset.settling = 'true';
      setTimeout(() => { delete panel.dataset.settling; }, 220);
    }
    panel.dataset.side = pos.side;
    panel.style.left = pos.left + 'px';
    panel.style.top = pos.top + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  function setManualOpen(open: boolean) {
    manualBox.hidden = !open;
    toggleManualBtn.setAttribute('aria-expanded', String(open));
    toggleManualBtn.dataset.active = String(open);
    toggleManualBtn.textContent = open ? '收起添加' : '+ 添加素材';
    if (open) {
      requestAnimationFrame(() => {
        applyPanelPosition();
        nameInput.focus({ preventScroll: true });
      });
    } else {
      requestAnimationFrame(() => applyPanelPosition());
    }
  }

  function disarmClear() {
    clearArmed = false;
    clearTimeout(clearConfirmTimer);
    clearBtn.textContent = '清空';
    delete clearBtn.dataset.armed;
  }

  function setOpen(visible: boolean) {
    if (visible === isOpen()) return;
    if (visible) {
      panel.showPopover();
      applyPanelPosition();
      void load();
    } else {
      disarmClear();
      externalDragDepth = 0;
      dropOverlay.hidden = true;
      revokePreviews();
      panel.hidePopover();
    }
    handle.setAttribute('aria-expanded', String(visible));
    handle.setAttribute('aria-label', visible ? '关闭资源托盘' : '打开资源托盘');
    handle.dataset.open = String(visible);
  }

  function placeTray() {
    const active = document.activeElement?.closest('dialog:modal');
    const parent = active ?? [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
    if (shell.parentElement === parent) return;
    const visible = isOpen();
    const toastVisible = feedback.matches(':popover-open');
    if (visible) panel.hidePopover();
    if (toastVisible) feedback.hidePopover();
    parent.append(shell);
    applyHandlePosition();
    if (visible) {
      panel.showPopover();
      applyPanelPosition();
    }
    if (toastVisible) {
      try { feedback.showPopover(); } catch {}
    }
  }

  const observer = new MutationObserver(placeTray);
  observer.observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });

  let panelResizeFrame: number | undefined;
  const panelResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
        if (!isOpen() || draggingPanel) return;
        if (panelResizeFrame !== undefined) cancelAnimationFrame(panelResizeFrame);
        panelResizeFrame = requestAnimationFrame(() => {
          panelResizeFrame = undefined;
          if (!isOpen() || draggingPanel) return;
          if (!layout.panelPos) {
            applyPanelPosition(false);
          } else {
            const vp = viewport();
            const rect = panel.getBoundingClientRect();
            const clampedLeft = Math.round(clamp(rect.left, 12, Math.max(12, vp.width - rect.width - 12)));
            const clampedTop = Math.round(clamp(rect.top, 12, Math.max(12, vp.height - rect.height - 12)));
            if (Math.abs(clampedLeft - rect.left) > 1) panel.style.left = clampedLeft + 'px';
            if (Math.abs(clampedTop - rect.top) > 1) panel.style.top = clampedTop + 'px';
          }
        });
      })
    : null;
  panelResizeObserver?.observe(panel);

  // Handle drag + click discrimination
  handle.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const rect = handle.getBoundingClientRect();
    const originLeft = rect.left;
    const originTop = rect.top;
    const handleSize = { width: rect.width, height: rect.height };
    const pointerId = event.pointerId;
    let moved = false;
    let lastLeft = originLeft;
    let lastTop = originTop;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      if (!moved) {
        moved = true;
        draggingHandle = true;
        handle.dataset.dragging = 'true';
        delete handle.dataset.settling;
        handle.style.right = 'auto';
        try { handle.setPointerCapture(pointerId); } catch {}
      }
      moveEvent.preventDefault();
      const vp = viewport();
      const { minY, maxY } = handleBounds(handleSize, vp);
      lastLeft = clamp(originLeft + dx, 0, Math.max(0, vp.width - handleSize.width));
      lastTop = clamp(originTop + dy, minY, maxY);
      handle.style.left = Math.round(lastLeft) + 'px';
      handle.style.top = Math.round(lastTop) + 'px';
      if (lastLeft <= 36) handle.dataset.snap = 'left';
      else if (vp.width - (lastLeft + handleSize.width) <= 36) handle.dataset.snap = 'right';
      else delete handle.dataset.snap;
    };

    const finish = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (handle.hasPointerCapture(pointerId)) {
        try { handle.releasePointerCapture(pointerId); } catch {}
      }
      if (!moved) return;
      draggingHandle = false;
      suppressClickUntil = Date.now() + 260;
      delete handle.dataset.dragging;
      delete handle.dataset.snap;
      const dropped = resolveHandleDrop(lastLeft, lastTop, handleSize, viewport(), 36);
      layout.dock = dropped.dock;
      layout.xRatio = dropped.xRatio;
      layout.yRatio = dropped.yRatio;
      writeLayout(layout);
      applyHandlePosition(true);
      if (isOpen() && !layout.panelPos) applyPanelPosition(true);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, options);

  handle.addEventListener('click', () => {
    if (Date.now() < suppressClickUntil) return;
    setOpen(!isOpen());
  }, options);

  // Panel header drag
  panelHeader.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if ((event.target as Element | null)?.closest('button, a, input, select')) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const rect = panel.getBoundingClientRect();
    const originLeft = rect.left;
    const originTop = rect.top;
    const size = { width: rect.width, height: rect.height };
    const pointerId = event.pointerId;
    let moved = false;
    let lastLeft = originLeft;
    let lastTop = originTop;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        draggingPanel = true;
        panel.dataset.dragging = 'true';
        delete panel.dataset.settling;
        try { panelHeader.setPointerCapture(pointerId); } catch {}
      }
      moveEvent.preventDefault();
      const vp = viewport();
      lastLeft = clamp(originLeft + dx, 12, Math.max(12, vp.width - size.width - 12));
      lastTop = clamp(originTop + dy, 12, Math.max(12, vp.height - size.height - 12));
      panel.style.left = Math.round(lastLeft) + 'px';
      panel.style.top = Math.round(lastTop) + 'px';
    };

    const finish = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (panelHeader.hasPointerCapture(pointerId)) {
        try { panelHeader.releasePointerCapture(pointerId); } catch {}
      }
      if (!moved) return;
      draggingPanel = false;
      delete panel.dataset.dragging;
      layout.panelPos = normalizePanelPos(lastLeft, lastTop, size, viewport());
      writeLayout(layout);
      syncLayoutButtons();
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, options);

  panelHeader.addEventListener('dblclick', (event) => {
    if ((event.target as Element | null)?.closest('button, a')) return;
    if (layout.panelPos) {
      layout.panelPos = null;
      writeLayout(layout);
      syncLayoutButtons();
      applyPanelPosition(true);
      showToast('面板已自动吸附回托盘按钮旁。');
    }
  }, options);

  // Header controls
  pinBtn.addEventListener('click', () => {
    layout.pinned = !layout.pinned;
    writeLayout(layout);
    syncLayoutButtons();
    showToast(layout.pinned ? '已固定资源托盘（点击空白处不自动收起）。' : '已取消固定（点击空白处将自动收起）。');
  }, options);

  resetPosBtn.addEventListener('click', () => {
    layout.dock = defaultTrayLayout.dock;
    layout.xRatio = defaultTrayLayout.xRatio;
    layout.yRatio = defaultTrayLayout.yRatio;
    layout.panelPos = null;
    writeLayout(layout);
    applyHandlePosition(true);
    applyPanelPosition(true);
    showToast('托盘已复位至右侧默认位置。');
  }, options);

  closeBtn.addEventListener('click', () => {
    setOpen(false);
    handle.focus({ preventScroll: true });
  }, options);

  // Smart outside-click close when unpinned
  document.addEventListener('pointerdown', (event) => {
    if (!isOpen() || layout.pinned || draggingHandle || draggingPanel) return;
    const target = event.target as Element | null;
    if (!target) return;
    if (panel.contains(target) || handle.contains(target) || feedback.contains(target)) return;
    if (target.closest('[data-relay-add], [data-open-relay]')) return;
    setOpen(false);
  }, { ...options, capture: true });

  // Viewport resize re-clamping
  window.addEventListener('resize', () => {
    applyHandlePosition();
    if (isOpen()) applyPanelPosition();
  }, options);

  window.addEventListener(relayOpenEvent, () => {
    placeTray();
    setOpen(true);
  }, options);

  window.addEventListener(relayFeedbackEvent, (event) => {
    const message = (event as CustomEvent<string>).detail;
    showToast(message);
  }, options);

  document.addEventListener('keydown', (event) => {
    if (event.altKey && event.shiftKey && event.code === 'KeyR') {
      event.preventDefault();
      placeTray();
      setOpen(!isOpen());
    } else if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      handle.focus({ preventScroll: true });
    }
  }, { ...options, capture: true });

  // Toolbar controls
  toggleManualBtn.addEventListener('click', () => setManualOpen(Boolean(manualBox.hidden)), options);
  find('[data-relay-manual-cancel]').addEventListener('click', () => setManualOpen(false), options);

  clearBtn.addEventListener('click', async () => {
    if (!allItems.length) return;
    if (!clearArmed) {
      clearArmed = true;
      clearBtn.textContent = '确认清空?';
      clearBtn.dataset.armed = 'true';
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = setTimeout(disarmClear, 3600);
      return;
    }
    const backup = [...allItems];
    disarmClear();
    try {
      await clearRelayResources();
      expandedIds.clear();
      showToast(`已清空 ${backup.length} 条托盘素材。`, () => restoreRelayResources(backup));
    } catch (error) {
      showToast((error as Error).message);
    }
  }, options);

  // Search filter
  searchInput.addEventListener('input', () => {
    searchClearBtn.hidden = !searchInput.value;
    renderCards();
  }, options);
  searchClearBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchClearBtn.hidden = true;
    renderCards();
    searchInput.focus({ preventScroll: true });
  }, options);

  // Card preview builder
  function buildPreview(item: RelayResource) {
    const wrap = element('div', 'relay-card-preview');
    for (const section of item.sections) {
      const part = element('div', 'relay-preview-section');
      if (section.title && section.title !== item.title) part.append(element('strong', 'relay-preview-title', section.title));
      if (section.paragraphs?.length) {
        const text = section.paragraphs.slice(0, 4).join('\n');
        part.append(element('p', 'relay-preview-text', text));
        if (section.paragraphs.length > 4) part.append(element('small', '', `还有 ${section.paragraphs.length - 4} 段…`));
      }
      if (section.figure?.image) {
        const img = element('img', 'relay-preview-image');
        const url = URL.createObjectURL(section.figure.image);
        previewUrls.add(url);
        img.src = url;
        img.alt = section.figure.caption ?? section.title;
        part.append(img);
      }
      if (section.rows.length) {
        const tableList = element('ul', 'relay-preview-rows');
        if (section.columns.length) tableList.append(element('li', 'relay-preview-head', section.columns.join(' · ')));
        for (const row of section.rows.slice(0, 4)) tableList.append(element('li', '', row.join(' · ')));
        part.append(tableList);
        if (section.rows.length > 4) part.append(element('small', '', `共 ${section.rows.length} 行数据`));
      }
      if (section.note) part.append(element('small', 'relay-preview-note', section.note));
      wrap.append(part);
    }
    return wrap;
  }

  function card(item: RelayResource) {
    const row = element('li', 'relay-card');
    row.draggable = true;
    row.dataset.relayId = item.id;
    row.addEventListener('dragstart', (event) => {
      if (!event.dataTransfer) return;
      row.dataset.cardDragging = 'true';
      event.dataTransfer.setData(relayDragType, item.id);
      event.dataTransfer.effectAllowed = 'copy';
    });
    row.addEventListener('dragend', () => {
      delete row.dataset.cardDragging;
    });

    const meta = element('div', 'relay-card-meta');
    const info = kindMeta[item.kind] ?? { label: item.kind, tone: 'sage' };
    const badge = element('span', 'relay-kind-tag', info.label);
    badge.dataset.tone = info.tone;
    meta.append(badge);

    const inReport = draftIds.has(item.id);
    if (inReport) meta.append(element('span', 'relay-in-report-badge', '已在报告'));

    const time = element('time', 'relay-card-time', formatReportTime(item.capturedAt));
    time.dateTime = new Date(item.capturedAt).toISOString();
    meta.append(time);
    row.append(meta);

    row.append(element('strong', 'relay-card-title', item.title));
    if (item.detail) row.append(element('small', 'relay-card-detail', item.detail));

    let previewBox: HTMLElement | null = null;
    if (expandedIds.has(item.id)) {
      previewBox = buildPreview(item);
      row.append(previewBox);
    }

    const actions = element('div', 'relay-card-actions');
    const addBtn = element('button', inReport ? 'relay-btn-added' : 'relay-btn-primary', inReport ? '已在报告 ✓' : '加入报告');
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => {
      addBtn.disabled = true;
      void addRelayToReport(item.id)
        .then(() => showToast(`「${item.title}」已加入报告构建器。`))
        .catch((error) => showToast((error as Error).message))
        .finally(() => { addBtn.disabled = false; });
    });

    const previewBtn = element('button', '', expandedIds.has(item.id) ? '收起' : '预览');
    previewBtn.type = 'button';
    previewBtn.setAttribute('aria-expanded', String(expandedIds.has(item.id)));
    previewBtn.addEventListener('click', () => {
      if (expandedIds.has(item.id)) {
        expandedIds.delete(item.id);
        previewBox?.remove();
        previewBox = null;
        previewBtn.textContent = '预览';
        previewBtn.setAttribute('aria-expanded', 'false');
      } else {
        expandedIds.add(item.id);
        previewBox = buildPreview(item);
        row.insertBefore(previewBox, actions);
        previewBtn.textContent = '收起';
        previewBtn.setAttribute('aria-expanded', 'true');
      }
      requestAnimationFrame(() => applyPanelPosition());
    });

    actions.append(addBtn, previewBtn);

    if (itemHasCopyableText(item)) {
      const copyBtn = element('button', '', '复制');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        void copyText(itemPlainText(item)).then((ok) => {
          showToast(ok ? `已复制「${item.title}」内容。` : '复制失败，请检查剪贴板权限。');
        });
      });
      actions.append(copyBtn);
    }

    for (const attachment of item.attachments?.length === 1 ? item.attachments : []) {
      const download = element('button', '', '附件');
      download.type = 'button';
      download.title = attachment.name;
      download.setAttribute('aria-label', '下载 ' + attachment.name);
      download.addEventListener('click', () => downloadBlob(attachment.blob, attachment.name));
      actions.append(download);
    }

    const removeBtn = element('button', 'relay-btn-remove', '移除');
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', '从托盘移除 ' + item.title);
    removeBtn.addEventListener('click', () => {
      const snapshot = item;
      expandedIds.delete(item.id);
      void removeRelayResource(item.id)
        .then(() => showToast(`已移除「${snapshot.title}」。`, () => restoreRelayResources([snapshot])))
        .catch((error) => showToast((error as Error).message));
    });
    actions.append(removeBtn);

    row.append(actions);
    return row;
  }

  function renderCards() {
    if (!isOpen()) return;
    revokePreviews();
    const query = searchInput.value.trim().toLowerCase();
    const filtered = query ? allItems.filter((item) => itemSearchHaystack(item).includes(query)) : allItems;
    filterBar.hidden = allItems.length < 2 && !query;
    clearBtn.hidden = allItems.length === 0;
    if (!allItems.length) {
      const empty = element('li', 'relay-empty');
      empty.innerHTML = '<strong>托盘暂无素材</strong><span>在各模块点击 <code>Tray+</code> 采集快照，点击上方「+ 添加素材」，或直接将图片拖入此处。</span>';
      list.replaceChildren(empty);
    } else if (!filtered.length) {
      const empty = element('li', 'relay-empty');
      empty.innerHTML = '<strong>没有匹配的素材</strong><span>试试更换关键词或清空筛选条件。</span>';
      list.replaceChildren(empty);
    } else {
      list.replaceChildren(...filtered.map(card));
    }
    requestAnimationFrame(() => applyPanelPosition());
  }

  function updateCountUI(count: number) {
    handleCount.textContent = String(count);
    handleCount.dataset.empty = String(count === 0);
    countBadge.textContent = String(count);
    countBadge.dataset.empty = String(count === 0);
    if (knownCount !== null && count > knownCount) {
      clearTimeout(pulseTimer);
      handle.dataset.pulse = 'true';
      pulseTimer = setTimeout(() => { delete handle.dataset.pulse; }, 850);
    }
    knownCount = count;
    if (layout.dock === 'float') applyHandlePosition();
  }

  async function load() {
    const turn = ++ticket;
    try {
      const open = isOpen();
      const [items, draft] = open
        ? await Promise.all([relayResources(), readRelayDraft().catch(() => null)])
        : [undefined, null];
      const count = items?.length ?? await relayResourceCount();
      if (turn !== ticket || lifetime.signal.aborted) return;
      updateCountUI(count);
      if (draft) draftIds = new Set(draft.items.map((item) => item.id));
      if (items && isOpen()) {
        allItems = items;
        renderCards();
      }
    } catch {
      if (isOpen()) list.replaceChildren(element('li', 'relay-empty', '无法读取浏览器本地资源托盘。'));
    }
  }

  watchRelay('resources', () => void load(), lifetime.signal);
  watchRelay('draft', () => { if (isOpen()) void load(); }, lifetime.signal);

  // Manual composer type tabs & paste/submit shortcuts
  function syncManual() {
    const current = kind.value as 'Note' | 'Image' | 'Table';
    for (const tab of kindTabs) {
      const active = tab.dataset.kindChoice === current;
      tab.setAttribute('aria-pressed', String(active));
      tab.dataset.active = String(active);
    }
    const isImage = current === 'Image';
    find<HTMLElement>('[data-relay-image]').hidden = !isImage;
    find<HTMLElement>('[data-relay-text]').hidden = isImage;
    fileInput.required = isImage && !pastedFile;
    contentInput.required = !isImage;
    contentInput.placeholder = current === 'Table'
      ? '粘贴带表头的表格（Tab 或逗号分隔，Ctrl+Enter 加入）'
      : '输入或粘贴文本内容（Ctrl+Enter 快速加入）';
  }

  for (const tab of kindTabs) {
    tab.addEventListener('click', () => {
      kind.value = tab.dataset.kindChoice ?? 'Note';
      syncManual();
      requestAnimationFrame(() => applyPanelPosition());
    }, options);
  }
  kind.addEventListener('change', syncManual, options);

  fileInput.addEventListener('change', () => {
    pastedFile = null;
    const chosen = fileInput.files?.[0];
    imageNameHint.textContent = chosen ? `已选：${chosen.name}` : '';
    if (chosen && !nameInput.value.trim()) nameInput.value = chosen.name.replace(/\.[^.]+$/, '');
    syncManual();
  }, options);

  contentInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      manualForm.requestSubmit();
    }
  }, options);

  // Support pasting an image directly into the open composer
  panel.addEventListener('paste', (event) => {
    if (manualBox.hidden) return;
    const imageItem = [...(event.clipboardData?.items ?? [])].find((item) => item.type.startsWith('image/'));
    const blob = imageItem?.getAsFile();
    if (!blob) return;
    event.preventDefault();
    pastedFile = blob;
    kind.value = 'Image';
    imageNameHint.textContent = `已从剪贴板粘贴图片（${Math.max(1, Math.round(blob.size / 1024))} KB）`;
    if (!nameInput.value.trim()) nameInput.value = '剪贴板截图 ' + formatReportTime(Date.now());
    syncManual();
    showToast('已接收剪贴板图片，点击「加入托盘」即可保存。');
  }, options);

  manualForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = nameInput.value.trim();
    if (!title || submitBtn.disabled) return;
    const section: RelayCapture['sections'][number] = { title, route: '', scope: '', columns: [], rows: [] };
    const type = kind.value as 'Note' | 'Image' | 'Table';
    submitBtn.disabled = true;
    try {
      if (type === 'Image') {
        const chosen = fileInput.files?.[0] ?? pastedFile;
        if (!chosen) throw new Error('请选择或粘贴一张图片。');
        const { normalizeRelayImage } = await import('./relay-images');
        section.figure = { image: await normalizeRelayImage(chosen) };
      } else if (type === 'Table') {
        const [columns, ...rows] = parseRoadmapTable(contentInput.value);
        if (!columns?.length || !rows.length) throw new Error('请包含表头行与至少一行数据。');
        const width = Math.max(columns.length, ...rows.map((row) => row.length));
        section.columns = Array.from({ length: width }, (_, index) => columns[index] || 'Column ' + (index + 1));
        section.rows = rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ''));
      } else {
        if (!contentInput.value.trim()) throw new Error('请输入文本内容。');
        section.paragraphs = contentInput.value.trim().split(/\r?\n/);
      }
      await addRelayResource({ kind: type, title, detail: '手动添加', sections: [section] });
      manualForm.reset();
      pastedFile = null;
      imageNameHint.textContent = '';
      syncManual();
      setManualOpen(false);
      showToast(`「${title}」已加入资源托盘。`);
    } catch (error) {
      showToast((error as Error).message);
    } finally {
      submitBtn.disabled = false;
    }
  }, options);

  // Drag external image files directly onto open tray panel
  const isExternalFileDrag = (event: DragEvent) =>
    Boolean(event.dataTransfer?.types.includes('Files') && !event.dataTransfer.types.includes(relayDragType));

  panel.addEventListener('dragenter', (event) => {
    if (!isExternalFileDrag(event)) return;
    event.preventDefault();
    externalDragDepth++;
    dropOverlay.hidden = false;
  }, options);

  panel.addEventListener('dragover', (event) => {
    if (!isExternalFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }, options);

  panel.addEventListener('dragleave', (event) => {
    if (!isExternalFileDrag(event)) return;
    externalDragDepth = Math.max(0, externalDragDepth - 1);
    if (externalDragDepth === 0) dropOverlay.hidden = true;
  }, options);

  panel.addEventListener('drop', async (event) => {
    if (!isExternalFileDrag(event)) return;
    event.preventDefault();
    externalDragDepth = 0;
    dropOverlay.hidden = true;
    const files = [...(event.dataTransfer?.files ?? [])].filter((item) => /^image\/(png|jpeg|webp)$/i.test(item.type));
    if (!files.length) {
      showToast('仅支持拖入 PNG / JPEG / WebP 图片文件。');
      return;
    }
    try {
      const { normalizeRelayImage } = await import('./relay-images');
      for (const droppedFile of files) {
        const title = droppedFile.name.replace(/\.[^.]+$/, '') || '拖入图片';
        const image = await normalizeRelayImage(droppedFile);
        await addRelayResource({
          kind: 'Image',
          title,
          detail: '拖入图片',
          sections: [{ title, route: '', scope: '', columns: [], rows: [], figure: { image } }],
        });
      }
      showToast(files.length === 1 ? `已添加图片「${files[0].name}」到托盘。` : `已添加 ${files.length} 张图片到托盘。`);
    } catch (error) {
      showToast((error as Error).message);
    }
  }, options);

  syncManual();
  placeTray();
  applyHandlePosition();
  void load();

  if (import.meta.hot) import.meta.hot.dispose(() => {
    observer.disconnect();
    panelResizeObserver?.disconnect();
    if (panelResizeFrame !== undefined) cancelAnimationFrame(panelResizeFrame);
    lifetime.abort();
    clearTimeout(dismissTimer);
    clearTimeout(pulseTimer);
    clearTimeout(settleTimer);
    clearTimeout(clearConfirmTimer);
    revokePreviews();
    shell.remove();
  });
}
