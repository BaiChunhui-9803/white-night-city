import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { addCalendarDays, midnight, portalDay, type GitActivity } from '../data/dispatch.ts';

const run = promisify(execFile);

async function git(args: string[]) {
  const result = await run('git', ['--no-optional-locks', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 6_000, maxBuffer: 4 * 1024 * 1024,
  });
  return result.stdout;
}

export function parseGitStatus(text: string) {
  let branch = 'HEAD', upstream = null, ahead = 0, behind = 0, changed = 0, untracked = 0;
  const records = text.split('\0');
  for (let index = 0; index < records.length; index++) {
    const row = records[index];
    if (row.startsWith('# branch.head ')) branch = row.slice(14);
    else if (row.startsWith('# branch.upstream ')) upstream = row.slice(18);
    else if (row.startsWith('# branch.ab ')) [ahead, behind] = row.slice(12).split(' ').map((part) => Number(part.slice(1)));
    else if (row.startsWith('1 ') || row.startsWith('u ')) changed++;
    else if (row.startsWith('2 ')) { changed++; index++; }
    else if (row.startsWith('? ')) untracked++;
  }
  return { branch: branch === '(detached)' ? 'Detached HEAD' : branch, upstream, ahead, behind, changed, untracked };
}

export async function readGitActivity(today = portalDay()): Promise<GitActivity> {
  const dates = { from: addCalendarDays(today, -364), to: today };
  const status = await git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
  const head = status.startsWith('# branch.oid (initial)\0') ? [] : ['HEAD'];
  const log = await git([
    'log', '--no-show-signature', '--format=%ct', '--since-as-filter=' + new Date(midnight(dates.from)).toISOString(),
    '--all', ...head, '--',
  ]);
  const counts: Record<string, number> = {};
  for (const timestamp of log.trim().split(/\s+/)) {
    if (!/^\d+$/.test(timestamp)) continue;
    const day = portalDay(new Date(Number(timestamp) * 1000));
    if (day >= dates.from && day <= dates.to) counts[day] = (counts[day] ?? 0) + 1;
  }
  return { ...parseGitStatus(status), dates, counts };
}
