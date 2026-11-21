import { experimentPanelPath } from '../data/experiment-panels';
import { experimentPanelTimeline, repositorySections, sectionLabels, type RepositoryCatalog, type RepositorySection } from '../data/repository-catalog';
import { element } from './render-record';

const formatDate = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const emptyCatalog: RepositoryCatalog = { repositories: [], sections: {}, checkedAt: '', stale: true };

class ExperimentPanelIndex extends HTMLElement {
  private catalog: RepositoryCatalog = emptyCatalog;
  private filters = new Set<RepositorySection>();
  private controls = new Map<RepositorySection | 'all', HTMLButtonElement>();
  private timeline = element('ol', 'repo-projects panel-timeline');
  private status = element('p', 'repo-sync-status');
  private lifetime?: AbortController;

  connectedCallback() {
    if (this.dataset.catalog) this.catalog = JSON.parse(this.dataset.catalog) as RepositoryCatalog;
    const bar = element('div', 'repo-filters');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Repository sections');
    for (const section of ['all', ...repositorySections] as const) {
      const control = element('button', 'repo-filter');
      control.type = 'button';
      control.dataset.section = section;
      control.addEventListener('click', () => {
        if (section === 'all') this.filters.clear();
        else if (this.filters.has(section)) this.filters.delete(section);
        else this.filters.add(section);
        this.draw();
      });
      this.controls.set(section, control);
      bar.append(control);
    }
    this.timeline.setAttribute('aria-label', 'Experiment dashboards by most recent publication');
    this.status.setAttribute('role', 'status');
    this.replaceChildren(bar, this.status, this.timeline);
    this.draw();
    this.lifetime = new AbortController();
    void this.load(this.lifetime.signal);
  }

  disconnectedCallback() { this.lifetime?.abort(); }

  private async load(signal: AbortSignal) {
    try {
      const response = await fetch('/repositories.json', { cache: 'no-cache', signal });
      if (!response.ok) throw new Error('Repository sections unavailable.');
      const catalog = await response.json() as RepositoryCatalog;
      if (signal.aborted) return;
      this.catalog = catalog;
      this.draw();
    } catch {
      if (!signal.aborted) this.status.textContent = this.catalog.checkedAt
        ? 'Using saved repository sections.' : 'Repository sections are unavailable.';
    }
  }

  private draw() {
    const panels = experimentPanelTimeline(this.catalog);
    for (const [section, control] of this.controls) {
      if (section === 'all') {
        control.textContent = `All ${panels.length}`;
        control.setAttribute('aria-pressed', String(!this.filters.size));
      } else {
        control.textContent = `${sectionLabels[section]} ${panels.filter(({ sections }) => sections.includes(section)).length}`;
        control.setAttribute('aria-pressed', String(this.filters.has(section)));
      }
    }
    const matching = panels.filter(({ sections }) => !this.filters.size || sections.some((section) => this.filters.has(section)));
    this.timeline.replaceChildren(...matching.map((panel) => {
      const row = element('li', 'repo-project panel-entry');
      const marker = element('span', 'repo-node repo-project-node');
      marker.setAttribute('aria-hidden', 'true');
      const article = element('article', 'repo-project-record');
      const heading = element('div', 'repo-project-heading');
      const title = element('h3', '');
      const board = element('a', '', panel.title);
      board.href = experimentPanelPath(panel.id);
      title.append(board);
      const date = element('time', 'repo-project-date', formatDate.format(new Date(panel.publishedOn + 'T00:00:00Z')));
      date.dateTime = panel.publishedOn;
      heading.append(title, date);
      const actions = element('div', 'repo-project-actions');
      const source = element('a', 'text-link', panel.repositoryName + ' ↗');
      source.href = `https://github.com/${panel.repository}`;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      actions.append(source);
      const membership = element('div', 'repo-memberships');
      for (const section of panel.sections) membership.append(element('span', '', sectionLabels[section]));
      actions.append(membership);
      article.append(heading, element('p', 'repo-description', panel.description), actions);
      row.append(marker, article);
      return row;
    }));
    this.status.textContent = matching.length ? '' : 'No experiment panels in these sections.';
  }
}

if (!customElements.get('experiment-panel-index')) customElements.define('experiment-panel-index', ExperimentPanelIndex);
