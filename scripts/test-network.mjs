import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scratch = join(process.cwd(), 'local-content', '.test-tmp');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-network-'));

const clashDir = join(temporary.path, 'clash-verge');
mkdirSync(join(clashDir, 'profiles'), { recursive: true });
process.env.WNC_CONTENT_DIR = join(temporary.path, 'content');
process.env.WNC_CLASH_VERGE_DIR = clashDir;
process.env.WNC_DISABLE_PROCESS_PROBE = '1';

writeFileSync(join(clashDir, 'verge.yaml'), [
  'enable_tun_mode: true',
  'enable_system_proxy: true',
  'enable_external_controller: true',
  'verge_mixed_port: 7890',
].join('\n'));

writeFileSync(join(clashDir, 'profiles.yaml'), [
  'current: RUX15aTQxh1F',
  'items:',
  '- uid: RUX15aTQxh1F',
  '  type: remote',
  '  name: FixtureSub.yaml',
].join('\n'));

writeFileSync(join(clashDir, 'profiles', 'Script.js'), [
  'function main(config, profileName) {',
  '  config["find-process-mode"] = "strict";',
  '  return config;',
  '}',
].join('\n'));

writeFileSync(join(clashDir, 'clash-verge.yaml'), [
  'mode: rule',
  'mixed-port: 7890',
  'find-process-mode: strict',
  'external-controller: ""',
  'secret: fixture-secret',
  'tun:',
  '  enable: true',
  '  stack: mixed',
  'dns:',
  '  enhanced-mode: fake-ip',
  'proxy-groups:',
  '- name: Proxy',
  '  type: select',
  '- name: OpenAI',
  '  type: select',
  '- name: Domestic',
  '  type: select',
  'rules:',
  '- DOMAIN,localhost,DIRECT',
  '- PROCESS-NAME,WeChat.exe,DIRECT',
  '- PROCESS-NAME,Weixin.exe,DIRECT',
  '- PROCESS-NAME,QQ.exe,DIRECT',
  '- PROCESS-NAME,codex.exe,OpenAI',
  '- PROCESS-NAME,Antigravity.exe,OpenAI',
  '- DOMAIN-SUFFIX,openai.com,OpenAI',
  '- DOMAIN-SUFFIX,chatgpt.com,DIRECT',
].join('\n'));

const {
  classifyHostAppFromCommandLine,
  isAllowedControllerUrl,
  matchDomainInClashVergeRules,
  readClashVergeRuntimeConfig,
} = await import('../src/studio/network-mihomo.ts');

const {
  auditRuntimeRules,
  classifyChains,
  clearNetworkHistory,
  compactClosedHeartbeatConnections,
  cstCalendarBoundaries,
  deleteDomainExpectationByPattern,
  deleteExpectation,
  deleteUsageLogEntries,
  detectDirectOptimizationCandidates,
  extractSuggestedRootDomain,
  findRecentConnectionForHost,
  generateGlobalExtendScript,
  ingestMihomoConnections,
  listExpectations,
  openNetworkDatabase,
  queryNetworkStore,
  renderDomainRuleSetYaml,
  renderProcessRuleSetYaml,
  saveNetworkSettings,
  setProcessLock,
  toggleExpectation,
  upsertExpectation,
} = await import('../src/studio/network-store.ts');

const {
  buildNetworkBridgeSummary,
  buildNetworkSnapshot,
  changeProxyMode,
  closeDomainConnections,
  closeTrackedConnection,
  pollNetworkOnce,
  switchProxyNode,
  testNetworkController,
  triggerRuleProvidersReload,
} = await import('../src/studio/network-collector.ts');

// 1. Runtime config parsing & SSRF host validation
const runtime = readClashVergeRuntimeConfig(true);
assert.equal(runtime.found, true);
assert.equal(runtime.mode, 'rule');
assert.equal(runtime.mixedPort, 7890);
assert.equal(runtime.tunEnabled, true);
assert.equal(runtime.tunStack, 'mixed');
assert.equal(runtime.findProcessMode, 'strict');
assert.equal(runtime.activeProfileName, 'FixtureSub.yaml');
assert.equal(runtime.hasGlobalScript, true);
assert.deepEqual(runtime.proxyGroups.map((g) => g.name), ['Proxy', 'OpenAI', 'Domestic']);
assert.equal(runtime.totalRules, 8);
assert.equal(isAllowedControllerUrl('http://127.0.0.1:9097'), true);
assert.equal(isAllowedControllerUrl('http://192.168.1.20:9090'), true);
assert.equal(isAllowedControllerUrl('https://evil.example.com:9090'), false);

// 2. Chain classification & host-app attribution
assert.deepEqual(classifyChains(['DIRECT']), { routeKind: 'direct', proxyGroup: 'DIRECT', exitNode: 'DIRECT' });
assert.deepEqual(classifyChains(['🇯🇵 日本 01', 'OpenAI']), { routeKind: 'proxy', proxyGroup: 'OpenAI', exitNode: '🇯🇵 日本 01' });
assert.deepEqual(classifyChains(['REJECT-DROP', 'AdBlock']), { routeKind: 'reject', proxyGroup: 'AdBlock', exitNode: 'REJECT-DROP' });
assert.equal(classifyHostAppFromCommandLine('node.exe', '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\Binich\\AppData\\Roaming\\npm\\codex.js'), 'codex');
assert.equal(classifyHostAppFromCommandLine('python.exe', 'python.exe E:\\Binich\\SC2BA\\run_eval.py'), 'sc2ba');

// 3. Default expectations & runtime rule audit (including mismatch detection for chatgpt.com -> DIRECT)
const defaults = listExpectations();
assert.ok(defaults.some((e) => e.pattern === 'Weixin.exe' && e.expectedRoute === 'direct'));
assert.ok(defaults.some((e) => e.pattern === 'Antigravity.exe' && e.expectedRoute === 'proxy'));
const audits = auditRuntimeRules(defaults, runtime);
assert.equal(audits.find((a) => a.pattern === 'Weixin.exe')?.status, 'ok');
assert.equal(audits.find((a) => a.pattern === 'codex.exe')?.status, 'ok');
assert.equal(audits.find((a) => a.pattern === 'chatgpt.com')?.status, 'mismatch');
assert.equal(audits.find((a) => a.pattern === 'TIM.exe')?.status, 'missing');

// 4. Connection ingestion, history persistence, host-app matching & anomaly detection
const t0 = Date.now() - 10_000;
const firstIngest = ingestMihomoConnections([
  {
    id: 'conn-wechat-bad',
    metadata: { network: 'tcp', type: 'TUN', host: 'szshort.weixin.qq.com', destinationIP: '101.91.1.1', destinationPort: '443', sourcePort: '52001', process: 'Weixin.exe', processPath: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe' },
    upload: 1200,
    download: 4800,
    start: new Date(t0).toISOString(),
    chains: ['🇭🇰 香港 01', 'Proxy'],
    rule: 'MATCH',
    rulePayload: '',
  },
  {
    id: 'conn-antigravity-local',
    metadata: { network: 'tcp', type: 'HTTP', host: 'localhost', destinationIP: '127.0.0.1', destinationPort: '43111', sourcePort: '52002', process: 'Antigravity.exe' },
    upload: 500,
    download: 900,
    start: new Date(t0).toISOString(),
    chains: ['DIRECT'],
    rule: 'DOMAIN',
    rulePayload: 'localhost',
  },
  {
    id: 'conn-antigravity-leak',
    metadata: { network: 'tcp', type: 'TUN', host: 'daily-cloudcode-pa.googleapis.com', destinationIP: '142.250.1.1', destinationPort: '443', sourcePort: '52003', process: 'Antigravity.exe' },
    upload: 2400,
    download: 12000,
    start: new Date(t0).toISOString(),
    chains: ['DIRECT'],
    rule: 'GEOIP',
    rulePayload: 'CN',
  },
  {
    id: 'conn-node-codex-ok',
    metadata: { network: 'tcp', type: 'TUN', host: 'api.openai.com', destinationIP: '104.18.1.1', destinationPort: '443', sourcePort: '52004', process: 'node.exe' },
    upload: 3000,
    download: 18000,
    start: new Date(t0).toISOString(),
    chains: ['🇺🇸 美国 02', 'OpenAI'],
    rule: 'DOMAIN-SUFFIX',
    rulePayload: 'openai.com',
  },
], new Map([['52004', 'codex']]), t0 + 1000);

assert.equal(firstIngest.activeCount, 4);
assert.equal(firstIngest.anomalyCount, 2, 'Weixin via proxy + Antigravity external via DIRECT are anomalies, while localhost DIRECT is safe.');

// Second snapshot closes conn-wechat-bad & updates bytes on conn-node-codex-ok
ingestMihomoConnections([
  {
    id: 'conn-node-codex-ok',
    metadata: { network: 'tcp', type: 'TUN', host: 'api.openai.com', destinationIP: '104.18.1.1', destinationPort: '443', sourcePort: '52004', process: 'node.exe' },
    upload: 5000,
    download: 28000,
    start: new Date(t0).toISOString(),
    chains: ['🇺🇸 美国 02', 'OpenAI'],
    rule: 'DOMAIN-SUFFIX',
    rulePayload: 'openai.com',
  },
], new Map(), t0 + 4000);

const storeState = queryNetworkStore({ window: '24h' }, t0 + 5000);
assert.equal(storeState.totals.totalConnections, 4, 'Closed short-lived connections remain persisted in SQLite.');
assert.equal(storeState.totals.activeConnections, 1);
assert.equal(storeState.totals.anomalyConnections, 2);
const codexProc = storeState.processes.find((p) => p.process === 'node.exe' && p.hostApp === 'codex');
assert.ok(codexProc, 'Host-app attribution persists across subsequent polls.');
assert.equal(codexProc.uploadBytes, 5000);
assert.equal(codexProc.downloadBytes, 28000);
const localConn = storeState.connections.find((c) => c.id === 'conn-antigravity-local');
assert.equal(localConn?.anomaly, false, 'Loopback DIRECT connection for proxy-expected app must not trigger false anomaly.');

// 4b. Period stats (Today / Week / Month), proxy node share, multi-granularity trends, chronological usage log & optimization advisor
const { todayStartMs } = cstCalendarBoundaries(t0 + 5000);
assert.ok(storeState.periodStats.today.totalBytes > 0);
assert.ok(storeState.periodStats.week.totalBytes >= storeState.periodStats.today.totalBytes);
assert.ok(storeState.periodStats.month.totalBytes >= storeState.periodStats.week.totalBytes);
assert.equal(storeState.periodStats.today.nodes.length, 2, 'Two distinct proxy exit nodes recorded (US + HK).');
assert.equal(storeState.periodStats.today.nodes[0].exitNode, '🇺🇸 美国 02');
assert.ok(Math.abs(storeState.periodStats.today.nodes.reduce((s, n) => s + n.sharePct, 0) - 100) <= 0.2);

for (const [gran, expectedLen] of [['minute', 60], ['hour', 24], ['day', 14], ['week', 8]]) {
  const tr = queryNetworkStore({ window: '24h', granularity: gran }, t0 + 5000);
  assert.equal(tr.trendGranularity, gran);
  assert.equal(tr.trendBuckets.length, expectedLen, `${gran} trend returns ${expectedLen} continuous buckets.`);
  assert.ok(tr.trendBuckets.some((b) => b.totalBytes > 0), `${gran} trend contains recorded traffic.`);
}

// Ingest a domestic app & system process leaking via Proxy to verify Direct Optimization Advisor + Usage Log filters
ingestMihomoConnections([
  {
    id: 'conn-qqmusic-proxy',
    metadata: { network: 'tcp', type: 'TUN', host: 'music.163.com', destinationIP: '123.125.50.1', destinationPort: '443', sourcePort: '54001', process: 'qqmusic.exe' },
    upload: 12_000,
    download: 240_000,
    start: new Date(t0 + 4500).toISOString(),
    chains: ['🇺🇸 美国 02', 'Proxy'],
    rule: 'MATCH',
    rulePayload: '',
  },
], new Map(), t0 + 5500);

const afterAdvisor = queryNetworkStore({
  window: '24h',
  logFromMs: todayStartMs,
  logToMs: t0 + 6000,
  logGroup: '🇺🇸 美国 02',
  logRoute: 'proxy',
  logPage: 1,
  logPageSize: 10,
}, t0 + 6000);
assert.equal(afterAdvisor.usageLog.items[0].id, 'conn-qqmusic-proxy', 'Usage log orders strictly newest-first by first_seen_ms DESC.');
assert.ok(afterAdvisor.usageLog.items.every((item) => item.exitNode === '🇺🇸 美国 02' && item.routeKind === 'proxy'));
const candidates = detectDirectOptimizationCandidates(afterAdvisor.processes);
const musicCandidate = candidates.find((c) => c.process === 'qqmusic.exe');
assert.ok(musicCandidate && musicCandidate.confidence === 'high', 'Domestic app qqmusic.exe via proxy is flagged as high-confidence Direct optimization candidate.');
assert.ok(!candidates.some((c) => c.process === 'node.exe' && c.hostApp === 'codex'), 'Explicit proxy-expected codex is never nagged to switch to Direct.');

// 4c. Live-order vs Time-order usage log & self-healing rollup reconciliation
const liveOrderLog = queryNetworkStore({ window: '24h', logFromMs: todayStartMs, logToMs: t0 + 6000, logOrder: 'live' }, t0 + 6000);
assert.equal(liveOrderLog.usageLog.items[0].active, true, 'Live order pins active connections first.');
const closedOnlyLog = queryNetworkStore({ window: '24h', logFromMs: todayStartMs, logToMs: t0 + 6000, logRoute: 'closed' }, t0 + 6000);
assert.ok(closedOnlyLog.usageLog.items.every((item) => !item.active), 'Closed filter returns only closed connections.');

// Simulate a stale writer updating network_connections without touching network_hourly_stats
const rawDb = openNetworkDatabase();
try {
  rawDb.prepare("UPDATE network_connections SET upload_bytes = upload_bytes + 500000 WHERE id = 'conn-qqmusic-proxy'").run();
} finally {
  rawDb.close();
}
const reconciled = queryNetworkStore({ window: '24h' }, t0 + 6500);
assert.equal(reconciled.periodStats.today.totalBytes, reconciled.totals.totalBytes, 'Self-healing rollup reconciliation eliminates drift between period stats and connection totals.');

// 4d. Global-mode & Direct-mode overrides are separated from real rule-mode anomalies
const globalIngest = ingestMihomoConnections([
  {
    id: 'conn-global-qq',
    metadata: { network: 'tcp', type: 'TUN', host: 'imap.qq.com', destinationIP: '183.47.101.1', destinationPort: '993', sourcePort: '55001', process: 'unknown' },
    upload: 800,
    download: 3200,
    start: new Date(t0 + 6600).toISOString(),
    chains: ['🇺🇸 美国 02', 'GLOBAL'],
    rule: '',
    rulePayload: '',
  },
  {
    id: 'conn-direct-mode-ai',
    metadata: { network: 'tcp', type: 'TUN', host: 'api.openai.com', destinationIP: '104.18.1.2', destinationPort: '443', sourcePort: '55002', process: 'codex.exe' },
    upload: 400,
    download: 1200,
    start: new Date(t0 + 6600).toISOString(),
    chains: ['DIRECT'],
    rule: '',
    rulePayload: '',
  },
], new Map(), t0 + 6800, 'global');
assert.equal(globalIngest.anomalyCount, 0, 'Global/Direct mode overrides must not inflate real rule-mode anomalyCount.');
assert.equal(globalIngest.modeOverrideCount, 2, 'Both GLOBAL and empty-rule DIRECT overrides are classified as mode overrides.');

const afterOverrides = queryNetworkStore({ window: '24h', logFromMs: todayStartMs, logToMs: t0 + 7000, logRoute: 'override' }, t0 + 7000);
assert.equal(afterOverrides.totals.anomalyConnections, 2, 'Rule-mode anomaly count remains strictly 2 (unaffected by GLOBAL/DIRECT overrides).');
assert.equal(afterOverrides.totals.modeOverrideConnections, 2, 'Totals track modeOverrideConnections separately.');
assert.equal(afterOverrides.totals.activeModeOverrideConnections, 2);
assert.equal(afterOverrides.modeOverrides.length, 2);
assert.equal(afterOverrides.usageLog.items.length, 2, 'Usage log override filter returns only mode-override rows.');
assert.equal(afterOverrides.usageLog.items.find((r) => r.id === 'conn-global-qq')?.modeOverride, 'global');
assert.equal(afterOverrides.usageLog.items.find((r) => r.id === 'conn-direct-mode-ai')?.modeOverride, 'direct');
assert.ok(!afterOverrides.directCandidates.some((c) => c.process === 'unknown'), 'Global-mode unknown process is never suggested as a PROCESS-NAME direct candidate.');

// 5. Retroactive anomaly re-evaluation + custom expectation + script generation
const weixinExp = defaults.find((e) => e.pattern === 'Weixin.exe');
const weixinDomainExp = defaults.find((e) => e.pattern === 'weixin.qq.com');
const qqDomainExp = defaults.find((e) => e.pattern === 'qq.com');
assert.ok(weixinExp && weixinDomainExp && qqDomainExp);
toggleExpectation(weixinExp.id, false);
toggleExpectation(weixinDomainExp.id, false);
// Still flagged via parent domain suffix qq.com
assert.equal(queryNetworkStore({ window: '24h' }, t0 + 5000).totals.anomalyConnections, 2);
toggleExpectation(qqDomainExp.id, false);
assert.equal(queryNetworkStore({ window: '24h' }, t0 + 5000).totals.anomalyConnections, 1);
toggleExpectation(weixinExp.id, true);
toggleExpectation(weixinDomainExp.id, true);
toggleExpectation(qqDomainExp.id, true);
assert.equal(queryNetworkStore({ window: '24h' }, t0 + 5000).totals.anomalyConnections, 2);

upsertExpectation({
  targetKind: 'process',
  pattern: 'Cursor.exe',
  expectedRoute: 'proxy',
  targetGroup: 'OpenAI',
  label: 'Cursor IDE',
});
const script = generateGlobalExtendScript(listExpectations(), 'OpenAI');
assert.ok(script.includes('function main(config, profileName)'));
assert.ok(script.includes('"PROCESS-NAME,Weixin.exe,DIRECT"'));
assert.ok(script.includes('"PROCESS-NAME,Cursor.exe," + aiGroup'));
assert.ok(script.includes('config["find-process-mode"] = "strict";'));
assert.ok(script.includes('wnc_direct:'));
assert.ok(script.includes('wnc_proxy:'));
assert.ok(script.includes('wnc_process_direct:'));
assert.ok(script.includes('wnc_process_proxy:'));
assert.ok(script.includes('proxy: "DIRECT"'));
assert.ok(script.includes('"RULE-SET,wnc_direct,DIRECT"'));
assert.ok(script.includes('"RULE-SET,wnc_proxy," + aiGroup'));
assert.ok(script.includes('"RULE-SET,wnc_process_direct,DIRECT"'));
assert.ok(script.includes('"RULE-SET,wnc_process_proxy," + aiGroup'));

// 5b. Dynamic YAML rule-set rendering & root domain suggestion
assert.equal(extractSuggestedRootDomain('www.bing.com'), 'bing.com');
assert.equal(extractSuggestedRootDomain('mail.tsinghua.edu.cn'), 'tsinghua.edu.cn');
assert.equal(extractSuggestedRootDomain('news.bbc.co.uk'), 'bbc.co.uk');
const directYaml = renderDomainRuleSetYaml(listExpectations(), 'direct');
assert.ok(directYaml.includes('payload:\n') && directYaml.includes('"+.qq.com"'));
const proxyYaml = renderDomainRuleSetYaml(listExpectations(), 'proxy');
assert.ok(proxyYaml.includes('"+.openai.com"'));
const emptyYaml = renderDomainRuleSetYaml([], 'direct');
assert.ok(emptyYaml.includes('"+.wnc-placeholder.invalid"'), 'Empty rule-set includes RFC 2606 safe placeholder.');
const procDirectYaml = renderProcessRuleSetYaml(listExpectations(), 'direct');
assert.ok(procDirectYaml.includes('"PROCESS-NAME,Weixin.exe"'));
const procProxyYaml = renderProcessRuleSetYaml(listExpectations(), 'proxy');
assert.ok(procProxyYaml.includes('"PROCESS-NAME,Cursor.exe"'));
const emptyProcYaml = renderProcessRuleSetYaml([], 'direct');
assert.ok(emptyProcYaml.includes('"PROCESS-NAME,__wnc_placeholder__.invalid"'));
const procRuleSetAudits = auditRuntimeRules(listExpectations(), {
  ...runtime,
  customTopRules: [
    'RULE-SET,wnc_direct,DIRECT',
    'RULE-SET,wnc_proxy,OpenAI',
    'RULE-SET,wnc_process_direct,DIRECT',
    'RULE-SET,wnc_process_proxy,OpenAI',
  ],
});
assert.equal(procRuleSetAudits.find((a) => a.pattern === 'TIM.exe')?.status, 'ok');
assert.equal(procRuleSetAudits.find((a) => a.pattern === 'Cursor.exe')?.status, 'ok');

upsertExpectation({ targetKind: 'domain', pattern: 'example-chrome-test.org', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'Chrome Test' });
assert.equal(listExpectations().some((e) => e.pattern === 'example-chrome-test.org'), true);
const removedDom = deleteDomainExpectationByPattern('example-chrome-test.org');
assert.equal(removedDom.removed, true);
assert.equal(listExpectations().some((e) => e.pattern === 'example-chrome-test.org'), false);

// 5c. Chrome extension manifest & files sanity check
const extRoot = join(process.cwd(), 'extensions', 'wnc-clash-bridge');
const manifest = JSON.parse(readFileSync(join(extRoot, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
for (const rel of ['background.js', 'popup.html', 'popup.css', 'popup.js', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png']) {
  assert.equal(existsSync(join(extRoot, rel)), true, `Extension asset ${rel} exists.`);
}

const cursorExp = listExpectations().find((e) => e.pattern === 'Cursor.exe');
assert.ok(cursorExp);
deleteExpectation(cursorExp.id);
assert.equal(listExpectations().some((e) => e.pattern === 'Cursor.exe'), false);

// 6. Live mock Mihomo HTTP External Controller end-to-end verification (including rule-provider hot-reload, mode & proxy switching)
const closedIds = [];
const reloadedProviders = [];
let mockMode = 'rule';
let mockOpenAiNow = '🇯🇵 日本 01';
const mockServer = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer test-mihomo-secret') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Unauthorized' }));
    return;
  }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const bodyText = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'GET' && req.url === '/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: 'v1.19.2-mock', meta: true }));
      return;
    }
    if (req.method === 'GET' && req.url === '/configs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ mode: mockMode, 'mixed-port': 7890, 'find-process-mode': 'strict', tun: { enable: true } }));
      return;
    }
    if (req.method === 'PATCH' && req.url === '/configs') {
      const body = JSON.parse(bodyText || '{}');
      if (body.mode) mockMode = body.mode;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/proxies') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        proxies: {
          OpenAI: { name: 'OpenAI', type: 'Selector', now: mockOpenAiNow, all: ['🇯🇵 日本 01', '🇺🇸 美国 02'] },
          Proxy: { name: 'Proxy', type: 'Selector', now: '🇸🇬 新加坡 01', all: ['🇸🇬 新加坡 01'] },
        },
      }));
      return;
    }
    if (req.method === 'PUT' && req.url === '/proxies/OpenAI') {
      const body = JSON.parse(bodyText || '{}');
      if (body.name) mockOpenAiNow = body.name;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/providers/rules') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        providers: {
          wnc_direct: { name: 'wnc_direct', ruleCount: 6 },
          wnc_proxy: { name: 'wnc_proxy', ruleCount: 5 },
        },
      }));
      return;
    }
    if (req.method === 'PUT' && req.url?.startsWith('/providers/rules/')) {
      reloadedProviders.push(decodeURIComponent(req.url.slice('/providers/rules/'.length)));
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/connections') {
      const active = closedIds.includes('live-conn-1') ? [] : [{
        id: 'live-conn-1',
        metadata: { network: 'tcp', type: 'TUN', host: 'api.openai.com', destinationIP: '104.18.1.2', destinationPort: '443', sourcePort: '53000', process: 'codex.exe' },
        upload: 4096,
        download: 32768,
        start: new Date().toISOString(),
        chains: ['🇯🇵 日本 01', 'OpenAI'],
        rule: 'PROCESS-NAME',
        rulePayload: 'codex.exe',
      }];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uploadTotal: 4096, downloadTotal: 32768, memory: 64 * 1024 * 1024, connections: active }));
      return;
    }
    if (req.method === 'DELETE' && req.url?.startsWith('/connections/')) {
      closedIds.push(decodeURIComponent(req.url.slice('/connections/'.length)));
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
});

await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
try {
  const addr = mockServer.address();
  const mockUrl = `http://127.0.0.1:${addr.port}`;

  const badSecretTest = await testNetworkController({ controllerMode: 'http', controllerUrl: mockUrl, controllerSecret: 'wrong' });
  assert.equal(badSecretTest.connected, false);
  assert.match(badSecretTest.error || '', /Unauthorized/i);

  const okTest = await testNetworkController({ controllerMode: 'http', controllerUrl: mockUrl, controllerSecret: 'test-mihomo-secret' });
  assert.equal(okTest.connected, true);
  assert.equal(okTest.version, 'v1.19.2-mock');
  assert.equal(okTest.activeConnections, 1);

  clearNetworkHistory('all');
  saveNetworkSettings({
    controllerMode: 'http',
    controllerUrl: mockUrl,
    controllerSecret: 'test-mihomo-secret',
    preferredAiGroup: 'OpenAI',
  });

  const polled = await pollNetworkOnce(true);
  assert.equal(polled.connected, true);
  assert.equal(polled.activeConnections, 1);

  const snap = await buildNetworkSnapshot({ window: '24h' }, { pollIfStale: false });
  assert.equal(snap.status.connected, true);
  assert.equal(snap.resolvedAiGroup, 'OpenAI');
  assert.equal(snap.proxyGroups.find((g) => g.name === 'OpenAI')?.now, '🇯🇵 日本 01');
  assert.deepEqual(snap.proxyGroups.find((g) => g.name === 'OpenAI')?.all, ['🇯🇵 日本 01', '🇺🇸 美国 02']);
  assert.equal(snap.ruleProviders.hotReloadReady, true);
  assert.equal(snap.ruleProviders.wncDirectCount, 6);
  assert.equal(snap.connections.length, 1);
  assert.equal(snap.connections[0].process, 'codex.exe');
  assert.equal(snap.connections[0].routeKind, 'proxy');
  assert.equal(snap.connections[0].anomaly, false);

  const modeRes = await changeProxyMode('global');
  assert.equal(modeRes.ok, true);
  assert.equal(mockMode, 'global');
  await changeProxyMode('rule');
  assert.equal(mockMode, 'rule');

  const switchRes = await switchProxyNode('OpenAI', '🇺🇸 美国 02');
  assert.equal(switchRes.ok, true);
  assert.equal(mockOpenAiNow, '🇺🇸 美国 02');

  const reloadRes = await triggerRuleProvidersReload();
  assert.equal(reloadRes.ok, true);
  assert.deepEqual(reloadRes.reloaded, ['wnc_direct', 'wnc_proxy']);
  assert.deepEqual(reloadedProviders, ['wnc_direct', 'wnc_proxy']);

  const closedByDomain = await closeDomainConnections('openai.com');
  assert.equal(closedByDomain.closed, 1);
  assert.deepEqual(closedIds, ['live-conn-1']);
  const closedAgain = await closeTrackedConnection('live-conn-1');
  assert.equal(closedAgain.ok, true);
  const afterClose = await buildNetworkSnapshot({ window: '24h' }, { pollIfStale: false });
  assert.equal(afterClose.totals.activeConnections, 0);
  assert.equal(afterClose.totals.totalConnections, 1, 'Closed connection stays in SQLite history.');

  // 8. Static Clash rule matching for extension bridge + non-retroactive anomaly re-evaluation
  const openAiRuleMatch = matchDomainInClashVergeRules('api.openai.com');
  assert.equal(openAiRuleMatch?.ruleType, 'DOMAIN-SUFFIX');
  assert.equal(openAiRuleMatch?.target, 'OpenAI');
  assert.equal(openAiRuleMatch?.routeKind, 'proxy');
  const localhostMatch = matchDomainInClashVergeRules('localhost');
  assert.equal(localhostMatch?.routeKind, 'direct');

  const pastTs = Date.now() - 60_000;
  ingestMihomoConnections([
    {
      id: 'conn-javaw-past',
      metadata: { network: 'tcp', type: 'TUN', host: 'www.yawcam.com', destinationIP: '1.2.3.4', destinationPort: '443', sourcePort: '55111', process: 'javaw.exe' },
      upload: 400,
      download: 8000,
      start: new Date(pastTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy'],
      rule: 'MATCH',
      rulePayload: '',
    },
  ], new Map(), pastTs + 1000);
  ingestMihomoConnections([], new Map(), pastTs + 2000); // close it in the past
  upsertExpectation({ targetKind: 'process', pattern: 'javaw.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'Yawcam Ai' });
  const afterNewRule = queryNetworkStore({ window: '24h' }, Date.now());
  const pastJavaw = afterNewRule.connections.find((c) => c.id === 'conn-javaw-past');
  assert.equal(pastJavaw?.expectedRoute, 'direct');
  assert.equal(pastJavaw?.anomaly, false, 'Historical closed connection predating newly added rule must not retroactively trigger anomaly.');
  assert.ok(!afterNewRule.directCandidates.some((c) => c.process === 'javaw.exe'), 'Resolved expected-direct app with zero post-rule anomalies must expire from Direct optimization suggestions.');

  // Also test: a post-process-rule closed proxy leak expires once a newer matching domain direct rule is added,
  // OR once a newer DIRECT connection succeeds on the same (process, host).
  const afterProcTs = Date.now() + 20;
  ingestMihomoConnections([
    {
      id: 'conn-javaw-mid',
      metadata: { network: 'tcp', type: 'TUN', host: 'www.yawcam.com', destinationIP: '1.2.3.4', destinationPort: '443', sourcePort: '55112', process: 'javaw.exe' },
      upload: 400,
      download: 8000,
      start: new Date(afterProcTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy'],
      rule: 'MATCH',
      rulePayload: '',
    },
  ], new Map(), afterProcTs + 10);
  ingestMihomoConnections([], new Map(), afterProcTs + 20);
  const midSnap = queryNetworkStore({ window: '24h' }, afterProcTs + 30);
  assert.equal(midSnap.connections.find((c) => c.id === 'conn-javaw-mid')?.anomaly, true, 'Post-rule proxy leak is flagged before domain direct rule is added.');
  await new Promise((r) => setTimeout(r, 40));
  upsertExpectation({ targetKind: 'domain', pattern: 'yawcam.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'Yawcam Domain' });
  const afterDomainFix = queryNetworkStore({ window: '24h' }, Date.now());
  assert.equal(afterDomainFix.connections.find((c) => c.id === 'conn-javaw-mid')?.anomaly, false, 'Adding newer matching domain direct rule expires older closed proxy anomaly.');
  assert.ok(!afterDomainFix.directCandidates.some((c) => c.process === 'javaw.exe'), 'After domain direct fix expires the anomaly, javaw.exe also expires from Direct suggestions.');

  // 9. Guardrails for `unknown` process bucket: never inherits first row's domain route & forbids process-level rule
  assert.throws(
    () => upsertExpectation({ targetKind: 'process', pattern: 'unknown', expectedRoute: 'direct' }),
    /unknown/i,
    'Setting a process-level rule on placeholder unknown must be rejected.',
  );
  const unkTs = Date.now() + 100;
  ingestMihomoConnections([
    {
      id: 'conn-unk-qq',
      metadata: { network: 'tcp', type: 'TUN', host: 'masterconn2.qq.com', destinationIP: '183.47.101.1', destinationPort: '443', sourcePort: '56101', process: '' },
      upload: 200,
      download: 1200,
      start: new Date(unkTs).toISOString(),
      chains: ['DIRECT'],
      rule: 'RuleSet',
      rulePayload: 'wnc_direct',
    },
    {
      id: 'conn-unk-gpt',
      metadata: { network: 'tcp', type: 'TUN', host: 'api.openai.com', destinationIP: '104.18.1.1', destinationPort: '443', sourcePort: '56102', process: '' },
      upload: 500,
      download: 9000,
      start: new Date(unkTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'OpenAI'],
      rule: 'RuleSet',
      rulePayload: 'wnc_proxy',
    },
  ], new Map(), unkTs + 10);
  const unkSnap = queryNetworkStore({ window: '24h' }, unkTs + 20);
  const unkProc = unkSnap.processes.find((p) => p.process === 'unknown');
  assert.ok(unkProc, 'unknown bucket exists');
  assert.equal(unkProc.expectedRoute, null, 'unknown bucket mixing qq.com (direct) + openai.com (proxy) must never inherit a process-wide expectedRoute.');

  // 10. Usage log request merging (`logMerge: true`) collapses repeated connections and sums counts & traffic
  const mergeTs = Date.now() + 200;
  ingestMihomoConnections([
    {
      id: 'conn-qq-hb-1',
      metadata: { network: 'tcp', type: 'TUN', host: 'masterconn2.qq.com', destinationIP: '183.47.101.1', destinationPort: '8081', sourcePort: '57101', process: '' },
      upload: 212,
      download: 26,
      start: new Date(mergeTs).toISOString(),
      chains: ['DIRECT'],
      rule: 'RuleSet',
      rulePayload: 'wnc_direct',
    },
    {
      id: 'conn-qq-hb-2',
      metadata: { network: 'tcp', type: 'TUN', host: 'masterconn2.qq.com', destinationIP: '183.47.101.1', destinationPort: '8081', sourcePort: '57102', process: '' },
      upload: 212,
      download: 26,
      start: new Date(mergeTs + 1000).toISOString(),
      chains: ['DIRECT'],
      rule: 'RuleSet',
      rulePayload: 'wnc_direct',
    },
    {
      id: 'conn-qq-hb-3',
      metadata: { network: 'tcp', type: 'TUN', host: 'masterconn2.qq.com', destinationIP: '183.47.101.1', destinationPort: '8081', sourcePort: '57103', process: '' },
      upload: 212,
      download: 26,
      start: new Date(mergeTs + 2000).toISOString(),
      chains: ['DIRECT'],
      rule: 'RuleSet',
      rulePayload: 'wnc_direct',
    },
  ], new Map(), mergeTs + 2500);
  const mergedLog = queryNetworkStore({
    window: '24h',
    logFromMs: mergeTs - 5000,
    logToMs: mergeTs + 5000,
    logQ: 'masterconn2.qq.com',
    logMerge: true,
  }, mergeTs + 3000).usageLog;
  assert.equal(mergedLog.merged, true);
  assert.equal(mergedLog.rawTotal, 4, 'Includes 1 earlier port-443 + 3 port-8081 connections.');
  assert.equal(mergedLog.total, 2, 'Port 8081 heartbeats merge into 1 group, separate from port 443.');
  const hbGroup = mergedLog.items.find((i) => i.dstPort === '8081');
  assert.ok(hbGroup);
  assert.equal(hbGroup.mergedCount, 3);
  assert.equal(hbGroup.uploadBytes, 636);
  assert.equal(hbGroup.downloadBytes, 78);

  // 11. Long-lived TCP connection started BEFORE rule creation (`firstSeenMs < createdMs`)
  //     that closes AFTER rule creation (`lastSeenMs > createdMs`) must auto-expire when closed,
  //     and deleteUsageLogEntries removes closed entries cleanly without deleting active connections.
  const longStart = Date.now() - 120_000;
  ingestMihomoConnections([
    {
      id: 'conn-outlook-long',
      metadata: { network: 'tcp', type: 'TUN', host: 'imap-mail.outlook.com', destinationIP: '52.98.1.1', destinationPort: '993', sourcePort: '58101', process: 'thunderbird.exe' },
      upload: 2700,
      download: 5300,
      start: new Date(longStart).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy'],
      rule: 'DomainSuffix',
      rulePayload: 'outlook.com',
    },
  ], new Map(), Date.now());
  upsertExpectation({ targetKind: 'domain', pattern: 'imap-mail.outlook.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'Outlook IMAP' });
  // Socket closes 50ms AFTER rule was created (like closeDomainConnections closing the old socket!)
  ingestMihomoConnections([], new Map(), Date.now() + 50);
  const afterLongClose = queryNetworkStore({ window: '24h' }, Date.now() + 100);
  const closedOutlook = afterLongClose.connections.find((c) => c.id === 'conn-outlook-long');
  assert.equal(closedOutlook?.active, false);
  assert.equal(closedOutlook?.anomaly, false, 'Pre-rule long-lived connection that closes after rule creation must expire based on firstSeenMs.');

  const delSingle = deleteUsageLogEntries({ scope: 'ids', ids: ['conn-outlook-long'] });
  assert.equal(delSingle, 1, 'Deletes single closed log entry by id.');
  const delGroup = deleteUsageLogEntries({
    scope: 'group',
    group: {
      process: 'unknown',
      hostApp: '',
      host: 'masterconn2.qq.com',
      dstPort: '8081',
      routeKind: 'direct',
      proxyGroup: 'DIRECT',
      exitNode: 'DIRECT',
      rule: 'RuleSet',
      rulePayload: 'wnc_direct',
      modeOverride: 'none',
    },
    filters: { logFromMs: mergeTs - 5000, logToMs: mergeTs + 5000 },
  }, mergeTs + 5000);
  assert.equal(delGroup, 3, 'Deletes all 3 closed rows in the merged masterconn2.qq.com:8081 group.');

  // 12. Process lock persistence hides Direct optimization suggestions & flags summary.locked
  const lockTs = Date.now() + 250;
  ingestMihomoConnections([
    {
      id: 'conn-chrome-lock-test',
      metadata: { network: 'tcp', type: 'TUN', host: 'www.bing.com', destinationIP: '204.79.197.200', destinationPort: '443', sourcePort: '58901', process: 'chrome.exe' },
      upload: 4000,
      download: 42000,
      start: new Date(lockTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy'],
      rule: 'MATCH',
      rulePayload: '',
    },
  ], new Map(), lockTs + 10);
  const beforeLockSnap = queryNetworkStore({ window: '24h' }, lockTs + 20);
  assert.ok(beforeLockSnap.directCandidates.some((c) => c.process === 'chrome.exe'), 'Unlocked chrome.exe appears in Direct suggestions.');
  const lockedList = setProcessLock('chrome.exe', true);
  assert.ok(lockedList.includes('chrome.exe'));
  const lockedSnap = queryNetworkStore({ window: '24h' }, lockTs + 30);
  assert.ok(lockedSnap.lockedProcesses.includes('chrome.exe'));
  const lockedChrome = lockedSnap.processes.find((p) => p.process === 'chrome.exe');
  assert.equal(lockedChrome?.locked, true);
  assert.ok(!lockedSnap.directCandidates.some((c) => c.process === 'chrome.exe'), 'Locked process is excluded from Direct optimization suggestions.');
  const unlockedList = setProcessLock('chrome.exe', false);
  assert.ok(!unlockedList.includes('chrome.exe'));

  // 13. Closed heartbeat compaction preserves exact connection counts & bytes while shrinking row count,
  //     and lightweight buildNetworkBridgeSummary + findRecentConnectionForHost avoid full-table scans.
  const cmpBase = Date.now() - 300_000; // 5 min ago (older than 2 min safety guard)
  const hbRows = Array.from({ length: 6 }, (_, i) => ({
    id: `conn-qq-compact-${i}`,
    metadata: { network: 'tcp', type: 'TUN', host: 'hb.compact.qq.com', destinationIP: '183.47.101.9', destinationPort: '8081', sourcePort: String(59100 + i), process: '' },
    upload: 212,
    download: 26,
    start: new Date(cmpBase + i * 500).toISOString(),
    chains: ['DIRECT'],
    rule: 'RuleSet',
    rulePayload: 'wnc_direct',
  }));
  ingestMihomoConnections(hbRows, new Map(), cmpBase + 3000);
  ingestMihomoConnections([], new Map(), cmpBase + 4000); // close all 6
  const dbBeforeCmp = openNetworkDatabase();
  let cmpResult;
  let remainingRows = 0;
  try {
    cmpResult = compactClosedHeartbeatConnections(dbBeforeCmp, Date.now());
    remainingRows = Number(dbBeforeCmp.prepare("SELECT COUNT(*) AS cnt FROM network_connections WHERE host = 'hb.compact.qq.com'").get()?.cnt ?? 0);
  } finally {
    dbBeforeCmp.close();
  }
  assert.equal(cmpResult.groupsCompacted, 1, 'Compacts 6 small closed heartbeat rows into 1 group.');
  assert.equal(cmpResult.rowsRemoved, 5, 'Removes 5 redundant rows while keeping 1 summary row.');
  assert.equal(remainingRows, 1, 'Only 1 compacted row remains in SQLite for hb.compact.qq.com.');
  const cmpLog = queryNetworkStore({
    window: '24h',
    logFromMs: cmpBase - 10_000,
    logToMs: Date.now() + 10_000,
    logQ: 'hb.compact.qq.com',
    logMerge: true,
  }, Date.now()).usageLog;
  assert.equal(cmpLog.rawTotal, 6, 'Merged usage log rawTotal preserves original 6 hits via SUM(hit_count).');
  assert.equal(cmpLog.items.length, 1);
  assert.equal(cmpLog.items[0].mergedCount, 6);
  assert.equal(cmpLog.items[0].uploadBytes, 212 * 6);
  assert.equal(cmpLog.items[0].downloadBytes, 26 * 6);

  const bridgeSummary = await buildNetworkBridgeSummary({ pollIfStale: false });
  assert.equal(bridgeSummary.resolvedAiGroup, 'OpenAI');
  assert.ok(Array.isArray(bridgeSummary.expectations) && bridgeSummary.expectations.length > 0);
  assert.equal(findRecentConnectionForHost('127.0.0.1'), null, 'Local IP returns null without wildcard scan.');
  assert.equal(findRecentConnectionForHost('hb.compact.qq.com')?.host, 'hb.compact.qq.com');

  // 14. Inspection-exempt mail client (mailmaster.exe) skips all anomaly/rule checks and Direct optimization nudges
  assert.throws(
    () => upsertExpectation({ targetKind: 'process', pattern: 'mailmaster.exe', expectedRoute: 'direct' }),
    /免检/,
    'Adding a process-level rule for exempt mailmaster.exe must be rejected.',
  );
  const mmTs = Date.now() + 400;
  ingestMihomoConnections([
    {
      id: 'conn-mm-jetbrains',
      metadata: { network: 'tcp', type: 'HTTPS', host: 'go.jetbrains.com', destinationIP: '3.164.1.1', destinationPort: '443', sourcePort: '59801', process: 'mailmaster.exe' },
      upload: 1200,
      download: 18000,
      start: new Date(mmTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy', 'Others'],
      rule: 'MATCH',
      rulePayload: '',
    },
    {
      id: 'conn-mm-qq-proxy',
      metadata: { network: 'tcp', type: 'HTTPS', host: 'weixin.qq.com', destinationIP: '101.91.1.1', destinationPort: '443', sourcePort: '59802', process: 'mailmaster.exe' },
      upload: 800,
      download: 4000,
      start: new Date(mmTs).toISOString(),
      chains: ['🇺🇸 美国 02', 'Proxy'],
      rule: 'MATCH',
      rulePayload: '',
    },
  ], new Map(), mmTs + 50);
  const mmSnap = queryNetworkStore({ window: '24h' }, mmTs + 100);
  const mmJet = mmSnap.connections.find((c) => c.id === 'conn-mm-jetbrains');
  const mmQq = mmSnap.connections.find((c) => c.id === 'conn-mm-qq-proxy');
  assert.equal(mmJet?.anomaly, false, 'mailmaster.exe external links skip anomaly inspection.');
  assert.equal(mmJet?.expectedRoute, null);
  assert.equal(mmQq?.anomaly, false, 'mailmaster.exe even skips domain-level anomaly inspection.');
  assert.equal(mmQq?.expectedRoute, null);
  assert.ok(!mmSnap.directCandidates.some((c) => c.process === 'mailmaster.exe'), 'mailmaster.exe is never suggested for Direct optimization.');
} finally {
  await new Promise((resolve) => mockServer.close(resolve));
}

console.log('Network tests passed: Clash Verge runtime config parsing, rule auditing, SQLite persistence, host-app attribution, anomaly detection, extend script generation, and live Mihomo External Controller API.');
