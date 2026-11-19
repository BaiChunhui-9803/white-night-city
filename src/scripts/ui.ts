import { CatController } from './cat-controller';
import { Interior } from './interior';
import { RecordStore } from './record-store';
import { agencyScene, constructionLabels, sceneHash, type CityRecord, type ConstructionStage, type ScenePath } from '../data/interiors';
import { districtLabels, type CityDistrict } from '../data/world';
import { sites } from '../lib/city-layout';

const root = document.documentElement;
const body = document.body;
const city = document.querySelector<HTMLElement>('#night-city');
const exterior = document.querySelector<HTMLElement>('#city-exterior');
const stage = document.querySelector<HTMLElement>('#city-interior');
const scene = document.querySelector<SVGSVGElement>('#city-scene');
const events = new AbortController();
const options = { signal: events.signal };
const menu = document.querySelector<HTMLDialogElement>('#directory-dialog');
const fontPanel = document.querySelector<HTMLDialogElement>('#font-design');
const sidebar = document.querySelector<HTMLElement>('#module-sidebar');
const sidebarToggle = document.querySelector<HTMLButtonElement>('#module-toggle');
const scrim = document.querySelector<HTMLButtonElement>('#sidebar-scrim');
const retry = document.querySelector<HTMLButtonElement>('#retry-visit');
const fallback = document.querySelector<HTMLAnchorElement>('#journey-fallback');
const buildings = [...document.querySelectorAll<SVGAElement>('[data-building]')];
const reducePreference = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => root.dataset.motion === 'reduced' || reducePreference.matches;

const catElement = document.querySelector<SVGGElement>('#city-cat');
const cat = catElement ? new CatController(catElement, reduced) : null;
const interior = stage ? new Interior(stage, reduced, (path) => {
  const hash = sceneHash(path);
  if (location.hash !== hash) history.replaceState(history.state, '', hash);
}) : null;
let storage: Storage | null = null;
try { storage = sessionStorage; } catch {}
const store = new RecordStore(city?.dataset.recordVersion ?? '', { storage, live: import.meta.env.DEV });
let selectedId = 'about';
let serial = 0;
let journey: AbortController | null = null;
let lastTrigger: Element | null = null;
let menuTrigger: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout>;

function setText(id: string, value: string) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}
function notify(message: string) {
  const toast = document.querySelector<HTMLElement>('#toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
}
function status(state: string, message: string, detail: string) {
  if (!city) return;
  city.dataset.journey = state;
  setText('journey-status', message);
  setText('journey-detail', detail);
  if (retry) retry.hidden = state !== 'error';
  if (fallback) {
    fallback.hidden = state !== 'error';
    fallback.href = '/reading/#' + selectedId;
  }
}
function selectBuilding(id: string) {
  const building = buildings.find((item) => item.dataset.building === id);
  if (!building) return;
  selectedId = id;
  setText('selected-name', building.dataset.name ?? '');
  setText('selected-number', building.dataset.number + ' / ' + buildings.length);
  setText('selected-summary', building.dataset.summary ?? '');
  setText('selected-district', (districtLabels[building.dataset.district as CityDistrict] ?? '').toUpperCase());
  setText('selected-stage', constructionLabels[building.dataset.stage as ConstructionStage] ?? constructionLabels.planned);
  document.querySelectorAll<HTMLElement | SVGAElement>('[data-visit]').forEach((element) => {
    const active = element.dataset.visit === id;
    element.classList.toggle('is-selected', active);
    if (active) element.setAttribute('aria-current', 'location');
    else element.removeAttribute('aria-current');
  });
  document.querySelectorAll<HTMLElement>('[data-compass]').forEach((element) => element.classList.toggle('is-selected', element.dataset.compass === id));
}
function clearDoors() {
  buildings.forEach((building) => building.classList.remove('is-destination', 'is-entered'));
}
function cancelJourney(message = 'Back on the street.') {
  serial++;
  journey?.abort();
  journey = null;
  if (!interior?.path && parsePath()) resetAddress();
  cat?.cancel();
  clearDoors();
  status('idle', message, 'Choose another building.');
}
function setSidebar(open: boolean) {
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
  }
}
function setView(view: 'city' | 'interior') {
  if (!city || !exterior || !stage) return;
  city.dataset.view = view;
  const inside = view === 'interior';
  exterior.inert = inside;
  stage.inert = !inside;
  stage.setAttribute('aria-hidden', String(!inside));
}
function returnToCity(focus = true) {
  if (!interior?.building) return;
  interior.clear();
  setView('city');
  status('idle', 'Back on the street.', 'Choose another building.');
  clearDoors();
  void cat?.leave();
  if (focus) {
    const trigger = lastTrigger;
    if ((trigger instanceof HTMLElement || trigger instanceof SVGElement) && trigger.isConnected && !trigger.closest('[inert], dialog')) {
      trigger.focus({ preventScroll: true });
    } else {
      scene?.focus({ preventScroll: true });
    }
  }
}
function resetAddress() {
  history.replaceState(null, '', location.pathname + location.search);
}
function parsePath(): ScenePath | null {
  const [id, floor, room, extra] = location.hash.slice(1).split('/');
  const building = sites.find((item) => item.id === (id === 'updates' ? 'journal' : id));
  if (!building || extra !== undefined) return null;
  if (building.id === agencyScene.building && floor === 'skills' && room === agencyScene.room) return agencyScene;
  return { building: building.id, floor, room };
}
function renderInside(building: CityRecord, path: ScenePath, focus = true) {
  setView('interior');
  const page = interior?.show(building, path, focus);
  if (page && sceneHash(page) !== location.hash) history.replaceState(null, '', sceneHash(page));
}
function visitBuilding(id: string, refresh = false) {
  const site = sites.find((item) => item.id === id);
  if (site) void visit({ building: site.id }, refresh);
}

async function visit(path: ScenePath, refresh = false, fromAddress = false) {
  const site = sites.find((item) => item.id === path.building);
  const building = buildings.find((item) => item.dataset.building === path.building);
  if (!city || !site || !building || !cat || !interior) return;
  if (interior.building?.id === path.building && !refresh) {
    menu?.close();
    setSidebar(false);
    if (!fromAddress && location.hash !== sceneHash(path)) history.pushState(null, '', sceneHash(path));
    renderInside(interior.building, path);
    return;
  }
  if (interior.building) returnToCity(false);
  const ticket = ++serial;
  journey?.abort();
  cat.cancel();
  journey = new AbortController();
  const signal = journey.signal;
  const current = () => ticket === serial && !signal.aborted && !events.signal.aborted;
  lastTrigger = document.activeElement;
  selectBuilding(path.building);
  clearDoors();
  building.classList.add('is-destination');
  status('travelling', 'On my way.', building.dataset.name + ' is up ahead.');
  menu?.close();
  setSidebar(false);
  let settled = false;
  const load = store.load(path.building, refresh)
    .then((result) => { settled = true; return result; })
    .catch((error: unknown) => {
      settled = true;
      if (import.meta.env.DEV) console.warn('Building request failed.', error);
      return null;
    });
  const walk = cat.travelTo(site, signal).then((arrived) => {
    if (arrived && current() && !settled) status('waiting', 'Waiting at the door.', 'The building will open when its contents are ready.');
    return arrived;
  });
  const [arrived, result] = await Promise.all([walk, load]);
  if (!current() || !arrived) return;
  if (!result?.record || (result.record.layout !== 'board' && !result.record.floors?.length)) {
    status('error', 'This building is unavailable.', 'Try again, or use the text index.');
    return;
  }
  status('entering', 'Come in.', 'The light is on.');
  const entered = await cat.enter(site, signal);
  if (!current() || !entered) return;
  journey = null;
  building.classList.add('is-entered');
  city.dataset.loadSource = result.source;
  status('inside', 'Inside ' + result.record.name + '.', '');
  if (!fromAddress) history.pushState(null, '', sceneHash(path));
  renderInside(result.record as CityRecord, path);
}

for (const link of document.querySelectorAll<HTMLElement | SVGAElement>('[data-visit]')) {
  link.addEventListener('click', (event) => {
    if (event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return;
    event.preventDefault();
    visitBuilding(link.dataset.visit ?? 'about');
  }, options);
  const prefetch = () => {
    if (!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) store.prefetch(link.dataset.visit ?? 'about');
  };
  link.addEventListener('pointerenter', prefetch, options);
  link.addEventListener('focus', prefetch, options);
}
sidebarToggle?.addEventListener('click', () => setSidebar(body.dataset.sidebar !== 'open'), options);
for (const selector of ['#close-module-sidebar', '#sidebar-scrim']) {
  document.querySelector(selector)?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus(); }, options);
}
document.querySelector('#inspect-location')?.addEventListener('click', () => visitBuilding(selectedId), options);
retry?.addEventListener('click', () => {
  const path = parsePath();
  if (path && path.building === selectedId) void visit(path, true, true);
  else visitBuilding(selectedId, true);
}, options);
document.querySelector('#city-exit')?.addEventListener('click', (event) => {
  if (event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return;
  event.preventDefault();
  resetAddress();
  returnToCity();
}, options);
document.querySelector('#copy-place-link')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); notify('Location link copied.'); }
  catch { notify('Copy the link from your browser address bar.'); }
}, options);
const refreshButton = document.querySelector<HTMLButtonElement>('#refresh-building');
refreshButton?.addEventListener('click', async () => {
  if (!interior?.path) return;
  const id = interior.path.building;
  refreshButton.disabled = true;
  setText('interior-status', 'Refreshing building contents.');
  try {
    const { record } = await store.load(id, true);
    if (interior.path?.building !== id) return;
    if (record.layout !== 'board' && !record.floors?.length) throw new Error('Missing floors.');
    renderInside(record as CityRecord, interior.path, false);
    notify('Building contents refreshed.');
    setText('interior-status', 'Building contents refreshed.');
  } catch {
    if (interior.path?.building === id) notify('Refresh was unavailable. Try again or reload the page.');
    setText('interior-status', 'Refresh was unavailable.');
  } finally {
    refreshButton.disabled = false;
  }
}, options);

function openMenu(trigger?: HTMLElement) {
  if (!menu || menu.open) return;
  if (fontPanel?.open) fontPanel.close();
  if (city && ['travelling', 'waiting', 'entering', 'error'].includes(city.dataset.journey ?? '')) cancelJourney('The walk can wait.');
  setSidebar(false);
  menuTrigger = trigger ?? document.activeElement as HTMLElement | null;
  body.dataset.paused = 'true';
  menu.showModal();
}
document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => openMenu(button), options));
for (const selector of ['#close-directory', '#resume-world']) {
  document.querySelector(selector)?.addEventListener('click', () => menu?.close(), options);
}
menu?.addEventListener('close', () => {
  body.dataset.paused = 'false';
  if (!fontPanel?.open && !journey) menuTrigger?.focus({ preventScroll: true });
}, options);
menu?.addEventListener('click', (event) => {
  const box = menu.getBoundingClientRect();
  if (event.target === menu && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) menu.close();
}, options);

const sidebarWidth = document.querySelector<HTMLInputElement>('#sidebar-width');
if (sidebarWidth) {
  const widthKey = 'wnight-interior-sidebar-width';
  const applyWidth = () => {
    const width = sidebarWidth.value + ' px';
    root.style.setProperty('--interior-sidebar-width', sidebarWidth.value + 'px');
    setText('sidebar-width-value', width);
  };
  try {
    const saved = localStorage.getItem(widthKey);
    if (saved !== null && Number.isFinite(Number(saved))) sidebarWidth.value = saved;
  } catch {}
  applyWidth();
  sidebarWidth.addEventListener('input', applyWidth, options);
  sidebarWidth.addEventListener('change', () => {
    try { localStorage.setItem(widthKey, sidebarWidth.value); } catch {}
  }, options);
}

const studioReturnKey = 'wnight-studio-return';
if (!location.pathname.startsWith('/studio/')) {
  for (const link of document.querySelectorAll('[data-studio-entry]')) {
    link.addEventListener('click', () => {
      try { storage?.setItem(studioReturnKey, location.pathname + location.search + location.hash); } catch {}
    }, options);
  }
}
const studioBack = document.querySelector<HTMLAnchorElement>('[data-studio-back]');
if (studioBack) {
  try {
    const saved = storage?.getItem(studioReturnKey);
    if (saved) {
      const previous = new URL(saved, location.origin);
      if (previous.origin === location.origin && !previous.pathname.startsWith('/studio/')) {
        studioBack.href = previous.pathname + previous.search + previous.hash;
        studioBack.textContent = '← Back to previous view';
      }
    }
  } catch {}
}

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
if (import.meta.env.DEV && menu && fontPanel) {
  void import('./font-design').then(({ setupFontDesign }) => {
    if (!events.signal.aborted) setupFontDesign(menu, fontPanel, events.signal);
  });
}

if (city) {
  const syncHash = () => {
    const path = parsePath();
    if (path) void visit(path, false, true);
    else if (interior?.building) returnToCity();
    else if (journey) cancelJourney();
  };
  window.addEventListener('hashchange', syncHash, options);
  syncHash();
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || menu?.open || (event.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    if (interior?.path) {
      if (interior.building?.layout !== 'board' && !interior.path.room && (key === 'arrowup' || key === 'arrowdown')) {
        event.preventDefault();
        const next = interior.floorInDirection(key === 'arrowup' ? -1 : 1);
        if (next) location.hash = sceneHash(next);
        return;
      }
      if (key !== 'escape') return;
      event.preventDefault();
      const { building, floor, room } = interior.path;
      if (room) location.hash = sceneHash({ building, floor });
      else { resetAddress(); returnToCity(); }
      return;
    }
    if (body.dataset.sidebar === 'open') {
      if (key === 'escape' || key === 'm') {
        event.preventDefault();
        setSidebar(false);
        sidebarToggle?.focus();
      } else if (key === 'tab' && sidebar) {
        const items = [...sidebar.querySelectorAll<HTMLElement>('button,a')];
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
      }
      return;
    }
    if (key === 'escape') {
      event.preventDefault();
      if (['travelling', 'waiting', 'entering', 'error'].includes(city.dataset.journey ?? '')) {
        cancelJourney('Route cancelled.');
      } else {
        openMenu();
      }
    } else if (key === 'm') {
      event.preventDefault();
      setSidebar(true);
    } else if (['arrowright', 'arrowleft', 'd', 'a'].includes(key)) {
      event.preventDefault();
      if (journey) cancelJourney();
      const index = sites.findIndex((item) => item.id === selectedId);
      const next = sites[(index + (key === 'arrowright' || key === 'd' ? 1 : -1) + sites.length) % sites.length];
      selectBuilding(next.id);
      store.prefetch(next.id);
    } else if (key === 'e' || key === 'enter' && event.target === scene) {
      event.preventDefault();
      visitBuilding(selectedId);
    }
  }, options);
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  events.abort();
  journey?.abort();
  cat?.destroy();
  interior?.clear();
  clearTimeout(toastTimer);
});
