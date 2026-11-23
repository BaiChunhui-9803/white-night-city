import type { APIContext, APIRoute } from 'astro';
import { portalDay } from '../data/dispatch';
import { summaryChat } from '../data/roadmap-guide';
import { MAX_PHOTO_SIZE } from '../db/content';
import { codexExperimentConversations, DispatchInputError } from './dispatch-db';
import { readConversationQA } from './dispatch-qa';
import { experimentProjects } from './experiment-console';
import { createRoadmap, deleteRoadmap, duplicateRoadmap, listRoadmaps, readRoadmap, readRoadmapImage, roadmapHistory, roadmapVersion,
  saveRoadmap, storeRoadmapImage, validateRoadmapId,
  RoadmapConflict, RoadmapError } from './roadmap-store';

export const prerender = false;

function local({ url, clientAddress, request }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' } });
}

function failure(error: unknown) {
  if (error instanceof RoadmapConflict) return json({ error: error.message }, 409);
  if (error instanceof RoadmapError || error instanceof DispatchInputError) return json({ error: error.message }, 400);
  if (error instanceof SyntaxError) return json({ error: 'Invalid request.' }, 400);
  return json({ error: 'The local roadmaps database is unavailable.' }, 500);
}

function integer(raw: string | null, minimum: number) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) throw new RoadmapError('Choose a valid history page or revision.');
  return value;
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local Roadmaps room.' }, 403);
  try {
    const params = context.url.searchParams;
    switch (params.get('view')) {
      case 'image': {
        const image = readRoadmapImage(params.get('id') ?? '');
        if (!image) return new Response(null, { status: 404 });
        return new Response(new Uint8Array(image.data), { headers: { 'Content-Type': image.mime,
          'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' } });
      }
      case 'graph': return json(readRoadmap(validateRoadmapId(params.get('id'))));
      case 'history': return json(roadmapHistory(validateRoadmapId(params.get('id')), params.has('node') ? validateRoadmapId(params.get('node')) : null,
        integer(params.get('offset'), 0)));
      case 'version': return json(roadmapVersion(validateRoadmapId(params.get('id')), integer(params.get('revision'), 1)));
      case 'resources': {
        const conversations = codexExperimentConversations();
        if (!conversations.some(({ id }) => id === summaryChat)) conversations.unshift({ id: summaryChat, title: '更新两周小结LaTeX表格' });
        return json({ projects: experimentProjects(), conversations });
      }
      case 'qa': {
        const id = validateRoadmapId(params.get('conversation'));
        const turn = params.has('turn') ? validateRoadmapId(params.get('turn')) : undefined;
        return json(await readConversationQA(id, { from: '2020-01-01', to: portalDay() }, params.get('offset'), turn));
      }
      default: return json({ roadmaps: listRoadmaps() });
    }
  } catch (error) { return failure(error); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin) {
    return json({ error: 'Use the local Roadmaps room.' }, 403);
  }
  const contentType = request.headers.get('content-type') ?? '';
  const size = Number(request.headers.get('content-length'));
  try {
    if (url.searchParams.get('view') === 'image') {
      if (!contentType.startsWith('multipart/form-data')) return json({ error: 'Choose an image file.' }, 400);
      if (!size || size > MAX_PHOTO_SIZE + 65536) return json({ error: 'Choose one image up to 8 MB.' }, 413);
      const upload = (await request.formData()).get('image');
      if (!(upload instanceof File) || !upload.size) return json({ error: 'Choose an image file.' }, 400);
      if (upload.size > MAX_PHOTO_SIZE) return json({ error: 'Choose one image up to 8 MB.' }, 413);
      return json(storeRoadmapImage(new Uint8Array(await upload.arrayBuffer()), upload.name));
    }
    if (!contentType.startsWith('application/json')) return json({ error: 'Use the local Roadmaps room.' }, 403);
    const limit = 2_000_000;
    if (size > limit) return json({ error: 'The roadmap is too large.' }, 413);
    const body = await request.text();
    if (Buffer.byteLength(body) > limit) return json({ error: 'The roadmap is too large.' }, 413);
    const data = JSON.parse(body) ?? {};
    if (data.action === 'create') return json(createRoadmap(data.document));
    if (data.action === 'duplicate') return json(duplicateRoadmap(data.document));
    if (data.action === 'delete') return json(deleteRoadmap(validateRoadmapId(data.id), data.revision));
    if (data.action === 'save') return json(saveRoadmap(validateRoadmapId(data.id), data.revision, data.document));
    return json({ error: 'Choose a roadmap action.' }, 400);
  } catch (error) { return failure(error); }
};
