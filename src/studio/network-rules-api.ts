import type { APIContext, APIRoute } from 'astro';
import { listExpectations, renderDomainRuleSetYaml } from './network-store.ts';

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
  if (kind !== 'direct.yaml' && kind !== 'proxy.yaml') {
    return new Response('Not found', { status: 404 });
  }
  const route = kind === 'direct.yaml' ? 'direct' : 'proxy';
  const yaml = renderDomainRuleSetYaml(listExpectations(), route);
  return new Response(yaml, {
    status: 200,
    headers: {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
