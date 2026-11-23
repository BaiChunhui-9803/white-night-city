import { formatReportTime, type ModuleReport, type ReportFormat, type ReportSection } from '../data/module-catalog.ts';
import { downloadBlob } from '../scripts/download.ts';
import type { RelayAttachment } from '../data/resource-relay.ts';

const texEscapes: Record<string, string> = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#',
  '_': '\\_', '%': '\\%', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
};
const escapeTex = (value: string) => value.replace(/[\\{}$&#_%~^]/g, (character) => texEscapes[character])
  .replace(/[\u0000-\u001f]+/g, ' ');
const reportTitle = 'White Night City report';
export type PrintableReport = Pick<ModuleReport, 'generatedAt' | 'sections'> & { title?: string; period?: ModuleReport['period'] };
const reportRange = ({ period }: PrintableReport) => period ? period.from + ' – ' + period.to : '';
const figurePath = (index: number) => 'figures/figure-' + (index + 1) + '.png';
const updated = (section: ReportSection) => section.updated
  ? section.updated.label + ' · ' + formatReportTime(section.updated.at) + ' UTC+8' : '';

function widths(section: ReportSection, available: number) {
  const weights = section.widths ?? section.columns.map(() => 1);
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map((weight) => available * weight / total);
}

export function moduleReportTex(report: PrintableReport) {
  const output = [
    '% Compile with XeLaTeX.', '\\documentclass[UTF8,a4paper,11pt]{ctexart}',
    '\\usepackage[margin=21mm]{geometry}', '\\usepackage{booktabs,longtable,xurl,graphicx}',
    '\\setlength{\\LTleft}{0pt}', '\\setlength{\\LTright}{0pt}', '\\setlength{\\LTpre}{6pt}',
    '\\title{' + escapeTex(report.title || reportTitle) + '}', '\\author{}', '\\date{' + escapeTex(reportRange(report)) + '}',
    '\\begin{document}', '\\maketitle',
    '\\noindent Generated ' + escapeTex(formatReportTime(report.generatedAt)) + ' UTC+8\\par',
  ];
  const row = (cells: string[]) => cells.map(escapeTex).join(' & ') + ' \\\\';
  for (const [index, section] of report.sections.entries()) {
    output.push('\\section*{' + escapeTex(section.title) + '}');
    if (section.scope) output.push(escapeTex(section.scope) + '\\par');
    if (section.route) output.push('\\smallskip\\noindent\\path{' + section.route.replace(/[\\{}^\u0000-\u001f]/g,
      (character) => encodeURIComponent(character)) + '}\\par');
    if (section.updated) output.push(escapeTex(updated(section)) + '\\par');
    if (section.note) output.push(escapeTex(section.note) + '\\par');
    for (const paragraph of section.paragraphs ?? []) output.push(escapeTex(paragraph) + '\\par');
    if (section.figure) {
      output.push('\\begin{center}', '\\includegraphics[width=\\linewidth,height=.7\\textheight,keepaspectratio]{' + figurePath(index) + '}');
      if (section.figure.caption) output.push('\\par\\small ' + escapeTex(section.figure.caption));
      output.push('\\end{center}');
    }
    if (!section.rows.length) {
      if (!section.figure && !section.paragraphs?.length) output.push('\\smallskip\\emph{No saved data for this selection.}');
      continue;
    }
    const spec = widths(section, 1 - Math.max(1, section.columns.length - 1) * .012)
      .map((value) => 'p{' + value.toFixed(4) + '\\linewidth}').join('@{\\hspace{4pt}}');
    output.push('\\begin{longtable}{@{}' + spec + '@{}}', '\\toprule', row(section.columns), '\\midrule',
      '\\endfirsthead', '\\toprule', row(section.columns), '\\midrule', '\\endhead',
      ...section.rows.map(row), '\\bottomrule', '\\end{longtable}');
  }
  return output.concat('\\end{document}', '').join('\n');
}

const pageWidth = 794, pageHeight = 1123, margin = 48, density = 1.65;
const contentWidth = pageWidth - 2 * margin, bodyBottom = pageHeight - margin - 26;
const textFont = '"Geist", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const regular = '14px ' + textFont, small = '12px ' + textFont, bold = '600 13px ' + textFont;
const lineHeight = 19;

function wrapped(ctx: CanvasRenderingContext2D, value: string, width: number, font: string) {
  ctx.font = font;
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/(\s+)/).filter(Boolean)) {
      if (ctx.measureText(line + word).width <= width) {
        line += word;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      for (const character of word.trimStart()) {
        if (line && ctx.measureText(line + character).width > width) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function newCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser could not create the report image.');
  return { canvas, ctx };
}

async function renderPages(report: PrintableReport, signal: AbortSignal) {
  const pages: ReturnType<typeof newCanvas>[] = [];
  let page: ReturnType<typeof newCanvas>;
  let cursor = margin + 86;
  const ctx = () => page.ctx;
  const write = (value: string, x: number, y: number, font: string, color: string) => {
    const context = ctx();
    context.font = font;
    context.fillStyle = color;
    context.fillText(value, x, y);
  };
  function openPage() {
    const first = pages.length === 0;
    page = newCanvas(pageWidth * density, pageHeight * density);
    pages.push(page);
    const context = ctx();
    context.scale(density, density);
    context.textBaseline = 'top';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, pageWidth, pageHeight);
    context.fillStyle = '#276254';
    context.fillRect(margin, margin, contentWidth, 2);
    const font = (first ? '600 30px ' : '600 17px ') + textFont;
    const title = wrapped(context, report.title || reportTitle, contentWidth, font);
    cursor = margin + (first ? 15 : 9);
    for (const line of title) { write(line, margin, cursor, font, '#162d2a'); cursor += first ? 35 : 23; }
    const range = reportRange(report);
    write((range ? range + '  ·  ' : '') + 'Generated ' + formatReportTime(report.generatedAt) + ' UTC+8',
      margin, cursor + 4, small, '#45635c');
    cursor += first ? 36 : 24;
  }

  openPage();
  for (const section of report.sections) {
    signal.throwIfAborted();
    const colWidths = widths(section, contentWidth);
    const cells = (row: string[], font: string) => row.map((value, index) => wrapped(ctx(), value, colWidths[index] - 16, font));
    const rowHeight = (lines: string[][]) => 14 + lineHeight * Math.max(1, ...lines.map((part) => part.length));
    const heading = cells(section.columns, bold);
    const caption = [section.scope, section.route, updated(section), section.note].filter((value): value is string => !!value)
      .flatMap((value) => wrapped(ctx(), value, contentWidth, small));
    const first = section.rows[0];
    const image = section.figure ? await createImageBitmap(section.figure.image) : undefined;
    const scale = image ? Math.min(contentWidth / image.width, 660 / image.height, 1) : 0;
    const figureHeight = image ? image.height * scale : 0;
    const legend = section.figure?.caption ? wrapped(ctx(), section.figure.caption, contentWidth, small) : [];
    const titleFont = '600 20px ' + textFont;
    const firstBlock = section.paragraphs?.length ? lineHeight
      : image ? figureHeight + 16 + legend.length * 17
      : first ? rowHeight(heading) + rowHeight(cells(first, regular)) : 17;
    const required = 9 + wrapped(ctx(), section.title, contentWidth, titleFont).length * 26 + caption.length * 17 + firstBlock;
    if (cursor + required > bodyBottom) openPage();
    function sectionTitle(continued = false) {
      for (const line of wrapped(ctx(), section.title + (continued ? ' (continued)' : ''), contentWidth, titleFont)) {
        write(line, margin, cursor, titleFont, '#1e4239');
        cursor += 26;
      }
      cursor += 4;
    }
    function drawRow(lines: string[][], font: string, shaded: string) {
      const height = rowHeight(lines);
      const context = ctx();
      context.fillStyle = shaded;
      context.fillRect(margin, cursor, contentWidth, height);
      let x = margin;
      for (const [index, cell] of lines.entries()) {
        cell.forEach((value, line) => write(value, x + 8, cursor + 7 + line * lineHeight, font, '#243a35'));
        x += colWidths[index];
      }
      context.fillStyle = '#d5e0db';
      context.fillRect(margin, cursor + height - 1, contentWidth, 1);
      cursor += height;
    }
    sectionTitle();
    for (const line of caption) {
      write(line, margin, cursor, small, '#4b625b');
      cursor += 17;
    }
    cursor += 5;
    for (const paragraph of section.paragraphs ?? []) {
      for (const line of wrapped(ctx(), paragraph, contentWidth, regular)) {
        if (cursor + lineHeight > bodyBottom) { openPage(); sectionTitle(true); }
        write(line, margin, cursor, regular, '#243a35');
        cursor += lineHeight;
      }
      cursor += 3;
    }
    if (image) {
      try {
        if (cursor + figureHeight + 16 + legend.length * 17 > bodyBottom) { openPage(); sectionTitle(true); }
        ctx().drawImage(image, margin, cursor, image.width * scale, figureHeight);
        cursor += figureHeight + 8;
        for (const line of legend) {
          write(line, margin, cursor, small, '#4b625b');
          cursor += 17;
        }
        cursor += 8;
      } finally { image.close(); }
    }
    if (!first) {
      if (!section.figure && !section.paragraphs?.length) {
        write('No saved data for this selection.', margin, cursor, regular, '#4b625b');
        cursor += 17;
      }
      cursor += 20;
      continue;
    }
    if (cursor + rowHeight(heading) + rowHeight(cells(first, regular)) > bodyBottom) { openPage(); sectionTitle(true); }
    drawRow(heading, bold, '#e2eee9');
    section.rows.forEach((row, index) => {
      const lines = cells(row, regular);
      if (cursor + rowHeight(lines) > bodyBottom) {
        openPage();
        sectionTitle(true);
        drawRow(heading, bold, '#e2eee9');
      }
      drawRow(lines, regular, index % 2 ? '#f3f7f5' : '#fff');
    });
    cursor += 26;
  }
  for (const [index, { ctx: context }] of pages.entries()) {
    context.font = small;
    context.fillStyle = '#526761';
    context.textAlign = 'right';
    context.fillText((index + 1) + ' / ' + pages.length, pageWidth - margin, pageHeight - margin);
  }
  return pages.map(({ canvas }) => canvas);
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => {
    if (result) resolve(result);
    else reject(new Error('The report image could not be exported.'));
  }, 'image/png'));
}

async function renderReport(report: PrintableReport, format: 'png' | 'pdf', signal: AbortSignal) {
  await document.fonts.ready;
  signal.throwIfAborted();
  const pages = await renderPages(report, signal);
  if (format === 'png') {
    const height = pageHeight * pages.length;
    const scale = Math.min(density, 16384 / height, Math.sqrt(16_000_000 / (pageWidth * height)));
    const { canvas, ctx } = newCanvas(pageWidth * scale, height * scale);
    pages.forEach((page, index) => ctx.drawImage(page, 0, index * pageHeight * scale, pageWidth * scale, pageHeight * scale));
    return png(canvas);
  }
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(report.title || reportTitle);
  for (const canvas of pages) {
    signal.throwIfAborted();
    const page = pdf.addPage([595.28, 841.89]);
    const image = await pdf.embedPng(await (await png(canvas)).arrayBuffer());
    page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  }
  return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' });
}

async function archive(files: RelayAttachment[], signal: AbortSignal) {
  const { zipSync } = await import('fflate');
  const entries: Record<string, Uint8Array> = Object.create(null);
  for (const { name, blob } of files) {
    signal.throwIfAborted();
    entries[name] = new Uint8Array(await blob.arrayBuffer());
  }
  return new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], { type: 'application/zip' });
}

export async function downloadPrintableReport(report: PrintableReport, format: ReportFormat, name: string, signal: AbortSignal) {
  if (format === 'tex') {
    const tex = new Blob([moduleReportTex(report)], { type: 'application/x-tex;charset=utf-8' });
    const figures = report.sections.flatMap(({ figure }, index) => figure ? [{ name: figurePath(index), blob: figure.image }] : []);
    const blob = figures.length ? await archive([{ name: 'report.tex', blob: tex }, ...figures], signal) : tex;
    signal.throwIfAborted();
    downloadBlob(blob, name + (figures.length ? '.zip' : '.tex'));
    return;
  }
  const blob = await renderReport(report, format, signal);
  signal.throwIfAborted();
  downloadBlob(blob, name + '.' + format);
}

export async function downloadReportAttachments(files: RelayAttachment[], name: string, signal: AbortSignal) {
  const numbered = files.map((file, index) => ({ ...file, name: String(index + 1).padStart(2, '0') + '-' + file.name }));
  const blob = await archive(numbered, signal);
  signal.throwIfAborted();
  downloadBlob(blob, name + '-attachments.zip');
}

export function downloadModuleReport(report: ModuleReport, format: ReportFormat, signal: AbortSignal) {
  return downloadPrintableReport(report, format, 'white-night-report-' + report.period.from + '_to_' + report.period.to, signal);
}
