import calendar from 'chinese-days/dist/chinese-days.json' with { type: 'json' };
import { attendanceIntervals, type AttendanceDay } from '../data/attendance.ts';
import { workWeights, type ClockSpan, type WorkDay, type WorkReport, type WorkTurn } from '../data/dispatch-work.ts';
import { addCalendarDays, categories, dateCount, dayMilliseconds, midnight, portalDay, type Dates, type Metric, type TaskCategory } from '../data/dispatch.ts';

const categoryIds = Object.keys(categories) as TaskCategory[];
const holidays: Record<string, string> = calendar.holidays;
const holidayYears = new Set(Object.keys(holidays).map((date) => date.slice(0, 4)));
const metrics = ['milliseconds', 'exchanges', 'tokens'] as const;
const emptyTotals = () => ({ milliseconds: 0, exchanges: 0, tokens: 0 });

function offDay(date: string) {
  if (Object.hasOwn(holidays, date)) return holidays[date].split(',')[0];
  const weekday = new Date(date + 'T12:00:00Z').getUTCDay();
  return weekday === 0 || weekday === 6 ? 'Weekend' : null;
}

function merge(spans: ClockSpan[]) {
  const result: ClockSpan[] = [];
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    const last = result.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else result.push([from, to]);
  }
  return result;
}

export function buildWorkReport(dates: Dates, attendance: AttendanceDay[], turns: WorkTurn[], now = Date.now()): WorkReport {
  const today = portalDay(new Date(now));
  const to = dates.to < today ? dates.to : today;
  if (dates.from > to) return { shares: null, days: [], missingHolidayYear: false };
  const from = midnight(dates.from);
  const until = Math.min(midnight(to) + dayMilliseconds, now);
  const records = new Map(attendance.map((day) => [day.date, attendanceIntervals(day)]));
  const days = Array.from({ length: dateCount({ from: dates.from, to }) }, (_, index): WorkDay => {
    const date = addCalendarDays(dates.from, index);
    const reason = offDay(date);
    const start = from + index * dayMilliseconds;
    const visibleUntil = Math.min(dayMilliseconds, until - start);
    const previous = addCalendarDays(date, -1);
    const spans: ClockSpan[] = [];
    if (!reason) {
      // An evening shift recorded on the preceding working day can extend past midnight.
      for (const interval of [...(offDay(previous) ? [] : records.get(previous) ?? []), ...(records.get(date) ?? [])]) {
        if (!interval) continue;
        const a = Math.max(0, interval.from - start), b = Math.min(visibleUntil, interval.to - start);
        if (a < b) spans.push([a, b]);
      }
    }
    return { date, reason, work: merge(spans), activity: { research: [], minigame: [], misc: [] }, elapsed: 0, workElapsed: 0, visibleUntil };
  });

  const totals = emptyTotals();
  const weighted = { research: emptyTotals(), minigame: emptyTotals(), misc: emptyTotals() };
  const add = (category: TaskCategory, metric: Metric, value: number, duringWork: number) => {
    totals[metric] += value;
    weighted[category][metric] += duringWork * workWeights.work + (value - duringWork) * workWeights.off;
  };
  const indexAt = (timestamp: number) => Math.floor((timestamp - from) / dayMilliseconds);
  const tallyPoint = (category: TaskCategory, metric: 'exchanges' | 'tokens', value: number, at: number) => {
    if (!value || at < from || at >= until) return;
    const index = indexAt(at);
    const clock = at - from - index * dayMilliseconds;
    add(category, metric, value, days[index].work.some(([a, b]) => a <= clock && clock < b) ? value : 0);
  };

  for (const { category, started, ended, exchanges, tokens, usageAt } of turns) {
    if (!Object.hasOwn(weighted, category)) continue;
    tallyPoint(category, 'exchanges', exchanges, ended);
    tallyPoint(category, 'tokens', tokens, usageAt);
    const start = Math.max(from, started), end = Math.min(until, ended);
    if (started <= 0 || end <= start) continue;
    for (let index = indexAt(start); index <= indexAt(end - 1); index++) {
      const day = days[index];
      const midnightAt = from + index * dayMilliseconds;
      const a = Math.max(0, start - midnightAt), b = Math.min(day.visibleUntil, end - midnightAt);
      const overlap = day.work.reduce((sum, [left, right]) => sum + Math.max(0, Math.min(right, b) - Math.max(left, a)), 0);
      day.activity[category].push([a, b]);
      day.elapsed += b - a;
      day.workElapsed += overlap;
      add(category, 'milliseconds', b - a, overlap);
    }
  }
  for (const day of days) for (const category of categoryIds) day.activity[category] = merge(day.activity[category]);

  const included = metrics.filter((metric) => totals[metric] > 0);
  const average = (category: TaskCategory) => included.reduce((sum, metric) => sum + weighted[category][metric] / totals[metric], 0) / included.length;
  let shares: WorkReport['shares'] = null;
  if (included.length) {
    shares = { research: average('research'), minigame: average('minigame'), misc: average('misc') };
    const sum = shares.research + shares.minigame + shares.misc;
    for (const category of categoryIds) shares[category] /= sum;
  }
  return { shares, days, missingHolidayYear: days.some(({ date }) => !holidayYears.has(date.slice(0, 4))) };
}
