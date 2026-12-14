import type { APIContext, APIRoute } from 'astro';
import {
  archiveExperiment, changeDispatchRequest, controlExperiment, dispatchPlannedExperiment, ExperimentConsoleError,
  handleRestoredServers, linkExperiment, organizeExperiments, probeAllExcludedServersRecovery, probeServerRecovery,
  readExperimentBoard, restoreExperiment, submitExperiment, validateExperimentProject, validateExperimentSubmission,
} from './experiment-console';
import {
  cancelGpuRelayJob,
  dispatchGlobalManualBatch,
  dispatchV15ManualBatch,
  launchGlobalAutoScheduler,
  launchV15AutoScheduler,
  normalizeDistributedBatchId,
  probeServerLiveTelemetry,
  readDistributedBoard,
  releaseGpuHold,
  repairBlockedBatch,
  reportDistributedArm,
  requestGpuHold,
  retryBlockedArm,
  saveAndPushGlobalDispatchPolicy,
  saveDistributedConfig,
  stageGpuRelayJob,
  stopLocalSession,
  syncCpuBatchFromServer,
  syncGpuHold,
} from './experiment-distributed-store';
import { readServerPerfHistory } from './experiment-perf-store';
import { experimentServerId } from './experiment-console-config';
import { isServerSkipped, readServerFilter, readSkippedServerIds, saveSkippedServerIds, setServerSkipped } from './experiment-server-filter';
import { ensureRecoveryProbeWatcher } from './experiment-recovery-probe';
import { refreshControl, saveRefreshControl } from './refresh-control';
import { codexExperimentConversations } from './dispatch-db';
import { registeredServerPassword, saveRegisteredServer, setDispatchOrder } from './experiment-server-management';

export const prerender = false;

function local({ url, clientAddress, request }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

function failure(error: unknown) {
  if (error instanceof ExperimentConsoleError) return json({ error: error.message }, 400);
  if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request.' }, 400);
  if (error instanceof Error && error.message) return json({ error: error.message }, 400);
  return json({ error: 'The experiment console could not complete the request.' }, 502);
}

function identifier(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ExperimentConsoleError('Choose an available experiment record.');
  return value;
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local Experiment Console.' }, 403);
  ensureRecoveryProbeWatcher({ onRestored: (ids) => handleRestoredServers(ids, 'cold') });
  try {
    const view = context.url.searchParams.get('view');
    if (view === 'conversations') return json(codexExperimentConversations());
    if (view === 'distributed') {
      return json(readDistributedBoard(context.url.searchParams.get('batch')));
    }
    if (view === 'v15-telemetry') {
      const srvRaw = context.url.searchParams.get('server');
      const defaultSrv: 'gpu' | 'cpu' | 'local' = !isServerSkipped('gpu') ? 'gpu' : !isServerSkipped('cpu') ? 'cpu' : 'local';
      const srv = srvRaw === 'local' ? 'local' : srvRaw === 'cpu' ? 'cpu' : srvRaw === 'gpu' ? 'gpu' : defaultSrv;
      const srcRaw = context.url.searchParams.get('source');
      const source = srcRaw === 'manual' ? 'manual' : srcRaw === 'cold' ? 'cold' : 'hot';
      const hours = Number(context.url.searchParams.get('hours') ?? 12);
      return json({ ok: true, ...(await probeServerLiveTelemetry(srv, undefined, source, hours)) });
    }
    if (view === 'server-filter') {
      return json({ ok: true, ...readServerFilter() });
    }
    if (view === 'perf-history') {
      const srvRaw = context.url.searchParams.get('server');
      const srv = srvRaw === 'local' ? 'local' : srvRaw === 'cpu' ? 'cpu' : 'gpu';
      const hours = Number(context.url.searchParams.get('hours') ?? 12);
      return json({ ok: true, perf_history: readServerPerfHistory(srv, hours) });
    }
    return json(await readExperimentBoard());
  }
  catch (error) { return failure(error); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Experiment Console.' }, 403);
  }
  if (Number(request.headers.get('content-length')) > 65536) return json({ error: 'The request is too large.' }, 413);
  try {
    const body = await request.text();
    if (body.length > 65536) return json({ error: 'The request is too large.' }, 413);
    const data = JSON.parse(body) as Record<string, unknown> | null;
    const action = typeof data?.action === 'string' ? data.action : '';
    const isDistributedAction = action.startsWith('gpu-') || action.startsWith('distributed-') || action.startsWith('v15-') || action.startsWith('global-') || action.startsWith('local-');
    if (!isDistributedAction && body.length > 8000) return json({ error: 'The request is too large.' }, 413);

    if (action === 'probe-recovery') {
      ensureRecoveryProbeWatcher({ onRestored: (ids) => handleRestoredServers(ids, 'cold') });
      const targetId = identifier(data?.server, experimentServerId);
      const report = await probeServerRecovery(targetId);
      return json({
        ok: true,
        report,
        skippedServers: readSkippedServerIds(),
        board: await readExperimentBoard('saved'),
      });
    }
    if (action === 'probe-recovery-all') {
      ensureRecoveryProbeWatcher({ onRestored: (ids) => handleRestoredServers(ids, 'cold') });
      const result = await probeAllExcludedServersRecovery();
      return json({
        ok: true,
        ...result,
        skippedServers: readSkippedServerIds(),
        board: await readExperimentBoard('saved'),
      });
    }
    if (action === 'recovery-probe-config') {
      const current = refreshControl('experiment-recovery-probe');
      const nextEnabled = typeof data?.enabled === 'boolean' ? data.enabled : current.enabled;
      const nextSeconds = data?.seconds !== undefined ? Number(data.seconds) : current.seconds;
      if (!saveRefreshControl('experiment-recovery-probe', nextEnabled, nextSeconds)) {
        throw new ExperimentConsoleError('无效的自动恢复检测频率（支持 5 min ~ 24 h）。');
      }
      ensureRecoveryProbeWatcher({ onRestored: (ids) => handleRestoredServers(ids, 'cold') });
      const board = await readExperimentBoard('saved');
      return json({
        ok: true,
        recoveryProbe: board.recoveryProbe,
        skippedServers: readSkippedServerIds(),
        board,
      });
    }
    if (action === 'server-filter') {
      const state = Array.isArray(data?.skippedServers)
        ? saveSkippedServerIds(data.skippedServers)
        : setServerSkipped(
            identifier(data?.server, experimentServerId),
            data?.enabled !== undefined ? !Boolean(data.enabled) : Boolean(data?.skipped),
            typeof data?.reason === 'string' ? data.reason : undefined,
            'manual',
          );
      return json({ ok: true, ...state, board: await readExperimentBoard('saved') });
    }
    if (action === 'gpu-relay-stage') {
      const res = await stageGpuRelayJob(data ?? {});
      const tele = await probeServerLiveTelemetry('gpu', undefined, 'manual').catch(() => null);
      return json({
        ...res,
        ...(tele ? { telemetry: tele.telemetry, policy: tele.policy, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
      });
    }
    if (action === 'gpu-relay-cancel') {
      const res = await cancelGpuRelayJob(data ?? {});
      const tele = await probeServerLiveTelemetry('gpu', undefined, 'manual').catch(() => null);
      return json({
        ...res,
        ...(tele ? { telemetry: tele.telemetry, policy: tele.policy, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
      });
    }
    if (action === 'gpu-hold') {
      const hold = requestGpuHold(data ?? {});
      const batch = typeof data?.batch_id === 'string' ? data.batch_id : undefined;
      return json({ ok: true, hold, distributed: readDistributedBoard(batch) });
    }
    if (action === 'gpu-release') {
      const hold = releaseGpuHold(data?.server_id, data?.gpu_index);
      const batch = typeof data?.batch_id === 'string' ? data.batch_id : undefined;
      return json({ ok: true, hold, distributed: readDistributedBoard(batch) });
    }
    if (action === 'gpu-hold-sync') {
      const hold = syncGpuHold(data ?? {});
      const batch = typeof data?.batch_id === 'string' ? data.batch_id : undefined;
      return json({ ok: true, hold, distributed: readDistributedBoard(batch) });
    }
    if (action === 'distributed-report') {
      const res = reportDistributedArm(data ?? {});
      return json(res);
    }
    if (action === 'distributed-retry') {
      const res = retryBlockedArm(data?.batch_id, data?.arm_key);
      const batch = typeof data?.batch_id === 'string' ? data.batch_id : undefined;
      return json({ ...res, distributed: readDistributedBoard(batch) });
    }
    if (action === 'distributed-config') {
      const cfg = saveDistributedConfig(data ?? {});
      return json({ ok: true, config: cfg, distributed: readDistributedBoard(cfg.batch_id) });
    }
    if (action === 'distributed-sync-cpu') {
      const targetBatch = normalizeDistributedBatchId(data?.batch_id ?? 'v15_anneal_eval');
      const syncBatch = targetBatch === 'v29_ab_no_engage_full19'
        ? 'v29_ab_no_engage_full19'
        : targetBatch === 'v28_scheme2_pk'
        ? 'v28_scheme2_pk'
        : targetBatch === 'v27_v23r_anneal_tail'
        ? 'v27_v23r_anneal_tail'
        : targetBatch === 'v26_baselines_fair_parity'
        ? 'v26_baselines_fair_parity'
        : targetBatch === 'v25_dyim_targeted_scale'
        ? 'v25_dyim_targeted_scale'
        : targetBatch === 'v24_dyim_extra3seeds'
        ? 'v24_dyim_extra3seeds'
        : targetBatch === 'v23_underbudget_resume_3x'
        ? 'v23_underbudget_resume_3x'
        : targetBatch === 'v23_underbudget_scratch_3x'
        ? 'v23_underbudget_scratch_3x'
        : targetBatch === 'v22_codebook_cap_and_gate'
        ? 'v22_codebook_cap_and_gate'
        : targetBatch === 'v21_locked_pk'
        ? 'v21_locked_pk'
        : targetBatch === 'v20_gentle_anneal'
          ? 'v20_gentle_anneal'
          : targetBatch === 'v19_fixed_capacity'
            ? 'v19_fixed_capacity'
            : targetBatch === 'v18_codebook_ops_ablation'
              ? 'v18_codebook_ops_ablation'
              : targetBatch === 'v17_custom_formations'
        ? 'v17_custom_formations'
        : targetBatch === 'v16_pymarl_baselines'
        ? 'v16_pymarl_baselines'
        : targetBatch === 'v15_anneal_eval'
          ? 'v15_anneal_eval'
          : targetBatch === 'v14_dyim_v3'
            ? 'v14_dyim_v3'
            : targetBatch === 'v12_dyim_v2' ? 'v12_dyim_v2' : 'v13_dyim_scale';
      const synced = await syncCpuBatchFromServer(syncBatch);
      return json({ ...synced, batch_id: syncBatch, distributed: readDistributedBoard(syncBatch) });
    }
    if (action === 'distributed-repair-blocked') {
      const targetBatch = normalizeDistributedBatchId(data?.batch_id ?? 'v14_dyim_v3');
      const repair = await repairBlockedBatch(targetBatch);
      return json({ ...repair, distributed: readDistributedBoard(targetBatch) });
    }
    if (action === 'global-auto-policy' || action === 'v15-policy-save') {
      const saved = await saveAndPushGlobalDispatchPolicy(data ?? {});
      const targetBatch = normalizeDistributedBatchId(data?.batch_id ?? 'v16_pymarl_baselines');
      const srv = data?.server === 'cpu' ? 'cpu' : 'gpu';
      let autoSession: { session: string; already_running: boolean } | null = null;
      if (data?.ensure_auto_running === true && saved.policy.mode !== 'paused') {
        autoSession = await launchGlobalAutoScheduler(
          targetBatch,
          saved.policy.max_total_gpu_workers + saved.policy.max_cpu_workers,
          srv,
        );
      }
      const tele = await probeServerLiveTelemetry(srv, saved.policy, 'manual').catch(() => null);
      return json({
        ...saved,
        ...(autoSession ? { auto_session: autoSession } : {}),
        ...(tele ? { telemetry: tele.telemetry, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
        distributed: readDistributedBoard(targetBatch),
      });
    }
    if (action === 'v15-launch-auto') {
      const res = await launchV15AutoScheduler(data?.workers);
      const tele = await probeServerLiveTelemetry('gpu', undefined, 'manual').catch(() => null);
      return json({
        ...res,
        ...(tele ? { telemetry: tele.telemetry, policy: tele.policy, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
      });
    }
    if (action === 'local-stop-session') {
      const stopped = await stopLocalSession(data?.session);
      const tele = await probeServerLiveTelemetry('local', undefined, 'manual').catch(() => null);
      return json({
        ...stopped,
        ...(tele ? { telemetry: tele.telemetry, policy: tele.policy, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
      });
    }
    if (action === 'global-manual-dispatch' || action === 'v15-manual-dispatch') {
      const res = action === 'global-manual-dispatch'
        ? await dispatchGlobalManualBatch(data ?? {})
        : await dispatchV15ManualBatch(data ?? {});
      const dispBatch = normalizeDistributedBatchId(data?.batch_id ?? 'v15_anneal_eval');
      const isLocalDispatch = 'server' in res && res.server === 'local';
      const syncBatch = !isLocalDispatch && (
        dispBatch === 'v29_ab_no_engage_full19'
        || dispBatch === 'v28_scheme2_pk'
        || dispBatch === 'v27_v23r_anneal_tail'
        || dispBatch === 'v26_baselines_fair_parity'
        || dispBatch === 'v25_dyim_targeted_scale'
        || dispBatch === 'v24_dyim_extra3seeds'
        || dispBatch === 'v23_underbudget_resume_3x'
        || dispBatch === 'v23_underbudget_scratch_3x'
        || dispBatch === 'v22_codebook_cap_and_gate'
        || dispBatch === 'v21_locked_pk'
        || dispBatch === 'v20_gentle_anneal'
        || dispBatch === 'v19_fixed_capacity'
        || dispBatch === 'v18_codebook_ops_ablation'
        || dispBatch === 'v17_custom_formations'
        || dispBatch === 'v16_pymarl_baselines'
        || dispBatch === 'v15_anneal_eval'
        || dispBatch === 'v14_dyim_v3'
      )
        ? dispBatch
        : null;
      const srv: 'gpu' | 'cpu' | 'local' = isLocalDispatch || data?.server === 'local'
        ? 'local'
        : data?.server === 'cpu' ? 'cpu' : 'gpu';
      const [tele] = await Promise.all([
        probeServerLiveTelemetry(srv, undefined, 'manual').catch(() => null),
        syncBatch ? syncCpuBatchFromServer(syncBatch).catch(() => null) : Promise.resolve(null),
      ]);
      return json({
        ...res,
        ...(tele ? { telemetry: tele.telemetry, policy: tele.policy, recent_decisions: tele.recent_decisions, perf_history: tele.perf_history } : {}),
        distributed: readDistributedBoard(dispBatch),
      });
    }

    const server = data?.server === undefined ? undefined : identifier(data.server, experimentServerId);
    const job = () => identifier(data?.id, /^[A-Za-z0-9_.-]{1,128}$/);
    const provider = () => identifier(data?.provider, /^[A-Za-z0-9_.-]{1,80}$/);
    const project = () => validateExperimentProject(data?.repository, data?.panel);
    const taskId = () => identifier(data?.id, /^wnc_[a-f0-9]{32}$/);
    switch (action) {
      case 'refresh': return json(await readExperimentBoard('manual', server));
      case 'refresh-active': return json(await readExperimentBoard('active', server));
      case 'save-server': return json(await saveRegisteredServer(data!));
      case 'reveal-password': return json(await registeredServerPassword(identifier(data!.server, experimentServerId)));
      case 'dispatch-order': return json(setDispatchOrder(data!.preference));
      case 'submit': return json(submitExperiment(validateExperimentSubmission(data!), data!.preference, project(), data!.groupId));
      case 'save-group':
      case 'assign-group': return json(await organizeExperiments(data!));
      case 'dispatch-planned': return json(dispatchPlannedExperiment(taskId(), data!.preference));
      case 'pause': return json(await controlExperiment('pause_dispatch', undefined, server));
      case 'resume': return json(await controlExperiment('resume_dispatch', undefined, server));
      case 'cancel': return json(await controlExperiment('cancel_queued', identifier(data!.id, /^[A-Za-z0-9_]{1,64}$/), server));
      case 'cancel-request':
      case 'retry-request': return json(changeDispatchRequest(taskId(), action));
      case 'archive': return json(await archiveExperiment(job(), provider(), server));
      case 'restore': return json(await restoreExperiment(identifier(data!.id, /^[a-f0-9]{32}$/), server));
      case 'link': return json(await linkExperiment(identifier(data!.server, experimentServerId), provider(), job(), project()));
      default: return json({ error: 'Unknown experiment action.' }, 400);
    }
  } catch (error) { return failure(error); }
};
