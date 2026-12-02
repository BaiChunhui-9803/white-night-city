import type {
  CameraArchiveEvent,
  CameraArchiveSegment,
  CameraArchiveSnapshot,
} from '../data/camera-types';
import { element } from '../scripts/render-record';

const ARCHIVE_ENDPOINT = '/studio/camera-archive.json';
const RECORDING_ENDPOINT = '/studio/camera-recording';
const PLAY_SPEEDS = [0.5, 1, 2, 4, 8] as const;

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

function recordingUrl(deviceId: string, date: string, file: string, download = false): string {
  const q = new URLSearchParams({ device: deviceId, date, file });
  if (download) q.set('download', '1');
  return `${RECORDING_ENDPOINT}?${q.toString()}`;
}

function findSegmentIndexForSec(segments: readonly CameraArchiveSegment[], targetSec: number): { index: number; offsetSec: number; snapped: boolean } {
  if (segments.length === 0) return { index: -1, offsetSec: 0, snapped: false };
  // Exact match inside a segment
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (targetSec >= seg.startSec && targetSec < seg.endSec) {
      return { index: i, offsetSec: Math.max(0, targetSec - seg.startSec), snapped: false };
    }
  }
  // Otherwise snap to nearest segment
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
  let zoomMode: 'day' | 'hour' = 'day';
  let activeHour = 0;
  let selectedEventId = '';
  let previewEventId = '';
  let statusMessage = '正在扫描本地连续录像索引…';
  let loadToken = 0;

  const root = element('div', 'cam-playback');
  container.append(root);

  // 1. Header filter + quota bar
  const topCard = element('section', 'cam-card cam-pb-header');
  const filterRow = element('div', 'cam-pb-filter-row');
  const filterLeft = element('div', 'cam-pb-controls');
  const deviceSelect = document.createElement('select');
  deviceSelect.className = 'cam-select';
  deviceSelect.setAttribute('aria-label', '选择摄像头');
  const dateSelect = document.createElement('select');
  dateSelect.className = 'cam-select';
  dateSelect.setAttribute('aria-label', '选择日期');
  const refreshBtn = element('button', 'cam-button cam-button-xs', '刷新索引');
  refreshBtn.type = 'button';
  const latestBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '跳到最新录像');
  latestBtn.type = 'button';
  filterLeft.append(deviceSelect, dateSelect, refreshBtn, latestBtn);

  const quotaGroup = element('div', 'cam-status-group');
  const modeChip = element('span', 'cam-chip', '录像模式：—');
  const eventsChip = element('span', 'cam-chip', '当日事件：0 条');
  const dayChip = element('span', 'cam-chip', '当日录像：—');
  const quotaChip = element('span', 'cam-chip', '存储配额：—');
  quotaGroup.append(modeChip, eventsChip, dayChip, quotaChip);
  filterRow.append(filterLeft, quotaGroup);

  const feedbackEl = element('p', 'cam-message', statusMessage);
  topCard.append(filterRow, feedbackEl);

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

  // 3. Interactive 24-hour / 1-hour Timeline Scrubber
  const timelineWrap = element('div', 'cam-pb-timeline-wrap');
  const timelineHead = element('div', 'cam-pb-timeline-head');
  const timelineTitle = element('div', 'cam-pb-timeline-title');
  const timelineReadout = element('strong', 'cam-mono', '当前位置：--:--:--');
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
  const zoomDayBtn = element('button', 'cam-seg-btn', '全天 24h');
  zoomDayBtn.type = 'button';
  const zoomHourBtn = element('button', 'cam-seg-btn', '当前小时放大');
  zoomHourBtn.type = 'button';
  zoomGroup.append(zoomDayBtn, zoomHourBtn);
  zoomWrap.append(legend, zoomGroup);
  timelineHead.append(timelineTitle, zoomWrap);

  const track = element('div', 'cam-pb-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', '24 小时录像时间轴');
  const spansLayer = element('div', 'cam-pb-spans');
  const eventsLayer = element('div', 'cam-pb-events-layer');
  const ticksLayer = element('div', 'cam-pb-ticks');
  const playheadEl = element('div', 'cam-pb-playhead');
  const hoverTipEl = element('div', 'cam-pb-hover-tip');
  hoverTipEl.hidden = true;
  track.append(spansLayer, eventsLayer, ticksLayer, playheadEl, hoverTipEl);
  timelineWrap.append(timelineHead, track);

  playerCard.append(stage, transport, timelineWrap);

  // 3.5. Detected Events Strip (annotated AI snapshots + 1-click timeline jump)
  const eventsCard = element('section', 'cam-card cam-pb-events-card');
  const eventsHead = element('div', 'cam-top-bar');
  const eventsTitle = element('h4', '', '当日检测事件 (0)');
  const eventsHint = element('span', 'cam-sub-text', '点击时间轴红橙标记或下方事件卡片，将自动从事件前 5 秒起平滑回放');
  eventsHead.append(eventsTitle, eventsHint);
  const snapshotPreview = element('div', 'cam-pb-snapshot-preview');
  snapshotPreview.hidden = true;
  const eventsGrid = element('div', 'cam-pb-events-grid');
  eventsCard.append(eventsHead, snapshotPreview, eventsGrid);

  // 4. Hour grid + minute jump chips
  const navCard = element('section', 'cam-card cam-pb-nav-card');
  const navHead = element('div', 'cam-top-bar');
  const navTitle = element('h4', '', '按小时与分钟快速跳转');
  const navHint = element('span', 'cam-sub-text', '绿色表示该时段有连续录像，右上红点表示含检测事件');
  navHead.append(navTitle, navHint);
  const hoursGrid = element('div', 'cam-pb-hours-grid');
  const minutesWrap = element('div', 'cam-pb-minutes-wrap');
  const minutesHead = element('div', 'cam-sub-text', '');
  const minutesGrid = element('div', 'cam-pb-minutes-grid');
  minutesWrap.append(minutesHead, minutesGrid);
  navCard.append(navHead, hoursGrid, minutesWrap);

  root.append(topCard, playerCard, eventsCard, navCard);

  function setStatus(text: string, tone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral') {
    statusMessage = text;
    feedbackEl.textContent = text;
    feedbackEl.dataset.tone = tone;
  }

  function syncSpeedButtons() {
    speedBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === speedIndex)));
  }

  function syncZoomButtons() {
    zoomDayBtn.setAttribute('aria-pressed', String(zoomMode === 'day'));
    zoomHourBtn.setAttribute('aria-pressed', String(zoomMode === 'hour'));
    zoomHourBtn.textContent = `当前小时 (${pad2(activeHour)}:00-${pad2((activeHour + 1) % 24)}:00)`;
  }

  function visibleRange(): { start: number; end: number } {
    if (zoomMode === 'hour') {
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
    timelineReadout.textContent = `当前时间：${formatSec(currentSecOfDay)}`;
    timelineClipMeta.textContent = seg
      ? `片段 #${currentIndex + 1}/${archive?.segments.length ?? 0} · ${seg.file} (${formatBytes(seg.sizeBytes)})`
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
    spansLayer.replaceChildren();
    eventsLayer.replaceChildren();
    ticksLayer.replaceChildren();
    syncZoomButtons();
    const { start, end } = visibleRange();
    const span = Math.max(1, end - start);

    // Ruler ticks
    if (zoomMode === 'day') {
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

    if (!archive) return;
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

    // Event markers directly overlaid on the timeline
    for (const ev of archive.events) {
      const s = Math.max(start, ev.startSec);
      const e = Math.min(end, Math.max(ev.endSec, ev.startSec + 4));
      if (e <= start || s >= end) continue;
      const marker = element('button', 'cam-pb-event-marker');
      marker.type = 'button';
      marker.dataset.eventId = ev.id;
      marker.dataset.active = String(ev.id === selectedEventId);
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
        hoverTipEl.style.left = `${Math.max(40, Math.min(rect.width - 40, me.clientX - rect.left))}px`;
      });
      marker.addEventListener('click', (ce) => {
        ce.stopPropagation();
        jumpToEvent(ev, true);
      });
      eventsLayer.append(marker);
    }
    updatePlayhead();
  }

  function renderEventsPanel() {
    eventsGrid.replaceChildren();
    snapshotPreview.replaceChildren();
    const list = archive?.events ?? [];
    eventsTitle.textContent = `当日检测事件 (${list.length})`;
    prevEventBtn.disabled = list.length === 0;
    nextEventBtn.disabled = list.length === 0;

    if (list.length === 0) {
      snapshotPreview.hidden = true;
      eventsGrid.append(element('div', 'cam-sub-text', '当日暂无触发的移动 / AI 检测事件；当摄像头检测到目标移动时，事件会自动标注在上方时间轴中。'));
      return;
    }

    const previewEv = previewEventId ? list.find((e) => e.id === previewEventId) ?? null : null;
    if (previewEv) {
      snapshotPreview.hidden = false;
      const head = element('div', 'cam-top-bar');
      head.append(
        element('strong', 'cam-mono', `AI 检测抓拍 · 事件 #${previewEv.id} · ${previewEv.date} ${previewEv.startLabel}（持续 ${previewEv.durationSec}s）`),
      );
      const acts = element('div', 'cam-pb-controls');
      const playEvBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '从前 5s 播放录像');
      playEvBtn.type = 'button';
      playEvBtn.addEventListener('click', () => jumpToEvent(previewEv, true));
      const closePrevBtn = element('button', 'cam-button cam-button-xs', '收起抓拍');
      closePrevBtn.type = 'button';
      closePrevBtn.addEventListener('click', () => {
        previewEventId = '';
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
      const card = element('article', 'cam-pb-event-card');
      card.dataset.active = String(ev.id === selectedEventId);
      card.dataset.eventId = ev.id;

      const thumbBtn = element('button', 'cam-pb-event-thumb');
      thumbBtn.type = 'button';
      thumbBtn.title = `查看事件 #${ev.id} 抓拍大图`;
      const img = document.createElement('img');
      img.src = ev.imageUrl;
      img.alt = `事件 #${ev.id} (${ev.startLabel})`;
      img.loading = 'lazy';
      const badge = element('span', 'cam-pb-event-time', ev.startLabel);
      thumbBtn.append(img, badge);
      thumbBtn.addEventListener('click', () => {
        previewEventId = previewEventId === ev.id ? '' : ev.id;
        renderEventsPanel();
      });

      const body = element('div', 'cam-pb-event-body');
      const rowTop = element('div', 'cam-pb-event-head');
      rowTop.append(
        element('strong', 'cam-mono', `事件 #${ev.id}`),
        element('span', 'cam-chip', `持续 ${ev.durationSec}s`),
      );
      const rangeText = element('div', 'cam-sub-text', `${ev.startLabel} ~ ${formatSec(ev.endSec)}${ev.detections.length > 0 ? ` · ${ev.detections.join(', ')}` : ' · AI / 移动检测'}`);

      const actions = element('div', 'cam-pb-controls');
      const playBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '播放回放');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => jumpToEvent(ev, true));
      const snapBtn = element('button', 'cam-button cam-button-xs', previewEventId === ev.id ? '收起抓拍' : '查看抓拍');
      snapBtn.type = 'button';
      snapBtn.addEventListener('click', () => {
        previewEventId = previewEventId === ev.id ? '' : ev.id;
        renderEventsPanel();
      });
      actions.append(playBtn, snapBtn);

      body.append(rowTop, rangeText, actions);
      card.append(thumbBtn, body);
      eventsGrid.append(card);
    }
  }

  function jumpToEvent(ev: CameraArchiveEvent, autoplay = true) {
    selectedEventId = ev.id;
    const preRollSec = Math.max(0, ev.startSec - 5);
    activeHour = Math.max(0, Math.min(23, Math.floor(ev.startSec / 3600)));
    renderTimeline();
    renderEventsPanel();
    seekToSec(preRollSec, autoplay);
    setStatus(`已定位到事件 #${ev.id}（${ev.startLabel} · 持续 ${ev.durationSec}s，已提前 5 秒起播）`, 'ok');
  }

  function renderHoursAndMinutes() {
    hoursGrid.replaceChildren();
    minutesGrid.replaceChildren();
    if (!archive || archive.segments.length === 0) {
      minutesHead.textContent = '当日暂无可回放录像片段。';
      return;
    }

    const eventCountByHour = new Array<number>(24).fill(0);
    for (const ev of archive.events) {
      const eh = Math.max(0, Math.min(23, Math.floor(ev.startSec / 3600)));
      eventCountByHour[eh] += 1;
    }

    for (const bucket of archive.hours) {
      const btn = element('button', 'cam-pb-hour-btn');
      btn.type = 'button';
      btn.disabled = bucket.segmentCount === 0;
      btn.dataset.hasData = String(bucket.segmentCount > 0);
      btn.dataset.hasEvents = String(eventCountByHour[bucket.hour] > 0);
      btn.dataset.active = String(bucket.hour === activeHour);
      btn.append(
        element('strong', '', `${pad2(bucket.hour)}时`),
        element('span', '', bucket.segmentCount > 0
          ? `${bucket.segmentCount}段${eventCountByHour[bucket.hour] > 0 ? ` · ${eventCountByHour[bucket.hour]}事` : ''}`
          : '—'),
      );
      if (bucket.segmentCount > 0) {
        btn.title = `${pad2(bucket.hour)}:00 ~ ${pad2(bucket.hour)}:59 · ${bucket.segmentCount} 段 (${formatBytes(bucket.totalBytes)})${eventCountByHour[bucket.hour] > 0 ? ` · 含 ${eventCountByHour[bucket.hour]} 条检测事件` : ''}`;
        btn.addEventListener('click', () => {
          activeHour = bucket.hour;
          renderHoursAndMinutes();
          renderTimeline();
          void playSegmentIndex(bucket.firstIndex, 0, true);
        });
      }
      hoursGrid.append(btn);
    }

    // Group activeHour's segments by minute (up to 60 chips) for crisp, fast navigation
    const hourStart = activeHour * 3600;
    const hourEnd = hourStart + 3600;
    const byMin = new Map<number, { firstIdx: number; count: number; startLabel: string }>();
    for (let i = 0; i < archive.segments.length; i++) {
      const seg = archive.segments[i];
      if (seg.startSec < hourStart || seg.startSec >= hourEnd) continue;
      const min = Math.floor((seg.startSec - hourStart) / 60);
      const prev = byMin.get(min);
      if (prev) prev.count += 1;
      else byMin.set(min, { firstIdx: i, count: 1, startLabel: `${pad2(activeHour)}:${pad2(min)}` });
    }

    const activeMin = Math.floor((currentSecOfDay - hourStart) / 60);
    minutesHead.textContent = byMin.size > 0
      ? `${pad2(activeHour)}:00 时段内共有 ${byMin.size} 个分钟点有录像（每分钟约 6 段 10 秒录像）：`
      : `${pad2(activeHour)}:00 时段暂无录像。`;

    for (const [min, info] of byMin.entries()) {
      const chip = element('button', 'cam-pb-min-btn', info.startLabel);
      chip.type = 'button';
      chip.dataset.active = String(currentSecOfDay >= hourStart && currentSecOfDay < hourEnd && activeMin === min);
      chip.title = `跳至 ${info.startLabel}（含 ${info.count} 段）`;
      chip.addEventListener('click', () => {
        void playSegmentIndex(info.firstIdx, 0, true);
      });
      minutesGrid.append(chip);
    }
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

    // Instant swap if standby already preloaded this exact segment!
    if (preloadedIndex === index && standby.dataset.url === url && standby.readyState >= 2) {
      const prev = getActiveVideo();
      prev.pause();
      prev.dataset.active = 'false';
      activePlayer = activePlayer === 0 ? 1 : 0;
      const cur = getActiveVideo();
      cur.dataset.active = 'true';
      cur.muted = prev.muted;
      cur.playbackRate = rate;
      if (offsetSec > 0.05) {
        try { cur.currentTime = offsetSec; } catch { /* ignore */ }
      } else {
        try { cur.currentTime = 0; } catch { /* ignore */ }
      }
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
      renderHoursAndMinutes();
      preloadNext(index + 1);
      return;
    }

    const cur = getActiveVideo();
    cur.pause();
    cur.dataset.url = url;
    cur.playbackRate = rate;
    setStatus(`正在加载片段 ${seg.file}（${seg.startLabel}）…`, 'neutral');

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
        setStatus(`已就绪 ${seg.startLabel}，点击「播放」开始回放。`, 'neutral');
      }
    } else {
      isPlaying = false;
    }

    updateHud();
    updatePlayhead();
    if (hourChanged) renderTimeline();
    renderHoursAndMinutes();
    preloadNext(index + 1);
  }

  function seekToSec(targetSec: number, autoplay = true) {
    if (!archive || archive.segments.length === 0) return;
    const hit = findSegmentIndexForSec(archive.segments, targetSec);
    if (hit.index < 0) return;
    if (hit.snapped) {
      const seg = archive.segments[hit.index];
      setStatus(`该时刻无录像，已自动吸附到最近录像 ${seg.startLabel}。`, 'warn');
    }
    void playSegmentIndex(hit.index, hit.offsetSec, autoplay);
  }

  // Bind playback events to both video buffers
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
      } else {
        isPlaying = false;
        updateHud();
        setStatus('已播放至当日最新录像末尾。', 'ok');
      }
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

  // Timeline click/hover scrubbing
  function secFromPointer(ev: MouseEvent): number {
    const rect = track.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0;
    const { start, end } = visibleRange();
    return Math.floor(start + ratio * (end - start));
  }

  track.addEventListener('mousemove', (ev) => {
    const sec = secFromPointer(ev);
    const rect = track.getBoundingClientRect();
    hoverTipEl.hidden = false;
    hoverTipEl.textContent = formatSec(sec);
    hoverTipEl.style.left = `${Math.max(24, Math.min(rect.width - 24, ev.clientX - rect.left))}px`;
  });
  track.addEventListener('mouseleave', () => {
    hoverTipEl.hidden = true;
  });
  track.addEventListener('click', (ev) => {
    const sec = secFromPointer(ev);
    seekToSec(sec, true);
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
  prevEventBtn.addEventListener('click', () => {
    const list = archive?.events ?? [];
    if (list.length === 0) return;
    // Find latest event strictly before currentSecOfDay - 6s (accounting for 5s pre-roll), else wrap to last
    let target: CameraArchiveEvent | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].startSec < currentSecOfDay - 2 && list[i].id !== selectedEventId) {
        target = list[i];
        break;
      }
    }
    if (!target) {
      const curIdx = list.findIndex((e) => e.id === selectedEventId);
      target = curIdx > 0 ? list[curIdx - 1] : list[list.length - 1];
    }
    jumpToEvent(target, true);
  });
  nextEventBtn.addEventListener('click', () => {
    const list = archive?.events ?? [];
    if (list.length === 0) return;
    let target: CameraArchiveEvent | null = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].startSec > currentSecOfDay + 2 && list[i].id !== selectedEventId) {
        target = list[i];
        break;
      }
    }
    if (!target) {
      const curIdx = list.findIndex((e) => e.id === selectedEventId);
      target = curIdx >= 0 && curIdx + 1 < list.length ? list[curIdx + 1] : list[0];
    }
    jumpToEvent(target, true);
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
  zoomDayBtn.addEventListener('click', () => {
    zoomMode = 'day';
    renderTimeline();
  });
  zoomHourBtn.addEventListener('click', () => {
    zoomMode = 'hour';
    renderTimeline();
  });

  deviceSelect.addEventListener('change', () => {
    selectedDeviceId = deviceSelect.value;
    selectedDate = '';
    currentIndex = -1;
    void fetchArchive(true);
  });
  dateSelect.addEventListener('change', () => {
    selectedDate = dateSelect.value;
    currentIndex = -1;
    void fetchArchive(true);
  });
  refreshBtn.addEventListener('click', () => {
    void fetchArchive(false);
  });
  latestBtn.addEventListener('click', () => {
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
        opt.textContent = `${d.date} (${d.segmentCount} 段)`;
        opt.selected = d.date === archive.selectedDate;
        dateSelect.append(opt);
      }
    }

    modeChip.textContent = archive.recorderType === 'ALWAYS'
      ? '录像模式：24h 连续录像 (ALWAYS)'
      : `录像模式：${archive.recorderType}`;
    modeChip.dataset.tone = archive.recorderType === 'ALWAYS' ? 'ok' : 'warn';

    const evCnt = archive.events.length;
    eventsChip.textContent = `当日事件：${evCnt} 条`;
    eventsChip.dataset.tone = evCnt > 0 ? 'warn' : '';

    dayChip.textContent = `当日已录：${formatDurationZh(archive.dayCoveredSeconds)} · ${formatBytes(archive.dayTotalBytes)} (${archive.segments.length} 段)`;
    const quotaParts: string[] = [`已用 ${formatBytes(archive.usedStorageBytes)}`];
    if (archive.maxVideoSizeGb) quotaParts.push(`上限 ${archive.maxVideoSizeGb} GB`);
    if (archive.maxVideoDays) quotaParts.push(`最长 ${archive.maxVideoDays} 天`);
    quotaChip.textContent = `存储策略：${quotaParts.join(' / ')}`;
  }

  async function fetchArchive(autoLoadLatest: boolean) {
    const q = new URLSearchParams();
    if (selectedDeviceId) q.set('device', selectedDeviceId);
    if (selectedDate) q.set('date', selectedDate);
    try {
      const res = await fetch(`${ARCHIVE_ENDPOINT}${q.toString() ? `?${q.toString()}` : ''}`, {
        signal: ac.signal,
        cache: 'no-store',
      });
      const data = await res.json() as { archive?: CameraArchiveSnapshot; error?: string };
      if (ac.signal.aborted) return;
      if (!res.ok || !data.archive) throw new Error(data.error || '读取录像目录失败。');
      archive = data.archive;
      selectedDeviceId = archive.selectedDeviceId;
      selectedDate = archive.selectedDate;

      renderArchiveMeta();
      renderEventsPanel();

      if (archive.segments.length === 0) {
        emptyOverlay.hidden = false;
        emptyOverlay.textContent = archive.videoLocationExists
          ? `录像目录 (${archive.videoLocation}) 暂无已完成的录像片段，请等待 10 秒切片落盘后点击「刷新索引」。`
          : `未找到录像目录：${archive.videoLocation}`;
        setStatus('当前日期暂无可回放片段。', 'warn');
        renderTimeline();
        renderHoursAndMinutes();
        updateHud();
        return;
      }

      emptyOverlay.hidden = true;
      if (autoLoadLatest || currentIndex < 0 || currentIndex >= archive.segments.length) {
        // Default to latest playable segment (pause on initial mount or autoplay when switching date)
        const targetIdx = archive.segments.length - 1;
        activeHour = Math.max(0, Math.min(23, Math.floor(archive.segments[targetIdx].startSec / 3600)));
        renderTimeline();
        renderHoursAndMinutes();
        await playSegmentIndex(targetIdx, 0, true);
      } else {
        renderTimeline();
        renderHoursAndMinutes();
        updateHud();
        setStatus(`索引已更新：当日共 ${archive.segments.length} 段 (${formatDurationZh(archive.dayCoveredSeconds)}) · ${archive.events.length} 条检测事件`, 'ok');
      }
    } catch (error) {
      if (!ac.signal.aborted) {
        emptyOverlay.hidden = false;
        emptyOverlay.textContent = '无法加载连续录像索引。';
        setStatus(error instanceof Error ? error.message : '读取录像索引失败。', 'error');
      }
    }
  }

  void fetchArchive(true);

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
