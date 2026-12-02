import type { ReportSection } from './module-catalog.ts';

export type RelayKind = 'Attendance' | 'Codex activity' | 'Git activity' | 'Roadmap' | 'Note' | 'Image' | 'Table';
export type RelayAttachment = { name: string; blob: Blob };
export interface RelayCapture {
  kind: RelayKind;
  title: string;
  detail: string;
  sections: ReportSection[];
  attachments?: RelayAttachment[];
}
export interface RelayResource extends RelayCapture { id: string; capturedAt: number }
export interface RelayDraft { title: string; items: RelayResource[]; updatedAt: number }

export const relayDragType = 'application/x-white-night-resource';

export type TrayDock = 'right' | 'left' | 'float';
export interface TrayPanelOffset { xRatio: number; yRatio: number }
export interface TrayLayoutState {
  dock: TrayDock;
  xRatio: number;
  yRatio: number;
  pinned: boolean;
  panelPos: TrayPanelOffset | null;
}

export const defaultTrayLayout: TrayLayoutState = {
  dock: 'right',
  xRatio: 1,
  yRatio: 0.52,
  pinned: false,
  panelPos: null,
};

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
const clampRatio = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;

export function parseTrayLayout(raw: string | null): TrayLayoutState {
  if (!raw) return { ...defaultTrayLayout };
  try {
    const parsed = JSON.parse(raw) as Partial<TrayLayoutState>;
    const dock: TrayDock = parsed.dock === 'left' || parsed.dock === 'float' || parsed.dock === 'right'
      ? parsed.dock
      : defaultTrayLayout.dock;
    const panelPos = parsed.panelPos && typeof parsed.panelPos === 'object'
      ? {
          xRatio: clampRatio(parsed.panelPos.xRatio, 0.95),
          yRatio: clampRatio(parsed.panelPos.yRatio, 0.2),
        }
      : null;
    return {
      dock,
      xRatio: clampRatio(parsed.xRatio, dock === 'left' ? 0 : 1),
      yRatio: clampRatio(parsed.yRatio, defaultTrayLayout.yRatio),
      pinned: Boolean(parsed.pinned),
      panelPos,
    };
  } catch {
    return { ...defaultTrayLayout };
  }
}

export interface RectSize { width: number; height: number }
export interface BoxRect { left: number; top: number; right: number; bottom: number; width: number; height: number }

const HANDLE_TOP_MARGIN = 54;
const HANDLE_BOTTOM_MARGIN = 16;
const HANDLE_FLOAT_MARGIN_X = 10;
const PANEL_MARGIN = 12;
const PANEL_TOP_MIN = 52;
const PANEL_HANDLE_GAP = 10;

export function handleBounds(handleSize: RectSize, viewport: RectSize) {
  const minY = Math.min(HANDLE_TOP_MARGIN, Math.max(8, viewport.height - handleSize.height - 8));
  const maxY = Math.max(minY, viewport.height - handleSize.height - HANDLE_BOTTOM_MARGIN);
  const minX = HANDLE_FLOAT_MARGIN_X;
  const maxX = Math.max(minX, viewport.width - handleSize.width - HANDLE_FLOAT_MARGIN_X);
  return { minX, maxX, minY, maxY };
}

export function computeHandleCoords(layout: TrayLayoutState, handleSize: RectSize, viewport: RectSize) {
  const { minX, maxX, minY, maxY } = handleBounds(handleSize, viewport);
  const top = Math.round(minY + (maxY - minY) * clamp(layout.yRatio, 0, 1));
  if (layout.dock === 'right') return { dock: 'right' as const, left: null, right: 0, top };
  if (layout.dock === 'left') return { dock: 'left' as const, left: 0, right: null, top };
  const left = Math.round(minX + (maxX - minX) * clamp(layout.xRatio, 0, 1));
  return { dock: 'float' as const, left, right: null, top };
}

export function resolveHandleDrop(
  dropLeft: number,
  dropTop: number,
  handleSize: RectSize,
  viewport: RectSize,
  snapThreshold = 36,
): Pick<TrayLayoutState, 'dock' | 'xRatio' | 'yRatio'> {
  const { minX, maxX, minY, maxY } = handleBounds(handleSize, viewport);
  const clampedTop = clamp(dropTop, minY, maxY);
  const yRatio = maxY > minY ? (clampedTop - minY) / (maxY - minY) : defaultTrayLayout.yRatio;
  if (dropLeft <= snapThreshold) {
    return { dock: 'left', xRatio: 0, yRatio };
  }
  if (viewport.width - (dropLeft + handleSize.width) <= snapThreshold) {
    return { dock: 'right', xRatio: 1, yRatio };
  }
  const clampedLeft = clamp(dropLeft, minX, maxX);
  const xRatio = maxX > minX ? (clampedLeft - minX) / (maxX - minX) : 0.5;
  return { dock: 'float', xRatio, yRatio };
}

export function computePanelCoords(
  layout: TrayLayoutState,
  handleRect: BoxRect,
  panelSize: RectSize,
  viewport: RectSize,
): { left: number; top: number; side: 'left' | 'right' } {
  const maxLeft = Math.max(PANEL_MARGIN, viewport.width - panelSize.width - PANEL_MARGIN);
  const maxTop = Math.max(PANEL_MARGIN, viewport.height - panelSize.height - PANEL_MARGIN);
  if (layout.panelPos) {
    const left = Math.round(PANEL_MARGIN + (maxLeft - PANEL_MARGIN) * clamp(layout.panelPos.xRatio, 0, 1));
    const top = Math.round(PANEL_MARGIN + (maxTop - PANEL_MARGIN) * clamp(layout.panelPos.yRatio, 0, 1));
    return { left, top, side: left + panelSize.width / 2 < viewport.width / 2 ? 'left' : 'right' };
  }
  const spaceLeft = handleRect.left - PANEL_HANDLE_GAP - PANEL_MARGIN;
  const spaceRight = viewport.width - handleRect.right - PANEL_HANDLE_GAP - PANEL_MARGIN;
  let preferLeft: boolean;
  if (layout.dock === 'right') preferLeft = true;
  else if (layout.dock === 'left') preferLeft = false;
  else preferLeft = spaceLeft >= spaceRight;

  let left: number;
  let top = clamp(handleRect.top - 28, Math.min(PANEL_TOP_MIN, maxTop), maxTop);
  if (preferLeft && spaceLeft >= panelSize.width) {
    left = handleRect.left - panelSize.width - PANEL_HANDLE_GAP;
  } else if (!preferLeft && spaceRight >= panelSize.width) {
    left = handleRect.right + PANEL_HANDLE_GAP;
  } else if (spaceLeft >= panelSize.width) {
    left = handleRect.left - panelSize.width - PANEL_HANDLE_GAP;
  } else if (spaceRight >= panelSize.width) {
    left = handleRect.right + PANEL_HANDLE_GAP;
  } else {
    left = clamp(
      preferLeft ? viewport.width - panelSize.width - PANEL_MARGIN : PANEL_MARGIN,
      PANEL_MARGIN,
      maxLeft,
    );
    const spaceBelow = viewport.height - handleRect.bottom - PANEL_HANDLE_GAP - PANEL_MARGIN;
    const spaceAbove = handleRect.top - PANEL_HANDLE_GAP - PANEL_TOP_MIN;
    if (spaceBelow >= panelSize.height) top = handleRect.bottom + PANEL_HANDLE_GAP;
    else if (spaceAbove >= panelSize.height) top = handleRect.top - panelSize.height - PANEL_HANDLE_GAP;
  }
  left = Math.round(clamp(left, PANEL_MARGIN, maxLeft));
  top = Math.round(clamp(top, Math.min(PANEL_TOP_MIN, maxTop), maxTop));
  const side: 'left' | 'right' = layout.dock === 'left' || (layout.dock === 'float' && !preferLeft) ? 'left' : 'right';
  return { left, top, side };
}

export function normalizePanelPos(left: number, top: number, panelSize: RectSize, viewport: RectSize): TrayPanelOffset {
  const maxLeft = Math.max(PANEL_MARGIN, viewport.width - panelSize.width - PANEL_MARGIN);
  const maxTop = Math.max(PANEL_MARGIN, viewport.height - panelSize.height - PANEL_MARGIN);
  const clampedLeft = clamp(left, PANEL_MARGIN, maxLeft);
  const clampedTop = clamp(top, PANEL_MARGIN, maxTop);
  return {
    xRatio: maxLeft > PANEL_MARGIN ? (clampedLeft - PANEL_MARGIN) / (maxLeft - PANEL_MARGIN) : 0.5,
    yRatio: maxTop > PANEL_MARGIN ? (clampedTop - PANEL_MARGIN) / (maxTop - PANEL_MARGIN) : 0.2,
  };
}

export function isCustomTrayLayout(layout: TrayLayoutState) {
  return layout.dock !== defaultTrayLayout.dock
    || Math.abs(layout.yRatio - defaultTrayLayout.yRatio) > 0.03
    || layout.panelPos !== null;
}
