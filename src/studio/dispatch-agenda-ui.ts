import type { AgendaItem } from '../data/dispatch';
import { addCalendarDays } from '../data/dispatch';
import { element } from '../scripts/render-record';

export type AgendaView = 'calendar' | 'list' | 'matrix';
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
interface Navigation {
  month: string;
  today: string;
  mode: AgendaView;
  editing: Partial<AgendaItem> | null;
  moveMonth: (delta: number) => void;
  modeChange: (mode: AgendaView) => void;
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

function row(item: AgendaItem, nav: Navigation) {
  const shell = element('article', 'dispatch-plan-row');
  shell.dataset.done = String(item.done);
  const detail = element('div', 'dispatch-plan-info');
  detail.append(button(item.title, () => nav.edit(item), 'dispatch-plan-title'),
    element('small', '', [item.day || 'Unscheduled', item.start && (item.start + (item.end ? '–' + item.end : ''))].filter(Boolean).join(' · ')));
  if (item.notes) detail.append(element('p', '', item.notes));
  shell.append(detail, button(item.done ? 'Reopen' : 'Done', () => nav.update('toggle-agenda', item.id)));
  return shell;
}

function calendar(entries: AgendaItem[], nav: Navigation) {
  const grid = element('div', 'dispatch-calendar');
  const first = nav.month + '-01';
  const start = addCalendarDays(first, -(new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7);
  for (const day of weekdays) grid.append(element('div', 'dispatch-weekday', day));
  for (let index = 0; index < 42; index++) {
    const day = addCalendarDays(start, index);
    const cell = element('div', 'dispatch-calendar-day');
    cell.dataset.outside = String(!day.startsWith(nav.month));
    cell.dataset.today = String(day === nav.today);
    const date = button(String(Number(day.slice(-2))), () => nav.edit({ day }), 'dispatch-date');
    date.setAttribute('aria-label', 'Add plan on ' + day);
    cell.append(date);
    for (const item of entries.filter((candidate) => candidate.day === day)) {
      const event = button(item.title, () => nav.edit(item), 'dispatch-calendar-entry');
      event.dataset.urgent = String(item.urgent);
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

export function showAgenda(target: HTMLElement, entries: AgendaItem[], nav: Navigation) {
  target.replaceChildren();
  const toolbar = element('div', 'dispatch-agenda-tools');
  const modes = element('div', 'dispatch-view-switch');
  for (const [type, label] of [['calendar', 'Calendar'], ['list', 'List'], ['matrix', 'Priority matrix']] as const) {
    const item = button(label, () => nav.modeChange(type));
    item.setAttribute('aria-pressed', String(nav.mode === type));
    modes.append(item);
  }
  const months = element('div', 'dispatch-month');
  const prev = button('←', () => nav.moveMonth(-1)), next = button('→', () => nav.moveMonth(1));
  prev.setAttribute('aria-label', 'Previous month');
  next.setAttribute('aria-label', 'Next month');
  const label = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(nav.month + '-01T12:00:00Z'));
  months.append(prev, element('strong', '', label), next);
  toolbar.append(modes, months, button('New plan', () => nav.edit({ day: nav.month === nav.today.slice(0, 7) ? nav.today : nav.month + '-01' }), 'dispatch-button dispatch-primary'));
  target.append(toolbar);
  if (nav.editing) target.append(editPlan(nav.editing, nav));
  if (nav.mode === 'calendar') {
    target.append(calendar(entries, nav));
    const unscheduled = entries.filter((item) => !item.day);
    if (unscheduled.length) {
      const backlog = element('section', 'dispatch-agenda-list');
      backlog.append(element('h4', '', 'Unscheduled'), ...unscheduled.map((item) => row(item, nav)));
      target.append(backlog);
    }
  } else if (nav.mode === 'list') {
    const list = element('div', 'dispatch-agenda-list');
    if (entries.length) list.append(...entries.map((item) => row(item, nav)));
    else list.append(element('p', 'dispatch-muted', 'No plans this month.'));
    target.append(list);
  } else {
    const matrix = element('div', 'dispatch-matrix');
    for (const [important, urgent, label] of [[true, true, 'Important · Urgent'], [true, false, 'Important · Not urgent'], [false, true, 'Not important · Urgent'], [false, false, 'Not important · Not urgent']] as const) {
      const quadrant = element('section', 'dispatch-quadrant');
      quadrant.dataset.important = String(important);
      quadrant.dataset.urgent = String(urgent);
      quadrant.append(element('h4', '', label));
      const subset = entries.filter((item) => item.important === important && item.urgent === urgent);
      if (subset.length) quadrant.append(...subset.map((item) => row(item, nav)));
      else quadrant.append(element('p', 'dispatch-muted', 'No plans in this quadrant.'));
      matrix.append(quadrant);
    }
    target.append(matrix);
  }
}
