import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ExperimentDevice,
  ServerProbeLayerResult,
  ServerRecoveryProbeReport,
} from '../data/experiment-console.ts';
import {
  experimentConsoleConfigs,
  experimentIdentityPath,
  type ExperimentServerConfig,
} from './experiment-console-config.ts';
import { passwordSshBuffer } from './experiment-password-ssh.ts';
import {
  readSkippedServerIds,
  recordRecoveryProbeResult,
} from './experiment-server-filter.ts';
import { noteRefresh, refreshControl, watchBackgroundRefresh } from './refresh-control.ts';

export interface ProbeCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

export type ProbeCommandRunner = (
  config: ExperimentServerConfig,
  remoteCmd: string,
  timeoutMs: number,
) => Promise<ProbeCommandResult>;

const LAYER1_CMD =
  `echo WNC_L1_SHELL_OK && python3 -c "import os; os.listdir('/usr/lib'); print('WNC_L1_PY_OK')"`;

const LAYER2_GPU_CMD =
  'nvidia-smi --query-gpu=index,name,memory.total,memory.used,utilization.gpu --format=csv,noheader,nounits';

const LAYER2_CPU_CMD =
  `python3 -c "import json, os; l1 = os.getloadavg()[0] if hasattr(os, 'getloadavg') else 0.0; mem = [l for l in open('/proc/meminfo') if l.startswith(('MemTotal:', 'MemAvailable:'))]; print(json.dumps({'cores': os.cpu_count() or 0, 'load1': round(l1, 2), 'mem_lines': len(mem)}))"`;

const LAYER1_FAULT_RE = /(input\/output error|errno\s*5\b|fatal python error|read-only file system|permission denied|connection refused|timed out|could not resolve)/i;
const LAYER2_GPU_FAULT_RE = /(nvidia-smi has failed|unable to determine|err!|unknown error|gpu is lost|failed to initialize nvml|no devices were found|not found)/i;

function resolveLegacyTarget(config: Extract<ExperimentServerConfig, { type: 'legacy' }>): { target: string; port: number } {
  let target = 'baichunhui2202210396@10.33.101.35';
  let port = 23082;
  try {
    const src = readFileSync(join(config.directory, 'server.py'), 'utf8');
    const mTarget = /^TARGET\s*=\s*['"]([^'"]+)['"]/m.exec(src);
    const mPort = /['"]-p['"]\s*,\s*['"](\d+)['"]/.exec(src);
    if (mTarget?.[1]) target = mTarget[1];
    if (mPort?.[1]) port = Number(mPort[1]);
  } catch {
    // Keep fallback target
  }
  return { target, port };
}

async function runDefaultRemoteProbe(
  config: ExperimentServerConfig,
  remoteCmd: string,
  timeoutMs: number,
): Promise<ProbeCommandResult> {
  if (config.type === 'ssh' && config.auth === 'password') {
    try {
      const buf = await passwordSshBuffer(config, remoteCmd, '', { timeoutMs, maxBytes: 512 * 1024 });
      return { ok: true, stdout: buf.toString('utf8'), stderr: '' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, stdout: '', stderr: msg, error: msg };
    }
  }

  const args = [
    '-T',
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${Math.max(4, Math.min(10, Math.floor(timeoutMs / 1000)))}`,
    '-o', 'ServerAliveInterval=4',
    '-o', 'ServerAliveCountMax=1',
  ];
  let target: string;
  if (config.type === 'ssh') {
    if (config.port) args.push('-p', String(config.port));
    if (config.username) args.push('-l', config.username);
    if (config.registered) args.push('-o', 'StrictHostKeyChecking=yes');
    const idPath = config.identity ? experimentIdentityPath(config.identity) : null;
    if (config.identity && !idPath) {
      return { ok: false, stdout: '', stderr: '', error: '本地 .ssh 目录缺少配置的密钥文件。' };
    }
    if (idPath) args.push('-o', 'IdentitiesOnly=yes', '-i', idPath);
    target = config.host;
  } else {
    const legacy = resolveLegacyTarget(config);
    args.push('-p', String(legacy.port));
    target = legacy.target;
  }

  return new Promise<ProbeCommandResult>((resolvePromise) => {
    execFile(
      'ssh',
      [...args, '--', target, remoteCmd],
      { timeout: timeoutMs, maxBuffer: 512 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message || '').trim().slice(0, 260);
          resolvePromise({
            ok: false,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            error: error.killed ? `探针超时（${Math.round(timeoutMs / 1000)}s）` : (detail || 'SSH 探测失败'),
          });
          return;
        }
        resolvePromise({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

function summarizeLayer1Failure(res: ProbeCommandResult): string {
  const combined = `${res.error ?? ''} ${res.stderr} ${res.stdout}`.trim();
  if (/input\/output error|errno\s*5\b/i.test(combined)) {
    return '系统盘 I/O 异常（Errno 5 / Input/output error）';
  }
  if (/fatal python error/i.test(combined)) {
    return '远端 Python 运行环境损坏（Fatal Python error）';
  }
  if (/permission denied/i.test(combined)) {
    return 'SSH 密钥认证被拒（Permission denied）';
  }
  if (/超时|timed out/i.test(combined)) {
    return 'SSH 连接或命令响应超时';
  }
  if (/connection refused/i.test(combined)) {
    return 'SSH 端口拒绝连接（Connection refused）';
  }
  return (res.error || res.stderr || '连通或基础系统探针未通过').trim().slice(0, 140);
}

export function evaluateLayer1Result(res: ProbeCommandResult, durationMs: number): ServerProbeLayerResult {
  const combined = `${res.stdout}\n${res.stderr}`;
  if (
    res.ok
    && res.stdout.includes('WNC_L1_SHELL_OK')
    && res.stdout.includes('WNC_L1_PY_OK')
    && !LAYER1_FAULT_RE.test(combined)
  ) {
    return {
      ok: true,
      summary: `连通与系统盘正常（${durationMs} ms）`,
      durationMs,
    };
  }
  const summary = summarizeLayer1Failure(res);
  return {
    ok: false,
    summary,
    detail: `${res.stderr || res.error || res.stdout}`.trim().slice(0, 240) || undefined,
    durationMs,
  };
}

export function evaluateLayer2Result(
  device: ExperimentDevice,
  res: ProbeCommandResult,
  durationMs: number,
): ServerProbeLayerResult {
  const combined = `${res.stdout}\n${res.stderr}`;
  if (!res.ok) {
    const raw = (res.error || res.stderr || res.stdout || '').trim();
    return {
      ok: false,
      summary: device === 'gpu'
        ? `读卡命令失败：${raw.slice(0, 120) || 'nvidia-smi 异常'}`
        : `CPU 资源读取失败：${raw.slice(0, 120) || '系统信息不可读'}`,
      detail: raw.slice(0, 240) || undefined,
      durationMs,
    };
  }

  if (device === 'gpu') {
    if (LAYER2_GPU_FAULT_RE.test(combined)) {
      return {
        ok: false,
        summary: `GPU 驱动/读卡报错：${combined.trim().slice(0, 120)}`,
        detail: combined.trim().slice(0, 240),
        durationMs,
      };
    }
    const rows = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.split(',').map((cell) => cell.trim()));
    const validCards = rows.filter(
      (cols) => cols.length >= 4 && /^\d+$/.test(cols[0]) && Number.isFinite(Number(cols[2])) && Number(cols[2]) > 0,
    );
    if (validCards.length === 0) {
      return {
        ok: false,
        summary: 'nvidia-smi 未返回可用 GPU 卡片记录',
        detail: res.stdout.trim().slice(0, 200) || undefined,
        durationMs,
      };
    }
    return {
      ok: true,
      summary: `读卡成功：检测到 ${validCards.length} 张 GPU 正常响应（${durationMs} ms）`,
      durationMs,
    };
  }

  // CPU server Layer-2 check
  try {
    const lastJson = res.stdout.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) ?? '';
    const parsed = JSON.parse(lastJson) as { cores?: number; load1?: number; mem_lines?: number };
    if (Number(parsed.cores) > 0 && Number(parsed.mem_lines) >= 2) {
      return {
        ok: true,
        summary: `节点资源可读：${parsed.cores} 核 · Load ${parsed.load1 ?? 0}（${durationMs} ms）`,
        durationMs,
      };
    }
  } catch {
    // Fall through to failure below
  }
  return {
    ok: false,
    summary: 'CPU 节点核心/内存状态解析失败',
    detail: res.stdout.trim().slice(0, 200) || undefined,
    durationMs,
  };
}

const probesInFlight = new Map<string, Promise<ServerRecoveryProbeReport>>();

export async function runTwoLayerRecoveryProbe(
  serverId: string,
  options: {
    trigger?: 'manual' | 'scheduled';
    config?: ExperimentServerConfig;
    runner?: ProbeCommandRunner;
    persist?: boolean;
  } = {},
): Promise<ServerRecoveryProbeReport> {
  const trigger = options.trigger ?? 'manual';
  const persist = options.persist !== false;
  const config = options.config ?? experimentConsoleConfigs().find((s) => s.id === serverId);
  if (!config) {
    throw new Error(`未找到已注册的服务器：${serverId}`);
  }

  const inflightKey = `${config.id}:${options.runner ? 'custom' : 'default'}`;
  if (!options.runner && probesInFlight.has(inflightKey)) {
    return probesInFlight.get(inflightKey)!;
  }

  const runner = options.runner ?? runDefaultRemoteProbe;
  const task = (async (): Promise<ServerRecoveryProbeReport> => {
    const label = config.device.toUpperCase();

    // Layer 1: lightweight connectivity + filesystem/Python sanity check
    const t1 = Date.now();
    const l1Raw = await runner(config, LAYER1_CMD, 8_000);
    const layer1 = evaluateLayer1Result(l1Raw, Math.max(1, Date.now() - t1));

    if (!layer1.ok) {
      const report: ServerRecoveryProbeReport = {
        serverId: config.id,
        checkedAt: new Date().toISOString(),
        trigger,
        layer1,
        layer2: null,
        outcome: 'excluded_layer1',
        restored: false,
        message: `${label} 第一层基础检测未通过（${layer1.summary}），未执行第二层读卡，继续保持排除。`,
      };
      if (persist) recordRecoveryProbeResult(report);
      return report;
    }

    // Layer 2: device/card readability probe (only runs if Layer 1 passed)
    const t2 = Date.now();
    const l2Cmd = config.device === 'gpu' ? LAYER2_GPU_CMD : LAYER2_CPU_CMD;
    const l2Raw = await runner(config, l2Cmd, 10_000);
    const layer2 = evaluateLayer2Result(config.device, l2Raw, Math.max(1, Date.now() - t2));

    if (!layer2.ok) {
      const report: ServerRecoveryProbeReport = {
        serverId: config.id,
        checkedAt: new Date().toISOString(),
        trigger,
        layer1,
        layer2,
        outcome: 'excluded_layer2',
        restored: false,
        message: `${label} 第一层检测正常，但第二层${config.device === 'gpu' ? '读卡' : '资源读取'}失败（${layer2.summary}），继续保持排除。`,
      };
      if (persist) recordRecoveryProbeResult(report);
      return report;
    }

    const report: ServerRecoveryProbeReport = {
      serverId: config.id,
      checkedAt: new Date().toISOString(),
      trigger,
      layer1,
      layer2,
      outcome: 'restored',
      restored: true,
      message: `${label} 两层恢复检测全部通过（${layer2.summary}），已自动恢复持续监测。`,
    };
    if (persist) recordRecoveryProbeResult(report);
    return report;
  })().finally(() => {
    if (!options.runner) probesInFlight.delete(inflightKey);
  });

  if (!options.runner) probesInFlight.set(inflightKey, task);
  return task;
}

/**
 * Scheduled small-scale recovery probe executed by Agency's registered
 * 'experiment-recovery-probe' timer for all currently excluded servers.
 */
export async function probeExcludedServersScheduled(options: {
  trigger?: 'manual' | 'scheduled';
  runner?: ProbeCommandRunner;
  onRestored?: (serverIds: string[]) => Promise<unknown> | unknown;
} = {}): Promise<{
  probed: number;
  restored: string[];
  stillExcluded: string[];
  reports: ServerRecoveryProbeReport[];
}> {
  const trigger = options.trigger ?? 'scheduled';
  const skippedIds = readSkippedServerIds();
  const configs = experimentConsoleConfigs().filter((cfg) => skippedIds.includes(cfg.id));
  if (!configs.length) {
    noteRefresh('experiment-recovery-probe', 'success');
    return { probed: 0, restored: [], stillExcluded: [], reports: [] };
  }

  const reports: ServerRecoveryProbeReport[] = [];
  const restored: string[] = [];
  const stillExcluded: string[] = [];

  // Probe sequentially so faulted servers receive minimal small-scale load
  for (const cfg of configs) {
    const rep = await runTwoLayerRecoveryProbe(cfg.id, {
      trigger,
      config: cfg,
      runner: options.runner,
      persist: true,
    });
    reports.push(rep);
    if (rep.restored) restored.push(cfg.id);
    else stillExcluded.push(cfg.id);
  }

  if (restored.length && options.onRestored) {
    try {
      await options.onRestored(restored);
    } catch {
      // Non-blocking follow-up refresh
    }
  }

  const outcome = restored.length === configs.length
    ? 'success'
    : restored.length > 0
      ? 'partial'
      : 'failed';
  noteRefresh('experiment-recovery-probe', outcome);
  return { probed: configs.length, restored, stillExcluded, reports };
}

interface RecoveryWatcherHandle {
  version: number;
  startedAt: number;
  lastTickAt: number | null;
  stop: () => void;
  onRestored?: (serverIds: string[]) => Promise<unknown> | unknown;
  onError?: () => void;
}

const WATCHER_GLOBAL_KEY = '__wncExperimentRecoveryProbeWatcher';
const WATCHER_VERSION = 2;

function getWatcherHandle(): RecoveryWatcherHandle | undefined {
  return (globalThis as Record<string, unknown>)[WATCHER_GLOBAL_KEY] as RecoveryWatcherHandle | undefined;
}

function setWatcherHandle(handle: RecoveryWatcherHandle | undefined): void {
  if (handle) (globalThis as Record<string, unknown>)[WATCHER_GLOBAL_KEY] = handle;
  else delete (globalThis as Record<string, unknown>)[WATCHER_GLOBAL_KEY];
}

/**
 * Self-healing, HMR-safe singleton watcher for long-running automatic two-layer recovery.
 * Anchored on globalThis so even long-lived dev servers that hot-reload SSR routes
 * without restarting astro:server:setup always keep the periodic recovery guard alive.
 */
export function ensureRecoveryProbeWatcher(options: {
  onRestored?: (serverIds: string[]) => Promise<unknown> | unknown;
  onError?: () => void;
  keepAlive?: boolean;
} = {}): () => void {
  const existing = getWatcherHandle();
  if (existing && existing.version === WATCHER_VERSION) {
    if (options.onRestored) existing.onRestored = options.onRestored;
    if (options.onError) existing.onError = options.onError;
    return () => stopRecoveryProbeWatcher();
  }
  if (existing) {
    try { existing.stop(); } catch { /* ignore stale stop error */ }
    setWatcherHandle(undefined);
  }

  const handle: RecoveryWatcherHandle = {
    version: WATCHER_VERSION,
    startedAt: Date.now(),
    lastTickAt: null,
    stop: () => {},
    onRestored: options.onRestored,
    onError: options.onError,
  };
  handle.stop = watchBackgroundRefresh(
    'experiment-recovery-probe',
    async () => {
      handle.lastTickAt = Date.now();
      await probeExcludedServersScheduled({
        trigger: 'scheduled',
        onRestored: (ids) => handle.onRestored?.(ids),
      });
    },
    {
      keepAlive: options.keepAlive,
      onError: () => handle.onError?.(),
    },
  );
  setWatcherHandle(handle);
  return () => stopRecoveryProbeWatcher();
}

export function stopRecoveryProbeWatcher(): void {
  const existing = getWatcherHandle();
  if (!existing) return;
  try { existing.stop(); } catch { /* ignore stop error */ }
  setWatcherHandle(undefined);
}

export function recoveryProbeRuntimeStatus(): {
  watcherActive: boolean;
  startedAt: number | null;
  lastTickAt: number | null;
  nextCheckAt: number | null;
} {
  const handle = getWatcherHandle();
  const policy = refreshControl('experiment-recovery-probe');
  const watcherActive = Boolean(handle && handle.version === WATCHER_VERSION);
  if (!policy.enabled) {
    return {
      watcherActive,
      startedAt: handle?.startedAt ?? null,
      lastTickAt: handle?.lastTickAt ?? null,
      nextCheckAt: null,
    };
  }
  const anchor = Math.max(policy.lastRun?.at ?? 0, handle?.lastTickAt ?? 0);
  const nextCheckAt = anchor > 0
    ? anchor + policy.seconds * 1000
    : Date.now() + 15_000;
  return {
    watcherActive,
    startedAt: handle?.startedAt ?? null,
    lastTickAt: handle?.lastTickAt ?? null,
    nextCheckAt,
  };
}
