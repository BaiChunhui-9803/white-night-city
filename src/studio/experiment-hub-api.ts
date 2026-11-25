import type { APIContext, APIRoute } from 'astro';
import { buildExperimentHub, normalizeHubProjectId } from './experiment-hub';

export const prerender = false;

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local Experiment Hub.' }, 403);
  const project = normalizeHubProjectId(context.url.searchParams.get('project'));
  if (!project) return json({ error: 'Choose an available experiment project.' }, 400);
  try {
    return json(buildExperimentHub(project));
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Experiment data could not be loaded.' }, 500);
  }
};
