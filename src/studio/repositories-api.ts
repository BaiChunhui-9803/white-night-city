import type { APIContext, APIRoute } from 'astro';
import { repositoryGraphLimit, repositoryGraphPageSize } from '../data/repository-branches';
import { ownedRepository } from '../data/repository-catalog';
import { changeRepositorySections, readLocalRepositoryCatalog, saveRepositorySections } from '../db/repository-catalog';
import { readCommitHistory } from './github-commit-history';
import { readRepositoryBranches } from './repository-branches';
import { readRepositoryGraph } from './repository-graph';
import { fetchRepository, pushRepository, refreshRepositoryBranches, RepositoryPushError, syncRepositoryBranch } from './repository-push';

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
    const view = query.get('view');
    if (view === 'branches' || view === 'commits' || view === 'graph') {
      const repository = query.get('repository');
      if (!ownedRepository(repository)) return json({ error: 'Choose a registered repository.' }, 400);
      if (view === 'graph') {
        const requested = Number(query.get('limit'));
        const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, repositoryGraphLimit) : repositoryGraphPageSize;
        const graph = await readRepositoryGraph(repository, limit);
        return graph ? json(graph) : json({ error: 'Git history needs a verified local checkout.' }, 404);
      }
      if (view === 'branches') {
        const branches = await readRepositoryBranches(repository);
        return branches ? json(branches) : json({ error: 'Repository is outside the catalogue.' }, 404);
      }
      const history = await readCommitHistory(repository, query.get('refresh') === '1', query.get('branch') || undefined);
      return history ? json({ ...history, commits: history.commits.slice(0, 5) }) : json({ error: 'Waiting for the first history check.' }, 503);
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
    if (data?.action === 'refresh') return json(await refreshRepositoryBranches());
    if (data?.action === 'push') return json(await pushRepository(data.repository, data.branch));
    if (data?.action === 'sync-branch') return json(await syncRepositoryBranch(data.repository, data.branch));
    if (data?.action === 'fetch') {
      await fetchRepository(data.repository);
      return json({ fetched: true });
    }
    if (data?.action === 'sections') {
      const sections = saveRepositorySections(data.repository, data.sections);
      return sections ? json({ sections, catalog: await readLocalRepositoryCatalog() })
        : json({ error: 'Choose an available repository and the Pinned or Archived sections.' }, 400);
    }
    if (data?.action === 'bulk-sections') {
      const sections = changeRepositorySections(data.repositories, data.sections, data.mode);
      return sections ? json({ sections, catalog: await readLocalRepositoryCatalog() })
        : json({ error: 'Choose available repositories and a Pinned or Archived section change.' }, 400);
    }
    return json({ error: 'Unknown repository action.' }, 400);
  } catch (error) {
    if (error instanceof RepositoryPushError) {
      const catalog = error.reply?.catalog ?? await readLocalRepositoryCatalog().catch(() => undefined);
      return json({ ...error.reply, error: error.message, catalog }, error.status);
    }
    return error instanceof SyntaxError ? json({ error: 'Invalid request.' }, 400) :
      json({ error: 'The repository action could not be completed.' }, 500);
  }
};
