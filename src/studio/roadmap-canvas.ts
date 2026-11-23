import { defaultRoadmapGrid, defaultRoadmapNodeSize, roadmapBendLimit, roadmapCanvasLimit, roadmapEdgeCaption, roadmapNodeTitle,
  type RoadmapAnchor, type RoadmapDiagram, type RoadmapEdge, type RoadmapGrid, type RoadmapNode } from '../data/roadmaps';
import { resizeRoadmapNode, roadmapCoordinate, roadmapNodeSize } from '../data/roadmap-diagram';
import { anchorPoint, connectionGuides, diagramBounds, edgeLabelPosition, edgeRoute, nearestAnchor, projectOnSegment, snapConnection,
  type ConnectionGuide, type ConnectionGuides, type DiagramRectangle, type Point } from '../data/roadmap-geometry';
import { element } from '../scripts/render-record';
import { readRoadmapFonts } from './roadmap-fonts';
import { createRoadmapCard, paintRoadmapCard } from './roadmap-node-view';

const drawerHeight = 305;
const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const includes = (box: DiagramRectangle, point: Point) => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
const overlaps = (a: DiagramRectangle, b: DiagramRectangle) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

type Route = ReturnType<typeof edgeRoute>;
type Port = { id: string; anchor: RoadmapAnchor };
type Hit = { edge: RoadmapEdge; route: Route; index: number; point: Point };
type DragAction =
  | { kind: 'pan'; origin: Point }
  | { kind: 'move' | 'resize' | 'drawer'; node: RoadmapNode; origin: Point }
  | { kind: 'link'; port: Port }
  | { kind: 'anchor'; edge: RoadmapEdge; end: 'fromAnchor' | 'toAnchor'; box: DiagramRectangle }
  | { kind: 'bend'; edge: RoadmapEdge; route: Route; index: number }
  | { kind: 'segment'; hit: Hit };
type Drag = { pointer: number; client: Point; scale: number; moved: boolean; action: DragAction; guides?: ConnectionGuides };
type CanvasState = { owner: string | null; expanded: ReadonlySet<string>; connecting: boolean; readOnly: boolean;
  selectedEdge: string | null; grid: RoadmapGrid };
type CanvasActions = {
  select: (id: string) => void;
  selectEdge: (id: string | null, owner: string | null) => void;
  connect: (owner: string | null, from: Port, to: Port) => void;
  changed: () => void;
  toggle: (id: string) => void;
  open: (id: string) => void;
};
interface Canvas {
  view: HTMLDivElement;
  level: (id: string | null) => Canvas | undefined;
  placement: (size?: Pick<DiagramRectangle, 'width' | 'height'>) => Point;
  focus: (id: string) => void;
  revealDrawer: (id: string) => void;
  center: () => void;
  zoomBy: (factor: number) => void;
  redraw: () => void;
  update: (diagram: RoadmapDiagram, id: string | null, options: CanvasState) => void;
  dispose: () => void;
}
type Card = ReturnType<typeof createRoadmapCard> & { child?: Canvas };

function trace(ctx: CanvasRenderingContext2D, points: Point[]) {
  const [start, ...rest] = points;
  ctx.moveTo(start.x, start.y);
  for (const point of rest) ctx.lineTo(point.x, point.y);
}

export function roadmapCanvas(actions: CanvasActions, inline = false): Canvas {
  const view = element('div', 'roadmap-viewport');
  view.dataset.inline = String(inline);
  view.setAttribute('role', 'region');
  view.tabIndex = 0;
  const surface = element('div', 'roadmap-surface');
  const lines = element('canvas', 'roadmap-lines');
  lines.setAttribute('aria-hidden', 'true');
  const nodes = element('div', 'roadmap-nodes');
  const handles = element('div', 'roadmap-edge-handles');
  nodes.append(handles);
  const empty = element('p', 'roadmap-empty', 'Add a node or start with the writing outline.');
  const zoomLabel = element('span', 'roadmap-zoom', '100%');
  zoomLabel.title = 'Canvas zoom';
  surface.append(lines, nodes, empty, zoomLabel);
  view.append(surface);

  const cards = new Map<string, Card>();
  const positions = new Map<string, DiagramRectangle>(), drawers = new Map<string, DiagramRectangle>();
  const routes = new Map<string, Route>();
  let graph: RoadmapDiagram | undefined;
  let grid = defaultRoadmapGrid;
  let owner: string | null = null, selected: string | null = null, selectedEdge: string | null = null;
  let hoveredEdge: string | null = null, portOwner: string | null = null;
  let connecting = false, readOnly = false, frame = 0;
  let gesture: Drag | undefined, suppressClick = false;
  let wire: { start: Port; point: Point; end?: Port } | undefined;
  let activeGuides: ConnectionGuide[] = [];
  let offset: Point = { x: 0, y: 0 }, zoom = 1, centerOnResize = inline;

  const alignUp = (value: number) => grid.snap ? Math.ceil(value / grid.size) * grid.size : value;
  const snap = (point: Point) => ({ x: roadmapCoordinate(point.x, grid), y: roadmapCoordinate(point.y, grid) });
  const inheritedScale = (rect = view.getBoundingClientRect()) => (view.offsetWidth && rect.width / view.offsetWidth) || 1;
  const screenScale = () => zoom * inheritedScale();

  function viewportPoint(event: MouseEvent) {
    const rect = view.getBoundingClientRect(), scale = inheritedScale(rect);
    return { x: (event.clientX - rect.left) / scale - view.clientLeft, y: (event.clientY - rect.top) / scale - view.clientTop };
  }

  function graphPoint(event: MouseEvent) {
    const cursor = viewportPoint(event);
    return { x: (cursor.x - offset.x) / zoom, y: (cursor.y - offset.y) / zoom };
  }

  function updateView() {
    nodes.style.transform = 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')';
    nodes.style.setProperty('--roadmap-handle-scale', String(Math.min(3.5, 1 / screenScale())));
    let spacing = grid.size * zoom;
    // Show coarser lines at small scales while retaining the snap grid in graph units.
    while (spacing < 8) spacing *= 2;
    surface.style.backgroundSize = spacing + 'px ' + spacing + 'px';
    surface.style.backgroundPosition = offset.x % spacing + 'px ' + offset.y % spacing + 'px';
    zoomLabel.textContent = percent.format(zoom);
    schedule();
  }

  function zoomAt(factor: number, point: Point) {
    const next = Math.min(3, Math.max(Math.min(.12, zoom), zoom * factor));
    if (next === zoom) return;
    const ratio = next / zoom;
    offset = { x: point.x + (offset.x - point.x) * ratio, y: point.y + (offset.y - point.y) * ratio };
    zoom = next;
    showPorts(null);
    hover(null);
    updateView();
    for (const card of cards.values()) card.child?.redraw();
  }

  function fit(box: DiagramRectangle, maxScale: number) {
    const width = view.clientWidth, height = view.clientHeight;
    if (!width || !height) return;
    zoom = Math.min(maxScale, Math.max(1, width - 48) / box.width, Math.max(1, height - 48) / box.height);
    offset = { x: width / 2 - (box.x + box.width / 2) * zoom, y: height / 2 - (box.y + box.height / 2) * zoom };
    updateView();
    for (const card of cards.values()) card.child?.redraw();
  }

  function reveal(box: DiagramRectangle) {
    const x = box.x * zoom + offset.x, y = box.y * zoom + offset.y;
    if (x < 0 || y < 0 || x + box.width * zoom > view.clientWidth || y + box.height * zoom > view.clientHeight) fit(box, zoom);
  }

  function center() {
    const extent = [...positions.values(), ...drawers.values()];
    for (const { points } of routes.values()) for (const point of points) extent.push({ ...point, width: 0, height: 0 });
    const bounds = diagramBounds(extent);
    if (bounds) fit(bounds, 1);
    else {
      offset = { x: 0, y: 0 };
      zoom = 1;
      updateView();
    }
  }

  function arrange() {
    if (!graph) return;
    positions.clear();
    drawers.clear();
    const width = alignUp(Math.max(defaultRoadmapNodeSize.width, Math.min(540, Math.max(view.clientWidth - 30, defaultRoadmapNodeSize.width))));
    const height = alignUp(drawerHeight);
    const gap = Math.max(10, alignUp(10));
    for (const node of graph.nodes) {
      const card = cards.get(node.id)!;
      const box = { x: node.x, y: node.y, ...roadmapNodeSize(node) };
      positions.set(node.id, box);
      card.slot.style.left = box.x + 'px';
      card.slot.style.top = box.y + 'px';
      card.slot.style.width = box.width + 'px';
      card.slot.style.height = box.height + 'px';
      card.slot.style.setProperty('--roadmap-node-height', box.height + 'px');
      card.slot.toggleAttribute('data-compact', box.height < 52);
    }
    for (const node of graph.nodes) {
      const card = cards.get(node.id)!;
      if (!card.child) continue;
      const parent = positions.get(node.id)!;
      const place = node.subdiagramPosition;
      let drawer: DiagramRectangle;
      if (place) drawer = { x: parent.x + place.x, y: parent.y + place.y, width, height };
      else {
        const obstacles = [...positions.values(), ...drawers.values()];
        const options = [
          { x: parent.x, y: alignUp(parent.y + parent.height + gap) },
          { x: alignUp(parent.x + parent.width + gap), y: parent.y },
          { x: parent.x, y: parent.y - height - gap },
          { x: parent.x - width - gap, y: parent.y },
        ].map((point) => ({ ...point, width, height }));
        drawer = options.find((option) => obstacles.every((other) => !overlaps(option, other))) ??
          { x: alignUp(Math.max(...obstacles.map((box) => box.x + box.width)) + gap), y: parent.y, width, height };
      }
      drawers.set(node.id, drawer);
      card.drawer.style.left = drawer.x - node.x + 'px';
      card.drawer.style.top = drawer.y - node.y + 'px';
      card.drawer.style.width = drawer.width + 'px';
      card.drawer.style.height = drawer.height + 'px';
    }
    routes.clear();
    for (const edge of graph.edges) {
      const from = positions.get(edge.from), to = positions.get(edge.to);
      if (from && to) routes.set(edge.id, edgeRoute(from, to, edge));
    }
    drawHandles();
    schedule();
  }

  function draw() {
    frame = 0;
    const ctx = lines.getContext('2d');
    if (!ctx || !graph) return;
    const width = view.clientWidth, height = view.clientHeight;
    const scale = Math.max(.75, Math.min(3, (devicePixelRatio || 1) * inheritedScale()));
    if (lines.width !== Math.ceil(width * scale)) lines.width = Math.ceil(width * scale);
    if (lines.height !== Math.ceil(height * scale)) lines.height = Math.ceil(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(offset.x, offset.y);
    ctx.scale(zoom, zoom);
    if (activeGuides.length) {
      const pixel = 1 / screenScale();
      ctx.strokeStyle = '#87d6c5';
      ctx.lineWidth = pixel;
      ctx.setLineDash([4 * pixel, 4 * pixel]);
      ctx.beginPath();
      for (const { axis, at, start, end } of activeGuides) {
        const a = start - 12 * pixel, b = end + 12 * pixel;
        if (axis === 'x') trace(ctx, [{ x: at, y: a }, { x: at, y: b }]);
        else trace(ctx, [{ x: a, y: at }, { x: b, y: at }]);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.font = '11px ' + readRoadmapFonts(view).edge;
    ctx.textAlign = 'center';
    const obstacles = [...positions.values(), ...drawers.values()];
    const focused = graph.edges.find(({ id }) => id === selectedEdge);
    for (const edge of focused ? [...graph.edges.filter(({ id }) => id !== focused.id), focused] : graph.edges) {
      const route = routes.get(edge.id);
      if (!route) continue;
      const highlighted = edge.id === selectedEdge;
      const adjacent = edge.from === selected || edge.to === selected || edge.id === hoveredEdge;
      ctx.fillStyle = ctx.strokeStyle = highlighted ? '#f1bc7d' : adjacent ? '#c8b382' : '#84ab9e';
      ctx.lineWidth = highlighted ? 2.4 : adjacent ? 1.9 : 1.3;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      trace(ctx, route.points);
      ctx.stroke();
      for (const shape of route.arrows) {
        ctx.beginPath();
        if ('center' in shape) {
          ctx.arc(shape.center.x, shape.center.y, shape.radius, 0, 2 * Math.PI);
          ctx.fill();
        } else {
          trace(ctx, shape.points);
          if (shape.filled) { ctx.closePath(); ctx.fill(); }
          else ctx.stroke();
        }
      }
      const label = roadmapEdgeCaption(edge.label);
      if (label) {
        const labelWidth = ctx.measureText(label).width;
        const { x, y } = edgeLabelPosition(route.points, route.label, labelWidth + 8, obstacles);
        ctx.fillStyle = '#101c21';
        ctx.fillRect(x - labelWidth / 2 - 4, y - 16, labelWidth + 8, 15);
        ctx.fillStyle = '#c9dcd2';
        ctx.fillText(label, x, y - 5);
      }
    }
    if (wire) {
      const from = positions.get(wire.start.id);
      const to = wire.end && positions.get(wire.end.id);
      if (!from) return;
      const points = wire.end && to ? edgeRoute(from, to, { fromAnchor: wire.start.anchor, toAnchor: wire.end.anchor }).points
        : [anchorPoint(from, wire.start.anchor), wire.point];
      ctx.strokeStyle = '#b0e7cb';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      trace(ctx, points);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function schedule() { if (!frame) frame = requestAnimationFrame(draw); }

  function hitConnection(point: Point): Hit | undefined {
    let best = 8 / screenScale();
    let hit: Hit | undefined;
    for (const edge of graph?.edges ?? []) {
      const route = routes.get(edge.id);
      if (!route) continue;
      for (let index = 1; index < route.points.length; index++) {
        const nearest = projectOnSegment(point, route.points[index - 1], route.points[index]);
        if (nearest.distance < best || (nearest.distance === best && edge.id === selectedEdge)) {
          best = nearest.distance;
          hit = { edge, route, index, point: nearest.point };
        }
      }
    }
    return hit;
  }

  function setBends(edge: RoadmapEdge, route: Route, points: Point[]) {
    if (points.length > roadmapBendLimit) return;
    const bounded = (at: number) => Math.max(-roadmapCanvasLimit, Math.min(roadmapCanvasLimit, at));
    const bends = points.map(({ x, y }) => ({ x: bounded(x), y: bounded(y) })).filter((point, index, list) => index === 0 ||
      point.x !== list[index - 1].x || point.y !== list[index - 1].y);
    edge.fromAnchor ??= route.fromAnchor;
    edge.toAnchor ??= route.toAnchor;
    if (bends.length) edge.bends = bends;
    else delete edge.bends;
  }

  function drawHandles() {
    handles.replaceChildren();
    const edge = graph?.edges.find(({ id }) => id === selectedEdge), route = edge && routes.get(edge.id);
    if (!edge || !route || readOnly || connecting) return;
    function handle(name: string, point: Point, type: string, index?: number) {
      const button = element('button', 'roadmap-edge-handle');
      button.type = 'button';
      button.dataset.edgeHandle = type;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.style.left = point.x + 'px';
      button.style.top = point.y + 'px';
      if (index !== undefined) button.dataset.index = String(index);
      handles.append(button);
      return button;
    }
    handle('Move start anchor', route.points[0], 'fromAnchor');
    handle('Move end anchor', route.points.at(-1)!, 'toAnchor');
    route.bends.forEach((point, index) => {
      const control = handle('Move bend ' + (index + 1), point, 'bend', index);
      control.title += ' (Delete to remove)';
      control.addEventListener('keydown', (event) => {
        if (event.key !== 'Delete') return;
        event.preventDefault();
        event.stopPropagation();
        setBends(edge, route, route.bends.filter((_, at) => at !== index));
        arrange();
        actions.changed();
        view.focus({ preventScroll: true });
      });
    });
  }

  function overSurface(target: Element | null) {
    return target?.closest('.roadmap-viewport') === view
      && target.closest('.roadmap-inline-diagram')?.closest('.roadmap-viewport') !== view;
  }

  function portNear(point: Point, allowInside: boolean, excluded?: string) {
    const scale = screenScale(), tolerance = (allowInside ? 16 : 12) / scale;
    let result: Port | undefined, best = tolerance;
    for (const [id, box] of positions) {
      if (id === excluded) continue;
      const projected = anchorPoint(box, nearestAnchor(box, point));
      const distance = allowInside && includes(box, point) ? 0 : Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance <= best) { result = { id, anchor: nearestAnchor(box, point, 6 / scale) }; best = distance; }
    }
    return result;
  }

  function showPorts(id: string | null) {
    if (id === portOwner) return;
    if (portOwner) cards.get(portOwner)?.slot.removeAttribute('data-show-ports');
    portOwner = id;
    if (id) cards.get(id)?.slot.setAttribute('data-show-ports', '');
  }

  function hover(id: string | null) {
    if (id === hoveredEdge) return;
    hoveredEdge = id;
    view.toggleAttribute('data-edge-hover', !!id);
    schedule();
  }

  function actionFor(target: Element, event: PointerEvent): DragAction | undefined {
    const grip = target.closest<HTMLElement>('.roadmap-drawer-grip');
    if (grip?.closest('.roadmap-viewport') === view && !readOnly && event.button === 0) {
      const node = graph!.nodes.find(({ id }) => id === grip.dataset.drawer);
      const drawer = node && drawers.get(node.id);
      if (node && drawer) return { kind: 'drawer', node, origin: { x: drawer.x - node.x, y: drawer.y - node.y } };
    }
    if (!overSurface(target) || target.closest('.roadmap-subdiagram-toggle')) return;
    if (event.button === 1) return { kind: 'pan', origin: offset };
    const port = target.closest<HTMLElement>('[data-port]');
    if (port && !readOnly && !connecting) return { kind: 'link',
      port: { id: port.dataset.node!, anchor: { side: port.dataset.port as RoadmapAnchor['side'], offset: Number(port.dataset.offset) } } };
    const handle = target.closest<HTMLElement>('[data-edge-handle]');
    const edge = graph!.edges.find(({ id }) => id === selectedEdge);
    const route = edge && routes.get(edge.id);
    if (handle && edge && route && !readOnly) {
      const end = handle.dataset.edgeHandle;
      if (end === 'bend') return { kind: 'bend', edge, route, index: Number(handle.dataset.index) };
      if (end === 'fromAnchor' || end === 'toAnchor') {
        const box = positions.get(end === 'fromAnchor' ? edge.from : edge.to)!;
        return { kind: 'anchor', edge, end, box };
      }
    }
    const resize = target.closest<HTMLElement>('.roadmap-node-resize');
    const control = resize ?? target.closest<HTMLElement>('.roadmap-node');
    const node = graph!.nodes.find(({ id }) => id === control?.dataset.node);
    if (node) {
      if (readOnly || connecting) return;
      const size = roadmapNodeSize(node);
      return resize ? { kind: 'resize', node, origin: { x: size.width, y: size.height } } : { kind: 'move', node, origin: { x: node.x, y: node.y } };
    }
    if (event.pointerType === 'touch') return;
    const hit = !connecting && !readOnly && hitConnection(graphPoint(event));
    if (hit) {
      if (selectedEdge !== hit.edge.id) actions.selectEdge(hit.edge.id, owner);
      return { kind: 'segment', hit };
    }
    return { kind: 'pan', origin: offset };
  }

  function guidesFor(action: DragAction) {
    if (!grid.snap || (action.kind !== 'bend' && action.kind !== 'segment')) return;
    const { edge, route, index } = action.kind === 'segment' ? action.hit : action;
    const { points } = route;
    const paths = [...routes].flatMap(([id, route]) => id === edge.id ? [] : [route.points]);
    const fixed = [points[0], points.at(-1)!];
    if (action.kind === 'segment') paths.push(points.slice(0, index - 1), points.slice(index + 1));
    else fixed.push(...route.bends.filter((_, at) => at !== index));
    return connectionGuides(positions.values(), paths, fixed);
  }

  function alignDrag(drag: Drag, event: PointerEvent, first: Point, last: Point, axes: (keyof Point)[]) {
    const { point, matches } = snapConnection(first, last, axes, grid, drag.scale, event.altKey ? undefined : drag.guides);
    activeGuides = matches;
    return point;
  }

  function moveDrag(current: Drag, event: PointerEvent, delta: Point) {
    const { action } = current;
    if (action.kind === 'link') {
      const point = graphPoint(event);
      const target = document.elementFromPoint(event.clientX, event.clientY);
      wire = { start: action.port, point, end: overSurface(target) ? portNear(point, true, action.port.id) : undefined };
      showPorts(wire.end?.id ?? action.port.id);
      schedule();
      return;
    }
    if (action.kind === 'pan') {
      offset = { x: action.origin.x + delta.x, y: action.origin.y + delta.y };
      updateView();
      return;
    }
    switch (action.kind) {
      case 'resize':
        resizeRoadmapNode(action.node, action.origin.x + delta.x, action.origin.y + delta.y, grid);
        break;
      case 'move':
        Object.assign(action.node, snap({ x: action.origin.x + delta.x, y: action.origin.y + delta.y }));
        break;
      case 'drawer':
        action.node.subdiagramPosition = snap({ x: action.origin.x + delta.x, y: action.origin.y + delta.y });
        break;
      case 'anchor':
        action.edge[action.end] = nearestAnchor(action.box, graphPoint(event), 7 / screenScale());
        break;
      case 'bend': {
        const bends = [...action.route.bends], point = bends[action.index];
        const moved = { x: point.x + delta.x, y: point.y + delta.y };
        bends[action.index] = alignDrag(current, event, moved, moved, ['x', 'y']);
        setBends(action.edge, action.route, bends);
        break;
      }
      case 'segment': {
        const { edge, route, index } = action.hit, { points } = route;
        const before = points[index - 1], after = points[index];
        const start = index === 1 ? route.leadA : before;
        const end = index === points.length - 1 ? route.leadB : after;
        const vertical = before.x === after.x, horizontal = before.y === after.y;
        const dx = horizontal ? 0 : delta.x, dy = vertical ? 0 : delta.y;
        const first = { x: start.x + dx, y: start.y + dy }, last = { x: end.x + dx, y: end.y + dy };
        const aligned = alignDrag(current, event, first, last, vertical ? ['x'] : horizontal ? ['y'] : ['x', 'y']);
        const other = { x: horizontal ? end.x : aligned.x + (end.x - start.x),
          y: vertical ? end.y : aligned.y + (end.y - start.y) };
        setBends(edge, route, [...points.slice(1, index - 1), aligned, other, ...points.slice(index + 1, -1)]);
        break;
      }
    }
    arrange();
  }

  const resize = new ResizeObserver(() => {
    arrange();
    if (centerOnResize && view.clientWidth && view.clientHeight) {
      centerOnResize = false;
      center();
    }
  });
  resize.observe(view);
  view.addEventListener('wheel', (event) => {
    if (!overSurface(event.target as Element)) return;
    event.preventDefault();
    if (gesture || !event.deltaY) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
    zoomAt(Math.exp(-event.deltaY * unit * .0018), viewportPoint(event));
  }, { passive: false });
  view.addEventListener('pointerdown', (event) => {
    if (!graph || gesture || ![0, 1].includes(event.button)) return;
    const action = actionFor(event.target as Element, event);
    if (!action) return;
    suppressClick = false;
    if (event.button === 1 || action.kind === 'link') event.preventDefault();
    gesture = { pointer: event.pointerId, client: { x: event.clientX, y: event.clientY }, scale: action.kind === 'pan' ? inheritedScale() : screenScale(),
      moved: false, action, guides: guidesFor(action) };
    if (action.kind === 'link') {
      wire = { start: action.port, point: graphPoint(event) };
      view.setPointerCapture(event.pointerId);
      schedule();
    }
  });
  view.addEventListener('pointermove', (event) => {
    if (!gesture) {
      const target = event.target as Element, inside = overSurface(target);
      const point = graphPoint(event);
      showPorts(inside && !readOnly && !connecting && !target.closest('[data-edge-handle]') ? portNear(point, false)?.id ?? null : null);
      hover(inside && !connecting && !target.closest('button') ? hitConnection(point)?.edge.id ?? null : null);
      return;
    }
    if (gesture.pointer !== event.pointerId) return;
    const x = event.clientX - gesture.client.x, y = event.clientY - gesture.client.y;
    if (!gesture.moved && Math.hypot(x, y) < 4) return;
    if (!gesture.moved && !view.hasPointerCapture(event.pointerId)) view.setPointerCapture(event.pointerId);
    hover(null);
    if (gesture.action.kind !== 'link') showPorts(null);
    gesture.moved = true;
    view.dataset.dragging = gesture.action.kind;
    moveDrag(gesture, event, { x: x / gesture.scale, y: y / gesture.scale });
  });
  function finish(event: PointerEvent) {
    if (event.pointerId !== gesture?.pointer) return;
    const { moved, action } = gesture;
    const pending = wire;
    gesture = undefined;
    wire = undefined;
    if (activeGuides.length) {
      activeGuides = [];
      schedule();
    }
    delete view.dataset.dragging;
    suppressClick = action.kind === 'link' || moved;
    if (pending) {
      showPorts(null);
      schedule();
      if (moved && event.type === 'pointerup' && pending.end) actions.connect(owner, pending.start, pending.end);
    } else if (moved && action.kind !== 'pan') actions.changed();
  }
  view.addEventListener('pointerup', finish);
  view.addEventListener('pointercancel', finish);
  view.addEventListener('lostpointercapture', finish);
  view.addEventListener('pointerleave', (event) => {
    hover(null);
    if (!view.hasPointerCapture(event.pointerId)) { showPorts(null); finish(event); }
  });
  view.addEventListener('click', (event) => {
    const target = event.target as Element;
    if (!overSurface(target) || target.closest('button') || connecting) return;
    if (suppressClick) { suppressClick = false; return; }
    actions.selectEdge(hitConnection(graphPoint(event))?.edge.id ?? null, owner);
    view.focus({ preventScroll: true });
  });
  view.addEventListener('dblclick', (event) => {
    const target = event.target as Element;
    if (!overSurface(target) || target.closest('button') || connecting || readOnly) return;
    const hit = hitConnection(graphPoint(event));
    if (!hit || hit.route.points.length - 1 > roadmapBendLimit) return;
    const { edge, route, index } = hit;
    setBends(edge, route, [...route.points.slice(1, index), hit.point, ...route.points.slice(index, -1)]);
    arrange();
    actions.changed();
  });

  const canvas: Canvas = {
    view,
    level(id) {
      if (owner === id) return canvas;
      for (const card of cards.values()) {
        const found = card.child?.level(id);
        if (found) return found;
      }
    },
    placement(size = defaultRoadmapNodeSize) {
      const left = (24 - offset.x) / zoom, top = (24 - offset.y) / zoom;
      const { width, height } = size;
      const columns = [roadmapCoordinate(left, grid)];
      const step = alignUp(width + 32);
      if (view.clientWidth >= (step + width) * zoom + 48) columns.push(roadmapCoordinate(left + step, grid));
      const boxes = [...positions.values(), ...drawers.values()].sort((a, b) => a.y - b.y);
      const places = columns.map((x) => {
        let y = roadmapCoordinate(top, grid);
        for (const box of boxes) if (overlaps(box, { x, y, width, height })) y = alignUp(box.y + box.height + 24);
        return { x, y: roadmapCoordinate(y, grid) };
      });
      return places.reduce((best, point) => point.y < best.y ? point : best);
    },
    focus(id) {
      const box = positions.get(id);
      if (box) reveal(box);
      cards.get(id)?.button.focus({ preventScroll: true });
    },
    revealDrawer(id) {
      const box = drawers.get(id);
      if (box) reveal(box);
    },
    center,
    zoomBy(factor) { zoomAt(factor, { x: view.clientWidth / 2, y: view.clientHeight / 2 }); },
    redraw() { updateView(); for (const card of cards.values()) card.child?.redraw(); },
    update(diagram, id, options) {
      graph = diagram;
      grid = options.grid;
      owner = options.owner;
      selected = id;
      selectedEdge = options.selectedEdge;
      connecting = options.connecting;
      readOnly = options.readOnly;
      if (readOnly || connecting) showPorts(null);
      view.dataset.gridSnap = String(grid.snap);
      view.setAttribute('aria-label', owner ? 'Subdiagram canvas' : 'Research diagram');
      const present = new Set(diagram.nodes.map(({ id }) => id));
      for (const [key, card] of cards) if (!present.has(key)) {
        if (portOwner === key) showPorts(null);
        card.child?.dispose(); card.slot.remove(); cards.delete(key);
      }
      for (const node of diagram.nodes) {
        let card = cards.get(node.id);
        if (!card) {
          const next = createRoadmapCard(node.id);
          next.button.addEventListener('click', (event) => {
            if (suppressClick && event.detail) { suppressClick = false; return; }
            actions.select(node.id);
          });
          function arrow(event: KeyboardEvent, mode: 'move' | 'resize' | 'drawer') {
            const direction = directions[event.key];
            if (readOnly || connecting || !direction) return;
            const current = graph!.nodes.find((item) => item.id === node.id)!;
            const step = grid.snap ? grid.size : 12;
            const [dx, dy] = direction.map((value) => value * step);
            event.preventDefault();
            if (mode === 'resize') {
              const { width, height } = roadmapNodeSize(current);
              resizeRoadmapNode(current, width + dx, height + dy, grid);
            } else if (mode === 'drawer') {
              const drawer = drawers.get(current.id)!;
              current.subdiagramPosition = snap({ x: drawer.x - current.x + dx, y: drawer.y - current.y + dy });
            } else Object.assign(current, snap({ x: current.x + dx, y: current.y + dy }));
            arrange();
            actions.changed();
          }
          next.button.addEventListener('keydown', (event) => arrow(event, 'move'));
          next.resize.addEventListener('keydown', (event) => arrow(event, 'resize'));
          next.grip.addEventListener('keydown', (event) => arrow(event, 'drawer'));
          next.toggle.addEventListener('click', () => actions.toggle(node.id));
          next.open.addEventListener('click', () => actions.open(node.id));
          card = next;
          cards.set(node.id, card);
          nodes.insertBefore(card.slot, handles);
        }
        paintRoadmapCard(card, node, id === node.id);
        const name = roadmapNodeTitle(node);
        card.resize.hidden = id !== node.id || readOnly || connecting;
        card.resize.title = 'Resize ' + name;
        card.resize.setAttribute('aria-label', card.resize.title);
        const open = !!node.subdiagram && options.expanded.has(node.id);
        card.slot.dataset.subdiagram = String(!!node.subdiagram);
        card.slot.toggleAttribute('data-drawer-open', open);
        card.toggle.hidden = !node.subdiagram;
        card.toggle.textContent = open ? '−' : '+';
        card.toggle.title = (open ? 'Collapse' : 'Expand') + ' subdiagram of ' + name;
        card.toggle.setAttribute('aria-label', card.toggle.title);
        card.toggle.setAttribute('aria-expanded', String(open));
        card.drawer.hidden = !open;
        card.grip.disabled = readOnly;
        if (open && node.subdiagram) {
          card.caption.textContent = 'Subdiagram · ' + node.subdiagram.nodes.length + (node.subdiagram.nodes.length === 1 ? ' node' : ' nodes');
          card.open.setAttribute('aria-label', 'Open subdiagram of ' + name);
          if (!card.child) {
            card.child = roadmapCanvas(actions, true);
            card.drawer.append(card.child.view);
          }
          card.child.update(node.subdiagram, id, { ...options, owner: node.id });
        } else if (card.child) {
          card.child.dispose();
          card.child.view.remove();
          card.child = undefined;
        }
      }
      empty.textContent = readOnly ? 'This version has an empty diagram.' : 'Add a node or start with the writing outline.';
      empty.hidden = !!diagram.nodes.length;
      view.dataset.connecting = String(connecting);
      if (hoveredEdge && !diagram.edges.some(({ id }) => id === hoveredEdge)) hover(null);
      arrange();
      updateView();
    },
    dispose() { resize.disconnect(); cancelAnimationFrame(frame); for (const card of cards.values()) card.child?.dispose(); },
  };
  return canvas;
}
