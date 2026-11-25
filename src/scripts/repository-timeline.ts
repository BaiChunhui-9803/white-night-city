import {
  commitTime, commitURL, githubCommits, orderedCommits, updateAge, updateBands,
  validCommit, validRepository, type RepositoryCommit,
} from '../data/repository-activity';
import { element as node } from './render-record';
import { watchSavedRefresh } from '../studio/refresh-client';

const refreshInterval = 5 * 60_000;
type Snapshot = { checkedAt: number; commits: RepositoryCommit[]; live: boolean };
const cached = new Map<string, Snapshot>();
const pending = new Map<string, Promise<Snapshot>>();

async function loadCommits(repository: string, revision = '', force = false, branch = ''): Promise<Snapshot> {
  if (import.meta.env.DEV) {
    const params = new URLSearchParams({ view: 'commits', repository });
    if (force) params.set('refresh', '1');
    if (branch) params.set('branch', branch);
    const response = await fetch('/studio/repositories.json?' + params, { signal: AbortSignal.timeout(16_000) });
    if (!response.ok) return { checkedAt: 0, commits: [], live: false };
    const data = await response.json() as { commits: RepositoryCommit[]; checkedAt: number; stale: boolean };
    return { checkedAt: data.checkedAt, commits: data.commits, live: !data.stale };
  }
  const key = `${repository.toLowerCase()}@${branch}@${revision}`;
  const previous = cached.get(key);
  if (previous && Date.now() - previous.checkedAt < refreshInterval) return previous;
  const active = pending.get(key);
  if (active) return active;
  const params = new URLSearchParams({ per_page: '5' });
  if (branch) params.set('sha', branch);
  const url = `https://api.github.com/repos/${repository}/commits?${params}`;
  const request = fetch(url, {
    signal: AbortSignal.timeout(8000),
  }).then(async (response) => {
    if (!response.ok) return [];
    const data: unknown = await response.json();
    return githubCommits(data);
  })
    .catch(() => [])
    .then((commits) => {
      const result = { checkedAt: Date.now(), commits: commits.length ? commits : previous?.commits ?? [], live: Boolean(commits.length) };
      cached.set(key, result);
      pending.delete(key);
      return result;
    });
  pending.set(key, request);
  return request;
}

export function repositoryColorLegend() {
  const legend = node('ul', 'repo-age-scale');
  legend.setAttribute('aria-label', 'Update color by elapsed time');
  for (const { label, color } of updateBands) {
    const item = node('li');
    const dot = node('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.style.setProperty('--update-color', color);
    item.append(dot, label);
    legend.append(item);
  }
  return legend;
}

class RepositoryTimeline extends HTMLElement {
  private timer?: number;
  private refreshLifetime?: AbortController;
  private commits: RepositoryCommit[] = [];
  private live = false;
  private fold: HTMLDetailsElement | null = null;
  private refreshing = false;

  connectedCallback() {
    if (!validRepository(this.dataset.repository)) return;
    if (!this.commits.length) {
      try {
        const stored: unknown = JSON.parse(this.dataset.commits ?? '[]');
        this.commits = Array.isArray(stored) ? orderedCommits(stored.filter(validCommit)).slice(0, 5) : [];
      } catch { this.commits = []; }
    }
    this.fold = this.closest('details');
    this.fold?.addEventListener('toggle', this.visibility);
    this.visibility();
  }

  disconnectedCallback() {
    this.fold?.removeEventListener('toggle', this.visibility);
    this.stopTimer();
  }

  private stopTimer() {
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.refreshLifetime?.abort();
  }

  private visibility = () => {
    if (this.fold && !this.fold.open) { this.stopTimer(); return; }
    if (this.timer !== undefined) return;
    if (!this.querySelector('.repo-history')) this.createTimeline();
    if (import.meta.env.DEV && !this.querySelector('[data-refresh-commits]')) {
      const refresh = node('button', 'repo-refresh', 'Refresh history');
      refresh.type = 'button';
      refresh.dataset.refreshCommits = '';
      refresh.addEventListener('click', () => void this.refresh(true));
      this.querySelector('.repo-heading')?.append(refresh);
    }
    void this.refresh();
    if (import.meta.env.DEV) {
      this.refreshLifetime = new AbortController();
      watchSavedRefresh(this.refreshLifetime.signal, () => this.refresh());
    }
    this.timer = window.setInterval(() => {
      if (import.meta.env.DEV) this.showAge();
      else void this.refresh();
    }, 60_000);
  };

  private createTimeline() {
    const heading = node('div', 'repo-heading');
    const source = node('span');
    source.dataset.repoSource = '';
    heading.append(node('h4', undefined, 'Repository activity'), source);
    const history = node('ol', 'repo-history');
    history.setAttribute('aria-label', 'Recent repository commits');
    this.append(heading, history);
    if (!this.closest('repository-catalog')) this.append(repositoryColorLegend());
    this.renderHistory();
  }

  private renderHistory() {
    const history = this.querySelector('.repo-history')!;
    const repository = this.dataset.repository!;
    history.replaceChildren(...this.commits.map((commit, index) => {
      const row = node('li', index === 0 ? 'repo-latest' : undefined);
      const dot = node('span', 'repo-node');
      dot.setAttribute('aria-hidden', 'true');
      const date = node('div', 'repo-date');
      const time = node('time', undefined, commitTime(commit.date));
      time.dateTime = commit.date;
      date.append(time);
      if (index === 0) {
        const age = node('span');
        age.dataset.repoAge = '';
        date.append(age);
      }
      const link = node('a', undefined, commit.title);
      link.href = commitURL(repository, commit.sha);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(dot, date, link);
      return row;
    }));
  }

  private showAge() {
    const source = this.querySelector('[data-repo-source]')!;
    const service = this.hasAttribute('data-private-repository') ? 'Private GitHub commits' : 'GitHub commits';
    const branch = this.dataset.branch ? ' · ' + this.dataset.branch : '';
    source.textContent = this.live ? service + branch + ' · UTC+8' : this.commits.length ? 'Saved commits' + branch + ' · UTC+8' : 'No commit dates available' + branch;
    for (const [index, dot] of this.querySelectorAll<HTMLElement>('.repo-history .repo-node').entries()) {
      const commit = this.commits[index];
      if (!commit) continue;
      const { age, color, label } = updateAge(commit.date);
      dot.style.setProperty('--update-color', color);
      dot.title = commitTime(commit.date) + ' · UTC+8 · ' + label;
      if (index === 0) this.querySelector('[data-repo-age]')!.textContent = `Latest · ${age}`;
    }
  }

  private async refresh(force = false) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.showAge();
    try {
      const { commits, live } = await loadCommits(this.dataset.repository!, this.dataset.revision, force, this.dataset.branch);
      if (!this.isConnected) return;
      this.live = live;
      if (commits.length && commits.map(({ sha }) => sha).join(',') !== this.commits.map(({ sha }) => sha).join(',')) {
        this.commits = commits;
        this.renderHistory();
      }
    } catch { this.live = false; }
    finally { this.refreshing = false; if (this.isConnected) this.showAge(); }
  }
}

if (!customElements.get('repository-timeline')) customElements.define('repository-timeline', RepositoryTimeline);
