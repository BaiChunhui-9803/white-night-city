import type { APIContext, APIRoute } from 'astro';
import {
  buildNetworkSnapshot,
  changeProxyMode,
  closeDomainConnections,
  switchProxyNode,
  triggerRuleProvidersReload,
} from './network-collector.ts';
import { matchDomainInClashVergeRules, type ClashStaticRuleMatch } from './network-mihomo.ts';
import {
  deleteDomainExpectationByPattern,
  extractSuggestedRootDomain,
  findRecentConnectionForHost,
  matchExpectation,
  NetworkInputError,
  upsertExpectation,
} from './network-store.ts';

export const prerender = false;

function allowedBridgeOrigin(context: APIContext): string | null {
  const origin = context.request.headers.get('origin');
  if (!origin) return null;
  if (origin === context.url.origin) return origin;
  if (/^chrome-extension:\/\/[a-p]{32}$/i.test(origin) || /^moz-extension:\/\/[a-f0-9-]+$/i.test(origin)) {
    return origin;
  }
  return null;
}

function isAllowedBridgeRequest(context: APIContext): boolean {
  if (!import.meta.env.DEV) return false;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)) return false;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)) return false;
  const origin = context.request.headers.get('origin');
  if (!origin) return true;
  return allowedBridgeOrigin(context) !== null;
}

function corsHeaders(context: APIContext): Record<string, string> {
  const origin = allowedBridgeOrigin(context);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return headers;
}

function json(context: APIContext, value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: corsHeaders(context),
  });
}

function normalizeHostParam(raw: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  if (/^https?:\/\//.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  return trimmed.replace(/:\d+$/, '').replace(/\/.*$/, '').replace(/^\*\./, '');
}

async function buildBridgePayload(hostRaw: string, forcePoll = false) {
  const snapshot = await buildNetworkSnapshot({ window: '24h', limit: 20 }, { pollIfStale: true, forceRuntime: forcePoll });
  const host = normalizeHostParam(hostRaw);
  const rootDomain = host ? extractSuggestedRootDomain(host) : '';

  let hostStatus: {
    host: string;
    rootDomain: string;
    matchedExpectation: {
      id: number;
      pattern: string;
      expectedRoute: 'direct' | 'proxy';
      targetGroup: string;
      label: string;
    } | null;
    customRuleSet: {
      included: boolean;
      ruleSet: 'wnc_direct' | 'wnc_proxy' | null;
      pattern: string | null;
      matchScope: 'exact' | 'suffix' | null;
      expectedRoute: 'direct' | 'proxy' | null;
      targetGroup: string | null;
      label: string | null;
    };
    clashRuleMatch: ClashStaticRuleMatch | null;
    recentConnection: {
      host: string;
      routeKind: string;
      proxyGroup: string;
      exitNode: string;
      rule: string;
      rulePayload: string;
      chains: string[];
      active: boolean;
      lastSeenMs: number;
      modeOverride: string;
    } | null;
  } | null = null;

  if (host) {
    const matched = matchExpectation(snapshot.expectations, '', '', host);
    const recent = findRecentConnectionForHost(host);
    const clashRuleMatch = matchDomainInClashVergeRules(host);
    const matchedPattern = matched ? matched.pattern.toLowerCase().replace(/^\*\./, '') : null;
    hostStatus = {
      host,
      rootDomain,
      matchedExpectation: matched
        ? {
            id: matched.id,
            pattern: matched.pattern,
            expectedRoute: matched.expectedRoute,
            targetGroup: matched.targetGroup,
            label: matched.label,
          }
        : null,
      customRuleSet: matched && matched.targetKind === 'domain' && matchedPattern
        ? {
            included: true,
            ruleSet: matched.expectedRoute === 'direct' ? 'wnc_direct' : 'wnc_proxy',
            pattern: matched.pattern,
            matchScope: matchedPattern === host ? 'exact' : 'suffix',
            expectedRoute: matched.expectedRoute,
            targetGroup: matched.targetGroup,
            label: matched.label,
          }
        : {
            included: false,
            ruleSet: null,
            pattern: null,
            matchScope: null,
            expectedRoute: null,
            targetGroup: null,
            label: null,
          },
      clashRuleMatch,
      recentConnection: recent
        ? {
            host: recent.host,
            routeKind: recent.routeKind,
            proxyGroup: recent.proxyGroup,
            exitNode: recent.exitNode,
            rule: recent.rule,
            rulePayload: recent.rulePayload,
            chains: recent.chains,
            active: recent.active,
            lastSeenMs: recent.lastSeenMs,
            modeOverride: recent.modeOverride,
          }
        : null,
    };
  }

  const domainRules = snapshot.expectations
    .filter((e) => e.targetKind === 'domain' && e.enabled)
    .map((e) => ({
      id: e.id,
      pattern: e.pattern,
      expectedRoute: e.expectedRoute,
      targetGroup: e.targetGroup,
      label: e.label,
    }));

  return {
    generatedAt: snapshot.generatedAt,
    connected: snapshot.status.connected,
    version: snapshot.status.version,
    mode: (snapshot.status.mode ?? snapshot.runtime.mode ?? 'rule').toLowerCase(),
    tunEnabled: snapshot.status.tunEnabled,
    activeConnections: snapshot.status.activeConnections,
    uploadRateBps: snapshot.status.uploadRateBps,
    downloadRateBps: snapshot.status.downloadRateBps,
    resolvedAiGroup: snapshot.resolvedAiGroup,
    proxyGroups: snapshot.proxyGroups,
    ruleProviders: snapshot.ruleProviders,
    hostStatus,
    domainRules,
    dashboardUrl: 'http://127.0.0.1:4321/#studio/network/monitor',
  };
}

export const OPTIONS: APIRoute = async (context) => {
  if (!isAllowedBridgeRequest(context)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(context) });
};

export const GET: APIRoute = async (context) => {
  if (!isAllowedBridgeRequest(context)) {
    return json(context, { error: 'Bridge API is restricted to local preview and installed browser extension.' }, 403);
  }
  try {
    const host = context.url.searchParams.get('host') ?? '';
    const force = context.url.searchParams.get('refresh') === '1';
    const bridge = await buildBridgePayload(host, force);
    return json(context, { bridge });
  } catch (error) {
    return json(context, { error: error instanceof Error ? error.message : 'Bridge status query failed.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  if (!isAllowedBridgeRequest(context)) {
    return json(context, { error: 'Bridge API is restricted to local preview and installed browser extension.' }, 403);
  }
  const size = Number(context.request.headers.get('content-length'));
  if (size > 32_000) return json(context, { error: 'Request too large.' }, 413);

  try {
    const body = await context.request.json() as Record<string, unknown> | null;
    const activeHost = typeof body?.activeHost === 'string' ? body.activeHost : (typeof body?.domain === 'string' ? body.domain : '');

    switch (body?.action) {
      case 'set-domain-route': {
        const domain = normalizeHostParam(typeof body.domain === 'string' ? body.domain : '');
        if (!domain) throw new NetworkInputError('请提供合法的域名（如 bing.com）。');
        const route = body.route;
        if (route !== 'direct' && route !== 'proxy' && route !== 'default') {
          throw new NetworkInputError('route 须为 direct、proxy 或 default。');
        }

        const currentBridge = await buildBridgePayload(domain, false);
        if (route === 'default') {
          deleteDomainExpectationByPattern(domain);
        } else {
          upsertExpectation({
            targetKind: 'domain',
            pattern: domain,
            expectedRoute: route,
            targetGroup: route === 'direct' ? 'DIRECT' : currentBridge.resolvedAiGroup,
            label: typeof body.label === 'string' && body.label.trim() ? body.label.trim() : `Chrome (${domain})`,
            enabled: true,
          });
        }

        const reloadRes = await triggerRuleProvidersReload();
        let closedCount = 0;
        if (body.closeExisting !== false) {
          const closeRes = await closeDomainConnections(domain);
          closedCount = closeRes.closed;
        }
        const bridge = await buildBridgePayload(activeHost || domain, false);
        const routeText = route === 'direct' ? '强制直连 (DIRECT)' : route === 'proxy' ? `强制走代理 (${bridge.resolvedAiGroup})` : '恢复默认 Clash 规则';
        const message = reloadRes.ok
          ? `已将 ${domain} 设为「${routeText}」并热重载规则集${closedCount > 0 ? `（已断开 ${closedCount} 条旧连接）` : ''}。`
          : `已保存 ${domain} →「${routeText}」至账本；${reloadRes.error ?? '请先粘贴新版 Script.js 启用规则集热重载。'}`;
        return json(context, { ok: true, hotReloaded: reloadRes.ok, closedCount, message, bridge });
      }
      case 'set-mode': {
        const mode = body.mode;
        if (mode !== 'rule' && mode !== 'global' && mode !== 'direct') {
          throw new NetworkInputError('mode 须为 rule、global 或 direct。');
        }
        const res = await changeProxyMode(mode);
        if (!res.ok) return json(context, { error: res.error ?? '切换模式失败。' }, 502);
        const bridge = await buildBridgePayload(activeHost, false);
        return json(context, { ok: true, message: `已将 Clash 模式切换为 ${mode.toUpperCase()}。`, bridge });
      }
      case 'select-proxy': {
        const group = typeof body.group === 'string' ? body.group.trim() : '';
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!group || !name) throw new NetworkInputError('请选择策略组与节点。');
        const res = await switchProxyNode(group, name);
        if (!res.ok) return json(context, { error: res.error ?? '切换节点失败。' }, 502);
        const bridge = await buildBridgePayload(activeHost, false);
        return json(context, { ok: true, message: `已将 ${group} 切换为「${name}」。`, bridge });
      }
      case 'reload-providers': {
        const reloadRes = await triggerRuleProvidersReload();
        const bridge = await buildBridgePayload(activeHost, false);
        return json(context, {
          ok: reloadRes.ok,
          reloaded: reloadRes.reloaded,
          missing: reloadRes.missing,
          message: reloadRes.ok
            ? `已热重载动态规则集：${reloadRes.reloaded.join('、')}。`
            : (reloadRes.error ?? '未能热重载规则集。'),
          bridge,
        });
      }
      default:
        return json(context, { error: 'Unsupported bridge action.' }, 400);
    }
  } catch (error) {
    if (error instanceof NetworkInputError) return json(context, { error: error.message }, error.status);
    return json(context, { error: error instanceof Error ? error.message : 'Bridge action failed.' }, 500);
  }
};
