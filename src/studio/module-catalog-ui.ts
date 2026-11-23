import '../styles/module-catalog.css';
import { constructionLabels } from '../data/interiors';
import { formatReportTime, reportFormats, reportScopes,
  type ModuleCatalog, type ModuleReport, type RegisteredRoute, type ReportFormat } from '../data/module-catalog';
import { element } from '../scripts/render-record';
import { codexRecency } from '../data/codex-recency';

const endpoint = '/studio/modules.json';
const selectionKey = 'wnight-report-modules';

export function mountModuleCatalog(view: HTMLElement) {
  const lifetime = new AbortController();
  const controls = element('div', 'module-catalog');
  controls.innerHTML = `
    <form class="module-report-controls" aria-label="Report export">
      <label>Reporting period<select data-report-period required></select></label>
      <label>Format<select data-report-format>
        <option value="tex">TeX</option><option value="pdf">PDF</option><option value="png">PNG</option>
      </select></label>
      <button type="submit" data-report-download disabled>Export report</button>
      <span class="module-selection" data-report-count aria-live="polite">0 selected</span>
    </form>
    <div class="module-filters">
      <label>Find a route <input type="search" data-route-filter placeholder="Title or route" /></label>
      <label class="module-check"><input type="checkbox" data-exportable-only /> Batch exports only</label>
      <button type="button" data-route-refresh>Refresh</button>
      <button type="button" data-route-expand>Expand all</button>
    </div>
    <p class="module-status" role="status">Reading registered routes…</p>
    <div class="module-table-wrap">
      <table class="module-table">
        <thead><tr><th scope="col">Include</th><th scope="col">Module &amp; route</th><th scope="col">Last update · UTC+8</th><th scope="col">Export</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>`;
  view.append(controls);
  const find = <T extends HTMLElement>(selector: string) => controls.querySelector<T>(selector)!;
  const form = find<HTMLFormElement>('.module-report-controls');
  const period = find<HTMLSelectElement>('[data-report-period]');
  const format = find<HTMLSelectElement>('[data-report-format]');
  const download = find<HTMLButtonElement>('[data-report-download]');
  const count = find('[data-report-count]');
  const search = find<HTMLInputElement>('[data-route-filter]');
  const only = find<HTMLInputElement>('[data-exportable-only]');
  const refresh = find<HTMLButtonElement>('[data-route-refresh]');
  const expand = find<HTMLButtonElement>('[data-route-expand]');
  const status = find('.module-status');
  const rows = find<HTMLTableSectionElement>('tbody');
  const open = new Set<string>();
  const selected = new Set<string>();
  const animating = new Set<Animation>();
  let routes: RegisteredRoute[] = [];
  let initialized = false, exporting = false;

  try {
    const saved: unknown = JSON.parse(localStorage.getItem(selectionKey) ?? '[]');
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') selected.add(id);
    const savedType = localStorage.getItem(selectionKey + '-format');
    if (reportFormats.some((type) => type === savedType)) format.value = savedType!;
  } catch {}

  function updateSelection() {
    count.textContent = selected.size + ' selected';
    download.disabled = exporting || !selected.size || !period.value;
  }

  function say(text: string, error = false) {
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  }

  function toggleRoute(route: RegisteredRoute) {
    if (open.has(route.id)) open.delete(route.id);
    else open.add(route.id);
    render(true);
    rows.querySelector<HTMLButtonElement>('tr[data-route="' + CSS.escape(route.id) + '"] [data-route-toggle]')?.focus({ preventScroll: true });
  }

  function replaceRows(table: DocumentFragment, animate: boolean) {
    for (const animation of animating) animation.cancel();
    animating.clear();
    if (!animate || document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rows.replaceChildren(table);
      return;
    }
    const old = new Map([...rows.querySelectorAll<HTMLTableRowElement>('tr[data-route]:not([data-collapsing])')]
      .map((row) => [row.dataset.route!, row]));
    const next = new Map([...table.querySelectorAll<HTMLTableRowElement>('tr[data-route]')].map((row) => [row.dataset.route!, row]));
    const display: HTMLTableRowElement[] = [], changes: { row: HTMLTableRowElement; opening: boolean }[] = [];
    for (const { id } of routes) {
      const before = old.get(id), after = next.get(id);
      const row = after ?? before;
      if (!row) continue;
      display.push(row);
      if (before && after) continue;
      if (!after) { row.dataset.collapsing = ''; row.inert = true; }
      changes.push({ row, opening: !!after });
    }
    if (!next.size) { rows.replaceChildren(table); return; }
    rows.replaceChildren(...display);
    const measured = changes.map(({ row, opening }) => ({ row, opening, cells: [...row.querySelectorAll<HTMLElement>('.module-cell')]
      .map((cell) => ({ cell, height: cell.getBoundingClientRect().height + 'px' })) }));
    for (const { row, opening, cells } of measured) {
      const runs = cells.map(({ cell, height }) => {
        const expanded = { height, opacity: 1 }, collapsed = { height: '0px', opacity: 0 };
        const animation = cell.animate(opening ? [collapsed, expanded] : [expanded, collapsed], {
          duration: 220, easing: 'cubic-bezier(.22,.7,.25,1)', fill: 'both',
        });
        animating.add(animation);
        return animation;
      });
      void Promise.allSettled(runs.map(({ finished }) => finished)).then(() => {
        if (!opening) row.remove();
        for (const animation of runs) { animation.cancel(); animating.delete(animation); }
      });
    }
  }

  function render(animate = false) {
    const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const filtered = words.length > 0 || only.checked;
    const byId = new Map(routes.map((route) => [route.id, route]));
    const parents = new Set(routes.flatMap(({ parent }) => parent ? [parent] : []));
    const include = new Set<string>();
    for (const route of routes) {
      const scope = route.report ? reportScopes[route.report] : '';
      const content = [route.title, route.href, route.kind, route.access, scope, route.relayScope].join(' ').toLowerCase();
      if ((only.checked && !route.report) || !words.every((word) => content.includes(word))) continue;
      if (only.checked) {
        include.add(route.id);
        continue;
      }
      for (let ancestor: RegisteredRoute | undefined = route; ancestor; ancestor = byId.get(ancestor.parent ?? '')) include.add(ancestor.id);
    }
    const shown = new Set<string>();
    const depths = new Map<string, number>();
    const table = document.createDocumentFragment();
    for (const route of routes) {
      if (!include.has(route.id)) continue;
      if (!only.checked && route.parent && (!shown.has(route.parent) || !filtered && !open.has(route.parent))) continue;
      const depth = !only.checked && route.parent ? (depths.get(route.parent) ?? 0) + 1 : 0;
      depths.set(route.id, depth);
      shown.add(route.id);
      const row = element('tr');
      row.dataset.route = route.id;
      if (route.kind === 'District') row.dataset.group = '';
      const choice = element('td', 'module-pick');
      const label = element('td', 'module-route');
      label.style.setProperty('--module-depth', String(depth));
      const main = element('div', 'module-route-main');
      if (parents.has(route.id) && !filtered) {
        const expanded = open.has(route.id);
        const toggle = element('button', 'module-route-toggle', expanded ? '−' : '+');
        toggle.type = 'button';
        toggle.dataset.routeToggle = '';
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', (expanded ? 'Collapse ' : 'Expand ') + route.title);
        toggle.addEventListener('click', () => toggleRoute(route));
        main.append(toggle);
      }
      const link = element('a', 'module-route-link', route.title);
      link.href = route.href;
      main.append(link);
      label.append(main, element('span', 'module-route-address', route.href));
      const metadata = [route.kind, route.access, route.stage && route.stage !== 'complete' ? constructionLabels[route.stage] : null].filter(Boolean);
      label.append(element('small', 'module-route-kind', metadata.join(' · ')));
      const update = element('td', 'module-update');
      if (route.updated) {
        const time = element('time', '', formatReportTime(route.updated.at));
        time.dateTime = new Date(route.updated.at).toISOString();
        const recency = codexRecency(route.updated.at, Date.now());
        time.style.backgroundColor = recency.color;
        time.title = recency.label + ' · ' + route.updated.label;
        update.append(time, element('small', '', route.updated.label));
      } else {
        const unknown = element('span', 'module-muted', '—');
        unknown.title = 'No recorded update time';
        update.append(unknown);
      }
      const exports = element('td', 'module-capability');
      if (route.report) {
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selected.has(route.id);
        checkbox.setAttribute('aria-label', 'Include ' + route.title);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selected.add(route.id);
          else selected.delete(route.id);
          try { localStorage.setItem(selectionKey, JSON.stringify([...selected])); } catch {}
          updateSelection();
        });
        choice.append(checkbox);
        exports.append(element('strong', '', 'TeX / PDF / PNG'), element('small', '', reportScopes[route.report]));
      } else {
        choice.textContent = '—';
        if (!route.nativeFormats && !route.relayScope) exports.append(element('span', 'module-muted', 'Unavailable'));
      }
      if (route.nativeFormats) exports.append(element('small', '', 'In module · ' + route.nativeFormats.map((item) => item.toUpperCase()).join(' / ')));
      if (route.relayScope) exports.append(element('small', '', 'Resource tray · ' + route.relayScope));
      for (const cell of [choice, label, update, exports]) {
        const content = element('div', 'module-cell');
        content.append(...cell.childNodes);
        cell.append(content);
      }
      row.append(choice, label, update, exports);
      table.append(row);
    }
    if (!shown.size && initialized) {
      const row = element('tr'), cell = element('td', 'module-muted', 'No routes match the filters.');
      cell.colSpan = 4;
      row.append(cell);
      table.append(row);
    }
    replaceRows(table, animate);
    expand.disabled = filtered || !parents.size;
    expand.textContent = parents.size && [...parents].every((id) => open.has(id)) ? 'Collapse all' : 'Expand all';
  }

  async function readCatalogue() {
    refresh.disabled = true;
    say('Reading registered routes…');
    try {
      const response = await fetch(endpoint, { signal: lifetime.signal });
      if (!response.ok) throw new Error('The route catalogue could not be loaded. Try Refresh.');
      const data = await response.json() as ModuleCatalog;
      routes = data.routes;
      const allowed = new Set(routes.filter(({ report }) => report).map(({ id }) => id));
      for (const id of selected) if (!allowed.has(id)) selected.delete(id);
      if (!initialized) for (const route of routes) if (route.kind === 'District') open.add(route.id);
      const saved = period.value;
      period.replaceChildren(...data.periods.map(({ id, from, to }, index) =>
        new Option((index === 0 ? 'Current · ' : '') + from + ' – ' + to, String(id))));
      if (data.periods.some(({ id }) => String(id) === saved)) period.value = saved;
      initialized = true;
      render();
      updateSelection();
      say(routes.length + ' registered routes · ' + allowed.size + ' available for batch export');
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
    } finally { refresh.disabled = false; }
  }

  search.addEventListener('input', () => render());
  only.addEventListener('change', () => render());
  refresh.addEventListener('click', () => void readCatalogue());
  expand.addEventListener('click', () => {
    const collapse = expand.textContent === 'Collapse all';
    open.clear();
    if (!collapse) for (const { parent } of routes) if (parent) open.add(parent);
    render(true);
  });
  format.addEventListener('change', () => {
    try { localStorage.setItem(selectionKey + '-format', format.value); } catch {}
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selected.size || !period.value || exporting || lifetime.signal.aborted) return;
    exporting = true;
    updateSelection();
    const output = format.value as ReportFormat;
    say('Preparing the selected modules…');
    try {
      const response = await fetch(endpoint, { method: 'POST', signal: lifetime.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modules: [...selected], period: Number(period.value) }) });
      const data = await response.json() as ModuleReport & { error?: string };
      if (!response.ok) throw new Error(data.error ?? 'The report could not be prepared.');
      const { downloadModuleReport } = await import('./module-report-export');
      await downloadModuleReport(data, output, lifetime.signal);
      if (!lifetime.signal.aborted) say('Downloaded ' + data.sections.length + ' modules as ' + output.toUpperCase() + '.');
    } catch (error) {
      if (!lifetime.signal.aborted) say((error as Error).message, true);
    } finally {
      exporting = false;
      updateSelection();
    }
  });

  updateSelection();
  void readCatalogue();
  return () => { lifetime.abort(); for (const animation of animating) animation.cancel(); };
}
