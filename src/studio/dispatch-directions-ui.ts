import { agentConversationHref, agentConversationLinkLabel, agentLabel, type AgentFilter, type AgentProvider } from '../data/agents';
import { categories, pendingCategoryLabel, type TaskStats } from '../data/dispatch';
import { directionColors, summarizeDirections, unassignedColor, type ConversationQA, type ConversationQAPage, type DirectionHistory, type DirectionReport,
  type DirectionSummary, type PersonalDirection } from '../data/dispatch-directions';
import { codexRecency } from '../data/codex-recency';
import { biweeklyScene, sceneHash } from '../data/interiors';
import { element as node } from '../scripts/render-record';
import { copyLinkButton, setPageQuery } from '../scripts/copy-link';
import { metricAmount } from './dispatch-sunburst';
import { shareDisplay } from './dispatch-work-ui';
import { createPeriodArrow } from './dispatch-period-nav';

const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const dragType = 'application/x-white-night-conversation';

export function activityTotals(task: TaskStats) {
  return [metricAmount('milliseconds', task.milliseconds), metricAmount('exchanges', task.exchanges) + ' Q&A',
    metricAmount('tokens', task.tokens, true) + ' tokens'].join(' · ');
}

export function personalOptions(select: HTMLSelectElement, items: PersonalDirection[], chosen: string | null, known = items) {
  const options = items.map(({ id, name }) => new Option(name, id));
  if (chosen && !items.some(({ id }) => id === chosen)) {
    const saved = known.find(({ id }) => id === chosen);
    if (saved) options.unshift(new Option(saved.name + ' · retained', saved.id));
  }
  select.replaceChildren(new Option(pendingCategoryLabel, ''), ...options);
  select.value = chosen ?? '';
  select.dataset.pending = String(!chosen);
}

function button(text: string, action: () => void) {
  const element = node('button', 'dispatch-button', text);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

export function createDirections(host: HTMLElement, request: <T>(query: string, body?: Record<string, unknown>) => Promise<T>,
  changed: (directions: PersonalDirection[], palette: PersonalDirection[], assignments?: Record<string, string | null>) => void,
  notice: (message: string, error?: boolean) => void,
  getAgent: () => AgentFilter = () => 'all') {
  const progress = node('button', 'direction-progress');
  progress.type = 'button';
  progress.setAttribute('aria-haspopup', 'dialog');
  progress.setAttribute('aria-controls', 'direction-dialog');
  const dialog = node('dialog', 'direction-dialog');
  dialog.id = 'direction-dialog';
  dialog.setAttribute('aria-labelledby', 'direction-title');
  const header = node('header', 'direction-dialog-heading');
  const title = node('h2', 'copy-title', 'Personal directions');
  title.id = 'direction-title';
  title.append(copyLinkButton());
  const close = button('Close', () => dialog.close());
  const period = node('p', 'direction-period');
  header.append(title, close, period);
  const body = node('div', 'direction-dialog-body');
  const management = node('div', 'direction-management');
  const editor = node('section', 'direction-editor');
  editor.append(node('h3', '', 'Edit directions'));
  const add = node('form', 'direction-add');
  const newName = node('input');
  newName.required = true;
  newName.maxLength = 64;
  newName.placeholder = 'Direction name';
  newName.setAttribute('aria-label', 'New direction name');
  const create = node('button', 'dispatch-button dispatch-primary', 'Add direction');
  create.type = 'submit';
  add.append(newName, create);
  const groups = node('div', 'direction-groups');
  const status = node('p', 'direction-status');
  status.setAttribute('role', 'status');
  editor.append(add, groups, status);

  const historyPanel = node('section', 'direction-history');
  const historyHeading = node('div', 'direction-history-heading');
  const calendarLink = node('a', 'text-link', 'Biweekly Calendar ↗');
  calendarLink.href = '/' + sceneHash(biweeklyScene);
  historyHeading.append(node('h3', '', 'Reuse past directions'), calendarLink);
  const historyControls = node('div', 'direction-history-controls');
  const historyPeriod = node('select');
  historyPeriod.setAttribute('aria-label', 'Historical biweekly period');
  const older = createPeriodArrow(-1, 'Earlier historical periods', () => {
    if (history) void loadHistory(history.selected - history.periods.length);
  });
  const newer = createPeriodArrow(1, 'More recent historical periods', () => {
    if (history) void loadHistory(Math.min(history.current - 1, history.selected + history.periods.length));
  });
  historyControls.append(older, historyPeriod, newer);
  const historyRows = node('div', 'direction-history-rows');
  const historyNote = node('p', 'direction-status', 'Choose a completed period.');
  historyNote.setAttribute('role', 'status');
  const reuse = button('Reuse selected', () => void reuseSelected());
  reuse.disabled = true;
  historyPanel.append(historyHeading, historyControls, historyRows, reuse, historyNote);
  management.append(editor, historyPanel);
  const list = node('section', 'direction-conversations');
  list.append(node('h3', '', 'Conversations'));
  const rows = node('div', 'direction-conversation-list');
  list.append(rows);
  body.append(management, list);
  dialog.append(header, body);
  host.append(dialog);

  let data: DirectionReport | undefined;
  let writes = 0;
  let tail: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let loading: Promise<void> | undefined;
  let dragged = '';
  let known: PersonalDirection[] = [];
  let palette: PersonalDirection[] = [];
  let history: DirectionHistory | undefined;
  let historySequence = 0;
  const selectedHistory = new Set<string>();
  const expanded = new Set<string>();
  const qa = new Map<string, { items: ConversationQA[]; next: number | null }>();
  let preview: DirectionSummary | undefined;
  let previewPending: TaskStats[] | undefined;

  function drawProgress() {
    const display = preview ?? (data && summarizeDirections(data.tasks, palette, known, data));
    const pendingList = previewPending ?? (data ? data.tasks.filter((task) => !task.directionId) : []);
    const heading = node('span', 'direction-progress-title', 'Personal directions');
    const count = node('span', 'direction-progress-count', display ? display.assigned + '/' + display.total + ' assigned' : 'Current biweekly period');
    const labels = node('span', 'direction-progress-heading');
    labels.append(heading, count);
    const children: HTMLElement[] = [labels];
    if (display && display.unassigned > 0) {
      const pendingBar = node('span', 'dispatch-pending-lane dispatch-pending-lane-compact');
      const pHead = node('span', 'dispatch-pending-head');
      pHead.append(
        node('span', 'dispatch-pending-badge', pendingCategoryLabel),
        node('strong', '', `${display.unassigned} 个会话未分方向`),
        node('span', 'dispatch-pending-cta', '点击分配 →'),
      );
      pendingBar.append(pHead);
      if (pendingList.length) {
        const names = pendingList.slice(0, 3).map((t) => t.title).join(' · ') + (pendingList.length > 3 ? ` 等 ${pendingList.length} 项` : '');
        pendingBar.append(node('span', 'dispatch-pending-preview', names));
      }
      children.push(pendingBar);
    }
    if (!display?.total) {
      children.push(node('span', 'direction-progress-empty', display ? 'No conversations in this period' : 'Open direction manager'));
    } else if (!display.assigned) {
      children.push(node('span', 'direction-progress-empty', '暂无已分配方向的会话'));
    } else {
      children.push(shareDisplay(display.segments));
    }
    progress.dataset.hasPending = String(Boolean(display && display.unassigned > 0));
    progress.replaceChildren(...children);
  }

  function editableGroup(direction?: PersonalDirection) {
    const target = node('div', 'direction-drop-zone');
    target.dataset.directionTarget = direction?.id ?? '';
    target.style.setProperty('--direction-color', direction?.color ?? unassignedColor);
    target.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes(dragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target.dataset.drop = '';
    });
    target.addEventListener('dragleave', (event) => {
      if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) delete target.dataset.drop;
    });
    target.addEventListener('drop', (event) => {
      event.preventDefault();
      delete target.dataset.drop;
      const id = event.dataTransfer?.getData(dragType) || dragged;
      if (id && data?.tasks.some((task) => task.id === id)) void assign(id, direction?.id ?? null);
    });
    if (direction) {
      const color = node('input');
      color.type = 'color';
      color.value = direction.color;
      color.setAttribute('aria-label', 'Color for ' + direction.name);
      const name = node('input');
      name.value = direction.name;
      name.maxLength = 64;
      name.setAttribute('aria-label', 'Rename ' + direction.name);
      const commit = () => void save({ id: direction.id, name: name.value, color: color.value }).then((saved) => {
        if (!saved) { name.value = direction.name; color.value = direction.color; }
      });
      color.addEventListener('change', commit);
      name.addEventListener('change', commit);
      name.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); name.blur(); } });
      const remove = button('Remove', () => void dropDirection(direction.id));
      remove.setAttribute('aria-label', 'Remove ' + direction.name + ' from this period');
      target.append(color, name, remove);
    } else {
      target.dataset.pendingZone = 'true';
      target.append(node('span', 'dispatch-pending-badge', pendingCategoryLabel));
    }
    target.append(node('span', 'direction-drop-count'));
    return target;
  }

  function drawEditor() {
    groups.replaceChildren(editableGroup(), ...palette.map(editableGroup));
    create.disabled = !data;
    drawAssignments();
    drawHistory();
  }

  function drawAssignments() {
    const counts = new Map<string, number>();
    const assignments = new Map(data?.tasks.map(({ id, directionId }) => [id, directionId]) ?? []);
    for (const id of assignments.values()) counts.set(id ?? '', (counts.get(id ?? '') ?? 0) + 1);
    for (const target of groups.querySelectorAll<HTMLElement>('[data-direction-target]')) {
      const count = counts.get(target.dataset.directionTarget!) ?? 0;
      target.dataset.hasItems = String(count > 0);
      target.querySelector('.direction-drop-count')!.textContent = count + (count === 1 ? ' chat' : ' chats');
    }
    for (const select of rows.querySelectorAll<HTMLSelectElement>('select[data-direction-task]')) {
      personalOptions(select, palette, assignments.get(select.dataset.directionTask!) ?? null, known);
    }
    for (const label of rows.querySelectorAll<HTMLElement>('[data-direction-label]')) {
      const direction = known.find(({ id }) => assignments.get(label.dataset.directionLabel!) === id);
      label.textContent = direction?.name ?? pendingCategoryLabel;
      label.dataset.pending = String(!direction);
      label.style.setProperty('--direction-color', direction?.color ?? unassignedColor);
    }
    drawProgress();
  }

  function setStatus(message: string, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
    if (!dialog.open && message) notice(message, error);
  }

  function mutation<T>(payload: Record<string, unknown>, apply: (result: T) => void) {
    writes++;
    revision++;
    dialog.setAttribute('aria-busy', 'true');
    const write = tail.then(async () => {
      try {
        apply(await request<T>('', payload));
        setStatus('Saved.');
        return true;
      } catch (error) { setStatus(error instanceof Error ? error.message : 'The direction could not be saved.', true); return false; }
      finally { if (!--writes) dialog.removeAttribute('aria-busy'); }
    });
    tail = write;
    return write;
  }

  function replaceDirection(items: PersonalDirection[], item: PersonalDirection) {
    return items.some(({ id }) => id === item.id) ? items.map((previous) => previous.id === item.id ? item : previous) : [...items, item];
  }

  function save(fields: { id?: string; name: string; color: string }) {
    return mutation<PersonalDirection>({ action: 'save-direction', period: data?.period.id, ...fields }, (item) => {
      known = replaceDirection(known, item);
      palette = replaceDirection(palette, item);
      const active = document.activeElement;
      const preserve = active instanceof HTMLElement && groups.contains(active) ? active.getAttribute('aria-label') : null;
      drawEditor();
      if (preserve) [...groups.querySelectorAll<HTMLElement>('[aria-label]')].find((element) => element.getAttribute('aria-label') === preserve)?.focus();
      changed(known, palette);
    });
  }

  function dropDirection(id: string) {
    return mutation({ action: 'delete-direction', period: data?.period.id, id }, () => {
      palette = palette.filter((item) => item.id !== id);
      drawEditor();
      changed(known, palette);
    });
  }

  function assign(task: string, direction: string | null) {
    return mutation({ action: 'assign-direction', task, direction }, () => {
      const found = data?.tasks.find(({ id }) => id === task);
      if (found) found.directionId = direction;
      drawList();
      changed(known, palette, { [task]: direction });
    });
  }

  function drawHistory() {
    if (!history) return;
    const currentPalette = data?.period.id === history.current ? new Set(palette.map(({ id }) => id)) : null;
    historyRows.replaceChildren(...history.directions.map((item) => {
      const row = node('label', 'direction-history-row');
      row.style.setProperty('--direction-color', item.color);
      const check = node('input');
      check.type = 'checkbox';
      const available = currentPalette ? currentPalette.has(item.id) : item.available;
      check.disabled = available || !data;
      check.checked = !check.disabled && selectedHistory.has(item.id);
      check.addEventListener('change', () => {
        if (check.checked) selectedHistory.add(item.id);
        else selectedHistory.delete(item.id);
        reuse.disabled = !selectedHistory.size;
      });
      if (available) selectedHistory.delete(item.id);
      row.append(check, node('span', '', item.name));
      if (available) row.append(node('small', '', 'In use'));
      else if (!item.recorded) row.append(node('small', '', 'From saved chats'));
      return row;
    }));
    if (!history.directions.length) historyRows.append(node('p', 'dispatch-muted', 'No directions were recorded for this period.'));
    reuse.disabled = !data || !selectedHistory.size;
  }

  async function loadHistory(selected?: number) {
    const ticket = ++historySequence;
    historyPeriod.disabled = older.disabled = newer.disabled = reuse.disabled = true;
    historyNote.textContent = 'Reading saved periods…';
    historyNote.dataset.error = 'false';
    try {
      const result = await request<DirectionHistory>('?view=direction-history' + (selected === undefined ? '' : '&period=' + selected));
      if (ticket !== historySequence) return;
      if (history?.selected !== result.selected) selectedHistory.clear();
      history = result;
      historyPeriod.replaceChildren(...result.periods.map(({ id, from, to }) => new Option(from + ' – ' + to, String(id))));
      historyPeriod.value = String(result.selected);
      historyNote.textContent = '';
      drawHistory();
    } catch (error) {
      if (ticket !== historySequence) return;
      historyNote.textContent = error instanceof Error ? error.message : 'History could not be loaded.';
      historyNote.dataset.error = 'true';
    } finally {
      if (ticket === historySequence) {
        historyPeriod.disabled = !history;
        older.disabled = !history;
        newer.disabled = !history || history.periods[0].id >= history.current - 1;
        reuse.disabled = !data || !selectedHistory.size;
      }
    }
  }

  async function reuseSelected() {
    if (!history || !data || !selectedHistory.size || writes) return;
    reuse.disabled = true;
    const updated = await mutation<PersonalDirection[]>({
      action: 'reuse-directions', source: history.selected, ids: [...selectedHistory], period: data.period.id,
    }, (items) => {
      palette = items;
      for (const item of items) known = replaceDirection(known, item);
      selectedHistory.clear();
      drawEditor();
      changed(known, palette);
    });
    if (!updated) reuse.disabled = !selectedHistory.size;
  }

  function conversation(task: TaskStats) {
    const detail = node('details', 'direction-conversation');
    const summary = node('summary', 'direction-conversation-summary');
    summary.draggable = true;
    summary.title = 'Expand Q&A or drag to a personal direction';
    summary.addEventListener('dragstart', (event) => {
      dragged = task.id;
      event.dataTransfer?.setData(dragType, task.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    summary.addEventListener('dragend', () => {
      dragged = '';
      groups.querySelectorAll('[data-drop]').forEach((item) => item.removeAttribute('data-drop'));
    });
    const provider: AgentProvider = task.provider ?? 'codex';
    const title = node('strong', '');
    const badge = node('span', 'dispatch-agent-badge', agentLabel(provider));
    badge.dataset.agent = provider;
    title.append(badge, ' ', task.title);
    const last = node('span', 'dispatch-activity-age', '—');
    if (task.lastActive) {
      const recency = codexRecency(task.lastActive, Date.now());
      last.textContent = recency.label;
      last.style.backgroundColor = recency.color;
      last.title = beijingTime.format(task.lastActive);
    }
    const assigned = node('span', 'direction-assigned');
    assigned.dataset.directionLabel = task.id;
    const categoryLabel = node('span', task.category ? '' : 'dispatch-pending-text', task.category ? categories[task.category].title : pendingCategoryLabel);
    summary.append(title, node('span', '', activityTotals(task)), last, categoryLabel, assigned);
    const content = node('div', 'direction-qa-content');
    const tools = node('div', 'direction-qa-tools');
    const link = node('a', 'text-link', agentConversationLinkLabel(provider));
    link.href = agentConversationHref(task.id, provider);
    const direction = node('select');
    direction.dataset.directionTask = task.id;
    direction.setAttribute('aria-label', 'Personal direction for ' + task.title);
    direction.addEventListener('change', () => void assign(task.id, direction.value || null).then((saved) => { if (!saved) drawAssignments(); }));
    tools.append(link, direction);
    const history = node('div', 'direction-qa-history');
    content.append(tools, history);
    detail.append(summary, content);
    let fetching = false;

    function renderQA() {
      const current = qa.get(task.id);
      history.replaceChildren();
      if (!current) return;
      if (!current.items.length) history.append(node('p', 'dispatch-muted', 'No completed Q&A in this period.'));
      for (const item of current.items) {
        const block = node('article', 'direction-qa-turn');
        const date = node('time', '', beijingTime.format(item.at));
        date.dateTime = new Date(item.at).toISOString();
        block.append(date, node('h5', '', 'Question'), node('p', '', item.question ?? 'Question text unavailable.'),
          node('h5', '', 'Answer'), node('p', '', item.answer ?? 'Answer text unavailable.'));
        history.append(block);
      }
      if (current.next !== null) history.append(button('Show 5 more', () => void loadQA(current.next!)));
    }

    async function loadQA(offset: number) {
      if (fetching) return;
      fetching = true;
      const pending = node('p', 'dispatch-muted', 'Reading saved Q&A…');
      history.append(pending);
      try {
        const page = await request<ConversationQAPage>('?' + new URLSearchParams({ view: 'task-qa', task: task.id, offset: String(offset) }));
        qa.set(task.id, { items: [...(offset ? qa.get(task.id)?.items ?? [] : []), ...page.items], next: page.next });
        renderQA();
      } catch {
        pending.textContent = 'Q&A is unavailable.';
        history.append(button('Retry', () => { pending.remove(); void loadQA(offset); }));
      } finally { fetching = false; }
    }

    detail.open = expanded.has(task.id);
    const onToggle = () => {
      if (!detail.isConnected) return;
      if (detail.open) {
        expanded.add(task.id);
        if (qa.has(task.id)) renderQA();
        else void loadQA(0);
      } else expanded.delete(task.id);
    };
    detail.addEventListener('toggle', onToggle);
    if (detail.open && qa.has(task.id)) renderQA();
    return detail;
  }

  function drawList() {
    rows.replaceChildren();
    if (!data) return;
    const labels = () => {
      const head = node('div', 'direction-conversation-summary direction-column-head');
      for (const name of ['Conversation', 'Activity totals', 'Last active', 'Category 1', 'Personal direction']) head.append(node('span', '', name));
      return head;
    };
    const tasks = [...data.tasks].sort((a, b) => (b.lastActive ?? 0) - (a.lastActive ?? 0));
    if (!tasks.length) {
      rows.append(node('p', 'dispatch-muted', 'No conversations found for this period.'));
      drawAssignments();
      return;
    }
    const pendingTasks = tasks.filter((task) => !task.directionId);
    const assignedTasks = tasks.filter((task) => Boolean(task.directionId));
    if (pendingTasks.length) {
      const pendingSection = node('section', 'direction-pending-section');
      const pHead = node('div', 'dispatch-pending-head');
      pHead.append(
        node('span', 'dispatch-pending-badge', pendingCategoryLabel),
        node('strong', '', `${pendingTasks.length} 个会话尚未分配具体方向（可拖拽至上方方向标签或展开下拉分配）`),
      );
      pendingSection.append(pHead, labels(), ...pendingTasks.map(conversation));
      rows.append(pendingSection);
    }
    if (assignedTasks.length) {
      rows.append(labels(), ...assignedTasks.map(conversation));
    }
    drawAssignments();
  }

  function load() {
    if (loading || writes) return loading;
    const ticket = revision;
    const agent = getAgent();
    const query = '?view=directions' + (agent === 'all' ? '' : '&agent=' + encodeURIComponent(agent));
    loading = request<DirectionReport>(query).then((result) => {
      if (ticket !== revision) return;
      const rangeChanged = !data || data.dates.from !== result.dates.from || data.dates.to !== result.dates.to;
      const periodChanged = data?.period.id !== result.period.id;
      if (rangeChanged) { qa.clear(); expanded.clear(); }
      const redraw = rangeChanged || JSON.stringify(data?.tasks) !== JSON.stringify(result.tasks);
      const edit = periodChanged || JSON.stringify(known) !== JSON.stringify(result.directions)
        || JSON.stringify(palette) !== JSON.stringify(result.palette);
      data = result;
      known = result.directions;
      palette = result.palette;
      const note = { weighted: 'Work-weighted activity', activity: 'Activity totals · attendance unavailable', count: 'Conversation count' }[result.basis];
      period.textContent = `${result.dates.from} – ${result.dates.to} · ${note}`;
      if (edit) { drawEditor(); changed(known, palette); }
      if ((periodChanged || rangeChanged) && dialog.open && history) {
        void loadHistory(history.selected < result.period.id ? history.selected : undefined);
      }
      if (redraw) drawList();
      else drawAssignments();
    }).catch(() => { if (!data) setStatus('Direction data could not be loaded.', true); }).finally(() => { loading = undefined; });
    return loading;
  }

  function open() {
    if (!dialog.isConnected || dialog.open) return;
    setPageQuery({ directions: '1' });
    dialog.showModal();
    void load();
    void loadHistory(history && data && history.selected < data.period.id ? history.selected : undefined);
  }

  historyPeriod.addEventListener('change', () => void loadHistory(Number(historyPeriod.value)));
  progress.addEventListener('click', open);
  dialog.addEventListener('close', () => setPageQuery({ directions: null }));
  add.addEventListener('submit', (event) => {
    event.preventDefault();
    const color = directionColors.find((value) => !palette.some((item) => item.color === value)) ?? directionColors[palette.length % directionColors.length];
    void save({ name: newName.value, color }).then((saved) => { if (saved) newName.value = ''; });
  });
  drawEditor();
  return { progress, load, open, assign, showPeriod(value?: DirectionSummary, pendingTasks?: TaskStats[]) { preview = value; previewPending = pendingTasks; drawProgress(); },
    get saving() { return writes > 0; }, close() { if (dialog.open) dialog.close(); } };
}
