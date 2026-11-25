import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RepositoryCheckoutChanges, RepositoryFileChange, RepositoryWorkingTree } from '../data/repository-activity.ts';
import type { LocalMergeSummary, RepositoryBranch } from '../data/repository-branches.ts';

export function runGit(args: string[], input?: string, timeout = 6000) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', ...args], {
      encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
    }, (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

type FileState = Omit<RepositoryFileChange, 'path'> & { tracked: boolean };
const statusFields: Readonly<Record<string, number>> = { '1': 8, '2': 9, u: 10, '?': 1 };
export const repositoryStatusArgs = ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'] as const;

function statusPath(record: string, fields: number) {
  let separator = -1;
  for (let field = 0; field < fields; field++) {
    separator = record.indexOf(' ', separator + 1);
    if (separator < 0) return '';
  }
  return record.slice(separator + 1);
}

export function parseRepositoryStatus(text: string) {
  let branch = 'HEAD', upstream: string | null = null, ahead = 0, behind = 0;
  let head: string | null = null;
  let initial = false, hasTrackingCounts = false;
  const files = new Map<string, FileState>();
  const records = text.split('\0');
  for (let index = 0; index < records.length; index++) {
    const row = records[index];
    if (row.startsWith('# ')) {
      if (row.startsWith('# branch.oid ')) {
        const oid = row.slice(13);
        initial = oid === '(initial)';
        head = initial ? null : oid;
      }
      else if (row.startsWith('# branch.head ')) branch = row.slice(14);
      else if (row.startsWith('# branch.upstream ')) upstream = row.slice(18);
      else if (row.startsWith('# branch.ab ')) {
        const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(row);
        if (counts) { ahead = Number(counts[1]); behind = Number(counts[2]); hasTrackingCounts = true; }
      }
      continue;
    }
    const kind = row[0];
    const fields = statusFields[kind];
    if (!fields) continue;
    if (kind === '2') index++; // A rename carries a second, NUL-terminated source path.
    const path = statusPath(row, fields);
    if (!path) continue;
    const state = files.get(path) ?? { tracked: false, staged: false, unstaged: false, untracked: false, conflict: false };
    state.tracked ||= kind !== '?';
    state.untracked ||= kind === '?';
    state.conflict ||= kind === 'u';
    if (kind === '1' || kind === '2') {
      state.staged ||= row[2] !== '.';
      state.unstaged ||= row[3] !== '.';
    }
    files.set(path, state);
  }
  if (branch === '(detached)') branch = 'Detached HEAD';
  const checkout: RepositoryCheckoutChanges = { branch, files: [] };
  let changed = 0, untracked = 0, staged = 0, unstaged = 0, conflicts = 0;
  for (const [path, { tracked, ...file }] of files) {
    changed += Number(tracked);
    untracked += Number(file.untracked);
    staged += Number(file.staged);
    unstaged += Number(file.unstaged);
    conflicts += Number(file.conflict);
    checkout.files.push({ path, ...file });
  }
  const workingTree: RepositoryWorkingTree = { files: files.size, untracked, staged, unstaged, conflicts, ahead: upstream && hasTrackingCounts ? ahead : null };
  return { summary: { branch, upstream, ahead, behind, changed, untracked }, head, initial, workingTree, checkout };
}

export async function readRepositoryStatus(checkout?: string) {
  const prefix = checkout ? ['-C', checkout] : [];
  const parsed = parseRepositoryStatus(await runGit([...prefix, ...repositoryStatusArgs]));
  let pendingUpdatedAt: string | undefined;
  if (parsed.checkout.files.length) {
    const base = checkout ? resolve(checkout) : process.cwd();
    const now = Date.now();
    let newest = 0;
    for (const file of parsed.checkout.files.slice(0, 128)) {
      try {
        const mtime = statSync(resolve(base, file.path)).mtimeMs;
        if (Number.isFinite(mtime) && mtime > newest) newest = Math.min(mtime, now);
      } catch {}
    }
    if (newest > 0) pendingUpdatedAt = new Date(newest).toISOString();
  }
  return { ...parsed, pendingUpdatedAt };
}

export type CheckoutGit = (args: string[]) => Promise<string>;
type LocalBranch = Omit<RepositoryBranch, 'local' | 'github'> & { sha: string };

export async function readLocalBranches(git: CheckoutGit) {
  const heads = 'refs/heads/';
  const originHead = 'refs/remotes/origin/HEAD';
  const [refs, shallow] = await Promise.all([
    git(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:short)%00%(committerdate:iso-strict)%00%(subject)%00%(symref)%00%(upstream:trackshort)', heads, originHead]),
    git(['rev-parse', '--is-shallow-repository']).catch(() => ''),
  ]);
  const originRefs = 'refs/remotes/origin/';
  const complete = shallow.trim() === 'false';
  let preferred = '';
  const branches: LocalBranch[] = refs.split(/\r?\n/).flatMap((line) => {
    const [ref, sha, current, upstream, date, subject, target, tracking] = line.split('\0');
    if (ref === originHead && target?.startsWith(originRefs)) preferred = target.slice(originRefs.length);
    if (!ref.startsWith(heads) || !/^[a-f0-9]{40}$/.test(sha)) return [];
    return [{ name: ref.slice(heads.length), sha, current: current === '*', upstream: upstream || undefined,
      upstreamFastForward: complete && tracking === '<',
      committedAt: Number.isFinite(Date.parse(date)) ? date : undefined, subject: subject?.slice(0, 160) }];
  });
  const base = [preferred, 'main', 'master'].map((name) => branches.find((branch) => branch.name === name)).find(Boolean);
  return { branches, complete, base };
}

export async function readLocalMergeSummary(git: CheckoutGit): Promise<LocalMergeSummary> {
  const { base, complete, branches } = await readLocalBranches(git);
  const unmerged = base && complete
    ? await git(['for-each-ref', '--no-merged=' + base.sha, '--format=%(refname:lstrip=2)', 'refs/heads/'])
      .then((refs) => refs.split(/\r?\n/).filter(Boolean), () => null)
    : null;
  return { base: base?.name, unmerged, branches: branches.map(({ name, sha, current, committedAt, upstream, upstreamFastForward }) =>
    ({ name, sha, current, committedAt, upstream, upstreamFastForward })) };
}
