import '../styles/report-polish.css';
import { agentConversationHref, agentLabel, type AgentProvider } from '../data/agents';
import { experimentPanelPath } from '../data/experiment-panels';
import { experimentProjectHref } from '../data/experiment-project-links';
import { draftWorkbenchScene, panelScene, polishWorkbenchScene, roadmapScene, sceneHash } from '../data/interiors';
import {
  buildSlotMultiSkillDiff,
  renderKeywordHighlightsHtml,
  type SlotDiffBundle,
} from './report-polish-diff';
import type {
  PolishAttachment,
  PolishPlatformCatalog,
  PolishReviewStatus,
  PolishSlotSource,
  PolishSlotState,
  PolishSourceId,
  PolishWorkbenchPayload,
  WorkbenchStage,
} from './report-polish-store';

type PolishHighlightMode = 'keywords' | 'detailed' | 'off';

const API_URL = '/studio/experiment-hub.json';
const COLLAPSE_DONE_STORAGE_KEY = 'wnc-polish-collapse-done';
const HIGHLIGHT_MODE_STORAGE_KEY = 'wnc-polish-highlight-mode';
const DIFF_DEL_STORAGE_KEY = 'wnc-polish-diff-deletions';
const ZH_TRANS_STORAGE_KEY = 'wnc-polish-show-zh';

function autoSizeTextarea(ta: HTMLTextAreaElement): void {
  const prev = ta.style.height;
  ta.style.height = 'auto';
  const measured = ta.scrollHeight;
  if (measured > 0) {
    const clamped = Math.min(540, Math.max(108, measured + 6));
    ta.style.height = `${clamped}px`;
  } else if (prev) {
    ta.style.height = prev;
  }
}

const KNOWN_SHORT_LABELS: Record<string, string> = {
  original: '原文',
  'zh-academic-paraphraser': '通俗降重',
  'anti-defensive-writing': '去防御叙事',
  'anti-defensive-writing-en': '去防御叙事(EN)',
  'academic-humanizer': '学术自然度',
  'ieee-journal-synthesis': 'IEEE综合润色',
  'research-paper-writing': '彭思达写作',
  'ml-paper-writing': 'ML顶会叙事',
  'academic-paper': '学术全流',
  'scientific-writing': '严谨实证',
  sciwrite: 'SciWrite精简',
  'sciwrite-humanizer': '斯坦福精简+去AI味',
  'oral-paper-skill': 'Oral钩子',
};

const REVIEW_STATUS_META: Record<PolishReviewStatus, { label: string; icon: string }> = {
  pending: { label: '待处理', icon: '○' },
  editing: { label: '正在处理', icon: '●' },
  done: { label: '已完成', icon: '✓' },
};

const REF_MAP: Record<string, string> = {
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

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function replaceBalancedMacro(src: string, cmd: string, wrap: (inner: string) => string): string {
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
      const inner = src.slice(idx + needle.length, j);
      out += wrap(replaceBalancedMacro(inner, cmd, wrap));
      i = j + 1;
    } else {
      out += needle;
      i = idx + needle.length;
    }
  }
  return out;
}

function renderTexPreviewHtml(tex: string): string {
  let s = escapeHtml(tex ?? '');
  s = s.replace(/\\noindent\s*/g, '');
  s = s.replace(/\\IEEEPARstart\{([^{}]*)\}\{([^{}]*)\}/g, '<strong>$1</strong>$2');
  s = s.replace(/\\textbf\{\\color\{cGreen\}([^{}]*)\}/g, '<strong style="color:var(--pw-ok)">$1</strong>');
  s = s.replace(/\\textbf\{\\color\{(?:cRed|red)\}([^{}]*)\}/g, '<strong style="color:var(--pw-warn, #ef4444)">$1</strong>');
  s = s.replace(/\\textbf\{\\color\{[^}]*\}([^{}]*)\}/g, '<strong>$1</strong>');
  s = s.replace(/\\textcolor\{blue\}\{([^{}]*)\}/g, '<span class="pw-rev-blue">$1</span>');
  s = s.replace(/\\textcolor\{(?:red|cRed)\}\{([^{}]*)\}/g, '<span style="color:var(--pw-warn, #ef4444)">$1</span>');
  s = replaceBalancedMacro(s, 'rev', (inner) => `<span class="pw-rev-blue">${inner}</span>`);
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\\textbf\{([^{}]*)\}/g, '<strong>$1</strong>');
    s = s.replace(/\\emph\{([^{}]*)\}/g, '<em>$1</em>');
  }
  s = s.replace(/\\textit\{([^{}]*)\}/g, '<em>$1</em>');
  s = s.replace(/\\textsc\{([^{}]*)\}/g, '<span>$1</span>');
  s = s.replace(/\\mname\{([^{}]*)\}/g, '<code>$1</code>');
  s = s.replace(/\\texttt\{([^{}]*)\}/g, '<code>$1</code>');
  s = s.replace(/\\cite\{([^}]+)\}/g, '<span class="pw-cite-chip">[$1]</span>');
  s = s.replace(/\\eqref\{([^}]+)\}/g, (_, k: string) => `(${REF_MAP[k] ?? k})`);
  s = s.replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/\\&/g, '&amp;');
  s = s.replace(/~/g, ' ').replace(/--/g, '–');
  s = s
    .replace(/\$\\times\$/g, '×')
    .replace(/\$\\to\$/g, '→')
    .replace(/\$&lt;\$/g, '&lt;')
    .replace(/\$&gt;\$/g, '&gt;')
    .replace(/\$\\gg\$/g, '≫')
    .replace(/\$-\$/g, '−');
  s = s.replace(/\\ref\{([^}]+)\}/g, (_, k: string) => REF_MAP[k] ?? k);
  s = s.replace(/\$([^$]+)\$/g, '<code>$1</code>');
  return s;
}

function plainText(tex: string): string {
  const div = document.createElement('div');
  div.innerHTML = renderTexPreviewHtml(tex);
  return (div.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function formatLengthLabel(tex: string): string {
  const txt = plainText(tex);
  if (!txt) return '0 字';
  const cjk = (txt.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const words = txt.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
  if (words >= 12 && cjk < words * 0.4) {
    return `${words} 词`;
  }
  return `${txt.replace(/\s+/g, '').length} 字`;
}

function lintLatexSlot(tex: string): string[] {
  const issues: string[] = [];
  if (/\n\s*\n/.test(tex)) issues.push('包含空行（单段槽位不应含空行）');
  let depth = 0;
  for (let i = 0; i < tex.length; i++) {
    if (tex[i] === '\\') {
      i++;
      continue;
    }
    if (tex[i] === '{') depth++;
    else if (tex[i] === '}') depth--;
    if (depth < 0) {
      issues.push('花括号 } 多余');
      break;
    }
  }
  if (depth > 0) issues.push(`缺少 ${depth} 个闭合花括号 }`);
  if (/(^|[^\\])%/.test(tex)) issues.push('存在未转义 %（请写作 \\%）');
  if (/(^|[^\\])#/.test(tex)) issues.push('存在未转义 #（请写作 \\#）');
  return issues;
}

function attachmentHref(att: PolishAttachment): string {
  if (att.href) return att.href;
  if (att.kind === 'repository' && att.repository) {
    return experimentProjectHref({ repository: att.repository, panel: null }, false);
  }
  if (att.kind === 'panel') {
    if (att.panel && att.panel !== 'project-site') return experimentPanelPath(att.panel);
    if (att.repository) return experimentProjectHref({ repository: att.repository, panel: att.panel ?? null }, true);
  }
  if (att.kind === 'conversation' && att.conversation) {
    return agentConversationHref(att.conversation, att.provider ?? 'codex');
  }
  return '#';
}

function attachmentKindLabel(kind: PolishAttachment['kind']): string {
  if (kind === 'repository') return 'Git / 项目';
  if (kind === 'panel') return '实验 Panel';
  if (kind === 'conversation') return 'Agent 会话';
  return '关联链接';
}

function buildLlmTaskPrompt(payload: PolishWorkbenchPayload): string {
  const isDraft = payload.stage === 'draft';
  const mounted = payload.attachments.length
    ? payload.attachments.map((a) => `- [${attachmentKindLabel(a.kind)}] ${a.label}${a.repository ? ` (${a.repository})` : ''}${a.panel ? ` [panel:${a.panel}]` : ''}${a.note ? ` — ${a.note}` : ''}`).join('\n')
    : '- （暂未挂载关联项目）';
  const projectHint = payload.project_id || '<your-draft-project-id>';
  const slotSample = payload.slots.length
    ? `当前已有 ${payload.slots.length} 个段落槽位（${payload.slots[0].id}..${payload.slots[payload.slots.length - 1].id}），源文件位于：${payload.workbench_dir}\\slots_source.json`
    : (isDraft
      ? `当前项目尚无段落槽位，请先通过 action="create-project"（stage: "draft"）和 action="ingest-slots" 写入各节写作提纲 / 基线草稿槽位数组。`
      : `当前项目尚无原文槽位，请先通过 slots_source.json 或接口 action="ingest-slots" 写入待润色段落数组。`);

  if (isDraft) {
    return `请作为外部大模型论文初稿撰写任务，为白夜城 Manuscript「初稿撰写整理工作台」中的项目「${payload.title}」(projectId="${projectHint}", stage="draft") 产出多 Skill 候选初稿：

1. 关联上下文（已挂载项目 / Git / 实验 Panel / 调研会话）：
${mounted}

2. 写作提纲 / 基线草稿槽位来源：
${slotSample}

3. 输出落地方式（与润色工作台 100% 兼容，平台自身不直接调用大模型）：
   - 方式 A（直接写本地文件）：写入 ${payload.workbench_dir}\\variants\\<skill_id>.json
   - 方式 B（推送本地 HTTP 接口）：POST http://127.0.0.1:4321/studio/experiment-hub.json
     ① 若尚未建项，先创建初稿项目（action: "create-project", stage: "draft"）：
     {
       "action": "create-project",
       "stage": "draft",
       "id": "${projectHint}",
       "title": "论文/汇报初稿标题",
       "report_dir": "E:\\\\path\\\\to\\\\paper_dir",
       "final_tex_name": "manuscript_draft.tex"
     }
     ② 写入段落大纲 / 基线槽位（action: "ingest-slots"，支持可选 original_zh 中文对照）：
     {
       "action": "ingest-slots",
       "projectId": "${projectHint}",
       "slots": [
         { "id": "P01", "section": "Abstract", "label": "摘要", "original_tex": "写作要点/基线草稿…", "original_zh": "可选中文要点" }
       ]
     }
     ③ 为每个写作 Skill 分别写入候选初稿（action: "ingest-variant"，推荐 skill_id：research-paper-writing / ml-paper-writing / academic-paper / scientific-writing / sciwrite / oral-paper-skill）：
     {
       "action": "ingest-variant",
       "projectId": "${projectHint}",
       "skill_id": "research-paper-writing",
       "skill_name": "彭思达写作 · 结构与贡献合一",
       "summary": "6句摘要结构：背景+矛盾+3模块优势+核心实验结论",
       "provider": "antigravity",
       "slots": {
         "P01": { "tex": "候选初稿单段 LaTeX 正文（不含空行与外层 \\\\item）", "note": "结构与写作取向说明", "zh": "可选中文对照翻译" }
       }
     }
     ④ 写入「关键字建议」对比标注（文件：${payload.workbench_dir}\\annotations.json 或 action: "ingest-annotations"）：
     {
       "action": "ingest-annotations",
       "projectId": "${projectHint}",
       "generated_by": "antigravity",
       "slots": {
         "P01": {
           "advice": "一句话综合建议：各写作 Skill 的结构优势与融合取向",
           "highlights": {
             "original": [{ "phrase": "基线缺口短语", "kind": "issue", "reason": "需补充证据或收束篇幅" }],
             "research-paper-writing": [{ "phrase": "贡献凝练短语", "kind": "term", "reason": "模块与技术优势合一" }]
           }
         }
       }
     }

4. 约束：所有数据、指标与 \\ref{...} / \\cite{...} 必须严格忠于实验证据，严禁编造数据；确保花括号与数学 $ 符号配平，% 与 # 已转义；关键字标注 kind 仅限 issue/term/logic/concise，每张卡片精选 2–3 处精确可见子串。`;
  }

  return `请作为外部大模型润色任务，为白夜城 Manuscript 润色定稿工作台中的稿件项目「${payload.title}」(projectId="${projectHint}") 产出润色变体：

1. 关联上下文（已挂载项目 / Git / 实验 Panel）：
${mounted}

2. 原文槽位来源：
${slotSample}

3. 输出落地方式（二选一，平台自身不直接调用大模型）：
   - 方式 A（直接写本地文件）：写入 ${payload.workbench_dir}\\variants\\<skill_id>.json
   - 方式 B（推送本地 HTTP 接口）：POST http://127.0.0.1:4321/studio/experiment-hub.json
     ① 写入润色变体（action: "ingest-variant"）：
     {
       "action": "ingest-variant",
       "projectId": "${projectHint}",
       "skill_id": "your-skill-id",
       "skill_name": "润色风格名称",
       "summary": "本次润色策略摘要",
       "provider": "codex",
       "slots": {
         "P01": { "tex": "润色后的单段 LaTeX 正文（不含空行与外层 \\item）", "note": "改写要点" }
       }
     }
     ② 写入「关键字建议」高亮标注（文件：${payload.workbench_dir}\\annotations.json 或 action: "ingest-annotations"）：
     {
       "action": "ingest-annotations",
       "projectId": "${projectHint}",
       "generated_by": "codex",
       "slots": {
         "P01": {
           "advice": "一句话综合建议：各版本优势与推荐融合取向",
           "highlights": {
             "original": [{ "phrase": "原文待优化短语", "kind": "issue", "reason": "为何需修改" }],
             "academic-humanizer": [{ "phrase": "润色版关键短语", "kind": "term", "reason": "亮点说明" }]
           }
         }
       }
     }

4. 约束：严禁改动任何数值、百分比、实验结论或 \\ref{...} / \\mname{...} 标记；确保花括号与数学 $ 符号配平，% 与 # 已转义；关键字标注 kind 仅限 issue/term/logic/concise，每张卡片精选 2–3 处精确子串。`;
}

export interface MountPolishOptions {
  embeddedInCity?: boolean;
  stage?: WorkbenchStage;
  initialPayload?: PolishWorkbenchPayload;
  initialProjectId?: string;
}

class ReportPolishWorkbenchController {
  private host: HTMLElement;
  private embeddedInCity: boolean;
  private stage: WorkbenchStage;
  private payload: PolishWorkbenchPayload | null = null;
  private draft: Record<string, PolishSlotState> = {};
  private catalog: PolishPlatformCatalog | null = null;
  private dirty = false;
  private activeSection = 'ALL';
  private activeReviewFilter: 'ALL' | PolishReviewStatus = 'ALL';
  private onlyEdited = false;
  private collapseDone = false;
  private highlightMode: PolishHighlightMode = 'keywords';
  private showDeletions = true;
  private showZhTranslation = true;
  private diffCache = new Map<string, SlotDiffBundle>();
  private collapsedOverrides = new Map<string, boolean>();
  private localTheme: 'dark' | 'light';
  private openDrawer: 'none' | 'new-project' | 'mount' | 'llm-api' = 'none';
  private ingestMode: 'variant' | 'slots' | 'annotations' = 'variant';
  private statusTone: 'idle' | 'ok' | 'err' = 'idle';
  private statusText = '已就绪：待处理段落点击卡片可直接选用；正在处理/已完成段落需点击「点此选用」才会替换编辑框，点击「确认本段完成」将自动保存入库。';
  private lastCompileLog = '';
  private promotedPolishId = '';
  private busy = false;
  private destroyed = false;
  private toastEl: HTMLElement | null = null;
  private toastTimer: number | null = null;

  constructor(host: HTMLElement, options: MountPolishOptions) {
    this.host = host;
    this.embeddedInCity = Boolean(options.embeddedInCity);
    this.stage = options.stage ?? options.initialPayload?.stage ?? 'polish';
    if (this.stage === 'draft') {
      this.statusText = '初稿撰写整理工作台已就绪：对比多 Skill 候选初稿并融合编辑，完成后可编译本地初稿 PDF，或一键推入润色工作台。';
    }
    try {
      this.collapseDone = localStorage.getItem(COLLAPSE_DONE_STORAGE_KEY) === '1';
      const savedMode = localStorage.getItem(HIGHLIGHT_MODE_STORAGE_KEY);
      if (savedMode === 'keywords' || savedMode === 'detailed' || savedMode === 'off') {
        this.highlightMode = savedMode;
      }
      const savedDel = localStorage.getItem(DIFF_DEL_STORAGE_KEY);
      if (savedDel !== null) this.showDeletions = savedDel !== '0';
      const savedZh = localStorage.getItem(ZH_TRANS_STORAGE_KEY);
      if (savedZh !== null) this.showZhTranslation = savedZh !== '0';
    } catch {}
    if (this.embeddedInCity) {
      let saved: string | null = null;
      try { saved = localStorage.getItem('wnc-polish-city-theme'); } catch {}
      this.localTheme = saved === 'light' ? 'light' : 'dark';
    } else {
      this.localTheme = document.documentElement.dataset.panelTheme === 'light' ? 'light' : 'dark';
    }
    if (options.initialPayload) {
      this.hydrateDraft(options.initialPayload);
      this.render();
      void this.refreshLive(options.initialProjectId ?? options.initialPayload.project_id);
    } else {
      const loadingLabel = this.stage === 'draft' ? '正在加载 Manuscript 初稿撰写整理工作台…' : '正在加载 Manuscript 润色定稿工作台…';
      this.host.innerHTML = `<div class="pw-shell pw-embedded"><div class="pw-status-banner">${loadingLabel}</div></div>`;
      const queryProject = new URLSearchParams(location.search).get('project') ?? options.initialProjectId;
      void this.refreshLive(queryProject ?? undefined);
    }
  }

  private isDraft(): boolean {
    return this.stage === 'draft';
  }

  destroy() {
    this.destroyed = true;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl?.remove();
    this.toastEl = null;
    this.host.replaceChildren();
  }

  private currentTheme(): 'dark' | 'light' {
    return this.embeddedInCity
      ? this.localTheme
      : (document.documentElement.dataset.panelTheme === 'light' ? 'light' : 'dark');
  }

  private showTopNotice(message: string, tone: 'idle' | 'ok' | 'err' = 'ok', durationMs = 4500) {
    if (this.destroyed || typeof document === 'undefined') return;
    if (!this.toastEl || !this.toastEl.isConnected) {
      document.querySelectorAll('.pw-top-toast').forEach((el) => el.remove());
      const el = document.createElement('div');
      el.className = 'pw-top-toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.append(el);
      this.toastEl = el;
    }
    const el = this.toastEl;
    el.dataset.tone = tone;
    el.dataset.pwTheme = this.currentTheme();
    el.innerHTML = `<span class="pw-top-toast-msg">${escapeHtml(message)}</span><button type="button" class="pw-top-toast-close" aria-label="关闭提示">×</button>`;
    el.querySelector('.pw-top-toast-close')?.addEventListener('click', () => {
      el.classList.remove('is-visible');
    });
    el.classList.add('is-visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (durationMs > 0) {
      this.toastTimer = window.setTimeout(() => {
        el.classList.remove('is-visible');
      }, durationMs);
    }
  }

  private shortLabel(src: string): string {
    if (src === 'original') return this.isDraft() ? '写作提纲 / 基线' : '原文';
    if (KNOWN_SHORT_LABELS[src]) return KNOWN_SHORT_LABELS[src];
    const pack = this.payload?.variants[src];
    return pack?.skill_name?.split('(')[0]?.trim().slice(0, 14) || src;
  }

  private variantStyleKey(src: string, idx: number): string {
    if (src === 'original') return 'original';
    if (src === 'zh-academic-paraphraser' || src === 'anti-defensive-writing' || src === 'academic-humanizer') return src;
    const palette = [
      'zh-academic-paraphraser',
      'anti-defensive-writing',
      'academic-humanizer',
      'skill-teal',
      'skill-coral',
      'skill-indigo',
    ];
    return palette[idx % palette.length];
  }

  private allSources(): PolishSourceId[] {
    if (!this.payload) return ['original'];
    return ['original', ...this.payload.variant_order];
  }

  private isSlotCollapsed(slotId: string): boolean {
    if (this.collapsedOverrides.has(slotId)) return Boolean(this.collapsedOverrides.get(slotId));
    return this.collapseDone && this.draft[slotId]?.review_status === 'done';
  }

  private hydrateDraft(data: PolishWorkbenchPayload) {
    this.payload = data;
    this.diffCache.clear();
    this.draft = {};
    for (const s of data.slots) {
      const st = data.state[s.id];
      this.draft[s.id] = st
        ? {
            ...st,
            review_status: st.review_status === 'editing' || st.review_status === 'done' ? st.review_status : 'pending',
          }
        : {
            slot_id: s.id,
            selected_source: 'original',
            custom_edited: false,
            review_status: 'pending',
            final_tex: s.original_tex,
            updated_at: new Date().toISOString(),
          };
    }
    this.dirty = false;
    if (data.project_id && data.slots.length === 0 && this.openDrawer === 'none') {
      this.openDrawer = 'llm-api';
    }
  }

  private async refreshLive(projectId?: string) {
    try {
      const params = new URLSearchParams({ action: this.isDraft() ? 'report-draft' : 'report-polish', stage: this.stage });
      if (projectId) params.set('project', projectId);
      const url = `${API_URL}?${params.toString()}`;
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { error?: string };
        if (!this.payload && !this.destroyed) {
          this.host.innerHTML = `<div class="pw-shell pw-embedded"><div class="pw-status-banner" data-tone="err">${escapeHtml(err.error || (this.isDraft() ? '初稿整理工作台加载失败。' : '润色工作台加载失败。'))}</div></div>`;
        }
        return;
      }
      const fresh = (await resp.json()) as PolishWorkbenchPayload;
      if (this.destroyed) return;
      if (!this.dirty || fresh.project_id !== this.payload?.project_id) {
        this.activeSection = 'ALL';
        this.activeReviewFilter = 'ALL';
        this.onlyEdited = false;
        this.collapsedOverrides.clear();
        this.hydrateDraft(fresh);
        this.render();
      }
    } catch {
      if (!this.payload && !this.destroyed) {
        this.host.innerHTML = '<div class="pw-shell pw-embedded"><div class="pw-status-banner" data-tone="err">无法连接本地工作台接口，请确认本地预览服务已运行。</div></div>';
      }
    }
  }

  private async ensureCatalog() {
    if (this.catalog) return;
    try {
      const resp = await fetch(`${API_URL}?action=polish-catalog`, { cache: 'no-store' });
      if (!resp.ok) return;
      this.catalog = (await resp.json()) as PolishPlatformCatalog;
      if (!this.destroyed) this.render();
    } catch {}
  }

  private getSourceTex(slot: PolishSlotSource, src: PolishSourceId): string {
    if (src === 'original') return slot.original_tex;
    return this.payload?.variants[src]?.slots?.[slot.id]?.tex || slot.original_tex;
  }

  private selectSource(slot: PolishSlotSource, src: PolishSourceId) {
    const tex = this.getSourceTex(slot, src);
    this.draft[slot.id] = {
      slot_id: slot.id,
      selected_source: src,
      custom_edited: false,
      review_status: 'editing',
      final_tex: tex,
      updated_at: new Date().toISOString(),
    };
    this.collapsedOverrides.set(slot.id, false);
    this.dirty = true;
    this.render();
  }

  private setReviewStatus(slotId: string, nextStatus: PolishReviewStatus) {
    const st = this.draft[slotId];
    if (!st) return;
    st.review_status = nextStatus;
    st.updated_at = new Date().toISOString();
    this.dirty = true;
    if (nextStatus === 'done') {
      void this.confirmSlotDone(slotId);
      return;
    }
    if (nextStatus === 'editing') {
      this.collapsedOverrides.set(slotId, false);
      this.statusTone = 'idle';
      this.statusText = `段落 ${slotId} 已切回「正在处理」，编辑状态下点击卡片文本不会覆盖编辑框。`;
      this.showTopNotice(`段落 ${slotId} 已取消完成并切回「正在处理」`, 'idle', 3200);
    } else {
      this.collapsedOverrides.set(slotId, false);
      this.statusTone = 'idle';
      this.statusText = `段落 ${slotId} 已退回「待处理」，现在可直接点击任意变体卡片快速套用。`;
      this.showTopNotice(`段落 ${slotId} 已退回「待处理」`, 'idle', 3200);
    }
    this.render();
  }

  private async confirmSlotDone(slotId: string) {
    const st = this.draft[slotId];
    if (!st || this.busy) return;
    if (lintLatexSlot(st.final_tex).length > 0) {
      this.showTopNotice(`段落 ${slotId} 存在 LaTeX 语法提示，请修正后再确认完成。`, 'err', 4500);
      return;
    }
    st.review_status = 'done';
    st.updated_at = new Date().toISOString();
    this.collapsedOverrides.delete(slotId);
    this.dirty = true;
    const revInput = this.host.querySelector<HTMLInputElement>('#pw-rev-name')?.value.trim() ?? '';
    const revisionName = revInput || `确认完成 ${slotId}`;
    await this.postAction(
      { action: 'save-draft', slots: this.draft, revisionName, confirmSlotId: slotId },
      `正在确认段落 ${slotId} 并自动保存入库…`,
    );
  }

  private applyAll(src: PolishSourceId, scopeSection?: string) {
    if (!this.payload) return;
    if (src !== 'original' && !this.payload.variants[src]?.available) {
      this.statusTone = 'err';
      this.statusText = `「${this.shortLabel(src)}」尚无外部大模型写入数据，暂不可一键应用。`;
      this.render();
      return;
    }
    const targetSlots = scopeSection && scopeSection !== 'ALL'
      ? this.payload.slots.filter((s) => s.section === scopeSection)
      : this.payload.slots;
    const scopeName = scopeSection && scopeSection !== 'ALL' ? `章节「${scopeSection}」共 ${targetSlots.length} 段` : `全部 ${targetSlots.length} 段`;
    const hasProgress = targetSlots.some((s) => this.draft[s.id]?.custom_edited || this.draft[s.id]?.review_status !== 'pending');
    if (hasProgress && !window.confirm(`当前存在已编辑或已确认的段落，确定将${scopeName}重置为「${this.shortLabel(src)}」并设为「正在处理」吗？`)) {
      return;
    }
    for (const s of targetSlots) {
      this.draft[s.id] = {
        slot_id: s.id,
        selected_source: src,
        custom_edited: false,
        review_status: 'editing',
        final_tex: this.getSourceTex(s, src),
        updated_at: new Date().toISOString(),
      };
      this.collapsedOverrides.delete(s.id);
    }
    this.dirty = true;
    this.statusTone = 'ok';
    this.statusText = `已将${scopeName}切换为「${this.shortLabel(src)}」（状态：正在处理，尚未保存入库）。`;
    this.render();
  }

  private updateLiveCounters() {
    if (!this.payload) return;
    let pending = 0;
    let editing = 0;
    let done = 0;
    let customNow = 0;
    for (const s of this.payload.slots) {
      const st = this.draft[s.id];
      if (!st) continue;
      if (st.review_status === 'done') done++;
      else if (st.review_status === 'editing') editing++;
      else pending++;
      if (st.custom_edited) customNow++;
    }
    const setTxt = (sel: string, txt: string) => {
      const el = this.host.querySelector<HTMLElement>(sel);
      if (el) el.textContent = txt;
    };
    setTxt('#pw-stat-done', String(done));
    setTxt('#pw-stat-editing', String(editing));
    setTxt('#pw-stat-pending', String(pending));
    setTxt('#pw-pill-done', `已完成 (${done})`);
    setTxt('#pw-pill-editing', `正在处理 (${editing})`);
    setTxt('#pw-pill-pending', `待处理 (${pending})`);
    setTxt('#pw-only-edited', `仅看自定义编辑 (${customNow})`);
    setTxt('#pw-custom-count', String(customNow));
    const saveBtn = this.host.querySelector<HTMLButtonElement>('#pw-save-btn');
    if (saveBtn && this.dirty && !saveBtn.textContent?.includes('*')) {
      saveBtn.textContent = '保存入库（SQLite + .tex） *';
    }
  }

  private async postAction(body: Record<string, unknown>, busyLabel: string) {
    if (this.busy) return;
    const confirmSlotId = typeof body.confirmSlotId === 'string' ? body.confirmSlotId : '';
    const requestBody = { ...body };
    delete requestBody.confirmSlotId;
    this.busy = true;
    this.statusTone = 'idle';
    this.statusText = busyLabel;
    this.showTopNotice(busyLabel, 'idle', 0);
    this.render();
    try {
      const resp = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: this.payload?.project_id, ...requestBody }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        log?: string;
        revisionId?: number;
        syncedCount?: number;
        slotCount?: number;
        skillId?: string;
        ingestedSlots?: number;
        payload?: PolishWorkbenchPayload;
      };
      if (this.destroyed) return;
      if (body.action === 'promote-to-polish') {
        if (!resp.ok || data.ok === false) {
          this.statusTone = 'err';
          this.statusText = data.error || '推入润色工作台失败。';
          this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
        } else {
          const promotedId = data.payload?.project_id ?? '';
          this.promotedPolishId = promotedId;
          this.statusTone = 'ok';
          this.statusText = `已将当前初稿定本推入润色工作台（新建润色项目：${data.payload?.title ?? promotedId}），可点击顶部「前往润色工作台 →」继续多 Skill 润色。`;
          this.showTopNotice(`✓ 已推入润色工作台：${promotedId}`, 'ok', 6000);
        }
        return;
      }
      if (data.payload) this.hydrateDraft(data.payload);
      if (data.log) this.lastCompileLog = data.log;
      if (!resp.ok || data.ok === false) {
        this.statusTone = 'err';
        this.statusText = data.error || '操作失败，请检查提示或编译日志。';
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
      } else if (body.action === 'create-project') {
        this.openDrawer = 'llm-api';
        this.statusTone = 'ok';
        this.statusText = this.isDraft()
          ? `已创建初稿整理项目「${this.payload?.title}」，现在可挂载项目/面板并等待外部写作 Skill 导入大纲槽位与多版候选初稿 JSON。`
          : `已创建稿件槽位项目「${this.payload?.title}」，现在可挂载项目/面板并等待外部大模型任务导入槽位与润色 JSON。`;
        this.showTopNotice(`✓ 已创建项目「${this.payload?.title}」`, 'ok', 4200);
      } else if (body.action === 'update-attachments') {
        this.statusTone = 'ok';
        this.statusText = `已更新项目挂载关联（当前挂载 ${this.payload?.attachments.length ?? 0} 项）。`;
        this.showTopNotice(`✓ ${this.statusText}`, 'ok', 3600);
      } else if (body.action === 'ingest-slots') {
        this.openDrawer = 'none';
        this.statusTone = 'ok';
        this.statusText = this.isDraft()
          ? `已接入 ${data.slotCount ?? 0} 个初稿段落槽位，可继续导入多个写作 Skill 候选初稿变体。`
          : `已接入 ${data.slotCount ?? 0} 个原文段落槽位，可继续导入多个大模型 Skill 润色变体。`;
        this.showTopNotice(`✓ ${this.statusText}`, 'ok', 4200);
      } else if (body.action === 'ingest-variant') {
        this.openDrawer = 'none';
        this.statusTone = 'ok';
        this.statusText = this.isDraft()
          ? `已接入外部写作 Skill 候选初稿「${data.skillId}」（覆盖 ${data.ingestedSlots ?? 0} 段），已同步加入对比列。`
          : `已接入外部大模型润色变体「${data.skillId}」（覆盖 ${data.ingestedSlots ?? 0} 段），已同步加入对比列。`;
        this.showTopNotice(`✓ ${this.statusText}`, 'ok', 4200);
      } else if (body.action === 'ingest-annotations') {
        this.openDrawer = 'none';
        this.highlightMode = 'keywords';
        try { localStorage.setItem(HIGHLIGHT_MODE_STORAGE_KEY, 'keywords'); } catch {}
        this.statusTone = 'ok';
        this.statusText = `已接入大模型关键字综合建议标注（覆盖 ${(data as { annotatedSlots?: number }).annotatedSlots ?? 0} 段），已自动切至「关键字建议」模式。`;
        this.showTopNotice(`✓ ${this.statusText}`, 'ok', 4500);
      } else if (body.action === 'save-draft') {
        this.statusTone = 'ok';
        this.statusText = confirmSlotId
          ? `段落 ${confirmSlotId} 已确认完成并自动保存入库（版本 #${data.revisionId ?? '—'} · SQLite + .tex 已同步）。`
          : `已保存入 SQLite 版本库（版本 #${data.revisionId ?? '—'}），包含各段处理状态与定稿正文，已同步更新本地 .tex（零大模型）。`;
        this.showTopNotice(
          confirmSlotId
            ? `✓ 段落 ${confirmSlotId} 已确认完成并自动保存（快照 #${data.revisionId ?? '—'} · SQLite + .tex）`
            : `✓ 已保存入库（快照 #${data.revisionId ?? '—'} · SQLite + .tex）`,
          'ok',
          4500,
        );
      } else if (body.action === 'compile-pdf') {
        this.statusTone = 'ok';
        this.statusText = `零大模型本地 XeLaTeX 编译成功！定稿 PDF（${this.payload?.output_pdf_size_kb ?? 0} KB）与 .tex 均已刷新。`;
        this.showTopNotice(`✓ 本地 PDF 编译成功（${this.payload?.output_pdf_size_kb ?? 0} KB）`, 'ok', 5000);
      } else if (body.action === 'restore-revision') {
        this.statusTone = 'ok';
        this.statusText = `已从 SQLite 恢复历史版本 #${body.revisionId} 并重建本地定稿 .tex。`;
        this.showTopNotice(`✓ 已恢复历史版本 #${body.revisionId}`, 'ok', 4200);
      } else if (body.action === 'sync-from-tex') {
        this.statusTone = 'ok';
        this.statusText = `已从本地定稿 .tex 反向同步完成（检出 ${data.syncedCount ?? 0} 处本地手动修改并写入 SQLite）。`;
        this.showTopNotice(`✓ 已从本地 .tex 同步（检出 ${data.syncedCount ?? 0} 处改动）`, 'ok', 4200);
      }
    } catch (err) {
      if (this.destroyed) return;
      this.statusTone = 'err';
      this.statusText = `请求失败：${err instanceof Error ? err.message : String(err)}`;
      this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
    } finally {
      if (!this.destroyed) {
        this.busy = false;
        this.render();
      }
    }
  }

  private renderDrawer(): string {
    if (!this.payload || this.openDrawer === 'none') return '';
    const isDraft = this.isDraft();
    const hasProject = Boolean(this.payload.project_id);

    if (this.openDrawer === 'new-project') {
      return `
        <section class="pw-drawer">
          <div class="pw-drawer-head">
            <strong>${isDraft ? '新建初稿整理项目（预留多 Skill 候选初稿槽位与零模型本地编译接口）' : '新建润色定稿项目（预留零模型槽位与大模型输入接口）'}</strong>
            <button type="button" class="pw-btn" data-close-drawer>收起</button>
          </div>
          <form id="pw-new-project-form" class="pw-form-grid">
            <label>${isDraft ? '初稿项目标题 *' : '稿件标题 *'}<input name="title" class="pw-input" required maxlength="120" placeholder="${isDraft ? '如：DyIM-CHRL IEEE Transactions 英文初稿整理' : '如：IEEE ToG 初稿润色与定稿'}" /></label>
            <label>项目 ID（可选，自动生成）<input name="id" class="pw-input" maxlength="64" pattern="[a-z0-9][a-z0-9_\\-]{1,63}" placeholder="${isDraft ? '如：dyim-ieee-draft-v1' : '如：ieee-tog-draft-v1'}" /></label>
            <label>本地稿件目录（可选绝对路径，留空自动创建于 local-content）<input name="report_dir" class="pw-input" placeholder="如：E:\\Binich\\...\\paper_v2" /></label>
            <label>${isDraft ? '初稿输出 .tex 文件名（可选）' : '定稿 .tex 文件名（可选）'}<input name="final_tex_name" class="pw-input" placeholder="${isDraft ? '如：manuscript_draft.tex' : '如：manuscript_final.tex'}" /></label>
            <label style="grid-column:1/-1;">项目说明<input name="description" class="pw-input" maxlength="400" placeholder="${isDraft ? '说明论文目标期刊/章节范围与拟对比的写作 Skill（如 research-paper-writing / ml-paper-writing / sciwrite）' : '说明目标期刊/汇报场合与拟接入的润色 Skill 列表'}" /></label>
            <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center;">
              <button type="submit" class="pw-btn pw-btn-primary" ${this.busy ? 'disabled' : ''}>${isDraft ? '创建并切换至初稿项目' : '创建并切换至新项目'}</button>
              <span class="pw-muted-note">${isDraft ? '创建后可挂载平台 Git / 实验 Panel / 调研会话，再由多写作 Skill 并行写入大纲槽位与候选初稿 JSON。' : '创建后可挂载平台已有 Git 项目 / 实验 Panel，再由外部大模型任务写入槽位与润色 JSON。'}</span>
            </div>
          </form>
        </section>`;
    }

    if (this.openDrawer === 'mount') {
      const repos = this.catalog?.projects ?? [];
      const convs = this.catalog?.conversations ?? [];
      const panelOptions = repos.flatMap((p) =>
        p.panels.map((pn) => ({ repo: p.repository, repoTitle: p.title, id: pn.id, title: pn.title })),
      );
      return `
        <section class="pw-drawer">
          <div class="pw-drawer-head">
            <strong>挂载平台资源（已有项目 · Git 仓库 · 实验 Panel · Agent 会话）</strong>
            <button type="button" class="pw-btn" data-close-drawer>收起</button>
          </div>
          <div class="pw-mount-list">
            ${this.payload.attachments.length
              ? this.payload.attachments.map((att) => `
                <div class="pw-mount-item">
                  <span><span class="pw-badge">${attachmentKindLabel(att.kind)}</span> <strong>${escapeHtml(att.label)}</strong>${att.note ? ` <span class="pw-muted-note">— ${escapeHtml(att.note)}</span>` : ''}</span>
                  <button type="button" class="pw-btn" data-remove-att="${escapeHtml(att.id)}">移除</button>
                </div>`).join('')
              : '<p class="pw-muted-note">尚未挂载任何平台资源，请从下方选择已有项目、实验 Panel 或 Agent 会话进行挂载。</p>'}
          </div>
          <form id="pw-mount-form" class="pw-form-grid">
            <label>挂载类型
              <select name="kind" id="pw-mount-kind" class="pw-select">
                <option value="repository">Git 仓库 / 实验项目</option>
                <option value="panel">实验管理 Panel</option>
                <option value="conversation">Agent 会话（Codex / Antigravity）</option>
                <option value="link">自定义链接 / 路径</option>
              </select>
            </label>
            <label data-mount-field="repository">选择平台已有项目 / Git
              <select name="repository" class="pw-select">
                ${repos.length
                  ? repos.map((r) => `<option value="${escapeHtml(r.repository)}">${escapeHtml(r.title)} (${escapeHtml(r.repository)})</option>`).join('')
                  : '<option value="">正在读取平台项目目录…</option>'}
              </select>
            </label>
            <label data-mount-field="panel" hidden>选择已有实验 Panel
              <select name="panel" class="pw-select">
                ${panelOptions.length
                  ? panelOptions.map((p) => `<option value="${escapeHtml(p.repo)}|${escapeHtml(p.id)}|${escapeHtml(p.title)}">${escapeHtml(p.title)} (${escapeHtml(p.repoTitle)})</option>`).join('')
                  : '<option value="">暂无可挂载实验 Panel</option>'}
              </select>
            </label>
            <label data-mount-field="conversation" hidden>选择外部大模型任务会话
              <select name="conversation" class="pw-select">
                ${convs.length
                  ? convs.slice(0, 60).map((c) => `<option value="${escapeHtml(c.provider ?? 'codex')}|${escapeHtml(c.id)}|${escapeHtml(c.title)}">[${agentLabel(c.provider ?? 'codex')}] ${escapeHtml(c.title)}</option>`).join('')
                  : '<option value="">暂无已索引会话</option>'}
              </select>
            </label>
            <label data-mount-field="link" hidden>自定义标签<input name="custom_label" class="pw-input" placeholder="如：审稿意见 PDF / 路线图" /></label>
            <label data-mount-field="link" hidden>URL 或白夜城路由<input name="custom_href" class="pw-input" placeholder="如：/#manuscript/planning/roadmaps" /></label>
            <label>备注说明（可选）<input name="note" class="pw-input" maxlength="200" placeholder="说明该挂载资源对当前稿件的支撑关系" /></label>
            <div style="display:flex;align-items:end;">
              <button type="submit" class="pw-btn pw-btn-primary" ${this.busy ? 'disabled' : ''}>+ 添加挂载</button>
            </div>
          </form>
        </section>`;
    }

    const promptText = buildLlmTaskPrompt(this.payload);
    const sampleVariantJson = JSON.stringify(isDraft ? {
      skill_id: 'research-paper-writing',
      skill_name: '彭思达写作 · 结构与贡献合一',
      summary: '由外部写作 Skill 产出的逐段候选初稿',
      provider: 'antigravity',
      slots: {
        [this.payload.slots[0]?.id || 'P01']: {
          tex: '替换为该写作 Skill 产出的单段初稿 LaTeX 正文…',
          note: '简述本段叙事结构与优势',
          zh: '可选：英文初稿对应的中文对照翻译',
        },
      },
    } : {
      skill_id: 'custom-polish-v1',
      skill_name: '外部大模型润色示例',
      summary: '由外部 Codex / Antigravity 任务产出的逐段润色结果',
      provider: 'codex',
      slots: {
        [this.payload.slots[0]?.id || 'P01']: {
          tex: '替换为润色后的单段 LaTeX 正文…',
          note: '简述本段改写意图',
        },
      },
    }, null, 2);
    const sampleSlotsJson = JSON.stringify({
      title: this.payload.title || (isDraft ? '论文初稿标题' : '稿件标题'),
      slots: [
        {
          id: 'P01',
          section: isDraft ? 'Abstract' : '1. 引言',
          label: isDraft ? '摘要（150–200词）' : '研究背景与问题',
          original_tex: isDraft ? '在此填入本段写作要点、数据约束或基线草稿…' : '在此填入原文段落 LaTeX 内容…',
        },
      ],
    }, null, 2);
    const sampleAnnotationsJson = JSON.stringify({
      generated_by: isDraft ? 'antigravity' : 'codex',
      slots: {
        [this.payload.slots[0]?.id || 'P01']: {
          advice: isDraft
            ? '综合建议：以 research-paper-writing 的贡献框架为主干，吸收 sciwrite 的精炼句式。'
            : '综合建议：以学术自然度为主干，保留去防御叙事中的核心论断。',
          highlights: isDraft
            ? {
                original: [{ phrase: '基线缺口词', kind: 'issue', reason: '篇幅偏长或缺少对比锚点' }],
                'research-paper-writing': [{ phrase: '贡献凝练词', kind: 'term', reason: '模块与技术优势合一' }],
              }
            : {
                original: [{ phrase: '原文待优化词', kind: 'issue', reason: '表述偏泛，可更具体' }],
                'academic-humanizer': [{ phrase: '精准替换词', kind: 'term', reason: '去除空泛修饰' }],
              },
        },
      },
    }, null, 2);
    const ingestSample = this.ingestMode === 'variant'
      ? sampleVariantJson
      : this.ingestMode === 'slots'
        ? sampleSlotsJson
        : sampleAnnotationsJson;
    const ingestHint = !hasProject
      ? '请先点击上方「+ 新建初稿」创建项目，或由外部大模型直接调用 action="create-project" (stage: "draft")。'
      : this.ingestMode === 'variant'
        ? (isDraft ? '导入后自动注册为新的候选初稿对比列，支持任意写作 skill_id。' : '导入后自动注册为新的对比卡片列，支持任意自定义 skill_id。')
        : this.ingestMode === 'slots'
          ? (isDraft ? '导入写作提纲 / 基线槽位后，即可分发给多个论文写作 Skill 并行起草对比。' : '导入原文槽位后即可分发给多个润色 Skill 并开始对比。')
          : '导入后即可在顶部栏切换至「关键字建议」模式查看无删除线的精炼高亮与综合建议。';

    return `
      <section class="pw-drawer">
        <div class="pw-drawer-head">
          <strong>${isDraft ? '外部论文写作 Skill 对接接口（与润色工作台同一 JSON 规范，平台不直接调用大模型）' : '外部大模型任务对接接口（平台不直接调用大模型，专注接收、对比、精修与零模型编译）'}</strong>
          <button type="button" class="pw-btn" data-close-drawer>收起</button>
        </div>
        <div class="pw-api-grid">
          <div class="pw-api-card">
            <div class="pw-editor-label">
              <span>1) 发给外部大模型（Antigravity / Codex）的标准${isDraft ? '初稿撰写' : '润色'}提示词</span>
              <button type="button" class="pw-btn" id="pw-copy-prompt">复制提示词</button>
            </div>
            <pre class="pw-code-box" id="pw-llm-prompt">${escapeHtml(promptText)}</pre>
            <p class="pw-muted-note">
              本地文件接口：<code>${escapeHtml(this.payload.workbench_dir)}\\variants\\&lt;skill_id&gt;.json</code> ｜ <code>annotations.json</code> ｜
              HTTP：<code>create-project(stage="${this.stage}")</code> / <code>ingest-slots</code> / <code>ingest-variant</code> / <code>ingest-annotations</code>
            </p>
          </div>
          <div class="pw-api-card">
            <div class="pw-editor-label">
              <span>2) 手动导入大模型产出的 JSON（文件或粘贴）</span>
              <span style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="pw-pill" data-ingest-mode="variant" aria-pressed="${String(this.ingestMode === 'variant')}">${isDraft ? '导入候选初稿' : '导入润色变体'}</button>
                <button type="button" class="pw-pill" data-ingest-mode="annotations" aria-pressed="${String(this.ingestMode === 'annotations')}">导入关键字标注</button>
                <button type="button" class="pw-pill" data-ingest-mode="slots" aria-pressed="${String(this.ingestMode === 'slots')}">${isDraft ? '导入提纲/基线槽位' : '导入原文槽位'}</button>
              </span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <input type="file" id="pw-json-file" accept=".json,application/json" class="pw-input" style="flex:1;min-width:180px;" />
              <button type="button" class="pw-btn" id="pw-fill-sample">填入模板示例</button>
            </div>
            <textarea id="pw-ingest-json" class="pw-textarea" spellcheck="false" style="min-height:130px;" placeholder="${escapeHtml(ingestSample)}"></textarea>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span class="pw-muted-note">${ingestHint}</span>
              <button type="button" class="pw-btn pw-btn-primary" id="pw-ingest-submit" ${this.busy || !hasProject ? 'disabled' : ''}>导入至当前项目</button>
            </div>
          </div>
        </div>
      </section>`;
  }

  private render() {
    if (!this.payload) return;
    const payload = this.payload;
    const sources = this.allSources();
    const sections = ['ALL', ...new Set(payload.slots.map((s) => s.section))];
    const counts = new Map<string, number>(sources.map((s) => [s, 0]));
    let customCount = 0;
    let lintErrors = 0;
    let pendingCount = 0;
    let editingCount = 0;
    let doneCount = 0;
    for (const s of payload.slots) {
      const st = this.draft[s.id];
      if (!st) continue;
      counts.set(st.selected_source, (counts.get(st.selected_source) ?? 0) + 1);
      if (st.custom_edited) customCount++;
      if (lintLatexSlot(st.final_tex).length > 0) lintErrors++;
      if (st.review_status === 'done') doneCount++;
      else if (st.review_status === 'editing') editingCount++;
      else pendingCount++;
    }

    const visibleSlots = payload.slots.filter((s) => {
      const st = this.draft[s.id];
      if (this.activeSection !== 'ALL' && s.section !== this.activeSection) return false;
      if (this.activeReviewFilter !== 'ALL' && st?.review_status !== this.activeReviewFilter) return false;
      if (this.onlyEdited && !st?.custom_edited) return false;
      return true;
    });

    const revNameInput = this.host.querySelector<HTMLInputElement>('#pw-rev-name');
    const savedRevName = revNameInput?.value ?? '';
    const revSelect = this.host.querySelector<HTMLSelectElement>('#pw-rev-select');
    const savedRevSel = revSelect?.value ?? '';
    const scrollEl = this.host.closest<HTMLElement>('.interior-content');
    const savedScrollTop = scrollEl ? scrollEl.scrollTop : window.scrollY;

    const theme = this.currentTheme();
    const isDraft = this.isDraft();
    const hasProject = Boolean(payload.project_id);
    const standaloneBase = isDraft ? '/experiment-panels/manuscript-draft-workbench/' : '/experiment-panels/report-polish-workbench/';
    const standaloneHref = hasProject
      ? `${standaloneBase}?project=${encodeURIComponent(payload.project_id)}`
      : standaloneBase;
    const peerScene = isDraft ? polishWorkbenchScene : draftWorkbenchScene;
    const peerLabel = isDraft ? '润色工作台' : '初稿工作台';
    const currentScene = isDraft ? draftWorkbenchScene : polishWorkbenchScene;
    const promotedHref = this.promotedPolishId
      ? (this.embeddedInCity
          ? `/${sceneHash(polishWorkbenchScene)}`
          : `/experiment-panels/report-polish-workbench/?project=${encodeURIComponent(this.promotedPolishId)}`)
      : '';
    const colsCount = Math.max(2, Math.min(4, sources.length));

    const sectionList = [...new Set(payload.slots.map((s) => s.section))];
    const sectionProgress = new Map<string, { total: number; done: number; editing: number }>();
    for (const s of payload.slots) {
      const cur = sectionProgress.get(s.section) ?? { total: 0, done: 0, editing: 0 };
      cur.total++;
      const st = this.draft[s.id];
      if (st?.review_status === 'done') cur.done++;
      else if (st?.review_status === 'editing') cur.editing++;
      sectionProgress.set(s.section, cur);
    }
    const activeSecIdx = this.activeSection === 'ALL' ? -1 : sectionList.indexOf(this.activeSection);
    const prevSec = activeSecIdx > 0 ? sectionList[activeSecIdx - 1] : null;
    const nextSec = activeSecIdx >= 0 && activeSecIdx < sectionList.length - 1 ? sectionList[activeSecIdx + 1] : null;
    const activeSecStats = this.activeSection !== 'ALL' ? sectionProgress.get(this.activeSection) : null;

    const annotatedCount = payload.annotations
      ? payload.slots.filter((s) => Boolean(payload.annotations?.slots[s.id])).length
      : 0;
    const hasZhTranslations = payload.slots.some((s) => Boolean(s.original_zh?.trim()))
      || Object.values(payload.variants).some((v) => Object.values(v.slots).some((sv) => Boolean(sv.zh?.trim())));

    this.host.innerHTML = `
      <div class="pw-shell ${this.embeddedInCity ? 'pw-embedded' : 'pw-standalone'}${this.highlightMode === 'off' ? ' pw-diff-off' : ''}${this.showDeletions ? '' : ' pw-hide-del'}" data-pw-theme="${theme}" data-hl-mode="${this.highlightMode}" data-pw-stage="${this.stage}">
        <header class="pw-topbar">
          <div class="pw-topbar-inner">
            <div class="pw-row">
              <div class="pw-project-bar">
                <span class="pw-stage-pill" data-stage="${this.stage}">${isDraft ? '初稿整理' : '润色定稿'}</span>
                <select id="pw-project-select" class="pw-select pw-project-select" aria-label="${isDraft ? '选择初稿整理项目' : '选择稿件润色项目'}">
                  ${payload.projects.length
                    ? payload.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === payload.project_id ? 'selected' : ''}>${escapeHtml(p.title)} (${p.slot_count} 段 · ${p.variant_count} ${isDraft ? '候选初稿' : '润色版'})</option>`).join('')
                    : `<option value="">${isDraft ? '尚无初稿项目（点击右侧「+ 新建初稿」）' : '尚无润色项目'}</option>`}
                </select>
                <button type="button" class="pw-btn" data-toggle-drawer="new-project" aria-pressed="${String(this.openDrawer === 'new-project')}">${isDraft ? '+ 新建初稿' : '+ 新建稿件'}</button>
                <button type="button" class="pw-btn" data-toggle-drawer="mount" aria-pressed="${String(this.openDrawer === 'mount')}" ${hasProject ? '' : 'disabled'}>挂载 (${payload.attachments.length})</button>
                <button type="button" class="pw-btn" data-toggle-drawer="llm-api" aria-pressed="${String(this.openDrawer === 'llm-api')}">大模型接口</button>
              </div>

              <div class="pw-actions">
                <span class="pw-progress-chips" aria-label="${isDraft ? '初稿整理完成统计' : '校稿完成统计'}">
                  <span class="pw-review-chip" data-status="done">✓ 已完成 <strong id="pw-stat-done">${doneCount}</strong></span>
                  <span class="pw-review-chip" data-status="editing">● 正在处理 <strong id="pw-stat-editing">${editingCount}</strong></span>
                  <span class="pw-review-chip" data-status="pending">○ 待处理 <strong id="pw-stat-pending">${pendingCount}</strong></span>
                </span>
                ${this.embeddedInCity
                  ? `<a class="pw-btn" href="/${sceneHash(roadmapScene)}">路线图</a>
                     <a class="pw-btn" href="/${sceneHash(peerScene)}">${peerLabel}</a>
                     <a class="pw-btn" href="/experiment-panels/">实验面板</a>
                     <a class="pw-btn" href="${standaloneHref}" target="_blank" rel="noopener">独立宽屏 ↗</a>`
                  : `<a class="pw-btn" href="/${sceneHash(currentScene)}">← Manuscript</a>
                     <a class="pw-btn" href="/${sceneHash(peerScene)}">${peerLabel}</a>
                     <a class="pw-btn" href="/experiment-panels/">实验面板</a>
                     <a class="pw-btn" href="/${sceneHash(panelScene)}">Laboratory</a>
                     <a class="pw-btn" href="/">白夜城</a>`}
                <button type="button" class="pw-btn" id="pw-theme-toggle">${theme === 'dark' ? '浅色校稿' : '深色'}</button>
              </div>
            </div>

            <div class="pw-row">
              <div class="pw-actions">
                <input type="text" id="pw-rev-name" class="pw-input" placeholder="版本备注（可选）" value="${escapeHtml(savedRevName)}" style="width:170px;" />
                <button type="button" class="pw-btn pw-btn-save" id="pw-save-btn" ${this.busy || !hasProject || !payload.slots.length ? 'disabled' : ''}>保存入库（SQLite + .tex）${this.dirty ? ' *' : ''}</button>
                <button type="button" class="pw-btn pw-btn-primary" id="pw-compile-btn" ${this.busy || !hasProject || !payload.slots.length || lintErrors > 0 ? 'disabled' : ''}>${isDraft ? '生成初稿 .tex 并编译 PDF' : '生成 .tex 并编译本地 PDF'}</button>
                <button type="button" class="pw-btn" id="pw-sync-btn" ${this.busy || !hasProject || !payload.slots.length ? 'disabled' : ''} title="若你在本地 TeXstudio / VS Code 编辑了输出 .tex 的 SLOT 区间，点此反向同步入库">从本地 .tex 同步</button>
                ${isDraft ? `<button type="button" class="pw-btn pw-btn-promote" id="pw-promote-btn" ${this.busy || !hasProject || !payload.slots.length || lintErrors > 0 ? 'disabled' : ''} title="将当前各段初稿定本推进至「润色定稿工作台」作为新润色项目的基准原文">推入润色工作台 →</button>` : ''}
                ${promotedHref ? `<a class="pw-btn pw-btn-ok" href="${promotedHref}">前往润色工作台 ↗</a>` : ''}
                ${hasProject && payload.output_tex_url ? `<a class="pw-btn" href="${payload.output_tex_url}" target="_blank" rel="noopener">下载 .tex ↓</a>` : ''}
                ${hasProject && payload.output_pdf_exists
                  ? `<a class="pw-btn pw-btn-ok" href="${payload.output_pdf_url}&t=${Date.now()}" target="_blank" rel="noopener">${isDraft ? '初稿 PDF' : '定稿 PDF'} (${payload.output_pdf_size_kb} KB) ↗</a>`
                  : ''}
              </div>

              <div class="pw-actions">
                <div class="pw-hl-switch" id="pw-hl-mode-group" role="group" aria-label="高亮标注模式切换">
                  <span class="pw-hl-label">标注</span>
                  <button type="button" class="pw-hl-seg" data-hl-mode="keywords" aria-pressed="${String(this.highlightMode === 'keywords')}" title="大模型综合建议模式：不显示删除线，仅以不同颜色高亮原文与各版本中的关键短语，附带段落综合建议">关键字建议</button>
                  <button type="button" class="pw-hl-seg" data-hl-mode="detailed" aria-pressed="${String(this.highlightMode === 'detailed')}" title="详细校对模式：高亮 + 删除线，逐字比对增删改与整句重构">详细校对</button>
                  <button type="button" class="pw-hl-seg" data-hl-mode="off" aria-pressed="${String(this.highlightMode === 'off')}" title="关闭全部高亮，纯净阅读">关</button>
                </div>
                ${hasZhTranslations ? `
                <label class="pw-collapse-switch" title="在英文原文与各英文润色版本下方同步展示中文对照翻译">
                  <input type="checkbox" id="pw-zh-toggle" ${this.showZhTranslation ? 'checked' : ''} />
                  <span>中文对照</span>
                </label>` : ''}
                <label class="pw-collapse-switch" title="独立开关：开启后所有已确认完成的绿色段落自动收起为单行摘要，关闭后全部展开">
                  <input type="checkbox" id="pw-collapse-done-switch" ${this.collapseDone ? 'checked' : ''} />
                  <span>收起已完成</span>
                </label>
                <select id="pw-rev-select" class="pw-select" aria-label="SQLite 历史版本" style="max-width:240px;">
                  ${payload.revisions.length
                    ? payload.revisions.map((r) => `<option value="${r.id}" ${String(r.id) === savedRevSel ? 'selected' : ''}>#${r.id} ${escapeHtml(r.name)} (${escapeHtml(r.summary)})</option>`).join('')
                    : '<option value="">尚无历史入库快照</option>'}
                </select>
                <button type="button" class="pw-btn" id="pw-restore-btn" ${this.busy || !payload.revisions.length ? 'disabled' : ''}>恢复</button>
              </div>
            </div>
          </div>
        </header>

        <main class="pw-main">
          ${(payload.description || payload.attachments.length) ? `
            <div class="pw-context-strip">
              ${payload.description ? `<p class="pw-sub">${escapeHtml(payload.description)}</p>` : ''}
              ${payload.attachments.length ? `
                <div class="pw-attachments-bar" aria-label="已挂载平台资源">
                  <span class="pw-att-caption">已挂载：</span>
                  ${payload.attachments.map((att) => {
                    const href = attachmentHref(att);
                    const isExternal = /^https?:\/\//i.test(href) || href.startsWith('/experiment-panels/') || href.startsWith('codex://') || href.startsWith('antigravity://');
                    return `<a class="pw-att-chip" data-kind="${att.kind}" href="${escapeHtml(href)}" ${isExternal ? 'target="_blank" rel="noopener"' : ''} title="${escapeHtml(att.note || att.label)}">
                      <span>${attachmentKindLabel(att.kind)}</span>
                      <strong>${escapeHtml(att.label)}</strong>
                    </a>`;
                  }).join('')}
                </div>` : ''}
            </div>` : ''}

          ${this.renderDrawer()}

          <div class="pw-status-banner" data-tone="${this.statusTone}">
            <span>${escapeHtml(this.statusText)}${lintErrors > 0 ? ` ｜ 存在 ${lintErrors} 处 LaTeX 语法待修正，修正后可编译。` : ''}</span>
            <span style="font-size:11.5px;opacity:.85;">零大模型本地编译：<code>python workbench/compile_report.py</code></span>
          </div>

          ${payload.slots.length ? `
            <section class="pw-stats-bar">
              <div class="pw-pills" id="pw-section-pills" aria-label="分章节导航">
                ${sections.map((sec) => {
                  if (sec === 'ALL') {
                    return `<button type="button" class="pw-pill" data-sec="ALL" aria-pressed="${String(this.activeSection === 'ALL')}">全部章节 (${doneCount}/${payload.slots.length})</button>`;
                  }
                  const sp = sectionProgress.get(sec) ?? { total: 0, done: 0, editing: 0 };
                  const secDone = sp.total > 0 && sp.done === sp.total;
                  return `<button type="button" class="pw-pill ${secDone ? 'pw-pill-sec-done' : ''}" data-sec="${escapeHtml(sec)}" aria-pressed="${String(this.activeSection === sec)}">${secDone ? '✓ ' : ''}${escapeHtml(sec)} <span class="pw-sec-count">${sp.done}/${sp.total}</span></button>`;
                }).join('')}
              </div>
              ${this.activeSection !== 'ALL' && activeSecStats ? `
                <div class="pw-chapter-bar">
                  <div class="pw-chapter-info">
                    <strong>当前章节：${escapeHtml(this.activeSection)}</strong>
                    <span class="pw-chapter-meta">已完成 ${activeSecStats.done}/${activeSecStats.total} 段${activeSecStats.editing ? ` · 处理中 ${activeSecStats.editing}` : ''}</span>
                  </div>
                  <div class="pw-actions">
                    <button type="button" class="pw-btn pw-btn-xs" data-jump-sec="${escapeHtml(prevSec ?? '')}" ${prevSec ? '' : 'disabled'}>← 上一章</button>
                    <button type="button" class="pw-btn pw-btn-xs" data-jump-sec="${escapeHtml(nextSec ?? '')}" ${nextSec ? '' : 'disabled'}>下一章 →</button>
                    <button type="button" class="pw-btn pw-btn-xs" data-jump-sec="ALL">查看全部章节</button>
                  </div>
                </div>` : ''}
              <div class="pw-pills" id="pw-review-pills">
                <button type="button" class="pw-pill" data-review-filter="ALL" aria-pressed="${String(this.activeReviewFilter === 'ALL')}">全部状态</button>
                <button type="button" class="pw-pill" data-review-filter="pending" data-status="pending" id="pw-pill-pending" aria-pressed="${String(this.activeReviewFilter === 'pending')}">待处理 (${pendingCount})</button>
                <button type="button" class="pw-pill" data-review-filter="editing" data-status="editing" id="pw-pill-editing" aria-pressed="${String(this.activeReviewFilter === 'editing')}">正在处理 (${editingCount})</button>
                <button type="button" class="pw-pill" data-review-filter="done" data-status="done" id="pw-pill-done" aria-pressed="${String(this.activeReviewFilter === 'done')}">已完成 (${doneCount})</button>
                <button type="button" class="pw-pill" id="pw-only-edited" aria-pressed="${String(this.onlyEdited)}">仅看自定义编辑 (${customCount})</button>
              </div>
              <div class="pw-actions">
                <span style="font-size:12px;color:var(--pw-muted);">
                  选用分布：${sources.map((src) => `${escapeHtml(this.shortLabel(src))} <strong>${counts.get(src) ?? 0}</strong>`).join(' · ')} · 自定义 <strong id="pw-custom-count">${customCount}</strong>
                </span>
                ${sources.map((src) => `<button type="button" class="pw-btn" data-bulk="${escapeHtml(src)}">${this.activeSection !== 'ALL' ? '本章全选' : '全篇全选'}${escapeHtml(this.shortLabel(src))}</button>`).join('')}
              </div>
              <div class="pw-diff-bar" aria-label="关键改动高亮图例">
                ${this.highlightMode === 'keywords' ? `
                  <div class="pw-diff-legend">
                    <span class="pw-diff-mode-tag">大模型关键字建议（无删除线）</span>
                    <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="issue">${isDraft ? '基线缺口 / 待补证据' : '原文痛点 / 待改'}</mark></span>
                    <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="term">${isDraft ? '核心表述 / 贡献凝练' : '核心措辞 / 精准替换'}</mark></span>
                    <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="logic">${isDraft ? '论证主线 / 段落推进' : '叙事张力 / 逻辑增效'}</mark></span>
                    <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="concise">${isDraft ? '精炼表达 / 信息密度' : '去冗余 / 自然流畅'}</mark></span>
                    ${annotatedCount > 0
                      ? `<span class="pw-diff-tip">已载入 ${annotatedCount}/${payload.slots.length} 段大模型建议 · 悬停高亮词看理由 · 可随时在顶部栏切至「详细校对」</span>`
                      : `<span class="pw-diff-tip">当前项目尚未导入关键字标注，可在顶部「大模型接口 → 导入关键字标注」导入，或切至「详细校对」</span>`}
                  </div>
                ` : this.highlightMode === 'detailed' ? `
                  <div class="pw-diff-toggles">
                    <span class="pw-diff-mode-tag">详细逐字校对</span>
                    <label class="pw-diff-switch" title="是否在卡片中以内联淡红删除线显示被删去的基准词句（划词复制时自动忽略删除线）">
                      <input type="checkbox" id="pw-diff-deletions-switch" ${this.showDeletions ? 'checked' : ''} />
                      <span>显示删减</span>
                    </label>
                  </div>
                  <div class="pw-diff-legend">
                    <span class="pw-diff-swatch"><mark class="pw-diff-rep">改写替换</mark></span>
                    <span class="pw-diff-swatch"><mark class="pw-diff-ins">新增补充</mark></span>
                    <span class="pw-diff-swatch"><del class="pw-diff-del">精简删去</del></span>
                    <span class="pw-diff-swatch"><mark class="pw-diff-rewrite">整句重构</mark></span>
                    <span class="pw-diff-swatch"><span class="pw-orig-hot">${isDraft ? '基线共性改写点' : '原文共性修改点'}</span></span>
                    <span class="pw-diff-tip">悬停句号 ①② 可跨栏同步对照同一句 · 悬停高亮词查看对应基准句</span>
                  </div>
                ` : `
                  <div class="pw-diff-legend">
                    <span class="pw-diff-tip">高亮标注已关闭（纯净阅读模式），可在顶部固定栏随时切换「关键字建议」或「详细校对」。</span>
                  </div>
                `}
              </div>
            </section>` : `
            <section class="pw-empty-box">
              <h3>${isDraft
                ? (hasProject ? '当前初稿项目尚无段落槽位，等待多 Skill 写作结果接入' : '欢迎使用初稿撰写整理工作台（多 Skill 对比与初稿定本拼装）')
                : '当前稿件尚无段落槽位，等待外部大模型任务接入'}</h3>
              <p>${isDraft
                ? '与润色工作台保持同一套 <code>slots_source.json</code> + <code>variants/&lt;skill_id&gt;.json</code> + <code>annotations.json</code> 接口规范，专用于<strong>论文初稿阶段</strong>并行对比 <code>research-paper-writing</code>、<code>ml-paper-writing</code>、<code>academic-paper</code>、<code>scientific-writing</code>、<code>sciwrite</code>、<code>oral-paper-skill</code> 等多 Skill 候选段落、融合精修并零大模型编译初稿 PDF；确认完成后可一键推入同级楼层的「润色定稿工作台」。'
                : '本房间不直接运行大模型；请在上方「大模型接口」中复制任务提示词交给 Codex / Antigravity，或直接导入 <code>slots_source.json</code> 与润色变体 <code>variants/&lt;skill_id&gt;.json</code>。'}</p>
              ${isDraft ? `
                <div class="pw-empty-actions">
                  ${!hasProject ? '<button type="button" class="pw-btn pw-btn-primary" data-empty-open="new-project">+ 新建初稿整理项目</button>' : ''}
                  <button type="button" class="pw-btn" data-empty-open="llm-api">查看多 Skill 接入规范与导入 JSON</button>
                  <a class="pw-btn" href="/${sceneHash(polishWorkbenchScene)}">前往润色定稿工作台 →</a>
                </div>
              ` : ''}
            </section>`}

          ${this.lastCompileLog ? `
            <details class="pw-log-box" ${this.statusTone === 'err' ? 'open' : ''}>
              <summary style="cursor:pointer;font-size:12.5px;font-weight:700;">本地 XeLaTeX 编译日志（点击展开/收起）</summary>
              <pre>${escapeHtml(this.lastCompileLog)}</pre>
            </details>` : ''}

          <section id="pw-slots-host" style="display:flex;flex-direction:column;gap:14px;--pw-cols:${colsCount};"></section>
        </main>
      </div>
    `;

    const slotsHost = this.host.querySelector<HTMLElement>('#pw-slots-host')!;
    if (visibleSlots.length === 0 && payload.slots.length > 0) {
      slotsHost.innerHTML = '<div class="pw-empty-box"><p>当前筛选条件下暂无匹配段落，可点击上方「全部章节」或「全部状态」查看全部段落。</p></div>';
    } else {
      for (const slot of visibleSlots) {
        slotsHost.append(this.buildSlotCard(slot, sources));
      }
    }

    this.wireEvents();
    requestAnimationFrame(() => {
      if (this.destroyed) return;
      this.host.querySelectorAll<HTMLTextAreaElement>('.pw-slot-card .pw-textarea').forEach((ta) => {
        autoSizeTextarea(ta);
      });
    });
    if (scrollEl) {
      scrollEl.scrollTop = savedScrollTop;
    } else if (savedScrollTop > 0) {
      window.scrollTo({ top: savedScrollTop, behavior: 'instant' as ScrollBehavior });
    }
  }

  private wireEvents() {
    if (!this.payload) return;
    const payload = this.payload;

    this.host.querySelector<HTMLSelectElement>('#pw-project-select')?.addEventListener('change', (ev) => {
      const nextId = (ev.target as HTMLSelectElement).value;
      if (!nextId || nextId === payload.project_id) return;
      if (this.dirty && !window.confirm('当前稿件有未保存的编辑，切换项目将放弃未保存改动，确定切换吗？')) {
        (ev.target as HTMLSelectElement).value = payload.project_id;
        return;
      }
      this.dirty = false;
      this.openDrawer = 'none';
      void this.refreshLive(nextId);
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-toggle-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.toggleDrawer as 'new-project' | 'mount' | 'llm-api';
        this.openDrawer = this.openDrawer === target ? 'none' : target;
        if (this.openDrawer === 'mount') void this.ensureCatalog();
        this.render();
      });
    });

    this.host.querySelector('[data-close-drawer]')?.addEventListener('click', () => {
      this.openDrawer = 'none';
      this.render();
    });

    this.host.querySelector('#pw-theme-toggle')?.addEventListener('click', () => {
      if (this.embeddedInCity) {
        this.localTheme = this.localTheme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('wnc-polish-city-theme', this.localTheme); } catch {}
      } else {
        const next = document.documentElement.dataset.panelTheme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.panelTheme = next;
        try { localStorage.setItem('wnc-experiment-panel-theme', next); } catch {}
      }
      this.render();
    });

    this.host.querySelector<HTMLInputElement>('#pw-zh-toggle')?.addEventListener('change', (ev) => {
      this.showZhTranslation = (ev.target as HTMLInputElement).checked;
      try { localStorage.setItem(ZH_TRANS_STORAGE_KEY, this.showZhTranslation ? '1' : '0'); } catch {}
      this.render();
    });

    this.host.querySelector<HTMLInputElement>('#pw-collapse-done-switch')?.addEventListener('change', (ev) => {
      this.collapseDone = (ev.target as HTMLInputElement).checked;
      try { localStorage.setItem(COLLAPSE_DONE_STORAGE_KEY, this.collapseDone ? '1' : '0'); } catch {}
      // Clear per-slot overrides on done slots so global switch applies cleanly to all completed items
      for (const s of payload.slots) {
        if (this.draft[s.id]?.review_status === 'done') {
          this.collapsedOverrides.delete(s.id);
        }
      }
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-hl-mode-group [data-hl-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.hlMode as PolishHighlightMode;
        if (next !== 'keywords' && next !== 'detailed' && next !== 'off') return;
        if (next === this.highlightMode) return;
        this.highlightMode = next;
        try { localStorage.setItem(HIGHLIGHT_MODE_STORAGE_KEY, next); } catch {}
        this.render();
      });
    });

    this.host.querySelector<HTMLInputElement>('#pw-diff-deletions-switch')?.addEventListener('change', (ev) => {
      this.showDeletions = (ev.target as HTMLInputElement).checked;
      try { localStorage.setItem(DIFF_DEL_STORAGE_KEY, this.showDeletions ? '1' : '0'); } catch {}
      const shell = this.host.querySelector<HTMLElement>('.pw-shell');
      shell?.classList.toggle('pw-hide-del', !this.showDeletions);
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-empty-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.emptyOpen as 'new-project' | 'llm-api';
        this.openDrawer = target;
        this.render();
      });
    });

    this.host.querySelector<HTMLFormElement>('#pw-new-project-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget as HTMLFormElement);
      void this.postAction({
        action: 'create-project',
        stage: this.stage,
        title: String(fd.get('title') ?? ''),
        id: String(fd.get('id') ?? ''),
        report_dir: String(fd.get('report_dir') ?? ''),
        final_tex_name: String(fd.get('final_tex_name') ?? ''),
        description: String(fd.get('description') ?? ''),
      }, this.isDraft() ? '正在创建初稿整理项目并初始化零模型目录…' : '正在创建新稿件槽位项目并初始化零模型目录…');
    });

    const mountKind = this.host.querySelector<HTMLSelectElement>('#pw-mount-kind');
    if (mountKind) {
      const syncMountFields = () => {
        const k = mountKind.value;
        this.host.querySelectorAll<HTMLElement>('[data-mount-field]').forEach((el) => {
          el.hidden = el.dataset.mountField !== k;
        });
      };
      mountKind.addEventListener('change', syncMountFields);
      syncMountFields();
    }

    this.host.querySelector<HTMLFormElement>('#pw-mount-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget as HTMLFormElement);
      const kind = String(fd.get('kind') ?? 'repository') as PolishAttachment['kind'];
      const note = String(fd.get('note') ?? '').trim();
      let next: PolishAttachment | null = null;
      if (kind === 'repository') {
        const repo = String(fd.get('repository') ?? '').trim();
        if (!repo) return;
        const found = this.catalog?.projects.find((p) => p.repository === repo);
        next = { id: `att-repo-${Date.now()}`, kind: 'repository', label: `${found?.title || repo} (Git)`, repository: repo, note };
      } else if (kind === 'panel') {
        const raw = String(fd.get('panel') ?? '');
        const [repo, pid, title] = raw.split('|');
        if (!pid) return;
        next = {
          id: `att-panel-${Date.now()}`,
          kind: 'panel',
          label: title || pid,
          repository: repo || undefined,
          panel: pid,
          href: pid !== 'project-site' ? experimentPanelPath(pid) : undefined,
          note,
        };
      } else if (kind === 'conversation') {
        const raw = String(fd.get('conversation') ?? '');
        const [provider, cid, ...titleParts] = raw.split('|');
        if (!cid) return;
        next = {
          id: `att-conv-${Date.now()}`,
          kind: 'conversation',
          label: titleParts.join('|') || cid,
          provider: (provider === 'antigravity' ? 'antigravity' : 'codex') as AgentProvider,
          conversation: cid,
          note,
        };
      } else {
        const label = String(fd.get('custom_label') ?? '').trim();
        const href = String(fd.get('custom_href') ?? '').trim();
        if (!label || !href) return;
        next = { id: `att-link-${Date.now()}`, kind: 'link', label, href, note };
      }
      if (next) {
        void this.postAction({
          action: 'update-attachments',
          attachments: [...payload.attachments, next],
        }, '正在更新项目挂载关联…');
      }
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-remove-att]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.removeAtt;
        void this.postAction({
          action: 'update-attachments',
          attachments: payload.attachments.filter((a) => a.id !== id),
        }, '正在移除挂载关联…');
      });
    });

    this.host.querySelector('#pw-copy-prompt')?.addEventListener('click', async () => {
      const txt = buildLlmTaskPrompt(payload);
      try {
        await navigator.clipboard.writeText(txt);
        this.statusTone = 'ok';
        this.statusText = '已复制外部大模型标准任务提示词到剪贴板，可直接发送给 Codex / Antigravity。';
      } catch {
        this.statusTone = 'idle';
        this.statusText = '请手动选中上方提示词框中的文本进行复制。';
      }
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-ingest-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.ingestMode;
        this.ingestMode = mode === 'slots' ? 'slots' : mode === 'annotations' ? 'annotations' : 'variant';
        this.render();
      });
    });

    const ingestTa = this.host.querySelector<HTMLTextAreaElement>('#pw-ingest-json');
    this.host.querySelector<HTMLInputElement>('#pw-json-file')?.addEventListener('change', async (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (!file || !ingestTa) return;
      ingestTa.value = await file.text();
    });

    this.host.querySelector('#pw-fill-sample')?.addEventListener('click', () => {
      if (!ingestTa) return;
      ingestTa.value = ingestTa.placeholder;
    });

    this.host.querySelector('#pw-ingest-submit')?.addEventListener('click', () => {
      if (!ingestTa?.value.trim()) {
        this.statusTone = 'err';
        this.statusText = '请先粘贴或选择外部大模型产出的 JSON 文件。';
        this.render();
        return;
      }
      try {
        const parsed = JSON.parse(ingestTa.value) as Record<string, unknown>;
        if (this.ingestMode === 'slots') {
          void this.postAction({ action: 'ingest-slots', ...parsed }, '正在校验并导入原文段落槽位…');
        } else if (this.ingestMode === 'annotations') {
          void this.postAction({ action: 'ingest-annotations', ...parsed }, '正在校验并导入大模型关键字综合建议标注…');
        } else {
          void this.postAction({ action: 'ingest-variant', ...parsed }, '正在校验并接入外部大模型润色变体…');
        }
      } catch (err) {
        this.statusTone = 'err';
        this.statusText = `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`;
        this.render();
      }
    });

    this.host.querySelector('#pw-save-btn')?.addEventListener('click', () => {
      const name = this.host.querySelector<HTMLInputElement>('#pw-rev-name')?.value ?? '';
      void this.postAction({ action: 'save-draft', slots: this.draft, revisionName: name }, '正在写入 SQLite（含各段状态）并更新本地定稿 .tex 与槽位文件…');
    });

    this.host.querySelector('#pw-compile-btn')?.addEventListener('click', () => {
      const name = this.host.querySelector<HTMLInputElement>('#pw-rev-name')?.value ?? '';
      void this.postAction({ action: 'compile-pdf', slots: this.draft, revisionName: name }, '正在保存入库、替换 .tex 槽位并执行本地双轮 XeLaTeX 编译…');
    });

    this.host.querySelector('#pw-sync-btn')?.addEventListener('click', () => {
      void this.postAction({ action: 'sync-from-tex' }, '正在解析本地 .tex 的 SLOT 区间并同步回 SQLite…');
    });

    this.host.querySelector('#pw-promote-btn')?.addEventListener('click', async () => {
      if (!payload.project_id || !payload.slots.length || this.busy) return;
      if (!window.confirm(`确定将初稿项目「${payload.title}」的当前定本（共 ${payload.slots.length} 段）推入「润色定稿工作台」作为新的润色项目原文吗？`)) {
        return;
      }
      if (this.dirty) {
        await this.postAction(
          { action: 'save-draft', slots: this.draft, revisionName: '推入润色前自动保存' },
          '正在先保存当前初稿改动…',
        );
      }
      await this.postAction({ action: 'promote-to-polish' }, '正在将初稿定本推进至润色定稿工作台…');
    });

    this.host.querySelector('#pw-restore-btn')?.addEventListener('click', () => {
      const id = Number(this.host.querySelector<HTMLSelectElement>('#pw-rev-select')?.value);
      if (Number.isFinite(id) && id > 0) {
        void this.postAction({ action: 'restore-revision', revisionId: id }, `正在恢复历史版本 #${id}…`);
      }
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-section-pills [data-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeSection = btn.dataset.sec || 'ALL';
        this.render();
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-jump-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.jumpSec;
        if (target) {
          this.activeSection = target;
          this.render();
          const sc = this.host.closest<HTMLElement>('.interior-content');
          if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' });
          else window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-review-pills [data-review-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.reviewFilter as 'ALL' | PolishReviewStatus;
        this.activeReviewFilter = val || 'ALL';
        this.render();
      });
    });

    this.host.querySelector('#pw-only-edited')?.addEventListener('click', () => {
      this.onlyEdited = !this.onlyEdited;
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-bulk]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.bulk;
        if (src) this.applyAll(src, this.activeSection);
      });
    });
  }

  private getSlotDiff(slot: PolishSlotSource, sources: PolishSourceId[]): SlotDiffBundle {
    const cached = this.diffCache.get(slot.id);
    if (cached) return cached;
    const payload = this.payload!;
    const variantInputs = sources
      .filter((s) => s !== 'original')
      .map((src) => ({
        id: src,
        label: this.shortLabel(src),
        tex: payload.variants[src]?.slots?.[slot.id]?.tex ?? '',
      }));
    const computed = buildSlotMultiSkillDiff(slot.original_tex, variantInputs);
    this.diffCache.set(slot.id, computed);
    return computed;
  }

  private buildSlotCard(slot: PolishSlotSource, sources: PolishSourceId[]): HTMLElement {
    const payload = this.payload!;
    const isDraft = this.isDraft();
    const st = this.draft[slot.id];
    const origLen = formatLengthLabel(slot.original_tex);
    const curLen = formatLengthLabel(st.final_tex);
    const lintIssues = lintLatexSlot(st.final_tex);
    const collapsed = this.isSlotCollapsed(slot.id);
    const reviewStatus = st.review_status;
    const reviewMeta = REVIEW_STATUS_META[reviewStatus];
    const cardLocked = reviewStatus !== 'pending';
    const snippet = plainText(st.final_tex).slice(0, 110);
    const diffBundle = !collapsed && this.highlightMode === 'detailed' ? this.getSlotDiff(slot, sources) : null;
    const slotAnn = !collapsed && this.highlightMode === 'keywords' ? payload.annotations?.slots[slot.id] ?? null : null;

    const card = document.createElement('article');
    card.className = 'pw-slot-card';
    card.id = `slot-${slot.id}`;
    card.dataset.reviewStatus = reviewStatus;
    card.dataset.collapsed = String(collapsed);
    const activeStyle = this.variantStyleKey(st.selected_source, Math.max(0, sources.indexOf(st.selected_source) - 1));

    card.innerHTML = `
      <div class="pw-slot-head">
        <div class="pw-slot-head-left">
          <span class="pw-slot-id">${escapeHtml(slot.id)}</span>
          ${slot.kind === 'sentence' ? '<span class="pw-slot-kind-tag">逐句</span>' : ''}
          <span class="pw-review-badge" data-review-badge data-status="${reviewStatus}">${reviewMeta.icon} ${reviewMeta.label}</span>
          <span class="pw-slot-title">${escapeHtml(slot.label)}</span>
          <span class="pw-slot-sec">${escapeHtml(slot.section)} · <code>slots/${escapeHtml(slot.id)}.tex</code></span>
        </div>
        <div class="pw-badges">
          <span class="pw-badge" data-src="${activeStyle}">版本：${escapeHtml(this.shortLabel(st.selected_source))}</span>
          <span class="pw-badge" data-edited="true" ${st.custom_edited ? '' : 'hidden'}>已自定义编辑</span>
          <span class="pw-badge" data-chars>${origLen} → ${curLen}</span>
          ${reviewStatus === 'done' && collapsed
            ? '<button type="button" class="pw-btn pw-btn-xs" data-reopen-editing>取消完成</button>'
            : ''}
          <button type="button" class="pw-btn pw-btn-xs" data-toggle-collapse aria-expanded="${String(!collapsed)}">${collapsed ? '展开 ▾' : '收起 ▴'}</button>
        </div>
      </div>

      ${collapsed ? `
        <div class="pw-collapsed-preview">
          <span>${escapeHtml(snippet)}${plainText(st.final_tex).length > 110 ? '…' : ''}</span>
        </div>
      ` : `
        ${slotAnn?.advice ? `
          <div class="pw-slot-advice">
            <span class="pw-slot-advice-tag">✦ 综合建议</span>
            <span>${escapeHtml(slotAnn.advice)}</span>
          </div>
        ` : ''}
        <div class="pw-variants-grid" data-card-locked="${String(cardLocked)}">
          ${sources.map((src, idx) => {
            const pack = src === 'original' ? null : payload.variants[src];
            const vSlot = src === 'original' ? null : pack?.slots?.[slot.id];
            const vTex = src === 'original' ? slot.original_tex : (vSlot?.tex ?? '');
            const zhText = src === 'original' ? (slot.original_zh ?? '').trim() : (vSlot?.zh ?? '').trim();
            const available = src === 'original' || Boolean(vTex);
            const active = st.selected_source === src;
            const styleKey = this.variantStyleKey(src, Math.max(0, idx - 1));
            const note = src === 'original'
              ? (isDraft ? '当前段落写作提纲 / 基线草稿' : '当前基准原文')
              : (vSlot?.note || (available ? pack?.summary || '' : (isDraft ? '等待外部写作 Skill 写入候选初稿…' : '等待外部大模型任务写入…')));
            const stat = this.highlightMode === 'detailed' && src !== 'original' ? diffBundle?.stats[src] : undefined;
            const statBits: string[] = [];
            if (stat) {
              if (stat.replaces > 0) statBits.push(`改${stat.replaces}`);
              if (stat.inserts > 0) statBits.push(`增${stat.inserts}`);
              if (stat.deletes > 0) statBits.push(`删${stat.deletes}`);
              if (stat.rewrites > 0) statBits.push(`重构${stat.rewrites}句`);
            }
            const kwList = this.highlightMode === 'keywords' ? (slotAnn?.highlights?.[src] ?? []) : [];
            const renderedBody = !available
              ? `<em style="color:var(--pw-muted)">${isDraft ? '等待外部写作 Skill 通过接口写入该段候选初稿…' : '等待外部大模型任务通过接口写入该段润色结果…'}</em>`
              : this.highlightMode === 'keywords'
                ? renderKeywordHighlightsHtml(vTex, kwList)
                : this.highlightMode === 'detailed'
                  ? (src === 'original'
                      ? (diffBundle?.originalHtml || renderTexPreviewHtml(vTex))
                      : (diffBundle?.variantsHtml[src] || renderTexPreviewHtml(vTex)))
                  : renderTexPreviewHtml(vTex);
            return `
              <div class="pw-variant" data-src="${styleKey}" data-raw-src="${escapeHtml(src)}" data-active="${String(active)}" data-card-locked="${String(cardLocked)}">
                <div class="pw-var-head">
                  <span class="pw-var-name">${escapeHtml(this.shortLabel(src))}${available ? ` (${formatLengthLabel(vTex)})` : ''}${statBits.length ? ` <span class="pw-var-diff-stat">${statBits.join('·')}</span>` : ''}${kwList.length ? ` <span class="pw-var-diff-stat">${kwList.length} 处要点</span>` : ''}</span>
                  <button
                    type="button"
                    class="pw-pick-btn"
                    data-pick-src="${escapeHtml(src)}"
                    data-active="${String(active)}"
                    ${!available ? 'disabled' : ''}
                    title="${cardLocked ? '正在处理/已完成状态下，仅点击此按钮才会替换下方编辑框' : '选用此版本到下方编辑框'}"
                  >${!available ? '待导入' : (active ? '✓ 已选用（点此重套）' : '点此选用')}</button>
                </div>
                <div class="pw-var-text">${renderedBody}</div>
                ${this.showZhTranslation && zhText ? `<div class="pw-var-zh"><span class="pw-var-zh-tag">中文对照</span><span>${escapeHtml(zhText)}</span></div>` : ''}
                <div class="pw-var-note">${escapeHtml(note)}</div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="pw-editor-wrap">
          <div class="pw-editor-col">
            <div class="pw-editor-label">
              <span>${isDraft ? '初稿定本编辑框' : '定稿编辑框'}（直接写入 <code>% === SLOT:${escapeHtml(slot.id)}:START ===</code>，支持自定义精修）</span>
              <span style="display:flex;gap:6px;">
                <button type="button" class="pw-btn pw-btn-xs" data-bold title="给选中的文字加上 \\textbf{}">加粗选中</button>
                <button type="button" class="pw-btn pw-btn-xs" data-reset>重置为「${escapeHtml(this.shortLabel(st.selected_source))}」</button>
              </span>
            </div>
            <textarea class="pw-textarea" spellcheck="false" aria-label="${escapeHtml(slot.id)} 自定义 LaTeX 编辑框"></textarea>
            <div data-lint class="${lintIssues.length ? 'pw-lint-warn' : 'pw-lint-ok'}">
              ${lintIssues.length ? `⚠ LaTeX 提示：${escapeHtml(lintIssues.join('；'))}` : '✓ LaTeX 槽位语法检查通过'}
            </div>
          </div>
          <div class="pw-editor-col">
            <div class="pw-editor-label">
              <span>实时排版预览（所见即所得文字核对）</span>
              <span style="font-weight:400;font-size:11.5px;">零大模型替换 · 与 PDF 正文一致</span>
            </div>
            <div class="pw-preview-box">${renderTexPreviewHtml(st.final_tex)}</div>
          </div>

          <div class="pw-confirm-bar">
            <span class="pw-confirm-hint" data-confirm-hint>
              ${reviewStatus === 'done'
                ? '✓ 本段已确认完成并保存；上方卡片正文已防误触锁定，如需更换请点「点此选用」或先取消完成。'
                : reviewStatus === 'editing'
                  ? '● 当前为「正在处理」：上方卡片文本已防误触保护（可自由划词复制），仅点击卡片上的「点此选用」才会替换编辑框；确认完成后自动保存。'
                  : '○ 当前为「待处理」：可直接点击上方任意版本卡片快速填入编辑框，确认完成后将自动保存入库。'}
            </span>
            <div class="pw-actions">
              ${reviewStatus === 'editing' ? '<button type="button" class="pw-btn pw-btn-xs" data-mark-pending>退回待处理</button>' : ''}
              ${reviewStatus === 'done'
                ? '<button type="button" class="pw-btn pw-btn-editing" data-reopen-editing>取消完成 · 重新编辑</button>'
                : `<button type="button" class="pw-btn pw-btn-confirm" data-confirm-done ${lintIssues.length || this.busy ? 'disabled' : ''}>✓ 确认本段完成</button>`}
            </div>
          </div>
        </div>
      `}
    `;

    // Wire per-slot collapse toggle
    card.querySelector('[data-toggle-collapse]')?.addEventListener('click', () => {
      this.collapsedOverrides.set(slot.id, !collapsed);
      this.render();
    });

    card.querySelector('[data-reopen-editing]')?.addEventListener('click', () => {
      this.setReviewStatus(slot.id, 'editing');
    });

    if (collapsed) return card;

    const textarea = card.querySelector<HTMLTextAreaElement>('.pw-textarea')!;
    textarea.value = st.final_tex;
    const preview = card.querySelector<HTMLElement>('.pw-preview-box')!;
    const lintEl = card.querySelector<HTMLElement>('[data-lint]')!;
    const charBadge = card.querySelector<HTMLElement>('[data-chars]')!;
    const editedBadge = card.querySelector<HTMLElement>('[data-edited]')!;
    const reviewBadge = card.querySelector<HTMLElement>('[data-review-badge]')!;
    const confirmHint = card.querySelector<HTMLElement>('[data-confirm-hint]')!;
    const variantsGrid = card.querySelector<HTMLElement>('.pw-variants-grid')!;

    // Cross-card synchronized sentence hover highlight
    const sentNodes = card.querySelectorAll<HTMLElement>('.pw-sent[data-sent-idx]');
    if (sentNodes.length > 0) {
      sentNodes.forEach((sEl) => {
        const sIdx = sEl.dataset.sentIdx;
        if (!sIdx) return;
        sEl.addEventListener('mouseenter', () => {
          card.querySelectorAll<HTMLElement>(`.pw-sent[data-sent-idx="${sIdx}"]`).forEach((peer) => {
            peer.classList.add('is-sent-hover');
          });
        });
        sEl.addEventListener('mouseleave', () => {
          card.querySelectorAll<HTMLElement>(`.pw-sent[data-sent-idx="${sIdx}"]`).forEach((peer) => {
            peer.classList.remove('is-sent-hover');
          });
        });
      });
    }

    // Explicit "点此选用" button ALWAYS works regardless of status
    card.querySelectorAll<HTMLButtonElement>('.pw-pick-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const src = btn.dataset.pickSrc as PolishSourceId;
        if (!src) return;
        if (src !== 'original' && !payload.variants[src]?.slots?.[slot.id]?.tex) return;
        this.selectSource(slot, src);
      });
    });

    // Clicking variant card body ONLY applies when status === 'pending' (never overwrites in editing/done!)
    card.querySelectorAll<HTMLElement>('.pw-variant').forEach((vEl) => {
      const src = vEl.dataset.rawSrc as PolishSourceId;
      vEl.addEventListener('click', (ev) => {
        if ((ev.target as Element)?.closest('.pw-pick-btn')) return;
        if (st.review_status !== 'pending') return;
        if (window.getSelection()?.toString()) return;
        if (src !== 'original' && !payload.variants[src]?.slots?.[slot.id]?.tex) return;
        this.selectSource(slot, src);
      });
    });

    // Confirm / Mark pending buttons
    card.querySelector('[data-confirm-done]')?.addEventListener('click', () => {
      if (lintLatexSlot(st.final_tex).length > 0) return;
      this.setReviewStatus(slot.id, 'done');
    });

    card.querySelector('[data-mark-pending]')?.addEventListener('click', () => {
      this.setReviewStatus(slot.id, 'pending');
    });

    // Live editing without losing cursor; immediately transitions pending/done -> editing & locks card body clicks
    const syncEditor = () => {
      const val = textarea.value;
      const baseTex = this.getSourceTex(slot, st.selected_source);
      const edited = val.trim() !== baseTex.trim();
      st.final_tex = val;
      st.custom_edited = edited;
      st.updated_at = new Date().toISOString();
      this.dirty = true;

      if (st.review_status !== 'editing') {
        st.review_status = 'editing';
        card.dataset.reviewStatus = 'editing';
        reviewBadge.dataset.status = 'editing';
        reviewBadge.textContent = `${REVIEW_STATUS_META.editing.icon} ${REVIEW_STATUS_META.editing.label}`;
        variantsGrid.dataset.cardLocked = 'true';
        card.querySelectorAll<HTMLElement>('.pw-variant').forEach((v) => { v.dataset.cardLocked = 'true'; });
        confirmHint.textContent = '● 当前为「正在处理」：上方卡片文本已防误触保护（可自由划词复制），仅点击卡片上的「点此选用」才会替换编辑框；确认完成后自动保存。';
        // If was 'done', replace reopen button with confirm button cleanly
        const reopenBtn = card.querySelector<HTMLButtonElement>('[data-reopen-editing]');
        if (reopenBtn) {
          const cBtn = document.createElement('button');
          cBtn.type = 'button';
          cBtn.className = 'pw-btn pw-btn-confirm';
          cBtn.setAttribute('data-confirm-done', '');
          cBtn.textContent = '✓ 确认本段完成';
          cBtn.addEventListener('click', () => {
            if (lintLatexSlot(st.final_tex).length > 0) return;
            this.setReviewStatus(slot.id, 'done');
          });
          reopenBtn.replaceWith(cBtn);
        }
      }

      editedBadge.hidden = !edited;
      preview.innerHTML = renderTexPreviewHtml(val);
      charBadge.textContent = `${origLen} → ${formatLengthLabel(val)}`;
      const issues = lintLatexSlot(val);
      lintEl.className = issues.length ? 'pw-lint-warn' : 'pw-lint-ok';
      lintEl.textContent = issues.length ? `⚠ LaTeX 提示：${issues.join('；')}` : '✓ LaTeX 槽位语法检查通过';
      const confirmBtn = card.querySelector<HTMLButtonElement>('[data-confirm-done]');
      if (confirmBtn) confirmBtn.disabled = issues.length > 0;

      this.updateLiveCounters();

      if (textarea.scrollHeight > textarea.clientHeight + 4) {
        autoSizeTextarea(textarea);
      }

      const compileBtn = this.host.querySelector<HTMLButtonElement>('#pw-compile-btn');
      if (compileBtn) {
        const anyLint = payload.slots.some((sl) => lintLatexSlot(this.draft[sl.id]?.final_tex ?? '').length > 0);
        compileBtn.disabled = this.busy || anyLint;
      }
    };
    textarea.addEventListener('input', syncEditor);

    card.querySelector('[data-reset]')?.addEventListener('click', () => {
      this.selectSource(slot, st.selected_source);
    });

    card.querySelector('[data-bold]')?.addEventListener('click', () => {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (end > start) {
        const sel = textarea.value.slice(start, end);
        textarea.setRangeText(`\\textbf{${sel}}`, start, end, 'end');
        textarea.focus();
        syncEditor();
      }
    });

    return card;
  }
}

export function mountReportPolishWorkbench(container: HTMLElement, options: MountPolishOptions = {}): () => void {
  const mount = document.createElement('div');
  mount.className = 'pw-mount';
  mount.lang = 'zh-CN';
  container.append(mount);
  const controller = new ReportPolishWorkbenchController(mount, options);
  return () => {
    controller.destroy();
    mount.remove();
  };
}
