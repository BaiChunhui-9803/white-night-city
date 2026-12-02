import '../styles/network.css';
import {
  isInspectionExemptProcess,
  type DirectOptimizationCandidate,
  type ExpectedRoute,
  type ExpectationTargetKind,
  type NetworkControllerMode,
  type NetworkRuntimeRuleAudit,
  type NetworkSnapshot,
  type PeriodTrafficSummary,
  type ProcessTrafficSummary,
  type RoutingExpectation,
  type TrafficConnectionRow,
  type TrendBucket,
  type TrendGranularity,
  type UsageLogRouteFilter,
  type UsageLogSort,
} from '../data/network-types';
import { element } from '../scripts/render-record';

const ENDPOINT = '/studio/network.json';
const BANNER_DISMISS_KEY = 'wnc-net-banner-dismiss-v1';
const CST_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 24 * 3600_000;

interface BannerDismissState {
  dismissedMode: 'global' | 'direct' | null;
  dismissedAnomalyLatestMs: number;
  dismissedAnomalyCount: number;
}

function loadBannerDismissState(): BannerDismissState {
  try {
    const raw = window.localStorage.getItem(BANNER_DISMISS_KEY);
    if (!raw) return { dismissedMode: null, dismissedAnomalyLatestMs: 0, dismissedAnomalyCount: 0 };
    const parsed = JSON.parse(raw) as Partial<BannerDismissState>;
    return {
      dismissedMode: parsed.dismissedMode === 'global' || parsed.dismissedMode === 'direct' ? parsed.dismissedMode : null,
      dismissedAnomalyLatestMs: typeof parsed.dismissedAnomalyLatestMs === 'number' && Number.isFinite(parsed.dismissedAnomalyLatestMs)
        ? parsed.dismissedAnomalyLatestMs
        : 0,
      dismissedAnomalyCount: typeof parsed.dismissedAnomalyCount === 'number' && Number.isFinite(parsed.dismissedAnomalyCount)
        ? parsed.dismissedAnomalyCount
        : 0,
    };
  } catch {
    return { dismissedMode: null, dismissedAnomalyLatestMs: 0, dismissedAnomalyCount: 0 };
  }
}

function saveBannerDismissState(state: BannerDismissState) {
  try {
    window.localStorage.setItem(BANNER_DISMISS_KEY, JSON.stringify(state));
  } catch {
    // Ignore blocked storage
  }
}

const NODE_COLORS = [
  '#63ace5',
  '#9c8ce8',
  '#dfc17f',
  '#56c7ad',
  '#e78b7d',
  '#8cd48c',
  '#d48ac5',
  '#8ca6b8',
];

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZone: 'Asia/Shanghai',
});

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZone: 'Asia/Shanghai',
});

type ActiveTab = 'apps' | 'log' | 'rules';
type PeriodKey = 'today' | 'week' | 'month';
type AppSortMode = 'proxy' | 'total' | 'connections';
type LogPreset = 'today' | '7d' | 'week' | '30d' | 'month' | 'custom';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatRate(bps: number): string {
  return formatBytes(bps) + '/s';
}

function formatClock(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return Date.now() - ms < 18 * 3600_000 ? timeFormat.format(ms) : dateTimeFormat.format(ms);
}

function formatFullTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const d = new Date(ms + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

function formatRangeStamp(ms: number): string {
  const d = new Date(ms + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function parseLocalDateTimeInput(val: string): number | null {
  const m = val.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0) - CST_OFFSET_MS;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0.0s';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

function presetBounds(preset: Exclude<LogPreset, 'custom'>, now = Date.now()): { fromMs: number; toMs: number } {
  const d = new Date(now + CST_OFFSET_MS);
  const todayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0) - CST_OFFSET_MS;
  if (preset === 'today') return { fromMs: todayStart, toMs: now };
  if (preset === '7d') return { fromMs: todayStart - 6 * DAY_MS, toMs: now };
  if (preset === 'week') {
    const dow = (d.getUTCDay() + 6) % 7;
    return { fromMs: todayStart - dow * DAY_MS, toMs: now };
  }
  if (preset === '30d') return { fromMs: todayStart - 29 * DAY_MS, toMs: now };
  const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0) - CST_OFFSET_MS;
  return { fromMs: monthStart, toMs: now };
}

function percent(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

export function mountNetworkMonitor(target: HTMLElement) {
  const lifetime = new AbortController();
  const root = element('div', 'net-console');
  target.append(root);

  // Dashboard & filter state
  let snapshot: NetworkSnapshot | null = null;
  let activeTab: ActiveTab = 'apps';
  let selectedPeriod: PeriodKey = 'today';
  let hoveredNodeIdx: number | null = null;
  let trendGranularity: TrendGranularity = 'minute';
  let isHoveringTrend = false;
  let appSortMode: AppSortMode = 'proxy';

  // Window filter for app stats
  let windowFilter: NetworkSnapshot['window'] = '24h';

  // Unified Usage Log & Live Connections filters (modeled after 通用日志)
  let logPreset: LogPreset = 'today';
  let logFromMs: number | null = null;
  let logToMs: number | null = null;
  let logDatePopoverOpen = false;
  let logProcess = '';
  let logGroup = 'all';
  let logRoute: UsageLogRouteFilter = 'all';
  let logOrder: UsageLogSort = 'time';
  let logMerge = true;
  let logQ = '';
  let logPage = 1;
  let logPageSize = 50;
  let armedBulkLogDelete = false;
  let bulkDeleteArmTimer: ReturnType<typeof setTimeout> | null = null;

  let autoRefresh = true;
  let showSettings = false;
  let busy = false;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;

  // Banner collapse & dismissal state (persisted in localStorage, auto-resets when mode returns to rule or new anomalies arrive)
  const bannerDismiss = loadBannerDismissState();
  let modeNoticeExpanded = false;
  let anomalyExpanded = false;

  // 1. Header Card
  const headerCard = element('section', 'net-card');
  const topBar = element('div', 'net-top-bar');
  const statusGroup = element('div', 'net-status-group');
  const connBadge = element('span', 'net-badge');
  const connDot = element('i', 'net-badge-dot');
  const connLabel = element('span', '', '正在检测 Clash Verge / Mihomo…');
  connBadge.append(connDot, connLabel);
  const endpointChip = element('span', 'net-chip', 'Endpoint: —');
  statusGroup.append(connBadge, endpointChip);

  const actions = element('div', 'net-actions');
  const windowSelect = element('select', 'net-select');
  windowSelect.setAttribute('aria-label', '应用统计窗口');
  for (const [val, label] of [
    ['1h', '窗口: 近 1 小时'],
    ['6h', '窗口: 近 6 小时'],
    ['24h', '窗口: 近 24 小时'],
    ['72h', '窗口: 近 72 小时'],
    ['all', '窗口: 全部保留'],
  ] as const) {
    const opt = element('option', '', label);
    opt.value = val;
    if (val === windowFilter) opt.selected = true;
    windowSelect.append(opt);
  }
  const autoBtn = element('button', 'net-button net-button-primary', '自动刷新: 开 (3s)');
  autoBtn.type = 'button';
  const syncBtn = element('button', 'net-button', '立即同步');
  syncBtn.type = 'button';
  const settingsBtn = element('button', 'net-button', '控制器设置');
  settingsBtn.type = 'button';
  actions.append(windowSelect, autoBtn, syncBtn, settingsBtn);
  topBar.append(statusGroup, actions);

  const runtimeChips = element('div', 'net-runtime-chips');
  const feedback = element('p', 'net-message', '正在读取本地 Clash Verge 运行时配置与连接账本…');
  feedback.setAttribute('role', 'status');
  headerCard.append(topBar, runtimeChips, feedback);

  // 2. Settings drawer & setup guide
  const settingsDrawer = element('section', 'net-drawer');
  settingsDrawer.hidden = true;
  const setupGuide = element('section', 'net-setup-guide');
  setupGuide.hidden = true;

  // 3. Period Statistics & Proxy Node Share Panel (RIGHT ABOVE KPI STRIP — Req #1)
  const periodPanel = element('section', 'net-period-panel');

  // 4. KPI Strip
  const kpiGrid = element('section', 'net-kpis');

  // 5. Mode Notice Banner (Global / Direct mode amber reminder) & Rule Anomaly Banner (Red)
  const modeNoticeBanner = element('section', 'net-alert-banner');
  modeNoticeBanner.dataset.tone = 'warn';
  modeNoticeBanner.hidden = true;
  const anomalyBanner = element('section', 'net-alert-banner');
  anomalyBanner.hidden = true;

  // 6. Interactive Multi-Granularity Trend Chart (Req #2)
  const trendCard = element('section', 'net-trend-card');

  // 7. Tabbed Workspace (Apps + Traffic Bar Chart, Usage Log & Live Connections, Rule Audit & Policy Script)
  const workspaceCard = element('section', 'net-card');
  const tabsBar = element('div', 'net-tabs');
  tabsBar.setAttribute('role', 'tablist');
  const tabBody = element('div', 'net-console');
  workspaceCard.append(tabsBar, tabBody);

  root.append(headerCard, settingsDrawer, setupGuide, periodPanel, kpiGrid, modeNoticeBanner, anomalyBanner, trendCard, workspaceCard);

  function setFeedback(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral') {
    feedback.textContent = text;
    feedback.dataset.tone = tone;
  }

  function effectiveLogBounds(): { fromMs: number; toMs: number } {
    if (logPreset !== 'custom') return presetBounds(logPreset);
    const fallback = presetBounds('today');
    return { fromMs: logFromMs ?? fallback.fromMs, toMs: logToMs ?? fallback.toMs };
  }

  function currentFilterObj() {
    const bounds = effectiveLogBounds();
    return {
      window: windowFilter,
      granularity: trendGranularity,
      logFromMs: bounds.fromMs,
      logToMs: bounds.toMs,
      logProcess: logProcess.trim(),
      logGroup,
      logRoute,
      logOrder,
      logMerge,
      logQ: logQ.trim(),
      logPage,
      logPageSize,
    };
  }

  function currentFilterParams() {
    const f = currentFilterObj();
    const params = new URLSearchParams({
      window: f.window,
      granularity: f.granularity,
      logFromMs: String(f.logFromMs),
      logToMs: String(f.logToMs),
      logRoute: f.logRoute,
      logOrder: f.logOrder,
      logMerge: f.logMerge ? '1' : '0',
      logPage: String(f.logPage),
      logPageSize: String(f.logPageSize),
    });
    if (f.logProcess) params.set('logProcess', f.logProcess);
    if (f.logGroup && f.logGroup !== 'all') params.set('logGroup', f.logGroup);
    if (f.logQ) params.set('logQ', f.logQ);
    return params;
  }

  async function fetchSnapshot(forceRefresh = false) {
    if (lifetime.signal.aborted) return;
    const params = currentFilterParams();
    if (forceRefresh) params.set('refresh', '1');
    try {
      const response = await fetch(`${ENDPOINT}?${params.toString()}`, { signal: lifetime.signal });
      const data = await response.json() as { snapshot?: NetworkSnapshot; error?: string };
      if (lifetime.signal.aborted) return;
      if (!response.ok || !data.snapshot) throw new Error(data.error || '无法读取网络监控数据。');
      snapshot = data.snapshot;
      renderAll();
    } catch (error) {
      if (!lifetime.signal.aborted) {
        setFeedback(error instanceof Error ? error.message : '加载网络监控失败。', 'error');
      }
    }
  }

  async function postAction<T extends Record<string, unknown> = Record<string, unknown>>(
    payload: Record<string, unknown>,
  ): Promise<T & { snapshot?: NetworkSnapshot; error?: string }> {
    busy = true;
    syncBtn.disabled = true;
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, filters: currentFilterObj() }),
        signal: lifetime.signal,
      });
      const data = await response.json().catch(() => ({})) as T & { snapshot?: NetworkSnapshot; error?: string };
      if (!response.ok) throw new Error(data.error || '操作失败。');
      if (data.snapshot) {
        snapshot = data.snapshot;
        renderAll();
      }
      return data;
    } finally {
      busy = false;
      syncBtn.disabled = false;
    }
  }

  function addQuickExpectation(targetKind: ExpectationTargetKind, pattern: string, expectedRoute: ExpectedRoute, label = '') {
    if (!pattern) return;
    const targetGroup = expectedRoute === 'direct' ? 'DIRECT' : (snapshot?.resolvedAiGroup || 'OpenAI');
    const routeLabel = expectedRoute === 'direct' ? 'DIRECT 直连' : `${targetGroup} 代理`;
    void postAction({
      action: 'upsert-expectation',
      targetKind,
      pattern,
      expectedRoute,
      targetGroup,
      label: label || pattern,
      enabled: true,
    }).then((res) => {
      if (targetKind === 'domain') {
        const closedNote = typeof res?.closedCount === 'number' && res.closedCount > 0 ? `，已断开 ${res.closedCount} 条旧连接` : '';
        setFeedback(
          res?.hotReloaded
            ? `已将域名 ${pattern} 设为「${routeLabel}」并毫秒热重载动态规则集${closedNote}。`
            : `已将域名 ${pattern} 设为「${routeLabel}」并写入策略账本。`,
          'ok',
        );
        return;
      }
      const audit = snapshot?.runtime.ruleAudits.find(
        (a) => a.targetKind === 'process' && a.pattern.toLowerCase() === pattern.toLowerCase(),
      );
      if (audit && audit.status !== 'ok') {
        setFeedback(
          `已将进程 ${pattern} 设为期望「${routeLabel}」。提示：进程规则 (PROCESS-NAME) 需在「规则审计与策略脚本」复制最新 Script.js 粘贴到 Clash Verge 重载一次后才能接管流量。`,
          'neutral',
        );
      } else {
        setFeedback(`已将进程 ${pattern} 设为期望「${routeLabel}」，并完成异常重评。`, 'ok');
      }
    }).catch((err: unknown) => {
      setFeedback(err instanceof Error ? err.message : '更新策略失败。', 'error');
    });
  }

  function toggleProcessLock(procKey: string, displayLabel: string, nextLocked: boolean) {
    if (!procKey) return;
    void postAction({
      action: 'toggle-process-lock',
      process: procKey,
      locked: nextLocked,
    }).then(() => {
      setFeedback(
        nextLocked
          ? `已锁定 ${displayLabel}：已隐藏「改直连 / 设直连」等快捷按钮并从转直连建议中排除（可随时解锁）。`
          : `已解锁 ${displayLabel}，已恢复快捷分流操作。`,
        'ok',
      );
    }).catch((err: unknown) => {
      setFeedback(err instanceof Error ? err.message : '更新锁定状态失败。', 'error');
    });
  }

  function jumpToLog(opts: { process?: string; group?: string; route?: UsageLogRouteFilter }) {
    if (opts.process !== undefined) logProcess = opts.process;
    if (opts.group !== undefined) logGroup = opts.group;
    if (opts.route !== undefined) logRoute = opts.route;
    logPage = 1;
    activeTab = 'log';
    void fetchSnapshot(false);
  }

  function renderHeader() {
    if (!snapshot) return;
    const { status, runtime } = snapshot;

    if (status.connected) {
      connBadge.dataset.tone = 'ok';
      const transportLabel = status.transport === 'pipe' ? 'Named Pipe' : 'HTTP API';
      connLabel.textContent = `Mihomo ${status.version ?? ''} 已连接 (${transportLabel})`;
      endpointChip.textContent = `${status.endpoint} · ↑ ${formatRate(status.uploadRateBps)} · ↓ ${formatRate(status.downloadRateBps)}`;
    } else {
      connBadge.dataset.tone = runtime.runtimeFound ? 'warn' : 'muted';
      connLabel.textContent = runtime.runtimeFound ? '配置审计 + 本地套接字预览（外部控制未开启）' : '未检测到 Clash Verge 配置';
      endpointChip.textContent = `建议控制器: ${runtime.suggestedControllerUrl}`;
    }

    runtimeChips.replaceChildren();
    const chip = (label: string, value: string, tone: 'ok' | 'warn' | 'neutral' = 'neutral') => {
      const node = element('span', 'net-chip');
      if (tone !== 'neutral') node.dataset.tone = tone;
      node.append(label + ': ', element('strong', '', value));
      runtimeChips.append(node);
    };

    const modeVal = status.mode ?? runtime.mode ?? '未知';
    chip('路由模式', modeVal, modeVal.toLowerCase() === 'rule' ? 'ok' : 'warn');
    chip('TUN 接管', (status.tunEnabled ?? runtime.tunEnabled) ? `ON (${runtime.tunStack ?? 'tun'})` : 'OFF',
      (status.tunEnabled ?? runtime.tunEnabled) ? 'ok' : 'warn');
    chip('系统代理', runtime.systemProxyEnabled ? `ON (:${status.mixedPort ?? runtime.mixedPort ?? 7890})` : 'OFF');
    const fpMode = status.findProcessMode ?? runtime.findProcessMode ?? '未开启';
    chip('进程识别', fpMode, fpMode.toLowerCase() === 'strict' ? 'ok' : 'warn');
    chip('全局扩展脚本', runtime.hasGlobalScript ? '已配置 Script.js' : '未配置', runtime.hasGlobalScript ? 'ok' : 'warn');
    chip('当前订阅', runtime.activeProfileName || runtime.activeProfileUid || '—');
    chip('AI 策略组', snapshot.resolvedAiGroup, 'ok');
    chip('运行时规则', `${runtime.totalRules.toLocaleString()} 条`);

    if (status.connected) {
      setFeedback(
        `实时连接与小时/节点长期账本已持久化至 local-content/network.sqlite · 最近同步 ${formatClock(status.lastSuccessAt)} · 活跃连接 ${status.activeConnections} 条。`,
        'ok',
      );
    } else if (runtime.runtimeFound) {
      setFeedback(
        `已实时审计 clash-verge.yaml 与全局扩展脚本；当前 Clash Verge「外部控制」处于关闭状态（${status.lastError ?? '未连接'}）。`,
        'neutral',
      );
    }
  }

  function renderSetupGuide() {
    if (!snapshot || snapshot.status.connected) {
      setupGuide.hidden = true;
      return;
    }
    setupGuide.hidden = false;
    setupGuide.replaceChildren();
    const head = element('div', 'net-top-bar');
    head.append(element('h4', '', '解锁实时精准流量监控（仅需开启 Clash Verge 官方「外部控制」）'));
    const btnGroup = element('div', 'net-actions');
    const openCfgBtn = element('button', 'net-button net-button-primary', showSettings ? '收起连接配置' : '配置地址与密钥');
    openCfgBtn.type = 'button';
    openCfgBtn.addEventListener('click', () => {
      showSettings = !showSettings;
      renderSettingsDrawer();
      renderSetupGuide();
    });
    const retestBtn = element('button', 'net-button', '重新探测控制器');
    retestBtn.type = 'button';
    retestBtn.addEventListener('click', () => {
      void postAction({ action: 'poll-now' }).then(() => {
        if (snapshot?.status.connected) setFeedback('已成功连接到 Mihomo External Controller！', 'ok');
      });
    });
    btnGroup.append(openCfgBtn, retestBtn);
    head.append(btnGroup);

    const steps = element('ol', 'net-setup-steps');
    steps.innerHTML = [
      '<li>打开 <strong>Clash Verge Rev</strong> → 左侧 <strong>设置</strong> → <strong>Clash 设置</strong> → 开启 <strong>外部控制 (External Controller)</strong>。</li>',
      `<li>确认监听地址为 <code>${snapshot.runtime.suggestedControllerUrl.replace(/^https?:\/\//, '')}</code>（仅本机回环监听），如有设置 <strong>API 密钥 (Secret)</strong> 则填入右侧「控制器设置」。</li>`,
      '<li>点击上方 <strong>重新探测控制器</strong>，本页将自动采集每个进程的 <code>DIRECT</code> / <code>节点链</code>、上下行流量并持久化到 <code>local-content/network.sqlite</code>。</li>',
    ].join('');
    setupGuide.append(head, steps);
  }

  function renderSettingsDrawer() {
    settingsDrawer.hidden = !showSettings;
    if (!showSettings || !snapshot) return;
    settingsDrawer.replaceChildren();

    const { settings, proxyGroups, runtime } = snapshot;
    const head = element('div', 'net-top-bar');
    head.append(element('h4', '', 'Mihomo External Controller 与持久化采集设置'));
    const closeBtn = element('button', 'net-button net-button-xs', '收起');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => { showSettings = false; renderSettingsDrawer(); renderSetupGuide(); });
    head.append(closeBtn);

    const form = element('form', 'net-console');
    const grid = element('div', 'net-form-grid');

    const modeField = element('div', 'net-field');
    const modeSelect = element('select', 'net-select');
    for (const [val, text] of [
      ['auto', '自动探测 (HTTP 优先，其次 Named Pipe)'],
      ['http', '仅 HTTP External Controller'],
      ['pipe', '仅 Clash Verge Named Pipe'],
    ] as const) {
      const opt = element('option', '', text);
      opt.value = val;
      if (settings.controllerMode === val) opt.selected = true;
      modeSelect.append(opt);
    }
    modeField.append(element('label', '', '连接方式'), modeSelect);

    const urlField = element('div', 'net-field');
    const urlInput = element('input', 'net-input');
    urlInput.type = 'text';
    urlInput.value = settings.controllerUrl;
    urlInput.placeholder = runtime.suggestedControllerUrl || 'http://127.0.0.1:9097';
    urlField.append(element('label', '', '外部控制地址 (留空则自动读取 Clash Verge 配置)'), urlInput);

    const secretField = element('div', 'net-field');
    const secretInput = element('input', 'net-input');
    secretInput.type = 'password';
    secretInput.autocomplete = 'off';
    secretInput.placeholder = settings.hasSecret
      ? `已保存 (${settings.secretHint})，留空保持不变`
      : (runtime.hasConfigSecret ? '留空将自动复用 clash-verge.yaml 中的密钥' : '可选：Bearer Secret');
    secretField.append(element('label', '', 'API Secret (可选)'), secretInput);

    const groupField = element('div', 'net-field');
    const groupSelect = element('select', 'net-select');
    const groupNames = [...new Set([settings.preferredAiGroup, snapshot.resolvedAiGroup, ...proxyGroups.map((g) => g.name)])].filter(Boolean);
    for (const name of groupNames) {
      const opt = element('option', '', name);
      opt.value = name;
      if (name === settings.preferredAiGroup) opt.selected = true;
      groupSelect.append(opt);
    }
    groupField.append(element('label', '', '默认 AI 代理策略组 (用于脚本生成)'), groupSelect);

    const intervalField = element('div', 'net-field');
    const intervalInput = element('input', 'net-input');
    intervalInput.type = 'number';
    intervalInput.min = '1500';
    intervalInput.max = '30000';
    intervalInput.step = '500';
    intervalInput.value = String(settings.pollIntervalMs);
    intervalField.append(element('label', '', '后台轮询间隔 (ms)'), intervalInput);

    const retentionField = element('div', 'net-field');
    const retentionInput = element('input', 'net-input');
    retentionInput.type = 'number';
    retentionInput.min = '1';
    retentionInput.max = '2160';
    retentionInput.value = String(settings.retentionHours);
    retentionField.append(element('label', '', '连接明细保留时长 (小时，默认 720h = 30天)'), retentionInput);

    grid.append(modeField, urlField, secretField, groupField, intervalField, retentionField);

    const footerRow = element('div', 'net-top-bar');
    const pollCheck = element('input', '');
    pollCheck.type = 'checkbox';
    pollCheck.checked = settings.pollEnabled;
    const pollLabel = element('label', 'net-check');
    pollLabel.append(pollCheck, '启用后台连接持久化采集（小时/节点统计长期保留 365 天）');

    const btnRow = element('div', 'net-actions');
    const testBtn = element('button', 'net-button', '测试连接');
    testBtn.type = 'button';
    const saveBtn = element('button', 'net-button net-button-primary', '保存设置');
    saveBtn.type = 'submit';
    const clearClosedBtn = element('button', 'net-button net-button-danger', '清理已关闭明细');
    clearClosedBtn.type = 'button';
    btnRow.append(testBtn, saveBtn, clearClosedBtn);
    footerRow.append(pollLabel, btnRow);

    const testResult = element('p', 'net-message', '');
    testResult.hidden = true;

    testBtn.addEventListener('click', () => {
      testResult.hidden = false;
      testResult.dataset.tone = 'neutral';
      testResult.textContent = '正在测试 Mihomo External Controller 连通性…';
      void postAction<{ test?: { connected: boolean; transport: string; endpoint: string; version: string | null; activeConnections: number; error: string | null } }>({
        action: 'test-connection',
        controllerMode: modeSelect.value as NetworkControllerMode,
        controllerUrl: urlInput.value.trim(),
        controllerSecret: secretInput.value.trim(),
      }).then((res) => {
        const t = res.test;
        if (t?.connected) {
          testResult.dataset.tone = 'ok';
          testResult.textContent = `连接成功！Mihomo ${t.version ?? ''} (${t.transport}: ${t.endpoint}) · 当前活跃连接 ${t.activeConnections} 条。`;
        } else {
          testResult.dataset.tone = 'error';
          testResult.textContent = `连接失败：${t?.error ?? '未响应'}（目标 ${t?.endpoint ?? '—'}）。`;
        }
      }).catch((err: unknown) => {
        testResult.dataset.tone = 'error';
        testResult.textContent = err instanceof Error ? err.message : '测试失败。';
      });
    });

    clearClosedBtn.addEventListener('click', () => {
      void postAction<{ removed?: number }>({ action: 'clear-history', mode: 'closed' }).then((res) => {
        setFeedback(`已清理 ${res.removed ?? 0} 条已关闭的连接明细（今日/本周/本月累计与节点统计已完整保留）。`, 'ok');
      }).catch((err: unknown) => {
        setFeedback(err instanceof Error ? err.message : '清理失败。', 'error');
      });
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void postAction({
        action: 'save-settings',
        controllerMode: modeSelect.value,
        controllerUrl: urlInput.value.trim(),
        controllerSecret: secretInput.value.trim(),
        preferredAiGroup: groupSelect.value,
        pollEnabled: pollCheck.checked,
        pollIntervalMs: Number(intervalInput.value),
        retentionHours: Number(retentionInput.value),
      }).then(() => {
        secretInput.value = '';
        setFeedback('控制器与采集设置已保存，并已触发一次立即同步。', 'ok');
      }).catch((err: unknown) => {
        setFeedback(err instanceof Error ? err.message : '保存设置失败。', 'error');
      });
    });

    form.append(grid, footerRow, testResult);
    settingsDrawer.append(head, form);
  }

  // Requirement #1: Period Statistics Panel (Today / Week / Month + Proxy Exit Node Share) ABOVE KPI Strip
  function renderPeriodPanel() {
    if (!snapshot) return;
    periodPanel.replaceChildren();

    const header = element('div', 'net-top-bar');
    header.append(element('h3', '', '周期流量统计与代理节点占比（今日 / 本周 / 本月）'));
    const seg = element('div', 'net-seg-group');
    for (const [key, label] of [['today', '今日节点占比'], ['week', '本周节点占比'], ['month', '本月节点占比']] as const) {
      const btn = element('button', 'net-seg-btn', label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(selectedPeriod === key));
      btn.addEventListener('click', () => {
        selectedPeriod = key;
        hoveredNodeIdx = null;
        renderPeriodPanel();
      });
      seg.append(btn);
    }
    header.append(seg);

    const grid = element('div', 'net-period-grid');

    // Left: Today / Week / Month Direct vs Proxy cards
    const cardsWrap = element('div', 'net-period-cards');
    const periods: { key: PeriodKey; data: PeriodTrafficSummary; scope: string }[] = [
      { key: 'today', data: snapshot.periodStats.today, scope: '今日 00:00 至今' },
      { key: 'week', data: snapshot.periodStats.week, scope: '本周一至今' },
      { key: 'month', data: snapshot.periodStats.month, scope: '本月 1 日至今' },
    ];

    for (const p of periods) {
      const card = element('button', 'net-period-card');
      card.type = 'button';
      card.dataset.selected = String(selectedPeriod === p.key);
      card.addEventListener('click', () => {
        selectedPeriod = p.key;
        hoveredNodeIdx = null;
        renderPeriodPanel();
      });

      const pHead = element('div', 'net-period-head');
      pHead.append(element('span', 'net-period-title', p.data.label), element('span', 'net-period-range', p.scope));

      const totalVal = element('strong', 'net-period-total', formatBytes(p.data.totalBytes));

      const bar = element('div', 'net-ratio-bar');
      const dSeg = element('div', 'net-ratio-direct');
      dSeg.style.width = `${p.data.directPct}%`;
      const pSeg = element('div', 'net-ratio-proxy');
      pSeg.style.width = `${p.data.proxyPct}%`;
      bar.append(dSeg, pSeg);

      const split = element('div', 'net-period-split');
      const r1 = element('div', 'net-period-row');
      r1.innerHTML = `<span class="net-dot-direct">■ 直连 DIRECT</span><span>${formatBytes(p.data.directBytes)} (${p.data.directPct}%)</span>`;
      const r2 = element('div', 'net-period-row');
      r2.innerHTML = `<span class="net-dot-proxy">■ 代理 PROXY</span><span>${formatBytes(p.data.proxyBytes)} (${p.data.proxyPct}%)</span>`;
      const r3 = element('div', 'net-sub-text', `↑ ${formatBytes(p.data.uploadBytes)} · ↓ ${formatBytes(p.data.downloadBytes)} · ${p.data.connCount.toLocaleString()} 连接`);
      split.append(r1, r2, r3);

      card.append(pHead, totalVal, bar, split);
      cardsWrap.append(card);
    }

    // Right: Proxy Node Traffic Share Donut + Ranked List
    const activePeriod = snapshot.periodStats[selectedPeriod];
    const nodeCard = element('div', 'net-node-card');
    const nHead = element('div', 'net-period-head');
    nHead.append(
      element('span', 'net-period-title', `${activePeriod.label}代理各节点流量占比`),
      element('span', 'net-period-range', activePeriod.nodes.length > 0
        ? `共 ${activePeriod.nodes.length} 个代理节点 · 合计 ${formatBytes(activePeriod.proxyBytes)}`
        : '暂无代理节点流量'),
    );
    nodeCard.append(nHead);

    if (activePeriod.nodes.length === 0) {
      nodeCard.append(element('div', 'net-empty', `${activePeriod.label}暂未记录到代理节点流量（仅直连或尚未采集）。`));
    } else {
      const body = element('div', 'net-node-body');

      // SVG Donut chart
      const donutWrap = element('div', 'net-donut-wrap');
      const r = 44;
      const cx = 61;
      const cy = 61;
      const circ = 2 * Math.PI * r;
      let offset = 0;

      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'net-donut-svg');
      svg.setAttribute('viewBox', '0 0 122 122');

      const bgRing = document.createElementNS(svgNS, 'circle');
      bgRing.setAttribute('cx', String(cx));
      bgRing.setAttribute('cy', String(cy));
      bgRing.setAttribute('r', String(r));
      bgRing.setAttribute('fill', 'none');
      bgRing.setAttribute('stroke', '#182830');
      bgRing.setAttribute('stroke-width', '14');
      svg.append(bgRing);

      const centerBox = element('div', 'net-donut-center');
      const centerVal = element('strong', '', formatBytes(activePeriod.proxyBytes));
      const centerSub = element('span', '', `${activePeriod.label}代理总量`);
      centerBox.append(centerVal, centerSub);

      const listWrap = element('div', 'net-node-list');
      const arcEls: SVGCircleElement[] = [];
      const rowEls: HTMLButtonElement[] = [];

      const updateHighlight = (idx: number | null) => {
        hoveredNodeIdx = idx;
        arcEls.forEach((el, i) => {
          el.setAttribute('stroke-width', idx === i ? '17' : '14');
          el.style.opacity = idx === null || idx === i ? '1' : '0.38';
        });
        rowEls.forEach((el, i) => {
          el.dataset.active = String(idx === i);
        });
        if (idx !== null && activePeriod.nodes[idx]) {
          const n = activePeriod.nodes[idx];
          centerVal.textContent = `${n.sharePct}%`;
          centerSub.textContent = n.exitNode;
        } else {
          centerVal.textContent = formatBytes(activePeriod.proxyBytes);
          centerSub.textContent = `${activePeriod.label}代理总量`;
        }
      };

      activePeriod.nodes.slice(0, 8).forEach((node, idx) => {
        const color = NODE_COLORS[idx % NODE_COLORS.length];
        const frac = Math.max(0.01, node.sharePct / 100);
        const segLen = Math.min(circ, frac * circ);
        const arc = document.createElementNS(svgNS, 'circle');
        arc.setAttribute('class', 'net-donut-arc');
        arc.setAttribute('cx', String(cx));
        arc.setAttribute('cy', String(cy));
        arc.setAttribute('r', String(r));
        arc.setAttribute('fill', 'none');
        arc.setAttribute('stroke', color);
        arc.setAttribute('stroke-width', '14');
        arc.setAttribute('stroke-dasharray', `${Math.max(1.5, segLen - 1.2).toFixed(2)} ${(circ - Math.max(1.5, segLen - 1.2)).toFixed(2)}`);
        arc.setAttribute('stroke-dashoffset', String(-offset));
        arc.setAttribute('transform', `rotate(-90 ${cx} ${cy})`);
        arc.addEventListener('mouseenter', () => updateHighlight(idx));
        arc.addEventListener('mouseleave', () => updateHighlight(null));
        arc.addEventListener('click', () => jumpToLog({ group: node.exitNode, route: 'proxy' }));
        svg.append(arc);
        arcEls.push(arc);
        offset += segLen;

        const row = element('button', 'net-node-item');
        row.type = 'button';
        row.title = `点击查看经由「${node.exitNode}」的使用日志`;
        const rHead = element('div', 'net-node-item-head');
        const nameWrap = element('span', 'net-node-name');
        const swatch = element('span', 'net-swatch');
        swatch.style.background = color;
        nameWrap.append(swatch, element('span', '', node.exitNode));
        const valText = element('span', '', `${node.sharePct}% · ${formatBytes(node.totalBytes)}`);
        rHead.append(nameWrap, valText);

        const track = element('div', 'net-node-bar-track');
        const fill = element('div', 'net-node-bar-fill');
        fill.style.width = `${Math.max(2, node.sharePct)}%`;
        fill.style.background = color;
        track.append(fill);

        const meta = element('div', 'net-sub-text', `${node.proxyGroup} · ${node.connCount} 连接 · ↑ ${formatBytes(node.uploadBytes)} / ↓ ${formatBytes(node.downloadBytes)}`);
        row.append(rHead, track, meta);
        row.addEventListener('mouseenter', () => updateHighlight(idx));
        row.addEventListener('mouseleave', () => updateHighlight(null));
        row.addEventListener('click', () => jumpToLog({ group: node.exitNode, route: 'proxy' }));
        listWrap.append(row);
        rowEls.push(row);
      });

      if (hoveredNodeIdx !== null && hoveredNodeIdx < activePeriod.nodes.length) {
        updateHighlight(hoveredNodeIdx);
      }

      donutWrap.append(svg, centerBox);
      body.append(donutWrap, listWrap);
      nodeCard.append(body);
    }

    grid.append(cardsWrap, nodeCard);
    periodPanel.append(header, grid);
  }

  function activeProxyMode(snap: NetworkSnapshot): 'global' | 'direct' | 'rule' | null {
    const raw = (snap.status.mode ?? snap.runtime.mode ?? '').trim().toLowerCase();
    if (raw === 'global' || raw === 'direct' || raw === 'rule') return raw;
    return null;
  }

  function latestAnomalyTimestamp(snap: NetworkSnapshot): number {
    let latest = 0;
    for (const row of snap.anomalies) {
      if (row.lastSeenMs > latest) latest = row.lastSeenMs;
    }
    return latest;
  }

  function isAnomalyBannerDismissed(snap: NetworkSnapshot): boolean {
    if (snap.anomalies.length === 0) return false;
    if (bannerDismiss.dismissedAnomalyCount <= 0 && bannerDismiss.dismissedAnomalyLatestMs <= 0) return false;
    const latest = latestAnomalyTimestamp(snap);
    return snap.totals.anomalyConnections <= bannerDismiss.dismissedAnomalyCount
      && latest <= bannerDismiss.dismissedAnomalyLatestMs + 1000;
  }

  function syncBannerDismissState(snap: NetworkSnapshot) {
    let dirty = false;
    const mode = activeProxyMode(snap);
    // Switching back to Rule mode automatically clears Global/Direct dismissal so the next Global session reminds once again
    if (mode === 'rule' && bannerDismiss.dismissedMode !== null) {
      bannerDismiss.dismissedMode = null;
      modeNoticeExpanded = false;
      dirty = true;
    } else if ((mode === 'global' || mode === 'direct') && bannerDismiss.dismissedMode && bannerDismiss.dismissedMode !== mode) {
      bannerDismiss.dismissedMode = null;
      modeNoticeExpanded = false;
      dirty = true;
    }
    if (snap.anomalies.length === 0 && (bannerDismiss.dismissedAnomalyCount > 0 || bannerDismiss.dismissedAnomalyLatestMs > 0)) {
      bannerDismiss.dismissedAnomalyCount = 0;
      bannerDismiss.dismissedAnomalyLatestMs = 0;
      anomalyExpanded = false;
      dirty = true;
    } else if (snap.anomalies.length > 0 && bannerDismiss.dismissedAnomalyCount > 0 && !isAnomalyBannerDismissed(snap)) {
      // A brand-new real rule-mode anomaly arrived -> resurface alert automatically
      bannerDismiss.dismissedAnomalyCount = 0;
      bannerDismiss.dismissedAnomalyLatestMs = 0;
      dirty = true;
    }
    if (dirty) saveBannerDismissState(bannerDismiss);
  }

  function renderKpis() {
    if (!snapshot) return;
    kpiGrid.replaceChildren();
    const { totals, status, runtime, socketPreview } = snapshot;

    const addKpi = (label: string, value: string, sub: string, tone: 'neutral' | 'ok' | 'warn' | 'danger' = 'neutral', extra?: HTMLElement) => {
      const card = element('div', 'net-kpi');
      if (tone !== 'neutral') card.dataset.tone = tone;
      card.append(
        element('span', 'net-kpi-label', label),
        element('strong', 'net-kpi-value', value),
        element('span', 'net-kpi-sub', sub),
      );
      if (extra) card.append(extra);
      kpiGrid.append(card);
    };

    const directPct = percent(totals.directBytes || totals.directConnections, (totals.directBytes + totals.proxyBytes) || (totals.directConnections + totals.proxyConnections));
    const proxyPct = totals.totalConnections > 0 ? 100 - directPct : 0;

    if (status.connected || totals.totalConnections > 0) {
      addKpi(
        '活跃 / 窗口累计连接',
        `${totals.activeConnections} / ${totals.totalConnections}`,
        `涉及 ${totals.distinctProcesses} 个进程 · 直连 ${totals.directConnections} · 代理 ${totals.proxyConnections}`,
      );
    } else {
      const viaProxyPort = socketPreview.filter((r) => r.classification === 'proxy-port').length;
      const viaFakeIp = socketPreview.filter((r) => r.classification === 'tun-fakeip').length;
      addKpi(
        '本地活跃套接字预览',
        `${socketPreview.length} 条`,
        `代理端口 ${viaProxyPort} · TUN Fake-IP ${viaFakeIp}`,
      );
    }

    const ratioBar = element('div', 'net-ratio-bar');
    const dirSeg = element('div', 'net-ratio-direct');
    dirSeg.style.width = `${directPct}%`;
    const prxSeg = element('div', 'net-ratio-proxy');
    prxSeg.style.width = `${proxyPct}%`;
    ratioBar.append(dirSeg, prxSeg);
    addKpi(
      '直连 vs 节点流量',
      totals.totalBytes > 0 ? `${directPct}% 直连 / ${proxyPct}% 节点` : '等待 Mihomo 流量',
      `直连 ${formatBytes(totals.directBytes)} · 代理 ${formatBytes(totals.proxyBytes)} · 总计 ${formatBytes(totals.totalBytes)}`,
      'neutral',
      ratioBar,
    );

    const mode = activeProxyMode(snapshot);
    const inOverrideMode = mode === 'global' || mode === 'direct';
    const modeBannerHidden = inOverrideMode && bannerDismiss.dismissedMode === mode;
    const anomalyBannerHidden = isAnomalyBannerDismissed(snapshot);

    let anomalyExtra: HTMLElement | undefined;
    if (anomalyBannerHidden || modeBannerHidden) {
      const restoreBtn = element('button', 'net-kpi-link', '恢复顶部提示横幅');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', () => {
        if (modeBannerHidden) bannerDismiss.dismissedMode = null;
        if (anomalyBannerHidden) {
          bannerDismiss.dismissedAnomalyCount = 0;
          bannerDismiss.dismissedAnomalyLatestMs = 0;
        }
        saveBannerDismissState(bannerDismiss);
        renderKpis();
        renderModeNoticeBanner();
        renderAnomalyBanner();
      });
      anomalyExtra = restoreBtn;
    }

    if (totals.anomalyConnections > 0) {
      addKpi(
        '异常分流告警',
        `${totals.anomalyConnections} 条`,
        totals.modeOverrideConnections > 0
          ? `规则模式下检测到策略冲突（另 ${totals.modeOverrideConnections} 条属模式覆盖）`
          : '规则模式下检测到与期望策略冲突的实际路由',
        'danger',
        anomalyExtra,
      );
    } else if (inOverrideMode) {
      const modeName = mode === 'global' ? '全局模式 (GLOBAL)' : '直连模式 (DIRECT)';
      addKpi(
        '异常分流告警',
        '0 条异常',
        `${modeName}接管中 · 活跃 ${totals.activeModeOverrideConnections} / 窗口 ${totals.modeOverrideConnections} 条（非规则错误）`,
        'warn',
        anomalyExtra,
      );
    } else {
      addKpi(
        '异常分流告警',
        '0 条',
        totals.modeOverrideConnections > 0
          ? `规则分流正常（窗口内另含历史模式覆盖 ${totals.modeOverrideConnections} 条）`
          : '当前窗口未检测到违背策略的分流',
        'ok',
        anomalyExtra,
      );
    }

    const enabledAudits = runtime.ruleAudits.filter((a) => a.enabled);
    const okAudits = enabledAudits.filter((a) => a.status === 'ok').length;
    const mismatchAudits = enabledAudits.filter((a) => a.status === 'mismatch').length;
    addKpi(
      '运行时规则审计',
      `${okAudits} / ${enabledAudits.length} 已生效`,
      mismatchAudits > 0
        ? `${mismatchAudits} 条规则方向冲突！`
        : (enabledAudits.length - okAudits > 0 ? `${enabledAudits.length - okAudits} 条未在规则前列命中` : '所有启用策略均已在 clash-verge.yaml 生效'),
      mismatchAudits > 0 ? 'danger' : okAudits === enabledAudits.length && enabledAudits.length > 0 ? 'ok' : 'neutral',
    );

    addKpi(
      '实时吞吐速率',
      status.connected ? `↓ ${formatRate(status.downloadRateBps)}` : '离线预览模式',
      status.connected
        ? `↑ ${formatRate(status.uploadRateBps)}${status.memoryBytes ? ` · 内核内存 ${formatBytes(status.memoryBytes)}` : ''}`
        : `监听端口 :${status.mixedPort ?? runtime.mixedPort ?? 7890} · 外部控制待开启`,
    );
  }

  function renderModeNoticeBanner() {
    if (!snapshot) {
      modeNoticeBanner.hidden = true;
      return;
    }
    const mode = activeProxyMode(snapshot);
    if ((mode !== 'global' && mode !== 'direct') || bannerDismiss.dismissedMode === mode) {
      modeNoticeBanner.hidden = true;
      return;
    }
    modeNoticeBanner.hidden = false;
    modeNoticeBanner.dataset.tone = 'warn';
    modeNoticeBanner.replaceChildren();

    const matchingOverrides = snapshot.modeOverrides.filter((r) => r.modeOverride === mode);
    const activeCount = matchingOverrides.filter((r) => r.active).length;
    const totalCount = snapshot.totals.modeOverrideConnections;
    const modeTitle = mode === 'global' ? '当前处于全局模式 (GLOBAL)' : '当前处于直连模式 (DIRECT)';
    const modeMeta = mode === 'global'
      ? `规则分流已暂停 · 活跃 ${activeCount} / 窗口 ${totalCount} 条直连策略正经由代理转发（非规则错误，切回规则模式将自动消失）`
      : `代理规则已暂停 · 活跃 ${activeCount} / 窗口 ${totalCount} 条代理策略正直接出网（非规则错误，切回规则模式将自动消失）`;

    const head = element('div', 'net-alert-head');
    const summary = element('div', 'net-alert-summary');
    const dot = element('i', 'net-badge-dot');
    dot.style.background = '#e2bd64';
    summary.append(dot, element('strong', '', modeTitle), element('span', 'net-alert-meta', modeMeta));

    const btns = element('div', 'net-actions');
    if (matchingOverrides.length > 0) {
      const toggleBtn = element('button', 'net-button net-button-xs',
        modeNoticeExpanded ? '收起明细' : `展开明细 (${matchingOverrides.length})`);
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', () => {
        modeNoticeExpanded = !modeNoticeExpanded;
        renderModeNoticeBanner();
      });
      btns.append(toggleBtn);

      const logBtn = element('button', 'net-button net-button-xs', '查接管日志');
      logBtn.type = 'button';
      logBtn.addEventListener('click', () => jumpToLog({ route: 'override' }));
      btns.append(logBtn);
    }

    const dismissBtn = element('button', 'net-button net-button-xs', '本次已知晓（隐藏）');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => {
      bannerDismiss.dismissedMode = mode;
      modeNoticeExpanded = false;
      saveBannerDismissState(bannerDismiss);
      renderModeNoticeBanner();
      renderKpis();
    });
    btns.append(dismissBtn);
    head.append(summary, btns);
    modeNoticeBanner.append(head);

    if (modeNoticeExpanded && matchingOverrides.length > 0) {
      const list = element('ul', 'net-alert-list');
      for (const row of matchingOverrides.slice(0, 6)) {
        const li = element('li', 'net-alert-item');
        const procText = row.hostApp ? `${row.process} [${row.hostApp}]` : row.process;
        const stateTag = row.active ? '进行中' : '已结束';
        li.append(
          element('span', '', `[${stateTag}] ${procText} → ${row.host || row.dstIp}:${row.dstPort} · ${row.anomalyReason}`),
          element('span', 'net-mono', `链: ${row.chains.join(' ← ') || row.exitNode}`),
        );
        list.append(li);
      }
      modeNoticeBanner.append(list);
    }
  }

  function renderAnomalyBanner() {
    if (!snapshot || snapshot.anomalies.length === 0 || isAnomalyBannerDismissed(snapshot)) {
      anomalyBanner.hidden = true;
      return;
    }
    anomalyBanner.hidden = false;
    anomalyBanner.replaceChildren();

    const activeAnoms = snapshot.anomalies.filter((r) => r.active).length;
    const unsyncedPatterns = [...new Set(
      snapshot.runtime.ruleAudits
        .filter((a) => a.status !== 'ok')
        .filter((a) => snapshot!.anomalies.some((row) =>
          row.process.toLowerCase() === a.pattern.toLowerCase()
          || row.expectationLabel.toLowerCase() === a.pattern.toLowerCase()
          || row.host.toLowerCase() === a.pattern.toLowerCase()
          || row.host.toLowerCase().endsWith('.' + a.pattern.toLowerCase()),
        ))
        .map((a) => a.pattern),
    )];
    const head = element('div', 'net-alert-head');
    const summary = element('div', 'net-alert-summary');
    const dot = element('i', 'net-badge-dot');
    dot.style.background = '#eb7e6f';
    const metaText = unsyncedPatterns.length > 0
      ? `其中进行中 ${activeAnoms} 条 · 规则 ${unsyncedPatterns.slice(0, 3).join(' / ')} 尚未写入 Clash Verge 脚本，需更新 Script.js 后接管`
      : `其中进行中 ${activeAnoms} 条 · 与期望直连/代理策略冲突`;
    summary.append(
      dot,
      element('strong', '', `异常分流预警：发现 ${snapshot.totals.anomalyConnections} 条规则模式下的异常路由`),
      element('span', 'net-alert-meta', metaText),
    );

    const btns = element('div', 'net-actions');
    const toggleBtn = element('button', 'net-button net-button-xs',
      anomalyExpanded ? '收起明细' : `展开明细 (${Math.min(6, snapshot.anomalies.length)}/${snapshot.anomalies.length})`);
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => {
      anomalyExpanded = !anomalyExpanded;
      renderAnomalyBanner();
    });
    const viewBtn = element('button', 'net-button net-button-danger net-button-xs', '查看异常日志');
    viewBtn.type = 'button';
    viewBtn.addEventListener('click', () => jumpToLog({ route: 'anomaly' }));
    if (activeAnoms > 0 && snapshot.status.connected) {
      const closeAnomBtn = element('button', 'net-button net-button-xs', `断开旧连接 (${activeAnoms})`);
      closeAnomBtn.type = 'button';
      closeAnomBtn.addEventListener('click', () => {
        void postAction({ action: 'close-anomaly-connections' }).then((res) => {
          setFeedback(`已断开 ${res?.closedCount ?? 0} 条进行中的异常旧连接。`, 'ok');
        });
      });
      btns.append(closeAnomBtn);
    }
    const scriptBtn = element('button', 'net-button net-button-xs', '打开规则与脚本修复');
    scriptBtn.type = 'button';
    scriptBtn.addEventListener('click', () => {
      activeTab = 'rules';
      renderTabs();
      renderTabBody();
    });
    const dismissBtn = element('button', 'net-button net-button-xs', '已知晓（隐藏）');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => {
      if (!snapshot) return;
      bannerDismiss.dismissedAnomalyLatestMs = latestAnomalyTimestamp(snapshot);
      bannerDismiss.dismissedAnomalyCount = snapshot.totals.anomalyConnections;
      anomalyExpanded = false;
      saveBannerDismissState(bannerDismiss);
      renderAnomalyBanner();
      renderKpis();
    });
    btns.append(toggleBtn, viewBtn, scriptBtn, dismissBtn);
    head.append(summary, btns);
    anomalyBanner.append(head);

    if (anomalyExpanded) {
      const list = element('ul', 'net-alert-list');
      for (const row of snapshot.anomalies.slice(0, 6)) {
        const li = element('li', 'net-alert-item');
        const procText = row.hostApp ? `${row.process} [${row.hostApp}]` : row.process;
        li.append(
          element('span', '', `${procText} → ${row.host || row.dstIp}:${row.dstPort} · ${row.anomalyReason}`),
          element('span', 'net-mono', `链: ${row.chains.join(' ← ') || row.exitNode}`),
        );
        list.append(li);
      }
      anomalyBanner.append(list);
    }
  }

  // Requirement #2: Multi-Granularity Interactive Traffic Trend Chart (Minute / Hour / Day / Week + Hover Details)
  function renderTrendCard() {
    if (!snapshot || isHoveringTrend) return;
    trendCard.replaceChildren();

    const granNames: Record<TrendGranularity, string> = {
      minute: '分钟级（近 60 分钟）',
      hour: '小时级（近 24 小时）',
      day: '天级（近 14 天）',
      week: '周级（近 8 周）',
    };

    const head = element('div', 'net-top-bar');
    const titleWrap = element('div', 'net-status-group');
    titleWrap.append(
      element('h3', '', `流量趋势分析 · ${granNames[trendGranularity]}`),
      element('span', 'net-spark-legend', ''),
    );
    const legend = titleWrap.querySelector('.net-spark-legend')!;
    legend.innerHTML = '<span style="color:#58cb9e">■ 直连 (DIRECT)</span><span style="color:#65aff0">■ 代理 (PROXY)</span><span style="color:#eb7e6f">● 异常</span>';

    const seg = element('div', 'net-seg-group');
    for (const [g, lbl] of [['minute', '分钟'], ['hour', '小时'], ['day', '天'], ['week', '周']] as const) {
      const btn = element('button', 'net-seg-btn', lbl);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(trendGranularity === g));
      btn.addEventListener('click', () => {
        if (trendGranularity === g) return;
        trendGranularity = g;
        void fetchSnapshot(false);
      });
      seg.append(btn);
    }
    head.append(titleWrap, seg);
    trendCard.append(head);

    const buckets: readonly TrendBucket[] = snapshot.trendBuckets;
    if (buckets.length === 0) {
      trendCard.append(element('div', 'net-empty', '暂无趋势数据，请确认 Mihomo External Controller 已连接。'));
      return;
    }

    const stage = element('div', 'net-chart-stage');
    const tooltip = element('div', 'net-chart-tooltip');
    tooltip.hidden = true;

    const svgNS = 'http://www.w3.org/2000/svg';
    const W = 860;
    const H = 168;
    const padL = 58;
    const padR = 14;
    const padT = 12;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxBytes = Math.max(1024, ...buckets.map((b) => b.totalBytes));
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'net-trend-svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    // Y-axis gridlines & labels (0, 50%, 100%)
    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', String(padL));
      line.setAttribute('x2', String(W - padR));
      line.setAttribute('y1', y.toFixed(1));
      line.setAttribute('y2', y.toFixed(1));
      line.setAttribute('stroke', frac === 0 ? '#314750' : '#1e3038');
      line.setAttribute('stroke-dasharray', frac === 0 ? '' : '3 3');
      svg.append(line);

      const label = document.createElementNS(svgNS, 'text');
      label.setAttribute('x', String(padL - 7));
      label.setAttribute('y', (y + 3.5).toFixed(1));
      label.setAttribute('text-anchor', 'end');
      label.setAttribute('fill', '#839da3');
      label.setAttribute('font-size', '10');
      label.textContent = frac === 0 ? '0' : formatBytes(maxBytes * frac);
      svg.append(label);
    }

    const step = plotW / buckets.length;
    const barW = Math.max(3, Math.min(34, step * 0.68));
    const tickStride = Math.max(1, Math.ceil(buckets.length / 8));

    const hoverHighlight = document.createElementNS(svgNS, 'rect');
    hoverHighlight.setAttribute('y', String(padT));
    hoverHighlight.setAttribute('height', String(plotH));
    hoverHighlight.setAttribute('fill', '#ffffff14');
    hoverHighlight.setAttribute('visibility', 'hidden');
    svg.append(hoverHighlight);

    buckets.forEach((b, idx) => {
      const cx = padL + idx * step + step / 2;
      const x = cx - barW / 2;
      const totalH = b.totalBytes > 0 ? Math.max(2, (b.totalBytes / maxBytes) * plotH) : 0;
      const dirH = b.totalBytes > 0 ? (b.directBytes / b.totalBytes) * totalH : 0;
      const prxH = totalH - dirH;

      if (prxH > 0.2) {
        const rectP = document.createElementNS(svgNS, 'rect');
        rectP.setAttribute('x', x.toFixed(1));
        rectP.setAttribute('y', (padT + plotH - totalH).toFixed(1));
        rectP.setAttribute('width', barW.toFixed(1));
        rectP.setAttribute('height', prxH.toFixed(1));
        rectP.setAttribute('fill', '#62aceb');
        rectP.setAttribute('rx', '1');
        svg.append(rectP);
      }

      if (dirH > 0.2) {
        const rectD = document.createElementNS(svgNS, 'rect');
        rectD.setAttribute('x', x.toFixed(1));
        rectD.setAttribute('y', (padT + plotH - dirH).toFixed(1));
        rectD.setAttribute('width', barW.toFixed(1));
        rectD.setAttribute('height', dirH.toFixed(1));
        rectD.setAttribute('fill', '#52c297');
        rectD.setAttribute('rx', '1');
        svg.append(rectD);
      }

      if (b.anomalyConns > 0) {
        const dot = document.createElementNS(svgNS, 'circle');
        dot.setAttribute('cx', cx.toFixed(1));
        dot.setAttribute('cy', String(Math.max(padT + 4, padT + plotH - totalH - 5)));
        dot.setAttribute('r', '3');
        dot.setAttribute('fill', '#eb7e6f');
        svg.append(dot);
      }

      const isLast = idx === buckets.length - 1;
      const tooCloseToLast = !isLast && (buckets.length - 1 - idx) < Math.ceil(tickStride * 0.65);
      if ((idx % tickStride === 0 && !tooCloseToLast) || isLast) {
        const tx = document.createElementNS(svgNS, 'text');
        tx.setAttribute('x', cx.toFixed(1));
        tx.setAttribute('y', String(H - 6));
        tx.setAttribute('text-anchor', idx === 0 ? 'start' : isLast ? 'end' : 'middle');
        tx.setAttribute('fill', '#839da3');
        tx.setAttribute('font-size', '10');
        tx.textContent = b.label;
        svg.append(tx);
      }

      // Full-height transparent hover target so even zero/tiny bars are easy to inspect
      const hit = document.createElementNS(svgNS, 'rect');
      hit.setAttribute('x', (padL + idx * step).toFixed(1));
      hit.setAttribute('y', String(padT));
      hit.setAttribute('width', Math.max(2, step).toFixed(1));
      hit.setAttribute('height', String(plotH));
      hit.setAttribute('fill', 'transparent');
      hit.style.cursor = 'crosshair';
      hit.addEventListener('mouseenter', (ev) => {
        isHoveringTrend = true;
        hoverHighlight.setAttribute('x', (padL + idx * step).toFixed(1));
        hoverHighlight.setAttribute('width', Math.max(2, step).toFixed(1));
        hoverHighlight.setAttribute('visibility', 'visible');

        const dirPct = percent(b.directBytes, b.totalBytes);
        const prxPct = b.totalBytes > 0 ? 100 - dirPct : 0;
        tooltip.replaceChildren();
        tooltip.append(element('strong', '', b.rangeLabel));
        const addTip = (k: string, v: string, color?: string) => {
          const r = element('div', 'net-tip-row');
          const kEl = element('span', '', k);
          if (color) kEl.style.color = color;
          r.append(kEl, element('span', '', v));
          tooltip.append(r);
        };
        addTip('总流量', formatBytes(b.totalBytes));
        addTip('■ 直连 (DIRECT)', `${formatBytes(b.directBytes)} (${dirPct}%)`, '#67d4a8');
        addTip('■ 代理 (PROXY)', `${formatBytes(b.proxyBytes)} (${prxPct}%)`, '#71b5f0');
        addTip('上传 / 下载', `↑ ${formatBytes(b.uploadBytes)} · ↓ ${formatBytes(b.downloadBytes)}`);
        addTip(
          trendGranularity === 'minute' ? '活跃 / 异常连接' : '连接数 / 峰值活跃',
          trendGranularity === 'minute'
            ? `${b.activeConns} 条 · 异常 ${b.anomalyConns}`
            : `${b.connCount} 条 · 峰值 ${b.activeConns} · 异常 ${b.anomalyConns}`,
        );
        tooltip.hidden = false;

        const rect = stage.getBoundingClientRect();
        const relX = ev.clientX - rect.left;
        const flipLeft = relX > rect.width * 0.62;
        tooltip.style.left = flipLeft ? `${Math.max(10, relX - 250)}px` : `${Math.min(rect.width - 240, relX + 14)}px`;
        tooltip.style.top = '10px';
      });
      svg.append(hit);
    });

    stage.addEventListener('mouseleave', () => {
      isHoveringTrend = false;
      tooltip.hidden = true;
      hoverHighlight.setAttribute('visibility', 'hidden');
    });

    stage.append(svg, tooltip);
    trendCard.append(stage);
  }

  function renderTabs() {
    if (!snapshot) return;
    tabsBar.replaceChildren();
    const enabledAudits = snapshot.runtime.ruleAudits.filter((a) => a.enabled);
    const missingOrBad = enabledAudits.filter((a) => a.status !== 'ok').length;

    const defs: { id: ActiveTab; label: string; count: string; danger?: boolean }[] = [
      {
        id: 'apps',
        label: '应用流量统计与优化',
        count: String(snapshot.processes.length || snapshot.socketPreview.length),
        danger: snapshot.processes.some((p) => p.anomalyConnections > 0),
      },
      {
        id: 'log',
        label: '使用日志与实时连接',
        count: `活跃 ${snapshot.totals.activeConnections} / ${snapshot.usageLog.total}`,
        danger: snapshot.totals.anomalyConnections > 0,
      },
      {
        id: 'rules',
        label: '规则审计与策略脚本',
        count: `${enabledAudits.length - missingOrBad}/${enabledAudits.length}`,
        danger: missingOrBad > 0,
      },
    ];

    for (const def of defs) {
      const btn = element('button', 'net-tab', def.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(activeTab === def.id));
      const badge = element('span', 'net-tab-count', def.count);
      if (def.danger) badge.dataset.tone = 'danger';
      btn.append(badge);
      btn.addEventListener('click', () => {
        activeTab = def.id;
        renderTabs();
        renderTabBody();
      });
      tabsBar.append(btn);
    }
  }

  // Requirement #4: Per-App / Process Traffic Chart + Proxy -> Direct Optimization Advisor
  function renderAppTrafficChart(processes: readonly ProcessTrafficSummary[], candidates: readonly DirectOptimizationCandidate[]) {
    const candidateMap = new Map(candidates.map((c) => [c.key, c]));
    const sorted = [...processes].sort((a, b) => {
      if (appSortMode === 'proxy') return b.proxyBytes - a.proxyBytes || b.proxyConnections - a.proxyConnections || b.totalBytes - a.totalBytes;
      if (appSortMode === 'connections') return b.totalConnections - a.totalConnections || b.totalBytes - a.totalBytes;
      return b.totalBytes - a.totalBytes || b.totalConnections - a.totalConnections;
    });
    const top = sorted.slice(0, 14);
    const maxVal = Math.max(1, ...top.map((p) => appSortMode === 'connections' ? p.totalConnections : p.totalBytes));

    const card = element('div', 'net-app-chart-card');
    const head = element('div', 'net-top-bar');
    const leftHead = element('div', 'net-status-group');
    leftHead.append(element('h3', '', '分应用 / 进程流量统计图（定位高流量与可转直连应用）'));
    const legend = element('span', 'net-spark-legend');
    legend.innerHTML = '<span style="color:#69b2f0">■ 代理流量</span><span style="color:#58cb9e">■ 直连流量</span>';
    leftHead.append(legend);

    const seg = element('div', 'net-seg-group');
    for (const [m, lbl] of [['proxy', '按代理流量排序'], ['total', '按总流量排序'], ['connections', '按连接数排序']] as const) {
      const btn = element('button', 'net-seg-btn', lbl);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(appSortMode === m));
      btn.addEventListener('click', () => {
        appSortMode = m;
        renderAppsTab();
      });
      seg.append(btn);
    }
    head.append(leftHead, seg);
    card.append(head);

    const barsWrap = element('div', 'net-app-bars');
    for (const proc of top) {
      const cand = candidateMap.get(proc.key);
      const row = element('div', 'net-app-bar-row');
      if (cand?.confidence === 'high') row.dataset.candidate = 'high';
      row.title = [
        `${proc.process}${proc.hostApp ? ` [${proc.hostApp}]` : ''}`,
        `代理: ${formatBytes(proc.proxyBytes)} (${proc.proxyConnections} 连接)`,
        `直连: ${formatBytes(proc.directBytes)} (${proc.directConnections} 连接)`,
        `主要域名: ${proc.topHosts.join(', ') || '—'}`,
        `命中规则: ${proc.topRules.join(', ') || '—'}`,
        `出口节点: ${proc.exitNodes.join(', ') || '—'}`,
      ].join('\n');

      // Col 1: App name & badges
      const isUnknown = !proc.process || proc.process.toLowerCase() === 'unknown';
      const isLocked = Boolean(proc.locked);
      const nameCol = element('div', 'net-proc-cell');
      const nLine = element('div', 'net-proc-name', isUnknown ? '未归属进程 (unknown)' : proc.process);
      if (isUnknown) {
        nLine.title = '域名规则提前命中（如 wnc_direct / wnc_proxy）或全局模式下 Mihomo 跳过进程反查时会归入此项；包含多个不同应用的域名，不可按进程统一改直连，请点击「查日志」按具体域名控制。';
        const uPill = element('span', 'net-pill', '多域名混合 · 按域名分流');
        uPill.dataset.route = 'warn';
        nLine.append(uPill);
      } else {
        if (proc.hostApp) nLine.append(element('span', 'net-hostapp-tag', proc.hostApp));
        if (isLocked) {
          const lockPill = element('span', 'net-pill', '已锁定');
          lockPill.dataset.route = 'warn';
          lockPill.title = '已锁定防误触：已隐藏「改直连」按钮并排除省流建议';
          nLine.append(lockPill);
        }
        if (!isLocked && cand && (cand.confidence === 'high' || cand.confidence === 'medium')) {
          const cPill = element('span', 'net-pill', cand.confidence === 'high' ? '建议转直连' : '可评估直连');
          cPill.dataset.route = 'warn';
          nLine.append(cPill);
        } else if (proc.expectedRoute === 'proxy') {
          const pPill = element('span', 'net-pill', 'AI / 代理');
          pPill.dataset.route = 'proxy';
          nLine.append(pPill);
        } else if (proc.expectedRoute === 'direct') {
          const dPill = element('span', 'net-pill', '已设直连');
          dPill.dataset.route = 'direct';
          nLine.append(dPill);
        }
      }
      nameCol.append(nLine, element('span', 'net-sub-text', proc.topHosts.slice(0, 3).join(', ') || proc.topRules[0] || '—'));

      // Col 2: Horizontal stacked bar
      const barTrack = element('div', 'net-app-bar-track');
      const pVal = appSortMode === 'connections' ? proc.proxyConnections : proc.proxyBytes;
      const dVal = appSortMode === 'connections' ? proc.directConnections : proc.directBytes;
      const pWidth = pVal > 0 ? Math.max(1.5, (pVal / maxVal) * 100) : 0;
      const dWidth = dVal > 0 ? Math.max(1.5, (dVal / maxVal) * 100) : 0;
      if (pWidth > 0) {
        const segP = element('div', 'net-app-bar-proxy');
        segP.style.width = `${Math.min(100, pWidth).toFixed(1)}%`;
        barTrack.append(segP);
      }
      if (dWidth > 0) {
        const segD = element('div', 'net-app-bar-direct');
        segD.style.width = `${Math.min(100 - Math.min(100, pWidth), dWidth).toFixed(1)}%`;
        barTrack.append(segD);
      }

      // Col 3: Numeric readout
      const numCol = element('div', 'net-proc-cell');
      numCol.style.minWidth = '0';
      numCol.append(
        element('div', 'net-mono', appSortMode === 'connections'
          ? `代理 ${proc.proxyConnections} · 直连 ${proc.directConnections}`
          : `总 ${formatBytes(proc.totalBytes)}`),
        element('div', 'net-sub-text', `代理 ${formatBytes(proc.proxyBytes)} · 直连 ${formatBytes(proc.directBytes)}`),
      );

      // Col 4: Quick triage actions (hide 改直连 when locked, unknown, or already configured as direct/proxy)
      const actCol = element('div', 'net-row-actions');
      if (!isUnknown && !isLocked && proc.proxyBytes > 0 && proc.expectedRoute !== 'direct' && proc.expectedRoute !== 'proxy') {
        const toDirectBtn = element('button', 'net-button net-button-direct net-button-xs', '改直连');
        toDirectBtn.type = 'button';
        toDirectBtn.addEventListener('click', () => addQuickExpectation('process', proc.process, 'direct', proc.hostApp || proc.process));
        actCol.append(toDirectBtn);
      }
      if (!isUnknown) {
        const lockBtn = element('button', isLocked ? 'net-button net-button-primary net-button-xs' : 'net-button net-button-xs', isLocked ? '解锁' : '锁定');
        lockBtn.type = 'button';
        lockBtn.title = isLocked ? '取消锁定，恢复快捷「改直连」操作' : '锁定该应用：隐藏「改直连」防止误触，并移出省流建议';
        lockBtn.addEventListener('click', () => toggleProcessLock(proc.key, proc.hostApp ? `${proc.process} [${proc.hostApp}]` : proc.process, !isLocked));
        actCol.append(lockBtn);
      }
      const logBtn = element('button', 'net-button net-button-xs', '查日志');
      logBtn.type = 'button';
      logBtn.addEventListener('click', () => jumpToLog({ process: proc.process, group: 'all', route: 'all' }));
      actCol.append(logBtn);

      row.append(nameCol, barTrack, numCol, actCol);
      barsWrap.append(row);
    }
    card.append(barsWrap);
    return card;
  }

  function renderDirectAdvisor(candidates: readonly DirectOptimizationCandidate[]): HTMLElement | null {
    if (candidates.length === 0) return null;
    const box = element('div', 'net-advisor-box');
    const totalSavable = candidates.reduce((sum, c) => sum + c.proxyBytes, 0);
    const head = element('div', 'net-top-bar');
    head.append(
      element('strong', '', `代理转直连省流建议（发现 ${candidates.length} 个未声明需代理但正在消耗节点流量的应用，累计代理流量 ${formatBytes(totalSavable)}）`),
    );
    head.querySelector('strong')!.style.color = '#f0dca2';
    box.append(head);

    const grid = element('div', 'net-advisor-grid');
    for (const c of candidates.slice(0, 6)) {
      const item = element('div', 'net-advisor-item');
      const iHead = element('div', 'net-advisor-head');
      const title = element('strong', '', c.hostApp ? `${c.process} [${c.hostApp}]` : c.process);
      const badge = element('span', 'net-pill',
        c.confidence === 'high' ? `高优先级 · 代理 ${formatBytes(c.proxyBytes)}` : `可评估 · 代理 ${formatBytes(c.proxyBytes)}`);
      badge.dataset.route = c.confidence === 'high' ? 'warn' : 'proxy';
      iHead.append(title, badge);

      const reason = element('div', 'net-sub-text', c.reason);
      const hosts = element('div', 'net-mono', `目标: ${c.topHosts.slice(0, 3).join(', ') || '—'} · 规则: ${c.topRules[0] || '—'}`);
      const acts = element('div', 'net-row-actions');
      const mkDir = element('button', 'net-button net-button-direct net-button-xs', '一键加入直连规则');
      mkDir.type = 'button';
      mkDir.addEventListener('click', () => addQuickExpectation('process', c.process, 'direct', c.hostApp || c.process));
      const keepPrx = element('button', 'net-button net-button-proxy net-button-xs', '确认需走代理');
      keepPrx.type = 'button';
      keepPrx.title = '将其标记为期望走代理，以后不再出现在改直连建议中';
      keepPrx.addEventListener('click', () => addQuickExpectation('process', c.process, 'proxy', c.hostApp || c.process));
      const lockBtn = element('button', 'net-button net-button-xs', '锁定');
      lockBtn.type = 'button';
      lockBtn.title = '锁定该应用防误触：隐藏「改直连」并从省流建议移除';
      lockBtn.addEventListener('click', () => toggleProcessLock(c.key, c.hostApp ? `${c.process} [${c.hostApp}]` : c.process, true));
      const seeLog = element('button', 'net-button net-button-xs', '看日志');
      seeLog.type = 'button';
      seeLog.addEventListener('click', () => jumpToLog({ process: c.process, route: 'proxy', group: 'all' }));
      acts.append(mkDir, keepPrx, lockBtn, seeLog);

      item.append(iHead, reason, hosts, acts);
      grid.append(item);
    }
    box.append(grid);
    return box;
  }

  function renderAppsTab() {
    if (!snapshot) return;
    tabBody.replaceChildren();

    if (snapshot.processes.length > 0) {
      // 1. Per-app horizontal stacked bar chart (Req #4)
      tabBody.append(renderAppTrafficChart(snapshot.processes, snapshot.directCandidates));

      // 2. Proxy -> Direct optimization suggestions (Req #4)
      const advisor = renderDirectAdvisor(snapshot.directCandidates);
      if (advisor) tabBody.append(advisor);

      // 3. Detailed table
      const tableWrap = element('div', 'net-table-wrap');
      const table = element('table', 'net-table');
      table.innerHTML = `<thead><tr>
        <th>应用 / 进程</th>
        <th>期望策略</th>
        <th>直连 vs 节点占比</th>
        <th>连接数 (活跃/累计)</th>
        <th>常见目标域名与规则</th>
        <th>出口节点</th>
        <th>流量 (↑ / ↓)</th>
        <th>快捷操作</th>
      </tr></thead>`;
      const tbody = element('tbody', '');
      for (const proc of snapshot.processes) {
        tbody.append(renderProcessRow(proc));
      }
      table.append(tbody);
      tableWrap.append(table);
      tabBody.append(tableWrap);
      return;
    }

    // Offline fallback: Windows socket preview grouped by process
    tabBody.append(element('p', 'net-message', '当前尚未连接 Mihomo External Controller，以下展示本机活跃外部 TCP 套接字进程预览；开启外部控制后将展示完整分应用代理/直连流量图与省流建议。'));
    if (snapshot.socketPreview.length === 0) {
      tabBody.append(element('div', 'net-empty', '暂未捕获到非本地活跃外部 TCP 连接。'));
      return;
    }

    const grouped = new Map<string, {
      process: string; hostApp: string; proxyPort: number; tunFakeIp: number; other: number;
      expectedRoute: ExpectedRoute | null; expectationLabel: string; remotes: string[];
    }>();
    for (const row of snapshot.socketPreview) {
      const key = row.hostApp ? `${row.process.toLowerCase()}::${row.hostApp}` : row.process.toLowerCase();
      let g = grouped.get(key);
      if (!g) {
        g = {
          process: row.process, hostApp: row.hostApp, proxyPort: 0, tunFakeIp: 0, other: 0,
          expectedRoute: row.expectedRoute, expectationLabel: row.expectationLabel, remotes: [],
        };
        grouped.set(key, g);
      }
      if (row.classification === 'proxy-port') g.proxyPort++;
      else if (row.classification === 'tun-fakeip') g.tunFakeIp++;
      else g.other++;
      const remoteStr = `${row.remoteAddress}:${row.remotePort}`;
      if (g.remotes.length < 3 && !g.remotes.includes(remoteStr)) g.remotes.push(remoteStr);
    }

    const tableWrap = element('div', 'net-table-wrap');
    const table = element('table', 'net-table');
    table.innerHTML = `<thead><tr>
      <th>运行中进程</th>
      <th>期望策略</th>
      <th>出网方式观测</th>
      <th>代表远端地址</th>
      <th>快速加入策略</th>
    </tr></thead>`;
    const tbody = element('tbody', '');
    for (const g of grouped.values()) {
      const tr = element('tr', '');
      const procTd = element('td', '');
      const nameRow = element('div', 'net-proc-name', g.process);
      if (g.hostApp) nameRow.append(element('span', 'net-hostapp-tag', g.hostApp));
      procTd.append(nameRow);

      const expTd = element('td', '');
      const gExempt = isInspectionExemptProcess(g.process);
      if (gExempt) {
        const exPill = element('span', 'net-pill', '跳过检查');
        exPill.dataset.route = 'direct';
        expTd.append(exPill);
      } else if (g.expectedRoute) {
        const pill = element('span', 'net-pill', g.expectedRoute === 'direct' ? `期望直连 · ${g.expectationLabel}` : `期望代理 · ${g.expectationLabel}`);
        pill.dataset.route = g.expectedRoute;
        expTd.append(pill);
      } else {
        expTd.append(element('span', 'net-sub-text', '未设定'));
      }

      const modeTd = element('td', '');
      const pills = element('div', 'net-row-actions');
      if (g.proxyPort > 0) { const p = element('span', 'net-pill', `代理端口 :${snapshot.runtime.mixedPort ?? 7890} ×${g.proxyPort}`); p.dataset.route = 'proxy'; pills.append(p); }
      if (g.tunFakeIp > 0) { const p = element('span', 'net-pill', `TUN Fake-IP ×${g.tunFakeIp}`); p.dataset.route = 'proxy'; pills.append(p); }
      if (g.other > 0) { const p = element('span', 'net-pill', `直连 / TUN IP ×${g.other}`); p.dataset.route = 'direct'; pills.append(p); }
      modeTd.append(pills);

      const remTd = element('td', 'net-mono', g.remotes.join(', ') || '—');
      const actTd = element('td', '');
      const acts = element('div', 'net-row-actions');
      if (g.process && g.process.toLowerCase() !== 'unknown' && !gExempt) {
        const mkDir = element('button', 'net-button net-button-direct net-button-xs', '+直连');
        mkDir.type = 'button';
        mkDir.addEventListener('click', () => addQuickExpectation('process', g.process, 'direct', g.hostApp || g.process));
        const mkPrx = element('button', 'net-button net-button-proxy net-button-xs', '+节点');
        mkPrx.type = 'button';
        mkPrx.addEventListener('click', () => addQuickExpectation('process', g.process, 'proxy', g.hostApp || g.process));
        acts.append(mkDir, mkPrx);
      } else if (gExempt) {
        acts.append(element('span', 'net-sub-text', '免检放行'));
      }
      actTd.append(acts);
      tr.append(procTd, expTd, modeTd, remTd, actTd);
      tbody.append(tr);
    }
    table.append(tbody);
    tableWrap.append(table);
    tabBody.append(tableWrap);
  }

  function renderProcessRow(proc: ProcessTrafficSummary): HTMLTableRowElement {
    const tr = element('tr', '');
    if (proc.anomalyConnections > 0) tr.dataset.anomaly = 'true';
    const isUnknown = !proc.process || proc.process.toLowerCase() === 'unknown';
    const isExempt = !isUnknown && isInspectionExemptProcess(proc.process);
    const isLocked = Boolean(proc.locked);

    const procTd = element('td', '');
    const procCell = element('div', 'net-proc-cell');
    const nameRow = element('div', 'net-proc-name', isUnknown ? '未归属进程 (unknown)' : proc.process);
    if (!isUnknown && proc.hostApp) nameRow.append(element('span', 'net-hostapp-tag', proc.hostApp));
    if (isExempt) {
      const exPill = element('span', 'net-pill', '已免检');
      exPill.dataset.route = 'direct';
      exPill.title = '网易邮箱大师内访问其他外链统一跳过异常检查，不再做规则区分与限制';
      nameRow.append(exPill);
    } else if (!isUnknown && isLocked) {
      const lPill = element('span', 'net-pill', '已锁定');
      lPill.dataset.route = 'warn';
      lPill.title = '已锁定防误触：已隐藏快捷分流按钮';
      nameRow.append(lPill);
    }
    if (proc.anomalyConnections > 0) {
      const aPill = element('span', 'net-pill', `异常 ×${proc.anomalyConnections}`);
      aPill.dataset.route = 'anomaly';
      nameRow.append(aPill);
    } else if (proc.modeOverrideConnections > 0) {
      const oPill = element('span', 'net-pill', `模式接管 ×${proc.modeOverrideConnections}`);
      oPill.dataset.route = 'warn';
      nameRow.append(oPill);
    }
    procCell.append(nameRow);
    if (isUnknown) {
      procCell.append(element('span', 'net-sub-text', '域名规则提前命中或全局模式下未反查进程，混合多个应用，请按具体域名分流'));
    } else if (isExempt) {
      procCell.append(element('span', 'net-sub-text', '网易邮箱大师 · 邮件内访问外部链接统一跳过检查，不做规则区分与限制'));
    } else if (proc.processPath) {
      procCell.append(element('span', 'net-sub-text', proc.processPath));
    }
    procTd.append(procCell);

    const expTd = element('td', '');
    if (isUnknown) {
      const uPill = element('span', 'net-pill', '按域名独立分流');
      uPill.dataset.route = 'warn';
      expTd.append(uPill, element('div', 'net-sub-text', '不可按进程统一设定'));
    } else if (isExempt) {
      const exPill = element('span', 'net-pill', '跳过检查');
      exPill.dataset.route = 'direct';
      expTd.append(exPill, element('div', 'net-sub-text', '邮件外链不做规则限制'));
    } else if (proc.expectedRoute) {
      const pill = element('span', 'net-pill', proc.expectedRoute === 'direct' ? '期望 DIRECT' : '期望 PROXY');
      pill.dataset.route = proc.expectedRoute;
      expTd.append(pill);
      if (proc.expectationLabel) expTd.append(element('div', 'net-sub-text', proc.expectationLabel));
    } else {
      expTd.append(element('span', 'net-sub-text', '默认规则'));
    }

    const ratioTd = element('td', '');
    const totalDirPrx = (proc.directBytes + proc.proxyBytes) || (proc.directConnections + proc.proxyConnections);
    const dirPct = percent(proc.directBytes || proc.directConnections, totalDirPrx);
    const prxPct = totalDirPrx > 0 ? 100 - dirPct : 0;
    const bar = element('div', 'net-ratio-bar');
    const ds = element('div', 'net-ratio-direct');
    ds.style.width = `${dirPct}%`;
    const ps = element('div', 'net-ratio-proxy');
    ps.style.width = `${prxPct}%`;
    bar.append(ds, ps);
    ratioTd.append(
      element('div', 'net-sub-text', `直连 ${proc.directConnections} (${dirPct}%) · 节点 ${proc.proxyConnections} (${prxPct}%)`),
      bar,
    );

    const cntTd = element('td', '', `${proc.activeConnections} / ${proc.totalConnections}`);
    cntTd.append(element('div', 'net-sub-text', `最近 ${formatClock(proc.lastSeenMs)}`));

    const hostTd = element('td', '');
    hostTd.append(
      element('div', 'net-mono', proc.topHosts.join(', ') || '—'),
      element('div', 'net-sub-text', proc.topRules.join(' · ') || '—'),
    );

    const nodeTd = element('td', '');
    const nodeWrap = element('div', 'net-row-actions');
    for (const node of proc.exitNodes) {
      const p = element('span', 'net-pill', node);
      p.dataset.route = node === 'DIRECT' ? 'direct' : node.toUpperCase().includes('REJECT') ? 'reject' : 'proxy';
      nodeWrap.append(p);
    }
    nodeTd.append(nodeWrap);

    const bytesTd = element('td', '');
    bytesTd.append(
      element('div', '', formatBytes(proc.totalBytes)),
      element('div', 'net-sub-text', `↑ ${formatBytes(proc.uploadBytes)} · ↓ ${formatBytes(proc.downloadBytes)}`),
    );

    const actTd = element('td', '');
    const acts = element('div', 'net-row-actions');
    const logBtn = element('button', 'net-button net-button-xs', '看日志');
    logBtn.type = 'button';
    logBtn.addEventListener('click', () => jumpToLog({ process: proc.process, group: 'all', route: 'all' }));
    acts.append(logBtn);
    if (!isUnknown && !isExempt) {
      if (!isLocked) {
        const dirBtn = element('button', 'net-button net-button-direct net-button-xs', '设直连');
        dirBtn.type = 'button';
        dirBtn.addEventListener('click', () => addQuickExpectation('process', proc.process, 'direct', proc.hostApp || proc.process));
        const prxBtn = element('button', 'net-button net-button-proxy net-button-xs', '设节点');
        prxBtn.type = 'button';
        prxBtn.addEventListener('click', () => addQuickExpectation('process', proc.process, 'proxy', proc.hostApp || proc.process));
        acts.append(dirBtn, prxBtn);
      }
      const lockBtn = element('button', isLocked ? 'net-button net-button-primary net-button-xs' : 'net-button net-button-xs', isLocked ? '解锁' : '锁定');
      lockBtn.type = 'button';
      lockBtn.title = isLocked ? '取消锁定，恢复快捷按钮' : '锁定该应用：隐藏「改直连 / 设直连」防止误触';
      lockBtn.addEventListener('click', () => toggleProcessLock(proc.key, proc.hostApp ? `${proc.process} [${proc.hostApp}]` : proc.process, !isLocked));
      acts.append(lockBtn);
    }
    actTd.append(acts);

    tr.append(procTd, expTd, ratioTd, cntTd, hostTd, nodeTd, bytesTd, actTd);
    return tr;
  }

  // Requirement #3: Chronological Usage Log (modeled on Image 2 "通用日志")
  function renderUsageLogTab() {
    if (!snapshot) return;
    tabBody.replaceChildren();
    const { usageLog } = snapshot;
    const bounds = effectiveLogBounds();

    const toolbar = element('div', 'net-log-toolbar');

    // Date-time range trigger + popover
    const dateWrap = element('div', 'net-date-wrap');
    const dateTrigger = element('button', 'net-date-trigger', `◷ ${formatRangeStamp(bounds.fromMs)} ~ ${formatRangeStamp(bounds.toMs)}`);
    dateTrigger.type = 'button';
    dateTrigger.addEventListener('click', () => {
      logDatePopoverOpen = !logDatePopoverOpen;
      renderUsageLogTab();
    });
    dateWrap.append(dateTrigger);

    if (logDatePopoverOpen) {
      const pop = element('div', 'net-date-popover');
      const inputsRow = element('div', 'net-date-inputs');

      const fromField = element('div', 'net-field');
      const fromInput = element('input', 'net-input');
      fromInput.type = 'datetime-local';
      fromInput.value = toLocalDateTimeInput(bounds.fromMs);
      fromField.append(element('label', '', '起始时间 (CST)'), fromInput);

      const toField = element('div', 'net-field');
      const toInput = element('input', 'net-input');
      toInput.type = 'datetime-local';
      toInput.value = toLocalDateTimeInput(bounds.toMs);
      toField.append(element('label', '', '结束时间 (CST)'), toInput);

      inputsRow.append(fromField, toField);

      const presetsRow = element('div', 'net-preset-row');
      for (const [key, label] of [
        ['today', '今天'],
        ['7d', '7天'],
        ['week', '本周'],
        ['30d', '30天'],
        ['month', '本月'],
      ] as const) {
        const pill = element('button', 'net-preset-pill', label);
        pill.type = 'button';
        pill.dataset.active = String(logPreset === key);
        pill.addEventListener('click', () => {
          logPreset = key;
          const b = presetBounds(key);
          logFromMs = b.fromMs;
          logToMs = b.toMs;
          fromInput.value = toLocalDateTimeInput(b.fromMs);
          toInput.value = toLocalDateTimeInput(b.toMs);
          presetsRow.querySelectorAll<HTMLButtonElement>('.net-preset-pill').forEach((el) => {
            el.dataset.active = String(el === pill);
          });
        });
        presetsRow.append(pill);
      }

      const popFooter = element('div', 'net-top-bar');
      const cancelPop = element('button', 'net-button net-button-xs', '关闭');
      cancelPop.type = 'button';
      cancelPop.addEventListener('click', () => {
        logDatePopoverOpen = false;
        renderUsageLogTab();
      });
      const confirmPop = element('button', 'net-button net-button-primary net-button-xs', '确认');
      confirmPop.type = 'button';
      confirmPop.addEventListener('click', () => {
        const parsedFrom = parseLocalDateTimeInput(fromInput.value);
        const parsedTo = parseLocalDateTimeInput(toInput.value);
        if (parsedFrom !== null && parsedTo !== null && parsedTo >= parsedFrom) {
          // If user edited inputs manually away from active preset, switch to custom
          const pBounds = logPreset !== 'custom' ? presetBounds(logPreset) : null;
          if (!pBounds || Math.abs(parsedFrom - pBounds.fromMs) > 60_000 || Math.abs(parsedTo - pBounds.toMs) > 120_000) {
            logPreset = 'custom';
          }
          logFromMs = parsedFrom;
          logToMs = parsedTo;
        }
        logDatePopoverOpen = false;
        logPage = 1;
        void fetchSnapshot(false);
      });
      popFooter.append(cancelPop, confirmPop);

      pop.append(inputsRow, presetsRow, popFooter);
      dateWrap.append(pop);
    }

    // Process / App filter input (like 模型名称)
    const procInput = element('input', 'net-input');
    procInput.type = 'text';
    procInput.placeholder = '应用 / 进程名称';
    procInput.value = logProcess;
    procInput.style.width = '148px';

    // Strategy Group / Exit Node dropdown (like 分组)
    const groupSelect = element('select', 'net-select');
    groupSelect.append(Object.assign(element('option', '', '全部分组 / 节点'), { value: 'all' }));
    const groupOptions = [...new Set(['DIRECT', ...usageLog.availableGroups, ...usageLog.availableNodes])];
    for (const g of groupOptions) {
      const opt = element('option', '', g);
      opt.value = g;
      if (logGroup === g) opt.selected = true;
      groupSelect.append(opt);
    }

    // Type / Status filter dropdown (merges live active/closed + route type)
    const typeSelect = element('select', 'net-select');
    for (const [val, label] of [
      ['all', '所有状态与路由'],
      ['active', '仅进行中 (实时活跃)'],
      ['closed', '仅已结束 (历史)'],
      ['direct', '直连 (DIRECT)'],
      ['proxy', '代理 (PROXY)'],
      ['anomaly', '异常分流 (规则模式)'],
      ['override', '全局 / 直连模式覆盖'],
      ['reject', '拒绝 (REJECT)'],
    ] as const) {
      const opt = element('option', '', label);
      opt.value = val;
      if (logRoute === val) opt.selected = true;
      typeSelect.append(opt);
    }

    // Order toggle: Chronological Log vs Live Active-First
    const orderSeg = element('div', 'net-seg-group');
    for (const [ord, lbl] of [['time', '时间倒序'], ['live', '活跃置顶']] as const) {
      const b = element('button', 'net-seg-btn', lbl);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(logOrder === ord));
      b.addEventListener('click', () => {
        if (logOrder === ord) return;
        logOrder = ord;
        logPage = 1;
        void fetchSnapshot(false);
      });
      orderSeg.append(b);
    }

    // Merge toggle: Collapse repeated requests vs Raw per-connection list
    const mergeSeg = element('div', 'net-seg-group');
    for (const [val, lbl, tip] of [
      [true, '合并重复', '将同一进程+目标+端口+路由/规则的频繁请求合并显示次数与总流量'],
      [false, '逐条明细', '按原始单条连接逐条展开'],
    ] as const) {
      const b = element('button', 'net-seg-btn', lbl);
      b.type = 'button';
      b.title = tip;
      b.setAttribute('aria-pressed', String(logMerge === val));
      b.addEventListener('click', () => {
        if (logMerge === val) return;
        logMerge = val;
        logPage = 1;
        void fetchSnapshot(false);
      });
      mergeSeg.append(b);
    }

    // Keyword filter
    const kwInput = element('input', 'net-input');
    kwInput.type = 'search';
    kwInput.placeholder = '域名 / IP / 规则关键词';
    kwInput.value = logQ;
    kwInput.style.minWidth = '155px';

    const applyLogSearch = () => {
      logProcess = procInput.value.trim();
      logGroup = groupSelect.value;
      logRoute = typeSelect.value as UsageLogRouteFilter;
      logQ = kwInput.value.trim();
      logPage = 1;
      logDatePopoverOpen = false;
      void fetchSnapshot(false);
    };

    for (const inp of [procInput, kwInput]) {
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyLogSearch(); });
    }
    groupSelect.addEventListener('change', applyLogSearch);
    typeSelect.addEventListener('change', applyLogSearch);

    const resetBtn = element('button', 'net-button', '重置筛选');
    resetBtn.type = 'button';
    resetBtn.title = '仅重置上方筛选条件，不会清除规则或历史记录';
    resetBtn.addEventListener('click', () => {
      logPreset = 'today';
      logFromMs = null;
      logToMs = null;
      logProcess = '';
      logGroup = 'all';
      logRoute = 'all';
      logOrder = 'time';
      logMerge = true;
      logQ = '';
      logPage = 1;
      logDatePopoverOpen = false;
      void fetchSnapshot(false);
    });

    const searchBtn = element('button', 'net-button net-button-primary', '搜索');
    searchBtn.type = 'button';
    searchBtn.addEventListener('click', applyLogSearch);

    const deleteFilteredBtn = element(
      'button',
      'net-button net-button-danger',
      armedBulkLogDelete ? '确认删除（仅已结束）' : '删除筛选日志',
    );
    deleteFilteredBtn.type = 'button';
    deleteFilteredBtn.title = '删除当前时间范围与筛选条件下的已结束历史日志（保留进行中连接及今日/本周/本月总流量统计）';
    deleteFilteredBtn.disabled = usageLog.total === 0;
    deleteFilteredBtn.addEventListener('click', () => {
      if (!armedBulkLogDelete) {
        armedBulkLogDelete = true;
        if (bulkDeleteArmTimer) clearTimeout(bulkDeleteArmTimer);
        bulkDeleteArmTimer = setTimeout(() => {
          armedBulkLogDelete = false;
          if (activeTab === 'log') renderUsageLogTab();
        }, 4500);
        renderUsageLogTab();
        setFeedback('再次点击「确认删除（仅已结束）」将清理当前筛选条件下的已结束历史日志。', 'neutral');
        return;
      }
      armedBulkLogDelete = false;
      if (bulkDeleteArmTimer) { clearTimeout(bulkDeleteArmTimer); bulkDeleteArmTimer = null; }
      void postAction<{ deletedCount?: number }>({
        action: 'delete-log-entries',
        scope: 'filtered',
      }).then((res) => {
        setFeedback(`已删除 ${res?.deletedCount ?? 0} 条已结束历史日志（进行中连接与周期总流量不受影响）。`, 'ok');
      }).catch((err: unknown) => {
        setFeedback(err instanceof Error ? err.message : '删除日志失败。', 'error');
      });
    });

    toolbar.append(dateWrap, mergeSeg, orderSeg, procInput, groupSelect, typeSelect, kwInput, resetBtn, searchBtn, deleteFilteredBtn);
    tabBody.append(toolbar);

    if (usageLog.items.length === 0) {
      tabBody.append(element('div', 'net-empty', '所选时间范围与筛选条件下暂无连接日志记录。'));
      return;
    }

    const tableWrap = element('div', 'net-table-wrap');
    const table = element('table', 'net-table');
    table.innerHTML = `<thead><tr>
      <th>时间 / 状态</th>
      <th>应用 / 进程</th>
      <th>目标域名 / 地址</th>
      <th>路由 / 节点</th>
      <th>流量 (总计 / ↑↓)</th>
      <th>耗时 / 跨度</th>
      <th>详情与操作</th>
    </tr></thead>`;
    const tbody = element('tbody', '');

    for (const row of usageLog.items) {
      tbody.append(renderUsageLogRow(row));
    }
    table.append(tbody);
    tableWrap.append(table);
    tabBody.append(tableWrap);

    // Pagination footer
    const pag = element('div', 'net-pagination');
    const countSummary = usageLog.merged
      ? `合并后 ${usageLog.total.toLocaleString()} 组（涵盖 ${(usageLog.rawTotal ?? usageLog.total).toLocaleString()} 条原始请求）`
      : `筛选共 ${usageLog.total.toLocaleString()} 条`;
    pag.append(element('span', 'net-sub-text',
      `${logOrder === 'live' ? '活跃连接置顶' : '按发起时间倒序'} · 当前活跃 ${snapshot.totals.activeConnections} 条 · ${countSummary} · 第 ${usageLog.page} / ${usageLog.totalPages} 页`));

    const pagBtns = element('div', 'net-actions');
    const sizeSelect = element('select', 'net-select');
    for (const sz of [25, 50, 100]) {
      const opt = element('option', '', `${sz} 条/页`);
      opt.value = String(sz);
      if (logPageSize === sz) opt.selected = true;
      sizeSelect.append(opt);
    }
    sizeSelect.addEventListener('change', () => {
      logPageSize = Number(sizeSelect.value) || 50;
      logPage = 1;
      void fetchSnapshot(false);
    });

    const prevBtn = element('button', 'net-button net-button-xs', '上一页');
    prevBtn.type = 'button';
    prevBtn.disabled = usageLog.page <= 1;
    prevBtn.addEventListener('click', () => {
      if (logPage > 1) { logPage--; void fetchSnapshot(false); }
    });

    const nextBtn = element('button', 'net-button net-button-xs', '下一页');
    nextBtn.type = 'button';
    nextBtn.disabled = usageLog.page >= usageLog.totalPages;
    nextBtn.addEventListener('click', () => {
      if (logPage < usageLog.totalPages) { logPage++; void fetchSnapshot(false); }
    });

    pagBtns.append(sizeSelect, prevBtn, nextBtn);
    pag.append(pagBtns);
    tabBody.append(pag);
  }

  function renderUsageLogRow(row: TrafficConnectionRow): HTMLTableRowElement {
    const tr = element('tr', '');
    if (row.anomaly) tr.dataset.anomaly = 'true';
    const mergedCount = row.mergedCount ?? 1;
    const isMerged = mergedCount > 1;
    const mergedActive = row.mergedActiveCount ?? (row.active ? 1 : 0);
    const mergedAnomaly = row.mergedAnomalyCount ?? (row.anomaly ? 1 : 0);
    const rowUnknown = !row.process || row.process.toLowerCase() === 'unknown';

    // Col 1: Exact chronological timestamp + live dot + status tag + merged count badge
    const timeTd = element('td', '');
    timeTd.style.whiteSpace = 'nowrap';
    timeTd.append(element('div', 'net-mono', formatFullTimestamp(row.firstSeenMs)));
    const stWrap = element('div', 'net-row-actions');
    stWrap.style.marginTop = '3px';
    stWrap.style.alignItems = 'center';
    const dot = element('span', 'net-live-dot');
    dot.dataset.active = String(row.active);
    const stText = row.anomaly
      ? (isMerged ? `异常 ×${mergedAnomaly}` : '异常')
      : row.modeOverride === 'global'
        ? (row.active ? '进行中 · 全局接管' : '全局接管')
        : row.modeOverride === 'direct'
          ? (row.active ? '进行中 · 直连接管' : '直连接管')
          : row.active
            ? (isMerged ? `进行中 ${mergedActive}/${mergedCount}` : '进行中')
            : '已结束';
    const stTone = row.anomaly
      ? 'anomaly'
      : row.modeOverride !== 'none'
        ? 'warn'
        : row.active ? 'direct' : '';
    const stBadge = element('span', 'net-pill', stText);
    if (stTone) stBadge.dataset.route = stTone;
    stWrap.append(dot, stBadge);
    if (isMerged) {
      const cntBadge = element('span', 'net-pill', `合并 ×${mergedCount} 次`);
      cntBadge.dataset.route = 'warn';
      stWrap.append(cntBadge);
    }
    timeTd.append(stWrap);

    // Col 2: App / Process
    const procTd = element('td', '');
    const pHead = element('div', 'net-proc-name', rowUnknown ? '未归属进程 (unknown)' : row.process);
    if (!rowUnknown && row.hostApp) pHead.append(element('span', 'net-hostapp-tag', row.hostApp));
    procTd.append(pHead, element('div', 'net-sub-text', `${row.network.toUpperCase()}${row.connType ? ' · ' + row.connType : ''}`));

    // Col 3: Target Host / IP
    const targetTd = element('td', '');
    const primaryTarget = row.host ? `${row.host}:${row.dstPort}` : `${row.dstIp}:${row.dstPort}`;
    targetTd.append(element('div', 'net-mono', primaryTarget));
    if (row.host && row.dstIp) targetTd.append(element('div', 'net-sub-text', row.dstIp));

    // Col 4: Route / Strategy Group / Node
    const routeTd = element('td', '');
    const routePill = element('span', 'net-pill',
      row.routeKind === 'direct' ? '直连 DIRECT' : row.routeKind === 'reject' ? '拒绝 REJECT' : (row.proxyGroup || 'PROXY'));
    routePill.dataset.route = row.routeKind === 'other' ? 'warn' : row.routeKind;
    routeTd.append(routePill);
    if (row.routeKind === 'proxy' && row.exitNode) {
      routeTd.append(element('div', 'net-sub-text', row.exitNode));
    }

    // Col 5: Traffic (Total / Up & Down + average per request when merged)
    const totalBytes = row.uploadBytes + row.downloadBytes;
    const bytesTd = element('td', '');
    bytesTd.style.whiteSpace = 'nowrap';
    bytesTd.append(
      element('div', '', formatBytes(totalBytes)),
      element('div', 'net-sub-text', `↑ ${formatBytes(row.uploadBytes)} / ↓ ${formatBytes(row.downloadBytes)}`),
    );
    if (isMerged) {
      bytesTd.append(element('div', 'net-sub-text', `均值 ${formatBytes(Math.round(totalBytes / mergedCount))}/次`));
    }

    // Col 6: Duration / Time Span with vertical colored indicator bar
    const durTd = element('td', '');
    const spanFrom = isMerged ? (row.mergedSpanFromMs ?? row.firstSeenMs) : row.firstSeenMs;
    const endTs = row.active ? Date.now() : (row.closedMs ?? row.lastSeenMs);
    const durMs = Math.max(0, endTs - spanFrom);
    const durWrap = element('div', 'net-duration-cell');
    const bar = element('span', 'net-duration-bar');
    bar.dataset.speed = row.anomaly ? 'anomaly' : durMs > 120_000 ? 'long' : durMs > 15_000 ? 'mid' : 'fast';
    const durText = element('div', '');
    if (isMerged) {
      durText.append(
        element('div', '', `跨度 ${formatDuration(durMs)}`),
        element('div', 'net-sub-text', `${formatClock(spanFrom)} ~ ${formatClock(row.lastSeenMs)}`),
      );
    } else {
      durText.append(
        element('div', '', `${row.active ? '活跃' : '耗时'} ${formatDuration(durMs)}`),
        element('div', 'net-sub-text', `更新 ${formatClock(row.lastSeenMs)}`),
      );
    }
    durWrap.append(bar, durText);
    durTd.append(durWrap);

    // Col 7: Rule & Chain Details + explicit Domain (hot-reload) vs Process actions
    const detailTd = element('td', '');
    const ruleSummary = row.rulePayload ? `${row.rule}(${row.rulePayload})` : (row.rule || '—');
    detailTd.append(element('div', 'net-mono', ruleSummary));
    if (row.chains.length > 1) {
      detailTd.append(element('div', 'net-sub-text', row.chains.slice().reverse().join(' → ')));
    }
    if ((row.anomaly || row.modeOverride !== 'none') && row.anomalyReason) {
      const aBadge = element('div', 'net-pill', row.anomalyReason);
      aBadge.dataset.route = row.anomaly ? 'anomaly' : 'warn';
      aBadge.style.marginTop = '3px';
      aBadge.style.whiteSpace = 'normal';
      detailTd.append(aBadge);
    }
    const rowExempt = !rowUnknown && isInspectionExemptProcess(row.process);
    if (rowExempt) {
      detailTd.append(element('div', 'net-sub-text', '邮件客户端外链已跳过策略检查（不做规则限制）'));
    }
    const acts = element('div', 'net-row-actions');
    acts.style.marginTop = '4px';
    const canDomainQuick = Boolean(!rowExempt && row.host && !/^[\d.]+$/.test(row.host) && !row.host.includes(':'));
    if (logMerge && isMerged) {
      const expandBtn = element('button', 'net-button net-button-xs', `展开明细 (${mergedCount})`);
      expandBtn.type = 'button';
      expandBtn.title = '切换到逐条明细并定位该目标的所有请求记录';
      expandBtn.addEventListener('click', () => {
        logMerge = false;
        logProcess = rowUnknown ? '' : row.process;
        logQ = row.host || row.dstIp;
        logPage = 1;
        void fetchSnapshot(false);
      });
      acts.append(expandBtn);
    }
    if (canDomainQuick) {
      const domDir = element('button', 'net-button net-button-direct net-button-xs', '域名+直连');
      domDir.type = 'button';
      domDir.title = `将域名 ${row.host} 加入动态直连规则集 (wnc_direct)，毫秒热生效`;
      domDir.addEventListener('click', () => addQuickExpectation('domain', row.host, 'direct', row.host));
      const domPrx = element('button', 'net-button net-button-proxy net-button-xs', '域名+节点');
      domPrx.type = 'button';
      domPrx.title = `将域名 ${row.host} 加入动态代理规则集 (wnc_proxy)，毫秒热生效`;
      domPrx.addEventListener('click', () => addQuickExpectation('domain', row.host, 'proxy', row.host));
      acts.append(domDir, domPrx);
    }
    const lockedSet = new Set(snapshot?.lockedProcesses ?? []);
    const rowProcKey = row.hostApp ? `${row.process.toLowerCase()}::${row.hostApp.toLowerCase()}` : row.process.toLowerCase();
    const rowLocked = !rowUnknown && (lockedSet.has(rowProcKey) || lockedSet.has(row.process.toLowerCase()));
    if (!rowUnknown && !rowExempt && !rowLocked && !canDomainQuick) {
      const procDir = element('button', 'net-button net-button-direct net-button-xs', '进程+直连');
      procDir.type = 'button';
      procDir.title = `添加进程规则 PROCESS-NAME,${row.process},DIRECT（需更新一次 Script.js 生效）`;
      procDir.addEventListener('click', () => addQuickExpectation('process', row.process, 'direct', row.hostApp || row.process));
      const procPrx = element('button', 'net-button net-button-proxy net-button-xs', '进程+节点');
      procPrx.type = 'button';
      procPrx.title = `添加进程规则 PROCESS-NAME,${row.process},Proxy（需更新一次 Script.js 生效）`;
      procPrx.addEventListener('click', () => addQuickExpectation('process', row.process, 'proxy', row.hostApp || row.process));
      acts.append(procDir, procPrx);
    }
    if (!isMerged && row.active && snapshot?.status.connected) {
      const closeBtn = element('button', 'net-button net-button-danger net-button-xs', '断开');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        void postAction({ action: 'close-connection', connectionId: row.id }).then(() => {
          setFeedback(`已关闭连接 ${row.id.slice(0, 8)}。`, 'ok');
        });
      });
      acts.append(closeBtn);
    }
    const deleteAsGroup = logMerge && isMerged;
    const closedInRow = isMerged ? Math.max(0, mergedCount - mergedActive) : (row.active ? 0 : 1);
    if (closedInRow > 0) {
      const delBtn = element(
        'button',
        'net-button net-button-danger net-button-xs',
        deleteAsGroup && mergedActive > 0 ? `删已结束 (${closedInRow})` : '删除',
      );
      delBtn.type = 'button';
      delBtn.title = deleteAsGroup
        ? `删除该合并组内 ${closedInRow} 条已结束的历史日志（保留进行中连接）`
        : '删除该条历史日志';
      delBtn.addEventListener('click', () => {
        const payload = deleteAsGroup
          ? {
              action: 'delete-log-entries',
              scope: 'group',
              group: {
                process: row.process,
                hostApp: row.hostApp,
                host: row.host,
                dstPort: row.dstPort,
                routeKind: row.routeKind,
                proxyGroup: row.proxyGroup,
                exitNode: row.exitNode,
                rule: row.rule,
                rulePayload: row.rulePayload,
                modeOverride: row.modeOverride,
              },
            }
          : {
              action: 'delete-log-entries',
              scope: 'ids',
              ids: [row.id],
            };
        void postAction<{ deletedCount?: number }>(payload).then((res) => {
          setFeedback(`已删除 ${res?.deletedCount ?? 0} 条日志记录。`, 'ok');
        }).catch((err: unknown) => {
          setFeedback(err instanceof Error ? err.message : '删除日志失败。', 'error');
        });
      });
      acts.append(delBtn);
    }
    detailTd.append(acts);

    tr.append(timeTd, procTd, targetTd, routeTd, bytesTd, durTd, detailTd);
    return tr;
  }

  // Unified Tab 3: Runtime Rule Audit + Expected Policies + Global Extend Script Generator + Proxy Groups
  function renderRulesAndPoliciesTab() {
    if (!snapshot) return;
    tabBody.replaceChildren();
    const { runtime, proxyGroups, resolvedAiGroup, expectations } = snapshot;
    const auditById = new Map<number, NetworkRuntimeRuleAudit>(runtime.ruleAudits.map((a) => [a.expectationId, a]));

    // 1. Unified Policy CRUD + Live Runtime Audit Card
    const policyCard = element('div', 'net-drawer');
    const pHead = element('div', 'net-top-bar');
    pHead.append(
      element('h4', '', '期望分流策略与运行时规则审计（驱动异常标红、实时核对 clash-verge.yaml 与扩展脚本）'),
      element('span', 'net-sub-text', runtime.runtimeFound
        ? `配置源: clash-verge.yaml（${runtime.totalRules.toLocaleString()} 条规则 · 更新 ${formatClock(runtime.runtimeMtimeMs)}）`
        : `未找到 Clash Verge 运行时配置（${runtime.configDir}）`),
    );

    const addForm = element('form', 'net-console');
    const row1 = element('div', 'net-form-grid');
    const kindSelect = element('select', 'net-select');
    kindSelect.append(
      Object.assign(element('option', '', '进程名 (PROCESS-NAME)'), { value: 'process' }),
      Object.assign(element('option', '', '域名后缀 (DOMAIN-SUFFIX)'), { value: 'domain' }),
    );
    const kindField = element('div', 'net-field');
    kindField.append(element('label', '', '规则类型'), kindSelect);

    const patInput = element('input', 'net-input');
    patInput.placeholder = '如 Weixin.exe 或 openai.com';
    patInput.required = true;
    const patField = element('div', 'net-field');
    patField.append(element('label', '', '进程名或域名后缀'), patInput);

    const routeSelect = element('select', 'net-select');
    routeSelect.append(
      Object.assign(element('option', '', 'DIRECT（国内直连）'), { value: 'direct' }),
      Object.assign(element('option', '', `PROXY（走 ${resolvedAiGroup} 节点组）`), { value: 'proxy' }),
    );
    const routeField = element('div', 'net-field');
    routeField.append(element('label', '', '期望路由'), routeSelect);

    const labelInput = element('input', 'net-input');
    labelInput.placeholder = '备注（如 微信 4.0 / Codex CLI）';
    const labelField = element('div', 'net-field');
    labelField.append(element('label', '', '说明备注'), labelInput);

    const submitWrap = element('div', 'net-field');
    submitWrap.append(element('label', '', '提交'), Object.assign(element('button', 'net-button net-button-primary', '新增 / 更新策略'), { type: 'submit' }));
    row1.append(kindField, patField, routeField, labelField, submitWrap);
    addForm.append(row1);

    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const expected = routeSelect.value as ExpectedRoute;
      void postAction({
        action: 'upsert-expectation',
        targetKind: kindSelect.value as ExpectationTargetKind,
        pattern: patInput.value.trim(),
        expectedRoute: expected,
        targetGroup: expected === 'direct' ? 'DIRECT' : snapshot?.resolvedAiGroup || 'OpenAI',
        label: labelInput.value.trim(),
        enabled: true,
      }).then(() => {
        patInput.value = '';
        labelInput.value = '';
        setFeedback('期望分流策略已更新，并已重新审计与生成全局扩展脚本。', 'ok');
      }).catch((err: unknown) => {
        setFeedback(err instanceof Error ? err.message : '添加策略失败。', 'error');
      });
    });

    const tableWrap = element('div', 'net-table-wrap');
    const table = element('table', 'net-table');
    table.innerHTML = `<thead><tr>
      <th>启用</th>
      <th>规则类型 / 匹配项</th>
      <th>期望方向</th>
      <th>运行时审计状态</th>
      <th>实际命中的前排规则</th>
      <th>操作</th>
    </tr></thead>`;
    const tbody = element('tbody', '');
    for (const exp of expectations) {
      tbody.append(renderUnifiedRuleRow(exp, auditById.get(exp.id), resolvedAiGroup));
    }
    table.append(tbody);
    tableWrap.append(table);
    policyCard.append(pHead, addForm, tableWrap);
    tabBody.append(policyCard);

    // 1.5 Chrome Extension & Mihomo RULE-SET Hot-Reload Bridge Card
    const bridgeCard = element('div', 'net-drawer');
    const rp = snapshot.ruleProviders;
    const bHead = element('div', 'net-top-bar');
    const bTitleWrap = element('div', 'net-status-group');
    bTitleWrap.append(element('h4', '', 'Chrome 插件联动（WNC Clash Bridge）与 RULE-SET 毫秒热重载'));
    const rpPill = element('span', 'net-pill', rp.hotReloadReady
      ? `热重载已就绪 · wnc_direct (${rp.wncDirectCount}) / wnc_proxy (${rp.wncProxyCount})`
      : '待挂载规则集 · 请粘贴下方最新 Script.js 并重载订阅一次');
    rpPill.dataset.route = rp.hotReloadReady ? 'direct' : 'warn';
    bTitleWrap.append(rpPill);

    const bBtns = element('div', 'net-actions');
    const reloadRpBtn = element('button', 'net-button net-button-primary net-button-xs', '立即热重载规则集');
    reloadRpBtn.type = 'button';
    reloadRpBtn.disabled = !snapshot.status.connected;
    reloadRpBtn.addEventListener('click', () => {
      void postAction<{ reload?: { ok: boolean; reloaded: string[]; error: string | null } }>({ action: 'reload-providers' }).then((res) => {
        if (res.reload?.ok) {
          setFeedback(`已热重载动态规则集：${res.reload.reloaded.join('、')}。`, 'ok');
        } else {
          setFeedback(res.reload?.error || '未能热重载规则集，请先粘贴新版 Script.js 并重载订阅一次。', 'error');
        }
      });
    });
    const extPath = 'E:\\Binich\\White Night City\\extensions\\wnc-clash-bridge';
    const copyExtBtn = element('button', 'net-button net-button-xs', '复制 Chrome 扩展目录路径');
    copyExtBtn.type = 'button';
    copyExtBtn.addEventListener('click', () => {
      void copyText(extPath).then((ok) => setFeedback(ok ? `已复制扩展目录：${extPath}` : '复制失败。', ok ? 'ok' : 'error'));
    });
    const directYamlLink = element('a', 'net-button net-button-xs', '查看 direct.yaml');
    directYamlLink.href = '/studio/network-rules/direct.yaml';
    directYamlLink.target = '_blank';
    directYamlLink.style.textDecoration = 'none';
    const proxyYamlLink = element('a', 'net-button net-button-xs', '查看 proxy.yaml');
    proxyYamlLink.href = '/studio/network-rules/proxy.yaml';
    proxyYamlLink.target = '_blank';
    proxyYamlLink.style.textDecoration = 'none';
    bBtns.append(reloadRpBtn, copyExtBtn, directYamlLink, proxyYamlLink);
    bHead.append(bTitleWrap, bBtns);

    const bSteps = element('ol', 'net-setup-steps');
    bSteps.innerHTML = [
      '<li><strong>一次性挂载动态规则集</strong>：点击下方「复制完整脚本」粘贴进 Clash Verge Rev 的全局扩展脚本并重载订阅一次，即可启用 <code>wnc_direct</code> / <code>wnc_proxy</code>（Mihomo 自动缓存至本地 <code>./ruleset/</code>，离线亦生效，且完全兼容 TUN 模式）。</li>',
      `<li><strong>安装 Chrome 扩展</strong>：打开 <code>chrome://extensions/</code> → 开启右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选中 <code>${extPath}</code>。此后在任意网页点扩展图标即可实时看命中规则、切节点/模式，并一键将当前域名热切为直连或代理。</li>`,
    ].join('');
    bridgeCard.append(bHead, bSteps);
    tabBody.append(bridgeCard);

    // 2. Bottom 2-column grid: Global Extend Script Generator + Proxy Groups & Top Rules Preview
    const bottomGrid = element('div', 'net-split-grid');

    const scriptCard = element('div', 'net-drawer');
    const scriptHead = element('div', 'net-top-bar');
    scriptHead.append(element('h4', '', `Clash Verge 全局扩展脚本（AI 组: ${resolvedAiGroup}）`));
    const copyBtns = element('div', 'net-actions');
    const copyFullBtn = element('button', 'net-button net-button-primary net-button-xs', '复制完整脚本');
    copyFullBtn.type = 'button';
    copyFullBtn.addEventListener('click', () => {
      if (!snapshot) return;
      void copyText(snapshot.generatedScript).then((ok) => {
        setFeedback(ok ? '已复制完整 Clash Verge 全局扩展脚本！' : '复制失败，请手动复制。', ok ? 'ok' : 'error');
      });
    });
    const copyRulesBtn = element('button', 'net-button net-button-xs', '仅复制 YAML 规则片段');
    copyRulesBtn.type = 'button';
    copyRulesBtn.addEventListener('click', () => {
      if (!snapshot) return;
      const yamlLines = snapshot.expectations
        .filter((e) => e.enabled)
        .map((e) => `  - ${e.targetKind === 'process' ? 'PROCESS-NAME' : 'DOMAIN-SUFFIX'},${e.pattern},${e.expectedRoute === 'direct' ? 'DIRECT' : snapshot!.resolvedAiGroup}`)
        .join('\n');
      void copyText(yamlLines).then((ok) => {
        setFeedback(ok ? '已复制 YAML 规则片段。' : '复制失败。', ok ? 'ok' : 'error');
      });
    });
    copyBtns.append(copyFullBtn, copyRulesBtn);
    scriptHead.append(copyBtns);

    const scriptArea = element('textarea', 'net-script-box');
    scriptArea.readOnly = true;
    scriptArea.value = snapshot.generatedScript;
    scriptCard.append(
      scriptHead,
      element('p', 'net-message', '脚本内置本地回环/局域网保护、wnc_direct / wnc_proxy 动态域名规则集（供 Chrome 插件毫秒热更新）、进程规则以及 find-process-mode = strict。'),
      scriptArea,
    );

    const runtimeRight = element('div', 'net-drawer');
    runtimeRight.append(element('h4', '', `当前订阅策略组 (${proxyGroups.length}) 与生效规则预览`));
    if (proxyGroups.length > 0) {
      const gGrid = element('div', 'net-group-grid');
      for (const g of proxyGroups) {
        const card = element('div', 'net-group-card');
        if (g.name === resolvedAiGroup) card.dataset.selected = 'true';
        const titleEl = element('strong', '', g.name + (g.name === resolvedAiGroup ? ' ★ AI' : ''));
        titleEl.title = g.name;
        const nodeText = g.now ? `当前节点: ${g.now}` : `类型: ${g.type}`;
        const nodeEl = element('span', '', nodeText);
        nodeEl.title = nodeText;
        card.append(titleEl, nodeEl);
        if (g.type === 'Selector' && Array.isArray(g.all) && g.all.length > 0 && snapshot.status.connected) {
          const sel = element('select', 'net-select');
          sel.title = g.now || g.name;
          sel.style.marginTop = '4px';
          for (const node of g.all) {
            const opt = element('option', '', node);
            opt.value = node;
            if (node === g.now) opt.selected = true;
            sel.append(opt);
          }
          sel.addEventListener('change', () => {
            void postAction({ action: 'select-proxy', group: g.name, name: sel.value }).then(() => {
              setFeedback(`已将策略组 ${g.name} 切换为「${sel.value}」。`, 'ok');
            });
          });
          card.append(sel);
        }
        gGrid.append(card);
      }
      runtimeRight.append(gGrid);
    } else {
      runtimeRight.append(element('p', 'net-message', '暂未检测到订阅策略组。'));
    }

    if (runtime.customTopRules.length > 0) {
      const details = element('details', 'net-drawer');
      details.append(element('summary', 'net-message', `查看 clash-verge.yaml 前 ${Math.min(40, runtime.customTopRules.length)} 条生效规则（点击展开）`));
      const pre = element('pre', 'net-mono', runtime.customTopRules.slice(0, 40).map((r, i) => `${String(i + 1).padStart(2, ' ')}. ${r}`).join('\n'));
      pre.style.margin = '0';
      pre.style.whiteSpace = 'pre-wrap';
      details.append(pre);
      runtimeRight.append(details);
    }

    bottomGrid.append(scriptCard, runtimeRight);
    tabBody.append(bottomGrid);
  }

  function renderUnifiedRuleRow(exp: RoutingExpectation, audit: NetworkRuntimeRuleAudit | undefined, resolvedAiGroup: string): HTMLTableRowElement {
    const tr = element('tr', '');
    if (audit?.status === 'mismatch') tr.dataset.anomaly = 'true';

    const enTd = element('td', '');
    const chk = element('input', '');
    chk.type = 'checkbox';
    chk.checked = exp.enabled;
    chk.setAttribute('aria-label', `启用 ${exp.pattern}`);
    chk.addEventListener('change', () => {
      void postAction({ action: 'toggle-expectation', id: exp.id, enabled: chk.checked }).then(() => {
        setFeedback(`已${chk.checked ? '启用' : '暂停'}策略 ${exp.pattern}。`, 'ok');
      });
    });
    enTd.append(chk);

    const patTd = element('td', '');
    patTd.append(
      element('div', 'net-mono', `${exp.targetKind === 'process' ? 'PROCESS-NAME' : 'DOMAIN-SUFFIX'},${exp.pattern}`),
      element('div', 'net-sub-text', exp.label || '—'),
    );

    const rTd = element('td', '');
    const pill = element('span', 'net-pill', exp.expectedRoute === 'direct' ? 'DIRECT' : exp.targetGroup || resolvedAiGroup);
    pill.dataset.route = exp.expectedRoute;
    rTd.append(pill);

    const stTd = element('td', '');
    const status = audit?.status ?? (exp.enabled ? 'missing' : 'disabled');
    const stPill = element('span', 'net-pill',
      status === 'ok' ? '已生效' : status === 'mismatch' ? '方向冲突' : status === 'missing' ? '未命中' : '已暂停');
    stPill.dataset.route = status === 'ok' ? 'direct' : status === 'mismatch' ? 'anomaly' : 'warn';
    stTd.append(stPill, element('div', 'net-sub-text', audit?.note || ''));

    const hitTd = element('td', 'net-mono', audit?.matchedRule || '—');

    const delTd = element('td', '');
    const delBtn = element('button', 'net-button net-button-danger net-button-xs', '删除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => {
      void postAction({ action: 'delete-expectation', id: exp.id }).then(() => {
        setFeedback(`已删除策略 ${exp.pattern}。`, 'ok');
      });
    });
    delTd.append(delBtn);

    tr.append(enTd, patTd, rTd, stTd, hitTd, delTd);
    return tr;
  }

  function renderTabBody() {
    if (activeTab === 'apps') renderAppsTab();
    else if (activeTab === 'log') renderUsageLogTab();
    else renderRulesAndPoliciesTab();
  }

  function renderAll() {
    if (snapshot) syncBannerDismissState(snapshot);
    renderHeader();
    renderSetupGuide();
    renderSettingsDrawer();
    renderPeriodPanel();
    renderKpis();
    renderModeNoticeBanner();
    renderAnomalyBanner();
    renderTrendCard();
    renderTabs();
    renderTabBody();
  }

  // Event wiring
  windowSelect.addEventListener('change', () => {
    windowFilter = windowSelect.value as NetworkSnapshot['window'];
    void fetchSnapshot(false);
  });

  autoBtn.addEventListener('click', () => {
    autoRefresh = !autoRefresh;
    autoBtn.textContent = autoRefresh ? '自动刷新: 开 (3s)' : '自动刷新: 关';
    autoBtn.className = autoRefresh ? 'net-button net-button-primary' : 'net-button';
  });

  syncBtn.addEventListener('click', () => {
    void postAction({ action: 'poll-now' }).then(() => {
      setFeedback('已同步最新 Clash Verge 配置与连接数据。', 'ok');
    }).catch((err: unknown) => {
      setFeedback(err instanceof Error ? err.message : '同步失败。', 'error');
    });
  });

  settingsBtn.addEventListener('click', () => {
    showSettings = !showSettings;
    renderSettingsDrawer();
    renderSetupGuide();
  });

  void fetchSnapshot(true);
  refreshTimer = setInterval(() => {
    if (!autoRefresh || busy || document.hidden || lifetime.signal.aborted) return;
    if (showSettings || activeTab === 'rules' || logDatePopoverOpen || isHoveringTrend) return;
    const focused = document.activeElement;
    if (focused && root.contains(focused) && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)) return;
    void fetchSnapshot(false);
  }, 3000);

  return () => {
    lifetime.abort();
    if (refreshTimer) clearInterval(refreshTimer);
    if (bulkDeleteArmTimer) clearTimeout(bulkDeleteArmTimer);
  };
}
