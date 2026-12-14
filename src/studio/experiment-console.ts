import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseAgentConversationId, type AgentProvider } from '../data/agents.ts';
import { smacTaskType,
  type ExperimentBoard, type ExperimentIdentity, type ExperimentProject, type ExperimentRequest, type ExperimentServer,
  type ExperimentSnapshot, type ExperimentSubmission,
} from '../data/experiment-console.ts';
import { experimentTaskTypes, jobTaskType, jobTitle, legacySmacSubmission, parseExperimentTask } from '../data/experiment-task-types.ts';
import { chooseExperimentServer, experimentServerCapacity } from '../data/experiment-routing.ts';
import { experimentProjectPanels } from '../data/experiment-project-links.ts';
import { repositorySectionsFor } from '../data/repository-catalog.ts';
import { experimentRecords, groupExperimentRecords } from '../data/experiment-groups.ts';
import { refreshServices } from '../data/refresh.ts';
import { cataloguedRepositories } from '../db/repository-catalog.ts';
import { codexExperimentConversations } from './dispatch-db.ts';
import { experimentConsoleConfigs, ExperimentConsoleError, experimentIdentityPath, localExperimentIdentities, type ExperimentServerConfig } from './experiment-console-config.ts';
import { experimentPasswordSupported, hasExperimentPassword } from './experiment-credentials.ts';
import { passwordSsh } from './experiment-password-ssh.ts';
import { configuredDispatchOrder } from './experiment-server-management.ts';
import { experimentCodexReferences } from './experiment-codex-links.ts';
import { readAntigravityIndex } from './antigravity-index.ts';
import { readTaskIndex, safeThreadTitle } from './codex-index.ts';
import {
  archiveWorkerExperiment, assignExperimentGroup, changePendingExperiment, claimExperimentRequest, experimentJobProjects, listExperimentRequests,
  queuePlannedExperiment, readExperimentGroups, restoreWorkerExperiment, saveExperimentGroup, saveExperimentRequest,
  settleExperimentRequest, setExperimentJobProject, workerExperimentArchives,
} from './experiment-dispatch-store.ts';
import { experimentRefreshControls, noteRefresh, readRefreshSnapshot, refreshControl, storeRefreshSnapshot } from './refresh-control.ts';
import { recordPerfFromSnapshot, type PerfSampleSource } from './experiment-perf-store.ts';
import {
  isCriticalFaultMessage,
  isServerSkipped,
  readSkippedServerIds,
  recordServerFailure,
  recordServerHealthy,
  serverHealthRecord,
  serverSkipReason,
} from './experiment-server-filter.ts';
import {
  probeServerLiveTelemetry,
  readV15DispatchPolicy,
  syncCpuBatchFromServer,
} from './experiment-distributed-store.ts';
import {
  probeExcludedServersScheduled,
  recoveryProbeRuntimeStatus,
  runTwoLayerRecoveryProbe,
} from './experiment-recovery-probe.ts';

const service = 'experiment-servers';
const { activeSeconds } = refreshServices[service];
type RefreshMode = 'saved' | 'active' | 'manual';
type BridgeAction = 'status' | 'refresh' | 'submit' | 'control' | 'archive' | 'restore';
type Legacy = Extract<ExperimentServerConfig, { type: 'legacy' }>;
type Ssh = Extract<ExperimentServerConfig, { type: 'ssh' }>;

export { ExperimentConsoleError };

function workerResult<T>(stdout: string) {
  let result: { value?: T; error?: string };
  try { result = JSON.parse(stdout); }
  catch { throw new ExperimentConsoleError('The experiment backend response could not be read.'); }
  if (result?.value !== undefined) return result.value;
  throw new ExperimentConsoleError(result?.error ?? 'The experiment backend returned an incomplete response.');
}

function runCommand<T>(file: string, args: string[], input: string, cwd?: string) {
  return new Promise<T>((ok, reject) => {
    const child = execFile(file, args, { cwd, timeout: 60_000, maxBuffer: 5 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error) {
          reject(new ExperimentConsoleError(error.killed ? 'The experiment backend did not respond in time.'
            : 'The configured experiment backend could not be reached.'));
          return;
        }
        try { ok(workerResult<T>(stdout)); }
        catch (error) { reject(error); }
      });
    child.stdin?.on('error', () => { /* The exit callback reports a process failure. */ });
    child.stdin?.end(input);
  });
}

function legacy<T>(config: Legacy, action: BridgeAction, payload: object = {}) {
  return runCommand<T>(config.python,
    ['-B', '-X', 'utf8', resolve('scripts/experiment-console-bridge.py'), config.directory, action], JSON.stringify(payload), config.directory);
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
async function ssh<T>(config: Ssh, action: 'snapshot' | 'submit', payload: object = {}) {
  const hasWorker = config.worker !== null && config.config !== null;
  if (!hasWorker && action === 'submit') throw new ExperimentConsoleError('This server is registered for resource monitoring.');
  const command = hasWorker ? 'python3 -B ' + quote(config.worker!) + ' ' + action + ' ' + quote(config.config!)
    : 'python3 -B - probe ' + config.device;
  const input = hasWorker ? JSON.stringify(payload) : readFileSync(resolve('scripts/experiment-ssh-worker.py'), 'utf8');
  if (config.auth === 'password') {
    let output: string;
    try { output = await passwordSsh(config, command, input); }
    catch (error) { throw new ExperimentConsoleError(error instanceof Error ? error.message : 'The SSH password connection failed.'); }
    return workerResult<T>(output);
  }
  const port = config.port ? ['-p', String(config.port)] : [];
  const username = config.username ? ['-l', config.username] : [];
  const trust = config.registered ? ['-o', 'StrictHostKeyChecking=yes'] : [];
  const identity = config.identity && experimentIdentityPath(config.identity);
  if (config.identity && !identity) throw new ExperimentConsoleError('The selected SSH key pair is unavailable in your local .ssh directory.');
  const keyOptions = identity ? ['-o', 'IdentitiesOnly=yes', '-i', identity] : [];
  return runCommand<T>('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=2', ...port, ...username, ...trust, ...keyOptions, '--', config.host, command], input);
}

function serverKey(config: ExperimentServerConfig) {
  const endpoint = config.type === 'legacy' ? [config.directory] : [config.host, config.worker, config.config];
  if (config.type === 'ssh' && (config.auth === 'password' || config.username || config.port)) {
    endpoint.push(config.username ?? '', String(config.port ?? ''), config.auth === 'password' ? config.fingerprint : '');
  }
  return createHash('sha256').update(JSON.stringify([config.type, config.device, ...endpoint])).digest('hex');
}

function cacheKey(config: ExperimentServerConfig) { return config.id + ':' + serverKey(config); }

function dispatchKey(config: ExperimentServerConfig, snapshot: ExperimentSnapshot) {
  return config.type === 'ssh' ? serverKey(config) + ':' + snapshot.instance : serverKey(config);
}

function configured(id?: string) {
  const servers = experimentConsoleConfigs();
  const server = id ? servers.find((entry) => entry.id === id) : servers[0];
  if (!server) throw new ExperimentConsoleError('Choose a registered server.');
  return server;
}

function stale(snapshot: ExperimentSnapshot, connection: 'offline' | 'cached', issue = snapshot.issue): ExperimentSnapshot {
  return {
    ...snapshot, connection, issue,
    admission: snapshot.admission && { ...snapshot.admission, available: false },
    scheduler: { ...snapshot.scheduler, verified: null },
  };
}

function isFresh(snapshot: ExperimentSnapshot, maximumAge: number) {
  const age = snapshot.observedAt ? Date.now() - Date.parse(snapshot.observedAt) : Infinity;
  return age >= -30_000 && age <= maximumAge;
}

function readCached(config: ExperimentServerConfig) {
  const saved = readRefreshSnapshot<ExperimentSnapshot>(service, cacheKey(config));
  if (saved?.connection === 'online' && !isFresh(saved, 120_000)) return stale(saved, 'cached');
  return saved ?? null;
}

function serverView(config: ExperimentServerConfig, snapshot: ExperimentSnapshot | null): ExperimentServer {
  const { id, label, type, device } = config;
  const skipped = isServerSkipped(id);
  const skipReason = skipped ? serverSkipReason(id) : null;
  const health = serverHealthRecord(id);
  const healthFields = {
    skipped,
    skipReason,
    excludeSource: skipped ? (health?.excludeSource ?? 'manual') : null,
    consecutiveFailures: health?.consecutiveFailures ?? 0,
    lastProbe: health?.lastProbe ?? null,
  };
  if (config.type !== 'ssh') {
    let addressLine: string | undefined;
    try {
      const source = readFileSync(resolve(config.directory, 'server.py'), 'utf8');
      const target = /^TARGET\s*=\s*['"]([A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+)['"]/m.exec(source)?.[1];
      const port = /^SSH\s*=.*?['"]-p['"]\s*,\s*['"](\d+)['"]/m.exec(source)?.[1];
      if (target) addressLine = target + ':' + (port ?? '22');
    } catch { /* The connection label is optional when the older console is unavailable. */ }
    return { id, label, type, device, snapshot, addressLine, ...healthFields };
  }
  const { host, username, port, auth, worker, config: settings } = config;
  const setup = config.registered ? { host, username: username ?? '', port, auth, worker, config: settings,
    identity: config.auth === 'key' ? config.identity : undefined,
    fingerprint: config.auth === 'password' ? config.fingerprint : undefined,
    hasPassword: config.auth === 'password' && hasExperimentPassword(config.credential) } : undefined;
  const addressLine = (username ? username + '@' : '') + host + (port ? ':' + port : '');
  return { id, label, type, device, snapshot, setup, addressLine, monitorOnly: !worker, ...healthFields };
}

async function loadServer(config: ExperimentServerConfig, refresh: boolean, source: PerfSampleSource = 'cold'): Promise<ExperimentServer> {
  const saved = readCached(config);
  if (isServerSkipped(config.id)) {
    const reason = serverSkipReason(config.id) ?? '已在 Web 端勾选屏蔽（维护/故障避让）。';
    const snapshot: ExperimentSnapshot = saved
      ? stale(saved, 'cached', reason)
      : {
          connection: 'offline', observedAt: null, issue: reason,
          scheduler: { status: 'PAUSED', next: null, verified: null, paused: true, managed: false, workers: null },
          resources: { cpu: { value: null, threads: null, iowait: null, checkedAt: null, tone: 'unknown' },
            memory: { free: null, total: null, tone: 'unknown' }, disk: { free: null, total: null, tone: 'unknown' },
            gpuTone: 'unknown', availableGpus: null, checkedAt: null, gpus: [] },
          jobs: [], archives: [], events: [], profiles: {},
        };
    return serverView(config, snapshot);
  }
  if (!refresh && (saved || config.type === 'ssh')) return serverView(config, saved);
  try {
    const snapshot = config.type === 'legacy'
      ? await legacy<ExperimentSnapshot>(config, refresh ? 'refresh' : 'status')
      : await ssh<ExperimentSnapshot>(config, 'snapshot');
    if (!snapshot || !Array.isArray(snapshot.jobs) || !snapshot.resources || !snapshot.scheduler
      || (config.type === 'ssh' && config.worker && (snapshot.admission?.device !== config.device || !/^[a-f0-9]{32}$/.test(snapshot.instance ?? '')))) {
      throw new ExperimentConsoleError('The server returned an incompatible worker snapshot.');
    }
    if (refresh) {
      storeRefreshSnapshot(service, cacheKey(config), snapshot);
      try { recordPerfFromSnapshot(config.id, snapshot, source); } catch { /* Performance history logging is non-blocking. */ }
      const gpuMissingCards = config.device === 'gpu' && snapshot.resources.gpus.length === 0;
      const criticalIssue = isCriticalFaultMessage(snapshot.issue);
      if (snapshot.connection === 'online' && !gpuMissingCards && !criticalIssue) {
        recordServerHealthy(config.id);
      } else {
        const faultMsg = snapshot.issue
          || (gpuMissingCards ? 'GPU 节点未读取到可用显卡（第二层读卡异常）' : '服务器状态采样离线');
        recordServerFailure(config.id, faultMsg, { critical: criticalIssue || gpuMissingCards, minGapMs: 15_000 });
      }
    }
    return serverView(config, snapshot);
  } catch (error) {
    const issue = error instanceof ExperimentConsoleError ? error.message : 'The server check failed.';
    if (refresh) {
      recordServerFailure(config.id, issue, { critical: isCriticalFaultMessage(issue), minGapMs: 15_000 });
    }
    if (saved) {
      const snapshot = stale(saved, 'offline', issue);
      if (refresh) storeRefreshSnapshot(service, cacheKey(config), snapshot);
      return serverView(config, snapshot);
    }
    const snapshot: ExperimentSnapshot = {
      connection: 'offline', observedAt: null, issue,
      scheduler: { status: 'UNKNOWN', next: null, verified: null, paused: false, managed: false, workers: null },
      resources: { cpu: { value: null, threads: null, iowait: null, checkedAt: null, tone: 'unknown' },
        memory: { free: null, total: null, tone: 'unknown' }, disk: { free: null, total: null, tone: 'unknown' },
        gpuTone: 'unknown', availableGpus: null, checkedAt: null, gpus: [] },
      jobs: [], archives: [], events: [], profiles: {},
    };
    if (refresh) storeRefreshSnapshot(service, cacheKey(config), snapshot);
    return serverView(config, snapshot);
  }
}

type Receipt = { accepted: true; id: string; status: string } | { accepted: false; message: string };

async function send(config: ExperimentServerConfig, spec: ExperimentSubmission, snapshot: ExperimentSnapshot): Promise<Receipt> {
  const training = legacySmacSubmission(spec);
  if (config.type === 'ssh') return ssh<Receipt>(config, 'submit', { ...(training ?? spec), instance: snapshot.instance });
  if (!training) return { accepted: false, message: 'This server supports the SMAC queue.' };
  try {
    const response = await legacy<{ id: string; status: string }>(config, 'submit', training);
    return { ...response, accepted: true };
  } catch (error) {
    if (error instanceof ExperimentConsoleError && error.message === 'An independent controller is managing dispatch.') {
      return { accepted: false, message: error.message };
    }
    throw error;
  }
}

function reconcile(requests: ExperimentRequest[], configs: Map<string, ExperimentServerConfig>, servers: ExperimentServer[]) {
  for (const request of requests) {
    if (request.state !== 'submitting' && request.state !== 'review' && !(request.state === 'waiting' && request.target)) continue;
    const target = request.target;
    const config = target && configs.get(target);
    const snapshot = servers.find(({ id }) => id === target)?.snapshot;
    if (config && snapshot?.connection === 'online' && request.targetKey === dispatchKey(config, snapshot)) {
      if (snapshot.jobs.some(({ id }) => id === request.spec.id)) {
        settleExperimentRequest(request.spec.id, config.id, 'submitted');
        continue;
      }
    }
    if (target && request.state === 'submitting' && Date.now() - request.updated > 90_000) {
      settleExperimentRequest(request.spec.id, target, 'review', 'Check the original server before retrying.');
    }
  }
}

async function routeRequests(configs: ExperimentServerConfig[], servers: ExperimentServer[]) {
  const byId = new Map(configs.map((item) => [item.id, item]));
  const requests = listExperimentRequests();
  reconcile(requests, byId, servers);
  const occupied = new Set(requests.flatMap((item) => (item.state === 'submitting' || item.state === 'review') && item.target ? [item.target] : []));
  const reserved = new Map<string, number>();
  for (const request of requests) {
    if (request.state !== 'waiting') continue;
    const excluded = new Set(occupied);
    // Once a receipt is uncertain, retries remain bound to the original backend.
    if (request.target) {
      const original = byId.get(request.target);
      const snapshot = servers.find(({ id }) => id === request.target)?.snapshot;
      if (!original || !snapshot || dispatchKey(original, snapshot) !== request.targetKey) continue;
    }
    while (true) {
      const available = servers.filter((server) => server.snapshot && isFresh(server.snapshot, 90_000)
        && (reserved.get(server.id) ?? 0) < experimentServerCapacity(server));
      const candidate = chooseExperimentServer(request, available, excluded);
      if (!candidate) break;
      const config = byId.get(candidate.id)!;
      excluded.add(config.id);
      const snapshot = candidate.snapshot!;
      if (!claimExperimentRequest(request.spec.id, config.id, dispatchKey(config, snapshot))) break;
      try {
        const receipt = await send(config, request.spec, snapshot);
        if (receipt.accepted === false) {
          settleExperimentRequest(request.spec.id, config.id, 'waiting', receipt.message, !!request.target);
          continue;
        }
        if (receipt.accepted !== true || receipt.id !== request.spec.id) throw new ExperimentConsoleError('The server returned an inconsistent receipt.');
        settleExperimentRequest(request.spec.id, config.id, 'submitted');
        reserved.set(config.id, (reserved.get(config.id) ?? 0) + 1);
        break;
      } catch (error) {
        const note = error instanceof ExperimentConsoleError ? error.message + ' Check the original server before retrying.'
          : 'No dispatch confirmation was received. Check the original server before retrying.';
        settleExperimentRequest(request.spec.id, config.id, 'review', note);
        occupied.add(config.id);
        break;
      }
    }
  }
}

const samplesInFlight = new Map<string, Promise<ExperimentServer>>();
const samplingStartedAt = new Map<string, number>();
let dispatching: Promise<void> | undefined;

function sampleServer(config: ExperimentServerConfig, source: PerfSampleSource = 'cold') {
  if (isServerSkipped(config.id)) return loadServer(config, false, source);
  const current = samplesInFlight.get(config.id);
  if (current) return current;
  samplingStartedAt.set(config.id, Date.now());
  const sample = loadServer(config, true, source).then((server) => {
    noteRefresh(service, server.snapshot?.connection === 'online' ? 'success' : 'failed', config.id);
    return server;
  }, (error) => { noteRefresh(service, 'failed', config.id); throw error; })
    .finally(() => samplesInFlight.delete(config.id));
  samplesInFlight.set(config.id, sample);
  return sample;
}

function dispatchPending() {
  if (dispatching) return dispatching;
  const requests = listExperimentRequests().filter(({ state }) => state === 'waiting' || state === 'submitting' || state === 'review');
  if (!requests.length) return Promise.resolve();
  const preferred = new Set(requests.flatMap(({ target, preference }) => target ? [target] : preference));
  const configs = experimentConsoleConfigs().filter((config) => !isServerSkipped(config.id) && preferred.has(config.id) && (config.type === 'legacy' || config.worker));
  if (!configs.length) return Promise.resolve();
  dispatching = (async () => {
    const servers = await Promise.all(configs.map((config) => {
      const saved = readCached(config);
      return saved?.connection === 'online' && isFresh(saved, 90_000) ? serverView(config, saved) : sampleServer(config);
    }));
    await routeRequests(configs, servers);
  })().finally(() => { dispatching = undefined; });
  return dispatching;
}

export async function refreshExperimentConsole(ids?: string[], source: PerfSampleSource = 'cold') {
  const configs = experimentConsoleConfigs().filter(({ id }) => !isServerSkipped(id) && (!ids || ids.includes(id)));
  const servers = await Promise.all(configs.map((config) => sampleServer(config, source)));
  if (configs.length) void dispatchPending().catch(() => undefined);
  return servers;
}

export function startExperimentBackground(onError?: () => void) {
  function check() {
    try {
      for (const policy of experimentRefreshControls(experimentConsoleConfigs())) {
        if (!policy.enabled || !policy.server || isServerSkipped(policy.server) || samplesInFlight.has(policy.server)) continue;
        const last = Math.max(policy.lastRun?.at ?? 0, samplingStartedAt.get(policy.server) ?? 0);
        if (Date.now() - last >= policy.seconds * 1000) void refreshExperimentConsole([policy.server], 'cold').catch(() => onError?.());
      }
    } catch { onError?.(); }
  }
  check();
  const timer = setInterval(check, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function experimentProjects() {
  const { repositories, sections } = cataloguedRepositories();
  return repositories.map((item) => ({
    repository: item.repository, title: item.name, sections: repositorySectionsFor(item, sections), panels: experimentProjectPanels(item.repository),
  })).sort((a, b) => a.title.localeCompare(b.title));
}

export function validateExperimentProject(repository: unknown, panel: unknown): ExperimentProject | null {
  if (repository === '' || repository === null || repository === undefined) {
    if (panel) throw new ExperimentConsoleError('Choose a repository for the panel.');
    return null;
  }
  if (typeof repository !== 'string') throw new ExperimentConsoleError('Choose a repository in Laboratory.');
  const found = experimentProjects().find((entry) => entry.repository.toLowerCase() === repository.toLowerCase());
  if (!found || (panel && !found.panels.some(({ id }) => id === panel))) throw new ExperimentConsoleError('Choose a registered repository and panel.');
  return { repository: found.repository, panel: typeof panel === 'string' && panel ? panel : null };
}

function decorate(server: ExperimentServer, requests: ExperimentRequest[]) {
  const current = server.snapshot;
  if (!current) return server;
  const local = experimentJobProjects(server.id);
  const assigned = new Map(requests.filter(({ target, state }) => target === server.id && state === 'submitted')
    .map((entry) => [entry.spec.id, entry]));
  const archives = server.type === 'legacy' ? current.archives : workerExperimentArchives(server.id).map((record) => {
    const latest = current.jobs.find(({ id, provider }) => id === record.id && provider === record.provider);
    return latest ? { ...record, status: latest.status, times: latest.times, phases: latest.phases } : record;
  });
  const archived = new Set(archives.filter((item) => item.archived).map(({ provider, id }) => provider + '/' + id));
  const withProject = <T extends ExperimentIdentity>(item: T): T => {
    const key = item.provider + '/' + item.id;
    const request = assigned.get(item.id);
    const project = local.has(key) ? local.get(key) ?? undefined : request?.project ?? item.project;
    return { ...item, project,
      title: request?.spec.title ?? jobTitle(item), taskType: request?.spec.taskType ?? jobTaskType(item),
      notes: request?.spec.notes || item.notes, parameters: request?.spec.parameters ?? item.parameters };
  };
  return { ...server, snapshot: { ...current, archives: archives.map(withProject), jobs: current.jobs.map((job) => withProject({
    ...job, archived: job.archived || archived.has(job.provider + '/' + job.id),
  })) } };
}

export async function readExperimentBoard(mode: RefreshMode = 'saved', serverId?: string): Promise<ExperimentBoard> {
  const configs = experimentConsoleConfigs();
  const skippedServers = readSkippedServerIds();
  const skippedSet = new Set(skippedServers);
  const firstActive = configs.find(({ id }) => !skippedSet.has(id))?.id;
  const selected = serverId ?? firstActive ?? configs[0]?.id;
  if (serverId && !configs.some(({ id }) => id === serverId)) throw new ExperimentConsoleError('Choose a registered server.');
  if (mode === 'manual') {
    const targets = serverId ? [serverId].filter((id) => !skippedSet.has(id)) : configs.map(({ id }) => id).filter((id) => !skippedSet.has(id));
    if (targets.length) await refreshExperimentConsole(targets, 'manual');
  }
  if (mode === 'active' && selected && !skippedSet.has(selected)) {
    const policy = experimentRefreshControls(configs.filter(({ id }) => id === selected))[0];
    const last = samplingStartedAt.get(selected) || policy.lastRun?.at || 0;
    if (policy.enabled && (samplesInFlight.has(selected) || Date.now() - last >= (policy.activeSeconds ?? activeSeconds) * 1000)) {
      await refreshExperimentConsole([selected], 'hot');
    }
  }
  const current = await Promise.all(configs.map((config) => loadServer(config, false)));
  const requests = listExperimentRequests();
  const settings = new Map(experimentRefreshControls(configs).map((policy) => [policy.server, {
    enabled: policy.enabled, seconds: policy.seconds, activeSeconds: policy.activeSeconds ?? activeSeconds, lastAttempt: policy.lastRun?.at ?? null,
  }]));
  const servers = current.map((server) => ({ ...decorate(server, requests), refresh: settings.get(server.id) }));
  const global = refreshControl(service);
  const recoveryPolicy = refreshControl('experiment-recovery-probe');
  const recoveryRuntime = recoveryProbeRuntimeStatus();
  const { groups, groupMembership } = readExperimentGroups();
  const ids = groups.flatMap(({ conversationId }) => conversationId ? [conversationId] : []);
  const savedConversations = new Map(codexExperimentConversations(ids).map((item) => [item.id, item]));
  const missingTitles = ids.some((id) => !savedConversations.has(id));
  const localTitles = missingTitles ? readTaskIndex().titles : null;
  const antigravityTitles = missingTitles ? readAntigravityIndex().titles : null;
  const board: ExperimentBoard = { configured: servers.length > 0, servers, skippedServers, requests, projects: experimentProjects(),
    recoveryProbe: {
      enabled: recoveryPolicy.enabled,
      seconds: recoveryPolicy.seconds,
      lastRun: recoveryPolicy.lastRun,
      watcherActive: recoveryRuntime.watcherActive,
      nextCheckAt: recoveryRuntime.nextCheckAt,
    },
    taskTypes: experimentTaskTypes(servers), snapshot: servers[0]?.snapshot ?? null, serverOrder: configuredDispatchOrder(),
    passwordStorage: experimentPasswordSupported, openSshIdentities: localExperimentIdentities(),
    groups: groups.map((group) => {
      const id = group.conversationId ?? '';
      const saved = savedConversations.get(id);
      const provider: AgentProvider | undefined = saved?.provider ?? (antigravityTitles?.has(id) ? 'antigravity' : id ? 'codex' : undefined);
      const rawTitle = saved?.title ?? antigravityTitles?.get(id)?.title ?? localTitles?.get(id)?.title ?? '';
      return { ...group, conversationTitle: safeThreadTitle(rawTitle) || undefined, conversationProvider: provider };
    }), groupMembership,
    refresh: settings.get(selected) ?? { enabled: global.enabled, seconds: global.seconds, activeSeconds, lastAttempt: global.lastRun?.at ?? null } };
  board.codexReferences = await experimentCodexReferences([...experimentRecords(board, 'queue'), ...experimentRecords(board, 'archive')]);
  return board;
}

function groupId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new ExperimentConsoleError('Choose an experiment group.');
  return value;
}

function groupText(value: unknown, maximum: number, error: string, optional = false) {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string' || value.trim().length > maximum || (!optional && !value.trim())) throw new ExperimentConsoleError(error);
  return value.trim();
}

function conversationId(value: unknown) {
  if (value == null || value === '') return null;
  const id = parseAgentConversationId(value);
  if (!id) throw new ExperimentConsoleError('Choose an Agent Activity conversation or paste a Codex / Antigravity chat link.');
  return id;
}

async function organizationRecords(record: unknown, batch: unknown) {
  if (record === undefined && batch === undefined) return [];
  const board = await readExperimentBoard();
  const records = [...experimentRecords(board, 'queue'), ...experimentRecords(board, 'archive')];
  const members = typeof batch === 'string' && record === undefined
    ? groupExperimentRecords(board, records).find(({ key }) => key === batch)?.records ?? []
    : records.filter(({ key }) => key === record && batch === undefined);
  if (!members.length) throw new ExperimentConsoleError('Refresh Dispatch and choose an available record or group.');
  return [...new Set(members.map(({ key }) => key))];
}

export async function organizeExperiments(data: Record<string, unknown>) {
  const members = await organizationRecords(data.record, data.batch);
  if (data.action === 'assign-group') {
    const id = data.groupId === '' ? null : groupId(data.groupId);
    if (!members.length || !assignExperimentGroup(id, members)) throw new ExperimentConsoleError('Choose a record and an available experiment group.');
    return { id };
  }
  const id = saveExperimentGroup({
    title: groupText(data.title, 100, 'Enter a group name of up to 100 characters.'),
    purpose: groupText(data.purpose, 1500, 'Use at most 1,500 characters for the experiment purpose.', true),
    conversationId: conversationId(data.conversation),
  }, members, data.groupId === undefined ? undefined : groupId(data.groupId));
  if (!id) throw new ExperimentConsoleError('The experiment group could not be found.');
  return { id };
}

function refreshSoon() {
  const previous = dispatching;
  void (previous ? previous.catch(() => undefined).then(dispatchPending) : dispatchPending()).catch(() => undefined);
}

export function validateExperimentSubmission(data: Record<string, unknown>) {
  const configs = experimentConsoleConfigs();
  try { return parseExperimentTask(data, experimentTaskTypes(configs.map((config) => serverView(config, readCached(config))))); }
  catch (error) { throw new ExperimentConsoleError(error instanceof Error ? error.message : 'Invalid experiment task.'); }
}

function preferredServers(value: unknown, defaultToFirst = false) {
  const ids = experimentConsoleConfigs().map(({ id }) => id);
  const selected = value === undefined ? defaultToFirst ? configuredDispatchOrder() ?? ids.slice(0, 1) : [] : value;
  if (!Array.isArray(selected) || !selected.every((id) => typeof id === 'string' && ids.includes(id))
    || new Set(selected).size !== selected.length) throw new ExperimentConsoleError('Choose distinct registered servers in preference order.');
  return selected as string[];
}

export function submitExperiment(spec: ExperimentSubmission, preference: unknown, project: ExperimentProject | null, grouping?: unknown) {
  const selected = preferredServers(preference, spec.taskType === smacTaskType);
  const id = grouping === undefined || grouping === '' ? null : groupId(grouping);
  if (id && !readExperimentGroups().groups.some((group) => group.id === id)) throw new ExperimentConsoleError('Choose an available experiment group.');
  const request = saveExperimentRequest(spec, selected, project, id);
  if (!request) throw new ExperimentConsoleError('This request ID already belongs to a different experiment.');
  if (request.state === 'waiting') refreshSoon();
  return { id: spec.id, status: request.state, target: request.target };
}

export function dispatchPlannedExperiment(id: string, preference: unknown) {
  const selected = preferredServers(preference);
  if (!selected.length) throw new ExperimentConsoleError('Choose at least one dispatch server.');
  if (!queuePlannedExperiment(id, selected)) throw new ExperimentConsoleError('This task is no longer planned. Refresh its status.');
  refreshSoon();
  return { id };
}

export function changeDispatchRequest(id: string, action: 'cancel-request' | 'retry-request') {
  const retry = action === 'retry-request';
  if (retry) {
    const request = listExperimentRequests().find((item) => item.spec.id === id && item.state === 'review');
    const target = request?.target && experimentConsoleConfigs().find((item) => item.id === request.target);
    const snapshot = target ? readCached(target) : null;
    if (!request || !target || !snapshot || request.targetKey !== dispatchKey(target, snapshot)) {
      throw new ExperimentConsoleError('The original backend configuration is required for this retry.');
    }
  }
  if (!changePendingExperiment(id, retry ? 'review' : 'waiting', retry ? 'waiting' : 'cancelled')
    && (retry || !changePendingExperiment(id, 'planned', 'cancelled'))) {
    throw new ExperimentConsoleError('The dispatch request changed. Refresh its status.');
  }
  if (retry) refreshSoon();
  return { id };
}

export function controlExperiment(action: 'pause_dispatch' | 'resume_dispatch' | 'cancel_queued', id?: string, serverId?: string) {
  const config = configured(serverId);
  if (isServerSkipped(config.id)) throw new ExperimentConsoleError(`服务器 ${config.label} 已在 Web 端勾选屏蔽，请先恢复监控后再操作。`);
  if (config.type !== 'legacy') throw new ExperimentConsoleError('This server accepts jobs through the ranked dispatch queue.');
  return legacy<{ ok: true }>(config, 'control', { action, id });
}

export async function archiveExperiment(id: string, provider: string, serverId?: string) {
  const config = configured(serverId);
  if (config.type === 'legacy') {
    const saved = readCached(config);
    const result = await legacy<{ id: string }>(config, 'archive', {
      id, provider, failedAt: saved?.connection === 'offline' ? Date.now() : null,
    });
    storeRefreshSnapshot(service, cacheKey(config), await legacy<ExperimentSnapshot>(config, 'status'));
    return result;
  }
  const snapshot = readCached(config);
  const job = snapshot?.jobs.find((item) => item.id === id && item.provider === provider);
  if (!job) throw new ExperimentConsoleError('The experiment record could not be found.');
  archiveWorkerExperiment(config.id, job);
  return { id };
}

export async function restoreExperiment(id: string, serverId?: string) {
  const config = configured(serverId);
  if (config.type === 'legacy') {
    const result = await legacy<{ id: string }>(config, 'restore', { id });
    storeRefreshSnapshot(service, cacheKey(config), await legacy<ExperimentSnapshot>(config, 'status'));
    return result;
  }
  const record = workerExperimentArchives(config.id).find((item) => item.recordId === id);
  if (!record) throw new ExperimentConsoleError('The archive record could not be found.');
  restoreWorkerExperiment(config.id, record);
  return { id: record.id };
}

const SYNCABLE_RECOVERY_BATCHES = new Set([
  'v29_ab_no_engage_full19',
  'v28_scheme2_pk',
  'v27_v23r_anneal_tail',
  'v26_baselines_fair_parity',
  'v25_dyim_targeted_scale',
  'v24_dyim_extra3seeds',
  'v23_underbudget_resume_3x',
  'v23_underbudget_scratch_3x',
  'v22_codebook_cap_and_gate',
  'v21_locked_pk',
  'v20_gentle_anneal',
  'v19_fixed_capacity',
  'v18_codebook_ops_ablation',
  'v17_custom_formations',
  'v16_pymarl_baselines',
  'v15_anneal_eval',
  'v14_dyim_v3',
]);

/**
 * Full post-recovery wakeup whenever a fault-excluded server passes Layer 1 + Layer 2:
 * 1. Refreshes Experiment Console snapshots & pending dispatch routing
 * 2. Probes live GPU/CPU telemetry so performance history charts immediately resume
 * 3. Triggers non-blocking sync of active + fallback distributed experiment batches
 */
export async function handleRestoredServers(ids: string[], source: PerfSampleSource = 'cold') {
  if (!ids.length) return;
  await refreshExperimentConsole(ids, source).catch(() => undefined);
  await Promise.allSettled(
    ids
      .filter((id): id is 'gpu' | 'cpu' => id === 'gpu' || id === 'cpu')
      .map((srv) => probeServerLiveTelemetry(srv, undefined, source)),
  );
  try {
    const policy = readV15DispatchPolicy();
    const batches = [policy.active_batch, ...(policy.fallback_batches ?? [])]
      .filter((b): b is NonNullable<typeof b> => Boolean(b && SYNCABLE_RECOVERY_BATCHES.has(b)));
    for (const batch of [...new Set(batches)]) {
      void syncCpuBatchFromServer(batch as Parameters<typeof syncCpuBatchFromServer>[0]).catch(() => undefined);
    }
  } catch {
    // Non-blocking distributed batch sync after recovery
  }
}

export async function probeServerRecovery(serverId: string) {
  const config = configured(serverId);
  const report = await runTwoLayerRecoveryProbe(config.id, { trigger: 'manual', config });
  if (report.restored) {
    await handleRestoredServers([config.id], 'manual');
  }
  return report;
}

export async function probeAllExcludedServersRecovery() {
  return probeExcludedServersScheduled({
    trigger: 'manual',
    onRestored: (ids) => handleRestoredServers(ids, 'manual'),
  });
}

export async function linkExperiment(serverId: string, provider: string, id: string, project: ExperimentProject | null) {
  const config = configured(serverId);
  const { snapshot } = await loadServer(config, false);
  const found = snapshot?.jobs.some((job) => job.id === id && job.provider === provider)
    || snapshot?.archives.some((entry) => entry.id === id && entry.provider === provider)
    || (config.type === 'ssh' && workerExperimentArchives(serverId).some((entry) => entry.id === id && entry.provider === provider));
  if (!found) throw new ExperimentConsoleError('The experiment record could not be found.');
  setExperimentJobProject(serverId, provider, id, project);
  return { id };
}
