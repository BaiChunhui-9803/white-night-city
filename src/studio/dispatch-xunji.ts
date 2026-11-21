import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { contentDirectory } from '../db/content.ts';
import { addCalendarDays, dateCount, portalDay, validDay, type Dates, type TrainingSessionDetail, type WorkoutMovement,
  type WorkoutValue } from '../data/dispatch.ts';
import { cacheTraining, DispatchInputError, lastTrainingDays, trainingDetail, trainingStats } from './dispatch-db.ts';
import { saveXunjiExecution } from './skill-execution.ts';
import type { SkillInvocationContext } from './codex-activity.ts';
import { noteRefresh, refreshControl } from './refresh-control.ts';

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

function nameOf(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 140) : fallback;
}

function movementValues(data: Obj): WorkoutValue[] {
  const values: WorkoutValue[] = [];
  const metrics = data.metrics && typeof data.metrics === 'object' ? data.metrics as Obj : {};
  const load = numeric(data.weight_kg ?? data.weight);
  const unit = data.weight_kg !== undefined || data.unit === 'kg' ? ' kg' : data.unit === 'lb' || data.unit === 'lbs' ? ' lb' : '';
  const reps = numeric(data.reps);
  const add = (label: string, value: number | null, suffix: string, positive = false) => {
    if (value !== null && (!positive || value > 0)) values.push({ label, value: String(value) + suffix });
  };
  if (data.selfWeight === true) values.push({ label: 'Load', value: load ? 'Bodyweight + ' + load + unit : 'Bodyweight' });
  else add('Weight', load, unit, true);
  add('Reps', reps, '', true);
  const elapsed = seconds(metrics.duration_s ?? metrics.workoutTime ?? data.duration_s);
  if (elapsed !== null && elapsed > 0) {
    const rounded = Math.round(elapsed);
    values.push({ label: 'Time', value: Math.floor(rounded / 60) + ':' + String(rounded % 60).padStart(2, '0') });
  }
  const length = distance({ ...data, ...metrics });
  add('Distance', length.distance, length.distanceUnit ? ' ' + length.distanceUnit : ' (unit unspecified)', true);
  add('Energy', numeric(metrics.kcal ?? metrics.calories), ' kcal', true);
  add('Avg HR', numeric(metrics.avgHeartRate), ' bpm', true);
  add('Peak HR', numeric(metrics.maxHeartRate), ' bpm', true);
  add('Rest', numeric(data.restSeconds), ' s', true);
  add('RPE', numeric(data.rpe), '', true);
  return values;
}

function workoutMovements(movements: Obj[]): WorkoutMovement[] {
  return movements.map((movement, movementIndex) => {
    const sets = collect(movement.sets).map((set, index) => {
      const parts = collect(set.items).map((item) => ({
        name: nameOf(item.name, 'Exercise'), values: movementValues((item.set ?? {}) as Obj),
      }));
      const label = parts.length ? 'Round ' + (index + 1) : set.setType === '热' ? 'Warm-up ' + (index + 1) : 'Set ' + (index + 1);
      return { label, values: movementValues(set), parts };
    }).filter((set) => set.values.length || set.parts.length);
    return { name: nameOf(movement.name, 'Exercise ' + (movementIndex + 1)), values: movementValues(movement), sets };
  });
}

export function parseTraining(day: string, payload: unknown): TrainingSessionDetail[] {
  const result = (payload as { res?: unknown })?.res;
  const records = Array.isArray(result) ? result : (result as { trains?: unknown })?.trains;
  if (!Array.isArray(records)) throw new DispatchInputError('The training service did not return records for this date.');
  return collect(records).map((record, index) => {
    const movements = collect(record.movements);
    const title = nameOf(record.title, 'Training session');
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
      startedAt, endedAt, seconds: clock ?? recorded, ...length, movements: workoutMovements(movements),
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
      cacheTraining(day, items, Date.now(), items);
      return true;
    } catch { return false; }
  })().finally(() => { inflight.delete(day); });
  inflight.set(day, request);
  return { succeeded: await request, executed: true };
}

export async function readTrainingDetail(day: unknown) {
  const today = portalDay();
  if (typeof day !== 'string' || !validDay(day) || day > today) throw new DispatchInputError('Choose a past or current training date.');
  const cached = trainingDetail(day);
  if (cached) return cached;
  const summary = trainingStats({ from: day, to: day }, trainingConnected());
  if (day < today && summary.checkedDays && !summary.items.length) return { day, sessions: [] };
  const key = trainingKey();
  if (!key) throw new DispatchInputError('Configure a local Xunji training credential to read this date.');
  const outcome = await fetchDay(day, key);
  if (outcome.executed) {
    if (day === today) noteRefresh('xunji', outcome.succeeded ? 'success' : 'failed');
    try { saveXunjiExecution(outcome.succeeded ? 'success' : 'failed'); } catch {}
  }
  const detail = trainingDetail(day);
  if (!detail) throw new DispatchInputError('Workout details are unavailable. Select this day again in a moment.');
  return detail;
}

export async function syncXunji(dates: Dates, onlyToday = false, context?: SkillInvocationContext, automatic = false) {
  const policy = refreshControl('xunji');
  if (automatic && (!policy.enabled || Date.now() - (policy.lastRun?.at ?? 0) < policy.seconds * 1000)) {
    return { fetched: 0, cached: 0, failed: 0, activityRecorded: null };
  }
  const key = trainingKey();
  if (!key) throw new DispatchInputError('No local Xunji training credential is configured.');
  const today = portalDay();
  const range = onlyToday || automatic ? { from: today, to: today } : { from: dates.from, to: dates.to > today ? today : dates.to };
  const count = dateCount(range);
  if (count < 1) return { fetched: 0, cached: 0, failed: 0, activityRecorded: null };
  if (count > 31) throw new DispatchInputError('Choose at most 31 days for one Xunji sync.');
  const stamps = lastTrainingDays(range);
  const days = Array.from({ length: count }, (_, i) => addCalendarDays(range.from, i));
  const pending = days.filter((day) => {
    const interval = automatic || day !== today ? policy.seconds * 1000 : remoteCooldown;
    return Date.now() - (stamps.get(day) ?? 0) >= interval;
  });
  let fetched = 0, executed = 0, confirmed = 0;
  let todayResult: 'success' | 'failed' | undefined;
  for (let i = 0; i < pending.length; i += 3) {
    const batch = pending.slice(i, i + 3);
    const outcome = await Promise.all(batch.map((day) => fetchDay(day, key)));
    const todayOutcome = outcome[batch.indexOf(today)];
    if (todayOutcome?.executed) todayResult = todayOutcome.succeeded ? 'success' : 'failed';
    fetched += outcome.filter((result) => result.succeeded).length;
    executed += outcome.filter((result) => result.executed).length;
    confirmed += outcome.filter((result) => result.executed && result.succeeded).length;
  }
  let activityRecorded: boolean | null = null;
  if (executed) {
    const outcome = confirmed === executed ? 'success' : confirmed ? 'partial' : 'failed';
    if (todayResult) noteRefresh('xunji', todayResult);
    try { activityRecorded = saveXunjiExecution(outcome, context); }
    catch { activityRecorded = false; }
  }
  return { fetched, cached: days.length - pending.length, failed: pending.length - fetched, activityRecorded };
}
