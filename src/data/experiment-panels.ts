export interface ExperimentPanel {
  id: string;
  repository: string;
  title: string;
  publishedOn: string;
  description: string;
  aliases?: readonly string[];
  kind?: 'board' | 'hub';
}

export const experimentPanels: readonly ExperimentPanel[] = [
  {
    id: 'hrl-imcbs-state-encoding',
    repository: 'BaiChunhui-9803/HRL-IMCBS',
    title: 'HRL-IMCBS 实验管理中心',
    publishedOn: '2026-11-26',
    kind: 'hub',
    description: '统一整合 HRL-IMCBS 全系列实验批次（v00–v10）：快速重置审计、三空间潜空间、v01–v09 六场景四编码全量对照与 K 敏感性、论文重构配图与三 Skill 润色对比、SC2BA bch/ 五空间 t-SNE 及 v10 全 13 场景多算法池矩阵。',
  },
  {
    id: 'sc2ba-lab',
    repository: 'BaiChunhui-9803/SC2BA',
    title: 'SC2BA Lab 实验管理中心',
    publishedOn: '2026-11-26',
    kind: 'hub',
    aliases: ['project-site'],
    description: '统一整合 SC2BA Lab 全部实验与平台调研（B00–B05）：VDN 200 万步混池正式训练、8×8 冻结矩阵与 Bot 补测、B02a QMIX 对照、104 份权重清查、bch/ 五空间 t-SNE，以及 v10 全 13 场景 × 4 架构 × 固定单对手 vs 多算法池对照。',
  },
  {
    id: 'dyim-chrl-v2',
    repository: 'BaiChunhui-9803/SC2BA',
    title: 'DyIM-CHRL (v3 Final) 实验管理中心',
    publishedOn: '2026-11-29',
    kind: 'hub',
    aliases: ['dyim-chrl', 'hrl-v2'],
    description: '路线 B 定型版（DyIM-CHRL v3）全量实验与论文中心：5 幅模块化出版级架构图、v13 19 场景 × 10 种子（1,920 臂）独立曲线与箱线图及 28,000 场 PK、v14 长局数稠密 Rolling-100 实时曲线与 6×6 镜像对弈 PK、68 幅单场景独立分图与 20 页论文 v2.2 PDF。',
  },
];

export const experimentPanelPath = (id: string) => `/experiment-panels/${id}/`;

export interface ExternalExperimentSite {
  repository: string;
  title: string;
  url: string;
  embed: boolean;
}

export const hexExperimentSite = {
  repository: 'BaiChunhui-9803/hex-research-platform',
  title: 'HEX Research Games',
  url: 'https://baichunhui-9803.github.io/hex-research-platform/?tab=problems&problem=fusion&scenario=rush--mixed&profile=gentle&seed=28',
  embed: true,
} as const;

export const externalExperimentSites: readonly ExternalExperimentSite[] = [hexExperimentSite];
