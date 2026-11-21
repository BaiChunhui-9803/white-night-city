import { validRepository } from './repository-activity.ts';
import { experimentPanels, externalExperimentSites } from './experiment-panels.ts';

export const repositoryOwner = 'BaiChunhui-9803';
export const repositoryRefreshMs = 60 * 60_000;
export const repositorySections = ['pinned', 'active', 'archived'] as const;
export const sectionLabels = { pinned: 'Pinned', active: 'Active', archived: 'Archived' } as const;
export const sectionEditLabels = { add: 'Add sections', remove: 'Remove sections', set: 'Set sections' } as const;
export type RepositorySection = typeof repositorySections[number];

export interface RepositorySummary {
  repository: string;
  name: string;
  description: string;
  pushedAt: string | null;
  archived: boolean;
  visibility?: 'registered' | 'private';
  localHead?: { sha: string; branch: string; committedAt: string };
}

export interface RepositorySnapshot {
  checkedAt: string;
  repositories: RepositorySummary[];
}

export interface RepositoryCatalog extends RepositorySnapshot {
  sections: Record<string, RepositorySection[]>;
  stale: boolean;
}

export const repositoryKey = (repository: string) => repository.toLowerCase();
export const registeredRepositories = new Map([...experimentPanels, ...externalExperimentSites]
  .map(({ repository }) => [repositoryKey(repository), repository]));
export const ownedRepository = (repository: unknown): repository is string =>
  validRepository(repository) && repositoryKey(repository).startsWith(repositoryKey(repositoryOwner) + '/');

export function repositorySectionsFor(repository: RepositorySummary, assignments: RepositoryCatalog['sections']): RepositorySection[] {
  return assignments[repositoryKey(repository.repository)] ?? [repository.archived ? 'archived' : 'active'];
}

export function validSections(input: unknown): input is RepositorySection[] {
  return Array.isArray(input) && input.every((section) => repositorySections.includes(section));
}

export function sortRepositories(repositories: readonly RepositorySummary[]) {
  const epoch = (date: string | null) => date ? Date.parse(date) : -Infinity;
  return [...repositories].sort((a, b) => epoch(b.pushedAt) - epoch(a.pushedAt) || a.name.localeCompare(b.name));
}

export function withPanelRepositories(repositories: readonly RepositorySummary[]) {
  const collection = new Map(repositories.map((repository) => [repositoryKey(repository.repository), repository]));
  for (const [key, repository] of registeredRepositories) {
    if (!collection.has(key)) {
      collection.set(key, { repository, name: repository.split('/')[1], description: '', pushedAt: null, archived: false, visibility: 'registered' });
    }
  }
  return sortRepositories([...collection.values()]);
}

export function experimentPanelTimeline(catalog: RepositoryCatalog) {
  const repositories = new Map(withPanelRepositories(catalog.repositories).map((repo) => [repositoryKey(repo.repository), repo]));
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
