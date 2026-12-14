import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chooseExperimentServer, experimentServerCapacity } from '../src/data/experiment-routing.ts';
import { advertisedTaskTypes, builtInTaskTypes, legacySmacSubmission, parseExperimentTask } from '../src/data/experiment-task-types.ts';
import { DatabaseSync } from 'node:sqlite';
import { experimentProjectHref, experimentProjectPanels } from '../src/data/experiment-project-links.ts';
import { experimentRecords, groupExperimentRecords, requestRecordKey } from '../src/data/experiment-groups.ts';
import {
  assignExperimentGroup, changePendingExperiment, claimExperimentRequest, listExperimentRequests, queuePlannedExperiment,
  readExperimentGroups, saveExperimentGroup, saveExperimentRequest, settleExperimentRequest,
} from '../src/studio/experiment-dispatch-store.ts';
import { codexExperimentConversations, dispatchDatabase } from '../src/studio/dispatch-db.ts';
import { experimentCodexReferences } from '../src/studio/experiment-codex-links.ts';
import { experimentConsoleConfigs } from '../src/studio/experiment-console-config.ts';
import { configuredDispatchOrder, saveRegisteredServer, setDispatchOrder } from '../src/studio/experiment-server-management.ts';
import {
  buildManualDispatchCommand,
  classifyGpuUsability,
  dispatchGlobalManualBatch,
  launchGlobalAutoScheduler,
  listGpuHolds,
  normalizeV15Policy,
  probeServerLiveTelemetry,
  readDistributedBoard,
  releaseGpuHold,
  reportDistributedArm,
  requestGpuHold,
  retryBlockedArm,
  saveDistributedConfig,
  syncGpuHold,
} from '../src/studio/experiment-distributed-store.ts';
import {
  isServerSkipped,
  readServerFilter,
  recordServerFailure,
  recordServerHealthy,
  serverHealthRecord,
  setServerSkipped,
} from '../src/studio/experiment-server-filter.ts';
import {
  ensureRecoveryProbeWatcher,
  probeExcludedServersScheduled,
  recoveryProbeRuntimeStatus,
  runTwoLayerRecoveryProbe,
  stopRecoveryProbeWatcher,
} from '../src/studio/experiment-recovery-probe.ts';
import {
  computeClusterCrowdingPct,
  computeGpuCrowdingPct,
  evaluateRollingDispatchGuard,
  readServerPerfHistory,
  recordPerfFromSnapshot,
  recordPerfFromTelemetry,
} from '../src/studio/experiment-perf-store.ts';

const root = resolve('work');
mkdirSync(root, { recursive: true });
using temporary = mkdtempDisposableSync(join(root, 'experiment-routing-'));
process.env.WNC_CONTENT_DIR = temporary.path;
process.env.WNC_SC2BA_ROOT = join(temporary.path, 'sc2ba-fixture');

const oldTraining = { id: 'wnc_' + '1'.repeat(32), map: '3s5z', algorithm: 'mappo', mode: 'train', label: 'fixture',
  seeds: [1], steps: 9600, allow_mmm2_training: false };
const spec = parseExperimentTask(oldTraining, builtInTaskTypes);
const order = ['gpu', 'cpu'];
const project = { repository: 'BaiChunhui-9803/HRL-IMCBS', panel: 'hrl-imcbs-state-encoding' };
const request = saveExperimentRequest(spec, order, project);
assert.deepEqual(saveExperimentRequest(spec, order, project), request);
assert.equal(saveExperimentRequest(spec, [...order].reverse(), project), null);
assert.equal(request.state, 'waiting');

const scheduler = { verified: true, paused: false, managed: false };
const gpu = { id: 'gpu', device: 'gpu', type: 'legacy', snapshot: { connection: 'online', scheduler,
  jobs: [], resources: { availableGpus: 1, cpu: { tone: 'green' }, memory: { tone: 'green' }, disk: { tone: 'green' } } } };
const cpu = { id: 'cpu', device: 'cpu', type: 'ssh', snapshot: { connection: 'online', scheduler,
  admission: { device: 'cpu', available: true, recipes: [{ algorithm: 'mappo', maps: ['3s5z'], modes: ['train'] }] } } };
assert.equal(chooseExperimentServer(request, [cpu, gpu], new Set()).id, 'gpu');
const rack = { ...gpu, snapshot: { ...gpu.snapshot, scheduler: { ...scheduler, workers: 3 },
  jobs: [{ status: 'QUEUED' }], resources: { ...gpu.snapshot.resources, availableGpus: 4 } } };
assert.equal(experimentServerCapacity(rack), 2);
assert.equal(chooseExperimentServer(request, [gpu, cpu], new Set(['gpu'])).id, 'cpu');
assert.equal(chooseExperimentServer({ ...request, preference: ['gpu'] }, [gpu, cpu], new Set(['gpu'])), null);
const occupied = { ...gpu, snapshot: { ...gpu.snapshot, resources: { ...gpu.snapshot.resources, availableGpus: 0 } } };
assert.equal(chooseExperimentServer(request, [occupied, cpu], new Set()).id, 'cpu');
assert.equal(chooseExperimentServer({ ...request, spec: { ...spec, parameters: { ...spec.parameters, map: 'MMM' } } }, [occupied, cpu], new Set()), null);
const managed = { ...gpu, snapshot: { ...gpu.snapshot, scheduler: { ...scheduler, managed: true } } };
assert.equal(chooseExperimentServer(request, [managed, cpu], new Set()).id, 'cpu');

assert.equal(claimExperimentRequest(spec.id, 'gpu', 'original'), true);
assert.equal(claimExperimentRequest(spec.id, 'cpu', 'other'), false);
assert.equal(settleExperimentRequest(spec.id, 'gpu', 'review', 'No receipt'), true);
assert.equal(changePendingExperiment(spec.id, 'review', 'waiting'), true);
assert.equal(changePendingExperiment(spec.id, 'waiting', 'cancelled'), false);
const pinned = listExperimentRequests()[0];
assert.equal(pinned.target, 'gpu');
assert.equal(pinned.targetKey, 'original');
assert.equal(chooseExperimentServer(pinned, [occupied, cpu], new Set()), null);
assert.equal(claimExperimentRequest(spec.id, 'gpu', 'reconfigured'), false);
assert.equal(settleExperimentRequest(spec.id, 'gpu', 'submitted'), true);
assert.equal(listExperimentRequests()[0].state, 'submitted');

const link = new URL(experimentProjectHref(project, true), 'http://localhost');
assert.equal(link.searchParams.get('repository'), project.repository);
assert.equal(link.searchParams.get('experiment'), project.panel);
assert.equal(link.hash, '#laboratory/records/archive');
assert(experimentProjectPanels(project.repository).some(({ id }) => id === project.panel));
const db = new DatabaseSync(join(temporary.path, 'experiment-dispatch.sqlite'));
const historical = { ...oldTraining, id: 'wnc_' + '2'.repeat(32), label: '', seeds: [3, 1] };
db.prepare("INSERT INTO experiment_requests VALUES (?,?,?,NULL,'waiting',NULL,NULL,'',1,1)")
  .run(historical.id, JSON.stringify(historical), '["gpu"]');
db.close();
const carried = listExperimentRequests().find(({ spec }) => spec.id === historical.id);
assert.equal(carried.spec.title, historical.id);
assert.equal(legacySmacSubmission(carried.spec).label, '');
assert.deepEqual(legacySmacSubmission(carried.spec).seeds, [1, 3]);
assert.equal(saveExperimentRequest(parseExperimentTask(historical, builtInTaskTypes), ['gpu'], null).spec.title, historical.id);

const custom = advertisedTaskTypes([{ id: 'dataset-check', label: 'Dataset check', fields: [
  { key: 'dataset', label: 'Dataset', type: 'text', required: true },
  { key: 'limit', label: 'Sample limit', type: 'integer', min: 1, max: 5 },
  { key: 'summary', label: 'Write summary', type: 'boolean' },
] }]);
const generic = parseExperimentTask({ id: 'wnc_' + '3'.repeat(32), title: 'Review dataset',
  taskType: 'dataset-check', parameters: { dataset: 'bench-a', limit: 3, summary: false } }, [...builtInTaskTypes, ...custom]);
assert.equal(legacySmacSubmission(generic), null);
assert.equal(saveExperimentRequest(generic, [], project).state, 'planned');
assert.equal(queuePlannedExperiment(generic.id, ['cpu']), true);
assert.equal(queuePlannedExperiment(generic.id, ['gpu']), false);
const genericRequest = listExperimentRequests().find(({ spec }) => spec.id === generic.id);
assert.equal(genericRequest.state, 'waiting');
assert.equal(chooseExperimentServer({ ...genericRequest, preference: ['gpu'] }, [gpu], new Set()), null);
const genericWorker = { ...cpu, snapshot: { ...cpu.snapshot, admission: { ...cpu.snapshot.admission, taskTypes: custom } } };
assert.equal(chooseExperimentServer(genericRequest, [genericWorker], new Set()).id, 'cpu');
assert.throws(() => parseExperimentTask({ ...generic, parameters: { dataset: 'bench-a', command: 'unexpected' } }, custom), /parameters/);
assert.throws(() => parseExperimentTask({ ...generic, parameters: { dataset: 'bench-a', limit: 6 } }, custom), /Sample limit/);
assert.deepEqual(parseExperimentTask({ id: 'wnc_' + '4'.repeat(32), title: 'Review notes', taskType: 'general' }, builtInTaskTypes).parameters, {});

const run = (id, provider, registeredAt, endedAt = null) => ({ id, provider, status: 'COMPLETE', archived: false,
  times: { registeredAt, startedAt: registeredAt, trainingAt: null, endedAt } });
const first = run('kiting_r01_mappo_20261028', 'server_ssh', '2026-10-28T01:32:00Z');
const second = run('cpu_kiting_r01_mappo_20261028_recovery', 'cpu_kiting_20261028', '2026-10-28T08:33:00Z', '2026-10-29T09:00:00Z');
const later = run('kiting_r01_mappo_20261031', 'server_ssh', '2026-10-31T01:32:00Z');
const plannedReceipt = run(spec.id, 'server_ssh', '2026-11-01T01:32:00Z');
const groupedBoard = { requests: listExperimentRequests(), ...readExperimentGroups(), servers: [
  { ...gpu, snapshot: { ...gpu.snapshot, jobs: [second, first, later, plannedReceipt], archives: [{ ...second, archived: true }] } },
] };
const records = experimentRecords(groupedBoard, 'queue');
assert.equal(records.filter(({ key }) => key === requestRecordKey(spec.id)).length, 1, 'A dispatch receipt replaces its local request row');

const thread = '01a1eb6e-5e4f-7d02-a459-636f8ddcd015';
const activity = dispatchDatabase();
activity.prepare("INSERT INTO codex_tasks (id, title, category) VALUES (?, ?, 'research')").run(thread, 'Kiting experiments');
activity.close();
process.env.WNC_CODEX_HOME = join(temporary.path, 'codex');
process.env.WNC_ANTIGRAVITY_HOME = join(temporary.path, 'antigravity');
process.env.WNC_GEMINI_CONFIG = join(temporary.path, 'gemini-config');
const files = join(process.env.WNC_CODEX_HOME, 'sessions');
mkdirSync(files, { recursive: true });
const turn = '01a1eb6e-4e8f-7d02-a459-636f8ddcd014';
const log = join(files, `rollout-2026-10-28T01-32-00-${thread}.jsonl`);
const event = (timestamp, type, payload) => JSON.stringify({ timestamp, type, payload });
writeFileSync(log, [
  event('2026-10-28T01:31:55Z', 'session_meta', { id: thread }),
  event('2026-10-28T01:31:56Z', 'event_msg', { type: 'task_started', turn_id: turn }),
  event('2026-10-28T01:31:57Z', 'event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '补训并核对恢复结果' }] } }),
  event('2026-10-28T01:32:01Z', 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', exit_code: 0, aggregated_output: `registered ${first.id}` } }),
  event('2026-10-29T08:30:00Z', 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', exit_code: 0, aggregated_output: `status ${second.id}\n${later.id}-copy` } }),
  event('2026-10-29T08:30:01Z', 'event_msg', { type: 'task_complete', last_agent_message: '已核对运行记录' }), '',
].join('\n'));
utimesSync(log, new Date('2026-10-29T08:31:00Z'), new Date('2026-10-29T08:31:00Z'));
const agThread = '77b81f73-88c8-4c8a-8209-7fce4e77e488';
const agActivity = dispatchDatabase();
agActivity.prepare("INSERT INTO codex_tasks (id, title, category, provider) VALUES (?, ?, 'research', 'antigravity')").run(agThread, 'Antigravity follow-up');
agActivity.close();
const agLog = join(process.env.WNC_ANTIGRAVITY_HOME, 'brain', agThread, '.system_generated', 'logs', 'transcript.jsonl');
mkdirSync(join(agLog, '..'), { recursive: true });
writeFileSync(agLog, [
  JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-10-31T01:31:55Z', content: '<USER_REQUEST>\n派发后续实验\n</USER_REQUEST>' }),
  JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-10-31T01:31:56Z', tool_calls: [{ name: 'run_command', args: { CommandLine: '"echo submit"' } }] }),
  JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-10-31T01:32:01Z', content: `Created At: 2026-10-31T01:32:01Z\nCompleted At: 2026-10-31T01:32:02Z\nCommand exited with code 0.\n\nCommand output:\nregistered ${later.id}` }),
  JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-10-31T01:32:05Z', content: '已通过 Antigravity 派发' }), '',
].join('\n'));
utimesSync(agLog, new Date('2026-10-31T01:33:00Z'), new Date('2026-10-31T01:33:00Z'));
groupedBoard.codexReferences = await experimentCodexReferences(records);
const conversations = groupExperimentRecords(groupedBoard, records).filter(({ kind }) => kind === 'conversation');
const conversation = conversations.find(({ conversationId }) => conversationId === thread);
assert.equal(conversation.title, 'Kiting experiments');
assert.deepEqual(conversation.records.map(({ job }) => job.id), [first.id, second.id]);
assert.equal(conversation.end, Date.parse('2026-10-29T09:00:00Z'));
const agConversation = conversations.find(({ conversationId }) => conversationId === agThread);
assert.equal(agConversation.title, 'Antigravity follow-up');
assert.equal(agConversation.conversationProvider, 'antigravity');
assert.deepEqual(agConversation.records.map(({ job }) => job.id), [later.id]);
assert.equal(groupedBoard.codexReferences[agConversation.records[0].key].method, 'receipt');
assert.equal(groupedBoard.codexReferences[agConversation.records[0].key].provider, 'antigravity');
assert.equal(groupedBoard.codexReferences[agConversation.records[0].key].answer, '已通过 Antigravity 派发');
const keys = conversation.records.map(({ key }) => key);
assert.equal(groupedBoard.codexReferences[keys[0]].question, '补训并核对恢复结果');
assert.equal(groupedBoard.codexReferences[keys[0]].method, 'receipt');
assert.equal(groupedBoard.codexReferences[keys[1]].method, 'reference');
assert.equal(groupedBoard.codexReferences[keys[1]].answer, '已核对运行记录');
const group = saveExperimentGroup({ title: 'Kiting follow-up', purpose: 'Compare recovery runs', conversationId: thread }, keys);
assert.deepEqual(codexExperimentConversations([thread]).map(({ id, title }) => [id, title]), [[thread, 'Kiting experiments']]);
let organized = { ...groupedBoard, ...readExperimentGroups() };
assert.equal(groupExperimentRecords(organized, experimentRecords(organized, 'archive'))[0].group.id, group);
assert.equal(groupExperimentRecords(organized, experimentRecords(organized, 'queue')).find(({ group: item }) => item?.id === group).records.length, 2);
const draft = parseExperimentTask({ id: 'wnc_' + '5'.repeat(32), title: 'Check the saved results', taskType: 'general' }, builtInTaskTypes);
saveExperimentRequest(draft, [], null, group);
assert.equal(readExperimentGroups().groupMembership[requestRecordKey(draft.id)], group);
assert.equal(assignExperimentGroup(null, [keys[0]]), true);
organized = { ...groupedBoard, ...readExperimentGroups() };
assert.equal(groupExperimentRecords(organized, experimentRecords(organized, 'queue')).find(({ group: item }) => item?.id === group).records.length, 1);

const cpuSettings = { id: 'cpu-check', label: 'CPU test', device: 'cpu', auth: 'key', host: 'cpu-alias', port: '', username: '', worker: '', config: '' };
assert.deepEqual(await saveRegisteredServer(cpuSettings), { id: 'cpu-check' });
assert.equal(experimentConsoleConfigs().find(({ id }) => id === 'cpu-check').worker, null);
assert.throws(() => setDispatchOrder(['cpu-check']), /worker/);
const deployed = { ...cpuSettings, edit: true, worker: '/home/user/worker.py', config: '/home/user/config.json' };
await saveRegisteredServer(deployed);
assert.deepEqual(setDispatchOrder(['cpu-check']).order, ['cpu-check']);
assert.deepEqual(configuredDispatchOrder(), ['cpu-check']);
assert.deepEqual(setDispatchOrder([]).order, []);
await assert.rejects(() => saveRegisteredServer({ ...deployed, host: '-oProxyCommand=foo' }), /SSH address/);

const hold = requestGpuHold({ server_id: 'gpu', gpu_index: 0, ttl_min: 45, mem_mb: 1024, note: 'Unit test hold' });
assert.equal(hold.status, 'requested');
assert.equal(hold.gpu_index, 0);
assert.ok(hold.hold_command.includes('--gpu 0'));
const syncedHold = syncGpuHold({ server_id: 'gpu', gpu_index: 0, status: 'active', remote_pid: 42424 });
assert.equal(syncedHold.status, 'active');
assert.equal(syncedHold.remote_pid, 42424);
assert.equal(listGpuHolds().find((h) => h.server_id === 'gpu' && h.gpu_index === 0).status, 'active');
const releasedHold = releaseGpuHold('gpu', 0);
assert.equal(releasedHold.status, 'released');

const cfg = saveDistributedConfig({ batch_id: 'v11_40k_10seed', local_workers: 6, server_gpus: [0, 6], server_workers: 8, enable_cpu_server: true });
assert.deepEqual(cfg.server_gpus, [0, 6]);
assert.equal(cfg.enable_cpu_server, true);

reportDistributedArm({ batch_id: 'v11_40k_10seed', arm_key: '3m/pool-all9/im-grid/seed_101', state: 'running', host_id: 'local-win', direction: 'forward', steps: 16000, target_steps: 40000 });
reportDistributedArm({ batch_id: 'v11_40k_10seed', arm_key: 'MMM/pool-algos8/im-hash/seed_1010', state: 'blocked', host_id: 'gpu-server', direction: 'backward', gpu: 0, error: 'SC2 timeout' });
reportDistributedArm({ batch_id: 'v11_40k_10seed', arm_key: 'MMM/pool-algos8/im-grid/seed_1010', state: 'completed', host_id: 'gpu-server', direction: 'backward', gpu: 0, steps: 40000, target_steps: 40000, all9_win_rate: 48.5 });
const dist = readDistributedBoard('v11_40k_10seed');
assert.equal(dist.counts.total, 1480);
assert.equal(dist.counts.running, 1);
assert.equal(dist.counts.blocked, 1);
assert.equal(dist.counts.completed, 1);
assert.equal(dist.counts.queued, 1477);
assert.equal(dist.convergence.forward_running_arms, 1);
assert.equal(dist.convergence.backward_completed_arms, 1);
assert.equal(dist.convergence.backward_blocked_arms, 1);
retryBlockedArm('v11_40k_10seed', 'MMM/pool-algos8/im-hash/seed_1010');
assert.equal(readDistributedBoard('v11_40k_10seed').counts.blocked, 0);

const v12Cfg = saveDistributedConfig({ batch_id: 'v12_dyim_v2', cpu_workers: 8, enable_cpu_server: true });
assert.equal(v12Cfg.batch_id, 'v12_dyim_v2');
assert.equal(v12Cfg.cpu_workers, 8);
reportDistributedArm({ batch_id: 'v12_dyim_v2', arm_key: 'MM8/fixed-bot/dyim-312/seed_101', state: 'running', host_id: 'cpu-server', direction: 'backward', steps: 16000, target_steps: 40000 });
reportDistributedArm({ batch_id: 'v12_dyim_v2', arm_key: '3m/pool-all9/pymarl-qmix/seed_101', state: 'completed', host_id: 'cpu-server', direction: 'backward', steps: 160000, target_steps: 160000, all9_win_rate: 72.5 });
const v12Board = readDistributedBoard('v12_dyim_v2');
assert.equal(v12Board.batch_id, 'v12_dyim_v2');
assert.equal(v12Board.counts.total, 20);
assert.equal(v12Board.counts.running, 1);
assert.equal(v12Board.counts.completed, 1);
assert.equal(v12Board.counts.queued, 18);

const v13Cfg = saveDistributedConfig({ batch_id: 'v13_dyim_scale', cpu_workers: 24, enable_cpu_server: true });
assert.equal(v13Cfg.batch_id, 'v13_dyim_scale');
assert.equal(v13Cfg.cpu_workers, 24);
reportDistributedArm({ batch_id: 'v13_dyim_scale', arm_key: '3m/pool-all9/dyim-chrl/seed_101', state: 'running', host_id: 'cpu-server', direction: 'forward', steps: 20000, target_steps: 160000 });
reportDistributedArm({ batch_id: 'v13_dyim_scale', arm_key: 'MM4dist/fixed-bot/dyim-chrl/seed_101', state: 'completed', host_id: 'cpu-server', direction: 'forward', steps: 120000, target_steps: 120000, all9_win_rate: 91.2 });
const v13Board = readDistributedBoard('v13_dyim_scale');
assert.equal(v13Board.batch_id, 'v13_dyim_scale');
assert.equal(v13Board.counts.total, 1920);
assert.equal(v13Board.scenarios.length, 19);
assert.equal(v13Board.counts.running, 1);
assert.equal(v13Board.counts.completed, 1);
assert.equal(v13Board.counts.queued, 1918);
assert.equal(v13Board.timing.status, 'running');
assert.ok(Number.isFinite(v13Board.timing.elapsed_seconds) && v13Board.timing.elapsed_seconds >= 0);
assert.ok(typeof v13Board.timing.estimated_remaining_seconds === 'number' && v13Board.timing.estimated_remaining_seconds > 0);
assert.ok(typeof v13Board.timing.estimated_finish_at === 'string' && v13Board.timing.estimated_finish_at.length > 0);
assert.equal(v13Board.all_versions.length, 21);
assert.deepEqual(v13Board.all_versions.map((v) => v.batch_id), ['v29_ab_no_engage_full19', 'v28_scheme2_pk', 'v27_v23r_anneal_tail', 'v26_baselines_fair_parity', 'v25_dyim_targeted_scale', 'v24_dyim_extra3seeds', 'v23_underbudget_resume_3x', 'v23_underbudget_scratch_3x', 'v22_codebook_cap_and_gate', 'v21_locked_pk', 'v20_gentle_anneal', 'v19_fixed_capacity', 'v18_codebook_ops_ablation', 'v17_custom_formations', 'v16_pymarl_baselines', 'v15_anneal_eval', 'v14_dyim_v3', 'v13_dyim_scale', 'v12_dyim_v2', 'v11_40k_10seed', 'v10_all13']);

const v29Board = readDistributedBoard('v29_ab_no_engage_full19');
assert.equal(v29Board.batch_id, 'v29_ab_no_engage_full19');
assert.equal(v29Board.counts.total, 24);
assert.equal(v29Board.scenarios.length, 8);

const v28Board = readDistributedBoard('v28_scheme2_pk');
assert.equal(v28Board.batch_id, 'v28_scheme2_pk');
assert.equal(v28Board.counts.total, 36);
assert.equal(v28Board.scenarios.length, 6);

const v27Board = readDistributedBoard('v27_v23r_anneal_tail');
assert.equal(v27Board.batch_id, 'v27_v23r_anneal_tail');
assert.equal(v27Board.counts.total, 63);
assert.equal(v27Board.scenarios.length, 3);

const v26Board = readDistributedBoard('v26_baselines_fair_parity');
assert.equal(v26Board.batch_id, 'v26_baselines_fair_parity');
assert.equal(v26Board.counts.total, 180);
assert.equal(v26Board.scenarios.length, 9);

const v25Board = readDistributedBoard('v25_dyim_targeted_scale');
assert.equal(v25Board.batch_id, 'v25_dyim_targeted_scale');
assert.equal(v25Board.counts.total, 84);
assert.equal(v25Board.scenarios.length, 10);

const v24Board = readDistributedBoard('v24_dyim_extra3seeds');
assert.equal(v24Board.batch_id, 'v24_dyim_extra3seeds');
assert.equal(v24Board.counts.total, 96);
assert.equal(v24Board.scenarios.length, 19);

const v23ResBoard = readDistributedBoard('v23_underbudget_resume_3x');
assert.equal(v23ResBoard.batch_id, 'v23_underbudget_resume_3x');
assert.equal(v23ResBoard.counts.total, 105);
assert.equal(v23ResBoard.scenarios.length, 5);
const v23ScrBoard = readDistributedBoard('v23_underbudget_scratch_3x');
assert.equal(v23ScrBoard.batch_id, 'v23_underbudget_scratch_3x');
assert.equal(v23ScrBoard.counts.total, 105);
assert.equal(v23ScrBoard.scenarios.length, 5);

const v22Board = readDistributedBoard('v22_codebook_cap_and_gate');
assert.equal(v22Board.batch_id, 'v22_codebook_cap_and_gate');
assert.equal(v22Board.counts.total, 36);

const v21Cfg = saveDistributedConfig({ batch_id: 'v21_locked_pk', server_id: 'gpu', server_workers: 6, cpu_workers: 12, enable_cpu_server: true });
assert.equal(v21Cfg.batch_id, 'v21_locked_pk');
assert.equal(v21Cfg.cpu_workers, 12);
reportDistributedArm({ batch_id: 'v21_locked_pk', arm_key: '3m/pk-core5/arena-pk-core5/seed_101', state: 'running', host_id: 'gpu-server', direction: 'forward', steps: 160, target_steps: 320 });
reportDistributedArm({ batch_id: 'v21_locked_pk', arm_key: 'MM4/pk-mm6-full7/arena-pk-mm6-full7/seed_303', state: 'completed', host_id: 'cpu-server', direction: 'backward', steps: 420, target_steps: 420, all9_win_rate: 84.5 });
const v21Board = readDistributedBoard('v21_locked_pk');
assert.equal(v21Board.batch_id, 'v21_locked_pk');
assert.equal(v21Board.counts.total, 60);
assert.equal(v21Board.scenarios.length, 13);
assert.equal(v21Board.counts.running, 1);
assert.equal(v21Board.counts.completed, 1);
assert.equal(v21Board.counts.queued, 58);

const v18Board = readDistributedBoard('v18_codebook_ops_ablation');
assert.equal(v18Board.counts.total, 30);
const v19Board = readDistributedBoard('v19_fixed_capacity');
assert.equal(v19Board.counts.total, 18);
const v20Board = readDistributedBoard('v20_gentle_anneal');
assert.equal(v20Board.counts.total, 15);

const v17Cfg = saveDistributedConfig({ batch_id: 'v17_custom_formations', server_id: 'gpu', server_workers: 12, cpu_workers: 36, enable_cpu_server: true });
assert.equal(v17Cfg.batch_id, 'v17_custom_formations');
assert.equal(v17Cfg.cpu_workers, 36);
reportDistributedArm({ batch_id: 'v17_custom_formations', arm_key: '8m_tight/fixed-bot/dyim-v3-egate/seed_101', state: 'running', host_id: 'gpu-server', direction: 'forward', steps: 2500, target_steps: 12000 });
reportDistributedArm({ batch_id: 'v17_custom_formations', arm_key: 'MMM_surrm/pool-all9/onpolicy-mappo/seed_101', state: 'completed', host_id: 'gpu-server', direction: 'forward', steps: 15000, target_steps: 15000, all9_win_rate: 71.5 });
const v17Board = readDistributedBoard('v17_custom_formations');
assert.equal(v17Board.batch_id, 'v17_custom_formations');
assert.equal(v17Board.counts.total, 1059);
assert.equal(v17Board.scenarios.length, 34);
assert.equal(v17Board.counts.running, 1);
assert.equal(v17Board.counts.completed, 1);
assert.equal(v17Board.counts.queued, 1057);

const v16Cfg = saveDistributedConfig({ batch_id: 'v16_pymarl_baselines', server_id: 'gpu', server_workers: 12, cpu_workers: 36, enable_cpu_server: true });
assert.equal(v16Cfg.batch_id, 'v16_pymarl_baselines');
assert.equal(v16Cfg.cpu_workers, 36);
reportDistributedArm({ batch_id: 'v16_pymarl_baselines', arm_key: '3m/pool-all9/pymarl-vdn/seed_101', state: 'running', host_id: 'cpu-server', direction: 'backward', steps: 2400, target_steps: 14000 });
reportDistributedArm({ batch_id: 'v16_pymarl_baselines', arm_key: '3m/pool-all9/pymarl-iql/seed_101', state: 'completed', host_id: 'gpu-server', direction: 'forward', steps: 14000, target_steps: 14000, all9_win_rate: 76.4 });
const v16Board = readDistributedBoard('v16_pymarl_baselines');
assert.equal(v16Board.batch_id, 'v16_pymarl_baselines');
assert.equal(v16Board.counts.total, 384);
assert.equal(v16Board.scenarios.length, 19);
assert.equal(v16Board.counts.running, 1);
assert.equal(v16Board.counts.completed, 1);
assert.equal(v16Board.counts.queued, 382);

const v14Cfg = saveDistributedConfig({ batch_id: 'v14_dyim_v3', server_id: 'gpu', server_workers: 32, server_gpus: [4] });
assert.equal(v14Cfg.batch_id, 'v14_dyim_v3');
assert.equal(v14Cfg.server_workers, 32);
reportDistributedArm({ batch_id: 'v14_dyim_v3', arm_key: '3m/pool-all9/dyim-v3/seed_101', state: 'running', host_id: 'gpu-server', direction: 'forward', steps: 2000, target_steps: 12000 });
reportDistributedArm({ batch_id: 'v14_dyim_v3', arm_key: 'MM8m/fixed-bot/dyim-v3/seed_101', state: 'completed', host_id: 'gpu-server', direction: 'forward', steps: 20000, target_steps: 20000, all9_win_rate: 94.0 });
const v14Board = readDistributedBoard('v14_dyim_v3');
assert.equal(v14Board.batch_id, 'v14_dyim_v3');
assert.equal(v14Board.counts.total, 309);
assert.equal(v14Board.scenarios.length, 6);
assert.equal(v14Board.counts.running, 1);
assert.equal(v14Board.counts.completed, 1);
assert.equal(v14Board.counts.queued, 307);

// Performance history & crowding index unit tests (cold snapshot + hot telemetry + dedup)
const idleCrowd = computeGpuCrowdingPct({ util_pct: 0, used_mib: 0, total_mib: 24564, free_mib: 24564, self_procs: 0, other_procs: 0 });
const ownBalancedCrowd = computeGpuCrowdingPct({ util_pct: 85, used_mib: 4400, total_mib: 24564, free_mib: 20164, self_procs: 6, other_procs: 0 });
const sharedBusyCrowd = computeGpuCrowdingPct({ util_pct: 98, used_mib: 20500, total_mib: 24564, free_mib: 4064, self_procs: 4, other_procs: 2 });
assert.equal(idleCrowd, 0);
assert.ok(ownBalancedCrowd > 35 && ownBalancedCrowd < 70, `ownBalancedCrowd=${ownBalancedCrowd}`);
assert.ok(sharedBusyCrowd >= 90, `sharedBusyCrowd=${sharedBusyCrowd}`);
assert.ok(computeClusterCrowdingPct({ gpus: [], cpu_pressure_pct: 80, mem_used_pct: 60 }) === 75);

const tBase = Date.now() - 180_000;
const coldPoint = recordPerfFromSnapshot('gpu', {
  connection: 'online',
  observedAt: new Date(tBase).toISOString(),
  issue: null,
  scheduler: { status: 'IDLE', next: null, verified: true, paused: false, managed: false, workers: 8 },
  resources: {
    cpu: { value: 42, threads: 192, iowait: 1, checkedAt: new Date(tBase).toISOString(), tone: 'green' },
    memory: { free: 200 * 1024 ** 3, total: 500 * 1024 ** 3, tone: 'green' },
    disk: { free: 500 * 1024 ** 3, total: 1000 * 1024 ** 3, tone: 'green' },
    gpuTone: 'yellow',
    availableGpus: 1,
    checkedAt: new Date(tBase).toISOString(),
    gpus: [
      { index: 0, utilization: 10, usedMiB: 200, totalMiB: 24564, owners: [], tone: 'green' },
      { index: 1, utilization: 95, usedMiB: 21000, totalMiB: 24564, owners: ['other'], tone: 'red' },
    ],
  },
  jobs: [], archives: [], events: [], profiles: {},
}, 'cold', tBase);
assert.equal(coldPoint.source, 'cold');
assert.equal(coldPoint.gpu_total_count, 2);

const hotPoint1 = recordPerfFromTelemetry({
  server_id: 'gpu',
  checked_at: new Date(tBase + 60_000).toISOString(),
  cpu: { cores: 192, load1: 210, load_ratio: 1.094, mem_free_gib: 180, mem_total_gib: 500, by_user: [{ is_self: true, procs: 12, cpu_pct: 900 }] },
  gpus: [
    { index: 0, used_mib: 6500, free_mib: 18064, total_mib: 24564, util_pct: 78, temp_c: 55, self_procs: 6, other_procs: 0, usability: 'own_usable' },
    { index: 1, used_mib: 21000, free_mib: 3564, total_mib: 24564, util_pct: 96, temp_c: 68, self_procs: 0, other_procs: 1, usability: 'busy' },
  ],
}, 'hot', tBase + 60_000);
assert.equal(hotPoint1.source, 'hot');
assert.equal(hotPoint1.self_procs, 6);
// Dedup within 12s updates in place rather than inserting a duplicate row
recordPerfFromTelemetry({
  server_id: 'gpu',
  checked_at: new Date(tBase + 65_000).toISOString(),
  cpu: { cores: 192, load1: 220, load_ratio: 1.146, mem_free_gib: 175, mem_total_gib: 500, by_user: [{ is_self: true, procs: 14, cpu_pct: 960 }] },
  gpus: [
    { index: 0, used_mib: 7000, free_mib: 17564, total_mib: 24564, util_pct: 84, temp_c: 57, self_procs: 6, other_procs: 0, usability: 'own_usable' },
    { index: 1, used_mib: 21000, free_mib: 3564, total_mib: 24564, util_pct: 96, temp_c: 68, self_procs: 0, other_procs: 1, usability: 'busy' },
  ],
}, 'hot', tBase + 65_000);

const hist = readServerPerfHistory('gpu', 2);
assert.equal(hist.samples.length, 2, 'cold sample + deduped hot sample = 2 samples');
assert.equal(hist.samples[0].source, 'cold');
assert.equal(hist.samples[1].source, 'hot');
assert.equal(hist.samples[1].gpus[0].util_pct, 84);
assert.equal(hist.hot_seconds, 60);
assert.equal(hist.cold_seconds, 3600);

// Polite SCHED_IDLE + load-guard manual dispatch command builder tests
const cpuV17 = buildManualDispatchCommand({
  batchId: 'v17_custom_formations',
  serverId: 'cpu',
  device: 'cpu',
  gpuIndices: [],
  count: 96,
  concurrency: 64,
  session: 'v17_m_cpusrv_203000',
  hostId: 'cpu-server',
});
assert.equal(cpuV17.politeGuard, true);
assert.ok(cpuV17.runnerCmd.includes('deployment/cpu_polite_dispatch.py v17'));
assert.ok(cpuV17.runnerCmd.includes('--max-arms 96 --max-workers 64 --direction backward'));
assert.ok(cpuV17.runnerCmd.includes('--allow-p2'), 'Manual CPU v17 dispatch must be able to fill P2 tasks while P1 is running');
assert.ok(cpuV17.runnerCmd.includes('_runtime/v17_m_cpusrv_203000/home'));
assert.ok(cpuV17.runnerCmd.includes('TMPDIR=/data/Share/Student/2020/BaiChunhui/SC2BA-Lab/hrl_v2/runs/v17_custom_formations/_runtime/v17_m_cpusrv_203000/tmp'));

const cpuV16 = buildManualDispatchCommand({
  batchId: 'v16_pymarl_baselines',
  serverId: 'cpu',
  device: 'cpu',
  gpuIndices: [],
  count: 24,
  concurrency: 24,
  session: 'v16_m_cpusrv_203001',
  hostId: 'cpu-server',
});
assert.equal(cpuV16.politeGuard, true);
assert.ok(cpuV16.runnerCmd.includes('deployment/cpu_polite_dispatch.py exec'));
assert.ok(cpuV16.runnerCmd.includes('-- /data/Share/Student/2020/BaiChunhui/SC2BA-Lab/.venv/bin/python -m hrl_v2.v16_distributed run'));
assert.ok(!cpuV16.runnerCmd.includes('--allow-p2'));
assert.ok(!cpuV16.runnerCmd.includes('--ignore-p2-gate'));

const gpuV17 = buildManualDispatchCommand({
  batchId: 'v17_custom_formations',
  serverId: 'gpu',
  device: 'cuda',
  gpuIndices: [4],
  count: 16,
  concurrency: 8,
  session: 'v17_m_gpu4_203002',
  hostId: 'gpu-server-v17-m-gpu4',
});
assert.equal(gpuV17.politeGuard, false);
assert.ok(!gpuV17.runnerCmd.includes('cpu_polite_dispatch.py'));
assert.ok(gpuV17.runnerCmd.includes('--device cuda --gpus 4'));
assert.ok(gpuV17.runnerCmd.includes('--ignore-p2-gate'), 'Manual GPU v17 dispatch must be able to fill P2 tasks while P1 is running');

const cpuOptOut = buildManualDispatchCommand({
  batchId: 'v17_custom_formations',
  serverId: 'cpu',
  device: 'cpu',
  gpuIndices: [],
  count: 12,
  concurrency: 12,
  session: 'v17_m_cpusrv_203003',
  hostId: 'cpu-server',
  politeGuard: false,
});
assert.equal(cpuOptOut.politeGuard, false);
assert.ok(!cpuOptOut.runnerCmd.includes('cpu_polite_dispatch.py'));
assert.ok(cpuOptOut.runnerCmd.includes('-m hrl_v2.v17_distributed run'));
assert.ok(cpuOptOut.runnerCmd.includes('--ignore-p2-gate'));

// Rolling-window tiered dynamic dispatch guard tests (relaxed / balanced / cautious / throttled + spike tolerance)
const makeSample = (offsetMin, crowd, cpuP, memFree, memTotal = 500) => ({
  id: offsetMin + 1,
  server_id: 'cpu',
  ts_ms: Date.now() - (20 - offsetMin) * 60_000,
  source: 'hot',
  cpu_util_pct: cpuP,
  cpu_load1: cpuP,
  cpu_cores: 256,
  cpu_load_ratio: cpuP / 100,
  cpu_pressure_pct: cpuP,
  mem_used_pct: ((memTotal - memFree) / memTotal) * 100,
  mem_free_gib: memFree,
  mem_total_gib: memTotal,
  gpu_avg_util_pct: null,
  gpu_avg_vram_pct: null,
  gpu_available_count: 0,
  gpu_total_count: 0,
  self_procs: 0,
  other_procs: 0,
  crowding_pct: crowd,
  gpus: [],
});
const relaxedWin = [
  makeSample(1, 14, 10, 460),
  makeSample(4, 18, 12, 455),
  makeSample(8, 20, 15, 450),
  makeSample(12, 68, 55, 430), // single isolated transient spike should NOT derail relaxed tier
  makeSample(16, 16, 11, 455),
  makeSample(19, 15, 10, 460),
];
const relaxedVerdict = evaluateRollingDispatchGuard(relaxedWin, { windowMinutes: 30 });
assert.equal(relaxedVerdict.tier, 'relaxed');
assert.equal(relaxedVerdict.scale_multiplier, 1.0);
assert.equal(relaxedVerdict.recommended_cpu_workers, 96);

const balancedWin = [makeSample(2, 55, 52, 260), makeSample(8, 60, 56, 250), makeSample(15, 62, 58, 240)];
const balancedVerdict = evaluateRollingDispatchGuard(balancedWin, { windowMinutes: 30 });
assert.equal(balancedVerdict.tier, 'balanced');
assert.equal(balancedVerdict.recommended_cpu_workers, 64);

const cautiousWin = [makeSample(2, 76, 74, 130), makeSample(8, 79, 77, 125), makeSample(15, 81, 80, 120)];
const cautiousVerdict = evaluateRollingDispatchGuard(cautiousWin, { windowMinutes: 30 });
assert.equal(cautiousVerdict.tier, 'cautious');
assert.equal(cautiousVerdict.recommended_cpu_workers, 28);

const throttledWin = [makeSample(2, 91, 90, 80), makeSample(8, 94, 92, 75), makeSample(15, 95, 94, 70)];
const throttledVerdict = evaluateRollingDispatchGuard(throttledWin, { windowMinutes: 30 });
assert.equal(throttledVerdict.tier, 'throttled');
assert.equal(throttledVerdict.scale_multiplier, 0);

// Per-server skip filter tests: skipping GPU blocks telemetry SSH, manual dispatch, and auto-scheduler without SSH attempts
assert.deepEqual(readServerFilter().skippedServers, []);
const skippedState = setServerSkipped('gpu', true, 'GPU disk EIO outage');
assert.deepEqual(skippedState.skippedServers, ['gpu']);
assert.equal(isServerSkipped('gpu'), true);
assert.equal(isServerSkipped('cpu'), false);
const boardWithSkip = readDistributedBoard('v17_custom_formations');
assert.deepEqual(boardWithSkip.skipped_servers, ['gpu']);
const skippedTele = await probeServerLiveTelemetry('gpu', undefined, 'manual', 2);
assert.equal(skippedTele.telemetry.skipped, true);
assert.equal(skippedTele.telemetry.server_id, 'gpu');
assert.match(skippedTele.telemetry.skip_reason ?? '', /EIO/);
await assert.rejects(
  () => dispatchGlobalManualBatch({ batch_id: 'v17_custom_formations', server: 'gpu', targets: ['gpu:0'], count: 4 }),
  /屏蔽/,
);
await assert.rejects(
  () => launchGlobalAutoScheduler('v17_custom_formations', 8, 'gpu'),
  /屏蔽/,
);
const restoredState = setServerSkipped('gpu', false);
assert.deepEqual(restoredState.skippedServers, []);
assert.equal(isServerSkipped('gpu'), false);

// Dynamic Normal → Fault auto-exclusion & Two-Layer Recovery Probe tests
const firstFail = recordServerFailure('gpu', 'transient timeout');
assert.equal(firstFail.autoExcluded, false);
assert.equal(firstFail.consecutiveFailures, 1);
assert.equal(isServerSkipped('gpu'), false);
const secondFail = recordServerFailure('gpu', 'transient timeout');
assert.equal(secondFail.autoExcluded, true);
assert.equal(isServerSkipped('gpu'), true);
assert.equal(serverHealthRecord('gpu')?.excludeSource, 'auto-fault');

// Reset & verify critical fault triggers immediate 1-shot auto-exclusion
setServerSkipped('gpu', false);
recordServerHealthy('gpu');
const criticalFail = recordServerFailure('gpu', 'OSError: [Errno 5] Input/output error: /usr/lib/python3.8');
assert.equal(criticalFail.autoExcluded, true);
assert.equal(isServerSkipped('gpu'), true);

const gpuProbeCfg = { id: 'gpu', label: 'GPU server', device: 'gpu', type: 'ssh', host: '10.33.101.35', auth: 'key', worker: null, config: null, registered: true };

// Case 1: Layer 1 fails -> MUST NOT invoke Layer 2, stays excluded
let calls = 0;
const repL1Fail = await runTwoLayerRecoveryProbe('gpu', {
  config: gpuProbeCfg,
  trigger: 'manual',
  runner: async () => {
    calls += 1;
    return { ok: false, stdout: '', stderr: 'OSError: [Errno 5] Input/output error', error: 'Errno 5' };
  },
});
assert.equal(calls, 1, 'Layer 2 must NOT run when Layer 1 fails');
assert.equal(repL1Fail.outcome, 'excluded_layer1');
assert.equal(repL1Fail.layer1.ok, false);
assert.equal(repL1Fail.layer2, null);
assert.equal(repL1Fail.restored, false);
assert.equal(isServerSkipped('gpu'), true);

// Case 2: Layer 1 passes, Layer 2 GPU card read fails -> stays excluded
calls = 0;
const repL2Fail = await runTwoLayerRecoveryProbe('gpu', {
  config: gpuProbeCfg,
  trigger: 'manual',
  runner: async (_cfg, cmd) => {
    calls += 1;
    if (cmd.includes('WNC_L1_SHELL_OK')) return { ok: true, stdout: 'WNC_L1_SHELL_OK\nWNC_L1_PY_OK\n', stderr: '' };
    return { ok: true, stdout: 'NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver.', stderr: '' };
  },
});
assert.equal(calls, 2);
assert.equal(repL2Fail.outcome, 'excluded_layer2');
assert.equal(repL2Fail.layer1.ok, true);
assert.equal(repL2Fail.layer2?.ok, false);
assert.equal(repL2Fail.restored, false);
assert.equal(isServerSkipped('gpu'), true);

// Case 3: Layer 1 passes AND Layer 2 GPU card read succeeds -> restores continuous monitoring!
calls = 0;
const repRestored = await runTwoLayerRecoveryProbe('gpu', {
  config: gpuProbeCfg,
  trigger: 'manual',
  runner: async (_cfg, cmd) => {
    calls += 1;
    if (cmd.includes('WNC_L1_SHELL_OK')) return { ok: true, stdout: 'WNC_L1_SHELL_OK\nWNC_L1_PY_OK\n', stderr: '' };
    return {
      ok: true,
      stdout: '0, NVIDIA RTX A6000, 49140, 1200, 12\n1, NVIDIA RTX A6000, 49140, 0, 0\n',
      stderr: '',
    };
  },
});
assert.equal(calls, 2);
assert.equal(repRestored.outcome, 'restored');
assert.equal(repRestored.layer1.ok, true);
assert.equal(repRestored.layer2?.ok, true);
assert.equal(repRestored.restored, true);
assert.equal(isServerSkipped('gpu'), false);
assert.equal(serverHealthRecord('gpu')?.consecutiveFailures, 0);

// Case 4: Scheduled small-scale recovery probe automatically restores an excluded registered server
await saveRegisteredServer({ id: 'gpu-rec', label: 'GPU Recovery Fixture', device: 'gpu', auth: 'key', host: '127.0.0.1' });
setServerSkipped('gpu-rec', true, 'simulated fault', 'auto-fault');
const restoredIds = [];
const schedRes = await probeExcludedServersScheduled({
  runner: async (_cfg, cmd) => (
    cmd.includes('WNC_L1_SHELL_OK')
      ? { ok: true, stdout: 'WNC_L1_SHELL_OK\nWNC_L1_PY_OK\n', stderr: '' }
      : { ok: true, stdout: '0, RTX 4090, 24564, 512, 4\n', stderr: '' }
  ),
  onRestored: (ids) => { restoredIds.push(...ids); },
});
assert.equal(schedRes.probed, 1);

// GPU default auto policy, cap=8, 5-min <80% rolling gate, and sole-owner purple relay classification
const defPol = normalizeV15Policy({});
assert.equal(defPol.mode, 'auto');
assert.equal(defPol.max_workers_per_gpu, 8);
assert.equal(defPol.max_gpu_util_pct, 80);
assert.equal(defPol.util_window_minutes, 5);
assert.equal(defPol.relay_enabled, true);
assert.equal(normalizeV15Policy({ max_workers_per_gpu: 20 }).max_workers_per_gpu, 8, 'Single-GPU cap must never exceed 8');

const baseGpu = {
  index: 0, name: 'RTX 4090', used_mib: 4200, free_mib: 20364, total_mib: 24564,
  util_pct: 62, temp_c: 42, self_procs: 4, other_procs: 0, other_users: [], processes: [],
};
const ownOk = classifyGpuUsability(baseGpu, defPol, { max_util_5m: 74, avg_util_5m: 60, samples: 15 });
assert.equal(ownOk.usability, 'own_usable');
assert.equal(ownOk.util_5m_all_under_80, true);

const ownOver80 = classifyGpuUsability(baseGpu, defPol, { max_util_5m: 84, avg_util_5m: 68, samples: 15 });
assert.equal(ownOver80.usability, 'busy', '5-min peak >=80% must hold active dispatch');

const ownNearDone = classifyGpuUsability({ ...baseGpu, self_procs: 8, util_pct: 96 }, defPol, { max_util_5m: 98, avg_util_5m: 95, samples: 20, max_arm_progress_pct: 89.5 });
assert.equal(ownNearDone.usability, 'relay_standby', 'Sole-owner full card with >=85% progress must surface purple relay standby');
assert.equal(ownNearDone.relay_ready, true);

const withRelayTicket = classifyGpuUsability({ ...baseGpu, self_procs: 8, util_pct: 95 }, defPol, { max_util_5m: 97 }, [{
  id: 'relay_0_abcdef12', batch_id: 'v24_dyim_extra3seeds', arm_key: 'MMM2/pool-all9/dyim-v3/seed_606',
  gpu_index: 0, state: 'standby', source: 'manual', trigger_progress_pct: 40, queued_at: '', updated_at: '', note: '0 算力待命',
}]);
assert.equal(withRelayTicket.usability, 'relay_standby');
assert.equal(withRelayTicket.relay_jobs.length, 1);
assert.deepEqual(schedRes.restored, ['gpu-rec']);
assert.deepEqual(restoredIds, ['gpu-rec']);
assert.equal(isServerSkipped('gpu-rec'), false);

// Case 5: Burst coalescing (minGapMs) prevents 2 simultaneous failures in one blip from locking out a server,
// and recordServerHealthy() auto-heals stale 'auto-fault' exclusions while preserving 'manual' exclusions
setServerSkipped('gpu-rec', false);
recordServerHealthy('gpu-rec');
const burst1 = recordServerFailure('gpu-rec', 'Connection closed by 10.33.101.35 port 23082', { minGapMs: 15_000 });
assert.equal(burst1.autoExcluded, false);
assert.equal(burst1.consecutiveFailures, 1);
const burst2 = recordServerFailure('gpu-rec', 'Connection closed by 10.33.101.35 port 23082', { minGapMs: 15_000 });
assert.equal(burst2.autoExcluded, false, 'Simultaneous burst failure within minGapMs must coalesce');
assert.equal(burst2.coalesced, true);
assert.equal(burst2.consecutiveFailures, 1);
assert.equal(isServerSkipped('gpu-rec'), false);

// Stale auto-fault exclusion auto-heals on real healthy observation; manual exclusion stays excluded
setServerSkipped('gpu-rec', true, 'transient auto-fault race', 'auto-fault');
assert.equal(isServerSkipped('gpu-rec'), true);
recordServerHealthy('gpu-rec');
assert.equal(isServerSkipped('gpu-rec'), false, 'recordServerHealthy must auto-heal stale auto-fault exclusion');

setServerSkipped('gpu-rec', true, 'planned maintenance', 'manual');
recordServerHealthy('gpu-rec');
assert.equal(isServerSkipped('gpu-rec'), true, 'recordServerHealthy must preserve manual exclusion');
setServerSkipped('gpu-rec', false);

// Case 6: Self-healing HMR-safe singleton watcher registers & reports nextCheckAt cleanly
stopRecoveryProbeWatcher();
assert.equal(recoveryProbeRuntimeStatus().watcherActive, false);
const stopWatcher = ensureRecoveryProbeWatcher({});
try {
  const rt = recoveryProbeRuntimeStatus();
  assert.equal(rt.watcherActive, true);
  assert.ok(typeof rt.nextCheckAt === 'number' && rt.nextCheckAt > 0);
} finally {
  stopWatcher();
}
assert.equal(recoveryProbeRuntimeStatus().watcherActive, false);

console.log('Experiment routing tests passed: task types, exact Codex receipts and references, saved grouping, registered servers, persisted priorities, GPU holds, four-color distributed queue, cold/hot performance history, rolling-window dynamic guard tiers, CPU polite dispatch guard, per-server skip filter, and two-layer dynamic recovery probe.');
