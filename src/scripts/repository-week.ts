import { addCalendarDays, dateCount, type Dates } from '../data/dispatch';
import { commitTime, type RepositoryCommitDay } from '../data/repository-activity';
import type { RepositorySummary } from '../data/repository-catalog';
import { element as node } from './render-record';
import { setPageQuery } from './copy-link';
import { relayButton } from '../studio/relay-control';

type WeekRepository = Pick<RepositorySummary, 'repository' | 'name' | 'work' | 'biweeklyWork'>;
type Activity = RepositoryCommitDay & { name: string; color: string };
type Day = { date: string; total: number; activity: Activity[] };

const colors = ['#8bd2a6', '#73b4df', '#ecc077', '#bfabed', '#73c8ca', '#e49cbd', '#c0ca7e'];
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateRange = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' });
const number = new Intl.NumberFormat('en');
const calendarDate = (day: string) => new Date(day + 'T12:00:00Z');
const commitCount = (count: number) => number.format(count) + (count === 1 ? ' commit' : ' commits');
let nextDetailsId = 0;

export function createRepositoryWeek() {
  const view = node('section', 'repo-week');
  view.hidden = true;
  view.setAttribute('aria-label', 'Repository activity by date');
  const heading = node('header', 'repo-week-heading');
  const titleGroup = node('div', 'repo-week-title-group');
  const range = node('span', 'repo-week-range', '');
  range.title = 'Asia/Shanghai · UTC+8';
  const collapseButton = node('button', 'repo-week-toggle');
  collapseButton.type = 'button';
  collapseButton.setAttribute('aria-expanded', 'true');
  collapseButton.setAttribute('aria-label', 'Collapse Git activity');
  const toggleIcon = node('span', 'repo-week-toggle-icon', '▾');
  toggleIcon.setAttribute('aria-hidden', 'true');
  const toggleText = node('span', 'repo-week-toggle-text', 'Collapse');
  collapseButton.append(toggleIcon, toggleText);
  titleGroup.append(node('h4', '', 'Git activity'), range);
  const headingTop = node('div', 'repo-week-heading-top');
  headingTop.append(titleGroup, collapseButton);
  const controls = node('div', 'repo-week-controls');
  controls.setAttribute('aria-label', 'Git activity range');
  controls.setAttribute('role', 'group');
  heading.append(headingTop, controls);
  const body = node('div', 'repo-week-body');
  body.id = 'repo-week-body-' + ++nextDetailsId;
  collapseButton.setAttribute('aria-controls', body.id);
  const bodyInner = node('div', 'repo-week-body-inner');
  const grid = node('div', 'repo-week-days');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Daily commit activity');
  const legend = node('ul', 'repo-week-legend');
  legend.setAttribute('aria-label', 'Repository colors');
  const details = node('div', 'repo-week-details');
  details.id = 'repo-week-details-' + nextDetailsId;
  details.hidden = true;
  bodyInner.append(grid, legend, details);
  body.append(bodyInner);
  view.append(heading, body);

  let collapsed = false;
  const setCollapsed = (next: boolean) => {
    collapsed = next;
    view.toggleAttribute('data-collapsed', collapsed);
    body.inert = collapsed;
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    collapseButton.setAttribute('aria-label', collapsed ? 'Expand Git activity' : 'Collapse Git activity');
    toggleText.textContent = collapsed ? 'Expand' : 'Collapse';
  };
  collapseButton.addEventListener('click', () => setCollapsed(!collapsed));

  let selection: string | undefined;
  let days: Day[] = [];
  let incomplete = false;
  let buttons = new Map<string, HTMLButtonElement>();
  const palette = new Map<string, string>();
  let mode: 'week' | 'biweekly' = new URLSearchParams(location.search).get('gitRange') === 'biweekly' ? 'biweekly' : 'week';
  let latest: { week?: Dates; biweekly?: Dates; repositories: readonly WeekRepository[] } = { repositories: [] };
  let displayed: Dates | undefined;
  const periods = (['week', 'biweekly'] as const).map((id) => {
    const button = node('button', 'repo-filter', id === 'week' ? 'Last 7 days' : 'Current biweekly');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (mode === id) return;
      mode = id;
      setPageQuery({ gitRange: id === 'biweekly' ? 'biweekly' : null });
      render();
    });
    controls.append(button);
    return { id, button };
  });
  if (import.meta.env.DEV) controls.append(relayButton(async () => {
    const dates = displayed;
    if (!dates) throw new Error('The Git activity window is unavailable.');
    const capturedMode = mode;
    const captured = days.map(({ date, total, activity }) => ({ date, total, activity: activity.map(({ name, color, count }) => ({ name, color, count })) }));
    const partial = incomplete;
    const { gitRelayCapture } = await import('../studio/relay-captures');
    return gitRelayCapture(dates, captured, partial, capturedMode);
  }, 'repo-refresh'));

  function showDetails() {
    for (const [day, button] of buttons) button.setAttribute('aria-expanded', String(day === selection));
    const chosen = days.find(({ date }) => date === selection);
    details.hidden = !chosen;
    if (!chosen) return;
    const heading = node('header', 'repo-week-detail-heading');
    heading.append(node('h5', '', fullDate.format(calendarDate(chosen.date))),
      node('span', '', (incomplete && chosen.total ? '≥' : '') + commitCount(chosen.total)));
    details.replaceChildren(heading);
    if (!chosen.activity.length) details.append(node('p', 'repo-week-note', incomplete ? 'No saved commit activity on this date.' : 'No commits on this date.'));
    for (const entry of chosen.activity) {
      const group = node('section', 'repo-week-repository');
      const title = node('h5', '', entry.name);
      title.style.setProperty('--repo-day-color', entry.color);
      title.append(node('span', '', commitCount(entry.count)));
      group.append(title);
      if (entry.commits.length) {
        const commits = node('ol', 'repo-week-commits');
        for (const commit of entry.commits) {
          const item = node('li');
          const time = node('time', '', clock.format(Date.parse(commit.date)));
          time.dateTime = commit.date;
          time.title = commitTime(commit.date) + ' · UTC+8';
          item.append(time, node('span', '', commit.title));
          commits.append(item);
        }
        group.append(commits);
      }
      const remaining = entry.count - entry.commits.length;
      if (remaining > 0) group.append(node('p', 'repo-week-note', '+' + commitCount(remaining)));
      details.append(group);
    }
    if (incomplete) details.append(node('p', 'repo-week-note', 'Some repository histories are partial.'));
  }

  function render() {
    const period = (mode === 'biweekly' ? latest.biweekly : undefined) ?? latest.week;
    view.hidden = !period;
    if (!period) return;
    displayed = period;
    for (const { id, button } of periods) {
      button.disabled = id === 'biweekly' && !latest.biweekly;
      button.setAttribute('aria-pressed', String(id === (latest.biweekly ? mode : 'week')));
    }
    const dates = Array.from({ length: dateCount(period) }, (_, index) => addCalendarDays(period.from, index));
    range.textContent = dateRange.formatRange(calendarDate(dates[0]), calendarDate(period.to));
    const repositories = latest.repositories.map((repository) => ({
      ...repository, work: mode === 'biweekly' && latest.biweekly ? repository.biweeklyWork : repository.work,
    }));
    incomplete = repositories.some(({ work }) => !work?.committed || !!work.committed.partial);
    const active = repositories.filter(({ work }) => dates.some((day) => !!work?.days?.[day]?.count))
      .sort((a, b) => a.repository.localeCompare(b.repository))
      .map((repo) => {
        const index = palette.size;
        const color = palette.get(repo.repository) ?? colors[index] ?? `hsl(${(index * 137.5) % 360} 56% 68%)`;
        palette.set(repo.repository, color);
        return { ...repo, color };
      });
    days = dates.map((date) => {
      const activity = active.flatMap(({ name, color, work }): Activity[] => {
        const day = work?.days?.[date];
        return day?.count ? [{ name, color, ...day }] : [];
      });
      return { date, total: activity.reduce((sum, item) => sum + item.count, 0), activity };
    });
    if (selection && !dates.includes(selection)) selection = undefined;
    const max = Math.max(1, ...days.map(({ total }) => total));
    const focus = grid.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.day : undefined;
    buttons = new Map();
    grid.replaceChildren(...days.map(({ date, total, activity }) => {
      const day = calendarDate(date);
      const cell = node('button', 'repo-week-day');
      cell.type = 'button';
      cell.dataset.day = date;
      cell.toggleAttribute('data-week-start', day.getUTCDay() === 1);
      cell.toggleAttribute('data-weekend', day.getUTCDay() === 0 || day.getUTCDay() === 6);
      if (date === period.to) cell.setAttribute('aria-current', 'date');
      const counts = incomplete ? (total ? '≥' + number.format(total) : '—') : number.format(total);
      const description = activity.map(({ name, count }) => name + ' ' + commitCount(count)).join(', ');
      cell.setAttribute('aria-label', fullDate.format(day) + ', ' + (incomplete ? 'saved ' : '') + commitCount(total)
        + (description ? ', ' + description : ''));
      cell.setAttribute('aria-controls', details.id);
      const dateText = node('time', 'repo-week-date', String(day.getUTCDate()));
      dateText.dateTime = date;
      dateText.title = fullDate.format(day);
      const graph = node('span', 'repo-week-plot');
      graph.setAttribute('aria-hidden', 'true');
      const stack = node('span', 'repo-week-stack');
      stack.style.blockSize = total / max * 100 + '%';
      for (const entry of activity) {
        const segment = node('span');
        segment.style.flexGrow = String(entry.count);
        segment.style.backgroundColor = entry.color;
        stack.append(segment);
      }
      graph.append(stack);
      cell.append(node('span', 'repo-week-weekday', weekday.format(day)), dateText, graph, node('strong', 'repo-week-total', counts));
      cell.addEventListener('click', () => { selection = selection === date ? undefined : date; showDetails(); });
      buttons.set(date, cell);
      return cell;
    }));
    legend.hidden = !active.length;
    legend.replaceChildren(...active.map(({ name, color }) => {
      const item = node('li', '', name);
      item.style.setProperty('--repo-day-color', color);
      return item;
    }));
    showDetails();
    if (focus) buttons.get(focus)?.focus({ preventScroll: true });
  }
  return { view, update(week: Dates | undefined, biweekly: Dates | undefined, repositories: readonly WeekRepository[]) {
    latest = { week, biweekly, repositories };
    render();
  } };
}
