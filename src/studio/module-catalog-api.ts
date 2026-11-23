import type { APIContext, APIRoute } from 'astro';
import { buildModuleReport, ModuleReportError, readModuleCatalog } from './module-catalog';

function local({ url, clientAddress, request }: APIContext) {
  const origin = request.headers.get('origin'), site = request.headers.get('sec-fetch-site');
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

export const GET: APIRoute = (context) => {
  if (!local(context)) return json({ error: 'Open the local Route Catalogue.' }, 403);
  try { return json(readModuleCatalog()); }
  catch { return json({ error: 'The route catalogue is unavailable.' }, 500); }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin ||
    !request.headers.get('content-type')?.startsWith('application/json')) {
    return json({ error: 'Export from the local Route Catalogue.' }, 403);
  }
  try {
    if (Number(request.headers.get('content-length')) > 8192) return json({ error: 'The selection is too large.' }, 413);
    const body = await request.text();
    if (body.length > 8192) return json({ error: 'The selection is too large.' }, 413);
    const data = JSON.parse(body);
    return json(buildModuleReport(data?.modules, data?.period));
  } catch (error) {
    if (error instanceof ModuleReportError) return json({ error: error.message }, 400);
    if (error instanceof SyntaxError) return json({ error: 'Choose valid modules and a reporting period.' }, 400);
    return json({ error: 'The selected report data could not be read.' }, 500);
  }
};
