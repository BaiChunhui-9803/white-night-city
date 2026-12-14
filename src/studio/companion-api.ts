import type { APIContext, APIRoute } from 'astro';
import { companionName } from '../data/companion';
import { dispatchDatabase } from './dispatch-db';
import { readCompanion, savePetConfig, visitCompanion } from './companion-store';

export const prerender = false;

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

export const GET: APIRoute = (context) => {
  if (!local(context)) return json({ error: 'The companion profile is private to this preview.' }, 403);
  try {
    const db = dispatchDatabase();
    try {
      db.exec('BEGIN');
      const state = readCompanion(db);
      db.exec('COMMIT');
      return json({ state });
    } finally { db.close(); }
  } catch { return json({ error: 'The companion profile could not be loaded.' }, 500); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin || !request.headers.get('content-type')?.startsWith('application/json')) {
    return json({ error: 'Use this companion room to save changes.' }, 403);
  }
  const length = Number(request.headers.get('content-length'));
  if (!length || length > 16_384) return json({ error: 'The request is too large.' }, 413);
  let data: { action?: unknown; name?: unknown; config?: unknown } | null;
  try { data = await request.json(); }
  catch { return json({ error: 'The companion request could not be read.' }, 400); }
  const visit = data?.action === 'visit';
  const name = data?.action === 'rename' ? companionName(data.name) : null;
  const saveConfig = data?.action === 'save-pet-config';
  if (!visit && !name && !saveConfig) return json({ error: 'Choose a valid companion action.' }, 400);
  try {
    const db = dispatchDatabase();
    try {
      db.exec('BEGIN IMMEDIATE');
      const now = Date.now();
      const earned = visit ? visitCompanion(db, now) : false;
      if (name) db.prepare('UPDATE companion_profile SET name = ? WHERE id = 1').run(name);
      if (saveConfig) savePetConfig(db, data?.config);
      const state = readCompanion(db, now);
      db.exec('COMMIT');
      return json({ state, earned, saved: saveConfig });
    } finally { db.close(); }
  } catch { return json({ error: 'The companion profile could not be saved.' }, 500); }
};
