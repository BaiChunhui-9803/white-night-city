import '../styles/roadmaps.css';
import { roadmapPrompts, researchComparison, summaryChat } from '../data/roadmap-guide';
import { defaultRoadmapGrid, defaultRoadmapNodeSize, locateRoadmapNode, roadmapArrowStyles, roadmapCanvasLimit, roadmapGridSize,
  roadmapId, roadmapKindGroups, roadmapKinds, roadmapNodeColors, roadmapNodeTitle, roadmapTitle, type RoadmapAnchor, type RoadmapArrowStyle,
  type RoadmapDiagram, type RoadmapDocument, type RoadmapEdge, type RoadmapImage, type RoadmapKind, type RoadmapNode,
  type RoadmapRecord, type RoadmapRevision, type RoadmapSummary } from '../data/roadmaps';
import { alignRoadmapNodes, decodeRoadmapNode, duplicateRoadmapNode, encodeRoadmapNode, resizeRoadmapNode, roadmapGridValue, roadmapNodeSize, roadmapResizeMinimum,
  validateRoadmapDiagram } from '../data/roadmap-diagram';
import { setPageQuery } from '../scripts/copy-link';
import { element } from '../scripts/render-record';
import { roadmapCanvas } from './roadmap-canvas';
import type { RoadmapExportFormat } from './roadmap-export';
import { readRoadmapFonts, setupRoadmapFonts } from './roadmap-fonts';
import { setupRoadmapFullscreen } from './roadmap-fullscreen';
import { roadmapNodeEditor } from './roadmap-node-editor';
import { roadmapResourceEditor } from './roadmap-resource-ui';
import { roadmapScene, sceneHash } from '../data/interiors';
import { relayButton } from './relay-control';
import { mountRoadmapThemePreview, readExportTheme } from './roadmap-theme-preview';

const endpoint = '/studio/roadmaps.json';
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const draftKey = (id: string) => 'wnc-roadmap-draft:' + id;
const uuid = () => crypto.randomUUID();
class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
type Draft = { record: RoadmapRecord; edits: number; saved: number; conflict: boolean; mirror?: string; saving?: Promise<void>; error?: string;
  undo: string[]; checkpoint: string; merge?: { key: string; at: number } };

function guide() {
  const box = element('details', 'roadmap-guide');
  const comparison = element('div', 'roadmap-table');
  comparison.lang = 'zh-CN';
  const table = element('table');
  const head = table.createTHead().insertRow();
  head.append(...researchComparison.columns.map((label) => { const th = element('th', '', label); th.scope = 'col'; return th; }));
  const body = table.createTBody();
  for (const values of researchComparison.rows) {
    const row = body.insertRow();
    const heading = element('th', '', values[0]); heading.scope = 'row'; row.append(heading);
    row.append(...values.slice(1).map((value) => element('td', '', value)));
  }
  const source = element('a', 'text-link', '更新两周小结LaTeX表格 ↗');
  source.href = 'codex://threads/' + summaryChat;
  comparison.append(table);
  box.append(element('summary', '', '填写要点与概念对照'), comparison,
    element('p', 'roadmap-quiet', '可参考两周小结中的交叉连线：难点 1、2 → 科学问题 1，难点 2、3 → 科学问题 2。在线上补充关联依据。'), source);
  return box;
}

function action(label: string, click: () => void) {
  const button = element('button', '', label);
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

export function mountRoadmaps(room: HTMLElement) {
  const lifetime = new AbortController();
  const panel = element('div', 'roadmap-panel');
  panel.innerHTML = `<aside class="roadmap-library">
    <header><h3>Roadmaps</h3><button type="button" data-new>New roadmap</button></header>
    <input type="search" aria-label="Search roadmaps" placeholder="Search roadmaps" />
    <div class="roadmap-filters"><select data-categories aria-label="Filter by category"></select><select data-tags aria-label="Filter by tag"></select></div>
    <nav aria-label="Saved roadmaps"></nav>
  </aside><section class="roadmap-editor">
    <p class="roadmap-status" role="status">Reading saved roadmaps…</p>
    <div class="roadmap-save-actions" hidden><button type="button" data-retry>Retry saving</button><button type="button" data-copy>Save draft as a copy</button></div>
    <p class="roadmap-empty-editor" hidden>Select a roadmap or start a new one.</p>
    <div data-workbench hidden>
      <header class="roadmap-fields">
        <label>Roadmap title<input name="title" maxlength="140" placeholder="Untitled roadmap" /></label>
        <label>Category<input name="category" maxlength="60" list="roadmap-categories" placeholder="Paper or project" /></label>
        <datalist id="roadmap-categories"></datalist>
        <label>Tags<input name="tags" maxlength="1024" placeholder="Separate tags with commas" /></label>
      </header>
      <div class="roadmap-actions roadmap-document-actions">
        <button type="button" data-duplicate>Duplicate roadmap</button><button type="button" data-delete>Delete roadmap</button>
      </div>
      <div data-stage-host><section class="roadmap-stage">
      <div class="roadmap-preview" hidden><span></span><button type="button" data-back>Back to draft</button></div>
      <nav class="roadmap-levels" aria-label="Diagram levels"></nav>
      <div class="roadmap-toolbar">
        <select data-node-kind aria-label="New node type"></select><button type="button" data-add>Add node</button>
        <button type="button" data-outline>Writing outline</button>
        <button type="button" data-history>Graph history</button>
      </div>
      <div class="roadmap-workspace">
        <div data-canvas>
          <div class="roadmap-canvas-tools" role="group" aria-label="Canvas tools">
            <button type="button" data-center>Center diagram</button>
            <button type="button" data-zoom-out aria-label="Zoom out" title="Zoom out">−</button>
            <button type="button" data-zoom-in aria-label="Zoom in" title="Zoom in">+</button>
            <button type="button" data-fullscreen-toggle aria-pressed="false">Fullscreen</button>
            <details name="roadmap-canvas-tool"><summary>Export</summary>
              <div class="roadmap-canvas-menu">
                <button type="button" data-export="svg">SVG</button>
                <button type="button" data-export="png">PNG</button>
                <button type="button" data-export="pdf">PDF</button>
              </div>
            </details>
            <details name="roadmap-canvas-tool"><summary class="relay-add" data-relay-add aria-label="Canvas tray options">Tray+</summary>
              <div class="roadmap-canvas-menu roadmap-relay-menu">
                <label>Canvas file<select data-relay-format><option value="svg">SVG</option><option value="png">PNG</option><option value="pdf">PDF</option></select></label>
                <label>Theme<select data-relay-theme></select></label>
                <label class="roadmap-relay-check"><input type="checkbox" data-relay-children /> Attach subdiagrams separately</label>
                <div data-roadmap-relay><button type="button" data-preview-export-theme disabled>Preview</button></div>
              </div>
            </details>
            <details name="roadmap-canvas-tool"><summary>Canvas fonts</summary>
              <div class="roadmap-canvas-menu roadmap-font-menu">
                <label>English<select data-roadmap-latin aria-label="English"><option value="">Site default</option></select></label>
                <label>中文<select data-roadmap-han aria-label="中文"><option value="">Site default</option></select></label>
              </div>
            </details>
            <div class="roadmap-grid-settings" role="group" aria-label="Grid settings">
              <label title="Connections also align with nearby node anchors and line segments."><input type="checkbox" data-grid-snap /> Snap to grid</label>
              <label>Grid size (px)<input type="number" data-grid-size min="${roadmapGridSize.min}" max="${roadmapGridSize.max}" step="1" /></label>
            </div>
          </div>
          <p class="roadmap-canvas-message roadmap-quiet" role="status"></p>
        </div>
        <section class="roadmap-inspector" aria-label="Node inspector">
          <h3 data-inspector-title>Node</h3><p data-no-node class="roadmap-quiet">Select a node or connection. Drag a dot on a node border to connect it.</p>
          <div data-selected-edge hidden></div>
          <fieldset data-node hidden>
            <label>Node type<select name="nodeKind" aria-label="Node type"></select></label>
            <label>Node title<input name="nodeTitle" maxlength="140" placeholder="Untitled node" /></label>
            <div class="roadmap-color"><label for="roadmap-node-color">Accent color</label><input id="roadmap-node-color" type="color" />
              <button type="button" data-reset-color>Use default</button></div>
            <div class="roadmap-node-dimensions">
              <label>Width (px)<input type="number" name="nodeWidth" /></label>
              <label>Height (px)<input type="number" name="nodeHeight" /></label>
            </div>
            <label><span data-node-text-label>Notes</span><textarea name="nodeText" maxlength="8000" rows="5"></textarea></label>
            <div class="roadmap-node-extra" data-node-extra></div>
            <details class="roadmap-prompts"><summary>填写要点</summary><ul lang="zh-CN"></ul></details>
            <button type="button" data-connect title="Select the destination node.">Connect to node</button>
            <div data-links></div>
            <div class="roadmap-actions"><button type="button" data-add-subdiagram>Add subdiagram</button><button type="button" data-open-subdiagram hidden>Open subdiagram</button></div>
            <div class="roadmap-actions"><button type="button" data-node-history>Node history</button><button type="button" data-remove-node>Remove node</button></div>
          </fieldset>
        </section>
      </div>
      </section></div>
      <dialog class="roadmap-fullscreen" aria-label="Fullscreen diagram editor"></dialog>
      <div data-references></div>
    </div>
  </section>
  <dialog class="roadmap-history" aria-labelledby="roadmap-history-title"><header><h3 id="roadmap-history-title">History</h3>
    <button type="button" data-close-history>Close</button></header><p role="status" class="roadmap-quiet"></p><ol></ol>
    <button type="button" data-more-versions hidden>Earlier revisions</button></dialog>
  <dialog class="roadmap-delete" aria-labelledby="roadmap-delete-title">
    <h3 id="roadmap-delete-title">Delete roadmap?</h3>
    <p data-delete-name></p><p role="status" data-delete-status class="roadmap-quiet"></p>
    <div class="roadmap-actions"><button type="button" data-delete-cancel autofocus>Cancel</button><button type="button" data-delete-confirm>Delete roadmap and history</button></div>
  </dialog>`;
  room.append(panel);
  const find = <T extends Element = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const status = find('.roadmap-status'), workbench = find('[data-workbench]'), nav = find('nav');
  const saveActions = find('.roadmap-save-actions'), retry = find<HTMLButtonElement>('[data-retry]'), copy = find<HTMLButtonElement>('[data-copy]');
  const title = find<HTMLInputElement>('[name="title"]'), category = find<HTMLInputElement>('[name="category"]'), tags = find<HTMLInputElement>('[name="tags"]');
  const categoryFilter = find<HTMLSelectElement>('[data-categories]'), tagFilter = find<HTMLSelectElement>('[data-tags]');
  const search = find<HTMLInputElement>('[type="search"]'), create = find<HTMLButtonElement>('[data-new]');
  const duplicate = find<HTMLButtonElement>('[data-duplicate]'), removeRoadmap = find<HTMLButtonElement>('[data-delete]');
  const deleteDialog = find<HTMLDialogElement>('.roadmap-delete'), confirmDelete = find<HTMLButtonElement>('[data-delete-confirm]');
  const kind = find<HTMLSelectElement>('[data-node-kind]'), changeKind = find<HTMLSelectElement>('[name="nodeKind"]');
  const add = find<HTMLButtonElement>('[data-add]'), outline = find<HTMLButtonElement>('[data-outline]'), connect = find<HTMLButtonElement>('[data-connect]');
  const nodeTitle = find<HTMLInputElement>('[name="nodeTitle"]'), nodeText = find<HTMLTextAreaElement>('[name="nodeText"]');
  const nodeColor = find<HTMLInputElement>('#roadmap-node-color'), resetColor = find<HTMLButtonElement>('[data-reset-color]');
  const gridSnap = find<HTMLInputElement>('[data-grid-snap]'), gridSize = find<HTMLInputElement>('[data-grid-size]');
  const sizeInputs = { width: find<HTMLInputElement>('[name="nodeWidth"]'), height: find<HTMLInputElement>('[name="nodeHeight"]') };
  const sizeAxes = ['width', 'height'] as const;
  const history = find<HTMLDialogElement>('.roadmap-history'), more = find<HTMLButtonElement>('[data-more-versions]');
  const stamp = find('.roadmap-preview');
  const options = () => roadmapKindGroups.map(({ label, kinds }) => {
    const group = element('optgroup');
    group.label = label;
    group.append(...kinds.map((value) => new Option(roadmapKinds[value], value)));
    return group;
  });
  kind.append(...options()); changeKind.append(...options());
  let catalogue: RoadmapSummary[] = [];
  let active: Draft | undefined, snapshot: RoadmapRecord | undefined;
  let selected: string | null = null, selectedEdge: string | null = null, source: string | null = null;
  let visibleLevel: string | null = null, editingLevel: string | null = null, levelSignature = '';
  const expanded = new Set<string>();
  let previousView: { visible: string | null; editing: string | null; selected: string | null; edge: string | null; expanded: string[] } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, sequence = 0, busy = false;
  let historyNode: string | null = null, historyOffset: number | null = null, historyLoad = 0;
  const graph = () => snapshot?.document ?? active?.record.document;
  const grid = () => graph()?.grid ?? defaultRoadmapGrid;
  const locate = (id: string | null) => id && graph() ? locateRoadmapNode(graph()!, id) : undefined;
  const level = (id: string | null) => id ? locate(id)?.node.subdiagram : graph();
  const node = () => locate(selected)?.node;
  const connection = () => level(editingLevel)?.edges.find(({ id }) => id === selectedEdge);

  async function api<T>(query: Record<string, string> = {}, body?: object) {
    const payload = body ? JSON.stringify(body) : undefined;
    const response = await fetch(endpoint + '?' + new URLSearchParams(query), payload
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: new TextEncoder().encode(payload).length < 60_000 }
      : { signal: lifetime.signal });
    const data = await response.json();
    if (!response.ok) throw new ApiError(data.error || 'Roadmaps are unavailable.', response.status);
    return data as T;
  }
  function say(value: string) { if (!lifetime.signal.aborted) status.textContent = value; }
  const canvas = roadmapCanvas({ select: chooseNode, selectEdge: chooseConnection, connect: connectPorts, changed: () => {
    mark();
    const current = node();
    if (current) paintDimensions(current);
  }, toggle: toggleSubdiagram, open: openLevel });
  find('[data-canvas]').append(canvas.view);
  const canvasTools = find('.roadmap-canvas-tools');
  const activeCanvas = () => canvas.level(editingLevel) ?? canvas;
  setupRoadmapFullscreen(find('[data-stage-host]'), find('.roadmap-fullscreen'), find('[data-fullscreen-toggle]'), lifetime.signal);
  const exportStatus = find('.roadmap-canvas-message');
  const exportButtons = [...canvasTools.querySelectorAll<HTMLButtonElement>('[data-export]')];
  const hanFace = setupRoadmapFonts(panel, canvas.redraw, lifetime.signal);
  let exporting = false;
  const relayFormat = find<HTMLSelectElement>('[data-relay-format]');
  const relayChildren = find<HTMLInputElement>('[data-relay-children]');
  const relayTheme = find<HTMLSelectElement>('[data-relay-theme]');
  const previewTheme = find<HTMLButtonElement>('[data-preview-export-theme]');
  mountRoadmapThemePreview(panel, relayTheme, previewTheme, () => {
    const diagram = level(editingLevel);
    if (!diagram?.nodes.length) return;
    return { diagram: structuredClone({ nodes: diagram.nodes, edges: diagram.edges }), fonts: readRoadmapFonts(activeCanvas().view) };
  }, lifetime.signal);
  const sendCanvas = relayButton(async () => {
    const record = snapshot ?? active?.record;
    const diagram = level(editingLevel);
    if (!record || !diagram?.nodes.length) throw new Error('Add a node before transferring the canvas.');
    const owner = locate(editingLevel);
    const parts = owner ? [...owner.ancestors, owner.node].map(roadmapNodeTitle) : [];
    const name = [roadmapTitle(record.document.title), ...parts].join(' — ');
    const diagrams: { title: string; diagram: RoadmapDiagram }[] = [];
    function copy(levelTitle: string, graph: RoadmapDiagram) {
      const nodes = graph.nodes.map(({ subdiagram, ...node }) => node);
      diagrams.push({ title: levelTitle, diagram: structuredClone({ nodes, edges: graph.edges }) });
      if (relayChildren.checked) for (const node of graph.nodes) if (node.subdiagram?.nodes.length) {
        copy(levelTitle + ' — ' + roadmapNodeTitle(node), node.subdiagram);
      }
    }
    copy(name, diagram);
    const fonts = readRoadmapFonts(activeCanvas().view);
    const format = relayFormat.value as RoadmapExportFormat, face = hanFace(), theme = readExportTheme(relayTheme);
    const route = '/?roadmap=' + encodeURIComponent(record.id) + sceneHash(roadmapScene);
    const { roadmapRelayCapture } = await import('./roadmap-export');
    return roadmapRelayCapture(diagrams, route, format, fonts, face, theme);
  }, '', 'Add canvas to tray');
  sendCanvas.disabled = true;
  find('[data-roadmap-relay]').append(sendCanvas);
  const openTool = () => canvasTools.querySelector<HTMLDetailsElement>('details[open]');
  document.addEventListener('pointerdown', (event) => {
    const tool = openTool();
    const target = event.target as Element;
    if (tool && !tool.contains(target) && !target.closest?.('.roadmap-theme-preview')) tool.open = false;
  }, { signal: lifetime.signal });
  canvasTools.addEventListener('keydown', (event) => {
    const tool = openTool();
    if (event.key !== 'Escape' || !tool) return;
    tool.open = false;
    tool.querySelector('summary')?.focus();
    event.preventDefault();
    event.stopPropagation();
  });
  find('[data-center]').addEventListener('click', centerDiagram);
  find('[data-zoom-out]').addEventListener('click', () => activeCanvas().zoomBy(1 / 1.25));
  find('[data-zoom-in]').addEventListener('click', () => activeCanvas().zoomBy(1.25));
  for (const button of exportButtons) button.addEventListener('click', () => {
    const tool = button.closest('details')!;
    tool.open = false;
    tool.querySelector('summary')?.focus();
    void exportDiagram(button.dataset.export as RoadmapExportFormat);
  });
  const resources = roadmapResourceEditor(api, (resource) => {
    if (!active || snapshot) return;
    active.record.document.resources.push(resource); mark(); paintGraph();
  }, (id) => {
    if (!active || snapshot) return;
    active.record.document.resources = active.record.document.resources.filter((item) => item.id !== id); mark(); paintGraph();
  });
  find('[data-references]').append(resources.view, guide());
  const paintExtraNodeFields = roadmapNodeEditor(find('[data-node-extra]'), {
    current: node, editable: () => !!active && !snapshot,
    changed: (field) => { mark(field + ':' + selected); paintGraph(); }, upload: uploadNodeImage,
  });

  async function uploadNodeImage(target: RoadmapNode, file: File) {
    const draft = active;
    const body = new FormData();
    body.set('image', file);
    const response = await fetch(endpoint + '?view=image', { method: 'POST', body, signal: lifetime.signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The image could not be saved.');
    if (!draft || active !== draft || snapshot || lifetime.signal.aborted) return;
    const current = locateRoadmapNode(draft.record.document, target.id)?.node;
    if (current?.kind !== 'image') return;
    current.image = data as RoadmapImage;
    mark('image:' + current.id); paintGraph();
  }

  function centerDiagram() {
    canvas.center();
    const owner = locate(editingLevel);
    if (!owner) return;
    for (const { id } of [...owner.ancestors, owner.node]) {
      const nested = canvas.level(id);
      if (nested !== canvas) nested?.center();
    }
  }

  function updateExportButtons() {
    const diagram = level(editingLevel);
    const enabled = diagram?.nodes.length && !exporting;
    for (const button of exportButtons) button.disabled = !enabled;
    sendCanvas.disabled = !enabled;
    previewTheme.disabled = !enabled;
    relayChildren.disabled = !diagram?.nodes.some((node) => !!node.subdiagram);
  }

  async function exportDiagram(format: RoadmapExportFormat) {
    const data = graph(), diagram = level(editingLevel);
    if (!data || !diagram?.nodes.length || exporting) return;
    const owner = locate(editingLevel)?.node;
    const name = [roadmapTitle(data.title), owner && (owner.title.trim() || roadmapKinds[owner.kind])].filter(Boolean).join(' — ');
    const fonts = readRoadmapFonts(activeCanvas().view);
    const face = hanFace();
    const copy = structuredClone({ nodes: diagram.nodes, edges: diagram.edges });
    exportStatus.textContent = '';
    exporting = true;
    updateExportButtons();
    try {
      const { downloadRoadmap } = await import('./roadmap-export');
      await downloadRoadmap(copy, format, name, fonts, face);
    } catch (error) {
      exportStatus.textContent = 'Export failed · ' + (error as Error).message;
    } finally {
      exporting = false;
      updateExportButtons();
    }
  }

  function updateStatus() {
    if (!active || lifetime.signal.aborted) return;
    saveActions.hidden = !active.error;
    retry.hidden = active.conflict;
    copy.hidden = !active.conflict;
    say(active.error || (active.saved < active.edits ? 'Saving draft…' : 'Saved · ' + date.format(active.record.updated)));
  }

  function remember(current: Draft) {
    const value = JSON.stringify({ revision: current.record.revision, document: current.record.document });
    current.mirror = value;
    for (const get of [() => sessionStorage, () => localStorage]) {
      try { get().setItem(draftKey(current.record.id), value); } catch {}
    }
  }

  function forget(current: Draft) {
    for (const get of [() => sessionStorage, () => localStorage]) try {
      const storage = get();
      const key = draftKey(current.record.id);
      if (current.mirror && storage.getItem(key) === current.mirror) storage.removeItem(key);
    } catch {}
  }

  function mark(mergeKey?: string) {
    if (!active || snapshot) return;
    const current = JSON.stringify(active.record.document);
    if (current === active.checkpoint) return;
    const now = Date.now();
    if (!mergeKey || active.merge?.key !== mergeKey || now - active.merge.at > 850) {
      active.undo.push(active.checkpoint);
      while (active.undo.length > 64 || active.undo.reduce((length, entry) => length + entry.length, 0) > 8_000_000) active.undo.shift();
    }
    active.checkpoint = current;
    active.merge = mergeKey ? { key: mergeKey, at: now } : undefined;
    saveDraft(active);
  }

  function saveDraft(current: Draft) {
    current.edits++;
    if (!current.conflict) current.error = undefined;
    remember(current);
    updateStatus();
    clearTimeout(timer);
    timer = setTimeout(() => void flush(current), 500);
  }

  function flush(current?: Draft): Promise<void> {
    if (!current || current.conflict || current.saved === current.edits) return Promise.resolve();
    if (current.saving) return current.saving;
    const edits = current.edits;
    current.saving = (async () => {
      try {
        const next = await api<RoadmapRecord>({}, { action: 'save', ...current.record });
        current.record.revision = next.revision;
        current.record.updated = next.updated;
        current.saved = edits;
        current.error = undefined;
        if (current.saved === current.edits) forget(current);
        else remember(current);
        if (!lifetime.signal.aborted) { updateCatalogue(next); drawLibrary(); }
      } catch (error) {
        current.conflict = error instanceof ApiError && error.status === 409;
        current.error = (error as Error).message;
      } finally { current.saving = undefined; if (active === current) updateStatus(); }
      if (!current.error && current.edits > current.saved) await flush(current);
    })();
    return current.saving;
  }

  function updateCatalogue(record: RoadmapRecord) {
    const { id, revision, updated, document: { title, category, tags } } = record;
    catalogue = [{ id, revision, updated, title, category, tags }, ...catalogue.filter((entry) => entry.id !== id)];
  }

  function filterOptions(input: HTMLSelectElement, label: string, values: string[]) {
    const previous = input.value;
    input.replaceChildren(new Option(label, ''), ...values.map((value) => new Option(value, value)));
    if (values.includes(previous)) input.value = previous;
  }

  function drawLibrary() {
    const categories = [...new Set(catalogue.map(({ category }) => category).filter(Boolean))].sort();
    const labels = [...new Set(catalogue.flatMap(({ tags }) => tags))].sort();
    filterOptions(categoryFilter, 'All categories', categories);
    filterOptions(tagFilter, 'All tags', labels);
    find('datalist').replaceChildren(...categories.map((value) => new Option(value)));
    const query = search.value.trim().toLowerCase();
    const filtered = catalogue.filter((item) => (!categoryFilter.value || item.category === categoryFilter.value)
      && (!tagFilter.value || item.tags.includes(tagFilter.value)) && [item.title, item.category, ...item.tags].join(' ').toLowerCase().includes(query));
    nav.replaceChildren(...filtered.map((item) => {
      const button = action('', () => { if (!busy && active?.record.id !== item.id) void open(item.id); });
      button.setAttribute('aria-pressed', String(active?.record.id === item.id));
      button.append(element('strong', '', roadmapTitle(item.title)));
      const label = [item.category, ...item.tags].filter(Boolean).join(' · ');
      if (label) button.append(element('small', '', label));
      return button;
    }));
    if (!filtered.length) nav.append(element('p', 'roadmap-quiet', catalogue.length ? 'No roadmaps match.' : 'No roadmaps yet.'));
  }

  function restored(record: RoadmapRecord): Draft {
    const current: Draft = { record, edits: 0, saved: 0, conflict: false, undo: [], checkpoint: '' };
    for (const get of [() => sessionStorage, () => localStorage]) try {
      const encoded = get().getItem(draftKey(record.id));
      if (!encoded) continue;
      const draft = JSON.parse(encoded) as { revision: number; document: RoadmapDocument };
      if (!Number.isInteger(draft.revision) || !Array.isArray(draft.document?.nodes)) continue;
      current.mirror = encoded;
      if (JSON.stringify(draft.document) === JSON.stringify(record.document)) { forget(current); continue; }
      current.edits = 1;
      current.conflict = draft.revision !== record.revision;
      current.record = { ...record, revision: draft.revision, document: draft.document };
      if (current.conflict) current.error = 'The saved roadmap changed. This browser still has your draft.';
      break;
    } catch {}
    current.checkpoint = JSON.stringify(current.record.document);
    return current;
  }

  function setActive(record: RoadmapRecord) {
    active = restored(record);
    snapshot = undefined; selected = null; selectedEdge = null; source = null;
    visibleLevel = null; editingLevel = null; expanded.clear(); previousView = undefined;
    exportStatus.textContent = '';
    setPageQuery({ roadmap: record.id });
    drawLibrary(); paint(true); canvas.center(); updateStatus();
    if (active.edits && !active.conflict) void flush(active);
  }

  async function open(id: string) {
    const ticket = ++sequence;
    clearTimeout(timer);
    say('Reading roadmap…');
    try {
      await flush(active);
      const record = await api<RoadmapRecord>({ view: 'graph', id });
      if (ticket === sequence && !lifetime.signal.aborted) setActive(record);
    } catch (error) { if (ticket === sequence) say((error as Error).message); }
  }

  function setBusy(value: boolean) {
    busy = value;
    create.disabled = value;
    duplicate.disabled = removeRoadmap.disabled = value || !active || !!snapshot;
    confirmDelete.disabled = value;
  }

  async function newRoadmap(mode: 'empty' | 'duplicate' | 'recovery' = 'empty') {
    if (busy) return;
    if (mode !== 'empty' && (!active || snapshot)) return;
    setBusy(true);
    const previous = active;
    const ticket = ++sequence;
    clearTimeout(timer);
    try {
      if (mode !== 'recovery') await flush(previous);
      const next = await api<RoadmapRecord>({}, { action: mode === 'empty' ? 'create' : 'duplicate',
        document: mode === 'empty' ? undefined : previous?.record.document });
      if (ticket !== sequence || lifetime.signal.aborted) return;
      if (mode === 'recovery' && previous) forget(previous);
      updateCatalogue(next); setActive(next); title.focus();
    } catch (error) { say((error as Error).message); }
    finally { setBusy(false); }
  }

  async function deleteActiveRoadmap() {
    const previous = active;
    if (!previous || busy || snapshot) return;
    setBusy(true);
    ++sequence;
    clearTimeout(timer);
    const id = previous.record.id;
    try {
      await flush(previous);
      await api({}, { action: 'delete', id, revision: previous.record.revision });
      forget(previous);
      if (lifetime.signal.aborted) return;
      deleteDialog.close();
      active = undefined;
      catalogue = catalogue.filter((item) => item.id !== id);
      setPageQuery({ roadmap: null });
      saveActions.hidden = true;
      drawLibrary(); paint();
      if (catalogue[0]) await open(catalogue[0].id);
      else say('Roadmap deleted.');
    } catch (error) {
      find('[data-delete-status]').textContent = (error as Error).message;
    } finally { setBusy(false); }
  }

  function paintGraph() {
    const data = graph();
    if (!data) return;
    if (!level(visibleLevel)) visibleLevel = null;
    if (!level(editingLevel)) editingLevel = visibleLevel;
    if (selectedEdge && !connection()) selectedEdge = null;
    canvas.update(level(visibleLevel)!, selected, { connecting: !!source, readOnly: !!snapshot, owner: visibleLevel, selectedEdge, expanded, grid: grid() });
    paintLevels();
    updateExportButtons();
    resources.update(data.resources, !!snapshot);
    outline.hidden = !!level(editingLevel)?.nodes.length || !!snapshot;
    connect.disabled = !selected || !!snapshot;
    connect.textContent = source ? 'Cancel connection' : 'Connect to node';
  }

  function paintLevels() {
    const bar = find('.roadmap-levels');
    const owner = locate(editingLevel);
    const trail = owner ? [...owner.ancestors, owner.node] : [];
    const names = trail.map((node) => ({ id: node.id, label: roadmapNodeTitle(node) }));
    const signature = JSON.stringify(names);
    if (signature === levelSignature) return;
    levelSignature = signature;
    const root = action('Main Diagram', () => openLevel(null));
    if (!names.length) root.setAttribute('aria-current', 'location');
    bar.replaceChildren(root);
    names.forEach(({ id, label }, index) => {
      const crumb = action(label, () => openLevel(id));
      if (index === names.length - 1) crumb.setAttribute('aria-current', 'location');
      const divider = element('span', '', '›');
      divider.setAttribute('aria-hidden', 'true');
      bar.append(divider, crumb);
    });
  }

  function paintNode() {
    const location = locate(selected), data = location?.diagram, current = location?.node;
    const edge = connection(), diagram = level(editingLevel);
    find('[data-inspector-title]').textContent = edge ? 'Connection' : 'Node';
    find('[data-no-node]').hidden = !!current || !!edge;
    const fields = find<HTMLFieldSetElement>('fieldset[data-node]');
    fields.hidden = !current;
    const line = find('[data-selected-edge]');
    line.hidden = !edge;
    if (edge && diagram) line.replaceChildren(connectionEditor(diagram, edge, true));
    if (!data || !current) return;
    [changeKind, nodeTitle, nodeText, nodeColor].forEach((field) => { field.disabled = !!snapshot; });
    changeKind.value = current.kind; nodeTitle.value = current.title; nodeText.value = current.text;
    find('[data-node-text-label]').textContent = current.kind === 'text' ? 'Text' : 'Notes';
    find('.roadmap-color').hidden = current.kind === 'text';
    nodeColor.value = current.color ?? roadmapNodeColors[current.kind];
    resetColor.disabled = !current.color || !!snapshot;
    paintDimensions(current);
    paintExtraNodeFields(current, !!snapshot);
    find('[data-add-subdiagram]').hidden = !!current.subdiagram || !!snapshot;
    find('[data-open-subdiagram]').hidden = !current.subdiagram;
    const prompts = roadmapPrompts[current.kind] ?? [];
    find('.roadmap-prompts').hidden = !prompts.length;
    find('.roadmap-prompts ul').replaceChildren(...prompts.map((line) => element('li', '', line)));
    const links = find('[data-links]');
    const outgoing = data.edges.filter(({ from }) => from === current.id);
    links.replaceChildren();
    if (outgoing.length) links.append(element('h4', '', 'Outgoing connections'));
    links.append(...outgoing.map((edge) => connectionEditor(data, edge)));
    const remove = find('[data-remove-node]');
    remove.hidden = !!snapshot;
    remove.textContent = current.subdiagram ? 'Remove node and subdiagram' : 'Remove node';
  }

  function paintDimensions(current: RoadmapNode) {
    const settings = grid(), size = roadmapNodeSize(current);
    const limits = roadmapResizeMinimum(settings);
    for (const axis of sizeAxes) {
      const field = sizeInputs[axis], minimum = limits[axis];
      field.min = String(roadmapGridValue(minimum, settings, minimum));
      field.max = String(roadmapGridValue(roadmapCanvasLimit, settings, minimum));
      field.step = String(settings.snap ? settings.size : 1);
      field.value = String(size[axis]);
      field.disabled = !!snapshot;
    }
  }

  function paintGrid() {
    const settings = grid();
    gridSnap.checked = settings.snap;
    gridSize.value = String(settings.size);
    gridSnap.disabled = gridSize.disabled = !!snapshot;
  }

  function connectionEditor(data: RoadmapDiagram, edge: RoadmapEdge, showSource = false) {
    const nameOf = (id: string) => roadmapNodeTitle(data.nodes.find((node) => node.id === id)!);
    const target = nameOf(edge.to);
    const row = element('div', 'roadmap-edge-edit');
    row.append(element('p', '', (showSource ? nameOf(edge.from) + ' ' : '') + '→ ' + target));
    const label = element('input');
    label.value = edge.label;
    label.placeholder = 'Relation';
    label.maxLength = 160;
    label.setAttribute('aria-label', 'Connection to ' + target);
    label.disabled = !!snapshot;
    label.addEventListener('input', () => { edge.label = label.value; mark('connection:' + edge.id); paintGraph(); });
    row.append(label);
    if (showSource) {
      const arrows = element('div', 'roadmap-appearance-fields');
      for (const [key, heading, defaultStyle] of [['startArrow', 'Start arrow', 'none'], ['endArrow', 'End arrow', 'open']] as const) {
        const field = element('label', '', heading);
        const select = element('select');
        select.setAttribute('aria-label', heading);
        select.append(...Object.entries(roadmapArrowStyles).map(([value, name]) => new Option(name, value)));
        select.value = edge[key] ?? defaultStyle;
        select.disabled = !!snapshot;
        select.addEventListener('change', () => {
          if (select.value === defaultStyle) delete edge[key];
          else edge[key] = select.value as RoadmapArrowStyle;
          mark(); paintGraph();
        });
        field.append(select);
        arrows.append(field);
      }
      row.append(arrows);
      if (!snapshot) row.append(action('Reset route', () => {
        delete edge.bends; delete edge.fromAnchor; delete edge.toAnchor;
        mark(); paintGraph();
      }), element('p', 'roadmap-quiet', 'Double-click a segment to add a bend. Hold Alt to drag a bend or segment freely.'));
    }
    if (!snapshot) row.append(action('Remove connection', () => removeConnection(data, edge.id)));
    return row;
  }

  function focusLevel() { activeCanvas().view.focus({ preventScroll: true }); }

  function removeConnection(data: RoadmapDiagram, id: string) {
    if (!active || snapshot || !data.edges.some((edge) => edge.id === id)) return;
    data.edges = data.edges.filter((edge) => edge.id !== id);
    if (selectedEdge === id) selectedEdge = null;
    source = null;
    mark(); paint(); focusLevel();
  }

  function paint(resetFields = false) {
    const data = graph();
    workbench.hidden = !data;
    find('.roadmap-empty-editor').hidden = !!data;
    if (!data) return;
    if (resetFields) { title.value = data.title; category.value = data.category; tags.value = data.tags.join(', '); }
    [title, category, tags, kind, add].forEach((field) => { field.disabled = !!snapshot; });
    duplicate.disabled = removeRoadmap.disabled = busy || !!snapshot;
    stamp.hidden = !snapshot;
    if (snapshot) stamp.querySelector('span')!.textContent = 'Revision ' + snapshot.revision + ' · ' + date.format(snapshot.updated);
    paintGrid(); paintGraph(); paintNode();
  }

  function chooseNode(id: string) {
    const target = locate(id);
    if (!target) return;
    const data = target.diagram;
    if (source && !snapshot) {
      if (id === source) { say('Choose a different node for the connection.'); return; }
      if (locate(source)?.diagram !== data) { say('Choose a node in the same diagram level.'); return; }
      if (!data.edges.some(({ from, to }) => from === source && to === id)) {
        data.edges.push({ id: uuid(), from: source, to: id, label: '' }); mark();
      }
      selected = source;
      source = null;
      updateStatus();
    } else selected = id;
    selectedEdge = null;
    editingLevel = target.ancestors.at(-1)?.id ?? null;
    paintGraph(); paintNode();
  }

  function chooseConnection(id: string | null, owner: string | null) {
    if (!level(owner)) return;
    editingLevel = owner;
    selected = null;
    selectedEdge = id;
    paintGraph(); paintNode();
  }

  function connectPorts(owner: string | null, from: { id: string; anchor: RoadmapAnchor }, to: { id: string; anchor: RoadmapAnchor }) {
    const data = level(owner);
    if (!active || snapshot || !data || from.id === to.id) return;
    const same = (a: RoadmapAnchor | undefined, b: RoadmapAnchor) => a?.side === b.side && a.offset === b.offset;
    let edge = data.edges.find((item) => item.from === from.id && item.to === to.id && same(item.fromAnchor, from.anchor) && same(item.toAnchor, to.anchor));
    if (!edge) {
      edge = { id: uuid(), from: from.id, to: to.id, fromAnchor: from.anchor, toAnchor: to.anchor, label: '' };
      data.edges.push(edge);
      mark();
    }
    chooseConnection(edge.id, owner);
    focusLevel();
  }

  function openLevel(id: string | null) {
    if (!level(id)) return;
    visibleLevel = id;
    editingLevel = id;
    selected = null; selectedEdge = null; source = null;
    paint(); canvas.center(); updateStatus();
    canvas.view.focus({ preventScroll: true });
  }

  function toggleSubdiagram(id: string) {
    const owner = locate(id);
    if (!owner?.node.subdiagram) return;
    source = null;
    const closing = expanded.delete(id);
    if (closing) {
      const editing = locate(editingLevel);
      if (editingLevel === id || editing?.ancestors.some((parent) => parent.id === id)) {
        editingLevel = owner.ancestors.at(-1)?.id ?? null;
        selected = id;
        selectedEdge = null;
      }
    } else {
      expanded.add(id);
      editingLevel = id;
      selected = null;
      selectedEdge = null;
    }
    paint(); updateStatus();
    if (!closing) canvas.level(owner.ancestors.at(-1)?.id ?? null)?.revealDrawer(id);
  }

  async function historyPage(append = false) {
    if (!active) return;
    const id = active.record.id, ticket = ++historyLoad;
    const message = history.querySelector('[role="status"]')!;
    message.textContent = 'Reading revisions…';
    more.hidden = true;
    try {
      await flush(active);
      const page = await api<{ revisions: RoadmapRevision[]; next: number | null }>({ view: 'history', id, offset: String(append ? historyOffset ?? 0 : 0),
        ...(historyNode ? { node: historyNode } : {}) });
      if (ticket !== historyLoad || !history.open || active?.record.id !== id) return;
      const rows = history.querySelector('ol')!;
      if (!append) rows.replaceChildren();
      for (const revision of page.revisions) {
        const row = element('li');
        row.append(action('View revision ' + revision.revision, () => void previewRevision(id, revision.revision)),
          element('time', 'roadmap-quiet', date.format(revision.at)), element('p', '', revision.changes.join(' · ')));
        rows.append(row);
      }
      message.textContent = rows.childElementCount ? '' : 'No saved changes for this node yet.';
      historyOffset = page.next;
      more.hidden = page.next === null;
    } catch (error) { if (ticket === historyLoad) message.textContent = (error as Error).message; }
  }

  async function previewRevision(id: string, revision: number) {
    try {
      const view = await api<RoadmapRecord>({ view: 'version', id, revision: String(revision) });
      if (active?.record.id !== id || lifetime.signal.aborted || !history.open) return;
      if (!snapshot) previousView = { visible: visibleLevel, editing: editingLevel, selected, edge: selectedEdge, expanded: [...expanded] };
      snapshot = view; source = null; selectedEdge = null;
      const historical = locate(historyNode);
      if (historical) {
        selected = historical.node.id;
        visibleLevel = editingLevel = historical.ancestors.at(-1)?.id ?? null;
      } else if (!node()) selected = null;
      history.close(); paint(true); centerDiagram();
    } catch (error) { history.querySelector('[role="status"]')!.textContent = (error as Error).message; }
  }

  function showHistory(id: string | null) {
    historyNode = id;
    history.querySelector('h3')!.textContent = id ? 'Node history' : 'Graph history';
    history.querySelector('ol')!.replaceChildren();
    history.showModal();
    void historyPage();
  }

  create.addEventListener('click', () => void newRoadmap());
  duplicate.addEventListener('click', () => void newRoadmap('duplicate'));
  removeRoadmap.addEventListener('click', () => {
    if (!active || snapshot || busy) return;
    find('[data-delete-name]').textContent = roadmapTitle(active.record.document.title);
    find('[data-delete-status]').textContent = '';
    deleteDialog.showModal();
  });
  confirmDelete.addEventListener('click', () => void deleteActiveRoadmap());
  find('[data-delete-cancel]').addEventListener('click', () => { if (!busy) deleteDialog.close(); });
  deleteDialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  retry.addEventListener('click', () => { if (active) void flush(active); });
  copy.addEventListener('click', () => void newRoadmap('recovery'));
  search.addEventListener('input', drawLibrary);
  categoryFilter.addEventListener('change', drawLibrary);
  tagFilter.addEventListener('change', drawLibrary);
  for (const input of [title, category, tags]) input.addEventListener('input', () => {
    if (!active || snapshot) return;
    const document = active.record.document;
    document.title = title.value; document.category = category.value;
    document.tags = [...new Set(tags.value.split(/[,，]/).map((value) => value.trim().slice(0, 60)).filter(Boolean))];
    mark(input.name);
  });
  nodeTitle.addEventListener('input', () => { const current = node(); if (current && !snapshot) { current.title = nodeTitle.value; mark('title:' + current.id); paintGraph(); } });
  nodeText.addEventListener('input', () => { const current = node(); if (current && !snapshot) { current.text = nodeText.value; mark('notes:' + current.id); paintGraph(); } });
  nodeColor.addEventListener('input', () => {
    const current = node();
    if (!current || snapshot) return;
    if (nodeColor.value === roadmapNodeColors[current.kind]) delete current.color;
    else current.color = nodeColor.value;
    resetColor.disabled = !current.color;
    mark('color:' + current.id); paintGraph();
  });
  resetColor.addEventListener('click', () => {
    const current = node();
    if (!current?.color || snapshot) return;
    delete current.color;
    nodeColor.value = roadmapNodeColors[current.kind];
    resetColor.disabled = true;
    mark(); paintGraph();
  });
  changeKind.addEventListener('change', () => {
    const current = node(); if (!current || snapshot) return;
    current.kind = changeKind.value as RoadmapKind; paintNode(); paintGraph(); mark();
  });
  function changeGrid() {
    if (!active || snapshot) return;
    const previous = grid();
    const value = gridSize.valueAsNumber;
    const size = Number.isFinite(value) ? Math.max(roadmapGridSize.min, Math.min(roadmapGridSize.max, Math.round(value))) : previous.size;
    const settings = { size, snap: gridSnap.checked };
    if (previous.size === settings.size && previous.snap === settings.snap) { paintGrid(); return; }
    active.record.document.grid = settings;
    alignRoadmapNodes(active.record.document.nodes, settings);
    mark(); paint();
  }
  gridSnap.addEventListener('change', changeGrid);
  gridSize.addEventListener('change', changeGrid);
  for (const axis of sizeAxes) sizeInputs[axis].addEventListener('change', () => {
    const current = node();
    if (!current || snapshot) return;
    const size = roadmapNodeSize(current), value = sizeInputs[axis].valueAsNumber;
    if (Number.isFinite(value)) size[axis] = value;
    resizeRoadmapNode(current, size.width, size.height, grid());
    mark(); paintDimensions(current); paintGraph();
  });
  add.addEventListener('click', () => {
    if (!active || snapshot) return;
    const data = level(editingLevel), target = canvas.level(editingLevel), id = uuid();
    if (!data || !target) return;
    const type = kind.value as RoadmapKind;
    const chosen = type === 'image' || type === 'table' ? { width: 300, height: 212 } : undefined;
    const added: RoadmapNode = { id, kind: type, title: '', text: '', ...target.placement(chosen), ...chosen };
    alignRoadmapNodes([added], grid());
    data.nodes.push(added);
    selected = id; selectedEdge = null; source = null; mark(); paint(); target.focus(id);
    (type === 'text' ? nodeText : nodeTitle).focus({ preventScroll: true });
  });
  outline.addEventListener('click', () => {
    const data = level(editingLevel);
    if (!active || snapshot || !data || data.nodes.length) return;
    const types: RoadmapKind[] = ['motivation', 'difficulty', 'science', 'technical', 'task', 'evidence'];
    const settings = grid();
    const columns = settings.snap ? (Math.ceil(defaultRoadmapNodeSize.width / settings.size) + 2) * settings.size : 260;
    const rows = settings.snap ? (Math.ceil(defaultRoadmapNodeSize.height / settings.size) + 2) * settings.size : 160;
    const nodes = types.map((kind, index) => ({ id: uuid(), kind, title: roadmapKinds[kind], text: '', x: 24 + index % 3 * columns,
      y: 30 + Math.floor(index / 3) * rows }));
    alignRoadmapNodes(nodes, settings);
    const edges = [[0, 1, '引出'], [1, 2, '提炼'], [1, 3, '需要突破'], [2, 4, '通过任务验证'], [3, 4, '方法支撑'], [4, 5, '形成依据']] as const;
    data.nodes = nodes;
    data.edges = edges.map(([from, to, label]) => ({ id: uuid(), from: nodes[from].id, to: nodes[to].id, label }));
    selected = nodes[0].id; selectedEdge = null; mark(); paint(); centerDiagram();
  });
  connect.addEventListener('click', () => {
    source = source ? null : selected;
    paintGraph();
    if (source) say('Select the destination node.'); else updateStatus();
  });
  function removeNode() {
    const location = locate(selected);
    if (!active || !selected || snapshot || !location) return;
    const data = location.diagram;
    expanded.delete(selected);
    data.nodes = data.nodes.filter(({ id }) => id !== selected);
    data.edges = data.edges.filter(({ from, to }) => from !== selected && to !== selected);
    selected = null; source = null; mark(); paint(); focusLevel();
  }
  find('[data-remove-node]').addEventListener('click', removeNode);
  find('[data-add-subdiagram]').addEventListener('click', () => {
    const current = node();
    if (!active || snapshot || !current || current.subdiagram) return;
    current.subdiagram = { nodes: [], edges: [] };
    mark();
    toggleSubdiagram(current.id);
  });
  find('[data-open-subdiagram]').addEventListener('click', () => { if (selected) openLevel(selected); });
  find('[data-history]').addEventListener('click', () => showHistory(null));
  find('[data-node-history]').addEventListener('click', () => { if (selected) showHistory(selected); });
  find('[data-close-history]').addEventListener('click', () => history.close());
  more.addEventListener('click', () => void historyPage(true));
  find('[data-back]').addEventListener('click', () => {
    snapshot = undefined;
    if (previousView) {
      visibleLevel = previousView.visible; editingLevel = previousView.editing; selected = previousView.selected;
      selectedEdge = previousView.edge;
      expanded.clear(); previousView.expanded.forEach((id) => expanded.add(id));
      previousView = undefined;
    }
    if (!node()) selected = null;
    paint(true); centerDiagram(); updateStatus();
  });

  function diagramShortcut(event: Event) {
    const target = event.target instanceof Element ? event.target : document.activeElement;
    return !!active && !!target && workbench.contains(target) && !history.open
      && !target.closest('input:not([type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')
      && !workbench.querySelector('[data-dragging]');
  }

  function undo() {
    if (!active || snapshot) return;
    const previous = active.undo.pop();
    if (previous === undefined) return;
    active.record.document = JSON.parse(previous) as RoadmapDocument;
    active.checkpoint = previous;
    active.merge = undefined;
    source = null;
    if (!node()) selected = null;
    saveDraft(active); paint(true); focusLevel();
  }

  document.addEventListener('keydown', (event) => {
    if (snapshot || event.defaultPrevented || event.altKey || !diagramShortcut(event)) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && !event.shiftKey && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); }
    if (modifier || event.key !== 'Delete') return;
    const data = level(editingLevel), edge = connection();
    if (data && edge) { event.preventDefault(); removeConnection(data, edge.id); }
    else if (node()) { event.preventDefault(); removeNode(); }
  }, { signal: lifetime.signal });

  function writeClipboard(event: ClipboardEvent) {
    const current = node();
    if (!current || !event.clipboardData || !diagramShortcut(event) || document.getSelection()?.toString()) return;
    if (event.type === 'cut' && snapshot) return;
    try { event.clipboardData.setData('text/plain', encodeRoadmapNode(current)); }
    catch { return; }
    event.preventDefault();
    if (event.type === 'cut') { removeNode(); say('Node cut.'); }
    else say('Node copied.');
  }

  document.addEventListener('copy', writeClipboard, { signal: lifetime.signal });
  document.addEventListener('cut', writeClipboard, { signal: lifetime.signal });
  document.addEventListener('paste', (event) => {
    if (snapshot || !event.clipboardData || !diagramShortcut(event)) return;
    const current = decodeRoadmapNode(event.clipboardData.getData('text/plain'));
    const data = level(editingLevel), target = canvas.level(editingLevel);
    if (!current || !data || !target) return;
    event.preventDefault();
    const pasted = duplicateRoadmapNode(current, target.placement(roadmapNodeSize(current)), uuid);
    alignRoadmapNodes([pasted], grid());
    data.nodes.push(pasted);
    try { validateRoadmapDiagram(graph()); }
    catch (error) { data.nodes.pop(); say((error as Error).message); return; }
    selected = pasted.id; selectedEdge = null; source = null;
    mark(); paint(); target.focus(pasted.id);
  }, { signal: lifetime.signal });

  window.addEventListener('online', () => void flush(active), { signal: lifetime.signal });
  window.addEventListener('pagehide', () => void flush(active), { signal: lifetime.signal });

  void api<{ roadmaps: RoadmapSummary[] }>().then(({ roadmaps }) => {
    if (lifetime.signal.aborted) return;
    catalogue = roadmaps; drawLibrary(); paint();
    const requested = new URLSearchParams(location.search).get('roadmap');
    const first = requested && roadmapId.test(requested) && roadmaps.some(({ id }) => id === requested) ? requested : roadmaps[0]?.id;
    if (first) void open(first);
    else say('');
  }).catch((error) => say((error as Error).message));
  return () => { clearTimeout(timer); void flush(active); lifetime.abort(); canvas.dispose(); history.close(); deleteDialog.close(); };
}
