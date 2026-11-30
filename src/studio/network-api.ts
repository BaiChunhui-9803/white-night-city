import type { APIContext, APIRoute } from 'astro';
import type { NetworkControllerMode, TrendGranularity, UsageLogRouteFilter, UsageLogSort } from '../data/network-types.ts';
import {
  buildNetworkSnapshot,
  changeProxyMode,
  closeDomainConnections,
  closeTrackedConnection,
  pollNetworkOnce,
  switchProxyNode,
  testNetworkController,
  triggerRuleProvidersReload,
} from './network-collector.ts';
import {
  clearNetworkHistory,
  deleteExpectation,
  deleteUsageLogEntries,
  NetworkInputError,
  saveNetworkSettings,
  setProcessLock,
  toggleExpectation,
  upsertExpectation,
  type NetworkQueryFilters,
} from './network-store.ts';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function parseFilters(url: URL): NetworkQueryFilters {
  const windowParam = url.searchParams.get('window');
  const window: NetworkQueryFilters['window'] =
    windowParam === '1h' || windowParam === '6h' || windowParam === '24h' || windowParam === '72h' || windowParam === 'all'
      ? windowParam
      : '24h';
  const granParam = url.searchParams.get('granularity');
  const granularity: TrendGranularity =
    granParam === 'hour' || granParam === 'day' || granParam === 'week' ? granParam : 'minute';
  const routeParam = url.searchParams.get('route');
  const route: NetworkQueryFilters['route'] =
    routeParam === 'direct' || routeParam === 'proxy' || routeParam === 'reject' || routeParam === 'anomaly' || routeParam === 'override'
      ? routeParam
      : 'all';
  const activeParam = url.searchParams.get('active');
  const active: NetworkQueryFilters['active'] =
    activeParam === 'active' || activeParam === 'closed'
      ? activeParam
      : 'all';
  const process = url.searchParams.get('process') ?? '';
  const q = url.searchParams.get('q') ?? '';
  const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '160', 10);
  const limit = Number.isFinite(limitRaw) ? Math.max(10, Math.min(400, limitRaw)) : 160;

  const logFromRaw = Number(url.searchParams.get('logFromMs'));
  const logToRaw = Number(url.searchParams.get('logToMs'));
  const logFromMs = Number.isFinite(logFromRaw) && logFromRaw > 0 ? logFromRaw : undefined;
  const logToMs = Number.isFinite(logToRaw) && logToRaw > 0 ? logToRaw : undefined;
  const logProcess = url.searchParams.get('logProcess') ?? '';
  const logGroup = url.searchParams.get('logGroup') ?? '';
  const logRouteParam = url.searchParams.get('logRoute');
  const logRoute: UsageLogRouteFilter =
    logRouteParam === 'active' || logRouteParam === 'closed' || logRouteParam === 'direct'
    || logRouteParam === 'proxy' || logRouteParam === 'reject' || logRouteParam === 'anomaly' || logRouteParam === 'override'
      ? logRouteParam
      : 'all';
  const logOrder: UsageLogSort = url.searchParams.get('logOrder') === 'live' ? 'live' : 'time';
  const logMerge = url.searchParams.get('logMerge') === '1' || url.searchParams.get('logMerge') === 'true';
  const logQ = url.searchParams.get('logQ') ?? '';
  const logPageRaw = Number.parseInt(url.searchParams.get('logPage') ?? '1', 10);
  const logPage = Number.isFinite(logPageRaw) && logPageRaw > 0 ? logPageRaw : 1;
  const logPageSizeRaw = Number.parseInt(url.searchParams.get('logPageSize') ?? '50', 10);
  const logPageSize = Number.isFinite(logPageSizeRaw) ? Math.max(10, Math.min(100, logPageSizeRaw)) : 50;

  return {
    window, granularity, route, active, process, q, limit,
    logFromMs, logToMs, logProcess, logGroup, logRoute, logOrder, logMerge, logQ, logPage, logPageSize,
  };
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Network monitor is available on the local preview.' }, 403);
  try {
    const filters = parseFilters(context.url);
    const force = context.url.searchParams.get('refresh') === '1';
    const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: true, forceRuntime: force });
    return json({ snapshot });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Network monitor snapshot failed.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Network monitor room for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 64_000) return json({ error: 'The request is too large.' }, 413);

  try {
    const body = await request.json() as Record<string, unknown> | null;
    const filters = (body?.filters && typeof body.filters === 'object')
      ? body.filters as NetworkQueryFilters
      : parseFilters(url);

    switch (body?.action) {
      case 'poll-now': {
        await pollNetworkOnce(true);
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: true });
        return json({ snapshot });
      }
      case 'test-connection': {
        const mode = body.controllerMode === 'http' || body.controllerMode === 'pipe' || body.controllerMode === 'auto'
          ? body.controllerMode as NetworkControllerMode
          : undefined;
        const result = await testNetworkController({
          controllerMode: mode,
          controllerUrl: typeof body.controllerUrl === 'string' ? body.controllerUrl : undefined,
          controllerSecret: typeof body.controllerSecret === 'string' ? body.controllerSecret : undefined,
        });
        return json({ test: result });
      }
      case 'save-settings': {
        saveNetworkSettings({
          controllerMode: body.controllerMode,
          controllerUrl: body.controllerUrl,
          controllerSecret: body.controllerSecret,
          clearSecret: body.clearSecret,
          preferredAiGroup: body.preferredAiGroup,
          pollEnabled: body.pollEnabled,
          pollIntervalMs: body.pollIntervalMs,
          retentionHours: body.retentionHours,
        });
        await pollNetworkOnce(true).catch(() => {});
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: true });
        return json({ snapshot });
      }
      case 'upsert-expectation': {
        upsertExpectation({
          targetKind: body.targetKind,
          pattern: body.pattern,
          expectedRoute: body.expectedRoute,
          targetGroup: body.targetGroup,
          label: body.label,
          enabled: body.enabled,
        });
        const reload = await triggerRuleProvidersReload().catch(() => ({ ok: false, reloaded: [], missing: [], error: null }));
        let closedCount = 0;
        if (body.targetKind === 'domain' && reload.ok && typeof body.pattern === 'string' && body.pattern.trim()) {
          const closeRes = await closeDomainConnections(body.pattern.trim()).catch(() => ({ closed: 0 }));
          closedCount = closeRes.closed;
        }
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ hotReloaded: reload.ok, closedCount, snapshot });
      }
      case 'toggle-expectation': {
        toggleExpectation(Number(body.id), Boolean(body.enabled));
        const reload = await triggerRuleProvidersReload().catch(() => ({ ok: false, reloaded: [], missing: [], error: null }));
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ hotReloaded: reload.ok, snapshot });
      }
      case 'delete-expectation': {
        deleteExpectation(Number(body.id));
        const reload = await triggerRuleProvidersReload().catch(() => ({ ok: false, reloaded: [], missing: [], error: null }));
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ hotReloaded: reload.ok, snapshot });
      }
      case 'reload-providers': {
        const reload = await triggerRuleProvidersReload();
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ reload, snapshot });
      }
      case 'set-mode': {
        const mode = body.mode;
        if (mode !== 'rule' && mode !== 'global' && mode !== 'direct') {
          throw new NetworkInputError('Invalid proxy mode.');
        }
        const res = await changeProxyMode(mode);
        if (!res.ok) return json({ error: res.error ?? 'Failed to switch mode.' }, 502);
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ snapshot });
      }
      case 'select-proxy': {
        const group = typeof body.group === 'string' ? body.group.trim() : '';
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!group || !name) throw new NetworkInputError('Group and proxy name are required.');
        const res = await switchProxyNode(group, name);
        if (!res.ok) return json({ error: res.error ?? 'Failed to select proxy.' }, 502);
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ snapshot });
      }
      case 'close-connection': {
        const result = await closeTrackedConnection(String(body.connectionId ?? ''));
        if (!result.ok) return json({ error: result.error ?? 'Failed to close connection.' }, 400);
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ snapshot });
      }
      case 'close-anomaly-connections': {
        const current = await buildNetworkSnapshot(filters, { pollIfStale: true, forceRuntime: false });
        const activeIds = current.anomalies.filter((r) => r.active).map((r) => r.id);
        let closedCount = 0;
        for (const connId of activeIds) {
          const res = await closeTrackedConnection(connId).catch(() => ({ ok: false }));
          if (res.ok) closedCount++;
        }
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ closedCount, snapshot });
      }
      case 'toggle-process-lock': {
        const procName = typeof body.process === 'string' ? body.process.trim() : '';
        if (!procName) throw new NetworkInputError('Process name is required.');
        const lockedProcesses = setProcessLock(procName, Boolean(body.locked));
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ lockedProcesses, snapshot });
      }
      case 'delete-log-entries': {
        const scope = body.scope === 'ids' || body.scope === 'group' || body.scope === 'filtered'
          ? body.scope
          : (() => { throw new NetworkInputError('Invalid log delete scope.'); })();
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : undefined;
        const group = body.group && typeof body.group === 'object'
          ? body.group as Record<string, string>
          : undefined;
        const deletedCount = deleteUsageLogEntries({ scope, ids, group, filters });
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ deletedCount, snapshot });
      }
      case 'clear-history': {
        const mode = body.mode === 'all' ? 'all' : 'closed';
        const removed = clearNetworkHistory(mode);
        const snapshot = await buildNetworkSnapshot(filters, { pollIfStale: false, forceRuntime: false });
        return json({ removed, snapshot });
      }
      default:
        return json({ error: 'Unsupported network monitor action.' }, 400);
    }
  } catch (error) {
    if (error instanceof NetworkInputError) return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request body.' }, 400);
    return json({ error: error instanceof Error ? error.message : 'Network monitor request failed.' }, 500);
  }
};
