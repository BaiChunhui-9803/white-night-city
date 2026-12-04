import type { TaskRecipe } from './skill-organization.ts';

export const defaultSkillTasks: TaskRecipe[] = [
  { id: 'experiment', title: '开展实验', description: '从已确认的实验计划组织部署、派发和启动验证。', keywords: ['实验', '派发', '部署', '训练', 'experiment', '128', 'CPU', 'GPU'], inputs: ['实验计划与代码目录', '批次、算法、种子及预算', '目标服务器与可用资源'], output: '可追溯的实验派发结果、启动验证与日志位置。', steps: ['run-experiment', 'monitor-experiment'], dyimSteps: ['dyim-research-ops', 'sc2ba-distributed-runner', 'wnc-experiment-console-ops'], workspace: 'experiments' },
  { id: 'patrol', title: '巡检与恢复', description: '核对实验进度、异常记录和恢复条件。', keywords: ['巡检', '恢复', '卡住', '监控', '日志', '进度', 'monitor'], inputs: ['运行批次或会话', '预期完成条件', '异常现象与日志位置'], output: '实时进度、问题依据及已执行的恢复结果。', steps: ['monitor-experiment'], dyimSteps: ['dyim-research-ops', 'sc2ba-distributed-runner', 'wnc-experiment-console-ops'], workspace: 'experiments' },
  { id: 'draft', title: '组织论文初稿', description: '从研究材料提炼论证主线，形成章节与初稿。', keywords: ['初稿', '写论文', '大纲', '引言', 'introduction', 'draft', '论文结构'], inputs: ['研究问题与方法材料', '已验证的实验结果', '目标期刊／会议与稿件语言'], output: '有证据支撑的论文结构与首选稿件版本。', steps: ['academic-writing-hub', 'research-paper-writing', 'ml-paper-writing'], workspace: 'paper' },
  { id: 'polish-en', title: '润色英文段落', description: '精炼现有英文稿件的句式、衔接与学术语气。', keywords: ['润色', '英文', '摘要', 'abstract', 'polish', 'AI味'], inputs: ['待修改的原文或 LaTeX', '本段作用与字数要求', '需保留的术语、数字和引用'], output: '一个可直接采用的英文版本及必要的修改说明。', steps: ['academic-writing-hub', 'sciwrite', 'academic-humanizer'], workspace: 'paper' },
  { id: 'polish-zh', title: '改写中文学术文字', description: '调整中文叙事与表达，保留技术含义和作者约束。', keywords: ['中文', '改写', '学位', '报告', '降重'], inputs: ['中文原文', '读者与章节背景', '术语与字数要求'], output: '一个保持原意、适合目标读者的中文版本。', steps: ['academic-writing-hub', 'anti-defensive-writing', 'zh-academic-paraphraser'], workspace: 'paper' },
  { id: 'figures', title: '绘制科研图表', description: '从代码、数据或参考图组织架构图与定量图表。', keywords: ['图', '绘图', '架构', 'figure', '曲线', '热力', '重绘'], inputs: ['方法代码或真实结果数据', '图的目的与目标版面', '已有图、术语与导出要求'], output: '可复现的绘图脚本、图件及自动与视觉核验结果。', steps: ['academic-arch-diagram', 'academic-figure-skill'], workspace: 'paper' },
  { id: 'review', title: '审稿与质量检查', description: '核对稿件论证、证据、表达与报告规范。', keywords: ['审稿', 'review', '证据', '投稿', '质量', '检查'], inputs: ['完整稿件', '目标期刊／会议', '可核验的方法、结果与参考文献'], output: '按优先级组织的审阅意见与可执行修改建议。', steps: ['academic-paper-reviewer', 'scientific-writing'], workspace: 'paper' },
  { id: 'workbench', title: '建立逐段润色工作台', description: '把 LaTeX 稿件组织成可比较、可选择的段落版本。', keywords: ['工作台', '多版本', '逐段', 'SLOT', 'LaTeX', 'workbench'], inputs: ['LaTeX 源稿及其依赖', '需要比较的润色风格', '输出目录与编译要求'], output: '可使用的段落工作台、版本数据与编译核验结果。', steps: ['academic-writing-hub', 'manuscript-polish-workbench', 'academic-humanizer'], workspace: 'paper' },
];

export const curatedSkillRelations: Record<string, 'routes' | 'collaborates'> = Object.fromEntries([
  ...['sc2ba-distributed-runner', 'wnc-experiment-console-ops', 'academic-writing-hub', 'manuscript-polish-workbench', 'academic-humanizer', 'academic-arch-diagram', 'academic-figure-skill'].map((name) => [`dyim-research-ops>${name}`, 'routes']),
  ...['research-paper-writing', 'ml-paper-writing', 'anti-defensive-writing-en', 'academic-humanizer', 'sciwrite', 'oral-paper-skill', 'scientific-writing', 'anti-defensive-writing', 'zh-academic-paraphraser', 'academic-paper', 'academic-paper-reviewer', 'manuscript-polish-workbench'].map((name) => [`academic-writing-hub>${name}`, 'routes']),
  ['academic-arch-diagram>academic-figure-skill', 'collaborates'],
  ...['academic-humanizer', 'anti-defensive-writing', 'zh-academic-paraphraser'].map((name) => [`manuscript-polish-workbench>${name}`, 'collaborates']),
]);
