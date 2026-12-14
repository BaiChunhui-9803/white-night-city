import type { APIContext, APIRoute } from 'astro';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { CustomPetAssets } from '../data/companion.ts';
import { contentDirectory } from '../db/content.ts';
import { dispatchDatabase } from './dispatch-db.ts';
import { readCompanion, savePetConfig } from './companion-store.ts';

export const prerender = false;

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const SLOTS = new Set<keyof CustomPetAssets>(['staticImage', 'idle', 'working', 'making', 'celebrate']);
const IMAGE_EXTS = new Set(['png', 'webp', 'gif', 'jpg', 'jpeg']);
const VIDEO_EXTS = new Set(['webm', 'mp4']);

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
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

function detectFileExt(buf: Uint8Array, originalName: string): string | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  // GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  // WEBP: RIFF....WEBP
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
  // WebM / Matroska EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  // MP4 / ISO Base Media: 'ftyp' at bytes 4..7
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) return 'mp4';

  const ext = originalName.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) ? ext : null;
}

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin) {
    return json({ error: 'Use the local Companion room to upload assets.' }, 403);
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.startsWith('application/json')) {
    try {
      const body = await request.json() as { action?: unknown; slot?: unknown } | null;
      if (body?.action !== 'clear-slot' || typeof body.slot !== 'string' || !SLOTS.has(body.slot as keyof CustomPetAssets)) {
        return json({ error: 'Unsupported companion upload action.' }, 400);
      }
      const slot = body.slot as keyof CustomPetAssets;
      const db = dispatchDatabase();
      try {
        db.exec('BEGIN IMMEDIATE');
        const before = readCompanion(db);
        const oldUrl = before.petConfig?.customAssets?.[slot] ?? null;
        savePetConfig(db, { customAssets: { [slot]: null } });
        const state = readCompanion(db);
        db.exec('COMMIT');
        if (oldUrl && oldUrl.startsWith('/studio/companion-asset/')) {
          try { unlinkSync(join(contentDirectory(), 'companion-assets', basename(oldUrl))); } catch { /* ignore */ }
        }
        return json({ state, slot, assetUrl: null });
      } finally {
        db.close();
      }
    } catch {
      return json({ error: 'Could not clear companion asset slot.' }, 400);
    }
  }

  const len = Number(request.headers.get('content-length'));
  if (len && len > MAX_UPLOAD_BYTES + 131_072) {
    return json({ error: '上传文件过大（上限 15 MB）。' }, 413);
  }

  try {
    const form = await request.formData();
    const slotRaw = String(form.get('slot') ?? '').trim();
    if (!SLOTS.has(slotRaw as keyof CustomPetAssets)) {
      return json({ error: '请选择有效的素材槽位（staticImage / idle / working / making / celebrate）。' }, 400);
    }
    const slot = slotRaw as keyof CustomPetAssets;
    const file = form.get('file');
    if (!(file instanceof File) || file.size <= 0) {
      return json({ error: '请选择要上传的图片或动画视频文件。' }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return json({ error: '单个素材大小不能超过 15 MB。' }, 413);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = detectFileExt(bytes, file.name);
    if (!ext) {
      return json({ error: '不支持的文件格式，请上传 PNG/WebP/GIF/JPG 或 WebM/MP4。' }, 400);
    }
    if (slot === 'staticImage' && !IMAGE_EXTS.has(ext)) {
      return json({ error: '基础形象槽位仅支持透明静态图或动图（PNG/WebP/GIF/JPG）。' }, 400);
    }
    if (slot !== 'staticImage' && !VIDEO_EXTS.has(ext) && !IMAGE_EXTS.has(ext)) {
      return json({ error: '状态动作槽位仅支持 WebM/MP4 或 WebP/PNG/GIF。' }, 400);
    }

    const assetsDir = join(contentDirectory(), 'companion-assets');
    mkdirSync(assetsDir, { recursive: true });
    const filename = `pet-${slot}-${Date.now()}.${ext}`;
    writeFileSync(join(assetsDir, filename), bytes);
    const assetUrl = `/studio/companion-asset/${filename}`;

    const db = dispatchDatabase();
    try {
      db.exec('BEGIN IMMEDIATE');
      const before = readCompanion(db);
      const oldUrl = before.petConfig?.customAssets?.[slot] ?? null;
      savePetConfig(db, {
        ...(slot === 'staticImage' ? { skin: 'custom' } : {}),
        customAssets: { [slot]: assetUrl },
      });
      const state = readCompanion(db);
      db.exec('COMMIT');
      if (oldUrl && oldUrl.startsWith('/studio/companion-asset/')) {
        try { unlinkSync(join(assetsDir, basename(oldUrl))); } catch { /* ignore */ }
      }
      return json({ state, slot, assetUrl });
    } finally {
      db.close();
    }
  } catch {
    return json({ error: '上传素材失败，请稍后重试。' }, 500);
  }
};
