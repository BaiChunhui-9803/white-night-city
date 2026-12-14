import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { addCalendarDays, midnight, portalDay } from '../src/data/dispatch.ts';
import { moveBiweeklyBoundary, readCurrentPeriod } from '../src/studio/dispatch-periods.ts';
import { refreshServices } from '../src/data/refresh.ts';
import { readRepositoryCatalog } from '../src/db/repository-catalog.ts';
import { cityRepository } from '../src/db/registered-repositories.ts';
import { startAgencyCollectors } from '../src/studio/agency-collectors.ts';
import { codexStats, trainingStats } from '../src/studio/dispatch-db.ts';
import { agencyControls, experimentRefreshControls, noteRefresh, readRefreshSnapshot, refreshControl, saveRefreshControl, watchBackgroundRefresh } from '../src/studio/refresh-control.ts';
import { saveRegisteredServer } from '../src/studio/experiment-server-management.ts';
import { activityReport } from '../src/studio/skills-db.ts';

const work = resolve('work');
mkdirSync(work, { recursive: true });
using fixture = mkdtempDisposableSync(join(work, 'agency-test-'));
process.env.WNC_CONTENT_DIR = join(fixture.path, 'content');
process.env.WNC_CODEX_HOME = join(fixture.path, 'codex');
process.env.WNC_ANTIGRAVITY_HOME = join(fixture.path, 'antigravity');
process.env.WNC_GEMINI_CONFIG = join(fixture.path, 'gemini-config');
process.env.WNC_USER_SKILLS = join(fixture.path, 'skills');
process.env.WNC_GITHUB_TOKEN = 'github-fixture';
process.env.XUNJI_TRAINING_KEY = 'training-fixture';
delete process.env.WNC_SKILL_AUTOCOLLECT;
const today = portalDay();
const regular = readCurrentPeriod();
const extended = addCalendarDays(regular.from, -3);
moveBiweeklyBoundary(regular.id, extended, regular.from);
const at = Date.now();
const thread = '01a1eb6e-5e4f-7d02-a459-636f8ddcd015';
const turn = '01a1eb6e-4e8f-7d02-a459-636f8ddcd014';
const file = join(process.env.WNC_USER_SKILLS, 'local-fixture', 'SKILL.md');
mkdirSync(join(file, '..'), { recursive: true });
writeFileSync(file, '---\nname: local-fixture\ndescription: Agency test\n---\n');
const event = (payload, time = at) => JSON.stringify({ timestamp: new Date(time).toISOString(), type: 'event_msg', payload });
const sessions = join(process.env.WNC_CODEX_HOME, 'sessions');
mkdirSync(sessions, { recursive: true });
writeFileSync(join(sessions, `rollout-fixture-${thread}.jsonl`), [
  event({ type: 'task_started', turn_id: turn }), event({ type: 'user_message', message: 'Question' }),
  event({ type: 'item_completed', turn_id: turn, item: { type: 'CommandExecution', status: 'completed', exit_code: 0, parsed_cmd: [{ type: 'read', path: file }] } }),
  event({ type: 'task_complete', turn_id: turn, last_agent_message: 'Answer' }), '',
].join('\n'));
const extendedThread = '01a1eb6e-5e4f-7d02-a459-636f8ddcd066';
const extendedTime = midnight(extended) + 3_600_000;
writeFileSync(join(sessions, `rollout-extended-${extendedThread}.jsonl`), [
  event({ type: 'task_started', turn_id: turn }, extendedTime),
  event({ type: 'user_message', message: 'Earlier question' }, extendedTime + 1),
  event({ type: 'task_complete', turn_id: turn, last_agent_message: 'Earlier answer' }, extendedTime + 2), '',
].join('\n'));
const agThread = '55b81f73-88c8-4c8a-8209-7fce4e77e499';
const agLogs = join(process.env.WNC_ANTIGRAVITY_HOME, 'brain', agThread, '.system_generated', 'logs');
mkdirSync(agLogs, { recursive: true });
const agAt = new Date(at).toISOString();
writeFileSync(join(agLogs, 'transcript.jsonl'), [
  JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: agAt, content: '<USER_REQUEST>\nAgency check\n</USER_REQUEST>' }),
  JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: agAt, input_tokens: 120, cache_read_tokens: 0, output_tokens: 30,
    tool_calls: [{ name: 'read_file', args: { Path: JSON.stringify(file) } }] }),
  JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: agAt, content: `Created At: ${agAt}\nCompleted At: ${agAt}\nShowing lines 1-3 of 3` }),
  JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(at + 1000).toISOString(), input_tokens: 50, cache_read_tokens: 120, output_tokens: 40, content: 'Done' }),
  '',
].join('\n'));

const slug = 'BaiChunhui-9803/hex-research-platform';
const pushed = new Date(midnight(today)).toISOString();
const profilePage = Array.from({ length: 365 }, (_, index) => {
  const date = addCalendarDays(today, index - 364);
  return `<td class="ContributionCalendar-day" id="d-${index}" data-date="${date}" data-level="0"></td><tool-tip for="d-${index}">No contributions</tool-tip>`;
}).join('\n');
const net = new Set();
const fetcher = mock.method(globalThis, 'fetch', async (address, options) => {
  const url = new URL(address);
  if (url.hostname === 'trains.xunjiapp.cn') {
    net.add('training');
    assert.deepEqual(JSON.parse(options.body), { schema_version: 'train_open_api_v2', datestr: today, include_full_data: false });
    return Response.json({ res: { trains: [] } });
  }
  if (url.hostname === 'github.com') { net.add('calendar'); return new Response(profilePage); }
  if (url.pathname.endsWith('/commits')) {
    net.add('commits');
    return Response.json([{ sha: 'f'.repeat(40), commit: { committer: { date: pushed }, message: 'A commit' } }]);
  }
  if (url.pathname.startsWith('/users/')) {
    net.add('catalogue');
    return Response.json([{ full_name: slug, name: 'hex-research-platform', private: false, pushed_at: pushed }]);
  }
  const registered = url.pathname.slice('/repos/'.length);
  assert.ok(['BaiChunhui-9803/HRL-IMCBS', 'BaiChunhui-9803/SC2BA', cityRepository].includes(registered));
  return Response.json({ full_name: registered, private: true, pushed_at: pushed });
});

for (const [id, service] of Object.entries(refreshServices)) assert.ok(saveRefreshControl(id, true, service.seconds));
const stop = startAgencyCollectors();
try {
  const deadline = Date.now() + 4000;
  while (agencyControls().some(({ lastRun }) => !lastRun) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([...net].sort(), ['calendar', 'catalogue', 'commits', 'training']);
  assert.equal(agencyControls().length, 9);
  assert.ok(agencyControls().every(({ lastRun }) => lastRun?.outcome === 'success'));
  assert.equal(refreshControl('experiment-recovery-probe').seconds, 1800);
  assert.equal(saveRefreshControl('experiment-recovery-probe', true, 900), true);
  assert.equal(refreshControl('experiment-recovery-probe').seconds, 900);
  assert.equal(saveRefreshControl('experiment-recovery-probe', true, 1800), true);
  assert.equal(saveRefreshControl('experiment-recovery-probe', true, 60), false);
  assert.ok(readRefreshSnapshot('github-calendar', 'BaiChunhui-9803').days[today]);
  assert.equal(readRefreshSnapshot('github-commits', slug.toLowerCase()).commits.length, 1);
  assert.deepEqual(readRefreshSnapshot('github-commits', slug.toLowerCase()).commitDates, [pushed]);
  assert.equal(readRepositoryCatalog().repositories.find(({ repository }) => repository === slug).pushedAt, pushed);
  assert.equal(trainingStats({ from: today, to: today }, true).checkedDays, 1);
  const tasks = codexStats(readCurrentPeriod()).tasks;
  assert.equal(tasks.find(({ id }) => id === thread).exchanges, 1);
  assert.equal(tasks.find(({ id }) => id === extendedThread).exchanges, 1);
  assert.equal(tasks.find(({ id }) => id === agThread).exchanges, 1);
  assert.equal(tasks.find(({ id }) => id === agThread).provider, 'antigravity');
  assert.equal(activityReport(7).ranking.find(({ name }) => name === 'local-fixture').count, 2);
  assert.equal(activityReport(7, new Date(), 'all', '', 1, 'antigravity').total, 1);
} finally { stop(); fetcher.mock.restore(); }

mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
let runs = 0;
noteRefresh('codex-skills', 'success');
const stopClock = watchBackgroundRefresh('codex-skills', async () => { runs++; noteRefresh('codex-skills', 'success'); }, { keepAlive: true });
try {
  mock.timers.tick(15_000);
  assert.equal(runs, 0);
  mock.timers.tick(15_000);
  assert.equal(runs, 1);
  await Promise.resolve();
  assert.ok(saveRefreshControl('codex-skills', false, 30));
  mock.timers.tick(30_000);
  assert.equal(runs, 1);
  assert.ok(saveRefreshControl('codex-skills', true, 30));
  mock.timers.tick(15_000);
  assert.equal(runs, 2);
} finally { stopClock(); mock.timers.reset(); }

mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
let backgroundSamples = 0;
noteRefresh('experiment-servers', 'success');
assert.equal(refreshControl('experiment-servers').seconds, 3600);
assert.equal(refreshServices['experiment-servers'].activeSeconds, 60);
const stopServerClock = watchBackgroundRefresh('experiment-servers', async () => {
  backgroundSamples++;
  noteRefresh('experiment-servers', 'success');
}, { keepAlive: true });
try {
  for (let step = 0; step < 239; step++) mock.timers.tick(15_000);
  assert.equal(backgroundSamples, 0);
  mock.timers.tick(15_000);
  assert.equal(backgroundSamples, 1);
} finally { stopServerClock(); mock.timers.reset(); }

const sampleServers = [{ id: 'gpu-test', label: 'GPU Test' }, { id: 'cpu-test', label: 'CPU Test' }];
for (const { id, label } of sampleServers) await saveRegisteredServer({ id, label, device: id.slice(0, 3), auth: 'key', host: '127.0.0.1' });
const settings = () => experimentRefreshControls(sampleServers).map(({ server, enabled, seconds, activeSeconds, lastRun }) => [server, enabled, seconds, activeSeconds, lastRun?.outcome]);
assert.deepEqual(settings(), [['gpu-test', true, 3600, 60, undefined], ['cpu-test', true, 3600, 60, undefined]]);
assert.equal(saveRefreshControl('experiment-servers', false, 7200, false, 'cpu-test', 300), true);
noteRefresh('experiment-servers', 'success', 'gpu-test');
assert.deepEqual(settings(), [['gpu-test', true, 3600, 60, 'success'], ['cpu-test', false, 7200, 300, undefined]]);
noteRefresh('experiment-servers', 'failed', 'cpu-test');
assert.deepEqual(settings(), [['gpu-test', true, 3600, 60, 'success'], ['cpu-test', false, 7200, 300, 'failed']]);
console.log('Agency collectors honored automatic settings, and saved independent hot and cold timings for each server.');
