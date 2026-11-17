const root = document.documentElement;
const body = document.body;
const isWorld = body.dataset.page === 'city';
const menu = document.querySelector<HTMLDialogElement>('#directory-dialog');
const record = document.querySelector<HTMLDialogElement>('#place-dialog');
const panels = [...document.querySelectorAll<HTMLElement>('[data-place-panel]')];
const locations = [...document.querySelectorAll<HTMLAnchorElement>('.world-location')];
const landscape = document.querySelector<HTMLElement>('#world-landscape');
const hotspotLayer = document.querySelector<HTMLElement>('#world-hotspots');
const titleScreen = document.querySelector<HTMLElement>('.title-screen');
const enterButton = document.querySelector<HTMLButtonElement>('#enter-world');
let selected = 0;
let lastTrigger: HTMLElement | null = null;
let menuTrigger: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout>;

function notify(message: string) {
  const toast = document.querySelector<HTMLElement>('#toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
}

function syncPhase() {
  const night = root.dataset.theme !== 'day';
  document.querySelectorAll('[data-phase-name]').forEach((element) => { element.textContent = night ? 'NIGHTFALL' : 'DAYBREAK'; });
  document.querySelector('#phase-toggle')?.setAttribute('aria-label', night ? 'Switch to daylight' : 'Switch to nightfall');
  const caption = document.querySelector('[data-phase-caption]');
  if (caption) caption.textContent = night ? 'The last light stays.' : 'The silence takes root.';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', night ? '#090d10' : '#dce0dd');
}
function cyclePhase() {
  root.dataset.theme = root.dataset.theme === 'day' ? 'night' : 'day';
  try { localStorage.setItem('wnight-phase', root.dataset.theme); } catch {}
  syncPhase();
}
document.querySelectorAll('[data-cycle-phase]').forEach((button) => button.addEventListener('click', cyclePhase));
syncPhase();

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionButton = document.querySelector<HTMLButtonElement>('#motion-toggle');
function syncMotion() {
  const label = document.querySelector('#motion-label');
  if (label) label.textContent = reducedMotion.matches ? 'SYSTEM REDUCED' : root.dataset.motion === 'reduced' ? 'OFF' : 'ON';
  if (motionButton) motionButton.disabled = reducedMotion.matches;
}
motionButton?.addEventListener('click', () => {
  root.dataset.motion = root.dataset.motion === 'reduced' ? 'full' : 'reduced';
  try { localStorage.setItem('wnight-motion', root.dataset.motion); } catch {}
  syncMotion();
});
reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) root.dataset.motion = 'reduced'; syncMotion(); });
syncMotion();

function updateCamera() {
  if (!landscape) return;
  const width = document.querySelector<HTMLElement>('.game-world')?.clientWidth ?? innerWidth;
  const worldWidth = landscape.getBoundingClientRect().width;
  let pan = 0;
  if (body.dataset.mode === 'world') {
    const x = Number(locations[selected]?.dataset.x ?? .5);
    pan = -(x - .5) * worldWidth;
  } else if (width < 800) {
    pan = width * .28 - worldWidth * .2;
  }
  const limit = Math.max(0, (worldWidth - width) / 2);
  landscape.style.setProperty('--world-pan', `${Math.max(-limit, Math.min(limit, pan)).toFixed(1)}px`);
}

function selectLocation(index: number, focus = false) {
  if (!locations.length) return;
  selected = (index + locations.length) % locations.length;
  const current = locations[selected];
  locations.forEach((element, i) => {
    element.classList.toggle('is-selected', i === selected);
    if (i === selected) element.setAttribute('aria-current', 'location');
    else element.removeAttribute('aria-current');
  });
  document.querySelectorAll<HTMLElement>('[data-compass]').forEach((element) => element.classList.toggle('is-selected', element.dataset.compass === current.dataset.place));
  const fields = { 'selected-name': current.dataset.name, 'selected-summary': current.dataset.summary, 'selected-number': `${current.dataset.number} / 06`, 'location-counter': `${current.dataset.number} — 06` };
  for (const [id, value] of Object.entries(fields)) { const element = document.getElementById(id); if (element) element.textContent = value ?? ''; }
  updateCamera();
  if (focus) current.focus({ preventScroll: true });
}

function setMode(mode: 'title' | 'world', focus = false) {
  if (!isWorld) return;
  body.dataset.mode = mode;
  if (titleScreen) titleScreen.inert = mode === 'world';
  if (hotspotLayer) { hotspotLayer.inert = mode !== 'world'; hotspotLayer.setAttribute('aria-hidden', String(mode !== 'world')); }
  updateCamera();
  if (focus && mode === 'title') enterButton?.focus({ preventScroll: true });
  else if (focus) locations[selected]?.focus({ preventScroll: true });
}
enterButton?.addEventListener('click', () => { setMode('world'); selectLocation(selected, true); });
document.querySelector('#previous-location')?.addEventListener('click', () => selectLocation(selected - 1));
document.querySelector('#next-location')?.addEventListener('click', () => selectLocation(selected + 1));

function openRecord(id: string, updateHash = true) {
  const panel = panels.find((element) => element.dataset.placePanel === id);
  if (!panel || !record) return;
  if (!record.open) lastTrigger = menu?.open ? menuTrigger : document.activeElement as HTMLElement | null;
  menu?.close();
  const index = locations.findIndex((element) => element.dataset.place === id);
  if (isWorld) { setMode('world'); if (index >= 0) selectLocation(index); }
  panels.forEach((element) => { element.hidden = element !== panel; });
  for (const [target, key] of [['active-place-name', 'name'], ['active-place-number', 'number'], ['active-place-summary', 'summary']]) {
    const element = document.getElementById(target);
    if (element) element.textContent = panel.dataset[key] ?? '';
  }
  const sourceIcon = panel.querySelector('.panel-icon');
  const emblem = document.querySelector('#dialog-emblem');
  if (sourceIcon && emblem) emblem.replaceChildren(...[...sourceIcon.childNodes].map((node) => node.cloneNode(true)));
  record.style.setProperty('--place-accent', panel.dataset.accent ?? '#b7b3a8');
  if (!record.open) record.showModal();
  const scroller = record.querySelector<HTMLElement>('.record-scroll');
  if (scroller) scroller.scrollTop = 0;
  if (isWorld && updateHash) history.replaceState(null, '', `#${id}`);
}
document.querySelectorAll('[data-close-place]').forEach((button) => button.addEventListener('click', () => record?.close()));
record?.addEventListener('close', () => {
  if (isWorld && panels.some((panel) => `#${panel.dataset.placePanel}` === location.hash)) history.replaceState(null, '', location.pathname + location.search);
  if (lastTrigger?.isConnected && !lastTrigger.closest('[inert]')) lastTrigger.focus({ preventScroll: true });
  else if (isWorld) locations[selected]?.focus({ preventScroll: true });
});

function openMenu(trigger: HTMLElement | null = null) {
  if (!menu) return;
  menuTrigger = trigger ?? document.activeElement as HTMLElement | null;
  const title = document.querySelector('#directory-title');
  if (title) title.textContent = isWorld && body.dataset.mode === 'world' ? 'Paused' : 'Options';
  const resumeLabel = document.querySelector('#resume-label');
  if (resumeLabel) resumeLabel.textContent = isWorld && body.dataset.mode === 'world' ? 'Resume' : 'Return';
  menu.showModal();
}
document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => openMenu(button)));
document.querySelector('#close-directory')?.addEventListener('click', () => menu?.close());
document.querySelector('#resume-world')?.addEventListener('click', () => menu?.close());
document.querySelector('#return-title')?.addEventListener('click', () => {
  menu?.close();
  record?.close();
  history.replaceState(null, '', location.pathname + location.search);
  setMode('title', true);
});
for (const dialog of [record, menu]) dialog?.addEventListener('click', (event) => {
  const rect = dialog.getBoundingClientRect();
  if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
});

if (isWorld) {
  document.querySelectorAll<HTMLElement>('a[data-place]').forEach((link) => link.addEventListener('click', (event) => { event.preventDefault(); openRecord(link.dataset.place ?? 'about'); }));
  locations.forEach((location, index) => location.addEventListener('focus', () => selectLocation(index)));
  document.querySelector('#inspect-location')?.addEventListener('click', () => openRecord(locations[selected]?.dataset.place ?? 'about'));
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || record?.open || menu?.open) return;
    if ((event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    if (key === 't') { event.preventDefault(); cyclePhase(); }
    else if (key === 'escape') { event.preventDefault(); openMenu(); }
    else if (body.dataset.mode === 'world') {
      if (key === 'arrowright' || key === 'arrowdown' || key === 'd') { event.preventDefault(); selectLocation(selected + 1, true); }
      else if (key === 'arrowleft' || key === 'arrowup' || key === 'a') { event.preventDefault(); selectLocation(selected - 1, true); }
      else if (key === 'e') { event.preventDefault(); openRecord(locations[selected]?.dataset.place ?? 'about'); }
    }
  });
  const syncHash = () => {
    const id = location.hash.slice(1);
    if (panels.some((panel) => panel.dataset.placePanel === id)) openRecord(id, false);
    else if (record?.open) record.close();
  };
  selectLocation(0);
  setMode('title');
  syncHash();
  window.addEventListener('hashchange', syncHash);
  window.addEventListener('resize', updateCamera, { passive: true });
}

document.querySelector('#copy-place-link')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); notify('Record link copied.'); }
  catch { notify('Copy the link from your browser address bar.'); }
});
