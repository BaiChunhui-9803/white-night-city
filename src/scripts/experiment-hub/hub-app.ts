import type {
  HubBatch,
  HubCoverageMatrixBoardSpec,
  HubCoverageMatrixCell,
  HubCoverageMatrixColumn,
  HubCoverageMatrixRow,
  HubCoverageMatrixSpec,
  HubOpponentBreakdownBoardSpec,
  HubPairedComparisonSpec,
  HubProjectPayload,
  HubRecord,
  HubSection,
  HubTable,
} from '../../data/experiment-hub-types';
import { renderBarChart, renderBoxplot, renderHeatmap, renderLineChart, renderLiveMM } from './charts';
import { buildActionToolbar, copyText, dataChoices, el } from './exports';
import { renderCombatCases, renderLayers3D, renderResearchTree } from './interactive';
import { renderRoadmapBoard } from './roadmap-board';
import { createCoverageSpotlightWorkbench } from './spotlight';
import { applyTheme, bindThemeBridge, currentTheme, resolveInitialTheme, type HubTheme } from './theme';

const SECTION_LABELS: Record<HubSection, string> = { pin: '置顶', active: '进行中', archived: '归档' };
const PHASE_LABELS: Record<string, string> = {
  complete: '已完成',
  running: '运行中',
  analysis: '报告生成中',
  stale: '心跳过期',
  failed: '运行中断',
  planned: '待启动',
  archived: '已归档',
};
const dateFmt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false });

function fmtDate(raw?: string): string {
  if (!raw) return '—';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : dateFmt.format(d);
}

class ExperimentHubApp extends HTMLElement {
  private payload: HubProjectPayload | null = null;
  private activeTab: 'timeline' | 'plans' | 'raw' = 'timeline';
  private listMode: 'batch' | 'task' = 'batch';
  private sectionFilter: 'all' | HubSection = 'all';
  private taskFilter = '';
  private collapsedBatches = new Set<string>();
  private selectedKey = '';
  private redrawCallbacks: (() => void)[] = [];
  private liveTimer?: number;
  private copyTimer?: number;
  private isEmbedded = new URLSearchParams(location.search).get('embed') === '1';
  private themeButtons = new Map<HubTheme, HTMLButtonElement>();
  private coverageUiState = new Map<string, {
    activeMatIdx: number;
    rowFilter: 'all' | 'incomplete' | 'unplanned';
    displayMode: 'frozen' | 'r100';
    compactViewport: boolean;
    selectedRef: { sc: string; colId: string; seed: number | null } | null;
  }>();

  private shell = el('div', 'hub-shell');
  private mainHost = el('main', 'hub-main');
  private brandTitleEl = el('h1', '', '实验管理中心');
  private brandSubEl = el('p', 'hub-brand-sub', '');
  private refreshBtn = el('button', 'hub-btn ghost', '刷新');
  private copyFeedback = el('p', 'hub-copy-feedback');
  private tabButtons = new Map<'timeline' | 'plans' | 'raw', HTMLButtonElement>();

  connectedCallback() {
    const initialTheme = resolveInitialTheme();
    applyTheme(initialTheme, false);
    bindThemeBridge(
      (t) => this.syncThemeUi(t),
      () => this.redrawAll(),
    );
    window.addEventListener('message', (event) => {
      if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;
      const msg = event.data as { type?: string; active?: boolean };
      if (msg.type === 'wnc-module-fullscreen') {
        const active = Boolean(msg.active);
        for (const frame of this.querySelectorAll<HTMLIFrameElement>('.hub-embedded-frame')) {
          if (frame.contentWindow === event.source) {
            frame.classList.toggle('module-fullscreen', active);
          } else if (!active) {
            frame.classList.remove('module-fullscreen');
          }
        }
        if (window.parent !== window) {
          try { window.parent.postMessage({ type: 'wnc-module-fullscreen', active }, location.origin); } catch {}
        }
      }
    });

    const scriptData = this.querySelector<HTMLScriptElement>('script[data-hub-initial]');
    if (scriptData?.textContent) {
      try {
        this.payload = JSON.parse(scriptData.textContent) as HubProjectPayload;
      } catch {}
    }

    const q = new URLSearchParams(location.search);
    const qBatch = q.get('batch');
    const qVersion = q.get('version');
    if (qBatch && qVersion) this.selectedKey = `${qBatch}/${qVersion}`;
    if (location.hash === '#plans') this.activeTab = 'plans';
    else if (location.hash === '#raw') this.activeTab = 'raw';

    this.buildChrome();
    this.replaceChildren(this.shell);
    if (this.payload) this.renderAll();

    if (import.meta.env.DEV) {
      void this.fetchLive(true);
      this.liveTimer = window.setInterval(() => {
        if (!document.hidden && this.hasRunningRecords()) void this.fetchLive(false);
      }, 20_000);
    }
  }

  disconnectedCallback() {
    window.clearInterval(this.liveTimer);
  }

  private hasRunningRecords(): boolean {
    return Boolean(this.payload?.batches.some((b) => b.records.some((r) => r.phase === 'running' || r.phase === 'analysis')));
  }

  private syncThemeUi(theme: HubTheme) {
    for (const [m, btn] of this.themeButtons) btn.setAttribute('aria-pressed', String(m === theme));
    this.redrawAll();
  }

  private redrawAll() {
    for (const fn of this.redrawCallbacks) {
      try { fn(); } catch {}
    }
  }

  private buildChrome() {
    const topbar = el('header', 'hub-topbar');
    const brand = el('div', 'hub-brand');
    const mark = el('span', 'hub-brand-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(el('i'), el('i'), el('i'), el('i'));
    const brandText = el('div', 'hub-brand-text');
    this.brandTitleEl.textContent = this.payload?.title ?? '实验管理中心';
    this.brandSubEl.textContent = this.payload?.subtitle ?? '';
    brandText.append(this.brandTitleEl, this.brandSubEl);
    brand.append(mark, brandText);

    const navGroup = el('div', 'hub-nav-group');
    const tabs = el('div', 'hub-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [
      ['timeline', '实验时间轴'],
      ['plans', '研究路线与计划'],
      ['raw', '本地原始数据'],
    ] as const) {
      const btn = el('button', 'hub-tab', label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(this.activeTab === id));
      btn.addEventListener('click', () => {
        this.activeTab = id;
        for (const [k, b] of this.tabButtons) b.setAttribute('aria-selected', String(k === id));
        this.renderMain();
      });
      this.tabButtons.set(id, btn);
      tabs.append(btn);
    }

    const themePill = el('div', 'hub-theme-pill');
    themePill.setAttribute('role', 'group');
    themePill.setAttribute('aria-label', '界面主题');
    for (const [mode, label] of [['dark', '深色'], ['light', '浅色展示']] as const) {
      const btn = el('button', '', label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(currentTheme() === mode));
      btn.addEventListener('click', () => applyTheme(mode, true, (t) => this.syncThemeUi(t)));
      this.themeButtons.set(mode, btn);
      themePill.append(btn);
    }

    this.refreshBtn.type = 'button';
    this.refreshBtn.addEventListener('click', () => void this.fetchLive(true));

    navGroup.append(tabs);
    if (!this.isEmbedded) {
      navGroup.append(themePill);
      const panelsLink = el('a', 'hub-btn ghost', '面板索引');
      panelsLink.href = '/experiment-panels/';
      const serversLink = el('a', 'hub-btn ghost', '服务器');
      serversLink.href = '/#laboratory/records/servers';
      const polishLink = el('a', 'hub-btn ghost', '润色定稿室');
      polishLink.href = '/#manuscript/polishing/workbench';
      navGroup.append(panelsLink, serversLink, polishLink);
      if (this.payload?.repository) {
        const back = el('a', 'hub-btn ghost', '← 返回白夜城');
        back.href = `/?repository=${encodeURIComponent(this.payload.repository)}&experiment=${encodeURIComponent(this.payload.projectId)}#laboratory/records/archive`;
        navGroup.append(back);
      }
    }
    if (import.meta.env.DEV) navGroup.append(this.refreshBtn);

    topbar.append(brand, navGroup);
    this.shell.replaceChildren(topbar, this.mainHost);
  }

  private async fetchLive(manual: boolean) {
    const projectId = this.dataset.projectId;
    if (!projectId) return;
    if (manual) this.refreshBtn.textContent = '同步中…';
    try {
      const resp = await fetch(`/studio/experiment-hub.json?project=${encodeURIComponent(projectId)}`, { cache: 'no-store' });
      if (!resp.ok) return;
      const next = (await resp.json()) as HubProjectPayload;
      const prevSig = this.payload ? JSON.stringify(this.payload.batches.map((b) => [b.id, b.records.map((r) => [r.id, r.phase, r.progressText, r.liveMM?.updatedAt])])) : '';
      const nextSig = JSON.stringify(next.batches.map((b) => [b.id, b.records.map((r) => [r.id, r.phase, r.progressText, r.liveMM?.updatedAt])]));
      this.payload = next;
      if (manual || prevSig !== nextSig) this.renderAll();
    } catch {
      // keep initial prerendered payload
    } finally {
      if (manual) this.refreshBtn.textContent = '刷新';
    }
  }

  private allRecords(): { batch: HubBatch; record: HubRecord }[] {
    if (!this.payload) return [];
    return this.payload.batches.flatMap((batch) => batch.records.map((record) => ({ batch, record })));
  }

  private ensureSelection() {
    const all = this.allRecords();
    if (!all.length) { this.selectedKey = ''; return; }
    if (!all.some(({ batch, record }) => `${batch.id}/${record.id}` === this.selectedKey)) {
      this.selectedKey = `${all[0].batch.id}/${all[0].record.id}`;
    }
  }

  private renderAll() {
    if (!this.payload) return;
    const h1 = this.shell.querySelector('.hub-brand-text h1');
    const sub = this.shell.querySelector('.hub-brand-sub');
    if (h1) h1.textContent = this.payload.title;
    if (sub) sub.textContent = `${this.payload.repository} · ${this.payload.subtitle}`;
    this.ensureSelection();
    this.renderMain();
  }

  private showCopyNote(text: string) {
    this.copyFeedback.textContent = `已复制编号 ${text}`;
    window.clearTimeout(this.copyTimer);
    this.copyTimer = window.setTimeout(() => { this.copyFeedback.textContent = ''; }, 1800);
  }

  private renderOverviewStrip(): HTMLElement {
    const strip = el('section', 'hub-overview-kpis');
    strip.setAttribute('aria-label', '项目总览指标');
    for (const kpi of this.payload?.overviewKpis ?? []) {
      const card = el('article', 'hub-kpi');
      if (kpi.tone) card.dataset.tone = kpi.tone;
      card.append(el('span', 'hub-kpi-label', kpi.label), el('strong', 'hub-kpi-value', kpi.value));
      if (kpi.caption) card.append(el('span', 'hub-kpi-caption', kpi.caption));
      strip.append(card);
    }
    return strip;
  }

  private renderMain() {
    this.redrawCallbacks = [];
    if (!this.payload) return;
    const overview = this.renderOverviewStrip();
    if (this.activeTab === 'timeline') {
      this.mainHost.replaceChildren(overview, this.renderTimelineWorkspace());
    } else if (this.activeTab === 'plans') {
      this.mainHost.replaceChildren(overview, this.renderPlansView());
    } else {
      this.mainHost.replaceChildren(overview, this.renderRawSourcesView());
    }
  }

  private renderTimelineWorkspace(): HTMLElement {
    const workspace = el('div', 'hub-workspace');
    const sidebar = el('aside', 'hub-card hub-sidebar');
    sidebar.setAttribute('aria-label', '实验版本时间轴');
    const detailCard = el('article', 'hub-card hub-detail');

    const ctrl = el('div', 'hub-sidebar-controls');
    const seg = el('div', 'hub-segmented');
    const btnBatch = el('button', '', '按批次');
    const btnTask = el('button', '', '按子任务');
    btnBatch.type = btnTask.type = 'button';
    btnBatch.setAttribute('aria-pressed', String(this.listMode === 'batch'));
    btnTask.setAttribute('aria-pressed', String(this.listMode === 'task'));
    seg.append(btnBatch, btnTask);

    const secField = el('label', 'hub-field', '状态筛选');
    const secSel = el('select', 'hub-select');
    secSel.append(new Option('全部', 'all'), new Option('进行中 / 活跃', 'active'), new Option('置顶', 'pin'), new Option('已归档', 'archived'));
    secSel.value = this.sectionFilter;
    secField.append(secSel);

    const taskField = el('label', 'hub-field', '子任务分类');
    taskField.hidden = this.listMode !== 'task';
    const taskSel = el('select', 'hub-select');
    const usedTasks = [...new Set(this.allRecords().map(({ record }) => record.task))];
    for (const tk of usedTasks) taskSel.append(new Option(this.payload!.tasks[tk] ?? tk, tk));
    if (!this.taskFilter || !usedTasks.includes(this.taskFilter)) this.taskFilter = usedTasks[0] ?? '';
    taskSel.value = this.taskFilter;
    taskField.append(taskSel);

    ctrl.append(seg, secField, taskField);
    const listHost = el('div', 'hub-batch-list');

    const renderList = () => {
      listHost.replaceChildren();
      const batches = this.payload!.batches.filter((b) => this.sectionFilter === 'all' || b.section === this.sectionFilter);
      if (this.listMode === 'batch') {
        for (const batch of batches) {
          const group = el('section', 'hub-batch-group');
          const recWrap = el('div', 'hub-record-list');
          recWrap.hidden = this.collapsedBatches.has(batch.id);
          const toggle = el('button', 'hub-batch-toggle');
          toggle.type = 'button';
          toggle.title = '展开/收起批次并复制批号';
          toggle.setAttribute('aria-expanded', String(!recWrap.hidden));
          toggle.append(
            el('span', 'hub-batch-code', batch.code),
            el('span', 'hub-batch-name', batch.title),
            el('span', 'hub-batch-chevron', '▾'),
          );
          toggle.addEventListener('click', () => {
            recWrap.hidden = !recWrap.hidden;
            if (recWrap.hidden) this.collapsedBatches.add(batch.id);
            else this.collapsedBatches.delete(batch.id);
            toggle.setAttribute('aria-expanded', String(!recWrap.hidden));
            void copyText(batch.code);
            this.showCopyNote(batch.code);
          });
          const meta = el('div', 'hub-batch-meta', `${fmtDate(batch.createdAt)} · ${SECTION_LABELS[batch.section]} · ${batch.records.length} 条`);
          for (const rec of batch.records) recWrap.append(this.makeRecordButton(batch, rec, detailCard, listHost));
          group.append(toggle, meta, recWrap);
          listHost.append(group);
        }
      } else {
        const items = this.allRecords().filter(({ batch, record }) =>
          record.task === this.taskFilter && (this.sectionFilter === 'all' || batch.section === this.sectionFilter),
        );
        const group = el('section', 'hub-batch-group');
        const recWrap = el('div', 'hub-record-list');
        for (const { batch, record } of items) recWrap.append(this.makeRecordButton(batch, record, detailCard, listHost, batch.title));
        group.append(recWrap);
        listHost.append(group);
      }
      if (!listHost.childElementCount) listHost.append(el('p', 'hub-footnote', '当前筛选下没有实验记录。'));
    };

    btnBatch.addEventListener('click', () => {
      this.listMode = 'batch';
      btnBatch.setAttribute('aria-pressed', 'true');
      btnTask.setAttribute('aria-pressed', 'false');
      taskField.hidden = true;
      renderList();
    });
    btnTask.addEventListener('click', () => {
      this.listMode = 'task';
      btnBatch.setAttribute('aria-pressed', 'false');
      btnTask.setAttribute('aria-pressed', 'true');
      taskField.hidden = false;
      renderList();
    });
    secSel.addEventListener('change', () => {
      this.sectionFilter = secSel.value as 'all' | HubSection;
      renderList();
    });
    taskSel.addEventListener('change', () => {
      this.taskFilter = taskSel.value;
      renderList();
    });

    sidebar.append(ctrl, this.copyFeedback, listHost);
    renderList();
    this.renderSelectedDetail(detailCard);
    workspace.append(sidebar, detailCard);
    return workspace;
  }

  private makeRecordButton(
    batch: HubBatch,
    rec: HubRecord,
    detailCard: HTMLElement,
    listHost: HTMLElement,
    extraCaption?: string,
  ): HTMLButtonElement {
    const key = `${batch.id}/${rec.id}`;
    const btn = el('button', 'hub-record-btn');
    btn.type = 'button';
    btn.dataset.recordKey = key;
    btn.title = '查看详情并复制编号';
    btn.setAttribute('aria-current', String(key === this.selectedKey));
    const head = el('div', 'hub-record-head');
    head.append(el('span', 'hub-rec-code', rec.recordNumber), el('span', 'hub-record-title', rec.title));
    const sub = el('div', 'hub-record-sub');
    sub.append(el('span', '', extraCaption ?? rec.taskLabel));
    if (rec.phase === 'running') sub.append(el('span', '', '● 运行中'));
    btn.append(head, sub);
    btn.addEventListener('click', () => {
      this.selectedKey = key;
      for (const b of listHost.querySelectorAll<HTMLButtonElement>('[data-record-key]')) {
        b.setAttribute('aria-current', String(b.dataset.recordKey === key));
      }
      const nextUrl = new URL(location.href);
      nextUrl.searchParams.set('batch', batch.id);
      nextUrl.searchParams.set('version', rec.id);
      history.replaceState(null, '', nextUrl);
      void copyText(rec.recordNumber);
      this.showCopyNote(rec.recordNumber);
      this.renderSelectedDetail(detailCard);
    });
    return btn;
  }

  private renderTable(tableSpec: HubTable, linkUrl: () => string): HTMLElement {
    const sec = el('section', 'hub-section');
    sec.id = tableSpec.id;
    const head = el('div', 'hub-section-head');
    const tbox = el('div');
    tbox.append(el('h3', '', tableSpec.title));
    if (tableSpec.subtitle) tbox.append(el('p', 'hub-section-sub', tableSpec.subtitle));
    head.append(tbox, buildActionToolbar({
      linkUrl,
      downloads: dataChoices(tableSpec.id, () => ({ columns: tableSpec.columns, rows: tableSpec.rows })),
    }));
    const wrap = el('div', 'hub-table-wrap');
    const table = el('table', tableSpec.wrapCells ? 'hub-table wrap-cells' : 'hub-table');
    const thead = table.createTHead().insertRow();
    for (const col of tableSpec.columns) {
      const th = el('th', '', col);
      th.scope = 'col';
      thead.append(th);
    }
    const tbody = table.createTBody();
    for (const row of tableSpec.rows) {
      const tr = tbody.insertRow();
      row.forEach((cell) => tr.append(el('td', '', cell)));
    }
    if (tableSpec.footerRows?.length) {
      const tfoot = table.createTFoot();
      for (const row of tableSpec.footerRows) {
        const tr = tfoot.insertRow();
        row.forEach((cell) => tr.append(el('td', '', cell)));
      }
    }
    wrap.append(table);
    sec.append(head, wrap);
    return sec;
  }

  private renderPairedComparison(
    spec: HubPairedComparisonSpec,
    registerRedraw: (fn: () => void) => void,
    makeLink: (anchor?: string, extra?: Record<string, string>) => string,
  ): HTMLElement {
    const sec = el('section', 'hub-section');
    sec.id = spec.id;
    const head = el('div', 'hub-section-head');
    const tbox = el('div');
    tbox.append(el('h3', '', spec.title));
    if (spec.subtitle) tbox.append(el('p', 'hub-section-sub', spec.subtitle));
    head.append(tbox, buildActionToolbar({ linkUrl: () => makeLink(spec.id) }));

    const wrap = el('div', 'hub-paired-wrap');
    const filterBar = spec.categories?.length ? el('div', 'hub-paired-filters') : null;
    if (filterBar) {
      filterBar.setAttribute('role', 'group');
      filterBar.setAttribute('aria-label', '场景续训与收敛分类筛选');
    }
    const tabs = el('div', 'hub-paired-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', '同步场景实例切换');
    const summaryEl = el('p', 'hub-paired-summary');
    const grid = el('div', 'hub-paired-grid');

    let activeCategory = 'all';
    let activeIdx = 0;
    let activeRedraws: (() => void)[] = [];
    registerRedraw(() => {
      for (const fn of activeRedraws) fn();
    });

    const pillButtons: HTMLButtonElement[] = [];
    const filterButtons: { id: string; btn: HTMLButtonElement }[] = [];

    const renderActive = () => {
      const item = spec.items[activeIdx];
      if (!item) return;
      pillButtons.forEach((btn, idx) => btn.setAttribute('aria-pressed', String(idx === activeIdx)));
      if (item.summary) {
        summaryEl.hidden = false;
        summaryEl.textContent = item.summary;
      } else {
        summaryEl.hidden = true;
      }

      activeRedraws = [];
      const regPane = (fn: () => void) => activeRedraws.push(fn);
      grid.replaceChildren();

      const leftPane = el('div', 'hub-paired-pane');
      leftPane.append(renderLineChart(item.curve, regPane, () => makeLink(spec.id, { scene: item.id })));
      grid.append(leftPane);

      const rightPane = el('div', 'hub-paired-pane');
      if (item.boxplot) {
        rightPane.append(renderBoxplot(item.boxplot, regPane, () => makeLink(spec.id, { scene: item.id })));
      } else if (item.barChart) {
        rightPane.append(renderBarChart(item.barChart, regPane, () => makeLink(spec.id, { scene: item.id })));
      }
      grid.append(rightPane);

      requestAnimationFrame(() => {
        for (const fn of activeRedraws) fn();
      });
    };

    const applyCategoryFilter = (catId: string) => {
      activeCategory = catId;
      filterButtons.forEach((fb) => fb.btn.setAttribute('aria-pressed', String(fb.id === activeCategory)));
      let firstVisibleIdx = -1;
      let activeStillVisible = false;
      spec.items.forEach((item, idx) => {
        const visible = activeCategory === 'all' || item.category === activeCategory;
        pillButtons[idx].hidden = !visible;
        if (visible) {
          if (firstVisibleIdx < 0) firstVisibleIdx = idx;
          if (idx === activeIdx) activeStillVisible = true;
        }
      });
      if (!activeStillVisible && firstVisibleIdx >= 0) {
        activeIdx = firstVisibleIdx;
        renderActive();
      }
    };

    const urlScene = new URLSearchParams(location.search).get('scene');
    if (urlScene) {
      const matched = spec.items.findIndex((it) => it.id === urlScene);
      if (matched >= 0) activeIdx = matched;
    }

    if (filterBar && spec.categories?.length) {
      const catDefs = [{ id: 'all', label: `全部 (${spec.items.length})` }, ...spec.categories.map((c) => {
        const cnt = spec.items.filter((it) => it.category === c.id).length;
        return { id: c.id, label: `${c.label} (${cnt})` };
      })];
      for (const cd of catDefs) {
        const fb = el('button', 'hub-paired-filter-btn', cd.label);
        fb.type = 'button';
        fb.dataset.pairedFilter = cd.id;
        fb.setAttribute('aria-pressed', String(cd.id === activeCategory));
        fb.addEventListener('click', () => applyCategoryFilter(cd.id));
        filterButtons.push({ id: cd.id, btn: fb });
        filterBar.append(fb);
      }
      wrap.append(filterBar);
    }

    spec.items.forEach((item, idx) => {
      const btn = el('button', 'hub-paired-pill');
      btn.type = 'button';
      btn.dataset.pairedScene = item.id;
      if (item.category) btn.dataset.pairedCategory = item.category;
      btn.setAttribute('aria-pressed', String(idx === activeIdx));
      btn.append(el('span', '', item.label));
      if (item.badge) btn.append(el('span', 'hub-paired-badge', item.badge));
      if (item.v15Tag) {
        const tag = el('span', 'hub-paired-v15-tag', item.v15Tag);
        if (item.v15Tone) tag.dataset.tone = item.v15Tone;
        btn.append(tag);
      }
      btn.addEventListener('click', () => {
        if (activeIdx === idx) return;
        activeIdx = idx;
        renderActive();
      });
      pillButtons.push(btn);
      tabs.append(btn);
    });

    wrap.append(tabs, summaryEl, grid);
    sec.append(head, wrap);
    renderActive();
    return sec;
  }

  private renderCoverageBoard(
    board: HubCoverageMatrixBoardSpec,
    registerRedraw: (fn: () => void) => void,
    makeLink: (anchor?: string, extra?: Record<string, string>) => string,
  ): HTMLElement {
    const sec = el('section', 'hub-section');
    sec.id = board.id;
    const head = el('div', 'hub-section-head');
    const tbox = el('div');
    tbox.append(el('h3', '', board.title));
    if (board.subtitle) tbox.append(el('p', 'hub-section-sub', board.subtitle));

    const savedState = this.coverageUiState.get(board.id);
    const qMatrix = new URLSearchParams(location.search).get('matrix');
    const urlMatIdx = qMatrix ? board.matrices.findIndex((m) => m.id === qMatrix) : -1;
    const uiState = savedState ?? {
      activeMatIdx: urlMatIdx >= 0 ? urlMatIdx : 0,
      rowFilter: 'all' as const,
      displayMode: 'frozen' as const,
      compactViewport: true,
      selectedRef: null as { sc: string; colId: string; seed: number | null } | null,
    };
    this.coverageUiState.set(board.id, uiState);

    const currentMatrix = (): HubCoverageMatrixSpec => board.matrices[uiState.activeMatIdx] ?? board.matrices[0];

    head.append(tbox, buildActionToolbar({
      linkUrl: () => makeLink(board.id, { matrix: currentMatrix().id }),
      downloads: dataChoices(board.id, () => {
        const m = currentMatrix();
        return {
          columns: ['场景', '分组', '局数预算', ...m.columns.map((c) => `${c.group} :: ${c.label}`)],
          rows: m.rows.map((r) => [
            r.scenario,
            r.suiteGroup,
            r.budgetLabel ?? '',
            ...r.cells.map((c) => `${c.badgeText}${c.metricText ? ` (${c.metricText})` : ''}`),
          ]),
        };
      }),
    }));

    const root = el('div', 'hub-cov-board');
    const matTabs = el('div', 'hub-cov-tabs');
    matTabs.setAttribute('role', 'tablist');
    matTabs.setAttribute('aria-label', '覆盖矩阵切换');

    const ctrlBar = el('div', 'hub-cov-controls');
    const summaryStrip = el('div', 'hub-cov-summary-strip');
    const matSubEl = el('p', 'hub-paired-summary');
    const tableWrap = el('div', 'hub-cov-wrap compact-view');
    const footEl = el('p', 'hub-footnote');

    const cellDomRegistry = new Map<string, {
      card: HTMLElement;
      seedBtns: Map<number, HTMLButtonElement>;
      row: HubCoverageMatrixRow;
      col: HubCoverageMatrixColumn;
      cell: HubCoverageMatrixCell;
    }>();

    const spotlight = createCoverageSpotlightWorkbench(this.payload?.coverageSpotlight, {
      registerRedraw,
      makeLink,
      onSelectSeed: (nextSeed) => {
        if (!uiState.selectedRef) return;
        uiState.selectedRef = { ...uiState.selectedRef, seed: nextSeed };
        syncSelectionDomAndSpotlight();
      },
      onSelectColumnInRow: (nextColId, keepSeed) => {
        if (!uiState.selectedRef) return;
        uiState.selectedRef = { sc: uiState.selectedRef.sc, colId: nextColId, seed: keepSeed };
        syncSelectionDomAndSpotlight();
      },
      onCopyNote: (lbl) => this.showCopyNote(lbl),
    });

    const syncSelectionDomAndSpotlight = () => {
      const mat = currentMatrix();
      let activeEntry: { row: HubCoverageMatrixRow; col: HubCoverageMatrixColumn; cell: HubCoverageMatrixCell } | null = null;

      for (const [key, entry] of cellDomRegistry) {
        const isCellSel = Boolean(uiState.selectedRef && key === `${uiState.selectedRef.sc}|${uiState.selectedRef.colId}`);
        entry.card.dataset.selected = String(isCellSel);
        for (const [sNum, sBtn] of entry.seedBtns) {
          sBtn.setAttribute('aria-pressed', String(isCellSel && uiState.selectedRef?.seed === sNum));
        }
        if (isCellSel) {
          activeEntry = { row: entry.row, col: entry.col, cell: entry.cell };
        }
      }

      if (!activeEntry && uiState.selectedRef) {
        const r = mat.rows.find((rw) => rw.scenario === uiState.selectedRef!.sc);
        const cIdx = mat.columns.findIndex((cl) => cl.id === uiState.selectedRef!.colId);
        if (r && cIdx >= 0 && r.cells[cIdx]) {
          activeEntry = { row: r, col: mat.columns[cIdx], cell: r.cells[cIdx] };
        }
      }

      if (activeEntry) {
        spotlight.update({
          mat,
          row: activeEntry.row,
          col: activeEntry.col,
          cell: activeEntry.cell,
          seed: uiState.selectedRef?.seed ?? null,
        });
      } else {
        spotlight.update(null);
      }
    };

    const renderMatrix = () => {
      const mat = currentMatrix();
      cellDomRegistry.clear();
      tableWrap.classList.toggle('compact-view', uiState.compactViewport);

      matTabs.replaceChildren();
      board.matrices.forEach((m, idx) => {
        const sc = m.summaryCounts;
        const b = el('button', 'hub-cov-tab-btn', `${m.tabLabel} (${sc.doneArms}/${sc.plannedArms})`);
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-pressed', String(idx === uiState.activeMatIdx));
        b.addEventListener('click', () => {
          if (uiState.activeMatIdx === idx) return;
          uiState.activeMatIdx = idx;
          uiState.selectedRef = null;
          renderMatrix();
        });
        matTabs.append(b);
      });

      const incompleteRowCount = mat.rows.filter((r) =>
        r.cells.some((c) => c.state === 'partial' || c.state === 'running' || c.state === 'queued' || c.state === 'blocked'),
      ).length;
      const unplannedRowCount = mat.rows.filter((r) =>
        r.cells.some((c) => c.state === 'unplanned'),
      ).length;

      ctrlBar.replaceChildren();
      const leftCtrl = el('div', 'hub-cov-ctrl-group');
      leftCtrl.append(el('span', 'hub-cov-ctrl-label', '查漏筛选:'));
      for (const [fid, flabel] of [
        ['all', `全部场景 (${mat.rows.length})`],
        ['incomplete', `未满种子行 (${incompleteRowCount})`],
        ['unplanned', `含“未规划”缺口行 (${unplannedRowCount})`],
      ] as const) {
        const p = el('button', 'hub-cov-pill', flabel);
        p.type = 'button';
        p.setAttribute('aria-pressed', String(uiState.rowFilter === fid));
        p.addEventListener('click', () => {
          uiState.rowFilter = fid;
          renderMatrix();
        });
        leftCtrl.append(p);
      }

      const rightCtrl = el('div', 'hub-cov-ctrl-group');
      rightCtrl.append(el('span', 'hub-cov-ctrl-label', '格内数值:'));
      for (const [mid, mlabel] of [
        ['frozen', '终局冻结胜率'],
        ['r100', '末段 R100'],
      ] as const) {
        const p = el('button', 'hub-cov-pill', mlabel);
        p.type = 'button';
        p.setAttribute('aria-pressed', String(uiState.displayMode === mid));
        p.addEventListener('click', () => {
          uiState.displayMode = mid;
          renderMatrix();
        });
        rightCtrl.append(p);
      }

      const heightBtn = el('button', 'hub-cov-pill', uiState.compactViewport ? '↕ 展开全表高度' : '↕ 同屏上下联动');
      heightBtn.type = 'button';
      heightBtn.setAttribute('aria-pressed', String(!uiState.compactViewport));
      heightBtn.title = '同屏联动高度下可一边浏览矩阵一边实时查看下方多算法聚焦图与完整种子误差带';
      heightBtn.addEventListener('click', () => {
        uiState.compactViewport = !uiState.compactViewport;
        tableWrap.classList.toggle('compact-view', uiState.compactViewport);
        heightBtn.textContent = uiState.compactViewport ? '↕ 展开全表高度' : '↕ 同屏上下联动';
        heightBtn.setAttribute('aria-pressed', String(!uiState.compactViewport));
      });
      rightCtrl.append(heightBtn);
      ctrlBar.append(leftCtrl, rightCtrl);

      const sc = mat.summaryCounts;
      summaryStrip.replaceChildren();
      const legendItems: [string, string][] = [
        ['complete', `满种子完结 (${sc.completeCells} 格)`],
        ['partial', `部分完结/运行 (${sc.partialOrRunningCells} 格 · 在跑 ${sc.runningArms} 臂)`],
        ['queued', `等待队列 (${sc.queuedCells} 格)`],
        ['blocked', `异常阻碍 (${sc.blockedCells} 格)`],
        ['unplanned', `未规划缺口 (${sc.unplannedCells} 格)`],
        ['not_applicable', `体制不适用 N/A (${sc.naCells} 格)`],
      ];
      for (const [st, txt] of legendItems) {
        const chip = el('span', 'hub-cov-legend-chip');
        const sw = el('i', 'hub-cov-swatch');
        sw.dataset.state = st;
        chip.append(sw, txt);
        summaryStrip.append(chip);
      }
      summaryStrip.append(el('span', 'hub-cov-legend-chip', '· 格内彩点可直点单种子，完整种子见下方聚焦图'));

      matSubEl.textContent = `${mat.title} — ${mat.subtitle}`;

      const table = el('table', 'hub-cov-table');
      const colgroup = document.createElement('colgroup');
      const firstCol = document.createElement('col');
      firstCol.style.width = '92px';
      colgroup.append(firstCol);
      for (let i = 0; i < mat.columns.length; i++) {
        colgroup.append(document.createElement('col'));
      }
      table.append(colgroup);

      const thead = table.createTHead();
      const grpRow = thead.insertRow();
      const cornerTh = el('th', 'hub-cov-row-th', '场景 \\ 算法');
      cornerTh.rowSpan = 2;
      grpRow.append(cornerTh);

      let gi = 0;
      while (gi < mat.columns.length) {
        const gName = mat.columns[gi].group;
        let span = 1;
        while (gi + span < mat.columns.length && mat.columns[gi + span].group === gName) span++;
        const gTh = el('th', 'hub-cov-group-th', gName);
        gTh.colSpan = span;
        grpRow.append(gTh);
        gi += span;
      }

      const colRow = thead.insertRow();
      for (const col of mat.columns) {
        const th = el('th');
        th.title = `${col.group} · ${col.label}${col.batchTag ? ` (${col.batchTag})` : ''}`;
        th.append(el('span', '', col.label));
        if (col.subLabel) th.append(el('span', 'hub-cov-col-sub', col.subLabel));
        colRow.append(th);
      }

      const visibleRows = mat.rows.filter((r) => {
        if (uiState.rowFilter === 'incomplete') {
          return r.cells.some((c) => c.state === 'partial' || c.state === 'running' || c.state === 'queued' || c.state === 'blocked');
        }
        if (uiState.rowFilter === 'unplanned') {
          return r.cells.some((c) => c.state === 'unplanned');
        }
        return true;
      });

      const tbody = table.createTBody();
      let prevSuite = '';

      if (!uiState.selectedRef && visibleRows.length > 0) {
        const prefRow = visibleRows.find((rw) => rw.scenario === '2s3z') ?? visibleRows.find((rw) => rw.scenario === '3m') ?? visibleRows[0];
        const poolIdx = mat.columns.findIndex((cl, idx) => cl.regime === 'pool-all9' && prefRow.cells[idx]?.state !== 'not_applicable');
        const prefColIdx = poolIdx >= 0 ? poolIdx : prefRow.cells.findIndex((c) => c.state !== 'not_applicable');
        if (prefColIdx >= 0) {
          uiState.selectedRef = { sc: prefRow.scenario, colId: mat.columns[prefColIdx].id, seed: null };
        }
      }

      if (!visibleRows.length) {
        const tr = tbody.insertRow();
        const td = el('td', 'hub-cov-foot-td', '当前筛选条件下无匹配场景行（0 遗漏 / 全部已满计划种子）。');
        td.colSpan = mat.columns.length + 1;
        tr.append(td);
      } else {
        for (const r of visibleRows) {
          if (r.suiteGroup !== prevSuite) {
            prevSuite = r.suiteGroup;
            const sTr = tbody.insertRow();
            sTr.className = 'hub-cov-suite-row';
            const sTh = el('th', '', `▸ ${r.suiteGroup}`);
            sTh.colSpan = mat.columns.length + 1;
            sTr.append(sTh);
          }
          const tr = tbody.insertRow();
          const rTh = el('th', 'hub-cov-row-th');
          rTh.title = `${r.scenario}${r.budgetLabel ? ` (${r.budgetLabel})` : ''}`;
          rTh.append(el('span', '', r.scenario));
          if (r.budgetLabel) rTh.append(el('span', 'hub-cov-row-budget', r.budgetLabel));
          tr.append(rTh);

          r.cells.forEach((cell, cIdx) => {
            const col = mat.columns[cIdx];
            const td = tr.insertCell();
            const card = el('div', 'hub-cov-cell-card');
            card.dataset.state = cell.state;
            card.dataset.cellKey = `${r.scenario}|${col.id}`;
            if (cell.note) card.title = `${r.scenario} × ${col.label} (${col.group})：${cell.note}`;

            const mainBtn = el('button', 'hub-cov-cell-main');
            mainBtn.type = 'button';
            mainBtn.append(el('span', 'hub-cov-badge', cell.badgeText));
            const rawMetric = uiState.displayMode === 'r100'
              ? (cell.r100Text?.replace(/^R100\s+/, '') || cell.metricText)
              : cell.metricText;
            if (rawMetric) mainBtn.append(el('span', 'hub-cov-metric', rawMetric));

            if (cell.state !== 'not_applicable') {
              mainBtn.addEventListener('click', () => {
                uiState.selectedRef = { sc: r.scenario, colId: col.id, seed: null };
                syncSelectionDomAndSpotlight();
              });
            } else {
              mainBtn.disabled = true;
            }
            card.append(mainBtn);

            const seedBtnsMap = new Map<number, HTMLButtonElement>();
            if (cell.seeds?.length) {
              const dotsBox = el('div', 'hub-cov-cell-dots');
              for (const sd of cell.seeds) {
                const dotBtn = el('button', 'hub-cov-dot-btn');
                dotBtn.type = 'button';
                dotBtn.dataset.s = sd.state;
                dotBtn.dataset.seed = String(sd.seed);
                dotBtn.setAttribute('aria-label', `${r.scenario} ${col.label} seed_${sd.seed} (${sd.state})`);
                const wrTip = typeof sd.frozenWr === 'number' ? ` · 冻结 ${sd.frozenWr.toFixed(1)}%` : '';
                const r100Tip = typeof sd.r100Wr === 'number' ? ` · R100 ${sd.r100Wr.toFixed(0)}%` : '';
                const epTip = sd.episodes ? ` · ${sd.episodes.toLocaleString('en-US')} 局` : '';
                dotBtn.title = `seed_${sd.seed} [${sd.state}]${wrTip}${r100Tip}${epTip}（点击在下方聚焦图误差带中突出该种子）`;
                dotBtn.addEventListener('click', (ev) => {
                  ev.stopPropagation();
                  const isSame = uiState.selectedRef?.sc === r.scenario && uiState.selectedRef?.colId === col.id && uiState.selectedRef?.seed === sd.seed;
                  uiState.selectedRef = { sc: r.scenario, colId: col.id, seed: isSame ? null : sd.seed };
                  syncSelectionDomAndSpotlight();
                });
                seedBtnsMap.set(sd.seed, dotBtn);
                dotsBox.append(dotBtn);
              }
              card.append(dotsBox);
            }

            cellDomRegistry.set(`${r.scenario}|${col.id}`, {
              card,
              seedBtns: seedBtnsMap,
              row: r,
              col,
              cell,
            });
            td.append(card);
          });
        }
      }

      const tfoot = table.createTFoot();
      const fTr = tfoot.insertRow();
      fTr.append(el('th', 'hub-cov-row-th', '满编统计'));
      mat.columns.forEach((_col, cIdx) => {
        const plannedInCol = mat.rows.filter((r) => r.cells[cIdx]?.state !== 'not_applicable' && r.cells[cIdx]?.state !== 'unplanned');
        const fullInCol = plannedInCol.filter((r) => r.cells[cIdx]?.state === 'complete');
        const armsDone = plannedInCol.reduce((s, r) => s + (r.cells[cIdx]?.doneSeeds ?? 0), 0);
        const armsPlan = plannedInCol.reduce((s, r) => s + (r.cells[cIdx]?.plannedSeeds ?? 0), 0);
        const fTd = el('td', 'hub-cov-foot-td');
        if (armsPlan > 0) {
          fTd.append(el('span', '', `${fullInCol.length}/${plannedInCol.length}`), el('span', 'hub-cov-foot-sub', `${armsDone}/${armsPlan}`));
        } else {
          fTd.textContent = '—';
        }
        fTr.append(fTd);
      });

      tableWrap.replaceChildren(table);
      syncSelectionDomAndSpotlight();

      if (mat.footnote) {
        footEl.hidden = false;
        footEl.textContent = mat.footnote;
      } else {
        footEl.hidden = true;
      }
    };

    renderMatrix();
    root.append(matTabs, ctrlBar, summaryStrip, matSubEl, tableWrap, spotlight.element, footEl);
    sec.append(head, root);
    return sec;
  }

  private renderOpponentBreakdownBoard(
    board: HubOpponentBreakdownBoardSpec,
    makeLink: (anchor?: string, extra?: Record<string, string>) => string,
  ): HTMLElement {
    const sec = el('section', 'hub-section');
    sec.id = board.id;

    let activeBatch: 'v15' | 'v14' = 'v15';
    let activeRegime: 'pool-all9' | 'fixed-bot' = 'pool-all9';
    let activeCat = 'all';
    let activeMetric: 'all9' | 'algos8' | 'exW1' | 'exW2' = 'all9';
    let coreOnly = true;

    const CORE_METHODS = new Set(['dyim-v3', 'dyim-v3-curr', 'onpolicy-mappo', 'pymarl-qmix']);
    const OPP_SHORT: Record<string, string> = {
      bot: 'Bot', qmix: 'QMIX', vdn: 'VDN', dop: 'DOP', fop: 'FOP',
      qplex: 'QPLEX', coma: 'COMA', iql: 'IQL', qtran: 'QTRAN',
    };
    const bandFor = (v: number): string => (v >= 75 ? 'hi' : v >= 45 ? 'mid' : v >= 15 ? 'lo' : 'zero');

    const filteredRows = () => board.rows.filter((r) => (
      r.batch === activeBatch
      && r.regime === activeRegime
      && (activeCat === 'all' || r.tags.includes(activeCat))
      && (!coreOnly || CORE_METHODS.has(r.method))
    ));

    const head = el('div', 'hub-section-head');
    const tbox = el('div');
    tbox.append(el('h3', '', board.title));
    if (board.subtitle) tbox.append(el('p', 'hub-section-sub', board.subtitle));
    head.append(tbox, buildActionToolbar({
      linkUrl: () => makeLink(board.id),
      downloads: dataChoices(board.id, () => {
        const rs = filteredRows();
        return {
          columns: ['scenario', 'method', 'seeds', ...board.opponents, 'all9', 'algos8', 'exW1', 'exW2', 'worstOpp'],
          rows: rs.map((r) => [
            r.scenario, r.methodLabel, String(r.seedsDone),
            ...board.opponents.map((o) => (typeof r.perOpp[o] === 'number' ? `${r.perOpp[o].toFixed(1)}%` : '—')),
            `${r.all9.toFixed(1)}%`, `${r.algos8.toFixed(1)}%`, `${r.exW1.toFixed(1)}%`, `${r.exW2.toFixed(1)}%`,
            `${r.worstOpp} (${r.worstWr.toFixed(1)}%)`,
          ]),
        };
      }),
    }));

    const ctrlBar = el('div', 'hub-opp-controls');
    const summaryHost = el('div', 'hub-opp-summary-host');
    const detailHost = el('div', 'hub-opp-detail-host');
    const footEl = board.footnote ? el('p', 'hub-footnote', board.footnote) : null;

    const makeGroup = (label: string, items: { id: string; label: string }[], getVal: () => string, setVal: (id: string) => void) => {
      const grp = el('div', 'hub-opp-ctrl-group');
      grp.append(el('span', 'hub-cov-ctrl-label', label));
      const btns: { id: string; btn: HTMLButtonElement }[] = [];
      for (const it of items) {
        const b = el('button', 'hub-paired-filter-btn', it.label);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(getVal() === it.id));
        b.addEventListener('click', () => {
          setVal(it.id);
          for (const x of btns) x.btn.setAttribute('aria-pressed', String(x.id === getVal()));
          renderTables();
        });
        btns.push({ id: it.id, btn: b });
        grp.append(b);
      }
      return grp;
    };

    ctrlBar.append(
      makeGroup('批次：', [
        { id: 'v15', label: 'v15 退火终局' },
        { id: 'v14', label: 'v14 基础预算' },
      ], () => activeBatch, (v) => { activeBatch = v as 'v15' | 'v14'; }),
      makeGroup('训练规制：', [
        { id: 'pool-all9', label: 'pool-all9 (多对手池)' },
        { id: 'fixed-bot', label: 'fixed-bot (零样本迁移)' },
      ], () => activeRegime, (v) => { activeRegime = v as 'pool-all9' | 'fixed-bot'; }),
      makeGroup('聚合口径：', [
        { id: 'all9', label: 'All-9' },
        { id: 'algos8', label: 'Algos-8 (去Bot)' },
        { id: 'exW1', label: 'ExW1 (去最差1)' },
        { id: 'exW2', label: 'ExW2 (去最差2)' },
      ], () => activeMetric, (v) => { activeMetric = v as 'all9' | 'algos8' | 'exW1' | 'exW2'; }),
      makeGroup('算法范围：', [
        { id: 'core', label: '核心对比 (DyIM/MAPPO/QMIX)' },
        { id: 'all', label: '全 8 算法 (含 v16)' },
      ], () => (coreOnly ? 'core' : 'all'), (v) => { coreOnly = v === 'core'; }),
      makeGroup('场景分组：', board.categories.map((c) => ({ id: c.id, label: c.label })), () => activeCat, (v) => { activeCat = v; }),
    );

    const renderTables = () => {
      const rs = filteredRows();
      // 1) Algorithm x 9-Opponent Aggregate Matrix (averaged over scenarios in selected category)
      const methOrder = board.methods.filter((m) => rs.some((r) => r.method === m.id));
      const aggTbl = el('table', 'hub-opp-table hub-opp-agg-table');
      const ah = aggTbl.createTHead().insertRow();
      ah.append(el('th', 'hub-opp-sticky-col', '算法（选定场景组均值）'));
      for (const opp of board.opponents) ah.append(el('th', '', OPP_SHORT[opp] ?? opp));
      ah.append(el('th', 'hub-opp-metric-col', 'All-9'), el('th', 'hub-opp-metric-col', 'RL-8'), el('th', 'hub-opp-metric-col', 'ExW1'), el('th', 'hub-opp-metric-col', 'ExW2'));

      // Compute per-column max among visible methods for winner highlight
      const colMax: Record<string, number> = {};
      const methStats = methOrder.map((m) => {
        const mrs = rs.filter((r) => r.method === m.id);
        const oppMeans: Record<string, number | null> = {};
        for (const opp of board.opponents) {
          const vs = mrs.map((r) => r.perOpp[opp]).filter((v): v is number => typeof v === 'number');
          const mu = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
          oppMeans[opp] = mu;
          if (mu !== null && (colMax[opp] === undefined || mu > colMax[opp])) colMax[opp] = mu;
        }
        const mAll9 = mrs.length ? mrs.reduce((a, b) => a + b.all9, 0) / mrs.length : 0;
        const mRl8 = mrs.length ? mrs.reduce((a, b) => a + b.algos8, 0) / mrs.length : 0;
        const mEx1 = mrs.length ? mrs.reduce((a, b) => a + b.exW1, 0) / mrs.length : 0;
        const mEx2 = mrs.length ? mrs.reduce((a, b) => a + b.exW2, 0) / mrs.length : 0;
        for (const [k, v] of [['all9', mAll9], ['algos8', mRl8], ['exW1', mEx1], ['exW2', mEx2]] as const) {
          if (colMax[k] === undefined || v > colMax[k]) colMax[k] = v;
        }
        return { m, scCount: mrs.length, oppMeans, mAll9, mRl8, mEx1, mEx2 };
      });

      const ab = aggTbl.createTBody();
      for (const st of methStats) {
        const tr = ab.insertRow();
        if (st.m.id === 'dyim-v3') tr.dataset.ours = 'true';
        const nameTd = el('td', 'hub-opp-sticky-col', `${st.m.label} (${st.scCount}图)`);
        tr.append(nameTd);
        for (const opp of board.opponents) {
          const v = st.oppMeans[opp];
          const td = el('td', 'hub-opp-cell', v !== null ? v.toFixed(1) : '—');
          if (v !== null) {
            td.dataset.band = bandFor(v);
            if (colMax[opp] !== undefined && Math.abs(v - colMax[opp]) < 0.06) td.dataset.best = 'true';
          }
          tr.append(td);
        }
        for (const [k, v] of [['all9', st.mAll9], ['algos8', st.mRl8], ['exW1', st.mEx1], ['exW2', st.mEx2]] as const) {
          const td = el('td', 'hub-opp-cell hub-opp-metric-col', v.toFixed(1));
          td.dataset.band = bandFor(v);
          if (activeMetric === k) td.dataset.focusMetric = 'true';
          if (colMax[k] !== undefined && Math.abs(v - colMax[k]) < 0.06) td.dataset.best = 'true';
          tr.append(td);
        }
      }
      const aggHead = el('div', 'hub-opp-subhead');
      aggHead.append(
        el('strong', '', '① 逐对手均值总览（金色描边 = 该对手列最高胜率）'),
        el('span', 'hub-footnote', `当前视图：${activeBatch} · ${activeRegime} · ${board.categories.find((c) => c.id === activeCat)?.label ?? activeCat}`),
      );
      summaryHost.replaceChildren(aggHead, aggTbl);

      // 2) Detailed Scenario x Algorithm Per-Opponent Heat Matrix
      const detTbl = el('table', 'hub-opp-table hub-opp-detail-table');
      const dh = detTbl.createTHead().insertRow();
      dh.append(el('th', 'hub-opp-sticky-col', '场景 / 算法'));
      for (const opp of board.opponents) dh.append(el('th', '', OPP_SHORT[opp] ?? opp));
      dh.append(
        el('th', 'hub-opp-metric-col', activeMetric === 'all9' ? '★ All-9' : 'All-9'),
        el('th', 'hub-opp-metric-col', activeMetric === 'algos8' ? '★ RL-8' : 'RL-8'),
        el('th', 'hub-opp-metric-col', activeMetric === 'exW1' ? '★ ExW1' : activeMetric === 'exW2' ? '★ ExW2' : 'ExW1'),
        el('th', 'hub-opp-worst-col', '短板对手'),
      );
      const db = detTbl.createTBody();
      const scOrder = (board.categories.find((c) => c.id === activeCat)?.scenarios ?? []).filter((sc) => rs.some((r) => r.scenario === sc));
      for (const sc of scOrder) {
        const srs = rs.filter((r) => r.scenario === sc);
        const bestVal = Math.max(...srs.map((r) => r[activeMetric]));
        srs.forEach((r, idx) => {
          const tr = db.insertRow();
          if (idx === 0) tr.dataset.sceneStart = 'true';
          if (r.method === 'dyim-v3') tr.dataset.ours = 'true';
          const lbl = idx === 0 ? `${sc} · ${r.methodLabel}` : `↳ ${r.methodLabel}`;
          const nameTd = el('td', 'hub-opp-sticky-col', lbl);
          nameTd.title = `${sc} / ${r.methodLabel} (${r.seedsDone} 种子)`;
          tr.append(nameTd);
          for (const opp of board.opponents) {
            const v = r.perOpp[opp];
            const td = el('td', 'hub-opp-cell', typeof v === 'number' ? v.toFixed(0) : '—');
            if (typeof v === 'number') {
              td.dataset.band = bandFor(v);
              td.title = `${sc} · ${r.methodLabel} vs ${opp}: ${v.toFixed(1)}%`;
            }
            tr.append(td);
          }
          const tdA9 = el('td', 'hub-opp-cell hub-opp-metric-col', r.all9.toFixed(1));
          tdA9.dataset.band = bandFor(r.all9);
          if (activeMetric === 'all9') {
            tdA9.dataset.focusMetric = 'true';
            if (Math.abs(r.all9 - bestVal) < 0.06) tdA9.dataset.best = 'true';
          }
          const tdR8 = el('td', 'hub-opp-cell hub-opp-metric-col', r.algos8.toFixed(1));
          tdR8.dataset.band = bandFor(r.algos8);
          if (activeMetric === 'algos8') {
            tdR8.dataset.focusMetric = 'true';
            if (Math.abs(r.algos8 - bestVal) < 0.06) tdR8.dataset.best = 'true';
          }
          const exVal = activeMetric === 'exW2' ? r.exW2 : r.exW1;
          const tdEx = el('td', 'hub-opp-cell hub-opp-metric-col', exVal.toFixed(1));
          tdEx.dataset.band = bandFor(exVal);
          if (activeMetric === 'exW1' || activeMetric === 'exW2') {
            tdEx.dataset.focusMetric = 'true';
            if (Math.abs(exVal - bestVal) < 0.06) tdEx.dataset.best = 'true';
          }
          const tdW = el('td', 'hub-opp-worst-col', `${OPP_SHORT[r.worstOpp] ?? r.worstOpp} ${r.worstWr.toFixed(0)}%`);
          tdW.dataset.band = bandFor(r.worstWr);
          tr.append(tdA9, tdR8, tdEx, tdW);
        });
      }
      const detHead = el('div', 'hub-opp-subhead');
      detHead.append(
        el('strong', '', `② 分场景 × 9 对手热力明细（共 ${scOrder.length} 场景 · ${rs.length} 行 · 悬停查看小数精度）`),
        el('span', 'hub-footnote', '色标：绿 ≥75% · 青 45–75% · 琥珀 15–45% · 红 <15%（神族对 Bot 0% 一目了然）'),
      );
      detailHost.replaceChildren(detHead, detTbl);
    };

    renderTables();
    sec.append(head, ctrlBar, summaryHost, detailHost);
    if (footEl) sec.append(footEl);
    return sec;
  }

  private renderSelectedDetail(detailCard: HTMLElement) {
    this.redrawCallbacks = [];
    const found = this.allRecords().find(({ batch, record }) => `${batch.id}/${record.id}` === this.selectedKey);
    if (!found) {
      detailCard.replaceChildren(el('p', 'hub-footnote', '请选择左侧实验批次与记录。'));
      return;
    }
    const { batch, record } = found;
    const registerRedraw = (fn: () => void) => this.redrawCallbacks.push(fn);
    const makeLink = (anchor = '', extra?: Record<string, string>) => {
      const u = new URL(location.href);
      u.searchParams.set('batch', batch.id);
      u.searchParams.set('version', record.id);
      if (extra) for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
      u.hash = anchor;
      return u.href;
    };

    const children: HTMLElement[] = [];

    // Header
    const header = el('header', 'hub-detail-header');
    const titleWrap = el('div');
    const titleRow = el('div', 'hub-detail-title-row');
    titleRow.append(el('span', 'hub-batch-code', record.recordNumber), el('h2', '', record.title));
    titleWrap.append(titleRow);
    if (record.description) titleWrap.append(el('p', 'hub-detail-desc', record.description));
    titleWrap.append(el('p', 'hub-detail-meta', `${batch.code} · ${batch.title} · ${fmtDate(record.publishedAt ?? record.createdAt)}`));
    const acts = el('div', 'hub-detail-actions');
    const phase = el('span', 'hub-phase-dot', PHASE_LABELS[record.phase] ?? record.phase);
    phase.dataset.phase = record.phase;
    acts.append(phase, buildActionToolbar({ linkUrl: () => makeLink('release'), copyLabel: '复制模块链接' }));
    header.append(titleWrap, acts);
    children.push(header);

    if (record.headline) children.push(el('p', 'hub-headline', record.headline));

    if (record.kpis?.length) {
      const kgrid = el('div', 'hub-record-kpis');
      for (const k of record.kpis) {
        const tile = el('div', 'hub-kpi');
        if (k.tone) tile.dataset.tone = k.tone;
        tile.append(el('span', 'hub-kpi-label', k.label), el('strong', 'hub-kpi-value', k.value));
        if (k.caption) tile.append(el('span', 'hub-kpi-caption', k.caption));
        kgrid.append(tile);
      }
      children.push(kgrid);
    }

    if (record.config?.length) {
      const dl = el('dl', 'hub-config-strip');
      for (const item of record.config) {
        const d = el('div');
        d.append(el('dt', '', item.label), el('dd', '', item.value));
        dl.append(d);
      }
      children.push(dl);
    }

    if (record.progressText) children.push(el('p', 'hub-footnote', `进度核验：${record.progressText}`));

    // Live MM charts (v08/v09)
    if (record.liveMM?.scenes.length) {
      children.push(renderLiveMM(record.liveMM, `${batch.id}-${record.id}`, registerRedraw, () => makeLink('release-live')));
    }

    // Synchronized Side-by-Side Scenario Inspector (Curve + Boxplot/Final Eval)
    if (record.pairedComparison?.items.length) {
      children.push(this.renderPairedComparison(record.pairedComparison, registerRedraw, makeLink));
    }

    // Scenario x Algorithm (Regime) Coverage Matrices
    if (record.coverageBoard?.matrices.length) {
      children.push(this.renderCoverageBoard(record.coverageBoard, registerRedraw, makeLink));
    }

    // 9-Opponent Breakdown Board (V2-F7)
    if (record.opponentBreakdownBoard?.rows.length) {
      children.push(this.renderOpponentBreakdownBoard(record.opponentBreakdownBoard, makeLink));
    }

    // Boxplots
    for (const bp of record.boxplots ?? []) {
      children.push(renderBoxplot(bp, registerRedraw, () => makeLink(bp.id)));
    }

    // Line charts
    for (const lc of record.lineCharts ?? []) {
      children.push(renderLineChart(lc, registerRedraw, () => makeLink(lc.id)));
    }

    // Heatmaps
    for (const hm of record.heatmaps ?? []) {
      children.push(renderHeatmap(hm, registerRedraw, () => makeLink(hm.id)));
    }

    // Bar charts
    for (const bc of record.barCharts ?? []) {
      children.push(renderBarChart(bc, registerRedraw, () => makeLink(bc.id)));
    }

    // 3D Layers (v02-08)
    if (record.layers3d) {
      children.push(renderLayers3D(record.layers3d, registerRedraw, (extra) => makeLink('release-layers', extra)));
    }

    // Combat cases (v04-01)
    if (record.combatCases) {
      children.push(renderCombatCases(record.combatCases, registerRedraw, () => makeLink('release-cases')));
    }

    // Interactive Multi-Track Branch Roadmap & Route A Report (SC2BA B06)
    if (record.roadmapBoard) {
      children.push(renderRoadmapBoard(
        record.roadmapBoard,
        registerRedraw,
        (b, r) => this.navigateToRecord(b, r),
        () => makeLink('release-roadmap-graph'),
      ));
    }

    // Embedded interactive boards (v00-02 Latent Space / v10-02 & B04-01 & v09-08 multi-view t-SNE)
    if (record.embeddedBoard) {
      const eb = record.embeddedBoard;
      const sec = el('section', 'hub-section');
      sec.id = 'release-interactive';
      const h = el('div', 'hub-section-head');
      const tb = el('div');
      tb.append(el('h3', '', eb.title));
      if (eb.subtitle) tb.append(el('p', 'hub-section-sub', eb.subtitle));
      const toolWrap = el('div', 'hub-toolbar');
      const openA = el('a', 'hub-btn ghost', '新标签打开 ↗');
      const sep = eb.url.includes('?') ? '&' : '?';
      openA.href = `${eb.url}${sep}theme=${currentTheme()}`;
      openA.target = '_blank';
      openA.rel = 'noopener noreferrer';
      toolWrap.append(
        buildActionToolbar({ linkUrl: () => makeLink('release-interactive') }),
        openA,
      );
      h.append(tb, toolWrap);
      const iframe = el('iframe', 'hub-embedded-frame');
      iframe.title = eb.title;
      iframe.allowFullscreen = true;
      iframe.setAttribute('allow', 'fullscreen');
      iframe.style.height = `${eb.height ?? 820}px`;
      iframe.src = `${eb.url}${sep}theme=${currentTheme()}`;
      iframe.addEventListener('load', () => {
        try {
          iframe.contentWindow?.postMessage({ type: 'wnc-panel-theme', theme: currentTheme() }, location.origin);
        } catch {}
      });
      sec.append(h, iframe);
      children.push(sec);
    }

    // Tables
    for (const t of record.tables ?? []) {
      children.push(this.renderTable(t, () => makeLink(t.id)));
    }

    // Release static figure (with multi-format downloads)
    if (record.figure) {
      const fig = record.figure;
      const sec = el('section', 'hub-section');
      sec.id = 'release-chart';
      const h = el('div', 'hub-section-head');
      const tbox = el('div');
      tbox.append(el('h3', '', fig.title));
      if (fig.subtitle) tbox.append(el('p', 'hub-section-sub', fig.subtitle));
      h.append(tbox, buildActionToolbar({
        linkUrl: () => makeLink('release-chart'),
        downloads: fig.downloads.map((d) => ({ label: d.label, href: d.url })),
      }));
      const a = el('a', 'hub-figure-frame');
      a.href = fig.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const img = el('img');
      img.src = fig.url;
      img.alt = fig.alt;
      img.loading = 'lazy';
      a.append(img);
      sec.append(h, a);
      children.push(sec);
    }

    // Extra static figures (strictly fair per-group comparison charts matching #release-chart style)
    for (const fig of record.extraFigures ?? []) {
      const sec = el('section', 'hub-section');
      sec.id = fig.id;
      const h = el('div', 'hub-section-head');
      const tbox = el('div');
      tbox.append(el('h3', '', fig.title));
      if (fig.subtitle) tbox.append(el('p', 'hub-section-sub', fig.subtitle));
      h.append(tbox, buildActionToolbar({
        linkUrl: () => makeLink(fig.id),
        downloads: fig.downloads.map((d) => ({ label: d.label, href: d.url })),
      }));
      const a = el('a', 'hub-figure-frame');
      a.href = fig.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const img = el('img');
      img.src = fig.url;
      img.alt = fig.alt;
      img.loading = 'lazy';
      a.append(img);
      sec.append(h, a);
      children.push(sec);
    }

    // Notes
    if (record.notes?.length) {
      const det = el('details', 'hub-details');
      det.open = true;
      det.append(el('summary', '', record.notesTitle ?? '指标口径与实验说明'));
      const ul = el('ul');
      for (const n of record.notes) ul.append(el('li', '', n));
      det.append(ul);
      children.push(det);
    }

    // Sources & Artifacts & Raw Paths
    const extraLinks: HTMLElement[] = [];
    for (const s of record.sources ?? []) {
      const a = el('a', 'hub-chip', s.label);
      if (s.external) {
        a.href = s.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      } else {
        a.href = s.href;
        try {
          const u = new URL(s.href, location.href);
          const b = u.searchParams.get('batch');
          const v = u.searchParams.get('version');
          if (b && v && u.pathname === location.pathname) {
            a.addEventListener('click', (ev) => {
              ev.preventDefault();
              this.navigateToRecord(b, v);
            });
          }
        } catch {}
      }
      extraLinks.push(a);
    }
    for (const art of record.artifacts) {
      if (art.id === 'figure' || art.id.startsWith('figure-')) continue;
      if (art.id === 'future-plan') {
        const b = el('button', 'hub-chip', '查看关联研究计划树 →');
        b.type = 'button';
        b.addEventListener('click', () => this.switchTab('plans'));
        extraLinks.push(b);
        continue;
      }
      const a = el('a', 'hub-chip', `${art.label} ↓`);
      a.href = art.downloadUrl ?? art.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      extraLinks.push(a);
    }
    if (extraLinks.length) {
      const sec = el('section', 'hub-section');
      sec.id = 'release-artifacts';
      const h = el('div', 'hub-section-head');
      h.append(el('h3', '', '原始数据、图表与相关文献下载'), buildActionToolbar({ linkUrl: () => makeLink('release-artifacts') }));
      const chips = el('div', 'hub-artifact-chips');
      chips.append(...extraLinks);
      sec.append(h, chips);
      children.push(sec);
    }

    if (record.rawPaths?.length) {
      const det = el('details', 'hub-details');
      det.id = 'release-raw-paths';
      det.append(el('summary', '', '本地原始数据留存路径'));
      const ul = el('ul');
      for (const rp of record.rawPaths) {
        const li = el('li');
        li.append(el('strong', '', `${rp.label}：`), el('code', '', rp.path));
        ul.append(li);
      }
      det.append(ul);
      children.push(det);
    }

    detailCard.replaceChildren(...children);
    const hashId = location.hash.replace(/^#/, '');
    if (hashId && hashId !== 'plans' && hashId !== 'raw') {
      requestAnimationFrame(() => {
        const target = detailCard.querySelector<HTMLElement>(`#${CSS.escape(hashId)}`);
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  private switchTab(tab: 'timeline' | 'plans' | 'raw') {
    this.activeTab = tab;
    for (const [k, b] of this.tabButtons) b.setAttribute('aria-selected', String(k === tab));
    this.renderMain();
  }

  private navigateToRecord(batchId: string, recordId: string) {
    this.selectedKey = `${batchId}/${recordId}`;
    this.collapsedBatches.delete(batchId);
    this.switchTab('timeline');
  }

  private renderPlansView(): HTMLElement {
    const wrap = el('section', 'hub-card hub-detail');
    if (!this.payload?.plans.length) {
      wrap.append(el('p', 'hub-footnote', '当前项目暂无已登记的未来研究计划树。'));
      return wrap;
    }
    for (const plan of this.payload.plans) {
      const sec = el('section', 'hub-section');
      sec.style.borderTop = '0';
      sec.style.paddingTop = '0';
      const h = el('div', 'hub-section-head');
      const tb = el('div');
      tb.append(el('h3', '', plan.title), el('p', 'hub-section-sub', plan.subtitle));
      const tools = el('div', 'hub-toolbar');
      if (plan.batchId && plan.recordId) {
        const jump = el('button', 'hub-btn primary', '打开关联实验批次 →');
        jump.type = 'button';
        jump.addEventListener('click', () => this.navigateToRecord(plan.batchId!, plan.recordId!));
        tools.append(jump);
      }
      if (plan.documentUrl) {
        const dl = el('a', 'hub-btn ghost', '下载计划文档 ↓');
        dl.href = plan.documentUrl;
        dl.download = '';
        tools.append(dl);
      }
      h.append(tb, tools);
      sec.append(h, renderResearchTree(plan.tree, (b, r) => this.navigateToRecord(b, r)));
      if (plan.trackerTable) sec.append(this.renderTable(plan.trackerTable, () => location.href));
      wrap.append(sec);
    }
    return wrap;
  }

  private renderRawSourcesView(): HTMLElement {
    const wrap = el('section', 'hub-card hub-detail');
    wrap.append(
      el('h2', '', '本地原始实验数据与会话溯源'),
      el('p', 'hub-detail-desc', `所有原始训练轨迹、模型权重、高分辨率图稿与逐局审计日志均完整留存于本机原项目路径，白夜城仅以只读方式实时汇总展示。关联 Codex 会话：${this.payload?.codexThreadTitle} (${this.payload?.codexThreadId})。`),
    );
    const list = el('div', 'hub-raw-list');
    for (const src of this.payload?.rawSources ?? []) {
      const card = el('div', 'hub-raw-item');
      const top = el('div', 'hub-section-head');
      top.append(el('strong', '', src.label), el('span', 'hub-phase-dot', src.exists ? '本地已就绪' : '路径未找到'));
      if (src.exists) (top.lastElementChild as HTMLElement).dataset.phase = 'complete';
      card.append(top, el('code', '', src.path), el('p', 'hub-footnote', src.description));
      list.append(card);
    }
    wrap.append(list);
    return wrap;
  }
}

if (!customElements.get('experiment-hub')) customElements.define('experiment-hub', ExperimentHubApp);
