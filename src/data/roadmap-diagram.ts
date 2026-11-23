import { defaultRoadmapNodeSize, minimumRoadmapNodeSize, roadmapArrowStyles, roadmapBendLimit, roadmapBorderStyles,
  roadmapCanvasLimit, roadmapFontSize, roadmapGridSize, roadmapId, roadmapImageId, roadmapKinds, roadmapSides, roadmapTableLimits,
  type RoadmapAnchor, type RoadmapArrowStyle, type RoadmapBorderStyle, type RoadmapDiagram, type RoadmapEdge, type RoadmapGrid,
  type RoadmapKind, type RoadmapNode, type RoadmapNodeStyle } from './roadmaps.ts';

const asObject = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const clipboardType = 'white-night-city-roadmap-node';

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) throw new Error('A roadmap field is invalid or too long.');
  return value;
}

function id(value: unknown) {
  if (typeof value !== 'string' || !roadmapId.test(value)) throw new Error('A diagram entry has an invalid ID.');
  return value;
}

function boundedCoordinate(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > roadmapCanvasLimit) throw new Error('A node lies outside the canvas.');
  return value;
}

function position(value: unknown, grid?: RoadmapGrid) {
  const coordinate = boundedCoordinate(value);
  return grid ? roadmapCoordinate(coordinate, grid) : Math.round(coordinate);
}

function point(value: unknown, grid?: RoadmapGrid) {
  const { x, y } = asObject(value);
  return { x: position(x, grid), y: position(y, grid) };
}

function color(value: unknown) {
  const hex = text(value, 7).toLowerCase();
  if (!/^#[a-f0-9]{6}$/.test(hex)) throw new Error('Choose a valid node color.');
  return hex;
}

function appearance(value: unknown): RoadmapNodeStyle {
  const raw = asObject(value);
  const style: RoadmapNodeStyle = {};
  if (raw.borderColor !== undefined) style.borderColor = color(raw.borderColor);
  if (raw.textColor !== undefined) style.textColor = color(raw.textColor);
  if (raw.background !== undefined) style.background = raw.background === 'transparent' ? raw.background : color(raw.background);
  if (raw.borderStyle !== undefined) {
    if (!roadmapBorderStyles.includes(raw.borderStyle as RoadmapBorderStyle)) throw new Error('Choose a valid border style.');
    style.borderStyle = raw.borderStyle as RoadmapBorderStyle;
  }
  if (raw.fontSize !== undefined) {
    const size = raw.fontSize;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < roadmapFontSize.min || size > roadmapFontSize.max) {
      throw new Error('Choose a valid node font size.');
    }
    style.fontSize = size;
  }
  return style;
}

function anchor(value: unknown): RoadmapAnchor {
  const raw = asObject(value), offset = raw.offset, side = raw.side as RoadmapAnchor['side'];
  if (!roadmapSides.includes(side) || typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0 || offset > 1) {
    throw new Error('Choose an anchor on the node border.');
  }
  return { side, offset };
}

function arrow(value: unknown): RoadmapArrowStyle {
  if (typeof value !== 'string' || !Object.hasOwn(roadmapArrowStyles, value)) throw new Error('Choose a valid arrow style.');
  return value as RoadmapArrowStyle;
}

export function validateRoadmapTable(value: unknown) {
  const { rows, columns, cellLength } = roadmapTableLimits;
  if (!Array.isArray(value) || value.length > rows || value.some((row) => !Array.isArray(row) || row.length > columns)) {
    throw new Error(`A table can contain up to ${rows} rows and ${columns} columns.`);
  }
  return value.map((row: unknown[]) => row.map((cell) => {
    if (typeof cell !== 'string' || cell.length > cellLength) throw new Error(`Keep each table cell within ${cellLength} characters.`);
    return cell;
  }));
}

export function parseRoadmapTable(value: string) {
  if (!value.trim()) return [];
  const source = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').replace(/\n$/, '');
  const delimiter = source.includes('\t') ? '\t' : ',';
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"' && (quoted || !cell)) {
      if (quoted && source[index + 1] === '"') { cell += '"'; index++; }
      else quoted = !quoted;
    } else if (!quoted && (character === delimiter || character === '\n')) {
      rows.at(-1)!.push(cell);
      cell = '';
      if (character === '\n') rows.push([]);
    } else cell += character;
  }
  if (quoted) throw new Error('Close the quoted table cell.');
  rows.at(-1)!.push(cell);
  return validateRoadmapTable(rows);
}

export function formatRoadmapTable(rows: string[][]) {
  return rows.map((row) => row.map((cell) => /[",\t\n\r]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell).join('\t')).join('\n');
}

function dimension(value: unknown, minimum: number, fallback: number, grid?: RoadmapGrid) {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > roadmapCanvasLimit)) {
    throw new Error('A node has an invalid size.');
  }
  const size = value ?? fallback;
  const rounded = grid ? roadmapGridValue(size, grid, minimum) : Math.round(size);
  return rounded === fallback ? undefined : rounded;
}

export function validateRoadmapGrid(value: unknown): RoadmapGrid {
  const { size, snap } = asObject(value);
  if (typeof size !== 'number' || !Number.isInteger(size) || size < roadmapGridSize.min || size > roadmapGridSize.max || typeof snap !== 'boolean') {
    throw new Error(`Choose a grid size from ${roadmapGridSize.min} to ${roadmapGridSize.max} pixels.`);
  }
  return { size, snap };
}

export function roadmapGridValue(value: number, grid: RoadmapGrid, minimum = 0) {
  if (!grid.snap) return Math.max(minimum, Math.min(roadmapCanvasLimit, Math.round(value)));
  const { size } = grid;
  const cells = Math.max(Math.ceil(minimum / size), Math.min(Math.floor(roadmapCanvasLimit / size), Math.round(value / size)));
  return cells * size;
}

export function roadmapCoordinate(value: number, grid: RoadmapGrid) {
  return roadmapGridValue(value, grid, -roadmapCanvasLimit);
}

export function roadmapNodeSize(node: RoadmapNode) {
  return { width: node.width ?? defaultRoadmapNodeSize.width, height: node.height ?? defaultRoadmapNodeSize.height };
}

export function roadmapResizeMinimum(grid: RoadmapGrid) {
  return { width: minimumRoadmapNodeSize.width, height: grid.snap ? 2 * grid.size : minimumRoadmapNodeSize.height };
}

export function resizeRoadmapNode(node: RoadmapNode, width: number, height: number, grid: RoadmapGrid) {
  const minimum = roadmapResizeMinimum(grid);
  const nextWidth = roadmapGridValue(width, grid, minimum.width);
  const nextHeight = roadmapGridValue(height, grid, minimum.height);
  if (nextWidth === defaultRoadmapNodeSize.width) delete node.width;
  else node.width = nextWidth;
  if (nextHeight === defaultRoadmapNodeSize.height) delete node.height;
  else node.height = nextHeight;
}

export function alignRoadmapNodes(nodes: RoadmapNode[], grid: RoadmapGrid) {
  if (!grid.snap) return;
  for (const node of nodes) {
    node.x = roadmapCoordinate(node.x, grid);
    node.y = roadmapCoordinate(node.y, grid);
    const { width, height } = roadmapNodeSize(node);
    resizeRoadmapNode(node, width, height, grid);
    if (node.subdiagramPosition) {
      node.subdiagramPosition.x = roadmapCoordinate(node.subdiagramPosition.x, grid);
      node.subdiagramPosition.y = roadmapCoordinate(node.subdiagramPosition.y, grid);
    }
    if (node.subdiagram) alignRoadmapNodes(node.subdiagram.nodes, grid);
  }
}

export function validateRoadmapDiagram(value: unknown, grid?: RoadmapGrid): RoadmapDiagram {
  const nodesSeen = new Set<string>(), edgesSeen = new Set<string>();

  function diagram(value: unknown, depth: number): RoadmapDiagram {
    const raw = asObject(value);
    if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) throw new Error('The roadmap draft is incomplete.');
    if (depth >= 64) throw new Error('This diagram has more nesting levels than the editor can display.');
    const nodes: RoadmapNode[] = raw.nodes.map((value) => {
      const node = asObject(value);
      if (typeof node.kind !== 'string' || !Object.hasOwn(roadmapKinds, node.kind)) throw new Error('Choose a node type.');
      const key = id(node.id);
      if (nodesSeen.has(key)) throw new Error('A diagram contains duplicate node IDs.');
      nodesSeen.add(key);
      const width = dimension(node.width, minimumRoadmapNodeSize.width, defaultRoadmapNodeSize.width, grid);
      const height = dimension(node.height, 2 * roadmapGridSize.min, defaultRoadmapNodeSize.height, grid);
      const record: RoadmapNode = { id: key, kind: node.kind as RoadmapKind, title: text(node.title, 140), text: text(node.text, 8000),
        x: position(node.x, grid), y: position(node.y, grid),
        ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }),
      };
      if (node.color !== undefined) record.color = color(node.color);
      if (node.categoryLabel !== undefined) record.categoryLabel = text(node.categoryLabel, 80);
      if (node.style !== undefined) {
        const style = appearance(node.style);
        if (Object.keys(style).length) record.style = style;
      }
      if (node.image !== undefined) {
        const image = asObject(node.image);
        if (typeof image.id !== 'string' || !roadmapImageId.test(image.id)) throw new Error('Choose an uploaded node image.');
        record.image = { id: image.id, name: text(image.name, 180) };
      }
      if (node.table !== undefined) record.table = validateRoadmapTable(node.table);
      if (node.subdiagram !== undefined) {
        record.subdiagram = diagram(node.subdiagram, depth + 1);
        if (node.subdiagramPosition !== undefined) record.subdiagramPosition = point(node.subdiagramPosition, grid);
      }
      return record;
    });
    const peers = new Set(nodes.map(({ id }) => id));
    const edges = raw.edges.map((value) => {
      const edge = asObject(value);
      const from = id(edge.from), to = id(edge.to);
      if (!peers.has(from) || !peers.has(to) || from === to) throw new Error('A connection needs two distinct nodes in the same diagram.');
      const key = id(edge.id);
      if (edgesSeen.has(key)) throw new Error('A diagram contains duplicate connection IDs.');
      edgesSeen.add(key);
      const connection: RoadmapEdge = { id: key, from, to, label: text(edge.label, 160) };
      if (edge.fromAnchor !== undefined) connection.fromAnchor = anchor(edge.fromAnchor);
      if (edge.toAnchor !== undefined) connection.toAnchor = anchor(edge.toAnchor);
      if (edge.bends !== undefined) {
        if (!Array.isArray(edge.bends) || edge.bends.length > roadmapBendLimit) throw new Error('This connection has too many bends.');
        if (edge.bends.length) connection.bends = edge.bends.map((bend) => {
          const { x, y } = asObject(bend);
          return { x: boundedCoordinate(x), y: boundedCoordinate(y) };
        });
      }
      if (edge.startArrow !== undefined) connection.startArrow = arrow(edge.startArrow);
      if (edge.endArrow !== undefined) connection.endArrow = arrow(edge.endArrow);
      return connection;
    });
    return { nodes, edges };
  }

  return diagram(value, 0);
}

export function encodeRoadmapNode(node: RoadmapNode) {
  return JSON.stringify({ type: clipboardType, node });
}

export function decodeRoadmapNode(value: string) {
  if (value.length > 2_000_000) return;
  try {
    const payload = asObject(JSON.parse(value));
    if (payload.type === clipboardType) return validateRoadmapDiagram({ nodes: [payload.node], edges: [] }).nodes[0];
  } catch { /* Clipboard entries from other editors need no action. */ }
}

function copyNode(source: RoadmapNode, id: string, allocate: () => string): RoadmapNode {
  const { subdiagram, ...node } = source;
  return { ...structuredClone(node), id, ...(subdiagram ? { subdiagram: duplicateRoadmapDiagram(subdiagram, allocate) } : {}) };
}

export function duplicateRoadmapDiagram(source: RoadmapDiagram, allocate: () => string): RoadmapDiagram {
  const ids = new Map(source.nodes.map(({ id }) => [id, allocate()]));
  return {
    nodes: source.nodes.map((node) => copyNode(node, ids.get(node.id)!, allocate)),
    edges: source.edges.map((edge) => ({ ...structuredClone(edge), id: allocate(), from: ids.get(edge.from)!, to: ids.get(edge.to)! })),
  };
}

export function duplicateRoadmapNode(node: RoadmapNode, at: { x: number; y: number }, allocate: () => string) {
  return { ...copyNode(node, allocate(), allocate), ...at };
}
