import '../styles/biweekly.css';
import {
  biweeklyBoundaryLimits, biweeklyChangeKey, defaultBiweeklyStart, type BiweeklySchedule, type BiweeklySummary,
} from '../data/biweekly';
import { addCalendarDays, dayMilliseconds, midnight, portalDay, validDay } from '../data/dispatch';
import { companionScene, sceneHash } from '../data/interiors';
import { setPageQuery } from '../scripts/copy-link';
import { element } from '../scripts/render-record';
import { metricAmount } from './dispatch-sunburst';
import { watchSavedRefresh } from './refresh-client';

const endpoint = '/studio/dispatch.json';
const defaultDayWidth = 14;
const minimumDayWidth = 8;
const maximumDayWidth = 64;
const weekdayDayWidth = 27;
const dateLabel = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const weekdayLabel = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'Asia/Shanghai' });
const compact = (day: string) => dateLabel.format(midnight(day) + dayMilliseconds / 2);
const distance = (from: string, to: string) => (midnight(to) - midnight(from)) / dayMilliseconds;

interface BoundaryEdit { id: number; expected: string; day: string; min: string; max: string; }
type Drag = { pointer: number; x: number; moved: boolean } & ({ mode: 'pan'; left: number } | { mode: 'boundary'; day: string });

function statList(entries: [string, string | number][]) {
  const list = element('dl', 'biweekly-stats');
  for (const [label, value] of entries) {
    const pair = element('div');
    pair.append(element('dt', '', label), element('dd', '', String(value)));
    list.append(pair);
  }
  return list;
}

export function mountBiweekly(view: HTMLElement) {
  const panel = element('div', 'biweekly-panel');
  panel.innerHTML = `
    <section class="biweekly-calendar" aria-labelledby="biweekly-timeline-title">
      <div class="biweekly-toolbar">
        <h3 id="biweekly-timeline-title">Period timeline</h3>
        <div class="biweekly-tools">
          <div role="group" aria-label="Timeline zoom">
            <button type="button" data-zoom-out aria-label="Zoom out timeline" disabled>−</button>
            <button type="button" data-zoom-in aria-label="Zoom in timeline" disabled>+</button>
          </div>
          <nav aria-label="Browse periods">
            <button type="button" data-earlier aria-label="Earlier periods">‹</button>
            <button type="button" data-current>Current period</button>
            <button type="button" data-later aria-label="Later periods">›</button>
          </nav>
        </div>
      </div>
      <p class="biweekly-help">Scroll or use − / + to zoom. Drag the timeline to browse, or drag a divider to move a boundary.</p>
      <div class="biweekly-viewport" role="region" aria-label="Biweekly periods" tabindex="0">
        <div class="biweekly-track"></div>
      </div>
      <form class="biweekly-boundary" hidden>
        <div><label for="biweekly-date">Next period starts</label><input type="date" id="biweekly-date" required /></div>
        <div><button type="submit" data-save>Apply boundary</button><button type="button" data-reset>Default date</button></div>
        <output class="biweekly-preview" aria-live="polite"></output>
      </form>
      <p class="biweekly-status" role="status">Loading the calendar…</p>
    </section>
    <section class="biweekly-records" aria-labelledby="biweekly-records-title">
      <h3 id="biweekly-records-title">Period history</h3>
      <ol></ol>
    </section>`;
  view.append(panel);
  const lifetime = new AbortController();
  const viewport = panel.querySelector<HTMLElement>('.biweekly-viewport')!;
  const track = panel.querySelector<HTMLElement>('.biweekly-track')!;
  const earlier = panel.querySelector<HTMLButtonElement>('[data-earlier]')!;
  const zoomOut = panel.querySelector<HTMLButtonElement>('[data-zoom-out]')!;
  const zoomIn = panel.querySelector<HTMLButtonElement>('[data-zoom-in]')!;
  const current = panel.querySelector<HTMLButtonElement>('[data-current]')!;
  const later = panel.querySelector<HTMLButtonElement>('[data-later]')!;
  const form = panel.querySelector<HTMLFormElement>('.biweekly-boundary')!;
  const date = form.querySelector<HTMLInputElement>('input')!;
  const save = form.querySelector<HTMLButtonElement>('[data-save]')!;
  const reset = form.querySelector<HTMLButtonElement>('[data-reset]')!;
  const preview = form.querySelector<HTMLOutputElement>('output')!;
  const status = panel.querySelector<HTMLElement>('.biweekly-status')!;
  const records = panel.querySelector<HTMLOListElement>('.biweekly-records ol')!;
  let schedule: BiweeklySchedule | undefined;
  let selected: number | undefined;
  let edit: BoundaryEdit | undefined;
  let drag: Drag | undefined;
  let suppressClick = false;
  let saving = false;
  let reading = false;
  let calendarChanged = false;
  let sequence = 0;
  let dayWidth = defaultDayWidth;
  const cards = new Map<number, HTMLButtonElement>();
  const handles = new Map<number, HTMLButtonElement>();

  function say(message: string, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  async function request<T>(id?: number, body?: Record<string, unknown>) {
    const query = body ? '' : '?view=biweekly' + (id === undefined ? '' : '&period=' + id);
    const response = await fetch(endpoint + query, {
      signal: lifetime.signal,
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The calendar is unavailable.');
    return result as T;
  }

  function savedStart(id: number) {
    const { periods } = schedule!;
    return periods.find(({ period }) => period.id === id)?.period.from ?? addCalendarDays(periods.at(-1)!.period.to, 1);
  }

  function start(id: number) { return edit?.id === id ? edit.day : savedStart(id); }

  function paintTrack() {
    const first = schedule!.periods[0].period.from;
    for (const [id, card] of cards) {
      const from = start(id), next = start(id + 1), to = addCalendarDays(next, -1);
      const days = distance(from, next);
      card.style.setProperty('--offset', String(distance(first, from)));
      card.style.setProperty('--length', String(days));
      card.dataset.compact = String(days < 6);
      card.setAttribute('aria-pressed', String(id === selected));
      card.setAttribute('aria-label', from + ' to ' + to + ', ' + days + ' days');
      card.querySelector('strong')!.textContent = compact(from) + ' – ' + compact(to);
      card.querySelector('small')!.textContent = (id === schedule!.current ? 'Current · ' : '') + days + ' days';
    }
    for (const [id, handle] of handles) {
      const day = start(id);
      handle.style.setProperty('--offset', String(distance(first, day)));
      handle.setAttribute('aria-pressed', String(id === edit?.id));
      handle.setAttribute('aria-label', 'Period boundary ' + day);
      handle.title = day;
    }
  }

  function paintZoom() {
    track.style.setProperty('--day-width', dayWidth + 'px');
    viewport.dataset.weekdays = String(dayWidth >= weekdayDayWidth);
    zoomOut.disabled = dayWidth <= minimumDayWidth;
    zoomIn.disabled = dayWidth >= maximumDayWidth;
  }

  function zoom(next: number, at?: number) {
    if (!schedule || drag) return;
    const width = Math.max(minimumDayWidth, Math.min(maximumDayWidth, next));
    if (width === dayWidth) return;
    const bounds = track.getBoundingClientRect();
    const cursor = at ?? viewport.getBoundingClientRect().left + viewport.clientLeft + viewport.clientWidth / 2;
    const position = Math.max(0, Math.min(bounds.width, cursor - bounds.left)) / dayWidth;
    const scroll = viewport.scrollLeft + position * (width - dayWidth);
    dayWidth = width;
    paintZoom();
    viewport.scrollLeft = scroll;
  }

  function drawEdit() {
    if (!edit) return;
    date.min = edit.min;
    date.max = edit.max;
    date.value = edit.day;
    const previousEnd = addCalendarDays(edit.day, -1);
    preview.textContent = 'Previous period ends ' + previousEnd + ' · Next period starts ' + edit.day;
    save.disabled = saving || edit.day === edit.expected;
    const normal = defaultBiweeklyStart(edit.id);
    reset.disabled = saving || normal === edit.day || normal < edit.min || normal > edit.max;
    date.disabled = saving;
    form.hidden = false;
  }

  function chooseBoundary(id: number) {
    if (!handles.has(id) || saving) return;
    if (edit?.id !== id) {
      const expected = savedStart(id);
      edit = { id, day: expected, expected, ...biweeklyBoundaryLimits(savedStart(id - 1), savedStart(id + 1)) };
    }
    drawEdit();
    paintTrack();
  }

  function draft(day: string) {
    if (!edit || saving || !validDay(day)) return;
    edit.day = day < edit.min ? edit.min : day > edit.max ? edit.max : day;
    drawEdit();
    paintTrack();
  }

  function historyRow({ period, conversations, assigned, milliseconds, exchanges, tokens, growth }: BiweeklySummary) {
    const row = element('li', 'biweekly-entry');
    const details = element('details');
    details.open = period.id === selected;
    const summary = element('summary');
    const label = element('span', 'biweekly-entry-date', period.from + ' – ' + period.to);
    const signals = element('span', 'biweekly-entry-totals',
      conversations + (conversations === 1 ? ' chat · ' : ' chats · ') + metricAmount('exchanges', exchanges) + ' Q&A · +' + growth.xp + ' XP');
    summary.append(label, signals);
    if (period.id === schedule!.current) summary.append(element('small', 'biweekly-current', 'Current'));
    const info = element('div', 'biweekly-entry-info');
    const codex = element('section');
    const activity = element('a', 'text-link', 'Open in Dispatch ↗');
    activity.href = '/?' + new URLSearchParams({ view: 'activity', period: String(period.id) }) + '#dispatch';
    codex.append(element('h4', '', 'Agent activity'), statList([
      ['Elapsed', metricAmount('milliseconds', milliseconds)], ['Tokens', metricAmount('tokens', tokens)],
      ['Tagged chats', assigned + ' / ' + conversations],
    ]), activity);
    const pet = element('section');
    const companion = element('a', 'text-link', 'Visit Companion ↗');
    companion.href = '/' + sceneHash(companionScene);
    pet.append(element('h4', '', 'Companion growth'), statList([
      ['XP', '+' + growth.xp], ['Focus', '+' + growth.focus], ['Momentum', '+' + growth.momentum], ['Bond', '+' + growth.bond],
    ]), companion);
    info.append(codex, pet);
    details.append(summary, info);
    row.append(details);
    return row;
  }

  function drawRecords() {
    const past = schedule!.periods.filter(({ period }) => period.from <= schedule!.today).reverse();
    records.replaceChildren(...past.map(historyRow));
    if (!past.length) records.append(element('li', 'biweekly-help', 'These periods are upcoming.'));
  }

  function centerPeriod(id: number) {
    const card = cards.get(id);
    if (card) viewport.scrollLeft = card.offsetLeft - (viewport.clientWidth - card.offsetWidth) / 2;
  }

  function selectPeriod(id: number) {
    selected = id;
    setPageQuery({ period: id === schedule?.current ? null : String(id) });
    chooseBoundary(handles.has(id) ? id : id + 1);
    drawRecords();
  }

  function drawTimeline() {
    if (!schedule) return;
    const previous = viewport.scrollLeft;
    const first = schedule.periods[0].period.from;
    const last = schedule.periods.at(-1)!.period.to;
    const days = distance(first, last) + 1;
    track.style.setProperty('--day-count', String(days));
    cards.clear();
    handles.clear();
    const weekdays = element('div', 'biweekly-weekdays');
    weekdays.setAttribute('aria-hidden', 'true');
    for (let offset = 0; offset < days; offset++) {
      const day = addCalendarDays(first, offset);
      const label = element('time', '', weekdayLabel.format(midnight(day)));
      label.dateTime = day;
      label.style.setProperty('--offset', String(offset));
      weekdays.append(label);
    }
    track.replaceChildren(element('div', 'biweekly-rail'), weekdays);
    for (const [index, { period }] of schedule.periods.entries()) {
      const card = element('button', 'biweekly-period');
      card.type = 'button';
      card.dataset.period = String(period.id);
      card.dataset.current = String(period.id === schedule.current);
      card.dataset.adjusted = String(period.customStart || period.customEnd);
      card.append(element('strong'), element('small'));
      card.addEventListener('click', () => { if (!saving) selectPeriod(period.id); });
      cards.set(period.id, card);
      track.append(card);
      if (!index) continue;
      const handle = element('button', 'biweekly-divider');
      handle.type = 'button';
      handle.dataset.boundary = String(period.id);
      handle.dataset.custom = String(period.customStart);
      handle.addEventListener('click', () => chooseBoundary(period.id));
      handle.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' || saving) return;
        event.preventDefault();
        event.stopPropagation();
        chooseBoundary(period.id);
        if (edit) draft(addCalendarDays(edit.day, event.key === 'ArrowLeft' ? -1 : 1));
      });
      handles.set(period.id, handle);
      track.append(handle);
    }
    paintZoom();
    edit = undefined;
    selectPeriod(selected ?? schedule.selected);
    viewport.scrollLeft = previous;
  }

  function editingBoundary() {
    return !!drag || document.activeElement === date || !!(edit && edit.day !== edit.expected);
  }

  async function load(id?: number, keepScroll = false, background = false) {
    const ticket = ++sequence;
    const previousSelection = selected;
    reading = true;
    if (!saving && !background) say('Reading saved periods…');
    try {
      const result = await request<BiweeklySchedule>(id);
      if (ticket !== sequence || lifetime.signal.aborted) return false;
      if (background && (saving || editingBoundary() || selected !== previousSelection)) return false;
      schedule = result;
      selected = result.selected;
      drawTimeline();
      if (!keepScroll) centerPeriod(result.selected);
      if (!background) say('');
      return true;
    } catch (error) {
      if (ticket === sequence && !lifetime.signal.aborted && !background) {
        say(error instanceof Error ? error.message : 'The calendar could not be loaded.', true);
      }
      return false;
    } finally { if (ticket === sequence) reading = false; }
  }

  async function refreshCalendar() {
    if (!schedule || reading || saving || editingBoundary()) return;
    if (!calendarChanged && portalDay() <= schedule.currentEnds) return;
    const history = selected !== schedule.current;
    const changed = calendarChanged;
    calendarChanged = false;
    if (!await load(history ? selected : undefined, history, true) && changed) calendarChanged = true;
  }

  function browse(amount: number) {
    if (!saving && selected !== undefined) void load(selected + amount);
  }
  earlier.addEventListener('click', () => browse(-5));
  later.addEventListener('click', () => browse(5));
  current.addEventListener('click', () => { if (!saving) void load(); });
  zoomOut.addEventListener('click', () => zoom(dayWidth / 1.35));
  zoomIn.addEventListener('click', () => zoom(dayWidth * 1.35));
  viewport.addEventListener('wheel', (event) => {
    if (!schedule || drag || event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    const delta = Math.max(-200, Math.min(200, event.deltaY * units));
    if ((delta > 0 && dayWidth === minimumDayWidth) || (delta < 0 && dayWidth === maximumDayWidth)) return;
    event.preventDefault();
    zoom(dayWidth * Math.exp(-delta / 420), event.clientX);
  }, { passive: false, signal: lifetime.signal });
  date.addEventListener('change', () => draft(date.value));
  reset.addEventListener('click', () => { if (edit) draft(defaultBiweeklyStart(edit.id)); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!edit || saving || edit.day === edit.expected) return;
    const { id, expected, day } = edit;
    saving = true;
    drawEdit();
    say('Saving the boundary…');
    void (async () => {
      try {
        await request(undefined, { action: 'move-biweekly-boundary', boundary: id, day, expected });
        try { localStorage.setItem(biweeklyChangeKey, String(Date.now())); } catch {}
        saving = false;
        if (await load(selected, true)) {
          chooseBoundary(id);
          say('Boundary saved. Both adjacent periods have been updated.');
        }
      } catch (error) {
        if (!lifetime.signal.aborted) say(error instanceof Error ? error.message : 'The boundary could not be saved.', true);
      } finally { saving = false; drawEdit(); }
    })();
  });

  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || saving || !schedule || drag) return;
    suppressClick = false;
    const handle = (event.target as Element).closest<HTMLElement>('[data-boundary]');
    if (handle) {
      chooseBoundary(Number(handle.dataset.boundary));
      if (!edit) return;
      handle.focus({ preventScroll: true });
      drag = { mode: 'boundary', pointer: event.pointerId, x: event.clientX, moved: false, day: edit.day };
      track.setPointerCapture(event.pointerId);
    } else drag = { mode: 'pan', pointer: event.pointerId, x: event.clientX, left: viewport.scrollLeft, moved: false };
  });
  track.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const delta = event.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 5) return;
    if (!drag.moved) track.setPointerCapture(event.pointerId);
    drag.moved = true;
    viewport.dataset.drag = drag.mode;
    if (drag.mode === 'pan') viewport.scrollLeft = drag.left - delta;
    else draft(addCalendarDays(drag.day, Math.round(delta / dayWidth)));
  });
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    suppressClick = drag.moved;
    drag = undefined;
    delete viewport.dataset.drag;
  }
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
  track.addEventListener('lostpointercapture', endDrag);
  track.addEventListener('pointerleave', (event) => { if (!track.hasPointerCapture(event.pointerId)) endDrag(event); });
  track.addEventListener('click', (event) => {
    if (!suppressClick || event.detail === 0) return;
    event.stopPropagation();
    suppressClick = false;
  }, true);

  const requested = new URLSearchParams(location.search).get('period');
  watchSavedRefresh(lifetime.signal, refreshCalendar);
  window.addEventListener('storage', (event) => {
    if (event.key !== biweeklyChangeKey) return;
    calendarChanged = true;
    if (document.visibilityState === 'visible') void refreshCalendar();
  }, { signal: lifetime.signal });
  void load(requested !== null && /^-?\d+$/.test(requested) ? Number(requested) : undefined);
  return () => lifetime.abort();
}
