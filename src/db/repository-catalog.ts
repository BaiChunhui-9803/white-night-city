import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import bundledSnapshot from '../data/repository-catalog-snapshot.json' with { type: 'json' };
import {
  fetchGithubRepositories, ownedRepository, registeredRepositories, repositoryKey, repositorySections, sortRepositories,
  repositorySectionsFor, sectionEditLabels, validSections, withPanelRepositories,
  type RepositoryCatalog, type RepositorySnapshot,
} from '../data/repository-catalog.ts';
import { contentDirectory } from './content.ts';
import { githubCredential, localRepositoryHead, privateRepositoryMetadata } from './registered-repositories.ts';
import { noteRefresh, refreshControl } from '../studio/refresh-control.ts';

const snapshotFile = 'github-repositories.json';
const privateSnapshotFile = 'github-registered-repositories.json';
const sectionsFile = 'repository-sections.json';
const checkoutsFile = 'laboratory-checkouts.json';
const failedRetryMs = 5 * 60_000;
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

export function readRepositoryCatalog(): RepositoryCatalog {
  const saved = readJSON(snapshotFile) as Partial<RepositorySnapshot> | null;
  const snapshot = saved && typeof saved.checkedAt === 'string' && Number.isFinite(Date.parse(saved.checkedAt)) &&
    Array.isArray(saved.repositories) && saved.repositories.every((row) => ownedRepository(row?.repository))
    ? { checkedAt: saved.checkedAt, repositories: saved.repositories.filter(({ visibility }) => visibility !== 'private')
      .map(({ repository, name, description, pushedAt, archived }) => ({ repository, name, description, pushedAt, archived })) } : bundledSnapshot;
  const input = readJSON(sectionsFile) ?? {};
  const sections = Object.fromEntries(Object.entries(input).filter(([key, value]) => ownedRepository(key) && validSections(value)));
  const checkedAt = Date.parse(snapshot.checkedAt);
  return { ...snapshot, repositories: withPanelRepositories(snapshot.repositories), sections,
    stale: lastFailure > checkedAt || Date.now() - checkedAt >= refreshControl('github-repositories').seconds * 1000 };
}

function privateSnapshot(): RepositorySnapshot {
  const saved = readJSON(privateSnapshotFile) as Partial<RepositorySnapshot> | null;
  return saved && typeof saved.checkedAt === 'string' && Array.isArray(saved.repositories)
    ? { checkedAt: saved.checkedAt, repositories: saved.repositories.filter((repo) => repo?.visibility === 'private'
      && ownedRepository(repo.repository) && registeredRepositories.has(repositoryKey(repo.repository))) }
    : { checkedAt: '', repositories: [] };
}

function localMetadata(catalog: RepositoryCatalog) {
  const verified = new Map(privateSnapshot().repositories.map((repo) => [repositoryKey(repo.repository), repo]));
  return sortRepositories(catalog.repositories.map((repo) => repo.visibility === 'registered'
    ? verified.get(repositoryKey(repo.repository)) ?? repo : repo));
}

export function syncRepositoryCatalog(force = false): Promise<RepositoryCatalog> {
  const current = readRepositoryCatalog();
  if (pending) return pending;
  const policy = refreshControl('github-repositories');
  const privateSaved = privateSnapshot();
  const privateDue = current.repositories.some((repo) => repo.visibility === 'registered')
    && Date.now() - (Date.parse(privateSaved.checkedAt) || 0) >= policy.seconds * 1000;
  if (!force && (!policy.enabled || (!current.stale && !privateDue) || lastFailure && Date.now() - lastFailure < failedRetryMs)) {
    return Promise.resolve(current);
  }
  pending = (async () => {
    let publicUpdated = false;
    try {
      writeJSON(snapshotFile, await fetchGithubRepositories());
      publicUpdated = true;
    } catch { /* Private registered repositories can still be checked. */ }
    const snapshot = publicUpdated ? readRepositoryCatalog() : current;
    const registered = snapshot.repositories.filter(({ visibility }) => visibility === 'registered');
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

export async function readLocalRepositoryCatalog(force = false): Promise<RepositoryCatalog> {
  const catalog = force ? await syncRepositoryCatalog(true) : readRepositoryCatalog();
  const checkouts = readJSON(checkoutsFile) as Record<string, unknown> | null;
  const repositories = await Promise.all(localMetadata(catalog).map(async (repo) => {
    const key = repositoryKey(repo.repository);
    const path = checkouts?.[key];
    if (!registeredRepositories.has(key) || typeof path !== 'string') return repo;
    const localHead = await localRepositoryHead(repo.repository, path);
    return localHead ? { ...repo, localHead } : repo;
  }));
  return { ...catalog, repositories, stale: catalog.stale || repositories.some(({ visibility }) => visibility === 'registered') };
}

export function cataloguedRepositories() {
  const catalog = readRepositoryCatalog();
  return { repositories: localMetadata(catalog), sections: catalog.sections };
}

export function changeRepositorySections(repositories: unknown, sections: unknown, mode: unknown) {
  if (!Array.isArray(repositories) || !repositories.length || !repositories.every(ownedRepository) ||
      typeof mode !== 'string' || !Object.hasOwn(sectionEditLabels, mode) || !validSections(sections) ||
      (!sections.length && mode !== 'set')) return null;
  const current = readRepositoryCatalog();
  const keys = new Set(repositories.map(repositoryKey));
  const selected = localMetadata(current).filter((repo) => keys.has(repositoryKey(repo.repository)));
  if (selected.length !== keys.size) return null;
  const changes = Object.fromEntries(selected.map((repo) => {
    const previous = repositorySectionsFor(repo, current.sections);
    const next = repositorySections.filter((section) => {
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
