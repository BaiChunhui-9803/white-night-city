import type {
  DistributedArmItem,
  DistributedArmState,
  DistributedBatchId,
  DistributedBoardPayload,
  GpuLiveCard,
  GpuHoldRecord,
  ServerLiveTelemetry,
  V15DispatchPolicy,
  V15SchedulerDecision,
} from './experiment-distributed-store';
import type { PerfSampleSource, ServerPerfHistoryPayload } from './experiment-perf-store';
import { bindPerfMonitorHover, renderPerfMonitorSection, type PerfChannelId } from './experiment-perf-ui';
import { element } from '../scripts/render-record';

const ENDPOINT = '/studio/experiment-console.json';

const STATE_META: Record<DistributedArmState, { label: string; short: string }> = {
  running: { label: '正在跑', short: '绿 · 运行中' },
  blocked: { label: '任务阻碍', short: '红 · 阻碍' },
  completed: { label: '已跑完', short: '蓝 · 已完成' },
  queued: { label: '等待队列', short: '灰 · 等待' },
};

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pct(part: number, total: number): string {
  if (!total) return '0.0%';
  return ((part / total) * 100).toFixed(1) + '%';
}

function formatDurationZh(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) return '—';
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec}秒`;
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (days > 0) return `${days}天 ${hours}小时 ${mins}分`;
  if (hours > 0) return `${hours}小时 ${mins}分`;
  return remSec > 0 && mins < 10 ? `${mins}分 ${remSec}秒` : `${mins}分钟`;
}

function formatClockZh(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function formatVersionEtaShort(timing: DistributedBoardPayload['timing'], driftSec: number): string {
  if (timing.status === 'completed') {
    return timing.last_activity_at ? `已完成 (${formatClockZh(timing.last_activity_at)})` : '已完成';
  }
  if (timing.status === 'not_started') {
    return timing.estimated_remaining_seconds !== null
      ? `未启动 · 约 ${formatDurationZh(timing.estimated_remaining_seconds)}`
      : '未启动';
  }
  if (timing.status === 'paused') {
    return timing.estimated_remaining_seconds !== null
      ? `暂停 · 续跑约 ${formatDurationZh(timing.estimated_remaining_seconds)}`
      : '已暂停';
  }
  const rem = timing.estimated_remaining_seconds !== null
    ? Math.max(0, timing.estimated_remaining_seconds - driftSec)
    : null;
  if (rem === null) return '估算中…';
  const finishStr = timing.estimated_finish_at ? ` · ${formatClockZh(timing.estimated_finish_at)}` : '';
  return `剩约 ${formatDurationZh(rem)}${finishStr}`;
}

export interface DistributedBoardHandle {
  view: HTMLElement;
  refresh: (batch?: DistributedBatchId) => Promise<void>;
  getHolds: () => GpuHoldRecord[];
  holdGpu: (serverId: string, gpuIndex: number, ttlMin?: number, note?: string) => Promise<void>;
  releaseGpu: (serverId: string, gpuIndex: number) => Promise<void>;
  syncSkippedServers: (skippedIds: readonly string[]) => void;
  syncRefreshPolicy: (policy: {
    enabled: boolean;
    activeSeconds: number;
    seconds: number;
    tickNow?: boolean;
  }) => void;
  destroy: () => void;
}

type MatrixViewMode = 'device' | 'flat';

interface DeviceBucket {
  key: string;
  filterToken: string;
  kind: 'gpu' | 'cpu' | 'queued';
  badge: string;
  title: string;
  subtitle: string;
  order: number;
  arms: DistributedArmItem[];
  counts: { running: number; blocked: number; completed: number; queued: number };
}

const MATRIX_VIEW_STORAGE_KEY = 'wnc-dist-matrix-view';
const ACTIVE_BATCH_STORAGE_KEY = 'wnc-dist-active-batch';
const DISPATCHABLE_BATCHES: readonly { id: DistributedBatchId; label: string }[] = [
  { id: 'v29_ab_no_engage_full19', label: 'v29 Pillar-1 原生 no-E (ab-no-engage) 全19场景补齐 (24 臂 · Asym-6 全6图 + Sym-7 8m/25m × 3 种子 · v14 同口径 T=1.0)' },
  { id: 'v28_scheme2_pk', label: 'v28 方案2对称锁定冻结 PK (36 擂台 · 6 张更新 Sym-7 场景 · 18 Core5 + 18 Full14 · 31,968 局 · CPU/GPU 自动调度)' },
  { id: 'v27_v23r_anneal_tail', label: 'v27 v23r 欠训 3× 同规则 +4k 退火补齐 (63 臂 · 5m_vs_6m/10m_vs_11m/MMM2 × 7 算法 × 3 种子 · GPU 优先自动调度)' },
  { id: 'v26_baselines_fair_parity', label: 'v26 六基线同规模同种子公平对照批 (180 臂 · 6 基线 × 9 场景 · 72 扩规模2×/3× [707-909] + 108 增种子1× [404-606] · CPU 自动派发)' },
  { id: 'v25_dyim_targeted_scale', label: 'v25 DyIM-v3 定向增种扩训批 (84 臂 · 零架构改动 · 36 增种1× + 24 续训扩规模 + 24 重训扩规模 · CPU主跑+GPU自动接力)' },
  { id: 'v24_dyim_extra3seeds', label: 'v24 DyIM-v3 扩增 3 种子批 (19 场景 × 双体制 × 种子 404/505/606 · 96 臂 · GPU 60 + CPU 36 · 两阶段同口径直并正文表图)' },
  { id: 'v23_underbudget_resume_3x', label: 'v23 欠训场景 3× 续训批 (5 欠训场景 × 7 满配算法 × 3 种子 · 105 臂 · 1×→3× 续训)' },
  { id: 'v23_underbudget_scratch_3x', label: 'v23 欠训场景 3× 从头训练批 (5 欠训场景 × 7 满配算法 × 3 种子 · 105 臂 · 0→3× 重训)' },
  { id: 'v22_codebook_cap_and_gate', label: 'v22 码本上限放宽与预热门控对照 (K_max∈{64,96} [24] + 无门控 [12] · 36 臂)' },
  { id: 'v21_locked_pk', label: 'v21 双主线锁定冻结 PK (SMAC 5×5 + 14×14 [42] + MM-6 7×7 [18] · 共 60 擂台 · 远端运行)' },
  { id: 'v20_gentle_anneal', label: 'v20 温和退火补测 (T=0.40 · 15 臂 · 四档温度倒U全谱)' },
  { id: 'v19_fixed_capacity', label: 'v19 固定码本容量扫频 (K∈{16,32,48} · 18 臂)' },
  { id: 'v18_codebook_ops_ablation', label: 'v18 动态码本单算子消融 (Split/Merge/Prune · 30 臂)' },
  { id: 'v17_custom_formations', label: 'v17 先导验证 + 自定义镜像/随机站位 (P0 51先导 → P1 432 → 剩≤5%解锁 P2 576)' },
  { id: 'v16_pymarl_baselines', label: 'v16 PyMARL 多基准 (VDN/IQL/QTRAN/COMA)' },
  { id: 'v15_anneal_eval', label: 'v15 末段退火 + 每500局冻结评估' },
  { id: 'v14_dyim_v3', label: 'v14 DyIM-v3 主实验与消融' },
];

function loadSavedBatch(): DistributedBatchId {
  try {
    const raw = window.localStorage.getItem(ACTIVE_BATCH_STORAGE_KEY);
    if (
      raw === 'v29_ab_no_engage_full19'
      || raw === 'v28_scheme2_pk'
      || raw === 'v27_v23r_anneal_tail'
      || raw === 'v26_baselines_fair_parity'
      || raw === 'v25_dyim_targeted_scale'
      || raw === 'v24_dyim_extra3seeds'
      || raw === 'v23_underbudget_resume_3x'
      || raw === 'v23_underbudget_scratch_3x'
      || raw === 'v22_codebook_cap_and_gate'
      || raw === 'v21_locked_pk'
      || raw === 'v20_gentle_anneal'
      || raw === 'v19_fixed_capacity'
      || raw === 'v18_codebook_ops_ablation'
      || raw === 'v17_custom_formations'
      || raw === 'v16_pymarl_baselines'
      || raw === 'v15_anneal_eval'
      || raw === 'v14_dyim_v3'
      || raw === 'v13_dyim_scale'
      || raw === 'v12_dyim_v2'
      || raw === 'v11_40k_10seed'
      || raw === 'v10_all13'
    ) {
      return raw;
    }
  } catch {
    // ignore storage restriction
  }
  return 'v16_pymarl_baselines';
}

function saveActiveBatch(next: DistributedBatchId): void {
  try {
    window.localStorage.setItem(ACTIVE_BATCH_STORAGE_KEY, next);
  } catch {
    // ignore storage restriction
  }
}

function loadMatrixViewMode(): MatrixViewMode {
  try {
    const raw = window.localStorage.getItem(MATRIX_VIEW_STORAGE_KEY);
    if (raw === 'flat' || raw === 'device') return raw;
  } catch {
    // ignore storage restriction
  }
  return 'device';
}

function saveMatrixViewMode(mode: MatrixViewMode): void {
  try {
    window.localStorage.setItem(MATRIX_VIEW_STORAGE_KEY, mode);
  } catch {
    // ignore storage restriction
  }
}

function classifyArmDevice(arm: DistributedArmItem): Omit<DeviceBucket, 'arms' | 'counts'> {
  const host = arm.host_id ?? '';
  if (arm.gpu !== null && Number.isInteger(arm.gpu)) {
    const isLocal = host === 'local-win';
    return {
      key: isLocal ? `local-gpu-${arm.gpu}` : `gpu-${arm.gpu}`,
      filterToken: isLocal ? `dev:local-gpu:${arm.gpu}` : `dev:gpu:${arm.gpu}`,
      kind: 'gpu',
      badge: isLocal ? `本机 GPU ${arm.gpu}` : `GPU ${arm.gpu}`,
      title: isLocal ? `本机显卡 · GPU ${arm.gpu}` : `服务器显卡 · GPU ${arm.gpu}`,
      subtitle: host || 'gpu-server',
      order: isLocal ? 100 + arm.gpu : 10 + arm.gpu,
    };
  }
  if (host) {
    if (host === 'local-win') {
      return {
        key: 'cpu-local-win',
        filterToken: 'dev:cpu:local-win',
        kind: 'cpu',
        badge: '本机 CPU',
        title: '本机 Windows CPU',
        subtitle: host,
        order: 290,
      };
    }
    if (host === 'gpu-server') {
      return {
        key: 'cpu-gpu-server',
        filterToken: 'dev:cpu:gpu-server',
        kind: 'cpu',
        badge: 'CPU 核心',
        title: '服务器 CPU · 核心队列',
        subtitle: host,
        order: 210,
      };
    }
    if (host === 'gpu-server-cpu-ext') {
      return {
        key: 'cpu-gpu-server-cpu-ext',
        filterToken: 'dev:cpu:gpu-server-cpu-ext',
        kind: 'cpu',
        badge: 'CPU 扩展',
        title: '服务器 CPU · 扩展队列 (13 场景)',
        subtitle: host,
        order: 220,
      };
    }
    if (host === 'gpu-server-repair-cpu') {
      return {
        key: 'cpu-gpu-server-repair-cpu',
        filterToken: 'dev:cpu:gpu-server-repair-cpu',
        kind: 'cpu',
        badge: 'CPU 修复',
        title: '服务器 CPU · 阻碍修复与 PK 恢复队列',
        subtitle: host,
        order: 230,
      };
    }
    if (host === 'cpu-server' || host.startsWith('cpu-server-')) {
      return {
        key: 'cpu-cpu-server',
        filterToken: 'dev:cpu:cpu-server',
        kind: 'cpu',
        badge: 'CPU 节点',
        title: '256 核独立 CPU 服务器',
        subtitle: 'cpu-server (10.33.101.42)',
        order: 240,
      };
    }
    return {
      key: `cpu-${host}`,
      filterToken: `dev:cpu:${host}`,
      kind: 'cpu',
      badge: 'CPU',
      title: `CPU 执行节点 · ${host}`,
      subtitle: host,
      order: 260,
    };
  }
  return {
    key: 'unassigned-queued',
    filterToken: 'dev:queued',
    kind: 'queued',
    badge: '等待队列',
    title: '未分配设备 · 等待认领',
    subtitle: '待空闲 GPU / CPU 调度器认领',
    order: 900,
  };
}

function groupArmsByDevice(arms: DistributedArmItem[]): DeviceBucket[] {
  const map = new Map<string, DeviceBucket>();
  for (const arm of arms) {
    const meta = classifyArmDevice(arm);
    let bucket = map.get(meta.key);
    if (!bucket) {
      bucket = {
        ...meta,
        arms: [],
        counts: { running: 0, blocked: 0, completed: 0, queued: 0 },
      };
      map.set(meta.key, bucket);
    }
    bucket.arms.push(arm);
    bucket.counts[arm.state]++;
  }
  return [...map.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

export function createDistributedBoard(
  signal: AbortSignal,
  onHoldsChange: (holds: GpuHoldRecord[]) => void,
): DistributedBoardHandle {
  const section = element('div', 'experiment-distributed-stack');
  section.lang = 'zh-CN';

  let batch: DistributedBatchId = loadSavedBatch();
  let dispatchBatch: DistributedBatchId = DISPATCHABLE_BATCHES.some((b) => b.id === batch) ? batch : 'v16_pymarl_baselines';
  let data: DistributedBoardPayload | null = null;
  let fetchedAtMs = Date.now();
  let lastSyncAtMs = 0;
  let backgroundSyncing = false;
  let holds: GpuHoldRecord[] = [];
  let filterTrack = 'ALL';
  let filterState: 'ALL' | DistributedArmState = 'ALL';
  let filterScenario = 'ALL';
  let filterHost = 'ALL';
  let matrixView: MatrixViewMode = loadMatrixViewMode();
  let selectedArmKey = '';
  let configOpen = false;
  let skippedServers = new Set<string>();
  let initialTeleBootstrapped = false;
  let teleServer: 'gpu' | 'cpu' | 'local' = 'cpu';
  let telemetry: ServerLiveTelemetry | null = null;
  let perfHistory: ServerPerfHistoryPayload | null = null;
  let perfChannel: PerfChannelId = 'cpu';
  let perfHours = 2;
  let perfOpen = false;
  let hotSecondsOverride: number | undefined;
  let coldSecondsOverride: number | undefined;
  let autoEnabledOverride: boolean | undefined;
  let lastTeleLoadedAtMs = 0;
  let v15Policy: V15DispatchPolicy | null = null;
  let v15Decisions: V15SchedulerDecision[] = [];
  let teleLoading = false;
  let teleError = '';
  let teleOpen = true;
  let selectedTargets = new Set<string>(dispatchBatch === 'v16_pymarl_baselines' ? ['cpu-server'] : ['gpu:4']);
  let manualCount = dispatchBatch === 'v16_pymarl_baselines' ? 48 : 8;
  let busy = false;
  let statusMessage = '';
  let statusError = false;

  function preferredActiveTeleServer(): 'gpu' | 'cpu' | 'local' {
    if (!skippedServers.has('gpu')) return 'gpu';
    if (!skippedServers.has('cpu')) return 'cpu';
    return 'local';
  }

  function sanitizeTargetsForSkip() {
    if (skippedServers.has('gpu')) {
      for (const tok of [...selectedTargets]) {
        if (tok.startsWith('gpu:') || tok === 'cpu') selectedTargets.delete(tok);
      }
      if (!selectedTargets.size) {
        selectedTargets.add(!skippedServers.has('cpu') ? 'cpu-server' : 'local-gpu');
      }
    }
    if (skippedServers.has('cpu') && selectedTargets.has('cpu-server')) {
      selectedTargets.delete('cpu-server');
      if (!selectedTargets.size) {
        selectedTargets.add(!skippedServers.has('gpu') ? 'gpu:4' : 'local-cpu');
      }
    }
  }

  function syncSkippedServers(nextSkipped: readonly string[]) {
    const normalized = [...new Set(nextSkipped.map((s) => s.trim().toLowerCase()).filter(Boolean))].sort();
    const prevKey = [...skippedServers].sort().join(',');
    const nextKey = normalized.join(',');
    skippedServers = new Set(normalized);
    sanitizeTargetsForSkip();
    const changed = prevKey !== nextKey;
    if (teleServer !== 'local' && skippedServers.has(teleServer)) {
      const fallback = preferredActiveTeleServer();
      if (fallback !== teleServer) {
        teleServer = fallback;
        perfChannel = fallback === 'cpu' ? 'cpu' : 'overview';
        if (initialTeleBootstrapped && !signal.aborted) {
          void loadTelemetry(fallback, 'hot');
        }
      }
    }
    if (changed && !signal.aborted && data) {
      render();
    }
  }

  function isFormFocusedInsideSection(): boolean {
    const active = document.activeElement;
    return Boolean(active && section.contains(active) && active.matches('input, select, textarea'));
  }

  function isSyncableBatch(b: DistributedBatchId): boolean {
    return (
      b === 'v29_ab_no_engage_full19'
      || b === 'v28_scheme2_pk'
      || b === 'v27_v23r_anneal_tail'
      || b === 'v26_baselines_fair_parity'
      || b === 'v25_dyim_targeted_scale'
      || b === 'v24_dyim_extra3seeds'
      || b === 'v23_underbudget_resume_3x'
      || b === 'v23_underbudget_scratch_3x'
      || b === 'v22_codebook_cap_and_gate'
      || b === 'v21_locked_pk'
      || b === 'v20_gentle_anneal'
      || b === 'v19_fixed_capacity'
      || b === 'v18_codebook_ops_ablation'
      || b === 'v17_custom_formations'
      || b === 'v16_pymarl_baselines'
      || b === 'v15_anneal_eval'
      || b === 'v14_dyim_v3'
      || b === 'v13_dyim_scale'
      || b === 'v12_dyim_v2'
    );
  }

  async function loadPerfHistoryOnly(hoursInput: number = perfHours) {
    perfHours = hoursInput;
    try {
      const resp = await fetch(
        `${ENDPOINT}?view=perf-history&server=${encodeURIComponent(teleServer)}&hours=${encodeURIComponent(String(perfHours))}`,
        { cache: 'no-store', signal },
      );
      const json = await resp.json();
      if (resp.ok && json.perf_history) {
        perfHistory = json.perf_history as ServerPerfHistoryPayload;
      }
    } catch {
      // ignore transient history read error
    } finally {
      if (!signal.aborted) render();
    }
  }

  async function loadTelemetry(
    targetServer: 'gpu' | 'cpu' | 'local' = teleServer,
    source: PerfSampleSource = 'hot',
    quiet = false,
  ) {
    const serverChanged = targetServer !== teleServer;
    teleServer = targetServer;
    if (serverChanged) {
      perfChannel = targetServer === 'cpu' ? 'cpu' : 'overview';
    }
    if (!quiet) {
      teleLoading = true;
      teleError = '';
      render();
    }
    try {
      const resp = await fetch(
        `${ENDPOINT}?view=v15-telemetry&server=${encodeURIComponent(targetServer)}&source=${encodeURIComponent(source)}&hours=${encodeURIComponent(String(perfHours))}`,
        { cache: 'no-store', signal },
      );
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || '读取实时 GPU/CPU 进程透视失败。');
      telemetry = (json.telemetry ?? null) as ServerLiveTelemetry | null;
      if (json.perf_history) perfHistory = json.perf_history as ServerPerfHistoryPayload;
      if (json.policy) v15Policy = json.policy as V15DispatchPolicy;
      if (Array.isArray(json.recent_decisions)) v15Decisions = json.recent_decisions as V15SchedulerDecision[];
      lastTeleLoadedAtMs = Date.now();
      teleError = '';
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (!quiet) teleError = err instanceof Error ? err.message : '读取实时 GPU/CPU 进程透视失败。';
    } finally {
      if (!quiet) teleLoading = false;
      if (!signal.aborted) render();
    }
  }

  async function syncRemoteAndRefresh(targetBatch: DistributedBatchId = batch, quiet = false) {
    if (!isSyncableBatch(targetBatch)) {
      await refresh(targetBatch);
      return;
    }
    if (quiet && (busy || backgroundSyncing || isFormFocusedInsideSection())) return;
    if (!quiet) {
      if (busy) return;
      busy = true;
      statusError = false;
      const activeNames = (['gpu', 'cpu'] as const).filter((s) => !skippedServers.has(s)).map((s) => s.toUpperCase());
      const skippedNames = (['gpu', 'cpu'] as const).filter((s) => skippedServers.has(s)).map((s) => s.toUpperCase());
      statusMessage = activeNames.length
        ? `正在同步 ${activeNames.join(' / ')} 服务器的 ${targetBatch} 最新进度${skippedNames.length ? `（已避开屏蔽节点：${skippedNames.join(' / ')}）` : ''}…`
        : `当前已屏蔽全部远端服务器，正在刷新本地 ${targetBatch} 看板…`;
      render();
    } else {
      backgroundSyncing = true;
    }
    try {
      const res = await apiPost({ action: 'distributed-sync-cpu', batch_id: targetBatch });
      if (signal.aborted) return;
      if (res.distributed && targetBatch === batch) {
        data = res.distributed as DistributedBoardPayload;
        if (Array.isArray(data.skipped_servers)) syncSkippedServers(data.skipped_servers);
        fetchedAtMs = Date.now();
        lastSyncAtMs = Date.now();
        holds = data.gpu_holds;
        onHoldsChange(holds);
      }
      if (!quiet) {
        statusError = false;
        const syncedSrvs = Array.isArray(res.synced_servers) ? (res.synced_servers as string[]).map((s) => s.toUpperCase()) : [];
        const skippedSrvs = Array.isArray(res.skipped_servers) ? (res.skipped_servers as string[]).map((s) => s.toUpperCase()) : [];
        statusMessage = syncedSrvs.length
          ? `已同步 ${syncedSrvs.join(' / ')} 服务器状态（更新 ${Number(res.synced_files ?? 0)} 项${skippedSrvs.length ? ` · 已避开 ${skippedSrvs.join(' / ')}` : ''}），看板已刷新。`
          : `远端服务器均已屏蔽（${skippedSrvs.join(' / ') || 'GPU/CPU'}），仅刷新本地看板。`;
      }
    } catch (err) {
      if (!quiet) {
        statusError = true;
        statusMessage = err instanceof Error ? err.message : '同步服务器进度失败。';
      }
    } finally {
      if (!quiet) busy = false;
      else backgroundSyncing = false;
      if (!signal.aborted && (!quiet || !isFormFocusedInsideSection())) render();
    }
  }

  function syncRefreshPolicy(policy: {
    enabled: boolean;
    activeSeconds: number;
    seconds: number;
    tickNow?: boolean;
  }) {
    const changed = hotSecondsOverride !== policy.activeSeconds
      || coldSecondsOverride !== policy.seconds
      || autoEnabledOverride !== policy.enabled;
    hotSecondsOverride = policy.activeSeconds;
    coldSecondsOverride = policy.seconds;
    autoEnabledOverride = policy.enabled;
    const minGapMs = Math.max(12_000, policy.activeSeconds * 1000 - 2_000);
    if (policy.tickNow && policy.enabled && !busy && !isFormFocusedInsideSection()) {
      const activeTele = teleServer !== 'local' && skippedServers.has(teleServer) ? preferredActiveTeleServer() : teleServer;
      if (!teleLoading && !skippedServers.has(activeTele) && Date.now() - lastTeleLoadedAtMs >= minGapMs) {
        void loadTelemetry(activeTele, 'hot', true);
      }
      const hasActiveRemote = !skippedServers.has('gpu') || !skippedServers.has('cpu');
      if (hasActiveRemote && !backgroundSyncing && Date.now() - lastSyncAtMs >= minGapMs) {
        void syncRemoteAndRefresh(batch, true);
      }
    } else if (changed && !signal.aborted && data && !isFormFocusedInsideSection()) {
      render();
    }
  }

  async function saveGlobalAutoPolicy(patch: Record<string, unknown>, label: string, ensureAutoRunning = false) {
    if (busy) return;
    busy = true;
    statusError = false;
    statusMessage = ensureAutoRunning
      ? `正在保存全局自动派发配置并启动/更新守护调度（${dispatchBatch} · ${label}）…`
      : `正在更新全局自动派发配置（${label}）…`;
    render();
    try {
      const res = await apiPost({
        action: 'global-auto-policy',
        batch_id: dispatchBatch,
        server: teleServer,
        ensure_auto_running: ensureAutoRunning,
        ...(v15Policy ?? {}),
        ...patch,
      });
      if (res.policy) v15Policy = res.policy as V15DispatchPolicy;
      if (res.telemetry) telemetry = res.telemetry as ServerLiveTelemetry;
      if (res.perf_history) perfHistory = res.perf_history as ServerPerfHistoryPayload;
      if (Array.isArray(res.recent_decisions)) v15Decisions = res.recent_decisions as V15SchedulerDecision[];
      if (res.distributed && dispatchBatch === batch) {
        data = res.distributed as DistributedBoardPayload;
        fetchedAtMs = Date.now();
      }
      const pushed = res.pushed_remote === true;
      const autoSess = res.auto_session as { session?: string; already_running?: boolean } | undefined;
      const autoNote = autoSess
        ? (autoSess.already_running ? ` · ${autoSess.session} 已热生效` : ` · 已启动 ${autoSess.session}`)
        : '';
      statusError = !pushed && Boolean(res.remote_error);
      statusMessage = pushed
        ? `已更新自动派发（${label}${autoNote}）。`
        : `已保存在本地（${label}），远端提示：${String(res.remote_error ?? '未连接')}`;
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '保存自动派发设置失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function dispatchSelectedCards(targets: string[], count: number, targetBatchId: DistributedBatchId = dispatchBatch) {
    if (busy) return;
    if (!targets.length) {
      statusError = true;
      statusMessage = '请先点选至少一张目标 GPU 卡或 CPU 节点。';
      render();
      return;
    }
    const safeCount = Math.max(1, Math.min(400, Math.round(Number(count) || 8)));
    const useLocal = targets.some((t) => t === 'local-gpu' || t === 'local-cpu' || t === 'local')
      || (teleServer === 'local' && !targets.some((t) => t.startsWith('gpu:') || t === 'cpu-server' || t === 'cpu'));
    const useCpuSrv = !useLocal && (targets.includes('cpu-server') || (teleServer === 'cpu' && !targets.some((t) => t.startsWith('gpu:'))));
    busy = true;
    statusError = false;
    statusMessage = `正在向 ${targets.join(' + ').toUpperCase()} 派发 ${safeCount} 个 ${targetBatchId} 待跑实例…`;
    render();
    try {
      const res = await apiPost({
        action: 'global-manual-dispatch',
        batch_id: targetBatchId,
        server: useLocal ? 'local' : useCpuSrv ? 'cpu' : 'gpu',
        targets,
        count: safeCount,
      });
      if (res.telemetry) telemetry = res.telemetry as ServerLiveTelemetry;
      if (res.perf_history) perfHistory = res.perf_history as ServerPerfHistoryPayload;
      if (res.policy) v15Policy = res.policy as V15DispatchPolicy;
      if (Array.isArray(res.recent_decisions)) v15Decisions = res.recent_decisions as V15SchedulerDecision[];
      if (res.distributed && targetBatchId === batch) {
        data = res.distributed as DistributedBoardPayload;
        fetchedAtMs = Date.now();
        lastSyncAtMs = Date.now();
      }
      statusError = false;
      const tierSuffix = res.guard_label ? ` · 动态守卫：${String(res.guard_label)}` : '';
      statusMessage = `已向 ${String(res.target ?? targets.join('+'))} 提交最多 ${Number(res.count ?? safeCount)} 个 ${targetBatchId} 待跑任务（并发上限 ${Number(res.concurrency ?? safeCount)} 路 · 会话 ${String(res.session ?? '')}${res.polite_guard ? ' · 已启用 SCHED_IDLE 滚动窗分级守卫' : ''}${tierSuffix}）${targetBatchId === 'v17_custom_formations' ? '，按优先级选取任务，手工派发允许直接补位 P2' : ''}。`;
      // Follow-up sync after 3s to capture freshly written status.json heartbeats
      window.setTimeout(() => {
        if (!signal.aborted) void syncRemoteAndRefresh(targetBatchId, true);
      }, 3000);
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '派发待跑任务失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function apiGet(targetBatch: DistributedBatchId): Promise<DistributedBoardPayload> {
    const resp = await fetch(`${ENDPOINT}?view=distributed&batch=${encodeURIComponent(targetBatch)}`, {
      cache: 'no-store',
      signal,
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json.error || '读取双端实验进度失败。');
    return json as DistributedBoardPayload;
  }

  async function apiPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const resp = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const json = (await resp.json()) as Record<string, unknown>;
    if (!resp.ok) throw new Error(String(json.error || '操作失败。'));
    return json;
  }

  async function refresh(nextBatch?: DistributedBatchId) {
    if (nextBatch) {
      batch = nextBatch;
      saveActiveBatch(nextBatch);
      if (DISPATCHABLE_BATCHES.some((b) => b.id === nextBatch)) {
        dispatchBatch = nextBatch;
      }
    }
    try {
      const payload = await apiGet(batch);
      if (signal.aborted) return;
      data = payload;
      if (Array.isArray(payload.skipped_servers)) {
        skippedServers = new Set(payload.skipped_servers.map((s) => s.trim().toLowerCase()).filter(Boolean));
        sanitizeTargetsForSkip();
      }
      fetchedAtMs = Date.now();
      holds = payload.gpu_holds;
      onHoldsChange(holds);
      const firstBoot = !initialTeleBootstrapped;
      if (firstBoot) {
        initialTeleBootstrapped = true;
        teleServer = preferredActiveTeleServer();
        perfChannel = teleServer === 'cpu' ? 'cpu' : 'overview';
      }
      render();
      if (firstBoot) {
        void loadTelemetry(teleServer, 'hot');
        if (isSyncableBatch(batch) && (!skippedServers.has('gpu') || !skippedServers.has('cpu'))) {
          window.setTimeout(() => {
            if (!signal.aborted) void syncRemoteAndRefresh(batch, true);
          }, 600);
        }
      } else if (nextBatch && isSyncableBatch(nextBatch) && (!skippedServers.has('gpu') || !skippedServers.has('cpu'))) {
        void syncRemoteAndRefresh(nextBatch, true);
      }
    } catch (err) {
      if (signal.aborted) return;
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '无法加载双端进度数据。';
      render();
    }
  }

  async function holdGpu(serverId: string, gpuIndex: number, ttlMin = 60, note = 'SC2BA v11 实验正式启动前预占') {
    if (busy) return;
    busy = true;
    statusError = false;
    statusMessage = `正在登记 ${serverId} GPU ${gpuIndex} 预占（TTL ${ttlMin} 分钟）…`;
    render();
    try {
      const res = await apiPost({
        action: 'gpu-hold',
        batch_id: batch,
        server_id: serverId,
        gpu_index: gpuIndex,
        ttl_min: ttlMin,
        mem_mb: 1024,
        note,
      });
      if (res.distributed) {
        data = res.distributed as DistributedBoardPayload;
        holds = data.gpu_holds;
        onHoldsChange(holds);
      }
      const hold = res.hold as GpuHoldRecord | undefined;
      statusError = false;
      statusMessage = `已登记 ${serverId} GPU ${gpuIndex} 预占（${ttlMin} 分钟自动过期，实验启动前自动释放交接）。远端执行命令：${hold?.hold_command ?? ''}`;
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : 'GPU 预占失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function releaseGpu(serverId: string, gpuIndex: number) {
    if (busy) return;
    busy = true;
    statusError = false;
    statusMessage = `正在取消 ${serverId} GPU ${gpuIndex} 预占…`;
    render();
    try {
      const res = await apiPost({
        action: 'gpu-release',
        batch_id: batch,
        server_id: serverId,
        gpu_index: gpuIndex,
      });
      if (res.distributed) {
        data = res.distributed as DistributedBoardPayload;
        holds = data.gpu_holds;
        onHoldsChange(holds);
      }
      statusError = false;
      statusMessage = `已取消 ${serverId} GPU ${gpuIndex} 预占（可在远端同步执行 python3 /data/Share/Student/2020/BaiChunhui/SC2BA-Lab/deployment/gpu_hold.py --state-dir /data/Share/Student/2020/BaiChunhui/SC2BA-Lab/.wnc_gpu_holds release --gpu ${gpuIndex}）。`;
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '取消 GPU 预占失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function repairBlockedAll() {
    if (busy) return;
    busy = true;
    statusError = false;
    statusMessage = `正在按报错原因分类修复 ${batch} 全部阻碍任务并重新入队（不影响运行中会话）…`;
    render();
    try {
      const res = await apiPost({ action: 'distributed-repair-blocked', batch_id: batch });
      if (res.distributed) {
        data = res.distributed as DistributedBoardPayload;
        fetchedAtMs = Date.now();
        holds = data.gpu_holds;
        onHoldsChange(holds);
      }
      const found = Number(res.blocked_found ?? 0);
      const cats = (res.by_category ?? {}) as Record<string, number>;
      const catSummary = Object.entries(cats).map(([k, v]) => `${k}=${v}`).join(' · ');
      const sessions = [res.gpu_session, res.cpu_session].filter(Boolean).join(' + ');
      statusError = false;
      statusMessage = found > 0
        ? `已按报错根因修复并入队 ${found} 个阻碍任务（${catSummary || '已重置'}）${sessions ? `，隔离恢复会话：${sessions}` : ''}，并同步刷新 ${Number(res.synced_files ?? 0)} 个状态文件。`
        : `远端无待修复阻碍任务；已同步并清理本地残留状态（更新 ${Number(res.synced_files ?? 0)} 个文件）。`;
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '一键修复阻碍任务失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function retryArm(armKey: string) {
    if (busy) return;
    busy = true;
    try {
      const res = await apiPost({ action: 'distributed-retry', batch_id: batch, arm_key: armKey });
      if (res.distributed) {
        data = res.distributed as DistributedBoardPayload;
        holds = data.gpu_holds;
        onHoldsChange(holds);
      }
      statusError = false;
      statusMessage = `已将阻碍任务 ${armKey} 重置回灰色等待队列，双端调度器将在下轮自动重试。`;
    } catch (err) {
      statusError = true;
      statusMessage = err instanceof Error ? err.message : '重置任务失败。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  async function copyCmd(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      statusError = false;
      statusMessage = `已复制「${label}」到剪贴板。`;
    } catch {
      statusError = false;
      statusMessage = `请手动复制「${label}」文本框中的命令。`;
    }
    render();
  }

  function renderGpuCard(g: GpuLiveCard): string {
    const isBlocked = g.usability === 'blocked';
    const capPerGpu = v15Policy?.max_workers_per_gpu ?? 8;
    const winMin = v15Policy?.util_window_minutes ?? 5;
    const maxUtilLim = v15Policy?.max_gpu_util_pct ?? 80;
    const standbyRelays = (g.relay_jobs ?? []).filter((r) => r.state === 'standby');
    const hasRelay = standbyRelays.length > 0;
    const soleOwnerActive = teleServer === 'gpu' && g.other_procs === 0 && g.self_procs > 0;
    const badgeLabel = g.usability === 'idle'
      ? '完全空闲'
      : g.usability === 'relay_standby'
        ? (hasRelay ? `接力预发 (${standbyRelays.length})` : '临近收尾·可接力')
        : g.usability === 'own_usable'
          ? '本人卡 · 可逐个追加'
          : g.usability === 'shared_usable'
            ? (g.shared_approved ? '5分低载 · 共享可用' : '余量足 · 未开共享')
            : g.usability === 'blocked'
              ? '已排除自动'
              : '满载/上限避让';
    const memPct = g.total_mib > 0 ? Math.min(100, (g.used_mib / g.total_mib) * 100).toFixed(1) : '0';
    const otherProcs = g.processes.filter((p) => !p.is_self);
    const selfProcs = g.processes.filter((p) => p.is_self);
    const selfVram = selfProcs.reduce((acc, p) => acc + p.vram_mib, 0);
    const max5m = g.util_5m_max;
    const progTxt = g.max_arm_progress_pct != null ? ` · 最快收尾 ${g.max_arm_progress_pct}%` : '';

    const renderProcRow = (p: GpuLiveCard['processes'][number]) => `
      <li class="tele-proc-row" data-self="${String(p.is_self)}" title="${esc(p.cmd)}">
        <span class="tele-user-pill" data-self="${String(p.is_self)}">${p.is_self ? '本人' : esc(p.user)}</span>
        <span class="tele-proc-vram">${p.vram_mib} MiB</span>
        <span class="tele-proc-meta">PID ${p.pid} · ${p.cpu_pct}% · ${esc(p.elapsed)}</span>
        <span class="tele-proc-tag">${esc(p.tag)}</span>
      </li>`;

    return `
      <article class="tele-gpu-card" data-usability="${g.usability}" data-approved="${String(g.shared_approved)}" data-has-relay="${String(hasRelay)}">
        <header class="tele-gpu-head">
          <strong>GPU ${g.index}${g.temp_c !== null ? ` <small>${g.temp_c}°C</small>` : ''}</strong>
          <span class="tele-use-badge" data-usability="${g.usability}" data-approved="${String(g.shared_approved)}">${badgeLabel}</span>
        </header>
        <div class="tele-bars">
          <div class="tele-bar-row">
            <span>显存 <strong>${g.used_mib.toLocaleString()}</strong> / ${g.total_mib.toLocaleString()} MiB（余 ${(g.free_mib / 1024).toFixed(1)} GiB）</span>
            <div class="tele-meter"><i style="width:${memPct}%"></i></div>
          </div>
          <div class="tele-bar-row">
            <span>算力 <strong>${g.util_pct}%</strong>${max5m != null ? `（近${winMin}分峰 <strong>${max5m}%</strong>/${maxUtilLim}%）` : ''} · 进程：本人 ${g.self_procs}/${capPerGpu} / 他 ${g.other_procs}${progTxt}</span>
            <div class="tele-meter"><i style="width:${Math.min(100, g.util_pct)}%"></i></div>
          </div>
        </div>
        <p class="tele-reason">${esc(g.usability_reason)}</p>
        ${hasRelay ? `
          <div class="tele-relay-box">
            <div class="tele-relay-title">接力预派发待命（${standbyRelays.length} 路 · 0 算力 / 0 显存占位）</div>
            <ul class="tele-proc-list">
              ${standbyRelays.map((r) => `
                <li class="tele-relay-row" title="${esc(r.note)}">
                  <span class="tele-relay-pill">${r.source === 'auto' ? '自动接力' : '预发接力'}</span>
                  <span class="tele-proc-tag"><strong>${esc(r.batch_id.split('_')[0])}</strong> ${esc(r.arm_key)}</span>
                  <button type="button" class="tele-relay-cancel" data-cancel-relay="${esc(r.id)}" ${busy ? 'disabled' : ''}>取消</button>
                </li>`).join('')}
            </ul>
          </div>` : ''}
        <div class="tele-procs">
          ${g.processes.length === 0 ? '<p class="tele-empty">当前无计算进程（完全空闲）</p>' : `
            ${otherProcs.length ? `<ul class="tele-proc-list">${otherProcs.map(renderProcRow).join('')}</ul>` : ''}
            ${selfProcs.length > 0 && selfProcs.length <= 3 ? `<ul class="tele-proc-list">${selfProcs.map(renderProcRow).join('')}</ul>` : ''}
            ${selfProcs.length > 3 ? `
              <details class="tele-self-fold">
                <summary>本人运行中 ${selfProcs.length} 个任务（共 ${selfVram.toLocaleString()} MiB，点击展开明细）</summary>
                <ul class="tele-proc-list">${selfProcs.map(renderProcRow).join('')}</ul>
              </details>` : ''}
          `}
        </div>
        <div class="tele-gpu-actions">
          <div class="tele-inline-dispatch">
            <input type="number" class="tele-inline-count" data-card-count="${teleServer === 'local' ? 'local-gpu' : `gpu:${g.index}`}" min="1" max="8" value="${Math.min(4, Math.max(1, capPerGpu - g.self_procs))}" aria-label="GPU ${g.index} 派发实例数" />
            <button type="button" class="experiment-button experiment-primary" data-quick-dispatch="${teleServer === 'local' ? 'local-gpu' : `gpu:${g.index}`}" ${busy ? 'disabled' : ''}>派发 ${dispatchBatch.split('_')[0]}</button>
          </div>
          ${soleOwnerActive ? `<button type="button" class="experiment-button tele-relay-btn" data-stage-relay="${g.index}" ${busy ? 'disabled' : ''} title="单人独享卡零算力预派发：不占当前显存/算力，当前任务跑完自动接力启动">预发接力</button>` : ''}
          ${teleServer === 'local' ? '' : `<button type="button" class="experiment-button" data-global-toggle-gpu="${g.index}" ${busy ? 'disabled' : ''}>${isBlocked ? '恢复自动' : '排除自动'}</button>`}
        </div>
      </article>`;
  }

  function renderTelemetryAndPolicyPanel(): string {
    const pol = v15Policy;
    const t = telemetry;
    const shortBatch = dispatchBatch.split('_')[0];
    const autoSessName = t?.cpu.tmux_sessions.includes('gpu_auto_dispatch')
      ? 'gpu_auto_dispatch'
      : dispatchBatch === 'v17_custom_formations' ? 'v17_auto' : dispatchBatch === 'v16_pymarl_baselines' ? 'v16_auto' : 'v15_auto';
    const isAutoActive = Boolean(
      t?.cpu.tmux_sessions.includes('gpu_auto_dispatch')
      || t?.cpu.tmux_sessions.includes(autoSessName),
    );
    const autoStateTag = pol?.mode === 'paused'
      ? { text: '自动派发已暂停', state: 'paused' }
      : isAutoActive
        ? { text: `自动派发运行中 (${autoSessName})`, state: 'running' }
        : { text: '默认自动策略就绪（待拉起守护）', state: 'idle' };

    const srvQ = t?.batch_queues?.[dispatchBatch]
      ?? (dispatchBatch === 'v15_anneal_eval' && t?.v15_queue
        ? { ready_idle: t.v15_queue.ready_idle, running: t.v15_queue.running, completed: t.v15_queue.completed, total: 597 }
        : null);
    const liveQ = batch === dispatchBatch && data
      ? {
          total: data.counts.total,
          completed: Math.max(data.counts.completed, srvQ?.completed ?? 0),
          running: Math.max(data.counts.running, srvQ?.running ?? 0),
          ready_idle: Math.max(
            0,
            data.counts.total
              - Math.max(data.counts.completed, srvQ?.completed ?? 0)
              - Math.max(data.counts.running, srvQ?.running ?? 0)
              - data.counts.blocked,
          ),
        }
      : srvQ;

    const gpuSkipped = skippedServers.has('gpu');
    const cpuSkipped = skippedServers.has('cpu');
    const gpuByIdx = new Map((t?.gpus ?? []).map((g) => [g.index, g]));
    const gpuChips = [0, 1, 2, 3, 4, 5, 6, 7].map((idx) => {
      const g = gpuByIdx.get(idx);
      const tok = `gpu:${idx}`;
      const sub = gpuSkipped ? '已屏蔽' : g ? `${(g.free_mib / 1024).toFixed(1)}G·${g.util_pct}%` : 'GPU服';
      return `<button type="button" class="tele-card-chip" data-pick-target="${tok}" aria-pressed="${String(!gpuSkipped && selectedTargets.has(tok))}" ${gpuSkipped ? 'disabled title="GPU 服务器已在顶部勾选屏蔽"' : ''}>GPU ${idx} <small>${sub}</small></button>`;
    }).join('');

    const autoGpuChips = pol
      ? [0, 1, 2, 3, 4, 5, 6, 7].map((idx) => {
          const allowed = pol.allowed_gpus.includes(idx) && !pol.blocked_gpus.includes(idx);
          const g = gpuByIdx.get(idx);
          const sub = g ? `${(g.free_mib / 1024).toFixed(1)}G` : '';
          return `<button type="button" class="tele-card-chip" data-auto-chip="true" data-global-toggle-gpu="${idx}" aria-pressed="${String(allowed)}" ${busy ? 'disabled' : ''}>GPU ${idx}${sub ? ` <small>${sub}</small>` : ''}</button>`;
        }).join('')
      : '';

    const presetCounts = dispatchBatch === 'v21_locked_pk'
      ? [3, 7, 14, 21, 42]
      : dispatchBatch === 'v29_ab_no_engage_full19'
        ? [3, 6, 12, 16, 24]
        : dispatchBatch === 'v28_scheme2_pk'
        ? [3, 6, 12, 18, 36]
        : (dispatchBatch === 'v17_custom_formations' || dispatchBatch === 'v16_pymarl_baselines') ? [12, 24, 36, 64, 96] : [4, 8, 12, 24, 36];

    return `
      <details class="tele-panel" id="v15-live-telemetry" ${teleOpen ? 'open' : ''}>
        <summary class="tele-summary">
          <span><strong>全局 GPU / CPU 性能监视器、逐进程透视与实验派发台</strong>（趋势曲线 + 逐用户占用明细 + 任意批次派发${t ? ` · ${t.server_id.toUpperCase()} 采样 ${formatClockZh(t.checked_at)}` : ''}）</span>
        </summary>
        <div class="tele-body">
          <div class="tele-toolbar">
            <div class="dist-view-switch" role="group" aria-label="选择透视节点">
              <button type="button" class="dist-view-btn" data-tele-srv="gpu" data-skipped="${String(gpuSkipped)}" aria-pressed="${String(teleServer === 'gpu')}">GPU 服务器 (10.33.101.35)${gpuSkipped ? ' · 已屏蔽' : ''}</button>
              <button type="button" class="dist-view-btn" data-tele-srv="cpu" data-skipped="${String(cpuSkipped)}" aria-pressed="${String(teleServer === 'cpu')}">CPU 服务器 (10.33.101.42)${cpuSkipped ? ' · 已屏蔽' : ''}</button>
              <button type="button" class="dist-view-btn" data-tele-srv="local" aria-pressed="${String(teleServer === 'local')}">本机 Windows (RTX 4070)</button>
            </div>
            <div class="experiment-server-tools">
              ${liveQ ? `<span class="tele-queue-pill">${esc(shortBatch)} 待跑可派发 <strong>${liveQ.ready_idle}</strong> · 运行 <strong>${liveQ.running}</strong> · 完成 <strong>${liveQ.completed}/${liveQ.total}</strong></span>` : ''}
              <button type="button" class="experiment-button experiment-primary" id="tele-refresh-btn" ${teleLoading || (teleServer !== 'local' && skippedServers.has(teleServer)) ? 'disabled' : ''}>${teleLoading ? '采样中…' : (teleServer !== 'local' && skippedServers.has(teleServer)) ? '当前节点已屏蔽' : '刷新实时透视'}</button>
            </div>
          </div>

          ${teleError ? `<p class="experiment-message" data-error="true">${esc(teleError)}</p>` : ''}
          ${statusMessage ? `<p class="experiment-message" data-error="${String(statusError)}">${esc(statusMessage)}</p>` : ''}

          ${t?.skipped ? `
            <div class="tele-skipped-banner" role="status">
              <div>
                <strong>${t.server_id.toUpperCase()} 服务器已在顶部勾选屏蔽（未发起 SSH 探测）</strong>
                <p>${esc(t.skip_reason || '刷新、自动巡检、同步与派发命令均已自动避开此节点。如需恢复请在顶部「监控与命令筛选」重新勾选。')}</p>
              </div>
              ${!cpuSkipped && t.server_id !== 'cpu' ? '<button type="button" class="experiment-button experiment-primary" data-tele-srv="cpu">切换到 CPU 服务器透视</button>' : ''}
            </div>` : ''}

          ${renderPerfMonitorSection({
            serverId: teleServer,
            history: perfHistory,
            telemetry: t,
            policy: pol,
            selectedChannel: perfChannel,
            hours: perfHours,
            open: perfOpen,
            hotSecondsOverride,
            coldSecondsOverride,
            autoEnabledOverride,
          })}

          ${!t || t.skipped ? (!t ? `<p class="dist-hint">${teleLoading ? '正在实时采集 GPU 显存/算力与 CPU 内存占用明细…' : '点击上方「刷新实时透视」查看各节点算力、内存与进程明细。'}</p>` : '') : `
            ${t.gpus.length ? `
              <div class="tele-gpu-grid">
                ${t.gpus.map((g) => renderGpuCard(g)).join('')}
              </div>` : ''}

            <div class="tele-cpu-box">
              <div class="tele-cpu-head">
                <div>
                  <strong>${t.server_id === 'local' ? '本机 Windows' : `${t.server_id.toUpperCase()} 服务器`} CPU 与内存实时占用</strong>
                  <small>核数 ${t.cpu.cores} · Load ${t.cpu.load1} / ${t.cpu.load5} / ${t.cpu.load15}（负载比 <strong>${t.cpu.load_ratio.toFixed(2)}×</strong>） · 可用内存 ${t.cpu.mem_free_gib} / ${t.cpu.mem_total_gib} GiB</small>
                </div>
                <div class="tele-cpu-head-right">
                  <div class="tele-inline-dispatch">
                    <input type="number" class="tele-inline-count" data-card-count="${t.server_id === 'local' ? 'local-cpu' : t.server_id === 'cpu' ? 'cpu-server' : 'cpu'}" min="1" max="200" value="${t.server_id === 'local' ? 4 : t.server_id === 'cpu' ? 24 : 6}" aria-label="CPU 派发数量" />
                    <button type="button" class="experiment-button experiment-primary" data-quick-dispatch="${t.server_id === 'local' ? 'local-cpu' : t.server_id === 'cpu' ? 'cpu-server' : 'cpu'}" ${busy ? 'disabled' : ''}>派发 ${esc(shortBatch)} 到此 CPU</button>
                  </div>
                  <div class="tele-tmux-list">
                    <span>${t.server_id === 'local' ? '活跃本机会话：' : '活跃 tmux：'}</span>
                    ${t.cpu.tmux_sessions.length ? t.cpu.tmux_sessions.map((s) => t.server_id === 'local'
                      ? `<code class="tele-tmux-chip" data-v15="true">${esc(s)}</code> <button type="button" class="experiment-button" data-stop-local-session="${esc(s)}" ${busy ? 'disabled' : ''}>停止</button>`
                      : `<code class="tele-tmux-chip" data-v15="${String(/^v(1[4-9]|2[01])/.test(s))}">${esc(s)}</code>`).join('') : '<small>无</small>'}
                  </div>
                </div>
              </div>
              <div class="tele-cpu-users">
                ${t.cpu.by_user.map((u) => `
                  <span class="tele-user-chip" data-self="${String(u.is_self)}">
                    <strong>${u.is_self ? `本人 (${esc(u.user)})` : esc(u.user)}</strong>
                    <small>${u.procs} 进程 · CPU ${u.cpu_pct}% · 内存 ${u.mem_gib} GiB</small>
                  </span>`).join('')}
              </div>
              ${t.cpu.top_processes.length ? `
                <details class="tele-cpu-table-fold" ${t.gpus.length === 0 ? 'open' : ''}>
                  <summary>Top ${t.cpu.top_processes.length} CPU 消耗进程明细（点击展开/收起）</summary>
                  <div class="tele-table-wrap">
                    <table class="tele-cpu-table">
                      <thead><tr><th>用户</th><th>PID</th><th>CPU%</th><th>内存</th><th>时长</th><th>任务 / 命令</th></tr></thead>
                      <tbody>
                        ${t.cpu.top_processes.map((p) => `
                          <tr data-self="${String(p.is_self)}" title="${esc(p.cmd)}">
                            <td><span class="tele-user-pill" data-self="${String(p.is_self)}">${p.is_self ? '本人' : esc(p.user)}</span></td>
                            <td>${p.pid}</td>
                            <td>${p.cpu_pct}%</td>
                            <td>${p.mem_gib} GiB</td>
                            <td>${esc(p.elapsed)}</td>
                            <td><strong>${esc(p.tag)}</strong> <small>${esc(p.cmd.slice(0, 96))}</small></td>
                          </tr>`).join('')}
                      </tbody>
                    </table>
                  </div>
                </details>` : ''}
            </div>
          `}

          <div class="tele-dual-deck">
            <section class="tele-mode-card" data-mode-kind="manual">
              <header class="tele-mode-head">
                <div>
                  <h4>① 选中卡派发待跑实验实例</h4>
                  <p>切换任意实验批次，点选目标 GPU 卡（支持多卡联选）或 CPU 节点，直接派发 N 个待跑实例。</p>
                </div>
                ${liveQ ? `<span class="tele-mode-badge" data-state="running">${esc(shortBatch)} 待跑 ${liveQ.ready_idle}</span>` : ''}
              </header>
              <form id="global-manual-form" class="tele-mode-form">
                <div class="tele-compact-row">
                  <label>目标实验批次
                    <select name="batch_id" id="global-dispatch-batch">
                      ${DISPATCHABLE_BATCHES.map((b) => `<option value="${esc(b.id)}" ${dispatchBatch === b.id ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
                    </select>
                  </label>
                  <label>派发实例数 (N)
                    <input type="number" name="count" id="global-dispatch-count" min="1" max="400" value="${manualCount}" />
                  </label>
                </div>
                <div>
                  <span class="tele-auto-exclude-note">点选目标卡 / 节点（可多选 GPU 联合派发）：</span>
                  <div class="tele-card-picker" style="margin-top:4px;">
                    ${gpuChips}
                    <button type="button" class="tele-card-chip" data-pick-target="cpu" aria-pressed="${String(!gpuSkipped && selectedTargets.has('cpu'))}" ${gpuSkipped ? 'disabled title="GPU 服务器已在顶部勾选屏蔽"' : ''}>GPU服 CPU${gpuSkipped ? ' <small>已屏蔽</small>' : t && t.server_id === 'gpu' ? ` <small>${t.cpu.load_ratio.toFixed(2)}×</small>` : ''}</button>
                    <button type="button" class="tele-card-chip" data-pick-target="cpu-server" aria-pressed="${String(!cpuSkipped && selectedTargets.has('cpu-server'))}" ${cpuSkipped ? 'disabled title="CPU 服务器已在顶部勾选屏蔽"' : ''}>256核独立 CPU服${cpuSkipped ? ' <small>已屏蔽</small>' : t && t.server_id === 'cpu' ? ` <small>${t.cpu.load_ratio.toFixed(2)}×</small>` : ''}</button>
                    <button type="button" class="tele-card-chip" data-pick-target="local-gpu" aria-pressed="${String(selectedTargets.has('local-gpu'))}">本机 GPU (RTX 4070)</button>
                    <button type="button" class="tele-card-chip" data-pick-target="local-cpu" aria-pressed="${String(selectedTargets.has('local-cpu'))}">本机 CPU${t && t.server_id === 'local' ? ` <small>${t.cpu.load_ratio.toFixed(2)}×</small>` : ''}</button>
                  </div>
                </div>
                <div class="tele-mode-footer">
                  <div class="tele-count-row">
                    <span class="tele-auto-exclude-note">快捷数量：</span>
                    <div class="tele-preset-pills">
                      ${presetCounts.map((n) => `<button type="button" class="tele-preset-btn" data-preset-count="${n}" aria-pressed="${String(manualCount === n)}">${n}</button>`).join('')}
                    </div>
                  </div>
                  <button type="submit" class="experiment-button experiment-primary" ${busy ? 'disabled' : ''}>立即派发 ${manualCount} 个 ${esc(shortBatch)} 实例</button>
                </div>
              </form>
            </section>

            ${pol ? `
              <section class="tele-mode-card" data-mode-kind="auto">
                <header class="tele-mode-head">
                  <div>
                    <h4>② GPU 自动派发与独享卡接力策略（默认开启）</h4>
                    <p>单卡硬上限 <strong>${pol.max_workers_per_gpu} 路</strong> · 近 <strong>${pol.util_window_minutes ?? 5} 分钟</strong>算力均 <strong>&lt;${pol.max_gpu_util_pct}%</strong> 时按 <strong>${pol.ramp_step_interval_s ?? 25}s</strong> 逐个追加 +1；单人独享卡达 <strong>≥${pol.relay_trigger_progress_pct ?? 85}%</strong> 自动零算力预派发接力（紫色框）。</p>
                  </div>
                  <span class="tele-mode-badge" data-state="${autoStateTag.state}">${autoStateTag.text}</span>
                </header>
                <form id="global-policy-form" class="tele-mode-form">
                  <div>
                    <span class="tele-auto-exclude-note">参与自动派发的 GPU 卡（点击卡片切换启用 / 排除）：</span>
                    <div class="tele-card-picker" style="margin-top:4px;">
                      ${autoGpuChips}
                    </div>
                  </div>
                  <div class="tele-compact-row">
                    <label>单卡任务上限 (1–8)
                      <input type="number" name="max_workers_per_gpu" min="1" max="8" value="${Math.min(8, pol.max_workers_per_gpu)}" />
                    </label>
                    <label>5分钟算力准入上限 (%)
                      <input type="number" name="max_gpu_util_pct" min="30" max="95" value="${pol.max_gpu_util_pct}" />
                    </label>
                    <label>逐个派发间隔 (秒)
                      <input type="number" name="ramp_step_interval_s" min="5" max="180" value="${pol.ramp_step_interval_s ?? 25}" />
                    </label>
                    <label>自动最大总并发
                      <input type="number" name="max_total_gpu_workers" min="1" max="64" value="${pol.max_total_gpu_workers}" />
                    </label>
                  </div>
                  <div class="tele-compact-row">
                    <label class="tele-check-inline" style="align-self:center;">
                      <input type="checkbox" name="smart_share" ${pol.allow_shared_other_user_gpus ? 'checked' : ''} />
                      允许他用户 5 分钟算力 &lt;${pol.max_gpu_util_pct}% 共享卡逐个补位
                    </label>
                    <label class="tele-check-inline" style="align-self:center;">
                      <input type="checkbox" name="relay_enabled" ${pol.relay_enabled !== false ? 'checked' : ''} />
                      单人独享卡临近收尾 (≥${pol.relay_trigger_progress_pct ?? 85}%) 自动紫色接力预派发
                    </label>
                  </div>
                  <div class="tele-mode-footer">
                    <span class="tele-auto-exclude-note">已启用 ${8 - pol.blocked_gpus.length} / 8 张 GPU 卡 · 优先批次 <strong>${esc(shortBatch)}</strong></span>
                    <div class="tele-mode-btns">
                      <button type="submit" class="experiment-button experiment-primary" ${busy ? 'disabled' : ''}>${isAutoActive && pol.mode !== 'paused' ? '保存并热更新自动策略' : `开启 ${esc(shortBatch)} 自动派发`}</button>
                      ${pol.mode !== 'paused'
                        ? `<button type="button" class="experiment-button" id="global-pause-auto-btn" ${busy ? 'disabled' : ''}>暂停自动派发</button>`
                        : ''}
                    </div>
                  </div>
                </form>
              </section>` : ''}
          </div>

          ${v15Decisions.length ? `
            <details class="tele-decisions-fold">
              <summary>最近自动派发决策记录（${v15Decisions.length} 条 · 点击展开）</summary>
              <div class="tele-decisions">
                <ul>
                  ${v15Decisions.slice(0, 10).map((dec) => `<li><code>${esc(formatClockZh(dec.ts))}</code> <strong>${esc(dec.arm_key)}</strong> → <code>${esc(dec.device)}${dec.gpu !== null ? ':' + dec.gpu : ''}</code> · ${esc(dec.reason)}</li>`).join('')}
                </ul>
              </div>
            </details>` : ''}
        </div>
      </details>`;
  }

  function renderInspector(arm: DistributedArmItem | undefined): string {
    if (!arm) {
      return '<p class="dist-hint">点击任意四色状态格查看该 arm 的主机归属、GPU 编号、步数、All-9 胜率或阻碍日志。</p>';
    }
    const meta = STATE_META[arm.state];
    const dirLabel = arm.direction === 'forward' ? '正序（本机）' : arm.direction === 'backward' ? '倒序（服务器）' : '未分配';
    return `
      <div class="dist-inspector" data-dist-state="${arm.state}">
        <div class="dist-inspector-head">
          <span class="dist-dot" data-dist-state="${arm.state}"></span>
          <strong>${esc(arm.arm_key)}</strong>
          <span class="dist-pill-tag" data-dist-state="${arm.state}">${meta.label}</span>
          <span class="dist-meta">队列 #${arm.queue_index + 1} · 配对组 #${arm.group_index + 1} · ${esc(arm.track)}</span>
          ${arm.state === 'blocked' ? `<button type="button" class="experiment-button" data-retry-arm="${esc(arm.arm_key)}" ${busy ? 'disabled' : ''}>重置回等待队列重试</button>` : ''}
        </div>
        <div class="dist-inspector-grid">
          <span>执行节点：<strong>${esc(arm.host_id ?? '等待认领')}</strong></span>
          <span>队列方向：<strong>${dirLabel}</strong></span>
          <span>绑定设备：<strong>${arm.gpu !== null ? `GPU ${arm.gpu}` : 'CPU'}</strong></span>
          <span>${batch === 'v21_locked_pk' || batch === 'v28_scheme2_pk' ? '对局进度' : (batch === 'v29_ab_no_engage_full19' || batch === 'v27_v23r_anneal_tail' || batch === 'v26_baselines_fair_parity' || batch === 'v25_dyim_targeted_scale' || batch === 'v24_dyim_extra3seeds' || batch === 'v23_underbudget_resume_3x' || batch === 'v23_underbudget_scratch_3x' || batch === 'v22_codebook_cap_and_gate' || batch === 'v20_gentle_anneal' || batch === 'v19_fixed_capacity' || batch === 'v18_codebook_ops_ablation' || batch === 'v17_custom_formations' || batch === 'v16_pymarl_baselines' || batch === 'v15_anneal_eval' || batch === 'v14_dyim_v3' ? '局数进度' : '步数进度')}：<strong>${arm.steps.toLocaleString()} / ${arm.target_steps.toLocaleString()}</strong></span>
          <span>${batch === 'v21_locked_pk' || batch === 'v28_scheme2_pk' ? '榜首均胜率' : 'All-9 胜率'}：<strong>${arm.all9_win_rate !== null ? `${arm.all9_win_rate.toFixed(2)}%` : '—'}</strong></span>
          <span>耗时：<strong>${arm.wall_seconds !== null ? `${arm.wall_seconds.toFixed(1)}s` : '—'}</strong></span>
        </div>
        ${arm.error ? `<pre class="dist-error-log">${esc(arm.error)}</pre>` : ''}
      </div>`;
  }

  function render() {
    if (!data) {
      section.innerHTML = `
        <section class="experiment-section experiment-distributed experiment-telemetry-top">
          ${renderTelemetryAndPolicyPanel()}
        </section>
        <section class="experiment-section experiment-distributed">
          <header class="experiment-panel-heading"><h3>本机 + 服务器双端实验进度实时汇总</h3></header>
          <p class="experiment-note">${esc(statusMessage || '正在读取本机与服务器任务队列…')}</p>
        </section>`;
      return;
    }

    const d = data;
    const { total, completed, running, blocked, queued } = d.counts;
    const activeHolds = d.gpu_holds.filter((h) => h.status === 'requested' || h.status === 'active');

    const allDeviceBuckets = groupArmsByDevice(d.arms);
    const matchesDeviceFilter = (a: DistributedArmItem): boolean => {
      if (filterHost === 'ALL') return true;
      if (filterHost === 'local') return a.host_id === 'local-win' || (a.host_id === null && a.direction === 'forward');
      if (filterHost === 'server') return a.direction === 'backward' || (a.host_id !== null && a.host_id !== 'local-win');
      if (filterHost === 'dev:gpu-all') return a.gpu !== null;
      if (filterHost === 'dev:cpu-all') return a.gpu === null && a.host_id !== null;
      if (filterHost === 'dev:queued') return a.gpu === null && a.host_id === null;
      return classifyArmDevice(a).filterToken === filterHost;
    };

    const filtered = d.arms.filter((a) => {
      if (filterTrack !== 'ALL' && a.track !== filterTrack) return false;
      if (filterState !== 'ALL' && a.state !== filterState) return false;
      if (filterScenario !== 'ALL' && a.scenario !== filterScenario) return false;
      if (!matchesDeviceFilter(a)) return false;
      return true;
    });

    const filteredDeviceBuckets = groupArmsByDevice(filtered);
    const tracks = [...new Set(d.arms.map((a) => a.track))];
    const selectedArm = d.arms.find((a) => a.arm_key === selectedArmKey)
      ?? filtered.find((a) => a.state === 'blocked' || a.state === 'running')
      ?? filtered[0];

    const renderCellButton = (arm: DistributedArmItem): string => {
      const devTag = arm.gpu !== null ? `GPU ${arm.gpu}` : arm.host_id ? `CPU (${arm.host_id})` : '等待未分配';
      return `
        <button
          type="button"
          class="dist-cell"
          data-dist-state="${arm.state}"
          data-arm-key="${esc(arm.arm_key)}"
          aria-current="${String(selectedArm?.arm_key === arm.arm_key)}"
          title="#${arm.queue_index + 1} ${esc(arm.arm_key)} · ${STATE_META[arm.state].label} · [${esc(devTag)}]${arm.all9_win_rate !== null ? ` · All-9=${arm.all9_win_rate}%` : ''}"
        ></button>`;
    };

    const fwdTotal = d.convergence.forward_completed_arms + d.convergence.forward_running_arms + d.convergence.forward_blocked_arms;
    const bwdTotal = d.convergence.backward_completed_arms + d.convergence.backward_running_arms + d.convergence.backward_blocked_arms;
    const fwdPct = total ? (fwdTotal / total) * 100 : 0;
    const bwdPct = total ? (bwdTotal / total) * 100 : 0;

    const heldGpuSet = new Set(activeHolds.filter((h) => h.server_id === d.config.server_id).map((h) => h.gpu_index));

    const driftSec = Math.max(0, Math.floor((Date.now() - fetchedAtMs) / 1000));
    const timing = d.timing;
    const liveElapsed = timing.status === 'running' ? timing.elapsed_seconds + driftSec : timing.elapsed_seconds;
    const liveRem = timing.status === 'running' && timing.estimated_remaining_seconds !== null
      ? Math.max(0, timing.estimated_remaining_seconds - driftSec)
      : timing.estimated_remaining_seconds;
    const etaHeadline = timing.status === 'completed'
      ? `已完成（${formatClockZh(timing.estimated_finish_at ?? timing.last_activity_at)}）`
      : timing.status === 'running'
        ? `${formatClockZh(timing.estimated_finish_at)}（剩余约 ${formatDurationZh(liveRem)}）`
        : timing.status === 'paused'
          ? `暂停中（续跑约需 ${formatDurationZh(liveRem)}）`
          : `未启动（预计约需 ${formatDurationZh(liveRem)}）`;
    const elapsedSub = timing.started_at
      ? `启动于 ${formatClockZh(timing.started_at)}${timing.status === 'completed' || timing.status === 'paused' ? ` · 末次更新 ${formatClockZh(timing.last_activity_at)}` : ' · 实时计时中'}${timing.cumulative_arm_seconds > 0 ? ` · 累计单核机时 ${formatDurationZh(timing.cumulative_arm_seconds)}` : ''}`
      : '尚未产生执行记录';

    section.innerHTML = `
      <section class="experiment-section experiment-distributed experiment-telemetry-top">
        ${renderTelemetryAndPolicyPanel()}
      </section>

      <section class="experiment-section experiment-distributed">
      <header class="experiment-panel-heading">
        <div>
          <h3>本机 + 服务器双端实验进度实时汇总</h3>
          <p class="experiment-note" style="margin:2px 0 0;">四色状态机：绿 = 正在跑 · 红 = 任务阻碍 · 蓝 = 已跑完 · 灰 = 等待队列 ｜ 支持本机正序与服务器倒序首尾汇合防重启丢失</p>
        </div>
        <div class="experiment-server-tools">
          <select class="dist-select" id="dist-batch-select" aria-label="选择实验批次">
            <option value="v29_ab_no_engage_full19" ${batch === 'v29_ab_no_engage_full19' ? 'selected' : ''}>v29 Pillar-1 原生 no-E (ab-no-engage) 全19场景补齐（${batch === 'v29_ab_no_engage_full19' ? total : 24} arms · Asym-6 全6图 + Sym-7 8m/25m × 3 种子）</option>
            <option value="v28_scheme2_pk" ${batch === 'v28_scheme2_pk' ? 'selected' : ''}>v28 方案2对称锁定冻结 PK：更新 6 场景 [P0 5×5 + P1 14×14]（${batch === 'v28_scheme2_pk' ? total : 36} 擂台 · 31,968 局 · CPU/GPU 自动调度）</option>
            <option value="v27_v23r_anneal_tail" ${batch === 'v27_v23r_anneal_tail' ? 'selected' : ''}>v27 v23r 欠训 3× 同规则 +4k 退火尾段补齐（${batch === 'v27_v23r_anneal_tail' ? total : 63} arms · 5m_vs_6m/10m_vs_11m/MMM2 × 7 算法 × 3 种子 · GPU 优先自动调度）</option>
            <option value="v26_baselines_fair_parity" ${batch === 'v26_baselines_fair_parity' ? 'selected' : ''}>v26 六基线同规模同种子公平对照批（${batch === 'v26_baselines_fair_parity' ? total : 180} arms · 6 基线 × 9 场景 · 72 扩规模2×/3× + 108 增种子1× · CPU 自动派发）</option>
            <option value="v25_dyim_targeted_scale" ${batch === 'v25_dyim_targeted_scale' ? 'selected' : ''}>v25 DyIM-v3 定向增种扩训批（${batch === 'v25_dyim_targeted_scale' ? total : 84} arms · 零架构改动 · 36 增种1× + 24 续训扩规模 + 24 重训扩规模 · CPU主跑+GPU自动接力）</option>
            <option value="v24_dyim_extra3seeds" ${batch === 'v24_dyim_extra3seeds' ? 'selected' : ''}>v24 DyIM-v3 全机制扩增 3 种子（${batch === 'v24_dyim_extra3seeds' ? total : 96} arms · 19 场景 × 种子 404/505/606 · v14+v15 同口径直并 · 5 欠训按 v23 3×）</option>
            <option value="v23_underbudget_resume_3x" ${batch === 'v23_underbudget_resume_3x' ? 'selected' : ''}>v23 欠训场景 3× 续训批：5m_vs_6m / 10m_vs_11m / MMM2 / 25m / 3s5z_vs_3s6z(bot)（${batch === 'v23_underbudget_resume_3x' ? total : 105} arms · 7 满配 × 3 种子 · 1×→3×）</option>
            <option value="v23_underbudget_scratch_3x" ${batch === 'v23_underbudget_scratch_3x' ? 'selected' : ''}>v23 欠训场景 3× 从头训练批：5m_vs_6m / 10m_vs_11m / MMM2 / 25m / 3s5z_vs_3s6z(bot)（${batch === 'v23_underbudget_scratch_3x' ? total : 105} arms · 7 满配 × 3 种子 · 0→3×）</option>
            <option value="v22_codebook_cap_and_gate" ${batch === 'v22_codebook_cap_and_gate' ? 'selected' : ''}>v22 码本上限放宽与预热门控对照：K_max∈{64,96} + 无预热门控（${batch === 'v22_codebook_cap_and_gate' ? total : 36} arms · CPU 自动派发）</option>
            <option value="v21_locked_pk" ${batch === 'v21_locked_pk' ? 'selected' : ''}>v21 双主线锁定冻结 PK：SMAC Sym-7 [P0 5×5 + P1 14×14] + MM-6 [P2 7×7]（${batch === 'v21_locked_pk' ? total : 60} 擂台 · 13 场景 · 44,856 局）</option>
            <option value="v20_gentle_anneal" ${batch === 'v20_gentle_anneal' ? 'selected' : ''}>v20 温和退火补测：T=0.40 四档温度全谱（${batch === 'v20_gentle_anneal' ? total : 15} arms · 本机/远端可管理）</option>
            <option value="v19_fixed_capacity" ${batch === 'v19_fixed_capacity' ? 'selected' : ''}>v19 固定码本容量扫频：K∈{16,32,48} 静态对照（${batch === 'v19_fixed_capacity' ? total : 18} arms · 本机/远端可管理）</option>
            <option value="v18_codebook_ops_ablation" ${batch === 'v18_codebook_ops_ablation' ? 'selected' : ''}>v18 动态码本单算子消融：Split / Merge / Prune（${batch === 'v18_codebook_ops_ablation' ? total : 30} arms · 本机/远端可管理）</option>
            <option value="v17_custom_formations" ${batch === 'v17_custom_formations' ? 'selected' : ''}>v17 先导验证 + 自定义镜像/随机站位：P0 51先导 → P1 432 [DyIM-egate/MAPPO/QMIX] → 剩≤5%解锁 P2 576（${batch === 'v17_custom_formations' ? total : 1059} arms · 34 场景）</option>
            <option value="v16_pymarl_baselines" ${batch === 'v16_pymarl_baselines' ? 'selected' : ''}>v16 PyMARL 多基准对比：VDN / IQL / QTRAN / COMA（${batch === 'v16_pymarl_baselines' ? total : 384} arms · 19 场景）</option>
            <option value="v15_anneal_eval" ${batch === 'v15_anneal_eval' ? 'selected' : ''}>v15 末段三层退火 + 每500局冻结评估（续训自 v14 · ${batch === 'v15_anneal_eval' ? total : 597} arms）</option>
            <option value="v14_dyim_v3" ${batch === 'v14_dyim_v3' ? 'selected' : ''}>v14 DyIM-v3 可微势力场 + 单元融合（Core + Ext · ${batch === 'v14_dyim_v3' ? total : 618} arms · 按局数）</option>
            <option value="v13_dyim_scale" ${batch === 'v13_dyim_scale' ? 'selected' : ''}>v13 DyIM-CHRL 大规模正式训练（10 种子 × 19 场景 + 消融 + PK · 1,920 arms）</option>
            <option value="v12_dyim_v2" ${batch === 'v12_dyim_v2' ? 'selected' : ''}>v12 DyIM-CHRL 路线B对照与PK（CPU 服务器 · 20 arms）</option>
            <option value="v11_40k_10seed" ${batch === 'v11_40k_10seed' ? 'selected' : ''}>v11 正式扩展（10 种子 × 40k 步 · 1,480 arms）</option>
            <option value="v10_all13" ${batch === 'v10_all13' ? 'selected' : ''}>v10 初版验证（3 种子 × 8k 步 · 444 arms）</option>
          </select>
          ${blocked > 0 ? `<button type="button" class="experiment-button dist-repair-btn" id="dist-repair-blocked-btn" ${busy ? 'disabled' : ''}>一键按报错修复并入队 (${blocked})</button>` : ''}
          ${isSyncableBatch(batch) ? `<button type="button" class="experiment-button experiment-primary" id="dist-sync-cpu-btn" ${busy || (skippedServers.has('gpu') && skippedServers.has('cpu')) ? 'disabled' : ''}>${
            skippedServers.has('gpu') && !skippedServers.has('cpu')
              ? '同步 CPU 进度（已避开 GPU）'
              : !skippedServers.has('gpu') && skippedServers.has('cpu')
                ? '同步 GPU 进度（已避开 CPU）'
                : skippedServers.has('gpu') && skippedServers.has('cpu')
                  ? '远端同步已屏蔽'
                  : (batch === 'v29_ab_no_engage_full19' || batch === 'v28_scheme2_pk' || batch === 'v27_v23r_anneal_tail' || batch === 'v26_baselines_fair_parity' || batch === 'v25_dyim_targeted_scale' || batch === 'v24_dyim_extra3seeds' || batch === 'v23_underbudget_resume_3x' || batch === 'v23_underbudget_scratch_3x' || batch === 'v22_codebook_cap_and_gate' || batch === 'v21_locked_pk' || batch === 'v20_gentle_anneal' || batch === 'v19_fixed_capacity' || batch === 'v18_codebook_ops_ablation' || batch === 'v17_custom_formations' || batch === 'v16_pymarl_baselines' || batch === 'v15_anneal_eval' || batch === 'v14_dyim_v3' ? '同步 GPU/CPU 进度' : '同步 CPU 进度')
          }</button>` : ''}
          <button type="button" class="experiment-button" id="dist-refresh-btn" ${busy ? 'disabled' : ''}>刷新进度</button>
          <a class="experiment-button" href="${isSyncableBatch(batch) ? '/experiment-panels/dyim-chrl-v2/' : '/experiment-panels/hrl-imcbs-state-encoding/?batch=sc2ba-migration-20261125&version=sc2ba-v10-all13-matrix-v1'}" target="_blank" rel="noopener">${isSyncableBatch(batch) ? '查看 DyIM-CHRL v2 面板 ↗' : '查看 v10/v11 曲线面板 ↗'}</a>
        </div>
      </header>

      ${statusMessage ? `<p class="experiment-message" data-error="${String(statusError)}">${esc(statusMessage)}</p>` : ''}

      <div class="dist-versions-strip" aria-label="全部实验版本耗时概览">
        ${(d.all_versions ?? []).map((v) => {
          const vDot = v.timing.status === 'running' ? 'running' : v.timing.status === 'completed' ? 'completed' : v.blocked > 0 ? 'blocked' : 'queued';
          const vElapsed = v.timing.status === 'running' ? v.timing.elapsed_seconds + driftSec : v.timing.elapsed_seconds;
          return `
            <button type="button" class="dist-ver-card" data-pick-batch="${esc(v.batch_id)}" aria-current="${String(batch === v.batch_id)}">
              <div class="dist-ver-head">
                <span class="dist-ver-title"><i class="dist-dot" data-dist-state="${vDot}"></i>${esc(v.short_label)}</span>
                <span class="dist-ver-progress">${v.completed}/${v.total}${v.running > 0 ? ` · ${v.running}跑` : ''}</span>
              </div>
              <div class="dist-ver-times">
                <span>已执行：<strong data-ver-elapsed="${esc(v.batch_id)}">${v.timing.status === 'not_started' ? '未启动' : formatDurationZh(vElapsed)}</strong></span>
                <span>预计跑完：<strong data-ver-eta="${esc(v.batch_id)}">${esc(formatVersionEtaShort(v.timing, driftSec))}</strong></span>
              </div>
            </button>`;
        }).join('')}
      </div>

      <div class="dist-timing-cards" aria-label="当前版本已执行时间与预计跑完时间">
        <div class="dist-timing-card">
          <span class="dist-timing-label">当前版本 · 已执行时间</span>
          <strong class="dist-timing-value" data-timing-status="${timing.status}" data-live-elapsed>${timing.status === 'not_started' ? '未启动' : formatDurationZh(liveElapsed)}</strong>
          <span class="dist-timing-sub">${esc(elapsedSub)}</span>
        </div>
        <div class="dist-timing-card">
          <span class="dist-timing-label">当前版本 · 预计跑完时间</span>
          <strong class="dist-timing-value" data-timing-status="${timing.status}" data-live-eta>${esc(etaHeadline)}</strong>
          <span class="dist-timing-sub">${esc(timing.basis)}</span>
        </div>
      </div>

      <div class="dist-kpis">
        <button type="button" class="dist-kpi" data-dist-state="running" data-pick-state="running" aria-pressed="${String(filterState === 'running')}">
          <span class="dist-kpi-label"><i class="dist-dot" data-dist-state="running"></i>正在跑（绿）</span>
          <strong>${running}</strong>
          <small>${pct(running, total)}</small>
        </button>
        <button type="button" class="dist-kpi" data-dist-state="blocked" data-pick-state="blocked" aria-pressed="${String(filterState === 'blocked')}">
          <span class="dist-kpi-label"><i class="dist-dot" data-dist-state="blocked"></i>任务阻碍（红）</span>
          <strong>${blocked}</strong>
          <small>${pct(blocked, total)}</small>
        </button>
        <button type="button" class="dist-kpi" data-dist-state="completed" data-pick-state="completed" aria-pressed="${String(filterState === 'completed')}">
          <span class="dist-kpi-label"><i class="dist-dot" data-dist-state="completed"></i>已跑完（蓝）</span>
          <strong>${completed}</strong>
          <small>${pct(completed, total)}</small>
        </button>
        <button type="button" class="dist-kpi" data-dist-state="queued" data-pick-state="queued" aria-pressed="${String(filterState === 'queued')}">
          <span class="dist-kpi-label"><i class="dist-dot" data-dist-state="queued"></i>等待队列（灰）</span>
          <strong>${queued}</strong>
          <small>${pct(queued, total)}</small>
        </button>
      </div>

      <div class="dist-bar-wrap" aria-label="四色总体进度条">
        <div class="dist-bar-seg" data-dist-state="completed" style="width:${pct(completed, total)}" title="已跑完（蓝）：${completed}/${total}"></div>
        <div class="dist-bar-seg" data-dist-state="running" style="width:${pct(running, total)}" title="正在跑（绿）：${running}/${total}"></div>
        <div class="dist-bar-seg" data-dist-state="blocked" style="width:${pct(blocked, total)}" title="任务阻碍（红）：${blocked}/${total}"></div>
        <div class="dist-bar-seg" data-dist-state="queued" style="width:${pct(queued, total)}" title="等待队列（灰）：${queued}/${total}"></div>
      </div>

      <div class="dist-convergence">
        <div class="dist-conv-row">
          <span><strong>本机正序 (0 → ${d.convergence.total_groups - 1})</strong>：完成 ${d.convergence.forward_completed_arms} · 运行 ${d.convergence.forward_running_arms} · 阻碍 ${d.convergence.forward_blocked_arms}</span>
          <span>未触及配对组：<strong>${d.convergence.untouched_groups} / ${d.convergence.total_groups}</strong></span>
          <span><strong>服务器倒序 (${d.convergence.total_groups - 1} → 0)</strong>：完成 ${d.convergence.backward_completed_arms} · 运行 ${d.convergence.backward_running_arms} · 阻碍 ${d.convergence.backward_blocked_arms}</span>
        </div>
        <div class="dist-conv-track">
          <div class="dist-conv-fwd" style="width:${Math.min(100, fwdPct).toFixed(2)}%" title="本机正序推进 ${fwdPct.toFixed(1)}%"></div>
          <div class="dist-conv-bwd" style="width:${Math.min(100, bwdPct).toFixed(2)}%" title="服务器倒序推进 ${bwdPct.toFixed(1)}%"></div>
        </div>
      </div>

      ${activeHolds.length ? `
        <div class="dist-holds-strip">
          <span class="dist-holds-title">当前已登记 GPU 预占（启动实验前自动释放交接）：</span>
          ${activeHolds.map((h) => `
            <span class="dist-hold-chip" data-hold-status="${h.status}">
              <strong>${esc(h.server_id.toUpperCase())} GPU ${h.gpu_index}</strong>
              <small>${h.status === 'active' ? `已占位 PID ${h.remote_pid}` : '已登记待远端执行'} · 剩余 ${h.remaining_min}m</small>
              <button type="button" class="experiment-button" data-copy-hold="${esc(h.hold_command)}">复制占位命令</button>
              <button type="button" class="experiment-button" data-release-hold="${esc(h.server_id)}:${h.gpu_index}" ${busy ? 'disabled' : ''}>取消占用</button>
            </span>`).join('')}
        </div>` : ''}

      ${batch === 'v17_custom_formations' ? (() => {
        const p0Arms = d.arms.filter((a) => a.track.startsWith('v17-P0-'));
        const p1Arms = d.arms.filter((a) => a.track.startsWith('v17-P1-'));
        const p2Arms = d.arms.filter((a) => a.track.startsWith('v17-P2-'));
        const p0Done = p0Arms.filter((a) => a.state === 'completed').length;
        const p0Run = p0Arms.filter((a) => a.state === 'running').length;
        const p1Done = p1Arms.filter((a) => a.state === 'completed').length;
        const p1Run = p1Arms.filter((a) => a.state === 'running').length;
        const p2Done = p2Arms.filter((a) => a.state === 'completed').length;
        const p2Run = p2Arms.filter((a) => a.state === 'running').length;
        const p01Total = p0Arms.length + p1Arms.length;
        const p01Done = p0Done + p1Done;
        const p01Rem = Math.max(0, p01Total - p01Done);
        const unlockThresh = Math.floor(p01Total * 0.05 + 1e-9);
        const p2Unlocked = p01Total === 0 || p01Rem <= unlockThresh;
        const remPct = p01Total > 0 ? ((p01Rem / p01Total) * 100).toFixed(1) : '0.0';
        return `
      <div class="dist-timing-cards dist-tier-cards" aria-label="v17 三级队列优先派发与 5% 门控">
        <div class="dist-timing-card">
          <span class="dist-timing-label">Tier P0 · 先导验证与新实验（绝对最先跑）</span>
          <strong class="dist-timing-value">${p0Done} / ${p0Arms.length}${p0Run > 0 ? ` · ${p0Run} 跑` : ''}</strong>
          <span class="dist-timing-sub">v17-P0-ZeroAnneal (18 · 续v15退火至0) · EgateSMAC (15 · 兵种自适应门控) · UnderBudget (18 · 高难图扩容)</span>
        </div>
        <div class="dist-timing-card">
          <span class="dist-timing-label">Tier P1 · 24 自定义镜像/随机站位核心组</span>
          <strong class="dist-timing-value">${p1Done} / ${p1Arms.length}${p1Run > 0 ? ` · ${p1Run} 跑` : ''}</strong>
          <span class="dist-timing-sub">DyIM-egate / R-MAPPO / QMIX × 3 种子 · rand/tight/surr 成对精确镜像 + 自适应 0 探索退火</span>
        </div>
        <div class="dist-timing-card">
          <span class="dist-timing-label">Tier P2 · 其余基线（5% 自动解锁门控）</span>
          <strong class="dist-timing-value" data-timing-status="${p2Unlocked ? 'running' : 'not_started'}">${p2Unlocked ? '已解锁' : '待解锁'} · ${p2Done} / ${p2Arms.length}${p2Run > 0 ? ` · ${p2Run} 跑` : ''}</strong>
          <span class="dist-timing-sub">VDN / IQL / QTRAN / COMA · P0+P1 剩余 ${p01Rem}/${p01Total} (${remPct}%，降至 ≤${unlockThresh} 臂 / 5% 自动解锁)</span>
        </div>
      </div>`;
      })() : ''}

      <div class="dist-scenarios">
        ${d.scenarios.map((s) => `
          <button type="button" class="dist-scen-card" data-pick-scen="${esc(s.scenario)}" aria-pressed="${String(filterScenario === s.scenario)}">
            <div class="dist-scen-head">
              <strong>${esc(s.scenario)}</strong>
              <small>${s.completed}/${s.total}</small>
            </div>
            <div class="dist-mini-bar">
              <span data-dist-state="completed" style="width:${pct(s.completed, s.total)}"></span>
              <span data-dist-state="running" style="width:${pct(s.running, s.total)}"></span>
              <span data-dist-state="blocked" style="width:${pct(s.blocked, s.total)}"></span>
              <span data-dist-state="queued" style="width:${pct(s.queued, s.total)}"></span>
            </div>
          </button>`).join('')}
      </div>

      <div class="dist-filters">
        <div class="dist-view-switch" role="group" aria-label="实验矩阵视图切换">
          <button type="button" class="dist-view-btn" data-matrix-view="device" aria-pressed="${String(matrixView === 'device')}">按 GPU / CPU 分组</button>
          <button type="button" class="dist-view-btn" data-matrix-view="flat" aria-pressed="${String(matrixView === 'flat')}">平铺队列矩阵</button>
        </div>
        <select class="dist-select" id="dist-track-filter" aria-label="按实验轨道筛选">
          <option value="ALL" ${filterTrack === 'ALL' ? 'selected' : ''}>全部轨道 (${tracks.join(' + ')})</option>
          ${tracks.map((t) => `<option value="${esc(t)}" ${filterTrack === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <select class="dist-select" id="dist-scen-filter" aria-label="按场景筛选">
          <option value="ALL" ${filterScenario === 'ALL' ? 'selected' : ''}>全部 ${d.scenarios.length} 场景</option>
          ${d.scenarios.map((s) => `<option value="${esc(s.scenario)}" ${filterScenario === s.scenario ? 'selected' : ''}>${esc(s.scenario)} (${s.completed}/${s.total})</option>`).join('')}
        </select>
        <select class="dist-select" id="dist-host-filter" aria-label="按设备/执行端筛选">
          <option value="ALL" ${filterHost === 'ALL' ? 'selected' : ''}>全部设备（本机 + 服务器）</option>
          <option value="dev:gpu-all" ${filterHost === 'dev:gpu-all' ? 'selected' : ''}>仅 GPU（全部卡）</option>
          <option value="dev:cpu-all" ${filterHost === 'dev:cpu-all' ? 'selected' : ''}>仅 CPU（全部节点）</option>
          <option value="dev:queued" ${filterHost === 'dev:queued' ? 'selected' : ''}>仅等待队列（未分配）</option>
          ${allDeviceBuckets
            .filter((b) => b.kind !== 'queued')
            .map((b) => `<option value="${esc(b.filterToken)}" ${filterHost === b.filterToken ? 'selected' : ''}>${esc(b.badge)} · ${esc(b.subtitle)} (${b.arms.length})</option>`)
            .join('')}
          <option value="local" ${filterHost === 'local' ? 'selected' : ''}>仅看本机正序</option>
          <option value="server" ${filterHost === 'server' ? 'selected' : ''}>仅看服务器倒序</option>
        </select>
        ${filterState !== 'ALL' || filterScenario !== 'ALL' || filterTrack !== 'ALL' || filterHost !== 'ALL'
          ? '<button type="button" class="experiment-button" id="dist-clear-filters">重置筛选</button>'
          : ''}
        <span class="dist-count-note">当前展示 <strong>${filtered.length}</strong> / ${total} arms（每格 = 1 个 scenario × regime × method × seed）</span>
      </div>

      ${matrixView === 'device' ? `
        <div class="dist-device-groups" role="region" aria-label="按 GPU 卡与 CPU 分组的实验任务矩阵">
          ${filteredDeviceBuckets.length ? filteredDeviceBuckets.map((g) => {
            const gTotal = g.arms.length;
            const focused = filterHost === g.filterToken;
            return `
              <section class="dist-device-card" data-device-kind="${g.kind}">
                <header class="dist-device-head">
                  <div class="dist-device-id">
                    <span class="dist-device-badge" data-device-kind="${g.kind}">${esc(g.badge)}</span>
                    <strong>${esc(g.title)}</strong>
                    <small class="dist-device-sub">${esc(g.subtitle)}</small>
                  </div>
                  <div class="dist-device-stats">
                    ${g.counts.running > 0 ? `<span class="dist-stat-chip" data-dist-state="running"><i class="dist-dot" data-dist-state="running"></i>运行 ${g.counts.running}</span>` : ''}
                    ${g.counts.blocked > 0 ? `<span class="dist-stat-chip" data-dist-state="blocked"><i class="dist-dot" data-dist-state="blocked"></i>阻碍 ${g.counts.blocked}</span>` : ''}
                    ${g.counts.completed > 0 ? `<span class="dist-stat-chip" data-dist-state="completed"><i class="dist-dot" data-dist-state="completed"></i>完成 ${g.counts.completed}</span>` : ''}
                    ${g.counts.queued > 0 ? `<span class="dist-stat-chip" data-dist-state="queued"><i class="dist-dot" data-dist-state="queued"></i>等待 ${g.counts.queued}</span>` : ''}
                    <span class="dist-device-total">共 ${gTotal}</span>
                    <button type="button" class="experiment-button dist-device-focus" data-focus-device="${esc(g.filterToken)}" aria-pressed="${String(focused)}">${focused ? '显示全部设备' : '仅看此组'}</button>
                  </div>
                </header>
                <div class="dist-mini-bar">
                  <span data-dist-state="completed" style="width:${pct(g.counts.completed, gTotal)}"></span>
                  <span data-dist-state="running" style="width:${pct(g.counts.running, gTotal)}"></span>
                  <span data-dist-state="blocked" style="width:${pct(g.counts.blocked, gTotal)}"></span>
                  <span data-dist-state="queued" style="width:${pct(g.counts.queued, gTotal)}"></span>
                </div>
                <div class="dist-matrix dist-matrix-group" role="list" aria-label="${esc(g.title)} 任务点阵">
                  ${g.arms.map(renderCellButton).join('')}
                </div>
              </section>`;
          }).join('') : '<p class="dist-hint">当前筛选条件下无匹配实验任务。</p>'}
        </div>
      ` : `
        <div class="dist-matrix" role="list" aria-label="四色实验任务点阵">
          ${filtered.map(renderCellButton).join('')}
        </div>
      `}

      ${renderInspector(selectedArm)}

      <details class="dist-config-box" ${configOpen ? 'open' : ''}>
        <summary>多卡并行配置、首尾倒置队列派发与 Codex 启动命令（点击展开）</summary>
        <form id="dist-config-form" class="dist-config-form">
          <div class="dist-config-grid">
            <label>本机正序并发 Workers (Windows)
              <input type="number" name="local_workers" min="1" max="24" value="${d.config.local_workers}" />
            </label>
            <label>远端 GPU 服务器 ID
              <input type="text" name="server_id" value="${esc(d.config.server_id)}" pattern="[a-z0-9][a-z0-9\\-]{0,39}" />
            </label>
            <label>GPU 服务器并发 Workers
              <input type="number" name="server_workers" min="1" max="64" value="${d.config.server_workers}" />
            </label>
            <label>CPU 服务器并发 Workers
              <input type="number" name="cpu_workers" min="1" max="96" value="${d.config.cpu_workers}" />
            </label>
          </div>
          <div class="dist-gpu-picker">
            <span>选择并行 GPU 卡号（多选）：</span>
            ${[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => `
              <label class="dist-gpu-check">
                <input type="checkbox" name="server_gpus" value="${idx}" ${d.config.server_gpus.includes(idx) ? 'checked' : ''} />
                GPU ${idx}${heldGpuSet.has(idx) ? ' [已预占]' : ''}
              </label>`).join('')}
          </div>
          <div class="dist-config-checks">
            <label><input type="checkbox" name="auto_release_holds" ${d.config.auto_release_holds ? 'checked' : ''} /> 正式启动实验前自动执行 <code>gpu_hold.py release</code> 释放预占卡并接管</label>
            <label><input type="checkbox" name="enable_cpu_server" ${d.config.enable_cpu_server ? 'checked' : ''} /> 同步启用 CPU 服务器纯 CPU 多路倒序加速</label>
            <button type="submit" class="experiment-button experiment-primary" ${busy ? 'disabled' : ''}>保存双端派发配置</button>
          </div>
        </form>
        <div class="dist-cmd-list">
          <div class="dist-cmd-item">
            <div class="dist-cmd-head"><strong>1. 初始化 ${esc(d.batch_id)} 有序清单（${d.counts.total} arms / ${d.convergence.total_groups} 配对组）</strong><button type="button" class="experiment-button" data-copy-cmd="init_manifest">复制</button></div>
            <code>${esc(d.commands.init_manifest)}</code>
          </div>
          <div class="dist-cmd-item">
            <div class="dist-cmd-head"><strong>2. 本机 Windows 正序启动（0 → 尾，防服务器重启完整兜底）</strong><button type="button" class="experiment-button" data-copy-cmd="local_forward">复制</button></div>
            <code>${esc(d.commands.local_forward)}</code>
          </div>
          <div class="dist-cmd-item">
            <div class="dist-cmd-head"><strong>3. GPU 服务器多卡倒序启动（尾 → 0，启动前自动释放预占）</strong><button type="button" class="experiment-button" data-copy-cmd="server_backward">复制</button></div>
            <code>${esc(d.commands.server_backward)}</code>
          </div>
          ${d.config.enable_cpu_server ? `
            <div class="dist-cmd-item">
              <div class="dist-cmd-head"><strong>4. CPU 服务器纯 CPU 多路倒序启动</strong><button type="button" class="experiment-button" data-copy-cmd="cpu_backward">复制</button></div>
              <code>${esc(d.commands.cpu_backward)}</code>
            </div>` : ''}
        </div>
      </details>
      </section>
    `;

    // Wire events
    section.querySelectorAll<HTMLButtonElement>('[data-pick-batch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.pickBatch as DistributedBatchId;
        if (!next || next === batch) return;
        filterTrack = 'ALL';
        filterState = 'ALL';
        filterScenario = 'ALL';
        filterHost = 'ALL';
        selectedArmKey = '';
        void refresh(next);
      });
    });
    section.querySelector<HTMLSelectElement>('#dist-batch-select')?.addEventListener('change', (ev) => {
      const next = (ev.target as HTMLSelectElement).value as DistributedBatchId;
      filterTrack = 'ALL';
      filterState = 'ALL';
      filterScenario = 'ALL';
      filterHost = 'ALL';
      selectedArmKey = '';
      void refresh(next);
    });
    section.querySelector('#dist-refresh-btn')?.addEventListener('click', () => {
      if (!teleLoading) void loadTelemetry(teleServer, 'manual', true);
      void syncRemoteAndRefresh(batch, false);
    });
    section.querySelector('#dist-repair-blocked-btn')?.addEventListener('click', () => void repairBlockedAll());
    section.querySelectorAll<HTMLButtonElement>('[data-matrix-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextView = btn.dataset.matrixView as MatrixViewMode;
        if (nextView !== 'flat' && nextView !== 'device') return;
        if (matrixView === nextView) return;
        matrixView = nextView;
        saveMatrixViewMode(nextView);
        render();
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-focus-device]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tok = btn.dataset.focusDevice || 'ALL';
        filterHost = filterHost === tok ? 'ALL' : tok;
        render();
      });
    });
    section.querySelector('#dist-sync-cpu-btn')?.addEventListener('click', () => {
      if (!teleLoading) void loadTelemetry(teleServer, 'manual', true);
      void syncRemoteAndRefresh(batch, false);
    });
    section.querySelectorAll<HTMLButtonElement>('[data-pick-state]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.pickState as DistributedArmState;
        filterState = filterState === st ? 'ALL' : st;
        render();
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-pick-scen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = btn.dataset.pickScen || 'ALL';
        filterScenario = filterScenario === sc ? 'ALL' : sc;
        render();
      });
    });
    section.querySelector<HTMLSelectElement>('#dist-track-filter')?.addEventListener('change', (ev) => {
      filterTrack = (ev.target as HTMLSelectElement).value;
      render();
    });
    section.querySelector<HTMLSelectElement>('#dist-scen-filter')?.addEventListener('change', (ev) => {
      filterScenario = (ev.target as HTMLSelectElement).value;
      render();
    });
    section.querySelector<HTMLSelectElement>('#dist-host-filter')?.addEventListener('change', (ev) => {
      filterHost = (ev.target as HTMLSelectElement).value;
      render();
    });
    section.querySelector('#dist-clear-filters')?.addEventListener('click', () => {
      filterTrack = 'ALL';
      filterState = 'ALL';
      filterScenario = 'ALL';
      filterHost = 'ALL';
      render();
    });
    section.querySelectorAll<HTMLButtonElement>('.dist-cell').forEach((cell) => {
      cell.addEventListener('click', () => {
        selectedArmKey = cell.dataset.armKey || '';
        render();
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-retry-arm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.retryArm;
        if (k) void retryArm(k);
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-release-hold]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [sid, g] = (btn.dataset.releaseHold || '').split(':');
        if (sid && g !== undefined) void releaseGpu(sid, Number(g));
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-copy-hold]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.dataset.copyHold || '';
        if (cmd) void copyCmd(cmd, '远端 GPU 预占命令');
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-copy-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.copyCmd as keyof DistributedBoardPayload['commands'];
        const cmd = d.commands[key];
        if (cmd) void copyCmd(cmd, key);
      });
    });
    const detailsEl = section.querySelector<HTMLDetailsElement>('.dist-config-box');
    detailsEl?.addEventListener('toggle', () => {
      configOpen = detailsEl.open;
    });
    const teleDetailsEl = section.querySelector<HTMLDetailsElement>('#v15-live-telemetry');
    teleDetailsEl?.addEventListener('toggle', () => {
      teleOpen = teleDetailsEl.open;
    });
    const perfDetailsEl = section.querySelector<HTMLDetailsElement>('#perf-monitor-panel');
    perfDetailsEl?.addEventListener('toggle', () => {
      perfOpen = perfDetailsEl.open;
    });
    section.querySelectorAll<HTMLButtonElement>('[data-perf-channel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextCh = (btn.dataset.perfChannel || 'overview') as PerfChannelId;
        if (nextCh === perfChannel) return;
        perfChannel = nextCh;
        render();
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-perf-hours]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const h = Number(btn.dataset.perfHours);
        if (!Number.isFinite(h) || h === perfHours) return;
        void loadPerfHistoryOnly(h);
      });
    });
    bindPerfMonitorHover(section);
    section.querySelectorAll<HTMLButtonElement>('[data-tele-srv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.teleSrv;
        const srv: 'gpu' | 'cpu' | 'local' = raw === 'local' ? 'local' : raw === 'cpu' ? 'cpu' : 'gpu';
        if (srv !== teleServer || !telemetry) void loadTelemetry(srv, 'manual');
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-stop-local-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sess = btn.dataset.stopLocalSession || '';
        if (!sess || busy) return;
        busy = true;
        statusError = false;
        statusMessage = `正在停止本机会话 ${sess}…`;
        render();
        try {
          const res = await apiPost({ action: 'local-stop-session', session: sess });
          if (res.telemetry) telemetry = res.telemetry as ServerLiveTelemetry;
          if (res.perf_history) perfHistory = res.perf_history as ServerPerfHistoryPayload;
          statusMessage = `已停止本机会话：${String(res.stopped ?? sess)}。`;
        } catch (err) {
          statusError = true;
          statusMessage = err instanceof Error ? err.message : '停止本机会话失败。';
        } finally {
          busy = false;
          if (!signal.aborted) render();
        }
      });
    });
    section.querySelector('#tele-refresh-btn')?.addEventListener('click', () => {
      if (!teleLoading) void loadTelemetry(teleServer, 'manual');
    });
    section.querySelectorAll<HTMLButtonElement>('[data-quick-dispatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.quickDispatch || '';
        if (!target) return;
        const inputEl = section.querySelector<HTMLInputElement>(`[data-card-count="${target}"]`);
        const countVal = Number(inputEl?.value ?? 4);
        selectedTargets = new Set([target]);
        manualCount = Number.isFinite(countVal) && countVal > 0 ? Math.round(countVal) : 4;
        void dispatchSelectedCards([target], manualCount, dispatchBatch);
      });
    });
    section.querySelector<HTMLSelectElement>('#global-dispatch-batch')?.addEventListener('change', (ev) => {
      const nextB = (ev.target as HTMLSelectElement).value as DistributedBatchId;
      dispatchBatch = nextB;
      if (batch !== nextB) {
        filterTrack = 'ALL';
        filterState = 'ALL';
        filterScenario = 'ALL';
        filterHost = 'ALL';
        selectedArmKey = '';
        void refresh(nextB);
      } else {
        render();
      }
    });
    section.querySelector<HTMLInputElement>('#global-dispatch-count')?.addEventListener('change', (ev) => {
      const val = Number((ev.target as HTMLInputElement).value);
      if (Number.isFinite(val) && val > 0) {
        manualCount = Math.max(1, Math.min(400, Math.round(val)));
        render();
      }
    });
    section.querySelectorAll<HTMLButtonElement>('[data-preset-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.presetCount);
        if (Number.isFinite(n) && n > 0) {
          manualCount = n;
          render();
        }
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-pick-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tok = btn.dataset.pickTarget || '';
        if (!tok) return;
        if (tok === 'cpu-server') {
          selectedTargets = new Set(['cpu-server']);
        } else if (tok === 'cpu') {
          selectedTargets = new Set(['cpu']);
        } else {
          selectedTargets.delete('cpu-server');
          selectedTargets.delete('cpu');
          if (selectedTargets.has(tok) && selectedTargets.size > 1) {
            selectedTargets.delete(tok);
          } else {
            selectedTargets.add(tok);
          }
        }
        render();
      });
    });
    section.querySelector<HTMLFormElement>('#global-manual-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const form = ev.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      const chosenBatch = (fd.get('batch_id') as DistributedBatchId) || dispatchBatch;
      dispatchBatch = chosenBatch;
      manualCount = Math.max(1, Math.min(400, Math.round(Number(fd.get('count') ?? manualCount) || manualCount)));
      void dispatchSelectedCards([...selectedTargets], manualCount, chosenBatch);
    });
    section.querySelectorAll<HTMLButtonElement>('[data-stage-relay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gIdx = Number(btn.dataset.stageRelay);
        if (!Number.isInteger(gIdx) || busy) return;
        busy = true;
        statusError = false;
        statusMessage = `正在向本人独享 GPU ${gIdx} 预派发 1 路 ${dispatchBatch} 零算力接力任务…`;
        render();
        try {
          const res = await apiPost({ action: 'gpu-relay-stage', batch_id: dispatchBatch, gpu_index: gIdx, count: 1 });
          if (res.telemetry) telemetry = res.telemetry as ServerLiveTelemetry;
          if (res.perf_history) perfHistory = res.perf_history as ServerPerfHistoryPayload;
          if (res.policy) v15Policy = res.policy as V15DispatchPolicy;
          if (Array.isArray(res.recent_decisions)) v15Decisions = res.recent_decisions as V15SchedulerDecision[];
          const staged = Array.isArray(res.staged) ? (res.staged as { arm_key?: string }[]) : [];
          statusError = false;
          statusMessage = `已在 GPU ${gIdx} 预派发接力任务 ${staged[0]?.arm_key ?? ''}（0 算力 / 0 显存待命，当前任务跑完即自动接棒）。`;
        } catch (err) {
          statusError = true;
          statusMessage = err instanceof Error ? err.message : '预派发接力任务失败。';
        } finally {
          busy = false;
          if (!signal.aborted) render();
        }
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-cancel-relay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rid = btn.dataset.cancelRelay || '';
        if (!rid || busy) return;
        busy = true;
        try {
          const res = await apiPost({ action: 'gpu-relay-cancel', id: rid });
          if (res.telemetry) telemetry = res.telemetry as ServerLiveTelemetry;
          if (res.perf_history) perfHistory = res.perf_history as ServerPerfHistoryPayload;
          statusError = false;
          statusMessage = '已取消该接力预派发任务，臂已释放回待跑队列。';
        } catch (err) {
          statusError = true;
          statusMessage = err instanceof Error ? err.message : '取消接力任务失败。';
        } finally {
          busy = false;
          if (!signal.aborted) render();
        }
      });
    });
    section.querySelectorAll<HTMLButtonElement>('[data-global-toggle-gpu]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gIdx = Number(btn.dataset.globalToggleGpu);
        if (!Number.isInteger(gIdx) || !v15Policy) return;
        const blocked = new Set(v15Policy.blocked_gpus);
        const allowed = new Set(v15Policy.allowed_gpus);
        let note: string;
        if (blocked.has(gIdx) || !allowed.has(gIdx)) {
          blocked.delete(gIdx);
          allowed.add(gIdx);
          note = `恢复 GPU ${gIdx}`;
        } else {
          blocked.add(gIdx);
          note = `排除 GPU ${gIdx}`;
        }
        void saveGlobalAutoPolicy({
          allowed_gpus: [...allowed].sort((a, b) => a - b),
          blocked_gpus: [...blocked].sort((a, b) => a - b),
        }, note, false);
      });
    });
    section.querySelector('#global-pause-auto-btn')?.addEventListener('click', () => {
      void saveGlobalAutoPolicy({ mode: 'paused' }, '暂停自动派发', false);
    });
    section.querySelector<HTMLFormElement>('#global-policy-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const form = ev.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      const smartShare = fd.has('smart_share');
      const relayEnabled = fd.has('relay_enabled');
      const perGpuCap = Math.max(1, Math.min(8, Math.round(Number(fd.get('max_workers_per_gpu') ?? 8) || 8)));
      const utilLim = Math.max(30, Math.min(95, Math.round(Number(fd.get('max_gpu_util_pct') ?? 80) || 80)));
      const rampSec = Math.max(5, Math.min(180, Math.round(Number(fd.get('ramp_step_interval_s') ?? 25) || 25)));
      void saveGlobalAutoPolicy({
        mode: 'auto',
        active_batch: dispatchBatch,
        prefer_own_cards: false,
        max_workers_per_gpu: perGpuCap,
        max_gpu_util_pct: utilLim,
        util_window_minutes: 5,
        ramp_step_interval_s: rampSec,
        max_total_gpu_workers: Math.max(1, Math.min(64, Math.round(Number(fd.get('max_total_gpu_workers') ?? 64) || 64))),
        allow_shared_other_user_gpus: smartShare,
        relay_enabled: relayEnabled,
        relay_trigger_progress_pct: 85,
        qmix_on_cpu: smartShare,
        cpu_fallback_enabled: false,
      }, `${dispatchBatch.split('_')[0]} 自动派发 (上限${perGpuCap}/卡·5分<${utilLim}%)`, true);
    });
    section.querySelector<HTMLFormElement>('#dist-config-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const form = ev.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      const selectedGpus = fd.getAll('server_gpus').map((v) => Number(v)).filter(Number.isInteger);
      busy = true;
      try {
        const res = await apiPost({
          action: 'distributed-config',
          batch_id: batch,
          local_workers: Number(fd.get('local_workers')),
          server_id: String(fd.get('server_id') ?? 'gpu'),
          server_gpus: selectedGpus,
          server_workers: Number(fd.get('server_workers')),
          cpu_workers: Number(fd.get('cpu_workers')),
          auto_release_holds: fd.has('auto_release_holds'),
          enable_cpu_server: fd.has('enable_cpu_server'),
        });
        if (res.distributed) {
          data = res.distributed as DistributedBoardPayload;
          holds = data.gpu_holds;
          onHoldsChange(holds);
        }
        configOpen = true;
        statusError = false;
        statusMessage = '已保存双端多卡派发配置并同步刷新下方启动命令。';
      } catch (err) {
        statusError = true;
        statusMessage = err instanceof Error ? err.message : '保存配置失败。';
      } finally {
        busy = false;
        if (!signal.aborted) render();
      }
    });
  }

  function tickLiveClocks() {
    if (!data || signal.aborted) return;
    const driftSec = Math.max(0, Math.floor((Date.now() - fetchedAtMs) / 1000));
    if (data.timing.status === 'running') {
      const el = section.querySelector<HTMLElement>('[data-live-elapsed]');
      if (el) el.textContent = formatDurationZh(data.timing.elapsed_seconds + driftSec);
      const etaEl = section.querySelector<HTMLElement>('[data-live-eta]');
      if (etaEl && data.timing.estimated_remaining_seconds !== null) {
        const rem = Math.max(0, data.timing.estimated_remaining_seconds - driftSec);
        etaEl.textContent = `${formatClockZh(data.timing.estimated_finish_at)}（剩余约 ${formatDurationZh(rem)}）`;
      }
    }
    for (const v of data.all_versions ?? []) {
      if (v.timing.status !== 'running') continue;
      const vel = section.querySelector<HTMLElement>(`[data-ver-elapsed="${v.batch_id}"]`);
      if (vel) vel.textContent = formatDurationZh(v.timing.elapsed_seconds + driftSec);
      const veta = section.querySelector<HTMLElement>(`[data-ver-eta="${v.batch_id}"]`);
      if (veta) veta.textContent = formatVersionEtaShort(v.timing, driftSec);
    }
  }

  const clockTimer = window.setInterval(tickLiveClocks, 10_000);
  signal.addEventListener('abort', () => window.clearInterval(clockTimer), { once: true });

  void refresh();

  return {
    view: section,
    refresh,
    getHolds: () => holds,
    holdGpu,
    releaseGpu,
    syncSkippedServers,
    syncRefreshPolicy,
    destroy: () => {
      window.clearInterval(clockTimer);
      section.remove();
    },
  };
}
