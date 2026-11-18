import type { APIContext, APIRoute } from 'astro';
import { archiveSkill, catalogue, createSkill, readSkill, restoreSkill, saveSkill, WorkshopError } from './codex-skills.ts';
import { activityReport } from './skills-db.ts';
import { syncActivity } from './codex-activity.ts';
import { readTaskIndex, safeThreadTitle } from './codex-index.ts';
import { skillEvidenceSignals, type SkillActivitySource } from './skill-types.ts';

export const prerender = false;
const localHost = new Set(['127.0.0.1', 'localhost', '[::1]']);
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function local(context: APIContext) {
  return import.meta.env.DEV && localHost.has(context.url.hostname) && loopback.has(context.clientAddress)
    && context.request.headers.get('sec-fetch-site') !== 'cross-site';
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function errorResponse(error: unknown) {
  if (error instanceof WorkshopError) return json({ error: error.message }, error.status);
  if (error instanceof SyntaxError) return json({ error: 'The request could not be read.' }, 400);
  return json({ error: 'The local skill files or activity store are unavailable.' }, 500);
}

export const GET: APIRoute = (context) => {
  if (!local(context)) return json({ error: 'This workshop is available on the local development server.' }, 403);
  const params = context.url.searchParams;
  try {
    if (params.has('id')) return json({ skill: readSkill(params.get('id')) });
    const candidate = params.get('source') ?? '';
    const source = Object.hasOwn(skillEvidenceSignals, candidate) ? candidate as SkillActivitySource : 'all';
    const id = params.get('skill') ?? '';
    const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
    const activity = activityReport(params.get('range') === '7' ? 7 : 30, new Date(), source,
      /^[a-f0-9]{40}$/.test(id) ? id : '', page);
    if (activity.log.rows.some((row) => !!row.threadId)) {
      const { titles } = readTaskIndex();
      for (const row of activity.log.rows) {
        row.threadTitle = row.threadId ? safeThreadTitle(titles.get(row.threadId)?.title ?? '') || null : null;
      }
    }
    if (params.get('activity') === '1') return json(activity);
    return json({ provider: 'Codex', skills: catalogue(), activity });
  } catch (error) { return errorResponse(error); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'This action requires the local workshop page.' }, 403);
  }
  const length = Number(request.headers.get('content-length'));
  if (!length || length > 1024 * 1024) return json({ error: 'The skill document is too large.' }, 413);
  try {
    const data = await request.json() as Record<string, unknown> | null;
    switch (data?.action) {
      case 'create': return json({ id: createSkill(data.markdown) }, 201);
      case 'save': return json({ id: saveSkill(data.id, data.revision, data.markdown) });
      case 'archive': return json({ id: archiveSkill(data.id, data.revision) });
      case 'restore': return json({ id: restoreSkill(data.id) });
      case 'sync': return json(await syncActivity());
      default: return json({ error: 'Unknown action.' }, 400);
    }
  } catch (error) { return errorResponse(error); }
};
