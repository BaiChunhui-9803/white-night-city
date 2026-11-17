import type { APIRoute } from 'astro';
import { places } from '../../data/world';
import { recordsVersion } from '../../lib/record-version';

export function getStaticPaths() {
  return places.map((record) => ({ params: { id: record.id }, props: { record } }));
}
export const GET: APIRoute = ({ props }) => new Response(JSON.stringify({ version: recordsVersion, record: props.record }), {
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
});
