import { Interior } from './interior';
import type { StreetFocus } from './city-game';
import { RecordStore } from './record-store';
import { setupCopyLinks, setPageQuery } from './copy-link';
import { openCity } from './city-opening';
import { constructionLabels, entryScene, parseSceneHash, sceneHash, type CityRecord, type ConstructionStage, type ScenePath } from '../data/interiors';
import { readingBuildingHref } from '../data/building-addresses';
import { districtLabels, type CityDistrict, type PlaceId } from '../data/world';

const root = document.documentElement;
const body = document.body;
const city = document.querySelector<HTMLElement>('#night-city');
const exterior = document.querySelector<HTMLElement>('#city-exterior');
const homeMenu = document.querySelector<HTMLElement>('#home-menu');
const menuHome = () => root.dataset.homeView === 'menu';
const stage = document.querySelector<HTMLElement>('#city-interior');
const scene = document.querySelector<HTMLElement>('#city-scene');
const gameField = scene?.querySelector<HTMLElement>('#city-game');
const minimap = scene?.querySelector<HTMLCanvasElement>('#street-minimap') ?? null;
const mapToggle = document.querySelector<HTMLButtonElement>('#street-map-mode');
const entrance = document.querySelector<HTMLButtonElement>('#inspect-location');
const events = new AbortController();
const options = { signal: events.signal };
const menu = document.querySelector<HTMLDialogElement>('#directory-dialog');
const fontPanel = document.querySelector<HTMLDialogElement>('#font-design');
const sidebar = document.querySelector<HTMLElement>('#module-sidebar');
const sidebarToggle = document.querySelector<HTMLButtonElement>('#module-toggle');
const scrim = document.querySelector<HTMLButtonElement>('#sidebar-scrim');
const retry = document.querySelector<HTMLButtonElement>('#retry-visit');
const fallback = document.querySelector<HTMLAnchorElement>('#journey-fallback');
const buildings = [...document.querySelectorAll<HTMLAnchorElement>('#city-scene [data-building]')];
const reducePreference = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => root.dataset.motion === 'reduced' || reducePreference.matches;

const interior = stage ? new Interior(stage, reduced, (path) => {
  if (returnTransition) return;
  const hash = sceneHash(path);
  if (location.hash !== hash) history.replaceState(history.state, '', hash);
}) : null;
let storage: Storage | null = null;
try { storage = sessionStorage; } catch {}
const store = new RecordStore(city?.dataset.recordVersion ?? '', { storage, live: import.meta.env.DEV });
let selectedId: PlaceId = 'dispatch';
let streetFocus: StreetFocus = { id: selectedId, nearby: true, walking: false };
let returnSite: PlaceId | undefined;
let serial = 0;
let journey: AbortController | null = null;
let returnTransition: ViewTransition | null = null;
let lastTrigger: Element | null = null;
let menuTrigger: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout>;
let cityGame: Awaited<ReturnType<typeof import('./city-game').mountCityGame>> | undefined;
let gameLoading = false;
let gameUnavailable = false;
let requestedOverlay = new URLSearchParams(location.search).get('overlay');
const sceneQuery = { view: null, month: null, period: null, from: null, to: null, directions: null, focus: null, skills: null, skill: null, skillId: null, repository: null, experiment: null, gitRange: null, roadmap: null, project: null, sec: null, fig: null, slot: null, mode: null };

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
    fallback.href = readingBuildingHref(selectedId);
  }
  updateEntrance();
}
function selectBuilding(id: PlaceId) {
  const building = buildings.find((item) => item.dataset.building === id);
  if (!building) return;
  selectedId = id;
  setText('selected-name', building.dataset.name ?? '');
  setText('selected-summary', building.dataset.summary ?? '');
  setText('selected-district', building.dataset.district === 'neutral' ? 'Planning'
    : districtLabels[building.dataset.district as CityDistrict] ?? '');
  setText('selected-stage', constructionLabels[building.dataset.stage as ConstructionStage] ?? constructionLabels.planned);
  markBuilding(id);
}
function markBuilding(id?: PlaceId) {
  document.querySelectorAll<HTMLElement>('[data-visit]').forEach((element) => {
    const active = element.dataset.visit === id;
    element.classList.toggle('is-selected', active);
    if (active) element.setAttribute('aria-current', 'location');
    else element.removeAttribute('aria-current');
  });
}
function updateEntrance() {
  if (!city || !entrance) return;
  city.dataset.nearby = String(streetFocus.nearby);
  const loading = city.dataset.journey === 'loading';
  entrance.disabled = loading || (!!cityGame && !streetFocus.id);
  setText('street-action', loading ? '进入中…' : !streetFocus.id ? '靠近或点击建筑'
    : '进入建筑');
}
function showStreetFocus(focus: StreetFocus) {
  streetFocus = focus;
  if (journey || city?.dataset.view !== 'city') return;
  if (focus.id) selectBuilding(focus.id);
  else {
    markBuilding();
    setText('selected-name', 'City streets');
    setText('selected-stage', '');
    setText('selected-district', 'On foot');
    setText('selected-summary', '双击街道可闪现，靠近建筑按 F 或直接鼠标点击建筑进入。');
  }
  if (city.dataset.journey !== 'loading') status('idle', '', '');
  else updateEntrance();
}
function prefetchBuilding(id: PlaceId) {
  if (!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) store.prefetch(id);
}
const visibleStreet = () => !menuHome() && city?.dataset.view === 'city';
function syncCityRenderer() {
  cityGame?.setActive(visibleStreet());
  if (!visibleStreet() || !scene || !gameField || cityGame || gameLoading || gameUnavailable) return;
  gameLoading = true;
  scene.dataset.renderer = 'starting';
  void import('./city-game').then(({ mountCityGame }) => {
    if (!visibleStreet() || events.signal.aborted) return;
    const places = buildings.map(({ dataset }) => ({ id: dataset.building as PlaceId,
      name: dataset.name ?? '', stage: dataset.stage as ConstructionStage }));
    return mountCityGame(gameField, minimap, places, {
      enabled: () => visibleStreet() && !journey && !city?.inert && !exterior?.inert && body.dataset.sidebar !== 'open'
        && !root.hasAttribute('data-city-opening') && !root.hasAttribute('data-city-return') && !document.querySelector('dialog[open]'),
      still: () => reduced() || body.dataset.paused === 'true' || root.hasAttribute('data-city-return'),
      focus: showStreetFocus,
      overview: (open) => {
        scene.dataset.overview = String(open);
        mapToggle?.setAttribute('aria-pressed', String(open));
      },
      enter: visitBuilding,
      prefetch: prefetchBuilding,
    }, events.signal);
  }).then((runtime) => {
    if (!runtime || events.signal.aborted) return;
    cityGame = runtime;
    scene.dataset.renderer = 'phaser';
    scene.querySelector('.street-fallback')?.setAttribute('aria-label', 'Enter a building');
    if (mapToggle) mapToggle.hidden = true;
    runtime.setActive(visibleStreet());
    if (returnSite) runtime.returnTo(returnSite);
    updateEntrance();
  }).catch((error: unknown) => {
    if (events.signal.aborted) return;
    gameUnavailable = visibleStreet();
    if (import.meta.env.DEV && gameUnavailable) console.warn('The game scene is unavailable.', error);
  }).finally(() => {
    if (!cityGame) delete scene.dataset.renderer;
    gameLoading = false;
  });
}
function cancelJourney(message = 'Back on the street.') {
  serial++;
  journey?.abort();
  journey = null;
  if (!interior?.path && parsePath()) resetAddress();
  cityGame?.cancelWalk();
  status('idle', message, '');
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
  if (homeMenu) homeMenu.inert = inside;
  stage.inert = !inside;
  stage.setAttribute('aria-hidden', String(!inside));
  syncCityRenderer();
}
function finishReturn(focus: boolean) {
  returnSite = interior?.building?.id;
  interior?.clear();
  if (returnSite) {
    if (cityGame) cityGame.returnTo(returnSite);
    else showStreetFocus({ id: returnSite, nearby: true, walking: false });
  }
  if (focus) {
    const trigger = lastTrigger;
    if ((trigger instanceof HTMLElement || trigger instanceof SVGElement) && trigger.isConnected
      && trigger.getClientRects().length && !trigger.closest('[inert], dialog')) {
      trigger.focus({ preventScroll: true });
    } else {
      (menuHome() ? homeMenu?.querySelector<HTMLElement>('h1') : scene)?.focus({ preventScroll: true });
    }
  }
}
function cancelReturnTransition() {
  const pending = returnTransition;
  if (!pending) return;
  returnTransition = null;
  pending.skipTransition();
  if (city?.dataset.view === 'city') {
    setView('city');
    interior?.clear();
  }
  delete root.dataset.cityReturn;
}
function returnToCity(focus = true, clearAddress = false) {
  if (!city || !exterior || !interior?.building || returnTransition) return;
  const address = location.href;
  const showStreet = () => {
    root.dataset.cityReturn = '';
    if (clearAddress && location.href === address) resetAddress();
    setView('city');
    status('idle', '', '');
  };
  if (!focus || menuHome() || reduced() || !document.startViewTransition || document.visibilityState !== 'visible') {
    showStreet();
    // Apply the final styles before restoring the regular room transitions.
    void city.offsetWidth;
    delete root.dataset.cityReturn;
    finishReturn(focus);
    return;
  }
  const transition = document.startViewTransition(() => {
    if (returnTransition !== transition) return;
    // The browser has captured the room. Capture a settled street for the incoming frame.
    showStreet();
    exterior.inert = true;
  });
  returnTransition = transition;
  void transition.ready.catch(() => undefined);
  void transition.finished.catch(() => undefined).then(() => {
    if (returnTransition !== transition) return;
    returnTransition = null;
    if (city.dataset.view !== 'city') showStreet();
    setView('city');
    delete root.dataset.cityReturn;
    finishReturn(focus);
  });
}
function resetAddress() {
  setPageQuery({ ...sceneQuery, overlay: null });
  history.replaceState(null, '', location.pathname + location.search);
}
const parsePath = () => parseSceneHash(location.hash);
function renderInside(building: CityRecord, path: ScenePath, focus = true) {
  setView('interior');
  const page = interior?.show(building, path, focus);
  if (page && sceneHash(page) !== location.hash) history.replaceState(null, '', sceneHash(page));
  restoreOverlay();
}
function visitBuilding(id: string, refresh = false) {
  if (!refresh && id !== interior?.building?.id) setPageQuery({ ...sceneQuery, overlay: null });
  if (buildings.some((item) => item.dataset.building === id)) void visit(entryScene(id as PlaceId), refresh);
}

async function visit(path: ScenePath, refresh = false, fromAddress = false) {
  const building = buildings.find((item) => item.dataset.building === path.building);
  if (!city || !building || !interior) return;
  cancelReturnTransition();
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
  cityGame?.cancelWalk();
  journey = new AbortController();
  const signal = journey.signal;
  const current = () => ticket === serial && !signal.aborted && !events.signal.aborted;
  const direct = menuHome();
  lastTrigger = document.activeElement;
  selectBuilding(path.building);
  status('loading', 'Opening ' + building.dataset.name + '…', '');
  menu?.close();
  setSidebar(false);
  const result = await store.load(path.building, refresh).catch((error: unknown) => {
    if (import.meta.env.DEV) console.warn('Building request failed.', error);
    return null;
  });
  if (!current()) return;
  journey = null;
  if (!result?.record || (result.record.layout !== 'board' && !result.record.floors?.length)) {
    status('error', 'This building is unavailable.', 'Try again, or use the text index.');
    if (direct) notify('This building is unavailable. Try the text index.');
    return;
  }
  city.dataset.loadSource = result.source;
  status('inside', 'Inside ' + result.record.name + '.', '');
  if (!fromAddress) history.pushState(null, '', sceneHash(path));
  renderInside(result.record as CityRecord, path);
}

for (const link of document.querySelectorAll<HTMLElement | SVGAElement>('[data-visit]')) {
  link.addEventListener('click', (event) => {
    if (event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return;
    event.preventDefault();
    if (cityGame && link.dataset.building) {
      cityGame.walkTo(link.dataset.building as PlaceId);
      return;
    }
    visitBuilding(link.dataset.visit ?? 'about');
  }, options);
  const prefetch = () => prefetchBuilding((link.dataset.visit ?? 'about') as PlaceId);
  link.addEventListener('pointerenter', prefetch, options);
  link.addEventListener('focus', prefetch, options);
}
sidebarToggle?.addEventListener('click', () => setSidebar(body.dataset.sidebar !== 'open'), options);
for (const selector of ['#close-module-sidebar', '#sidebar-scrim']) {
  document.querySelector(selector)?.addEventListener('click', () => { setSidebar(false); sidebarToggle?.focus(); }, options);
}
function interactWithStreet() {
  if (journey) return;
  if (cityGame) cityGame.interact();
  else visitBuilding(selectedId);
}
entrance?.addEventListener('click', interactWithStreet, options);
mapToggle?.addEventListener('click', () => cityGame?.toggleMap(), options);
retry?.addEventListener('click', () => {
  const path = parsePath();
  if (path && path.building === selectedId) void visit(path, true, true);
  else visitBuilding(selectedId, true);
}, options);
for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-city-home]')) {
  link.addEventListener('click', (event) => {
    if (!city || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    setPageQuery({ overlay: null });
    fontPanel?.close();
    menu?.close();
    setSidebar(false);
    if (interior?.building) returnToCity(true, true);
    else resetAddress();
  }, options);
}
setupCopyLinks(notify, events.signal);
const refreshButton = document.querySelector<HTMLButtonElement>('#refresh-building');
refreshButton?.addEventListener('click', async () => {
  if (!interior?.path || returnTransition) return;
  const id = interior.path.building;
  refreshButton.disabled = true;
  setText('interior-status', 'Refreshing building contents.');
  try {
    const { record } = await store.load(id, true);
    if (interior.path?.building !== id || returnTransition) return;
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
  if (city && ['loading', 'error'].includes(city.dataset.journey ?? '')) cancelJourney('Back on the street.');
  setSidebar(false);
  menuTrigger = trigger ?? document.activeElement as HTMLElement | null;
  body.dataset.paused = 'true';
  menu.showModal();
}
function restoreOverlay() {
  const overlay = requestedOverlay;
  requestedOverlay = null;
  if (overlay === 'directory') {
    if (menuHome()) openMenu();
    else setSidebar(true);
  }
  if (overlay === 'settings') openMenu();
  if (overlay === 'fonts') void fontDesignReady?.then(() => {
    openMenu();
    document.querySelector<HTMLButtonElement>('#open-font-design')?.click();
  });
}
document.querySelectorAll<HTMLElement>('[data-open-directory]').forEach((button) => button.addEventListener('click', () => openMenu(button), options));
for (const selector of ['#close-directory', '#resume-world']) {
  document.querySelector(selector)?.addEventListener('click', () => menu?.close(), options);
}
menu?.addEventListener('close', () => {
  body.dataset.paused = 'false';
  if (!fontPanel?.open && !journey) {
    const visible = menuTrigger?.getClientRects().length ? menuTrigger
      : (menuHome() ? homeMenu : exterior)?.querySelector<HTMLElement>('[data-open-directory]');
    visible?.focus({ preventScroll: true });
  }
  if (new URLSearchParams(location.search).get('overlay') === 'settings') setPageQuery({ overlay: null });
}, options);
menu?.addEventListener('click', (event) => {
  const box = menu.getBoundingClientRect();
  if (event.target === menu && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) menu.close();
}, options);

const homeChoices = [...document.querySelectorAll<HTMLInputElement>('[name="home-view"]')];
function syncHomeView() {
  for (const choice of homeChoices) choice.checked = choice.value === (menuHome() ? 'menu' : 'game');
  city?.setAttribute('aria-labelledby', menuHome() ? 'home-menu-title' : 'world-title');
  syncCityRenderer();
}
for (const choice of homeChoices) choice.addEventListener('change', () => {
  if (!choice.checked) return;
  root.dataset.homeView = choice.value;
  if (menuHome()) {
    delete root.dataset.cityOpening;
    setSidebar(false);
  }
  try { localStorage.setItem('wnight-home-view', choice.value); } catch {}
  setPageQuery({ home: null });
  syncHomeView();
}, options);
syncHomeView();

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
reducePreference.addEventListener('change', () => {
  syncMotion();
  if (reducePreference.matches) returnTransition?.skipTransition();
}, options);
syncMotion();
const fontDesignReady = import.meta.env.DEV && menu && fontPanel
  ? import('./font-design').then(({ setupFontDesign }) => {
    if (!events.signal.aborted) setupFontDesign(menu, fontPanel, events.signal);
  }) : undefined;
if (city && exterior) openCity(city, exterior, fontDesignReady, reduced, events.signal);
if (!city || !parsePath()) restoreOverlay();
fontPanel?.addEventListener('close', () => {
  if (new URLSearchParams(location.search).get('overlay') === 'fonts') setPageQuery({ overlay: null });
}, options);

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
    if (returnTransition || root.hasAttribute('data-city-return') || root.hasAttribute('data-city-opening') || event.ctrlKey || event.metaKey || event.altKey
      || document.querySelector('dialog[open]') || (event.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    if (interior?.path) {
      if (interior.building?.layout !== 'board' && !interior.path.room && (key === 'arrowup' || key === 'arrowdown')) {
        event.preventDefault();
        const next = interior.floorInDirection(key === 'arrowup' ? -1 : 1);
        if (next) location.hash = sceneHash(next);
        return;
      }
      if (key !== 'escape') return;
      if (body.dataset.panelFullscreen === 'true') return;
      event.preventDefault();
      const { building, floor, room } = interior.path;
      if (room) location.hash = sceneHash({ building, floor });
      else returnToCity(true, true);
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
      if (['loading', 'error'].includes(city.dataset.journey ?? '')) {
        cancelJourney('Route cancelled.');
      } else if (!cityGame?.cancelWalk()) {
        openMenu();
      }
    } else if (menuHome()) return;
    else if (key === 'm') {
      event.preventDefault();
      setSidebar(true);
    } else if (key === 'f' || key === 'e' || (key === 'enter' && event.target === scene)) {
      event.preventDefault();
      interactWithStreet();
    }
  }, options);
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  if (scene) delete scene.dataset.renderer;
  events.abort();
  cancelReturnTransition();
  journey?.abort();
  interior?.clear();
  clearTimeout(toastTimer);
});
