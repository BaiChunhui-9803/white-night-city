import type { PlaceId } from '../data/world';

export interface Point { x: number; y: number; }
export interface BuildingSite {
  id: PlaceId; x: number; base: number; width: number; height: number;
  style: 'house' | 'lantern' | 'library' | 'gallery' | 'studio' | 'station' | 'tower' | 'dome' | 'lab' | 'notebook' | 'relay';
}

export const CITY_WIDTH = 1600;
export const CITY_HEIGHT = 900;
export const SPOTLIGHT_Y = -12;
export const seamAt = (y: number) => 950 - y / 3;
export const beamLeftAt = (y: number) => 904 - (y - SPOTLIGHT_Y) * 2.15;
export const inSpotlight = (point: Point) => point.x >= beamLeftAt(point.y) && point.x <= seamAt(point.y);

export const BLOCK_ROWS = [533, 706] as const;
export const DOOR_STEP = 25;
export const STREET_LINKS = [102, 797, 1491] as const;
export const streetForY = (y: number) => y < (BLOCK_ROWS[0] + BLOCK_ROWS[1]) / 2 + DOOR_STEP ? BLOCK_ROWS[0] : BLOCK_ROWS[1];

export const sites: BuildingSite[] = [
  { id: 'about', x: 956, base: BLOCK_ROWS[0], width: 111, height: 132, style: 'house' },
  { id: 'journal', x: 1134, base: BLOCK_ROWS[0], width: 108, height: 157, style: 'lantern' },
  { id: 'books', x: 1319, base: BLOCK_ROWS[0], width: 116, height: 108, style: 'library' },
  { id: 'interests', x: 912, base: BLOCK_ROWS[1], width: 116, height: 144, style: 'gallery' },
  { id: 'creations', x: 1100, base: BLOCK_ROWS[1], width: 125, height: 111, style: 'studio' },
  { id: 'links', x: 1298, base: BLOCK_ROWS[1], width: 122, height: 102, style: 'station' },
  { id: 'research', x: 166, base: BLOCK_ROWS[0], width: 108, height: 153, style: 'tower' },
  { id: 'questions', x: 322, base: BLOCK_ROWS[0], width: 105, height: 159, style: 'dome' },
  { id: 'publications', x: 473, base: BLOCK_ROWS[0], width: 121, height: 129, style: 'library' },
  { id: 'writing', x: 638, base: BLOCK_ROWS[0], width: 108, height: 119, style: 'notebook' },
  { id: 'projects', x: 153, base: BLOCK_ROWS[1], width: 121, height: 118, style: 'lab' },
  { id: 'notes', x: 325, base: BLOCK_ROWS[1], width: 101, height: 139, style: 'notebook' },
  { id: 'academic', x: 494, base: BLOCK_ROWS[1], width: 106, height: 114, style: 'relay' },
  { id: 'dispatch', x: 663, base: BLOCK_ROWS[1], width: 114, height: 113, style: 'station' },
];
export const doorAt = (site: BuildingSite): Point => ({ x: site.x + site.width * .5, y: site.base });
export const CAT_START: Point = { x: 844, y: BLOCK_ROWS[1] + DOOR_STEP };

// The avenues between blocks and at their ends are the only connections between streets.
export function routeToDoor(start: Point, door: Point): Point[] {
  const fromStreet = streetForY(start.y) + DOOR_STEP;
  const toStreet = streetForY(door.y) + DOOR_STEP;
  if (start.y > BLOCK_ROWS[0] + DOOR_STEP && start.y < BLOCK_ROWS[1] + DOOR_STEP && STREET_LINKS.some((x) => x === start.x)) {
    return [{ ...start }, { x: start.x, y: toStreet }, { x: door.x, y: toStreet }];
  }
  const points = [{ ...start }, { x: start.x, y: fromStreet }];
  if (fromStreet !== toStreet) {
    const distanceVia = (x: number) => Math.abs(start.x - x) + Math.abs(door.x - x);
    const crossing = STREET_LINKS.reduce((best, x) => distanceVia(x) < distanceVia(best) ? x : best);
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
