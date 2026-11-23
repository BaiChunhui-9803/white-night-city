import type { AgendaItem } from '../data/dispatch';
import { addCalendarDays, calendarGrid, dateCount, stepCalendarMonth, validDay, weekdays } from '../data/dispatch';
import { element } from '../scripts/render-record';
import { agendaCountdown } from '../data/agenda-countdown';
import { createPeriodArrow, periodArrowKeys } from './dispatch-period-nav';

const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
type CountdownBar = (item: AgendaItem) => HTMLElement;

const priorities = [
  { key: 'important-urgent', important: true, urgent: true, title: 'Important · Urgent' },
  { key: 'important', important: true, urgent: false, title: 'Important · Not urgent' },
  { key: 'urgent', important: false, urgent: true, title: 'Not important · Urgent' },
  { key: 'neither', important: false, urgent: false, title: 'Not important · Not urgent' },
] as const;

const priorityFor = (item: AgendaItem) => priorities.find((p) => p.important === item.important && p.urgent === item.urgent)!;
type PrioritySection = { priority: ReturnType<typeof priorityFor>; items: AgendaItem[] };

interface Navigation {
  month: string;
  today: string;
  editing: Partial<AgendaItem> | null;
  archiveOpen: boolean;
  setMonth: (month: string) => void;
  setArchiveOpen: (open: boolean) => void;
  edit: (item: Partial<AgendaItem> | null) => void;
  submit: (form: HTMLFormElement, id?: number) => void;
  update: (action: 'toggle-agenda' | 'archive-agenda', id: number) => void;
}

function button(text: string, action: () => void, css = 'dispatch-button') {
  const item = element('button', css, text);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

function row(item: AgendaItem, nav?: Navigation, countdown?: CountdownBar) {
  const shell = element('article', 'dispatch-plan-row');
  shell.dataset.done = String(item.done);
  const detail = element('div', 'dispatch-plan-info');
  const title = nav ? button(item.title, () => nav.edit(item), 'dispatch-plan-title') : element('strong', 'dispatch-plan-title', item.title);
  detail.append(title);
  if (item.day || !countdown) {
    const schedule = [item.day || 'Unscheduled', item.start && (item.start + (item.end ? '–' + item.end : ''))];
    detail.append(element('small', '', schedule.filter(Boolean).join(' · ')));
  }
  if (item.notes) detail.append(element('p', '', item.notes));
  shell.append(detail);
  if (nav) shell.append(button(item.done ? 'Reopen' : 'Done', () => nav.update('toggle-agenda', item.id)));
  if (countdown) shell.append(countdown(item));
  return shell;
}

function calendar(entries: ReadonlyMap<string, AgendaItem[]>, month: string, nav: Navigation) {
  const grid = element('div', 'dispatch-calendar dispatch-agenda-calendar');
  const dates = calendarGrid(month, 6);
  for (const day of weekdays) grid.append(element('div', 'dispatch-weekday', day));
  const days = dateCount(dates);
  for (let index = 0; index < days; index++) {
    const day = addCalendarDays(dates.from, index);
    const cell = element('div', 'dispatch-calendar-day');
    cell.dataset.outside = String(!day.startsWith(month));
    cell.dataset.today = String(day === nav.today);
    const date = button(String(Number(day.slice(-2))), () => nav.edit({ day }), 'dispatch-date');
    date.setAttribute('aria-label', 'Add plan on ' + day);
    if (day === nav.today) date.setAttribute('aria-current', 'date');
    cell.append(date);
    for (const item of entries.get(day) ?? []) {
      const event = button(item.title, () => nav.edit(item), 'dispatch-calendar-entry');
      event.dataset.priority = priorityFor(item).key;
      event.dataset.done = String(item.done);
      event.title = (item.start ? item.start + ' ' : '') + item.title;
      cell.append(event);
    }
    grid.append(cell);
  }
  return grid;
}

function editPlan(item: Partial<AgendaItem>, nav: Navigation) {
  const form = element('form', 'dispatch-agenda-editor');
  form.innerHTML = `
    <div class="dispatch-form-title"><h4></h4></div>
    <label>Title<input name="title" required maxlength="140" /></label>
    <div class="dispatch-form-dates">
      <label>Date<input name="day" type="date" /></label>
      <label>Start<input name="start" type="time" /></label>
      <label>End<input name="end" type="time" /></label>
    </div>
    <label>Notes<textarea name="notes" rows="2" maxlength="1500"></textarea></label>
    <div class="dispatch-form-options">
      <label><input name="important" type="checkbox" /> Important</label>
      <label><input name="urgent" type="checkbox" /> Urgent</label>
      <label><input name="done" type="checkbox" /> Completed</label>
    </div>
    <div class="dispatch-form-actions"><button type="submit" class="dispatch-button dispatch-primary">Save plan</button></div>`;
  form.querySelector('h4')!.textContent = item.id ? 'Edit plan' : 'New plan';
  for (const key of ['title', 'day', 'start', 'end', 'notes'] as const) {
    (form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement).value = item[key] ?? '';
  }
  for (const key of ['important', 'urgent', 'done'] as const) (form.elements.namedItem(key) as HTMLInputElement).checked = !!item[key];
  const actions = form.querySelector('.dispatch-form-actions')!;
  if (item.id) actions.append(button('Archive', () => nav.update('archive-agenda', item.id!)));
  actions.append(button('Cancel', () => nav.edit(null)));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    nav.submit(form, item.id);
  });
  return form;
}

function calendarPanel(items: AgendaItem[], nav: Navigation) {
  const entries = new Map<string, AgendaItem[]>();
  for (const item of items) {
    if (!item.day) continue;
    const plans = entries.get(item.day);
    if (plans) plans.push(item);
    else entries.set(item.day, [item]);
  }
  const panel = element('section', '');
  const header = element('header', 'dispatch-agenda-panel-header');
  const months = element('div', 'dispatch-month');
  const picker = element('input', 'dispatch-agenda-month');
  let month = nav.month;
  let grid = calendar(entries, month, nav);
  picker.type = 'month';
  picker.value = month;
  picker.setAttribute('aria-label', 'Agenda month');
  function selectMonth(value: string) {
    if (value !== month && validDay(value + '-01')) {
      month = value;
      nav.setMonth(month);
      const nextGrid = calendar(entries, month, nav);
      grid.replaceWith(nextGrid);
      grid = nextGrid;
    }
    picker.value = month;
  }
  const prev = createPeriodArrow(-1, 'Previous month', () => selectMonth(stepCalendarMonth(month, -1)));
  const next = createPeriodArrow(1, 'Next month', () => selectMonth(stepCalendarMonth(month, 1)));
  picker.addEventListener('change', () => selectMonth(picker.value));
  months.append(prev, picker, next);
  periodArrowKeys(months, prev, next);
  header.append(element('h3', 'dispatch-agenda-heading', 'Calendar'), months);
  panel.append(header, grid);
  return panel;
}

function matrix(groups: PrioritySection[], nav: Navigation, countdown: CountdownBar) {
  const grid = element('div', 'dispatch-matrix');
  for (const { priority, items } of groups) {
    const quadrant = element('section', 'dispatch-quadrant');
    quadrant.dataset.priority = priority.key;
    const header = element('header', 'dispatch-priority-heading');
    const count = element('span', 'dispatch-priority-count', String(items.length));
    count.setAttribute('aria-label', items.length + (items.length === 1 ? ' plan' : ' plans'));
    header.append(element('h4', '', priority.title), count);
    quadrant.append(header);
    if (items.length) {
      const list = element('ul', 'dispatch-priority-preview');
      for (const item of items) {
        const entry = element('li', '');
        entry.dataset.done = String(item.done);
        entry.append(button(item.title, () => nav.edit(item), 'dispatch-plan-title'));
        if (item.day) {
          const day = element('time', 'dispatch-priority-date', item.day);
          day.dateTime = item.day;
          entry.append(day);
        }
        entry.append(countdown(item));
        list.append(entry);
      }
      quadrant.append(list);
    }
    grid.append(quadrant);
  }
  return grid;
}

function lists(groups: PrioritySection[], nav: Navigation, countdown: CountdownBar) {
  const grid = element('div', 'dispatch-agenda-lists');
  for (const { priority, items } of groups) {
    const list = element('section', 'dispatch-agenda-list');
    list.dataset.priority = priority.key;
    list.append(element('h4', '', priority.title));
    if (items.length) list.append(...items.map((item) => row(item, nav, countdown)));
    else list.append(element('p', 'dispatch-muted', 'No plans.'));
    grid.append(list);
  }
  return grid;
}

function archive(entries: AgendaItem[], nav: Navigation) {
  const details = element('details', 'dispatch-agenda-archive');
  details.open = nav.archiveOpen;
  details.append(element('summary', '', 'Archived · ' + entries.length));
  details.addEventListener('toggle', () => {
    if (details.isConnected) nav.setArchiveOpen(details.open);
  });
  if (entries.length) {
    const list = element('div', 'dispatch-archive-list');
    list.append(...entries.map((item) => row(item)));
    details.append(list);
  } else details.append(element('p', 'dispatch-muted', 'No archived plans.'));
  return details;
}

export function showAgenda(target: HTMLElement, entries: AgendaItem[], archived: AgendaItem[], nav: Navigation) {
  const workspace = element('div', 'dispatch-agenda-workspace');
  const updates: ((now: number) => void)[] = [];
  function countdown(item: AgendaItem) {
    const bar = element('div', 'dispatch-plan-countdown');
    const label = element('span');
    const amount = element('time');
    bar.append(label, amount);
    updates.push((now) => {
      const reading = agendaCountdown(item, now);
      bar.dataset.state = reading.state;
      if (label.textContent !== reading.label) label.textContent = reading.label;
      if ('target' in reading) {
        amount.hidden = false;
        if (amount.textContent !== reading.duration) amount.textContent = reading.duration;
        const dateTime = new Date(reading.target).toISOString();
        if (amount.dateTime !== dateTime) {
          amount.dateTime = dateTime;
          bar.title = beijingTime.format(reading.target) + ' · Asia/Shanghai';
        }
        bar.style.setProperty('--countdown-color', reading.color);
        bar.style.setProperty('--countdown-fill', reading.fill + '%');
      } else amount.hidden = true;
    });
    return bar;
  }
  function tick() {
    const now = Date.now();
    for (const update of updates) update(now);
  }
  if (nav.editing) workspace.append(editPlan(nav.editing, nav));

  const groups = priorities.map((priority) => ({ priority, items: entries.filter((item) => priorityFor(item) === priority) }));
  const overview = element('div', 'dispatch-agenda-overview');
  const prioritySection = element('section', '');
  const priorityHeader = element('header', 'dispatch-agenda-panel-header');
  priorityHeader.append(element('h3', 'dispatch-agenda-heading', 'Priority matrix'),
    button('New plan', () => nav.edit({ day: nav.today }), 'dispatch-button dispatch-primary'));
  prioritySection.append(priorityHeader, matrix(groups, nav, countdown));
  overview.append(calendarPanel(entries, nav), prioritySection);

  const plans = element('section', 'dispatch-agenda-plans');
  plans.append(element('h3', 'dispatch-agenda-heading', 'Plans'), lists(groups, nav, countdown));
  workspace.append(overview, plans, archive(archived, nav));
  tick();
  target.append(workspace);
  return tick;
}
