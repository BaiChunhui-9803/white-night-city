import '../styles/dispatch.css';
import { calendarGrid, categories, dateCount, monthDates, portalDay, stepCalendarMonth, twoCalendarWeeks, validDay,
  type AgendaItem, type Dates, type DispatchState, type TaskCategory, type TrainingDayDetail } from '../data/dispatch';
import type { WorkReport } from '../data/dispatch-work';
import { codexRecency, recencyScale } from '../data/codex-recency';
import { agencyScene, sceneHash } from '../data/interiors';
import { refreshLabel, refreshServices, type RefreshControl, type RefreshService } from '../data/refresh';
import { element } from '../scripts/render-record';
import { showAgenda } from './dispatch-agenda-ui';
import { mountAttendance } from './dispatch-attendance-ui';
import { mountDispatchGit } from './dispatch-git-ui';
import { metricAmount, renderSunbursts } from './dispatch-sunburst';
import { showTraining } from './dispatch-training-ui';
import { createWorkAnalysis } from './dispatch-work-ui';
import { onRefreshSettingsChange, readAgencyState } from './refresh-client';

const endpoint = '/studio/dispatch.json';
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
type Panel = 'activity' | 'agenda' | 'training';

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
      <button type="button" data-panel="activity" aria-pressed="true">Activity</button>
      <button type="button" data-panel="agenda" aria-pressed="false">Agenda</button>
      <button type="button" data-panel="training" aria-pressed="false">Training</button>
    </nav>
    <div class="dispatch-content dispatch-activity-top" data-activity-top hidden>
      <div data-attendance></div>
      <div class="dispatch-activity-git" data-git-activity></div>
    </div>
    <div class="dispatch-toolbar">
      <h3 class="dispatch-codex-heading" data-codex-heading>Codex activity</h3>
      <form class="dispatch-range" aria-label="Codex date range">
        <label>From <input name="from" type="date" required /></label>
        <label>To <input name="to" type="date" required /></label>
        <button type="submit" class="dispatch-button">Apply dates</button>
        <button type="button" data-range-preset class="dispatch-button">Two calendar weeks</button>
      </form>
      <div class="dispatch-month" data-training-month hidden></div>
      <div class="dispatch-actions"></div>
    </div>
    <p class="dispatch-status" role="status">Connecting to local Dispatch data…</p>
    <div class="dispatch-content" data-panel-content></div>`;
  board.append(frame);
  const content = frame.querySelector<HTMLElement>('[data-panel-content]')!;
  const datesForm = frame.querySelector<HTMLFormElement>('.dispatch-range')!;
  const toolbar = frame.querySelector<HTMLElement>('.dispatch-toolbar')!;
  const activityTop = frame.querySelector<HTMLElement>('[data-activity-top]')!;
  const attendanceHost = frame.querySelector<HTMLElement>('[data-attendance]')!;
  const gitHost = frame.querySelector<HTMLElement>('[data-git-activity]')!;
  const codexHeading = frame.querySelector<HTMLElement>('[data-codex-heading]')!;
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
  let panel: Panel = initialView === 'training' || initialView === 'agenda' ? initialView : 'activity';
  const requestedMonth = view.get('month') ?? '';
  const monthInUrl = validDay(requestedMonth + '-01');
  let agendaMonth = initialView === 'agenda' && monthInUrl ? requestedMonth : currentMonth;
  let trainingMonth = initialView === 'training' && monthInUrl && requestedMonth <= currentMonth ? requestedMonth : currentMonth;
  let archiveOpen = false;
  let editing: Partial<AgendaItem> | null = null;
  let state: DispatchState | null = null;
  let closeActivity: (() => void) | undefined;
  let sequence = 0, pending = false, checkingCodex = false;
  let codexTimer: ReturnType<typeof setTimeout> | undefined;
  let trainingTimer: ReturnType<typeof setTimeout> | undefined;
  let tasksOpen = false;
  let chartGroup: TaskCategory | null = null;
  let refreshControls: RefreshControl[] = [];
  let policyReady = false;
  let policyRevision = 0;
  let trainingConfigured = false;
  let workSequence = 0;
  const workAnalysis = createWorkAnalysis();

  const policy = (id: RefreshService) => refreshControls.find((control) => control.id === id) ?? refreshServices[id];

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

  async function syncWorkAnalysis(dates: Dates, force = false) {
    const ticket = ++workSequence;
    workAnalysis.pending(dates);
    const query = new URLSearchParams({ view: 'work-analysis', ...dates });
    if (force) query.set('refresh', '1');
    const current = () => !lifetime.signal.aborted && panel === 'activity' && ticket === workSequence && dates === codexDates;
    try {
      const result = await request<WorkReport>('?' + query.toString());
      if (current()) workAnalysis.update(result);
    } catch (error) {
      if (current()) workAnalysis.fail(error instanceof Error ? error.message : 'Work-weighted activity is unavailable.');
    }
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
    const control = policy('codex-sessions');
    const mode = control.enabled ? 'Every ' + refreshLabel(control.seconds) + ' in this view' : 'Automatic check off';
    note.textContent = reviewed
      ? 'Last check ' + beijingTime.format(new Date(reviewed.at)) + ' · ' + reviewed.files + ' local files'
        + (reviewed.limited ? ' · Partial scan' : '') + ' · ' + mode
      : 'Waiting for saved Codex sessions · ' + mode;
  }

  async function load({ background = false } = {}) {
    const ticket = ++sequence;
    const dates = panel === 'training' ? calendarGrid(trainingMonth) : codexDates;
    const query = new URLSearchParams({ ...dates });
    if (panel === 'agenda') query.set('view', 'agenda');
    const current = await request<DispatchState>('?' + query.toString());
    if (lifetime.signal.aborted || ticket !== sequence) return false;
    trainingConfigured = current.training.configured;
    if (panel === 'activity') void syncWorkAnalysis(dates);
    if (background && state && (content.querySelector('select:focus')
      || JSON.stringify(state.tasks) === JSON.stringify(current.tasks))) {
      updateCodexScan(current.reviewed);
      updateRecency();
      return true;
    }
    state = current;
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

  function refresh(message: string, { check = false } = {}) {
    say(message);
    const ticket = sequence + 1;
    void load().then((loaded) => {
      if (!loaded) return;
      say('Dates use Asia/Shanghai.');
      if (check && panel === 'activity') void checkCodex();
    }).catch((error: unknown) => {
      if (ticket === sequence) say(error instanceof Error ? error.message : 'Dispatch could not be loaded.', true);
    });
  }

  function scheduleCodex() {
    clearTimeout(codexTimer);
    const control = policy('codex-sessions');
    if (panel === 'activity' && policyReady && control.enabled && !lifetime.signal.aborted) {
      codexTimer = setTimeout(() => void checkCodex(), control.seconds * 1000);
    }
  }

  async function checkCodex() {
    if (panel !== 'activity' || !policyReady || !policy('codex-sessions').enabled || lifetime.signal.aborted) return;
    if (pending || checkingCodex || document.visibilityState !== 'visible') { scheduleCodex(); return; }
    const dates = codexDates;
    checkingCodex = true;
    try {
      await request('', { action: 'sync-codex', ...dates, automatic: true });
      if (panel === 'activity' && codexDates === dates && !pending) await load({ background: true });
    } catch {
      if (panel === 'activity' && codexDates === dates && !pending) say('Automatic check unavailable. You can sync again manually.', true);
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

  function syncTraining() {
    void act<{ fetched: number; cached: number; failed: number; activityRecorded?: boolean | null }>(
      { action: 'sync-training', ...monthDates(trainingMonth) }, 'Reading Xunji training dates…',
      (result) => result.fetched + ' days read · ' + result.cached + ' cached'
        + (result.failed ? ' · ' + result.failed + ' unavailable. Previous results kept.' : '')
        + (result.activityRecorded === false ? ' · Activity receipt unavailable.' : ''));
  }

  function scheduleTraining() {
    clearTimeout(trainingTimer);
    const control = policy('xunji');
    if (panel === 'training' && control.enabled && trainingConfigured && !lifetime.signal.aborted) {
      trainingTimer = setTimeout(() => void checkTraining(), control.seconds * 1000);
    }
  }

  async function checkTraining() {
    if (panel !== 'training' || pending || document.visibilityState !== 'visible' || trainingMonth !== portalDay().slice(0, 7)) {
      scheduleTraining();
      return;
    }
    pending = true;
    try {
      const result = await request<{ fetched: number; failed: number }>('', {
        action: 'sync-training', ...monthDates(trainingMonth), today: true,
      });
      if (panel === 'training' && result.fetched) await load();
      else if (panel === 'training' && result.failed) say('Automatic Xunji refresh failed. Cached records are available.', true);
    } catch (error) {
      if (panel === 'training') say(error instanceof Error ? error.message : 'Automatic Xunji refresh failed.', true);
    } finally {
      pending = false;
      scheduleTraining();
    }
  }

  function updateTrainingPolicy() {
    const link = actions.querySelector('[data-agency-link]');
    const control = policy('xunji');
    if (link) link.textContent = control.enabled ? 'Auto today · ' + refreshLabel(control.seconds) + ' · Agency' : 'Auto sync off · Agency';
  }

  async function loadRefreshPolicy() {
    const ticket = ++policyRevision;
    try {
      const current = await readAgencyState(lifetime.signal, true);
      if (lifetime.signal.aborted || ticket !== policyRevision) return;
      const first = !policyReady;
      policyReady = true;
      refreshControls = current.controls;
      updateTrainingPolicy();
      if (panel === 'activity' && state) updateCodexScan(state.reviewed);
      scheduleCodex();
      scheduleTraining();
      if (first && panel === 'activity' && state) void checkCodex();
    } catch { /* The service endpoint also checks the saved policy. */ }
  }

  function codexPanel(data: DispatchState) {
    renderSunbursts(content, data.tasks, chartGroup, (selected) => { chartGroup = selected; }, workAnalysis.summary);
    content.append(element('p', 'dispatch-muted dispatch-scan-note'));
    updateCodexScan(data.reviewed);
    content.append(workAnalysis.details);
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
      setMonth(month) { agendaMonth = month; },
      setArchiveOpen(open) { archiveOpen = open; },
      edit(item) { editing = item; render(); if (item) content.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); },
      submit(form, id) {
        const submitted = editing;
        const values = new FormData(form);
        const fields = Object.fromEntries(['title', 'day', 'start', 'end', 'notes'].map((key) => [key, values.get(key) ?? '']));
        const flags = Object.fromEntries(['important', 'urgent', 'done'].map((key) => [key, values.has(key)]));
        void act({ action: 'save-agenda', id, ...fields, ...flags }, 'Saving plan…', () => 'Plan saved.', () => {
          if (editing === submitted) editing = null;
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
    const agency = element('a', 'dispatch-auto text-link');
    agency.dataset.agencyLink = '';
    agency.href = '/' + sceneHash(agencyScene);
    const sync = makeButton('Sync Xunji', syncTraining, true);
    sync.disabled = !trainingConfigured;
    actions.append(agency, sync);
    updateTrainingPolicy();
  }

  function render() {
    if (lifetime.signal.aborted) return;
    const activity = panel === 'activity';
    activityTop.hidden = !activity;
    if (activity && !closeActivity) {
      const closeAttendance = mountAttendance(attendanceHost, (source) => void syncWorkAnalysis(codexDates, source !== 'query'));
      const closeGit = mountDispatchGit(gitHost);
      closeActivity = () => { closeAttendance(); closeGit(); attendanceHost.replaceChildren(); gitHost.replaceChildren(); };
    }
    if (!activity && closeActivity) {
      closeActivity();
      closeActivity = undefined;
    }
    toolbar.hidden = panel === 'agenda';
    codexHeading.hidden = !activity;
    datesForm.hidden = !activity;
    monthTools.hidden = panel !== 'training';
    for (const button of frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]')) {
      button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
    }
    actions.replaceChildren();
    if (activity) actions.append(makeButton('Sync Codex', syncCodex, true));
    if (panel === 'training') trainingToolbar();
    content.replaceChildren();
    if (activity && state) codexPanel(state);
    else if (panel === 'agenda' && state) agendaPanel(state);
    else if (panel === 'training' && state) {
      showTraining(content, state, trainingMonth, (day) => request<TrainingDayDetail>('', { action: 'training-detail', day }));
    }
    scheduleTraining();
  }

  frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]').forEach((button) => button.addEventListener('click', () => {
    const selected = button.dataset.panel as Panel;
    if (selected === panel) return;
    panel = selected;
    state = null;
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
    if (document.visibilityState === 'visible' && panel === 'activity') void checkCodex();
  }, { signal: lifetime.signal });
  onRefreshSettingsChange(() => void loadRefreshPolicy(), lifetime.signal);
  void loadRefreshPolicy();
  const ageTimer = setInterval(() => { if (panel === 'activity' && document.visibilityState === 'visible') updateRecency(); }, 60_000);
  updateDateInputs();
  render();
  refresh('Connecting to local Dispatch data…', { check: true });
  return () => { closeActivity?.(); lifetime.abort(); clearTimeout(codexTimer); clearTimeout(trainingTimer); clearInterval(ageTimer); };
}
