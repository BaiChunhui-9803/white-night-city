import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { companionLevel, companionName } from '../src/data/companion.ts';
import { addCalendarDays, midnight, portalDay } from '../src/data/dispatch.ts';
import { companionScene, entryScene } from '../src/data/interiors.ts';
import { changeAgenda, dispatchDatabase, setAgenda } from '../src/studio/dispatch-db.ts';
import { readCompanion, visitCompanion } from '../src/studio/companion-store.ts';

const work = resolve('work');
mkdirSync(work, { recursive: true });
using fixture = mkdtempDisposableSync(join(work, 'companion-test-'));
process.env.WNC_CONTENT_DIR = fixture.path;
const today = portalDay();

const legacy = dispatchDatabase();
try {
  const insert = legacy.prepare(`INSERT INTO agenda_items (title,day,start_time,end_time,notes,important,urgent,done)
    VALUES (?,?,'','','',?,?,?)`);
  insert.run('Read current notes', today, 1, 0, 1);
  insert.run('Write the summary', today, 0, 1, 0);
  insert.run('Older plan', addCalendarDays(today, -1), 0, 0, 1);
  legacy.exec('DROP TABLE companion_growth; DROP TABLE companion_profile; PRAGMA user_version = 2;');
} finally { legacy.close(); }

const read = () => {
  const db = dispatchDatabase();
  try { return readCompanion(db); }
  finally { db.close(); }
};
assert.deepEqual(entryScene('links'), companionScene);
assert.deepEqual({ ...read().totals }, { xp: 6, focus: 4, momentum: 1, bond: 0 });
assert.deepEqual({ ...read().plans }, { done: 1, total: 2 });
assert.equal(read().events.length, 1, 'Opening the room again does not repeat the historic import.');
setAgenda({ id: 2, title: 'Write the summary', day: today, urgent: true, done: true });
assert.deepEqual({ ...read().plans }, { done: 2, total: 2 });
assert.deepEqual({ ...read().totals }, { xp: 17, focus: 6, momentum: 5, bond: 0 });
assert.equal(read().events.filter(({ source }) => source === 'clear').length, 1);
changeAgenda(2, 'toggle');
changeAgenda(2, 'toggle');
setAgenda({ id: 2, title: 'Write the summary again', day: today, important: true, urgent: true, done: true });
assert.equal(read().totals.xp, 17, 'Reopening or editing a completed plan cannot repeat the reward.');
changeAgenda(2, 'archive');
assert.deepEqual({ ...read().plans }, { done: 2, total: 2 }, 'An archived completed plan remains in the day’s progress.');
setAgenda({ title: 'An unscheduled action', done: true });
assert.equal(companionLevel(read().totals.xp).level, 2);

const db = dispatchDatabase();
try {
  assert.equal(visitCompanion(db), true);
  assert.equal(visitCompanion(db), false, 'A repeated hello that day earns nothing.');
  assert.equal(readCompanion(db).totals.bond, 3);
  const tomorrow = midnight(addCalendarDays(today, 1)) + 100;
  assert.equal(visitCompanion(db, tomorrow), true);
  assert.equal(readCompanion(db, tomorrow).todayGrowth.bond, 3);
} finally { db.close(); }

assert.equal(companionName('  白昼  '), '白昼');
assert.equal(companionName(''), null);
assert.equal(companionName('two\nlines'), null);
assert.equal(companionLevel(0).remaining, 20);
assert.equal(companionLevel(19).remaining, 1);
assert.equal(companionLevel(20).remaining, 28);
assert.equal(companionLevel(67).remaining, 17);
assert.equal(companionLevel(47).stage, 'kitten');
assert.equal(companionLevel(48).stage, 'young');
assert.equal(companionLevel(308).stage, 'adult');
console.log('Companion tests passed: database upgrade, plan and daily growth, duplicate protection, daily rollover, and growth stages.');
