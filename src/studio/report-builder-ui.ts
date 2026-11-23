import '../styles/resource-relay.css';
import { type ReportFormat } from '../data/module-catalog';
import { relayDragType, type RelayDraft, type RelayResource } from '../data/resource-relay';
import { element } from '../scripts/render-record';
import { addRelayToReport, readRelayDraft, updateRelayDraft, watchRelay } from './resource-relay';
import { relayOpenEvent } from './relay-control';

export function mountReportBuilder(room: HTMLElement) {
  const lifetime = new AbortController();
  const panel = element('div', 'report-builder');
  panel.innerHTML = `
    <div class="report-builder-tools">
      <label>Report title<input data-report-title maxlength="120" /></label>
      <label>Format<select data-report-format><option value="tex">TeX</option><option value="pdf">PDF</option><option value="png">PNG</option></select></label>
      <button type="button" data-open-relay>Open tray</button>
      <button type="button" data-export-report disabled>Export report</button>
      <button type="button" data-export-attachments hidden>Download canvas files</button>
    </div>
    <section class="report-drop" aria-label="Drop resources into the report">
      <p>Drag resources from the tray here.</p>
      <ol class="report-builder-items" aria-label="Report order"></ol>
    </section>
    <p class="report-builder-status" role="status"></p>
  `;
  room.append(panel);
  const find = <T extends HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const title = find<HTMLInputElement>('[data-report-title]');
  const format = find<HTMLSelectElement>('[data-report-format]');
  const download = find<HTMLButtonElement>('[data-export-report]');
  const attachments = find<HTMLButtonElement>('[data-export-attachments]');
  const list = find('.report-builder-items');
  const drop = find('.report-drop');
  const status = find('.report-builder-status');
  const previews = new Set<string>();
  let draft: RelayDraft | undefined, ticket = 0, exporting = false;

  function say(text: string) { if (!lifetime.signal.aborted) status.textContent = text; }
  function updateButtons() {
    download.disabled = exporting || !draft?.items.length;
    attachments.hidden = !draft?.items.some((item) => item.attachments?.length);
    attachments.disabled = exporting;
  }
  function clearPreviews() {
    for (const url of previews) URL.revokeObjectURL(url);
    previews.clear();
  }

  async function change(edit: (record: RelayDraft) => void) {
    try { await updateRelayDraft(edit); }
    catch (error) { say((error as Error).message); }
  }

  function itemCard(item: RelayResource, index: number, length: number) {
    const card = element('li', 'report-item');
    card.dataset.reportItem = item.id;
    const summary = element('details');
    summary.append(element('summary', '', 'Preview'));
    summary.addEventListener('toggle', () => {
      if (!summary.open || summary.querySelector('.report-item-preview')) return;
      const preview = element('div', 'report-item-preview');
      for (const section of item.sections) {
        const part = element('section');
        part.append(element('strong', '', section.title));
        for (const paragraph of section.paragraphs ?? []) part.append(element('p', '', paragraph));
        if (section.figure) {
          const image = element('img');
          const url = URL.createObjectURL(section.figure.image);
          previews.add(url);
          image.src = url;
          image.alt = section.figure.caption ?? section.title;
          part.append(image);
        }
        if (section.rows.length) {
          const rows = element('ul');
          rows.append(...section.rows.slice(0, 5).map((row) => element('li', '', row.join(' · '))));
          part.append(rows);
          if (section.rows.length > 5) part.append(element('small', '', section.rows.length + ' rows in the report'));
        }
        preview.append(part);
      }
      summary.append(preview);
    });
    const buttons = element('div', 'report-item-tools');
    for (const [label, step, boundary] of [['Move up', -1, index === 0], ['Move down', 1, index === length - 1]] as const) {
      const move = element('button', '', label);
      move.type = 'button';
      move.disabled = boundary;
      move.addEventListener('click', () => void change((record) => {
        const from = record.items.findIndex(({ id }) => id === item.id), to = from + step;
        if (from < 0 || to < 0 || to >= record.items.length) return;
        [record.items[from], record.items[to]] = [record.items[to], record.items[from]];
      }));
      buttons.append(move);
    }
    const remove = element('button', '', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => void change((record) => { record.items = record.items.filter(({ id }) => id !== item.id); }));
    buttons.append(remove);
    card.append(element('strong', '', item.title), element('small', '', item.kind + ' · ' + item.detail), summary, buttons);
    return card;
  }

  async function load() {
    const request = ++ticket;
    try {
      const next = await readRelayDraft();
      if (lifetime.signal.aborted || request !== ticket) return;
      if (document.activeElement !== title) title.value = next.title;
      const previous = draft?.items.map(({ id }) => id).join();
      draft = next;
      if (previous !== next.items.map(({ id }) => id).join()) {
        clearPreviews();
        list.replaceChildren(...next.items.map((item, index) => itemCard(item, index, next.items.length)));
      }
      updateButtons();
    } catch { say('The browser could not read the report draft.'); }
  }

  title.addEventListener('change', () => void change((record) => { record.title = title.value.trim() || 'White Night City report'; }));
  find('[data-open-relay]').addEventListener('click', () => window.dispatchEvent(new Event(relayOpenEvent)));
  for (const event of ['dragenter', 'dragover'] as const) drop.addEventListener(event, (drag) => {
    if (!drag.dataTransfer?.types.includes(relayDragType)) return;
    drag.preventDefault();
    drag.dataTransfer.dropEffect = 'copy';
    drop.dataset.receiving = '';
  });
  drop.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node) || !drop.contains(event.relatedTarget)) delete drop.dataset.receiving;
  });
  drop.addEventListener('drop', (event) => {
    delete drop.dataset.receiving;
    const id = event.dataTransfer?.getData(relayDragType);
    if (!id) return;
    event.preventDefault();
    void addRelayToReport(id).then(() => say('Resource added to the report.')).catch((error) => say((error as Error).message));
  });
  async function exportDraft(files: boolean) {
    if (!draft?.items.length || exporting) return;
    exporting = true;
    updateButtons();
    say('Preparing the report…');
    const snapshot = draft;
    const name = title.value.trim() || snapshot.title;
    const filename = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 100) || 'report';
    try {
      const { downloadPrintableReport, downloadReportAttachments } = await import('./module-report-export');
      if (files) await downloadReportAttachments(snapshot.items.flatMap((item) => item.attachments ?? []), filename, lifetime.signal);
      else await downloadPrintableReport({ title: name, generatedAt: Date.now(), sections: snapshot.items.flatMap((item) => item.sections) },
        format.value as ReportFormat, filename, lifetime.signal);
      say(files ? 'Canvas files downloaded.' : 'Report downloaded.');
    } catch (error) { say((error as Error).message); }
    finally { exporting = false; updateButtons(); }
  }
  download.addEventListener('click', () => void exportDraft(false));
  attachments.addEventListener('click', () => void exportDraft(true));
  watchRelay('draft', () => void load(), lifetime.signal);
  void load();
  return () => { lifetime.abort(); clearPreviews(); };
}
