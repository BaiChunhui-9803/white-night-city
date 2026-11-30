import { categories, pendingCategoryColor, pendingCategoryLabel, type Metric, type TaskCategory, type TaskStats } from '../data/dispatch';
import { element } from '../scripts/render-record';

export type SunburstFilter = TaskCategory | 'pending' | null;

const ns = 'http://www.w3.org/2000/svg';
const TAU = Math.PI * 2;
const center = 112;
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat('en');
const options = [
  ['milliseconds', 'Elapsed time'],
  ['exchanges', 'Q&A turns'],
  ['tokens', 'Tokens'],
] as const;

export function metricAmount(metric: Metric, value: number, brief = false) {
  if (metric === 'milliseconds') {
    if (value > 0 && value < 60000) return Math.round(value / 1000) + 's';
    const minutes = Math.round(value / 60000);
    return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes + 'm';
  }
  return (brief ? compact : exact).format(value);
}

function point(angle: number, radius: number) {
  return [center + Math.cos(angle - Math.PI / 2) * radius, center + Math.sin(angle - Math.PI / 2) * radius]
    .map((value) => value.toFixed(3)).join(' ');
}

function ringSector(from: number, to: number, inner: number, outer: number) {
  const w = to - from;
  if (w > TAU - .0001) {
    const half = from + Math.PI;
    return `M${point(from, outer)} A${outer} ${outer} 0 1 1 ${point(half, outer)} A${outer} ${outer} 0 1 1 ${point(from, outer)}
      L${point(from, inner)} A${inner} ${inner} 0 1 0 ${point(half, inner)} A${inner} ${inner} 0 1 0 ${point(from, inner)}Z`;
  }
  const large = w > Math.PI ? '1' : '0';
  return `M${point(from, outer)} A${outer} ${outer} 0 ${large} 1 ${point(to, outer)}
    L${point(to, inner)} A${inner} ${inner} 0 ${large} 0 ${point(from, inner)}Z`;
}

function segment(svg: SVGSVGElement, markup: string, color: string, label: string, onShow: () => void, onLeave: () => void) {
  const arc = document.createElementNS(ns, 'path');
  arc.setAttribute('d', markup);
  arc.setAttribute('fill', color);
  arc.setAttribute('class', 'dispatch-sector');
  arc.setAttribute('tabindex', '0');
  arc.setAttribute('aria-label', label);
  const tooltip = document.createElementNS(ns, 'title');
  tooltip.textContent = label;
  arc.append(tooltip);
  arc.addEventListener('pointerenter', onShow);
  arc.addEventListener('pointerleave', onLeave);
  arc.addEventListener('focus', onShow);
  arc.addEventListener('blur', onLeave);
  svg.append(arc);
}

function makeChart(metric: Metric, title: string, tasks: TaskStats[]) {
  const total = tasks.reduce((sum, task) => sum + task[metric], 0);
  const figure = element('figure', 'dispatch-chart');
  figure.append(element('figcaption', '', title));
  const graph = element('div', 'dispatch-ring');
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 224 224');
  svg.setAttribute('aria-label', title + ' by category and task');
  for (const [radius, width] of [[60, 25], [90, 26]]) {
    const track = document.createElementNS(ns, 'circle');
    for (const [key, value] of Object.entries({ cx: center, cy: center, r: radius, 'stroke-width': width })) track.setAttribute(key, String(value));
    track.setAttribute('class', 'dispatch-empty-ring');
    svg.append(track);
  }
  const value = element('strong', '', metricAmount(metric, total, true));
  const totalLabel = metric === 'milliseconds' ? 'TOTAL ELAPSED' : metric === 'exchanges' ? 'TOTAL Q&A' : 'TOTAL TOKENS';
  const centerLabel = element('span', '', totalLabel);
  const inside = element('div', 'dispatch-chart-label');
  inside.append(value, centerLabel);
  graph.append(svg, inside);
  const detail = element('p', 'dispatch-chart-detail', total ? 'Inner: groups · Outer: tasks' : 'No recorded values in this period');
  let angle = 0;
  const groups: { key: TaskCategory | 'pending'; title: string; color: string; items: TaskStats[] }[] = [
    { key: 'pending', title: pendingCategoryLabel, color: pendingCategoryColor, items: tasks.filter((item) => item.category === null && item[metric] > 0) },
    ...(Object.keys(categories) as TaskCategory[]).map((category) => ({
      key: category,
      title: categories[category].title,
      color: categories[category].color,
      items: tasks.filter((item) => item.category === category && item[metric] > 0),
    })),
  ];
  for (const { title: groupTitle, color, items: group } of groups) {
    const sum = group.reduce((n, item) => n + item[metric], 0);
    if (!sum) continue;
    const end = angle + sum / total * TAU;
    const show = (label: string, amount: number, level: 'GROUP' | 'TASK') => () => {
      detail.textContent = label + ' · ' + metricAmount(metric, amount);
      value.textContent = metricAmount(metric, amount, true);
      centerLabel.textContent = level;
    };
    const reset = () => {
      value.textContent = metricAmount(metric, total, true);
      detail.textContent = 'Inner: groups · Outer: tasks';
      centerLabel.textContent = totalLabel;
    };
    segment(svg, ringSector(angle, end, 47, 73), color, groupTitle + ': ' + metricAmount(metric, sum), show(groupTitle, sum, 'GROUP'), reset);
    let cursor = angle;
    for (const [index, task] of group.entries()) {
      const stop = cursor + task[metric] / total * TAU;
      segment(svg, ringSector(cursor, stop, 77, 103), `color-mix(in srgb, ${color} ${78 - index % 4 * 12}%, #17252d)`,
        task.title + ': ' + metricAmount(metric, task[metric]), show(task.title, task[metric], 'TASK'), reset);
      cursor = stop;
    }
    angle = end;
  }
  figure.append(graph, detail);
  return figure;
}

export function renderSunbursts(target: HTMLElement, tasks: TaskStats[], selected: SunburstFilter, onSelect: (value: SunburstFilter) => void, leading: HTMLElement) {
  const charts = element('div', 'dispatch-charts');
  const legend = element('div', 'dispatch-legend');
  const hasPending = tasks.some((task) => task.category === null);
  let focus: SunburstFilter = selected === 'pending' && !hasPending ? null : selected;
  const legendEntries: { id: TaskCategory | 'pending'; title: string; color: string; pending?: boolean }[] = [
    ...(hasPending ? [{ id: 'pending' as const, title: pendingCategoryLabel, color: pendingCategoryColor, pending: true }] : []),
    ...(Object.keys(categories) as TaskCategory[]).map((category) => ({
      id: category, title: categories[category].title, color: categories[category].color,
    })),
  ];
  for (const { id, title, color, pending } of legendEntries) {
    const key = element('button', '', title);
    key.type = 'button';
    key.dataset.category = id;
    if (pending) key.dataset.pending = 'true';
    key.setAttribute('aria-pressed', 'false');
    key.addEventListener('click', () => {
      focus = focus === id ? null : id;
      onSelect(focus);
      update();
    });
    const dot = element('i', '');
    dot.style.backgroundColor = color;
    key.prepend(dot);
    legend.append(key);
  }
  function update() {
    const shown = focus === 'pending'
      ? tasks.filter((task) => task.category === null)
      : focus ? tasks.filter((task) => task.category === focus) : tasks;
    charts.replaceChildren(leading, ...options.map(([metric, title]) => makeChart(metric, title, shown)));
    for (const key of legend.querySelectorAll('button')) key.setAttribute('aria-pressed', String(key.dataset.category === focus));
  }
  update();
  target.append(charts, legend);
}
