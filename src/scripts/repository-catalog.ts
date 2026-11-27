import { commitTime, updateAge, validRepository, type RepositoryCheckoutChanges, type RepositoryWorkSummary } from '../data/repository-activity';
import { experimentPanelPath, experimentPanels, externalExperimentSites } from '../data/experiment-panels';
import { sceneHash } from '../data/interiors';
import {
  activeRepositoryLimit, editableRepositorySections, fetchGithubRepositories, rankRepositoryActivity, repositoryKey, repositoryRefreshMs,
  repositorySections, repositorySectionsFor, retainedActiveRepository, sectionEditLabels, sectionLabels, withRegisteredRepositories,
  type RepositorySummary, type RepositoryCatalog, type RepositoryPushReply, type RepositorySection, type RepositorySyncReply,
} from '../data/repository-catalog';
import type { ContentCard } from '../data/world';
import { element as node } from './render-record';
import { repositoryColorLegend } from './repository-timeline';
import { createRepositoryWeek } from './repository-week';
import { createRepositoryBranches, createRepositoryBranchOverview, refreshRepositoryBranchesView } from './repository-branches';
import { watchSavedRefresh } from '../studio/refresh-client';
import { copyLinkButton, setPageQuery } from './copy-link';

const editable = import.meta.env.DEV;
const editorURL = '/studio/repositories.json';
const number = new Intl.NumberFormat('en');
const emptyCatalog: RepositoryCatalog = { checkedAt: '', repositories: [], sections: {}, stale: true };
const splitWidths = [0, 30, 50, 70, 100];
const stackedWidths = [0, 50, 100];
const panelThemeStorageKey = 'wnc-experiment-panel-theme';
type PanelTheme = 'dark' | 'light';
type RepositoryUpdate = { busy: boolean; text: string; error?: boolean };
type RepositoryCardView = { activityOpen: boolean; editorOpen: boolean; unsaved: string[] | null; branches: HTMLDetailsElement | null };
let directoryCount = 0;

function readSavedPanelTheme(): PanelTheme {
  try {
    return localStorage.getItem(panelThemeStorageKey) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function savePanelTheme(theme: PanelTheme) {
  try {
    localStorage.setItem(panelThemeStorageKey, theme);
  } catch {}
}

function prefersReducedMotion() {
  return document.documentElement.dataset.motion === 'reduced'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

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
  for (const section of editableRepositorySections) {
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

function repositoryWork(work: RepositoryWorkSummary, scales: { commits: number; files: number }, review?: () => void) {
  const section = node('section', 'repo-work-summary');
  const { committed, pending, checkout } = work;
  const heading = node('div', 'repo-overview-heading');
  heading.append(node('h5', '', 'Commit & push'));
  if (checkout) {
    const branch = node('span', 'repo-overview-context', checkout.branch);
    branch.title = 'Current checkout · ' + checkout.branch;
    heading.append(branch);
  }
  section.append(heading);

  function metric(label: string, name: string, count: number | undefined, scale: number, value: string, explanation: string,
    activate?: () => void) {
    const row = activate ? button('', 'repo-work-metric') : node('div', 'repo-work-metric');
    row.dataset.metric = name;
    row.dataset.available = String(count !== undefined);
    row.toggleAttribute('data-empty', count === 0);
    row.title = explanation;
    const track = node('span', 'repo-work-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = node('span');
    fill.style.inlineSize = (count === undefined ? 0 : count / scale * 100) + '%';
    track.append(fill);
    row.append(node('span', 'repo-work-label', label), node('strong', 'repo-work-count', value), track);
    if (activate) {
      row.addEventListener('click', activate);
      row.append(node('span', 'repo-work-review', 'Review files'));
    }
    section.append(row);
  }

  const commits = committed ? (committed.partial ? '≥' : '') + number.format(committed.count)
    + (committed.count === 1 ? ' commit' : ' commits') : 'Unavailable';
  metric('Committed · 7 days', 'committed', committed?.count, scales.commits, commits,
    committed?.source === 'local' ? 'Commits on local branches in the last seven days, counted once per commit.'
      : committed ? 'Saved GitHub activity' + (committed.partial ? ' · partial count' : '') : 'Commit history is unavailable.');
  metric('Awaiting commit', 'pending', pending?.files, scales.files, pending
    ? number.format(pending.files) + (pending.files === 1 ? ' file' : ' files') : 'Unavailable',
    pending ? 'Files with changes in the working tree or Git index, counted once per path.'
      : 'Working-tree status requires a verified local checkout.', review);
  if (pending) {
    const counts = [[pending.staged, 'staged'], [pending.unstaged, 'unstaged'], [pending.untracked, 'untracked'],
      [pending.conflicts, 'conflicted']] as const;
    if (pending.files) {
      const hint = node('p', 'repo-work-details', counts.filter(([count]) => count)
        .map(([count, label]) => number.format(count) + ' ' + label).join(' · '));
      hint.title = 'A file can have both staged and unstaged changes.';
      section.append(hint);
    }
    const ahead = pending.ahead;
    const push = node('span', 'repo-work-push', ahead === null ? 'Push status unknown'
      : number.format(ahead) + (ahead === 1 ? ' commit to push' : ' commits to push'));
    push.title = 'Commits ahead of the last known upstream branch.';
    push.toggleAttribute('data-pending', !!ahead);
    section.append(push);
  }
  return section;
}

function attachWorkingFiles(activity: HTMLDetailsElement, checkout: RepositoryCheckoutChanges) {
  const section = node('section', 'repo-working-files');
  section.tabIndex = -1;
  section.setAttribute('aria-label', 'Files awaiting commit');
  const title = node('h5', '', 'Working tree · ' + checkout.branch);
  const list = node('ul', 'repo-working-file-list');
  list.tabIndex = 0;
  list.setAttribute('aria-label', 'Working-tree file changes');
  section.append(title, list);
  activity.append(section);

  function showFiles() {
    if (list.childElementCount) return;
    const contents = document.createDocumentFragment();
    for (const { path, staged, unstaged, untracked, conflict } of checkout.files) {
      const row = node('li');
      const status = [[conflict, 'Conflict'], [staged, 'Staged'], [unstaged, 'Unstaged'], [untracked, 'Untracked']] as const;
      row.append(node('span', 'repo-working-file-path', path),
        node('span', 'repo-working-file-status', status.filter(([applies]) => applies).map(([, label]) => label).join(' · ')));
      contents.append(row);
    }
    list.append(contents);
  }

  if (activity.open) showFiles();
  activity.addEventListener('toggle', (event) => { if (event.target === activity && activity.open) showFiles(); });
  return () => {
    activity.open = true;
    showFiles();
    section.focus();
  };
}

class RepositoryDirectory extends HTMLElement {
  private catalog = emptyCatalog;
  private projects = new Map<string, ContentCard>();
  private filters = new Set<RepositorySection>(['active']);
  private directory = node('div', 'repo-workspace-directory');
  private splitter = node('div', 'repo-workspace-divider');
  private resizeHandle = node('div', 'repo-divider-grip', '⋮');
  private expandPanel = button('‹', 'repo-divider-button');
  private expandDirectory = button('›', 'repo-divider-button');
  private stacked = window.matchMedia('(max-width: 600px)');
  private directoryWidth = 50;
  private drag?: { pointer: number; x: number; width: number; available: number };
  private panel = node('section', 'repo-workspace-panel');
  private panelPlaceholder = node('div', 'repo-panel-placeholder');
  private panelBackdrop = node('div', 'repo-panel-backdrop');
  private panelFrame: HTMLIFrameElement | null = null;
  private panelOpenLink: HTMLAnchorElement | null = null;
  private panelActiveSource: { url: string; external: boolean } | null = null;
  private panelTheme: PanelTheme = readSavedPanelTheme();
  private panelFullscreen = false;
  private panelFullscreenBusy = false;
  private panelFullscreenButton: HTMLButtonElement | null = null;
  private panelThemeButtons = new Map<PanelTheme, HTMLButtonElement>();
  private selectedProject = '';
  private filterBar = node('div', 'repo-filters');
  private list = node('ol', 'repo-projects');
  private status = node('p', 'repo-sync-status');
  private week = createRepositoryWeek();
  private empty = node('p', 'repo-sync-status', 'No repositories in these sections.');
  private refreshButton = button('Refresh', 'repo-refresh');
  private timer?: number;
  private refreshLifetime?: AbortController;
  private lastAttempt = 0;
  private refreshing = false;
  private refreshAgain?: 'saved' | 'remote';
  private catalogRevision = 0;
  private savingSections = false;
  private updates = new Map<string, RepositoryUpdate>();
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

  private onWindowKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.panelFullscreen) {
      event.preventDefault();
      event.stopPropagation();
      this.setPanelFullscreen(false);
    }
  };

  private onWindowMessage = (event: MessageEvent) => {
    if (event.origin !== location.origin || !this.panelFrame || event.source !== this.panelFrame.contentWindow) return;
    const data = event.data as { type?: string; theme?: unknown; fullscreen?: unknown; active?: unknown } | null;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'wnc-panel-theme' && (data.theme === 'dark' || data.theme === 'light')) {
      this.setPanelTheme(data.theme, false);
    } else if (data.type === 'wnc-panel-exit-fullscreen' && this.panelFullscreen) {
      this.setPanelFullscreen(false);
    } else if (data.type === 'wnc-panel-toggle-fullscreen') {
      this.setPanelFullscreen(!this.panelFullscreen);
    } else if (data.type === 'wnc-module-fullscreen' && typeof data.active === 'boolean') {
      this.setPanelFullscreen(data.active);
    }
  };

  connectedCallback() {
    if (!this.contains(this.list)) {
      const projects = JSON.parse(this.dataset.projects ?? '[]') as ContentCard[];
      this.projects = new Map(projects.flatMap((project) =>
        validRepository(project.activity?.repository) ? [[repositoryKey(project.activity.repository), project]] : []));
      if (this.dataset.catalog) this.catalog = JSON.parse(this.dataset.catalog) as RepositoryCatalog;
      this.createDirectory();
    }
    window.addEventListener('keydown', this.onWindowKeydown, true);
    window.addEventListener('message', this.onWindowMessage);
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
    window.removeEventListener('keydown', this.onWindowKeydown, true);
    window.removeEventListener('message', this.onWindowMessage);
    this.refreshLifetime?.abort();
    this.drag = undefined;
    this.removeAttribute('data-resizing');
    if (this.panelFullscreen) this.resetPanelFullscreenImmediately();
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
      ...(editable ? [this.bulkForm] : []), repositoryColorLegend(), this.week.view, this.list, this.empty);
    this.panel.setAttribute('aria-label', 'Experiment panel');
    this.panel.id = 'repo-panel-' + directoryCount;
    this.panel.dataset.panelTheme = this.panelTheme;
    this.panelPlaceholder.hidden = true;
    this.panelPlaceholder.setAttribute('aria-hidden', 'true');
    this.panelBackdrop.hidden = true;
    this.panelBackdrop.setAttribute('aria-hidden', 'true');
    this.panelBackdrop.addEventListener('click', () => {
      if (this.panelFullscreen) this.setPanelFullscreen(false);
    });
    this.createSplitter();
    this.replaceChildren(this.directory, this.splitter, this.panelPlaceholder, this.panelBackdrop, this.panel);
    this.setDirectoryWidth(50);
    this.renderDirectory();
  }

  private createSplitter() {
    const controls = node('div', 'repo-divider-controls');
    const directions = [
      [this.expandPanel, '‹', 'Expand experiment panel', this.panel.id, -1],
      [this.expandDirectory, '›', 'Expand repository list', this.directory.id, 1],
    ] as const;
    for (const [control, arrow, label, pane, direction] of directions) {
      const icon = node('span', '', arrow);
      icon.setAttribute('aria-hidden', 'true');
      control.replaceChildren(icon);
      control.setAttribute('aria-controls', pane);
      control.setAttribute('aria-label', label);
      control.title = label;
      control.addEventListener('click', () => {
        const focused = document.activeElement === control;
        this.stepDivider(direction);
        if (focused && control.disabled) {
          const other = direction < 0 ? this.expandDirectory : this.expandPanel;
          other.focus({ preventScroll: true });
        }
      });
    }
    this.resizeHandle.tabIndex = 0;
    this.resizeHandle.setAttribute('role', 'separator');
    this.resizeHandle.setAttribute('aria-label', 'Resize repository list and experiment panel');
    this.resizeHandle.setAttribute('aria-orientation', 'vertical');
    this.resizeHandle.setAttribute('aria-controls', this.directory.id);
    this.resizeHandle.setAttribute('aria-valuemin', '0');
    this.resizeHandle.setAttribute('aria-valuemax', '100');
    this.resizeHandle.title = 'Drag to resize. Double-click to reset the split.';
    controls.append(this.expandPanel, this.resizeHandle, this.expandDirectory);
    this.splitter.append(controls);
    this.resizeHandle.addEventListener('keydown', (event) => {
      const positions: Record<string, number> = {
        ArrowLeft: this.directoryWidth - 5, ArrowRight: this.directoryWidth + 5,
        Home: 0, End: 100, Enter: 50, ' ': 50,
      };
      const width = positions[event.key];
      if (width === undefined) return;
      event.preventDefault();
      this.setDirectoryWidth(width);
    });
    this.splitter.addEventListener('dblclick', (event) => {
      if (!(event.target as Element).closest('button')) this.setDirectoryWidth(50);
    });
    this.splitter.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.stacked.matches || this.drag || (event.target as Element).closest('button')) return;
      const available = this.getBoundingClientRect().width - this.splitter.getBoundingClientRect().width;
      if (available <= 0) return;
      const width = this.directory.getBoundingClientRect().width / available * 100;
      this.drag = { pointer: event.pointerId, x: event.clientX, width, available };
      this.setAttribute('data-resizing', '');
      this.setDirectoryWidth(width);
      this.splitter.setPointerCapture(event.pointerId);
      this.resizeHandle.focus({ preventScroll: true });
      event.preventDefault();
    });
    this.splitter.addEventListener('pointermove', (event) => {
      if (this.drag?.pointer !== event.pointerId) return;
      const { x, width, available } = this.drag;
      this.setDirectoryWidth(width + (event.clientX - x) / available * 100);
    });
    for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) this.splitter.addEventListener(eventName, (event) => {
      if (this.drag?.pointer !== (event as PointerEvent).pointerId) return;
      this.drag = undefined;
      this.removeAttribute('data-resizing');
    });
  }

  private stepDivider(direction: -1 | 1) {
    const stacked = this.stacked.matches;
    const widths = stacked ? stackedWidths : splitWidths;
    const width = stacked && this.directoryWidth > 0 && this.directoryWidth < 100 ? 50 : this.directoryWidth;
    const next = direction < 0 ? widths.findLast((stop) => stop < width) : widths.find((stop) => stop > width);
    if (next !== undefined) this.setDirectoryWidth(next);
  }

  private setDirectoryWidth(value: number) {
    const width = Math.max(0, Math.min(100, Math.round(value)));
    this.directoryWidth = width;
    this.style.setProperty('--repo-directory-share', width + 'fr');
    this.style.setProperty('--repo-panel-share', (100 - width) + 'fr');
    this.dataset.layout = width === 0 ? 'panel' : width === 100 ? 'directory' : 'split';
    this.directory.inert = width === 0;
    this.panel.inert = width === 100;
    this.expandPanel.disabled = width === 0;
    this.expandDirectory.disabled = width === 100;
    this.resizeHandle.setAttribute('aria-valuenow', String(width));
    this.resizeHandle.setAttribute('aria-valuetext', width + '% for GitHub repositories');
  }

  private setPanelTheme(theme: PanelTheme, notifyFrame = true) {
    this.panelTheme = theme;
    savePanelTheme(theme);
    this.panel.dataset.panelTheme = theme;
    for (const [mode, btn] of this.panelThemeButtons) {
      btn.setAttribute('aria-pressed', String(mode === theme));
    }
    if (this.panelOpenLink && this.panelActiveSource && !this.panelActiveSource.external) {
      this.panelOpenLink.href = `${this.panelActiveSource.url}?theme=${theme}`;
    }
    if (notifyFrame && this.panelFrame?.contentWindow) {
      try {
        this.panelFrame.contentWindow.postMessage({ type: 'wnc-panel-theme', theme }, location.origin);
      } catch {}
    }
  }

  private resetPanelFullscreenImmediately() {
    this.panelFullscreen = false;
    this.panelFullscreenBusy = false;
    this.panel.classList.remove('is-fullscreen', 'is-fullscreen-animating');
    this.panel.style.cssText = '';
    this.panelPlaceholder.hidden = true;
    this.panelPlaceholder.style.blockSize = '';
    this.panelBackdrop.hidden = true;
    delete this.panelBackdrop.dataset.visible;
    document.body.removeAttribute('data-panel-fullscreen');
    this.syncFullscreenButton();
  }

  private syncFullscreenButton() {
    if (!this.panelFullscreenButton) return;
    this.panelFullscreenButton.setAttribute('aria-pressed', String(this.panelFullscreen));
    this.panelFullscreenButton.setAttribute('aria-label', this.panelFullscreen ? 'Exit fullscreen' : 'Enter fullscreen');
    this.panelFullscreenButton.title = this.panelFullscreen ? 'Exit fullscreen (Esc)' : 'Expand panel to fullscreen';
    this.panelFullscreenButton.textContent = this.panelFullscreen ? '⤡ 退出全屏' : '⤢ 全屏';
  }

  private notifyFrameFullscreen(fullscreen: boolean) {
    if (!this.panelFrame?.contentWindow) return;
    try {
      this.panelFrame.contentWindow.postMessage({ type: 'wnc-panel-fullscreen', fullscreen }, location.origin);
    } catch {}
  }

  private setPanelFullscreen(enter: boolean) {
    if (enter === this.panelFullscreen || this.panelFullscreenBusy) return;
    const reduced = prefersReducedMotion();
    if (enter) {
      if (this.directoryWidth === 100) this.setDirectoryWidth(30);
      const start = this.panel.getBoundingClientRect();
      this.panelFullscreen = true;
      this.syncFullscreenButton();
      this.panelPlaceholder.style.blockSize = `${Math.round(start.height)}px`;
      this.panelPlaceholder.hidden = false;
      this.panelBackdrop.hidden = false;
      document.body.setAttribute('data-panel-fullscreen', 'true');
      if (reduced) {
        this.panelBackdrop.dataset.visible = 'true';
        this.panel.classList.add('is-fullscreen');
        this.notifyFrameFullscreen(true);
        return;
      }
      this.panelFullscreenBusy = true;
      this.panel.style.position = 'fixed';
      this.panel.style.top = `${start.top}px`;
      this.panel.style.left = `${start.left}px`;
      this.panel.style.width = `${start.width}px`;
      this.panel.style.height = `${start.height}px`;
      this.panel.style.minBlockSize = '0';
      this.panel.style.zIndex = '120';
      this.panel.style.margin = '0';
      void this.panel.offsetWidth;
      this.panel.classList.add('is-fullscreen-animating', 'is-fullscreen');
      requestAnimationFrame(() => {
        this.panelBackdrop.dataset.visible = 'true';
        this.panel.style.top = '0px';
        this.panel.style.left = '0px';
        this.panel.style.width = '100vw';
        this.panel.style.height = '100dvh';
      });
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        this.panel.removeEventListener('transitionend', onEnd);
        this.panel.classList.remove('is-fullscreen-animating');
        this.panel.style.cssText = '';
        this.panelFullscreenBusy = false;
        this.notifyFrameFullscreen(true);
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === this.panel && (event.propertyName === 'width' || event.propertyName === 'height' || event.propertyName === 'top')) done();
      };
      this.panel.addEventListener('transitionend', onEnd);
      window.setTimeout(done, 460);
    } else {
      this.panelFullscreen = false;
      this.syncFullscreenButton();
      this.notifyFrameFullscreen(false);
      if (reduced) {
        this.resetPanelFullscreenImmediately();
        return;
      }
      this.panelFullscreenBusy = true;
      const target = this.panelPlaceholder.getBoundingClientRect();
      this.panel.style.position = 'fixed';
      this.panel.style.top = '0px';
      this.panel.style.left = '0px';
      this.panel.style.width = `${window.innerWidth}px`;
      this.panel.style.height = `${window.innerHeight}px`;
      this.panel.style.minBlockSize = '0';
      this.panel.style.zIndex = '120';
      this.panel.style.margin = '0';
      void this.panel.offsetWidth;
      this.panel.classList.add('is-fullscreen-animating');
      this.panel.classList.remove('is-fullscreen');
      delete this.panelBackdrop.dataset.visible;
      requestAnimationFrame(() => {
        this.panel.style.top = `${target.top}px`;
        this.panel.style.left = `${target.left}px`;
        this.panel.style.width = `${target.width}px`;
        this.panel.style.height = `${target.height}px`;
      });
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        this.panel.removeEventListener('transitionend', onEnd);
        this.panel.classList.remove('is-fullscreen-animating');
        this.panel.style.cssText = '';
        this.panelPlaceholder.hidden = true;
        this.panelPlaceholder.style.blockSize = '';
        this.panelBackdrop.hidden = true;
        document.body.removeAttribute('data-panel-fullscreen');
        this.panelFullscreenBusy = false;
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === this.panel && (event.propertyName === 'width' || event.propertyName === 'height' || event.propertyName === 'top')) done();
      };
      this.panel.addEventListener('transitionend', onEnd);
      window.setTimeout(done, 440);
    }
  }

  private openPanel(repo: RepositorySummary, title: string) {
    const key = repositoryKey(repo.repository);
    if (!this.panelFullscreen) this.setDirectoryWidth(30);
    if (key === this.selectedProject) return;
    this.selectedProject = key;
    if (document.body.dataset.page === 'reading' && !location.hash) history.replaceState(history.state, '', sceneHash({ building: 'projects' }));
    setPageQuery({ repository: repo.repository });
    for (const control of this.list.querySelectorAll('.repo-project-select')) {
      control.setAttribute('aria-pressed', String(control.closest<HTMLElement>('.repo-project')?.dataset.repository === key));
    }
    const sources = [
      ...experimentPanels.filter(({ repository }) => repositoryKey(repository) === key)
        .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))
        .map((board) => {
          const url = experimentPanelPath(board.id);
          return {
            id: board.id,
            aliases: board.aliases ?? [],
            title: board.title,
            url,
            embed: url + '?embed=1',
            external: false,
            date: board.publishedOn,
          };
        }),
      ...externalExperimentSites.filter(({ repository }) => repositoryKey(repository) === key)
        .map((site) => ({
          id: 'project-site',
          aliases: [] as readonly string[],
          title: site.title,
          url: site.url,
          embed: site.embed ? site.url : '',
          external: true,
          date: '',
        })),
    ];
    this.panelFrame = null;
    this.panelThemeButtons.clear();
    this.panelFullscreenButton = null;
    this.panel.dataset.panelTheme = this.panelTheme;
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
    const themeSwitch = node('div', 'repo-panel-theme-switch');
    themeSwitch.setAttribute('role', 'group');
    themeSwitch.setAttribute('aria-label', 'Panel display theme');
    for (const [mode, label, tip] of [
      ['dark', '深色', '适配白夜城深色模式'],
      ['light', '浅色展示', '高对比度浅色展示模式'],
    ] as const) {
      const btn = button(label, 'repo-panel-theme-btn');
      btn.setAttribute('aria-pressed', String(this.panelTheme === mode));
      btn.title = tip;
      btn.addEventListener('click', () => this.setPanelTheme(mode));
      this.panelThemeButtons.set(mode, btn);
      themeSwitch.append(btn);
    }
    const fullscreenButton = button('⤢ 全屏', 'repo-panel-action-btn');
    this.panelFullscreenButton = fullscreenButton;
    this.syncFullscreenButton();
    fullscreenButton.addEventListener('click', () => this.setPanelFullscreen(!this.panelFullscreen));

    const open = externalLink(sources[0].url, 'Open panel ↗', 'text-link');
    this.panelOpenLink = open;
    const published = node('span', 'repo-panel-date');
    const content = node('div', 'repo-panel-content');
    if (sources.length > 1) {
      for (const [index, source] of sources.entries()) selection.append(new Option(source.title, String(index)));
      tools.append(selection);
    }
    tools.append(published, themeSwitch, fullscreenButton, open);
    header.append(tools);

    const show = (index: number) => {
      const source = sources[index];
      this.panelActiveSource = { url: source.url, external: source.external };
      setPageQuery({ experiment: source.id });
      const themedOpenUrl = source.external ? source.url : `${source.url}?theme=${this.panelTheme}`;
      open.href = themedOpenUrl;
      open.textContent = source.external ? 'Open project site ↗' : 'Open panel ↗';
      published.textContent = source.date ? 'Updated ' + source.date : '';
      themeSwitch.hidden = source.external;
      if (!source.embed) {
        this.panelFrame = null;
        const prompt = node('div', 'repo-panel-empty');
        prompt.append(externalLink(source.url, `Open ${source.title} ↗`, 'text-link'));
        content.replaceChildren(prompt);
        return;
      }
      const frame = node('iframe', 'repo-panel-frame');
      frame.title = source.title;
      frame.src = source.external ? source.embed : `${source.embed}&theme=${this.panelTheme}`;
      frame.loading = 'eager';
      frame.allowFullscreen = true;
      frame.setAttribute('allow', 'fullscreen');
      if (source.external) {
        frame.referrerPolicy = 'no-referrer';
        frame.sandbox.add('allow-scripts', 'allow-same-origin');
      }
      this.panelFrame = frame;
      const loading = node('p', 'repo-panel-loading', 'Loading experiment…');
      loading.setAttribute('role', 'status');
      frame.addEventListener('load', () => {
        loading.remove();
        if (!source.external) {
          this.setPanelTheme(this.panelTheme, true);
          this.notifyFrameFullscreen(this.panelFullscreen);
        }
      }, { once: true });
      content.replaceChildren(frame, loading);
    };
    selection.addEventListener('change', () => show(Number(selection.value)));
    this.panel.append(content);
    const requested = new URLSearchParams(location.search).get('experiment');
    const index = Math.max(0, sources.findIndex(({ id, aliases }) => id === requested || (requested !== null && aliases.includes(requested))));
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
    const visible = this.catalog.repositories.filter((repo) => !this.filters.size ||
      repositorySectionsFor(repo, this.catalog.sections).some((section) => this.filters.has(section)));
    return this.filters.has('active')
      ? visible.sort((first, second) => (first.activeRank ?? Infinity) - (second.activeRank ?? Infinity)) : visible;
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
      const catalog = await this.saveSections({
        action: 'bulk-sections', repositories, sections: checkedSections(this.bulkSections), mode: this.bulkMode.value,
      });
      this.applyCatalog(catalog);
      this.bulkMessage.textContent = `Sections saved for ${repositories.length} ${repositories.length === 1 ? 'repository' : 'repositories'}.`;
    } catch (error) {
      this.bulkMessage.textContent = error instanceof Error ? error.message : 'Could not save sections.';
    }
  }

  private async saveSections(data: object): Promise<RepositoryCatalog> {
    if (this.savingSections) throw new Error('A section change is already being saved.');
    this.savingSections = true;
    this.updateBulkControls();
    try {
      const response = await fetch(editorURL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      const result = await response.json() as { catalog?: RepositoryCatalog; error?: string };
      if (!response.ok || !result.catalog) throw new Error(result.error ?? 'Could not save sections.');
      return result.catalog;
    } finally {
      this.savingSections = false;
      this.updateBulkControls();
    }
  }

  private applyCatalog(catalog: RepositoryCatalog) {
    this.catalogRevision++;
    this.catalog = catalog;
    this.renderDirectory();
  }

  private async updateRepository(repo: RepositorySummary, action: 'push' | 'sync-branch', branch: string,
    control: HTMLButtonElement, feedback: HTMLElement) {
    const key = repositoryKey(repo.repository);
    if (!branch || this.updates.get(key)?.busy) return;
    const revision = this.catalogRevision;
    const syncing = action === 'sync-branch';
    const working = syncing ? 'Syncing local ' + branch + '…' : 'Fetching, committing and pushing ' + branch + '…';
    this.updates.set(key, { busy: true, text: working });
    const controls = [...control.closest('.repo-project')?.querySelectorAll<HTMLButtonElement>('.repo-push:enabled, .repo-sync-branch:enabled') ?? []];
    const label = control.textContent;
    for (const button of controls) button.disabled = true;
    control.textContent = 'Working…';
    feedback.textContent = working;
    feedback.dataset.error = 'false';
    let catalog: RepositoryCatalog | undefined;
    let remoteRefresh = !syncing;
    try {
      const response = await fetch(editorURL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, repository: repo.repository, branch }),
      });
      if (syncing) {
        const result = await response.json() as RepositorySyncReply;
        catalog = result.catalog;
        if (!response.ok || !result.head || !result.target) throw new Error(result.error ?? 'Git could not confirm the local update.');
        const text = result.fastForwarded ? 'Synced local ' + branch + ' to ' + result.target + ' · ' + result.head.slice(0, 7)
          + ' · +' + number.format(result.fastForwarded) + (result.fastForwarded === 1 ? ' commit.' : ' commits.')
          : 'Local ' + branch + ' already contains ' + result.target + '.';
        this.updates.set(key, { busy: false, text });
      } else {
        const result = await response.json() as RepositoryPushReply;
        catalog = result.catalog;
        remoteRefresh = !catalog || !!result.target && (!result.refreshed || !!result.verified && !result.historyFresh);
        const failed = !response.ok || !result.target;
        const sha = result.remoteBranch?.head?.slice(0, 7);
        const pending = catalog?.repositories.find((item) => repositoryKey(item.repository) === key)?.work?.pending?.files;
        const status = failed ? result.error ?? 'Git did not confirm the push.'
          : !result.verified || !sha ? 'GitHub verification is pending for ' + result.target + '.'
          : result.updated ? 'Pushed to ' + result.target + ' · GitHub verified ' + sha + '.'
          : result.target + ' already has ' + sha + '.';
        const { createdCommit, fastForwarded } = result;
        const sync = fastForwarded ? 'Synced ' + number.format(fastForwarded) + ' upstream '
          + (fastForwarded === 1 ? 'commit' : 'commits') + ' into ' + branch + '. ' : '';
        const commit = createdCommit ? 'Committed ' + number.format(createdCommit.files)
          + (createdCommit.files === 1 ? ' file' : ' files') + ' locally as ' + createdCommit.sha.slice(0, 7) + '. ' : '';
        const files = pending ? ' ' + number.format(pending) + (pending === 1 ? ' file is' : ' files are') + ' still awaiting commit.' : '';
        const detail = result.verified && !result.historyFresh ? ' GitHub commit history could not be refreshed.' : '';
        this.updates.set(key, { busy: false, text: sync + commit + status + files + detail, error: failed || !result.verified });
      }
    } catch (error) {
      this.updates.set(key, { busy: false, text: error instanceof Error ? error.message : 'The repository update failed.', error: true });
    } finally {
      for (const button of controls) button.disabled = false;
      control.textContent = label;
    }
    if (!this.isConnected) return;
    if (catalog && revision === this.catalogRevision && !this.savingSections) this.applyCatalog(catalog);
    else this.renderDirectory();
    const fold = this.list.querySelector<HTMLDetailsElement>('li[data-repository="' + CSS.escape(key) + '"] .repo-branches-fold');
    if (fold) void refreshRepositoryBranchesView(fold);
    void this.refresh(remoteRefresh, true);
  }

  private renderFilters() {
    const all = button(`All ${this.catalog.repositories.length}`, 'repo-filter');
    all.setAttribute('aria-pressed', String(!this.filters.size));
    all.addEventListener('click', () => { this.filters.clear(); this.renderDirectory(); });
    const sections = repositorySections.map((section) => {
      const count = this.catalog.repositories.filter((repo) => repositorySectionsFor(repo, this.catalog.sections).includes(section)).length;
      const control = button(`${sectionLabels[section]} ${count}`, 'repo-filter');
      control.dataset.section = section;
      if (section === 'active') control.title = `Up to ${activeRepositoryLimit} repositories ranked by recent commits, pushes, and local pending changes (including ${retainedActiveRepository.split('/')[1]} when available)`;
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
        branches: item.querySelector<HTMLDetailsElement>('.repo-branches-fold'),
      }];
    }));
    const visible = this.visibleRepositories();
    this.week.update(this.catalog.workPeriod, this.catalog.biweeklyWorkPeriod, visible.map((repo) => ({
      repository: repo.repository, name: this.projects.get(repositoryKey(repo.repository))?.title ?? repo.name, work: repo.work, biweeklyWork: repo.biweeklyWork,
    })));
    const scales = { commits: Math.max(1, ...visible.map(({ work }) => work?.committed?.count ?? 0)),
      files: Math.max(1, ...visible.map(({ work }) => work?.pending?.files ?? 0)) };
    this.list.setAttribute('aria-label', this.filters.size === 1 && this.filters.has('active')
      ? 'Repositories ranked by activity' : 'Repositories by most recent push');
    const available = new Set(this.catalog.repositories.map(({ repository }) => repositoryKey(repository)));
    for (const key of this.selectedRepositories) if (!available.has(key)) this.selectedRepositories.delete(key);
    this.list.replaceChildren(...visible.map((repo) => this.project(repo, previous.get(repositoryKey(repo.repository)), scales)));
    this.empty.hidden = visible.length > 0 || !this.catalog.checkedAt;
    this.recolor();
    this.updateBulkControls();
  }

  private project(repo: RepositorySummary, previous: RepositoryCardView | undefined,
    scales: { commits: number; files: number }) {
    const key = repositoryKey(repo.repository);
    const project = this.projects.get(key);
    const sections = repositorySectionsFor(repo, this.catalog.sections);
    const github = `https://github.com/${repo.repository}`;
    const row = node('li', 'repo-project');
    row.dataset.repository = key;
    row.toggleAttribute('data-local-checkout', !!repo.localMerge);
    const marker = node('span', 'repo-node repo-project-node');
    marker.setAttribute('aria-hidden', 'true');
    const latest = [
      repo.pushedAt,
      repo.localHead?.committedAt,
      repo.work?.pending?.files ? repo.work.pendingUpdatedAt : undefined,
    ].filter((date): date is string => !!date)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    if (latest) marker.dataset.updatedAt = latest;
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
    const remoteBranch = repo.remoteBranch;
    if (remoteBranch) {
      const tip = node('div', 'repo-remote-tip');
      tip.title = 'Checked on GitHub · ' + commitTime(new Date(remoteBranch.checkedAt).toISOString()) + ' · UTC+8';
      const target = remoteBranch.remote + '/' + remoteBranch.name;
      if (remoteBranch.head) tip.append('GitHub branch · ',
        externalLink(github + '/tree/' + encodeURIComponent(remoteBranch.name), target + ' ↗', 'text-link'),
        ' · ' + remoteBranch.head.slice(0, 7));
      else tip.textContent = target + ' · Branch awaiting first push';
      date.append(tip);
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
    const overview = node('div', 'repo-project-overview');
    details.append(heading, overview);
    if (project?.text || repo.description) details.append(node('p', 'repo-description', project?.text ?? repo.description));
    const actions = node('div', 'repo-project-actions');
    actions.append(externalLink(github, 'View repository ↗', 'text-link'));
    if (project?.href) actions.append(externalLink(project.href, (project.linkText ?? 'Open project site') + ' ↗', 'text-link'));
    let pushFeedback: HTMLElement | undefined;
    if (editable && repo.localHead) {
      const state = this.updates.get(key);
      const branch = repo.localHead.branch;
      const push = button(state?.busy ? 'Working…' : 'Commit & push', 'repo-refresh repo-push');
      push.setAttribute('aria-label', 'Commit and push ' + repo.name);
      push.disabled = !!state?.busy || !branch || repo.archived;
      push.title = state?.busy ? 'Git update in progress' : repo.archived ? 'Archived on GitHub'
        : branch ? 'Fetch upstream, fast-forward ' + branch + ' when possible, then commit, push and verify' : 'Check out a branch to push';
      const feedback = node('p', 'repo-push-feedback', state?.text ?? '');
      feedback.setAttribute('role', 'status');
      feedback.dataset.error = String(!!state?.error);
      push.addEventListener('click', () => void this.updateRepository(repo, 'push', branch, push, feedback));
      actions.append(push);
      pushFeedback = feedback;
    }
    const memberships = node('div', 'repo-memberships');
    for (const section of sections) memberships.append(node('span', '', sectionLabels[section]));
    actions.append(memberships);
    details.append(actions);
    if (pushFeedback) details.append(pushFeedback);
    const activity = node('details', 'repo-activity-fold');
    activity.setAttribute('name', 'research-repository-activity');
    activity.open = previous?.activityOpen ?? false;
    const timeline = document.createElement('repository-timeline');
    timeline.dataset.repository = repo.repository;
    timeline.dataset.revision = repo.pushedAt ?? '';
    if (remoteBranch) timeline.dataset.branch = remoteBranch.name;
    timeline.dataset.commits = JSON.stringify(remoteBranch ? [] : project?.activity?.commits ?? []);
    if (repo.visibility === 'private') timeline.dataset.privateRepository = '';
    activity.append(node('summary', '', 'Repository activity'));
    const checkout = repo.work?.checkout;
    const review = checkout?.files.length ? attachWorkingFiles(activity, checkout) : undefined;
    activity.append(timeline);
    if (repo.work) overview.append(repositoryWork(repo.work, scales, review));
    const folds = node('div', 'repo-project-folds');
    folds.append(activity);
    if (editable) {
      const branches = previous?.branches ?? createRepositoryBranches(repo.repository, () => {
        if (!this.stacked.matches && this.directoryWidth < 50) this.setDirectoryWidth(50);
      });
      const feedback = pushFeedback;
      overview.append(createRepositoryBranchOverview(branches, repo.localMerge, this.catalog.workPeriod, feedback ? {
        busy: !!this.updates.get(key)?.busy,
        run: (branch, control) => void this.updateRepository(repo, 'sync-branch', branch, control, feedback),
      } : undefined));
      folds.append(branches, this.sectionEditor(repo, sections, previous));
    }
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
        const catalog = await this.saveSections({ action: 'sections', repository: repo.repository, sections });
        delete form.dataset.changed;
        this.applyCatalog(catalog);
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
    for (const dot of this.list.querySelectorAll<HTMLElement>('[data-updated-at]')) {
      const updatedAt = dot.dataset.updatedAt!;
      const { color, label } = updateAge(updatedAt, now);
      dot.style.setProperty('--update-color', color);
      dot.title = commitTime(updatedAt) + ' · UTC+8 · ' + label;
    }
  }

  private async refresh(force = false, queue = false) {
    if (this.refreshing) {
      if (queue && (force || !this.refreshAgain)) this.refreshAgain = force ? 'remote' : 'saved';
      return;
    }
    this.refreshing = this.refreshButton.disabled = true;
    this.lastAttempt = Date.now();
    if (force || !this.catalog.checkedAt) this.status.textContent = 'Checking GitHub…';
    const revision = this.catalogRevision;
    try {
      const response = await fetch(editable ? editorURL : '/repositories.json',
        editable && force ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refresh' }) }
          : { cache: 'no-cache' });
      if (!response.ok) throw new Error('Catalog unavailable.');
      let next = await response.json() as RepositoryCatalog;
      if (!editable) {
        try {
          const live = await fetchGithubRepositories();
          const repositories = rankRepositoryActivity(withRegisteredRepositories(live.repositories), next.sections);
          next = { ...next, ...live, repositories, stale: false };
        } catch { next = { ...next, stale: true }; }
      }
      if (!this.isConnected || revision !== this.catalogRevision || this.savingSections) return;
      const changed = JSON.stringify(this.catalog) !== JSON.stringify(next);
      this.catalog = next;
      if (changed) this.renderDirectory();
      if (editable && force) {
        const folds = this.list.querySelectorAll<HTMLDetailsElement>('[data-local-checkout] .repo-branches-fold, .repo-branches-fold[open]');
        await Promise.all([...folds].map(refreshRepositoryBranchesView));
      }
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
      const queued = this.refreshAgain;
      this.refreshAgain = undefined;
      if (queued && this.isConnected) {
        void this.refresh(queued === 'remote');
      }
    }
  }
}

if (!customElements.get('repository-catalog')) customElements.define('repository-catalog', RepositoryDirectory);
