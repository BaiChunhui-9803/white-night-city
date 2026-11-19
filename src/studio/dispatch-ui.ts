import '../styles/dispatch.css';
import { calendarGrid, categories, dateCount, monthDates, portalDay, stepCalendarMonth, twoCalendarWeeks, validDay,
  type AgendaItem, type DispatchState, type TaskCategory, type TrainingDayDetail } from '../data/dispatch';
import { codexCheckInterval, codexRecency, recencyScale } from '../data/codex-recency';
import { element } from '../scripts/render-record';
import { showAgenda } from './dispatch-agenda-ui';
import { loadGitActivity, showGit } from './dispatch-git-ui';
import { metricAmount, renderSunbursts } from './dispatch-sunburst';
import { showTraining } from './dispatch-training-ui';

const endpoint = '/studio/dispatch.json';
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
type Panel = 'codex' | 'agenda' | 'training' | 'git';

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
      <button type="button" data-panel="git" aria-pressed="false">Git</button>
    </nav>
    <div class="dispatch-toolbar">
      <form class="dispatch-range">
        <label>From <input name="from" type="date" required /></label>
        <label>To <input name="to" type="date" required /></label>
        <button type="submit" class="dispatch-button">Apply dates</button>
        <button type="button" data-range-preset class="dispatch-button">Two calendar weeks</button>
      </form>
      <div class="dispatch-month" data-training-month hidden></div>
      <div class="dispatch-actions"></div>
    </div>
    <p class="dispatch-status" role="status">Connecting to local Dispatch data…</p>
    <div class="dispatch-content"></div>`;
  board.append(frame);
  const content = frame.querySelector<HTMLElement>('.dispatch-content')!;
  const datesForm = frame.querySelector<HTMLFormElement>('.dispatch-range')!;
  const toolbar = frame.querySelector<HTMLElement>('.dispatch-toolbar')!;
  const monthTools = frame.querySelector<HTMLElement>('[data-training-month]')!;
  const actions = frame.querySelector<HTMLElement>('.dispatch-actions')!;
  const status = frame.querySelector<HTMLElement>('.dispatch-status')!;
  const fromInput = datesForm.elements.namedItem('from') as HTMLInputElement;
  const toInput = datesForm.elements.namedItem('to') as HTMLInputElement;
  const lifetime = new AbortController();
  const now = portalDay();
  let codexDates = twoCalendarWeeks(now);
  const currentMonth = now.slice(0, 7);
  const view = new URLSearchParams(location.search);
  const initialView = view.get('view');
  let panel: Panel = initialView === 'training' || initialView === 'git' || initialView === 'agenda' ? initialView : 'codex';
  const requestedMonth = view.get('month') ?? '';
  const monthInUrl = validDay(requestedMonth + '-01');
  let agendaMonth = initialView === 'agenda' && monthInUrl ? requestedMonth : currentMonth;
  let trainingMonth = initialView === 'training' && monthInUrl && requestedMonth <= currentMonth ? requestedMonth : currentMonth;
  let archiveOpen = false;
  let editing: Partial<AgendaItem> | null = null;
  let state: DispatchState | null = null;
  let git: Awaited<ReturnType<typeof loadGitActivity>> | null = null;
  let sequence = 0, pending = false, checkingCodex = false;
  let codexTimer: ReturnType<typeof setTimeout> | undefined;
  let tasksOpen = false;
  let chartGroup: TaskCategory | null = null;
  let automaticTraining = false;
  let trainingConfigured = false;
  try { automaticTraining = localStorage.getItem('wnc-xunji-auto') === 'true'; } catch {}

  function updateDateInputs() {
    fromInput.value = codexDates.from;
    toInput.value = codexDates.to;
  }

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

  function updateRecency() {
    const now = Date.now();
    for (const time of content.querySelectorAll<HTMLTimeElement>('time[data-active-at]')) {
      const { label, color } = codexRecency(Number(time.dataset.activeAt), now);
      time.textContent = label;
      time.style.backgroundColor = color;
    }
  }

  function updateCodexScan(reviewed: DispatchState['reviewed']) {
    const note = content.querySelector('.dispatch-scan-note');
    if (!note) return;
    note.textContent = reviewed
      ? 'Last check ' + beijingTime.format(new Date(reviewed.at)) + ' · ' + reviewed.files + ' local files'
        + (reviewed.limited ? ' · Partial scan' : '') + ' · Hourly in this view'
      : 'Waiting for saved Codex sessions · Hourly in this view';
  }

  async function load({ background = false, refreshGit = false } = {}) {
    const ticket = ++sequence;
    if (panel === 'git') {
      const current = await loadGitActivity(lifetime.signal, refreshGit);
      if (lifetime.signal.aborted || ticket !== sequence) return false;
      git = current;
    } else {
      const dates = panel === 'training' ? calendarGrid(trainingMonth) : codexDates;
      const query = new URLSearchParams({ ...dates, month: agendaMonth });
      const current = await request<DispatchState>('?' + query.toString());
      if (lifetime.signal.aborted || ticket !== sequence) return false;
      trainingConfigured = current.training.configured;
      if (background && state && (content.querySelector('select:focus')
        || JSON.stringify(state.tasks) === JSON.stringify(current.tasks))) {
        updateCodexScan(current.reviewed);
        updateRecency();
        return true;
      }
      state = current;
    }
    render();
    return true;
  }

  async function act<T>(body: Record<string, unknown>, waiting: string, done: (result: T) => string, after?: () => void) {
    if (pending || lifetime.signal.aborted) return;
    const startedIn = panel;
    pending = true;
    say(waiting);
    try {
      const result = await request<T>('', body);
      after?.();
      if (startedIn === panel && await load()) say(done(result));
    } catch (error) {
      if (startedIn === panel) say(error instanceof Error ? error.message : 'The local request failed.', true);
    } finally { pending = false; }
  }

  function refresh(message: string, { check = false, refreshGit = false } = {}) {
    say(message);
    const ticket = sequence + 1;
    void load({ refreshGit }).then((loaded) => {
      if (!loaded) return;
      say(panel === 'git' ? 'Local working tree · GitHub profile' : 'Dates use Asia/Shanghai.');
      if (check && panel === 'codex') void checkCodex();
    }).catch((error: unknown) => {
      if (ticket === sequence) say(error instanceof Error ? error.message : 'Dispatch could not be loaded.', true);
    });
  }

  function scheduleCodex() {
    clearTimeout(codexTimer);
    if (panel === 'codex' && !lifetime.signal.aborted) codexTimer = setTimeout(() => void checkCodex(), codexCheckInterval);
  }

  async function checkCodex() {
    if (panel !== 'codex' || lifetime.signal.aborted) return;
    if (pending || checkingCodex || document.visibilityState !== 'visible') { scheduleCodex(); return; }
    const dates = codexDates;
    checkingCodex = true;
    try {
      await request('', { action: 'sync-codex', ...dates, automatic: true });
      if (panel === 'codex' && codexDates === dates && !pending) await load({ background: true });
    } catch {
      if (panel === 'codex' && codexDates === dates && !pending) say('Automatic check unavailable. You can sync again manually.', true);
    } finally {
      checkingCodex = false;
      scheduleCodex();
    }
  }

  function syncCodex() {
    void act<{ files: number; turns: number; partial: boolean }>({ action: 'sync-codex', ...codexDates },
      'Checking saved Codex sessions…',
      (result) => result.files + ' files checked · ' + result.turns + ' turns read'
        + (result.partial ? ' · Partial scan' : '')).then(scheduleCodex);
  }

  function syncTraining(today = false) {
    void act<{ fetched: number; cached: number; failed: number; activityRecorded?: boolean | null }>(
      { action: 'sync-training', ...monthDates(trainingMonth), today }, 'Reading Xunji training dates…',
      (result) => result.fetched + ' days read · ' + result.cached + ' cached'
        + (result.failed ? ' · ' + result.failed + ' unavailable. Previous results kept.' : '')
        + (result.activityRecorded === false ? ' · Activity receipt unavailable.' : ''));
  }

  function codexPanel(data: DispatchState) {
    renderSunbursts(content, data.tasks, chartGroup, (selected) => { chartGroup = selected; });
    content.append(element('p', 'dispatch-muted dispatch-scan-note'));
    updateCodexScan(data.reviewed);
    const details = element('details', 'dispatch-details');
    details.open = tasksOpen;
    details.addEventListener('toggle', () => { if (details.isConnected) tasksOpen = details.open; });
    details.append(element('summary', '', 'Tasks and categories'));
    if (!data.tasks.length) {
      details.append(element('p', 'dispatch-muted', 'No saved tasks match these dates.'));
    } else {
      const scale = element('div', 'dispatch-recency-scale');
      scale.setAttribute('role', 'group');
      scale.setAttribute('aria-label', 'Time since last recorded activity');
      scale.style.background = 'linear-gradient(90deg, ' + recencyScale.map(({ color }) => color).join(', ') + ')';
      for (const { label } of recencyScale) scale.append(element('span', '', label));
      const wrap = element('div', 'dispatch-task-overflow');
      const table = element('table', 'dispatch-task-table');
      const header = table.createTHead().insertRow();
      for (const label of ['Conversation', 'Activity totals', 'Last active', 'Category']) {
        const heading = element('th', '', label);
        heading.scope = 'col';
        header.append(heading);
      }
      const rows = table.createTBody();
      for (const task of data.tasks) {
        const row = rows.insertRow();
        const title = element('a', '', task.title);
        title.href = 'codex://threads/' + task.id;
        const values = [metricAmount('milliseconds', task.milliseconds), metricAmount('exchanges', task.exchanges) + ' Q&A',
          metricAmount('tokens', task.tokens) + ' tokens'].join(' · ');
        row.insertCell().append(title);
        row.insertCell().append(element('small', '', values));
        const cell = row.insertCell();
        if (task.lastActive && Number.isFinite(task.lastActive)) {
          const age = element('time', 'dispatch-activity-age');
          age.dataset.activeAt = String(task.lastActive);
          age.dateTime = new Date(task.lastActive).toISOString();
          age.title = beijingTime.format(new Date(task.lastActive)) + ' · Asia/Shanghai';
          cell.append(age);
        } else cell.textContent = '—';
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
        row.insertCell().append(select);
      }
      wrap.append(table);
      details.append(scale, wrap);
    }
    content.append(details, element('p', 'dispatch-muted dispatch-metric-note',
      'Totals use the selected dates. Last active shows the latest saved event known for each conversation.'));
    updateRecency();
  }

  function agendaPanel(data: DispatchState) {
    showAgenda(content, data.agenda, data.archivedAgenda, {
      today: data.today, month: agendaMonth, editing, archiveOpen,
      setMonth(month) {
        if (month === agendaMonth || !validDay(month + '-01')) return;
        agendaMonth = month;
        editing = null;
        refresh('Loading agenda…');
      },
      setArchiveOpen(open) { archiveOpen = open; },
      edit(item) { editing = item; render(); if (item) content.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); },
      submit(form, id) {
        const submitted = editing;
        const values = new FormData(form);
        const fields = Object.fromEntries(['title', 'day', 'start', 'end', 'notes'].map((key) => [key, values.get(key) ?? '']));
        const flags = Object.fromEntries(['important', 'urgent', 'done'].map((key) => [key, values.has(key)]));
        void act({ action: 'save-agenda', id, ...fields, ...flags }, 'Saving plan…', () => 'Plan saved.', () => {
          if (editing !== submitted) return;
          editing = null;
          if (fields.day && typeof fields.day === 'string') agendaMonth = fields.day.slice(0, 7);
        });
      },
      update(action, id) {
        void act({ action, id }, 'Updating plan…', () => action === 'archive-agenda' ? 'Plan archived.' : 'Plan updated.', () => { editing = null; });
      },
    });
  }

  function browseTraining(month: string) {
    trainingMonth = month;
    refresh('Loading training month…');
  }

  function trainingToolbar() {
    const current = portalDay().slice(0, 7);
    const prev = makeButton('‹', () => browseTraining(stepCalendarMonth(trainingMonth, -1)));
    const next = makeButton('›', () => browseTraining(stepCalendarMonth(trainingMonth, 1)));
    prev.setAttribute('aria-label', 'Previous training month');
    next.setAttribute('aria-label', 'Next training month');
    next.disabled = trainingMonth >= current;
    monthTools.replaceChildren(prev, element('strong', '', monthName.format(new Date(trainingMonth + '-01T12:00:00Z'))),
      next, makeButton('This month', () => browseTraining(current)));
    const control = element('label', 'dispatch-auto', 'Auto sync today · 5 min');
    const toggle = element('input', '');
    toggle.type = 'checkbox';
    toggle.checked = automaticTraining;
    toggle.disabled = !trainingConfigured;
    toggle.addEventListener('change', () => {
      automaticTraining = toggle.checked;
      try { localStorage.setItem('wnc-xunji-auto', String(automaticTraining)); } catch {}
      if (automaticTraining) syncTraining(true);
    });
    control.prepend(toggle);
    const sync = makeButton('Sync Xunji', () => syncTraining(), true);
    sync.disabled = !trainingConfigured;
    actions.append(control, sync);
  }

  function render() {
    if (lifetime.signal.aborted) return;
    toolbar.hidden = panel === 'agenda';
    datesForm.hidden = panel !== 'codex';
    monthTools.hidden = panel !== 'training';
    for (const button of frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]')) {
      button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
    }
    actions.replaceChildren();
    if (panel === 'codex') actions.append(makeButton('Sync Codex', syncCodex, true));
    if (panel === 'training') trainingToolbar();
    if (panel === 'git') actions.append(makeButton('Refresh Git', () => refresh('Refreshing Git data…', { refreshGit: true })));
    content.replaceChildren();
    if (panel === 'git' && git) showGit(content, git);
    else if (panel === 'codex' && state) codexPanel(state);
    else if (panel === 'agenda' && state) agendaPanel(state);
    else if (panel === 'training' && state) {
      showTraining(content, state, trainingMonth, (day) => request<TrainingDayDetail>('', { action: 'training-detail', day }));
    }
  }

  frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]').forEach((button) => button.addEventListener('click', () => {
    const selected = button.dataset.panel as Panel;
    if (selected === panel) return;
    panel = selected;
    state = null;
    git = null;
    clearTimeout(codexTimer);
    render();
    refresh('Loading ' + button.textContent?.toLowerCase() + '…', { check: true });
  }));
  datesForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!fromInput.value || !toInput.value || fromInput.value > toInput.value || dateCount({ from: fromInput.value, to: toInput.value }) > 366) {
      say('Choose a date range of up to 366 days.', true);
      return;
    }
    codexDates = { from: fromInput.value, to: toInput.value };
    refresh('Loading date range…', { check: true });
  });
  frame.querySelector('[data-range-preset]')?.addEventListener('click', () => {
    codexDates = twoCalendarWeeks();
    updateDateInputs();
    refresh('Loading date range…', { check: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && panel === 'codex') void checkCodex();
  }, { signal: lifetime.signal });
  const trainingTimer = setInterval(() => {
    if (!automaticTraining || !trainingConfigured || document.visibilityState !== 'visible') return;
    if (panel === 'training') syncTraining(true);
    else void request('', { action: 'sync-training', ...monthDates(trainingMonth), today: true }).catch(() => {});
  }, 300_000);
  const ageTimer = setInterval(() => { if (panel === 'codex' && document.visibilityState === 'visible') updateRecency(); }, 60_000);
  updateDateInputs();
  render();
  refresh('Connecting to local Dispatch data…', { check: true });
  return () => { lifetime.abort(); clearTimeout(codexTimer); clearInterval(trainingTimer); clearInterval(ageTimer); };
}
