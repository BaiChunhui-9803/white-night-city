import { attendanceDuration, attendanceShifts, attendanceWeekDays, type AttendanceReport } from '../data/attendance';
import { categories, dayMilliseconds, type Dates, type Metric, type TaskCategory, type TaskStats } from '../data/dispatch';
import type { WorkReport } from '../data/dispatch-work';
import type { ReportSection } from '../data/module-catalog';
import type { RelayCapture } from '../data/resource-relay';
import { metricAmount } from './dispatch-sunburst';
import { figureCanvas, imageBlob } from './relay-images';

const range = (dates: Dates) => dates.from + ' – ' + dates.to;
const categoryIds = Object.keys(categories) as TaskCategory[];
const metrics = [['milliseconds', 'Elapsed time'], ['exchanges', 'Q&A turns'], ['tokens', 'Tokens']] as const;
type PlotStyle = { size?: number; bold?: boolean; color?: string; align?: CanvasTextAlign; maxWidth?: number };

function plot(width: number, height: number) {
  const { canvas, ctx } = figureCanvas(width, height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  function label(text: string, x: number, y: number, { size = 16, bold = false, color = '#253d39', align = 'left', maxWidth }: PlotStyle = {}) {
    ctx.fillStyle = color;
    ctx.font = (bold ? '600 ' : '') + size + 'px Geist, "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = align;
    if (maxWidth) ctx.fillText(text, x, y, maxWidth);
    else ctx.fillText(text, x, y);
  }
  function fill(color: string, x: number, y: number, width: number, height: number) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width, height);
  }
  return { ctx, label, fill, toBlob: () => imageBlob(canvas) };
}

export function attendanceRelayCapture(report: AttendanceReport): RelayCapture {
  const days = attendanceWeekDays(report);
  const label = 'Weekly attendance';
  const rows = attendanceShifts.map((shift, index) => [shift.label, ...days.map(({ shifts }) =>
    shifts[index] ? attendanceDuration(shifts[index].credited, true) : '—')]);
  rows.push(['Total', ...days.map(({ total }) => total === null ? '—' : attendanceDuration(total, true))]);
  const known = days.some(({ total }) => total !== null);
  return { kind: 'Attendance', title: label, detail: range(report.dates), sections: [{
    title: label, route: '/?view=activity&focus=attendance#dispatch', scope: range(report.dates) + ' · Asia/Shanghai',
    columns: ['Shift', ...days.map(({ weekday, date }) => weekday + ' ' + date.slice(-2))], rows,
    widths: [1.25, 1, 1, 1, 1, 1, 1, 1],
    note: (known ? 'Week total ' + attendanceDuration(days.reduce((sum, { total }) => sum + (total ?? 0), 0)) + ' · ' : '')
      + 'Morning capped at 5h · Afternoon capped at 3h30m · Evening uncapped',
  }] };
}

const total = (tasks: TaskStats[], metric: Metric) => tasks.reduce((sum, task) => sum + task[metric], 0);

async function codexOverview(tasks: TaskStats[], work: WorkReport) {
  const chart = plot(1080, 334), { ctx, label, fill } = chart;
  const centerY = 131;
  for (const [index, [metric, title]] of metrics.entries()) {
    const centerX = 180 + index * 360;
    const amount = total(tasks, metric);
    label(title, centerX, 22, { size: 20, bold: true, align: 'center' });
    function arc(radius: number, from: number, to: number, stroke: string, width: number) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, from, to);
      ctx.stroke();
    }
    for (const radius of [57, 81]) arc(radius, 0, Math.PI * 2, '#e7eeec', 17);
    let angle = -Math.PI / 2;
    for (const id of categoryIds) {
      const group = tasks.filter((task) => task.category === id && task[metric] > 0);
      const sum = total(group, metric);
      if (!sum) continue;
      const end = angle + sum / amount * Math.PI * 2;
      arc(57, angle, end, categories[id].color, 17);
      let cursor = angle;
      for (const [part, task] of group.entries()) {
        const next = cursor + task[metric] / amount * Math.PI * 2;
        ctx.globalAlpha = .92 - part % 4 * .15;
        arc(81, cursor, next, categories[id].color, 17);
        ctx.globalAlpha = 1;
        cursor = next;
      }
      angle = end;
    }
    label(metricAmount(metric, amount, true), centerX, centerY, { size: 17, bold: true, align: 'center' });
  }
  categoryIds.forEach((id, index) => {
    fill(categories[id].color, 29 + index * 348, 234, 12, 12);
    label(categories[id].title, 48 + index * 348, 240);
  });
  if (work.shares) {
    label('Work-weighted focus', 29, 277, { bold: true, size: 18 });
    let x = 29;
    for (const id of categoryIds) {
      const share = work.shares[id];
      const width = share * 1022;
      fill(categories[id].color, x, 296, width, 23);
      if (width > 45) label((share * 100).toFixed(1) + '%', x + width / 2, 308, { align: 'center', color: '#182b28' });
      x += width;
    }
  }
  return chart.toBlob();
}

async function codexTimeline(days: WorkReport['days']) {
  const chart = plot(1080, 71 + days.length * 35), { label, fill } = chart;
  const left = 136, width = 810, intervalX = (value: number) => left + value / dayMilliseconds * width;
  const legend = [['At work', '#648d7d'], ['Off work', '#dce7e3'], ...categoryIds.map((id) => [categories[id].title, categories[id].color])];
  legend.forEach(([text, color], index) => {
    fill(color, 20 + index * 211, 13, 12, 12);
    label(text, 39 + index * 211, 19);
  });
  for (let hour = 0; hour <= 24; hour += 4) {
    const x = left + hour / 24 * width;
    label(String(hour).padStart(2, '0') + ':00', x, 45, { align: 'center', size: 13 });
    fill('#d9e5df', x, 59, 1, days.length * 35);
  }
  for (const [index, day] of days.entries()) {
    const y = 62 + index * 35;
    label(day.date, 20, y + 14, { size: 15 });
    fill('#e4ece9', left, y, day.visibleUntil / dayMilliseconds * width, 7);
    for (const [from, to] of day.work) fill('#648d7d', intervalX(from), y, intervalX(to) - intervalX(from), 7);
    for (const [lane, id] of categoryIds.entries()) {
      for (const { from, to } of day.activity[id]) fill(categories[id].color, intervalX(from), y + 9 + lane * 6,
        Math.max(1, intervalX(to) - intervalX(from)), 5);
    }
    label(day.elapsed ? metricAmount('milliseconds', day.elapsed) : '—', 971, y + 14, { size: 15 });
    fill('#dae5e0', 15, y + 30, 1040, 1);
  }
  return chart.toBlob();
}

export async function codexRelayCapture(dates: Dates, tasks: TaskStats[], work: WorkReport): Promise<RelayCapture> {
  const route = '/?' + new URLSearchParams({ view: 'activity', from: dates.from, to: dates.to }) + '#dispatch';
  const label = 'Codex activity · ' + range(dates);
  const table = (group: TaskStats[]) => metrics.map(([metric]) => metricAmount(metric, total(group, metric)));
  const sections: ReportSection[] = [{
    title: 'Codex activity overview', route, scope: range(dates) + ' · Asia/Shanghai',
    columns: ['Category', ...metrics.map(([, name]) => name)], widths: [2, 1, 1, 1],
    rows: [...categoryIds.map((id) => [categories[id].title, ...table(tasks.filter((task) => task.category === id))]), ['Total', ...table(tasks)]],
    figure: { image: await codexOverview(tasks, work), caption: 'Inner rings show categories. Outer rings show tasks.' },
  }];
  for (let i = 0; i < work.days.length; i += 14) {
    const days = work.days.slice(i, i + 14);
    sections.push({ title: 'Work hours and Codex timeline', route, scope: days[0].date + ' – ' + days.at(-1)!.date,
      columns: [], rows: [], figure: { image: await codexTimeline(days), caption: 'Daily work intervals and elapsed Codex activity · UTC+8' } });
  }
  if (!work.days.length) sections.push({ title: 'Work hours and Codex timeline', route, scope: range(dates), columns: [], rows: [],
    paragraphs: ['No past dates are available in this range.'] });
  return { kind: 'Codex activity', title: label, detail: range(dates), sections };
}

type GitDay = { date: string; total: number; activity: { name: string; color: string; count: number }[] };

async function gitChart(days: GitDay[]) {
  const repos = [...new Map(days.flatMap(({ activity }) => activity.map((entry) => [entry.name, entry.color] as const)))];
  const chart = plot(1080, 232 + Math.ceil(repos.length / 4) * 27), { label, fill } = chart;
  const max = Math.max(1, ...days.map((day) => day.total));
  const width = 1040 / days.length;
  fill('#b5c9c1', 20, 183, 1040, 1);
  for (const [index, day] of days.entries()) {
    const x = 20 + (index + .5) * width;
    let y = 183;
    const barWidth = Math.min(39, width * .57);
    for (const repo of day.activity) {
      const height = repo.count / max * 148;
      y -= height;
      fill(repo.color, x - barWidth / 2, y, barWidth, height);
    }
    label(String(day.total), x, y - 12, { align: 'center', bold: true });
    label(day.date.slice(5), x, 203, { align: 'center', size: 13 });
  }
  for (const [index, [name, color]] of repos.entries()) {
    const x = 20 + index % 4 * 260, y = 226 + Math.floor(index / 4) * 27;
    fill(color, x, y, 12, 12);
    label(name, x + 19, y + 6, { size: 14, maxWidth: 227 });
  }
  return chart.toBlob();
}

export async function gitRelayCapture(dates: Dates, days: GitDay[], partial: boolean, mode: 'week' | 'biweekly'): Promise<RelayCapture> {
  const title = mode === 'biweekly' ? 'Biweekly Git activity' : 'Git activity · Last 7 days';
  const route = (mode === 'biweekly' ? '/?gitRange=biweekly' : '/') + '#laboratory/records/archive';
  const sections: ReportSection[] = [];
  for (let i = 0; i < days.length; i += 14) {
    const group = days.slice(i, i + 14);
    sections.push({ title, route, scope: group[0].date + ' – ' + group.at(-1)!.date + ' · Visible repositories',
      columns: ['Date', 'Commits', 'Repositories'], widths: [1, .7, 3],
      rows: group.map(({ date, total, activity }) =>
        [date, partial ? (total ? '≥' + total : '—') : String(total), activity.map(({ name, count }) => name + ' ' + count).join(' · ') || '—']),
      note: partial ? 'Some repository histories are partial. Totals show saved data.' : undefined,
      figure: { image: await gitChart(group), caption: 'Daily saved commits, stacked by repository · UTC+8' },
    });
  }
  return { kind: 'Git activity', title, detail: range(dates), sections };
}
