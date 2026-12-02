export type HubPhase = 'complete' | 'running' | 'analysis' | 'stale' | 'failed' | 'planned' | 'archived';
export type HubSection = 'pin' | 'active' | 'archived';

export interface HubArtifact {
  id: string;
  label: string;
  url: string;
  downloadUrl?: string;
  mimeType: string;
  kind: 'figure' | 'pdf' | 'svg' | 'csv' | 'json' | 'markdown' | 'drawio' | 'html' | 'other';
  localPath?: string;
  sizeBytes?: number;
}

export interface HubKpiTile {
  label: string;
  value: string;
  caption?: string;
  tone?: 'default' | 'accent' | 'positive' | 'negative' | 'muted';
}

export interface HubTable {
  id: string;
  title: string;
  subtitle?: string;
  columns: string[];
  rows: string[][];
  footerRows?: string[][];
  wrapCells?: boolean;
}

export interface HubLinePoint {
  x: number;
  xLabel?: string;
  y: number;
  yLow?: number;
  yHigh?: number;
  detail?: string;
}

export interface HubLineSeries {
  id: string;
  label: string;
  colorKey: string;
  dashed?: boolean;
  hideDots?: boolean;
  points: HubLinePoint[];
}

export interface HubLineChartSpec {
  id: string;
  title: string;
  subtitle?: string;
  xLabel: string;
  yLabel: string;
  yUnit: string;
  yMin?: number;
  yMax?: number;
  series: HubLineSeries[];
  views?: {
    id: string;
    label: string;
    subtitle?: string;
    yLabel?: string;
    yUnit?: string;
    yMin?: number;
    yMax?: number;
    series: HubLineSeries[];
  }[];
}

export interface HubBoxStat {
  q1: number;
  median: number;
  q3: number;
  low: number;
  high: number;
  outliers?: number[];
  interval95?: [number, number];
  mean?: number;
  n?: number;
}

export interface HubBoxplotSpec {
  id: string;
  title: string;
  subtitle?: string;
  footnote?: string;
  groups: {
    key: string;
    label: string;
    series: Record<string, HubBoxStat>;
  }[];
  modes: {
    id: string;
    label: string;
    yLabel: string;
    unit: string;
    yMin?: number;
    yMax?: number;
    keys: { key: string; label: string; colorKey: string }[];
  }[];
}

export interface HubHeatmapSpec {
  id: string;
  title: string;
  subtitle?: string;
  policies: string[];
  cells: {
    policy: string;
    opponent: string;
    games: number;
    wins: number;
    losses: number;
    draws: number;
    winRate: number;
    redWins?: number;
    redLosses?: number;
    redDraws?: number;
    blueWins?: number;
    blueLosses?: number;
    blueDraws?: number;
  }[];
  ranking?: { policy: string; meanWinRate: number }[];
}

export interface HubBarChartSpec {
  id: string;
  title: string;
  subtitle?: string;
  yLabel: string;
  yUnit: string;
  yMin?: number;
  yMax?: number;
  zeroLine?: boolean;
  groups: {
    label: string;
    bars: { key: string; label: string; value: number; colorKey: string; caption?: string }[];
  }[];
}

export interface HubPairedScenarioItem {
  id: string;
  label: string;
  badge?: string;
  category?: string;
  v15Tag?: string;
  v15Tone?: 'stable' | 'v15' | 'running' | 'muted';
  summary?: string;
  curve: HubLineChartSpec;
  boxplot?: HubBoxplotSpec;
  barChart?: HubBarChartSpec;
}

export interface HubPairedComparisonSpec {
  id: string;
  title: string;
  subtitle?: string;
  categories?: { id: string; label: string }[];
  items: HubPairedScenarioItem[];
}

export type HubMatrixCellState =
  | 'complete'
  | 'partial'
  | 'running'
  | 'queued'
  | 'blocked'
  | 'unplanned'
  | 'not_applicable';

export interface HubCoverageSeedDetail {
  seed: number;
  state: 'done' | 'milestone' | 'running' | 'queued' | 'blocked' | 'missing';
  episodes?: number;
  targetEpisodes?: number;
  frozenWr?: number | null;
  r100Wr?: number | null;
  nearWr?: number | null;
}

export interface HubCoverageMatrixColumn {
  id: string;
  group: string;
  label: string;
  subLabel?: string;
  batchTag?: string;
  regime?: 'fixed-bot' | 'pool-all9';
  method?: string;
  stage?: 'base' | 'anneal' | 'pk' | 'probe';
  peerGroupKind?: 'main' | 'ablation' | 'sensitivity';
}

export interface HubCoverageMatrixCell {
  colId: string;
  state: HubMatrixCellState;
  plannedSeeds: number;
  doneSeeds: number;
  runningSeeds: number;
  blockedSeeds: number;
  badgeText: string;
  metricText?: string;
  r100Text?: string;
  note?: string;
  cliHint?: string;
  seeds?: HubCoverageSeedDetail[];
}

export interface HubCoverageMatrixRow {
  scenario: string;
  suiteGroup: string;
  budgetLabel?: string;
  cells: HubCoverageMatrixCell[];
}

export interface HubCoverageMatrixSpec {
  id: string;
  tabLabel: string;
  title: string;
  subtitle: string;
  metricUnitLabel?: string;
  summaryCounts: {
    plannedCells: number;
    completeCells: number;
    partialOrRunningCells: number;
    queuedCells: number;
    blockedCells: number;
    unplannedCells: number;
    naCells: number;
    plannedArms: number;
    doneArms: number;
    runningArms: number;
  };
  columns: HubCoverageMatrixColumn[];
  rows: HubCoverageMatrixRow[];
  footnote?: string;
}

export interface HubCoverageMatrixBoardSpec {
  id: string;
  title: string;
  subtitle?: string;
  matrices: HubCoverageMatrixSpec[];
}

export interface HubSeedTrace {
  seed: number;
  state: 'done' | 'milestone' | 'running' | 'queued' | 'blocked' | 'missing';
  episodes: number;
  targetEpisodes?: number;
  baseSplitEp?: number;
  baseFrozenWr?: number | null;
  annealFrozenWr?: number | null;
  baseR100Wr?: number | null;
  annealR100Wr?: number | null;
  stdWr?: number | null;
  nearWr?: number | null;
  /** Compact [episode, winRatePct] pairs for Rolling-100 training curve (0 -> base or 0 -> full annealed) */
  r100Pts: [number, number][];
  /** Compact [episode, winRatePct] pairs for Periodic Frozen Eval curve (0 -> full annealed) */
  frozenPts: [number, number][];
  /** Per-opponent frozen win rates (%) for SC2BA 9-opponent diagnostics */
  basePerOpp?: Record<string, number>;
  annealPerOpp?: Record<string, number>;
}

export interface HubOpponentBreakdownRow {
  batch: 'v15' | 'v14';
  regime: 'pool-all9' | 'fixed-bot';
  scenario: string;
  suiteTag: 'large' | 'terran' | 'protoss' | 'asym';
  tags: string[];
  method: string;
  methodLabel: string;
  colorKey: string;
  seedsDone: number;
  perOpp: Record<string, number>;
  all9: number;
  algos8: number;
  exW1: number;
  exW2: number;
  worstOpp: string;
  worstWr: number;
}

export interface HubOpponentBreakdownBoardSpec {
  id: string;
  title: string;
  subtitle?: string;
  opponents: string[];
  methods: { id: string; label: string; colorKey: string }[];
  categories: { id: string; label: string; scenarios: string[] }[];
  rows: HubOpponentBreakdownRow[];
  footnote?: string;
}

export interface HubMethodSpotlightBundle {
  key: string;
  scenario: string;
  regime: 'fixed-bot' | 'pool-all9';
  method: string;
  label: string;
  colorKey: string;
  dashed?: boolean;
  category: 'main' | 'ablation' | 'sensitivity';
  baseSplitEp: number;
  fullTargetEp: number;
  plannedSeeds: number;
  seeds: HubSeedTrace[];
}

export interface HubScenarioPkSeedArena {
  seed: number;
  totalMatches: number;
  policies: string[];
  cells: HubHeatmapSpec['cells'];
  ranking: { policy: string; meanWinRate: number }[];
}

export interface HubCoverageSpotlightCatalog {
  bundles: Record<string, HubMethodSpotlightBundle>;
  peerGroups: Record<string, string[]>;
  pkByScenario?: Record<string, {
    scenario: string;
    v14Arenas: HubScenarioPkSeedArena[];
  }>;
}

export interface HubLiveMMProgress {
  overview: boolean;
  steps: number[];
  seedCount: number;
  showBars: boolean;
  methods: string[];
  updatedAt?: string;
  scenes: {
    key: string;
    label: string;
    training: { seed: string; method: string; step: number; start_step: number; wins: number; episodes: number; verified: boolean }[];
    frozen: { seed: string; method: string; step: number; wins: number; episodes: number; verified: boolean; reused?: boolean }[];
  }[];
}

export interface HubLayersSpec {
  dataUrl: string;
  palettes: HubLayerPaletteCatalog;
  paperPdfBaseUrl?: string;
  paperPngBaseUrl?: string;
  cellsCsvUrl?: string;
}

export interface HubLayerPaletteCatalog {
  defaults: { units: string; influence: string; contact: string };
  groups: {
    units: { id: string; label: string; friendly: string; enemy: string }[];
    influence: { id: string; label: string; source?: string; colors?: string[] }[];
    contact: { id: string; label: string; source?: string; colors?: string[] }[];
  };
}

export interface HubCasesSpec {
  dataUrl: string;
}

export interface HubEmbeddedBoardSpec {
  kind: 'hrl-latent' | 'sc2ba-tsne' | 'paper-gallery';
  title: string;
  subtitle?: string;
  url: string;
  height?: number;
}

export interface HubNarrativeSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export type HubRoadmapStatus = 'complete' | 'running' | 'reserved' | 'partial' | 'deferred';

export interface HubRoadmapTrack {
  id: string;
  label: string;
  shortLabel: string;
  subtitle: string;
  colorKey: 'emerald' | 'cyan' | 'violet' | 'amber' | 'gold' | 'slate';
  lane: number;
}

export interface HubRoadmapNode {
  id: string;
  code: string;
  trackId: string;
  col: number;
  title: string;
  shortTitle: string;
  platform: string;
  priority?: string;
  status: HubRoadmapStatus;
  progressText?: string;
  progressPct?: number;
  estimate?: string;
  paperSection: string;
  summary: string;
  findings?: string[];
  deliverables?: string[];
  parents: string[];
  linkSameHub?: { batchId: string; recordId: string; label: string };
  linkExternalHub?: { href: string; label: string };
}

export interface HubRoadmapReportBlock {
  badge: string;
  title: string;
  tone?: 'positive' | 'accent' | 'warn' | 'muted';
  summary: string;
  bullets: string[];
  metrics?: { label: string; value: string }[];
  link?: { label: string; href?: string; sameBatch?: string; sameRecord?: string };
}

export interface HubRoadmapReportTab {
  id: string;
  label: string;
  subtitle: string;
  blocks?: HubRoadmapReportBlock[];
  table?: HubTable;
}

export interface HubRoadmapBoardSpec {
  id: string;
  title: string;
  subtitle: string;
  routeBadge: string;
  updatedAt: string;
  liveSummary: string;
  tracks: HubRoadmapTrack[];
  nodes: HubRoadmapNode[];
  reportTabs: HubRoadmapReportTab[];
}

export interface HubPlanNode {
  title: string;
  status: 'evidence' | 'question' | 'current' | 'planned' | 'complete' | 'running';
  text?: string;
  linkBatch?: string;
  linkRecord?: string;
  linkLabel?: string;
  children?: HubPlanNode[];
}

export interface HubRecord {
  id: string;
  batchId: string;
  recordNumber: string;
  task: string;
  taskLabel: string;
  title: string;
  description: string;
  createdAt: string;
  publishedAt?: string;
  phase: HubPhase;
  section: HubSection;
  headline?: string;
  kpis?: HubKpiTile[];
  config?: { label: string; value: string }[];
  progressText?: string;
  tables?: HubTable[];
  notesTitle?: string;
  notes?: string[];
  sections?: HubNarrativeSection[];
  figure?: {
    title: string;
    subtitle?: string;
    url: string;
    alt: string;
    downloads: { label: string; url: string }[];
  };
  extraFigures?: {
    id: string;
    title: string;
    subtitle?: string;
    url: string;
    alt: string;
    downloads: { label: string; url: string }[];
  }[];
  lineCharts?: HubLineChartSpec[];
  boxplots?: HubBoxplotSpec[];
  heatmaps?: HubHeatmapSpec[];
  barCharts?: HubBarChartSpec[];
  pairedComparison?: HubPairedComparisonSpec;
  coverageBoard?: HubCoverageMatrixBoardSpec;
  opponentBreakdownBoard?: HubOpponentBreakdownBoardSpec;
  liveMM?: HubLiveMMProgress;
  layers3d?: HubLayersSpec;
  combatCases?: HubCasesSpec;
  embeddedBoard?: HubEmbeddedBoardSpec;
  roadmapBoard?: HubRoadmapBoardSpec;
  artifacts: HubArtifact[];
  sources?: { label: string; href: string; external?: boolean }[];
  rawPaths?: { label: string; path: string }[];
}

export interface HubBatch {
  id: string;
  code: string;
  title: string;
  createdAt: string;
  section: HubSection;
  summary?: string;
  records: HubRecord[];
}

export interface HubRawSource {
  label: string;
  path: string;
  description: string;
  exists: boolean;
}

export interface HubPlanEntry {
  id: string;
  title: string;
  subtitle: string;
  batchId?: string;
  recordId?: string;
  documentUrl?: string;
  tree: HubPlanNode;
  trackerTable?: HubTable;
}

export interface HubProjectPayload {
  projectId: string;
  repository: string;
  title: string;
  subtitle: string;
  codexThreadId: string;
  codexThreadTitle: string;
  updatedAt: string;
  liveAvailable: boolean;
  overviewKpis: HubKpiTile[];
  tasks: Record<string, string>;
  batches: HubBatch[];
  plans: HubPlanEntry[];
  rawSources: HubRawSource[];
  coverageSpotlight?: HubCoverageSpotlightCatalog;
}
