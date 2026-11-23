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
  branches: Pick<RepositoryBranch, 'name' | 'current' | 'committedAt'>[];
}

export interface RepositoryBranch {
  name: string;
  current: boolean;
  upstream?: string;
  subject?: string;
  committedAt?: string;
  local?: RepositoryBranchTip;
  github?: RepositoryBranchTip;
}

export interface RepositoryBranchBase {
  source: 'github' | 'local';
  name: string;
  sha: string;
}

export interface RepositoryBranchReport {
  base?: RepositoryBranchBase;
  localBase?: RepositoryBranchBase;
  branches: RepositoryBranch[];
  localAvailable: boolean;
  githubAvailable: boolean;
  checkedAt: number;
}
