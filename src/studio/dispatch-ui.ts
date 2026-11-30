import '../styles/dispatch.css';
import { agentConversationHref, agentLabel, parseAgentFilter, type AgentFilter, type AgentProvider } from '../data/agents';
import { calendarGrid, categories, dateCount, monthDates, pendingCategoryLabel, portalDay, stepCalendarMonth, validDay,
  type AgendaItem, type Dates, type DispatchState, type TaskCategory, type TaskStats, type TrainingDayDetail } from '../data/dispatch';
import type { WorkReport } from '../data/dispatch-work';
import { activeBiweeklyPeriod, biweeklyChangeKey, biweeklyPeriodLimit, parseBiweeklyPeriodId, type BiweeklyPeriod } from '../data/biweekly';
import { directionWeights, summarizeDirections, type PersonalDirection } from '../data/dispatch-directions';
import { codexRecency, recencyScale } from '../data/codex-recency';
import { agencyScene, sceneHash } from '../data/interiors';
import { dispatchActivityTargets } from '../data/module-catalog';
import { refreshLabel, refreshServices, type RefreshControl, type RefreshService } from '../data/refresh';
import { element } from '../scripts/render-record';
import { setPageQuery } from '../scripts/copy-link';
import { showAgenda } from './dispatch-agenda-ui';
import { mountAttendance } from './dispatch-attendance-ui';
import { mountDispatchGit } from './dispatch-git-ui';
import { renderSunbursts, type SunburstFilter } from './dispatch-sunburst';
import { activityTotals, createDirections, personalOptions } from './dispatch-directions-ui';
import { showTraining } from './dispatch-training-ui';
import { createWorkAnalysis } from './dispatch-work-ui';
import { onRefreshSettingsChange, readAgencyState } from './refresh-client';
import { relayButton } from './relay-control';
import { createPeriodArrow, periodArrow, periodArrowKeys } from './dispatch-period-nav';

const endpoint = '/studio/dispatch.json';
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
type Panel = 'activity' | 'agenda' | 'training';
type CodexRange = { kind: 'current' } | { kind: 'period'; id: number } | { kind: 'dates'; dates: Dates };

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
      <div class="dispatch-heading-bar" data-codex-heading>
        <h3 class="dispatch-codex-heading" data-agent-heading-title>Agent activity</h3>
        <div class="dispatch-agent-filter" role="group" aria-label="Filter agent activity">
          <button type="button" data-dispatch-agent="all" class="dispatch-button" aria-pressed="true">All agents</button>
          <button type="button" data-dispatch-agent="codex" class="dispatch-button" aria-pressed="false">Codex</button>
          <button type="button" data-dispatch-agent="antigravity" class="dispatch-button" aria-pressed="false">Antigravity</button>
        </div>
      </div>
      <form class="dispatch-range" aria-label="Agent date range">
        <div class="dispatch-period-nav" role="group" aria-label="Biweekly period navigation">
          <button type="button" data-period-previous class="dispatch-button" aria-label="Previous biweekly period" disabled></button>
          <button type="button" data-range-preset class="dispatch-button">Current biweekly period</button>
          <button type="button" data-period-next class="dispatch-button" aria-label="Next biweekly period" disabled></button>
        </div>
        <label>From <input name="from" type="date" required /></label>
        <label>To <input name="to" type="date" required /></label>
        <button type="submit" class="dispatch-button">Apply dates</button>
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
  const codexHeadingTitle = frame.querySelector<HTMLElement>('[data-agent-heading-title]')!;
  const monthTools = frame.querySelector<HTMLElement>('[data-training-month]')!;
  const actions = frame.querySelector<HTMLElement>('.dispatch-actions')!;
  const status = frame.querySelector<HTMLElement>('.dispatch-status')!;
  const fromInput = datesForm.elements.namedItem('from') as HTMLInputElement;
  const toInput = datesForm.elements.namedItem('to') as HTMLInputElement;
  const previousPeriod = datesForm.querySelector<HTMLButtonElement>('[data-period-previous]')!;
  const nextPeriod = datesForm.querySelector<HTMLButtonElement>('[data-period-next]')!;
  const currentPeriod = datesForm.querySelector<HTMLButtonElement>('[data-range-preset]')!;
  const lifetime = new AbortController();
  const now = portalDay();
  const currentMonth = now.slice(0, 7);
  const view = new URLSearchParams(location.search);
  const focus = view.get('focus');
  let pendingFocus = focus && Object.hasOwn(dispatchActivityTargets, focus)
    ? dispatchActivityTargets[focus as keyof typeof dispatchActivityTargets] : null;
  const requestedFrom = view.get('from') ?? '', requestedTo = view.get('to') ?? '';
  const requestedPeriod = parseBiweeklyPeriodId(view.get('period'));
  const hasCustomDates = validDay(requestedFrom) && validDay(requestedTo) && requestedFrom <= requestedTo
    && dateCount({ from: requestedFrom, to: requestedTo }) <= 366;
  let codexRange: CodexRange = requestedPeriod !== undefined ? { kind: 'period', id: requestedPeriod }
    : hasCustomDates ? { kind: 'dates', dates: { from: requestedFrom, to: requestedTo } } : { kind: 'current' };
  let agentFilter: AgentFilter = parseAgentFilter(view.get('agent'));
  let codexDates: Dates = codexRange.kind === 'dates' ? codexRange.dates : activeBiweeklyPeriod(new Map(), now);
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
  let tickAgenda: (() => void) | undefined;
  let sequence = 0, pending = false, loading = false;
  let tasksOpen = false;
  let chartGroup: SunburstFilter = null;
  let refreshControls: RefreshControl[] = [];
  let policyRevision = 0;
  let trainingConfigured = false;
  let workSequence = 0;
  let directionRevision = 0;
  const personal = createDirections(frame, request, updateDirectionFields, say, () => agentFilter);
  const workAnalysis = createWorkAnalysis(personal.progress);
  let workForRelay: { period: BiweeklyPeriod; report: WorkReport } | undefined;
  let gitView: ReturnType<typeof mountDispatchGit> | undefined;
  const sameRange = (a?: Dates, b?: Dates) => !!a && !!b && a.from === b.from && a.to === b.to;
  const periodTasks = (board: DispatchState) => board.periodActivity?.tasks ?? board.tasks;
  const periodPalette = (board: DispatchState) => board.periodActivity?.palette ?? board.palette;
  function directionProgress(board: DispatchState, work?: WorkReport) {
    const tasks = periodTasks(board);
    return summarizeDirections(tasks, periodPalette(board), board.directions, directionWeights(tasks, work?.conversationShares));
  }
  const sendCodex = relayButton(async () => {
    const source = workForRelay, board = state;
    if (!source || !board || !sameRange(source.period, board.selectedPeriod)) throw new Error('Wait for the biweekly overview and timeline to finish loading.');
    const tasks = periodTasks(board), directions = directionProgress(board, source.report);
    const { codexRelayCapture } = await import('./relay-captures');
    return codexRelayCapture(source.period, tasks, source.report, directions);
  }, 'dispatch-button', 'Add activity to tray');

  function updateRelay() {
    const work = sameRange(state?.selectedPeriod, workForRelay?.period) ? workForRelay?.report : undefined;
    const allPeriodTasks = state ? periodTasks(state) : [];
    const pendingCategoryTasks = allPeriodTasks.filter((task) => task.category === null);
    const pendingDirectionTasks = allPeriodTasks.filter((task) => !task.directionId);
    workAnalysis.setPending(panel === 'activity' && state ? pendingCategoryTasks : [], (id, category) => {
      void act({ action: 'category', id, category }, 'Saving category…', () => 'Task category saved.');
    });
    personal.showPeriod(panel === 'activity' && state ? directionProgress(state, work) : undefined, pendingDirectionTasks);
    sendCodex.disabled = panel !== 'activity' || !work;
    sendCodex.title = sendCodex.disabled ? 'Wait for the biweekly timeline to load' : 'Capture the biweekly overview, directions and timeline';
  }

  const policy = (id: RefreshService) => refreshControls.find((control) => control.id === id) ?? refreshServices[id];

  function updateDateInputs() {
    fromInput.value = codexDates.from;
    toInput.value = codexDates.to;
  }

  function updateAddress() {
    const dates = panel === 'activity' && codexRange.kind === 'dates' ? codexRange.dates : null;
    setPageQuery({ view: panel, month: panel === 'training' ? trainingMonth : panel === 'agenda' ? agendaMonth : null,
      from: dates?.from ?? null, to: dates?.to ?? null,
      period: panel === 'activity' && codexRange.kind === 'period' ? String(codexRange.id) : null,
      agent: panel === 'activity' && agentFilter !== 'all' ? agentFilter : null });
  }

  function rangeParameters(): Record<string, string> {
    const base: Record<string, string> = codexRange.kind === 'period' ? { period: String(codexRange.id) }
      : codexRange.kind === 'dates' ? { ...codexRange.dates } : {};
    if (agentFilter !== 'all') base.agent = agentFilter;
    return base;
  }

  function updateAgentNavigation() {
    codexHeadingTitle.textContent = agentFilter === 'all' ? 'Agent activity' : agentLabel(agentFilter) + ' activity';
    for (const button of codexHeading.querySelectorAll<HTMLButtonElement>('[data-dispatch-agent]')) {
      button.setAttribute('aria-pressed', String(button.dataset.dispatchAgent === agentFilter));
    }
  }

  function browsingPeriod() {
    if (codexRange.kind === 'period') return codexRange.id;
    if (codexRange.kind === 'current') return state?.currentPeriod?.id;
    if (state?.dates.from === codexRange.dates.from && state.dates.to === codexRange.dates.to) return state.selectedPeriod?.id;
  }

  function updatePeriodNavigation() {
    const id = browsingPeriod();
    previousPeriod.disabled = id === undefined || Math.abs(id - 1) > biweeklyPeriodLimit;
    nextPeriod.disabled = id === undefined || Math.abs(id + 1) > biweeklyPeriodLimit;
    currentPeriod.setAttribute('aria-pressed', String(codexRange.kind === 'current'));
  }

  function selectCodexRange(range: CodexRange, message: string) {
    codexRange = range;
    sendCodex.disabled = true;
    updatePeriodNavigation();
    updateAddress();
    refresh(message);
  }

  function stepPeriod(offset: number) {
    const period = browsingPeriod();
    if (period === undefined || Math.abs(period + offset) > biweeklyPeriodLimit) return;
    selectCodexRange({ kind: 'period', id: period + offset }, 'Loading biweekly period…');
  }

  function updateDirectionFields(directions: PersonalDirection[], palette: PersonalDirection[], assignments?: Record<string, string | null>) {
    directionRevision++;
    if (!state) return;
    state.directions = directions;
    state.palette = palette;
    const byTask = new Map(periodTasks(state).map((task) => [task.id, task]));
    for (const task of [...state.tasks, ...(state.periodActivity?.tasks ?? [])]) {
      if (assignments && Object.hasOwn(assignments, task.id)) task.directionId = assignments[task.id];
    }
    for (const select of content.querySelectorAll<HTMLSelectElement>('select[data-task-direction]')) {
      personalOptions(select, periodPalette(state), byTask.get(select.dataset.taskDirection!)?.directionId ?? null, directions);
    }
    updateRelay();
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

  async function syncWorkAnalysis(period: BiweeklyPeriod, force = false) {
    const ticket = ++workSequence;
    if (!sameRange(workForRelay?.period, period)) workForRelay = undefined;
    updateRelay();
    workAnalysis.pending(period);
    const query = new URLSearchParams({ view: 'work-analysis', from: period.from, to: period.to });
    if (agentFilter !== 'all') query.set('agent', agentFilter);
    if (force) query.set('refresh', '1');
    const current = () => !lifetime.signal.aborted && panel === 'activity' && ticket === workSequence && sameRange(state?.selectedPeriod, period);
    try {
      const result = await request<WorkReport>('?' + query.toString());
      if (current()) {
        workForRelay = { period, report: result };
        workAnalysis.update(result);
        updateRelay();
      }
    } catch (error) {
      if (current()) {
        workForRelay = undefined;
        workAnalysis.fail(error instanceof Error ? error.message : 'Work-weighted activity is unavailable.');
        updateRelay();
      }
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
    const codexPolicy = policy('codex-sessions');
    const antigravityPolicy = policy('antigravity-sessions');
    const enabled = agentFilter === 'codex' ? codexPolicy.enabled
      : agentFilter === 'antigravity' ? antigravityPolicy.enabled
        : codexPolicy.enabled || antigravityPolicy.enabled;
    const seconds = agentFilter === 'codex' ? codexPolicy.seconds
      : agentFilter === 'antigravity' ? antigravityPolicy.seconds
        : Math.min(...[codexPolicy, antigravityPolicy].filter((item) => item.enabled).map((item) => item.seconds), codexPolicy.seconds);
    const mode = enabled ? 'Every ' + refreshLabel(seconds) + ' on the local service' : 'Automatic check off';
    const waitingLabel = agentFilter === 'all' ? 'Waiting for saved agent sessions' : 'Waiting for saved ' + agentLabel(agentFilter) + ' sessions';
    note.textContent = reviewed
      ? 'Last check ' + beijingTime.format(new Date(reviewed.at)) + ' · ' + reviewed.files + ' local files'
        + (reviewed.limited ? ' · Partial scan' : '') + ' · ' + mode
      : waitingLabel + ' · ' + mode;
  }

  async function load({ background = false } = {}) {
    const ticket = ++sequence;
    loading = true;
    const directionsAtStart = directionRevision;
    const params = panel === 'training' ? calendarGrid(trainingMonth) : panel === 'activity' ? rangeParameters() : {};
    const query = new URLSearchParams({ view: panel, ...params });
    try {
      const current = await request<DispatchState>('?' + query.toString());
      if (lifetime.signal.aborted || ticket !== sequence
        || (background && (personal.saving || directionsAtStart !== directionRevision))) return false;
      trainingConfigured = current.training.configured;
      if (panel === 'activity' && (!state || !background || codexDates.from !== current.dates.from || codexDates.to !== current.dates.to)) {
        codexDates = current.dates;
        updateDateInputs();
      }
      const changed = !state || (panel === 'activity' ? JSON.stringify(state.tasks) !== JSON.stringify(current.tasks)
        || JSON.stringify(state.directions) !== JSON.stringify(current.directions) || JSON.stringify(state.palette) !== JSON.stringify(current.palette)
        || JSON.stringify(state.periodActivity) !== JSON.stringify(current.periodActivity)
        || state.currentPeriod?.id !== current.currentPeriod?.id || state.currentPeriod?.from !== current.currentPeriod?.from
        || state.currentPeriod?.to !== current.currentPeriod?.to || state.selectedPeriod?.id !== current.selectedPeriod?.id
        || !sameRange(state.selectedPeriod, current.selectedPeriod)
        || state.dates.from !== current.dates.from || state.dates.to !== current.dates.to
        : JSON.stringify(state.training) !== JSON.stringify(current.training));
      const updateAnalysis = panel === 'activity' && (!background || changed || state?.reviewed?.at !== current.reviewed?.at);
      if (background && state && (content.querySelector('select:focus') || !changed)) {
        state.reviewed = current.reviewed;
        if (!changed && updateAnalysis) void syncWorkAnalysis(state.selectedPeriod);
        updateCodexScan(state.reviewed);
        updateRecency();
        return true;
      }
      state = current;
      if (updateAnalysis) {
        void syncWorkAnalysis(current.selectedPeriod);
        void personal.load();
      }
      render();
      return true;
    } finally { if (ticket === sequence) loading = false; }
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

  function refresh(message: string) {
    say(message);
    const ticket = sequence + 1;
    void load().then((loaded) => {
      if (!loaded) return;
      say('Dates use Asia/Shanghai.');
    }).catch((error: unknown) => {
      if (ticket === sequence) say(error instanceof Error ? error.message : 'Dispatch could not be loaded.', true);
    });
  }

  async function readSavedBoard() {
    if (panel === 'agenda' || pending || personal.saving || loading || document.visibilityState !== 'visible' || lifetime.signal.aborted) return;
    try { await load({ background: true }); }
    catch { /* Keep the last displayed result until the next read. */ }
  }

  function syncCodex() {
    const label = agentFilter === 'all' ? 'agent' : agentLabel(agentFilter);
    void act<{ files: number; turns: number; partial: boolean }>({ action: 'sync-codex', ...rangeParameters() },
      'Checking saved ' + label + ' sessions…',
      (result) => result.files + ' files checked · ' + result.turns + ' turns read'
        + (result.partial ? ' · Partial scan' : ''));
  }

  function syncTraining() {
    void act<{ fetched: number; cached: number; failed: number; activityRecorded?: boolean | null }>(
      { action: 'sync-training', ...monthDates(trainingMonth) }, 'Reading Xunji training dates…',
      (result) => result.fetched + ' days read · ' + result.cached + ' cached'
        + (result.failed ? ' · ' + result.failed + ' unavailable. Previous results kept.' : '')
        + (result.activityRecorded === false ? ' · Activity receipt unavailable.' : ''));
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
      refreshControls = current.controls;
      updateTrainingPolicy();
      if (panel === 'activity' && state) updateCodexScan(state.reviewed);
    } catch { /* The service endpoint also checks the saved policy. */ }
  }

  function codexPanel(data: DispatchState) {
    renderSunbursts(content, data.tasks, chartGroup, (selected) => { chartGroup = selected; }, workAnalysis.summary);
    content.append(element('p', 'dispatch-muted dispatch-scan-note'));
    updateCodexScan(data.reviewed);
    content.append(workAnalysis.details);
    const details = element('details', 'dispatch-details');
    details.dataset.dispatchTaskList = '';
    details.open = tasksOpen;
    details.addEventListener('toggle', () => { if (details.isConnected) tasksOpen = details.open; });
    const title = element('summary', '', 'Tasks and categories');
    title.append(element('span', 'dispatch-detail-period', data.selectedPeriod.from + ' – ' + data.selectedPeriod.to));
    const tasks = periodTasks(data);
    const pendingTasks = tasks.filter((task) => task.category === null || !task.directionId);
    const assignedTasks = tasks.filter((task) => task.category !== null && Boolean(task.directionId));
    if (pendingTasks.length) {
      title.append(element('span', 'dispatch-pending-badge dispatch-summary-pending', `${pendingCategoryLabel} · ${pendingTasks.length}`));
    }
    details.append(title);
    if (!tasks.length) {
      details.append(element('p', 'dispatch-muted', 'No saved tasks match these dates.'));
    } else {
      const scale = element('div', 'dispatch-recency-scale');
      scale.setAttribute('role', 'group');
      scale.setAttribute('aria-label', 'Time since last recorded activity');
      scale.style.background = 'linear-gradient(90deg, ' + recencyScale.map(({ color }) => color).join(', ') + ')';
      for (const { label } of recencyScale) scale.append(element('span', '', label));

      const buildTaskTable = (list: TaskStats[]) => {
        const wrap = element('div', 'dispatch-task-overflow');
        const table = element('table', 'dispatch-task-table');
        const header = table.createTHead().insertRow();
        for (const label of ['Conversation', 'Activity totals', 'Last active', 'Category 1', 'Personal direction']) {
          const heading = element('th', '', label);
          heading.scope = 'col';
          header.append(heading);
        }
        const rows = table.createTBody();
        for (const task of list) {
          const provider: AgentProvider = task.provider ?? 'codex';
          const row = rows.insertRow();
          if (task.category === null || !task.directionId) row.dataset.pending = 'true';
          const badge = element('span', 'dispatch-agent-badge', agentLabel(provider));
          badge.dataset.agent = provider;
          const link = element('a', '', task.title);
          link.href = agentConversationHref(task.id, provider);
          link.title = agentLabel(provider) + ' · ' + task.id;
          row.insertCell().append(badge, ' ', link);
          row.insertCell().append(element('small', '', activityTotals(task)));
          const cell = row.insertCell();
          if (task.lastActive && Number.isFinite(task.lastActive)) {
            const age = element('time', 'dispatch-activity-age');
            age.dataset.activeAt = String(task.lastActive);
            age.dateTime = new Date(task.lastActive).toISOString();
            age.title = beijingTime.format(new Date(task.lastActive)) + ' · Asia/Shanghai';
            cell.append(age);
          } else cell.textContent = '—';
          const select = element('select', '');
          select.setAttribute('aria-label', 'Category 1 for ' + task.title);
          select.dataset.pending = String(task.category === null);
          select.append(new Option(pendingCategoryLabel, ''));
          for (const id of Object.keys(categories) as TaskCategory[]) {
            const option = element('option', '', categories[id].title);
            option.value = id;
            option.selected = id === task.category;
            select.append(option);
          }
          select.value = task.category ?? '';
          select.addEventListener('change', () => {
            void act({ action: 'category', id: task.id, category: select.value || null }, 'Saving category…', () => 'Task category saved.');
          });
          row.insertCell().append(select);
          const direction = element('select');
          direction.dataset.taskDirection = task.id;
          direction.setAttribute('aria-label', 'Personal direction for ' + task.title);
          personalOptions(direction, periodPalette(data), task.directionId, data.directions);
          direction.addEventListener('change', () => void personal.assign(task.id, direction.value || null).then((saved) => {
            if (!saved) direction.value = task.directionId ?? '';
            else render();
          }));
          row.insertCell().append(direction);
        }
        wrap.append(table);
        return wrap;
      };

      details.append(scale);
      if (pendingTasks.length) {
        const pendingPanel = element('section', 'dispatch-pending-panel');
        const pHead = element('div', 'dispatch-pending-head');
        const uncatCount = pendingTasks.filter((t) => t.category === null).length;
        const undirCount = pendingTasks.filter((t) => !t.directionId).length;
        const parts: string[] = [];
        if (uncatCount) parts.push(`${uncatCount} 个未分大类`);
        if (undirCount) parts.push(`${undirCount} 个未分具体方向`);
        pHead.append(
          element('span', 'dispatch-pending-badge', pendingCategoryLabel),
          element('strong', '', `${pendingTasks.length} 个会话待分配（${parts.join(' · ')}）`),
        );
        pendingPanel.append(pHead, buildTaskTable(pendingTasks));
        details.append(pendingPanel);
      }
      if (assignedTasks.length) {
        details.append(buildTaskTable(assignedTasks));
      }
    }
    content.append(details, element('p', 'dispatch-muted dispatch-metric-note',
      'Tasks are included when they have activity during the displayed biweekly period. Last active shows the latest saved event.'));
    updateRecency();
  }

  function agendaPanel(data: DispatchState) {
    tickAgenda = showAgenda(content, data.agenda, data.archivedAgenda, {
      today: data.today, month: agendaMonth, editing, archiveOpen,
      setMonth(month) { agendaMonth = month; updateAddress(); },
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
    updateAddress();
    refresh('Loading training month…');
  }

  function trainingToolbar() {
    const current = portalDay().slice(0, 7);
    const prev = createPeriodArrow(-1, 'Previous training month', () => browseTraining(stepCalendarMonth(trainingMonth, -1)));
    const next = createPeriodArrow(1, 'Next training month', () => browseTraining(stepCalendarMonth(trainingMonth, 1)));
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
      const closeAttendance = mountAttendance(attendanceHost, (source) => {
        if (state) void syncWorkAnalysis(state.selectedPeriod, source !== 'query');
      });
      gitView = mountDispatchGit(gitHost);
      closeActivity = () => { closeAttendance(); gitView?.dispose(); gitView = undefined; attendanceHost.replaceChildren(); gitHost.replaceChildren(); };
    }
    if (!activity && closeActivity) {
      personal.close();
      closeActivity();
      closeActivity = undefined;
    }
    toolbar.hidden = panel === 'agenda';
    codexHeading.hidden = !activity;
    datesForm.hidden = !activity;
    if (activity) updateAgentNavigation();
    if (activity) updatePeriodNavigation();
    if (activity) gitView?.setPeriod(state?.selectedPeriod);
    monthTools.hidden = panel !== 'training';
    for (const button of frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]')) {
      button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
    }
    actions.replaceChildren();
    updateRelay();
    if (activity) actions.append(makeButton(agentFilter === 'all' ? 'Sync agents' : 'Sync ' + agentLabel(agentFilter), syncCodex, true), sendCodex);
    if (panel === 'training') trainingToolbar();
    tickAgenda = undefined;
    content.replaceChildren();
    if (activity && state) codexPanel(state);
    else if (panel === 'agenda' && state) agendaPanel(state);
    else if (panel === 'training' && state) {
      showTraining(content, state, trainingMonth, (day) => request<TrainingDayDetail>('', { action: 'training-detail', day }));
    }
    const destination = activity && pendingFocus ? frame.querySelector<HTMLElement>(pendingFocus) : null;
    if (destination) {
      pendingFocus = null;
      if (destination instanceof HTMLDetailsElement) destination.open = true;
      requestAnimationFrame(() => {
        if (!destination.isConnected) return;
        destination.tabIndex = -1;
        destination.focus({ preventScroll: true });
        destination.scrollIntoView({ block: 'start' });
      });
    }
  }

  frame.querySelectorAll<HTMLElement>('.dispatch-tabs [data-panel]').forEach((button) => button.addEventListener('click', () => {
    const selected = button.dataset.panel as Panel;
    if (selected === panel) return;
    panel = selected;
    pendingFocus = null;
    setPageQuery({ focus: null });
    state = null;
    updateAddress();
    render();
    refresh('Loading ' + button.textContent?.toLowerCase() + '…');
  }));
  datesForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!fromInput.value || !toInput.value || fromInput.value > toInput.value || dateCount({ from: fromInput.value, to: toInput.value }) > 366) {
      say('Choose a date range of up to 366 days.', true);
      return;
    }
    selectCodexRange({ kind: 'dates', dates: { from: fromInput.value, to: toInput.value } }, 'Loading date range…');
  });
  periodArrow(previousPeriod, -1, 'Previous biweekly period', () => stepPeriod(-1));
  periodArrow(nextPeriod, 1, 'Next biweekly period', () => stepPeriod(1));
  periodArrowKeys(previousPeriod.parentElement!, previousPeriod, nextPeriod);
  currentPeriod.addEventListener('click', () => selectCodexRange({ kind: 'current' }, 'Loading current biweekly period…'));
  for (const button of codexHeading.querySelectorAll<HTMLButtonElement>('[data-dispatch-agent]')) {
    button.addEventListener('click', () => {
      const next = parseAgentFilter(button.dataset.dispatchAgent);
      if (next === agentFilter) return;
      agentFilter = next;
      sendCodex.disabled = true;
      updateAgentNavigation();
      updateAddress();
      render();
      refresh('Loading ' + (agentFilter === 'all' ? 'agent' : agentLabel(agentFilter)) + ' activity…');
    });
  }
  const refreshVisiblePanel = () => {
    if (document.visibilityState !== 'visible') return;
    if (panel === 'agenda') tickAgenda?.();
    else void readSavedBoard();
  };
  document.addEventListener('visibilitychange', refreshVisiblePanel, { signal: lifetime.signal });
  window.addEventListener('storage', (event) => {
    if (event.key === biweeklyChangeKey && panel === 'activity') void readSavedBoard();
  }, { signal: lifetime.signal });
  onRefreshSettingsChange(() => void loadRefreshPolicy(), lifetime.signal);
  void loadRefreshPolicy();
  const savedTimer = setInterval(refreshVisiblePanel, 20_000);
  if (codexRange.kind === 'dates') updateDateInputs();
  render();
  if (panel === 'activity' && view.get('directions') === '1') personal.open();
  refresh('Connecting to local Dispatch data…');
  return () => { personal.close(); closeActivity?.(); lifetime.abort(); clearInterval(savedTimer); };
}
