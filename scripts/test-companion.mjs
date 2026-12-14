import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { companionLevel, companionName, defaultPetConfig, validatePetConfig } from '../src/data/companion.ts';
import { computeNextReminderDelayMs, pickNextAgendaReminder } from '../src/data/pet-reminders.ts';
import { addCalendarDays, midnight, portalDay } from '../src/data/dispatch.ts';
import { companionScene, entryScene } from '../src/data/interiors.ts';
import { changeAgenda, dispatchDatabase, setAgenda } from '../src/studio/dispatch-db.ts';
import { readCompanion, readPetConfig, savePetConfig, visitCompanion } from '../src/studio/companion-store.ts';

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

// Pet config validation & SQLite persistence
const cfgChecked = validatePetConfig({
  skin: 'custom',
  sizePx: 999,
  reminder: { enabled: true, mode: 'random', intervalMinutes: 0, minMinutes: 25, maxMinutes: 10, desktopNotify: true },
  customAssets: { staticImage: '/studio/companion-asset/pet-staticImage-1.png', idle: 'javascript:alert(1)' },
});
assert.equal(cfgChecked.skin, 'custom');
assert.equal(cfgChecked.sizePx, 220, 'Clamps sizePx to maximum 220.');
assert.equal(cfgChecked.reminder.intervalMinutes, 1, 'Clamps intervalMinutes to minimum 1.');
assert.equal(cfgChecked.reminder.maxMinutes, 25, 'Ensures maxMinutes >= minMinutes.');
assert.equal(cfgChecked.customAssets.staticImage, '/studio/companion-asset/pet-staticImage-1.png');
assert.equal(cfgChecked.customAssets.idle, null, 'Rejects unsafe or invalid asset URLs.');

const dbPet = dispatchDatabase();
try {
  assert.equal(readPetConfig(dbPet).skin, defaultPetConfig.skin);
  const savedCfg = savePetConfig(dbPet, {
    skin: 'huigou',
    sizePx: 140,
    reminder: { enabled: true, mode: 'periodic', intervalMinutes: 12 },
  });
  assert.equal(savedCfg.sizePx, 140);
  assert.equal(readPetConfig(dbPet).reminder.mode, 'periodic');
  assert.equal(readPetConfig(dbPet).reminder.intervalMinutes, 12);

  // Add an unfinished Agenda item so readCompanion exposes pendingAgenda
  setAgenda({ title: 'Pending task for pet reminder', day: addCalendarDays(today, 2), important: true, urgent: true });
  const snap = readCompanion(dbPet);
  assert.ok(snap.petConfig && snap.petConfig.sizePx === 140);
  assert.ok(Array.isArray(snap.pendingAgenda) && snap.pendingAgenda.some((item) => item.title === 'Pending task for pet reminder'));
} finally {
  dbPet.close();
}

// Agenda reminder prioritization & anti-repeat rotation
const testNow = Date.parse(`${today}T14:00:00+08:00`);
const reminderPool = [
  { id: 10, title: 'Unscheduled idea', day: '', start: '', end: '', notes: '', important: false, urgent: false, done: false },
  { id: 11, title: 'Future important task', day: addCalendarDays(today, 5), start: '', end: '', notes: '', important: true, urgent: true, done: false },
  { id: 12, title: 'Today pending task', day: today, start: '18:00', end: '20:00', notes: '', important: false, urgent: false, done: false },
  { id: 13, title: 'Overdue report', day: addCalendarDays(today, -1), start: '', end: '', notes: '', important: false, urgent: false, done: false },
  { id: 14, title: 'Already completed', day: today, start: '', end: '', notes: '', important: true, urgent: true, done: true },
];
const firstPick = pickNextAgendaReminder(reminderPool, testNow, []);
assert.equal(firstPick?.item.id, 13, 'Overdue task wins top reminder priority.');
assert.equal(firstPick?.urgency, 'overdue');
const secondPick = pickNextAgendaReminder(reminderPool, testNow, [13]);
assert.equal(secondPick?.item.id, 12, 'Anti-repeat rotation advances to today task.');
assert.equal(secondPick?.urgency, 'today');
const thirdPick = pickNextAgendaReminder(reminderPool, testNow, [13, 12]);
assert.equal(thirdPick?.item.id, 11, 'Upcoming important+urgent beats unscheduled item.');
assert.equal(pickNextAgendaReminder([{ ...reminderPool[4] }], testNow, []), null, 'Completed tasks never remind.');

// Reminder delay computation
assert.equal(computeNextReminderDelayMs({ enabled: false, mode: 'periodic', intervalMinutes: 10, minMinutes: 5, maxMinutes: 15, desktopNotify: false }), null);
assert.equal(computeNextReminderDelayMs({ enabled: true, mode: 'off', intervalMinutes: 10, minMinutes: 5, maxMinutes: 15, desktopNotify: false }), null);
assert.equal(computeNextReminderDelayMs({ enabled: true, mode: 'periodic', intervalMinutes: 15, minMinutes: 5, maxMinutes: 15, desktopNotify: false }), 15 * 60_000);
assert.equal(computeNextReminderDelayMs({ enabled: true, mode: 'random', intervalMinutes: 15, minMinutes: 10, maxMinutes: 30, desktopNotify: false }, () => 0.5), 20 * 60_000);

console.log('Companion tests passed: database upgrade, plan and daily growth, duplicate protection, daily rollover, growth stages, custom pet config, and Agenda reminders.');
