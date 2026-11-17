const root = document.documentElement;
const themeButton = document.querySelector<HTMLButtonElement>('#theme-toggle');

function syncThemeButton() {
  const night = root.dataset.theme === 'night';
  themeButton?.setAttribute('aria-label', night ? '切换至白昼模式' : '切换至夜晚模式');
  themeButton?.setAttribute('aria-pressed', String(night));
}
syncThemeButton();
themeButton?.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'night' ? 'day' : 'night';
  try { localStorage.setItem('wnight-theme', root.dataset.theme); } catch { /* Storage may be unavailable. */ }
  syncThemeButton();
});

const placeDialog = document.querySelector<HTMLDialogElement>('#place-dialog');
const directoryDialog = document.querySelector<HTMLDialogElement>('#directory-dialog');
const panels = [...document.querySelectorAll<HTMLElement>('[data-place-panel]')];
const isCityPage = document.body.dataset.page === 'city';
let lastTrigger: HTMLElement | null = null;
let directoryTrigger: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout>;

function toast(message: string) {
  const element = document.querySelector<HTMLElement>('#toast');
  if (!element) return;
  clearTimeout(toastTimer);
  element.textContent = message;
  element.classList.add('visible');
  toastTimer = setTimeout(() => element.classList.remove('visible'), 2600);
}

function openPlace(id: string, updateHash = true) {
  const panel = panels.find((item) => item.dataset.placePanel === id);
  if (!panel || !placeDialog) return;
  if (!placeDialog.open) lastTrigger = directoryDialog?.open ? directoryTrigger : document.activeElement as HTMLElement | null;
  directoryDialog?.close();
  panels.forEach((item) => { item.hidden = item !== panel; });
  const name = document.querySelector<HTMLElement>('#active-place-name');
  const number = document.querySelector<HTMLElement>('#active-place-number');
  const summary = document.querySelector<HTMLElement>('#active-place-summary');
  const emblem = document.querySelector<HTMLElement>('#dialog-emblem');
  if (name) name.textContent = panel.dataset.name ?? '';
  if (number) number.textContent = panel.dataset.number ?? '';
  if (summary) summary.textContent = panel.dataset.summary ?? '';
  const sourceIcon = panel.querySelector('.panel-icon');
  if (emblem && sourceIcon) emblem.replaceChildren(...[...sourceIcon.childNodes].map((node) => node.cloneNode(true)));
  placeDialog.style.setProperty('--place-accent', panel.dataset.accent ?? '#698d86');
  if (!placeDialog.open) placeDialog.showModal();
  const scroller = placeDialog.querySelector<HTMLElement>('.dialog-scroll');
  if (scroller) scroller.scrollTop = 0;
  if (updateHash) history.replaceState(null, '', `#${id}`);
}

function closePlace() { placeDialog?.close(); }
document.querySelectorAll('[data-close-place]').forEach((button) => button.addEventListener('click', closePlace));
placeDialog?.addEventListener('close', () => {
  if (isCityPage && panels.some((panel) => `#${panel.dataset.placePanel}` === location.hash)) history.replaceState(null, '', location.pathname + location.search);
  if (lastTrigger?.isConnected) lastTrigger.focus({ preventScroll: true });
});

for (const dialog of [placeDialog, directoryDialog]) {
  dialog?.addEventListener('click', (event) => {
    const box = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) dialog.close();
  });
}

document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => {
  directoryTrigger = button;
  directoryDialog?.showModal();
}));
document.querySelector('#close-directory')?.addEventListener('click', () => directoryDialog?.close());

if (isCityPage) {
  document.querySelectorAll<HTMLElement | SVGElement>('a[data-place]').forEach((link) => {
    link.addEventListener('click', (event) => { event.preventDefault(); openPlace(link.dataset.place ?? 'about'); });
  });
  const caption = document.querySelector<HTMLElement>('#map-caption');
  document.querySelectorAll<SVGElement>('.map-place').forEach((link) => {
    const panel = panels.find((item) => item.dataset.placePanel === link.dataset.place);
    const highlight = () => { if (caption && panel) caption.textContent = `${panel.dataset.name} · ${panel.dataset.summary}`; };
    const reset = () => { if (caption) caption.textContent = '点击一座建筑，打开一页故事。'; };
    link.addEventListener('pointerenter', highlight);
    link.addEventListener('pointerleave', reset);
    link.addEventListener('focus', highlight);
    link.addEventListener('blur', reset);
  });
  const hashId = location.hash.slice(1);
  if (panels.some((panel) => panel.dataset.placePanel === hashId)) openPlace(hashId, false);
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (panels.some((panel) => panel.dataset.placePanel === id)) openPlace(id, false);
    else closePlace();
  });
}

document.querySelector('#copy-place-link')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); toast('这一页的地址，已经复制好了。'); }
  catch { toast('暂时无法复制，请使用浏览器地址栏中的链接。'); }
});

const viewport = document.querySelector<HTMLElement>('#map-viewport');
const layer = document.querySelector<SVGGElement>('.scene-layer');
const zoomLabel = document.querySelector<HTMLElement>('#zoom-value');
let zoom = 1;
let offsetX = 0;
let offsetY = 0;
let drag: { x: number; y: number; offsetX: number; offsetY: number } | null = null;

function renderMap() {
  if (!layer || !viewport) return;
  offsetX = Math.max(-600 * (zoom - 1), Math.min(600 * (zoom - 1), offsetX));
  offsetY = Math.max(-440 * (zoom - 1), Math.min(440 * (zoom - 1), offsetY));
  layer.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${zoom})`;
  viewport.dataset.zoomed = String(zoom > 1);
  if (zoomLabel) zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  const out = document.querySelector<HTMLButtonElement>('#zoom-out');
  const inside = document.querySelector<HTMLButtonElement>('#zoom-in');
  if (out) out.disabled = zoom <= 1;
  if (inside) inside.disabled = zoom >= 1.6;
}
document.querySelector('#zoom-in')?.addEventListener('click', () => { zoom = Math.min(1.6, +(zoom + .15).toFixed(2)); renderMap(); });
document.querySelector('#zoom-out')?.addEventListener('click', () => { zoom = Math.max(1, +(zoom - .15).toFixed(2)); renderMap(); });
document.querySelector('#zoom-reset')?.addEventListener('click', () => { zoom = 1; offsetX = 0; offsetY = 0; renderMap(); });
viewport?.addEventListener('pointerdown', (event) => {
  if (zoom <= 1 || event.button !== 0 || (event.target as Element).closest('a')) return;
  drag = { x: event.clientX, y: event.clientY, offsetX, offsetY };
  viewport.setPointerCapture(event.pointerId);
  viewport.classList.add('dragging');
});
viewport?.addEventListener('pointermove', (event) => {
  if (!drag) return;
  offsetX = drag.offsetX + (event.clientX - drag.x) * 1200 / viewport.clientWidth;
  offsetY = drag.offsetY + (event.clientY - drag.y) * 1200 / viewport.clientWidth;
  renderMap();
});
const stopDrag = () => { drag = null; viewport?.classList.remove('dragging'); };
viewport?.addEventListener('pointerup', stopDrag);
viewport?.addEventListener('pointercancel', stopDrag);
renderMap();
