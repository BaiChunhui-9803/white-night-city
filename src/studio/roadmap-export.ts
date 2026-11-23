import { mixRoadmapColor, roadmapExportThemes, roadmapNodeAppearance, type RoadmapExportTheme } from '../data/roadmap-appearance';
import { diagramBounds, edgeLabelPosition, edgeRoute, type DiagramRectangle, type Point } from '../data/roadmap-geometry';
import { roadmapNodeSize } from '../data/roadmap-diagram';
import { roadmapEdgeCaption, roadmapImageUrl, roadmapNodeColors, type RoadmapDiagram, type RoadmapNode } from '../data/roadmaps';
import { downloadBlob } from '../scripts/download';
import type { RelayCapture } from '../data/resource-relay';
import type { readRoadmapFonts } from './roadmap-fonts';

export type RoadmapExportFormat = 'svg' | 'png' | 'pdf';

type Font = { size: number; weight: number; family: string };
type Stroke = { color: string; width: number; dash?: number[] };
type Text = Point & { type: 'text'; value: string; font: Font; color: string; centered?: boolean };
type Box = { type: 'box'; bounds: DiagramRectangle; fill: string; stroke?: Stroke };
type Line = { type: 'line'; points: Point[]; stroke?: Stroke; fill?: string };
type Circle = { type: 'circle'; center: Point; radius: number; fill: string };
type Bitmap = { type: 'image'; bounds: DiagramRectangle; data: string; image: HTMLImageElement };
type Mark = Text | Box | Line | Circle | Bitmap;
type Drawing = { bounds: DiagramRectangle; marks: Mark[] };
type Fonts = ReturnType<typeof readRoadmapFonts>;
type ImageAsset = Omit<Bitmap, 'type' | 'bounds'>;

const themes = {
  paper: { background: '#f7f4ec', card: '#fffdf8', edge: '#325b56', edgePanel: '#fffdf8', edgeText: '#23443e', border: '#8caaa0', table: '#e6eeeb' },
  blueprint: { background: '#11283d', card: '#1b354a', edge: '#9cc7e1', edgePanel: '#1b354a', edgeText: '#daeaf4', border: '#62889d', table: '#27485e' },
  night: { background: '#0b151b', card: '#182a31', edge: '#84ab9e', edgePanel: '#101c21', edgeText: '#c9dcd2', border: '#56716c', table: '#1e343b' },
} as const;
const box = (bounds: DiagramRectangle, fill: string, stroke?: Stroke): Box => ({ type: 'box', bounds, fill, stroke });
const fontStyle = ({ size, weight, family }: Font) => weight + ' ' + size + 'px ' + family;

function fittingCharacters(ctx: CanvasRenderingContext2D, chars: string[], width: number, suffix = '') {
  let low = 0, high = chars.length;
  while (low < high) {
    const next = Math.ceil((low + high) / 2);
    if (ctx.measureText(chars.slice(0, next).join('') + suffix).width <= width) low = next;
    else high = next - 1;
  }
  return low;
}

function fitText(ctx: CanvasRenderingContext2D, value: string, width: number) {
  if (ctx.measureText(value).width <= width) return value;
  if (ctx.measureText('…').width > width) return '';
  const chars = [...value];
  return chars.slice(0, fittingCharacters(ctx, chars, width, '…')).join('').trimEnd() + '…';
}

function notesLines(ctx: CanvasRenderingContext2D, value: string, width: number, limit: number) {
  if (limit < 1 || !value.trim()) return [];
  const lines: string[] = [];
  for (const paragraph of value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')) {
    let rest = paragraph;
    do {
      if (lines.length >= limit) return lines;
      const characters = [...rest];
      const length = fittingCharacters(ctx, characters, width);
      let line = characters.slice(0, Math.max(1, length)).join('');
      const space = line.lastIndexOf(' ');
      if (length < characters.length && space > line.length / 2) line = line.slice(0, space);
      if (length < characters.length && lines.length === limit - 1) return [...lines, fitText(ctx, rest, width)];
      lines.push(line);
      rest = rest.slice(line.length).trimStart();
    } while (rest);
  }
  return lines;
}

function exportAppearance(node: RoadmapNode, theme: RoadmapExportTheme) {
  const style = roadmapNodeAppearance(node);
  if (theme === 'night') return style;
  const palette = themes[theme], tone = node.color ?? roadmapNodeColors[node.kind], custom = node.style;
  const background = custom?.background ?? (node.kind === 'text' ? 'transparent' : mixRoadmapColor(palette.card, tone, node.color ? .14 : .045));
  const fill = Number.parseInt((background === 'transparent' ? palette.background : background).slice(1), 16);
  const light = (((fill >> 16) & 255) * .2126 + ((fill >> 8) & 255) * .7152 + (fill & 255) * .0722) > 145;
  const ink = light ? '#19312f' : '#e3eff2';
  return { ...style, background, borderColor: custom?.borderColor ?? palette.border,
    borderStartColor: custom?.borderColor ?? mixRoadmapColor(tone, ink, light ? .39 : .12),
    titleColor: custom?.textColor ?? ink, textColor: custom?.textColor ?? (light ? '#304743' : '#c4d9e1'),
    categoryColor: custom?.textColor ?? mixRoadmapColor(tone, ink, light ? .73 : .47) };
}

function drawCard(ctx: CanvasRenderingContext2D, node: RoadmapNode, area: DiagramRectangle, fonts: Fonts, images: Map<string, ImageAsset>,
  theme: RoadmapExportTheme) {
  const { x, y, width, height } = area;
  const style = exportAppearance(node, theme);
  const marks: Mark[] = [];
  const dash = style.borderStyle === 'dashed' ? [5, 4] : style.borderStyle === 'dotted' ? [1, 3] : undefined;
  const stroke = style.borderWidth ? { color: style.borderColor, width: 1, dash } : undefined;
  marks.push(box(area, style.background, stroke));
  if (style.borderStyle === 'double' && width > 4 && height > 4) {
    marks.push(box({ x: x + 2, y: y + 2, width: width - 4, height: height - 4 }, 'transparent', stroke));
  }
  if (style.borderStart > style.borderWidth || (style.borderWidth && style.borderStartColor !== style.borderColor)) {
    const left = x + style.borderStart / 2;
    const points = [{ x: left, y }, { x: left, y: y + height }];
    marks.push({ type: 'line', points, stroke: { color: style.borderStartColor, width: style.borderStart, dash } });
  }
  const pad = height < 52 ? 2 : 8;
  const left = x + style.borderStart + 9, right = x + width - style.borderWidth - 9;
  const innerWidth = right - left, bottom = y + height - style.borderWidth - pad;
  let top = y + style.borderWidth + pad;
  if ((style.title || style.category) && bottom - top >= 14) {
    const title = { family: fonts.title, weight: 600, size: 13 };
    const kind = { family: fonts.kind, weight: 400, size: 10 };
    ctx.font = fontStyle(kind);
    const category = fitText(ctx, style.category, innerWidth * .42);
    const categoryWidth = ctx.measureText(category).width;
    ctx.font = fontStyle(title);
    const baseline = top + 13;
    marks.push({ type: 'text', x: left, y: baseline, value: fitText(ctx, style.title, innerWidth - categoryWidth - (category ? 7 : 0)),
      font: title, color: style.titleColor });
    if (category) marks.push({ type: 'text', x: right - categoryWidth, y: baseline, value: category, font: kind, color: style.categoryColor });
    top += 17.5 + (height < 52 ? 1 : 4);
  }
  const space = Math.max(0, bottom - top);
  const notes = { family: fonts.notes, weight: 400, size: style.fontSize };
  const lineHeight = style.fontSize * 1.35;
  const image = node.kind === 'image' && node.image ? images.get(node.image.id) : undefined;
  const table = node.kind === 'table' && node.table?.length ? node.table : undefined;
  ctx.font = fontStyle(notes);
  const lines = notesLines(ctx, node.text, innerWidth, Math.floor(space * (image || table ? .36 : 1) / lineHeight));
  const mediaHeight = space - (lines.length ? lines.length * lineHeight + 4 : 0);
  if (image && mediaHeight > 0) {
    const ratio = Math.min(innerWidth / image.image.naturalWidth, mediaHeight / image.image.naturalHeight);
    const width = image.image.naturalWidth * ratio, height = image.image.naturalHeight * ratio;
    marks.push({ type: 'image', ...image, bounds: { x: left + (innerWidth - width) / 2, y: top + (mediaHeight - height) / 2, width, height } });
  }
  if (table && mediaHeight > 0) {
    const columns = Math.max(1, ...table.map((row) => row.length));
    const width = innerWidth / columns, height = lineHeight + 7;
    const font = { ...notes, family: fonts.edge };
    ctx.font = fontStyle(font);
    table.slice(0, Math.floor(mediaHeight / height)).forEach((row, index) => {
      for (let column = 0; column < columns; column++) {
        const x = left + column * width, y = top + index * height;
      const fill = style.background === 'transparent' ? themes[theme].card : style.background;
      const header = theme === 'night' || !node.style?.background ? themes[theme].table : mixRoadmapColor(style.titleColor, fill, .87);
      marks.push(box({ x, y, width, height }, index ? style.background : header, { color: style.borderColor, width: 1 }));
        const value = fitText(ctx, row[column] ?? '', width - 8);
        if (value) marks.push({ type: 'text', x: x + 4, y: y + style.fontSize + 3, font, color: style.textColor, value });
      }
    });
  }
  const notesY = image || table ? top + mediaHeight + 4 : top;
  lines.forEach((value, index) => {
    if (value) marks.push({ type: 'text', x: left, y: notesY + style.fontSize + index * lineHeight, value, font: notes, color: style.textColor });
  });
  return marks;
}

async function drawing(diagram: RoadmapDiagram, fonts: Fonts, theme: RoadmapExportTheme = 'night'): Promise<Drawing> {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx || !diagram.nodes.length) throw new Error('Add a node before exporting the diagram.');
  const samples = [
    [{ family: fonts.title, weight: 600, size: 13 }, diagram.nodes.map((node) => roadmapNodeAppearance(node).title).join('')],
    [{ family: fonts.kind, weight: 400, size: 10 }, diagram.nodes.map((node) => roadmapNodeAppearance(node).category).join('')],
    [{ family: fonts.notes, weight: 400, size: 10 }, diagram.nodes.map(({ text }) => text).join('')],
    [{ family: fonts.edge, weight: 400, size: 11 }, [...diagram.edges.map(({ label }) => label), ...diagram.nodes.flatMap(({ table }) => table?.flat() ?? [])].join('')],
  ] as const;
  const imageIds = new Set(diagram.nodes.flatMap((node) => node.kind === 'image' && node.image ? [node.image.id] : []));
  const [assets] = await Promise.all([
    Promise.all([...imageIds].map(async (id): Promise<[string, ImageAsset]> => {
      const response = await fetch(roadmapImageUrl(id));
      if (!response.ok) throw new Error('A node image could not be loaded.');
      const data = await asDataUrl(await response.blob());
      const image = new Image();
      image.src = data;
      await image.decode();
      return [id, { data, image }];
    })),
    Promise.allSettled(samples.filter(([, sample]) => sample).map(([font, sample]) => document.fonts.load(fontStyle(font), [...new Set(sample)].join('') + '…'))),
  ]);
  const images = new Map(assets);
  const palette = themes[theme];
  const marks: Mark[] = [];
  const bounds = new Map(diagram.nodes.map((node) => [node.id, { x: node.x, y: node.y, ...roadmapNodeSize(node) }]));
  const obstacles = [...bounds.values()];
  const extent: DiagramRectangle[] = [...obstacles];
  const relation = { family: fonts.edge, weight: 400, size: 11 };
  const line = (points: Point[], fill?: string): Line => ({ type: 'line', points, fill, stroke: fill ? undefined : { color: palette.edge, width: 1.3 } });
  for (const edge of diagram.edges) {
    const from = bounds.get(edge.from), to = bounds.get(edge.to);
    if (!from || !to) continue;
    const route = edgeRoute(from, to, edge);
    marks.push(line(route.points));
    extent.push(...route.points.map((point) => ({ ...point, width: 0, height: 0 })));
    for (const arrow of route.arrows) {
      if ('center' in arrow) marks.push({ type: 'circle', ...arrow, fill: palette.edge });
      else marks.push(line(arrow.points, arrow.filled ? palette.edge : undefined));
    }
    const value = roadmapEdgeCaption(edge.label);
    if (value) {
      ctx.font = fontStyle(relation);
      const width = ctx.measureText(value).width + 8;
      const { x, y } = edgeLabelPosition(route.points, route.label, width, obstacles);
      const label = { x: x - width / 2, y: y - 16, width, height: 15 };
      extent.push(label);
      marks.push(box(label, palette.edgePanel), { type: 'text', x, y: y - 5, value, font: relation, color: palette.edgeText, centered: true });
    }
  }
  for (const node of diagram.nodes) marks.push(...drawCard(ctx, node, bounds.get(node.id)!, fonts, images, theme));
  const dimensions = diagramBounds(extent)!;
  const x = Math.floor(dimensions.x) - 24, y = Math.floor(dimensions.y) - 24;
  const region = { x, y, width: Math.ceil(dimensions.x + dimensions.width) - x + 24,
    height: Math.ceil(dimensions.y + dimensions.height) - y + 24 };
  return { bounds: region, marks: [box(region, palette.background), ...marks] };
}

const escapeXml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const unquote = (value: string) => value.trim().replace(/^['"]|['"]$/g, '');

function asDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function embeddedFonts(fonts: Fonts) {
  const families = new Set(Object.values(fonts).flatMap((stack) => stack.split(',').map(unquote)));
  const sources = new Map<string, { style: string; source: string; url: URL }>();
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const style = rule.style;
      if (!families.has(unquote(style.getPropertyValue('font-family')))) continue;
      const src = style.getPropertyValue('src');
      const match = /url\((?:"([^"]+)"|'([^']+)'|([^)\s]+))\)/.exec(src);
      if (!match) continue;
      const url = new URL(match[1] ?? match[2] ?? match[3], sheet.href ?? document.baseURI);
      if (url.origin !== location.origin && url.protocol !== 'data:') continue;
      sources.set(style.cssText, { style: style.cssText, source: src, url });
    }
  }
  const embedded = await Promise.allSettled([...sources.values()].map(async ({ style, source, url }) => {
    const data = url.protocol === 'data:' ? url.href : await asDataUrl(await fetch(url).then((response) => {
      if (!response.ok) throw new Error('Font unavailable');
      return response.blob();
    }));
    return '@font-face {' + style.replace(source, 'url("' + data + '")') + '}';
  }));
  return embedded.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []).join('\n');
}

function svgMarkup(scene: Drawing, title: string, styles: string) {
  const { x, y, width, height } = scene.bounds;
  const dimensions = (box: DiagramRectangle) => 'x="' + box.x + '" y="' + box.y + '" width="' + box.width + '" height="' + box.height + '"';
  const stroke = (style?: Stroke) => style
    ? ' stroke="' + style.color + '" stroke-width="' + style.width + '"' + (style.dash ? ' stroke-dasharray="' + style.dash.join(' ') + '"' : '') : '';
  const content = scene.marks.map((mark) => {
    if (mark.type === 'box') return '<rect ' + dimensions(mark.bounds) + ' fill="' + mark.fill + '"' + stroke(mark.stroke) + '/>';
    if (mark.type === 'image') return '<image ' + dimensions(mark.bounds) + ' href="' + escapeXml(mark.data) + '"/>';
    if (mark.type === 'circle') return '<circle cx="' + mark.center.x + '" cy="' + mark.center.y + '" r="' + mark.radius + '" fill="' + mark.fill + '"/>';
    if (mark.type === 'line') {
      const points = mark.points.map(({ x, y }) => x + ',' + y).join(' ');
      const tag = mark.fill ? 'polygon' : 'polyline';
      return '<' + tag + ' points="' + points + '" fill="' + (mark.fill ?? 'none') + '"' + stroke(mark.stroke) + '/>';
    }
    const { value, font, color, centered } = mark;
    return '<text xml:space="preserve" x="' + mark.x + '" y="' + mark.y + '" font-family="' + escapeXml(font.family) + '" font-size="' + font.size +
      '" font-weight="' + font.weight + '" fill="' + color + '"' + (centered ? ' text-anchor="middle"' : '') + '>' + escapeXml(value) + '</text>';
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [x, y, width, height].join(' ') + '" width="' + width + '" height="' + height + '">' +
    '<title>' + escapeXml(title) + '</title>\n<style>' + escapeXml(styles) + '</style>\n' + content.join('\n') + '\n</svg>';
}

function pngImage(scene: Drawing, maxDimension = 8192) {
  const { x, y, width, height } = scene.bounds;
  const scale = Math.min(3, maxDimension / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.translate(-x, -y);
  function ink(style: Stroke) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.width;
    ctx.setLineDash(style.dash ?? []);
  }
  for (const mark of scene.marks) {
    switch (mark.type) {
      case 'box': {
        const { x, y, width, height } = mark.bounds;
        ctx.fillStyle = mark.fill;
        ctx.fillRect(x, y, width, height);
        if (mark.stroke) { ink(mark.stroke); ctx.strokeRect(x, y, width, height); }
        break;
      }
      case 'line': {
        const [start, ...points] = mark.points;
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        for (const point of points) ctx.lineTo(point.x, point.y);
        if (mark.fill) { ctx.closePath(); ctx.fillStyle = mark.fill; ctx.fill(); }
        if (mark.stroke) { ink(mark.stroke); ctx.stroke(); }
        break;
      }
      case 'circle':
        ctx.beginPath();
        ctx.arc(mark.center.x, mark.center.y, mark.radius, 0, Math.PI * 2);
        ctx.fillStyle = mark.fill;
        ctx.fill();
        break;
      case 'image': {
        const { x, y, width, height } = mark.bounds;
        ctx.drawImage(mark.image, x, y, width, height);
        break;
      }
      case 'text':
        ctx.font = fontStyle(mark.font);
        ctx.textAlign = mark.centered ? 'center' : 'left';
        ctx.fillStyle = mark.color;
        ctx.fillText(mark.value, mark.x, mark.y);
        break;
    }
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The diagram image could not be exported.')), 'image/png'));
}

async function pdfImage(scene: Drawing, png: Blob, title: string) {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const { width, height } = scene.bounds;
  const scale = Math.min(.75, 14_400 / Math.max(width, height));
  const page = pdf.addPage([width * scale, height * scale]);
  const image = await pdf.embedPng(await png.arrayBuffer());
  pdf.setTitle(title);
  page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' });
}

const fileName = (title: string, format: RoadmapExportFormat) =>
  (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 115).replace(/[. ]+$/, '') || 'roadmap') + '.' + format;

export async function downloadRoadmap(diagram: RoadmapDiagram, format: RoadmapExportFormat, title: string, fonts: Fonts, hanFace: string) {
  const scene = await drawing(diagram, fonts);
  let blob: Blob;
  if (format === 'svg') {
    const css = (await embeddedFonts(fonts)) + '\n' + hanFace;
    blob = new Blob([svgMarkup(scene, title, css)], { type: 'image/svg+xml' });
  } else {
    const png = await pngImage(scene);
    blob = format === 'pdf' ? await pdfImage(scene, png, title) : png;
  }
  downloadBlob(blob, fileName(title, format));
}

export async function roadmapRelayCapture(diagrams: { title: string; diagram: RoadmapDiagram }[], route: string,
  format: RoadmapExportFormat, fonts: Fonts, hanFace: string, theme: RoadmapExportTheme): Promise<RelayCapture> {
  const sections: RelayCapture['sections'] = [], attachments: NonNullable<RelayCapture['attachments']> = [];
  const css = format === 'svg' ? (await embeddedFonts(fonts)) + '\n' + hanFace : '';
  for (const { title, diagram } of diagrams) {
    const scene = await drawing(diagram, fonts, theme);
    const image = await pngImage(scene);
    sections.push({ title, route, scope: '', columns: [], rows: [], figure: { image } });
    const blob = format === 'svg' ? new Blob([svgMarkup(scene, title, css)], { type: 'image/svg+xml' })
      : format === 'pdf' ? await pdfImage(scene, image, title) : image;
    attachments.push({ name: fileName(title, format), blob });
  }
  return { kind: 'Roadmap', title: diagrams[0].title, detail: diagrams.length + ' canvas' + (diagrams.length === 1 ? '' : 'es')
    + ' · ' + roadmapExportThemes[theme] + ' · ' + format.toUpperCase(), sections, attachments };
}

export async function previewRoadmapTheme(diagram: RoadmapDiagram, fonts: Fonts, theme: RoadmapExportTheme) {
  return pngImage(await drawing(diagram, fonts, theme), 1800);
}
