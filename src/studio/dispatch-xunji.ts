import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { contentDirectory } from '../db/content.ts';
import { addCalendarDays, dateCount, portalDay, type Dates, type TrainingItem } from '../data/dispatch.ts';
import { cacheTraining, DispatchInputError, lastTrainingDays } from './dispatch-db.ts';
import { saveXunjiExecution } from './skill-execution.ts';
import type { SkillInvocationContext } from './codex-activity.ts';

const endpoint = 'https://trains.xunjiapp.cn/api_trains_for_llm_v2';
const remoteCooldown = 30_000;
const inflight = new Map<string, Promise<boolean>>();
const lastAttempt = new Map<string, number>();
type Obj = Record<string, unknown>;
const collect = (value: unknown): Obj[] => Array.isArray(value) ? value.filter((item): item is Obj => !!item && typeof item === 'object') : [];

function trainingKey() {
  const configured = process.env.XUNJI_TRAINING_KEY?.trim() || process.env.XUNJI_TOKEN?.trim();
  if (configured) return configured;
  try { return readFileSync(join(contentDirectory(), 'xunji-training.key'), 'utf8').trim(); }
  catch { return ''; }
}

export const trainingConnected = () => !!trainingKey();

function numeric(input: unknown) {
  if (typeof input === 'number' || typeof input === 'string' && input.trim() !== '') {
    const value = Number(input);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

function seconds(value: unknown) {
  const plain = numeric(value);
  if (plain !== null) return plain;
  if (typeof value === 'string' && /^\d{1,3}:\d{2}(?::\d{2})?$/.test(value)) {
    return value.split(':').reduce((total, next) => total * 60 + Number(next), 0);
  }
  return null;
}

function workoutTimestamp(value: unknown) {
  const number = numeric(value);
  if (number !== null && number > 0) {
    const ms = Math.round(number >= 1e12 ? number : number * 1000);
    return ms <= 8_640_000_000_000_000 ? ms : null;
  }
  if (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function distance(data: Obj): { distance: number | null; distanceUnit: string | null } {
  if (numeric(data.distance_m) !== null) return { distance: numeric(data.distance_m), distanceUnit: 'm' };
  if (numeric(data.distance_km) !== null) return { distance: numeric(data.distance_km), distanceUnit: 'km' };
  const text = typeof data.distance === 'string' ? /^([\d.,]+)\s*(m|km|米|公里)$/i.exec(data.distance.trim()) : null;
  const value = numeric(text ? text[1].replace(',', '.') : data.distance);
  const unit = String(text?.[2] ?? data.distanceUnit ?? data.distance_unit ?? '');
  return { distance: value, distanceUnit: ({ '米': 'm', '公里': 'km', m: 'm', km: 'km' } as Record<string, string>)[unit.toLowerCase()] ?? null };
}

export function parseTraining(day: string, payload: unknown): TrainingItem[] {
  const result = (payload as { res?: unknown })?.res;
  const records = Array.isArray(result) ? result : (result as { trains?: unknown })?.trains;
  if (!Array.isArray(records)) throw new DispatchInputError('The training service did not return records for this date.');
  return collect(records).map((record, index) => {
    const movements = collect(record.movements);
    const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim().slice(0, 140) : 'Training session';
    const label = [title, ...movements.flatMap((item) => [item.name, item.recordPreset])].filter((item) => typeof item === 'string').join(' ');
    const kind = /swim|游泳|泳池|自由泳|蛙泳|蝶泳|仰泳/i.test(label) ? 'swimming'
      : movements.some((item) => collect(item.sets).some((set) => Object.hasOwn(set, 'reps') || Object.hasOwn(set, 'weight') || Object.hasOwn(set, 'weight_kg')))
      || /力量|健身|strength|gym/i.test(label) ? 'gym' : 'other';
    const metricGroups = movements.flatMap((item) => [item.metrics, ...collect(item.sets).map((set) => set.metrics)])
      .filter((item): item is Obj => !!item && typeof item === 'object');
    const startedAt = workoutTimestamp(record.start), candidateEnd = workoutTimestamp(record.end);
    const endedAt = startedAt !== null && candidateEnd !== null && candidateEnd < startedAt ? null : candidateEnd;
    const clock = startedAt !== null && endedAt !== null ? (endedAt - startedAt) / 1000 : null;
    const recorded = seconds(record.duration_s) ?? metricGroups.map((item) => seconds(item.duration_s) ?? seconds(item.workoutTime)).find((value) => value !== null) ?? null;
    const length = metricGroups.map(distance).find((item) => item.distance !== null) ?? { distance: null, distanceUnit: null };
    const identity = String(record.localid ?? [title, record.start, record.end, index].join('/'));
    return {
      id: createHash('sha256').update(day + '\0' + identity).digest('hex').slice(0, 32), day, title, kind,
      startedAt, endedAt, seconds: clock ?? recorded, ...length,
    };
  });
}

async function fetchDay(day: string, key: string) {
  const existing = inflight.get(day);
  if (existing) return { succeeded: await existing, executed: false };
  if (Date.now() - (lastAttempt.get(day) ?? 0) < remoteCooldown) return { succeeded: false, executed: false };
  lastAttempt.set(day, Date.now());
  const request = (async () => {
    try {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip' },
        body: JSON.stringify({ schema_version: 'train_open_api_v2', datestr: day, include_full_data: false }),
      });
      if (!response.ok) return false;
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.length > 2 * 1024 * 1024) return false;
      const body = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength: 2 * 1024 * 1024 }) : raw;
      const items = parseTraining(day, JSON.parse(body.toString('utf8')));
      cacheTraining(day, items);
      return true;
    } catch { return false; }
  })().finally(() => { inflight.delete(day); });
  inflight.set(day, request);
  return { succeeded: await request, executed: true };
}

export async function syncXunji(dates: Dates, onlyToday = false, context?: SkillInvocationContext) {
  const key = trainingKey();
  if (!key) throw new DispatchInputError('No local Xunji training credential is configured.');
  const today = portalDay();
  const range = onlyToday ? { from: today, to: today } : { from: dates.from, to: dates.to > today ? today : dates.to };
  const count = dateCount(range);
  if (count < 1) return { fetched: 0, cached: 0, failed: 0, activityRecorded: null };
  if (count > 31) throw new DispatchInputError('Choose at most 31 days for one Xunji sync.');
  const stamps = lastTrainingDays(range);
  const days = Array.from({ length: count }, (_, i) => addCalendarDays(range.from, i));
  const pending = days.filter((day) => Date.now() - (stamps.get(day) ?? 0) >= (onlyToday ? 285_000 : remoteCooldown));
  let fetched = 0, executed = 0, confirmed = 0;
  for (let i = 0; i < pending.length; i += 3) {
    const outcome = await Promise.all(pending.slice(i, i + 3).map((day) => fetchDay(day, key)));
    fetched += outcome.filter((result) => result.succeeded).length;
    executed += outcome.filter((result) => result.executed).length;
    confirmed += outcome.filter((result) => result.executed && result.succeeded).length;
  }
  let activityRecorded: boolean | null = null;
  if (executed) {
    try { activityRecorded = saveXunjiExecution(confirmed === executed ? 'success' : confirmed ? 'partial' : 'failed', context); }
    catch { activityRecorded = false; }
  }
  return { fetched, cached: days.length - pending.length, failed: pending.length - fetched, activityRecorded };
}
