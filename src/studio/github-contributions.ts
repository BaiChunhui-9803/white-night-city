import { dateCount, validDay, type GitHubCalendar } from '../data/dispatch.ts';
import { noteRefresh, readRefreshSnapshot, refreshControl, storeRefreshSnapshot } from './refresh-control.ts';

const user = 'BaiChunhui-9803';
const endpoint = 'https://github.com/users/' + user + '/contributions';
let pending: Promise<GitHubCalendar> | undefined;

function attribute(tag: string, name: string) {
  const value = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i').exec(tag);
  return value?.[1] ?? value?.[2];
}

export function parseGitHubCalendar(html: string) {
  const labels = new Map<string, number>();
  for (const [, attrs, body] of html.matchAll(/<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/gi)) {
    const id = attribute(attrs, 'for');
    const text = body.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();
    const count = /^(No|\d[\d,]*) contributions?\b/i.exec(text)?.[1];
    if (id && count) labels.set(id, count.toLowerCase() === 'no' ? 0 : Number(count.replaceAll(',', '')));
  }
  const days: GitHubCalendar['days'] = {};
  for (const [, attrs] of html.matchAll(/<td\b([^>]*)>/gi)) {
    if (!attribute(attrs, 'class')?.split(/\s+/).includes('ContributionCalendar-day')) continue;
    const date = attribute(attrs, 'data-date');
    if (!date) continue;
    const count = labels.get(attribute(attrs, 'id') ?? '');
    const level = attribute(attrs, 'data-level');
    if (!validDay(date) || count === undefined || !Number.isSafeInteger(count) || !/^[0-4]$/.test(level ?? '') || Object.hasOwn(days, date)) {
      throw new Error('GitHub returned an unreadable contribution day.');
    }
    days[date] = { count, level: Number(level) };
  }
  const ordered = Object.keys(days).sort();
  const from = ordered[0], to = ordered.at(-1);
  if (!to || ordered.length < 365 || dateCount({ from, to }) !== ordered.length) {
    throw new Error('GitHub returned an incomplete contribution calendar.');
  }
  return { dates: { from, to }, days };
}

export async function readGitHubCalendar(force = false) {
  if (pending) return pending;
  const snapshot = savedGitHubCalendar();
  if (!force) {
    const policy = refreshControl('github-calendar');
    if (snapshot && (!policy.enabled || Date.now() - (policy.lastRun?.at ?? Date.parse(snapshot.checkedAt)) < policy.seconds * 1000)) return snapshot;
    if (!policy.enabled || policy.lastRun?.outcome === 'failed' && Date.now() - policy.lastRun.at < policy.seconds * 1000) {
      throw new Error('GitHub contributions are waiting for a manual refresh.');
    }
  }
  pending = (async () => {
    const response = await fetch(endpoint, {
      headers: { 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': 'WhiteNightCity' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error('GitHub contribution calendar unavailable.');
    const html = await response.text();
    if (html.length > 1_000_000) throw new Error('GitHub returned an oversized contribution calendar.');
    const latest = { user, ...parseGitHubCalendar(html), checkedAt: new Date().toISOString(), stale: false };
    storeRefreshSnapshot('github-calendar', user, latest);
    noteRefresh('github-calendar', 'success');
    return latest;
  })().catch((error: unknown) => {
    noteRefresh('github-calendar', 'failed');
    if (snapshot) return { ...snapshot, stale: true };
    throw error;
  }).finally(() => { pending = undefined; });
  return pending;
}

export function savedGitHubCalendar() {
  const snapshot = readRefreshSnapshot<GitHubCalendar>('github-calendar', user);
  if (!snapshot) return undefined;
  const last = refreshControl('github-calendar').lastRun;
  return { ...snapshot, stale: last?.outcome === 'failed' && last.at >= Date.parse(snapshot.checkedAt) };
}
