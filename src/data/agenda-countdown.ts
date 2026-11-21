import { timeSpanColor } from './codex-recency.ts';
import { dayMilliseconds, midnight, validDay, type AgendaItem } from './dispatch.ts';

const minute = 60_000;
const hour = 60 * minute;
const scaleDays = 30;

type Countdown =
  | { state: 'completed' | 'unscheduled'; label: string }
  | { state: 'pending' | 'running' | 'overdue'; label: string; duration: string; target: number; color: string; fill: number };

function durationLabel(milliseconds: number) {
  const minutes = Math.floor(milliseconds / minute);
  if (minutes === 0) return '<1m';
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return days + 'd' + (hours % 24 ? ' ' + (hours % 24) + 'h' : '');
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
  return minutes + 'm';
}

export function agendaCountdown({ day, start, end, done }: Pick<AgendaItem, 'day' | 'start' | 'end' | 'done'>, now: number): Countdown {
  if (done) return { state: 'completed', label: 'Completed' };
  if (!validDay(day)) return { state: 'unscheduled', label: 'Unscheduled' };

  const at = (clock: string) => Date.parse(day + 'T' + clock + ':00+08:00');
  const startsAt = start ? at(start) : null;
  const deadline = end ? at(end) : startsAt ?? (midnight(day) + dayMilliseconds);
  if (!Number.isFinite(deadline) || (startsAt !== null && (!Number.isFinite(startsAt) || deadline < startsAt))) {
    return { state: 'unscheduled', label: 'Unscheduled' };
  }
  const waiting = startsAt !== null && now < startsAt;
  const target = waiting ? startsAt : deadline;
  const remaining = target - now;
  const overdue = remaining <= 0;
  const pressure = 1 - Math.min(1, Math.log1p(Math.max(0, remaining) / hour) / Math.log1p(scaleDays * dayMilliseconds / hour));
  return {
    state: overdue ? 'overdue' : end && !waiting ? 'running' : 'pending',
    label: overdue ? 'Overdue' : waiting ? 'Starts in' : end ? 'Ends in' : 'Due in',
    duration: durationLabel(Math.abs(remaining)),
    target,
    color: timeSpanColor(Math.max(0, remaining)),
    fill: Math.round(12 + 88 * pressure),
  };
}
