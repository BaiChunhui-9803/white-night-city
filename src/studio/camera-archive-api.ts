import type { APIContext, APIRoute } from 'astro';
import { listCameraArchive } from './camera-archive.ts';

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

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Camera archive is available on the local preview.' }, 403);
  try {
    const deviceId = context.url.searchParams.get('device') ?? '';
    const date = context.url.searchParams.get('date') ?? '';
    const archive = listCameraArchive({ deviceId, date });
    return json({ archive });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Failed to list camera recordings.' }, 500);
  }
};
