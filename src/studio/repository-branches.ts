import type { BranchDifference, RepositoryBranch, RepositoryBranchBase, RepositoryBranchReport, RepositoryBranchTip } from '../data/repository-branches.ts';
import { repositoryKey, type RepositorySummary } from '../data/repository-catalog.ts';
import { readLocalBranches, runGit, type CheckoutGit } from '../db/local-git.ts';
import { cataloguedRepositories, findRepositoryCheckout } from '../db/repository-catalog.ts';
import { githubCredential, gitHubRepository } from '../db/registered-repositories.ts';

const heads = 'refs/heads/';
const commitId = /^[a-f0-9]{40}$/;

async function readGitHubBranches(origin: string, run: typeof runGit, checkout?: string) {
  const prefix = checkout ? ['-C', checkout] : [];
  const refs = await run([...prefix, 'ls-remote', '--symref', '--', origin, 'HEAD', heads + '*'], undefined, 9000);
  const branches = new Map<string, string>();
  let defaultName: string | undefined;
  for (const line of refs.split(/\r?\n/)) {
    const [value, ref] = line.split('\t');
    if (ref === 'HEAD' && value.startsWith('ref: ' + heads)) defaultName = value.slice(5 + heads.length);
    else if (ref?.startsWith(heads) && commitId.test(value)) branches.set(ref.slice(heads.length), value);
  }
  const sha = defaultName && branches.get(defaultName);
  return { branches, base: defaultName && sha ? { name: defaultName, sha } : undefined };
}

function localDifference(value: string): BranchDifference | null {
  const match = /^(\d+)\s+(\d+)$/.exec(value.trim());
  return match ? { behind: Number(match[1]), ahead: Number(match[2]) } : null;
}

export async function inspectRepositoryBranches(repository: Pick<RepositorySummary, 'repository' | 'visibility'>,
  checkout?: string, run = runGit): Promise<RepositoryBranchReport> {
  let origin = 'https://github.com/' + repository.repository + '.git';
  let git: CheckoutGit | undefined;
  if (checkout) {
    const inCheckout: CheckoutGit = (args) => run(['-C', checkout, ...args]);
    const configured = (await inCheckout(['remote', 'get-url', 'origin']).catch(() => '')).trim();
    if (gitHubRepository(configured) === repositoryKey(repository.repository)) {
      origin = configured;
      git = inCheckout;
    }
  }

  const [local, github] = await Promise.all([
    git ? readLocalBranches(git).catch(() => undefined) : undefined,
    readGitHubBranches(origin, run, git ? checkout : undefined).catch(() => undefined),
  ]);
  if (!local && !github) throw new Error('Branch information is unavailable.');
  const base: RepositoryBranchReport['base'] = github?.base ? { ...github.base, source: 'github' }
    : local?.base ? { name: local.base.name, sha: local.base.sha, source: 'local' } : undefined;
  const localByName = new Map(local?.branches.map((branch) => [branch.name, branch]));
  let localBase: RepositoryBranchBase | undefined;
  if (git && local?.complete && base?.source === 'github') {
    const localDefault = localByName.get(base.name);
    if (localDefault && localDefault.sha !== base.sha) {
      localBase = { source: 'local', name: localDefault.name, sha: localDefault.sha };
    } else if (!localDefault && local.base) {
      const available = await git(['cat-file', '-e', base.sha + '^{commit}']).then(() => true, () => false);
      if (!available) localBase = { source: 'local', name: local.base.name, sha: local.base.sha };
    }
  }
  const githubBase = base?.source === 'github' ? base : undefined;
  const possibleGitHubTips = new Set(github?.branches.values());
  if (localBase) possibleGitHubTips.add(localBase.sha);
  for (const branch of local?.branches ?? []) if (branch.upstream) possibleGitHubTips.add(branch.sha);
  const names = [...new Set([...localByName.keys(), ...(github?.branches.keys() ?? [])])];
  const tips = new Map<string, Promise<RepositoryBranchTip>>();
  let credential: Promise<string | undefined> | undefined;
  let networkBudget: AbortSignal | undefined;

  async function compare(sha: string, reference?: RepositoryBranchBase): Promise<RepositoryBranchTip> {
    const unknown = { sha, difference: null };
    if (!reference) return unknown;
    if (reference.sha === sha) return { sha, difference: { ahead: 0, behind: 0 }, fork: sha };
    if (git && local?.complete) {
      const result = await git(['rev-list', '--left-right', '--count', reference.sha + '...' + sha]).catch(() => '');
      const difference = localDifference(result);
      if (difference) {
        const common = difference.ahead ? (await git(['merge-base', '--all', reference.sha, sha]).catch(() => '')).trim() : sha;
        return { sha, difference, fork: commitId.test(common) ? common : undefined };
      }
    }
    if (reference.source !== 'github' || !possibleGitHubTips.has(sha)) return unknown;
    credential ??= githubCredential().catch(() => undefined);
    const token = await credential;
    if (repository.visibility && !token) return unknown;
    networkBudget ??= AbortSignal.timeout(7500);
    try {
      const response = await fetch(`https://api.github.com/repos/${repository.repository}/compare/${reference.sha}...${sha}?per_page=1`, {
        headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        signal: networkBudget, redirect: 'error',
      });
      if (!response.ok) return unknown;
      const { ahead_by: ahead, behind_by: behind, merge_base_commit: common } = await response.json();
      if (!Number.isSafeInteger(ahead) || ahead < 0 || !Number.isSafeInteger(behind) || behind < 0) return unknown;
      const fork = ahead === 0 ? sha : common?.sha;
      return { sha, difference: { ahead, behind }, fork: commitId.test(fork) ? fork : undefined };
    } catch { return unknown; }
  }

  async function tip(sha: string | undefined, reference = base) {
    if (!sha) return;
    const key = (reference?.sha ?? '') + ':' + sha;
    let result = tips.get(key);
    if (!result) {
      result = compare(sha, reference);
      tips.set(key, result);
    }
    return result;
  }

  const branches: RepositoryBranch[] = [];
  for (let offset = 0; offset < names.length; offset += 6) {
    const batch = await Promise.all(names.slice(offset, offset + 6).map(async (name) => {
      const checkedOut = localByName.get(name);
      const [localTip, githubTip] = await Promise.all([tip(checkedOut?.sha, localBase ?? base), tip(github?.branches.get(name))]);
      let localIncludedOnGitHub: boolean | undefined;
      if (localBase && githubBase && localTip?.difference?.ahead) {
        const remoteComparison = githubTip?.sha === localTip.sha ? githubTip : await tip(localTip.sha, githubBase);
        if (remoteComparison?.difference) localIncludedOnGitHub = remoteComparison.difference.ahead === 0;
      }
      return { name, current: !!checkedOut?.current, upstream: checkedOut?.upstream, subject: checkedOut?.subject,
        upstreamFastForward: checkedOut?.upstreamFastForward,
        committedAt: checkedOut?.committedAt, local: localTip, github: githubTip, localIncludedOnGitHub };
    }));
    branches.push(...batch);
  }
  const rank = (branch: RepositoryBranch) => branch.current ? 0 : branch.name === base?.name ? 1
    : (branch.local?.difference?.ahead || branch.github?.difference?.ahead) ? 2 : 3;
  branches.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const localBaseDifference = localBase && githubBase ? (await tip(localBase.sha, githubBase))?.difference ?? undefined : undefined;
  const defaultBranch = branches.find(({ name }) => name === githubBase?.name);
  if (localBase?.name === githubBase?.name && defaultBranch?.upstream === 'origin/' + githubBase?.name && localBaseDifference) {
    defaultBranch.upstreamFastForward = localBaseDifference.ahead === 0 && localBaseDifference.behind > 0;
  }
  return { base, localBase, localBaseDifference, branches, localAvailable: !!local, githubAvailable: !!github, checkedAt: Date.now() };
}

export async function readRepositoryBranches(repository: string) {
  const checkout = findRepositoryCheckout(repository);
  const repo = checkout?.repository ?? cataloguedRepositories().repositories.find((item) =>
    repositoryKey(item.repository) === repositoryKey(repository));
  return repo ? inspectRepositoryBranches(repo, checkout?.path) : undefined;
}
