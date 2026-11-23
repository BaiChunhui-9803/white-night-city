import { addCalendarDays, calendarGrid, dateCount, monthDates, weekdays, type DispatchState, type TrainingDayDetail, type TrainingItem,
  type WorkoutValue } from '../data/dispatch';
import { element } from '../scripts/render-record';
import { sceneHash } from '../data/interiors';

const labels = { gym: 'Fitness', swimming: 'Swimming', other: 'Other' } as const;
const detailDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'Asia/Shanghai' });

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

function summaryCards(items: TrainingItem[], checkedDays: number) {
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
  return summary;
}

function showBadges(cell: HTMLElement, day: string, sessions: TrainingItem[]) {
  const count = sessions.length;
  cell.setAttribute('aria-label', 'Workouts for ' + day + (count ? ' · ' + count + (count === 1 ? ' session' : ' sessions') : ''));
  for (const badge of cell.querySelectorAll('.dispatch-workout')) badge.remove();
  for (const item of sessions) {
    const badge = element('span', 'dispatch-workout');
    badge.dataset.kind = item.kind;
    const elapsed = item.seconds === null ? 'Duration unavailable' : duration(item.seconds);
    badge.title = item.title + ' · ' + labels[item.kind] + ' · ' + elapsed;
    badge.append(element('strong', '', shortDuration(item.seconds)), element('span', '', item.title));
    cell.append(badge);
  }
}

function calendar(items: TrainingItem[], checkedDates: string[], month: string, today: string, select: (day: string) => void) {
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
    const cell = element('button', 'dispatch-calendar-day dispatch-training-day');
    cell.type = 'button';
    cell.dataset.day = day;
    cell.disabled = day > today;
    cell.dataset.outside = String(!day.startsWith(month));
    cell.dataset.today = String(day === today);
    cell.setAttribute('aria-pressed', 'false');
    cell.setAttribute('aria-controls', 'dispatch-training-detail');
    const date = element('time', 'dispatch-date', String(Number(day.slice(-2))));
    date.dateTime = day;
    if (day === today) date.setAttribute('aria-current', 'date');
    const sessions = grouped.get(day) ?? [];
    cell.addEventListener('click', () => {
      for (const button of grid.querySelectorAll('[aria-pressed="true"]')) button.setAttribute('aria-pressed', 'false');
      cell.setAttribute('aria-pressed', 'true');
      select(day);
    });
    if (!sessions.length && day <= today && !checked.has(day)) {
      date.title = 'Awaiting sync';
      cell.dataset.pending = 'true';
    }
    cell.append(date);
    showBadges(cell, day, sessions);
    grid.append(cell);
  }
  return grid;
}

function metrics(values: WorkoutValue[]) {
  const list = element('dl', 'workout-values');
  for (const { label, value } of values) {
    const pair = element('div', '');
    pair.append(element('dt', '', label), element('dd', '', value));
    list.append(pair);
  }
  return list;
}

function sessionsView(target: HTMLElement, day: TrainingDayDetail) {
  if (!day.sessions.length) {
    target.append(element('p', 'dispatch-muted', 'No workouts recorded for this day.'));
    return;
  }
  for (const session of day.sessions) {
    const section = element('article', 'workout-session');
    const header = element('header', '');
    const summary = [labels[session.kind], session.seconds === null ? '' : duration(session.seconds)].filter(Boolean).join(' · ');
    header.append(element('h4', '', session.title), element('p', 'workout-session-meta', summary));
    section.append(header);
    if (!session.movements.length) section.append(element('p', 'dispatch-muted', 'This workout contains a summary.'));
    for (const movement of session.movements) {
      const exercise = element('section', 'workout-exercise');
      exercise.append(element('h5', '', movement.name));
      if (movement.values.length) exercise.append(metrics(movement.values));
      if (movement.sets.length) {
        const sets = element('ol', 'workout-sets');
        for (const set of movement.sets) {
          const row = element('li', '');
          row.append(element('span', 'workout-set-label', set.label));
          if (set.values.length) row.append(metrics(set.values));
          for (const part of set.parts) {
            const child = element('div', 'workout-set-part');
            child.append(element('span', '', part.name));
            if (part.values.length) child.append(metrics(part.values));
            row.append(child);
          }
          sets.append(row);
        }
        exercise.append(sets);
      }
      section.append(exercise);
    }
    target.append(section);
  }
}

export function showTraining(content: HTMLElement, { training, today }: DispatchState, month: string,
  loadDetail: (day: string) => Promise<TrainingDayDetail>) {
  const dates = monthDates(month);
  const eligibleDays = Math.max(0, dateCount({ from: dates.from, to: dates.to > today ? today : dates.to }));
  const checkDates = new Set(training.checkedDates);
  let items = training.items.filter((item) => item.day.startsWith(month));
  const checkedDays = () => [...checkDates].filter((day) => day.startsWith(month)).length;
  const header = element('header', 'dispatch-training-header');
  const coverage = () => checkedDays() ? 'Xunji · ' + checkedDays() + ' of ' + eligibleDays + ' days checked'
    : training.configured ? 'Sync Xunji for this month.' : 'Configure a local Xunji training credential.';
  const coverageLabel = element('p', '', coverage());
  const skill = element('a', 'text-link', 'Xunji skill ↗');
  skill.href = '/?skill=xunji-all-skills' + sceneHash({ building: 'creations', floor: 'skills', room: 'codex' });
  header.append(element('h3', '', 'Training time'), coverageLabel, skill);
  let summary = summaryCards(items, checkedDays());
  content.append(header, summary);
  const detail = element('section', 'dispatch-training-detail');
  detail.id = 'dispatch-training-detail';
  detail.hidden = true;
  const title = element('h3', '');
  const status = element('p', 'dispatch-muted');
  status.setAttribute('role', 'status');
  const list = element('div', '');
  detail.append(title, status, list);
  let selected = 0;
  const grid = calendar(training.items, training.checkedDates, month, today, (day) => {
    const ticket = ++selected;
    title.textContent = detailDate.format(new Date(day + 'T12:00:00+08:00'));
    status.textContent = 'Loading workouts…';
    list.replaceChildren();
    detail.hidden = false;
    detail.scrollIntoView({ block: 'nearest' });
    void loadDetail(day).then((result) => {
      if (ticket !== selected || !detail.isConnected) return;
      const cell = grid.querySelector<HTMLElement>('[aria-pressed="true"]')!;
      delete cell.dataset.pending;
      cell.querySelector('time')?.removeAttribute('title');
      showBadges(cell, day, result.sessions);
      if (day.startsWith(month)) {
        checkDates.add(day);
        items = [...items.filter((item) => item.day !== day), ...result.sessions];
        const current = summaryCards(items, checkedDays());
        summary.replaceWith(current);
        summary = current;
        coverageLabel.textContent = coverage();
      }
      status.textContent = '';
      sessionsView(list, result);
    }).catch((error: unknown) => {
      if (ticket === selected && detail.isConnected) status.textContent = error instanceof Error ? error.message : 'Workout details are unavailable.';
    });
  });
  content.append(grid, detail);
}
