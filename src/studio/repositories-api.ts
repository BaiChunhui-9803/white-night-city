import type { APIContext, APIRoute } from 'astro';
import { ownedRepository } from '../data/repository-catalog';
import { changeRepositorySections, readLocalRepositoryCatalog, saveRepositorySections } from '../db/repository-catalog';
import { readCommitHistory } from './github-commit-history';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local repository editor.' }, 403);
  try {
    const query = context.url.searchParams;
    if (query.get('view') === 'commits') {
      const repository = query.get('repository');
      if (!ownedRepository(repository)) return json({ error: 'Choose a registered repository.' }, 400);
      const history = await readCommitHistory(repository, query.get('refresh') === '1');
      return history ? json(history) : json({ error: 'Waiting for the first history check.' }, 503);
    }
    return json(await readLocalRepositoryCatalog());
  } catch { return json({ error: 'GitHub repository information is unavailable.' }, 502); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) ||
      request.headers.get('origin') !== url.origin ||
      !request.headers.get('content-type')?.startsWith('application/json'))
    return json({ error: 'Use the local repository editor.' }, 403);
  try {
    const data = await request.json() as Record<string, unknown> | null;
    if (data?.action === 'refresh') return json(await readLocalRepositoryCatalog(true));
    if (data?.action === 'sections') {
      const sections = saveRepositorySections(data.repository, data.sections);
      return sections ? json({ sections }) : json({ error: 'Choose an available repository and its sections.' }, 400);
    }
    if (data?.action === 'bulk-sections') {
      const sections = changeRepositorySections(data.repositories, data.sections, data.mode);
      return sections ? json({ sections }) : json({ error: 'Choose available repositories and a valid section change.' }, 400);
    }
    return json({ error: 'Unknown repository action.' }, 400);
  } catch (error) {
    return error instanceof SyntaxError ? json({ error: 'Invalid request.' }, 400) :
      json({ error: 'The repository preferences could not be saved.' }, 500);
  }
};
