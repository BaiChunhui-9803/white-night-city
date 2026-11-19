import type { APIContext, APIRoute } from 'astro';
import { attendancePeriods, type AttendancePeriod } from '../data/attendance';
import { addCalendarDays, portalDay, twoCalendarWeeks, validDay } from '../data/dispatch';
import { AttendanceError, readAttendance, readAttendanceRange } from './dispatch-attendance';
import { readAgenda, categorizeTask, changeAgenda, codexStats, codexWorkTurns, currentMonth, dateRange, DispatchInputError, setAgenda, trainingStats } from './dispatch-db';
import { syncDispatchCodex } from './dispatch-codex';
import { readGitActivity } from './dispatch-git';
import { readGitHubCalendar } from './github-contributions';
import { readTrainingDetail, syncXunji, trainingConnected } from './dispatch-xunji';
import { buildWorkReport } from './dispatch-work';
import { agencyControls, noteRefresh, saveRefreshControl } from './refresh-control';

export const prerender = false;

function local(context: APIContext) {
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && context.request.headers.get('sec-fetch-site') !== 'cross-site';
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
    try { return json(await readGitHubCalendar(context.url.searchParams.get('refresh') === '1')); }
    catch { return json({ error: 'GitHub contributions are unavailable.' }, 502); }
  }
  try {
    if (context.url.searchParams.get('view') === 'agency') return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
    const fallback = twoCalendarWeeks();
    const dates = dateRange(context.url.searchParams.get('from') ?? fallback.from, context.url.searchParams.get('to') ?? fallback.to);
    if (context.url.searchParams.get('view') === 'work-analysis') {
      const today = portalDay();
      if (dates.from > today) return json(buildWorkReport(dates, [], []));
      const attendance = await readAttendanceRange({ from: addCalendarDays(dates.from, -1), to: dates.to < today ? dates.to : today },
        context.url.searchParams.get('refresh') === '1');
      return json(buildWorkReport(dates, attendance, codexWorkTurns(dates)));
    }
    const month = context.url.searchParams.get('month') ?? currentMonth();
    if (!validDay(month + '-01')) throw new DispatchInputError('Choose a valid calendar month.');
    const agenda = readAgenda(context.url.searchParams.get('view') === 'agenda' ? undefined : month);
    return json({ dates, today: portalDay(), ...codexStats(dates), ...agenda, training: trainingStats(dates, trainingConnected()) });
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
      case 'sync-codex': return json(await syncDispatchCodex(dateRange(data.from, data.to), data.automatic === true));
      case 'sync-training': return json(await syncXunji(dateRange(data.from, data.to), data.today === true, undefined, data.today === true));
      case 'refresh-setting':
        if (!saveRefreshControl(String(data.service), data.enabled, data.seconds, data.migrate === true)) {
          throw new DispatchInputError('Choose a service and a listed refresh interval.');
        }
        return json({ controls: agencyControls(), xunjiConfigured: trainingConnected() });
      case 'report-commit-refresh':
        if (data.outcome !== 'success' && data.outcome !== 'failed') throw new DispatchInputError('Choose a valid refresh outcome.');
        noteRefresh('github-commits', data.outcome);
        break;
      case 'training-detail': return json(await readTrainingDetail(data.day));
      case 'category': categorizeTask(String(data.id), String(data.category)); break;
      case 'save-agenda': setAgenda(data); break;
      case 'toggle-agenda': changeAgenda(data.id, 'toggle'); break;
      case 'archive-agenda': changeAgenda(data.id, 'archive'); break;
      default: return json({ error: 'Unknown action.' }, 400);
    }
    return json({ saved: true });
  } catch (error) { return errorResponse(error); }
};
