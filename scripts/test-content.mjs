import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addTimelineEntry, readCity, readPhoto, saveBuildingLayout } from '../src/db/content.ts';

const scratch = resolve('work');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-city-content-'));
process.env.WNC_CONTENT_DIR = temporary.path;

const initial = readCity();
assert.equal(initial.records.length, 13);
assert.ok(initial.records.every((building) => !/^the /i.test(building.name)));
assert.deepEqual(initial.records.filter((building) => building.stage === 'construction').map((building) => building.id), ['interests', 'creations', 'dispatch']);
assert.equal(initial.records.filter((building) => building.stage === 'planned').length, 10);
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
} finally {
  db.close();
}
console.log('Content tests passed: building–floor–room links, persisted photos, room boundaries, dates, upload validation, and content versions.');
