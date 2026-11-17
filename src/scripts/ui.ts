import { CatController } from './cat-controller';
import { RecordStore, type RecordResult } from './record-store';
import { renderRecord } from './render-record';
import { sites } from '../lib/city-layout';

const root = document.documentElement;
const body = document.body;
const city = document.querySelector<HTMLElement>('#night-city');
const scene = document.querySelector<SVGSVGElement>('#city-scene');
const events = new AbortController();
const options = { signal: events.signal };
const menu = document.querySelector<HTMLDialogElement>('#directory-dialog');
const record = document.querySelector<HTMLDialogElement>('#place-dialog');
const content = document.querySelector<HTMLElement>('#record-content');
const sidebar = document.querySelector<HTMLElement>('#module-sidebar');
const sidebarToggle = document.querySelector<HTMLButtonElement>('#module-toggle');
const scrim = document.querySelector<HTMLButtonElement>('#sidebar-scrim');
const retry = document.querySelector<HTMLButtonElement>('#retry-visit');
const fallback = document.querySelector<HTMLAnchorElement>('#journey-fallback');
const buildings = [...document.querySelectorAll<SVGAElement>('[data-building]')];
const reducePreference = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => root.dataset.motion === 'reduced' || reducePreference.matches;
let storage: Storage | null = null;
try { storage = sessionStorage; } catch {}
const store = new RecordStore(city?.dataset.recordVersion ?? '', { storage });
const catElement = document.querySelector<SVGGElement>('#city-cat');
const cat = catElement ? new CatController(catElement, reduced) : null;
let selectedId = 'about';
let openedId = '';
let serial = 0;
let journey: AbortController | null = null;
let lastTrigger: HTMLElement | SVGAElement | null = null;
let menuTrigger: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout>;
root.dataset.theme = 'night';

function notify(message: string) {
  const toast = document.querySelector<HTMLElement>('#toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
}
function setText(id: string, value: string) { const element = document.getElementById(id); if (element) element.textContent = value; }
function status(state: string, message: string, detail: string) {
  if (!city) return;
  city.dataset.journey = state;
  setText('journey-status', message);
  setText('journey-detail', detail);
  if (retry) retry.hidden = state !== 'error';
  if (fallback) { fallback.hidden = state !== 'error'; fallback.href = `/reading/#${selectedId}`; }
}
function selectBuilding(id: string) {
  const building = buildings.find((item) => item.dataset.building === id);
  if (!building) return;
  selectedId = id;
  setText('selected-name', building.dataset.name ?? '');
  setText('selected-number', `${building.dataset.number} / 12`);
  setText('selected-summary', building.dataset.summary ?? '');
  setText('selected-district', building.dataset.district === 'research' ? 'RESEARCH' : 'AFTER HOURS');
  document.querySelectorAll<HTMLElement | SVGAElement>('[data-visit]').forEach((element) => {
    const active = element.dataset.visit === id;
    element.classList.toggle('is-selected', active);
    if (active) element.setAttribute('aria-current', 'location');
    else element.removeAttribute('aria-current');
  });
  document.querySelectorAll<HTMLElement>('[data-compass]').forEach((element) => element.classList.toggle('is-selected', element.dataset.compass === id));
}
function clearDoors() { buildings.forEach((building) => building.classList.remove('is-destination', 'is-entered')); }
function cancelJourney(message = 'Back on the street.') {
  serial++;
  journey?.abort();
  journey = null;
  cat?.cancel();
  clearDoors();
  content?.setAttribute('aria-busy', 'false');
  status('idle', message, 'Choose another window.');
}
function setSidebar(open: boolean, focusMap = false) {
  if (!sidebar) return;
  body.dataset.sidebar = open ? 'open' : 'closed';
  sidebar.inert = !open;
  sidebar.setAttribute('aria-hidden', String(!open));
  sidebarToggle?.setAttribute('aria-expanded', String(open));
  sidebarToggle?.setAttribute('aria-label', open ? 'Close module index' : 'Open module index');
  if (scrim) scrim.hidden = !open;
  if (open) {
    const active = sidebar.querySelector<HTMLElement>('[aria-current]') ?? sidebar.querySelector<HTMLElement>('button');
    active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest' });
  } else if (focusMap) scene?.focus({ preventScroll: true });
}

async function visit(id: string, refresh = false) {
  const site = sites.find((item) => item.id === id);
  if (!city || !site || !cat || !record || !content) return;
  const ticket = ++serial;
  journey?.abort();
  cat.cancel();
  journey = new AbortController();
  const signal = journey.signal;
  const current = () => ticket === serial && !signal.aborted && !events.signal.aborted;
  lastTrigger = document.activeElement as HTMLElement | SVGAElement | null;
  selectBuilding(id);
  clearDoors();
  const building = buildings.find((item) => item.dataset.building === id)!;
  building.classList.add('is-destination');
  status('travelling', 'On my way.', `${building.dataset.name} is waiting.`);
  if (record.open) record.close();
  menu?.close();
  setSidebar(false);
  content.setAttribute('aria-busy', 'true');
  let loaded = false;
  // The real content request and the street journey start together. Only this ticket can open a room.
  const load = store.load(id, refresh).then((value) => { loaded = true; return { ok: true as const, value }; }, (error: unknown) => {
    if (import.meta.env.DEV) console.warn('Room request failed.', error);
    return { ok: false as const };
  });
  const walk = cat.travelTo(site, signal).then((arrived) => {
    if (arrived && current() && !loaded) status('waiting', 'Waiting at the door.', 'The room will open when it is ready.');
    return arrived;
  });
  const [arrived, result] = await Promise.all([walk, load]);
  if (!current() || !arrived) return;
  if (!result.ok) {
    content.setAttribute('aria-busy', 'false');
    status('error', 'This room is unavailable.', 'Try again, or use the text index.');
    return;
  }
  status('entering', 'Come in.', 'The light is on.');
  const entered = await cat.enter(site, signal);
  if (!current() || !entered) return;
  showRecord(result.value);
}
function showRecord(result: RecordResult) {
  if (!record || !content || !city) return;
  const data = result.record;
  renderRecord(data, content);
  content.scrollTop = 0;
  content.setAttribute('aria-busy', 'false');
  setText('active-place-name', data.name);
  setText('active-place-number', data.number);
  setText('active-place-summary', data.summary);
  setText('dialog-emblem', data.number);
  setText('record-realm', data.district === 'research' ? 'RESEARCH QUARTER' : 'AFTER HOURS');
  record.style.setProperty('--place-accent', data.accent);
  city.dataset.loadSource = result.source;
  buildings.find((item) => item.dataset.building === data.id)?.classList.add('is-entered');
  openedId = data.id;
  status('inside', `Inside ${data.name}.`, 'A room of your own.');
  history.replaceState(null, '', `#${data.id}`);
  record.showModal();
}

for (const link of document.querySelectorAll<HTMLElement | SVGAElement>('[data-visit]')) {
  link.addEventListener('click', (event) => {
    if (event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return;
    event.preventDefault();
    void visit(link.dataset.visit ?? 'about');
  }, options);
  const prefetch = () => {
    if (!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) store.prefetch(link.dataset.visit ?? 'about');
  };
  link.addEventListener('pointerenter', prefetch, options);
  link.addEventListener('focus', prefetch, options);
}
sidebarToggle?.addEventListener('click', () => setSidebar(body.dataset.sidebar !== 'open'), options);
document.querySelector('#close-module-sidebar')?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus(); }, options);
scrim?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus(); }, options);
document.querySelector('#inspect-location')?.addEventListener('click', () => { void visit(selectedId); }, options);
retry?.addEventListener('click', () => { void visit(selectedId, true); }, options);
document.querySelector('#refresh-record')?.addEventListener('click', () => { void visit(openedId, true); }, options);
document.querySelectorAll('[data-close-place]').forEach((button) => button.addEventListener('click', () => record?.close(), options));
record?.addEventListener('close', () => {
  if (buildings.some((item) => `#${item.dataset.building}` === location.hash)) history.replaceState(null, '', location.pathname + location.search);
  if (city?.dataset.journey !== 'inside') return;
  status('idle', 'Back on the street.', 'Another door, another thought.');
  clearDoors();
  void cat?.leave();
  if (lastTrigger?.isConnected && !lastTrigger.closest('[inert]') && !lastTrigger.closest('dialog')) lastTrigger.focus({ preventScroll: true });
  else scene?.focus({ preventScroll: true });
}, options);

function openMenu(trigger?: HTMLElement) {
  if (!menu) return;
  if (city && ['travelling', 'waiting', 'entering', 'error'].includes(city.dataset.journey ?? '')) cancelJourney('The walk can wait.');
  setSidebar(false);
  menuTrigger = trigger ?? document.activeElement as HTMLElement | null;
  setText('directory-title', city ? 'Paused' : 'Options');
  body.dataset.paused = 'true';
  menu.showModal();
}
document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => openMenu(button), options));
document.querySelector('#close-directory')?.addEventListener('click', () => menu?.close(), options);
document.querySelector('#resume-world')?.addEventListener('click', () => menu?.close(), options);
menu?.addEventListener('close', () => { body.dataset.paused = 'false'; if (city?.dataset.journey === 'idle') menuTrigger?.focus({ preventScroll: true }); }, options);
for (const dialog of [menu, record]) dialog?.addEventListener('click', (event) => {
  const box = dialog.getBoundingClientRect();
  if (event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) dialog.close();
}, options);

const motionButton = document.querySelector<HTMLButtonElement>('#motion-toggle');
function syncMotion() {
  setText('motion-label', reducePreference.matches ? 'SYSTEM REDUCED' : root.dataset.motion === 'reduced' ? 'OFF' : 'ON');
  if (motionButton) motionButton.disabled = reducePreference.matches;
}
motionButton?.addEventListener('click', () => {
  root.dataset.motion = root.dataset.motion === 'reduced' ? 'full' : 'reduced';
  try { localStorage.setItem('wnight-motion', root.dataset.motion); } catch {}
  syncMotion();
}, options);
reducePreference.addEventListener('change', syncMotion, options);
syncMotion();

if (city) {
  setSidebar(false);
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || record?.open || menu?.open || (event.target as Element).closest('input,textarea,[contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    if (body.dataset.sidebar === 'open') {
      if (key === 'escape' || key === 'm') { event.preventDefault(); setSidebar(false); sidebarToggle?.focus(); }
      else if (key === 'tab' && sidebar) {
        const focusable = [...sidebar.querySelectorAll<HTMLElement>('button,a')];
        if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0]?.focus(); }
      }
      return;
    }
    if (key === 'escape') {
      event.preventDefault();
      if (['travelling', 'waiting', 'entering', 'error'].includes(city.dataset.journey ?? '')) cancelJourney('Route cancelled.');
      else openMenu();
    } else if (key === 'm') { event.preventDefault(); setSidebar(true); }
    else if (['arrowright', 'arrowleft', 'd', 'a'].includes(key)) {
      event.preventDefault();
      if (['travelling', 'waiting', 'entering', 'error'].includes(city.dataset.journey ?? '')) cancelJourney();
      const index = sites.findIndex((item) => item.id === selectedId);
      const next = sites[(index + (key === 'arrowright' || key === 'd' ? 1 : -1) + sites.length) % sites.length];
      selectBuilding(next.id);
      store.prefetch(next.id);
    } else if (key === 'e' || key === 'enter' && event.target === scene) { event.preventDefault(); void visit(selectedId); }
  }, options);
  const syncHash = () => {
    const id = location.hash.slice(1) === 'updates' ? 'journal' : location.hash.slice(1);
    if (sites.some((item) => item.id === id)) { if (!record?.open || openedId !== id) void visit(id); }
    else { if (record?.open) record.close(); else if (city.dataset.journey !== 'idle') cancelJourney(); }
  };
  syncHash();
  window.addEventListener('hashchange', syncHash, options);
}
document.querySelector('#copy-place-link')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); notify('Room link copied.'); }
  catch { notify('Copy the link from your browser address bar.'); }
}, options);
if (import.meta.hot) import.meta.hot.dispose(() => { events.abort(); journey?.abort(); cat?.destroy(); clearTimeout(toastTimer); });
