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
  detail?: string;
}

export interface HubLineSeries {
  id: string;
  label: string;
  colorKey: string;
  dashed?: boolean;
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
    yLabel?: string;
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
  kind: 'hrl-latent' | 'sc2ba-tsne';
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
    url: string;
    alt: string;
    downloads: { label: string; url: string }[];
  };
  lineCharts?: HubLineChartSpec[];
  boxplots?: HubBoxplotSpec[];
  heatmaps?: HubHeatmapSpec[];
  barCharts?: HubBarChartSpec[];
  liveMM?: HubLiveMMProgress;
  layers3d?: HubLayersSpec;
  combatCases?: HubCasesSpec;
  embeddedBoard?: HubEmbeddedBoardSpec;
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
}
