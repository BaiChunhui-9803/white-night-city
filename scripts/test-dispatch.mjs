import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { addCalendarDays, calendarGrid, midnight, monthDates, trainingTimeWindow, twoCalendarWeeks } from '../src/data/dispatch.ts';
import { codexRecency, recencyScale } from '../src/data/codex-recency.ts';
import { readAgenda, cacheTraining, categorizeTask, changeAgenda, codexStats, codexWorkTurns, setAgenda, storeCodex, trainingDetail, trainingStats } from '../src/studio/dispatch-db.ts';
import { rolloutParser, syncDispatchCodex, taskMetadata } from '../src/studio/dispatch-codex.ts';
import { parseGitStatus } from '../src/studio/dispatch-git.ts';
import { parseGitHubCalendar, readGitHubCalendar } from '../src/studio/github-contributions.ts';
import { agencyControls, refreshControl, saveRefreshControl, watchBackgroundRefresh } from '../src/studio/refresh-control.ts';
import { readCity } from '../src/db/content.ts';
import { parseTraining, syncXunji } from '../src/studio/dispatch-xunji.ts';
import { readAttendance } from '../src/studio/dispatch-attendance.ts';
import { attendanceIntervals } from '../src/data/attendance.ts';
import { buildWorkReport } from '../src/studio/dispatch-work.ts';

const work = resolve('work');
mkdirSync(work, { recursive: true });
using space = mkdtempDisposableSync(join(work, 'test-dispatch-'));
process.env.WNC_CONTENT_DIR = space.path;
const legacyDb = new DatabaseSync(join(space.path, 'dispatch.sqlite'));
legacyDb.exec(`
  CREATE TABLE training_days (day TEXT PRIMARY KEY, synced_ms INTEGER NOT NULL) STRICT;
  CREATE TABLE training_items (
    id TEXT PRIMARY KEY, day TEXT NOT NULL REFERENCES training_days(day), title TEXT NOT NULL, kind TEXT NOT NULL,
    seconds REAL, distance REAL, distance_unit TEXT
  ) STRICT;
  INSERT INTO training_days VALUES ('2026-11-17', 1);
  INSERT INTO training_items VALUES ('legacy', '2026-11-17', 'Legacy session', 'gym', 600, NULL, NULL);
`);
legacyDb.close();
const legacyDates = { from: '2026-11-17', to: '2026-11-17' };
const { items: [legacy], checkedDates } = trainingStats(legacyDates, true);
assert.deepEqual(checkedDates, ['2026-11-17']);
assert.equal(legacy.seconds, 600);
assert.equal(legacy.startedAt, null);
assert.equal(legacy.endedAt, null);
assert.equal(trainingTimeWindow(legacy), '—');
assert.deepEqual(twoCalendarWeeks('2026-11-18'), { from: '2026-11-09', to: '2026-11-22' });
assert.deepEqual(twoCalendarWeeks('2027-01-01'), { from: '2026-12-21', to: '2027-01-03' });
assert.deepEqual(monthDates('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
assert.deepEqual(calendarGrid('2026-10'), { from: '2026-09-28', to: '2026-11-01' });
assert.deepEqual(calendarGrid('2026-10', 6), { from: '2026-09-28', to: '2026-11-08' });
const id = '01a1eb6e-4e8f-7d02-a459-636f8ddcd015';
const turnId = '01a1eb6e-0001-7d02-a459-636f8ddcd015';
const dates = { from: '2026-11-18', to: '2026-11-18' };
const start = midnight(dates.from) - 20_000;
const end = start + 60_000;
const parser = rolloutParser(id);
const push = (type, payload, at = end) => parser.line(JSON.stringify({ type, timestamp: new Date(at).toISOString(), payload }));
push('event_msg', { type: 'task_started', turn_id: turnId, started_at: start }, start);
push('event_msg', { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', content: [{ text: 'Raw prompt fixture' }] } }, start);
push('token_usage_record', { turn_id: turnId, response_id: 'a', turn_token_usage: { total_tokens: 100 } });
push('event_msg', { type: 'token_count', info: { total_token_usage: { total_tokens: 100 }, last_token_usage: { total_tokens: 100 } } });
push('token_usage_record', { turn_id: turnId, response_id: 'b', turn_token_usage: { total_tokens: 160 } });
push('event_msg', { type: 'task_complete', turn_id: turnId, completed_at: end, duration_ms: 60000, last_agent_message: 'Raw reply fixture' });
const turns = parser.finish().turns;
assert.equal(turns[0].tokens, 160);
assert.equal(turns[0].exchange, true);
assert.equal(turns[0].started, start);
assert.equal(turns[0].lastActive, end);
assert.deepEqual(codexRecency(end, end + 3_600_000), { label: '1h ago', color: recencyScale[0].color });
assert.deepEqual(codexRecency(end, end + 7 * 86_400_000), { label: '7d ago', color: recencyScale[2].color });

const metadata = new Map([[id, taskMetadata(id)]]);
const metric = { ...turns[0], taskId: id, threadId: id, main: true };
storeCodex([metric], metadata, 1, false);
storeCodex([metric], metadata, 1, false);
assert.deepEqual(codexStats(dates).tasks.map(({ milliseconds, exchanges, tokens, category }) => ({ milliseconds, exchanges, tokens, category })),
  [{ milliseconds: 40000, exchanges: 1, tokens: 160, category: 'minigame' }]);
categorizeTask(id, 'research');
storeCodex([metric], metadata, 1, false);
assert.equal(codexStats(dates).tasks[0].category, 'research');
assert.equal(codexStats(dates).tasks[0].lastActive, end);

const logThread = '01a1eb6e-4e8f-7d02-a459-636f8ddcd016';
const codexHome = join(space.path, 'codex');
process.env.WNC_CODEX_HOME = codexHome;
mkdirSync(join(codexHome, 'sessions'), { recursive: true });
const rollout = join(codexHome, 'sessions', 'rollout-fixture-' + logThread + '.jsonl');
const logLine = (type, at) => JSON.stringify({
  type: 'event_msg', timestamp: new Date(at).toISOString(), payload: { type, turn_id: turnId },
}) + '\n';
writeFileSync(rollout, JSON.stringify({ timestamp: new Date(end).toISOString(), ordinal: 1, type: 'response_item',
  payload: { output: 'x'.repeat(1_100_000) } }) + '\n' + logLine('task_started', end));
utimesSync(rollout, new Date(end), new Date(end));
const initialScan = await syncDispatchCodex(dates, true);
assert.equal(initialScan.turns, 1);
assert.equal(initialScan.partial, false, 'Large raw tool outputs do not affect metrics coverage.');
const logRow = () => codexStats(dates).tasks.find(({ id }) => id === logThread);
assert.equal(logRow().lastActive, end, 'Active conversations appear before a turn has completed.');
appendFileSync(rollout, logLine('item_completed', end + 7000));
utimesSync(rollout, new Date(end + 7000), new Date(end + 7000));
await syncDispatchCodex(dates, true);
assert.equal(logRow().lastActive, end, 'Automatic refresh is limited to once an hour per date range.');
assert.equal((await syncDispatchCodex(dates)).turns, 1, 'Manual refresh reads a changed rollout immediately.');
assert.equal(logRow().lastActive, end + 7000);
assert.equal((await syncDispatchCodex(dates)).turns, 0, 'Unchanged rollouts are skipped.');

assert.deepEqual(parseGitStatus([
  '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', '1 modified',
  '2 renamed', '? original-path', 'u conflict', '? untracked',
].join('\0')), { branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changed: 3, untracked: 1 });

const profileDays = Array.from({ length: 365 }, (_, i) => {
  const date = addCalendarDays('2025-11-20', i);
  const level = i === 0 ? 2 : i === 364 ? 4 : 0;
  const count = i === 0 ? '1 contribution' : i === 364 ? '<strong>1,234</strong> contributions' : 'No contributions';
  return '<td class="ContributionCalendar-day" data-date="' + date + '" id="day-' + i + '" data-level="' + level + '"></td>'
    + '<tool-tip for="day-' + i + '">' + count + ' on this date.</tool-tip>';
});
const profileCalendar = parseGitHubCalendar(profileDays.join('\n'));
assert.deepEqual(profileCalendar.dates, { from: '2025-11-20', to: '2026-11-19' });
assert.deepEqual(profileCalendar.days['2025-11-20'], { count: 1, level: 2 });
assert.deepEqual(profileCalendar.days['2026-11-19'], { count: 1234, level: 4 });
assert.throws(() => parseGitHubCalendar(profileDays.slice(1).join('\n')), /incomplete/);

setAgenda({ title: 'Test plan', day: dates.from, important: true, urgent: true, start: '13:00', end: '13:30' });
assert.throws(() => setAgenda({ title: 'Bad plan', day: dates.from, start: '13:30', end: '13:00' }), /valid date and time/);
const [item] = readAgenda('2026-11').agenda;
assert.ok(item.important && item.urgent && !item.done);
changeAgenda(item.id, 'toggle');
assert.equal(readAgenda('2026-11').agenda[0].done, true);
changeAgenda(item.id, 'archive');
assert.equal(readAgenda('2026-11').agenda.length, 0);
assert.equal(readAgenda('2026-11').archivedAgenda[0].id, item.id);
assert.ok(readAgenda('2026-11').archivedAgenda[0].done);
assert.equal(readAgenda('2026-12').archivedAgenda.length, 0);
setAgenda({ title: 'Unscheduled plan', important: false });
assert.equal(readAgenda('2026-12').agenda[0].title, 'Unscheduled plan');
setAgenda({ title: 'October follow-up', day: '2026-10-29', done: true });
setAgenda({ title: 'December plan', day: '2026-12-03', urgent: true });
assert.deepEqual(readAgenda().agenda.map((plan) => plan.title), ['October follow-up', 'December plan', 'Unscheduled plan']);
assert.ok(readAgenda().agenda[0].done);
assert.equal(readAgenda().archivedAgenda[0].id, item.id);
assert.deepEqual(readAgenda('2026-11').agenda.map((plan) => plan.title), ['Unscheduled plan']);

const swimming = parseTraining(dates.from, { res: { trains: [{ title: 'Swimming', start: end, end: end + 1200000,
  movements: [{ name: 'Swimming', metrics: { distance: '700 m' } }] }] } });
assert.equal(swimming[0].seconds, 1200);
assert.equal(swimming[0].distanceUnit, 'm');
assert.equal(swimming[0].kind, 'swimming');
assert.deepEqual(swimming[0].movements[0].values, [{ label: 'Distance', value: '700 m' }]);
cacheTraining(dates.from, swimming, end, swimming);
cacheTraining(dates.from, swimming, end + 1, swimming);
assert.deepEqual(trainingDetail(dates.from).sessions, swimming);
const { movements, ...summary } = swimming[0];
assert.deepEqual(trainingStats(dates, true).items.map((row) => ({ ...row })), [summary]);
const strength = parseTraining(dates.from, { res: { trains: [{ title: 'Strength', movements: [
  { name: 'Bench press', sets: [{ weight: '40', unit: 'kg', reps: '10' }] },
  { name: 'Superset', sets: [{ items: [{ name: 'Pull-up', set: { reps: '8', selfWeight: true } }] }] },
] }] } })[0];
assert.deepEqual(strength.movements[0].sets[0].values, [{ label: 'Weight', value: '40 kg' }, { label: 'Reps', value: '10' }]);
assert.equal(strength.movements[1].sets[0].parts[0].values[0].value, 'Bodyweight');
const crossMidnight = parseTraining(dates.from, { res: { trains: [{
  start: String((midnight(dates.from) + 23 * 3_600_000 + 30 * 60_000) / 1000), end: '2026-11-19T00:10:00+08:00',
}] } })[0];
assert.equal(crossMidnight.seconds, 2400);
assert.equal(trainingTimeWindow(crossMidnight), '23:30:00 – 2026-11-19 00:10:00');
const missingTime = parseTraining(dates.from, { res: { trains: [{ start: 'unknown', duration_s: 90 }] } })[0];
assert.equal(missingTime.seconds, 90);
assert.equal(missingTime.startedAt, null);
assert.throws(() => parseTraining(dates.from, { error: 'invalid' }), /did not return records/);

assert.equal(refreshControl('xunji').enabled, false);
assert.equal(refreshControl('xunji').seconds, 3600);
assert.equal(saveRefreshControl('xunji', true, 30), false);
assert.equal(saveRefreshControl('xunji', true, 7200), true);
assert.equal(agencyControls().find((control) => control.id === 'xunji').seconds, 7200);
assert.equal(saveRefreshControl('xunji', true, 3600, true), true);
assert.equal(refreshControl('xunji').seconds, 7200, 'Moving a browser preference preserves a saved Agency override.');
assert.equal(saveRefreshControl('xunji', false, 7200), true);
assert.equal((await syncXunji(dates, true, undefined, true)).fetched, 0);

assert.equal(saveRefreshControl('codex-sessions', false, 3600), true);
assert.deepEqual(await syncDispatchCodex(dates, true), { files: 0, turns: 0, partial: false });
assert.equal(saveRefreshControl('github-calendar', false, 3600), true);
await assert.rejects(readGitHubCalendar(), /manual refresh/);
assert.equal(saveRefreshControl('codex-skills', false, 30), true);
let backgroundCalls = 0;
const stop = watchBackgroundRefresh('codex-skills', async () => { backgroundCalls++; });
await Promise.resolve();
stop();
assert.equal(backgroundCalls, 0);
const studio = readCity().records.find((building) => building.id === 'creations');
const services = studio.floors.find((floor) => floor.slug === 'services');
assert.equal(services.level, 3);
assert.equal(services.rooms.find((room) => room.slug === 'agency').kind, 'agency');
assert.deepEqual(studio.floors.find((floor) => floor.slug === 'skills').rooms.map((room) => room.slug), ['codex']);

const city = new DatabaseSync(join(space.path, 'city.sqlite'));
try {
  const agencyId = city.prepare("SELECT id FROM rooms WHERE workspace = 'agency'").get().id;
  city.exec(`
    UPDATE rooms SET floor_id = (SELECT id FROM floors WHERE building_id = 'creations' AND slug = 'skills'), position = 1
    WHERE workspace = 'agency';
    DELETE FROM floors WHERE building_id = 'creations' AND slug = 'services';
    PRAGMA user_version = 5;
  `);
  readCity();
  const moved = city.prepare("SELECT r.id, f.slug FROM rooms r JOIN floors f ON f.id = r.floor_id WHERE r.workspace = 'agency'").get();
  assert.equal(moved.id, agencyId, 'The upgrade preserves the existing Agency room.');
  assert.equal(moved.slug, 'services');
} finally { city.close(); }

const attendanceKeys = ['WNC_ATTENDANCE_TOKEN', 'WNC_ATTENDANCE_SECRET'];
const priorAttendance = attendanceKeys.map((key) => process.env[key]);
const personalId = 123;
const fixturePayload = Buffer.from(JSON.stringify({ user: JSON.stringify({ dingtalkId: personalId }) })).toString('base64url');
process.env.WNC_ATTENDANCE_TOKEN = `fixture.${fixturePayload}.signature`;
process.env.WNC_ATTENDANCE_SECRET = 'fixture-secret';
const own = (date) => ({ date, dingtalkId: personalId, checktime1: '08:50:00', state1: 'Late' });
const pages = {
  1: [own('2025-10-01')],
  2: [own('2025-10-31'), own('2025-11-17')],
  3: [own('2025-11-19'), { ...own('2025-11-20'), dingtalkId: 456, name: 'Another person' }],
};
const upstream = mock.method(globalThis, 'fetch', async (address, options) => {
  const url = new URL(address);
  assert.equal(url.origin, 'https://backend.maisblog.cn');
  assert.equal(options.method, 'POST');
  const payload = JSON.parse(options.body);
  assert.equal(payload.dingtalkId, personalId);
  let data;
  if (url.pathname.endsWith('/dayDetail')) {
    assert.equal(payload.date, '2025-11-19');
    data = [{ signRun: '晚上下班卡', signState: 'Normal', signTime: '21:30:00' }];
  } else if (url.pathname.endsWith('/statistics')) {
    assert.equal(payload.date, '2025-11');
    data = [];
  } else data = { totalCount: 201, rows: pages[url.searchParams.get('currentPage')] };
  return Response.json({ code: 20041, data });
});
try {
  const day = await readAttendance('day', '2025-11-19');
  assert.equal(day.days[0].punches.length, 6);
  assert.equal(day.days[0].punches[5].time, '21:30:00');
  const week = await readAttendance('week', '2025-11-19');
  assert.deepEqual(week.dates, { from: '2025-11-17', to: '2025-11-23' });
  assert.deepEqual(week.days.map(({ date }) => date), ['2025-11-17', '2025-11-19']);
  assert.deepEqual(Object.keys(week.days[0]), ['date', 'punches']);
  const month = await readAttendance('month', '2025-11-19');
  assert.equal(month.source, 'query');
  assert.deepEqual(month.days, week.days);
  assert.equal(upstream.mock.callCount(), 5, 'Weekly and monthly views share private history pages.');
  await readAttendance('month', '2025-11-12');
  assert.equal(upstream.mock.callCount(), 5, 'The same month uses one cached report.');
} finally {
  upstream.mock.restore();
  for (const [index, key] of attendanceKeys.entries()) {
    if (priorAttendance[index] === undefined) delete process.env[key];
    else process.env[key] = priorAttendance[index];
  }
}

const hour = 3_600_000;
const workDate = '2026-10-08';
const holiday = '2026-10-07';
const weekend = '2026-10-10'; // An official make-up workday that the site still counts as a weekend.
const workPunches = (date) => ({ date, punches: ['08:00:00', '13:40:00', '14:30:00', '18:30:00', '20:00:00', '01:00:00']
  .map((time) => ({ time, state: 'normal' })) });
const shifts = attendanceIntervals(workPunches(workDate));
assert.deepEqual(shifts.map(({ credited }) => credited), [5 * hour, 3.5 * hour, 5 * hour]);
assert.equal(shifts[0].to - shifts[0].from, 5 * hour + 40 * 60_000);
const at = (day, time) => Date.parse(`${day}T${time}:00+08:00`);
const workRange = { from: holiday, to: weekend };
const workReport = buildWorkReport(workRange, [workPunches(holiday), workPunches(workDate), workPunches(weekend)], [
  { conversationId: 'research', title: 'Research fixture', category: 'research', started: at(workDate, '13:10'), ended: at(workDate, '14:10'), exchanges: 1, tokens: 100, usageAt: at(workDate, '13:30') },
  { conversationId: 'game', title: 'Game fixture', category: 'minigame', started: at(workDate, '18:40'), ended: at(workDate, '19:40'), exchanges: 1, tokens: 100, usageAt: at(workDate, '19:20') },
  { conversationId: 'misc', title: 'Misc fixture', category: 'misc', started: 0, ended: 0, exchanges: 0, tokens: 100, usageAt: at(weekend, '10:00') },
], at('2026-10-11', '00:00'));
assert.deepEqual(workReport.days[0].work, [], 'A holiday stays off even with punches.');
assert.deepEqual(workReport.days[3].work, [], 'A weekend stays off even on a make-up workday.');
assert.deepEqual(workReport.days[2].work, [[0, hour]], 'The preceding weekday evening can extend into the next date.');
assert.equal(workReport.days[1].elapsed, 2 * hour);
assert.equal(workReport.days[1].workElapsed, .5 * hour, 'Only overlap with confirmed work contributes to work elapsed.');
assert.ok(Math.abs(workReport.shares.research - (.25 + .1 + .8 / 3) / .95) < 1e-12);
assert.ok(Math.abs(workReport.shares.minigame - (.1 + .1 + .2 / 3) / .95) < 1e-12);
assert.ok(Math.abs(workReport.shares.misc - (.2 / 3) / .95) < 1e-12);
const workTurns = codexWorkTurns(dates);
assert.equal(workTurns.reduce((sum, turn) => sum + turn.tokens, 0), codexStats(dates).tasks.reduce((sum, task) => sum + task.tokens, 0));
assert.ok(workTurns.every(({ conversationId, title }) => conversationId && title));
const overlapReport = buildWorkReport({ from: workDate, to: workDate }, [], [
  ['first', 'First chat', '08:00', '10:00'], ['first', 'First chat', '09:00', '10:30'],
  ['second', 'Second chat', '09:30', '11:00'], ['third', 'Third chat', '11:00', '12:00'],
].map(([conversationId, title, startTime, endTime]) => ({ conversationId, title, category: 'research',
  started: at(workDate, startTime), ended: at(workDate, endTime), exchanges: 0, tokens: 0, usageAt: 0 })), at('2026-10-09', '00:00'));
assert.deepEqual(overlapReport.conversationTitles, { first: 'First chat', second: 'Second chat', third: 'Third chat' });
assert.deepEqual(overlapReport.days[0].activity.research, [
  { from: 8 * hour, to: 9.5 * hour, conversationIds: ['first'] },
  { from: 9.5 * hour, to: 10.5 * hour, conversationIds: ['first', 'second'] },
  { from: 10.5 * hour, to: 11 * hour, conversationIds: ['second'] },
  { from: 11 * hour, to: 12 * hour, conversationIds: ['third'] },
]);
console.log('Dispatch tests passed: calendar months, token totals, last activity, incremental checks, agenda, Xunji caching, Git activity, private attendance, and work-weighted Codex activity.');
