import '../styles/report-polish.css';
import { agentConversationHref, agentLabel, type AgentProvider } from '../data/agents';
import { experimentPanelPath } from '../data/experiment-panels';
import { experimentProjectHref } from '../data/experiment-project-links';
import { draftWorkbenchScene, panelScene, polishWorkbenchScene, roadmapScene, sceneHash } from '../data/interiors';
import { setPageQuery } from '../scripts/copy-link';
import {
  ALL_POLISH_DOC_TYPES,
  buildSlotMultiSkillDiff,
  POLISH_DOC_TYPE_META,
  renderKeywordHighlightsHtml,
  splitLatexSentences,
  type PolishDocType,
  type SlotDiffBundle,
} from './report-polish-diff';
import type {
  PolishAttachment,
  PolishPlatformCatalog,
  PolishReviewStatus,
  PolishRevisionPreview,
  PolishSkillAnalyticsPayload,
  PolishSkillDocStats,
  PolishSlotAsset,
  PolishSlotConflict,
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
const SHOW_FIGURES_STORAGE_KEY = 'wnc-polish-show-figures';
const FOCUS_FIGURE_STORAGE_KEY = 'wnc-polish-focus-figure';
const SPLIT_LEFT_STORAGE_KEY = 'wnc-polish-split-left-pct';
const RIGHT_COLS_STORAGE_KEY = 'wnc-polish-right-cols';
const ACTIVE_FIG_STORAGE_PREFIX = 'wnc-polish-active-fig:';
const DEFAULT_SPLIT_LEFT_PCT = 42;
const MIN_SPLIT_LEFT_PCT = 26;
const MAX_SPLIT_LEFT_PCT = 64;
const DEFAULT_RIGHT_COLS = 2;
const ALL_VIEW_BATCH_STEP = 6;

function clampRightCols(v: number): 1 | 2 | 3 | 4 {
  if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  return DEFAULT_RIGHT_COLS;
}

function clampSplitPct(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_SPLIT_LEFT_PCT;
  return Math.round(Math.min(MAX_SPLIT_LEFT_PCT, Math.max(MIN_SPLIT_LEFT_PCT, v)) * 10) / 10;
}

function autoSizeTextarea(ta: HTMLTextAreaElement): void {
  const prev = ta.style.height;
  ta.style.height = 'auto';
  const measured = ta.scrollHeight;
  if (measured > 0) {
    const isSplitLeft = Boolean(ta.closest('.pw-exp-left-editor'));
    const maxH = isSplitLeft ? 155 : 540;
    const minH = isSplitLeft ? 92 : 108;
    const clamped = Math.min(maxH, Math.max(minH, measured + 6));
    ta.style.height = `${clamped}px`;
  } else if (prev) {
    ta.style.height = prev;
  }
}

const KNOWN_SHORT_LABELS: Record<string, string> = {
  original: '原文',
  'four-beat-synthesis': '四步实验精修',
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

function renderSingleTexPreviewHtml(tex: string, refMapOverride?: Record<string, string>): string {
  const mergedRef = refMapOverride ? { ...REF_MAP, ...refMapOverride } : REF_MAP;
  let s = escapeHtml(tex ?? '');
  s = s.replace(/\\noindent\s*/g, '');
  s = s.replace(/\\IEEEPARstart\{([^{}]*)\}\{([^{}]*)\}/g, '<strong>$1</strong>$2');
  s = s.replace(/\\textbf\{\\color\{cGreen\}([^{}]*)\}/g, '<strong style="color:var(--pw-ok)">$1</strong>');
  s = s.replace(/\\textbf\{\\color\{(?:cRed|red)\}([^{}]*)\}/g, '<strong style="color:var(--pw-warn, #ef4444)">$1</strong>');
  s = s.replace(/\\textbf\{\\color\{[^}]*\}([^{}]*)\}/g, '<strong>$1</strong>');
  s = s.replace(/\\textcolor\{blue\}\{([^{}]*)\}/g, '<span class="pw-rev-blue">$1</span>');
  s = s.replace(/\\textcolor\{(?:red|cRed)\}\{([^{}]*)\}/g, '<span style="color:var(--pw-warn, #ef4444)">$1</span>');
  s = replaceBalancedMacro(s, 'rev', (inner) => `<span class="pw-rev-blue">${inner}</span>`);
  s = replaceBalancedMacro(s, 'partialexp', (inner) => `<span class="pw-partial-exp">${inner}</span>`);
  for (let i = 0; i < 3; i++) {
    s = replaceBalancedMacro(s, 'textbf', (inner) => `<strong>${inner}</strong>`);
    s = replaceBalancedMacro(s, 'emph', (inner) => `<em>${inner}</em>`);
    s = replaceBalancedMacro(s, 'textit', (inner) => `<em>${inner}</em>`);
    s = replaceBalancedMacro(s, 'textsc', (inner) => `<span>${inner}</span>`);
  }
  s = s.replace(/\\(mname|texttt|cite|eqref|ref)\{([^{}]*)\}|\$([^$]+)\$/g, (_full, cmd: string | undefined, arg: string | undefined, mathInner: string | undefined) => {
    const escAttr = (v: string) => v.replace(/'/g, '&#39;');
    if (cmd === 'mname' || cmd === 'texttt') {
      const inner = arg ?? '';
      const disp = inner.replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/~/g, ' ');
      return `<code data-tex="\\${cmd}{${escAttr(inner)}}" data-disp="${escAttr(disp)}">${disp}</code>`;
    }
    if (cmd === 'cite') {
      const key = (arg ?? '').trim();
      return `<span class="pw-cite-chip" data-tex="\\cite{${escAttr(key)}}" data-disp="[${escAttr(key)}]">[${key}]</span>`;
    }
    if (cmd === 'eqref') {
      const key = (arg ?? '').trim();
      const d = `(${mergedRef[key] ?? key})`;
      return `<span data-tex="\\eqref{${escAttr(key)}}" data-disp="${escAttr(d)}">${d}</span>`;
    }
    if (cmd === 'ref') {
      const key = (arg ?? '').trim();
      const v = mergedRef[key] ?? key;
      return `<span data-tex="\\ref{${escAttr(key)}}" data-disp="${escAttr(v)}">${v}</span>`;
    }
    const m = mathInner ?? '';
    const symDisp: Record<string, string> = {
      '\\times': '×',
      '\\to': '→',
      '&lt;': '&lt;',
      '&gt;': '&gt;',
      '\\gg': '≫',
      '-': '−',
    };
    if (symDisp[m]) {
      return `<span data-tex="$${escAttr(m)}$" data-disp="${symDisp[m]}">${symDisp[m]}</span>`;
    }
    const cleanMath = m
      .replace(/\\%/g, '%')
      .replace(/\{,\}/g, ',')
      .replace(/\\(?:text|mathrm|mathbf|mathcal)\{([^{}]*)\}/g, '$1')
      .replace(/\\pm\b/g, '±')
      .replace(/\\mp\b/g, '∓')
      .replace(/\\nabla\b/g, '∇')
      .replace(/\\times\b/g, '×')
      .replace(/\\to\b/g, '→')
      .replace(/\\approx\b/g, '≈')
      .replace(/\\le\b/g, '≤')
      .replace(/\\ge\b/g, '≥')
      .replace(/\\gg\b/g, '≫')
      .replace(/_\{([^{}]+)\}/g, '_$1')
      .replace(/\^\{([^{}]+)\}/g, '^$1');
    return `<code data-tex="$${escAttr(m)}$" data-disp="${escAttr(cleanMath)}">${cleanMath}</code>`;
  });
  s = s.replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/\\&/g, '&amp;');
  s = s.replace(/~/g, ' ').replace(/--/g, '–');
  return s;
}

function renderTexPreviewHtml(tex: string, refMapOverride?: Record<string, string>): string {
  const norm = (tex ?? '').replace(/\r\n/g, '\n').trim();
  if (!norm) return '';
  if (norm.includes('\n\n')) {
    return norm
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p class="pw-para">${renderSingleTexPreviewHtml(p, refMapOverride)}</p>`)
      .join('');
  }
  return renderSingleTexPreviewHtml(norm, refMapOverride);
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

function isEnglishProse(tex: string): boolean {
  const txt = plainText(tex);
  if (!txt) return false;
  const cjk = (txt.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const words = txt.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return words >= 8 && cjk < words * 0.4;
}

async function copyPlainTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

const MATH_CMD_OUTSIDE_DOLLAR_RE = /\\(?:beta|alpha|gamma|delta|epsilon|zeta|eta|theta|kappa|lambda|mu|sigma|tau|phi|pi|rho|omega|Delta|Gamma|Lambda|Sigma|Omega|nabla|partial|log|ln|exp|sqrt|frac|sum|prod|int|cdot|times|to|rightarrow|leftarrow|leftrightarrow|mapsto|in|notin|approx|sim|equiv|le|leq|ge|geq|neq|pm|mp|gg|ll|tilde|hat|bar|vec|mathbf|mathrm|mathcal|mathbb)(?![A-Za-z])/;

function normalizeUnicodeMathToLatex(raw: string): string {
  return raw
    .replace(/([A-Za-z])\u0303/g, '\\tilde{$1}')
    .replace(/×/g, '\\times ')
    .replace(/→/g, '\\to ')
    .replace(/↦/g, '\\mapsto ')
    .replace(/∪/g, '\\cup ')
    .replace(/∈/g, '\\in ')
    .replace(/≤/g, '\\le ')
    .replace(/≥/g, '\\ge ')
    .replace(/≡/g, '\\equiv ')
    .replace(/≈/g, '\\approx ')
    .replace(/·/g, '\\cdot ');
}

function attachLatexCopyHandler(container: HTMLElement): void {
  container.addEventListener('copy', (ev) => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;

    const serializeNode = (node: Node, insideBold = false): string => {
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.textContent ?? '')
          .replace(/%/g, '\\%')
          .replace(/#/g, '\\#')
          .replace(/&/g, '\\&')
          .replace(/_/g, '\\_')
          .replace(/\$/g, '\\$');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const el = node as HTMLElement;
      if (el.tagName === 'DEL' || el.classList.contains('pw-sent-num')) return '';
      const rawTex = el.dataset.tex;
      if (rawTex) {
        const disp = el.dataset.disp ?? '';
        const curTxt = el.textContent ?? '';
        if (!disp || curTxt === disp) return rawTex;
        if (rawTex.startsWith('$') && curTxt.trim()) {
          return `$${normalizeUnicodeMathToLatex(curTxt)}$`;
        }
        return curTxt;
      }
      const nextBold = insideBold || el.tagName === 'STRONG' || el.tagName === 'B';
      const inner = [...el.childNodes].map((ch) => serializeNode(ch, nextBold)).join('');
      if (!inner) return '';
      if ((el.tagName === 'STRONG' || el.tagName === 'B') && !insideBold) {
        return `\\textbf{${inner}}`;
      }
      if (el.tagName === 'EM' || el.tagName === 'I') {
        return `\\emph{${inner}}`;
      }
      return inner;
    };

    const ancestorEl = range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    const enclosingTexEl = ancestorEl?.closest<HTMLElement>('[data-tex]');
    let latexOut = '';
    if (enclosingTexEl && enclosingTexEl.dataset.tex) {
      const selTxt = sel.toString();
      const disp = enclosingTexEl.dataset.disp ?? enclosingTexEl.textContent ?? '';
      if (selTxt.trim() && selTxt.trim() === disp.trim()) {
        latexOut = enclosingTexEl.dataset.tex;
      } else if (enclosingTexEl.dataset.tex.startsWith('$') && selTxt.trim()) {
        latexOut = `$${normalizeUnicodeMathToLatex(selTxt)}$`;
      } else {
        latexOut = selTxt;
      }
    } else {
      const frag = range.cloneContents();
      latexOut = [...frag.childNodes].map((ch) => serializeNode(ch, false)).join('');
    }
    if (latexOut && ev.clipboardData) {
      ev.clipboardData.setData('text/plain', latexOut);
      ev.preventDefault();
    }
  });
}

function lintLatexSlot(tex: string, kind?: string): string[] {
  const issues: string[] = [];
  if (kind !== 'figure_block' && /\n\s*\n/.test(tex)) issues.push('包含空行（单段槽位不应含空行）');
  let depth = 0;
  let dollars = 0;
  for (let i = 0; i < tex.length; i++) {
    if (tex[i] === '\\') {
      i++;
      continue;
    }
    if (tex[i] === '{') depth++;
    else if (tex[i] === '}') depth--;
    else if (tex[i] === '$') dollars++;
    if (depth < 0) {
      issues.push('花括号 } 多余');
      break;
    }
  }
  if (depth > 0) issues.push(`缺少 ${depth} 个闭合花括号 }`);
  if (dollars % 2 !== 0) issues.push('存在未闭合的数学符号 $（请用 $...$ 成对包裹公式）');
  if (/(^|[^\\])%/.test(tex)) issues.push('存在未转义 %（请写作 \\%）');
  if (/(^|[^\\])#/.test(tex)) issues.push('存在未转义 #（请写作 \\#）');
  if (/[\u0300-\u036f]/.test(tex)) issues.push('包含网页渲染变音字符（如 Ẽ），请改为标准 LaTeX 公式（如 $\\tilde{E}$）');
  if (dollars % 2 === 0) {
    let prose = '';
    let inMath = false;
    for (let i = 0; i < tex.length; i++) {
      if (tex[i] === '\\') {
        const next = tex[i + 1] ?? '';
        if (!inMath) {
          if ('$ _ % # & { } ^'.split(' ').includes(next)) {
            prose += '  ';
          } else {
            prose += tex.slice(i, i + 2);
          }
        }
        i++;
        continue;
      }
      if (tex[i] === '$') {
        inMath = !inMath;
        prose += ' ';
        continue;
      }
      if (!inMath) prose += tex[i];
    }
    for (let pass = 0; pass < 2; pass++) {
      prose = prose.replace(/\\(?:texttt|mname|ref|eqref|cite|label|url|href)\{[^{}]*\}/g, ' ');
    }
    if (/[_^]/.test(prose)) issues.push('存在未置于 $...$ 内的下标 _ 或上标 ^（请用 $...$ 包裹公式，或写作 \\_）');
    if (MATH_CMD_OUTSIDE_DOLLAR_RE.test(prose)) issues.push('存在未置于 $...$ 内的数学命令（如 \\beta / \\nabla / \\log 等，请用 $...$ 包裹）');
  }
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
  private serverBaseState: Record<string, PolishSlotState> = {};
  private dirtySlotIds = new Set<string>();
  private conflictsBySlot = new Map<string, PolishSlotConflict>();
  private failedSaveBySlot = new Map<string, string>();
  private incompatiblePreview: PolishRevisionPreview | null = null;
  private cardSubpanelMode = new Map<string, 'zh' | 'latex' | 'none'>();
  private cardSentenceSplit = new Set<string>();
  private showToolbarMore = false;
  private origCollapsedSlots = new Set<string>();
  private pendingUrlState: {
    project: string | null;
    sec: string | null;
    fig: string | null;
    slot: string | null;
    mode: string | null;
  } | null = null;
  private catalog: PolishPlatformCatalog | null = null;
  private dirty = false;
  private activeSection = 'ALL';
  private activeReviewFilter: 'ALL' | PolishReviewStatus = 'ALL';
  private onlyEdited = false;
  private collapseDone = false;
  private highlightMode: PolishHighlightMode = 'keywords';
  private showDeletions = true;
  private showZhTranslation = true;
  private showFigures = true;
  private focusFigureMode = false;
  private activeFigureFilter = 'ALL';
  private activeSlotFilter = 'ALL';
  private activeProjectForFilter = '';
  private splitLeftPct = DEFAULT_SPLIT_LEFT_PCT;
  private rightCols: 1 | 2 | 3 | 4 = DEFAULT_RIGHT_COLS;
  private allViewLimit = ALL_VIEW_BATCH_STEP;
  private activeFocusSlotId = '';
  private activeAssetBySlot = new Map<string, string>();
  private lightboxEl: HTMLElement | null = null;
  private onKeyDownBound: ((ev: KeyboardEvent) => void) | null = null;
  private diffCache = new Map<string, SlotDiffBundle>();
  private collapsedOverrides = new Map<string, boolean>();
  private localTheme: 'dark' | 'light';
  private openDrawer: 'none' | 'new-project' | 'mount' | 'llm-api' | 'skill-stats' = 'none';
  private statsDocType: PolishDocType | null = null;
  private scoutLog = '';
  private votingBusyKeys = new Set<string>();
  private ingestMode: 'variant' | 'slots' | 'annotations' = 'variant';
  private statusTone: 'idle' | 'ok' | 'err' = 'idle';
  private statusText = '已就绪：待处理段落点击卡片可直接选用；正在处理/已完成段落需点击「点此选用」才会替换编辑框，点击「确认本段完成」将自动保存入库。';
  private lastCompileLog = '';
  private promotedPolishId = '';
  private busy = false;
  private destroyed = false;
  private toastEl: HTMLElement | null = null;
  private toastTimer: number | null = null;
  private copySentenceTimer = new Map<string, number>();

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
      const savedFigs = localStorage.getItem(SHOW_FIGURES_STORAGE_KEY);
      if (savedFigs !== null) this.showFigures = savedFigs !== '0';
      const savedFocus = localStorage.getItem(FOCUS_FIGURE_STORAGE_KEY);
      if (savedFocus !== null) this.focusFigureMode = savedFocus === '1';
      const savedSplit = localStorage.getItem(SPLIT_LEFT_STORAGE_KEY);
      if (savedSplit !== null) this.splitLeftPct = clampSplitPct(Number(savedSplit));
      const savedCols = localStorage.getItem(RIGHT_COLS_STORAGE_KEY);
      if (savedCols !== null) this.rightCols = clampRightCols(Number(savedCols));
    } catch {}
    if (this.embeddedInCity) {
      let saved: string | null = null;
      try { saved = localStorage.getItem('wnc-polish-city-theme'); } catch {}
      this.localTheme = saved === 'light' ? 'light' : 'dark';
    } else {
      this.localTheme = document.documentElement.dataset.panelTheme === 'light' ? 'light' : 'dark';
    }
    const spInit = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    if (spInit && (spInit.has('project') || spInit.has('sec') || spInit.has('fig') || spInit.has('slot') || spInit.has('mode'))) {
      this.pendingUrlState = {
        project: spInit.get('project'),
        sec: spInit.get('sec'),
        fig: spInit.get('fig'),
        slot: spInit.get('slot'),
        mode: spInit.get('mode'),
      };
    }
    const requestedProject = spInit?.get('project') ?? options.initialProjectId;
    const initialMatchesRequested = Boolean(
      options.initialPayload
      && (!requestedProject || options.initialPayload.project_id === requestedProject),
    );
    if (options.initialPayload && initialMatchesRequested) {
      this.hydrateDraft(options.initialPayload);
      this.render();
      void this.refreshLive(requestedProject ?? options.initialPayload.project_id);
    } else {
      const loadingLabel = this.stage === 'draft' ? '正在加载 Manuscript 初稿撰写整理工作台…' : '正在加载 Manuscript 润色定稿工作台…';
      this.host.innerHTML = `<div class="pw-shell pw-embedded"><div class="pw-status-banner">${loadingLabel}</div></div>`;
      void this.refreshLive(requestedProject ?? undefined);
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
    for (const timer of this.copySentenceTimer.values()) {
      window.clearTimeout(timer);
    }
    this.copySentenceTimer.clear();
    this.toastEl?.remove();
    this.toastEl = null;
    this.closeLightbox();
    this.host.replaceChildren();
  }

  private hasVisualAssets(): boolean {
    return Boolean(this.payload?.slots.some((s) => Array.isArray(s.assets) && s.assets.length > 0));
  }

  private closeLightbox() {
    if (this.onKeyDownBound) {
      window.removeEventListener('keydown', this.onKeyDownBound, true);
      this.onKeyDownBound = null;
    }
    this.lightboxEl?.remove();
    this.lightboxEl = null;
  }

  private openLightbox(asset: PolishSlotAsset) {
    if (this.destroyed || typeof document === 'undefined' || !asset.image_url) return;
    this.closeLightbox();
    const overlay = document.createElement('div');
    overlay.className = 'pw-lightbox';
    overlay.dataset.pwTheme = this.currentTheme();
    overlay.innerHTML = `
      <div class="pw-lightbox-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(asset.label)}">
        <div class="pw-lightbox-head">
          <div class="pw-lightbox-title">
            <span class="pw-asset-kind-tag" data-kind="${asset.kind}">${asset.kind === 'table' ? '表格' : '配图'}</span>
            <strong>${escapeHtml(asset.label)}</strong>
          </div>
          <div class="pw-actions">
            <button type="button" class="pw-btn pw-btn-xs" data-lb-zoom>放大 145%</button>
            ${asset.pdf_url ? `<a class="pw-btn pw-btn-xs" href="${escapeHtml(asset.pdf_url)}" target="_blank" rel="noopener">原矢量 PDF ↗</a>` : ''}
            <button type="button" class="pw-btn pw-btn-xs" data-lb-close>关闭 (Esc)</button>
          </div>
        </div>
        <div class="pw-lightbox-stage">
          <img class="pw-lightbox-img" src="${escapeHtml(asset.image_url)}" alt="${escapeHtml(asset.label)}" />
        </div>
        ${asset.caption ? `<div class="pw-lightbox-caption">${escapeHtml(asset.caption)}</div>` : ''}
      </div>
    `;
    const img = overlay.querySelector<HTMLImageElement>('.pw-lightbox-img');
    const zoomBtn = overlay.querySelector<HTMLButtonElement>('[data-lb-zoom]');
    let zoomed = false;
    zoomBtn?.addEventListener('click', () => {
      zoomed = !zoomed;
      img?.classList.toggle('is-zoomed', zoomed);
      if (zoomBtn) zoomBtn.textContent = zoomed ? '适应屏幕' : '放大 145%';
    });
    overlay.querySelector('[data-lb-close]')?.addEventListener('click', () => this.closeLightbox());
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) this.closeLightbox();
    });
    this.onKeyDownBound = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        this.closeLightbox();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound, true);
    document.body.append(overlay);
    this.lightboxEl = overlay;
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
    for (const timer of this.copySentenceTimer.values()) {
      window.clearTimeout(timer);
    }
    this.copySentenceTimer.clear();
    if (durationMs > 0) {
      this.toastTimer = window.setTimeout(() => {
        el.classList.remove('is-visible');
      }, durationMs);
    }
  }

  private shortLabel(src: string): string {
    if (src === 'original') {
      if (this.hasVisualAssets()) return '原文';
      return this.isDraft() ? '写作提纲 / 基线' : '原文';
    }
    if (KNOWN_SHORT_LABELS[src]) return KNOWN_SHORT_LABELS[src];
    const pack = this.payload?.variants[src];
    return pack?.skill_name?.split('(')[0]?.trim().slice(0, 14) || src;
  }

  private variantStyleKey(src: string, idx: number): string {
    if (src === 'original') return 'original';
    if (src === 'academic-humanizer') return 'academic-humanizer';
    if (src === 'anti-defensive-writing' || src === 'anti-defensive-writing-en') return 'anti-defensive-writing';
    if (src === 'zh-academic-paraphraser' || src === 'research-paper-writing') return 'zh-academic-paraphraser';
    if (src === 'sciwrite') return 'skill-teal';
    if (src === 'ml-paper-writing') return 'skill-indigo';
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

  private cloneSlotState(st: PolishSlotState): PolishSlotState {
    return { ...st };
  }

  private captureLiveTextareas() {
    if (!this.payload) return;
    this.host.querySelectorAll<HTMLElement>('.pw-slot-card[id^="slot-"]').forEach((card) => {
      const sid = card.id.slice(5);
      const ta = card.querySelector<HTMLTextAreaElement>('.pw-textarea');
      const st = this.draft[sid];
      if (!ta || !st) return;
      const val = ta.value;
      if (val !== st.final_tex) {
        const slotObj = this.payload?.slots.find((s) => s.id === sid);
        const baseTex = slotObj ? this.getSourceTex(slotObj, st.selected_source) : '';
        st.final_tex = val;
        st.custom_edited = val.trim() !== baseTex.trim();
        st.updated_at = new Date().toISOString();
        if (st.review_status === 'pending') st.review_status = 'editing';
        this.dirtySlotIds.add(sid);
        this.dirty = true;
      }
    });
  }

  private syncUrlState() {
    if (typeof location === 'undefined' || typeof history === 'undefined' || !this.payload) return;
    setPageQuery({
      project: this.payload.project_id || null,
      sec: this.activeSection === 'ALL' ? null : this.activeSection,
      fig: this.activeFigureFilter === 'ALL' ? null : this.activeFigureFilter,
      slot: this.activeFocusSlotId || null,
      mode: this.hasVisualAssets() ? (this.focusFigureMode ? 'single' : 'list') : null,
    });
  }

  private getCardSubpanelMode(slotId: string, src: PolishSourceId, vTex: string, zhText: string): 'zh' | 'latex' | 'none' {
    const key = `${slotId}::${src}`;
    const stored = this.cardSubpanelMode.get(key);
    if (stored) {
      if (stored === 'zh' && !zhText) return 'none';
      return stored;
    }
    if (this.showZhTranslation && Boolean(zhText) && isEnglishProse(vTex)) {
      return 'zh';
    }
    return 'none';
  }

  private getVisibleQueueSlots(): PolishSlotSource[] {
    const payload = this.payload;
    if (!payload) return [];
    const hasFigures = this.hasVisualAssets();
    const groupSlots = payload.slots.filter((s) => {
      const st = this.draft[s.id];
      if (this.activeSection !== 'ALL' && s.section !== this.activeSection) return false;
      if (hasFigures && this.activeFigureFilter !== 'ALL' && (s.figure_tag || '') !== this.activeFigureFilter) return false;
      if (this.activeReviewFilter !== 'ALL' && st?.review_status !== this.activeReviewFilter) return false;
      if (this.onlyEdited && !st?.custom_edited) return false;
      return true;
    });
    if (this.activeSlotFilter !== 'ALL' && !groupSlots.some((s) => s.id === this.activeSlotFilter)) {
      return groupSlots;
    }
    return this.activeSlotFilter === 'ALL'
      ? groupSlots
      : groupSlots.filter((s) => s.id === this.activeSlotFilter);
  }

  private hydrateDraft(
    data: PolishWorkbenchPayload,
    opts?: { preserveDirty?: boolean; savedSlotIds?: string[] },
  ) {
    const prevProjectId = this.activeProjectForFilter;
    const isNewProject = prevProjectId !== data.project_id;
    this.payload = data;
    this.diffCache.clear();
    if (isNewProject) {
      this.dirtySlotIds.clear();
      this.conflictsBySlot.clear();
      this.failedSaveBySlot.clear();
      this.incompatiblePreview = null;
      this.cardSubpanelMode.clear();
      this.cardSentenceSplit.clear();
      this.origCollapsedSlots.clear();
      this.statsDocType = data.doc_type ?? null;
      this.draft = {};
    } else if (opts?.savedSlotIds) {
      for (const sid of opts.savedSlotIds) {
        this.dirtySlotIds.delete(sid);
        this.conflictsBySlot.delete(sid);
        this.failedSaveBySlot.delete(sid);
      }
    }

    for (const s of data.slots) {
      const st = data.state[s.id];
      const normalized: PolishSlotState = st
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
            updated_at: '',
          };
      const keepLocalDirty = !isNewProject && Boolean(opts?.preserveDirty) && this.dirtySlotIds.has(s.id);
      if (!keepLocalDirty || !this.serverBaseState[s.id]) {
        this.serverBaseState[s.id] = this.cloneSlotState(normalized);
      }
      if (!keepLocalDirty) {
        this.draft[s.id] = this.cloneSlotState(normalized);
      }
    }
    this.dirty = this.dirtySlotIds.size > 0;

    if (isNewProject) {
      this.activeProjectForFilter = data.project_id;
      this.activeReviewFilter = 'ALL';
      this.onlyEdited = false;
      this.activeSlotFilter = 'ALL';
      this.allViewLimit = ALL_VIEW_BATCH_STEP;
      const sectionList = [...new Set(data.slots.map((s) => s.section))];
      const figTags = [...new Set(data.slots.map((s) => (s.figure_tag || '').trim()).filter(Boolean))];
      let savedFig: string | null = null;
      try { savedFig = localStorage.getItem(`${ACTIVE_FIG_STORAGE_PREFIX}${data.project_id}`); } catch {}
      if (sectionList.length > 1 && this.hasVisualAssets() && (!savedFig || !figTags.includes(savedFig))) {
        const firstUnfinishedSec = sectionList.find((sec) =>
          data.slots.some((s) => s.section === sec && this.draft[s.id]?.review_status !== 'done'),
        );
        this.activeSection = firstUnfinishedSec ?? sectionList[0];
        this.activeFigureFilter = 'ALL';
      } else if (figTags.length > 0 && this.hasVisualAssets()) {
        this.activeSection = 'ALL';
        if (savedFig && (savedFig === 'ALL' || figTags.includes(savedFig))) {
          this.activeFigureFilter = savedFig;
        } else {
          const firstUnfinishedTag = figTags.find((tag) =>
            data.slots.some((s) => (s.figure_tag || '').trim() === tag && this.draft[s.id]?.review_status !== 'done'),
          );
          this.activeFigureFilter = firstUnfinishedTag ?? figTags[0];
        }
      } else {
        this.activeSection = 'ALL';
        this.activeFigureFilter = 'ALL';
      }

      const urlState = this.pendingUrlState;
      if (urlState && data.slots.length > 0 && (!urlState.project || urlState.project === data.project_id)) {
        const uMode = urlState.mode;
        const uSec = urlState.sec;
        const uFig = urlState.fig;
        const uSlot = urlState.slot;
        const targetSlot = uSlot ? data.slots.find((s) => s.id === uSlot) : undefined;
        if (uMode === 'single' || uMode === 'list') {
          this.focusFigureMode = uMode === 'single';
        }
        if (uSec && (uSec === 'ALL' || data.slots.some((s) => s.section === uSec))) {
          this.activeSection = uSec;
          this.activeFigureFilter = 'ALL';
        } else if (targetSlot && !uFig) {
          this.activeSection = targetSlot.section;
          this.activeFigureFilter = 'ALL';
        }
        if (uFig && (uFig === 'ALL' || data.slots.some((s) => (s.figure_tag || '').trim() === uFig))) {
          this.activeFigureFilter = uFig;
          if (!uSec) this.activeSection = 'ALL';
        }
        if (targetSlot) {
          this.activeFocusSlotId = targetSlot.id;
        }
        this.pendingUrlState = null;
      }
    }

    if (data.slots.length > 0 && (!this.activeFocusSlotId || !data.slots.some((s) => s.id === this.activeFocusSlotId))) {
      const queue = this.getVisibleQueueSlots();
      const firstUnfinished = queue.find((s) => this.draft[s.id]?.review_status !== 'done')
        ?? data.slots.find((s) => this.draft[s.id]?.review_status !== 'done');
      this.activeFocusSlotId = (firstUnfinished ?? queue[0] ?? data.slots[0]).id;
    }
    if (data.project_id && data.slots.length === 0 && this.openDrawer === 'none') {
      this.openDrawer = 'llm-api';
    }
    this.syncUrlState();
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
      const projectChanged = fresh.project_id !== this.payload?.project_id;
      if (!this.dirty || projectChanged) {
        if (projectChanged) {
          this.activeSection = 'ALL';
          this.activeFigureFilter = 'ALL';
          this.activeSlotFilter = 'ALL';
          this.activeReviewFilter = 'ALL';
          this.onlyEdited = false;
          this.collapsedOverrides.clear();
        }
        this.hydrateDraft(fresh, { preserveDirty: !projectChanged });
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
    this.captureLiveTextareas();
    const tex = this.getSourceTex(slot, src);
    this.draft[slot.id] = {
      slot_id: slot.id,
      selected_source: src,
      custom_edited: false,
      review_status: 'editing',
      final_tex: tex,
      updated_at: new Date().toISOString(),
    };
    this.dirtySlotIds.add(slot.id);
    this.collapsedOverrides.set(slot.id, false);
    this.failedSaveBySlot.delete(slot.id);
    this.dirty = true;
    this.render();
  }

  private setReviewStatus(slotId: string, nextStatus: PolishReviewStatus) {
    this.captureLiveTextareas();
    const st = this.draft[slotId];
    if (!st) return;
    if (nextStatus === 'done') {
      void this.confirmSlotDone(slotId, false);
      return;
    }
    st.review_status = nextStatus;
    st.updated_at = new Date().toISOString();
    this.dirtySlotIds.add(slotId);
    this.dirty = true;
    this.failedSaveBySlot.delete(slotId);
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

  private buildDeltaSaveSlots(extraSlots?: Record<string, PolishSlotState>): {
    slots: Record<string, PolishSlotState>;
    baseUpdatedAt: Record<string, string | null>;
    blockedConflictIds: string[];
  } {
    this.captureLiveTextareas();
    const slots: Record<string, PolishSlotState> = {};
    const baseUpdatedAt: Record<string, string | null> = {};
    const blockedConflictIds: string[] = [];
    for (const sid of this.dirtySlotIds) {
      if (this.conflictsBySlot.has(sid)) {
        blockedConflictIds.push(sid);
        continue;
      }
      if (this.draft[sid]) {
        slots[sid] = this.draft[sid];
        baseUpdatedAt[sid] = this.serverBaseState[sid]?.updated_at ?? '';
      }
    }
    if (extraSlots) {
      for (const [sid, st] of Object.entries(extraSlots)) {
        if (this.conflictsBySlot.has(sid)) {
          if (!blockedConflictIds.includes(sid)) blockedConflictIds.push(sid);
          continue;
        }
        slots[sid] = st;
        baseUpdatedAt[sid] = this.serverBaseState[sid]?.updated_at ?? '';
      }
    }
    return { slots, baseUpdatedAt, blockedConflictIds };
  }

  private async confirmSlotDone(slotId: string, advanceNext = false) {
    this.captureLiveTextareas();
    const st = this.draft[slotId];
    const slotObj = this.payload?.slots.find((s) => s.id === slotId);
    if (!st || this.busy) return;
    if (this.conflictsBySlot.has(slotId)) {
      this.statusTone = 'err';
      this.statusText = `段落 ${slotId} 存在未解决的并发冲突，请先在差异面板点击「采用另一窗口版本」或「强制保留我的版本并保存」。`;
      this.showTopNotice(`⚠ ${this.statusText}`, 'err', 5500);
      this.render();
      return;
    }
    if (lintLatexSlot(st.final_tex, slotObj?.kind).length > 0) {
      this.showTopNotice(`段落 ${slotId} 存在 LaTeX 语法提示，请修正后再确认完成。`, 'err', 4500);
      return;
    }
    const queueBefore = this.getVisibleQueueSlots();
    const qIdx = queueBefore.findIndex((s) => s.id === slotId);
    const nextInQueue = qIdx >= 0 && qIdx + 1 < queueBefore.length ? queueBefore[qIdx + 1] : undefined;

    const proposed: PolishSlotState = {
      ...st,
      review_status: 'done',
      updated_at: new Date().toISOString(),
    };
    const revInput = this.host.querySelector<HTMLInputElement>('#pw-rev-name')?.value.trim() ?? '';
    const revisionName = revInput || `确认完成 ${slotId}`;
    const result = await this.postAction(
      {
        action: 'save-draft',
        slots: { [slotId]: proposed },
        baseUpdatedAt: { [slotId]: this.serverBaseState[slotId]?.updated_at ?? '' },
        revisionName,
        confirmSlotId: slotId,
      },
      `正在确认段落 ${slotId} 并自动保存入库…`,
    );
    if (this.destroyed) return;
    if (!result.ok) {
      this.failedSaveBySlot.set(
        slotId,
        result.conflict
          ? '检测到另一窗口先修改了本段：已保留你的编辑与对端已保存版本，请先在冲突卡片决定保留哪个版本。'
          : '保存未成功：已保留当前编辑内容与原状态（未误标完成），请检查网络/服务后重试。',
      );
      this.render();
      return;
    }
    this.collapsedOverrides.delete(slotId);
    this.failedSaveBySlot.delete(slotId);
    if (advanceNext && this.payload) {
      if (nextInQueue) {
        this.activeFocusSlotId = nextInQueue.id;
        this.syncUrlState();
        this.render();
        const sc = this.host.closest<HTMLElement>('.interior-content');
        if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' });
        else window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        this.showTopNotice(`✓ 段落 ${slotId} 已确认完成；已是当前筛选范围最后一段`, 'ok', 4200);
      }
    }
  }

  private applyAll(src: PolishSourceId, scopeSection?: string) {
    this.captureLiveTextareas();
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
    const protectedSlots = targetSlots.filter((s) => {
      const st = this.draft[s.id];
      return Boolean(st?.custom_edited || st?.review_status === 'done');
    });
    const eligibleSlots = targetSlots.filter((s) => {
      const st = this.draft[s.id];
      return !st?.custom_edited && st?.review_status !== 'done';
    });
    const scopeName = scopeSection && scopeSection !== 'ALL' ? `章节「${scopeSection}」` : '全部范围';
    if (eligibleSlots.length === 0) {
      this.statusTone = 'idle';
      this.statusText = `${scopeName}的 ${targetSlots.length} 段均已自定义编辑或已确认完成，已全部自动跳过保护。`;
      this.showTopNotice(this.statusText, 'idle', 4000);
      this.render();
      return;
    }
    const confirmMsg = protectedSlots.length > 0
      ? `确定将${scopeName}中 ${eligibleSlots.length} 个未锁定段落设为「${this.shortLabel(src)}」（将自动跳过并保护 ${protectedSlots.length} 个已手改/已完成段落）吗？`
      : `确定将${scopeName}共 ${eligibleSlots.length} 个段落设为「${this.shortLabel(src)}」吗？`;
    if (!window.confirm(confirmMsg)) {
      return;
    }
    for (const s of eligibleSlots) {
      this.draft[s.id] = {
        slot_id: s.id,
        selected_source: src,
        custom_edited: false,
        review_status: 'editing',
        final_tex: this.getSourceTex(s, src),
        updated_at: new Date().toISOString(),
      };
      this.dirtySlotIds.add(s.id);
      this.collapsedOverrides.delete(s.id);
    }
    this.dirty = this.dirtySlotIds.size > 0;
    this.statusTone = 'ok';
    this.statusText = `已将${scopeName}中 ${eligibleSlots.length} 段切换为「${this.shortLabel(src)}」${protectedSlots.length ? `（已自动跳过保护 ${protectedSlots.length} 段）` : ''}，尚未保存入库。`;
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
    setTxt('#pw-only-edited', `自定义 (${customNow})`);
    setTxt('#pw-custom-count', String(customNow));
    const saveBtn = this.host.querySelector<HTMLButtonElement>('#pw-save-btn');
    if (saveBtn) {
      saveBtn.textContent = `保存入库${this.dirtySlotIds.size ? ` (${this.dirtySlotIds.size}*)` : ''}`;
    }
  }

  private async postAction(body: Record<string, unknown>, busyLabel: string): Promise<{ ok: boolean; conflict?: boolean }> {
    if (this.busy) return { ok: false };
    this.captureLiveTextareas();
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
        conflict?: boolean;
        incompatible?: boolean;
        conflicts?: PolishSlotConflict[];
        preview?: PolishRevisionPreview;
        error?: string;
        log?: string;
        revisionId?: number;
        savedSlotIds?: string[];
        syncedCount?: number;
        slotCount?: number;
        skillId?: string;
        ingestedSlots?: number;
        payload?: PolishWorkbenchPayload;
      };
      if (this.destroyed) return { ok: false };
      if (body.action === 'promote-to-polish') {
        if (!resp.ok || data.ok === false) {
          this.statusTone = 'err';
          this.statusText = data.error || '推入润色工作台失败。';
          this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
          return { ok: false };
        }
        const promotedId = data.payload?.project_id ?? '';
        this.promotedPolishId = promotedId;
        this.statusTone = 'ok';
        this.statusText = `已将当前初稿定本推入润色工作台（新建润色项目：${data.payload?.title ?? promotedId}），可点击顶部「前往润色工作台 →」继续多 Skill 润色。`;
        this.showTopNotice(`✓ 已推入润色工作台：${promotedId}`, 'ok', 6000);
        return { ok: true };
      }
      if (data.conflict && Array.isArray(data.conflicts)) {
        for (const c of data.conflicts) {
          this.conflictsBySlot.set(c.slot_id, c);
        }
        if (data.payload) {
          this.hydrateDraft(data.payload, { preserveDirty: true });
        }
        this.statusTone = 'err';
        this.statusText = data.error || '检测到并发编辑冲突，已拦截覆盖并保留双方版本。';
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 7000);
        return { ok: false, conflict: true };
      }
      if (data.incompatible && data.preview) {
        this.incompatiblePreview = data.preview;
        if (data.payload) {
          this.hydrateDraft(data.payload, { preserveDirty: true });
        }
        this.statusTone = 'err';
        this.statusText = data.error || '历史快照与当前槽位结构不兼容，已阻止覆盖并转为只读预览。';
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 7000);
        return { ok: false };
      }
      if (body.action === 'preview-revision' && data.preview) {
        this.incompatiblePreview = data.preview;
        this.statusTone = 'idle';
        this.statusText = `正在只读预览历史快照 #${data.preview.revision_id}（当前草稿与 .tex 均未改动）。`;
        return { ok: true };
      }
      if (data.payload) {
        const savedIds = Array.isArray(data.savedSlotIds)
          ? data.savedSlotIds
          : confirmSlotId
            ? [confirmSlotId]
            : (body.action === 'restore-revision' || body.action === 'sync-from-tex')
              ? data.payload.slots.map((s) => s.id)
              : Object.keys((body.slots as Record<string, unknown> | undefined) ?? {});
        const preserveDirty = body.action !== 'restore-revision' && body.action !== 'sync-from-tex';
        this.hydrateDraft(data.payload, { preserveDirty, savedSlotIds: savedIds });
      }
      if (data.log) this.lastCompileLog = data.log;
      if (!resp.ok || data.ok === false) {
        this.statusTone = 'err';
        this.statusText = data.error || '操作失败，请检查提示或编译日志。';
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
        return { ok: false };
      }
      if (body.action === 'update-doc-type') {
        this.statusTone = 'ok';
        this.statusText = `已将该稿件归类为「${POLISH_DOC_TYPE_META[this.payload?.doc_type ?? 'en-paper-main'].label}」，各卡片 Skill 频率与推荐阵容已切换至该类口径。`;
        this.statsDocType = this.payload?.doc_type ?? null;
        this.showTopNotice(`✓ 已切换文档类型为「${POLISH_DOC_TYPE_META[this.payload?.doc_type ?? 'en-paper-main'].label}」`, 'ok', 3600);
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
          : `已增量保存入 SQLite 版本库（版本 #${data.revisionId ?? '—'}），未修改段落与并发窗口保持独立合并。`;
        this.showTopNotice(
          confirmSlotId
            ? `✓ 段落 ${confirmSlotId} 已确认完成并自动保存（快照 #${data.revisionId ?? '—'} · SQLite + .tex）`
            : `✓ 已增量保存入库（快照 #${data.revisionId ?? '—'} · SQLite + .tex）`,
          'ok',
          4500,
        );
      } else if (body.action === 'compile-pdf') {
        this.statusTone = 'ok';
        this.statusText = `零大模型本地 XeLaTeX 编译成功！定稿 PDF（${this.payload?.output_pdf_size_kb ?? 0} KB）与 .tex 均已刷新。`;
        this.showTopNotice(`✓ 本地 PDF 编译成功（${this.payload?.output_pdf_size_kb ?? 0} KB）`, 'ok', 5000);
      } else if (body.action === 'restore-revision') {
        this.incompatiblePreview = null;
        this.dirtySlotIds.clear();
        this.dirty = false;
        this.statusTone = 'ok';
        this.statusText = `已从 SQLite 恢复历史版本 #${body.revisionId} 并重建本地定稿 .tex。`;
        this.showTopNotice(`✓ 已恢复历史版本 #${body.revisionId}`, 'ok', 4200);
      } else if (body.action === 'sync-from-tex') {
        this.dirtySlotIds.clear();
        this.dirty = false;
        this.statusTone = 'ok';
        this.statusText = `已从本地定稿 .tex 反向同步完成（检出 ${data.syncedCount ?? 0} 处本地手动修改并写入 SQLite）。`;
        this.showTopNotice(`✓ 已从本地 .tex 同步（检出 ${data.syncedCount ?? 0} 处改动）`, 'ok', 4200);
      }
      return { ok: true };
    } catch (err) {
      if (this.destroyed) return { ok: false };
      this.statusTone = 'err';
      this.statusText = `请求失败：${err instanceof Error ? err.message : String(err)}`;
      this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
      return { ok: false };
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

    if (this.openDrawer === 'skill-stats') {
      const analytics = this.payload.skill_analytics;
      const activeDt: PolishDocType = this.statsDocType ?? this.payload.doc_type ?? 'en-paper-main';
      const bucket = analytics?.by_doc_type?.[activeDt];
      const skillsList = bucket?.skills ?? [];
      const discovery = analytics?.discovery;
      const keepList = bucket?.lineup?.keep_skills ?? [];
      const exploreList = bucket?.lineup?.explore_candidates ?? [];
      const replaceList = bucket?.lineup?.replace_candidates ?? [];
      const fmtList = (arr: string[]) => (arr.length
        ? arr.map((sid) => `<code class="pw-skill-id-chip">${escapeHtml(sid)}</code>`).join(' ')
        : '<span class="pw-muted-note">暂无</span>');
      return `
        <section class="pw-drawer" aria-label="Skill 采纳频率、推荐阵容与外部候选发现">
          <div class="pw-drawer-head">
            <strong>多写作 Skills 分类型采纳统计与定期发现中心（总控路由：<code>academic-writing-hub</code>）</strong>
            <button type="button" class="pw-btn" data-close-drawer>收起</button>
          </div>
          <div class="pw-pills" role="tablist" aria-label="按文档类型查看 Skill 统计">
            ${ALL_POLISH_DOC_TYPES.map((dt) => {
              const info = analytics?.by_doc_type?.[dt];
              return `<button type="button" class="pw-pill" data-stats-doctype="${dt}" aria-pressed="${String(activeDt === dt)}">${escapeHtml(POLISH_DOC_TYPE_META[dt].label)} <span class="pw-sec-count">${info?.reviewed_slots ?? 0}段</span></button>`;
            }).join('')}
          </div>
          <div class="pw-stats-lineup-bar">
            <div><span class="pw-muted-note">类型说明：</span><strong>${escapeHtml(POLISH_DOC_TYPE_META[activeDt].hint)}</strong>（已核验 <strong>${bucket?.reviewed_slots ?? 0}</strong> 段 · ${bucket?.project_count ?? 0} 个工作台）</div>
            <div class="pw-stats-lineup-row">
              <span><strong>保留主力：</strong>${fmtList(keepList)}</span>
              <span><strong>建议探索：</strong>${fmtList(exploreList)}</span>
              <span><strong>低频可换（曝光≥20、采纳&lt;5%、0👍）：</strong>${fmtList(replaceList)}</span>
            </div>
          </div>
          ${skillsList.length ? `
            <div class="pw-stats-table-wrap">
              <table class="pw-skill-stats-table">
                <thead>
                  <tr>
                    <th>Skill ID</th>
                    <th>定位建议</th>
                    <th>本类基座采纳率</th>
                    <th>直用率（未手改）</th>
                    <th>👍 推荐</th>
                    <th>综合分</th>
                  </tr>
                </thead>
                <tbody>
                  ${skillsList.map((s) => `
                    <tr>
                      <td><code>${escapeHtml(s.skill_id)}</code> <span class="pw-muted-note">${escapeHtml(s.skill_name.split('(')[0].trim())}</span></td>
                      <td><span class="pw-skill-stat-chip" data-tier="${s.tier}">${escapeHtml(s.tier_label)}</span></td>
                      <td>${Math.round(s.adoption_rate * 100)}% (${s.adopted}/${s.exposed})</td>
                      <td>${s.adopted > 0 ? `${Math.round(s.direct_rate * 100)}% (${s.direct_adopted}/${s.adopted})` : '—'}</td>
                      <td>👍 ${s.thumbs_up}</td>
                      <td><code>${s.score.toFixed(3)}</code></td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          ` : `<p class="pw-muted-note">当前「${escapeHtml(POLISH_DOC_TYPE_META[activeDt].label)}」尚无已完成（done）或已点赞（👍）样本。勾选「✓ 确认本段完成」或点击卡片上的 👍 后，此处与总控账本 <code>academic-writing-hub/references/skill-usage-stats.json</code> 将自动刷新。</p>`}
          <div class="pw-discovery-box">
            <div class="pw-drawer-head">
              <div>
                <strong>外部 GitHub / 生态新写作 Skills 待审候选池</strong>
                <span class="pw-muted-note">（最近检索：${discovery?.updated_at ? escapeHtml(discovery.updated_at.slice(0, 19).replace('T', ' ')) : '尚未检索'} · 需人工审核后引入，绝不静默自动安装）</span>
              </div>
              <button type="button" class="pw-btn pw-btn-primary" id="pw-scout-skills-btn" ${this.busy ? 'disabled' : ''}>🔍 立即检索 GitHub 新写作 Skills</button>
            </div>
            ${this.scoutLog ? `<pre class="pw-code-box" style="max-height:110px;">${escapeHtml(this.scoutLog)}</pre>` : ''}
            ${discovery && discovery.items.length ? `
              <div class="pw-discovery-list">
                ${discovery.items.slice(0, 12).map((item) => `
                  <div class="pw-discovery-item" data-status="${item.status}">
                    <div class="pw-discovery-main">
                      <div>
                        <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener"><strong>${escapeHtml(item.repo)}</strong> ↗</a>
                        <span class="pw-badge">★ ${item.stars}</span>
                        <span class="pw-badge">${item.status === 'installed' ? '✓ 已在本地库' : item.status === 'dismissed' ? '已忽略' : '待审核'}</span>
                      </div>
                      <p class="pw-muted-note">${escapeHtml(item.description || '无仓库简介')}</p>
                    </div>
                    <div class="pw-actions">
                      ${item.status !== 'installed' ? `<button type="button" class="pw-btn pw-btn-xs" data-discovery-toggle="${escapeHtml(item.id)}" data-next-status="${item.status === 'dismissed' ? 'pending' : 'dismissed'}">${item.status === 'dismissed' ? '恢复待审' : '暂不引入'}</button>` : ''}
                    </div>
                  </div>`).join('')}
              </div>
            ` : `<p class="pw-muted-note">待审候选池为空；点击上方「🔍 立即检索 GitHub 新写作 Skills」可扫描社区学术写作 SKILL.md 仓库，或使用 <code>/schedule</code> 定期运行 <code>scout_writing_skills.py</code>。</p>`}
          </div>
          <p class="pw-muted-note">已挂载本地统计账本：<code>${escapeHtml(analytics?.ledger_path || 'academic-writing-hub/references/skill-usage-stats.json')}</code></p>
        </section>`;
    }

    if (this.openDrawer === 'new-project') {
      return `
        <section class="pw-drawer">
          <div class="pw-drawer-head">
            <strong>${isDraft ? '新建初稿整理项目（预留多 Skill 候选初稿槽位与零模型本地编译接口）' : '新建润色定稿项目（预留零模型槽位与大模型输入接口）'}</strong>
            <button type="button" class="pw-btn" data-close-drawer>收起</button>
          </div>
          <form id="pw-new-project-form" class="pw-form-grid">
            <label>${isDraft ? '初稿项目标题 *' : '稿件标题 *'}<input name="title" class="pw-input" required maxlength="120" placeholder="${isDraft ? '如：DyIM-CHRL IEEE Transactions 英文初稿整理' : '如：IEEE ToG 初稿润色与定稿'}" /></label>
            <label>文档风格 / 统计类型
              <select name="doc_type" class="pw-select">
                ${ALL_POLISH_DOC_TYPES.map((dt) => `<option value="${dt}">${escapeHtml(POLISH_DOC_TYPE_META[dt].label)}</option>`).join('')}
              </select>
            </label>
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

  private renderConflictPanel(slotId: string): string {
    const conflict = this.conflictsBySlot.get(slotId);
    const errMsg = this.failedSaveBySlot.get(slotId);
    if (!conflict && !errMsg) return '';
    if (!conflict && errMsg) {
      return `
        <div class="pw-save-error-bar" data-slot-err="${escapeHtml(slotId)}">
          <span>⚠ ${escapeHtml(errMsg)}</span>
          <div class="pw-actions">
            <button type="button" class="pw-btn pw-btn-xs pw-btn-confirm" data-retry-confirm="${escapeHtml(slotId)}">重试确认完成</button>
          </div>
        </div>`;
    }
    if (!conflict) return '';
    const srv = conflict.server;
    const cli = conflict.client;
    return `
      <div class="pw-conflict-panel" data-conflict-slot="${escapeHtml(slotId)}">
        <div class="pw-conflict-head">
          <strong>⚠ 并发保存冲突（${escapeHtml(slotId)}）：另一窗口已先提交了更新，已拦截覆盖并保留双方版本</strong>
          <div class="pw-actions">
            <button type="button" class="pw-btn pw-btn-xs" data-conflict-copy="${escapeHtml(slotId)}">复制我的版本</button>
            <button type="button" class="pw-btn pw-btn-xs pw-btn-editing" data-conflict-take-server="${escapeHtml(slotId)}">采用另一窗口版本</button>
            <button type="button" class="pw-btn pw-btn-xs pw-btn-primary" data-conflict-force="${escapeHtml(slotId)}">强制保留我的版本并保存</button>
          </div>
        </div>
        <div class="pw-conflict-cols">
          <div class="pw-conflict-col">
            <div class="pw-conflict-col-head"><span>我的待保存版本</span><span>${escapeHtml(this.shortLabel(cli.selected_source))} · ${escapeHtml(REVIEW_STATUS_META[cli.review_status].label)}</span></div>
            <pre class="pw-conflict-pre">${escapeHtml(cli.final_tex)}</pre>
          </div>
          <div class="pw-conflict-col">
            <div class="pw-conflict-col-head"><span>另一窗口已入库版本 (${escapeHtml(srv.updated_at.slice(11, 19) || '最新')})</span><span>${escapeHtml(this.shortLabel(srv.selected_source))} · ${escapeHtml(REVIEW_STATUS_META[srv.review_status].label)}</span></div>
            <pre class="pw-conflict-pre">${escapeHtml(srv.final_tex)}</pre>
          </div>
        </div>
      </div>`;
  }

  private renderIncompatiblePreviewBox(): string {
    const pv = this.incompatiblePreview;
    if (!pv) return '';
    return `
      <section class="pw-drawer pw-preview-rev-drawer" aria-label="历史快照只读预览">
        <div class="pw-drawer-head">
          <strong>${pv.compatible ? '历史快照只读预览' : '⚠ 历史快照结构不兼容（只读预览，未修改当前草稿与 .tex）'} · #${pv.revision_id} ${escapeHtml(pv.name)}</strong>
          <button type="button" class="pw-btn pw-btn-xs" id="pw-close-rev-preview">关闭预览</button>
        </div>
        <p class="pw-muted-note">
          快照概况：${escapeHtml(pv.summary)} ｜ 槽位重合 ${pv.matched_count}/${pv.current_count}（快照共 ${pv.snapshot_count} 段）
          ${pv.missing_in_snapshot.length ? `｜ 缺少当前槽位：${escapeHtml(pv.missing_in_snapshot.slice(0, 8).join(', '))}${pv.missing_in_snapshot.length > 8 ? '…' : ''}` : ''}
        </p>
        <div class="pw-rev-preview-list">
          ${pv.sample_slots.map((item) => `
            <div class="pw-rev-preview-item">
              <div class="pw-rev-preview-meta">
                <code>${escapeHtml(item.slot_id)}</code>
                <span>${escapeHtml(this.shortLabel(item.selected_source))}</span>
                <span>${escapeHtml(REVIEW_STATUS_META[item.review_status].label)}</span>
              </div>
              <div class="pw-rev-preview-tex">${escapeHtml(item.final_tex)}${item.final_tex.length >= 260 ? '…' : ''}</div>
            </div>`).join('')}
        </div>
      </section>`;
  }

  private render() {
    if (!this.payload) return;
    this.captureLiveTextareas();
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
      if (lintLatexSlot(st.final_tex, s.kind).length > 0) lintErrors++;
      if (st.review_status === 'done') doneCount++;
      else if (st.review_status === 'editing') editingCount++;
      else pendingCount++;
    }

    const revNameInput = this.host.querySelector<HTMLInputElement>('#pw-rev-name');
    const savedRevName = revNameInput?.value ?? '';
    const revSelect = this.host.querySelector<HTMLSelectElement>('#pw-rev-select');
    const savedRevSel = revSelect?.value ?? '';
    const scrollEl = this.host.closest<HTMLElement>('.interior-content');
    const savedScrollTop = scrollEl ? scrollEl.scrollTop : window.scrollY;
    const savedCardScrolls = new Map<string, { proseTop: number; origTextTop: number; origSubTop: number; assetTabsLeft: number }>();
    this.host.querySelectorAll<HTMLElement>('.pw-slot-card[id^="slot-"]').forEach((cardEl) => {
      savedCardScrolls.set(cardEl.id, {
        proseTop: cardEl.querySelector<HTMLElement>('.pw-exp-prose-pane')?.scrollTop ?? 0,
        origTextTop: cardEl.querySelector<HTMLElement>('.pw-exp-orig-pane .pw-var-text')?.scrollTop ?? 0,
        origSubTop: cardEl.querySelector<HTMLElement>('.pw-exp-orig-pane .pw-var-subpanel')?.scrollTop ?? 0,
        assetTabsLeft: cardEl.querySelector<HTMLElement>('.pw-asset-tabs')?.scrollLeft ?? 0,
      });
    });

    const theme = this.currentTheme();
    const isDraft = this.isDraft();
    const hasProject = Boolean(payload.project_id);
    const standaloneBase = isDraft ? '/experiment-panels/manuscript-draft-workbench/' : '/experiment-panels/report-polish-workbench/';
    const urlQueryStr = (() => {
      const sp = new URLSearchParams();
      if (hasProject) sp.set('project', payload.project_id);
      if (this.activeSection !== 'ALL') sp.set('sec', this.activeSection);
      if (this.activeFigureFilter !== 'ALL') sp.set('fig', this.activeFigureFilter);
      if (this.activeFocusSlotId) sp.set('slot', this.activeFocusSlotId);
      if (this.hasVisualAssets()) sp.set('mode', this.focusFigureMode ? 'single' : 'list');
      return sp.toString();
    })();
    const standaloneHref = urlQueryStr ? `${standaloneBase}?${urlQueryStr}` : standaloneBase;

    const sharedPeers = payload.shared_peers ?? [];
    const sharedPolishPeer = sharedPeers.find((p) => p.stage === 'polish');
    const sharedDraftPeer = sharedPeers.find((p) => p.stage === 'draft');
    const primarySharedPeer = isDraft ? sharedPolishPeer : sharedDraftPeer;
    const sharedPeerHref = primarySharedPeer
      ? (() => {
          const sp = new URLSearchParams();
          sp.set('project', primarySharedPeer.id);
          if (this.activeSection !== 'ALL') sp.set('sec', this.activeSection);
          if (this.activeFigureFilter !== 'ALL') sp.set('fig', this.activeFigureFilter);
          if (this.activeFocusSlotId) sp.set('slot', this.activeFocusSlotId);
          if (this.hasVisualAssets()) sp.set('mode', this.focusFigureMode ? 'single' : 'list');
          if (this.embeddedInCity) {
            return `/?${sp.toString()}${sceneHash(primarySharedPeer.stage === 'polish' ? polishWorkbenchScene : draftWorkbenchScene)}`;
          }
          const base = primarySharedPeer.stage === 'polish'
            ? '/experiment-panels/report-polish-workbench/'
            : '/experiment-panels/manuscript-draft-workbench/';
          return `${base}?${sp.toString()}`;
        })()
      : '';

    const peerScene = isDraft ? polishWorkbenchScene : draftWorkbenchScene;
    const peerLabel = isDraft ? '润色台' : '初稿台';
    const currentScene = isDraft ? draftWorkbenchScene : polishWorkbenchScene;
    const promotedHref = this.promotedPolishId
      ? (this.embeddedInCity
          ? `/?project=${encodeURIComponent(this.promotedPolishId)}${sceneHash(polishWorkbenchScene)}`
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

    const annotatedCount = payload.annotations
      ? payload.slots.filter((s) => Boolean(payload.annotations?.slots[s.id])).length
      : 0;
    const hasZhTranslations = payload.slots.some((s) => Boolean(s.original_zh?.trim()))
      || Object.values(payload.variants).some((v) => Object.values(v.slots).some((sv) => Boolean(sv.zh?.trim())));
    const hasFigures = this.hasVisualAssets();
    const figureGroups: { tag: string; total: number; done: number; editing: number; hasCand: boolean }[] = [];
    if (hasFigures) {
      const byTag = new Map<string, { tag: string; total: number; done: number; editing: number; hasCand: boolean }>();
      for (const s of payload.slots) {
        if (this.activeSection !== 'ALL' && s.section !== this.activeSection) continue;
        const tag = (s.figure_tag || '').trim();
        if (!tag) continue;
        let g = byTag.get(tag);
        if (!g) {
          g = { tag, total: 0, done: 0, editing: 0, hasCand: false };
          byTag.set(tag, g);
          figureGroups.push(g);
        }
        g.total++;
        const st = this.draft[s.id];
        if (st?.review_status === 'done') g.done++;
        else if (st?.review_status === 'editing') g.editing++;
        if (payload.variant_order.some((vid) => Boolean(payload.variants[vid]?.slots?.[s.id]?.tex))) {
          g.hasCand = true;
        }
      }
      if (this.activeFigureFilter !== 'ALL' && !byTag.has(this.activeFigureFilter)) {
        this.activeFigureFilter = 'ALL';
        this.activeSlotFilter = 'ALL';
      }
    }
    const activeFigIdx = this.activeFigureFilter === 'ALL'
      ? -1
      : figureGroups.findIndex((g) => g.tag === this.activeFigureFilter);
    const prevFigTag = activeFigIdx > 0 ? figureGroups[activeFigIdx - 1].tag : null;
    const nextFigTag = activeFigIdx >= 0 && activeFigIdx < figureGroups.length - 1 ? figureGroups[activeFigIdx + 1].tag : null;

    const groupSlots = payload.slots.filter((s) => {
      const st = this.draft[s.id];
      if (this.activeSection !== 'ALL' && s.section !== this.activeSection) return false;
      if (hasFigures && this.activeFigureFilter !== 'ALL' && (s.figure_tag || '') !== this.activeFigureFilter) return false;
      if (this.activeReviewFilter !== 'ALL' && st?.review_status !== this.activeReviewFilter) return false;
      if (this.onlyEdited && !st?.custom_edited) return false;
      return true;
    });
    if (this.activeSlotFilter !== 'ALL' && !groupSlots.some((s) => s.id === this.activeSlotFilter)) {
      this.activeSlotFilter = 'ALL';
    }
    const visibleSlots = this.activeSlotFilter === 'ALL'
      ? groupSlots
      : groupSlots.filter((s) => s.id === this.activeSlotFilter);

    const isFocusFigureView = hasFigures && this.focusFigureMode;
    if (visibleSlots.length > 0 && !visibleSlots.some((s) => s.id === this.activeFocusSlotId)) {
      const nextUnfinished = visibleSlots.find((s) => this.draft[s.id]?.review_status !== 'done');
      this.activeFocusSlotId = (nextUnfinished ?? visibleSlots[0]).id;
    }
    let renderSlots = visibleSlots;
    let remainingInAllView = 0;
    let focusIdx = -1;
    let prevFocusSlot: PolishSlotSource | null = null;
    let nextFocusSlot: PolishSlotSource | null = null;
    if (isFocusFigureView && visibleSlots.length > 0) {
      focusIdx = visibleSlots.findIndex((s) => s.id === this.activeFocusSlotId);
      if (focusIdx < 0) {
        focusIdx = 0;
        this.activeFocusSlotId = visibleSlots[0].id;
      }
      prevFocusSlot = focusIdx > 0 ? visibleSlots[focusIdx - 1] : null;
      nextFocusSlot = focusIdx < visibleSlots.length - 1 ? visibleSlots[focusIdx + 1] : null;
      renderSlots = [visibleSlots[focusIdx]];
    } else if (hasFigures && this.activeFigureFilter === 'ALL' && this.activeSlotFilter === 'ALL' && visibleSlots.length > this.allViewLimit) {
      const focusPos = visibleSlots.findIndex((s) => s.id === this.activeFocusSlotId);
      if (focusPos >= this.allViewLimit) {
        this.allViewLimit = focusPos + 1;
      }
      renderSlots = visibleSlots.slice(0, this.allViewLimit);
      remainingInAllView = visibleSlots.length - renderSlots.length;
    }

    const showBanner = this.statusTone !== 'idle' || lintErrors > 0;
    this.syncUrlState();

    this.host.innerHTML = `
      <div class="pw-shell ${this.embeddedInCity ? 'pw-embedded' : 'pw-standalone'}${this.highlightMode === 'off' ? ' pw-diff-off' : ''}${this.showDeletions ? '' : ' pw-hide-del'}" data-pw-theme="${theme}" data-hl-mode="${this.highlightMode}" data-pw-stage="${this.stage}" style="--pw-split-left:${this.splitLeftPct}%;--pw-right-cols:${this.rightCols};">
        <header class="pw-topbar">
          <div class="pw-topbar-inner">
            <div class="pw-row pw-row-compact">
              <div class="pw-project-bar">
                <span class="pw-stage-pill" data-stage="${this.stage}">${isDraft ? '初稿' : '润色'}</span>
                <select id="pw-project-select" class="pw-select pw-project-select" aria-label="${isDraft ? '选择初稿整理项目' : '选择稿件润色项目'}">
                  ${payload.projects.length
                    ? payload.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === payload.project_id ? 'selected' : ''}>${escapeHtml(p.title)} (${p.slot_count}段·${p.variant_count}版)</option>`).join('')
                    : `<option value="">${isDraft ? '尚无初稿项目' : '尚无润色项目'}</option>`}
                </select>
                ${hasProject ? `
                  <select id="pw-doctype-select" class="pw-select pw-doctype-select" aria-label="当前文档风格与统计类型" title="切换当前稿件的统计归类，控制每张卡片的历史采纳率与推荐阵容">
                    ${ALL_POLISH_DOC_TYPES.map((dt) => `<option value="${dt}" ${dt === (payload.doc_type ?? 'en-paper-main') ? 'selected' : ''}>类型：${escapeHtml(POLISH_DOC_TYPE_META[dt].shortLabel)}</option>`).join('')}
                  </select>` : ''}
                ${primarySharedPeer ? `<a class="pw-btn pw-btn-shared" href="${escapeHtml(sharedPeerHref)}" title="与「${escapeHtml(primarySharedPeer.title)}」共用同一主稿目录与 .tex，自动开启并发冲突拦截">⇄ 共享${primarySharedPeer.stage === 'polish' ? '润色台' : '初稿台'} ↗</a>` : ''}
                <span class="pw-progress-chips" aria-label="${isDraft ? '初稿整理完成统计' : '校稿完成统计'}">
                  <span class="pw-review-chip" data-status="done">✓<strong id="pw-stat-done">${doneCount}</strong></span>
                  <span class="pw-review-chip" data-status="editing">●<strong id="pw-stat-editing">${editingCount}</strong></span>
                  <span class="pw-review-chip" data-status="pending">○<strong id="pw-stat-pending">${pendingCount}</strong></span>
                </span>
              </div>

              <div class="pw-actions">
                <button type="button" class="pw-btn pw-btn-save" id="pw-save-btn" ${this.busy || !hasProject || !payload.slots.length ? 'disabled' : ''}>保存入库${this.dirtySlotIds.size ? ` (${this.dirtySlotIds.size}*)` : ''}</button>
                <button type="button" class="pw-btn pw-btn-primary" id="pw-compile-btn" ${this.busy || !hasProject || !payload.slots.length || lintErrors > 0 ? 'disabled' : ''}>编译 PDF</button>
                ${hasProject && payload.output_pdf_exists
                  ? `<a class="pw-btn pw-btn-ok" href="${payload.output_pdf_url}&t=${Date.now()}" target="_blank" rel="noopener">PDF (${payload.output_pdf_size_kb} KB) ↗</a>`
                  : ''}
                <div class="pw-hl-switch" id="pw-hl-mode-group" role="group" aria-label="高亮标注模式切换">
                  <button type="button" class="pw-hl-seg" data-hl-mode="keywords" aria-pressed="${String(this.highlightMode === 'keywords')}" title="关键字建议">建议</button>
                  <button type="button" class="pw-hl-seg" data-hl-mode="detailed" aria-pressed="${String(this.highlightMode === 'detailed')}" title="详细逐字校对">对比</button>
                  <button type="button" class="pw-hl-seg" data-hl-mode="off" aria-pressed="${String(this.highlightMode === 'off')}" title="纯净无高亮">净</button>
                </div>
                ${hasFigures ? `
                <div class="pw-hl-switch" id="pw-right-cols-group" role="group" aria-label="右侧多 Skill 方案列数切换">
                  ${([1, 2, 3, 4] as const).map((n) => `<button type="button" class="pw-hl-seg" data-right-cols="${n}" aria-pressed="${String(this.rightCols === n)}">${n}列</button>`).join('')}
                </div>
                <div class="pw-hl-switch" id="pw-view-mode-group" role="group" aria-label="逐段精修视图切换">
                  <button type="button" class="pw-hl-seg" data-focus-mode="list" aria-pressed="${String(!this.focusFigureMode)}">列表</button>
                  <button type="button" class="pw-hl-seg" data-focus-mode="single" aria-pressed="${String(this.focusFigureMode)}">单段</button>
                </div>` : ''}
                <button type="button" class="pw-btn" data-toggle-drawer="skill-stats" aria-pressed="${String(this.openDrawer === 'skill-stats')}" title="查看各文档类型 Skill 采纳频率、推荐阵容与 GitHub 待审新 Skills">Skills统计</button>
                <button type="button" class="pw-btn" id="pw-more-toggle" aria-expanded="${String(this.showToolbarMore)}">${this.showToolbarMore ? '收起工具 ▴' : '更多工具 ▾'}</button>
                ${this.embeddedInCity
                  ? `<a class="pw-btn" href="${standaloneHref}" target="_blank" rel="noopener" title="在新标签页打开宽屏工作台">宽屏 ↗</a>`
                  : `<a class="pw-btn" href="/${sceneHash(currentScene)}">← 城市</a>`}
                <button type="button" class="pw-btn" id="pw-theme-toggle">${theme === 'dark' ? '浅色' : '深色'}</button>
              </div>
            </div>

            ${this.showToolbarMore ? `
              <div class="pw-more-drawer" id="pw-more-drawer">
                <div class="pw-row">
                  <div class="pw-actions">
                    <button type="button" class="pw-btn" data-toggle-drawer="new-project" aria-pressed="${String(this.openDrawer === 'new-project')}">${isDraft ? '+ 新建初稿' : '+ 新建稿件'}</button>
                    <button type="button" class="pw-btn" data-toggle-drawer="mount" aria-pressed="${String(this.openDrawer === 'mount')}" ${hasProject ? '' : 'disabled'}>挂载 (${payload.attachments.length})</button>
                    <button type="button" class="pw-btn" data-toggle-drawer="llm-api" aria-pressed="${String(this.openDrawer === 'llm-api')}">大模型接口</button>
                    <input type="text" id="pw-rev-name" class="pw-input" placeholder="版本备注（可选）" value="${escapeHtml(savedRevName)}" style="width:150px;" />
                    <button type="button" class="pw-btn" id="pw-sync-btn" ${this.busy || !hasProject || !payload.slots.length ? 'disabled' : ''}>从本地 .tex 同步</button>
                    ${isDraft && !sharedPolishPeer ? `<button type="button" class="pw-btn pw-btn-promote" id="pw-promote-btn" ${this.busy || !hasProject || !payload.slots.length || lintErrors > 0 ? 'disabled' : ''}>推入润色工作台 →</button>` : ''}
                    ${promotedHref ? `<a class="pw-btn pw-btn-ok" href="${promotedHref}">前往新润色台 ↗</a>` : ''}
                    ${hasProject && payload.output_tex_url ? `<a class="pw-btn" href="${payload.output_tex_url}" target="_blank" rel="noopener">下载 .tex ↓</a>` : ''}
                  </div>
                  <div class="pw-actions">
                    ${hasFigures ? `
                    <label class="pw-collapse-switch">
                      <input type="checkbox" id="pw-figures-toggle" ${this.showFigures ? 'checked' : ''} />
                      <span>图表对照</span>
                    </label>` : ''}
                    ${hasZhTranslations ? `
                    <label class="pw-collapse-switch">
                      <input type="checkbox" id="pw-zh-toggle" ${this.showZhTranslation ? 'checked' : ''} />
                      <span>默认中文</span>
                    </label>` : ''}
                    <label class="pw-collapse-switch">
                      <input type="checkbox" id="pw-collapse-done-switch" ${this.collapseDone ? 'checked' : ''} />
                      <span>收起已完成</span>
                    </label>
                    <select id="pw-rev-select" class="pw-select" aria-label="SQLite 历史版本" style="max-width:220px;">
                      ${payload.revisions.length
                        ? payload.revisions.map((r) => `<option value="${r.id}" ${String(r.id) === savedRevSel ? 'selected' : ''}>#${r.id} ${escapeHtml(r.name)} (${escapeHtml(r.summary)})</option>`).join('')
                        : '<option value="">尚无历史快照</option>'}
                    </select>
                    <button type="button" class="pw-btn" id="pw-preview-rev-btn" ${this.busy || !payload.revisions.length ? 'disabled' : ''}>只读预览</button>
                    <button type="button" class="pw-btn" id="pw-restore-btn" ${this.busy || !payload.revisions.length ? 'disabled' : ''}>恢复快照</button>
                    ${this.embeddedInCity
                      ? `<a class="pw-btn" href="/${sceneHash(roadmapScene)}">路线图</a><a class="pw-btn" href="/${sceneHash(peerScene)}">${peerLabel}</a><a class="pw-btn" href="/experiment-panels/">实验面板</a>`
                      : `<a class="pw-btn" href="/${sceneHash(peerScene)}">${peerLabel}</a><a class="pw-btn" href="/experiment-panels/">实验面板</a><a class="pw-btn" href="/${sceneHash(panelScene)}">Laboratory</a><a class="pw-btn" href="/">白夜城</a>`}
                  </div>
                </div>
                ${(payload.description || payload.attachments.length) ? `
                  <div class="pw-more-meta">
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
                ${payload.slots.length ? `
                  <div class="pw-more-meta">
                    <div class="pw-actions">
                      <span style="font-size:12px;color:var(--pw-muted);">
                        选用分布：${sources.map((src) => `${escapeHtml(this.shortLabel(src))} <strong>${counts.get(src) ?? 0}</strong>`).join(' · ')} · 自定义 <strong id="pw-custom-count">${customCount}</strong>
                      </span>
                      ${sources.map((src) => `<button type="button" class="pw-btn pw-btn-xs" data-bulk="${escapeHtml(src)}" title="默认保护并跳过已手改或已完成段落">${this.activeSection !== 'ALL' ? '本章全选' : '全篇全选'}${escapeHtml(this.shortLabel(src))}</button>`).join('')}
                    </div>
                    <div class="pw-diff-bar" aria-label="关键改动高亮图例">
                      ${this.highlightMode === 'keywords' ? `
                        <div class="pw-diff-legend">
                          <span class="pw-diff-mode-tag">大模型关键字建议（${annotatedCount}/${payload.slots.length}段）</span>
                          <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="issue">${isDraft ? '基线缺口' : '原文痛点'}</mark></span>
                          <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="term">${isDraft ? '核心表述' : '精准替换'}</mark></span>
                          <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="logic">逻辑增效</mark></span>
                          <span class="pw-diff-swatch"><mark class="pw-kw" data-kw-kind="concise">精炼流畅</mark></span>
                        </div>
                      ` : this.highlightMode === 'detailed' ? `
                        <div class="pw-diff-toggles">
                          <span class="pw-diff-mode-tag">详细逐字校对</span>
                          <label class="pw-diff-switch">
                            <input type="checkbox" id="pw-diff-deletions-switch" ${this.showDeletions ? 'checked' : ''} />
                            <span>显示删减</span>
                          </label>
                        </div>
                        <div class="pw-diff-legend">
                          <span class="pw-diff-swatch"><mark class="pw-diff-rep">改写</mark></span>
                          <span class="pw-diff-swatch"><mark class="pw-diff-ins">新增</mark></span>
                          <span class="pw-diff-swatch"><del class="pw-diff-del">删去</del></span>
                          <span class="pw-diff-swatch"><mark class="pw-diff-rewrite">整句重构</mark></span>
                        </div>
                      ` : `<span class="pw-diff-tip">纯净阅读模式已开启。</span>`}
                    </div>
                  </div>` : ''}
              </div>` : ''}
          </div>
        </header>

        <main class="pw-main">
          ${this.renderDrawer()}
          ${this.renderIncompatiblePreviewBox()}

          ${showBanner ? `
            <div class="pw-status-banner" data-tone="${this.statusTone}">
              <span>${escapeHtml(this.statusText)}${lintErrors > 0 ? ` ｜ 存在 ${lintErrors} 处 LaTeX 语法待修正，修正后可编译。` : ''}</span>
              <span style="font-size:11.5px;opacity:.85;">零大模型本地编译：<code>python workbench/compile_report.py</code></span>
            </div>` : ''}

          ${payload.slots.length ? `
            <section class="pw-nav-compact" aria-label="章节与图表导航">
              <div class="pw-nav-top-line">
                <div class="pw-pills pw-pills-scroll" id="pw-section-pills" aria-label="分章节导航">
                  ${sections.map((sec) => {
                    if (sec === 'ALL') {
                      return `<button type="button" class="pw-pill" data-sec="ALL" aria-pressed="${String(this.activeSection === 'ALL')}">全章 ${doneCount}/${payload.slots.length}</button>`;
                    }
                    const sp = sectionProgress.get(sec) ?? { total: 0, done: 0, editing: 0 };
                    const secDone = sp.total > 0 && sp.done === sp.total;
                    return `<button type="button" class="pw-pill ${secDone ? 'pw-pill-sec-done' : ''}" data-sec="${escapeHtml(sec)}" aria-pressed="${String(this.activeSection === sec)}">${secDone ? '✓ ' : ''}${escapeHtml(sec)} <span class="pw-sec-count">${sp.done}/${sp.total}</span></button>`;
                  }).join('')}
                </div>
                <div class="pw-pills" id="pw-review-pills">
                  <button type="button" class="pw-pill" data-review-filter="ALL" aria-pressed="${String(this.activeReviewFilter === 'ALL')}">全部</button>
                  <button type="button" class="pw-pill" data-review-filter="pending" data-status="pending" id="pw-pill-pending" aria-pressed="${String(this.activeReviewFilter === 'pending')}">待处理 (${pendingCount})</button>
                  <button type="button" class="pw-pill" data-review-filter="editing" data-status="editing" id="pw-pill-editing" aria-pressed="${String(this.activeReviewFilter === 'editing')}">正在处理 (${editingCount})</button>
                  <button type="button" class="pw-pill" data-review-filter="done" data-status="done" id="pw-pill-done" aria-pressed="${String(this.activeReviewFilter === 'done')}">已完成 (${doneCount})</button>
                  <button type="button" class="pw-pill" id="pw-only-edited" aria-pressed="${String(this.onlyEdited)}">自定义 (${customCount})</button>
                </div>
              </div>
              ${hasFigures && figureGroups.length > 0 ? `
                <div class="pw-fig-bar-compact">
                  <div class="pw-fig-strip" id="pw-fig-strip">
                    <button type="button" class="pw-fig-chip" data-fig-filter="ALL" data-active="${String(this.activeFigureFilter === 'ALL')}">${this.activeSection === 'ALL' ? `全部图表 (${payload.slots.length})` : `本节全部 (${sectionProgress.get(this.activeSection)?.total ?? groupSlots.length})`}</button>
                    ${figureGroups.map((g) => {
                      const stKey: PolishReviewStatus = g.done === g.total ? 'done' : (g.editing > 0 || g.done > 0 ? 'editing' : 'pending');
                      const meta = REVIEW_STATUS_META[stKey];
                      const isCurr = this.activeFigureFilter === g.tag;
                      return `<button type="button" class="pw-fig-chip" data-fig-filter="${escapeHtml(g.tag)}" data-status="${stKey}" data-active="${String(isCurr)}" title="${escapeHtml(`${g.tag}：共 ${g.total} 段（已完成 ${g.done}/${g.total}）`)}">
                        <span class="pw-fig-chip-dot">${meta.icon}</span>
                        <span>${escapeHtml(g.tag)}</span>
                        <span class="pw-sec-count">${g.done}/${g.total}</span>
                      </button>`;
                    }).join('')}
                  </div>
                  <div class="pw-actions pw-nav-pager">
                    ${this.activeSection !== 'ALL' ? `
                      <button type="button" class="pw-btn pw-btn-xs" data-jump-sec="${escapeHtml(prevSec ?? '')}" ${prevSec ? '' : 'disabled'}>← 上章</button>
                      <button type="button" class="pw-btn pw-btn-xs" data-jump-sec="${escapeHtml(nextSec ?? '')}" ${nextSec ? '' : 'disabled'}>下章 →</button>` : ''}
                    ${this.activeFigureFilter !== 'ALL' ? `
                      <button type="button" class="pw-btn pw-btn-xs" data-fig-filter="${escapeHtml(prevFigTag ?? '')}" ${prevFigTag ? '' : 'disabled'}>← 上图</button>
                      <button type="button" class="pw-btn pw-btn-xs" data-fig-filter="${escapeHtml(nextFigTag ?? '')}" ${nextFigTag ? '' : 'disabled'}>下图 →</button>` : ''}
                    ${isFocusFigureView && visibleSlots.length > 0 ? `
                      <button type="button" class="pw-btn pw-btn-xs" data-focus-slot="${escapeHtml(prevFocusSlot?.id ?? '')}" ${prevFocusSlot ? '' : 'disabled'}>← 上一段${prevFocusSlot ? ` (${escapeHtml(prevFocusSlot.id)})` : ''}</button>
                      <span class="pw-fig-nav-pos">${focusIdx + 1} / ${visibleSlots.length}</span>
                      ${nextFocusSlot
                        ? `<button type="button" class="pw-btn pw-btn-xs" data-focus-slot="${escapeHtml(nextFocusSlot.id)}">下一段 (${escapeHtml(nextFocusSlot.id)}) →</button>`
                        : nextFigTag
                          ? `<button type="button" class="pw-btn pw-btn-xs pw-btn-primary" data-fig-filter="${escapeHtml(nextFigTag)}">本图末段 · 下一图 (${escapeHtml(nextFigTag)}) →</button>`
                          : nextSec
                            ? `<button type="button" class="pw-btn pw-btn-xs pw-btn-primary" data-jump-sec="${escapeHtml(nextSec)}">本节末段 · 下一章 →</button>`
                            : '<span class="pw-fig-scope-end">✓ 已至本范围末段</span>'}` : ''}
                  </div>
                </div>
                ${groupSlots.length > 0 ? `
                  <div class="pw-slot-strip" id="pw-slot-strip" aria-label="段落队列直达（保留上下段顺序）">
                    <span class="pw-slot-strip-label">段序直达 (${groupSlots.length})：</span>
                    ${groupSlots.map((s, gIdx) => {
                      const stKey: PolishReviewStatus = this.draft[s.id]?.review_status ?? 'pending';
                      const meta = REVIEW_STATUS_META[stKey];
                      const shortT = s.label.length > 14 ? `${s.label.slice(0, 14)}…` : s.label;
                      const isFocused = this.activeFocusSlotId === s.id;
                      return `<button type="button" class="pw-slot-chip" data-jump-slot="${escapeHtml(s.id)}" data-status="${stKey}" data-active="${String(isFocused)}" title="${escapeHtml(`${s.id} (${gIdx + 1}/${groupSlots.length}) · ${s.label}`)}">
                        <span class="pw-fig-chip-dot">${meta.icon}</span>
                        <strong>${escapeHtml(s.id)}</strong>
                        <span>${escapeHtml(shortT)}</span>
                      </button>`;
                    }).join('')}
                  </div>` : ''}` : ''}
            </section>` : `
            <section class="pw-empty-box">
              <h3>${isDraft
                ? (hasProject ? '当前初稿项目尚无段落槽位，等待多 Skill 写作结果接入' : '欢迎使用初稿撰写整理工作台（多 Skill 对比与初稿定本拼装）')
                : '当前稿件尚无段落槽位，等待外部大模型任务接入'}</h3>
              <p>${isDraft
                ? '与润色工作台保持同一套 <code>slots_source.json</code> + <code>variants/&lt;skill_id&gt;.json</code> + <code>annotations.json</code> 接口规范。'
                : '本房间不直接运行大模型；请在「更多工具 → 大模型接口」中复制任务提示词或导入 JSON。'}</p>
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
          ${remainingInAllView > 0 ? `
            <div class="pw-load-more-bar">
              <span>已按需加载前 <strong>${renderSlots.length}</strong> / ${visibleSlots.length} 段（还有 ${remainingInAllView} 段未挂载以保持流畅；也可点击上方图号/段号直达）</span>
              <div class="pw-actions">
                <button type="button" class="pw-btn pw-btn-primary" id="pw-load-more-btn">+ 加载下 ${Math.min(ALL_VIEW_BATCH_STEP, remainingInAllView)} 段</button>
                <button type="button" class="pw-btn" id="pw-load-all-btn">展开剩余全部 (${remainingInAllView} 段)</button>
              </div>
            </div>` : ''}
        </main>
      </div>
    `;

    const slotsHost = this.host.querySelector<HTMLElement>('#pw-slots-host')!;
    if (visibleSlots.length === 0 && payload.slots.length > 0) {
      slotsHost.innerHTML = '<div class="pw-empty-box"><p>当前筛选条件下暂无匹配段落，可点击上方「全章」或「全部」查看全部段落。</p></div>';
    } else {
      for (const slot of renderSlots) {
        slotsHost.append(this.buildSlotCard(slot, sources, isFocusFigureView, visibleSlots.length > 1 || isFocusFigureView));
      }
    }

    this.wireEvents();
    this.host.querySelectorAll<HTMLTextAreaElement>('.pw-slot-card .pw-textarea').forEach((ta) => {
      autoSizeTextarea(ta);
    });
    requestAnimationFrame(() => {
      if (this.destroyed) return;
      this.host.querySelectorAll<HTMLTextAreaElement>('.pw-slot-card .pw-textarea').forEach((ta) => {
        autoSizeTextarea(ta);
      });
    });
    if (scrollEl) {
      scrollEl.scrollTop = savedScrollTop;
    } else if (window.scrollY !== savedScrollTop) {
      window.scrollTo({ top: savedScrollTop, behavior: 'instant' as ScrollBehavior });
    }
    this.host.querySelectorAll<HTMLElement>('.pw-slot-card[id^="slot-"]').forEach((cardEl) => {
      const saved = savedCardScrolls.get(cardEl.id);
      if (!saved) return;
      const prosePane = cardEl.querySelector<HTMLElement>('.pw-exp-prose-pane');
      if (prosePane && saved.proseTop > 0) prosePane.scrollTop = saved.proseTop;
      const origText = cardEl.querySelector<HTMLElement>('.pw-exp-orig-pane .pw-var-text');
      if (origText && saved.origTextTop > 0) origText.scrollTop = saved.origTextTop;
      const origSub = cardEl.querySelector<HTMLElement>('.pw-exp-orig-pane .pw-var-subpanel');
      if (origSub && saved.origSubTop > 0) origSub.scrollTop = saved.origSubTop;
      const assetTabs = cardEl.querySelector<HTMLElement>('.pw-asset-tabs');
      if (assetTabs && saved.assetTabsLeft > 0) assetTabs.scrollLeft = saved.assetTabsLeft;
    });
  }

  /** Re-render while preserving the clicked control's viewport Y position so stationary cursors stay aligned. */
  private renderWithAnchoredControl(anchorEl: HTMLElement, selector: string) {
    const beforeTop = anchorEl.getBoundingClientRect().top;
    this.render();
    const afterEl = this.host.querySelector<HTMLElement>(selector);
    if (!afterEl) return;

    const measureDy = () => afterEl.getBoundingClientRect().top - beforeTop;
    let dy = measureDy();

    if (Math.abs(dy) > 0.5) {
      const prosePane = afterEl.closest<HTMLElement>('.pw-exp-prose-pane');
      if (prosePane) {
        if (prosePane.scrollHeight > prosePane.clientHeight + 1) {
          prosePane.scrollTop = Math.max(0, prosePane.scrollTop + dy);
          dy = measureDy();
        }
        // If expanding pushed the button down past the current internal scroll runway of a sticky prose pane,
        // extend internal bottom padding just enough to absorb the expansion without growing the outer split box.
        if (dy > 0.5 && prosePane.scrollHeight + 2 >= prosePane.clientHeight) {
          const curPadBottom = Number.parseFloat(getComputedStyle(prosePane).paddingBottom) || 0;
          prosePane.style.paddingBottom = `${Math.ceil(curPadBottom + dy + 24)}px`;
          prosePane.scrollTop = Math.max(0, prosePane.scrollTop + dy);
          dy = measureDy();
        }
      }
    }

    if (Math.abs(dy) > 0.5) {
      const scrollEl = this.host.closest<HTMLElement>('.interior-content');
      const prevOuter = scrollEl ? scrollEl.scrollTop : window.scrollY;
      const nextOuter = Math.max(0, prevOuter + dy);
      if (scrollEl) {
        scrollEl.scrollTop = nextOuter;
      } else {
        window.scrollTo({ top: nextOuter, behavior: 'instant' as ScrollBehavior });
      }
      const residual = measureDy();
      if (Math.abs(residual - dy) < 0.5) {
        if (scrollEl) scrollEl.scrollTop = prevOuter;
        else window.scrollTo({ top: prevOuter, behavior: 'instant' as ScrollBehavior });
      }
    }

    afterEl.focus({ preventScroll: true });
  }

  private wireEvents() {
    if (!this.payload) return;
    const payload = this.payload;

    this.host.querySelector<HTMLSelectElement>('#pw-doctype-select')?.addEventListener('change', (ev) => {
      const nextDocType = (ev.target as HTMLSelectElement).value as PolishDocType;
      if (!nextDocType || nextDocType === payload.doc_type) return;
      void this.postAction({ action: 'update-doc-type', docType: nextDocType }, '正在更新文档统计类型并同步推荐频率…');
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-stats-doctype]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dt = btn.dataset.statsDoctype as PolishDocType;
        if (!dt) return;
        this.statsDocType = dt;
        this.render();
      });
    });

    this.host.querySelector('#pw-scout-skills-btn')?.addEventListener('click', async () => {
      if (this.busy) return;
      this.busy = true;
      this.render();
      try {
        const resp = await fetch(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'scout-writing-skills' }),
        });
        const data = (await resp.json()) as { ok?: boolean; log?: string; discovery?: PolishSkillAnalyticsPayload['discovery']; error?: string };
        if (this.destroyed) return;
        if (data.discovery && this.payload?.skill_analytics) {
          this.payload.skill_analytics.discovery = data.discovery;
        }
        this.scoutLog = data.log || data.error || '';
        this.showTopNotice(data.ok ? `✓ 已检索 GitHub 写作 Skills（候选池 ${data.discovery?.items.length ?? 0} 项）` : `⚠ 检索未完全成功：${data.error || '请查看日志'}`, data.ok ? 'ok' : 'err', 4500);
      } catch (err) {
        if (!this.destroyed) {
          this.scoutLog = err instanceof Error ? err.message : String(err);
          this.showTopNotice('⚠ 检索 GitHub 失败，请检查网络或代理', 'err', 4500);
        }
      } finally {
        if (!this.destroyed) {
          this.busy = false;
          this.render();
        }
      }
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-discovery-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const itemId = btn.dataset.discoveryToggle;
        const nextStatus = btn.dataset.nextStatus === 'dismissed' ? 'dismissed' : 'pending';
        if (!itemId || this.busy) return;
        try {
          const resp = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'update-discovered-skill', itemId, status: nextStatus }),
          });
          const data = (await resp.json()) as { ok?: boolean; discovery?: PolishSkillAnalyticsPayload['discovery'] };
          if (!this.destroyed && data.discovery && this.payload?.skill_analytics) {
            this.payload.skill_analytics.discovery = data.discovery;
            this.render();
          }
        } catch {}
      });
    });

    this.host.querySelector<HTMLSelectElement>('#pw-project-select')?.addEventListener('change', (ev) => {
      const nextId = (ev.target as HTMLSelectElement).value;
      if (!nextId || nextId === payload.project_id) return;
      if (this.dirty && !window.confirm('当前稿件有未保存的编辑，切换项目将放弃未保存改动，确定切换吗？')) {
        (ev.target as HTMLSelectElement).value = payload.project_id;
        return;
      }
      this.dirty = false;
      this.dirtySlotIds.clear();
      this.openDrawer = 'none';
      this.pendingUrlState = null;
      if (typeof location !== 'undefined' && typeof history !== 'undefined') {
        setPageQuery({ project: nextId, sec: null, fig: null, slot: null, mode: null });
      }
      void this.refreshLive(nextId);
    });

    this.host.querySelector('#pw-more-toggle')?.addEventListener('click', () => {
      this.showToolbarMore = !this.showToolbarMore;
      this.render();
    });

    this.host.querySelector('#pw-close-rev-preview')?.addEventListener('click', () => {
      this.incompatiblePreview = null;
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-toggle-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.toggleDrawer as 'new-project' | 'mount' | 'llm-api' | 'skill-stats';
        this.openDrawer = this.openDrawer === target ? 'none' : target;
        if (this.openDrawer === 'mount') void this.ensureCatalog();
        if (this.openDrawer === 'skill-stats' && !this.statsDocType) {
          this.statsDocType = this.payload?.doc_type ?? 'en-paper-main';
        }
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
      this.cardSubpanelMode.clear();
      try { localStorage.setItem(ZH_TRANS_STORAGE_KEY, this.showZhTranslation ? '1' : '0'); } catch {}
      this.render();
    });

    this.host.querySelector<HTMLInputElement>('#pw-figures-toggle')?.addEventListener('change', (ev) => {
      this.showFigures = (ev.target as HTMLInputElement).checked;
      try { localStorage.setItem(SHOW_FIGURES_STORAGE_KEY, this.showFigures ? '1' : '0'); } catch {}
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-right-cols-group [data-right-cols]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextCols = clampRightCols(Number(btn.dataset.rightCols));
        if (nextCols === this.rightCols) return;
        this.rightCols = nextCols;
        try { localStorage.setItem(RIGHT_COLS_STORAGE_KEY, String(nextCols)); } catch {}
        const shell = this.host.querySelector<HTMLElement>('.pw-shell');
        shell?.style.setProperty('--pw-right-cols', String(nextCols));
        this.host.querySelectorAll<HTMLButtonElement>('#pw-right-cols-group [data-right-cols]').forEach((b) => {
          b.setAttribute('aria-pressed', String(Number(b.dataset.rightCols) === nextCols));
        });
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-view-mode-group [data-focus-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFocus = btn.dataset.focusMode === 'single';
        if (nextFocus === this.focusFigureMode) return;
        this.focusFigureMode = nextFocus;
        try { localStorage.setItem(FOCUS_FIGURE_STORAGE_KEY, nextFocus ? '1' : '0'); } catch {}
        this.render();
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-fig-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.figFilter || 'ALL';
        if (!tag) return;
        this.activeFigureFilter = tag;
        this.activeSlotFilter = 'ALL';
        this.allViewLimit = ALL_VIEW_BATCH_STEP;
        const firstMatch = tag === 'ALL'
          ? payload.slots.find((s) => this.activeSection === 'ALL' || s.section === this.activeSection)
          : payload.slots.find((s) => (s.figure_tag || '') === tag && (this.activeSection === 'ALL' || s.section === this.activeSection));
        if (firstMatch) this.activeFocusSlotId = firstMatch.id;
        try {
          if (payload.project_id) localStorage.setItem(`${ACTIVE_FIG_STORAGE_PREFIX}${payload.project_id}`, tag);
        } catch {}
        this.render();
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-slot-strip [data-jump-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.jumpSlot;
        if (!sid) return;
        this.activeFocusSlotId = sid;
        this.activeSlotFilter = 'ALL';
        this.collapsedOverrides.set(sid, false);
        const q = this.getVisibleQueueSlots();
        const pos = q.findIndex((s) => s.id === sid);
        if (!this.focusFigureMode && pos >= this.allViewLimit) {
          this.allViewLimit = pos + 1;
        }
        this.render();
        if (!this.focusFigureMode) {
          const targetEl = this.host.querySelector<HTMLElement>(`#slot-${CSS.escape(sid)}`);
          targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    this.host.querySelector('#pw-load-more-btn')?.addEventListener('click', () => {
      this.allViewLimit += ALL_VIEW_BATCH_STEP;
      this.render();
    });

    this.host.querySelector('#pw-load-all-btn')?.addEventListener('click', () => {
      this.allViewLimit = payload.slots.length + 10;
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-focus-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.focusSlot;
        if (!sid) return;
        this.activeFocusSlotId = sid;
        this.collapsedOverrides.set(sid, false);
        if (!this.focusFigureMode) {
          this.render();
          const targetEl = this.host.querySelector<HTMLElement>(`#slot-${CSS.escape(sid)}`);
          targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        this.render();
      });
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
        doc_type: String(fd.get('doc_type') ?? '') || undefined,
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
      const delta = this.buildDeltaSaveSlots();
      if (delta.blockedConflictIds.length > 0) {
        this.statusTone = 'err';
        this.statusText = `存在未解决并发冲突（${delta.blockedConflictIds.join(', ')}），请先在对应段落差异面板选择保留或采用后再保存。`;
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
        this.render();
        return;
      }
      void this.postAction(
        { action: 'save-draft', slots: delta.slots, baseUpdatedAt: delta.baseUpdatedAt, revisionName: name },
        '正在增量写入 SQLite（仅保存改动段落）并更新本地定稿 .tex…',
      );
    });

    this.host.querySelector('#pw-compile-btn')?.addEventListener('click', () => {
      const name = this.host.querySelector<HTMLInputElement>('#pw-rev-name')?.value ?? '';
      const delta = this.buildDeltaSaveSlots();
      if (delta.blockedConflictIds.length > 0) {
        this.statusTone = 'err';
        this.statusText = `存在未解决并发冲突（${delta.blockedConflictIds.join(', ')}），已阻止编译；请先在对应段落差异面板处理冲突。`;
        this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
        this.render();
        return;
      }
      void this.postAction(
        { action: 'compile-pdf', slots: delta.slots, baseUpdatedAt: delta.baseUpdatedAt, revisionName: name },
        '正在增量保存并执行本地双轮 XeLaTeX 编译…',
      );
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
        const delta = this.buildDeltaSaveSlots();
        if (delta.blockedConflictIds.length > 0) {
          this.statusTone = 'err';
          this.statusText = `存在未解决并发冲突（${delta.blockedConflictIds.join(', ')}），请先处理后再推入。`;
          this.showTopNotice(`⚠ ${this.statusText}`, 'err', 6000);
          this.render();
          return;
        }
        const preRes = await this.postAction(
          { action: 'save-draft', slots: delta.slots, baseUpdatedAt: delta.baseUpdatedAt, revisionName: '推入润色前自动保存' },
          '正在先保存当前初稿改动…',
        );
        if (!preRes.ok) return;
      }
      await this.postAction({ action: 'promote-to-polish' }, '正在将初稿定本推进至润色定稿工作台…');
    });

    this.host.querySelector('#pw-preview-rev-btn')?.addEventListener('click', () => {
      const id = Number(this.host.querySelector<HTMLSelectElement>('#pw-rev-select')?.value);
      if (Number.isFinite(id) && id > 0) {
        void this.postAction({ action: 'preview-revision', revisionId: id }, `正在只读读取历史快照 #${id}…`);
      }
    });

    this.host.querySelector('#pw-restore-btn')?.addEventListener('click', () => {
      const id = Number(this.host.querySelector<HTMLSelectElement>('#pw-rev-select')?.value);
      if (Number.isFinite(id) && id > 0) {
        void this.postAction({ action: 'restore-revision', revisionId: id }, `正在校验兼容性并尝试恢复历史版本 #${id}…`);
      }
    });

    this.host.querySelectorAll<HTMLButtonElement>('#pw-section-pills [data-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeSection = btn.dataset.sec || 'ALL';
        this.activeFigureFilter = 'ALL';
        this.activeSlotFilter = 'ALL';
        this.allViewLimit = ALL_VIEW_BATCH_STEP;
        this.render();
      });
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-jump-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.jumpSec;
        if (target) {
          this.activeSection = target;
          this.activeFigureFilter = 'ALL';
          this.activeSlotFilter = 'ALL';
          this.allViewLimit = ALL_VIEW_BATCH_STEP;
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
    const computed = buildSlotMultiSkillDiff(slot.original_tex, variantInputs, payload.ref_map);
    this.diffCache.set(slot.id, computed);
    return computed;
  }

  private renderSlotVisualPane(slot: PolishSlotSource): string {
    const assets = slot.assets ?? [];
    if (!this.showFigures || assets.length === 0) return '';
    const selectedId = this.activeAssetBySlot.get(slot.id) ?? assets[0].id;
    const active = assets.find((a) => a.id === selectedId) ?? assets[0];
    const manuscriptPageUrl = active.manuscript_page && this.payload?.output_pdf_url
      ? `${this.payload.output_pdf_url}#page=${active.manuscript_page}`
      : '';
    return `
      <aside class="pw-asset-pane" aria-label="${escapeHtml(slot.figure_tag || slot.id)} 对应图表对照">
        <div class="pw-asset-head">
          <div class="pw-asset-tabs" role="tablist">
            ${assets.map((asset) => `
              <button type="button" class="pw-asset-tab" role="tab" data-select-asset="${escapeHtml(asset.id)}" aria-selected="${String(asset.id === active.id)}">
                <span class="pw-asset-kind-tag" data-kind="${asset.kind}">${asset.kind === 'table' ? '表' : '图'}</span>
                <span>${escapeHtml(asset.label)}</span>
              </button>`).join('')}
          </div>
          <div class="pw-actions">
            ${active.image_url ? `<button type="button" class="pw-btn pw-btn-xs" data-open-lightbox="${escapeHtml(active.id)}">放大</button>` : ''}
            ${active.pdf_url ? `<a class="pw-btn pw-btn-xs" href="${escapeHtml(active.pdf_url)}" target="_blank" rel="noopener">原 PDF ↗</a>` : ''}
            ${manuscriptPageUrl ? `<a class="pw-btn pw-btn-xs" href="${escapeHtml(manuscriptPageUrl)}" target="_blank" rel="noopener">整稿 p.${active.manuscript_page} ↗</a>` : ''}
          </div>
        </div>
        ${active.image_url ? `
          <div class="pw-asset-frame" data-open-lightbox="${escapeHtml(active.id)}" title="点击全屏放大查看清晰图表">
            <img class="pw-asset-img" src="${escapeHtml(active.image_url)}" alt="${escapeHtml(active.label)}" loading="lazy" decoding="async" />
            <span class="pw-asset-zoom-hint">点击放大</span>
          </div>` : `
          <div class="pw-asset-missing">
            <p>暂无位图预览，可点击上方「原 PDF ↗」查看矢量原图。</p>
          </div>`}
        ${(active.caption || active.elements_hint) ? `
          <details class="pw-asset-cap-fold">
            <summary>查看原图注 / 核对提示</summary>
            <div class="pw-asset-cap-body">
              ${active.elements_hint ? `<p style="margin:0 0 4px;"><span class="pw-asset-hint-tag">核对提示</span>${escapeHtml(active.elements_hint)}</p>` : ''}
              ${active.caption ? `<p style="margin:0;"><span class="pw-asset-caption-tag">图注</span>${escapeHtml(active.caption)}</p>` : ''}
            </div>
          </details>` : ''}
      </aside>
    `;
  }

  private buildSlotCard(slot: PolishSlotSource, sources: PolishSourceId[], isFocusFigureView = false, canAdvanceNext = false): HTMLElement {
    const payload = this.payload!;
    const isDraft = this.isDraft();
    const st = this.draft[slot.id];
    const origLen = formatLengthLabel(slot.original_tex);
    const curLen = formatLengthLabel(st.final_tex);
    const lintIssues = lintLatexSlot(st.final_tex, slot.kind);
    const collapsed = isFocusFigureView ? false : this.isSlotCollapsed(slot.id);
    const reviewStatus = st.review_status;
    const reviewMeta = REVIEW_STATUS_META[reviewStatus];
    const cardLocked = reviewStatus !== 'pending';
    const snippet = plainText(st.final_tex).slice(0, 110);
    const diffBundle = !collapsed && this.highlightMode === 'detailed' ? this.getSlotDiff(slot, sources) : null;
    const slotAnn = !collapsed && this.highlightMode === 'keywords' ? payload.annotations?.slots[slot.id] ?? null : null;
    const hasCardAssets = this.showFigures && Array.isArray(slot.assets) && slot.assets.length > 0;
    const conflictOrErrHtml = this.renderConflictPanel(slot.id);
    const origCardFolded = this.origCollapsedSlots.has(slot.id);

    const card = document.createElement('article');
    card.className = `pw-slot-card${hasCardAssets ? ' pw-slot-has-assets' : ''}`;
    card.id = `slot-${slot.id}`;
    card.dataset.reviewStatus = reviewStatus;
    card.dataset.collapsed = String(collapsed);
    const activeStyle = this.variantStyleKey(st.selected_source, Math.max(0, sources.indexOf(st.selected_source) - 1));

    const splitSentencesByCard = new Map<string, string[]>();

    const renderVariantCard = (src: PolishSourceId, idx: number): string => {
      const pack = src === 'original' ? null : payload.variants[src];
      const vSlot = src === 'original' ? null : pack?.slots?.[slot.id];
      const vTex = src === 'original' ? slot.original_tex : (vSlot?.tex ?? '');
      const zhText = src === 'original' ? (slot.original_zh ?? '').trim() : (vSlot?.zh ?? '').trim();
      const available = src === 'original' || Boolean(vTex);
      const active = st.selected_source === src;
      const styleKey = this.variantStyleKey(src, Math.max(0, idx - 1));
      const note = src === 'original'
        ? (hasCardAssets ? '当前论文章节基准原文' : (isDraft ? '当前段落写作提纲 / 基线草稿' : '当前基准原文'))
        : (vSlot?.note || (available ? pack?.summary || '' : (isDraft ? '待本轮精修推入该图候选稿…' : '等待外部大模型任务写入…')));
      const stat = this.highlightMode === 'detailed' && src !== 'original' ? diffBundle?.stats[src] : undefined;
      const statBits: string[] = [];
      if (stat) {
        if (stat.replaces > 0) statBits.push(`改${stat.replaces}`);
        if (stat.inserts > 0) statBits.push(`增${stat.inserts}`);
        if (stat.deletes > 0) statBits.push(`删${stat.deletes}`);
        if (stat.rewrites > 0) statBits.push(`重构${stat.rewrites}句`);
      }
      const kwList = this.highlightMode === 'keywords' ? (slotAnn?.highlights?.[src] ?? []) : [];
      const cardKey = `${slot.id}::${src}`;
      const isSplit = available && this.cardSentenceSplit.has(cardKey);
      const subMode = this.getCardSubpanelMode(slot.id, src, vTex, zhText);
      const sentences = isSplit ? splitLatexSentences(vTex) : [];
      if (isSplit) splitSentencesByCard.set(src, sentences);

      const renderedBody = !available
        ? `<em style="color:var(--pw-muted)">${isDraft ? '当前尚未推入本图精修稿；确认前一张图后将逐图精修并实时更新至此。' : '等待外部大模型任务通过接口写入该段润色结果…'}</em>`
        : isSplit
          ? `<div class="pw-split-sent-list" data-split-list-src="${escapeHtml(src)}">
              ${sentences.map((sentTex, sIdx) => {
                const sentHtml = this.highlightMode === 'keywords'
                  ? renderKeywordHighlightsHtml(sentTex, kwList, payload.ref_map)
                  : renderTexPreviewHtml(sentTex, payload.ref_map);
                return `
                  <button type="button" class="pw-split-sent-item" data-split-copy-src="${escapeHtml(src)}" data-split-copy-idx="${sIdx}" title="点击复制第 ${sIdx + 1} 句 LaTeX 源码">
                    <span class="pw-split-sent-num">${sIdx + 1}</span>
                    <span class="pw-split-sent-body">${sentHtml}</span>
                    <span class="pw-split-sent-copy" data-copy-badge>复制 LaTeX</span>
                  </button>`;
              }).join('')}
            </div>`
          : this.highlightMode === 'keywords'
            ? renderKeywordHighlightsHtml(vTex, kwList, payload.ref_map)
            : this.highlightMode === 'detailed'
              ? (src === 'original'
                  ? (diffBundle?.originalHtml || renderTexPreviewHtml(vTex, payload.ref_map))
                  : (diffBundle?.variantsHtml[src] || renderTexPreviewHtml(vTex, payload.ref_map)))
              : renderTexPreviewHtml(vTex, payload.ref_map);

      const zhBtnLabel = !zhText
        ? '无中文对照'
        : (subMode === 'zh' ? '收起中文对照 ▴' : '展开中文对照 ▾');
      const latexBtnLabel = subMode === 'latex' ? '收起 LaTeX 对照 ▴' : '展开 LaTeX 对照 ▾';
      const splitBtnLabel = isSplit ? '还原整段 ▴' : '句子拆分 ▾';

      const subpanelHtml = subMode === 'zh' && zhText
        ? `<div class="pw-var-subpanel" data-subpanel-kind="zh">
            <div class="pw-var-subhead">
              <span class="pw-var-subtag" data-kind="${src === 'original' ? 'orig-zh' : 'cand-zh'}">${src === 'original' ? '中文原意' : '中文对照'}</span>
            </div>
            <div class="pw-var-zh-body">${renderTexPreviewHtml(zhText, payload.ref_map)}</div>
          </div>`
        : subMode === 'latex' && available
          ? `<div class="pw-var-subpanel" data-subpanel-kind="latex">
              <div class="pw-var-subhead">
                <span class="pw-var-subtag" data-kind="latex">LaTeX 源码</span>
                <button type="button" class="pw-op-btn" data-copy-card-latex="${escapeHtml(src)}">复制整段 LaTeX</button>
              </div>
              <pre class="pw-var-latex-code">${escapeHtml(vTex)}</pre>
            </div>`
          : '';

      const isLeftOrig = hasCardAssets && src === 'original';
      const analytics = payload.skill_analytics;
      const curDocType: PolishDocType = payload.doc_type ?? analytics?.current_doc_type ?? 'en-paper-main';
      const docBucket = analytics?.by_doc_type?.[curDocType];
      const skillStat: PolishSkillDocStats | undefined = src === 'original'
        ? undefined
        : docBucket?.skills?.find((item) => item.skill_id === src);
      const globalStat = src === 'original' ? undefined : analytics?.global_totals?.[src];
      const docLabel = POLISH_DOC_TYPE_META[curDocType]?.label ?? curDocType;
      const votedSlots = analytics?.current_project_votes?.[slot.id] ?? [];
      const isVoted = src !== 'original' && votedSlots.includes(src);
      const thumbsUpCount = skillStat?.thumbs_up ?? 0;
      const statTier = skillStat?.tier ?? 'explore';
      const statChipText = skillStat && skillStat.exposed > 0
        ? `${skillStat.tier === 'primary' ? '★ 主力' : skillStat.tier === 'keep' ? '✓ 辅助' : skillStat.tier === 'replace' ? '↻ 低频可换' : '◇ 探索'} ${Math.round(skillStat.adoption_rate * 100)}% (${skillStat.adopted}/${skillStat.exposed})`
        : (globalStat && globalStat.exposed > 0
            ? `◇ 本类待统计 · 全站 ${Math.round((globalStat.adopted / globalStat.exposed) * 100)}%`
            : '◇ 本类待统计');
      const statTooltip = skillStat
        ? `文档类型：${docLabel}\n定位：${skillStat.tier_label}\n基座采纳：${skillStat.adopted}/${skillStat.exposed}（${Math.round(skillStat.adoption_rate * 100)}%）\n零手改直用：${skillStat.direct_adopted} 段 · 手改后采用：${skillStat.edited_adopted} 段\n点赞推荐：👍 ${skillStat.thumbs_up} · 综合评分：${skillStat.score.toFixed(3)}${globalStat ? `\n全类型累计：${globalStat.adopted}/${globalStat.exposed}（👍 ${globalStat.thumbs_up}）` : ''}`
        : `文档类型：${docLabel}，尚无已完成采纳统计（勾选「✓ 确认本段完成」后自动积累）${globalStat && globalStat.exposed > 0 ? `\n全类型累计采纳：${globalStat.adopted}/${globalStat.exposed}（👍 ${globalStat.thumbs_up}）` : ''}`;
      const thumbBusy = this.votingBusyKeys.has(cardKey);
      const skillMetaRowHtml = src !== 'original' ? `
          <div class="pw-var-skill-meta">
            <span class="pw-var-skill-chips">
              <code class="pw-skill-id-chip" title="${escapeHtml(`具体 Skill ID：${src}${pack?.skill_name ? ` · ${pack.skill_name}` : ''}`)}">${escapeHtml(src)}</code>
              <span class="pw-skill-stat-chip" data-tier="${statTier}" title="${escapeHtml(statTooltip)}">${escapeHtml(statChipText)}</span>
            </span>
            <button type="button" class="pw-thumb-btn" data-thumb-src="${escapeHtml(src)}" aria-pressed="${String(isVoted)}" ${thumbBusy ? 'disabled' : ''} title="${escapeHtml(`推荐该 Skill（计入「${docLabel}」统计；即使以其他卡为基座也可点赞记录借鉴亮点）`)}">👍 <span>${thumbsUpCount}</span></button>
          </div>` : '';

      return `
        <div class="pw-variant${isLeftOrig && origCardFolded ? ' is-orig-folded' : ''}" data-src="${styleKey}" data-raw-src="${escapeHtml(src)}" data-active="${String(active)}" data-card-locked="${String(cardLocked)}">
          <div class="pw-var-head">
            <span class="pw-var-name" title="${escapeHtml(note)}">${escapeHtml(this.shortLabel(src))}${available ? ` (${formatLengthLabel(vTex)})` : ''}${statBits.length ? ` <span class="pw-var-diff-stat">${statBits.join('·')}</span>` : ''}${kwList.length ? ` <span class="pw-var-diff-stat">${kwList.length} 处要点</span>` : ''}</span>
            <span class="pw-var-head-actions">
              ${isLeftOrig ? `<button type="button" class="pw-op-btn" data-toggle-orig-fold="${escapeHtml(slot.id)}">${origCardFolded ? '展开原文 ▾' : '收起原文 ▴'}</button>` : ''}
              <button
                type="button"
                class="pw-pick-btn"
                data-pick-src="${escapeHtml(src)}"
                data-active="${String(active)}"
                ${!available ? 'disabled' : ''}
                title="${cardLocked ? '正在处理/已完成状态下，仅点击此按钮才会替换下方编辑框' : '选用此版本到下方编辑框'}"
              >${!available ? '待推入' : (active ? '✓ 已选用（点此重套）' : '点此选用')}</button>
            </span>
          </div>
          ${skillMetaRowHtml}
          ${!(isLeftOrig && origCardFolded) ? `
            <div class="pw-var-text">${renderedBody}</div>
            <div class="pw-var-footer" data-card-footer="${escapeHtml(src)}">
              <div class="pw-var-ops">
                <button type="button" class="pw-op-btn" data-card-op="zh" data-op-src="${escapeHtml(src)}" aria-expanded="${String(subMode === 'zh')}" ${zhText ? '' : 'disabled'}>${zhBtnLabel}</button>
                <button type="button" class="pw-op-btn" data-card-op="latex" data-op-src="${escapeHtml(src)}" aria-expanded="${String(subMode === 'latex')}" ${available ? '' : 'disabled'}>${latexBtnLabel}</button>
                <button type="button" class="pw-op-btn" data-card-op="split" data-op-src="${escapeHtml(src)}" aria-pressed="${String(isSplit)}" ${available ? '' : 'disabled'}>${splitBtnLabel}</button>
              </div>
              ${subpanelHtml}
            </div>` : ''}
        </div>
      `;
    };

    const gridSources = hasCardAssets ? sources.filter((src) => src !== 'original') : sources;
    const originalCardHtml = hasCardAssets ? renderVariantCard('original', 0) : '';

    const editorInputHtml = `
      <div class="pw-editor-col">
        <div class="pw-editor-label">
          <span>定稿编辑框（写入 <code>slots/${escapeHtml(slot.id)}.tex</code>，支持自定义精修）</span>
          <span style="display:flex;gap:6px;">
            <button type="button" class="pw-btn pw-btn-xs" data-bold title="给选中的文字加上 \\textbf{}">加粗选中</button>
            <button type="button" class="pw-btn pw-btn-xs" data-reset>重置为「${escapeHtml(this.shortLabel(st.selected_source))}」</button>
          </span>
        </div>
        <textarea class="pw-textarea" spellcheck="false" aria-label="${escapeHtml(slot.id)} 自定义 LaTeX 编辑框"></textarea>
        <div data-lint class="${lintIssues.length ? 'pw-lint-warn' : 'pw-lint-ok'}">
          ${lintIssues.length ? `⚠ LaTeX 提示：${escapeHtml(lintIssues.join('；'))}` : '✓ LaTeX 槽位语法检查通过'}
        </div>
      </div>`;

    const previewColHtml = `
      <div class="pw-editor-col">
        <div class="pw-editor-label">
          <span>实时排版预览（所见即所得文字核对）</span>
          <span style="font-weight:400;font-size:11.5px;">零大模型替换 · 与 PDF 正文一致</span>
        </div>
        <div class="pw-preview-box">${renderTexPreviewHtml(st.final_tex, payload.ref_map)}</div>
      </div>`;

    const confirmBarHtml = `
      <div class="pw-confirm-bar">
        <span class="pw-confirm-hint" data-confirm-hint>
          ${reviewStatus === 'done'
            ? (hasCardAssets
                ? '✓ 本段已确认完成并保存；卡片正文已防误触锁定，如需更换请点「点此选用」或先取消完成。'
                : '✓ 本段已确认完成并保存；上方卡片正文已防误触锁定，如需更换请点「点此选用」或先取消完成。')
            : reviewStatus === 'editing'
              ? (hasCardAssets
                  ? '● 当前为「正在处理」：原文与右侧 Skill 卡片已防误触保护，仅点「点此选用」才替换编辑框；确认后自动保存。'
                  : '● 当前为「正在处理」：上方卡片文本已防误触保护（可自由划词复制），仅点击卡片上的「点此选用」才会替换编辑框；确认完成后自动保存。')
              : (hasCardAssets
                  ? '○ 当前为「待处理」：点击右侧任意 Skill 卡片快速填入编辑框，确认完成后自动保存入库。'
                  : '○ 当前为「待处理」：可直接点击上方任意版本卡片快速填入编辑框，确认完成后将自动保存入库。')}
        </span>
        <div class="pw-actions">
          ${reviewStatus === 'editing' ? '<button type="button" class="pw-btn pw-btn-xs" data-mark-pending>退回待处理</button>' : ''}
          ${reviewStatus === 'done'
            ? '<button type="button" class="pw-btn pw-btn-editing" data-reopen-editing>取消完成 · 重新编辑</button>'
            : `<button type="button" class="pw-btn pw-btn-confirm" data-confirm-done ${lintIssues.length || this.busy ? 'disabled' : ''}>✓ 确认本段完成</button>
               ${canAdvanceNext ? `<button type="button" class="pw-btn pw-btn-primary" data-confirm-next ${lintIssues.length || this.busy ? 'disabled' : ''}>✓ 确认并跳下一段 →</button>` : ''}`}
        </div>
      </div>`;

    const adviceAndVariantsHtml = `
        ${slotAnn?.advice ? `
          <div class="pw-slot-advice">
            <span class="pw-slot-advice-tag">✦ 综合建议</span>
            <span>${escapeHtml(slotAnn.advice)}</span>
          </div>
        ` : ''}
        <div class="pw-variants-grid${hasCardAssets ? ' pw-variants-compact' : ''}" data-card-locked="${String(cardLocked)}">
          ${gridSources.map((src, idx) => renderVariantCard(src, hasCardAssets ? idx + 1 : idx)).join('')}
        </div>`;

    const proseBodyHtml = `
        ${adviceAndVariantsHtml}
        <div class="pw-editor-wrap">
          ${editorInputHtml}
          ${previewColHtml}
          ${confirmBarHtml}
        </div>
    `;

    card.innerHTML = `
      <div class="pw-slot-head">
        <div class="pw-slot-head-left">
          <span class="pw-slot-id">${escapeHtml(slot.id)}</span>
          ${slot.figure_tag ? `<span class="pw-slot-kind-tag">${escapeHtml(slot.figure_tag)}</span>` : (slot.kind === 'sentence' ? '<span class="pw-slot-kind-tag">逐句</span>' : '')}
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
          ${!isFocusFigureView ? `<button type="button" class="pw-btn pw-btn-xs" data-toggle-collapse aria-expanded="${String(!collapsed)}">${collapsed ? '展开 ▾' : '收起 ▴'}</button>` : ''}
        </div>
      </div>

      ${collapsed ? `
        <div class="pw-collapsed-preview">
          <span>${escapeHtml(snippet)}${plainText(st.final_tex).length > 110 ? '…' : ''}</span>
        </div>
      ` : hasCardAssets ? `
        ${conflictOrErrHtml}
        <div class="pw-exp-split">
          <div class="pw-exp-left-col">
            ${this.renderSlotVisualPane(slot)}
            <div class="pw-exp-orig-pane" data-card-locked="${String(cardLocked)}">${originalCardHtml}</div>
            <div class="pw-exp-left-editor">
              ${editorInputHtml}
              ${confirmBarHtml}
            </div>
          </div>
          <div
            class="pw-split-resizer"
            role="separator"
            aria-orientation="vertical"
            tabindex="0"
            aria-label="拖动调节左右栏宽度（双击恢复默认比例）"
            title="左右拖动调节栏宽（当前 ${Math.round(this.splitLeftPct)}% / ${Math.round(100 - this.splitLeftPct)}%）· 双击恢复默认"
          ><span class="pw-split-grip" aria-hidden="true"></span></div>
          <div class="pw-exp-prose-pane">${adviceAndVariantsHtml}</div>
        </div>
        <div class="pw-exp-preview-footer">
          ${previewColHtml}
        </div>
      ` : `${conflictOrErrHtml}${proseBodyHtml}`}
    `;

    // Wire per-slot collapse toggle
    const collapseBtn = card.querySelector<HTMLButtonElement>('[data-toggle-collapse]');
    collapseBtn?.addEventListener('click', () => {
      this.collapsedOverrides.set(slot.id, !collapsed);
      this.renderWithAnchoredControl(collapseBtn, `#slot-${CSS.escape(slot.id)} [data-toggle-collapse]`);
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

    // Preserve LaTeX syntax (math $...$, \textbf, \texttt, \ref, \%) when copying from rendered cards
    card.querySelectorAll<HTMLElement>('.pw-var-text, .pw-preview-box').forEach((el) => {
      attachLatexCopyHandler(el);
    });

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
        if ((ev.target as Element)?.closest('.pw-pick-btn, .pw-var-footer, .pw-split-sent-list, .pw-op-btn, .pw-thumb-btn, .pw-var-skill-meta')) return;
        if (st.review_status !== 'pending') return;
        if (window.getSelection()?.toString()) return;
        if (src !== 'original' && !payload.variants[src]?.slots?.[slot.id]?.tex) return;
        this.selectSource(slot, src);
      });
    });

    card.querySelectorAll<HTMLButtonElement>('[data-thumb-src]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const src = btn.dataset.thumbSrc as PolishSourceId;
        if (!src || src === 'original' || !payload.project_id) return;
        const voteKey = `${slot.id}::${src}`;
        if (this.votingBusyKeys.has(voteKey)) return;
        this.votingBusyKeys.add(voteKey);
        try {
          const resp = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'toggle-skill-vote', projectId: payload.project_id, slotId: slot.id, skillId: src }),
          });
          const data = (await resp.json()) as { ok?: boolean; voted?: boolean; skill_analytics?: PolishSkillAnalyticsPayload; error?: string };
          if (this.destroyed) return;
          if (!resp.ok || data.ok === false || !data.skill_analytics) {
            this.showTopNotice(`⚠ 点赞失败：${data.error || '请稍后重试'}`, 'err', 3500);
            return;
          }
          if (this.payload) {
            this.payload.skill_analytics = data.skill_analytics;
          }
          this.showTopNotice(data.voted ? `👍 已推荐「${src}」（计入该类统计）` : `已取消对「${src}」的推荐`, 'ok', 2200);
          this.renderWithAnchoredControl(btn, `#slot-${CSS.escape(slot.id)} [data-thumb-src="${CSS.escape(src)}"]`);
        } catch (err) {
          if (!this.destroyed) {
            this.showTopNotice(`⚠ 推荐操作失败：${err instanceof Error ? err.message : String(err)}`, 'err', 3500);
          }
        } finally {
          this.votingBusyKeys.delete(voteKey);
        }
      });
    });

    // Wire per-card dashed footer ops (中文对照 / LaTeX 对照 / 句子拆分) + left original fold
    card.querySelectorAll<HTMLButtonElement>('[data-toggle-orig-fold]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.origCollapsedSlots.has(slot.id)) this.origCollapsedSlots.delete(slot.id);
        else this.origCollapsedSlots.add(slot.id);
        this.renderWithAnchoredControl(btn, `#slot-${CSS.escape(slot.id)} [data-toggle-orig-fold]`);
      });
    });

    card.querySelectorAll<HTMLButtonElement>('[data-card-op]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const op = btn.dataset.cardOp as 'zh' | 'latex' | 'split';
        const src = btn.dataset.opSrc as PolishSourceId;
        if (!op || !src) return;
        const vTex = this.getSourceTex(slot, src);
        const zhText = src === 'original' ? (slot.original_zh ?? '').trim() : (payload.variants[src]?.slots?.[slot.id]?.zh ?? '').trim();
        const cardKey = `${slot.id}::${src}`;
        const selector = `#slot-${CSS.escape(slot.id)} [data-card-op="${CSS.escape(op)}"][data-op-src="${CSS.escape(src)}"]`;
        if (op === 'split') {
          if (this.cardSentenceSplit.has(cardKey)) this.cardSentenceSplit.delete(cardKey);
          else this.cardSentenceSplit.add(cardKey);
          this.renderWithAnchoredControl(btn, selector);
          return;
        }
        const curMode = this.getCardSubpanelMode(slot.id, src, vTex, zhText);
        if (op === 'zh') {
          if (!zhText) return;
          this.cardSubpanelMode.set(cardKey, curMode === 'zh' ? 'none' : 'zh');
        } else if (op === 'latex') {
          this.cardSubpanelMode.set(cardKey, curMode === 'latex' ? 'none' : 'latex');
        }
        this.renderWithAnchoredControl(btn, selector);
      });
    });

    card.querySelectorAll<HTMLButtonElement>('[data-copy-card-latex]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const src = btn.dataset.copyCardLatex as PolishSourceId;
        if (!src) return;
        const raw = this.getSourceTex(slot, src);
        const ok = await copyPlainTextToClipboard(raw);
        if (ok) {
          this.showTopNotice(`✓ 已复制「${this.shortLabel(src)}」全段 LaTeX`, 'ok', 2200);
        } else {
          this.showTopNotice('复制失败，请手动选中复制', 'err', 3000);
        }
      });
    });

    card.querySelectorAll<HTMLButtonElement>('[data-split-copy-src]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const src = btn.dataset.splitCopySrc as PolishSourceId;
        const idx = Number(btn.dataset.splitCopyIdx);
        const list = splitSentencesByCard.get(src) ?? splitLatexSentences(this.getSourceTex(slot, src));
        const sentTex = list[idx];
        if (!sentTex) return;
        const ok = await copyPlainTextToClipboard(sentTex);
        const badge = btn.querySelector<HTMLElement>('[data-copy-badge]');
        if (ok) {
          if (badge) {
            badge.textContent = '✓ 已复制';
            btn.dataset.copied = 'true';
            const prevTimer = this.copySentenceTimer.get(`${slot.id}::${src}::${idx}`);
            if (prevTimer !== undefined) window.clearTimeout(prevTimer);
            const t = window.setTimeout(() => {
              if (!btn.isConnected) return;
              delete btn.dataset.copied;
              badge.textContent = '复制 LaTeX';
            }, 1800);
            this.copySentenceTimer.set(`${slot.id}::${src}::${idx}`, t);
          }
          this.showTopNotice(`✓ 已复制第 ${idx + 1} 句 LaTeX（${this.shortLabel(src)}）`, 'ok', 2200);
        } else {
          this.showTopNotice('复制失败，请手动选中复制', 'err', 3000);
        }
      });
    });

    // Wire conflict / retry controls if present
    card.querySelector('[data-retry-confirm]')?.addEventListener('click', () => {
      void this.confirmSlotDone(slot.id, false);
    });
    card.querySelector('[data-conflict-copy]')?.addEventListener('click', async () => {
      const ok = await copyPlainTextToClipboard(this.draft[slot.id]?.final_tex ?? '');
      this.showTopNotice(ok ? `✓ 已复制你的 ${slot.id} 版本 LaTeX` : '复制失败', ok ? 'ok' : 'err', 2200);
    });
    card.querySelector('[data-conflict-take-server]')?.addEventListener('click', () => {
      const conf = this.conflictsBySlot.get(slot.id);
      if (!conf) return;
      const latestSrv = this.payload?.state?.[slot.id] ?? conf.server;
      this.draft[slot.id] = this.cloneSlotState(latestSrv);
      this.serverBaseState[slot.id] = this.cloneSlotState(latestSrv);
      this.dirtySlotIds.delete(slot.id);
      this.conflictsBySlot.delete(slot.id);
      this.failedSaveBySlot.delete(slot.id);
      this.dirty = this.dirtySlotIds.size > 0;
      this.showTopNotice(`✓ 已采用另一窗口对 ${slot.id} 的已入库版本`, 'ok', 3200);
      this.render();
    });
    card.querySelector('[data-conflict-force]')?.addEventListener('click', () => {
      const cur = this.draft[slot.id];
      if (!cur) return;
      void this.postAction(
        {
          action: 'save-draft',
          slots: { [slot.id]: cur },
          baseUpdatedAt: { [slot.id]: this.serverBaseState[slot.id]?.updated_at ?? '' },
          forceOverwriteSlots: [slot.id],
          revisionName: `冲突裁决保留本窗口 ${slot.id}`,
        },
        `正在提交并覆盖 ${slot.id}…`,
      );
    });

    // Wire per-slot asset switcher tabs & lightbox triggers
    card.querySelectorAll<HTMLButtonElement>('[data-select-asset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const aid = btn.dataset.selectAsset;
        if (!aid) return;
        this.activeAssetBySlot.set(slot.id, aid);
        this.render();
      });
    });

    card.querySelectorAll<HTMLElement>('[data-open-lightbox]').forEach((el) => {
      el.addEventListener('click', () => {
        const aid = el.dataset.openLightbox;
        const found = slot.assets?.find((a) => a.id === aid) ?? slot.assets?.[0];
        if (found) this.openLightbox(found);
      });
    });

    // Wire draggable vertical split-width resizer (synced across all cards + remembered in localStorage)
    const resizerEl = card.querySelector<HTMLElement>('.pw-split-resizer');
    const splitEl = card.querySelector<HTMLElement>('.pw-exp-split');
    if (resizerEl && splitEl) {
      const applySplitPct = (pct: number, persist: boolean) => {
        const clamped = clampSplitPct(pct);
        this.splitLeftPct = clamped;
        const shell = this.host.querySelector<HTMLElement>('.pw-shell');
        shell?.style.setProperty('--pw-split-left', `${clamped}%`);
        this.host.querySelectorAll<HTMLElement>('.pw-split-resizer').forEach((r) => {
          r.title = `左右拖动调节栏宽（当前 ${Math.round(clamped)}% / ${Math.round(100 - clamped)}%）· 双击恢复默认`;
        });
        if (persist) {
          try { localStorage.setItem(SPLIT_LEFT_STORAGE_KEY, String(clamped)); } catch {}
          this.host.querySelectorAll<HTMLTextAreaElement>('.pw-slot-card .pw-textarea').forEach((ta) => {
            autoSizeTextarea(ta);
          });
        }
      };

      let dragging = false;
      resizerEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        resizerEl.setPointerCapture(ev.pointerId);
        resizerEl.classList.add('is-dragging');
        this.host.querySelector<HTMLElement>('.pw-shell')?.classList.add('pw-resizing');
      });

      resizerEl.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        const rect = splitEl.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        applySplitPct(pct, false);
      });

      const finishDrag = (ev: PointerEvent) => {
        if (!dragging) return;
        dragging = false;
        try { resizerEl.releasePointerCapture(ev.pointerId); } catch {}
        resizerEl.classList.remove('is-dragging');
        this.host.querySelector<HTMLElement>('.pw-shell')?.classList.remove('pw-resizing');
        applySplitPct(this.splitLeftPct, true);
      };

      resizerEl.addEventListener('pointerup', finishDrag);
      resizerEl.addEventListener('pointercancel', finishDrag);
      resizerEl.addEventListener('dblclick', () => {
        applySplitPct(DEFAULT_SPLIT_LEFT_PCT, true);
        this.showTopNotice(`已恢复默认左右栏宽（${DEFAULT_SPLIT_LEFT_PCT}% / ${100 - DEFAULT_SPLIT_LEFT_PCT}%）`, 'ok', 2200);
      });
      resizerEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          applySplitPct(this.splitLeftPct - 2, true);
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          applySplitPct(this.splitLeftPct + 2, true);
        } else if (ev.key === 'Home') {
          ev.preventDefault();
          applySplitPct(DEFAULT_SPLIT_LEFT_PCT, true);
        }
      });
    }

    // Confirm / Mark pending buttons
    card.querySelector('[data-confirm-done]')?.addEventListener('click', () => {
      if (lintLatexSlot(st.final_tex, slot.kind).length > 0) return;
      this.setReviewStatus(slot.id, 'done');
    });

    card.querySelector('[data-confirm-next]')?.addEventListener('click', () => {
      if (lintLatexSlot(st.final_tex, slot.kind).length > 0) return;
      void this.confirmSlotDone(slot.id, true);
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
      this.dirtySlotIds.add(slot.id);
      this.dirty = true;

      if (st.review_status !== 'editing') {
        st.review_status = 'editing';
        card.dataset.reviewStatus = 'editing';
        reviewBadge.dataset.status = 'editing';
        reviewBadge.textContent = `${REVIEW_STATUS_META.editing.icon} ${REVIEW_STATUS_META.editing.label}`;
        variantsGrid.dataset.cardLocked = 'true';
        const origPane = card.querySelector<HTMLElement>('.pw-exp-orig-pane');
        if (origPane) origPane.dataset.cardLocked = 'true';
        card.querySelectorAll<HTMLElement>('.pw-variant').forEach((v) => { v.dataset.cardLocked = 'true'; });
        confirmHint.textContent = hasCardAssets
          ? '● 当前为「正在处理」：原文与右侧 Skill 卡片已防误触保护，仅点「点此选用」才替换编辑框；确认后自动保存。'
          : '● 当前为「正在处理」：上方卡片文本已防误触保护（可自由划词复制），仅点击卡片上的「点此选用」才会替换编辑框；确认完成后自动保存。';
        // If was 'done', replace reopen button with confirm button cleanly
        const reopenBtn = card.querySelector<HTMLButtonElement>('[data-reopen-editing]');
        if (reopenBtn) {
          const cBtn = document.createElement('button');
          cBtn.type = 'button';
          cBtn.className = 'pw-btn pw-btn-confirm';
          cBtn.setAttribute('data-confirm-done', '');
          cBtn.textContent = '✓ 确认本段完成';
          cBtn.addEventListener('click', () => {
            if (lintLatexSlot(st.final_tex, slot.kind).length > 0) return;
            this.setReviewStatus(slot.id, 'done');
          });
          reopenBtn.replaceWith(cBtn);
        }
      }

      editedBadge.hidden = !edited;
      preview.innerHTML = renderTexPreviewHtml(val, payload.ref_map);
      charBadge.textContent = `${origLen} → ${formatLengthLabel(val)}`;
      const issues = lintLatexSlot(val, slot.kind);
      lintEl.className = issues.length ? 'pw-lint-warn' : 'pw-lint-ok';
      lintEl.textContent = issues.length ? `⚠ LaTeX 提示：${issues.join('；')}` : '✓ LaTeX 槽位语法检查通过';
      const confirmBtn = card.querySelector<HTMLButtonElement>('[data-confirm-done]');
      if (confirmBtn) confirmBtn.disabled = issues.length > 0;
      const confirmNextBtn = card.querySelector<HTMLButtonElement>('[data-confirm-next]');
      if (confirmNextBtn) confirmNextBtn.disabled = issues.length > 0;

      this.updateLiveCounters();

      if (textarea.scrollHeight > textarea.clientHeight + 4) {
        autoSizeTextarea(textarea);
      }

      const compileBtn = this.host.querySelector<HTMLButtonElement>('#pw-compile-btn');
      if (compileBtn) {
        const anyLint = payload.slots.some((sl) => lintLatexSlot(this.draft[sl.id]?.final_tex ?? '', sl.kind).length > 0);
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
