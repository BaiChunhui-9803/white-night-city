import '../styles/dispatch.css';
import { addCalendarDays, dateCount, type GitActivity, type GitHubCalendar } from '../data/dispatch';
import { element } from '../scripts/render-record';
import { watchSavedRefresh } from './refresh-client';

const monthName = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });

async function fetchActivity<T>(query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/studio/dispatch.json?' + query, { signal });
  if (!response.ok) throw new Error('Git activity is unavailable.');
  return response.json();
}

function profileCalendar(signal: AbortSignal, refresh = false) {
  return fetchActivity<GitHubCalendar>('view=github-contributions' + (refresh ? '&refresh=1' : ''), signal);
}

async function loadGitActivity(signal: AbortSignal, refresh = false) {
  const [local, profile] = await Promise.allSettled([fetchActivity<GitActivity>('view=git', signal), profileCalendar(signal, refresh)]);
  return { local: local.status === 'fulfilled' ? local.value : null, profile: profile.status === 'fulfilled' ? profile.value : null };
}

function workingTree(data: GitActivity | null | undefined) {
  const stats = element('dl', 'dispatch-git-status');
  for (const [label, value] of [
    ['Branch', data?.branch ?? (data === null ? 'Unavailable' : '—')],
    ['Upstream', data?.upstream ? data.upstream + ' · +' + data.ahead + ' / −' + data.behind : '—'],
    ['Changed', data ? String(data.changed) : '—'],
    ['Untracked', data ? String(data.untracked) : '—'],
  ]) {
    const item = element('div', '');
    const detail = element('dd', '', value);
    detail.title = value;
    item.append(element('dt', '', label), detail);
    stats.append(item);
  }
  return stats;
}

export function mountDispatchGit(target: HTMLElement) {
  const lifetime = new AbortController();
  const section = element('section', 'dispatch-git');
  const header = element('header', 'dispatch-git-tools');
  const refresh = element('button', 'dispatch-button', 'Refresh Git');
  refresh.type = 'button';
  header.append(element('h3', '', 'Git activity'), refresh);
  const status = element('p', 'sr-only');
  status.setAttribute('role', 'status');
  const content = element('div', '');
  content.append(gitHeatmap(undefined), workingTree(undefined));
  let displayed: string | undefined;
  section.append(header, status, content);
  target.append(section);

  async function load(force = false) {
    if (refresh.disabled || lifetime.signal.aborted) return;
    refresh.disabled = true;
    status.textContent = 'Reading GitHub contributions and the local working tree…';
    const { local, profile } = await loadGitActivity(lifetime.signal, force);
    if (lifetime.signal.aborted || !section.isConnected) return;
    const key = JSON.stringify([profile?.checkedAt, profile?.stale, local?.branch, local?.upstream, local?.ahead, local?.behind, local?.changed, local?.untracked]);
    if (key !== displayed) {
      displayed = key;
      content.replaceChildren(gitHeatmap(profile), workingTree(local));
    }
    status.textContent = profile ? 'Git activity updated.' : 'GitHub contributions are unavailable. Use Refresh Git to retry.';
    refresh.disabled = false;
  }
  refresh.addEventListener('click', () => void load(true), { signal: lifetime.signal });
  watchSavedRefresh(lifetime.signal, load);
  void load();
  return () => lifetime.abort();
}

function gitHeatmap(data: GitHubCalendar | null | undefined) {
  const history = element('figure', 'dispatch-git-history');
  const firstWeek = data ? addCalendarDays(data.dates.from, -new Date(data.dates.from + 'T12:00:00Z').getUTCDay()) : '';
  const weeks = data ? Math.ceil(dateCount({ from: firstWeek, to: data.dates.to }) / 7) : 53;
  const heading = element('figcaption', 'dispatch-git-heading');
  if (data) {
    const total = Object.values(data.days).reduce((sum, day) => sum + day.count, 0);
    const profile = element('a', 'text-link', 'GitHub · ' + data.user + ' ↗');
    profile.href = 'https://github.com/' + encodeURIComponent(data.user);
    profile.target = '_blank';
    profile.rel = 'noopener noreferrer';
    heading.append(element('span', '', total + (total === 1 ? ' contribution' : ' contributions') + ' · Past year'), profile);
    if (data.stale) heading.append(element('span', 'dispatch-muted', 'Cached · ' + beijingTime.format(new Date(data.checkedAt))));
  } else {
    history.dataset.placeholder = 'true';
    heading.append(element('span', '', data === null ? 'GitHub contributions unavailable' : 'Reading GitHub contributions…'));
  }
  history.append(heading);
  const viewport = element('div', 'dispatch-git-viewport');
  const months = element('div', 'dispatch-git-months');
  const graph = element('div', 'dispatch-git-grid');
  const weekdays = element('div', 'dispatch-git-weekdays');
  for (const day of ['Mon', 'Wed', 'Fri']) weekdays.append(element('span', '', day));
  months.style.setProperty('--weeks', String(weeks));
  graph.setAttribute('role', 'group');
  graph.setAttribute('aria-label', 'Daily GitHub contributions');
  if (!data) viewport.setAttribute('aria-hidden', 'true');
  const focus = element('p', 'dispatch-git-day-note', 'GitHub contribution dates');
  let lastMonth = '';
  for (let index = 0; index < weeks * 7; index++) {
    const cell = element('span', 'dispatch-git-cell');
    graph.append(cell);
    if (!data) continue;
    const date = addCalendarDays(firstWeek, index);
    const activity = data.days[date];
    if (!activity) {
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
      const { count, level } = activity;
      const summary = date + ' · ' + count + (count === 1 ? ' contribution' : ' contributions');
      cell.dataset.level = String(level);
      cell.title = summary;
      cell.setAttribute('role', 'img');
      cell.setAttribute('aria-label', summary);
      if (count) cell.tabIndex = 0;
      cell.addEventListener('pointerenter', () => { focus.textContent = summary; });
      cell.addEventListener('focus', () => { focus.textContent = summary; });
    }
  }
  const legend = element('div', 'dispatch-git-key');
  legend.append(element('span', '', 'Less'));
  for (const level of [0, 1, 2, 3, 4]) {
    const cell = element('i', 'dispatch-git-cell');
    cell.dataset.level = String(level);
    cell.setAttribute('aria-hidden', 'true');
    legend.append(cell);
  }
  legend.append(element('span', '', 'More'));
  viewport.append(months, weekdays, graph);
  const caption = element('div', 'dispatch-git-caption');
  if (!data) caption.setAttribute('aria-hidden', 'true');
  caption.append(focus, legend);
  history.append(viewport, caption);
  return history;
}

export function mountLaboratoryGit(target: HTMLElement) {
  const lifetime = new AbortController();
  target.append(element('h3', '', 'Git activity'));
  const status = element('p', 'dispatch-muted', 'Reading GitHub contributions…');
  status.setAttribute('role', 'status');
  const history = element('div', '');
  history.append(status);
  target.append(history);
  let displayed = '';
  async function load() {
    try {
      const data = await profileCalendar(lifetime.signal);
      const key = data.checkedAt + String(data.stale);
      if (target.isConnected && !lifetime.signal.aborted && key !== displayed) {
        displayed = key;
        history.replaceChildren(gitHeatmap(data));
      }
    } catch {
      if (!lifetime.signal.aborted && status.isConnected) status.textContent = 'GitHub contributions are unavailable.';
    }
  }
  watchSavedRefresh(lifetime.signal, load);
  void load();
  return () => lifetime.abort();
}
