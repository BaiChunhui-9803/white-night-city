export interface BranchDifference {
  ahead: number;
  behind: number;
}

export interface RepositoryBranchTip {
  sha: string;
  difference: BranchDifference | null;
  fork?: string;
}

export interface LocalMergeSummary {
  base?: string;
  unmerged: string[] | null;
  branches: (Pick<RepositoryBranch, 'name' | 'current' | 'committedAt' | 'upstream' | 'upstreamFastForward'> & { sha: string })[];
}

export interface RepositoryBranch {
  name: string;
  current: boolean;
  upstream?: string;
  upstreamFastForward?: boolean;
  subject?: string;
  committedAt?: string;
  local?: RepositoryBranchTip;
  github?: RepositoryBranchTip;
  localIncludedOnGitHub?: boolean;
}

export interface RepositoryBranchBase {
  source: 'github' | 'local';
  name: string;
  sha: string;
}

export interface RepositoryBranchReport {
  base?: RepositoryBranchBase;
  localBase?: RepositoryBranchBase;
  localBaseDifference?: BranchDifference;
  branches: RepositoryBranch[];
  localAvailable: boolean;
  githubAvailable: boolean;
  checkedAt: number;
}

export const repositoryGraphPageSize = 60;
export const repositoryGraphLimit = 240;

export interface RepositoryGraphRef {
  kind: 'head' | 'local' | 'remote' | 'tag';
  name: string;
}

export interface RepositoryGraphCommit {
  sha: string;
  parents: string[];
  date: string;
  author: string;
  subject: string;
  refs: RepositoryGraphRef[];
}

export interface RepositoryGraph {
  commits: RepositoryGraphCommit[];
  base?: string;
  hasMore: boolean;
  shallow: boolean;
}

export function githubIncludedCommits(report?: RepositoryBranchReport) {
  const commits = new Set<string>();
  if (report?.base?.source !== 'github') return commits;
  commits.add(report.base.sha);
  for (const { local, github, localIncludedOnGitHub } of report.branches) {
    if (github?.difference?.ahead === 0) commits.add(github.sha);
    if (local && localIncludedOnGitHub) commits.add(local.sha);
  }
  return commits;
}
