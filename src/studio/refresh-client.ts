import { refreshServices, type AgencyState, type RefreshOutcome, type RefreshService } from '../data/refresh';

const endpoint = '/studio/dispatch.json';
const changed = 'wnc-agency-changed';

async function request<T>(signal?: AbortSignal, body?: Record<string, unknown>) {
  const response = await fetch(endpoint + (body ? '' : '?view=agency'), {
    signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Agency is unavailable.');
  return data as T;
}

export async function readAgencyState(signal?: AbortSignal, migrate = false) {
  const state = await request<AgencyState>(signal);
  if (!migrate || state.controls.find(({ id }) => id === 'xunji')?.saved) return state;
  let previouslyEnabled = false;
  try { previouslyEnabled = localStorage.getItem('wnc-xunji-auto') === 'true'; } catch {}
  return previouslyEnabled ? request<AgencyState>(signal, {
    action: 'refresh-setting', service: 'xunji', enabled: true, seconds: refreshServices.xunji.seconds, migrate: true,
  }) : state;
}

export async function writeRefreshSetting(service: RefreshService, enabled: boolean, seconds: number, signal: AbortSignal) {
  const state = await request<AgencyState>(signal, { action: 'refresh-setting', service, enabled, seconds });
  window.dispatchEvent(new Event(changed));
  try { localStorage.setItem(changed, String(Date.now())); } catch {}
  return state;
}

export function onRefreshSettingsChange(callback: () => void, signal: AbortSignal) {
  window.addEventListener(changed, callback, { signal });
  window.addEventListener('storage', (event) => { if (event.key === changed) callback(); }, { signal });
}

export function reportCommitRefresh(outcome: RefreshOutcome) {
  return request(undefined, { action: 'report-commit-refresh', outcome });
}

export function watchVisibleRefresh(service: RefreshService, signal: AbortSignal, refresh: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  async function schedule() {
    clearTimeout(timer);
    const ticket = ++revision;
    try {
      const state = await readAgencyState(signal);
      const control = state.controls.find(({ id }) => id === service);
      if (signal.aborted || ticket !== revision || !control?.enabled) return;
      timer = setTimeout(async () => {
        try { if (document.visibilityState === 'visible') await refresh(); }
        catch { /* The view keeps its existing data until the next refresh. */ }
        finally { if (!signal.aborted && ticket === revision) void schedule(); }
      }, control.seconds * 1000);
    } catch { /* A view can still be refreshed manually. */ }
  }
  onRefreshSettingsChange(() => void schedule(), signal);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  void schedule();
}
