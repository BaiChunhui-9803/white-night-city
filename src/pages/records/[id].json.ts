import type { APIRoute } from 'astro';
import { readCity } from '../../db/content';

export function getStaticPaths() {
  const { records, version } = readCity();
  return records.map((record) => ({ params: { id: record.id }, props: { record, version } }));
}
export const GET: APIRoute = ({ params, props }) => {
  const payload = import.meta.env.DEV ? readCity() : null;
  const record = payload ? payload.records.find((item) => item.id === params.id) : props.record;
  if (!record) return new Response(null, { status: 404 });
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  return new Response(JSON.stringify({ version: payload?.version ?? props.version, record }), { headers });
};
