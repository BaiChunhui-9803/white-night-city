import { attendanceDuration as duration, attendanceLabels, attendancePeriods, attendanceShifts, attendanceSlots, attendanceWeekDays,
  stepAttendanceDate, type AttendanceDay, type AttendancePeriod, type AttendancePunch, type AttendanceReport } from '../data/attendance';
import { attendanceAuthChangeKey } from '../data/authorization';
import { addCalendarDays, calendarGrid, dateCount, portalDay, validDay, weekdays } from '../data/dispatch';
import { biweeklyChangeKey, biweeklyPeriodLimit } from '../data/biweekly';
import { authorizationScene, sceneHash } from '../data/interiors';
import { element } from '../scripts/render-record';
import { relayButton } from './relay-control';
import { createPeriodArrow, periodArrowKeys } from './dispatch-period-nav';

const shortDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const utcDate = (day: string) => new Date(day + 'T12:00:00Z');
const stateLabel = (punch?: AttendancePunch) => punch?.state ? attendanceLabels[punch.state] : '—';
const shiftRules = 'Morning max 5h · Afternoon max 3h30m · Evening uncapped';

function daily(day: AttendanceDay) {
  const list = element('ul', 'attendance-punches');
  for (const [index, slot] of attendanceSlots.entries()) {
    const punch = day.punches[index];
    const row = element('li', '');
    const state = element('span', 'attendance-state', stateLabel(punch));
    if (punch?.state) state.dataset.state = punch.state;
    row.append(element('span', '', slot), element('span', 'attendance-time', punch?.time ?? '—'), state);
    list.append(row);
  }
  return list;
}

function weekly(report: AttendanceReport, today: string, openDay: (day: string) => void) {
  const table = element('table', 'attendance-week');
  table.setAttribute('aria-label', 'Attendance duration by day and shift');
  const columns = attendanceWeekDays(report);
  const header = table.createTHead().insertRow();
  const shiftHeading = element('th', '', 'Shift');
  shiftHeading.scope = 'col';
  header.append(shiftHeading);
  for (const { weekday, date } of columns) {
    const cell = element('th', '');
    cell.scope = 'col';
    const open = element('button', 'attendance-date-link');
    open.type = 'button';
    open.disabled = date > today;
    open.append(element('span', '', weekday), element('time', '', date.slice(-2)));
    open.querySelector('time')!.dateTime = date;
    open.setAttribute('aria-label', 'Open daily attendance for ' + date);
    open.addEventListener('click', () => openDay(date));
    cell.append(open);
    header.append(cell);
  }
  const rows = table.createTBody();
  const maxShift = Math.max(attendanceShifts[0].limit, ...columns.flatMap(({ shifts }) => shifts.map((shift) => shift?.credited ?? 0)));
  for (const [index, shift] of attendanceShifts.entries()) {
    const row = rows.insertRow();
    row.dataset.shift = shift.id;
    const label = element('th', '', shift.label);
    label.scope = 'row';
    row.append(label);
    for (const { shifts } of columns) {
      const cell = row.insertCell();
      const interval = shifts[index];
      const time = element('span', 'attendance-time', interval ? duration(interval.credited, true) : '—');
      if (interval) {
        cell.dataset.logged = 'true';
        const bar = element('i', 'attendance-duration-bar');
        bar.setAttribute('aria-hidden', 'true');
        bar.style.setProperty('--attendance-duration', interval.credited / maxShift * 100 + '%');
        cell.append(bar);
        if (interval.credited < interval.to - interval.from) time.title = duration(interval.to - interval.from) + ' recorded · ' + duration(interval.credited) + ' credited';
      }
      cell.append(time);
    }
  }
  const totals = table.createTFoot().insertRow();
  const totalLabel = element('th', '', 'Total');
  totalLabel.scope = 'row';
  totals.append(totalLabel);
  for (const { total } of columns) totals.insertCell().append(element('span', 'attendance-time', total === null ? '—' : duration(total, true)));
  const weeklyTotal = columns.reduce((sum, { total }) => sum + (total ?? 0), 0);
  const view = element('div', 'attendance-week-view');
  const total = columns.some(({ total }) => total !== null) ? 'Week total ' + duration(weeklyTotal) : 'No paired punches';
  view.append(table, element('p', 'attendance-week-note', total + ' · ' + shiftRules));
  return view;
}

function biweeklyChart(days: ReturnType<typeof attendanceWeekDays>, today: string) {
  const chart = element('ul', 'attendance-biweekly repo-week-days');
  chart.setAttribute('aria-label', 'Daily credited attendance hours');
  const maximum = Math.max(1, ...days.map(({ total }) => total ?? 0));
  for (const { date, weekday, total } of days) {
    const day = utcDate(date);
    const cell = element('li', 'repo-week-day');
    cell.dataset.day = date;
    cell.toggleAttribute('data-week-start', day.getUTCDay() === 1);
    cell.toggleAttribute('data-weekend', day.getUTCDay() === 0 || day.getUTCDay() === 6);
    cell.toggleAttribute('data-future', date > today);
    const display = total === null ? '—' : duration(total, true);
    cell.title = weekday + ', ' + date + ' · ' + (total !== null ? duration(total) + ' credited'
      : date > today ? 'Upcoming' : 'No paired punches');
    cell.setAttribute('aria-label', cell.title);
    const label = element('time', 'repo-week-date', String(day.getUTCDate()));
    label.dateTime = date;
    const plot = element('span', 'repo-week-plot');
    plot.setAttribute('aria-hidden', 'true');
    if (total !== null && total > 0) {
      const bar = element('span', 'repo-week-stack attendance-day-bar');
      bar.style.blockSize = (total / maximum * 100) + '%';
      plot.append(bar);
    }
    cell.append(element('span', 'repo-week-weekday', weekday), label, plot, element('strong', 'repo-week-total', display));
    chart.append(cell);
  }
  return chart;
}

function monthly(report: AttendanceReport, today: string, openDay: (day: string) => void) {
  const days = new Map(report.days.map((day) => [day.date, day]));
  const punches = report.days.flatMap((day) => day.punches);
  const totals = element('dl', 'attendance-totals');
  for (const [label, count] of [
    ['Days with punches', report.days.filter((day) => day.punches.some((punch) => punch.time)).length],
    ['Punches', punches.filter((punch) => punch.time).length],
    ['Late / early', punches.filter(({ state }) => state === 'late' || state === 'early').length],
  ] as const) {
    const stat = element('div', '');
    stat.append(element('dt', '', label), element('dd', '', report.days.length ? String(count) : '—'));
    totals.append(stat);
  }
  const calendar = element('div', 'attendance-month');
  calendar.setAttribute('role', 'group');
  calendar.setAttribute('aria-label', 'Days in ' + monthName.format(utcDate(report.dates.from)));
  for (const weekday of weekdays) calendar.append(element('span', 'attendance-weekday', weekday));
  const grid = calendarGrid(report.dates.from.slice(0, 7));
  for (let index = 0; index < dateCount(grid); index++) {
    const date = addCalendarDays(grid.from, index);
    if (date < report.dates.from || date > report.dates.to) {
      const gap = element('span', '');
      gap.setAttribute('aria-hidden', 'true');
      calendar.append(gap);
      continue;
    }
    const day = days.get(date);
    const count = day?.punches.filter((punch) => punch.time).length ?? 0;
    const flags = day?.punches.filter(({ state }) => state === 'late' || state === 'early').length ?? 0;
    const button = element('button', 'attendance-month-day attendance-time', String(Number(date.slice(-2))));
    button.type = 'button';
    button.disabled = date > today;
    button.style.setProperty('--attendance-count', String(count));
    button.toggleAttribute('data-flags', flags > 0);
    button.title = date + (day ? ' · ' + count + ' punches' + (flags ? ' · ' + flags + ' late or early' : '') : ' · No record');
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => openDay(date));
    calendar.append(button);
  }
  const view = element('div', '');
  view.append(totals, calendar);
  return view;
}

export function mountAttendance(target: HTMLElement, onRefresh: (source: AttendanceReport['source']) => void) {
  const lifetime = new AbortController();
  const section = element('section', 'dispatch-attendance');
  const header = element('header', 'dispatch-git-tools');
  const refresh = element('button', 'dispatch-button', 'Refresh attendance');
  refresh.type = 'button';
  let captured: AttendanceReport | undefined;
  const relay = relayButton(async () => {
    const report = captured;
    if (!report) throw new Error('Open the weekly or biweekly attendance report first.');
    const { attendanceRelayCapture } = await import('./relay-captures');
    return attendanceRelayCapture(report);
  }, 'dispatch-button', 'Add attendance to tray');
  relay.hidden = true;
  const actions = element('div', 'dispatch-git-actions');
  actions.append(refresh, relay);
  header.append(element('h3', '', 'Attendance'), actions);
  const controls = element('div', 'attendance-controls');
  const periods = element('div', 'attendance-periods');
  periods.setAttribute('role', 'group');
  periods.setAttribute('aria-label', 'Attendance period');
  const dateInput = element('input', '');
  dateInput.type = 'date';
  dateInput.setAttribute('aria-label', 'Attendance date');
  dateInput.value = dateInput.max = portalDay();
  const status = element('p', 'attendance-status');
  status.setAttribute('role', 'status');
  const content = element('div', 'attendance-content');
  content.tabIndex = 0;
  content.setAttribute('aria-label', 'Attendance records');
  content.setAttribute('role', 'region');
  controls.append(periods, dateInput);
  const card = element('div', 'attendance-card');
  card.append(controls, status, content);
  section.append(header, card);
  target.append(section);

  let period: AttendancePeriod = 'day';
  let date = dateInput.value;
  let periodId: number | undefined, latestPeriod: number | undefined;
  let pending: AbortController | undefined;
  const previous = createPeriodArrow(-1, 'Previous day', () => step(-1));
  const next = createPeriodArrow(1, 'Next day', () => step(1));
  const tabs = new Map<AttendancePeriod, HTMLButtonElement>();

  function openDay(day: string) {
    period = 'day';
    periodId = undefined;
    dateInput.value = date = day;
    void load();
    periods.querySelector<HTMLButtonElement>('[data-period="day"]')?.focus();
  }

  function canStep(direction: -1 | 1) {
    if (period === 'biweekly') return periodId !== undefined && latestPeriod !== undefined
      && periodId + direction <= latestPeriod && Math.abs(periodId + direction) <= biweeklyPeriodLimit;
    const desired = stepAttendanceDate(period, date, direction);
    return validDay(desired) && desired <= portalDay();
  }

  function step(direction: -1 | 1) {
    if (!canStep(direction)) return;
    if (period === 'biweekly') periodId = periodId! + direction;
    else dateInput.value = date = stepAttendanceDate(period, date, direction);
    void load();
  }

  function updateControls() {
    for (const [id, button] of tabs) button.setAttribute('aria-pressed', String(id === period));
    for (const [direction, button, prefix] of [[-1, previous, 'Previous'], [1, next, 'Next']] as const) {
      const label = prefix + ' ' + (period === 'biweekly' ? 'biweekly period' : period);
      button.disabled = !canStep(direction);
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  }

  async function load(force = false) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    captured = undefined;
    relay.hidden = period !== 'week' && period !== 'biweekly';
    relay.disabled = true;
    const today = portalDay();
    dateInput.max = today;
    updateControls();
    const query = new URLSearchParams({ view: 'attendance', period, date });
    if (period === 'biweekly' && periodId !== undefined) query.set('periodId', String(periodId));
    if (force) query.set('refresh', '1');
    refresh.disabled = true;
    status.dataset.error = 'false';
    delete status.dataset.biweekly;
    status.removeAttribute('title');
    status.textContent = 'Reading ' + period + ' attendance…';
    if (!force) content.replaceChildren();
    try {
      const response = await fetch('/studio/dispatch.json?' + query.toString(), { signal: request.signal });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error(data.error ?? 'Attendance could not be loaded.');
      const report = data as AttendanceReport;
      const from = shortDate.format(utcDate(report.dates.from));
      if (report.period === 'day' && report.days[0]) {
        status.textContent = from + ' · Asia/Shanghai';
        content.replaceChildren(daily(report.days[0]));
      } else if (report.period === 'week' || report.period === 'biweekly') {
        captured = report;
        relay.disabled = false;
        if (report.period === 'biweekly') {
          if (report.biweekly) {
            periodId = report.biweekly.id;
            latestPeriod = report.currentPeriodId;
            if (date < report.dates.from || date > report.dates.to) dateInput.value = date = report.dates.from;
          }
          const days = attendanceWeekDays(report);
          const totals = days.flatMap(({ total }) => total === null ? [] : [total]);
          const total = totals.length ? duration(totals.reduce((sum, value) => sum + value, 0)) : '—';
          const range = shortDate.formatRange(utcDate(report.dates.from), utcDate(report.dates.to));
          status.dataset.biweekly = '';
          status.replaceChildren(range + ' · ', element('strong', 'attendance-period-total', 'Biweekly total ' + total),
            element('span', 'attendance-period-rules', ' · ' + shiftRules));
          status.title = status.textContent ?? '';
          content.replaceChildren(biweeklyChart(days, today));
        } else {
          status.textContent = from + ' – ' + shortDate.format(utcDate(report.dates.to)) + (report.days.length ? '' : ' · No records');
          content.replaceChildren(weekly(report, today, openDay));
        }
      } else if (report.period === 'month') {
        status.textContent = monthName.format(utcDate(report.dates.from)) + (report.source === 'query' ? ' · From daily records' : '')
          + (report.days.length ? '' : ' · No records');
        content.replaceChildren(monthly(report, today, openDay));
      }
      if (force) onRefresh(report.source);
    } catch (error) {
      if (request.signal.aborted) return;
      status.dataset.error = 'true';
      const text = error instanceof Error ? error.message : 'Attendance could not be loaded.';
      if (/authorization|token|credential/i.test(text)) {
        const manage = element('a', 'text-link', 'Manage authorization ↗');
        manage.href = '/' + sceneHash(authorizationScene);
        status.replaceChildren(text + ' ', manage);
      } else {
        status.textContent = text;
      }
    } finally {
      if (!request.signal.aborted) { refresh.disabled = false; updateControls(); }
    }
  }

  periods.append(previous);
  for (const id of Object.keys(attendancePeriods) as AttendancePeriod[]) {
    const button = element('button', 'dispatch-button', attendancePeriods[id]);
    button.type = 'button';
    button.dataset.period = id;
    button.addEventListener('click', () => {
      if (period === id) return;
      period = id;
      periodId = undefined;
      void load();
    });
    periods.append(button);
    tabs.set(id, button);
  }
  periods.append(next);
  periodArrowKeys(periods, previous, next);
  dateInput.addEventListener('change', () => {
    if (!validDay(dateInput.value) || dateInput.value > portalDay()) { dateInput.value = date; return; }
    date = dateInput.value;
    periodId = undefined;
    void load();
  });
  refresh.addEventListener('click', () => void load(true));
  window.addEventListener('storage', (event) => {
    if (event.key === biweeklyChangeKey && period === 'biweekly') void load();
    if (event.key === attendanceAuthChangeKey) void load(true);
  }, { signal: lifetime.signal });
  void load();
  return () => { pending?.abort(); lifetime.abort(); };
}
