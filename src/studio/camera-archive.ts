import { existsSync, openSync, readSync, closeSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type {
  CameraArchiveDateEntry,
  CameraArchiveDevice,
  CameraArchiveEvent,
  CameraArchiveHourBucket,
  CameraArchiveSegment,
  CameraArchiveSnapshot,
  CameraArchiveSpan,
} from '../data/camera-types.ts';
import { resolveYawcamDataDir } from './camera-service.ts';

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^video-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.(webm|mp4)$/i;
const EVENT_IMAGE_RE = /^image-(\d+)\.(jpg|jpeg|png)$/i;
const LOG_TRIGGER_RE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.\d+\s+.*?DetectorThread\s*-\s*(.+?):\s*Motion detector (triggered!|not triggered any more!)/;

interface RawYawcamSettings {
  storage?: { videoLocation?: string };
  globalCleaner?: {
    useMaxVideoDays?: boolean;
    maxVideoDays?: number;
    useMaxVideoSize?: boolean;
    maxVideoSizeInGB?: number;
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
  const globalMaxDays = gc?.useMaxVideoDays && typeof gc.maxVideoDays === 'number' ? gc.maxVideoDays : null;
  const globalMaxGb = gc?.useMaxVideoSize && typeof gc.maxVideoSizeInGB === 'number' ? gc.maxVideoSizeInGB : null;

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

  return { videoLocation, devices, globalMaxDays, globalMaxGb };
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

function readLogTriggerSpans(dataDir: string, targetDate: string, targetDeviceName: string): LogTriggerSpan[] {
  if (!targetDate) return [];
  const logPath = join(dataDir, 'logs', 'yawcam.log');
  if (!existsSync(logPath)) return [];
  try {
    const st = statSync(logPath);
    const maxBytes = 512 * 1024;
    const readLen = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(readLen);
    const fd = openSync(logPath, 'r');
    try {
      readSync(fd, buf, 0, readLen, Math.max(0, st.size - readLen));
    } finally {
      closeSync(fd);
    }
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const spans: LogTriggerSpan[] = [];
    const openByDevice = new Map<string, { date: string; startSec: number; deviceName: string }>();
    const targetLower = targetDeviceName.trim().toLowerCase();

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
        if (opened && opened.date === targetDate) {
          const endSec = date === targetDate && sec >= opened.startSec ? sec : Math.min(86_400, opened.startSec + 15);
          spans.push({
            date: opened.date,
            startSec: opened.startSec,
            endSec: Math.max(opened.startSec + 2, endSec),
            deviceName: opened.deviceName,
          });
        }
      }
    }
    // Include any currently-active unclosed trigger on targetDate
    for (const opened of openByDevice.values()) {
      if (opened.date === targetDate) {
        spans.push({
          date: opened.date,
          startSec: opened.startSec,
          endSec: Math.min(86_400, opened.startSec + 15),
          deviceName: opened.deviceName,
        });
      }
    }
    return spans;
  } catch {
    return [];
  }
}

function listDiskEventsForDate(
  dataDir: string,
  deviceId: string,
  deviceName: string,
  targetDate: string,
): CameraArchiveEvent[] {
  if (!deviceId || !targetDate) return [];
  const evDir = join(dataDir, 'events', deviceId);
  if (!existsSync(evDir)) return [];

  const logSpans = readLogTriggerSpans(dataDir, targetDate, deviceName);
  const usedLogIdx = new Set<number>();
  const events: CameraArchiveEvent[] = [];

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
      if (date !== targetDate) continue;

      // Match closest log trigger within ±20s for exact start & end duration
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < logSpans.length; i++) {
        if (usedLogIdx.has(i)) continue;
        const dist = Math.abs(logSpans[i].startSec - sec);
        if (dist <= 20 && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }

      let startSec = sec;
      let endSec = Math.min(86_400, sec + 10);
      if (bestIdx >= 0) {
        usedLogIdx.add(bestIdx);
        startSec = logSpans[bestIdx].startSec;
        endSec = logSpans[bestIdx].endSec;
      }
      const durationSec = Math.max(1, endSec - startSec);
      const q = new URLSearchParams({ device: deviceId, file });
      events.push({
        id: m[1],
        imageFile: file,
        date,
        startSec,
        endSec,
        durationSec,
        startLabel: formatSecOfDay(startSec),
        detections: [],
        imageUrl: `/studio/camera-event-image?${q.toString()}`,
      });
    }
  } catch { /* ignore */ }

  events.sort((a, b) => a.startSec - b.startSec || Number(a.id) - Number(b.id));
  return events;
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
          let count = 0;
          try {
            const files = readdirSync(join(devDir, dateName));
            for (const f of files) {
              if (FILE_RE.test(f)) count++;
            }
          } catch { /* ignore */ }
          if (count > 0) dates.push({ date: dateName, segmentCount: count });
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

  // 24-hour summary buckets for quick jump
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

  const usedStorageBytes = Math.max(activeDevice?.usedStorageBytes ?? 0, dayTotalBytes);
  const events = listDiskEventsForDate(resolvedDataDir, selectedDeviceId, selectedDeviceName, selectedDate);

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
    dayTotalBytes,
    dayCoveredSeconds,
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
