import { copyFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, renameSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type {
  CameraArchiveDateEntry,
  CameraArchiveDateSpan,
  CameraArchiveDevice,
  CameraArchiveEvent,
  CameraArchiveHourBucket,
  CameraArchiveSegment,
  CameraArchiveSnapshot,
  CameraArchiveSpan,
  CameraRetentionPolicy,
} from '../data/camera-types.ts';
import { CameraInputError, resolveYawcamDataDir } from './camera-service.ts';

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^video-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.(webm|mp4)$/i;
const EVENT_IMAGE_RE = /^image-(\d+)\.(jpg|jpeg|png)$/i;
const ROTATED_LOG_RE = /^yawcam-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.log$/i;
const LOG_TRIGGER_RE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.\d+\s+.*?DetectorThread\s*-\s*(.+?):\s*Motion detector (triggered!|not triggered any more!)/;

interface RawYawcamSettings {
  storage?: { videoLocation?: string };
  globalCleaner?: {
    type?: string;
    synchronizedEvents?: boolean;
    useMaxVideoDays?: boolean;
    maxVideoDays?: number;
    useMaxVideoSize?: boolean;
    maxVideoSizeInGB?: number;
    deleteRelatedVideo?: boolean;
    useMaxEventDays?: boolean;
    maxEventDays?: number;
    deleteRelatedEvent?: boolean;
  };
  deviceMap?: Record<string, {
    id?: string;
    name?: string;
    webcamFormat?: string;
    webcamResolution?: string;
    webcamFps?: string;
    usedStorageInBytes?: number;
    recorder?: {
      enabled?: boolean;
      recorderType?: string;
      encoding?: string;
    };
    cleaner?: {
      type?: string;
      useMaxVideoDays?: boolean;
      maxVideoDays?: number;
      useMaxVideoSize?: boolean;
      maxVideoSizeInGB?: number;
    };
  }>;
}

export function readYawcamArchiveConfig(dataDir = resolveYawcamDataDir()): {
  videoLocation: string;
  devices: CameraArchiveDevice[];
  globalMaxDays: number | null;
  globalMaxGb: number | null;
  retentionPolicy: CameraRetentionPolicy;
} {
  const defaultLoc = join(homedir(), 'yawcam-ai', 'videos');
  const settingsPath = join(dataDir, 'yawcam-settings.json');
  let parsed: RawYawcamSettings = {};
  try {
    if (existsSync(settingsPath)) {
      parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as RawYawcamSettings;
    }
  } catch {
    parsed = {};
  }

  const videoLocation = typeof parsed.storage?.videoLocation === 'string' && parsed.storage.videoLocation.trim()
    ? resolve(parsed.storage.videoLocation.trim())
    : defaultLoc;

  const gc = parsed.globalCleaner;
  const rawMaxDays = typeof gc?.maxVideoDays === 'number' && Number.isFinite(gc.maxVideoDays) ? Math.round(gc.maxVideoDays) : 7;
  const rawMaxGb = typeof gc?.maxVideoSizeInGB === 'number' && Number.isFinite(gc.maxVideoSizeInGB) ? Math.round(gc.maxVideoSizeInGB) : 150;
  const retentionPolicy: CameraRetentionPolicy = {
    useMaxVideoDays: gc?.useMaxVideoDays !== false,
    maxVideoDays: Math.max(1, Math.min(365, rawMaxDays)),
    useMaxVideoSize: gc?.useMaxVideoSize !== false,
    maxVideoSizeGb: Math.max(5, Math.min(4000, rawMaxGb)),
    deleteRelatedEvent: gc?.deleteRelatedEvent !== false,
    deleteRelatedVideo: gc?.deleteRelatedVideo !== false,
  };
  const globalMaxDays = retentionPolicy.useMaxVideoDays ? retentionPolicy.maxVideoDays : null;
  const globalMaxGb = retentionPolicy.useMaxVideoSize ? retentionPolicy.maxVideoSizeGb : null;

  const devices: CameraArchiveDevice[] = [];
  const seen = new Set<string>();
  const devMap = parsed.deviceMap && typeof parsed.deviceMap === 'object' ? parsed.deviceMap : {};
  for (const [key, d] of Object.entries(devMap)) {
    const id = (d?.id || key || '').trim();
    if (!DEVICE_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const useGlobalCleaner = !d?.cleaner?.type || d.cleaner.type === 'GLOBAL';
    const maxVideoDays = useGlobalCleaner
      ? globalMaxDays
      : (d?.cleaner?.useMaxVideoDays && typeof d.cleaner.maxVideoDays === 'number' ? d.cleaner.maxVideoDays : null);
    const maxVideoSizeGb = useGlobalCleaner
      ? globalMaxGb
      : (d?.cleaner?.useMaxVideoSize && typeof d.cleaner.maxVideoSizeInGB === 'number' ? d.cleaner.maxVideoSizeInGB : null);
    devices.push({
      id,
      name: (d?.name || id).trim(),
      recorderType: d?.recorder?.enabled === false ? 'OFF' : (d?.recorder?.recorderType || 'TRIGGER'),
      encoding: d?.recorder?.encoding || 'VP9',
      webcamFormat: d?.webcamFormat || '',
      resolution: d?.webcamResolution || '',
      fps: d?.webcamFps || '',
      usedStorageBytes: typeof d?.usedStorageInBytes === 'number' && Number.isFinite(d.usedStorageInBytes) ? d.usedStorageInBytes : 0,
      maxVideoDays,
      maxVideoSizeGb,
    });
  }

  // Also include any valid device directory found under videoLocation even if removed from settings
  if (existsSync(videoLocation)) {
    try {
      for (const entry of readdirSync(videoLocation, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('_') || !DEVICE_ID_RE.test(entry.name) || seen.has(entry.name)) {
          continue;
        }
        seen.add(entry.name);
        devices.push({
          id: entry.name,
          name: entry.name,
          recorderType: 'ARCHIVE',
          encoding: 'VP9',
          webcamFormat: '',
          resolution: '',
          fps: '',
          usedStorageBytes: 0,
          maxVideoDays: globalMaxDays,
          maxVideoSizeGb: globalMaxGb,
        });
      }
    } catch { /* ignore */ }
  }

  return { videoLocation, devices, globalMaxDays, globalMaxGb, retentionPolicy };
}

export function saveYawcamRetentionPolicy(
  input: {
    useMaxVideoDays?: unknown;
    maxVideoDays?: unknown;
    useMaxVideoSize?: unknown;
    maxVideoSizeGb?: unknown;
    deleteRelatedEvent?: unknown;
  },
  dataDir = resolveYawcamDataDir(),
): CameraRetentionPolicy {
  const settingsPath = join(dataDir, 'yawcam-settings.json');
  if (!existsSync(settingsPath)) {
    throw new CameraInputError(`未找到 Yawcam Ai 配置文件：${settingsPath}`, 400);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new CameraInputError('无法解析 yawcam-settings.json，请检查文件格式。', 500);
  }

  const prevCleaner = (parsed.globalCleaner && typeof parsed.globalCleaner === 'object')
    ? (parsed.globalCleaner as Record<string, unknown>)
    : {};

  const useMaxVideoDays = typeof input.useMaxVideoDays === 'boolean'
    ? input.useMaxVideoDays
    : prevCleaner.useMaxVideoDays !== false;
  const useMaxVideoSize = typeof input.useMaxVideoSize === 'boolean'
    ? input.useMaxVideoSize
    : prevCleaner.useMaxVideoSize !== false;
  const deleteRelatedEvent = typeof input.deleteRelatedEvent === 'boolean'
    ? input.deleteRelatedEvent
    : prevCleaner.deleteRelatedEvent !== false;

  const daysNum = input.maxVideoDays !== undefined
    ? Number(input.maxVideoDays)
    : Number(prevCleaner.maxVideoDays ?? 7);
  if (!Number.isInteger(daysNum) || daysNum < 1 || daysNum > 365) {
    throw new CameraInputError('最长保留天数必须是 1 ~ 365 之间的整数。', 400);
  }

  const sizeNum = input.maxVideoSizeGb !== undefined
    ? Number(input.maxVideoSizeGb)
    : Number(prevCleaner.maxVideoSizeInGB ?? 150);
  if (!Number.isInteger(sizeNum) || sizeNum < 5 || sizeNum > 4000) {
    throw new CameraInputError('容量上限 (GB) 必须是 5 ~ 4000 之间的整数。', 400);
  }

  if (!useMaxVideoDays && !useMaxVideoSize) {
    throw new CameraInputError('请至少启用「按天数清理」或「按容量上限清理」中的一项，避免磁盘写满。', 400);
  }

  const nextCleaner: Record<string, unknown> = {
    type: 'GLOBAL',
    synchronizedEvents: prevCleaner.synchronizedEvents !== false,
    ...prevCleaner,
    useMaxVideoDays,
    maxVideoDays: daysNum,
    useMaxVideoSize,
    maxVideoSizeInGB: sizeNum,
    deleteRelatedVideo: prevCleaner.deleteRelatedVideo !== false,
    deleteRelatedEvent,
  };
  parsed.globalCleaner = nextCleaner;

  // Keep per-device cleaner set to GLOBAL and align fallback limits for consistency
  if (parsed.deviceMap && typeof parsed.deviceMap === 'object') {
    for (const dev of Object.values(parsed.deviceMap as Record<string, Record<string, unknown>>)) {
      if (!dev || typeof dev !== 'object') continue;
      const dc = (dev.cleaner && typeof dev.cleaner === 'object')
        ? (dev.cleaner as Record<string, unknown>)
        : {};
      dev.cleaner = {
        ...dc,
        type: 'GLOBAL',
        useMaxVideoDays,
        maxVideoDays: daysNum,
        useMaxVideoSize,
        maxVideoSizeInGB: sizeNum,
        deleteRelatedEvent,
      };
    }
  }

  mkdirSync(dataDir, { recursive: true });
  try {
    copyFileSync(settingsPath, `${settingsPath}.wnc.bak`);
  } catch { /* non-fatal backup */ }
  const tmpPath = `${settingsPath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, settingsPath);

  return {
    useMaxVideoDays,
    maxVideoDays: daysNum,
    useMaxVideoSize,
    maxVideoSizeGb: sizeNum,
    deleteRelatedEvent,
    deleteRelatedVideo: nextCleaner.deleteRelatedVideo !== false,
  };
}

function readDiskSpace(targetDir: string): { freeBytes: number | null; totalBytes: number | null } {
  try {
    if (!existsSync(targetDir)) return { freeBytes: null, totalBytes: null };
    const st = statfsSync(targetDir);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    return {
      freeBytes: Number.isFinite(freeBytes) && freeBytes >= 0 ? freeBytes : null,
      totalBytes: Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null,
    };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatSecOfDay(sec: number): string {
  const clamped = Math.max(0, Math.min(86_399, Math.floor(sec)));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function localDateAndSec(ms: number): { date: string; sec: number } {
  const d = new Date(ms);
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const sec = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  return { date, sec };
}

interface LogTriggerSpan {
  date: string;
  startSec: number;
  endSec: number;
  deviceName: string;
}

function readTailText(filePath: string, maxBytes = 512 * 1024): string {
  const st = statSync(filePath);
  const readLen = Math.min(st.size, maxBytes);
  if (readLen <= 0) return '';
  const buf = Buffer.alloc(readLen);
  const fd = openSync(filePath, 'r');
  try {
    readSync(fd, buf, 0, readLen, Math.max(0, st.size - readLen));
  } finally {
    closeSync(fd);
  }
  return buf.toString('utf8');
}

function readLogTriggerSpansByDate(
  dataDir: string,
  targetDates: ReadonlySet<string>,
  targetDeviceName: string,
): Map<string, LogTriggerSpan[]> {
  const result = new Map<string, LogTriggerSpan[]>();
  if (targetDates.size === 0) return result;
  const logsDir = join(dataDir, 'logs');
  if (!existsSync(logsDir)) return result;

  try {
    const logFiles: string[] = [];
    const entries = readdirSync(logsDir);
    const rotated: string[] = [];
    for (const name of entries) {
      const m = ROTATED_LOG_RE.exec(name);
      if (m && targetDates.has(m[1])) {
        rotated.push(name);
      }
    }
    rotated.sort();
    for (const name of rotated) logFiles.push(join(logsDir, name));
    const activeLog = join(logsDir, 'yawcam.log');
    if (existsSync(activeLog)) logFiles.push(activeLog);
    if (logFiles.length === 0) return result;

    const openByDevice = new Map<string, { date: string; startSec: number; deviceName: string }>();
    const targetLower = targetDeviceName.trim().toLowerCase();

    const pushSpan = (span: LogTriggerSpan) => {
      if (!targetDates.has(span.date)) return;
      const list = result.get(span.date);
      if (list) list.push(span);
      else result.set(span.date, [span]);
    };

    for (const logPath of logFiles) {
      let text = '';
      try {
        text = readTailText(logPath, 512 * 1024);
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        if (!line.includes('Motion detector')) continue;
        const m = LOG_TRIGGER_RE.exec(line);
        if (!m) continue;
        const date = m[1];
        const sec = Number.parseInt(m[2], 10) * 3600 + Number.parseInt(m[3], 10) * 60 + Number.parseInt(m[4], 10);
        const devName = m[5].trim();
        const devKey = devName.toLowerCase();
        if (targetLower && devKey !== targetLower) continue;

        if (m[6] === 'triggered!') {
          openByDevice.set(devKey, { date, startSec: sec, deviceName: devName });
        } else {
          const opened = openByDevice.get(devKey);
          openByDevice.delete(devKey);
          if (opened && targetDates.has(opened.date)) {
            const endSec = date === opened.date && sec >= opened.startSec
              ? sec
              : Math.min(86_400, opened.startSec + 15);
            pushSpan({
              date: opened.date,
              startSec: opened.startSec,
              endSec: Math.max(opened.startSec + 2, endSec),
              deviceName: opened.deviceName,
            });
          }
        }
      }
    }

    // Include any currently-active unclosed trigger on targetDates
    for (const opened of openByDevice.values()) {
      if (targetDates.has(opened.date)) {
        pushSpan({
          date: opened.date,
          startSec: opened.startSec,
          endSec: Math.min(86_400, opened.startSec + 15),
          deviceName: opened.deviceName,
        });
      }
    }
    return result;
  } catch {
    return result;
  }
}

function listAllDiskEvents(
  dataDir: string,
  deviceId: string,
  deviceName: string,
): CameraArchiveEvent[] {
  if (!deviceId) return [];
  const evDir = join(dataDir, 'events', deviceId);
  if (!existsSync(evDir)) return [];

  interface RawEventFile {
    id: string;
    file: string;
    date: string;
    sec: number;
  }

  const rawByDate = new Map<string, RawEventFile[]>();
  const targetDates = new Set<string>();

  try {
    const entries = readdirSync(evDir);
    for (const file of entries) {
      const m = EVENT_IMAGE_RE.exec(file);
      if (!m) continue;
      let st;
      try {
        st = statSync(join(evDir, file));
      } catch {
        continue;
      }
      if (!st.isFile() || st.size <= 0) continue;
      const tsMs = st.birthtimeMs && st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs;
      const { date, sec } = localDateAndSec(tsMs);
      targetDates.add(date);
      const bucket = rawByDate.get(date);
      const item: RawEventFile = { id: m[1], file, date, sec };
      if (bucket) bucket.push(item);
      else rawByDate.set(date, [item]);
    }
  } catch { /* ignore */ }

  if (targetDates.size === 0) return [];
  const logSpansByDate = readLogTriggerSpansByDate(dataDir, targetDates, deviceName);
  const events: CameraArchiveEvent[] = [];

  for (const [date, items] of rawByDate.entries()) {
    items.sort((a, b) => a.sec - b.sec || Number(a.id) - Number(b.id));
    const logSpans = logSpansByDate.get(date) ?? [];
    const usedLogIdx = new Set<number>();

    for (const item of items) {
      // Match closest log trigger within ±20s for exact start & end duration
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < logSpans.length; i++) {
        if (usedLogIdx.has(i)) continue;
        const dist = Math.abs(logSpans[i].startSec - item.sec);
        if (dist <= 20 && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }

      let startSec = item.sec;
      let endSec = Math.min(86_400, item.sec + 10);
      if (bestIdx >= 0) {
        usedLogIdx.add(bestIdx);
        startSec = logSpans[bestIdx].startSec;
        endSec = logSpans[bestIdx].endSec;
      }
      const durationSec = Math.max(1, endSec - startSec);
      const q = new URLSearchParams({ device: deviceId, file: item.file });
      events.push({
        id: item.id,
        imageFile: item.file,
        date,
        startSec,
        endSec,
        durationSec,
        startLabel: formatSecOfDay(startSec),
        detections: [],
        imageUrl: `/studio/camera-event-image?${q.toString()}`,
      });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.startSec - b.startSec || Number(a.id) - Number(b.id));
  return events;
}

function summarizeDateFilenames(files: readonly string[]): {
  segmentCount: number;
  coveredSeconds: number;
  firstSec: number | null;
  lastSec: number | null;
  spans: CameraArchiveDateSpan[];
} {
  const secs: number[] = [];
  for (const file of files) {
    const m = FILE_RE.exec(file);
    if (!m) continue;
    const hh = Number.parseInt(m[4], 10);
    const mm = Number.parseInt(m[5], 10);
    const ss = Number.parseInt(m[6], 10);
    if (hh > 23 || mm > 59 || ss > 59) continue;
    secs.push(hh * 3600 + mm * 60 + ss);
  }
  if (secs.length === 0) {
    return { segmentCount: 0, coveredSeconds: 0, firstSec: null, lastSec: null, spans: [] };
  }
  secs.sort((a, b) => a - b);
  let coveredSeconds = 0;
  const spans: CameraArchiveDateSpan[] = [];
  for (let i = 0; i < secs.length; i++) {
    const cur = secs[i];
    const next = secs[i + 1];
    const gap = next !== undefined ? next - cur : 10;
    const dur = gap >= 1 && gap <= 12 ? gap : 10;
    const end = Math.min(86_400, cur + dur);
    coveredSeconds += dur;
    const prev = spans.at(-1);
    if (prev && cur - prev.endSec <= 25) {
      prev.endSec = Math.max(prev.endSec, end);
    } else {
      spans.push({ startSec: cur, endSec: end });
    }
  }
  return {
    segmentCount: secs.length,
    coveredSeconds,
    firstSec: secs[0],
    lastSec: Math.min(86_400, secs[secs.length - 1] + 10),
    spans,
  };
}

export function listCameraArchive(options: {
  deviceId?: string;
  date?: string;
  dataDir?: string;
  nowMs?: number;
} = {}): CameraArchiveSnapshot {
  const nowMs = options.nowMs ?? Date.now();
  const resolvedDataDir = options.dataDir ?? resolveYawcamDataDir();
  const cfg = readYawcamArchiveConfig(resolvedDataDir);
  const videoLocationExists = existsSync(cfg.videoLocation);

  const requestedDevice = (options.deviceId ?? '').trim();
  const activeDevice = (requestedDevice && cfg.devices.find((d) => d.id === requestedDevice))
    || cfg.devices[0]
    || null;
  const selectedDeviceId = activeDevice?.id ?? '';
  const selectedDeviceName = activeDevice?.name ?? '';

  const allDiskEvents = listAllDiskEvents(resolvedDataDir, selectedDeviceId, selectedDeviceName);
  const eventCountByDate = new Map<string, number>();
  for (const ev of allDiskEvents) {
    eventCountByDate.set(ev.date, (eventCountByDate.get(ev.date) ?? 0) + 1);
  }

  const dates: CameraArchiveDateEntry[] = [];
  if (videoLocationExists && selectedDeviceId) {
    const devDir = join(cfg.videoLocation, selectedDeviceId);
    if (existsSync(devDir)) {
      try {
        const dirEntries = readdirSync(devDir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && DATE_RE.test(e.name))
          .map((e) => e.name)
          .sort((a, b) => b.localeCompare(a));

        for (const dateName of dirEntries) {
          try {
            const files = readdirSync(join(devDir, dateName));
            const summary = summarizeDateFilenames(files);
            if (summary.segmentCount > 0) {
              dates.push({
                date: dateName,
                segmentCount: summary.segmentCount,
                coveredSeconds: summary.coveredSeconds,
                eventCount: eventCountByDate.get(dateName) ?? 0,
                firstSec: summary.firstSec,
                lastSec: summary.lastSec,
                spans: summary.spans,
              });
            }
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }

  const requestedDate = (options.date ?? '').trim();
  const selectedDate = (requestedDate && dates.some((d) => d.date === requestedDate))
    ? requestedDate
    : (dates[0]?.date ?? '');

  const segments: CameraArchiveSegment[] = [];
  let dayTotalBytes = 0;

  if (videoLocationExists && selectedDeviceId && selectedDate) {
    const dayDir = join(cfg.videoLocation, selectedDeviceId, selectedDate);
    try {
      const files = readdirSync(dayDir).filter((f) => FILE_RE.test(f)).sort();
      const rawItems: {
        file: string;
        startSec: number;
        sizeBytes: number;
        mtimeMs: number;
        ext: 'webm' | 'mp4';
      }[] = [];

      for (const file of files) {
        const m = FILE_RE.exec(file);
        if (!m) continue;
        const hh = Number.parseInt(m[4], 10);
        const mm = Number.parseInt(m[5], 10);
        const ss = Number.parseInt(m[6], 10);
        if (hh > 23 || mm > 59 || ss > 59) continue;
        let st;
        try {
          st = statSync(join(dayDir, file));
        } catch {
          continue;
        }
        // Skip empty 0-byte or actively-opening incomplete segments
        if (!st.isFile() || st.size < 4096) continue;
        if (nowMs - st.mtimeMs < 1500 && st.size < 250_000) continue;

        rawItems.push({
          file,
          startSec: hh * 3600 + mm * 60 + ss,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          ext: m[7].toLowerCase() === 'mp4' ? 'mp4' : 'webm',
        });
      }

      for (let i = 0; i < rawItems.length; i++) {
        const cur = rawItems[i];
        const next = rawItems[i + 1];
        const gap = next ? next.startSec - cur.startSec : 10;
        const durationSec = gap >= 1 && gap <= 12 ? gap : 10;
        const endSec = Math.min(86_400, cur.startSec + durationSec);
        dayTotalBytes += cur.sizeBytes;
        segments.push({
          file: cur.file,
          startSec: cur.startSec,
          endSec,
          durationSec,
          startLabel: formatSecOfDay(cur.startSec),
          sizeBytes: cur.sizeBytes,
          ext: cur.ext,
        });
      }
    } catch { /* ignore */ }
  }

  // Merge contiguous segments (gap <= 25s) into visual timeline spans
  const spans: CameraArchiveSpan[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const prev = spans.at(-1);
    if (prev && seg.startSec - prev.endSec <= 25) {
      prev.endSec = Math.max(prev.endSec, seg.endSec);
      prev.segmentCount += 1;
      prev.lastIndex = i;
    } else {
      spans.push({
        startSec: seg.startSec,
        endSec: seg.endSec,
        segmentCount: 1,
        firstIndex: i,
        lastIndex: i,
      });
    }
  }

  // 24-hour summary buckets (kept for snapshot API compatibility)
  const hours: CameraArchiveHourBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    segmentCount: 0,
    totalBytes: 0,
    firstIndex: -1,
  }));
  let dayCoveredSeconds = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const h = Math.max(0, Math.min(23, Math.floor(seg.startSec / 3600)));
    const bucket = hours[h];
    if (bucket.firstIndex === -1) bucket.firstIndex = i;
    bucket.segmentCount += 1;
    bucket.totalBytes += seg.sizeBytes;
    dayCoveredSeconds += seg.durationSec;
  }

  // Keep selected date entry in sync with statSync-verified playable segments
  const activeDateEntry = dates.find((d) => d.date === selectedDate);
  if (activeDateEntry) {
    activeDateEntry.segmentCount = segments.length;
    activeDateEntry.coveredSeconds = dayCoveredSeconds;
    activeDateEntry.firstSec = segments.length > 0 ? segments[0].startSec : null;
    activeDateEntry.lastSec = segments.length > 0 ? segments[segments.length - 1].endSec : null;
    activeDateEntry.spans = spans.map((s) => ({ startSec: s.startSec, endSec: s.endSec }));
  }

  const totalSegmentCount = dates.reduce((sum, d) => sum + d.segmentCount, 0);
  const totalCoveredSeconds = dates.reduce((sum, d) => sum + d.coveredSeconds, 0);
  const recordedDateSet = new Set(dates.map((d) => d.date));
  const allEvents = recordedDateSet.size > 0
    ? allDiskEvents.filter((ev) => recordedDateSet.has(ev.date))
    : allDiskEvents;
  const events = allDiskEvents.filter((ev) => ev.date === selectedDate);
  const usedStorageBytes = dates.length === 0
    ? 0
    : dates.length === 1
      ? dayTotalBytes
      : Math.max(activeDevice?.usedStorageBytes ?? 0, dayTotalBytes);
  const disk = readDiskSpace(cfg.videoLocation);
  const estimatedDailyBytes = totalCoveredSeconds >= 3600
    ? Math.round((usedStorageBytes / totalCoveredSeconds) * 86_400)
    : dayCoveredSeconds >= 600
      ? Math.round((dayTotalBytes / dayCoveredSeconds) * 86_400)
      : 0;

  return {
    generatedAt: nowMs,
    videoLocation: cfg.videoLocation,
    videoLocationExists,
    devices: cfg.devices,
    selectedDeviceId,
    selectedDeviceName,
    dates,
    selectedDate,
    segments,
    spans,
    hours,
    events,
    allEvents,
    dayTotalBytes,
    dayCoveredSeconds,
    totalSegmentCount,
    totalCoveredSeconds,
    estimatedDailyBytes,
    diskFreeBytes: disk.freeBytes,
    diskTotalBytes: disk.totalBytes,
    retentionPolicy: cfg.retentionPolicy,
    maxVideoDays: activeDevice?.maxVideoDays ?? cfg.globalMaxDays,
    maxVideoSizeGb: activeDevice?.maxVideoSizeGb ?? cfg.globalMaxGb,
    usedStorageBytes,
    recorderType: activeDevice?.recorderType ?? 'UNKNOWN',
  };
}

export function resolveCameraEventImage(input: {
  deviceId: string;
  file: string;
  dataDir?: string;
}): { absPath: string; contentType: string } | null {
  const deviceId = input.deviceId.trim();
  const file = input.file.trim();
  if (!DEVICE_ID_RE.test(deviceId) || !EVENT_IMAGE_RE.test(file)) return null;

  const eventsRoot = resolve(input.dataDir ?? resolveYawcamDataDir(), 'events');
  const absPath = resolve(eventsRoot, deviceId, file);
  const rootPrefix = eventsRoot.endsWith(sep) ? eventsRoot : `${eventsRoot}${sep}`;
  if (!absPath.toLowerCase().startsWith(rootPrefix.toLowerCase())) return null;
  if (!existsSync(absPath)) return null;

  try {
    const st = statSync(absPath);
    if (!st.isFile() || st.size <= 0) return null;
    const contentType = file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    return { absPath, contentType };
  } catch {
    return null;
  }
}

export function resolveCameraRecordingFile(input: {
  deviceId: string;
  date: string;
  file: string;
  dataDir?: string;
}): { absPath: string; file: string; ext: 'webm' | 'mp4'; size: number; mtimeMs: number } | null {
  const deviceId = input.deviceId.trim();
  const date = input.date.trim();
  const file = input.file.trim();
  if (!DEVICE_ID_RE.test(deviceId) || !DATE_RE.test(date) || !FILE_RE.test(file)) return null;

  const { videoLocation } = readYawcamArchiveConfig(input.dataDir);
  const rootAbs = resolve(videoLocation);
  const absPath = resolve(rootAbs, deviceId, date, file);
  const rootPrefix = rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`;
  if (!absPath.toLowerCase().startsWith(rootPrefix.toLowerCase())) return null;
  if (!existsSync(absPath)) return null;

  try {
    const st = statSync(absPath);
    if (!st.isFile() || st.size <= 0) return null;
    const ext = file.toLowerCase().endsWith('.mp4') ? 'mp4' : 'webm';
    return { absPath, file, ext, size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}
