import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type {
  ClashVergeRuntimeConfig,
  NetworkControllerMode,
  ProxyGroupInfo,
  RuleProvidersStatus,
  SocketPreviewRow,
} from '../data/network-types.ts';

const execFileAsync = promisify(execFile);

export interface MihomoRawConnection {
  id: string;
  metadata?: {
    network?: string;
    type?: string;
    sourceIP?: string;
    destinationIP?: string;
    sourcePort?: string | number;
    destinationPort?: string | number;
    host?: string;
    process?: string;
    processPath?: string;
    sniffHost?: string;
  };
  upload?: number;
  download?: number;
  start?: string;
  chains?: string[];
  rule?: string;
  rulePayload?: string;
}

export interface MihomoRawConnectionsPayload {
  downloadTotal?: number;
  uploadTotal?: number;
  memory?: number;
  connections?: MihomoRawConnection[] | null;
}

export interface MihomoQueryResult {
  connected: boolean;
  transport: 'http' | 'pipe' | 'none';
  endpoint: string;
  version: string | null;
  meta: boolean;
  mode: string | null;
  tunEnabled: boolean | null;
  findProcessMode: string | null;
  mixedPort: number | null;
  connectionsPayload: MihomoRawConnectionsPayload | null;
  proxyGroups: ProxyGroupInfo[];
  ruleProviders: RuleProvidersStatus;
  error: string | null;
}

const EMPTY_RULE_PROVIDERS: RuleProvidersStatus = {
  wncDirectLoaded: false,
  wncProxyLoaded: false,
  wncDirectCount: 0,
  wncProxyCount: 0,
  hotReloadReady: false,
};

export interface ParsedClashVergeConfig extends ClashVergeRuntimeConfig {
  configSecret: string;
  allRulesLower: string[];
}

const GENERIC_HOST_PROCESSES = new Set([
  'node.exe',
  'python.exe',
  'pythonw.exe',
  'pwsh.exe',
  'powershell.exe',
  'cmd.exe',
  'electron.exe',
  'uv.exe',
]);

export function clashVergeDirectory() {
  if (process.env.WNC_CLASH_VERGE_DIR) return process.env.WNC_CLASH_VERGE_DIR;
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'io.github.clash-verge-rev.clash-verge-rev');
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readSmallText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function matchTopScalar(text: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`^${escaped}:\\s*(.*)$`, 'm'));
  if (!match) return null;
  const value = unquoteYaml(match[1]);
  return value === 'null' || value === '~' ? null : value;
}

function parseBool(value: string | null): boolean | null {
  if (value === null) return null;
  const lower = value.trim().toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return null;
}

function parseIntOrNull(value: string | null): number | null {
  if (value === null || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeControllerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, '');
  return ('http://' + trimmed).replace(/\/+$/, '');
}

export function isAllowedControllerUrl(raw: string): boolean {
  try {
    const parsed = new URL(normalizeControllerUrl(raw));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
    return false;
  } catch {
    return false;
  }
}

interface RuntimeCacheEntry {
  cacheKey: string;
  parsed: ParsedClashVergeConfig;
}

let runtimeCache: RuntimeCacheEntry | null = null;

function fileSig(path: string): string {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

export function readClashVergeRuntimeConfig(force = false): ParsedClashVergeConfig {
  const dir = clashVergeDirectory();
  const vergePath = join(dir, 'verge.yaml');
  const runtimePath = join(dir, 'clash-verge.yaml');
  const baseConfigPath = join(dir, 'config.yaml');
  const profilesPath = join(dir, 'profiles.yaml');
  const scriptPath = join(dir, 'profiles', 'Script.js');

  const cacheKey = [
    dir,
    fileSig(vergePath),
    fileSig(runtimePath),
    fileSig(baseConfigPath),
    fileSig(profilesPath),
    fileSig(scriptPath),
  ].join('|');

  if (!force && runtimeCache && runtimeCache.cacheKey === cacheKey) {
    return runtimeCache.parsed;
  }

  const found = existsSync(dir);
  const vergeText = readSmallText(vergePath);
  const runtimeText = readSmallText(runtimePath);
  const baseText = readSmallText(baseConfigPath);
  const profilesText = readSmallText(profilesPath);

  let runtimeMtimeMs: number | null = null;
  try {
    runtimeMtimeMs = statSync(runtimePath).mtimeMs;
  } catch {
    runtimeMtimeMs = null;
  }

  let hasGlobalScript = false;
  let globalScriptUpdatedAt: number | null = null;
  try {
    const st = statSync(scriptPath);
    const content = readFileSync(scriptPath, 'utf8');
    hasGlobalScript = content.includes('function main') && content.trim().length > 60;
    globalScriptUpdatedAt = st.mtimeMs;
  } catch {
    hasGlobalScript = false;
  }

  // Parse active profile from profiles.yaml
  let activeProfileUid: string | null = null;
  let activeProfileName: string | null = null;
  if (profilesText) {
    activeProfileUid = matchTopScalar(profilesText, 'current');
    if (activeProfileUid) {
      const uidIndex = profilesText.indexOf(`uid: ${activeProfileUid}`);
      if (uidIndex >= 0) {
        const slice = profilesText.slice(uidIndex, uidIndex + 500);
        const nameMatch = slice.match(/^\s*name:\s*(.+)$/m);
        if (nameMatch) {
          const val = unquoteYaml(nameMatch[1]);
          if (val && val !== 'null') activeProfileName = val;
        }
      }
    }
  }

  // Parse verge.yaml flags
  const vergeTun = vergeText ? parseBool(matchTopScalar(vergeText, 'enable_tun_mode')) : null;
  const vergeSysProxy = vergeText ? parseBool(matchTopScalar(vergeText, 'enable_system_proxy')) : null;
  const vergeExtCtrl = vergeText ? parseBool(matchTopScalar(vergeText, 'enable_external_controller')) : null;
  const vergeMixedPort = vergeText ? parseIntOrNull(matchTopScalar(vergeText, 'verge_mixed_port')) : null;

  // Parse base config.yaml for suggested controller address / secret
  const baseController = baseText ? (matchTopScalar(baseText, 'external-controller') ?? '') : '';
  const baseSecret = baseText ? (matchTopScalar(baseText, 'secret') ?? '') : '';

  // Fast targeted scan of clash-verge.yaml (handles 20k+ lines in a few milliseconds)
  let mode: string | null = null;
  let mixedPort: number | null = vergeMixedPort;
  let findProcessMode: string | null = null;
  let externalController: string | null = null;
  let externalControllerPipe: string | null = null;
  let runtimeSecret = '';
  let tunEnabled: boolean | null = vergeTun;
  let tunStack: string | null = null;
  let dnsEnhancedMode: string | null = null;
  const proxyGroups: { name: string; type: string }[] = [];
  const customTopRules: string[] = [];
  const allRulesLower: string[] = [];
  let totalRules = 0;

  if (runtimeText) {
    const lines = runtimeText.split(/\r?\n/);
    let section: 'root' | 'tun' | 'dns' | 'proxy-groups' | 'rules' | 'other' = 'root';
    let currentGroup: { name: string; type: string } | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.startsWith('#')) continue;

      if (!line.startsWith(' ') && !line.startsWith('\t') && !line.startsWith('-')) {
        if (currentGroup) {
          proxyGroups.push(currentGroup);
          currentGroup = null;
        }
        const colon = line.indexOf(':');
        if (colon > 0) {
          const key = line.slice(0, colon).trim();
          const val = unquoteYaml(line.slice(colon + 1));
          if (key === 'tun') { section = 'tun'; continue; }
          if (key === 'dns') { section = 'dns'; continue; }
          if (key === 'proxy-groups') { section = 'proxy-groups'; continue; }
          if (key === 'rules') { section = 'rules'; continue; }
          if (val === '') {
            section = 'other';
            continue;
          }
          section = 'root';
          if (key === 'mode') mode = val;
          else if (key === 'mixed-port') mixedPort = parseIntOrNull(val) ?? mixedPort;
          else if (key === 'find-process-mode') findProcessMode = val;
          else if (key === 'external-controller') externalController = val || null;
          else if (key === 'external-controller-pipe') externalControllerPipe = val || null;
          else if (key === 'secret') runtimeSecret = val;
        }
        continue;
      }

      if (section === 'tun') {
        const m = line.match(/^\s+([a-z-]+):\s*(.+)$/);
        if (m) {
          if (m[1] === 'enable') tunEnabled = parseBool(unquoteYaml(m[2])) ?? tunEnabled;
          else if (m[1] === 'stack') tunStack = unquoteYaml(m[2]);
        }
      } else if (section === 'dns') {
        const m = line.match(/^\s+enhanced-mode:\s*(.+)$/);
        if (m) dnsEnhancedMode = unquoteYaml(m[1]);
      } else if (section === 'proxy-groups') {
        const mName = line.match(/^\s*-\s+name:\s*(.+)$/);
        if (mName) {
          if (currentGroup) proxyGroups.push(currentGroup);
          currentGroup = { name: unquoteYaml(mName[1]), type: 'select' };
        } else if (currentGroup) {
          const mType = line.match(/^\s+type:\s*(.+)$/);
          if (mType) currentGroup.type = unquoteYaml(mType[1]);
        }
      } else if (section === 'rules') {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ')) {
          const rule = unquoteYaml(trimmed.slice(2));
          totalRules++;
          if (customTopRules.length < 120) customTopRules.push(rule);
          if (allRulesLower.length < 400) allRulesLower.push(rule.toLowerCase());
        }
      }
    }
    if (currentGroup) proxyGroups.push(currentGroup);
  }

  const configSecret = runtimeSecret || baseSecret;
  const suggestedControllerUrl = normalizeControllerUrl(externalController || baseController || '127.0.0.1:9097');

  const parsed: ParsedClashVergeConfig = {
    configDir: dir,
    found,
    vergeFound: vergeText !== null,
    runtimeFound: runtimeText !== null,
    activeProfileUid,
    activeProfileName,
    hasGlobalScript,
    globalScriptUpdatedAt,
    mode,
    mixedPort,
    tunEnabled,
    tunStack,
    systemProxyEnabled: vergeSysProxy,
    findProcessMode,
    dnsEnhancedMode,
    externalControllerEnabled: vergeExtCtrl,
    externalController,
    externalControllerPipe,
    suggestedControllerUrl,
    hasConfigSecret: Boolean(configSecret && configSecret !== 'set-your-secret'),
    configSecret,
    proxyGroups,
    totalRules,
    customTopRules,
    allRulesLower,
    runtimeMtimeMs,
    ruleAudits: [],
  };

  runtimeCache = { cacheKey, parsed };
  return parsed;
}

export interface ClashStaticRuleMatch {
  rule: string;
  ruleType: string;
  payload: string;
  target: string;
  routeKind: 'direct' | 'proxy' | 'reject';
  lineNumber: number;
}

export function matchDomainInClashVergeRules(hostRaw: string): ClashStaticRuleMatch | null {
  const host = hostRaw.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  if (!host) return null;
  const runtimePath = join(clashVergeDirectory(), 'clash-verge.yaml');
  const text = readSmallText(runtimePath);
  if (!text) return null;

  const lines = text.split(/\r?\n/);
  let inRules = false;
  let ruleIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith(' ') && !line.startsWith('\t') && !line.startsWith('-')) {
      const colon = line.indexOf(':');
      if (colon > 0) {
        const key = line.slice(0, colon).trim();
        inRules = key === 'rules';
      }
      continue;
    }
    if (!inRules) continue;
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) continue;
    const rule = unquoteYaml(trimmed.slice(2));
    ruleIndex++;

    const parts = rule.split(',').map((s) => s.trim());
    const ruleType = (parts[0] ?? '').toUpperCase();
    if (!ruleType) continue;

    // Skip our own dynamic RULE-SET entries; those are inspected directly via customRuleSet.
    if (ruleType === 'RULE-SET') {
      const provider = (parts[1] ?? '').toLowerCase();
      if (provider === 'wnc_direct' || provider === 'wnc_proxy') continue;
      continue;
    }

    let matched = false;
    let payload = '';
    let target = '';

    if (ruleType === 'MATCH') {
      matched = true;
      payload = '';
      target = parts[1] ?? 'Proxy';
    } else if (ruleType === 'DOMAIN' && parts.length >= 3) {
      payload = parts[1].toLowerCase();
      target = parts[2];
      matched = host === payload;
    } else if (ruleType === 'DOMAIN-SUFFIX' && parts.length >= 3) {
      payload = parts[1].toLowerCase().replace(/^\./, '');
      target = parts[2];
      matched = host === payload || host.endsWith('.' + payload);
    } else if (ruleType === 'DOMAIN-KEYWORD' && parts.length >= 3) {
      payload = parts[1].toLowerCase();
      target = parts[2];
      matched = Boolean(payload) && host.includes(payload);
    }

    if (matched) {
      const targetUpper = target.toUpperCase();
      const routeKind: 'direct' | 'proxy' | 'reject' =
        targetUpper === 'DIRECT' || targetUpper === 'PASS'
          ? 'direct'
          : targetUpper.startsWith('REJECT')
            ? 'reject'
            : 'proxy';
      return {
        rule,
        ruleType,
        payload,
        target,
        routeKind,
        lineNumber: ruleIndex,
      };
    }
  }
  return null;
}

interface HttpTarget {
  transport: 'http' | 'pipe';
  endpoint: string;
  baseUrl?: URL;
  socketPath?: string;
  secret?: string;
}

function requestMihomoJson<T>(
  target: HttpTarget,
  path: string,
  method: 'GET' | 'PUT' | 'PATCH' | 'DELETE' = 'GET',
  timeoutMs = 2400,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: T | null; error: string | null }> {
  return new Promise((resolve) => {
    const serializedBody = body !== undefined ? JSON.stringify(body) : null;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (target.secret) headers.Authorization = `Bearer ${target.secret}`;
    if (serializedBody !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(serializedBody, 'utf8'));
    }

    const handleResponse = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const limit = 6 * 1024 * 1024;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= limit) chunks.push(chunk);
      });
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const text = Buffer.concat(chunks).toString('utf8');
        if (status >= 200 && status < 300) {
          if (!text.trim()) {
            resolve({ ok: true, status, data: null, error: null });
            return;
          }
          try {
            resolve({ ok: true, status, data: JSON.parse(text) as T, error: null });
          } catch {
            resolve({ ok: false, status, data: null, error: 'Mihomo returned invalid JSON.' });
          }
          return;
        }
        const hint = status === 401 ? 'Unauthorized (check External Controller Secret).' : `HTTP ${status}`;
        resolve({ ok: false, status, data: null, error: hint });
      });
    };

    const onError = (error: NodeJS.ErrnoException) => {
      resolve({ ok: false, status: 0, data: null, error: error.code || error.message });
    };

    let req: http.ClientRequest;
    if (target.transport === 'pipe' && target.socketPath) {
      req = http.request({
        socketPath: target.socketPath,
        path,
        method,
        headers,
        timeout: timeoutMs,
      }, handleResponse);
    } else if (target.baseUrl) {
      const fullUrl = new URL(path, target.baseUrl);
      const client = fullUrl.protocol === 'https:' ? https : http;
      req = client.request(fullUrl, {
        method,
        headers,
        timeout: timeoutMs,
      }, handleResponse);
    } else {
      resolve({ ok: false, status: 0, data: null, error: 'No controller endpoint configured.' });
      return;
    }

    req.on('error', onError);
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, data: null, error: 'Connection timed out.' });
    });
    if (serializedBody !== null) req.write(serializedBody);
    req.end();
  });
}

function buildCandidates(
  mode: NetworkControllerMode,
  customUrl: string,
  customSecret: string,
  runtime: ParsedClashVergeConfig,
): HttpTarget[] {
  const candidates: HttpTarget[] = [];
  const effectiveSecret = customSecret || runtime.configSecret || '';

  const pushHttp = (rawUrl: string) => {
    const normalized = normalizeControllerUrl(rawUrl);
    if (!normalized || !isAllowedControllerUrl(normalized)) return;
    if (candidates.some((item) => item.endpoint === normalized)) return;
    candidates.push({
      transport: 'http',
      endpoint: normalized,
      baseUrl: new URL(normalized + '/'),
      secret: effectiveSecret || undefined,
    });
  };

  const pushPipe = (pipePath: string | null) => {
    if (!pipePath || !pipePath.startsWith('\\\\.\\pipe\\')) return;
    if (candidates.some((item) => item.endpoint === pipePath)) return;
    candidates.push({
      transport: 'pipe',
      endpoint: pipePath,
      socketPath: pipePath,
      secret: effectiveSecret || undefined,
    });
  };

  if (mode === 'http') {
    pushHttp(customUrl || runtime.externalController || runtime.suggestedControllerUrl);
    return candidates;
  }
  if (mode === 'pipe') {
    pushPipe(runtime.externalControllerPipe);
    return candidates;
  }

  // Auto mode: prioritize explicit user URL, then active clash-verge.yaml external-controller, then documented named pipe
  if (customUrl) pushHttp(customUrl);
  if (runtime.externalController) pushHttp(runtime.externalController);
  if (runtime.externalControllerEnabled && !runtime.externalController) {
    pushHttp(runtime.suggestedControllerUrl);
  }
  pushPipe(runtime.externalControllerPipe);
  return candidates;
}

export async function queryMihomoSnapshot(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
}): Promise<MihomoQueryResult> {
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );

  if (candidates.length === 0) {
    return {
      connected: false,
      transport: 'none',
      endpoint: options.runtime.suggestedControllerUrl,
      version: null,
      meta: false,
      mode: options.runtime.mode,
      tunEnabled: options.runtime.tunEnabled,
      findProcessMode: options.runtime.findProcessMode,
      mixedPort: options.runtime.mixedPort,
      connectionsPayload: null,
      proxyGroups: [],
      ruleProviders: { ...EMPTY_RULE_PROVIDERS },
      error: 'Clash Verge External Controller is not enabled yet.',
    };
  }

  let lastError = 'External Controller unreachable.';
  let lastEndpoint = candidates[0].endpoint;

  for (const target of candidates) {
    lastEndpoint = target.endpoint;
    const versionRes = await requestMihomoJson<{ version?: string; meta?: boolean }>(target, '/version', 'GET', 1800);
    if (!versionRes.ok || !versionRes.data) {
      lastError = versionRes.error || lastError;
      continue;
    }

    const [configsRes, connsRes, proxiesRes, providersRes] = await Promise.all([
      requestMihomoJson<{
        mode?: string;
        'mixed-port'?: number;
        'find-process-mode'?: string;
        tun?: { enable?: boolean };
      }>(target, '/configs', 'GET', 2200),
      requestMihomoJson<MihomoRawConnectionsPayload>(target, '/connections', 'GET', 2600),
      requestMihomoJson<{ proxies?: Record<string, { name?: string; type?: string; now?: string; all?: string[] }> }>(
        target,
        '/proxies',
        'GET',
        2600,
      ),
      requestMihomoJson<{ providers?: Record<string, { ruleCount?: number }> }>(
        target,
        '/providers/rules',
        'GET',
        1800,
      ),
    ]);

    const proxyGroups: ProxyGroupInfo[] = [];
    const proxiesMap = proxiesRes.data?.proxies;
    if (proxiesMap && typeof proxiesMap === 'object') {
      const groupTypes = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay']);
      for (const [key, item] of Object.entries(proxiesMap)) {
        if (!item || !groupTypes.has(String(item.type ?? ''))) continue;
        if (key === 'GLOBAL') continue;
        const allList = Array.isArray(item.all) ? item.all.map(String) : [];
        proxyGroups.push({
          name: item.name || key,
          type: String(item.type ?? 'Selector'),
          now: typeof item.now === 'string' ? item.now : null,
          allCount: allList.length,
          all: allList,
        });
      }
    }

    const providersMap = providersRes.ok ? providersRes.data?.providers : undefined;
    const wncDirect = providersMap?.wnc_direct;
    const wncProxy = providersMap?.wnc_proxy;
    const ruleProviders: RuleProvidersStatus = {
      wncDirectLoaded: Boolean(wncDirect),
      wncProxyLoaded: Boolean(wncProxy),
      wncDirectCount: Number(wncDirect?.ruleCount ?? 0),
      wncProxyCount: Number(wncProxy?.ruleCount ?? 0),
      hotReloadReady: Boolean(wncDirect && wncProxy),
    };

    return {
      connected: true,
      transport: target.transport,
      endpoint: target.endpoint,
      version: versionRes.data.version ?? null,
      meta: Boolean(versionRes.data.meta),
      mode: configsRes.data?.mode ?? options.runtime.mode,
      tunEnabled: typeof configsRes.data?.tun?.enable === 'boolean' ? configsRes.data.tun.enable : options.runtime.tunEnabled,
      findProcessMode: configsRes.data?.['find-process-mode'] ?? options.runtime.findProcessMode,
      mixedPort: typeof configsRes.data?.['mixed-port'] === 'number' ? configsRes.data['mixed-port'] : options.runtime.mixedPort,
      connectionsPayload: connsRes.ok ? connsRes.data : null,
      proxyGroups,
      ruleProviders,
      error: connsRes.ok ? null : (connsRes.error || 'Failed to read /connections.'),
    };
  }

  return {
    connected: false,
    transport: 'none',
    endpoint: lastEndpoint,
    version: null,
    meta: false,
    mode: options.runtime.mode,
    tunEnabled: options.runtime.tunEnabled,
    findProcessMode: options.runtime.findProcessMode,
    mixedPort: options.runtime.mixedPort,
    connectionsPayload: null,
    proxyGroups: [],
    ruleProviders: { ...EMPTY_RULE_PROVIDERS },
    error: lastError,
  };
}

export async function closeMihomoConnection(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
  connectionId: string;
}): Promise<{ ok: boolean; error: string | null }> {
  if (!/^[a-zA-Z0-9_-]{4,80}$/.test(options.connectionId)) {
    return { ok: false, error: 'Invalid connection id.' };
  }
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );
  for (const target of candidates) {
    const res = await requestMihomoJson<unknown>(target, `/connections/${encodeURIComponent(options.connectionId)}`, 'DELETE', 2000);
    if (res.ok) return { ok: true, error: null };
  }
  return { ok: false, error: 'Could not close connection via Mihomo External Controller.' };
}

export async function setMihomoMode(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
  mode: 'rule' | 'global' | 'direct';
}): Promise<{ ok: boolean; error: string | null }> {
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );
  let lastError = 'Mihomo External Controller unavailable.';
  for (const target of candidates) {
    const res = await requestMihomoJson<unknown>(target, '/configs', 'PATCH', 2200, { mode: options.mode });
    if (res.ok) return { ok: true, error: null };
    lastError = res.error || lastError;
  }
  return { ok: false, error: lastError };
}

export async function selectMihomoProxy(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
  groupName: string;
  proxyName: string;
}): Promise<{ ok: boolean; error: string | null }> {
  const group = options.groupName.trim();
  const proxy = options.proxyName.trim();
  if (!group || !proxy) return { ok: false, error: 'Missing proxy group or node name.' };
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );
  let lastError = 'Mihomo External Controller unavailable.';
  for (const target of candidates) {
    const res = await requestMihomoJson<unknown>(
      target,
      `/proxies/${encodeURIComponent(group)}`,
      'PUT',
      2200,
      { name: proxy },
    );
    if (res.ok) return { ok: true, error: null };
    lastError = res.error || lastError;
  }
  return { ok: false, error: lastError };
}

export async function reloadMihomoRuleProviders(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
  providerNames?: readonly string[];
}): Promise<{ ok: boolean; reloaded: string[]; missing: string[]; error: string | null }> {
  const wanted = options.providerNames?.length ? [...options.providerNames] : ['wnc_direct', 'wnc_proxy'];
  const optionalProviders = options.providerNames?.length ? [] : ['wnc_process_direct', 'wnc_process_proxy'];
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );
  let lastError = 'Mihomo External Controller unavailable.';
  for (const target of candidates) {
    const listRes = await requestMihomoJson<{ providers?: Record<string, unknown> }>(target, '/providers/rules', 'GET', 2000);
    if (!listRes.ok) {
      lastError = listRes.error || lastError;
      continue;
    }
    const existing = listRes.data?.providers ?? {};
    const reloaded: string[] = [];
    const missing: string[] = [];
    for (const name of wanted) {
      if (!Object.prototype.hasOwnProperty.call(existing, name)) {
        missing.push(name);
        continue;
      }
      const putRes = await requestMihomoJson<unknown>(target, `/providers/rules/${encodeURIComponent(name)}`, 'PUT', 4000);
      if (putRes.ok) reloaded.push(name);
      else lastError = putRes.error || lastError;
    }
    for (const name of optionalProviders) {
      if (!Object.prototype.hasOwnProperty.call(existing, name)) continue;
      const putRes = await requestMihomoJson<unknown>(target, `/providers/rules/${encodeURIComponent(name)}`, 'PUT', 4000);
      if (putRes.ok) reloaded.push(name);
    }
    return {
      ok: reloaded.length > 0,
      reloaded,
      missing,
      error: reloaded.length === 0 && missing.length === wanted.length
        ? '尚未在 Clash Verge 全局扩展脚本中挂载 wnc_direct / wnc_proxy 规则集（请粘贴新版 Script.js 并重载订阅一次）。'
        : reloaded.length === 0 ? lastError : null,
    };
  }
  return { ok: false, reloaded: [], missing: wanted, error: lastError };
}

export async function closeConnectionsForDomain(options: {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  controllerSecret: string;
  runtime: ParsedClashVergeConfig;
  domain: string;
}): Promise<{ closed: number; error: string | null }> {
  const needle = options.domain.trim().toLowerCase().replace(/^\*\./, '');
  if (!needle) return { closed: 0, error: null };
  const candidates = buildCandidates(
    options.controllerMode,
    options.controllerUrl,
    options.controllerSecret,
    options.runtime,
  );
  for (const target of candidates) {
    const connsRes = await requestMihomoJson<MihomoRawConnectionsPayload>(target, '/connections', 'GET', 2200);
    if (!connsRes.ok) continue;
    const list = Array.isArray(connsRes.data?.connections) ? connsRes.data.connections : [];
    let closed = 0;
    for (const c of list) {
      if (!c?.id) continue;
      const host = String(c.metadata?.host || c.metadata?.sniffHost || '').trim().toLowerCase();
      if (host === needle || host.endsWith('.' + needle)) {
        const del = await requestMihomoJson<unknown>(target, `/connections/${encodeURIComponent(c.id)}`, 'DELETE', 1500);
        if (del.ok) closed++;
      }
    }
    return { closed, error: null };
  }
  return { closed: 0, error: 'Mihomo External Controller unavailable.' };
}

export function classifyHostAppFromCommandLine(processName: string, commandLine: string): string {
  const cmd = commandLine.trim();
  if (!cmd) return '';
  const lower = cmd.toLowerCase();
  if (lower.includes('codex')) return 'codex';
  if (lower.includes('antigravity') || lower.includes('language_server_windows')) return 'antigravity';
  if (lower.includes('white night city') || lower.includes('astro')) return 'white-night-city';
  if (lower.includes('sc2ba')) return 'sc2ba';
  if (lower.includes('hrl-imcbs') || lower.includes('hrl_imcbs')) return 'hrl-imcbs';
  if (lower.includes('clash-verge') || lower.includes('mihomo')) return 'clash-verge';
  if (lower.includes('vite')) return 'vite';
  if (lower.includes('claude')) return 'claude-code';
  if (lower.includes('gemini')) return 'gemini-cli';
  if (lower.includes('jupyter')) return 'jupyter';
  if (lower.includes('pip ') || lower.includes('pip.exe')) return 'pip';
  if (lower.includes('npm') || lower.includes('npx')) return 'npm';

  // Extract first script path (.js/.mjs/.cjs/.ts/.py/.ps1)
  const scriptMatch = cmd.match(/[^\s"']+\.(?:m?js|cjs|ts|py|ps1)\b/i);
  if (scriptMatch) return basename(scriptMatch[0]);

  // Fallback: strip executable name and take concise first arg token
  const procLower = processName.toLowerCase();
  const tokens = cmd.match(/"[^"]+"|\S+/g) ?? [];
  for (const rawTok of tokens.slice(1)) {
    const tok = rawTok.replace(/^"|"$/g, '');
    if (!tok || tok.startsWith('-') || tok.toLowerCase().endsWith(procLower)) continue;
    return basename(tok).slice(0, 32);
  }
  return '';
}

export function isGenericHostProcess(processName: string): boolean {
  return GENERIC_HOST_PROCESSES.has(processName.trim().toLowerCase());
}

interface PortAttributionCache {
  fetchedAt: number;
  byPort: Map<string, string>;
}

let portAttributionCache: PortAttributionCache = { fetchedAt: 0, byPort: new Map() };

export async function resolveHostAppsForPorts(ports: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (process.platform !== 'win32' || process.env.WNC_DISABLE_PROCESS_PROBE === '1' || ports.length === 0) {
    return result;
  }
  const now = Date.now();
  if (now - portAttributionCache.fetchedAt < 12_000) {
    for (const port of ports) {
      const hit = portAttributionCache.byPort.get(port);
      if (hit) result.set(port, hit);
    }
    return result;
  }

  const numericPorts = [...new Set(ports.map((p) => Number.parseInt(p, 10)).filter((n) => Number.isFinite(n) && n > 0 && n <= 65535))].slice(0, 40);
  if (numericPorts.length === 0) return result;

  const psScript = [
    `$ports = @(${numericPorts.join(',')})`,
    `$conns = Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort }`,
    `$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique`,
    `$procs = @{}`,
    `if ($pids) { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.ProcessId } | ForEach-Object { $procs[[string]$_.ProcessId] = @{ n = $_.Name; c = $_.CommandLine } } }`,
    `$out = @()`,
    `foreach ($c in $conns) { $p = $procs[[string]$c.OwningProcess]; if ($p) { $out += [PSCustomObject]@{ port = [string]$c.LocalPort; name = [string]$p.n; cmd = [string]$p.c } } }`,
    `$out | ConvertTo-Json -Compress`,
  ].join('; ');

  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      timeout: 3500,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    const trimmed = stdout.trim();
    const map = new Map<string, string>();
    if (trimmed) {
      const raw = JSON.parse(trimmed) as { port: string; name: string; cmd: string } | { port: string; name: string; cmd: string }[];
      const items = Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        if (!item?.port) continue;
        const app = classifyHostAppFromCommandLine(item.name || '', item.cmd || '');
        if (app) map.set(String(item.port), app);
      }
    }
    portAttributionCache = { fetchedAt: now, byPort: map };
    for (const port of ports) {
      const hit = map.get(port);
      if (hit) result.set(port, hit);
    }
  } catch {
    portAttributionCache = { fetchedAt: now, byPort: portAttributionCache.byPort };
  }
  return result;
}

export function isLocalOrLanAddress(hostOrIp: string): boolean {
  const value = hostOrIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!value) return false;
  if (value === 'localhost' || value === '::1' || value === '0.0.0.0' || value === '::') return true;
  if (value.startsWith('127.') || value.startsWith('10.') || value.startsWith('192.168.') || value.startsWith('169.254.')) return true;
  if (value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return true;
  const m172 = value.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (value.endsWith('.local') || value.endsWith('.lan') || value.endsWith('.internal')) return true;
  return false;
}

let socketPreviewCache: { fetchedAt: number; rows: SocketPreviewRow[] } = { fetchedAt: 0, rows: [] };

export async function readWindowsSocketPreview(
  mixedPort: number | null,
  matcher: (processName: string, hostApp: string) => { expectedRoute: 'direct' | 'proxy' | null; label: string },
  force = false,
): Promise<SocketPreviewRow[]> {
  if (process.platform !== 'win32' || process.env.WNC_DISABLE_PROCESS_PROBE === '1') {
    return [];
  }
  const now = Date.now();
  if (!force && now - socketPreviewCache.fetchedAt < 5000) {
    return socketPreviewCache.rows;
  }

  const psScript = [
    `$conns = Get-NetTCPConnection -State Established,SynSent,CloseWait -ErrorAction SilentlyContinue | Select-Object -First 220 LocalPort,RemoteAddress,RemotePort,State,OwningProcess`,
    `$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique`,
    `$procs = @{}`,
    `if ($pids) { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.ProcessId } | ForEach-Object { $procs[[string]$_.ProcessId] = @{ n = $_.Name; c = $_.CommandLine } } }`,
    `$out = @()`,
    `foreach ($c in $conns) { $p = $procs[[string]$c.OwningProcess]; $name = if ($p -and $p.n) { [string]$p.n } else { 'pid-' + $c.OwningProcess }; $cmd = if ($p -and $p.c) { [string]$p.c } else { '' }; $out += [PSCustomObject]@{ pid = [int]$c.OwningProcess; proc = $name; cmd = $cmd; lp = [int]$c.LocalPort; ra = [string]$c.RemoteAddress; rp = [int]$c.RemotePort; st = [string]$c.State } }`,
    `$out | ConvertTo-Json -Compress`,
  ].join('; ');

  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      timeout: 4500,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed) {
      socketPreviewCache = { fetchedAt: now, rows: [] };
      return [];
    }
    const raw = JSON.parse(trimmed) as {
      pid: number; proc: string; cmd: string; lp: number; ra: string; rp: number; st: string;
    } | {
      pid: number; proc: string; cmd: string; lp: number; ra: string; rp: number; st: string;
    }[];
    const items = Array.isArray(raw) ? raw : [raw];
    const rows: SocketPreviewRow[] = [];
    for (const item of items) {
      const proc = item.proc || `pid-${item.pid}`;
      if (/^(System|Idle|svchost\.exe|verge-mihomo\.exe|clash-verge-service\.exe)$/i.test(proc)) continue;
      const hostApp = isGenericHostProcess(proc) ? classifyHostAppFromCommandLine(proc, item.cmd || '') : '';
      const ra = String(item.ra || '');
      const rp = Number(item.rp || 0);
      let classification: SocketPreviewRow['classification'] = 'direct-or-tun';
      let classificationLabel = '直连 / TUN 透明接管';
      if (mixedPort && (ra === '127.0.0.1' || ra === '::1') && rp === mixedPort) {
        classification = 'proxy-port';
        classificationLabel = `经本机代理端口 :${mixedPort}`;
      } else if (ra.startsWith('198.18.') || ra.startsWith('198.19.')) {
        classification = 'tun-fakeip';
        classificationLabel = '经 Clash TUN (Fake-IP)';
      } else if (isLocalOrLanAddress(ra)) {
        classification = 'local';
        classificationLabel = '本地 / 局域网';
      }
      if (classification === 'local') continue;
      const matched = matcher(proc, hostApp);
      rows.push({
        pid: item.pid,
        process: proc,
        hostApp,
        localPort: Number(item.lp || 0),
        remoteAddress: ra,
        remotePort: rp,
        state: item.st || 'Established',
        classification,
        classificationLabel,
        expectedRoute: matched.expectedRoute,
        expectationLabel: matched.label,
      });
    }
    rows.sort((a, b) => {
      const score = (r: SocketPreviewRow) => (r.expectedRoute ? 0 : 1) * 10 + (r.classification === 'proxy-port' ? 0 : r.classification === 'tun-fakeip' ? 1 : 2);
      return score(a) - score(b) || a.process.localeCompare(b.process);
    });
    socketPreviewCache = { fetchedAt: now, rows: rows.slice(0, 120) };
    return socketPreviewCache.rows;
  } catch {
    return socketPreviewCache.rows;
  }
}
