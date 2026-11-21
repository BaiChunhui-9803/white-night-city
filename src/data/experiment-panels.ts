export interface ExperimentPanel {
  id: string;
  repository: string;
  title: string;
  publishedOn: string;
  description: string;
}

export const experimentPanels: readonly ExperimentPanel[] = [
  {
    id: 'hrl-imcbs-state-encoding',
    repository: 'BaiChunhui-9803/HRL-IMCBS',
    title: 'MM4 state encoding',
    publishedOn: '2026-11-19',
    description: 'Linked projections of IM hashes, continuous CNN embeddings, and discrete codewords, with unit positions and qualitative relations for the same observations.',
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
