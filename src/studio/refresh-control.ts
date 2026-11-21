import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import { refreshIntervals, refreshServices, type RefreshControl, type RefreshOutcome, type RefreshService } from '../data/refresh.ts';

function database() {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'refresh.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS refresh_settings (
        service TEXT PRIMARY KEY, enabled INTEGER NOT NULL, seconds INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS refresh_runs (
        service TEXT PRIMARY KEY, at_ms INTEGER NOT NULL, outcome TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS refresh_snapshots (
        service TEXT NOT NULL, resource TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (service, resource)
      ) STRICT;
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function control(db: DatabaseSync, id: RefreshService): RefreshControl {
  const settings = db.prepare('SELECT enabled, seconds FROM refresh_settings WHERE service = ?').get(id);
  const run = db.prepare('SELECT at_ms, outcome FROM refresh_runs WHERE service = ?').get(id);
  const blocked = id === 'codex-skills' && process.env.WNC_SKILL_AUTOCOLLECT === '0';
  const defaults = refreshServices[id];
  return {
    id, enabled: !blocked && (settings ? !!settings.enabled : defaults.enabled), blocked, saved: !!settings,
    seconds: settings && refreshIntervals(id).some((value) => value === settings.seconds) ? Number(settings.seconds) : defaults.seconds,
    lastRun: run ? { at: Number(run.at_ms), outcome: run.outcome as RefreshOutcome } : null,
  };
}

export function agencyControls() {
  const db = database();
  try {
    const repositories = existsSync('src/db/repository-catalog.ts');
    return (Object.keys(refreshServices) as RefreshService[])
      .filter((id) => repositories || id !== 'github-repositories' && id !== 'github-commits')
      .map((id) => control(db, id));
  } finally { db.close(); }
}

export function refreshControl(id: RefreshService) {
  const db = database();
  try { return control(db, id); }
  finally { db.close(); }
}

export function saveRefreshControl(id: string, enabled: unknown, seconds: unknown, migrate = false) {
  if (!Object.hasOwn(refreshServices, id) || typeof enabled !== 'boolean'
    || !refreshIntervals(id as RefreshService).some((value) => value === seconds)) return false;
  if (migrate && (id !== 'xunji' || !enabled || seconds !== refreshServices.xunji.seconds)) return false;
  const db = database();
  try {
    const sql = migrate ? 'ON CONFLICT(service) DO NOTHING' : 'ON CONFLICT(service) DO UPDATE SET enabled = excluded.enabled, seconds = excluded.seconds';
    db.prepare('INSERT INTO refresh_settings VALUES (?, ?, ?) ' + sql).run(id, Number(enabled), Number(seconds));
    return true;
  } finally { db.close(); }
}

export function noteRefresh(id: RefreshService, outcome: RefreshOutcome) {
  try {
    const db = database();
    try {
      db.prepare(`INSERT INTO refresh_runs VALUES (?, ?, ?)
        ON CONFLICT(service) DO UPDATE SET at_ms = excluded.at_ms, outcome = excluded.outcome`).run(id, Date.now(), outcome);
    } finally { db.close(); }
  } catch { /* Status writes are secondary to the service data. */ }
}

export function readRefreshSnapshot<T>(service: RefreshService, resource: string): T | undefined {
  const db = database();
  try {
    const row = db.prepare('SELECT body FROM refresh_snapshots WHERE service = ? AND resource = ?').get(service, resource);
    return typeof row?.body === 'string' ? JSON.parse(row.body) as T : undefined;
  } catch { return undefined; }
  finally { db.close(); }
}

export function storeRefreshSnapshot(service: RefreshService, resource: string, value: unknown) {
  const db = database();
  try {
    db.prepare(`INSERT INTO refresh_snapshots VALUES (?, ?, ?)
      ON CONFLICT(service, resource) DO UPDATE SET body = excluded.body`).run(service, resource, JSON.stringify(value));
  } finally { db.close(); }
}

export function watchBackgroundRefresh(id: RefreshService, refresh: () => Promise<unknown>, options: {
  keepAlive?: boolean; onError?: () => void; needsInitial?: () => boolean;
} = {}) {
  const policyCheckMs = 15_000;
  let attempted = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(delay = policyCheckMs) {
    if (stopped) return;
    timer = setTimeout(() => void tick(), delay);
    if (!options.keepAlive) timer.unref();
  }
  async function tick() {
    if (stopped) return;
    try {
      const policy = refreshControl(id);
      const initial = !attempted && policy.enabled && options.needsInitial?.();
      const remaining = initial ? 0 : policy.seconds * 1000 - (Date.now() - Math.max(attempted, policy.lastRun?.at ?? 0));
      if (!policy.enabled || remaining > 0) {
        schedule(policy.enabled ? Math.min(remaining, policyCheckMs) : policyCheckMs);
        return;
      }
      attempted = Date.now();
      await refresh();
    } catch {
      noteRefresh(id, 'failed');
      options.onError?.();
    }
    schedule();
  }
  void tick();
  return () => { stopped = true; clearTimeout(timer); };
}
