import { roadmapNodeAppearance } from '../data/roadmap-appearance';
import { anchorPoint, roadmapAnchorStops } from '../data/roadmap-geometry';
import { roadmapImageUrl, roadmapNodeTitle, roadmapSides, type RoadmapNode } from '../data/roadmaps';
import { element } from '../scripts/render-record';

function button(className: string, label = '') {
  const control = element('button', className, label);
  control.type = 'button';
  return control;
}

export function createRoadmapCard(id: string) {
  const slot = element('div', 'roadmap-node-slot');
  const control = button('roadmap-node');
  control.dataset.node = id;
  const header = element('span', 'roadmap-node-header');
  const title = element('strong'), category = element('small');
  header.append(title, category);
  const body = element('span', 'roadmap-node-content');
  const notes = element('span', 'roadmap-node-notes');
  const image = element('img', 'roadmap-node-image');
  image.draggable = false;
  const table = element('span', 'roadmap-node-table');
  body.append(image, table, notes);
  control.append(header, body);
  const ports = element('span', 'roadmap-ports');
  for (const side of roadmapSides) for (const offset of roadmapAnchorStops) {
    const port = button('roadmap-port');
    const at = anchorPoint({ x: 0, y: 0, width: 100, height: 100 }, { side, offset });
    port.dataset.port = side;
    port.dataset.offset = String(offset);
    port.dataset.node = id;
    port.tabIndex = -1;
    port.style.left = at.x + '%';
    port.style.top = at.y + '%';
    port.setAttribute('aria-label', 'Connect from ' + side + ' anchor');
    ports.append(port);
  }
  const resize = button('roadmap-node-resize');
  resize.dataset.node = id;
  const toggle = button('roadmap-subdiagram-toggle');
  const drawer = element('section', 'roadmap-inline-diagram');
  drawer.id = 'roadmap-subdiagram-' + id;
  toggle.setAttribute('aria-controls', drawer.id);
  const head = element('header');
  const grip = button('roadmap-drawer-grip', '⠿');
  grip.dataset.drawer = id;
  grip.title = 'Move subdiagram';
  grip.setAttribute('aria-label', 'Move subdiagram');
  const caption = element('span');
  const open = button('', 'Open subdiagram');
  head.append(grip, caption, open);
  drawer.append(head);
  slot.append(control, ports, resize, toggle, drawer);
  return { slot, button: control, header, title, category, body, notes, image, table, resize, toggle, drawer, grip, caption, open,
    renderedTable: undefined as string[][] | undefined };
}

export function paintRoadmapCard(card: ReturnType<typeof createRoadmapCard>, node: RoadmapNode, selected: boolean) {
  const style = roadmapNodeAppearance(node);
  card.button.dataset.kind = node.kind;
  card.button.setAttribute('aria-label', roadmapNodeTitle(node));
  card.button.setAttribute('aria-pressed', String(selected));
  const properties = {
    'node-background': style.background, 'node-border': style.borderColor, 'node-border-style': style.borderStyle,
    'node-border-width': style.borderWidth + 'px', 'node-border-start': style.borderStart + 'px',
    'node-border-leading': style.borderStartColor, 'node-title-ink': style.titleColor, 'node-category-ink': style.categoryColor,
    'node-notes-ink': style.textColor, 'node-font-size': style.fontSize + 'px',
  };
  for (const [key, value] of Object.entries(properties)) card.button.style.setProperty('--' + key, value);
  card.header.hidden = !style.title && !style.category;
  card.title.textContent = style.title;
  card.category.textContent = style.category;
  card.category.hidden = !style.category;
  card.notes.textContent = node.text;
  const image = node.kind === 'image' ? node.image : undefined;
  card.image.hidden = !image;
  if (image) {
    const url = roadmapImageUrl(image.id);
    if (card.image.getAttribute('src') !== url) card.image.src = url;
    card.image.alt = image.name;
  } else card.image.removeAttribute('src');
  const table = node.kind === 'table' ? node.table : undefined;
  card.table.hidden = !table?.length;
  if (table !== card.renderedTable) {
    card.table.replaceChildren();
    if (table?.length) {
      const columns = Math.max(1, ...table.map((row) => row.length));
      card.table.style.setProperty('--roadmap-columns', String(columns));
      table.forEach((row, index) => {
        for (let column = 0; column < columns; column++) {
          const value = row[column] ?? '';
          const cell = element('span', index === 0 ? 'roadmap-table-heading' : '', value);
          if (value) cell.title = value;
          card.table.append(cell);
        }
      });
    }
    card.renderedTable = table;
  }
  card.body.toggleAttribute('data-has-media', !!image || !!table?.length);
}
