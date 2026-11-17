import type { PlaceId } from '../data/world';

export interface Point { x: number; y: number; }
export interface BuildingSite {
  id: PlaceId; x: number; base: number; width: number; height: number;
  style: 'house' | 'lantern' | 'library' | 'gallery' | 'studio' | 'station' | 'tower' | 'dome' | 'lab' | 'notebook' | 'relay';
}

export const sites: BuildingSite[] = [
  { id: 'about', x: 350, base: 720, width: 102, height: 148, style: 'house' },
  { id: 'journal', x: 520, base: 720, width: 114, height: 181, style: 'lantern' },
  { id: 'books', x: 703, base: 720, width: 122, height: 144, style: 'library' },
  { id: 'interests', x: 890, base: 720, width: 108, height: 203, style: 'gallery' },
  { id: 'creations', x: 1080, base: 720, width: 121, height: 162, style: 'studio' },
  { id: 'links', x: 1285, base: 720, width: 118, height: 130, style: 'station' },
  { id: 'research', x: 454, base: 520, width: 108, height: 207, style: 'tower' },
  { id: 'questions', x: 630, base: 520, width: 107, height: 251, style: 'dome' },
  { id: 'publications', x: 807, base: 520, width: 125, height: 182, style: 'library' },
  { id: 'projects', x: 996, base: 520, width: 118, height: 229, style: 'lab' },
  { id: 'notes', x: 1178, base: 520, width: 88, height: 175, style: 'notebook' },
  { id: 'academic', x: 1333, base: 520, width: 99, height: 220, style: 'relay' },
];
export const doorAt = (site: BuildingSite): Point => ({ x: site.x + site.width * .5, y: site.base });
export const CAT_START: Point = { x: 480, y: 750 };

// Both streets connect at their ends. Crossing between rows stays outside the buildings.
export function routeToDoor(start: Point, door: Point): Point[] {
  const fromStreet = start.y < 650 ? 550 : 750;
  const toStreet = door.y < 650 ? 550 : 750;
  const points = [{ ...start }, { x: start.x, y: fromStreet }];
  if (fromStreet !== toStreet) {
    const crossing = [310, 1470].sort((a, b) => Math.abs(start.x - a) + Math.abs(door.x - a) - Math.abs(start.x - b) - Math.abs(door.x - b))[0];
    points.push({ x: crossing, y: fromStreet }, { x: crossing, y: toStreet });
  }
  points.push({ x: door.x, y: toStreet });
  return points.filter((point, i) => !i || point.x !== points[i - 1].x || point.y !== points[i - 1].y);
}
export const routeLength = (points: Point[]) => points.reduce((total, point, i) => i ? total + Math.hypot(point.x - points[i - 1].x, point.y - points[i - 1].y) : 0, 0);
export function pointOnRoute(points: Point[], distance: number): Point {
  let remaining = Math.max(0, distance);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (remaining <= length && length) return { x: a.x + (b.x - a.x) * remaining / length, y: a.y + (b.y - a.y) * remaining / length };
    remaining -= length;
  }
  return { ...points[points.length - 1] };
}
