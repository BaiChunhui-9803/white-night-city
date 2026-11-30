const DEFAULT_BRIDGE_ORIGIN = 'http://127.0.0.1:4321';

let bridgeOrigin = DEFAULT_BRIDGE_ORIGIN;
let activeTabId = null;
let activeHost = '';
let scopeMode = 'root'; // 'root' | 'exact'
let currentBridge = null;
let currentTheme = 'dark';
let currentView = 'main'; // 'main' | 'rules'
let rulesFilter = 'all'; // 'all' | 'direct' | 'proxy'
let busy = false;

const $ = (id) => document.getElementById(id);

function formatRate(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let v = bps;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function applyTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = currentTheme;
  const btn = $('theme-btn');
  if (btn) {
    btn.textContent = currentTheme === 'dark' ? '☀' : '☾';
    btn.title = currentTheme === 'dark' ? '切换为浅色模式' : '切换为深色模式';
  }
}

function setStatus(text, tone = 'neutral') {
  const el = $('status-msg');
  el.textContent = text;
  el.title = text;
  el.dataset.tone = tone;
}

function extractHost(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function targetDomain() {
  if (!activeHost) return '';
  const root = currentBridge?.hostStatus?.rootDomain || activeHost;
  return scopeMode === 'root' ? root : activeHost;
}

function switchView(view) {
  currentView = view === 'rules' ? 'rules' : 'main';
  $('main-view').hidden = currentView !== 'main';
  $('rules-view').hidden = currentView !== 'rules';
  $('open-rules-btn').textContent = currentView === 'rules'
    ? '返回主页'
    : `规则集 (${(currentBridge?.domainRules || []).length})`;
}

async function fetchBridge(forceRefresh = false) {
  const params = new URLSearchParams();
  if (activeHost) params.set('host', activeHost);
  if (forceRefresh) params.set('refresh', '1');
  const res = await fetch(`${bridgeOrigin}/studio/network-bridge.json?${params.toString()}`, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.bridge) throw new Error(data.error || `HTTP ${res.status}`);
  currentBridge = data.bridge;
  render();
  void chrome.runtime.sendMessage({ type: 'refresh-badge' }).catch(() => {});
}

async function postBridge(payload) {
  busy = true;
  renderButtonsDisabled(true);
  try {
    const res = await fetch(`${bridgeOrigin}/studio/network-bridge.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, activeHost }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.bridge) currentBridge = data.bridge;
    setStatus(data.message || '操作已完成', data.hotReloaded === false ? 'warn' : 'ok');
    render();
    void chrome.runtime.sendMessage({ type: 'refresh-badge' }).catch(() => {});
  } catch (err) {
    setStatus(err instanceof Error ? err.message : '请求本地桥接服务失败', 'error');
  } finally {
    busy = false;
    renderButtonsDisabled(false);
  }
}

function renderButtonsDisabled(flag) {
  for (const el of document.querySelectorAll('button, select')) {
    if (['refresh-btn', 'reload-tab-btn', 'theme-btn', 'open-rules-btn', 'rules-back-btn'].includes(el.id)) continue;
    if (el.classList.contains('rules-filter-btn') || el.classList.contains('mini-btn')) continue;
    el.disabled = flag || (!currentBridge?.connected && el.id !== 'reload-providers-btn');
  }
}

function renderHeroAndRuleSet(b) {
  const hs = b.hostStatus;
  const isLocalHost = !activeHost || activeHost === '127.0.0.1' || activeHost === 'localhost';
  const domain = targetDomain();
  const canToggleScope = Boolean(!isLocalHost && hs && hs.rootDomain && hs.rootDomain !== hs.host);

  const hero = $('route-hero');
  const statePill = $('route-state-pill');
  const hostDisplay = $('host-display');
  const exitText = $('route-exit-text');
  const liveTag = $('route-live-tag');

  const rsBox = $('ruleset-box');
  const rsBadge = $('ruleset-badge');
  const rsSummary = $('ruleset-summary');
  const ruleHit = $('rule-hit-text');

  hostDisplay.textContent = activeHost || '非网页标签页';
  hostDisplay.title = activeHost || '请切换到 http/https 网页标签页';

  if (isLocalHost) {
    hero.dataset.tone = activeHost ? 'direct' : 'muted';
    statePill.dataset.tone = activeHost ? 'direct' : 'muted';
    statePill.textContent = activeHost ? '本地直连' : '不可配置';
    exitText.textContent = activeHost
      ? '回环地址 (127.0.0.1 / localhost) 默认直连保护'
      : '请切换到任意 http/https 网页后管理域名分流';
    exitText.title = exitText.textContent;
    liveTag.hidden = true;

    rsBox.dataset.included = 'false';
    rsBadge.dataset.tone = 'muted';
    rsBadge.textContent = activeHost ? '内建保护' : '无域名';
    rsSummary.textContent = activeHost ? '本地服务无需写入规则集，始终直连' : '当前页面不是可分流的外部站点';
    ruleHit.textContent = activeHost ? 'DOMAIN,localhost / IP-CIDR,127.0.0.0/8 → DIRECT' : '—';
  } else {
    const recent = hs?.recentConnection || null;
    const crs = hs?.customRuleSet || { included: false };
    const staticRule = hs?.clashRuleMatch || null;

    // 1. Determine current effective route (Live connection > Global/Direct mode > Custom ruleset > Static Clash rule)
    let routeTone = 'muted';
    let pillText = '待捕获';
    let exitDesc = '刷新网页后自动捕获实时出口';

    if (b.mode === 'global') {
      routeTone = 'warn';
      pillText = '全局代理';
      const node = recent?.exitNode || b.proxyGroups?.find((g) => g.name === 'GLOBAL')?.now || 'GLOBAL';
      exitDesc = `全局模式接管 → ${node}`;
    } else if (b.mode === 'direct') {
      routeTone = 'direct';
      pillText = '全局直连';
      exitDesc = '直连模式接管 → DIRECT';
    } else if (recent) {
      if (recent.routeKind === 'direct') {
        routeTone = 'direct';
        pillText = '正在直连';
        exitDesc = '出口：DIRECT（本机直连）';
      } else if (recent.routeKind === 'proxy') {
        routeTone = 'proxy';
        pillText = '正在代理';
        exitDesc = `节点：${recent.exitNode || recent.proxyGroup || b.resolvedAiGroup || 'Proxy'}`;
      } else {
        routeTone = 'warn';
        pillText = recent.routeKind.toUpperCase();
        exitDesc = `动作：${recent.exitNode || recent.routeKind}`;
      }
    } else if (crs.included) {
      routeTone = crs.expectedRoute === 'direct' ? 'direct' : 'proxy';
      pillText = crs.expectedRoute === 'direct' ? '规则直连' : '规则代理';
      exitDesc = crs.expectedRoute === 'direct'
        ? '已由直连规则集接管 → DIRECT'
        : `已由代理规则集接管 → ${crs.targetGroup || b.resolvedAiGroup || 'Proxy'}`;
    } else if (staticRule) {
      routeTone = staticRule.routeKind === 'direct' ? 'direct' : staticRule.routeKind === 'proxy' ? 'proxy' : 'warn';
      pillText = staticRule.routeKind === 'direct' ? '默认直连' : staticRule.routeKind === 'proxy' ? '默认代理' : '默认拒绝';
      exitDesc = `按订阅规则预计走 → ${staticRule.target}`;
    }

    hero.dataset.tone = routeTone;
    statePill.dataset.tone = routeTone;
    statePill.textContent = pillText;
    exitText.textContent = exitDesc;
    exitText.title = exitDesc;

    if (recent) {
      liveTag.hidden = false;
      liveTag.dataset.active = String(Boolean(recent.active));
      liveTag.textContent = recent.active ? '实时连接' : '近期记录';
    } else {
      liveTag.hidden = true;
    }

    // 2. Rule-Set membership clarity
    rsBox.dataset.included = String(Boolean(crs.included));
    if (crs.included) {
      const isDir = crs.expectedRoute === 'direct';
      rsBadge.dataset.tone = isDir ? 'direct' : 'proxy';
      rsBadge.textContent = isDir ? '已在直连集' : '已在代理集';
      const scopeHint = crs.matchScope === 'exact' ? '精确匹配' : '泛域名覆盖';
      rsSummary.textContent = `${crs.ruleSet} 包含 +.${crs.pattern}（${scopeHint}）`;
      rsSummary.title = rsSummary.textContent;
    } else {
      rsBadge.dataset.tone = 'warn';
      rsBadge.textContent = '规则集未收录';
      rsSummary.textContent = '自定义规则集不含此域名，可在下方一键添加';
      rsSummary.title = rsSummary.textContent;
    }

    // 3. Actual Clash rule hit info
    if (recent) {
      const rText = recent.rulePayload ? `${recent.rule}(${recent.rulePayload})` : (recent.rule || 'GLOBAL');
      ruleHit.textContent = `实测 ${rText}`;
      ruleHit.title = `Clash 实时命中规则：${rText}`;
    } else if (crs.included) {
      ruleHit.textContent = `RULE-SET,${crs.ruleSet},${crs.expectedRoute === 'direct' ? 'DIRECT' : (crs.targetGroup || b.resolvedAiGroup)}`;
      ruleHit.title = ruleHit.textContent;
    } else if (staticRule) {
      ruleHit.textContent = `订阅规则 #${staticRule.lineNumber}: ${staticRule.rule}`;
      ruleHit.title = ruleHit.textContent;
    } else {
      ruleHit.textContent = '暂未捕获命中规则（刷新网页即可实测）';
      ruleHit.title = ruleHit.textContent;
    }
  }

  // 4. Scope selector (clean non-overflowing labels)
  const scopeRow = $('scope-row');
  scopeRow.hidden = !canToggleScope;
  if (canToggleScope) {
    const rootBtn = $('scope-root');
    const exactBtn = $('scope-exact');
    rootBtn.setAttribute('aria-pressed', String(scopeMode === 'root'));
    rootBtn.textContent = `*.${hs.rootDomain}`;
    rootBtn.title = `作用于整个主域名 *.${hs.rootDomain}`;
    exactBtn.setAttribute('aria-pressed', String(scopeMode === 'exact'));
    exactBtn.textContent = '仅当前主机';
    exactBtn.title = `仅作用于精确子域名 ${hs.host}`;
  }

  // 5. Guided Action Buttons
  const crs = hs?.customRuleSet || { included: false };
  const includedPattern = crs.included ? String(crs.pattern || '').toLowerCase() : '';
  const matchesSelectedScope = crs.included && includedPattern === domain;
  const routeGrid = $('route-actions');
  const btnDirect = $('btn-direct');
  const btnProxy = $('btn-proxy');
  const btnDefault = $('btn-default');

  const showRemove = Boolean(!isLocalHost && crs.included);
  routeGrid.dataset.cols = showRemove ? '3' : '2';
  btnDefault.hidden = !showRemove;

  const aiGroup = b.resolvedAiGroup || 'Proxy';
  const dirTitle = btnDirect.querySelector('.btn-title');
  const prxTitle = btnProxy.querySelector('.btn-title');

  if (matchesSelectedScope && crs.expectedRoute === 'direct') {
    dirTitle.textContent = '已在直连集 ✓';
    prxTitle.textContent = '改为代理集';
    btnDirect.dataset.active = 'true';
    btnProxy.dataset.active = 'false';
  } else if (matchesSelectedScope && crs.expectedRoute === 'proxy') {
    dirTitle.textContent = '改为直连集';
    prxTitle.textContent = '已在代理集 ✓';
    btnDirect.dataset.active = 'false';
    btnProxy.dataset.active = 'true';
  } else {
    dirTitle.textContent = '+ 加入直连规则集';
    prxTitle.textContent = '+ 加入代理规则集';
    btnDirect.dataset.active = 'false';
    btnProxy.dataset.active = 'false';
  }

  $('direct-sub').textContent = domain ? `+.${domain} → DIRECT` : 'wnc_direct · DIRECT';
  $('proxy-group-sub').textContent = domain ? `+.${domain} → ${aiGroup}` : `wnc_proxy · ${aiGroup}`;
  btnDefault.title = crs.included ? `从 ${crs.ruleSet} 移除 +.${crs.pattern}` : '恢复 Clash 默认规则';

  btnDirect.disabled = busy || isLocalHost;
  btnProxy.disabled = busy || isLocalHost;
  btnDefault.disabled = busy || isLocalHost;

  // 6. Compact hot-reload status pill
  const hrPill = $('hotreload-pill');
  const rp = b.ruleProviders;
  if (rp?.hotReloadReady) {
    hrPill.dataset.tone = 'ok';
    hrPill.textContent = `热重载就绪 · 直连${rp.wncDirectCount}/代理${rp.wncProxyCount}`;
    hrPill.title = 'wnc_direct 与 wnc_proxy 已挂载至 Mihomo，切换后毫秒级自动热重载';
  } else {
    hrPill.dataset.tone = 'warn';
    hrPill.textContent = '待挂载 Script.js';
    hrPill.title = '请点右上角「监控台」→「规则审计与策略脚本」复制新版 Script.js 粘贴到 Clash Verge 并重载订阅一次';
  }
}

function renderGroups(b) {
  $('speed-text').textContent = `↑ ${formatRate(b.uploadRateBps)} · ↓ ${formatRate(b.downloadRateBps)}`;
  const gList = $('groups-list');
  gList.replaceChildren();

  const selectors = (b.proxyGroups || []).filter((g) => g.type === 'Selector' || (Array.isArray(g.all) && g.all.length > 0));
  if (selectors.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mono-dim';
    empty.textContent = '未读取到可切换策略组';
    gList.append(empty);
    return;
  }

  // Show Selector groups first (with inline dropdown), then compact non-selector groups (max 3 total to stay scrollbar-free)
  const ordered = [
    ...selectors.filter((g) => g.type === 'Selector'),
    ...selectors.filter((g) => g.type !== 'Selector'),
  ].slice(0, 3);

  for (const g of ordered) {
    const row = document.createElement('div');
    row.className = 'group-line';

    const name = document.createElement('span');
    name.className = 'group-name';
    name.textContent = g.name === b.resolvedAiGroup ? `${g.name} ★` : g.name;
    name.title = `${g.name} (${g.type})`;
    row.append(name);

    if (g.type === 'Selector' && Array.isArray(g.all) && g.all.length > 0) {
      const sel = document.createElement('select');
      sel.className = 'select';
      sel.title = g.now || g.name;
      sel.disabled = busy || !b.connected;
      for (const node of g.all) {
        const opt = document.createElement('option');
        opt.value = node;
        opt.textContent = node;
        if (node === g.now) opt.selected = true;
        sel.append(opt);
      }
      sel.addEventListener('change', () => {
        void postBridge({ action: 'select-proxy', group: g.name, name: sel.value });
      });
      row.append(sel);
    } else {
      const val = document.createElement('span');
      val.className = 'group-val';
      val.textContent = g.now || '—';
      val.title = `${g.name} (${g.type}): ${g.now || '—'}`;
      row.append(val);
    }

    gList.append(row);
  }
}

function renderRulesList(b) {
  const allRules = b.domainRules || [];
  $('rules-total-head').textContent = String(allRules.length);
  $('open-rules-btn').textContent = currentView === 'rules'
    ? '返回主页'
    : `规则集 (${allRules.length})`;

  const filtered = rulesFilter === 'all'
    ? allRules
    : allRules.filter((r) => r.expectedRoute === rulesFilter);

  const rList = $('rules-list');
  rList.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'rule-empty';
    empty.textContent = '当前筛选下暂无域名规则';
    rList.append(empty);
    return;
  }

  for (const r of filtered) {
    const item = document.createElement('div');
    item.className = 'rule-row';

    const left = document.createElement('div');
    left.className = 'rule-left';
    const badge = document.createElement('span');
    badge.className = 'rs-badge';
    badge.dataset.tone = r.expectedRoute === 'direct' ? 'direct' : 'proxy';
    badge.textContent = r.expectedRoute === 'direct' ? '直连' : '代理';
    const dom = document.createElement('span');
    dom.className = 'rule-domain';
    dom.textContent = `+.${r.pattern}`;
    dom.title = r.label ? `${r.pattern} (${r.label})` : r.pattern;
    left.append(badge, dom);

    const del = document.createElement('button');
    del.className = 'btn btn-xs';
    del.type = 'button';
    del.textContent = '移除';
    del.disabled = busy;
    del.addEventListener('click', () => {
      void postBridge({ action: 'set-domain-route', domain: r.pattern, route: 'default', closeExisting: true });
    });

    item.append(left, del);
    rList.append(item);
  }
}

function render() {
  const b = currentBridge;
  if (!b) return;

  // Header
  const dot = $('conn-dot');
  const sub = $('conn-sub');
  if (!b.connected) {
    dot.dataset.state = 'off';
    sub.textContent = 'Mihomo 未连接 · 请检查 Clash Verge';
  } else if (b.mode === 'global') {
    dot.dataset.state = 'warn';
    sub.textContent = `Mihomo ${b.version || ''} · 全局模式 · ${b.activeConnections} 连接`;
  } else {
    dot.dataset.state = 'ok';
    sub.textContent = `Mihomo ${b.version || ''} · 活跃 ${b.activeConnections} 条连接`;
  }
  sub.title = sub.textContent;
  $('open-city-btn').href = b.dashboardUrl || `${bridgeOrigin}/#studio/network/monitor`;

  // TUN chip & Mode buttons
  const tun = $('tun-badge');
  tun.textContent = b.tunEnabled ? 'TUN: ON' : 'TUN: OFF';
  tun.dataset.tone = b.tunEnabled ? 'ok' : 'warn';

  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === b.mode));
    btn.disabled = busy || !b.connected;
  }

  renderHeroAndRuleSet(b);
  renderGroups(b);
  renderRulesList(b);
}

async function init() {
  // Load saved origin + theme preference
  try {
    const saved = await chrome.storage.local.get(['bridgeOrigin', 'theme']);
    if (typeof saved.bridgeOrigin === 'string' && saved.bridgeOrigin.trim()) {
      bridgeOrigin = saved.bridgeOrigin.trim().replace(/\/+$/, '');
    }
    if (saved.theme === 'light' || saved.theme === 'dark') {
      applyTheme(saved.theme);
    } else {
      applyTheme(window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    }
  } catch {
    applyTheme('dark');
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  activeHost = extractHost(tab?.url || '');

  // Bind UI events
  $('theme-btn').addEventListener('click', () => {
    const next = currentTheme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    void chrome.storage.local.set({ theme: next }).catch(() => {});
  });

  $('refresh-btn').addEventListener('click', () => {
    setStatus('正在同步…');
    void fetchBridge(true)
      .then(() => setStatus('已同步最新状态', 'ok'))
      .catch((e) => setStatus(e.message, 'error'));
  });

  $('scope-root').addEventListener('click', () => { scopeMode = 'root'; render(); });
  $('scope-exact').addEventListener('click', () => { scopeMode = 'exact'; render(); });

  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (mode) void postBridge({ action: 'set-mode', mode });
    });
  }

  const applyRoute = (route) => {
    const hs = currentBridge?.hostStatus;
    const domain = route === 'default' && hs?.customRuleSet?.included && hs.customRuleSet.pattern
      ? hs.customRuleSet.pattern
      : targetDomain();
    if (!domain) return;
    const closeExisting = $('close-existing').checked;
    void postBridge({ action: 'set-domain-route', domain, route, closeExisting });
  };
  $('btn-direct').addEventListener('click', () => applyRoute('direct'));
  $('btn-proxy').addEventListener('click', () => applyRoute('proxy'));
  $('btn-default').addEventListener('click', () => applyRoute('default'));

  $('open-rules-btn').addEventListener('click', () => {
    switchView(currentView === 'rules' ? 'main' : 'rules');
  });
  $('rules-back-btn').addEventListener('click', () => switchView('main'));

  for (const btn of document.querySelectorAll('.rules-filter-btn')) {
    btn.addEventListener('click', () => {
      rulesFilter = btn.dataset.filter || 'all';
      for (const b of document.querySelectorAll('.rules-filter-btn')) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
      if (currentBridge) renderRulesList(currentBridge);
    });
  }

  $('reload-providers-btn').addEventListener('click', () => {
    void postBridge({ action: 'reload-providers' });
  });

  $('reload-tab-btn').addEventListener('click', () => {
    if (typeof activeTabId === 'number') {
      void chrome.tabs.reload(activeTabId, { bypassCache: false });
    }
  });

  try {
    await fetchBridge(false);
    setStatus('已连接本地桥接', 'ok');
  } catch (err) {
    $('conn-dot').dataset.state = 'off';
    $('conn-sub').textContent = '无法连接 127.0.0.1:4321';
    setStatus(err instanceof Error ? err.message : '连接失败', 'error');
  }
}

void init();
