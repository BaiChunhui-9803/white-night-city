import calendar from 'chinese-days/dist/chinese-days.json' with { type: 'json' };
import { attendanceIntervals, type AttendanceDay } from '../data/attendance.ts';
import { workWeights, type ClockSpan, type WorkActivitySpan, type WorkDay, type WorkReport, type WorkTurn } from '../data/dispatch-work.ts';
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

function conversationSpans(spans: WorkActivitySpan[]) {
  const changes = spans.flatMap(({ from, to, conversationIds }) => conversationIds.flatMap((id) => [
    { at: from, id, delta: 1 }, { at: to, id, delta: -1 },
  ])).sort((a, b) => a.at - b.at);
  const active = new Map<string, number>();
  const result: WorkActivitySpan[] = [];
  let previous = changes[0]?.at ?? 0;
  for (const { at, id, delta } of changes) {
    if (previous < at && active.size) {
      const conversationIds = [...active.keys()].sort();
      const last = result.at(-1);
      if (last?.to === previous && last.conversationIds.length === conversationIds.length
          && last.conversationIds.every((value, index) => value === conversationIds[index])) last.to = at;
      else result.push({ from: previous, to: at, conversationIds });
    }
    previous = at;
    const count = (active.get(id) ?? 0) + delta;
    if (count) active.set(id, count);
    else active.delete(id);
  }
  return result;
}

export function buildWorkReport(dates: Dates, attendance: AttendanceDay[], turns: WorkTurn[], now = Date.now()): WorkReport {
  const today = portalDay(new Date(now));
  const to = dates.to < today ? dates.to : today;
  if (dates.from > to) return { shares: null, days: [], conversationShares: {}, conversationTitles: {}, pendingConversationIds: [], missingHolidayYear: false };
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

  const allTotals = emptyTotals();
  const assignedTotals = emptyTotals();
  const weighted = { research: emptyTotals(), minigame: emptyTotals(), misc: emptyTotals() };
  const byConversation = new Map<string, ReturnType<typeof emptyTotals>>();
  const pendingIds = new Set<string>();
  const add = (conversation: string, category: TaskCategory | null, metric: Metric, value: number, duringWork: number) => {
    const result = duringWork * workWeights.work + (value - duringWork) * workWeights.off;
    allTotals[metric] += value;
    if (category && Object.hasOwn(weighted, category)) {
      assignedTotals[metric] += value;
      weighted[category][metric] += result;
    } else {
      pendingIds.add(conversation);
    }
    let subtotal = byConversation.get(conversation);
    if (!subtotal) { subtotal = emptyTotals(); byConversation.set(conversation, subtotal); }
    subtotal[metric] += result;
  };
  const indexAt = (timestamp: number) => Math.floor((timestamp - from) / dayMilliseconds);
  const tallyPoint = (conversation: string, category: TaskCategory | null, metric: 'exchanges' | 'tokens', value: number, at: number) => {
    if (!value || at < from || at >= until) return;
    const index = indexAt(at);
    const clock = at - from - index * dayMilliseconds;
    add(conversation, category, metric, value, days[index].work.some(([a, b]) => a <= clock && clock < b) ? value : 0);
  };

  const conversationTitles = new Map<string, string>();
  for (const { conversationId, title, category, started, ended, exchanges, tokens, usageAt } of turns) {
    const assignedCategory = category && Object.hasOwn(weighted, category) ? category : null;
    if (!assignedCategory) pendingIds.add(conversationId);
    tallyPoint(conversationId, assignedCategory, 'exchanges', exchanges, ended);
    tallyPoint(conversationId, assignedCategory, 'tokens', tokens, usageAt);
    const start = Math.max(from, started), end = Math.min(until, ended);
    if (started <= 0 || end <= start) continue;
    conversationTitles.set(conversationId, title);
    for (let index = indexAt(start); index <= indexAt(end - 1); index++) {
      const day = days[index];
      const midnightAt = from + index * dayMilliseconds;
      const a = Math.max(0, start - midnightAt), b = Math.min(day.visibleUntil, end - midnightAt);
      const overlap = day.work.reduce((sum, [left, right]) => sum + Math.max(0, Math.min(right, b) - Math.max(left, a)), 0);
      if (assignedCategory) {
        day.activity[assignedCategory].push({ from: a, to: b, conversationIds: [conversationId] });
      }
      day.elapsed += b - a;
      day.workElapsed += overlap;
      add(conversationId, assignedCategory, 'milliseconds', b - a, overlap);
    }
  }
  for (const day of days) for (const category of categoryIds) day.activity[category] = conversationSpans(day.activity[category]);

  const includedAssigned = metrics.filter((metric) => assignedTotals[metric] > 0);
  const averageAssigned = (amounts: ReturnType<typeof emptyTotals>) =>
    includedAssigned.reduce((sum, metric) => sum + amounts[metric] / assignedTotals[metric], 0) / includedAssigned.length;
  let shares: WorkReport['shares'] = null;
  if (includedAssigned.length) {
    const raw = {
      research: averageAssigned(weighted.research),
      minigame: averageAssigned(weighted.minigame),
      misc: averageAssigned(weighted.misc),
    };
    const sum = raw.research + raw.minigame + raw.misc;
    if (sum > 0) {
      shares = { research: raw.research / sum, minigame: raw.minigame / sum, misc: raw.misc / sum };
    }
  }

  const includedAll = metrics.filter((metric) => allTotals[metric] > 0);
  const averageAll = (amounts: ReturnType<typeof emptyTotals>) =>
    includedAll.reduce((sum, metric) => sum + amounts[metric] / allTotals[metric], 0) / includedAll.length;
  let conversationShares: WorkReport['conversationShares'] = {};
  if (includedAll.length) {
    const rawConvs = [...byConversation].map(([id, amounts]) => [id, averageAll(amounts)] as const);
    const convSum = rawConvs.reduce((s, [, v]) => s + v, 0);
    if (convSum > 0) {
      conversationShares = Object.fromEntries(rawConvs.map(([id, v]) => [id, v / convSum]));
    }
  }

  return {
    shares,
    days,
    conversationShares,
    conversationTitles: Object.fromEntries(conversationTitles),
    pendingConversationIds: [...pendingIds],
    missingHolidayYear: days.some(({ date }) => !holidayYears.has(date.slice(0, 4))),
  };
}
