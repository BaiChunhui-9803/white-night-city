import { commitTime } from '../data/repository-activity';
import { repositoryGraphLimit, repositoryGraphPageSize, type RepositoryGraph, type RepositoryGraphCommit } from '../data/repository-branches';
import { element as node } from './render-record';

const svgNamespace = 'http://www.w3.org/2000/svg';
const rowHeight = 38;
const middle = rowHeight / 2;
const x = (column: number) => 10 + 13 * column;
const colors = ['#91d3af', '#83b6eb', '#e5be7b', '#bea6eb', '#75c9ce', '#d996b8'];
const graphDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Shanghai' });
const endpoint = '/studio/repositories.json';

type Lane = { parent: string; color: number };

function drawGraph({ commits, base }: RepositoryGraph) {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const trunk = new Set<string>();
  let main: RepositoryGraphCommit | undefined = bySha.get(base ?? '') ?? commits[0];
  while (main && !trunk.has(main.sha)) {
    trunk.add(main.sha);
    main = bySha.get(main.parents[0]);
  }

  const lanes: (Lane | undefined)[] = [undefined];
  let lastColumn = 0, nextColor = 1;
  const available = (taken?: ReadonlySet<number>) => {
    let slot = 1;
    while (lanes[slot] || taken?.has(slot)) slot++;
    return slot;
  };
  const plots = commits.map(({ sha, parents }) => {
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('height', String(rowHeight));
    svg.setAttribute('aria-hidden', 'true');
    const incoming = lanes.flatMap((lane, index) => lane?.parent === sha ? [index] : []);
    const column = trunk.has(sha) ? 0 : incoming[0] ?? available();
    const color = column === 0 ? 0 : lanes[column]?.color ?? nextColor++;
    lastColumn = Math.max(lastColumn, column);

    function line(from: number, to: number, start: number, end: number, shade: number, outside = false) {
      const path = document.createElementNS(svgNamespace, 'path');
      const a = x(from), b = x(to), bend = (start + end) / 2;
      const curve = a === b ? `V ${end}` : `C ${a} ${bend}, ${b} ${bend}, ${b} ${end}`;
      path.setAttribute('d', `M ${a} ${start} ${curve}`);
      path.setAttribute('stroke', colors[shade % colors.length]);
      if (outside) path.setAttribute('stroke-dasharray', '2 3');
      svg.append(path);
    }

    lanes.forEach((lane, index) => {
      if (!lane) return;
      if (lane.parent === sha) {
        line(index, column, 0, middle, lane.color);
        lanes[index] = undefined;
      } else {
        line(index, index, 0, rowHeight, lane.color);
      }
    });
    const used = new Set([column]);
    parents.forEach((parent, index) => {
      const target = index === 0 ? column : available(used);
      const shade = index === 0 ? color : nextColor++;
      const visible = bySha.has(parent);
      if (visible) lanes[target] = { parent, color: shade };
      used.add(target);
      lastColumn = Math.max(lastColumn, target);
      line(column, target, middle, visible ? rowHeight : rowHeight - 2, shade, !visible);
    });

    const dot = document.createElementNS(svgNamespace, 'circle');
    dot.setAttribute('cx', String(x(column)));
    dot.setAttribute('cy', String(middle));
    dot.setAttribute('r', parents.length > 1 ? '4.5' : '3.3');
    dot.setAttribute('stroke', colors[color % colors.length]);
    dot.setAttribute('fill', parents.length > 1 ? '#101e25' : colors[color % colors.length]);
    svg.append(dot);
    return svg;
  });
  return { plots, width: x(lastColumn) + 10 };
}

function renderCommits(list: HTMLOListElement, graph: RepositoryGraph) {
  const { plots, width } = drawGraph(graph);
  list.style.setProperty('--history-graph-width', width + 'px');
  list.style.setProperty('--history-row-height', rowHeight + 'px');
  list.replaceChildren(...graph.commits.map((commit, index) => {
    const { sha, parents, date, author, subject, refs } = commit;
    const row = node('li', 'repo-history-row');
    row.dataset.sha = sha;
    row.title = [subject, sha, date && commitTime(date) + ' · UTC+8', author,
      refs.map(({ name }) => name).join(' · '), parents.length ? 'Parents ' + parents.map((id) => id.slice(0, 7)).join(' · ') : 'Root commit']
      .filter(Boolean).join('\n');
    if (parents.length > 1) row.dataset.merge = '';
    const label = node('div', 'repo-history-label');
    const badges = node('div', 'repo-history-refs');
    badges.append(...refs.map(({ name, kind }) => {
      const badge = node('span', 'repo-history-ref', name);
      badge.dataset.kind = kind;
      return badge;
    }));
    if (badges.childElementCount) label.append(badges);
    label.append(node('span', 'repo-history-subject', subject || '(No commit message)'));
    const time = node('time', '', date ? graphDay.format(Date.parse(date)) : '');
    time.dateTime = date;
    const meta = node('div', 'repo-history-meta');
    meta.append(node('code', '', sha.slice(0, 7)), time);
    row.append(plots[index], label, meta);
    return row;
  }));
}

export function createRepositoryGraph(repository: string, refreshBranches: () => Promise<void>) {
  const section = node('section', 'repo-commit-graph');
  const header = node('header', 'repo-history-heading');
  const fetchButton = node('button', 'repo-refresh', 'Fetch from GitHub');
  fetchButton.type = 'button';
  fetchButton.title = 'Update remote-tracking branches from GitHub';
  fetchButton.hidden = true;
  const older = node('button', 'repo-refresh', 'Show older');
  older.type = 'button';
  older.hidden = true;
  const actions = node('div', 'repo-history-actions');
  actions.append(older, fetchButton);
  header.append(node('h5', '', 'Commit history'), actions);
  const status = node('p', 'repo-branches-status');
  status.setAttribute('role', 'status');
  const scroll = node('div', 'repo-history-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', 'Git commit history');
  const list = node('ol', 'repo-history-rows');
  scroll.append(list);
  scroll.hidden = true;
  section.append(header, status, scroll);

  let active: AbortController | undefined;
  let fetching = false;
  let limit = repositoryGraphPageSize;
  let graph: RepositoryGraph | undefined;
  function controls() {
    older.disabled = fetchButton.disabled = fetching || !!active;
  }
  function message(text: string, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  async function read(count = limit, notice = '') {
    active?.abort();
    const request = new AbortController();
    active = request;
    controls();
    if (!graph) message('Reading commits…');
    try {
      const params = new URLSearchParams({ view: 'graph', repository, limit: String(count) });
      const response = await fetch(endpoint + '?' + params, { signal: request.signal });
      if (request.signal.aborted) return;
      if (response.status === 404) {
        graph = undefined;
        scroll.hidden = fetchButton.hidden = older.hidden = true;
        list.replaceChildren();
        message('Register a local checkout to see commit history.');
        return;
      }
      if (!response.ok) throw new Error('Could not read Git history.');
      const next = await response.json() as RepositoryGraph;
      if (request.signal.aborted) return;
      renderCommits(list, next);
      graph = next;
      limit = count;
      fetchButton.hidden = false;
      scroll.hidden = !graph.commits.length;
      older.hidden = !graph.hasMore || count >= repositoryGraphLimit;
      const summary = graph.commits.length ? (graph.hasMore ? 'Latest ' : '') + graph.commits.length
        + (graph.commits.length === 1 ? ' commit' : ' commits') + ' · UTC+8' : 'No commits in this checkout.';
      message([notice, summary, graph.shallow ? 'Shallow checkout' : ''].filter(Boolean).join(' · '));
    } catch {
      if (!request.signal.aborted) message(graph ? 'Could not refresh Git history. Showing the last read.' : 'Could not read Git history.', true);
    } finally {
      if (active === request) { active = undefined; controls(); }
    }
  }

  older.addEventListener('click', () => void read(Math.min(limit + repositoryGraphPageSize, repositoryGraphLimit)));
  fetchButton.addEventListener('click', async () => {
    fetching = true;
    controls();
    message('Fetching branches from GitHub…');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'fetch', repository }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? 'Could not fetch branches from GitHub.');
      }
      await Promise.all([read(limit, 'Fetched from GitHub'), refreshBranches()]);
    } catch (error) {
      message(error instanceof Error ? error.message : 'Could not fetch branches from GitHub.', true);
    } finally { fetching = false; controls(); }
  });
  return { section, refresh: () => fetching ? Promise.resolve() : read() };
}
