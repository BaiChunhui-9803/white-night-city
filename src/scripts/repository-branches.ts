import { commitDay, commitTime } from '../data/repository-activity';
import { midnight, type Dates } from '../data/dispatch';
import { githubIncludedCommits, type BranchDifference, type LocalMergeSummary, type RepositoryBranch, type RepositoryBranchReport,
  type RepositoryBranchTip } from '../data/repository-branches';
import { createRepositoryGraph } from './repository-graph';
import { renderRepositoryMergeMap } from './repository-merge-map';
import { element as node } from './render-record';

type BranchSync = { busy: boolean; run: (branch: string, control: HTMLButtonElement) => void };
type BranchView = {
  report?: RepositoryBranchReport;
  updateOverview?: (report?: RepositoryBranchReport) => void;
  refresh?: (replace?: boolean) => Promise<void>;
  sync?: BranchSync;
  requested?: boolean;
  failed?: boolean;
};
const branchViews = new WeakMap<HTMLDetailsElement, BranchView>();

export function refreshRepositoryBranchesView(fold: HTMLDetailsElement) {
  return branchViews.get(fold)?.refresh?.(true);
}

function link(url: string, label: string) {
  const anchor = node('a', 'text-link', label);
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function comparison(difference: BranchDifference | null, base = 'base', includedRemotely?: string) {
  const text = includedRemotely && difference ? 'Included in GitHub ' + includedRemotely + ' · ' + difference.ahead + ' ahead of local ' + base
    : !difference ? 'Comparison unavailable'
    : difference.ahead ? `${difference.ahead} ahead · ${difference.behind} behind`
    : difference.behind ? `Included in ${base} · ${difference.behind} behind` : 'Matches ' + base;
  const indicator = node('span', 'repo-branch-comparison', text);
  indicator.dataset.state = !difference ? 'unknown' : difference.ahead && !includedRemotely ? 'ahead' : 'included';
  indicator.title = 'Commits unique to each tip, compared with the selected base';
  return indicator;
}

function source(tip: RepositoryBranchTip, title: string, githubUrl?: string, base?: string, includedRemotely?: string) {
  const row = node('div', 'repo-branch-source');
  const sha = tip.sha.slice(0, 7);
  row.append(node('span', '', title), githubUrl ? link(githubUrl, sha + ' ↗') : node('span', '', sha),
    comparison(tip.difference, base, includedRemotely));
  return row;
}

function syncControl(branch: Pick<RepositoryBranch, 'name' | 'upstream' | 'upstreamFastForward'>, view?: BranchView) {
  if (!view?.sync || !branch.upstream || !branch.upstreamFastForward) return;
  const control = node('button', 'repo-refresh repo-sync-branch', 'Sync ' + branch.name);
  control.type = 'button';
  control.title = 'Fast-forward local ' + branch.name + ' to ' + branch.upstream;
  control.disabled = view.sync.busy;
  control.addEventListener('click', () => view.sync?.run(branch.name, control));
  return control;
}

function branchRow(branch: RepositoryBranch, report: RepositoryBranchReport, repositoryUrl: string, included: Set<string>, view: BranchView) {
  const item = node('li', 'repo-branch-row');
  item.dataset.branch = branch.name;
  const heading = node('div', 'repo-branch-heading');
  heading.append(node('strong', '', branch.name));
  if (branch.current) heading.append(node('span', 'repo-branch-badge', 'Current'));
  if (branch.name === report.base?.name) heading.append(node('span', 'repo-branch-badge', 'Base'));
  if (branch.local && !branch.github && report.githubAvailable) heading.append(node('span', 'repo-branch-badge', 'Local only'));
  if (branch.github && !branch.local && report.localAvailable) heading.append(node('span', 'repo-branch-badge', 'GitHub only'));
  item.append(heading);

  const branchUrl = repositoryUrl + '/tree/' + encodeURIComponent(branch.name);
  if (!report.localBase && branch.local && branch.github && branch.local.sha === branch.github.sha) {
    item.append(source(branch.local, 'Local & GitHub', branchUrl));
  } else {
    if (branch.local) {
      const remote = report.localBase && branch.local.difference?.ahead && included.has(branch.local.sha) ? report.base?.name : undefined;
      item.append(source(branch.local, 'Local', undefined, report.localBase?.name ?? report.base?.name, remote));
    }
    if (branch.github) item.append(source(branch.github, 'GitHub', branchUrl, report.base?.name));
  }
  const details = node('div', 'repo-branch-meta');
  if (branch.upstream) details.append(node('span', '', 'Tracks ' + branch.upstream));
  if (branch.committedAt) {
    const time = node('time', '', commitTime(branch.committedAt));
    time.dateTime = branch.committedAt;
    details.append(time);
  }
  const base = report.base;
  if (base?.source === 'github' && branch.github && branch.github.sha !== base.sha && branch.github.difference?.ahead !== 0) {
    details.append(link(repositoryUrl + '/compare/' + base.sha + '...' + branch.github.sha, 'Compare ↗'));
  }
  const sync = syncControl(branch, view);
  if (sync) details.append(sync);
  if (details.childElementCount) item.append(details);
  if (branch.subject) item.append(node('p', 'repo-branch-subject', branch.subject));
  return item;
}

export function createRepositoryBranches(repository: string, onOpen: () => void) {
  const fold = node('details', 'repo-branches-fold');
  const view: BranchView = {};
  branchViews.set(fold, view);
  fold.append(node('summary', '', 'Branches'));
  const body = node('div', 'repo-branches');
  const header = node('header', 'repo-branches-header');
  const base = node('p', 'repo-branches-base');
  const localBase = node('p', 'repo-branches-base');
  localBase.hidden = true;
  const references = node('div', '');
  references.append(base, localBase);
  const refresh = node('button', 'repo-refresh', 'Refresh branches');
  refresh.type = 'button';
  header.append(references, refresh);
  const status = node('p', 'repo-branches-status');
  status.setAttribute('role', 'status');
  const graph = node('div', 'repo-merge-maps');
  graph.hidden = true;
  const metadata = node('details', 'repo-branch-details');
  const list = node('ol', 'repo-branch-list');
  list.setAttribute('aria-label', 'Local and GitHub branches');
  metadata.append(node('summary', '', 'Branch details'), list);
  const history = createRepositoryGraph(repository, () => load(true));
  const comparisonDetails = node('details', 'repo-branch-details repo-branch-comparison-fold');
  comparisonDetails.append(node('summary', '', 'Merge comparison'), header, status, graph, metadata);
  body.append(history.section, comparisonDetails);
  fold.append(body);

  let active: AbortController | undefined;
  async function load(replace = false) {
    if (active && !replace) return;
    active?.abort();
    const request = new AbortController();
    active = request;
    view.requested = true;
    view.failed = false;
    refresh.disabled = true;
    status.textContent = 'Reading local and GitHub branches…';
    status.dataset.error = 'false';
    const params = new URLSearchParams({ view: 'branches', repository });
    try {
      const response = await fetch('/studio/repositories.json?' + params, { signal: request.signal });
      if (!response.ok) throw new Error('Branch information is unavailable. Try Refresh branches.');
      const report = await response.json() as RepositoryBranchReport;
      if (request.signal.aborted) return;
      const reference = report.base;
      base.textContent = reference ? 'Base · ' + (reference.source === 'github' ? 'GitHub / ' : 'Local / ')
        + reference.name + ' · ' + reference.sha.slice(0, 7) : 'Default branch unavailable';
      localBase.hidden = !report.localBase;
      if (report.localBase) localBase.textContent = 'Local base · ' + report.localBase.name + ' · ' + report.localBase.sha.slice(0, 7);
      base.title = 'Checked ' + commitTime(new Date(report.checkedAt).toISOString()) + ' · UTC+8';
      const notices: string[] = [];
      if (!report.localAvailable) notices.push('Local checkout unavailable.');
      if (!report.githubAvailable) notices.push('GitHub branches unavailable.');
      if (report.localBase && report.localBaseDifference) {
        const { behind, ahead } = report.localBaseDifference;
        if (behind && !ahead) notices.push('Local ' + report.localBase.name + ' is ' + behind + ' commits behind GitHub.');
      }
      if (!report.branches.length) notices.push('No branches with commits.');
      status.textContent = notices.join(' ');
      renderRepositoryMergeMap(graph, report);
      const url = 'https://github.com/' + repository;
      const included = githubIncludedCommits(report);
      list.replaceChildren(...report.branches.map((branch) => branchRow(branch, report, url, included, view)));
      view.report = report;
      view.updateOverview?.(report);
    } catch {
      if (request.signal.aborted) return;
      view.failed = true;
      status.textContent = list.childElementCount ? 'Branch refresh failed. Showing the last check.' : 'Could not read branches. Try Refresh branches.';
      status.dataset.error = 'true';
      view.updateOverview?.(view.report);
    } finally {
      if (active === request) { active = undefined; refresh.disabled = false; }
    }
  }
  view.refresh = async (replace = false) => {
    await Promise.all([load(replace), fold.open ? history.refresh() : undefined]);
  };
  fold.addEventListener('toggle', (event) => {
    if (event.target !== fold || !fold.open) return;
    onOpen();
    void view.refresh?.();
  });
  refresh.addEventListener('click', () => void view.refresh?.());
  return fold;
}

export function createRepositoryBranchOverview(fold: HTMLDetailsElement, local?: LocalMergeSummary, period?: Dates, sync?: BranchSync) {
  const section = node('section', 'repo-recent-branches');
  const heading = node('div', 'repo-overview-heading');
  const title = node('h5', '', 'Recent branches');
  title.title = 'Branch tips from the last seven days, plus the base, checked-out branch and unmerged branches.';
  const details = node('button', 'repo-overview-action', 'View graph');
  details.type = 'button';
  details.addEventListener('click', () => {
    fold.open = true;
    fold.querySelector('summary')?.focus();
  });
  heading.append(title, details);
  const summary = node('div', 'repo-recent-summary');
  const rows = node('ul', 'repo-recent-list');
  const more = node('p', 'repo-recent-more');
  section.append(heading, summary, rows, more);
  const view = branchViews.get(fold);
  if (view) view.sync = sync;

  function render(report?: RepositoryBranchReport) {
    const localBranches = local?.branches ?? [];
    const localPending = new Set(local?.unmerged ?? []);
    const included = githubIncludedCommits(report);
    const includedRemotely = new Set(localBranches.filter(({ name, sha }) => localPending.has(name) && included.has(sha)).map(({ name }) => name));
    const hasLocal = localBranches.length > 0;
    const github = report?.branches.filter(({ github }) => !!github) ?? [];
    const githubPending = github.filter(({ github }) => !!github?.difference?.ahead);
    const githubBase = report?.base?.source === 'github' ? report.base.name : undefined;
    const status = (source: string, base: string | undefined, pending: number | null, partial = false) => {
      const text = pending === null || (partial && !pending) ? 'comparison unavailable'
        : (partial ? '≥' : '') + pending + ' unmerged';
      const line = node('p', 'repo-recent-status', source + (base ? ' ' + base : '') + ' · ' + text);
      line.dataset.state = pending ? 'unmerged' : pending === 0 && !partial ? 'included' : 'unknown';
      line.title = pending === null ? 'Complete branch ancestry is unavailable.'
        : 'Compares commit history with ' + (base ?? 'the base branch') + '.';
      return line;
    };
    summary.replaceChildren();
    if (report) {
      const partial = github.some(({ github }) => !github?.difference);
      const line = status('GitHub', githubBase, githubBase ? githubPending.length : null, partial);
      line.title += ' Checked ' + commitTime(new Date(report.checkedAt).toISOString()) + ' · UTC+8';
      summary.append(line);
    } else if (!hasLocal || localPending.size) {
      const message = view?.failed ? 'GitHub comparison unavailable' : localPending.size ? 'Checking GitHub branches…' : 'GitHub branches unchecked';
      summary.append(node('p', 'repo-recent-status', message));
    }
    if (hasLocal && local) {
      const remaining = localPending.size - includedRemotely.size;
      const matchedBase = localBranches.find(({ name }) => name === local.base);
      const difference = matchedBase && report?.localBase?.sha === matchedBase.sha ? report.localBaseDifference : undefined;
      if (includedRemotely.size || (difference?.behind && !difference.ahead)) {
        const state = difference?.behind && !difference.ahead ? difference.behind + ' behind GitHub' : 'differs from GitHub';
        const note = node('p', 'repo-recent-status', 'Local ' + local.base + ' · ' + state);
        note.dataset.state = 'behind';
        summary.append(note);
      }
      if (!includedRemotely.size || remaining) {
        const line = status('Local', local.base, local.unmerged ? remaining : null);
        if (remaining && !githubBase) line.dataset.state = 'unknown';
        summary.append(line);
      }
      const syncActions = node('div', 'repo-recent-sync');
      for (const branch of localBranches.filter(({ name, current }) => name === local.base || current)) {
        const checked = report?.branches.find(({ name, local }) => name === branch.name && local?.sha === branch.sha);
        const control = syncControl(checked ?? branch, view);
        if (control) syncActions.append(control);
      }
      if (syncActions.childElementCount) summary.append(syncActions);
    }

    const from = period ? midnight(period.from) : -Infinity;
    const until = Date.now();
    const isRecent = (date: string | undefined) => !!date && Date.parse(date) >= from && Date.parse(date) <= until;
    const base = hasLocal ? local?.base : githubBase;
    const branches = hasLocal ? localBranches
      .filter(({ name, current, committedAt }) => name === base || current || localPending.has(name) || isRecent(committedAt))
      .map((branch) => ({ ...branch, pending: local?.unmerged ? localPending.has(branch.name) : null,
        includedRemotely: includedRemotely.has(branch.name) }))
      : github.map(({ name, current, committedAt, local, github }) => ({
        name, current, committedAt: local?.sha === github?.sha ? committedAt : undefined,
        pending: github?.difference ? github.difference.ahead > 0 : null,
        includedRemotely: false,
      }));
    const rank = ({ name, pending, current }: typeof branches[number]) => name === base ? 0 : pending ? 1 : current ? 2 : 3;
    branches.sort((a, b) => rank(a) - rank(b)
      || (Date.parse(b.committedAt ?? '') || 0) - (Date.parse(a.committedAt ?? '') || 0) || a.name.localeCompare(b.name));
    const limit = 5;
    rows.replaceChildren(...branches.slice(0, limit).map(({ name, committedAt, pending, current, includedRemotely }) => {
      const item = node('li', 'repo-recent-tip');
      const state = name === base ? 'base' : includedRemotely ? 'remote-included' : pending && githubBase ? 'unmerged'
        : pending || pending === null ? 'unknown' : 'included';
      item.dataset.state = state;
      const label = node('span', 'repo-recent-name', name);
      label.title = name + (current ? ' · Checked out' : '');
      item.append(label);
      const badge = node('span', 'repo-recent-label', name === base ? 'Base' : includedRemotely ? 'Merged'
        : pending ? (hasLocal ? 'Local unmerged' : 'Unmerged') : state === 'included' ? 'Included' : 'Unknown');
      if (includedRemotely) badge.title = 'This commit is included in GitHub ' + githubBase + '.';
      if (committedAt) {
        const time = node('time', '', commitDay(committedAt));
        time.dateTime = committedAt;
        time.title = commitTime(committedAt) + ' · UTC+8';
        item.append(time);
      }
      item.append(badge);
      return item;
    }));
    more.textContent = branches.length > limit ? '+' + (branches.length - limit) + ' in branch graph' : '';
  }

  if (view) view.updateOverview = render;
  render(view?.report);
  if (view && local?.unmerged?.length) {
    queueMicrotask(() => { if (fold.isConnected && !view.requested) void view.refresh?.(); });
  }
  return section;
}
