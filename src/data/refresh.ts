export const refreshServices = {
  xunji: { title: 'Xunji training', seconds: 3600, shortest: 900, enabled: false, scope: 'Today · local service' },
  'github-calendar': { title: 'GitHub contributions', seconds: 3600, shortest: 300, enabled: true, scope: 'Contribution calendar · local service' },
  'github-repositories': { title: 'GitHub repositories', seconds: 3600, shortest: 300, enabled: true, scope: 'While the local preview is running' },
  'github-commits': { title: 'GitHub commit histories', seconds: 300, shortest: 300, enabled: true, scope: 'Repository activity ranking · local service' },
  'codex-sessions': { title: 'Codex session activity', seconds: 3600, shortest: 3600, enabled: true, scope: 'Current biweekly period · local service' },
  'codex-skills': { title: 'Codex skill activity', seconds: 30, shortest: 30, enabled: true, scope: 'While the local preview or collector is running' },
  'antigravity-sessions': { title: 'Antigravity session activity', seconds: 3600, shortest: 3600, enabled: true, scope: 'Current biweekly period · local service' },
  'antigravity-skills': { title: 'Antigravity skill activity', seconds: 30, shortest: 30, enabled: true, scope: 'While the local preview or collector is running' },
  'experiment-servers': { title: 'Experiment server status', seconds: 3600, shortest: 3600, activeSeconds: 60, enabled: true,
    scope: 'Resources and queue · SSH snapshot' },
  'experiment-recovery-probe': { title: 'Server fault recovery probe', seconds: 1800, shortest: 300, enabled: true,
    scope: 'Excluded servers · Layer-1 light check → Layer-2 card read → auto-restore' },
} as const;

export type RefreshService = keyof typeof refreshServices;
const intervals = [30, 60, 300, 900, 1800, 3600, 7200, 21600, 43200, 86400] as const;
export const refreshIntervals = (id: RefreshService) => intervals.filter((seconds) => seconds >= refreshServices[id].shortest);
export const experimentActiveIntervals = intervals.filter((seconds) => seconds >= refreshServices['experiment-servers'].activeSeconds);
export type RefreshOutcome = 'success' | 'partial' | 'failed';
export interface RefreshControl {
  id: RefreshService;
  enabled: boolean;
  saved: boolean;
  blocked: boolean;
  seconds: number;
  server?: string;
  serverLabel?: string;
  activeSeconds?: number;
  lastRun: { at: number; outcome: RefreshOutcome } | null;
}
export interface AgencyState { controls: RefreshControl[]; xunjiConfigured: boolean }

export function refreshLabel(seconds: number) {
  if (seconds < 60) return seconds + ' sec';
  if (seconds < 3600) return (seconds / 60) + ' min';
  return (seconds / 3600) + ' h';
}
