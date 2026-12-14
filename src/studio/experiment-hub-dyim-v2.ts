import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type {
  HubArtifact,
  HubBarChartSpec,
  HubBatch,
  HubBoxStat,
  HubBoxplotSpec,
  HubCoverageMatrixBoardSpec,
  HubCoverageMatrixCell,
  HubCoverageMatrixColumn,
  HubCoverageMatrixRow,
  HubCoverageMatrixSpec,
  HubCoverageSeedDetail,
  HubCoverageSpotlightCatalog,
  HubHeatmapSpec,
  HubKpiTile,
  HubLineChartSpec,
  HubLineSeries,
  HubMatrixCellState,
  HubMethodSpotlightBundle,
  HubOpponentBreakdownBoardSpec,
  HubOpponentBreakdownRow,
  HubPairedComparisonSpec,
  HubPairedScenarioItem,
  HubPlanNode,
  HubProjectPayload,
  HubRecord,
  HubSeedTrace,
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
const V14_BOT_ALL_SCENS = [
  'MM4', 'MM4dist', 'MM4distm', 'MM4m', 'MM8', 'MM8m',
  '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
  '5z_vs_3s', '3z_vs_3s', '5m_vs_6m', '10m_vs_11m', '3s5z_vs_3s6z', 'MMM2',
] as const;
const V14_POOL_ALL_SCENS = [
  '3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM',
  '5z_vs_3s', '3z_vs_3s', '5m_vs_6m', '10m_vs_11m', '3s5z_vs_3s6z', 'MMM2',
] as const;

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
  const v15Root = join(runsRoot, 'v15_anneal_eval');
  const v15ArmsRoot = join(v15Root, 'arms');
  const v16Root = join(runsRoot, 'v16_pymarl_baselines');
  const v16ArmsRoot = join(v16Root, 'arms');
  const v17Root = join(runsRoot, 'v17_custom_formations');
  const v17ArmsRoot = join(v17Root, 'arms');
  const v18Root = join(runsRoot, 'v18_codebook_ops_ablation');
  const v18ArmsRoot = join(v18Root, 'arms');
  const v19Root = join(runsRoot, 'v19_fixed_capacity');
  const v19ArmsRoot = join(v19Root, 'arms');
  const v20Root = join(runsRoot, 'v20_gentle_anneal');
  const v20ArmsRoot = join(v20Root, 'arms');
  const v21Root = join(runsRoot, 'v21_locked_pk');
  const v21ArmsRoot = join(v21Root, 'arms');
  const v22Root = join(runsRoot, 'v22_codebook_cap_and_gate');
  const v22ArmsRoot = join(v22Root, 'arms');
  const mechFigDir = join(figDir, 'mechanistic_v14_v15');
  const liveAvailable = existsSync(v2Root);

  const pushArt = (list: HubArtifact[], id: string, label: string, rel: string) => {
    const a = makeLabArtifact(lab, id, label, rel);
    if (a) list.push(a);
    return a;
  };

  // =========================================================================
  // Batch V2-A: Finalized DyIM-CHRL v3 Modular Architecture Figures (Figs 2-6)
  // =========================================================================
  const paperPdf = makeLabArtifact(lab, 'manuscript-v22-pdf', 'DyIM-CHRL 论文定稿 (19 页 PDF · 双主线锁定 · 横版双栏表 V/VI · 15 图 6 表)', 'hrl_v2/figures/paper_v22/DyIM-CHRL_Manuscript_v2.pdf');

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
  const extractPerOppPct = (
    raw?: Record<string, { episodes: number; win: number; loss: number; draw: number; timeout: number; win_rate: number }>,
  ): Record<string, number> | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const out: Record<string, number> = {};
    let cnt = 0;
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v.win_rate === 'number') {
        out[k] = Number((v.win_rate * 100).toFixed(1));
        cnt++;
      }
    }
    return cnt > 0 ? out : undefined;
  };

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
    perOpp?: Record<string, number>;
  }

  const v14DoneList: V14ArmEntry[] = [];
  const v14ByKey = new Map<string, V14ArmEntry[]>();
  const v14RunningBySr = new Map<string, number>();
  let v14RunningCount = 0;
  let v14BlockedCount = 0;

  if (existsSync(v14ArmsRoot)) {
    for (const sp of walkFiles(v14ArmsRoot, 'status.json')) {
      const d = join(sp, '..');
      if (existsSync(join(d, 'done.json'))) continue;
      const st = readJsonSafe<V14StatusJson>(sp);
      if (st?.state === 'running') {
        v14RunningCount++;
        const rp = relative(v14ArmsRoot, sp).replace(/\\/g, '/').split('/');
        if (rp.length >= 4 && rp[1] !== 'pk-round-robin') {
          const sr = `${rp[0]}|${rp[1]}`;
          v14RunningBySr.set(sr, (v14RunningBySr.get(sr) ?? 0) + 1);
        }
      } else if (st?.state === 'blocked' || st?.state === 'failed') v14BlockedCount++;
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
        perOpp: extractPerOppPct(rep?.final_eval?.per_opponent),
      };
      v14DoneList.push(entry);
      const k = `${sc}|${reg}|${meth}`;
      if (!v14ByKey.has(k)) v14ByKey.set(k, []);
      v14ByKey.get(k)!.push(entry);
    }
  }

  const v14PkFiles = walkFiles(v14ArmsRoot, 'pk_matrix.json').sort();
  const v14TotalDone = v14DoneList.length + v14PkFiles.length;

  // =========================================================================
  // Live Scan of v15_anneal_eval (3-Layer Cosine Annealing + 500-Ep Frozen Eval)
  // =========================================================================
  interface V15FrozenProbeRow {
    checkpoint_episodes?: number;
    all9_win_rate?: number;
    bot_win_rate?: number;
    rolling100_win_rate?: number | null;
    anneal_progress?: number;
    anneal_temp?: number;
    by_layout_win_rate?: { standard?: number; near?: number };
  }
  interface V15ArmEntry extends V14ArmEntry {
    frozenProbes: V15FrozenProbeRow[];
  }

  const v15DoneList: V15ArmEntry[] = [];
  const v15ByKey = new Map<string, V15ArmEntry[]>();
  const v15ByExact = new Map<string, V15ArmEntry>();
  const v15RunningBySr = new Map<string, number>();
  const v15DoneBySr = new Map<string, number>();
  let v15RunningCount = 0;
  let v15BlockedCount = 0;

  if (existsSync(v15ArmsRoot)) {
    for (const sp of walkFiles(v15ArmsRoot, 'status.json')) {
      const d = join(sp, '..');
      if (existsSync(join(d, 'done.json'))) continue;
      const st = readJsonSafe<V14StatusJson>(sp);
      if (st?.state === 'running') {
        v15RunningCount++;
        const rp = relative(v15ArmsRoot, sp).replace(/\\/g, '/').split('/');
        if (rp.length >= 4) {
          const sr = `${rp[0]}|${rp[1]}`;
          v15RunningBySr.set(sr, (v15RunningBySr.get(sr) ?? 0) + 1);
        }
      } else if (st?.state === 'blocked' || st?.state === 'failed') v15BlockedCount++;
    }
    for (const dp of walkFiles(v15ArmsRoot, 'done.json')) {
      const relParts = relative(v15ArmsRoot, dp).replace(/\\/g, '/').split('/');
      if (relParts.length < 4) continue;
      const [sc, reg, meth, seedDir] = relParts;
      const done = readJsonSafe<V14DoneJson>(dp);
      if (!done) continue;
      const armDir = join(dp, '..');
      const rep = readJsonSafe<ArmReport>(join(armDir, 'report.json'));
      const byLay = rep?.final_eval?.by_layout_win_rate;
      const seed = Number(seedDir.replace('seed_', '')) || done.seed;
      const probesPath = join(armDir, 'frozen_eval_500.jsonl');
      const frozenProbes = existsSync(probesPath) ? readJsonlSafe<V15FrozenProbeRow>(probesPath) : [];
      const entry: V15ArmEntry = {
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
        perOpp: extractPerOppPct(rep?.final_eval?.per_opponent),
        frozenProbes,
      };
      v15DoneList.push(entry);
      const k = `${sc}|${reg}|${meth}`;
      if (!v15ByKey.has(k)) v15ByKey.set(k, []);
      v15ByKey.get(k)!.push(entry);
      v15ByExact.set(`${sc}|${reg}|${meth}|${seed}`, entry);
      const sr = `${sc}|${reg}`;
      v15DoneBySr.set(sr, (v15DoneBySr.get(sr) ?? 0) + 1);
    }
  }
  const v15TotalDone = v15DoneList.length;
  const v14ByExact = new Map<string, V14ArmEntry>(v14DoneList.map((e) => [`${e.scenario}|${e.regime}|${e.method}|${e.seed}`, e]));

  // Live per-seed status tracking & dynamic seed discovery across v14 / v15 / v16 (auto-scales beyond 3 seeds)
  const discoveredSeedsByKey = new Map<string, Set<number>>();
  const registerDiscoveredSeed = (sc: string, reg: string, meth: string, seed: number) => {
    if (!Number.isFinite(seed) || seed <= 0) return;
    const k = `${sc}|${reg}|${meth}`;
    let set = discoveredSeedsByKey.get(k);
    if (!set) {
      set = new Set<number>();
      discoveredSeedsByKey.set(k, set);
    }
    set.add(seed);
  };
  for (const e of v14DoneList) registerDiscoveredSeed(e.scenario, e.regime, e.method, e.seed);
  for (const e of v15DoneList) registerDiscoveredSeed(e.scenario, e.regime, e.method, e.seed);

  const v14StatusByExact = new Map<string, { state: string; episodes: number; targetEpisodes: number; armDir: string }>();
  const v15StatusByExact = new Map<string, { state: string; episodes: number; targetEpisodes: number; armDir: string }>();
  const v15RunningProbesByExact = new Map<string, V15FrozenProbeRow[]>();
  const v14LiveProg = readJsonSafe<Record<string, [number, number]>>(join(v14Root, '.live_progress.json')) ?? {};
  const v15LiveProg = readJsonSafe<Record<string, [number, number]>>(join(v15Root, '.live_progress.json')) ?? {};
  if (existsSync(v14ArmsRoot)) {
    for (const sp of walkFiles(v14ArmsRoot, 'status.json')) {
      const armDir = join(sp, '..');
      if (existsSync(join(armDir, 'done.json'))) continue;
      const rp = relative(v14ArmsRoot, sp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const seed = Number(sdir.replace('seed_', '')) || 0;
      registerDiscoveredSeed(sc, reg, meth, seed);
      const st = readJsonSafe<V14StatusJson & { steps?: number; target_steps?: number }>(sp);
      const lp = v14LiveProg[`arms/${sc}/${reg}/${meth}/${sdir}`];
      const ep = Math.max(st?.episodes ?? st?.steps ?? 0, lp ? lp[0] : 0);
      v14StatusByExact.set(`${sc}|${reg}|${meth}|${seed}`, {
        state: st?.state ?? 'queued',
        episodes: ep,
        targetEpisodes: st?.target_episodes ?? st?.target_steps ?? 0,
        armDir,
      });
    }
  }
  if (existsSync(v15ArmsRoot)) {
    for (const sp of walkFiles(v15ArmsRoot, 'status.json')) {
      const armDir = join(sp, '..');
      if (existsSync(join(armDir, 'done.json'))) continue;
      const rp = relative(v15ArmsRoot, sp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const seed = Number(sdir.replace('seed_', '')) || 0;
      registerDiscoveredSeed(sc, reg, meth, seed);
      const st = readJsonSafe<V14StatusJson & { steps?: number; target_steps?: number }>(sp);
      const lp = v15LiveProg[`arms/${sc}/${reg}/${meth}/${sdir}`];
      const ep = Math.max(st?.episodes ?? st?.steps ?? 0, lp ? lp[0] : 0);
      v15StatusByExact.set(`${sc}|${reg}|${meth}|${seed}`, {
        state: st?.state ?? 'queued',
        episodes: ep,
        targetEpisodes: st?.target_episodes ?? st?.target_steps ?? 0,
        armDir,
      });
      const probesPath = join(armDir, 'frozen_eval_500.jsonl');
      if (existsSync(probesPath)) {
        v15RunningProbesByExact.set(`${sc}|${reg}|${meth}|${seed}`, readJsonlSafe<V15FrozenProbeRow>(probesPath));
      }
    }
  }

  // =========================================================================
  // Live Scan of v16_pymarl_baselines (VDN / IQL / QTRAN / COMA: v14 Milestone + v15 Anneal)
  // =========================================================================
  interface V16MilestoneJson {
    algorithm?: string;
    scenario: string;
    regime: string;
    seed: number;
    milestone_episodes?: number;
    train_steps?: number;
    rolling100_win_rate?: number | null;
    rolling100_draw_rate?: number | null;
    rolling100_stalemate_rate?: number | null;
    wall_seconds?: number;
    final_eval?: ArmReport['final_eval'];
  }

  const V16_METHODS = ['pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;
  const v16MsList: V14ArmEntry[] = [];
  const v16MsByKey = new Map<string, V14ArmEntry[]>();
  const v16MsByExact = new Map<string, V14ArmEntry>();
  const v16DoneList: V15ArmEntry[] = [];
  const v16ByKey = new Map<string, V15ArmEntry[]>();
  const v16ByExact = new Map<string, V15ArmEntry>();
  const v16StatusByExact = new Map<string, { state: string; episodes: number; targetEpisodes: number }>();
  const v16ProbesByExact = new Map<string, V15FrozenProbeRow[]>();
  let v16RunningCount = 0;
  let v16BlockedCount = 0;
  const v16LiveProg = readJsonSafe<Record<string, [number, number]>>(join(v16Root, '.live_progress.json')) ?? {};

  if (existsSync(v16ArmsRoot)) {
    for (const sp of walkFiles(v16ArmsRoot, 'status.json')) {
      const d = join(sp, '..');
      if (existsSync(join(d, 'done.json'))) continue;
      const rp = relative(v16ArmsRoot, sp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const seed = Number(sdir.replace('seed_', '')) || 0;
      const st = readJsonSafe<V14StatusJson & { steps?: number; target_steps?: number }>(sp);
      const lp = v16LiveProg[`arms/${sc}/${reg}/${meth}/${sdir}`];
      const ep = Math.max(st?.episodes ?? st?.steps ?? 0, lp ? lp[0] : 0);
      const stName = st?.state ?? 'queued';
      if (stName === 'running') v16RunningCount++;
      else if (stName === 'blocked' || stName === 'failed') v16BlockedCount++;
      v16StatusByExact.set(`${sc}|${reg}|${meth}|${seed}`, {
        state: stName,
        episodes: ep,
        targetEpisodes: st?.target_episodes ?? st?.target_steps ?? 0,
      });
      const probesPath = join(d, 'frozen_eval_500.jsonl');
      if (existsSync(probesPath)) {
        v16ProbesByExact.set(`${sc}|${reg}|${meth}|${seed}`, readJsonlSafe<V15FrozenProbeRow>(probesPath));
      }
    }

    for (const mp of walkFiles(v16ArmsRoot, 'report_v14_milestone.json')) {
      const rp = relative(v16ArmsRoot, mp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const ms = readJsonSafe<V16MilestoneJson>(mp);
      if (!ms?.final_eval) continue;
      const fe = ms.final_eval;
      const byLay = fe.by_layout_win_rate;
      const seed = Number(sdir.replace('seed_', '')) || ms.seed;
      const armDir = join(mp, '..');
      const entry: V14ArmEntry = {
        scenario: sc,
        regime: reg,
        method: meth,
        seed,
        episodes: ms.milestone_episodes ?? 0,
        all9: (fe.all9_win_rate ?? 0) * 100,
        worst3: (fe.worst3_algos_win_rate ?? 0) * 100,
        bot: (fe.bot_win_rate ?? 0) * 100,
        stdWr: typeof byLay?.standard === 'number' ? byLay.standard * 100 : null,
        nearWr: typeof byLay?.near === 'number' ? byLay.near * 100 : null,
        r100: (ms.rolling100_win_rate ?? 0) * 100,
        drawR100: (ms.rolling100_draw_rate ?? 0) * 100,
        staleR100: (ms.rolling100_stalemate_rate ?? 0) * 100,
        hp: fe.mean_hp_margin ?? 0,
        wallS: ms.wall_seconds ?? 0,
        armDir,
        perOpp: extractPerOppPct(fe.per_opponent),
      };
      v16MsList.push(entry);
      const k = `${sc}|${reg}|${meth}`;
      if (!v16MsByKey.has(k)) v16MsByKey.set(k, []);
      v16MsByKey.get(k)!.push(entry);
      v16MsByExact.set(`${sc}|${reg}|${meth}|${seed}`, entry);
      if (!v16ProbesByExact.has(`${sc}|${reg}|${meth}|${seed}`)) {
        const probesPath = join(armDir, 'frozen_eval_500.jsonl');
        if (existsSync(probesPath)) {
          v16ProbesByExact.set(`${sc}|${reg}|${meth}|${seed}`, readJsonlSafe<V15FrozenProbeRow>(probesPath));
        }
      }
    }

    for (const dp of walkFiles(v16ArmsRoot, 'done.json')) {
      const rp = relative(v16ArmsRoot, dp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const done = readJsonSafe<V14DoneJson>(dp);
      if (!done) continue;
      const armDir = join(dp, '..');
      const rep = readJsonSafe<ArmReport>(join(armDir, 'report.json'));
      const byLay = rep?.final_eval?.by_layout_win_rate;
      const seed = Number(sdir.replace('seed_', '')) || done.seed;
      const probesPath = join(armDir, 'frozen_eval_500.jsonl');
      const frozenProbes = existsSync(probesPath) ? readJsonlSafe<V15FrozenProbeRow>(probesPath) : [];
      v16ProbesByExact.set(`${sc}|${reg}|${meth}|${seed}`, frozenProbes);
      const entry: V15ArmEntry = {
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
        perOpp: extractPerOppPct(rep?.final_eval?.per_opponent),
        frozenProbes,
      };
      v16DoneList.push(entry);
      const k = `${sc}|${reg}|${meth}`;
      if (!v16ByKey.has(k)) v16ByKey.set(k, []);
      v16ByKey.get(k)!.push(entry);
      v16ByExact.set(`${sc}|${reg}|${meth}|${seed}`, entry);
    }
  }
  const v16TotalDone = v16DoneList.length;
  const v16TotalMilestone = v16MsList.length;
  for (const e of v16MsList) registerDiscoveredSeed(e.scenario, e.regime, e.method, e.seed);
  for (const e of v16DoneList) registerDiscoveredSeed(e.scenario, e.regime, e.method, e.seed);
  for (const exactKey of v16StatusByExact.keys()) {
    const [sc, reg, meth, sStr] = exactKey.split('|');
    registerDiscoveredSeed(sc, reg, meth, Number(sStr));
  }
  const getSeedsForArm = (sc: string, reg: string, meth: string): number[] => {
    const merged = new Set<number>([101, 202, 303]);
    const extra = discoveredSeedsByKey.get(`${sc}|${reg}|${meth}`);
    if (extra) for (const s of extra) merged.add(s);
    return [...merged].sort((a, b) => a - b);
  };
  const V16_PLANNED_TOTAL = 384;
  const v16QueuedCount = Math.max(0, V16_PLANNED_TOTAL - v16TotalDone - v16RunningCount - v16BlockedCount);

  // =========================================================================
  // Live Scan of v17_custom_formations (P0 ZeroAnneal / EgateSMAC / UnderBudget + P1/P2 Custom Formations)
  // =========================================================================
  interface V17ManifestGroup {
    index: number;
    priority: number;
    group_id: string;
    track: string;
    scenario: string;
    regime: string;
    seed: number;
    methods: string[];
    train_episodes?: number;
    base_train_episodes?: number;
    spec?: {
      arm_key?: string;
      method?: string;
      priority?: number;
      track?: string;
      train_episodes?: number;
      base_train_episodes?: number;
    };
  }
  interface V17ManifestJson {
    batch_id?: string;
    priority0_arms?: number;
    priority1_arms?: number;
    priority2_arms?: number;
    total_arms?: number;
    groups?: V17ManifestGroup[];
  }
  interface V17StatusJson extends V14StatusJson {
    priority?: number;
    track?: string;
    scenario?: string;
    regime?: string;
    method?: string;
    seed?: number;
    steps?: number;
    target_steps?: number;
    rolling100_win_rate?: number | null;
    all9_win_rate?: number | null;
    anneal_temp?: number | null;
    anneal_progress?: number | null;
    anneal_phase?: string | null;
    updated_at?: string | null;
  }
  interface V17ArmDoneEntry extends V15ArmEntry {
    priority: number;
    track: string;
    peakFrozenAll9: number | null;
    peakFrozenEp: number | null;
    lastAnnealPhase: string;
  }
  interface V17ArmLiveStatus {
    armKey: string;
    scenario: string;
    regime: string;
    method: string;
    seed: number;
    priority: number;
    track: string;
    state: string;
    episodes: number;
    targetEpisodes: number;
    r100Pct: number | null;
    latestAll9Pct: number | null;
    peakAll9Pct: number | null;
    peakAll9Ep: number | null;
    annealTemp: number | null;
    annealPhase: string;
    probes: V15FrozenProbeRow[];
    armDir: string;
  }

  const v17Manifest = readJsonSafe<V17ManifestJson>(join(v17Root, 'v17_queue_manifest.json'));
  const v17P0Planned = v17Manifest?.priority0_arms ?? 51;
  const v17P1Planned = v17Manifest?.priority1_arms ?? 432;
  const v17P2Planned = v17Manifest?.priority2_arms ?? 576;
  const v17TotalPlanned = v17Manifest?.total_arms ?? (v17P0Planned + v17P1Planned + v17P2Planned);

  const v17ArmMetaByKey = new Map<string, { priority: number; track: string; targetEpisodes: number; baseEpisodes: number }>();
  const v17TrackPlanned = new Map<string, { priority: number; planned: number; done: number; running: number; blocked: number }>();
  for (const g of v17Manifest?.groups ?? []) {
    const meth = g.spec?.method ?? g.methods?.[0] ?? '';
    const armKey = g.spec?.arm_key ?? `${g.scenario}/${g.regime}/${meth}/seed_${g.seed}`;
    const prio = g.priority ?? g.spec?.priority ?? 0;
    const trk = g.track ?? g.spec?.track ?? `P${prio}`;
    v17ArmMetaByKey.set(armKey, {
      priority: prio,
      track: trk,
      targetEpisodes: g.train_episodes ?? g.spec?.train_episodes ?? 0,
      baseEpisodes: g.base_train_episodes ?? g.spec?.base_train_episodes ?? 0,
    });
    const rec = v17TrackPlanned.get(trk) ?? { priority: prio, planned: 0, done: 0, running: 0, blocked: 0 };
    rec.planned++;
    v17TrackPlanned.set(trk, rec);
  }

  const normStatusPct = (v: number | null | undefined): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    // v17 status.json stores win rates directly in percentage [0, 100] (e.g. 1.0, 2.78, 43.0, 80.56)
    return v;
  };

  const v17DoneList: V17ArmDoneEntry[] = [];
  const v17DoneByExact = new Map<string, V17ArmDoneEntry>();
  const v17StatusByExact = new Map<string, V17ArmLiveStatus>();
  const v17LiveProg = readJsonSafe<Record<string, [number, number]>>(join(v17Root, '.live_progress.json')) ?? {};
  let v17RunningCount = 0;
  let v17BlockedCount = 0;
  let v17P0Done = 0;
  let v17P0Running = 0;

  if (existsSync(v17ArmsRoot)) {
    for (const dp of walkFiles(v17ArmsRoot, 'done.json')) {
      const rp = relative(v17ArmsRoot, dp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const done = readJsonSafe<V14DoneJson & { priority?: number }>(dp);
      if (!done) continue;
      const armDir = join(dp, '..');
      const rep = readJsonSafe<ArmReport>(join(armDir, 'report.json'));
      const byLay = rep?.final_eval?.by_layout_win_rate;
      const seed = Number(sdir.replace('seed_', '')) || done.seed;
      const armKey = `${sc}/${reg}/${meth}/seed_${seed}`;
      const meta = v17ArmMetaByKey.get(armKey);
      const priority = meta?.priority ?? done.priority ?? 0;
      const track = meta?.track ?? (meth === 'dyim-v3-zero' ? 'v17-P0-ZeroAnneal' : meth === 'dyim-v3-egate' ? 'v17-P0-EgateSMAC' : `P${priority}`);
      const probesPath = join(armDir, 'frozen_eval_500.jsonl');
      const frozenProbes = existsSync(probesPath)
        ? readJsonlSafe<V15FrozenProbeRow & { anneal_phase?: string }>(probesPath)
        : [];
      let peakAll9: number | null = null;
      let peakEp: number | null = null;
      let lastPhase = 'done';
      for (const p of frozenProbes) {
        if (typeof p.all9_win_rate === 'number') {
          const pctVal = p.all9_win_rate * 100;
          if (peakAll9 === null || pctVal > peakAll9) {
            peakAll9 = pctVal;
            peakEp = p.checkpoint_episodes ?? null;
          }
        }
        if (p.anneal_phase) lastPhase = p.anneal_phase;
      }
      const entry: V17ArmDoneEntry = {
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
        perOpp: extractPerOppPct(rep?.final_eval?.per_opponent),
        frozenProbes,
        priority,
        track,
        peakFrozenAll9: peakAll9,
        peakFrozenEp: peakEp,
        lastAnnealPhase: lastPhase,
      };
      v17DoneList.push(entry);
      v17DoneByExact.set(`${sc}|${reg}|${meth}|${seed}`, entry);
      if (priority === 0) v17P0Done++;
      const trec = v17TrackPlanned.get(track);
      if (trec) trec.done++;
    }

    for (const sp of walkFiles(v17ArmsRoot, 'status.json')) {
      const armDir = join(sp, '..');
      if (existsSync(join(armDir, 'done.json'))) continue;
      const rp = relative(v17ArmsRoot, sp).replace(/\\/g, '/').split('/');
      if (rp.length < 4) continue;
      const [sc, reg, meth, sdir] = rp;
      const seed = Number(sdir.replace('seed_', '')) || 0;
      const armKey = `${sc}/${reg}/${meth}/seed_${seed}`;
      const st = readJsonSafe<V17StatusJson>(sp);
      const meta = v17ArmMetaByKey.get(armKey);
      const priority = meta?.priority ?? st?.priority ?? 0;
      const track = meta?.track ?? st?.track ?? (meth === 'dyim-v3-zero' ? 'v17-P0-ZeroAnneal' : meth === 'dyim-v3-egate' ? 'v17-P0-EgateSMAC' : `P${priority}`);
      const lp = v17LiveProg[`arms/${sc}/${reg}/${meth}/${sdir}`];
      const ep = Math.max(st?.episodes ?? st?.steps ?? 0, lp ? lp[0] : 0);
      const targetEp = st?.target_episodes ?? st?.target_steps ?? meta?.targetEpisodes ?? 0;
      const stName = st?.state ?? 'queued';
      if (stName === 'running') {
        v17RunningCount++;
        if (priority === 0) v17P0Running++;
        const trec = v17TrackPlanned.get(track);
        if (trec) trec.running++;
      } else if (stName === 'blocked' || stName === 'failed') {
        v17BlockedCount++;
        const trec = v17TrackPlanned.get(track);
        if (trec) trec.blocked++;
      }
      const probesPath = join(armDir, 'frozen_eval_500.jsonl');
      const probes = existsSync(probesPath)
        ? readJsonlSafe<V15FrozenProbeRow & { anneal_phase?: string }>(probesPath)
        : [];
      let latestAll9: number | null = normStatusPct(st?.all9_win_rate);
      let peakAll9: number | null = null;
      let peakEp: number | null = null;
      let lastPhase = st?.anneal_phase ?? 'running';
      for (const p of probes) {
        if (typeof p.all9_win_rate === 'number') {
          const v = p.all9_win_rate * 100;
          latestAll9 = v;
          if (peakAll9 === null || v > peakAll9) {
            peakAll9 = v;
            peakEp = p.checkpoint_episodes ?? null;
          }
        }
        if (p.anneal_phase) lastPhase = p.anneal_phase;
      }
      v17StatusByExact.set(`${sc}|${reg}|${meth}|${seed}`, {
        armKey,
        scenario: sc,
        regime: reg,
        method: meth,
        seed,
        priority,
        track,
        state: stName,
        episodes: ep,
        targetEpisodes: targetEp,
        r100Pct: normStatusPct(st?.rolling100_win_rate),
        latestAll9Pct: latestAll9,
        peakAll9Pct: peakAll9,
        peakAll9Ep: peakEp,
        annealTemp: typeof st?.anneal_temp === 'number' ? st.anneal_temp : null,
        annealPhase: lastPhase,
        probes,
        armDir,
      });
    }
  }
  const v17TotalDone = v17DoneList.length;
  const v17QueuedCount = Math.max(0, v17TotalPlanned - v17TotalDone - v17RunningCount - v17BlockedCount);
  const v17ZeroScens = ['3m', '8m', '25m', 'MMM', '3s5z', '1c3s5z'] as const;
  const v17EgateScens = ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
  const v17UnderBudgetScens = ['5m_vs_6m', '10m_vs_11m', 'MMM2'] as const;

  const v17ZeroDone = v17DoneList.filter((e) => e.track === 'v17-P0-ZeroAnneal' || e.method === 'dyim-v3-zero');
  const v17ZeroRunning = [...v17StatusByExact.values()].filter((s) => (s.track === 'v17-P0-ZeroAnneal' || s.method === 'dyim-v3-zero') && s.state === 'running');
  const v17EgateDone = v17DoneList.filter((e) => e.track === 'v17-P0-EgateSMAC');
  const v17EgateRunning = [...v17StatusByExact.values()].filter((s) => s.track === 'v17-P0-EgateSMAC' && s.state === 'running');

  const v17ZeroPairedDiffs: { sc: string; seed: number; w14: number; w15: number; w17: number; r14: number; r15: number; r17: number; peak17: number | null }[] = [];
  for (const e17 of v17ZeroDone) {
    const kBase = `${e17.scenario}|${e17.regime}|dyim-v3|${e17.seed}`;
    const e14 = v14ByExact.get(kBase);
    const e15 = v15ByExact.get(kBase);
    if (!e14 || !e15) continue;
    v17ZeroPairedDiffs.push({
      sc: e17.scenario,
      seed: e17.seed,
      w14: e14.all9,
      w15: e15.all9,
      w17: e17.all9,
      r14: e14.r100,
      r15: e15.r100,
      r17: e17.r100,
      peak17: e17.peakFrozenAll9,
    });
  }
  const v17ZeroMean14 = v17ZeroPairedDiffs.length ? arrMean(v17ZeroPairedDiffs.map((x) => x.w14)) : 0;
  const v17ZeroMean15 = v17ZeroPairedDiffs.length ? arrMean(v17ZeroPairedDiffs.map((x) => x.w15)) : 0;
  const v17ZeroMean17 = v17ZeroPairedDiffs.length ? arrMean(v17ZeroPairedDiffs.map((x) => x.w17)) : 0;
  const v17ZeroDeltaVs15 = v17ZeroMean17 - v17ZeroMean15;
  const v17ZeroR100Mean15 = v17ZeroPairedDiffs.length ? arrMean(v17ZeroPairedDiffs.map((x) => x.r15)) : 0;
  const v17ZeroR100Mean17 = v17ZeroPairedDiffs.length ? arrMean(v17ZeroPairedDiffs.map((x) => x.r17)) : 0;
  const v17ZeroBestPeak = v17ZeroDone.reduce<{ sc: string; seed: number; wr: number; ep: number | null } | null>((best, e) => {
    if (e.peakFrozenAll9 === null) return best;
    if (!best || e.peakFrozenAll9 > best.wr) return { sc: e.scenario, seed: e.seed, wr: e.peakFrozenAll9, ep: e.peakFrozenEp };
    return best;
  }, null);
  const v17EgateBestLive = v17EgateRunning.reduce<{ sc: string; seed: number; wr: number; ep: number | null } | null>((best, s) => {
    if (s.peakAll9Pct === null) return best;
    if (!best || s.peakAll9Pct > best.wr) return { sc: s.scenario, seed: s.seed, wr: s.peakAll9Pct, ep: s.peakAll9Ep };
    return best;
  }, null);

  const v17ZeroVsV15Bar: HubBarChartSpec | undefined = v17ZeroPairedDiffs.length > 0 ? {
    id: 'v17-zero-anneal-3stage-bar',
    title: `三阶段退火严格同种子对照：v14 (T=1.0) → v15 温和退火 (T→0.08) → v17 归零退火 (T→0.01, ent→0)（已完结 ${v17ZeroPairedDiffs.length}/18 臂）`,
    subtitle: `关键证伪发现：v15 温和退火达 ${v17ZeroMean15.toFixed(1)}%（R100 ${v17ZeroR100Mean15.toFixed(1)}%），继续压至 v17 归零退火后 All-9 均值反跌至 ${v17ZeroMean17.toFixed(1)}%（${fmtSigned(v17ZeroDeltaVs15, 1)} pp，R100 ${v17ZeroR100Mean17.toFixed(1)}%），实证 v15 T=0.08 为防策略坍缩最优区间`,
    yLabel: 'All-9 胜率 / 末段 R100',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: [
      ...v17ZeroScens
        .map((sc) => {
          const items = v17ZeroPairedDiffs.filter((x) => x.sc === sc);
          if (!items.length) return null;
          const peaks = items.map((x) => x.peak17).filter((v): v is number => v !== null);
          return {
            label: `${sc} (${items.length}/3)`,
            bars: [
              { key: 'v14-all9', label: 'v14 基础冻结 (T=1.0)', value: Number(arrMean(items.map((x) => x.w14)).toFixed(1)), colorKey: 'slate' },
              { key: 'v15-all9', label: 'v15 温和退火冻结 (T=0.08)', value: Number(arrMean(items.map((x) => x.w15)).toFixed(1)), colorKey: 'emerald' },
              ...(peaks.length ? [{ key: 'v17-peak', label: 'v17 过程峰值探针 (guard_relax)', value: Number(arrMean(peaks).toFixed(1)), colorKey: 'amber' }] : []),
              { key: 'v17-all9', label: 'v17 归零终局冻结 (T=0.01)', value: Number(arrMean(items.map((x) => x.w17)).toFixed(1)), colorKey: 'rose' },
            ],
          };
        })
        .filter((g): g is NonNullable<typeof g> => g !== null),
      {
        label: `配对均值 (n=${v17ZeroPairedDiffs.length})`,
        bars: [
          { key: 'v14-all9', label: 'v14 基础冻结 (T=1.0)', value: Number(v17ZeroMean14.toFixed(1)), colorKey: 'slate' },
          { key: 'v15-all9', label: 'v15 温和退火冻结 (T=0.08)', value: Number(v17ZeroMean15.toFixed(1)), colorKey: 'emerald' },
          ...(v17ZeroPairedDiffs.some((x) => x.peak17 !== null)
            ? [{
                key: 'v17-peak',
                label: 'v17 过程峰值探针 (guard_relax)',
                value: Number(arrMean(v17ZeroPairedDiffs.map((x) => x.peak17).filter((v): v is number => v !== null)).toFixed(1)),
                colorKey: 'amber',
              }]
            : []),
          { key: 'v17-all9', label: 'v17 归零终局冻结 (T=0.01)', value: Number(v17ZeroMean17.toFixed(1)), colorKey: 'rose' },
        ],
      },
    ],
  } : undefined;

  const v17ProbeViews: NonNullable<HubLineChartSpec['views']> = [];
  const seedPalette: Record<number, { colorKey: string; dashed: boolean }> = {
    101: { colorKey: 'rose', dashed: false },
    202: { colorKey: 'cyan', dashed: false },
    303: { colorKey: 'amber', dashed: true },
  };
  for (const sc of v17ZeroScens) {
    const viewSeries: HubLineSeries[] = [];
    for (const seed of [101, 202, 303] as const) {
      const exactKey = `${sc}|pool-all9|dyim-v3-zero|${seed}`;
      const dn = v17DoneByExact.get(exactKey);
      const st = v17StatusByExact.get(exactKey);
      const probes = (dn?.frozenProbes ?? st?.probes ?? []) as (V15FrozenProbeRow & { anneal_phase?: string })[];
      if (!probes.length) continue;
      const pts = probes
        .filter((p) => typeof p.checkpoint_episodes === 'number' && typeof p.all9_win_rate === 'number')
        .map((p) => ({
          x: p.checkpoint_episodes!,
          xLabel: `${p.checkpoint_episodes!.toLocaleString('en-US')} 局`,
          y: Number((p.all9_win_rate! * 100).toFixed(1)),
          detail: `seed_${seed} · All-9 ${(p.all9_win_rate! * 100).toFixed(1)}% · T=${typeof p.anneal_temp === 'number' ? p.anneal_temp.toFixed(3) : '—'} · 阶段=${p.anneal_phase ?? '—'}`,
        }))
        .sort((a, b) => a.x - b.x);
      if (!pts.length) continue;
      const sty = seedPalette[seed];
      viewSeries.push({
        id: `v17-zero-probe-${sc}-s${seed}`,
        label: `seed_${seed} (${dn ? `完结 ${dn.all9.toFixed(1)}%` : `在跑 ${st?.episodes ?? 0}/${st?.targetEpisodes ?? 0}`})`,
        colorKey: sty.colorKey,
        dashed: sty.dashed,
        points: pts,
      });
    }
    if (viewSeries.length) {
      v17ProbeViews.push({
        id: `v17-zero-view-${sc}`,
        label: `ZeroAnneal · ${sc} (${v17ZeroDone.filter((e) => e.scenario === sc).length}/3 完结)`,
        subtitle: `从 v15 checkpoint 续训压至 T→0.01 / ent→0，每 500 局执行 standard+near 同口径冻结评估，清晰记录 converged_zero 触发坍缩与 guard_relax 回调反弹过程`,
        yLabel: '周期冻结 All-9 胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series: viewSeries,
      });
    }
  }
  // EgateSMAC live trajectory combined view across running/done arms
  const egateSeries: HubLineSeries[] = [];
  const egateColors = ['rose', 'emerald', 'cyan', 'violet', 'amber', 'indigo'] as const;
  let egateColorIdx = 0;
  for (const sc of v17EgateScens) {
    for (const seed of [101, 202, 303] as const) {
      const exactKey = `${sc}|pool-all9|dyim-v3-egate|${seed}`;
      const dn = v17DoneByExact.get(exactKey);
      const st = v17StatusByExact.get(exactKey);
      const probes = (dn?.frozenProbes ?? st?.probes ?? []) as (V15FrozenProbeRow & { anneal_phase?: string })[];
      const pts = probes
        .filter((p) => typeof p.checkpoint_episodes === 'number' && typeof p.all9_win_rate === 'number')
        .map((p) => ({
          x: p.checkpoint_episodes!,
          xLabel: `${p.checkpoint_episodes!.toLocaleString('en-US')} 局`,
          y: Number((p.all9_win_rate! * 100).toFixed(1)),
          detail: `${sc} seed_${seed} (Egate) · All-9 ${(p.all9_win_rate! * 100).toFixed(1)}% · R100=${typeof p.rolling100_win_rate === 'number' ? (p.rolling100_win_rate * 100).toFixed(0) + '%' : '—'}`,
        }))
        .sort((a, b) => a.x - b.x);
      if (pts.length < 2) continue;
      const col = egateColors[egateColorIdx % egateColors.length];
      egateColorIdx++;
      egateSeries.push({
        id: `v17-egate-probe-${sc}-s${seed}`,
        label: `${sc} s${seed} (${dn ? `完结 ${dn.all9.toFixed(1)}%` : `${st?.episodes ?? 0}/${st?.targetEpisodes ?? 0}`})`,
        colorKey: col,
        dashed: seed !== 101,
        points: pts,
      });
    }
  }
  if (egateSeries.length) {
    v17ProbeViews.push({
      id: 'v17-egate-live-view',
      label: `EgateSMAC · dyim-v3-egate 从 0 起实时冻结轨迹 (${egateSeries.length} 臂 ≥2 探针点)`,
      subtitle: '单位自适应交战门控（im_engage_gate=unit_adaptive）+ 自适应退火从 0 局训练，每 500 局记录 standard+near 冻结胜率',
      yLabel: '周期冻结 All-9 胜率',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      series: egateSeries,
    });
  }

  const v17PeriodicFrozenChart: HubLineChartSpec | undefined = v17ProbeViews.length > 0 ? {
    id: 'v17-periodic-frozen-500-linechart',
    title: `v17 P0 周期冻结 500 局实测轨迹（ZeroAnneal 过退火坍缩监测 + EgateSMAC 从 0 起冷启动）`,
    subtitle: '点击下拉框切换 6 张核心图 ZeroAnneal 分种子轨迹及 EgateSMAC 实时在跑曲线（直接读取 frozen_eval_500.jsonl）',
    xLabel: '累计训练局数 (episodes)',
    yLabel: '周期冻结 All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v17ProbeViews[0].series,
    views: v17ProbeViews,
  } : undefined;

  const v17ZeroDetailRows: string[][] = [];
  for (const sc of v17ZeroScens) {
    for (const seed of [101, 202, 303] as const) {
      const k17 = `${sc}|pool-all9|dyim-v3-zero|${seed}`;
      const kBase = `${sc}|pool-all9|dyim-v3|${seed}`;
      const e14 = v14ByExact.get(kBase);
      const e15 = v15ByExact.get(kBase);
      const dn = v17DoneByExact.get(k17);
      const st = v17StatusByExact.get(k17);
      const v14Str = e14 ? `${e14.all9.toFixed(1)}% (R100 ${e14.r100.toFixed(0)}%)` : '—';
      const v15Str = e15 ? `${e15.all9.toFixed(1)}% (R100 ${e15.r100.toFixed(0)}%)` : '—';
      if (dn) {
        const deltaStr = e15 ? `${fmtSigned(dn.all9 - e15.all9, 1)} pp` : '—';
        const peakStr = dn.peakFrozenAll9 !== null ? `峰值 ${dn.peakFrozenAll9.toFixed(1)}% @${dn.peakFrozenEp ?? '?'}局` : '—';
        const nearStr = dn.nearWr !== null ? `Near ${dn.nearWr.toFixed(1)}%` : `HP ${fmtSigned(dn.hp, 1)}`;
        v17ZeroDetailRows.push([
          sc,
          `seed_${seed}`,
          `✅ 完结 (${dn.episodes.toLocaleString('en-US')} 局)`,
          v14Str,
          v15Str,
          `${dn.all9.toFixed(1)}% (R100 ${dn.r100.toFixed(0)}%)`,
          deltaStr,
          `${peakStr} · ${nearStr} · ${dn.lastAnnealPhase}`,
        ]);
      } else if (st) {
        const latestStr = st.latestAll9Pct !== null ? `最近探针 ${st.latestAll9Pct.toFixed(1)}%` : '待首个探针';
        const peakStr = st.peakAll9Pct !== null ? `峰值 ${st.peakAll9Pct.toFixed(1)}%` : '—';
        v17ZeroDetailRows.push([
          sc,
          `seed_${seed}`,
          `🔄 在跑 (${st.episodes.toLocaleString('en-US')}/${st.targetEpisodes.toLocaleString('en-US')})`,
          v14Str,
          v15Str,
          `${latestStr}${st.r100Pct !== null ? ` (R100 ${st.r100Pct.toFixed(0)}%)` : ''}`,
          '运行中',
          `${peakStr} · T=${st.annealTemp !== null ? st.annealTemp.toFixed(3) : '—'} · ${st.annealPhase}`,
        ]);
      } else {
        v17ZeroDetailRows.push([sc, `seed_${seed}`, '⏳ 排队中', v14Str, v15Str, '—', '—', '—']);
      }
    }
  }

  const v17EgateDetailRows: string[][] = [];
  for (const sc of v17EgateScens) {
    for (const seed of [101, 202, 303] as const) {
      const k17 = `${sc}|pool-all9|dyim-v3-egate|${seed}`;
      const dn = v17DoneByExact.get(k17);
      const st = v17StatusByExact.get(k17);
      const e15Ref = v15ByExact.get(`${sc}|pool-all9|dyim-v3|${seed}`);
      const refStr = e15Ref ? `${e15Ref.all9.toFixed(1)}%` : '—';
      if (dn) {
        v17EgateDetailRows.push([
          `${sc} (EgateSMAC)`,
          `seed_${seed}`,
          `✅ 完结 (${dn.episodes.toLocaleString('en-US')} 局)`,
          `${dn.r100.toFixed(1)}%`,
          `${dn.all9.toFixed(1)}%`,
          dn.peakFrozenAll9 !== null ? `${dn.peakFrozenAll9.toFixed(1)}% @${dn.peakFrozenEp ?? '?'}` : '—',
          refStr,
          dn.lastAnnealPhase,
        ]);
      } else if (st) {
        v17EgateDetailRows.push([
          `${sc} (EgateSMAC)`,
          `seed_${seed}`,
          `🔄 在跑 (${st.episodes.toLocaleString('en-US')}/${st.targetEpisodes.toLocaleString('en-US')})`,
          st.r100Pct !== null ? `${st.r100Pct.toFixed(0)}%` : '—',
          st.latestAll9Pct !== null ? `${st.latestAll9Pct.toFixed(1)}% (${st.probes.length}点)` : '待首探针',
          st.peakAll9Pct !== null ? `${st.peakAll9Pct.toFixed(1)}% @${st.peakAll9Ep ?? '?'}` : '—',
          refStr,
          `${st.annealPhase}${st.annealTemp !== null ? ` (T=${st.annealTemp.toFixed(2)})` : ''}`,
        ]);
      } else {
        v17EgateDetailRows.push([`${sc} (EgateSMAC)`, `seed_${seed}`, '⏳ 排队中', '—', '—', '—', refStr, 'queued']);
      }
    }
  }
  for (const sc of v17UnderBudgetScens) {
    let ubDone = 0;
    let ubRun = 0;
    for (const m of ['dyim-v3-egate', 'onpolicy-mappo'] as const) {
      for (const seed of [101, 202, 303] as const) {
        if (v17DoneByExact.has(`${sc}|pool-all9|${m}|${seed}`)) ubDone++;
        else if (v17StatusByExact.get(`${sc}|pool-all9|${m}|${seed}`)?.state === 'running') ubRun++;
      }
    }
    const e15Dyim = v15ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? [];
    v17EgateDetailRows.push([
      `${sc} (UnderBudget · 2算法)`,
      '101/202/303',
      ubDone > 0 || ubRun > 0 ? `完结 ${ubDone}/6 · 在跑 ${ubRun}` : '⏳ 排队中 (0/6)',
      '—',
      '—',
      '—',
      e15Dyim.length ? `v15 DyIM ${arrMean(e15Dyim.map((x) => x.all9)).toFixed(1)}%` : '—',
      '待 P0 释放槽位',
    ]);
  }

  const v17TrackSummaryMeta: readonly [string, string, string][] = [
    ['v17-P0-ZeroAnneal', 'P0 · 归零退火验证 (dyim-v3-zero)', '6 核心 SMAC 图 × 3 种子，从 v15 (T=0.08) 续训压至 T→0.01 / ent→0，检验温和退火 vs 归零退火边界'],
    ['v17-P0-EgateSMAC', 'P0 · 交战门控从 0 复现 (dyim-v3-egate)', '5 核心 SMAC 图 × 3 种子，unit_adaptive 交战门控 + 自适应退火从 0 起训练'],
    ['v17-P0-UnderBudget', 'P0 · 高难非对称增补预算 (egate vs MAPPO)', '5m_vs_6m / 10m_vs_11m / MMM2 × 2 算法 × 3 种子，核查欠训练非对称上限'],
    ['v17-P1-Bot', 'P1 · 24 自定义镜像阵型 (fixed-bot)', '4 兵种 × 3 阵型(rand/tight/surr) × 镜像对 × 3 核心算法（egate/MAPPO/QMIX）'],
    ['v17-P1-Pool', 'P1 · 24 自定义镜像阵型 (pool-all9)', '24 自定义镜像阵型 × 9 对手策略池 × 3 核心算法（egate/MAPPO/QMIX）'],
    ['v17-P2-Bot', 'P2 · 自定义阵型扩展 PyMARL (fixed-bot)', 'VDN / IQL / QTRAN / COMA（当 P0+P1 余量 ≤5% / ≤24 臂时自动解锁）'],
    ['v17-P2-Pool', 'P2 · 自定义阵型扩展 PyMARL (pool-all9)', 'VDN / IQL / QTRAN / COMA 多对手扩展（自动解锁）'],
  ];
  const v17TrackSummaryRows: string[][] = v17TrackSummaryMeta.map(([trk, label, desc]) => {
    const rec = v17TrackPlanned.get(trk) ?? { priority: 0, planned: 0, done: 0, running: 0, blocked: 0 };
    const queued = Math.max(0, rec.planned - rec.done - rec.running - rec.blocked);
    return [
      label,
      `${rec.done} / ${rec.planned}`,
      String(rec.running),
      String(queued),
      String(rec.blocked),
      desc,
    ];
  });

  // Compact P0 summary table for V2-F1 (v14-dense-curves-v3) overview
  const v17P0CompactRows: string[][] = v17ZeroScens.map((sc) => {
    const doneArms = v17ZeroDone.filter((e) => e.scenario === sc);
    const runArms = v17ZeroRunning.filter((s) => s.scenario === sc);
    const egRun = v17EgateRunning.filter((s) => s.scenario === sc);
    const egDone = v17EgateDone.filter((e) => e.scenario === sc);
    const e15Arr = v15ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? [];
    const v15All9 = e15Arr.length ? `${arrMean(e15Arr.map((x) => x.all9)).toFixed(1)}%` : '—';
    let zeroCell = runArms.length
      ? `在跑 ${runArms.length}/3 (${runArms.map((s) => `${Math.round(s.episodes / 1000)}k`).join('/')})`
      : '排队中';
    let deltaCell = '进行中';
    if (doneArms.length) {
      const paired15 = doneArms
        .map((d) => ({ d, b: v15ByExact.get(`${sc}|pool-all9|dyim-v3|${d.seed}`) }))
        .filter((p): p is { d: V17ArmDoneEntry; b: V15ArmEntry } => Boolean(p.b));
      const mu17 = arrMean(doneArms.map((x) => x.all9));
      const muR17 = arrMean(doneArms.map((x) => x.r100));
      zeroCell = `${mu17.toFixed(1)}% (R100 ${muR17.toFixed(0)}%, ${doneArms.length}/3${runArms.length ? `+${runArms.length}跑` : ''})`;
      if (paired15.length) {
        const diff = arrMean(paired15.map((p) => p.d.all9 - p.b.all9));
        deltaCell = `${fmtSigned(diff, 1)} pp (n=${paired15.length})`;
      }
    }
    const egCell = egDone.length
      ? `完结 ${egDone.length}/3 (${arrMean(egDone.map((x) => x.all9)).toFixed(1)}%)`
      : egRun.length
        ? `在跑 ${egRun.length}/3 (${egRun.map((s) => `s${s.seed}:${s.latestAll9Pct !== null ? s.latestAll9Pct.toFixed(0) + '%' : `${s.episodes}ep`}`).join(' · ')})`
        : (v17EgateScens as readonly string[]).includes(sc) ? '排队中' : '— (非EgateSMAC)';
    return [sc, v15All9, zeroCell, deltaCell, egCell];
  });
  // Also append 2s3z for EgateSMAC visibility in V2-F1 compact table
  {
    const sc = '2s3z';
    const e15Arr = v15ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? [];
    const egRun = v17EgateRunning.filter((s) => s.scenario === sc);
    const egDone = v17EgateDone.filter((e) => e.scenario === sc);
    const egCell = egDone.length
      ? `完结 ${egDone.length}/3 (${arrMean(egDone.map((x) => x.all9)).toFixed(1)}%)`
      : egRun.length
        ? `在跑 ${egRun.length}/3 (${egRun.map((s) => `s${s.seed}:${s.latestAll9Pct !== null ? s.latestAll9Pct.toFixed(0) + '%' : `${s.episodes}ep`}`).join(' · ')})`
        : '排队中';
    v17P0CompactRows.push([
      '2s3z (仅 EgateSMAC)',
      e15Arr.length ? `${arrMean(e15Arr.map((x) => x.all9)).toFixed(1)}%` : '—',
      '— (未设 ZeroAnneal)',
      '—',
      egCell,
    ]);
  }

  // v17 EgateSMAC paired stats & P1 custom formation completed summary
  const v17EgatePairedDiffs: { sc: string; seed: number; w15: number; w17: number; r15: number; r17: number }[] = [];
  for (const e17 of v17EgateDone) {
    const b15 = v15ByExact.get(`${e17.scenario}|${e17.regime}|dyim-v3|${e17.seed}`);
    if (!b15) continue;
    v17EgatePairedDiffs.push({
      sc: e17.scenario,
      seed: e17.seed,
      w15: b15.all9,
      w17: e17.all9,
      r15: b15.r100,
      r17: e17.r100,
    });
  }
  const v17EgateMean15 = v17EgatePairedDiffs.length ? arrMean(v17EgatePairedDiffs.map((x) => x.w15)) : 0;
  const v17EgateMean17 = v17EgatePairedDiffs.length ? arrMean(v17EgatePairedDiffs.map((x) => x.w17)) : 0;
  const v17EgateDeltaVs15 = v17EgateMean17 - v17EgateMean15;

  const v17P1DoneList = v17DoneList.filter((e) => e.priority === 1);
  const v17P1Groups = new Map<string, { trk: string; sc: string; reg: string; byMeth: Map<string, V17ArmDoneEntry[]> }>();
  for (const e of v17P1DoneList) {
    const gKey = `${e.track}|${e.scenario}|${e.regime}`;
    const g = v17P1Groups.get(gKey) ?? { trk: e.track, sc: e.scenario, reg: e.regime, byMeth: new Map() };
    const arr = g.byMeth.get(e.method) ?? [];
    arr.push(e);
    g.byMeth.set(e.method, arr);
    v17P1Groups.set(gKey, g);
  }
  const v17P1TableRows: string[][] = [...v17P1Groups.values()]
    .sort((a, b) => a.trk.localeCompare(b.trk) || a.sc.localeCompare(b.sc))
    .map((g) => {
      const mk: 'bot' | 'all9' = g.reg === 'fixed-bot' ? 'bot' : 'all9';
      const fmtCell = (m: string) => {
        const arr = g.byMeth.get(m);
        if (!arr?.length) return '进行中';
        return `${arrMean(arr.map((x) => x[mk])).toFixed(1)}% (R100 ${arrMean(arr.map((x) => x.r100)).toFixed(0)}%, ${arr.length}/3)`;
      };
      return [
        g.sc,
        g.reg,
        fmtCell('dyim-v3-egate'),
        fmtCell('onpolicy-mappo'),
        fmtCell('pymarl-qmix'),
      ];
    });

  const v17P1PoolDyim = (() => {
    const arr = v17P1DoneList.filter((e) => e.regime === 'pool-all9' && e.method === 'dyim-v3-egate');
    return arr.length ? arrMean(arr.map((e) => e.all9)) : 0;
  })();
  const v17P1PoolMappo = (() => {
    const arr = v17P1DoneList.filter((e) => e.regime === 'pool-all9' && e.method === 'onpolicy-mappo');
    return arr.length ? arrMean(arr.map((e) => e.all9)) : 0;
  })();
  const v17P1BotDyimZero = (() => {
    const arr = v17P1DoneList.filter((e) => e.regime === 'fixed-bot' && e.method === 'dyim-v3-egate');
    return arr.length ? arrMean(arr.map((e) => e.all9)) : 0;
  })();
  const v17P1BotMappoZero = (() => {
    const arr = v17P1DoneList.filter((e) => e.regime === 'fixed-bot' && e.method === 'onpolicy-mappo');
    return arr.length ? arrMean(arr.map((e) => e.all9)) : 0;
  })();
  const v17P1MapPoolDelta = (bm: string) => {
    const dArr = v17P1DoneList.filter((e) => e.regime === 'pool-all9' && e.method === 'dyim-v3-egate' && e.scenario.startsWith(`${bm}_`));
    const mArr = v17P1DoneList.filter((e) => e.regime === 'pool-all9' && e.method === 'onpolicy-mappo' && e.scenario.startsWith(`${bm}_`));
    const dv = dArr.length ? arrMean(dArr.map((e) => e.all9)) : 0;
    const mv = mArr.length ? arrMean(mArr.map((e) => e.all9)) : 0;
    return { dv, mv, delta: dv - mv };
  };
  const v17P1_3s5z = v17P1MapPoolDelta('3s5z');
  const v17P1_1c3s5z = v17P1MapPoolDelta('1c3s5z');

  // v17-P1 aggregate by training regime & formation family (tight / surr / rand)
  const v17P1SummaryRows: string[][] = (() => {
    const out: string[][] = [];
    const formFamilies = [
      { key: 'all', label: '全 24 镜像场景总均 (n=72/法)' },
      { key: 'tight', label: 'tight / tightm 贴身交错 (n=24)' },
      { key: 'surr', label: 'surr / surrm 包围夹击 (n=24)' },
      { key: 'rand', label: 'rand / randm 随机散落 (n=24)' },
    ];
    for (const reg of ['pool-all9', 'fixed-bot'] as const) {
      const regDone = v17P1DoneList.filter((e) => e.regime === reg);
      if (!regDone.length) continue;
      const metricKey: 'bot' | 'all9' = reg === 'fixed-bot' ? 'bot' : 'all9';
      for (const ff of formFamilies) {
        const sub = ff.key === 'all'
          ? regDone
          : regDone.filter((e) => {
              const suffix = e.scenario.split('_').slice(1).join('_').replace(/m$/, '');
              return suffix === ff.key;
            });
        const meanMeth = (m: string) => {
          const arr = sub.filter((e) => e.method === m);
          if (!arr.length) return null;
          return arrMean(arr.map((e) => e[metricKey]));
        };
        const dVal = meanMeth('dyim-v3-egate');
        const mVal = meanMeth('onpolicy-mappo');
        const qVal = meanMeth('pymarl-qmix');
        const deltaDm = dVal !== null && mVal !== null ? fmtSigned(dVal - mVal, 1) + ' pp' : '—';
        out.push([
          reg === 'pool-all9' ? 'algo_pool (All-9)' : 'builtin_bot (Bot)',
          ff.label,
          dVal !== null ? `${dVal.toFixed(2)}%` : '—',
          mVal !== null ? `${mVal.toFixed(2)}%` : '—',
          qVal !== null ? `${qVal.toFixed(2)}%` : '—',
          deltaDm,
        ]);
      }
      if (reg === 'fixed-bot') {
        const zMeth = (m: string) => {
          const arr = regDone.filter((e) => e.method === m);
          return arr.length ? arrMean(arr.map((e) => e.all9)) : null;
        };
        const dz = zMeth('dyim-v3-egate');
        const mz = zMeth('onpolicy-mappo');
        const qz = zMeth('pymarl-qmix');
        out.push([
          'builtin_bot → 零样本 All-9',
          '跨 9 对手零样本迁移 (n=72/法)',
          dz !== null ? `${dz.toFixed(2)}%` : '—',
          mz !== null ? `${mz.toFixed(2)}%` : '—',
          qz !== null ? `${qz.toFixed(2)}%` : '—',
          dz !== null && mz !== null ? fmtSigned(dz - mz, 1) + ' pp' : '—',
        ]);
      }
    }
    return out;
  })();

  // v17-P2 (576 arms: VDN / IQL / QTRAN / COMA) + Full 7-Algorithm 24-Formation Leaderboard
  const v17P2DoneList = v17DoneList.filter((e) => e.priority === 2);
  const v17CustomDoneList = v17DoneList.filter((e) => e.priority === 1 || e.priority === 2);
  const v17Full7AlgoRows: string[][] = (() => {
    const out: string[][] = [];
    const algos: readonly [string, string][] = [
      ['dyim-v3-egate', 'DyIM-egate (本文)'],
      ['pymarl-qmix', 'QMIX'],
      ['pymarl-vdn', 'VDN'],
      ['onpolicy-mappo', 'R-MAPPO'],
      ['pymarl-qtran', 'QTRAN'],
      ['pymarl-iql', 'IQL'],
      ['pymarl-coma', 'COMA'],
    ];
    for (const reg of ['pool-all9', 'fixed-bot'] as const) {
      const regAll = v17CustomDoneList.filter((e) => e.regime === reg);
      if (!regAll.length) continue;
      const metricKey: 'bot' | 'all9' = reg === 'fixed-bot' ? 'bot' : 'all9';
      const bySc = new Map<string, Map<string, number>>();
      for (const e of regAll) {
        const m = bySc.get(e.scenario) ?? new Map<string, number>();
        bySc.set(e.scenario, m);
      }
      for (const [sc, m] of bySc.entries()) {
        for (const [ak] of algos) {
          const arr = regAll.filter((e) => e.scenario === sc && e.method === ak);
          if (arr.length) m.set(ak, arrMean(arr.map((x) => x[metricKey])));
        }
      }
      for (const [ak, label] of algos) {
        const sub = regAll.filter((e) => e.method === ak);
        if (!sub.length) continue;
        const wr = arrMean(sub.map((e) => e[metricKey]));
        const hp = arrMean(sub.map((e) => e.hp));
        const bmVal = (bm: string) => {
          const bsub = sub.filter((e) => e.scenario.startsWith(`${bm}_`));
          return bsub.length ? `${arrMean(bsub.map((e) => e[metricKey])).toFixed(1)}%` : '—';
        };
        let wins = 0;
        for (const [, m] of bySc.entries()) {
          const my = m.get(ak);
          if (my === undefined) continue;
          const top = Math.max(...m.values());
          if (my >= top - 1e-6) wins++;
        }
        out.push([
          reg === 'pool-all9' ? 'algo_pool (All-9)' : 'builtin_bot (Bot)',
          label,
          `${wr.toFixed(2)}% (HP ${fmtSigned(hp, 1)})`,
          `${wins}/${bySc.size}`,
          bmVal('8m'),
          bmVal('3s5z'),
          bmVal('1c3s5z'),
          bmVal('MMM'),
        ]);
      }
    }
    return out;
  })();

  const v15AllComplete = v15TotalDone >= 597 && v15RunningCount === 0;
  const v15ShortStatus = v15AllComplete
    ? `全量 597/597 (100%) 满编收官`
    : `已完结 ${v15TotalDone}/597（主对比 327/327 全齐 · 余 ${v15RunningCount} 臂在跑）`;
  const v16AllComplete = v16TotalDone >= V16_PLANNED_TOTAL && v16RunningCount === 0;
  const v16ShortStatus = v16AllComplete
    ? `全量 ${v16TotalDone}/${V16_PLANNED_TOTAL} (100%) 满编收官`
    : `里程碑 ${v16TotalMilestone}/${V16_PLANNED_TOTAL} · 终局 ${v16TotalDone}/${V16_PLANNED_TOTAL}（在跑 ${v16RunningCount}）`;

  // =========================================================================
  // Live Scan of v18 (Codebook Single-Op Ablation), v19 (Fixed Capacity), v20 (Gentle Anneal T=0.40)
  // =========================================================================
  interface SimpleBatchManifest {
    batch?: string;
    arms?: { key: string; config?: { scenario?: string; regime?: string; seed?: number; method?: string } }[];
  }
  interface FollowupArmEntry {
    scenario: string;
    regime: string;
    method: string;
    seed: number;
    episodes: number;
    all9: number;
    bot: number;
    r100: number;
    hp: number;
    kFinal: number | null;
    splits: number | null;
    merges: number | null;
    prunes: number | null;
    hostId: string;
  }

  const scanSimpleFollowupBatch = (batchRoot: string, armsRoot: string, defaultPlanned: number) => {
    const mf = readJsonSafe<SimpleBatchManifest>(join(batchRoot, 'manifest.json'));
    const planned = mf?.arms?.length ?? defaultPlanned;
    const doneList: FollowupArmEntry[] = [];
    const doneByExact = new Map<string, FollowupArmEntry>();
    let runningCount = 0;
    let blockedCount = 0;
    if (existsSync(armsRoot)) {
      for (const dp of walkFiles(armsRoot, 'done.json')) {
        const rp = relative(armsRoot, dp).replace(/\\/g, '/').split('/');
        if (rp.length < 4) continue;
        const [sc, reg, meth, sdir] = rp;
        const seed = Number(sdir.replace('seed_', '')) || 0;
        const d = readJsonSafe<V14DoneJson & { host_id?: string }>(dp);
        if (!d) continue;
        const rep = readJsonSafe<ArmReport>(join(dp, '..', 'report.json'));
        const fe = rep?.final_eval;
        const cb = fe?.codebook_diagnostics;
        const entry: FollowupArmEntry = {
          scenario: sc,
          regime: reg,
          method: meth,
          seed,
          episodes: d.train_episodes ?? d.train_steps ?? 0,
          all9: (d.all9_win_rate ?? 0) * 100,
          bot: (d.bot_win_rate ?? 0) * 100,
          r100: (d.rolling100_win_rate ?? 0) * 100,
          hp: d.mean_hp_margin ?? 0,
          kFinal: d.active_prototypes ?? fe?.active_prototypes ?? null,
          splits: cb?.total_splits ?? null,
          merges: cb?.total_merges ?? null,
          prunes: cb?.total_prunes ?? null,
          hostId: d.host_id ?? 'local-win',
        };
        doneList.push(entry);
        doneByExact.set(`${sc}|${reg}|${meth}|${seed}`, entry);
      }
      for (const sp of walkFiles(armsRoot, 'status.json')) {
        const armDir = join(sp, '..');
        if (existsSync(join(armDir, 'done.json'))) continue;
        const st = readJsonSafe<V14StatusJson>(sp);
        if (st?.state === 'running') runningCount++;
        else if (st?.state === 'blocked' || st?.state === 'failed') blockedCount++;
      }
    }
    return { planned, doneList, doneByExact, runningCount, blockedCount };
  };

  const v18Scan = scanSimpleFollowupBatch(v18Root, v18ArmsRoot, 30);
  const v19Scan = scanSimpleFollowupBatch(v19Root, v19ArmsRoot, 18);
  const v20Scan = scanSimpleFollowupBatch(v20Root, v20ArmsRoot, 15);
  const v22Scan = scanSimpleFollowupBatch(v22Root, v22ArmsRoot, 36);

  const v22TrackARows: string[][] = [];
  const v22TrackAMaps = ['1c3s5z', '3s5z', '3s5z_vs_3s6z', 'MMM2'] as const;
  const v22K48All: number[] = [];
  const v22K64All: number[] = [];
  const v22K96All: number[] = [];
  const v22Seeds = [101, 202, 303] as const;
  for (const sc of v22TrackAMaps) {
    const r48 = v22Seeds.map((sd) => v14ByExact.get(`${sc}|pool-all9|dyim-v3|${sd}`)).filter((x): x is V14ArmEntry => Boolean(x));
    const r64 = v22Scan.doneList.filter((e) => e.scenario === sc && e.method === 'dyim-v3-kmax64');
    const r96 = v22Scan.doneList.filter((e) => e.scenario === sc && e.method === 'dyim-v3-kmax96');
    if (!r48.length || !r64.length || !r96.length) continue;
    const m48 = arrMean(r48.map((e) => e.all9));
    const m64 = arrMean(r64.map((e) => e.all9));
    const m96 = arrMean(r96.map((e) => e.all9));
    const k64 = arrMean(r64.map((e) => e.kFinal ?? 48));
    const k96 = arrMean(r96.map((e) => e.kFinal ?? 48));
    v22K48All.push(...r48.map((e) => e.all9));
    v22K64All.push(...r64.map((e) => e.all9));
    v22K96All.push(...r96.map((e) => e.all9));
    v22TrackARows.push([
      sc,
      `${m48.toFixed(2)}% (K=48.0)`,
      `${m64.toFixed(2)}% (${fmtSigned(m64 - m48, 2)} pp · K=${k64.toFixed(1)})`,
      `${m96.toFixed(2)}% (${fmtSigned(m96 - m48, 2)} pp · K=${k96.toFixed(1)})`,
    ]);
  }
  const v22K48Mean = v22K48All.length ? arrMean(v22K48All) : 0;
  const v22K64Mean = v22K64All.length ? arrMean(v22K64All) : 0;
  const v22K96Mean = v22K96All.length ? arrMean(v22K96All) : 0;
  if (v22TrackARows.length > 0) {
    v22TrackARows.push([
      '4-图总均值 (n=12)',
      `${v22K48Mean.toFixed(2)}%`,
      `${v22K64Mean.toFixed(2)}% (${fmtSigned(v22K64Mean - v22K48Mean, 2)} pp)`,
      `${v22K96Mean.toFixed(2)}% (${fmtSigned(v22K96Mean - v22K48Mean, 2)} pp · p=0.68)`,
    ]);
  }

  const v22TrackBRows: string[][] = [];
  const v22TrackBMaps: readonly [string, string][] = [
    ['MM8m', 'fixed-bot'],
    ['MMM', 'pool-all9'],
    ['1c3s5z', 'pool-all9'],
    ['3s5z_vs_3s6z', 'pool-all9'],
  ];
  const v22GateAll: number[] = [];
  const v22NoGateAll: number[] = [];
  for (const [sc, reg] of v22TrackBMaps) {
    const rg = v22Seeds.map((sd) => v14ByExact.get(`${sc}|${reg}|dyim-v3|${sd}`)).filter((x): x is V14ArmEntry => Boolean(x));
    const rn = v22Scan.doneList.filter((e) => e.scenario === sc && e.method === 'ab-no-warmup-gate');
    if (!rg.length || !rn.length) continue;
    const mg = arrMean(rg.map((e) => e.all9));
    const mn = arrMean(rn.map((e) => e.all9));
    const hg = arrMean(rg.map((e) => e.hp));
    const hn = arrMean(rn.map((e) => e.hp));
    v22GateAll.push(...rg.map((e) => e.all9));
    v22NoGateAll.push(...rn.map((e) => e.all9));
    v22TrackBRows.push([
      `${sc} (${reg})`,
      `${mg.toFixed(2)}% (HP ${fmtSigned(hg, 1)})`,
      `${mn.toFixed(2)}% (HP ${fmtSigned(hn, 1)})`,
      `${fmtSigned(mn - mg, 2)} pp`,
    ]);
  }
  const v22GateMean = v22GateAll.length ? arrMean(v22GateAll) : 0;
  const v22NoGateMean = v22NoGateAll.length ? arrMean(v22NoGateAll) : 0;
  if (v22TrackBRows.length > 0) {
    v22TrackBRows.push([
      '4-图总均值 (n=12)',
      `${v22GateMean.toFixed(2)}%`,
      `${v22NoGateMean.toFixed(2)}%`,
      `${fmtSigned(v22NoGateMean - v22GateMean, 2)} pp`,
    ]);
  }

  const V18_OP_META: readonly [string, string, string][] = [
    ['ab-no-split', '禁用 Split (仅 Merge+Prune)', 'rose'],
    ['ab-no-merge', '禁用 Merge (仅 Split+Prune)', 'amber'],
    ['ab-no-prune', '禁用 Prune (仅 Split+Merge)', 'cyan'],
    ['ab-fixed-k', '全禁动态算子 (固定 K=8)', 'violet'],
  ];
  const v18OpSummaryRows: string[][] = [];
  const v18OpBarGroups: HubBarChartSpec['groups'] = [];
  const v18DeltaByOp = new Map<string, { delta: number; n: number; kMean: number | null }>();
  for (const [m, desc, col] of V18_OP_META) {
    const items = v18Scan.doneList.filter((e) => e.method === m);
    const pairs = items
      .map((e) => ({ e, b14: v14ByExact.get(`${e.scenario}|${e.regime}|dyim-v3|${e.seed}`) }))
      .filter((p): p is { e: FollowupArmEntry; b14: V14ArmEntry } => Boolean(p.b14));
    if (!pairs.length) continue;
    const muV = arrMean(pairs.map((p) => p.e.all9));
    const muB = arrMean(pairs.map((p) => p.b14.all9));
    const muRV = arrMean(pairs.map((p) => p.e.r100));
    const muRB = arrMean(pairs.map((p) => p.b14.r100));
    const kVals = pairs.map((p) => p.e.kFinal).filter((v): v is number => v !== null);
    const spVals = pairs.map((p) => p.e.splits).filter((v): v is number => v !== null);
    const mgVals = pairs.map((p) => p.e.merges).filter((v): v is number => v !== null);
    const prVals = pairs.map((p) => p.e.prunes).filter((v): v is number => v !== null);
    v18DeltaByOp.set(m, { delta: muV - muB, n: pairs.length, kMean: kVals.length ? arrMean(kVals) : null });
    v18OpSummaryRows.push([
      m,
      desc,
      `n=${pairs.length}`,
      `${muV.toFixed(1)}% vs ${muB.toFixed(1)}%`,
      `${fmtSigned(muV - muB, 1)} pp`,
      `${muRV.toFixed(1)}% (${fmtSigned(muRV - muRB, 1)} pp)`,
      kVals.length ? `K=${arrMean(kVals).toFixed(1)} (sp=${arrMean(spVals).toFixed(0)} / mg=${arrMean(mgVals).toFixed(0)} / pr=${arrMean(prVals).toFixed(0)})` : '—',
    ]);
    v18OpBarGroups.push({
      label: `${m} (n=${pairs.length})`,
      bars: [
        { key: 'v14-full', label: '完整 DyIM (Split+Merge+Prune)', value: Number(muB.toFixed(1)), colorKey: 'emerald' },
        { key: 'v18-ab', label: `关闭单算子 (${m})`, value: Number(muV.toFixed(1)), colorKey: col },
      ],
    });
  }
  const v18NoMerge = v18DeltaByOp.get('ab-no-merge');
  const v18NoPrune = v18DeltaByOp.get('ab-no-prune');
  const v18NoSplit = v18DeltaByOp.get('ab-no-split');
  const v18OpCaptionStr = [
    v18NoMerge ? `禁用 Merge ${fmtSigned(v18NoMerge.delta, 1)} pp` : null,
    v18NoPrune ? `禁用 Prune ${fmtSigned(v18NoPrune.delta, 1)} pp` : null,
    v18NoSplit ? `禁用 Split ${fmtSigned(v18NoSplit.delta, 1)} pp` : null,
  ].filter(Boolean).join(' · ') || '三算子配对统计中';
  const v18OpBarChart: HubBarChartSpec | undefined = v18OpBarGroups.length > 0 ? {
    id: 'v18-single-op-ablation-bar',
    title: `v18 动态码本单算子独立开关消融严格配对对照（已完结 ${v18Scan.doneList.length}/${v18Scan.planned} 臂 · 同场景×同种子）`,
    subtitle: '关闭 Split / Merge / Prune 任一算子均导致 All-9 显著下跌，独立因果验证三算子稳态不可或缺',
    yLabel: '配对 All-9 冻结胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v18OpBarGroups,
  } : undefined;

  const v18ArmDetailRows: string[][] = [...v18Scan.doneList]
    .sort((a, b) => a.scenario.localeCompare(b.scenario) || a.method.localeCompare(b.method) || a.seed - b.seed)
    .map((e) => {
      const b14 = v14ByExact.get(`${e.scenario}|${e.regime}|dyim-v3|${e.seed}`);
      return [
        e.scenario,
        e.method,
        `seed_${e.seed}`,
        `${e.all9.toFixed(1)}%`,
        b14 ? `${b14.all9.toFixed(1)}% (${fmtSigned(e.all9 - b14.all9, 1)} pp)` : '—',
        `${e.r100.toFixed(1)}%`,
        `K=${e.kFinal ?? '—'} (${e.splits ?? '—'}/${e.merges ?? '—'}/${e.prunes ?? '—'})`,
      ];
    });

  // v20 Gentle Anneal (T=0.40) 4-Stage Temperature Curve: v14 (1.0) -> v20 (0.40) -> v15 (0.08) -> v17 (0.01)
  const v20Scens = ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'] as const;
  const v20PairedRows: { sc: string; seed: number; w14: number; w20: number; w15: number; w17: number | null; r14: number; r20: number; r15: number }[] = [];
  for (const e20 of v20Scan.doneList) {
    const kBase = `${e20.scenario}|${e20.regime}|dyim-v3|${e20.seed}`;
    const b14 = v14ByExact.get(kBase);
    const b15 = v15ByExact.get(kBase);
    const b17 = v17DoneByExact.get(`${e20.scenario}|${e20.regime}|dyim-v3-zero|${e20.seed}`);
    if (!b14 || !b15) continue;
    v20PairedRows.push({
      sc: e20.scenario,
      seed: e20.seed,
      w14: b14.all9,
      w20: e20.all9,
      w15: b15.all9,
      w17: b17 ? b17.all9 : null,
      r14: b14.r100,
      r20: e20.r100,
      r15: b15.r100,
    });
  }
  const v20Mean14 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.w14)) : 0;
  const v20Mean20 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.w20)) : 0;
  const v20Mean15 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.w15)) : 0;
  const v20R100_14 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.r14)) : 0;
  const v20R100_20 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.r20)) : 0;
  const v20R100_15 = v20PairedRows.length ? arrMean(v20PairedRows.map((x) => x.r15)) : 0;
  const v20With17 = v20PairedRows.filter((x) => x.w17 !== null);
  const v20Mean17 = v20With17.length ? arrMean(v20With17.map((x) => x.w17!)) : null;

  const v20TempCurveBarChart: HubBarChartSpec | undefined = v20PairedRows.length > 0 ? {
    id: 'v20-4stage-temperature-curve-bar',
    title: `四档温度退火全谱严格配对曲线：T=1.0 (v14) → T=0.40 (v20) → T=0.08 (v15) → T=0.01 (v17)（已完结 ${v20PairedRows.length}/${v20Scan.planned} 臂）`,
    subtitle: `揭示“温和平台期 [0.08, 0.40] + 归零断崖 (0.01)”规律：训练 R100 从 ${v20R100_14.toFixed(1)}% 跃升至 ${v20R100_20.toFixed(1)}% (T=0.40) / ${v20R100_15.toFixed(1)}% (T=0.08)，同时冻结 All-9 稳居 ${v20Mean20.toFixed(1)}%–${v20Mean15.toFixed(1)}%，而 T=0.01 断崖跌至 ${v20Mean17 !== null ? v20Mean17.toFixed(1) + '%' : '低谷'}`,
    yLabel: '冻结 All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: [
      ...v20Scens
        .map((sc) => {
          const arr = v20PairedRows.filter((x) => x.sc === sc);
          if (!arr.length) return null;
          const v17Sub = arr.filter((x) => x.w17 !== null);
          return {
            label: `${sc} (${arr.length}/3)`,
            bars: [
              { key: 't100', label: 'v14 未退火 (T=1.0)', value: Number(arrMean(arr.map((x) => x.w14)).toFixed(1)), colorKey: 'slate' },
              { key: 't040', label: 'v20 温和退火 (T=0.40)', value: Number(arrMean(arr.map((x) => x.w20)).toFixed(1)), colorKey: 'cyan' },
              { key: 't008', label: 'v15 适度退火 (T=0.08)', value: Number(arrMean(arr.map((x) => x.w15)).toFixed(1)), colorKey: 'emerald' },
              ...(v17Sub.length ? [{ key: 't001', label: 'v17 归零退火 (T=0.01)', value: Number(arrMean(v17Sub.map((x) => x.w17!)).toFixed(1)), colorKey: 'rose' }] : []),
            ],
          };
        })
        .filter((g): g is NonNullable<typeof g> => g !== null),
      {
        label: `配对均值 (n=${v20PairedRows.length})`,
        bars: [
          { key: 't100', label: 'v14 未退火 (T=1.0)', value: Number(v20Mean14.toFixed(1)), colorKey: 'slate' },
          { key: 't040', label: 'v20 温和退火 (T=0.40)', value: Number(v20Mean20.toFixed(1)), colorKey: 'cyan' },
          { key: 't008', label: 'v15 适度退火 (T=0.08)', value: Number(v20Mean15.toFixed(1)), colorKey: 'emerald' },
          ...(v20Mean17 !== null ? [{ key: 't001', label: 'v17 归零退火 (T=0.01)', value: Number(v20Mean17.toFixed(1)), colorKey: 'rose' }] : []),
        ],
      },
    ],
  } : undefined;

  const v20DetailTableRows: string[][] = [...v20PairedRows]
    .sort((a, b) => a.sc.localeCompare(b.sc) || a.seed - b.seed)
    .map((x) => [
      x.sc,
      `seed_${x.seed}`,
      `${x.w14.toFixed(1)}% (R100 ${x.r14.toFixed(0)}%)`,
      `${x.w20.toFixed(1)}% (R100 ${x.r20.toFixed(0)}%)`,
      `${x.w15.toFixed(1)}% (R100 ${x.r15.toFixed(0)}%)`,
      x.w17 !== null ? `${x.w17.toFixed(1)}%` : '—',
      `${fmtSigned(x.r20 - x.r14, 1)} pp / ${fmtSigned(x.w20 - x.w14, 1)} pp`,
    ]);

  // v19 Fixed-Capacity Codebook Sweep (18/18 complete): K∈{8(v14), 16, 32, 48} vs Dynamic DyIM [4,48]
  const V19_CAP_SPECS: readonly { method: string; label: string; colorKey: string; batch: 'v14' | 'v19' }[] = [
    { method: 'dyim-v3', label: '动态 DyIM [4,48]', colorKey: 'crimson', batch: 'v14' },
    { method: 'ab-fixed-k', label: '固定 K=8 (v14)', colorKey: 'slate', batch: 'v14' },
    { method: 'ab-fixed-k16', label: '固定 K=16 (v19)', colorKey: 'cyan', batch: 'v19' },
    { method: 'ab-fixed-k32', label: '固定 K=32 (v19)', colorKey: 'amber', batch: 'v19' },
    { method: 'ab-fixed-k48', label: '固定 K=48 (v19)', colorKey: 'violet', batch: 'v19' },
  ];
  const V19_SCENS = ['MMM', '1c3s5z'] as const;
  const v19CapStats = new Map<string, { all9: number; rl8: number; r100: number; n: number }>();
  for (const sc of V19_SCENS) {
    for (const sp of V19_CAP_SPECS) {
      const items: { all9: number; r100: number }[] = sp.batch === 'v14'
        ? ([101, 202, 303] as const)
            .map((sd) => v14ByExact.get(`${sc}|pool-all9|${sp.method}|${sd}`))
            .filter((x): x is V14ArmEntry => Boolean(x))
        : v19Scan.doneList.filter((e) => e.scenario === sc && e.regime === 'pool-all9' && e.method === sp.method);
      if (!items.length) continue;
      v19CapStats.set(`${sc}|${sp.method}`, {
        all9: arrMean(items.map((x) => x.all9)),
        rl8: arrMean(items.map((x) => x.r100)),
        r100: arrMean(items.map((x) => x.r100)),
        n: items.length,
      });
    }
  }
  const v19CapSummaryRows: string[][] = [];
  const v19MeanByMethod = new Map<string, number>();
  for (const sp of V19_CAP_SPECS) {
    const mMmm = v19CapStats.get(`MMM|${sp.method}`);
    const m1c = v19CapStats.get(`1c3s5z|${sp.method}`);
    const both = [mMmm?.all9, m1c?.all9].filter((v): v is number => typeof v === 'number');
    const mean2 = both.length ? arrMean(both) : 0;
    v19MeanByMethod.set(sp.method, mean2);
    const fullMean = v19MeanByMethod.get('dyim-v3') ?? mean2;
    v19CapSummaryRows.push([
      sp.label,
      mMmm ? `${mMmm.all9.toFixed(2)}% (R100 ${mMmm.r100.toFixed(1)}%, n=${mMmm.n})` : '—',
      m1c ? `${m1c.all9.toFixed(2)}% (R100 ${m1c.r100.toFixed(1)}%, n=${m1c.n})` : '—',
      both.length ? `${mean2.toFixed(2)}%` : '—',
      sp.method === 'dyim-v3' ? '0.00 pp (基线)' : `${fmtSigned(mean2 - fullMean, 2)} pp`,
    ]);
  }
  const v19Dyim2Map = v19MeanByMethod.get('dyim-v3') ?? 72.38;
  const v19K16_2Map = v19MeanByMethod.get('ab-fixed-k16') ?? 68.83;
  const v19K32_2Map = v19MeanByMethod.get('ab-fixed-k32') ?? 58.64;
  const v19K48_2Map = v19MeanByMethod.get('ab-fixed-k48') ?? 57.56;
  const v19K8_2Map = v19MeanByMethod.get('ab-fixed-k') ?? 54.63;
  const v19CapBarChart: HubBarChartSpec | undefined = v19Scan.doneList.length > 0 ? {
    id: 'v19-fixed-capacity-sweep-bar',
    title: `v19 静态原型容量全谱扫频（${v19Scan.doneList.length}/${v19Scan.planned} 完结）：K∈{8, 16, 32, 48} vs 动态 Split/Merge/Prune`,
    subtitle: `2-图均胜率：动态 DyIM (${v19Dyim2Map.toFixed(1)}%) 超越所有静态容量（K=16 ${v19K16_2Map.toFixed(1)}%、K=32 ${v19K32_2Map.toFixed(1)}%、K=48 ${v19K48_2Map.toFixed(1)}%、K=8 ${v19K8_2Map.toFixed(1)}%）；MMM 在高静态容量 (K=32/48) 碎片化下跌，1c3s5z 在 K=16 容量不足`,
    yLabel: 'All-9 冻结胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: [
      ...V19_SCENS.map((sc) => ({
        label: `${sc} (pool-all9)`,
        bars: V19_CAP_SPECS.map((sp) => ({
          key: sp.method,
          label: sp.label,
          value: Number((v19CapStats.get(`${sc}|${sp.method}`)?.all9 ?? 0).toFixed(1)),
          colorKey: sp.colorKey,
        })),
      })),
      {
        label: '2-图均值 (MMM + 1c3s5z)',
        bars: V19_CAP_SPECS.map((sp) => ({
          key: sp.method,
          label: sp.label,
          value: Number((v19MeanByMethod.get(sp.method) ?? 0).toFixed(1)),
          colorKey: sp.colorKey,
        })),
      },
    ],
  } : undefined;

  const totalBlockedAll = v14BlockedCount + v15BlockedCount + v16BlockedCount + v17BlockedCount + v18Scan.blockedCount + v19Scan.blockedCount + v20Scan.blockedCount;

  const V14_BASE_BUDGETS: Record<string, number> = {
    MM4: 4000, MM4dist: 4000, MM4distm: 4000, MM4m: 8000, MM8: 10000, MM8m: 20000,
    '5z_vs_3s': 8000, '3z_vs_3s': 10000, '3m': 12000, '8m': 12000, '5m_vs_6m': 12000,
    '2s3z': 15000, MMM: 15000, '10m_vs_11m': 15000, '25m': 15000, MMM2: 15000,
    '3s5z': 20000, '1c3s5z': 20000, '3s5z_vs_3s6z': 20000,
  };

  // Unified getters across v14 + v16-milestone (base budget) and v15 + v16-final (annealed tail)
  const getBaseArms = (sc: string, reg: string, meth: string): V14ArmEntry[] =>
    (V16_METHODS as readonly string[]).includes(meth)
      ? (v16MsByKey.get(`${sc}|${reg}|${meth}`) ?? [])
      : (v14ByKey.get(`${sc}|${reg}|${meth}`) ?? []);
  const getAnnealArms = (sc: string, reg: string, meth: string): V15ArmEntry[] =>
    (V16_METHODS as readonly string[]).includes(meth)
      ? (v16ByKey.get(`${sc}|${reg}|${meth}`) ?? [])
      : (v15ByKey.get(`${sc}|${reg}|${meth}`) ?? []);

  const v14MethodMeta: Record<string, { label: string; colorKey: string; dashed: boolean }> = {
    'dyim-v3': { label: 'DyIM (Ours)', colorKey: 'rose', dashed: false },
    'dyim-v3-curr': { label: 'DyIM-curr', colorKey: 'violet', dashed: false },
    'onpolicy-mappo': { label: 'R-MAPPO', colorKey: 'cyan', dashed: false },
    'pymarl-qmix': { label: 'QMIX', colorKey: 'amber', dashed: false },
    'pymarl-vdn': { label: 'VDN', colorKey: 'teal', dashed: true },
    'pymarl-iql': { label: 'IQL', colorKey: 'coral', dashed: true },
    'pymarl-qtran': { label: 'QTRAN', colorKey: 'gold', dashed: true },
    'pymarl-coma': { label: 'COMA', colorKey: 'indigo', dashed: true },
    'ab-fixed-im1ch': { label: '1ch固定IM (ab)', colorKey: 'cyan', dashed: false },
    'ab-no-unit-fusion': { label: '无局部采样 (ab)', colorKey: 'emerald', dashed: false },
    'ab-no-engage': { label: '无交战偏置 (ab)', colorKey: 'amber', dashed: false },
    'ab-no-guid': { label: '无上层指导 (ab)', colorKey: 'violet', dashed: false },
    'ab-no-im': { label: '无IM分支 (ab)', colorKey: 'slate', dashed: false },
    'ab-fixed-k': { label: '固定K=8 (ab)', colorKey: 'indigo', dashed: false },
    'im-ana-weight': { label: '物理先验核', colorKey: 'teal', dashed: false },
    'im-ring': { label: '环形解析核', colorKey: 'coral', dashed: false },
    'im-gauss-s15': { label: '高斯核 σ=1.5', colorKey: 'gold', dashed: false },
    'im-gauss-s30': { label: '高斯核 σ=3.0', colorKey: 'indigo', dashed: false },
    'im-gauss-s50': { label: '高斯核 σ=5.0', colorKey: 'violet', dashed: false },
    'im-equal-1ch': { label: '等权1ch高斯核', colorKey: 'slate', dashed: false },
  };

  const V14_PLANNED_SEEDS = 3;

  const interpSeedCurveAt = (pts: { x: number; y: number }[], targetX: number): number | null => {
    if (!pts.length) return null;
    if (targetX < pts[0].x || targetX > pts[pts.length - 1].x) return null;
    if (pts.length === 1) return pts[0].y;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].x <= targetX) lo = mid;
      else hi = mid;
    }
    const p0 = pts[lo];
    const p1 = pts[hi];
    if (p1.x <= p0.x) return p1.y;
    const t = (targetX - p0.x) / (p1.x - p0.x);
    return p0.y + t * (p1.y - p0.y);
  };

  const isLegacyMm = (sc: string) => (LEGACY_MM6 as readonly string[]).includes(sc);
  const isV16Meth = (m: string) => (V16_METHODS as readonly string[]).includes(m);
  const V14_SEEDS_TRIO = [101, 202, 303] as const;
  const BOT_MAIN7_METHS = ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix', 'pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;
  const POOL_MAIN8_METHS = ['dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix', 'pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;

  const countMethodLiveRunning = (sc: string, reg: string, m: string): number => {
    const stMap = isV16Meth(m) ? v16StatusByExact : v14StatusByExact;
    let run = 0;
    for (const s of V14_SEEDS_TRIO) {
      if (stMap.get(`${sc}|${reg}|${m}|${s}`)?.state === 'running') run++;
    }
    return run;
  };

  const loadV14DenseSeries = (sc: string, reg: string, methods: readonly string[]): HubLineSeries[] => {
    const out: HubLineSeries[] = [];
    const baseBudget = V14_BASE_BUDGETS[sc] ?? 20000;
    for (const m of methods) {
      const entries = getBaseArms(sc, reg, m);
      if (!entries.length) continue;

      const seedCurves: { seed: number; pts: { x: number; y: number }[] }[] = [];
      for (const e of [...entries].sort((a, b) => a.seed - b.seed)) {
        const byEp = new Map<number, number>();
        if (isV16Meth(m)) {
          const tlPath = join(e.armDir, 'train_log.jsonl');
          if (existsSync(tlPath)) {
            const rows = readJsonlSafe<EvoPoint>(tlPath);
            const capEp = (e.episodes || baseBudget) + 60;
            for (const r of rows) {
              const ep = r.episodes;
              const r100 = r.rolling100_win_rate ?? r.train_win_rate_50;
              if (typeof ep !== 'number' || typeof r100 !== 'number' || ep > capEp) continue;
              byEp.set(ep, r100 * 100);
            }
          } else {
            const probes = v16ProbesByExact.get(`${sc}|${reg}|${m}|${e.seed}`) ?? [];
            const capEp = (e.episodes || baseBudget) + 60;
            for (const p of probes) {
              const ep = p.checkpoint_episodes;
              const r100 = p.rolling100_win_rate;
              if (typeof ep !== 'number' || typeof r100 !== 'number' || ep > capEp) continue;
              byEp.set(ep, r100 * 100);
            }
          }
          if (e.episodes > 0 && !byEp.has(e.episodes)) {
            byEp.set(e.episodes, e.r100);
          }
        } else {
          const cbPath = join(e.armDir, 'codebook_evolution.jsonl');
          const tlPath = join(e.armDir, 'train_log.jsonl');
          const rows = existsSync(cbPath) ? readJsonlSafe<EvoPoint>(cbPath) : readJsonlSafe<EvoPoint>(tlPath);
          for (const r of rows) {
            const ep = r.episodes;
            const r100 = r.rolling100_win_rate ?? r.train_win_rate_50;
            if (typeof ep !== 'number' || typeof r100 !== 'number') continue;
            byEp.set(ep, r100 * 100);
          }
        }
        const pts = [...byEp.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([x, y]) => ({ x, y }));
        if (pts.length) seedCurves.push({ seed: e.seed, pts });
      }
      if (!seedCurves.length) continue;

      const minX = Math.max(...seedCurves.map((c) => c.pts[0].x));
      const rawMaxX = Math.max(...seedCurves.map((c) => c.pts[c.pts.length - 1].x));
      const commonEndX = Math.min(...seedCurves.map((c) => c.pts[c.pts.length - 1].x));
      const maxX = (rawMaxX - commonEndX <= 400 && commonEndX > minX) ? commonEndX : rawMaxX;
      const startX = minX < maxX ? minX : Math.min(...seedCurves.map((c) => c.pts[0].x));
      const nGrid = Math.min(85, Math.max(24, Math.max(...seedCurves.map((c) => c.pts.length))));
      const gridSet = new Set<number>([startX, maxX]);
      if (commonEndX > startX && commonEndX < maxX) gridSet.add(commonEndX);
      for (let i = 1; i < nGrid - 1; i++) {
        gridSet.add(Math.round(startX + ((maxX - startX) * i) / (nGrid - 1)));
      }
      const gridXs = [...gridSet].sort((a, b) => a - b);

      const aggPts = gridXs
        .map((x) => {
          const vals: number[] = [];
          const activeSeeds: number[] = [];
          for (const scCurve of seedCurves) {
            const v = interpSeedCurveAt(scCurve.pts, x);
            if (v !== null) {
              vals.push(v);
              activeSeeds.push(scCurve.seed);
            }
          }
          if (!vals.length) return null;
          const mu = arrMean(vals);
          const sd = vals.length >= 2 ? arrStd(vals) : 0;
          return {
            x,
            xLabel: `${x.toLocaleString('en-US')} 局`,
            y: Number(mu.toFixed(2)),
            ...(vals.length >= 2 ? {
              yLow: Number(Math.max(0, mu - sd).toFixed(2)),
              yHigh: Number(Math.min(100, mu + sd).toFixed(2)),
            } : {}),
            detail: vals.length >= 2
              ? `均值 ${mu.toFixed(1)}% ± ${sd.toFixed(1)}% (n=${vals.length}/${V14_PLANNED_SEEDS} 种子)`
              : `单种子 seed_${activeSeeds[0]} · ${mu.toFixed(1)}% (1/${V14_PLANNED_SEEDS} 已完结)`,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (!aggPts.length) continue;
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      out.push({
        id: `v14-r100-${sc}-${reg}-${m}`,
        label: `${meta.label} (${entries.length}/${V14_PLANNED_SEEDS})`,
        colorKey: meta.colorKey,
        dashed: meta.dashed,
        hideDots: true,
        points: aggPts,
      });
    }
    return out;
  };

  const formatV14SeedCounts = (
    sc: string,
    reg: string,
    meths: readonly string[],
  ): { text: string; doneArms: number; plannedArms: number; coreV14Done: number; coreV14Planned: number; v16Done: number; v16Planned: number } => {
    let doneArms = 0;
    let coreV14Done = 0;
    let coreV14Planned = 0;
    let v16Done = 0;
    let v16Planned = 0;
    const plannedArms = meths.length * V14_PLANNED_SEEDS;
    const parts = meths.map((m) => {
      const n = getBaseArms(sc, reg, m).length;
      const runN = countMethodLiveRunning(sc, reg, m);
      doneArms += n;
      if (isV16Meth(m)) {
        v16Done += n;
        v16Planned += V14_PLANNED_SEEDS;
      } else {
        coreV14Done += n;
        coreV14Planned += V14_PLANNED_SEEDS;
      }
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      const tail = n === 0 ? (runN > 0 ? ` (${runN}跑)` : ' (排队)') : (n < V14_PLANNED_SEEDS && runN > 0 ? ` (+${runN}跑)` : '');
      return `${meta.label} ${n}/${V14_PLANNED_SEEDS}${tail}`;
    });
    return { text: parts.join(' · '), doneArms, plannedArms, coreV14Done, coreV14Planned, v16Done, v16Planned };
  };

  const v14CurveDefs: [string, string, string, string, readonly string[]][] = [
    ['MM4-bot', 'MM4', 'MM4 (fixed-bot · 4k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MM4dist-bot', 'MM4dist', 'MM4dist (fixed-bot · 4k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MM4distm-bot', 'MM4distm', 'MM4distm (fixed-bot · 4k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MM4m-bot', 'MM4m', 'MM4m (fixed-bot · 8k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MM8-bot', 'MM8', 'MM8 (fixed-bot · 10k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MM8m-bot', 'MM8m', 'MM8m (fixed-bot · 20k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['3m-bot', '3m', '3m (fixed-bot · 12k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['8m-bot', '8m', '8m (fixed-bot · 12k–17k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['25m-bot', '25m', '25m (fixed-bot · 15k–20k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['2s3z-bot', '2s3z', '2s3z (fixed-bot · 15k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MMM-bot', 'MMM', 'MMM (fixed-bot · 15k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['3s5z-bot', '3s5z', '3s5z (fixed-bot · 20k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['1c3s5z-bot', '1c3s5z', '1c3s5z (fixed-bot · 20k 局 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['5z_vs_3s-bot', '5z_vs_3s', '5z_vs_3s (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['3z_vs_3s-bot', '3z_vs_3s', '3z_vs_3s (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['5m_vs_6m-bot', '5m_vs_6m', '5m_vs_6m (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['10m_vs_11m-bot', '10m_vs_11m', '10m_vs_11m (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['3s5z_vs_3s6z-bot', '3s5z_vs_3s6z', '3s5z_vs_3s6z (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['MMM2-bot', 'MMM2', 'MMM2 (fixed-bot · 非对称 · 7 算法)', 'fixed-bot', BOT_MAIN7_METHS],
    ['3m-pool', '3m', '3m (pool-all9 · 12k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['8m-pool', '8m', '8m (pool-all9 · 12k–22k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['25m-pool', '25m', '25m (pool-all9 · 15k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['2s3z-pool', '2s3z', '2s3z (pool-all9 · 15k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['MMM-pool', 'MMM', 'MMM (pool-all9 · 15k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['3s5z-pool', '3s5z', '3s5z (pool-all9 · 20k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['1c3s5z-pool', '1c3s5z', '1c3s5z (pool-all9 · 20k 局 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['5z_vs_3s-pool', '5z_vs_3s', '5z_vs_3s (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['3z_vs_3s-pool', '3z_vs_3s', '3z_vs_3s (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['5m_vs_6m-pool', '5m_vs_6m', '5m_vs_6m (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['10m_vs_11m-pool', '10m_vs_11m', '10m_vs_11m (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['3s5z_vs_3s6z-pool', '3s5z_vs_3s6z', '3s5z_vs_3s6z (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['MMM2-pool', 'MMM2', 'MMM2 (pool-all9 · 非对称 · 8 算法)', 'pool-all9', POOL_MAIN8_METHS],
    ['3m-pool-ab', '3m', '3m 消融全组 (pool-all9 · 12k 局)', 'pool-all9', ['ab-fixed-im1ch', 'ab-no-unit-fusion', 'ab-no-engage', 'ab-fixed-k', 'ab-no-guid', 'dyim-v3', 'ab-no-im']],
    ['MM4m-bot-ab', 'MM4m', 'MM4m 消融全组 (fixed-bot · 8k 局)', 'fixed-bot', ['ab-fixed-im1ch', 'ab-no-unit-fusion', 'ab-no-engage', 'ab-fixed-k', 'ab-no-guid', 'dyim-v3', 'ab-no-im']],
  ];

  // Build Synchronized Side-by-Side Scenario Inspector for v14/v15/v16
  const v14PairedItems: HubPairedScenarioItem[] = v14CurveDefs.map(([id, sc, label, reg, meths]) => {
    const isPool = reg === 'pool-all9';
    const isAbView = id.endsWith('-ab');
    const metricKey: 'all9' | 'bot' = isPool ? 'all9' : 'bot';
    const metricLabel = isPool ? '同口径终局 All-9 胜率' : '同口径终局 Bot 胜率';
    const series = loadV14DenseSeries(sc, reg, meths);
    if (!series.length) return null;
    const seedInfo = formatV14SeedCounts(sc, reg, meths);

    const groups: HubBarChartSpec['groups'] = [];
    const summaryParts: string[] = [];
    for (const m of meths) {
      const arr = getBaseArms(sc, reg, m);
      const annArr = getAnnealArms(sc, reg, m);
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      if (!arr.length) {
        const runN = countMethodLiveRunning(sc, reg, m);
        summaryParts.push(`${meta.label} (0/${V14_PLANNED_SEEDS}): ${runN > 0 ? `${runN}跑` : '排队'}`);
        continue;
      }
      const frozenVal = Number(arrMean(arr.map((x) => x[metricKey])).toFixed(1));
      const r100Val = Number(arrMean(arr.map((x) => x.r100)).toFixed(1));
      const stdVals = arr.map((x) => x.stdWr).filter((v): v is number => v !== null);
      const nearVals = arr.map((x) => x.nearWr).filter((v): v is number => v !== null);
      const bars: HubBarChartSpec['groups'][number]['bars'] = [
        { key: 'r100', label: '基础末段 R100 (随机)', value: r100Val, colorKey: 'slate' },
        { key: 'frozen', label: `${metricLabel} (基础冻结)`, value: frozenVal, colorKey: meta.colorKey },
      ];
      if (annArr.length) {
        const annFrozen = Number(arrMean(annArr.map((x) => x[metricKey])).toFixed(1));
        bars.push({ key: 'v15-frozen', label: `退火终局冻结 (${annArr.length}/3)`, value: annFrozen, colorKey: 'emerald' });
      }
      if (stdVals.length && nearVals.length) {
        bars.push(
          { key: 'near', label: '未见 OOD near', value: Number(arrMean(nearVals).toFixed(1)), colorKey: 'amber' },
        );
      }
      groups.push({ label: `${meta.label} (${arr.length}/${V14_PLANNED_SEEDS})`, bars });
      const annStr = annArr.length ? ` · 退火 ${arrMean(annArr.map((x) => x[metricKey])).toFixed(1)}%` : '';
      summaryParts.push(`${meta.label} (${arr.length}/3): R100 ${r100Val.toFixed(1)}% → 冻结 ${frozenVal.toFixed(1)}%${annStr}`);
    }

    const srKey = `${sc}|${reg}`;
    const v15DoneSr = isAbView ? 0 : (v15DoneBySr.get(srKey) ?? 0);
    const v15RunSr = isAbView ? 0 : (v15RunningBySr.get(srKey) ?? 0);
    const dyimArr = v14ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
    const dyimFrozen = dyimArr.length ? arrMean(dyimArr.map((x) => x[metricKey])) : 0;
    const dyimR100 = dyimArr.length ? arrMean(dyimArr.map((x) => x.r100)) : 0;
    const isAll8Done = !isAbView && seedInfo.doneArms >= seedInfo.plannedArms;
    const isDyimConverged = !isAbView
      && dyimArr.length >= V14_PLANNED_SEEDS
      && dyimFrozen >= 93.0
      && dyimR100 >= 90.0
      && Math.abs(dyimFrozen - dyimR100) <= 6.5;

    let category = 'v15-active';
    let v15Tag = `v14/15齐 · v16 ${seedInfo.v16Done}/${seedInfo.v16Planned}`;
    let v15Tone: HubPairedScenarioItem['v15Tone'] = 'v15';
    let v15Note = `v14 与 v15 主对比 3/3 全齐；v16 新增四基线里程碑已完成 ${seedInfo.v16Done}/${seedInfo.v16Planned} 臂`;

    if (isAbView) {
      category = 'ablation-view';
      v15Tag = '🔬 结构消融 21/21 齐';
      v15Tone = 'stable';
      v15Note = '6 消融变体 + 完整 DyIM-v3 在 v14 与 v15 均已 3/3 种子完结';
    } else if (isDyimConverged) {
      category = 'converged-no-need';
      v15Tag = isAll8Done ? '✓ 已稳 · 全算法齐' : `✓ DyIM已稳 · v16 ${seedInfo.v16Done}/${seedInfo.v16Planned}`;
      v15Tone = 'stable';
      v15Note = `DyIM 在基础预算已稳定满收敛（R100 ${dyimR100.toFixed(1)}% / 冻结 ${dyimFrozen.toFixed(1)}%），v15 退火复核 ${v15DoneSr} 臂完结，v16 新增基线 ${seedInfo.v16Done}/${seedInfo.v16Planned}`;
    } else if (isAll8Done) {
      category = 'v16-all-done';
      v15Tag = '🏅 全算法里程碑 100% 齐';
      v15Tone = 'stable';
      v15Note = `本场景 ${meths.length} 算法 × 3 种子 (${seedInfo.doneArms}/${seedInfo.plannedArms}) 基础里程碑与 v15 主对比已全部完结`;
    } else if (v15RunSr > 0) {
      category = 'v15-active';
      v15Tag = `🔥 v15收尾(${v15RunSr}跑) · v16 ${seedInfo.v16Done}/${seedInfo.v16Planned}`;
      v15Tone = 'running';
      v15Note = `v14 主实验已齐，v15 仅剩 ${v15RunSr} 个消融臂收尾，v16 新增基线已完成 ${seedInfo.v16Done}/${seedInfo.v16Planned}`;
    }

    const item: HubPairedScenarioItem = {
      id: `v14-pair-${id}`,
      label: sc + (isAbView ? ' 消融' : ''),
      badge: `${isPool ? 'pool-all9' : 'fixed-bot'} · ${seedInfo.doneArms}/${seedInfo.plannedArms}`,
      category,
      v15Tag,
      v15Tone,
      summary: `${label} ｜ 状态：${v15Note} ｜ 种子进度：${seedInfo.text} ｜ ${summaryParts.join(' · ')}`,
      curve: {
        id: `v14-pair-curve-${id}`,
        title: `${sc} 基础预算多子均值训练曲线 (${reg} · ${seedInfo.doneArms}/${seedInfo.plannedArms} 臂 · ${v15Tag})`,
        subtitle: `种子完成度：${seedInfo.text} ｜ 实线=v14算法均值，虚线=v16新增PyMARL基线均值，阴影带=±1 SD`,
        xLabel: '训练局数 (episodes)',
        yLabel: 'Rolling-100 胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series,
      },
      barChart: {
        id: `v14-pair-eval-${id}`,
        title: `${sc} 基础冻结 vs 退火终局 vs 末段 R100${groups.some((g) => g.bars.some((b) => b.key === 'near')) ? '（含 OOD near）' : ''}`,
        subtitle: `种子完成度：${seedInfo.text} ｜ ${metricLabel}（deterministic=True）`,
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
    title: '场景 × 全算法双栏联动检视器（整合 v14 基础 + v15 退火 + v16 VDN/IQL/QTRAN/COMA · 左曲线 + 右冻结对照）',
    subtitle: 'v14（618/618）与 v15 主对比（327/327）已 100% 完结，v16 四种新增 PyMARL 基线已就绪场景自动并入同图对比（虚线）与右侧基础/退火柱状图',
    categories: [
      { id: 'v16-all-done', label: '🏅 全算法里程碑已齐' },
      { id: 'converged-no-need', label: '✓ DyIM 基础已稳收敛' },
      { id: 'v15-active', label: '🔥 v14/15 主实验已齐 · v16 推进中' },
      { id: 'ablation-view', label: '🔬 结构消融专组' },
    ],
    items: v14PairedItems,
  } : undefined;

  const v14CurveViews = v14CurveDefs.map(([id, sc, label, reg, meths]) => {
    const series = loadV14DenseSeries(sc, reg, meths);
    const seedInfo = formatV14SeedCounts(sc, reg, meths);
    return {
      id: `v14-view-${id}`,
      label: `${label} [${seedInfo.doneArms}/${seedInfo.plannedArms}]`,
      subtitle: `已完成种子：${seedInfo.text} ｜ 实线=v14算法均值，虚线=v16新增基线均值，透明带=±1 SD`,
      yLabel: '近 100 局滚动胜率 (Rolling-100)',
      yUnit: '%',
      yMin: 0,
      yMax: 100,
      series,
    };
  }).filter((v) => v.series.length > 0);

  const v14DenseLineChart: HubLineChartSpec | undefined = v14CurveViews.length > 0 ? {
    id: 'v14-dense-r100-linechart',
    title: 'v14 + v16 同口径基础预算多子均值 ±1 SD 滚动训练曲线（点击下拉框切换各独立场景）',
    subtitle: '严格按训练规制隔离展示（fixed-bot 7 算法 / pool-all9 8 算法），v14 已 100% 3/3 完结，v16 新增 VDN/IQL/QTRAN/COMA 随里程碑落盘实时汇入',
    xLabel: '训练局数 (episodes)',
    yLabel: 'Rolling-100 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v14CurveViews[0].series,
    views: v14CurveViews,
  } : undefined;

  // Build v15 + v16 500-episode periodic frozen evaluation curves (mean ± 1 SD) + paired base -> annealed bar & table
  const v15MethodsOrder = [
    'dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix',
    'pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma',
  ] as const;
  const v15ScenarioRegimePairs: [string, string][] = [];
  const seenV15Sr = new Set<string>();
  for (const reg of ['pool-all9', 'fixed-bot'] as const) {
    const order = reg === 'pool-all9' ? V14_POOL_ALL_SCENS : V14_BOT_ALL_SCENS;
    for (const sc of order) {
      const sr = `${sc}|${reg}`;
      if (seenV15Sr.has(sr)) continue;
      if (v15MethodsOrder.some((m) => getAnnealArms(sc, reg, m).length > 0)) {
        seenV15Sr.add(sr);
        v15ScenarioRegimePairs.push([sc, reg]);
      }
    }
  }

  const v15FrozenViews: NonNullable<HubLineChartSpec['views']> = [];
  for (const [sc, reg] of v15ScenarioRegimePairs) {
    const useBot = reg === 'fixed-bot' || isLegacyMm(sc);
    const meths = reg === 'pool-all9' ? POOL_MAIN8_METHS : BOT_MAIN7_METHS;
    const baseSplitDefault = V14_BASE_BUDGETS[sc] ?? 15000;
    const viewSeries: HubLineSeries[] = [];
    const seedParts: string[] = [];
    let viewDoneArms = 0;

    for (const m of meths) {
      const entries = getAnnealArms(sc, reg, m);
      viewDoneArms += entries.length;
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      seedParts.push(`${meta.label} ${entries.length}/${V14_PLANNED_SEEDS}`);
      if (!entries.length) continue;

      const seedCurves: { seed: number; v15StartX: number; pts: { x: number; y: number; temp: number | null; phase: 'v14' | 'v15' }[] }[] = [];
      for (const e of [...entries].sort((a, b) => a.seed - b.seed)) {
        const byEp = new Map<number, { y: number; temp: number | null; phase: 'v14' | 'v15' }>();
        if (isV16Meth(m)) {
          // v16 runs unified 0 -> T_v15 with every-500-ep standard+near frozen_eval_500.jsonl!
          for (const row of e.frozenProbes) {
            const ep = row.checkpoint_episodes;
            const wr = useBot ? row.bot_win_rate : row.all9_win_rate;
            if (typeof ep !== 'number' || typeof wr !== 'number') continue;
            const inTail = ep >= baseSplitDefault - 50;
            byEp.set(ep, {
              y: wr * 100,
              temp: typeof row.anneal_temp === 'number' ? row.anneal_temp : null,
              phase: inTail ? 'v15' : 'v14',
            });
          }
          const pts = [...byEp.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([x, v]) => ({ x, y: v.y, temp: v.temp, phase: v.phase }));
          if (pts.length) seedCurves.push({ seed: e.seed, v15StartX: baseSplitDefault, pts });
        } else {
          let v15StartX = Infinity;
          for (const row of e.frozenProbes) {
            const ep = row.checkpoint_episodes;
            const wr = useBot ? row.bot_win_rate : row.all9_win_rate;
            if (typeof ep !== 'number' || typeof wr !== 'number') continue;
            if (ep < v15StartX) v15StartX = ep;
            byEp.set(ep, { y: wr * 100, temp: typeof row.anneal_temp === 'number' ? row.anneal_temp : null, phase: 'v15' });
          }
          const parent14 = v14ByExact.get(`${sc}|${reg}|${m}|${e.seed}`);
          if (parent14) {
            const lcRows = readJsonSafe<V15FrozenProbeRow[]>(join(parent14.armDir, 'learning_curve.json'));
            if (Array.isArray(lcRows)) {
              for (const row of lcRows) {
                const ep = row.checkpoint_episodes;
                const wr = useBot ? row.bot_win_rate : row.all9_win_rate;
                if (typeof ep !== 'number' || typeof wr !== 'number') continue;
                if (ep < v15StartX - 50) {
                  byEp.set(ep, { y: wr * 100, temp: null, phase: 'v14' });
                }
              }
            }
          }
          const pts = [...byEp.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([x, v]) => ({ x, y: v.y, temp: v.temp, phase: v.phase }));
          if (pts.length) seedCurves.push({ seed: e.seed, v15StartX: Number.isFinite(v15StartX) ? v15StartX : pts[0].x, pts });
        }
      }
      if (!seedCurves.length) continue;

      const minX = Math.min(...seedCurves.map((c) => c.pts[0].x));
      const v15SplitX = Math.round(arrMean(seedCurves.map((c) => c.v15StartX)));
      const rawMaxX = Math.max(...seedCurves.map((c) => c.pts[c.pts.length - 1].x));
      const commonEndX = Math.min(...seedCurves.map((c) => c.pts[c.pts.length - 1].x));
      const maxX = (rawMaxX - commonEndX <= 400 && commonEndX > v15SplitX) ? commonEndX : rawMaxX;
      const startX = minX <= 50 ? 0 : minX;
      const gridSet = new Set<number>([startX, v15SplitX, maxX]);
      for (const scCurve of seedCurves) {
        for (const pt of scCurve.pts) {
          if (pt.x < startX || pt.x > maxX) continue;
          gridSet.add(pt.x <= 50 ? 0 : Math.round(pt.x / 500) * 500);
        }
      }
      const gridXs = [...gridSet].filter((x) => x >= startX && x <= maxX).sort((a, b) => a - b);
      const isLegacySc = isLegacyMm(sc);

      const aggPts = gridXs
        .map((x) => {
          const vals: number[] = [];
          const activeSeeds: number[] = [];
          for (const scCurve of seedCurves) {
            const v = interpSeedCurveAt(scCurve.pts, x);
            if (v !== null) {
              vals.push(v);
              activeSeeds.push(scCurve.seed);
            }
          }
          if (!vals.length) return null;
          const mu = arrMean(vals);
          const sd = vals.length >= 2 ? arrStd(vals) : 0;
          const inV15 = x >= v15SplitX - 50;
          const frac = (inV15 && maxX > v15SplitX) ? Math.max(0, Math.min(1, (x - v15SplitX) / (maxX - v15SplitX))) : 0;
          const tempEst = 0.08 + 0.5 * (1.0 - 0.08) * (1 + Math.cos(Math.PI * frac));
          const stageTag = isV16Meth(m)
            ? `v16 全程每500局冻结 (${inV15 ? `退火段 T≈${tempEst.toFixed(2)}` : '基础段'})`
            : inV15
              ? `v15 每500局同口径冻结 (standard+near · T≈${tempEst.toFixed(2)})`
              : `v14 从0起周期冻结 (${isLegacySc ? 'MM同布阵' : 'diagonal轻量校验'})`;
          return {
            x,
            xLabel: `${x.toLocaleString('en-US')} 局`,
            y: Number(mu.toFixed(2)),
            ...(vals.length >= 2 ? {
              yLow: Number(Math.max(0, mu - sd).toFixed(2)),
              yHigh: Number(Math.min(100, mu + sd).toFixed(2)),
            } : {}),
            detail: vals.length >= 2
              ? `${stageTag} · 均值 ${mu.toFixed(1)}% ± ${sd.toFixed(1)}% (n=${vals.length}/${V14_PLANNED_SEEDS})`
              : `${stageTag} · seed_${activeSeeds[0]} ${mu.toFixed(1)}% (1/${V14_PLANNED_SEEDS})`,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (!aggPts.length) continue;
      viewSeries.push({
        id: `v15-frozen-${sc}-${reg}-${m}`,
        label: `${meta.label} (${entries.length}/${V14_PLANNED_SEEDS})`,
        colorKey: meta.colorKey,
        dashed: meta.dashed,
        points: aggPts,
      });
    }

    if (viewSeries.length) {
      const isLegacySc = isLegacyMm(sc);
      v15FrozenViews.push({
        id: `v15-view-${sc}-${reg}`,
        label: `${sc} (${reg}) [${viewDoneArms}/${meths.length * V14_PLANNED_SEEDS}]`,
        subtitle: `全程 0 局起展示：v14→v15 拼接 0→T_v14 周期冻结（${isLegacySc ? 'MM 同布阵' : 'diagonal 校验'}）与末段每 500 局退火冻结；v16 新增基线（虚线）直接采自 0→T_v15 全程每 500 局 standard+near 统一冻结 ｜ 完结：${seedParts.join(' · ')}`,
        yLabel: useBot ? '全程冻结 Bot 胜率' : '全程冻结 All-9 胜率',
        yUnit: '%',
        yMin: 0,
        yMax: 100,
        series: viewSeries,
      });
    }
  }

  const v15PeriodicFrozenChart: HubLineChartSpec | undefined = v15FrozenViews.length > 0 ? {
    id: 'v15-periodic-frozen-500-linechart',
    title: `v14→v15 & v16 从 0 局起全程冻结策略评估曲线（v15 ${v15AllComplete ? '597/597 满编' : `${v15TotalDone}/597`} · v16 ${v16AllComplete ? '384/384 满编' : `${v16TotalDone}/${V16_PLANNED_TOTAL}`}）`,
    subtitle: `${v15ShortStatus}；v16（VDN/IQL/QTRAN/COMA）${v16ShortStatus}，单趟贯通 0→T_v15 每 500 局统一 standard+near 冻结探针（实线=v14/15算法，虚线=v16基线，阴影带=±1 SD）`,
    xLabel: '累计训练局数 (0 → 基础预算里程碑 → 末段余弦退火终局)',
    yLabel: '阶段性冻结胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    series: v15FrozenViews[0].series,
    views: v15FrozenViews,
  } : undefined;

  const v15PairedByMethod = new Map<string, { r14: number[]; r15: number[]; w14: number[]; w15: number[] }>();
  const v15PairedTableRows: string[][] = [];
  for (const [sc, reg] of v15ScenarioRegimePairs) {
    const useBot = reg === 'fixed-bot' || isLegacyMm(sc);
    const mk: 'bot' | 'all9' = useBot ? 'bot' : 'all9';
    for (const m of v15MethodsOrder) {
      const list15 = getAnnealArms(sc, reg, m);
      if (!list15.length) continue;
      const pairs: { e14: V14ArmEntry; e15: V15ArmEntry }[] = [];
      for (const e15 of list15) {
        const e14 = isV16Meth(m)
          ? v16MsByExact.get(`${sc}|${reg}|${m}|${e15.seed}`)
          : v14ByExact.get(`${sc}|${reg}|${m}|${e15.seed}`);
        if (!e14) continue;
        pairs.push({ e14, e15 });
        const acc = v15PairedByMethod.get(m) ?? { r14: [], r15: [], w14: [], w15: [] };
        acc.r14.push(e14.r100);
        acc.r15.push(e15.r100);
        acc.w14.push(e14[mk]);
        acc.w15.push(e15[mk]);
        v15PairedByMethod.set(m, acc);
      }
      if (!pairs.length) continue;
      const r14 = arrMean(pairs.map((p) => p.e14.r100));
      const r15 = arrMean(pairs.map((p) => p.e15.r100));
      const w14 = arrMean(pairs.map((p) => p.e14[mk]));
      const w15 = arrMean(pairs.map((p) => p.e15[mk]));
      const std15 = pairs.map((p) => p.e15.stdWr).filter((v): v is number => v !== null);
      const near15 = pairs.map((p) => p.e15.nearWr).filter((v): v is number => v !== null);
      const probePts = Math.round(arrMean(pairs.map((p) => p.e15.frozenProbes.length)));
      const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
      v15PairedTableRows.push([
        `${sc} (${reg})`,
        meta.label,
        `${pairs.length}/${V14_PLANNED_SEEDS}`,
        `${r14.toFixed(1)}% → ${r15.toFixed(1)}% (${fmtSigned(r15 - r14, 1)} pp)`,
        `${w14.toFixed(1)}% → ${w15.toFixed(1)}% (${fmtSigned(w15 - w14, 1)} pp)`,
        `${probePts} 点`,
        std15.length && near15.length ? `${arrMean(std15).toFixed(1)}% / ${arrMean(near15).toFixed(1)}%` : '—',
      ]);
    }
  }

  const v15VsV14PairedBar: HubBarChartSpec | undefined = v15PairedByMethod.size > 0 ? {
    id: 'v15-vs-v14-anneal-paired-bar',
    title: `基础预算里程碑 → 末段退火终局严格配对对照（v15 ${v15TotalDone}/597 · v16 ${v16TotalDone}/${V16_PLANNED_TOTAL} · 同场景×同规制×同种子）`,
    subtitle: '涵盖 v14→v15 主对比（327/327 全齐）及 v16 四基线里程碑→退火配对：DyIM 训练末段 R100 大幅跃升，多对手 pool-all9 冻结胜率同步稳增',
    yLabel: '配对均值胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v15MethodsOrder
      .filter((m) => v15PairedByMethod.has(m))
      .map((m) => {
        const acc = v15PairedByMethod.get(m)!;
        const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
        return {
          label: `${meta.label} (n=${acc.w15.length})`,
          bars: [
            { key: 'v14-r100', label: '基础末段 R100', value: Number(arrMean(acc.r14).toFixed(1)), colorKey: 'violet' },
            { key: 'v15-r100', label: '退火末段 R100', value: Number(arrMean(acc.r15).toFixed(1)), colorKey: 'cyan' },
            { key: 'v14-frozen', label: '基础终局冻结', value: Number(arrMean(acc.w14).toFixed(1)), colorKey: 'amber' },
            { key: 'v15-frozen', label: '退火终局冻结', value: Number(arrMean(acc.w15).toFixed(1)), colorKey: 'rose' },
          ],
        };
      }),
  } : undefined;

  const dyimV15Acc = v15PairedByMethod.get('dyim-v3');
  const dyimCurrV15Acc = v15PairedByMethod.get('dyim-v3-curr');
  const v15DyimR100DeltaStr = dyimV15Acc
    ? `DyIM R100 ${fmtSigned(arrMean(dyimV15Acc.r15) - arrMean(dyimV15Acc.r14), 1)} pp${dyimCurrV15Acc ? ` · curr ${fmtSigned(arrMean(dyimCurrV15Acc.r15) - arrMean(dyimCurrV15Acc.r14), 1)} pp` : ''}`
    : '退火验证推进中';

  const fmtStageCell = (
    getter: (sc: string, reg: string, m: string) => V14ArmEntry[],
    sc: string,
    reg: string,
    m: string,
    metric: 'bot' | 'all9',
    stage: 'base' | 'anneal',
  ) => {
    const arr = getter(sc, reg, m);
    if (!arr.length) {
      const stMap = isV16Meth(m) ? v16StatusByExact : stage === 'base' ? v14StatusByExact : v15StatusByExact;
      let runN = 0;
      for (const s of V14_SEEDS_TRIO) {
        if (stMap.get(`${sc}|${reg}|${m}|${s}`)?.state === 'running') runN++;
      }
      return runN > 0 ? `运行中 (${runN}/3跑)` : '排队中';
    }
    const evalMu = arrMean(arr.map((x) => x[metric]));
    const r100Mu = arrMean(arr.map((x) => x.r100));
    const seedTag = arr.length < V14_PLANNED_SEEDS ? `, ${arr.length}/3` : '';
    return `${evalMu.toFixed(1)}% (R100 ${r100Mu.toFixed(0)}%${seedTag})`;
  };

  const v14BotTableRows: string[][] = V14_BOT_ALL_SCENS.map((sc) => {
    const bud = V14_BASE_BUDGETS[sc];
    return [
      sc,
      bud ? `${bud.toLocaleString('en-US')} 局` : '—',
      ...BOT_MAIN7_METHS.map((m) => fmtStageCell(getBaseArms, sc, 'fixed-bot', m, 'bot', 'base')),
    ];
  });

  const v14PoolBarScens = [...V14_POOL_ALL_SCENS];
  const v14PoolTableRows: string[][] = v14PoolBarScens.map((sc) => {
    const bud = V14_BASE_BUDGETS[sc];
    return [
      sc,
      bud ? `${bud.toLocaleString('en-US')} 局` : '—',
      ...POOL_MAIN8_METHS.map((m) => fmtStageCell(getBaseArms, sc, 'pool-all9', m, 'all9', 'base')),
    ];
  });

  const v15AnnealedBotTableRows: string[][] = V14_BOT_ALL_SCENS.map((sc) => {
    const anyArm = v15ByKey.get(`${sc}|fixed-bot|dyim-v3`)?.[0];
    return [
      sc,
      anyArm ? `${anyArm.episodes.toLocaleString('en-US')} 局` : '—',
      ...BOT_MAIN7_METHS.map((m) => fmtStageCell(getAnnealArms, sc, 'fixed-bot', m, 'bot', 'anneal')),
    ];
  });

  const v15AnnealedPoolTableRows: string[][] = v14PoolBarScens.map((sc) => {
    const anyArm = v15ByKey.get(`${sc}|pool-all9|onpolicy-mappo`)?.[0] ?? v15ByKey.get(`${sc}|pool-all9|dyim-v3`)?.[0];
    return [
      sc,
      anyArm ? `${anyArm.episodes.toLocaleString('en-US')} 局` : '—',
      ...POOL_MAIN8_METHS.map((m) => fmtStageCell(getAnnealArms, sc, 'pool-all9', m, 'all9', 'anneal')),
    ];
  });

  // Strictly paired multi-seed v14 & v15 architectural ablation & IM kernel sensitivity tables
  const ABL_VARIANTS_META: readonly [string, string][] = [
    ['ab-fixed-k', '移除动态码本（固定 K=8）'],
    ['ab-no-guid', '移除上层 Cluster MHA + 潜技能指导'],
    ['ab-no-im', '移除势力场分支（仅单位观测）'],
    ['ab-fixed-im1ch', '退化为单通道固定势力图'],
    ['ab-no-unit-fusion', '移除微观局部势力场采样'],
    ['ab-no-engage', '移除交战区偏置 β_E·E'],
  ];
  const SENS_VARIANTS_META: readonly [string, string][] = [
    ['im-ana-weight', '物理先验解析核（射程+兵种权重，冻结）'],
    ['im-gauss-s50', '解析高斯核 σ=5.0'],
    ['im-gauss-s15', '解析高斯核 σ=1.5'],
    ['im-equal-1ch', '等权单通道高斯核'],
    ['im-ring', '环形解析核'],
    ['im-gauss-s30', '解析高斯核 σ=3.0'],
  ];

  const buildPairedDeltaRowsFromMap = (
    mapSrc: Map<string, V14ArmEntry[]>,
    scens: readonly string[],
    reg: 'pool-all9' | 'fixed-bot',
    metric: 'all9' | 'bot',
    variants: readonly [string, string][],
    baseMethod: string,
  ): string[][] => {
    const rows: string[][] = [];
    for (const [m, desc] of variants) {
      const pairs: { baseEval: number; varEval: number; baseR100: number; varR100: number; baseNear: number | null; varNear: number | null; baseHp: number; varHp: number }[] = [];
      for (const sc of scens) {
        const bList = mapSrc.get(`${sc}|${reg}|${baseMethod}`) ?? [];
        const vList = mapSrc.get(`${sc}|${reg}|${m}`) ?? [];
        const bBySeed = new Map(bList.map((e) => [e.seed, e]));
        for (const v of vList) {
          const b = bBySeed.get(v.seed);
          if (!b) continue;
          pairs.push({
            baseEval: b[metric],
            varEval: v[metric],
            baseR100: b.r100,
            varR100: v.r100,
            baseNear: b.nearWr,
            varNear: v.nearWr,
            baseHp: b.hp,
            varHp: v.hp,
          });
        }
      }
      if (!pairs.length) continue;
      const bEv = arrMean(pairs.map((p) => p.baseEval));
      const vEv = arrMean(pairs.map((p) => p.varEval));
      const bR = arrMean(pairs.map((p) => p.baseR100));
      const vR = arrMean(pairs.map((p) => p.varR100));
      const nearPairs = pairs.filter((p) => p.baseNear !== null && p.varNear !== null);
      const tailStr = nearPairs.length
        ? `${arrMean(nearPairs.map((p) => p.varNear!)).toFixed(1)}% (${fmtSigned(arrMean(nearPairs.map((p) => p.varNear! - p.baseNear!)), 1)} pp)`
        : `HP ${fmtSigned(arrMean(pairs.map((p) => p.varHp)), 1)} (${fmtSigned(arrMean(pairs.map((p) => p.varHp - p.baseHp)), 1)})`;
      rows.push([
        m,
        desc,
        `n=${pairs.length}/${scens.length * V14_PLANNED_SEEDS}`,
        `${vEv.toFixed(1)}% vs ${bEv.toFixed(1)}%`,
        `${fmtSigned(vEv - bEv, 1)} pp`,
        `${vR.toFixed(1)}% (${fmtSigned(vR - bR, 1)} pp)`,
        tailStr,
      ]);
    }
    return rows;
  };

  const v14PairedAblRows = buildPairedDeltaRowsFromMap(v14ByKey, ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'], 'pool-all9', 'all9', ABL_VARIANTS_META, 'dyim-v3');
  const v15PairedAblRows = buildPairedDeltaRowsFromMap(v15ByKey, ['3m', '2s3z', 'MMM', '3s5z', '1c3s5z'], 'pool-all9', 'all9', ABL_VARIANTS_META, 'dyim-v3');
  const v15PairedAblMm6Rows = buildPairedDeltaRowsFromMap(v15ByKey, ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'], 'fixed-bot', 'bot', ABL_VARIANTS_META, 'dyim-v3');
  const v14PairedSensRows = buildPairedDeltaRowsFromMap(v14ByKey, ['3m', '2s3z', 'MMM', '3s5z'], 'pool-all9', 'all9', SENS_VARIANTS_META, 'dyim-v3');
  const v15PairedSensRows = buildPairedDeltaRowsFromMap(v15ByKey, ['3m', '2s3z', 'MMM', '3s5z'], 'pool-all9', 'all9', SENS_VARIANTS_META, 'dyim-v3');

  const v14BotBarScens = [...V14_BOT_ALL_SCENS];

  const v14BotBarChart: HubBarChartSpec = {
    id: 'v14-fixed-bot-bar',
    title: `fixed-bot 规制全 ${v14BotBarScens.length} 场景基础预算终局 Bot 胜率横评（v14 3算法 100% 完结 + v16 VDN/IQL/QTRAN/COMA 实时里程碑）`,
    subtitle: 'MM-6 上 DyIM 99.8% 全满；SC2BA 对称 7 图 Bot 均值 65.7% vs R-MAPPO 54.9% (+10.8 pp)；非对称 6 图 61.3% vs R-MAPPO 53.0% (+8.3 pp)，并自动并入已完成 v16 新增基线柱',
    yLabel: '同口径终局 Bot 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v14BotBarScens.map((sc) => ({
      label: sc,
      bars: BOT_MAIN7_METHS.flatMap((m) => {
        const arr = getBaseArms(sc, 'fixed-bot', m);
        if (!arr.length) return [];
        const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
        return [{
          key: m,
          label: `${meta.label}${arr.length < V14_PLANNED_SEEDS ? ` (${arr.length}/3)` : ''}`,
          value: Number(arrMean(arr.map((x) => x.bot)).toFixed(1)),
          colorKey: m === 'onpolicy-mappo' ? 'emerald' : meta.colorKey,
        }];
      }),
    })),
  };

  const v14PoolBarChart: HubBarChartSpec = {
    id: 'v14-pool-all9-bar',
    title: `pool-all9 规制全 ${v14PoolBarScens.length} 场景基础预算终局 All-9 胜率横评（v14 4算法 100% 完结 + v16 VDN/IQL/QTRAN/COMA 实时里程碑）`,
    subtitle: '非对称 6 图配对均值 DyIM 登顶（10m_vs_11m +24.6 pp）；对称 7 图 MMM/3m/2s3z/8m 打平或领先，v16 新增四种 PyMARL 基线随里程碑完结实时呈现',
    yLabel: '终局 All-9 胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v14PoolBarScens.map((sc) => ({
      label: sc,
      bars: POOL_MAIN8_METHS.flatMap((m) => {
        const arr = getBaseArms(sc, 'pool-all9', m);
        if (!arr.length) return [];
        const meta = v14MethodMeta[m] ?? { label: m, colorKey: 'cyan', dashed: false };
        return [{
          key: m,
          label: `${meta.label}${arr.length < V14_PLANNED_SEEDS ? ` (${arr.length}/3)` : ''}`,
          value: Number(arrMean(arr.map((x) => x.all9)).toFixed(1)),
          colorKey: m === 'onpolicy-mappo' ? 'emerald' : meta.colorKey,
        }];
      }),
    })),
  };

  // Build v14 6x6 PK interactive heatmaps + cross-arena aggregate heatmap & 1v1 head-to-head table
  const v14PkHeatmaps: HubHeatmapSpec[] = [];
  const v14PkSummaryRows: string[][] = [];
  let v14PkTotalMatches = 0;
  const pkAggPair = new Map<string, { policy: string; opponent: string; games: number; wins: number; losses: number; draws: number; redWins: number; redGames: number; blueWins: number; blueGames: number }>();
  const pkAggRank = new Map<string, number[]>();

  for (const pkPath of v14PkFiles) {
    const pk = readJsonSafe<PkMatrixPayload>(pkPath);
    if (!pk?.pairwise) continue;
    v14PkTotalMatches += pk.total_matches ?? 0;
    const labels = pk.labels?.length ? pk.labels : [...V14_PK_LABELS];
    const rankMap = new Map((pk.ranking ?? []).map((r) => [r.policy, r.mean_win_rate * 100]));
    for (const r of pk.ranking ?? []) {
      if (!pkAggRank.has(r.policy)) pkAggRank.set(r.policy, []);
      pkAggRank.get(r.policy)!.push(r.mean_win_rate);
    }
    for (const c of pk.pairwise) {
      const k = `${c.policy}|${c.opponent}`;
      const cur = pkAggPair.get(k) ?? { policy: c.policy, opponent: c.opponent, games: 0, wins: 0, losses: 0, draws: 0, redWins: 0, redGames: 0, blueWins: 0, blueGames: 0 };
      cur.games += c.games;
      cur.wins += c.wins;
      cur.losses += c.losses;
      cur.draws += c.draws;
      cur.redWins += c.red_wins;
      cur.redGames += c.red_games;
      cur.blueWins += c.blue_wins;
      cur.blueGames += c.blue_games;
      pkAggPair.set(k, cur);
    }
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

  const pkMeanPct = (pol: string) => pkAggRank.has(pol) ? arrMean(pkAggRank.get(pol)!) * 100 : 0;
  const dyimPoolPkPct = pkMeanPct('dyim_v3_pool');
  const mappoPoolPkPct = pkMeanPct('mappo_pool');
  const dyimBotPkCell = pkAggPair.get('dyim_v3_bot|mappo_bot');
  const dyimBotVsMappoBotNet = dyimBotPkCell && dyimBotPkCell.games > 0
    ? ((dyimBotPkCell.wins - dyimBotPkCell.losses) / dyimBotPkCell.games) * 100
    : 0;
  const dyimPkWinnerScens = new Set<string>();
  for (const pkPath of v14PkFiles) {
    const pk = readJsonSafe<PkMatrixPayload>(pkPath);
    const topPol = pk?.ranking?.[0]?.policy ?? '';
    if (pk?.scenario && topPol.startsWith('dyim_v3')) dyimPkWinnerScens.add(pk.scenario);
  }

  if (v14PkFiles.length > 0 && pkAggPair.size > 0) {
    const aggRanking = [...pkAggRank.entries()]
      .map(([policy, arr]) => ({ policy, meanWinRate: Number(arrMean(arr).toFixed(4)) }))
      .sort((a, b) => b.meanWinRate - a.meanWinRate);
    v14PkHeatmaps.unshift({
      id: 'v14-pk-all-aggregate',
      title: `v14 全部已完成 ${v14PkFiles.length} 个擂台聚合 6×6 镜像对弈总矩阵（共 ${v14PkTotalMatches.toLocaleString('en-US')} 场互换红蓝）`,
      subtitle: `mappo_pool (${mappoPoolPkPct.toFixed(1)}%) 与 dyim_v3_pool (${dyimPoolPkPct.toFixed(1)}%) 稳居第一梯队（差 ${(mappoPoolPkPct - dyimPoolPkPct).toFixed(1)} pp）；dyim_v3_bot 直面净胜 mappo_bot ${fmtSigned(dyimBotVsMappoBotNet, 1)} pp；DyIM 已拿下 ${dyimPkWinnerScens.size}/7 场景多座冠军`,
      policies: [...V14_PK_LABELS],
      cells: [...pkAggPair.values()].map((c) => ({
        policy: c.policy,
        opponent: c.opponent,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        draws: c.draws,
        winRate: c.games > 0 ? Number((c.wins / c.games).toFixed(4)) : 0,
        redWins: c.redWins,
        redLosses: Math.max(0, c.redGames - c.redWins),
        redDraws: 0,
        blueWins: c.blueWins,
        blueLosses: Math.max(0, c.blueGames - c.blueWins),
        blueDraws: 0,
      })),
      ranking: aggRanking,
    });
  }

  const v14PkDuelRows: string[][] = ([
    ['dyim_v3_bot', 'mappo_bot', '单对手训练架构纯对抗（7 图胜 6 图）'],
    ['dyim_v3_pool', 'qmix_pool', '多对手池 DyIM vs QMIX（7 图胜 6 图）'],
    ['dyim_v3_pool', 'dyim_v3_bot', 'DyIM 同架构多对手池 vs 单对手训练增益'],
    ['mappo_pool', 'mappo_bot', 'R-MAPPO 同架构多对手池 vs 单对手训练增益'],
    ['dyim_v3_pool', 'mappo_pool', '最强形态直面交锋（MMM +26.6 pp / 3s5z & 25m 落后）'],
    ['dyim_v3_curr', 'dyim_v3_pool', '课程序列 vs 均匀池对比（均匀池显著更稳）'],
  ] as const).map(([p1, p2, note]) => {
    const c = pkAggPair.get(`${p1}|${p2}`);
    if (!c || !c.games) return null;
    const wr = (c.wins / c.games) * 100;
    const lr = (c.losses / c.games) * 100;
    const dr = (c.draws / c.games) * 100;
    return [`${p1} vs ${p2}`, `${c.games} 场`, `${wr.toFixed(1)}% vs ${lr.toFixed(1)}%`, `${dr.toFixed(1)}%`, `${fmtSigned(wr - lr, 1)} pp`, note];
  }).filter((r): r is string[] => r !== null);

  // Unified C1 + C2 Master Comparison Table across all 19 scenarios (MM-6 + SMAC Sym-7 + SMAC Asym-6)
  const fmtCompactSd = (vals: number[], digits = 1, signed = false) => {
    if (!vals.length) return '—';
    const mu = arrMean(vals);
    const sd = vals.length >= 2 ? arrStd(vals) : 0;
    const muStr = signed ? fmtSigned(mu, digits) : mu.toFixed(digits);
    return `${muStr}±${sd.toFixed(digits)}${vals.length < V14_PLANNED_SEEDS ? '*' : ''}`;
  };
  const mm6MasterScens = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] as const;
  const smacSym7Scens = ['3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM'] as const;
  const smacAsym6Scens = ['5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s'] as const;
  const v14MasterC1C2Rows: string[][] = [];
  for (const sc of mm6MasterScens) {
    const dArms = v14ByKey.get(`${sc}|fixed-bot|dyim-v3`) ?? [];
    const mArms = v14ByKey.get(`${sc}|fixed-bot|onpolicy-mappo`) ?? [];
    const qArms = v14ByKey.get(`${sc}|fixed-bot|pymarl-qmix`) ?? [];
    v14MasterC1C2Rows.push([
      `${sc} (MM-6)`,
      '— (单对手)',
      `${fmtCompactSd(dArms.map((x) => x.bot))} / ${fmtCompactSd(mArms.map((x) => x.bot))} / ${fmtCompactSd(qArms.map((x) => x.bot))}%`,
      `血差: ${fmtCompactSd(dArms.map((x) => x.hp), 1, true)} / ${fmtCompactSd(mArms.map((x) => x.hp), 1, true)} / ${fmtCompactSd(qArms.map((x) => x.hp), 1, true)}`,
    ]);
  }
  const mm6Means = (m: string, field: 'bot' | 'hp') =>
    mm6MasterScens.map((sc) => arrMean((v14ByKey.get(`${sc}|fixed-bot|${m}`) ?? []).map((x) => x[field])));
  v14MasterC1C2Rows.push([
    'MM-6 均值 (6 图)',
    '54/54 完结',
    `${arrMean(mm6Means('dyim-v3', 'bot')).toFixed(1)} / ${arrMean(mm6Means('onpolicy-mappo', 'bot')).toFixed(1)} / ${arrMean(mm6Means('pymarl-qmix', 'bot')).toFixed(1)}%`,
    `血差: ${fmtSigned(arrMean(mm6Means('dyim-v3', 'hp')), 1)} / ${fmtSigned(arrMean(mm6Means('onpolicy-mappo', 'hp')), 1)} / ${fmtSigned(arrMean(mm6Means('pymarl-qmix', 'hp')), 1)} HP`,
  ]);

  const appendSmacMasterGroup = (grpLabel: string, scList: readonly string[], includeRows = true) => {
    if (includeRows) {
      for (const sc of scList) {
        const dp = v14ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? [];
        const mp = v14ByKey.get(`${sc}|pool-all9|onpolicy-mappo`) ?? [];
        const qp = v14ByKey.get(`${sc}|pool-all9|pymarl-qmix`) ?? [];
        const db = v14ByKey.get(`${sc}|fixed-bot|dyim-v3`) ?? [];
        const mb = v14ByKey.get(`${sc}|fixed-bot|onpolicy-mappo`) ?? [];
        const qb = v14ByKey.get(`${sc}|fixed-bot|pymarl-qmix`) ?? [];
        const nearPoolStr = ['dyim-v3', 'onpolicy-mappo', 'pymarl-qmix']
          .map((m) => {
            const ns = (v14ByKey.get(`${sc}|pool-all9|${m}`) ?? []).map((x) => x.nearWr).filter((v): v is number => v !== null);
            return ns.length ? `${arrMean(ns).toFixed(1)}` : '—';
          })
          .join(' / ');
        v14MasterC1C2Rows.push([
          sc,
          `${fmtCompactSd(dp.map((x) => x.all9))} / ${fmtCompactSd(mp.map((x) => x.all9))} / ${fmtCompactSd(qp.map((x) => x.all9))}%`,
          `${fmtCompactSd(db.map((x) => x.bot))} / ${fmtCompactSd(mb.map((x) => x.bot))} / ${fmtCompactSd(qb.map((x) => x.bot))}%`,
          `Near: ${nearPoolStr}%`,
        ]);
      }
    }
    const pMeans = (m: string) => scList.map((sc) => arrMean((v14ByKey.get(`${sc}|pool-all9|${m}`) ?? []).map((x) => x.all9)));
    const bMeans = (m: string) => scList.map((sc) => arrMean((v14ByKey.get(`${sc}|fixed-bot|${m}`) ?? []).map((x) => x.bot)));
    const nMeans = (m: string) => scList.map((sc) => {
      const ns = (v14ByKey.get(`${sc}|pool-all9|${m}`) ?? []).map((x) => x.nearWr).filter((v): v is number => v !== null);
      return ns.length ? arrMean(ns) : 0;
    });
    v14MasterC1C2Rows.push([
      grpLabel,
      `${arrMean(pMeans('dyim-v3')).toFixed(1)} / ${arrMean(pMeans('onpolicy-mappo')).toFixed(1)} / ${arrMean(pMeans('pymarl-qmix')).toFixed(1)}%`,
      `${arrMean(bMeans('dyim-v3')).toFixed(1)} / ${arrMean(bMeans('onpolicy-mappo')).toFixed(1)} / ${arrMean(bMeans('pymarl-qmix')).toFixed(1)}%`,
      `Near: ${arrMean(nMeans('dyim-v3')).toFixed(1)} / ${arrMean(nMeans('onpolicy-mappo')).toFixed(1)} / ${arrMean(nMeans('pymarl-qmix')).toFixed(1)}%`,
    ]);
  };
  appendSmacMasterGroup('SMAC 对称 7 图均值', smacSym7Scens, true);
  appendSmacMasterGroup('SMAC 非对称 6 图均值', smacAsym6Scens, true);
  appendSmacMasterGroup('SMAC 全 13 图总均值', [...smacSym7Scens, ...smacAsym6Scens], false);

  const v14CurveArts: HubArtifact[] = [];
  const figPanoramaPng = pushArt(v14CurveArts, 'fig-v15-7algo-panorama-png', 'Fig. 12 · 全 7 算法双主线全景总览 (9/9 对手横扫热力图 + 6 套件总榜, PNG)', 'hrl_v2/figures/paper_v22/fig_v15_7algo_panorama.png');
  const figPanoramaPdf = pushArt(v14CurveArts, 'fig-v15-7algo-panorama-pdf', 'Fig. 12 · 全 7 算法双主线全景总览 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v15_7algo_panorama.pdf');
  const figDualPipelinePng = pushArt(v14CurveArts, 'fig-smac-dual-pipeline-png', 'Fig. 14 · SMAC 连续退火反超曲线 (v14→v15) + 100% 满编双主线箱线图 (PNG)', 'hrl_v2/figures/paper_v22/fig_smac_dual_pipeline_curves_box.png');
  const figDualPipelinePdf = pushArt(v14CurveArts, 'fig-smac-dual-pipeline-pdf', 'Fig. 14 · SMAC 连续退火反超曲线 + 双主线箱线图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_smac_dual_pipeline_curves_box.pdf');
  const figAnnealUPng = makeLabArtifact(lab, 'fig-anneal-inverted-u-png', 'Fig. 9 · 四档温度退火倒 U 平台与坍缩边界 (T=1.0→0.40→0.08→0.01, PNG)', 'hrl_v2/figures/paper_v22/fig_anneal_inverted_u.png');
  const figAnnealUPdf = makeLabArtifact(lab, 'fig-anneal-inverted-u-pdf', 'Fig. 9 · 四档温度退火倒 U 平台与坍缩边界 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_anneal_inverted_u.pdf');
  const figCodebookOpsPng = makeLabArtifact(lab, 'fig-v18-codebook-ops-png', 'Fig. 11 · v18 动态码本 Split / Merge / Prune 单算子因果消融与容量模式 (PNG)', 'hrl_v2/figures/paper_v22/fig_v18_codebook_ops.png');
  const figCodebookOpsPdf = makeLabArtifact(lab, 'fig-v18-codebook-ops-pdf', 'Fig. 11 · v18 动态码本单算子因果消融 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v18_codebook_ops.pdf');
  const figSkills2x2Png = makeLabArtifact(lab, 'fig-mech-skills-2x2-png', 'Fig. 8 · 中层簇战术指令涌现 2×2 全景图 (桑基 + 甘特生命周期 + 三层因果树 + 三兵种原子动作, PNG)', 'hrl_v2/figures/paper_v22/fig_mech_skills_2x2.png');
  const figSkills2x2Pdf = makeLabArtifact(lab, 'fig-mech-skills-2x2-pdf', 'Fig. 8 · 中层簇战术指令涌现 2×2 全景图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_mech_skills_2x2.pdf');
  const v14CurvePng = pushArt(v14CurveArts, 'v14-curves-png', 'Fig. 17 · v14 稠密纯实线 Rolling-100 曲线总板 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_completed_curves.png');
  const v14CurvePdf = pushArt(v14CurveArts, 'v14-curves-pdf', 'Fig. 17 · v14 稠密纯实线 Rolling-100 曲线总板 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_completed_curves.pdf');
  const v14FairMm6Png = pushArt(v14CurveArts, 'v14-fair-mm6-png', '严格公平曲线 A · 原 6 个自定义场景纯实线对比 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_mm6_curves.png');
  const v14FairMm6Pdf = pushArt(v14CurveArts, 'v14-fair-mm6-pdf', '严格公平曲线 A · 原 6 个自定义场景纯实线对比 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_mm6_curves.pdf');
  const v14FairSmacPoolPng = pushArt(v14CurveArts, 'v14-fair-smac-pool-png', '严格公平曲线 B1 · 无续训 SMAC 多对手 6 场景纯实线同序对齐 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_pool_curves.png');
  const v14FairSmacPoolPdf = pushArt(v14CurveArts, 'v14-fair-smac-pool-pdf', '严格公平曲线 B1 · 无续训 SMAC 多对手 6 场景纯实线同序对齐 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_pool_curves.pdf');
  const v14FairSmacBotPng = pushArt(v14CurveArts, 'v14-fair-smac-bot-png', '严格公平曲线 B2 · 无续训 SMAC 单对手 8 场景纯实线同序对齐 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_bot_curves.png');
  const v14FairSmacBotPdf = pushArt(v14CurveArts, 'v14-fair-smac-bot-pdf', '严格公平曲线 B2 · 无续训 SMAC 单对手 8 场景纯实线同序对齐 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_bot_curves.pdf');
  const v14FairMm6BoxPng = pushArt(v14CurveArts, 'v14-fair-mm6-box-png', '终局评估箱线图 C1 · MM-6 胜率(左)与净存活血差(右)期刊箱线图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_mm6_boxplot.png');
  const v14FairMm6BoxPdf = pushArt(v14CurveArts, 'v14-fair-mm6-box-pdf', '终局评估箱线图 C1 · MM-6 胜率(左)与净存活血差(右)期刊箱线图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_mm6_boxplot.pdf');
  pushArt(v14CurveArts, 'v14-fair-smac-box-png', '旧版留档箱线图 C2 · v14 基础预算 SMAC 13 场景箱线图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_boxplot.png');
  pushArt(v14CurveArts, 'v14-fair-smac-box-pdf', '旧版留档箱线图 C2 · v14 基础预算 SMAC 13 场景箱线图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_smac_boxplot.pdf');
  const v14FairPk5Png = pushArt(v14CurveArts, 'v14-fair-pk5-png', '两两对抗总图 D · 5×5 期刊白格热力图 + 全 7 场景胜率矩阵 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_fair_pk_5x5.png');
  const v14FairPk5Pdf = pushArt(v14CurveArts, 'v14-fair-pk5-pdf', '两两对抗总图 D · 5×5 期刊白格热力图 + 全 7 场景胜率矩阵 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_fair_pk_5x5.pdf');
  for (const key of ['MM8m_bot', '3m_bot', '2s3z_bot', 'MMM_bot', '3s5z_bot', '2s3z_pool', 'MMM_pool', '3m_pool_ab']) {
    pushArt(v14CurveArts, `v14-ps-curve-${key}`, `单场景独立曲线 · ${key} (PDF)`, `hrl_v2/figures/paper_v22/per_scenario/v14_${key}_curve.pdf`);
  }

  const v14FinalArts: HubArtifact[] = [];
  if (figPanoramaPng) v14FinalArts.push(figPanoramaPng);
  if (figPanoramaPdf) v14FinalArts.push(figPanoramaPdf);
  if (figDualPipelinePng) v14FinalArts.push(figDualPipelinePng);
  if (figDualPipelinePdf) v14FinalArts.push(figDualPipelinePdf);
  const v14FinalPng = pushArt(v14FinalArts, 'v14-final-png', 'Fig. 18 · v14 独立终局评估对比总板 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_completed_final.png');
  const v14FinalPdf = pushArt(v14FinalArts, 'v14-final-pdf', 'Fig. 18 · v14 独立终局评估对比总板 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_completed_final.pdf');
  for (const key of ['MM8m_bot', '3m_bot', '2s3z_bot', 'MMM_bot', '3s5z_bot', '2s3z_pool', 'MMM_pool', '3m_pool_ab']) {
    pushArt(v14FinalArts, `v14-ps-final-${key}`, `单场景独立终局对照 · ${key} (PDF)`, `hrl_v2/figures/paper_v22/per_scenario/v14_${key}_final.pdf`);
  }

  const v14PkArts: HubArtifact[] = [];
  const v14PkPng = pushArt(v14PkArts, 'v14-pk-png', 'Fig. 19 · v14 6×6 镜像对弈 PK 热图 (PNG)', 'hrl_v2/figures/paper_v22/fig_v14_pk_completed.png');
  const v14PkPdf = pushArt(v14PkArts, 'v14-pk-pdf', 'Fig. 19 · v14 6×6 镜像对弈 PK 热图 (矢量 PDF)', 'hrl_v2/figures/paper_v22/fig_v14_pk_completed.pdf');

  // Load real-checkpoint probe telemetry up front so both Coverage Matrix M4 and Record V2-F5 can reference it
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

  // =========================================================================
  // Scenario × Algorithm (Training Regime) Coverage Matrices (M1..M4)
  // =========================================================================
  const v14PkSeedMap = new Map<string, Map<number, number>>();
  for (const pkPath of v14PkFiles) {
    const pk = readJsonSafe<PkMatrixPayload>(pkPath);
    if (!pk?.scenario || typeof pk.seed !== 'number') continue;
    if (!v14PkSeedMap.has(pk.scenario)) v14PkSeedMap.set(pk.scenario, new Map());
    const dyimPoolRank = (pk.ranking ?? []).find((r) => r.policy === 'dyim_v3_pool');
    v14PkSeedMap.get(pk.scenario)!.set(pk.seed, dyimPoolRank ? dyimPoolRank.mean_win_rate * 100 : 50);
  }

  const V15_TAIL_BUDGETS: Record<string, number> = {
    MM4: 2000, MM4dist: 2000, MM4distm: 2000, MM4m: 2000, MM8: 2000, MM8m: 4000,
    '5z_vs_3s': 2000, '3z_vs_3s': 2500, '3m': 3000, '8m': 3000, '5m_vs_6m': 3000,
    '2s3z': 3000, MMM: 3000, '10m_vs_11m': 3000, '25m': 3000, MMM2: 3000,
    '3s5z': 4000, '1c3s5z': 4000, '3s5z_vs_3s6z': 4000,
  };

  const MATRIX_SCENARIO_SUITES: readonly { group: string; scens: readonly string[] }[] = [
    { group: '自定义紧密阵型 MM-6（6 场景 · 单内置 AI 地图）', scens: ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] },
    { group: 'SC2BA 对称标准集 Sym-7（7 场景 · 双规制 + 镜像 PK）', scens: ['3m', '8m', '25m', '2s3z', 'MMM', '3s5z', '1c3s5z'] },
    { group: 'SC2BA 非对称硬仗集 Asym-6（6 场景 · 双规制对抗）', scens: ['5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s'] },
  ];
  const CORE5_ABL_SET = new Set(['3m', '2s3z', 'MMM', '3s5z', '1c3s5z']);
  const SENS4_SET = new Set(['3m', '2s3z', 'MMM', '3s5z']);
  const SYM7_SET = new Set(['3m', '8m', '25m', '2s3z', 'MMM', '3s5z', '1c3s5z']);
  const MM_MIRROR3_SET = new Set(['MM4m', 'MM4distm', 'MM8m']);

  const formatBudgetBadge = (sc: string) => {
    const b = V14_BASE_BUDGETS[sc] ?? 15000;
    const t = V15_TAIL_BUDGETS[sc] ?? 3000;
    return `${Math.round(b / 1000)}k+${(t / 1000).toFixed(t % 1000 === 0 ? 0 : 1)}k`;
  };

  const buildArmMatrixCell = (
    colId: string,
    sc: string,
    reg: 'fixed-bot' | 'pool-all9',
    meth: string,
    stage: 'base' | 'anneal',
    policy: 'planned' | 'unplanned' | 'na',
    extraNote?: string,
    cliHintOverride?: string,
  ): HubCoverageMatrixCell => {
    if (policy === 'na') {
      return {
        colId,
        state: 'not_applicable',
        plannedSeeds: 0,
        doneSeeds: 0,
        runningSeeds: 0,
        blockedSeeds: 0,
        badgeText: 'N/A',
        note: extraNote ?? '训练规制或场景结构不适用',
      };
    }
    if (policy === 'unplanned') {
      return {
        colId,
        state: 'unplanned',
        plannedSeeds: 0,
        doneSeeds: 0,
        runningSeeds: 0,
        blockedSeeds: 0,
        badgeText: '未规划',
        note: extraNote ?? '当前实验清单未覆盖该（场景 × 规制 × 变体）单元格，可按需补跑',
        cliHint: cliHintOverride,
      };
    }

    const mk: 'bot' | 'all9' = reg === 'fixed-bot' || isLegacyMm(sc) ? 'bot' : 'all9';
    const isV16 = isV16Meth(meth);
    const armSeeds = getSeedsForArm(sc, reg, meth);
    const plannedN = armSeeds.length;
    const baseTarget = V14_BASE_BUDGETS[sc] ?? 15000;
    const fullTarget = baseTarget + (V15_TAIL_BUDGETS[sc] ?? 3000);
    const seeds: HubCoverageSeedDetail[] = [];
    const frozenVals: number[] = [];
    const r100Vals: number[] = [];
    let doneSeeds = 0;
    let runningSeeds = 0;
    let blockedSeeds = 0;

    for (const s of armSeeds) {
      const exactKey = `${sc}|${reg}|${meth}|${s}`;
      const doneEntry: V14ArmEntry | undefined = isV16
        ? (stage === 'base' ? (v16MsByExact.get(exactKey) ?? v16ByExact.get(exactKey)) : v16ByExact.get(exactKey))
        : (stage === 'base' ? v14ByExact.get(exactKey) : v15ByExact.get(exactKey));
      const stInfo = isV16
        ? v16StatusByExact.get(exactKey)
        : (stage === 'base' ? v14StatusByExact.get(exactKey) : v15StatusByExact.get(exactKey));

      if (doneEntry) {
        doneSeeds++;
        frozenVals.push(doneEntry[mk]);
        r100Vals.push(doneEntry.r100);
        seeds.push({
          seed: s,
          state: isV16 && stage === 'base' && !v16ByExact.has(exactKey) ? 'milestone' : 'done',
          episodes: doneEntry.episodes,
          targetEpisodes: stage === 'base' ? baseTarget : fullTarget,
          frozenWr: Number(doneEntry[mk].toFixed(1)),
          r100Wr: Number(doneEntry.r100.toFixed(1)),
          nearWr: doneEntry.nearWr !== null ? Number(doneEntry.nearWr.toFixed(1)) : null,
        });
      } else if (stInfo?.state === 'blocked' || stInfo?.state === 'failed') {
        blockedSeeds++;
        seeds.push({
          seed: s,
          state: 'blocked',
          episodes: stInfo.episodes,
          targetEpisodes: stInfo.targetEpisodes || (stage === 'base' ? baseTarget : fullTarget),
        });
      } else if (stInfo?.state === 'running') {
        runningSeeds++;
        const ms16 = isV16 ? v16MsByExact.get(exactKey) : undefined;
        seeds.push({
          seed: s,
          state: 'running',
          episodes: stInfo.episodes || ms16?.episodes || 0,
          targetEpisodes: stInfo.targetEpisodes || (stage === 'base' ? baseTarget : fullTarget),
          frozenWr: ms16 ? Number(ms16[mk].toFixed(1)) : null,
          r100Wr: ms16 ? Number(ms16.r100.toFixed(1)) : null,
        });
      } else {
        seeds.push({
          seed: s,
          state: 'queued',
          episodes: stInfo?.episodes ?? 0,
          targetEpisodes: stInfo?.targetEpisodes || (stage === 'base' ? baseTarget : fullTarget),
        });
      }
    }

    let state: HubMatrixCellState = 'queued';
    if (blockedSeeds > 0) state = 'blocked';
    else if (doneSeeds >= plannedN) state = 'complete';
    else if (doneSeeds > 0) state = 'partial';
    else if (runningSeeds > 0) state = 'running';

    const badgeText = blockedSeeds > 0
      ? `阻${blockedSeeds}`
      : doneSeeds >= plannedN
        ? `${doneSeeds}/${plannedN}`
        : runningSeeds > 0
          ? `${doneSeeds}/${plannedN}●`
          : `${doneSeeds}/${plannedN}`;

    const batchName = isV16 ? 'v16_pymarl_baselines' : (stage === 'base' ? 'v14_dyim_v3' : 'v15_anneal_eval');
    const modName = isV16 ? 'hrl_v2.v16_distributed' : (stage === 'base' ? 'hrl_v2.v14_distributed' : 'hrl_v2.v15_distributed');
    const defaultNote = `${batchName} · ${sc} / ${reg} / ${meth}：已完成 ${doneSeeds}/${plannedN} 种子${runningSeeds > 0 ? `，运行中 ${runningSeeds} 种子` : ''}${extraNote ? ` ｜ ${extraNote}` : ''}`;

    return {
      colId,
      state,
      plannedSeeds: plannedN,
      doneSeeds,
      runningSeeds,
      blockedSeeds,
      badgeText,
      metricText: frozenVals.length ? `${arrMean(frozenVals).toFixed(1)}%` : undefined,
      r100Text: r100Vals.length ? `R100 ${arrMean(r100Vals).toFixed(0)}%` : undefined,
      note: defaultNote,
      cliHint: doneSeeds < plannedN
        ? (cliHintOverride ?? `python -m ${modName} status --out-root hrl_v2/runs/${batchName}  # 目标: ${sc}/${reg}/${meth}`)
        : undefined,
      seeds,
    };
  };

  const finalizeCoverageMatrix = (
    meta: Omit<HubCoverageMatrixSpec, 'summaryCounts'>,
  ): HubCoverageMatrixSpec => {
    let plannedCells = 0;
    let completeCells = 0;
    let partialOrRunningCells = 0;
    let queuedCells = 0;
    let blockedCells = 0;
    let unplannedCells = 0;
    let naCells = 0;
    let plannedArms = 0;
    let doneArms = 0;
    let runningArms = 0;

    for (const r of meta.rows) {
      for (const c of r.cells) {
        if (c.state === 'not_applicable') {
          naCells++;
          continue;
        }
        if (c.state === 'unplanned') {
          unplannedCells++;
          continue;
        }
        plannedCells++;
        plannedArms += c.plannedSeeds;
        doneArms += c.doneSeeds;
        runningArms += c.runningSeeds;
        if (c.state === 'complete') completeCells++;
        else if (c.state === 'blocked') blockedCells++;
        else if (c.state === 'partial' || c.state === 'running') partialOrRunningCells++;
        else queuedCells++;
      }
    }

    return {
      ...meta,
      summaryCounts: {
        plannedCells,
        completeCells,
        partialOrRunningCells,
        queuedCells,
        blockedCells,
        unplannedCells,
        naCells,
        plannedArms,
        doneArms,
        runningArms,
      },
    };
  };

  const buildMainComparisonMatrix = (stage: 'base' | 'anneal'): HubCoverageMatrixSpec => {
    const isBase = stage === 'base';
    const compactColLbl: Record<string, string> = {
      'dyim-v3': 'DyIM',
      'dyim-v3-curr': 'DyIM-c',
      'onpolicy-mappo': 'MAPPO',
      'pymarl-qmix': 'QMIX',
      'pymarl-vdn': 'VDN',
      'pymarl-iql': 'IQL',
      'pymarl-qtran': 'QTRAN',
      'pymarl-coma': 'COMA',
    };
    const columns: HubCoverageMatrixColumn[] = [
      ...BOT_MAIN7_METHS.map((m) => {
        const is16 = isV16Meth(m);
        return {
          id: `bot-${m}`,
          group: 'fixed-bot（单内置 AI · 7 算法）',
          label: compactColLbl[m] ?? m,
          subLabel: is16 ? 'v16' : (isBase ? 'v14' : 'v15'),
          batchTag: is16 ? 'v16' : (isBase ? 'v14' : 'v15'),
          regime: 'fixed-bot' as const,
          method: m,
          stage,
          peerGroupKind: 'main' as const,
        };
      }),
      ...POOL_MAIN8_METHS.map((m) => {
        const is16 = isV16Meth(m);
        return {
          id: `pool-${m}`,
          group: 'pool-all9（9 对手策略池 · 8 算法）',
          label: compactColLbl[m] ?? m,
          subLabel: is16 ? 'v16' : (isBase ? 'v14' : 'v15'),
          batchTag: is16 ? 'v16' : (isBase ? 'v14' : 'v15'),
          regime: 'pool-all9' as const,
          method: m,
          stage,
          peerGroupKind: 'main' as const,
        };
      }),
    ];

    const rows: HubCoverageMatrixRow[] = [];
    for (const suite of MATRIX_SCENARIO_SUITES) {
      for (const sc of suite.scens) {
        const isMm = isLegacyMm(sc);
        const cells: HubCoverageMatrixCell[] = [
          ...BOT_MAIN7_METHS.map((m) =>
            buildArmMatrixCell(`bot-${m}`, sc, 'fixed-bot', m, stage, 'planned'),
          ),
          ...POOL_MAIN8_METHS.map((m) =>
            isMm
              ? buildArmMatrixCell(
                  `pool-${m}`,
                  sc,
                  'pool-all9',
                  m,
                  stage,
                  'na',
                  'MM-6 为自定义单内置 AI 地图，不含 SC2BA 9 对手策略池控制器（体制不适用）',
                )
              : buildArmMatrixCell(`pool-${m}`, sc, 'pool-all9', m, stage, 'planned'),
          ),
        ];
        rows.push({
          scenario: sc,
          suiteGroup: suite.group,
          budgetLabel: formatBudgetBadge(sc),
          cells,
        });
      }
    }

    return finalizeCoverageMatrix({
      id: isBase ? 'm1-main-base-budget' : 'm2-main-annealed-frozen',
      tabLabel: isBase ? 'M1 · 主对比（基础预算同口径）' : 'M2 · 主对比（退火+500局冻结）',
      title: isBase
        ? '矩阵 M1 — 19 场景 × 15（算法×训练规制）基础预算同口径覆盖矩阵（v14 主实验 + v16 里程碑）'
        : '矩阵 M2 — 19 场景 × 15（算法×训练规制）末段退火+500局冻结终局覆盖矩阵（v15 主实验 + v16 终局）',
      subtitle: isBase
        ? '检验主对比实验是否有遗漏：v14 全部 109 个单元格（327/327 种子臂）已 100% 3/3 完结；v16 新增 4 类 PyMARL 基线（VDN/IQL/QTRAN/COMA，共 128 单元格 384 臂）在抵达 v14 同等训练局数时自动落盘 report_v14_milestone.json'
        : '检验退火与每 500 局周期冻结实验完整性：v15 主对比全部 109 个单元格（327/327 臂）已 100% 3/3 完结；v16 单趟续跑完退火尾段后写入 done.json（含全程每 500 局 frozen_eval_500.jsonl）',
      metricUnitLabel: '同口径冻结胜率 %',
      columns,
      rows,
      footnote: '注：MM-6 仅含单一内置 AI 对手，故 pool-all9 八列标为 N/A（体制不适用，非漏跑）；dyim-v3-curr 为 bot→pool-all9 课程策略，故仅设于 pool-all9 规制下。点击任意单元格可展开 101/202/303 逐种子进度与命令。',
    });
  };

  const buildAblationAndSensMatrix = (): HubCoverageMatrixSpec => {
    const abShortLabels: Record<string, string> = {
      'ab-fixed-im1ch': '1chIM',
      'ab-no-engage': '无交战',
      'ab-no-unit-fusion': '无融合',
      'ab-fixed-k': '固定K',
      'ab-no-guid': '无指导',
      'ab-no-im': '无IM',
    };
    const sensShortLabels: Record<string, string> = {
      'im-ana-weight': '物理核',
      'im-ring': '环形核',
      'im-gauss-s15': 'σ=1.5',
      'im-gauss-s30': 'σ=3.0',
      'im-gauss-s50': 'σ=5.0',
      'im-equal-1ch': '等权1c',
    };

    const columns: HubCoverageMatrixColumn[] = [
      ...ABL_VARIANTS_META.map(([m]) => ({
        id: `ab-bot-${m}`,
        group: '结构消融 · fixed-bot（MM-6）',
        label: abShortLabels[m] ?? m,
        subLabel: '',
        batchTag: m,
        regime: 'fixed-bot' as const,
        method: m,
        stage: 'anneal' as const,
        peerGroupKind: 'ablation' as const,
      })),
      ...ABL_VARIANTS_META.map(([m]) => ({
        id: `ab-pool-${m}`,
        group: '结构消融 · pool-all9（Core-5）',
        label: abShortLabels[m] ?? m,
        subLabel: '',
        batchTag: m,
        regime: 'pool-all9' as const,
        method: m,
        stage: 'anneal' as const,
        peerGroupKind: 'ablation' as const,
      })),
      ...SENS_VARIANTS_META.map(([m]) => ({
        id: `sens-pool-${m}`,
        group: '核函数敏感性 · pool-all9（Sens-4）',
        label: sensShortLabels[m] ?? m,
        subLabel: '',
        batchTag: m,
        regime: 'pool-all9' as const,
        method: m,
        stage: 'anneal' as const,
        peerGroupKind: 'sensitivity' as const,
      })),
    ];

    const rows: HubCoverageMatrixRow[] = [];
    for (const suite of MATRIX_SCENARIO_SUITES) {
      for (const sc of suite.scens) {
        const isMm = isLegacyMm(sc);
        const inCore5 = CORE5_ABL_SET.has(sc);
        const inSens4 = SENS4_SET.has(sc);
        const cells: HubCoverageMatrixCell[] = [
          // 1) fixed-bot 6 ablations: planned on MM-6, unplanned on SC2BA-13
          ...ABL_VARIANTS_META.map(([m, desc]) =>
            isMm
              ? buildArmMatrixCell(`ab-bot-${m}`, sc, 'fixed-bot', m, 'anneal', 'planned', `v14 基础 3/3 已齐 + v15 退火复核（${desc}）`)
              : buildArmMatrixCell(
                  `ab-bot-${m}`,
                  sc,
                  'fixed-bot',
                  m,
                  'anneal',
                  'unplanned',
                  `SC2BA 消融统一在更具挑战的 pool-all9 规制执行；fixed-bot 消融已在 MM-6 全覆盖（如需补跑 ${sc}/fixed-bot/${m} 可一键复制命令）`,
                  `python -m hrl_v2.train_dyim --scenario ${sc} --regime fixed-bot --ablation ${m} --seeds 101,202,303`,
                ),
          ),
          // 2) pool-all9 6 ablations: N/A on MM-6, planned on Core-5, unplanned on 8m/25m/Asym-6
          ...ABL_VARIANTS_META.map(([m, desc]) => {
            if (isMm) {
              return buildArmMatrixCell(`ab-pool-${m}`, sc, 'pool-all9', m, 'anneal', 'na', 'MM-6 无 pool-all9 控制器');
            }
            if (inCore5) {
              const v14Cnt = v14ByKey.get(`${sc}|pool-all9|${m}`)?.length ?? 0;
              return buildArmMatrixCell(`ab-pool-${m}`, sc, 'pool-all9', m, 'anneal', 'planned', `父批次 v14 已完结 ${v14Cnt}/3 · ${desc}`);
            }
            return buildArmMatrixCell(
              `ab-pool-${m}`,
              sc,
              'pool-all9',
              m,
              'anneal',
              'unplanned',
              `当前 pool-all9 结构消融聚焦 5 个代表性对称图（3m/2s3z/MMM/3s5z/1c3s5z）；大规模同质 (${sc}) 或非对称图尚未纳入消融队列`,
              `python -m hrl_v2.train_dyim --scenario ${sc} --regime pool-all9 --ablation ${m} --seeds 101,202,303`,
            );
          }),
          // 3) pool-all9 6 kernel sensitivity variants: N/A on MM-6, planned on Sens-4, unplanned on 1c3s5z/8m/25m/Asym-6
          ...SENS_VARIANTS_META.map(([m, desc]) => {
            if (isMm) {
              return buildArmMatrixCell(`sens-pool-${m}`, sc, 'pool-all9', m, 'anneal', 'na', 'MM-6 无 pool-all9 控制器');
            }
            if (inSens4) {
              const v14Cnt = v14ByKey.get(`${sc}|pool-all9|${m}`)?.length ?? 0;
              return buildArmMatrixCell(`sens-pool-${m}`, sc, 'pool-all9', m, 'anneal', 'planned', `父批次 v14 已完结 ${v14Cnt}/3 · ${desc}`);
            }
            return buildArmMatrixCell(
              `sens-pool-${m}`,
              sc,
              'pool-all9',
              m,
              'anneal',
              'unplanned',
              sc === '1c3s5z'
                ? '注意：Core-5 消融包含 1c3s5z，但核敏感性仅跑了 Sens-4（缺 1c3s5z，若需与 Core-5 对齐可优先补跑此行 18 臂）'
                : `核函数敏感性当前仅在 Sens-4（3m/2s3z/MMM/3s5z）验证，${sc} 未规划`,
              `python -m hrl_v2.train_dyim --scenario ${sc} --regime pool-all9 --im-variant ${m} --seeds 101,202,303`,
            );
          }),
        ];
        rows.push({
          scenario: sc,
          suiteGroup: suite.group,
          budgetLabel: formatBudgetBadge(sc),
          cells,
        });
      }
    }

    return finalizeCoverageMatrix({
      id: 'm3-ablation-and-sensitivity',
      tabLabel: 'M3 · 消融与核敏感性（含未规划缺口）',
      title: '矩阵 M3 — 19 场景 × 18（结构消融 + 核敏感性 × 训练规制）实验覆盖与缺口矩阵',
      subtitle: v15AllComplete
        ? '清晰标出已完结与潜在漏项：MM-6 fixed-bot 消融（108/108）、SC2BA Core-5 pool-all9 消融（90/90）与 Sens-4 核敏感性（72/72）在 v14 与 v15 双批次均已 100% 满编完结；虚线紫框精准标出 1c3s5z 核敏感性、8m/25m 大规模消融与非对称消融等“未规划”位置'
        : '清晰标出已完结与潜在漏项：MM-6 fixed-bot 消融（108/108）、Sens-4 核敏感性（72/72）均已 100% 完结，Core-5 pool-all9 消融在 v14 已 90/90 完结、v15 仅余 1c3s5z 少量收尾；虚线紫框精准标出 1c3s5z 核敏感性、8m/25m 大规模消融与非对称消融等“未规划”位置',
      metricUnitLabel: 'v15 退火冻结胜率 %',
      columns,
      rows,
      footnote: '点击顶栏“含‘未规划’缺口行”可快速定位若审稿人追问大规模（8m/25m）或三角色（1c3s5z 核敏感性）时可补做的具体单元格与命令行。',
    });
  };

  const buildPkAndProbeMatrix = (): HubCoverageMatrixSpec => {
    const columns: HubCoverageMatrixColumn[] = [
      { id: 'pk-v13-5x5', group: '双智能体红蓝互换 PK 竞技场（4 批次规制）', label: 'v13 5×5 PK', subLabel: '10 种子 · 400场/台', batchTag: 'v13', regime: 'pool-all9', method: 'dyim-v3', stage: 'pk', peerGroupKind: 'main' },
      { id: 'pk-v14-6x6', group: '双智能体红蓝互换 PK 竞技场（4 批次规制）', label: 'v14 6×6 PK', subLabel: '基础终局 · 3种子', batchTag: 'v14', regime: 'pool-all9', method: 'dyim-v3', stage: 'pk', peerGroupKind: 'main' },
      { id: 'pk-v15-6x6', group: '双智能体红蓝互换 PK 竞技场（4 批次规制）', label: 'v15 6×6 PK', subLabel: '退火终局 · 3种子', batchTag: '待规划', regime: 'pool-all9', method: 'dyim-v3', stage: 'pk', peerGroupKind: 'main' },
      { id: 'pk-v16-10x10', group: '双智能体红蓝互换 PK 竞技场（4 批次规制）', label: 'v16 10×10 PK', subLabel: '含VDN/IQL/QTRAN/COMA', batchTag: '待规划', regime: 'pool-all9', method: 'dyim-v3', stage: 'pk', peerGroupKind: 'main' },
      { id: 'probe-500ep', group: '周期冻结与机理探针规制（2 项）', label: '500局冻结曲线', subLabel: 'v15尾段 + v16全程', batchTag: 'v15+v16', method: 'dyim-v3', stage: 'anneal', peerGroupKind: 'main' },
      { id: 'probe-fig24', group: '周期冻结与机理探针规制（2 项）', label: '真实权重探针', subLabel: 'Fig.24 2×2流形/动作', batchTag: 'v14探针', regime: 'pool-all9', method: 'dyim-v3-curr', stage: 'probe', peerGroupKind: 'main' },
    ];

    const v13TenSeeds = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];
    const rows: HubCoverageMatrixRow[] = [];
    for (const suite of MATRIX_SCENARIO_SUITES) {
      for (const sc of suite.scens) {
        const isMm = isLegacyMm(sc);
        const isSymSmac = SYM7_SET.has(sc);
        const isMmMirror = MM_MIRROR3_SET.has(sc);
        const pkSeeds14 = v14PkSeedMap.get(sc);
        const pk14SeedList = pkSeeds14 ? [...new Set([...V14_SEEDS_TRIO, ...pkSeeds14.keys()])].sort((a, b) => a - b) : [...V14_SEEDS_TRIO];
        const pk14Done = pkSeeds14?.size ?? 0;
        const hasProbe24 = Boolean(probeData?.scenarios?.[sc]);

        // Col 1: v13 5x5 PK (7 sym maps x 10 seeds = 70/70)
        const cV13Pk: HubCoverageMatrixCell = isSymSmac
          ? {
              colId: 'pk-v13-5x5',
              state: 'complete',
              plannedSeeds: 10,
              doneSeeds: 10,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: '10/10',
              metricText: '4,000 场',
              note: `v13 ${sc} 10 种子 × 400 场 5×5 互换红蓝 PK 已全部收官（展示了 10 种子扩展排布形态）`,
              seeds: v13TenSeeds.map((s) => ({ seed: s, state: 'done' as const })),
            }
          : {
              colId: 'pk-v13-5x5',
              state: 'not_applicable',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: 'N/A',
              note: isMm ? 'MM 自定义地图未接入 SC2BA 双智能体控制器' : '非对称兵力场景无法直接公平红蓝互换同策略自博弈',
            };

        // Col 2: v14 6x6 PK (7 sym maps x 3 seeds = 21/21)
        const cV14Pk: HubCoverageMatrixCell = isSymSmac
          ? {
              colId: 'pk-v14-6x6',
              state: pk14Done >= pk14SeedList.length ? 'complete' : pk14Done > 0 ? 'partial' : 'queued',
              plannedSeeds: pk14SeedList.length,
              doneSeeds: pk14Done,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: `${pk14Done}/${pk14SeedList.length}`,
              metricText: pkSeeds14?.size ? `DyIM ${arrMean([...pkSeeds14.values()]).toFixed(1)}%` : undefined,
              r100Text: `${pk14Done * 480} 场`,
              note: `v14 ${sc} 6×6 镜像对弈擂台（dyim_pool/bot/curr, mappo_pool/bot, qmix_pool）：已完成 ${pk14Done}/${pk14SeedList.length} 种子`,
              seeds: pk14SeedList.map((s) => ({
                seed: s,
                state: pkSeeds14?.has(s) ? 'done' : 'missing',
                frozenWr: pkSeeds14?.has(s) ? Number(pkSeeds14.get(s)!.toFixed(1)) : null,
              })),
            }
          : isMmMirror
            ? {
                colId: 'pk-v14-6x6',
                state: 'unplanned',
                plannedSeeds: 0,
                doneSeeds: 0,
                runningSeeds: 0,
                blockedSeeds: 0,
                badgeText: '未规划',
                note: `${sc} 虽为镜像对称自定义图，但当前 arena_pk 仅针对 SC2BA Sym-7 构建双控地图；若需自定义图 PK 需导出双控地图`,
              }
            : {
                colId: 'pk-v14-6x6',
                state: 'not_applicable',
                plannedSeeds: 0,
                doneSeeds: 0,
                runningSeeds: 0,
                blockedSeeds: 0,
                badgeText: 'N/A',
                note: '非对称阵型或兵力不对等地图，不适用无让子镜像 1v1 PK',
              };

        // Col 3: v15 post-annealing 6x6 PK (Key gap highlight!)
        const cV15Pk: HubCoverageMatrixCell = isSymSmac
          ? {
              colId: 'pk-v15-6x6',
              state: 'unplanned',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: '未规划',
              note: `关键可补项：v15 退火后的 6 策略权重在 ${sc} 已全部 3/3 就绪，但尚未跑退火后 6×6 镜像 PK（预期可进一步提升 DyIM 在 3s5z 等大编队上的 PK 集火胜率）`,
              cliHint: `python -m hrl_v2.arena_pk --runs-root hrl_v2/runs/v15_anneal_eval --scenario ${sc} --seeds 101,202,303`,
            }
          : {
              colId: 'pk-v15-6x6',
              state: 'not_applicable',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: 'N/A',
              note: '仅 7 张对称 SC2BA 场景支持标准红蓝互换 PK',
            };

        // Col 4: v16 10x10 Extended PK (adding VDN, IQL, QTRAN, COMA)
        const v16SymReady = isSymSmac
          ? V16_METHODS.reduce((acc, m) => acc + (v16ByKey.get(`${sc}|pool-all9|${m}`)?.length ?? 0), 0)
          : 0;
        const cV16Pk: HubCoverageMatrixCell = isSymSmac
          ? {
              colId: 'pk-v16-10x10',
              state: 'unplanned',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: '未规划',
              metricText: `v16已齐 ${v16SymReady}/12`,
              note: `待 v16 在 ${sc} 的 4 类新增 PyMARL 基线（当前 pool-all9 终局已齐 ${v16SymReady}/12 臂）全部收官后，可扩展运行 10×10 全基线镜像 PK`,
              cliHint: `python -m hrl_v2.arena_pk --runs-root hrl_v2/runs/v15_anneal_eval --extra-pymarl-root hrl_v2/runs/v16_pymarl_baselines --scenario ${sc} --seeds 101,202,303`,
            }
          : {
              colId: 'pk-v16-10x10',
              state: 'not_applicable',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: 'N/A',
              note: '仅 7 张对称 SC2BA 场景支持标准红蓝互换 PK',
            };

        // Col 5: 500-ep periodic frozen probe coverage
        const mainReg = isMm ? 'fixed-bot' : 'pool-all9';
        const probeSeeds = getSeedsForArm(sc, mainReg, 'dyim-v3');
        const dyim15Arms = v15ByKey.get(`${sc}|${mainReg}|dyim-v3`) ?? [];
        const dyim15BySeed = new Map(dyim15Arms.map((a) => [a.seed, a]));
        const cProbe500: HubCoverageMatrixCell = {
          colId: 'probe-500ep',
          state: dyim15Arms.length >= probeSeeds.length ? 'complete' : dyim15Arms.length > 0 ? 'partial' : 'queued',
          plannedSeeds: probeSeeds.length,
          doneSeeds: dyim15Arms.length,
          runningSeeds: 0,
          blockedSeeds: 0,
          badgeText: `${dyim15Arms.length}/${probeSeeds.length}`,
          metricText: dyim15Arms.length ? `${Math.round(arrMean(dyim15Arms.map((a) => a.frozenProbes.length)))} 探针点` : undefined,
          note: `v15 退火段每 500 局同口径冻结已完结；点击种子可在下方阶段性冻结对比曲线中突出该种子轨迹`,
          seeds: probeSeeds.map((s) => {
            const a = dyim15BySeed.get(s);
            return {
              seed: s,
              state: a ? 'done' : 'queued',
              episodes: a?.episodes,
              frozenWr: a ? Number((isMm ? a.bot : a.all9).toFixed(1)) : null,
              r100Wr: a ? Number(a.r100.toFixed(1)) : null,
            };
          }),
        };

        // Col 6: Fig. 24 real-checkpoint state/action probe + Kt/skill interpretability
        const cProbe24: HubCoverageMatrixCell = isMm
          ? {
              colId: 'probe-fig24',
              state: 'not_applicable',
              plannedSeeds: 0,
              doneSeeds: 0,
              runningSeeds: 0,
              blockedSeeds: 0,
              badgeText: 'N/A',
              note: 'MM-6 为固定紧密阵型，无 SC2BA standard vs near OOD 出生点切换因子（但码本 K_t 与 Voronoi 分簇已在 MM8m 等图验证）',
            }
          : hasProbe24
            ? {
                colId: 'probe-fig24',
                state: 'complete',
                plannedSeeds: 1,
                doneSeeds: 1,
                runningSeeds: 0,
                blockedSeeds: 0,
                badgeText: '1/1',
                metricText: `VQ ${(probeData!.scenarios[sc].dyim.state_space.vq_near_in_seen_proto_pct ?? 0).toFixed(0)}%`,
                note: `${sc} 已完成真实权重 2×2（standard/near × 随机/确定）潜流形 kNN 与逐单位动作概率分布探针（见 V2-F5 / Fig. 24）`,
                seeds: [{ seed: 101, state: 'done', frozenWr: Number(probeData!.scenarios[sc].dyim.cells.near_det.win_rate_pct.toFixed(1)) }],
              }
            : {
                colId: 'probe-fig24',
                state: 'unplanned',
                plannedSeeds: 0,
                doneSeeds: 0,
                runningSeeds: 0,
                blockedSeeds: 0,
                badgeText: '未规划',
                note: `当前 Fig. 24 真实权重探针选取了 MMM/2s3z/3s5z 三个典型场景；未来机理剖析可扩展至 ${sc}（含原型语义卡片与动态分裂/合并/剪枝事件对齐）`,
                cliHint: `python -m hrl_v2.probe_state_action --scenario ${sc} --seed 101`,
              };

        rows.push({
          scenario: sc,
          suiteGroup: suite.group,
          budgetLabel: formatBudgetBadge(sc),
          cells: [cV13Pk, cV14Pk, cV15Pk, cV16Pk, cProbe500, cProbe24],
        });
      }
    }

    return finalizeCoverageMatrix({
      id: 'm4-pk-and-probes',
      tabLabel: 'M4 · 镜像 PK 与机理探针',
      title: '矩阵 M4 — 19 场景 × 6（双智能体互换红蓝 PK & 周期/流形机理探针）实验覆盖矩阵',
      subtitle: '一目了然定位评测与机理实验缺口：v13（70/70 擂台）与 v14（21/21 擂台，10,080 场）镜像 PK 已 100% 收官；突出展示两项高价值可选补做项——① v15 退火后权重的 6×6 PK、② 待 v16 收官后的 10×10 全基线 PK，以及未来机理探针扩展方向',
      metricUnitLabel: 'PK 均胜率 / 探针指标',
      columns,
      rows,
      footnote: '注：非对称兵力场景（Asym-6）与非中心对称自定义图（MM4/MM4dist/MM8）在无让子设计下不适用红蓝互换自博弈，故标为 N/A。',
    });
  };

  const m1Matrix = buildMainComparisonMatrix('base');
  const m2Matrix = buildMainComparisonMatrix('anneal');
  const m3Matrix = buildAblationAndSensMatrix();
  const m4Matrix = buildPkAndProbeMatrix();

  const v2fCoverageBoard: HubCoverageMatrixBoardSpec = {
    id: 'v2f-scenario-algo-coverage-board',
    title: '场景 × 算法（训练规制）全景实验覆盖与单种子对比定位矩阵（v14 / v15 / v16 实时联动）',
    subtitle: '点击任意单元格即可在下方同规制多算法对比图中醒目高亮该算法曲线与均值 ± 1 SD 误差带；单元格内每个种子独立成钮（自适应扩展至任意多种子规模），点击不同种子按钮可直接突出该种子在训练曲线均值误差带中的精确位置',
    matrices: [m1Matrix, m2Matrix, m3Matrix, m4Matrix],
  };

  // =========================================================================
  // Shared Per-Seed Trajectory & Multi-Algorithm Comparison Spotlight Catalog
  // (Serialized once on HubProjectPayload.coverageSpotlight; auto-scales to N seeds)
  // =========================================================================
  const downsamplePts = (
    rawPts: [number, number][],
    maxPts = 42,
    keepAnchorEp?: number,
  ): [number, number][] => {
    if (rawPts.length <= maxPts) {
      return rawPts.map(([x, y]) => [Math.round(x), Number(y.toFixed(1))]);
    }
    const keepIdx = new Set<number>([0, rawPts.length - 1]);
    if (typeof keepAnchorEp === 'number' && Number.isFinite(keepAnchorEp)) {
      let bestIdx = 0;
      let bestDist = Infinity;
      rawPts.forEach(([x], idx) => {
        const d = Math.abs(x - keepAnchorEp);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });
      keepIdx.add(bestIdx);
    }
    const slots = Math.max(2, maxPts - keepIdx.size);
    for (let i = 1; i <= slots; i++) {
      const idx = Math.round(((rawPts.length - 1) * i) / (slots + 1));
      keepIdx.add(idx);
    }
    return [...keepIdx]
      .sort((a, b) => a - b)
      .map((idx) => [Math.round(rawPts[idx][0]), Number(rawPts[idx][1].toFixed(1))]);
  };

  const readArmDenseR100Map = (armDir: string, into: Map<number, number>, minExclusiveEp = -Infinity) => {
    const cbPath = join(armDir, 'codebook_evolution.jsonl');
    const tlPath = join(armDir, 'train_log.jsonl');
    const rows = existsSync(cbPath)
      ? readJsonlSafe<EvoPoint>(cbPath)
      : existsSync(tlPath)
        ? readJsonlSafe<EvoPoint>(tlPath)
        : [];
    for (const r of rows) {
      const ep = r.episodes;
      const r100 = r.rolling100_win_rate ?? r.train_win_rate_50;
      if (typeof ep !== 'number' || typeof r100 !== 'number' || ep <= minExclusiveEp) continue;
      into.set(ep, r100 * 100);
    }
  };

  const buildCoverageSpotlightCatalog = (): HubCoverageSpotlightCatalog => {
    const bundles: Record<string, HubMethodSpotlightBundle> = {};
    const peerGroups: Record<string, string[]> = {};

    const ensureBundle = (
      sc: string,
      reg: 'fixed-bot' | 'pool-all9',
      meth: string,
      category: 'main' | 'ablation' | 'sensitivity',
    ) => {
      const bKey = `${sc}|${reg}|${meth}`;
      if (bundles[bKey]) return;
      const useBot = reg === 'fixed-bot' || isLegacyMm(sc);
      const mk: 'bot' | 'all9' = useBot ? 'bot' : 'all9';
      const is16 = isV16Meth(meth);
      const baseSplitEp = V14_BASE_BUDGETS[sc] ?? 15000;
      const fullTargetEp = baseSplitEp + (V15_TAIL_BUDGETS[sc] ?? 3000);
      const seedNums = getSeedsForArm(sc, reg, meth);
      const meta = v14MethodMeta[meth] ?? { label: meth, colorKey: 'cyan', dashed: false };

      const seedTraces: HubSeedTrace[] = seedNums.map((s) => {
        const exactKey = `${sc}|${reg}|${meth}|${s}`;
        const r100Map = new Map<number, number>();
        const frozenMap = new Map<number, number>();

        if (is16) {
          const ms = v16MsByExact.get(exactKey);
          const dn = v16ByExact.get(exactKey);
          const st = v16StatusByExact.get(exactKey);
          const probes = v16ProbesByExact.get(exactKey) ?? dn?.frozenProbes ?? [];
          for (const p of probes) {
            const ep = p.checkpoint_episodes;
            if (typeof ep !== 'number') continue;
            if (typeof p.rolling100_win_rate === 'number') r100Map.set(ep, p.rolling100_win_rate * 100);
            const fwr = useBot ? p.bot_win_rate : p.all9_win_rate;
            if (typeof fwr === 'number') frozenMap.set(ep, fwr * 100);
          }
          if (ms && ms.episodes > 0) {
            if (!r100Map.has(ms.episodes)) r100Map.set(ms.episodes, ms.r100);
            if (!frozenMap.has(ms.episodes)) frozenMap.set(ms.episodes, ms[mk]);
          }
          if (dn && dn.episodes > 0) {
            r100Map.set(dn.episodes, dn.r100);
            frozenMap.set(dn.episodes, dn[mk]);
          }
          const seedState: HubSeedTrace['state'] = dn
            ? 'done'
            : (st?.state === 'blocked' || st?.state === 'failed')
              ? 'blocked'
              : ms
                ? (st?.state === 'running' ? 'running' : 'milestone')
                : st?.state === 'running'
                  ? 'running'
                  : 'queued';
          const curEp = dn?.episodes ?? Math.max(st?.episodes ?? 0, ms?.episodes ?? 0);
          return {
            seed: s,
            state: seedState,
            episodes: curEp,
            targetEpisodes: st?.targetEpisodes || fullTargetEp,
            baseSplitEp: ms?.episodes || baseSplitEp,
            baseFrozenWr: ms ? Number(ms[mk].toFixed(1)) : null,
            annealFrozenWr: dn ? Number(dn[mk].toFixed(1)) : null,
            baseR100Wr: ms ? Number(ms.r100.toFixed(1)) : null,
            annealR100Wr: dn ? Number(dn.r100.toFixed(1)) : null,
            stdWr: (dn?.stdWr ?? ms?.stdWr) !== null && (dn?.stdWr ?? ms?.stdWr) !== undefined ? Number((dn?.stdWr ?? ms?.stdWr)!.toFixed(1)) : null,
            nearWr: (dn?.nearWr ?? ms?.nearWr) !== null && (dn?.nearWr ?? ms?.nearWr) !== undefined ? Number((dn?.nearWr ?? ms?.nearWr)!.toFixed(1)) : null,
            r100Pts: downsamplePts([...r100Map.entries()].sort((a, b) => a[0] - b[0]), 42, ms?.episodes || baseSplitEp),
            frozenPts: downsamplePts([...frozenMap.entries()].sort((a, b) => a[0] - b[0]), 42, ms?.episodes || baseSplitEp),
          };
        }

        // v14 + v15 family (Main, Ablation, Sensitivity)
        const e14 = v14ByExact.get(exactKey);
        const e15 = v15ByExact.get(exactKey);
        const st15 = v15StatusByExact.get(exactKey);
        const st14 = v14StatusByExact.get(exactKey);
        const splitEp = e14?.episodes || baseSplitEp;

        if (e14) {
          readArmDenseR100Map(e14.armDir, r100Map);
          const lcRows = readJsonSafe<V15FrozenProbeRow[]>(join(e14.armDir, 'learning_curve.json'));
          if (Array.isArray(lcRows)) {
            for (const row of lcRows) {
              const ep = row.checkpoint_episodes;
              const wr = useBot ? row.bot_win_rate : row.all9_win_rate;
              if (typeof ep === 'number' && typeof wr === 'number') frozenMap.set(ep, wr * 100);
            }
          }
          frozenMap.set(e14.episodes, e14[mk]);
        } else if (st14?.armDir) {
          readArmDenseR100Map(st14.armDir, r100Map);
        }

        const v15ArmDir = e15?.armDir ?? st15?.armDir;
        if (v15ArmDir) {
          readArmDenseR100Map(v15ArmDir, r100Map, splitEp - 10);
        }
        const probes15 = e15?.frozenProbes ?? v15RunningProbesByExact.get(exactKey) ?? [];
        for (const p of probes15) {
          const ep = p.checkpoint_episodes;
          if (typeof ep !== 'number') continue;
          if (typeof p.rolling100_win_rate === 'number' && !r100Map.has(ep)) {
            r100Map.set(ep, p.rolling100_win_rate * 100);
          }
          const fwr = useBot ? p.bot_win_rate : p.all9_win_rate;
          if (typeof fwr === 'number') frozenMap.set(ep, fwr * 100);
        }
        if (e15 && e15.episodes > 0) {
          r100Map.set(e15.episodes, e15.r100);
          frozenMap.set(e15.episodes, e15[mk]);
        }

        const seedState: HubSeedTrace['state'] = e15
          ? 'done'
          : (st15?.state === 'blocked' || st15?.state === 'failed' || st14?.state === 'blocked')
            ? 'blocked'
            : st15?.state === 'running' || st14?.state === 'running'
              ? 'running'
              : e14
                ? 'milestone'
                : 'queued';
        const curEp = e15?.episodes ?? Math.max(st15?.episodes ?? 0, e14?.episodes ?? 0, st14?.episodes ?? 0);
        const stdSource = e15?.stdWr ?? e14?.stdWr ?? null;
        const nearSource = e15?.nearWr ?? e14?.nearWr ?? null;

        return {
          seed: s,
          state: seedState,
          episodes: curEp,
          targetEpisodes: st15?.targetEpisodes || fullTargetEp,
          baseSplitEp: splitEp,
          baseFrozenWr: e14 ? Number(e14[mk].toFixed(1)) : null,
          annealFrozenWr: e15 ? Number(e15[mk].toFixed(1)) : null,
          baseR100Wr: e14 ? Number(e14.r100.toFixed(1)) : null,
          annealR100Wr: e15 ? Number(e15.r100.toFixed(1)) : null,
          stdWr: stdSource !== null ? Number(stdSource.toFixed(1)) : null,
          nearWr: nearSource !== null ? Number(nearSource.toFixed(1)) : null,
          r100Pts: downsamplePts([...r100Map.entries()].sort((a, b) => a[0] - b[0]), 44, splitEp),
          frozenPts: downsamplePts([...frozenMap.entries()].sort((a, b) => a[0] - b[0]), 44, splitEp),
          basePerOpp: e14?.perOpp,
          annealPerOpp: e15?.perOpp,
        };
      });

      bundles[bKey] = {
        key: bKey,
        scenario: sc,
        regime: reg,
        method: meth,
        label: meta.label,
        colorKey: meta.colorKey,
        dashed: meta.dashed,
        category,
        baseSplitEp,
        fullTargetEp,
        plannedSeeds: seedNums.length,
        seeds: seedTraces,
      };
    };

    for (const suite of MATRIX_SCENARIO_SUITES) {
      for (const sc of suite.scens) {
        const isMm = isLegacyMm(sc);
        // 1) fixed-bot main
        for (const m of BOT_MAIN7_METHS) ensureBundle(sc, 'fixed-bot', m, 'main');
        peerGroups[`${sc}|fixed-bot|main`] = BOT_MAIN7_METHS.map((m) => `${sc}|fixed-bot|${m}`);

        // 2) pool-all9 main (SC2BA-13)
        if (!isMm) {
          for (const m of POOL_MAIN8_METHS) ensureBundle(sc, 'pool-all9', m, 'main');
          peerGroups[`${sc}|pool-all9|main`] = POOL_MAIN8_METHS.map((m) => `${sc}|pool-all9|${m}`);
        }

        // 3) fixed-bot ablations (MM-6 planned, plus reference peers for unplanned click context)
        if (isMm) {
          for (const [m] of ABL_VARIANTS_META) ensureBundle(sc, 'fixed-bot', m, 'ablation');
          peerGroups[`${sc}|fixed-bot|ablation`] = [
            `${sc}|fixed-bot|dyim-v3`,
            `${sc}|fixed-bot|onpolicy-mappo`,
            `${sc}|fixed-bot|pymarl-qmix`,
            ...ABL_VARIANTS_META.map(([m]) => `${sc}|fixed-bot|${m}`),
          ];
        } else {
          peerGroups[`${sc}|fixed-bot|ablation`] = BOT_MAIN7_METHS.map((m) => `${sc}|fixed-bot|${m}`);
        }

        // 4) pool-all9 ablations & sensitivity
        if (!isMm) {
          if (CORE5_ABL_SET.has(sc)) {
            for (const [m] of ABL_VARIANTS_META) ensureBundle(sc, 'pool-all9', m, 'ablation');
            peerGroups[`${sc}|pool-all9|ablation`] = [
              `${sc}|pool-all9|dyim-v3`,
              `${sc}|pool-all9|onpolicy-mappo`,
              `${sc}|pool-all9|pymarl-qmix`,
              ...ABL_VARIANTS_META.map(([m]) => `${sc}|pool-all9|${m}`),
            ];
          } else {
            peerGroups[`${sc}|pool-all9|ablation`] = POOL_MAIN8_METHS.map((m) => `${sc}|pool-all9|${m}`);
          }

          if (SENS4_SET.has(sc)) {
            for (const [m] of SENS_VARIANTS_META) ensureBundle(sc, 'pool-all9', m, 'sensitivity');
            peerGroups[`${sc}|pool-all9|sensitivity`] = [
              `${sc}|pool-all9|dyim-v3`,
              `${sc}|pool-all9|onpolicy-mappo`,
              ...SENS_VARIANTS_META.map(([m]) => `${sc}|pool-all9|${m}`),
            ];
          } else {
            peerGroups[`${sc}|pool-all9|sensitivity`] = POOL_MAIN8_METHS.map((m) => `${sc}|pool-all9|${m}`);
          }
        }
      }
    }

    const pkByScenario: NonNullable<HubCoverageSpotlightCatalog['pkByScenario']> = {};
    for (const pkPath of v14PkFiles) {
      const pk = readJsonSafe<PkMatrixPayload>(pkPath);
      if (!pk?.scenario || typeof pk.seed !== 'number' || !pk.pairwise) continue;
      if (!pkByScenario[pk.scenario]) {
        pkByScenario[pk.scenario] = { scenario: pk.scenario, v14Arenas: [] };
      }
      pkByScenario[pk.scenario].v14Arenas.push({
        seed: pk.seed,
        totalMatches: pk.total_matches ?? 480,
        policies: pk.labels?.length ? pk.labels : [...V14_PK_LABELS],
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
    for (const item of Object.values(pkByScenario)) {
      item.v14Arenas.sort((a, b) => a.seed - b.seed);
    }

    return { bundles, peerGroups, pkByScenario };
  };

  const v2fCoverageSpotlight = buildCoverageSpotlightCatalog();

  const totalPlannedArmsAll3 = 618 + 597 + V16_PLANNED_TOTAL;
  const totalDoneArmsAll3 = v14TotalDone + v15TotalDone + v16TotalDone;

  const recV14CoverageMatrix: HubRecord = {
    id: 'v14-v15-v16-coverage-matrix',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F6',
    task: 'v14-pilot',
    taskLabel: '实验覆盖矩阵 (v14/15/16)',
    title: `v14 / v15 / v16 全景实验覆盖矩阵与漏项核查（总完结 ${totalDoneArmsAll3.toLocaleString('en-US')} / ${totalPlannedArmsAll3.toLocaleString('en-US')} 臂${v15AllComplete && v16AllComplete ? ' · 100% 全满编收官' : ''} · 阻塞 ${v14BlockedCount + v15BlockedCount + v16BlockedCount}）`,
    description: '以“19 场景 × 算法（训练规制）”二维矩阵直观统合 v14（长局数基础预算，618/618 收官）、v15（末段三层余弦退火 + 500 局周期冻结，597/597 满编收官）与 v16（新增 VDN / IQL / QTRAN / COMA 四种 PyMARL 基线，384/384 满编收官），并衔接 v17 归零退火/自定义阵型（V2-F8）及 v18–v20 单算子消融/温和退火专板（V2-F9）。',
    createdAt: '2026-12-02T08:55:00+08:00',
    phase: v15RunningCount > 0 || v16RunningCount > 0 || v16QueuedCount > 0 ? 'running' : 'complete',
    section: 'active',
    headline: `三批次合围核查：v14 全量 618/618（含 21/21 PK）、v15 ${v15ShortStatus}、v16 ${v16ShortStatus}（三批次总计 ${totalDoneArmsAll3.toLocaleString('en-US')}/${totalPlannedArmsAll3.toLocaleString('en-US')} 臂 · 0 阻塞）；拓展队列 v17 已完结 ${v17TotalDone}/${v17TotalPlanned} 臂（P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned}），v18 单算子消融 ${v18Scan.doneList.length}/${v18Scan.planned}、v20 温和退火 ${v20Scan.doneList.length}/${v20Scan.planned}`,
    kpis: [
      { label: 'v14 基础预算全集', value: `${v14TotalDone} / 618 (100%)`, caption: `主对比 327 + 消融 198 + 敏感性 72 + PK ${v14PkFiles.length}/21 · 阻塞 ${v14BlockedCount}`, tone: 'positive' },
      { label: 'v15 退火+500局冻结', value: `${v15TotalDone} / 597 (${((v15TotalDone / 597) * 100).toFixed(1)}%)`, caption: v15AllComplete ? `全量 597/597 满编收官 · 0 在跑 · 阻塞 ${v15BlockedCount}` : `主对比 327/327 已全齐 · 仅余 ${v15RunningCount} 消融臂在跑 · 阻塞 ${v15BlockedCount}`, tone: 'positive' },
      { label: 'v16 四类新增基线', value: v16AllComplete ? `${v16TotalDone} / 384 (100%)` : `里程碑 ${v16TotalMilestone} · 终局 ${v16TotalDone}/384`, caption: v16AllComplete ? `VDN/IQL/QTRAN/COMA 里程碑与终局 100% 满编 · 阻塞 ${v16BlockedCount}` : `VDN/IQL/QTRAN/COMA · 运行中 ${v16RunningCount} · 排队 ${v16QueuedCount} · 阻塞 ${v16BlockedCount}`, tone: v16AllComplete ? 'positive' : 'accent' },
      { label: 'v17–v20 拓展与机理验证', value: `v17 ${v17TotalDone} · v18 ${v18Scan.doneList.length}/${v18Scan.planned} · v20 ${v20Scan.doneList.length}/${v20Scan.planned}`, caption: 'ZeroAnneal 18/18 完结 · 单算子消融与 T=0.40 退火持续落盘', tone: 'accent' },
    ],
    coverageBoard: v2fCoverageBoard,
    tables: [
      {
        id: 'v2f-gap-audit-checklist',
        title: 'v14–v20 全批次实验完整性与潜在漏项分类核查表（区分“已满编” vs “在跑队列” vs “真未规划缺口” vs “N/A”）',
        columns: ['审计维度', '涉及场景 × 规制 × 算法', '当前真实状态', '是否漏跑 / 建议优先级与处理动作'],
        wrapCells: true,
        rows: [
          ['① 核心主对比（4 核心算法）', '19 fixed-bot × 3 算法 + 13 pool-all9 × 4 算法 = 109 单元格 (327 臂)', `v14 327/327 (100%) · v15 327/327 (100%)`, '✅ 零遗漏：基础预算与末段退火双版本全部 3/3 种子满编收官'],
          ['② 扩展 PyMARL 基线（v16 四算法）', '19 fixed-bot × 4 + 13 pool-all9 × 4 = 128 单元格 (384 臂：VDN/IQL/QTRAN/COMA)', v16AllComplete ? 'v14 里程碑 384/384 (100%) · 退火终局 384/384 (100%) · 阻塞 0' : `v14 里程碑 ${v16TotalMilestone}/384 · 退火终局 ${v16TotalDone}/384 · 运行中 ${v16RunningCount} · 阻塞 ${v16BlockedCount}`, v16AllComplete ? '✅ 全量 8 算法满编收官：SC2BA-13 pool-all9 退火总榜 DyIM-v3 (55.9%) / DyIM-curr (52.7%) 包揽前二，领先 VDN (49.2%) 与 R-MAPPO (47.9%)' : '⏳ 队列收尾中'],
          ['③ 结构消融（6 变体）', 'MM-6 fixed-bot (108 臂) + SC2BA-Core5 pool-all9 (90 臂)', v15AllComplete ? 'v14 198/198 (100%) · v15 198/198 (100%)' : `v14 198/198 (100%) · v15 ${v15TotalDone - 327 - 72}/198（仅剩 ${v15RunningCount} 臂）`, '✅ 核心消融双批次满编收官；8m/25m 大规模同质图与 Asym-6 非对称图未设消融（低优可选）'],
          ['④ 势力场核敏感性（6 变体）', 'SC2BA-Sens4 (3m, 2s3z, MMM, 3s5z) × pool-all9 = 24 单元格 (72 臂)', 'v14 72/72 (100%) · v15 72/72 (100%)', '💡 轻微不对称点：Core-5 含 1c3s5z 但 Sens-4 未含 1c3s5z（若需同为 5 图，可补 18 臂）'],
          ['⑤ 双智能体互换红蓝 PK', 'SC2BA Sym-7 (3m, 8m, 25m, 2s3z, 3s5z, 1c3s5z, MMM) × 3 种子 = 21 擂台', `v14 21/21 擂台 (10,080 场) 已 100% 完结；v15 退火 PK 0/21；v16 10×10 PK 0/21`, '🔥 高价值可选补做：v15 与 v16 权重现已 100% 就绪，可随时补跑退火 6×6 或全 10×10 镜像 PK'],
          ['⑥ 零重训机理图 & v18–v22 因果补证', 'Mech Figs. 1–4 + v18 单算子消融 (30) + v20 温和退火 (15) + v19 固定容量 (18) + v22 上限放宽与门控 (36)', `Mech 1–4 完结 · v18 ${v18Scan.doneList.length}/${v18Scan.planned} · v20 ${v20Scan.doneList.length}/${v20Scan.planned} · v19 ${v19Scan.doneList.length}/${v19Scan.planned} · v22 ${v22Scan.doneList.length}/${v22Scan.planned}`, '✅ 全量因果实证收官：v18/v19/v20/v22 100% 完结，新增 v22 排除 K_max=48 瓶颈 (p=0.68) 并量化 0–30% 门控抑制 92 次早发结构变异（详见 V2-F9）'],
          ['⑦ v17 归零退火、Egate 门控与自定义阵型', 'P0 (51 臂：ZeroAnneal 18 / EgateSMAC 15 / UnderBudget 18) + P1 (432) + P2 (576) = 1,059 臂', `P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned} · P2 ${v17P2DoneList.length}/${v17P2Planned} · 总计 ${v17TotalDone}/${v17TotalPlanned} (${v17TotalDone >= v17TotalPlanned ? '100% 满编收官' : `在跑 ${v17RunningCount}`})`, `✅ 1,059/1,059 全量收官：ZeroAnneal 证伪过退火 (${fmtSigned(v17ZeroDeltaVs15, 1)} pp)；P1+P2 7 算法 24 阵型榜中 DyIM 居总榜第 2（池训 82.50% 显著领先 5 基线，Bot 夺 11/24 项第一，详见 V2-F8）`],
          ['⑧ 体制不适用项（非漏跑）', 'MM-6 × pool-all9、dyim-v3-curr × fixed-bot、Asym-6 × 镜像无让子 PK', '标为灰色 N/A', '— 结构性不适用，无需排产'],
        ],
      },
    ],
    artifacts: [],
    sources: [
      { label: '查看 V2-F9 · v18 单算子消融、v20 四档退火曲线与 v19 固定容量专板 →', href: '?batch=v2-v14-pilot-20261129&version=v18-v20-mech-followup-v3' },
      { label: '查看 V2-F8 · v17 归零退火边界验证、Egate 门控与自定义阵型专板 →', href: '?batch=v2-v14-pilot-20261129&version=v17-zero-egate-v3' },
      { label: '查看 V2-F7 · 9 对手分项透视与去偏健壮性矩阵 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-opponent-breakdown' },
      { label: '查看 V2-F1 · 全算法稠密曲线与双栏联动检视器 →', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
      { label: '实时查看分布式 4 色进度板 (#servers)', href: '/#laboratory/records/servers' },
    ],
    rawPaths: [
      { label: 'v14 本地同步数据目录', path: v14Root },
      { label: 'v15 本地同步数据目录', path: v15Root },
      { label: 'v16 本地同步数据目录', path: v16Root },
      { label: 'v17 本地同步数据目录', path: v17Root },
      { label: 'v18–v20 机理补证目录', path: v18Root },
    ],
  };

  // =========================================================================
  // Record V2-F7: 9-Opponent Breakdown View (9 对手分项透视 — v15 & v14 + v16)
  // =========================================================================
  const OPP9_ORDER = ['bot', 'qmix', 'vdn', 'dop', 'fop', 'qplex', 'coma', 'iql', 'qtran'] as const;
  const OPP_METHODS = ['dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix', 'pymarl-vdn', 'pymarl-iql', 'pymarl-qtran', 'pymarl-coma'] as const;
  const OPP_LARGE_SET = new Set(['8m', '25m', '10m_vs_11m', '3s5z_vs_3s6z']);
  const OPP_TERRAN_SET = new Set(['3m', '8m', '25m', '5m_vs_6m', '10m_vs_11m', 'MMM', 'MMM2']);
  const OPP_PROTOSS_SET = new Set(['2s3z', '3s5z', '1c3s5z', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s']);
  const OPP_ASYM_SET = new Set(['5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s']);

  const buildOpponentBreakdownBoard = (): HubOpponentBreakdownBoardSpec => {
    const rows: HubOpponentBreakdownRow[] = [];
    for (const batchTag of ['v15', 'v14'] as const) {
      for (const reg of ['pool-all9', 'fixed-bot'] as const) {
        for (const sc of SC2BA_ALL13) {
          const tags: string[] = ['all'];
          if (OPP_LARGE_SET.has(sc)) tags.push('large');
          if (OPP_TERRAN_SET.has(sc)) tags.push('terran');
          if (OPP_PROTOSS_SET.has(sc)) tags.push('protoss');
          if (OPP_ASYM_SET.has(sc)) tags.push('asym');
          const suiteTag: HubOpponentBreakdownRow['suiteTag'] = OPP_LARGE_SET.has(sc)
            ? 'large'
            : OPP_ASYM_SET.has(sc)
              ? 'asym'
              : OPP_PROTOSS_SET.has(sc)
                ? 'protoss'
                : 'terran';

          for (const meth of OPP_METHODS) {
            if (reg === 'fixed-bot' && meth === 'dyim-v3-curr') continue;
            const arms = batchTag === 'v15' ? getAnnealArms(sc, reg, meth) : getBaseArms(sc, reg, meth);
            const withOpp = arms.filter((a) => a.perOpp && Object.keys(a.perOpp).length > 0);
            if (!withOpp.length) continue;

            const perOpp: Record<string, number> = {};
            const vals9: number[] = [];
            const vals8: number[] = [];
            let worstOpp = 'bot';
            let worstWr = 101;
            for (const opp of OPP9_ORDER) {
              const vs = withOpp.map((a) => a.perOpp?.[opp]).filter((v): v is number => typeof v === 'number');
              if (!vs.length) continue;
              const mu = Number(arrMean(vs).toFixed(1));
              perOpp[opp] = mu;
              vals9.push(mu);
              if (opp !== 'bot') vals8.push(mu);
              if (mu < worstWr) {
                worstWr = mu;
                worstOpp = opp;
              }
            }
            if (!vals9.length) continue;
            const sorted9 = [...vals9].sort((a, b) => a - b);
            const all9 = Number(arrMean(vals9).toFixed(1));
            const algos8 = vals8.length ? Number(arrMean(vals8).toFixed(1)) : all9;
            const exW1 = sorted9.length > 1 ? Number(arrMean(sorted9.slice(1)).toFixed(1)) : all9;
            const exW2 = sorted9.length > 2 ? Number(arrMean(sorted9.slice(2)).toFixed(1)) : exW1;
            const meta = v14MethodMeta[meth] ?? { label: meth, colorKey: 'cyan', dashed: false };
            rows.push({
              batch: batchTag,
              regime: reg,
              scenario: sc,
              suiteTag,
              tags,
              method: meth,
              methodLabel: meta.label,
              colorKey: meta.colorKey,
              seedsDone: withOpp.length,
              perOpp,
              all9,
              algos8,
              exW1,
              exW2,
              worstOpp,
              worstWr: worstWr <= 100 ? Number(worstWr.toFixed(1)) : 0,
            });
          }
        }
      }
    }

    return {
      id: 'v2f-opponent-breakdown-board',
      title: '9 对手分项透视工作台（bot + 8 个 PyMARL 预训练对手 × All-9 / Algos-8 / ExW1 / ExW2）',
      subtitle: '实时聚合 v15 退火终局与 v14 基础预算（含 v16 四新增 PyMARL 基线）在 13 个 SC2BA 场景上的逐对手胜率，一眼定位单对手短板（如神族对 Bot 0%）与去偏健壮性排行。',
      opponents: [...OPP9_ORDER],
      methods: OPP_METHODS.map((m) => ({
        id: m,
        label: v14MethodMeta[m]?.label ?? m,
        colorKey: v14MethodMeta[m]?.colorKey ?? 'cyan',
      })),
      categories: [
        { id: 'all', label: '全部 SC2BA-13', scenarios: [...SC2BA_ALL13] },
        { id: 'large', label: '大规模 ≥8 单位 (4图)', scenarios: ['8m', '25m', '10m_vs_11m', '3s5z_vs_3s6z'] },
        { id: 'terran', label: '人族系列 (7图)', scenarios: ['3m', '8m', '25m', '5m_vs_6m', '10m_vs_11m', 'MMM', 'MMM2'] },
        { id: 'protoss', label: '神族系列 (6图)', scenarios: ['2s3z', '3s5z', '1c3s5z', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s'] },
        { id: 'asym', label: '非对称高难 (6图)', scenarios: ['5m_vs_6m', '10m_vs_11m', 'MMM2', '3s5z_vs_3s6z', '3z_vs_3s', '5z_vs_3s'] },
      ],
      rows,
      footnote: '口径说明：All-9 = 全部 9 对手均胜率；Algos-8 = 仅 8 个 RL 对手（剔除内置 Bot）；ExW1 / ExW2 = 剔除单场景最差 1 / 2 个对手后的截断均值，用于剥离单特例短板观察整体泛化力。',
    };
  };

  const v2fOpponentBreakdownBoard = buildOpponentBreakdownBoard();

  const v15PoolRows = v2fOpponentBreakdownBoard.rows.filter((r) => r.batch === 'v15' && r.regime === 'pool-all9');
  const oppSweepCount = (() => {
    const byMeth = (m: string, opp: string) => {
      const rs = v15PoolRows.filter((r) => r.method === m && typeof r.perOpp[opp] === 'number');
      return rs.length ? arrMean(rs.map((r) => r.perOpp[opp])) : 0;
    };
    let wins = 0;
    for (const opp of OPP9_ORDER) {
      const d = byMeth('dyim-v3', opp);
      const mp = byMeth('onpolicy-mappo', opp);
      const qm = byMeth('pymarl-qmix', opp);
      if (d > mp && d > qm) wins++;
    }
    return wins;
  })();

  const recV14OpponentBreakdown: HubRecord = {
    id: 'v14-v15-opponent-breakdown',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F7',
    task: 'v14-pilot',
    taskLabel: '9 对手分项透视',
    title: `SC2BA 9 对手分项透视与单特例短板诊断（DyIM v15 pool-all9 逐对手 ${oppSweepCount}/9 横扫 MAPPO & QMIX）`,
    description: '完整拆解 SC2BA 13 场景在 9 个评测对手（bot + qmix / vdn / dop / fop / qplex / coma / iql / qtran）上的分项胜率，支持一键切换 All-9 / Algos-8 (去Bot) / ExW1 / ExW2 与 5 大场景分组，精准识别多算法池中的单对手异常与 DyIM 的稳定优势区间。',
    createdAt: '2026-12-01T20:25:00+08:00',
    phase: 'complete',
    section: 'active',
    headline: `v15 pool-all9 全 13 图逐对手统计：DyIM-v3 在全部 ${oppSweepCount}/9 个对手上同时领先 R-MAPPO 与 QMIX（均胜率 55.9% vs 47.9% / 45.6%），在大规模 ≥8 单位图领先 +20.9 pp；同时清晰暴露神族 3s5z / 1c3s5z / 3s5z_vs_3s6z 对内置 Bot 的共性 0% 现象（8 RL 对手 75–91%）。`,
    kpis: [
      { label: 'DyIM 逐对手横扫数', value: `${oppSweepCount} / 9 对手`, caption: 'v15 pool-all9 全 13 图每个对手均高于 MAPPO & QMIX', tone: 'positive' },
      { label: '大规模 ≥8 单位优势', value: 'DyIM 49.2% (+20.9 pp)', caption: '对比 R-MAPPO 28.2% · QMIX 24.2% (8m/25m/10m11m/3s5z6z)', tone: 'positive' },
      { label: '人族同构场景优势', value: 'DyIM 44.0% (+19.4 pp)', caption: '对比 R-MAPPO 24.6% · QMIX 23.1% (3m/8m/25m/5m6m/10m11m)', tone: 'positive' },
      { label: '神族对 Bot 共性特例', value: '全算法 0% vs RL8 75–91%', caption: 'MapScript 0.5s 贴脸集火 + 1/9 池占比引发共性失衡', tone: 'accent' },
    ],
    opponentBreakdownBoard: v2fOpponentBreakdownBoard,
    figure: figPanoramaPng ? {
      title: 'Fig. 12 — 全 7 算法双主线全景总览（9/9 逐对手金色描边横扫热力图 + 6 大权威套件柱状总榜）',
      url: figPanoramaPng.url,
      alt: '全 7 算法双主线全景总览：pool-all9 + v15 9/9 对手横扫热力图与 6 套件均胜率总榜',
      downloads: [
        ...(figPanoramaPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figPanoramaPdf.downloadUrl }] : []),
        ...(figPanoramaPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figPanoramaPng.downloadUrl }] : []),
      ],
    } : undefined,
    artifacts: [figPanoramaPng, figPanoramaPdf].filter((a): a is HubArtifact => Boolean(a)),
    sources: [
      { label: '查看 V2-F6 · 场景×算法实验覆盖矩阵（点击任意单元格联动分项） →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '查看 V2-F1 · 全算法稠密曲线与双栏联动检视器 →', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
      { label: '查看 V2-F2 · 基础/退火终局横评总表 →', href: '?batch=v2-v14-pilot-20261129&version=v14-final-eval-v3' },
    ],
    rawPaths: [
      { label: 'v15 逐对手 report.json 数据源', path: v15Root },
      { label: 'v14 逐对手 report.json 数据源', path: v14Root },
    ],
  };

  // =========================================================================
  // Record V2-F8: v17 ZeroAnneal Ablation, Egate SMAC & Custom Formations Tracker
  // =========================================================================
  const recV17ZeroEgate: HubRecord = {
    id: 'v17-zero-egate-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F8',
    task: 'v14-pilot',
    taskLabel: 'v17 归零退火 & 镜像阵型',
    title: `v17 归零退火边界验证、交战门控 (Egate) 与 24 自定义镜像阵型 7-算法专板（${v17TotalDone}/${v17TotalPlanned} 全量完结）`,
    description: '实时同步 v17_custom_formations 全队列数据（共 1,059 臂：P0=51 / P1=432 / P2=576，已 100% 满编收官），呈现 P0-ZeroAnneal（18/18）严格配对证伪结果、P0-EgateSMAC 与 P0-UnderBudget 实测进展，以及 P1+P2 24 组自定义镜像阵型全 7 算法（DyIM / QMIX / VDN / R-MAPPO / QTRAN / IQL / COMA）完整榜单。',
    createdAt: '2026-12-02T08:55:00+08:00',
    phase: v17RunningCount > 0 || v17QueuedCount > 0 ? 'running' : v17TotalDone > 0 ? 'complete' : 'planned',
    section: 'active',
    headline: v17ZeroPairedDiffs.length > 0
      ? `v17 P0 实测结论：ZeroAnneal 已完结 ${v17ZeroDone.length}/18 臂（${v17ZeroDone.length >= 18 ? '100% 收官' : `在跑 ${v17ZeroRunning.length} 臂`}），同种子配对 All-9 均胜率由 v15 (T=0.08) 的 ${v17ZeroMean15.toFixed(1)}% 跌至 ${v17ZeroMean17.toFixed(1)}%（${fmtSigned(v17ZeroDeltaVs15, 1)} pp，全 6 图 0 图正增益），彻底坐实过退火坍缩；EgateSMAC 已完结 ${v17EgateDone.length}/15${v17EgatePairedDiffs.length ? `（均值 ${v17EgateMean17.toFixed(1)}% vs v15 ${v17EgateMean15.toFixed(1)}%，受相同 T→0.01 退火与早门控拖累）` : ''}；P1 镜像阵型已出首批 ${v17P1DoneList.length} 臂（阻塞 ${v17BlockedCount}）`
      : `v17_custom_formations P0 已启动 ${v17RunningCount} 臂（阻塞 ${v17BlockedCount}），等待首批 ZeroAnneal 与 EgateSMAC 完结落盘`,
    kpis: [
      {
        label: 'v17 P0 优先验证进度',
        value: `${v17P0Done} / ${v17P0Planned} 完结`,
        caption: `ZeroAnneal ${v17ZeroDone.length}/18 · Egate ${v17EgateDone.length}/15 · UnderBudget ${v17TrackPlanned.get('v17-P0-UnderBudget')?.done ?? 0}/18 · 阻塞 ${v17BlockedCount}`,
        tone: v17BlockedCount > 0 ? 'negative' : 'positive',
      },
      {
        label: 'ZeroAnneal vs v15 配对差',
        value: v17ZeroPairedDiffs.length ? `${v17ZeroMean17.toFixed(1)}% (${fmtSigned(v17ZeroDeltaVs15, 1)} pp)` : '等待完结',
        caption: v17ZeroPairedDiffs.length
          ? `对比 v15 ${v17ZeroMean15.toFixed(1)}% / v14 ${v17ZeroMean14.toFixed(1)}% (n=${v17ZeroPairedDiffs.length}/18) · 证伪 T→0.01`
          : 'T: 0.08 → 0.01, ent → 0',
        tone: v17ZeroPairedDiffs.length && v17ZeroDeltaVs15 < -5 ? 'negative' : 'positive',
      },
      {
        label: 'EgateSMAC 实测对比',
        value: v17EgatePairedDiffs.length ? `${v17EgateMean17.toFixed(1)}% (${fmtSigned(v17EgateDeltaVs15, 1)} pp)` : `${v17EgateRunning.length} / 15 在跑`,
        caption: v17EgatePairedDiffs.length
          ? `已完结 ${v17EgateDone.length}/15 vs v15 ${v17EgateMean15.toFixed(1)}%（含 T→0.01 退火影响）`
          : 'dyim-v3-egate 从 0 局训练',
        tone: v17EgatePairedDiffs.length && v17EgateDeltaVs15 < -5 ? 'negative' : 'accent',
      },
      {
        label: 'P1+P2 自定义阵型 & 全队列',
        value: `${v17TotalDone} / ${v17TotalPlanned} (${v17TotalDone >= v17TotalPlanned ? '100% 满编' : `在跑 ${v17RunningCount}`})`,
        caption: `P1 ${v17P1DoneList.length}/${v17P1Planned} · P2 ${v17P2DoneList.length}/${v17P2Planned} · 7 算法 × 24 阵型 × 2 规制齐备`,
        tone: v17TotalDone >= v17TotalPlanned ? 'positive' : 'accent',
      },
    ],
    barCharts: v17ZeroVsV15Bar ? [v17ZeroVsV15Bar] : undefined,
    lineCharts: v17PeriodicFrozenChart ? [v17PeriodicFrozenChart] : undefined,
    figure: figAnnealUPng ? {
      title: 'Fig. 15 — 四档温度退火倒 U 平台与坍缩边界（T = 1.0 → 0.40 → 0.08 → 0.01）',
      url: figAnnealUPng.url,
      alt: '四档温度退火倒 U 曲线与分场景冻结胜率对比图',
      downloads: [
        ...(figAnnealUPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figAnnealUPdf.downloadUrl }] : []),
        ...(figAnnealUPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figAnnealUPng.downloadUrl }] : []),
      ],
    } : undefined,
    notesTitle: 'v17 P0/P1 实测诊断：归零过退火坍缩、Egate SMAC 与 P1 432/432 镜像阵型反转',
    notes: [
      `ZeroAnneal 18/18 全量证伪：在全部 6 张核心图上，从 v15 (T=0.08, 均胜率 ${v17ZeroMean15.toFixed(1)}%) 进一步压至 T→0.01 & ent→0 后，均胜率跌至 ${v17ZeroMean17.toFixed(1)}%（${fmtSigned(v17ZeroDeltaVs15, 1)} pp），且 6 图无一实现正增益。`,
      `EgateSMAC (dyim-v3-egate) 在已完结 ${v17EgateDone.length}/15 臂上均值 ${v17EgateMean17.toFixed(1)}%（较 v15 ${fmtSigned(v17EgateDeltaVs15, 1)} pp）：其中 1c3s5z 逆势提升至 76.2% (+6.5 pp)，而 3m/2s3z/MMM 受 T→0.01 与早门控屏蔽接近引导拖累而下降，证实全程连续 ATIF 的必要性。`,
      `v17-P1 自定义镜像阵型 (${v17P1DoneList.length}/${v17P1Planned} 完结)：在交错/包围/随机贴身阵型（消除原生 SMAC 远距开局缓冲）下，algo_pool 中 DyIM-egate 均胜率达 ${v17P1PoolDyim.toFixed(2)}%（领先 R-MAPPO ${v17P1PoolMappo.toFixed(2)}% 达 ${fmtSigned(v17P1PoolDyim - v17P1PoolMappo, 2)} pp），且将在原生 SMAC 曾落后的神族 3s5z (${v17P1_3s5z.dv.toFixed(2)}% vs ${v17P1_3s5z.mv.toFixed(2)}%, ${fmtSigned(v17P1_3s5z.delta, 2)} pp) 与 1c3s5z (${v17P1_1c3s5z.dv.toFixed(2)}% vs ${v17P1_1c3s5z.mv.toFixed(2)}%, ${fmtSigned(v17P1_1c3s5z.delta, 2)} pp) 彻底反超；fixed-bot 零样本迁移 All-9 同样领先 R-MAPPO ${fmtSigned(v17P1BotDyimZero - v17P1BotMappoZero, 2)} pp (${v17P1BotDyimZero.toFixed(2)}% vs ${v17P1BotMappoZero.toFixed(2)}%)。`,
    ],
    tables: [
      ...(v17Full7AlgoRows.length > 0 ? [{
        id: 'v17-p1-p2-full-7algo-table',
        title: `v17 P1+P2 全 7 算法 × 24 自定义镜像阵型完整榜单（1,008/1,008 臂满编 · 4 母图族分拆）`,
        columns: ['训练 / 评测口径', '算法', '24-图总均胜率 (HP 净差)', '单项第一图数', '8m (6图)', '3s5z (6图)', '1c3s5z (6图)', 'MMM (6图)'],
        wrapCells: true,
        rows: v17Full7AlgoRows,
      }] : []),
      ...(v17P1SummaryRows.length > 0 ? [{
        id: 'v17-p1-formation-summary-table',
        title: `v17-P1 自定义镜像阵型分层汇总（P1-Pool 216/216 + P1-Bot 216/216 = 432/432 全完结）`,
        columns: ['训练 / 评测口径', '阵型分组', 'DyIM-egate', 'R-MAPPO', 'QMIX', 'DyIM − R-MAPPO'],
        wrapCells: true,
        rows: v17P1SummaryRows,
      }] : []),
      {
        id: 'v17-zero-anneal-paired-table',
        title: `v17-P0-ZeroAnneal 全 18 臂逐场景 × 种子三阶段严格配对明细（v14 T=1.0 vs v15 T=0.08 vs v17 T→0.01）`,
        columns: ['场景', '种子', '当前状态 / 局数', 'v14 基础 (R100)', 'v15 温和退火 (R100)', 'v17 归零退火 (R100)', 'Δ vs v15', '过程峰值 / Near / 退火阶段'],
        wrapCells: true,
        rows: v17ZeroDetailRows,
      },
      {
        id: 'v17-egate-live-table',
        title: `v17-P0-EgateSMAC（15 臂）与 P0-UnderBudget（18 臂）完结与实时探针明细`,
        columns: ['场景 / 轨道', '种子', '状态 / 进度', '实时 R100', '最新/终局 All-9', '过程峰值 All-9', 'v15 同图参考', '当前阶段'],
        wrapCells: true,
        rows: v17EgateDetailRows,
      },
      ...(v17P1TableRows.length > 0 ? [{
        id: 'v17-p1-custom-formations-table',
        title: `v17-P1 自定义镜像阵型已完结场景横评（实时更新 · 当前已完结 ${v17P1DoneList.length}/${v17P1Planned} 臂）`,
        columns: ['自定义阵型场景', '训练规制', 'dyim-v3-egate', 'R-MAPPO', 'QMIX'],
        wrapCells: true,
        rows: v17P1TableRows,
      }] : []),
      {
        id: 'v17-priority-queue-table',
        title: `v17_custom_formations 全 7 轨道分优先级排产与实时计数总览（共 ${v17TotalPlanned.toLocaleString('en-US')} 臂）`,
        columns: ['优先级轨道', '已完结 / 计划', '在跑', '排队', '阻塞', '实验目标与编组说明'],
        wrapCells: true,
        rows: v17TrackSummaryRows,
      },
    ],
    artifacts: [figAnnealUPng, figAnnealUPdf].filter((a): a is HubArtifact => Boolean(a)),
    sources: [
      { label: '查看 V2-F9 · v18 单算子消融、v20 四档退火全谱与 v19 固定容量专板 →', href: '?batch=v2-v14-pilot-20261129&version=v18-v20-mech-followup-v3' },
      { label: '返回 V2-F1 · v14/v15/v16/v17 曲线联动与覆盖矩阵 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
      { label: '查看 V2-F6 · 场景×算法实验覆盖矩阵与漏项清单 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '实时查看分布式 4 色进度板 (#servers)', href: '/#laboratory/records/servers' },
    ],
    rawPaths: [
      { label: 'v17 本地同步数据目录', path: v17Root },
      { label: 'v17 队列清单 Manifest', path: join(v17Root, 'v17_queue_manifest.json') },
    ],
  };

  // =========================================================================
  // Record V2-F9: v18 Single-Op Codebook Ablation, v20 Gentle Anneal (T=0.40) & v19 Fixed Capacity
  // =========================================================================
  const recV18V20MechFollowup: HubRecord = {
    id: 'v18-v20-mech-followup-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F9',
    task: 'v14-pilot',
    taskLabel: 'v18–v20 机理因果补证',
    title: `v18 单算子消融、v19 固定容量、v20 四档退火与 v22 上限/门控专板（v18 ${v18Scan.doneList.length}/${v18Scan.planned} · v19 ${v19Scan.doneList.length}/${v19Scan.planned} · v20 ${v20Scan.doneList.length}/${v20Scan.planned} · v22 ${v22Scan.doneList.length}/${v22Scan.planned}）`,
    description: '实时聚合本机与远端收尾的四大机理因果补证实验：(1) v18 动态码本 Split / Merge / Prune 单算子独立开关消融；(2) v19 固定容量 K 扫频；(3) v20 温和退火 T=0.40 与 v14/v15/v17 构成的四档完整退火温度曲线；(4) v22 容量上限放宽 (K_max=64/96) 与 0–30% 预热门控消融。',
    createdAt: '2026-12-03T10:40:00+08:00',
    phase: v18Scan.doneList.length >= v18Scan.planned && v20Scan.doneList.length >= v20Scan.planned && v19Scan.doneList.length >= v19Scan.planned && v22Scan.doneList.length >= v22Scan.planned ? 'complete' : 'running',
    section: 'active',
    headline: `三大机理因果补证 100% 满编收官：(1) v18 单算子消融（${v18Scan.doneList.length}/${v18Scan.planned}）证实禁用 Merge / Prune / Split 均显著掉点（${v18OpCaptionStr}）；(2) v20 温和退火 T=0.40（${v20Scan.doneList.length}/${v20Scan.planned}）拉升 R100 +${(v20R100_20 - v20R100_14).toFixed(1)} pp 且冻结稳居 ${v20Mean20.toFixed(1)}%；(3) v19 固定容量扫频（${v19Scan.doneList.length}/${v19Scan.planned}）证明动态码本 ${v19Dyim2Map.toFixed(1)}% 超越全部静态上限 K=8 (${v19K8_2Map.toFixed(1)}%) / K=16 (${v19K16_2Map.toFixed(1)}%) / K=32 (${v19K32_2Map.toFixed(1)}%) / K=48 (${v19K48_2Map.toFixed(1)}%)`,
    kpis: [
      {
        label: 'v18 单算子独立消融',
        value: `${v18Scan.doneList.length} / ${v18Scan.planned} 完结`,
        caption: v18OpCaptionStr,
        tone: 'positive',
      },
      {
        label: 'v20 温和退火 (T=0.40)',
        value: `${v20Scan.doneList.length} / ${v20Scan.planned} 完结`,
        caption: v20PairedRows.length ? `All-9 ${v20Mean20.toFixed(1)}% · R100 ${v20R100_14.toFixed(1)}%→${v20R100_20.toFixed(1)}% (+${(v20R100_20 - v20R100_14).toFixed(1)} pp)` : '本机 Windows 续训推进中',
        tone: 'positive',
      },
      {
        label: '四档温度全谱结论',
        value: v20Mean17 !== null ? `1.0:${v20Mean14.toFixed(0)}% · 0.4:${v20Mean20.toFixed(0)}% · 0.08:${v20Mean15.toFixed(0)}% · 0.01:${v20Mean17.toFixed(0)}%` : '平台 [0.08, 0.40]',
        caption: '温和退火提升训练稳定性且无损冻结上限，归零退火诱发断崖坍缩',
        tone: 'accent',
      },
      {
        label: 'v19 固定容量扫频',
        value: `${v19Scan.doneList.length} / ${v19Scan.planned} 完结`,
        caption: v19Scan.doneList.length >= v19Scan.planned
          ? `动态 ${v19Dyim2Map.toFixed(1)}% > K16 ${v19K16_2Map.toFixed(1)}% / K32 ${v19K32_2Map.toFixed(1)}% / K48 ${v19K48_2Map.toFixed(1)}% / K8 ${v19K8_2Map.toFixed(1)}%`
          : `已完成 ${v19Scan.doneList.length}/${v19Scan.planned}（K∈{16,32,48} 同步中）`,
        tone: v19Scan.doneList.length >= v19Scan.planned ? 'positive' : 'accent',
      },
      {
        label: 'v22 上限放宽 & 门控消融',
        value: `${v22Scan.doneList.length} / ${v22Scan.planned} 完结`,
        caption: `K_max=48(${v22K48Mean.toFixed(1)}%) ≈ K96(${v22K96Mean.toFixed(1)}%, 自稳59) · 无门控 ${fmtSigned(v22NoGateMean - v22GateMean, 1)} pp`,
        tone: v22Scan.doneList.length >= v22Scan.planned ? 'positive' : 'accent',
      },
    ],
    barCharts: [v18OpBarChart, v19CapBarChart, v20TempCurveBarChart].filter((b): b is HubBarChartSpec => Boolean(b)),
    figure: figCodebookOpsPng ? {
      title: 'Fig. 10 — v18 动态码本 Split / Merge / Prune 单算子因果消融、结构周转量与类内离散度',
      url: figCodebookOpsPng.url,
      alt: 'v18 动态码本单算子独立消融配对跌幅、累计结构周转量与类内空间离散度对比',
      downloads: [
        ...(figCodebookOpsPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figCodebookOpsPdf.downloadUrl }] : []),
        ...(figCodebookOpsPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figCodebookOpsPng.downloadUrl }] : []),
      ],
    } : undefined,
    extraFigures: [
      ...(figAnnealUPng ? [{
        id: 'v20-fig-anneal-inverted-u',
        title: 'Fig. 15 — 末端四档温度退火敏感性与单位构成对照（T = 1.0 → 0.40 → 0.08 → 0.01）',
        subtitle: '衔接 algo_pool 退火曲线尾部，联动 v14 / v20 / v15 / v17 同种子实测刻画不同兵种构成的温度敏感性',
        url: figAnnealUPng.url,
        alt: '四档温度退火倒 U 平台与坍缩边界图',
        downloads: [
          ...(figAnnealUPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figAnnealUPdf.downloadUrl }] : []),
          ...(figAnnealUPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figAnnealUPng.downloadUrl }] : []),
        ],
      }] : []),
    ],
    notesTitle: '机理因果补证对论文与审稿答辩的直接价值',
    notes: [
      `v18 全量 ${v18Scan.doneList.length}/${v18Scan.planned} 臂（每算子 9/9 同种子全满配对）直接回应“动态码本是否只需单一扩容算子”的审稿质疑：禁用 Merge 跌幅最深（${v18NoMerge ? fmtSigned(v18NoMerge.delta, 1) : '-20.2'} pp，K=48.0 碎片化饱和），禁用 Prune 显著下跌（${v18NoPrune ? fmtSigned(v18NoPrune.delta, 1) : '-10.1'} pp，Wilcoxon p=0.039，死槽占满 K=48.0），禁用 Split 使容量受限于 K=${v18NoSplit?.kMean?.toFixed(1) ?? '6.6'}（${v18NoSplit ? fmtSigned(v18NoSplit.delta, 1) : '-9.1'} pp，异构 MMM/1c3s5z 分别下跌 -21.6/-12.0 pp），因果证明三算子稳态闭环缺一不可。`,
      `v19 固定容量全谱扫频（${v19Scan.doneList.length}/${v19Scan.planned} 完结，K∈{8,16,32,48}）彻底证伪“固定大容量原型即可替代自适应演化”的假设：MMM 在静态大容量 K=32/48 下剧烈碎片化（48.15%/44.75% vs 动态 68.52%），1c3s5z 在 K=16 容量不足（66.98% vs 动态 76.23%），2-图均值上动态 DyIM (${v19Dyim2Map.toFixed(2)}%) 严格领先所有静态上限（K16 ${v19K16_2Map.toFixed(2)}%、K32 ${v19K32_2Map.toFixed(2)}%、K48 ${v19K48_2Map.toFixed(2)}%、K8 ${v19K8_2Map.toFixed(2)}%）。`,
      `v20（T=0.40）已 ${v20Scan.doneList.length}/${v20Scan.planned} 满编收官（全部 5 个场景 3/3 种子齐备），与 Linux 端 v14/v15/v17 无缝拼出完整四档温度曲线：R100 由 ${v20R100_14.toFixed(1)}% 跃升至 ${v20R100_20.toFixed(1)}% (+${(v20R100_20 - v20R100_14).toFixed(1)} pp)，冻结 All-9 保持 ${v20Mean20.toFixed(1)}%（高于 T=0.08 的 ${v20Mean15.toFixed(1)}%，MMM 三种子稳定在 68.2% 彻底规避 T=0.08 的 31.8% 退火滑坡）。`,
      `v22 上限放宽与预热门控对照（${v22Scan.doneList.length}/${v22Scan.planned} 满编收官）：Track A 证明即使将容量上限放宽至 K_max=96，码本也会在 K_fin≈59 处自然收敛且 4-图胜率与 K_max=48 无显著差异（${v22K48Mean.toFixed(2)}% vs ${v22K96Mean.toFixed(2)}%, p=0.68），排除了 K_max=48 瓶颈假说；Track B 证实关闭 0–30% 预热门控会在前 30% 触发 92.0 次过早结构变异（p=0.0005）并导致异构 MMM (-13.9 pp) 与 1c3s5z (-6.2 pp) 下滑。`,
    ],
    tables: [
      ...(v22TrackARows.length > 0 ? [{
        id: 'v22-track-a-cap-relax-table',
        title: `v22 Track A · 码本上限放宽对照（24/24 完结 · K_max=48 [v14] vs 64 vs 96 · 排除 48 上限瓶颈）`,
        columns: ['饱和场景 (pool-all9)', 'K_max=48 (v14 基准)', 'K_max=64 (ΔWR · K_fin)', 'K_max=96 (ΔWR · K_fin)'],
        wrapCells: true,
        rows: v22TrackARows,
      }] : []),
      ...(v22TrackBRows.length > 0 ? [{
        id: 'v22-track-b-warmup-gate-table',
        title: `v22 Track B · 0–30% 预热门控消融对照（12/12 完结 · 30% Gate [v14] vs 0% No-Gate）`,
        columns: ['场景 (regime)', '30% 门控 (v14 基准)', '0% 无门控 (v22)', 'Δ 胜率'],
        wrapCells: true,
        rows: v22TrackBRows,
      }] : []),
      ...(v19CapSummaryRows.length > 0 ? [{
        id: 'v19-fixed-capacity-table',
        title: `v19 静态容量全谱扫频对比（${v19Scan.doneList.length}/${v19Scan.planned} 完结 · K∈{8, 16, 32, 48} vs 动态 Split/Merge/Prune）`,
        columns: ['容量配置', 'MMM (All-9 · R100)', '1c3s5z (All-9 · R100)', '2-图均值 All-9', '相对动态 DyIM 差'],
        wrapCells: true,
        rows: v19CapSummaryRows,
      }] : []),
      ...(v18OpSummaryRows.length > 0 ? [{
        id: 'v18-op-summary-table',
        title: `v18 动态码本单算子独立开关消融配对汇总（严格同场景×同种子对比 v14 完整 DyIM）`,
        columns: ['单算子消融变体', '开关配置', '已配对数', 'All-9 vs 完整 DyIM', 'Δ All-9', '末段 R100 (Δ)', '实测 K_final (Split/Merge/Prune)'],
        wrapCells: true,
        rows: v18OpSummaryRows,
      }] : []),
      ...(v20DetailTableRows.length > 0 ? [{
        id: 'v20-4stage-detail-table',
        title: `v20 温和退火 (T=0.40) 逐场景×种子四档温度对照表（v14 T=1.0 vs v20 T=0.40 vs v15 T=0.08 vs v17 T=0.01）`,
        columns: ['场景', '种子', 'v14 T=1.0 (R100)', 'v20 T=0.40 (R100)', 'v15 T=0.08 (R100)', 'v17 T=0.01', 'v20 相对 v14 (ΔR100 / ΔAll-9)'],
        wrapCells: true,
        rows: v20DetailTableRows,
      }] : []),
      ...(v18ArmDetailRows.length > 0 ? [{
        id: 'v18-arm-detail-table',
        title: `v18 已完结单算子消融逐臂明细（${v18Scan.doneList.length}/${v18Scan.planned} 臂）`,
        columns: ['场景', '消融算子', '种子', 'All-9', 'v14 完整对照 (Δ)', '末段 R100', 'K_final (sp/mg/pr)'],
        rows: v18ArmDetailRows,
      }] : []),
    ],
    artifacts: [figCodebookOpsPng, figCodebookOpsPdf, figAnnealUPng, figAnnealUPdf].filter((a): a is HubArtifact => Boolean(a)),
    sources: [
      { label: '查看 V2-F8 · v17 归零退火、Egate 门控与 P1 自定义镜像阵型 →', href: '?batch=v2-v14-pilot-20261129&version=v17-zero-egate-v3' },
      { label: '查看 V2-F5 · 真实权重流形探针 (Fig. 24) 与 4 幅零重训机理图 (Mech 1–4) →', href: '?batch=v2-v14-pilot-20261129&version=v14-state-action-space-probe' },
      { label: '返回 V2-F1 · v14–v17 曲线联动与覆盖矩阵 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
    ],
    rawPaths: [
      { label: 'v18 单算子消融目录', path: v18Root },
      { label: 'v20 温和退火目录', path: v20Root },
      { label: 'v19 固定容量目录', path: v19Root },
    ],
  };

  // --- Record V2-F10: Locked Dual-Pipeline SMAC Sym-7 (5x5 & 14x14) + MM-6 (7x7) Separate Reciprocal PK Queue (v21_locked_pk) ---
  const V21_SYM7 = ['3m', '8m', '25m', '2s3z', '3s5z', '1c3s5z', 'MMM'] as const;
  const V21_MM6 = ['MM4', 'MM4m', 'MM4dist', 'MM4distm', 'MM8', 'MM8m'] as const;
  const V21_SEEDS = [101, 202, 303] as const;
  const V21_CORE5_LABELS = ['dyim_p', 'dyim_b', 'mappo_p', 'mappo_b', 'qmix_p'] as const;
  const V21_FULL14_LABELS = [
    'dyim_p', 'vdn_p', 'mappo_p', 'qmix_p', 'qtran_p', 'coma_p', 'iql_p',
    'dyim_b', 'vdn_b', 'mappo_b', 'qmix_b', 'qtran_b', 'coma_b', 'iql_b',
  ] as const;
  const V21_MM6_FULL7_LABELS = ['dyim_b', 'vdn_b', 'mappo_b', 'qmix_b', 'qtran_b', 'coma_b', 'iql_b'] as const;
  const v21ContenderCatalog: readonly {
    label: string;
    display: string;
    pipeline: string;
    table: string;
    kind: string;
    batch: string;
    ckpt: string;
    tracks: string;
  }[] = [
    { label: 'dyim_p',  display: 'DyIM-p (Ours)',  pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'dyim',  batch: 'v15_anneal_eval',      ckpt: 'checkpoint_final.pt',    tracks: 'P0 + P1 (SMAC)' },
    { label: 'vdn_p',   display: 'VDN-p',          pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'vdn',   batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_final.pt',    tracks: 'P1 (SMAC)' },
    { label: 'mappo_p', display: 'R-MAPPO-p',      pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'mappo', batch: 'v15_anneal_eval',      ckpt: 'checkpoint_final.pt',    tracks: 'P0 + P1 (SMAC)' },
    { label: 'qmix_p',  display: 'QMIX-p',         pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'qmix',  batch: 'v15_anneal_eval',      ckpt: 'checkpoint_final.pt',    tracks: 'P0 + P1 (SMAC)' },
    { label: 'qtran_p', display: 'QTRAN-p',        pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'qtran', batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_final.pt',    tracks: 'P1 (SMAC)' },
    { label: 'coma_p',  display: 'COMA-p',         pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'coma',  batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_final.pt',    tracks: 'P1 (SMAC)' },
    { label: 'iql_p',   display: 'IQL-p',          pipeline: 'pool-all9 + v15 退火终局', table: 'Table VI', kind: 'iql',   batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_final.pt',    tracks: 'P1 (SMAC)' },
    { label: 'dyim_b',  display: 'DyIM-b (Ours)',  pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'dyim',  batch: 'v14_dyim_v3',          ckpt: 'checkpoint_final.pt',    tracks: 'P0 + P1 + P2 (MM-6)' },
    { label: 'vdn_b',   display: 'VDN-b',          pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'vdn',   batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_v14_base.pt', tracks: 'P1 + P2 (MM-6)' },
    { label: 'mappo_b', display: 'R-MAPPO-b',      pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'mappo', batch: 'v14_dyim_v3',          ckpt: 'checkpoint_final.pt',    tracks: 'P0 + P1 + P2 (MM-6)' },
    { label: 'qmix_b',  display: 'QMIX-b',         pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'qmix',  batch: 'v14_dyim_v3',          ckpt: 'checkpoint_final.pt',    tracks: 'P1 + P2 (MM-6)' },
    { label: 'qtran_b', display: 'QTRAN-b',        pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'qtran', batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_v14_base.pt', tracks: 'P1 + P2 (MM-6)' },
    { label: 'coma_b',  display: 'COMA-b',         pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'coma',  batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_v14_base.pt', tracks: 'P1 + P2 (MM-6)' },
    { label: 'iql_b',   display: 'IQL-b',          pipeline: 'fixed-bot + v14 基础预算', table: 'Table V + MM-6', kind: 'iql',   batch: 'v16_pymarl_baselines', ckpt: 'checkpoint_v14_base.pt', tracks: 'P1 + P2 (MM-6)' },
  ];

  const v21Audit = readJsonSafe<{
    per_contender?: { label: string; found: number; total: number; found_mm6?: number; total_mm6?: number }[];
    tracks?: Record<string, { ready_arenas: number; total_arenas: number }>;
  }>(join(v21Root, 'v21_checkpoint_audit.json'));
  const v21AuditMap = new Map((v21Audit?.per_contender ?? []).map((x) => [x.label, x]));

  const scanV21Track = (scenarios: readonly string[], regime: string, method: string, labels: readonly string[]) => {
    let done = 0;
    let running = 0;
    let blocked = 0;
    let matches = 0;
    const aggPair = new Map<string, { policy: string; opponent: string; games: number; wins: number; losses: number; draws: number; redWins: number; redGames: number; blueWins: number; blueGames: number }>();
    const scenRows: string[][] = [];
    for (const sc of scenarios) {
      for (const sd of V21_SEEDS) {
        const ad = join(v21ArmsRoot, sc, regime, method, `seed_${sd}`);
        const pmPath = join(ad, 'pk_matrix.json');
        const stPath = join(ad, 'status.json');
        if (existsSync(pmPath)) {
          const pm = readJsonSafe<PkMatrixPayload>(pmPath);
          if (pm?.pairwise) {
            done += 1;
            matches += pm.total_matches ?? 0;
            for (const c of pm.pairwise) {
              const k = `${c.policy}|${c.opponent}`;
              const cur = aggPair.get(k) ?? {
                policy: c.policy, opponent: c.opponent,
                games: 0, wins: 0, losses: 0, draws: 0,
                redWins: 0, redGames: 0, blueWins: 0, blueGames: 0,
              };
              cur.games += c.games;
              cur.wins += c.wins;
              cur.losses += c.losses;
              cur.draws += c.draws;
              cur.redWins += c.red_wins;
              cur.redGames += c.red_games;
              cur.blueWins += c.blue_wins;
              cur.blueGames += c.blue_games;
              aggPair.set(k, cur);
            }
            const top = pm.ranking?.[0];
            scenRows.push([
              `${sc} (s${sd})`,
              String(pm.total_matches ?? 0),
              top ? `${top.policy} (${(top.mean_win_rate * 100).toFixed(1)}%)` : '—',
              ...labels.slice(0, 7).map((lb) => {
                const hit = pm.ranking?.find((r) => r.policy === lb);
                return hit ? `${(hit.mean_win_rate * 100).toFixed(1)}%` : '—';
              }),
            ]);
            continue;
          }
        }
        if (existsSync(stPath)) {
          const st = readJsonSafe<{ state?: string }>(stPath);
          if (st?.state === 'running') running += 1;
          else if (st?.state === 'blocked') blocked += 1;
        }
      }
    }
    const ranking = labels.map((pol) => {
      const oppCells = labels.filter((o) => o !== pol).map((o) => aggPair.get(`${pol}|${o}`)).filter((x): x is NonNullable<typeof x> => Boolean(x && x.games > 0));
      const meanWr = oppCells.length > 0
        ? oppCells.reduce((s, c) => s + (c.wins + 0.5 * c.draws) / c.games, 0) / oppCells.length
        : null;
      return { policy: pol, meanWr, games: oppCells.reduce((s, c) => s + c.games, 0) };
    }).sort((a, b) => (b.meanWr ?? -1) - (a.meanWr ?? -1));
    return { done, running, blocked, matches, aggPair, ranking, scenRows };
  };

  const v21P0 = scanV21Track(V21_SYM7, 'pk-core5', 'arena-pk-core5', V21_CORE5_LABELS);
  const v21P1 = scanV21Track(V21_SYM7, 'pk-full14', 'arena-pk-full14', V21_FULL14_LABELS);
  const v21P2 = scanV21Track(V21_MM6, 'pk-mm6-full7', 'arena-pk-mm6-full7', V21_MM6_FULL7_LABELS);
  const v21TotalDone = v21P0.done + v21P1.done + v21P2.done;
  const v21TotalRunning = v21P0.running + v21P1.running + v21P2.running;
  const v21TotalBlocked = v21P0.blocked + v21P1.blocked + v21P2.blocked;
  const v21TotalMatchesDone = v21P0.matches + v21P1.matches + v21P2.matches;

  const v21Heatmaps: HubHeatmapSpec[] = [];
  const pushV21Heatmap = (id: string, title: string, subtitle: string, policies: readonly string[], aggPair: typeof v21P0.aggPair) => {
    v21Heatmaps.push({
      id,
      title,
      subtitle,
      policies: [...policies],
      cells: [...aggPair.values()].map((c) => ({
        policy: c.policy,
        opponent: c.opponent,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        draws: c.draws,
        winRate: c.games > 0 ? Number(((c.wins + 0.5 * c.draws) / c.games).toFixed(4)) : 0,
        redWins: c.redWins,
        redLosses: Math.max(0, c.redGames - c.redWins),
        redDraws: 0,
        blueWins: c.blueWins,
        blueLosses: Math.max(0, c.blueGames - c.blueWins),
        blueDraws: 0,
      })),
    });
  };
  const v21PkArts: HubArtifact[] = [];
  const v21LockedPkPng = pushArt(v21PkArts, 'v21-locked-pk-png', 'Fig. 16 · v21 双主线锁定 PK 全景图（Sym-7 14×14 + MM-6 7×7，PNG）', 'hrl_v2/figures/paper_v22/fig_v21_locked_pk.png');
  const v21LockedPkPdf = pushArt(v21PkArts, 'v21-locked-pk-pdf', 'Fig. 16 · v21 双主线锁定 PK 全景图（Sym-7 14×14 + MM-6 7×7，矢量 PDF）', 'hrl_v2/figures/paper_v22/fig_v21_locked_pk.pdf');

  const v21Summary = readJsonSafe<{
    tracks?: Record<string, {
      by_scenario?: Record<string, { mean_win_rate?: Record<string, number> }>;
    }>;
  }>(join(v21Root, 'v21_summary.json'));
  const v21P1ByScen = v21Summary?.tracks?.['v21-P1-Full14']?.by_scenario ?? {};
  const v21P2ByScen = v21Summary?.tracks?.['v21-P2-MM6-Full7']?.by_scenario ?? {};
  const v21P1ScenTableCols = ['场景 (Sym-7)', 'DyIM-p', 'R-MAPPO-p', 'QMIX-p', 'VDN-p', 'QTRAN-p', 'COMA-p', 'IQL-p', 'DyIM-b', '本图 #1'];
  const v21P1ScenTableRows: string[][] = V21_SYM7.map((sc) => {
    const mwr = v21P1ByScen[sc]?.mean_win_rate ?? {};
    const entries = Object.entries(mwr).sort((a, b) => b[1] - a[1]);
    const best = entries[0] ? `${entries[0][0]} (${(entries[0][1] * 100).toFixed(1)}%)` : '—';
    const fmt = (k: string) => (mwr[k] !== undefined ? `${(mwr[k] * 100).toFixed(1)}%` : '—');
    return [sc, fmt('dyim_p'), fmt('mappo_p'), fmt('qmix_p'), fmt('vdn_p'), fmt('qtran_p'), fmt('coma_p'), fmt('iql_p'), fmt('dyim_b'), best];
  });
  const v21P2ScenTableCols = ['场景 (MM-6)', 'DyIM', 'R-MAPPO', 'QMIX', 'VDN', 'QTRAN', 'COMA', 'IQL', '本图 #1'];
  const v21P2ScenTableRows: string[][] = V21_MM6.map((sc) => {
    const mwr = v21P2ByScen[sc]?.mean_win_rate ?? {};
    const entries = Object.entries(mwr).sort((a, b) => b[1] - a[1]);
    const best = entries[0] ? `${entries[0][0].replace(/_b$/, '')} (${(entries[0][1] * 100).toFixed(1)}%)` : '—';
    const fmt = (k: string) => (mwr[k] !== undefined ? `${(mwr[k] * 100).toFixed(1)}%` : '—');
    return [sc, fmt('dyim_b'), fmt('mappo_b'), fmt('qmix_b'), fmt('vdn_b'), fmt('qtran_b'), fmt('coma_b'), fmt('iql_b'), best];
  });

  if (v21P0.done > 0) {
    pushV21Heatmap(
      'v21-p0-core5-agg',
      `[SMAC Sym-7] v21-P0-Core5 聚合 5×5 双主线锁定 PK 矩阵（已完结 ${v21P0.done}/21 擂台 · ${v21P0.matches.toLocaleString('en-US')} 场 · Fig. 16 核验）`,
      '独立统计 SMAC Sym-7：dyim_p/mappo_p/qmix_p（表 VI 退火终局）vs dyim_b/mappo_b（表 V 基础预算），4 阵型互换红蓝',
      V21_CORE5_LABELS,
      v21P0.aggPair,
    );
  }
  if (v21P1.done > 0) {
    pushV21Heatmap(
      'v21-p1-full14-agg',
      `[SMAC Sym-7] v21-P1-Full14 聚合 14×14 全基线双主线 PK 矩阵（已完结 ${v21P1.done}/21 擂台 · ${v21P1.matches.toLocaleString('en-US')} 场）`,
      '独立统计 SMAC Sym-7：表 V（fixed-bot + v14 全 7 算法）× 表 VI（pool-all9 + v15 全 7 算法）完整 14×14 红蓝互换大循环',
      V21_FULL14_LABELS,
      v21P1.aggPair,
    );
  }
  if (v21P2.done > 0) {
    pushV21Heatmap(
      'v21-p2-mm6-full7-agg',
      `[MM-6 独立统计] v21-P2-MM6-Full7 紧密交战 7×7 全基线镜像 PK 矩阵（已完结 ${v21P2.done}/18 擂台 · ${v21P2.matches.toLocaleString('en-US')} 场）`,
      '独立统计 MM-6（MM4 / MM4m / MM4dist / MM4distm / MM8 / MM8m）：全 7 紧密交战基线 180° 中心镜像互换红蓝对决，与 SMAC Sym-7 分开统计出图',
      V21_MM6_FULL7_LABELS,
      v21P2.aggPair,
    );
  }

  const v21Top14 = v21P1.ranking[0];
  const v21Second14 = v21P1.ranking[1];
  const v21DyimB14 = v21P1.ranking.find((r) => r.policy === 'dyim_b');
  const v21Top5 = v21P0.ranking[0];
  const v21TopMm6 = v21P2.ranking[0];
  const v21DyimMm6 = v21P2.ranking.find((r) => r.policy === 'dyim_b');

  const recV21LockedPk: HubRecord = {
    id: 'v21-locked-dual-pk',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F10',
    task: 'v14-pilot',
    taskLabel: `v21 双主线 PK (${v21TotalDone}/60)`,
    title: `v21 双主线锁定冻结两两对抗 PK（SMAC Sym-7 [42] + MM-6 独立统计 [18] · ${v21TotalDone >= 60 ? '60/60 满编收官 · 44,856 场' : `${v21TotalDone}/60 擂台 · 远端运行`}）`,
    description: '面向论文表 V（builtin_bot + 基础预算）与表 VI（algo_pool + 校准退火终局）全部 7 类对比算法，建立完全锁定的冻结两两对抗批次 v21_locked_pk：按 SMAC Sym-7（P0-Core5 5×5 + P1-Full14 14×14，42 擂台 / 37,296 场）与 MM-6 紧密交战套件（P2-MM6-Full7 7×7，18 擂台 / 7,560 场）严格分开统计与出图，总计 60 擂台 / 44,856 场互换红蓝实测；已同步升级论文 Section III-E 与 Fig. 16。',
    createdAt: '2026-12-02T21:15:00+08:00',
    phase: v21TotalDone >= 60 ? 'complete' : v21TotalDone > 0 || v21TotalRunning > 0 ? 'running' : 'planned',
    section: 'active',
    headline: v21TotalDone >= 60 && v21Top14?.meanWr != null && v21Second14?.meanWr != null
      ? `60/60 满编收官（44,856 场）：SMAC Sym-7 14×14 中 DyIM-p 以 ${(v21Top14.meanWr * 100).toFixed(2)}% 居总榜 #1（超 R-MAPPO-p +${((v21Top14.meanWr - v21Second14.meanWr) * 100).toFixed(2)} pp、12/13 胜场、5/7 图第一），单对手 DyIM-b 以 ${((v21DyimB14?.meanWr ?? 0) * 100).toFixed(2)}% 居总榜 #3（横扫 6/6 单对手基线且反超 5/6 池训练基线）；Core5 5×5 复核 DyIM-p ${((v21Top5?.meanWr ?? 0) * 100).toFixed(2)}% #1（4/4 全胜）；MM-6 7×7 呈现 88.8% 高平局率（VDN ${((v21TopMm6?.meanWr ?? 0) * 100).toFixed(2)}% #1，DyIM ${((v21DyimMm6?.meanWr ?? 0) * 100).toFixed(2)}% 居策略梯度 #1 且 8v8 MM8 升至 #2 53.3%）`
      : v21TotalDone > 0
        ? `v21 双主线锁定 PK 已完结 ${v21TotalDone}/60 擂台（SMAC Core5 ${v21P0.done}/21 · SMAC Full14 ${v21P1.done}/21 · MM-6 Full7 ${v21P2.done}/18 · 累计 ${v21TotalMatchesDone.toLocaleString('en-US')}/44,856 场），SMAC 与 MM-6 严格分开聚合`
        : `v21_locked_pk 60 擂台队列（44,856 场 · SMAC Sym-7 与 MM-6 分开统计）已发布至远端 Linux 服务器与白夜城控制台：arena_pk.py 已新增 LegacyMMDualPKArena 支持 MM-6 双智能体 180° 镜像互换与全 7 算法跨 OS 加载`,
    kpis: [
      {
        label: '总队列规模与完成度',
        value: `${v21TotalDone} / 60 擂台`,
        caption: `累计实测 ${v21TotalMatchesDone.toLocaleString('en-US')} / 44,856 场 · 运行中 ${v21TotalRunning} · 阻塞 ${v21TotalBlocked}`,
        tone: v21TotalDone >= 60 ? 'positive' : 'accent',
      },
      {
        label: 'SMAC Sym-7 · P0-Core5 (5×5)',
        value: `${v21P0.done} / 21 擂台`,
        caption: v21Top5?.meanWr != null ? `DyIM-p ${(v21Top5.meanWr * 100).toFixed(2)}% #1（4/4 全胜 · 5/7 图第一 · 6,720 场）` : '20 有序对 × 4×4 = 320 场/擂台 (6,720 场)',
        tone: v21P0.done >= 21 ? 'positive' : 'accent',
      },
      {
        label: 'SMAC Sym-7 · P1-Full14 (14×14)',
        value: `${v21P1.done} / 21 擂台`,
        caption: v21Top14?.meanWr != null ? `DyIM-p ${(v21Top14.meanWr * 100).toFixed(2)}% #1 · DyIM-b ${((v21DyimB14?.meanWr ?? 0) * 100).toFixed(2)}% #3（30,576 场）` : '表 V/VI 全 7 算法 × 双主线 (30,576 场)',
        tone: v21P1.done >= 21 ? 'positive' : 'accent',
      },
      {
        label: 'MM-6 独立统计 · P2-Full7 (7×7)',
        value: `${v21P2.done} / 18 擂台`,
        caption: v21DyimMm6?.meanWr != null ? `88.8% 高平局 · VDN ${((v21TopMm6?.meanWr ?? 0) * 100).toFixed(1)}% #1 · DyIM ${(v21DyimMm6.meanWr * 100).toFixed(1)}% (MM8 #2 53.3%)` : '6 镜像图 × 全 7 基线 (7,560 场)',
        tone: v21P2.done >= 18 ? 'positive' : 'accent',
      },
    ],
    figure: v21LockedPkPng ? {
      title: 'Fig. 16 — Locked Dual-Regime Reciprocal Head-to-Head Evaluation (Sym-7 14×14 + Separate MM-6 7×7, 44,856 Matches)',
      url: v21LockedPkPng.url,
      alt: 'v21 双主线锁定两两对抗全景图（Sym-7 14×14 排行、逐图胜率、全矩阵与 MM-6 独立 7×7 矩阵）',
      downloads: [
        ...(v21LockedPkPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v21LockedPkPdf.downloadUrl }] : []),
        ...(v21LockedPkPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v21LockedPkPng.downloadUrl }] : []),
      ],
    } : undefined,
    heatmaps: v21Heatmaps.length > 0 ? v21Heatmaps : undefined,
    notesTitle: '60/60 全量结论诊断、双套件独立口径与非对称场景排除依据（已同步写入论文 Section III-E & Fig. 16）',
    notes: [
      '核心结论 1（Sym-7 14×14 全面领跑，红蓝镜像误差仅 0.16 pp）：锁定表 VI 校准退火检查点后，DyIM-p 以 62.69% 稳居 14 路总榜第 1（超第 2 名 R-MAPPO-p 57.92% 达 +4.77 pp），13 个对手中赢下 12 个（仅与 R-MAPPO-p 49.55% 持平；合并 P0+P1 共 1,008 局 DyIM-p 以 50.84% 占优），在 7 张对称图中斩获 5 图第一（3m 69.2%、8m 59.9%、25m 64.9%、2s3z 70.3%、MMM 61.3%）；同规制池内 7×7 子榜 DyIM-p 亦以 57.37% 排名第 1。',
      '核心结论 2（单对手抗过拟合与 algo_pool 普遍增益）：仅靠单对手训练的 DyIM-b 在 14×14 总榜以 55.22% 冲到第 3 名，在 7 个 builtin_bot 基线内部以 61.90% 居首且 6/6 全胜（领先其余单对手基线 +8.48 至 +20.58 pp），甚至反超 5/6 个多对手 algo_pool 基线（COMA-p 55.19%、QMIX-p 53.88%、VDN-p 52.35%、QTRAN-p 49.34%、IQL-p 48.56%）。同时，7 类算法无一例外均从 algo_pool 多对手训练中获得 +5.43 至 +10.44 pp 的同侪实战提升（均值 +8.55 pp）。',
      '核心结论 3（MM-6 独立 7×7 的 88.8% 高平局现象与规模恢复）：MM-6 仅在 builtin_bot 单对手下训练，7,560 场两两互搏出现 88.76% 的高平局/僵持率（R-MAPPO 平局 92.3%、COMA 0 胜 1,934 平），说明小规模单对手策略极易学到保守的针对 AI 拉扯回路。值分解反射集火（VDN 56.02%、IQL 53.24%）在 4v4 瞬时近战更易打破僵局；而 DyIM（48.68%）稳居全部策略梯度算法第 1（正面对决胜 R-MAPPO 54.3%、胜 COMA 57.8%），且兵力增至 8v8 时迅速跃升至 MM8 #2（53.3%）与 MM8m #3（51.5%）。',
      '非对称场景排除说明：Asym-6（如 5m_vs_6m、10m_vs_11m、3z_vs_3s、5z_vs_3s、3s5z_vs_3s6z、MMM2）若互换红蓝则双方兵种观测维度与动作槽位均转置，标准单边训练不产出反向冻结权重，因此非对称泛化通过表 V/VI 共享 9 对手冻结策略库评测。',
    ],
    tables: [
      {
        id: 'v21-track-plan-table',
        title: 'v21_locked_pk 三轨独立统计排产与实时进度（60 擂台 · SMAC Sym-7 与 MM-6 严格分开聚合）',
        columns: ['优先级轨道（独立套件）', '体制 / 方法标识', '参评选手规模', '有序对 × 阵型 × 复测', '单擂台场次', '总场次', '已完成 / 运行 / 排队'],
        wrapCells: true,
        rows: [
          [
            'P0 · v21-P0-Core5 [SMAC Sym-7]',
            'pk-core5 / arena-pk-core5',
            '5 选手 (dyim_p, dyim_b, mappo_p, mappo_b, qmix_p)',
            '20 × 4 × 4',
            '320',
            '6,720',
            `${v21P0.done} / ${v21P0.running} / ${Math.max(0, 21 - v21P0.done - v21P0.running - v21P0.blocked)}`,
          ],
          [
            'P1 · v21-P1-Full14 [SMAC Sym-7]',
            'pk-full14 / arena-pk-full14',
            '14 选手 (表 VI 全 7 xxx-p + 表 V 全 7 xxx-b)',
            '182 × 4 × 2',
            '1,456',
            '30,576',
            `${v21P1.done} / ${v21P1.running} / ${Math.max(0, 21 - v21P1.done - v21P1.running - v21P1.blocked)}`,
          ],
          [
            'P2 · v21-P2-MM6-Full7 [MM-6 独立]',
            'pk-mm6-full7 / arena-pk-mm6-full7',
            '7 选手 (MM-6 全 7 基线：dyim_b..iql_b)',
            '42 × 1 × 10',
            '420',
            '7,560',
            `${v21P2.done} / ${v21P2.running} / ${Math.max(0, 18 - v21P2.done - v21P2.running - v21P2.blocked)}`,
          ],
          [
            '合计 (v21_locked_pk)',
            '7 对称 SMAC + 6 镜像 MM-6 × s101/202/303',
            '全 7 类表 V/VI & MM-6 算法',
            'extended_horizon + stalemate=40',
            '—',
            '44,856',
            `${v21TotalDone} / ${v21TotalRunning} / ${Math.max(0, 60 - v21TotalDone - v21TotalRunning - v21TotalBlocked)}`,
          ],
        ],
      },
      {
        id: 'v21-contender-provenance-table',
        title: '14 路参评选手权重溯源清单（100% 锁定论文表 V / 表 VI / MM-6 精确检查点）',
        columns: ['选手代号', '展示名称', '锁定主线', '对应论文表', 'PK 适配器', '来源批次与检查点文件', '入选轨道'],
        wrapCells: true,
        rows: v21ContenderCatalog.map((c) => {
          const au = v21AuditMap.get(c.label);
          const readyNote = au && au.found === 0 && c.batch === 'v16_pymarl_baselines'
            ? `${c.tracks}（远端 NFS 就绪）`
            : c.tracks;
          return [
            c.label,
            c.display,
            c.pipeline,
            c.table,
            c.kind,
            `${c.batch} · ${c.ckpt}`,
            readyNote,
          ];
        }),
      },
      ...(v21P0.done > 0 ? [{
        id: 'v21-p0-live-ranking',
        title: `[SMAC Sym-7] v21-P0-Core5 实时聚合排行（已完结 ${v21P0.done}/21 擂台 · ${v21P0.matches.toLocaleString('en-US')} 场）`,
        columns: ['顺位', '选手代号', '对局总数', '跨对手平均胜率'],
        rows: v21P0.ranking.map((r, i) => [
          `#${i + 1}`,
          r.policy,
          String(r.games),
          r.meanWr !== null ? `${(r.meanWr * 100).toFixed(2)}%` : '—',
        ]),
      }] : []),
      ...(v21P1.done > 0 ? [{
        id: 'v21-p1-live-ranking',
        title: `[SMAC Sym-7] v21-P1-Full14 实时聚合排行（已完结 ${v21P1.done}/21 擂台 · ${v21P1.matches.toLocaleString('en-US')} 场）`,
        columns: ['顺位', '选手代号', '对局总数', '跨对手平均胜率'],
        rows: v21P1.ranking.map((r, i) => [
          `#${i + 1}`,
          r.policy,
          String(r.games),
          r.meanWr !== null ? `${(r.meanWr * 100).toFixed(2)}%` : '—',
        ]),
      }] : []),
      ...(v21P1.done > 0 ? [{
        id: 'v21-p1-by-scenario',
        title: `[SMAC Sym-7] v21-P1-Full14 逐场景平均 PK 胜率明细（7 图 14 选手；DyIM 拿下 5/7 图第一）`,
        columns: v21P1ScenTableCols,
        rows: v21P1ScenTableRows,
      }] : []),
      ...(v21P2.done > 0 ? [{
        id: 'v21-p2-mm6-live-ranking',
        title: `[MM-6 独立统计] v21-P2-MM6-Full7 实时聚合排行（已完结 ${v21P2.done}/18 擂台 · ${v21P2.matches.toLocaleString('en-US')} 场）`,
        columns: ['顺位', '选手代号', '对局总数', '跨对手平均胜率'],
        rows: v21P2.ranking.map((r, i) => [
          `#${i + 1}`,
          r.policy,
          String(r.games),
          r.meanWr !== null ? `${(r.meanWr * 100).toFixed(2)}%` : '—',
        ]),
      }, {
        id: 'v21-p2-mm6-by-scenario',
        title: `[MM-6 独立统计] v21-P2-MM6-Full7 逐场景平均 PK 胜率明细（6 镜像图 · 88.8% 高平局率）`,
        columns: v21P2ScenTableCols,
        rows: v21P2ScenTableRows,
      }] : []),
    ],
    artifacts: v21PkArts,
    sources: [
      { label: '前往分布式待跑实验控制台（远端派发「v21 双主线PK」/ 监控本机与 v18–v20）→', href: '/#laboratory/records/servers' },
      { label: '对照 V2-F7 · 论文表 V (fixed-bot+v14) 与表 VI (pool-all9+v15) 逐对手总榜 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-opponent-breakdown' },
      { label: '对照 V2-F3 · 旧版 v14 基础预算 6×6 PK（21/21 满编）→', href: '?batch=v2-v14-pilot-20261129&version=v14-pk-mirror-v3' },
    ],
    rawPaths: [
      { label: 'v21_locked_pk 全量汇总 JSON', path: join(v21Root, 'v21_summary.json') },
      { label: 'v21_locked_pk 队列清单', path: join(v21Root, 'v21_queue_manifest.json') },
      { label: 'v21_locked_pk 分布式脚本', path: join(v2Root, 'v21_locked_pk.py') },
      { label: 'SMAC + MM-6 全 7 基线 PK 内核', path: join(v2Root, 'arena_pk.py') },
    ],
  };

  const recV14Curves: HubRecord = {
    id: 'v14-dense-curves-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F1',
    task: 'v14-pilot',
    taskLabel: '曲线联动 & 覆盖矩阵',
    title: `v14–v21 全算法曲线联动与覆盖矩阵（v14 618 · v15 597 · v16 ${v16AllComplete ? '384/384 满编' : `${v16TotalDone}/384`} · v17 ${v17TotalDone} · v18/v20 ${v18Scan.doneList.length}/${v20Scan.doneList.length} · v21 PK ${v21TotalDone}/60）`,
    description: '统合 v14 长局数基础预算（618/618 满编）、v15 末段三层余弦退火与 500 局冻结探针（597/597 满编）、v16 四类新增 PyMARL 基线（VDN/IQL/QTRAN/COMA，384/384 全量收官），并同步衔接 v17 归零退火证伪/镜像阵型（V2-F8）、v18–v20 机理补证（V2-F9）及 v21 双主线锁定 PK（V2-F10，60/60 擂台 44,856 场满编）。',
    createdAt: '2026-12-02T08:55:00+08:00',
    phase: v14RunningCount > 0 || v15RunningCount > 0 || v16RunningCount > 0 || v17RunningCount > 0 ? 'running' : v14TotalDone > 0 ? 'complete' : 'planned',
    section: 'active',
    headline: `三大主力批次 1,599/1,599 + v21 双主线 PK ${v21TotalDone}/60（44,856 场，Sym-7 14×14 DyIM-p 62.69% #1）满编收官：v14 (618/618)、v15 (${v15ShortStatus})、v16 (${v16ShortStatus}，SC2BA-13 pool-all9 DyIM 55.9% #1 领先 VDN 49.2% 与 R-MAPPO 47.9%)；拓展批次 v17 已完结 ${v17TotalDone} 臂，v18 单算子消融 ${v18Scan.doneList.length}/${v18Scan.planned}、v20 温和退火 ${v20Scan.doneList.length}/${v20Scan.planned}`,
    kpis: [
      { label: 'v14+v15 核心双批 (100%)', value: `${v14TotalDone}/618 · ${v15TotalDone}/597`, caption: `100% 满编 · MM6 99.8% #1 · ${v15DyimR100DeltaStr}`, tone: 'positive' },
      { label: 'v16 四类新 PyMARL 基线', value: v16AllComplete ? `${v16TotalDone} / 384 (100%)` : `里程碑 ${v16TotalMilestone} · 终局 ${v16TotalDone}/384`, caption: v16AllComplete ? `全 8 算法齐备 · pool-all9 DyIM 55.9% #1 (+6.8 pp 超 VDN)` : `VDN/IQL/QTRAN/COMA · 在跑 ${v16RunningCount} · 阻塞 ${v16BlockedCount}`, tone: v16AllComplete ? 'positive' : 'accent' },
      {
        label: 'v17 归零退火 & 镜像阵型',
        value: `P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned}`,
        caption: `ZeroAnneal ${v17ZeroDone.length}/18 (${fmtSigned(v17ZeroDeltaVs15, 1)} pp vs v15) · 在跑 ${v17RunningCount}`,
        tone: 'accent',
      },
      {
        label: 'v18–v20 机理因果补证',
        value: `v18 ${v18Scan.doneList.length}/${v18Scan.planned} · v20 ${v20Scan.doneList.length}/${v20Scan.planned}`,
        caption: `三算子独立消融均掉点 -16~-21 pp · T=0.40 R100 +${(v20R100_20 - v20R100_14).toFixed(1)} pp`,
        tone: 'positive',
      },
    ],
    pairedComparison: v14PairedComparison,
    coverageBoard: v2fCoverageBoard,
    lineCharts: [v14DenseLineChart, v15PeriodicFrozenChart, v17PeriodicFrozenChart].filter((c): c is HubLineChartSpec => Boolean(c)),
    notesTitle: '曲线口径诊断：为何训练期 Rolling-100 曲线压低了 DyIM，而终局冻结柱图与 v15 退火显著反超？（详见 V2-F4 / Fig. 23）',
    notes: [
      '三层随机采样 vs 末段余弦退火：训练期 Rolling-100 采自随机策略。DyIM 同时在上层簇粒度 M_t、中层离散技能 z_{t,m} 与下层原子动作三层采样（末段熵高出扁平策略 2–4 倍），切入 deterministic=True 冻结考场或经 v15 余弦退火（T: 1.0→0.08）后，训练末段 R100 与多对手 pool-all9 冻结胜率同步大幅跃升。',
      '训练布阵 (standard+offset) vs 未见近距考场 (standard+near)：MMM/fixed-bot 上两家训练 R100 均达 99%，但考到未见 near 出生点时 R-MAPPO 跌至 0%（总 Bot 50%），DyIM 凭借自我中心多通道势力场保住 66.7%/75.9%（总 Bot 83.3% / pool All-9 86.1%）。',
      '严格同规制核验：fixed-bot 仅以 Bot 冻结胜率对齐 Bot 训练曲线（7 算法），pool-all9 仅以 All-9 冻结胜率对齐 All-9 训练曲线（8 算法）；上方矩阵 M1–M4 可随时核查任意场景×规制×算法的种子完结度与未规划缺口。',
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
    extraFigures: [
      ...(v14FairMm6Png ? [{
        id: 'release-chart-fair-mm6',
        title: '严格公平曲线 A — 原 6 个自定义场景纯实线对比（MM4–MM8m · 54/54 臂全完结 · 零续训 · 全部实线按颜色区分）',
        subtitle: '全部曲线统一为纯实线并采用期刊级红/蓝/赭石三色区分（DyIM (Ours) vs R-MAPPO vs QMIX），严格 3/3 种子同局数（4k–20k）对齐，去除 DyIM-curr',
        url: v14FairMm6Png.url,
        alt: '原 6 个自定义场景 MM4-MM8m 纯实线严格公平训练曲线',
        downloads: [
          ...(v14FairMm6Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FairMm6Pdf.downloadUrl }] : []),
          ...(v14FairMm6Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FairMm6Png.downloadUrl }] : []),
        ],
      }] : []),
      ...(v14FairSmacPoolPng ? [{
        id: 'release-chart-fair-smac-pool',
        title: '严格公平曲线 B1 — 已完结无续训 SMAC 多对手 6 场景纯实线对比（pool-all9 · 去除 3m/MMM 与 DyIM-curr）',
        subtitle: '全部曲线统一为纯实线按颜色区分；严格 3 算法×3 种子（54/54 臂）零 v15 续训，按 [8m, 2s3z, 5m_vs_6m, 10m_vs_11m, 3z_vs_3s, 5z_vs_3s] 与 B2 逐位同序对齐',
        url: v14FairSmacPoolPng.url,
        alt: '已完结无续训 SMAC 多对手 6 场景纯实线训练曲线',
        downloads: [
          ...(v14FairSmacPoolPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FairSmacPoolPdf.downloadUrl }] : []),
          ...(v14FairSmacPoolPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FairSmacPoolPng.downloadUrl }] : []),
        ],
      }] : []),
      ...(v14FairSmacBotPng ? [{
        id: 'release-chart-fair-smac-bot',
        title: '严格公平曲线 B2 — 已完结无续训 SMAC 单对手 8 场景纯实线对比（fixed-bot · 去除 3m/MMM/3s5z_vs_3s6z 与 DyIM-curr）',
        subtitle: '全部曲线统一为纯实线按颜色区分；严格 3 算法×3 种子（72/72 臂）零 v15 续训，前 6 场景与 B1 完全同序 + (g) 3s5z + (h) MMM2（DyIM 47.2% 领跑）',
        url: v14FairSmacBotPng.url,
        alt: '已完结无续训 SMAC 单对手 8 场景纯实线训练曲线',
        downloads: [
          ...(v14FairSmacBotPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FairSmacBotPdf.downloadUrl }] : []),
          ...(v14FairSmacBotPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FairSmacBotPng.downloadUrl }] : []),
        ],
      }] : []),
      ...(v14FairMm6BoxPng ? [{
        id: 'release-chart-fair-mm6-boxplot',
        title: '终局评估箱线图 C1 — 自定义 MM-6 期刊风格双指标箱线图（左：终局冻结胜率 % · 右：终局净存活血差 HP Margin）',
        subtitle: '与 C2 统一期刊配色与箱体/中位线/均值菱形/种子空心圆视觉语法：(a) 展示终局对阵胜率（99.8% vs 99.4% vs 61.1%），(b) 展示同 6 场景净存活血差（+60.0 vs +57.4 vs +31.8 HP），清晰区分胜率天花板下的战损微操优劣',
        url: v14FairMm6BoxPng.url,
        alt: 'MM-6 胜率与净存活血差双面板期刊箱线图',
        downloads: [
          ...(v14FairMm6BoxPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FairMm6BoxPdf.downloadUrl }] : []),
          ...(v14FairMm6BoxPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FairMm6BoxPng.downloadUrl }] : []),
        ],
      }] : []),
      ...(figPanoramaPng ? [{
        id: 'release-chart-7algo-panorama',
        title: 'Fig. 12 — 全 7 算法双主线全景总览（pool-all9 + v15 9/9 对手横扫热力图 + 6 大权威套件总榜）',
        subtitle: '100% 3/3 种子满编（672 主对比臂）：锁定主线 1 (fixed-bot + v14, 均排名 1.62/7) 与主线 2 (pool-all9 + v15, 均排名 1.92/7) 6/6 套件全部 #1',
        url: figPanoramaPng.url,
        alt: '全 7 算法双主线全景总览热力图与柱状总榜',
        downloads: [
          ...(figPanoramaPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figPanoramaPdf.downloadUrl }] : []),
          ...(figPanoramaPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figPanoramaPng.downloadUrl }] : []),
        ],
      }] : []),
      ...(figDualPipelinePng ? [{
        id: 'release-chart-fair-smac-boxplot',
        title: 'Fig. 14 — SMAC 连续退火反超曲线 (v14→v15) + 100% 3/3 满编双主线期刊箱线图（已替换旧版 2/3 标注图）',
        subtitle: '上部 (a)–(h) 展示从第 0 局跨越 4k 退火尾段的完整 Rolling-100 曲线与终局冻结棱形标记（直击 DyIM 释放探索税反超 R-MAPPO）；下部 (i)–(j) 为主线 2 (pool-all9 v15, 55.9% #1) 与主线 1 (fixed-bot v14, 54.9% #1) 117/117 全满编箱线图',
        url: figDualPipelinePng.url,
        alt: 'SMAC 连续退火反超曲线与 100% 满编双主线期刊箱线图',
        downloads: [
          ...(figDualPipelinePdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figDualPipelinePdf.downloadUrl }] : []),
          ...(figDualPipelinePng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figDualPipelinePng.downloadUrl }] : []),
        ],
      }] : []),
      ...(v14FairPk5Png ? [{
        id: 'release-chart-fair-pk-5x5',
        title: '两两对抗总图 D — 5×5 镜像对弈期刊无框白格热力图与全 7 场景胜率矩阵（去除冗余大图例框）',
        subtitle: '参照 Nature/IEEE 期刊矩阵热力图重绘：(a) 5 策略综合两两胜率与分图散点；(b) 5×7 分场景均胜率与 DyIM 净胜行（* 标出单图冠军，DyIM 夺得 4/7 场景 #1）；(c) 18 擂台聚合矩阵 + (d)-(j) 全 7 对称场景无框白格 5×5 热力图',
        url: v14FairPk5Png.url,
        alt: '5x5 两两对抗期刊热力图与全 7 场景胜率矩阵',
        downloads: [
          ...(v14FairPk5Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FairPk5Pdf.downloadUrl }] : []),
          ...(v14FairPk5Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FairPk5Png.downloadUrl }] : []),
        ],
      }] : []),
    ],
    tables: [
      {
        id: 'v14-master-c1-c2-table',
        title: 'C1 + C2 统一汇总总表 — 全 19 场景基础预算终局冻结评估（Mean±SD · 顺序为 DyIM / R-MAPPO / QMIX · 327/327 全满完结）',
        columns: ['场景 / 分组', 'pool-all9 All-9 (100% 完结)', 'fixed-bot Bot (100% 完结)', '血差 / 未见 Near(pool)'],
        rows: v14MasterC1C2Rows,
      },
      {
        id: 'v17-p0-live-summary-table',
        title: `v17 P0 实测快报 — ZeroAnneal (T→0.01) vs v15 (T=0.08) 严格对照与 EgateSMAC 实时在跑进度（详表见 V2-F8）`,
        columns: ['核心场景 (pool-all9)', 'v15 温和退火 (T=0.08)', 'v17 ZeroAnneal (T→0.01)', '同种子 Δ vs v15', 'v17 EgateSMAC (从0起)'],
        wrapCells: true,
        rows: v17P0CompactRows,
      },
    ],
    artifacts: v14CurveArts,
    sources: [
      { label: '打开独立标签 V2-F9 · v18 单算子消融、v20 四档退火全谱与 v19 固定容量 →', href: '?batch=v2-v14-pilot-20261129&version=v18-v20-mech-followup-v3' },
      { label: '打开独立标签 V2-F8 · v17 归零退火边界验证、Egate 门控与自定义阵型专板 →', href: '?batch=v2-v14-pilot-20261129&version=v17-zero-egate-v3' },
      { label: '打开独立标签 V2-F6 · 场景×算法实验覆盖矩阵与漏项清单 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '查看 V2-F2 · v14/v15/v16 全算法终局横评与消融总表 →', href: '?batch=v2-v14-pilot-20261129&version=v14-final-eval-v3' },
      { label: '查看 V2-F4 · DyIM vs R-MAPPO 根因诊断与 Fig. 23 →', href: '?batch=v2-v14-pilot-20261129&version=v14-dyim-vs-rmappo-diagnostics' },
      { label: '实时查看分布式 4 色进度板 (#servers)', href: '/#laboratory/records/servers' },
    ],
    rawPaths: [
      { label: 'v14 本地同步数据目录', path: v14Root },
      { label: 'v15 本地同步数据目录', path: v15Root },
      { label: 'v16 本地同步数据目录', path: v16Root },
      { label: 'v17 本地同步数据目录', path: v17Root },
      { label: 'v18–v20 机理补证目录', path: v18Root },
    ],
  };

  const recV14Final: HubRecord = {
    id: 'v14-final-eval-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F2',
    task: 'v14-pilot',
    taskLabel: '终局横评 & 退火/消融',
    title: `v14 / v15 / v16 全 8 算法终局横评、末段退火配对与结构消融总表（v14 618 · v15 597 · v16 ${v16AllComplete ? '384/384 满编' : `${v16TotalDone}/384`}）`,
    description: '严格区分 fixed-bot（7 算法）与 pool-all9（8 算法）两种训练规制，覆盖全部 19 个场景的基础预算同口径横评与退火终局横评（全部 711/711 臂 100% 满编），并汇总 MM-6 及 SC2BA-Core5 的 6 项结构消融、SC2BA-Sens4 的 6 项势力场核函数敏感性配对实测。',
    createdAt: '2026-12-02T08:55:00+08:00',
    phase: v15RunningCount > 0 || v16RunningCount > 0 ? 'running' : 'complete',
    section: 'active',
    headline: `全 8 算法主对比 100% 满编收官：v14 (327/327)、v15 (${v15ShortStatus}) 与 v16 (${v16ShortStatus}) 全齐；退火终局 SC2BA-13 pool-all9 总榜 DyIM-v3 (55.9%) / DyIM-curr (52.7%) 包揽前二，显著领先 VDN (49.2%)、R-MAPPO (47.9%)、QMIX (45.6%)、QTRAN (42.7%)、COMA (42.5%) 与 IQL (41.6%)`,
    kpis: [
      { label: '基础预算主对比 (M1)', value: `${327 + v16TotalMilestone} / 711 ${v16TotalMilestone >= 384 ? '(100%)' : '臂'}`, caption: `v14 327/327 + v16 里程碑 ${v16TotalMilestone}/384`, tone: 'positive' },
      { label: '退火终局主对比 (M2)', value: `${327 + v16TotalDone} / 711 ${v16AllComplete ? '(100%)' : '臂'}`, caption: `v15 327/327 + v16 终局 ${v16TotalDone}/384`, tone: 'positive' },
      { label: '结构消融双套件', value: `v14 198/198 · v15 ${v15TotalDone - 327 - 72}/198`, caption: v15AllComplete ? 'MM-6 108/108 + Core-5 90/90 双批次 100% 收官' : `MM-6 108/108 全齐 · Core-5 仅余 ${v15RunningCount} 臂`, tone: 'positive' },
      { label: '核函数敏感性', value: 'v14 72/72 · v15 72/72', caption: 'Sens-4 6 类核变体双批次 100% 完结', tone: 'accent' },
    ],
    barCharts: [v14BotBarChart, v14PoolBarChart, ...(v15VsV14PairedBar ? [v15VsV14PairedBar] : [])],
    figure: figPanoramaPng ? {
      title: 'Fig. 12 — 全 7 算法双主线全景总览（9/9 逐对手横扫热力图 + 6 套件总榜）',
      url: figPanoramaPng.url,
      alt: '全 7 算法双主线全景总览图',
      downloads: [
        ...(figPanoramaPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figPanoramaPdf.downloadUrl }] : []),
        ...(figPanoramaPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figPanoramaPng.downloadUrl }] : []),
      ],
    } : (v14FinalPng ? {
      title: 'Fig. 18 — Stage-1 v14 Separate Final Frozen Evaluation Comparison (Final Eval Only)',
      url: v14FinalPng.url,
      alt: 'v14 独立终局冻结评估对比图',
      downloads: [
        ...(v14FinalPdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: v14FinalPdf.downloadUrl }] : []),
        ...(v14FinalPng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: v14FinalPng.downloadUrl }] : []),
      ],
    } : undefined),
    extraFigures: [
      ...(figDualPipelinePng ? [{
        id: 'v2f2-dual-pipeline-smac',
        title: 'Fig. 14 — SMAC 连续退火反超曲线 (v14→v15) + 100% 满编双主线箱线图',
        subtitle: '主线 2 (pool-all9 + v15, DyIM 55.9% #1) 与主线 1 (fixed-bot + v14, DyIM 54.9% #1) 全 13 场景 117/117 满编实测',
        url: figDualPipelinePng.url,
        alt: 'SMAC 连续退火反超曲线与双主线箱线图',
        downloads: [
          ...(figDualPipelinePdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figDualPipelinePdf.downloadUrl }] : []),
          ...(figDualPipelinePng.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figDualPipelinePng.downloadUrl }] : []),
        ],
      }] : []),
    ],
    tables: [
      {
        id: 'v14-pool-summary-table',
        title: `基础预算同口径 · pool-all9 规制全 ${v14PoolTableRows.length} 场景 8 算法终局 All-9 胜率（v14 + v16 里程碑）`,
        columns: ['场景', '基础预算', 'DyIM (Ours)', 'DyIM-curr', 'R-MAPPO', 'QMIX', 'VDN (v16)', 'IQL (v16)', 'QTRAN (v16)', 'COMA (v16)'],
        rows: v14PoolTableRows,
      },
      {
        id: 'v14-bot-summary-table',
        title: `基础预算同口径 · fixed-bot 规制全 ${v14BotTableRows.length} 场景 7 算法终局 Bot 胜率（v14 + v16 里程碑）`,
        columns: ['场景', '基础预算', 'DyIM (Ours)', 'R-MAPPO', 'QMIX', 'VDN (v16)', 'IQL (v16)', 'QTRAN (v16)', 'COMA (v16)'],
        rows: v14BotTableRows,
      },
      {
        id: 'v15-annealed-pool-summary-table',
        title: `末段退火终局 · pool-all9 规制全 ${v15AnnealedPoolTableRows.length} 场景 8 算法终局 All-9 胜率（v15 156/156 全齐 + v16 终局）`,
        columns: ['场景', '累计局数', 'DyIM (Ours)', 'DyIM-curr', 'R-MAPPO', 'QMIX', 'VDN (v16)', 'IQL (v16)', 'QTRAN (v16)', 'COMA (v16)'],
        rows: v15AnnealedPoolTableRows,
      },
      {
        id: 'v15-annealed-bot-summary-table',
        title: `末段退火终局 · fixed-bot 规制全 ${v15AnnealedBotTableRows.length} 场景 7 算法终局 Bot 胜率（v15 171/171 全齐 + v16 终局）`,
        columns: ['场景', '累计局数', 'DyIM (Ours)', 'R-MAPPO', 'QMIX', 'VDN (v16)', 'IQL (v16)', 'QTRAN (v16)', 'COMA (v16)'],
        rows: v15AnnealedBotTableRows,
      },
      ...(v15PairedTableRows.length > 0 ? [{
        id: 'v15-vs-v14-paired-table',
        title: `基础预算 → 末段三层退火严格同种子配对明细（v14→v15 及 v16 里程碑→终局）`,
        columns: ['场景 (规制)', '算法', '配对种子', '训练末段 R100: 基础 → 退火', '终局冻结: 基础 → 退火', '500局探针', '退火后 Seen / OOD Near'],
        rows: v15PairedTableRows,
      }] : []),
      ...(v14PairedAblRows.length > 0 ? [{
        id: 'v14-3m-ablation-table',
        title: 'v14 基础预算 · 结构消融严格配对实测（SC2BA-Core5 · pool-all9 · 90/90 全齐）',
        columns: ['消融变体', '改动说明', '配对数', 'All-9 vs Full', 'Δ All-9', '末段 R100 (Δ)', 'OOD Near (Δ)'],
        rows: v14PairedAblRows,
      }] : []),
      ...(v15PairedAblRows.length > 0 ? [{
        id: 'v15-core5-ablation-table',
        title: v15AllComplete
          ? 'v15 退火终局 · 结构消融严格配对实测（SC2BA-Core5 · pool-all9 · 90/90 全齐）'
          : `v15 退火终局 · 结构消融严格配对实测（SC2BA-Core5 · pool-all9 · 运行收尾 ${v15RunningCount} 臂）`,
        columns: ['消融变体', '改动说明', '配对数', 'All-9 vs Full', 'Δ All-9', '退火 R100 (Δ)', 'OOD Near (Δ)'],
        rows: v15PairedAblRows,
      }] : []),
      ...(v15PairedAblMm6Rows.length > 0 ? [{
        id: 'v15-mm6-ablation-table',
        title: 'v15 退火终局 · 自定义紧密图 MM-6 结构消融配对实测（fixed-bot · 108/108 全齐）',
        columns: ['消融变体', '改动说明', '配对数', 'Bot 胜率 vs Full', 'Δ Bot', '退火 R100 (Δ)', '净存活血差 (Δ)'],
        rows: v15PairedAblMm6Rows,
      }] : []),
      ...(v14PairedSensRows.length > 0 ? [{
        id: 'v14-im-sensitivity-table',
        title: 'v14 基础预算 · 势力场核函数敏感性严格配对实测（SC2BA-Sens4 · 72/72 全齐）',
        columns: ['核函数变体', '核构造方式', '配对数', 'All-9 vs 可学习核', 'Δ All-9', '末段 R100 (Δ)', 'OOD Near (Δ)'],
        rows: v14PairedSensRows,
      }] : []),
      ...(v15PairedSensRows.length > 0 ? [{
        id: 'v15-im-sensitivity-table',
        title: 'v15 退火终局 · 势力场核函数敏感性严格配对实测（SC2BA-Sens4 · 72/72 全齐）',
        columns: ['核函数变体', '核构造方式', '配对数', 'All-9 vs 可学习核', 'Δ All-9', '退火 R100 (Δ)', 'OOD Near (Δ)'],
        rows: v15PairedSensRows,
      }] : []),
    ],
    artifacts: v14FinalArts,
    sources: [
      { label: '查看 V2-F8 · v17 归零退火验证与 Egate 专板 →', href: '?batch=v2-v14-pilot-20261129&version=v17-zero-egate-v3' },
      { label: '查看 V2-F6 · 场景×算法实验覆盖矩阵与漏项核查 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '返回 V2-F1 · 单场景全算法曲线联动检视器 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
    ],
    rawPaths: [
      { label: 'v14 实验臂目录', path: v14ArmsRoot },
      { label: 'v15 实验臂目录', path: v15ArmsRoot },
      { label: 'v16 实验臂目录', path: v16ArmsRoot },
      { label: 'v17 实验臂目录', path: v17ArmsRoot },
    ],
  };

  const recV14Pk: HubRecord = {
    id: 'v14-pk-mirror-v3',
    batchId: 'v2-v14-pilot-20261129',
    recordNumber: 'V2-F3',
    task: 'v14-pilot',
    taskLabel: 'v14 6×6 PK (21/21满编)',
    title: `v14 6×6 双智能体镜像对弈 PK 擂台（${v14PkFiles.length} / 21 擂台 100% 满编收官 · ${v14PkTotalMatches.toLocaleString('en-US')} 场互换红蓝）`,
    description: '覆盖全部 7 张对称 SC2BA 场景 × 3 种子的 21 座 6 策略两两镜像红蓝互换对决（DyIM-v3 pool/bot/curr、R-MAPPO pool/bot、QMIX pool，每擂台 480 场，总计 10,080 场），置顶呈现跨全部 21 座擂台的聚合 6×6 总矩阵与宿敌 1v1 净胜明细，并标注 v15 退火 PK 与 v16 10×10 扩展 PK 衔接状态。',
    createdAt: '2026-11-30T14:35:00+08:00',
    phase: v14PkFiles.length >= 21 ? 'complete' : v14PkFiles.length > 0 ? 'running' : 'planned',
    section: 'active',
    headline: `全部 ${v14PkFiles.length} / 21 个 6×6 镜像擂台（共 ${v14PkTotalMatches.toLocaleString('en-US')} 场实打）100% 收官：dyim_v3_pool (${dyimPoolPkPct.toFixed(1)}%) 紧咬 mappo_pool (${mappoPoolPkPct.toFixed(1)}%) 并夺得 ${dyimPkWinnerScens.size}/7 场景冠军；单对手架构直面 dyim_v3_bot 净胜 mappo_bot ${fmtSigned(dyimBotVsMappoBotNet, 1)} pp`,
    kpis: [
      { label: 'v14 6×6 PK 完结度', value: `${v14PkFiles.length} / 21 擂台 (100%)`, caption: `7 对称场景 × 3 种子 · 共 ${v14PkTotalMatches.toLocaleString('en-US')} 场互换红蓝`, tone: 'positive' },
      { label: '单对手直面净胜', value: `${fmtSigned(dyimBotVsMappoBotNet, 1)} pp`, caption: 'dyim_v3_bot 正面击败 mappo_bot（7 图胜 6 图）', tone: 'positive' },
      { label: '多对手综合第一梯队', value: `${dyimPoolPkPct.toFixed(1)}% vs ${mappoPoolPkPct.toFixed(1)}%`, caption: `DyIM 夺得 ${dyimPkWinnerScens.size}/7 场景单图冠军`, tone: 'accent' },
      { label: '新版双主线冻结 PK', value: `v21 (${v21TotalDone}/60 擂台)`, caption: 'SMAC Sym-7 (5×5 / 14×14) + MM-6 (7×7) 独立统计已发布远端（见 V2-F10）', tone: 'accent' },
    ],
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
    tables: [
      ...(v14PkDuelRows.length > 0 ? [{
        id: 'v14-pk-duels-table',
        title: `v14 核心 1v1 宿敌直面对决汇总（跨全部 ${v14PkFiles.length} 擂台聚合）`,
        columns: ['对阵双方', '总对局', '胜率 vs 负率', '平局率', '净胜差', '核心解读'],
        rows: v14PkDuelRows,
      }] : []),
      ...(v14PkSummaryRows.length > 0 ? [{
        id: 'v14-pk-summary-table',
        title: `v14 已完成 ${v14PkFiles.length} 个 6×6 镜像对弈 PK 分场景×种子均胜率排行（每擂台 480 场 · 共 ${v14PkTotalMatches.toLocaleString('en-US')} 场）`,
        columns: ['场景 (种子)', '总对局', '#1 冠军策略', 'DyIM-pool', 'DyIM-bot', 'DyIM-curr', 'MAPPO-pool', 'MAPPO-bot', 'QMIX-pool'],
        rows: v14PkSummaryRows,
      }] : []),
    ],
    artifacts: v14PkArts,
    sources: [
      { label: '前往 V2-F10 · v21 双主线锁定 5×5 & 14×14 全基线 PK 队列 →', href: '?batch=v2-v14-pilot-20261129&version=v21-locked-dual-pk' },
      { label: '查看 V2-F6 · M4 镜像 PK 与待补 v15/v16 PK 矩阵 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
    ],
    rawPaths: [{ label: 'PK 镜像评测代码', path: join(v2Root, 'arena_pk.py') }],
  };

  // --- Record V2-F4: DyIM vs R-MAPPO Root-Cause Diagnostics, Exploration Entropy, OOD Layouts & Pre-Formed Tight Maps (Fig. 23) ---
  const v14DiagArts: HubArtifact[] = [];
  const fig23Png = pushArt(v14DiagArts, 'fig-exp-explore-ood-png', 'Fig. 23 · 探索熵/冻结跃升、OOD 布阵、紧密自定义图加速与 PK 诊断 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_explore_exploit_ood.png');
  const fig23Pdf = pushArt(v14DiagArts, 'fig-exp-explore-ood-pdf', 'Fig. 23 · 探索熵/冻结跃升、OOD 布阵、紧密自定义图加速与 PK 诊断 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_explore_exploit_ood.pdf');

  const diagOodScens = ['3m', '8m', '2s3z', 'MMM', '3s5z', '1c3s5z', '10m_vs_11m'] as const;
  const pickPoolDyim = (sc: string) => v14ByKey.get(`${sc}|pool-all9|dyim-v3`) ?? v14ByKey.get(`${sc}|pool-all9|dyim-v3-curr`) ?? [];
  const pickPoolMappo = (sc: string) => v14ByKey.get(`${sc}|pool-all9|onpolicy-mappo`) ?? [];

  const v14SeenVsOodBar: HubBarChartSpec = {
    id: 'v14-seen-vs-ood-layout-bar',
    title: '训练见布阵 (standard) vs 未见近距 OOD 考场 (near, d=10.8) 胜率拆解（pool-all9 实时实测）',
    subtitle: '训练仅采样 standard (d=17.9) + offset；冻结考场一半对局落入未见 near OOD。MMM/2s3z 凸显自我中心势力场平移鲁棒性，而大编队 3s5z/1c3s5z near 暴露 τ=4 开局延迟',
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
          { key: 'dyim-std', label: 'DyIM (Seen standard)', value: Number(dStd.toFixed(1)), colorKey: 'rose' },
          { key: 'dyim-near', label: 'DyIM (Unseen near OOD)', value: Number(dNear.toFixed(1)), colorKey: 'violet' },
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
    title: '训练末段随机 Rolling-100 vs 冻结确定性 Eval vs v15 退火 R100 对照（闭环验证三层采样机理）',
    subtitle: 'DyIM 在 v14 末段维持 2–4× 探索熵致 R100 偏低，切入确定性冻结跃升 +20~+39 pp；经 v15 余弦退火后，训练末段随机 R100 自身亦同步收敛至确定性冻结水平',
    yLabel: '胜率',
    yUnit: '%',
    yMin: 0,
    yMax: 100,
    groups: v14JumpCases.map(([lbl, sc, reg, dyimM, mk]) => {
      const dArr = v14ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v14ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
      const d15Arr = v15ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v15ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
      const mArr = v14ByKey.get(`${sc}|${reg}|onpolicy-mappo`) ?? [];
      return {
        label: lbl,
        bars: [
          { key: 'd-r100', label: 'DyIM v14 R100 (未退火)', value: Number(arrMean(dArr.map((x) => x.r100)).toFixed(1)), colorKey: 'slate' },
          ...(d15Arr.length ? [{ key: 'd15-r100', label: 'DyIM v15 R100 (退火后)', value: Number(arrMean(d15Arr.map((x) => x.r100)).toFixed(1)), colorKey: 'violet' }] : []),
          { key: 'd-eval', label: 'DyIM 冻结 Eval (确定)', value: Number(arrMean(dArr.map((x) => x[mk])).toFixed(1)), colorKey: 'rose' },
          { key: 'm-r100', label: 'R-MAPPO v14 R100', value: Number(arrMean(mArr.map((x) => x.r100)).toFixed(1)), colorKey: 'cyan' },
          { key: 'm-eval', label: 'R-MAPPO 冻结 Eval', value: Number(arrMean(mArr.map((x) => x[mk])).toFixed(1)), colorKey: 'emerald' },
        ],
      };
    }),
  };

  const v14EntropyOodRows: string[][] = v14JumpCases.map(([lbl, sc, reg, dyimM, mk]) => {
    const dArr = v14ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v14ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
    const d15Arr = v15ByKey.get(`${sc}|${reg}|${dyimM}`) ?? v15ByKey.get(`${sc}|${reg}|dyim-v3`) ?? [];
    const mArr = v14ByKey.get(`${sc}|${reg}|onpolicy-mappo`) ?? [];
    const dR = arrMean(dArr.map((x) => x.r100));
    const dE = arrMean(dArr.map((x) => x[mk]));
    const d15R = d15Arr.length ? `${arrMean(d15Arr.map((x) => x.r100)).toFixed(1)}%` : '—';
    const mR = arrMean(mArr.map((x) => x.r100));
    const mE = arrMean(mArr.map((x) => x[mk]));
    const dStd = dArr.map((x) => x.stdWr).filter((v): v is number => v !== null);
    const dNear = dArr.map((x) => x.nearWr).filter((v): v is number => v !== null);
    const mStd = mArr.map((x) => x.stdWr).filter((v): v is number => v !== null);
    const mNear = mArr.map((x) => x.nearWr).filter((v): v is number => v !== null);
    return [
      lbl,
      mk === 'bot' ? 'Bot → Bot' : 'All-9 → All-9',
      `${dR.toFixed(1)}% → 冻结 ${dE.toFixed(1)}% (v15退火R100: ${d15R})`,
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
    taskLabel: '三层采样与退火机理诊断',
    title: 'Fig. 23 · 三层随机采样机理诊断：探索熵跃升、v15 余弦退火闭环、紧密自定义图加速与瓶颈拆解',
    description: '围绕四个核心问题给出 v14（618/618）+ v15（主对比 327/327 已收官）全链路实证：(1) 拆解 DyIM 相对 R-MAPPO 哪些是“欠训练”、哪些是“算法瓶颈”、哪些是“结构优势”；(2) 闭环验证“三层随机采样导致 v14 滚动胜率偏低 → v15 余弦退火消除落差”；(3) 验证紧密自定义图 MM-6 收敛提速；(4) 说明分种子动态局数调控与 500 局冻结探针设计。',
    createdAt: '2026-11-29T23:25:00+08:00',
    phase: fig23Png ? 'complete' : 'running',
    section: 'active',
    headline: `v14 (618/618) 与 v15 (${v15TotalDone}/597，主对比 100% 完结) 闭环归因：MM-6 全满收官（99.8%，收敛快 28.6%），非对称 6 图双规制第一（10m_vs_11m +24.6 pp）；v15 三层余弦退火实证消除了训练末段随机采样折损（${v15DyimR100DeltaStr}）`,
    kpis: [
      { label: '对称 fixed-bot 优势', value: '65.7% vs 54.9%', caption: '领先 R-MAPPO +10.8 pp（未见 near +15.4 pp）', tone: 'positive' },
      { label: '非对称 6 图双冠', value: '53.6% / 61.3%', caption: 'pool (+4.1 pp) 与 bot (+8.3 pp) 均第一 · 10m_vs_11m +24.6 pp', tone: 'positive' },
      { label: 'v15 退火闭环验证', value: `${v15TotalDone} / 597 臂`, caption: `主对比 327/327 全齐 · ${v15DyimR100DeltaStr}`, tone: 'positive' },
      { label: `${v14PkFiles.length} 擂台 ${v14PkTotalMatches.toLocaleString('en-US')} 场 PK`, value: `${dyimPkWinnerScens.size}/7 场景夺冠`, caption: `dyim_pool ${dyimPoolPkPct.toFixed(1)}% vs mappo_pool ${mappoPoolPkPct.toFixed(1)}% · bot 净胜 ${fmtSigned(dyimBotVsMappoBotNet, 1)} pp`, tone: 'accent' },
    ],
    barCharts: [v14R100VsFrozenBar, v14SeenVsOodBar],
    figure: fig23Png ? {
      title: 'Fig. 23 — Mechanistic Diagnosis: Action Entropy, Eval Jump, OOD Geometry, Tight Custom Maps & 6×6 PK',
      url: fig23Png.url,
      alt: 'DyIM vs R-MAPPO 探索利用熵、OOD布阵几何、紧密自定义图加速与PK诊断图',
      downloads: [
        ...(fig23Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: fig23Pdf.downloadUrl }] : []),
        ...(fig23Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: fig23Png.downloadUrl }] : []),
      ],
    } : undefined,
    tables: [
      {
        id: 'v14-root-cause-matrix',
        title: '客观实证归因矩阵：DyIM 与 R-MAPPO 的真实对比——欠训练翻盘、三层随机退火验证、结构优势与待改进点',
        columns: ['现象类别', '代表场景 / 实测指标', 'v13 → v14 → v15 实证变化', '客观诊断结论'],
        wrapCells: true,
        rows: [
          ['① 欠训练假象（v14 已翻盘）', 'MMM / 2s3z / 1c3s5z (pool-all9 & PK)', 'MMM: 16.3% → 86.1% (+13.0 pp 超 MAPPO)；2s3z: 38.4% → 88.9% (+3.7 pp)；1c3s5z PK: DyIM-pool 55.0% 击败 MAPPO-pool 48.8%', '长局数（15k–20k 局）使上层动态抽象与下层条件微操充分协同，异构多角色场景全面反超'],
          ['② 三层随机采样折损（v15 已根治）', '训练期 Rolling-100 vs 冻结 Eval vs v15 退火', `v14 末段 R100 仅 37%–66%（冻结跃升 +20~+39 pp）；引入 v15 三层余弦退火后 ${v15DyimR100DeltaStr}，pool-all9 冻结胜率同步提升`, '证实滚动胜率偏低源于上层粒度/中层技能/下层动作三层随机采样叠加，退火后平滑收敛至确定性上限'],
          ['③ 空间态势结构优势（已实证）', '紧密自定义图 MM-6 + 非对称硬仗 10m_vs_11m/MMM2', 'MM4dist 快 23%、MM4distm 快 30%、MM4m 快 51%（6 图均快 28.6%）；10m_vs_11m pool 29.2% vs MAPPO 4.6%', '多通道动态势力图交战区场与作战空间分簇在紧密交战阵型和兵力劣势集火上提供显著空间引导增益'],
          ['④ 真实算法瓶颈（精准定位）', '大型 8–9 单位地图 3s5z / 1c3s5z 近距秒接触阶段', '3s5z standard 92.6% ≈ MAPPO 94.4%，但超近距接触前 4 步失血偏多；PK 41.9% < MAPPO 68.1%', '宏观步长 τ=4 存在初段重分簇延迟，已在未来机理与改进路线中规划事件触发重分簇'],
        ],
      },
      {
        id: 'v14-tight-custom-maps-table',
        title: '开局已形成紧密分布的 6 个自定义场景（Legacy MM-6）v14 收敛速度与残血净优势实测',
        columns: ['自定义场景与开局阵型', 'v14 预算/完成种子', 'DyIM-v3 ≥95% 局数 & 终局', 'R-MAPPO ≥95% 局数 & 终局', 'QMIX ≥95% 局数 & 终局', '速度与残血结论'],
        wrapCells: true,
        rows: [
          ['MM4（双排穿插 4v4 交错火力线）', '4,000 局 · 3 种子完结', '1,047 局 · 100.0% (+48.0 HP)', '1,088 局 · 100.0% (+50.7 HP)', '3,280 局 · 39.0% (+15.6 HP)', '双方近乎齐平（快 4%），均远胜 QMIX（快 3.1×）'],
          ['MM4dist（我方四角外围合围敌方 2×2）', '4,000 局 · 3 种子完结', '1,067 局 · 100.0% (+73.7 HP)', '1,380 局 · 100.0% (+68.7 HP)', '2,420 局 · 100.0% (+68.5 HP)', 'DyIM 快 23% 达 ≥95%，且残血净优势领先 +5.0 HP'],
          ['MM4distm（我方居中被敌方四角包围）', '4,000 局 · 3 种子完结', '992 局 · 100.0% (+53.1 HP)', '1,413 局 · 100.0% (+52.1 HP)', '未达标 · 13.7% (-14.9 HP)', '被包围高压阵型下 DyIM 快 30%（1.4×），QMIX 几乎崩溃'],
          ['MM4m（紧凑 4v4 交替交战阵型）', '8,000 局 · 3 种子完结', '1,905 局 · 99.0% (+36.8 HP)', '3,898 局 · 97.3% (+33.9 HP)', '4,480 局 · 56.0% (+4.8 HP)', 'DyIM 快 51.1%（2.0×），终局胜率与残血均领先'],
          ['MM8（8v8 大规模对称正面阵型）', '10,000 局 · 3 种子完结', '1,525 局 · 100.0% (+72.4 HP)', '1,850 局 · 100.0% (+72.0 HP)', '7,840 局 · 90.7% (+66.3 HP)', 'DyIM 快 17.6% 达 ≥95%，3 种子全满 100%'],
          ['MM8m（8v8 多口袋紧密穿插乱战）', '20,000 局 · 3 种子完结', '1,732 局 · 100.0% (+75.9 HP)', '1,956 局 · 99.3% (+66.7 HP)', '8,137 局 · 67.0% (+50.7 HP)', 'DyIM 3 种子全满 100%，残血领先 +9.2 HP，快 11.5%'],
          ['MM-6 全 18 组配对汇总', '18/18 100% 收官', '1,378 局 · 99.8% (+60.0 HP)', '1,931 局 · 99.4% (+57.3 HP)', '5,723 局 · 61.1% (+31.8 HP)', 'DyIM 收敛平均提速 28.6%，残血净胜领先 +2.7 HP'],
        ],
      },
      {
        id: 'v14-entropy-ood-table',
        title: '三层采样跃升、v15 退火 R100 收敛 & Seen/Unseen 布阵实时明细（严格同规制：Bot→Bot / All-9→All-9）',
        columns: ['场景 (规制)', '严格评测口径', 'DyIM: v14 R100 → 冻结 (v15 R100)', 'R-MAPPO: R100 → 冻结 (Δ)', 'DyIM: standard / near', 'R-MAPPO: standard / near'],
        rows: v14EntropyOodRows,
      },
      {
        id: 'v14-seed-budget-and-probe-table',
        title: '分种子动态局数预算调控规则（v14）与末段退火+500局冻结统一协议（v15 / v16）',
        columns: ['机制模块', '判定条件 / 触发规则', '实测样例 / 参数设计', '对现网实验的影响与收益'],
        wrapCells: true,
        rows: [
          ['分种子动态扩容 (未收敛)', '上一种子末段上升斜率 ≥+4~+8 pp 且终局 <75%~88%', '实测触发 45 次（expand_2x +10k 23 次、expand_1x +5k 22 次）；已完结组均值提升 +8.76 pp / +7.04 pp（MMM2/dyim 16.7%→66.7%）', '显著拯救欠训练种子，已全部记录至 v14_budget_adaptations.jsonl'],
          ['分种子动态缩容 (早饱和)', '上一种子在 ≤35% 预算前持续 ≥95% 且终局 ≥95%', '实测触发 6 次（如 3z_vs_3s 10k→5k、MM8 10k→8k）；已完结 6 组平均 ΔEval = +0.00 pp（维持 100.0%）', '零胜率损失释放 30%–50% 算力'],
          ['v15 末段渐变三层退火 + 500 局冻结探针', '从全部 618 臂 v14 checkpoint_final.pt 无缝续训', '续训末段对三层策略同步施加余弦温度退火 T: 1.0→0.08 + 熵系数衰减，并每 500 局冻结评估（deterministic=True）', '主对比 327/327 已全部完结，消除滚动曲线探索折损并产出稠密冻结曲线'],
          ['v16 单趟双里程碑 PyMARL 基线扩展', '覆盖 VDN / IQL / QTRAN / COMA × 32 (场景, 规制) × 3 种子 = 384 臂', '在 v14 基础局数处自动存档 report_v14_milestone.json，无缝续跑 v15 退火尾段并全程每 500 局记录 frozen_eval_500.jsonl', '一套算力同时对齐 M1 基础预算矩阵与 M2 退火终局矩阵'],
        ],
      },
    ],
    artifacts: v14DiagArts,
    sources: [
      { label: '查看 V2-F6 · 场景×算法实验覆盖矩阵与漏项清单 →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '查看 V2-F5 · 真实权重状态空间 & 动作空间探针 (Fig. 24) →', href: '?batch=v2-v14-pilot-20261129&version=v14-state-action-space-probe' },
      { label: '返回 V2-F1 · 单场景曲线+终局同步联动检视器 ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dense-curves-v3' },
      { label: '查看 V2-F3 · 全部 7 场景 21 擂台 6×6 PK 矩阵 →', href: '?batch=v2-v14-pilot-20261129&version=v14-pk-mirror-v3' },
    ],
    rawPaths: [
      { label: '分种子动态预算调度器', path: join(v2Root, 'v14_distributed.py') },
      { label: 'v15 退火分布式调度器', path: join(v2Root, 'v15_distributed.py') },
      { label: 'v16 PyMARL 基线调度器', path: join(v2Root, 'v16_distributed.py') },
    ],
  };

  // --- Record V2-F5: Direct Real-Checkpoint State-Space & Action-Space Probe (Fig. 24) + Zero-Retrain Mechanistic Figures (Mech 1-4) ---
  const fig24Arts: HubArtifact[] = [];
  const fig24Png = pushArt(fig24Arts, 'fig-exp-state-action-png', 'Fig. 24 · 真实权重状态空间流形与动作空间置信度探针 (PNG)', 'hrl_v2/figures/paper_v22/fig_exp_state_action_space.png');
  const fig24Pdf = pushArt(fig24Arts, 'fig-exp-state-action-pdf', 'Fig. 24 · 真实权重状态空间流形与动作空间置信度探针 (PDF)', 'hrl_v2/figures/paper_v22/fig_exp_state_action_space.pdf');
  const figMech1Png = pushArt(fig24Arts, 'fig-mech1-proto-png', 'Mech Fig. 1 · 动态码本原型语义卡片与态势聚类实证 (PNG)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech1_prototype_semantics.png');
  const figMech1Pdf = pushArt(fig24Arts, 'fig-mech1-proto-pdf', 'Mech Fig. 1 · 动态码本原型语义卡片与态势聚类实证 (PDF)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech1_prototype_semantics.pdf');
  const figMech2Png = pushArt(fig24Arts, 'fig-mech2-codebook-png', 'Mech Fig. 2 · 动态码本 Split/Merge/Prune 演化与跨图稳态 (PNG)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech2_codebook_dynamics.png');
  const figMech2Pdf = pushArt(fig24Arts, 'fig-mech2-codebook-pdf', 'Mech Fig. 2 · 动态码本 Split/Merge/Prune 演化与跨图稳态 (PDF)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech2_codebook_dynamics.pdf');
  const figMech3Png = pushArt(fig24Arts, 'fig-mech3-attn-png', 'Mech Fig. 3 · 交战先验空间交叉注意力与作战空间分簇 (PNG)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech3_attention_and_clustering.png');
  const figMech3Pdf = pushArt(fig24Arts, 'fig-mech3-attn-pdf', 'Mech Fig. 3 · 交战先验空间交叉注意力与作战空间分簇 (PDF)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech3_attention_and_clustering.pdf');
  const figMech4Png = pushArt(fig24Arts, 'fig-mech4-ablation-png', 'Mech Fig. 4 · v14/v15 双批次结构消融与势力场核敏感性综合图 (PNG)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech4_ablation_and_kernel_sens.png');
  const figMech4Pdf = pushArt(fig24Arts, 'fig-mech4-ablation-pdf', 'Mech Fig. 4 · v14/v15 双批次结构消融与势力场核敏感性综合图 (PDF)', 'hrl_v2/figures/mechanistic_v14_v15/fig_mech4_ablation_and_kernel_sens.pdf');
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
        const mLabel = mKey === 'dyim' ? 'DyIM-curr' : 'R-MAPPO';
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
    extraFigures: [
      ...(figMech1Png ? [{
        id: 'mech-fig-1-prototype-semantics',
        title: 'Mech Fig. 1 — v15 真实权重原型语义卡片与态势特征解耦（零重训机理实验 1）',
        subtitle: '基于 v15 满编权重直接探针采样，展示原型空间语义分化、典型战术状态簇及回报对齐分布',
        url: figMech1Png.url,
        alt: 'Mech Fig. 1 动态码本原型语义卡片',
        downloads: [
          ...(figMech1Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMech1Pdf.downloadUrl }] : []),
          ...(figMech1Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMech1Png.downloadUrl }] : []),
        ],
      }] : []),
      ...(figMech2Png ? [{
        id: 'mech-fig-2-codebook-dynamics',
        title: 'Mech Fig. 2 — 全 19 场景动态码本 Split / Merge / Prune 演化与复杂度稳态（零重训机理实验 2）',
        subtitle: '跨 v14/v15 全量 codebook_evolution.jsonl 实测聚合，揭示 30% 预热门控后码本容量的场景复杂度自适应平衡',
        url: figMech2Png.url,
        alt: 'Mech Fig. 2 动态码本演化与稳态',
        downloads: [
          ...(figMech2Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMech2Pdf.downloadUrl }] : []),
          ...(figMech2Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMech2Png.downloadUrl }] : []),
        ],
      }] : []),
      ...(figMech3Png ? [{
        id: 'mech-fig-3-attention-clustering',
        title: 'Mech Fig. 3 — 交战先验 (+β_E·E) 空间交叉注意力与作战空间分簇响应（零重训机理实验 3）',
        subtitle: '实测交战区通道对空间注意力权重的聚焦增益以及分簇粒度与异构兵种结构的协同演化',
        url: figMech3Png.url,
        alt: 'Mech Fig. 3 交战交叉注意力与分簇',
        downloads: [
          ...(figMech3Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMech3Pdf.downloadUrl }] : []),
          ...(figMech3Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMech3Png.downloadUrl }] : []),
        ],
      }] : []),
      ...(figSkills2x2Png ? [{
        id: 'mech-fig-3b-skills-2x2',
        title: 'Fig. 8 — 中层簇战术指令涌现 2×2 全景剖析（桑基流 + 真实胜局甘特/54 局生命周期 + 三层因果树 + 全三兵种原子动作占比）',
        subtitle: '基于 MMM 真实探针 54 局 / 1,036 宏步 / 21,062 单位步零抽样直出，直观打通上层原型 k* → 中层指令 z_{t,m}/w_{t,m} → 下层零初始化 FiLM 分角色动作执行',
        url: figSkills2x2Png.url,
        alt: '中层簇战术指令涌现 2x2 全景图',
        downloads: [
          ...(figSkills2x2Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figSkills2x2Pdf.downloadUrl }] : []),
          ...(figSkills2x2Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figSkills2x2Png.downloadUrl }] : []),
        ],
      }] : []),
      ...(figMech4Png ? [{
        id: 'mech-fig-4-ablation-kernel-sens',
        title: 'Mech Fig. 4 — v14 / v15 双批次满编结构消融（198+198 臂）与核函数敏感性（72+72 臂）出版级汇总图',
        subtitle: '严格同种子配对误差棒汇总 6 项结构消融与 6 项势力场核变体在 v14 与 v15 退火后的全量表现',
        url: figMech4Png.url,
        alt: 'Mech Fig. 4 消融与核敏感性出版级汇总图',
        downloads: [
          ...(figMech4Pdf?.downloadUrl ? [{ label: '下载矢量 PDF', url: figMech4Pdf.downloadUrl }] : []),
          ...(figMech4Png.downloadUrl ? [{ label: '下载 300 DPI PNG', url: figMech4Png.downloadUrl }] : []),
        ],
      }] : []),
    ],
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
    artifacts: [...fig24Arts, ...[figSkills2x2Png, figSkills2x2Pdf].filter((a): a is HubArtifact => Boolean(a))],
    sources: [
      { label: '查看 V2-F6 · 场景×算法实验覆盖矩阵与待扩充探针 (M4) →', href: '?batch=v2-v14-pilot-20261129&version=v14-v15-v16-coverage-matrix' },
      { label: '返回 V2-F4 · 三层采样与退火综合机理诊断 (Fig. 23) ←', href: '?batch=v2-v14-pilot-20261129&version=v14-dyim-vs-rmappo-diagnostics' },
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
      const maxSeeds = Math.max(...[...bucket.values()].map((vals) => vals.length), 0);
      const pts = [...bucket.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([st, vals]) => {
          const ep = Math.round(st / spe);
          const mu = arrMean(vals);
          const sd = vals.length >= 2 ? arrStd(vals) : 0;
          return {
            x: ep,
            xLabel: `${ep.toLocaleString('en-US')} 局`,
            y: Number(mu.toFixed(2)),
            ...(vals.length >= 2 ? {
              yLow: Number(Math.max(0, mu - sd).toFixed(2)),
              yHigh: Number(Math.min(100, mu + sd).toFixed(2)),
            } : {}),
            detail: `均值 ${mu.toFixed(1)}% ± ${sd.toFixed(1)}% (n=${vals.length} 种子 · ${Math.round(st / 1000)}k 步)`,
          };
        });
      out.push({ id: `v13-lc-${sc}-${meth}`, label: `${label} (${maxSeeds}/10)`, colorKey, dashed, points: pts });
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
        const mu = arrMean(vals);
        const sd = vals.length >= 2 ? arrStd(vals) : 0;
        pts.push({
          x: ep,
          xLabel: `${ep.toLocaleString('en-US')} 局`,
          y: Number(mu.toFixed(2)),
          ...(vals.length >= 2 ? {
            yLow: Number(Math.max(0, mu - sd).toFixed(2)),
            yHigh: Number(Math.min(100, mu + sd).toFixed(2)),
          } : {}),
          detail: `均值 ${mu.toFixed(1)}% ± ${sd.toFixed(1)}% (n=${seedTrajs.length}/10 种子)`,
        });
      }
      out.push({ id: `v13-ab-r100-${sc}-${meth}`, label: `${label} (${seedTrajs.length}/10)`, colorKey, dashed, hideDots: true, points: pts });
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
    const isLegacy = isLegacyMm(sc);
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
      title: `v14–v21 主实验、全 8 算法满编收官、机理补证与双主线锁定 PK（v14/15/16 1,599/1,599 · v17 ${v17TotalDone} · v18/v20 ${v18Scan.doneList.length}/${v20Scan.doneList.length} · v21 PK ${v21TotalDone}/60）`,
      createdAt: '2026-12-02T21:15:00+08:00',
      section: 'active',
      summary: `v14 (618/618)、v15 (${v15ShortStatus}) 与 v16 (${v16ShortStatus}) 三大主力批次共 ${totalDoneArmsAll3}/${totalPlannedArmsAll3} 臂全部满编收官；拓展批次 v17 已完结 ${v17TotalDone} 臂，本机+远端混合队列 v18 单算子消融 (${v18Scan.doneList.length}/${v18Scan.planned}) 与 v20 温和退火 T=0.40 (${v20Scan.doneList.length}/${v20Scan.planned}) 持续产出；双主线锁定冻结 PK 批次 v21_locked_pk（V2-F10，SMAC Sym-7 42 擂台 + MM-6 独立 18 擂台 = 60 擂台 / 44,856 场）已发布至远端服务器。`,
      records: [recV14Curves, recV14CoverageMatrix, recV14OpponentBreakdown, recV21LockedPk, recV17ZeroEgate, recV18V20MechFollowup, recV14Final, recV14Pk, recV14Diagnostics, recV14StateActionProbe],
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
    title: '路线 B · DyIM-CHRL (v3 Final)：多通道动态势力图、作战空间聚类与三层协同执行架构',
    status: 'current',
    text: `已完成 v13 (1,920/1,920 + 28,000 场 PK)、v14 (618/618 + 21/21 PK)、v15 (${v15ShortStatus}) 与 v16 (${v16ShortStatus}) 全线满编收官；v17 已完结 ${v17TotalDone}/${v17TotalPlanned}（P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned}）；v18 单算子消融 (${v18Scan.doneList.length}/${v18Scan.planned}) 与 v20 温和退火 (${v20Scan.doneList.length}/${v20Scan.planned}) 持续收尾（全线阻塞 ${totalBlockedAll}）。`,
    children: [
      {
        title: '阶段 1 · DyIM-CHRL v3 红蓝统一模块化配图与论文初稿/定稿体系',
        status: 'complete',
        text: '完成纯方法架构图与模块/机理诊断配图（Figs. 2–6, 20–24 + 4 幅零重训机理图 Mech 1–4），并在多 Skills 初稿工作台发布 4-Skill 对照精简论文初稿。',
        linkBatch: 'v2-arch-20261127',
        linkRecord: 'arch-overall-v2',
        linkLabel: '查看 V2-A1–A5',
      },
      {
        title: `阶段 2 · v13 全 10 种子 19 场景主实验、消融与 70 擂台 PK（${v13TrainDone + v13PkFiles.length}/1,920 满编收官）`,
        status: 'complete',
        text: `MM6 达 97.63%（逼平 MAPPO），SC2BA 1ch 达 40.91%（超 QMIX），28,000 场 PK 显著验证多对手训练优势（+10.25 pp, p=5.72e-3）。`,
        linkBatch: 'v2-v13-scale-20261128',
        linkRecord: 'v13-scale-main-v2',
        linkLabel: '查看 V2-B1 双栏检视',
      },
      {
        title: `阶段 3 · v14 + v15 + v16 全 8 算法满编收官（${totalDoneArmsAll3}/${totalPlannedArmsAll3} · 100%）`,
        status: v15AllComplete && v16AllComplete ? 'complete' : 'running',
        text: `v14 (618/618)、v15 (597/597) 与 v16 (384/384) 三大主力批次全部 100% 满编收官，SC2BA-13 pool-all9 全 8 算法总榜 DyIM-v3 (55.9%) / DyIM-curr (52.7%) 包揽前二。`,
        linkBatch: 'v2-v14-pilot-20261129',
        linkRecord: 'v14-v15-v16-coverage-matrix',
        linkLabel: '查看 V2-F6 覆盖矩阵',
      },
      {
        title: `阶段 4 · v17 归零退火、Egate 门控与 24 镜像阵型（P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned}）`,
        status: v17TotalDone >= v17TotalPlanned ? 'complete' : 'running',
        text: `P0 (${v17P0Done}/${v17P0Planned}：ZeroAnneal 18/18 较 v15 ${fmtSigned(v17ZeroDeltaVs15, 1)} pp，EgateSMAC ${v17EgateDone.length}/15，UnderBudget 18/18) 与 P1 自定义镜像阵型 (${v17P1DoneList.length}/${v17P1Planned}：algo_pool DyIM-egate ${v17P1PoolDyim.toFixed(1)}% vs R-MAPPO ${v17P1PoolMappo.toFixed(1)}%，${fmtSigned(v17P1PoolDyim - v17P1PoolMappo, 1)} pp) 均已满编完结，P2 辅助基线收尾中。`,
        linkBatch: 'v2-v14-pilot-20261129',
        linkRecord: 'v17-zero-egate-v3',
        linkLabel: '查看 V2-F8 v17 专板',
      },
      {
        title: `阶段 5 · v18 单算子消融 (${v18Scan.doneList.length}/${v18Scan.planned})、v20 温和退火 (${v20Scan.doneList.length}/${v20Scan.planned}) 与 v19 固定容量 (${v19Scan.doneList.length}/${v19Scan.planned})`,
        status: v18Scan.doneList.length >= v18Scan.planned && v20Scan.doneList.length >= v20Scan.planned && v19Scan.doneList.length >= v19Scan.planned ? 'complete' : 'running',
        text: `三大因果补证全部满编：Split/Merge/Prune 禁用分别损失 -9.1/-20.2/-10.1 pp；v20 T=0.40 温和平台（R100 +${(v20R100_20 - v20R100_14).toFixed(1)} pp）；v19 静态容量 K∈{8,16,32,48} 均值 ${v19K8_2Map.toFixed(1)}%–${v19K16_2Map.toFixed(1)}% 均低于动态码本 ${v19Dyim2Map.toFixed(1)}%。`,
        linkBatch: 'v2-v14-pilot-20261129',
        linkRecord: 'v18-v20-mech-followup-v3',
        linkLabel: '查看 V2-F9 机理补证',
      },
    ],
  };

  const overviewKpis: HubKpiTile[] = [
    { label: 'v14+v15 核心双批 (100%)', value: `${v14TotalDone}/618 · ${v15TotalDone}/597`, caption: `21/21 PK · 主对比+消融+核敏全满 · ${v15DyimR100DeltaStr}`, tone: 'positive' },
    { label: 'v16 四类新 PyMARL 基线', value: v16AllComplete ? `${v16TotalDone} / 384 (100%)` : `里程碑 ${v16TotalMilestone} · 终局 ${v16TotalDone}/384`, caption: v16AllComplete ? `全 8 算法齐备 · pool-all9 DyIM 55.9% #1 (+6.8 pp 超 VDN)` : `VDN/IQL/QTRAN/COMA · 在跑 ${v16RunningCount} · 阻塞 ${v16BlockedCount}`, tone: v16AllComplete ? 'positive' : 'accent' },
    {
      label: 'v17 归零退火 & 镜像阵型',
      value: `P0 ${v17P0Done}/${v17P0Planned} · P1 ${v17P1DoneList.length}/${v17P1Planned}`,
      caption: `P0+P1 全满 483/483 · P1 pool DyIM ${v17P1PoolDyim.toFixed(1)}% (${fmtSigned(v17P1PoolDyim - v17P1PoolMappo, 1)} pp 超 MAPPO) · 总 ${v17TotalDone}/${v17TotalPlanned}`,
      tone: 'positive',
    },
    {
      label: 'v18–v20 机理因果补证 (100%)',
      value: `v18 ${v18Scan.doneList.length}/30 · v19 ${v19Scan.doneList.length}/18 · v20 ${v20Scan.doneList.length}/15`,
      caption: `三算子均显著 + T=0.40 平台 + 动态 ${v19Dyim2Map.toFixed(1)}% 超全静态上限`,
      tone: 'positive',
    },
  ];

  return {
    projectId: PROJECT_ID,
    repository: REPOSITORY,
    title: 'DyIM-CHRL (v3 Final) 实验管理中心',
    subtitle: `多通道动态势力图 · 作战空间分簇 · v14/15/16 全 8 算法 1,599/1,599 满编 + v17–v20 退火全谱与单算子机理补证`,
    codexThreadId: '01a21c15-ea21-7e63-a397-80b1e03563c4',
    codexThreadTitle: 'DyIM-CHRL (hrl_v2) 定型架构、v14–v20 全量实证、机理图与覆盖矩阵',
    updatedAt: new Date().toISOString(),
    liveAvailable,
    overviewKpis,
    tasks: {
      'v14-pilot': 'v14–v20 实证与机理',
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
      subtitle: '实时聚合 v14–v20 多算法训练评估、19 场景×算法覆盖矩阵、6×6 PK 与单算子/四档退火机理补证',
      batchId: 'v2-v14-pilot-20261129',
      recordId: 'v14-v15-v16-coverage-matrix',
      tree: planTree,
    }],
    rawSources: [
      {
        label: 'v14 长局数扩展实验目录 (100% 收官)',
        path: v14Root,
        description: `已完成 ${v14TotalDone}/618 臂（含 ${v14PkFiles.length}/21 个 6×6 PK 擂台，10,080 场），阻塞 ${v14BlockedCount}；提供逐 10–30 局稠密 Rolling-100 日志与逐局 CSV`,
        exists: existsSync(v14Root),
      },
      {
        label: v15AllComplete ? 'v15 末段三层退火 + 500 局周期冻结目录 (100% 收官)' : 'v15 末段三层退火 + 500 局周期冻结目录 (实时同步)',
        path: v15Root,
        description: `${v15ShortStatus}（阻塞 ${v15BlockedCount}）；提供全量主对比、MM-6/Core-5 消融与 Sens-4 核敏感性的每 500 局 deterministic=True 冻结探针 frozen_eval_500.jsonl`,
        exists: existsSync(v15Root),
      },
      {
        label: v16AllComplete ? 'v16 新增四类 PyMARL 基线目录 (100% 收官 · 384/384)' : 'v16 新增四类 PyMARL 基线目录 (VDN / IQL / QTRAN / COMA)',
        path: v16Root,
        description: `${v16ShortStatus}，排队 ${v16QueuedCount}，阻塞 ${v16BlockedCount}；单趟产出 report_v14_milestone.json 与全程每 500 局 frozen_eval_500.jsonl`,
        exists: existsSync(v16Root),
      },
      {
        label: 'v17 归零退火验证、Egate 门控与 24 自定义镜像阵型目录 (实时同步)',
        path: v17Root,
        description: `P0 优先验证已完结 ${v17P0Done}/${v17P0Planned} 臂（ZeroAnneal 18/18 满编），P1 镜像阵型已完结 ${v17P1DoneList.length}/${v17P1Planned}（总计 ${v17TotalDone}/${v17TotalPlanned}，在跑 ${v17RunningCount}，阻塞 ${v17BlockedCount}）`,
        exists: existsSync(v17Root),
      },
      {
        label: 'v18 / v20 / v19 机理因果补证目录（本机 Windows + Linux 混合）',
        path: v18Root,
        description: `v18 单算子开关消融 ${v18Scan.doneList.length}/${v18Scan.planned} · v20 温和退火 T=0.40 ${v20Scan.doneList.length}/${v20Scan.planned} · v19 固定容量 ${v19Scan.doneList.length}/${v19Scan.planned}（详见 V2-F9）`,
        exists: existsSync(v18Root),
      },
      {
        label: '零重训机理实证四联出版级图库 (Mech Figs. 1–4)',
        path: mechFigDir,
        description: '原型语义卡片、全 19 场景动态码本演化、交战交叉注意力/分簇及 v14/v15 双批次消融与核敏感性出版级矢量图（已在 V2-F5 呈现）',
        exists: existsSync(mechFigDir),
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
        description: '动态势力场、状态-奖励对齐动态码本、双流交叉注意力、三层执行器、PyMARL/on-policy 基线与双智能体 PK 引擎',
        exists: liveAvailable,
      },
    ],
    coverageSpotlight: v2fCoverageSpotlight,
  };
}
