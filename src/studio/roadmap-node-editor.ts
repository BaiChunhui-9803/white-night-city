import { roadmapNodeAppearance } from '../data/roadmap-appearance';
import { formatRoadmapTable, parseRoadmapTable } from '../data/roadmap-diagram';
import { roadmapBorderStyles, roadmapFontSize, type RoadmapNode, type RoadmapNodeStyle } from '../data/roadmaps';

type NodeFields = {
  current: () => RoadmapNode | undefined;
  editable: () => boolean;
  changed: (field: string) => void;
  upload: (node: RoadmapNode, file: File) => Promise<void>;
};

export function roadmapNodeEditor(view: HTMLElement, actions: NodeFields) {
  view.innerHTML = `<label data-category-label hidden>Category label<input name="categoryLabel" maxlength="80" placeholder="Optional" /></label>
    <details class="roadmap-appearance"><summary>Appearance</summary>
      <div class="roadmap-appearance-fields">
        <label>Border style<select name="borderStyle" aria-label="Border style"><option value="">Default</option>
          ${roadmapBorderStyles.map((style) => `<option value="${style}">${style[0].toUpperCase() + style.slice(1)}</option>`).join('')}
        </select></label>
        <label>Border color<input type="color" name="borderColor" /></label>
        <label>Text color<input type="color" name="textColor" /></label>
        <label>Text size (px)<input type="number" name="fontSize" min="${roadmapFontSize.min}" max="${roadmapFontSize.max}" step="1" /></label>
        <label>Background<input type="color" name="background" /></label>
        <button type="button" data-transparent>Transparent</button>
      </div>
      <button type="button" data-reset-style>Reset appearance</button>
    </details>
    <div data-node-image hidden>
      <label>Image file<input type="file" name="nodeImage" accept="image/jpeg,image/png,image/webp" /></label>
      <div class="roadmap-actions"><span data-image-name class="roadmap-quiet"></span><button type="button" data-remove-image>Remove image</button></div>
      <p class="roadmap-quiet" data-image-status role="status"></p>
    </div>
    <div data-node-table hidden>
      <label>Table data<textarea name="nodeTable" rows="5" spellcheck="false" placeholder="Paste cells from a spreadsheet"></textarea></label>
      <p class="roadmap-quiet" data-table-status role="status">Use tabs or commas. The first row is the header.</p>
    </div>`;
  const find = <T extends HTMLElement>(selector: string) => view.querySelector<T>(selector)!;
  const category = find<HTMLInputElement>('[name="categoryLabel"]');
  const border = find<HTMLSelectElement>('[name="borderStyle"]');
  const borderColor = find<HTMLInputElement>('[name="borderColor"]');
  const textColor = find<HTMLInputElement>('[name="textColor"]');
  const background = find<HTMLInputElement>('[name="background"]');
  const fontSize = find<HTMLInputElement>('[name="fontSize"]');
  const transparent = find<HTMLButtonElement>('[data-transparent]');
  const reset = find<HTMLButtonElement>('[data-reset-style]');
  const file = find<HTMLInputElement>('[name="nodeImage"]');
  const remove = find<HTMLButtonElement>('[data-remove-image]');
  const imageMessage = find('[data-image-status]');
  const table = find<HTMLTextAreaElement>('[name="nodeTable"]');
  const tableMessage = find('[data-table-status]');
  const tableHint = tableMessage.textContent;
  let uploading: string | undefined;
  let nodeId: string | undefined;

  function style<Key extends keyof RoadmapNodeStyle>(key: Key, value: RoadmapNodeStyle[Key]) {
    const node = actions.current();
    if (!node || !actions.editable()) return;
    const patch = { ...node.style };
    if (value === undefined) delete patch[key];
    else patch[key] = value;
    if (Object.keys(patch).length) node.style = patch;
    else delete node.style;
    transparent.setAttribute('aria-pressed', String(roadmapNodeAppearance(node).background === 'transparent'));
    reset.disabled = !node.style;
    actions.changed('style:' + key);
  }

  function update(node: RoadmapNode, readOnly: boolean) {
    if (node.id !== nodeId) {
      nodeId = node.id;
      imageMessage.textContent = '';
      tableMessage.textContent = tableHint;
    }
    const appearance = roadmapNodeAppearance(node);
    find('[data-category-label]').hidden = node.kind !== 'custom';
    category.value = node.categoryLabel ?? '';
    border.value = node.style?.borderStyle ?? '';
    borderColor.value = node.style?.borderColor ?? appearance.borderStartColor;
    textColor.value = appearance.textColor;
    background.value = appearance.background === 'transparent' ? '#182a31' : appearance.background;
    fontSize.value = String(appearance.fontSize);
    transparent.setAttribute('aria-pressed', String(appearance.background === 'transparent'));
    for (const field of [category, border, borderColor, textColor, background, fontSize, transparent, table]) field.disabled = readOnly;
    reset.disabled = readOnly || !node.style;
    find('[data-node-image]').hidden = node.kind !== 'image';
    find('[data-node-table]').hidden = node.kind !== 'table';
    file.disabled = readOnly || !!uploading;
    remove.hidden = !node.image || readOnly;
    find('[data-image-name]').textContent = node.image?.name ?? '';
    const tabular = formatRoadmapTable(node.table ?? []);
    if (document.activeElement !== table) table.value = tabular;
  }

  category.addEventListener('input', () => {
    const node = actions.current();
    if (!node || !actions.editable()) return;
    if (category.value) node.categoryLabel = category.value;
    else delete node.categoryLabel;
    actions.changed('category');
  });
  border.addEventListener('change', () => style('borderStyle', (border.value || undefined) as RoadmapNodeStyle['borderStyle']));
  borderColor.addEventListener('input', () => style('borderColor', borderColor.value));
  textColor.addEventListener('input', () => style('textColor', textColor.value));
  background.addEventListener('input', () => style('background', background.value));
  transparent.addEventListener('click', () => style('background', 'transparent'));
  fontSize.addEventListener('change', () => {
    const value = fontSize.valueAsNumber;
    style('fontSize', Number.isFinite(value) ? Math.round(Math.min(roadmapFontSize.max, Math.max(roadmapFontSize.min, value))) : undefined);
    const node = actions.current();
    if (node) fontSize.value = String(roadmapNodeAppearance(node).fontSize);
  });
  reset.addEventListener('click', () => {
    const node = actions.current();
    if (!node || !actions.editable()) return;
    delete node.style;
    actions.changed('appearance');
    update(node, false);
  });
  file.addEventListener('change', async () => {
    const node = actions.current(), selected = file.files?.[0];
    file.value = '';
    if (!node || !selected || !actions.editable() || uploading) return;
    uploading = node.id;
    file.disabled = true;
    imageMessage.textContent = 'Uploading image…';
    try {
      await actions.upload(node, selected);
      if (nodeId === node.id) imageMessage.textContent = '';
    } catch (error) {
      if (nodeId === node.id) imageMessage.textContent = (error as Error).message;
    } finally {
      uploading = undefined;
      const current = actions.current();
      if (current) update(current, !actions.editable());
    }
  });
  remove.addEventListener('click', () => {
    const node = actions.current();
    if (!node || !actions.editable()) return;
    delete node.image;
    actions.changed('image');
    update(node, false);
  });
  table.addEventListener('input', () => {
    const node = actions.current();
    if (!node || !actions.editable()) return;
    try {
      const data = parseRoadmapTable(table.value);
      if (data.length) node.table = data;
      else delete node.table;
      tableMessage.textContent = tableHint;
      actions.changed('table');
    } catch (error) { tableMessage.textContent = (error as Error).message; }
  });
  return update;
}
