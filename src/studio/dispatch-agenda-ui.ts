import type { AgendaItem } from '../data/dispatch';
import { addCalendarDays, calendarGrid, dateCount, stepCalendarMonth, validDay, weekdays } from '../data/dispatch';
import { element } from '../scripts/render-record';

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

function row(item: AgendaItem, nav?: Navigation) {
  const shell = element('article', 'dispatch-plan-row');
  shell.dataset.done = String(item.done);
  const detail = element('div', 'dispatch-plan-info');
  const title = nav ? button(item.title, () => nav.edit(item), 'dispatch-plan-title') : element('strong', 'dispatch-plan-title', item.title);
  detail.append(title,
    element('small', '', [item.day || 'Unscheduled', item.start && (item.start + (item.end ? '–' + item.end : ''))].filter(Boolean).join(' · ')));
  if (item.notes) detail.append(element('p', '', item.notes));
  shell.append(detail);
  if (nav) shell.append(button(item.done ? 'Reopen' : 'Done', () => nav.update('toggle-agenda', item.id)));
  return shell;
}

function calendar(entries: AgendaItem[], nav: Navigation) {
  const grid = element('div', 'dispatch-calendar dispatch-agenda-calendar');
  const dates = calendarGrid(nav.month, 6);
  for (const day of weekdays) grid.append(element('div', 'dispatch-weekday', day));
  const days = dateCount(dates);
  for (let index = 0; index < days; index++) {
    const day = addCalendarDays(dates.from, index);
    const cell = element('div', 'dispatch-calendar-day');
    cell.dataset.outside = String(!day.startsWith(nav.month));
    cell.dataset.today = String(day === nav.today);
    const date = button(String(Number(day.slice(-2))), () => nav.edit({ day }), 'dispatch-date');
    date.setAttribute('aria-label', 'Add plan on ' + day);
    if (day === nav.today) date.setAttribute('aria-current', 'date');
    cell.append(date);
    for (const item of entries.filter((candidate) => candidate.day === day)) {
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

function toolbar(nav: Navigation) {
  const controls = element('div', 'dispatch-agenda-tools');
  const months = element('div', 'dispatch-month');
  const prev = button('←', () => nav.setMonth(stepCalendarMonth(nav.month, -1)));
  const next = button('→', () => nav.setMonth(stepCalendarMonth(nav.month, 1)));
  prev.setAttribute('aria-label', 'Previous month');
  next.setAttribute('aria-label', 'Next month');
  const picker = element('input', 'dispatch-agenda-month');
  picker.type = 'month';
  picker.value = nav.month;
  picker.setAttribute('aria-label', 'Agenda month');
  picker.addEventListener('change', () => {
    if (validDay(picker.value + '-01')) nav.setMonth(picker.value);
    else picker.value = nav.month;
  });
  months.append(prev, picker, next);
  const defaultDay = nav.month === nav.today.slice(0, 7) ? nav.today : nav.month + '-01';
  controls.append(months, button('New plan', () => nav.edit({ day: defaultDay }), 'dispatch-button dispatch-primary'));
  return controls;
}

function matrix(groups: PrioritySection[], nav: Navigation) {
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
        list.append(entry);
      }
      quadrant.append(list);
    }
    grid.append(quadrant);
  }
  return grid;
}

function lists(groups: PrioritySection[], nav: Navigation) {
  const grid = element('div', 'dispatch-agenda-lists');
  for (const { priority, items } of groups) {
    const list = element('section', 'dispatch-agenda-list');
    list.dataset.priority = priority.key;
    list.append(element('h4', '', priority.title));
    if (items.length) list.append(...items.map((item) => row(item, nav)));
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
  } else details.append(element('p', 'dispatch-muted', 'No archived plans for this month.'));
  return details;
}

export function showAgenda(target: HTMLElement, entries: AgendaItem[], archived: AgendaItem[], nav: Navigation) {
  const workspace = element('div', 'dispatch-agenda-workspace');
  workspace.append(toolbar(nav));
  if (nav.editing) workspace.append(editPlan(nav.editing, nav));

  const groups = priorities.map((priority) => ({ priority, items: entries.filter((item) => priorityFor(item) === priority) }));
  const overview = element('div', 'dispatch-agenda-overview');
  const calendarSection = element('section', '');
  calendarSection.append(element('h3', 'dispatch-agenda-heading', 'Calendar'), calendar(entries, nav));
  const prioritySection = element('section', '');
  prioritySection.append(element('h3', 'dispatch-agenda-heading', 'Priority matrix'), matrix(groups, nav));
  overview.append(calendarSection, prioritySection);

  const plans = element('section', 'dispatch-agenda-plans');
  plans.append(element('h3', 'dispatch-agenda-heading', 'Plans'), lists(groups, nav));
  workspace.append(overview, plans, archive(archived, nav));
  target.append(workspace);
}
