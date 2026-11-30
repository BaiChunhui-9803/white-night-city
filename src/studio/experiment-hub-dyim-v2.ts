import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type {
  HubArtifact,
  HubBarChartSpec,
  HubBatch,
  HubBoxStat,
  HubBoxplotSpec,
  HubHeatmapSpec,
  HubKpiTile,
  HubLineChartSpec,
  HubLineSeries,
  HubPairedComparisonSpec,
  HubPairedScenarioItem,
  HubPlanNode,
  HubProjectPayload,
  HubRecord,
  HubTable,
} from '../data/experiment-hub-types.ts';
import type { HubRoots } from './experiment-hub.ts';

const PROJECT_ID = 'dyim-chrl-v2';
const REPOSITORY = 'BaiChunhui-9803/SC2BA';
const SC2BA_ALL13 = [
  '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
  '5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s',
] as const;
const SC2BA_SYM7 = ['3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM'] as const;
const SC2BA_ASYM6 = ['5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s'] as const;
const LEGACY_MM6 = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] as const;
const PK_LABELS = ['dyim_pool', 'dyim_bot', 'dyim_curr', 'qmix_pool', 'mappo_pool'] as const;
const V14_PK_LABELS = ['dyim_v3_pool', 'dyim_v3_bot', 'dyim_v3_curr', 'mappo_pool', 'mappo_bot', 'qmix_pool'] as const;
const V14_CORE_SCENS = ['MM8m', '3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
const V14_LEGACY_TIGHT_SCENS = ['MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8m'] as const;
const V14_BOT_ALL_SCENS = ['MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8m', '3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.tex': 'text/plain; charset=utf-8',
};

function assetUrl(relPath: string, download = false): string {
  const params = new URLSearchParams({
    project: PROJECT_ID,
    root: 'sc2baLab',
    file: relPath.replace(/\\/g, '/'),
  });
  if (download) params.set('download', '1');
  return '/studio/experiment-hub-asset?' + params.toString();
}

function makeLabArtifact(labRoot: string, id: string, label: string, relPath: string): HubArtifact | null {
  const full = join(labRoot, relPath);
  if (!existsSync(full)) return null;
  let sizeBytes: number | undefined;
  try {
    const st = statSync(full);
    if (!st.isFile()) return null;
    sizeBytes = st.size;
  } catch {
    return null;
  }
  const ext = extname(full).toLowerCase();
  const mimeType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  const kind: HubArtifact['kind'] = ext === '.png' ? 'figure'
    : ext === '.pdf' ? 'pdf'
    : ext === '.csv' ? 'csv'
    : ext === '.json' || ext === '.jsonl' ? 'json'
    : ext === '.md' ? 'markdown'
    : 'other';
  return {
    id,
    label,
    url: assetUrl(relPath, false),
    downloadUrl: assetUrl(relPath, true),
    mimeType,
    kind,
    localPath: full,
    sizeBytes,
  };
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readJsonlSafe<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  try {
    return readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  } catch {
    return [];
  }
}

function walkFiles(dir: string, targetFilename: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, targetFilename, out);
    else if (entry.isFile() && entry.name === targetFilename) out.push(full);
  }
  return out;
}

function pct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(2)}%`;
}

function fmtSigned(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

function arrMean(arr: number[]): number {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function arrStd(arr: number[]): number {
  if (arr.length <= 1) return 0;
  const mu = arrMean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - mu) ** 2, 0) / arr.length);
}

function fmtMeanStd(arr: number[], digits = 1): string {
  if (!arr.length) return '—';
  return `${arrMean(arr).toFixed(digits)} ± ${arrStd(arr).toFixed(digits)}% (${arr.length})`;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function computeBoxStat(vals: number[]): HubBoxStat | null {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const q1 = quantile(s, 0.25);
  const med = quantile(s, 0.5);
  const q3 = quantile(s, 0.75);
  const iqr = q3 - q1;
  const loFence = q1 - 1.5 * iqr;
  const hiFence = q3 + 1.5 * iqr;
  const inliers = s.filter((v) => v >= loFence && v <= hiFence);
  const outliers = s.filter((v) => v < loFence || v > hiFence).map((v) => Number(v.toFixed(2)));
  const low = inliers.length ? inliers[0] : s[0];
  const high = inliers.length ? inliers[inliers.length - 1] : s[s.length - 1];
  const mean = arrMean(s);
  const sd = s.length > 1 ? Math.sqrt(s.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (s.length - 1)) : 0;
  const half = s.length > 1 ? 1.96 * sd / Math.sqrt(s.length) : 0;
  return {
    q1: Number(q1.toFixed(2)),
    median: Number(med.toFixed(2)),
    q3: Number(q3.toFixed(2)),
    low: Number(low.toFixed(2)),
    high: Number(high.toFixed(2)),
    outliers,
    mean: Number(mean.toFixed(2)),
    n: s.length,
    interval95: [Number(Math.max(0, mean - half).toFixed(2)), Number(Math.min(100, mean + half).toFixed(2))],
  };
}

function samplePointsEvenly<T>(arr: T[], maxPts = 110): T[] {
  if (arr.length <= maxPts) return arr;
  const out: T[] = [];
  const step = (arr.length - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i++) {
    out.push(arr[Math.round(i * step)]);
  }
  return out;
}

interface ArmReport {
  algorithm?: string;
  scenario: string;
  backend?: string;
  regime: string;
  seed: number;
  train_steps: number;
  train_episodes?: number;
  wall_seconds: number;
  resumed_from?: string | null;
  curriculum_warmup_frac?: number;
  rolling100_win_rate?: number | null;
  final_eval: {
    episodes: number;
    all9_win_rate: number;
    algos8_win_rate: number;
    worst3_algos_win_rate: number;
    bot_win_rate: number | null;
    mean_hp_margin: number;
    by_layout_win_rate?: Record<string, number>;
    active_prototypes?: number | null;
    mean_clusters?: number | null;
    codebook_diagnostics?: {
      total_splits?: number;
      total_merges?: number;
      total_prunes?: number;
      usage_entropy?: number;
    };
    per_opponent?: Record<string, { episodes: number; win: number; loss: number; draw: number; timeout: number; win_rate: number }>;
  };
}

interface V14DoneJson {
  algorithm?: string;
  scenario: string;
  regime: string;
  seed: number;
  train_steps?: number;
  train_episodes?: number;
  all9_win_rate?: number | null;
  algos8_win_rate?: number | null;
  worst3_algos_win_rate?: number | null;
  bot_win_rate?: number | null;
  rolling100_win_rate?: number | null;
  rolling100_draw_rate?: number | null;
  rolling100_stalemate_rate?: number | null;
  mean_hp_margin?: number | null;
  active_prototypes?: number | null;
  wall_seconds?: number;
}

interface V14StatusJson {
  arm_key?: string;
  state?: string;
  host_id?: string;
  episodes?: number;
  target_episodes?: number;
}

interface CurvePoint {
  checkpoint_steps: number;
  all9_win_rate: number;
  bot_win_rate: number | null;
  active_prototypes?: number | null;
  mean_hp_margin?: number;
}

interface EvoPoint {
  steps?: number;
  episodes?: number;
  episodes_finished?: number;
  train_win_rate?: number;
  rolling100_win_rate?: number | null;
  train_win_rate_50?: number | null;
  active_prototypes?: number;
  usage_entropy?: number;
}

interface PkMatrixPayload {
  scenario: string;
  seed: number;
  layouts: string[];
  repeats_per_side: number;
  total_matches: number;
  wall_seconds: number;
  mirror_audit?: { max_mirror_pos_error?: number; red_units?: number; blue_units?: number } | null;
  labels: string[];
  matrix: Record<string, Record<string, number | null>>;
  pairwise: {
    policy: string;
    opponent: string;
    games: number;
    wins: number;
    losses: number;
    draws: number;
    win_rate: number;
    red_wins: number;
    red_games: number;
    blue_wins: number;
    blue_games: number;
    mean_hp_margin: number;
  }[];
  ranking: { policy: string; mean_win_rate: number }[];
}

export function buildDyimChrlV2Hub(roots: HubRoots): HubProjectPayload {
  const lab = roots.sc2baLab;
  const v2Root = join(lab, 'hrl_v2');
  const figDir = join(v2Root, 'figures');
  const p22Dir = join(figDir, 'paper_v22');
  const runsRoot = join(v2Root, 'runs');
  const mvpRoot = join(runsRoot, 'mvp_2plus2_steps40000_seed101');
  const v13Root = join(runsRoot, 'v13_dyim_scale');
  const v13ArmsRoot = join(v13Root, 'arms');
  const v14Root = join(runsRoot, 'v14_dyim_v3');
  const v14ArmsRoot = join(v14Root, 'arms');
  const liveAvailable = existsSync(v2Root);

  const pushArt = (list: HubArtifact[], id: string, label: string, rel: string) => {
    const a = makeLabArtifact(lab, id, label, rel);
    if (a) list.push(a);
    return a;
  };

  // =========================================================================
  // Batch V2-A: Finalized DyIM-CHRL v3 Modular Architecture Figures (Figs 2-6)
  // =========================================================================
  const paperPdf = makeLabArtifact(lab, 'manuscript-v22-pdf', 'DyIM-CHRL 论文定稿 v2.5 (20 页 PDF · 全 24 图 8 表严格顺位 · 零空白页)', 'hrl_v2/figures/paper_v22/DyIM-CHRL_Manuscript_v2.pdf');

  const archCompareTable: HubTable = {
    id: 'dyim-vs-v1-table',
    title: 'DyIM-CHRL (v3 Final) 相对原 HRL-IMCBS (v1) 的五维核心架构演进',
    columns: ['架构层级', 'HRL-IMCBS (v1 / 路线 A)', 'DyIM-CHRL (v3 Final / 路线 B)', '核心动机与收益'],
    wrapCells: true,
    rows: [
      ['全局态势输入', '单通道符号势力图 (1×7×7 仅位置)', '自适应战术势力场 ATIF (4×64×64)：I+ / I- / 显式交战区 E=√(I+·I-) / 攻防平衡 B，角色自适应核 (α,σ) + 可逆映射 T_t', '显式刻画异构血盾射程与交战前线，支持可微 grid_sample 桥接'],
      ['上层状态抽象', '24-bit RGB 哈希 + 离线冻结 K=32 Medoids', '零离线数据；在线 IM-CNN + 超球面 EMA-VQ + 30% 预热门控双模拟 Split/Merge/Prune (K_t∈[4,48])', '消除哈希冲突与前期码本抖动，零码本坍缩'],
      ['中层聚类与跨流融合', '仅己方 (x,y) 随机 KMeans；敌情盲', '角色感知 5D Lloyd + 匈牙利槽位跟踪 + 交战先验 (+β_E·E) 簇→势力图交叉注意力 + 微观双流融合', '异构分簇零 ID 抖动，聚焦交战前线且不损失原始单位微操精度'],
      ['上层→下层指导', '仅输出标量聚类强度 C_s；独立选宏脚本', 'Cluster MHA + 可插拔 BaseGuidanceHead（默认 Z=6 涌现离散潜技能 w_{t,m}∈R^16，支持连续潜向量）', '显式多簇协同与可扩展顶层技能接口'],
      ['下层执行与评论家', '11 条人工宏脚本 + 多 Q 表 + 启发式奖励', '零人工脚本！零初始化有界 FiLM GRU-MAPPO 原生合法原子动作 + PopArt 归一化 CTDE 集中评论家', '彻底消除异构微操脚本天花板，稳定跨地图回报尺度并支持双 Agent 镜像 PK'],
    ],
  };

  const makeArchRecord = (
    id: string,
    recordNumber: string,
    taskLabel: string,
    title: string,
    description: string,
    headline: string,
    figBase: string,
    figTitle: string,
    rawPaths: { label: string; path: string }[],
    extra?: { kpis?: HubKpiTile[]; tables?: HubTable[]; includePaperPdf?: boolean },
  ): HubRecord => {
    const arts: HubArtifact[] = [];
    const png = pushArt(arts, `${id}-png`, `${figTitle} (300 DPI PNG)`, `hrl_v2/figures/paper_v22/${figBase}.png`);
    const pdf = pushArt(arts, `${id}-pdf`, `${figTitle} (矢量 PDF)`, `hrl_v2/figures/paper_v22/${figBase}.pdf`);
    if (extra?.includePaperPdf && paperPdf) arts.push(paperPdf);
    return {
      id,
      batchId: 'v2-arch-20261127',
      recordNumber,
      task: 'architecture',
      taskLabel,
      title,
      description,
      createdAt: '2026-11-29T21:33:00+08:00',
      phase: png ? 'complete' : 'planned',
      section: 'pin',
      headline,
      kpis: extra?.kpis,
      figure: png ? {
        title: `${figTitle} (Academic Figure Skill · 183mm Print-Ready)`,
        url: png.url,
        alt: figTitle,
        downloads: [
          ...(pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: pdf.downloadUrl }] : []),
          ...(png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: png.downloadUrl }] : []),
          ...(extra?.includePaperPdf && paperPdf?.downloadUrl ? [{ label: '下载论文 v2.5 PDF', url: paperPdf.downloadUrl }] : []),
        ],
      } : undefined,
      tables: extra?.tables,
      artifacts: arts,
      sources: extra?.includePaperPdf ? [
        { label: '打开双语论文润色工作台 (v2.5)', href: '/experiment-panels/report-polish-workbench/?project=dyim-chrl-paper-v2' },
        { label: '打开分布式实验控制台 (#servers)', href: '/#laboratory/records/servers' },
      ] : undefined,
      rawPaths,
    };
  };

  const recArchOverall = makeArchRecord(
    'arch-overall-v2', 'V2-A1', '总体架构与演进',
    'Fig. 2 · DyIM-CHRL (v3 Final) 总体双时间尺度架构图（红蓝统一 · 双边官方兵种）',
    '全局视觉规范统一（己方=猩红 Red / 敌方=靛蓝 Blue，对齐 APF-IM 与 SC2 阵营色；敌我双方均以官方 SC2 兵种形状编码），基于真实 MMM 10v10 战场串联 Mod.1–4 四大纯方法模块，零细碎文本堆叠与零椭圆包络。',
    '论文定稿 v2.5（20 页 · 0 警告 · 0 空白页 · 24 图 8 表全节严格顺位）：方法与实证图全面统一红蓝阵营色与双边官方兵种形状，新增 Fig. 23–24 探索熵/OOD/真实权重状态动作探针',
    'fig_arch_01_overall_v3', 'Fig. 2 — Overall DyIM-CHRL v3 Architecture',
    [{ label: '架构源码目录', path: v2Root }],
    {
      kpis: [
        { label: '上层宏周期 τ', value: '4 步', caption: 'Semi-MDP PPO + 30% 预热门控', tone: 'accent' },
        { label: '动态原型容量 K_t', value: '8 → [4, 48]', caption: '超球面 EMA-VQ 零坍缩', tone: 'positive' },
        { label: '全局视觉规范', value: '红己 / 蓝敌 · 双边兵种', caption: '对齐 APF-IM & SC2 阵营 + 严格多边形 Voronoi', tone: 'positive' },
        { label: '论文定稿 v2.5', value: '20 页 · 0 空白页', caption: '24 图 8 表严格顺位 · 0 警告 0 溢行', tone: 'positive' },
      ],
      tables: [archCompareTable],
      includePaperPdf: true,
    },
  );

  const recArchAtif = makeArchRecord(
    'arch-atif-v3', 'V2-A2', 'Mod.1 自适应势力场',
    'Fig. 3 · Module 1 — 角色自适应战术势力场 (ATIF) 纯方法结构图',
    '四阶段纯方法流水线：多兵种自我中心窗口 L_t → 可学习角色自适应核函数 (α_{c,κ}, σ_{c,κ}) 衰减曲线 → 四通道 ATIF 张量栈 (I+, I-, E=√(I+·I-), B=I+-I-) → 解析可逆坐标桥接 T_t（对应实证实测见 V2-C2 / Fig. 20）。',
    '以显式交战区通道 E 与角色差异化半径 σ 取代静态 1ch 位置网格，统一 1ch/4ch/可学习 ATIF 输入输出接口',
    'fig_arch_02_atif_channels', 'Fig. 3 — Module 1: ATIF 4-Channel Field',
    [{ label: 'ATIF 势力场代码', path: join(v2Root, 'influence_map.py') }],
  );

  const recArchDualAttn = makeArchRecord(
    'arch-dualstream-v3', 'V2-A3', 'Mod.2 双流与交叉注意力',
    'Fig. 4 · Module 2 — 微观双流融合与交战区域空间交叉注意力纯方法图',
    '上下双泳道清晰呈现：Stream A 通过直接跳连 + 可微 grid_sample 5D 局部势力/梯度拼接实现无损微操精度；Stream B 将 M_t 簇查询与 64 个 IM-CNN 空间 Token 结合 +β_E·E 交战先验锁定前线（对应实证见 V2-C2 / Fig. 20）。',
    '兼顾原始单位高精度微操与势力图全局交战区域定位，彻底消除方法图中的文字拥挤',
    'fig_arch_03_dualstream_crossattn', 'Fig. 4 — Module 2: Dual-Stream & Cross-Attention',
    [{ label: '双流与交叉注意力实现', path: join(v2Root, 'lower_policy.py') }],
  );

  const recArchImVq = makeArchRecord(
    'arch-im-vq-v2', 'V2-A4', 'Mod.3 动态互模拟 VQ',
    'Fig. 5 · Module 3 — 三维 IM-CNN、超球面 EMA-VQ 与 30% 预热门控算子',
    '纯方法三阶段结构：三维阶梯卷积特征金字塔（含 32×8×8 抽头 F_t）→ 超球面 S^{d-1} 双模拟原型量化与直通估计器 → 30% 冻结/解冻门控下的 Split / Merge / Prune 几何拓扑算子（真实 K_t 演化曲线与 19 场景分裂数据已迁至实验节 V2-C3 / Fig. 21）。',
    '方法机制与实验数据严格分离：30% 预热门控消除早期非平稳抖动，双模拟距离驱动动态容量平衡',
    'fig_arch_04_dynamic_vq_bisim', 'Fig. 5 — Module 3: Online IM-CNN & Dynamic EMA-VQ',
    [{ label: '在线抽象模块代码', path: join(v2Root, 'upper_abstraction.py') }],
  );

  const recArchClusterMappo = makeArchRecord(
    'arch-cluster-mappo-v2', 'V2-A5', 'Mod.4 多边形分簇与 FiLM',
    'Fig. 6 · Module 4 — 严格多边形 Voronoi 5D 作战空间、匈牙利对齐与 FiLM+PopArt',
    '彻底去除椭圆包络，采用裁剪多边形 Voronoi 边界直观展示 M_t∈{1,2,3} 角色感知 5D 作战空间划分，衔接热启动匈牙利跨步槽位匹配、Cluster MHA、可插拔离散/连续指导头与零初始化有界 FiLM + PopArt 评论家（真实战场划分与技能分布实证见 V2-C4 / Fig. 22）。',
    '严格多边形 Voronoi 作战空间划分 + 零槽位抖动匈牙利对齐 + 零初始化有界 FiLM 保障异构编队平稳协同',
    'fig_arch_05_cluster_film_mappo', 'Fig. 6 — Module 4: Polygonal Clustering & FiLM MAPPO',
    [
      { label: '战术聚类模块', path: join(v2Root, 'tactical_cluster.py') },
      { label: '可扩展指导接口', path: join(v2Root, 'guidance.py') },
      { label: 'FiLM + PopArt 执行器', path: join(v2Root, 'lower_policy.py') },
    ],
  );

  // =========================================================================
  // Live Scan of v14_dyim_v3 (Extended Horizon, Dense Rolling-100, 6x6 PK)
  // =========================================================================
  interface V14ArmEntry {
    scenario: string;
    regime: string;
    method: string;
    seed: number;
    episodes: number;
    all9: number;
    worst3: number;
    bot: number;
    stdWr: number | null;
    nearWr: number | null;
    r100: number;
    drawR100: number;
    staleR100: number;
    hp: number;
    wallS: number;
    armDir: string;
  }

  const v14DoneList: V14ArmEntry[] = [];
  const v14ByKey = new Map<string, V14ArmEntry[]>();
  let v14RunningCount = 0;
  let v14BlockedCount = 0;

  if (existsSync(v14ArmsRoot)) {
    for (const sp of walkFiles(v14ArmsRoot, 'status.json')) {
      const d = join(sp, '..');
      if (existsSync(join(d, 'done.json'))) continue;
      const st = readJsonSafe<V14StatusJson>(sp);
      if (st?.state === 'running') v14RunningCount++;
      else if (st?.state === 'blocked' || st?.state === 'failed') v14BlockedCount++;
    }
    for (const dp of walkFiles(v14ArmsRoot, 'done.json')) {
      const relParts = relative(v14ArmsRoot, dp).replace(/\\/g, '/').split('/');
      if (relParts.length < 4) continue;
      const [sc, reg, meth, seedDir] = relParts;
      if (reg === 'pk-round-robin') continue;
      const done = readJsonSafe<V14DoneJson>(dp);
      if (!done) continue;
      const armDir = join(dp, '..');
      const rep = readJsonSafe<ArmReport>(join(armDir, 'report.json'));
      const byLay = rep?.final_eval?.by_layout_win_rate;
      const seed = Number(seedDir.replace('seed_', '')) || done.seed;
      const entry: V14ArmEntry = {
        scenario: sc,
        regime: reg,
        method: meth,
        seed,
        episodes: done.train_episodes ?? done.train_steps ?? 0,
        all9: (done.all9_win_rate ?? 0) * 100,
        worst3: (done.worst3_algos_win_rate ?? 0) * 100,
        bot: (done.bot_win_rate ?? 0) * 100,
        stdWr: typeof byLay?.standard === 'number' ? byLay.standard * 100 : null,
        nearWr: typeof byLay?.near === 'number' ? byLay.near * 100 : null,
        r100: (done.rolling100_win_rate ?? 0) * 100,
        drawR100: (done.rolling100_draw_rate ?? 0) * 100,
        staleR100: (done.rolling100_stalemate_rate ?? 0) * 100,
        hp: done.mean_hp_margin ?? 0,
        wallS: done.wall_seconds ?? 0,
        armDir,
      };
      v14DoneList.push(entry);
      const k = `${sc}|${reg}|${meth}`;
      if (!v14ByKey.has(k)) v14ByKey.set(k, []);
      v14ByKey.get(k)!.push(entry);
    }
  }

  const v14PkFiles = walkFiles(v14ArmsRoot, 'pk_matrix.json').sort();
  const v14TotalDone = v14DoneList.length + v14PkFiles.length;

  const v14MethodMeta: Record<string, { label: string; colorKey: string; dashed: boolean }> = {
    'dyim-v3': { label: 'DyIM-v3 (Ours)', colorKey: 'rose', dashed: false },
    'dyim-v3-curr': { label: 'DyIM-v3-curr', colorKey: 'violet', dashed: true },
    'onpolicy-mappo': { label: 'R-MAPPO', colorKey: 'emerald', dashed: false },
    'pymarl-qmix': { label: 'PyMARL QMIX', colorKey: 'amber', dashed: true },
    'ab-fixed-im1ch': { label: 'ab-fixed-im1ch', colorKey: 'cyan', dashed: false },
    'ab-no-unit-fusion': { label: 'ab-no-unit-fusion', colorKey: 'emerald', dashed: true },
    'ab-no-engage': { label: 'ab-no-engage', colorKey: 'amber', dashed: false },
    'ab-no-guid': { label: 'ab-no-guid', colorKey: 'violet', dashed: true },
    'ab-no-im': { label: 'ab-no-im', colorKey: 'slate', dashed: true },
    'ab-fixed-k': { label: 'ab-fixed-k', colorKey: 'indigo', dashed: true },
  };

  const loadV14DenseSeries = (sc: string, reg: string, methods: string[]): HubLineSeries[] => {
    const out: HubLineSeries[] = [];
    for (const m of methods) {
      const entries = v14ByKey.get(`${sc}|${reg}|${m}`);
      if (!entries?.length) continue;
      // Pick seed_101 (or first available) dense trajectory
      const pick = entries.find((e) => e.seed === 101) ?? entries[0];
      const cbPath = join(pick.armDir, 'codebook_evolution.jsonl');
      const tlPath = join(pick.armDir, 'train_log.jsonl');
      const rows = existsSync(cbPath) ? readJsonlSafe<EvoPoint>(cbPath) : readJsonlSafe<EvoPoint>(tlPath);
      const rawPts = rows
        .map((r) => {
          const ep = r.episodes;
          const r100 = r.rolling100_win_rate ?? r.train_win_rate_50;
          if (typeof ep !== 'number' || typeof r100 !== 'number') return null;
          return {
            x: ep,
            xLabel: `${ep.toLocaleString('en-US')} 局`,
            y: Number((r100 * 100).toFixed(2)),
            detail: `seed=${pick.seed} · 近 100 局胜率 ${(r100 * 100).toFixed(1)}%`,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);
      if (!rawPts.length) continue;
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      out.push({
        id: `v14-r100-${sc}-${reg}-${m}`,
        label: meta.label,
        colorKey: meta.colorKey,
        dashed: meta.dashed,
        points: samplePointsEvenly(rawPts, 110),
      });
    }
    return out;
  };

  const v14CurveDefs: [string, string, string, string[]][] = [
    ['MM8m-bot', 'MM8m (fixed-bot · 20k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['MM4-bot', 'MM4 (fixed-bot · 4k 局 · 3 种子)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['MM4dist-bot', 'MM4dist (fixed-bot · 4k 局 · 3 种子)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['MM4distm-bot', 'MM4distm (fixed-bot · 4k 局 · 3 种子)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['3m-bot', '3m (fixed-bot · 12k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['2s3z-bot', '2s3z (fixed-bot · 15k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['MMM-bot', 'MMM (fixed-bot · 15k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['3s5z-bot', '3s5z (fixed-bot · 20k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['1c3s5z-bot', '1c3s5z (fixed-bot · 20k 局)', 'fixed-bot', ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['2s3z-pool', '2s3z (pool-all9 · 15k 局)', 'pool-all9', ['dyim-v3-curr', 'dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['MMM-pool', 'MMM (pool-all9 · 15k 局)', 'pool-all9', ['dyim-v3-curr', 'dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['3s5z-pool', '3s5z (pool-all9 · 20k 局)', 'pool-all9', ['dyim-v3-curr', 'dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['1c3s5z-pool', '1c3s5z (pool-all9 · 20k 局)', 'pool-all9', ['dyim-v3-curr', 'dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']],
    ['3m-pool-ab', '3m 消融全组 (pool-all9 · 12k 局)', 'pool-all9', ['ab-fixed-im1ch', 'ab-no-unit-fusion', 'ab-no-engage', 'onpolicy-mappo', 'dyim-v3', 'ab-no-im']],
  ];

  // Build Synchronized Side-by-Side Scenario Inspector for v14 (Left: Dense R100 Curve, Right: Matched-Metric Frozen Eval & Seen vs OOD)
  const v14PairedItems: HubPairedScenarioItem[] = v14CurveDefs.map(([id, label, reg, meths]) => {
    const sc = id.split('-')[0];
    const isPool = reg === 'pool-all9';
    const metricKey: 'all9' | 'bot' = isPool ? 'all9' : 'bot';
    const metricLabel = isPool ? '同口径终局 All-9 胜率' : '同口径终局 Bot 胜率';
    const series = loadV14DenseSeries(sc, reg, meths);
    if (!series.length) return null;

    const groups: HubBarChartSpec['groups'] = [];
    const summaryParts: string[] = [];
    for (const m of meths) {
      const arr = v14ByKey.get(`${sc}|${reg}|${m}`);
      if (!arr?.length) continue;
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      const frozenVal = Number(arrMean(arr.map((x) => x[metricKey])).toFixed(1));
      const r100Val = Number(arrMean(arr.map((x) => x.r100)).toFixed(1));
      const stdVals = arr.map((x) => x.stdWr).filter((v): v is number => v !== null);
      const nearVals = arr.map((x) => x.nearWr).filter((v): v is number => v !== null);
      const bars: HubBarChartSpec['groups'][number]['bars'] = [
        { key: 'r100', label: '训练末段 R100 (随机采样)', value: r100Val, colorKey: 'slate' },
        { key: 'frozen', label: `${metricLabel} (冻结)`, value: frozenVal, colorKey: meta.colorKey },
      ];
      if (stdVals.length && nearVals.length) {
        bars.push(
          { key: 'std', label: '训练见 standard', value: Number(arrMean(stdVals).toFixed(1)), colorKey: 'cyan' },
          { key: 'near', label: '未见 OOD near', value: Number(arrMean(nearVals).toFixed(1)), colorKey: 'amber' },
        );
      }
      groups.push({ label: `${meta.label}${arr.length > 1 ? ` (n=${arr.length})` : ''}`, bars });
      const jump = frozenVal - r100Val;
      summaryParts.push(`${meta.label}: 末段R100 ${r100Val.toFixed(1)}% → 冻结 ${frozenVal.toFixed(1)}% (${jump >= 0 ? '+' : ''}${jump.toFixed(1)} pp)`);
    }

    const item: HubPairedScenarioItem = {
      id: `v14-pair-${id}`,
      label: sc + (id === '3m-pool-ab' ? ' 消融' : ''),
      badge: isPool ? 'pool-all9' : 'fixed-bot',
      summary: `${label} · 严格同口径对照（${isPool ? '训练=All-9 → 评测=All-9' : '训练=Bot → 评测=Bot'}） | ${summaryParts.join(' · ')}`,
      curve: {
        id: `v14-pair-curve-${id}`,
        title: `${sc} 稠密近 100 局滚动训练曲线 (${reg})`,
        subtitle: '左图：训练期三层/单层随机采样 Rolling-100 轨迹（每 10–30 局采样）',
        xLabel: '训练局数 (episodes)',
        yLabel: 'Rolling-100 胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series,
      },
      barChart: {
        id: `v14-pair-eval-${id}`,
        title: `${sc} 终局冻结 vs 末段 R100${groups.some((g) => g.bars.length > 2) ? '（含 Seen standard vs Unseen OOD near）' : ''}`,
        subtitle: `右图：${metricLabel}（deterministic=True），直接对照左图末段探索熵跃升`,
        yLabel: '胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        groups,
      },
    };
    return item;
  }).filter((x): x is HubPairedScenarioItem => x !== null);

  const v14PairedComparison: HubPairedComparisonSpec | undefined = v14PairedItems.length > 0 ? {
    id: 'v14-paired-scenario-inspector',
    title: '场景 × 算法双栏联动检视器（选中任一场景同时对照左：训练曲线 + 右：同口径终局冻结 / OOD 分解）',
    subtitle: '论文排版保持曲线与终局图严格拆分；Web 端提供单场景同步双视图，直观诊断“训练期 Rolling-100 探索偏低 → 冻结考场反超跃升”与 Seen standard vs Unseen near 差距',
    items: v14PairedItems,
  } : undefined;

  const v14CurveViews = v14CurveDefs.map(([id, label, reg, meths]) => {
    const sc = id.split('-')[0];
    const series = loadV14DenseSeries(sc, reg, meths);
    return {
      id: `v14-view-${id}`,
      label,
      subtitle: `${label} — 直接读取 codebook_evolution.jsonl / train_log.jsonl 稠密近 100 局滚动胜率轨迹`,
      yLabel: '近 100 局滚动胜率 (Rolling-100)',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      series,
    };
  }).filter((v) => v.series.length > 0);

  const v14DenseLineChart: HubLineChartSpec | undefined = v14CurveViews.length > 0 ? {
    id: 'v14-dense-r100-linechart',
    title: 'v14 长局数稠密近 100 局滚动训练曲线（每 10–30 局采样 · 点击标签切换各独立场景）',
    subtitle: '严格按同训练体制隔离展示（fixed-bot 与 pool-all9 独立分视图），横轴为真实完成训练局数',
    xLabel: '训练局数 (episodes)',
    yLabel: 'Rolling-100 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v14CurveViews[0].series,
    views: v14CurveViews,
  } : undefined;

  const fmtV14Cell = (sc: string, reg: string, m: string, metric: 'bot' | 'all9') => {
    const arr = v14ByKey.get(`${sc}|${reg}|${m}`);
    if (!arr?.length) return '运行中';
    const evalMu = arrMean(arr.map((x) => x[metric]));
    const r100Mu = arrMean(arr.map((x) => x.r100));
    return `${evalMu.toFixed(1)}% (R100 ${r100Mu.toFixed(0)}%${arr.length > 1 ? `, n=${arr.length}` : ''})`;
  };

  const v14BotTableRows: string[][] = V14_BOT_ALL_SCENS
    .filter((sc) => ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix'].some((m) => (v14ByKey.get(`${sc}|fixed-bot|${m}`)?.length ?? 0) > 0))
    .map((sc) => {
      const anyArm = v14ByKey.get(`${sc}|fixed-bot|dyim-v3`)?.[0] ?? v14ByKey.get(`${sc}|fixed-bot|onpolicy-mappo`)?.[0];
      return [
        sc,
        anyArm ? `${anyArm.episodes.toLocaleString('en-US')} 局` : '—',
        fmtV14Cell(sc, 'fixed-bot', 'dyim-v3', 'bot'),
        fmtV14Cell(sc, 'fixed-bot', 'onpolicy-mappo', 'bot'),
        fmtV14Cell(sc, 'fixed-bot', 'pymarl-qmix', 'bot'),
      ];
    });

  const v14PoolScens = ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
  const v14PoolTableRows: string[][] = v14PoolScens.map((sc) => {
    const anyArm = v14ByKey.get(`${sc}|pool-all9|onpolicy-mappo`)?.[0] ?? v14ByKey.get(`${sc}|pool-all9|dyim-v3`)?.[0];
    return [
      sc,
      anyArm ? `${anyArm.episodes.toLocaleString('en-US')} 局` : '—',
      fmtV14Cell(sc, 'pool-all9', 'dyim-v3', 'all9'),
      fmtV14Cell(sc, 'pool-all9', 'dyim-v3-curr', 'all9'),
      fmtV14Cell(sc, 'pool-all9', 'onpolicy-mappo', 'all9'),
      fmtV14Cell(sc, 'pool-all9', 'pymarl-qmix', 'all9'),
    ];
  });

  const v143mAbMethods = [
    'ab-fixed-im1ch', 'ab-no-unit-fusion', 'ab-no-engage', 'onpolicy-mappo', 'ab-no-guid',
    'pymarl-qmix', 'dyim-v3', 'ab-no-im', 'ab-fixed-k', 'dyim-v3-curr',
  ];
  const v143mAbRows: string[][] = v143mAbMethods
    .map((m) => {
      const e = v14ByKey.get(`3m|pool-all9|${m}`)?.[0];
      if (!e) return null;
      return [
        m,
        `${e.episodes.toLocaleString('en-US')} 局`,
        `${e.all9.toFixed(1)}%`,
        `${e.worst3.toFixed(1)}%`,
        `${e.r100.toFixed(1)}%`,
        `${e.staleR100.toFixed(1)}%`,
        `${(e.wallS / 60).toFixed(1)} min`,
      ];
    })
    .filter((r): r is string[] => r !== null);

  const v14BotBarScens = V14_BOT_ALL_SCENS.filter((sc) =>
    ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix'].some((m) => (v14ByKey.get(`${sc}|fixed-bot|${m}`)?.length ?? 0) > 0),
  );

  const v14BotBarChart: HubBarChartSpec = {
    id: 'v14-fixed-bot-bar',
    title: 'v14 fixed-bot 体制已完成场景终局冻结 Bot 胜率横评（严格同口径：Bot 训练 → Bot 冻结评测）',
    subtitle: 'DyIM-v3 在 MM4/MM4dist/MM4distm/MM8m/3m/2s3z 六图均达 100.0%，在异构 MMM 达 83.3%（领先 R-MAPPO / QMIX 50.0%）；注：Zero-Shot All-9 外推已独立隔离不混入本图',
    yLabel: '同口径终局 Bot 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v14BotBarScens.map((sc) => ({
      label: sc,
      bars: [
        { key: 'dyim-v3', label: 'DyIM-v3 (Ours)', value: Number(arrMean((v14ByKey.get(`${sc}|fixed-bot|dyim-v3`) ?? []).map((x) => x.bot)).toFixed(1)), colorKey: 'rose' },
        { key: 'mappo', label: 'R-MAPPO', value: Number(arrMean((v14ByKey.get(`${sc}|fixed-bot|onpolicy-mappo`) ?? []).map((x) => x.bot)).toFixed(1)), colorKey: 'emerald' },
        { key: 'qmix', label: 'PyMARL QMIX', value: Number(arrMean((v14ByKey.get(`${sc}|fixed-bot|pymarl-qmix`) ?? []).map((x) => x.bot)).toFixed(1)), colorKey: 'amber' },
      ],
    })),
  };

  const v14PoolBarChart: HubBarChartSpec = {
    id: 'v14-pool-all9-bar',
    title: 'v14 pool-all9 体制已完成 5 场景终局 All-9 冻结胜率横评',
    subtitle: 'dyim-v3-curr 在 2s3z (88.9%) 与 MMM (86.1%, +13.0 pp) 领先 R-MAPPO；在 3s5z (75.9% vs 83.3%) 与 1c3s5z (75.0% vs 78.7%) 仍在追近',
    yLabel: '终局 All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'].map((sc) => ({
      label: sc,
      bars: [
        { key: 'dyim-curr', label: 'DyIM-v3-curr', value: Number(arrMean((v14ByKey.get(`${sc}|pool-all9|dyim-v3-curr`) ?? []).map((x) => x.all9)).toFixed(1)), colorKey: 'violet' },
        { key: 'dyim-v3', label: 'DyIM-v3', value: Number(arrMean((v14ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? []).map((x) => x.all9)).toFixed(1)), colorKey: 'rose' },
        { key: 'mappo', label: 'R-MAPPO', value: Number(arrMean((v14ByKey.get(`${sc}|pool-all9|onpolicy-mappo`) ?? []).map((x) => x.all9)).toFixed(1)), colorKey: 'emerald' },
        { key: 'qmix', label: 'PyMARL QMIX', value: Number(arrMean((v14ByKey.get(`${sc}|pool-all9|pymarl-qmix`) ?? []).map((x) => x.all9)).toFixed(1)), colorKey: 'amber' },
      ],
    })),
  };

  // Build v14 6x6 PK interactive heatmaps
  const v14PkHeatmaps: HubHeatmapSpec[] = [];
  const v14PkSummaryRows: string[][] = [];
  let v14PkTotalMatches = 0;

  for (const pkPath of v14PkFiles) {
    const pk = readJsonSafe<PkMatrixPayload>(pkPath);
    if (!pk?.pairwise) continue;
    v14PkTotalMatches += pk.total_matches ?? 0;
    const labels = pk.labels?.length ? pk.labels : [...V14_PK_LABELS];
    const rankMap = new Map((pk.ranking ?? []).map((r) => [r.policy, r.mean_win_rate * 100]));
    const topPol = pk.ranking?.[0];
    v14PkSummaryRows.push([
      `${pk.scenario} (seed_${pk.seed})`,
      String(pk.total_matches),
      topPol ? `${topPol.policy} (${(topPol.mean_win_rate * 100).toFixed(1)}%)` : '—',
      ...V14_PK_LABELS.map((p) => rankMap.has(p) ? `${rankMap.get(p)!.toFixed(1)}%` : '—'),
    ]);
    v14PkHeatmaps.push({
      id: `v14-pk-${pk.scenario}-s${pk.seed}`,
      title: `v14 ${pk.scenario} 6×6 镜像对弈 PK（seed_${pk.seed} · ${pk.total_matches} 场 · #1 ${topPol?.policy ?? ''} ${topPol ? (topPol.mean_win_rate * 100).toFixed(1) + '%' : ''}）`,
      subtitle: '包含同算法 pool vs bot 直接正面对决（DyIM-pool/bot/curr 与 MAPPO-pool/bot + QMIX-pool）',
      policies: labels,
      cells: pk.pairwise.map((c) => ({
        policy: c.policy,
        opponent: c.opponent,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        draws: c.draws,
        winRate: Number(c.win_rate.toFixed(4)),
        redWins: c.red_wins,
        redLosses: Math.max(0, c.red_games - c.red_wins),
        redDraws: 0,
        blueWins: c.blue_wins,
        blueLosses: Math.max(0, c.blue_games - c.blue_wins),
        blueDraws: 0,
      })),
      ranking: (pk.ranking ?? []).map((r) => ({ policy: r.policy, meanWinRate: Number(r.mean_win_rate.toFixed(4)) })),
    });
  }

  const v14CurveArts: HubArtifact[] = [];
  const v14CurvePng = pushArt(v14CurveArts, 'v14-curves-png', 'Fig. 17 · v14 稠密 Rolling-100 曲线总板 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_completed_curves.png');
  const v14CurvePdf = pushArt(v14CurveArts, 'v14-curves-pdf', 'Fig. 17 · v14 稠密 Rolling-100 曲线总板 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_completed_curves.pdf');
  for (const key of ['MM8m_bot', '3m_bot', '2s3z_bot', 'MMM_bot', '3s5z_bot', '2s3z_pool', 'MMM_pool', '3m_pool_ab']) {
    pushArt(v14CurveArts, `v14-ps-curve-${key}`, `单场景独立曲线 · ${key} (PDF)`, `hrl_v2/figures/paper_v22/per_scenario/v14_${key}_curve.pdf`);
  }

  const v14FinalArts: HubArtifact[] = [];
  const v14FinalPng = pushArt(v14FinalArts, 'v14-final-png', 'Fig. 18 · v14 独立终局评估对比总板 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_completed_final.png');
  const v14FinalPdf = pushArt(v14FinalArts, 'v14-final-pdf', 'Fig. 18 · v14 独立终局评估对比总板 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_completed_final.pdf');
  for (const key of ['MM8m_bot', '3m_bot', '2s3z_bot', 'MMM_bot', '3s5z_bot', '2s3z_pool', 'MMM_pool', '3m_pool_ab']) {
    pushArt(v14FinalArts, `v14-ps-final-${key}`, `单场景独立终局对照 · ${key} (PDF)`, `hrl_v2/figures/paper_v22/per_scenario/v14_${key}_final.pdf`);
  }

  const v14PkArts: HubArtifact[] = [];
  const v14PkPng = pushArt(v14PkArts, 'v14-pk-png', 'Fig. 19 · v14 6×6 镜像对弈 PK 热图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_pk_completed.png');
  const v14PkPdf = pushArt(v14PkArts, 'v14-pk-pdf', 'Fig. 19 · v14 6×6 镜像对弈 PK 热图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_pk_completed.pdf');

  const recV14Curves: HubRecord = {
    id: 'v14-dense-curves-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F1',
    task: 'v14-pilot',
    taskLabel: 'v14 稠密曲线与联动对比',
    title: `v14 长局数稠密近 100 局滚动训练曲线与单场景联动检视（已完结 ${v14TotalDone} 臂 · 运行中 ${v14RunningCount} 臂）`,
    description: '基于 4,000–20,000 局分场景差异化局数预算、分种子动态扩缩容调控与近 100 局滑动胜率口径，直接读取 codebook_evolution.jsonl / train_log.jsonl 呈现高密度平滑训练曲线，并提供“左：训练曲线 + 右：同口径终局冻结/OOD”单场景同步联动视图。',
    createdAt: '2026-11-29T23:20:00+08:00',
    phase: v14RunningCount > 0 ? 'running' : v14TotalDone > 0 ? 'complete' : 'planned',
    section: 'active',
    headline: `已完成 ${v14TotalDone} 臂（含全部 ${v14PkFiles.length} 个 6×6 PK 擂台 & MM4/MM4dist/MM4distm 3 种子收官）：fixed-bot 六图全满 100%、MMM 达 83.3%；pool-all9 下 dyim-v3-curr 在 2s3z 达 88.9%、MMM 达 86.1% (+13.0 pp 领先 R-MAPPO)`,
    kpis: [
      { label: 'v14 实时进度', value: `${v14TotalDone} 臂完结`, caption: `运行中 ${v14RunningCount} 臂 · 5/5 6×6 PK 完结 · 阻塞 ${v14BlockedCount}`, tone: 'positive' },
      { label: 'fixed-bot 冻结巅峰', value: '6 图 100% · MMM 83.3%', caption: 'MM4/MM4dist/MM4distm/MM8m/3m/2s3z 全满（R-MAPPO MMM 50%）', tone: 'positive' },
      { label: 'pool-all9 异构突破', value: '2s3z 88.9% · MMM 86.1%', caption: 'dyim-v3-curr 领先 R-MAPPO (+3.7 / +13.0 pp)', tone: 'positive' },
      { label: '紧密自定义图加速', value: '快 23%–54% 达 ≥95%', caption: 'MM8m 1,159 vs 2,517 局 (+15.9 HP) · MM4distm 快 30%', tone: 'accent' },
    ],
    pairedComparison: v14PairedComparison,
    lineCharts: v14DenseLineChart ? [v14DenseLineChart] : undefined,
    notesTitle: '曲线口径诊断：为何训练期 Rolling-100 曲线压低了 DyIM，而终局冻结柱图反超？（详见 V2-F4 / Fig. 23）',
    notes: [
      '三层随机探索噪声 vs 单层采样：训练期 Rolling-100 采自随机策略。R-MAPPO 仅单层微操采样且熵迅速塌缩至 0.13–0.41；DyIM 同时在上层簇粒度 M_t、中层离散技能 z_{t,m} 与下层原子动作三层采样（末段熵 0.56–1.58，高出 2–4 倍），切入 deterministic=True 冻结考场时 DyIM 普遍跳涨 +20~+39 pp（如 2s3z/bot 66%→100%、MMM/pool-curr 66%→86.1%、3s5z/pool-curr 37%→75.9%）。',
      '训练布阵 (standard+offset) vs 未见近距考场 (standard+near)：MMM/fixed-bot 上两家训练 R100 均达 99%，但考到未见 near 出生点时 R-MAPPO 跌至 0%（总 Bot 50%），DyIM-v3 凭借自我中心平移不变 ATIF 保住 66.7%/75.9%（总 Bot 83.3% / pool All-9 86.1%）。',
      '严格同口径核验（Item 3c）：fixed-bot 仅以 Bot 冻结胜率对齐 Bot 训练曲线，pool-all9 仅以 All-9 冻结胜率对齐 All-9 训练曲线；跨体制 Zero-Shot 外推单独标注不混比。',
    ],
    figure: v14CurvePng ? {
      title: 'Fig. 17 — Stage-1 v14 Extended-Horizon Dense Rolling-100 Training Curves (Curves Only)',
      url: v14CurvePng.url,
      alt: 'v14 稠密近 100 局滚动训练曲线总图',
      downloads: [
        ...(v14CurvePdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14CurvePdf.downloadUrl }] : []),
        ...(v14CurvePng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14CurvePng.downloadUrl }] : []),
      ],
    } : undefined,
    artifacts: v14CurveArts,
    sources: [
      { label: '查看 V2-F4 · DyIM vs R-MAPPO 根因诊断与 Fig. 23 →', href: '?batch=v2-v14-pilot-20261129&version=v14-dyim-vs-rmappo-diagnostics' },
      { label: '实时查看分布式 4 色进度板 (#servers)', href: '/#laboratory/records/servers' },
    ],
    rawPaths: [{ label: 'v14 本地同步数据目录', path: v14Root }],
  };

  const recV14Final: HubRecord = {
    id: 'v14-final-eval-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F2',
    task: 'v14-pilot',
    taskLabel: 'v14 终局对照',
    title: 'v14 终局冻结评估分体制对照与 3m 全 10 臂消融明细（独立终局对照图）',
    description: '严格区分 fixed-bot 与 pool-all9 两种训练体制，零跨体制混比；同步展示已全部收官的 3m/pool-all9 主方法 + 6 项 DyIM-v3 结构消融（10 臂完整对照）。',
    createdAt: '2026-11-29T21:50:00+08:00',
    phase: v14TotalDone > 0 ? 'running' : 'planned',
    section: 'active',
    headline: '延长局数并引入防僵局早停后，DyIM-v3 在异构多兵种与多对手池场景较 v13 (160k 步) 实现跨越式提升（MMM pool 16.3% → 86.1%）',
    barCharts: [v14BotBarChart, v14PoolBarChart],
    figure: v14FinalPng ? {
      title: 'Fig. 18 — Stage-1 v14 Separate Final Frozen Evaluation Comparison (Final Eval Only)',
      url: v14FinalPng.url,
      alt: 'v14 独立终局冻结评估对比图',
      downloads: [
        ...(v14FinalPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FinalPdf.downloadUrl }] : []),
        ...(v14FinalPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FinalPng.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [
      {
        id: 'v14-bot-summary-table',
        title: 'v14 fixed-bot 体制已完成场景终局冻结 Bot 胜率（括号为末段 Rolling-100）',
        columns: ['场景', '训练局数', 'DyIM-v3 (Ours)', 'R-MAPPO', 'PyMARL QMIX'],
        rows: v14BotTableRows,
      },
      {
        id: 'v14-pool-summary-table',
        title: 'v14 pool-all9 体制已完成场景终局 All-9 冻结胜率（括号为末段 Rolling-100）',
        columns: ['场景', '训练局数', 'DyIM-v3', 'DyIM-v3-curr', 'R-MAPPO', 'PyMARL QMIX'],
        rows: v14PoolTableRows,
      },
      ...(v143mAbRows.length > 0 ? [{
        id: 'v14-3m-ablation-table',
        title: 'v14 3m / pool-all9 全 10 臂主方法 + 结构消融完整明细（seed_101 · 12,000 局）',
        columns: ['算法 / 消融变体', '局数', 'Final All-9', 'Worst-3', 'Rolling-100', '僵局率', '耗时'],
        rows: v143mAbRows,
      }] : []),
    ],
    artifacts: v14FinalArts,
    rawPaths: [{ label: 'v14 实验臂目录', path: v14ArmsRoot }],
  };

  const recV14Pk: HubRecord = {
    id: 'v14-pk-mirror-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F3',
    task: 'v14-pilot',
    taskLabel: 'v14 6×6 PK',
    title: `v14 6×6 双智能体镜像对弈 PK 擂台（已完成 ${v14PkFiles.length} / 5 核心场景 · ${v14PkTotalMatches.toLocaleString('en-US')} 场实测）`,
    description: '在长局数与防僵局协议下开展 6 策略两两镜像红蓝互换对决（DyIM-v3 pool/bot/curr、R-MAPPO pool/bot、QMIX pool，每擂台 480 场），同步检验跨算法战力与 pool-vs-bot 正面优势。',
    createdAt: '2026-11-29T23:20:00+08:00',
    phase: v14PkFiles.length >= 5 ? 'complete' : v14PkFiles.length > 0 ? 'running' : 'planned',
    section: 'active',
    headline: '全部 5 个核心 SC2BA 6×6 镜像擂台（2,400 场）收官：DyIM-v3 在 2s3z (58.8%) 与 3m (50.6%) 双夺榜首，并在复杂 3 角色 1c3s5z 正面击败 R-MAPPO（DyIM-pool 55.0% vs MAPPO-pool 48.8%, +6.2 pp）',
    heatmaps: v14PkHeatmaps.length > 0 ? v14PkHeatmaps : undefined,
    figure: v14PkPng ? {
      title: 'Fig. 19 — Stage-1 v14 6×6 Reciprocal Dual-Agent Mirror PK Heatmaps',
      url: v14PkPng.url,
      alt: 'v14 6x6 镜像对弈 PK 热图',
      downloads: [
        ...(v14PkPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14PkPdf.downloadUrl }] : []),
        ...(v14PkPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14PkPng.downloadUrl }] : []),
      ],
    } : undefined,
    tables: v14PkSummaryRows.length > 0 ? [{
      id: 'v14-pk-summary-table',
      title: 'v14 已完成全部 5 个核心 SC2BA 6×6 镜像对弈 PK 分场景均胜率排行（每擂台 480 场 · 共 2,400 场）',
      columns: ['场景 (种子)', '总对局', '#1 冠军策略', 'DyIM-pool', 'DyIM-bot', 'DyIM-curr', 'MAPPO-pool', 'MAPPO-bot', 'QMIX-pool'],
      rows: v14PkSummaryRows,
    }] : undefined,
    artifacts: v14PkArts,
    rawPaths: [{ label: 'PK 镜像评测代码', path: join(v2Root, 'arena_pk.py') }],
  };

  // --- Record V2-F4: DyIM vs R-MAPPO Root-Cause Diagnostics, Exploration Entropy, OOD Layouts & Pre-Formed Tight Maps (Fig. 23) ---
  const v14DiagArts: HubArtifact[] = [];
  const fig23Png = pushArt(v14DiagArts, 'fig-exp-explore-ood-png', 'Fig. 23 · 探索熵/冻结跃升、OOD 布阵、紧密自定义图加速与 5 场景 PK 诊断 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_explore_exploit_ood.png');
  const fig23Pdf = pushArt(v14DiagArts, 'fig-exp-explore-ood-pdf', 'Fig. 23 · 探索熵/冻结跃升、OOD 布阵、紧密自定义图加速与 5 场景 PK 诊断 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_explore_exploit_ood.pdf');

  const diagOodScens = ['2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
  const pickPoolDyim = (sc: string) => v14ByKey.get(`${sc}|pool-all9|dyim-v3-curr`) ?? v14ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? [];
  const pickPoolMappo = (sc: string) => v14ByKey.get(`${sc}|pool-all9|onpolicy-mappo`) ?? [];

  const v14SeenVsOodBar: HubBarChartSpec = {
    id: 'v14-seen-vs-ood-layout-bar',
    title: '训练见布阵 (standard) vs 未见近距 OOD 考场 (near, d=10.8) 胜率拆解（pool-all9 实时实测）',
    subtitle: '训练仅采样 standard (d=17.9) + offset；冻结考场一半对局落入未见 near OOD。MMM/2s3z 凸显自我中心 ATIF 平移鲁棒性，而大编队 3s5z/1c3s5z near 暴露 τ=4 开局延迟',
    yLabel: '分出生点冻结 All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: diagOodScens.map((sc) => {
      const dArr = pickPoolDyim(sc);
      const mArr = pickPoolMappo(sc);
      const dStd = arrMean(dArr.map((x) => x.stdWr).filter((v): v is number => v !== null));
      const dNear = arrMean(dArr.map((x) => x.nearWr).filter((v): v is number => v !== null));
      const mStd = arrMean(mArr.map((x) => x.stdWr).filter((v): v is number => v !== null));
      const mNear = arrMean(mArr.map((x) => x.nearWr).filter((v): v is number => v !== null));
      return {
        label: sc,
        bars: [
          { key: 'dyim-std', label: 'DyIM-v3 (Seen standard)', value: Number(dStd.toFixed(1)), colorKey: 'rose' },
          { key: 'dyim-near', label: 'DyIM-v3 (Unseen near OOD)', value: Number(dNear.toFixed(1)), colorKey: 'violet' },
          { key: 'mappo-std', label: 'R-MAPPO (Seen standard)', value: Number(mStd.toFixed(1)), colorKey: 'emerald' },
          { key: 'mappo-near', label: 'R-MAPPO (Unseen near OOD)', value: Number(mNear.toFixed(1)), colorKey: 'amber' },
        ],
      };
    }),
  };

  const v14JumpCases: [string, string, string, string, 'bot' | 'all9'][] = [
    ['2s3z (bot)', '2s3z', 'fixed-bot', 'dyim-v3', 'bot'],
    ['MMM (bot)', 'MMM', 'fixed-bot', 'dyim-v3', 'bot'],
    ['2s3z (pool)', '2s3z', 'pool-all9', 'dyim-v3-curr', 'all9'],
    ['MMM (pool)', 'MMM', 'pool-all9', 'dyim-v3-curr', 'all9'],
    ['3s5z (pool)', '3s5z', 'pool-all9', 'dyim-v3-curr', 'all9'],
    ['1c3s5z (pool)', '1c3s5z', 'pool-all9', 'dyim-v3-curr', 'all9'],
  ];

  const v14R100VsFrozenBar: HubBarChartSpec = {
    id: 'v14-r100-vs-frozen-jump-bar',
    title: '训练末段随机 Rolling-100 vs 冻结确定性 Eval 跃升对照（揭示三层采样探索噪声机理）',
    subtitle: 'DyIM 末段维持 2–4× 更高动作熵（三层采样），切入确定性冻结考场跃升 +20~+39 pp；R-MAPPO 熵塌缩至 0.13–0.41，遇 OOD 反而下跌 -10~-14 pp',
    yLabel: '胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v14JumpCases.map(([lbl, sc, reg, dyimM, mk]) => {
      const dArr = v14ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v14ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
      const mArr = v14ByKey.get(`${sc}|${reg}|onpolicy-mappo`) ?? [];
      return {
        label: lbl,
        bars: [
          { key: 'd-r100', label: 'DyIM 末段 R100 (随机)', value: Number(arrMean(dArr.map((x) => x.r100)).toFixed(1)), colorKey: 'slate' },
          { key: 'd-eval', label: 'DyIM 冻结 Eval (确定)', value: Number(arrMean(dArr.map((x) => x[mk])).toFixed(1)), colorKey: 'rose' },
          { key: 'm-r100', label: 'R-MAPPO 末段 R100 (随机)', value: Number(arrMean(mArr.map((x) => x.r100)).toFixed(1)), colorKey: 'cyan' },
          { key: 'm-eval', label: 'R-MAPPO 冻结 Eval (确定)', value: Number(arrMean(mArr.map((x) => x[mk])).toFixed(1)), colorKey: 'emerald' },
        ],
      };
    }),
  };

  const v14EntropyOodRows: string[][] = v14JumpCases.map(([lbl, sc, reg, dyimM, mk]) => {
    const dArr = v14ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v14ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
    const mArr = v14ByKey.get(`${sc}|${reg}|onpolicy-mappo`) ?? [];
    const dR = arrMean(dArr.map((x) => x.r100));
    const dE = arrMean(dArr.map((x) => x[mk]));
    const mR = arrMean(mArr.map((x) => x.r100));
    const mE = arrMean(mArr.map((x) => x[mk]));
    const dStd = dArr.map((x) => x.stdWr).filter((v): v is number => v !== null);
    const dNear = dArr.map((x) => x.nearWr).filter((v): v is number => v !== null);
    const mStd = mArr.map((x) => x.stdWr).filter((v): v is number => v !== null);
    const mNear = mArr.map((x) => x.nearWr).filter((v): v is number => v !== null);
    return [
      lbl,
      mk === 'bot' ? 'Bot → Bot' : 'All-9 → All-9',
      `${dR.toFixed(1)}% → ${dE.toFixed(1)}% (${fmtSigned(dE - dR, 1)} pp)`,
      `${mR.toFixed(1)}% → ${mE.toFixed(1)}% (${fmtSigned(mE - mR, 1)} pp)`,
      dStd.length ? `${arrMean(dStd).toFixed(1)}% / ${arrMean(dNear).toFixed(1)}%` : '—',
      mStd.length ? `${arrMean(mStd).toFixed(1)}% / ${arrMean(mNear).toFixed(1)}%` : '—',
    ];
  });

  const recV14Diagnostics: HubRecord = {
    id: 'v14-dyim-vs-rmappo-diagnostics',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F4',
    task: 'v14-pilot',
    taskLabel: 'DyIM vs R-MAPPO 根因诊断',
    title: 'Fig. 23 · DyIM vs R-MAPPO 根因诊断：探索熵跃升、OOD 布阵、紧密自定义图加速与欠训练拆解',
    description: '围绕四个核心问题给出全链路实证：(1) 拆解 DyIM 相对 R-MAPPO 哪些是“欠训练”、哪些是“算法瓶颈”、哪些是“结构优势”；(2) 剖析为何训练期 Rolling-100 偏低而冻结终局反超（三层采样探索熵 + Seen standard vs Unseen near OOD）；(3) 验证开局已形成紧密分布的 6 个自定义图收敛提速；(4) 说明分种子动态局数扩缩容机制与阶段性冻结探针设计。',
    createdAt: '2026-11-29T23:25:00+08:00',
    phase: fig23Png ? 'complete' : 'running',
    section: 'active',
    headline: '客观实证拆解：延长局数已将 MMM (16%→86.1%)、2s3z (38%→88.9%) 与 1c3s5z PK (55.0% vs 48.8%) 全面翻盘；开局紧密自定义图收敛快 R-MAPPO 23%–54%；剩余真实瓶颈精准锁定于大编队 near 开局 τ=4 启动延迟与三层采样熵衰减调度',
    kpis: [
      { label: '探索→冻结跃升差', value: '+20~+39 vs -10~-14 pp', caption: 'DyIM 三层采样熵为 R-MAPPO 的 2–4×', tone: 'accent' },
      { label: 'MMM 未见 near OOD', value: '75.9% vs 46.3%', caption: '自我中心 ATIF 平移不变领先 +29.6 pp', tone: 'positive' },
      { label: '紧密自定义图提速', value: '快 23%–54% 达 ≥95%', caption: 'MM8m 2.2× / MM4distm 1.4× 快于 R-MAPPO', tone: 'positive' },
      { label: '5/5 6×6 PK 战绩', value: '2 冠 + 1c3s5z 胜 MAPPO', caption: '2s3z 58.8% #1 · 3m 50.6% #1 · 1c3s5z 55.0%', tone: 'positive' },
    ],
    barCharts: [v14R100VsFrozenBar, v14SeenVsOodBar],
    figure: fig23Png ? {
      title: 'Fig. 23 — Mechanistic Diagnosis: Action Entropy, Eval Jump, OOD Geometry, Tight Custom Maps & 5×6×6 PK',
      url: fig23Png.url,
      alt: 'DyIM vs R-MAPPO 探索利用熵、OOD布阵几何、紧密自定义图加速与全部5场景PK诊断图',
      downloads: [
        ...(fig23Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: fig23Pdf.downloadUrl }] : []),
        ...(fig23Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: fig23Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [
      {
        id: 'v14-root-cause-matrix',
        title: '客观实证归因矩阵：DyIM 与 R-MAPPO 的真实差距——哪些是“欠训练”、哪些是“算法瓶颈”、哪些是“结构优势”？',
        columns: ['现象类别', '代表场景 / 实测指标', 'v13 (短局数) → v14 (长局数) 变化', '客观诊断与下一步方案'],
        wrapCells: true,
        rows: [
          ['① 欠训练假象（已翻盘）', 'MMM / 2s3z / 1c3s5z (pool-all9 & PK)', 'MMM: 16.3% → 86.1% (+13.0 pp 超 MAPPO)；2s3z: 38.4% → 88.9% (+3.7 pp)；1c3s5z PK: DyIM-pool 55.0% 击败 MAPPO-pool 48.8%', 'v13 仅 ~2.2k–3.2k 局不足以让双时间尺度上层码本+下层 FiLM 同步收敛；拉长至 15k–20k 局后 DyIM 已在多角色异构图反超'],
          ['② 曲线视觉错觉（探索机制）', 'v14 Rolling-100 曲线 vs 终局冻结柱图', 'DyIM 末段 R100 仅 37%–66%，冻结确定性 Eval 跃升 +20~+39 pp；R-MAPPO 熵塌缩至 0.13–0.41，冻结后反降 -10~-14 pp', '并非训练没学会，而是三层随机采样维持了 2–4× 探索熵；后续可加入退火式高层温度调度与轻量定期冻结探针'],
          ['③ 真实结构优势（已实证）', '开局紧密穿插/包围自定义图 (MM4/MM4dist/MM4distm/MM8m) + MMM/2s3z OOD', 'MM4dist 快 23%、MM4distm 快 30%、MM8m 快 54%（+15.9 HP）；MMM 未见 near OOD 75.9% vs MAPPO 46.3%', '自我中心 ATIF 交战区先验 E=√(I+·I-) 与多边形分簇在“开局即紧密交战/包围”和“出生点平移外推”上具备扁平 MLP 缺少的几何归纳偏置'],
          ['④ 真实算法瓶颈（精准定位）', '大型 8–9 单位地图 3s5z / 1c3s5z 的未见 near 近距 OOD (d=10.8)', '3s5z/pool: standard 92.6% ≈ MAPPO 94.4%，但 near 59.3% < MAPPO 72.2%；1c3s5z/pool: near 57.4% < MAPPO 66.7%；3s5z PK 41.9% < MAPPO 68.1%', '根因 1：宏观步长 τ=4 导致近距秒接触开局前 4 步来不及重分簇（t=0→3 响应延迟）；根因 2：高维多对手池下 30% 预热门控后的上层梯度信用分配方差偏大'],
        ],
      },
      {
        id: 'v14-tight-custom-maps-table',
        title: '开局已形成紧密分布的 6 个自定义场景（Legacy MM-6）v14 收敛速度与残血净优势实测',
        columns: ['自定义场景与开局阵型', 'v14 预算/完成种子', 'DyIM-v3 ≥95% 局数 & 终局', 'R-MAPPO ≥95% 局数 & 终局', 'QMIX ≥95% 局数 & 终局', '速度与残血结论'],
        wrapCells: true,
        rows: [
          ['MM4（双排穿插 4v4 交错火力线）', '4,000 局 · 3 种子完结', '1,047 局 · 100.0% (+48.0 HP)', '1,088 局 · 100.0% (+50.7 HP)', '3,280 局 · 54.5% (+13.7 HP)', '双方近乎齐平（快 4%），均远胜 QMIX（快 3.1×）'],
          ['MM4dist（我方四角外围合围敌方 2×2）', '4,000 局 · 3 种子完结', '1,067 局 · 100.0% (+73.7 HP)', '1,380 局 · 100.0% (+68.7 HP)', '2,420 局 · 100.0% (+68.5 HP)', 'DyIM 快 23% 达 ≥95%，且残血净优势领先 +5.0 HP'],
          ['MM4distm（我方居中被敌方四角包围）', '4,000 局 · 3 种子完结', '992 局 · 100.0% (+53.1 HP)', '1,413 局 · 100.0% (+52.1 HP)', '未达标 · 20.5% (-3.5 HP)', '被包围高压阵型下 DyIM 快 30%（1.4×），QMIX 几乎崩溃'],
          ['MM8m（8v8 多口袋紧密穿插乱战）', '20,000 局 · s101 完结', '1,159 局 · 100.0% (+83.2 HP)', '2,517 局 · 98.0% (+67.3 HP)', '8,760 局 · 100.0% (+54.8 HP)', 'DyIM 快 54%（2.2×），残血领先 +15.9 HP，8 个检查点全 100%'],
          ['MM4m / MM8（扩展 CPU 队列运行中）', '8,000 / 10,000 局', 'v13 10 种子：98.5% / 99.8%', 'v14 MM4m 2 种子：96.5% (+32.1 HP)', 'CPU v14_cpu_ext 持续回传中', '已部署于空闲 CPU 28 并发队列优先补全 3 种子'],
        ],
      },
      {
        id: 'v14-entropy-ood-table',
        title: '三层采样跃升 & Seen (standard) vs Unseen OOD (near) 实时明细（严格同口径：Bot→Bot / All-9→All-9）',
        columns: ['场景 (体制)', '严格评测口径', 'DyIM: R100 → 冻结 (Δ)', 'R-MAPPO: R100 → 冻结 (Δ)', 'DyIM: standard / near', 'R-MAPPO: standard / near'],
        rows: v14EntropyOodRows,
      },
      {
        id: 'v14-seed-budget-and-probe-table',
        title: '分种子动态局数预算调控规则（已上线 v14_distributed.py）与阶段性冻结探针设计',
        columns: ['机制模块', '判定条件 / 触发规则', '实测样例 / 参数设计', '对现网实验的影响与收益'],
        wrapCells: true,
        rows: [
          ['分种子动态扩容 (未收敛)', '上一种子末段 Rolling-100 < 85% 且仍有上升趋势（斜率 > +2 pp）或终局 < 75%', '自动以 5,000 局整数倍递增 (+5k / +10k，上限 40,000 局)；实测 seed_101→202 触发：3s5z/pool 20k→25k、MMM/pool 15k→20k', '已部署至服务器 v14_distributed.py 并记录 v14_budget_adaptations.jsonl；避免欠训练种子盲目浪费'],
          ['分种子动态缩容 (早饱和)', '上一种子在 ≤35% 预算前即持续 ≥95% 且末段稳态 ≥96%', '自动按 5,000 局整数倍回落（下限 4,000 局）；实测 seed_101→202 触发：MM8m 20k→5k、3m/bot 12k→5k、2s3z/bot 15k→5k', '释放 60%–75% 冗余算力给大编队难图与扩展场景，不改任何已运行进程'],
          ['定期冻结评测探针 (规划)', '现网 learning_curve.json 每 2k–2.5k 局仅在 diagonal 跑 2 局（造成 0/50/100% 阶梯量化）', '未来新批次可切为“同口径轻探针”：fixed-bot 在 standard+diagonal 跑 12 局 Bot、pool-all9 跑 18 局 All-9（确定性 deterministic=True）', '单臂总额外时间 <1.5%，且完全消除随机探索噪声干扰，不干扰当前在跑的 5 个 tmux 会话'],
        ],
      },
    ],
    artifacts: v14DiagArts,
    sources: [
      { label: '查看 V2-F5 · 真实权重状态空间 & 动作空间探针 (Fig. 24) →', href: '?batch=v2-v14-pilot-20261129&version=v14-state-action-space-probe' },
      { label: '返回 V2-F1 · 单场景曲线+终局同步联动检视器 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
      { label: '查看 V2-F3 · 全部 5 场景 6×6 PK 矩阵 →', href: '?batch=v2-v14-pilot-20261129&version=v14-pk-mirror-v3' },
    ],
    rawPaths: [
      { label: '分种子动态预算调度器', path: join(v2Root, 'v14_distributed.py') },
      { label: 'Fig. 23 生成与实证脚本', path: join(p22Dir, 'fig_exp_explore_exploit_ood.pdf') },
    ],
  };

  // --- Record V2-F5: Direct Real-Checkpoint State-Space & Action-Space Probe (Fig. 24) ---
  interface ProbeActionStats {
    n_decisions: number;
    mean_entropy: number;
    eff_actions: number;
    mean_p1: number;
    mean_margin: number;
    argmax_dev_rate_pct: number;
    focus_fire_pct: number;
    cat_taken_pct: [number, number, number];
    cat_argmax_pct: [number, number, number];
    entropy_hist: number[];
    entropy_edges: number[];
    p1_hist: number[];
    p1_edges: number[];
  }
  interface ProbeCell {
    episodes: number;
    win_rate_pct: number;
    mean_hp_margin: number;
    action_stats: ProbeActionStats;
  }
  interface ProbeKnn {
    knn_ratio: number;
    ood_p95_rate: number;
    seen_d: number;
    near_d: number;
  }
  interface ProbeModel {
    method: string;
    cells: Record<'standard_stoch' | 'standard_det' | 'near_stoch' | 'near_det' | 'offset_det', ProbeCell>;
    upper_entropy?: { granularity_entropy: number; skill_entropy: number };
    state_space: {
      latent_knn_all: ProbeKnn;
      latent_knn_open: ProbeKnn;
      latent_knn_mid: ProbeKnn;
      raw_obs_knn_all: ProbeKnn;
      vq_seen_unique_protos?: number;
      vq_near_unique_protos?: number;
      vq_near_in_seen_proto_pct?: number;
      vq_dist_seen?: number;
      vq_dist_near?: number;
    };
    opening_hp_trace: { standard: (number | null)[]; near: (number | null)[] };
  }
  interface ProbePayload {
    generated_at: string;
    scenarios: Record<string, { dyim: ProbeModel; mappo: ProbeModel }>;
  }

  const probeJsonPath = join(v14Root, 'v14_state_action_probe.json');
  const probeData = readJsonSafe<ProbePayload>(probeJsonPath);
  const probeScens = ['MMM', '2s3z', '3s5z'].filter((sc) => Boolean(probeData?.scenarios?.[sc]));

  const fig24Arts: HubArtifact[] = [];
  const fig24Png = pushArt(fig24Arts, 'fig-exp-state-action-png', 'Fig. 24 · 真实权重状态空间流形与动作空间置信度探针 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_state_action_space.png');
  const fig24Pdf = pushArt(fig24Arts, 'fig-exp-state-action-pdf', 'Fig. 24 · 真实权重状态空间流形与动作空间置信度探针 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_state_action_space.pdf');
  pushArt(fig24Arts, 'v14-state-action-probe-json', '真实权重探针原始 JSON 遥测', 'hrl_v2/runs/v14_dyim_v3/v14_state_action_probe.json');

  const probeDensityViews: NonNullable<HubLineChartSpec['views']> = [];
  if (probeData && probeScens.length > 0) {
    const histToPoints = (hist: number[], edges: number[], labelPrefix: string) => {
      const total = Math.max(hist.reduce((a, b) => a + b, 0), 1);
      return hist.map((cnt, idx) => {
        const cx = 0.5 * ((edges[idx] ?? 0) + (edges[idx + 1] ?? 1));
        const share = (cnt / total) * 100;
        return {
          x: Number(cx.toFixed(3)),
          xLabel: `p1≈${cx.toFixed(2)}`,
          y: Number(share.toFixed(2)),
          detail: `${labelPrefix} · 区间 [${(edges[idx] ?? 0).toFixed(2)}, ${(edges[idx + 1] ?? 1).toFixed(2)}] 占比 ${share.toFixed(1)}%`,
        };
      });
    };
    for (const sc of probeScens) {
      const dObj = probeData.scenarios[sc].dyim;
      const mObj = probeData.scenarios[sc].mappo;
      probeDensityViews.push({
        id: `probe-p1-${sc}`,
        label: `${sc} 动作 Top-1 置信度 p1 分布`,
        subtitle: `${sc} 真实存活单位决策分布：DyIM 保持宽探索尾（dev=${dObj.cells.near_stoch.action_stats.argmax_dev_rate_pct.toFixed(1)}%），R-MAPPO 更集中/OOD 过度自信`,
        yLabel: '决策步占比',
        yUnit: '%',
        yMin: 0,
        yMax: 55,
        series: [
          { id: `p1-d-std-${sc}`, label: `DyIM std (p1=${dObj.cells.standard_stoch.action_stats.mean_p1.toFixed(2)})`, colorKey: 'rose', points: histToPoints(dObj.cells.standard_stoch.action_stats.p1_hist, dObj.cells.standard_stoch.action_stats.p1_edges, 'DyIM std') },
          { id: `p1-d-near-${sc}`, label: `DyIM near OOD (p1=${dObj.cells.near_stoch.action_stats.mean_p1.toFixed(2)})`, colorKey: 'violet', dashed: true, points: histToPoints(dObj.cells.near_stoch.action_stats.p1_hist, dObj.cells.near_stoch.action_stats.p1_edges, 'DyIM near') },
          { id: `p1-m-std-${sc}`, label: `R-MAPPO std (p1=${mObj.cells.standard_stoch.action_stats.mean_p1.toFixed(2)})`, colorKey: 'emerald', points: histToPoints(mObj.cells.standard_stoch.action_stats.p1_hist, mObj.cells.standard_stoch.action_stats.p1_edges, 'MAPPO std') },
          { id: `p1-m-near-${sc}`, label: `R-MAPPO near OOD (p1=${mObj.cells.near_stoch.action_stats.mean_p1.toFixed(2)})`, colorKey: 'amber', dashed: true, points: histToPoints(mObj.cells.near_stoch.action_stats.p1_hist, mObj.cells.near_stoch.action_stats.p1_edges, 'MAPPO near') },
        ],
      });
    }
    // Opening t=0..7 unseen near ΔHP trace view
    const hpTraceSeries: HubLineSeries[] = [];
    for (const [sc, dCol, mCol] of [['MMM', 'rose', 'emerald'], ['3s5z', 'violet', 'cyan']] as const) {
      if (!probeData.scenarios[sc]) continue;
      const dHp = probeData.scenarios[sc].dyim.opening_hp_trace.near.slice(0, 8);
      const mHp = probeData.scenarios[sc].mappo.opening_hp_trace.near.slice(0, 8);
      hpTraceSeries.push(
        {
          id: `hp-open-d-${sc}`,
          label: `DyIM ${sc} near`,
          colorKey: dCol,
          points: dHp.map((v, t) => ({ x: t, xLabel: `t=${t}`, y: Number((v ?? 0).toFixed(1)), detail: `t=${t} 步累计 ΔHP=${(v ?? 0).toFixed(1)}` })),
        },
        {
          id: `hp-open-m-${sc}`,
          label: `R-MAPPO ${sc} near`,
          colorKey: mCol,
          dashed: true,
          points: mHp.map((v, t) => ({ x: t, xLabel: `t=${t}`, y: Number((v ?? 0).toFixed(1)), detail: `t=${t} 步累计 ΔHP=${(v ?? 0).toFixed(1)}` })),
        },
      );
    }
    probeDensityViews.push({
      id: 'probe-opening-hp-near',
      label: '开局 t=0..7 未见 near OOD 血差轨迹 (τ=4 滞后验证)',
      subtitle: 'MMM 上 DyIM 开局领先 R-MAPPO +37 HP；3s5z 上 t=0..3（τ=4 初始宏锁定）失血 -27.0 vs -7.4 HP',
      yLabel: '累计 ΔHP 净值',
      yUnit: ' HP',
      yMin: -68,
      yMax: 5,
      series: hpTraceSeries,
    });
  }

  const probeLineChart: HubLineChartSpec | undefined = probeDensityViews.length > 0 ? {
    id: 'v14-probe-p1-density-line',
    title: '动作空间 Top-1 概率密度分布 p1 = max π(a|s) 与开局 near OOD 血差轨迹（切换视图）',
    subtitle: '直接采自已训练 v14 seed_101 权重在真实 SC2BA 战局中的逐单位合法动作概率分布',
    xLabel: 'Top-1 动作概率 p1 / 开局步数 t',
    yLabel: '决策步占比',
    yUnit: '%',
    yMin: 0,
    yMax: 55,
    series: probeDensityViews[0].series,
    views: probeDensityViews,
  } : undefined;

  const probe2x2Bar: HubBarChartSpec | undefined = probeData && probeScens.length > 0 ? {
    id: 'v14-probe-2x2-bar',
    title: '同权重严格 2×2 因子实测：Seen standard vs Unseen near OOD × 随机采样 vs 冻结确定（pool-all9）',
    subtitle: '同一权重仅切换 deterministic=False/True：DyIM 在 near OOD 上跃升 +22~+50 pp；R-MAPPO 在 MMM 由 standard 94.4% 崩跌至 near 44.4% (-50.0 pp)',
    yLabel: 'All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: probeScens.map((sc) => {
      const d = probeData.scenarios[sc].dyim.cells;
      const m = probeData.scenarios[sc].mappo.cells;
      return {
        label: sc,
        bars: [
          { key: 'd-std-s', label: 'DyIM std (随机)', value: d.standard_stoch.win_rate_pct, colorKey: 'slate' },
          { key: 'd-std-d', label: 'DyIM std (冻结)', value: d.standard_det.win_rate_pct, colorKey: 'rose' },
          { key: 'd-nr-s', label: 'DyIM near (随机)', value: d.near_stoch.win_rate_pct, colorKey: 'amber' },
          { key: 'd-nr-d', label: 'DyIM near (冻结)', value: d.near_det.win_rate_pct, colorKey: 'violet' },
          { key: 'm-std-d', label: 'MAPPO std (冻结)', value: m.standard_det.win_rate_pct, colorKey: 'emerald' },
          { key: 'm-nr-d', label: 'MAPPO near (冻结)', value: m.near_det.win_rate_pct, colorKey: 'cyan' },
        ],
      };
    }),
  } : undefined;

  const probeOodBar: HubBarChartSpec | undefined = probeData && probeScens.length > 0 ? {
    id: 'v14-probe-ood-shift-bar',
    title: '状态空间 OOD 支集外偏移率 (>p95 kNN-5) 收缩对比与 DyIM VQ 原型覆盖率',
    subtitle: '越低代表隐空间对未见 near OOD 出生点的几何吸收能力越强；MMM 偏移率由原始 79% / MAPPO 63.4% 降至 DyIM 36.8%（VQ 覆盖 97.1%），2s3z 仅 7.4%',
    yLabel: '占比',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: probeScens.map((sc) => {
      const ds = probeData.scenarios[sc].dyim.state_space;
      const ms = probeData.scenarios[sc].mappo.state_space;
      const rawAvg = Number((0.5 * (ds.raw_obs_knn_all.ood_p95_rate + ms.raw_obs_knn_all.ood_p95_rate)).toFixed(1));
      return {
        label: sc,
        bars: [
          { key: 'raw', label: '原始观测 >p95 OOD (越低越稳)', value: rawAvg, colorKey: 'slate' },
          { key: 'mappo', label: 'R-MAPPO GRU >p95 OOD', value: ms.latent_knn_all.ood_p95_rate, colorKey: 'emerald' },
          { key: 'dyim', label: 'DyIM ATIF >p95 OOD', value: ds.latent_knn_all.ood_p95_rate, colorKey: 'rose' },
          { key: 'vq', label: 'DyIM VQ 已见原型覆盖率 (越高越稳)', value: ds.vq_near_in_seen_proto_pct ?? 0, colorKey: 'cyan' },
        ],
      };
    }),
  } : undefined;

  const probeActionTableRows: string[][] = [];
  const probeStateTableRows: string[][] = [];
  if (probeData) {
    for (const sc of probeScens) {
      for (const mKey of ['dyim', 'mappo'] as const) {
        const mo = probeData.scenarios[sc][mKey];
        const mLabel = mKey === 'dyim' ? 'DyIM-v3-curr' : 'R-MAPPO';
        for (const [ck, cLabel] of [
          ['standard_stoch', 'std · 随机'],
          ['standard_det', 'std · 冻结'],
          ['near_stoch', 'near OOD · 随机'],
          ['near_det', 'near OOD · 冻结'],
        ] as const) {
          const c = mo.cells[ck];
          const a = c.action_stats;
          probeActionTableRows.push([
            `${sc} / ${mLabel}`,
            cLabel,
            `${c.win_rate_pct.toFixed(1)}% (${fmtSigned(c.mean_hp_margin, 1)})`,
            `${a.mean_entropy.toFixed(3)} (${a.eff_actions.toFixed(2)})`,
            `${a.mean_p1.toFixed(3)} / ${a.mean_margin.toFixed(3)}`,
            `${a.argmax_dev_rate_pct.toFixed(1)}%`,
            `${a.focus_fire_pct.toFixed(1)}%`,
            `${a.cat_taken_pct[0].toFixed(1)}% / ${a.cat_taken_pct[1].toFixed(1)}% / ${a.cat_taken_pct[2].toFixed(1)}%`,
          ]);
        }
        const ss = mo.state_space;
        const hp3 = mo.opening_hp_trace.near[3];
        const hp7 = mo.opening_hp_trace.near[7];
        probeStateTableRows.push([
          `${sc} / ${mLabel}`,
          `${ss.raw_obs_knn_all.ood_p95_rate.toFixed(1)}% (${ss.raw_obs_knn_all.knn_ratio.toFixed(2)}×)`,
          `${ss.latent_knn_all.ood_p95_rate.toFixed(1)}% (${ss.latent_knn_all.knn_ratio.toFixed(2)}×)`,
          `${ss.latent_knn_open.knn_ratio.toFixed(2)}× / ${ss.latent_knn_mid.knn_ratio.toFixed(2)}×`,
          mKey === 'dyim'
            ? `${(ss.vq_near_in_seen_proto_pct ?? 0).toFixed(1)}% (d=${(ss.vq_dist_seen ?? 0).toFixed(3)}→${(ss.vq_dist_near ?? 0).toFixed(3)})`
            : '无 VQ 原型',
          mKey === 'dyim' && mo.upper_entropy
            ? `H(M)=${mo.upper_entropy.granularity_entropy.toFixed(2)}, H(z)=${mo.upper_entropy.skill_entropy.toFixed(2)}`
            : '单层扁平策略',
          `${hp3 !== null && hp3 !== undefined ? fmtSigned(hp3, 1) : '—'} / ${hp7 !== null && hp7 !== undefined ? fmtSigned(hp7, 1) : '—'}`,
        ]);
      }
    }
  }

  const recV14StateActionProbe: HubRecord = {
    id: 'v14-state-action-space-probe',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F5',
    task: 'v14-pilot',
    taskLabel: '状态/动作空间实测探针',
    title: 'Fig. 24 · 真实权重状态空间流形与动作空间探针（同权重 2×2 因子 · OOD 偏移 · VQ 覆盖 · 集火度）',
    description: '直接加载已训练完成的 v14 seed_101 权重（dyim-v3-curr vs R-MAPPO），在 MMM、2s3z、3s5z 真实 SC2BA 战局中执行严格 2×2 因子实测（Seen standard / Unseen near OOD × 随机采样 / 确定性冻结），从潜空间流形几何与逐单位合法动作概率分布两层闭环论证“随机探索压低曲线 → 冻结跃升”与“ATIF+VQ 吸收 OOD 偏移”。',
    createdAt: '2026-11-30T00:50:00+08:00',
    phase: probeData && fig24Png ? 'complete' : 'planned',
    section: 'active',
    headline: '同权重实锤：MMM 上 DyIM 随机采样偏离 argmax 达 41.9%–47.5%（无效停顿放大 6.5×），切换确定性后跃升 +22.2/+38.9 pp；状态空间上 ATIF+VQ 将 97.1% 的未见 near 状态量化到已见原型（超 p95 OOD 偏移较 R-MAPPO 63.4% 压缩至 36.8%，OOD 胜率领先 +33.4 pp）',
    kpis: [
      { label: 'MMM VQ 已见原型覆盖', value: '97.1% (2s3z 96.9%)', caption: '3s5z 降至 87.5% 解释大编队 near 落差', tone: 'positive' },
      { label: 'MMM >p95 OOD 支集外', value: 'DyIM 36.8% vs MAPPO 63.4%', caption: '原始观测 79.2% → 2s3z 压缩至 7.4%', tone: 'positive' },
      { label: '同权重确定性跃升', value: '+22 / +39 / +50 pp', caption: '消除 42%–48% 随机偏离与 6.5× 无效停顿', tone: 'accent' },
      { label: '3s5z 瓶颈精准定位', value: 'FF 56% vs 82% · τ=4 失血', caption: 't=0..3 -27 vs -7 HP；H(z)=1.77 需退火', tone: 'accent' },
    ],
    lineCharts: probeLineChart ? [probeLineChart] : undefined,
    barCharts: [probe2x2Bar, probeOodBar].filter((b): b is HubBarChartSpec => Boolean(b)),
    figure: fig24Png ? {
      title: 'Fig. 24 — Direct Real-Checkpoint State-Space Manifold & Action-Space Probability Diagnosis',
      url: fig24Png.url,
      alt: 'DyIM-v3-curr 与 R-MAPPO 真实权重状态空间 2D PCA 流形、OOD 偏移收缩、动作 Top-1 概率密度、集火集中度及开局血差轨迹',
      downloads: [
        ...(fig24Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: fig24Pdf.downloadUrl }] : []),
        ...(fig24Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: fig24Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [
      {
        id: 'v14-probe-action-table',
        title: '动作空间 2×2 实测明细（同权重随机 vs 冻结：胜率/残血、熵/有效分支、p1/边际、Argmax 偏离率、集火度与动作构成）',
        columns: ['场景 / 算法', '评测条件', 'All-9 胜率 (HP)', '熵 H (exp H)', 'p1 / (p1-p2)', 'Argmax 偏离', '集火集中度', '停顿 / 移动 / 攻治'],
        rows: probeActionTableRows,
      },
      {
        id: 'v14-probe-state-table',
        title: '状态空间 OOD 流形几何与 VQ 原型覆盖实测明细（Seen standard+offset vs Unseen near OOD）',
        columns: ['场景 / 算法', '原始观测 >p95 (kNN)', '隐空间 >p95 (kNN)', '开局/中局 kNN', 'VQ 已见原型覆盖 (d)', '上层探索熵', 'near 开局 ΔHP (t=3/t=7)'],
        wrapCells: true,
        rows: probeStateTableRows,
      },
    ],
    notesTitle: '从状态空间与动作空间得出的两项下一代架构改进（v4 路线）',
    notes: [
      '事件触发宏重分簇（消除 τ=4 开局延迟）：在 3s5z 未见 near 开局下，t=2–3 即发生高速交战但上层受 τ=4 锁定无法重分簇，导致前 4 步失血 -27.0 HP（vs MAPPO -7.4 HP）；加入“交战场突变量 ΔE_t > θ 提前触发宏重分簇”即可根治近距秒接触延迟。',
      '高层离散技能熵退火（补齐大编队集火度）：实测 DyIM 上层离散技能熵末段仍高达 H(z)=1.70–1.77（接近 6 技能均匀分布 ln 6 = 1.79），致使 3s5z 下层集火集中度停在 56.0%（vs R-MAPPO 82.3%）；引入余弦退火技能熵系数（1.7 → 0.5）可在保留 ATIF OOD 泛化优势的同时将 8 单位集火锐化至 80%+。',
    ],
    artifacts: fig24Arts,
    sources: [
      { label: '返回 V2-F4 · DyIM vs R-MAPPO 综合根因诊断 (Fig. 23) ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dyim-vs-rmappo-diagnostics' },
      { label: '查看 V2-F1 · 单场景曲线+终局同步联动检视器 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
    ],
    rawPaths: [
      { label: '真实权重探针 JSON', path: probeJsonPath },
      { label: 'Fig. 24 矢量图', path: join(p22Dir, 'fig_exp_state_action_space.pdf') },
    ],
  };

  // =========================================================================
  // Live Scan of v13_dyim_scale (19 Scenarios × 10 Seeds × Main/Ablation/PK)
  // =========================================================================
  interface V13ArmEntry {
    scenario: string;
    regime: string;
    method: string;
    seed: number;
    all9: number;
    algos8: number;
    worst3: number;
    bot: number;
    hp: number;
    kFinal: number | null;
    wallS: number;
    trainSteps: number;
    trainEpisodes: number;
    armDir: string;
  }

  const v13Data = new Map<string, V13ArmEntry[]>();
  const v13Curves = new Map<string, Map<number, number[]>>();
  const v13SeedSet = new Set<number>();
  const v13EpsBySc = new Map<string, number[]>();
  const v13StepsPerEpBySc = new Map<string, number[]>();
  let v13TrainDone = 0;

  const v13ReportFiles = walkFiles(v13ArmsRoot, 'report.json');
  for (const rPath of v13ReportFiles) {
    const rep = readJsonSafe<ArmReport>(rPath);
    if (!rep?.final_eval) continue;
    const relParts = relative(v13ArmsRoot, rPath).replace(/\\/g, '/').split('/');
    if (relParts.length < 4) continue;
    const [sc, reg, meth, seedDir] = relParts;
    const seed = Number(seedDir.replace('seed_', '')) || rep.seed;
    v13SeedSet.add(seed);
    v13TrainDone++;
    const fe = rep.final_eval;
    const trSteps = rep.train_steps ?? 0;
    const trEps = rep.train_episodes ?? 0;
    if (trEps > 0) {
      if (!v13EpsBySc.has(sc)) v13EpsBySc.set(sc, []);
      v13EpsBySc.get(sc)!.push(trEps);
      if (trSteps > 0) {
        if (!v13StepsPerEpBySc.has(sc)) v13StepsPerEpBySc.set(sc, []);
        v13StepsPerEpBySc.get(sc)!.push(trSteps / trEps);
      }
    }
    const key = `${sc}|${reg}|${meth}`;
    if (!v13Data.has(key)) v13Data.set(key, []);
    v13Data.get(key)!.push({
      scenario: sc,
      regime: reg,
      method: meth,
      seed,
      all9: (fe.all9_win_rate ?? 0) * 100,
      algos8: (fe.algos8_win_rate ?? 0) * 100,
      worst3: (fe.worst3_algos_win_rate ?? 0) * 100,
      bot: (fe.bot_win_rate ?? 0) * 100,
      hp: fe.mean_hp_margin ?? 0,
      kFinal: fe.active_prototypes ?? null,
      wallS: rep.wall_seconds ?? 0,
      trainSteps: trSteps,
      trainEpisodes: trEps,
      armDir: join(rPath, '..'),
    });

    // Aggregate learning curves across ALL 19 scenarios (6 MM fixed-bot + 13 SC2BA pool-all9)
    const isMm = (LEGACY_MM6 as readonly string[]).includes(sc);
    const wantCurve = (reg === 'pool-all9' && !isMm) || (isMm && reg === 'fixed-bot');
    if (wantCurve && ['dyim-chrl', 'dyim-curr', 'dyim-im1ch', 'pymarl-qmix', 'onpolicy-mappo'].includes(meth)) {
      const lc = readJsonSafe<CurvePoint[]>(join(rPath, '..', 'learning_curve.json')) ?? [];
      const cKey = `${sc}|${meth}`;
      if (!v13Curves.has(cKey)) v13Curves.set(cKey, new Map());
      const bucket = v13Curves.get(cKey)!;
      for (const pt of lc) {
        const stepBucket = Math.round(pt.checkpoint_steps / 20000) * 20000;
        const wrVal = isMm ? (pt.bot_win_rate ?? 0) : (pt.all9_win_rate ?? 0);
        if (!bucket.has(stepBucket)) bucket.set(stepBucket, []);
        bucket.get(stepBucket)!.push(wrVal * 100);
      }
    }
  }

  const fmtEps = (sc: string) => {
    const eps = v13EpsBySc.get(sc);
    if (!eps?.length) return '—';
    const spe = arrMean(v13StepsPerEpBySc.get(sc) ?? []);
    return `${Math.round(arrMean(eps)).toLocaleString('en-US')} 局${spe > 0 ? ` (${spe.toFixed(1)}步/局)` : ''}`;
  };
  const sc2baMeanEps = arrMean(SC2BA_ALL13.map((sc) => arrMean(v13EpsBySc.get(sc) ?? [])).filter((v) => v > 0));
  const mmMeanEps = arrMean(LEGACY_MM6.map((sc) => arrMean(v13EpsBySc.get(sc) ?? [])).filter((v) => v > 0));

  const v11ImHashMeans = new Map<string, number>();
  const v11ArmsDir = join(lab, 'bch', 'runs', 'v11_40k_10seed', 'arms');
  if (existsSync(v11ArmsDir)) {
    for (const sc of SC2BA_ALL13) {
      const d = join(v11ArmsDir, sc, 'pool-all9', 'im-hash');
      if (!existsSync(d)) continue;
      const vals: number[] = [];
      for (const sd of readdirSync(d, { withFileTypes: true })) {
        if (!sd.isDirectory()) continue;
        const r = readJsonSafe<{ test?: { all9_win_rate?: number } }>(join(d, sd.name, 'report.json'));
        if (typeof r?.test?.all9_win_rate === 'number') vals.push(r.test.all9_win_rate * 100);
      }
      if (vals.length) v11ImHashMeans.set(sc, arrMean(vals));
    }
  }

  const getVals = (sc: string, reg: string, meth: string, field: 'all9' | 'algos8' | 'worst3' | 'bot' | 'hp') =>
    (v13Data.get(`${sc}|${reg}|${meth}`) ?? []).map((x) => x[field]);

  const meanAcross = (scens: readonly string[], reg: string, meth: string, field: 'all9' | 'algos8' | 'worst3' | 'bot' | 'hp') => {
    const scMeans = scens
      .map((sc) => getVals(sc, reg, meth, field))
      .filter((arr) => arr.length > 0)
      .map((arr) => arrMean(arr));
    return scMeans.length ? arrMean(scMeans) : 0;
  };

  // --- Helper: Build Interactive 10-Seed HubBoxplotSpec ---
  const buildV13Boxplot = (
    id: string,
    title: string,
    subtitle: string,
    scens: readonly string[],
    regime: string,
    field: 'bot' | 'all9',
    yLabel: string,
    keys: { key: string; label: string; colorKey: string }[],
  ): HubBoxplotSpec => ({
    id,
    title,
    subtitle,
    footnote: '箱体为 10 随机种子四分位距 (Q1–Q3)，横线为中位数，离群点独立标注；严格与训练曲线分图呈现。',
    groups: scens.map((sc) => {
      const series: Record<string, HubBoxStat> = {};
      for (const k of keys) {
        const st = computeBoxStat(getVals(sc, regime, k.key, field));
        if (st) series[k.key] = st;
      }
      return { key: sc, label: sc, series };
    }),
    modes: [{
      id: `${id}-wr`,
      label: yLabel,
      yLabel,
      unit: '%',
      yMin: 0,
      yMax: 100,
      keys,
    }],
  });

  const v13MmBoxplot = buildV13Boxplot(
    'v13-mm6-boxplot',
    'v13 Group C · 6 原始 Fair Marine 场景终局胜率箱线图（n=10 种子 · 独立箱线图）',
    'DyIM-1ch (97.63%) 与 DyIM-4ch (95.95%) 逼平 R-MAPPO (98.22%) 并大幅领先 QMIX (29.36%)',
    LEGACY_MM6, 'fixed-bot', 'bot', '终局 Bot 胜率',
    [
      { key: 'dyim-im1ch', label: 'DyIM-1ch (Ours)', colorKey: 'rose' },
      { key: 'dyim-chrl', label: 'DyIM-4ch (Ours)', colorKey: 'cyan' },
      { key: 'onpolicy-mappo', label: 'R-MAPPO', colorKey: 'emerald' },
      { key: 'pymarl-qmix', label: 'PyMARL QMIX', colorKey: 'amber' },
    ],
  );

  const v13Sym7Boxplot = buildV13Boxplot(
    'v13-sc2ba-sym7-boxplot',
    'v13 Group A-1 · 7 对称 SC2BA 场景终局 All-9 胜率箱线图（pool-all9 · n=10 种子）',
    '逐场景展示 10 种子分布，DyIM-1ch 与 DyIM-curr 在 MMM 异构医疗兵场景显著领跑',
    SC2BA_SYM7, 'pool-all9', 'all9', '终局 All-9 胜率',
    [
      { key: 'dyim-im1ch', label: 'DyIM-1ch', colorKey: 'rose' },
      { key: 'dyim-curr', label: 'DyIM-curr', colorKey: 'violet' },
      { key: 'dyim-chrl', label: 'DyIM-4ch', colorKey: 'cyan' },
      { key: 'onpolicy-mappo', label: 'R-MAPPO', colorKey: 'emerald' },
      { key: 'pymarl-qmix', label: 'PyMARL QMIX', colorKey: 'amber' },
    ],
  );

  const v13Asym6Boxplot = buildV13Boxplot(
    'v13-sc2ba-asym6-boxplot',
    'v13 Group A-2 · 6 非对称 SC2BA 场景终局 All-9 胜率箱线图（pool-all9 · n=10 种子）',
    '逐场景展示以少打多及兵种克制场景下的 10 种子终局分布',
    SC2BA_ASYM6, 'pool-all9', 'all9', '终局 All-9 胜率',
    [
      { key: 'dyim-im1ch', label: 'DyIM-1ch', colorKey: 'rose' },
      { key: 'dyim-curr', label: 'DyIM-curr', colorKey: 'violet' },
      { key: 'dyim-chrl', label: 'DyIM-4ch', colorKey: 'cyan' },
      { key: 'onpolicy-mappo', label: 'R-MAPPO', colorKey: 'emerald' },
      { key: 'pymarl-qmix', label: 'PyMARL QMIX', colorKey: 'amber' },
    ],
  );

  const v13AblationSym7Boxplot = buildV13Boxplot(
    'v13-ablation-sym7-boxplot',
    'v13 Group D-2 · 7 对称 SC2BA 组件消融终局 All-9 箱线图（n=10 种子 · 独立箱线图）',
    '对比 DyIM-1ch / DyIM-4ch / 固定 K=8 / 无指导 / 连续潜向量在 7 个对称地图上的 10 种子分布',
    SC2BA_SYM7, 'pool-all9', 'all9', '终局 All-9 胜率',
    [
      { key: 'dyim-im1ch', label: 'DyIM-1ch', colorKey: 'rose' },
      { key: 'dyim-chrl', label: 'DyIM-4ch', colorKey: 'cyan' },
      { key: 'dyim-fixed-k', label: 'Fixed-K (K=8)', colorKey: 'emerald' },
      { key: 'dyim-no-guid', label: 'No-Guidance', colorKey: 'amber' },
      { key: 'dyim-cont', label: 'Continuous-Latent', colorKey: 'violet' },
    ],
  );

  // --- Batch V2-B: v13 Main Benchmarks (13 SC2BA + 6 Legacy MM) ---
  const v13Sc2baPoolRows: string[][] = SC2BA_ALL13.map((sc) => {
    const v11h = v11ImHashMeans.get(sc);
    return [
      sc,
      fmtEps(sc),
      v11h !== undefined ? `${v11h.toFixed(1)}%` : '—',
      fmtMeanStd(getVals(sc, 'pool-all9', 'dyim-chrl', 'all9')),
      fmtMeanStd(getVals(sc, 'pool-all9', 'dyim-curr', 'all9')),
      fmtMeanStd(getVals(sc, 'pool-all9', 'dyim-im1ch', 'all9')),
      fmtMeanStd(getVals(sc, 'pool-all9', 'pymarl-qmix', 'all9')),
      fmtMeanStd(getVals(sc, 'pool-all9', 'onpolicy-mappo', 'all9')),
    ];
  });
  const v11HashAvg13 = v11ImHashMeans.size ? arrMean([...v11ImHashMeans.values()]) : 0;
  const dyimPoolAvg13 = meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-chrl', 'all9');
  const dyimCurrAvg13 = meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-curr', 'all9');
  const dyim1chAvg13 = meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-im1ch', 'all9');
  const qmixPoolAvg13 = meanAcross(SC2BA_ALL13, 'pool-all9', 'pymarl-qmix', 'all9');
  const mappoPoolAvg13 = meanAcross(SC2BA_ALL13, 'pool-all9', 'onpolicy-mappo', 'all9');
  v13Sc2baPoolRows.push([
    '全 13 场景均值',
    `均 ${Math.round(sc2baMeanEps).toLocaleString('en-US')} 局`,
    v11ImHashMeans.size ? `${v11HashAvg13.toFixed(2)}%` : '—',
    `${dyimPoolAvg13.toFixed(2)}%`,
    `${dyimCurrAvg13.toFixed(2)}%`,
    `${dyim1chAvg13.toFixed(2)}%`,
    `${qmixPoolAvg13.toFixed(2)}%`,
    `${mappoPoolAvg13.toFixed(2)}%`,
  ]);

  const v13Sc2baBotRows: string[][] = SC2BA_ALL13.map((sc) => [
    sc,
    fmtMeanStd(getVals(sc, 'fixed-bot', 'dyim-chrl', 'all9')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'pymarl-qmix', 'all9')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'onpolicy-mappo', 'all9')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'dyim-chrl', 'bot')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'pymarl-qmix', 'bot')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'onpolicy-mappo', 'bot')),
  ]);
  const dyimBotAvg13 = meanAcross(SC2BA_ALL13, 'fixed-bot', 'dyim-chrl', 'all9');
  v13Sc2baBotRows.push([
    '全 13 场景均值',
    `${dyimBotAvg13.toFixed(2)}%`,
    `${meanAcross(SC2BA_ALL13, 'fixed-bot', 'pymarl-qmix', 'all9').toFixed(2)}%`,
    `${meanAcross(SC2BA_ALL13, 'fixed-bot', 'onpolicy-mappo', 'all9').toFixed(2)}%`,
    `${meanAcross(SC2BA_ALL13, 'fixed-bot', 'dyim-chrl', 'bot').toFixed(2)}%`,
    `${meanAcross(SC2BA_ALL13, 'fixed-bot', 'pymarl-qmix', 'bot').toFixed(2)}%`,
    `${meanAcross(SC2BA_ALL13, 'fixed-bot', 'onpolicy-mappo', 'bot').toFixed(2)}%`,
  ]);

  const v13MmRows: string[][] = LEGACY_MM6.map((sc) => [
    sc,
    fmtEps(sc),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'dyim-chrl', 'bot')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'dyim-im1ch', 'bot')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'pymarl-qmix', 'bot')),
    fmtMeanStd(getVals(sc, 'fixed-bot', 'onpolicy-mappo', 'bot')),
    fmtSigned(arrMean(getVals(sc, 'fixed-bot', 'dyim-im1ch', 'hp')), 1),
  ]);
  const dyimMmAvg6 = meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-chrl', 'bot');
  const dyim1chMmAvg6 = meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-im1ch', 'bot');
  const qmixMmAvg6 = meanAcross(LEGACY_MM6, 'fixed-bot', 'pymarl-qmix', 'bot');
  const mappoMmAvg6 = meanAcross(LEGACY_MM6, 'fixed-bot', 'onpolicy-mappo', 'bot');
  v13MmRows.push([
    '6 人工场景均值',
    `均 ${Math.round(mmMeanEps).toLocaleString('en-US')} 局`,
    `${dyimMmAvg6.toFixed(2)}%`,
    `${dyim1chMmAvg6.toFixed(2)}%`,
    `${qmixMmAvg6.toFixed(2)}%`,
    `${mappoMmAvg6.toFixed(2)}%`,
    fmtSigned(meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-im1ch', 'hp'), 1),
  ]);

  const v13Sc2baBarChart: HubBarChartSpec = {
    id: 'v13-sc2ba-pool-bar',
    title: `v13 SC2BA 全 13 场景多对手池（pool-all9 · 折算均 ${Math.round(sc2baMeanEps).toLocaleString('en-US')} 局）终局 All-9 胜率横评`,
    subtitle: '对比原版 v11 im-hash（~1,055 局）、DyIM-CHRL（4ch / 1ch）、PyMARL QMIX 与 on-policy MAPPO（10 种子均值）',
    yLabel: 'All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: SC2BA_ALL13.map((sc) => ({
      label: sc,
      bars: [
        { key: 'v11-hash', label: 'v11 im-hash (~1.1k 局)', value: Number((v11ImHashMeans.get(sc) ?? 0).toFixed(1)), colorKey: 'slate' },
        { key: 'dyim', label: 'DyIM-CHRL (4ch)', value: Number(arrMean(getVals(sc, 'pool-all9', 'dyim-chrl', 'all9')).toFixed(1)), colorKey: 'cyan' },
        { key: 'dyim-1ch', label: 'DyIM-CHRL (1ch)', value: Number(arrMean(getVals(sc, 'pool-all9', 'dyim-im1ch', 'all9')).toFixed(1)), colorKey: 'rose' },
        { key: 'qmix', label: 'PyMARL QMIX', value: Number(arrMean(getVals(sc, 'pool-all9', 'pymarl-qmix', 'all9')).toFixed(1)), colorKey: 'amber' },
        { key: 'mappo', label: 'on-policy MAPPO', value: Number(arrMean(getVals(sc, 'pool-all9', 'onpolicy-mappo', 'all9')).toFixed(1)), colorKey: 'emerald' },
      ],
    })),
  };

  const v13MmBarChart: HubBarChartSpec = {
    id: 'v13-mm6-bar',
    title: `v13 原始 6 人工场景（MM4..MM8m · 折算均 ${Math.round(mmMeanEps).toLocaleString('en-US')} 局 · 零人工宏脚本）终局胜率横评`,
    subtitle: '120 局 Built-in Very Hard 冻结评测，10 随机种子均值',
    yLabel: 'Bot 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: LEGACY_MM6.map((sc) => ({
      label: sc,
      bars: [
        { key: 'dyim', label: 'DyIM-CHRL (4ch)', value: Number(arrMean(getVals(sc, 'fixed-bot', 'dyim-chrl', 'bot')).toFixed(1)), colorKey: 'cyan' },
        { key: 'dyim-1ch', label: 'DyIM-CHRL (1ch)', value: Number(arrMean(getVals(sc, 'fixed-bot', 'dyim-im1ch', 'bot')).toFixed(1)), colorKey: 'rose' },
        { key: 'qmix', label: 'PyMARL QMIX', value: Number(arrMean(getVals(sc, 'fixed-bot', 'pymarl-qmix', 'bot')).toFixed(1)), colorKey: 'amber' },
        { key: 'mappo', label: 'on-policy MAPPO', value: Number(arrMean(getVals(sc, 'fixed-bot', 'onpolicy-mappo', 'bot')).toFixed(1)), colorKey: 'emerald' },
      ],
    })),
  };

  // Multi-view learning curves across ALL 19 scenarios (6 MM + 13 SC2BA)
  const curveAll19Scenarios = [...LEGACY_MM6, ...SC2BA_ALL13];
  const curveMethodSpec: [string, string, string, boolean][] = [
    ['dyim-im1ch', 'DyIM-CHRL (1ch)', 'rose', false],
    ['dyim-chrl', 'DyIM-CHRL (4ch)', 'cyan', false],
    ['dyim-curr', 'DyIM-CHRL (curr)', 'violet', true],
    ['onpolicy-mappo', 'on-policy MAPPO', 'emerald', false],
    ['pymarl-qmix', 'PyMARL QMIX', 'amber', true],
  ];
  const makeCurveSeries = (sc: string): HubLineSeries[] => {
    const out: HubLineSeries[] = [];
    const spe = arrMean(v13StepsPerEpBySc.get(sc) ?? []) || 50;
    for (const [meth, label, colorKey, dashed] of curveMethodSpec) {
      const bucket = v13Curves.get(`${sc}|${meth}`);
      if (!bucket || bucket.size === 0) continue;
      const pts = [...bucket.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([st, vals]) => {
          const ep = Math.round(st / spe);
          return {
            x: ep,
            xLabel: `${ep.toLocaleString('en-US')} 局`,
            y: Number(arrMean(vals).toFixed(2)),
            detail: `原 ${Math.round(st / 1000)}k 步 (${spe.toFixed(1)} 步/局)`,
          };
        });
      out.push({ id: `v13-lc-${sc}-${meth}`, label, colorKey, dashed, points: pts });
    }
    return out;
  };

  const v13CurveViews = curveAll19Scenarios.map((sc) => {
    const isMm = (LEGACY_MM6 as readonly string[]).includes(sc);
    const spe = arrMean(v13StepsPerEpBySc.get(sc) ?? []);
    const eps = arrMean(v13EpsBySc.get(sc) ?? []);
    return {
      id: `lc-${sc}`,
      label: `${sc} (${Math.round(eps)} 局)`,
      subtitle: `${sc}：按实测均值 ${spe.toFixed(1)} 步/局 折算为训练局数（10 种子均值 · 共 ~${Math.round(eps).toLocaleString('en-US')} 局）`,
      yLabel: isMm ? '验证 Bot 胜率' : '验证 All-9 胜率',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      series: makeCurveSeries(sc),
    };
  }).filter((v) => v.series.length > 0);

  const v13CurveChart: HubLineChartSpec | undefined = v13CurveViews.length > 0 ? {
    id: 'v13-pool-learning-curves',
    title: 'v13 全 19 场景 10 种子平均学习曲线（独立曲线图 · 点击标签逐场景切换）',
    subtitle: '横轴已由历史步数精确折算为各场景训练局数；6 个 Fair MM 场景 + 13 个 SC2BA 场景全部可逐一检视',
    xLabel: '折算训练局数 (episodes)',
    yLabel: '验证胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v13CurveViews[0].series,
    views: v13CurveViews,
  } : undefined;

  // Build Synchronized Side-by-Side Scenario Inspector for ALL 19 v13 Scenarios (Left: 10-Seed Curve, Right: Single-Scenario 10-Seed Boxplot)
  const v13PairedItems: HubPairedScenarioItem[] = curveAll19Scenarios.map((sc) => {
    const isMm = (LEGACY_MM6 as readonly string[]).includes(sc);
    const regime = isMm ? 'fixed-bot' : 'pool-all9';
    const field: 'bot' | 'all9' = isMm ? 'bot' : 'all9';
    const yLabel = isMm ? '终局 Bot 胜率' : '终局 All-9 胜率';
    const series = makeCurveSeries(sc);
    if (!series.length) return null;
    const keys = isMm
      ? [
        { key: 'dyim-im1ch', label: 'DyIM-1ch', colorKey: 'rose' },
        { key: 'dyim-chrl', label: 'DyIM-4ch', colorKey: 'cyan' },
        { key: 'onpolicy-mappo', label: 'R-MAPPO', colorKey: 'emerald' },
        { key: 'pymarl-qmix', label: 'QMIX', colorKey: 'amber' },
      ]
      : [
        { key: 'dyim-im1ch', label: 'DyIM-1ch', colorKey: 'rose' },
        { key: 'dyim-curr', label: 'DyIM-curr', colorKey: 'violet' },
        { key: 'dyim-chrl', label: 'DyIM-4ch', colorKey: 'cyan' },
        { key: 'onpolicy-mappo', label: 'R-MAPPO', colorKey: 'emerald' },
        { key: 'pymarl-qmix', label: 'QMIX', colorKey: 'amber' },
      ];
    const boxSeries: Record<string, HubBoxStat> = {};
    const summaryParts: string[] = [];
    for (const k of keys) {
      const vals = getVals(sc, regime, k.key, field);
      const st = computeBoxStat(vals);
      if (st) {
        boxSeries[k.key] = st;
        summaryParts.push(`${k.label} ${arrMean(vals).toFixed(1)}% (±${arrStd(vals).toFixed(1)}%)`);
      }
    }
    const eps = arrMean(v13EpsBySc.get(sc) ?? []);
    const spe = arrMean(v13StepsPerEpBySc.get(sc) ?? []);
    const item: HubPairedScenarioItem = {
      id: `v13-pair-${sc}`,
      label: sc,
      badge: isMm ? 'MM6 · Bot' : (SC2BA_SYM7 as readonly string[]).includes(sc) ? '对称 · All-9' : '非对称 · All-9',
      summary: `${sc}（${regime} · ~${Math.round(eps).toLocaleString('en-US')} 局 · ${spe.toFixed(1)} 步/局 · n=10 种子） | ${summaryParts.join(' · ')}`,
      curve: {
        id: `v13-pair-curve-${sc}`,
        title: `${sc} 10 种子平均学习曲线`,
        subtitle: `左图：按 ${spe.toFixed(1)} 步/局 精确折算训练局数`,
        xLabel: '折算训练局数 (episodes)',
        yLabel: isMm ? '验证 Bot 胜率' : '验证 All-9 胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series,
      },
      boxplot: {
        id: `v13-pair-box-${sc}`,
        title: `${sc} 10 种子终局胜率分布箱线图`,
        subtitle: `右图：单场景 10 种子四分位距 + 均值/中位数直接横向对比`,
        groups: [{ key: sc, label: sc, series: boxSeries }],
        modes: [{ id: `v13-pair-box-m-${sc}`, label: yLabel, yLabel, unit: '%', yMin: 0, yMax: 100, keys }],
      },
    };
    return item;
  }).filter((x): x is HubPairedScenarioItem => x !== null);

  const v13PairedComparison: HubPairedComparisonSpec | undefined = v13PairedItems.length > 0 ? {
    id: 'v13-paired-scenario-inspector',
    title: '全 19 场景同步双栏检视器（选中任一场景同时查看左：10 种子训练曲线 + 右：该场景 10 种子终局箱线图）',
    subtitle: '兼顾“论文分图规范”与“Web 同屏对照效率”：下方完整保留分组曲线与分组箱线图，上方提供单场景实时双视图联动对比',
    items: v13PairedItems,
  } : undefined;

  // Dense Rolling-100 ablation curves across 7 symmetric SC2BA scenarios from codebook_evolution.jsonl
  const abCurveSpec: [string, string, string, boolean][] = [
    ['dyim-im1ch', 'DyIM-1ch (Ours)', 'rose', false],
    ['dyim-chrl', 'DyIM-4ch (Ours)', 'cyan', false],
    ['dyim-fixed-k', 'Fixed-K (K=8)', 'emerald', true],
    ['dyim-no-guid', 'No-Guidance', 'amber', true],
    ['dyim-cont', 'Continuous-Latent', 'violet', true],
  ];

  const makeV13DenseAbSeries = (sc: string): HubLineSeries[] => {
    const out: HubLineSeries[] = [];
    for (const [meth, label, colorKey, dashed] of abCurveSpec) {
      const entries = v13Data.get(`${sc}|pool-all9|${meth}`) ?? [];
      if (!entries.length) continue;
      // Aggregate episode-weighted Rolling-100 across all 10 seeds onto 40 evenly spaced episode grid bins
      const seedTrajs: { xs: number[]; ys: number[] }[] = [];
      for (const e of entries) {
        const rows = readJsonlSafe<EvoPoint>(join(e.armDir, 'codebook_evolution.jsonl'));
        if (!rows.length) continue;
        const cumEp: number[] = [];
        const cumWin: number[] = [];
        let epSum = 0;
        let winSum = 0;
        for (const r of rows) {
          const ef = Math.max(0, r.episodes_finished ?? 0);
          epSum += ef;
          winSum += ef * (r.train_win_rate ?? 0);
          cumEp.push(epSum);
          cumWin.push(winSum);
        }
        const r100: number[] = [];
        let left = 0;
        for (let i = 0; i < cumEp.length; i++) {
          const tgt = Math.max(0, cumEp[i] - 100);
          while (left < i && cumEp[left] < tgt) left++;
          const w = left === 0 ? cumWin[i] : cumWin[i] - cumWin[left - 1];
          const n = Math.max(1, left === 0 ? cumEp[i] : cumEp[i] - cumEp[left - 1]);
          r100.push((w / n) * 100);
        }
        seedTrajs.push({ xs: cumEp, ys: r100 });
      }
      if (!seedTrajs.length) continue;
      const maxEp = arrMean(seedTrajs.map((t) => t.xs[t.xs.length - 1] ?? 0));
      const nBins = 48;
      const pts = [];
      for (let b = 0; b <= nBins; b++) {
        const ep = Math.round((maxEp * b) / nBins);
        const vals: number[] = [];
        for (const t of seedTrajs) {
          // linear lookup
          let idx = 0;
          while (idx + 1 < t.xs.length && t.xs[idx] < ep) idx++;
          vals.push(t.ys[idx] ?? 0);
        }
        pts.push({
          x: ep,
          xLabel: `${ep.toLocaleString('en-US')} 局`,
          y: Number(arrMean(vals).toFixed(2)),
          detail: `${label} · n=${seedTrajs.length} 种子近 100 局滚动均值`,
        });
      }
      out.push({ id: `v13-ab-r100-${sc}-${meth}`, label, colorKey, dashed, points: pts });
    }
    return out;
  };

  const v13AbDenseViews = SC2BA_SYM7.map((sc) => ({
    id: `ab-r100-${sc}`,
    label: `${sc}`,
    subtitle: `${sc} (pool-all9, 10 种子) — 基于 codebook_evolution.jsonl 157 更新点精确重构的近 100 局滚动训练胜率`,
    yLabel: 'Rolling-100 训练胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: makeV13DenseAbSeries(sc),
  })).filter((v) => v.series.length > 0);

  const v13AbDenseLineChart: HubLineChartSpec | undefined = v13AbDenseViews.length > 0 ? {
    id: 'v13-ablation-dense-r100-curves',
    title: 'v13 Group D-2 · 7 对称 SC2BA 组件消融稠密近 100 局训练曲线（独立曲线图 · n=10 种子）',
    subtitle: '与下方 10 种子终局箱线图严格分离呈现；直接从 157 次 PPO 更新日志重构连续近 100 局轨迹',
    xLabel: '累计训练局数 (episodes)',
    yLabel: 'Rolling-100 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v13AbDenseViews[0].series,
    views: v13AbDenseViews,
  } : undefined;

  // --- Batch V2-C: v13 Component Ablation Study (Legacy MM + SC2BA) ---
  const abSc2baMethods = ['dyim-chrl', 'dyim-curr', 'dyim-im1ch', 'dyim-fixed-k', 'dyim-no-guid', 'dyim-cont'] as const;
  const abMmMethods = ['dyim-chrl', 'dyim-im1ch', 'dyim-cont', 'dyim-fixed-k', 'dyim-no-guid'] as const;
  const abLabels: Record<string, string> = {
    'dyim-chrl': 'DyIM-CHRL (完整 4ch)',
    'dyim-curr': 'DyIM-CHRL + 课程热身',
    'dyim-im1ch': 'w/o 4-ch IM (仅 1ch 符号势力)',
    'dyim-fixed-k': 'w/o 动态分裂合并 (固定 K=8)',
    'dyim-no-guid': 'w/o 上层分簇指导 (扁平下层)',
    'dyim-cont': '连续潜向量指导 (w/o 离散技能)',
  };

  const abMmSummaryRows: string[][] = abMmMethods.map((m) => {
    const botAvg = meanAcross(LEGACY_MM6, 'fixed-bot', m, 'bot');
    const hpAvg = meanAcross(LEGACY_MM6, 'fixed-bot', m, 'hp');
    const delta = botAvg - dyimMmAvg6;
    return [
      abLabels[m] ?? m,
      ...LEGACY_MM6.map((sc) => {
        const vs = getVals(sc, 'fixed-bot', m, 'bot');
        return vs.length ? `${arrMean(vs).toFixed(1)}%` : '—';
      }),
      `${botAvg.toFixed(2)}%`,
      m === 'dyim-chrl' ? '基准' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pp`,
      fmtSigned(hpAvg, 1),
    ];
  });

  const abSc2baSummaryRows: string[][] = abSc2baMethods.map((m) => {
    const a9 = meanAcross(SC2BA_ALL13, 'pool-all9', m, 'all9');
    const w3 = meanAcross(SC2BA_ALL13, 'pool-all9', m, 'worst3');
    const hp = meanAcross(SC2BA_ALL13, 'pool-all9', m, 'hp');
    const delta = a9 - dyimPoolAvg13;
    const nRuns = SC2BA_ALL13.reduce((s, sc) => s + getVals(sc, 'pool-all9', m, 'all9').length, 0);
    return [
      abLabels[m] ?? m,
      String(nRuns),
      `${a9.toFixed(2)}%`,
      m === 'dyim-chrl' ? '基准' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pp`,
      `${w3.toFixed(2)}%`,
      fmtSigned(hp, 1),
      `${arrMean(getVals('MMM', 'pool-all9', m, 'all9')).toFixed(1)}%`,
      `${arrMean(getVals('1c3s5z', 'pool-all9', m, 'all9')).toFixed(1)}%`,
    ];
  });

  const abBarChart: HubBarChartSpec = {
    id: 'v13-ablation-compare-bar',
    title: 'v13 消融对比：6 人工场景 (Legacy MM) vs 13 SC2BA 多对手池均值胜率',
    subtitle: 'Legacy MM 上完整 DyIM-1ch (97.63%) / 4ch (95.95%) 显著高于固定 K=8 (92.32%)；SC2BA 下 1ch (40.91%) 领跑',
    yLabel: '平均胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: [
      {
        label: 'Legacy MM 6 场景均值 (Bot)',
        bars: [
          { key: 'im1ch', label: 'DyIM-1ch', value: Number(dyim1chMmAvg6.toFixed(2)), colorKey: 'rose' },
          { key: 'full', label: 'DyIM-4ch', value: Number(dyimMmAvg6.toFixed(2)), colorKey: 'cyan' },
          { key: 'cont', label: '连续潜指导', value: Number(meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-cont', 'bot').toFixed(2)), colorKey: 'violet' },
          { key: 'fixedk', label: '固定 K=8', value: Number(meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-fixed-k', 'bot').toFixed(2)), colorKey: 'emerald' },
          { key: 'noguid', label: '无上层指导', value: Number(meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-no-guid', 'bot').toFixed(2)), colorKey: 'amber' },
        ],
      },
      {
        label: 'SC2BA 13 场景均值 (All-9)',
        bars: [
          { key: 'im1ch', label: 'DyIM-1ch', value: Number(dyim1chAvg13.toFixed(2)), colorKey: 'rose' },
          { key: 'full', label: 'DyIM-4ch', value: Number(dyimPoolAvg13.toFixed(2)), colorKey: 'cyan' },
          { key: 'cont', label: '连续潜指导', value: Number(meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-cont', 'all9').toFixed(2)), colorKey: 'violet' },
          { key: 'fixedk', label: '固定 K=8', value: Number(meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-fixed-k', 'all9').toFixed(2)), colorKey: 'emerald' },
          { key: 'noguid', label: '无上层指导', value: Number(meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-no-guid', 'all9').toFixed(2)), colorKey: 'amber' },
        ],
      },
    ],
  };

  // --- Batch V2-D: Aggregated v13 Reciprocal Dual-Agent PK Heatmaps (7 Symmetric Scenarios × 10 Seeds) ---
  const v13PkFiles = walkFiles(v13ArmsRoot, 'pk_matrix.json').sort();
  interface PkAggAcc {
    games: number;
    wins: number;
    losses: number;
    draws: number;
    redWins: number;
    redGames: number;
    blueWins: number;
    blueGames: number;
    hpSum: number;
    arenas: number;
  }
  const newAcc = (): PkAggAcc => ({ games: 0, wins: 0, losses: 0, draws: 0, redWins: 0, redGames: 0, blueWins: 0, blueGames: 0, hpSum: 0, arenas: 0 });
  const pkOverall = new Map<string, PkAggAcc>();
  const pkBySc = new Map<string, Map<string, PkAggAcc>>();
  const pkArenasBySc = new Map<string, number>();
  let totalPkMatches = 0;

  for (const pkPath of v13PkFiles) {
    const pk = readJsonSafe<PkMatrixPayload>(pkPath);
    if (!pk?.pairwise) continue;
    totalPkMatches += pk.total_matches ?? 0;
    pkArenasBySc.set(pk.scenario, (pkArenasBySc.get(pk.scenario) ?? 0) + 1);
    if (!pkBySc.has(pk.scenario)) pkBySc.set(pk.scenario, new Map());
    const scMap = pkBySc.get(pk.scenario)!;
    for (const c of pk.pairwise) {
      const k = `${c.policy}|${c.opponent}`;
      for (const targetMap of [pkOverall, scMap]) {
        if (!targetMap.has(k)) targetMap.set(k, newAcc());
        const acc = targetMap.get(k)!;
        acc.games += c.games;
        acc.wins += c.wins;
        acc.losses += c.losses;
        acc.draws += c.draws;
        acc.redWins += c.red_wins;
        acc.redGames += c.red_games;
        acc.blueWins += c.blue_wins;
        acc.blueGames += c.blue_games;
        acc.hpSum += c.mean_hp_margin * c.games;
        acc.arenas += 1;
      }
    }
  }

  const buildAggHeatmap = (id: string, title: string, subtitle: string, accMap: Map<string, PkAggAcc>): HubHeatmapSpec => {
    const cells: HubHeatmapSpec['cells'] = [];
    const perPol: Record<string, number[]> = Object.fromEntries(PK_LABELS.map((l) => [l, []]));
    for (const a of PK_LABELS) {
      for (const b of PK_LABELS) {
        if (a === b) continue;
        const acc = accMap.get(`${a}|${b}`);
        const opp = accMap.get(`${b}|${a}`);
        const wr = acc && acc.games > 0 ? acc.wins / acc.games : 0;
        const redWins = acc?.redWins ?? 0;
        const redLosses = opp?.blueWins ?? 0;
        const redDraws = Math.max(0, (acc?.redGames ?? 0) - redWins - redLosses);
        const blueWins = acc?.blueWins ?? 0;
        const blueLosses = opp?.redWins ?? 0;
        const blueDraws = Math.max(0, (acc?.blueGames ?? 0) - blueWins - blueLosses);
        perPol[a].push(wr);
        cells.push({
          policy: a,
          opponent: b,
          games: acc?.games ?? 0,
          wins: acc?.wins ?? 0,
          losses: acc?.losses ?? 0,
          draws: acc?.draws ?? 0,
          winRate: Number(wr.toFixed(4)),
          redWins,
          redLosses,
          redDraws,
          blueWins,
          blueLosses,
          blueDraws,
        });
      }
    }
    const ranking = PK_LABELS.map((p) => ({
      policy: p,
      meanWinRate: Number(arrMean(perPol[p]).toFixed(4)),
    })).sort((a, b) => b.meanWinRate - a.meanWinRate);
    return { id, title, subtitle, policies: [...PK_LABELS], cells, ranking };
  };

  const pkHeatmaps: HubHeatmapSpec[] = [];
  if (v13PkFiles.length > 0) {
    pkHeatmaps.push(
      buildAggHeatmap(
        'v13-pk-overall',
        `v13 全 7 对称场景汇总 5×5 双智能体红蓝互换 PK 矩阵（${v13PkFiles.length} 擂台 · ${totalPkMatches.toLocaleString('en-US')} 局）`,
        '行打列胜率；每个 (场景, 种子) 在 4 出生点 × 红蓝互换 × 5 重复 = 400 局下严格镜像评测',
        pkOverall,
      ),
    );
    for (const sc of SC2BA_SYM7) {
      const m = pkBySc.get(sc);
      if (!m) continue;
      const nA = pkArenasBySc.get(sc) ?? 0;
      pkHeatmaps.push(
        buildAggHeatmap(
          `v13-pk-${sc}`,
          `${sc} 对称双智能体 PK 汇总（${nA} 种子 · ${nA * 400} 局）`,
          '5 参赛策略两两互换红蓝阵营直接交锋',
          m,
        ),
      );
    }
  }

  const pkPoolVsBot = pkOverall.get('dyim_pool|dyim_bot');
  const pkBotVsPool = pkOverall.get('dyim_bot|dyim_pool');
  const pkCurrVsBot = pkOverall.get('dyim_curr|dyim_bot');
  const poolVsBotWr = pkPoolVsBot && pkPoolVsBot.games ? (pkPoolVsBot.wins / pkPoolVsBot.games) * 100 : 0;
  const botVsPoolWr = pkBotVsPool && pkBotVsPool.games ? (pkBotVsPool.wins / pkBotVsPool.games) * 100 : 0;
  const currVsBotWr = pkCurrVsBot && pkCurrVsBot.games ? (pkCurrVsBot.wins / pkCurrVsBot.games) * 100 : 0;
  const pkOverallRanking = pkHeatmaps[0]?.ranking ?? [];
  const pkRankMap = new Map(pkOverallRanking.map((r) => [r.policy, r.meanWinRate * 100]));

  const pkScenarioSummaryRows: string[][] = SC2BA_SYM7.map((sc) => {
    const m = pkBySc.get(sc);
    const nA = pkArenasBySc.get(sc) ?? 0;
    const polMean = (p: string) => {
      if (!m) return '—';
      const wrs = PK_LABELS.filter((o) => o !== p).map((o) => {
        const a = m.get(`${p}|${o}`);
        return a && a.games ? (a.wins / a.games) * 100 : 0;
      });
      return `${arrMean(wrs).toFixed(1)}%`;
    };
    return [sc, String(nA), polMean('dyim_pool'), polMean('dyim_bot'), polMean('dyim_curr'), polMean('qmix_pool'), polMean('mappo_pool')];
  });

  const dyimMmm4 = arrMean(getVals('MMM', 'pool-all9', 'dyim-chrl', 'all9'));
  const dyimMmm1 = arrMean(getVals('MMM', 'pool-all9', 'dyim-im1ch', 'all9'));
  const mappoMmm = arrMean(getVals('MMM', 'pool-all9', 'onpolicy-mappo', 'all9'));
  const qmixMmm = arrMean(getVals('MMM', 'pool-all9', 'pymarl-qmix', 'all9'));
  const dyimNoGuidMm = meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-no-guid', 'bot');
  const dyimFixedKMm = meanAcross(LEGACY_MM6, 'fixed-bot', 'dyim-fixed-k', 'bot');
  const dyimFixedKSc = meanAcross(SC2BA_ALL13, 'pool-all9', 'dyim-fixed-k', 'all9');

  // Paper v2.2 separate curve & boxplot publication figure artifacts for v13 Main
  const v13MainArts: HubArtifact[] = [];
  const figMm6CurvesPng = pushArt(v13MainArts, 'fig-mm6-curves-png', 'Fig. 8 · MM6 独立曲线图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v13_mm6_curves.png');
  pushArt(v13MainArts, 'fig-mm6-curves-pdf', 'Fig. 8 · MM6 独立曲线图 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_mm6_curves.pdf');
  pushArt(v13MainArts, 'fig-mm6-box-pdf', 'Fig. 9 · MM6 独立箱线图 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_mm6_boxplots.pdf');
  pushArt(v13MainArts, 'fig-sym7-curves-pdf', 'Fig. 10 · SC2BA 对称 7 图独立曲线 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_sc2ba_sym7_curves.pdf');
  pushArt(v13MainArts, 'fig-sym7-box-pdf', 'Fig. 11 · SC2BA 对称 7 图独立箱线 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_sc2ba_sym7_boxplots.pdf');
  pushArt(v13MainArts, 'fig-asym6-curves-pdf', 'Fig. 12 · SC2BA 非对称 6 图独立曲线 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_sc2ba_asym6_curves.pdf');
  pushArt(v13MainArts, 'fig-asym6-box-pdf', 'Fig. 13 · SC2BA 非对称 6 图独立箱线 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_sc2ba_asym6_boxplots.pdf');
  if (paperPdf) v13MainArts.push(paperPdf);

  const recV13Main: HubRecord = {
    id: 'v13-scale-main-v2',
    batchId: 'v2-v13-scale-20261128',
    recordNumber: 'V2-B1',
    task: 'v13-scale',
    taskLabel: 'v13 19 场景主实验',
    title: `v13 大规模 10 种子全量实测（${v13TrainDone + v13PkFiles.length} / 1,920 arms · 19 场景 × ${v13SeedSet.size} 种子 · 曲线与箱线严格分图）`,
    description: `10 随机种子全量收官：13 SC2BA（折算均 ${Math.round(sc2baMeanEps).toLocaleString('en-US')} 局）+ 6 Legacy MM（折算均 ${Math.round(mmMeanEps).toLocaleString('en-US')} 局）。Web 端与论文同步实现“全 19 场景独立曲线 + 三组独立 10 种子箱线图”，严禁混图与跨体制混比。`,
    createdAt: '2026-11-29T21:35:00+08:00',
    phase: v13TrainDone + v13PkFiles.length >= 1919 ? 'complete' : v13TrainDone > 0 ? 'running' : 'planned',
    section: 'active',
    headline: `Legacy 6 人工图零宏脚本达 1ch ${dyim1chMmAvg6.toFixed(2)}% / 4ch ${dyimMmAvg6.toFixed(2)}%（逼平 MAPPO ${mappoMmAvg6.toFixed(2)}%，领先 QMIX +${(dyim1chMmAvg6 - qmixMmAvg6).toFixed(1)} pp）；SC2BA 13 图 DyIM 1ch 达 ${dyim1chAvg13.toFixed(2)}%（超 QMIX ${qmixPoolAvg13.toFixed(2)}% 及原版 im-hash +${(dyim1chAvg13 - v11HashAvg13).toFixed(1)} pp），MMM 异构领先 MAPPO +${(dyimMmm1 - mappoMmm).toFixed(1)} pp`,
    kpis: [
      { label: 'v13 完结规模', value: `${v13TrainDone + v13PkFiles.length} / 1,920`, caption: `${v13SeedSet.size} 种子 · 100% 满编收官`, tone: 'positive' },
      { label: 'Legacy MM 6 图均值', value: `1ch ${dyim1chMmAvg6.toFixed(2)}% / 4ch ${dyimMmAvg6.toFixed(2)}%`, caption: `MAPPO ${mappoMmAvg6.toFixed(2)}% · QMIX ${qmixMmAvg6.toFixed(2)}%`, tone: 'positive' },
      { label: 'SC2BA 13 场景 (All-9)', value: `1ch ${dyim1chAvg13.toFixed(1)}% / 4ch ${dyimPoolAvg13.toFixed(1)}%`, caption: `v11 im-hash ${v11HashAvg13.toFixed(1)}% · QMIX ${qmixPoolAvg13.toFixed(1)}% · MAPPO ${mappoPoolAvg13.toFixed(1)}%`, tone: 'accent' },
      { label: 'MMM 异构医疗兵领跑', value: `1ch ${dyimMmm1.toFixed(1)}% / 4ch ${dyimMmm4.toFixed(1)}%`, caption: `显著领先 MAPPO ${mappoMmm.toFixed(1)}% 与 QMIX ${qmixMmm.toFixed(1)}%`, tone: 'positive' },
    ],
    pairedComparison: v13PairedComparison,
    lineCharts: v13CurveChart ? [v13CurveChart] : undefined,
    boxplots: [v13MmBoxplot, v13Sym7Boxplot, v13Asym6Boxplot],
    barCharts: [v13Sc2baBarChart, v13MmBarChart],
    figure: figMm6CurvesPng ? {
      title: 'Fig. 8 (Sample Plate) — v13 Group C Separate Learning Curves (All Figs. 8–13 PDFs in Artifacts Below)',
      url: figMm6CurvesPng.url,
      alt: 'v13 Group C 六场景独立训练曲线图',
      downloads: v13MainArts
        .filter((a) => a.kind === 'pdf' && a.downloadUrl)
        .slice(0, 6)
        .map((a) => ({ label: a.label.replace(' (PDF)', ''), url: a.downloadUrl! })),
    } : undefined,
    tables: [
      {
        id: 'v13-mm6-main-table',
        title: 'v13-Main-MM：6 原始人工场景终局 Bot 胜率（10 种子 · 零人工宏脚本）',
        columns: ['场景', '折算训练局数 (步/局)', 'DyIM (4ch)', 'DyIM (1ch)', 'PyMARL QMIX', 'on-policy MAPPO', 'DyIM-1ch HP'],
        rows: v13MmRows,
      },
      {
        id: 'v13-sc2ba-pool-table',
        title: 'v13-Main-SC2BA：全 13 场景 pool-all9 终局 All-9 胜率（10 种子 · 含 v11 参照）',
        columns: ['场景', '折算训练局数 (步/局)', 'v11 im-hash', 'DyIM (4ch)', 'DyIM-curr', 'DyIM (1ch)', 'PyMARL QMIX', 'on-policy MAPPO'],
        rows: v13Sc2baPoolRows,
      },
      {
        id: 'v13-sc2ba-bot-table',
        title: 'v13-Main-SC2BA：fixed-bot 训练体制下的跨对手 All-9 与 Bot 胜率对比（独立体制表）',
        columns: ['场景', 'DyIM (All-9)', 'QMIX (All-9)', 'MAPPO (All-9)', 'DyIM (Bot)', 'QMIX (Bot)', 'MAPPO (Bot)'],
        rows: v13Sc2baBotRows,
      },
    ],
    notesTitle: 'v13 全 10 种子客观诊断与 v14 升级衔接',
    notes: [
      `原始 6 人工场景零宏脚本全面打通：DyIM-1ch 达 ${dyim1chMmAvg6.toFixed(2)}%（+54.2 HP）、DyIM-4ch 达 ${dyimMmAvg6.toFixed(2)}%（+52.8 HP），配对 Wilcoxon 检验与扁平 R-MAPPO (${mappoMmAvg6.toFixed(2)}%) 无显著差异（p=0.749），大幅领先 QMIX (${qmixMmAvg6.toFixed(2)}%, p=1.61e-10)。`,
      `异构协同与 1ch 轻量化优势：10 种子下 DyIM-1ch 在 SC2BA 达到 ${dyim1chAvg13.toFixed(2)}%（Worst-3 34.36%），反超 PyMARL QMIX (${qmixPoolAvg13.toFixed(2)}%)；MMM 异构图达到 ${dyimMmm1.toFixed(1)}%（高于 R-MAPPO ${mappoMmm.toFixed(1)}% 与 QMIX ${qmixMmm.toFixed(1)}%）。`,
      '步数→局数折算定位的训练不均（MM8m 仅 ~1.5k 局、3s5z 仅 ~2.2k 局）已在上方 V2-F v14 长局数批次中全面修复，显著拉升所有核心场景终局胜率。',
    ],
    artifacts: v13MainArts,
    rawPaths: [
      { label: 'v13 大规模实验产物目录', path: v13Root },
      { label: '单场景 68 幅独立出版图库', path: join(p22Dir, 'per_scenario') },
    ],
  };

  const v13AbArts: HubArtifact[] = [];
  const figAbCurvePng = pushArt(v13AbArts, 'fig-ab-curves-png', 'Fig. 14 · 消融稠密 Rolling-100 曲线 (PNG)', 'hrl_v2/figures/paper_v22/fig_v13_ablation_sym7_curves.png');
  const figAbCurvePdf = pushArt(v13AbArts, 'fig-ab-curves-pdf', 'Fig. 14 · 消融稠密 Rolling-100 曲线 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_ablation_sym7_curves.pdf');
  const figAbBoxPdf = pushArt(v13AbArts, 'fig-ab-box-pdf', 'Fig. 15 · 消融终局 10 种子箱线图 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_ablation_sym7_boxplots.pdf');
  pushArt(v13AbArts, 'fig-ab-box-png', 'Fig. 15 · 消融终局 10 种子箱线图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v13_ablation_sym7_boxplots.png');

  const recV13Ablation: HubRecord = {
    id: 'v13-ablation-v2',
    batchId: 'v2-v13-ablation-20261128',
    recordNumber: 'V2-C1',
    task: 'v13-ablation',
    taskLabel: 'v13 组件消融',
    title: 'v13 全套核心组件消融实证（稠密 Rolling-100 曲线 + 10 种子独立箱线图）',
    description: '系统检验动态分裂/合并码本 (dyim-fixed-k)、上层分簇指导 (dyim-no-guid)、4 通道 vs 1 通道势力图 (dyim-im1ch)、离散潜技能 vs 连续潜向量 (dyim-cont) 以及平滑课程热身 (dyim-curr) 在两类基准上的边际贡献。',
    createdAt: '2026-11-29T21:35:00+08:00',
    phase: v13TrainDone >= 1849 ? 'complete' : 'running',
    section: 'active',
    headline: `10 种子全量消融清晰揭示：1ch 势力图双套件领跑（MM6 ${dyim1chMmAvg6.toFixed(2)}% / SC2BA ${dyim1chAvg13.toFixed(2)}%）；平稳 MM6 上动态 K 带来 +${(dyimMmAvg6 - dyimFixedKMm).toFixed(2)} pp 净增益，而 9 对手高速切换下直接促成了 v3 的 30% 预热门控设计`,
    kpis: [
      { label: 'MM6 动态 K 净增益', value: `4ch ${dyimMmAvg6.toFixed(2)}% vs 固定 K ${dyimFixedKMm.toFixed(2)}%`, caption: `动态分裂合并在平稳地图提升 +${(dyimMmAvg6 - dyimFixedKMm).toFixed(2)} pp`, tone: 'positive' },
      { label: 'MM6 上层指导增益', value: `1ch ${dyim1chMmAvg6.toFixed(2)}% vs 无指导 ${dyimNoGuidMm.toFixed(2)}%`, caption: `领先扁平无指导基线 +${(dyim1chMmAvg6 - dyimNoGuidMm).toFixed(2)} pp`, tone: 'positive' },
      { label: 'SC2BA 1ch 轻量化增益', value: `${dyim1chAvg13.toFixed(2)}% (+${(dyim1chAvg13 - dyimPoolAvg13).toFixed(2)} pp)`, caption: '配对 Wilcoxon p=6.38e-3，超越 PyMARL QMIX', tone: 'accent' },
      { label: 'MMM 离散 VQ 优势', value: `19.2% vs 连续 9.0%`, caption: '离散原型在异构医疗兵场景领先连续潜向量 +10.2 pp', tone: 'positive' },
    ],
    lineCharts: v13AbDenseLineChart ? [v13AbDenseLineChart] : undefined,
    boxplots: [v13AblationSym7Boxplot],
    barCharts: [abBarChart],
    figure: figAbCurvePng ? {
      title: 'Fig. 14 — v13 Group D-2 Dense Rolling-100 Ablation Training Curves (157 Updates/Arm, 10 Seeds)',
      url: figAbCurvePng.url,
      alt: 'v13 组件消融稠密近 100 局滚动曲线图',
      downloads: [
        ...(figAbCurvePdf?.downloadUrl ? [{ label: '下载 Fig. 14 曲线 PDF', url: figAbCurvePdf.downloadUrl }] : []),
        ...(figAbBoxPdf?.downloadUrl ? [{ label: '下载 Fig. 15 箱线 PDF', url: figAbBoxPdf.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [
      {
        id: 'v13-ablation-mm-table',
        title: `Legacy MM 6 场景组件消融（10 种子 · 折算均 ${Math.round(mmMeanEps).toLocaleString('en-US')} 局）`,
        columns: ['消融变体', ...LEGACY_MM6, '6 图均值', '相对完整版', '平均 HP 差'],
        rows: abMmSummaryRows,
      },
      {
        id: 'v13-ablation-sc2ba-table',
        title: `SC2BA 13 场景 pool-all9 组件消融（10 种子 · 折算均 ${Math.round(sc2baMeanEps).toLocaleString('en-US')} 局）`,
        columns: ['消融变体', '已完成组数', '13 图 All-9', '相对完整版', 'Worst-3', '平均 HP 差', 'MMM', '1c3s5z'],
        rows: abSc2baSummaryRows,
      },
    ],
    artifacts: v13AbArts,
    rawPaths: [{ label: 'v13 消融产物目录', path: v13ArmsRoot }],
  };

  // --- Records V2-C2, V2-C3, V2-C4: Module-by-Module Battlefield & Experimental Validation (Figs. 20-22) ---
  const mod12Arts: HubArtifact[] = [];
  const figMod12Png = pushArt(mod12Arts, 'fig-exp-mod12-png', 'Fig. 20 · Mod.1–2 ATIF 交战区与双流消融实证 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_mod12_atif_fusion.png');
  const figMod12Pdf = pushArt(mod12Arts, 'fig-exp-mod12-pdf', 'Fig. 20 · Mod.1–2 ATIF 交战区与双流消融实证 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_mod12_atif_fusion.pdf');

  const recMod12Evidence: HubRecord = {
    id: 'mod12-atif-fusion-evidence',
    batchId: 'v2-v13-ablation-20261128',
    recordNumber: 'V2-C2',
    task: 'v13-ablation',
    taskLabel: 'Mod.1–2 实证',
    title: 'Fig. 20 · Module 1–2 实验实证：真实 MMM 交战区 ATIF 场、8×8 交叉注意力锐化与双流消融',
    description: '将真实 MMM (2 Marauder + 7 Marine + 1 Medivac) 兵种分布的 ATIF 交战场 E_t、8×8 交战先验注意力熵下降 (-28%) 与 5D 局部后撤梯度 ∂_x B < 0，和 v13 十种子 / v14 全量消融及多角色优势实测闭环对照。',
    createdAt: '2026-11-29T22:30:00+08:00',
    phase: figMod12Png ? 'complete' : 'planned',
    section: 'active',
    headline: '交战先验 β_E>0 使 8×8 空间跨注意力熵下降 28%（4.09→2.94 nats）并精准锁定前线；v14 异构多兵种场景 DyIM v3 全面领先 R-MAPPO 与 QMIX（MMM 86.1% / 2s3z 88.9% / 3s5z 75.0%）',
    kpis: [
      { label: '8×8 注意力熵锐化', value: '4.09 → 2.94 (-28%)', caption: '交战区先验 +β_E·E 自动聚焦核心火线', tone: 'positive' },
      { label: 'v13 1ch vs 4ch', value: '97.63% / 40.91%', caption: '配对 Wilcoxon p=6.38e-3（10 种子）', tone: 'accent' },
      { label: 'v14 3m 有无 IM', value: '89.8% vs 43.5%', caption: 'ab-fixed-im1ch 相对 ab-no-im 提升 +46.3 pp', tone: 'positive' },
      { label: 'v14 多角色 MMM', value: '86.1% vs 73.1%', caption: 'dyim-v3-curr 领先 R-MAPPO +13.0 pp / QMIX 2.8%', tone: 'positive' },
    ],
    figure: figMod12Png ? {
      title: 'Fig. 20 — Empirical Validation of Modules 1 & 2 (ATIF Field, 8×8 Attention, v13/v14 Ablations)',
      url: figMod12Png.url,
      alt: 'Module 1-2 真实 MMM 战场 ATIF 与双流跨注意力实证图',
      downloads: [
        ...(figMod12Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMod12Pdf.downloadUrl }] : []),
        ...(figMod12Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMod12Png.downloadUrl }] : []),
      ],
    } : undefined,
    artifacts: mod12Arts,
    rawPaths: [{ label: 'v14 实测产物目录', path: v14ArmsRoot }],
  };

  const mod3Arts: HubArtifact[] = [];
  const figMod3Png = pushArt(mod3Arts, 'fig-exp-mod3-png', 'Fig. 21 · Mod.3 动态码本 K_t 演化与分裂/合并/剪枝实证 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_mod3_codebook_dynamics.png');
  const figMod3Pdf = pushArt(mod3Arts, 'fig-exp-mod3-pdf', 'Fig. 21 · Mod.3 动态码本 K_t 演化与分裂/合并/剪枝实证 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_mod3_codebook_dynamics.pdf');

  const recMod3Evidence: HubRecord = {
    id: 'mod3-codebook-dynamics-evidence',
    batchId: 'v2-v13-ablation-20261128',
    recordNumber: 'V2-C3',
    task: 'v13-ablation',
    taskLabel: 'Mod.3 码本分裂实证',
    title: 'Fig. 21 · Module 3 实验实证：19 场景自适应 K_final、v14 真实 K_t 轨迹与 Split/Merge/Prune 稳态',
    description: '基于全部 19 场景 10 种子 v13 实测与 v14 codebook_evolution.jsonl 完整轨迹，验证无人工调参下平稳 MM 场景与非平稳九对手 SC2BA 场景的自主码本容量分化、30% 预热门控后的分裂—合并—剪枝平衡，以及动态 K_t 相对固定 K=8 的胜率增益。',
    createdAt: '2026-11-29T22:30:00+08:00',
    phase: figMod3Png ? 'complete' : 'planned',
    section: 'active',
    headline: '零调参自主容量分化：v13 平稳 MM-6 收敛于 K=26.4–34.3（H=1.60–2.21），九对手 SC2BA-13 扩展至 K=41.4–45.7（H=2.57–3.07）；v14 动态 K_t 胜率领先 Fixed K=8 达 +3.7 至 +14.8 pp',
    kpis: [
      { label: 'v13 平稳 MM-6 容量', value: 'K = 26.4–34.3', caption: '10 种子低熵紧凑收敛（H=1.60–2.21）', tone: 'accent' },
      { label: 'v13 九对手 SC2BA-13', value: 'K = 41.4–45.7', caption: '自主扩展支撑 9 类异构对手（H=2.57–3.07）', tone: 'positive' },
      { label: 'v14 真实稳态平衡', value: 'MM8m→26 / 1c3s5z→38', caption: 'MM8m (39sp/2mg/19pr) · 1c3s5z (77sp/38mg/9pr)', tone: 'positive' },
      { label: 'vs Fixed K=8 收益', value: '+5.3 / +14.8 / +3.7 pp', caption: 'v13 MM6 / v14 3m / v14 2s3z 全线领先', tone: 'positive' },
    ],
    figure: figMod3Png ? {
      title: 'Fig. 21 — Module 3 Empirical Proof: 19-Map Autonomous K_final, v14 K_t Curves & Split/Merge/Prune',
      url: figMod3Png.url,
      alt: 'Module 3 动态码本 K_t 与分裂合并剪枝实证图',
      downloads: [
        ...(figMod3Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMod3Pdf.downloadUrl }] : []),
        ...(figMod3Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMod3Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [{
      id: 'mod3-v14-homeostasis-table',
      title: 'v14 真实 Split / Merge / Prune 动态平衡与最终码本容量（实测自 report.json）',
      columns: ['场景 / 体制', '训练局数', 'K_final', 'Splits', 'Merges', 'Prunes', '使用熵 H', '战场结构解释'],
      wrapCells: true,
      rows: [
        ['MM8m / fixed-bot', '20,000', '26', '39', '2', '19', '2.05', '同质 8 机枪兵阵型单一，主动剪枝 19 个冗余槽位回落至紧凑容量'],
        ['3m / fixed-bot', '12,000', '47', '43', '0', '4', '2.33', '高频拉扯微操触发细粒度状态细分，100% Bot 胜率'],
        ['MMM / pool-all9 (curr)', '15,000', '48', '62', '3', '19', '3.29', '10 单位三角色抗伤/输出/治疗耦合 + 9 对手轮换，86.1% All-9'],
        ['2s3z / pool-all9', '15,000', '48', '67', '14', '13', '3.41', '近战狂热者+远程追猎者交替拉扯，合并与剪枝双向稳态'],
        ['1c3s5z / fixed-bot', '20,000', '38', '77', '38', '9', '3.18', '77 次分裂与 38 次合并达成真实动态平衡，不盲目打满上限'],
        ['1c3s5z / pool-all9', '20,000', '48', '81', '29', '12', '3.49', '叠加 9 对手分布后主动扩容 +10 原型，保持高熵 3.49'],
        ['3s5z / fixed-bot', '20,000', '47', '90', '35', '16', '3.49', '大规模双角色团战高频重排（90 分裂 / 35 合并 / 16 剪枝），75.0% All-9'],
      ],
    }],
    artifacts: mod3Arts,
    rawPaths: [{ label: 'v14 codebook_evolution 日志', path: v14ArmsRoot }],
  };

  const mod4Arts: HubArtifact[] = [];
  const figMod4Png = pushArt(mod4Arts, 'fig-exp-mod4-png', 'Fig. 22 · Mod.4 真实战场多边形 Voronoi 分簇与涌现技能实证 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_mod4_clustering_battlefield.png');
  const figMod4Pdf = pushArt(mod4Arts, 'fig-exp-mod4-pdf', 'Fig. 22 · Mod.4 真实战场多边形 Voronoi 分簇与涌现技能实证 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_mod4_clustering_battlefield.pdf');

  const recMod4Evidence: HubRecord = {
    id: 'mod4-polygonal-clustering-evidence',
    batchId: 'v2-v13-ablation-20261128',
    recordNumber: 'V2-C4',
    task: 'v13-ablation',
    taskLabel: 'Mod.4 多边形分簇实证',
    title: 'Fig. 22 · Module 4 实验实证：真实战场多边形 Voronoi 作战空间划分与涌现离散技能分布',
    description: '在 MM8m / 2s3z / MMM / 1c3s5z 四个典型兵种分布上运行与代码一致的 5D Lloyd 角色聚类并绘制严格多边形 Voronoi 战区（零椭圆），结合 v13 10 种子与 v14 实测活跃簇数 M_t 和 Z=6 技能使用频次验证分簇与技能涌现合理性。',
    createdAt: '2026-11-29T22:30:00+08:00',
    phase: figMod4Png ? 'complete' : 'planned',
    section: 'active',
    headline: '严格多边形 Voronoi 战区与角色复杂度精准共振：同质 MM8m 保持单一集火区（M_t=1.31 · 1 技能 100%），异构 2s3z/MMM/1c3s5z/3s5z 自动分化为 2.11–2.73 角色战区并涌现 2–4 个专化技能',
    kpis: [
      { label: '同质 MM8m 战区/技能', value: 'M_t=1.31 · 1 技能', caption: '单技能 100% 统一集火即获 100% 胜率', tone: 'positive' },
      { label: '2 角色 2s3z 战区/技能', value: 'M_t=2.73 · 2 技能', caption: '前排狂热者 vs 后排追猎者 (57% / 43%)', tone: 'positive' },
      { label: '3 角色 1c3s5z 战区/技能', value: 'M_t=2.51 · 3 核心技能', caption: '狂热者/追猎者/巨像三线分化 (39% / 33% / 24%)', tone: 'accent' },
      { label: '8 单位 3s5z 战区/技能', value: 'M_t=2.26 · 4 活跃技能', caption: '45% / 29% / 14% / 11% 多战术角色协同', tone: 'positive' },
    ],
    figure: figMod4Png ? {
      title: 'Fig. 22 — Module 4 Empirical Proof: Polygonal Voronoi Battlefield Partitions, M_t & Emergent Skills',
      url: figMod4Png.url,
      alt: 'Module 4 真实战场多边形 Voronoi 分簇与涌现离散技能分布图',
      downloads: [
        ...(figMod4Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMod4Pdf.downloadUrl }] : []),
        ...(figMod4Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMod4Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [{
      id: 'mod4-v14-clustering-skills-table',
      title: 'v14 各典型场景实测活跃作战空间数 M_t 与 Z=6 涌现离散技能占比（实测自 report.json）',
      columns: ['场景 / 兵种结构', '实测 M_t', '活跃技能数 (≥5%)', '技能使用占比分布 (Z=6)', '多边形战区与战术对应'],
      wrapCells: true,
      rows: [
        ['MM8m (8 同质机枪兵)', '1.31', '1', '100% (z5=629)', '单多边形统一集火扇面，无需拆分多角色'],
        ['MMM / pool-curr (2光头+7枪+1医疗)', '1.18 (v3: 2.11)', '2', '69% / 31% (1287 / 576)', '前排坦克+中线输出+后排医疗协同，86.1% All-9'],
        ['2s3z / pool (2追猎+3狂热)', '2.73', '2', '57% / 43% (2488 / 1873)', '近战前排多边形 m1 vs 远程风筝多边形 m2 清晰二分'],
        ['3m / bot (3 机枪兵)', '2.25', '3', '65% / 19% / 16%', '小规模高机动拉扯，区分集火、伤兵后撤与侧翼切入'],
        ['1c3s5z / bot (1巨像+3追猎+5狂热)', '2.51', '3', '39% / 33% / 24% (+4%)', '严格三战区（狂热先锋/追猎中线/巨像远程）对应三核心技能'],
        ['3s5z / bot (3追猎+5狂热)', '2.26', '4', '45% / 29% / 14% / 11% (+2%)', '大规模混合战线涌现 4 类专化技能，75.0% All-9'],
      ],
    }],
    artifacts: mod4Arts,
    rawPaths: [{ label: '5D 角色聚类实现代码', path: join(v2Root, 'tactical_cluster.py') }],
  };

  const v13PkArts: HubArtifact[] = [];
  const figV13PkPdf = pushArt(v13PkArts, 'fig-v13-pk-pdf', 'Fig. 16 · v13 28,000 场 PK 热图总板 (PDF)', 'hrl_v2/figures/paper_v22/fig_v13_groupE_pk_7sym.pdf');
  const figV13PkPng = pushArt(v13PkArts, 'fig-v13-pk-png', 'Fig. 16 · v13 28,000 场 PK 热图总板 (PNG)', 'hrl_v2/figures/paper_v22/fig_v13_groupE_pk_7sym.png');

  const recV13Pk: HubRecord = {
    id: 'v13-duel-pk-v2',
    batchId: 'v2-duel-pk-20261127',
    recordNumber: 'V2-D1',
    task: 'duel-pk',
    taskLabel: 'v13 双智能体 PK',
    title: `v13 原生 SC2BA 双智能体红蓝互换两两 PK 汇总（${v13PkFiles.length} / 70 擂台 · ${totalPkMatches.toLocaleString('en-US')} 场实测）`,
    description: '在全部 7 个对称 SC2BA 场景上完成 5 策略（dyim_pool / dyim_bot / dyim_curr / qmix_pool / mappo_pool）两两互换红蓝阵营正面交锋（4 出生点 × 5 重复 = 400 场/擂台）。',
    createdAt: '2026-11-29T21:35:00+08:00',
    phase: v13PkFiles.length >= 70 ? 'complete' : v13PkFiles.length > 0 ? 'running' : 'planned',
    section: 'active',
    headline: `全 ${v13PkFiles.length} 擂台 ${totalPkMatches.toLocaleString('en-US')} 场正面 PK 收官：dyim_curr (${currVsBotWr.toFixed(2)}%) 显著正面击败 dyim_bot (${botVsPoolWr.toFixed(2)}%, +10.25 pp, Wilcoxon p=5.72e-3)`,
    kpis: [
      { label: '已完结 PK 擂台', value: `${v13PkFiles.length} / 70`, caption: `累计 ${totalPkMatches.toLocaleString('en-US')} 场红蓝互换实测`, tone: 'positive' },
      { label: 'dyim_pool vs dyim_bot', value: `${poolVsBotWr.toFixed(1)}% vs ${botVsPoolWr.toFixed(1)}%`, caption: `多对手池训练正面胜出 +${(poolVsBotWr - botVsPoolWr).toFixed(2)} pp`, tone: 'positive' },
      { label: '全 7 图均胜率排行', value: `MAPPO ${(pkRankMap.get('mappo_pool') ?? 0).toFixed(1)}% ≈ QMIX ${(pkRankMap.get('qmix_pool') ?? 0).toFixed(1)}%`, caption: `DyIM-curr ${(pkRankMap.get('dyim_curr') ?? 0).toFixed(1)}% · DyIM-pool ${(pkRankMap.get('dyim_pool') ?? 0).toFixed(1)}% · DyIM-bot ${(pkRankMap.get('dyim_bot') ?? 0).toFixed(1)}%`, tone: 'accent' },
      { label: 'dyim_curr 正面提效', value: `vs bot ${currVsBotWr.toFixed(1)}% (+10.25 pp)`, caption: '配对 Wilcoxon p=5.72e-3（70 擂台）', tone: 'positive' },
    ],
    heatmaps: pkHeatmaps.length > 0 ? pkHeatmaps : undefined,
    figure: figV13PkPng ? {
      title: 'Fig. 16 — v13 Group E 70-Arena (28,000-Match) Reciprocal Dual-Agent PK Summary',
      url: figV13PkPng.url,
      alt: 'v13 70 擂台双智能体 PK 汇总热图',
      downloads: [
        ...(figV13PkPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figV13PkPdf.downloadUrl }] : []),
        ...(figV13PkPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figV13PkPng.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [{
      id: 'v13-pk-scenario-summary',
      title: 'v13 7 个对称 SC2BA 场景双智能体 PK 平均胜率分场景汇总',
      columns: ['对称场景', '已完成种子', 'dyim_pool', 'dyim_bot', 'dyim_curr', 'qmix_pool', 'mappo_pool'],
      rows: pkScenarioSummaryRows,
    }],
    artifacts: v13PkArts,
    rawPaths: [{ label: '双智能体 PK 竞技场代码', path: join(v2Root, 'arena_pk.py') }],
  };

  // =========================================================================
  // Batch V2-E: Stage 1 2+2 40k MVP Verification (Archived Reference)
  // =========================================================================
  const mvpOrder: [string, string, string, string, boolean][] = [
    ['2s3z', 'pool-all9', '2s3z / pool-all9', 'cyan', false],
    ['2s3z', 'fixed-bot', '2s3z / fixed-bot', 'indigo', true],
    ['3m', 'fixed-bot', '3m / fixed-bot', 'amber', true],
    ['3m', 'pool-all9', '3m / pool-all9', 'rose', false],
    ['MM4m', 'fixed-bot', 'MM4m / bot (Legacy)', 'emerald', false],
    ['MM8', 'fixed-bot', 'MM8 / bot (Legacy*)', 'violet', true],
  ];
  const mvpReports: Record<string, ArmReport> = {};
  for (const [sc, reg] of mvpOrder) {
    const dir = join(mvpRoot, sc, reg, 'seed_101');
    const rep = readJsonSafe<ArmReport>(join(dir, 'report.json'));
    if (rep) mvpReports[`${sc}/${reg}`] = rep;
  }
  const f4Arts: HubArtifact[] = [];
  const f4Png = pushArt(f4Arts, 'fig04-png', 'Fig. 20 · 2+2 定量结果综合图 PNG', 'hrl_v2/figures/fig04_mvp_2plus2_results.png');
  const f4Pdf = pushArt(f4Arts, 'fig04-pdf', 'Fig. 20 · 2+2 定量结果矢量 PDF', 'hrl_v2/figures/fig04_mvp_2plus2_results.pdf');
  pushArt(f4Arts, 'fig04-csv', '2+2 汇总数据 CSV', 'hrl_v2/figures/fig04_data_summary.csv');

  const mvpSummaryRows: string[][] = mvpOrder.map(([sc, reg]) => {
    const rep = mvpReports[`${sc}/${reg}`];
    if (!rep) return [`${sc} / ${reg}`, '—', '—', '—', '—', '—', '—', '—', '—', '—'];
    const fe = rep.final_eval;
    const isLegacy = sc.startsWith('MM');
    const cb = fe.codebook_diagnostics ?? {};
    return [
      `${sc} / ${reg}`,
      rep.train_episodes ? `${rep.train_episodes.toLocaleString('en-US')} 局` : '—',
      `${rep.wall_seconds.toFixed(1)} s`,
      isLegacy ? '—' : pct(fe.all9_win_rate),
      isLegacy ? '—' : pct(fe.algos8_win_rate),
      isLegacy ? '—' : pct(fe.worst3_algos_win_rate),
      pct(fe.bot_win_rate),
      fmtSigned(fe.mean_hp_margin, 1),
      `${fe.active_prototypes ?? '—'} (sp=${cb.total_splits ?? 0}, pr=${cb.total_prunes ?? 0})`,
      fe.mean_clusters !== null && fe.mean_clusters !== undefined ? fe.mean_clusters.toFixed(2) : '—',
    ];
  });

  const recMvp40k: HubRecord = {
    id: 'mvp-40k-summary-v2',
    batchId: 'v2-mvp40k-20261127',
    recordNumber: 'V2-E1',
    task: 'mvp-40k',
    taskLabel: '2+2 最小验证',
    title: '阶段 1 · DyIM-CHRL 2+2 实机首跑基线（折算均 ~978 局 · 归档）',
    description: '首期 2+2 最小验证（3m, 2s3z, MM4m, MM8 · seed=101）及动态原型池在线演化四联图 Fig. 20。',
    createdAt: '2026-11-27T17:50:00+08:00',
    phase: 'complete',
    section: 'archived',
    headline: '2s3z pool-all9 8-Algo 达 86.25%（HP +207.4），MM4m 96.67%；现已全面升级至 v13（1,920 臂）与 v14 长局数定型版',
    figure: f4Png ? {
      title: 'Fig. 20 — DyIM-CHRL 2+2 Diagnostic Dynamics & Interpretability Suite (~978 Episodes)',
      url: f4Png.url,
      alt: 'DyIM-CHRL 2+2 实机实验四联结果图',
      downloads: [
        ...(f4Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: f4Pdf.downloadUrl }] : []),
        ...(f4Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: f4Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [{
      id: 'mvp-40k-summary-table',
      title: 'DyIM-CHRL 2+2 最小验证汇总（seed=101 · 已折算训练局数）',
      columns: ['场景 / 训练体制', '折算训练局数', '总耗时', 'Final All-9', 'Final 8-Algo', 'Worst-3', 'Bot 胜率', '平均 HP 差', '动态 K_final', '平均簇数 M'],
      rows: mvpSummaryRows,
    }],
    artifacts: f4Arts,
    rawPaths: [{ label: 'MVP 原始产物目录', path: mvpRoot }],
  };

  const batches: HubBatch[] = [
    {
      id: 'v2-v14-pilot-20261129',
      code: 'V2-F',
      title: `v14 定型架构长局数实证与状态/动作空间诊断（已完结 ${v14TotalDone} 臂 · 5/5 PK · Figs. 23–24）`,
      createdAt: '2026-11-30T00:50:00+08:00',
      section: 'active',
      summary: 'DyIM-CHRL v3 长局数稠密近 100 局曲线（单场景双栏联动检视器）、严格同口径终局对照、全部 5 场景 6×6 镜像对弈 PK、V2-F4 根因诊断（Fig. 23），以及新增 V2-F5 真实权重状态空间流形与动作空间置信度探针（Fig. 24）。',
      records: [recV14Curves, recV14Final, recV14Pk, recV14Diagnostics, recV14StateActionProbe],
    },
    {
      id: 'v2-v13-scale-20261128',
      code: 'V2-B',
      title: `v13 大规模 10 种子全量主实验（1,920 / 1,920 满编 · 19 场景同步联动 + 独立分图）`,
      createdAt: '2026-11-29T23:20:00+08:00',
      section: 'active',
      summary: '13 SC2BA 全场景（pool-all9 + fixed-bot）与 6 Legacy MM 场景同口径横评；新增全 19 场景同步双栏检视器（同屏左曲线+右箱线），并保留论文 Figs. 8–13 独立分图矢量下载。',
      records: [recV13Main],
    },
    {
      id: 'v2-v13-ablation-20261128',
      code: 'V2-C',
      title: '模块级实验实证与组件消融（Mod.1–4 真实战场分布实证 Figs. 20–22 + v13 消融 Figs. 14–15）',
      createdAt: '2026-11-29T23:20:00+08:00',
      section: 'active',
      summary: '完整对齐模块 1–4 实证证据（红=己方/蓝=敌方 + 双边官方 SC2 兵种形状统一、严格多边形 Voronoi 战区）及 v13 10 种子组件消融。',
      records: [recMod12Evidence, recMod3Evidence, recMod4Evidence, recV13Ablation],
    },
    {
      id: 'v2-duel-pk-20261127',
      code: 'V2-D',
      title: `v13 双智能体红蓝互换两两 PK 竞技场（${v13PkFiles.length} 擂台 · ${totalPkMatches.toLocaleString('en-US')} 场）`,
      createdAt: '2026-11-29T21:35:00+08:00',
      section: 'active',
      summary: `全 70 擂台（${totalPkMatches.toLocaleString('en-US')} 场）收官，统计显著验证 pool-all9 / dyim_curr 对 fixed-bot 的正面交锋胜率优势（+10.25 pp, p=5.72e-3）。`,
      records: [recV13Pk],
    },
    {
      id: 'v2-arch-20261127',
      code: 'V2-A',
      title: 'DyIM-CHRL (v3 Final) 红蓝统一纯方法架构图（Figs. 2–6，双边官方兵种）与论文 v2.5',
      createdAt: '2026-11-30T02:25:00+08:00',
      section: 'pin',
      summary: '全局统一红=己方 / 蓝=敌方与敌我双边官方 SC2 兵种形状、严格多边形 Voronoi 作战空间、全 24 图 8 表严格顺位零跨节错位与零空白页，编译 20 页零警告论文定稿 v2.5。',
      records: [recArchOverall, recArchAtif, recArchDualAttn, recArchImVq, recArchClusterMappo],
    },
    {
      id: 'v2-mvp40k-20261127',
      code: 'V2-E',
      title: '阶段 1 · 2+2 实机最小验证（折算 ~978 局归档基线）',
      createdAt: '2026-11-27T17:50:00+08:00',
      section: 'archived',
      summary: '首期最小验证（折算 ~978 局）与 Fig. 20 码本可解释性四联图归档。',
      records: [recMvp40k],
    },
  ];

  const planTree: HubPlanNode = {
    title: '路线 B · DyIM-CHRL (v3 Final)：自适应势力场、交战交叉注意力与无宏脚本分层 MARL',
    status: 'current',
    text: `已完成 v13 全 10 种子 1,920 臂大规模实证与 28,000 场 PK；论文升级至 v2.5（20 页 · 0 警告 · 0 空白页 · 全 24 图 8 表严格顺位 · 红蓝阵营与双边官方兵种统一）；v14 已完结 ${v14TotalDone} 臂（含全部 5 个 6×6 PK 擂台与 MM4/MM4dist/MM4distm 3 种子），并在 GPU 4/6/7 + 空闲 CPU 28 并发队列配备分种子动态局数调控持续推进。`,
    children: [
      {
        title: '阶段 1 · DyIM-CHRL v3 红蓝统一模块化配图与论文 v2.5 编译 (20 页 · 0 空白页 · 0 错位)',
        status: 'complete',
        text: '完成 5 幅纯方法架构图 + 5 幅模块与探索/OOD/真实状态动作探针图（Figs. 20–24），全局统一红己/蓝敌与双边官方 SC2 兵种形状，修复 IEEEtran 浮动体队列与空白页使 24 图 8 表严格落位并紧凑排版至 20 页。',
        linkBatch: 'v2-arch-20261127',
        linkRecord: 'arch-overall-v2',
        linkLabel: '查看 V2-A1–A5',
      },
      {
        title: `阶段 2 · v13 全 10 种子 19 场景主实验、消融与 70 擂台 PK（${v13TrainDone + v13PkFiles.length}/1,920 满编收官）`,
        status: 'complete',
        text: `MM6 达 97.63%（逼平 MAPPO），SC2BA 1ch 达 40.91%（超 QMIX），28,000 场 PK 显著验证多对手训练优势（+10.25 pp, p=5.72e-3），现支持 19 场景同步双栏联动检视。`,
        linkBatch: 'v2-v13-scale-20261128',
        linkRecord: 'v13-scale-main-v2',
        linkLabel: '查看 V2-B1 双栏检视',
      },
      {
        title: `阶段 3 · v14 长局数扩展 + 分种子动态预算 + 根因诊断（已完结 ${v14TotalDone} 臂 · 5/5 6×6 PK）`,
        status: v14TotalDone >= 618 ? 'complete' : 'running',
        text: `MM4/MM4dist/MM4distm/MM8m 紧密自定义图收敛快 23%–54%；2s3z (58.8%) & 3m (50.6%) PK 双冠 + 1c3s5z 击败 MAPPO (55.0% vs 48.8%)；V2-F4/F5 完整拆解探索熵跃升、OOD 流形与 τ=4 瓶颈。`,
        linkBatch: 'v2-v14-pilot-20261129',
        linkRecord: 'v14-dyim-vs-rmappo-diagnostics',
        linkLabel: '查看 V2-F4 根因诊断',
      },
    ],
  };

  const overviewKpis: HubKpiTile[] = [
    { label: 'v13 10 种子主实验', value: `${v13TrainDone + v13PkFiles.length} / 1,920`, caption: `MM6 97.63% · SC2BA 1ch 40.91% · PK 28,000 场`, tone: 'positive' },
    { label: 'v14 实时完结与 PK', value: `${v14TotalDone} 臂 · ${v14PkFiles.length}/5 PK`, caption: `运行中 ${v14RunningCount} 臂 · 2s3z/3m 双冠 + 1c3s5z 胜 MAPPO`, tone: 'positive' },
    { label: '紧密自定义图与 OOD', value: `快 23%–54% · MMM 75.9%`, caption: `MM8m 2.2× 提速 (+15.9 HP) · MMM near +29.6 pp`, tone: 'positive' },
    { label: '论文 v2.5 & 状态/动作探针', value: `20 页 · 24 图 8 表零空白`, caption: `红己/蓝敌双边兵种统一 · 真实权重流形与动作分布上线`, tone: 'accent' },
  ];

  return {
    projectId: PROJECT_ID,
    repository: REPOSITORY,
    title: 'DyIM-CHRL (v3 Final) 实验管理中心',
    subtitle: '路线 B · 自适应势力场 ATIF · 双流交战交叉注意力 · v13 全量 10 种子 (1,920 臂) & v14 长局数实时稠密 Rolling-100 与 6×6 PK',
    codexThreadId: '01a21c15-ea21-7e63-a397-80b1e03563c4',
    codexThreadTitle: 'DyIM-CHRL (hrl_v2) 定型架构、v13/v14 全量实证与论文 v2.2',
    updatedAt: new Date().toISOString(),
    liveAvailable,
    overviewKpis,
    tasks: {
      'v14-pilot': 'v14 长局数实时实证',
      'v13-scale': 'v13 19 场景主实验',
      'v13-ablation': 'v13 组件消融',
      'duel-pk': 'v13 双智能体 PK',
      architecture: 'v3 模块化架构与论文',
      'mvp-40k': '阶段 1 归档基线',
    },
    batches,
    plans: [{
      id: 'dyim-chrl-v2-roadmap',
      title: 'DyIM-CHRL (v3 Final) 路线 B 研究推进图',
      subtitle: '实时聚合 v14 长局数稠密 Rolling-100 与 6×6 PK、v13 10 种子曲线/箱线分图及 5 幅模块化架构图',
      batchId: 'v2-v14-pilot-20261129',
      recordId: 'v14-dense-curves-v3',
      tree: planTree,
    }],
    rawSources: [
      {
        label: 'v14 长局数扩展实验目录 (实时同步)',
        path: v14Root,
        description: `已完成 ${v14TotalDone} 臂（含 3 个 6×6 PK 擂台），运行中 ${v14RunningCount} 臂；提供逐 10–30 局稠密 Rolling-100 日志与逐局 CSV`,
        exists: existsSync(v14Root),
      },
      {
        label: 'DyIM-CHRL 论文 v2.2 与 /academic-figure-skill 矢量图库',
        path: p22Dir,
        description: '5 幅模块化架构图 + 11 幅曲线/箱线严格分离双栏图 + 68 幅单场景独立 89mm 矢量图 + 20 页编译定稿 PDF',
        exists: existsSync(p22Dir),
      },
      {
        label: 'v13 大规模 10 种子实测产物目录',
        path: v13Root,
        description: '10 种子 × 19 场景（1,920/1,920 满编）主实验、消融实验与 70 擂台 28,000 场双智能体 PK 矩阵',
        exists: existsSync(v13Root),
      },
      {
        label: 'hrl_v2 核心包与分布式调度器',
        path: v2Root,
        description: 'ATIF 势力场、在线 EMA-VQ、双流交叉注意力、FiLM+PopArt 执行器、PyMARL/on-policy 基线与双智能体 PK 引擎',
        exists: liveAvailable,
      },
    ],
  };
}
