import type {
  MihomoStatus,
  NetworkControllerMode,
  NetworkSnapshot,
  ProxyGroupInfo,
  RuleProvidersStatus,
} from '../data/network-types.ts';
import {
  closeConnectionsForDomain,
  closeMihomoConnection,
  isGenericHostProcess,
  queryMihomoSnapshot,
  readClashVergeRuntimeConfig,
  readWindowsSocketPreview,
  reloadMihomoRuleProviders,
  resolveHostAppsForPorts,
  selectMihomoProxy,
  setMihomoMode,
} from './network-mihomo.ts';
import {
  auditRuntimeRules,
  generateGlobalExtendScript,
  ingestMihomoConnections,
  listExpectations,
  matchExpectation,
  queryNetworkStore,
  readStoredNetworkSettings,
  resolvePreferredAiGroup,
  sanitizeNetworkSettings,
  type NetworkQueryFilters,
} from './network-store.ts';

interface LiveState {
  status: MihomoStatus;
  proxyGroups: ProxyGroupInfo[];
  ruleProviders: RuleProvidersStatus;
  lastUploadTotal: number | null;
  lastDownloadTotal: number | null;
  lastCounterAt: number | null;
  inflight: Promise<MihomoStatus> | null;
}

const state: LiveState = {
  status: {
    connected: false,
    transport: 'none',
    endpoint: 'http://127.0.0.1:9097',
    version: null,
    meta: false,
    mode: null,
    tunEnabled: null,
    findProcessMode: null,
    mixedPort: null,
    lastPollAt: null,
    lastSuccessAt: null,
    lastError: null,
    activeConnections: 0,
    uploadRateBps: 0,
    downloadRateBps: 0,
    memoryBytes: null,
  },
  proxyGroups: [],
  ruleProviders: {
    wncDirectLoaded: false,
    wncProxyLoaded: false,
    wncDirectCount: 0,
    wncProxyCount: 0,
    hotReloadReady: false,
  },
  lastUploadTotal: null,
  lastDownloadTotal: null,
  lastCounterAt: null,
  inflight: null,
};

export async function pollNetworkOnce(forceRuntime = false): Promise<MihomoStatus> {
  if (state.inflight) return state.inflight;
  const run = (async () => {
    const now = Date.now();
    const settings = readStoredNetworkSettings();
    const runtime = readClashVergeRuntimeConfig(forceRuntime);
    const result = await queryMihomoSnapshot({
      controllerMode: settings.controllerMode,
      controllerUrl: settings.controllerUrl,
      controllerSecret: settings.controllerSecret,
      runtime,
    });

    if (result.connected && result.connectionsPayload) {
      const conns = Array.isArray(result.connectionsPayload.connections) ? result.connectionsPayload.connections : [];
      const genericPorts: string[] = [];
      for (const c of conns) {
        const proc = String(c?.metadata?.process ?? '');
        const sp = String(c?.metadata?.sourcePort ?? '');
        if (proc && sp && isGenericHostProcess(proc)) genericPorts.push(sp);
      }
      const hostApps = genericPorts.length > 0 ? await resolveHostAppsForPorts(genericPorts) : new Map<string, string>();
      const ingested = ingestMihomoConnections(conns, hostApps, now, result.mode);

      const upTotal = typeof result.connectionsPayload.uploadTotal === 'number' ? result.connectionsPayload.uploadTotal : null;
      const downTotal = typeof result.connectionsPayload.downloadTotal === 'number' ? result.connectionsPayload.downloadTotal : null;
      let uploadRateBps = 0;
      let downloadRateBps = 0;
      if (state.lastCounterAt !== null && now > state.lastCounterAt) {
        const elapsedSec = Math.max(0.5, (now - state.lastCounterAt) / 1000);
        if (upTotal !== null && state.lastUploadTotal !== null && upTotal >= state.lastUploadTotal) {
          uploadRateBps = Math.round((upTotal - state.lastUploadTotal) / elapsedSec);
        } else {
          uploadRateBps = Math.round(ingested.uploadDelta / elapsedSec);
        }
        if (downTotal !== null && state.lastDownloadTotal !== null && downTotal >= state.lastDownloadTotal) {
          downloadRateBps = Math.round((downTotal - state.lastDownloadTotal) / elapsedSec);
        } else {
          downloadRateBps = Math.round(ingested.downloadDelta / elapsedSec);
        }
      }
      state.lastUploadTotal = upTotal;
      state.lastDownloadTotal = downTotal;
      state.lastCounterAt = now;
      state.proxyGroups = result.proxyGroups;
      state.ruleProviders = result.ruleProviders;
      state.status = {
        connected: true,
        transport: result.transport,
        endpoint: result.endpoint,
        version: result.version,
        meta: result.meta,
        mode: result.mode,
        tunEnabled: result.tunEnabled,
        findProcessMode: result.findProcessMode,
        mixedPort: result.mixedPort,
        lastPollAt: now,
        lastSuccessAt: now,
        lastError: result.error,
        activeConnections: ingested.activeCount,
        uploadRateBps,
        downloadRateBps,
        memoryBytes: typeof result.connectionsPayload.memory === 'number' ? result.connectionsPayload.memory : null,
      };
    } else {
      state.lastUploadTotal = null;
      state.lastDownloadTotal = null;
      state.lastCounterAt = null;
      state.status = {
        connected: false,
        transport: 'none',
        endpoint: result.endpoint,
        version: result.version,
        meta: result.meta,
        mode: result.mode,
        tunEnabled: result.tunEnabled,
        findProcessMode: result.findProcessMode,
        mixedPort: result.mixedPort,
        lastPollAt: now,
        lastSuccessAt: state.status.lastSuccessAt,
        lastError: result.error,
        activeConnections: 0,
        uploadRateBps: 0,
        downloadRateBps: 0,
        memoryBytes: null,
      };
    }
    return state.status;
  })();

  state.inflight = run;
  try {
    return await run;
  } finally {
    if (state.inflight === run) state.inflight = null;
  }
}

export async function testNetworkController(input: {
  controllerMode?: NetworkControllerMode;
  controllerUrl?: string;
  controllerSecret?: string;
}): Promise<{
  connected: boolean;
  transport: 'http' | 'pipe' | 'none';
  endpoint: string;
  version: string | null;
  mode: string | null;
  tunEnabled: boolean | null;
  activeConnections: number;
  proxyGroupCount: number;
  error: string | null;
}> {
  const saved = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig(true);
  const mode = input.controllerMode ?? saved.controllerMode;
  const url = typeof input.controllerUrl === 'string' ? input.controllerUrl.trim() : saved.controllerUrl;
  const secret = typeof input.controllerSecret === 'string' && input.controllerSecret.trim()
    ? input.controllerSecret.trim()
    : saved.controllerSecret;

  const result = await queryMihomoSnapshot({
    controllerMode: mode,
    controllerUrl: url,
    controllerSecret: secret,
    runtime,
  });
  return {
    connected: result.connected,
    transport: result.transport,
    endpoint: result.endpoint,
    version: result.version,
    mode: result.mode,
    tunEnabled: result.tunEnabled,
    activeConnections: result.connectionsPayload?.connections?.length ?? 0,
    proxyGroupCount: result.proxyGroups.length,
    error: result.error,
  };
}

export async function closeTrackedConnection(connectionId: string): Promise<{ ok: boolean; error: string | null }> {
  const settings = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig();
  const result = await closeMihomoConnection({
    controllerMode: settings.controllerMode,
    controllerUrl: settings.controllerUrl,
    controllerSecret: settings.controllerSecret,
    runtime,
    connectionId,
  });
  if (result.ok) {
    await pollNetworkOnce(false).catch(() => {});
  }
  return result;
}

export async function changeProxyMode(mode: 'rule' | 'global' | 'direct'): Promise<{ ok: boolean; error: string | null }> {
  const settings = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig();
  const res = await setMihomoMode({
    controllerMode: settings.controllerMode,
    controllerUrl: settings.controllerUrl,
    controllerSecret: settings.controllerSecret,
    runtime,
    mode,
  });
  if (res.ok) await pollNetworkOnce(false).catch(() => {});
  return res;
}

export async function switchProxyNode(groupName: string, proxyName: string): Promise<{ ok: boolean; error: string | null }> {
  const settings = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig();
  const res = await selectMihomoProxy({
    controllerMode: settings.controllerMode,
    controllerUrl: settings.controllerUrl,
    controllerSecret: settings.controllerSecret,
    runtime,
    groupName,
    proxyName,
  });
  if (res.ok) await pollNetworkOnce(false).catch(() => {});
  return res;
}

export async function triggerRuleProvidersReload(): Promise<{ ok: boolean; reloaded: string[]; missing: string[]; error: string | null }> {
  const settings = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig();
  const res = await reloadMihomoRuleProviders({
    controllerMode: settings.controllerMode,
    controllerUrl: settings.controllerUrl,
    controllerSecret: settings.controllerSecret,
    runtime,
  });
  if (res.ok) await pollNetworkOnce(false).catch(() => {});
  return res;
}

export async function closeDomainConnections(domain: string): Promise<{ closed: number; error: string | null }> {
  const settings = readStoredNetworkSettings();
  const runtime = readClashVergeRuntimeConfig();
  return closeConnectionsForDomain({
    controllerMode: settings.controllerMode,
    controllerUrl: settings.controllerUrl,
    controllerSecret: settings.controllerSecret,
    runtime,
    domain,
  });
}

export async function buildNetworkBridgeSummary(options: { pollIfStale?: boolean; forceRuntime?: boolean } = {}) {
  const settings = readStoredNetworkSettings();
  const stale = state.status.lastPollAt === null
    || Date.now() - state.status.lastPollAt > Math.max(2500, settings.pollIntervalMs * 2);
  if ((options.pollIfStale && stale) || options.forceRuntime) {
    await pollNetworkOnce(Boolean(options.forceRuntime)).catch(() => {});
  }

  const runtime = readClashVergeRuntimeConfig(Boolean(options.forceRuntime));
  const proxyGroups: ProxyGroupInfo[] = state.proxyGroups.length > 0
    ? state.proxyGroups
    : runtime.proxyGroups.map((g) => ({ name: g.name, type: g.type, now: null, allCount: 0 }));
  const resolvedAiGroup = resolvePreferredAiGroup(settings.preferredAiGroup, proxyGroups, runtime.proxyGroups);
  const expectations = listExpectations();

  return {
    generatedAt: Date.now(),
    status: {
      ...state.status,
      mode: state.status.mode ?? runtime.mode,
      tunEnabled: state.status.tunEnabled ?? runtime.tunEnabled,
    },
    runtime,
    expectations,
    proxyGroups,
    ruleProviders: state.ruleProviders,
    resolvedAiGroup,
  };
}

export async function buildNetworkSnapshot(filters: NetworkQueryFilters = {}, options: { pollIfStale?: boolean; forceRuntime?: boolean } = {}): Promise<NetworkSnapshot> {
  const now = Date.now();
  const shouldPoll = options.pollIfStale && (state.status.lastPollAt === null || now - state.status.lastPollAt > 2000);
  if (shouldPoll) {
    await pollNetworkOnce(Boolean(options.forceRuntime)).catch(() => {});
  }
  const runtime = readClashVergeRuntimeConfig(Boolean(options.forceRuntime));
  const store = queryNetworkStore(filters, Date.now());
  const proxyGroups: ProxyGroupInfo[] = state.proxyGroups.length > 0
    ? state.proxyGroups
    : runtime.proxyGroups.map((g) => ({ name: g.name, type: g.type, now: null, allCount: 0 }));

  const resolvedAiGroup = resolvePreferredAiGroup(store.settings.preferredAiGroup, proxyGroups, runtime.proxyGroups);
  const ruleAudits = auditRuntimeRules(store.expectations, runtime);
  const generatedScript = generateGlobalExtendScript(store.expectations, resolvedAiGroup);

  const socketPreview = !state.status.connected
    ? await readWindowsSocketPreview(
        runtime.mixedPort,
        (proc, hostApp) => {
          const matched = matchExpectation(store.expectations, proc, hostApp, '');
          return { expectedRoute: matched?.expectedRoute ?? null, label: matched?.label || matched?.pattern || '' };
        },
        Boolean(options.forceRuntime),
      )
    : [];

  const { configSecret: _sec, allRulesLower: _rules, ...publicRuntime } = runtime;
  publicRuntime.ruleAudits = ruleAudits;

  return {
    generatedAt: Date.now(),
    window: store.window,
    trendGranularity: store.trendGranularity,
    settings: sanitizeNetworkSettings(store.settings),
    status: {
      ...state.status,
      mode: state.status.mode ?? runtime.mode,
      tunEnabled: state.status.tunEnabled ?? runtime.tunEnabled,
      findProcessMode: state.status.findProcessMode ?? runtime.findProcessMode,
      mixedPort: state.status.mixedPort ?? runtime.mixedPort,
    },
    runtime: publicRuntime,
    periodStats: store.periodStats,
    totals: store.totals,
    processes: store.processes,
    directCandidates: store.directCandidates,
    anomalies: store.anomalies,
    modeOverrides: store.modeOverrides,
    connections: store.connections,
    totalFilteredConnections: store.totalFilteredConnections,
    usageLog: store.usageLog,
    buckets: store.buckets,
    trendBuckets: store.trendBuckets,
    expectations: store.expectations,
    lockedProcesses: store.lockedProcesses,
    proxyGroups,
    ruleProviders: state.ruleProviders,
    resolvedAiGroup,
    generatedScript,
    socketPreview,
  };
}

const COLLECTOR_GEN_KEY = '__wncNetworkCollectorGen';

export function startNetworkCollector(onError?: () => void): () => void {
  const g = globalThis as Record<string, unknown>;
  const myGen = (typeof g[COLLECTOR_GEN_KEY] === 'number' ? g[COLLECTOR_GEN_KEY] : 0) + 1;
  g[COLLECTOR_GEN_KEY] = myGen;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const isStale = () => stopped || g[COLLECTOR_GEN_KEY] !== myGen;

  const scheduleNext = (delayMs: number) => {
    if (isStale()) return;
    timer = setTimeout(() => { void tick(); }, delayMs);
    timer.unref?.();
  };

  const tick = async () => {
    if (isStale()) return;
    let nextDelay = 15_000;
    try {
      const settings = readStoredNetworkSettings();
      if (!settings.pollEnabled) {
        scheduleNext(10_000);
        return;
      }
      const status = await pollNetworkOnce(false);
      nextDelay = status.connected ? settings.pollIntervalMs : 15_000;
    } catch {
      onError?.();
      nextDelay = 15_000;
    }
    scheduleNext(nextDelay);
  };

  scheduleNext(1200);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
