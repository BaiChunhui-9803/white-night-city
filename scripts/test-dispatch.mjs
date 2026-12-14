import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { addCalendarDays, calendarGrid, midnight, monthDates, portalDay, trainingTimeWindow } from '../src/data/dispatch.ts';
import { activeBiweeklyPeriod, biweeklyPeriod } from '../src/data/biweekly.ts';
import { codexRecency, recencyScale } from '../src/data/codex-recency.ts';
import { agendaCountdown } from '../src/data/agenda-countdown.ts';
import { assignDirection, removePeriodDirection, readAgenda, cacheTraining, categorizeTask, changeAgenda, codexStats, codexWorkTurns, dispatchDatabase, saveDirection, setAgenda, storeCodex, trainingDetail, trainingStats } from '../src/studio/dispatch-db.ts';
import { visitCompanion } from '../src/studio/companion-store.ts';
import { moveBiweeklyBoundary, readBiweeklySchedule, readCurrentPeriod, readDirectionHistory, readDispatchPeriods, reuseDirections } from '../src/studio/dispatch-periods.ts';
import { readConversationQA } from '../src/studio/dispatch-qa.ts';
import { rolloutParser, syncDispatchCodex, taskMetadata } from '../src/studio/dispatch-codex.ts';
import { antigravityTranscriptParser, syncDispatchAntigravity } from '../src/studio/dispatch-antigravity.ts';
import { antigravityTurnId } from '../src/studio/antigravity-index.ts';
import { parseRepositoryStatus } from '../src/db/local-git.ts';
import { parseGitHubCalendar, readGitHubCalendar } from '../src/studio/github-contributions.ts';
import { agencyControls, refreshControl, saveRefreshControl, watchBackgroundRefresh } from '../src/studio/refresh-control.ts';
import { readCity } from '../src/db/content.ts';
import { parseTraining, syncXunji } from '../src/studio/dispatch-xunji.ts';
import { readAttendance } from '../src/studio/dispatch-attendance.ts';
import { attendanceIntervals, attendanceWeekDays, attendanceWeekRanges, stepAttendanceDate } from '../src/data/attendance.ts';
import { directionWeights, sharePercentages, summarizeDirections, unassignedColor } from '../src/data/dispatch-directions.ts';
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
const naturalPeriods = new Map();
const calendarPeriod = (day) => {
  const { from, to } = activeBiweeklyPeriod(naturalPeriods, day);
  return { from, to };
};
assert.deepEqual(calendarPeriod('2026-11-09'), { from: '2026-11-02', to: '2026-11-15' });
assert.deepEqual(calendarPeriod('2026-11-23'), { from: '2026-11-16', to: '2026-11-29' });
assert.deepEqual(calendarPeriod('2026-11-29'), calendarPeriod('2026-11-23'));
assert.deepEqual(calendarPeriod('2026-11-30'), { from: '2026-11-30', to: '2026-12-13' });
assert.deepEqual(calendarPeriod('2027-01-01'), { from: '2026-12-28', to: '2027-01-10' });
assert.equal(biweeklyPeriod(-1, naturalPeriods).to, '2026-11-01');
assert.deepEqual(monthDates('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
assert.deepEqual(calendarGrid('2026-10'), { from: '2026-09-28', to: '2026-11-01' });
assert.deepEqual(calendarGrid('2026-10', 6), { from: '2026-09-28', to: '2026-11-08' });
assert.equal(stepAttendanceDate('day', '2026-11-01', -1), '2026-10-31');
assert.equal(stepAttendanceDate('week', '2026-11-22', 1), '2026-11-23');
assert.equal(stepAttendanceDate('month', '2026-01-31', -1), '2025-12-01');
const irregularAttendance = { from: '2026-11-18', to: '2026-11-29' };
const attendanceGroups = attendanceWeekRanges(irregularAttendance);
assert.deepEqual(attendanceGroups, [{ from: '2026-11-18', to: '2026-11-24' }, { from: '2026-11-25', to: '2026-11-29' }]);
assert.deepEqual(attendanceWeekDays({ dates: irregularAttendance, days: [] }, attendanceGroups[1]).map(({ weekday }) => weekday),
  ['Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
const assignedExample = { id: 'long', directionId: 'research-plan', milliseconds: 1000, exchanges: 1, tokens: 400 };
const otherTask = { id: 'other', directionId: null, milliseconds: 2000, exchanges: 2, tokens: 800 };
const goal = { id: 'research-plan', name: 'Research plan', color: '#7bd8c1' };
const weightedTest = directionWeights([assignedExample, otherTask], { long: .21, other: .09 });
assert.equal(weightedTest.basis, 'weighted');
const contribution = summarizeDirections([assignedExample, otherTask], [], [goal], weightedTest);
assert.equal(contribution.assigned, 1);
assert.equal(contribution.unassigned, 1);
assert.equal(contribution.total, 2);
assert.equal(contribution.segments.length, 1, 'Unassigned conversations are not shown as an Unassigned tag/segment.');
assert.equal(contribution.segments[0].name, goal.name);
assert.ok(Math.abs(contribution.unassignedShare - .3) < 1e-12);
assert.deepEqual(sharePercentages(contribution.segments), ['100%']);
assert.ok(unassignedColor.startsWith('#'));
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
  [{ milliseconds: 40000, exchanges: 1, tokens: 160, category: null }]);
categorizeTask(id, 'research');
storeCodex([metric], metadata, 1, false);
assert.equal(codexStats(dates).tasks[0].category, 'research');
assert.equal(codexStats(dates).tasks[0].lastActive, end);
categorizeTask(id, null);
assert.equal(codexStats(dates).tasks[0].category, null, 'Clearing category returns a task to pending assignment.');
categorizeTask(id, 'research');
assert.equal(codexStats(dates).tasks[0].category, 'research');

const logThread = '01a1eb6e-4e8f-7d02-a459-636f8ddcd016';
const codexHome = join(space.path, 'codex');
const antigravityHome = join(space.path, 'antigravity');
process.env.WNC_CODEX_HOME = codexHome;
process.env.WNC_ANTIGRAVITY_HOME = antigravityHome;
process.env.WNC_GEMINI_CONFIG = join(space.path, 'gemini-config');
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
assert.equal(refreshControl('codex-sessions').lastRun, null, 'A custom historical scan does not postpone the two-week schedule.');

const object = 'a'.repeat(40);
const repositoryStatus = parseRepositoryStatus([
  '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
  `1 MM N... 100644 100644 100644 ${object} ${object} modified file`,
  `2 R. N... 100644 100644 100644 ${object} ${object} R100 new name`, '? original-path',
  `u UU N... 100644 100644 100644 100644 ${object} ${object} ${object} conflict`, '? untracked',
].join('\0'));
assert.deepEqual(repositoryStatus.summary, { branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changed: 3, untracked: 1 });
assert.deepEqual(repositoryStatus.workingTree, { files: 4, staged: 2, unstaged: 1, untracked: 1, conflicts: 1, ahead: 2 });
const recreated = parseRepositoryStatus([
  `1 D. N... 100644 000000 000000 ${object} ${'0'.repeat(40)} recreated file`, '? recreated file',
].join('\0'));
assert.equal(recreated.workingTree.files, 1, 'A staged deletion and a recreated untracked file refer to the same path.');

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
const scheduled = { day: '2026-11-20', start: '09:00', end: '10:00', done: false };
const scheduledStart = midnight(scheduled.day) + 9 * 3_600_000;
const scheduledEnd = scheduledStart + 3_600_000;
const waiting = agendaCountdown(scheduled, scheduledStart - 60_000);
assert.equal(waiting.label, 'Starts in');
assert.equal(waiting.duration, '1m');
assert.equal(waiting.target, scheduledStart);
assert.equal(waiting.color, recencyScale[0].color);
const running = agendaCountdown(scheduled, scheduledStart);
assert.equal(running.label, 'Ends in');
assert.equal(running.duration, '1h');
assert.equal(running.target, scheduledEnd);
assert.equal(agendaCountdown(scheduled, scheduledEnd).state, 'overdue');
assert.equal(agendaCountdown(scheduled, scheduledEnd).fill, 100);
assert.equal(agendaCountdown({ ...scheduled, end: '' }, scheduledStart).state, 'overdue');
const allDay = { ...scheduled, start: '', end: '' };
const dayEnd = midnight(addCalendarDays(scheduled.day, 1));
assert.equal(agendaCountdown(allDay, dayEnd - 60_000).target, dayEnd);
assert.equal(agendaCountdown(allDay, dayEnd).state, 'overdue');
assert.ok(agendaCountdown(allDay, dayEnd - 60_000).fill > agendaCountdown(allDay, dayEnd - 7 * 86_400_000).fill);
assert.equal(agendaCountdown(allDay, dayEnd - 7 * 86_400_000).color, recencyScale[2].color);
assert.equal(agendaCountdown({ ...scheduled, day: '' }, scheduledStart).state, 'unscheduled');
assert.equal(agendaCountdown({ ...scheduled, done: true }, scheduledEnd + 1000).state, 'completed');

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
    UPDATE floors SET slug = 'records', title = 'Personal projects' WHERE building_id = 'creations' AND slug = 'network';
    DELETE FROM rooms WHERE workspace IN ('camera', 'mail-bridge');
    UPDATE rooms SET slug = 'archive', title = 'Personal creations', workspace = NULL WHERE workspace = 'network';
    DELETE FROM rooms WHERE workspace IN ('companion', 'experiment-console');
    DELETE FROM buildings WHERE id = 'writing';
    PRAGMA user_version = 5;
  `);
  readCity();
  const moved = city.prepare("SELECT r.id, f.slug FROM rooms r JOIN floors f ON f.id = r.floor_id WHERE r.workspace = 'agency'").get();
  assert.equal(moved.id, agencyId, 'The upgrade preserves the existing Agency room.');
  assert.equal(moved.slug, 'services');
  assert.equal(city.prepare("SELECT COUNT(*) AS n FROM rooms WHERE workspace = 'mail-bridge' AND slug = 'mailbox'").get().n,
    1, 'An upgrade from v5 adds the collaboration room once.');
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
  { conversationId: 'pending-chat', title: 'Pending fixture', category: null, started: 0, ended: 0, exchanges: 0, tokens: 900, usageAt: at(weekend, '11:00') },
], at('2026-10-11', '00:00'));
assert.deepEqual(workReport.pendingConversationIds, ['pending-chat'], 'Pending conversations are tracked separately without polluting Work-weighted focus shares.');
assert.ok(workReport.conversationShares['pending-chat'] > 0, 'Pending conversations still keep individual conversation share weights.');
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
assert.ok(Math.abs(Object.values(overlapReport.conversationShares).reduce((sum, share) => sum + share, 0) - 1) < 1e-12);

const direction = saveDirection({ name: 'Field notes', color: '#83b8ad' });
assignDirection(id, direction.id);
const assigned = codexStats(dates).tasks.find((task) => task.id === id);
assert.equal(assigned.directionId, direction.id);
assert.throws(() => saveDirection({ name: 'field notes', color: '#123456' }), /already exists/);
assert.equal(saveDirection({ id: direction.id, name: 'Research notes', color: '#be83ad' }).id, direction.id);
assert.equal(codexStats(dates).tasks.find((task) => task.id === id).category, assigned.category);
assert.throws(() => assignDirection(id, 'removed'), /available conversation and direction/);
removePeriodDirection(direction.id);
assert.equal(codexStats(dates).tasks.find((task) => task.id === id).directionId, direction.id);
assert.ok(!codexStats(dates).palette.some(({ id }) => id === direction.id));
assignDirection(id, null);
assert.equal(codexStats(dates).tasks.find((task) => task.id === id).directionId, null);

const qaThread = '01a1eb6e-162d-7d02-a459-636f8ddcd015';
const qaFile = join(codexHome, 'sessions', `rollout-qa-${qaThread}.jsonl`);
const qaLines = [], qaTurns = [];
for (let index = 1; index <= 7; index++) {
  const id = `01a1eb6e-162d-7d02-a459-${String(index).padStart(12, '0')}`;
  const at = end + index * 1000;
  const event = (payload) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload }) + '\n';
  qaLines.push(event({ type: 'task_started', turn_id: id }), event({ type: 'user_message', message: `Question ${index}\nX-Secret: test-secret-value` }),
    event({ type: 'item_completed', item: { type: 'AgentMessage', phase: 'final_answer', content: `Answer ${index}` } }),
    event({ type: 'task_complete', turn_id: id }));
  qaTurns.push({ taskId: qaThread, threadId: qaThread, turnId: id, started: at - 100, ended: at, usageAt: 0, lastActive: at, exchange: true, tokens: 0, main: true });
}
writeFileSync(qaFile, qaLines.join(''));
storeCodex(qaTurns, new Map([[qaThread, { title: 'Local QA fixture', category: 'misc' }]]), 1, false);
const qaPage = await readConversationQA(qaThread, dates, 0);
assert.equal(qaPage.items.length, 5);
assert.equal(qaPage.next, 5);
assert.equal(qaPage.items[0].answer, 'Answer 7');
assert.match(qaPage.items[0].question, /Question 7\nX-Secret: \[redacted\]/);
assert.equal((await readConversationQA(qaThread, dates, qaPage.next)).items.length, 2);
// Version 3 stored global directions and assignments without period palettes.
const legacyDirection = saveDirection({ name: 'Existing direction', color: '#68899c' });
assignDirection(id, legacyDirection.id);
const oldPaletteDb = dispatchDatabase();
try {
  oldPaletteDb.exec('DROP TABLE biweekly_boundaries; DROP TABLE codex_period_directions; PRAGMA user_version = 3');
} finally { oldPaletteDb.close(); }
assert.equal(codexStats(dates).tasks.find((task) => task.id === id).directionId, legacyDirection.id);
assert.ok(codexStats(dates).palette.some(({ id }) => id === legacyDirection.id));

mock.timers.enable({ apis: ['Date'], now: midnight('2026-11-29') });
try {
  const planned = readBiweeklySchedule(undefined);
  assert.equal(planned.current, 1);
  assert.equal(planned.currentEnds, '2026-11-29');
  assert.equal(planned.periods.at(-1).period.to, '2027-01-10');
  mock.timers.setTime(midnight('2026-11-30'));
  const rolled = readBiweeklySchedule(undefined);
  assert.equal(rolled.current, 2);
  assert.equal(rolled.selected, 2);
  assert.equal(rolled.currentEnds, '2026-12-13');
  assert.equal(rolled.periods.at(-1).period.to, '2027-01-24');
  mock.timers.setTime(midnight('2027-02-08'));
  assert.equal(readCurrentPeriod().from, '2027-02-08');
  const historyView = readBiweeklySchedule(1);
  assert.equal(historyView.selected, 1);
  assert.equal(historyView.current, 7);
  assert.equal(historyView.currentEnds, '2027-02-21');
} finally { mock.timers.reset(); }

const palettePeriod = readCurrentPeriod().id;
const savedPalette = codexStats(dates, palettePeriod).palette;
const oldCalendar = dispatchDatabase();
try {
  oldCalendar.exec("INSERT INTO biweekly_boundaries VALUES (10, '2027-03-31'); PRAGMA user_version = 4");
} finally { oldCalendar.close(); }
const movedSchedule = () => readBiweeklySchedule(10).periods.find(({ period }) => period.id === 10).period;
assert.equal(movedSchedule().from, '2027-03-24');
assert.equal(movedSchedule().from, '2027-03-24', 'The saved boundary moves only once');
assert.equal(movedSchedule().customStart, true);
assert.deepEqual(codexStats(dates, palettePeriod).palette, savedPalette);

const today = portalDay();
let outgoing = readCurrentPeriod();
if (outgoing.from === today) {
  moveBiweeklyBoundary(outgoing.id, addCalendarDays(today, -1), outgoing.from);
  outgoing = readCurrentPeriod();
}
const tomorrowBoundary = addCalendarDays(outgoing.to, 1);
const carry = saveDirection({ name: 'Long-running work', color: '#6eab9c', period: outgoing.id });
const unused = saveDirection({ name: 'Other direction', color: '#a89463', period: outgoing.id });
const spanningTask = '01a1eb6e-162d-7d02-a459-636f8ddcd020';
const split = midnight(today);
const oldTurnStart = midnight(addCalendarDays(today, -35));
storeCodex([{
  taskId: spanningTask, threadId: spanningTask, turnId: 'first-turn',
  started: oldTurnStart, ended: oldTurnStart + 60_000, usageAt: oldTurnStart + 60_000, lastActive: oldTurnStart + 60_000,
  exchange: true, tokens: 100, main: true,
}, {
  taskId: spanningTask, threadId: spanningTask, turnId: 'spanning',
  started: split - 60_000, ended: split + 60_000, usageAt: split + 60_000, lastActive: split + 60_000,
  exchange: true, tokens: 420, main: true,
}], new Map([[spanningTask, { title: 'Spanning fixture', category: 'misc' }]]), 1, false);
assignDirection(spanningTask, carry.id);
const growthDb = dispatchDatabase();
try { visitCompanion(growthDb, split + 1); }
finally { growthDb.close(); }
const todayGrowth = readBiweeklySchedule(outgoing.id).periods.find(({ period }) => period.id === outgoing.id).growth.xp;
assert.ok(todayGrowth > 0);

moveBiweeklyBoundary(outgoing.id + 1, today, tomorrowBoundary);
const incoming = readCurrentPeriod();
assert.equal(incoming.id, outgoing.id + 1);
assert.equal(incoming.from, today);
const calendar = readBiweeklySchedule(incoming.id);
const previous = calendar.periods.find(({ period }) => period.id === outgoing.id);
const current = calendar.periods.find(({ period }) => period.id === incoming.id);
assert.deepEqual(readDispatchPeriods(String(outgoing.id)), { currentPeriod: incoming, selectedPeriod: previous.period });
assert.deepEqual(readDispatchPeriods(null, previous.period.to).selectedPeriod, previous.period);
assert.deepEqual(readDispatchPeriods(String(incoming.id + 1)).selectedPeriod, calendar.periods.find(({ period }) => period.id === incoming.id + 1).period);
assert.throws(() => readDispatchPeriods('1.5'), /valid biweekly period/);
assert.equal(addCalendarDays(previous.period.to, 1), current.period.from);
assert.equal(previous.period.customEnd, true);
assert.equal(current.period.customStart, true);
assert.equal(previous.growth.xp + current.growth.xp, todayGrowth);
assert.ok(current.growth.xp > 0);
assert.throws(() => moveBiweeklyBoundary(incoming.id, tomorrowBoundary, tomorrowBoundary), /boundary changed/);
assert.throws(() => moveBiweeklyBoundary(incoming.id, outgoing.from, today), /Choose a date between/);
assert.throws(() => saveDirection({ name: 'Stale edit', color: '#118899', period: outgoing.id }), /period changed/);
assert.equal(codexStats(previous.period).tasks.find((task) => task.id === spanningTask).milliseconds, 60_000);
const currentStats = codexStats(incoming);
assert.equal(currentStats.tasks.find((task) => task.id === spanningTask).milliseconds, 60_000);
assert.equal(currentStats.tasks.find((task) => task.id === spanningTask).directionId, carry.id);
assert.deepEqual(currentStats.palette, []);
const history = readDirectionHistory(outgoing.id);
assert.ok(history.directions.some(({ id, recorded }) => id === carry.id && recorded));
assert.ok(history.directions.some(({ id }) => id === unused.id));
assert.deepEqual(reuseDirections(outgoing.id, [carry.id], incoming.id).map((direction) => ({ ...direction })), [carry]);
assert.deepEqual(reuseDirections(outgoing.id, [carry.id], incoming.id).map(({ id }) => id), [carry.id]);
assert.equal(saveDirection({ id: carry.id, name: 'Reused work', color: '#6933ab', period: incoming.id }).id, carry.id);
assert.equal(readDirectionHistory(outgoing.id).directions.find(({ id }) => id === carry.id).name, carry.name);
assert.throws(() => reuseDirections(incoming.id, [carry.id], incoming.id), /completed biweekly period/);

// Antigravity session sync, subagent token rollup, agent filtering, and Q&A extraction.
const agMain = '55b81f73-88c8-4c8a-8209-7fce4e77e481';
const agChild = '66b81f73-88c8-4c8a-8209-7fce4e77e482';
mkdirSync(antigravityHome, { recursive: true });
const agSummaryDb = new DatabaseSync(join(antigravityHome, 'conversation_summaries.db'));
agSummaryDb.exec(`
  CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '',
    workspace_uris TEXT NOT NULL DEFAULT '[]', parent_conversation_id TEXT NOT NULL DEFAULT '',
    last_modified_time TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL);
`);
const agEnd = end + 120_000;
agSummaryDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)').run(
  agMain, 'Antigravity research experiment', '', '["file:///e%3A/Binich/research"]', '', new Date(agEnd).toISOString(), 'CASCADE_RUN_STATUS_IDLE',
);
agSummaryDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)').run(
  agChild, 'Subagent helper', '', '["file:///e%3A/Binich/research"]', agMain, new Date(agEnd).toISOString(), 'CASCADE_RUN_STATUS_IDLE',
);
agSummaryDb.prepare('INSERT INTO conversation_parents VALUES (?, ?)').run(agChild, agMain);
agSummaryDb.close();

const agMainLog = join(antigravityHome, 'brain', agMain, '.system_generated', 'logs', 'transcript.jsonl');
const agChildLog = join(antigravityHome, 'brain', agChild, '.system_generated', 'logs', 'transcript.jsonl');
mkdirSync(join(agMainLog, '..'), { recursive: true });
mkdirSync(join(agChildLog, '..'), { recursive: true });
writeFileSync(agMainLog, [
  JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(end).toISOString(),
    content: '<USER_REQUEST>\nAnalyze ablation\nX-Secret: top-secret-token\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>' }),
  JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(end + 10_000).toISOString(),
    input_tokens: 1000, cache_read_tokens: 500, output_tokens: 200, tool_calls: [{ name: 'read_file', args: { Path: '"a.txt"' } }] }),
  JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: new Date(end + 20_000).toISOString(),
    content: `Created At: ${new Date(end + 20_000).toISOString()}\nCompleted At: ${new Date(end + 30_000).toISOString()}\nOK` }),
  JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(end + 100_000).toISOString(),
    input_tokens: 400, cache_read_tokens: 1500, output_tokens: 300, content: 'Ablation complete.' }),
  '',
].join('\n'));
utimesSync(agMainLog, new Date(agEnd), new Date(agEnd));
writeFileSync(agChildLog, [
  JSON.stringify({ step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(end + 40_000).toISOString(),
    input_tokens: 300, cache_read_tokens: 100, output_tokens: 100, content: 'Helper output' }),
  '',
].join('\n'));
utimesSync(agChildLog, new Date(agEnd), new Date(agEnd));

const agParsed = antigravityTranscriptParser(agMain, { lastModifiedMs: agEnd, running: false });
for (const line of [
  JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(end).toISOString(), content: '<USER_REQUEST>\nHi\n</USER_REQUEST>' }),
  JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(end + 50_000).toISOString(), input_tokens: 100, cache_read_tokens: 50, output_tokens: 25, content: 'Hello' }),
]) agParsed.line(line);
assert.equal(agParsed.finish().turns[0].tokens, 175);
assert.equal(agParsed.finish().turns[0].turnId, antigravityTurnId(agMain, 0));

const agScan = await syncDispatchAntigravity(dates);
assert.equal(agScan.files, 2);
assert.equal(agScan.turns, 2);
const agOnly = codexStats(dates, undefined, 'antigravity').tasks;
assert.equal(agOnly.length, 1, 'Child subagent rolls up into the main Antigravity task.');
assert.equal(agOnly[0].id, agMain);
assert.equal(agOnly[0].provider, 'antigravity');
assert.equal(agOnly[0].category, null, 'Newly synced Antigravity sessions start pending instead of auto-assigning a work-weighted focus category.');
assert.equal(agOnly[0].exchanges, 1);
assert.equal(agOnly[0].milliseconds, 120_000);
assert.equal(agOnly[0].tokens, 1000 + 500 + 200 + 400 + 1500 + 300 + 300 + 100 + 100);
assert.ok(!codexStats(dates, undefined, 'codex').tasks.some((task) => task.id === agMain));
assert.ok(codexStats(dates, undefined, 'all').tasks.some((task) => task.id === agMain));
assert.equal(codexWorkTurns(dates, 'antigravity').reduce((sum, turn) => sum + turn.tokens, 0), agOnly[0].tokens);
const agQA = await readConversationQA(agMain, dates, 0);
assert.equal(agQA.items.length, 1);
assert.equal(agQA.items[0].question, 'Analyze ablation\nX-Secret: [redacted]');
assert.equal(agQA.items[0].answer, 'Ablation complete.');
console.log('Dispatch tests passed including Antigravity sync/Q&A, shifted biweekly boundaries, automatic rollover, saved directions, history, and companion growth.');
