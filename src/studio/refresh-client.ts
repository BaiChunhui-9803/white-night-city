import { refreshServices, type AgencyState, type RefreshService } from '../data/refresh';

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

export async function writeRefreshSetting(service: RefreshService, enabled: boolean, seconds: number, signal: AbortSignal,
  experiment?: { server: string; activeSeconds: number }) {
  const state = await request<AgencyState>(signal, { action: 'refresh-setting', service, enabled, seconds, ...experiment });
  window.dispatchEvent(new Event(changed));
  try { localStorage.setItem(changed, String(Date.now())); } catch {}
  return state;
}

export function onRefreshSettingsChange(callback: () => void, signal: AbortSignal) {
  window.addEventListener(changed, callback, { signal });
  window.addEventListener('storage', (event) => { if (event.key === changed) callback(); }, { signal });
}

export function watchSavedRefresh(signal: AbortSignal, refresh: () => Promise<void>) {
  const read = () => {
    if (document.visibilityState === 'visible' && !signal.aborted) void refresh().catch(() => undefined);
  };
  const timer = setInterval(read, 20_000);
  document.addEventListener('visibilitychange', read, { signal });
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
