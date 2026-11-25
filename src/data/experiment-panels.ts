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
    publishedOn: '2026-11-25',
    kind: 'hub',
    description: '统一整合 HRL-IMCBS 全系列实验批次（v00–v10）：快速重置与 100 局审计、交互式三空间潜空间对照、v01–v09 全量编码对照与实时进度、潜在火力密度三维图层、交战案例逐帧回放与 SC2BA bch/ 三视角 t-SNE 迁移分析。',
  },
  {
    id: 'sc2ba-lab',
    repository: 'BaiChunhui-9803/SC2BA',
    title: 'SC2BA Lab 实验管理中心',
    publishedOn: '2026-11-25',
    kind: 'hub',
    aliases: ['project-site'],
    description: '统一整合 SC2BA Lab 全部实验与平台调研（B00–B04）：环境部署与 252 局 VDN 初探、200 万步混合对抗正式训练与自助法箱线图、8×8 冻结策略两两矩阵与内置 Bot 补测、B02a QMIX 对照、6m_vs_7m 与 104 份权重清查及 bch/ 三视角 t-SNE。',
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
