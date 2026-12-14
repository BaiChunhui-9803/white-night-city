import type { APIContext, APIRoute } from 'astro';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { contentDirectory } from '../db/content.ts';

export const prerender = false;

const ASSET_NAME_RE = /^pet-(?:staticImage|idle|working|making|celebrate)-[a-z0-9-]+\.(png|webp|gif|jpg|jpeg|webm|mp4)$/i;

const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webm: 'video/webm',
  mp4: 'video/mp4',
};

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

export const GET: APIRoute = (context) => {
  if (!local(context)) {
    return new Response('Forbidden', { status: 403 });
  }
  const name = String(context.params.name ?? '').trim();
  const match = ASSET_NAME_RE.exec(name);
  if (!match) {
    return new Response('Not found', { status: 404 });
  }

  const assetsRoot = resolve(contentDirectory(), 'companion-assets');
  const absPath = resolve(assetsRoot, name);
  const rootPrefix = assetsRoot.endsWith(sep) ? assetsRoot : `${assetsRoot}${sep}`;
  if (!absPath.toLowerCase().startsWith(rootPrefix.toLowerCase()) || !existsSync(absPath)) {
    return new Response('Not found', { status: 404 });
  }

  let st;
  try {
    st = statSync(absPath);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!st.isFile() || st.size <= 0) {
    return new Response('Not found', { status: 404 });
  }

  const ext = match[1].toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const buf = readFileSync(absPath);
  const total = buf.byteLength;
  const range = context.request.headers.get('range');

  if (range && (ext === 'webm' || ext === 'mp4')) {
    const rm = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (rm) {
      let start = rm[1] ? Number.parseInt(rm[1], 10) : 0;
      let end = rm[2] ? Number.parseInt(rm[2], 10) : total - 1;
      if (!rm[1] && rm[2]) {
        const suffix = Number.parseInt(rm[2], 10);
        start = Math.max(0, total - suffix);
        end = total - 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
        end = Math.min(total - 1, end);
        const chunk = buf.subarray(start, end + 1);
        return new Response(new Uint8Array(chunk), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(chunk.byteLength),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
    }
  }

  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(total),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
