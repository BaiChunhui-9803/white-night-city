import { addCalendarDays, dateCount, dayMilliseconds, midnight, mondayOf, stepCalendarMonth, weekdays, type Dates } from './dispatch.ts';
import type { BiweeklyPeriod } from './biweekly.ts';

export const attendancePeriods = { day: 'Day', week: 'Week', biweekly: 'Biweekly', month: 'Month' } as const;
export type AttendancePeriod = keyof typeof attendancePeriods;
export const attendanceSlots = ['Morning in', 'Morning out', 'Afternoon in', 'Afternoon out', 'Evening in', 'Evening out'] as const;
export const attendanceShifts = [
  { id: 'morning', label: 'Morning', limit: 5 * 3_600_000 },
  { id: 'afternoon', label: 'Afternoon', limit: 3.5 * 3_600_000 },
  { id: 'evening', label: 'Evening', limit: Infinity },
] as const;
export const attendanceLabels = {
  normal: 'Normal', late: 'Late', early: 'Early leave', unsigned: 'Not signed',
  trip: 'Business trip', leave: 'Leave', rest: 'Rest day', other: 'Other',
} as const;

export interface AttendancePunch {
  time: string | null;
  state: keyof typeof attendanceLabels | null;
}

export interface AttendanceDay {
  date: string;
  punches: AttendancePunch[];
}

export interface AttendanceReport {
  period: AttendancePeriod;
  dates: Dates;
  days: AttendanceDay[];
  biweekly?: BiweeklyPeriod;
  currentPeriodId?: number;
  source: 'day-detail' | 'query' | 'statistics';
}

export function attendanceIntervals(day: AttendanceDay) {
  const startOfDay = midnight(day.date);
  const offset = (time: string) => {
    const [hours, minutes, seconds = 0] = time.split(':').map(Number);
    return (hours * 3600 + minutes * 60 + seconds) * 1000;
  };
  return attendanceShifts.map(({ id, limit }, index) => {
    const checkIn = day.punches[index * 2]?.time;
    const checkOut = day.punches[index * 2 + 1]?.time;
    if (!checkIn || !checkOut) return null;
    const from = startOfDay + offset(checkIn);
    let to = startOfDay + offset(checkOut);
    if (id === 'evening' && to < from) to += dayMilliseconds;
    return to >= from ? { from, to, credited: Math.min(to - from, limit) } : null;
  });
}

export function attendanceDuration(ms: number, compact = false) {
  const minutes = Math.floor(ms / 60_000);
  if (ms > 0 && !minutes) return '<1m';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return rest + 'm';
  return rest ? hours + 'h' + (compact ? '' : ' ') + rest + 'm' : hours + 'h';
}

export function attendanceWeekRanges(dates: Dates): Dates[] {
  return Array.from({ length: Math.ceil(dateCount(dates) / 7) }, (_, week) => {
    const from = addCalendarDays(dates.from, week * 7);
    const last = addCalendarDays(from, 6);
    return { from, to: last < dates.to ? last : dates.to };
  });
}

export function attendanceWeekDays(report: AttendanceReport, dates: Dates = report.dates) {
  const days = new Map(report.days.map((day) => [day.date, day]));
  return Array.from({ length: dateCount(dates) }, (_, index) => {
    const date = addCalendarDays(dates.from, index);
    const weekday = weekdays[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7];
    const day = days.get(date);
    const shifts = day ? attendanceIntervals(day) : [];
    const total = shifts.some(Boolean) ? shifts.reduce((sum, interval) => sum + (interval?.credited ?? 0), 0) : null;
    return { weekday, date, shifts, total };
  });
}

export function stepAttendanceDate(period: Exclude<AttendancePeriod, 'biweekly'>, date: string, direction: -1 | 1) {
  if (period === 'month') return stepCalendarMonth(date.slice(0, 7), direction) + '-01';
  if (period === 'week') return addCalendarDays(mondayOf(date), direction * 7);
  return addCalendarDays(date, direction);
}
