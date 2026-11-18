export const categories = {
  research: { title: 'Personal research', color: '#7cc5bc', hue: 172 },
  minigame: { title: 'Mini-game development', color: '#d9b279', hue: 36 },
  misc: { title: 'Miscellaneous', color: '#a6a6cb', hue: 240 },
} as const;
export type TaskCategory = keyof typeof categories;
export type Metric = 'milliseconds' | 'exchanges' | 'tokens';
export interface Dates { from: string; to: string; }
export interface TaskStats {
  id: string;
  title: string;
  category: TaskCategory;
  milliseconds: number;
  exchanges: number;
  tokens: number;
}
export interface AgendaItem {
  id: number;
  title: string;
  day: string;
  start: string;
  end: string;
  notes: string;
  important: boolean;
  urgent: boolean;
  done: boolean;
}
export interface TrainingItem {
  id: string;
  day: string;
  title: string;
  kind: 'gym' | 'swimming' | 'other';
  startedAt: number | null;
  endedAt: number | null;
  seconds: number | null;
  distance: number | null;
  distanceUnit: string | null;
}
export interface DispatchState {
  dates: Dates;
  today: string;
  tasks: TaskStats[];
  reviewed: { at: string; files: number; limited: boolean } | null;
  agenda: AgendaItem[];
  training: { configured: boolean; items: TrainingItem[]; syncedAt: string | null; checkedDays: number; checkedDates: string[] };
}

const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export function portalDay(date = new Date()) {
  const parts = shanghai.formatToParts(date);
  return ['year', 'month', 'day'].map((part) => parts.find((item) => item.type === part)?.value).join('-');
}

export function addCalendarDays(day: string, delta: number) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function twoCalendarWeeks(today = portalDay()): Dates {
  const offset = (new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const monday = addCalendarDays(today, -offset);
  return { from: addCalendarDays(monday, -7), to: addCalendarDays(monday, 6) };
}

export function recentTrainingDates(today = portalDay()): Dates {
  return { from: addCalendarDays(today, -30), to: today };
}

const shanghaiClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function trainingTimeWindow({ day, startedAt, endedAt }: TrainingItem) {
  const format = (timestamp: number) => {
    const date = new Date(timestamp);
    const dateLabel = portalDay(date);
    const time = shanghaiClock.format(date);
    return dateLabel === day ? time : dateLabel + ' ' + time;
  };
  if (startedAt !== null && endedAt !== null) return format(startedAt) + ' – ' + format(endedAt);
  if (startedAt !== null) return 'Started ' + format(startedAt);
  if (endedAt !== null) return 'Ended ' + format(endedAt);
  return '—';
}

export function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day + 'T00:00:00Z'))
    && new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;
}

export const midnight = (day: string) => Date.parse(day + 'T00:00:00+08:00');
export const dayMilliseconds = 86_400_000;
export const dateCount = ({ from, to }: Dates) => (midnight(to) - midnight(from)) / dayMilliseconds + 1;
