import { githubCommits, type RepositoryCommit } from '../data/repository-activity.ts';
import { repositoryKey, repositorySectionsFor, type RepositorySummary } from '../data/repository-catalog.ts';
import { cataloguedRepositories } from '../db/repository-catalog.ts';
import { githubCredential } from '../db/registered-repositories.ts';
import { noteRefresh, readRefreshSnapshot, storeRefreshSnapshot } from './refresh-control.ts';

interface CommitHistory { commits: RepositoryCommit[]; checkedAt: number; stale: boolean; }
const pending = new Map<string, Promise<CommitHistory>>();
const saved = (key: string) => readRefreshSnapshot<CommitHistory>('github-commits', key);

function syncHistory(repo: RepositorySummary, credential: string | undefined) {
  const key = repositoryKey(repo.repository);
  const previous = pending.get(key);
  if (previous) return previous;
  const promise = (async () => {
    if (repo.visibility && !credential) throw new Error('GitHub credentials are unavailable for this repository.');
    const response = await fetch(`https://api.github.com/repos/${repo.repository}/commits?per_page=5`, {
      headers: { Accept: 'application/vnd.github+json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
      signal: AbortSignal.timeout(9_000), redirect: 'error',
    });
    if (!response.ok && response.status !== 409) throw new Error('GitHub commit history is unavailable.');
    const payload: unknown = response.status === 409 ? [] : await response.json();
    if (!Array.isArray(payload)) throw new Error('GitHub returned an invalid commit history.');
    const history = { commits: githubCommits(payload), checkedAt: Date.now(), stale: false };
    storeRefreshSnapshot('github-commits', key, history);
    return history;
  })().catch((error) => {
    const previous = saved(key);
    if (previous) storeRefreshSnapshot('github-commits', key, { ...previous, stale: true });
    throw error;
  }).finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

export async function readCommitHistory(repository: string, force = false) {
  const key = repositoryKey(repository);
  const repo = cataloguedRepositories().repositories.find((item) => repositoryKey(item.repository) === key);
  if (!repo) throw new Error('Repository is outside the catalogue.');
  const existing = saved(key);
  if (!force) return existing;
  try { return await syncHistory(repo, await githubCredential().catch(() => undefined)); }
  catch (error) {
    if (existing) return { ...existing, stale: true };
    throw error;
  }
}

function activeRepositories() {
  const { repositories, sections } = cataloguedRepositories();
  return repositories.filter((repo) => repositorySectionsFor(repo, sections).includes('active'));
}

export const needsCommitHistoryCache = () => activeRepositories().some(({ repository }) => !saved(repositoryKey(repository)));

export async function syncActiveCommitHistories() {
  const active = activeRepositories();
  const credential = await githubCredential().catch(() => undefined);
  let failures = 0;
  for (let offset = 0; offset < active.length; offset += 3) {
    const results = await Promise.allSettled(active.slice(offset, offset + 3).map((repo) => syncHistory(repo, credential)));
    failures += results.filter(({ status }) => status === 'rejected').length;
  }
  noteRefresh('github-commits', failures === 0 ? 'success' : failures === active.length ? 'failed' : 'partial');
}
