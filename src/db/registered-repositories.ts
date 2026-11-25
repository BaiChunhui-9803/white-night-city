import { registeredRepositories, repositoryKey, repositoryOwner, type RepositorySummary } from '../data/repository-catalog.ts';
import { groupRepositoryCommits, repositoryCommitSampleSize, validCommit, type RepositoryCommit,
  type RepositoryCheckoutChanges, type RepositoryCommitWindow, type RepositoryWorkingTree } from '../data/repository-activity.ts';
import { readLocalMergeSummary, readRepositoryStatus, runGit } from './local-git.ts';

export const cityRepository = repositoryOwner + '/white-night-city';
export const localRegisteredRepositories = new Map([...registeredRepositories, [repositoryKey(cityRepository), cityRepository]]);

export async function githubCredential() {
  const configured = process.env.WNC_GITHUB_TOKEN?.trim();
  if (configured) return configured;
  const credentials = await runGit(['credential', 'fill'], `protocol=https\nhost=github.com\nusername=${repositoryOwner}\n\n`);
  return credentials.split(/\r?\n/).find((line) => line.startsWith('password='))?.slice(9);
}

async function registeredGithub(repository: string, credential: string) {
  const name = localRegisteredRepositories.get(repositoryKey(repository));
  if (!name) throw new Error('Repository is outside the Laboratory catalogue.');
  const response = await fetch(`https://api.github.com/repos/${name}`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${credential}` },
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
  return response.json();
}

export async function privateRepositoryMetadata(repository: string, credential: string): Promise<RepositorySummary> {
  const data = await registeredGithub(repository, credential);
  if (typeof data?.full_name !== 'string' || repositoryKey(data.full_name) !== repositoryKey(repository) || data.private !== true) {
    throw new Error('GitHub did not confirm this private repository.');
  }
  const date = data.pushed_at;
  return { repository, name: typeof data.name === 'string' ? data.name : repository.split('/')[1],
    description: typeof data.description === 'string' ? data.description : '', archived: data.archived === true,
    pushedAt: typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : null, visibility: 'private' };
}

async function readHead(checkout: string): Promise<RepositorySummary['localHead']> {
  const log = await runGit(['-C', checkout, 'log', '-' + repositoryCommitSampleSize, '--no-show-signature', '--format=%H%x00%cI%x00%D', 'HEAD']);
  const rows = log.trim().split(/\r?\n/).map((line) => line.split('\0'));
  const [sha, date, refs] = rows[0];
  if (!/^[a-f0-9]{40}$/.test(sha) || !Number.isFinite(Date.parse(date))) return;
  const commitDates = rows.flatMap(([, date]) => Number.isFinite(Date.parse(date)) ? [new Date(date).toISOString()] : []);
  return { sha, committedAt: new Date(date).toISOString(), branch: refs?.match(/^HEAD -> ([^,]+)/)?.[1] ?? '', commitDates };
}

interface RepositoryCheckout {
  localHead: RepositorySummary['localHead'];
  localMerge: RepositorySummary['localMerge'];
  activity?: RepositoryCommitWindow;
  pending: RepositoryWorkingTree | null;
  pendingUpdatedAt?: string;
  changes?: RepositoryCheckoutChanges;
}

async function readCommitWindow(checkout: string, head: string[], from: number, until: number): Promise<RepositoryCommitWindow> {
  const log = await runGit(['-C', checkout, 'log', '--no-show-signature', '--no-notes', '-z', '--format=%H%x00%cI%x00%s',
    '--branches', ...head, '--since-as-filter=' + new Date(from).toISOString(), '--until=' + new Date(until).toISOString(), '--']);
  const fields = log.split('\0');
  const commits: RepositoryCommit[] = [];
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [sha, date, subject] = fields.slice(index, index + 3);
    const commit = { sha, date, title: subject.trim() || 'Untitled commit' };
    if (validCommit(commit)) commits.push(commit);
  }
  const { count, days } = groupRepositoryCommits(commits.map(({ date }) => date), commits, from, until);
  return { committed: { count, source: 'local' }, days };
}

export function gitHubRepository(remote: string) {
  const name = remote.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+)$/i)?.[1];
  return name && repositoryKey(name.replace(/\.git$/i, ''));
}

export async function readRepositoryCheckout(repository: string, checkout: string, from: number, until: number): Promise<RepositoryCheckout | undefined> {
  try {
    const remote = await runGit(['-C', checkout, 'config', '--get', 'remote.origin.url']);
    if (gitHubRepository(remote) !== repositoryKey(repository)) return;
  } catch { return; }
  const [status, localHead, localMerge] = await Promise.all([
    readRepositoryStatus(checkout).catch(() => undefined),
    readHead(checkout).catch(() => undefined),
    readLocalMergeSummary((args) => runGit(['-C', checkout, ...args])).catch(() => undefined),
  ]);
  const head = status?.initial ? [] : ['HEAD'];
  const activity = await readCommitWindow(checkout, head, from, until).catch(() => undefined);
  return {
    localHead, localMerge, activity,
    pending: status?.workingTree ?? null,
    pendingUpdatedAt: status?.pendingUpdatedAt,
    changes: status?.checkout,
  };
}
