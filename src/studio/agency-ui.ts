import '../styles/agency.css';
import { experimentActiveIntervals, refreshIntervals, refreshLabel, refreshServices, type AgencyState, type RefreshControl } from '../data/refresh';
import { element } from '../scripts/render-record';
import { readAgencyState, writeRefreshSetting } from './refresh-client';

const timestamp = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const outcomes = { success: 'Completed', partial: 'Partial', failed: 'Failed' } as const;

export function mountAgency(target: HTMLElement) {
  const lifetime = new AbortController();
  const panel = element('section', 'agency-console');
  const header = element('header', 'agency-header');
  const reload = element('button', 'agency-reload', 'Reload status');
  reload.type = 'button';
  header.append(element('h3', '', 'Automatic refresh'), reload);
  const status = element('p', 'agency-message');
  status.setAttribute('role', 'status');
  const rows = element('div', 'agency-rows');
  panel.append(header, status, rows);
  target.append(panel);
  let state: AgencyState | null = null;
  let busy = false;

  function render() {
    rows.replaceChildren();
    if (!state) return;
    for (const control of state.controls) {
      const { title: serviceTitle, scope } = refreshServices[control.id];
      const title = control.serverLabel ?? serviceTitle;
      const row = element('article', 'agency-row');
      row.dataset.service = control.id;
      if (control.server) row.dataset.server = control.server;
      const info = element('div', '');
      const experiment = !!control.server;
      info.append(element('h4', '', title), element('p', 'agency-scope', scope));
      const toggle = element('input', '');
      toggle.type = 'checkbox';
      toggle.checked = control.enabled;
      toggle.disabled = control.blocked;
      toggle.setAttribute('aria-label', 'Automatic refresh for ' + title);
      const auto = element('label', 'agency-toggle');
      auto.append(toggle, 'Auto');
      const interval = element('select', '');
      interval.setAttribute('aria-label', (experiment ? 'Background interval for ' : 'Interval for ') + title);
      interval.disabled = control.blocked;
      for (const seconds of refreshIntervals(control.id)) interval.append(new Option(refreshLabel(seconds), String(seconds)));
      interval.value = String(control.seconds);
      const intervals = element('div', 'agency-intervals');
      intervals.append(interval);
      if (experiment) {
        const active = element('select', '');
        active.setAttribute('aria-label', 'Visible interval for ' + title);
        for (const seconds of experimentActiveIntervals) active.append(new Option(refreshLabel(seconds), String(seconds)));
        active.value = String(control.activeSeconds);
        active.dataset.mode = 'active';
        active.addEventListener('change', () => void save(control, control.enabled, control.seconds, '[data-mode="active"]', Number(active.value)));
        const hot = element('label', '', 'Visible');
        const cold = element('label', '', 'Background');
        hot.append(active);
        cold.append(interval);
        intervals.replaceChildren(hot, cold);
      }
      const latest = element('div', 'agency-last');
      if (control.lastRun) {
        latest.dataset.outcome = control.lastRun.outcome;
        const time = element('time', '', timestamp.format(control.lastRun.at));
        time.dateTime = new Date(control.lastRun.at).toISOString();
        latest.append(element('span', '', outcomes[control.lastRun.outcome]), time);
      } else latest.append(element('span', '', 'No check recorded'));
      if (control.enabled) {
        const due = (control.lastRun?.at ?? 0) + control.seconds * 1000;
        const label = experiment ? 'Background check' : 'Next check';
        latest.append(element('small', '', due > Date.now() ? label + ' · ' + timestamp.format(due) : 'Check due'));
      }
      if (control.blocked) latest.append(element('small', '', 'Preview collector disabled by configuration.'));
      if (control.id === 'xunji' && !state.xunjiConfigured) latest.append(element('small', '', 'Local training credential required.'));
      toggle.addEventListener('change', () => void save(control, toggle.checked, control.seconds, 'input'));
      interval.addEventListener('change', () => void save(control, control.enabled, Number(interval.value), 'select:not([data-mode])'));
      row.append(info, auto, intervals, latest);
      rows.append(row);
    }
  }

  async function update(message: string, action: () => Promise<AgencyState>) {
    if (busy || lifetime.signal.aborted) return false;
    busy = true;
    reload.disabled = true;
    const fields = [...rows.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:not(:disabled), select:not(:disabled)')];
    for (const field of fields) field.disabled = true;
    status.textContent = message;
    try {
      const current = await action();
      if (lifetime.signal.aborted) return false;
      state = current;
      status.textContent = 'Settings apply to the local preview.';
      return true;
    } catch (error) {
      if (!lifetime.signal.aborted) status.textContent = error instanceof Error ? error.message : 'Agency could not be loaded.';
      return false;
    } finally {
      busy = false;
      reload.disabled = false;
      if (!lifetime.signal.aborted) render();
    }
  }

  async function save(control: RefreshControl, enabled: boolean, seconds: number, focus: string, activeSeconds = control.activeSeconds) {
    const scope = control.server && activeSeconds ? { server: control.server, activeSeconds } : undefined;
    await update('Saving refresh settings…', () => writeRefreshSetting(control.id, enabled, seconds, lifetime.signal, scope));
    const row = '[data-service="' + control.id + '"]' + (control.server ? '[data-server="' + control.server + '"]' : '');
    rows.querySelector<HTMLElement>(row + ' ' + focus)?.focus({ preventScroll: true });
  }

  const load = () => update('Reading service settings…', () => readAgencyState(lifetime.signal, true));
  reload.addEventListener('click', () => void load());
  void load();
  const timer = setInterval(() => {
    const active = document.activeElement;
    if (busy || document.visibilityState !== 'visible' || active?.matches('input, select') && rows.contains(active)) return;
    void readAgencyState(lifetime.signal).then((next) => {
      if (!busy && !lifetime.signal.aborted && JSON.stringify(next) !== JSON.stringify(state)) { state = next; render(); }
    }).catch(() => undefined);
  }, 10_000);
  return () => { clearInterval(timer); lifetime.abort(); };
}
