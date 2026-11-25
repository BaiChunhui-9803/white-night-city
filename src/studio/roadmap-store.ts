import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isAgentProvider } from '../data/agents.ts';
import { contentDirectory, imageType, MAX_PHOTO_SIZE } from '../db/content.ts';
import { defaultRoadmapGrid, roadmapId, roadmapImageId, roadmapKinds, roadmapTitle, type RoadmapDiagram, type RoadmapDocument, type RoadmapEdge,
  type RoadmapNode, type RoadmapRecord, type RoadmapResource, type RoadmapRevision, type RoadmapSummary } from '../data/roadmaps.ts';
import { experimentProjectPanels } from '../data/experiment-project-links.ts';
import { duplicateRoadmapDiagram, roadmapNodeSize, validateRoadmapDiagram, validateRoadmapGrid } from '../data/roadmap-diagram.ts';

export class RoadmapError extends Error {}
export class RoadmapConflict extends RoadmapError {}

function useDb<T>(action: (db: DatabaseSync) => T) {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'roadmaps.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS roadmaps (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS roadmap_versions (
        roadmap_id TEXT NOT NULL REFERENCES roadmaps(id) ON DELETE CASCADE, revision INTEGER NOT NULL, at INTEGER NOT NULL,
        body TEXT NOT NULL CHECK(json_valid(body)), changes TEXT NOT NULL CHECK(json_valid(changes)),
        nodes TEXT NOT NULL CHECK(json_valid(nodes)), PRIMARY KEY (roadmap_id,revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS roadmap_images (
        id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL
      ) STRICT;`);
    return action(db);
  } finally { db.close(); }
}

const asObject = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
function string(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) throw new RoadmapError('A roadmap field is invalid or too long.');
  return value;
}
export function validateRoadmapId(value: unknown) {
  if (typeof value !== 'string' || !roadmapId.test(value)) throw new RoadmapError('Choose a roadmap or a recorded chat.');
  return value;
}
function unique(items: { id: string }[]) {
  if (new Set(items.map(({ id }) => id)).size !== items.length) throw new RoadmapError('A diagram contains duplicate IDs.');
}

function resource(raw: unknown): RoadmapResource {
  const value = asObject(raw), id = validateRoadmapId(value.id), title = string(value.title, 250);
  if (value.kind === 'repository' || value.kind === 'panel') {
    const repository = string(value.repository, 220);
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new RoadmapError('Choose an experiment repository.');
    if (value.kind === 'repository') return { id, title, kind: value.kind, repository };
    const panel = string(value.panel, 100);
    if (!experimentProjectPanels(repository).some(({ id }) => id === panel)) throw new RoadmapError('Choose a panel linked to that repository.');
    return { id, title, kind: value.kind, repository, panel };
  }
  const conversation = validateRoadmapId(value.conversation);
  const provider = isAgentProvider(value.provider) ? { provider: value.provider } : {};
  if (value.kind === 'conversation') return { id, title, kind: value.kind, conversation, ...provider };
  if (value.kind === 'qa' && typeof value.at === 'number' && Number.isSafeInteger(value.at) && value.at > 0 && value.at < 4_102_444_800_000) {
    return { id, title, kind: value.kind, conversation, turn: validateRoadmapId(value.turn), at: value.at, ...provider };
  }
  throw new RoadmapError('Choose a recording or Q&A turn to attach.');
}

export function validateRoadmap(value: unknown): RoadmapDocument {
  const raw = asObject(value);
  if (!Array.isArray(raw.resources) || !Array.isArray(raw.tags)) throw new RoadmapError('The roadmap draft is incomplete.');
  let graph: RoadmapDiagram, grid: RoadmapDocument['grid'];
  try {
    grid = raw.grid === undefined ? undefined : validateRoadmapGrid(raw.grid);
    graph = validateRoadmapDiagram(raw, grid);
  }
  catch (error) { throw new RoadmapError((error as Error).message); }
  const resources = raw.resources.map(resource);
  unique(resources);
  return { title: string(raw.title, 140), category: string(raw.category, 60).trim(),
    tags: [...new Set(raw.tags.map((tag) => string(tag, 60).trim()).filter(Boolean))], ...graph, resources, ...(grid ? { grid } : {}) };
}

type Saved = Omit<RoadmapRecord, 'document'> & { body: string };
const record = ({ body, ...meta }: Saved): RoadmapRecord => ({ ...meta, document: JSON.parse(body) as RoadmapDocument });
function read(db: DatabaseSync, id: string) {
  const row = db.prepare('SELECT id, revision, updated, body FROM roadmaps WHERE id=?').get(id) as unknown as Saved | undefined;
  if (!row) throw new RoadmapError('That roadmap is unavailable.');
  return row;
}

export function listRoadmaps(): RoadmapSummary[] {
  return useDb((db) => db.prepare(`SELECT id, revision, updated, body->>'$.title' AS title, body->>'$.category' AS category,
    body->'$.tags' AS tags FROM roadmaps ORDER BY updated DESC,id`).all().map((row) => ({
    id: String(row.id), revision: Number(row.revision), updated: Number(row.updated), title: String(row.title),
    category: String(row.category), tags: JSON.parse(String(row.tags)),
  })));
}

export function readRoadmap(id: string) { return useDb((db) => record(read(db, id))); }

function indexDiagram(diagram: RoadmapDiagram) {
  const nodes = new Map<string, { node: RoadmapNode; ancestors: RoadmapNode[] }>();
  const edges = new Map<string, { edge: RoadmapEdge; ancestors: RoadmapNode[] }>();
  function walk(level: RoadmapDiagram, ancestors: RoadmapNode[]) {
    for (const node of level.nodes) {
      nodes.set(node.id, { node, ancestors });
      if (node.subdiagram) walk(node.subdiagram, [...ancestors, node]);
    }
    for (const edge of level.edges) edges.set(edge.id, { edge, ancestors });
  }
  walk(diagram, []);
  return { nodes, edges };
}

const nodeName = (node: RoadmapNode) => node.title.trim() || roadmapKinds[node.kind];
function nodeState(node: RoadmapNode | undefined) {
  return node && [node.kind, node.title, node.text, node.x, node.y, node.color, roadmapNodeSize(node), !!node.subdiagram,
    node.categoryLabel, node.style, node.image, node.table, node.subdiagramPosition];
}

function describe(before: RoadmapDocument, after: RoadmapDocument) {
  const changed = new Set<string>(), lines: string[] = [];
  const next = indexDiagram(after), old = indexDiagram(before);
  for (const id of new Set([...old.nodes.keys(), ...next.nodes.keys()])) {
    const previous = old.nodes.get(id), latest = next.nodes.get(id);
    const one = previous?.node, two = latest?.node;
    const from = previous?.ancestors.map(({ id }) => id).join('/') ?? '';
    const to = latest?.ancestors.map(({ id }) => id).join('/') ?? '';
    if (from === to && JSON.stringify(nodeState(one)) === JSON.stringify(nodeState(two))) continue;
    changed.add(id);
    for (const parent of [...(previous?.ancestors ?? []), ...(latest?.ancestors ?? [])]) changed.add(parent.id);
    const entry = (latest ?? previous)!;
    const label = [...entry.ancestors, entry.node].map(nodeName).join(' / ');
    if (!one || !two) lines.push((one ? 'Removed' : 'Added') + ' · ' + label);
    else if (!one.subdiagram && two.subdiagram) lines.push('Added subdiagram · ' + label);
    else if (one.subdiagram && !two.subdiagram) lines.push('Removed subdiagram · ' + label);
    else {
      const sameFields = one.text === two.text && one.title === two.title && one.kind === two.kind && one.categoryLabel === two.categoryLabel
        && JSON.stringify(one.image) === JSON.stringify(two.image) && JSON.stringify(one.table) === JSON.stringify(two.table);
      const sameColor = one.color === two.color;
      const sameStyle = JSON.stringify(one.style) === JSON.stringify(two.style);
      const sameDrawer = JSON.stringify(one.subdiagramPosition) === JSON.stringify(two.subdiagramPosition);
      const priorSize = roadmapNodeSize(one), size = roadmapNodeSize(two);
      const sameSize = priorSize.width === size.width && priorSize.height === size.height;
      const samePosition = one.x === two.x && one.y === two.y && from === to;
      let action = 'Edited';
      if (sameFields && sameColor && sameStyle && sameDrawer) action = sameSize ? 'Moved' : 'Resized';
      else if (sameFields && sameSize && samePosition) action = !sameDrawer ? 'Moved subdiagram' : sameStyle ? 'Changed color' : 'Styled';
      lines.push(action + ' · ' + label);
    }
  }
  const connectionChanges = new Set<string>();
  for (const id of new Set([...old.edges.keys(), ...next.edges.keys()])) {
    const previous = old.edges.get(id), latest = next.edges.get(id);
    if (JSON.stringify(previous?.edge) === JSON.stringify(latest?.edge)) continue;
    for (const entry of [previous, latest]) {
      if (!entry) continue;
      const { edge, ancestors } = entry;
      changed.add(edge.from);
      changed.add(edge.to);
      for (const parent of ancestors) changed.add(parent.id);
      const scope = ancestors.map(nodeName).join(' / ');
      connectionChanges.add(scope ? 'Updated connections · ' + scope : 'Updated connections');
    }
  }
  lines.push(...connectionChanges);
  if (before.title !== after.title) lines.push('Renamed · ' + roadmapTitle(after.title));
  if (before.category !== after.category || JSON.stringify(before.tags) !== JSON.stringify(after.tags)) lines.push('Updated category or tags');
  if (JSON.stringify(before.resources) !== JSON.stringify(after.resources)) lines.push('Updated related resources');
  const previousGrid = before.grid ?? defaultRoadmapGrid, grid = after.grid ?? defaultRoadmapGrid;
  if (previousGrid.size !== grid.size || previousGrid.snap !== grid.snap) lines.push('Updated grid');
  return { lines, nodes: [...changed] };
}

export function createRoadmap(seed?: unknown) {
  const document: RoadmapDocument = seed === undefined ? { title: '', category: '', tags: [], nodes: [], edges: [], resources: [] } : validateRoadmap(seed);
  return useDb((db) => {
    const id = randomUUID(), updated = Date.now(), body = JSON.stringify(document);
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO roadmaps VALUES (?,1,?,?)').run(id, updated, body);
    db.prepare('INSERT INTO roadmap_versions VALUES (?,1,?,?,?,?)').run(id, updated, body, JSON.stringify(['Created roadmap']),
      JSON.stringify([...indexDiagram(document).nodes.keys()]));
    db.exec('COMMIT');
    return { id, revision: 1, updated, document };
  });
}

export function duplicateRoadmap(draft: unknown) {
  const source = validateRoadmap(draft);
  const suffix = ' · Copy';
  const title = roadmapTitle(source.title).slice(0, 140 - suffix.length) + suffix;
  const resources = source.resources.map((item) => ({ ...item, id: randomUUID() }));
  return createRoadmap({ ...source, ...duplicateRoadmapDiagram(source, randomUUID), title, resources });
}

export function deleteRoadmap(id: string, expected: unknown) {
  return useDb((db) => {
    db.exec('BEGIN IMMEDIATE');
    const previous = read(db, id);
    if (previous.revision !== expected) throw new RoadmapConflict('This roadmap changed in another tab. Open the latest revision before deleting.');
    db.prepare('DELETE FROM roadmaps WHERE id=?').run(id);
    db.exec('COMMIT');
    return { deleted: id };
  });
}

export function storeRoadmapImage(bytes: Uint8Array, name: string) {
  if (!bytes.length || bytes.length > MAX_PHOTO_SIZE) throw new RoadmapError('Choose one image up to 8 MB.');
  let mime: string;
  try { mime = imageType(bytes).type; }
  catch { throw new RoadmapError('Choose a JPEG, PNG, or WebP image.'); }
  const id = createHash('sha256').update(bytes).digest('hex');
  const image = { id, name: name.slice(0, 180) };
  return useDb((db) => {
    db.prepare('INSERT OR IGNORE INTO roadmap_images VALUES (?,?,?)').run(id, mime, bytes);
    return image;
  });
}

export function readRoadmapImage(id: string) {
  if (!roadmapImageId.test(id)) return;
  return useDb((db) => db.prepare('SELECT mime, data FROM roadmap_images WHERE id=?').get(id) as
    { mime: string; data: Uint8Array } | undefined);
}

export function saveRoadmap(id: string, expected: unknown, draft: unknown) {
  const document = validateRoadmap(draft), body = JSON.stringify(document);
  return useDb((db) => {
    db.exec('BEGIN IMMEDIATE');
    const previous = read(db, id);
    if (previous.body === body) { db.exec('COMMIT'); return record(previous); }
    if (previous.revision !== expected) throw new RoadmapConflict('The saved roadmap changed in another tab. This draft is still on this browser.');
    const { lines, nodes } = describe(record(previous).document, document);
    const revision = previous.revision + 1, updated = Date.now();
    db.prepare('UPDATE roadmaps SET revision=?, updated=?, body=? WHERE id=?').run(revision, updated, body, id);
    db.prepare('INSERT INTO roadmap_versions VALUES (?,?,?,?,?,?)').run(id, revision, updated, body, JSON.stringify(lines), JSON.stringify(nodes));
    db.exec('COMMIT');
    return { id, revision, updated, document };
  });
}

export function roadmapHistory(id: string, node: string | null, offset: number) {
  return useDb((db) => {
    const revisions = db.prepare(`SELECT revision, at, changes FROM roadmap_versions WHERE roadmap_id=?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(nodes) WHERE value=?)) ORDER BY revision DESC LIMIT 31 OFFSET ?`)
      .all(id, node, node, offset);
    return { revisions: revisions.slice(0, 30).map(({ revision, at, changes }) => ({ revision: Number(revision), at: Number(at),
      changes: JSON.parse(String(changes)) }) as RoadmapRevision), next: revisions.length === 31 ? offset + 30 : null };
  });
}

export function roadmapVersion(id: string, revision: number) {
  return useDb((db) => {
    const row = db.prepare('SELECT roadmap_id AS id, revision, at AS updated, body FROM roadmap_versions WHERE roadmap_id=? AND revision=?')
      .get(id, revision) as unknown as Saved | undefined;
    if (!row) throw new RoadmapError('That version is unavailable.');
    return record(row);
  });
}
