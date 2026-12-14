import type {
  CameraArchiveDateEntry,
  CameraArchiveEvent,
  CameraArchiveSegment,
  CameraArchiveSnapshot,
} from '../data/camera-types';
import { element } from '../scripts/render-record';

const ARCHIVE_ENDPOINT = '/studio/camera-archive.json';
const RECORDING_ENDPOINT = '/studio/camera-recording';
const PLAY_SPEEDS = [0.5, 1, 2, 4, 8] as const;
const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

type ZoomMode = 'all' | 'day' | 'hour';
type EventScope = 'all' | 'day';

interface FetchTarget {
  mode: 'latest' | 'first' | 'sec' | 'event' | 'keep';
  sec?: number;
  event?: CameraArchiveEvent;
  autoplay?: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatSec(sec: number): string {
  const clamped = Math.max(0, Math.min(86_399, Math.floor(sec)));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function formatDurationZh(totalSec: number): string {
  if (totalSec <= 0) return '0 秒';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

function formatDurationCompact(totalSec: number): string {
  if (totalSec <= 0) return '0m';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h${pad2(m)}m`;
  return `${Math.max(1, m)}m`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function formatShortDate(date: string): string {
  return date.length === 10 ? date.slice(5) : date;
}

function formatDateTag(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const yd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = `${yd.getFullYear()}-${pad2(yd.getMonth() + 1)}-${pad2(yd.getDate())}`;
  if (date === today) return '今天';
  if (date === yesterday) return '昨天';
  return WEEKDAY_ZH[d.getDay()];
}

function recordingUrl(deviceId: string, date: string, file: string, download = false): string {
  const q = new URLSearchParams({ device: deviceId, date, file });
  if (download) q.set('download', '1');
  return `${RECORDING_ENDPOINT}?${q.toString()}`;
}

function findSegmentIndexForSec(segments: readonly CameraArchiveSegment[], targetSec: number): { index: number; offsetSec: number; snapped: boolean } {
  if (segments.length === 0) return { index: -1, offsetSec: 0, snapped: false };
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (targetSec >= seg.startSec && targetSec < seg.endSec) {
      return { index: i, offsetSec: Math.max(0, targetSec - seg.startSec), snapped: false };
    }
  }
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const dist = targetSec < seg.startSec ? seg.startSec - targetSec : targetSec - seg.endSec;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return { index: bestIdx, offsetSec: 0, snapped: true };
}

function eventKey(ev: Pick<CameraArchiveEvent, 'date' | 'id'>): string {
  return `${ev.date}#${ev.id}`;
}

export function mountCameraPlayback(container: HTMLElement): () => void {
  const ac = new AbortController();
  container.replaceChildren();

  let archive: CameraArchiveSnapshot | null = null;
  let selectedDeviceId = '';
  let selectedDate = '';
  let currentIndex = -1;
  let currentSecOfDay = 0;
  let activePlayer: 0 | 1 = 0;
  let preloadedIndex = -1;
  let isPlaying = false;
  let speedIndex = 1; // 1x
  let zoomMode: ZoomMode = 'all';
  let userPickedZoom = false;
  let eventScope: EventScope = 'all';
  let activeHour = 0;
  let selectedEventKey = '';
  let previewEventKey = '';
  let policyOpen = false;
  let policyBusy = false;
  let loadToken = 0;
  let fetchToken = 0;

  const root = element('div', 'cam-playback');
  container.append(root);

  // 1. Header filter + multi-day visual selector + archive quota bar
  const topCard = element('section', 'cam-card cam-pb-header');
  const filterRow = element('div', 'cam-pb-filter-row');
  const filterLeft = element('div', 'cam-pb-controls');
  const deviceSelect = document.createElement('select');
  deviceSelect.className = 'cam-select';
  deviceSelect.setAttribute('aria-label', '选择摄像头');
  const prevDayBtn = element('button', 'cam-button cam-button-xs', '← 前一天');
  prevDayBtn.type = 'button';
  const dateSelect = document.createElement('select');
  dateSelect.className = 'cam-select';
  dateSelect.setAttribute('aria-label', '选择日期');
  const nextDayBtn = element('button', 'cam-button cam-button-xs', '后一天 →');
  nextDayBtn.type = 'button';
  const refreshBtn = element('button', 'cam-button cam-button-xs', '刷新索引');
  refreshBtn.type = 'button';
  const policyToggleBtn = element('button', 'cam-button cam-button-xs', '存储策略');
  policyToggleBtn.type = 'button';
  policyToggleBtn.setAttribute('aria-expanded', 'false');
  const latestBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '跳到最新录像');
  latestBtn.type = 'button';
  filterLeft.append(deviceSelect, prevDayBtn, dateSelect, nextDayBtn, refreshBtn, policyToggleBtn, latestBtn);

  const quotaGroup = element('div', 'cam-status-group');
  const modeChip = element('span', 'cam-chip', '录像模式：—');
  const rangeChip = element('span', 'cam-chip', '录像范围：—');
  const eventsChip = element('span', 'cam-chip', '检测事件：0 条');
  const quotaChip = element('span', 'cam-chip', '存储策略：—');
  quotaGroup.append(modeChip, rangeChip, eventsChip, quotaChip);
  filterRow.append(filterLeft, quotaGroup);

  // Collapsible inline retention policy editor
  const policyDrawer = element('div', 'cam-pb-policy-drawer');
  policyDrawer.hidden = true;
  const policyHead = element('div', 'cam-pb-policy-head');
  const policyTitle = element('strong', '', '循环录像存储策略（Yawcam Ai Global Cleaner）');
  const policyPresets = element('div', 'cam-pb-controls');
  const presetDefs = [
    { days: 3, label: '3 天循环' },
    { days: 7, label: '7 天循环 (推荐)' },
    { days: 14, label: '14 天循环' },
    { days: 30, label: '30 天循环' },
  ] as const;

  const useDaysCheck = document.createElement('input');
  useDaysCheck.type = 'checkbox';
  const daysInput = document.createElement('input');
  daysInput.type = 'number';
  daysInput.className = 'cam-input cam-pb-num-input';
  daysInput.min = '1';
  daysInput.max = '365';
  daysInput.step = '1';

  const useSizeCheck = document.createElement('input');
  useSizeCheck.type = 'checkbox';
  const sizeInput = document.createElement('input');
  sizeInput.type = 'number';
  sizeInput.className = 'cam-input cam-pb-num-input';
  sizeInput.min = '5';
  sizeInput.max = '4000';
  sizeInput.step = '5';

  const deleteEvCheck = document.createElement('input');
  deleteEvCheck.type = 'checkbox';

  const policyEstimateEl = element('p', 'cam-sub-text', '');
  const policySaveBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '保存并重启录像生效');
  policySaveBtn.type = 'button';
  const policyCloseBtn = element('button', 'cam-button cam-button-xs', '收起');
  policyCloseBtn.type = 'button';

  const updatePolicyEstimate = () => {
    const days = Math.max(1, Math.round(Number(daysInput.value) || 7));
    const sizeGb = Math.max(5, Math.round(Number(sizeInput.value) || 150));
    const dailyGb = archive && archive.estimatedDailyBytes > 0
      ? archive.estimatedDailyBytes / (1024 ** 3)
      : 20;
    const estGb = Math.ceil(dailyGb * days);
    const freeGb = archive?.diskFreeBytes != null ? (archive.diskFreeBytes / (1024 ** 3)).toFixed(1) : null;
    const availGb = archive?.diskFreeBytes != null
      ? ((archive.diskFreeBytes + (archive.usedStorageBytes || 0)) / (1024 ** 3)).toFixed(0)
      : null;
    const parts = [
      `按当前连续录像约 ${dailyGb.toFixed(1)} GB/天估算，${days} 天约需 ${estGb} GB`,
    ];
    if (freeGb !== null && availGb !== null) {
      parts.push(`所在磁盘当前剩余 ${freeGb} GB（含现有录像可支配约 ${availGb} GB）`);
    }
    if (useDaysCheck.checked && useSizeCheck.checked && sizeGb < estGb) {
      parts.push(`提示：当前容量上限 ${sizeGb} GB 小于 ${days} 天预估占用，将按容量上限优先循环覆盖`);
    }
    policyEstimateEl.textContent = `${parts.join(' · ')}。`;
  };

  for (const preset of presetDefs) {
    const btn = element('button', 'cam-button cam-button-xs', preset.label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      useDaysCheck.checked = true;
      daysInput.value = String(preset.days);
      const dailyGb = archive && archive.estimatedDailyBytes > 0
        ? archive.estimatedDailyBytes / (1024 ** 3)
        : 20;
      const neededGb = Math.ceil((dailyGb * preset.days) / 10) * 10 + 10;
      const maxSafeGb = archive?.diskFreeBytes != null
        ? Math.max(50, Math.floor(((archive.diskFreeBytes + archive.usedStorageBytes) / (1024 ** 3) - 45) / 10) * 10)
        : 200;
      useSizeCheck.checked = true;
      sizeInput.value = String(Math.max(30, Math.min(neededGb, maxSafeGb)));
      updatePolicyEstimate();
    });
    policyPresets.append(btn);
  }
  policyHead.append(policyTitle, policyPresets);

  const policyFormRow = element('div', 'cam-pb-policy-row');
  const daysField = element('label', 'cam-pb-check-field');
  daysField.append(useDaysCheck, document.createTextNode('按天数保留'), daysInput, document.createTextNode('天'));
  const sizeField = element('label', 'cam-pb-check-field');
  sizeField.append(useSizeCheck, document.createTextNode('容量安全上限'), sizeInput, document.createTextNode('GB'));
  const evField = element('label', 'cam-pb-check-field');
  evField.append(deleteEvCheck, document.createTextNode('清理过期录像时同步清理关联事件'));
  const policyActions = element('div', 'cam-pb-controls');
  policyActions.append(policySaveBtn, policyCloseBtn);
  policyFormRow.append(daysField, sizeField, evField, policyActions);
  policyDrawer.append(policyHead, policyFormRow, policyEstimateEl);

  const dateStripWrap = element('div', 'cam-pb-date-strip-wrap');
  const dateStrip = element('div', 'cam-pb-date-strip');
  dateStrip.setAttribute('role', 'list');
  dateStrip.setAttribute('aria-label', '全部可回放日期');
  dateStripWrap.append(dateStrip);

  const feedbackEl = element('p', 'cam-message', '正在扫描本地多日连续录像索引…');
  topCard.append(filterRow, policyDrawer, dateStripWrap, feedbackEl);

  // 2. Cinema stage with dual video buffers
  const playerCard = element('section', 'cam-card cam-pb-stage-card');
  const stage = element('div', 'cam-pb-stage');

  const createVideo = () => {
    const v = document.createElement('video');
    v.className = 'cam-pb-video';
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    return v;
  };
  const videos: [HTMLVideoElement, HTMLVideoElement] = [createVideo(), createVideo()];
  videos[0].dataset.active = 'true';
  videos[1].dataset.active = 'false';

  const hud = element('div', 'cam-pb-hud');
  const hudTime = element('strong', 'cam-mono', '--:--:--');
  const hudMeta = element('span', 'cam-pb-hud-meta', '待加载录像');
  hud.append(hudTime, hudMeta);

  const emptyOverlay = element('div', 'cam-pb-empty', '正在加载连续录像…');
  stage.append(videos[0], videos[1], hud, emptyOverlay);

  // Transport controls bar
  const transport = element('div', 'cam-pb-transport');
  const transportLeft = element('div', 'cam-pb-controls');
  const prevEventBtn = element('button', 'cam-button cam-button-xs', '上一事件');
  const backMinBtn = element('button', 'cam-button cam-button-xs', '-1分');
  const back10Btn = element('button', 'cam-button cam-button-xs', '-10秒');
  const playPauseBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '播放');
  const fwd10Btn = element('button', 'cam-button cam-button-xs', '+10秒');
  const fwdMinBtn = element('button', 'cam-button cam-button-xs', '+1分');
  const nextEventBtn = element('button', 'cam-button cam-button-xs', '下一事件');
  for (const b of [prevEventBtn, backMinBtn, back10Btn, playPauseBtn, fwd10Btn, fwdMinBtn, nextEventBtn]) b.type = 'button';
  transportLeft.append(prevEventBtn, backMinBtn, back10Btn, playPauseBtn, fwd10Btn, fwdMinBtn, nextEventBtn);

  const speedGroup = element('div', 'cam-seg-group');
  const speedBtns: HTMLButtonElement[] = PLAY_SPEEDS.map((spd, idx) => {
    const btn = element('button', 'cam-seg-btn', `${spd}x`);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(idx === speedIndex));
    btn.addEventListener('click', () => {
      speedIndex = idx;
      const rate = PLAY_SPEEDS[speedIndex];
      videos[0].playbackRate = rate;
      videos[1].playbackRate = rate;
      syncSpeedButtons();
      updateHud();
    });
    speedGroup.append(btn);
    return btn;
  });

  const transportRight = element('div', 'cam-pb-controls');
  const muteBtn = element('button', 'cam-button cam-button-xs', '静音中');
  muteBtn.type = 'button';
  const fullBtn = element('button', 'cam-button cam-button-xs', '全屏');
  fullBtn.type = 'button';
  const downloadLink = element('a', 'cam-button cam-button-xs', '下载当前片段');
  downloadLink.href = '#';
  transportRight.append(muteBtn, fullBtn, downloadLink);
  transport.append(transportLeft, speedGroup, transportRight);

  // 3. Interactive Multi-Day / Single-Day / 1-Hour Event-Annotated Timeline Scrubber
  const timelineWrap = element('div', 'cam-pb-timeline-wrap');
  const timelineHead = element('div', 'cam-pb-timeline-head');
  const timelineTitle = element('div', 'cam-pb-timeline-title');
  const timelineReadout = element('strong', 'cam-mono', '当前位置：---- --:--:--');
  const timelineClipMeta = element('span', 'cam-sub-text', '');
  timelineTitle.append(timelineReadout, timelineClipMeta);

  const zoomWrap = element('div', 'cam-pb-controls');
  const legend = element('div', 'cam-pb-legend');
  const legRec = element('span', 'cam-pb-legend-item');
  legRec.append(element('i', 'cam-pb-dot cam-pb-dot-rec'), document.createTextNode('连续录像'));
  const legEv = element('span', 'cam-pb-legend-item');
  legEv.append(element('i', 'cam-pb-dot cam-pb-dot-ev'), document.createTextNode('检测事件'));
  legend.append(legRec, legEv);

  const zoomGroup = element('div', 'cam-seg-group');
  const zoomAllBtn = element('button', 'cam-seg-btn', '全部日期');
  zoomAllBtn.type = 'button';
  const zoomDayBtn = element('button', 'cam-seg-btn', '单日 24h');
  zoomDayBtn.type = 'button';
  const zoomHourBtn = element('button', 'cam-seg-btn', '当前小时');
  zoomHourBtn.type = 'button';
  zoomGroup.append(zoomAllBtn, zoomDayBtn, zoomHourBtn);
  zoomWrap.append(legend, zoomGroup);
  timelineHead.append(timelineTitle, zoomWrap);

  const track = element('div', 'cam-pb-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', '连续录像时间轴');
  const dayBackdropLayer = element('div', 'cam-pb-day-backdrops');
  const spansLayer = element('div', 'cam-pb-spans');
  const eventsLayer = element('div', 'cam-pb-events-layer');
  const ticksLayer = element('div', 'cam-pb-ticks');
  const playheadEl = element('div', 'cam-pb-playhead');
  const hoverTipEl = element('div', 'cam-pb-hover-tip');
  hoverTipEl.hidden = true;
  track.append(dayBackdropLayer, spansLayer, eventsLayer, ticksLayer, playheadEl, hoverTipEl);
  timelineWrap.append(timelineHead, track);

  playerCard.append(stage, transport, timelineWrap);

  // 4. Detected Events Strip (cross-day or selected-day filter + AI snapshot preview)
  const eventsCard = element('section', 'cam-card cam-pb-events-card');
  const eventsHead = element('div', 'cam-top-bar');
  const eventsHeadLeft = element('div', 'cam-pb-controls');
  const eventsTitle = element('h4', '', '检测事件 (0)');
  const eventScopeGroup = element('div', 'cam-seg-group');
  const scopeAllBtn = element('button', 'cam-seg-btn', '全部日期 (0)');
  scopeAllBtn.type = 'button';
  const scopeDayBtn = element('button', 'cam-seg-btn', '仅当日 (0)');
  scopeDayBtn.type = 'button';
  eventScopeGroup.append(scopeAllBtn, scopeDayBtn);
  eventsHeadLeft.append(eventsTitle, eventScopeGroup);
  const eventsHint = element('span', 'cam-sub-text', '点击时间轴红橙标记或事件卡片，自动跨日期跳转并从事件前 5 秒起播');
  eventsHead.append(eventsHeadLeft, eventsHint);
  const snapshotPreview = element('div', 'cam-pb-snapshot-preview');
  snapshotPreview.hidden = true;
  const eventsGrid = element('div', 'cam-pb-events-grid');
  eventsCard.append(eventsHead, snapshotPreview, eventsGrid);

  root.append(topCard, playerCard, eventsCard);

  function setStatus(text: string, tone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral') {
    feedbackEl.textContent = text;
    feedbackEl.dataset.tone = tone;
  }

  function getChronologicalDates(): CameraArchiveDateEntry[] {
    if (!archive || archive.dates.length === 0) return [];
    return [...archive.dates].reverse();
  }

  function effectiveZoomMode(): ZoomMode {
    const count = archive?.dates.length ?? 0;
    if (zoomMode === 'all' && count <= 1) return 'day';
    return zoomMode;
  }

  function getAllEvents(): CameraArchiveEvent[] {
    return archive?.allEvents ?? archive?.events ?? [];
  }

  function syncSpeedButtons() {
    speedBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === speedIndex)));
  }

  function syncZoomButtons() {
    const mode = effectiveZoomMode();
    const dayCount = archive?.dates.length ?? 0;
    zoomAllBtn.hidden = dayCount <= 1;
    zoomAllBtn.textContent = `全部日期 (${dayCount}天)`;
    zoomAllBtn.setAttribute('aria-pressed', String(mode === 'all'));
    zoomDayBtn.textContent = selectedDate ? `单日 ${formatShortDate(selectedDate)}` : '单日 24h';
    zoomDayBtn.setAttribute('aria-pressed', String(mode === 'day'));
    zoomHourBtn.textContent = `${pad2(activeHour)}:00-${pad2((activeHour + 1) % 24)}:00`;
    zoomHourBtn.setAttribute('aria-pressed', String(mode === 'hour'));
  }

  function syncEventScopeButtons() {
    const allCount = getAllEvents().length;
    const dayCount = archive?.events.length ?? 0;
    scopeAllBtn.textContent = `全部日期 (${allCount})`;
    scopeDayBtn.textContent = `仅当日 (${dayCount})`;
    scopeAllBtn.setAttribute('aria-pressed', String(eventScope === 'all'));
    scopeDayBtn.setAttribute('aria-pressed', String(eventScope === 'day'));
  }

  function visibleRange(): { start: number; end: number } {
    if (effectiveZoomMode() === 'hour') {
      const s = activeHour * 3600;
      return { start: s, end: s + 3600 };
    }
    return { start: 0, end: 86_400 };
  }

  function getActiveVideo(): HTMLVideoElement {
    return videos[activePlayer];
  }

  function getStandbyVideo(): HTMLVideoElement {
    return videos[activePlayer === 0 ? 1 : 0];
  }

  function updateHud() {
    const seg = archive?.segments[currentIndex];
    const rate = PLAY_SPEEDS[speedIndex];
    hudTime.textContent = `${selectedDate || '----'} ${formatSec(currentSecOfDay)}`;
    hudMeta.textContent = seg
      ? `${archive?.selectedDeviceName || selectedDeviceId} · ${rate}x · ${seg.file}`
      : '暂无可播放录像片段';
    timelineReadout.textContent = `当前位置：${selectedDate || '----'} ${formatSec(currentSecOfDay)}`;
    timelineClipMeta.textContent = seg
      ? `片段 #${currentIndex + 1}/${archive?.segments.length ?? 0} · ${formatDurationZh(archive?.dayCoveredSeconds ?? 0)} · ${formatBytes(seg.sizeBytes)}`
      : '';
    playPauseBtn.textContent = isPlaying ? '暂停' : '播放';
    muteBtn.textContent = getActiveVideo().muted ? '静音中' : '声音开启';
    if (seg && selectedDeviceId && selectedDate) {
      downloadLink.href = recordingUrl(selectedDeviceId, selectedDate, seg.file, true);
      downloadLink.removeAttribute('aria-disabled');
    } else {
      downloadLink.href = '#';
      downloadLink.setAttribute('aria-disabled', 'true');
    }
  }

  function updatePlayhead() {
    const mode = effectiveZoomMode();
    if (mode === 'all') {
      const chrono = getChronologicalDates();
      const dayIdx = chrono.findIndex((d) => d.date === selectedDate);
      if (dayIdx < 0 || chrono.length === 0) {
        playheadEl.hidden = true;
        return;
      }
      playheadEl.hidden = false;
      const totalSpan = chrono.length * 86_400;
      const pos = dayIdx * 86_400 + Math.max(0, Math.min(86_400, currentSecOfDay));
      const pct = (pos / totalSpan) * 100;
      playheadEl.style.left = `${Math.max(0, Math.min(100, pct))}%`;
      return;
    }

    const { start, end } = visibleRange();
    const span = Math.max(1, end - start);
    if (currentSecOfDay < start || currentSecOfDay > end) {
      playheadEl.hidden = true;
      return;
    }
    playheadEl.hidden = false;
    const pct = ((currentSecOfDay - start) / span) * 100;
    playheadEl.style.left = `${Math.max(0, Math.min(100, pct))}%`;
  }

  function renderTimeline() {
    dayBackdropLayer.replaceChildren();
    spansLayer.replaceChildren();
    eventsLayer.replaceChildren();
    ticksLayer.replaceChildren();
    syncZoomButtons();
    if (!archive) return;

    const mode = effectiveZoomMode();
    if (mode === 'all') {
      const chrono = getChronologicalDates();
      if (chrono.length === 0) {
        updatePlayhead();
        return;
      }
      track.setAttribute('aria-label', `跨 ${chrono.length} 天连续录像时间轴`);
      const totalSpan = chrono.length * 86_400;
      const dayWidthPct = 100 / chrono.length;
      const dayIdxByDate = new Map<string, number>();

      chrono.forEach((d, idx) => {
        dayIdxByDate.set(d.date, idx);
        const col = element('div', 'cam-pb-day-col');
        col.dataset.active = String(d.date === selectedDate);
        col.style.left = `${idx * dayWidthPct}%`;
        col.style.width = `${dayWidthPct}%`;
        dayBackdropLayer.append(col);

        const dateTick = element('span', 'cam-pb-tick cam-pb-tick-date', `${formatShortDate(d.date)} ${formatDateTag(d.date)}`);
        dateTick.style.left = `${(idx + 0.5) * dayWidthPct}%`;
        dateTick.dataset.active = String(d.date === selectedDate);
        ticksLayer.append(dateTick);

        for (const sp of d.spans) {
          const leftPct = ((idx * 86_400 + sp.startSec) / totalSpan) * 100;
          const widthPct = Math.max(0.3, ((sp.endSec - sp.startSec) / totalSpan) * 100);
          const bar = element('div', 'cam-pb-span');
          bar.dataset.selectedDay = String(d.date === selectedDate);
          bar.style.left = `${leftPct}%`;
          bar.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
          bar.title = `${d.date} 连续录像 ${formatSec(sp.startSec)} ~ ${formatSec(sp.endSec)}`;
          spansLayer.append(bar);
        }
      });

      for (const ev of getAllEvents()) {
        const idx = dayIdxByDate.get(ev.date);
        if (idx === undefined) continue;
        const s = idx * 86_400 + ev.startSec;
        const e = idx * 86_400 + Math.max(ev.endSec, ev.startSec + 4);
        const marker = element('button', 'cam-pb-event-marker');
        marker.type = 'button';
        marker.dataset.eventKey = eventKey(ev);
        marker.dataset.active = String(eventKey(ev) === selectedEventKey);
        const leftPct = (s / totalSpan) * 100;
        const widthPct = Math.max(0.45, ((e - s) / totalSpan) * 100);
        marker.style.left = `${leftPct}%`;
        marker.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
        const detLabel = ev.detections.length > 0 ? ` · ${ev.detections.join(', ')}` : '';
        const label = `事件 #${ev.id} · ${ev.date} ${ev.startLabel}（持续 ${ev.durationSec}s${detLabel}）`;
        marker.title = `点击跳至 ${label}`;
        marker.setAttribute('aria-label', label);
        marker.addEventListener('mouseenter', (me) => {
          const rect = track.getBoundingClientRect();
          hoverTipEl.hidden = false;
          hoverTipEl.textContent = `⚡ ${label}`;
          hoverTipEl.style.left = `${Math.max(56, Math.min(rect.width - 56, me.clientX - rect.left))}px`;
        });
        marker.addEventListener('click', (ce) => {
          ce.stopPropagation();
          void jumpToEvent(ev, true);
        });
        eventsLayer.append(marker);
      }
      updatePlayhead();
      return;
    }

    track.setAttribute('aria-label', mode === 'hour' ? '当前小时录像时间轴' : '单日 24 小时录像时间轴');
    const { start, end } = visibleRange();
    const span = Math.max(1, end - start);

    if (mode === 'day') {
      for (let h = 0; h <= 24; h += 2) {
        const tick = element('span', 'cam-pb-tick', `${pad2(h)}:00`);
        tick.style.left = `${(h / 24) * 100}%`;
        ticksLayer.append(tick);
      }
    } else {
      for (let m = 0; m <= 60; m += 10) {
        const label = m === 60 ? `${pad2((activeHour + 1) % 24)}:00` : `${pad2(activeHour)}:${pad2(m)}`;
        const tick = element('span', 'cam-pb-tick', label);
        tick.style.left = `${(m / 60) * 100}%`;
        ticksLayer.append(tick);
      }
    }

    for (const sp of archive.spans) {
      const s = Math.max(start, sp.startSec);
      const e = Math.min(end, sp.endSec);
      if (e <= s) continue;
      const bar = element('div', 'cam-pb-span');
      const leftPct = ((s - start) / span) * 100;
      const widthPct = Math.max(0.35, ((e - s) / span) * 100);
      bar.style.left = `${leftPct}%`;
      bar.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
      bar.title = `连续录像 ${formatSec(sp.startSec)} ~ ${formatSec(sp.endSec)} (${sp.segmentCount} 段)`;
      spansLayer.append(bar);
    }

    for (const ev of archive.events) {
      const s = Math.max(start, ev.startSec);
      const e = Math.min(end, Math.max(ev.endSec, ev.startSec + 4));
      if (e <= start || s >= end) continue;
      const marker = element('button', 'cam-pb-event-marker');
      marker.type = 'button';
      marker.dataset.eventKey = eventKey(ev);
      marker.dataset.active = String(eventKey(ev) === selectedEventKey);
      const leftPct = ((s - start) / span) * 100;
      const widthPct = Math.max(0.55, ((e - s) / span) * 100);
      marker.style.left = `${leftPct}%`;
      marker.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
      const detLabel = ev.detections.length > 0 ? ` · ${ev.detections.join(', ')}` : '';
      const label = `事件 #${ev.id} · ${ev.startLabel}（持续 ${ev.durationSec}s${detLabel}）`;
      marker.title = `点击跳至 ${label}`;
      marker.setAttribute('aria-label', label);
      marker.addEventListener('mouseenter', (me) => {
        const rect = track.getBoundingClientRect();
        hoverTipEl.hidden = false;
        hoverTipEl.textContent = `⚡ ${label}`;
        hoverTipEl.style.left = `${Math.max(48, Math.min(rect.width - 48, me.clientX - rect.left))}px`;
      });
      marker.addEventListener('click', (ce) => {
        ce.stopPropagation();
        void jumpToEvent(ev, true);
      });
      eventsLayer.append(marker);
    }
    updatePlayhead();
  }

  function renderDateStrip() {
    dateStrip.replaceChildren();
    const chrono = getChronologicalDates();
    if (chrono.length === 0) {
      dateStripWrap.hidden = true;
      prevDayBtn.disabled = true;
      nextDayBtn.disabled = true;
      return;
    }

    dateStripWrap.hidden = false;
    const curIdx = chrono.findIndex((d) => d.date === selectedDate);
    prevDayBtn.disabled = curIdx <= 0;
    nextDayBtn.disabled = curIdx < 0 || curIdx >= chrono.length - 1;

    const eventsByDate = new Map<string, CameraArchiveEvent[]>();
    for (const ev of getAllEvents()) {
      const bucket = eventsByDate.get(ev.date);
      if (bucket) bucket.push(ev);
      else eventsByDate.set(ev.date, [ev]);
    }

    for (const d of chrono) {
      const btn = element('button', 'cam-pb-date-pill');
      btn.type = 'button';
      btn.setAttribute('role', 'listitem');
      btn.dataset.active = String(d.date === selectedDate);
      btn.dataset.hasEvents = String(d.eventCount > 0);

      const head = element('div', 'cam-pb-date-pill-head');
      const label = element('strong', 'cam-mono', `${formatShortDate(d.date)}`);
      const tag = element('span', 'cam-pb-date-tag', formatDateTag(d.date));
      head.append(label, tag);
      if (d.eventCount > 0) {
        head.append(element('span', 'cam-pb-date-ev-badge', `${d.eventCount} 事`));
      }

      const miniBar = element('div', 'cam-pb-date-mini-bar');
      for (const sp of d.spans) {
        const segBar = element('span', 'cam-pb-date-mini-span');
        const leftPct = (sp.startSec / 86_400) * 100;
        const widthPct = Math.max(2, ((sp.endSec - sp.startSec) / 86_400) * 100);
        segBar.style.left = `${leftPct}%`;
        segBar.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
        miniBar.append(segBar);
      }
      for (const ev of eventsByDate.get(d.date) ?? []) {
        const dot = element('span', 'cam-pb-date-mini-ev');
        dot.style.left = `${(ev.startSec / 86_400) * 100}%`;
        miniBar.append(dot);
      }

      const meta = element(
        'div',
        'cam-pb-date-pill-meta',
        `${formatDurationCompact(d.coveredSeconds)} · ${d.segmentCount} 段`,
      );

      btn.title = `${d.date} (${formatDateTag(d.date)}) · 录制 ${formatDurationZh(d.coveredSeconds)} · ${d.segmentCount} 段${d.eventCount > 0 ? ` · ${d.eventCount} 条事件` : ''}`;
      btn.append(head, miniBar, meta);
      btn.addEventListener('click', () => {
        if (d.date === selectedDate) return;
        selectedDate = d.date;
        currentIndex = -1;
        void fetchArchive({ mode: 'latest', autoplay: true });
      });
      dateStrip.append(btn);
    }
  }

  function renderEventsPanel() {
    eventsGrid.replaceChildren();
    snapshotPreview.replaceChildren();
    syncEventScopeButtons();

    const allList = getAllEvents();
    const list = eventScope === 'all' ? allList : (archive?.events ?? []);
    eventsTitle.textContent = eventScope === 'all'
      ? `检测事件 · 全部 ${archive?.dates.length ?? 0} 天 (${list.length})`
      : `检测事件 · ${selectedDate || '当日'} (${list.length})`;
    prevEventBtn.disabled = allList.length === 0;
    nextEventBtn.disabled = allList.length === 0;

    if (list.length === 0) {
      snapshotPreview.hidden = true;
      const msg = eventScope === 'day' && allList.length > 0
        ? `${selectedDate} 暂无检测事件，可切换上方「全部日期 (${allList.length})」查看其他日期的触发记录。`
        : '当前录像归档暂无触发的移动 / AI 检测事件；当摄像头检测到目标移动时，事件会自动标注在上方时间轴中。';
      eventsGrid.append(element('div', 'cam-sub-text', msg));
      return;
    }

    const previewEv = previewEventKey ? allList.find((e) => eventKey(e) === previewEventKey) ?? null : null;
    if (previewEv) {
      snapshotPreview.hidden = false;
      const head = element('div', 'cam-top-bar');
      head.append(
        element('strong', 'cam-mono', `AI 检测抓拍 · 事件 #${previewEv.id} · ${previewEv.date} ${previewEv.startLabel}（持续 ${previewEv.durationSec}s）`),
      );
      const acts = element('div', 'cam-pb-controls');
      const playEvBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '从前 5s 播放录像');
      playEvBtn.type = 'button';
      playEvBtn.addEventListener('click', () => { void jumpToEvent(previewEv, true); });
      const closePrevBtn = element('button', 'cam-button cam-button-xs', '收起抓拍');
      closePrevBtn.type = 'button';
      closePrevBtn.addEventListener('click', () => {
        previewEventKey = '';
        renderEventsPanel();
      });
      acts.append(playEvBtn, closePrevBtn);
      head.append(acts);
      const img = document.createElement('img');
      img.className = 'cam-pb-snapshot-img';
      img.src = previewEv.imageUrl;
      img.alt = `事件 #${previewEv.id} AI 检测抓拍`;
      snapshotPreview.append(head, img);
    } else {
      snapshotPreview.hidden = true;
    }

    // Show newest events first for fast review
    for (const ev of [...list].reverse()) {
      const key = eventKey(ev);
      const card = element('article', 'cam-pb-event-card');
      card.dataset.active = String(key === selectedEventKey);
      card.dataset.eventKey = key;

      const thumbBtn = element('button', 'cam-pb-event-thumb');
      thumbBtn.type = 'button';
      thumbBtn.title = `查看事件 #${ev.id} 抓拍大图`;
      const img = document.createElement('img');
      img.src = ev.imageUrl;
      img.alt = `事件 #${ev.id} (${ev.date} ${ev.startLabel})`;
      img.loading = 'lazy';
      const badgeText = eventScope === 'all' ? `${formatShortDate(ev.date)} ${ev.startLabel}` : ev.startLabel;
      const badge = element('span', 'cam-pb-event-time', badgeText);
      thumbBtn.append(img, badge);
      thumbBtn.addEventListener('click', () => {
        previewEventKey = previewEventKey === key ? '' : key;
        renderEventsPanel();
      });

      const body = element('div', 'cam-pb-event-body');
      const rowTop = element('div', 'cam-pb-event-head');
      rowTop.append(
        element('strong', 'cam-mono', `${ev.date} · 事件 #${ev.id}`),
        element('span', 'cam-chip', `持续 ${ev.durationSec}s`),
      );
      const rangeText = element(
        'div',
        'cam-sub-text',
        `${ev.startLabel} ~ ${formatSec(ev.endSec)}${ev.detections.length > 0 ? ` · ${ev.detections.join(', ')}` : ' · AI / 移动检测'}`,
      );

      const actions = element('div', 'cam-pb-controls');
      const playBtn = element('button', 'cam-button cam-button-primary cam-button-xs', ev.date === selectedDate ? '播放回放' : '切日并回放');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => { void jumpToEvent(ev, true); });
      const snapBtn = element('button', 'cam-button cam-button-xs', previewEventKey === key ? '收起抓拍' : '查看抓拍');
      snapBtn.type = 'button';
      snapBtn.addEventListener('click', () => {
        previewEventKey = previewEventKey === key ? '' : key;
        renderEventsPanel();
      });
      actions.append(playBtn, snapBtn);

      body.append(rowTop, rangeText, actions);
      card.append(thumbBtn, body);
      eventsGrid.append(card);
    }
  }

  async function jumpToEvent(ev: CameraArchiveEvent, autoplay = true) {
    selectedEventKey = eventKey(ev);
    const preRollSec = Math.max(0, ev.startSec - 5);
    activeHour = Math.max(0, Math.min(23, Math.floor(ev.startSec / 3600)));

    if (ev.date !== selectedDate) {
      selectedDate = ev.date;
      currentIndex = -1;
      setStatus(`正在切换至 ${ev.date} 并定位事件 #${ev.id}（${ev.startLabel}）…`, 'neutral');
      await fetchArchive({ mode: 'event', event: ev, sec: preRollSec, autoplay });
      return;
    }

    renderTimeline();
    renderEventsPanel();
    seekToSec(preRollSec, autoplay);
    setStatus(`已定位到 ${ev.date} 事件 #${ev.id}（${ev.startLabel} · 持续 ${ev.durationSec}s，已提前 5 秒起播）`, 'ok');
  }

  function preloadNext(idx: number) {
    if (!archive || idx < 0 || idx >= archive.segments.length) {
      preloadedIndex = -1;
      return;
    }
    const seg = archive.segments[idx];
    const standby = getStandbyVideo();
    const url = recordingUrl(selectedDeviceId, selectedDate, seg.file);
    if (preloadedIndex === idx && standby.dataset.url === url) return;
    preloadedIndex = idx;
    standby.dataset.url = url;
    standby.src = url;
    standby.playbackRate = PLAY_SPEEDS[speedIndex];
    standby.load();
  }

  async function playSegmentIndex(index: number, offsetSec = 0, autoplay = true) {
    if (!archive || index < 0 || index >= archive.segments.length) return;
    const seg = archive.segments[index];
    const token = ++loadToken;
    currentIndex = index;
    currentSecOfDay = seg.startSec + Math.max(0, Math.min(seg.durationSec, offsetSec));
    const segHour = Math.max(0, Math.min(23, Math.floor(seg.startSec / 3600)));
    const hourChanged = segHour !== activeHour;
    activeHour = segHour;
    emptyOverlay.hidden = true;

    const url = recordingUrl(selectedDeviceId, selectedDate, seg.file);
    const rate = PLAY_SPEEDS[speedIndex];
    const standby = getStandbyVideo();

    // Instant swap if standby already preloaded this exact segment
    if (preloadedIndex === index && standby.dataset.url === url && standby.readyState >= 2) {
      const prev = getActiveVideo();
      prev.pause();
      prev.dataset.active = 'false';
      activePlayer = activePlayer === 0 ? 1 : 0;
      const cur = getActiveVideo();
      cur.dataset.active = 'true';
      cur.muted = prev.muted;
      cur.playbackRate = rate;
      try { cur.currentTime = offsetSec > 0.05 ? offsetSec : 0; } catch { /* ignore */ }
      preloadedIndex = -1;
      if (autoplay) {
        try {
          await cur.play();
          isPlaying = true;
        } catch {
          isPlaying = false;
        }
      } else {
        cur.pause();
        isPlaying = false;
      }
      updateHud();
      updatePlayhead();
      if (hourChanged) renderTimeline();
      preloadNext(index + 1);
      return;
    }

    const cur = getActiveVideo();
    cur.pause();
    cur.dataset.url = url;
    cur.playbackRate = rate;
    setStatus(`正在加载片段 ${selectedDate} ${seg.startLabel}（${seg.file}）…`, 'neutral');

    await new Promise<void>((resolveLoad) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        cur.removeEventListener('loadeddata', onLoaded);
        cur.removeEventListener('error', onErr);
        resolveLoad();
      };
      const onLoaded = () => {
        if (token !== loadToken) { done(); return; }
        if (offsetSec > 0.05 && Number.isFinite(cur.duration) && offsetSec < cur.duration) {
          try { cur.currentTime = offsetSec; } catch { /* ignore */ }
        }
        setStatus(`正在回放 ${selectedDate} ${seg.startLabel} · VP9 色域无损修复已启用`, 'ok');
        done();
      };
      const onErr = () => {
        if (token !== loadToken) { done(); return; }
        setStatus(`片段 ${seg.file} 加载或解码失败，请切换相邻片段重试。`, 'error');
        done();
      };
      cur.addEventListener('loadeddata', onLoaded, { once: true });
      cur.addEventListener('error', onErr, { once: true });
      cur.src = url;
      cur.load();
    });

    if (token !== loadToken || ac.signal.aborted) return;
    cur.playbackRate = rate;
    if (autoplay) {
      try {
        await cur.play();
        isPlaying = true;
      } catch {
        isPlaying = false;
        setStatus(`已就绪 ${selectedDate} ${seg.startLabel}，点击「播放」开始回放。`, 'neutral');
      }
    } else {
      isPlaying = false;
    }

    updateHud();
    updatePlayhead();
    if (hourChanged) renderTimeline();
    preloadNext(index + 1);
  }

  function seekToSec(targetSec: number, autoplay = true) {
    if (!archive || archive.segments.length === 0) return;
    const hit = findSegmentIndexForSec(archive.segments, targetSec);
    if (hit.index < 0) return;
    if (hit.snapped) {
      const seg = archive.segments[hit.index];
      setStatus(`${selectedDate} 该时刻无录像，已自动吸附到最近录像 ${seg.startLabel}。`, 'warn');
    }
    void playSegmentIndex(hit.index, hit.offsetSec, autoplay);
  }

  // Bind playback events to both video buffers (including seamless cross-midnight advance!)
  videos.forEach((v, idx) => {
    v.addEventListener('timeupdate', () => {
      if (idx !== activePlayer || !archive) return;
      const seg = archive.segments[currentIndex];
      if (!seg) return;
      currentSecOfDay = seg.startSec + (Number.isFinite(v.currentTime) ? v.currentTime : 0);
      updateHud();
      updatePlayhead();
    });
    v.addEventListener('ended', () => {
      if (idx !== activePlayer || !archive) return;
      if (currentIndex + 1 < archive.segments.length) {
        void playSegmentIndex(currentIndex + 1, 0, true);
        return;
      }
      // Cross midnight seamlessly to next available recorded day if one exists
      const chrono = getChronologicalDates();
      const curDayIdx = chrono.findIndex((d) => d.date === selectedDate);
      if (curDayIdx >= 0 && curDayIdx + 1 < chrono.length) {
        const nextDate = chrono[curDayIdx + 1].date;
        selectedDate = nextDate;
        currentIndex = -1;
        setStatus(`已跨日衔接至 ${nextDate} 继续连续回放…`, 'ok');
        void fetchArchive({ mode: 'first', autoplay: true });
        return;
      }
      isPlaying = false;
      updateHud();
      setStatus('已播放至全部连续录像末尾。', 'ok');
    });
    v.addEventListener('play', () => {
      if (idx === activePlayer) {
        isPlaying = true;
        updateHud();
      }
    });
    v.addEventListener('pause', () => {
      if (idx === activePlayer && !v.ended) {
        isPlaying = false;
        updateHud();
      }
    });
    v.addEventListener('error', () => {
      if (idx === activePlayer && v.getAttribute('src')) {
        isPlaying = false;
        updateHud();
        setStatus(`视频解码异常 (code=${v.error?.code ?? 'unknown'})，请尝试刷新索引或切换片段。`, 'error');
      }
    });
  });

  // Timeline click/hover scrubbing (supports both multi-day and single-day/hour modes)
  function pointFromPointer(ev: MouseEvent): { date: string; sec: number } | null {
    const rect = track.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0;
    if (effectiveZoomMode() === 'all') {
      const chrono = getChronologicalDates();
      if (chrono.length === 0) return null;
      const totalPos = Math.min(chrono.length * 86_400 - 1, Math.floor(ratio * chrono.length * 86_400));
      const dayIdx = Math.min(chrono.length - 1, Math.floor(totalPos / 86_400));
      const sec = totalPos - dayIdx * 86_400;
      return { date: chrono[dayIdx].date, sec };
    }
    const { start, end } = visibleRange();
    return { date: selectedDate, sec: Math.floor(start + ratio * (end - start)) };
  }

  track.addEventListener('mousemove', (ev) => {
    const pt = pointFromPointer(ev);
    if (!pt) return;
    const rect = track.getBoundingClientRect();
    hoverTipEl.hidden = false;
    hoverTipEl.textContent = effectiveZoomMode() === 'all'
      ? `${pt.date} ${formatSec(pt.sec)}`
      : formatSec(pt.sec);
    hoverTipEl.style.left = `${Math.max(40, Math.min(rect.width - 40, ev.clientX - rect.left))}px`;
  });
  track.addEventListener('mouseleave', () => {
    hoverTipEl.hidden = true;
  });
  track.addEventListener('click', (ev) => {
    const pt = pointFromPointer(ev);
    if (!pt) return;
    if (pt.date && pt.date !== selectedDate) {
      selectedDate = pt.date;
      currentIndex = -1;
      setStatus(`正在切换至 ${pt.date} ${formatSec(pt.sec)}…`, 'neutral');
      void fetchArchive({ mode: 'sec', sec: pt.sec, autoplay: true });
      return;
    }
    seekToSec(pt.sec, true);
  });

  // Transport button handlers
  playPauseBtn.addEventListener('click', () => {
    const cur = getActiveVideo();
    if (!archive || archive.segments.length === 0) return;
    if (currentIndex < 0) {
      void playSegmentIndex(archive.segments.length - 1, 0, true);
      return;
    }
    if (cur.paused) {
      void cur.play().catch(() => {});
    } else {
      cur.pause();
    }
  });

  function compareEventPosition(ev: CameraArchiveEvent, date: string, sec: number): number {
    if (ev.date !== date) return ev.date.localeCompare(date);
    return ev.startSec - sec;
  }

  prevEventBtn.addEventListener('click', () => {
    const list = getAllEvents();
    if (list.length === 0) return;
    let target: CameraArchiveEvent | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const ev = list[i];
      if (compareEventPosition(ev, selectedDate, currentSecOfDay - 2) < 0 && eventKey(ev) !== selectedEventKey) {
        target = ev;
        break;
      }
    }
    if (!target) {
      const curIdx = list.findIndex((e) => eventKey(e) === selectedEventKey);
      target = curIdx > 0 ? list[curIdx - 1] : list[list.length - 1];
    }
    void jumpToEvent(target, true);
  });
  nextEventBtn.addEventListener('click', () => {
    const list = getAllEvents();
    if (list.length === 0) return;
    let target: CameraArchiveEvent | null = null;
    for (let i = 0; i < list.length; i++) {
      const ev = list[i];
      if (compareEventPosition(ev, selectedDate, currentSecOfDay + 2) > 0 && eventKey(ev) !== selectedEventKey) {
        target = ev;
        break;
      }
    }
    if (!target) {
      const curIdx = list.findIndex((e) => eventKey(e) === selectedEventKey);
      target = curIdx >= 0 && curIdx + 1 < list.length ? list[curIdx + 1] : list[0];
    }
    void jumpToEvent(target, true);
  });

  back10Btn.addEventListener('click', () => seekToSec(Math.max(0, currentSecOfDay - 10), true));
  fwd10Btn.addEventListener('click', () => seekToSec(Math.min(86_399, currentSecOfDay + 10), true));
  backMinBtn.addEventListener('click', () => seekToSec(Math.max(0, currentSecOfDay - 60), true));
  fwdMinBtn.addEventListener('click', () => seekToSec(Math.min(86_399, currentSecOfDay + 60), true));
  muteBtn.addEventListener('click', () => {
    const nextMuted = !getActiveVideo().muted;
    videos[0].muted = nextMuted;
    videos[1].muted = nextMuted;
    updateHud();
  });
  fullBtn.addEventListener('click', () => {
    if (document.fullscreenElement === stage) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void stage.requestFullscreen?.().catch(() => {});
    }
  });

  zoomAllBtn.addEventListener('click', () => {
    userPickedZoom = true;
    zoomMode = 'all';
    renderTimeline();
  });
  zoomDayBtn.addEventListener('click', () => {
    userPickedZoom = true;
    zoomMode = 'day';
    renderTimeline();
  });
  zoomHourBtn.addEventListener('click', () => {
    userPickedZoom = true;
    zoomMode = 'hour';
    renderTimeline();
  });

  scopeAllBtn.addEventListener('click', () => {
    eventScope = 'all';
    renderEventsPanel();
  });
  scopeDayBtn.addEventListener('click', () => {
    eventScope = 'day';
    renderEventsPanel();
  });

  deviceSelect.addEventListener('change', () => {
    selectedDeviceId = deviceSelect.value;
    selectedDate = '';
    currentIndex = -1;
    void fetchArchive({ mode: 'latest', autoplay: true });
  });
  dateSelect.addEventListener('change', () => {
    selectedDate = dateSelect.value;
    currentIndex = -1;
    void fetchArchive({ mode: 'latest', autoplay: true });
  });
  prevDayBtn.addEventListener('click', () => {
    const chrono = getChronologicalDates();
    const curIdx = chrono.findIndex((d) => d.date === selectedDate);
    if (curIdx > 0) {
      selectedDate = chrono[curIdx - 1].date;
      currentIndex = -1;
      void fetchArchive({ mode: 'latest', autoplay: true });
    }
  });
  nextDayBtn.addEventListener('click', () => {
    const chrono = getChronologicalDates();
    const curIdx = chrono.findIndex((d) => d.date === selectedDate);
    if (curIdx >= 0 && curIdx + 1 < chrono.length) {
      selectedDate = chrono[curIdx + 1].date;
      currentIndex = -1;
      void fetchArchive({ mode: 'latest', autoplay: true });
    }
  });
  refreshBtn.addEventListener('click', () => {
    void fetchArchive({ mode: 'keep' });
  });
  const syncPolicyDrawerFields = () => {
    const pol = archive?.retentionPolicy;
    if (!pol) return;
    useDaysCheck.checked = pol.useMaxVideoDays;
    daysInput.value = String(pol.maxVideoDays);
    useSizeCheck.checked = pol.useMaxVideoSize;
    sizeInput.value = String(pol.maxVideoSizeGb);
    deleteEvCheck.checked = pol.deleteRelatedEvent;
    updatePolicyEstimate();
  };
  policyToggleBtn.addEventListener('click', () => {
    policyOpen = !policyOpen;
    policyDrawer.hidden = !policyOpen;
    policyToggleBtn.setAttribute('aria-expanded', String(policyOpen));
    if (policyOpen) syncPolicyDrawerFields();
  });
  policyCloseBtn.addEventListener('click', () => {
    policyOpen = false;
    policyDrawer.hidden = true;
    policyToggleBtn.setAttribute('aria-expanded', 'false');
  });
  for (const el of [useDaysCheck, daysInput, useSizeCheck, sizeInput]) {
    el.addEventListener('input', updatePolicyEstimate);
    el.addEventListener('change', updatePolicyEstimate);
  }
  policySaveBtn.addEventListener('click', async () => {
    if (policyBusy) return;
    policyBusy = true;
    policySaveBtn.disabled = true;
    policySaveBtn.textContent = '正在保存并重启…';
    setStatus('正在写入存储策略并安全重启 Yawcam Ai 使新策略立即生效…', 'neutral');
    try {
      const res = await fetch(ARCHIVE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update-retention',
          useMaxVideoDays: useDaysCheck.checked,
          maxVideoDays: Number(daysInput.value),
          useMaxVideoSize: useSizeCheck.checked,
          maxVideoSizeGb: Number(sizeInput.value),
          deleteRelatedEvent: deleteEvCheck.checked,
          restartService: true,
          deviceId: selectedDeviceId,
          date: selectedDate,
        }),
        signal: ac.signal,
      });
      const data = await res.json().catch(() => ({})) as { archive?: CameraArchiveSnapshot; message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || '更新存储策略失败。');
      if (data.archive) {
        archive = data.archive;
        renderArchiveMeta();
        renderDateStrip();
        renderTimeline();
        renderEventsPanel();
        syncPolicyDrawerFields();
      }
      setStatus(data.message || '存储策略已更新。', 'ok');
    } catch (error) {
      if (!ac.signal.aborted) {
        setStatus(error instanceof Error ? error.message : '更新存储策略失败。', 'error');
      }
    } finally {
      policyBusy = false;
      policySaveBtn.disabled = false;
      policySaveBtn.textContent = '保存并重启录像生效';
    }
  });
  latestBtn.addEventListener('click', () => {
    const newestDate = archive?.dates[0]?.date ?? '';
    if (newestDate && newestDate !== selectedDate) {
      selectedDate = newestDate;
      currentIndex = -1;
      void fetchArchive({ mode: 'latest', autoplay: true });
      return;
    }
    if (archive && archive.segments.length > 0) {
      void playSegmentIndex(archive.segments.length - 1, 0, true);
    }
  });

  function renderArchiveMeta() {
    if (!archive) return;

    deviceSelect.replaceChildren();
    if (archive.devices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '未检测到录像设备';
      deviceSelect.append(opt);
    } else {
      for (const dev of archive.devices) {
        const opt = document.createElement('option');
        opt.value = dev.id;
        opt.textContent = `${dev.name}${dev.resolution ? ` (${dev.resolution})` : ''}`;
        opt.selected = dev.id === archive.selectedDeviceId;
        deviceSelect.append(opt);
      }
    }

    dateSelect.replaceChildren();
    if (archive.dates.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无录像日期';
      dateSelect.append(opt);
    } else {
      for (const d of archive.dates) {
        const opt = document.createElement('option');
        opt.value = d.date;
        const evSuffix = d.eventCount > 0 ? ` · ${d.eventCount} 事` : '';
        opt.textContent = `${d.date} (${formatDateTag(d.date)} · ${formatDurationCompact(d.coveredSeconds)}${evSuffix})`;
        opt.selected = d.date === archive.selectedDate;
        dateSelect.append(opt);
      }
    }

    modeChip.textContent = archive.recorderType === 'ALWAYS'
      ? '录像模式：24h 连续录像 (ALWAYS)'
      : `录像模式：${archive.recorderType}`;
    modeChip.dataset.tone = archive.recorderType === 'ALWAYS' ? 'ok' : 'warn';

    rangeChip.textContent = archive.dates.length > 0
      ? `已存录像：共 ${archive.dates.length} 天 · ${formatDurationZh(archive.totalCoveredSeconds)}`
      : '已存录像：0 天';
    rangeChip.dataset.tone = archive.dates.length > 1 ? 'ok' : '';

    const totalEvCnt = getAllEvents().length;
    const dayEvCnt = archive.events.length;
    eventsChip.textContent = `检测事件：共 ${totalEvCnt} 条 (当日 ${dayEvCnt} 条)`;
    eventsChip.dataset.tone = totalEvCnt > 0 ? 'warn' : '';

    const quotaParts: string[] = [];
    if (archive.maxVideoDays) quotaParts.push(`最长 ${archive.maxVideoDays} 天`);
    if (archive.maxVideoSizeGb) quotaParts.push(`上限 ${archive.maxVideoSizeGb} GB`);
    quotaParts.push(`已用 ${formatBytes(archive.usedStorageBytes)}`);
    quotaChip.textContent = `存储策略：${quotaParts.join(' / ')}`;
    const nearCap = Boolean(
      archive.maxVideoSizeGb
      && archive.usedStorageBytes >= archive.maxVideoSizeGb * (1024 ** 3) * 0.9,
    );
    quotaChip.dataset.tone = nearCap ? 'warn' : 'ok';
    if (policyOpen) syncPolicyDrawerFields();
  }

  async function fetchArchive(target: FetchTarget) {
    const reqToken = ++fetchToken;
    const q = new URLSearchParams();
    if (selectedDeviceId) q.set('device', selectedDeviceId);
    if (selectedDate) q.set('date', selectedDate);
    try {
      const res = await fetch(`${ARCHIVE_ENDPOINT}${q.toString() ? `?${q.toString()}` : ''}`, {
        signal: ac.signal,
        cache: 'no-store',
      });
      const data = await res.json() as { archive?: CameraArchiveSnapshot; error?: string };
      if (ac.signal.aborted || reqToken !== fetchToken) return;
      if (!res.ok || !data.archive) throw new Error(data.error || '读取录像目录失败。');
      archive = data.archive;
      selectedDeviceId = archive.selectedDeviceId;
      selectedDate = archive.selectedDate;
      preloadedIndex = -1;

      if (!userPickedZoom) {
        zoomMode = archive.dates.length > 1 ? 'all' : 'day';
      }

      renderArchiveMeta();
      renderDateStrip();
      renderEventsPanel();

      if (archive.segments.length === 0) {
        emptyOverlay.hidden = false;
        emptyOverlay.textContent = archive.videoLocationExists
          ? `录像目录 (${archive.videoLocation}) 暂无已完成的录像片段，请等待 10 秒切片落盘后点击「刷新索引」。`
          : `未找到录像目录：${archive.videoLocation}`;
        setStatus('当前日期暂无可回放片段。', 'warn');
        renderTimeline();
        updateHud();
        return;
      }

      emptyOverlay.hidden = true;
      const autoplay = target.autoplay ?? true;

      if (target.mode === 'event' && target.event) {
        const preRollSec = target.sec ?? Math.max(0, target.event.startSec - 5);
        activeHour = Math.max(0, Math.min(23, Math.floor(target.event.startSec / 3600)));
        renderTimeline();
        seekToSec(preRollSec, autoplay);
        setStatus(`已切换至 ${target.event.date} 并定位事件 #${target.event.id}（${target.event.startLabel} · 持续 ${target.event.durationSec}s，已提前 5 秒起播）`, 'ok');
        return;
      }

      if (target.mode === 'sec' && typeof target.sec === 'number') {
        activeHour = Math.max(0, Math.min(23, Math.floor(target.sec / 3600)));
        renderTimeline();
        seekToSec(target.sec, autoplay);
        return;
      }

      if (target.mode === 'first') {
        activeHour = Math.max(0, Math.min(23, Math.floor(archive.segments[0].startSec / 3600)));
        renderTimeline();
        await playSegmentIndex(0, 0, autoplay);
        return;
      }

      if (target.mode === 'latest' || currentIndex < 0 || currentIndex >= archive.segments.length) {
        const targetIdx = archive.segments.length - 1;
        activeHour = Math.max(0, Math.min(23, Math.floor(archive.segments[targetIdx].startSec / 3600)));
        renderTimeline();
        await playSegmentIndex(targetIdx, 0, autoplay);
        return;
      }

      renderTimeline();
      updateHud();
      setStatus(
        `索引已更新：共 ${archive.dates.length} 天 (${formatDurationZh(archive.totalCoveredSeconds)}) · 当前 ${selectedDate} 共 ${archive.segments.length} 段 · 全部事件 ${getAllEvents().length} 条`,
        'ok',
      );
    } catch (error) {
      if (!ac.signal.aborted && reqToken === fetchToken) {
        emptyOverlay.hidden = false;
        emptyOverlay.textContent = '无法加载连续录像索引。';
        setStatus(error instanceof Error ? error.message : '读取录像索引失败。', 'error');
      }
    }
  }

  void fetchArchive({ mode: 'latest', autoplay: true });

  return () => {
    ac.abort();
    for (const v of videos) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch { /* ignore */ }
    }
  };
}
