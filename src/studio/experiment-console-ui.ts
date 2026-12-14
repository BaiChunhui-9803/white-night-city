import '../styles/experiment-console.css';
import { agentConversationHref, agentLabel } from '../data/agents';
import {
  experimentModes, smacTaskType, type ExperimentArchive, type ExperimentBoard, type ExperimentCodexReference, type ExperimentConversation, type ExperimentGpu, type ExperimentIdentity, type ExperimentJob,
  type ExperimentProject, type ExperimentRequest, type ExperimentServer, type ExperimentTimes, type ServerRecoveryProbeReport, type TaskParameter,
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
import { refreshIntervals, refreshLabel, refreshServices } from '../data/refresh';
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
const connectionName = (server: ExperimentServer) => server.skipped
  ? (server.excludeSource === 'auto-fault' ? '故障自动排除' : '已屏蔽')
  : server.snapshot?.connection === 'online' ? 'Live'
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

type CongestionLevel = 'idle' | 'moderate' | 'busy' | 'crowded' | 'unknown';

const CONGESTION_LABEL: Record<CongestionLevel, string> = {
  idle: '空闲',
  moderate: '适中',
  busy: '较忙',
  crowded: '拥挤',
  unknown: '未采样',
};

const CONGESTION_ADVICE: Record<CongestionLevel, string> = {
  idle: '算力充裕 · 可直接派发',
  moderate: '中载运行 · 可追加任务',
  busy: '负载偏紧 · 慎增并发',
  crowded: '高载拥挤 · 建议避峰',
  unknown: '等待采样或节点离线',
};

function loadFromPercent(value: number | null, hasSample: boolean): CongestionLevel {
  if (!hasSample || value === null || !Number.isFinite(value)) return 'unknown';
  if (value < 35) return 'idle';
  if (value < 65) return 'moderate';
  if (value < 85) return 'busy';
  return 'crowded';
}

function usedPercent(free: number | null, total: number | null): number | null {
  if (free === null || total === null || total <= 0) return null;
  return Math.max(0, Math.min(100, (1 - free / total) * 100));
}

function gpuCongestion(gpu: ExperimentGpu, hasSample: boolean, held: boolean): CongestionLevel {
  if (!hasSample) return 'unknown';
  if (held) return 'busy';
  const vramPct = ratio(gpu.usedMiB, gpu.totalMiB);
  const util = gpu.utilization;
  const looksIdle = gpu.tone === 'green'
    || (gpu.owners.length === 0 && gpu.usedMiB !== null && gpu.usedMiB < 500 && (util ?? 0) <= 10);
  if (looksIdle) return 'idle';
  if (util === null && vramPct === null) return gpu.tone === 'red' ? 'crowded' : 'busy';
  const peak = Math.max(util ?? 0, vramPct ?? 0, gpu.owners.length ? 40 : 0);
  return loadFromPercent(peak, true);
}

function compactKpi(label: string, text: string, load: CongestionLevel, sub = '') {
  const pill = element('div', 'experiment-srv-kpi');
  pill.dataset.load = load;
  const head = element('span', 'experiment-srv-kpi-label', label);
  const val = element('strong', 'experiment-srv-kpi-val', text);
  if (sub) val.append(' ', element('small', '', sub));
  pill.append(head, val);
  return pill;
}

function cpuTile(
  title: string,
  valueText: string,
  load: CongestionLevel,
  meterPct: number | null,
  footLeft: string,
  footRight = '',
  showBlocks = false,
) {
  const tile = element('div', 'experiment-cpu-tile');
  tile.dataset.load = load;
  const top = element('div', 'experiment-cpu-tile-row');
  const titleGroup = element('div', 'experiment-cpu-tile-title');
  titleGroup.append(element('strong', '', title));
  const tag = element('span', 'experiment-load-chip', CONGESTION_LABEL[load]);
  tag.dataset.load = load;
  titleGroup.append(tag);
  const reading = element('span', 'experiment-cpu-tile-val', valueText);
  top.append(titleGroup, reading);
  tile.append(top);
  if (showBlocks) {
    const blocks = element('div', 'experiment-cpu-blocks');
    blocks.setAttribute('aria-hidden', 'true');
    const clampedPct = meterPct === null ? 0 : Math.max(0, Math.min(100, meterPct));
    const filled = meterPct === null
      ? 0
      : clampedPct >= 85
        ? Math.max(14, Math.round((clampedPct / 100) * 16))
        : Math.round((clampedPct / 100) * 16);
    for (let i = 0; i < 16; i++) {
      const seg = element('span', 'experiment-cpu-block');
      if (i < filled) {
        seg.dataset.active = 'true';
        const segPct = ((i + 1) / 16) * 100;
        seg.dataset.segLoad = segPct < 35 ? 'idle' : segPct < 65 ? 'moderate' : segPct < 85 ? 'busy' : 'crowded';
      }
      blocks.append(seg);
    }
    tile.append(blocks);
  } else {
    meter(tile, title, meterPct ?? 0);
  }
  const foot = element('div', 'experiment-cpu-tile-row experiment-cpu-tile-foot');
  foot.append(element('small', '', footLeft));
  if (footRight) foot.append(element('small', 'experiment-cpu-tile-right', footRight));
  tile.append(foot);
  return tile;
}

function probeLayerStrip(server: ExperimentServer) {
  const probe = server.lastProbe;
  const wrap = element('div', 'experiment-probe-strip');
  const l2Label = server.device === 'gpu' ? 'L2 读卡检测' : 'L2 资源读取';
  if (!probe) {
    wrap.append(
      element('span', 'experiment-probe-pill', 'L1 连通/系统：待探测'),
      element('span', 'experiment-probe-pill', `${l2Label}：待探测`),
      element('small', 'experiment-probe-meta', '点击「两层恢复检测」或等待后台故障轻探针按全局频率自动检测'),
    );
    return wrap;
  }
  const l1Pill = element('span', 'experiment-probe-pill', `L1 连通/系统：${probe.layer1.ok ? '通过' : '失败'} (${probe.layer1.durationMs}ms)`);
  l1Pill.dataset.ok = String(probe.layer1.ok);
  l1Pill.title = probe.layer1.detail || probe.layer1.summary;
  const l2State = probe.layer2 === null ? '未触发' : probe.layer2.ok ? `通过 (${probe.layer2.durationMs}ms)` : `失败 (${probe.layer2.durationMs}ms)`;
  const l2Pill = element('span', 'experiment-probe-pill', `${l2Label}：${l2State}`);
  l2Pill.dataset.ok = probe.layer2 === null ? 'skipped' : String(probe.layer2.ok);
  if (probe.layer2) l2Pill.title = probe.layer2.detail || probe.layer2.summary;
  const triggerText = probe.trigger === 'scheduled' ? '定时轻探针' : '手动两层检测';
  const meta = element('small', 'experiment-probe-meta', `${triggerText} · ${date(probe.checkedAt)} · ${probe.restored ? '已恢复监测' : '继续排除'}`);
  wrap.append(l1Pill, l2Pill, meta);
  return wrap;
}

function compactServerCard(
  server: ExperimentServer,
  allServers: readonly ExperimentServer[],
  holds: readonly GpuHoldRecord[],
  busyFlag: boolean,
  onHold: (serverId: string, gpuIndex: number) => void,
  onRelease: (serverId: string, gpuIndex: number) => void,
  onEdit: (server: ExperimentServer) => void,
  onPassword: (server: ExperimentServer) => void,
  onToggleSkip: (server: ExperimentServer, enabled: boolean) => void,
) {
  const wrap = element('article', 'experiment-srv-compact');
  wrap.dataset.server = server.id;
  wrap.dataset.device = server.device;
  const skipped = Boolean(server.skipped);
  if (skipped) wrap.dataset.skipped = 'true';
  const snapshot = server.snapshot;
  wrap.dataset.connection = skipped ? 'skipped' : (snapshot?.connection ?? 'waiting');

  const name = allServers.filter(({ device }) => device === server.device).length === 1
    ? server.device.toUpperCase()
    : server.label;

  const head = element('div', 'experiment-srv-head');
  const idBox = element('div', 'experiment-srv-id');
  const mark = element('span', 'experiment-ssh-mark experiment-ssh-mark-sm', server.device.toUpperCase());
  mark.setAttribute('aria-hidden', 'true');
  const titleWrap = element('div', 'experiment-srv-title');
  const titleTop = element('div', 'experiment-srv-title-row');
  titleTop.append(element('strong', '', name));
  const connBadge = element('span', 'experiment-badge', connectionName(server));
  connBadge.dataset.tone = skipped ? 'yellow' : snapshot?.connection === 'online' ? 'green' : snapshot?.connection === 'offline' ? 'red' : 'unknown';
  titleTop.append(connBadge);
  titleWrap.append(titleTop);
  if (server.addressLine) titleWrap.append(element('small', '', server.addressLine));
  idBox.append(mark, titleWrap);
  head.append(idBox);

  if (!snapshot) {
    wrap.dataset.load = 'unknown';
    head.append(element('span', 'experiment-note', skipped ? (server.skipReason || '已屏蔽检测与命令') : 'Awaiting first sample…'));
    const tools = element('div', 'experiment-srv-actions');
    const toggleBtn = button(skipped ? '两层恢复检测' : '屏蔽节点', () => onToggleSkip(server, skipped), skipped ? 'experiment-btn-xs experiment-primary' : 'experiment-btn-xs');
    toggleBtn.disabled = busyFlag;
    tools.append(toggleBtn);
    if (server.setup) {
      const ed = button('Edit', () => onEdit(server), 'experiment-btn-xs');
      ed.disabled = busyFlag;
      tools.append(ed);
    }
    if (tools.childElementCount) head.append(tools);
    wrap.append(head);
    if (skipped) wrap.append(probeLayerStrip(server));
    return wrap;
  }

  const { cpu, memory, disk, gpus, availableGpus, lastAvailableGpus, checkedAt } = snapshot.resources;
  const hasSample = !skipped && snapshot.connection !== 'offline';
  const live = !skipped && snapshot.connection === 'online';
  const idle = availableGpus ?? lastAvailableGpus ?? null;

  const cpuPct = cpu.value;
  const memUsedPct = usedPercent(memory.free, memory.total);
  const diskUsedPct = usedPercent(disk.free, disk.total);
  const cpuLoad = loadFromPercent(cpuPct, hasSample);
  const memLoad = loadFromPercent(memUsedPct, hasSample);
  const diskLoad = loadFromPercent(diskUsedPct, hasSample);
  const gpuBusyPct = gpus.length > 0 && idle !== null ? ((gpus.length - idle) / gpus.length) * 100 : null;
  const gpuClusterLoad = loadFromPercent(gpuBusyPct, hasSample);

  const serverLoad: CongestionLevel = !hasSample
    ? 'unknown'
    : gpus.length > 0
      ? loadFromPercent(Math.max(gpuBusyPct ?? 0, cpuPct !== null && cpuPct >= 85 ? cpuPct : 0), true)
      : loadFromPercent(Math.max(cpuPct ?? 0, memUsedPct !== null && memUsedPct >= 85 ? memUsedPct : 0), true);

  wrap.dataset.load = serverLoad;
  mark.dataset.load = serverLoad;

  const loadSummaryText = skipped
    ? '已跳过 · 避开刷新/同步/派发'
    : serverLoad === 'unknown'
      ? '未采样'
      : gpus.length > 0 && idle !== null
        ? `${CONGESTION_LABEL[serverLoad]} · ${gpus.length - idle}/${gpus.length} 占卡`
        : cpuPct !== null
          ? `${CONGESTION_LABEL[serverLoad]} · ${cpuPct.toFixed(1)}%`
          : CONGESTION_LABEL[serverLoad];
  const loadPill = element('span', 'experiment-load-pill', loadSummaryText);
  loadPill.dataset.load = serverLoad;
  titleTop.append(loadPill);

  const kpis = element('div', 'experiment-srv-kpis');
  kpis.append(
    compactKpi(
      'CPU',
      percent(cpuPct),
      cpuLoad,
      cpu.threads !== null ? `${number(cpu.threads)}t` : '',
    ),
    compactKpi(
      'Mem free',
      memory.free !== null && memory.total !== null
        ? `${(memory.free / 1024 ** 3).toFixed(0)}/${(memory.total / 1024 ** 3).toFixed(0)} GiB`
        : gib(memory.free),
      memLoad,
      memUsedPct !== null ? `${memUsedPct.toFixed(0)}%` : '',
    ),
    compactKpi(
      'Disk free',
      disk.free !== null && disk.total !== null
        ? `${(disk.free / 1024 ** 3).toFixed(0)}/${(disk.total / 1024 ** 3).toFixed(0)} GiB`
        : gib(disk.free),
      diskLoad,
      diskUsedPct !== null ? `${diskUsedPct.toFixed(0)}%` : '',
    ),
    server.device === 'gpu'
      ? compactKpi('Idle GPU', idle === null ? '—' : `${idle}/${gpus.length}`, gpuClusterLoad)
      : compactKpi(
          '拥挤度',
          CONGESTION_LABEL[serverLoad],
          serverLoad,
          server.monitorOnly ? 'Monitor' : snapshot.scheduler.workers !== null ? `w:${snapshot.scheduler.workers}` : '',
        ),
  );
  head.append(kpis);

  const right = element('div', 'experiment-srv-actions');
  const stampStr = date(checkedAt ?? cpu.checkedAt);
  if (stampStr !== '—') right.append(element('small', 'experiment-srv-stamp', skipped ? `缓存 ${stampStr}` : stampStr));
  const skipToggle = button(skipped ? '两层恢复检测' : '屏蔽节点', () => onToggleSkip(server, skipped), skipped ? 'experiment-btn-xs experiment-primary' : 'experiment-btn-xs');
  skipToggle.disabled = busyFlag;
  right.append(skipToggle);
  if (server.setup) {
    const ed = button('Edit', () => onEdit(server), 'experiment-btn-xs');
    ed.disabled = busyFlag;
    right.append(ed);
  }
  if (server.setup?.hasPassword) {
    const pw = button('Password', () => onPassword(server), 'experiment-btn-xs');
    pw.disabled = busyFlag;
    right.append(pw);
  }
  head.append(right);
  wrap.append(head);

  if (skipped) {
    wrap.append(
      element('p', 'experiment-skip-note', server.skipReason || '已在 Web 端勾选屏蔽：所有刷新、自动巡检、同步与派发命令均自动避开此服务器。'),
      probeLayerStrip(server),
    );
    return wrap;
  }

  if (gpus.length > 0) {
    const strip = element('div', 'experiment-gpus-mini');
    for (const gpu of gpus) {
      const chip = element('div', 'experiment-gpu-mini');
      const activeHold = holds.find((h) => h.server_id === server.id && h.gpu_index === gpu.index && (h.status === 'requested' || h.status === 'active'));
      const looksIdle = gpu.tone === 'green' || (gpu.usedMiB !== null && gpu.usedMiB < 500 && (gpu.utilization ?? 0) <= 10);
      const load = gpuCongestion(gpu, hasSample, Boolean(activeHold));
      chip.dataset.load = load;
      if (live && gpu.owners.length) chip.dataset.assigned = '';
      if (activeHold) chip.dataset.held = 'true';

      const fullMem = gpu.usedMiB === null ? '—' : `${number(gpu.usedMiB)} / ${number(gpu.totalMiB ?? 0)} MiB`;
      chip.title = [
        `GPU ${gpu.index} (${CONGESTION_LABEL[load]})`,
        `Compute ${percent(gpu.utilization)}`,
        `VRAM ${fullMem}`,
        gpu.owners.length ? `Owners: ${gpu.owners.join(', ')}` : 'Idle',
        activeHold ? `Held (${activeHold.remaining_min}m left)` : '',
      ].filter(Boolean).join(' · ');

      const r1 = element('div', 'experiment-gpu-mini-row');
      r1.append(element('strong', '', `G${gpu.index}`), element('span', '', percent(gpu.utilization)));
      chip.append(r1);
      meter(chip, `GPU ${gpu.index} utilization`, gpu.utilization ?? ratio(gpu.usedMiB, gpu.totalMiB));

      const r2 = element('div', 'experiment-gpu-mini-row experiment-gpu-mini-foot');
      const vramShort = gpu.usedMiB === null
        ? '—'
        : `${(gpu.usedMiB / 1024).toFixed(1)}/${((gpu.totalMiB ?? 0) / 1024).toFixed(0)}G`;
      r2.append(element('small', '', vramShort));
      if (activeHold) {
        const rel = button('释放', () => onRelease(server.id, gpu.index), 'experiment-gpu-mini-btn experiment-gpu-release');
        rel.disabled = busyFlag;
        r2.append(rel);
      } else if (looksIdle) {
        const hld = button('预占', () => onHold(server.id, gpu.index), 'experiment-gpu-mini-btn experiment-gpu-hold');
        hld.disabled = busyFlag;
        r2.append(hld);
      } else if (gpu.owners.length) {
        r2.append(element('em', 'experiment-gpu-mini-owner', gpu.owners[0].slice(0, 8)));
      }
      chip.append(r2);
      strip.append(chip);
    }
    wrap.append(strip);
  } else {
    const cpuStrip = element('div', 'experiment-cpu-strip');
    const busyThreads = cpu.threads !== null && cpuPct !== null ? Math.round(cpu.threads * cpuPct / 100) : null;
    const freeThreads = cpu.threads !== null && busyThreads !== null ? Math.max(0, cpu.threads - busyThreads) : null;
    const memUsedGiB = memory.free !== null && memory.total !== null ? (memory.total - memory.free) / 1024 ** 3 : null;
    const memTotalGiB = memory.total !== null ? memory.total / 1024 ** 3 : null;
    const memFreeGiB = memory.free !== null ? memory.free / 1024 ** 3 : null;
    const diskFreeGiB = disk.free !== null ? disk.free / 1024 ** 3 : null;
    const diskTotalGiB = disk.total !== null ? disk.total / 1024 ** 3 : null;

    cpuStrip.append(
      cpuTile(
        'CPU 核心拥挤度',
        percent(cpuPct),
        cpuLoad,
        cpuPct,
        busyThreads !== null && cpu.threads !== null ? `约 ${number(busyThreads)} / ${number(cpu.threads)} 线程在忙` : '等待采样',
        cpu.iowait !== null ? `iowait ${cpu.iowait.toFixed(1)}%` : '',
        true,
      ),
      cpuTile(
        '内存占用',
        memUsedPct !== null ? `${memUsedPct.toFixed(1)}%` : '—',
        memLoad,
        memUsedPct,
        memUsedGiB !== null && memTotalGiB !== null ? `已用 ${memUsedGiB.toFixed(0)} / ${memTotalGiB.toFixed(0)} GiB` : gib(memory.free),
        memFreeGiB !== null ? `剩 ${memFreeGiB.toFixed(0)} GiB` : '',
      ),
      cpuTile(
        '磁盘占用',
        diskUsedPct !== null ? `${diskUsedPct.toFixed(1)}%` : '—',
        diskLoad,
        diskUsedPct,
        diskFreeGiB !== null && diskTotalGiB !== null ? `剩余 ${diskFreeGiB.toFixed(1)} / ${diskTotalGiB.toFixed(0)} GiB` : gib(disk.free),
        diskUsedPct !== null && diskUsedPct >= 85 ? '空间紧张' : '',
      ),
      cpuTile(
        '可用算力与状态',
        freeThreads !== null && cpu.threads !== null ? `~${number(freeThreads)}t 空闲` : (server.monitorOnly ? 'Monitor' : '—'),
        serverLoad,
        cpuPct,
        CONGESTION_ADVICE[serverLoad],
        server.monitorOnly ? '只读监控' : (live && snapshot.admission?.available ? '可派发' : snapshot.connection === 'cached' ? '缓存快照' : '等待中'),
      ),
    );
    wrap.append(cpuStrip);
  }
  return wrap;
}

export function mountExperimentConsole(room: HTMLElement) {
  const lifetime = new AbortController();
  const panel = element('div', 'experiment-console');
  panel.innerHTML = `
    <section class="experiment-section experiment-resources-compact-section">
      <header class="experiment-panel-heading">
        <div class="experiment-resources-title-group">
          <h3>Server resources</h3>
          <div class="experiment-load-legend" aria-label="拥挤程度色阶">
            <span data-load="idle"><i></i>空闲 &lt;35%</span>
            <span data-load="moderate"><i></i>适中 35–65%</span>
            <span data-load="busy"><i></i>较忙 65–85%</span>
            <span data-load="crowded"><i></i>拥挤 ≥85%</span>
          </div>
        </div>
        <div class="experiment-server-tools">
          <button class="experiment-button" type="button" data-order>Dispatch priority</button>
          <button class="experiment-button" type="button" data-check>Refresh status</button>
          <button class="experiment-button" type="button" data-add-server>Add server</button>
        </div>
      </header>
      <p class="experiment-message" role="status"></p>
      <div class="experiment-server-filter-bar" data-server-filter aria-label="服务器检测与命令筛选"></div>
      <div class="experiment-servers-compact" data-resources></div>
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
  const serverFilterBar = panel.querySelector<HTMLElement>('[data-server-filter]')!;
  const resources = panel.querySelector<HTMLElement>('[data-resources]')!;
  const scheduler = panel.querySelector<HTMLElement>('[data-scheduler]')!;
  const check = panel.querySelector<HTMLButtonElement>('[data-check]')!;
  const addServer = panel.querySelector<HTMLButtonElement>('[data-add-server]')!;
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
  async function toggleServerMonitoring(srv: ExperimentServer, enabled: boolean) {
    if (busy || lifetime.signal.aborted) return;
    busy = true;
    controls();
    const label = srv.device.toUpperCase();
    try {
      if (enabled) {
        // Two-layer gated recovery probe: Layer 1 (connectivity/OS) → Layer 2 (card/resource read) → restore only if BOTH pass
        say(`正在对 ${label} 服务器执行两层恢复检测（第1层：连通与系统盘 → 第2层：${srv.device === 'gpu' ? '读卡' : '资源读取'}）…`);
        const res = await request<{
          ok: boolean;
          report?: ServerRecoveryProbeReport;
          skippedServers?: string[];
          board?: ExperimentBoard;
        }>({
          action: 'probe-recovery',
          server: srv.id,
        });
        if (lifetime.signal.aborted) return;
        const skippedIds = res.skippedServers ?? [];
        distributedBoard.syncSkippedServers(skippedIds);
        if (res.board) paint(res.board);
        const rep = res.report;
        if (rep?.restored) {
          say(rep.message || `${label} 两层恢复检测通过，已恢复持续监测。`, false);
        } else {
          say(rep?.message || `${label} 两层恢复检测未通过，继续保持排除。`, true);
        }
      } else {
        say(`正在屏蔽 ${label} 服务器（后续刷新/透视/同步/派发将避开此节点，故障轻探针按全局频率小规模监测）…`);
        const res = await request<{ ok: boolean; skippedServers?: string[]; board?: ExperimentBoard }>({
          action: 'server-filter',
          server: srv.id,
          enabled: false,
        });
        if (lifetime.signal.aborted) return;
        const skippedIds = res.skippedServers ?? [];
        distributedBoard.syncSkippedServers(skippedIds);
        if (res.board) paint(res.board);
        const activeNames = (res.board?.servers ?? board?.servers ?? [])
          .filter((s) => !skippedIds.includes(s.id))
          .map((s) => s.device.toUpperCase());
        say(`已屏蔽 ${label} 服务器：刷新、透视、同步与派发将自动避开它，当前仅服务 ${activeNames.length ? activeNames.join(' / ') : '本机'}。`);
      }
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
    } finally {
      busy = false;
      controls();
      if (board) renderCompactServers();
    }
  }
  async function saveRecoveryProbeConfig(enabled: boolean, seconds: number) {
    if (busy || lifetime.signal.aborted) return;
    busy = true;
    controls();
    try {
      const res = await request<{ ok: boolean; board?: ExperimentBoard }>({
        action: 'recovery-probe-config',
        enabled,
        seconds,
      });
      if (lifetime.signal.aborted) return;
      if (res.board) paint(res.board);
      say(
        enabled
          ? `已开启长时间自动两层恢复检测：每 ${refreshLabel(seconds)} 自动检测被排除的 GPU/CPU 节点（L1 连通/系统 → L2 读卡），通过即自动恢复持续监测与同步。`
          : '已暂停自动两层恢复检测（仍可手动勾选节点或点击「立即两层检测」恢复）。',
      );
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
    } finally {
      busy = false;
      controls();
      if (board) renderCompactServers();
    }
  }
  async function probeAllExcludedNow() {
    if (busy || lifetime.signal.aborted) return;
    busy = true;
    controls();
    try {
      say('正在对所有已排除节点执行两层恢复检测（L1 连通/系统 → L2 读卡/资源）…');
      const res = await request<{
        ok: boolean;
        probed: number;
        restored: string[];
        stillExcluded: string[];
        reports?: ServerRecoveryProbeReport[];
        skippedServers?: string[];
        board?: ExperimentBoard;
      }>({ action: 'probe-recovery-all' });
      if (lifetime.signal.aborted) return;
      const skippedIds = res.skippedServers ?? [];
      distributedBoard.syncSkippedServers(skippedIds);
      if (res.board) paint(res.board);
      if (res.probed === 0) {
        say('当前没有被排除的服务器，全部节点均在正常持续监测中。');
      } else if (res.restored.length === res.probed) {
        say(`全部 ${res.restored.map((id) => id.toUpperCase()).join(' / ')} 两层恢复检测通过，已自动恢复持续监测与遥测同步！`);
      } else if (res.restored.length > 0) {
        say(`已恢复 ${res.restored.map((id) => id.toUpperCase()).join(' / ')}；${res.stillExcluded.map((id) => id.toUpperCase()).join(' / ')} 仍未通过两层检测，继续保持排除。`, true);
      } else {
        const firstMsg = res.reports?.[0]?.message;
        say(firstMsg || `${res.stillExcluded.map((id) => id.toUpperCase()).join(' / ')} 两层恢复检测均未通过，继续保持排除。`, true);
      }
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
    } finally {
      busy = false;
      controls();
      if (board) renderCompactServers();
    }
  }
  function formatClockHm(ms: number | null | undefined): string {
    if (!ms || !Number.isFinite(ms)) return '—';
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(new Date(ms));
  }
  function renderServerFilterBar() {
    if (!board || !board.servers.length) {
      serverFilterBar.replaceChildren();
      serverFilterBar.hidden = true;
      return;
    }
    serverFilterBar.hidden = false;
    const label = element('span', 'experiment-filter-title', '监控与命令筛选：');
    const checks = board.servers.map((srv) => {
      const skipped = Boolean(srv.skipped);
      const tag = board!.servers.filter(({ device }) => device === srv.device).length === 1
        ? `${srv.device.toUpperCase()} 服务器`
        : srv.label;
      const wrap = element('label', 'experiment-filter-check');
      wrap.dataset.skipped = String(skipped);
      wrap.dataset.server = srv.id;
      wrap.title = skipped
        ? '勾选将触发两层恢复检测（L1 连通/系统 → L2 读卡），全部通过才恢复持续监测'
        : '取消勾选可立即屏蔽此节点，避开刷新/同步/派发';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !skipped;
      input.disabled = busy;
      input.dataset.serverToggle = srv.id;
      input.setAttribute('aria-label', `${tag} 参与刷新、同步与派发`);
      input.addEventListener('change', () => void toggleServerMonitoring(srv, input.checked));
      const text = element('span', '', tag);
      const state = element('small', '', skipped ? (srv.excludeSource === 'auto-fault' ? '自动排除' : '已屏蔽') : '服务中');
      wrap.append(input, text, state);
      return wrap;
    });
    const skippedList = board.servers.filter((s) => s.skipped).map((s) => s.device.toUpperCase());
    const activeList = board.servers.filter((s) => !s.skipped).map((s) => s.device.toUpperCase());
    const rp = board.recoveryProbe;
    const rpEnabled = rp?.enabled !== false;
    const rpSeconds = rp?.seconds ?? refreshServices['experiment-recovery-probe'].seconds;

    const recoveryControls = element('div', 'experiment-recovery-controls');
    const toggleLabel = element('label', 'experiment-recovery-toggle');
    toggleLabel.dataset.enabled = String(rpEnabled);
    toggleLabel.title = '长时间后台两层自动恢复检测：网络波动触发自动排除后按周期自动探活，通过 L1+L2 即恢复持续监测';
    const toggleInput = document.createElement('input');
    toggleInput.type = 'checkbox';
    toggleInput.checked = rpEnabled;
    toggleInput.disabled = busy;
    toggleInput.setAttribute('aria-label', '启用长时间自动两层恢复检测');
    toggleInput.addEventListener('change', () => void saveRecoveryProbeConfig(toggleInput.checked, rpSeconds));
    toggleLabel.append(toggleInput, element('span', '', '自动两层恢复'));

    const intervalSelect = document.createElement('select');
    intervalSelect.className = 'experiment-recovery-select';
    intervalSelect.disabled = busy || !rpEnabled;
    intervalSelect.setAttribute('aria-label', '自动两层恢复检测周期');
    for (const sec of refreshIntervals('experiment-recovery-probe')) {
      const opt = new Option(`每 ${refreshLabel(sec)}`, String(sec), sec === rpSeconds, sec === rpSeconds);
      intervalSelect.append(opt);
    }
    intervalSelect.addEventListener('change', () => {
      const nextSec = Number(intervalSelect.value);
      if (Number.isFinite(nextSec) && nextSec > 0) void saveRecoveryProbeConfig(rpEnabled, nextSec);
    });

    const nextStr = rpEnabled && rp?.nextCheckAt ? `下次 ${formatClockHm(rp.nextCheckAt)}` : '';
    const lastStr = rp?.lastRun?.at ? `上次 ${formatClockHm(rp.lastRun.at)}` : '';
    const statusText = !rpEnabled
      ? '后台恢复已暂停'
      : [
          rp?.watcherActive ? '后台守护中' : '自动恢复就绪',
          lastStr,
          nextStr,
        ].filter(Boolean).join(' · ');
    const probeBadge = element('span', 'experiment-recovery-pill', statusText);
    probeBadge.dataset.enabled = String(rpEnabled);
    probeBadge.dataset.active = String(Boolean(rpEnabled && rp?.watcherActive));

    recoveryControls.append(toggleLabel, intervalSelect, probeBadge);
    if (skippedList.length > 0) {
      const probeAllBtn = element('button', 'experiment-button experiment-primary experiment-recovery-now', `立即两层检测 (${skippedList.length})`);
      probeAllBtn.type = 'button';
      probeAllBtn.disabled = busy;
      probeAllBtn.addEventListener('click', () => void probeAllExcludedNow());
      recoveryControls.append(probeAllBtn);
    }
    const agencyLink = element('a', 'text-link experiment-recovery-link', '全局时长管理 ↗');
    agencyLink.href = '/' + sceneHash(agencyScene);
    const hint = element(
      'span',
      'experiment-filter-hint',
      skippedList.length
        ? `已避开 ${skippedList.join(' / ')} · 仅服务 ${activeList.length ? activeList.join(' / ') : '本机'}`
        : '全部节点正常持续监测（异常自动排除后按周期自动探活）',
    );
    serverFilterBar.replaceChildren(label, ...checks, recoveryControls, agencyLink, hint);
  }
  function renderCompactServers() {
    renderServerFilterBar();
    if (!board || !board.servers.length) {
      resources.replaceChildren(element('p', 'experiment-note', 'Add a server to monitor resources and configure dispatch.'));
      return;
    }
    resources.replaceChildren(...board.servers.map((srv) => compactServerCard(
      srv,
      board!.servers,
      activeHolds,
      busy,
      (sid, idx) => void distributedBoard.holdGpu(sid, idx),
      (sid, idx) => void distributedBoard.releaseGpu(sid, idx),
      (s) => serverControls.edit(s, !!board?.passwordStorage, board?.openSshIdentities ?? []),
      (s) => { if (s.setup?.hasPassword) void serverControls.reveal(s); },
      (s, enabled) => void toggleServerMonitoring(s, enabled),
    )));
  }
  const distributedBoard = createDistributedBoard(lifetime.signal, (nextHolds) => {
    activeHolds = nextHolds;
    if (board) renderCompactServers();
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

  function currentServer() { return board?.servers.find((server) => server.id === selected) ?? board?.servers[0]; }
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
    orderButton.disabled = busy || !board?.servers.some((server) => !server.monitorOnly);
    newGroup.disabled = busy || !board;
    registration.disable(busy || !board);
    pause.hidden = currentServer()?.type !== 'legacy';
    pause.disabled = busy || !canWrite();
    for (const action of panel.querySelectorAll<HTMLButtonElement>('[data-write]')) {
      action.disabled = busy || (action.dataset.write === 'queue' && !canWrite(action.dataset.server));
    }
    for (const action of resources.querySelectorAll<HTMLButtonElement>('button')) {
      action.disabled = busy;
    }
    for (const toggle of serverFilterBar.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      toggle.disabled = busy;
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
    distributedBoard.syncSkippedServers(next.skippedServers ?? next.servers.filter((s) => s.skipped).map((s) => s.id));
    const currentSelected = next.servers.find(({ id }) => id === selected);
    if (!currentSelected || currentSelected.skipped) {
      selected = next.servers.find((s) => !s.skipped)?.id ?? next.servers[0]?.id ?? '';
    }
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
    renderCompactServers();
    const server = currentServer();
    const snapshot = server?.snapshot ?? next.servers.find((s) => s.snapshot)?.snapshot;
    if (!server || !snapshot) {
      scheduler.replaceChildren();
      events.hidden = true;
      say(next.servers.length ? 'Refresh status to check registered servers.' : 'You can save tasks locally before registering a server.');
      controls();
      return;
    }
    const { connection, observedAt, issue, scheduler: control } = snapshot;
    const policy = server.refresh ?? next.refresh;
    distributedBoard.syncRefreshPolicy({
      enabled: policy.enabled,
      activeSeconds: policy.activeSeconds,
      seconds: policy.seconds,
      tickNow: quiet,
    });
    const allJobs = next.servers.flatMap((s) => s.snapshot?.jobs ?? []);
    const summary = element('div', 'experiment-scheduler-summary');
    const counted = ['RUNNING', 'QUEUED'].map((status) => allJobs.filter((job) => job.status === status).length);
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
    const recent = next.servers.flatMap((s) => s.snapshot?.events ?? []).slice(0, 12)
      .map((event) => element('li', '', [date(event.at), statusName(event.kind), event.jobId].filter(Boolean).join(' · ')));
    events.hidden = !recent.length;
    events.querySelector('ol')!.replaceChildren(...recent);
    const statusParts = next.servers.map((s) => {
      const tag = next.servers.filter(({ device }) => device === s.device).length === 1 ? s.device.toUpperCase() : s.label;
      return `${tag}: ${connectionName(s)}`;
    });
    const anyOffline = next.servers.some((s) => !s.skipped && s.snapshot?.connection === 'offline');
    const activeIssue = next.servers.find((s) => !s.skipped && s.snapshot?.issue)?.snapshot?.issue ?? '';
    say([statusParts.join(' · '), observedAt ? 'Last check ' + date(observedAt) : '', activeIssue,
      policy.enabled ? 'Visible ' + refreshLabel(policy.activeSeconds) + ' · Background ' + refreshLabel(policy.seconds)
        : 'Automatic checks off'].filter(Boolean).join(' · '), anyOffline);
    message.append(' ', agency);
    controls();
  }

  async function load(mode: 'saved' | 'active' | 'manual' = 'saved') {
    if (busy || lifetime.signal.aborted) return;
    const force = mode === 'manual';
    const quiet = mode === 'active';
    const ticket = ++sequence;
    if (force) {
      busy = true;
      controls();
      const activeNames = (board?.servers ?? []).filter((s) => !s.skipped).map((s) => s.device.toUpperCase());
      say(activeNames.length ? `正在刷新已启用服务器（${activeNames.join(' / ')}）…` : '当前已屏蔽全部远端服务器，仅加载本地状态…');
    }
    try {
      const next = await request<ExperimentBoard>(force ? { action: 'refresh' } : quiet ? { action: 'refresh-active' } : undefined);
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
        const next = await request<ExperimentBoard>(refresh ? { action: 'refresh' } : undefined);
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
