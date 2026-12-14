// Zero-LLM sentence-aligned multi-skill diff renderer for Manuscript Polish Workbench.
// Tokenizes LaTeX display fragments safely, aligns sentences monotonically across original
// and each skill variant, runs localized LCS diff with phrase smoothing, and emits semantic
// color-coded highlights (replace / insert / delete / full-sentence rewrite / original hotspots).

export type PolishDocType = 'en-paper-main' | 'en-paper-exp' | 'zh-report' | 'zh-paper' | 'review-rebuttal';
export type SkillUsageTier = 'primary' | 'keep' | 'explore' | 'replace';

export const POLISH_DOC_TYPE_META: Record<PolishDocType, { label: string; shortLabel: string; hint: string; lang: 'en' | 'zh' | 'mixed' }> = {
  'en-paper-main': {
    label: '英文论文正文',
    shortLabel: '英文论文正文',
    hint: 'Abstract / Intro / Method / Related Work / Conclusion 等英文本体章节',
    lang: 'en',
  },
  'en-paper-exp': {
    label: '英文论文实验',
    shortLabel: '英文论文实验',
    hint: '实验结果、消融对比与逐图逐表分析段落',
    lang: 'en',
  },
  'zh-report': {
    label: '中文汇报与小结',
    shortLabel: '中文汇报小结',
    hint: '两周小结、阶段进展汇报与项目内部技术总结',
    lang: 'zh',
  },
  'zh-paper': {
    label: '中文论文与学位论文',
    shortLabel: '中文/学位论文',
    hint: '中文期刊稿、硕博学位论文、开题与答辩报告',
    lang: 'zh',
  },
  'review-rebuttal': {
    label: '审稿与 Rebuttal',
    shortLabel: '审稿/Rebuttal',
    hint: '同行评审意见拆解、Rebuttal 回应信与修改说明',
    lang: 'mixed',
  },
};

export const ALL_POLISH_DOC_TYPES: PolishDocType[] = [
  'en-paper-main',
  'en-paper-exp',
  'zh-report',
  'zh-paper',
  'review-rebuttal',
];

export const REF_MAP: Record<string, string> = {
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
  // DyIM-CHRL Paper v2.2 cross-reference labels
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
  // Legacy aliases retained for backward compatibility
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
  // 20261130 Biweekly Summary cross-reference labels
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
  'fig:pk_5x5': '17',
  'sec:experiments': 'III',
  'eq:cross_attn': '2',
  // 20261204 DyIM-CHRL Paper v3/final cross-reference labels
  'sec:method_overview': 'II-A',
  'sec:method_upper': 'II-B',
  'sec:method_mid_low': 'II-C',
  'sec:exp_setup': 'III-A',
  'sec:exp_mech': 'III-B',
  'sec:exp_ablation': 'III-C',
  'sec:exp_main': 'III-D',
  'sec:exp_gen': 'III-E',
  'sec:exp_pk': 'III-F',
  'tab:exp_setup': 'I',
  'tab:ablations': 'II',
  'tab:master_mm6_pool': 'III',
  'tab:opp_v14_fixed_bot': 'IV',
  'tab:opp_v15_pool_all9': 'V',
  'tab:anneal_spectrum': 'VI',
  'tab:v17_formations': 'VII',
  'fig:mech1': '5',
  'fig:mech2': '6',
  'fig:mech3': '7',
  'fig:mech_skills_2x2': '8',
  'fig:mech4': '9',
  'fig:v18_codebook_ops': '10',
  'fig:v15_7algo_panorama': '11',
  'fig:sc2ba_bot_curves_box': '13',
  'fig:sc2ba_pool_curves_box': '14',
  'fig:anneal_inverted_u': '15',
  'fig:spatial_gen': '16',
};

const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫'];
const GLUE_CHARS = new Set([
  '的', '在', '与', '和', '对', '为', '了', '着', '之', '其', '中', '上', '下',
  '也', '并', '及', '而', '等', '于', '将', '把', '以', '由', '被', '可', '均',
]);
const PUNCT_RE = /^[\s，。；：！？、（）()【】\[\]“”‘’"'《》<>·—–\-.,;:!?/+]+$/;
const SENT_END_RE = /^[。！？!?]$/;

interface DisplayToken {
  key: string;
  text: string;
  html: string;
  isSpace: boolean;
  isPunct: boolean;
  isGlue: boolean;
}

interface TextStyle {
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

export interface VariantDiffInput {
  id: string;
  label: string;
  tex: string;
}

export interface SlotDiffBundle {
  originalHtml: string;
  variantsHtml: Record<string, string>;
  stats: Record<string, { replaces: number; inserts: number; deletes: number; rewrites: number }>;
  sentenceCount: number;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str: string): string {
  return escapeHtml(str).replace(/'/g, '&#39;').replace(/\s+/g, ' ').trim();
}

function wrapStyle(inner: string, style: TextStyle): string {
  let out = inner;
  if (style.italic) out = `<em>${out}</em>`;
  if (style.bold) {
    out = style.color ? `<strong style="color:${style.color}">${out}</strong>` : `<strong>${out}</strong>`;
  } else if (style.color) {
    out = `<span style="color:${style.color}">${out}</span>`;
  }
  return out;
}

function readBalancedGroup(src: string, openIdx: number): { content: string; end: number } | null {
  if (src[openIdx] !== '{') return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '\\') {
      i++;
      continue;
    }
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openIdx + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function pushProseTokens(out: DisplayToken[], raw: string, style: TextStyle) {
  const normalized = raw.replace(/~/g, ' ').replace(/--/g, '–');
  const re = /(\s+|[A-Za-z0-9]+(?:[._/\-][A-Za-z0-9]+)*%?|[\u4e00-\u9fff]|.)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    const piece = m[0];
    if (!piece) continue;
    const isSpace = /^\s+$/.test(piece);
    const display = isSpace ? ' ' : piece;
    if (isSpace && out.length > 0 && out[out.length - 1].isSpace) continue;
    const isPunct = !isSpace && PUNCT_RE.test(display);
    out.push({
      key: isSpace ? ' ' : display,
      text: display,
      html: wrapStyle(escapeHtml(display), style),
      isSpace,
      isPunct,
      isGlue: isSpace || isPunct || GLUE_CHARS.has(display),
    });
  }
}

function parseLatexIntoTokens(
  src: string,
  out: DisplayToken[],
  style: TextStyle = {},
  refMap: Record<string, string> = REF_MAP,
) {
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf) {
      pushProseTokens(out, buf, style);
      buf = '';
    }
  };

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '%' || next === '_' || next === '#' || next === '&' || next === '$') {
        buf += next;
        i += 2;
        continue;
      }
      const cmdMatch = /^\\([A-Za-z]+)/.exec(src.slice(i));
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        const afterCmd = i + 1 + cmd.length;
        if (cmd === 'noindent' || cmd === 'quad' || cmd === 'qquad') {
          flush();
          i = afterCmd;
          while (i < src.length && src[i] === ' ') i++;
          continue;
        }
        if (cmd === 'textbf' || cmd === 'textit' || cmd === 'emph') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            let inner = grp.content;
            let nextStyle: TextStyle = {
              ...style,
              bold: style.bold || cmd === 'textbf',
              italic: style.italic || cmd === 'textit' || cmd === 'emph',
            };
            const colorMatch = /^\\color\{([^}]+)\}\s*/.exec(inner);
            if (colorMatch) {
              const cname = colorMatch[1];
              nextStyle = {
                ...nextStyle,
                color: cname === 'cGreen' ? 'var(--pw-ok)' : cname === 'cRed' ? 'var(--pw-warn)' : cname === 'blue' ? 'var(--pw-rev-blue, #3b82f6)' : undefined,
              };
              inner = inner.slice(colorMatch[0].length);
            }
            parseLatexIntoTokens(inner, out, nextStyle, refMap);
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'rev') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            parseLatexIntoTokens(grp.content, out, { ...style, color: 'var(--pw-rev-blue, #3b82f6)' }, refMap);
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'partialexp') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            parseLatexIntoTokens(grp.content, out, { ...style, color: 'var(--pw-warn, #ef4444)' }, refMap);
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'textcolor') {
          const cGrp = readBalancedGroup(src, afterCmd);
          if (cGrp) {
            const tGrp = readBalancedGroup(src, cGrp.end);
            if (tGrp) {
              flush();
              const cname = cGrp.content.trim();
              const col = cname === 'blue'
                ? 'var(--pw-rev-blue, #3b82f6)'
                : cname === 'cGreen'
                  ? 'var(--pw-ok)'
                  : cname === 'cRed' || cname === 'red'
                    ? 'var(--pw-warn, #ef4444)'
                    : style.color;
              parseLatexIntoTokens(tGrp.content, out, { ...style, color: col }, refMap);
              i = tGrp.end;
              continue;
            }
          }
        }
        if (cmd === 'IEEEPARstart') {
          const first = readBalancedGroup(src, afterCmd);
          if (first) {
            const second = readBalancedGroup(src, first.end);
            if (second) {
              flush();
              parseLatexIntoTokens(first.content + second.content, out, style, refMap);
              i = second.end;
              continue;
            }
          }
        }
        if (cmd === 'cite' || cmd === 'eqref') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            const clean = grp.content.trim();
            const rawCmd = `\\${cmd}{${grp.content}}`;
            const disp = cmd === 'cite' ? `[${clean}]` : `(${refMap[clean] ?? REF_MAP[clean] ?? clean})`;
            out.push({
              key: `${cmd}:${clean}`,
              text: disp,
              html: wrapStyle(`<span class="pw-cite-chip" data-tex="${escapeAttr(rawCmd)}" data-disp="${escapeAttr(disp)}">${escapeHtml(disp)}</span>`, style),
              isSpace: false,
              isPunct: false,
              isGlue: false,
            });
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'mname' || cmd === 'texttt') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            const clean = grp.content.replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/~/g, ' ');
            const rawCmd = `\\${cmd}{${grp.content}}`;
            out.push({
              key: `code:${clean}`,
              text: clean,
              html: wrapStyle(`<code data-tex="${escapeAttr(rawCmd)}" data-disp="${escapeAttr(clean)}">${escapeHtml(clean)}</code>`, style),
              isSpace: false,
              isPunct: false,
              isGlue: false,
            });
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'ref') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            flush();
            const val = refMap[grp.content] ?? REF_MAP[grp.content] ?? grp.content;
            const rawCmd = `\\ref{${grp.content}}`;
            out.push({
              key: `ref:${val}`,
              text: val,
              html: wrapStyle(`<span data-tex="${escapeAttr(rawCmd)}" data-disp="${escapeAttr(val)}">${escapeHtml(val)}</span>`, style),
              isSpace: false,
              isPunct: false,
              isGlue: false,
            });
            i = grp.end;
            continue;
          }
        }
        if (cmd === 'color') {
          const grp = readBalancedGroup(src, afterCmd);
          if (grp) {
            i = grp.end;
            continue;
          }
        }
      }
      buf += ch;
      i += 1;
      continue;
    }

    if (ch === '$') {
      const end = src.indexOf('$', i + 1);
      if (end > i + 1) {
        flush();
        const inner = src.slice(i + 1, end);
        const rawMath = `$${inner}$`;
        const symMap: Record<string, string> = {
          '\\times': '×',
          '\\to': '→',
          '<': '<',
          '>': '>',
          '\\gg': '≫',
          '-': '−',
        };
        if (symMap[inner]) {
          const sym = symMap[inner];
          out.push({
            key: sym,
            text: sym,
            html: wrapStyle(`<span data-tex="${escapeAttr(rawMath)}" data-disp="${escapeAttr(sym)}">${escapeHtml(sym)}</span>`, style),
            isSpace: false,
            isPunct: true,
            isGlue: true,
          });
        } else {
          const formattedMath = inner
            .replace(/\\%/g, '%')
            .replace(/\{,\}/g, ',')
            .replace(/\\(?:text|mathrm|mathbf|mathcal)\{([^{}]*)\}/g, '$1')
            .replace(/\\tilde\{([^{}]*)\}/g, '$1̃')
            .replace(/\\pm\b/g, '±')
            .replace(/\\mp\b/g, '∓')
            .replace(/\\nabla\b/g, '∇')
            .replace(/\\to\b/g, '→')
            .replace(/\\mapsto\b/g, '↦')
            .replace(/\\cup\b/g, '∪')
            .replace(/\\in\b/g, '∈')
            .replace(/\\le\b/g, '≤')
            .replace(/\\ge\b/g, '≥')
            .replace(/\\gg\b/g, '≫')
            .replace(/\\equiv\b/g, '≡')
            .replace(/\\approx\b/g, '≈')
            .replace(/\\times\b/g, '×')
            .replace(/\\cdot\b/g, '·')
            .replace(/\^\\circ/g, '°')
            .replace(/\\,/g, ' ')
            .replace(/\\!/g, '')
            .replace(/_\{([^{}]+)\}/g, '_$1')
            .replace(/\^\{([^{}]+)\}/g, '^$1');
          out.push({
            key: `math:${formattedMath}`,
            text: formattedMath,
            html: wrapStyle(`<code data-tex="${escapeAttr(rawMath)}" data-disp="${escapeAttr(formattedMath)}">${escapeHtml(formattedMath)}</code>`, style),
            isSpace: false,
            isPunct: false,
            isGlue: false,
          });
        }
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }
  flush();
}

export function tokenizeLatexForDisplay(tex: string, refMapOverride?: Record<string, string>): DisplayToken[] {
  const tokens: DisplayToken[] = [];
  const merged = refMapOverride ? { ...REF_MAP, ...refMapOverride } : REF_MAP;
  parseLatexIntoTokens(tex ?? '', tokens, {}, merged);
  while (tokens.length > 0 && tokens[0].isSpace) tokens.shift();
  while (tokens.length > 0 && tokens[tokens.length - 1].isSpace) tokens.pop();
  return tokens;
}

interface SentenceChunk {
  tokens: DisplayToken[];
  startOffset: number;
}

function splitSentences(tokens: DisplayToken[]): SentenceChunk[] {
  if (tokens.length === 0) return [];
  const chunks: SentenceChunk[] = [];
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (SENT_END_RE.test(tokens[i].text)) {
      let end = i + 1;
      // Keep closing quote/bracket attached to sentence end
      while (end < tokens.length && /^[”’"'）】\]]$/.test(tokens[end].text)) end++;
      chunks.push({ tokens: tokens.slice(start, end), startOffset: start });
      start = end;
      while (start < tokens.length && tokens[start].isSpace) start++;
      i = start - 1;
    }
  }
  if (start < tokens.length) {
    chunks.push({ tokens: tokens.slice(start), startOffset: start });
  }
  return chunks.length ? chunks : [{ tokens, startOffset: 0 }];
}

function tokenBag(tokens: DisplayToken[]): Map<string, number> {
  const bag = new Map<string, number>();
  for (const t of tokens) {
    if (t.isSpace || t.isPunct) continue;
    bag.set(t.key, (bag.get(t.key) ?? 0) + 1);
  }
  return bag;
}

function sentenceOverlapScore(a: DisplayToken[], b: DisplayToken[]): number {
  const ba = tokenBag(a);
  const bb = tokenBag(b);
  let shared = 0;
  let totalA = 0;
  let totalB = 0;
  for (const [k, v] of ba) {
    totalA += v;
    const bv = bb.get(k);
    if (bv) shared += Math.min(v, bv);
  }
  for (const v of bb.values()) totalB += v;
  if (totalA === 0 || totalB === 0) return 0;
  return (2 * shared) / (totalA + totalB);
}

interface AlignedSentencePair {
  origIndices: number[];
  origTokens: DisplayToken[];
  origOffsets: number[];
  varTokens: DisplayToken[];
}

function alignSentences(origSents: SentenceChunk[], varSents: SentenceChunk[]): AlignedSentencePair[] {
  const n = origSents.length;
  const m = varSents.length;
  if (n === 0) {
    return [{ origIndices: [], origTokens: [], origOffsets: [], varTokens: varSents.flatMap((s) => s.tokens) }];
  }
  if (m === 0) {
    return origSents.map((s, idx) => ({
      origIndices: [idx],
      origTokens: s.tokens,
      origOffsets: s.tokens.map((_, k) => s.startOffset + k),
      varTokens: [],
    }));
  }
  if (n === 1 || m === 1) {
    return [{
      origIndices: origSents.map((_, idx) => idx),
      origTokens: origSents.flatMap((s) => s.tokens),
      origOffsets: origSents.flatMap((s) => s.tokens.map((_, k) => s.startOffset + k)),
      varTokens: varSents.flatMap((s) => s.tokens),
    }];
  }
  if (n === m) {
    // Check if direct 1-to-1 alignment has decent average overlap
    let sum = 0;
    for (let i = 0; i < n; i++) sum += sentenceOverlapScore(origSents[i].tokens, varSents[i].tokens);
    if (sum / n >= 0.16) {
      return origSents.map((s, i) => ({
        origIndices: [i],
        origTokens: s.tokens,
        origOffsets: s.tokens.map((_, k) => s.startOffset + k),
        varTokens: varSents[i].tokens,
      }));
    }
  }

  // Monotonic DP supporting 1-1, 1-2 (split), 2-1 (merge), 1-0, 0-1
  const NEG = -1e9;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(NEG));
  const back: Array<Array<[number, number] | null>> = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
  dp[0][0] = 0;

  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (dp[i][j] <= NEG / 2) continue;
      // 1-1
      if (i < n && j < m) {
        const sc = dp[i][j] + sentenceOverlapScore(origSents[i].tokens, varSents[j].tokens) + 0.05;
        if (sc > dp[i + 1][j + 1]) { dp[i + 1][j + 1] = sc; back[i + 1][j + 1] = [i, j]; }
      }
      // 1-2 (original sentence split into two)
      if (i < n && j + 1 < m) {
        const merged = [...varSents[j].tokens, ...varSents[j + 1].tokens];
        const sc = dp[i][j] + sentenceOverlapScore(origSents[i].tokens, merged) * 1.05;
        if (sc > dp[i + 1][j + 2]) { dp[i + 1][j + 2] = sc; back[i + 1][j + 2] = [i, j]; }
      }
      // 2-1 (two original sentences merged into one)
      if (i + 1 < n && j < m) {
        const merged = [...origSents[i].tokens, ...origSents[i + 1].tokens];
        const sc = dp[i][j] + sentenceOverlapScore(merged, varSents[j].tokens) * 1.05;
        if (sc > dp[i + 2][j + 1]) { dp[i + 2][j + 1] = sc; back[i + 2][j + 1] = [i, j]; }
      }
      // skip orig
      if (i < n) {
        const sc = dp[i][j] - 0.12;
        if (sc > dp[i + 1][j]) { dp[i + 1][j] = sc; back[i + 1][j] = [i, j]; }
      }
      // skip var
      if (j < m) {
        const sc = dp[i][j] - 0.12;
        if (sc > dp[i][j + 1]) { dp[i][j + 1] = sc; back[i][j + 1] = [i, j]; }
      }
    }
  }

  const pairs: AlignedSentencePair[] = [];
  let ci = n;
  let cj = m;
  while (ci > 0 || cj > 0) {
    const prev = back[ci][cj];
    if (!prev) break;
    const [pi, pj] = prev;
    const origIndices: number[] = [];
    const origTokens: DisplayToken[] = [];
    const origOffsets: number[] = [];
    for (let k = pi; k < ci; k++) {
      origIndices.push(k);
      for (let t = 0; t < origSents[k].tokens.length; t++) {
        origTokens.push(origSents[k].tokens[t]);
        origOffsets.push(origSents[k].startOffset + t);
      }
    }
    const varTokens: DisplayToken[] = [];
    for (let k = pj; k < cj; k++) {
      varTokens.push(...varSents[k].tokens);
    }
    pairs.push({ origIndices, origTokens, origOffsets, varTokens });
    ci = pi;
    cj = pj;
  }
  pairs.reverse();
  return pairs;
}

type DiffOp =
  | { kind: 'eq'; origIdx: number; varIdx: number }
  | { kind: 'del'; origIdx: number }
  | { kind: 'ins'; varIdx: number };

function lcsDiff(a: DisplayToken[], b: DisplayToken[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  // Guard very large inputs (> 750 tokens) to stay instant
  if (n * m > 560_000) {
    const ops: DiffOp[] = [];
    for (let i = 0; i < n; i++) ops.push({ kind: 'del', origIdx: i });
    for (let j = 0; j < m; j++) ops.push({ kind: 'ins', varIdx: j });
    return ops;
  }

  const stride = m + 1;
  const dp = new Uint16Array((n + 1) * stride);
  for (let i = n - 1; i >= 0; i--) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    const ai = a[i].key;
    for (let j = m - 1; j >= 0; j--) {
      if (ai === b[j].key) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].key === b[j].key) {
      ops.push({ kind: 'eq', origIdx: i, varIdx: j });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      ops.push({ kind: 'del', origIdx: i });
      i++;
    } else {
      ops.push({ kind: 'ins', varIdx: j });
      j++;
    }
  }
  while (i < n) { ops.push({ kind: 'del', origIdx: i }); i++; }
  while (j < m) { ops.push({ kind: 'ins', varIdx: j }); j++; }
  return ops;
}

interface DiffHunk {
  kind: 'eq' | 'rep' | 'ins' | 'del';
  origIndices: number[];
  varIndices: number[];
}

function groupAndSmoothOps(ops: DiffOp[], a: DisplayToken[], b: DisplayToken[]): DiffHunk[] {
  const raw: DiffHunk[] = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].kind === 'eq') {
      const origIndices: number[] = [];
      const varIndices: number[] = [];
      while (k < ops.length && ops[k].kind === 'eq') {
        const op = ops[k] as Extract<DiffOp, { kind: 'eq' }>;
        origIndices.push(op.origIdx);
        varIndices.push(op.varIdx);
        k++;
      }
      raw.push({ kind: 'eq', origIndices, varIndices });
    } else {
      const origIndices: number[] = [];
      const varIndices: number[] = [];
      while (k < ops.length && ops[k].kind !== 'eq') {
        if (ops[k].kind === 'del') origIndices.push((ops[k] as Extract<DiffOp, { kind: 'del' }>).origIdx);
        else varIndices.push((ops[k] as Extract<DiffOp, { kind: 'ins' }>).varIdx);
        k++;
      }
      const kind: DiffHunk['kind'] = origIndices.length && varIndices.length
        ? 'rep'
        : origIndices.length ? 'del' : 'ins';
      raw.push({ kind, origIndices, varIndices });
    }
  }

  // Smooth tiny 1-2 glue-token equal bridges sandwiched between two edits so phrases stay intact
  const smoothed: DiffHunk[] = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const cur = raw[idx];
    if (
      cur.kind === 'eq'
      && smoothed.length > 0
      && smoothed[smoothed.length - 1].kind !== 'eq'
      && idx + 1 < raw.length
      && raw[idx + 1].kind !== 'eq'
      && cur.origIndices.length <= 2
      && cur.origIndices.every((oi) => a[oi].isGlue)
      && cur.varIndices.every((vi) => b[vi].isGlue)
    ) {
      const prev = smoothed[smoothed.length - 1];
      const next = raw[idx + 1];
      prev.origIndices.push(...cur.origIndices, ...next.origIndices);
      prev.varIndices.push(...cur.varIndices, ...next.varIndices);
      prev.kind = prev.origIndices.length && prev.varIndices.length
        ? 'rep'
        : prev.origIndices.length ? 'del' : 'ins';
      idx++; // consumed next
    } else {
      smoothed.push({
        kind: cur.kind,
        origIndices: [...cur.origIndices],
        varIndices: [...cur.varIndices],
      });
    }
  }
  return smoothed;
}

function joinHtml(tokens: DisplayToken[], indices: number[]): string {
  return indices.map((i) => tokens[i].html).join('');
}

function joinPlain(tokens: DisplayToken[], indices: number[]): string {
  return indices.map((i) => tokens[i].text).join('');
}

function sentenceBadge(indices: number[], showBadges: boolean): string {
  if (!showBadges || indices.length === 0) return '';
  const first = indices[0];
  const label = first < CIRCLED_NUMS.length ? CIRCLED_NUMS[first] : `S${first + 1}`;
  const suffix = indices.length > 1
    ? `–${indices[indices.length - 1] < CIRCLED_NUMS.length ? CIRCLED_NUMS[indices[indices.length - 1]] : `S${indices[indices.length - 1] + 1}`}`
    : '';
  return `<span class="pw-sent-num" aria-hidden="true">${label}${suffix}</span>`;
}

export function buildSlotMultiSkillDiff(
  originalTex: string,
  variants: VariantDiffInput[],
  refMapOverride?: Record<string, string>,
): SlotDiffBundle {
  const origTokens = tokenizeLatexForDisplay(originalTex, refMapOverride);
  const origSents = splitSentences(origTokens);
  const showBadges = origSents.length >= 2;

  // Track which skill labels modified each original token offset
  const origTouchLabels: Set<string>[] = Array.from({ length: origTokens.length }, () => new Set<string>());
  const variantsHtml: Record<string, string> = {};
  const stats: SlotDiffBundle['stats'] = {};

  for (const variant of variants) {
    if (!variant.tex) {
      variantsHtml[variant.id] = '';
      stats[variant.id] = { replaces: 0, inserts: 0, deletes: 0, rewrites: 0 };
      continue;
    }
    const varTokens = tokenizeLatexForDisplay(variant.tex, refMapOverride);
    const varSents = splitSentences(varTokens);
    const aligned = alignSentences(origSents, varSents);

    let replaces = 0;
    let inserts = 0;
    let deletes = 0;
    let rewrites = 0;
    const parts: string[] = [];

    for (const pair of aligned) {
      const sentAttr = pair.origIndices.length ? ` data-sent-idx="${pair.origIndices[0]}"` : '';
      const badge = sentenceBadge(pair.origIndices, showBadges);

      if (pair.origTokens.length === 0 && pair.varTokens.length > 0) {
        inserts++;
        const insHtml = pair.varTokens.map((t) => t.html).join('');
        parts.push(`<span class="pw-sent"${sentAttr}>${badge}<mark class="pw-diff-ins" title="相对原文新增句子">${insHtml}</mark></span>`);
        continue;
      }
      if (pair.varTokens.length === 0 && pair.origTokens.length > 0) {
        deletes++;
        for (const off of pair.origOffsets) origTouchLabels[off]?.add(variant.label);
        const delHtml = pair.origTokens.map((t) => t.html).join('');
        parts.push(`<span class="pw-sent"${sentAttr}>${badge}<del class="pw-diff-del" title="本版删去整句">${delHtml}</del></span>`);
        continue;
      }

      const ops = lcsDiff(pair.origTokens, pair.varTokens);
      const hunks = groupAndSmoothOps(ops, pair.origTokens, pair.varTokens);

      // Mark original token hotspots
      for (const h of hunks) {
        if (h.kind === 'rep' || h.kind === 'del') {
          for (const oi of h.origIndices) {
            const globalOff = pair.origOffsets[oi];
            if (globalOff !== undefined) origTouchLabels[globalOff]?.add(variant.label);
          }
        }
      }

      // Compute unchanged content token ratio for full-sentence rewrite detection
      let eqContent = 0;
      let origContent = 0;
      let varContent = 0;
      for (const t of pair.origTokens) if (!t.isSpace && !t.isPunct) origContent++;
      for (const t of pair.varTokens) if (!t.isSpace && !t.isPunct) varContent++;
      for (const h of hunks) {
        if (h.kind === 'eq') {
          for (const vi of h.varIndices) if (!pair.varTokens[vi].isSpace && !pair.varTokens[vi].isPunct) eqContent++;
        }
      }
      const unchangedRatio = (origContent + varContent) > 0 ? (2 * eqContent) / (origContent + varContent) : 1;

      if (unchangedRatio < 0.28 && origContent >= 8 && varContent >= 8) {
        rewrites++;
        const origPlain = pair.origTokens.map((t) => t.text).join('');
        const fullVarHtml = pair.varTokens.map((t) => t.html).join('');
        parts.push(
          `<span class="pw-sent"${sentAttr}>${badge}<mark class="pw-diff-rewrite" title="整句重构 · 原句：${escapeAttr(origPlain)}">${fullVarHtml}</mark></span>`,
        );
        continue;
      }

      const sentFragments: string[] = [];
      for (const h of hunks) {
        if (h.kind === 'eq') {
          sentFragments.push(joinHtml(pair.varTokens, h.varIndices));
        } else if (h.kind === 'rep') {
          replaces++;
          const delHtml = joinHtml(pair.origTokens, h.origIndices);
          const delPlain = joinPlain(pair.origTokens, h.origIndices);
          const insHtml = joinHtml(pair.varTokens, h.varIndices);
          const showInlineDel = delPlain.trim().length > 0 && delPlain.length <= 42;
          sentFragments.push(
            `${showInlineDel ? `<del class="pw-diff-del" title="被替换的原文">${delHtml}</del>` : ''}<mark class="pw-diff-rep" title="改写替换 · 原文：${escapeAttr(delPlain)}">${insHtml}</mark>`,
          );
        } else if (h.kind === 'ins') {
          inserts++;
          const insHtml = joinHtml(pair.varTokens, h.varIndices);
          sentFragments.push(`<mark class="pw-diff-ins" title="相对原文新增">${insHtml}</mark>`);
        } else {
          deletes++;
          const delHtml = joinHtml(pair.origTokens, h.origIndices);
          sentFragments.push(`<del class="pw-diff-del" title="本版精简删去">${delHtml}</del>`);
        }
      }
      parts.push(`<span class="pw-sent"${sentAttr}>${badge}${sentFragments.join('')}</span>`);
    }

    variantsHtml[variant.id] = parts.join('');
    stats[variant.id] = { replaces, inserts, deletes, rewrites };
  }

  // Render original card with sentence anchors + hotspot annotations
  const origParts: string[] = [];
  for (let sIdx = 0; sIdx < origSents.length; sIdx++) {
    const sent = origSents[sIdx];
    const badge = sentenceBadge([sIdx], showBadges);
    const frags: string[] = [];
    let t = 0;
    while (t < sent.tokens.length) {
      const off = sent.startOffset + t;
      const labels = origTouchLabels[off];
      const tier = labels.size >= 2 ? 2 : labels.size === 1 ? 1 : 0;
      if (tier === 0) {
        let end = t + 1;
        while (end < sent.tokens.length && origTouchLabels[sent.startOffset + end].size === 0) end++;
        frags.push(sent.tokens.slice(t, end).map((tok) => tok.html).join(''));
        t = end;
      } else {
        const union = new Set<string>(labels);
        let end = t + 1;
        while (end < sent.tokens.length) {
          const nextLabels = origTouchLabels[sent.startOffset + end];
          const nextTier = nextLabels.size >= 2 ? 2 : nextLabels.size === 1 ? 1 : 0;
          if (nextTier !== tier) break;
          for (const lb of nextLabels) union.add(lb);
          end++;
        }
        const spanHtml = sent.tokens.slice(t, end).map((tok) => tok.html).join('');
        const tip = tier >= 2
          ? `多版共性修改点（${[...union].join('、')}）`
          : `修改于：${[...union].join('、')}`;
        frags.push(
          `<span class="${tier >= 2 ? 'pw-orig-hot' : 'pw-orig-one'}" title="${escapeAttr(tip)}">${spanHtml}</span>`,
        );
        t = end;
      }
    }
    origParts.push(`<span class="pw-sent" data-sent-idx="${sIdx}">${badge}${frags.join('')}</span>`);
  }

  return {
    originalHtml: origParts.join(''),
    variantsHtml,
    stats,
    sentenceCount: origSents.length,
  };
}

export type KeywordHighlightKind = 'issue' | 'term' | 'logic' | 'concise';

export interface KeywordHighlightSpec {
  phrase: string;
  kind: KeywordHighlightKind;
  reason?: string;
}

const KEYWORD_KIND_LABELS: Record<KeywordHighlightKind, string> = {
  issue: '原文待优化点',
  term: '核心措辞 / 精准替换',
  logic: '叙事张力 / 逻辑增效',
  concise: '去冗余 / 自然流畅',
};

function normalizeMatchText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function renderSingleParaKeywordHighlightsHtml(
  tex: string,
  highlights: KeywordHighlightSpec[],
  refMapOverride?: Record<string, string>,
): string {
  const tokens = tokenizeLatexForDisplay(tex, refMapOverride);
  if (tokens.length === 0) return '';
  if (!highlights || highlights.length === 0) {
    return tokens.map((t) => t.html).join('');
  }

  // Build visible flat string + character-to-token span table
  let flat = '';
  const tokStart: number[] = [];
  const tokEnd: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    tokStart.push(flat.length);
    flat += tokens[i].text;
    tokEnd.push(flat.length);
  }

  // Also build space-collapsed string mapping so phrases with minor spacing differences still match cleanly
  let compact = '';
  const compactToFlat: number[] = [];
  for (let i = 0; i < flat.length; i++) {
    if (!/\s/.test(flat[i])) {
      compactToFlat.push(i);
      compact += flat[i];
    }
  }

  const tokenMarks: Array<KeywordHighlightSpec | null> = Array(tokens.length).fill(null);
  const markId: number[] = Array(tokens.length).fill(-1);

  let nextId = 1;
  for (const item of highlights) {
    const phrase = normalizeMatchText(item.phrase);
    if (phrase.length < 2) continue;

    let matchCharStart = flat.indexOf(phrase);
    let matchCharEnd = matchCharStart >= 0 ? matchCharStart + phrase.length : -1;

    if (matchCharStart < 0) {
      const compactPhrase = phrase.replace(/\s+/g, '');
      const cIdx = compact.indexOf(compactPhrase);
      if (cIdx >= 0 && cIdx + compactPhrase.length - 1 < compactToFlat.length) {
        matchCharStart = compactToFlat[cIdx];
        matchCharEnd = compactToFlat[cIdx + compactPhrase.length - 1] + 1;
      }
    }

    if (matchCharStart < 0 || matchCharEnd <= matchCharStart) continue;

    // Map matched character interval back to token indices
    let tStart = -1;
    let tEnd = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (tokEnd[i] > matchCharStart && tokStart[i] < matchCharEnd) {
        if (tStart < 0) tStart = i;
        tEnd = i + 1;
      }
    }
    if (tStart < 0 || tEnd <= tStart) continue;

    // Skip if overlapping an already-placed highlight
    let overlaps = false;
    for (let i = tStart; i < tEnd; i++) {
      if (markId[i] !== -1) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    const id = nextId++;
    for (let i = tStart; i < tEnd; i++) {
      tokenMarks[i] = item;
      markId[i] = id;
    }
  }

  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const id = markId[i];
    if (id === -1) {
      out.push(tokens[i].html);
      i++;
    } else {
      const spec = tokenMarks[i]!;
      let j = i + 1;
      while (j < tokens.length && markId[j] === id) j++;
      const inner = tokens.slice(i, j).map((t) => t.html).join('');
      const kindLabel = KEYWORD_KIND_LABELS[spec.kind] ?? '关键建议';
      const tip = spec.reason ? `${kindLabel}：${spec.reason}` : kindLabel;
      out.push(`<mark class="pw-kw" data-kw-kind="${spec.kind}" title="${escapeAttr(tip)}">${inner}</mark>`);
      i = j;
    }
  }
  return out.join('');
}

export function renderKeywordHighlightsHtml(
  tex: string,
  highlights: KeywordHighlightSpec[],
  refMapOverride?: Record<string, string>,
): string {
  const norm = (tex ?? '').replace(/\r\n/g, '\n').trim();
  if (!norm) return '';
  if (norm.includes('\n\n')) {
    return norm
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p class="pw-para">${renderSingleParaKeywordHighlightsHtml(p, highlights, refMapOverride)}</p>`)
      .join('');
  }
  return renderSingleParaKeywordHighlightsHtml(norm, highlights, refMapOverride);
}

const SENTENCE_ABBREV_RE = /\b(?:fig|figs|eq|eqs|sec|secs|tab|table|tables|al|vs|e\.g|i\.e|eg|ie|cf|wrt|no|vol|dr|prof|etc|st)$/i;
const SENTENCE_INITIAL_RE = /\b[A-Z]$/;

function unwrapOuterMacro(tex: string, cmd: string): string {
  const s = (tex ?? '').trim();
  const needle = `\\${cmd}{`;
  if (!s.startsWith(needle) || !s.endsWith('}')) return s;
  let depth = 0;
  for (let i = needle.length - 1; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
      continue;
    }
    if (s[i] === '{') depth++;
    else if (s[i] === '}') {
      depth--;
      if (depth === 0) {
        return i === s.length - 1 ? s.slice(needle.length, i).trim() : s;
      }
    }
  }
  return s;
}

export function splitLatexSentences(tex: string): string[] {
  const body = unwrapOuterMacro(tex, 'rev');
  if (!body) return [];
  const sentences: string[] = [];
  let start = 0;
  let inMath = false;
  let braceDepth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '$') {
      inMath = !inMath;
      continue;
    }
    if (inMath) continue;
    if (ch === '{') {
      braceDepth++;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (braceDepth !== 0) continue;

    if (ch === '。' || ch === '！' || ch === '？') {
      let end = i + 1;
      while (end < body.length && /[”’"')\]]/.test(body[end])) end++;
      const piece = body.slice(start, end).trim();
      if (piece) sentences.push(piece);
      start = end;
      while (start < body.length && /\s/.test(body[start])) start++;
      i = start - 1;
      continue;
    }

    if (ch === '.' || ch === '?' || ch === '!') {
      let end = i + 1;
      while (end < body.length && /["'”’)\]]/.test(body[end])) end++;
      const next = body[end] ?? '';
      const afterDot = body[i + 1] ?? '';
      const prevChar = i > 0 ? body[i - 1] : '';
      if (ch === '.') {
        if (afterDot === '.' || prevChar === '.') continue;
        if (afterDot === '~' || (afterDot === '\\' && body[i + 2] === ' ')) continue;
        if (/\d/.test(prevChar) && /\d/.test(afterDot)) continue;
        if (next && !/\s/.test(next)) continue;
        const prefix = body.slice(Math.max(start, i - 18), i);
        if (SENTENCE_ABBREV_RE.test(prefix) || SENTENCE_INITIAL_RE.test(prefix)) continue;
        // Disambiguate "pp." (pages: "pp. 12--14") vs percentage points ("$10.1$~pp. Conversely, ...")
        if (/\bpp$/i.test(prefix) && /^\s*(?:\d|[ivxlcdm]+\b|[A-Z]\d)/i.test(body.slice(end))) {
          if (/^\s*(?:\d|[ivxlcdm]+\b|[A-Z]\d)/.test(body.slice(end))) continue;
        }
      } else if (next && !/\s/.test(next)) {
        continue;
      }
      const piece = body.slice(start, end).trim();
      if (piece) sentences.push(piece);
      start = end;
      while (start < body.length && /\s/.test(body[start])) start++;
      i = start - 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences.length > 0 ? sentences : [body];
}
