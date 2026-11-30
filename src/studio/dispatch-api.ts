import type { APIContext, APIRoute } from 'astro';
import { parseAgentFilter, type AgentFilter } from '../data/agents';
import { attendancePeriods, type AttendancePeriod } from '../data/attendance';
import { addCalendarDays, portalDay, validDay, type Dates } from '../data/dispatch';
import type { BiweeklyPeriod } from '../data/biweekly';
import { directionWeights, type DirectionReport } from '../data/dispatch-directions';
import { AttendanceError, readAttendance, readAttendanceRange } from './dispatch-attendance';
import { assignDirection, removePeriodDirection, readAgenda, categorizeTask, changeAgenda, codexStats, codexWorkTurns, currentMonth, dateRange, DispatchInputError, saveDirection, setAgenda, trainingStats } from './dispatch-db';
import { syncDispatchAntigravity } from './dispatch-antigravity';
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

async function workReport(dates: Dates, refresh = false, agent: AgentFilter = 'all') {
  const today = portalDay();
  if (dates.from > today) return buildWorkReport(dates, [], []);
  const attendance = await readAttendanceRange({ from: addCalendarDays(dates.from, -1), to: dates.to < today ? dates.to : today }, refresh);
  return buildWorkReport(dates, attendance, codexWorkTurns(dates, agent));
}

async function directionReport(period: BiweeklyPeriod, agent: AgentFilter = 'all'): Promise<DirectionReport> {
  const dates = { from: period.from, to: period.to };
  const { tasks, directions, palette } = codexStats(dates, period.id, agent);
  const report = { dates, period, tasks, directions, palette };
  if (!tasks.length) return { ...report, ...directionWeights(tasks) };
  try {
    const work = await workReport(dates, false, agent);
    return { ...report, ...directionWeights(tasks, work.conversationShares) };
  } catch (error) { if (!(error instanceof AttendanceError)) throw error; }
  return { ...report, ...directionWeights(tasks) };
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Dispatch data is available on the local preview.' }, 403);
  if (context.url.searchParams.get('view') === 'attendance') {
    const query = context.url.searchParams;
    const period = query.get('period') ?? 'day';
    if (!Object.hasOwn(attendancePeriods, period)) return json({ error: 'Choose day, week, biweekly, or month.' }, 400);
    try {
      const today = portalDay(), date = query.get('date') ?? today, refresh = query.get('refresh') === '1';
      if (period === 'biweekly') {
        if (!validDay(date) || date > today) throw new AttendanceError('Choose an attendance date up to today.', 400);
        const { currentPeriod, selectedPeriod } = readDispatchPeriods(query.get('periodId'), date);
        if (selectedPeriod.id > currentPeriod.id) throw new AttendanceError('Choose this period or an earlier one.', 400);
        const { from, to } = selectedPeriod;
        const days = await readAttendanceRange({ from, to: to < today ? to : today }, refresh);
        return json({ period, dates: { from, to }, biweekly: selectedPeriod, currentPeriodId: currentPeriod.id, days, source: 'query' });
      }
      return json(await readAttendance(period as Exclude<AttendancePeriod, 'biweekly'>, date, refresh));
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
      return calendar ? json({ ...calendar, biweeklyPeriod: readDispatchPeriods().currentPeriod })
        : json({ error: 'GitHub contributions are waiting for the first check.' }, 503);
    }
    catch { return json({ error: 'GitHub contributions are unavailable.' }, 502); }
  }
  try {
    const query = context.url.searchParams;
    const view = query.get('view');
    const agent = parseAgentFilter(query.get('agent'));
    if (view === 'agency') return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
    if (view === 'biweekly') return json(readBiweeklySchedule(query.get('period')));
    if (view === 'direction-history') return json(readDirectionHistory(query.get('period')));
    const isActivity = view === null || view === 'activity';
    const requestedPeriod = isActivity ? query.get('period') : null;
    const from = query.get('from');
    const { currentPeriod, selectedPeriod } = readDispatchPeriods(requestedPeriod, isActivity && from && validDay(from) ? from : undefined);
    if (view === 'directions') return json(await directionReport(currentPeriod, agent));
    if (view === 'task-qa') {
      return json(await readConversationQA(query.get('task'), currentPeriod, query.get('offset')));
    }
    const dates = requestedPeriod === null ? dateRange(from ?? currentPeriod.from, query.get('to') ?? currentPeriod.to)
      : { from: selectedPeriod.from, to: selectedPeriod.to };
    if (view === 'work-analysis') {
      return json(await workReport(dates, query.get('refresh') === '1', agent));
    }
    const month = context.url.searchParams.get('month') ?? currentMonth();
    if (!validDay(month + '-01')) throw new DispatchInputError('Choose a valid calendar month.');
    const agenda = readAgenda(context.url.searchParams.get('view') === 'agenda' ? undefined : month);
    const activity = codexStats(dates, currentPeriod.id, agent);
    let periodActivity;
    if (isActivity && (dates.from !== selectedPeriod.from || dates.to !== selectedPeriod.to || selectedPeriod.id !== currentPeriod.id)) {
      const { tasks, palette } = codexStats(selectedPeriod, selectedPeriod.id, agent);
      periodActivity = { tasks, palette };
    }
    return json({ agent, dates, currentPeriod, selectedPeriod, today: portalDay(), ...activity, periodActivity,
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
      case 'sync-codex':
      case 'sync-agents': {
        const dates = data.from === undefined && data.to === undefined
          ? readDispatchPeriods(data.period).selectedPeriod : dateRange(data.from, data.to);
        const automatic = data.automatic === true;
        const agent = parseAgentFilter(data.agent);
        if (agent === 'codex') return json(await syncDispatchCodex(dates, automatic));
        if (agent === 'antigravity') return json(await syncDispatchAntigravity(dates, automatic));
        const [codex, antigravity] = await Promise.all([
          syncDispatchCodex(dates, automatic),
          syncDispatchAntigravity(dates, automatic),
        ]);
        return json({
          files: codex.files + antigravity.files,
          turns: codex.turns + antigravity.turns,
          partial: codex.partial || antigravity.partial,
        });
      }
      case 'sync-training': return json(await syncXunji(dateRange(data.from, data.to), data.today === true, undefined, data.today === true));
      case 'refresh-setting':
        if (!saveRefreshControl(String(data.service), data.enabled, data.seconds, data.migrate === true, data.server, data.activeSeconds)) {
          throw new DispatchInputError('Choose a service and a listed refresh interval.');
        }
        return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
      case 'training-detail': return json(await readTrainingDetail(data.day));
      case 'category': categorizeTask(String(data.id), data.category === null || data.category === '' ? null : String(data.category)); break;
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
