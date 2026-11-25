import type { AgentProvider } from './agents.ts';

export const roadmapKinds = {
  motivation: '研究目标与动机', difficulty: '难点与挑战', science: '关键科学问题', technical: '关键技术问题',
  method: '技术方法', task: '研究内容', evidence: '观察与证据', plan: '后续计划', module: '系统模块', title: '标题',
  custom: '自定义节点', text: '纯文本', image: '图片', table: '表格',
} as const;

export type RoadmapKind = keyof typeof roadmapKinds;
export const roadmapKindGroups = [
  { label: '理论', kinds: ['motivation', 'difficulty', 'science', 'technical', 'task', 'title'] },
  { label: '实践', kinds: ['method', 'module', 'evidence', 'plan'] },
  { label: '其他', kinds: ['custom', 'text', 'image', 'table'] },
] as const satisfies ReadonlyArray<{ label: string; kinds: readonly RoadmapKind[] }>;
export const roadmapNodeColors: Record<RoadmapKind, string> = {
  motivation: '#cabc8d', difficulty: '#d9a58e', science: '#99c7da', technical: '#b7b4da', method: '#88c2b8',
  task: '#a5c4ba', evidence: '#9fc69f', plan: '#a5c4ba', module: '#b3d1bd', title: '#cabc8d',
  custom: '#a5c4ba', text: '#a5c4ba', image: '#99c7da', table: '#99c7da',
};

export type RoadmapPoint = { x: number; y: number };
export const roadmapSides = ['top', 'right', 'bottom', 'left'] as const;
export type RoadmapSide = typeof roadmapSides[number];
export type RoadmapAnchor = { side: RoadmapSide; offset: number };
export const roadmapArrowStyles = { none: 'None', open: 'Open arrow', triangle: 'Filled arrow', diamond: 'Diamond', circle: 'Circle' } as const;
export type RoadmapArrowStyle = keyof typeof roadmapArrowStyles;
export const roadmapBorderStyles = ['none', 'solid', 'dashed', 'dotted', 'double'] as const;
export type RoadmapBorderStyle = typeof roadmapBorderStyles[number];
export const roadmapFontSize = { min: 8, max: 72 } as const;
export const roadmapTableLimits = { rows: 80, columns: 16, cellLength: 300 } as const;
export const roadmapBendLimit = 96;
export const roadmapImageId = /^[0-9a-f]{64}$/;
export type RoadmapImage = { id: string; name: string };
export interface RoadmapNodeStyle {
  borderColor?: string;
  borderStyle?: RoadmapBorderStyle;
  textColor?: string;
  fontSize?: number;
  background?: string;
}

export interface RoadmapNode {
  id: string; kind: RoadmapKind; title: string; text: string; x: number; y: number;
  width?: number;
  height?: number;
  color?: string;
  categoryLabel?: string;
  style?: RoadmapNodeStyle;
  image?: RoadmapImage;
  table?: string[][];
  subdiagram?: RoadmapDiagram;
  subdiagramPosition?: RoadmapPoint;
}
export interface RoadmapEdge {
  id: string; from: string; to: string; label: string;
  fromAnchor?: RoadmapAnchor;
  toAnchor?: RoadmapAnchor;
  bends?: RoadmapPoint[];
  startArrow?: RoadmapArrowStyle;
  endArrow?: RoadmapArrowStyle;
}
export interface RoadmapDiagram { nodes: RoadmapNode[]; edges: RoadmapEdge[] }
export interface RoadmapGrid { size: number; snap: boolean }
export const defaultRoadmapGrid: RoadmapGrid = { size: 24, snap: false };
export const roadmapGridSize = { min: 1, max: 256 } as const;
export const roadmapCanvasLimit = 48_000;
export const defaultRoadmapNodeSize = { width: 205, height: 90 } as const;
export const minimumRoadmapNodeSize = { width: 110, height: 52 } as const;
export type RoadmapResource = { id: string; title: string } & (
  { kind: 'repository'; repository: string }
  | { kind: 'panel'; repository: string; panel: string }
  | { kind: 'conversation'; conversation: string; provider?: AgentProvider }
  | { kind: 'qa'; conversation: string; turn: string; at: number; provider?: AgentProvider }
);

export interface RoadmapDocument extends RoadmapDiagram {
  title: string;
  category: string;
  tags: string[];
  resources: RoadmapResource[];
  grid?: RoadmapGrid;
}

export interface RoadmapNodeLocation { node: RoadmapNode; diagram: RoadmapDiagram; ancestors: RoadmapNode[] }

export function locateRoadmapNode(diagram: RoadmapDiagram, id: string, ancestors: RoadmapNode[] = []): RoadmapNodeLocation | undefined {
  for (const node of diagram.nodes) {
    if (node.id === id) return { node, diagram, ancestors };
    const nested = node.subdiagram && locateRoadmapNode(node.subdiagram, id, [...ancestors, node]);
    if (nested) return nested;
  }
}

export interface RoadmapRecord { id: string; revision: number; updated: number; document: RoadmapDocument }
export interface RoadmapSummary { id: string; revision: number; updated: number; title: string; category: string; tags: string[] }
export interface RoadmapRevision { revision: number; at: number; changes: string[] }
export const roadmapTitle = (title: string) => title.trim() || 'Untitled roadmap';
export const roadmapNodeTitle = (node: RoadmapNode) => node.title.trim() || (node.kind === 'text'
  ? node.text.trim().split(/\r?\n/)[0].slice(0, 75) || 'Untitled text' : 'Untitled node');
export const roadmapNodeCategory = (node: RoadmapNode) => node.kind === 'custom' ? node.categoryLabel?.trim() ?? ''
  : node.kind === 'text' ? '' : roadmapKinds[node.kind];
export const roadmapImageUrl = (id: string) => '/studio/roadmaps.json?view=image&id=' + encodeURIComponent(id);
export function roadmapEdgeCaption(label: string) {
  const characters = [...label.trim()];
  return characters.length > 25 ? characters.slice(0, 24).join('') + '…' : characters.join('');
}
export const roadmapId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
