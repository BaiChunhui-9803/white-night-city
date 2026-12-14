import { portalDay } from '../data/dispatch.ts';
import { readCurrentPeriod } from './dispatch-periods.ts';
import type { RefreshService } from '../data/refresh.ts';
import { needsRegisteredRepositoryCheck, syncRepositoryCatalog } from '../db/repository-catalog.ts';
import { syncAntigravitySkillActivity } from './antigravity-activity.ts';
import { syncActivity } from './codex-activity.ts';
import { syncDispatchAntigravity } from './dispatch-antigravity.ts';
import { syncDispatchCodex } from './dispatch-codex.ts';
import { syncXunji, trainingConnected } from './dispatch-xunji.ts';
import { needsCommitHistoryCache, syncRepositoryCommitHistories } from './github-commit-history.ts';
import { readGitHubCalendar, savedGitHubCalendar } from './github-contributions.ts';
import { watchBackgroundRefresh } from './refresh-control.ts';
import { handleRestoredServers, startExperimentBackground } from './experiment-console.ts';
import { ensureRecoveryProbeWatcher } from './experiment-recovery-probe.ts';
import { startNetworkCollector } from './network-collector.ts';

export function startAgencyCollectors(onError?: (service: RefreshService) => void) {
  const jobs: Record<Exclude<RefreshService, 'experiment-servers' | 'experiment-recovery-probe'>, () => Promise<unknown>> = {
    xunji: async () => {
      if (!trainingConnected()) throw new Error('Xunji training is not configured.');
      const today = portalDay();
      return syncXunji({ from: today, to: today }, true, undefined, true);
    },
    'github-calendar': () => readGitHubCalendar(true),
    'github-repositories': () => syncRepositoryCatalog(),
    'github-commits': syncRepositoryCommitHistories,
    'codex-sessions': () => syncDispatchCodex(readCurrentPeriod(), true),
    'codex-skills': () => syncActivity(),
    'antigravity-sessions': () => syncDispatchAntigravity(readCurrentPeriod(), true),
    'antigravity-skills': () => syncAntigravitySkillActivity(),
  };
  const initial: Partial<Record<RefreshService, () => boolean>> = {
    'github-calendar': () => !savedGitHubCalendar(), 'github-repositories': needsRegisteredRepositoryCheck, 'github-commits': needsCommitHistoryCache,
  };
  const stops = (Object.entries(jobs) as [RefreshService, () => Promise<unknown>][])
    .map(([service, run]) => watchBackgroundRefresh(service, run, { needsInitial: initial[service], onError: () => onError?.(service) }));
  stops.push(ensureRecoveryProbeWatcher({
    onRestored: (ids) => handleRestoredServers(ids, 'cold'),
    onError: () => onError?.('experiment-recovery-probe'),
  }));
  stops.push(startExperimentBackground(() => onError?.('experiment-servers')));
  stops.push(startNetworkCollector());
  return () => stops.forEach((stop) => stop());
}
