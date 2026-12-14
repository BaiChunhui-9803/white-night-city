import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentProvider } from '../data/agents.ts';
import type { ExperimentConversation, ExperimentProjectOption } from '../data/experiment-console.ts';
import { contentDirectory } from '../db/content.ts';
import { codexExperimentConversations } from './dispatch-db.ts';
import { experimentProjects } from './experiment-console.ts';
import { resolveHubRoots } from './experiment-hub.ts';
import { ALL_POLISH_DOC_TYPES, POLISH_DOC_TYPE_META, type PolishDocType, type SkillUsageTier } from './report-polish-diff.ts';

export { ALL_POLISH_DOC_TYPES, POLISH_DOC_TYPE_META, type PolishDocType, type SkillUsageTier };

export type WorkbenchStage = 'polish' | 'draft';
export type PolishSourceId = string;
export type PolishReviewStatus = 'pending' | 'editing' | 'done';
export type PolishKeywordKind = 'issue' | 'term' | 'logic' | 'concise';

export function normalizePolishDocType(raw: unknown): PolishDocType | null {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'en-paper-main' || val === 'en-paper-exp' || val === 'zh-report' || val === 'zh-paper' || val === 'review-rebuttal') {
    return val;
  }
  return null;
}

export function inferPolishDocType(meta: {
  id?: string;
  title?: string;
  description?: string;
  final_tex_name?: string;
  workbench_dir?: string;
  report_dir?: string;
}): PolishDocType {
  const hay = `${meta.id ?? ''} ${meta.title ?? ''} ${meta.description ?? ''} ${meta.final_tex_name ?? ''} ${meta.workbench_dir ?? ''} ${meta.report_dir ?? ''}`.toLowerCase();
  if (/实验正文|exp-review|workbench_exp_review|逐图/.test(hay)) return 'en-paper-exp';
  if (/两周小结|biweekly|进展汇报|工作汇报|汇报|report_/.test(hay)) return 'zh-report';
  if (/rebuttal|referee|审稿|回复审稿|tog-\d+|peer[- ]review|-review/.test(hay)) return 'review-rebuttal';
  if (/学位论文|中文论文|硕士论文|博士论文|开题|答辩/.test(hay)) return 'zh-paper';
  return 'en-paper-main';
}

export interface PolishSkillDocStats {
  skill_id: string;
  skill_name: string;
  doc_type: PolishDocType;
  exposed: number;
  adopted: number;
  direct_adopted: number;
  edited_adopted: number;
  thumbs_up: number;
  adoption_rate: number;
  direct_rate: number;
  score: number;
  tier: SkillUsageTier;
  tier_label: string;
  last_used_at: string | null;
}

export interface PolishDocTypeAnalytics {
  doc_type: PolishDocType;
  label: string;
  reviewed_slots: number;
  project_count: number;
  skills: PolishSkillDocStats[];
  lineup: {
    keep_skills: string[];
    replace_candidates: string[];
    explore_candidates: string[];
  };
}

export interface PolishSkillDiscoveryItem {
  id: string;
  name: string;
  repo: string;
  url: string;
  stars: number;
  updated_at: string;
  description: string;
  matched_query?: string;
  status: 'pending' | 'installed' | 'dismissed';
  discovered_at: string;
}

export interface PolishSkillDiscoveryQueue {
  updated_at: string | null;
  source_note: string;
  installed_skills: string[];
  items: PolishSkillDiscoveryItem[];
}

export interface PolishSkillAnalyticsPayload {
  current_doc_type: PolishDocType;
  current_doc_label: string;
  by_doc_type: Record<PolishDocType, PolishDocTypeAnalytics>;
  global_totals: Record<string, { exposed: number; adopted: number; direct_adopted: number; thumbs_up: number }>;
  current_project_votes: Record<string, string[]>;
  ledger_path: string;
  exported_at: string;
  discovery: PolishSkillDiscoveryQueue;
}

export function normalizeWorkbenchStage(raw: unknown): WorkbenchStage {
  return raw === 'draft' ? 'draft' : 'polish';
}

export interface PolishKeywordHighlight {
  phrase: string;
  kind: PolishKeywordKind;
  reason?: string;
}

export interface PolishSlotAnnotation {
  advice?: string;
  highlights: Record<string, PolishKeywordHighlight[]>;
}

export interface PolishAnnotationsPack {
  schema_version: number;
  generated_by?: string;
  updated_at: string;
  slots: Record<string, PolishSlotAnnotation>;
}

export interface PolishAttachment {
  id: string;
  kind: 'repository' | 'panel' | 'conversation' | 'link';
  label: string;
  repository?: string;
  panel?: string;
  conversation?: string;
  provider?: AgentProvider;
  href?: string;
  note?: string;
}

export interface PolishProjectSummary {
  id: string;
  stage: WorkbenchStage;
  doc_type: PolishDocType;
  title: string;
  description: string;
  report_dir: string;
  workbench_dir: string;
  final_tex_name: string;
  final_pdf_name: string;
  attachments: PolishAttachment[];
  slot_count: number;
  variant_count: number;
  created_at: string;
  updated_at: string;
}

export interface PolishSlotAsset {
  id: string;
  kind: 'figure' | 'table';
  label: string;
  caption?: string;
  image_rel?: string;
  pdf_rel?: string;
  image_url?: string;
  pdf_url?: string;
  manuscript_page?: number;
  elements_hint?: string;
}

export interface PolishSharedPeer {
  id: string;
  stage: WorkbenchStage;
  title: string;
  same_workbench_dir: boolean;
  same_output_tex: boolean;
}

export interface PolishSlotConflict {
  slot_id: string;
  server: PolishSlotState;
  client: PolishSlotState;
}

export interface PolishRevisionSampleSlot {
  slot_id: string;
  selected_source: string;
  review_status: PolishReviewStatus;
  final_tex: string;
}

export interface PolishRevisionPreview {
  revision_id: number;
  name: string;
  summary: string;
  created_at: string;
  compatible: boolean;
  matched_count: number;
  current_count: number;
  snapshot_count: number;
  missing_in_snapshot: string[];
  extra_in_snapshot: string[];
  sample_slots: PolishRevisionSampleSlot[];
}

export interface PolishExperimentRubric {
  motivation?: string;
  phenomenon?: string;
  mechanism?: string;
  transition?: string;
}

export interface PolishSlotSource {
  id: string;
  section: string;
  label: string;
  kind: string;
  line: number;
  prefix: string;
  suffix: string;
  original_tex: string;
  original_plain: string;
  original_zh?: string;
  figure_tag?: string;
  assets?: PolishSlotAsset[];
  review_rubric?: PolishExperimentRubric;
}

export interface PolishVariantSlot {
  tex: string;
  plain: string;
  note: string;
  zh?: string;
}

export interface PolishVariantPack {
  skill_id: string;
  skill_name: string;
  summary: string;
  provider?: string;
  model?: string;
  task_ref?: string;
  ingested_at?: string;
  available: boolean;
  slots: Record<string, PolishVariantSlot>;
}

export interface PolishSlotState {
  slot_id: string;
  selected_source: PolishSourceId;
  custom_edited: boolean;
  review_status: PolishReviewStatus;
  final_tex: string;
  updated_at: string;
}

export interface PolishRevisionMeta {
  id: number;
  name: string;
  summary: string;
  pdf_compiled: boolean;
  created_at: string;
}

export interface PolishWorkbenchPayload {
  stage: WorkbenchStage;
  doc_type: PolishDocType;
  project_id: string;
  report_id: string;
  title: string;
  description: string;
  report_dir: string;
  workbench_dir: string;
  db_path: string;
  template_exists: boolean;
  compile_script_exists: boolean;
  output_tex_path: string;
  output_pdf_path: string;
  output_tex_url: string;
  output_pdf_url: string;
  output_pdf_exists: boolean;
  output_pdf_size_kb: number;
  output_pdf_mtime: string | null;
  attachments: PolishAttachment[];
  shared_peers: PolishSharedPeer[];
  projects: PolishProjectSummary[];
  slots: PolishSlotSource[];
  ref_map?: Record<string, string>;
  variant_order: string[];
  variants: Record<string, PolishVariantPack>;
  annotations: PolishAnnotationsPack | null;
  state: Record<string, PolishSlotState>;
  revisions: PolishRevisionMeta[];
  skill_analytics: PolishSkillAnalyticsPayload;
}

export interface PolishPlatformCatalog {
  projects: ExperimentProjectOption[];
  conversations: ExperimentConversation[];
}

export const DEFAULT_POLISH_PROJECT_ID = 'hrl-imcbs-sc2ba-20261127';
const REPORT_REL = 'report_20261127';
const FINAL_TEX_NAME = 'HRL-IMCBS_状态编码改进与SC2BA进展汇报_定稿.tex';
const FINAL_PDF_NAME = 'HRL-IMCBS_状态编码改进与SC2BA进展汇报_定稿.pdf';
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SLOT_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

const KNOWN_VARIANT_SPECS: { id: string; defaultName: string }[] = [
  { id: 'academic-humanizer', defaultName: '学术自然度去AI腔 (academic-humanizer)' },
  { id: 'sciwrite', defaultName: 'SciWrite 精简审校 (sciwrite)' },
  { id: 'research-paper-writing', defaultName: '彭思达写作 · 结构与贡献合一 (research-paper-writing)' },
  { id: 'anti-defensive-writing-en', defaultName: '去防御叙事 · 核心优势与清晰边界 (anti-defensive-writing-en)' },
  { id: 'scientific-writing', defaultName: '严谨科学写作 · 主张-证据绑定 (scientific-writing)' },
  { id: 'ml-paper-writing', defaultName: 'ML 顶会叙事 · Farquhar & 读者预期 (ml-paper-writing)' },
  { id: 'zh-academic-paraphraser', defaultName: '通俗解释与降重润色 (zh-academic-paraphraser)' },
  { id: 'anti-defensive-writing', defaultName: '去防御性学术叙事 (anti-defensive-writing)' },
];

const DEFAULT_ZH_POLISH_PLACEHOLDER_SPECS: { id: string; defaultName: string }[] = [
  { id: 'zh-academic-paraphraser', defaultName: '通俗解释与降重润色 (zh-academic-paraphraser)' },
  { id: 'anti-defensive-writing', defaultName: '去防御性学术叙事 (anti-defensive-writing)' },
  { id: 'academic-humanizer', defaultName: '学术自然度润色 (academic-humanizer)' },
];

const KNOWN_DRAFT_VARIANT_SPECS: { id: string; defaultName: string }[] = [
  { id: 'academic-humanizer', defaultName: '学术自然度去AI腔 (academic-humanizer)' },
  { id: 'four-beat-synthesis', defaultName: '四步实验精修 · 动机读图→现象→机理→衔接 (4-Skill 融合)' },
  { id: 'research-paper-writing', defaultName: '彭思达写作 · 结构与贡献合一 (research-paper-writing)' },
  { id: 'ml-paper-writing', defaultName: 'ML 顶会叙事 · Farquhar & 读者预期 (ml-paper-writing)' },
  { id: 'anti-defensive-writing-en', defaultName: '去防御叙事 · 核心优势与清晰边界 (anti-defensive-writing-en)' },
  { id: 'academic-paper', defaultName: '学术全流写作 · 风格校准 (academic-paper)' },
  { id: 'scientific-writing', defaultName: '严谨科学写作 · 主张-证据绑定 (scientific-writing)' },
  { id: 'sciwrite', defaultName: 'SciWrite 6 遍精简审校 (sciwrite)' },
  { id: 'oral-paper-skill', defaultName: '顶会 Oral 句群推进与钩子 (oral-paper-skill)' },
];

function stripBalancedMacro(src: string, cmd: string): string {
  const needle = `\\${cmd}{`;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const idx = src.indexOf(needle, i);
    if (idx === -1) {
      out += src.slice(i);
      break;
    }
    out += src.slice(i, idx);
    let depth = 0;
    let j = idx + needle.length - 1;
    for (; j < src.length; j++) {
      if (src[j] === '\\') {
        j++;
        continue;
      }
      if (src[j] === '{') depth++;
      else if (src[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0 && j < src.length) {
      out += stripBalancedMacro(src.slice(idx + needle.length, j), cmd);
      i = j + 1;
    } else {
      out += needle;
      i = idx + needle.length;
    }
  }
  return out;
}

export function texToReadable(tex: string): string {
  let s = tex ?? '';
  s = s.replace(/\\noindent\s*/g, '');
  s = s.replace(/\\IEEEPARstart\{([^{}]*)\}\{([^{}]*)\}/g, '$1$2');
  s = s.replace(/\\textbf\{\\color\{[^}]*\}([^}]*)\}/g, '$1');
  s = stripBalancedMacro(s, 'rev');
  s = stripBalancedMacro(s, 'partialexp');
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\\textcolor\{(?:blue|red|cRed|cGreen)\}\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\textbf\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\emph\{([^{}]*)\}/g, '$1');
  }
  s = s.replace(/\\textit\{([^}]*)\}/g, '$1');
  s = s.replace(/\\textsc\{([^}]*)\}/g, '$1');
  s = s.replace(/\\mname\{([^}]*)\}/g, '`$1`');
  s = s.replace(/\\texttt\{([^}]*)\}/g, '`$1`');
  s = s.replace(/\\cite\{([^}]+)\}/g, '[$1]');
  s = s.replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/\\&/g, '&');
  s = s.replace(/~/g, ' ').replace(/--/g, '–');
  s = s
    .replace(/\$\\times\$/g, '×')
    .replace(/\$\\to\$/g, '→')
    .replace(/\$<\$/g, '<')
    .replace(/\$>\$/g, '>')
    .replace(/\$\\gg\$/g, '≫')
    .replace(/\$-\$/g, '-');
  const refMap: Record<string, string> = {
    'fig:arch': '1',
    'fig:six_scenes': '2',
    'tab:six_scenes': '1',
    'tab:latency': '2',
    'fig:metric_schema': '3',
    'fig:6x5_envelopes': '4',
    'fig:case1_cross': '5',
    'fig:case1_obs': '6',
    'fig:case2_cross': '7',
    'fig:case2_obs': '8',
    'fig:b01_matrix': '9',
    'fig:v10_results': '10',
    'tab:v10_summary': '3',
    'fig:APF-IM': '1',
    'fig:dyim_arch': '2',
    'fig:atif_module': '3',
    'fig:dualstream_module': '4',
    'fig:im_vq_module': '5',
    'fig:cluster_mappo': '6',
    'fig:scenarios': '7',
    'fig:v13_mm6_curves': '8',
    'fig:v13_mm6_box': '9',
    'fig:v13_sym7_curves': '10',
    'fig:v13_sym7_box': '11',
    'fig:v13_asym6_curves': '12',
    'fig:v13_asym6_box': '13',
    'fig:v13_ab_curves': '14',
    'fig:v13_ab_box': '15',
    'fig:v13_pk7': '16',
    'fig:v14_curves': '17',
    'fig:v14_final': '18',
    'fig:v14_pk': '19',
    'fig:exp_mod12': '20',
    'fig:exp_mod3': '21',
    'fig:exp_mod4': '22',
    'fig:exp_explore_ood': '23',
    'fig:exp_state_action': '24',
    'fig:mvp_evo': '21',
    'fig:v11_v13_bench': '8',
    'fig:v13_ab_pk': '14',
    'fig:v13_mm6': '8--9',
    'fig:v13_sym7': '10--11',
    'fig:v13_asym6': '12--13',
    'fig:v13_bot_sym7': '14',
    'fig:v13_ab_sc2ba7': '14--15',
    'tab:arch_evolution': 'I',
    'tab:bench_overview': 'II',
    'tab:v11_summary': 'III',
    'tab:v13_mm6': 'IV',
    'tab:v13_sc2ba': 'V',
    'tab:v13_sc2ba_bot': 'VI',
    'tab:v13_ablations': 'VII',
    'tab:v13_pk': 'VIII',
    'alg:dyim_training': '1',
    'eq:im_kernel': '1',
    'eq:bisim_loss': '2',
    'eq:film_mod': '3',
    'sec:intro': 'I',
    'sec:related': 'II',
    'sec:method': 'III',
    'sec:setup': 'IV',
    'sec:results': 'V',
    'sec:conclusion': 'VI',
    'fig:evolution': '1',
    'fig:arch_overall': '2',
    'fig:mod_atif_dual': '3',
    'fig:mod_vq_cls': '4',
    'fig:mm6_curves_box': '5',
    'fig:smac_curves_box': '6',
    'fig:pk_and_mech': '7',
    'fig:running_queues': '8',
    'tab:master_19': '1',
    'tab:running_v14': '2',
    'tab:running_v15': '3',
    'eq:atif': '1',
    'eq:engage_attn': '2',
    'eq:bisim': '3',
    'eq:cls5d': '4',
    'eq:film': '5',
    'fig:mm8_im': '3',
    'fig:pk_5x5': '7',
    'sec:experiments': 'III',
    'eq:cross_attn': '2',
  };
  s = s.replace(/\\eqref\{([^}]+)\}/g, (_, key: string) => `(${refMap[key] ?? key})`);
  s = s.replace(/\\ref\{([^}]+)\}/g, (_, key: string) => refMap[key] ?? key);
  return s.trim();
}

interface RegisteredProjectRow {
  id: string;
  stage: WorkbenchStage;
  doc_type?: string;
  title: string;
  description: string;
  report_dir: string;
  workbench_dir: string;
  final_tex_name: string;
  final_pdf_name: string;
  attachments_json: string;
  created_at: string;
  updated_at: string;
}

function defaultProjectRow(): RegisteredProjectRow {
  const roots = resolveHubRoots();
  const reportDir = join(roots.paperDir, REPORT_REL);
  const wbDir = join(reportDir, 'workbench');
  const now = new Date().toISOString();
  const defaultAttachments: PolishAttachment[] = [
    {
      id: 'att-repo-hrl',
      kind: 'repository',
      label: 'HRL-IMCBS (Git)',
      repository: 'BaiChunhui-9803/HRL-IMCBS',
      note: '原六场景状态编码与状态空间分析主仓',
    },
    {
      id: 'att-repo-sc2ba',
      kind: 'repository',
      label: 'SC2BA (Git)',
      repository: 'BaiChunhui-9803/SC2BA',
      note: 'SC2BA 13 场景复现与 v10 多算法池对抗仓',
    },
    {
      id: 'att-panel-hrl',
      kind: 'panel',
      label: 'HRL-IMCBS 实验管理中心',
      repository: 'BaiChunhui-9803/HRL-IMCBS',
      panel: 'hrl-imcbs-state-encoding',
      href: '/experiment-panels/hrl-imcbs-state-encoding/?batch=all-mm-encoders-20261125&version=paper-diagnosis-figs-v1',
      note: 'v09-09 汇报配图与 v10 迁移对照',
    },
    {
      id: 'att-panel-sc2ba',
      kind: 'panel',
      label: 'SC2BA Lab 实验管理中心',
      repository: 'BaiChunhui-9803/SC2BA',
      panel: 'sc2ba-lab',
      href: '/experiment-panels/sc2ba-lab/?batch=sc2ba-v10-all13-20261126&version=sc2ba-v10-all13-matrix-v1',
      note: 'B01 两两矩阵、v10-A1/B1 实测与 B06 路线 A 推进总图',
    },
  ];
  return {
    id: DEFAULT_POLISH_PROJECT_ID,
    stage: 'polish',
    title: 'HRL-IMCBS 状态编码改进与 SC2BA 进展汇报 (2026-11-27)',
    description: '39 个固定 LaTeX 段落槽位，接入 zh-academic-paraphraser / anti-defensive-writing / academic-humanizer 三版润色与零大模型本地编译。',
    report_dir: reportDir,
    workbench_dir: wbDir,
    final_tex_name: FINAL_TEX_NAME,
    final_pdf_name: FINAL_PDF_NAME,
    attachments_json: JSON.stringify(defaultAttachments),
    created_at: now,
    updated_at: now,
  };
}

function openRegistryDb(): DatabaseSync {
  const dir = contentDirectory();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'polish-workbench-registry.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS polish_projects (
      id TEXT PRIMARY KEY,
      stage TEXT NOT NULL DEFAULT 'polish' CHECK (stage IN ('polish', 'draft')),
      doc_type TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      report_dir TEXT NOT NULL,
      workbench_dir TEXT NOT NULL,
      final_tex_name TEXT NOT NULL,
      final_pdf_name TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS skill_votes (
      workbench_key TEXT NOT NULL,
      slot_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      vote INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      PRIMARY KEY (workbench_key, slot_id, skill_id)
    ) STRICT;
  `);
  const cols = db.prepare('PRAGMA table_info(polish_projects)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'stage')) {
    db.exec("ALTER TABLE polish_projects ADD COLUMN stage TEXT NOT NULL DEFAULT 'polish'");
  }
  if (!cols.some((c) => c.name === 'doc_type')) {
    db.exec("ALTER TABLE polish_projects ADD COLUMN doc_type TEXT NOT NULL DEFAULT ''");
  }
  const seed = defaultProjectRow();
  db.prepare(`
    INSERT OR IGNORE INTO polish_projects
      (id, stage, title, description, report_dir, workbench_dir, final_tex_name, final_pdf_name, attachments_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    seed.id,
    seed.stage,
    seed.title,
    seed.description,
    seed.report_dir,
    seed.workbench_dir,
    seed.final_tex_name,
    seed.final_pdf_name,
    seed.attachments_json,
    seed.created_at,
    seed.updated_at,
  );
  return db;
}

function parseAttachments(raw: string): PolishAttachment[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && typeof x.label === 'string');
  } catch {
    return [];
  }
}

function sanitizeAttachments(items: unknown): PolishAttachment[] {
  if (!Array.isArray(items)) return [];
  const validKinds = new Set(['repository', 'panel', 'conversation', 'link']);
  const out: PolishAttachment[] = [];
  for (const item of items.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const kind = String(raw.kind ?? '');
    if (!validKinds.has(kind)) continue;
    const label = String(raw.label ?? '').trim().slice(0, 120);
    if (!label) continue;
    const id = String(raw.id ?? '').trim().slice(0, 64) || 'att-' + randomUUID().slice(0, 8);
    const entry: PolishAttachment = { id, kind: kind as PolishAttachment['kind'], label };
    if (typeof raw.repository === 'string' && raw.repository.trim()) entry.repository = raw.repository.trim().slice(0, 140);
    if (typeof raw.panel === 'string' && raw.panel.trim()) entry.panel = raw.panel.trim().slice(0, 120);
    if (typeof raw.conversation === 'string' && raw.conversation.trim()) entry.conversation = raw.conversation.trim().slice(0, 120);
    if (raw.provider === 'codex' || raw.provider === 'antigravity') entry.provider = raw.provider;
    if (typeof raw.href === 'string' && raw.href.trim()) {
      const href = raw.href.trim().slice(0, 500);
      if (href.startsWith('/') || href.startsWith('#') || /^https?:\/\//i.test(href)) entry.href = href;
    }
    if (typeof raw.note === 'string' && raw.note.trim()) entry.note = raw.note.trim().slice(0, 240);
    out.push(entry);
  }
  return out;
}

function getProjectRow(projectId?: string | null, stage?: WorkbenchStage): RegisteredProjectRow {
  const row = findProjectRow(projectId, stage);
  if (row) return row;
  throw new Error(stage === 'draft' ? '当前尚无初稿整理项目，请先新建初稿项目。' : `未找到工作台项目：${projectId ?? ''}`);
}

function findProjectRow(projectId?: string | null, stage?: WorkbenchStage): RegisteredProjectRow | null {
  const id = (projectId ?? '').trim();
  const db = openRegistryDb();
  try {
    if (!id) {
      if (stage) {
        const latestByStage = db.prepare('SELECT * FROM polish_projects WHERE stage = ? ORDER BY updated_at DESC LIMIT 1')
          .get(stage) as RegisteredProjectRow | undefined;
        if (latestByStage) return { ...latestByStage, stage: normalizeWorkbenchStage(latestByStage.stage) };
        return stage === 'draft' ? null : defaultProjectRow();
      }
      const latest = db.prepare("SELECT * FROM polish_projects WHERE stage = 'polish' ORDER BY updated_at DESC LIMIT 1")
        .get() as RegisteredProjectRow | undefined;
      if (latest) return { ...latest, stage: normalizeWorkbenchStage(latest.stage) };
      return defaultProjectRow();
    }
    const hit = db.prepare('SELECT * FROM polish_projects WHERE id = ?').get(id) as RegisteredProjectRow | undefined;
    if (hit) {
      const hitStage = normalizeWorkbenchStage(hit.stage);
      if (!stage || hitStage === stage) return { ...hit, stage: hitStage };
      const latestByStage = db.prepare('SELECT * FROM polish_projects WHERE stage = ? ORDER BY updated_at DESC LIMIT 1')
        .get(stage) as RegisteredProjectRow | undefined;
      if (latestByStage) return { ...latestByStage, stage: normalizeWorkbenchStage(latestByStage.stage) };
      return stage === 'draft' ? null : defaultProjectRow();
    }
    if (stage) {
      const latestByStage = db.prepare('SELECT * FROM polish_projects WHERE stage = ? ORDER BY updated_at DESC LIMIT 1')
        .get(stage) as RegisteredProjectRow | undefined;
      if (latestByStage) return { ...latestByStage, stage: normalizeWorkbenchStage(latestByStage.stage) };
      return stage === 'draft' ? null : defaultProjectRow();
    }
    if (id !== DEFAULT_POLISH_PROJECT_ID) throw new Error(`未找到稿件工作台项目：${id}`);
    return defaultProjectRow();
  } finally {
    db.close();
  }
}

function resolveProjectPaths(row: RegisteredProjectRow) {
  const reportDir = row.report_dir;
  const wbDir = row.workbench_dir;
  return {
    reportDir,
    wbDir,
    slotsSource: join(wbDir, 'slots_source.json'),
    templateTex: join(wbDir, 'template.tex'),
    variantsDir: join(wbDir, 'variants'),
    annotationsPath: join(wbDir, 'annotations.json'),
    slotsDir: join(wbDir, 'slots'),
    dbPath: join(wbDir, 'polish_workbench.sqlite3'),
    activeJson: join(wbDir, 'active_selection.json'),
    compileScript: join(wbDir, 'compile_report.py'),
    outTex: join(reportDir, row.final_tex_name),
    outPdf: join(reportDir, row.final_pdf_name),
  };
}

function normalizeReviewStatus(raw: unknown): PolishReviewStatus {
  if (raw === 'editing' || raw === 'done') return raw;
  return 'pending';
}

function openSlotDb(dbPath: string): DatabaseSync {
  mkdirSync(resolve(dbPath, '..'), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS slot_state (
      slot_id TEXT PRIMARY KEY,
      selected_source TEXT NOT NULL,
      custom_edited INTEGER NOT NULL DEFAULT 0,
      review_status TEXT NOT NULL DEFAULT 'pending',
      final_tex TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      summary TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      pdf_compiled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
  const cols = db.prepare('PRAGMA table_info(slot_state)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'review_status')) {
    db.exec("ALTER TABLE slot_state ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending'");
  }
  return db;
}

function readSource(
  slotsSourcePath: string,
  fallbackId: string,
  fallbackTitle: string,
): { report_id: string; title: string; slots: PolishSlotSource[]; ref_map?: Record<string, string> } {
  if (!existsSync(slotsSourcePath)) {
    return { report_id: fallbackId, title: fallbackTitle, slots: [] };
  }
  try {
    const raw = JSON.parse(readFileSync(slotsSourcePath, 'utf8')) as {
      report_id?: string;
      title?: string;
      slots?: PolishSlotSource[];
      ref_map?: Record<string, string>;
    };
    const refMap = raw.ref_map && typeof raw.ref_map === 'object' && !Array.isArray(raw.ref_map)
      ? raw.ref_map
      : undefined;
    return {
      report_id: raw.report_id || fallbackId,
      title: raw.title || fallbackTitle,
      slots: Array.isArray(raw.slots) ? raw.slots : [],
      ...(refMap ? { ref_map: refMap } : {}),
    };
  } catch {
    return { report_id: fallbackId, title: fallbackTitle, slots: [] };
  }
}

function readVariants(variantsDir: string, includeDefaultPlaceholders: boolean, stage: WorkbenchStage = 'polish'): { order: string[]; variants: Record<string, PolishVariantPack> } {
  const out: Record<string, PolishVariantPack> = {};
  const primarySpecs = stage === 'draft' ? KNOWN_DRAFT_VARIANT_SPECS : KNOWN_VARIANT_SPECS;
  const knownById = new Map([...KNOWN_VARIANT_SPECS, ...KNOWN_DRAFT_VARIANT_SPECS].map((s) => [s.id, s]));
  const discovered: string[] = [];

  if (existsSync(variantsDir)) {
    try {
      for (const entry of readdirSync(variantsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const id = entry.name.slice(0, -5);
        if (SKILL_ID_RE.test(id)) discovered.push(id);
      }
    } catch {}
  }

  const orderedIds: string[] = [];
  if (includeDefaultPlaceholders) {
    const placeholderSpecs = stage === 'polish' ? DEFAULT_ZH_POLISH_PLACEHOLDER_SPECS : primarySpecs;
    for (const spec of placeholderSpecs) orderedIds.push(spec.id);
  } else {
    for (const spec of primarySpecs) {
      if (discovered.includes(spec.id)) orderedIds.push(spec.id);
    }
  }
  for (const id of discovered.sort()) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }

  for (const id of orderedIds) {
    const filePath = join(variantsDir, `${id}.json`);
    const defaultName = knownById.get(id)?.defaultName ?? id;
    if (!existsSync(filePath)) {
      out[id] = {
        skill_id: id,
        skill_name: defaultName,
        summary: stage === 'draft' ? '等待外部大模型写作 Skill 写入初稿 JSON。' : '等待外部大模型任务写入润色 JSON。',
        available: false,
        slots: {},
      };
      continue;
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
        skill_name?: string;
        summary?: string;
        provider?: string;
        model?: string;
        task_ref?: string;
        ingested_at?: string;
        slots?: Record<string, { tex?: string; note?: string; zh?: string } | string>;
      };
      const slotsOut: Record<string, PolishVariantSlot> = {};
      for (const [sid, entry] of Object.entries(parsed.slots ?? {})) {
        const tex = typeof entry === 'string' ? entry.trim() : String(entry?.tex ?? '').trim();
        const note = typeof entry === 'string' ? '' : String(entry?.note ?? '').trim();
        const zh = typeof entry === 'string' ? '' : String(entry?.zh ?? '').trim();
        if (!tex) continue;
        slotsOut[sid] = zh ? { tex, plain: texToReadable(tex), note, zh } : { tex, plain: texToReadable(tex), note };
      }
      out[id] = {
        skill_id: id,
        skill_name: parsed.skill_name || defaultName,
        summary: parsed.summary || '',
        provider: parsed.provider,
        model: parsed.model,
        task_ref: parsed.task_ref,
        ingested_at: parsed.ingested_at,
        available: Object.keys(slotsOut).length > 0,
        slots: slotsOut,
      };
    } catch {
      out[id] = {
        skill_id: id,
        skill_name: defaultName,
        summary: '润色 JSON 解析失败，请检查文件格式。',
        available: false,
        slots: {},
      };
    }
  }
  return { order: orderedIds, variants: out };
}

function buildFallbackTemplate(title: string, slots: PolishSlotSource[]): string {
  const sections = new Map<string, PolishSlotSource[]>();
  for (const s of slots) {
    const sec = s.section || '正文';
    if (!sections.has(sec)) sections.set(sec, []);
    sections.get(sec)!.push(s);
  }
  const body: string[] = [];
  for (const [sec, items] of sections.entries()) {
    body.push(`\\section{${sec}}`);
    for (const item of items) {
      body.push(`%%SLOT:${item.id}%%\n`);
    }
  }
  return `\\documentclass[UTF8,a4paper,10.5pt]{ctexart}
\\usepackage[margin=2.2cm]{geometry}
\\usepackage{hyperref}
\\newcommand{\\mname}[1]{\\texttt{#1}}
\\title{${title.replace(/[\\{}%#$&_]/g, '')}}
\\date{\\today}
\\begin{document}
\\maketitle
${body.join('\n')}
\\end{document}
`;
}

function starterCompileScript(finalTexName: string, finalPdfName: string): string {
  return `"""Zero-LLM Deterministic LaTeX Slot Assembler & XeLaTeX Compiler."""
import argparse, json, pathlib, re, sqlite3, subprocess, sys

WB_DIR = pathlib.Path(__file__).resolve().parent
REPORT_DIR = WB_DIR.parent
TEMPLATE_TEX = WB_DIR / "template.tex"
SLOTS_SOURCE = WB_DIR / "slots_source.json"
SLOTS_DIR = WB_DIR / "slots"
DB_PATH = WB_DIR / "polish_workbench.sqlite3"
ACTIVE_JSON = WB_DIR / "active_selection.json"
OUT_TEX = REPORT_DIR / ${JSON.stringify(finalTexName)}
OUT_PDF = REPORT_DIR / ${JSON.stringify(finalPdfName)}

def load_slot_bodies(from_slot_files=False, sync_from_tex=False):
    src = json.loads(SLOTS_SOURCE.read_text(encoding="utf-8"))
    bodies = {s["id"]: s["original_tex"] for s in src.get("slots", [])}
    if sync_from_tex and OUT_TEX.exists():
        raw = OUT_TEX.read_text(encoding="utf-8")
        for m in re.finditer(r"% === SLOT:([A-Za-z0-9_-]+):START ===\\r?\\n(.*?)\\r?\\n% === SLOT:\\1:END ===", raw, re.S):
            sid, content = m.group(1), m.group(2).strip()
            if sid in bodies:
                bodies[sid] = content
                (SLOTS_DIR / f"{sid}.tex").write_text(content + "\\n", encoding="utf-8")
        return bodies
    if from_slot_files:
        for sid in list(bodies):
            sf = SLOTS_DIR / f"{sid}.tex"
            if sf.exists():
                bodies[sid] = sf.read_text(encoding="utf-8").strip()
        return bodies
    if DB_PATH.exists():
        conn = sqlite3.connect(str(DB_PATH))
        rows = conn.execute("SELECT slot_id, final_tex FROM slot_state").fetchall()
        conn.close()
        for sid, ftex in rows:
            if sid in bodies and ftex is not None:
                bodies[sid] = ftex.strip()
        if rows:
            return bodies
    if ACTIVE_JSON.exists():
        data = json.loads(ACTIVE_JSON.read_text(encoding="utf-8"))
        for sid, entry in data.get("slots", {}).items():
            if sid in bodies and isinstance(entry, dict) and entry.get("final_tex") is not None:
                bodies[sid] = str(entry["final_tex"]).strip()
    return bodies

def assemble_tex(bodies):
    tpl = TEMPLATE_TEX.read_text(encoding="utf-8")
    SLOTS_DIR.mkdir(parents=True, exist_ok=True)
    for sid, content in bodies.items():
        clean = content.strip()
        (SLOTS_DIR / f"{sid}.tex").write_text(clean + "\\n", encoding="utf-8")
        tpl = tpl.replace(f"%%SLOT:{sid}%%", f"\\n% === SLOT:{sid}:START ===\\n{clean}\\n% === SLOT:{sid}:END ===\\n")
    OUT_TEX.write_text(tpl, encoding="utf-8")

def compile_pdf():
    logs = []
    for run_idx in (1, 2):
        proc = subprocess.run(["xelatex", "-interaction=nonstopmode", "-halt-on-error", OUT_TEX.name],
            cwd=str(REPORT_DIR), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        logs.append(f"--- XeLaTeX pass {run_idx} (exit {proc.returncode}) ---\\n" + "\\n".join(proc.stdout.splitlines()[-25:]))
        if proc.returncode != 0:
            return False, "\\n".join(logs)
    return OUT_PDF.exists(), "\\n".join(logs)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--from-slot-files", action="store_true")
    ap.add_argument("--sync-from-tex", action="store_true")
    ap.add_argument("--no-pdf", action="store_true")
    args = ap.parse_args()
    bodies = load_slot_bodies(args.from_slot_files, args.sync_from_tex)
    assemble_tex(bodies)
    print(f"[OK] Assembled {len(bodies)} slots -> {OUT_TEX}")
    if not args.no_pdf:
        ok, log = compile_pdf()
        print(log)
        if not ok:
            sys.exit(1)
        print(f"[OK] Compiled PDF -> {OUT_PDF} ({OUT_PDF.stat().st_size // 1024} KB)")
`;
}

function assembleDeterministicTex(
  row: RegisteredProjectRow,
  paths: ReturnType<typeof resolveProjectPaths>,
  slots: PolishSlotSource[],
  stateMap: Record<string, PolishSlotState>,
): void {
  mkdirSync(paths.reportDir, { recursive: true });
  mkdirSync(paths.wbDir, { recursive: true });
  mkdirSync(paths.slotsDir, { recursive: true });
  if (!existsSync(paths.templateTex) && slots.length > 0) {
    writeFileSync(paths.templateTex, buildFallbackTemplate(row.title, slots), 'utf8');
  }
  if (!existsSync(paths.compileScript)) {
    writeFileSync(paths.compileScript, starterCompileScript(row.final_tex_name, row.final_pdf_name), 'utf8');
  }
  if (!existsSync(paths.templateTex)) return;
  let tpl = readFileSync(paths.templateTex, 'utf8');
  const activeDump: Record<string, PolishSlotState> = {};

  for (const s of slots) {
    const st = stateMap[s.id];
    const clean = (st?.final_tex ?? s.original_tex).trim();
    writeFileSync(join(paths.slotsDir, `${s.id}.tex`), `${clean}\n`, 'utf8');
    const marker = `%%SLOT:${s.id}%%`;
    const block = s.kind === 'sentence'
      ? `% === SLOT:${s.id}:START ===\n${clean}\n% === SLOT:${s.id}:END ===`
      : `\n% === SLOT:${s.id}:START ===\n${clean}\n% === SLOT:${s.id}:END ===\n`;
    tpl = tpl.replace(marker, block);
    activeDump[s.id] = st ?? {
      slot_id: s.id,
      selected_source: 'original',
      custom_edited: false,
      review_status: 'pending',
      final_tex: clean,
      updated_at: new Date().toISOString(),
    };
  }
  writeFileSync(paths.outTex, tpl, 'utf8');
  writeFileSync(
    paths.activeJson,
    JSON.stringify({ project_id: row.id, updated_at: new Date().toISOString(), slots: activeDump }, null, 2),
    'utf8',
  );
}

export function listPolishProjects(stage?: WorkbenchStage): PolishProjectSummary[] {
  const db = openRegistryDb();
  try {
    const rows = (stage
      ? db.prepare('SELECT * FROM polish_projects WHERE stage = ? ORDER BY updated_at DESC').all(stage)
      : db.prepare('SELECT * FROM polish_projects ORDER BY updated_at DESC').all()) as unknown as RegisteredProjectRow[];
    return rows.map((row) => {
      const rowStage = normalizeWorkbenchStage(row.stage);
      const paths = resolveProjectPaths(row);
      const src = readSource(paths.slotsSource, row.id, row.title);
      const { variants } = readVariants(paths.variantsDir, false, rowStage);
      const availVariants = Object.values(variants).filter((v) => v.available).length;
      return {
        id: row.id,
        stage: rowStage,
        doc_type: resolveRowDocType(row),
        title: row.title,
        description: row.description,
        report_dir: row.report_dir,
        workbench_dir: row.workbench_dir,
        final_tex_name: row.final_tex_name,
        final_pdf_name: row.final_pdf_name,
        attachments: parseAttachments(row.attachments_json),
        slot_count: src.slots.length,
        variant_count: availVariants,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    });
  } finally {
    db.close();
  }
}

export function readPolishPlatformCatalog(): PolishPlatformCatalog {
  return {
    projects: experimentProjects(),
    conversations: codexExperimentConversations(),
  };
}

export function createPolishProject(input: {
  id?: string;
  stage?: WorkbenchStage;
  doc_type?: PolishDocType;
  title?: string;
  description?: string;
  report_dir?: string;
  final_tex_name?: string;
  attachments?: unknown;
}): PolishWorkbenchPayload {
  const stage = normalizeWorkbenchStage(input.stage);
  const title = String(input.title ?? '').trim().slice(0, 120);
  if (!title) throw new Error(stage === 'draft' ? '请输入初稿整理项目标题。' : '请输入稿件项目标题。');
  const rawId = String(input.id ?? '').trim().toLowerCase();
  const id = rawId || (stage === 'draft' ? 'draft-' : 'polish-') + randomUUID().slice(0, 8);
  if (!PROJECT_ID_RE.test(id)) {
    throw new Error('项目 ID 仅允许小写字母、数字、连字符和下划线（2–64 位）。');
  }
  const description = String(input.description ?? '').trim().slice(0, 400) || (
    stage === 'draft'
      ? '初稿撰写整理项目：等待外部多 Skill（如 research-paper-writing / ml-paper-writing / sciwrite）写入写作提纲槽位与多版候选初稿 JSON。'
      : '等待外部大模型任务按接口写入段落槽位与多风格润色 JSON。'
  );
  let reportDir = join(contentDirectory(), stage === 'draft' ? 'draft-workbenches' : 'polish-workbenches', id);
  if (typeof input.report_dir === 'string' && input.report_dir.trim()) {
    const customDir = input.report_dir.trim();
    if (!isAbsolute(customDir)) throw new Error('自定义本地目录必须是绝对路径。');
    reportDir = resolve(customDir);
  }
  const wbDir = join(reportDir, 'workbench');
  const rawTexName = String(input.final_tex_name ?? '').trim();
  const safeTexName = rawTexName && /^[^<>:"/\\|?*\x00-\x1f]+\.tex$/i.test(rawTexName)
    ? rawTexName
    : (stage === 'draft' ? `${id}_draft.tex` : `${id}_final.tex`);
  const safePdfName = safeTexName.replace(/\.tex$/i, '.pdf');
  const docType = normalizePolishDocType(input.doc_type) ?? inferPolishDocType({ id, title, description, final_tex_name: safeTexName, workbench_dir: wbDir, report_dir: reportDir });
  const attachments = sanitizeAttachments(input.attachments);
  const now = new Date().toISOString();

  const db = openRegistryDb();
  try {
    const exists = db.prepare('SELECT id FROM polish_projects WHERE id = ?').get(id);
    if (exists) throw new Error(`项目 ID「${id}」已存在，请换一个 ID。`);
    mkdirSync(join(wbDir, 'variants'), { recursive: true });
    mkdirSync(join(wbDir, 'slots'), { recursive: true });
    const slotsPath = join(wbDir, 'slots_source.json');
    if (!existsSync(slotsPath)) {
      writeFileSync(slotsPath, JSON.stringify({ report_id: id, title, slots: [] }, null, 2), 'utf8');
    }
    const compilePath = join(wbDir, 'compile_report.py');
    if (!existsSync(compilePath)) {
      writeFileSync(compilePath, starterCompileScript(safeTexName, safePdfName), 'utf8');
    }
    db.prepare(`
      INSERT INTO polish_projects
        (id, stage, doc_type, title, description, report_dir, workbench_dir, final_tex_name, final_pdf_name, attachments_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, stage, docType, title, description, reportDir, wbDir, safeTexName, safePdfName, JSON.stringify(attachments), now, now);
  } finally {
    db.close();
  }
  return loadPolishWorkbench(id, stage);
}

export function updatePolishProjectAttachments(projectId: string, attachmentsInput: unknown): PolishWorkbenchPayload {
  const row = getProjectRow(projectId);
  const clean = sanitizeAttachments(attachmentsInput);
  const db = openRegistryDb();
  try {
    db.prepare('UPDATE polish_projects SET attachments_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(clean), new Date().toISOString(), row.id);
  } finally {
    db.close();
  }
  return loadPolishWorkbench(row.id);
}

export function ingestPolishSlots(
  projectId: string,
  input: {
    title?: string;
    template_tex?: string;
    slots?: {
      id?: string;
      section?: string;
      label?: string;
      kind?: string;
      original_tex?: string;
      original_zh?: string;
      tex?: string;
      text?: string;
    }[];
  },
): { payload: PolishWorkbenchPayload; slotCount: number } {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  if (!Array.isArray(input.slots) || input.slots.length === 0) {
    throw new Error('slots 数组不能为空（至少需要 1 个段落槽位）。');
  }
  const seen = new Set<string>();
  const normalized: PolishSlotSource[] = [];
  for (let i = 0; i < input.slots.length; i++) {
    const raw = input.slots[i] ?? {};
    const sid = String(raw.id ?? `P${String(i + 1).padStart(2, '0')}`).trim();
    if (!SLOT_ID_RE.test(sid) || seen.has(sid)) {
      throw new Error(`无效或重复的槽位 ID：${sid}`);
    }
    seen.add(sid);
    const tex = String(raw.original_tex ?? raw.tex ?? raw.text ?? '').replace(/\r\n/g, '\n').trim();
    if (!tex) throw new Error(`槽位 ${sid} 正文不能为空。`);
    const origZh = typeof raw.original_zh === 'string' ? raw.original_zh.trim() : '';
    normalized.push({
      id: sid,
      section: String(raw.section ?? '正文').trim().slice(0, 120) || '正文',
      label: String(raw.label ?? sid).trim().slice(0, 140) || sid,
      kind: String(raw.kind ?? 'paragraph').trim().slice(0, 40) || 'paragraph',
      line: i + 1,
      prefix: '',
      suffix: '',
      original_tex: tex,
      original_plain: texToReadable(tex),
      ...(origZh ? { original_zh: origZh } : {}),
    });
  }
  mkdirSync(paths.wbDir, { recursive: true });
  mkdirSync(paths.variantsDir, { recursive: true });
  const title = String(input.title ?? '').trim().slice(0, 120) || row.title;
  writeFileSync(paths.slotsSource, JSON.stringify({ report_id: row.id, title, slots: normalized }, null, 2), 'utf8');
  if (typeof input.template_tex === 'string' && input.template_tex.trim()) {
    writeFileSync(paths.templateTex, input.template_tex, 'utf8');
  } else if (!existsSync(paths.templateTex)) {
    writeFileSync(paths.templateTex, buildFallbackTemplate(title, normalized), 'utf8');
  }
  if (!existsSync(paths.compileScript)) {
    writeFileSync(paths.compileScript, starterCompileScript(row.final_tex_name, row.final_pdf_name), 'utf8');
  }
  const reg = openRegistryDb();
  try {
    reg.prepare('UPDATE polish_projects SET title = ?, updated_at = ? WHERE id = ?')
      .run(title, new Date().toISOString(), row.id);
  } finally {
    reg.close();
  }
  return { payload: loadPolishWorkbench(row.id), slotCount: normalized.length };
}

export function ingestPolishVariant(
  projectId: string,
  input: {
    skill_id?: string;
    skill_name?: string;
    summary?: string;
    provider?: string;
    model?: string;
    task_ref?: string;
    slots?: Record<string, { tex?: string; note?: string; zh?: string } | string>;
  },
): { payload: PolishWorkbenchPayload; skillId: string; ingestedSlots: number } {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  const skillId = String(input.skill_id ?? '').trim().toLowerCase();
  if (!SKILL_ID_RE.test(skillId) || skillId === 'original') {
    throw new Error('skill_id 必须为 2–64 位小写字母/数字/连字符，且不能为 original。');
  }
  if (!input.slots || typeof input.slots !== 'object' || Array.isArray(input.slots)) {
    throw new Error('请提供对象格式的 slots 映射（如 { "P01": { "tex": "...", "note": "..." } }）。');
  }
  const cleaned: Record<string, { tex: string; note: string; zh?: string }> = {};
  for (const [sid, val] of Object.entries(input.slots)) {
    if (!SLOT_ID_RE.test(sid)) continue;
    const tex = (typeof val === 'string' ? val : String(val?.tex ?? '')).replace(/\r\n/g, '\n').trim();
    if (!tex) continue;
    const note = typeof val === 'string' ? '' : String(val?.note ?? '').trim().slice(0, 300);
    const zh = typeof val === 'string' ? '' : String(val?.zh ?? '').trim();
    cleaned[sid] = zh ? { tex, note, zh } : { tex, note };
  }
  const count = Object.keys(cleaned).length;
  if (count === 0) throw new Error('未解析到有效的段落润色内容。');

  mkdirSync(paths.variantsDir, { recursive: true });
  const now = new Date().toISOString();
  const pack = {
    skill_id: skillId,
    skill_name: String(input.skill_name ?? '').trim().slice(0, 120) || skillId,
    summary: String(input.summary ?? '').trim().slice(0, 400),
    provider: typeof input.provider === 'string' ? input.provider.trim().slice(0, 60) : undefined,
    model: typeof input.model === 'string' ? input.model.trim().slice(0, 80) : undefined,
    task_ref: typeof input.task_ref === 'string' ? input.task_ref.trim().slice(0, 160) : undefined,
    ingested_at: now,
    slots: cleaned,
  };
  writeFileSync(join(paths.variantsDir, `${skillId}.json`), JSON.stringify(pack, null, 2), 'utf8');

  const reg = openRegistryDb();
  try {
    reg.prepare('UPDATE polish_projects SET updated_at = ? WHERE id = ?').run(now, row.id);
  } finally {
    reg.close();
  }
  return { payload: loadPolishWorkbench(row.id), skillId, ingestedSlots: count };
}

const VALID_KEYWORD_KINDS = new Set<PolishKeywordKind>(['issue', 'term', 'logic', 'concise']);

function sanitizeAnnotationSlots(rawSlots: unknown): Record<string, PolishSlotAnnotation> {
  if (!rawSlots || typeof rawSlots !== 'object' || Array.isArray(rawSlots)) return {};
  const cleaned: Record<string, PolishSlotAnnotation> = {};
  for (const [sid, rawEntry] of Object.entries(rawSlots as Record<string, unknown>)) {
    if (!SLOT_ID_RE.test(sid) || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const entryObj = rawEntry as Record<string, unknown>;
    const advice = typeof entryObj.advice === 'string' ? entryObj.advice.trim().slice(0, 260) : '';
    const rawHighlights = entryObj.highlights;
    const highlights: Record<string, PolishKeywordHighlight[]> = {};
    if (rawHighlights && typeof rawHighlights === 'object' && !Array.isArray(rawHighlights)) {
      for (const [srcId, rawList] of Object.entries(rawHighlights as Record<string, unknown>)) {
        if (!Array.isArray(rawList)) continue;
        const cleanList: PolishKeywordHighlight[] = [];
        for (const item of rawList.slice(0, 12)) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const phrase = String(obj.phrase ?? '').trim().slice(0, 120);
          if (phrase.length < 2) continue;
          const rawKind = String(obj.kind ?? 'term').trim().toLowerCase() as PolishKeywordKind;
          const kind: PolishKeywordKind = VALID_KEYWORD_KINDS.has(rawKind) ? rawKind : 'term';
          const reason = typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 180) : undefined;
          cleanList.push(reason ? { phrase, kind, reason } : { phrase, kind });
        }
        if (cleanList.length > 0) highlights[srcId] = cleanList;
      }
    }
    if (advice || Object.keys(highlights).length > 0) {
      cleaned[sid] = advice ? { advice, highlights } : { highlights };
    }
  }
  return cleaned;
}

function readAnnotations(annotationsPath: string): PolishAnnotationsPack | null {
  if (!existsSync(annotationsPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(annotationsPath, 'utf8')) as Record<string, unknown>;
    const rawSlots = raw.slots && typeof raw.slots === 'object' && !Array.isArray(raw.slots) ? raw.slots : raw;
    const slots = sanitizeAnnotationSlots(rawSlots);
    if (Object.keys(slots).length === 0) return null;
    return {
      schema_version: Number(raw.schema_version) || 1,
      generated_by: typeof raw.generated_by === 'string' ? raw.generated_by.slice(0, 80) : undefined,
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
      slots,
    };
  } catch {
    return null;
  }
}

export function ingestPolishAnnotations(
  projectId: string,
  input: {
    generated_by?: string;
    slots?: Record<string, unknown>;
  } & Record<string, unknown>,
): { payload: PolishWorkbenchPayload; annotatedSlots: number } {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  const rawSlots = input.slots && typeof input.slots === 'object' && !Array.isArray(input.slots) ? input.slots : input;
  const cleaned = sanitizeAnnotationSlots(rawSlots);
  const count = Object.keys(cleaned).length;
  if (count === 0) {
    throw new Error('未解析到有效的关键字标注（需提供 slots 映射，如 { "slots": { "P01": { "advice": "...", "highlights": { ... } } } }）。');
  }
  mkdirSync(paths.wbDir, { recursive: true });
  const now = new Date().toISOString();
  const pack: PolishAnnotationsPack = {
    schema_version: 1,
    generated_by: typeof input.generated_by === 'string' ? input.generated_by.trim().slice(0, 80) : 'external-llm',
    updated_at: now,
    slots: cleaned,
  };
  writeFileSync(paths.annotationsPath, JSON.stringify(pack, null, 2), 'utf8');
  const reg = openRegistryDb();
  try {
    reg.prepare('UPDATE polish_projects SET updated_at = ? WHERE id = ?').run(now, row.id);
  } finally {
    reg.close();
  }
  return { payload: loadPolishWorkbench(row.id), annotatedSlots: count };
}

export function readPolishOutputFile(projectId: string, kind: 'tex' | 'pdf'): { bytes: Buffer; filename: string; contentType: string } | null {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  const target = kind === 'pdf' ? paths.outPdf : paths.outTex;
  if (!existsSync(target)) return null;
  return {
    bytes: readFileSync(target),
    filename: kind === 'pdf' ? row.final_pdf_name : row.final_tex_name,
    contentType: kind === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8',
  };
}

const ALLOWED_ASSET_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

export function readPolishProjectAsset(
  projectId: string,
  relPath: string,
): { bytes: Buffer; filename: string; contentType: string } | null {
  const cleanRel = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('\0')) return null;
  const row = getProjectRow(projectId);
  const baseDir = resolve(row.report_dir);
  const candidate = resolve(baseDir, cleanRel);
  const relCheck = relative(baseDir, candidate);
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck) || !candidate.startsWith(`${baseDir}${sep}`)) {
    throw new Error('Asset path must stay within project directory.');
  }
  const dot = candidate.lastIndexOf('.');
  const ext = dot >= 0 ? candidate.slice(dot).toLowerCase() : '';
  const contentType = ALLOWED_ASSET_TYPES[ext];
  if (!contentType) throw new Error('Unsupported asset file type.');
  if (!existsSync(candidate)) return null;
  const st = statSync(candidate);
  if (!st.isFile()) return null;
  const parts = cleanRel.split('/');
  return {
    bytes: readFileSync(candidate),
    filename: parts[parts.length - 1] || 'asset',
    contentType,
  };
}

function resolveRowDocType(row: Pick<RegisteredProjectRow, 'id' | 'doc_type' | 'title' | 'description' | 'final_tex_name' | 'workbench_dir' | 'report_dir'>): PolishDocType {
  return normalizePolishDocType(row.doc_type) ?? inferPolishDocType(row);
}

const DEFAULT_SKILL_HUB_DIR = 'C:\\Users\\Binich\\.gemini\\config\\skills\\academic-writing-hub';
const EXPLORE_POOL_BY_DOC_TYPE: Record<PolishDocType, string[]> = {
  'en-paper-main': ['research-paper-writing', 'ml-paper-writing', 'academic-humanizer', 'anti-defensive-writing-en', 'sciwrite', 'scientific-writing', 'oral-paper-skill', 'academic-paper'],
  'en-paper-exp': ['academic-humanizer', 'research-paper-writing', 'anti-defensive-writing-en', 'sciwrite', 'ml-paper-writing', 'scientific-writing', 'oral-paper-skill'],
  'zh-report': ['academic-humanizer', 'anti-defensive-writing', 'zh-academic-paraphraser', 'academic-paper'],
  'zh-paper': ['academic-humanizer', 'anti-defensive-writing', 'zh-academic-paraphraser', 'academic-paper'],
  'review-rebuttal': ['academic-humanizer', 'anti-defensive-writing-en', 'academic-paper-reviewer', 'academic-paper', 'sciwrite', 'scientific-writing'],
};

function resolveSkillHubDir(): string | null {
  const envHub = (process.env.WNC_SKILL_HUB_DIR ?? '').trim();
  if (envHub) return envHub;
  if (process.env.WNC_CONTENT_DIR) return null;
  return existsSync(DEFAULT_SKILL_HUB_DIR) ? DEFAULT_SKILL_HUB_DIR : null;
}

function listInstalledWritingSkills(): string[] {
  const out = new Set<string>();
  const skillRoots: string[] = [];
  const hubDir = resolveSkillHubDir();
  if (hubDir) {
    skillRoots.push(resolve(hubDir, '..'));
  }
  const userProfile = process.env.USERPROFILE || process.env.HOME || '';
  if (userProfile && !process.env.WNC_CONTENT_DIR) {
    skillRoots.push(join(userProfile, '.gemini', 'config', 'skills'));
    skillRoots.push(join(userProfile, '.agents', 'skills'));
  }
  for (const root of skillRoots) {
    if (!existsSync(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (existsSync(join(root, entry.name, 'SKILL.md'))) {
          out.add(entry.name);
        }
      }
    } catch {}
  }
  return [...out].sort();
}

export function readDiscoveredSkillsQueue(): PolishSkillDiscoveryQueue {
  const hubDir = resolveSkillHubDir();
  const queuePath = hubDir
    ? join(hubDir, 'references', 'discovered-skills-queue.json')
    : join(contentDirectory(), 'discovered-skills-queue.json');
  const installed = listInstalledWritingSkills();
  const installedSet = new Set(installed);
  if (!existsSync(queuePath)) {
    return {
      updated_at: null,
      source_note: '安全边界：仅收录 GitHub 检索到的学术写作候选 Skill，需人工审核勾选后再决定是否接入本地库。',
      installed_skills: installed,
      items: [],
    };
  }
  try {
    const raw = JSON.parse(readFileSync(queuePath, 'utf8')) as {
      updated_at?: string | null;
      source_note?: string;
      items?: Partial<PolishSkillDiscoveryItem>[];
    };
    const items: PolishSkillDiscoveryItem[] = [];
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      const id = String(it?.id ?? it?.repo ?? '').trim();
      const repo = String(it?.repo ?? '').trim();
      if (!id || !repo) continue;
      const name = String(it?.name ?? repo.split('/').pop() ?? id).trim();
      const normalizedStatus = it?.status === 'dismissed' ? 'dismissed' : 'pending';
      const isInstalled = installedSet.has(name) || installedSet.has(id) || it?.status === 'installed';
      items.push({
        id,
        name,
        repo,
        url: String(it?.url ?? `https://github.com/${repo}`),
        stars: Number(it?.stars) || 0,
        updated_at: String(it?.updated_at ?? ''),
        description: String(it?.description ?? ''),
        ...(it?.matched_query ? { matched_query: String(it.matched_query) } : {}),
        status: isInstalled ? 'installed' : normalizedStatus,
        discovered_at: String(it?.discovered_at ?? ''),
      });
    }
    return {
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
      source_note: typeof raw.source_note === 'string' && raw.source_note.trim()
        ? raw.source_note
        : '安全边界：仅收录 GitHub 检索到的学术写作候选 Skill，需人工审核勾选后再决定是否接入本地库。',
      installed_skills: installed,
      items,
    };
  } catch {
    return {
      updated_at: null,
      source_note: '候选队列 JSON 读取失败。',
      installed_skills: installed,
      items: [],
    };
  }
}

export function updateDiscoveredSkillStatus(
  itemId: string,
  status: 'pending' | 'dismissed',
): PolishSkillDiscoveryQueue {
  const cleanId = String(itemId ?? '').trim();
  if (!cleanId) throw new Error('无效的候选 Skill ID。');
  const hubDir = resolveSkillHubDir();
  const queuePath = hubDir
    ? join(hubDir, 'references', 'discovered-skills-queue.json')
    : join(contentDirectory(), 'discovered-skills-queue.json');
  const current = readDiscoveredSkillsQueue();
  let updated = false;
  const nextItems = current.items.map((item) => {
    if (item.id !== cleanId) return item;
    updated = true;
    return { ...item, status: item.status === 'installed' ? 'installed' : status };
  });
  if (!updated) throw new Error(`未找到候选条目：${cleanId}`);
  const out = {
    updated_at: current.updated_at ?? new Date().toISOString(),
    source_note: current.source_note,
    items: nextItems,
  };
  mkdirSync(resolve(queuePath, '..'), { recursive: true });
  writeFileSync(queuePath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  return readDiscoveredSkillsQueue();
}

export function runWritingSkillScout(): Promise<{ ok: boolean; log: string; discovery: PolishSkillDiscoveryQueue }> {
  const hubDir = resolveSkillHubDir();
  const scriptPath = hubDir ? join(hubDir, 'scripts', 'scout_writing_skills.py') : '';
  if (!scriptPath || !existsSync(scriptPath)) {
    return Promise.resolve({
      ok: false,
      log: '未找到 academic-writing-hub/scripts/scout_writing_skills.py。',
      discovery: readDiscoveredSkillsQueue(),
    });
  }
  const outPath = join(hubDir!, 'references', 'discovered-skills-queue.json');
  return new Promise((resolvePromise) => {
    execFile(
      'python',
      [scriptPath, '--output', outPath],
      { cwd: hubDir!, timeout: 45000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const log = [stdout, stderr, error ? String(error.message) : ''].filter(Boolean).join('\n').trim();
        resolvePromise({
          ok: !error,
          log,
          discovery: readDiscoveredSkillsQueue(),
        });
      },
    );
  });
}

function tierDisplayLabel(tier: SkillUsageTier): string {
  if (tier === 'primary') return '★ 本类主力';
  if (tier === 'keep') return '✓ 有效辅助';
  if (tier === 'replace') return '↻ 低频可换';
  return '◇ 待探索';
}

export function computeSkillAnalytics(activeProjectId?: string | null): PolishSkillAnalyticsPayload {
  const reg = openRegistryDb();
  let rows: RegisteredProjectRow[] = [];
  let voteRows: { workbench_key: string; slot_id: string; skill_id: string; doc_type: string }[] = [];
  try {
    rows = reg.prepare('SELECT * FROM polish_projects ORDER BY updated_at DESC').all() as unknown as RegisteredProjectRow[];
    voteRows = reg
      .prepare('SELECT workbench_key, slot_id, skill_id, doc_type FROM skill_votes WHERE vote > 0')
      .all() as unknown as { workbench_key: string; slot_id: string; skill_id: string; doc_type: string }[];
  } finally {
    reg.close();
  }

  const activeRow = activeProjectId ? rows.find((r) => r.id === activeProjectId) : rows[0];
  const currentDocType: PolishDocType = activeRow ? resolveRowDocType(activeRow) : 'en-paper-main';
  const activeWbKey = activeRow ? resolve(activeRow.workbench_dir).toLowerCase() : '';

  const skillNameMap = new Map<string, string>(
    [...KNOWN_VARIANT_SPECS, ...KNOWN_DRAFT_VARIANT_SPECS].map((s) => [s.id, s.defaultName]),
  );

  interface MutableCounter {
    skill_id: string;
    exposed: number;
    adopted: number;
    direct_adopted: number;
    edited_adopted: number;
    thumbs_up: number;
    last_used_at: string | null;
  }

  const perTypeCounters = new Map<PolishDocType, Map<string, MutableCounter>>();
  const perTypeMeta = new Map<PolishDocType, { reviewed_slots: number; project_count: number }>();
  for (const dt of ALL_POLISH_DOC_TYPES) {
    perTypeCounters.set(dt, new Map());
    perTypeMeta.set(dt, { reviewed_slots: 0, project_count: 0 });
  }

  const ensureCounter = (dt: PolishDocType, skillId: string): MutableCounter => {
    const bucket = perTypeCounters.get(dt)!;
    let c = bucket.get(skillId);
    if (!c) {
      c = { skill_id: skillId, exposed: 0, adopted: 0, direct_adopted: 0, edited_adopted: 0, thumbs_up: 0, last_used_at: null };
      bucket.set(skillId, c);
    }
    return c;
  };

  // Deduplicate shared workbench directories so peers sharing one DB do not double-count
  const wbDocTypeMap = new Map<string, PolishDocType>();
  const seenWb = new Set<string>();
  for (const r of rows) {
    const wbKey = resolve(r.workbench_dir).toLowerCase();
    const dt = resolveRowDocType(r);
    if (!wbDocTypeMap.has(wbKey)) wbDocTypeMap.set(wbKey, dt);
    if (seenWb.has(wbKey)) continue;
    seenWb.add(wbKey);

    const meta = perTypeMeta.get(dt)!;
    meta.project_count++;

    const variantsDir = join(r.workbench_dir, 'variants');
    const variantSlotSets = new Map<string, Set<string>>();
    if (existsSync(variantsDir)) {
      try {
        for (const entry of readdirSync(variantsDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
          const sid = entry.name.slice(0, -5);
          if (!SKILL_ID_RE.test(sid)) continue;
          try {
            const parsed = JSON.parse(readFileSync(join(variantsDir, entry.name), 'utf8')) as {
              skill_name?: string;
              slots?: Record<string, { tex?: string } | string>;
            };
            if (parsed.skill_name && !skillNameMap.has(sid)) {
              skillNameMap.set(sid, parsed.skill_name);
            }
            const offered = new Set<string>();
            for (const [slotId, body] of Object.entries(parsed.slots ?? {})) {
              const tex = typeof body === 'string' ? body.trim() : String(body?.tex ?? '').trim();
              if (tex) offered.add(slotId);
            }
            if (offered.size > 0) variantSlotSets.set(sid, offered);
          } catch {}
        }
      } catch {}
    }

    const slotDbPath = join(r.workbench_dir, 'polish_workbench.sqlite3');
    if (!existsSync(slotDbPath)) continue;
    const srcMeta = readSource(join(r.workbench_dir, 'slots_source.json'), r.id, r.title);
    const activeSlotIds = new Set(srcMeta.slots.map((s) => s.id));
    let slotDb: DatabaseSync | null = null;
    try {
      slotDb = new DatabaseSync(slotDbPath, { readOnly: true });
      const doneRows = slotDb
        .prepare("SELECT slot_id, selected_source, custom_edited, updated_at FROM slot_state WHERE review_status = 'done'")
        .all() as { slot_id: string; selected_source: string; custom_edited: number; updated_at: string }[];
      for (const dr of doneRows) {
        if (activeSlotIds.size > 0 && !activeSlotIds.has(dr.slot_id)) continue;
        meta.reviewed_slots++;
        for (const [skillId, offeredSlots] of variantSlotSets.entries()) {
          if (offeredSlots.has(dr.slot_id)) {
            ensureCounter(dt, skillId).exposed++;
          }
        }
        const chosen = (dr.selected_source || '').trim();
        if (chosen && chosen !== 'original' && SKILL_ID_RE.test(chosen)) {
          const c = ensureCounter(dt, chosen);
          c.adopted++;
          if (dr.custom_edited) c.edited_adopted++;
          else c.direct_adopted++;
          if (dr.updated_at && (!c.last_used_at || dr.updated_at > c.last_used_at)) {
            c.last_used_at = dr.updated_at;
          }
        }
      }
    } catch {
      // Ignore unreadable/legacy DB files without altering them
    } finally {
      try { slotDb?.close(); } catch {}
    }
  }

  const currentProjectVotes: Record<string, string[]> = {};
  for (const v of voteRows) {
    const dt = wbDocTypeMap.get(v.workbench_key) ?? normalizePolishDocType(v.doc_type) ?? 'en-paper-main';
    ensureCounter(dt, v.skill_id).thumbs_up++;
    if (activeWbKey && v.workbench_key === activeWbKey) {
      if (!currentProjectVotes[v.slot_id]) currentProjectVotes[v.slot_id] = [];
      if (!currentProjectVotes[v.slot_id].includes(v.skill_id)) {
        currentProjectVotes[v.slot_id].push(v.skill_id);
      }
    }
  }

  const globalTotals: Record<string, { exposed: number; adopted: number; direct_adopted: number; thumbs_up: number }> = {};
  const byDocType = {} as Record<PolishDocType, PolishDocTypeAnalytics>;

  for (const dt of ALL_POLISH_DOC_TYPES) {
    const bucket = perTypeCounters.get(dt)!;
    const statsList: PolishSkillDocStats[] = [];
    for (const c of bucket.values()) {
      const adoptionRate = c.exposed > 0 ? c.adopted / c.exposed : 0;
      const directRate = c.adopted > 0 ? c.direct_adopted / c.adopted : 0;
      const voteRate = c.exposed > 0
        ? Math.min(1, c.thumbs_up / Math.max(10, c.exposed))
        : (c.thumbs_up > 0 ? Math.min(0.6, c.thumbs_up * 0.12) : 0);
      const smoothed = (c.adopted + 2) / (c.exposed + 8);
      const score = Math.round((0.68 * smoothed + 0.14 * directRate + 0.18 * voteRate) * 1000) / 1000;

      let tier: SkillUsageTier = 'explore';
      if ((c.exposed >= 10 && adoptionRate >= 0.25) || (c.adopted >= 5 && adoptionRate >= 0.2) || (c.exposed < 10 && c.thumbs_up >= 3)) {
        tier = 'primary';
      } else if ((c.exposed >= 10 && adoptionRate >= 0.08) || c.thumbs_up >= 1 || c.adopted >= 2) {
        tier = 'keep';
      } else if (c.exposed >= 20 && adoptionRate < 0.05 && c.thumbs_up === 0) {
        tier = 'replace';
      }

      statsList.push({
        skill_id: c.skill_id,
        skill_name: skillNameMap.get(c.skill_id) ?? c.skill_id,
        doc_type: dt,
        exposed: c.exposed,
        adopted: c.adopted,
        direct_adopted: c.direct_adopted,
        edited_adopted: c.edited_adopted,
        thumbs_up: c.thumbs_up,
        adoption_rate: Math.round(adoptionRate * 1000) / 1000,
        direct_rate: Math.round(directRate * 1000) / 1000,
        score,
        tier,
        tier_label: tierDisplayLabel(tier),
        last_used_at: c.last_used_at,
      });

      if (!globalTotals[c.skill_id]) {
        globalTotals[c.skill_id] = { exposed: 0, adopted: 0, direct_adopted: 0, thumbs_up: 0 };
      }
      globalTotals[c.skill_id].exposed += c.exposed;
      globalTotals[c.skill_id].adopted += c.adopted;
      globalTotals[c.skill_id].direct_adopted += c.direct_adopted;
      globalTotals[c.skill_id].thumbs_up += c.thumbs_up;
    }

    statsList.sort((a, b) => (b.score - a.score) || (b.adopted - a.adopted) || (b.thumbs_up - a.thumbs_up) || a.skill_id.localeCompare(b.skill_id));

    const keepSkills = statsList
      .filter((s) => s.tier === 'primary' || s.tier === 'keep')
      .slice(0, 3)
      .map((s) => s.skill_id);
    const replaceCandidates = statsList
      .filter((s) => s.tier === 'replace')
      .map((s) => s.skill_id);
    const seenInType = new Set(statsList.map((s) => s.skill_id));
    const exploreCandidates = EXPLORE_POOL_BY_DOC_TYPE[dt].filter((sid) => {
      const existing = bucket.get(sid);
      return !seenInType.has(sid) || ((existing?.exposed ?? 0) < 20 && !replaceCandidates.includes(sid) && !keepSkills.includes(sid));
    }).slice(0, 3);

    const meta = perTypeMeta.get(dt)!;
    byDocType[dt] = {
      doc_type: dt,
      label: POLISH_DOC_TYPE_META[dt].label,
      reviewed_slots: meta.reviewed_slots,
      project_count: meta.project_count,
      skills: statsList,
      lineup: {
        keep_skills: keepSkills,
        replace_candidates: replaceCandidates,
        explore_candidates: exploreCandidates,
      },
    };
  }

  const hubDir = resolveSkillHubDir();
  const ledgerPath = hubDir
    ? join(hubDir, 'references', 'skill-usage-stats.json')
    : join(contentDirectory(), 'skill-usage-stats.json');

  return {
    current_doc_type: currentDocType,
    current_doc_label: POLISH_DOC_TYPE_META[currentDocType].label,
    by_doc_type: byDocType,
    global_totals: globalTotals,
    current_project_votes: currentProjectVotes,
    ledger_path: ledgerPath,
    exported_at: new Date().toISOString(),
    discovery: readDiscoveredSkillsQueue(),
  };
}

export function exportSkillUsageLedger(activeProjectId?: string | null): PolishSkillAnalyticsPayload {
  const analytics = computeSkillAnalytics(activeProjectId);
  const { current_project_votes: _omitVotes, discovery: _omitDisc, ...portable } = analytics;
  const serialized = JSON.stringify({
    schema_version: 1,
    rotation_policy: '3-keep-plus-1-explore (replace when exposed >= 20, adoption_rate < 5%, thumbs_up == 0)',
    exported_at: analytics.exported_at,
    by_doc_type: portable.by_doc_type,
    global_totals: portable.global_totals,
  }, null, 2) + '\n';

  const localLedger = join(contentDirectory(), 'skill-usage-stats.json');
  try {
    mkdirSync(resolve(localLedger, '..'), { recursive: true });
    writeFileSync(localLedger, serialized, 'utf8');
  } catch {}

  const hubDir = resolveSkillHubDir();
  if (hubDir) {
    const hubLedger = join(hubDir, 'references', 'skill-usage-stats.json');
    try {
      mkdirSync(resolve(hubLedger, '..'), { recursive: true });
      writeFileSync(hubLedger, serialized, 'utf8');
    } catch {}
  }
  return analytics;
}

export function updatePolishProjectDocType(projectId: string, docTypeRaw: unknown): PolishWorkbenchPayload {
  const nextDocType = normalizePolishDocType(docTypeRaw);
  if (!nextDocType) throw new Error('无效的文档风格/类型。');
  const row = getProjectRow(projectId);
  const stage = normalizeWorkbenchStage(row.stage);
  const wbKey = resolve(row.workbench_dir).toLowerCase();
  const peerIds = findSharedPeers(row).filter((p) => p.same_workbench_dir).map((p) => p.id);
  const db = openRegistryDb();
  try {
    const updProj = db.prepare('UPDATE polish_projects SET doc_type = ? WHERE id = ?');
    updProj.run(nextDocType, row.id);
    for (const pid of peerIds) updProj.run(nextDocType, pid);
    db.prepare('UPDATE skill_votes SET doc_type = ? WHERE workbench_key = ?').run(nextDocType, wbKey);
  } finally {
    db.close();
  }
  exportSkillUsageLedger(row.id);
  return loadPolishWorkbench(row.id, stage);
}

export function togglePolishSkillVote(
  projectId: string,
  slotId: string,
  skillId: string,
): { voted: boolean; skill_analytics: PolishSkillAnalyticsPayload } {
  const row = getProjectRow(projectId);
  const sid = String(slotId ?? '').trim();
  const sk = String(skillId ?? '').trim().toLowerCase();
  if (!SLOT_ID_RE.test(sid)) throw new Error(`无效槽位 ID：${sid}`);
  if (!SKILL_ID_RE.test(sk) || sk === 'original') throw new Error(`无效 Skill ID：${sk}`);

  const wbKey = resolve(row.workbench_dir).toLowerCase();
  const docType = resolveRowDocType(row);
  const now = new Date().toISOString();
  let voted = false;
  const db = openRegistryDb();
  try {
    const existing = db
      .prepare('SELECT vote FROM skill_votes WHERE workbench_key = ? AND slot_id = ? AND skill_id = ?')
      .get(wbKey, sid, sk) as { vote?: number } | undefined;
    if (existing && Number(existing.vote) > 0) {
      db.prepare('DELETE FROM skill_votes WHERE workbench_key = ? AND slot_id = ? AND skill_id = ?')
        .run(wbKey, sid, sk);
      voted = false;
    } else {
      db.prepare(`
        INSERT INTO skill_votes (workbench_key, slot_id, skill_id, doc_type, vote, created_at)
        VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(workbench_key, slot_id, skill_id) DO UPDATE SET
          doc_type = excluded.doc_type,
          vote = 1,
          created_at = excluded.created_at
      `).run(wbKey, sid, sk, docType, now);
      voted = true;
    }
  } finally {
    db.close();
  }
  const skill_analytics = exportSkillUsageLedger(row.id);
  return { voted, skill_analytics };
}

function findSharedPeers(row: RegisteredProjectRow): PolishSharedPeer[] {
  const paths = resolveProjectPaths(row);
  const myWb = resolve(paths.wbDir).toLowerCase();
  const myTex = resolve(paths.outTex).toLowerCase();
  const db = openRegistryDb();
  try {
    const rows = db.prepare('SELECT id, stage, title, report_dir, workbench_dir, final_tex_name FROM polish_projects WHERE id != ? ORDER BY updated_at DESC').all(row.id) as {
      id: string;
      stage: string;
      title: string;
      report_dir: string;
      workbench_dir: string;
      final_tex_name: string;
    }[];
    const peers: PolishSharedPeer[] = [];
    for (const r of rows) {
      const sameWb = resolve(r.workbench_dir).toLowerCase() === myWb;
      const sameTex = resolve(r.report_dir, r.final_tex_name).toLowerCase() === myTex;
      if (sameWb || sameTex) {
        peers.push({
          id: r.id,
          stage: normalizeWorkbenchStage(r.stage),
          title: r.title,
          same_workbench_dir: sameWb,
          same_output_tex: sameTex,
        });
      }
    }
    return peers;
  } finally {
    db.close();
  }
}

function hydrateSlotAssets(projectId: string, slots: PolishSlotSource[]): PolishSlotSource[] {
  const encProj = encodeURIComponent(projectId);
  return slots.map((slot) => {
    if (!Array.isArray(slot.assets) || slot.assets.length === 0) return slot;
    const assets: PolishSlotAsset[] = slot.assets.map((asset) => {
      const imgUrl = asset.image_rel
        ? `/studio/experiment-hub.json?action=polish-asset&project=${encProj}&path=${encodeURIComponent(asset.image_rel)}`
        : asset.image_url;
      const pdfUrl = asset.pdf_rel
        ? `/studio/experiment-hub.json?action=polish-asset&project=${encProj}&path=${encodeURIComponent(asset.pdf_rel)}`
        : asset.pdf_url;
      return {
        ...asset,
        ...(imgUrl ? { image_url: imgUrl } : {}),
        ...(pdfUrl ? { pdf_url: pdfUrl } : {}),
      };
    });
    return { ...slot, assets };
  });
}

export function loadPolishWorkbench(projectId?: string | null, requestedStage?: WorkbenchStage): PolishWorkbenchPayload {
  const row = findProjectRow(projectId, requestedStage);
  if (!row) {
    const stage: WorkbenchStage = requestedStage ?? 'draft';
    const rootDir = join(contentDirectory(), stage === 'draft' ? 'draft-workbenches' : 'polish-workbenches');
    return {
      stage,
      doc_type: 'en-paper-main',
      project_id: '',
      report_id: '',
      title: stage === 'draft' ? '尚无初稿整理项目' : '尚无润色项目',
      description: stage === 'draft'
        ? '点击上方「+ 新建初稿」或由外部论文写作 Skill 通过接口创建初稿整理项目，即可逐段对比多 Skill 候选初稿并确定初稿定本。'
        : '点击上方「+ 新建稿件」创建润色定稿项目。',
      report_dir: rootDir,
      workbench_dir: join(rootDir, '<project_id>', 'workbench'),
      db_path: '',
      template_exists: false,
      compile_script_exists: false,
      output_tex_path: '',
      output_pdf_path: '',
      output_tex_url: '',
      output_pdf_url: '',
      output_pdf_exists: false,
      output_pdf_size_kb: 0,
      output_pdf_mtime: null,
      attachments: [],
      shared_peers: [],
      projects: listPolishProjects(stage),
      slots: [],
      variant_order: [],
      variants: {},
      annotations: null,
      state: {},
      revisions: [],
      skill_analytics: computeSkillAnalytics(null),
    };
  }
  const stage = normalizeWorkbenchStage(row.stage);
  const docType = resolveRowDocType(row);
  const paths = resolveProjectPaths(row);
  const src = readSource(paths.slotsSource, row.id, row.title);
  const { order: variantOrder, variants } = readVariants(paths.variantsDir, stage === 'polish' && row.id === DEFAULT_POLISH_PROJECT_ID, stage);
  const annotations = readAnnotations(paths.annotationsPath);
  const state: Record<string, PolishSlotState> = {};
  const revisions: PolishRevisionMeta[] = [];

  if (src.slots.length > 0) {
    const db = openSlotDb(paths.dbPath);
    try {
      const rows = db.prepare('SELECT slot_id, selected_source, custom_edited, review_status, final_tex, updated_at FROM slot_state').all() as {
        slot_id: string;
        selected_source: string;
        custom_edited: number;
        review_status: string;
        final_tex: string;
        updated_at: string;
      }[];
      const byId = new Map(rows.map((r) => [r.slot_id, r]));
      for (const s of src.slots) {
        const hit = byId.get(s.id);
        state[s.id] = hit
          ? {
              slot_id: s.id,
              selected_source: hit.selected_source || 'original',
              custom_edited: Boolean(hit.custom_edited),
              review_status: normalizeReviewStatus(hit.review_status),
              final_tex: hit.final_tex,
              updated_at: hit.updated_at,
            }
          : {
              slot_id: s.id,
              selected_source: 'original',
              custom_edited: false,
              review_status: 'pending',
              final_tex: s.original_tex,
              updated_at: '',
            };
      }
      const revRows = db
        .prepare('SELECT id, name, summary, pdf_compiled, created_at FROM revisions ORDER BY id DESC LIMIT 30')
        .all() as { id: number; name: string; summary: string; pdf_compiled: number; created_at: string }[];
      for (const r of revRows) {
        revisions.push({
          id: Number(r.id),
          name: r.name,
          summary: r.summary,
          pdf_compiled: Boolean(r.pdf_compiled),
          created_at: r.created_at,
        });
      }
    } finally {
      db.close();
    }
  }

  let pdfExists = false;
  let pdfSizeKb = 0;
  let pdfMtime: string | null = null;
  if (existsSync(paths.outPdf)) {
    try {
      const st = statSync(paths.outPdf);
      pdfExists = st.size > 0;
      pdfSizeKb = Math.round(st.size / 1024);
      pdfMtime = st.mtime.toISOString();
    } catch {}
  }

  const encodedProject = encodeURIComponent(row.id);
  const outputTexUrl = `/studio/experiment-hub.json?action=polish-file&project=${encodedProject}&kind=tex`;
  const outputPdfUrl = `/studio/experiment-hub.json?action=polish-file&project=${encodedProject}&kind=pdf`;

  const localLedgerPath = join(contentDirectory(), 'skill-usage-stats.json');
  const skillAnalytics = existsSync(localLedgerPath)
    ? computeSkillAnalytics(row.id)
    : exportSkillUsageLedger(row.id);

  return {
    stage,
    doc_type: docType,
    project_id: row.id,
    report_id: src.report_id,
    title: row.title || src.title,
    description: row.description,
    report_dir: paths.reportDir,
    workbench_dir: paths.wbDir,
    db_path: paths.dbPath,
    template_exists: existsSync(paths.templateTex),
    compile_script_exists: existsSync(paths.compileScript),
    output_tex_path: paths.outTex,
    output_pdf_path: paths.outPdf,
    output_tex_url: outputTexUrl,
    output_pdf_url: outputPdfUrl,
    output_pdf_exists: pdfExists,
    output_pdf_size_kb: pdfSizeKb,
    output_pdf_mtime: pdfMtime,
    attachments: parseAttachments(row.attachments_json),
    shared_peers: findSharedPeers(row),
    projects: listPolishProjects(stage),
    slots: hydrateSlotAssets(row.id, src.slots),
    ...(src.ref_map ? { ref_map: src.ref_map } : {}),
    variant_order: variantOrder,
    variants,
    annotations,
    state,
    revisions,
    skill_analytics: skillAnalytics,
  };
}

export function promoteDraftToPolish(
  draftProjectId: string,
  options: {
    id?: string;
    title?: string;
    description?: string;
    report_dir?: string;
    final_tex_name?: string;
  } = {},
): PolishWorkbenchPayload {
  const sourcePayload = loadPolishWorkbench(draftProjectId, 'draft');
  if (!sourcePayload.project_id) throw new Error('未找到指定的初稿整理项目。');
  if (sourcePayload.slots.length === 0) throw new Error('当前初稿项目尚无段落槽位，无法推入润色工作台。');

  const sourceRow = getProjectRow(sourcePayload.project_id);
  const sharedPolishPeer = findSharedPeers(sourceRow).find((p) => p.stage === 'polish');
  if (sharedPolishPeer) {
    throw new Error(`当前初稿项目已与润色项目「${sharedPolishPeer.title}」(${sharedPolishPeer.id}) 共享同一工作台与输出 .tex，请直接前往共享润色台继续，无需重复推入新建。`);
  }
  const sourcePaths = resolveProjectPaths(sourceRow);
  const baseId = String(options.id ?? '').trim().toLowerCase()
    || `${sourcePayload.project_id.replace(/-draft$/, '')}-polish`.slice(0, 56);
  let targetId = PROJECT_ID_RE.test(baseId) ? baseId : `polish-${randomUUID().slice(0, 8)}`;

  const reg = openRegistryDb();
  try {
    let suffix = 2;
    while (reg.prepare('SELECT id FROM polish_projects WHERE id = ?').get(targetId)) {
      targetId = `${baseId.slice(0, 58)}-${suffix}`;
      suffix++;
    }
  } finally {
    reg.close();
  }

  const title = String(options.title ?? '').trim() || `${sourcePayload.title} · 润色定稿`;
  const description = String(options.description ?? '').trim()
    || `由初稿整理项目「${sourcePayload.title}」(${sourcePayload.project_id}) 推进生成，当前共 ${sourcePayload.slots.length} 个初稿定本段落，等待多 Skill 润色。`;
  const finalTexName = String(options.final_tex_name ?? '').trim()
    || sourceRow.final_tex_name.replace(/_draft\.tex$/i, '_final.tex').replace(/\.tex$/i, '_polished.tex');

  createPolishProject({
    id: targetId,
    stage: 'polish',
    doc_type: resolveRowDocType(sourceRow),
    title,
    description,
    report_dir: options.report_dir,
    final_tex_name: finalTexName,
    attachments: sourcePayload.attachments,
  });

  const templateTex = existsSync(sourcePaths.templateTex)
    ? readFileSync(sourcePaths.templateTex, 'utf8')
    : undefined;

  const promotedSlots = sourcePayload.slots.map((slot) => {
    const st = sourcePayload.state[slot.id];
    const finalTex = (st?.final_tex ?? slot.original_tex).trim();
    const selSrc = st?.selected_source ?? 'original';
    const zhFromVariant = selSrc !== 'original' ? sourcePayload.variants[selSrc]?.slots?.[slot.id]?.zh : undefined;
    const origZh = zhFromVariant || slot.original_zh;
    return {
      id: slot.id,
      section: slot.section,
      label: slot.label,
      kind: slot.kind,
      original_tex: finalTex,
      ...(origZh ? { original_zh: origZh } : {}),
    };
  });

  const ingested = ingestPolishSlots(targetId, {
    title,
    template_tex: templateTex,
    slots: promotedSlots,
  });
  return ingested.payload;
}

function summarizeSelections(stateMap: Record<string, PolishSlotState>): string {
  const counts = new Map<string, number>();
  let edited = 0;
  let doneCount = 0;
  let editingCount = 0;
  for (const st of Object.values(stateMap)) {
    counts.set(st.selected_source, (counts.get(st.selected_source) ?? 0) + 1);
    if (st.custom_edited) edited++;
    if (st.review_status === 'done') doneCount++;
    else if (st.review_status === 'editing') editingCount++;
  }
  const labels: Record<string, string> = {
    original: '基准',
    'zh-academic-paraphraser': '降重',
    'anti-defensive-writing': '去防御',
    'anti-defensive-writing-en': '去防御(EN)',
    'academic-humanizer': '自然度',
    'ieee-journal-synthesis': 'IEEE综合',
    'four-beat-synthesis': '四步精修',
    'research-paper-writing': '彭思达写作',
    'ml-paper-writing': 'ML顶会叙事',
    'academic-paper': '学术全流',
    'scientific-writing': '严谨实证',
    sciwrite: 'SciWrite',
    'sciwrite-humanizer': '斯坦福精简+去AI味',
    'oral-paper-skill': 'Oral钩子',
  };
  const parts: string[] = [`已完成 ${doneCount}`];
  if (editingCount > 0) parts.push(`处理中 ${editingCount}`);
  for (const [k, v] of counts.entries()) {
    parts.push(`${labels[k] ?? k} ${v}`);
  }
  parts.push(`自定义 ${edited}`);
  return parts.join(' · ');
}

export function savePolishSelections(
  incoming: Record<string, { selected_source?: string; custom_edited?: boolean; review_status?: string; final_tex?: string }>,
  revisionName?: string,
  pdfCompiled = false,
  projectId?: string | null,
  options?: {
    baseUpdatedAt?: Record<string, string | null>;
    forceOverwriteSlots?: string[];
  },
):
  | { ok: true; payload: PolishWorkbenchPayload; revisionId: number | null; savedSlotIds: string[] }
  | { ok: false; conflict: true; conflicts: PolishSlotConflict[]; payload: PolishWorkbenchPayload } {
  const row = getProjectRow(projectId);
  const stage = normalizeWorkbenchStage(row.stage);
  const paths = resolveProjectPaths(row);
  const src = readSource(paths.slotsSource, row.id, row.title);
  const now = new Date().toISOString();
  const db = openSlotDb(paths.dbPath);
  let revisionId: number | null = null;
  const savedSlotIds: string[] = [];
  const forceSet = new Set((options?.forceOverwriteSlots ?? []).map((id) => String(id).trim()));
  try {
    const upsert = db.prepare(`
      INSERT INTO slot_state (slot_id, selected_source, custom_edited, review_status, final_tex, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(slot_id) DO UPDATE SET
        selected_source = excluded.selected_source,
        custom_edited = excluded.custom_edited,
        review_status = excluded.review_status,
        final_tex = excluded.final_tex,
        updated_at = excluded.updated_at
    `);
    const existingRows = db.prepare('SELECT slot_id, selected_source, custom_edited, review_status, final_tex, updated_at FROM slot_state').all() as {
      slot_id: string;
      selected_source: string;
      custom_edited: number;
      review_status: string;
      final_tex: string;
      updated_at: string;
    }[];
    const existing = new Map(existingRows.map((r) => [r.slot_id, r]));
    const slotById = new Map(src.slots.map((s) => [s.id, s]));
    const incomingIds = Object.keys(incoming ?? {}).filter((sid) => slotById.has(sid));
    const preparedClient = new Map<string, PolishSlotState>();
    const conflicts: PolishSlotConflict[] = [];

    for (const sid of incomingIds) {
      const s = slotById.get(sid)!;
      const inc = incoming[sid] ?? {};
      const prev = existing.get(sid);
      const selRaw = (inc.selected_source ?? prev?.selected_source ?? 'original').trim();
      const sel = selRaw === 'original' || SKILL_ID_RE.test(selRaw) ? selRaw : 'original';
      const edited = inc.custom_edited !== undefined ? Boolean(inc.custom_edited) : Boolean(prev?.custom_edited ?? 0);
      const reviewStatus = normalizeReviewStatus(inc.review_status ?? prev?.review_status ?? 'pending');
      const rawTex = (inc.final_tex ?? prev?.final_tex ?? s.original_tex).replace(/\r\n/g, '\n');
      const tex = (s.kind === 'figure_block'
        ? rawTex.replace(/\n{3,}/g, '\n\n')
        : rawTex.replace(/\n{2,}/g, '\n')).trim();
      const clientState: PolishSlotState = {
        slot_id: sid,
        selected_source: sel,
        custom_edited: edited,
        review_status: reviewStatus,
        final_tex: tex,
        updated_at: now,
      };
      preparedClient.set(sid, clientState);

      if (!forceSet.has(sid) && options?.baseUpdatedAt && Object.prototype.hasOwnProperty.call(options.baseUpdatedAt, sid)) {
        const baseTs = String(options.baseUpdatedAt[sid] ?? '');
        const serverUpdatedAt = prev?.updated_at ?? '';
        if (prev && serverUpdatedAt !== baseTs) {
          const serverState: PolishSlotState = {
            slot_id: sid,
            selected_source: prev.selected_source || 'original',
            custom_edited: Boolean(prev.custom_edited),
            review_status: normalizeReviewStatus(prev.review_status),
            final_tex: prev.final_tex,
            updated_at: prev.updated_at,
          };
          const sameContent = serverState.final_tex.trim() === clientState.final_tex.trim()
            && serverState.review_status === clientState.review_status
            && serverState.selected_source === clientState.selected_source
            && serverState.custom_edited === clientState.custom_edited;
          if (!sameContent) {
            conflicts.push({ slot_id: sid, server: serverState, client: clientState });
          }
        }
      }
    }

    if (conflicts.length > 0) {
      db.close();
      return { ok: false, conflict: true, conflicts, payload: loadPolishWorkbench(row.id, stage) };
    }

    const merged: Record<string, PolishSlotState> = {};
    for (const s of src.slots) {
      const next = preparedClient.get(s.id);
      if (next) {
        upsert.run(s.id, next.selected_source, next.custom_edited ? 1 : 0, next.review_status, next.final_tex, now);
        merged[s.id] = next;
        savedSlotIds.push(s.id);
      } else {
        const prev = existing.get(s.id);
        merged[s.id] = prev
          ? {
              slot_id: s.id,
              selected_source: prev.selected_source || 'original',
              custom_edited: Boolean(prev.custom_edited),
              review_status: normalizeReviewStatus(prev.review_status),
              final_tex: prev.final_tex,
              updated_at: prev.updated_at,
            }
          : {
              slot_id: s.id,
              selected_source: 'original',
              custom_edited: false,
              review_status: 'pending',
              final_tex: s.original_tex,
              updated_at: '',
            };
      }
    }

    assembleDeterministicTex(row, paths, src.slots, merged);

    const revLabel = (revisionName ?? '').trim() || (pdfCompiled ? `定稿编译 ${now.slice(0, 16).replace('T', ' ')}` : `入库快照 ${now.slice(0, 16).replace('T', ' ')}`);
    const ins = db.prepare(
      'INSERT INTO revisions (name, summary, snapshot_json, pdf_compiled, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const res = ins.run(revLabel, summarizeSelections(merged), JSON.stringify(merged), pdfCompiled ? 1 : 0, now);
    revisionId = Number(res.lastInsertRowid);
  } finally {
    try { db.close(); } catch {}
  }
  const peers = findSharedPeers(row).filter((p) => p.same_workbench_dir).map((p) => p.id);
  const reg = openRegistryDb();
  try {
    const upd = reg.prepare('UPDATE polish_projects SET updated_at = ? WHERE id = ?');
    upd.run(now, row.id);
    for (const pid of peers) upd.run(now, pid);
  } finally {
    reg.close();
  }
  exportSkillUsageLedger(row.id);
  return { ok: true, payload: loadPolishWorkbench(row.id, stage), revisionId, savedSlotIds };
}

export function restorePolishRevision(
  revisionId: number,
  projectId?: string | null,
  options?: { previewOnly?: boolean },
):
  | { ok: true; previewOnly?: boolean; preview: PolishRevisionPreview; payload: PolishWorkbenchPayload }
  | { ok: false; incompatible: true; error: string; preview: PolishRevisionPreview; payload: PolishWorkbenchPayload } {
  const row = getProjectRow(projectId);
  const stage = normalizeWorkbenchStage(row.stage);
  const paths = resolveProjectPaths(row);
  const src = readSource(paths.slotsSource, row.id, row.title);
  const db = openSlotDb(paths.dbPath);
  try {
    const rev = db.prepare('SELECT id, name, summary, snapshot_json, created_at FROM revisions WHERE id = ?').get(revisionId) as {
      id: number;
      name: string;
      summary: string;
      snapshot_json?: string;
      created_at: string;
    } | undefined;
    if (!rev?.snapshot_json) throw new Error(`未找到版本号 #${revisionId}`);
    const snap = JSON.parse(rev.snapshot_json) as Record<string, PolishSlotState>;
    const currentIds = src.slots.map((s) => s.id);
    const snapIds = Object.keys(snap);
    const snapSet = new Set(snapIds);
    const currSet = new Set(currentIds);
    const matchedIds = currentIds.filter((id) => snapSet.has(id));
    const missingInSnap = currentIds.filter((id) => !snapSet.has(id));
    const extraInSnap = snapIds.filter((id) => !currSet.has(id));
    const compatible = currentIds.length > 0 && matchedIds.length === currentIds.length;
    const preview: PolishRevisionPreview = {
      revision_id: Number(rev.id),
      name: rev.name,
      summary: rev.summary,
      created_at: rev.created_at,
      compatible,
      matched_count: matchedIds.length,
      current_count: currentIds.length,
      snapshot_count: snapIds.length,
      missing_in_snapshot: missingInSnap,
      extra_in_snapshot: extraInSnap,
      sample_slots: snapIds.slice(0, 12).map((k) => ({
        slot_id: k,
        selected_source: snap[k]?.selected_source ?? 'original',
        review_status: normalizeReviewStatus(snap[k]?.review_status),
        final_tex: String(snap[k]?.final_tex ?? '').slice(0, 260),
      })),
    };

    if (options?.previewOnly) {
      db.close();
      return { ok: true, previewOnly: true, preview, payload: loadPolishWorkbench(row.id, stage) };
    }
    if (!compatible) {
      db.close();
      return {
        ok: false,
        incompatible: true,
        error: `历史快照 #${revisionId}（${snapIds[0] ?? '空'}–${snapIds[snapIds.length - 1] ?? '空'}，共 ${snapIds.length} 段）与当前稿件结构（${currentIds[0] ?? '空'}–${currentIds[currentIds.length - 1] ?? '空'}，共 ${currentIds.length} 段）不兼容（匹配 ${matchedIds.length}/${currentIds.length} 段），已阻止覆盖恢复并保留只读预览。`,
        preview,
        payload: loadPolishWorkbench(row.id, stage),
      };
    }

    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO slot_state (slot_id, selected_source, custom_edited, review_status, final_tex, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(slot_id) DO UPDATE SET
        selected_source = excluded.selected_source,
        custom_edited = excluded.custom_edited,
        review_status = excluded.review_status,
        final_tex = excluded.final_tex,
        updated_at = excluded.updated_at
    `);
    for (const s of src.slots) {
      const st = snap[s.id];
      if (!st) continue;
      upsert.run(s.id, st.selected_source, st.custom_edited ? 1 : 0, normalizeReviewStatus(st.review_status), st.final_tex, now);
    }
    assembleDeterministicTex(row, paths, src.slots, snap);
    exportSkillUsageLedger(row.id);
    return { ok: true, preview, payload: loadPolishWorkbench(row.id, stage) };
  } finally {
    try { db.close(); } catch {}
  }
}

export function syncPolishFromLocalTex(projectId?: string | null): { payload: PolishWorkbenchPayload; syncedCount: number } {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  const src = readSource(paths.slotsSource, row.id, row.title);
  if (!existsSync(paths.outTex)) throw new Error('尚未生成本地定稿 .tex 文件。');
  const raw = readFileSync(paths.outTex, 'utf8');
  const re = /% === SLOT:([A-Za-z0-9_-]+):START ===\r?\n([\s\S]*?)\r?\n% === SLOT:\1:END ===/g;
  const parsed: Record<string, string> = {};
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    parsed[m[1]] = m[2].trim();
  }
  const db = openSlotDb(paths.dbPath);
  let syncedCount = 0;
  try {
    const existingRows = db.prepare('SELECT slot_id, selected_source, custom_edited, review_status, final_tex FROM slot_state').all() as {
      slot_id: string;
      selected_source: string;
      custom_edited: number;
      review_status: string;
      final_tex: string;
    }[];
    const existing = new Map(existingRows.map((r) => [r.slot_id, r]));
    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO slot_state (slot_id, selected_source, custom_edited, review_status, final_tex, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(slot_id) DO UPDATE SET
        selected_source = excluded.selected_source,
        custom_edited = excluded.custom_edited,
        review_status = excluded.review_status,
        final_tex = excluded.final_tex,
        updated_at = excluded.updated_at
    `);
    for (const s of src.slots) {
      const localBody = parsed[s.id];
      if (!localBody) continue;
      const prev = existing.get(s.id);
      const changed = !prev || prev.final_tex.trim() !== localBody;
      const nextStatus: PolishReviewStatus = changed ? 'editing' : normalizeReviewStatus(prev?.review_status);
      upsert.run(s.id, prev?.selected_source ?? 'original', changed ? 1 : (prev?.custom_edited ?? 0), nextStatus, localBody, now);
      if (changed) syncedCount++;
    }
  } finally {
    db.close();
  }
  exportSkillUsageLedger(row.id);
  return { payload: loadPolishWorkbench(row.id), syncedCount };
}

export function compilePolishLocalPdf(projectId?: string | null): Promise<{ ok: boolean; log: string; payload: PolishWorkbenchPayload }> {
  const row = getProjectRow(projectId);
  const paths = resolveProjectPaths(row);
  if (!existsSync(paths.compileScript)) {
    mkdirSync(paths.wbDir, { recursive: true });
    writeFileSync(paths.compileScript, starterCompileScript(row.final_tex_name, row.final_pdf_name), 'utf8');
  }
  return new Promise((resolvePromise) => {
    execFile(
      'python',
      [paths.compileScript],
      { cwd: paths.wbDir, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const ok = !error && existsSync(paths.outPdf);
        const log = [stdout, stderr, error ? String(error.message) : ''].filter(Boolean).join('\n').trim();
        resolvePromise({ ok, log, payload: loadPolishWorkbench(row.id) });
      },
    );
  });
}
