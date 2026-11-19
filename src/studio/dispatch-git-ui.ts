import '../styles/dispatch.css';
import { addCalendarDays, dateCount, mondayOf, type GitActivity } from '../data/dispatch';
import { element } from '../scripts/render-record';

const monthName = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const level = (count: number) => count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4;

export async function loadGitActivity(signal: AbortSignal): Promise<GitActivity> {
  const response = await fetch('/studio/dispatch.json?view=git', { signal });
  if (!response.ok) throw new Error('The local Git repository could not be read.');
  return response.json();
}

export function showGit(content: HTMLElement, data: GitActivity) {
  const section = element('section', 'dispatch-git');
  section.append(element('h3', '', 'Git activity'));
  const stats = element('dl', 'dispatch-git-status');
  for (const [label, value] of [
    ['Branch', data.branch],
    ['Upstream', data.upstream ? data.upstream + ' · +' + data.ahead + ' / −' + data.behind : '—'],
    ['Changed', String(data.changed)],
    ['Untracked', String(data.untracked)],
  ]) {
    const item = element('div', '');
    item.append(element('dt', '', label), element('dd', '', value));
    stats.append(item);
  }
  section.append(stats, gitHeatmap(data));
  content.append(section);
}

export function gitHeatmap(data: Pick<GitActivity, 'dates' | 'counts'>) {
  const history = element('figure', 'dispatch-git-history');
  const total = Object.values(data.counts).reduce((sum, count) => sum + count, 0);
  const firstWeek = mondayOf(data.dates.from);
  const days = dateCount({ from: firstWeek, to: data.dates.to });
  const weeks = Math.ceil(days / 7);
  history.append(element('figcaption', '', total + ' commits · Past year · Local refs'));
  const viewport = element('div', 'dispatch-git-viewport');
  const months = element('div', 'dispatch-git-months');
  const graph = element('div', 'dispatch-git-grid');
  const weekdays = element('div', 'dispatch-git-weekdays');
  for (const day of ['Mon', 'Wed', 'Fri']) weekdays.append(element('span', '', day));
  months.style.setProperty('--weeks', String(weeks));
  graph.setAttribute('role', 'group');
  graph.setAttribute('aria-label', 'Daily Git commits');
  const focus = element('p', 'dispatch-git-day-note', 'Beijing time');
  let lastMonth = '';
  for (let index = 0; index < weeks * 7; index++) {
    const date = addCalendarDays(firstWeek, index);
    const cell = element('span', 'dispatch-git-cell');
    if (date < data.dates.from || date > data.dates.to) {
      cell.dataset.outside = 'true';
      cell.setAttribute('aria-hidden', 'true');
    } else {
      const month = date.slice(0, 7);
      if (month !== lastMonth) {
        const label = element('span', '', monthName.format(new Date(date + 'T12:00:00Z')));
        label.style.gridColumn = String(Math.floor(index / 7) + 1);
        months.append(label);
        lastMonth = month;
      }
      const count = data.counts[date] ?? 0;
      const summary = date + ' · ' + count + (count === 1 ? ' commit' : ' commits');
      cell.dataset.level = String(level(count));
      cell.title = summary;
      cell.setAttribute('role', 'img');
      cell.setAttribute('aria-label', summary);
      if (count) cell.tabIndex = 0;
      cell.addEventListener('pointerenter', () => { focus.textContent = summary; });
      cell.addEventListener('focus', () => { focus.textContent = summary; });
    }
    graph.append(cell);
  }
  const legend = element('div', 'dispatch-git-key');
  legend.append(element('span', '', 'Less'));
  for (const count of [0, 1, 2, 4, 7]) {
    const cell = element('i', 'dispatch-git-cell');
    cell.dataset.level = String(level(count));
    cell.setAttribute('aria-hidden', 'true');
    legend.append(cell);
  }
  legend.append(element('span', '', 'More'));
  viewport.append(months, weekdays, graph);
  const caption = element('div', 'dispatch-git-caption');
  caption.append(focus, legend);
  history.append(viewport, caption);
  return history;
}

export function mountLaboratoryGit(target: HTMLElement) {
  const lifetime = new AbortController();
  target.append(element('h3', '', 'Git activity'));
  const status = element('p', 'dispatch-muted', 'Reading the local Git repository…');
  status.setAttribute('role', 'status');
  target.append(status);
  void loadGitActivity(lifetime.signal).then((data) => {
    if (!target.isConnected || lifetime.signal.aborted) return;
    status.replaceWith(gitHeatmap(data));
  }).catch(() => {
    if (!lifetime.signal.aborted) status.textContent = 'Local Git activity is unavailable.';
  });
  return () => lifetime.abort();
}
