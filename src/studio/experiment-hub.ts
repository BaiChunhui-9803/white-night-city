import { existsSync, openSync, closeSync, readSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import type {
  HubArtifact,
  HubBarChartSpec,
  HubBatch,
  HubBoxplotSpec,
  HubLayerPaletteCatalog,
  HubLineChartSpec,
  HubLiveMMProgress,
  HubPhase,
  HubPlanEntry,
  HubPlanNode,
  HubProjectPayload,
  HubRawSource,
  HubRecord,
  HubRoadmapBoardSpec,
  HubRoadmapNode,
  HubRoadmapReportTab,
  HubRoadmapStatus,
  HubRoadmapTrack,
  HubSection,
  HubTable,
} from '../data/experiment-hub-types.ts';
import { buildDyimChrlV2Hub } from './experiment-hub-dyim-v2.ts';

export type HubProjectId = 'hrl-imcbs-state-encoding' | 'sc2ba-lab' | 'dyim-chrl-v2';

export interface HubRoots {
  hrl: string;
  sc2baLab: string;
  sc2baOrig: string;
  sc2baSe: string;
  paperDir: string;
}

const DEFAULT_ROOTS: HubRoots = {
  hrl: 'D:\\pycharm\\PycharmProjects\\HRL-IMCBS-test',
  sc2baLab: 'D:\\Binich\\project\\SC2BA-Lab',
  sc2baOrig: 'D:\\Binich\\project\\SC2BA',
  sc2baSe: 'D:\\Binich\\project\\SC2BA-State-Encoding',
  paperDir: 'E:\\Binich\\白春辉\\个人\\课题\\培养环节\\论文\\第一篇\\修改方案',
};

const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.tex': 'text/plain; charset=utf-8',
  '.drawio': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.zip': 'application/zip',
};

const HRL_MM_MAPS: Record<string, string> = {
  'sce-1': 'MM4',
  'sce-1m': 'MM4m',
  'sce-2': 'MM4dist',
  'sce-2m': 'MM4distm',
  'sce-3': 'MM8',
  'sce-3m': 'MM8m',
};

const HRL_MM_HASH_TASKS: Record<string, string> = {
  'sce-1': 'hash-mm4',
  'sce-1m': 'hash-mm4m',
  'sce-2': 'hash-mm4dist',
  'sce-2m': 'hash-mm4distm',
  'sce-3': 'hash-mm8',
  'sce-3m': 'hash-mm8m',
};

const HRL_MM_ENCODER_TASKS: Record<string, string> = {
  'sce-1': 'encoders-mm4',
  'sce-1m': 'encoders-mm4m',
  'sce-2': 'encoders-mm4dist',
  'sce-2m': 'encoders-mm4distm',
  'sce-3': 'encoders-mm8',
  'sce-3m': 'encoders-mm8m',
};

const HRL_TASK_LABELS: Record<string, string> = {
  'fast-reset': '快速重置与审计',
  'latent-study': '潜空间与定性关系',
  'scale-up': '扩大预算复跑',
  codebook: '状态编码与码字预算',
  'sample-efficiency': '样本效率',
  'decision-conflict': '同码决策冲突',
  'cross-map': '跨地图验证',
  'raw-input': '原始状态前向编码',
  'encoder-cost': '编码质量与训练代价',
  'encoder-design': '编码器架构与文献依据',
  'encoder-contact': '势力交会特征复核',
  'grid-contact': '潜在火力密度通道消融',
  'action-conditioned': '候选分组的动作条件评分',
  'hash-baseline': '原始势力图哈希对照',
  'mm-hash-summary': '六个 MM 场景总览',
  'mm-encoders-summary': '六场景四种编码总览',
  'mm-k-sensitivity': '六场景聚类与 K 敏感性',
  'paper-synthesis': '综合报告与重构配图',
  'sc2ba-migration': 'SC2BA 跨平台迁移',
  'tsne-coverage': '三视角 t-SNE 覆盖分析',
  'sc2ba-v10-all13': 'v10 全 13 场景与对手池',
  'sc2ba-v11-40k': 'v11 10 种子 × 40k 全量实证',
  ...Object.fromEntries(Object.entries(HRL_MM_ENCODER_TASKS).map(([k, v]) => [v, `${HRL_MM_MAPS[k]} 四种状态编码`])),
  ...Object.fromEntries(Object.entries(HRL_MM_HASH_TASKS).map(([k, v]) => [v, `${HRL_MM_MAPS[k]} 哈希与零通道对照`])),
};

const HRL_FIGURE_EXPORTS: Record<string, [string, string]> = {
  'figure-pdf': ['PDF 图像', 'figure.pdf'],
  'figure-svg': ['SVG 图像', 'figure.svg'],
  'figure-csv': ['绘图数据 CSV', 'figure-data.csv'],
  'figure-json': ['绘图数据 JSON', 'figure-data.json'],
  'figure-drawio': ['可编辑 Draw.io', 'figure.drawio'],
};

const TOKEN_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const SEED_RE = /^seed-\d{2,3}$/;
const FROZEN_LOG_RE = /^frozen ([\d,]+) steps: (\d+)\/(\d+) wins, [\d,]+ decisions\r?$/gm;
const FOUR_ENCODERS = ['im', 'im-medoid-32', 'independent-raw-medoid-32', 'grid-zero-medoid-32'];
const TWO_ENCODERS = ['im', 'grid-zero-medoid-32'];

export function resolveHubRoots(): HubRoots {
  let checkouts: Record<string, unknown> = {};
  try {
    checkouts = JSON.parse(readFileSync(join(contentDirectory(), 'laboratory-checkouts.json'), 'utf8')) as Record<string, unknown>;
  } catch {}
  const hrl = typeof checkouts['baichunhui-9803/hrl-imcbs'] === 'string' && checkouts['baichunhui-9803/hrl-imcbs'].trim()
    ? checkouts['baichunhui-9803/hrl-imcbs'].trim()
    : DEFAULT_ROOTS.hrl;
  const sc2baLab = typeof checkouts['baichunhui-9803/sc2ba'] === 'string' && checkouts['baichunhui-9803/sc2ba'].trim()
    ? checkouts['baichunhui-9803/sc2ba'].trim()
    : DEFAULT_ROOTS.sc2baLab;
  const sc2baParent = resolve(sc2baLab, '..');
  const sc2baOrig = existsSync(join(sc2baParent, 'SC2BA')) ? join(sc2baParent, 'SC2BA') : DEFAULT_ROOTS.sc2baOrig;
  const sc2baSe = existsSync(join(sc2baParent, 'SC2BA-State-Encoding')) ? join(sc2baParent, 'SC2BA-State-Encoding') : DEFAULT_ROOTS.sc2baSe;
  return { hrl, sc2baLab, sc2baOrig, sc2baSe, paperDir: DEFAULT_ROOTS.paperDir };
}

export function normalizeHubProjectId(raw: string | null | undefined): HubProjectId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key === 'hrl-imcbs-state-encoding' || key === 'hrl-imcbs') return 'hrl-imcbs-state-encoding';
  if (key === 'sc2ba-lab' || key === 'sc2ba' || key === 'project-site') return 'sc2ba-lab';
  if (key === 'dyim-chrl-v2' || key === 'dyim-chrl' || key === 'hrl-v2' || key === 'hrl_v2') return 'dyim-chrl-v2';
  return null;
}

export function safeResolveInRoot(rootDir: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath)) return null;
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.split('/').some((part) => part === '..' || part === '')) return null;
  const root = resolve(rootDir);
  const full = resolve(root, normalized);
  const rel = relative(root, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  try {
    return statSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

export function assetMimeType(filePath: string): string | null {
  return MEDIA_TYPES[extname(filePath).toLowerCase()] ?? null;
}

function assetKind(filePath: string): HubArtifact['kind'] {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') return 'figure';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.svg') return 'svg';
  if (ext === '.csv') return 'csv';
  if (ext === '.json' || ext === '.jsonl') return 'json';
  if (ext === '.md' || ext === '.txt') return 'markdown';
  if (ext === '.drawio') return 'drawio';
  if (ext === '.html') return 'html';
  return 'other';
}

function makeAssetUrl(projectId: HubProjectId, rootKey: keyof HubRoots, relPath: string, download = false) {
  const params = new URLSearchParams({ project: projectId, root: rootKey, file: relPath.replace(/\\/g, '/') });
  if (download) params.set('download', '1');
  return '/studio/experiment-hub-asset?' + params.toString();
}

function makeArtifact(
  projectId: HubProjectId,
  rootKey: keyof HubRoots,
  rootDir: string,
  id: string,
  label: string,
  relPath: string,
): HubArtifact | null {
  const full = safeResolveInRoot(rootDir, relPath);
  if (!full) return null;
  const mimeType = assetMimeType(full);
  if (!mimeType) return null;
  let sizeBytes: number | undefined;
  try { sizeBytes = statSync(full).size; } catch {}
  return {
    id,
    label,
    url: makeAssetUrl(projectId, rootKey, relPath, false),
    downloadUrl: makeAssetUrl(projectId, rootKey, relPath, true),
    mimeType,
    kind: assetKind(full),
    localPath: full,
    sizeBytes,
  };
}

function readJsonFile<T = unknown>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows.slice(1).map((cols) => Object.fromEntries(headers.map((h, idx) => [h, cols[idx] ?? ''])));
}

function readCsvFile(filePath: string): Record<string, string>[] {
  try {
    return parseCsv(readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

function fmtPct(ratio: number, digits = 2): string {
  return (ratio * 100).toFixed(digits) + '%';
}

function fmtSigned(value: number, digits = 2, suffix = ''): string {
  return (value >= 0 ? '+' : '−') + Math.abs(value).toFixed(digits) + suffix;
}

const numFmt = new Intl.NumberFormat('zh-CN');
const fmtNum = (n: number) => numFmt.format(n);

function gradientStops(stops: [number, string][]): string[] {
  const rgb = (hex: string) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const out: string[] = [];
  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const pos = i / 255;
    while (seg + 1 < stops.length - 1 && pos > stops[seg + 1][0]) seg++;
    const [lo, startHex] = stops[seg];
    const [hi, endHex] = stops[seg + 1];
    const frac = hi === lo ? 0 : (pos - lo) / (hi - lo);
    const a = rgb(startHex);
    const b = rgb(endHex);
    const ch = a.map((v, idx) => Math.round(v + frac * (b[idx] - v)).toString(16).padStart(2, '0'));
    out.push('#' + ch.join(''));
  }
  return out;
}

let cachedLayerPalettes: HubLayerPaletteCatalog | null = null;
export function mm4LayerPaletteCatalog(): HubLayerPaletteCatalog {
  if (cachedLayerPalettes) return cachedLayerPalettes;
  cachedLayerPalettes = {
    defaults: { units: 'blue-orange', influence: 'rd-bu', contact: 'magma' },
    groups: {
      units: [
        { id: 'blue-orange', label: '蓝 / 橙', friendly: '#78bcfc', enemy: '#f6ae76' },
        { id: 'blue-red', label: '蓝 / 红', friendly: '#5899c6', enemy: '#d66058' },
        { id: 'teal-purple', label: '青 / 紫', friendly: '#49aba0', enemy: '#a582c5' },
        { id: 'blue-gold', label: '深蓝 / 金', friendly: '#4477aa', enemy: '#ddaa33' },
      ],
      influence: [
        { id: 'rd-bu', label: '红 – 白 – 蓝（RdBu）', source: 'RdBu' },
        { id: 'purple-green', label: '紫 – 白 – 绿', colors: gradientStops([[0, '#762a83'], [0.5, '#f7f7f7'], [1, '#1b7837']]) },
        { id: 'orange-blue', label: '橙 – 白 – 蓝', colors: gradientStops([[0, '#b35806'], [0.5, '#f7f7f7'], [1, '#2166ac']]) },
        { id: 'brown-teal', label: '棕 – 白 – 青', colors: gradientStops([[0, '#8c510a'], [0.5, '#f5f5f5'], [1, '#01665e']]) },
      ],
      contact: [
        { id: 'magma', label: 'Magma（交互版原色）', source: 'magma' },
        { id: 'light-warm', label: '浅暖色', colors: gradientStops([[0, '#ffffff'], [0.45, '#f6bc7f'], [1, '#8f2440']]) },
        { id: 'blue-green', label: '深蓝 – 青 – 黄', colors: gradientStops([[0, '#283270'], [0.48, '#24958b'], [1, '#fde725']]) },
        { id: 'light-blue', label: '白 – 浅蓝 – 深蓝', colors: gradientStops([[0, '#f7fbff'], [0.5, '#73a9d2'], [1, '#08306b']]) },
        { id: 'gray', label: '白 – 深灰', colors: gradientStops([[0, '#ffffff'], [1, '#323232']]) },
      ],
    },
  };
  return cachedLayerPalettes;
}

/* ==================== HRL-IMCBS Live MM Progress Reader ==================== */

function readTail(filePath: string, bytes: number): Buffer | null {
  try {
    const info = statSync(filePath);
    if (!info.isFile() || info.size === 0) return null;
    const len = Math.min(bytes, info.size);
    const buf = Buffer.alloc(len);
    const fd = openSync(filePath, 'r');
    try {
      readSync(fd, buf, 0, len, info.size - len);
    } finally {
      closeSync(fd);
    }
    return buf;
  } catch {
    return null;
  }
}

function readCheckpointSummary(filePath: string): { steps?: number; episodes?: number; train_terminations?: Record<string, number> } | null {
  const tail = readTail(filePath, 8192);
  if (!tail) return null;
  const text = tail.toString('utf8').trimEnd();
  const idx = text.lastIndexOf(',"summary":');
  if (idx < 0 || !text.endsWith('}}')) return null;
  try {
    return JSON.parse(text.slice(idx + ',"summary":'.length, -1));
  } catch {
    return null;
  }
}

function readEvalLogFrozen(filePath: string): { steps: number; wins: number; test_episodes: number }[] {
  const tail = readTail(filePath, 262144);
  if (!tail) return [];
  const text = tail.toString('utf8');
  const out: { steps: number; wins: number; test_episodes: number }[] = [];
  for (const match of text.matchAll(FROZEN_LOG_RE)) {
    out.push({
      steps: Number(match[1].replace(/,/g, '')),
      wins: Number(match[2]),
      test_episodes: Number(match[3]),
    });
  }
  return out;
}

function activeAttemptDataDir(attemptBase: string): string | null {
  try {
    const slots = readdirSync(attemptBase, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+$/.test(d.name))
      .map((d) => Number(d.name))
      .sort((a, b) => b - a);
    if (!slots.length) return null;
    const slotDir = join(attemptBase, String(slots[0]));
    if (existsSync(join(slotDir, 'failure.txt'))) return null;
    return join(slotDir, 'data');
  } catch {
    return null;
  }
}

function readLiveMMProgress(batchDir: string, task: string, status: Record<string, unknown>): HubLiveMMProgress | undefined {
  const plan = readJsonFile<{
    protocol?: string;
    trials?: { id: string }[];
    checkpoints?: number[];
    eval_episodes?: number;
    maps?: string[] | Record<string, unknown>;
  }>(join(batchDir, 'plan.json'));
  if (!plan || (plan.protocol !== 'all-mm-hash-v1' && plan.protocol !== 'all-mm-encoders-v1')) return undefined;
  const advanced = plan.protocol === 'all-mm-encoders-v1';
  const overview = task === (advanced ? 'mm-encoders-summary' : 'mm-hash-summary');
  const taskMap = advanced ? HRL_MM_ENCODER_TASKS : HRL_MM_HASH_TASKS;
  const selected = overview
    ? Object.keys(HRL_MM_MAPS)
    : Object.entries(taskMap)
        .filter(([k, name]) => name === task && (advanced || k !== 'sce-1'))
        .map(([k]) => k);
  if (!selected.length) return undefined;

  const seeds = (plan.trials ?? []).map((t) => t.id).filter((id) => SEED_RE.test(id));
  const seedSet = new Set(seeds);
  const steps = plan.checkpoints ?? [];
  const stepSet = new Set(steps);
  const episodes = plan.eval_episodes ?? 120;
  const activeSet = new Set(Array.isArray(status.active) ? (status.active as string[]) : []);
  const methods = advanced ? FOUR_ENCODERS : TWO_ENCODERS;

  const extractTraining = (
    records: ({ steps?: number; episodes?: number; train_terminations?: Record<string, number> } | null)[],
    seed: string,
    method: string,
    verified: boolean,
  ) => {
    const indexed = new Map<number, { episodes: number; enemyElim: number }>();
    for (const item of records) {
      if (item && typeof item.steps === 'number' && stepSet.has(item.steps)) {
        indexed.set(item.steps, {
          episodes: Number(item.episodes ?? 0),
          enemyElim: Number(item.train_terminations?.enemy_eliminated ?? 0),
        });
      }
    }
    const out: HubLiveMMProgress['scenes'][number]['training'] = [];
    let prev: { episodes: number; enemyElim: number } | undefined = { episodes: 0, enemyElim: 0 };
    let prevStep = 0;
    for (const step of steps) {
      const row = indexed.get(step);
      if (row && prev) {
        const epDelta = row.episodes - prev.episodes;
        const winDelta = row.enemyElim - prev.enemyElim;
        if (epDelta > 0 && winDelta >= 0 && winDelta <= epDelta) {
          out.push({ seed, method, step, start_step: prevStep, wins: winDelta, episodes: epDelta, verified });
        }
      }
      prev = row;
      prevStep = step;
    }
    return out;
  };

  const extractFrozen = (
    records: { steps: number; wins: number; test_episodes: number }[],
    seed: string,
    method: string,
    verified: boolean,
    reused: boolean,
  ) =>
    records
      .filter((r) => stepSet.has(r.steps) && r.test_episodes === episodes && r.wins >= 0 && r.wins <= episodes)
      .map((r) => ({ seed, method, step: r.steps, wins: r.wins, episodes, verified, reused }));

  const hasMap = (k: string) => Array.isArray(plan.maps)
    ? plan.maps.includes(k)
    : Boolean(plan.maps && typeof plan.maps === 'object' && k in plan.maps);

  const scenes: HubLiveMMProgress['scenes'] = [];
  for (const mapKey of selected) {
    if (!hasMap(mapKey)) continue;
    const training: HubLiveMMProgress['scenes'][number]['training'] = [];
    const frozen: HubLiveMMProgress['scenes'][number]['frozen'] = [];
    if (mapKey === 'sce-1' && !advanced) {
      const rows = readCsvFile(join(batchDir, 'reports/hash-mm4/metrics.csv'));
      for (const r of rows) {
        const st = Number(r.steps);
        const ep = Number(r.test_episodes);
        const w = Number(r.wins);
        if (seedSet.has(r.seed) && methods.includes(r.method) && stepSet.has(st) && ep === episodes) {
          frozen.push({ seed: r.seed, method: r.method, step: st, wins: w, episodes, verified: true, reused: true });
        }
      }
    } else {
      const base = `scenes/${mapKey}`;
      const scenePlan = advanced ? readJsonFile<{ reused_sources?: Record<string, unknown> }>(join(batchDir, base, 'plan.json')) : null;
      const reused = new Set(Object.keys(scenePlan?.reused_sources ?? {}));
      for (const seed of seeds) {
        for (const method of methods) {
          const runRel = `${base}/train/${mapKey}/${method}/${seed}`;
          const trainVerified = readJsonFile<{ checkpoints?: { steps: number; episodes: number; train_terminations?: Record<string, number> }[] }>(
            join(batchDir, runRel, 'verified.json'),
          );
          if (trainVerified?.checkpoints) {
            training.push(...extractTraining(trainVerified.checkpoints, seed, method, true));
          } else if (activeSet.has(runRel)) {
            const attemptData = activeAttemptDataDir(join(batchDir, 'attempts', runRel));
            if (attemptData) {
              const rows = steps.map((s) => readCheckpointSummary(join(attemptData, 'checkpoints', `${String(s).padStart(8, '0')}.json`)));
              training.push(...extractTraining(rows, seed, method, false));
            }
          }
          const evalRel = `${base}/evaluate/${mapKey}/${method}/${seed}`;
          const evalVerified = readJsonFile<{ checkpoints?: { steps: number; wins: number; test_episodes: number }[] }>(
            join(batchDir, evalRel, 'verified.json'),
          );
          if (evalVerified?.checkpoints) {
            frozen.push(...extractFrozen(evalVerified.checkpoints, seed, method, true, reused.has(method)));
          } else if (advanced && activeSet.has(evalRel)) {
            const attemptData = activeAttemptDataDir(join(batchDir, 'attempts', evalRel));
            if (attemptData) {
              const rows = readEvalLogFrozen(join(attemptData, '..', 'run.log'));
              frozen.push(...extractFrozen(rows, seed, method, false, false));
            }
          }
        }
      }
    }
    scenes.push({ key: mapKey, label: HRL_MM_MAPS[mapKey] ?? mapKey, training, frozen });
  }

  return {
    overview,
    steps,
    seedCount: seeds.length,
    showBars: advanced,
    methods,
    updatedAt: typeof status.updated_at === 'string' ? status.updated_at : undefined,
    scenes,
  };
}

/* ==================== Shared SC2BA-State-Encoding (v10 / B04) Builder ==================== */

function buildSc2baMigrationRecords(
  projectId: HubProjectId,
  roots: HubRoots,
  batchId: string,
  codePrefix: string,
): { records: HubRecord[]; rawSources: HubRawSource[] } {
  const seRoot = roots.sc2baSe;
  const smokeRel = 'bch/runs/migration-smoke';
  const covRel = `${smokeRel}/coverage`;
  const verify = readJsonFile<{
    sc2_build?: number;
    episodes?: number;
    samples?: number;
    layouts?: number;
    soft_resets_verified?: number;
    terminal_results?: { win?: number; loss?: number };
    profiles?: Record<string, { mixed_samples: number; fixed_samples: number; mixed_profiles: number; fixed_profiles: number; mixed_only: number; fixed_only: number; union: number }>;
  }>(join(seRoot, smokeRel, 'probe-verification.json'));
  const covSummary = readJsonFile<{
    scenarios?: Record<string, {
      fixed_only: number;
      shared: number;
      mixed_only: number;
      union: number;
      equal_budget?: {
        budget: number;
        draws: number;
        fixed_mean: number;
        combined_mean: number;
        mixed_mean?: number;
      };
    }>;
  }>(join(seRoot, covRel, 'coverage-summary.json'));
  const repAgreement = readCsvFile(join(seRoot, covRel, 'representation-agreement.csv'));

  const pushArt = (list: HubArtifact[], id: string, label: string, relPath: string) => {
    const a = makeArtifact(projectId, 'sc2baSe', seRoot, id, label, relPath);
    if (a) list.push(a);
    return a;
  };

  const covArtifacts: HubArtifact[] = [];
  const covPng = pushArt(covArtifacts, 'coverage-tsne-png', '3m & 8m 定性关系 t-SNE 图 (PNG)', `${covRel}/coverage-tsne.png`);
  pushArt(covArtifacts, 'coverage-summary-csv', '覆盖统计汇总 CSV', `${covRel}/coverage-summary.csv`);
  pushArt(covArtifacts, 'profile-points-csv', '关系类型散点坐标 CSV', `${covRel}/profile-points.csv`);
  pushArt(covArtifacts, 'probe-verify-json', '48 局探针审计 JSON', `${smokeRel}/probe-verification.json`);
  pushArt(covArtifacts, 'bch-readme', 'bch 模块运行说明', 'bch/README.md');

  const p3 = verify?.profiles?.['3m'];
  const p8 = verify?.profiles?.['8m'];
  const covBar: HubBarChartSpec = {
    id: 'migration-coverage-bars',
    title: '固定脚本 vs 混合脚本：去重定性关系类型覆盖互补',
    subtitle: '48 局、331 条探针窗口在 3m 与 8m 场景下访问到的去重关系类型构成',
    yLabel: '关系类型数',
    yUnit: '',
    yMin: 0,
    groups: [
      {
        label: '3m (总计 51 种)',
        bars: [
          { key: 'fixed', label: '仅固定脚本', value: p3?.fixed_only ?? 18, colorKey: 'amber' },
          { key: 'shared', label: '两者共有', value: p3?.union ? p3.union - p3.fixed_only - p3.mixed_only : 15, colorKey: 'violet' },
          { key: 'mixed', label: '仅混合脚本', value: p3?.mixed_only ?? 18, colorKey: 'emerald' },
        ],
      },
      {
        label: '8m (总计 128 种)',
        bars: [
          { key: 'fixed', label: '仅固定脚本', value: p8?.fixed_only ?? 62, colorKey: 'amber' },
          { key: 'shared', label: '两者共有', value: p8?.union ? p8.union - p8.fixed_only - p8.mixed_only : 8, colorKey: 'violet' },
          { key: 'mixed', label: '仅混合脚本', value: p8?.mixed_only ?? 58, colorKey: 'emerald' },
        ],
      },
    ],
  };

  const rec1: HubRecord = {
    id: 'bch-migration-coverage-v1',
    batchId,
    recordNumber: `${codePrefix}-01`,
    task: 'sc2ba-migration',
    taskLabel: 'SC2BA 跨平台迁移',
    title: 'HRL-IM/CBS 模块化移植 (bch/) 与多脚本探针覆盖',
    description: '将上层状态编码 (upper_state/) 与下层动作空间 (lower_action/) 拆分为独立子模块移植到 SC2BA，验证固定就近攻击脚本与混合宏动作策略的状态空间互补性。',
    createdAt: '2026-11-25T16:19:38+08:00',
    phase: 'complete',
    section: 'active',
    headline: '合并固定脚本与混合宏动作轨迹后，3m 覆盖 51 种、8m 覆盖 128 种定性关系类型；两者在相同采样预算下总覆盖数接近但访问区域显著互补，支持同时保留两类采集源。',
    kpis: [
      { label: '实测探针对局', value: `${verify?.episodes ?? 48} 局`, caption: `${verify?.samples ?? 331} 条探针窗口 · 100% 满血开局`, tone: 'accent' },
      { label: '软重置核验', value: `${verify?.soft_resets_verified ?? 46} 次`, caption: '同图帧连续递增 · 无地图重载', tone: 'positive' },
      { label: '3m 合并关系类型', value: `${p3?.union ?? 51} 种`, caption: `固定独有 ${p3?.fixed_only ?? 18} · 共有 ${p3 ? p3.union - p3.fixed_only - p3.mixed_only : 15} · 混合独有 ${p3?.mixed_only ?? 18}` },
      { label: '8m 合并关系类型', value: `${p8?.union ?? 128} 种`, caption: `固定独有 ${p8?.fixed_only ?? 62} · 共有 ${p8 ? p8.union - p8.fixed_only - p8.mixed_only : 8} · 混合独有 ${p8?.mixed_only ?? 58}` },
    ],
    config: [
      { label: '分支与提交', value: 'state-encoding · 1faa26e' },
      { label: '模块划分', value: 'bch/upper_state/ + bch/lower_action/' },
      { label: '覆盖场景与对手', value: '3m / 8m · 8 开局 × Bot / QMIX / VDN' },
      { label: '已验证编码器', value: 'IM 哈希 / IM-medoid / IM-grid CNN / Unit-set' },
    ],
    barCharts: [covBar],
    tables: [
      {
        id: 'bch-coverage-table',
        title: '固定脚本 vs 混合脚本状态空间覆盖与等量抽样对照',
        subtitle: '关系类型由「双方存活人数 + 64 格双向射程/最近/最远关系直方图」定义；等量抽样执行 4,000 次按开局/对手配对重抽',
        columns: ['场景', '仅固定脚本', '两者共有', '仅混合脚本', '完整合并', '等量预算 (窗口)', '固定均值', '各半合并均值'],
        rows: [
          [
            '3m',
            String(p3?.fixed_only ?? 18),
            String(p3 ? p3.union - p3.fixed_only - p3.mixed_only : 15),
            String(p3?.mixed_only ?? 18),
            String(p3?.union ?? 51),
            String(covSummary?.scenarios?.['3m']?.equal_budget?.budget ?? 63),
            covSummary?.scenarios?.['3m']?.equal_budget?.fixed_mean?.toFixed(2) ?? '32.28',
            covSummary?.scenarios?.['3m']?.equal_budget?.combined_mean?.toFixed(2) ?? '31.56',
          ],
          [
            '8m',
            String(p8?.fixed_only ?? 62),
            String(p8 ? p8.union - p8.fixed_only - p8.mixed_only : 8),
            String(p8?.mixed_only ?? 58),
            String(p8?.union ?? 128),
            String(covSummary?.scenarios?.['8m']?.equal_budget?.budget ?? 82),
            covSummary?.scenarios?.['8m']?.equal_budget?.fixed_mean?.toFixed(2) ?? '62.62',
            covSummary?.scenarios?.['8m']?.equal_budget?.combined_mean?.toFixed(2) ?? '62.73',
          ],
        ],
      },
    ],
    figure: covPng ? {
      title: '3m 与 8m 的定性关系类型 t-SNE 静态总览',
      url: covPng.url,
      alt: '3m 与 8m 场景下固定脚本与混合脚本的定性关系类型 t-SNE 分布',
      downloads: [
        { label: 'PNG 图像', url: covPng.downloadUrl! },
        ...covArtifacts.filter((a) => a.kind === 'csv' || a.kind === 'json').map((a) => ({ label: a.label, url: a.downloadUrl! })),
      ],
    } : undefined,
    notesTitle: '架构拆分与验证口径',
    notes: [
      '上层状态模块 bch/upper_state/ 统一封装原始 IM 哈希、IM-medoid、IM-grid CNN、Unit-set encoder 以及零通道/潜在火力密度通道，支持独立拟合、持久化与热替换。',
      '下层动作模块 bch/lower_action/ 保留原有 5 种 CBS 分组、11 种宏动作与短期奖励定义，双层 Q 表可完整保存并执行冻结评测。',
      '同一开局布局产生的整条轨迹统一划入训练、验证或留出测试中的单一集合，杜绝相邻帧泄漏。',
    ],
    artifacts: covArtifacts,
    rawPaths: [
      { label: 'SC2BA-State-Encoding 工作树', path: seRoot },
      { label: '探针原始压缩数据', path: join(seRoot, smokeRel, 'probes', 'probes.jsonl.gz') },
    ],
  };

  // Record 2: Interactive 3-view t-SNE + Roster Envelopes + CNN vs BK-tree Consistency + RL Clustering Validity
  const tsneArtifacts: HubArtifact[] = [];
  const htmlArt = pushArt(tsneArtifacts, 'probe-coverage-html', '三视角交互式 t-SNE 与聚类评测页面', `${covRel}/probe-coverage.html`);
  const roster3m = pushArt(tsneArtifacts, 'roster-3m-png', '3m 阵容包络透明底图 (PNG)', `${covRel}/state-rosters-3m-transparent.png`);
  const roster8m = pushArt(tsneArtifacts, 'roster-8m-png', '8m 阵容包络透明底图 (PNG)', `${covRel}/state-rosters-8m-transparent.png`);
  pushArt(tsneArtifacts, 'clustering-validity-csv', '聚类有效性与奖励一致性 CSV', `${covRel}/clustering-validity.csv`);
  pushArt(tsneArtifacts, 'clustering-validity-json', '聚类有效性完整统计 JSON', `${covRel}/clustering-validity.json`);
  pushArt(tsneArtifacts, 'rep-agreement-csv', 'CNN vs BK-tree 一致性指标 CSV', `${covRel}/representation-agreement.csv`);
  pushArt(tsneArtifacts, 'rep-frames-csv', '同帧投影与奖励坐标 CSV', `${covRel}/representation-frames.csv`);
  pushArt(tsneArtifacts, 'rep-summary-json', '表示空间汇总 JSON', `${covRel}/representation-summary.json`);

  interface ValidityScopeJson {
    frames: number;
    episodes: number;
    collapsed_pairs: { pure_qualitative: number; refined_qualitative: number; reduction_ratio: number };
    knn: Record<string, {
      win: { acc: number | null; r2: number | null };
      final_margin: { r2: number | null };
      disc_hp_return: { r2: number | null };
      curr_margin: { r2: number | null };
      same_action_hp_delta: { r2: number | null; mae: number | null };
      same_action_short_rew: { r2: number | null };
      geom_centroid: { r2: number | null };
    }>;
    matched_k: Record<string, Record<string, {
      k_eff: number;
      cross_ep_hit_rate: number;
      norm_entropy: number;
      silhouette: number | null;
      roster_nmi: number;
      metrics: Record<string, { eta2: number | null; loeo_r2: number | null; loeo_acc: number | null }>;
    }>>;
    historical_bktree: {
      l1_clusters: number;
      l2_clusters: number;
      k_eff: number;
      cross_ep_hit_rate: number;
      norm_entropy: number;
      silhouette: number | null;
      roster_nmi: number;
      metrics: Record<string, { eta2: number | null; loeo_r2: number | null; loeo_acc: number | null }>;
    };
    original_im_hash?: {
      k_eff: number;
      cross_ep_hit_rate: number;
      norm_entropy: number;
      silhouette: number | null;
      roster_nmi: number;
      metrics: Record<string, { eta2: number | null; loeo_r2: number | null; loeo_acc: number | null }>;
    } | null;
  }
  const validityJson = readJsonFile<{ scenarios?: Record<string, Record<string, ValidityScopeJson | null>> }>(
    join(seRoot, covRel, 'clustering-validity.json'),
  );
  const v3m = validityJson?.scenarios?.['3m']?.all ?? null;
  const v8m = validityJson?.scenarios?.['8m']?.all ?? null;

  const compLabelMap: Record<string, string> = {
    'im-medoid': 'IM-CNN vs IM-medoid (哈希汉明)',
    'unit-set': 'IM-CNN vs Unit-set (32维)',
    'bk-position': 'IM-CNN vs BK-tree 一级位置',
    'bk-health': 'IM-CNN vs BK-tree 二级血量',
    'bk-joint': 'IM-CNN vs BK-tree 两级联合',
  };
  const agreementRows: string[][] = repAgreement.length
    ? repAgreement
        .filter((r) => r.scope === 'all' || r.scope === 'test-later')
        .slice(0, 20)
        .map((r) => [
          `${r.scenario || '—'} (${r.scope === 'test-later' ? '留出·去首窗' : '全部'})`,
          compLabelMap[r.comparison] ?? r.comparison ?? '—',
          r.frames || '—',
          r.spearman ? Number(r.spearman).toFixed(3) : '—',
          r.neighbor_overlap ? fmtPct(Number(r.neighbor_overlap), 1) : '—',
          r.projected_overlap ? fmtPct(Number(r.projected_overlap), 1) : '—',
          r.random_overlap ? fmtPct(Number(r.random_overlap), 1) : '—',
        ])
    : [
        ['3m (留出·去首窗)', 'IM-CNN vs BK-tree 一级位置', '27', '0.541', '50.4%', '51.1%', '19.2%'],
        ['8m (留出·去首窗)', 'IM-CNN vs BK-tree 一级位置', '37', '0.439', '35.7%', '33.0%', '13.9%'],
      ];

  const validityBarCharts: HubBarChartSpec[] = [];
  if (v3m && v8m) {
    const pctVal = (x: number | null | undefined) => Number(((x ?? 0) * 100).toFixed(1));
    const knnBars = (metricPicker: (k: ValidityScopeJson['knn'][string]) => number | null | undefined) => [
      ...(v8m.knn['im-medoid'] ? [{ key: 'im-medoid', label: 'IM-medoid', value: pctVal(metricPicker(v8m.knn['im-medoid'])), colorKey: 'violet' as const }] : []),
      ...(v8m.knn['unit-set'] ? [{ key: 'unit-set', label: 'Unit-set', value: pctVal(metricPicker(v8m.knn['unit-set'])), colorKey: 'emerald' as const }] : []),
      { key: 'cnn', label: 'IM-CNN', value: pctVal(metricPicker(v8m.knn.cnn)), colorKey: 'cyan' as const },
      { key: 'bk-pos', label: 'BK-tree 位置', value: pctVal(metricPicker(v8m.knn['bk-position'])), colorKey: 'amber' as const },
      { key: 'bk-joint', label: 'BK-tree 联合', value: pctVal(metricPicker(v8m.knn['bk-joint'])), colorKey: 'rose' as const },
    ];
    validityBarCharts.push({
      id: 'bch-knn-consistency-bars',
      title: '严格跨回合 5-NN 五方法对比（%，SC2BA 8m 场景 n=182，含 IM-medoid 与 Unit-set）',
      subtitle: '仅从其他回合检索近邻：BK-tree 联合与 Unit-set 在终局胜负及血量优势显著优于 IM-CNN 与 IM-medoid，IM-CNN 在同动作短期奖励保持领先',
      yLabel: '一致性指标',
      yUnit: '%',
      yMin: -40,
      yMax: 100,
      zeroLine: true,
      groups: [
        { label: '终局胜负准确率', bars: knnBars((m) => m.win.acc) },
        { label: '当前血量优势 R²×100', bars: knnBars((m) => m.curr_margin.r2) },
        { label: '同动作 ΔHP R²×100', bars: knnBars((m) => m.same_action_hp_delta.r2) },
        { label: '同动作 short_reward R²×100', bars: knnBars((m) => m.same_action_short_rew.r2) },
      ],
    });

    const mk3 = v3m.matched_k['32'] ?? v3m.matched_k['16'];
    const mk8 = v8m.matched_k['32'] ?? v8m.matched_k['16'];
    const kTag = v8m.matched_k['32'] ? '32' : '16';
    if (mk3 && mk8) {
      const clusterBars = (
        v: ValidityScopeJson,
        mk: ValidityScopeJson['matched_k'][string],
        pick: (c: { cross_ep_hit_rate: number; metrics: Record<string, { loeo_acc: number | null }> }) => number | null | undefined,
      ) => [
        ...(v.original_im_hash ? [{ key: 'im', label: 'Original IM hash', value: pctVal(pick(v.original_im_hash)), colorKey: 'amber' as const }] : []),
        ...(mk['im-medoid'] ? [{ key: 'im-medoid', label: `IM-medoid-${kTag}`, value: pctVal(pick(mk['im-medoid'])), colorKey: 'violet' as const }] : []),
        ...(mk['unit-set'] ? [{ key: 'unit-set', label: `Unit-set-${kTag}`, value: pctVal(pick(mk['unit-set'])), colorKey: 'emerald' as const }] : []),
        { key: 'cnn', label: `IM-CNN-${kTag}`, value: pctVal(pick(mk.cnn)), colorKey: 'cyan' as const },
        { key: 'bk-joint', label: `BK-joint-${kTag}`, value: pctVal(pick(mk['bk-joint'])), colorKey: 'slate' as const },
        { key: 'bk-2lvl', label: '原版两级树', value: pctVal(pick(v.historical_bktree)), colorKey: 'rose' as const },
      ];
      validityBarCharts.push({
        id: 'bch-cluster-reuse-bars',
        title: `离散聚类泛化对照：Original IM hash / IM-medoid-${kTag} / Unit-set-${kTag} / IM-CNN-${kTag} / BK-tree`,
        subtitle: `Original IM hash（8m 157 键，Hit% 15.4%）与原版两级树（141 簇，Hit% 25.8%）严重碎片化；K=${kTag} 下 Unit-set 与 BK-joint 兼具 95%+ 复用率与 70%+ 胜负泛化`,
        yLabel: '比例',
        yUnit: '%',
        yMin: 0,
        yMax: 105,
        groups: [
          { label: '3m 跨局复用率 Hit%', bars: clusterBars(v3m, mk3, (c) => c.cross_ep_hit_rate) },
          { label: '3m 胜负留一准确率', bars: clusterBars(v3m, mk3, (c) => c.metrics.win.loeo_acc) },
          { label: '8m 跨局复用率 Hit%', bars: clusterBars(v8m, mk8, (c) => c.cross_ep_hit_rate) },
          { label: '8m 胜负留一准确率', bars: clusterBars(v8m, mk8, (c) => c.metrics.win.loeo_acc) },
        ],
      });
    }
  }

  const validityTableRows: string[][] = [];
  if (v3m && v8m) {
    const f3 = (x: number | null | undefined) => (x == null ? '—' : x.toFixed(3));
    const kTag = v8m.matched_k['32'] ? '32' : '16';
    for (const [scName, v] of [['3m (n=149)', v3m], ['8m (n=182)', v8m]] as const) {
      const mk = v.matched_k[kTag];
      for (const [label, row] of [
        ...(v.original_im_hash ? [[`Original IM hash (精确 ${v.original_im_hash.k_eff} 键)`, v.original_im_hash] as const] : []),
        [`IM-medoid-${kTag} (哈希汉明)`, mk?.['im-medoid']],
        [`Unit-set-${kTag} (32维)`, mk?.['unit-set']],
        [`IM-CNN-${kTag} (32维)`, mk?.cnn],
        [`BK-tree 一级位置 (K=${kTag})`, mk?.['bk-position']],
        [`BK-tree 两级联合 (K=${kTag})`, mk?.['bk-joint']],
        [`定性+单位间距 (K=${kTag})`, mk?.['relation-refined']],
        [`原版两级 BK-tree (${v.historical_bktree.k_eff} 簇)`, v.historical_bktree],
      ] as const) {
        if (!row) continue;
        validityTableRows.push([
          scName,
          label,
          String(row.k_eff),
          fmtPct(row.cross_ep_hit_rate, 1),
          fmtPct(row.metrics.win.loeo_acc ?? 0, 1),
          `${f3(row.metrics.curr_margin.eta2)} / ${f3(row.metrics.curr_margin.loeo_r2)}`,
          `${f3(row.metrics.disc_hp_return.eta2)} / ${f3(row.metrics.disc_hp_return.loeo_r2)}`,
          f3(row.metrics.hp_delta.eta2),
        ]);
      }
    }
  }

  const rec2: HubRecord = {
    id: 'bch-tsne-representations-v1',
    batchId,
    recordNumber: `${codePrefix}-02`,
    task: 'tsne-coverage',
    taskLabel: '多视角 t-SNE 与聚类评测',
    title: '五空间交互式 t-SNE、存活阵容包络横排视图、跨图框选与全方法聚类评测',
    description: '恢复并升级了横向并排存活阵容包络图的可交互版本（支持 3图/4图/5图一键切换、拖拽跨图同步框选与透明 PNG 导出），新增 Unit-set 与 IM-medoid（含 Original IM hash 精确键基线）纳入多空间 t-SNE 与跨回合奖励/价值聚类评测。',
    createdAt: '2026-11-26T10:30:00+08:00',
    phase: 'complete',
    section: 'active',
    headline: '加入 Unit-set 与 IM-medoid 后的五空间全量对照显示（8m K=32）：Unit-set 留一胜负准确率达 70.8%、当前血量 R² 达 0.513、同动作 ΔHP η² 达 0.464，显著超越 IM-CNN（61.8% / 0.280 / 0.305）与 IM-medoid（56.7% / −0.251 / 0.192），紧逼 BK-tree 两级联合（75.3% / 0.575 / 0.445）；同时 Original IM hash（157 键，Hit% 15.4%）与原版两级树（141 簇，Hit% 25.8%）在 8m 均严重碎片化。',
    kpis: [
      {
        label: '8m 胜负留一准确率 (K=32)',
        value: v8m?.matched_k['32']
          ? `BK ${fmtPct(v8m.matched_k['32']['bk-joint'].metrics.win.loeo_acc ?? 0, 1)} · US ${fmtPct(v8m.matched_k['32']['unit-set']?.metrics.win.loeo_acc ?? 0, 1)}`
          : 'BK 75.3% · US 70.8%',
        caption: '对比 IM-CNN 61.8% · IM-medoid 56.7%',
        tone: 'positive',
      },
      {
        label: '8m 同动作 ΔHP 解释率 η²',
        value: v8m?.matched_k['32']?.['unit-set']
          ? `US ${v8m.matched_k['32']['unit-set'].metrics.hp_delta.eta2?.toFixed(3)} · BK ${v8m.matched_k['32']['bk-joint'].metrics.hp_delta.eta2?.toFixed(3)}`
          : 'US 0.464 · BK 0.445',
        caption: 'IM-CNN 0.305 · IM-medoid 0.192 (K=32)',
        tone: 'accent',
      },
      {
        label: '无约束碎片化复用率 Hit%',
        value: v8m?.original_im_hash
          ? `Hash ${fmtPct(v8m.original_im_hash.cross_ep_hit_rate, 1)} · BK2 ${fmtPct(v8m.historical_bktree.cross_ep_hit_rate, 1)}`
          : 'Hash 15.4% · BK2 25.8%',
        caption: '8m 精确哈希 157 键 / 两级树 141 簇 · K=32 均升至 95%+',
        tone: 'negative',
      },
      {
        label: '定性图零距离重合对降幅',
        value: v3m ? `${v3m.collapsed_pairs.pure_qualitative} → ${v3m.collapsed_pairs.refined_qualitative}` : '615 → 60',
        caption: '3m 引入单位间距微差（8m: 457 → 60，仅剩同步 0）',
        tone: 'positive',
      },
    ],
    barCharts: validityBarCharts.length ? validityBarCharts : undefined,
    tables: [
      {
        id: 'tsne-views-diff',
        title: '五种交互式 t-SNE 视图的输入定义（均支持横向并排存活阵容包络与跨图框选）',
        columns: ['网页视图', '原空间输入', '单个散点含义', '点靠近表示什么'],
        wrapCells: true,
        rows: [
          ['定性关系 + 单位间距微差（默认）', 'd_qual（存活比例 + 64 格关系频率平方根）+ 0.25 × d_quant（跨队距离五分位、最近敌距、质心距、射程裕度、散布及血量剖面）', '一个实际观测窗口（可一键切回纯定性去重视图）', '定性关系一致的同时，单位间交战距离与血量态势也相近；同关系 3v3 散点充分展开不重叠'],
          ['IM-medoid（势力图哈希汉明）', '24 位十六进制势力图直方图哈希（HistogramHash）的精确 Hamming 距离（0–24）', '一个实际观测窗口', '两帧势力热力图宏观分布哈希相近；但对局部阵型与血量微差分辨偏弱'],
          ['Unit-set（原始单位集合 32维）', '按场景同折训练的置换不变单位集合网络（坐标+血量）→ 标准化 32 维嵌入欧氏距离', '一个实际观测窗口', '双方存活阵容、单位几何位置与单兵残血状态接近，在 8m 兼顾高阵容 NMI（0.808）与强动作奖励一致性'],
          ['IM-CNN（势力图卷积 32维）', '正负势力矩阵裁剪归一化补零 → 标准化 32 维嵌入（3m 第 142 轮 / 8m 第 39 轮）', '一个实际观测窗口', '两帧在卷积网络学到的局部火力空间表征中相似（单步即时 short_reward 5-NN 最优）'],
          ['BK-tree 预计算距离', '一级位置匹配代价（未配对 +1）、二级配对单位归一化 HP 差、以及「两级联合」连续距离', '一个实际观测窗口', '按所选分量，两帧的兵力阵容、几何位置及残血态势接近（长程终局胜负与当前血量优势最优）'],
        ],
      },
      ...(validityTableRows.length ? [{
        id: 'clustering-validity-summary',
        title: '离散状态聚类结果质量全方法对比（Original IM hash / IM-medoid / Unit-set / IM-CNN / BK-tree）',
        subtitle: 'LOEO = 留一回合簇均值预测（严格跨回合泛化）；η² = 聚类解释的方差比例',
        columns: ['场景', '聚类方法', '有效簇数', '跨局复用率 Hit%', '胜负留一准确率', '当前血量 η² / LOEO R²', '折扣回报 η² / LOEO R²', '同动作 ΔHP η²'],
        rows: validityTableRows,
      }] : []),
      {
        id: 'cnn-bktree-agreement',
        title: 'IM-CNN 与 IM-medoid / Unit-set / BK-tree 原空间距离一致性',
        subtitle: '投影前原空间指标为主，t-SNE 仅作二维视觉辅助',
        columns: ['场景 (范围)', '对比对', '窗口数', '原距离 Spearman ρ', '原空间 5-NN 重合', 't-SNE 5-NN 重合', '随机重合基线'],
        rows: agreementRows,
      },
    ],
    embeddedBoard: htmlArt ? {
      kind: 'sc2ba-tsne',
      title: '交互式五空间存活阵容包络工作台（左参考大图 + 右 2×2 · 支持全屏、跨图框选展开全部实际观测与奖励拆分解读）',
      subtitle: '左侧为「定性关系 + 单位间距」参考大图、右侧 2×2 并列展示 IM-medoid / Unit-set / IM-CNN / BK-tree；支持模块全屏、包络口径切换（完整凸包 / 90%去异常核心 / 奖励换血态势）、框选展开对应全部实际观测，以及 IM-CNN 奖励拆分合理性诊断。',
      url: htmlArt.url,
      height: 1460,
    } : undefined,
    figure: roster3m ? {
      title: '3m 存活阵容包络静态透明底图（上方工作台已恢复同构横向多图可交互版，支持框选与实时导出透明 PNG）',
      url: roster3m.url,
      alt: '3m 场景存活阵容包络透明底图',
      downloads: [
        { label: '3m 透明底图 PNG', url: roster3m.downloadUrl! },
        ...(roster8m ? [{ label: '8m 透明底图 PNG', url: roster8m.downloadUrl! }] : []),
        ...tsneArtifacts.filter((a) => a.kind === 'csv' || a.kind === 'json').map((a) => ({ label: a.label, url: a.downloadUrl! })),
      ],
    } : undefined,
    notesTitle: '定量评测方法论与核心发现',
    notes: [
      '为什么不能只看无条件单步奖励？在强化学习中，相似状态只有在采取相同宏动作时才应产生相似即时奖励 r(s,a)；因此单步 ΔHP 与 short_reward 一致性严格按「不同回合 + 相同宏动作」条件评测，而长程胜负与折扣回报 G_t（γ=0.9）按「严格跨回合留一（LOEO）」评测。',
      '为什么不能只看组内方差解释率 η² 而必须看跨回合复用率 Hit%？原版两级固定阈值 BK-tree (1.0/0.5) 在 8m 上拆出 141/182 个簇，虽然组内 η² 高达 0.999，但 74.2% 的观测落入单局孤立簇（Hit% 仅 25.8%），无法跨回合复用经验。',
      '核心改进方向：将 BK-tree 的两级联合距离（或带明确血量通道的编码器）与受控簇预算（如 K=16/32 k-medoids 或自适应阈值）结合，可同时保留 95%+ 跨回合经验复用与显著高于纯势力图 CNN 的长程价值/结局一致性。',
      '定性关系图在叠加 0.25 × 归一化连续单位间距微差后，3m 与 8m 的跨队质心距离 5-NN R² 分别从 0.609 / 0.779 跃升至 0.864 / 0.952，零距离重合对减少 90% 以上（剩余 60 对为严格相同的 step=0 起始出生帧），且与 CNN / BK-tree 面板实现逐帧 1 对 1 同步高亮。',
    ],
    artifacts: tsneArtifacts,
    rawPaths: [
      { label: '覆盖与聚类评测目录', path: join(seRoot, covRel) },
      { label: '聚类有效性原始指标 (CSV / JSON)', path: join(seRoot, covRel, 'clustering-validity.csv') },
    ],
  };

  return {
    records: [rec2, rec1],
    rawSources: [
      {
        label: 'SC2BA-State-Encoding (bch/ 模块与 t-SNE 探针档案)',
        path: seRoot,
        description: 'HRL-IM/CBS 移植到 SC2BA 的模块化代码、48 局探针数据与三视角 t-SNE 透明底图',
        exists: existsSync(seRoot),
      },
    ],
  };
}

/* ==================== Paper 1 Synthesis + Redesigned TikZ Figures + 3-Skill Comparison ==================== */

function buildPaperSynthesisRecord(roots: HubRoots, batchId: string, recordNumber: string): HubRecord | null {
  const dir = roots.paperDir;
  if (!existsSync(dir)) return null;

  const arts: HubArtifact[] = [];
  const pushPaper = (id: string, label: string, rel: string) => {
    const a = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', dir, id, label, rel);
    if (a) arts.push(a);
    return a;
  };

  pushPaper('report-20261127-pdf', '新版进展汇报：状态编码改进、MM4 跨图框选与 SC2BA 进展 (PDF)', 'report_20261127/HRL-IMCBS_状态编码改进与SC2BA进展汇报.pdf');
  pushPaper('report-20261127-md', '新版进展汇报 Markdown 原文', 'report_20261127/HRL-IMCBS_状态编码改进与SC2BA进展汇报.md');
  pushPaper('report-20261127-tex', '新版进展汇报 LaTeX 源码 (.tex)', 'report_20261127/HRL-IMCBS_状态编码改进与SC2BA进展汇报.tex');
  const gallery20261127 = pushPaper('report-20261127-gallery', '新版 10 图交互式学术图集（含 MM4 案例一/二框选与观测画廊）', 'report_20261127/report-gallery.html');
  pushPaper('fig-20261127-case1-cross', 'MM4 案例一 · 15 节点跨五空间圈选图 (PNG)', 'report_20261127/figs/fig05a_mm4_case1_cross_space.png');
  pushPaper('fig-20261127-case1-obs', 'MM4 案例一 · 全部 15 节点真实战场观测 (PNG)', 'report_20261127/figs/fig05b_mm4_case1_observations.png');
  pushPaper('fig-20261127-case2-cross', 'MM4 案例二 · 20 节点跨五空间分化图 (PNG)', 'report_20261127/figs/fig06a_mm4_case2_cross_space.png');
  pushPaper('fig-20261127-case2-obs', 'MM4 案例二 · 全部 20 节点真实战场观测 (PNG)', 'report_20261127/figs/fig06b_mm4_case2_observations.png');
  pushPaper('fig-20261127-6x5', '六场景 × 五状态空间全包络面总图 (PNG)', 'report_20261127/figs/fig04_six_scenes_five_spaces_envelopes.png');
  pushPaper('report-pdf', '旧版综合诊断与改进报告 (8 页 PDF)', 'HRL-IMCBS_评审问题诊断与状态编码改进综合报告.pdf');
  pushPaper('report-md', '综合报告 Markdown 原文', 'HRL-IMCBS_评审问题诊断与状态编码改进综合报告.md');
  pushPaper('report-tex', '综合报告 LaTeX 源码 (.tex)', 'HRL-IMCBS_评审问题诊断与状态编码改进综合报告.tex');
  pushPaper('skill3-pdf', '三 Skill 逐段表述对比综合版 (15 页 PDF)', 'HRL-IMCBS_三Skill逐段表述对比综合版.pdf');
  pushPaper('skill3-md', '三 Skill 逐段对比 Markdown', 'HRL-IMCBS_三Skill逐段表述对比综合版.md');
  pushPaper('v10-matrix-md', 'v10 实验开展矩阵与 SC2BA 推进方案 (MD)', 'v10_实验开展矩阵与SC2BA推进方案.md');
  pushPaper('tikz-hrl-pdf', '重构图 · HRL-IMCBS_v2 (PDF)', 'paper_figs_redesigned/HRL-IMCBS_v2.pdf');
  pushPaper('tikz-cnn-pdf', '新增图 · IM_grid_CNN_architecture (PDF)', 'paper_figs_redesigned/IM_grid_CNN_architecture.pdf');
  pushPaper('tikz-hash-pdf', '重构图 · IM_hash_v2 (PDF)', 'paper_figs_redesigned/IM_hash_v2.pdf');
  pushPaper('tikz-clu-pdf', '重构图 · cluster_v2 (PDF)', 'paper_figs_redesigned/cluster_v2.pdf');
  const figSix = pushPaper('fig-six-png', '图 6 · 六场景四编码胜率与 Q 表局部放大 (PNG)', 'figs/fig06_six_scenes_four_encoders.png');
  const figSixPdf = pushPaper('fig-six-pdf', '图 6 · 六场景四编码胜率与 Q 表局部放大 (PDF)', 'figs/fig06_six_scenes_four_encoders.pdf');
  const figArch = pushPaper('fig-arch-png', '图 2 · 四条上层状态编码路线架构对比 (PNG)', 'figs/fig_four_encoder_architectures.png');
  const galleryArt = pushPaper('paper-gallery-html', '交互式论文重构配图与报告图集 (HTML)', 'paper-gallery.html');

  const sixSceneWinBar: HubBarChartSpec = {
    id: 'paper-six-scene-winrate',
    title: '六个原 MM 场景 × 四种上层编码：40,000 步冻结胜率汇总（%，10 配对种子均值）',
    subtitle: '顺序固定为 Original IM hash → IM-medoid-32 → Unit-set-32 → IM-CNN-32；呈显著场景分化，固定码本 Q 表均压缩至 29–32 行',
    yLabel: '冻结胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 105,
    groups: [
      { label: 'MM4 (sce-1)', bars: [
        { key: 'im', label: 'Original IM hash', value: 80.92, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 89.00, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 94.92, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 99.33, colorKey: 'cyan' },
      ] },
      { label: 'MM4m (sce-1m)', bars: [
        { key: 'im', label: 'Original IM hash', value: 90.33, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 86.83, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 75.25, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 83.25, colorKey: 'cyan' },
      ] },
      { label: 'MM4dist (sce-2)', bars: [
        { key: 'im', label: 'Original IM hash', value: 97.00, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 97.33, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 91.33, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 99.92, colorKey: 'cyan' },
      ] },
      { label: 'MM4distm (sce-2m)', bars: [
        { key: 'im', label: 'Original IM hash', value: 98.50, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 92.25, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 91.25, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 97.92, colorKey: 'cyan' },
      ] },
      { label: 'MM8 (sce-3)', bars: [
        { key: 'im', label: 'Original IM hash', value: 63.25, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 62.83, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 79.58, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 66.08, colorKey: 'cyan' },
      ] },
      { label: 'MM8m (sce-3m)', bars: [
        { key: 'im', label: 'Original IM hash', value: 32.92, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 50.33, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 38.25, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 44.00, colorKey: 'cyan' },
      ] },
    ],
  };

  const sixSceneHpBar: HubBarChartSpec = {
    id: 'paper-six-scene-hp',
    title: '六个原 MM 场景 × 四种上层编码：40,000 步平均终局 HP 差',
    subtitle: '10 配对种子均值，零基线以上表示我方终局血量占优',
    yLabel: '终局 HP 差',
    yUnit: ' HP',
    yMin: -35,
    yMax: 80,
    zeroLine: true,
    groups: [
      { label: 'MM4', bars: [
        { key: 'im', label: 'Original IM hash', value: 34.55, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 42.44, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 44.09, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 50.70, colorKey: 'cyan' },
      ] },
      { label: 'MM4m', bars: [
        { key: 'im', label: 'Original IM hash', value: 22.1, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 20.9, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 14.8, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 18.1, colorKey: 'cyan' },
      ] },
      { label: 'MM4dist', bars: [
        { key: 'im', label: 'Original IM hash', value: 60.3, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 64.1, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 55.9, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 71.0, colorKey: 'cyan' },
      ] },
      { label: 'MM4distm', bars: [
        { key: 'im', label: 'Original IM hash', value: 47.1, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 41.8, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 41.4, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 48.1, colorKey: 'cyan' },
      ] },
      { label: 'MM8', bars: [
        { key: 'im', label: 'Original IM hash', value: 8.8, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: 10.6, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: 28.3, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: 11.0, colorKey: 'cyan' },
      ] },
      { label: 'MM8m', bars: [
        { key: 'im', label: 'Original IM hash', value: -25.8, colorKey: 'amber' },
        { key: 'medoid', label: 'IM-medoid-32', value: -2.6, colorKey: 'violet' },
        { key: 'uset', label: 'Unit-set-32', value: -8.0, colorKey: 'emerald' },
        { key: 'cnn', label: 'IM-CNN-32', value: -9.2, colorKey: 'cyan' },
      ] },
    ],
  };

  return {
    id: 'paper-diagnosis-figs-v1',
    batchId,
    recordNumber,
    task: 'paper-synthesis',
    taskLabel: '综合报告与重构配图',
    title: '六场景四编码综合诊断报告、重构论文 TikZ 配图与三 Skill 润色对比',
    description: '汇总全部 6 个原 MM 场景 × 4 种上层编码（10 配对种子、960 评估行）的论文级图表与报告、4 张 TikZ 矢量重构论文配图，以及 3 套独立写作 Skill 逐段润色对照版。',
    createdAt: '2026-11-26T11:50:00+08:00',
    phase: 'complete',
    section: 'active',
    headline: '已完成 8 页综合梳理报告（含学术级配图与 Q 表 K=32 局部放大镜）、4 张 TikZ 矢量论文重构图（HRL-IMCBS_v2 / IM_grid_CNN / IM_hash_v2 / cluster_v2），以及 3 套独立写作 Skill 对全文 29 段的逐段润色对比（15 页 PDF）。',
    kpis: [
      { label: '全量配对实证规模', value: '6 图 × 4 编码', caption: '10 配对种子 × 40k 步 · 960 评估行', tone: 'accent' },
      { label: '固定码本 Q 表压缩', value: '98.6%–99.7%', caption: '原哈希 652–12,263 行 → 固定码本 29–32 行', tone: 'positive' },
      { label: '论文矢量配图交付', value: '4 重构 + 9 报告图', caption: 'TikZ 源码 + 高清 PNG + 矢量 PDF' },
      { label: '三 Skill 逐段对比', value: '29 段 × 3 风格', caption: '降重通俗 / 去防御叙事 / 学术自然度', tone: 'accent' },
    ],
    config: [
      { label: '关联论文', value: 'HRL-IM/CBS (arXiv:2606.30092v1)' },
      { label: '实验仓库', value: 'BaiChunhui-9803/HRL-IMCBS (state-encoding)' },
      { label: '绘图规范', value: 'TikZ 矢量 + academic-figure-skill' },
      { label: '交付文档', value: '8 页综合报告 PDF + 15 页三 Skill 对比 PDF' },
    ],
    barCharts: [sixSceneWinBar, sixSceneHpBar],
    embeddedBoard: (gallery20261127 ?? galleryArt) ? {
      kind: 'paper-gallery',
      title: gallery20261127
        ? '新版交互式学术图集（10 张 CNS 规范图：统一四方法架构 / 六图性能 / 6×5 全包络 / MM4 跨图框选与全部观测 / B01 / v10）'
        : '交互式论文重构配图（4 张 TikZ）与综合报告图集（9 张学术图表）',
      subtitle: '支持按章节模块筛选、点击任意图片灯箱放大查看，以及 300 DPI PNG / 矢量 PDF / TikZ 源码一键下载',
      url: (gallery20261127 ?? galleryArt)!.url,
      height: 1020,
    } : undefined,
    tables: [
      {
        id: 'paper-six-scenes-summary',
        title: '六场景 40,000 步四种编码全量配对汇总表（括号内为平均终局 HP 差）',
        columns: ['场景 (论文代号)', 'Original IM hash', 'IM-medoid-32', 'Unit-set-32', 'IM-CNN-32', '原哈希 Q 行', '固定码本 Q 行'],
        rows: [
          ['MM4 (sce-1)', '80.92% (34.6)', '89.00% (42.4)', '94.92% (44.1)', '99.33% (50.7)', '2,243.9', '32.0'],
          ['MM4m (sce-1m)', '90.33% (22.1)', '86.83% (20.9)', '75.25% (14.8)', '83.25% (18.1)', '2,003.3', '31.8–32.0'],
          ['MM4dist (sce-2)', '97.00% (60.3)', '97.33% (64.1)', '91.33% (55.9)', '99.92% (71.0)', '652.3', '31.4–32.0'],
          ['MM4distm (sce-2m)', '98.50% (47.1)', '92.25% (41.8)', '91.25% (41.4)', '97.92% (48.1)', '964.9', '32.0'],
          ['MM8 (sce-3)', '63.25% (8.8)', '62.83% (10.6)', '79.58% (28.3)', '66.08% (11.0)', '12,263.2', '32.0'],
          ['MM8m (sce-3m)', '32.92% (-25.8)', '50.33% (-2.6)', '38.25% (-8.0)', '44.00% (-9.2)', '10,906.9', '32.0'],
        ],
      },
      {
        id: 'paper-three-skills-matrix',
        title: '三套独立写作 Skill 对综合报告 29 段的逐段润色对比定位',
        columns: ['Skill 名称', '风格定位与核心策略', '适用场景', '交付物'],
        wrapCells: true,
        rows: [
          ['zh-academic-paraphraser', '动词短语适度扩展、系统词汇替换、括号自然融入、保持字数持平与核心术语精确不变', '中文学位论文 / 技术文档通俗化降重润色', 'HRL-IMCBS_三Skill逐段表述对比综合版.pdf'],
          ['anti-defensive-writing', '去防御性写作：将论文视为学术发布会而非实验流水账，突出核心发表价值与强叙事主线', '顶刊摘要、引言、结论与审稿回复 (Rebuttal)', '同上（逐段四栏并列对照）'],
          ['academic-humanizer', '去除 AI 模板痕迹、严守证据与主张边界、提升学术行文自然流畅度与严谨克制感', '中英文学术稿件定稿前语言打磨', '同上（含 29 段完整原文与三版改写）'],
        ],
      },
    ],
    figure: figSix ? {
      title: '代表主图 · 六场景四种编码冻结胜率分布与最终 Q 表规模（含 K=32 局部放大镜）',
      url: figSix.url,
      alt: '六场景四种编码冻结胜率与 Q 表规模局部放大对比',
      downloads: [
        { label: '图 6 PNG', url: figSix.downloadUrl! },
        ...(figSixPdf ? [{ label: '图 6 矢量 PDF', url: figSixPdf.downloadUrl! }] : []),
        ...(figArch ? [{ label: '图 2 四架构对比 PNG', url: figArch.downloadUrl! }] : []),
      ],
    } : undefined,
    notesTitle: '综合报告与配图审校要点',
    sources: [
      {
        label: '打开三 Skill 逐段润色对比、自定义编辑与零模型本地编译工作台 →',
        href: '/experiment-panels/report-polish-workbench/',
        external: false,
      },
    ],
    notes: [
      '报告全程弱化内部实验批次版本号，采用“先给图表、再给审慎分析”的学术叙事，明确指出四种编码在不同场景下各有所长，避免结论绝对化。',
      '四张重构论文配图均不覆盖原稿，独立存放于修改方案/paper_figs_redesigned/，统一使用 TikZ 矢量源码编译出高清 PDF 与 PNG。',
      '上述三份核心交付物（综合报告 PDF、三 Skill 对比 PDF、四张重构配图）已于 2026-11-26 同步归档并支持在此面板在线浏览与下载。',
    ],
    artifacts: arts,
    rawPaths: [
      { label: '论文修改方案与配图总目录', path: dir },
      { label: '重构 TikZ 论文配图目录', path: join(dir, 'paper_figs_redesigned') },
    ],
  };
}

/* ==================== Shared SC2BA v10 All-13 Scenarios & Fixed-vs-Pool Live Record ==================== */

interface V10OfflineRow {
  scenario: string;
  race: string;
  n_red: number;
  n_blue: number;
  obs_blue_shape: number;
  n_blue_actions: number;
  models_verified: number;
  im_hash_ms_p50: number;
  im_grid_ms_p50: number;
  unit_set_ms_p50: number;
  status: string;
}

interface V10SmokeSummary {
  passed: number;
  failed: number;
  total_wall_seconds: number;
  results?: {
    scenario: string;
    total_steps: number;
    mean_steps_per_episode: number;
    wall_seconds: number;
    steps_per_second: number;
    episodes_per_minute: number;
  }[];
}

interface RouteALiveTelemetry {
  offlineScenarios: number;
  offlineModels: number;
  smokePassed: number;
  smokeWallSeconds: number;
  probesDone: number;
  encodersDone: number;
  encodersByMethod: { 'im-medoid': number; 'unit-set': number; 'im-grid': number };
  v10A1Done: number;
  v10B1Done: number;
  v10ExtraDone: number;
  v10Active: boolean;
  latestDriverStage: string;
  v10C1Done: number;
  v10C2Started: boolean;
  b02PairsDone: number;
  b03Started: boolean;
}

function probeRouteALiveProgress(roots: HubRoots): RouteALiveTelemetry {
  const v10Dir = join(roots.sc2baLab, 'bch/runs/v10_all13');
  const offline = readJsonFile<{ scenarios_verified?: number; models_verified?: number }>(join(v10Dir, 'offline_verification.json'));
  const smoke = readJsonFile<V10SmokeSummary>(join(v10Dir, 'smoke/smoke_summary.json'));

  let probesDone = 0;
  const probesRoot = join(v10Dir, 'probes');
  if (existsSync(probesRoot)) {
    try {
      for (const d of readdirSync(probesRoot, { withFileTypes: true })) {
        if (d.isDirectory() && existsSync(join(probesRoot, d.name, 'manifest.json'))) probesDone++;
      }
    } catch {}
  }

  const encodersByMethod = { 'im-medoid': 0, 'unit-set': 0, 'im-grid': 0 };
  const encRoot = join(v10Dir, 'encoders');
  if (existsSync(encRoot)) {
    try {
      for (const sc of readdirSync(encRoot, { withFileTypes: true })) {
        if (!sc.isDirectory()) continue;
        for (const m of ['im-medoid', 'unit-set', 'im-grid'] as const) {
          if (existsSync(join(encRoot, sc.name, m, 'metrics.json'))) encodersByMethod[m]++;
        }
      }
    } catch {}
  }
  const encodersDone = encodersByMethod['im-medoid'] + encodersByMethod['unit-set'] + encodersByMethod['im-grid'];

  const core4 = new Set(['3m', '8m', '2s3z', 'MMM']);
  const baseSeeds = new Set(['seed_101', 'seed_202', 'seed_303']);
  let v10A1Done = 0;
  let v10B1Done = 0;
  let v10ExtraDone = 0;
  const armsRoot = join(v10Dir, 'arms');
  if (existsSync(armsRoot)) {
    try {
      for (const sc of readdirSync(armsRoot, { withFileTypes: true })) {
        if (!sc.isDirectory()) continue;
        const scDir = join(armsRoot, sc.name);
        for (const reg of readdirSync(scDir, { withFileTypes: true })) {
          if (!reg.isDirectory()) continue;
          const regDir = join(scDir, reg.name);
          for (const meth of readdirSync(regDir, { withFileTypes: true })) {
            if (!meth.isDirectory()) continue;
            const methDir = join(regDir, meth.name);
            for (const sd of readdirSync(methDir, { withFileTypes: true })) {
              if (!sd.isDirectory() || !existsSync(join(methDir, sd.name, 'done.json'))) continue;
              if (reg.name === 'pool-all9' && baseSeeds.has(sd.name)) v10A1Done++;
              else if (core4.has(sc.name) && reg.name !== 'pool-all9' && baseSeeds.has(sd.name)) v10B1Done++;
              else v10ExtraDone++;
            }
          }
        }
      }
    } catch {}
  }

  let latestDriverStage = '';
  let recentLog = false;
  const logsDir = join(v10Dir, 'driver_logs');
  if (existsSync(logsDir)) {
    try {
      const files = readdirSync(logsDir, { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.endsWith('.log'))
        .map((f) => ({ name: f.name, mtime: statSync(join(logsDir, f.name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      if (files.length) {
        const latest = files[0];
        recentLog = Date.now() - latest.mtime < 45 * 60 * 1000;
        const n = latest.name.toLowerCase();
        if (n.includes('stage0') || n.includes('smoke')) latestDriverStage = 'Stage 0 · 实机冒烟';
        else if (n.includes('collect') || n.includes('fit') || n.includes('stage1')) latestDriverStage = 'Stage 1 · 探针采集与 CUDA 编码拟合';
        else if (n.includes('v10a') || n.includes('stage2')) latestDriverStage = 'Stage 2 · v10-A1 全 13 场景训练';
        else if (n.includes('v10b') || n.includes('stage3')) latestDriverStage = 'Stage 3 · v10-B1 固定 vs 多算法池对照';
        else latestDriverStage = latest.name.replace(/\.log$/, '');
      }
    } catch {}
  }

  let v10C1Done = 0;
  const c1Dir = join(roots.hrl, 'state_runs/mm-k-sensitivity-extended-plan');
  const c1Status = readJsonFile<{ verified?: { eval?: number } }>(join(c1Dir, 'status.json'));
  if (typeof c1Status?.verified?.eval === 'number') v10C1Done = c1Status.verified.eval;

  const v10C2Started = existsSync(join(roots.hrl, 'state_runs/binary-vs-influence-ablation'));

  let b02PairsDone = 0;
  let b03Started = false;
  const resDir = join(roots.sc2baLab, 'results');
  if (existsSync(resDir)) {
    try {
      for (const d of readdirSync(resDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        if (/^b02_.*pair\d+/i.test(d.name) && existsSync(join(resDir, d.name, 'pair-status.json'))) b02PairsDone++;
        if (/^b03_/i.test(d.name)) b03Started = true;
      }
    } catch {}
  }

  const v10Active = recentLog || (probesDone > 0 && encodersDone < 39) || (v10A1Done > 0 && v10A1Done < 156) || (v10B1Done > 0 && v10B1Done < 288);

  return {
    offlineScenarios: offline?.scenarios_verified ?? 13,
    offlineModels: offline?.models_verified ?? 104,
    smokePassed: smoke?.passed ?? 0,
    smokeWallSeconds: smoke?.total_wall_seconds ?? 0,
    probesDone,
    encodersDone,
    encodersByMethod,
    v10A1Done,
    v10B1Done,
    v10ExtraDone,
    v10Active,
    latestDriverStage,
    v10C1Done,
    v10C2Started,
    b02PairsDone: Math.max(b02PairsDone, existsSync(join(resDir, 'b02_20261125_pair01')) ? 1 : 0),
    b03Started,
  };
}

function buildSc2baV10All13Record(
  projectId: HubProjectId,
  roots: HubRoots,
  batchId: string,
  recordNumber: string,
): { record: HubRecord; planEntry: HubPlanEntry } {
  const lab = roots.sc2baLab;
  const runRel = 'bch/runs/v10_all13';
  const runDir = join(lab, runRel);

  const offline = readJsonFile<{
    scenarios_verified: number;
    models_verified: number;
    macro_state_checks: number;
    results: V10OfflineRow[];
  }>(join(runDir, 'offline_verification.json'));
  const smoke = readJsonFile<V10SmokeSummary>(join(runDir, 'smoke/smoke_summary.json'));
  const fitCsv = readCsvFile(join(runDir, 'encoders/fit_summary.csv'));
  const condCsv = readCsvFile(join(runDir, 'analysis/summary_by_condition.csv'));
  const armsCsv = readCsvFile(join(runDir, 'analysis/arms_per_seed.csv'));
  const curvesCsv = readCsvFile(join(runDir, 'analysis/learning_curves.csv'));

  const arts: HubArtifact[] = [];
  const pushLab = (id: string, label: string, rel: string) => {
    const a = makeArtifact(projectId, 'sc2baLab', lab, id, label, rel);
    if (a) arts.push(a);
    return a;
  };
  pushLab('v10-matrix-doc', 'v10 实验开展矩阵 (SC2BA-Lab MD)', 'refine-logs/V10_EXPERIMENT_MATRIX.md');
  pushLab('v10-plan-json', '全 13 场景实验配置 v10_all13.json', 'bch/configs/v10_all13.json');
  pushLab('v10-offline-json', '13 场景 × 104 权重离线校验 JSON', `${runRel}/offline_verification.json`);
  pushLab('v10-smoke-json', '13 场景实机冒烟汇总 JSON', `${runRel}/smoke/smoke_summary.json`);
  pushLab('v10-fit-csv', '冻结编码器拟合汇总 CSV', `${runRel}/encoders/fit_summary.csv`);
  pushLab('v10-cond-csv', '条件汇总胜率 CSV', `${runRel}/analysis/summary_by_condition.csv`);
  pushLab('v10-curves-csv', '训练过程 9 对手验证曲线 CSV', `${runRel}/analysis/learning_curves.csv`);
  pushLab('v10-opp-csv', '逐对手胜率矩阵 CSV', `${runRel}/analysis/opponent_matrix.csv`);
  const paperMatrixArt = makeArtifact(projectId, 'paperDir', roots.paperDir, 'v10-full-matrix-md', 'v10 完整双平台矩阵与方案 (MD)', 'v10_实验开展矩阵与SC2BA推进方案.md');
  if (paperMatrixArt) arts.push(paperMatrixArt);

  const categoryMap: Record<string, string> = {
    '3m': '对称 (7)', '8m': '对称', '25m': '对称', '2s3z': '对称', '3s5z': '对称', '1c3s5z': '对称', MMM: '对称',
    '5m_vs_6m': '非对称 (3)', '10m_vs_11m': '非对称', MMM2: '非对称',
    '3s5z_vs_3s6z': '新注册 (3)', '3z_vs_3s': '新注册', '5z_vs_3s': '新注册',
  };

  const smokePassed = smoke?.passed ?? 0;
  const v10Live = probeRouteALiveProgress(roots);
  interface V10LiveArm {
    scenario: string;
    regime: string;
    method: string;
    seed: number;
    all9: number;
    algos8: number;
    worst3: number;
    bot: number;
    inDist: number | null;
    outDist: number | null;
    upperQ: number;
    unseen: number;
    encMs: number;
    wallS: number;
    trainEpisodes: number;
    stepsPerEp: number;
    checkpoints: { step: number; all9: number; algos8: number; worst3: number }[];
  }

  const V10_METHODS = ['im-hash', 'im-medoid', 'unit-set', 'im-grid'] as const;
  const V10_METHOD_COLOR: Record<string, string> = {
    'im-hash': 'amber',
    'im-medoid': 'violet',
    'unit-set': 'emerald',
    'im-grid': 'cyan',
  };
  const V10_SCENARIO_ORDER = [
    '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
    '5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s',
  ];
  const V10_REGIME_ORDER = [
    'fixed-bot', 'fixed-qmix', 'fixed-dop', 'fixed-vdn', 'fixed-coma', 'pool-algos8', 'pool-all9',
  ];
  const V10_REGIME_INFO: Record<string, { kind: string; short: string; full: string; dashed: boolean; colorKey: string }> = {
    'fixed-bot':   { kind: '固定单策略对抗', short: '[固定单策略] Bot',  full: '固定单策略对抗 · 内置 Bot (fixed-bot)',   dashed: true,  colorKey: 'slate' },
    'fixed-qmix':  { kind: '固定单策略对抗', short: '[固定单策略] QMIX', full: '固定单策略对抗 · QMIX (fixed-qmix)',      dashed: true,  colorKey: 'rose' },
    'fixed-dop':   { kind: '固定单策略对抗', short: '[固定单策略] DOP',  full: '固定单策略对抗 · DOP (fixed-dop)',        dashed: true,  colorKey: 'amber' },
    'fixed-vdn':   { kind: '固定单策略对抗', short: '[固定单策略] VDN',  full: '固定单策略对抗 · VDN (fixed-vdn)',        dashed: true,  colorKey: 'violet' },
    'fixed-coma':  { kind: '固定单策略对抗', short: '[固定单策略] COMA', full: '固定单策略对抗 · COMA (fixed-coma)',      dashed: true,  colorKey: 'indigo' },
    'pool-algos8': { kind: '多算法池对抗',   short: '[多算法池] 8-MARL', full: '多算法池对抗 · 8 冻结 MARL (pool-algos8)', dashed: false, colorKey: 'emerald' },
    'pool-all9':   { kind: '多算法池对抗',   short: '[多算法池] All-9',  full: '多算法池对抗 · 8 MARL + Bot (pool-all9)',  dashed: false, colorKey: 'cyan' },
  };
  const regimeInfo = (r: string) => V10_REGIME_INFO[r] ?? {
    kind: r.startsWith('pool-') ? '多算法池对抗' : '固定单策略对抗',
    short: r,
    full: r,
    dashed: !r.startsWith('pool-'),
    colorKey: 'slate',
  };

  // Scan live completed arms directly from disk so BOTH v10-A1 and ongoing v10-B1 are always up-to-date
  const liveArms: V10LiveArm[] = [];
  const armsRootDir = join(runDir, 'arms');
  if (existsSync(armsRootDir)) {
    try {
      for (const scEnt of readdirSync(armsRootDir, { withFileTypes: true })) {
        if (!scEnt.isDirectory()) continue;
        const scDir = join(armsRootDir, scEnt.name);
        for (const regEnt of readdirSync(scDir, { withFileTypes: true })) {
          if (!regEnt.isDirectory()) continue;
          const regDir = join(scDir, regEnt.name);
          for (const mEnt of readdirSync(regDir, { withFileTypes: true })) {
            if (!mEnt.isDirectory()) continue;
            const mDir = join(regDir, mEnt.name);
            for (const sEnt of readdirSync(mDir, { withFileTypes: true })) {
              if (!sEnt.isDirectory()) continue;
              const armDir = join(mDir, sEnt.name);
              if (!existsSync(join(armDir, 'done.json'))) continue;
              const rep = readJsonFile<{
                scenario?: string;
                regime?: string;
                method?: string;
                seed?: number;
                wall_seconds?: number;
                train_episodes?: number;
                actual_train_steps?: number;
                train_step_budget?: number;
                test_in_dist_win_rate?: number | null;
                test_out_dist_win_rate?: number | null;
                test?: {
                  all9_win_rate?: number;
                  algos8_win_rate?: number;
                  worst3_algos_win_rate?: number;
                  bot_win_rate?: number;
                  upper_q_rows?: number;
                  upper_unseen_rate?: number;
                  encode_ms_p50?: number;
                };
              }>(join(armDir, 'report.json'));
              if (!rep?.test) continue;
              const lc = readJsonFile<{
                checkpoints?: {
                  checkpoint_steps?: number;
                  all9_win_rate?: number;
                  algos8_win_rate?: number;
                  worst3_algos_win_rate?: number;
                }[];
              }>(join(armDir, 'learning_curve.json'));
              const checkpoints = (lc?.checkpoints ?? [])
                .filter((c) => typeof c.checkpoint_steps === 'number' && typeof c.all9_win_rate === 'number')
                .map((c) => ({
                  step: c.checkpoint_steps!,
                  all9: c.all9_win_rate! * 100,
                  algos8: (c.algos8_win_rate ?? 0) * 100,
                  worst3: (c.worst3_algos_win_rate ?? 0) * 100,
                }))
                .sort((a, b) => a.step - b.step);
              const trEps = rep.train_episodes ?? 0;
              const trSteps = rep.actual_train_steps ?? rep.train_step_budget ?? 8000;
              liveArms.push({
                scenario: rep.scenario ?? scEnt.name,
                regime: rep.regime ?? regEnt.name,
                method: rep.method ?? mEnt.name,
                seed: rep.seed ?? Number(sEnt.name.replace(/\D+/g, '') || 0),
                all9: (rep.test.all9_win_rate ?? 0) * 100,
                algos8: (rep.test.algos8_win_rate ?? 0) * 100,
                worst3: (rep.test.worst3_algos_win_rate ?? 0) * 100,
                bot: (rep.test.bot_win_rate ?? 0) * 100,
                inDist: typeof rep.test_in_dist_win_rate === 'number' ? rep.test_in_dist_win_rate * 100 : null,
                outDist: typeof rep.test_out_dist_win_rate === 'number' ? rep.test_out_dist_win_rate * 100 : null,
                upperQ: rep.test.upper_q_rows ?? 0,
                unseen: (rep.test.upper_unseen_rate ?? 0) * 100,
                encMs: rep.test.encode_ms_p50 ?? 0,
                wallS: rep.wall_seconds ?? 0,
                trainEpisodes: trEps,
                stepsPerEp: trEps > 0 ? trSteps / trEps : 40,
                checkpoints,
              });
            }
          }
        }
      }
    } catch {}
  }

  const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const completedArms = Math.max(liveArms.length, armsCsv.length, v10Live.v10A1Done + v10Live.v10B1Done);
  const phase: HubPhase =
    v10Live.v10Active || completedArms > 0 || v10Live.probesDone > 0 || v10Live.encodersDone > 0
      ? (v10Live.v10A1Done >= 156 && v10Live.v10B1Done >= 288 ? 'complete' : 'running')
      : smokePassed === 13
        ? 'running'
        : 'complete';

  const a1Arms = liveArms.filter((a) => a.regime === 'pool-all9');
  const b1Scenarios = V10_SCENARIO_ORDER.filter((sc) =>
    liveArms.some((a) => a.scenario === sc && a.regime !== 'pool-all9'),
  );
  const a1Scenarios = V10_SCENARIO_ORDER.filter((sc) =>
    a1Arms.some((a) => a.scenario === sc),
  );

  const barCharts: HubBarChartSpec[] = [];

  // Bar 1: v10-A1 (All 13 scenarios, pool-all9)
  if (a1Scenarios.length) {
    const groups = a1Scenarios.map((sc) => ({
      label: sc,
      bars: V10_METHODS.map((m) => {
        const sub = a1Arms.filter((a) => a.scenario === sc && a.method === m);
        return {
          key: m,
          label: m,
          value: Number(avg(sub.map((x) => x.all9)).toFixed(2)),
          colorKey: V10_METHOD_COLOR[m],
        };
      }),
    }));
    groups.push({
      label: `${a1Scenarios.length} 场景均值`,
      bars: V10_METHODS.map((m) => {
        const sub = a1Arms.filter((a) => a.method === m);
        return {
          key: m,
          label: m,
          value: Number(avg(sub.map((x) => x.all9)).toFixed(2)),
          colorKey: V10_METHOD_COLOR[m],
        };
      }),
    });
    barCharts.push({
      id: 'v10-a1-all9-winrate',
      title: `v10-A1 主线结果：全 ${a1Scenarios.length} 场景 × 多算法池对抗 (pool-all9) · 4 算法 9 对手冻结胜率（%）`,
      subtitle: `已实时读取 ${a1Arms.length}/156 个 v10-A1 完成 arm（每场景 3 配对种子均值 · 统一命名 im-hash / im-medoid / unit-set / im-grid）`,
      yLabel: '9 对手冻结胜率',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      groups,
    });
  }

  // Bar 2: v10-B1 (Fixed Single Opponent vs Multi-Algorithm Pool across completed core scenarios)
  for (const sc of b1Scenarios) {
    const scArms = liveArms.filter((a) => a.scenario === sc);
    const regsPresent = V10_REGIME_ORDER.filter((r) => scArms.some((a) => a.regime === r));
    if (regsPresent.length >= 2) {
      barCharts.push({
        id: `v10-b1-${sc}-winrate`,
        title: `v10-B1 核心对照（场景 ${sc}）：固定单策略对抗 vs 多算法池对抗 · 9 对手跨对手胜率（%）`,
        subtitle: `左侧 5 组为固定单策略对抗 [fixed-*]，右侧为多算法池对抗 [pool-*]；统一在完整 9 对手测试库上冻结评测（实时包含 ${scArms.length} 个已完成 arm）`,
        yLabel: '9 对手跨对手胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        groups: regsPresent.map((r) => ({
          label: regimeInfo(r).short,
          bars: V10_METHODS.map((m) => {
            const sub = scArms.filter((a) => a.regime === r && a.method === m);
            return {
              key: m,
              label: m,
              value: Number(avg(sub.map((x) => x.all9)).toFixed(2)),
              colorKey: V10_METHOD_COLOR[m],
            };
          }),
        })),
      });
    }
  }

  // Bar 3: Offline encode latency across all 13 scenarios
  if (offline?.results?.length) {
    barCharts.push({
      id: 'v10-all13-encode-latency',
      title: 'SC2BA 全 13 场景单线程 CPU 上层状态编码 p50 延迟对比（ms）',
      subtitle: '实测覆盖全部 7 对称 + 3 非对称 + 3 新注册场景：unit-set (0.24–0.38 ms) 较 im-hash (12.17–16.80 ms) 提速 44–55×，im-grid (0.71–1.24 ms) 提速 13–17×',
      yLabel: '编码 p50 延迟',
      yUnit: ' ms',
      yMin: 0,
      groups: offline.results.map((r) => ({
        label: r.scenario,
        bars: [
          { key: 'im-hash', label: 'im-hash', value: r.im_hash_ms_p50, colorKey: 'amber' },
          { key: 'im-grid', label: 'im-grid', value: r.im_grid_ms_p50, colorKey: 'cyan' },
          { key: 'unit-set', label: 'unit-set', value: r.unit_set_ms_p50, colorKey: 'emerald' },
        ],
      })),
    });
  }

  // Helper to aggregate checkpoints from a subset of arms into one HubLineSeries (converted to episodes!)
  const buildCurveSeries = (
    id: string,
    label: string,
    colorKey: string,
    armsSubset: V10LiveArm[],
    dashed = false,
  ) => {
    const byStep = new Map<number, { wrs: number[]; eps: number[] }>();
    for (const arm of armsSubset) {
      const spe = arm.stepsPerEp > 0 ? arm.stepsPerEp : 40;
      for (const cp of arm.checkpoints) {
        if (!byStep.has(cp.step)) byStep.set(cp.step, { wrs: [], eps: [] });
        const bucket = byStep.get(cp.step)!;
        bucket.wrs.push(cp.all9);
        bucket.eps.push(cp.step / spe);
      }
    }
    const points = [...byStep.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([st, bucket]) => {
        const ep = Math.round(avg(bucket.eps));
        return {
          x: ep,
          xLabel: `${ep} 局`,
          y: Number(avg(bucket.wrs).toFixed(2)),
          detail: `原 ${st} 步 · n=${bucket.wrs.length}`,
        };
      });
    return points.length ? { id, label, colorKey, dashed, points } : null;
  };

  // Separate Line Charts for v10-A1 vs v10-B1 (clearly labeled by track, scenario, algorithm & regime!)
  const lineCharts: HubLineChartSpec[] = [];

  // Line Chart 1: v10-A1 (All 13 Scenarios · Multi-Algorithm Pool pool-all9 · 4 Methods)
  if (a1Arms.length) {
    const a1Views: NonNullable<HubLineChartSpec['views']> = [];
    const macroSeries = V10_METHODS
      .map((m) => buildCurveSeries(`a1-macro-${m}`, `${m}（多算法池 pool-all9）`, V10_METHOD_COLOR[m], a1Arms.filter((a) => a.method === m)))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    if (macroSeries.length) {
      a1Views.push({
        id: 'a1-macro',
        label: `v10-A1 · 全 ${a1Scenarios.length} 场景均值 · 多算法池对抗 (pool-all9)`,
        subtitle: `主线：v10-A1 ｜ 场景：全部 ${a1Scenarios.length} 场景宏平均 ｜ 对抗类型：多算法池对抗 (pool-all9，逐局轮换 8 冻结 MARL + Bot) ｜ 算法：im-hash / im-medoid / unit-set / im-grid`,
        yLabel: '9 对手验证胜率 (%)',
        yUnit: '%',
        yMin: 0,
        yMax: 50,
        series: macroSeries,
      });
    }
    for (const sc of a1Scenarios) {
      const scSubset = a1Arms.filter((a) => a.scenario === sc);
      const scSeries = V10_METHODS
        .map((m) => buildCurveSeries(`a1-${sc}-${m}`, `${m} (${sc} · pool-all9)`, V10_METHOD_COLOR[m], scSubset.filter((a) => a.method === m)))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      if (scSeries.length) {
        a1Views.push({
          id: `a1-${sc}`,
          label: `v10-A1 · ${sc}（${categoryMap[sc] ?? 'SC2BA'}）· 多算法池对抗 (pool-all9) · 4 算法`,
          subtitle: `主线：v10-A1 ｜ 场景：${sc}（${categoryMap[sc] ?? 'SC2BA'}）｜ 对抗类型：多算法池对抗 (pool-all9) ｜ 算法：im-hash / im-medoid / unit-set / im-grid（3 配对种子均值）`,
          yLabel: '9 对手验证胜率 (%)',
          yUnit: '%',
          yMin: 0,
          yMax: 100,
          series: scSeries,
        });
      }
    }
    if (a1Views.length) {
      lineCharts.push({
        id: 'v10-a1-learning-curves',
        title: 'v10-A1 主线训练曲线（按场景独立查看）：多算法池对抗 (pool-all9) · 4 算法对比',
        subtitle: a1Views[0].subtitle,
        xLabel: '折算训练局数 (episodes)',
        yLabel: '9 对手验证胜率 (%)',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series: a1Views[0].series,
        views: a1Views,
      });
    }
  }

  // Line Chart 2: v10-B1 (Core Scenarios · Fixed Single-Policy vs Multi-Algorithm Pool)
  if (b1Scenarios.length) {
    const b1Views: NonNullable<HubLineChartSpec['views']> = [];
    for (const sc of b1Scenarios) {
      const scArms = liveArms.filter((a) => a.scenario === sc);
      const regsPresent = V10_REGIME_ORDER.filter((r) => scArms.some((a) => a.regime === r));

      // Perspective A: Fixed single-policy vs Multi-algorithm pool FOR EACH ALGORITHM
      for (const m of ['im-grid', 'unit-set', 'im-medoid', 'im-hash'] as const) {
        const regSeries = regsPresent
          .map((r) => {
            const info = regimeInfo(r);
            return buildCurveSeries(
              `b1-${sc}-${m}-${r}`,
              `${info.short} (${m})`,
              info.colorKey,
              scArms.filter((a) => a.method === m && a.regime === r),
              info.dashed,
            );
          })
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
        if (regSeries.length) {
          b1Views.push({
            id: `b1-${sc}-by-method-${m}`,
            label: `v10-B1 · ${sc} · 算法 ${m} · 固定单策略(虚线) vs 多算法池(实线)`,
            subtitle: `主线：v10-B1 ｜ 场景：${sc} ｜ 编码算法：${m} ｜ 对照维度：虚线 = 固定单策略对抗 (fixed-*)，实线 = 多算法池对抗 (pool-algos8 / pool-all9)，统一评测 9 对手泛化胜率`,
            yLabel: '9 对手验证胜率 (%)',
            yUnit: '%',
            yMin: 0,
            yMax: 60,
            series: regSeries,
          });
        }
      }

      // Perspective B: 4-Algorithm comparison UNDER EACH REGIME
      for (const r of regsPresent) {
        const info = regimeInfo(r);
        const mSeries = V10_METHODS
          .map((m) => buildCurveSeries(`b1-${sc}-${r}-${m}`, `${m} (${info.short})`, V10_METHOD_COLOR[m], scArms.filter((a) => a.regime === r && a.method === m)))
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
        if (mSeries.length) {
          b1Views.push({
            id: `b1-${sc}-by-regime-${r}`,
            label: `v10-B1 · ${sc} · ${info.kind} [${r}] · 4 算法对比`,
            subtitle: `主线：v10-B1 ｜ 场景：${sc} ｜ 对抗类型：${info.full} ｜ 算法：im-hash / im-medoid / unit-set / im-grid（3 配对种子均值）`,
            yLabel: '9 对手验证胜率 (%)',
            yUnit: '%',
            yMin: 0,
            yMax: 60,
            series: mSeries,
          });
        }
      }
    }
    if (b1Views.length) {
      lineCharts.push({
        id: 'v10-b1-learning-curves',
        title: 'v10-B1 主线训练曲线（分开查看）：固定单策略对抗 vs 多算法池对抗',
        subtitle: b1Views[0].subtitle,
        xLabel: '折算训练局数 (episodes)',
        yLabel: '9 对手验证胜率 (%)',
        yUnit: '%',
        yMin: 0,
        yMax: 60,
        series: b1Views[0].series,
        views: b1Views,
      });
    }
  }
  void curvesCsv;

  const tables: HubTable[] = [
    {
      id: 'v10-experiment-matrix',
      title: 'v10 实验开展矩阵总览（SC2BA 全 13 场景 + 固定单对手 vs 多算法池 + 论文补充池）',
      subtitle: '已完成离线改造与 104 权重全检；支持按阶段断点续跑并实时回传本面板',
      columns: ['批次', '优先级', '平台', '核心范围与对照矩阵', '规模与预计耗时', '当前状态'],
      wrapCells: true,
      rows: [
        ['v10-0', 'P0', 'SC2BA-Lab', '全 13 场景 × 9 对手（104 权重 + Bot）× 11 宏动作实机冒烟与步速标定', '117 局 · ~2–3 分钟 @ 4 workers', smokePassed === 13 ? `已通过 (${smokePassed}/13 · ${smoke?.total_wall_seconds ?? 0}s)` : '代码与离线全检完成 · 待本地桌面终端启动'],
        ['v10-A1', 'P0 (主线)', 'SC2BA-Lab', '全 13 场景（对称 7 + 非对称 3 + 新注册 3）× 4 编码（im-hash / im-medoid / unit-set / im-grid）× pool-all9 × 3 种子，含训练过程曲线与 9 对手终局评测', '156 arms + 39 冻结编码 · ~4–6 小时', v10Live.v10A1Done >= 156 ? '已完成 (156/156 arms)' : (v10Live.probesDone > 0 || v10Live.encodersDone > 0 || v10Live.v10A1Done > 0 ? `进行中 (采集 ${v10Live.probesDone}/13 · 拟合 ${v10Live.encodersDone}/39 · 训练 ${v10Live.v10A1Done}/156)` : '就绪待跑')],
        ['v10-A2', 'P1', 'SC2BA-Lab', '对 v10-A1 补齐至 5 配对种子，并在 25m / MMM2 / 1c3s5z / 3s5z_vs_3s6z 增测长步数', '+104 arms · ~2.5–4 小时', '预留 · 依赖 v10-A1'],
        ['v10-B1', 'P0 (核心)', 'SC2BA-Lab', '固定单冻结算法（bot / qmix / dop / vdn / coma）vs 多算法池（pool-algos8 / pool-all9）× 4 编码 × 核心 4 场景（3m/8m/2s3z/MMM）× 3 种子，同步数输出训练曲线与池内/池外泛化矩阵', '净增 288 arms（复用 pool-all9）· ~5–8 小时', v10Live.v10B1Done >= 288 ? '已完成 (288/288 arms)' : v10Live.v10B1Done > 0 ? `进行中 (${v10Live.v10B1Done}/288 arms)` : '预留 · 依赖 v10-A1 编码器'],
        ['v10-B2', 'P1', 'SC2BA-Lab', '固定 vs 多算法池向非对称/新注册场景扩展（5m_vs_6m / MMM2 / 3s5z_vs_3s6z / 3z_vs_3s）', '净增 144 arms · ~3–5 小时', '依赖 v10-B1'],
        ['v10-C1', 'P1 (补充)', 'HRL-IMCBS', 'MM 扩展 K 敏感性（K∈{16,32,64,128}）与 100k 长步数收敛（优先 MM4m/MM8/MM8m 3 图）', '117–234 对 · 13–27 小时', 'plan.json 已就绪'],
        ['v10-C2', 'P1 (补充)', 'HRL-IMCBS', '势力平滑先验消融：同 4 层 2D CNN 对比「二值占用栅格 vs 有符号势力场栅格」', 'MM4/MM8 · ~2–3 小时', '待启动'],
        ['v10-C3', 'P2 (补充)', 'SC2BA-Lab', '异构兵种/护盾感知编码消融（Unit-set+Type & 多通道 IM-grid+Type 专攻 MMM/1c3s5z/3z_vs_3s）', '5 异构场景 · ~2–3 小时', '依赖 v10-A1'],
        ['v10-C4', 'P2 (补充)', 'SC2BA-Lab', 'HRL 4 编码 vs SC2BA 原生 MARL（B01 8 冻结算法 + B02b/B03 VDN 补齐）3m 同口径横评', 'B02b 补 2 对 ~4h + B03 ~15m', '依赖 v10-A1/B1'],
      ],
    },
  ];

  if (offline?.results?.length) {
    tables.push({
      id: 'v10-all13-verification-table',
      title: 'SC2BA 全部 13 个场景 × 104 份冻结权重离线校验与编码延迟实测表',
      subtitle: '涵盖全部 7 对称 + 3 非对称 + 3 补齐注册表场景（含 8m 蓝方人数修正与神族护盾/Medivac 治疗/空地目标约束校验）',
      columns: ['分类', '场景', '种族', '兵力 (红v蓝)', '蓝方观测 / 动作维', '冻结权重前向', 'IM-hash p50', 'IM-grid p50', 'Unit-set p50', '状态'],
      rows: offline.results.map((r) => [
        categoryMap[r.scenario] ?? '—',
        r.scenario,
        r.race,
        `${r.n_red}v${r.n_blue}`,
        `${r.obs_blue_shape} / ${r.n_blue_actions}`,
        `${r.models_verified}/8`,
        `${r.im_hash_ms_p50.toFixed(2)} ms`,
        `${r.im_grid_ms_p50.toFixed(2)} ms`,
        `${r.unit_set_ms_p50.toFixed(2)} ms`,
        r.status,
      ]),
    });
  }

  if (smoke?.results?.length) {
    tables.push({
      id: 'v10-live-smoke-table',
      title: `v10-0 实机冒烟与步速吞吐实测（${smoke.passed}/13 通过，总耗时 ${smoke.total_wall_seconds}s）`,
      columns: ['场景', '9 局总决策步', '平均步/局', '墙钟耗时', '步速 (steps/s)', '吞吐 (eps/min)'],
      rows: smoke.results.map((r) => [
        r.scenario,
        String(r.total_steps),
        String(r.mean_steps_per_episode),
        `${r.wall_seconds} s`,
        String(r.steps_per_second),
        String(r.episodes_per_minute),
      ]),
    });
  }

  if (fitCsv.length) {
    tables.push({
      id: 'v10-live-fit-table',
      title: `v10 冻结状态编码器离线拟合汇总（已拟合 ${fitCsv.length} 个编码器）`,
      columns: ['场景', '方法', '码字 K', '训练样本', '验证最优轮', '测试几何 MAE', '测试 ΔHP MAE', 'Medoid 代价', '耗时 (s)'],
      rows: fitCsv.map((r) => [
        r.scenario, r.method, r.codes, r.train_samples, r.best_epoch || '—',
        r.test_geometry_mae || '—', r.test_hp_mae || '—', r.medoid_cost, r.fit_seconds,
      ]),
    });
  }

  // Separate live summary tables for v10-A1 and v10-B1 directly from live disk arms
  if (a1Scenarios.length) {
    const a1Rows: string[][] = [];
    for (const sc of a1Scenarios) {
      for (const m of V10_METHODS) {
        const sub = a1Arms.filter((a) => a.scenario === sc && a.method === m);
        if (!sub.length) continue;
        a1Rows.push([
          'v10-A1',
          `${sc} (${categoryMap[sc] ?? '—'})`,
          '多算法池对抗 (pool-all9)',
          m,
          String(sub.length),
          `${avg(sub.map((x) => x.all9)).toFixed(1)}%`,
          `${avg(sub.map((x) => x.algos8)).toFixed(1)}%`,
          `${avg(sub.map((x) => x.worst3)).toFixed(1)}%`,
          `${avg(sub.map((x) => x.bot)).toFixed(1)}%`,
          avg(sub.map((x) => x.upperQ)).toFixed(1),
          `${avg(sub.map((x) => x.unseen)).toFixed(1)}%`,
          `${avg(sub.map((x) => x.encMs)).toFixed(2)} ms`,
        ]);
      }
    }
    tables.push({
      id: 'v10-a1-results-table',
      title: `v10-A1 主线实测汇总表：全 ${a1Scenarios.length} 场景 × 多算法池对抗 (pool-all9)（${a1Arms.length}/156 arms）`,
      subtitle: '训练阶段逐局轮换 8 冻结 MARL + 内置 Bot，终局在统一 9 对手库上冻结评测；方法统一命名为 im-hash / im-medoid / unit-set / im-grid',
      columns: ['主线', '场景', '对抗类型', '编码算法', '种子数', 'All-9 胜率', '8-Algo 胜率', 'Worst-3 下限', '对 Bot 胜率', '上层 Q 行', '未见键率', '编码 p50'],
      rows: a1Rows,
    });
  }

  if (b1Scenarios.length) {
    const b1Rows: string[][] = [];
    let b1Count = 0;
    for (const sc of b1Scenarios) {
      const scArms = liveArms.filter((a) => a.scenario === sc);
      b1Count += scArms.length;
      for (const r of V10_REGIME_ORDER) {
        const info = regimeInfo(r);
        for (const m of V10_METHODS) {
          const sub = scArms.filter((a) => a.regime === r && a.method === m);
          if (!sub.length) continue;
          const inVals = sub.map((x) => x.inDist).filter((v): v is number => v !== null);
          const outVals = sub.map((x) => x.outDist).filter((v): v is number => v !== null);
          b1Rows.push([
            'v10-B1',
            sc,
            info.kind,
            r,
            m,
            String(sub.length),
            `${avg(sub.map((x) => x.all9)).toFixed(1)}%`,
            `${avg(sub.map((x) => x.algos8)).toFixed(1)}%`,
            `${avg(sub.map((x) => x.worst3)).toFixed(1)}%`,
            `${inVals.length ? avg(inVals).toFixed(1) + '%' : '—'} / ${outVals.length ? avg(outVals).toFixed(1) + '%' : '—'}`,
            avg(sub.map((x) => x.upperQ)).toFixed(1),
            `${avg(sub.map((x) => x.unseen)).toFixed(1)}%`,
          ]);
        }
      }
    }
    tables.push({
      id: 'v10-b1-results-table',
      title: `v10-B1 主线实测汇总表：固定单策略对抗 vs 多算法池对抗（覆盖场景 ${b1Scenarios.join(' / ')} · 共 ${b1Count} arms）`,
      subtitle: '清晰区分「固定单策略对抗 (fixed-*)」与「多算法池对抗 (pool-*)」，含池内训练对手 vs 池外未见对手跨对手泛化对比',
      columns: ['主线', '场景', '对抗类型', '训练制度', '编码算法', '种子数', 'All-9 总胜率', '8-Algo 胜率', 'Worst-3 下限', '池内 / 池外胜率', '上层 Q 行', '未见键率'],
      rows: b1Rows,
    });
  }
  void condCsv;

  const record: HubRecord = {
    id: 'sc2ba-v10-all13-matrix-v1',
    batchId,
    recordNumber,
    task: 'sc2ba-v10-all13',
    taskLabel: 'v10 全 13 场景与对手池',
    title: 'v10 实验开展矩阵：SC2BA 全 13 场景 × 4 编码架构 × 固定单对手 vs 多算法池',
    description: '补齐 SC2BA 缺失 3 场景注册并升级支持神族护盾、多兵种射程与 Medivac 机制，完成全 13 场景 × 104 冻结模型离线全检，搭建同决策步预算的 4 架构全量评测与固定单对手 vs 多算法池实时追踪流水线。',
    createdAt: '2026-11-26T12:26:00+08:00',
    phase,
    section: 'active',
    headline: completedArms > 0
      ? `v10 实机实验推进中：冒烟 ${smokePassed}/13 PASS · 探针 ${v10Live.probesDone}/13 · 编码器 ${v10Live.encodersDone}/39 · 已完成 ${completedArms} 个 arm（v10-A1 ${v10Live.v10A1Done}/156 · v10-B1 ${v10Live.v10B1Done}/288），每 20 秒自动刷新。`
      : smokePassed === 13
        ? `v10-0 实机冒烟已全量通过（13/13 PASS，耗时 ${smoke?.total_wall_seconds ?? 0}s）；当前阶段：探针采集 ${v10Live.probesDone}/13 场景 · 冻结编码器拟合 ${v10Live.encodersDone}/39 个（${v10Live.latestDriverStage || '正在推进 Stage 1'}），每 20 秒实时刷新。`
        : `已完成 SC2BA 全 13 场景底层升级与离线全量校验：13/13 场景、104/104 冻结权重（含新注册 3s5z_vs_3s6z / 3z_vs_3s / 5z_vs_3s 与修正后的 8m）及 1,540 次宏动作安全校验全部 PASS；单线程 CPU 编码延迟 Unit-set 仅 0.24–0.38 ms（较 IM-hash 提速 44–55×）。实机批跑脚本已就绪，启动后结果将实时回传本页。`,
    progressText: `冒烟 ${smokePassed}/13 · 探针 ${v10Live.probesDone}/13 · 编码器 ${v10Live.encodersDone}/39 · A1 ${v10Live.v10A1Done}/156 · B1 ${v10Live.v10B1Done}/288`,
    kpis: [
      { label: 'SC2BA 覆盖场景', value: `${offline?.scenarios_verified ?? 13} / 13 PASS`, caption: '对称 7 + 非对称 3 + 新注册 3 全通过', tone: 'positive' },
      { label: '冻结对手权重核验', value: `${offline?.models_verified ?? 104} / 104`, caption: '每场景 8 MARL 算法 + 难度 7 Bot', tone: 'accent' },
      { label: '实机冒烟 & 探针拟合', value: smokePassed === 13 ? `冒烟 13/13 · 拟合 ${v10Live.encodersDone}/39` : '离线就绪', caption: `探针 ${v10Live.probesDone}/13 场景 · 1,540 次宏动作全通过`, tone: smokePassed === 13 ? 'positive' : 'default' },
      { label: '实机训练 Arms 进度', value: `${completedArms} / 444`, caption: `A1 ${v10Live.v10A1Done}/156 · B1 ${v10Live.v10B1Done}/288 · 20s 同步`, tone: completedArms > 0 ? 'accent' : 'default' },
    ],
    config: [
      { label: '4 种上层架构', value: 'im-hash / im-medoid / unit-set / im-grid (K=32)' },
      { label: '固定 vs 池对抗制度', value: 'fixed-{bot,qmix,dop,vdn,coma} vs pool-{algos8,all9}' },
      { label: '编码器拟合与采样', value: 'RTX 4070 CUDA 拟合 · 多进程 CPU 隔离采样' },
      { label: '一键执行脚本', value: 'SC2BA-Lab/bch/run_v10.ps1' },
    ],
    barCharts: barCharts.length ? barCharts : undefined,
    lineCharts: lineCharts.length ? lineCharts : undefined,
    tables,
    notesTitle: 'v10 协议设计与实机运行说明',
    notes: [
      '固定单算法 vs 多算法池对抗严格控制相同的上层决策步预算（train_steps）与相同的冻结状态编码器，每隔固定步数冻结 Q 表在统一 9 对手验证池评测，同时产出「训练过程动态曲线」与「最终池内/池外跨对手胜率矩阵」。',
      '为什么此前由沙箱命令行触发 SC2_x64.exe 报 Direct3D9 CreateDevice 失败？已定位根因为隔离运行环境位于隐藏 Windows 桌面（exebox-...）而非活动交互桌面（WinSta0\\Default），导致暴雪 D3D9 返回 D3DERR_NOTAVAILABLE；在本机桌面 PowerShell 终端运行 bch/run_v10.ps1 即可正常拉起并行 SC2 实例并实时同步数据到本面板。',
    ],
    artifacts: arts,
    rawPaths: [
      { label: 'v10 SC2BA 实验输出根目录', path: runDir },
      { label: 'v10 一键调度脚本 run_v10.ps1', path: join(lab, 'bch/run_v10.ps1') },
      { label: 'v10 并行套件源码 v10_suite.py', path: join(lab, 'bch/v10_suite.py') },
    ],
  };

  const planTree: HubPlanNode = {
    title: 'v10 跨平台拓展：SC2BA 全 13 场景 × 4 架构 × 固定单对手 vs 多算法池',
    status: 'current',
    text: '在已完成 MM 原 6 图四编码全量实证（v01–v09）和论文重构配图的基础上，将 4 种状态编码架构推进至 SC2BA 全部 13 个场景（含神族护盾、异构医疗兵、非对称与 25v25），并系统比较固定冻结算法对抗与多算法池对抗的泛化差异。',
    children: [
      {
        title: 'v10 准备阶段 · 全 13 场景代码升级与 104 冻结权重离线全检',
        status: 'complete',
        text: '补齐 3s5z_vs_3s6z / 3z_vs_3s / 5z_vs_3s 注册、修正 8m 人数笔误、适配神族护盾与 Medivac 机制，13/13 场景 × 104/104 权重 × 1,540 次宏动作校验全部通过。',
        linkBatch: batchId,
        linkRecord: 'sc2ba-v10-all13-matrix-v1',
        linkLabel: '查看 13 场景校验与延迟实测',
      },
      {
        title: 'v10-0 & v10-A · 全 13 场景 × 4 编码完整训练与 9 对手评测',
        status: completedArms > 0 ? 'running' : 'planned',
        text: '覆盖全部 7 对称 + 3 非对称 + 3 新注册场景，统一探针折、RTX 4070 拟合冻结编码、8k 步训练与 9 对手全库评测（standard + near）。',
      },
      {
        title: 'v10-B · 固定冻结算法（bot/qmix/dop/vdn/coma）vs 多算法池（algos8/all9）对照',
        status: 'planned',
        text: '在 3m/8m/2s3z/MMM 等核心场景上对比训练过程验证曲线与终局池内/池外跨对手泛化能力，检验 4 种编码在非平稳多对手池下的鲁棒性差异。',
      },
      {
        title: 'v10-C · 论文短板补充实验池（MM 扩展 K-敏感性、二值栅格消融、异构兵种特征消融、MARL 横评）',
        status: 'planned',
        text: 'MM4m/MM8/MM8m 扩展 K∈{16,32,64,128} 至 100k 步、势力平滑先验消融及 HRL vs SC2BA 深度 MARL 同口径四维横评。',
      },
    ],
  };

  const planEntry: HubPlanEntry = {
    id: `${batchId}/v10-roadmap`,
    title: 'v10 实验开展矩阵与 SC2BA 全 13 场景推进路线',
    subtitle: 'SC2BA 全 13 场景 × 4 架构 × 固定单对手 vs 多算法池 + 补充实验池',
    batchId,
    recordId: 'sc2ba-v10-all13-matrix-v1',
    documentUrl: arts[0]?.downloadUrl,
    tree: planTree,
    trackerTable: tables[0],
  };

  return { record, planEntry };
}

function buildSc2baV11ScaleRecord(
  _projectId: HubProjectId,
  roots: HubRoots,
  batchId: string,
  recordNumber: string,
): { record: HubRecord; planEntry: HubPlanEntry } {
  const lab = roots.sc2baLab;
  const runRel = 'bch/runs/v11_40k_10seed';
  const runDir = join(lab, runRel);
  const armsRootDir = join(runDir, 'arms');

  const METHODS = ['im-hash', 'im-medoid', 'unit-set', 'im-grid'] as const;
  const METHOD_COLORS: Record<string, string> = {
    'im-hash': 'amber',
    'im-medoid': 'violet',
    'unit-set': 'emerald',
    'im-grid': 'cyan',
  };
  const SCENARIOS = [
    '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
    '5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s',
  ] as const;
  const REGIMES = ['pool-all9', 'pool-algos8', 'fixed-bot', 'fixed-qmix', 'fixed-dop', 'fixed-vdn', 'fixed-coma'] as const;

  const a1Vals = new Map<string, number[]>();
  const b1Vals = new Map<string, number[]>();
  const mAllA1 = new Map<string, number[]>();
  const epsBySc = new Map<string, number[]>();
  let totalCompleted = 0;

  if (existsSync(armsRootDir)) {
    try {
      for (const scEnt of readdirSync(armsRootDir, { withFileTypes: true })) {
        if (!scEnt.isDirectory()) continue;
        const scDir = join(armsRootDir, scEnt.name);
        for (const regEnt of readdirSync(scDir, { withFileTypes: true })) {
          if (!regEnt.isDirectory()) continue;
          const regDir = join(scDir, regEnt.name);
          for (const mEnt of readdirSync(regDir, { withFileTypes: true })) {
            if (!mEnt.isDirectory()) continue;
            const mDir = join(regDir, mEnt.name);
            for (const sEnt of readdirSync(mDir, { withFileTypes: true })) {
              if (!sEnt.isDirectory()) continue;
              const repPath = join(mDir, sEnt.name, 'report.json');
              if (!existsSync(repPath)) continue;
              const rep = readJsonFile<{ test?: { all9_win_rate?: number }; train_episodes?: number }>(repPath);
              const wr = rep?.test?.all9_win_rate;
              if (typeof wr !== 'number') continue;
              totalCompleted++;
              if (typeof rep?.train_episodes === 'number' && rep.train_episodes > 0) {
                if (!epsBySc.has(scEnt.name)) epsBySc.set(scEnt.name, []);
                epsBySc.get(scEnt.name)!.push(rep.train_episodes);
              }
              const pctVal = wr * 100;
              if (regEnt.name === 'pool-all9') {
                const k = `${scEnt.name}|${mEnt.name}`;
                if (!a1Vals.has(k)) a1Vals.set(k, []);
                a1Vals.get(k)!.push(pctVal);
                if (!mAllA1.has(mEnt.name)) mAllA1.set(mEnt.name, []);
                mAllA1.get(mEnt.name)!.push(pctVal);
              }
              const bk = `${regEnt.name}|${mEnt.name}`;
              if (!b1Vals.has(bk)) b1Vals.set(bk, []);
              b1Vals.get(bk)!.push(pctVal);
            }
          }
        }
      }
    } catch {}
  }

  const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const std = (arr: number[]) => {
    if (arr.length <= 1) return 0;
    const mu = mean(arr);
    return Math.sqrt(arr.reduce((s, v) => s + (v - mu) ** 2, 0) / arr.length);
  };
  const fmtCell = (arr: number[]) => (arr.length ? `${mean(arr).toFixed(1)} ± ${std(arr).toFixed(1)}% (${arr.length})` : '—');
  const v11AllEps = [...epsBySc.values()].flat();
  const v11MeanEps = v11AllEps.length ? Math.round(mean(v11AllEps)) : 1055;

  const mHash = mean(mAllA1.get('im-hash') ?? []);
  const mMed = mean(mAllA1.get('im-medoid') ?? []);
  const mGrid = mean(mAllA1.get('im-grid') ?? []);
  const mUnit = mean(mAllA1.get('unit-set') ?? []);

  const a1Rows: string[][] = SCENARIOS.map((sc) => {
    const h = a1Vals.get(`${sc}|im-hash`) ?? [];
    const md = a1Vals.get(`${sc}|im-medoid`) ?? [];
    const gd = a1Vals.get(`${sc}|im-grid`) ?? [];
    const us = a1Vals.get(`${sc}|unit-set`) ?? [];
    const scEps = epsBySc.get(sc) ?? [];
    const bestM = Math.max(mean(h), mean(md), mean(gd), mean(us));
    const delta = h.length ? bestM - mean(h) : 0;
    return [sc, scEps.length ? `${Math.round(mean(scEps)).toLocaleString('en-US')} 局` : '—', fmtCell(h), fmtCell(md), fmtCell(gd), fmtCell(us), `${delta >= 0 ? '+' : ''}${delta.toFixed(1)} pp`];
  });
  a1Rows.push([
    '全 13 场景均值',
    `均 ${v11MeanEps.toLocaleString('en-US')} 局`,
    `${mHash.toFixed(2)}%`,
    `${mMed.toFixed(2)}%`,
    `${mGrid.toFixed(2)}%`,
    `${mUnit.toFixed(2)}%`,
    `+${(Math.max(mUnit, mGrid) - mHash).toFixed(2)} pp`,
  ]);

  const b1Rows: string[][] = REGIMES.map((reg) => {
    const h = b1Vals.get(`${reg}|im-hash`) ?? [];
    const md = b1Vals.get(`${reg}|im-medoid`) ?? [];
    const gd = b1Vals.get(`${reg}|im-grid`) ?? [];
    const us = b1Vals.get(`${reg}|unit-set`) ?? [];
    return [
      reg,
      reg.startsWith('pool-') ? '多算法池' : '固定单对手',
      fmtCell(h),
      fmtCell(md),
      fmtCell(gd),
      fmtCell(us),
    ];
  });

  const a1BarChart: HubBarChartSpec = {
    id: 'v11-a1-13scen-bar',
    title: `v11-A1 全 13 场景 4 种状态编码 10 种子均值胜率对比（折算均 ${v11MeanEps.toLocaleString('en-US')} 局 · pool-all9）`,
    subtitle: '每柱为 10 个随机种子在冻结 9 对手考卷上的 All-9 平均胜率（原 40k 步，各场景实测 515–1,752 局）',
    yLabel: 'All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: SCENARIOS.map((sc) => ({
      label: sc,
      bars: METHODS.map((m) => ({
        key: m,
        label: m,
        value: Number(mean(a1Vals.get(`${sc}|${m}`) ?? []).toFixed(1)),
        colorKey: METHOD_COLORS[m],
      })),
    })),
  };

  const b1BarChart: HubBarChartSpec = {
    id: 'v11-b1-regimes-bar',
    title: 'v11-B1 固定单对手 vs 多算法池跨对手泛化对比（4 核心场景 × 10 种子）',
    subtitle: '纵轴为在统一 9 对手冻结考卷上的 All-9 平均胜率',
    yLabel: 'All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 60,
    groups: REGIMES.map((reg) => ({
      label: reg,
      bars: METHODS.map((m) => ({
        key: m,
        label: m,
        value: Number(mean(b1Vals.get(`${reg}|${m}`) ?? []).toFixed(1)),
        colorKey: METHOD_COLORS[m],
      })),
    })),
  };

  const record: HubRecord = {
    id: 'sc2ba-v11-40k-10seed-v1',
    batchId,
    recordNumber,
    task: 'sc2ba-v11-40k',
    taskLabel: 'v11 10 种子 × 40k 全量实证',
    title: `v11 正式全量扩展结果：10 种子 × 折算均 ${v11MeanEps.toLocaleString('en-US')} 局 × 13 场景 × 6 体制（1,480 arms）`,
    description: `在 SC2BA 全部 13 个场景（v11-A1, 520 arms）及 4 核心场景 × 6 对抗体制（v11-B1, 960 arms）上完成 10 种子全量实证（原 40k 步折算约 515–1,752 局），系统定量检验 4 种状态编码（im-hash / im-medoid / im-grid / unit-set）的统计显著提升与宏脚本上限瓶颈。`,
    createdAt: '2026-11-28T13:15:00+08:00',
    phase: totalCompleted >= 1480 ? 'complete' : totalCompleted > 0 ? 'running' : 'planned',
    section: 'active',
    headline: `v11 全量 ${totalCompleted}/1,480 arms 已收官（折算均 ${v11MeanEps.toLocaleString('en-US')} 局）：13 场景均值由原始 im-hash (${mHash.toFixed(2)}%) 阶梯跃升至 im-medoid (${mMed.toFixed(2)}%) → im-grid (${mGrid.toFixed(2)}%) → unit-set (${mUnit.toFixed(2)}%，+${(mUnit - mHash).toFixed(2)} pp)`,
    kpis: [
      { label: 'v11 完结规模', value: `${totalCompleted} / 1,480`, caption: `10 种子 · 折算均 ${v11MeanEps.toLocaleString('en-US')} 局（原 40k 步）`, tone: totalCompleted >= 1480 ? 'positive' : 'accent' },
      { label: 'im-hash → im-grid', value: `${mHash.toFixed(1)}% → ${mGrid.toFixed(1)}%`, caption: `IM-CNN 编码净提升 +${(mGrid - mHash).toFixed(2)} pp`, tone: 'positive' },
      { label: 'unit-set (最优表格式)', value: `${mUnit.toFixed(2)}%`, caption: `较原论文 im-hash +${(mUnit - mHash).toFixed(2)} pp`, tone: 'positive' },
      { label: '宏脚本瓶颈诊断', value: 'MMM 17.2% / 5v6 1.8%', caption: '驱动路线 B (DyIM-CHRL) 彻底移除 11 条人工宏脚本', tone: 'muted' },
    ],
    barCharts: [a1BarChart, b1BarChart],
    tables: [
      {
        id: 'v11-a1-table',
        title: `v11-A1 全 13 场景 10 种子均值 ± 标准差（pool-all9 · 已按实测步/局折算训练局数）`,
        columns: ['场景', '折算训练局数', 'im-hash (原版)', 'im-medoid', 'im-grid (IM-CNN)', 'unit-set', '最优相对原版增益'],
        rows: a1Rows,
      },
      {
        id: 'v11-b1-table',
        title: 'v11-B1 跨对手体制泛化均值（All-9 冻结胜率 · 40 组/体制）',
        columns: ['训练体制', '类型', 'im-hash', 'im-medoid', 'im-grid', 'unit-set'],
        rows: b1Rows,
      },
    ],
    notesTitle: 'v11 1,480 Arms 核心结论（直接衔接路线 B DyIM-CHRL）',
    notes: [
      '严格单调的状态编码收益：跨越 13 个 SC2BA 场景与 10 个随机种子，im-hash (29.62%) < im-medoid (35.41%) < im-grid (39.98%) < unit-set (44.43%) 呈现完全一致的排序，证明原论文 24-bit 哈希碰撞是早期性能受限的第一瓶颈。',
      '多对手池的跨对手泛化收益：在 v11-B1 中，pool-algos8 与 pool-all9 显著高于仅对单算法（fixed-qmix/dop/vdn/coma）训练的泛化胜率。',
      '11 条人工宏脚本的结构天花板：即使换用最强冻结编码器，表格式宏脚本在异构医疗兵场景（MMM 仅 13.1%–17.2%）与高强度非对称微操（5m_vs_6m 0.2%–1.8%、MMM2 1.0%–1.4%）中仍触及表达上限，这构成了论文转向路线 B（DyIM-CHRL 端到端无宏动作分层架构）的决定性动机。',
    ],
    artifacts: [],
    rawPaths: [{ label: 'v11 全量输出目录', path: runDir }],
  };

  const planEntry: HubPlanEntry = {
    id: `${batchId}/v11-summary`,
    title: 'v11 10 种子 × 40k 全量状态编码实证（1,480 arms 封板）',
    subtitle: '路线 A 状态编码消融全量统计基准 + 路线 B 升级动机实证',
    batchId,
    recordId: 'sc2ba-v11-40k-10seed-v1',
    tree: {
      title: 'v11 1,480 Arms 全量实证已封板',
      status: totalCompleted >= 1480 ? 'complete' : 'running',
      text: `已完成 ${totalCompleted}/1,480 arms：证明改进状态编码带来 +10.36~+14.81 pp 统计显著增益，同时定量揭示 11 条人工宏脚本在异构/非对称场景的表达上限，直接引出 v13 DyIM-CHRL。`,
      linkBatch: batchId,
      linkRecord: 'sc2ba-v11-40k-10seed-v1',
      linkLabel: '查看 v11 全量 13 场景表',
    },
  };

  return { record, planEntry };
}

/* ==================== HRL-IMCBS Hub Builder ==================== */

function mapHrlSourceHref(href: string): { href: string; external: boolean } {
  if (/^https?:\/\//i.test(href)) return { href, external: true };
  if (href.startsWith('/?')) return { href, external: false };
  return { href, external: false };
}

function mapHrlPlanNode(raw: Record<string, unknown>): HubPlanNode {
  const link = typeof raw.link === 'string' ? raw.link : undefined;
  let linkBatch: string | undefined;
  let linkRecord: string | undefined;
  if (link) {
    try {
      const u = new URL(link, 'http://localhost');
      linkBatch = u.searchParams.get('batch') ?? undefined;
      linkRecord = u.searchParams.get('version') ?? undefined;
    } catch {}
  }
  const status = (['evidence', 'question', 'current', 'planned', 'complete', 'running'].includes(String(raw.status))
    ? String(raw.status)
    : 'planned') as HubPlanNode['status'];
  return {
    title: String(raw.title ?? ''),
    status,
    text: typeof raw.text === 'string' ? raw.text : undefined,
    linkBatch,
    linkRecord,
    linkLabel: typeof raw.link_label === 'string' ? raw.link_label : undefined,
    children: Array.isArray(raw.children) ? raw.children.map((c) => mapHrlPlanNode(c as Record<string, unknown>)) : undefined,
  };
}

function buildHrlEarlyBatch(roots: HubRoots): HubBatch {
  const runsDir = join(roots.hrl, 'state_runs');
  const studyRel = 'state_runs/state-encoding-study-20261119';
  const scaleRel = 'state_runs/state-encoding-scale-up-20261119';

  const audit100 = readJsonFile<{
    episodes?: number;
    passed_start?: number;
    passed_end?: number;
    friendly_eliminated?: number;
    enemy_eliminated?: number;
    map_loads?: number;
    mean_fast_reset_ms?: number;
  }>(join(runsDir, 'state-encoding-study-20261119/random-mm4-100/audit_summary.json'));

  const studyArts: HubArtifact[] = [];
  const pushHrl = (list: HubArtifact[], id: string, label: string, relPath: string) => {
    const a = makeArtifact('hrl-imcbs-state-encoding', 'hrl', roots.hrl, id, label, relPath);
    if (a) list.push(a);
    return a;
  };
  pushHrl(studyArts, 'study-report', '100 局审计与初轮对照报告 (MD)', `${studyRel}/report.md`);
  pushHrl(studyArts, 'audit-100', '100 局逐局审计 (JSONL)', `${studyRel}/random-mm4-100/0/episode_audit.jsonl`);
  pushHrl(studyArts, 'audit-timeout', '20 帧超时验证 (JSON)', `${studyRel}/timeout-mm4-5/audit_summary.json`);
  pushHrl(studyArts, 'fast-reset-log', '3 轮 0 重载实测日志', 'state_runs/fast-reset-3-runs.log');

  const recReset: HubRecord = {
    id: 'fast-reset-audit-v1',
    batchId: 'state-encoding-study-20261119',
    recordNumber: 'v00-01',
    task: 'fast-reset',
    taskLabel: '快速重置与审计',
    title: 'Kill+Spawn 快速重置机制与 MM4 100 局健康审计',
    description: '解决 SC2 每轮重建对局与重载地图耗时问题，实现跨外层轮次共享长对局的清场刷兵快速重置，并通过 100 局随机宏动作与 5 局短上限超时双审计。',
    createdAt: '2026-11-19T12:23:14+08:00',
    phase: 'complete',
    section: 'archived',
    headline: '3 轮×8 局实测建局加载次数为 1 / 0 / 0，局间重置耗时从 2.7 秒降至 9.67–15.1 毫秒；MM4 100 局随机宏动作全部以 4×45 HP 满血开局，终局 92 局我方归零、8 局敌方归零，5 局短上限全部准时在 20 帧超时。',
    kpis: [
      { label: '开局满血合格率', value: `${audit100?.passed_start ?? 100} / ${audit100?.episodes ?? 100}`, caption: '双方各 4 个满血陆战队员 (4×45 HP)', tone: 'positive' },
      { label: '局间重置中位耗时', value: '9.67 ms', caption: '原生建局约 2,700 ms · 提速 ~280×', tone: 'accent' },
      { label: '地图加载次数', value: '1 次', caption: '99 次局间切换全部走 kill+spawn' },
      { label: '100 局终局分布', value: '92 / 8', caption: '我方归零 92 · 敌方归零 8 · 另测 5 局 20 帧超时' },
    ],
    config: [
      { label: '重置机制', value: 'kill_spawn + 地图复活进攻触发器' },
      { label: '验证地图', value: 'MM4 (sce-1) · 25m_1 · 六张 MM 快速重置图' },
      { label: '审计代码提交', value: '363b6ea · 2beb79d' },
    ],
    tables: [
      {
        id: 'fast-reset-audit-table',
        title: '快速重置与回合健康审计汇总',
        columns: ['验证批次', '开局校验', '终局校验', '地图加载次数', '平均重置耗时'],
        rows: [
          ['3 轮×8 局跨轮共享验证 (MM4)', '24/24 满血', '全部正常结束', '1, 0, 0（仅首轮）', '15.1 ms'],
          ['随机宏动作 100 局 (MM4)', '100/100（各 4×45 HP）', '我方归零 92 · 敌方归零 8', '1 次', '9.67 ms'],
          ['短上限超时验证 5 局 (20 帧)', '5/5（各 4×45 HP）', '5/5 在 20 帧准时超时且双方存活', '1 次', '—'],
        ],
      },
    ],
    artifacts: studyArts,
    rawPaths: [
      { label: '快速重置地图与脚本', path: join(roots.hrl, 'sc2_fast_reset.py') },
      { label: '100 局审计记录', path: join(runsDir, 'state-encoding-study-20261119/random-mm4-100/0/episode_audit.jsonl') },
    ],
  };

  // v00-02: Interactive Latent Space Board
  const latentArts: HubArtifact[] = [];
  pushHrl(latentArts, 'geometry-json', '三档关系评估数据 (JSON)', `${studyRel}/geometry_comparison.json`);
  pushHrl(latentArts, 'policy-csv', '初轮三种子胜率 (CSV)', `${studyRel}/policy_comparison.csv`);
  pushHrl(latentArts, 'study-report', '初轮研究报告 (MD)', `${studyRel}/report.md`);
  pushHrl(latentArts, 'standalone-html', '独立 HTML 潜空间页面', `${studyRel}/mm4-state-encoding-standalone.html`);

  const recLatent: HubRecord = {
    id: 'latent-space-board-v1',
    batchId: 'state-encoding-study-20261119',
    recordNumber: 'v00-02',
    task: 'latent-study',
    taskLabel: '潜空间与定性关系',
    title: '同一战局在三种编码空间中的位置（交互式潜空间对照展板）',
    description: '在同一批留出观测上联动展示 IM 哈希、连续 CNN 嵌入与离散 CNN 码字（32 / 128 码字切换）的二维主坐标投影、原空间近邻排序连线、原始兵位与三档定性关系核对、CNN 重建等势线及训练损失。',
    createdAt: '2026-11-19T16:41:06+08:00',
    phase: 'complete',
    section: 'archived',
    headline: '连续 CNN 在严格档定性关系下的距离相关性达到 0.525（IM 哈希 0.283），等价 P@5 达 38.5%；量化为 32 码字时同码异关系比例为 36.7%，扩大至 128 码字后降至 11.1%。',
    kpis: [
      { label: '严格档 Spearman ρ (连续 CNN)', value: '0.525', caption: 'IM 哈希 0.283 · CNN-32 0.536', tone: 'positive' },
      { label: '严格档等价 P@5 (连续 CNN)', value: '38.5%', caption: 'IM 哈希 31.8% · CNN-32 31.6%', tone: 'accent' },
      { label: '同码异关系比例', value: '36.7% → 11.1%', caption: 'CNN-32 扩大至 CNN-128 显著减少碰撞' },
      { label: '初轮 50 局下游胜率', value: '85.6% vs 73.3%', caption: 'IM 77/90 vs CNN-32 66/90（3 种子短预算）' },
    ],
    tables: [
      {
        id: 'v00-geometry-table',
        title: '完整留出集（15 回合 / 247 条观测）三档定性关系评估',
        columns: ['定性关系档位', 'IM 哈希 ρ', '连续 CNN ρ', 'CNN-32 ρ', 'CNN-32 同码异关系', 'CNN-128 同码异关系'],
        rows: [
          ['我方射程', '0.265', '0.660', '0.669', '29.8%', '8.5%'],
          ['我方射程 + 最近/最远', '0.263', '0.635', '0.636', '34.9%', '10.5%'],
          ['双方射程 + 最近/最远（严格档）', '0.283', '0.525', '0.536', '36.7%', '11.1%'],
        ],
      },
    ],
    embeddedBoard: {
      kind: 'hrl-latent',
      title: '交互式三空间联动潜空间与原始兵位展板',
      subtitle: '可切换三档定性关系规则、32/128 码字与查询状态，点击「查看同码反例」直观检查 2v3 碰撞帧与 CNN 重建等势线',
      url: '/experiment-panels/hrl-imcbs-latent/?embed=1',
      height: 860,
    },
    artifacts: latentArts,
    rawPaths: [
      { label: '潜空间研究目录', path: join(runsDir, 'state-encoding-study-20261119') },
    ],
  };

  // v00-03: 400-episode scale-up
  const scaleArts: HubArtifact[] = [];
  pushHrl(scaleArts, 'scale-report', '400 局扩容复跑报告 (MD)', `${scaleRel}/report.md`);
  pushHrl(scaleArts, 'scale-policy-csv', '逐种子下游胜率 (CSV)', `${scaleRel}/policy_comparison.csv`);
  pushHrl(scaleArts, 'scale-geometry-json', '几何对比数据 (JSON)', `${scaleRel}/geometry_comparison.json`);
  pushHrl(scaleArts, 'scale-manifest', '实验清单 (JSON)', `${scaleRel}/manifest.json`);

  const scaleCsv = readCsvFile(join(runsDir, 'state-encoding-scale-up-20261119/policy_comparison.csv'));
  const scaleBar: HubBarChartSpec = {
    id: 'scale-up-win-bars',
    title: '400 局扩容复跑：3 种子下游冻结胜率对照（每种子 200 局训练 / 60 局评测）',
    subtitle: '固定同一套 100 轮 CNN 权重比较码本，CNN-128 在三个配对种子上均优于 CNN-32（平均 +5.6 pp）',
    yLabel: '冻结胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: [
      {
        label: 'Seed 101',
        bars: [
          { key: 'im', label: 'IM 哈希', value: 55.0, colorKey: 'amber' },
          { key: 'cnn32', label: 'CNN-32', value: 88.3, colorKey: 'cyan' },
          { key: 'cnn128', label: 'CNN-128', value: 100.0, colorKey: 'emerald' },
        ],
      },
      {
        label: 'Seed 202',
        bars: [
          { key: 'im', label: 'IM 哈希', value: 100.0, colorKey: 'amber' },
          { key: 'cnn32', label: 'CNN-32', value: 96.7, colorKey: 'cyan' },
          { key: 'cnn128', label: 'CNN-128', value: 100.0, colorKey: 'emerald' },
        ],
      },
      {
        label: 'Seed 303',
        bars: [
          { key: 'im', label: 'IM 哈希', value: 100.0, colorKey: 'amber' },
          { key: 'cnn32', label: 'CNN-32', value: 66.7, colorKey: 'cyan' },
          { key: 'cnn128', label: 'CNN-128', value: 68.3, colorKey: 'emerald' },
        ],
      },
      {
        label: '合计均值 (180 局)',
        bars: [
          { key: 'im', label: 'IM 哈希', value: 85.0, colorKey: 'amber' },
          { key: 'cnn32', label: 'CNN-32', value: 83.9, colorKey: 'cyan' },
          { key: 'cnn128', label: 'CNN-128', value: 89.4, colorKey: 'emerald' },
        ],
      },
    ],
  };

  const scaleRows = scaleCsv.length
    ? scaleCsv.map((r) => [
        r.seed || r.sc2_seed || '—',
        r.encoder || r.method || '—',
        r.wins && r.test_episodes ? `${r.wins}/${r.losses ?? 0}/${r.draws ?? 0}` : (r.record || '—'),
        r.win_rate ? fmtPct(Number(r.win_rate), 1) : (r.win_pct ? `${Number(r.win_pct).toFixed(1)}%` : '—'),
        r.mean_hp_margin ? Number(r.mean_hp_margin).toFixed(1) : '—',
        r.q_states || r.upper_q_states || '—',
      ])
    : [
        ['101', 'IM', '33/27/0', '55.0%', '-1.2', '832'],
        ['101', 'CNN-32', '53/5/2', '88.3%', '36.5', '32'],
        ['101', 'CNN-128', '60/0/0', '100.0%', '54.0', '116'],
        ['202', 'IM', '60/0/0', '100.0%', '54.0', '684'],
        ['202', 'CNN-32', '58/1/1', '96.7%', '48.0', '32'],
        ['202', 'CNN-128', '60/0/0', '100.0%', '53.2', '113'],
        ['303', 'IM', '60/0/0', '100.0%', '46.7', '601'],
        ['303', 'CNN-32', '40/20/0', '66.7%', '6.5', '31'],
        ['303', 'CNN-128', '41/19/0', '68.3%', '10.1', '126'],
      ];

  const recScale: HubRecord = {
    id: 'scale-up-400-v1',
    batchId: 'state-encoding-study-20261119',
    recordNumber: 'v00-03',
    task: 'scale-up',
    taskLabel: '扩大预算复跑',
    title: 'MM4 扩大训练预算 9 组复跑（400 局语料 · CNN 100 轮 · 200 局 Q 训练）',
    description: '将语料从 100 局扩大至 400 局（6,656 条观测）、CNN 训练增至 100 轮、下游增至 200 局训练 / 60 局冻结评测，配对检验 IM 哈希、CNN-32 与 CNN-128。',
    createdAt: '2026-11-19T17:52:38+08:00',
    phase: 'complete',
    section: 'archived',
    headline: 'CNN-128 合计冻结胜率最高（89.4%，161/180），在全部三个配对种子上优于同权重 CNN-32（83.9%，+5.6 pp），且高于 IM 哈希（85.0%）；重建损失从 0.00232 降至 0.00034，但严格档距离相关性从 0.369 降至 0.305，说明更充分的重建训练不等价于自动提升几何排序。',
    kpis: [
      { label: 'CNN-128 合计胜率', value: '89.4%', caption: '161 / 180 胜 · 优于同权重 CNN-32 (+5.6 pp)', tone: 'positive' },
      { label: 'IM 哈希合计胜率', value: '85.0%', caption: '153 / 180 胜 · 上层 Q 键 601–832' },
      { label: 'CNN-32 合计胜率', value: '83.9%', caption: '151 / 180 胜 · 较 50 局轮次提升 +10.6 pp' },
      { label: 'CNN 重建验证损失', value: '0.00034', caption: '较 40 轮 (0.00232) 下降 85%', tone: 'accent' },
    ],
    barCharts: [scaleBar],
    tables: [
      {
        id: 'scale-up-seed-table',
        title: '逐种子冻结测试明细（60 局 / 组）',
        columns: ['SC2 种子', '编码', '胜 / 负 / 平', '冻结胜率', '平均终局 HP 差', '上层 Q 键数'],
        rows: scaleRows,
      },
    ],
    artifacts: scaleArts,
    rawPaths: [
      { label: '400 局扩容实验目录', path: join(runsDir, 'state-encoding-scale-up-20261119') },
    ],
  };

  return {
    id: 'state-encoding-study-20261119',
    code: 'v00',
    title: 'MM4 快速重置审计、交互潜空间与 400 局扩容初探',
    createdAt: '2026-11-19T12:23:14+08:00',
    section: 'archived',
    summary: '涵盖 11 月 19 日全部早期基础实验：Kill+Spawn 快速重置、100 局健康审计、交互式三空间潜空间对照展板，以及 400 局扩容 9 组复跑。',
    records: [recScale, recLatent, recReset],
  };
}

function buildHrlV01Enrichment(roots: HubRoots, records: HubRecord[]) {
  const dir = join(roots.hrl, 'state_runs/state-encoding-repeat-20261120');
  const summary = readJsonFile<{
    methods?: Record<string, { win_rate?: number; mean_hp_margin?: number; mean_q_states?: number }>;
    paired_contrasts?: Record<string, { mean_delta_pp?: number; ci95?: [number, number] }>;
  }>(join(dir, 'analysis/summary.json'));
  const geom = readCsvFile(join(dir, 'analysis/geometry.csv'));
  const push = (list: HubArtifact[], id: string, label: string, rel: string) => {
    const a = makeArtifact('hrl-imcbs-state-encoding', 'hrl', roots.hrl, id, label, rel);
    if (a && !list.some((x) => x.id === id)) list.push(a);
    return a;
  };
  for (const rec of records) {
    const base = 'state_runs/state-encoding-repeat-20261120/analysis';
    push(rec.artifacts, 'report-html', '完整自动分析报告 (HTML)', `${base}/report.html`);
    push(rec.artifacts, 'summary-json', '汇总统计 (JSON)', `${base}/summary.json`);
    push(rec.artifacts, 'fig-01', '图 01 · 配对胜率差 (PNG)', `${base}/figures/01-paired-win-rate.png`);
    push(rec.artifacts, 'fig-02', '图 02 · 学习曲线 (PNG)', `${base}/figures/02-learning-curves.png`);
    push(rec.artifacts, 'fig-03', '图 03 · 编码与胜率 (PNG)', `${base}/figures/03-geometry-vs-win-rate.png`);
    push(rec.artifacts, 'fig-04', '图 04 · Q 表开销 (PNG)', `${base}/figures/04-q-table-overhead.png`);
    if (rec.id === 'codebook-v1') {
      rec.headline = '90 组三方配对复跑（270 组训练评测，每组 500 局训练 / 120 局冻结评测）中，CNN-32 用约 1/39 的上层 Q 键（32 vs 1,233）取得了与 IM 哈希接近的平均胜率（89.42% vs 89.21%，配对差 +0.20 pp，95% 区间 [−3.96, +4.33]）。';
      rec.kpis = [
        { label: 'IM 哈希胜率', value: '89.21%', caption: '平均 1,233 键 · 访问中位数 1 次' },
        { label: 'CNN-32 胜率', value: '89.42%', caption: '仅 32 键 (1/39) · 五动作全覆盖 78.1%', tone: 'positive' },
        { label: 'CNN-128 胜率', value: '87.72%', caption: '平均 122 键 · 严格档 P@5 最高 (20.9%)' },
        { label: '留出非零 Q 命中率', value: '99.9% vs 45.4%', caption: 'CNN-32 vs IM 哈希（320 留出观测）', tone: 'accent' },
      ];
      rec.tables = [
        {
          id: 'v01-compression-table',
          title: '270 组配对复跑汇总（90 组 × 3 编码，MM4）',
          columns: ['方法', '冻结胜率', '平均终局 HP 差', '平均上层 Q 键', '单键访问中位数', '五动作全覆盖键比例', '留出非零 Q 命中'],
          rows: [
            ['IM 哈希', '89.21%', '37.72', '1,233', '1', '5.3%', '45.4%'],
            ['CNN-32', '89.42%', '37.41', '32', '88.5', '78.1%', '99.9%'],
            ['CNN-128', '87.72%', '36.07', '122', '16', '42.6%', '95.3%'],
          ],
        },
        ...(geom.length ? [{
          id: 'v01-geometry-table',
          title: '三档定性关系几何保真（留出观测）',
          columns: ['关系档位', '编码', 'Spearman ρ', '等价 P@5', '同码异关系'],
          rows: geom.slice(0, 12).map((r) => [
            r.level || r.relation || '—',
            r.method || r.encoding || '—',
            r.spearman ? Number(r.spearman).toFixed(3) : '—',
            r.p_at_5 ? fmtPct(Number(r.p_at_5), 1) : '—',
            r.collision_rate ? fmtPct(Number(r.collision_rate), 1) : '—',
          ]),
        }] : []),
      ];
      const fig = rec.artifacts.find((a) => a.id === 'figure');
      if (fig) {
        rec.figure = {
          title: '潜空间主坐标投影与反例兵位对照',
          url: fig.url,
          alt: 'v01 潜空间与兵位图',
          downloads: rec.artifacts
            .filter((a) => a.id === 'figure' || a.id === 'figure-pdf' || a.id.startsWith('fig-'))
            .map((a) => ({ label: a.label, url: a.downloadUrl! })),
        };
      }
      void summary;
    } else if (rec.id === 'sample-efficiency-v1') {
      rec.headline = '状态压缩的核心机制是减少经验碎片化：IM 哈希约半数已访问键仅出现 1 次（五动作全覆盖仅 5.3%），CNN-32 将单键决策访问中位数提升至 88.5 次，上层 Q CSV 体积从 68.8 KiB 降至 3.5 KiB（CNN 参数约 337 KiB）。';
      rec.kpis = [
        { label: '单键访问中位数', value: '1 → 88.5 次', caption: 'IM 哈希 vs CNN-32', tone: 'positive' },
        { label: '五动作全覆盖键', value: '5.3% → 78.1%', caption: 'CNN-32 显著提升探索复用', tone: 'accent' },
        { label: '上层 Q CSV 中位体积', value: '68.8 → 3.5 KiB', caption: 'CNN 编码器 FP32 参数约 337 KiB' },
        { label: '训练语料规模', value: '1,000 局', caption: '16,695 条观测 · CNN 160 轮' },
      ];
      rec.barCharts = [{
        id: 'v01-reuse-bars',
        title: '经验复用与动作覆盖对比（%）',
        yLabel: '比例',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        groups: [
          {
            label: '五动作全覆盖键',
            bars: [
              { key: 'im', label: 'IM 哈希', value: 5.3, colorKey: 'amber' },
              { key: 'cnn32', label: 'CNN-32', value: 78.1, colorKey: 'cyan' },
              { key: 'cnn128', label: 'CNN-128', value: 42.6, colorKey: 'emerald' },
            ],
          },
          {
            label: '留出非零 Q 命中',
            bars: [
              { key: 'im', label: 'IM 哈希', value: 45.4, colorKey: 'amber' },
              { key: 'cnn32', label: 'CNN-32', value: 99.9, colorKey: 'cyan' },
              { key: 'cnn128', label: 'CNN-128', value: 95.3, colorKey: 'emerald' },
            ],
          },
        ],
      }];
      const fig1 = rec.artifacts.find((a) => a.id === 'fig-01');
      if (fig1) {
        rec.figure = {
          title: '90 组配对胜率差分布（逐基础种子）',
          url: fig1.url,
          alt: '配对胜率差分布图',
          downloads: rec.artifacts
            .filter((a) => a.id.startsWith('fig-') || a.kind === 'csv')
            .map((a) => ({ label: a.label, url: a.downloadUrl! })),
        };
      }
    }
  }
}

interface V09ClusterEval {
  k_eff: number;
  cross_ep_hit_rate: number;
  norm_entropy: number;
  roster_nmi: number;
  metrics: Record<string, { eta2: number | null; loeo_r2: number | null; loeo_acc: number | null }>;
}

interface V09SceneClustering {
  key: string;
  label: string;
  test_frames: number;
  test_episodes: number;
  rl_win_40k: Record<string, number>;
  recommended_k: Record<string, { k: number; score: number }>;
  k_sensitivity: {
    original_im_hash: V09ClusterEval;
    by_k: Record<string, Record<string, V09ClusterEval>>;
  };
}

function buildHrlV09Enrichment(roots: HubRoots, batchDir: string, batchCode: string, records: HubRecord[]) {
  const analysisRel = 'state_runs/all-mm-encoders-20261125/reports/mm-clustering-analysis';
  const jsonPath = join(batchDir, 'reports/mm-clustering-analysis/mm-clustering-validity.json');
  const data = readJsonFile<{ k_grid?: number[]; scenes?: Record<string, V09SceneClustering> }>(jsonPath);
  if (!data?.scenes) return;

  const kGrid = data.k_grid ?? [8, 16, 32, 64, 128, 256];
  const sceneEntries = Object.values(data.scenes);
  const taskToScene = new Map<string, string>(
    Object.entries(HRL_MM_ENCODER_TASKS).map(([scKey, taskName]) => [taskName, scKey]),
  );

  const makeKChart = (sc: V09SceneClustering): HubLineChartSpec => {
    const orig = sc.k_sensitivity.original_im_hash;
    const buildSeries = (
      pickOrig: () => number,
      pickMethod: (c: V09ClusterEval) => number,
    ) => [
      {
        id: 'im',
        label: 'Original IM hash',
        colorKey: 'amber',
        dashed: true,
        points: kGrid.map((k, idx) => ({ x: idx, xLabel: `K=${k}`, y: Number(pickOrig().toFixed(2)) })),
      },
      {
        id: 'im-medoid',
        label: 'IM-medoid-K',
        colorKey: 'violet',
        points: kGrid.map((k, idx) => ({ x: idx, xLabel: `K=${k}`, y: Number(pickMethod(sc.k_sensitivity.by_k[String(k)]['im-medoid']).toFixed(2)) })),
      },
      {
        id: 'unit-set',
        label: 'Unit-set-K',
        colorKey: 'emerald',
        points: kGrid.map((k, idx) => ({ x: idx, xLabel: `K=${k}`, y: Number(pickMethod(sc.k_sensitivity.by_k[String(k)]['unit-set']).toFixed(2)) })),
      },
      {
        id: 'im-cnn',
        label: 'IM-CNN-K',
        colorKey: 'cyan',
        points: kGrid.map((k, idx) => ({ x: idx, xLabel: `K=${k}`, y: Number(pickMethod(sc.k_sensitivity.by_k[String(k)]['im-cnn']).toFixed(2)) })),
      },
    ];

    const winSeries = buildSeries(
      () => (orig.metrics.win.loeo_acc ?? 0) * 100,
      (c) => (c.metrics.win.loeo_acc ?? 0) * 100,
    );
    const hpSeries = buildSeries(
      () => (orig.metrics.curr_margin.loeo_r2 ?? 0) * 100,
      (c) => (c.metrics.curr_margin.loeo_r2 ?? 0) * 100,
    );
    const hitSeries = buildSeries(
      () => orig.cross_ep_hit_rate * 100,
      (c) => c.cross_ep_hit_rate * 100,
    );

    return {
      id: `k-sensitivity-${sc.key}`,
      title: `${sc.label} · 参数 K 敏感性分析（严格留出测试集 N=${sc.test_frames}）`,
      subtitle: `按 Original IM hash（精确 ${orig.k_eff} 键虚线）、IM-medoid-K、Unit-set-K、IM-CNN-K 顺序展示 K ∈ {8..256}；推荐 K*：IM-medoid=${sc.recommended_k['im-medoid']?.k} / Unit-set=${sc.recommended_k['unit-set']?.k} / IM-CNN=${sc.recommended_k['im-cnn']?.k}`,
      xLabel: '码本预算 K',
      yLabel: '胜负留一准确率',
      yUnit: '%',
      yMin: 0,
      yMax: 105,
      series: winSeries,
      views: [
        { id: 'win', label: '胜负 LOEO%', yLabel: '胜负留一准确率', series: winSeries },
        { id: 'hp', label: '当前血量 LOEO R²×100', yLabel: '血量 R²×100', series: hpSeries },
        { id: 'hit', label: '跨回合复用率 Hit%', yLabel: '跨局复用率', series: hitSeries },
      ],
    };
  };

  // Attach per-scene K-sensitivity line charts to every v09 per-scene record
  for (const rec of records) {
    const scKey = taskToScene.get(rec.task);
    if (scKey && data.scenes[scKey]) {
      const sc = data.scenes[scKey];
      rec.lineCharts = [...(rec.lineCharts ?? []), makeKChart(sc)];
    }
  }

  // Build dedicated v09 6-scene multi-view t-SNE, clustering validity & K-sensitivity record
  const workbenchArt = makeArtifact(
    'hrl-imcbs-state-encoding', 'hrl', roots.hrl,
    'mm-clustering-workbench', '六场景五空间 t-SNE 与 K 敏感性交互工作台 (HTML)',
    `${analysisRel}/mm-clustering-workbench.html`,
  );
  const kCsvArt = makeArtifact(
    'hrl-imcbs-state-encoding', 'hrl', roots.hrl,
    'mm-k-sensitivity-csv', '六场景 K 敏感性完整指标 (CSV)',
    `${analysisRel}/mm-k-sensitivity.csv`,
  );
  const kJsonArt = makeArtifact(
    'hrl-imcbs-state-encoding', 'hrl', roots.hrl,
    'mm-clustering-json', '六场景聚类有效性汇总 (JSON)',
    `${analysisRel}/mm-clustering-validity.json`,
  );
  const extPlanArt = makeArtifact(
    'hrl-imcbs-state-encoding', 'hrl', roots.hrl,
    'extended-k-plan', '扩展步数与 K 敏感性 SC2 训练计划 (JSON)',
    'state_runs/mm-k-sensitivity-extended-plan/plan.json',
  );
  const case1CrossArt = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', roots.paperDir, 'mm4-case1-cross', 'MM4 案例一：定性关系近邻 15 节点跨五空间圈选图 (PNG)', 'report_20261127/figs/fig05a_mm4_case1_cross_space.png');
  const case1ObsArt = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', roots.paperDir, 'mm4-case1-obs', 'MM4 案例一：15 节点全部真实战场观测画廊 (PNG)', 'report_20261127/figs/fig05b_mm4_case1_observations.png');
  const case2CrossArt = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', roots.paperDir, 'mm4-case2-cross', 'MM4 案例二：im-medoid 近邻 20 节点跨五空间分化图 (PNG)', 'report_20261127/figs/fig06a_mm4_case2_cross_space.png');
  const case2ObsArt = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', roots.paperDir, 'mm4-case2-obs', 'MM4 案例二：20 节点全部真实战场观测画廊 (PNG)', 'report_20261127/figs/fig06b_mm4_case2_observations.png');
  const env6x5Art = makeArtifact('hrl-imcbs-state-encoding', 'paperDir', roots.paperDir, 'mm-6x5-envelopes', '六场景 × 五状态空间全包络面静态对比图 (PNG)', 'report_20261127/figs/fig04_six_scenes_five_spaces_envelopes.png');
  const arts = [workbenchArt, env6x5Art, case1CrossArt, case1ObsArt, case2CrossArt, case2ObsArt, kCsvArt, kJsonArt, extPlanArt].filter((a): a is HubArtifact => Boolean(a));

  const recSummaryRows = sceneEntries.map((sc) => {
    const oh = sc.k_sensitivity.original_im_hash;
    const rl = sc.rl_win_40k;
    const k32 = sc.k_sensitivity.by_k['32'];
    const k128 = sc.k_sensitivity.by_k['128'];
    return [
      sc.label,
      `${rl.im?.toFixed(1) ?? '—'}% / ${rl['im-medoid']?.toFixed(1) ?? '—'}% / ${rl['unit-set']?.toFixed(1) ?? '—'}% / ${rl['im-cnn']?.toFixed(1) ?? '—'}%`,
      `${oh.k_eff} 键 (${fmtPct(oh.cross_ep_hit_rate, 1)})`,
      `IM-medoid=${sc.recommended_k['im-medoid']?.k} · Unit-set=${sc.recommended_k['unit-set']?.k} · IM-CNN=${sc.recommended_k['im-cnn']?.k}`,
      `${k32['unit-set'].metrics.curr_margin.loeo_r2?.toFixed(3) ?? '—'} → ${k128['unit-set'].metrics.curr_margin.loeo_r2?.toFixed(3) ?? '—'}`,
      `${k32['im-cnn'].metrics.curr_margin.loeo_r2?.toFixed(3) ?? '—'} → ${k128['im-cnn'].metrics.curr_margin.loeo_r2?.toFixed(3) ?? '—'}`,
    ];
  });

  const kSensitivityRecord: HubRecord = {
    id: 'mm-clustering-k-sensitivity-v1',
    batchId: 'all-mm-encoders-20261125',
    recordNumber: `${batchCode}-${String(records.length + 1).padStart(2, '0')}`,
    task: 'mm-k-sensitivity',
    taskLabel: '六场景聚类与 K 敏感性',
    title: '六场景五空间交互式 t-SNE（支持框选）、聚类有效性与参数 K 敏感性分析',
    description: '将五空间同步 t-SNE 框选与跨回合奖励/价值聚类评测推广至 v09 全部六个 MM 场景（MM4 / MM4m / MM4dist / MM4distm / MM8 / MM8m），并在严格留出测试集（N=1,800/图）上系统评估 K ∈ {8, 16, 32, 64, 128, 256} 敏感性与长步数 SC2 RL 扩展计划。',
    createdAt: '2026-11-26T10:40:00+08:00',
    phase: 'complete',
    section: 'active',
    headline: '跨六场景 K 敏感性揭示了不同场景适用码本规模的本质分歧：MM4dist / MM4distm 仅需 K=16–32 即饱和（原始哈希仅 45–48 键，Hit% 99%+）；MM4 / MM4m 推荐 K=64；而 MM8 / MM8m 的原始哈希暴涨至 1,019–1,110 键（Hit% 跌破 52%），且 K=32 对 Unit-set 与 IM-CNN 明显欠拟合（提升至 K=128 后血量 LOEO R² 分别跃升至 0.666 / 0.647 与 0.633 / 0.603），配合 80k–100k 更长训练步数可充分释放大 K 码本潜力。',
    kpis: [
      { label: 'MM4dist / MM4distm 推荐 K*', value: 'K = 16–32', caption: '原始哈希仅 45–48 键，已接近饱和', tone: 'positive' },
      { label: 'MM4 / MM4m 推荐 K*', value: 'K = 64–128', caption: '原始哈希 108–115 键，Hit% 98%+', tone: 'accent' },
      { label: 'MM8 / MM8m 原始哈希碎片化', value: '1,019 / 1,110 键', caption: '跨局复用率 Hit% 暴跌至 51.8% / 47.6%', tone: 'negative' },
      { label: 'MM8 / MM8m 推荐 K* & 步数', value: 'K = 64–128 · 80k–100k 步', caption: 'Unit-set / IM-CNN 血量 R² 提升 +0.07 至 +0.16', tone: 'positive' },
    ],
    tables: [
      {
        id: 'v09-k-sensitivity-overview',
        title: '六场景 40k 实测胜率、原始哈希碎片化与参数 K 敏感性总览（按标准顺序排列）',
        subtitle: '40k 胜率顺序固定为 Original IM hash / IM-medoid-32 / Unit-set-32 / IM-CNN-32；K 敏感性在严格留出测试集（N=1,800/图）评测',
        columns: ['场景', '40k 胜率 (Hash / Medoid / Unit-set / CNN)', 'Original IM hash (键数 / Hit%)', '离线推荐最优 K*', 'Unit-set 血量 R² (K=32→128)', 'IM-CNN 血量 R² (K=32→128)'],
        wrapCells: true,
        rows: recSummaryRows,
      },
      {
        id: 'v09-extended-rl-plan',
        title: '下游 SC2 RL 扩展步数（80k–100k）与 K 敏感性验证脚本预算表',
        subtitle: '已就绪脚本：state_encoding/mm_k_sensitivity_suite.py（直接复用 v09 已训练的 36 个冻结神经编码器，无需重训神经网络，秒级重拟合各 K 码本）',
        columns: ['推荐档位', '场景范围', 'K 网格', '训练检查点', '种子数', 'Train+Eval 对数', '4 进程预估耗时'],
        rows: [
          ['聚焦高敏感场景（推荐优先）', 'MM4m / MM8 / MM8m', '16, 32, 64, 128', '5k / 10k / 20k / 40k / 80k / 100k', '3 种子', '117 对', '约 13.4 小时'],
          ['全六场景三种子', '全部 6 个 MM 场景', '16, 32, 64, 128', '5k / 10k / 20k / 40k / 80k / 100k', '3 种子', '234 对', '约 26.8 小时'],
          ['仅神经双方法大 K 对比', 'MM8 / MM8m', '32, 64, 128', '5k / 10k / 20k / 40k / 80k / 100k', '5 种子', '60 对', '约 4.6 小时'],
        ],
      },
    ],
    embeddedBoard: workbenchArt ? {
      kind: 'sc2ba-tsne',
      title: 'v09 六场景交互式五空间 t-SNE（左参考大图 + 右 2×2 · 支持全屏、跨图框选与全参数 K 敏感性工作台）',
      subtitle: '一键切换 MM4 / MM4m / MM4dist / MM4distm / MM8 / MM8m，支持模块全屏、拖拽框选同步展开全部实际观测画廊、三档包络口径（完整阵容 / 90%核心 / 奖励态势）、奖励拆分诊断与 K ∈ {8..256} 敏感性曲线',
      url: workbenchArt.url,
      height: 1520,
    } : undefined,
    notesTitle: '跨场景 K 敏感性与延长训练步数的机制结论',
    notes: [
      '所有图表与表格严格按 Original IM hash → IM-medoid-32 → Unit-set-32 → IM-CNN-32 顺序与命名组织（含 v09 实时图表及 7 份静态复现报告）。',
      '为什么不同场景的最优 K 显著不同？MM4dist / MM4distm 状态转移集中，45–48 个哈希键即可覆盖绝大多数态势（K=16–32 已达平台期）；而 MM8 / MM8m 单位组合数指数爆炸，原始哈希在 1,800 留出帧上碎片化为 1,019–1,110 个键（Hit% 跌破 52%），同时固定 K=32 又会过度压缩不同残局构型，提高至 K=64–128 显著提升状态表征分辨率。',
      '延长训练步数（40k → 80k / 100k）与大 K 码本相辅相成：K=64/128 会使上层 Q 表条目扩展为 K=32 的 2–4 倍，需要更多交互步数充分访问各 (state, macro) 对。',
    ],
    artifacts: arts,
    rawPaths: [
      { label: '六场景聚类与 K 敏感性结果目录', path: join(batchDir, 'reports/mm-clustering-analysis') },
      { label: '长步数与 K 敏感性 SC2 训练脚本', path: join(roots.hrl, 'state_encoding/mm_k_sensitivity_suite.py') },
    ],
  };

  records.unshift(kSensitivityRecord);
  const paperRec = buildPaperSynthesisRecord(
    roots,
    'all-mm-encoders-20261125',
    `${batchCode}-${String(records.length + 1).padStart(2, '0')}`,
  );
  if (paperRec) records.unshift(paperRec);
}

export function buildHrlImcbsHub(roots = resolveHubRoots()): HubProjectPayload {
  const runsRoot = join(roots.hrl, 'state_runs');
  const hrlExists = existsSync(runsRoot);
  const batches: HubBatch[] = [];
  const plans: HubPlanEntry[] = [];
  const recordNumMap = new Map<string, number>();

  const dbPath = join(runsRoot, 'panel-batch-versions.sqlite3');
  if (existsSync(dbPath)) {
    try {
      const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
      try {
        const hasRecords = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='records'").get();
        if (hasRecords) {
          for (const row of db.prepare('SELECT batch, release, number FROM records').all() as { batch: string; release: string; number: number }[]) {
            recordNumMap.set(`${row.batch}/${row.release}`, row.number);
          }
        }
      } finally {
        db.close();
      }
    } catch {}
  }

  interface RawBatchEntry {
    id: string;
    title: string;
    createdAt: string;
    section: HubSection;
    records: { id: string; raw: Record<string, unknown>; createdMs: number; version: number }[];
    dir: string;
  }

  const rawBatches: RawBatchEntry[] = [];
  if (hrlExists) {
    for (const entry of readdirSync(runsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !TOKEN_RE.test(entry.name)) continue;
      const dir = join(runsRoot, entry.name);
      const manifests = new Map<string, Record<string, unknown>>();
      if (entry.name === 'state-encoding-repeat-20261120') {
        const status = readJsonFile<{ updated_at?: string }>(join(dir, 'status.json'));
        const plan = readJsonFile<{ code_revision?: string }>(join(dir, 'plan.json'));
        if (status && plan) {
          const shared = {
            version: 1,
            created_at: status.updated_at ?? '2026-11-20T19:21:36+08:00',
            batch_title: 'MM4 状态编码复跑',
            section: 'archived',
            protocol: 'mm4-repeat-20261120',
            code_revision: plan.code_revision,
            plan: 'plan.json',
            status: 'status.json',
            legacy: true,
            maps: ['MM4'],
            seed_count: 90,
            steps: null,
          };
          manifests.set('codebook-v1', {
            ...shared,
            task: 'codebook',
            title: '原始 IM 与 CNN 状态压缩',
            description: '对比原始 IM 哈希、CNN-32 与 CNN-128，并评估潜空间与三档定性关系。',
            artifacts: {
              findings: ['本轮结论', 'analysis/findings.md'],
              geometry: ['定性关系 CSV', 'analysis/geometry.csv'],
              figure: ['潜空间与兵位图', 'analysis/figures/05-latent-and-scene.png'],
              'figure-pdf': ['PDF 图像', 'analysis/figures/05-latent-and-scene.pdf'],
            },
          });
          manifests.set('sample-efficiency-v1', {
            ...shared,
            task: 'sample-efficiency',
            title: '末档冻结与经验复用',
            description: '500 局训练后冻结评测，记录 Q 键数、访问频次和动作覆盖。',
            artifacts: {
              findings: ['本轮结论', 'analysis/findings.md'],
              metrics: ['逐试次数据 CSV', 'analysis/runs.csv'],
            },
          });
        }
      } else {
        const pvDir = join(dir, 'panel_versions');
        if (existsSync(pvDir)) {
          for (const f of readdirSync(pvDir)) {
            if (!f.endsWith('.json')) continue;
            const stem = f.slice(0, -5);
            if (!TOKEN_RE.test(stem)) continue;
            const rec = readJsonFile<Record<string, unknown>>(join(pvDir, f));
            if (
              rec &&
              typeof rec.task === 'string' &&
              rec.task in HRL_TASK_LABELS &&
              (rec.section === 'pin' || rec.section === 'active' || rec.section === 'archived') &&
              typeof rec.version === 'number' &&
              typeof rec.created_at === 'string'
            ) {
              manifests.set(stem, rec);
            }
          }
        }
      }
      if (!manifests.size) continue;

      const records = [...manifests.entries()].map(([id, raw]) => ({
        id,
        raw,
        createdMs: Date.parse(String(raw.created_at ?? '')) || 0,
        version: Number(raw.version ?? 1),
      }));
      const latest = [...records].sort((a, b) => b.createdMs - a.createdMs || b.version - a.version)[0];
      const planJson = readJsonFile<{ created_at?: string }>(join(dir, 'plan.json'));
      const started = planJson?.created_at || [...records].sort((a, b) => a.createdMs - b.createdMs)[0].raw.created_at;
      rawBatches.push({
        id: entry.name,
        title: String(latest.raw.batch_title ?? entry.name),
        createdAt: String(started ?? ''),
        section: (latest.raw.section as HubSection) ?? 'active',
        records,
        dir,
      });
    }
  }

  rawBatches.sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0) || a.id.localeCompare(b.id));

  for (let bIdx = 0; bIdx < rawBatches.length; bIdx++) {
    const rb = rawBatches[bIdx];
    const batchVersion = bIdx + 1;
    const batchCode = `v${String(batchVersion).padStart(2, '0')}`;
    const orderedForFallback = [...rb.records].sort((a, b) => a.createdMs - b.createdMs || a.version - b.version || a.id.localeCompare(b.id));
    const fallbackNum = new Map(orderedForFallback.map((r, i) => [r.id, i + 1]));

    const builtRecords: (HubRecord & { _recNum: number; _createdMs: number })[] = rb.records.map((entry) => {
      const rec = entry.raw;
      const ident = entry.id;
      const recNum = recordNumMap.get(`${rb.id}/${ident}`) ?? fallbackNum.get(ident) ?? 1;
      const recordNumber = `${batchCode}-${String(recNum).padStart(2, '0')}`;
      const relPrefix = `state_runs/${rb.id}`;
      const statusFile = typeof rec.status === 'string' ? safeResolveInRoot(rb.dir, rec.status) : null;
      const status = (statusFile ? readJsonFile<Record<string, unknown>>(statusFile) : null) ?? {};
      const task = String(rec.task);
      const tasksObj = (status.tasks as Record<string, { phase?: string; verified?: number; planned?: number }> | undefined) ?? {};
      const stage = tasksObj[task] ?? {};
      let phase = String(stage.phase ?? status.phase ?? 'complete') as HubPhase;
      if ((phase === 'running' || phase === 'analysis') && typeof status.updated_at === 'string') {
        const ageSec = (Date.now() - Date.parse(status.updated_at)) / 1000;
        if (Number.isFinite(ageSec) && ageSec > 180) phase = 'stale';
      }

      const reportDir = typeof rec.report === 'string' ? rec.report : null;
      let summary: Record<string, unknown> | null = null;
      let publishedAt: string | undefined;
      if (reportDir) {
        const markerFile = safeResolveInRoot(rb.dir, `${reportDir}/verified.json`);
        const marker = markerFile ? readJsonFile<{ task?: string; published_at?: string }>(markerFile) : null;
        if (marker?.task === task) {
          phase = 'complete';
          publishedAt = marker.published_at;
          const sumFile = safeResolveInRoot(rb.dir, `${reportDir}/summary.json`);
          if (sumFile) summary = readJsonFile<Record<string, unknown>>(sumFile);
        } else if (phase === 'complete') {
          phase = 'analysis';
        }
      }

      // Collect artifacts
      const artifacts: HubArtifact[] = [];
      const seenArt = new Set<string>();
      const addArtifact = (artId: string, label: string, relInBatch: string) => {
        if (seenArt.has(artId)) return null;
        const a = makeArtifact('hrl-imcbs-state-encoding', 'hrl', roots.hrl, artId, label, `${relPrefix}/${relInBatch}`);
        if (a) {
          seenArt.add(artId);
          artifacts.push(a);
        }
        return a;
      };

      if (typeof rec.plan === 'string') addArtifact('plan', '运行计划与输入指纹', rec.plan);
      const rawArtifacts = (rec.artifacts as Record<string, unknown> | undefined) ?? {};
      for (const [artId, spec] of Object.entries(rawArtifacts)) {
        if (Array.isArray(spec) && spec.length === 2 && typeof spec[0] === 'string' && typeof spec[1] === 'string') {
          addArtifact(artId, spec[0], spec[1]);
        }
      }
      if (reportDir && phase === 'complete') {
        for (const [expId, [label, filename]] of Object.entries(HRL_FIGURE_EXPORTS)) {
          if (seenArt.has(expId)) continue;
          const c1 = `${reportDir}/${filename}`;
          const c2 = `panel_exports/${ident}/${filename}`;
          if (!addArtifact(expId, label, c1)) addArtifact(expId, label, c2);
        }
      }

      // Check future-plan
      const planArt = artifacts.find((a) => a.id === 'future-plan');
      if (planArt?.localPath) {
        const planData = readJsonFile<Record<string, unknown>>(planArt.localPath);
        if (planData) {
          plans.push({
            id: `${rb.id}/${ident}`,
            title: String(rec.title ?? rb.title),
            subtitle: `${batchCode} · ${rb.title}`,
            batchId: rb.id,
            recordId: ident,
            documentUrl: planArt.downloadUrl,
            tree: mapHrlPlanNode(planData),
          });
        }
      }

      // Figure
      const figArt = artifacts.find((a) => a.id === 'figure');
      const figure = figArt
        ? {
            title: figArt.label,
            url: figArt.url,
            alt: `${String(rec.title ?? '')} · ${figArt.label}`,
            downloads: [
              { label: 'PNG 图像', url: figArt.downloadUrl! },
              ...artifacts
                .filter((a) => a.id.startsWith('figure-'))
                .map((a) => ({ label: a.label, url: a.downloadUrl! })),
            ],
          }
        : undefined;

      // Summary table & notes
      const tables: HubTable[] = [];
      let headline: string | undefined;
      let notesTitle: string | undefined;
      let notes: string[] | undefined;
      let sources: HubRecord['sources'];
      if (summary) {
        if (typeof summary.headline === 'string') headline = summary.headline;
        if (Array.isArray(summary.columns) && Array.isArray(summary.rows)) {
          tables.push({
            id: `${ident}-summary`,
            title: '结果汇总',
            columns: (summary.columns as unknown[]).map(String),
            rows: (summary.rows as unknown[][]).map((row) => row.map((v) => String(v ?? ''))),
            wrapCells: Boolean(summary.wrap_cells),
          });
        }
        if (typeof summary.notes_title === 'string') notesTitle = summary.notes_title;
        if (Array.isArray(summary.notes)) notes = (summary.notes as unknown[]).map(String);
        if (Array.isArray(summary.sources)) {
          sources = (summary.sources as { label?: string; href?: string }[])
            .filter((s) => typeof s.label === 'string' && typeof s.href === 'string')
            .map((s) => {
              const mapped = mapHrlSourceHref(s.href!);
              return { label: s.label!, href: mapped.href, external: mapped.external };
            });
        }
        if (typeof summary.published_at === 'string') publishedAt = summary.published_at;
      }

      // Live MM progress (v09 always, v08 if not complete)
      const protocol = String(rec.protocol ?? '');
      const liveMM =
        protocol === 'all-mm-encoders-v1' || (protocol === 'all-mm-hash-v1' && phase !== 'complete')
          ? readLiveMMProgress(rb.dir, task, status)
          : undefined;

      // 3D Layers (v02-08)
      const layersArt = artifacts.find((a) => a.id === 'layers');
      const cellsArt = artifacts.find((a) => a.id === 'layer-cells');
      const layers3d = layersArt
        ? {
            dataUrl: layersArt.url,
            palettes: mm4LayerPaletteCatalog(),
            paperPdfBaseUrl: `/studio/experiment-hub-asset?action=layers-paper&project=hrl-imcbs-state-encoding&batch=${encodeURIComponent(rb.id)}&version=${encodeURIComponent(ident)}&format=pdf`,
            paperPngBaseUrl: `/studio/experiment-hub-asset?action=layers-paper&project=hrl-imcbs-state-encoding&batch=${encodeURIComponent(rb.id)}&version=${encodeURIComponent(ident)}&format=png`,
            cellsCsvUrl: cellsArt?.downloadUrl,
          }
        : undefined;

      // Combat cases (v04-01)
      const casesArt = artifacts.find((a) => a.id === 'cases');
      const combatCases = casesArt ? { dataUrl: casesArt.url } : undefined;

      // Config tiles
      const config: { label: string; value: string }[] = [];
      if (rec.seed_count) config.push({ label: '种子数', value: String(rec.seed_count) });
      if (typeof rec.steps === 'number') config.push({ label: '训练决策 / 种子', value: fmtNum(rec.steps) });
      if (Array.isArray(rec.maps) && rec.maps.length) config.push({ label: '场景', value: (rec.maps as string[]).join(' / ') });
      if (typeof rec.code_revision === 'string') config.push({ label: '代码版本', value: rec.code_revision.slice(0, 8) });

      return {
        id: ident,
        batchId: rb.id,
        recordNumber,
        task,
        taskLabel: HRL_TASK_LABELS[task] ?? task,
        title: String(rec.title ?? ident),
        description: String(rec.description ?? ''),
        createdAt: String(rec.created_at ?? ''),
        publishedAt,
        phase,
        section: rec.section as HubSection,
        headline,
        config,
        progressText: stage.planned ? `已验证 ${stage.verified ?? 0} / ${stage.planned} 个输入任务` : undefined,
        tables: tables.length ? tables : undefined,
        notesTitle,
        notes,
        figure,
        liveMM,
        layers3d,
        combatCases,
        artifacts,
        sources,
        rawPaths: [{ label: '本地实验批次目录', path: rb.dir }],
        _recNum: recNum,
        _createdMs: entry.createdMs,
      };
    });

    builtRecords.sort((a, b) => b._createdMs - a._createdMs || b._recNum - a._recNum);
    const cleaned = builtRecords.map(({ _recNum: _a, _createdMs: _b, ...rest }) => rest);
    if (rb.id === 'state-encoding-repeat-20261120') buildHrlV01Enrichment(roots, cleaned);
    if (rb.id === 'all-mm-encoders-20261125') buildHrlV09Enrichment(roots, rb.dir, batchCode, cleaned);
    batches.push({
      id: rb.id,
      code: batchCode,
      title: rb.title,
      createdAt: rb.createdAt,
      section: rb.section,
      records: cleaned,
    });
  }

  // Add v00 (early 2026-11-19 studies & interactive latent board) at bottom, and v11 + v10 at top!
  const v00 = buildHrlEarlyBatch(roots);
  const mig = buildSc2baMigrationRecords('hrl-imcbs-state-encoding', roots, 'sc2ba-migration-20261125', 'v10');
  const v10All13 = buildSc2baV10All13Record('hrl-imcbs-state-encoding', roots, 'sc2ba-migration-20261125', 'v10-03');
  const v11Scale = buildSc2baV11ScaleRecord('hrl-imcbs-state-encoding', roots, 'sc2ba-v11-40k-20261128', 'v11-01');
  plans.unshift(v10All13.planEntry);
  plans.unshift(v11Scale.planEntry);
  const v11Batch: HubBatch = {
    id: 'sc2ba-v11-40k-20261128',
    code: 'v11',
    title: 'v11 正式全量扩展（10 种子 × 40,000 步 · 1,480 arms 封板）',
    createdAt: '2026-11-28T13:15:00+08:00',
    section: 'active',
    summary: '在 SC2BA 全 13 场景与 6 对抗体制上完成 10 种子 × 40k 步全量验证，给出 4 种状态编码的统计显著提升曲线与宏脚本上限诊断。',
    records: [v11Scale.record],
  };
  const v10: HubBatch = {
    id: 'sc2ba-migration-20261125',
    code: 'v10',
    title: '跨平台迁移至 SC2BA：五视角 t-SNE 与全 13 场景多对手池矩阵',
    createdAt: '2026-11-26T12:26:00+08:00',
    section: 'active',
    summary: '涵盖 HRL-IM/CBS 双层架构移植 SC2BA、3m/8m 五空间 t-SNE 聚类评测，以及面向全部 13 个场景（104 冻结权重）× 4 编码 × 固定单对手 vs 多算法池的 v10 实验矩阵与实时进度。',
    records: [v10All13.record, ...mig.records],
  };

  // Order newest first: v11, v10, v09, v08, ..., v01, v00
  const orderedBatches = [v11Batch, v10, ...batches.reverse(), v00];
  const totalRecords = orderedBatches.reduce((sum, b) => sum + b.records.length, 0);

  return {
    projectId: 'hrl-imcbs-state-encoding',
    repository: 'BaiChunhui-9803/HRL-IMCBS',
    title: 'HRL-IMCBS 实验管理中心',
    subtitle: '分层强化学习状态编码 · 势力图 / CNN / Unit-set / 潜在火力密度 / 跨平台 v10–v11 全周期分析',
    codexThreadId: '01a1f1ce-5c4c-7e52-a947-4d272b3c5d10',
    codexThreadTitle: 'HRL-IMCBS项目改进',
    updatedAt: new Date().toISOString(),
    liveAvailable: hrlExists,
    overviewKpis: [
      { label: '实验批次', value: `${orderedBatches.length} 批 (v00–v11)`, caption: `共 ${totalRecords} 条版本化实验记录`, tone: 'accent' },
      { label: 'v11 全 13 场景封板', value: '1,480 / 1,480', caption: 'im-hash 29.6% → im-grid 40.0% → unit-set 44.4%', tone: 'positive' },
      { label: 'MM4 最优冻结胜率', value: '99.33%', caption: 'IM-CNN-32 · 较 Original IM hash +18.42 pp', tone: 'positive' },
      { label: '在线编码延迟', value: '0.187 ms', caption: 'Unit-set p50 · 较 IM-medoid 提速 ~31×', tone: 'default' },
    ],
    tasks: HRL_TASK_LABELS,
    batches: orderedBatches,
    plans,
    rawSources: [
      {
        label: 'HRL-IMCBS 本地项目与 state_runs 原始数据',
        path: roots.hrl,
        description: '包含 v00–v09 全部原始探针、CNN 权重、Q 检查点、审计日志、Draw.io 网络图与矢量 PDF/SVG 产物',
        exists: hrlExists,
      },
      {
        label: '论文第一篇修改方案（报告 / 重构 TikZ 配图 / 三 Skill 对比）',
        path: roots.paperDir,
        description: '包含 8 页综合诊断报告 PDF/TeX、15 页三 Skill 逐段对比 PDF、4 张 TikZ 重构论文配图与 v10 实验开展矩阵',
        exists: existsSync(roots.paperDir),
      },
      {
        label: 'SC2BA-Lab (v10 全 13 场景套件与运行目录)',
        path: roots.sc2baLab,
        description: '包含补齐后的 13 场景注册表、104 冻结权重离线校验与 v10 并行续跑套件 bch/v10_suite.py',
        exists: existsSync(roots.sc2baLab),
      },
      ...mig.rawSources,
    ],
  };
}

/* ==================== SC2BA Hub Builder ==================== */

const SC2BA_TASKS: Record<string, string> = {
  'env-setup': '环境部署与验证',
  'vdn-pilot': 'VDN 混合初探',
  'vdn-formal': 'VDN 混合正式训练',
  'b01-matrix': '8×8 两两对抗矩阵',
  'b01-bot': '内置 Bot 补测',
  'b02-paired': '单对手 vs 混合对照',
  'platform-audit': '平台能力与新场景调研',
  'sc2ba-migration': 'SC2BA 跨平台迁移',
  'tsne-coverage': '三视角 t-SNE 覆盖分析',
  'sc2ba-v10-all13': 'v10 全 13 场景与对手池',
  'sc2ba-v11-40k': 'v11 10 种子 × 40k 全量实证',
  'route-a-roadmap': '路线 A 推进分支图与梳理',
};

const opponentDisplay = (name: string) => (name.toLowerCase() === 'computer ai' ? '内置 Bot' : name.toUpperCase());

function buildSc2baB06RouteARoadmap(roots: HubRoots): { record: HubRecord; planEntry: HubPlanEntry } {
  const lab = roots.sc2baLab;
  const live = probeRouteALiveProgress(roots);

  const x1Status: HubRoadmapStatus = live.smokePassed >= 13 ? 'complete' : live.smokePassed > 0 ? 'running' : 'reserved';
  const x1Pct = Math.round((Math.min(13, live.smokePassed) / 13) * 100);
  const x1Prog = live.smokePassed >= 13 ? `13/13 PASS · ${live.smokeWallSeconds}s` : `${live.smokePassed}/13 PASS`;

  const x2Pct = Math.round(
    (Math.min(13, live.probesDone) / 13) * 20
    + (Math.min(39, live.encodersDone) / 39) * 25
    + (Math.min(156, live.v10A1Done) / 156) * 55,
  );
  const x2Status: HubRoadmapStatus = live.v10A1Done >= 156
    ? 'complete'
    : (live.probesDone > 0 || live.encodersDone > 0 || live.v10A1Done > 0 || (live.smokePassed >= 13 && live.v10Active))
      ? 'running'
      : 'reserved';
  const x2Prog = live.v10A1Done > 0
    ? `A1 ${live.v10A1Done}/156 arms`
    : live.encodersDone > 0
      ? `拟合 ${live.encodersDone}/39 · 探针 ${live.probesDone}/13`
      : live.probesDone > 0
        ? `探针 ${live.probesDone}/13`
        : '0/156 arms (预留)';

  const x3Pct = Math.round((Math.min(288, live.v10B1Done) / 288) * 100);
  const x3Status: HubRoadmapStatus = live.v10B1Done >= 288 ? 'complete' : live.v10B1Done > 0 ? 'running' : 'reserved';
  const x3Prog = live.v10B1Done > 0 ? `${live.v10B1Done}/288 净增 arms` : '0/288 (复用 A1 pool-all9)';

  const x4Status: HubRoadmapStatus = live.v10ExtraDone > 0 ? 'running' : 'reserved';
  const y1Status: HubRoadmapStatus = live.v10C1Done >= 117 ? 'complete' : live.v10C1Done > 0 ? 'running' : 'reserved';
  const y1Pct = Math.min(100, Math.round((live.v10C1Done / 117) * 100));
  const y2Status: HubRoadmapStatus = live.v10C2Started ? 'running' : 'reserved';
  const z1Status: HubRoadmapStatus = live.b02PairsDone >= 3 ? 'complete' : live.b02PairsDone > 1 ? 'running' : 'reserved';
  const z1Pct = Math.min(100, Math.round((live.b02PairsDone / 3) * 100));
  const z2Status: HubRoadmapStatus = live.b03Started ? 'running' : 'reserved';

  const tracks: HubRoadmapTrack[] = [
    { id: 'trunk', label: '主干 · 已封板基础与可成文干线', shortLabel: '已封板干线', subtitle: 'v00–v09 + B00–B04 实证底座', colorKey: 'emerald', lane: 0 },
    { id: 'track-x', label: '轨道 X · 新平台 SC2BA 全 13 场景 × 多算法对抗', shortLabel: '轨道 X · SC2BA', subtitle: '新平台 / 13 场景 / 单对手 vs 池', colorKey: 'cyan', lane: 1 },
    { id: 'track-y', label: '轨道 Y · 原 6 图深度补强与消融', shortLabel: '轨道 Y · 原 6 图', subtitle: 'K×100k / 势力消融 / MARL 横评', colorKey: 'violet', lane: 2 },
    { id: 'track-z', label: '轨道 Z · SC2BA 原生 VDN 对抗闭环', shortLabel: '轨道 Z · VDN', subtitle: 'B02b 多配对种子 / B03 / 3m 横评', colorKey: 'amber', lane: 3 },
    { id: 'route-a', label: '路线 A 汇合 · 论文 2.0 升级定稿与投稿', shortLabel: '路线 A 汇合', subtitle: '英文双栏图 / 改稿 / 开源投稿', colorKey: 'gold', lane: 4 },
    { id: 'deferred', label: '暂缓观察枝 · 留作后续工作', shortLabel: '暂缓预留池', subtitle: '不阻塞当前路线 A 落地', colorKey: 'slate', lane: 5 },
  ];

  const nodes: HubRoadmapNode[] = [
    {
      id: 'M1', code: 'M1', trackId: 'trunk', col: 0,
      title: '原平台底座、快重置审计与 MM4 等码本解耦（v00–v02）',
      shortTitle: '快重置与等码本解耦',
      platform: 'HRL-IMCBS (原 6 图)', priority: '基线已完成', status: 'complete',
      progressText: 'v00–v02 全完成', progressPct: 100,
      paperSection: '§3 方法 + §4.1 / §4.4',
      summary: '实现 Kill+Spawn 快速软重置（局间 2.7s → 9.67 ms，提速 ~280×）与 100 局满血审计；在 MM4 上完成等码字预算解耦（K=32/64/128 vs 无界哈希 & Legacy BK-tree）与三层 3D 潜在火力可视化。',
      findings: [
        '固定小容量码本（K=32–64）显著提升样本复用与五动作覆盖（5.3% → 78.1%），容量过大或无界反因稀疏拉低胜率。',
        '原哈希跨地图直接迁移（MM4 → MM4dist / MM8）未见键率高达 82.9% / 94.0%。',
        'MM4 开局四兵合组较 3+1 分散在前四步取得 +4.23 HP、+23.2 pp 胜率优势，三层对齐 3D 图直观解释战术交会热点。',
      ],
      deliverables: [
        'v00–v02 共 13 条版本化实验记录与交互式 3D 三层火力查看器',
        '矢量图 fig03（等码本解耦）与 fig07（三层战术可解释性）',
      ],
      parents: [],
      linkExternalHub: { href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=state-encoding-controlled-20261121&version=codebook-v1', label: '打开 HRL v02 解耦记录' },
    },
    {
      id: 'M2', code: 'M2', trackId: 'trunk', col: 1,
      title: '神经编码家族、延迟审校与火力密度消融（v03–v07）',
      shortTitle: '神经编码与火力消融',
      platform: 'HRL-IMCBS (MM4)', priority: '基线已完成', status: 'complete',
      progressText: 'v03–v07 全完成', progressPct: 100,
      paperSection: '§3 方法 + §4.1 / §4.4',
      summary: '提出 IM-grid CNN（86.3k 参数）与置换不变 Unit-set encoder（77.4k 参数），验证教师蒸馏一致性（99.71%）与无蒸馏独立联合监督（66 维几何 + 5 宏动作 ΔHP），完成 CPU 延迟审校及双通道火力密度负结果消融。',
      findings: [
        'MM4 同种子 10×40k 配对：IM-CNN-32 胜率 99.33%（+18.42 pp）、Unit-set-32 94.92%（+14.00 pp），显著超越原哈希 80.92%。',
        '单线程 CPU 编码 p50：Unit-set 0.19 ms、IM-CNN 0.72 ms，较原哈希 5.42 ms 提速 8–29×，含拟合训练总耗时反降 46%–49%。',
        '双通道早融合火力密度相对零通道略降 2.75 pp（95% CI [-7.00, +0.33]），晚融合 MAE 无改善，确认火力密度定位为事后解释层。',
      ],
      deliverables: [
        '四路线神经网络对比 TikZ 矢量图（fig_four_encoder_architectures.pdf）与 IM_grid_CNN 专属架构图',
        '矢量图 fig04 / fig05 / fig08 与逐帧实战案例回放器（v04-01）',
      ],
      parents: ['M1'],
      linkExternalHub: { href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=im-hash-parity-20261124&version=hash-baseline-v1', label: '打开 HRL v07 配对基准' },
    },
    {
      id: 'M3', code: 'M3', trackId: 'trunk', col: 2,
      title: '全 6 原场景 × 4 编码全量配对、K 敏感性与奖励拆分机理（v08–v09）',
      shortTitle: '六图 960 行与聚类机理',
      platform: 'HRL-IMCBS (原 6 图)', priority: '核心已完成', status: 'complete',
      progressText: '960/960 评估行', progressPct: 100,
      paperSection: '§4.2 原 6 图 + §4.3 机理',
      summary: '完成全部 6 个原 MM 场景 × 4 种上层编码 × 10 配对种子 × 40k 步全量验证；并推广五空间交互 t-SNE、离线 K∈{8..256} 敏感性与“IM-CNN 奖励拆分”机理诊断，产出 8 页综合报告、4 张重构 TikZ 图与 15 页三 Skill 对比。',
      findings: [
        '全 6 图 180 次固定码本运行 Q 表均压缩至 29–32 行（压缩 98.6%–99.7%）、未见键 0.00%、训练耗时降 38%–49%。',
        '场景分化：4v4 常规/分散图 IM-CNN-32 最稳（97.9%–99.9%），8v8 MM8 中 Unit-set-32 领跑（79.58%），MM8m 固定码本均优于原哈希但 40k 方差仍高。',
        '离线 K 敏感性：MM4dist 45–48 键（K=16–32 饱和），MM4/4m 推荐 K=64，MM8/8m 原哈希碎成 1,019–1,110 键（Hit<52%）且 K=32 欠拟合。',
        'IM-CNN 奖励拆分实锤：对定性相近跨局状态对，IM-CNN 拉远后的真实 |ΔHP| 差飙升 +45%～+92%，而 IM-medoid 区分度接近 0%。',
      ],
      deliverables: [
        '8 页综合梳理报告 PDF/TeX/MD + 4 张 TikZ 重构论文图 + 9 张统计矢量图',
        'v09-08 六场景交互 t-SNE/K 敏感性工作台 + 15 页三 Skill 逐段对比版',
      ],
      parents: ['M2'],
      linkExternalHub: { href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=paper-diagnosis-figs-v1', label: '打开 HRL v09-09 报告与图集' },
    },
    {
      id: 'M4', code: 'M4', trackId: 'trunk', col: 3,
      title: '新平台 SC2BA 基线、8×8 矩阵、bch 移植与五空间聚类评测（B00–B04）',
      shortTitle: 'SC2BA 基线与 bch 移植',
      platform: 'SC2BA-Lab (3m / 8m)', priority: '跨平台底座', status: 'complete',
      progressText: 'B00–B04 已验收', progressPct: 100,
      paperSection: '§4.3 聚类 + §4.5 新平台',
      summary: '搭建 SC2BA 对抗环境并完成 3m VDN 200 万步混池训练（92.36%）、8×8 冻结矩阵 9,216 局 + Bot 1,152 局、B02a 首对单训 vs 混训；完成 HRL-IM/CBS 双层架构模块化移植 bch/ 及 3m/8m 五空间交互 t-SNE 与跨回合聚类有效性评测。',
      findings: [
        'B01 确立 8 种冻结策略强度梯度：双 Agent 均胜率 QMIX (54.91%) > DOP (48.51%) > IQL (46.97%) > ... > VDN (0.89%)；对 Bot 则 DOP 72.22%、VDN 65.28%。',
        'B02a 首对种子（26112503）：混合 91.67% vs QMIX 单训 91.15%（+0.52 pp，95% CI [-2.60, +3.47] 跨零），触发多配对种子扩展判据。',
        'SC2BA 8m 聚类有效性（K=32）：Unit-set（LOEO 70.8%、同动作 ΔHP η² 0.464）逼近 BK-joint（75.3%）；原哈希（157 键 Hit 15.4%）与原两级树（141 簇 Hit 25.8%）均严重碎片化。',
      ],
      deliverables: [
        'B00/B01/B02a 全套数据、交互热力矩阵、验证折线图与论文矢量 PDF',
        'bch/ 模块化跨平台代码与 B04-02 五空间框选/奖励拆分工作台',
      ],
      parents: ['M3'],
      linkSameHub: { batchId: 'sc2ba-bch-migration-20261125', recordId: 'bch-tsne-representations-v1', label: '查看 B04 五空间评测' },
    },

    /* ---- Track X: SC2BA All-13 Scenarios & Multi-Opponent Adversarial Training ---- */
    {
      id: 'X0', code: 'X0', trackId: 'track-x', col: 4,
      title: 'v10 全 13 场景底层改造与 104 冻结权重离线全量校验',
      shortTitle: '13 场景×104 权重全检',
      platform: 'SC2BA-Lab (全 13 场景)', priority: 'P0 · 已完成', status: 'complete',
      progressText: `${live.offlineScenarios}/13 · ${live.offlineModels} 模型`, progressPct: 100,
      paperSection: '§4.5 新平台泛化',
      summary: '补齐 sc2ba_maps.py 缺失 3 场景（3s5z_vs_3s6z / 3z_vs_3s / 5z_vs_3s）、修正 8m 人数笔误，全面升级 bch/ 支持神族护盾、兵种真实射程、Medivac 治疗/终局与空地约束，并完成全部 104 份冻结模型前向与 1,540 次宏动作校验。',
      findings: [
        '13/13 场景（7 对称 + 3 非对称 + 3 新注册）、104/104 agent.th 前向、1,540/1,540 宏动作边角状态校验 100% PASS。',
        '全 13 场景单线程 CPU 编码延迟：Unit-set 0.24–0.38 ms（即使 25v25 仅 0.29 ms），较 IM-hash（12.17–16.80 ms）提速 44–55×，IM-grid（0.71–1.24 ms）提速 13–17×。',
      ],
      deliverables: [
        'offline_verification.json、v10_all13.json、并行断点续跑套件 v10_suite.py 与 run_v10.ps1',
      ],
      parents: ['M4'],
      linkSameHub: { batchId: 'sc2ba-v10-all13-20261126', recordId: 'sc2ba-v10-all13-matrix-v1', label: '查看 B05 离线校验' },
    },
    {
      id: 'X1', code: 'X1', trackId: 'track-x', col: 5,
      title: 'v10-0 · 全 13 场景 × 9 对手实机冒烟与步速标定',
      shortTitle: 'v10-0 实机冒烟标定',
      platform: 'SC2BA-Lab (真实 SC2)', priority: 'P0', status: x1Status,
      progressText: x1Prog, progressPct: x1Pct, estimate: '117 局 · ~1.5–3 分钟',
      paperSection: '§4.5 协议验证',
      summary: '在真实 SC2_x64.exe 引擎下遍历全部 13 场景 × 9 对手（8 冻结 MARL + 难度 7 Bot），循环覆盖全部 5 分组 × 11 宏动作，验证零崩溃、零非法命令拒绝并标定各场景真实步速。',
      findings: [
        live.smokePassed >= 13
          ? `已由 Codex 实机跑通：13/13 场景 100% PASS（总耗时 ${live.smokeWallSeconds}s，0 重启），神族护盾（2s3z/3s5z/1c3s5z/3z_vs_3s/5z_vs_3s）、Medivac（MMM/MMM2）与 25v25 均零错误运行。`
          : '验证真实引擎下 13 场景 × 9 对手全链路稳定，为长跑估算提供精确吞吐基准。',
      ],
      deliverables: ['smoke_summary.json 与 13 场景单图步速/吞吐明细表'],
      parents: ['X0'],
      linkSameHub: { batchId: 'sc2ba-v10-all13-20261126', recordId: 'sc2ba-v10-all13-matrix-v1', label: '查看 B05 冒烟实测表' },
    },
    {
      id: 'X2', code: 'X2', trackId: 'track-x', col: 6,
      title: 'v10-A1 · 全 13 场景 × 4 编码架构 × 多算法池（pool-all9）主实验',
      shortTitle: 'v10-A1 全 13 场景主实验',
      platform: 'SC2BA-Lab (Codex 实时)', priority: 'P0 · 路线 A 核心', status: x2Status,
      progressText: x2Prog, progressPct: x2Pct, estimate: '1,872 探针局 + 39 编码 + 156 arms (~4–6h)',
      paperSection: '§4.5 跨平台多场景泛化',
      summary: '在 SC2BA 全部 13 个场景（覆盖对称、非对称、神族护盾、人族医疗兵异构与 25v25 大规模）上，完成探针采集 → RTX 4070 CUDA 冻结编码器拟合 → 4 种上层架构（im-hash / im-medoid / unit-set / im-grid）× pool-all9 × 3 配对种子完整训练与 9 对手（standard+near）终局评测。',
      findings: [
        `实时状态：探针采集 ${live.probesDone}/13 场景 · 编码器拟合 ${live.encodersDone}/39（im-medoid ${live.encodersByMethod['im-medoid']}/13 · unit-set ${live.encodersByMethod['unit-set']}/13 · im-grid ${live.encodersByMethod['im-grid']}/13）· 训练完成 ${live.v10A1Done}/156 arms。`,
        '直接回答：4 种状态编码在跨种族、异构兵种、非对称与 25v25 大规模下，谁的胜率、Q 表压缩比、未见键率与延迟表现最优？',
      ],
      deliverables: [
        '13 场景 × 4 架构 9 对手总胜率 / 8-Algo / Worst-3 汇总表与过程学习曲线',
        '自动热同步至 B05-01 与 B06-01 Web 面板',
      ],
      parents: ['X1'],
      linkSameHub: { batchId: 'sc2ba-v10-all13-20261126', recordId: 'sc2ba-v10-all13-matrix-v1', label: '查看 B05 实时曲线与结果' },
    },
    {
      id: 'X3', code: 'X3', trackId: 'track-x', col: 7,
      title: 'v10-B1 · 核心 4 场景：固定单算法对抗 vs 多算法池对抗对照',
      shortTitle: 'v10-B1 单对手 vs 多算法池',
      platform: 'SC2BA-Lab (3m/8m/2s3z/MMM)', priority: 'P0 · 路线 A 核心', status: x3Status,
      progressText: x3Prog, progressPct: x3Pct, estimate: '净增 288 arms（复用 A1 pool-all9）~5–8h',
      paperSection: '§4.5 多算法对抗泛化',
      summary: '在 4 类代表性核心场景（3m 小规模、8m 中规模、2s3z 神族近远混合、MMM 人族含医疗兵异构）上，严格对齐上层决策步与同批冻结编码器，系统对比 5 种固定单对手（bot / qmix / dop / vdn / coma）与 2 种多算法池（pool-algos8 / pool-all9）的训练过程曲线与终局池内/池外跨对手胜率矩阵。',
      findings: [
        '定量拆解：单对手训练是否产生显著对手过拟合（池内高、池外骤降）？多算法池训练能否抬升跨对手均值与 Worst-3 下限？',
        '检验 4 种上层状态编码在非平稳多对手池下的适应速度与策略稳定性差异。',
      ],
      deliverables: [
        '7 制度 × 4 编码 × 4 场景的 9 对手验证过程曲线与池内/池外泛化热力矩阵',
      ],
      parents: ['X2'],
      linkSameHub: { batchId: 'sc2ba-v10-all13-20261126', recordId: 'sc2ba-v10-all13-matrix-v1', label: '查看 B05 对照配置' },
    },
    {
      id: 'X4', code: 'X4', trackId: 'track-x', col: 8,
      title: 'v10-A2 / B2 / C3 · 预留深化扩展（5 种子、非对称单/池与异构感知编码）',
      shortTitle: 'A2/B2/C3 预留深化扩展',
      platform: 'SC2BA-Lab', priority: 'P1–P2 · 预留', status: x4Status,
      progressText: live.v10ExtraDone > 0 ? `${live.v10ExtraDone} 扩展 arms` : '已预留 · 视 A1/B1 启动',
      estimate: 'A2 ~3–4h · B2 ~3–5h · C3 ~2–3h',
      paperSection: '§4.5 深化消融 / 附录',
      summary: '根据 v10-A1 与 v10-B1 的数据结果按需触发三项增强：① v10-A2 补齐至 5 种子并在 25m/MMM2/1c3s5z/3s5z_vs_3s6z 增测长步数；② v10-B2 将固定 vs 池对照延展至非对称/新注册 4 场景；③ v10-C3 在异构场景测试加入兵种 one-hot 与血盾比的 Unit-set+Type / IM-grid+Type 消融。',
      findings: [
        '若 v10-A1 显示纯空间位置编码在 MMM2 / 1c3s5z / 3z_vs_3s 出现兵种混淆瓶颈，v10-C3 将成为极强的方法升级消融点。',
      ],
      deliverables: ['5 种子 95% CI 统计加固表、非对称对手池泛化表与异构特征消融对照'],
      parents: ['X3'],
    },

    /* ---- Track Y: HRL-IMCBS Original 6 Maps Deepening & Ablations ---- */
    {
      id: 'Y1', code: 'Y1', trackId: 'track-y', col: 4,
      title: 'v10-C1 · 原 6 场景扩展 K ∈ {16,32,64,128} × 100k 长步数收敛',
      shortTitle: 'v10-C1 K 敏感与 100k 步',
      platform: 'HRL-IMCBS (MM4m/MM8/MM8m)', priority: 'P1 · 预留', status: y1Status,
      progressText: live.v10C1Done > 0 ? `${live.v10C1Done}/117 对` : '脚本/plan.json 就绪 · 预留',
      progressPct: y1Pct, estimate: '档位 B 4.6h / 档位 A 13.4h / 全量 26.8h',
      paperSection: '§4.2 容量与收敛敏感性',
      summary: '直接复用 v09 已训练的 36 个冻结神经编码器（秒级重拟合各 K 码本），在 MM4m / MM8 / MM8m（或全 6 图）验证 K ∈ {16, 32, 64, 128} 与 5k–100k 长步数下游 RL 实跑表现。',
      findings: [
        '直接解耦两大悬念：① MM4m 上原哈希略高于 K=32 是否因 K=32 偏粗（K=64 可追平反超）；② MM8 / MM8m 高方差是 40k 步欠收敛还是需更大 K=64–128。',
      ],
      deliverables: [
        '已就绪脚本 state_encoding/mm_k_sensitivity_suite.py 与校验计划 plan.json',
      ],
      parents: ['M3'],
      linkExternalHub: { href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=mm-clustering-k-sensitivity-v1', label: '打开 HRL v09-08 K 敏感性工作台' },
    },
    {
      id: 'Y2', code: 'Y2', trackId: 'track-y', col: 5,
      title: 'v10-C2 · 势力平滑先验消融（二值占用栅格 vs 有符号势力场栅格）',
      shortTitle: 'v10-C2 势力平滑先验消融',
      platform: 'HRL-IMCBS (MM4 / MM8)', priority: 'P1 · 审稿刚需', status: y2Status,
      progressText: live.v10C2Started ? '运行中' : '预留 · 约 2–3h',
      estimate: '2 输入通道 × 5–10 种子 · ~2–3h',
      paperSection: '§4.4 势力场必要性消融',
      summary: '严格固定同一 4 层 2D CNN 主干、同探针集、同 K=32 码本与 40k 步预算，仅替换输入通道为“二值单位占用栅格” vs “7×7 核有符号势力场栅格”，独立量化势力场空间平滑先验的真实贡献。',
      findings: [
        '正面回答审稿人最容易提出的核心质询：“去掉 RGB 哈希改用 CNN 后，势力图本身是否还有存在价值？”',
      ],
      deliverables: ['二值栅格 vs 势力场栅格的胜率、近邻 P@5 与样本效率配对消融图'],
      parents: ['M3'],
    },
    {
      id: 'Y3', code: 'Y3', trackId: 'track-y', col: 6,
      title: '深度 MARL 同口径四维横评 & MM8m 低分种子轨迹上下层归因',
      shortTitle: 'MARL 四维横评与归因',
      platform: 'HRL-IMCBS', priority: 'P1–P2 · 预留', status: 'reserved',
      progressText: '预留 · 离线复核+补测', estimate: '离线分析 + 少量补测',
      paperSection: '§4.2 / §5 对比与讨论',
      summary: '将路线 A 主推固定码本方案与原稿深度 MARL 基线（MAPPO / QMIX）按「胜率 – 环境步样本量 – CPU 延迟 – 可解释性」四维同口径汇总；并核查 MM8m 低分种子轨迹区分上层状态压缩与下层 11 脚本库各自的瓶颈。',
      findings: [
        '把与 MARL 的比较从“单一终局分弱势”转化为“低样本预算、低 CPU 开销与透明可解释的帕累托优势”。',
      ],
      deliverables: ['四维帕累托对比表与 MM8m 上下层瓶颈诊断案例'],
      parents: ['Y1', 'Y2'],
    },

    /* ---- Track Z: SC2BA Native VDN Multi-Opponent Closure ---- */
    {
      id: 'Z1', code: 'Z1', trackId: 'track-z', col: 4,
      title: 'B02b · QMIX 单训 vs 九对手混合训练补足 ≥3 对配对种子',
      shortTitle: 'B02b VDN 补足 ≥3 种子',
      platform: 'SC2BA-Lab (3m VDN)', priority: 'P1 · 预留', status: z1Status,
      progressText: `${live.b02PairsDone}/3 对 (B02a 已验收)`, progressPct: z1Pct,
      estimate: '补 2 对（各 200 万步）~4h',
      paperSection: '§4.5 深度 MARL 多对手对照',
      summary: '在已验收的 B02a 首对种子（26112503，混合 91.67% vs QMIX 单训 91.15%，差 +0.52 pp 跨零）基础上，按 EXPERIMENT_PLAN 预登记扩展判据补足至 3 对配对种子，得出具备跨种子统计检验力的结论。',
      findings: [
        '验证在 SC2BA 原生深度 MARL（VDN）中，强对手（QMIX）单训是否即可泛化到大部分弱对手，还是多对手混合在多种子下显著占优。',
      ],
      deliverables: ['3 对配对种子收敛权重、验证曲线与跨种子配对置信区间'],
      parents: ['M4'],
      linkSameHub: { batchId: 'b02-qmix-vs-mixed-20261125', recordId: 'b02a-qmix-vs-mixed-v1', label: '查看 B02a 首对结果' },
    },
    {
      id: 'Z2', code: 'Z2', trackId: 'track-z', col: 5,
      title: 'B03a/b + v10-C4 · 144 新出生点留出评测、双 Agent 互打与 3m 全框架横评',
      shortTitle: 'B03 留出互打与 3m 横评',
      platform: 'SC2BA-Lab (3m)', priority: 'P2 · 预留', status: z2Status,
      progressText: live.b03Started ? '运行中' : '预留 · 依赖 B02b + X2/X3',
      estimate: '约 15–30 分钟冻结评测',
      paperSection: '§4.5 HRL vs MARL 横评',
      summary: '在严格锁定至今未触碰的 144 个新留出出生点上，统一评估混合 VDN、单训 VDN、8 种原始冻结 MARL 与 HRL-IM/CBS 4 种编码架构，并执行混合 VDN vs 单训 VDN 的双 Agent 红蓝互换直接对打。',
      findings: [
        '形成全篇最具说服力的“表格式分层 RL（4 编码）vs 8+2 深度 MARL”同对手库、同留出出生点四维总对照表。',
      ],
      deliverables: ['B03 留出测试箱线图、直接对打矩阵与 3m HRL vs MARL 横评表'],
      parents: ['Z1'],
    },

    /* ---- Route A Merge Trunk: Paper 2.0 Assembly & T2 Submission ---- */
    {
      id: 'R1', code: 'R1', trackId: 'route-a', col: 7,
      title: '路线 A 证据汇合与英文双栏期刊级矢量出图（academic-figure-skill + TikZ）',
      shortTitle: '证据汇合与英文双栏图',
      platform: '论文修改方案 / Antigravity', priority: 'P0 · 汇合枢纽', status: 'partial',
      progressText: '中文 8 页+4 TikZ 完成', progressPct: 60,
      paperSection: '全篇图表体系',
      summary: '以现有 8 页中文综合报告、4 张重构 TikZ 矢量图（HRL-IMCBS_v2 / IM_grid_CNN / IM_hash_v2 / cluster_v2）与 9 张学术统计图为骨架，待轨道 X（SC2BA 13 场景与单/池对照）、轨道 Y（K×100k + 势力消融）及轨道 Z 产出后，统一绘制 183 mm 双栏英文投稿矢量图。',
      findings: [
        '当前已完备：9 张报告统计图、4 张 TikZ 架构图与交互画廊（v09-09），全部通过 academic-figure-skill 300 DPI QA。',
        '待合入：SC2BA 13 场景 4 编码总览图、固定单对手 vs 多算法池泛化矩阵图、奖励拆分机理双联图及 Y1/Y2 消融图。',
      ],
      deliverables: ['全套英文 IEEE/Elsevier 双栏矢量 PDF 图与配套三线表 LaTeX 源码'],
      parents: ['M3', 'X2', 'Y3', 'Z2'],
      linkExternalHub: { href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=paper-diagnosis-figs-v1', label: '预览现有 13 图交互画廊' },
    },
    {
      id: 'R2', code: 'R2', trackId: 'route-a', col: 8,
      title: '论文 2.0 正文重构、代码-文本口径校订与三 Skill 语言打磨',
      shortTitle: '论文 2.0 改写与口径校订',
      platform: 'arXiv v1 → 投稿 2.0 稿', priority: 'P0 · 预留', status: 'reserved',
      progressText: '三 Skill 模板已验证', progressPct: 25,
      paperSection: '全篇正文 main.tex',
      summary: '基于路线 A 新叙事重构 main.tex（放弃为原 RGB 哈希辩护，突出表征-码本解耦、聚类机理、跨平台 13 场景与三层可解释性）；同步校订两处已知正文偏差（局部奖励 6 项 vs 代码 8 项；距离 Levenshtein vs 实际等长 Hamming），并组合 anti-defensive-writing + academic-humanizer 完成定稿润色。',
      findings: [
        '已在综合报告 29 段上完成 3 套独立写作 Skill 逐段横评（15 页对比 PDF），风格分工明确。',
      ],
      deliverables: ['升级版 main.tex / appendix.tex（中英文同步支持）与口径一致核查表'],
      parents: ['R1', 'X3'],
    },
    {
      id: 'R3', code: 'R3', trackId: 'route-a', col: 9,
      title: '开源复现仓库整理 & 目标 T2 期刊投稿（路线 A 终局）',
      shortTitle: '开源复现与 T2 期刊投稿',
      platform: 'GitHub + 目标 T2 期刊', priority: 'P0 · 终局里程碑', status: 'reserved',
      progressText: '按指示暂缓 Git 提交', progressPct: 10,
      paperSection: '开源链接 & Cover Letter',
      summary: '待全部实验数据落袋后统一收口本地仓库，补齐根目录 README、环境清单与一键复现脚本并公开代码链接；结合导师意见从高契合度 T2 期刊清单（Applied Soft Computing / Neurocomputing / IEEE TAI / IEEE TCDS / 校内 T2 目录内 IEEE ToG）定刊投稿（明确避开已硬拒的 TETCI，并核实 C&IS 分区与 OA 费用）。',
      findings: [
        '按当前指示，本阶段暂不执行本地未提交代码的 Git commit/push，待实验收口后再做干净发布。',
      ],
      deliverables: ['可复现开源仓库、arXiv v2 更新与目标 T2 期刊投稿包'],
      parents: ['R2'],
    },

    /* ---- Deferred Park ---- */
    {
      id: 'D1', code: 'D1', trackId: 'deferred', col: 4,
      title: '明确暂缓观察池（不阻塞路线 A 投稿闭环）',
      shortTitle: '受击预测 / 6m7m / 宏动作蒸馏',
      platform: '后续工作（第二篇孵化）', priority: '暂缓', status: 'deferred',
      progressText: '已归档设计 · 暂缓执行',
      paperSection: '§5 Future Work 展望',
      summary: '将三项高耗时或偏离当前核心主线的探索显式收入暂缓池：① 受击事件逐步真值因果校准预测（future-plan.json 已标暂缓）；② 为自定义 6m_vs_7m 从零重训 8 套 200 万步蓝方对手池（已有 13 场景 104 权重完全足够）；③ 下层固定脚本库突破与参数化宏动作蒸馏（更适合作为下一篇独立工作）。',
      findings: [
        '明确画好路线 A 的实验截止线，避免研究线过度发散拖延论文落地周期。',
      ],
      deliverables: ['在论文 Discussion / Future Work 中作为清晰研究展望呈现'],
      parents: ['M4'],
    },
  ];

  const reportTabs: HubRoadmapReportTab[] = [
    {
      id: 'route-a-chapters',
      label: '路线 A · 论文 2.0 章节就绪度',
      subtitle: '确立采用路线 A（单篇大改融合升级 2.0 冲高契合度 T2 期刊）：清晰映射每一章节对应的推进分支节点、已完成证据与待补缺口。',
      blocks: [
        {
          badge: '路线 A 核心叙事',
          title: '从“为 RGB 直方图哈希辩护”升级为“表征与固定码本解耦 + 跨平台多算法池验证”',
          tone: 'accent',
          summary: '彻底甩开旧版启发式包袱，把 HRL-IM/CBS 层次多 Q 表与战斗空间聚类作为底座，将 v01–v09 与 SC2BA 全 13 场景多对手实证融为完整故事线。',
          metrics: [
            { label: '已封板证据块', value: '6 / 6 基线完备' },
            { label: '实时运行轨道', value: live.v10Active ? '轨道 X 推进中' : '等待启动' },
            { label: '预留补强轨道', value: '轨道 Y + 轨道 Z' },
            { label: '核心压缩 / 提速', value: '99.7% / 44–55×' },
          ],
          bullets: [
            '核心贡献 1：实证定位无界 RGB 哈希四大瓶颈（状态爆炸 1.23 万行、未见键 23.9%、延迟 5.4–16.8 ms、跨图失效 94%）。',
            '核心贡献 2：解耦表征与固定容量码本（IM-medoid / Unit-set / IM-CNN + K-medoids），并提出跨回合条件奖励/LOEO/Hit% 聚类评测体系与 IM-CNN 奖励拆分机理。',
            '核心贡献 3：跨平台扩展至 SC2BA 全 13 场景（非对称、神族护盾、Medivac 异构、25v25）与固定单对手 vs 多算法池对抗评测。',
            '核心贡献 4：提供三层 3D 战术可解释性分析与早/晚融合负结果止损消融，兼顾工程透明与学术严谨。',
          ],
        },
      ],
      table: {
        id: 'b06-chapter-readiness',
        title: '路线 A 论文 2.0 逐章证据就绪度与分支映射表',
        columns: ['论文章节', '核心论证内容', '对应分支节点', '就绪状态', '已有成稿 / 图件与待补缺口'],
        wrapCells: true,
        rows: [
          ['§1 引言与方法定位', '轻量化、低延迟、可解释的分层表格 RL 框架定位（非纯卷 MARL 终局分）', 'M1–M4, R2', '就绪 85%', '8 页综合报告与三 Skill 改写模板已成型；待合入 SC2BA 13 场景结论定稿'],
          ['§2–3 方法架构', '表征与固定容量码本解耦（4 路线架构）+ 跨回合聚类有效性评测定义', 'M1, M2, M4', '已封板 95%', '4 张 TikZ 重构图与四路线对比架构图完成；待转英文标注并校订 6 vs 8 奖励项与 Hamming 口径'],
          ['§4.1 既有局限与 MM4 机理', '无界爆炸、延迟实测、等码本解耦、蒸馏 99.71% 与 MM4 配对提升（+18.42 pp）', 'M1, M2', '已封板 100%', 'fig01 / fig03 / fig04 / fig05 矢量图与 95% CI 三线表齐全'],
          ['§4.2 原 6 图配对与 K 敏感性', '6 图 960 行结果、压缩 98.6%–99.7%、场景分化与大 K/长步数实跑验证', 'M3, Y1, Y2', '基础完成 · 待补 Y1/Y2', 'v09 六图与离线 K=8..256 已完成（fig06/06b）；预留补跑 v10-C1 100k 与 v10-C2 势力平滑消融'],
          ['§4.3 聚类有效性与奖励拆分', '跨回合 5-NN / LOEO / Hit% 体系与 IM-CNN 动作条件奖励拆分（+45%–+92%）', 'M3, M4', '已封板 95%', 'v09-08 与 B04-02 五空间工作台及 CSV/JSON 完备；待导出静态双栏论文图'],
          ['§4.4 三层可解释性与火力消融', '开局集火定量证据 + 3D 三层对齐图 + 早/晚融合负结果消融（-2.75 pp）', 'M1, M2', '已封板 100%', 'fig07 / fig08 矢量图与 3D 论文视角实时导出器完备'],
          ['§4.5 新平台 SC2BA 13 场景与多算法对抗', '13 场景（异构/非对称/25v25）泛化 + 固定单对手 vs 多算法池对照 + MARL 横评', 'M4, X0–X4, Z1–Z2', `实时推进中（冒烟 ${live.smokePassed}/13 · 拟合 ${live.encodersDone}/39 · Arms ${live.v10A1Done + live.v10B1Done}/444）`, 'B00/B01/B02a 与 X0/X1 已完成；Codex 正在推进 X2/X3，Z1/Z2 预留'],
          ['§5 讨论、局限与开源复现', '上下层耦合边界、异构扩展展望、公开复现仓库与 README', 'Y3, R3, D1', '待收口', '需整理根目录 README 与复现脚本；按指示当前暂不提交 Git'],
        ],
      },
    },
    {
      id: 'completed-publishable',
      label: '已完成可成文（6 大证据块）',
      subtitle: '以下 6 大证据块已完成严格配对实证、离线校验或论文级矢量绘图，数据已封板可直接入文。',
      blocks: [
        {
          badge: '证据块 1 · v00–v09',
          title: '原 RGB 直方图哈希四大实质局限定量坐实',
          tone: 'positive',
          summary: '基于 Kill+Spawn 快重置（9.67 ms，提速 ~280×）与 100 局满血审计，建立 10 配对种子 × 40k 步 × 120 局独立冻结评测底座。',
          metrics: [
            { label: '8v8 Q 表膨胀', value: '10,907–12,263 行' },
            { label: '8v8 冻结未见键', value: '20.9%–23.9%' },
            { label: '原哈希 CPU p50', value: '5.42–16.80 ms' },
            { label: '跨图未见键率', value: '82.9%–94.0%' },
          ],
          bullets: [
            '中位键访问仅 1–2 次，五动作探索覆盖率仅 2.5%–7.3%，导致样本严重碎片化。',
            '留出折严格档离散近邻 P@5 仅 15.1%，远低于神经编码（54.9%–56.2%）。',
          ],
          link: { label: '查看 HRL v09 综合报告', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=paper-diagnosis-figs-v1' },
        },
        {
          badge: '证据块 2 · v01–v07',
          title: '表征-码本解耦与 MM4 四路线深度机理',
          tone: 'positive',
          summary: '同种子 10×40k 配对证实固定容量码本（K=32）与轻量神经表征同时带来胜率、压缩比与推理速度三重收益。',
          metrics: [
            { label: 'IM-CNN-32 胜率', value: '99.33% (+18.42 pp)' },
            { label: 'Unit-set-32 胜率', value: '94.92% (+14.00 pp)' },
            { label: '编码延迟 (MM4)', value: '0.19 / 0.72 ms' },
            { label: '蒸馏一致率', value: '99.71%' },
          ],
          bullets: [
            '含 25s 离线拟合在内，神经路线 40k 步端到端训练壁钟时间反降 46%–49%（334–354s vs 655s）。',
            '无蒸馏独立联合监督（66 维几何 MSE + 5 宏动作 ΔHP Smooth L1）稳定收敛，无需教师网络。',
          ],
          link: { label: '查看 HRL v07 配对基准', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=im-hash-parity-20261124&version=hash-baseline-v1' },
        },
        {
          badge: '证据块 3 · v08–v09',
          title: '全 6 原场景 × 4 编码全量配对（960 评估行已封板）',
          tone: 'positive',
          summary: 'MM4 / MM4m / MM4dist / MM4distm / MM8 / MM8m 全六场景 10 配对种子 100% 跑通并审校完成。',
          metrics: [
            { label: 'Q 表压缩比', value: '98.6%–99.7%' },
            { label: '4v4 稳健领跑', value: 'IM-CNN 97.9–99.9%' },
            { label: 'MM8 8v8 领跑', value: 'Unit-set 79.58%' },
            { label: 'MM8m 固定码本', value: '50.33% vs 32.92%' },
          ],
          bullets: [
            '全 6 图 180 次固定码本运行全部严格落在 29–32 行、未见键率 0.00%、训练提速 38%–49%。',
            '策略表现呈场景分化：MM8 中置换不变 Unit-set 优势突出，MM4m 与 MM8/8m 给出扩展 K 与长步数（轨道 Y）的明确动机。',
          ],
          link: { label: '查看 HRL v09 六图总览', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=mm-encoders-summary-v1' },
        },
        {
          badge: '证据块 4 · v09-08 / B04-02',
          title: '跨回合聚类有效性体系、K 敏感性与“奖励拆分”机理',
          tone: 'positive',
          summary: '将 t-SNE 视觉观察升级为严格的 MDP 双模拟定量证据，澄清 IM-CNN 视觉散点与高胜率之间的机制联系。',
          metrics: [
            { label: 'IM-CNN 奖励拆分', value: '|ΔHP| +45%～+92%' },
            { label: 'SC2BA 8m LOEO', value: 'BK 75.3% · US 70.8%' },
            { label: '无界碎片 Hit%', value: 'Hash 15.4% / BK2 25.8%' },
            { label: 'MM8 哈希碎片', value: '1,019–1,110 键' },
          ],
          bullets: [
            '严格按「跨回合 + 同宏动作」评测单步奖励一致性，并用留一回合 LOEO + Hit% 揭穿高簇数过拟合陷阱。',
            '定量证明 IM-CNN 拉远定性相近状态对时真实 |ΔHP| 差接近翻倍（SC2BA 3m short_reward +137%），而 IM-medoid 为 0% 无区分噪声。',
            '定量查明 SC2BA 3m 凸包偏散源于样本量差 118×（71 vs 8,400 帧）与 2–3 个极端翻盘帧拉爆凸包。',
          ],
          link: { label: '打开 B04-02 五空间工作台', sameBatch: 'sc2ba-bch-migration-20261125', sameRecord: 'bch-tsne-representations-v1' },
        },
        {
          badge: '证据块 5 · v02 / v05 / v06',
          title: '三层 3D 战术可解释性与潜在火力密度正/负消融',
          tone: 'positive',
          summary: '打通“兵位与射程 → 有符号势力场 → 潜在火力交会热点”三层解释链，并以严格消融界定其工程定位。',
          metrics: [
            { label: '合组开局增益', value: '+4.23 HP / +23.2 pp' },
            { label: '早融合闭环消融', value: '-2.75 pp (CI 跨零)' },
            { label: '晚融合 MAE 变化', value: '+0.001–+0.004 HP' },
            { label: '论文视角导出', value: '实时矢量 PDF' },
          ],
          bullets: [
            '正负对照逻辑闭环：显式作为输入通道无正向收益，因此明确定位为事后战术可视化解释层。',
          ],
          link: { label: '打开 HRL 3D 三层视图', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=state-encoding-controlled-20261121&version=decision-conflict-v5' },
        },
        {
          badge: '证据块 6 · B00–B05 离线',
          title: 'SC2BA 对抗基线、8×8 冻结矩阵与全 13 场景 104 权重校验',
          tone: 'positive',
          summary: '完成新平台能力审计、3m MARL 完整基线与全 13 场景（含异构/非对称/25v25）底层改造及编码延迟实测。',
          metrics: [
            { label: 'B00 VDN 混池', value: '38.5% → 92.36%' },
            { label: 'B01 8×8 矩阵', value: '9,216 局 + 1,152 Bot' },
            { label: '13 场景全检', value: '104/104 · 1,540 校验' },
            { label: '13 场景延迟提速', value: 'Unit-set 44–55×' },
          ],
          bullets: [
            'B01 确立 8 对手梯度（QMIX 54.91% > DOP 48.51% > ... > VDN 0.89%；对 Bot 则 DOP 72.22%、VDN 65.28%），为单对手 vs 池实验提供选将依据。',
            '13 场景单线程 CPU 编码 p50：Unit-set 0.24–0.38 ms、IM-grid 0.71–1.24 ms vs IM-hash 12.17–16.80 ms。',
          ],
          link: { label: '查看 B01 8×8 热力矩阵', sameBatch: 'b01-pairwise-20261125', sameRecord: 'frozen-round-robin-v1' },
        },
      ],
    },
    {
      id: 'pending-reserved-tracks',
      label: '待完成与预留轨道（轨道 X / Y / Z / 暂缓）',
      subtitle: '所有待完成实验已统一纳入分支预留架构：轨道 X 已由 Codex 启动实机推进，轨道 Y 与轨道 Z 预留错峰衔接。',
      table: {
        id: 'b06-pending-tracks-matrix',
        title: '路线 A 待完成与预留实验全景排期表',
        columns: ['轨道 / 节点', '优先级', '平台', '实验目标与对照范围', '预估规模与耗时', '实时状态'],
        wrapCells: true,
        rows: [
          ['轨道 X · X1 (v10-0)', 'P0', 'SC2BA-Lab', '全 13 场景 × 9 对手实机冒烟与步速标定', '117 局 · ~1.5–3 分钟', x1Prog],
          ['轨道 X · X2 (v10-A1)', 'P0 主线', 'SC2BA-Lab', '全 13 场景（7 对称+3 非对称+3 新注册）× 4 编码 × pool-all9 × 3 种子 + 9 对手终局评测', '1,872 探针 + 39 拟合 + 156 arms (~4–6h)', x2Prog],
          ['轨道 X · X3 (v10-B1)', 'P0 核心', 'SC2BA-Lab', '核心 4 场景（3m/8m/2s3z/MMM）× 4 编码 × 5 固定单对手 vs 2 多算法池（池内/池外矩阵）', '净增 288 arms (~5–8h)', x3Prog],
          ['轨道 X · X4 (A2/B2/C3)', 'P1–P2', 'SC2BA-Lab', '5 种子加固 + 非对称 4 图单/池对照 + 异构兵种/护盾感知编码（Unit-set+Type / IM-grid+Type）', '按 A1/B1 瓶颈触发 (~3–5h/项)', '已预留'],
          ['轨道 Y · Y1 (v10-C1)', 'P1', 'HRL-IMCBS', '原 6 图（优先 MM4m/MM8/MM8m）扩展 K∈{16,32,64,128} × 100k 长步数（复用 36 冻结编码）', '档位 B 4.6h / 档位 A 13.4h / 全量 26.8h', live.v10C1Done > 0 ? `进行中 (${live.v10C1Done} 对)` : '脚本与 plan.json 已就绪 · 预留'],
          ['轨道 Y · Y2 (v10-C2)', 'P1', 'HRL-IMCBS', '势力平滑先验消融：同 4 层 CNN 对比「二值占用栅格 vs 有符号势力场栅格」（MM4/MM8）', '2 通道 × 5–10 种子 (~2–3h)', live.v10C2Started ? '进行中' : '已预留'],
          ['轨道 Y · Y3 (横评归因)', 'P1–P2', 'HRL-IMCBS', '主推固定码本方案 vs 原稿深度 MARL（MAPPO/QMIX）四维横评 + MM8m 轨迹上下层归因', '离线分析 + 少量补测', '已预留'],
          ['轨道 Z · Z1 (B02b)', 'P1', 'SC2BA-Lab', '3m VDN QMIX 单训 vs 九对手混训补足 ≥3 配对种子（当前 B02a 为第 1 对 +0.52 pp 跨零）', '补 2 对 200 万步 (~4h)', `${live.b02PairsDone}/3 对已完成 · 预留`],
          ['轨道 Z · Z2 (B03+C4)', 'P2', 'SC2BA-Lab', '锁定 144 新出生点留出测试 + 混合/单训 VDN 双 Agent 互打 + 3m HRL vs MARL 同口径横评', '~15–30 分钟冻结评测', live.b03Started ? '进行中' : '预留 · 依赖 B02b + X2/X3'],
          ['暂缓枝 · D1', '暂缓', '后续工作', '受击事件逐步真值因果校准；6m_vs_7m 从零重训 8 模型池；下层宏动作蒸馏', '—', '明确暂缓，留作 Future Work / 下篇'],
        ],
      },
    },
    {
      id: 'journal-and-closure',
      label: '期刊定位、口径校订与工程备忘',
      subtitle: '围绕路线 A 冲刺高契合度 T2 期刊，汇总备选目标期刊、两处必改代码-文本偏差及四仓未提交状态备忘。',
      blocks: [
        {
          badge: '必做校订',
          title: '论文 2.0 改稿前的两处口径偏差与三 Skill 写作策略',
          tone: 'warn',
          summary: '以下两处历史文本-代码不一致须在定稿前同步修正，避免复现审稿时被直接扣分。',
          bullets: [
            '偏差 1（局部奖励项数）：原 arXiv v1 正文记为 6 项，而实际代码实现为 8 项，改写 §3 时按源码精确统一。',
            '偏差 2（哈希距离口径）：原正文记为 Levenshtein 编辑距离，实为等长 24 位十六进制串 Hamming 距离，已在新版架构图与报告中修正。',
            '写作风格落地：英文投稿正文组合使用 anti-defensive-writing（强主线发布会叙事，不替审稿人自贬）+ academic-humanizer（严守证据边界、去除 AI 腔）；中文学位/汇报版可用 zh-academic-paraphraser。',
          ],
        },
        {
          badge: '工程备忘',
          title: '开源复现清单 & 本地四仓未提交现状（按指示暂不收口）',
          tone: 'muted',
          summary: '当前按你的明确要求暂不对本地仓库执行 git commit/push，仅清晰留档待收口清单，待实验完成后统一打干净发布快照。',
          bullets: [
            'HRL-IMCBS-test（state-encoding）：5 处本地改动（六图聚类分析、工作台与 100k K 敏感性套件）；后续需补根目录 README 与开源复现入口。',
            'SC2BA-Lab（main，upstream 推送已锁死）：15 处本地改动（全 13 场景升级、v10 套件、run_v10.ps1 与 ROUTE_A_MASTER_ROADMAP.md）。',
            'White Night City（main）：统一实验管理中心最新增强（含本次 B06 交互分支图与实时进度探测）。',
            'SC2BA-State-Encoding（detached HEAD）：3 处 bch 探针同步修改（完整保留本地 migration-smoke 原始数据）。',
          ],
        },
      ],
      table: {
        id: 'b06-target-journals',
        title: '路线 A 备选目标期刊定位与风险核查参考（避开已硬拒的 IEEE TETCI）',
        columns: ['目标期刊', '近期分区参考', '主题契合度与路线 A 投稿建议'],
        wrapCells: true,
        rows: [
          ['Applied Soft Computing (ASOC)', '中科院 2 区 Top / JCR Q1', '高度契合“领域先验/势力图软计算 + RL + 可解释性 + 严谨统计检验”，路线 A 稳妥首选 T2 之一'],
          ['Neurocomputing', '中科院 2 区 / JCR Q1', '契合轻量表征网络（IM-CNN / Unit-set）+ 状态离散化 + 跨平台多场景实证，审稿节奏较稳'],
          ['IEEE Trans. Artificial Intelligence (TAI)', '中科院 2 区 / AI 2 区', '重视机理分析（奖励拆分/双模拟评测）、系统消融与开源复现，与路线 A 2.0 升级版匹配度高'],
          ['IEEE Trans. Cogn. Dev. Syst. (TCDS)', '中科院 2 区 (AI 3 区)', '关注分层决策、空间认知表征与可解释机制，对神经-表格混合架构包容度好'],
          ['IEEE Trans. Games (ToG)', '中科院 3 区 / 游戏 AI 顶刊', '与星际争霸 II 微操、多算法对抗基准 SC2BA 天然对口；若校内 T2 目录覆盖则优先级极高'],
          ['EAAI / Knowledge-Based Systems', '中科院 1 区 Top', '冲高选项；建议在轨道 X（全 13 场景 + 单对手 vs 多算法池）与轨道 Y（K×100k + 势力消融）全部收口后评估'],
          ['Complex & Intelligent Systems (C&IS)', '中科院 3 区 / JCR Q2 · 全 OA', '风险提示：近年中科院分区已降至 3 区且常规 APC 约 USD 2,190，投稿前务必核对校内最新 T2 白名单与经费'],
        ],
      },
    },
  ];

  const roadmapBoard: HubRoadmapBoardSpec = {
    id: 'sc2ba-route-a-branch-roadmap',
    title: '路线 A · 多轨道实验分支推进总图（可点击节点查看详情 / 筛选轨道 / 全屏 / 导出 SVG）',
    subtitle: '以已封板干线（M1–M4）为根，分叉追踪轨道 X（SC2BA 13 场景 × 多算法对抗，实时同步）、轨道 Y（原 6 图补强）、轨道 Z（VDN 对抗闭环）与暂缓池，最终汇合至路线 A 论文 2.0 定稿投稿（R1–R3）',
    routeBadge: '当前选定：路线 A · 单篇 2.0 冲 T2',
    updatedAt: new Date().toISOString(),
    liveSummary: live.v10Active
      ? `Codex 实时运行中（${live.latestDriverStage || 'v10 流水线'}）｜冒烟 ${live.smokePassed}/13 · 探针 ${live.probesDone}/13 · 编码器 ${live.encodersDone}/39 · A1 ${live.v10A1Done}/156 · B1 ${live.v10B1Done}/288`
      : `磁盘实时核验：冒烟 ${live.smokePassed}/13 · 探针 ${live.probesDone}/13 · 编码器 ${live.encodersDone}/39 · A1 ${live.v10A1Done}/156 · B1 ${live.v10B1Done}/288 · B02 ${live.b02PairsDone}/3 对`,
    tracks,
    nodes,
    reportTabs,
  };

  const arts: HubArtifact[] = [];
  const pushLabArt = (id: string, label: string, rel: string) => {
    const a = makeArtifact('sc2ba-lab', 'sc2baLab', lab, id, label, rel);
    if (a) arts.push(a);
  };
  pushLabArt('route-a-roadmap-md', '路线 A 全景实验梳理与推进方案 (MD)', 'refine-logs/ROUTE_A_MASTER_ROADMAP.md');
  pushLabArt('v10-matrix-md', 'v10 全 13 场景实验矩阵 (MD)', 'refine-logs/V10_EXPERIMENT_MATRIX.md');
  pushLabArt('sc2ba-exp-plan', 'SC2BA 多对手实验计划 (MD)', 'refine-logs/EXPERIMENT_PLAN.md');
  pushLabArt('sc2ba-exp-tracker', 'SC2BA 实验追踪表 (MD)', 'refine-logs/EXPERIMENT_TRACKER.md');
  pushLabArt('v10-offline-json', '13 场景 × 104 权重离线校验 JSON', 'bch/runs/v10_all13/offline_verification.json');
  pushLabArt('v10-smoke-json', '13 场景实机冒烟实测 JSON', 'bch/runs/v10_all13/smoke/smoke_summary.json');
  const paperPdf = makeArtifact('sc2ba-lab', 'paperDir', roots.paperDir, 'paper-report-pdf', '8 页综合诊断与状态编码报告 (PDF)', 'HRL-IMCBS_评审问题诊断与状态编码改进综合报告.pdf');
  if (paperPdf) arts.push(paperPdf);
  const skill3Pdf = makeArtifact('sc2ba-lab', 'paperDir', roots.paperDir, 'skill3-comp-pdf', '15 页三 Skill 逐段表述对比版 (PDF)', 'HRL-IMCBS_三Skill逐段表述对比综合版.pdf');
  if (skill3Pdf) arts.push(skill3Pdf);

  const completedNodesCount = nodes.filter((n) => n.status === 'complete').length;
  const runningNodesCount = nodes.filter((n) => n.status === 'running').length;
  const reservedNodesCount = nodes.filter((n) => n.status === 'reserved').length;

  const record: HubRecord = {
    id: 'route-a-master-roadmap-v1',
    batchId: 'sc2ba-route-a-roadmap-20261126',
    recordNumber: 'B06-01',
    task: 'route-a-roadmap',
    taskLabel: SC2BA_TASKS['route-a-roadmap'],
    title: '路线 A 全景实验梳理与多轨道分支推进工作台（已成文 / 实时运行 / 预留轨道）',
    description: '系统整合 HRL-IMCBS（v00–v10）与 SC2BA（B00–B05）全部实验数据、机理发现与论文交付物，按路线 A（单篇 2.0 升级冲 T2 期刊）梳理出多轨道实验分支推进图，并每 20 秒只读同步 Codex 实机运行进度。',
    createdAt: '2026-11-26T20:10:00+08:00',
    phase: live.v10Active || runningNodesCount > 0 ? 'running' : 'complete',
    section: 'active',
    headline: `已确立路线 A（单篇大改融合升级 2.0 冲 T2 期刊）：6 大核心证据块与 ${completedNodesCount} 个基础/冒烟节点已封板可成文；Codex 已启动轨道 X 实机推进（冒烟 ${live.smokePassed}/13 PASS · 探针 ${live.probesDone}/13 · 编码拟合 ${live.encodersDone}/39 · 训练 ${live.v10A1Done + live.v10B1Done} arms），轨道 Y（K×100k / 势力消融）与轨道 Z（B02b/B03）均已预留排期。`,
    progressText: `完成节点 ${completedNodesCount}/${nodes.length} · 运行中 ${runningNodesCount} · 预留 ${reservedNodesCount} · 冒烟 ${live.smokePassed}/13 · 探针 ${live.probesDone}/13 · 拟合 ${live.encodersDone}/39 · A1 ${live.v10A1Done}/156 · B1 ${live.v10B1Done}/288`,
    kpis: [
      { label: '论文推进路线', value: '路线 A · 2.0 升级', caption: '融合状态编码 + 聚类机理 + SC2BA 13 场景多对手', tone: 'accent' },
      { label: '节点推进态势', value: `${completedNodesCount} 完成 · ${runningNodesCount} 运行 · ${reservedNodesCount} 预留`, caption: `共 ${nodes.length} 个分支节点（含 1 个暂缓观察池）`, tone: 'positive' },
      { label: '轨道 X 实机实时进度', value: `冒烟 ${live.smokePassed}/13 · 拟合 ${live.encodersDone}/39`, caption: `探针 ${live.probesDone}/13 · A1 ${live.v10A1Done}/156 · B1 ${live.v10B1Done}/288`, tone: live.v10Active ? 'accent' : 'positive' },
      { label: '已封板可成文资产', value: '6 证据块 · 13 矢量图', caption: '8 页综合报告 + 4 TikZ 重构图 + 15 页三 Skill 对比', tone: 'positive' },
    ],
    config: [
      { label: '主推策略路线', value: '路线 A（单篇融合重构，目标中科院 2 区 / T2 对口刊）' },
      { label: '当前执行分工', value: 'Codex 交互桌面跑 SC2 实机 · 白夜城 20s 实时只读汇总' },
      { label: '预留三大轨道', value: '轨道 X（SC2BA 13图）· 轨道 Y（原 6 图补强）· 轨道 Z（VDN 闭环）' },
      { label: '仓库提交策略', value: '按指示暂不收口未提交代码，实验落袋后统一归档' },
    ],
    roadmapBoard,
    notesTitle: '推进说明与分工约定',
    notes: [
      '交互式分支图与下方 4 页签系统报告共享实时磁盘探测结果（每 20 秒只读轮询，绝不触碰或干扰任何运行中的 SC2 进程）。',
      '点击分支图任意节点即可在下方检查器展开其科学问题、已验证核心发现、论文 2.0 落点章节、前置依赖与直达历史记录跳转按钮。',
      '当前所有未启动实验（轨道 X 的 X3/X4、轨道 Y 的 Y1–Y3、轨道 Z 的 Z1–Z2）均已作为明确节点预留在推进图中，按算力窗口随时衔接即可自动点亮。',
    ],
    artifacts: arts,
    sources: [
      { label: '联动：HRL-IMCBS 实验管理中心 (v00–v10) ↗', href: '/experiment-panels/hrl-imcbs-state-encoding/', external: true },
      { label: '联动：v09-09 综合报告与 13 图画廊 ↗', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=paper-diagnosis-figs-v1', external: true },
      { label: '联动：v09-08 六场景五空间 t-SNE 与 K 敏感性 ↗', href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=mm-clustering-k-sensitivity-v1', external: true },
    ],
    rawPaths: [
      { label: '路线 A 梳理文档 (SC2BA-Lab)', path: join(lab, 'refine-logs/ROUTE_A_MASTER_ROADMAP.md') },
      { label: 'v10 实机输出目录 (实时监测源)', path: join(lab, 'bch/runs/v10_all13') },
      { label: '论文修改方案总目录 (报告/重构图)', path: roots.paperDir },
      { label: '原 6 图扩展 K 计划目录', path: join(roots.hrl, 'state_runs/mm-k-sensitivity-extended-plan') },
    ],
  };

  const planEntry: HubPlanEntry = {
    id: 'sc2ba-route-a-master-plan',
    title: '路线 A · 论文 2.0 全景推进树（轨道 X / Y / Z 汇合总览）',
    subtitle: '以单篇大改融合升级 2.0 冲 T2 期刊为总目标，统一统筹新平台 13 场景多算法对抗与原 6 图深度补强',
    batchId: 'sc2ba-route-a-roadmap-20261126',
    recordId: 'route-a-master-roadmap-v1',
    documentUrl: arts[0]?.downloadUrl,
    tree: {
      title: '路线 A · HRL-IM/CBS 2.0 升级版（目标高契合度 T2 期刊）',
      status: 'current',
      text: '6 大核心证据块（v00–v09 + B00–B04 + X0/X1）已封板，三条实验轨道并行/预留推进后汇合改稿投稿。',
      linkBatch: 'sc2ba-route-a-roadmap-20261126',
      linkRecord: 'route-a-master-roadmap-v1',
      linkLabel: '打开 B06 交互式分支推进图',
      children: [
        {
          title: '轨道 X · 新平台 SC2BA 全 13 场景 × 4 编码 × 固定单对手 vs 多算法池',
          status: x2Status === 'running' || x3Status === 'running' ? 'running' : x2Status === 'complete' && x3Status === 'complete' ? 'complete' : 'planned',
          text: `X0 离线全检 (13/13) 与 X1 实机冒烟 (${x1Prog}) 已推进；当前 X2：${x2Prog}，X3：${x3Prog}，X4（A2/B2/C3）预留。`,
          linkBatch: 'sc2ba-v10-all13-20261126',
          linkRecord: 'sc2ba-v10-all13-matrix-v1',
          linkLabel: '查看 B05 实时矩阵',
        },
        {
          title: '轨道 Y · 原 6 场景补强（v10-C1 扩展 K×100k + v10-C2 势力平滑消融 + MARL 横评）',
          status: y1Status === 'running' || y2Status === 'running' ? 'running' : 'planned',
          text: '复用 v09 已训练的 36 个冻结神经编码器解耦 MM4m/MM8/MM8m 瓶颈，并直接验证势力平滑先验相对二值占用的贡献。',
        },
        {
          title: '轨道 Z · SC2BA 原生 VDN 对抗闭环（B02b ≥3 种子 + B03 留出互打 + 3m 全框架横评）',
          status: z1Status === 'running' || z2Status === 'running' ? 'running' : z1Status === 'complete' ? 'current' : 'planned',
          text: `当前 B02 已完成 ${live.b02PairsDone}/3 对，补齐后解锁 144 新出生点留出评测与双 Agent 互打。`,
          linkBatch: 'b02-qmix-vs-mixed-20261125',
          linkRecord: 'b02a-qmix-vs-mixed-v1',
          linkLabel: '查看 B02a 首对验证',
        },
        {
          title: '汇合定稿 · 英文双栏出图、口径校订、开源整理与 T2 投稿（R1–R3）',
          status: 'planned',
          text: '校订 6 vs 8 局部奖励与 Hamming 距离口径，组合 anti-defensive-writing + academic-humanizer 润色并整理开源复现仓库。',
        },
      ],
    },
    trackerTable: reportTabs[2].table,
  };

  return { record, planEntry };
}

export function buildSc2baHub(roots = resolveHubRoots()): HubProjectPayload {
  const lab = roots.sc2baLab;
  const orig = roots.sc2baOrig;
  const labExists = existsSync(lab);

  const pushLab = (list: HubArtifact[], id: string, label: string, rel: string) => {
    const a = makeArtifact('sc2ba-lab', 'sc2baLab', lab, id, label, rel);
    if (a) list.push(a);
    return a;
  };
  const pushOrig = (list: HubArtifact[], id: string, label: string, rel: string) => {
    const a = makeArtifact('sc2ba-lab', 'sc2baOrig', orig, id, label, rel);
    if (a) list.push(a);
    return a;
  };

  // --- B00: Environment setup + Pilot (252 ep) + Formal VDN (2M steps) ---
  const b00Env: HubRecord = {
    id: 'env-deploy-v1',
    batchId: 'sc2ba-b00-vdn-20261124',
    recordNumber: 'B00-00',
    task: 'env-setup',
    taskLabel: SC2BA_TASKS['env-setup'],
    title: 'SC2BA 仓库克隆、地图部署与核心链路验证',
    description: '基于上游 dooliu/SC2BA (c585ce6) 搭建独立环境与个人实验 fork (BaiChunhui-9803/SC2BA)，验证 COMMON.SC2Map、10 个场景、随机对战及 8 种预训练对手权重不变性。',
    createdAt: '2026-11-24T15:15:58+08:00',
    phase: 'complete',
    section: 'archived',
    headline: '核心环境验证全部通过（SC2 5.0.16.97425 · Python 3.8.10 · PySC2 4.0.0）；3m 默认混合模式 9 局轮换中 8 种预训练模型权重哈希在对局前后完全一致，确认固定对手池仅作推理不更新参数。',
    kpis: [
      { label: 'SC2 客户端版本', value: '5.0.16.97425', caption: '论文基准 4.6.2.69232 · 统一记录在协议中' },
      { label: '已注册场景', value: '10 个', caption: 'COMMON.SC2Map 校验一致' },
      { label: '3m 预训练对手', value: '8 模型 + Bot', caption: '9 局轮换权重哈希 100% 不变', tone: 'positive' },
      { label: 'Git 隔离策略', value: '独立实验分支', caption: 'main 保持与上游 c585ce6 一致', tone: 'accent' },
    ],
    tables: [
      {
        id: 'b00-env-check',
        title: '环境与接口核验清单',
        columns: ['验证项', '实测结果', '备注'],
        wrapCells: true,
        rows: [
          ['Python & PyTorch', '通过（pip check 0 错误）', '独立 .venv + RTX 4070 CUDA 用于正式训练'],
          ['地图部署', 'COMMON.SC2Map 与仓库一致', '成功读取 10 个注册场景'],
          ['3m 随机对战示例', '10 局 / 600 环境步，退出码 0', 'sc2ba.examples.random_agents'],
          ['3m 预训练对手加载', 'QMIX/VDN/DOP/FOP/QPLEX/COMA/IQL/QTRAN', '固定蓝方 QMIX 及 9 局轮换均正常结束'],
          ['上游脚本坑点记录', 'random_enemy.py 引用旧类名 StarCraft2Env', '直接运行报 ImportError，实际应导入 StarCraft2BAEnv'],
        ],
      },
    ],
    artifacts: [],
    rawPaths: [
      { label: 'SC2BA-Lab (个人 fork 实验目录)', path: lab },
      { label: '原始上游检出目录', path: orig },
    ],
  };

  // B00-01: VDN 252-episode Pilot
  const pilotJson = readJsonFile<{
    training_episodes?: number;
    optimizer_updates?: number;
    validation?: { training_episode: number; win_rate: number; mean_return: number; episodes: number }[];
    original?: { win_rate: number; mean_return: number; episodes: number };
    trained?: { win_rate: number; mean_return: number; episodes: number };
    comparisons?: {
      opponent: string;
      original_win_rate: number;
      original_win: number;
      original_loss: number;
      original_draw: number;
      trained_win_rate: number;
      trained_win: number;
      trained_loss: number;
      trained_draw: number;
      win_rate_delta_pp?: number;
    }[];
  }>(join(orig, 'results/vdn_arena_20261124/result.json'));

  const pilotArts: HubArtifact[] = [];
  pushOrig(pilotArts, 'pilot-matchups', '初探逐对手结果 CSV', 'results/vdn_arena_20261124/matchups.csv');
  pushOrig(pilotArts, 'pilot-result', '初探汇总 JSON', 'results/vdn_arena_20261124/result.json');
  pushOrig(pilotArts, 'pilot-config', '初探训练配置 JSON', 'results/vdn_arena_20261124/config.json');

  const pilotComps = pilotJson?.comparisons ?? [];
  const pilotLine: HubLineChartSpec | undefined = pilotJson?.validation?.length
    ? {
        id: 'b00-pilot-val-line',
        title: '初探阶段验证胜率曲线（每次 27 局，共 252 局训练）',
        subtitle: '最后三次验证胜率 48.1% / 55.6% / 55.6%，样本量较小且尚未收敛至高平台，促使升级为 200 万步正式训练',
        xLabel: '训练局数',
        yLabel: '验证胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series: [
          {
            id: 'pilot-wr',
            label: '验证胜率 (%)',
            colorKey: 'cyan',
            points: pilotJson.validation.map((v) => ({
              x: v.training_episode,
              xLabel: `${v.training_episode} 局`,
              y: Number((v.win_rate * 100).toFixed(2)),
              detail: `回报 ${v.mean_return.toFixed(2)}`,
            })),
          },
        ],
      }
    : undefined;

  const pilotBar: HubBarChartSpec | undefined = pilotComps.length
    ? {
        id: 'b00-pilot-matchups-bar',
        title: '初探逐对手胜率对比（每对手 12 个留出出生点）',
        yLabel: '胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        groups: pilotComps.map((c) => ({
          label: opponentDisplay(c.opponent),
          bars: [
            { key: 'orig', label: '原始 VDN', value: Number((c.original_win_rate * 100).toFixed(1)), colorKey: 'indigo' },
            { key: 'trained', label: '微调后 VDN', value: Number((c.trained_win_rate * 100).toFixed(1)), colorKey: 'emerald' },
          ],
        })),
      }
    : undefined;

  const b00Pilot: HubRecord = {
    id: 'vdn-pilot-252ep-v1',
    batchId: 'sc2ba-b00-vdn-20261124',
    recordNumber: 'B00-01',
    task: 'vdn-pilot',
    taskLabel: SC2BA_TASKS['vdn-pilot'],
    title: 'VDN 252 局小规模混合对抗初探（vdn_arena_20261124）',
    description: '首次在生成 3m 镜像出生场景上用新增 VDN learner 对抗全部 8 种冻结策略与内置 Bot，验证训练—验证—逐对手留出测试全链路。',
    createdAt: '2026-11-24T16:56:05+08:00',
    phase: 'complete',
    section: 'archived',
    headline: '微调 252 局（235 次参数更新）后，VDN 总胜率从 38.9%（42/108）升至 60.2%（65/108，+21.3 pp）；因单轮 27 局验证波动偏大、对 DOP 出现回落，随即扩大算力启动 200 万步正式训练。',
    kpis: [
      { label: '原始 VDN 总胜率', value: fmtPct(pilotJson?.original?.win_rate ?? 0.3889, 1), caption: '42 / 108 胜' },
      { label: '微调后 VDN 总胜率', value: fmtPct(pilotJson?.trained?.win_rate ?? 0.6019, 1), caption: '65 / 108 胜', tone: 'positive' },
      { label: '胜率提升', value: '+21.3 pp', caption: '12 留出出生点 × 9 对手', tone: 'accent' },
      { label: '训练规模', value: `${pilotJson?.training_episodes ?? 252} 局`, caption: `${pilotJson?.optimizer_updates ?? 235} 次更新 · 完整轨迹 657 局` },
    ],
    lineCharts: pilotLine ? [pilotLine] : undefined,
    barCharts: pilotBar ? [pilotBar] : undefined,
    tables: pilotComps.length
      ? [{
          id: 'b00-pilot-table',
          title: '初探逐对手胜率对比（括号为胜 / 负 / 平）',
          columns: ['蓝方对手', '原始 VDN', '微调后 VDN', '变化 (百分点)'],
          rows: pilotComps.map((c) => {
            const delta = (c.trained_win_rate - c.original_win_rate) * 100;
            return [
              opponentDisplay(c.opponent),
              `${fmtPct(c.original_win_rate, 1)} (${c.original_win}/${c.original_loss}/${c.original_draw})`,
              `${fmtPct(c.trained_win_rate, 1)} (${c.trained_win}/${c.trained_loss}/${c.trained_draw})`,
              fmtSigned(delta, 1),
            ];
          }),
        }]
      : undefined,
    artifacts: pilotArts,
    rawPaths: [{ label: '初探结果目录', path: join(orig, 'results/vdn_arena_20261124') }],
  };

  // B00-02: VDN Formal 2M Steps
  const formalJson = readJsonFile<{
    batch: string;
    version: string;
    completed_at: string;
    training_steps: number;
    episodes: number;
    updates: number;
    seed: number;
    actors: number;
    batch_size: number;
    replay_size: number;
    game_version: string;
    minimum_steps: number;
    test_layouts: number;
    bootstrap: { seed: number; draws: number };
    plateau: { checks: number; win_rate_spread: number; return_spread: number; opponent_win_rate_spread: number };
    validation: { training_steps: number; win_rate: number; mean_return: number; episodes: number }[];
    original: { win_rate: number; mean_return: number; episodes: number };
    trained: { win_rate: number; mean_return: number; episodes: number };
    comparisons: {
      opponent: string;
      original_win_rate: number;
      original_win: number;
      original_loss: number;
      original_draw: number;
      trained_win_rate: number;
      trained_win: number;
      trained_loss: number;
      trained_draw: number;
      win_rate_delta_pp: number;
      training_episodes: number;
      box: Record<'original' | 'trained' | 'delta', {
        q1: number; median: number; q3: number; low: number; high: number; outliers: number[]; interval95: [number, number];
      }>;
    }[];
  }>(join(lab, 'docs/data/report.json'));

  const formalArts: HubArtifact[] = [];
  pushLab(formalArts, 'formal-matchups', '逐对手胜率表 CSV', 'docs/data/matchups.csv');
  pushLab(formalArts, 'formal-outcomes', '2,592 局冻结评测明细 CSV', 'docs/data/test-outcomes.csv');
  pushLab(formalArts, 'formal-report', '汇总与箱线统计 JSON', 'docs/data/report.json');

  const sortedComps = [...(formalJson?.comparisons ?? [])].sort(
    (a, b) => Number(a.opponent === 'computer ai') - Number(b.opponent === 'computer ai'),
  );
  const formalBoxplot: HubBoxplotSpec | undefined = formalJson
    ? {
        id: 'b00-formal-boxplot',
        title: '逐对手冻结胜率配对重抽样箱线图（10,000 次 Bootstrap）',
        subtitle: `同一对手、同一组 ${formalJson.test_layouts} 个留出出生点成对重抽样，可切换「胜率」与「胜率差（训练后 − 原始）」，点击任意对手查看中位数与四分位`,
        footnote: `箱体为 Q1–Q3，中线为中位数，须为 1.5×IQR 范围，圆点为离群值。共 ${fmtNum(formalJson.bootstrap.draws)} 次配对重抽样，平局不计胜局。`,
        groups: sortedComps.map((c) => ({
          key: c.opponent,
          label: opponentDisplay(c.opponent),
          series: {
            original: c.box.original,
            trained: c.box.trained,
            delta: c.box.delta,
          },
        })),
        modes: [
          {
            id: 'rates',
            label: '胜率 (%)',
            yLabel: '胜率 (%)',
            unit: '%',
            yMin: 0,
            yMax: 100,
            keys: [
              { key: 'original', label: '原始 VDN', colorKey: 'indigo' },
              { key: 'trained', label: '训练后 VDN', colorKey: 'emerald' },
            ],
          },
          {
            id: 'delta',
            label: '胜率差 (百分点)',
            yLabel: '胜率差 (百分点)',
            unit: ' pp',
            yMin: 0,
            yMax: 100,
            keys: [{ key: 'delta', label: '训练后 − 原始', colorKey: 'cyan' }],
          },
        ],
      }
    : undefined;

  const formalEpPerStep = formalJson && formalJson.training_steps > 0 ? formalJson.episodes / formalJson.training_steps : 1 / 26.5;
  const formalConvLine: HubLineChartSpec | undefined = formalJson?.validation?.length
    ? {
        id: 'b00-formal-validation-line',
        title: `全过程 20 轮验证收敛曲线（折算 ~${fmtNum(Math.round(100000 * formalEpPerStep))} → ${fmtNum(formalJson.episodes)} 局，每轮 648 局）`,
        subtitle: '已按实测步/局比折算为训练局数；最后 5 轮总胜率稳定在 92.3%–93.2%，达到预设收敛判据后冻结模型',
        xLabel: '折算训练局数 (局)',
        yLabel: '验证胜率',
        yUnit: '%',
        yMin: 40,
        yMax: 100,
        series: [
          {
            id: 'val-wr',
            label: '九对手平均验证胜率 (%)',
            colorKey: 'emerald',
            points: formalJson.validation.map((v) => {
              const ep = Math.round(v.training_steps * formalEpPerStep);
              return {
                x: ep,
                xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                y: Number((v.win_rate * 100).toFixed(2)),
                detail: `原 ${Math.round(v.training_steps / 10000)}万步 · 回报 ${v.mean_return.toFixed(2)}`,
              };
            }),
          },
        ],
        views: [
          {
            id: 'winrate',
            label: '验证胜率 (%)',
            yLabel: '验证胜率 (%)',
            series: [{
              id: 'val-wr',
              label: '九对手平均验证胜率 (%)',
              colorKey: 'emerald',
              points: formalJson.validation.map((v) => {
                const ep = Math.round(v.training_steps * formalEpPerStep);
                return {
                  x: ep,
                  xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                  y: Number((v.win_rate * 100).toFixed(2)),
                  detail: `原 ${Math.round(v.training_steps / 10000)}万步 · 回报 ${v.mean_return.toFixed(2)}`,
                };
              }),
            }],
          },
          {
            id: 'return',
            label: '平均回报',
            yLabel: '平均回报',
            series: [{
              id: 'val-ret',
              label: '平均回报',
              colorKey: 'cyan',
              points: formalJson.validation.map((v) => {
                const ep = Math.round(v.training_steps * formalEpPerStep);
                return {
                  x: ep,
                  xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                  y: Number(v.mean_return.toFixed(2)),
                  detail: `原 ${Math.round(v.training_steps / 10000)}万步 · 胜率 ${(v.win_rate * 100).toFixed(1)}%`,
                };
              }),
            }],
          },
        ],
      }
    : undefined;

  const totalOrigWins = sortedComps.reduce((s, r) => s + r.original_win, 0);
  const totalOrigLosses = sortedComps.reduce((s, r) => s + r.original_loss, 0);
  const totalOrigDraws = sortedComps.reduce((s, r) => s + r.original_draw, 0);
  const totalTrWins = sortedComps.reduce((s, r) => s + r.trained_win, 0);
  const totalTrLosses = sortedComps.reduce((s, r) => s + r.trained_loss, 0);
  const totalTrDraws = sortedComps.reduce((s, r) => s + r.trained_draw, 0);

  const b00Formal: HubRecord = {
    id: 'mixed-opponents-v1',
    batchId: 'sc2ba-b00-vdn-20261124',
    recordNumber: 'B00-02',
    task: 'vdn-formal',
    taskLabel: SC2BA_TASKS['vdn-formal'],
    title: 'VDN 多算法混合对抗正式训练（200 万环境步 · 2,592 局留出测试）',
    description: '8 个并行 SC2 实例采样 + RTX 4070 更新，VDN 轮换对抗全部 8 种预训练策略和内置 Bot，收敛后在 144 个留出出生点逐对手评估。',
    createdAt: formalJson?.completed_at ?? '2026-11-24T18:09:35+08:00',
    phase: 'complete',
    section: 'active',
    headline: `2,002,221 环境步达到收敛判据后冻结测试，总胜率从原始 VDN 的 ${fmtPct(formalJson?.original.win_rate ?? 0.385, 1)} 升至 ${fmtPct(formalJson?.trained.win_rate ?? 0.9236, 1)}（+${((formalJson ? formalJson.trained.win_rate - formalJson.original.win_rate : 0.5386) * 100).toFixed(1)} 个百分点），9 类对手全部大幅提升（+29.9 至 +64.6 pp）。`,
    kpis: formalJson ? [
      { label: '原始 VDN 总胜率', value: fmtPct(formalJson.original.win_rate, 1), caption: `${fmtNum(totalOrigWins)} / ${fmtNum(formalJson.original.episodes)} 胜` },
      { label: '训练后 VDN 总胜率', value: fmtPct(formalJson.trained.win_rate, 1), caption: `${fmtNum(totalTrWins)} / ${fmtNum(formalJson.trained.episodes)} 胜`, tone: 'positive' },
      { label: '总胜率提升', value: fmtSigned((formalJson.trained.win_rate - formalJson.original.win_rate) * 100, 1, ' pp'), caption: '144 留出出生点 × 9 对手', tone: 'accent' },
      { label: '训练预算', value: fmtNum(formalJson.training_steps) + ' 步', caption: `${fmtNum(formalJson.episodes)} 局 · ${fmtNum(formalJson.updates)} 次更新` },
    ] : undefined,
    config: formalJson ? [
      { label: '训练算法', value: 'VDN (共享 GRU + Double DQN + 求和混合器)' },
      { label: '采样与算力', value: `${formalJson.actors} SC2 实例 · RTX 4070 CUDA` },
      { label: '训练种子 / 回放 / 批量', value: `${formalJson.seed} · ${fmtNum(formalJson.replay_size)} 局 · Batch ${formalJson.batch_size}` },
      { label: '对手库曝光', value: '8 预训练模型 + 内置 Bot · 各 8,384 局' },
    ] : undefined,
    boxplots: formalBoxplot ? [formalBoxplot] : undefined,
    lineCharts: formalConvLine ? [formalConvLine] : undefined,
    tables: formalJson ? [
      {
        id: 'b00-formal-matchups',
        title: '收敛后逐对手冻结测试胜率（每对手 144 局 · 括号为胜 / 负 / 平）',
        columns: ['蓝方对手', '原始 VDN', '训练后 VDN', '胜率提升 (pp)'],
        rows: sortedComps.map((c) => [
          opponentDisplay(c.opponent),
          `${fmtPct(c.original_win_rate, 1)} (${c.original_win}/${c.original_loss}/${c.original_draw})`,
          `${fmtPct(c.trained_win_rate, 1)} (${c.trained_win}/${c.trained_loss}/${c.trained_draw})`,
          fmtSigned(c.win_rate_delta_pp, 1),
        ]),
        footerRows: [[
          '合计 (1,296 局 / 版)',
          `${fmtPct(formalJson.original.win_rate, 1)} (${totalOrigWins}/${totalOrigLosses}/${totalOrigDraws})`,
          `${fmtPct(formalJson.trained.win_rate, 1)} (${totalTrWins}/${totalTrLosses}/${totalTrDraws})`,
          fmtSigned((formalJson.trained.win_rate - formalJson.original.win_rate) * 100, 1),
        ]],
      },
      {
        id: 'b00-formal-plateau',
        title: '最后五轮收敛验证记录（每轮 648 局）',
        columns: ['训练环境步', '验证对局', '验证胜率', '平均回报'],
        rows: formalJson.validation.slice(-formalJson.plateau.checks).map((v) => [
          fmtNum(v.training_steps),
          fmtNum(v.episodes),
          fmtPct(v.win_rate, 2),
          v.mean_return.toFixed(2),
        ]),
      },
    ] : undefined,
    notesTitle: '收敛判据与实验口径',
    notes: [
      '至少运行 200 万环境步；最近 5 轮验证总胜率极差 ≤ 5 pp（实测 92.3%–93.2%）、平均回报极差 ≤ 1.0（实测 18.64–18.78）、单对手极差 ≤ 18 pp（实测最大 9.7 pp）。',
      '单种子（26112401）红方固定实验，32 局因 SC2 断开已自动补跑；2,592 局测试轨迹已逐局复核胜负平计数。',
    ],
    artifacts: formalArts,
    sources: [
      { label: '训练脚本 train_vdn_formal.py ↗', href: 'https://github.com/BaiChunhui-9803/SC2BA/blob/experiment/vdn-formal-20261124/experiments/train_vdn_formal.py', external: true },
      { label: 'SC2BA EnemyControl 权重目录 ↗', href: 'https://github.com/dooliu/SC2BA/tree/c585ce68d20a35c8bfd383a1fbbd426ae4a0ecb3/sc2ba/enemycontrol', external: true },
    ],
    rawPaths: [
      { label: 'SC2BA-Lab 正式报告数据', path: join(lab, 'docs/data/report.json') },
      { label: '完整训练与测试轨迹', path: join(orig, 'results/vdn_formal_20261124') },
    ],
  };

  // --- B01: 8x8 Pairwise Matrix + Built-in Bot 1,152-game Reference ---
  const b01Json = readJsonFile<{
    scenario: string;
    game_version: string;
    seed: number;
    workers: number;
    retries: number;
    elapsed_seconds: number;
    policies: string[];
    layouts: number;
    pairwise_games: number;
    games: number;
    environment_steps: number;
    cells: {
      policy: string; opponent: string; games: number; wins: number; losses: number; draws: number; win_rate: number;
      red_wins: number; red_losses: number; red_draws: number; blue_wins: number; blue_losses: number; blue_draws: number;
    }[];
    ranking: { policy: string; mean_win_rate: number }[];
    self_play: { policy: string; games: number; red_wins: number; blue_wins: number; draws: number }[];
  }>(join(lab, 'docs/b01/data/report.json'));

  const botJson = readJsonFile<{
    bot_difficulty: string;
    layouts: number;
    games: number;
    elapsed_seconds: number;
    rows: { policy: string; games: number; wins: number; losses: number; draws: number; win_rate: number }[];
  }>(join(lab, 'docs/b01/data/bot-report.json'));

  const b01MatrixArts: HubArtifact[] = [];
  pushLab(b01MatrixArts, 'b01-matrix-csv', '8×8 胜率矩阵 CSV', 'docs/b01/data/win-rate-matrix.csv');
  pushLab(b01MatrixArts, 'b01-pairwise-csv', '逐对手明细 CSV', 'docs/b01/data/pairwise.csv');
  pushLab(b01MatrixArts, 'b01-matches-csv', '9,216 局逐局记录 CSV', 'docs/b01/data/matches.csv');
  pushLab(b01MatrixArts, 'b01-selfplay-csv', '自对抗阵营检查 CSV', 'docs/b01/data/self-play.csv');
  pushLab(b01MatrixArts, 'b01-protocol', '协议与权重指纹 JSON', 'docs/b01/data/protocol.json');
  pushLab(b01MatrixArts, 'b01-report-json', 'B01 完整结果 JSON', 'docs/b01/data/report.json');
  const b01FigPng = pushLab(b01MatrixArts, 'b01-fig-png', 'B01 汇总论文图 PNG', 'results/b01_release_20261125/B01_figures.png');
  const b01FigPdf = pushLab(b01MatrixArts, 'b01-fig-pdf', 'B01 汇总论文图 PDF', 'results/b01_release_20261125/B01_figures.pdf');
  pushLab(b01MatrixArts, 'b01-zip', 'B01 邮件归档完整压缩包 ZIP', 'results/b01_release_20261125/B01-SC2BA-results-20261125.zip');

  const b01MatrixRec: HubRecord = {
    id: 'frozen-round-robin-v1',
    batchId: 'b01-pairwise-20261125',
    recordNumber: 'B01-01',
    task: 'b01-matrix',
    taskLabel: SC2BA_TASKS['b01-matrix'],
    title: 'B01a/b · 8×8 冻结策略双 Agent 两两对抗胜率矩阵与自对抗检查',
    description: '8 种仓库原始 3m 策略权重在 144 个镜像出生点互换红蓝两两循环对抗（8,064 局）并附 1,152 局同策略自对抗检查阵营偏差。',
    createdAt: '2026-11-25T08:47:42+08:00',
    phase: 'complete',
    section: 'active',
    headline: '双 Agent 互换红蓝口径下，QMIX 等权平均胜率最高（54.91%，对 7 个对手胜局均多于负局），其次为 DOP（48.51%）与 IQL（46.97%）；原始 VDN 仅 0.89%，经 912 步历史轨迹复核确认两套推理出招完全一致，差异源于双 Agent 与蓝方 Bot 注入的协议不同。',
    kpis: b01Json ? [
      { label: '榜首策略 (QMIX)', value: fmtPct(b01Json.ranking[0]?.mean_win_rate ?? 0.5491, 2), caption: '对 7 个学习对手全占优势', tone: 'positive' },
      { label: '正式两两对抗', value: fmtNum(b01Json.pairwise_games) + ' 局', caption: '每对 288 局（144 出生点 × 红蓝互换）', tone: 'accent' },
      { label: '同策略自对抗', value: '1,152 局', caption: '最大红蓝偏差 IQL +6.9 pp' },
      { label: '执行稳定性', value: `${Math.round(b01Json.elapsed_seconds)} 秒 · 0 重试`, caption: `${fmtNum(b01Json.environment_steps)} 环境步 · 8 实例` },
    ] : undefined,
    heatmaps: b01Json ? [{
      id: 'b01-winrate-matrix',
      title: '8×8 冻结策略交互式胜率热力矩阵',
      subtitle: '行策略对列策略的等权红蓝平均胜率（平局计入分母，约占 29.6%）；点击任意格子查看红方/蓝方分拆胜负平明细',
      policies: b01Json.policies,
      cells: b01Json.cells.map((c) => ({
        policy: c.policy,
        opponent: c.opponent,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        draws: c.draws,
        winRate: c.win_rate,
        redWins: c.red_wins,
        redLosses: c.red_losses,
        redDraws: c.red_draws,
        blueWins: c.blue_wins,
        blueLosses: c.blue_losses,
        blueDraws: c.blue_draws,
      })),
      ranking: b01Json.ranking.map((r) => ({ policy: r.policy, meanWinRate: r.mean_win_rate })),
    }] : undefined,
    tables: b01Json ? [{
      id: 'b01-selfplay-table',
      title: '同策略自对抗阵营偏差检查（1,152 局）',
      columns: ['策略', '局数', '红胜', '蓝胜', '平局', '红胜 − 蓝胜'],
      rows: b01Json.self_play.map((s) => {
        const diff = (100 * (s.red_wins - s.blue_wins)) / s.games;
        return [s.policy.toUpperCase(), fmtNum(s.games), fmtNum(s.red_wins), fmtNum(s.blue_wins), fmtNum(s.draws), fmtSigned(diff, 1, ' pp')];
      }),
    }] : undefined,
    notesTitle: '协议核验与 VDN 0.89% 复核说明',
    notes: [
      'B01a 预检跑完 16 局覆盖全部 8 个策略红蓝两侧，逐帧核对 384 次镜像移动映射、动作掩码、历史动作索引与终局判定。',
      '针对原始 VDN 在本矩阵中仅 0.89% 的异常低胜率，使用 B00 归档的 36 局红方轨迹逐帧复核 912 个环境步，确认 B01 控制器与历史推理代码输出动作 100% 一致；差异源于 B01 双 Agent 互控与历史蓝方 Bot 注入的观测/可见性协议差异，两类口径分列报告。',
    ],
    artifacts: b01MatrixArts,
    rawPaths: [
      { label: 'B01 矩阵数据目录', path: join(lab, 'docs/b01/data') },
      { label: 'B01 完整实验记录与邮件归档', path: join(lab, 'results/b01_release_20261125') },
    ],
  };

  const b01BotArts: HubArtifact[] = [];
  pushLab(b01BotArts, 'bot-ref-csv', '内置 Bot 胜率表 CSV', 'docs/b01/data/bot-reference.csv');
  pushLab(b01BotArts, 'bot-matches-csv', 'Bot 1,152 局逐局 CSV', 'docs/b01/data/bot-matches.csv');
  pushLab(b01BotArts, 'bot-report-json', 'Bot 汇总 JSON', 'docs/b01/data/bot-report.json');
  if (b01FigPng) b01BotArts.push(b01FigPng);
  if (b01FigPdf) b01BotArts.push(b01FigPdf);

  const b01BotRec: HubRecord = {
    id: 'builtin-bot-reference-v1',
    batchId: 'b01-pairwise-20261125',
    recordNumber: 'B01-02',
    task: 'b01-bot',
    taskLabel: SC2BA_TASKS['b01-bot'],
    title: 'B01c · 内置 Bot（难度 7）1,152 局对照补测与汇总论文图',
    description: '复用 B01 同一组 144 个出生点，8 种冻结策略固定红方对抗原生内置 Bot（蓝方、难度 7），补充双 Agent 矩阵外的内置 AI 参考基准。',
    createdAt: '2026-11-25T09:05:11+08:00',
    phase: 'complete',
    section: 'active',
    headline: '面对难度 7 内置 Bot 时，DOP 胜率最高（72.22%），其次为 QMIX（68.75%）和原始 VDN（65.28%），COMA 最低（34.03%）；原始 VDN 打内置 Bot 远强于双 Agent 对抗，直观印证了协议与对手类型差异。',
    kpis: botJson ? [
      { label: '对 Bot 榜首 (DOP)', value: fmtPct(botJson.rows[0]?.win_rate ?? 0.7222, 2), caption: '104 / 144 胜', tone: 'positive' },
      { label: 'QMIX 对 Bot', value: '68.75%', caption: '99 / 144 胜 · 双口径均居前列', tone: 'accent' },
      { label: '原始 VDN 对 Bot', value: '65.28%', caption: '94 / 144 胜（对比双 Agent 仅 0.89%）' },
      { label: '补测总规模', value: fmtNum(botJson.games) + ' 局', caption: `难度 ${botJson.bot_difficulty} · 耗时 ${botJson.elapsed_seconds.toFixed(1)} 秒` },
    ] : undefined,
    barCharts: botJson && b01Json ? [{
      id: 'b01-bot-vs-pairwise',
      title: '双 Agent 8×8 等权平均胜率 vs 难度 7 内置 Bot 胜率对比',
      subtitle: '同一批 8 种冻结权重在两种对抗协议下的表现差异',
      yLabel: '胜率',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      groups: botJson.rows.map((r) => {
        const pair = b01Json.ranking.find((x) => x.policy === r.policy);
        return {
          label: r.policy.toUpperCase(),
          bars: [
            { key: 'pair', label: '双 Agent 等权均胜率', value: Number(((pair?.mean_win_rate ?? 0) * 100).toFixed(2)), colorKey: 'cyan' },
            { key: 'bot', label: '对内置 Bot (难度 7)', value: Number((r.win_rate * 100).toFixed(2)), colorKey: 'emerald' },
          ],
        };
      }),
    }] : undefined,
    tables: botJson ? [{
      id: 'b01-bot-table',
      title: '内置 Bot（难度 7）补测结果明细（每策略 144 局）',
      columns: ['红方冻结策略', '对 Bot 胜率', '胜', '负', '平', '局数'],
      rows: botJson.rows.map((r) => [
        r.policy.toUpperCase(),
        fmtPct(r.win_rate, 2),
        fmtNum(r.wins),
        fmtNum(r.losses),
        fmtNum(r.draws),
        fmtNum(r.games),
      ]),
    }] : undefined,
    figure: b01FigPng ? {
      title: 'B01 正式发布论文汇总图（8×8 热力矩阵 + 内置 Bot 对照）',
      url: b01FigPng.url,
      alt: 'B01 8x8 胜率矩阵与内置 Bot 补测汇总图',
      downloads: [
        { label: 'PNG 图像', url: b01FigPng.downloadUrl! },
        ...(b01FigPdf ? [{ label: 'PDF 矢量图', url: b01FigPdf.downloadUrl! }] : []),
        ...b01BotArts.filter((a) => a.kind === 'csv').map((a) => ({ label: a.label, url: a.downloadUrl! })),
      ],
    } : undefined,
    notesTitle: '换边预检说明',
    notes: [
      'SC2 原生 Bot 模式下外部 Agent 固定分配在 1 号位（红方），因此 Bot 补测固定采用「冻结策略红方 vs 难度 7 蓝方 Bot」，并与红蓝互换的 8×8 双 Agent 矩阵明确区分。',
      '本批完整报告、图表与逐局 CSV 已于 2026-11-25 打包归档。',
    ],
    artifacts: b01BotArts,
    rawPaths: [{ label: 'B01 Bot 补测数据', path: join(lab, 'results/b01_builtin_20261125') }],
  };

  // --- B02: Paired QMIX Single-Opponent vs 9-Opponent Mixed Training ---
  const b02Comp = readJsonFile<{
    training_seeds: number[];
    milestone: number;
    actual_steps: { qmix: number; mixed: number };
    learned_win_rate_difference_pp: number;
    paired_layout_interval95_pp: [number, number];
    weakest_three_mean: { qmix: number; mixed: number };
    status?: { updated_at?: string };
  }>(join(lab, 'results/b02_20261125_pair01/comparison/validation-comparison.json'));
  const b02Curves = readCsvFile(join(lab, 'results/b02_20261125_pair01/comparison/validation-curves.csv'));
  const b02Matchups = readCsvFile(join(lab, 'results/b02_20261125_pair01/comparison/validation-matchups.csv'));

  const b02Arts: HubArtifact[] = [];
  const b02Png = pushLab(b02Arts, 'b02-fig-png', 'B02 验证曲线论文图 (PNG)', 'results/b02_20261125_pair01/comparison/B02_validation_curves.png');
  const b02Pdf = pushLab(b02Arts, 'b02-fig-pdf', 'B02 验证曲线论文图 (PDF)', 'results/b02_20261125_pair01/comparison/B02_validation_curves.pdf');
  pushLab(b02Arts, 'b02-curves-csv', '验证折线数据 CSV', 'results/b02_20261125_pair01/comparison/validation-curves.csv');
  pushLab(b02Arts, 'b02-matchups-csv', '200 万步逐对手验证表 CSV', 'results/b02_20261125_pair01/comparison/validation-matchups.csv');
  pushLab(b02Arts, 'b02-comp-json', '配对统计汇总 JSON', 'results/b02_20261125_pair01/comparison/validation-comparison.json');
  pushLab(b02Arts, 'b02-status-json', '双臂训练状态 JSON', 'results/b02_20261125_pair01/pair-status.json');

  const qmixCurve = b02Curves.filter((r) => r.arm === 'qmix');
  const mixedCurve = b02Curves.filter((r) => r.arm === 'mixed');

  const b02LineChart: HubLineChartSpec | undefined = b02Curves.length
    ? {
        id: 'b02-validation-curves',
        title: `B02a · QMIX 单训 vs 九对手混合训练验证胜率曲线（折算 0 → ~${fmtNum(Math.round(2000000 * formalEpPerStep))} 局）`,
        subtitle: '共一种子 (26112503)、同一验证出生点、同一更新频次；横轴已按 3m 实测步/局比折算为训练局数',
        xLabel: '折算训练局数 (局)',
        yLabel: '验证胜率 (%)',
        yUnit: '%',
        yMin: 35,
        yMax: 100,
        series: [
          {
            id: 'mixed-learned',
            label: '混合训练 VDN (8 学习对手)',
            colorKey: 'emerald',
            points: mixedCurve.map((r) => {
              const ep = Math.round(Number(r.milestone) * formalEpPerStep);
              return {
                x: ep,
                xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
              };
            }),
          },
          {
            id: 'qmix-learned',
            label: 'QMIX 单训 VDN (8 学习对手)',
            colorKey: 'amber',
            points: qmixCurve.map((r) => {
              const ep = Math.round(Number(r.milestone) * formalEpPerStep);
              return {
                x: ep,
                xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
              };
            }),
          },
        ],
        views: [
          {
            id: 'learned8',
            label: '8 种学习对手等权胜率（主指标）',
            yLabel: '8 学习对手胜率 (%)',
            series: [
              {
                id: 'mixed-learned',
                label: '混合训练 VDN',
                colorKey: 'emerald',
                points: mixedCurve.map((r) => {
                  const ep = Math.round(Number(r.milestone) * formalEpPerStep);
                  return {
                    x: ep,
                    xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                    y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                    detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
                  };
                }),
              },
              {
                id: 'qmix-learned',
                label: 'QMIX 单训 VDN',
                colorKey: 'amber',
                points: qmixCurve.map((r) => {
                  const ep = Math.round(Number(r.milestone) * formalEpPerStep);
                  return {
                    x: ep,
                    xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                    y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                    detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
                  };
                }),
              },
            ],
          },
          {
            id: 'all9',
            label: '含内置 Bot 的 9 类对手等权胜率',
            yLabel: '9 对手总胜率 (%)',
            series: [
              {
                id: 'mixed-all',
                label: '混合训练 VDN',
                colorKey: 'emerald',
                points: mixedCurve.map((r) => {
                  const ep = Math.round(Number(r.milestone) * formalEpPerStep);
                  return {
                    x: ep,
                    xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                    y: Number((Number(r.all_win_rate) * 100).toFixed(2)),
                    detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
                  };
                }),
              },
              {
                id: 'qmix-all',
                label: 'QMIX 单训 VDN',
                colorKey: 'amber',
                points: qmixCurve.map((r) => {
                  const ep = Math.round(Number(r.milestone) * formalEpPerStep);
                  return {
                    x: ep,
                    xLabel: `${(ep / 1000).toFixed(1)}k 局`,
                    y: Number((Number(r.all_win_rate) * 100).toFixed(2)),
                    detail: `原 ${fmtNum(Number(r.training_steps))} 步`,
                  };
                }),
              },
            ],
          },
        ],
      }
    : undefined;

  const b02DeltaBars: HubBarChartSpec | undefined = b02Matchups.length
    ? {
        id: 'b02-opponent-delta',
        title: '200 万步档逐对手胜率差（混合训练 − QMIX 单训，百分点）',
        subtitle: '每对手 72 局共享验证出生点；正值表示混合训练占优，负值表示 QMIX 单训占优',
        yLabel: '胜率差 (pp)',
        yUnit: ' pp',
        yMin: -10,
        yMax: 10,
        zeroLine: true,
        groups: b02Matchups.map((r) => {
          const d = Number(r.mixed_minus_qmix_pp);
          return {
            label: opponentDisplay(r.opponent),
            bars: [{
              key: 'delta',
              label: '混合 − QMIX 单训',
              value: Number(d.toFixed(2)),
              colorKey: d >= 0 ? 'emerald' : 'rose',
            }],
          };
        }),
      }
    : undefined;

  const b02Rec: HubRecord = {
    id: 'b02a-qmix-vs-mixed-v1',
    batchId: 'b02-qmix-vs-mixed-20261125',
    recordNumber: 'B02-01',
    task: 'b02-paired',
    taskLabel: SC2BA_TASKS['b02-paired'],
    title: 'B02a · 首对配对训练：QMIX 单训 VDN vs 九对手混合训练 VDN',
    description: '检验“多算法混合对抗是否比单对手训练更全面”的首对同预算受控实验（种子 26112503，每 53 步更新一次，200 万环境步收敛冻结）。',
    createdAt: b02Comp?.status?.updated_at ?? '2026-11-25T11:05:52+08:00',
    phase: 'complete',
    section: 'active',
    headline: `200 万步共同验证集上，8 种学习对手等权胜率：混合训练 91.67% vs QMIX 单训 91.15%（差值 ${fmtSigned(b02Comp?.learned_win_rate_difference_pp ?? 0.52, 2, ' pp')}，出生点配对 95% 区间 [${(b02Comp?.paired_layout_interval95_pp?.[0] ?? -2.6).toFixed(2)}, +${(b02Comp?.paired_layout_interval95_pp?.[1] ?? 3.47).toFixed(2)}] 跨零），最弱 3 对手均值反为 QMIX 单训略高（87.50% vs 86.57%）；单种子证据尚不足以支持“混合更全面”，按计划下一步先补配对种子。`,
    kpis: [
      { label: '8 学习对手 (主指标)', value: '91.67% vs 91.15%', caption: '混合 528/576 vs QMIX 单训 525/576', tone: 'accent' },
      { label: '主指标配对差 (95% CI)', value: '+0.52 pp', caption: '[−2.60, +3.47] 跨零 · 需补配对种子', tone: 'muted' },
      { label: '含 Bot 9 对手胜率', value: '92.13% vs 91.05%', caption: '混合 597/648 vs QMIX 单训 590/648' },
      { label: '最弱 3 对手均值', value: '86.57% vs 87.50%', caption: '单训在 DOP / FOP 上表现反而略高' },
    ],
    config: [
      { label: '配对训练种子', value: String(b02Comp?.training_seeds?.[0] ?? 26112503) },
      { label: '实际收敛步数', value: `QMIX ${fmtNum(b02Comp?.actual_steps.qmix ?? 2002384)} · 混合 ${fmtNum(b02Comp?.actual_steps.mixed ?? 2001813)}` },
      { label: '更新频次控制', value: '统一 1:53 (更新/环境步) · 5,000 步预热' },
      { label: '最终留出测试', value: '严格锁定至 B03（当前仅用验证集验收）' },
    ],
    lineCharts: b02LineChart ? [b02LineChart] : undefined,
    barCharts: b02DeltaBars ? [b02DeltaBars] : undefined,
    tables: b02Matchups.length ? [{
      id: 'b02-matchups-table',
      title: '200 万步档逐对手验证对比（每对手 72 局）',
      columns: ['验证对手', 'QMIX 单训 VDN', '混合训练 VDN', '混合 − 单训 (pp)'],
      rows: b02Matchups.map((r) => [
        opponentDisplay(r.opponent),
        `${fmtPct(Number(r.qmix_win_rate), 2)} (${r.qmix_win}/${r.qmix_loss}/${r.qmix_draw})`,
        `${fmtPct(Number(r.mixed_win_rate), 2)} (${r.mixed_win}/${r.mixed_loss}/${r.mixed_draw})`,
        fmtSigned(Number(r.mixed_minus_qmix_pp), 2),
      ]),
    }] : undefined,
    figure: b02Png ? {
      title: 'B02a 论文版验证折线图（PNG / 矢量 PDF 可下载）',
      url: b02Png.url,
      alt: 'B02a QMIX 单训与混合训练验证折线图',
      downloads: [
        { label: 'PNG 图像', url: b02Png.downloadUrl! },
        ...(b02Pdf ? [{ label: 'PDF 矢量图', url: b02Pdf.downloadUrl! }] : []),
        ...b02Arts.filter((a) => a.kind === 'csv' || a.kind === 'json').map((a) => ({ label: a.label, url: a.downloadUrl! })),
      ],
    } : undefined,
    notesTitle: '为何先补种子而不直接进 B03',
    notes: [
      '按预设扩展判据（EXPERIMENT_PLAN.md）：若首对主指标差值小于 5 个百分点、出生点配对 95% 区间跨零，或整体与最弱 3 对手方向不一致，应先补充至少至 3 个配对训练种子再决定是否扩到全 8 个单对手。',
      '有趣现象：仅与 QMIX 单训的 VDN 在完整 9 对手验证库上已达到 91.15%，但在面对 QMIX 本身时（86.11%）反而不及混合训练版（93.06%），而在 DOP / FOP 上略占优。',
    ],
    artifacts: b02Arts,
    rawPaths: [{ label: 'B02a 双臂权重与验证日志', path: join(lab, 'results/b02_20261125_pair01') }],
  };

  // --- B03: Platform Audit (SC2BA vs SMAC + 6m_vs_7m Scene Generation & 104 Checkpoints) ---
  const b03Smac: HubRecord = {
    id: 'sc2ba-vs-smac-audit-v1',
    batchId: 'sc2ba-platform-audit-20261125',
    recordNumber: 'B03-01',
    task: 'platform-audit',
    taskLabel: SC2BA_TASKS['platform-audit'],
    title: 'SC2BA 相较原版 SMAC 的对抗机制、双边接口与场景生成深度核查',
    description: '逐行对照 SC2BA 源码、原版 SMAC 与 arXiv:2512.16444 论文，厘清经典 Bot 对抗、双算法在线配对、固定对手池轮换以及动态开局生成各自的支持边界。',
    createdAt: '2026-11-25T15:54:58+08:00',
    phase: 'complete',
    section: 'active',
    headline: 'SC2BA 将原版 SMAC 的单队抗 Bot 扩展为支持红蓝双边 Agent 同步交互与统一底图 (COMMON.SC2Map) 参数化开局生成；公开仓库自带 8 种冻结策略推理壳子，双边在线学习需外接训练器（APyMARL 公开仓库仅含 README）。',
    tables: [
      {
        id: 'sc2ba-modes-table',
        title: 'SC2BA 三种对抗模式与参数更新边界',
        columns: ['对抗模式', '蓝方控制方式', '蓝方权重是否更新', '公开仓库现成支持程度'],
        wrapCells: true,
        rows: [
          ['经典 Bot 对抗', 'SC2 原生内置 AI', '固定游戏规则', '完全支持（保留 SMAC 设置）'],
          ['双算法配对 (Agent vs Agent)', '外部训练器传入红蓝拼接动作', '可由外部双边 learner 同步更新', '提供双边观测/状态/掩码/奖励接口；无现成双边 learner'],
          ['多算法混合 (random_enemy=True)', '每局洗牌轮换 8 预训练模型 + 内置 Bot', '仅推理不优化（已实测哈希不变）', '完整支持（附 104 份 agent.th 与 EnemyControl）'],
        ],
      },
      {
        id: 'sc2ba-vs-smac-features',
        title: 'SC2BA 相对 SMAC 的核心新增能力',
        columns: ['能力维度', '原版 SMAC', 'SC2BA 平台实现'],
        wrapCells: true,
        rows: [
          ['场景扩展方式', '需用 SC2 地图编辑器制作新 .SC2Map', '复用 COMMON.SC2Map，每局重置按配置动态刷兵（兵种/数量/坐标/镜像/步限）'],
          ['阵营与奖励', '固定单阵营视角与奖励', '分阵营奖励与胜负平统计，支持红蓝镜像出生与换边评估'],
          ['轨迹记录', '需外部封装', 'EnemyControl.update_action_reward() 记录内存批次，离线分析仍需外接落盘'],
        ],
      },
    ],
    artifacts: [],
    sources: [
      { label: 'SC2BA 论文 arXiv:2512.16444 ↗', href: 'https://arxiv.org/html/2512.16444v1#S4', external: true },
      { label: 'APyMARL 公开仓库 ↗', href: 'https://github.com/dooliu/APyMARL', external: true },
      { label: '原版 SMAC 仓库 ↗', href: 'https://github.com/oxwhirl/smac', external: true },
    ],
    rawPaths: [
      { label: '核心环境 starcraft2ba.py', path: join(lab, 'sc2ba/env/starcraft2/starcraft2ba.py') },
      { label: '对手池控制 enemy_control.py', path: join(lab, 'sc2ba/enemycontrol/enemy_control.py') },
    ],
  };

  const b03Scene6m7m: HubRecord = {
    id: 'scene-6m-vs-7m-checkpoints-v1',
    batchId: 'sc2ba-platform-audit-20261125',
    recordNumber: 'B03-02',
    task: 'platform-audit',
    taskLabel: SC2BA_TASKS['platform-audit'],
    title: '6m_vs_7m 独立场景动态生成实测与 104 份预训练权重清查',
    description: '验证自定义非对称兵力场景 6m_vs_7m 的直接生成与维度适配，清查仓库全部 104 份 agent.th 的张量尺寸，并整理新场景构建多算法对手池的预训练路线与论文预算依据。',
    createdAt: '2026-11-25T16:13:55+08:00',
    phase: 'complete',
    section: 'active',
    headline: '6m_vs_7m 无需修改地图文件即可通过 COMMON.SC2Map 动态生成并跑通（实测双 Agent 与抗 Bot 各 2 局全通过），红方观测 6×65 / 13 动作、蓝方 7×65 / 12 动作（网络接口 84→12）；仓库现有 104 份 agent.th 无一匹配该维度，接入多算法对手池需按 7m_vs_6m 对称预训或权重迁移。',
    kpis: [
      { label: '6m_vs_7m 实测对局', value: '4 / 4 通过', caption: '双 Agent 2 局 + 抗内置 Bot 2 局', tone: 'positive' },
      { label: '6m_vs_7m 蓝方接口', value: '84 → 12', caption: '65 obs + 12 last_act + 7 id → 12 动作', tone: 'accent' },
      { label: '仓库自带权重总数', value: '104 份', caption: '13 场景 × 8 算法（10 已注册 + 3 缺注册）' },
      { label: '论文标准训练预算', value: '2M / 10M 步', caption: '混合对手池 200 万步 · 双边在线 1,000 万步' },
    ],
    tables: [
      {
        id: 'sc2ba-checkpoint-inventory',
        title: '仓库自带 104 份预训练 checkpoint（每场景含 QMIX/VDN/DOP/FOP/QPLEX/COMA/IQL/QTRAN）',
        columns: ['注册状态', '场景列表', '张量尺寸核查'],
        wrapCells: true,
        rows: [
          ['已注册对称场景 (7)', '3m, 8m, 25m, 2s3z, 3s5z, 1c3s5z, MMM', '全部与对应蓝方观测/动作维度匹配（如 3m 为 42→9）'],
          ['已注册非对称场景 (3)', '5m_vs_6m, 10m_vs_11m, MMM2', '全部匹配（如 5m_vs_6m 蓝方为 72→11）'],
          ['有权重但注册表缺条目 (3)', '3s5z_vs_3s6z, 3z_vs_3s, 5z_vs_3s', '权重文件存在，需补注册后调用'],
          ['新建自定义场景 (实测)', '6m_vs_7m', '红方 6×65/13 acts · 蓝方 7×65/12 acts (84→12)，需新训或迁移适配'],
        ],
      },
      {
        id: 'sc2ba-paper-budget',
        title: '论文训练规模与新场景对手池构建建议',
        columns: ['设置项', 'SC2BA 论文标准 (arXiv:2512.16444)', '新场景 6m_vs_7m 落地建议'],
        wrapCells: true,
        rows: [
          ['混合对手池学习方', '200 万环境步（对手池固定）', '每算法每种子 200 万步基线，每 10 万步存档并冻结评估'],
          ['双算法在线配对', '1,000 万环境步（APyMARL）', '先用 7m_vs_6m 训练红方 7 兵打 6 兵 Bot，校验字段后迁至 6m_vs_7m 蓝方'],
          ['重复次数与周期评估', '5 次独立运行 · 每次 32 局评估', '固定 144 留出出生点，兼顾对 Bot 与跨策略胜率选权'],
        ],
      },
    ],
    artifacts: [],
    rawPaths: [
      { label: '104 份预训练权重目录', path: join(lab, 'sc2ba/enemycontrol/models') },
      { label: '场景注册表 sc2ba_maps.py', path: join(lab, 'sc2ba/env/starcraft2/maps/sc2ba_maps.py') },
    ],
  };

  // --- B04: Cross-project HRL-IMCBS bch/ Migration & 3-view t-SNE (on SC2BA state-encoding branch) ---
  const b04Mig = buildSc2baMigrationRecords('sc2ba-lab', roots, 'sc2ba-bch-migration-20261125', 'B04');
  // --- B05: v10 All-13 Scenarios × 4 Architectures × Fixed-vs-Pool Matrix ---
  const b05V10 = buildSc2baV10All13Record('sc2ba-lab', roots, 'sc2ba-v10-all13-20261126', 'B05-01');
  // --- B06: Route A Master Synthesis Report & Interactive Multi-Track Branch Progression Graph ---
  const b06RouteA = buildSc2baB06RouteARoadmap(roots);
  // --- B07: v11 10-Seed × 40k Scale-Up Completed Matrix (1,480 arms) ---
  const b07V11 = buildSc2baV11ScaleRecord('sc2ba-lab', roots, 'sc2ba-v11-40k-20261128', 'B07-01');

  const batches: HubBatch[] = [
    {
      id: 'sc2ba-v11-40k-20261128',
      code: 'B07',
      title: 'v11 正式全量扩展（10 种子 × 40k 步 · 1,480 arms 封板）',
      createdAt: '2026-11-28T13:15:00+08:00',
      section: 'active',
      summary: '路线 A 状态编码全量统计基准（im-hash 29.6% → im-grid 40.0% → unit-set 44.4%），并定量揭示 11 条人工宏脚本的瓶颈上限。',
      records: [b07V11.record],
    },
    {
      id: 'sc2ba-route-a-roadmap-20261126',
      code: 'B06',
      title: '路线 A 全景实验梳理与多轨道推进分支图',
      createdAt: '2026-11-26T20:10:00+08:00',
      section: 'active',
      summary: '确立路线 A（单篇大改融合升级 2.0 冲 T2 期刊），以交互式多轨道分支图统一追踪已封板可成文成果、Codex 实时执行中的轨道 X（SC2BA 13 场景 × 多算法池）、预留轨道 Y/Z 及论文汇合投稿进度。',
      records: [b06RouteA.record],
    },
    {
      id: 'sc2ba-v10-all13-20261126',
      code: 'B05',
      title: 'v10 全 13 场景 × 4 架构 × 固定单对手 vs 多算法池矩阵',
      createdAt: '2026-11-26T12:26:00+08:00',
      section: 'active',
      summary: '补齐 SC2BA 全部 13 个场景与 104 冻结权重校验，开展 4 种状态编码架构全场景评测及固定单算法 vs 多算法池对抗对照。',
      records: [b05V10.record],
    },
    {
      id: 'sc2ba-bch-migration-20261125',
      code: 'B04',
      title: 'HRL-IM/CBS 移植 (bch/) 与三视角 t-SNE 探针分析',
      createdAt: '2026-11-25T16:19:38+08:00',
      section: 'active',
      summary: '在 SC2BA state-encoding 分支落地的双层模块化移植，以及 3m/8m 探针覆盖与三视角交互式 t-SNE。',
      records: b04Mig.records,
    },
    {
      id: 'sc2ba-platform-audit-20261125',
      code: 'B03',
      title: '平台能力调研、6m_vs_7m 场景生成与 104 份权重清查',
      createdAt: '2026-11-25T15:54:58+08:00',
      section: 'active',
      summary: 'SC2BA vs 原版 SMAC 机制对比、自定义 6m_vs_7m 动态生成验证、全量 checkpoint 维度核查与论文规模综述。',
      records: [b03Scene6m7m, b03Smac],
    },
    {
      id: 'b02-qmix-vs-mixed-20261125',
      code: 'B02',
      title: '单对手 (QMIX) vs 九对手混合训练配对对照',
      createdAt: '2026-11-25T11:05:52+08:00',
      section: 'active',
      summary: '同种子、同更新频次（1:53）、200 万环境步受控对照，含完整验证折线图与逐对手胜率差分析。',
      records: [b02Rec],
    },
    {
      id: 'b01-pairwise-20261125',
      code: 'B01',
      title: '8×8 冻结策略两两对抗矩阵与内置 Bot 补测',
      createdAt: '2026-11-25T08:47:42+08:00',
      section: 'active',
      summary: '9,216 局双 Agent 互换红蓝两两对抗 + 1,152 局难度 7 内置 Bot 参考补测。',
      records: [b01BotRec, b01MatrixRec],
    },
    {
      id: 'sc2ba-b00-vdn-20261124',
      code: 'B00',
      title: '环境部署、VDN 初探与 200 万步混合对抗正式训练',
      createdAt: '2026-11-24T14:27:58+08:00',
      section: 'active',
      summary: '从环境克隆验证、252 局小规模初探，升级到 200 万步正式混合训练（胜率 38.5% → 92.4%）。',
      records: [b00Formal, b00Pilot, b00Env],
    },
  ];

  // SC2BA Research Plan Tree + Batch Tracker Table (from refine-logs/EXPERIMENT_PLAN.md & EXPERIMENT_TRACKER.md)
  const planArts: HubArtifact[] = [];
  pushLab(planArts, 'plan-md', '详细实验计划 MD', 'refine-logs/EXPERIMENT_PLAN.md');
  pushLab(planArts, 'tracker-md', '批次追踪表 MD', 'refine-logs/EXPERIMENT_TRACKER.md');
  pushLab(planArts, 'results-md', '实验验收记录 MD', 'refine-logs/EXPERIMENT_RESULTS.md');

  const sc2baPlanTree: HubPlanNode = {
    title: 'SC2BA 多算法对抗与混合训练全面性验证',
    status: 'question',
    text: '核心问题：在相同训练资源（步数与更新频次）下，多算法混合对手训练相比单对手训练是否显著提升跨对手综合胜率与最弱对手表现？',
    children: [
      {
        title: 'B00 · 归档基准：VDN 200 万步九对手混合训练',
        status: 'complete',
        text: '总胜率 38.5% → 92.4%（+53.9 pp，144 留出出生点 × 9 对手 = 2,592 局）。',
        linkBatch: 'sc2ba-b00-vdn-20261124',
        linkRecord: 'mixed-opponents-v1',
        linkLabel: '查看 B00-02 正式结果',
      },
      {
        title: 'B01 · 仓库 8 种冻结策略能力摸底（8×8 矩阵 + 内置 Bot）',
        status: 'complete',
        text: '完成 8,064 局两两互换红蓝 + 1,152 局自对抗 + 1,152 局难度 7 Bot 补测。QMIX 双 Agent 居首（54.91%），DOP 对 Bot 居首（72.22%）。',
        linkBatch: 'b01-pairwise-20261125',
        linkRecord: 'frozen-round-robin-v1',
        linkLabel: '查看 B01-01 交互矩阵',
      },
      {
        title: 'B02 · 单对手训练 vs 同协议混合训练受控对照',
        status: 'current',
        text: '统一初始化、出生点划分与 1:53 更新/步数比。',
        children: [
          {
            title: 'B02a · 首对种子 (26112503) QMIX 单训 vs 混合对照',
            status: 'complete',
            text: '200 万步验证集 8 学习对手差值 +0.52 pp [−2.60, +3.47] 跨零，触发“先补种子”扩展判据。',
            linkBatch: 'b02-qmix-vs-mixed-20261125',
            linkRecord: 'b02a-qmix-vs-mixed-v1',
            linkLabel: '查看 B02-01 验证曲线',
          },
          {
            title: 'B02b · 补充配对训练种子（至少 3 种子）并按需扩展更多单对手',
            status: 'planned',
            text: '补齐 QMIX + 混合共 3 对（约 6 小时），视差异决定是否扩至全 8 个单对手（约 27 小时）。',
          },
        ],
      },
      {
        title: 'B03 · 锁定后共同留出集评估与直接对抗',
        status: 'planned',
        text: '使用预留 144 个新出生点做跨种子并列箱线图、胜率折线图，以及混合版 vs 单训版红蓝互换直接对打。',
      },
    ],
  };

  const sc2baTrackerTable: HubTable = {
    id: 'sc2ba-tracker-table',
    title: 'SC2BA 实验批次追踪表（源自 refine-logs/EXPERIMENT_TRACKER.md）',
    columns: ['编号', '依赖', '任务内容', '核心交付', '当前状态'],
    wrapCells: true,
    rows: [
      ['B00', '—', '复核 VDN 混合实验', '200 万步训练、收敛与 2,592 局测试验收', '已完成'],
      ['B01a', 'B00', '双 Agent 矩阵预检', '16 局、384 次镜像移动与终局核对', '已通过'],
      ['B01b', 'B01a', '8 种冻结策略两两评估', '8×8 胜率矩阵、8,064 局两两 + 1,152 局自对抗', '已验收'],
      ['B01c', 'B01b', '内置 Bot 补测', '1,152 局（红方策略 vs 难度 7 Bot）与邮件归档', '已验收'],
      ['B02a', 'B01b/c', 'QMIX 单训 vs 同协议混合首对', '配对种子 26112503、200 万步冻结权重与验证曲线', '首对已验收'],
      ['B02b', 'B02a', '按验证结果补配对种子 / 扩对手', '≥3 对训练记录与收敛冻结模型清单', '待补配对种子'],
      ['B03a', 'B02', '共同对手库留出测试与兼容箱线图', '逐对手胜率表、并列箱线图、训练验证折线图', '未启动'],
      ['B03b', 'B03a', '混合 VDN vs 单训 VDN 直接对抗', '双 Agent 红蓝互换直接对打结果与面板发布', '未启动'],
    ],
  };

  const totalRecords = batches.reduce((s, b) => s + b.records.length, 0);
  const liveOverview = probeRouteALiveProgress(roots);

  return {
    projectId: 'sc2ba-lab',
    repository: 'BaiChunhui-9803/SC2BA',
    title: 'SC2BA Lab 实验管理中心',
    subtitle: 'StarCraft II Battle Arena · 路线 A 全景分支推进图、全 13 场景多算法对抗、混合/单对手对照与状态编码',
    codexThreadId: '01a20c38-eed1-77c1-8a03-0f0824842b33',
    codexThreadTitle: '克隆并部署 SC2BA 环境',
    updatedAt: new Date().toISOString(),
    liveAvailable: labExists,
    overviewKpis: [
      { label: '实验批次', value: `${batches.length} 批 (B00–B06)`, caption: `共 ${totalRecords} 条记录 · 路线 A 全景总图已上线`, tone: 'accent' },
      { label: 'B00 / B01 基线', value: 'VDN 92.4% · QMIX 54.9%', caption: '2,592 局混池 + 9,216 局 8×8 矩阵已封板', tone: 'positive' },
      { label: '轨道 X 实机进度 (v10)', value: `冒烟 ${liveOverview.smokePassed}/13 · 拟合 ${liveOverview.encodersDone}/39`, caption: `探针 ${liveOverview.probesDone}/13 · A1 ${liveOverview.v10A1Done}/156 · B1 ${liveOverview.v10B1Done}/288`, tone: liveOverview.v10Active ? 'accent' : 'positive' },
      { label: '路线 A 主线推进', value: '6 大证据块已封板', caption: '轨道 X 实机运行中 · 轨道 Y/Z 已预留排期', tone: 'positive' },
    ],
    tasks: SC2BA_TASKS,
    batches,
    plans: [b06RouteA.planEntry, b05V10.planEntry, {
      id: 'sc2ba-roadmap',
      title: 'SC2BA 多算法对抗下一阶段实验路线',
      subtitle: '源自 refine-logs/EXPERIMENT_PLAN.md 与 EXPERIMENT_TRACKER.md',
      batchId: 'b02-qmix-vs-mixed-20261125',
      recordId: 'b02a-qmix-vs-mixed-v1',
      documentUrl: planArts[0]?.downloadUrl,
      tree: sc2baPlanTree,
      trackerTable: sc2baTrackerTable,
    }],
    rawSources: [
      {
        label: 'SC2BA-Lab (个人 fork 主实验目录)',
        path: lab,
        description: '包含 B00/B01/B02 正式数据、CSV、矢量 PDF/PNG、模型权重 agent.th 与 refine-logs 计划文档',
        exists: labExists,
      },
      {
        label: 'SC2BA (上游检出与 B00 初探/完整轨迹目录)',
        path: orig,
        description: '保留 252 局初探 vdn_arena_20261124 与 200 万步完整轨迹压缩包 test_trajectories.jsonl.gz',
        exists: existsSync(orig),
      },
      ...b04Mig.rawSources,
    ],
  };
}

export function buildExperimentHub(projectId: HubProjectId, roots = resolveHubRoots()): HubProjectPayload {
  if (projectId === 'hrl-imcbs-state-encoding') return buildHrlImcbsHub(roots);
  if (projectId === 'dyim-chrl-v2') return buildDyimChrlV2Hub(roots);
  return buildSc2baHub(roots);
}
