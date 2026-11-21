import { portalDay } from '../data/dispatch.ts';
import { readCurrentPeriod } from './dispatch-periods.ts';
import type { RefreshService } from '../data/refresh.ts';
import { syncRepositoryCatalog } from '../db/repository-catalog.ts';
import { syncActivity } from './codex-activity.ts';
import { syncDispatchCodex } from './dispatch-codex.ts';
import { syncXunji, trainingConnected } from './dispatch-xunji.ts';
import { needsCommitHistoryCache, syncActiveCommitHistories } from './github-commit-history.ts';
import { readGitHubCalendar, savedGitHubCalendar } from './github-contributions.ts';
import { watchBackgroundRefresh } from './refresh-control.ts';

export function startAgencyCollectors(onError?: (service: RefreshService) => void) {
  const jobs: Record<RefreshService, () => Promise<unknown>> = {
    xunji: async () => {
      if (!trainingConnected()) throw new Error('Xunji training is not configured.');
      const today = portalDay();
      return syncXunji({ from: today, to: today }, true, undefined, true);
    },
    'github-calendar': () => readGitHubCalendar(true),
    'github-repositories': () => syncRepositoryCatalog(),
    'github-commits': syncActiveCommitHistories,
    'codex-sessions': () => syncDispatchCodex(readCurrentPeriod(), true),
    'codex-skills': () => syncActivity(),
  };
  const initial: Partial<Record<RefreshService, () => boolean>> = {
    'github-calendar': () => !savedGitHubCalendar(), 'github-commits': needsCommitHistoryCache,
  };
  const stops = (Object.entries(jobs) as [RefreshService, () => Promise<unknown>][])
    .map(([service, run]) => watchBackgroundRefresh(service, run, { needsInitial: initial[service], onError: () => onError?.(service) }));
  return () => stops.forEach((stop) => stop());
}
