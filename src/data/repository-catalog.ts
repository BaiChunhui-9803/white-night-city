import { validRepository, type RepositoryCommitWindow, type RepositoryWorkSummary } from './repository-activity.ts';
import type { LocalMergeSummary } from './repository-branches.ts';
import { experimentPanels, externalExperimentSites } from './experiment-panels.ts';
import { dayMilliseconds, portalDay, type Dates } from './dispatch.ts';

export const repositoryOwner = 'BaiChunhui-9803';
export const repositoryRefreshMs = 60 * 60_000;
export const repositorySections = ['pinned', 'active', 'archived'] as const;
export const editableRepositorySections = ['pinned', 'archived'] as const;
export const activeRepositoryLimit = 5;
export const retainedActiveRepository = `${repositoryOwner}/SC2BA`;
export const repositoryActivityWindow = 90 * dayMilliseconds;
export const sectionLabels = { pinned: 'Pinned', active: 'Active', archived: 'Archived' } as const;
export const sectionEditLabels = { add: 'Add sections', remove: 'Remove sections', set: 'Set sections' } as const;
export type RepositorySection = typeof repositorySections[number];

export interface RepositoryRemoteBranch {
  localBranch: string;
  localSha: string;
  remote: string;
  name: string;
  head: string | null;
  ahead: number | null;
  checkedAt: number;
}

export interface RepositoryCommitReceipt { sha: string; files: number }

export interface RepositoryPushReply {
  target?: string;
  updated?: boolean;
  verified?: boolean;
  remoteBranch?: RepositoryRemoteBranch;
  createdCommit?: RepositoryCommitReceipt;
  fastForwarded?: number;
  catalog?: RepositoryCatalog;
  refreshed?: boolean;
  historyFresh?: boolean;
  error?: string;
}

export interface RepositorySyncReply extends Pick<RepositoryPushReply, 'target' | 'fastForwarded' | 'catalog' | 'error'> {
  head?: string;
}

export interface RepositorySummary {
  repository: string;
  name: string;
  description: string;
  pushedAt: string | null;
  archived: boolean;
  visibility?: 'registered' | 'private';
  localHead?: { sha: string; branch: string; committedAt: string; commitDates: string[] };
  remoteBranch?: RepositoryRemoteBranch;
  localMerge?: LocalMergeSummary;
  work?: RepositoryWorkSummary;
  biweeklyWork?: RepositoryCommitWindow;
  activeRank?: number;
}

export interface RepositorySnapshot {
  checkedAt: string;
  repositories: RepositorySummary[];
}

export interface RepositoryCatalog extends RepositorySnapshot {
  sections: Record<string, RepositorySection[]>;
  stale: boolean;
  workPeriod?: Dates;
  biweeklyWorkPeriod?: Dates;
}

export const repositoryKey = (repository: string) => repository.toLowerCase();
export const registeredRepositories = new Map([...experimentPanels, ...externalExperimentSites]
  .map(({ repository }) => [repositoryKey(repository), repository]));
export const ownedRepository = (repository: unknown): repository is string =>
  validRepository(repository) && repositoryKey(repository).startsWith(repositoryKey(repositoryOwner) + '/');

export function isRepositoryArchived(repository: RepositorySummary, assignments: RepositoryCatalog['sections']) {
  return repository.archived || assignments[repositoryKey(repository.repository)]?.includes('archived') === true;
}

export function repositorySectionsFor(repository: RepositorySummary, assignments: RepositoryCatalog['sections']): RepositorySection[] {
  const preferences = assignments[repositoryKey(repository.repository)] ?? [];
  const archived = isRepositoryArchived(repository, assignments);
  return repositorySections.filter((section) => section === 'pinned' ? preferences.includes(section)
    : section === 'archived' ? archived : !archived && repository.activeRank !== undefined);
}

export function validSections(input: unknown): input is RepositorySection[] {
  return Array.isArray(input) && input.every((section) => repositorySections.includes(section));
}

export function sortRepositories(repositories: readonly RepositorySummary[]) {
  const epoch = (date: string | null) => date ? Date.parse(date) : -Infinity;
  return [...repositories].sort((a, b) => epoch(b.pushedAt) - epoch(a.pushedAt) || a.name.localeCompare(b.name));
}

export function rankRepositoryActivity(repositories: readonly RepositorySummary[], assignments: RepositoryCatalog['sections'],
  history: ReadonlyMap<string, readonly string[]> = new Map(), now = Date.now()) {
  const week = 7 * dayMilliseconds;
  const recent = 30 * dayMilliseconds;
  const rank = repositories.flatMap((repo) => {
    if (isRepositoryArchived(repo, assignments)) return [];
    const key = repositoryKey(repo.repository);
    const workCommitDates = Object.values(repo.work?.days ?? {}).flatMap(({ commits }) => commits.map(({ date }) => date));
    const commits = [...new Set([...(history.get(key) ?? []), ...(repo.localHead?.commitDates ?? []), ...workCommitDates])]
      .map((date) => Date.parse(date)).filter((date) => Number.isFinite(date) && date <= now);
    const pending = repo.work?.pending;
    const pendingFiles = pending?.files ?? 0;
    const pendingAhead = Math.max(0, pending?.ahead ?? 0);
    const parsedPendingAt = repo.work?.pendingUpdatedAt ? Date.parse(repo.work.pendingUpdatedAt) : NaN;
    const pendingAt = pendingFiles > 0
      ? (Number.isFinite(parsedPendingAt) ? Math.min(parsedPendingAt, now) : now)
      : 0;
    const latest = Math.max(
      0, ...commits,
      Date.parse(repo.pushedAt ?? '') || 0,
      Date.parse(repo.localHead?.committedAt ?? '') || 0,
      pendingAt,
    );
    if (!latest) return [];
    const age = Math.max(0, (now - latest) / dayMilliseconds);
    const days = (window: number) => new Set(commits.filter((date) => now - date <= window).map((date) => portalDay(new Date(date)))).size;
    const recentDays = days(recent);
    const historicalDays = days(repositoryActivityWindow) - recentDays;
    const weekCommits = Math.max(
      commits.filter((date) => now - date <= week).length,
      repo.work?.committed?.count ?? 0,
    );
    const pendingScore = pendingFiles > 0 ? 8 + Math.min(12, 2.5 * Math.log2(1 + pendingFiles)) : 0;
    const aheadScore = pendingAhead > 0 ? Math.min(8, 2 * Math.log2(1 + pendingAhead)) : 0;
    const commitVolumeScore = weekCommits > 0 ? Math.min(6, Math.log2(1 + weekCommits)) : 0;
    const tier = age <= 7 ? 0 : age <= 30 ? 1 : 2;
    const score = Math.max(0, 30 - age) + 2 * recentDays + .5 * historicalDays + commitVolumeScore + pendingScore + aheadScore;
    return [{ key, tier, score, latest }];
  }).sort((a, b) => a.tier - b.tier || b.score - a.score || b.latest - a.latest || a.key.localeCompare(b.key));
  const selected = rank.slice(0, activeRepositoryLimit).map(({ key }) => key);
  const retainedKey = repositoryKey(retainedActiveRepository);
  if (!selected.includes(retainedKey) && repositories.some((repo) =>
    repositoryKey(repo.repository) === retainedKey && !isRepositoryArchived(repo, assignments))) {
    selected.splice(activeRepositoryLimit - 1, 1, retainedKey);
  }
  const active = new Map(selected.map((key, index) => [key, index + 1]));
  return repositories.map(({ activeRank: _rank, ...repo }) => {
    const activeRank = active.get(repositoryKey(repo.repository));
    return activeRank === undefined ? repo : { ...repo, activeRank };
  });
}

export function withRegisteredRepositories(repositories: readonly RepositorySummary[], registrations = registeredRepositories) {
  const collection = new Map(repositories.map((repository) => [repositoryKey(repository.repository), repository]));
  for (const [key, repository] of registrations) {
    if (!collection.has(key)) {
      collection.set(key, { repository, name: repository.split('/')[1], description: '', pushedAt: null, archived: false, visibility: 'registered' });
    }
  }
  return sortRepositories([...collection.values()]);
}

export function experimentPanelTimeline(catalog: RepositoryCatalog) {
  const repositories = new Map(withRegisteredRepositories(catalog.repositories).map((repo) => [repositoryKey(repo.repository), repo]));
  return [...experimentPanels].sort((a, b) => b.publishedOn.localeCompare(a.publishedOn) || a.title.localeCompare(b.title))
    .map((panel) => {
      const repository = repositories.get(repositoryKey(panel.repository))!;
      return { ...panel, repositoryName: repository.name, sections: repositorySectionsFor(repository, catalog.sections) };
    });
}

export async function fetchGithubRepositories(fetcher: typeof fetch = fetch): Promise<RepositorySnapshot> {
  const repositories = new Map<string, RepositorySummary>();
  const pageSize = 100;
  const signal = AbortSignal.timeout(12000);
  for (let page = 1; ; page++) {
    const response = await fetcher(`https://api.github.com/users/${repositoryOwner}/repos?type=owner&sort=full_name&direction=asc&per_page=${pageSize}&page=${page}`, {
      cache: 'no-cache', signal,
    });
    if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
    const batch: unknown = await response.json();
    if (!Array.isArray(batch)) throw new Error('GitHub sent an invalid repository list.');
    for (const row of batch) {
      if (!ownedRepository(row?.full_name) || row.private !== false || typeof row.name !== 'string') continue;
      repositories.set(repositoryKey(row.full_name), {
        repository: row.full_name,
        name: row.name,
        description: typeof row.description === 'string' ? row.description : '',
        pushedAt: typeof row.pushed_at === 'string' && Number.isFinite(Date.parse(row.pushed_at)) ? row.pushed_at : null,
        archived: row.archived === true,
      });
    }
    if (batch.length < pageSize) break;
  }
  return { checkedAt: new Date().toISOString(), repositories: sortRepositories([...repositories.values()]) };
}
