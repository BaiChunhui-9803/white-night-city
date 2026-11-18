import { addCalendarDays, dateCount, trainingTimeWindow, type DispatchState, type TrainingItem } from '../data/dispatch';
import { element } from '../scripts/render-record';

const kinds = ['gym', 'swimming', 'other'] as const;
const labels = { gym: 'Fitness', swimming: 'Swimming', other: 'Other' } as const;
const timeZoneLabel = 'Beijing time (UTC+08:00)';
const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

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

function addSummary(content: HTMLElement, items: TrainingItem[], checkedDays: number) {
  const summary = element('div', 'dispatch-training-summary');
  const groups = [
    { kind: 'total', name: 'Total training', sessions: items },
    ...kinds.slice(0, 2).map((kind) => ({ kind, name: labels[kind], sessions: items.filter((item) => item.kind === kind) })),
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

function addTrend(content: HTMLElement, { dates, today, training }: DispatchState) {
  const daily = new Map<string, { gym: number; swimming: number; other: number; sessions: number }>();
  for (const item of training.items) {
    const day = daily.get(item.day) ?? { gym: 0, swimming: 0, other: 0, sessions: 0 };
    day[item.kind] += item.seconds ?? 0;
    day.sessions++;
    daily.set(item.day, day);
  }
  const days = dateCount(dates);
  const totals = [...daily.values()].map((day) => day.gym + day.swimming + day.other);
  const topMinutes = Math.max(10, Math.ceil(Math.max(0, ...totals) / 600) * 10);
  const checked = new Set(training.checkedDates);
  const trend = element('figure', 'dispatch-training-trend');
  const caption = element('figcaption', '');
  const legend = element('div', 'dispatch-training-legend');
  for (const kind of kinds.filter((kind) => kind !== 'other' || training.items.some((item) => item.kind === kind))) {
    const key = element('span', '', labels[kind]);
    key.dataset.kind = kind;
    legend.append(key);
  }
  caption.append(element('h4', '', 'Daily training time'), legend);
  trend.append(caption);
  const chart = element('div', 'dispatch-training-chart');
  const scale = element('div', 'dispatch-training-scale');
  scale.setAttribute('aria-hidden', 'true');
  for (const value of [topMinutes, topMinutes / 2, 0]) scale.append(element('span', '', value + 'm'));
  const plot = element('div', 'dispatch-training-plot');
  plot.dataset.dense = String(days > 45);
  const tickEvery = Math.ceil(days / 5);
  for (let index = 0; index < days; index++) {
    const date = addCalendarDays(dates.from, index);
    const values = daily.get(date);
    const column = element('div', 'dispatch-training-day');
    column.dataset.state = checked.has(date) ? 'checked' : date > today ? 'future' : 'pending';
    const breakdown = values ? kinds.filter((kind) => values[kind] > 0)
      .map((kind) => labels[kind] + ' ' + duration(values[kind])).join(' · ') : '';
    column.title = date + ' · ' + (breakdown || (values ? values.sessions + (values.sessions === 1 ? ' session' : ' sessions')
      : checked.has(date) ? 'No training records' : date > today ? 'Upcoming' : 'Awaiting sync'));
    if (values) {
      column.tabIndex = 0;
      column.setAttribute('role', 'group');
      column.setAttribute('aria-label', column.title);
      for (const kind of kinds) {
        if (!values[kind]) continue;
        const bar = element('i', '');
        bar.dataset.kind = kind;
        bar.style.height = (values[kind] / (topMinutes * 60) * 100) + '%';
        column.append(bar);
      }
    }
    if (index === 0 || index === days - 1 || index % tickEvery === 0 && days - index > tickEvery / 2) {
      const tick = element('small', '', shortDay.format(new Date(date + 'T12:00:00Z')));
      tick.dataset.edge = index === 0 ? 'start' : index === days - 1 ? 'end' : '';
      tick.setAttribute('aria-hidden', 'true');
      column.append(tick);
    }
    plot.append(column);
  }
  chart.append(scale, plot);
  trend.append(chart);
  content.append(trend);
}

function addSessions(content: HTMLElement, items: TrainingItem[]) {
  if (!items.length) return;
  const wrap = element('div', 'dispatch-training-list');
  const log = element('table', '');
  log.append(element('caption', '', 'Training sessions'));
  const header = log.createTHead().insertRow();
  for (const label of ['Date', 'Session', timeZoneLabel, 'Duration']) {
    const cell = element('th', '', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = log.createTBody();
  for (const item of items) {
    const row = body.insertRow();
    const day = element('time', '', item.day);
    day.dateTime = item.day;
    row.insertCell().append(day);
    const distance = item.distance !== null && item.distanceUnit ? ' · ' + item.distance + ' ' + item.distanceUnit : '';
    row.insertCell().append(element('strong', '', item.title), element('small', '', labels[item.kind] + distance));
    row.insertCell().textContent = trainingTimeWindow(item);
    row.insertCell().textContent = item.seconds === null ? '—' : duration(item.seconds);
  }
  wrap.append(log);
  content.append(wrap);
}

export function showTraining(content: HTMLElement, data: DispatchState) {
  const { training, dates, today } = data;
  const eligibleDays = Math.max(0, dateCount({ from: dates.from, to: dates.to > today ? today : dates.to }));
  const header = element('header', 'dispatch-training-header');
  const coverage = training.checkedDays
    ? 'Xunji · ' + training.checkedDays + ' of ' + eligibleDays + ' days checked'
    : training.configured ? 'Sync Xunji to read your training records.' : 'Configure a local Xunji training credential.';
  const skill = element('a', 'text-link', 'Xunji skill ↗');
  skill.href = '/?skill=xunji-all-skills#creations/skills/codex';
  header.append(element('h3', '', 'Training time'), element('p', '', coverage), skill);
  content.append(header);
  addSummary(content, training.items, training.checkedDays);
  if (training.items.length) {
    addTrend(content, data);
    addSessions(content, training.items);
  } else if (training.checkedDays) {
    content.append(element('p', 'dispatch-training-empty', 'No training records on the dates checked.'));
  }
}
