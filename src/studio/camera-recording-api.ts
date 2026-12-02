import { readFile } from 'node:fs/promises';
import type { APIContext, APIRoute } from 'astro';
import { resolveCameraRecordingFile } from './camera-archive.ts';
import { readRepairedWebmFile } from './camera-proxy.ts';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

export function buildRangedVideoResponse(
  request: Request,
  buffer: Buffer,
  contentType: string,
  options: { downloadName?: string; repaired?: boolean } = {},
): Response {
  const total = buffer.length;
  const headers = new Headers({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'X-WNC-Vod-Repair': options.repaired ? 'tv-range' : 'passthrough',
  });
  if (options.downloadName) {
    headers.set('Content-Disposition', `attachment; filename="${options.downloadName}"`);
  }

  const isHead = request.method.toUpperCase() === 'HEAD';
  const rangeHeader = (request.headers.get('range') ?? '').trim();

  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
    if (!m || (!m[1] && !m[2])) {
      headers.set('Content-Range', `bytes */${total}`);
      headers.set('Content-Length', '0');
      return new Response(null, { status: 416, headers });
    }
    let start: number;
    let end: number;
    if (!m[1]) {
      const suffix = Number.parseInt(m[2], 10);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number.parseInt(m[1], 10);
      end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
      headers.set('Content-Range', `bytes */${total}`);
      headers.set('Content-Length', '0');
      return new Response(null, { status: 416, headers });
    }
    const slice = buffer.subarray(start, end + 1);
    headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
    headers.set('Content-Length', String(slice.length));
    return new Response(isHead ? null : new Uint8Array(slice), { status: 206, headers });
  }

  headers.set('Content-Length', String(total));
  return new Response(isHead ? null : new Uint8Array(buffer), { status: 200, headers });
}

async function handleRecording(context: APIContext): Promise<Response> {
  if (!local(context)) {
    return new Response('Camera recording playback is available on local preview only.', { status: 403 });
  }
  const deviceId = context.url.searchParams.get('device') ?? '';
  const date = context.url.searchParams.get('date') ?? '';
  const file = context.url.searchParams.get('file') ?? '';
  const download = context.url.searchParams.get('download') === '1';

  const resolved = resolveCameraRecordingFile({ deviceId, date, file });
  if (!resolved) {
    return new Response('Recording segment not found.', { status: 404 });
  }

  if (resolved.ext === 'webm') {
    const { buffer, repaired } = await readRepairedWebmFile(resolved.absPath, resolved.size, resolved.mtimeMs);
    return buildRangedVideoResponse(context.request, buffer, 'video/webm', {
      downloadName: download ? resolved.file : undefined,
      repaired,
    });
  }

  const buffer = await readFile(resolved.absPath);
  return buildRangedVideoResponse(context.request, buffer, 'video/mp4', {
    downloadName: download ? resolved.file : undefined,
    repaired: false,
  });
}

export const GET: APIRoute = handleRecording;
export const HEAD: APIRoute = handleRecording;
