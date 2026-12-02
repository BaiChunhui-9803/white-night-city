export type NetworkControllerMode = 'auto' | 'http' | 'pipe';
export type NetworkRouteKind = 'direct' | 'proxy' | 'reject' | 'other';
export type ExpectedRoute = 'direct' | 'proxy';
export type ExpectationTargetKind = 'process' | 'domain';
export type ModeOverrideKind = 'none' | 'global' | 'direct';
export type TrendGranularity = 'minute' | 'hour' | 'day' | 'week';
export type UsageLogRouteFilter = 'all' | 'active' | 'closed' | 'direct' | 'proxy' | 'reject' | 'anomaly' | 'override';
export type UsageLogSort = 'time' | 'live';

export interface NetworkSettings {
  controllerMode: NetworkControllerMode;
  controllerUrl: string;
  hasSecret: boolean;
  secretHint: string;
  preferredAiGroup: string;
  pollEnabled: boolean;
  pollIntervalMs: number;
  retentionHours: number;
}

export interface NetworkRuntimeRuleAudit {
  expectationId: number;
  targetKind: ExpectationTargetKind;
  pattern: string;
  expectedRoute: ExpectedRoute;
  targetGroup: string;
  label: string;
  enabled: boolean;
  matchedInRuntime: boolean;
  matchedRule: string | null;
  matchedRuleIndex: number | null;
  status: 'ok' | 'mismatch' | 'missing' | 'disabled';
  note: string;
}

export interface ClashVergeRuntimeConfig {
  configDir: string;
  found: boolean;
  vergeFound: boolean;
  runtimeFound: boolean;
  activeProfileUid: string | null;
  activeProfileName: string | null;
  hasGlobalScript: boolean;
  globalScriptUpdatedAt: number | null;
  mode: string | null;
  mixedPort: number | null;
  tunEnabled: boolean | null;
  tunStack: string | null;
  systemProxyEnabled: boolean | null;
  findProcessMode: string | null;
  dnsEnhancedMode: string | null;
  externalControllerEnabled: boolean | null;
  externalController: string | null;
  externalControllerPipe: string | null;
  suggestedControllerUrl: string;
  hasConfigSecret: boolean;
  proxyGroups: { name: string; type: string }[];
  totalRules: number;
  customTopRules: string[];
  runtimeMtimeMs: number | null;
  ruleAudits: NetworkRuntimeRuleAudit[];
}

export interface MihomoStatus {
  connected: boolean;
  transport: 'http' | 'pipe' | 'none';
  endpoint: string;
  version: string | null;
  meta: boolean;
  mode: string | null;
  tunEnabled: boolean | null;
  findProcessMode: string | null;
  mixedPort: number | null;
  lastPollAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  activeConnections: number;
  uploadRateBps: number;
  downloadRateBps: number;
  memoryBytes: number | null;
}

export interface RoutingExpectation {
  id: number;
  targetKind: ExpectationTargetKind;
  pattern: string;
  expectedRoute: ExpectedRoute;
  targetGroup: string;
  label: string;
  enabled: boolean;
  createdMs: number;
}

export interface TrafficConnectionRow {
  id: string;
  firstSeenMs: number;
  lastSeenMs: number;
  closedMs: number | null;
  active: boolean;
  process: string;
  processPath: string;
  hostApp: string;
  host: string;
  dstIp: string;
  dstPort: string;
  srcIp: string;
  srcPort: string;
  network: string;
  connType: string;
  rule: string;
  rulePayload: string;
  chains: string[];
  routeKind: NetworkRouteKind;
  proxyGroup: string;
  exitNode: string;
  uploadBytes: number;
  downloadBytes: number;
  expectedRoute: ExpectedRoute | null;
  expectationLabel: string;
  anomaly: boolean;
  modeOverride: ModeOverrideKind;
  anomalyReason: string;
  mergedCount?: number;
  mergedActiveCount?: number;
  mergedAnomalyCount?: number;
  mergedSpanFromMs?: number;
}

export interface ProcessTrafficSummary {
  key: string;
  process: string;
  hostApp: string;
  processPath: string;
  activeConnections: number;
  totalConnections: number;
  directConnections: number;
  proxyConnections: number;
  rejectConnections: number;
  anomalyConnections: number;
  modeOverrideConnections: number;
  directBytes: number;
  proxyBytes: number;
  uploadBytes: number;
  downloadBytes: number;
  totalBytes: number;
  lastSeenMs: number;
  topHosts: string[];
  topRules: string[];
  exitNodes: string[];
  expectedRoute: ExpectedRoute | null;
  expectationLabel: string;
  anomalyReasons: string[];
  locked?: boolean;
}

export interface TrafficBucket {
  bucketMs: number;
  uploadBytes: number;
  downloadBytes: number;
  directBytes: number;
  proxyBytes: number;
  activeConns: number;
  anomalyConns: number;
}

export interface TrendBucket {
  startMs: number;
  endMs: number;
  label: string;
  rangeLabel: string;
  uploadBytes: number;
  downloadBytes: number;
  directBytes: number;
  proxyBytes: number;
  totalBytes: number;
  connCount: number;
  activeConns: number;
  anomalyConns: number;
}

export interface ProxyNodeShare {
  exitNode: string;
  proxyGroup: string;
  uploadBytes: number;
  downloadBytes: number;
  totalBytes: number;
  sharePct: number;
  connCount: number;
}

export interface PeriodTrafficSummary {
  period: 'today' | 'week' | 'month';
  label: string;
  fromMs: number;
  toMs: number;
  directBytes: number;
  proxyBytes: number;
  rejectBytes: number;
  uploadBytes: number;
  downloadBytes: number;
  totalBytes: number;
  directPct: number;
  proxyPct: number;
  connCount: number;
  nodes: ProxyNodeShare[];
}

export interface PeriodStatsBundle {
  today: PeriodTrafficSummary;
  week: PeriodTrafficSummary;
  month: PeriodTrafficSummary;
}

export interface DirectOptimizationCandidate {
  key: string;
  process: string;
  hostApp: string;
  proxyBytes: number;
  directBytes: number;
  proxyConnections: number;
  directConnections: number;
  topHosts: string[];
  topRules: string[];
  exitNodes: string[];
  confidence: 'high' | 'medium' | 'review';
  reason: string;
}

export interface UsageLogPage {
  items: TrafficConnectionRow[];
  total: number;
  rawTotal?: number;
  merged?: boolean;
  page: number;
  pageSize: number;
  totalPages: number;
  fromMs: number;
  toMs: number;
  availableGroups: string[];
  availableNodes: string[];
}

export interface ProxyGroupInfo {
  name: string;
  type: string;
  now: string | null;
  allCount: number;
  all?: string[];
}

export interface RuleProvidersStatus {
  wncDirectLoaded: boolean;
  wncProxyLoaded: boolean;
  wncDirectCount: number;
  wncProxyCount: number;
  hotReloadReady: boolean;
}

export interface SocketPreviewRow {
  pid: number;
  process: string;
  hostApp: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  classification: 'proxy-port' | 'tun-fakeip' | 'direct-or-tun' | 'local';
  classificationLabel: string;
  expectedRoute: ExpectedRoute | null;
  expectationLabel: string;
}

export interface NetworkTotals {
  totalConnections: number;
  activeConnections: number;
  directConnections: number;
  proxyConnections: number;
  rejectConnections: number;
  anomalyConnections: number;
  modeOverrideConnections: number;
  activeModeOverrideConnections: number;
  directBytes: number;
  proxyBytes: number;
  uploadBytes: number;
  downloadBytes: number;
  totalBytes: number;
  distinctProcesses: number;
}

export interface NetworkSnapshot {
  generatedAt: number;
  window: '1h' | '6h' | '24h' | '72h' | 'all';
  trendGranularity: TrendGranularity;
  settings: NetworkSettings;
  status: MihomoStatus;
  runtime: ClashVergeRuntimeConfig;
  periodStats: PeriodStatsBundle;
  totals: NetworkTotals;
  processes: ProcessTrafficSummary[];
  directCandidates: DirectOptimizationCandidate[];
  anomalies: TrafficConnectionRow[];
  modeOverrides: TrafficConnectionRow[];
  connections: TrafficConnectionRow[];
  totalFilteredConnections: number;
  usageLog: UsageLogPage;
  buckets: TrafficBucket[];
  trendBuckets: TrendBucket[];
  expectations: RoutingExpectation[];
  lockedProcesses: string[];
  proxyGroups: ProxyGroupInfo[];
  ruleProviders: RuleProvidersStatus;
  resolvedAiGroup: string;
  generatedScript: string;
  socketPreview: SocketPreviewRow[];
}

export const INSPECTION_EXEMPT_PROCESSES = new Set<string>(['mailmaster.exe']);

export function isInspectionExemptProcess(processName: string): boolean {
  return INSPECTION_EXEMPT_PROCESSES.has(processName.trim().toLowerCase());
}
