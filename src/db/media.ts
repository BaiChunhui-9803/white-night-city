import type { APIRoute } from 'astro';
import { readCity, readPhoto } from './content';

export function getStaticPaths() {
  const { records } = readCity();
  return records.flatMap((building) => building.floors.flatMap((floor) => floor.rooms.flatMap((room) => room.entries.flatMap((entry) =>
    entry.photos.map(({ url }) => ({ params: { name: url.slice('/media/'.length) } })),
  ))));
}
export const GET: APIRoute = ({ params }) => {
  const photo = readPhoto(params.name ?? '');
  if (!photo) {
    if (import.meta.env.DEV) return new Response(null, { status: 404 });
    throw new Error('A photo referenced by the city database is missing.');
  }
  return new Response(new Uint8Array(photo.bytes), { headers: { 'Content-Type': photo.type, 'X-Content-Type-Options': 'nosniff' } });
};
