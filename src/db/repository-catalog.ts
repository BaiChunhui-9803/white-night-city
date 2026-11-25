import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import bundledSnapshot from '../data/repository-catalog-snapshot.json' with { type: 'json' };
import {
  editableRepositorySections, fetchGithubRepositories, ownedRepository, rankRepositoryActivity, repositoryKey, repositoryOwner,
  repositorySectionsFor, sectionEditLabels, sortRepositories, validSections, withRegisteredRepositories,
  type RepositoryCatalog, type RepositoryRemoteBranch, type RepositorySnapshot, type RepositorySummary,
} from '../data/repository-catalog.ts';
import { recentRepositoryDays, savedRepositoryCommitWindow, type RepositoryCommitHistory, type RepositoryCommitWindow } from '../data/repository-activity.ts';
import { midnight, portalDay } from '../data/dispatch.ts';
import { contentDirectory } from './content.ts';
import { cityRepository, githubCredential, localRegisteredRepositories, privateRepositoryMetadata, readRepositoryCheckout } from './registered-repositories.ts';
import { noteRefresh, readRefreshSnapshot, readRefreshSnapshots, refreshControl, storeRefreshSnapshot } from '../studio/refresh-control.ts';
import { readDispatchPeriods } from '../studio/dispatch-periods.ts';

const snapshotFile = 'github-repositories.json';
const privateSnapshotFile = 'github-registered-repositories.json';
const sectionsFile = 'repository-sections.json';
const checkoutsFile = 'laboratory-checkouts.json';
const failedRetryMs = 5 * 60_000;
const retiredHomepage = repositoryKey(repositoryOwner + '/' + repositoryOwner + '.github.io');
type CheckedRepository = { pushedAt?: string; branch?: RepositoryRemoteBranch };
const checkoutHeads = new Map<string, { path: string; head: NonNullable<RepositorySummary['localHead']> }>();
let pending: Promise<RepositoryCatalog> | undefined;
let lastFailure = 0;

function readJSON(name: string): unknown {
  try { return JSON.parse(readFileSync(join(contentDirectory(), name), 'utf8')); }
  catch { return null; }
}

function writeJSON(name: string, value: unknown) {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const temp = join(directory, `.${name}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    renameSync(temp, join(directory, name));
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}

function readCatalog(): RepositoryCatalog {
  const saved = readJSON(snapshotFile) as Partial<RepositorySnapshot> | null;
  const snapshot = saved && typeof saved.checkedAt === 'string' && Number.isFinite(Date.parse(saved.checkedAt)) &&
    Array.isArray(saved.repositories) && saved.repositories.every((row) => ownedRepository(row?.repository))
    ? { checkedAt: saved.checkedAt, repositories: saved.repositories.filter(({ visibility }) => visibility !== 'private')
      .map(({ repository, name, description, pushedAt, archived }) => ({ repository, name, description, pushedAt, archived })) } : bundledSnapshot;
  const input = readJSON(sectionsFile) ?? {};
  const sections: RepositoryCatalog['sections'] = { [retiredHomepage]: ['archived'], ...Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) => ownedRepository(key) && validSections(value)
      ? [[repositoryKey(key), editableRepositorySections.filter((section) => value.includes(section))]] : []),
  ) };
  const checkedAt = Date.parse(snapshot.checkedAt);
  return { ...snapshot, repositories: withRegisteredRepositories(snapshot.repositories), sections,
    stale: lastFailure > checkedAt || Date.now() - checkedAt >= refreshControl('github-repositories').seconds * 1000 };
}

export function readRepositoryCatalog(): RepositoryCatalog {
  const catalog = readCatalog();
  const published = new Set(catalog.repositories.map(({ repository }) => repositoryKey(repository)));
  const sections = Object.fromEntries(Object.entries(catalog.sections).filter(([key]) => published.has(key)));
  return { ...catalog, sections, repositories: rankRepositoryActivity(catalog.repositories, sections) };
}

function privateSnapshot(): RepositorySnapshot {
  const saved = readJSON(privateSnapshotFile) as Partial<RepositorySnapshot> | null;
  return saved && typeof saved.checkedAt === 'string' && Array.isArray(saved.repositories)
    ? { checkedAt: saved.checkedAt, repositories: saved.repositories.filter((repo) => repo?.visibility === 'private'
      && ownedRepository(repo.repository) && localRegisteredRepositories.has(repositoryKey(repo.repository))) }
    : { checkedAt: '', repositories: [] };
}

function registeredCatalog(catalog: RepositoryCatalog) {
  return withRegisteredRepositories(catalog.repositories, localRegisteredRepositories);
}

function localMetadata(catalog: RepositoryCatalog) {
  const verified = new Map(privateSnapshot().repositories.map((repo) => [repositoryKey(repo.repository), repo]));
  const confirmed = readRefreshSnapshots<CheckedRepository>('github-repositories');
  return sortRepositories(registeredCatalog(catalog).map((repo) => {
    const key = repositoryKey(repo.repository);
    const metadata = repo.visibility === 'registered' ? verified.get(key) ?? repo : repo;
    const check = confirmed.get(key);
    const pushedAt = check?.pushedAt;
    const lastPush = pushedAt && Date.parse(pushedAt) > (Date.parse(metadata.pushedAt ?? '') || 0) ? pushedAt : metadata.pushedAt;
    return { ...metadata, pushedAt: lastPush, remoteBranch: check?.branch };
  }));
}

export function saveRepositoryBranch(repository: string, branch: RepositoryRemoteBranch, pushed = false) {
  const key = repositoryKey(repository);
  const previous = readRefreshSnapshot<CheckedRepository>('github-repositories', key);
  const checked = (previous?.branch?.checkedAt ?? 0) > branch.checkedAt ? previous?.branch : branch;
  const pushedAt = pushed && branch.checkedAt >= (Date.parse(previous?.pushedAt ?? '') || 0)
    ? new Date(branch.checkedAt).toISOString() : previous?.pushedAt;
  storeRefreshSnapshot('github-repositories', key, { pushedAt, branch: checked });
}

export function clearRepositoryBranch(repository: string, before: number) {
  const key = repositoryKey(repository);
  const previous = readRefreshSnapshot<CheckedRepository>('github-repositories', key);
  if (previous?.branch && previous.branch.checkedAt <= before) {
    storeRefreshSnapshot('github-repositories', key, { pushedAt: previous.pushedAt });
  }
}

function checkoutPath(key: string, configured: Record<string, unknown> | null) {
  const path = configured?.[key];
  if (typeof path === 'string' && path.trim()) return path;
  if (key === repositoryKey(cityRepository)) return process.cwd();
}

export function findRepositoryCheckout(repository: string) {
  const key = repositoryKey(repository);
  const entry = localMetadata(readCatalog()).find((repo) => repositoryKey(repo.repository) === key);
  const checkouts = readJSON(checkoutsFile) as Record<string, unknown> | null;
  const path = checkoutPath(key, checkouts);
  return entry && path ? { repository: entry, path } : undefined;
}

function rankedLocalCatalog(catalog: RepositoryCatalog, repositories: RepositorySummary[],
  saved = readRefreshSnapshots<RepositoryCommitHistory>('github-commits')): RepositoryCatalog {
  const history = new Map([...saved].flatMap(([key, value]) => {
    const dates = value?.commitDates ?? value?.commits?.map(({ date }) => date);
    return Array.isArray(dates) ? [[key, dates] as const] : [];
  }));
  return { ...catalog, repositories: rankRepositoryActivity(repositories, catalog.sections, history),
    stale: catalog.stale || repositories.some(({ visibility }) => visibility === 'registered') };
}

export function needsRegisteredRepositoryCheck() {
  return localMetadata(readCatalog()).some(({ visibility }) => visibility === 'registered');
}

export function syncRepositoryCatalog(force = false): Promise<RepositoryCatalog> {
  const current = readCatalog();
  if (pending) return pending;
  const policy = refreshControl('github-repositories');
  const privateSaved = privateSnapshot();
  const verified = new Set(privateSaved.repositories.map(({ repository }) => repositoryKey(repository)));
  const privateDue = registeredCatalog(current).some((repo) => repo.visibility === 'registered'
    && (!verified.has(repositoryKey(repo.repository)) || Date.now() - (Date.parse(privateSaved.checkedAt) || 0) >= policy.seconds * 1000));
  if (!force && (!policy.enabled || (!current.stale && !privateDue) || lastFailure && Date.now() - lastFailure < failedRetryMs)) {
    return Promise.resolve(readRepositoryCatalog());
  }
  pending = (async () => {
    let publicUpdated = false;
    try {
      writeJSON(snapshotFile, await fetchGithubRepositories());
      publicUpdated = true;
    } catch { /* Private registered repositories can still be checked. */ }
    const snapshot = publicUpdated ? readCatalog() : current;
    const registered = registeredCatalog(snapshot).filter(({ visibility }) => visibility === 'registered');
    let privateUpdated = 0;
    if (registered.length) {
      const credential = await githubCredential().catch(() => undefined);
      const prior = new Map(privateSaved.repositories.map((repo) => [repositoryKey(repo.repository), repo]));
      const results = credential ? await Promise.allSettled(registered.map(({ repository }) => privateRepositoryMetadata(repository, credential))) : [];
      for (const result of results) {
        if (result.status === 'fulfilled') {
          prior.set(repositoryKey(result.value.repository), result.value);
          privateUpdated++;
        }
      }
      try {
        writeJSON(privateSnapshotFile, { checkedAt: new Date().toISOString(), repositories: [...prior.values()] });
      } catch { privateUpdated = 0; }
    }
    lastFailure = publicUpdated ? 0 : Date.now();
    noteRefresh('github-repositories', publicUpdated && privateUpdated === registered.length ? 'success'
      : publicUpdated || privateUpdated ? 'partial' : 'failed');
    return readRepositoryCatalog();
  })().finally(() => { pending = undefined; });
  return pending;
}

function localWindow(activity: RepositoryCommitWindow, from: string): RepositoryCommitWindow {
  const days = Object.fromEntries(Object.entries(activity.days).filter(([day]) => day >= from));
  const count = Object.values(days).reduce((sum, day) => sum + day.count, 0);
  return { committed: { count, source: 'local' }, days };
}

export async function readLocalRepositoryCatalog(force = false): Promise<RepositoryCatalog> {
  if (force) await syncRepositoryCatalog(true);
  const catalog = readCatalog();
  const checkouts = readJSON(checkoutsFile) as Record<string, unknown> | null;
  const until = Date.now();
  const today = portalDay(new Date(until));
  const workPeriod = { from: recentRepositoryDays(today)[0], to: today };
  const biweeklyWorkPeriod = { from: readDispatchPeriods(undefined, today).selectedPeriod.from, to: today };
  const from = midnight(workPeriod.from < biweeklyWorkPeriod.from ? workPeriod.from : biweeklyWorkPeriod.from);
  const saved = readRefreshSnapshots<RepositoryCommitHistory>('github-commits');
  const repositories = await Promise.all(localMetadata(catalog).map(async (repo) => {
    const key = repositoryKey(repo.repository);
    const path = checkoutPath(key, checkouts);
    const checkout = path ? await readRepositoryCheckout(repo.repository, path, from, until) : undefined;
    const localHead = checkout?.localHead;
    const remoteBranch = localHead?.branch === repo.remoteBranch?.localBranch ? repo.remoteBranch : undefined;
    let pending = checkout?.pending ?? null;
    if (pending && remoteBranch && remoteBranch.localSha === localHead?.sha && remoteBranch.localBranch === checkout?.changes?.branch) {
      pending = { ...pending, ahead: remoteBranch.ahead };
    }
    if (path && localHead) checkoutHeads.set(key, { path, head: localHead });
    else checkoutHeads.delete(key);
    const window = (start: string) => checkout?.activity ? localWindow(checkout.activity, start)
      : savedRepositoryCommitWindow(saved.get(key), repo.pushedAt, midnight(start), until, catalog.stale);
    const work: RepositorySummary['work'] = {
      ...window(workPeriod.from),
      pending,
      ...(checkout?.pendingUpdatedAt ? { pendingUpdatedAt: checkout.pendingUpdatedAt } : {}),
      checkout: checkout?.changes,
    };
    return { ...repo, ...(localHead ? { localHead } : {}), localMerge: checkout?.localMerge, remoteBranch, work,
      biweeklyWork: window(biweeklyWorkPeriod.from) };
  }));
  return { ...rankedLocalCatalog(catalog, repositories, saved), workPeriod, biweeklyWorkPeriod };
}

export function cataloguedRepositories() {
  const catalog = readCatalog();
  const checkouts = readJSON(checkoutsFile) as Record<string, unknown> | null;
  const repositories = localMetadata(catalog).map((repo) => {
    const key = repositoryKey(repo.repository);
    const saved = checkoutHeads.get(key);
    return saved && saved.path === checkoutPath(key, checkouts) ? { ...repo, localHead: saved.head } : repo;
  });
  return rankedLocalCatalog(catalog, repositories);
}

export function changeRepositorySections(repositories: unknown, sections: unknown, mode: unknown) {
  if (!Array.isArray(repositories) || !repositories.length || !repositories.every(ownedRepository) ||
      typeof mode !== 'string' || !Object.hasOwn(sectionEditLabels, mode) ||
      !validSections(sections) || sections.includes('active') ||
      (!sections.length && mode !== 'set')) return null;
  const current = readCatalog();
  const keys = new Set(repositories.map(repositoryKey));
  const selected = localMetadata(current).filter((repo) => keys.has(repositoryKey(repo.repository)));
  if (selected.length !== keys.size) return null;
  const changes = Object.fromEntries(selected.map((repo) => {
    const previous = repositorySectionsFor(repo, current.sections);
    const next = editableRepositorySections.filter((section) => {
      const picked = sections.includes(section);
      if (mode === 'set') return picked;
      if (mode === 'add') return picked || previous.includes(section);
      return !picked && previous.includes(section);
    });
    return [repositoryKey(repo.repository), next];
  }));
  writeJSON(sectionsFile, { ...current.sections, ...changes });
  return changes;
}

export function saveRepositorySections(repository: unknown, sections: unknown) {
  if (!ownedRepository(repository)) return null;
  return changeRepositorySections([repository], sections, 'set')?.[repositoryKey(repository)] ?? null;
}
