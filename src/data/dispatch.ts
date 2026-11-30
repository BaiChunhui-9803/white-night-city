import type { AgentFilter, AgentProvider } from './agents';
import type { PersonalDirection } from './dispatch-directions';
import type { BiweeklyPeriod } from './biweekly';

export const categories = {
  research: { title: 'Personal research', color: '#ee8078' },
  minigame: { title: 'Side projects', color: '#f0c85f' },
  misc: { title: 'Miscellaneous', color: '#72a6f4' },
} as const;
export const pendingCategoryLabel = '待分配';
export const pendingCategoryColor = '#e26a63';
export type TaskCategory = keyof typeof categories;
export type Metric = 'milliseconds' | 'exchanges' | 'tokens';
export interface Dates { from: string; to: string; }
export interface TaskStats {
  id: string;
  provider?: AgentProvider;
  title: string;
  category: TaskCategory | null;
  directionId: string | null;
  milliseconds: number;
  exchanges: number;
  tokens: number;
  lastActive: number | null;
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

export interface WorkoutValue { label: string; value: string }
export interface WorkoutSet {
  label: string;
  values: WorkoutValue[];
  parts: { name: string; values: WorkoutValue[] }[];
}
export interface WorkoutMovement { name: string; values: WorkoutValue[]; sets: WorkoutSet[] }
export interface TrainingSessionDetail extends TrainingItem { movements: WorkoutMovement[] }
export interface TrainingDayDetail { day: string; sessions: TrainingSessionDetail[] }
export interface DispatchState {
  agent?: AgentFilter;
  dates: Dates;
  currentPeriod: BiweeklyPeriod;
  selectedPeriod: BiweeklyPeriod;
  today: string;
  tasks: TaskStats[];
  directions: PersonalDirection[];
  palette: PersonalDirection[];
  periodActivity?: { tasks: TaskStats[]; palette: PersonalDirection[] };
  reviewed: { at: string; files: number; limited: boolean } | null;
  agenda: AgendaItem[];
  archivedAgenda: AgendaItem[];
  training: { configured: boolean; items: TrainingItem[]; syncedAt: string | null; checkedDays: number; checkedDates: string[] };
}

export interface GitActivity {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  changed: number;
  untracked: number;
  dates: Dates;
  counts: Record<string, number>;
}

export interface GitHubCalendar {
  user: string;
  dates: Dates;
  days: Record<string, { count: number; level: number }>;
  checkedAt: string;
  stale: boolean;
  biweeklyPeriod?: BiweeklyPeriod;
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

export const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export function mondayOf(day: string) {
  const offset = (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7;
  return addCalendarDays(day, -offset);
}

export function stepCalendarMonth(month: string, delta: number) {
  const date = new Date(month + '-01T12:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function monthDates(month: string): Dates {
  return { from: month + '-01', to: addCalendarDays(stepCalendarMonth(month, 1) + '-01', -1) };
}

export function calendarGrid(month: string, minimumWeeks = 0): Dates {
  const dates = monthDates(month);
  const from = mondayOf(dates.from);
  const weeks = Math.max(minimumWeeks, Math.ceil(dateCount({ from, to: dates.to }) / 7));
  return { from, to: addCalendarDays(from, weeks * 7 - 1) };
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
