import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addTimelineEntry, readCity, readPhoto, saveBuildingLayout } from '../src/db/content.ts';
import { commitTime, githubCommits, updateAge, updateBands, validCommit } from '../src/data/repository-activity.ts';
import { experimentPanelTimeline, fetchGithubRepositories, repositorySectionsFor } from '../src/data/repository-catalog.ts';
import { changeRepositorySections, readRepositoryCatalog, saveRepositorySections } from '../src/db/repository-catalog.ts';

const scratch = resolve('work');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-city-content-'));
process.env.WNC_CONTENT_DIR = temporary.path;

const initial = readCity();
assert.equal(initial.records.length, 13);
const laboratory = initial.records.find((building) => building.id === 'projects');
const projects = laboratory.cards;
assert.deepEqual(laboratory.floors.find(({ slug }) => slug === 'records').rooms.map(({ slug, kind }) => [slug, kind]),
  [['archive', 'record']]);
assert.deepEqual(projects.map(({ title, href }) => ({ title, href })), [{
  title: 'HEX Research Games',
  href: 'https://baichunhui-9803.github.io/hex-research-platform/?tab=problems&problem=fusion&scenario=rush--mixed&profile=gentle&seed=28',
}]);
const activity = projects.find(({ title }) => title === 'HEX Research Games').activity;
assert.equal(activity.repository, 'BaiChunhui-9803/hex-research-platform');
assert.equal(activity.commits.length, 5);
assert.ok(activity.commits.every(validCommit));
const sampleDate = activity.commits[0].date;
const sampleTime = Date.parse(sampleDate);
assert.match(commitTime(sampleDate), /19 Nov 2026,? 10:10/);
for (const [index, band] of updateBands.entries()) {
  if (!Number.isFinite(band.maximum)) continue;
  assert.equal(updateAge(sampleDate, sampleTime + band.maximum).color, band.color);
  assert.equal(updateAge(sampleDate, sampleTime + band.maximum + 1).color, updateBands[index + 1].color);
}
assert.deepEqual(githubCommits([
  { sha: 'invalid' },
  ...activity.commits.slice(0, 2).reverse().map(({ sha, date, title }) =>
    ({ sha, commit: { committer: { date }, message: title + '\n\nbody' } })),
]), activity.commits.slice(0, 2));
const catalog = readRepositoryCatalog();
const panel = experimentPanelTimeline(catalog).find(({ id }) => id === 'hrl-imcbs-state-encoding');
assert.equal(panel.repository, 'BaiChunhui-9803/HRL-IMCBS');
assert.deepEqual(panel.sections, ['active']);
assert.deepEqual(saveRepositorySections(panel.repository, ['archived', 'pinned']), ['pinned', 'archived']);
assert.deepEqual(experimentPanelTimeline(readRepositoryCatalog()).find(({ id }) => id === panel.id).sections, ['pinned', 'archived']);
assert.deepEqual(saveRepositorySections(panel.repository, []), []);
assert.deepEqual(experimentPanelTimeline(readRepositoryCatalog()).find(({ id }) => id === panel.id).sections, []);
const hex = catalog.repositories.find(({ repository }) => repository === activity.repository);
assert.ok(hex);
assert.deepEqual(repositorySectionsFor(hex, catalog.sections), ['active']);
assert.deepEqual(saveRepositorySections(hex.repository, ['archived', 'pinned', 'pinned']), ['pinned', 'archived']);
assert.deepEqual(repositorySectionsFor(hex, readRepositoryCatalog().sections), ['pinned', 'archived']);
assert.equal(saveRepositorySections(hex.repository, ['invalid']), null);
assert.deepEqual(saveRepositorySections(hex.repository, []), []);
assert.deepEqual(repositorySectionsFor(hex, readRepositoryCatalog().sections), []);
const secondRepo = catalog.repositories.find(({ repository }) => repository !== hex.repository);
assert.ok(secondRepo);
saveRepositorySections(secondRepo.repository, ['active', 'archived']);
const batch = [hex.repository, secondRepo.repository];
const hexKey = hex.repository.toLowerCase();
const secondKey = secondRepo.repository.toLowerCase();
assert.deepEqual(changeRepositorySections([...batch, hexKey], ['pinned'], 'add'), {
  [hexKey]: ['pinned'], [secondKey]: ['pinned', 'active', 'archived'],
});
const beforeRejected = readRepositoryCatalog().sections;
assert.equal(changeRepositorySections([...batch, 'BaiChunhui-9803/missing-fixture'], ['active'], 'set'), null);
assert.equal(changeRepositorySections(batch, ['invalid'], 'set'), null);
assert.deepEqual(readRepositoryCatalog().sections, beforeRejected);
assert.deepEqual(changeRepositorySections(batch, ['pinned'], 'remove'), {
  [hexKey]: [], [secondKey]: ['active', 'archived'],
});
assert.deepEqual(changeRepositorySections(batch, ['archived', 'pinned'], 'set'), {
  [hexKey]: ['pinned', 'archived'], [secondKey]: ['pinned', 'archived'],
});
assert.deepEqual(repositorySectionsFor(secondRepo, readRepositoryCatalog().sections), ['pinned', 'archived']);
const pageRequests = [];
const githubRow = (name, extra = {}) => ({
  name, full_name: `BaiChunhui-9803/${name}`, private: false, archived: false, ...extra,
});
const mockCatalog = await fetchGithubRepositories(async (request) => {
  const page = new URL(request).searchParams.get('page');
  pageRequests.push(page);
  return Response.json(page === '1' ? Array.from({ length: 100 }, (_, i) => githubRow('Repo' + i)) : [
    githubRow('Latest', { pushed_at: '2026-11-19T02:10:30Z' }),
    githubRow('Private', { private: true }),
    githubRow('Outside', { full_name: 'someone-else/Outside' }),
  ]);
});
assert.deepEqual(pageRequests, ['1', '2']);
assert.equal(mockCatalog.repositories.length, 101);
assert.equal(mockCatalog.repositories[0].name, 'Latest');
assert.ok(initial.records.every((building) => !/^the /i.test(building.name)));
assert.deepEqual(initial.records.filter((building) => building.stage === 'construction').map((building) => building.id), ['interests', 'creations', 'links', 'dispatch']);
assert.equal(initial.records.filter((building) => building.stage === 'planned').length, 9);
assert.deepEqual(initial.records.find(({ id }) => id === 'links').floors[0].rooms.map(({ slug, kind }) => [slug, kind]),
  [['archive', 'record'], ['companion', 'companion']]);
assert.equal(initial.records.find((building) => building.id === 'about').floors[1].rooms[0].kind, 'reserved');
const cabinet = initial.records.find((building) => building.id === 'interests');
const board = initial.records.find((building) => building.id === 'dispatch');
assert.equal(board.district, 'neutral');
assert.equal(board.layout, 'board');
assert.deepEqual(board.floors, []);
assert.equal(cabinet.floors[0].stage, 'construction');
assert.equal(cabinet.floors[0].rooms[0].stage, 'construction');
assert.deepEqual(cabinet.floors.map((floor) => floor.level), [1, 2, 3]);
assert.deepEqual(cabinet.floors[0].rooms.map((room) => room.slug), ['city-walks', 'further-afield']);
assert.ok(initial.records.every((building) => building.floors.every((floor) => floor.rooms.length > 0)));
const workshop = initial.records.find((building) => building.id === 'creations');
assert.deepEqual(workshop.floors.map((floor) => floor.slug), ['records', 'skills', 'services']);
assert.equal(workshop.floors[1].rooms[0].kind, 'skills');
assert.deepEqual(workshop.floors[2].rooms.map(({ slug, kind }) => [slug, kind]), [['agency', 'agency'], ['biweekly', 'biweekly']]);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9dyW4AAAAASUVORK5CYII=', 'base64');
const input = { room: 'interests/places/city-walks', date: '2026-05-08', title: 'Later entry', text: 'A caption.', alt: 'A test image', files: [png] };
assert.throws(() => addTimelineEntry({ ...input, room: 'about/records/archive' }), /unavailable/);
assert.throws(() => addTimelineEntry({ ...input, date: '2026-02-30' }), /valid date/);
assert.throws(() => addTimelineEntry({ ...input, files: [Buffer.from('unexpected format')] }), /JPEG, PNG, or WebP/);
assert.equal(readCity().version, initial.version, 'Rejected uploads do not change the content version.');

addTimelineEntry(input);
addTimelineEntry({ ...input, date: '2025-12-20', title: 'Earlier entry', files: [png, png] });
const persisted = readCity();
const rooms = persisted.records.find((building) => building.id === 'interests').floors[0].rooms;
assert.notEqual(persisted.version, initial.version);
assert.deepEqual(rooms[0].entries.map((entry) => entry.title), ['Later entry', 'Earlier entry']);
assert.equal(rooms[1].entries.length, 0, 'New entries remain scoped to the selected room.');
assert.equal(rooms[0].entries[1].photos.length, 2);
const file = rooms[0].entries[0].photos[0].url.slice('/media/'.length);
assert.deepEqual(readPhoto(file)?.bytes, png);
assert.equal(readPhoto(file)?.type, 'image/png');
assert.equal(readPhoto('../city.sqlite'), null);

saveBuildingLayout('interests', 5, 'construction');
const enlarged = readCity().records.find((building) => building.id === 'interests');
assert.equal(enlarged.floors.length, 5);
assert.ok(enlarged.floors.slice(3).every((floor) => floor.reserved && floor.rooms[0].kind === 'reserved'));
assert.throws(() => saveBuildingLayout('interests', 2, 'complete'), /3 configured floors/);
saveBuildingLayout('interests', 3, 'construction');
const restored = readCity().records.find((building) => building.id === 'interests');
assert.equal(restored.floors.length, 3);
assert.deepEqual(restored.floors[0].rooms[0].entries, rooms[0].entries, 'Resizing generated floors preserves the photo walls.');

const db = new DatabaseSync(join(temporary.path, 'city.sqlite'));
try {
  db.exec('PRAGMA foreign_keys = ON');
  assert.throws(() => db.prepare('INSERT INTO timeline_entries (room_id, occurred_on, title, body) VALUES (?,?,?,?)').run(999, input.date, 'Orphan', ''), /FOREIGN KEY/);
  const archive = db.prepare(`SELECT r.id, r.floor_id FROM rooms r JOIN floors f ON r.floor_id = f.id
    WHERE f.building_id = 'projects' AND f.slug = 'records' AND r.slug = 'archive'`).get();
  const room = db.prepare(`INSERT INTO rooms (floor_id,slug,position,title,description,kind,workspace,stage)
    VALUES (?,'panel',1,'Panel','','record','panels','complete')`).run(archive.floor_id);
  const entry = db.prepare('INSERT INTO timeline_entries (room_id, occurred_on, title, body) VALUES (?,?,?,?)')
    .run(room.lastInsertRowid, input.date, 'Legacy panel entry', '');
  db.exec("DELETE FROM rooms WHERE workspace = 'biweekly'; PRAGMA user_version = 7");
  const merged = readCity().records.find(({ id }) => id === 'projects').floors[0];
  assert.deepEqual(merged.rooms.map(({ slug }) => slug), ['archive']);
  assert.equal(db.prepare('SELECT room_id FROM timeline_entries WHERE id = ?').get(entry.lastInsertRowid).room_id, archive.id);
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
} finally {
  db.close();
}
console.log('Content tests passed: building–floor–room links, persisted photos, room boundaries, dates, upload validation, and content versions.');
