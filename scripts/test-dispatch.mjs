import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { midnight, twoCalendarWeeks } from '../src/data/dispatch.ts';
import { agendaItems, cacheTraining, categorizeTask, changeAgenda, codexStats, setAgenda, storeCodex, trainingStats } from '../src/studio/dispatch-db.ts';
import { rolloutParser, taskMetadata } from '../src/studio/dispatch-codex.ts';
import { parseTraining } from '../src/studio/dispatch-xunji.ts';

const work = resolve('work');
mkdirSync(work, { recursive: true });
using space = mkdtempDisposableSync(join(work, 'test-dispatch-'));
process.env.WNC_CONTENT_DIR = space.path;
assert.deepEqual(twoCalendarWeeks('2026-11-18'), { from: '2026-11-09', to: '2026-11-22' });
assert.deepEqual(twoCalendarWeeks('2027-01-01'), { from: '2026-12-21', to: '2027-01-03' });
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

const metadata = new Map([[id, taskMetadata(id)]]);
const metric = { ...turns[0], taskId: id, threadId: id, main: true };
storeCodex([metric], metadata, 1, false);
storeCodex([metric], metadata, 1, false);
assert.deepEqual(codexStats(dates).tasks.map(({ milliseconds, exchanges, tokens, category }) => ({ milliseconds, exchanges, tokens, category })),
  [{ milliseconds: 40000, exchanges: 1, tokens: 160, category: 'minigame' }]);
categorizeTask(id, 'research');
storeCodex([metric], metadata, 1, false);
assert.equal(codexStats(dates).tasks[0].category, 'research');

setAgenda({ title: 'Test plan', day: dates.from, important: true, urgent: true, start: '13:00', end: '13:30' });
assert.throws(() => setAgenda({ title: 'Bad plan', day: dates.from, start: '13:30', end: '13:00' }), /valid date and time/);
const [item] = agendaItems('2026-11');
assert.ok(item.important && item.urgent && !item.done);
changeAgenda(item.id, 'toggle');
assert.equal(agendaItems('2026-11')[0].done, true);
changeAgenda(item.id, 'archive');
assert.equal(agendaItems('2026-11').length, 0);

const swimming = parseTraining(dates.from, { res: { trains: [{ title: 'Swimming', start: end, end: end + 1200000,
  movements: [{ name: 'Swimming', metrics: { distance: '700 m' } }] }] } });
assert.equal(swimming[0].seconds, 1200);
assert.equal(swimming[0].distanceUnit, 'm');
assert.equal(swimming[0].kind, 'swimming');
cacheTraining(dates.from, swimming);
cacheTraining(dates.from, swimming);
assert.equal(trainingStats(dates, true).items.length, 1);
assert.throws(() => parseTraining(dates.from, { error: 'invalid' }), /did not return records/);
console.log('Dispatch tests passed: calendar weeks, deduplicated tokens, time-window clipping, task groups, shared agenda, and Xunji caching.');
