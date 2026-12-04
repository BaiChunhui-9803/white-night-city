import type { SkillSummary } from '../studio/skill-types.ts';

export const skillCategories = [
  { id: 'operations', label: '项目与实验运维' },
  { id: 'writing', label: '论文构思与初稿' },
  { id: 'language', label: '语言与叙事' },
  { id: 'figures', label: '科研图表' },
  { id: 'review', label: '审稿与质量' },
  { id: 'delivery', label: '润色交付' },
  { id: 'other', label: '其他技能' },
] as const;
export type SkillCategory = typeof skillCategories[number]['id'];
export const relationLabels = { routes: '场景路由', collaborates: '协作', requires: '依赖', alternative: '可替代' } as const;
export type SkillRelationKind = keyof typeof relationLabels;

export const researchSkills: Record<string, { title: string; category: SkillCategory; purpose: string }> = {
  'dyim-research-ops': { title: 'DyIM 项目总控', category: 'operations', purpose: '带入 DyIM／SC2BA 的项目约定，选择对应专业技能。' },
  'sc2ba-distributed-runner': { title: '分布式实验', category: 'operations', purpose: '组织 SC2BA 本机与服务器实验、队列和设备。' },
  'wnc-experiment-console-ops': { title: '实验控制台', category: 'operations', purpose: '操作和维护 WNC 实验控制台、状态与派发。' },
  'academic-writing-hub': { title: '论文写作总控', category: 'writing', purpose: '根据章节、语言和问题选择写作技能。' },
  'academic-paper': { title: '学术论文写作', category: 'writing', purpose: '组织论文规划、初稿和修订的完整流程。' },
  'ml-paper-writing': { title: '机器学习论文', category: 'writing', purpose: '组织 ML／AI 论文的叙事、证据和投稿材料。' },
  'oral-paper-skill': { title: '顶会论文借鉴', category: 'writing', purpose: '从可追溯的优秀论文中提炼贡献和表达建议。' },
  'research-paper-writing': { title: '论文结构', category: 'writing', purpose: '整理段落主旨、章节结构和论证衔接。' },
  'academic-humanizer': { title: '学术自然表达', category: 'language', purpose: '调整学术语气，保持数据、引用与证据口径。' },
  'sciwrite': { title: '科研语言精炼', category: 'language', purpose: '精炼现有科研文字，检查句式、术语和数值一致性。' },
  'anti-defensive-writing': { title: '中文叙事', category: 'language', purpose: '围绕论文贡献组织中文叙事与实验分析。' },
  'anti-defensive-writing-en': { title: '英文叙事', category: 'language', purpose: '围绕论文贡献组织英文叙事与实验分析。' },
  'zh-academic-paraphraser': { title: '中文学术改写', category: 'language', purpose: '在技术含义和数值保持准确的前提下改写中文。' },
  'academic-arch-diagram': { title: '学术架构图', category: 'figures', purpose: '从代码和真实数据绘制系统架构、机理与融合图。' },
  'academic-figure-skill': { title: '定量科研图表', category: 'figures', purpose: '组织科学图表的字体、配色、统计与导出检查。' },
  'academic-paper-reviewer': { title: '论文审稿', category: 'review', purpose: '从多个审稿角色检视方法、论证和证据。' },
  'scientific-writing': { title: '科学写作核查', category: 'review', purpose: '检查稿件证据来源、报告规范和内容一致性。' },
  'manuscript-polish-workbench': { title: '逐段润色工作台', category: 'delivery', purpose: '组织 LaTeX 段落槽位、多版本选择与确定性编译。' },
};

export interface SkillVariant extends SkillSummary { path: string; revision: string }
export interface SkillAnnotation {
  category: SkillCategory;
  research: boolean;
  preferred?: string;
  confirmed?: boolean;
}
export interface OrganizedSkill {
  id: string;
  name: string;
  title: string;
  purpose: string;
  annotation: SkillAnnotation;
  variants: SkillVariant[];
  preferred: SkillVariant;
  observations: number;
}
export interface TaskRecipe {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  inputs: string[];
  output: string;
  steps: string[];
  dyimSteps?: string[];
  workspace: 'paper' | 'experiments';
}
export interface RelationDecision {
  kind: SkillRelationKind;
  status: 'accepted' | 'dismissed';
  sourceRevision: string;
  from?: string;
  to?: string;
}
export interface SkillRelation {
  id: string;
  from: string;
  to: string;
  kind: SkillRelationKind;
  status: 'accepted' | 'candidate';
  sourceFile: string;
  sourceLine: number;
  sourceRevision: string;
  evidence: string;
}
export interface SkillOrganization {
  revision: number;
  nodes: OrganizedSkill[];
  relations: SkillRelation[];
  tasks: TaskRecipe[];
  projectDirectories: { paper: string; experiments: string };
}
export interface OrganizationConfig {
  initialized?: boolean;
  annotations: Record<string, SkillAnnotation>;
  groups: Record<string, string>;
  relations: Record<string, RelationDecision>;
  tasks: TaskRecipe[];
}
export interface RoutePreview {
  targetId: string;
  organizationRevision: number;
  skillRevision: string;
  referenceRevision: string | null;
  skillPath: string;
  referencePath: string;
  before: string;
  after: string;
  referenceBefore: string;
  referenceAfter: string;
}

export function preferredVariant(variants: SkillVariant[], preferred?: string) {
  const wanted = variants.find((v) => v.id === preferred && v.valid);
  return wanted ?? [...variants].sort((a, b) =>
    Number(b.valid) - Number(a.valid)
    || Number(Boolean(b.agents?.includes('codex'))) - Number(Boolean(a.agents?.includes('codex')))
    || Number(b.scope === 'Codex home') - Number(a.scope === 'Codex home')
    || a.relativePath.length - b.relativePath.length
    || a.id.localeCompare(b.id))[0];
}

export function recipeSteps(recipe: TaskRecipe, project: string) {
  return project === 'dyim' ? recipe.dyimSteps ?? ['dyim-research-ops', ...recipe.steps] : recipe.steps;
}

export function findOrganizedSkill(nodes: OrganizedSkill[], key: string) {
  return nodes.find((node) => node.id === key || node.id === 'skill:' + key) ?? nodes.find((node) => node.name === key);
}

export function rankTaskRecipes(tasks: TaskRecipe[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return tasks;
  return tasks.map((task, index) => ({
    task, index,
    score: terms.reduce((score, term) => score
      + Number((task.title + ' ' + task.description).toLowerCase().includes(term)) * 3
      + task.keywords.reduce((sum, keyword) => sum + Number(keyword.toLowerCase().includes(term) || term.includes(keyword.toLowerCase())), 0), 0),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.task);
}

export function buildSkillTaskPrompt(recipe: TaskRecipe, nodes: OrganizedSkill[], input: { project: string; directory: string; request: string; materials: string }) {
  const steps = recipeSteps(recipe, input.project);
  const instructions = steps.map((name, index) => {
    const node = findOrganizedSkill(nodes, name);
    if (!node?.preferred.valid || !node.annotation.confirmed) return `${index + 1}. ${name}（请先确认可用副本）`;
    return `${index + 1}. 使用 $${node.name}，读取 ${node.preferred.path}\n   ${node.purpose}`;
  });
  return [
    `请完成「${recipe.title}」。`,
    `项目背景：${input.project === 'dyim' ? 'DyIM / SC2BA，读取项目总控中的当前约定并核对实际工作区。' : '通用科研任务，依据所提供材料确定项目背景。'}`,
    `工作目录：${input.directory.trim() || '<填写本次工作目录>'}`,
    `任务要求：${input.request.trim() || recipe.description}`,
    `材料：${input.materials.trim() || recipe.inputs.join('；')}`,
    '', '按以下顺序读取与应用技能，按实际任务加载所需参考文件：', ...instructions,
    '', `交付要求：${recipe.output}`,
    '本次默认交付一个首选方案。保留材料中的数值、公式、引用与作者指定约束，依据实际执行结果报告进度和验证情况。',
  ].join('\n');
}
