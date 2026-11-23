import { repositoryGraphPageSize, type RepositoryGraph, type RepositoryGraphCommit, type RepositoryGraphRef } from '../data/repository-branches.ts';
import { repositoryKey } from '../data/repository-catalog.ts';
import { runGit } from '../db/local-git.ts';
import { gitHubRepository } from '../db/registered-repositories.ts';
import { findRepositoryCheckout } from '../db/repository-catalog.ts';

const heads = 'refs/heads/';
const refTypes = [[heads, 'local'], ['refs/remotes/', 'remote'], ['refs/tags/', 'tag']] as const;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export async function readRepositoryGraph(repository: string, limit = repositoryGraphPageSize): Promise<RepositoryGraph | undefined> {
  const checkout = findRepositoryCheckout(repository);
  if (!checkout) return;
  const git = (args: string[], input?: string) => runGit(['-C', checkout.path, '--no-replace-objects', ...args], input);
  const origin = await git(['remote', 'get-url', 'origin']).catch(() => '');
  if (gitHubRepository(origin) !== repositoryKey(repository)) return;

  const [refs, head, branch, shallow] = await Promise.all([
    git(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)',
      ...refTypes.map(([prefix]) => prefix.slice(0, -1))]),
    git(['rev-parse', '--verify', '--quiet', 'HEAD']).then((value) => value.trim(), () => ''),
    git(['symbolic-ref', '--quiet', 'HEAD']).then((value) => value.trim(), () => ''),
    git(['rev-parse', '--is-shallow-repository']).then((value) => value.trim() === 'true'),
  ]);
  const tips = new Map<string, string>();
  const decorations = new Map<string, RepositoryGraphRef[]>();
  let originHead = '';
  function decorate(sha: string, ref: RepositoryGraphRef) {
    const labels = decorations.get(sha) ?? [];
    labels.push(ref);
    decorations.set(sha, labels);
  }
  if (objectId.test(head)) {
    decorate(head, { kind: 'head', name: branch.startsWith(heads) ? 'HEAD → ' + branch.slice(heads.length) : 'HEAD (detached)' });
  }
  for (const line of refs.split(/\r?\n/)) {
    const [ref, object, type, peeled, peeledType, symbolic] = line.split('\0');
    if (ref === 'refs/remotes/origin/HEAD') originHead = symbolic;
    if (symbolic) continue;
    const style = refTypes.find(([prefix]) => ref.startsWith(prefix));
    const sha = type === 'commit' ? object : peeledType === 'commit' ? peeled : '';
    if (!style || !objectId.test(sha)) continue;
    tips.set(ref, sha);
    if (ref !== branch || sha !== head) decorate(sha, { kind: style[1], name: ref.slice(style[0].length) });
  }
  const base = tips.get(originHead) ?? tips.get('refs/remotes/origin/main') ?? tips.get('refs/remotes/origin/master')
    ?? tips.get('refs/heads/main') ?? tips.get('refs/heads/master') ?? (head || undefined);
  const roots = [...new Set([base, head, ...tips.values()].filter((sha): sha is string => !!sha))];
  if (!roots.length) return { commits: [], hasMore: false, shallow };

  const log = await git(['log', '--topo-order', '--max-count=' + (limit + 1), '--no-decorate', '--no-notes', '--no-show-signature',
    '--encoding=UTF-8', '--color=never', '-z', '--format=%H%x00%P%x00%cI%x00%an%x00%s', '--stdin'], roots.join('\n') + '\n');
  const fields = log.split('\0');
  const commits: RepositoryGraphCommit[] = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const [sha, parents, date, author, subject] = fields.slice(index, index + 5);
    commits.push({ sha, parents: parents ? parents.split(' ') : [], date: Number.isFinite(Date.parse(date)) ? date : '',
      author, subject, refs: decorations.get(sha) ?? [] });
  }
  return { commits: commits.slice(0, limit), base, hasMore: commits.length > limit, shallow };
}
