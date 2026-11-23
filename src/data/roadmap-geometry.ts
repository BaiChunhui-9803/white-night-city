import { roadmapCanvasLimit, roadmapSides, type RoadmapAnchor, type RoadmapArrowStyle, type RoadmapEdge,
  type RoadmapGrid, type RoadmapPoint } from './roadmaps.ts';
import { roadmapCoordinate } from './roadmap-diagram.ts';

export type Point = RoadmapPoint;
export type DiagramRectangle = Point & { width: number; height: number };
export type EdgeArrow = { points: Point[]; filled: boolean } | { center: Point; radius: number };
export const roadmapAnchorStops = [.2, .5, .8];
const alignmentStops = [...roadmapAnchorStops, 1 / 3, 2 / 3];

type Axis = keyof Point;
type Guide = { at: number; start: number; end: number };
export type ConnectionGuides = Record<Axis, Guide[]>;
export type ConnectionGuide = Guide & { axis: Axis };

const normals = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const shift = (point: Point, direction: Point, amount: number) => ({ x: point.x + direction.x * amount, y: point.y + direction.y * amount });

export function diagramBounds(boxes: Iterable<DiagramRectangle>): DiagramRectangle | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y, width, height } of boxes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  if (left === Infinity) return;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function anchorPoint(box: DiagramRectangle, anchor: RoadmapAnchor): Point {
  const { side, offset } = anchor;
  const { x, y, width, height } = box;
  if (side === 'top' || side === 'bottom') return { x: x + width * offset, y: y + (side === 'bottom' ? height : 0) };
  return { x: x + (side === 'right' ? width : 0), y: y + height * offset };
}

export function nearestAnchor(box: DiagramRectangle, point: Point, snapDistance = 0) {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const candidates = roadmapSides.map((side): RoadmapAnchor => ({ side, offset: side === 'top' || side === 'bottom'
    ? clamp((point.x - box.x) / box.width) : clamp((point.y - box.y) / box.height) }));
  const anchor = candidates.reduce((nearest, candidate) => distance(point, anchorPoint(box, candidate)) < distance(point, anchorPoint(box, nearest))
    ? candidate : nearest);
  const position = anchorPoint(box, anchor);
  let snapped: RoadmapAnchor | undefined, closest = snapDistance;
  for (const offset of alignmentStops) {
    const option = { side: anchor.side, offset };
    const gap = distance(position, anchorPoint(box, option));
    if (gap <= closest) { snapped = option; closest = gap; }
  }
  return snapped ?? { ...anchor, offset: Math.round(anchor.offset * 1000) / 1000 };
}

function defaultAnchors(from: DiagramRectangle, to: DiagramRectangle): [RoadmapAnchor, RoadmapAnchor] {
  const dx = to.x + to.width / 2 - from.x - from.width / 2;
  const dy = to.y + to.height / 2 - from.y - from.height / 2;
  const separatedX = Math.abs(dx) >= (from.width + to.width) / 2;
  const separatedY = Math.abs(dy) >= (from.height + to.height) / 2;
  const horizontal = separatedX === separatedY ? Math.abs(dx) >= Math.abs(dy) : separatedX;
  const gap = horizontal ? Math.abs(dx) - (from.width + to.width) / 2 : Math.abs(dy) - (from.height + to.height) / 2;
  if (gap < 8) {
    const side = horizontal ? 'top' : 'left';
    return [{ side, offset: .5 }, { side, offset: .5 }];
  }
  const [start, end] = horizontal ? (dx >= 0 ? ['right', 'left'] as const : ['left', 'right'] as const)
    : dy >= 0 ? ['bottom', 'top'] as const : ['top', 'bottom'] as const;
  return [{ side: start, offset: .5 }, { side: end, offset: .5 }];
}

function compact(points: Point[]) {
  const kept: Point[] = [];
  for (const point of points) {
    const previous = kept.at(-1);
    if (previous && distance(point, previous) < 1e-7) continue;
    const earlier = kept.at(-2);
    if (earlier && previous) {
      const dx = previous.x - earlier.x, dy = previous.y - earlier.y;
      const nextX = point.x - previous.x, nextY = point.y - previous.y;
      if (Math.abs(dx * nextY - dy * nextX) < 1e-7 && dx * nextX + dy * nextY > 0) kept.pop();
    }
    kept.push(point);
  }
  return kept;
}

function length(points: Point[]) {
  return points.slice(1).reduce((total, point, index) => total + distance(point, points[index]), 0);
}

function crossesInterior(a: Point, b: Point, box: DiagramRectangle) {
  function interval(start: number, end: number, min: number, max: number) {
    const step = end - start;
    if (!step) return start > min && start < max ? [-Infinity, Infinity] : undefined;
    const first = (min - start) / step, last = (max - start) / step;
    return [Math.min(first, last), Math.max(first, last)];
  }
  const x = interval(a.x, b.x, box.x, box.x + box.width), y = interval(a.y, b.y, box.y, box.y + box.height);
  return !!x && !!y && Math.max(0, x[0], y[0]) < Math.min(1, x[1], y[1]) - 1e-7;
}

function automaticRoute(a: Point, b: Point, from: DiagramRectangle, to: DiagramRectangle) {
  const bounds = diagramBounds([from, to])!;
  const xs = [(a.x + b.x) / 2, bounds.x - 18, bounds.x + bounds.width + 18];
  const ys = [(a.y + b.y) / 2, bounds.y - 18, bounds.y + bounds.height + 18];
  const paths = [
    ...xs.map((x) => [a, { x, y: a.y }, { x, y: b.y }, b]),
    ...ys.map((y) => [a, { x: a.x, y }, { x: b.x, y }, b]),
    ...xs.slice(1).flatMap((x) => ys.slice(1).map((y) => [a, { x, y: a.y }, { x, y }, { x: b.x, y }, b])),
    ...ys.slice(1).flatMap((y) => xs.slice(1).map((x) => [a, { x: a.x, y }, { x, y }, { x, y: b.y }, b])),
  ];
  const clear = (path: Point[]) => path.slice(1).every((end, index) => {
    const start = path[index];
    return !crossesInterior(start, end, from) && !crossesInterior(start, end, to);
  });
  // Stubs keep arrows outside their nodes. The middle of the route can take an outside track when side choices require it.
  return paths.filter(clear).reduce<Point[] | undefined>((best, path) => !best || length(path) < length(best) - 1e-7 ? path : best, undefined)
    ?? paths[0];
}

function middle(points: Point[]) {
  let rest = length(points) / 2;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1], b = points[index];
    const segment = distance(a, b);
    if (segment && rest <= segment) return { x: a.x + (b.x - a.x) * rest / segment, y: a.y + (b.y - a.y) * rest / segment };
    rest -= segment;
  }
  return points[0];
}

function arrow(points: Point[], side: RoadmapAnchor['side'], style: RoadmapArrowStyle): EdgeArrow | undefined {
  if (style === 'none') return;
  const tip = points.at(-1)!;
  const before = points.findLast((point) => distance(tip, point) > 1e-7);
  const size = before ? distance(before, tip) : 0;
  const outward = size ? { x: (before!.x - tip.x) / size, y: (before!.y - tip.y) / size } : normals[side];
  const tangent = { x: -outward.y, y: outward.x };
  const base = shift(tip, outward, style === 'diamond' ? 5 : 8);
  if (style === 'circle') return { center: shift(tip, outward, 4), radius: 4 };
  const wings = [shift(base, tangent, 4), shift(base, tangent, -4)];
  if (style === 'diamond') return { points: [tip, wings[0], shift(tip, outward, 10), wings[1]], filled: true };
  return { points: [wings[0], tip, wings[1]], filled: style === 'triangle' };
}

export function edgeRoute(from: DiagramRectangle, to: DiagramRectangle,
  edge: Pick<RoadmapEdge, 'fromAnchor' | 'toAnchor' | 'bends' | 'startArrow' | 'endArrow'> = {}) {
  const defaults = defaultAnchors(from, to);
  const fromAnchor = edge.fromAnchor ?? defaults[0], toAnchor = edge.toAnchor ?? defaults[1];
  const a = anchorPoint(from, fromAnchor), b = anchorPoint(to, toAnchor);
  const normalA = normals[fromAnchor.side], normalB = normals[toAnchor.side];
  const faceEachOther = normalA.x === -normalB.x && normalA.y === -normalB.y;
  const gap = (b.x - a.x) * normalA.x + (b.y - a.y) * normalA.y;
  // Leave room between opposing leads for a movable segment even when the nodes are close.
  const clearance = faceEachOther && gap >= 0 ? Math.min(12, gap / 3) : 12;
  const leadA = shift(a, normalA, clearance), leadB = shift(b, normalB, clearance);
  let route: Point[];
  if (edge.bends?.length) {
    const stops = [leadA, ...edge.bends, leadB];
    route = [leadA, ...stops.slice(1).flatMap((next, index) => {
      const previous = stops[index];
      if (crossesInterior(previous, next, from) || crossesInterior(previous, next, to)) {
        return automaticRoute(previous, next, from, to).slice(1);
      }
      return [next];
    })];
  } else route = automaticRoute(leadA, leadB, from, to);
  const points = compact([a, ...route, b]);
  const arrows = [arrow([...points].reverse(), fromAnchor.side, edge.startArrow ?? 'none'), arrow(points, toAnchor.side, edge.endArrow ?? 'open')]
    .filter((value): value is EdgeArrow => !!value);
  return { points, label: middle(points), arrows, fromAnchor, toAnchor, leadA, leadB, bends: edge.bends?.length ? edge.bends : points.slice(1, -1) };
}

export function projectOnSegment(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const square = dx * dx + dy * dy;
  const amount = square ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / square)) : 0;
  const nearest = { x: a.x + amount * dx, y: a.y + amount * dy };
  return { point: nearest, distance: distance(nearest, point) };
}

export function connectionGuides(boxes: Iterable<DiagramRectangle>, paths: Iterable<readonly Point[]>, fixed: Point[]) {
  const guides: ConnectionGuides = { x: [], y: [] };
  function add(axis: Axis, at: number, a: number, b: number) {
    if (Math.abs(at) <= roadmapCanvasLimit) guides[axis].push({ at, start: Math.min(a, b), end: Math.max(a, b) });
  }
  for (const { x, y, width, height } of boxes) {
    for (const offset of alignmentStops) {
      add('x', x + width * offset, y, y + height);
      add('y', y + height * offset, x, x + width);
    }
  }
  for (const points of paths) {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      if (a.x === b.x) add('x', a.x, a.y, b.y);
      if (a.y === b.y) add('y', a.y, a.x, b.x);
    }
  }
  for (const { x, y } of fixed) {
    add('x', x, y, y);
    add('y', y, x, x);
  }
  return guides;
}

export function snapConnection(first: Point, last: Point, axes: readonly Axis[], grid: RoadmapGrid,
  scale: number, guides?: ConnectionGuides) {
  const point = { ...first };
  const matches: ConnectionGuide[] = [];
  if (!grid.snap || !guides) return { point, matches };
  for (const axis of axes) {
    const along = axis === 'x' ? 'y' : 'x';
    const start = Math.min(first[along], last[along]), end = Math.max(first[along], last[along]);
    const at = first[axis], onGrid = roadmapCoordinate(at, grid);
    let distance = Math.min(6 / scale, Math.abs(onGrid - at) + 2 / scale);
    let spanGap = Infinity;
    let match: Guide | undefined;
    for (const guide of guides[axis]) {
      const gap = Math.abs(guide.at - at);
      if (gap > distance) continue;
      const alongGap = Math.max(guide.start - end, start - guide.end, 0);
      if (gap === distance && alongGap >= spanGap) continue;
      distance = gap;
      spanGap = alongGap;
      match = guide;
    }
    point[axis] = match?.at ?? onGrid;
    if (match) matches.push({ axis, at: match.at, start: Math.min(start, match.start), end: Math.max(end, match.end) });
  }
  return { point, matches };
}

export function edgeLabelPosition(points: Point[], center: Point, width: number, boxes: DiagramRectangle[]) {
  const midpoints = points.slice(1).map((end, index) => {
    const start = points[index];
    return { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  }).sort((a, b) => distance(center, a) - distance(center, b));
  for (const point of [center, ...midpoints]) {
    const choices = [point, shift(point, { x: 0, y: 1 }, 18),
      { x: point.x - width / 2 - 4, y: point.y + 8 }, { x: point.x + width / 2 + 4, y: point.y + 8 }];
    const clear = choices.find(({ x, y }) => boxes.every((box) =>
      x + width / 2 <= box.x || x - width / 2 >= box.x + box.width || y - 1 <= box.y || y - 16 >= box.y + box.height));
    if (clear) return clear;
  }
  return center;
}
