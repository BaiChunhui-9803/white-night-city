import { addCalendarDays, portalDay } from './dispatch.ts';

export interface RepositoryCommit {
  sha: string;
  date: string;
  title: string;
}

export interface RepositoryActivity {
  repository: string;
  commits: readonly RepositoryCommit[];
}

export interface RepositoryCommitHistory {
  commits: RepositoryCommit[];
  checkedAt: number;
  stale: boolean;
  commitDates?: string[];
  pushedAt?: string | null;
}

export interface RepositoryWorkingTree {
  files: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  ahead: number | null;
}

export interface RepositoryFileChange {
  path: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflict: boolean;
}

export interface RepositoryCheckoutChanges {
  branch: string;
  files: RepositoryFileChange[];
}

export interface RepositoryCommitCount {
  count: number;
  source: 'local' | 'github';
  partial?: boolean;
}

export interface RepositoryCommitDay {
  count: number;
  commits: RepositoryCommit[];
}

export interface RepositoryCommitWindow {
  committed: RepositoryCommitCount | null;
  days: Record<string, RepositoryCommitDay>;
}

export interface RepositoryWorkSummary extends RepositoryCommitWindow {
  pending: RepositoryWorkingTree | null;
  pendingUpdatedAt?: string;
  checkout?: RepositoryCheckoutChanges;
}

export const repositoryCommitSampleSize = 50;

export function recentRepositoryDays(today = portalDay()) {
  return Array.from({ length: 7 }, (_, index) => addCalendarDays(today, index - 6));
}

export function groupRepositoryCommits(dates: readonly string[], commits: readonly RepositoryCommit[], from: number, until: number) {
  const days: Record<string, RepositoryCommitDay> = {};
  let count = 0;
  for (const date of dates) {
    const at = Date.parse(date);
    if (!Number.isFinite(at) || at < from || at > until) continue;
    const entry = days[portalDay(new Date(at))] ??= { count: 0, commits: [] };
    entry.count++;
    count++;
  }
  for (const commit of orderedCommits(commits)) {
    const at = Date.parse(commit.date);
    if (!Number.isFinite(at) || at < from || at > until) continue;
    const entry = days[portalDay(new Date(at))];
    if (entry && entry.commits.length < 5) entry.commits.push({ ...commit, title: commit.title.slice(0, 200) });
  }
  return { count, days };
}

export function savedRepositoryCommitWindow(history: RepositoryCommitHistory | undefined, pushedAt: string | null,
  from: number, until: number, metadataStale: boolean): RepositoryCommitWindow {
  const dates = history?.commitDates ?? history?.commits?.map(({ date }) => date);
  if (!Array.isArray(dates)) {
    const committed = !metadataStale && pushedAt && Date.parse(pushedAt) < from ? { count: 0, source: 'github' } as const : null;
    return { committed, days: {} };
  }
  const { count, days } = groupRepositoryCommits(dates, history?.commits ?? [], from, until);
  const limit = history?.commitDates ? repositoryCommitSampleSize : 5;
  const partial = !!history?.stale || Boolean(pushedAt && history?.pushedAt !== pushedAt)
    || (dates.length >= limit && dates.every((date) => Date.parse(date) >= from));
  return { committed: { count, source: 'github', ...(partial ? { partial } : {}) }, days };
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export const updateBands = [
  { label: '≤1 h', color: '#f69e9d', maximum: hour },
  { label: '1 h–1 d', color: '#f1f69d', maximum: day },
  { label: '1–7 d', color: '#9df6b1', maximum: 7 * day },
  { label: '7–30 d', color: '#b4ebf8', maximum: 30 * day },
  { label: '30–365 d', color: '#e5dff4', maximum: 365 * day },
  { label: '>365 d', color: '#e9e6ed', maximum: Infinity },
] as const;

const dateParts = {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Shanghai',
} as const;
const calendar = new Intl.DateTimeFormat('en-GB', dateParts);
const timestamp = new Intl.DateTimeFormat('en-GB', {
  ...dateParts,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const relative = new Intl.RelativeTimeFormat('en', { style: 'short' });

export const validRepository = (name: unknown): name is string =>
  typeof name === 'string' && /^[\w-]+\/[\w.-]+$/.test(name);

export function validCommit(item: unknown): item is RepositoryCommit {
  if (!item || typeof item !== 'object') return false;
  const row = item as Partial<RepositoryCommit>;
  return typeof row.sha === 'string' && /^[a-f0-9]{40}$/.test(row.sha) &&
    typeof row.date === 'string' && Number.isFinite(Date.parse(row.date)) &&
    typeof row.title === 'string' && Boolean(row.title.trim());
}

export const orderedCommits = (commits: readonly RepositoryCommit[]) =>
  [...commits].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

export const commitDay = (date: string) => calendar.format(Date.parse(date));
export const commitTime = (date: string) => timestamp.format(Date.parse(date));
export const commitURL = (repository: string, sha: string) => `https://github.com/${repository}/commit/${sha}`;

export function updateAge(date: string, now = Date.now()) {
  const elapsed = Math.max(0, now - Date.parse(date));
  const band = updateBands.find(({ maximum }) => elapsed <= maximum) ?? updateBands.at(-1)!;
  const intervals = [[365 * day, 'year'], [30 * day, 'month'], [day, 'day'], [hour, 'hour'], [minute, 'minute']] as const;
  const interval = intervals.find(([length]) => elapsed >= length);
  return { ...band, age: interval ? relative.format(-Math.floor(elapsed / interval[0]), interval[1]) : 'just now' };
}

export function githubCommits(payload: unknown, limit = 5): RepositoryCommit[] {
  if (!Array.isArray(payload)) return [];
  const commits: RepositoryCommit[] = [];
  for (const entry of payload) {
    const candidate = {
      sha: entry?.sha,
      date: entry?.commit?.committer?.date,
      title: typeof entry?.commit?.message === 'string' ? entry.commit.message.split(/\r?\n/, 1)[0].trim() : '',
    };
    if (validCommit(candidate)) commits.push(candidate);
  }
  return orderedCommits(commits).slice(0, limit);
}
