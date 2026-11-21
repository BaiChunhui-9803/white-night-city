import { execFile } from 'node:child_process';
import { registeredRepositories, repositoryKey, repositoryOwner, type RepositorySummary } from '../data/repository-catalog.ts';

function git(args: string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile('git', args, {
      windowsHide: true, timeout: 5000, maxBuffer: 32_768,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
    }, (error, output) => error ? reject(error) : resolve(output.trim()));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export async function githubCredential() {
  const configured = process.env.WNC_GITHUB_TOKEN?.trim();
  if (configured) return configured;
  const credentials = await git(['credential', 'fill'], `protocol=https\nhost=github.com\nusername=${repositoryOwner}\n\n`);
  return credentials.split(/\r?\n/).find((line) => line.startsWith('password='))?.slice(9);
}

async function registeredGithub(repository: string, credential: string) {
  const name = registeredRepositories.get(repositoryKey(repository));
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
  return { repository, name: repository.split('/')[1], description: '', archived: data.archived === true,
    pushedAt: typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : null, visibility: 'private' };
}

export async function localRepositoryHead(repository: string, checkout: string): Promise<RepositorySummary['localHead']> {
  try {
    const remote = await git(['-C', checkout, 'config', '--get', 'remote.origin.url']);
    const slug = remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+)$/i)?.[1];
    if (!slug || repositoryKey(slug.replace(/\.git$/i, '')) !== repositoryKey(repository)) return;
    const head = await git(['-C', checkout, 'log', '-1', '--format=%H%x00%cI%x00%D', 'HEAD']);
    const [sha, date, refs] = head.split('\0');
    if (!/^[a-f0-9]{40}$/.test(sha) || !Number.isFinite(Date.parse(date))) return;
    return { sha, committedAt: new Date(date).toISOString(), branch: refs?.match(/^HEAD -> ([^,]+)/)?.[1] ?? '' };
  } catch { return; }
}
