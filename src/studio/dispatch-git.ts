import { addCalendarDays, midnight, portalDay, type GitActivity } from '../data/dispatch.ts';
import { readRepositoryStatus, runGit } from '../db/local-git.ts';

export async function readGitActivity(today = portalDay()): Promise<GitActivity> {
  const dates = { from: addCalendarDays(today, -364), to: today };
  const status = await readRepositoryStatus();
  const head = status.initial ? [] : ['HEAD'];
  const log = await runGit([
    'log', '--no-show-signature', '--format=%ct', '--since-as-filter=' + new Date(midnight(dates.from)).toISOString(),
    '--all', ...head, '--',
  ]);
  const counts: Record<string, number> = {};
  for (const timestamp of log.trim().split(/\s+/)) {
    if (!/^\d+$/.test(timestamp)) continue;
    const day = portalDay(new Date(Number(timestamp) * 1000));
    if (day >= dates.from && day <= dates.to) counts[day] = (counts[day] ?? 0) + 1;
  }
  return { ...status.summary, dates, counts };
}
