import type {
  DistributedArmItem,
  DistributedArmState,
  DistributedBatchId,
  DistributedBoardPayload,
  GpuHoldRecord,
} from './experiment-distributed-store';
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

export interface DistributedBoardHandle {
  view: HTMLElement;
  refresh: (batch?: DistributedBatchId) => Promise<void>;
  getHolds: () => GpuHoldRecord[];
  holdGpu: (serverId: string, gpuIndex: number, ttlMin?: number, note?: string) => Promise<void>;
  releaseGpu: (serverId: string, gpuIndex: number) => Promise<void>;
  destroy: () => void;
}

export function createDistributedBoard(
  signal: AbortSignal,
  onHoldsChange: (holds: GpuHoldRecord[]) => void,
): DistributedBoardHandle {
  const section = element('section', 'experiment-section experiment-distributed');
  section.lang = 'zh-CN';

  let batch: DistributedBatchId = 'v11_40k_10seed';
  let data: DistributedBoardPayload | null = null;
  let holds: GpuHoldRecord[] = [];
  let filterTrack = 'ALL';
  let filterState: 'ALL' | DistributedArmState = 'ALL';
  let filterScenario = 'ALL';
  let filterHost = 'ALL';
  let selectedArmKey = '';
  let configOpen = false;
  let busy = false;
  let statusMessage = '';
  let statusError = false;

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
    if (nextBatch) batch = nextBatch;
    try {
      const payload = await apiGet(batch);
      if (signal.aborted) return;
      data = payload;
      holds = payload.gpu_holds;
      onHoldsChange(holds);
      render();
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
          <span>步数进度：<strong>${arm.steps.toLocaleString()} / ${arm.target_steps.toLocaleString()}</strong></span>
          <span>All-9 胜率：<strong>${arm.all9_win_rate !== null ? `${arm.all9_win_rate.toFixed(2)}%` : '—'}</strong></span>
          <span>耗时：<strong>${arm.wall_seconds !== null ? `${arm.wall_seconds.toFixed(1)}s` : '—'}</strong></span>
        </div>
        ${arm.error ? `<pre class="dist-error-log">${esc(arm.error)}</pre>` : ''}
      </div>`;
  }

  function render() {
    if (!data) {
      section.innerHTML = `
        <header class="experiment-panel-heading"><h3>双端实验进度汇总（四色状态看板）</h3></header>
        <p class="experiment-note">${esc(statusMessage || '正在读取本机与服务器任务队列…')}</p>`;
      return;
    }

    const d = data;
    const { total, completed, running, blocked, queued } = d.counts;
    const activeHolds = d.gpu_holds.filter((h) => h.status === 'requested' || h.status === 'active');

    const filtered = d.arms.filter((a) => {
      if (filterTrack !== 'ALL' && a.track !== filterTrack) return false;
      if (filterState !== 'ALL' && a.state !== filterState) return false;
      if (filterScenario !== 'ALL' && a.scenario !== filterScenario) return false;
      if (filterHost === 'local' && a.direction !== 'forward' && a.host_id !== 'local-win') return false;
      if (filterHost === 'server' && a.direction !== 'backward') return false;
      return true;
    });

    const tracks = [...new Set(d.arms.map((a) => a.track))];
    const selectedArm = d.arms.find((a) => a.arm_key === selectedArmKey)
      ?? filtered.find((a) => a.state === 'blocked' || a.state === 'running')
      ?? filtered[0];

    const fwdTotal = d.convergence.forward_completed_arms + d.convergence.forward_running_arms + d.convergence.forward_blocked_arms;
    const bwdTotal = d.convergence.backward_completed_arms + d.convergence.backward_running_arms + d.convergence.backward_blocked_arms;
    const fwdPct = total ? (fwdTotal / total) * 100 : 0;
    const bwdPct = total ? (bwdTotal / total) * 100 : 0;

    const heldGpuSet = new Set(activeHolds.filter((h) => h.server_id === d.config.server_id).map((h) => h.gpu_index));

    section.innerHTML = `
      <header class="experiment-panel-heading">
        <div>
          <h3>本机 + 服务器双端实验进度实时汇总</h3>
          <p class="experiment-note" style="margin:2px 0 0;">四色状态机：绿 = 正在跑 · 红 = 任务阻碍 · 蓝 = 已跑完 · 灰 = 等待队列 ｜ 支持本机正序与服务器倒序首尾汇合防重启丢失</p>
        </div>
        <div class="experiment-server-tools">
          <select class="dist-select" id="dist-batch-select" aria-label="选择实验批次">
            <option value="v11_40k_10seed" ${batch === 'v11_40k_10seed' ? 'selected' : ''}>v11 正式扩展（10 种子 × 40k 步 · 1,480 arms）</option>
            <option value="v10_all13" ${batch === 'v10_all13' ? 'selected' : ''}>v10 初版验证（3 种子 × 8k 步 · 444 arms）</option>
          </select>
          <button type="button" class="experiment-button" id="dist-refresh-btn" ${busy ? 'disabled' : ''}>刷新进度</button>
          <a class="experiment-button" href="/experiment-panels/hrl-imcbs-state-encoding/?batch=sc2ba-migration-20261125&version=sc2ba-v10-all13-matrix-v1" target="_blank" rel="noopener">查看 v10/v11 曲线面板 ↗</a>
        </div>
      </header>

      ${statusMessage ? `<p class="experiment-message" data-error="${String(statusError)}">${esc(statusMessage)}</p>` : ''}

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
        <select class="dist-select" id="dist-track-filter" aria-label="按实验轨道筛选">
          <option value="ALL" ${filterTrack === 'ALL' ? 'selected' : ''}>全部轨道 (${tracks.join(' + ')})</option>
          ${tracks.map((t) => `<option value="${esc(t)}" ${filterTrack === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <select class="dist-select" id="dist-scen-filter" aria-label="按场景筛选">
          <option value="ALL" ${filterScenario === 'ALL' ? 'selected' : ''}>全部 13 场景</option>
          ${d.scenarios.map((s) => `<option value="${esc(s.scenario)}" ${filterScenario === s.scenario ? 'selected' : ''}>${esc(s.scenario)} (${s.completed}/${s.total})</option>`).join('')}
        </select>
        <select class="dist-select" id="dist-host-filter" aria-label="按执行端筛选">
          <option value="ALL" ${filterHost === 'ALL' ? 'selected' : ''}>本机 + 服务器全部</option>
          <option value="local" ${filterHost === 'local' ? 'selected' : ''}>仅看本机正序</option>
          <option value="server" ${filterHost === 'server' ? 'selected' : ''}>仅看服务器倒序</option>
        </select>
        ${filterState !== 'ALL' || filterScenario !== 'ALL' || filterTrack !== 'ALL' || filterHost !== 'ALL'
          ? '<button type="button" class="experiment-button" id="dist-clear-filters">重置筛选</button>'
          : ''}
        <span class="dist-count-note">当前展示 <strong>${filtered.length}</strong> / ${total} arms（每格 = 1 个 scenario × regime × method × seed）</span>
      </div>

      <div class="dist-matrix" role="list" aria-label="四色实验任务点阵">
        ${filtered.map((arm) => `
          <button
            type="button"
            class="dist-cell"
            data-dist-state="${arm.state}"
            data-arm-key="${esc(arm.arm_key)}"
            aria-current="${String(selectedArm?.arm_key === arm.arm_key)}"
            title="#${arm.queue_index + 1} ${esc(arm.arm_key)} · ${STATE_META[arm.state].label}${arm.host_id ? ` · ${arm.host_id}` : ''}${arm.all9_win_rate !== null ? ` · All-9=${arm.all9_win_rate}%` : ''}"
          ></button>`).join('')}
      </div>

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
            <div class="dist-cmd-head"><strong>1. 初始化 v11 有序清单（${d.counts.total} arms / ${d.convergence.total_groups} 配对组）</strong><button type="button" class="experiment-button" data-copy-cmd="init_manifest">复制</button></div>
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
    `;

    // Wire events
    section.querySelector<HTMLSelectElement>('#dist-batch-select')?.addEventListener('change', (ev) => {
      const next = (ev.target as HTMLSelectElement).value as DistributedBatchId;
      filterTrack = 'ALL';
      filterState = 'ALL';
      filterScenario = 'ALL';
      filterHost = 'ALL';
      selectedArmKey = '';
      void refresh(next);
    });
    section.querySelector('#dist-refresh-btn')?.addEventListener('click', () => void refresh());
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

  void refresh();

  return {
    view: section,
    refresh,
    getHolds: () => holds,
    holdGpu,
    releaseGpu,
    destroy: () => {
      section.remove();
    },
  };
}
