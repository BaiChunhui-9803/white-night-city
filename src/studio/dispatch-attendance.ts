import { attendanceSlots, type AttendanceDay, type AttendancePeriod, type AttendancePunch, type AttendanceReport } from '../data/attendance.ts';
import { addCalendarDays, mondayOf, monthDates, portalDay, validDay, type Dates } from '../data/dispatch.ts';
import {
  attendanceApiBase, inspectAttendanceToken, noteAttendanceError, noteAttendanceVerified,
  resolveAttendanceCredentials, updateAttendanceSessionFromHeaders,
} from './attendance-auth.ts';

const pageSize = 100;
const cacheMs = 5 * 60_000;
type Cached<T> = { expiresAt: number; result: Promise<T> };
const reports = new Map<string, Cached<AttendanceReport>>();
const pages = new Map<string, Cached<{ total: number; days: AttendanceDay[] }>>();
const sourceSlots = ['上午上班卡', '上午下班卡', '下午上班卡', '下午下班卡', '晚上上班卡', '晚上下班卡'];
const EXPIRED_CODES = new Set([50008, 50012, 50014]);

const states = new Map<string, AttendancePunch['state']>([
  ['normal', 'normal'], ['late', 'late'], ['seriouslate', 'late'], ['early', 'early'],
  ['earlyleave', 'early'], ['notsigned', 'unsigned'], ['not signed', 'unsigned'],
  ['business trip', 'trip'], ['leave', 'leave'], ['rest', 'rest'], ['rest day', 'rest'],
]);

export function clearAttendanceCache() {
  reports.clear();
  pages.clear();
}

export class AttendanceError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function credentials() {
  const resolved = resolveAttendanceCredentials();
  if (!resolved) throw new AttendanceError('Attendance credentials are missing from the local environment.', 503);
  const parsed = inspectAttendanceToken(resolved.token);
  if (!parsed) throw new AttendanceError('The local attendance token is invalid.', 503);
  if (parsed.expiresAt !== null && parsed.expiresAt <= Date.now()) {
    throw new AttendanceError('Attendance authorization has expired. Update the local token and refresh.', 401);
  }
  return { dingtalkId: parsed.dingtalkId, token: resolved.token, secret: resolved.secret };
}

type Credentials = ReturnType<typeof credentials>;
type Row = Record<string, unknown>;

async function request(path: string, auth: Credentials, fields: Row) {
  const init: RequestInit = {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Token': auth.token, 'X-Secret': auth.secret },
    body: JSON.stringify({ ...fields, dingtalkId: auth.dingtalkId }),
  };
  const url = `${attendanceApiBase()}/attendance/${path}`;
  const send = () => fetch(url, { ...init, signal: AbortSignal.timeout(6_000) });
  const response = await send().catch(send).catch(() => {
    throw new AttendanceError('The attendance service could not be reached.', 502);
  });
  if (response.status === 401 || response.status === 403) {
    const message = 'The attendance service rejected the local credentials.';
    noteAttendanceError(message);
    throw new AttendanceError(message, 401);
  }
  const body = await response.json().catch(() => null);
  if (typeof body?.code === 'number' && EXPIRED_CODES.has(body.code)) {
    const message = 'Attendance authorization has expired. Update the local token and refresh.';
    noteAttendanceError(message);
    throw new AttendanceError(message, 401);
  }
  if (!response.ok || body?.code !== 20041) throw new AttendanceError('The attendance service could not return these records.', 502);
  const renewed = updateAttendanceSessionFromHeaders(response.headers.get('x-token'), response.headers.get('x-secret'));
  if (!renewed) noteAttendanceVerified();
  return body.data as unknown;
}

function record(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
}

function punch(time: unknown, state: unknown): AttendancePunch {
  return {
    time: typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time) ? time : null,
    state: typeof state === 'string' && state.trim() ? states.get(state.trim().toLowerCase()) ?? 'other' : null,
  };
}

function ownDays(rows: unknown[], userId: number) {
  const days: AttendanceDay[] = [];
  for (const item of rows) {
    const row = record(item);
    if (!row || String(row.dingtalkId) !== String(userId) || typeof row.date !== 'string'
        || !validDay(row.date) || !('checktime1' in row || 'state1' in row)) continue;
    const punches = attendanceSlots.map((_, index) => punch(row['checktime' + (index + 1)], row['state' + (index + 1)]));
    days.push({ date: row.date, punches });
  }
  return days;
}

async function cached<T>(cache: Map<string, Cached<T>>, key: string, refresh: boolean, load: () => Promise<T>) {
  const saved = cache.get(key);
  if (saved && (saved.expiresAt === Infinity || !refresh && Date.now() < saved.expiresAt)) return saved.result;
  const entry = { expiresAt: Infinity, result: load() };
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  try {
    const result = await entry.result;
    entry.expiresAt = Date.now() + cacheMs;
    return result;
  } catch (error) {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  }
}

async function queryDays(auth: Credentials, dates: Dates, refresh: boolean) {
  const page = (number: number) => cached(pages, `${auth.dingtalkId}/${number}`, refresh, async () => {
    const data = record(await request('query?currentPage=' + number + '&pageSize=' + pageSize, auth, {}));
    const total = data?.totalCount;
    if (!data || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.rows)) {
      throw new AttendanceError('The attendance history response has an unexpected format.', 502);
    }
    return { total, days: ownDays(data.rows, auth.dingtalkId) };
  });
  const first = await page(1);
  const days = new Map<string, AttendanceDay>();
  const include = (items: AttendanceDay[]) => {
    for (const item of items) if (item.date >= dates.from && item.date <= dates.to) days.set(item.date, item);
  };
  include(first.days);
  // The query returns oldest records first. Walk back from its newest page until the range is covered.
  if ((first.days.at(-1)?.date ?? '') < dates.to) {
    for (let number = Math.ceil(first.total / pageSize); number > 1; number--) {
      const next = await page(number);
      include(next.days);
      if (next.days.some(({ date }) => date <= dates.from)) break;
    }
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function readAttendanceRange(dates: Dates, refresh = false) {
  return queryDays(credentials(), dates, refresh);
}

async function report(period: AttendancePeriod, dates: Dates, auth: Credentials, refresh: boolean): Promise<AttendanceReport> {
  if (period === 'day') {
    const data = await request('dayDetail', auth, { date: dates.from });
    if (!Array.isArray(data)) throw new AttendanceError('The daily attendance response has an unexpected format.', 502);
    const slots = new Map(data.map(record).filter((item): item is Row => item !== null).map((item) => [item.signRun, item]));
    const punches = sourceSlots.map((slot) => punch(slots.get(slot)?.signTime, slots.get(slot)?.signState));
    return { period, dates, days: [{ date: dates.from, punches }], source: 'day-detail' };
  }
  if (period === 'month') {
    try {
      const data = await request('statistics', auth, { date: dates.from.slice(0, 7) });
      const rows = Array.isArray(data) ? data : record(data)?.rows;
      if (Array.isArray(rows)) {
        const days = ownDays(rows, auth.dingtalkId).filter(({ date }) => date >= dates.from && date <= dates.to);
        if (days.length) return { period, dates, days, source: 'statistics' };
      }
    } catch (error) {
      if (!(error instanceof AttendanceError) || error.status !== 502) throw error;
    }
  }
  return { period, dates, days: await queryDays(auth, dates, refresh), source: 'query' };
}

export async function readAttendance(period: Exclude<AttendancePeriod, 'biweekly'>, date: string, refresh = false) {
  if (!validDay(date) || date > portalDay()) throw new AttendanceError('Choose an attendance date up to today.', 400);
  const auth = credentials();
  const monday = mondayOf(date);
  const dates = period === 'day' ? { from: date, to: date } : period === 'week'
    ? { from: monday, to: addCalendarDays(monday, 6) } : monthDates(date.slice(0, 7));
  const key = auth.dingtalkId + '/' + period + '/' + dates.from;
  return cached(reports, key, refresh, () => report(period, dates, auth, refresh));
}
