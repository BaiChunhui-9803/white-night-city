import '../styles/dispatch.css';
import { addCalendarDays, dateCount, mondayOf, weekdays, type Dates, type GitActivity, type GitHubCalendar } from '../data/dispatch';
import type { BiweeklyPeriod } from '../data/biweekly';
import { element } from '../scripts/render-record';
import { watchSavedRefresh } from './refresh-client';
import { relayButton } from './relay-control';

const monthName = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const beijingTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const briefDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const utcDate = (day: string) => new Date(day + 'T12:00:00Z');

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

function gitPeriodRelay(source: () => { calendar?: GitHubCalendar | null; period?: BiweeklyPeriod }, laboratory = false) {
  const relay = relayButton(async () => {
    const { calendar, period } = source();
    if (!calendar || !period) throw new Error('Wait for the biweekly contribution calendar to load.');
    const { gitProfileRelayCapture } = await import('./relay-captures');
    const route = laboratory ? '/#laboratory/records/archive'
      : '/?' + new URLSearchParams({ view: 'activity', focus: 'contributions', period: String(period.id) }) + '#dispatch';
    return gitProfileRelayCapture(calendar, period, route);
  }, 'dispatch-button', 'Add biweekly Git activity to tray');
  relay.disabled = true;
  return relay;
}

export function mountDispatchGit(target: HTMLElement) {
  const lifetime = new AbortController();
  const section = element('section', 'dispatch-git');
  const header = element('header', 'dispatch-git-tools');
  const refresh = element('button', 'dispatch-button', 'Refresh Git');
  refresh.type = 'button';
  let selectedPeriod: BiweeklyPeriod | undefined;
  let local: GitActivity | null | undefined, profile: GitHubCalendar | null | undefined;
  const period = () => selectedPeriod ?? profile?.biweeklyPeriod;
  const relay = gitPeriodRelay(() => ({ calendar: profile, period: period() }));
  const actions = element('div', 'dispatch-git-actions');
  actions.append(refresh, relay);
  header.append(element('h3', '', 'Git activity'), actions);
  const status = element('p', 'sr-only');
  status.setAttribute('role', 'status');
  const content = element('div', '');
  content.append(gitHeatmap(undefined), workingTree(undefined));
  let displayed: string | undefined;
  section.append(header, status, content);
  target.append(section);

  function paint() {
    const dates = period();
    relay.disabled = !profile || !dates;
    const key = JSON.stringify([profile?.checkedAt, profile?.stale, dates?.from, dates?.to,
      local?.branch, local?.upstream, local?.ahead, local?.behind, local?.changed, local?.untracked]);
    if (key !== displayed) {
      displayed = key;
      content.replaceChildren(gitHeatmap(profile, dates), workingTree(local));
    }
  }

  async function load(force = false) {
    if (refresh.disabled || lifetime.signal.aborted) return;
    refresh.disabled = true;
    status.textContent = 'Reading GitHub contributions and the local working tree…';
    const result = await loadGitActivity(lifetime.signal, force);
    if (lifetime.signal.aborted || !section.isConnected) return;
    local = result.local;
    profile = result.profile;
    paint();
    status.textContent = profile ? 'Git activity updated.' : 'GitHub contributions are unavailable. Use Refresh Git to retry.';
    refresh.disabled = false;
  }
  refresh.addEventListener('click', () => void load(true), { signal: lifetime.signal });
  watchSavedRefresh(lifetime.signal, load);
  void load();
  return { setPeriod(value?: BiweeklyPeriod) { selectedPeriod = value; if (profile !== undefined) paint(); },
    dispose() { lifetime.abort(); } };
}

function gitHeatmap(data: GitHubCalendar | null | undefined, period?: Dates) {
  const history = element('figure', 'dispatch-git-history');
  const firstMonday = data ? mondayOf(data.dates.from) : '';
  const weeks = data ? Math.ceil(dateCount({ from: firstMonday, to: data.dates.to }) / 7) : 53;
  history.style.setProperty('--weeks', String(weeks));
  const heading = element('figcaption', 'dispatch-git-heading');
  if (data) {
    const total = Object.values(data.days).reduce((sum, day) => sum + day.count, 0);
    const profile = element('a', 'text-link', 'GitHub · ' + data.user + ' ↗');
    profile.href = 'https://github.com/' + encodeURIComponent(data.user);
    profile.target = '_blank';
    profile.rel = 'noopener noreferrer';
    const dates = briefDay.formatRange(utcDate(data.dates.from), utcDate(data.dates.to));
    heading.append(element('span', '', total + (total === 1 ? ' contribution' : ' contributions') + ' · ' + dates), profile);
    if (data.stale) heading.append(element('span', 'dispatch-muted', 'Cached · ' + beijingTime.format(new Date(data.checkedAt))));
  } else {
    history.dataset.placeholder = 'true';
    heading.append(element('span', '', data === null ? 'GitHub contributions unavailable' : 'Reading GitHub contributions…'));
  }
  history.append(heading);
  const viewport = element('div', 'dispatch-git-viewport');
  const months = element('div', 'dispatch-git-months');
  const graph = element('div', 'dispatch-git-grid');
  const weekLabels = element('div', 'dispatch-git-weekdays');
  for (const [index, day] of weekdays.entries()) {
    if (index % 2) continue;
    const label = element('span', '', day);
    label.style.gridRow = String(index + 1);
    weekLabels.append(label);
  }
  graph.setAttribute('role', 'group');
  graph.setAttribute('aria-label', 'Daily GitHub contributions, Monday to Sunday');
  if (!data) viewport.setAttribute('aria-hidden', 'true');
  const periodText = period ? 'Biweekly · ' + briefDay.formatRange(utcDate(period.from), utcDate(period.to)) : 'GitHub contribution dates';
  const focus = element('p', 'dispatch-git-day-note', periodText);
  const marked = (date: string) => !!period && !!data?.days[date] && date >= period.from && date <= period.to;
  let lastMonth = '';
  for (let index = 0; index < weeks * 7; index++) {
    const cell = element('span', 'dispatch-git-cell');
    graph.append(cell);
    if (!data) continue;
    const date = addCalendarDays(firstMonday, index);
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
      if (marked(date)) {
        const edges: string[] = [];
        if (index % 7 === 0 || !marked(addCalendarDays(date, -1))) edges.push('top');
        if (index % 7 === 6 || !marked(addCalendarDays(date, 1))) edges.push('bottom');
        if (!marked(addCalendarDays(date, -7))) edges.push('left');
        if (!marked(addCalendarDays(date, 7))) edges.push('right');
        cell.dataset.biweeklyEdges = edges.join(' ');
      }
      cell.dataset.date = date;
      cell.dataset.level = String(level);
      cell.title = summary;
      cell.setAttribute('role', 'img');
      cell.setAttribute('aria-label', summary);
      if (count) cell.tabIndex = 0;
      cell.addEventListener('pointerenter', () => { focus.textContent = summary; });
      cell.addEventListener('focus', () => { focus.textContent = summary; });
      cell.addEventListener('pointerleave', () => { if (document.activeElement !== cell) focus.textContent = periodText; });
      cell.addEventListener('blur', () => { focus.textContent = periodText; });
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
  viewport.append(months, weekLabels, graph);
  const caption = element('div', 'dispatch-git-caption');
  if (!data) caption.setAttribute('aria-hidden', 'true');
  if (period) focus.dataset.biweekly = '';
  caption.append(focus, legend);
  history.append(viewport, caption);
  return history;
}

export function mountLaboratoryGit(target: HTMLElement) {
  const lifetime = new AbortController();
  let profile: GitHubCalendar | undefined;
  let collapsed = false;
  const heading = element('header', 'dispatch-git-tools');
  const titleGroup = element('div', 'laboratory-git-title');
  const summary = element('span', 'laboratory-git-summary', '');
  titleGroup.append(element('h3', '', 'Git activity'), summary);
  const actions = element('div', 'dispatch-git-actions');
  const relay = gitPeriodRelay(() => ({ calendar: profile, period: profile?.biweeklyPeriod }), true);
  const toggle = element('button', 'dispatch-button laboratory-git-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'true');
  toggle.setAttribute('aria-label', 'Collapse Git activity');
  const toggleIcon = element('span', 'laboratory-git-toggle-icon', '▾');
  toggleIcon.setAttribute('aria-hidden', 'true');
  const toggleText = element('span', '', 'Collapse');
  toggle.append(toggleIcon, toggleText);
  actions.append(relay, toggle);
  heading.append(titleGroup, actions);
  target.append(heading);
  const status = element('p', 'dispatch-muted', 'Reading GitHub contributions…');
  status.setAttribute('role', 'status');
  const body = element('div', 'laboratory-git-body');
  body.id = 'laboratory-git-body';
  toggle.setAttribute('aria-controls', body.id);
  const bodyInner = element('div', 'laboratory-git-body-inner');
  const history = element('div', '');
  history.append(status);
  bodyInner.append(history);
  body.append(bodyInner);
  target.append(body);
  toggle.addEventListener('click', () => {
    collapsed = !collapsed;
    target.toggleAttribute('data-collapsed', collapsed);
    body.inert = collapsed;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Expand Git activity' : 'Collapse Git activity');
    toggleText.textContent = collapsed ? 'Expand' : 'Collapse';
  }, { signal: lifetime.signal });
  let displayed = '';
  async function load() {
    try {
      const data = await profileCalendar(lifetime.signal);
      const key = [data.checkedAt, data.stale, data.biweeklyPeriod?.from, data.biweeklyPeriod?.to].join('/');
      if (target.isConnected && !lifetime.signal.aborted && key !== displayed) {
        displayed = key;
        profile = data;
        relay.disabled = !profile.biweeklyPeriod;
        const total = Object.values(data.days).reduce((acc, day) => acc + day.count, 0);
        summary.textContent = total + (total === 1 ? ' contribution' : ' contributions');
        history.replaceChildren(gitHeatmap(data, data.biweeklyPeriod));
      }
    } catch {
      if (!lifetime.signal.aborted && status.isConnected) status.textContent = 'GitHub contributions are unavailable.';
    }
  }
  watchSavedRefresh(lifetime.signal, load);
  void load();
  return () => lifetime.abort();
}
