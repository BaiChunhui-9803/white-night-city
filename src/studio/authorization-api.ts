import type { APIContext, APIRoute } from 'astro';
import { portalDay } from '../data/dispatch';
import {
  AuthInputError, clearAttendanceAccount, clearAttendanceTokens, fetchAttendanceCaptcha,
  loginAttendanceWithCaptcha, readAttendanceAuthSummary, saveAttendanceAccount, saveAttendanceTokens,
} from './attendance-auth';
import { AttendanceError, clearAttendanceCache, readAttendance } from './dispatch-attendance';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const GET: APIRoute = (context) => {
  if (!local(context)) return json({ error: 'Authorization management is available on the local preview.' }, 403);
  try {
    return json({ attendance: readAttendanceAuthSummary() });
  } catch {
    return json({ error: 'Authorization status could not be loaded.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Authorization room for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 32_000) return json({ error: 'The request is too large.' }, 413);
  try {
    const data = await request.json() as Record<string, unknown> | null;
    switch (data?.action) {
      case 'attendance-save-account':
        return json({ attendance: saveAttendanceAccount(data.username, data.password) });
      case 'attendance-clear-account':
        return json({ attendance: clearAttendanceAccount() });
      case 'attendance-captcha':
        return json({ challenge: await fetchAttendanceCaptcha() });
      case 'attendance-login': {
        const attendance = await loginAttendanceWithCaptcha({
          challengeId: data.challengeId,
          captcha: data.captcha,
          username: data.username,
          password: data.password,
          saveAccount: data.saveAccount,
        });
        clearAttendanceCache();
        return json({ attendance });
      }
      case 'attendance-save-token': {
        const attendance = saveAttendanceTokens(data.token, data.secret, { rawHeaders: data.rawHeaders });
        clearAttendanceCache();
        return json({ attendance });
      }
      case 'attendance-clear-token': {
        const attendance = clearAttendanceTokens();
        clearAttendanceCache();
        return json({ attendance });
      }
      case 'attendance-verify': {
        clearAttendanceCache();
        await readAttendance('day', portalDay(), true);
        return json({ attendance: readAttendanceAuthSummary() });
      }
      default:
        return json({ error: 'Unsupported authorization action.' }, 400);
    }
  } catch (error) {
    if (error instanceof AuthInputError) {
      return json({ error: error.message, attendance: readAttendanceAuthSummary() }, error.status);
    }
    if (error instanceof AttendanceError) {
      return json({ error: error.message, attendance: readAttendanceAuthSummary() }, error.status);
    }
    if (error instanceof SyntaxError) {
      return json({ error: 'Invalid JSON request body.' }, 400);
    }
    return json({ error: 'Authorization could not complete this request.' }, 500);
  }
};
