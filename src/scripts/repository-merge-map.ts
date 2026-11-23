import { githubIncludedCommits, type RepositoryBranchBase, type RepositoryBranchReport, type RepositoryBranchTip } from '../data/repository-branches';
import { element as node } from './render-record';

type Lane = { name: string; source: string; tip: RepositoryBranchTip; includedRemotely?: string };
type MergeGroup = { title: string; base: RepositoryBranchBase; lanes: Lane[] };

function groups(report: RepositoryBranchReport): MergeGroup[] {
  if (!report.base) return [];
  const base = report.base;
  const combined = report.localAvailable && report.githubAvailable;
  const github = { title: 'GitHub', base, lanes: [] } as MergeGroup;
  const local = { title: 'Local', base: report.localBase ?? base, lanes: [] } as MergeGroup;
  const common = { title: combined ? 'Local & GitHub' : base.source === 'github' ? 'GitHub' : 'Local', base, lanes: [] } as MergeGroup;
  const included = githubIncludedCommits(report);
  const add = (group: MergeGroup, name: string, source: string, tip?: RepositoryBranchTip) => {
    if (tip && (name !== group.base.name || tip.sha !== group.base.sha)) {
      const includedRemotely = group.base.source === 'local' && tip.difference?.ahead && included.has(tip.sha) ? base.name : undefined;
      group.lanes.push({ name, source, tip, includedRemotely });
    }
  };
  for (const branch of report.branches) {
    if (report.localBase) {
      add(local, branch.name, '', branch.local);
      add(github, branch.name, '', branch.github);
    } else if (branch.local && branch.github?.sha === branch.local.sha) {
      add(common, branch.name, '', branch.local);
    } else {
      add(common, branch.name, combined ? 'Local' : '', branch.local);
      add(common, branch.name, combined ? 'GitHub' : '', branch.github);
    }
  }
  return report.localBase ? [local, github] : [common];
}

function mapGroup({ title, base, lanes }: MergeGroup) {
  const map = node('section', 'repo-merge-map');
  map.setAttribute('aria-label', title + ' branch graph');
  const header = node('div', 'repo-merge-map-header');
  const unmerged = new Set(lanes.filter(({ tip, includedRemotely }) => tip.difference?.ahead && !includedRemotely).map(({ name }) => name)).size;
  const remoteMerged = lanes.filter(({ includedRemotely }) => includedRemotely).length;
  const incomplete = lanes.some(({ tip }) => !tip.difference);
  const summary = node('span', 'repo-merge-badge', unmerged ? `${unmerged} unmerged`
    : incomplete ? 'Comparison incomplete' : remoteMerged ? remoteMerged + ' merged on GitHub' : 'All included');
  summary.dataset.state = unmerged ? 'unmerged' : incomplete ? 'unknown' : 'included';
  header.append(node('strong', '', title + ' · ' + base.name), summary);

  const chart = node('div', 'repo-merge-chart');
  const names = node('div', 'repo-merge-names');
  const plot = node('div', 'repo-merge-plot');
  plot.setAttribute('aria-hidden', 'true');
  const main = node('div', 'repo-merge-lane repo-merge-main');
  main.append(node('span', 'repo-merge-name', base.name), node('span', 'repo-merge-lane-value', 'Base'));
  names.append(main);
  plot.append(node('span', 'repo-merge-trunk'));

  const distances = new Map<string, number>();
  for (const { tip } of lanes) if (tip.fork && tip.fork !== base.sha && tip.difference) {
    distances.set(tip.fork, Math.max(distances.get(tip.fork) ?? 0, tip.difference.behind));
  }
  const forks = [...distances].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const anchors = new Map(forks.map(([sha], index) => [sha, 8 + 68 * index / forks.length]));
  anchors.set(base.sha, 76);
  for (const [sha, x] of anchors) {
    const dot = node('span', 'repo-merge-dot');
    dot.style.insetInlineStart = x + '%';
    dot.style.setProperty('--lane-index', '0');
    if (sha === base.sha) dot.dataset.state = 'base';
    plot.append(dot);
  }

  lanes.forEach(({ name, source, tip, includedRemotely }, index) => {
    const count = tip.difference?.ahead;
    const state = count === undefined ? 'unknown' : includedRemotely ? 'remote-included' : count ? 'unmerged' : 'included';
    const label = node('div', 'repo-merge-lane');
    label.dataset.state = state;
    const text = source ? name + ' · ' + source : name;
    const branch = node('span', 'repo-merge-name', text);
    branch.title = text;
    const status = count === undefined ? 'Comparison unavailable' : includedRemotely
      ? 'Included in GitHub ' + includedRemotely + ' · ' + count + ' ahead of local ' + base.name : count
      ? `${count} ${count === 1 ? 'commit' : 'commits'} outside ${base.name}` : 'Included in ' + base.name;
    label.setAttribute('role', 'group');
    label.setAttribute('aria-label', text + ' · ' + status);
    const value = node('span', 'repo-merge-lane-value', count === undefined ? '—' : includedRemotely ? 'Merged' : count ? '+' + count : 'Included');
    value.setAttribute('aria-label', status);
    value.title = status;
    label.append(branch, value);
    names.append(label);

    const anchor = tip.fork ? anchors.get(tip.fork) : undefined;
    const start = anchor ?? 8;
    const end = state === 'included' ? Math.min(86, start + 8) : 94;
    const row = String(index + 1);
    const wire = node('span', 'repo-merge-wire');
    wire.dataset.state = state;
    wire.toggleAttribute('data-detached', anchor === undefined);
    wire.style.setProperty('--lane-index', row);
    wire.style.setProperty('--lane-start', start + '%');
    wire.style.setProperty('--lane-span', (end - start) + '%');
    const dot = node('span', 'repo-merge-dot');
    dot.dataset.state = state;
    dot.style.setProperty('--lane-index', row);
    dot.style.insetInlineStart = end + '%';
    plot.append(wire, dot);
  });
  chart.append(names, plot);
  map.append(header, chart);
  return map;
}

export function renderRepositoryMergeMap(view: HTMLElement, report: RepositoryBranchReport) {
  const panels = groups(report);
  view.hidden = !panels.length;
  view.replaceChildren(...panels.map(mapGroup));
}
