import type { HubBatch, HubPairedComparisonSpec, HubProjectPayload, HubRecord, HubSection, HubTable } from '../../data/experiment-hub-types';
import { renderBarChart, renderBoxplot, renderHeatmap, renderLineChart, renderLiveMM } from './charts';
import { buildActionToolbar, copyText, dataChoices, el } from './exports';
import { renderCombatCases, renderLayers3D, renderResearchTree } from './interactive';
import { renderRoadmapBoard } from './roadmap-board';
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
    const tabs = el('div', 'hub-paired-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', '同步场景实例切换');
    const summaryEl = el('p', 'hub-paired-summary');
    const grid = el('div', 'hub-paired-grid');

    let activeIdx = 0;
    let activeRedraws: (() => void)[] = [];
    registerRedraw(() => {
      for (const fn of activeRedraws) fn();
    });

    const pillButtons: HTMLButtonElement[] = [];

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

    const urlScene = new URLSearchParams(location.search).get('scene');
    if (urlScene) {
      const matched = spec.items.findIndex((it) => it.id === urlScene);
      if (matched >= 0) activeIdx = matched;
    }

    spec.items.forEach((item, idx) => {
      const btn = el('button', 'hub-paired-pill');
      btn.type = 'button';
      btn.dataset.pairedScene = item.id;
      btn.setAttribute('aria-pressed', String(idx === activeIdx));
      btn.append(el('span', '', item.label));
      if (item.badge) btn.append(el('span', 'hub-paired-badge', item.badge));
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
      h.append(el('h3', '', fig.title), buildActionToolbar({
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
