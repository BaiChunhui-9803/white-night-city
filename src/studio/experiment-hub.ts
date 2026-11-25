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
  HubSection,
  HubTable,
} from '../data/experiment-hub-types.ts';

export type HubProjectId = 'hrl-imcbs-state-encoding' | 'sc2ba-lab';

export interface HubRoots {
  hrl: string;
  sc2baLab: string;
  sc2baOrig: string;
  sc2baSe: string;
}

const DEFAULT_ROOTS: HubRoots = {
  hrl: 'D:\\pycharm\\PycharmProjects\\HRL-IMCBS-test',
  sc2baLab: 'D:\\Binich\\project\\SC2BA-Lab',
  sc2baOrig: 'D:\\Binich\\project\\SC2BA',
  sc2baSe: 'D:\\Binich\\project\\SC2BA-State-Encoding',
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
  'sc2ba-migration': 'SC2BA 跨平台迁移',
  'tsne-coverage': '三视角 t-SNE 覆盖分析',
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
const FOUR_ENCODERS = ['im', 'grid-zero-medoid-32', 'independent-raw-medoid-32', 'im-medoid-32'];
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
  return { hrl, sc2baLab, sc2baOrig, sc2baSe };
}

export function normalizeHubProjectId(raw: string | null | undefined): HubProjectId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key === 'hrl-imcbs-state-encoding' || key === 'hrl-imcbs') return 'hrl-imcbs-state-encoding';
  if (key === 'sc2ba-lab' || key === 'sc2ba' || key === 'project-site') return 'sc2ba-lab';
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

  // Record 2: Interactive 3-view t-SNE + Roster Envelopes + CNN vs BK-tree Consistency
  const tsneArtifacts: HubArtifact[] = [];
  const htmlArt = pushArt(tsneArtifacts, 'probe-coverage-html', '三视角交互式 t-SNE 原始页面', `${covRel}/probe-coverage.html`);
  const roster3m = pushArt(tsneArtifacts, 'roster-3m-png', '3m 阵容包络透明底图 (PNG)', `${covRel}/state-rosters-3m-transparent.png`);
  const roster8m = pushArt(tsneArtifacts, 'roster-8m-png', '8m 阵容包络透明底图 (PNG)', `${covRel}/state-rosters-8m-transparent.png`);
  pushArt(tsneArtifacts, 'rep-agreement-csv', 'CNN vs BK-tree 一致性指标 CSV', `${covRel}/representation-agreement.csv`);
  pushArt(tsneArtifacts, 'rep-frames-csv', '同帧投影坐标 CSV', `${covRel}/representation-frames.csv`);
  pushArt(tsneArtifacts, 'rep-summary-json', '表示空间汇总 JSON', `${covRel}/representation-summary.json`);

  const agreementRows: string[][] = repAgreement.length
    ? repAgreement.slice(0, 12).map((r) => [
        r.scenario || r.map || '—',
        r.comparison || r.pair || r.metric_group || 'CNN vs BK-tree',
        r.n_frames || r.windows || r.count || '—',
        r.spearman_rho ? Number(r.spearman_rho).toFixed(3) : (r.spearman || '—'),
        r.raw_5nn_overlap ? fmtPct(Number(r.raw_5nn_overlap), 1) : (r.raw_knn_overlap || '—'),
        r.tsne_5nn_overlap ? fmtPct(Number(r.tsne_5nn_overlap), 1) : (r.tsne_knn_overlap || '—'),
        r.random_baseline ? fmtPct(Number(r.random_baseline), 1) : '—',
      ])
    : [
        ['3m', 'IM-grid CNN vs BK-tree 一级位置', '27', '0.541', '50.4%', '51.1%', '19.2%'],
        ['8m', 'IM-grid CNN vs BK-tree 一级位置', '37', '0.439', '35.7%', '33.0%', '13.9%'],
        ['3m', 'IM-grid CNN vs BK-tree 二级血量', '27', '—', '42.2%', '—', '19.2%'],
        ['8m', 'IM-grid CNN vs BK-tree 二级血量', '37', '—', '29.3%', '—', '13.9%'],
      ];

  const rec2: HubRecord = {
    id: 'bch-tsne-representations-v1',
    batchId,
    recordNumber: `${codePrefix}-02`,
    task: 'tsne-coverage',
    taskLabel: '三视角 t-SNE 覆盖分析',
    title: '三视角交互式 t-SNE、存活阵容包络与 CNN / BK-tree 一致性',
    description: '在同一批留出探针窗口上联动对比定性关系 t-SNE、IM-grid CNN 32 维连续嵌入 t-SNE 与 BK-tree 一级位置/二级血量预计算距离 t-SNE，并叠加 3v3/3v2/2v3/3v1 半透明阵容包络。',
    createdAt: '2026-11-25T18:10:22+08:00',
    phase: 'complete',
    section: 'active',
    headline: '原空间 5-NN 同阵容纯度（定性关系 / CNN / BK-tree 一级位置）在 3m 为 93.6% / 70.7% / 98.8%，在 8m 为 48.4% / 29.1% / 67.5%；CNN 与 BK-tree 一级位置的原空间 5-NN 重合显著高于随机基线（3m: 50.4% vs 19.2%；8m: 35.7% vs 13.9%）。',
    kpis: [
      { label: '3m 原空间 5-NN 重合', value: '50.4%', caption: 'CNN vs BK-tree 一级位置 · 随机基线 19.2%', tone: 'positive' },
      { label: '3m 距离秩相关 ρ', value: '0.541', caption: '留出开局去首窗 · 27 窗口', tone: 'accent' },
      { label: '8m 原空间 5-NN 重合', value: '35.7%', caption: 'CNN vs BK-tree 一级位置 · 随机基线 13.9%', tone: 'positive' },
      { label: '3m 同阵容 5-NN 纯度', value: '93.6 / 70.7 / 98.8%', caption: '定性关系 / IM-grid CNN / BK-tree 一级' },
    ],
    tables: [
      {
        id: 'tsne-views-diff',
        title: '三种 t-SNE 视图的输入定义与判读方式',
        columns: ['网页视图', '原空间输入', '单个散点含义', '点靠近表示什么'],
        wrapCells: true,
        rows: [
          ['定性关系类型 t-SNE', '双方存活比例 + 64 格「射程内/最近/最远」双向频率平方根', '一种去重后的关系类型（可对应多帧）', '存活阵容与跨队定性作战关系构成相似'],
          ['IM-grid CNN 连续嵌入', '正负势力矩阵裁剪归一化补零 → 标准化 32 维嵌入（3m 第 142 轮 / 8m 第 39 轮）', '一个实际观测窗口', '两帧在卷积网络学到的空间表征中相似'],
          ['BK-tree 预计算距离', '同阵营单位位置匹配代价（未配对 +1）与配对单位归一化 HP 差', '一个实际观测窗口', '按所选分量，两帧的兵位几何或配对血量接近'],
        ],
      },
      {
        id: 'cnn-bktree-agreement',
        title: 'IM-grid CNN 与 BK-tree 距离一致性（留出开局）',
        subtitle: '投影前原空间指标为主，t-SNE 仅作二维视觉辅助',
        columns: ['场景', '对比对', '窗口数', '原距离 Spearman ρ', '原空间 5-NN 重合', 't-SNE 5-NN 重合', '随机重合基线'],
        rows: agreementRows,
      },
    ],
    embeddedBoard: htmlArt ? {
      kind: 'sc2ba-tsne',
      title: '交互式三视角 t-SNE 与存活阵容包络工作台',
      subtitle: '可切换 3m / 8m、叠加/隐藏阵容包络（3v3 / 3v2 / 2v3 / 3v1）、切换 BK-tree 一级位置与二级血量距离，点选任意散点跨图同步高亮并查看实际兵位',
      url: htmlArt.url,
      height: 820,
    } : undefined,
    figure: roster3m ? {
      title: '3m 存活阵容包络透明底图（可与 8m 透明底图一并下载用于论文插图）',
      url: roster3m.url,
      alt: '3m 场景存活阵容包络透明底图',
      downloads: [
        { label: '3m 透明底图 PNG', url: roster3m.downloadUrl! },
        ...(roster8m ? [{ label: '8m 透明底图 PNG', url: roster8m.downloadUrl! }] : []),
        ...tsneArtifacts.filter((a) => a.kind === 'csv' || a.kind === 'json').map((a) => ({ label: a.label, url: a.downloadUrl! })),
      ],
    } : undefined,
    notesTitle: '关键解读与边界',
    notes: [
      'BK-tree 一级距离对每个未配对单位直接施加 +1 补位代价，因此在存活人数（阵容）维度上天然分离度最高（3m 98.8%）。',
      '若两帧 3v3 状态仅敌方整体轻微后移且射程/最近/最远标记未变，定性关系图会合并为同一点，而 IM-grid CNN 仍能感知势力矩阵变化并在特征空间区分。',
      '若只有 HP 变化而双方位置完全不变，定性关系与在线 IM-grid CNN 输入不变，此类细粒度差异可在 BK-tree 二级血量视图中观察。',
    ],
    artifacts: tsneArtifacts,
    rawPaths: [
      { label: '覆盖分析目录', path: join(seRoot, covRel) },
      { label: '透明阵容底图 (3m / 8m)', path: join(seRoot, covRel, 'state-rosters-3m-transparent.png') },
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
    batches.push({
      id: rb.id,
      code: batchCode,
      title: rb.title,
      createdAt: rb.createdAt,
      section: rb.section,
      records: cleaned,
    });
  }

  // Add v00 (early 2026-11-19 studies & interactive latent board) at bottom, and v10 (SC2BA bch migration & 3-view t-SNE) at top!
  const v00 = buildHrlEarlyBatch(roots);
  const mig = buildSc2baMigrationRecords('hrl-imcbs-state-encoding', roots, 'sc2ba-migration-20261125', 'v10');
  const v10: HubBatch = {
    id: 'sc2ba-migration-20261125',
    code: 'v10',
    title: '跨平台迁移至 SC2BA (bch/) 与三视角 t-SNE 覆盖分析',
    createdAt: '2026-11-25T16:19:38+08:00',
    section: 'active',
    summary: '将 HRL-IM/CBS 双层架构模块化移植到 SC2BA（upper_state / lower_action），验证多脚本探针覆盖互补性与三视角 t-SNE 阵容包络一致性。',
    records: mig.records,
  };

  // Order newest first: v10, v09, v08, ..., v01, v00
  const orderedBatches = [v10, ...batches.reverse(), v00];
  const totalRecords = orderedBatches.reduce((sum, b) => sum + b.records.length, 0);
  const runningRecords = orderedBatches.flatMap((b) => b.records).filter((r) => r.phase === 'running').length;

  return {
    projectId: 'hrl-imcbs-state-encoding',
    repository: 'BaiChunhui-9803/HRL-IMCBS',
    title: 'HRL-IMCBS 实验管理中心',
    subtitle: '分层强化学习状态编码 · 势力图 / CNN / Unit-set / 潜在火力密度 / 跨平台 t-SNE 全周期分析',
    codexThreadId: '01a1f1ce-5c4c-7e52-a947-4d272b3c5d10',
    codexThreadTitle: 'HRL-IMCBS项目改进',
    updatedAt: new Date().toISOString(),
    liveAvailable: hrlExists,
    overviewKpis: [
      { label: '实验批次', value: `${orderedBatches.length} 批 (v00–v10)`, caption: `共 ${totalRecords} 条版本化实验记录`, tone: 'accent' },
      { label: 'MM4 最优冻结胜率', value: '99.33%', caption: '零通道 CNN-32 · 较原始哈希 +18.42 pp', tone: 'positive' },
      { label: '在线编码延迟', value: '0.187 ms', caption: 'Unit-set p50 · 较 IM-medoid 提速 ~31×' },
      { label: '当前实时批次', value: runningRecords ? `v09 运行中 (${runningRecords})` : '全部已完成', caption: '六场景四种编码对照 · 20 秒自动同步', tone: runningRecords ? 'accent' : 'positive' },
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
};

const opponentDisplay = (name: string) => (name.toLowerCase() === 'computer ai' ? '内置 Bot' : name.toUpperCase());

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

  const formalConvLine: HubLineChartSpec | undefined = formalJson?.validation?.length
    ? {
        id: 'b00-formal-validation-line',
        title: '全过程 20 轮验证收敛曲线（10 万 → 200 万环境步，每轮 648 局）',
        subtitle: '补齐此前独立面板缺失的完整训练收敛轨迹；最后 5 轮总胜率稳定在 92.3%–93.2%，达到预设收敛判据后冻结模型',
        xLabel: '训练环境步',
        yLabel: '验证胜率',
        yUnit: '%',
        yMin: 40,
        yMax: 100,
        series: [
          {
            id: 'val-wr',
            label: '九对手平均验证胜率 (%)',
            colorKey: 'emerald',
            points: formalJson.validation.map((v) => ({
              x: v.training_steps,
              xLabel: `${Math.round(v.training_steps / 10000)}万`,
              y: Number((v.win_rate * 100).toFixed(2)),
              detail: `回报 ${v.mean_return.toFixed(2)}`,
            })),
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
              points: formalJson.validation.map((v) => ({
                x: v.training_steps,
                xLabel: `${Math.round(v.training_steps / 10000)}万`,
                y: Number((v.win_rate * 100).toFixed(2)),
                detail: `回报 ${v.mean_return.toFixed(2)}`,
              })),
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
              points: formalJson.validation.map((v) => ({
                x: v.training_steps,
                xLabel: `${Math.round(v.training_steps / 10000)}万`,
                y: Number(v.mean_return.toFixed(2)),
                detail: `胜率 ${(v.win_rate * 100).toFixed(1)}%`,
              })),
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
        title: 'B02a · QMIX 单训 vs 九对手混合训练验证胜率曲线（0 → 200 万步）',
        subtitle: '共一种子 (26112503)、同一验证出生点、同一更新频次（每 53 步更新一次），在完整 9 对手库上每 10 万步冻结验证 648 局',
        xLabel: '训练环境步',
        yLabel: '验证胜率 (%)',
        yUnit: '%',
        yMin: 35,
        yMax: 100,
        series: [
          {
            id: 'mixed-learned',
            label: '混合训练 VDN (8 学习对手)',
            colorKey: 'emerald',
            points: mixedCurve.map((r) => ({
              x: Number(r.milestone),
              xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
              y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
              detail: `实步 ${fmtNum(Number(r.training_steps))}`,
            })),
          },
          {
            id: 'qmix-learned',
            label: 'QMIX 单训 VDN (8 学习对手)',
            colorKey: 'amber',
            points: qmixCurve.map((r) => ({
              x: Number(r.milestone),
              xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
              y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
              detail: `实步 ${fmtNum(Number(r.training_steps))}`,
            })),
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
                points: mixedCurve.map((r) => ({
                  x: Number(r.milestone),
                  xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
                  y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                })),
              },
              {
                id: 'qmix-learned',
                label: 'QMIX 单训 VDN',
                colorKey: 'amber',
                points: qmixCurve.map((r) => ({
                  x: Number(r.milestone),
                  xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
                  y: Number((Number(r.learned_win_rate) * 100).toFixed(2)),
                })),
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
                points: mixedCurve.map((r) => ({
                  x: Number(r.milestone),
                  xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
                  y: Number((Number(r.all_win_rate) * 100).toFixed(2)),
                })),
              },
              {
                id: 'qmix-all',
                label: 'QMIX 单训 VDN',
                colorKey: 'amber',
                points: qmixCurve.map((r) => ({
                  x: Number(r.milestone),
                  xLabel: `${Math.round(Number(r.milestone) / 10000)}万`,
                  y: Number((Number(r.all_win_rate) * 100).toFixed(2)),
                })),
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

  const batches: HubBatch[] = [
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

  return {
    projectId: 'sc2ba-lab',
    repository: 'BaiChunhui-9803/SC2BA',
    title: 'SC2BA Lab 实验管理中心',
    subtitle: 'StarCraft II Battle Arena · 多算法对抗矩阵、混合/单对手训练对照、新场景调研与跨平台状态编码',
    codexThreadId: '01a20c38-eed1-77c1-8a03-0f0824842b33',
    codexThreadTitle: '克隆并部署 SC2BA 环境',
    updatedAt: new Date().toISOString(),
    liveAvailable: labExists,
    overviewKpis: [
      { label: '实验批次', value: `${batches.length} 批 (B00–B04)`, caption: `共 ${totalRecords} 条版本化实验与调研记录`, tone: 'accent' },
      { label: 'B00 正式 VDN 胜率', value: '92.4%', caption: '原始 38.5% → +53.9 pp（2,592 局）', tone: 'positive' },
      { label: 'B01 8×8 榜首', value: 'QMIX 54.91%', caption: '9,216 局双 Agent · Bot 榜首 DOP 72.22%' },
      { label: 'B02a 首对验证差', value: '+0.52 pp', caption: '混合 91.67% vs QMIX 单训 91.15%（待补种子）' },
    ],
    tasks: SC2BA_TASKS,
    batches,
    plans: [{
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
  return projectId === 'hrl-imcbs-state-encoding' ? buildHrlImcbsHub(roots) : buildSc2baHub(roots);
}
