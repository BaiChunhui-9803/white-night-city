import { readFile } from 'node:fs/promises';
import type { APIContext, APIRoute } from 'astro';
import { resolveCameraEventImage } from './camera-archive.ts';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) {
    return new Response('Camera event images are available on local preview only.', { status: 403 });
  }
  const deviceId = context.url.searchParams.get('device') ?? '';
  const file = context.url.searchParams.get('file') ?? '';
  const resolved = resolveCameraEventImage({ deviceId, file });
  if (!resolved) {
    return new Response('Event snapshot not found.', { status: 404 });
  }
  const data = await readFile(resolved.absPath);
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      'Content-Type': resolved.contentType,
      'Content-Length': String(data.length),
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
