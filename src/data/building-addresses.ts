import type { PlaceId } from './world.ts';

const publicSlugs = {
  about: 'observer',
  journal: 'journal',
  books: 'bookshelf',
  interests: 'cabinet',
  creations: 'studio',
  links: 'outpost',
  research: 'researcher',
  questions: 'observatory',
  publications: 'library',
  projects: 'laboratory',
  notes: 'notebook',
  academic: 'network',
  dispatch: 'dispatch',
  writing: 'manuscript',
} as const satisfies Record<PlaceId, string>;

const buildingIds = new Map<string, PlaceId>([['updates', 'journal']]);
for (const id of Object.keys(publicSlugs) as PlaceId[]) {
  buildingIds.set(id, id);
  buildingIds.set(publicSlugs[id], id);
}

export const buildingSlug = (id: PlaceId) => publicSlugs[id];
export const buildingIdForSlug = (slug: string) => buildingIds.get(slug.toLowerCase());
export const readingBuildingHref = (id: PlaceId) => '/reading/#' + buildingSlug(id);
