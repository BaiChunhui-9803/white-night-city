import type { PlaceId } from '../data/world.ts';

export type StreetPoint = { x: number; y: number };
export type StreetRect = StreetPoint & { width: number; height: number };
export type Roof = 'hall' | 'observatory' | 'library' | 'archive' | 'lab' | 'relay' | 'station' | 'house' | 'lantern' | 'gallery' | 'workshop';
export type StreetSite = StreetRect & { id: PlaceId; roof: Roof };

export const streetWidth = 1600;
export const streetHeight = 900;
export const playerRadius = 10;
export const entranceRange = 47;
export const streetSpawn: StreetPoint = { x: 803, y: 527 };

export const streetSites: readonly StreetSite[] = [
  { id: 'research', x: 158, y: 198, width: 152, height: 106, roof: 'hall' },
  { id: 'questions', x: 377, y: 120, width: 144, height: 121, roof: 'observatory' },
  { id: 'publications', x: 556, y: 203, width: 142, height: 108, roof: 'library' },
  { id: 'writing', x: 183, y: 409, width: 160, height: 123, roof: 'archive' },
  { id: 'projects', x: 435, y: 363, width: 159, height: 130, roof: 'lab' },
  { id: 'notes', x: 258, y: 633, width: 145, height: 103, roof: 'hall' },
  { id: 'academic', x: 514, y: 606, width: 155, height: 121, roof: 'relay' },
  { id: 'dispatch', x: 742, y: 353, width: 130, height: 111, roof: 'station' },
  { id: 'about', x: 1036, y: 191, width: 137, height: 119, roof: 'house' },
  { id: 'journal', x: 1267, y: 133, width: 147, height: 115, roof: 'lantern' },
  { id: 'books', x: 1213, y: 350, width: 160, height: 121, roof: 'library' },
  { id: 'interests', x: 972, y: 469, width: 173, height: 116, roof: 'gallery' },
  { id: 'creations', x: 1162, y: 621, width: 177, height: 126, roof: 'workshop' },
  { id: 'links', x: 1414, y: 509, width: 131, height: 117, roof: 'station' },
];

export function streetEntrance(site: StreetSite): StreetPoint {
  return { x: site.x + site.width / 2, y: site.y + site.height + 23 };
}

const tile = 20;
const cols = streetWidth / tile;
const rows = streetHeight / tile;
const clearance = playerRadius + 2;
const walls = streetSites.map(({ x, y, width, height }) => ({
  left: x - clearance, right: x + width + clearance, top: y - clearance, bottom: y + height + clearance,
}));

export function canWalk(point: StreetPoint) {
  return point.x >= clearance && point.x <= streetWidth - clearance && point.y >= clearance && point.y <= streetHeight - clearance
    && !walls.some(({ left, right, top, bottom }) => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom);
}

export function nearestWalkable(point: StreetPoint): StreetPoint {
  const clamped: StreetPoint = {
    x: Math.max(clearance, Math.min(streetWidth - clearance, point.x)),
    y: Math.max(clearance, Math.min(streetHeight - clearance, point.y)),
  };
  if (canWalk(clamped)) return clamped;
  const cell = nearbyCell(clamped, false);
  return cell >= 0 ? center(cell) : { ...streetSpawn };
}

function clearSegment(a: StreetPoint, b: StreetPoint) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return !walls.some(({ left, right, top, bottom }) => {
    if ((!dx && (a.x < left || a.x > right)) || (!dy && (a.y < top || a.y > bottom))) return false;
    const x1 = dx ? (left - a.x) / dx : -Infinity, x2 = dx ? (right - a.x) / dx : Infinity;
    const y1 = dy ? (top - a.y) / dy : -Infinity, y2 = dy ? (bottom - a.y) / dy : Infinity;
    return Math.max(0, Math.min(x1, x2), Math.min(y1, y2)) <= Math.min(1, Math.max(x1, x2), Math.max(y1, y2));
  });
}

const center = (id: number): StreetPoint => ({
  x: (id % cols + .5) * tile, y: (Math.floor(id / cols) + .5) * tile,
});
const open = Array.from({ length: cols * rows }, (_, id) => canWalk(center(id)));

function nearbyCell(point: StreetPoint, exact: boolean) {
  let nearest = -1, distance = Infinity;
  for (let id = 0; id < open.length; id++) {
    if (!open[id]) continue;
    const candidate = center(id);
    const squared = (point.x - candidate.x) ** 2 + (point.y - candidate.y) ** 2;
    if (squared >= distance || exact && !clearSegment(point, candidate)) continue;
    nearest = id;
    distance = squared;
  }
  return nearest;
}

export function walkRoute(from: StreetPoint, to: StreetPoint): StreetPoint[] {
  const exact = canWalk(to);
  if (exact && clearSegment(from, to)) return [to];
  const start = nearbyCell(from, canWalk(from)), destination = nearbyCell(to, exact);
  if (start < 0 || destination < 0) return [];

  const previous = new Int32Array(open.length).fill(-1);
  const pending = [start];
  previous[start] = start;
  for (let head = 0; head < pending.length && previous[destination] < 0; head++) {
    const here = pending[head], col = here % cols;
    const neighbors = [col ? here - 1 : -1, col < cols - 1 ? here + 1 : -1, here - cols, here + cols];
    for (const next of neighbors) {
      if (!open[next] || previous[next] !== -1 || !clearSegment(center(here), center(next))) continue;
      previous[next] = here;
      pending.push(next);
    }
  }
  if (previous[destination] < 0) return [];
  const route = [center(destination)];
  for (let id = destination; id !== start;) {
    id = previous[id];
    route.push(center(id));
  }
  route.reverse();
  if (exact) route.push(to);

  const path: StreetPoint[] = [];
  let anchor = from;
  for (let index = 0; index < route.length; index++) {
    if (index + 1 < route.length && clearSegment(anchor, route[index + 1])) continue;
    anchor = route[index];
    path.push(anchor);
  }
  return path;
}
