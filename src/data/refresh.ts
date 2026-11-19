export const refreshServices = {
  xunji: { title: 'Xunji training', seconds: 3600, shortest: 900, enabled: false, scope: 'Today · while Training is visible' },
  'github-calendar': { title: 'GitHub contributions', seconds: 3600, shortest: 300, enabled: true, scope: 'While the contribution calendar is visible' },
  'github-repositories': { title: 'GitHub repositories', seconds: 3600, shortest: 300, enabled: true, scope: 'While the local preview is running' },
  'github-commits': { title: 'GitHub commit histories', seconds: 300, shortest: 300, enabled: true, scope: 'While a repository history is open' },
  'codex-sessions': { title: 'Codex session activity', seconds: 3600, shortest: 3600, enabled: true, scope: 'Selected dates · while Activity is visible' },
  'codex-skills': { title: 'Codex skill activity', seconds: 30, shortest: 30, enabled: true, scope: 'While the local preview or collector is running' },
} as const;

export type RefreshService = keyof typeof refreshServices;
const intervals = [30, 60, 300, 900, 1800, 3600, 7200, 21600, 43200, 86400] as const;
export const refreshIntervals = (id: RefreshService) => intervals.filter((seconds) => seconds >= refreshServices[id].shortest);
export type RefreshOutcome = 'success' | 'partial' | 'failed';
export interface RefreshControl {
  id: RefreshService;
  enabled: boolean;
  saved: boolean;
  blocked: boolean;
  seconds: number;
  lastRun: { at: number; outcome: RefreshOutcome } | null;
}
export interface AgencyState { controls: RefreshControl[]; xunjiConfigured: boolean }

export function refreshLabel(seconds: number) {
  if (seconds < 60) return seconds + ' sec';
  if (seconds < 3600) return (seconds / 60) + ' min';
  return (seconds / 3600) + ' h';
}
