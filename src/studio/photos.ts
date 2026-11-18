import type { APIRoute } from 'astro';
import { addTimelineEntry, ContentInputError, MAX_PHOTO_SIZE, MAX_PHOTOS } from '../db/content';

const loopsBack = (hostname: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);

export const POST: APIRoute = async ({ request, url, redirect }) => {
  if (!loopsBack(url.hostname) || request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });
  const contentLength = Number(request.headers.get('content-length'));
  if (!contentLength || contentLength > MAX_PHOTO_SIZE * MAX_PHOTOS + 65536) return redirect('/studio/?error=size', 303);
  try {
    const form = await request.formData();
    const value = (name: string) => String(form.get(name) ?? '');
    const files = form.getAll('photos').filter((item): item is File => item instanceof File && item.size > 0);
    if (files.length > MAX_PHOTOS || files.some((file) => file.size > MAX_PHOTO_SIZE)) return redirect('/studio/?error=size', 303);
    const room = addTimelineEntry({
      room: value('room'),
      date: value('date'),
      title: value('title'),
      text: value('text'),
      alt: value('alt'),
      files: await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer()))),
    });
    return redirect('/studio/?saved=' + encodeURIComponent(room), 303);
  } catch (error) {
    if (error instanceof ContentInputError || error instanceof TypeError) return redirect('/studio/?error=invalid', 303);
    console.error('Unable to save a photo timeline entry.', error);
    return redirect('/studio/?error=unavailable', 303);
  }
};
