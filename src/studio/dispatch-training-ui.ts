import { addCalendarDays, calendarGrid, dateCount, monthDates, weekdays, type DispatchState, type TrainingItem } from '../data/dispatch';
import { element } from '../scripts/render-record';

const labels = { gym: 'Fitness', swimming: 'Swimming', other: 'Other' } as const;

function duration(seconds: number) {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const remaining = total % 60;
  const parts = [];
  if (hours) parts.push(hours + 'h');
  if (minutes || hours) parts.push(minutes + 'm');
  if (remaining || !total) parts.push(remaining + 's');
  return parts.join(' ');
}

function shortDuration(seconds: number | null) {
  if (seconds === null) return '—';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  const clock = pad(minutes % 60) + ':' + pad(total % 60);
  return minutes >= 60 ? Math.floor(minutes / 60) + ':' + clock : clock;
}

function addSummary(content: HTMLElement, items: TrainingItem[], checkedDays: number) {
  const summary = element('div', 'dispatch-training-summary');
  const groups = [
    { kind: 'total', name: 'Total training', sessions: items },
    ...(['gym', 'swimming'] as const).map((kind) => ({ kind, name: labels[kind], sessions: items.filter((item) => item.kind === kind) })),
  ];
  for (const { kind, name, sessions } of groups) {
    const timed = sessions.filter((session) => session.seconds !== null);
    const seconds = timed.reduce((total, item) => total + (item.seconds ?? 0), 0);
    const card = element('div', 'dispatch-training-card');
    card.dataset.kind = kind;
    const hasDuration = timed.length > 0 || checkedDays > 0 && sessions.length === 0;
    const count = sessions.length + (sessions.length === 1 ? ' session' : ' sessions');
    const missing = sessions.length - timed.length;
    card.append(element('h4', '', name), element('strong', '', hasDuration ? duration(seconds) : '—'),
      element('span', '', count + (missing ? ' · ' + missing + ' without duration' : '')));
    summary.append(card);
  }
  content.append(summary);
}

function calendar(items: TrainingItem[], checkedDates: string[], month: string, today: string) {
  const grouped = new Map<string, TrainingItem[]>();
  for (const item of items) {
    if (!grouped.has(item.day)) grouped.set(item.day, []);
    grouped.get(item.day)!.push(item);
  }
  const checked = new Set(checkedDates);
  const grid = element('div', 'dispatch-calendar dispatch-training-calendar');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Monthly training calendar');
  for (const day of weekdays) grid.append(element('div', 'dispatch-weekday', day));
  const dates = calendarGrid(month);
  const days = dateCount(dates);
  for (let index = 0; index < days; index++) {
    const day = addCalendarDays(dates.from, index);
    const cell = element('div', 'dispatch-calendar-day');
    cell.dataset.outside = String(!day.startsWith(month));
    cell.dataset.today = String(day === today);
    const date = element('time', 'dispatch-date', String(Number(day.slice(-2))));
    date.dateTime = day;
    if (day === today) date.setAttribute('aria-current', 'date');
    const sessions = grouped.get(day) ?? [];
    if (!sessions.length && day <= today && !checked.has(day)) {
      date.title = 'Awaiting sync';
      cell.dataset.pending = 'true';
    }
    cell.append(date);
    for (const item of sessions) {
      const badge = element('div', 'dispatch-workout');
      badge.dataset.kind = item.kind;
      const elapsed = item.seconds === null ? 'Duration unavailable' : duration(item.seconds);
      badge.title = item.title + ' · ' + labels[item.kind] + ' · ' + elapsed;
      badge.append(element('strong', '', shortDuration(item.seconds)), element('span', '', item.title));
      cell.append(badge);
    }
    grid.append(cell);
  }
  return grid;
}

export function showTraining(content: HTMLElement, { training, today }: DispatchState, month: string) {
  const dates = monthDates(month);
  const eligibleDays = Math.max(0, dateCount({ from: dates.from, to: dates.to > today ? today : dates.to }));
  const checkedDays = training.checkedDates.filter((day) => day.startsWith(month)).length;
  const items = training.items.filter((item) => item.day.startsWith(month));
  const header = element('header', 'dispatch-training-header');
  const coverage = checkedDays ? 'Xunji · ' + checkedDays + ' of ' + eligibleDays + ' days checked'
    : training.configured ? 'Sync Xunji for this month.' : 'Configure a local Xunji training credential.';
  const skill = element('a', 'text-link', 'Xunji skill ↗');
  skill.href = '/?skill=xunji-all-skills#creations/skills/codex';
  header.append(element('h3', '', 'Training time'), element('p', '', coverage), skill);
  content.append(header);
  addSummary(content, items, checkedDays);
  content.append(calendar(training.items, training.checkedDates, month, today));
}
