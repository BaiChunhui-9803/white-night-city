import '../styles/experiment-console.css';
import { agentConversationHref, agentLabel } from '../data/agents';
import {
  experimentModes, smacTaskType, type ExperimentArchive, type ExperimentBoard, type ExperimentCodexReference, type ExperimentConversation, type ExperimentIdentity, type ExperimentJob,
  type ExperimentProject, type ExperimentRequest, type ExperimentServer, type ExperimentSnapshot, type ExperimentTimes, type ResourceTone, type TaskParameter,
} from '../data/experiment-console';
import { experimentProjectHref } from '../data/experiment-project-links';
import { experimentRecordProject, experimentRecordRange, experimentRecords, groupExperimentRecords,
  type ExperimentRecord, type ExperimentRecordGroup, type ExperimentRecordTab } from '../data/experiment-groups';
import { experimentGroupEditor, experimentRegistration, projectPicker, serverPreferencePicker } from './experiment-console-editor';
import { experimentServerControls } from './experiment-server-ui';
import { createDistributedBoard } from './experiment-distributed-ui';
import type { GpuHoldRecord } from './experiment-distributed-store';
import { jobTaskType, jobTitle, supportsTaskType } from '../data/experiment-task-types';
import { experimentTimeline } from './experiment-timeline-ui';
import { agencyScene, sceneHash } from '../data/interiors';
import { refreshLabel, refreshServices } from '../data/refresh';
import { element } from '../scripts/render-record';
import { onRefreshSettingsChange } from './refresh-client';

const endpoint = '/studio/experiment-console.json';
const displayDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const displayDay = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' });
const formatNumber = new Intl.NumberFormat('en');
const date = (value: string | number | null) => value !== null && Number.isFinite(new Date(value).getTime()) ? displayDate.format(new Date(value)) : '—';
const percent = (value: number | null) => value === null ? '—' : value.toFixed(1) + '%';
const gib = (value: number | null) => value === null ? '—' : (value / 1024 ** 3).toFixed(1) + ' GiB';
const ratio = (part: number | null, total: number | null) => part === null || !total ? null : part / total * 100;
const statuses: Record<string, string> = {
  UNKNOWN: 'Unconfirmed', QUEUED: 'Queued', RUNNING: 'Running', COMPLETE: 'Complete', FAILED: 'Failed',
  CANCELLED: 'Cancelled', NEEDS_REVIEW: 'Needs review', WAITING_GPU: 'Waiting for GPU', WAITING_RESOURCE: 'Waiting for resources',
  WATCHING_RESOURCES: 'Waiting for resources', IDLE: 'Idle', PAUSED: 'Paused', BLOCKED_HARDWARE: 'Blocked by hardware',
  STARTING: 'Starting', INTERRUPTED: 'Interrupted', MONITORING: 'Monitoring',
};
const statusName = (value: string) => statuses[value] ?? value.toLowerCase().replaceAll('_', ' ');
const attention = (value: string) => /^(FAILED|NEEDS_REVIEW|INTERRUPTED|ERROR|BLOCKED_)/.test(value);
const providerName = (value: string) => value === 'server_ssh' ? 'Shared queue' : value === 'original_project' ? 'Original project' : value.replaceAll('_', ' ');
const number = (value: number) => formatNumber.format(value);
const connectionName = (server: ExperimentServer) => server.snapshot?.connection === 'online' ? 'Live'
  : server.snapshot?.connection === 'offline' ? 'Unavailable' : server.snapshot ? 'Cached' : 'Awaiting sample';

function projectLink(project: ExperimentProject, label: string, panel = false) {
  const link = element('a', 'text-link', label);
  link.href = experimentProjectHref(project, panel);
  return link;
}

function statusBadge(value: string) {
  const badge = element('span', 'experiment-badge', statusName(value));
  badge.dataset.tone = attention(value) ? 'red' : value === 'RUNNING' || value === 'COMPLETE' ? 'green' : value === 'QUEUED' ? 'yellow' : 'unknown';
  return badge;
}

function button(label: string, action: () => void, style = '') {
  const control = element('button', 'experiment-button' + (style ? ' ' + style : ''), label);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

function metric(label: string, text: string, value: number | null, tone: ResourceTone, note = '') {
  const card = element('article', 'experiment-metric');
  card.dataset.tone = tone;
  card.append(element('h4', '', label), element('strong', '', text));
  meter(card, label, value);
  if (note) card.append(element('p', '', note));
  return card;
}

function meter(parent: HTMLElement, label: string, value: number | null) {
  if (value === null) return;
  const progress = element('progress', 'experiment-meter');
  progress.max = 100;
  progress.value = Math.min(100, Math.max(0, value));
  progress.setAttribute('aria-label', label);
  parent.append(progress);
}

function timeList(times: ExperimentTimes, archivedAt?: string | null) {
  const labels: [string, string | null][] = [
    ['Registered', times.registeredAt], ['First run', times.startedAt], ['Training start', times.trainingAt], ['End', times.endedAt],
  ];
  if (archivedAt !== undefined) labels.push(['Archived', archivedAt]);
  const list = element('dl', 'experiment-times');
  for (const [label, value] of labels) {
    const pair = element('div');
    const stamp = element('time', '', date(value));
    if (value && date(value) !== '—') stamp.dateTime = value;
    const dd = element('dd');
    dd.append(stamp);
    pair.append(element('dt', '', label), dd);
    list.append(pair);
  }
  return list;
}

function resourcesView(
  snapshot: ExperimentSnapshot,
  server: ExperimentServer,
  holds: readonly GpuHoldRecord[],
  onHold: (serverId: string, gpuIndex: number) => void,
  onRelease: (serverId: string, gpuIndex: number) => void,
) {
  const { cpu, memory, disk, gpus, availableGpus, lastAvailableGpus, gpuTone, checkedAt } = snapshot.resources;
  const live = snapshot.connection === 'online';
  const sampledTone = (tone: ResourceTone) => live ? tone : 'unknown';
  const idle = availableGpus ?? lastAvailableGpus ?? null;
  const summary = element('div', 'experiment-metrics');
  summary.append(
    metric('CPU execution', percent(cpu.value), cpu.value, sampledTone(cpu.tone),
      [cpu.threads === null ? '' : number(cpu.threads) + ' threads', cpu.iowait === null ? '' : percent(cpu.iowait) + ' I/O wait'].filter(Boolean).join(' · ')),
    metric('Memory available', gib(memory.free), ratio(memory.free, memory.total), sampledTone(memory.tone), memory.total === null ? '' : 'of ' + gib(memory.total)),
    metric(server.monitorOnly ? 'Home disk available' : 'Results disk available', gib(disk.free), ratio(disk.free, disk.total), sampledTone(disk.tone), disk.total === null ? '' : 'of ' + gib(disk.total)),
    server.device === 'gpu'
      ? metric('Idle GPUs', idle === null ? '—' : idle + ' / ' + gpus.length, ratio(idle, gpus.length), sampledTone(gpuTone))
      : metric('CPU dispatch', server.monitorOnly ? 'Monitoring' : !live ? '—' : snapshot.admission?.available ? 'Ready' : 'Waiting',
        null, !live ? 'unknown' : snapshot.admission?.available ? 'green' : 'yellow',
        snapshot.scheduler.workers === null ? '' : 'Worker limit ' + snapshot.scheduler.workers),
  );
  const devices = element('div', 'experiment-gpus');
  for (const gpu of gpus) {
    const card = element('article', 'experiment-device');
    const activeHold = holds.find((h) => h.server_id === server.id && h.gpu_index === gpu.index && (h.status === 'requested' || h.status === 'active'));
    const looksIdle = gpu.tone === 'green' || (gpu.usedMiB !== null && gpu.usedMiB < 500 && (gpu.utilization ?? 0) <= 10);
    const tone = activeHold ? 'yellow' : sampledTone(gpu.tone);
    card.dataset.tone = tone;
    if (live && gpu.owners.length) card.dataset.assigned = '';
    if (activeHold) card.dataset.held = 'true';
    const top = element('div', 'experiment-row-heading');
    const state = activeHold
      ? (activeHold.status === 'active' ? `已预占 · ${activeHold.remaining_min}m` : `预占登记 · ${activeHold.remaining_min}m`)
      : tone === 'unknown' ? (gpu.utilization === null ? 'Unconfirmed' : 'Sampled') : tone === 'green' ? 'Idle' : 'Occupied';
    top.append(element('h4', '', 'GPU ' + gpu.index), element('span', 'experiment-badge', state));
    card.append(top);
    if (gpu.owners.length) card.append(element('p', 'experiment-owner', (live ? '' : 'At last check · ') + gpu.owners.join(' · ')));
    if (activeHold) {
      card.append(element('p', 'experiment-hold-meta',
        (activeHold.remote_pid ? `PID ${activeHold.remote_pid} · ` : '待远端执行占位 · ')
        + `TTL 剩余 ${activeHold.remaining_min} 分钟 · 启动前自动释放`));
    }
    const memoryText = gpu.usedMiB === null ? '—' : number(gpu.usedMiB) + ' / ' + number(gpu.totalMiB ?? 0) + ' MiB';
    card.append(element('p', '', 'Compute ' + percent(gpu.utilization)));
    meter(card, 'Compute utilization on GPU ' + gpu.index, gpu.utilization);
    card.append(element('p', '', 'VRAM ' + memoryText));
    meter(card, 'Memory occupancy on GPU ' + gpu.index, ratio(gpu.usedMiB, gpu.totalMiB));
    const gpuControls = element('div', 'experiment-gpu-controls');
    if (activeHold) {
      gpuControls.append(button('取消占用 (Release)', () => onRelease(server.id, gpu.index), 'experiment-gpu-release'));
    } else if (looksIdle) {
      gpuControls.append(button('预占此卡 (60m Hold)', () => onHold(server.id, gpu.index), 'experiment-gpu-hold'));
    } else {
      gpuControls.append(element('span', 'experiment-gpu-busy-note', '已被占用'));
    }
    card.append(gpuControls);
    devices.append(card);
  }
  const sampled = !live || cpu.tone === 'unknown' || memory.tone === 'unknown' || disk.tone === 'unknown'
    || server.device === 'gpu' && gpuTone === 'unknown';
  const stamped = element('p', 'experiment-note', checkedAt || cpu.checkedAt
    ? (sampled ? 'Last recorded readings · ' : '') + 'CPU sample ' + date(cpu.checkedAt)
      + (server.device === 'gpu' ? ' · GPU sample ' + date(checkedAt) : '') + ' · Asia/Shanghai'
    : 'Awaiting the first resource sample.');
  return [summary, stamped, devices];
}

export function mountExperimentConsole(room: HTMLElement) {
  const lifetime = new AbortController();
  const panel = element('div', 'experiment-console');
  panel.innerHTML = `
    <section class="experiment-section">
      <header class="experiment-panel-heading"><h3>Server resources</h3>
        <div class="experiment-server-tools"><button class="experiment-button" type="button" data-check>Refresh status</button>
          <button class="experiment-button" type="button" data-add-server>Add server</button></div>
      </header>
      <div class="experiment-server-bar">
        <nav class="experiment-server-list" data-servers aria-label="Experiment servers"></nav>
        <div class="experiment-server-tools"><button class="experiment-button" type="button" data-edit-server hidden>Edit server</button>
          <button class="experiment-button" type="button" data-password hidden>View password</button>
          <button class="experiment-button" type="button" data-order>Dispatch priority</button></div>
      </div>
      <p class="experiment-message" role="status"></p>
      <div data-resources></div>
    </section>
    <section class="experiment-section">
      <header class="experiment-panel-heading"><h3>Dispatch</h3><button class="experiment-button" type="button" data-pause disabled>Pause dispatch</button></header>
      <div data-scheduler></div><div data-registration></div>
      <div class="experiment-list-tools">
        <nav aria-label="Experiment records">
          <button class="experiment-button" type="button" data-tab="queue" aria-pressed="true">Tasks</button>
          <button class="experiment-button" type="button" data-tab="archive" aria-pressed="false">Archive</button>
        </nav>
        <button class="experiment-button" type="button" data-new-group>New group</button>
        <label class="sr-only" for="experiment-search">Find an experiment</label>
        <input id="experiment-search" type="search" placeholder="Search groups, tasks or conversations" />
        <select data-record-server aria-label="Filter records by server"><option value="">All servers</option></select>
        <select data-filter aria-label="Experiment status">
          <option value="all">All states</option><option value="planned">Planned</option><option value="QUEUED">Queued</option><option value="RUNNING">Running</option>
          <option value="COMPLETE">Complete</option><option value="attention">Needs review</option><option value="CANCELLED">Cancelled</option>
        </select>
      </div>
      <div class="experiment-records" data-records></div>
      <details class="experiment-events" hidden><summary>Recent scheduler events</summary><ol></ol></details>
    </section>
    <dialog class="experiment-project-dialog" aria-labelledby="experiment-project-label">
      <form>
        <h3 id="experiment-project-label">Link project</h3>
        <p class="experiment-note" data-link-status role="status"></p>
        <div class="experiment-actions">
          <button class="experiment-button" type="button" data-close-link>Close</button>
          <button class="experiment-button experiment-primary" type="submit">Save link</button>
        </div>
      </form>
    </dialog>
    <dialog class="experiment-project-dialog" aria-labelledby="experiment-dispatch-label" data-queue-dialog>
      <form>
        <h3 id="experiment-dispatch-label">Dispatch task</h3>
        <p class="experiment-note" data-queue-title></p>
        <p class="experiment-note" data-queue-status role="status"></p>
        <div class="experiment-actions">
          <button class="experiment-button" type="button" data-close-queue>Close</button>
          <button class="experiment-button experiment-primary" type="submit">Queue on servers</button>
        </div>
      </form>
    </dialog>`;
  room.append(panel);
  const message = panel.querySelector<HTMLElement>('.experiment-message')!;
  const resources = panel.querySelector<HTMLElement>('[data-resources]')!;
  const serverList = panel.querySelector<HTMLElement>('[data-servers]')!;
  const scheduler = panel.querySelector<HTMLElement>('[data-scheduler]')!;
  const check = panel.querySelector<HTMLButtonElement>('[data-check]')!;
  const addServer = panel.querySelector<HTMLButtonElement>('[data-add-server]')!;
  const editServer = panel.querySelector<HTMLButtonElement>('[data-edit-server]')!;
  const passwordButton = panel.querySelector<HTMLButtonElement>('[data-password]')!;
  const orderButton = panel.querySelector<HTMLButtonElement>('[data-order]')!;
  const pause = panel.querySelector<HTMLButtonElement>('[data-pause]')!;
  const records = panel.querySelector<HTMLElement>('[data-records]')!;
  const queueDialog = panel.querySelector<HTMLDialogElement>('[data-queue-dialog]')!;
  const queuePicker = serverPreferencePicker();
  queueDialog.querySelector('[data-queue-status]')!.before(queuePicker.view);
  const search = panel.querySelector<HTMLInputElement>('#experiment-search')!;
  const recordServer = panel.querySelector<HTMLSelectElement>('[data-record-server]')!;
  const filter = panel.querySelector<HTMLSelectElement>('[data-filter]')!;
  const events = panel.querySelector<HTMLDetailsElement>('.experiment-events')!;
  const dialog = panel.querySelector<HTMLDialogElement>('.experiment-project-dialog')!;
  const picker = projectPicker();
  dialog.querySelector('[data-link-status]')!.before(picker.view);
  const registration = experimentRegistration((body) => change(body, 'Task saved'), (text) => say(text, true));
  panel.querySelector('[data-registration]')!.append(registration.view);
  const newGroup = panel.querySelector<HTMLButtonElement>('[data-new-group]')!;
  const groupEditor = experimentGroupEditor(() => request<ExperimentConversation[]>(undefined, '?view=conversations'), async (body) => {
    const saved = await change(body, 'Experiment group saved', false, ({ id }) => { if (id) opened.add(tab + ':group:' + id); });
    if (!saved && !lifetime.signal.aborted) throw new Error(message.textContent || 'Unable to save the group.');
    return saved;
  });
  panel.append(groupEditor.view);
  const serverControls = experimentServerControls(lifetime.signal, async (body) => {
    const saved = await change(body, 'Server saved', false, ({ id }) => { if (id) selected = id; });
    if (!saved) throw new Error(message.textContent || 'Server settings could not be saved.');
    void load('manual');
    return saved;
  }, async (server) => (await request<{ password: string }>({ action: 'reveal-password', server })).password,
  async (preference) => {
    const saved = await change({ action: 'dispatch-order', preference }, 'Dispatch priority saved');
    if (!saved) throw new Error(message.textContent || 'Dispatch priority could not be saved.');
    return saved;
  });
  panel.append(...serverControls.views);
  let activeHolds: GpuHoldRecord[] = [];
  const distributedBoard = createDistributedBoard(lifetime.signal, (nextHolds) => {
    activeHolds = nextHolds;
    const server = currentServer();
    if (server?.snapshot) {
      resources.replaceChildren(...resourcesView(
        server.snapshot,
        server,
        activeHolds,
        (sid, idx) => void distributedBoard.holdGpu(sid, idx),
        (sid, idx) => void distributedBoard.releaseGpu(sid, idx),
      ));
    }
  });
  panel.querySelectorAll('.experiment-section')[0]?.after(distributedBoard.view);
  const agency = element('a', 'text-link', 'Agency ↗');
  agency.href = '/' + sceneHash(agencyScene);

  let board: ExperimentBoard | undefined;
  let selected = '';
  let tab: ExperimentRecordTab = 'queue';
  let busy = false, sequence = 0;
  let currentRecords = '', registrationChoices = '', serverChoices = '';
  let linking: { job: ExperimentIdentity; server: string } | undefined;
  let queuedTask: ExperimentRequest | undefined;
  const opened = new Set<string>();

  function currentServer() { return board?.servers.find((server) => server.id === selected); }
  function canWrite(id = selected) {
    const server = board?.servers.find((entry) => entry.id === id);
    return server?.type === 'legacy' && server.snapshot?.connection === 'online' && !server.snapshot.scheduler.managed;
  }

  function say(value: string, error = false) {
    message.textContent = value;
    message.dataset.error = String(error);
  }

  async function request<T>(body?: object, query = '') {
    const response = await fetch(endpoint + query, { signal: lifetime.signal,
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The local experiment request failed.');
    return result as T;
  }

  function controls() {
    check.disabled = busy || board?.configured === false;
    addServer.disabled = busy || !board;
    editServer.hidden = !currentServer()?.setup;
    editServer.disabled = busy;
    passwordButton.hidden = !currentServer()?.setup?.hasPassword;
    passwordButton.disabled = busy;
    orderButton.disabled = busy || !board?.servers.some((server) => !server.monitorOnly);
    newGroup.disabled = busy || !board;
    registration.disable(busy || !board);
    pause.hidden = currentServer()?.type !== 'legacy';
    pause.disabled = busy || !canWrite();
    for (const action of panel.querySelectorAll<HTMLButtonElement>('[data-write]')) {
      action.disabled = busy || (action.dataset.write === 'queue' && !canWrite(action.dataset.server));
    }
  }

  function details(key: string, style: string, summary: HTMLElement, build: () => HTMLElement) {
    const view = element('details', style);
    view.open = opened.has(key);
    view.append(summary);
    if (view.open) view.append(build());
    view.addEventListener('toggle', () => {
      if (!view.isConnected) return;
      if (view.open) {
        opened.add(key);
        if (view.childElementCount === 1) view.append(build());
        controls();
      }
      else opened.delete(key);
    });
    return view;
  }

  function linkActions(actions: HTMLElement, job: ExperimentIdentity, server: string) {
    if (job.project) {
      actions.append(projectLink(job.project, 'Repository ↗'));
      if (job.project.panel) actions.append(projectLink(job.project, 'Panel ↗', true));
    }
    const edit = button(job.project ? 'Edit link' : 'Link project', () => {
      linking = { job, server };
      picker.update(board?.projects ?? [], job.project ?? null);
      dialog.querySelector('[data-link-status]')!.textContent = '';
      dialog.showModal();
    });
    edit.dataset.write = 'link';
    actions.append(edit);
  }

  function typeLabel(taskType: string) {
    return board?.taskTypes?.find(({ id }) => id === taskType)?.label ?? taskType.replaceAll('-', ' ');
  }

  function parameterList(parameters: Record<string, TaskParameter>, type: string) {
    const list = element('dl', 'experiment-times');
    const fields = board?.taskTypes?.find(({ id }) => id === type)?.fields;
    const labels: Record<string, string> = { map: 'Map', algorithm: 'Algorithm', mode: 'Mode', seeds: 'Seeds', steps: 'Steps per seed' };
    for (const [key, value] of Object.entries(parameters)) {
      if (value === '' || value == null || (type === smacTaskType && (key === 'label' || key === 'allow_mmm2_training'))) continue;
      const name = fields?.find((field) => field.key === key)?.label ?? (Object.hasOwn(labels, key) ? labels[key] : key);
      const text = typeof value === 'boolean' ? value ? 'Yes' : 'No' : Array.isArray(value) ? value.join(', ') : String(value);
      const row = element('div');
      row.append(element('dt', '', name), element('dd', '', text));
      list.append(row);
    }
    list.hidden = !list.childElementCount;
    return list;
  }

  function jobDetails(job: ExperimentJob, server: ExperimentServer) {
    const card = element('div', 'experiment-record-body');
    const mode = job.mode && Object.hasOwn(experimentModes, job.mode) ? experimentModes[job.mode as keyof typeof experimentModes] : '';
    const meta = [typeLabel(jobTaskType(job)), server.label, job.device, mode];
    card.append(element('p', 'experiment-note', meta.filter(Boolean).join(' · ')));
    if (job.notes) card.append(element('p', 'experiment-task-notes', job.notes));
    if (job.phase) card.append(element('p', 'experiment-phase', job.phase));
    if (job.progress.length) {
      const runs = element('ul', 'experiment-runs');
      for (const run of job.progress) {
        const row = element('li');
        row.append(element('span', '', run.seed || 'Training'), element('strong', '',
          number(run.steps) + (run.target ? ' / ' + number(run.target) : '') + ' ' + (run.unit ?? 'steps')));
        meter(row, 'Progress for ' + (run.seed || job.id), ratio(run.steps, run.target));
        if (run.checkpoint !== null) row.append(element('small', '', 'Checkpoint ' + number(run.checkpoint)));
        runs.append(row);
      }
      card.append(runs);
    }
    if (job.qualification.length) card.append(element('p', 'experiment-note', 'Qualification '
      + job.qualification.map(({ wins, episodes }) => wins + '/' + episodes + ' wins').join(' · ')));
    const parameters = job.parameters ?? Object.fromEntries(Object.entries({
      map: job.map, algorithm: job.algorithm, mode: job.mode, seeds: job.seeds?.length ? job.seeds : undefined,
    }).filter(([, value]) => value !== undefined)) as Record<string, TaskParameter>;
    const lines = [parameterList(parameters, jobTaskType(job)), timeList(job.times), element('p', 'experiment-note', job.id)];
    if (job.directory) lines.push(element('p', 'experiment-path', job.directory));
    if (job.error) lines.push(element('p', 'experiment-error', job.error));
    card.append(...lines);
    const actions = element('footer', 'experiment-actions');
    linkActions(actions, job, server.id);
    const archive = button('Archive', () => void change({ action: 'archive', server: server.id, id: job.id, provider: job.provider }, 'Archived ' + job.id));
    archive.dataset.write = 'archive';
    actions.append(archive);
    if (server.type === 'legacy' && job.status === 'QUEUED' && job.provider === 'server_ssh') {
      const cancel = button('Cancel queued job', () => void change({ action: 'cancel', server: server.id, id: job.id }, 'Cancelled ' + job.id, true));
      cancel.dataset.write = 'queue';
      cancel.dataset.server = server.id;
      actions.append(cancel);
    }
    card.append(actions);
    return card;
  }

  function archiveDetails(record: ExperimentArchive, server: ExperimentServer) {
    const card = element('div', 'experiment-record-body');
    card.append(element('p', 'experiment-note',
      [typeLabel(jobTaskType(record)), server.label, providerName(record.provider), record.archived ? 'Archived' : 'Returned to task list'].filter(Boolean).join(' · ')));
    const log = element('ul', 'experiment-history');
    for (const event of record.events) log.append(element('li', '',
      [date(event.at), event.action === 'archive' ? 'Archived' : 'Restored', event.actor, event.note].filter(Boolean).join(' · ')));
    if (record.notes) card.append(element('p', 'experiment-task-notes', record.notes));
    card.append(parameterList(record.parameters ?? { map: record.map ?? '', algorithm: record.algorithm ?? '' }, jobTaskType(record)),
      timeList(record.times, record.archivedAt), element('p', 'experiment-note', record.id), log);
    const actions = element('footer', 'experiment-actions');
    linkActions(actions, record, server.id);
    if (record.archived) {
      const restore = button('Restore to queue display', () => void change({ action: 'restore', server: server.id, id: record.recordId }, 'Restored ' + record.id));
      restore.dataset.write = 'archive';
      actions.append(restore);
    }
    card.append(actions);
    return card;
  }

  const requestNames: Record<ExperimentRequest['state'], string> = {
    planned: 'Planned', waiting: 'Waiting for an eligible server', submitting: 'Dispatching', submitted: 'Registered on server',
    review: 'Confirmation pending', cancelled: 'Cancelled',
  };

  function requestDetails(job: ExperimentRequest) {
    const { spec, state } = job;
    const card = element('div', 'experiment-record-body');
    const byId = new Map(board?.servers.map(({ id, label }) => [id, label]));
    const preference = job.preference.map((id) => byId.get(id) ?? id).join(' → ');
    const assigned = job.target ? byId.get(job.target) ?? job.target : '';
    card.append(element('p', 'experiment-note', [typeLabel(spec.taskType), preference, assigned].filter(Boolean).join(' · ')));
    if (spec.notes) card.append(element('p', 'experiment-task-notes', spec.notes));
    if (job.note) card.append(element('p', 'experiment-note', job.note));
    card.append(parameterList(spec.parameters, spec.taskType));
    const actions = element('footer', 'experiment-actions');
    if (job.project) {
      actions.append(projectLink(job.project, 'Repository ↗'));
      if (job.project.panel) actions.append(projectLink(job.project, 'Panel ↗', true));
    }
    if (state === 'planned') {
      const dispatch = button('Choose dispatch servers', () => {
        queuedTask = job;
        queueDialog.querySelector('[data-queue-title]')!.textContent = spec.title;
        queueDialog.querySelector('[data-queue-status]')!.textContent = '';
        queuePicker.update((board?.servers ?? []).filter((server) => supportsTaskType(server, spec.taskType)), board?.serverOrder ?? []);
        queueDialog.showModal();
      });
      dispatch.dataset.write = 'request';
      actions.append(dispatch);
    }
    if ((state === 'planned' || state === 'waiting') && !job.target) {
      const cancel = button('Cancel task', () => void change({ action: 'cancel-request', id: spec.id }, 'Task cancelled'));
      cancel.dataset.write = 'request';
      actions.append(cancel);
    }
    if (state === 'review') {
      const retry = button('Retry same server', () => void change({ action: 'retry-request', id: spec.id }, 'Retry queued'));
      retry.dataset.write = 'request';
      actions.append(retry);
    }
    card.append(actions);
    return card;
  }

  function recordView(record: ExperimentRecord, evidence?: ExperimentCodexReference) {
    const request = record.kind === 'request' ? record.request : undefined;
    const summary = element('summary', 'experiment-record-summary');
    const title = record.kind === 'request' ? record.request.spec.title : jobTitle(record.job);
    const source = record.kind === 'request' ? board?.servers.find(({ id }) => id === record.request.target)?.label ?? 'Local task' : record.server.label;
    const name = element('span', 'experiment-record-name', title);
    name.append(element('small', '', source + (evidence ? evidence.method === 'receipt' ? ' · 派发回执' : ' · 会话提及' : '')));
    const started = experimentRecordRange(record).start;
    const stamp = element('time', '', date(started));
    if (started !== null) stamp.dateTime = new Date(started).toISOString();
    const badge = record.kind === 'request' ? element('span', 'experiment-badge', requestNames[record.request.state]) : statusBadge(record.job.status);
    if (request) badge.dataset.tone = request.state === 'review' ? 'red' : request.state === 'submitted' ? 'green' : request.state === 'waiting' ? 'yellow' : 'unknown';
    summary.append(name, stamp, badge);
    return details(tab + ':' + record.key, 'experiment-record', summary, () => {
      const body = record.kind === 'job' ? jobDetails(record.job, record.server)
        : record.kind === 'archive' ? archiveDetails(record.job, record.server) : requestDetails(record.request);
      const move = button('Move to group', () => groupEditor.open(board!.groups, { source: { record: record.key },
        current: board!.groupMembership[record.key], suggested: title.slice(0, 100) }));
      move.dataset.write = 'group';
      body.querySelector('footer')!.append(move);
      return body;
    });
  }

  function groupView(group: ExperimentRecordGroup, visible: ExperimentRecord[]) {
    const summary = element('header', 'experiment-group-summary');
    const toggle = button('', () => select(!expanded));
    toggle.className = 'experiment-group-toggle';
    const name = element('span', 'experiment-group-name', group.title);
    const customName = group.group?.title;
    if (customName && customName !== group.title) name.append(element('small', '', customName));
    if (group.group?.purpose) name.append(element('small', 'experiment-purpose-preview', group.group.purpose));
    toggle.append(name);
    const edit = button(group.group ? 'Edit group' : 'Organize group', () => groupEditor.open(board!.groups, group.group
      ? { editing: group.group } : { source: { batch: group.key }, suggested: group.kind === 'ungrouped' ? '' : group.title.slice(0, 100),
        conversationId: group.conversationId }));
    edit.dataset.write = 'group';
    const range = element('span', 'experiment-group-range');
    const days = new Map([group.start, group.end].flatMap((at) => at === null ? [] : [[displayDay.format(at), at] as const]));
    for (const [label, at] of days) {
      const time = element('time', '', label);
      time.dateTime = new Date(at).toISOString();
      if (range.childElementCount) range.append(' → ');
      range.append(time);
    }
    if (!range.childElementCount) range.textContent = 'No dispatch dates';
    const counts = element('span', 'experiment-group-counts', visible.length + (visible.length === 1 ? ' record' : ' records'));
    const running = visible.filter((entry) => entry.kind !== 'request' && /^(RUNNING|STARTING)$/.test(entry.job.status)).length;
    const review = visible.filter((entry) => entry.kind === 'request' ? entry.request.state === 'review' : attention(entry.job.status)).length;
    if (running) counts.append(element('span', 'experiment-badge', running + ' active'));
    if (review) {
      const badge = element('span', 'experiment-badge', review + ' to review');
      badge.dataset.tone = 'red';
      counts.append(badge);
    }
    const titleLine = element('div', 'experiment-group-titleline');
    titleLine.append(toggle, edit);
    summary.append(titleLine, range, counts);
    const view = element('article', 'experiment-group');
    const content = element('div', 'experiment-group-drawer');
    const key = tab + ':' + group.key;
    let expanded = false;
    const target = 'experiment-group-' + crypto.randomUUID();
    content.id = target;
    toggle.setAttribute('aria-controls', target);
    view.append(summary, content);

    function select(next: boolean) {
      expanded = next;
      view.dataset.open = String(next);
      toggle.setAttribute('aria-expanded', String(next));
      content.inert = !next;
      if (next) {
        opened.add(key);
        if (!content.childElementCount) content.append(groupBody());
        controls();
      } else opened.delete(key);
    }

    function groupBody() {
      const body = element('div', 'experiment-group-body');
      const top = element('div', 'experiment-group-context');
      const links = element('div', 'experiment-actions');
      if (group.conversationId) {
        const provider = group.conversationProvider ?? 'codex';
        const link = element('a', 'text-link', agentLabel(provider) + ' chat ↗');
        link.href = agentConversationHref(group.conversationId, provider);
        links.append(link);
      }
      const projects = visible.map(experimentRecordProject).filter((project) => project != null);
      const project = projects[0];
      if (project && projects.every((item) => item.repository === project.repository && item.panel === project.panel)) {
        links.append(projectLink(project, 'Repository ↗'));
        if (project.panel) links.append(projectLink(project, 'Panel ↗', true));
      }
      if (group.group?.purpose) top.append(element('p', 'experiment-task-notes', group.group.purpose));
      top.append(links);
      if (links.childElementCount || group.group?.purpose) body.append(top);
      if (!visible.length) {
        body.append(element('p', 'experiment-note', 'Choose this group when registering or moving a task.'));
        return body;
      }
      const timeline = experimentTimeline();
      timeline.update(group.records, board!.servers);
      const timelineKey = tab + ':timeline:' + group.key;
      timeline.view.open = opened.has(timelineKey);
      timeline.view.addEventListener('toggle', () => {
        if (!timeline.view.isConnected) return;
        if (timeline.view.open) opened.add(timelineKey);
        else opened.delete(timelineKey);
      });
      const list = element('div', 'experiment-group-records');
      const turns = new Map<string, { evidence?: ExperimentCodexReference; rows: ExperimentRecord[] }>();
      for (const record of visible) {
        const reference = board?.codexReferences?.[record.key];
        const evidence = reference?.conversationId === group.conversationId ? reference : undefined;
        const id = evidence?.turnId ?? '';
        const entries = turns.get(id) ?? { evidence, rows: [] };
        entries.rows.push(record);
        turns.set(id, entries);
      }
      for (const { evidence, rows } of [...turns.values()].sort((a, b) => (a.evidence?.at ?? Infinity) - (b.evidence?.at ?? Infinity))) {
        if (evidence) {
          const title = element('header', 'experiment-turn');
          title.append(element('time', '', date(evidence.at)), element('h4', '', evidence.question || '会话回合'));
          if (evidence.answer) {
            const answer = element('details');
            answer.append(element('summary', '', '查看回答摘录'), element('p', 'experiment-task-notes', evidence.answer));
            title.append(answer);
          }
          list.append(title);
        }
        list.append(...rows.map((record) => recordView(record, evidence && board?.codexReferences?.[record.key])));
      }
      body.append(timeline.view, list);
      return body;
    }
    select(opened.has(key));
    return view;
  }

  function drawRecords() {
    if (!board) return;
    newGroup.hidden = tab === 'archive';
    const server = recordServer.value;
    const appliesToServer = (record: ExperimentRecord) => !server || (record.kind === 'request'
      ? record.request.target ? record.request.target === server : record.request.preference.includes(server) : record.server.id === server);
    const tasks = experimentRecords(board, 'queue').filter(appliesToServer);
    const archives = experimentRecords(board, 'archive').filter(appliesToServer);
    for (const option of panel.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
      option.setAttribute('aria-pressed', String(option.dataset.tab === tab));
      option.textContent = option.dataset.tab === 'queue' ? 'Tasks · ' + tasks.length : 'Archive · ' + archives.length;
    }
    const state = filter.value;
    const query = search.value.trim().toLowerCase();
    const includes = (...values: (string | null | undefined)[]) => values.join(' ').toLowerCase().includes(query);
    const matchesRecord = (entry: ExperimentRecord, matchesGroup: boolean) => {
      const question = board?.codexReferences?.[entry.key]?.question;
      if (entry.kind === 'request') {
        const { state: status, spec, project } = entry.request;
        return (state === 'all' || state === status || (state === 'CANCELLED' && status === 'cancelled')
          || (state === 'QUEUED' && (status === 'waiting' || status === 'submitting')) || (state === 'attention' && status === 'review'))
          && (matchesGroup || includes(spec.id, spec.title, typeLabel(spec.taskType), spec.notes, project?.repository, question));
      }
      const item = entry.job;
      return (state === 'all' || item.status === state || (state === 'attention' && attention(item.status)))
        && (matchesGroup || includes(item.id, jobTitle(item), typeLabel(jobTaskType(item)), item.map, item.algorithm, item.provider, item.project?.repository, question));
    };
    const displayed = tab === 'queue' ? tasks : archives;
    const other = tab === 'queue' ? archives : tasks;
    const displayedKeys = new Set(displayed.map(({ key }) => key));
    const history = [...new Map([...other, ...displayed].map((record) => [record.key, record])).values()];
    const groups = groupExperimentRecords(board, history, tab === 'queue' && !server && state === 'all');
    const rows = groups.flatMap((group) => {
      const matchesGroup = includes(group.title, group.group?.purpose, group.group?.conversationTitle, group.group?.conversationId);
      const visible = group.records.filter((record) => displayedKeys.has(record.key) && matchesRecord(record, matchesGroup));
      return visible.length || (!group.records.length && matchesGroup) ? [groupView(group, visible)] : [];
    });
    records.replaceChildren(...rows);
    if (!rows.length) records.append(element('p', 'experiment-note', 'No tasks match this view.'));
    controls();
  }

  function paint(next: ExperimentBoard, quiet = false) {
    board = next;
    if (!next.servers.some(({ id }) => id === selected)) selected = next.servers[0]?.id ?? '';
    serverList.replaceChildren(...next.servers.map((server) => {
      const name = next.servers.filter(({ device }) => device === server.device).length === 1 ? server.device.toUpperCase() : server.label;
      const tab = button('', () => {
        if (selected === server.id) return;
        selected = server.id;
        paint(next);
        wake();
      }, 'experiment-server-tab');
      const mark = element('span', 'experiment-ssh-mark', 'SSH');
      mark.setAttribute('aria-hidden', 'true');
      const label = element('span', 'experiment-server-label');
      label.append(element('strong', '', name));
      if (server.addressLine) label.append(element('small', '', server.addressLine));
      tab.append(mark, label);
      tab.dataset.server = server.id;
      tab.dataset.connection = server.snapshot?.connection ?? 'waiting';
      tab.setAttribute('aria-label', name + ' · ' + [server.addressLine, connectionName(server)].filter(Boolean).join(' · '));
      tab.setAttribute('aria-pressed', String(server.id === selected));
      return tab;
    }));
    const options = JSON.stringify(next.servers.map(({ id, label }) => [id, label]));
    if (serverChoices !== options) {
      serverChoices = options;
      const previous = recordServer.value;
      recordServer.replaceChildren(new Option('All servers', ''), ...next.servers.map(({ id, label }) => new Option(label, id)));
      recordServer.value = next.servers.some(({ id }) => id === previous) ? previous : '';
    }
    const choices = JSON.stringify([next.projects, next.serverOrder, next.taskTypes, next.groups.map(({ id, title }) => [id, title]),
      next.servers.map(({ id, label, type, device, monitorOnly, snapshot }) => [id, label, type, device, monitorOnly, snapshot?.admission, snapshot?.profiles])]);
    if (registrationChoices !== choices && (!quiet || !registration.form.contains(document.activeElement))) {
      registrationChoices = choices;
      registration.update(next.servers, next.projects, next.taskTypes, next.groups, next.serverOrder ?? null);
    }
    const content = JSON.stringify([next.groups, next.groupMembership, next.codexReferences, next.requests, next.servers.map(({ id, label, snapshot }) => [
      id, label, snapshot?.jobs, snapshot?.archives,
      snapshot?.jobs.some(({ status }) => status === 'RUNNING' || status === 'STARTING') ? [snapshot.connection, snapshot.observedAt] : null,
    ])]);
    if (content !== currentRecords && (!quiet || !dialog.open && !queueDialog.open && !groupEditor.view.open && !serverControls.open)) {
      currentRecords = content;
      drawRecords();
    }
    const server = currentServer();
    const snapshot = server?.snapshot;
    if (!server || !snapshot) {
      resources.replaceChildren(element('p', 'experiment-note', server ? 'Awaiting the first server sample.'
        : 'Add a server to monitor resources and configure dispatch.'));
      scheduler.replaceChildren();
      events.hidden = true;
      say(server ? 'Refresh status to check this server.' : 'You can save tasks locally before registering a server.');
      controls();
      return;
    }
    resources.replaceChildren(...resourcesView(
      snapshot,
      server,
      activeHolds,
      (sid, idx) => void distributedBoard.holdGpu(sid, idx),
      (sid, idx) => void distributedBoard.releaseGpu(sid, idx),
    ));
    const { connection, observedAt, issue, scheduler: control } = snapshot;
    const policy = server.refresh ?? next.refresh;
    const summary = element('div', 'experiment-scheduler-summary');
    const counted = ['RUNNING', 'QUEUED'].map((status) => snapshot.jobs.filter((job) => job.status === status).length);
    summary.append(statusBadge(control.status), element('span', '', counted[0] + ' running · ' + counted[1] + ' queued'));
    if (control.next) summary.append(element('span', '', 'Next ' + control.next));
    if (control.workers !== null) summary.append(element('span', '', 'Worker limit ' + control.workers));
    scheduler.replaceChildren(summary);
    const notes = [
      connection === 'online' ? control.verified ? 'Controller identity verified' : 'Controller identity unconfirmed' : '',
      control.managed ? 'An independent controller manages this server. Ranked requests wait for an eligible server.' : '',
    ].filter(Boolean);
    if (notes.length) scheduler.append(element('p', 'experiment-note', notes.join(' · ')));
    pause.textContent = control.paused ? 'Resume dispatch' : 'Pause dispatch';
    const recent = snapshot.events.map((event) => element('li', '', [date(event.at), statusName(event.kind), event.jobId].filter(Boolean).join(' · ')));
    events.hidden = !recent.length;
    events.querySelector('ol')!.replaceChildren(...recent);
    say([connectionName(server), observedAt ? 'Last successful check ' + date(observedAt) : '', issue ?? '',
      policy.enabled ? 'Visible ' + refreshLabel(policy.activeSeconds) + ' · Background ' + refreshLabel(policy.seconds)
        : 'Automatic checks off'].filter(Boolean).join(' · '), connection === 'offline');
    message.append(' ', agency);
    controls();
  }

  async function load(mode: 'saved' | 'active' | 'manual' = 'saved') {
    if (busy || lifetime.signal.aborted) return;
    const force = mode === 'manual';
    const quiet = mode === 'active';
    const ticket = ++sequence;
    if (force) { busy = true; controls(); say('Checking the selected server…'); }
    try {
      const server = selected || undefined;
      const next = await request<ExperimentBoard>(force ? { action: 'refresh', server } : quiet ? { action: 'refresh-active', server } : undefined);
      if (ticket === sequence && !lifetime.signal.aborted) paint(next, quiet);
    } catch (error) {
      if (ticket === sequence && !lifetime.signal.aborted && (!quiet || !board)) say((error as Error).message, true);
    } finally { if (force) { busy = false; controls(); } }
  }

  async function change(body: object, success: string, refresh = false, saved?: (receipt: { id?: string | null }) => void) {
    if (busy || lifetime.signal.aborted) return;
    busy = true;
    const ticket = ++sequence;
    controls();
    say('Saving the experiment change…');
    try {
      const receipt = await request<{ id?: string | null }>(body);
      if (lifetime.signal.aborted) return;
      saved?.(receipt);
      const result = success + (!saved && receipt.id && !success.includes(receipt.id) ? ' · ' + receipt.id : '');
      say(result);
      try {
        const next = await request<ExperimentBoard>(refresh ? { action: 'refresh', server: selected || undefined } : undefined);
        if (ticket === sequence && !lifetime.signal.aborted) { paint(next); message.prepend(result + ' · '); }
      } catch { /* The write has an acknowledgement already. */ }
      return true;
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
      return false;
    } finally { busy = false; controls(); }
  }

  check.addEventListener('click', () => {
    void load('manual');
    void distributedBoard.refresh();
  });
  addServer.addEventListener('click', () => serverControls.edit(undefined, !!board?.passwordStorage, board?.openSshIdentities ?? []));
  editServer.addEventListener('click', () => serverControls.edit(currentServer(), !!board?.passwordStorage, board?.openSshIdentities ?? []));
  passwordButton.addEventListener('click', () => { const server = currentServer(); if (server?.setup?.hasPassword) void serverControls.reveal(server); });
  orderButton.addEventListener('click', () => { if (board) serverControls.order(board.servers, board.serverOrder ?? null); });
  pause.addEventListener('click', () => {
    if (!canWrite()) return;
    const paused = currentServer()?.snapshot?.scheduler.paused;
    void change({ action: paused ? 'resume' : 'pause', server: selected }, paused ? 'Dispatch resumed' : 'Dispatch paused', true);
  });
  queueDialog.querySelector('[data-close-queue]')!.addEventListener('click', () => queueDialog.close());
  queueDialog.querySelector('form')!.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!queuedTask || busy || lifetime.signal.aborted) return;
    const status = queueDialog.querySelector('[data-queue-status]')!;
    const preference = queuePicker.value();
    if (!preference.length) { status.textContent = 'Choose at least one dispatch server.'; return; }
    const saved = await change({ action: 'dispatch-planned', id: queuedTask.spec.id, preference }, 'Task queued');
    if (lifetime.signal.aborted) return;
    if (saved) queueDialog.close();
    else status.textContent = message.textContent;
  });
  dialog.querySelector('[data-close-link]')!.addEventListener('click', () => dialog.close());
  dialog.querySelector('form')!.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!linking || busy || lifetime.signal.aborted) return;
    const { server, job } = linking;
    const status = dialog.querySelector('[data-link-status]')!;
    busy = true;
    ++sequence;
    controls();
    try {
      await request({ action: 'link', server, id: job.id, provider: job.provider, ...picker.value() });
      const next = await request<ExperimentBoard>();
      if (!lifetime.signal.aborted) { dialog.close(); paint(next); }
    } catch (error) { if (!lifetime.signal.aborted) status.textContent = (error as Error).message; }
    finally { busy = false; controls(); }
  });
  for (const option of panel.querySelectorAll<HTMLButtonElement>('[data-tab]')) option.addEventListener('click', () => {
    tab = option.dataset.tab === 'archive' ? 'archive' : 'queue';
    drawRecords();
  });
  search.addEventListener('input', drawRecords);
  filter.addEventListener('change', drawRecords);
  recordServer.addEventListener('change', drawRecords);
  newGroup.addEventListener('click', () => { if (board) groupEditor.open(board.groups); });

  let activeTimer: ReturnType<typeof setTimeout> | undefined;
  let readingActive = false;
  const visible = () => !lifetime.signal.aborted && room.isConnected && document.visibilityState === 'visible';
  async function refreshVisible() {
    clearTimeout(activeTimer);
    if (!visible() || readingActive) return;
    readingActive = true;
    const previousServer = selected;
    const started = performance.now();
    try { await load('active'); }
    finally {
      readingActive = false;
      const policy = currentServer()?.refresh ?? board?.refresh;
      if (visible() && previousServer !== selected) activeTimer = setTimeout(refreshVisible, 0);
      else if (visible() && policy?.enabled !== false) {
        const interval = policy?.activeSeconds ?? refreshServices['experiment-servers'].activeSeconds;
        const remaining = Math.max(1000, interval * 1000 + 300 - (performance.now() - started));
        activeTimer = setTimeout(refreshVisible, busy ? 2000 : remaining);
      }
    }
  }
  const wake = () => void refreshVisible();
  document.addEventListener('visibilitychange', wake, { signal: lifetime.signal });
  onRefreshSettingsChange(wake, lifetime.signal);
  say('Reading saved experiment data…');
  void load().then(wake);
  return () => {
    lifetime.abort();
    clearTimeout(activeTimer);
    dialog.close();
    queueDialog.close();
    groupEditor.view.close();
    serverControls.close();
    distributedBoard.destroy();
  };
}
