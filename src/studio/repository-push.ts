import { ownedRepository, repositoryKey, type RepositoryRemoteBranch } from '../data/repository-catalog.ts';
import { runGit } from '../db/local-git.ts';
import { gitHubRepository } from '../db/registered-repositories.ts';
import { clearRepositoryBranch, findRepositoryCheckout, readLocalRepositoryCatalog, saveRepositoryBranch } from '../db/repository-catalog.ts';
import { readCommitHistory } from './github-commit-history.ts';

const branchPrefix = 'refs/heads/';
const pushing = new Set<string>();

export class RepositoryPushError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

function rejectedPush(error: unknown) {
  const failure = error as { message?: string; stdout?: string; stderr?: string; killed?: boolean } | undefined;
  const detail = [failure?.message, failure?.stdout, failure?.stderr].join('\n');
  if (/(non.fast.forward|fetch first|tip of your current branch is behind)/i.test(detail)) {
    return new RepositoryPushError('The remote branch has newer commits. Bring the changes into your local branch before pushing again.');
  }
  if (/(authentication failed|permission denied|access denied|invalid username or token|could not read (username|password)|repository not found|returned error: (401|403))/i.test(detail)) {
    return new RepositoryPushError('GitHub rejected the credentials or repository access.', 502);
  }
  if (/(hook declined|hook failed|protected branch|repository rule|remote rejected)/i.test(detail)) {
    return new RepositoryPushError('A Git hook or GitHub repository rule rejected this push.');
  }
  return new RepositoryPushError(failure?.killed ? 'Git did not confirm the push before the timeout. Check the branch status before retrying.'
    : 'Git could not complete the push. Check the remote connection and branch status.', 502);
}

type CheckoutGit = (args: string[], timeout?: number) => Promise<string>;
const inCheckout = (checkout: string, run = runGit): CheckoutGit => (args, timeout) => run(['-C', checkout, ...args], undefined, timeout);

async function resolvePushTarget(repository: string, expectedBranch: string, git: CheckoutGit) {
  const key = repositoryKey(repository);
  const origin = await git(['config', '--get', 'remote.origin.url']).catch(() => '');
  if (gitHubRepository(origin) !== key) throw new RepositoryPushError('The local checkout no longer matches this repository.');
  const localRef = (await git(['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')).trim();
  if (!localRef.startsWith(branchPrefix)) throw new RepositoryPushError('Switch to a local branch before pushing.');
  const branch = localRef.slice(branchPrefix.length);
  if (branch !== expectedBranch) throw new RepositoryPushError('The checked-out branch changed. Review the updated branch before pushing.');

  const refs = await git(['for-each-ref', '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)', '--', localRef]).catch(() => '');
  const [verifiedRef, trackedRemote, trackedBranch] = refs.trimEnd().split('\0');
  if (verifiedRef !== localRef) throw new RepositoryPushError('Create a commit on this branch before pushing.');
  const remote = trackedRemote || 'origin';
  const targetRef = trackedBranch || localRef;
  if (!targetRef.startsWith(branchPrefix) || (!!trackedRemote !== !!trackedBranch)) {
    throw new RepositoryPushError('The configured upstream must point to a branch in this repository.');
  }
  const destinations = (await git(['remote', 'get-url', '--push', '--all', '--', remote]).catch(() => '')).trim();
  if (!destinations || destinations.split(/\r?\n/).some((url) => gitHubRepository(url) !== key)) {
    throw new RepositoryPushError('The configured push destination does not match this GitHub repository.');
  }
  const localSha = (await git(['rev-parse', '--verify', localRef]).catch(() => '')).trim();
  if (!/^[a-f0-9]{40}$/.test(localSha)) throw new RepositoryPushError('Git could not read the local branch commit.');
  return { branch, localRef, localSha, remote, targetRef, trackedRemote, destinations: destinations.split(/\r?\n/) };
}

async function verifyRemoteBranch(target: Awaited<ReturnType<typeof resolvePushTarget>>, git: CheckoutGit): Promise<RepositoryRemoteBranch> {
  const tips = await Promise.all(target.destinations.map(async (destination) => {
    const output = (await git(['ls-remote', '--refs', '--', destination, target.targetRef], 12_000)).trim();
    if (!output) return null;
    const [sha, ref] = output.split('\t');
    if (!/^[a-f0-9]{40}$/.test(sha) || ref !== target.targetRef) throw new Error('GitHub returned an unrecognized branch.');
    return sha;
  }));
  const head = tips[0];
  if (tips.some((tip) => tip !== head)) throw new Error('The configured destinations disagree on the branch tip.');
  let ahead = head === target.localSha ? 0 : null;
  if (head && ahead === null) {
    const count = (await git(['rev-list', '--count', head + '..' + target.localSha]).catch(() => '')).trim();
    if (/^\d+$/.test(count)) ahead = Number(count);
  }
  return { localBranch: target.branch, localSha: target.localSha, remote: target.remote,
    name: target.targetRef.slice(branchPrefix.length), head, ahead, checkedAt: Date.now() };
}

export async function pushCheckedOutBranch(repository: string, checkout: string, expectedBranch: string, run = runGit) {
  const git = inCheckout(checkout, run);
  const target = await resolvePushTarget(repository, expectedBranch, git);
  const { branch, localRef, remote, targetRef, trackedRemote } = target;

  const refspec = localRef + ':' + targetRef;
  let output: string;
  try {
    const tracking = trackedRemote ? [] : ['--set-upstream'];
    output = await git(['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', ...tracking, '--', remote, refspec], 120_000);
  } catch (error) { throw rejectedPush(error); }
  const updated = output.split(/\r?\n/).some((line) => /^[ *]\t/.test(line) && line.split('\t')[1] === refspec);
  const remoteBranch = await verifyRemoteBranch(target, git).catch(() => undefined);
  const verified = !!remoteBranch?.head && remoteBranch.ahead === 0;
  return { branch, target: remote + '/' + targetRef.slice(branchPrefix.length), updated, verified, remoteBranch };
}

async function refreshBranchHistory(repository: string, branch?: RepositoryRemoteBranch) {
  if (!branch?.head) return false;
  const history = await readCommitHistory(repository, true, branch.name).catch(() => undefined);
  return !!history && !history.stale && history.commits.some(({ sha }) => sha === branch.head);
}

export async function pushRepository(repository: unknown, branch: unknown) {
  if (!ownedRepository(repository) || typeof branch !== 'string' || !branch) {
    throw new RepositoryPushError('Choose a repository and its checked-out branch.', 400);
  }
  const key = repositoryKey(repository);
  if (pushing.has(key)) throw new RepositoryPushError('A push is already running for this repository.');
  const checkout = findRepositoryCheckout(repository);
  if (!checkout) throw new RepositoryPushError('This repository needs a verified local checkout before it can be pushed.');
  if (checkout.repository.archived) throw new RepositoryPushError('GitHub has archived this repository.');
  pushing.add(key);
  try {
    const startedAt = Date.now();
    const result = await pushCheckedOutBranch(checkout.repository.repository, checkout.path, branch);
    let branchSaved = false;
    if (result.remoteBranch) {
      try {
        saveRepositoryBranch(repository, result.remoteBranch, result.updated && result.verified);
        branchSaved = true;
      } catch {}
    } else if (result.updated) {
      try { clearRepositoryBranch(repository, startedAt); } catch {}
    }
    const [catalog, historyFresh] = await Promise.all([
      readLocalRepositoryCatalog().catch(() => undefined),
      refreshBranchHistory(repository, result.remoteBranch),
    ]);
    return { ...result, catalog, refreshed: !!catalog && branchSaved, historyFresh };
  } finally { pushing.delete(key); }
}

export async function refreshRepositoryBranches() {
  const catalog = await readLocalRepositoryCatalog(true);
  await Promise.allSettled(catalog.repositories.filter(({ localHead }) => !!localHead?.branch).map(async (repo) => {
    const checkout = findRepositoryCheckout(repo.repository);
    if (!checkout || !repo.localHead?.branch) return;
    const git = inCheckout(checkout.path);
    const target = await resolvePushTarget(repo.repository, repo.localHead.branch, git);
    const branch = await verifyRemoteBranch(target, git);
    saveRepositoryBranch(repo.repository, branch);
    await refreshBranchHistory(repo.repository, branch);
  }));
  return readLocalRepositoryCatalog();
}
