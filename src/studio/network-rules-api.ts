import type { APIContext, APIRoute } from 'astro';
import { listExpectations, renderDomainRuleSetYaml, renderProcessRuleSetYaml } from './network-store.ts';

export const prerender = false;

function isLoopback(context: APIContext): boolean {
  return import.meta.env.DEV
    && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress);
}

export const GET: APIRoute = async (context) => {
  if (!isLoopback(context)) {
    return new Response('Forbidden', { status: 403 });
  }
  const kind = String(context.params.kind ?? '').toLowerCase();
  let yaml: string | null = null;
  if (kind === 'direct.yaml' || kind === 'proxy.yaml') {
    yaml = renderDomainRuleSetYaml(listExpectations(), kind === 'direct.yaml' ? 'direct' : 'proxy');
  } else if (kind === 'process-direct.yaml' || kind === 'process-proxy.yaml') {
    yaml = renderProcessRuleSetYaml(listExpectations(), kind === 'process-direct.yaml' ? 'direct' : 'proxy');
  }
  if (yaml === null) {
    return new Response('Not found', { status: 404 });
  }
  return new Response(yaml, {
    status: 200,
    headers: {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
