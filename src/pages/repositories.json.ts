import type { APIRoute } from 'astro';
import { readRepositoryCatalog } from '../db/repository-catalog';

export const GET: APIRoute = () => {
  const catalog = readRepositoryCatalog();
  return new Response(JSON.stringify(catalog), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
};
