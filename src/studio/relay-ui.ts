import '../styles/resource-relay.css';
import { parseRoadmapTable } from '../data/roadmap-diagram';
import { formatReportTime } from '../data/module-catalog';
import { reportBuilderScene, sceneHash } from '../data/interiors';
import { relayDragType, type RelayCapture, type RelayResource } from '../data/resource-relay';
import { downloadBlob } from '../scripts/download';
import { element } from '../scripts/render-record';
import { addRelayResource, addRelayToReport, relayResourceCount, relayResources, removeRelayResource, watchRelay } from './resource-relay';
import { relayFeedback, relayFeedbackEvent, relayOpenEvent } from './relay-control';

const reportHref = '/' + sceneHash(reportBuilderScene);

export function mountResourceRelay() {
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  const shell = element('div', 'relay-shell');
  const handle = element('button', 'relay-handle', 'Tray');
  handle.type = 'button';
  handle.setAttribute('aria-label', 'Open resource tray');
  handle.setAttribute('aria-controls', 'resource-tray');
  handle.setAttribute('aria-expanded', 'false');
  const panel = element('section', 'relay-panel');
  panel.id = 'resource-tray';
  panel.setAttribute('popover', 'manual');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'resource-tray-title');
  panel.innerHTML = `
    <header class="relay-panel-header">
      <h2 id="resource-tray-title">Resource tray</h2><button type="button" data-relay-close aria-label="Close resource tray">×</button>
    </header>
    <div class="relay-links"><a data-relay-report>Report builder ↗</a></div>
    <details class="relay-manual">
      <summary>Add material</summary>
      <form aria-label="Add material to tray">
        <label>Type<select data-relay-kind><option value="Note">Note</option><option value="Image">Image</option><option value="Table">Table</option></select></label>
        <label>Title<input data-relay-title maxlength="120" required /></label>
        <label data-relay-text>Content<textarea rows="4" maxlength="12000"></textarea></label>
        <label data-relay-image hidden>Image<input type="file" accept="image/png,image/jpeg,image/webp" /></label>
        <button type="submit" class="relay-add" data-relay-add aria-label="Add material to tray">Tray+</button>
      </form>
    </details>
    <ul class="relay-items" aria-label="Resources in the tray"></ul>
  `;
  const feedback = element('p', 'relay-feedback');
  feedback.setAttribute('role', 'status');
  shell.append(handle, panel, feedback);
  document.body.append(shell);
  const find = <T extends HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const report = find<HTMLAnchorElement>('[data-relay-report]');
  report.href = reportHref;
  const list = find('.relay-items');
  const manual = find<HTMLFormElement>('.relay-manual form');
  const kind = find<HTMLSelectElement>('[data-relay-kind]');
  const name = find<HTMLInputElement>('[data-relay-title]');
  const content = find<HTMLTextAreaElement>('textarea');
  const file = find<HTMLInputElement>('[type=file]');
  const submit = find<HTMLButtonElement>('[type=submit]');
  let ticket = 0, dismiss: ReturnType<typeof setTimeout> | undefined;

  function setOpen(visible: boolean) {
    if (visible === panel.matches(':popover-open')) return;
    if (visible) {
      panel.showPopover();
      void load();
    } else panel.hidePopover();
    handle.setAttribute('aria-expanded', String(visible));
    handle.setAttribute('aria-label', visible ? 'Close resource tray' : 'Open resource tray');
  }
  function placeTray() {
    const active = document.activeElement?.closest('dialog:modal');
    const parent = active ?? [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
    if (shell.parentElement === parent) return;
    const visible = panel.matches(':popover-open');
    if (visible) panel.hidePopover();
    parent.append(shell);
    if (visible) panel.showPopover();
  }
  const observer = new MutationObserver(placeTray);
  observer.observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
  handle.addEventListener('click', () => setOpen(!panel.matches(':popover-open')), options);
  find('[data-relay-close]').addEventListener('click', () => { setOpen(false); handle.focus({ preventScroll: true }); }, options);
  window.addEventListener(relayOpenEvent, () => { placeTray(); setOpen(true); }, options);
  window.addEventListener(relayFeedbackEvent, (event) => {
    const message = (event as CustomEvent<string>).detail;
    clearTimeout(dismiss);
    feedback.textContent = message;
    handle.title = message;
    dismiss = setTimeout(() => { feedback.textContent = ''; handle.removeAttribute('title'); }, 3000);
  }, options);
  document.addEventListener('keydown', (event) => {
    if (event.altKey && event.shiftKey && event.code === 'KeyR') {
      event.preventDefault();
      placeTray();
      setOpen(!panel.matches(':popover-open'));
    } else if (event.key === 'Escape' && panel.matches(':popover-open') && shell.contains(document.activeElement)) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      handle.focus({ preventScroll: true });
    }
  }, { ...options, capture: true });

  function card(item: RelayResource) {
    const row = element('li', 'relay-card');
    row.draggable = true;
    row.dataset.relayId = item.id;
    row.addEventListener('dragstart', (event) => {
      if (!event.dataTransfer) return;
      event.dataTransfer.setData(relayDragType, item.id);
      event.dataTransfer.effectAllowed = 'copy';
    });
    row.append(element('strong', '', item.title), element('small', '', item.kind + ' · ' + item.detail));
    const time = element('time', '', formatReportTime(item.capturedAt));
    time.dateTime = new Date(item.capturedAt).toISOString();
    row.append(time);
    const actions = element('div', 'relay-card-actions');
    const add = element('button', '', 'Add to report');
    add.type = 'button';
    add.addEventListener('click', () => {
      add.disabled = true;
      void addRelayToReport(item.id).then(() => relayFeedback(item.title + ' is in the report.'))
        .catch((error) => relayFeedback((error as Error).message)).finally(() => { add.disabled = false; });
    });
    const remove = element('button', '', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + item.title + ' from tray');
    remove.addEventListener('click', () => void removeRelayResource(item.id).catch((error) => relayFeedback((error as Error).message)));
    actions.append(add, remove);
    for (const attachment of item.attachments?.length === 1 ? item.attachments : []) {
      const download = element('button', '', 'File');
      download.type = 'button';
      download.title = attachment.name;
      download.setAttribute('aria-label', 'Download ' + attachment.name);
      download.addEventListener('click', () => downloadBlob(attachment.blob, attachment.name));
      actions.append(download);
    }
    row.append(actions);
    return row;
  }

  async function load() {
    const turn = ++ticket;
    try {
      const items = panel.matches(':popover-open') ? await relayResources() : undefined;
      const count = items?.length ?? await relayResourceCount();
      if (turn !== ticket || lifetime.signal.aborted) return;
      handle.textContent = count ? 'Tray · ' + count : 'Tray';
      if (items && panel.matches(':popover-open')) {
        list.replaceChildren(...(items.length ? items.map(card) : [element('li', 'relay-empty', 'Add a snapshot from a supported module or paste material here.')]));
      }
    } catch {
      if (panel.matches(':popover-open')) list.replaceChildren(element('li', 'relay-empty', 'The browser could not read the resource tray.'));
    }
  }
  watchRelay('resources', () => void load(), lifetime.signal);
  function syncManual() {
    const image = kind.value === 'Image';
    find<HTMLElement>('[data-relay-image]').hidden = !image;
    find<HTMLElement>('[data-relay-text]').hidden = image;
    file.required = image;
    content.required = !image;
    content.placeholder = kind.value === 'Table' ? 'Paste a table with a header row (tab- or comma-separated)' : 'Write or paste text';
  }
  kind.addEventListener('change', syncManual, options);
  manual.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title || submit.disabled) return;
    const section: RelayCapture['sections'][number] = { title, route: '', scope: '', columns: [], rows: [] };
    const type = kind.value as 'Note' | 'Image' | 'Table';
    submit.disabled = true;
    try {
      if (type === 'Image') {
        const { normalizeRelayImage } = await import('./relay-images');
        section.figure = { image: await normalizeRelayImage(file.files![0]) };
      } else if (type === 'Table') {
        const [columns, ...rows] = parseRoadmapTable(content.value);
        if (!columns?.length || !rows.length) throw new Error('Include column headings and at least one data row.');
        const width = Math.max(columns.length, ...rows.map((row) => row.length));
        section.columns = Array.from({ length: width }, (_, index) => columns[index] || 'Column ' + (index + 1));
        section.rows = rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ''));
      } else {
        if (!content.value.trim()) throw new Error('Enter some text.');
        section.paragraphs = content.value.trim().split(/\r?\n/);
      }
      await addRelayResource({ kind: type, title, detail: 'Manual material', sections: [section] });
      manual.reset();
      syncManual();
      relayFeedback(title + ' added to the resource tray.');
    } catch (error) { relayFeedback((error as Error).message); }
    finally { submit.disabled = false; }
  }, options);
  syncManual();
  placeTray();
  void load();
  if (import.meta.hot) import.meta.hot.dispose(() => {
    observer.disconnect();
    lifetime.abort();
    clearTimeout(dismiss);
    shell.remove();
  });
}
