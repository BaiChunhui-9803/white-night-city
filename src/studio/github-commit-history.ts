import { githubCommits, repositoryCommitSampleSize, type RepositoryCommitHistory } from '../data/repository-activity.ts';
import { isRepositoryArchived, repositoryActivityWindow, repositoryKey, type RepositoryCatalog, type RepositorySummary } from '../data/repository-catalog.ts';
import { cataloguedRepositories, readLocalRepositoryCatalog } from '../db/repository-catalog.ts';
import { githubCredential } from '../db/registered-repositories.ts';
import { noteRefresh, readRefreshSnapshot, readRefreshSnapshots, storeRefreshSnapshot } from './refresh-control.ts';

const pending = new Map<string, Promise<RepositoryCommitHistory>>();
const saved = (key: string) => readRefreshSnapshot<RepositoryCommitHistory>('github-commits', key);
const historyKey = (repository: string, branch?: string) => repositoryKey(repository) + (branch ? '@' + branch : '');

async function syncHistory(repo: RepositorySummary, credential: string | undefined, branch?: string): Promise<RepositoryCommitHistory> {
  const key = historyKey(repo.repository, branch);
  const expected = branch && repo.remoteBranch?.name === branch ? repo.remoteBranch.head : null;
  const previous = pending.get(key);
  if (previous) {
    const history = await previous;
    const newer = (Date.parse(repo.pushedAt ?? '') || 0) > (Date.parse(history.pushedAt ?? '') || 0);
    if (newer || (expected && !history.commits.some(({ sha }) => sha === expected))) return syncHistory(repo, credential, branch);
    return history;
  }
  const promise = (async () => {
    if (repo.visibility && !credential) throw new Error('GitHub credentials are unavailable for this repository.');
    const params = new URLSearchParams({ per_page: String(repositoryCommitSampleSize) });
    if (branch) params.set('sha', branch);
    const response = await fetch(`https://api.github.com/repos/${repo.repository}/commits?${params}`, {
      headers: { Accept: 'application/vnd.github+json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
      signal: AbortSignal.timeout(9_000), redirect: 'error',
    });
    if (!response.ok && response.status !== 409) throw new Error('GitHub commit history is unavailable.');
    const payload: unknown = response.status === 409 ? [] : await response.json();
    if (!Array.isArray(payload)) throw new Error('GitHub returned an invalid commit history.');
    const commits = githubCommits(payload, repositoryCommitSampleSize);
    const history: RepositoryCommitHistory = { commits, commitDates: commits.map(({ date }) => date),
      pushedAt: repo.pushedAt, checkedAt: Date.now(), stale: !!expected && !commits.some(({ sha }) => sha === expected) };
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

export async function readCommitHistory(repository: string, force = false, branch?: string) {
  const key = repositoryKey(repository);
  const repo = cataloguedRepositories().repositories.find((item) => repositoryKey(item.repository) === key);
  if (!repo) throw new Error('Repository is outside the catalogue.');
  const existing = saved(historyKey(key, branch));
  if (!force) return existing;
  try { return await syncHistory(repo, await githubCredential().catch(() => undefined), branch); }
  catch (error) {
    if (existing) return { ...existing, stale: true };
    throw error;
  }
}

function historyCandidates({ repositories, sections }: RepositoryCatalog) {
  const since = Date.now() - repositoryActivityWindow;
  return repositories.filter((repo) => !isRepositoryArchived(repo, sections)
    && (repo.activeRank !== undefined || repo.visibility === 'registered'
      || Date.parse(repo.pushedAt ?? '') >= since || Date.parse(repo.localHead?.committedAt ?? '') >= since));
}

export function needsCommitHistoryCache() {
  const history = readRefreshSnapshots<RepositoryCommitHistory>('github-commits');
  return historyCandidates(cataloguedRepositories()).some(({ repository }) => missingCommitDetails(history.get(repositoryKey(repository))));
}

function missingCommitDetails(history?: RepositoryCommitHistory) {
  return !history?.commitDates || history.commits.length < history.commitDates.length;
}

export async function syncRepositoryCommitHistories() {
  const history = readRefreshSnapshots<RepositoryCommitHistory>('github-commits');
  const candidates = historyCandidates(await readLocalRepositoryCatalog()).filter((repo) => {
    const last = history.get(repositoryKey(repo.repository));
    return !last || missingCommitDetails(last) || last.stale || last.pushedAt !== repo.pushedAt;
  });
  if (!candidates.length) { noteRefresh('github-commits', 'success'); return; }
  const credential = await githubCredential().catch(() => undefined);
  let failures = 0;
  for (let offset = 0; offset < candidates.length; offset += 3) {
    const results = await Promise.allSettled(candidates.slice(offset, offset + 3).map((repo) => syncHistory(repo, credential)));
    failures += results.filter(({ status }) => status === 'rejected').length;
  }
  noteRefresh('github-commits', failures === 0 ? 'success' : failures === candidates.length ? 'failed' : 'partial');
}
