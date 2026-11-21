import { commitTime, updateAge, validRepository } from '../data/repository-activity';
import { experimentPanelPath, experimentPanels, externalExperimentSites } from '../data/experiment-panels';
import {
  fetchGithubRepositories, repositoryKey, repositoryRefreshMs, repositorySections, repositorySectionsFor, sectionEditLabels, sectionLabels, withPanelRepositories,
  type RepositorySummary, type RepositoryCatalog, type RepositorySection,
} from '../data/repository-catalog';
import type { ContentCard } from '../data/world';
import { element as node } from './render-record';
import { repositoryColorLegend } from './repository-timeline';
import { watchSavedRefresh } from '../studio/refresh-client';
import { copyLinkButton, setPageQuery } from './copy-link';

const editable = import.meta.env.DEV;
const editorURL = '/studio/repositories.json';
const emptyCatalog: RepositoryCatalog = { checkedAt: '', repositories: [], sections: {}, stale: true };
let directoryCount = 0;

function button(text: string, className = '') {
  const element = node('button', className, text);
  element.type = 'button';
  return element;
}

function externalLink(href: string, label: string, className = '') {
  const link = node('a', className, label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function sectionOptions(selected: readonly string[]) {
  const field = node('fieldset');
  field.setAttribute('aria-label', 'Sections');
  for (const section of repositorySections) {
    const input = node('input');
    input.type = 'checkbox';
    input.value = section;
    input.checked = selected.includes(section);
    const label = node('label');
    label.append(input, sectionLabels[section]);
    field.append(label);
  }
  return field;
}

const checkedSections = (field: HTMLElement) =>
  [...field.querySelectorAll<HTMLInputElement>('input:checked')].map(({ value }) => value);

class RepositoryDirectory extends HTMLElement {
  private catalog = emptyCatalog;
  private projects = new Map<string, ContentCard>();
  private filters = new Set<RepositorySection>(['active']);
  private directory = node('div', 'repo-workspace-directory');
  private splitter = button('', 'repo-workspace-divider');
  private panel = node('section', 'repo-workspace-panel');
  private selectedProject = '';
  private filterBar = node('div', 'repo-filters');
  private list = node('ol', 'repo-projects');
  private status = node('p', 'repo-sync-status');
  private empty = node('p', 'repo-sync-status', 'No repositories in these sections.');
  private refreshButton = button('Refresh', 'repo-refresh');
  private timer?: number;
  private refreshLifetime?: AbortController;
  private lastAttempt = 0;
  private refreshing = false;
  private assignmentRevision = 0;
  private savingSections = false;
  private bulkActive = false;
  private selectedRepositories = new Set<string>();
  private bulkToggle = button('Bulk edit', 'repo-refresh');
  private bulkForm = node('form', 'repo-bulk-editor');
  private selectionCount = node('span', 'repo-selection-count');
  private selectShown = button('Select shown', 'repo-refresh');
  private clearSelection = button('Clear selection', 'repo-refresh');
  private bulkMode = node('select', 'repo-bulk-mode');
  private bulkSections = sectionOptions([]);
  private bulkApply = button('Apply', 'repo-refresh');
  private bulkMessage = node('p', 'repo-sync-status');

  connectedCallback() {
    if (!this.contains(this.list)) {
      const projects = JSON.parse(this.dataset.projects ?? '[]') as ContentCard[];
      this.projects = new Map(projects.flatMap((project) =>
        validRepository(project.activity?.repository) ? [[repositoryKey(project.activity.repository), project]] : []));
      if (this.dataset.catalog) this.catalog = JSON.parse(this.dataset.catalog) as RepositoryCatalog;
      this.createDirectory();
    }
    void this.refresh();
    if (editable) {
      this.refreshLifetime = new AbortController();
      watchSavedRefresh(this.refreshLifetime.signal, () => {
        const active = document.activeElement;
        return active?.matches('input, select') && this.contains(active) ? Promise.resolve() : this.refresh();
      });
    }
    this.timer = window.setInterval(() => {
      this.recolor();
      if (!editable && Date.now() - this.lastAttempt >= repositoryRefreshMs) void this.refresh();
    }, 60_000);
  }

  disconnectedCallback() {
    window.clearInterval(this.timer);
    this.refreshLifetime?.abort();
  }

  private createDirectory() {
    const header = node('div', 'repo-directory-header');
    const actions = node('div', 'repo-directory-actions');
    actions.append(this.refreshButton);
    if (editable) {
      actions.append(this.bulkToggle);
      this.createBulkEditor();
    }
    header.append(node('h3', '', 'GitHub repositories'), actions);
    this.refreshButton.addEventListener('click', () => void this.refresh(true));
    this.filterBar.setAttribute('role', 'group');
    this.filterBar.setAttribute('aria-label', 'Repository sections');
    this.status.setAttribute('role', 'status');
    this.list.setAttribute('aria-label', 'Repositories by most recent push');
    this.directory.id = 'repo-directory-' + ++directoryCount;
    this.directory.append(header, this.filterBar, this.status,
      ...(editable ? [this.bulkForm] : []), repositoryColorLegend(), this.list, this.empty);
    this.panel.setAttribute('aria-label', 'Experiment panel');
    this.splitter.setAttribute('aria-controls', this.directory.id);
    this.splitter.addEventListener('click', () => this.setLayout(this.dataset.layout === 'panel' ? 'wide' : 'panel'));
    this.replaceChildren(this.directory, this.splitter, this.panel);
    this.setLayout('split');
    this.renderDirectory();
  }

  private setLayout(layout: 'split' | 'wide' | 'panel') {
    this.dataset.layout = layout;
    const hidden = layout === 'panel';
    this.directory.inert = hidden;
    this.splitter.disabled = layout === 'split';
    const action = hidden ? 'Show GitHub repositories' : 'Hide GitHub repositories';
    this.splitter.setAttribute('aria-expanded', String(!hidden));
    this.splitter.setAttribute('aria-label', action);
    this.splitter.title = action;
    this.splitter.replaceChildren(node('span', '', hidden ? '›' : '‹'));
    this.splitter.firstElementChild!.setAttribute('aria-hidden', 'true');
  }

  private openPanel(repo: RepositorySummary, title: string) {
    const key = repositoryKey(repo.repository);
    this.setLayout('wide');
    if (key === this.selectedProject) return;
    this.selectedProject = key;
    if (document.body.dataset.page === 'reading' && !location.hash) history.replaceState(history.state, '', location.pathname + location.search + '#projects');
    setPageQuery({ repository: repo.repository });
    for (const control of this.list.querySelectorAll('.repo-project-select')) {
      control.setAttribute('aria-pressed', String(control.closest<HTMLElement>('.repo-project')?.dataset.repository === key));
    }
    const sources = [
      ...experimentPanels.filter(({ repository }) => repositoryKey(repository) === key)
        .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))
        .map((board) => {
          const url = experimentPanelPath(board.id);
          return { id: board.id, title: board.title, url, embed: url + '?embed=1', external: false, date: board.publishedOn };
        }),
      ...externalExperimentSites.filter(({ repository }) => repositoryKey(repository) === key)
        .map((site) => ({ id: 'project-site', title: site.title, url: site.url, embed: site.embed ? site.url : '', external: true, date: '' })),
    ];
    const header = node('header', 'repo-panel-heading');
    const heading = node('h3', 'copy-title', title);
    heading.append(copyLinkButton());
    header.append(heading);
    this.panel.replaceChildren(header);
    if (!sources.length) {
      setPageQuery({ experiment: null });
      const empty = node('div', 'repo-panel-empty');
      empty.append(node('p', '', 'No experiment panel registered.'),
        externalLink(`https://github.com/${repo.repository}`, 'View repository ↗', 'text-link'));
      this.panel.append(empty);
      return;
    }

    const tools = node('div', 'repo-panel-tools');
    const selection = node('select', 'repo-panel-source');
    selection.setAttribute('aria-label', 'Experiment panel');
    const open = externalLink(sources[0].url, 'Open panel ↗', 'text-link');
    const published = node('span', 'repo-panel-date');
    const content = node('div', 'repo-panel-content');
    if (sources.length > 1) {
      for (const [index, source] of sources.entries()) selection.append(new Option(source.title, String(index)));
      tools.append(selection);
    }
    tools.append(published, open);
    header.append(tools);

    const show = (index: number) => {
      const source = sources[index];
      setPageQuery({ experiment: source.id });
      open.href = source.url;
      open.textContent = source.external ? 'Open project site ↗' : 'Open panel ↗';
      published.textContent = source.date ? 'Published ' + source.date : '';
      if (!source.embed) {
        const prompt = node('div', 'repo-panel-empty');
        prompt.append(externalLink(source.url, `Open ${source.title} ↗`, 'text-link'));
        content.replaceChildren(prompt);
        return;
      }
      const frame = node('iframe', 'repo-panel-frame');
      frame.title = source.title;
      frame.src = source.embed;
      frame.loading = 'lazy';
      if (source.external) {
        frame.referrerPolicy = 'no-referrer';
        frame.sandbox.add('allow-scripts', 'allow-same-origin');
      }
      const loading = node('p', 'repo-panel-loading', 'Loading experiment…');
      loading.setAttribute('role', 'status');
      frame.addEventListener('load', () => loading.remove(), { once: true });
      content.replaceChildren(frame, loading);
    };
    selection.addEventListener('change', () => show(Number(selection.value)));
    this.panel.append(content);
    const requested = new URLSearchParams(location.search).get('experiment');
    const index = Math.max(0, sources.findIndex(({ id }) => id === requested));
    selection.value = String(index);
    show(index);
  }

  private createBulkEditor() {
    this.bulkForm.hidden = true;
    this.bulkToggle.setAttribute('aria-pressed', 'false');
    this.bulkToggle.addEventListener('click', () => {
      this.bulkActive = !this.bulkActive;
      this.bulkForm.hidden = !this.bulkActive;
      this.bulkToggle.textContent = this.bulkActive ? 'Done' : 'Bulk edit';
      this.bulkToggle.setAttribute('aria-pressed', String(this.bulkActive));
      if (!this.bulkActive) {
        this.selectedRepositories.clear();
        this.bulkForm.reset();
        this.bulkMessage.textContent = '';
      }
      this.renderDirectory();
    });
    this.selectionCount.setAttribute('role', 'status');
    this.bulkMessage.setAttribute('role', 'status');
    this.selectShown.addEventListener('click', () => {
      for (const repo of this.visibleRepositories()) this.selectedRepositories.add(repositoryKey(repo.repository));
      this.updateBulkControls();
    });
    this.clearSelection.addEventListener('click', () => {
      this.selectedRepositories.clear();
      this.updateBulkControls();
    });
    for (const [value, label] of Object.entries(sectionEditLabels))
      this.bulkMode.append(new Option(label, value));
    this.bulkMode.setAttribute('aria-label', 'Operation');
    const operation = node('label', 'repo-bulk-operation');
    operation.append('Operation', this.bulkMode);
    this.bulkApply.type = 'submit';
    const selection = node('div', 'repo-bulk-controls');
    selection.append(this.selectionCount, this.selectShown, this.clearSelection);
    const fields = node('div', 'repo-bulk-controls');
    fields.append(operation, this.bulkSections, this.bulkApply);
    this.bulkForm.append(selection, fields, this.bulkMessage);
    this.bulkForm.addEventListener('change', () => {
      this.bulkMessage.textContent = '';
      this.updateBulkControls();
    });
    this.bulkForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.applyBulk();
    });
  }

  private visibleRepositories() {
    return this.catalog.repositories.filter((repo) => !this.filters.size ||
      repositorySectionsFor(repo, this.catalog.sections).some((section) => this.filters.has(section)));
  }

  private updateBulkControls() {
    this.bulkToggle.disabled = this.savingSections;
    if (!this.bulkActive) return;
    const shown = this.visibleRepositories().map(({ repository }) => repositoryKey(repository));
    const shownCount = shown.filter((key) => this.selectedRepositories.has(key)).length;
    const size = this.selectedRepositories.size;
    const hidden = size - shownCount;
    this.selectionCount.textContent = `${size} selected${hidden ? ` · ${hidden} outside this filter` : ''}`;
    const picked = checkedSections(this.bulkSections).length;
    const clear = this.bulkMode.value === 'set' && picked === 0;
    this.bulkApply.textContent = clear ? 'Clear sections' : 'Apply';
    this.bulkApply.disabled = this.savingSections || size === 0 || (!picked && !clear);
    this.selectShown.disabled = this.savingSections || shownCount === shown.length;
    this.clearSelection.disabled = this.savingSections || size === 0;
    this.bulkMode.disabled = this.bulkSections.disabled = this.savingSections;
    for (const input of this.list.querySelectorAll<HTMLInputElement>('.repo-bulk-check')) {
      input.checked = this.selectedRepositories.has(input.value);
      input.disabled = this.savingSections;
    }
  }

  private async applyBulk() {
    if (this.bulkApply.disabled) return;
    const repositories = [...this.selectedRepositories];
    this.bulkMessage.textContent = 'Saving sections…';
    try {
      const changes = await this.saveSections<RepositoryCatalog['sections']>({
        action: 'bulk-sections', repositories, sections: checkedSections(this.bulkSections), mode: this.bulkMode.value,
      });
      this.mergeSections(changes);
      this.bulkMessage.textContent = `Sections saved for ${repositories.length} ${repositories.length === 1 ? 'repository' : 'repositories'}.`;
    } catch (error) {
      this.bulkMessage.textContent = error instanceof Error ? error.message : 'Could not save sections.';
    }
  }

  private async saveSections<T>(data: object): Promise<T> {
    if (this.savingSections) throw new Error('A section change is already being saved.');
    this.savingSections = true;
    this.updateBulkControls();
    try {
      const response = await fetch(editorURL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      const result = await response.json() as { sections?: T; error?: string };
      if (!response.ok || result.sections === undefined) throw new Error(result.error ?? 'Could not save sections.');
      return result.sections;
    } finally {
      this.savingSections = false;
      this.updateBulkControls();
    }
  }

  private mergeSections(changes: RepositoryCatalog['sections']) {
    this.assignmentRevision++;
    this.catalog = { ...this.catalog, sections: { ...this.catalog.sections, ...changes } };
    this.renderDirectory();
  }

  private renderFilters() {
    const all = button(`All ${this.catalog.repositories.length}`, 'repo-filter');
    all.setAttribute('aria-pressed', String(!this.filters.size));
    all.addEventListener('click', () => { this.filters.clear(); this.renderDirectory(); });
    const sections = repositorySections.map((section) => {
      const count = this.catalog.repositories.filter((repo) => repositorySectionsFor(repo, this.catalog.sections).includes(section)).length;
      const control = button(`${sectionLabels[section]} ${count}`, 'repo-filter');
      control.dataset.section = section;
      control.setAttribute('aria-pressed', String(this.filters.has(section)));
      control.addEventListener('click', () => {
        if (this.filters.has(section)) this.filters.delete(section);
        else this.filters.add(section);
        this.renderDirectory();
        this.filterBar.querySelector<HTMLElement>(`[data-section="${section}"]`)?.focus();
      });
      return control;
    });
    this.filterBar.replaceChildren(all, ...sections);
  }

  private renderDirectory() {
    this.renderFilters();
    const previous = new Map([...this.list.children].map((row) => {
      const item = row as HTMLElement;
      const form = item.querySelector<HTMLFormElement>('.repo-section-editor form');
      return [item.dataset.repository, {
        activityOpen: Boolean(item.querySelector('.repo-activity-fold[open]')),
        editorOpen: Boolean(item.querySelector('.repo-section-editor[open]')),
        unsaved: form?.dataset.changed ? [...form.querySelectorAll<HTMLInputElement>('input:checked')].map(({ value }) => value) : null,
      }];
    }));
    const visible = this.visibleRepositories();
    const available = new Set(this.catalog.repositories.map(({ repository }) => repositoryKey(repository)));
    for (const key of this.selectedRepositories) if (!available.has(key)) this.selectedRepositories.delete(key);
    this.list.replaceChildren(...visible.map((repo) => this.project(repo, previous.get(repositoryKey(repo.repository)))));
    this.empty.hidden = visible.length > 0 || !this.catalog.checkedAt;
    this.recolor();
    this.updateBulkControls();
  }

  private project(repo: RepositorySummary, previous?: { activityOpen: boolean; editorOpen: boolean; unsaved: string[] | null }) {
    const key = repositoryKey(repo.repository);
    const project = this.projects.get(key);
    const sections = repositorySectionsFor(repo, this.catalog.sections);
    const github = `https://github.com/${repo.repository}`;
    const row = node('li', 'repo-project');
    row.dataset.repository = key;
    const marker = node('span', 'repo-node repo-project-node');
    marker.setAttribute('aria-hidden', 'true');
    if (repo.pushedAt) marker.dataset.pushedAt = repo.pushedAt;
    const details = node('article', 'repo-project-record');
    const heading = node('div', 'repo-project-heading');
    const title = node('h4');
    const select = button(project?.title ?? repo.name, 'repo-project-select');
    select.setAttribute('aria-pressed', String(key === this.selectedProject));
    select.addEventListener('click', () => this.openPanel(repo, project?.title ?? repo.name));
    title.append(select);
    const date = node('div', 'repo-project-date');
    if (repo.pushedAt) {
      const time = node('time', '', commitTime(repo.pushedAt));
      time.dateTime = repo.pushedAt;
      date.append(repo.visibility === 'private' ? 'Private GitHub push · ' : 'GitHub push · ', time, ' · UTC+8');
    } else date.textContent = 'GitHub push date unavailable';
    if (repo.localHead) {
      const { committedAt, sha, branch } = repo.localHead;
      const local = node('div', 'repo-local-head');
      const time = node('time', '', commitTime(committedAt));
      time.dateTime = committedAt;
      local.append('Local commit · ', time, ' · UTC+8', node('span', '', (branch ? branch + ' · ' : '') + sha.slice(0, 7)));
      date.append(local);
    }
    const titleGroup = node('div', 'repo-project-title');
    if (this.bulkActive) {
      const input = node('input', 'repo-bulk-check');
      input.type = 'checkbox';
      input.value = key;
      input.setAttribute('aria-label', `Select ${project?.title ?? repo.name}`);
      input.addEventListener('change', () => {
        if (input.checked) this.selectedRepositories.add(key);
        else this.selectedRepositories.delete(key);
        this.updateBulkControls();
      });
      titleGroup.append(input);
    }
    titleGroup.append(title);
    heading.append(titleGroup, date);
    details.append(heading);
    if (project?.text || repo.description) details.append(node('p', 'repo-description', project?.text ?? repo.description));
    const actions = node('div', 'repo-project-actions');
    actions.append(externalLink(github, 'View repository ↗', 'text-link'));
    if (project?.href) actions.append(externalLink(project.href, (project.linkText ?? 'Open project site') + ' ↗', 'text-link'));
    const memberships = node('div', 'repo-memberships');
    for (const section of sections) memberships.append(node('span', '', sectionLabels[section]));
    actions.append(memberships);
    details.append(actions);
    const activity = node('details', 'repo-activity-fold');
    activity.setAttribute('name', 'research-repository-activity');
    activity.open = previous?.activityOpen ?? false;
    const timeline = document.createElement('repository-timeline');
    timeline.dataset.repository = repo.repository;
    timeline.dataset.revision = repo.pushedAt ?? '';
    timeline.dataset.commits = JSON.stringify(project?.activity?.commits ?? []);
    if (repo.visibility === 'private') timeline.dataset.privateRepository = '';
    activity.append(node('summary', '', 'Repository activity'), timeline);
    const folds = node('div', 'repo-project-folds');
    folds.append(activity);
    if (editable) folds.append(this.sectionEditor(repo, sections, previous));
    details.append(folds);
    row.append(marker, details);
    return row;
  }

  private sectionEditor(repo: RepositorySummary, selected: RepositorySection[], previous?: { editorOpen: boolean; unsaved: string[] | null }) {
    const editor = node('details', 'repo-section-editor');
    editor.open = previous?.editorOpen ?? false;
    const form = node('form');
    if (previous?.unsaved) form.dataset.changed = 'true';
    const field = sectionOptions(previous?.unsaved ?? selected);
    const save = button('Save sections', 'repo-refresh');
    save.type = 'submit';
    const message = node('span', 'repo-sync-status');
    message.setAttribute('role', 'status');
    form.append(field, save, message);
    form.addEventListener('change', () => { form.dataset.changed = 'true'; });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const sections = checkedSections(field);
      field.disabled = save.disabled = true;
      try {
        const selected = await this.saveSections<RepositorySection[]>({ action: 'sections', repository: repo.repository, sections });
        delete form.dataset.changed;
        this.mergeSections({ [repositoryKey(repo.repository)]: selected });
        this.status.textContent = `Sections saved for ${this.projects.get(repositoryKey(repo.repository))?.title ?? repo.name}.`;
      } catch (error) {
        message.textContent = error instanceof Error ? error.message : 'Could not save sections.';
        field.disabled = save.disabled = false;
      }
    });
    editor.append(node('summary', '', 'Edit sections'), form);
    return editor;
  }

  private recolor() {
    const now = Date.now();
    for (const dot of this.list.querySelectorAll<HTMLElement>('[data-pushed-at]')) {
      const { color, label } = updateAge(dot.dataset.pushedAt!, now);
      dot.style.setProperty('--update-color', color);
      dot.title = label;
    }
  }

  private async refresh(force = false) {
    if (this.refreshing) return;
    this.refreshing = this.refreshButton.disabled = true;
    this.lastAttempt = Date.now();
    if (force || !this.catalog.checkedAt) this.status.textContent = 'Checking GitHub…';
    const revision = this.assignmentRevision;
    try {
      const response = await fetch(editable ? editorURL : '/repositories.json',
        editable && force ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refresh' }) }
          : { cache: 'no-cache' });
      if (!response.ok) throw new Error('Catalog unavailable.');
      let next = await response.json() as RepositoryCatalog;
      if (!editable) {
        try {
          const live = await fetchGithubRepositories();
          next = { ...next, ...live, repositories: withPanelRepositories(live.repositories), stale: false };
        } catch { next = { ...next, stale: true }; }
      }
      if (!this.isConnected) return;
      const sections = revision === this.assignmentRevision ? next.sections : this.catalog.sections;
      const snapshot = { ...next, sections };
      const changed = JSON.stringify(this.catalog) !== JSON.stringify(snapshot);
      this.catalog = snapshot;
      if (changed) this.renderDirectory();
      const requested = new URLSearchParams(location.search).get('repository');
      const selected = requested && next.repositories.find(({ repository }) => repositoryKey(repository) === repositoryKey(requested));
      if (!this.selectedProject && selected) {
        this.openPanel(selected, this.projects.get(repositoryKey(selected.repository))?.title ?? selected.name);
      }
      this.status.textContent = `${next.stale ? 'Saved list' : 'Synced'} · ${commitTime(next.checkedAt)} · UTC+8`;
    } catch {
      this.status.textContent = this.catalog.checkedAt
        ? `Saved list · ${commitTime(this.catalog.checkedAt)} · UTC+8` : 'Could not load repositories. Try Refresh.';
    } finally {
      this.refreshing = this.refreshButton.disabled = false;
    }
  }
}

if (!customElements.get('repository-catalog')) customElements.define('repository-catalog', RepositoryDirectory);
