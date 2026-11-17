import { OrbitController, type OrbitSelection } from './orbit-controller';

const root = document.documentElement;
const body = document.body;
const isWorld = body.dataset.page === 'city';
const events = new AbortController();
const eventOptions = { signal: events.signal };
const menu = document.querySelector<HTMLDialogElement>('#directory-dialog');
const record = document.querySelector<HTMLDialogElement>('#place-dialog');
const panels = [...document.querySelectorAll<HTMLElement>('[data-place-panel]')];
const orbitRoot = document.querySelector<HTMLElement>('#celestial-orbit');
const titleScreen = document.querySelector<HTMLElement>('.title-screen');
const orbitInterface = document.querySelector<HTMLElement>('.orbital-interface');
const enterButton = document.querySelector<HTMLButtonElement>('#enter-world');
const sidebar = document.querySelector<HTMLElement>('#module-sidebar');
const sidebarToggle = document.querySelector<HTMLButtonElement>('#module-toggle');
const scrim = document.querySelector<HTMLButtonElement>('#sidebar-scrim');
let orbit: OrbitController | null = null;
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
  document.querySelector('#phase-toggle')?.setAttribute('aria-label', night ? 'Rotate to research hemisphere' : 'Rotate to after-hours hemisphere');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', night ? '#090d10' : '#dce0dd');
}

function applyPhase(phase: 'night' | 'day') {
  if (root.dataset.theme !== phase) {
    root.dataset.theme = phase;
    try { localStorage.setItem('wnight-phase', phase); } catch {}
  }
  syncPhase();
}

function cyclePhase() {
  if (orbit) orbit.flipPhase();
  else applyPhase(root.dataset.theme === 'day' ? 'night' : 'day');
}
document.querySelectorAll('[data-cycle-phase]').forEach((button) => button.addEventListener('click', cyclePhase, eventOptions));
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
  if (root.dataset.motion === 'reduced') orbit?.settle();
  syncMotion();
}, eventOptions);
reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) { root.dataset.motion = 'reduced'; orbit?.settle(); } syncMotion(); }, eventOptions);
syncMotion();

function showSelection(current: OrbitSelection) {
  applyPhase(current.phase);
  const fields = {
    'selected-name': current.name,
    'selected-summary': current.summary,
    'selected-number': `${current.number} / 12`,
    'location-counter': `${String(current.slot + 1).padStart(2, '0')} — 12`,
    'orbit-phase-detail': current.phaseLabel,
    'orbit-hemisphere': current.phase === 'day' ? 'DAY / RESEARCH' : 'NIGHT / AFTER HOURS',
    'orbit-phase-kind': current.phase === 'day' ? 'SOLAR / RESEARCH' : 'LUNAR / AFTER HOURS',
    'orbit-announcement': `${current.phase === 'day' ? 'Research' : 'After hours'}: ${current.name}.`,
  };
  for (const [id, value] of Object.entries(fields)) { const element = document.getElementById(id); if (element) element.textContent = value; }
  document.querySelectorAll<HTMLElement>('[data-compass]').forEach((element) => element.classList.toggle('is-selected', element.dataset.compass === current.id));
  document.querySelectorAll<HTMLElement>('[data-select-module]').forEach((element) => {
    if (element.dataset.selectModule === current.id) element.setAttribute('aria-current', 'location');
    else element.removeAttribute('aria-current');
  });
}

function setMode(mode: 'title' | 'world', focus = false) {
  if (!isWorld) return;
  body.dataset.mode = mode;
  if (titleScreen) { titleScreen.inert = mode === 'world'; titleScreen.setAttribute('aria-hidden', String(mode === 'world')); }
  if (orbitInterface) { orbitInterface.inert = mode !== 'world'; orbitInterface.setAttribute('aria-hidden', String(mode !== 'world')); }
  orbit?.resize();
  if (focus) (mode === 'title' ? enterButton : orbitRoot)?.focus({ preventScroll: true });
}

function setSidebar(open: boolean, focusOrbit = false) {
  if (!sidebar) return;
  body.dataset.sidebar = open ? 'open' : 'closed';
  sidebar.inert = !open;
  sidebar.setAttribute('aria-hidden', String(!open));
  sidebarToggle?.setAttribute('aria-expanded', String(open));
  sidebarToggle?.setAttribute('aria-label', open ? 'Close module index' : 'Open module index');
  if (scrim) scrim.hidden = !open;
  if (open) {
    orbit?.settle();
    const active = sidebar.querySelector<HTMLElement>('[aria-current]') ?? sidebar.querySelector<HTMLElement>('button');
    active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else if (focusOrbit) orbitRoot?.focus({ preventScroll: true });
}
sidebarToggle?.addEventListener('click', () => setSidebar(body.dataset.sidebar !== 'open'), eventOptions);
document.querySelector('#close-module-sidebar')?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus({ preventScroll: true }); }, eventOptions);
scrim?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus({ preventScroll: true }); }, eventOptions);
document.querySelectorAll<HTMLElement>('[data-select-module]').forEach((link) => link.addEventListener('click', (event) => {
  event.preventDefault();
  setMode('world');
  orbit?.selectModule(link.dataset.selectModule ?? 'about');
  setSidebar(false, true);
}, eventOptions));

function openRecord(id: string, updateHash = true) {
  if (id === 'updates') id = 'journal';
  const panel = panels.find((element) => element.dataset.placePanel === id);
  if (!panel || !record) return;
  if (!record.open) lastTrigger = menu?.open ? menuTrigger : document.activeElement as HTMLElement | null;
  menu?.close();
  setSidebar(false);
  if (isWorld) { setMode('world'); orbit?.selectModule(id, true); }
  panels.forEach((element) => { element.hidden = element !== panel; });
  for (const [target, key] of [['active-place-name', 'name'], ['active-place-number', 'number'], ['active-place-summary', 'summary']]) {
    const element = document.getElementById(target);
    if (element) element.textContent = panel.dataset[key] ?? '';
  }
  const sourceIcon = panel.querySelector('.panel-icon');
  const realm = document.querySelector('#record-realm');
  if (realm) realm.textContent = panel.dataset.phase === 'day' ? 'DAY / RESEARCH' : 'NIGHT / AFTER HOURS';
  const emblem = document.querySelector('#dialog-emblem');
  if (sourceIcon && emblem) emblem.replaceChildren(...[...sourceIcon.childNodes].map((node) => node.cloneNode(true)));
  record.style.setProperty('--place-accent', panel.dataset.accent ?? '#b7b3a8');
  if (!record.open) record.showModal();
  const scroller = record.querySelector<HTMLElement>('.record-scroll');
  if (scroller) scroller.scrollTop = 0;
  if (isWorld && updateHash) history.replaceState(null, '', `#${id}`);
}
document.querySelectorAll('[data-close-place]').forEach((button) => button.addEventListener('click', () => record?.close(), eventOptions));
record?.addEventListener('close', () => {
  if (isWorld && panels.some((panel) => `#${panel.dataset.placePanel}` === location.hash)) history.replaceState(null, '', location.pathname + location.search);
  if (lastTrigger?.isConnected && !lastTrigger.closest('[inert]')) lastTrigger.focus({ preventScroll: true });
  else if (isWorld) orbitRoot?.focus({ preventScroll: true });
}, eventOptions);

function openMenu(trigger: HTMLElement | null = null) {
  if (!menu) return;
  orbit?.settle();
  setSidebar(false);
  menuTrigger = trigger ?? document.activeElement as HTMLElement | null;
  const title = document.querySelector('#directory-title');
  if (title) title.textContent = isWorld && body.dataset.mode === 'world' ? 'Paused' : 'Options';
  const resumeLabel = document.querySelector('#resume-label');
  if (resumeLabel) resumeLabel.textContent = isWorld && body.dataset.mode === 'world' ? 'Resume' : 'Return';
  menu.showModal();
}
document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => openMenu(button), eventOptions));
document.querySelector('#close-directory')?.addEventListener('click', () => menu?.close(), eventOptions);
document.querySelector('#resume-world')?.addEventListener('click', () => menu?.close(), eventOptions);
document.querySelector('#return-title')?.addEventListener('click', () => {
  menu?.close(); record?.close(); setSidebar(false);
  history.replaceState(null, '', location.pathname + location.search);
  setMode('title', true);
}, eventOptions);
for (const dialog of [record, menu]) dialog?.addEventListener('click', (event) => {
  const rect = dialog.getBoundingClientRect();
  if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
}, eventOptions);

if (isWorld && orbitRoot) {
  orbit = new OrbitController(orbitRoot, {
    initialPhase: root.dataset.theme === 'day' ? 'day' : 'night',
    reducedMotion: () => root.dataset.motion === 'reduced' || reducedMotion.matches,
    onChange: showSelection,
    onOpen: (current) => openRecord(current.id),
  });
  setMode('world');
  setSidebar(false);
  enterButton?.addEventListener('click', () => setMode('world', true), eventOptions);
  document.querySelector('#previous-location')?.addEventListener('click', () => orbit?.step(-1), eventOptions);
  document.querySelector('#next-location')?.addEventListener('click', () => orbit?.step(1), eventOptions);
  document.querySelector('#inspect-location')?.addEventListener('click', () => orbit?.activate(), eventOptions);
  document.querySelectorAll<HTMLElement>('a[data-place]').forEach((link) => link.addEventListener('click', (event) => { event.preventDefault(); openRecord(link.dataset.place ?? 'about'); }, eventOptions));

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || record?.open || menu?.open) return;
    const key = event.key.toLowerCase();
    if (body.dataset.sidebar === 'open') {
      if (key === 'escape' || key === 'm') { event.preventDefault(); setSidebar(false); sidebarToggle?.focus({ preventScroll: true }); }
      else if (key === 'tab' && sidebar) {
        const focusable = [...sidebar.querySelectorAll<HTMLElement>('a, button:not(:disabled)')];
        if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0]?.focus(); }
      }
      return;
    }
    if ((event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    if (key === 't') { event.preventDefault(); cyclePhase(); }
    else if (key === 'm') { event.preventDefault(); setSidebar(true); }
    else if (key === 'escape') { event.preventDefault(); openMenu(); }
    else if (body.dataset.mode === 'world') {
      if (key === 'arrowright' || key === 'arrowdown' || key === 'd') { event.preventDefault(); orbit?.step(1); }
      else if (key === 'arrowleft' || key === 'arrowup' || key === 'a') { event.preventDefault(); orbit?.step(-1); }
      else if (key === 'e' || (key === 'enter' && event.target === orbitRoot)) { event.preventDefault(); orbit?.activate(); }
    }
  }, eventOptions);
  const syncHash = () => {
    const id = location.hash.slice(1);
    if (panels.some((panel) => panel.dataset.placePanel === id) || id === 'updates') openRecord(id, false);
    else if (record?.open) record.close();
  };
  syncHash();
  window.addEventListener('hashchange', syncHash, eventOptions);
}

document.querySelector('#copy-place-link')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); notify('Record link copied.'); }
  catch { notify('Copy the link from your browser address bar.'); }
}, eventOptions);

if (import.meta.hot) import.meta.hot.dispose(() => { events.abort(); orbit?.destroy(); clearTimeout(toastTimer); });
requestAnimationFrame(() => { root.dataset.phaseReady = 'true'; });
