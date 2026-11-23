import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import { readStoredExperimentTask } from '../data/experiment-task-types.ts';
import { requestRecordKey } from '../data/experiment-groups.ts';
import type {
  ExperimentArchive, ExperimentGroup, ExperimentJob, ExperimentProject, ExperimentRequest, ExperimentRequestState, ExperimentSubmission,
} from '../data/experiment-console.ts';

function database() {
  const root = contentDirectory();
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, 'experiment-dispatch.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS experiment_requests (
      id TEXT PRIMARY KEY, spec TEXT NOT NULL, preference TEXT NOT NULL, project TEXT, state TEXT NOT NULL,
      target TEXT, targetKey TEXT, note TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS experiment_job_projects (
      server TEXT NOT NULL, provider TEXT NOT NULL, job TEXT NOT NULL, project TEXT NOT NULL,
      PRIMARY KEY (server, provider, job)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS experiment_worker_archives (
      server TEXT NOT NULL, provider TEXT NOT NULL, job TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (server, provider, job)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS experiment_groups (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, purpose TEXT NOT NULL, conversationId TEXT, created INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS experiment_group_members (
      record_key TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES experiment_groups(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS experiment_server_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (json_valid(value))
    ) STRICT;
  `);
  return db;
}

export function experimentServerSetting<T>(key: string): T | undefined {
  return useDatabase((db) => {
    const row = db.prepare('SELECT value FROM experiment_server_settings WHERE key=?').get(key);
    return typeof row?.value === 'string' ? JSON.parse(row.value) as T : undefined;
  });
}

export function registeredExperimentServers() {
  return useDatabase((db) => db.prepare("SELECT value FROM experiment_server_settings WHERE key LIKE 'server:%' ORDER BY rowid").all()
    .map(({ value }) => JSON.parse(String(value)) as unknown));
}

export function saveExperimentServerSetting(key: string, value: unknown, previous?: unknown) {
  return useDatabase((db) => {
    const encoded = JSON.stringify(value);
    if (previous === null) return !!db.prepare('INSERT OR IGNORE INTO experiment_server_settings VALUES (?, ?)').run(key, encoded).changes;
    if (previous !== undefined) return !!db.prepare('UPDATE experiment_server_settings SET value=? WHERE key=? AND value=?')
      .run(encoded, key, JSON.stringify(previous)).changes;
    return !!db.prepare(`INSERT INTO experiment_server_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(key, encoded).changes;
  });
}

function useDatabase<T>(callback: (db: DatabaseSync) => T) {
  const db = database();
  try { return callback(db); }
  finally { db.close(); }
}

type RequestRow = Omit<ExperimentRequest, 'spec' | 'preference' | 'project'> & {
  id: string; spec: string; preference: string; project: string | null;
};

function requestRow(row: RequestRow): ExperimentRequest {
  return { spec: readStoredExperimentTask(JSON.parse(row.spec)), preference: JSON.parse(row.preference), project: row.project ? JSON.parse(row.project) : null,
    state: row.state, target: row.target, targetKey: row.targetKey, note: row.note, created: row.created, updated: row.updated };
}

export function listExperimentRequests() {
  return useDatabase((db) => (db.prepare('SELECT * FROM experiment_requests ORDER BY created, id').all() as unknown as RequestRow[]).map(requestRow));
}

export function saveExperimentRequest(spec: ExperimentSubmission, preference: string[], project: ExperimentProject | null, groupId: string | null = null) {
  return useDatabase((db) => {
    db.exec('BEGIN IMMEDIATE');
    const now = Date.now();
    const fields = [JSON.stringify(spec), JSON.stringify(preference), project ? JSON.stringify(project) : null] as const;
    const inserted = db.prepare(`INSERT INTO experiment_requests VALUES (?, ?, ?, ?, ?, NULL, NULL, '', ?, ?)
      ON CONFLICT(id) DO NOTHING`).run(spec.id, ...fields, preference.length ? 'waiting' : 'planned', now, now);
    if (inserted.changes && groupId) setGroupRecords(db, groupId, [requestRecordKey(spec.id)]);
    const row = db.prepare('SELECT * FROM experiment_requests WHERE id=?').get(spec.id) as unknown as RequestRow;
    db.exec('COMMIT');
    if (JSON.stringify(readStoredExperimentTask(JSON.parse(row.spec))) !== fields[0] || row.preference !== fields[1] || row.project !== fields[2]) return null;
    return requestRow(row);
  });
}

export function readExperimentGroups() {
  return useDatabase((db) => ({
    groups: db.prepare('SELECT * FROM experiment_groups ORDER BY created DESC, id').all() as unknown as ExperimentGroup[],
    groupMembership: Object.fromEntries(db.prepare('SELECT record_key, group_id FROM experiment_group_members').all()
      .map(({ record_key, group_id }) => [String(record_key), String(group_id)])),
  }));
}

function setGroupRecords(db: DatabaseSync, id: string | null, records: string[]) {
  if (id) {
    const assign = db.prepare(`INSERT INTO experiment_group_members VALUES (?, ?) ON CONFLICT(record_key)
      DO UPDATE SET group_id=excluded.group_id`);
    for (const key of records) assign.run(key, id);
  } else {
    const clear = db.prepare('DELETE FROM experiment_group_members WHERE record_key=?');
    for (const key of records) clear.run(key);
  }
}

export function saveExperimentGroup(input: Pick<ExperimentGroup, 'title' | 'purpose' | 'conversationId'>, records: string[], existing?: string) {
  return useDatabase((db) => {
    db.exec('BEGIN IMMEDIATE');
    const id = existing ?? randomUUID().replaceAll('-', '');
    const { title, purpose, conversationId } = input;
    const saved = existing
      ? db.prepare('UPDATE experiment_groups SET title=?, purpose=?, conversationId=? WHERE id=?').run(title, purpose, conversationId, id)
      : db.prepare('INSERT INTO experiment_groups VALUES (?, ?, ?, ?, ?)').run(id, title, purpose, conversationId, Date.now());
    if (!saved.changes) return null;
    setGroupRecords(db, id, records);
    db.exec('COMMIT');
    return id;
  });
}

export function assignExperimentGroup(id: string | null, records: string[]) {
  return useDatabase((db) => {
    db.exec('BEGIN IMMEDIATE');
    if (id && !db.prepare('SELECT id FROM experiment_groups WHERE id=?').get(id)) return false;
    setGroupRecords(db, id, records);
    db.exec('COMMIT');
    return true;
  });
}

export function claimExperimentRequest(id: string, server: string, key: string) {
  return useDatabase((db) => !!db.prepare(`UPDATE experiment_requests SET state='submitting', target=?, targetKey=?, updated=?, note=''
    WHERE id=? AND state='waiting' AND (target IS NULL OR (target=? AND targetKey=?))`).run(server, key, Date.now(), id, server, key).changes);
}

export function settleExperimentRequest(id: string, server: string, state: ExperimentRequestState, note = '', keepServer = true) {
  return useDatabase((db) => !!db.prepare(`UPDATE experiment_requests SET state=?, target=?, targetKey=CASE WHEN ? THEN targetKey END, note=?, updated=?
    WHERE id=? AND state IN ('waiting','submitting','review') AND target=?`).run(state, keepServer ? server : null, Number(keepServer), note, Date.now(), id, server).changes);
}

export function queuePlannedExperiment(id: string, preference: string[]) {
  return useDatabase((db) => !!db.prepare(`UPDATE experiment_requests SET state='waiting', preference=?, updated=?, note=''
    WHERE id=? AND state='planned' AND target IS NULL`).run(JSON.stringify(preference), Date.now(), id).changes);
}

export function changePendingExperiment(id: string, expected: 'planned' | 'review' | 'waiting', next: 'waiting' | 'cancelled') {
  return useDatabase((db) => !!db.prepare(`UPDATE experiment_requests SET state=?, updated=?, note='' WHERE id=? AND state=?
    AND (? != 'cancelled' OR target IS NULL)`).run(next, Date.now(), id, expected, next).changes);
}

export function experimentJobProjects(server: string) {
  return useDatabase((db) => {
    const rows = db.prepare('SELECT provider, job, project FROM experiment_job_projects WHERE server=?').all(server) as
      { provider: string; job: string; project: string }[];
    return new Map<string, ExperimentProject | null>(rows.map(({ provider, job, project }) => [provider + '/' + job, JSON.parse(project)]));
  });
}

export function setExperimentJobProject(server: string, provider: string, job: string, project: ExperimentProject | null) {
  useDatabase((db) => {
    db.prepare(`INSERT INTO experiment_job_projects VALUES (?, ?, ?, ?) ON CONFLICT(server,provider,job)
      DO UPDATE SET project=excluded.project`).run(server, provider, job, JSON.stringify(project));
  });
}

export function workerExperimentArchives(server: string) {
  return useDatabase((db) => (db.prepare('SELECT body FROM experiment_worker_archives WHERE server=?').all(server) as { body: string }[])
    .map(({ body }) => JSON.parse(body) as ExperimentArchive));
}

export function archiveWorkerExperiment(server: string, job: ExperimentJob) {
  useDatabase((db) => {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT body FROM experiment_worker_archives WHERE server=? AND provider=? AND job=?')
      .get(server, job.provider, job.id);
    const previous = typeof row?.body === 'string' ? JSON.parse(row.body) as ExperimentArchive : undefined;
    if (!previous?.archived) {
      const now = new Date().toISOString();
      const record: ExperimentArchive = {
        id: job.id, provider: job.provider, title: job.title, taskType: job.taskType, notes: job.notes, parameters: job.parameters,
        map: job.map, algorithm: job.algorithm, label: job.label, status: job.status,
        times: job.times, phases: job.phases, recordId: previous?.recordId ?? randomUUID().replaceAll('-', ''),
        archived: true, archivedAt: now, events: [...(previous?.events ?? []), { action: 'archive', at: now, actor: 'White Night City', note: '' }],
      };
      db.prepare(`INSERT INTO experiment_worker_archives VALUES (?, ?, ?, ?) ON CONFLICT(server,provider,job)
        DO UPDATE SET body=excluded.body`).run(server, job.provider, job.id, JSON.stringify(record));
    }
    db.exec('COMMIT');
  });
}

export function restoreWorkerExperiment(server: string, record: ExperimentArchive) {
  useDatabase((db) => {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT body FROM experiment_worker_archives WHERE server=? AND provider=? AND job=?')
      .get(server, record.provider, record.id);
    if (typeof row?.body === 'string') {
      const latest = JSON.parse(row.body) as ExperimentArchive;
      if (latest.archived) {
        latest.archived = false;
        latest.events.push({ action: 'restore', at: new Date().toISOString(), actor: 'White Night City', note: '' });
        db.prepare('UPDATE experiment_worker_archives SET body=? WHERE server=? AND provider=? AND job=?')
          .run(JSON.stringify(latest), server, record.provider, record.id);
      }
    }
    db.exec('COMMIT');
  });
}
