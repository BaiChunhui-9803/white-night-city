import { roadmapNodeCategory, roadmapNodeColors, roadmapNodeTitle, type RoadmapNode } from './roadmaps.ts';

export const roadmapExportThemes = { paper: 'Paper', blueprint: 'Blueprint', night: 'Night' } as const;
export type RoadmapExportTheme = keyof typeof roadmapExportThemes;

export function mixRoadmapColor(base: string, color: string, ratio: number) {
  const a = parseInt(base.slice(1), 16), b = parseInt(color.slice(1), 16);
  return '#' + [16, 8, 0].map((shift) => {
    const value = (a >> shift) & 255, target = (b >> shift) & 255;
    return Math.round(value + (target - value) * ratio).toString(16).padStart(2, '0');
  }).join('');
}

export function roadmapNodeAppearance(node: RoadmapNode) {
  const plain = node.kind === 'text';
  const tone = node.color ?? roadmapNodeColors[node.kind];
  const style = node.style ?? {};
  const borderStyle = style.borderStyle ?? (plain ? 'none' : 'solid');
  const borderWidth = borderStyle === 'none' ? 0 : borderStyle === 'double' ? 3 : 1;
  const borderColor = style.borderColor ?? '#56716c';
  const borderStart = plain ? borderWidth : Math.max(borderWidth, borderWidth ? 3 : 0);
  return {
    title: plain ? '' : node.kind === 'custom' ? node.title.trim() : roadmapNodeTitle(node),
    category: roadmapNodeCategory(node),
    background: style.background ?? (plain ? 'transparent' : node.color ? mixRoadmapColor('#182a31', tone, .19) : '#182a31'),
    borderStyle, borderWidth, borderStart, borderColor, borderStartColor: style.borderColor ?? (plain ? borderColor : tone),
    titleColor: style.textColor ?? '#dce8e4',
    categoryColor: style.textColor ?? (node.color ? mixRoadmapColor(tone, '#eef3ef', .55) : tone),
    textColor: style.textColor ?? (plain ? '#dce8e4' : '#b1c4bd'),
    fontSize: style.fontSize ?? (plain ? 16 : 10),
  };
}
