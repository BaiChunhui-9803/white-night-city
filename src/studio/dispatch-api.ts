import type { APIContext, APIRoute } from 'astro';
import { attendancePeriods, type AttendancePeriod } from '../data/attendance';
import { addCalendarDays, portalDay, validDay, type Dates } from '../data/dispatch';
import type { BiweeklyPeriod } from '../data/biweekly';
import type { DirectionReport } from '../data/dispatch-directions';
import { AttendanceError, readAttendance, readAttendanceRange } from './dispatch-attendance';
import { assignDirection, removePeriodDirection, readAgenda, categorizeTask, changeAgenda, codexStats, codexWorkTurns, currentMonth, dateRange, DispatchInputError, saveDirection, setAgenda, trainingStats } from './dispatch-db';
import { syncDispatchCodex } from './dispatch-codex';
import { readGitActivity } from './dispatch-git';
import { readGitHubCalendar, savedGitHubCalendar } from './github-contributions';
import { readTrainingDetail, syncXunji, trainingConnected } from './dispatch-xunji';
import { buildWorkReport } from './dispatch-work';
import { readConversationQA } from './dispatch-qa';
import { agencyControls, saveRefreshControl } from './refresh-control';
import { moveBiweeklyBoundary, readBiweeklySchedule, readDirectionHistory, readDispatchPeriods, reuseDirections } from './dispatch-periods';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

function errorResponse(error: unknown) {
  if (error instanceof DispatchInputError || error instanceof SyntaxError) return json({ error: error.message }, 400);
  return json({ error: 'Dispatch could not complete this request.' }, 500);
}

async function workReport(dates: Dates, refresh = false) {
  const today = portalDay();
  if (dates.from > today) return buildWorkReport(dates, [], []);
  const attendance = await readAttendanceRange({ from: addCalendarDays(dates.from, -1), to: dates.to < today ? dates.to : today }, refresh);
  return buildWorkReport(dates, attendance, codexWorkTurns(dates));
}

async function directionReport(period: BiweeklyPeriod): Promise<DirectionReport> {
  const dates = { from: period.from, to: period.to };
  const { tasks, directions, palette } = codexStats(dates, period.id);
  const report = { dates, period, tasks, directions, palette };
  if (!tasks.length) return { ...report, shares: {}, basis: 'count' };
  try {
    const work = await workReport(dates);
    const scores = tasks.map(({ id }) => [id, work.conversationShares[id] ?? 0] as const);
    const total = scores.reduce((sum, [, score]) => sum + score, 0);
    if (total > 0) return { ...report,
      shares: Object.fromEntries(scores.map(([id, score]) => [id, score / total])), basis: 'weighted' };
  } catch (error) { if (!(error instanceof AttendanceError)) throw error; }
  const metrics = (['milliseconds', 'exchanges', 'tokens'] as const).map((key) => ({
    key, total: tasks.reduce((sum, task) => sum + task[key], 0),
  })).filter(({ total }) => total > 0);
  const shares = Object.fromEntries(tasks.map((task) => [task.id, metrics.length
    ? metrics.reduce((sum, { key, total }) => sum + task[key] / total, 0) / metrics.length : 1 / tasks.length]));
  return { ...report, shares, basis: metrics.length ? 'activity' : 'count' };
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Dispatch data is available on the local preview.' }, 403);
  if (context.url.searchParams.get('view') === 'attendance') {
    const query = context.url.searchParams;
    const period = query.get('period') ?? 'day';
    if (!Object.hasOwn(attendancePeriods, period)) return json({ error: 'Choose day, week, or month.' }, 400);
    try {
      return json(await readAttendance(period as AttendancePeriod, query.get('date') ?? portalDay(), query.get('refresh') === '1'));
    } catch (error) {
      return error instanceof AttendanceError ? json({ error: error.message }, error.status) : errorResponse(error);
    }
  }
  if (context.url.searchParams.get('view') === 'git') {
    try { return json(await readGitActivity()); }
    catch { return json({ error: 'The local Git repository could not be read.' }, 500); }
  }
  if (context.url.searchParams.get('view') === 'github-contributions') {
    try {
      const calendar = context.url.searchParams.get('refresh') === '1' ? await readGitHubCalendar(true) : savedGitHubCalendar();
      return calendar ? json(calendar) : json({ error: 'GitHub contributions are waiting for the first check.' }, 503);
    }
    catch { return json({ error: 'GitHub contributions are unavailable.' }, 502); }
  }
  try {
    const query = context.url.searchParams;
    const view = query.get('view');
    if (view === 'agency') return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
    if (view === 'biweekly') return json(readBiweeklySchedule(query.get('period')));
    if (view === 'direction-history') return json(readDirectionHistory(query.get('period')));
    const isActivity = view === null || view === 'activity';
    const requestedPeriod = isActivity ? query.get('period') : null;
    const from = query.get('from');
    const { currentPeriod, selectedPeriod } = readDispatchPeriods(requestedPeriod, isActivity && from && validDay(from) ? from : undefined);
    if (view === 'directions') return json(await directionReport(currentPeriod));
    if (view === 'task-qa') {
      return json(await readConversationQA(query.get('task'), currentPeriod, query.get('offset')));
    }
    const dates = requestedPeriod === null ? dateRange(from ?? currentPeriod.from, query.get('to') ?? currentPeriod.to)
      : { from: selectedPeriod.from, to: selectedPeriod.to };
    if (view === 'work-analysis') {
      return json(await workReport(dates, query.get('refresh') === '1'));
    }
    const month = context.url.searchParams.get('month') ?? currentMonth();
    if (!validDay(month + '-01')) throw new DispatchInputError('Choose a valid calendar month.');
    const agenda = readAgenda(context.url.searchParams.get('view') === 'agenda' ? undefined : month);
    return json({ dates, currentPeriod, selectedPeriod, today: portalDay(), ...codexStats(dates, currentPeriod.id),
      ...agenda, training: trainingStats(dates, trainingConnected()) });
  } catch (error) { return error instanceof AttendanceError ? json({ error: error.message }, error.status) : errorResponse(error); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Dispatch board for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 16000) return json({ error: 'The request is too large.' }, 413);
  try {
    const data = await request.json() as Record<string, unknown> | null;
    switch (data?.action) {
      case 'sync-codex': {
        const dates = data.from === undefined && data.to === undefined
          ? readDispatchPeriods(data.period).selectedPeriod : dateRange(data.from, data.to);
        return json(await syncDispatchCodex(dates, data.automatic === true));
      }
      case 'sync-training': return json(await syncXunji(dateRange(data.from, data.to), data.today === true, undefined, data.today === true));
      case 'refresh-setting':
        if (!saveRefreshControl(String(data.service), data.enabled, data.seconds, data.migrate === true, data.server, data.activeSeconds)) {
          throw new DispatchInputError('Choose a service and a listed refresh interval.');
        }
        return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
      case 'training-detail': return json(await readTrainingDetail(data.day));
      case 'category': categorizeTask(String(data.id), String(data.category)); break;
      case 'save-direction': return json(saveDirection(data));
      case 'delete-direction': removePeriodDirection(String(data.id), data.period); break;
      case 'reuse-directions': return json(reuseDirections(data.source, data.ids, data.period));
      case 'move-biweekly-boundary': moveBiweeklyBoundary(data.boundary, data.day, data.expected); break;
      case 'assign-direction': assignDirection(String(data.task), data.direction); break;
      case 'save-agenda': setAgenda(data); break;
      case 'toggle-agenda': changeAgenda(data.id, 'toggle'); break;
      case 'archive-agenda': changeAgenda(data.id, 'archive'); break;
      default: return json({ error: 'Unknown action.' }, 400);
    }
    return json({ saved: true });
  } catch (error) { return errorResponse(error); }
};
