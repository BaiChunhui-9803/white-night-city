import '../styles/dispatch.css';
import { addCalendarDays, categories, dateCount, portalDay, twoCalendarWeeks, type AgendaItem, type DispatchState, type TaskCategory } from '../data/dispatch';
import { element } from '../scripts/render-record';
import { showAgenda, type AgendaView } from './dispatch-agenda-ui';
import { metricAmount, renderSunbursts } from './dispatch-sunburst';

const endpoint = '/studio/dispatch.json';
type Panel = 'codex' | 'agenda' | 'training';

function makeButton(text: string, action: () => void, emphasized = false) {
  const button = element('button', emphasized ? 'dispatch-button dispatch-primary' : 'dispatch-button', text);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

export function mountDispatch(board: HTMLElement) {
  const frame = element('div', 'dispatch-console');
  frame.innerHTML = `
    <nav class="dispatch-tabs" aria-label="Dispatch panels">
      <button type="button" data-panel="codex" aria-pressed="true">Codex activity</button>
      <button type="button" data-panel="agenda" aria-pressed="false">Agenda</button>
      <button type="button" data-panel="training" aria-pressed="false">Training</button>
    </nav>
    <div class="dispatch-toolbar">
      <form class="dispatch-range">
        <label>From <input name="from" type="date" required /></label>
        <label>To <input name="to" type="date" required /></label>
        <button type="submit" class="dispatch-button">Apply dates</button>
        <button type="button" data-week class="dispatch-button">Two calendar weeks</button>
      </form>
      <div class="dispatch-actions"></div>
    </div>
    <p class="dispatch-status" role="status">Connecting to local Dispatch data…</p>
    <div class="dispatch-content"></div>`;
  board.append(frame);
  const content = frame.querySelector<HTMLElement>('.dispatch-content')!;
  const datesForm = frame.querySelector<HTMLFormElement>('.dispatch-range')!;
  const toolbar = frame.querySelector<HTMLElement>('.dispatch-toolbar')!;
  const actions = frame.querySelector<HTMLElement>('.dispatch-actions')!;
  const status = frame.querySelector<HTMLElement>('.dispatch-status')!;
  const fromInput = datesForm.elements.namedItem('from') as HTMLInputElement;
  const toInput = datesForm.elements.namedItem('to') as HTMLInputElement;
  const lifetime = new AbortController();
  let range = twoCalendarWeeks();
  let month = portalDay().slice(0, 7);
  let panel: Panel = 'codex';
  let agendaMode: AgendaView = 'calendar';
  let editing: Partial<AgendaItem> | null = null;
  let state: DispatchState | null = null;
  let sequence = 0, pending = false;
  let polling: ReturnType<typeof setInterval> | undefined;
  let automatic = false;
  try { automatic = localStorage.getItem('wnc-xunji-auto') === 'true'; } catch {}
  fromInput.value = range.from;
  toInput.value = range.to;

  function say(message: string, error = false) {
    if (lifetime.signal.aborted) return;
    status.textContent = message;
    status.dataset.error = String(error);
  }

  async function request<T>(params: string, body?: Record<string, unknown>) {
    const response = await fetch(endpoint + params, {
      signal: lifetime.signal,
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The local request failed.');
    return data as T;
  }

  async function load() {
    const ticket = ++sequence;
    const query = new URLSearchParams({ ...range, month });
    const current = await request<DispatchState>('?' + query.toString());
    if (lifetime.signal.aborted || ticket !== sequence) return;
    state = current;
    render();
  }

  async function act<T>(body: Record<string, unknown>, waiting: string, done: (result: T) => string, after?: () => void) {
    if (pending || lifetime.signal.aborted) return;
    pending = true;
    say(waiting);
    try {
      const result = await request<T>('', body);
      after?.();
      await load();
      say(done(result));
    } catch (error) {
      say(error instanceof Error ? error.message : 'The local request failed.', true);
    } finally { pending = false; }
  }

  function refresh(message: string) {
    say(message);
    void load().then(() => say('Local data ready.')).catch((error: unknown) =>
      say(error instanceof Error ? error.message : 'Dispatch could not be loaded.', true));
  }

  function syncCodex() {
    void act<{ files: number; turns: number; partial: boolean }>({ action: 'sync-codex', ...range },
      'Reading saved Codex sessions…',
      (result) => result.turns + ' turns read across ' + result.files + ' files' + (result.partial ? ' · Partial scan' : ''));
  }

  function syncTraining(today = false) {
    void act<{ fetched: number; cached: number; failed: number; activityRecorded?: boolean | null }>({ action: 'sync-training', ...range, today },
      'Reading Xunji training dates…',
      (result) => result.fetched + ' days read · ' + result.cached + ' cached'
        + (result.failed ? ' · ' + result.failed + ' unavailable. Previous results kept.' : '')
        + (result.activityRecorded === false ? ' · Activity receipt unavailable.' : ''));
  }

  function scheduleTraining() {
    clearInterval(polling);
    if (!automatic || !state?.training.configured) return;
    polling = setInterval(() => {
      if (document.visibilityState === 'visible') syncTraining(true);
    }, 300_000);
  }

  function codexPanel(data: DispatchState) {
    renderSunbursts(content, data.tasks);
    const note = data.reviewed
      ? 'Saved sessions checked: ' + data.reviewed.files + (data.reviewed.limited ? ' · Partial scan' : '')
      : 'Sync local sessions to populate the charts.';
    content.append(element('p', 'dispatch-muted', note));
    const details = element('details', 'dispatch-details');
    const summary = element('summary', '', 'Tasks and categories');
    details.append(summary);
    if (!data.tasks.length) details.append(element('p', 'dispatch-muted', 'No saved tasks match these dates.'));
    for (const task of data.tasks) {
      const row = element('div', 'dispatch-task');
      const title = element('a', '', task.title);
      title.href = 'codex://threads/' + task.id;
      const values = element('small', '', [metricAmount('milliseconds', task.milliseconds), metricAmount('exchanges', task.exchanges) + ' Q&A', metricAmount('tokens', task.tokens) + ' tokens'].join(' · '));
      const select = element('select', '');
      select.setAttribute('aria-label', 'Category for ' + task.title);
      for (const id of Object.keys(categories) as TaskCategory[]) {
        const option = element('option', '', categories[id].title);
        option.value = id;
        option.selected = id === task.category;
        select.append(option);
      }
      select.addEventListener('change', () => {
        void act({ action: 'category', id: task.id, category: select.value }, 'Saving category…', () => 'Task category saved.');
      });
      row.append(title, values, select);
      details.append(row);
    }
    content.append(details, element('p', 'dispatch-muted dispatch-metric-note',
      'Time uses completed or interrupted main turns. Q&A counts completed prompt–reply turns. Tokens use saved usage records, including linked agents when available.'));
  }

  function agendaPanel(data: DispatchState) {
    showAgenda(content, data.agenda, {
      today: data.today, month, mode: agendaMode, editing,
      moveMonth(delta) {
        const next = new Date(month + '-01T12:00:00Z');
        next.setUTCMonth(next.getUTCMonth() + delta);
        month = next.toISOString().slice(0, 7);
        editing = null;
        refresh('Loading agenda…');
      },
      modeChange(mode) { agendaMode = mode; render(); },
      edit(item) { editing = item; render(); if (item) content.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); },
      submit(form, id) {
        const values = new FormData(form);
        const fields = Object.fromEntries(['title', 'day', 'start', 'end', 'notes'].map((key) => [key, values.get(key) ?? '']));
        const flags = Object.fromEntries(['important', 'urgent', 'done'].map((key) => [key, values.has(key)]));
        void act({ action: 'save-agenda', id, ...fields, ...flags }, 'Saving plan…', () => 'Plan saved.', () => {
          editing = null;
          if (fields.day && typeof fields.day === 'string') month = fields.day.slice(0, 7);
        });
      },
      update(action, id) {
        void act({ action, id }, 'Updating plan…', () => action === 'archive-agenda' ? 'Plan archived.' : 'Plan updated.', () => { editing = null; });
      },
    });
  }

  function trainingPanel(data: DispatchState) {
    const training = data.training;
    const items = training.items;
    const summary = element('div', 'dispatch-training-summary');
    for (const [kind, name] of [['gym', 'Fitness'], ['swimming', 'Swimming']] as const) {
      const group = items.filter((item) => item.kind === kind);
      const seconds = group.reduce((sum, item) => sum + (item.seconds ?? 0), 0);
      const card = element('div', 'dispatch-training-card');
      card.dataset.kind = kind;
      card.append(element('h4', '', name), element('strong', '', String(group.length)),
        element('span', '', 'sessions' + (seconds ? ' · ' + metricAmount('milliseconds', seconds * 1000) : '')));
      summary.append(card);
    }
    content.append(summary);
    const trend = element('div', 'dispatch-training-trend');
    const days = Array.from({ length: dateCount(data.dates) }, (_, i) => {
      const day = addCalendarDays(data.dates.from, i);
      const matching = items.filter((row) => row.day === day);
      return { day, gym: matching.filter((item) => item.kind === 'gym').length, swimming: matching.filter((item) => item.kind === 'swimming').length };
    });
    const max = Math.max(1, ...days.map((item) => item.gym + item.swimming));
    for (const day of days) {
      const column = element('div', 'dispatch-training-day');
      column.title = day.day + ' · ' + day.gym + ' fitness · ' + day.swimming + ' swimming';
      column.setAttribute('aria-label', column.title);
      for (const kind of ['gym', 'swimming'] as const) {
        const bar = element('i', '');
        bar.dataset.kind = kind;
        bar.style.height = (day[kind] / max * 100) + '%';
        column.append(bar);
      }
      if (days.length <= 16 || day.day === data.dates.from || day.day === data.dates.to) column.append(element('small', '', day.day.slice(5)));
      trend.append(column);
    }
    content.append(trend);
    const info = element('p', 'dispatch-muted', !training.configured ? 'Configure a Xunji training credential on this computer.'
      : training.checkedDays ? training.checkedDays + ' days checked' + (!items.length ? ' · No training records returned.' : '') : 'Sync training to read your Xunji records.');
    const skill = element('a', 'text-link', 'Open Xunji skill ↗');
    skill.href = '/?skill=xunji-all-skills#creations/skills/codex';
    info.append(' ', skill);
    content.append(info);
    if (items.length) {
      const records = element('div', 'dispatch-training-list');
      for (const item of items) {
        const row = element('div', '');
        const distance = item.distance === null ? '' : String(item.distance) + ' ' + (item.distanceUnit ?? '(source units)');
        row.append(element('time', '', item.day), element('strong', '', item.title), element('small', '',
          [item.kind === 'gym' ? 'Fitness' : item.kind === 'swimming' ? 'Swimming' : 'Other', item.seconds !== null && metricAmount('milliseconds', item.seconds * 1000), distance].filter(Boolean).join(' · ')));
        records.append(row);
      }
      content.append(records);
    }
  }

  function render() {
    if (lifetime.signal.aborted) return;
    toolbar.hidden = panel === 'agenda';
    for (const button of frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]')) button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
    actions.replaceChildren();
    if (panel === 'codex') actions.append(makeButton('Sync Codex', syncCodex, true));
    if (panel === 'training') {
      const control = element('label', 'dispatch-auto', 'Auto sync today · 5 min');
      const toggle = element('input', '');
      toggle.type = 'checkbox';
      toggle.checked = automatic;
      toggle.disabled = !state?.training.configured;
      toggle.addEventListener('change', () => {
        automatic = toggle.checked;
        try { localStorage.setItem('wnc-xunji-auto', String(automatic)); } catch {}
        scheduleTraining();
        if (automatic) syncTraining(true);
      });
      control.prepend(toggle);
      const sync = makeButton('Sync Xunji', () => syncTraining(), true);
      sync.disabled = !state?.training.configured;
      actions.append(control, sync);
    }
    content.replaceChildren();
    if (!state) return;
    if (panel === 'codex') codexPanel(state);
    else if (panel === 'agenda') agendaPanel(state);
    else trainingPanel(state);
  }

  frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]').forEach((button) => button.addEventListener('click', () => {
    panel = button.dataset.panel as Panel;
    render();
  }));
  datesForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!fromInput.value || !toInput.value || fromInput.value > toInput.value || dateCount({ from: fromInput.value, to: toInput.value }) > 366) {
      say('Choose a date range of up to 366 days.', true);
      return;
    }
    range = { from: fromInput.value, to: toInput.value };
    refresh('Loading date range…');
  });
  frame.querySelector('[data-week]')?.addEventListener('click', () => {
    range = twoCalendarWeeks();
    fromInput.value = range.from;
    toInput.value = range.to;
    refresh('Loading the previous and current calendar weeks…');
  });
  render();
  void load().then(() => { say('Date range uses Asia/Shanghai.'); scheduleTraining(); })
    .catch((error: unknown) => say(error instanceof Error ? error.message : 'Dispatch could not be loaded.', true));
  return () => { lifetime.abort(); clearInterval(polling); };
}
