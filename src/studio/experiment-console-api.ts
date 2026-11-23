import type { APIContext, APIRoute } from 'astro';
import {
  archiveExperiment, changeDispatchRequest, controlExperiment, dispatchPlannedExperiment, ExperimentConsoleError,
  linkExperiment, organizeExperiments, readExperimentBoard, restoreExperiment, submitExperiment, validateExperimentProject, validateExperimentSubmission,
} from './experiment-console';

import { experimentServerId } from './experiment-console-config';
import { codexExperimentConversations } from './dispatch-db';
import { registeredServerPassword, saveRegisteredServer, setDispatchOrder } from './experiment-server-management';

export const prerender = false;

function local({ url, clientAddress, request }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

function failure(error: unknown) {
  if (error instanceof ExperimentConsoleError) return json({ error: error.message }, 400);
  if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request.' }, 400);
  return json({ error: 'The experiment console could not complete the request.' }, 502);
}

function identifier(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ExperimentConsoleError('Choose an available experiment record.');
  return value;
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local Experiment Console.' }, 403);
  try {
    if (context.url.searchParams.get('view') === 'conversations') return json(codexExperimentConversations());
    return json(await readExperimentBoard());
  }
  catch (error) { return failure(error); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Experiment Console.' }, 403);
  }
  if (Number(request.headers.get('content-length')) > 8000) return json({ error: 'The request is too large.' }, 413);
  try {
    const body = await request.text();
    if (body.length > 8000) return json({ error: 'The request is too large.' }, 413);
    const data = JSON.parse(body) as Record<string, unknown> | null;
    const server = data?.server === undefined ? undefined : identifier(data.server, experimentServerId);
    const job = () => identifier(data?.id, /^[A-Za-z0-9_.-]{1,128}$/);
    const provider = () => identifier(data?.provider, /^[A-Za-z0-9_.-]{1,80}$/);
    const project = () => validateExperimentProject(data?.repository, data?.panel);
    const taskId = () => identifier(data?.id, /^wnc_[a-f0-9]{32}$/);
    switch (data?.action) {
      case 'refresh': return json(await readExperimentBoard('manual', server));
      case 'refresh-active': return json(await readExperimentBoard('active', server));
      case 'save-server': return json(await saveRegisteredServer(data));
      case 'reveal-password': return json(await registeredServerPassword(identifier(data.server, experimentServerId)));
      case 'dispatch-order': return json(setDispatchOrder(data.preference));
      case 'submit': return json(submitExperiment(validateExperimentSubmission(data), data.preference, project(), data.groupId));
      case 'save-group':
      case 'assign-group': return json(await organizeExperiments(data));
      case 'dispatch-planned': return json(dispatchPlannedExperiment(taskId(), data.preference));
      case 'pause': return json(await controlExperiment('pause_dispatch', undefined, server));
      case 'resume': return json(await controlExperiment('resume_dispatch', undefined, server));
      case 'cancel': return json(await controlExperiment('cancel_queued', identifier(data.id, /^[A-Za-z0-9_]{1,64}$/), server));
      case 'cancel-request':
      case 'retry-request': return json(changeDispatchRequest(taskId(), data.action));
      case 'archive': return json(await archiveExperiment(job(), provider(), server));
      case 'restore': return json(await restoreExperiment(identifier(data.id, /^[a-f0-9]{32}$/), server));
      case 'link': return json(await linkExperiment(identifier(data.server, experimentServerId), provider(), job(), project()));
      default: return json({ error: 'Unknown experiment action.' }, 400);
    }
  } catch (error) { return failure(error); }
};
