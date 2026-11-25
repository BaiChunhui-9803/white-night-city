import { existsSync } from 'node:fs';
import { ownedRepository, repositoryKey, type RepositoryCommitReceipt, type RepositoryPushReply, type RepositoryRemoteBranch,
  type RepositorySyncReply } from '../data/repository-catalog.ts';
import { parseRepositoryStatus, repositoryStatusArgs, runGit } from '../db/local-git.ts';
import { gitHubRepository } from '../db/registered-repositories.ts';
import { clearRepositoryBranch, findRepositoryCheckout, readLocalRepositoryCatalog, saveRepositoryBranch } from '../db/repository-catalog.ts';
import { readCommitHistory } from './github-commit-history.ts';

const branchPrefix = 'refs/heads/';
const updating = new Set<string>();

export class RepositoryPushError extends Error {
  readonly status: number;
  reply?: RepositoryPushReply;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

function gitFailure(error: unknown) {
  const failure = error as { message?: string; stdout?: string; stderr?: string; killed?: boolean } | undefined;
  return { detail: [failure?.message, failure?.stdout, failure?.stderr].join('\n'), timedOut: !!failure?.killed };
}

function rejectedPush(error: unknown) {
  const { detail, timedOut } = gitFailure(error);
  if (/(non.fast.forward|fetch first|tip of your current branch is behind)/i.test(detail)) {
    return new RepositoryPushError('The remote branch has newer commits. Bring the changes into your local branch before pushing again.');
  }
  if (/(authentication failed|permission denied|access denied|invalid username or token|could not read (username|password)|repository not found|returned error: (401|403))/i.test(detail)) {
    return new RepositoryPushError('GitHub rejected the credentials or repository access.', 502);
  }
  if (/(hook declined|hook failed|protected branch|repository rule|remote rejected)/i.test(detail)) {
    return new RepositoryPushError('A Git hook or GitHub repository rule rejected this push.');
  }
  return new RepositoryPushError(timedOut ? 'Git did not confirm the push before the timeout. Check the branch status before retrying.'
    : 'Git could not complete the push. Check the remote connection and branch status.', 502);
}

function rejectedCommit(error: unknown) {
  const { detail, timedOut } = gitFailure(error);
  if (/(author identity unknown|please tell me who you are|unable to auto-detect email address|empty ident name)/i.test(detail)) {
    return new RepositoryPushError('Set Git user.name and user.email for this checkout, then retry.');
  }
  if (/(failed to sign the data|gpg.+(failed|error)|signing failed)/i.test(detail)) {
    return new RepositoryPushError('Git could not sign the commit. Check the signing configuration and retry.');
  }
  return new RepositoryPushError(timedOut ? 'Git did not finish creating the commit before the timeout. Review the refreshed local state.'
    : 'Git could not create a commit. Review the staged files and any commit hook output in your local checkout.');
}

type CheckoutGit = (args: string[], timeout?: number) => Promise<string>;
const inCheckout = (checkout: string, run = runGit): CheckoutGit => (args, timeout) => run(['-C', checkout, ...args], undefined, timeout);

async function checkCheckoutRepository(repository: string, git: CheckoutGit) {
  const origin = await git(['config', '--get', 'remote.origin.url']).catch(() => '');
  if (gitHubRepository(origin) !== repositoryKey(repository)) throw new RepositoryPushError('The local checkout no longer matches this repository.');
}

const checkedOutRef = (git: CheckoutGit) => git(['symbolic-ref', '--quiet', 'HEAD']).then((ref) => ref.trim(), () => '');

async function resolveBranchTarget(branch: string, git: CheckoutGit) {
  const localRef = branchPrefix + branch;
  const refs = await git(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)', '--', localRef]);
  const [verifiedRef, localSha, trackedRemote, trackedBranch] = refs.trimEnd().split('\0');
  if (verifiedRef !== localRef || !/^[a-f0-9]{40}$/.test(localSha)) {
    throw new RepositoryPushError('Choose an existing local branch with a commit.');
  }
  const remote = trackedRemote || 'origin';
  const targetRef = trackedBranch || localRef;
  if (!targetRef.startsWith(branchPrefix) || (!!trackedRemote !== !!trackedBranch)) {
    throw new RepositoryPushError('The configured upstream must point to a branch in this repository.');
  }
  return { branch, localRef, localSha, remote, targetRef, trackedRemote };
}

type BranchTarget = Awaited<ReturnType<typeof resolveBranchTarget>>;

async function resolvePushTarget(repository: string, expectedBranch: string, git: CheckoutGit) {
  await checkCheckoutRepository(repository, git);
  const localRef = await checkedOutRef(git);
  if (!localRef.startsWith(branchPrefix)) throw new RepositoryPushError('Switch to a local branch before pushing.');
  if (localRef !== branchPrefix + expectedBranch) throw new RepositoryPushError('The checked-out branch changed. Review the updated branch before pushing.');

  const target = await resolveBranchTarget(expectedBranch, git);
  const destinations = (await git(['remote', 'get-url', '--push', '--all', '--', target.remote]).catch(() => '')).trim();
  if (!destinations || destinations.split(/\r?\n/).some((url) => gitHubRepository(url) !== repositoryKey(repository))) {
    throw new RepositoryPushError('The configured push destination does not match this GitHub repository.');
  }
  return { ...target, destinations: destinations.split(/\r?\n/) };
}

type PushTarget = Awaited<ReturnType<typeof resolvePushTarget>>;

async function fetchRemoteBranches(repository: string, remote: string, git: CheckoutGit) {
  const urls = (await git(['remote', 'get-url', '--all', '--', remote]).catch(() => '')).trim();
  if (!urls || urls.split(/\r?\n/).some((url) => gitHubRepository(url) !== repositoryKey(repository))) {
    throw new RepositoryPushError('The fetch remote does not match this GitHub repository.');
  }
  try {
    // Explicit refspec and empty refmap keep configured fetch rules away from local branches.
    await git(['fetch', '--atomic', '--prune', '--no-prune-tags', '--no-tags', '--no-recurse-submodules',
      '--no-write-fetch-head', '--refmap=', '--', remote, '+' + branchPrefix + '*:refs/remotes/' + remote + '/*'], 45_000);
  } catch {
    throw new RepositoryPushError('Git could not fetch the latest branches from GitHub. Check the connection and credentials, then retry.', 502);
  }
}

async function checkCommitCheckout(target: BranchTarget, git: CheckoutGit) {
  const status = await git([...repositoryStatusArgs]).then(parseRepositoryStatus)
    .catch(() => { throw new RepositoryPushError('Git could not read the working tree. Refresh the repository and retry.'); });
  if (status.summary.branch !== target.branch || status.head !== target.localSha) {
    throw new RepositoryPushError('The checkout changed while Git was reading it. Review the refreshed repository and retry.');
  }
  return status;
}

async function planFastForward(target: BranchTarget, git: CheckoutGit) {
  const branch = target.targetRef.slice(branchPrefix.length), upstream = target.remote + '/' + branch;
  const remoteTip = (await git(['rev-parse', '--verify', '--quiet', 'refs/remotes/' + upstream]).catch(() => '')).trim();
  if (!remoteTip) {
    if (target.trackedRemote) throw new RepositoryPushError('The tracked branch ' + upstream + ' is gone on GitHub. Review its upstream configuration.');
    return { upstream, remoteTip: target.localSha, behind: 0 };
  }
  if (remoteTip === target.localSha) return { upstream, remoteTip, behind: 0 };

  const difference = (await git(['rev-list', '--left-right', '--count', target.localSha + '...' + remoteTip]).catch(() => '')).trim();
  const counts = /^(\d+)\s+(\d+)$/.exec(difference);
  if (!counts) throw new RepositoryPushError('Git could not compare ' + target.branch + ' with ' + upstream + '.');
  const ahead = Number(counts[1]), behind = Number(counts[2]);
  if (ahead && behind) {
    throw new RepositoryPushError(target.branch + ' has diverged from ' + upstream + ' (' + ahead + ' ahead, ' + behind
      + ' behind). Reconcile the branches in Git before updating.');
  }
  return { upstream, remoteTip, behind };
}

async function fastForwardWorkingTree(git: CheckoutGit, upstream: string, remoteTip: string) {
  try { await git(['merge', '--ff-only', '--no-autostash', '--no-edit', remoteTip], 30_000); }
  catch {
    throw new RepositoryPushError('Git could not fast-forward to ' + upstream + '. Review local changes that overlap the remote update before retrying.');
  }
}

async function syncCheckedOutBranch(repository: string, target: PushTarget, git: CheckoutGit) {
  await fetchRemoteBranches(repository, target.remote, git);
  const { upstream, remoteTip, behind } = await planFastForward(target, git);
  const status = await checkCommitCheckout(target, git);
  if (!behind) return { target, status, fastForwarded: 0 };
  await fastForwardWorkingTree(git, upstream, remoteTip);
  const synced = { ...target, localSha: remoteTip };
  return { target: synced, status: await checkCommitCheckout(synced, git), fastForwarded: behind };
}

async function verifyRemoteBranch(target: PushTarget, git: CheckoutGit): Promise<RepositoryRemoteBranch> {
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

async function pushTarget(target: PushTarget, git: CheckoutGit) {
  const { branch, localRef, remote, targetRef, trackedRemote } = target;

  const refspec = localRef + ':' + targetRef;
  let output = '', failure: RepositoryPushError | undefined;
  try {
    const tracking = trackedRemote ? [] : ['--set-upstream'];
    output = await git(['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', ...tracking, '--', remote, refspec], 120_000);
  } catch (error) { failure = rejectedPush(error); }
  const updated = output.split(/\r?\n/).some((line) => /^[ *]\t/.test(line) && line.split('\t')[1] === refspec);
  const remoteBranch = await verifyRemoteBranch(target, git).catch(() => undefined);
  const verified = remoteBranch?.head === target.localSha;
  const result = { branch, target: remote + '/' + targetRef.slice(branchPrefix.length), updated, verified, remoteBranch };
  if (failure && !verified) {
    failure.reply = result;
    throw failure;
  }
  return result;
}

export async function pushCheckedOutBranch(repository: string, checkout: string, expectedBranch: string, run = runGit) {
  const git = inCheckout(checkout, run);
  return pushTarget(await resolvePushTarget(repository, expectedBranch, git), git);
}

const operationMarkers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer'];

async function checkCheckoutReady(target: BranchTarget, git: CheckoutGit) {
  const [initial, markers] = await Promise.all([
    checkCommitCheckout(target, git),
    git(['rev-parse', '--path-format=absolute', ...operationMarkers.flatMap((marker) => ['--git-path', marker])]),
  ]).catch((error) => {
    if (error instanceof RepositoryPushError) throw error;
    throw new RepositoryPushError('Git could not check for a pending operation in this checkout.');
  });
  if (initial.workingTree.conflicts || markers.trim().split(/\r?\n/).some((path) => existsSync(path))) {
    throw new RepositoryPushError('Finish the in-progress Git operation and resolve any conflicts before updating the branch.');
  }
}

export async function commitAndPushCheckedOutBranch(repository: string, checkout: string, expectedBranch: string, run = runGit) {
  const git = inCheckout(checkout, run);
  let target = await resolvePushTarget(repository, expectedBranch, git);
  let createdCommit: RepositoryCommitReceipt | undefined;
  let fastForwarded = 0;
  await checkCheckoutReady(target, git);
  try {
    const synced = await syncCheckedOutBranch(repository, target, git);
    target = synced.target;
    fastForwarded = synced.fastForwarded;
    const { status } = synced;
    if (status.workingTree.files) {
      let staged: string;
      try {
        await git(['add', '--all'], 60_000);
        staged = await git(['diff', '--cached', '--name-only', '-z', '--']);
      } catch {
        throw new RepositoryPushError('Git could not stage the current changes. Review the updated working-tree status and retry.');
      }
      const files = staged.split('\0').filter(Boolean).length;
      if (files) {
        const [ref, sha] = await Promise.all([git(['symbolic-ref', '--quiet', 'HEAD']).catch(() => ''),
          git(['rev-parse', '--verify', 'HEAD']).catch(() => '')]);
        if (ref.trim() !== target.localRef || sha.trim() !== target.localSha) {
          throw new RepositoryPushError('The checkout changed after staging. Review the staged files and retry.');
        }
        try { await git(['commit', '-m', 'Update ' + repository.split('/')[1] + ' from Laboratory'], 60_000); }
        catch (error) { throw rejectedCommit(error); }
        const newSha = (await git(['rev-parse', '--verify', target.localRef]).catch(() => '')).trim();
        if (!/^[a-f0-9]{40}$/.test(newSha) || newSha === target.localSha) {
          throw new RepositoryPushError('Git could not confirm the new local commit. Review the refreshed repository state.');
        }
        createdCommit = { sha: newSha, files };
        target = await resolvePushTarget(repository, expectedBranch, git);
        if (target.localSha !== createdCommit.sha) {
          throw new RepositoryPushError('The branch changed after the local commit. Review the refreshed branch before pushing.');
        }
      }
    }
    return { ...await pushTarget(target, git), createdCommit, fastForwarded };
  } catch (error) {
    if (error instanceof RepositoryPushError && (createdCommit || fastForwarded)) {
      error.reply = { ...error.reply, createdCommit, fastForwarded };
    }
    throw error;
  }
}

async function refreshBranchHistory(repository: string, branch?: RepositoryRemoteBranch) {
  if (!branch?.head) return false;
  const history = await readCommitHistory(repository, true, branch.name).catch(() => undefined);
  return !!history && !history.stale && history.commits.some(({ sha }) => sha === branch.head);
}

export async function pushRepository(repository: unknown, branch: unknown, run = runGit) {
  if (!ownedRepository(repository) || typeof branch !== 'string' || !branch) {
    throw new RepositoryPushError('Choose a repository and its checked-out branch.', 400);
  }
  const key = repositoryKey(repository);
  if (updating.has(key)) throw new RepositoryPushError('Git is already updating this repository.');
  const checkout = findRepositoryCheckout(repository);
  if (!checkout) throw new RepositoryPushError('This repository needs a verified local checkout before it can be pushed.');
  if (checkout.repository.archived) throw new RepositoryPushError('GitHub has archived this repository.');
  updating.add(key);
  try {
    const startedAt = Date.now();
    let result: RepositoryPushReply, failure: RepositoryPushError | undefined;
    try { result = await commitAndPushCheckedOutBranch(checkout.repository.repository, checkout.path, branch, run); }
    catch (error) {
      if (!(error instanceof RepositoryPushError) || !error.reply?.target) throw error;
      result = error.reply;
      failure = error;
    }
    let branchSaved = false;
    if (result.remoteBranch) {
      try {
        saveRepositoryBranch(repository, result.remoteBranch, result.updated && result.verified);
        branchSaved = true;
      } catch {}
    } else {
      try { clearRepositoryBranch(repository, startedAt); } catch {}
    }
    const historyFresh = await refreshBranchHistory(repository, result.remoteBranch);
    const catalog = await readLocalRepositoryCatalog().catch(() => undefined);
    const reply = { ...result, catalog, refreshed: !!catalog && branchSaved, historyFresh };
    if (failure) { failure.reply = reply; throw failure; }
    return reply;
  } finally { updating.delete(key); }
}

export async function fetchRepository(repository: unknown, run = runGit) {
  if (!ownedRepository(repository)) throw new RepositoryPushError('Choose a registered repository.', 400);
  const key = repositoryKey(repository);
  if (updating.has(key)) throw new RepositoryPushError('Git is already updating this repository.');
  const checkout = findRepositoryCheckout(repository);
  if (!checkout) throw new RepositoryPushError('Register a local checkout to fetch Git history.', 404);
  updating.add(key);
  try {
    await fetchRemoteBranches(repository, 'origin', inCheckout(checkout.path, run));
  } finally { updating.delete(key); }
}

export async function syncRepositoryBranch(repository: unknown, branch: unknown, run = runGit): Promise<RepositorySyncReply> {
  if (!ownedRepository(repository) || typeof branch !== 'string' || !branch) {
    throw new RepositoryPushError('Choose a repository and a local branch.', 400);
  }
  const key = repositoryKey(repository);
  if (updating.has(key)) throw new RepositoryPushError('Git is already updating this repository.');
  const checkout = findRepositoryCheckout(repository);
  if (!checkout) throw new RepositoryPushError('This repository needs a verified local checkout before it can be synced.', 404);
  updating.add(key);
  try {
    const git = inCheckout(checkout.path, run);
    await checkCheckoutRepository(repository, git);
    const target = await resolveBranchTarget(branch, git);
    if (!target.trackedRemote) throw new RepositoryPushError('Configure a GitHub upstream for ' + branch + ' before syncing.');
    await fetchRemoteBranches(repository, target.remote, git);
    const { upstream, remoteTip, behind } = await planFastForward(target, git);
    const readHead = () => git(['rev-parse', '--verify', target.localRef]).then((sha) => sha.trim(), () => '');
    if (await readHead() !== target.localSha) throw new RepositoryPushError('The local branch changed. Refresh its status and retry.');
    if (behind && await checkedOutRef(git) === target.localRef) {
      await checkCheckoutReady(target, git);
      await fastForwardWorkingTree(git, upstream, remoteTip);
    } else if (behind) {
      try {
        // A non-forced fetch into refs/heads rejects divergent updates and branches checked out in another worktree.
        await git(['fetch', '--atomic', '--no-force', '--no-prune', '--no-prune-tags', '--no-tags', '--no-recurse-submodules',
          '--no-write-fetch-head', '--refmap=', '--', '.', remoteTip + ':' + target.localRef], 30_000);
      } catch (error) {
        if (/checked out/i.test(gitFailure(error).detail)) {
          throw new RepositoryPushError(branch + ' is checked out in another worktree. Update it from that worktree.');
        }
        throw new RepositoryPushError('Git could not fast-forward ' + branch + ' to ' + upstream + '. Refresh its status and retry.');
      }
    }
    const head = await readHead();
    if (head !== (behind ? remoteTip : target.localSha)) throw new RepositoryPushError('Git could not confirm the new local branch tip.');
    const catalog = await readLocalRepositoryCatalog().catch(() => undefined);
    return { target: upstream, head, fastForwarded: behind, catalog };
  } finally { updating.delete(key); }
}

export async function refreshRepositoryBranches() {
  const catalog = await readLocalRepositoryCatalog(true);
  await Promise.allSettled(catalog.repositories.filter(({ localHead }) => !!localHead?.branch).map(async (repo) => {
    const key = repositoryKey(repo.repository);
    if (updating.has(key)) return;
    const checkout = findRepositoryCheckout(repo.repository);
    if (!checkout || !repo.localHead?.branch) return;
    const git = inCheckout(checkout.path);
    updating.add(key);
    try {
      await fetchRemoteBranches(repo.repository, 'origin', git);
      const target = await resolvePushTarget(repo.repository, repo.localHead.branch, git);
      const branch = await verifyRemoteBranch(target, git);
      saveRepositoryBranch(repo.repository, branch);
      await refreshBranchHistory(repo.repository, branch);
    } finally { updating.delete(key); }
  }));
  return readLocalRepositoryCatalog();
}
