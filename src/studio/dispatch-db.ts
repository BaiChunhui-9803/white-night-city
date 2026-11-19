import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import type { WorkTurn } from '../data/dispatch-work.ts';
import {
  categories, dateCount, dayMilliseconds, midnight, portalDay, validDay,
  type AgendaItem, type Dates, type TaskCategory, type TaskStats, type TrainingDayDetail, type TrainingItem, type TrainingSessionDetail,
} from '../data/dispatch.ts';

export class DispatchInputError extends Error {}

export interface TurnMetric {
  taskId: string;
  threadId: string;
  turnId: string;
  started: number;
  ended: number;
  usageAt: number;
  lastActive: number;
  exchange: boolean;
  tokens: number;
  main: boolean;
}

export function dispatchDatabase() {
  const path = contentDirectory();
  mkdirSync(path, { recursive: true });
  const db = new DatabaseSync(join(path, 'dispatch.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS codex_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
        category_override TEXT CHECK (category_override IN ('research','minigame','misc'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS codex_turns (
        task_id TEXT NOT NULL REFERENCES codex_tasks(id), thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
        started_ms INTEGER NOT NULL, ended_ms INTEGER NOT NULL, usage_ms INTEGER NOT NULL,
        exchange INTEGER NOT NULL, tokens INTEGER NOT NULL, main INTEGER NOT NULL,
        PRIMARY KEY (thread_id, turn_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS codex_activity_dates ON codex_turns(started_ms, ended_ms, usage_ms);
      CREATE TABLE IF NOT EXISTS dispatch_sync (
        source TEXT PRIMARY KEY, synced_at TEXT NOT NULL, files INTEGER NOT NULL, limited INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agenda_items (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
        notes TEXT NOT NULL, important INTEGER NOT NULL, urgent INTEGER NOT NULL,
        done INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS agenda_days ON agenda_items(removed, day);
      CREATE TABLE IF NOT EXISTS training_days (day TEXT PRIMARY KEY, synced_ms INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS training_items (
        id TEXT PRIMARY KEY, day TEXT NOT NULL REFERENCES training_days(day), title TEXT NOT NULL, kind TEXT NOT NULL,
        seconds REAL, distance REAL, distance_unit TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS training_dates ON training_items(day);
      CREATE TABLE IF NOT EXISTS training_details (
        day TEXT PRIMARY KEY REFERENCES training_days(day), synced_ms INTEGER NOT NULL, sessions TEXT NOT NULL
      ) STRICT;
    `);
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 2) {
      db.exec('BEGIN IMMEDIATE');
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) {
        db.exec(`
          ALTER TABLE training_items ADD COLUMN started_ms INTEGER;
          ALTER TABLE training_items ADD COLUMN ended_ms INTEGER;
        `);
      }
      if (version === 0 || version === 1) {
        db.exec(`
          ALTER TABLE codex_turns ADD COLUMN observed_ms INTEGER NOT NULL DEFAULT 0;
          UPDATE codex_turns SET observed_ms = MAX(started_ms, ended_ms, usage_ms);
          CREATE INDEX IF NOT EXISTS codex_task_activity ON codex_turns(task_id, observed_ms);
          PRAGMA user_version = 2;
        `);
      } else if (version !== 2) {
        throw new Error('Unsupported Dispatch database schema version.');
      }
      db.exec('COMMIT');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function dateRange(from: unknown, to: unknown): Dates {
  if (typeof from !== 'string' || typeof to !== 'string' || !validDay(from) || !validDay(to) || to < from
    || dateCount({ from, to }) > 366) throw new DispatchInputError('Choose a valid date range of up to 366 days.');
  return { from, to };
}

export function storeCodex(
  rows: TurnMetric[], metadata: Map<string, { title: string; category: TaskCategory }>, files: number, limited: boolean,
) {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const task = db.prepare(`
      INSERT INTO codex_tasks (id, title, category) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, category = excluded.category
    `);
    for (const [id, data] of metadata) task.run(id, data.title, data.category);
    const store = db.prepare(`
      INSERT INTO codex_turns (task_id, thread_id, turn_id, started_ms, ended_ms, usage_ms, exchange, tokens, main, observed_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id, turn_id) DO UPDATE SET
        task_id = excluded.task_id,
        started_ms = CASE WHEN excluded.started_ms > 0 THEN excluded.started_ms ELSE codex_turns.started_ms END,
        ended_ms = MAX(codex_turns.ended_ms, excluded.ended_ms),
        usage_ms = MAX(codex_turns.usage_ms, excluded.usage_ms),
        exchange = MAX(codex_turns.exchange, excluded.exchange),
        tokens = MAX(codex_turns.tokens, excluded.tokens),
        main = excluded.main,
        observed_ms = MAX(codex_turns.observed_ms, excluded.observed_ms)
    `);
    for (const row of rows) {
      store.run(row.taskId, row.threadId, row.turnId, row.started, row.ended, row.usageAt, Number(row.exchange), row.tokens, Number(row.main), row.lastActive);
    }
    db.prepare(`
      INSERT INTO dispatch_sync VALUES ('codex', ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET synced_at = excluded.synced_at, files = excluded.files, limited = excluded.limited
    `).run(new Date().toISOString(), files, Number(limited));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function codexStats(dates: Dates) {
  const db = dispatchDatabase();
  try {
    const from = midnight(dates.from), until = midnight(dates.to) + dayMilliseconds;
    const rows = db.prepare(`
      SELECT t.task_id AS id, m.title, COALESCE(m.category_override, m.category) AS category,
        SUM(CASE WHEN t.main = 1 AND t.started_ms > 0 AND t.ended_ms > from_ms AND t.started_ms < until_ms
            THEN MAX(0, MIN(t.ended_ms, until_ms) - MAX(t.started_ms, from_ms)) ELSE 0 END) AS milliseconds,
        SUM(CASE WHEN t.main = 1 AND t.ended_ms >= from_ms AND t.ended_ms < until_ms THEN t.exchange ELSE 0 END) AS exchanges,
        SUM(CASE WHEN t.usage_ms >= from_ms AND t.usage_ms < until_ms THEN t.tokens ELSE 0 END) AS tokens,
        NULLIF((SELECT MAX(observed_ms) FROM codex_turns AS latest WHERE latest.task_id = m.id), 0) AS lastActive
      FROM codex_turns t JOIN codex_tasks m ON m.id = t.task_id
      CROSS JOIN (SELECT ? AS from_ms, ? AS until_ms)
      WHERE (t.ended_ms >= from_ms AND t.started_ms < until_ms) OR (t.usage_ms >= from_ms AND t.usage_ms < until_ms)
        OR (t.observed_ms >= from_ms AND t.observed_ms < until_ms) OR (t.started_ms >= from_ms AND t.started_ms < until_ms)
      GROUP BY t.task_id ORDER BY tokens DESC, m.title
    `).all(from, until) as unknown as TaskStats[];
    const sync = db.prepare("SELECT synced_at, files, limited FROM dispatch_sync WHERE source = 'codex'").get();
    return { tasks: rows, reviewed: sync ? { at: String(sync.synced_at), files: Number(sync.files), limited: !!sync.limited } : null };
  } finally { db.close(); }
}

export function categorizeTask(id: string, category: string) {
  if (!Object.hasOwn(categories, category)) throw new DispatchInputError('Choose one of the three task groups.');
  const db = dispatchDatabase();
  try {
    if (!db.prepare('UPDATE codex_tasks SET category_override = ? WHERE id = ?').run(category, id).changes) {
      throw new DispatchInputError('The task is not in the local catalogue.');
    }
  } finally { db.close(); }
}

export function codexWorkTurns(dates: Dates) {
  const db = dispatchDatabase();
  try {
    const from = midnight(dates.from), until = midnight(dates.to) + dayMilliseconds;
    return db.prepare(`
      SELECT t.task_id AS conversationId, m.title, COALESCE(m.category_override, m.category) AS category,
        t.started_ms AS started, CASE WHEN t.main = 1 THEN t.ended_ms ELSE 0 END AS ended,
        CASE WHEN t.main = 1 THEN t.exchange ELSE 0 END AS exchanges,
        t.tokens, t.usage_ms AS usageAt
      FROM codex_turns t JOIN codex_tasks m ON m.id = t.task_id
      CROSS JOIN (SELECT ? AS from_ms, ? AS until_ms)
      WHERE (t.main = 1 AND t.started_ms > 0 AND t.ended_ms > from_ms AND t.started_ms < until_ms)
        OR (t.main = 1 AND t.exchange > 0 AND t.ended_ms >= from_ms AND t.ended_ms < until_ms)
        OR (t.tokens > 0 AND t.usage_ms >= from_ms AND t.usage_ms < until_ms)
    `).all(from, until) as unknown as WorkTurn[];
  } finally { db.close(); }
}

type AgendaRow = Omit<AgendaItem, 'important' | 'urgent' | 'done'> & { important: number; urgent: number; done: number; removed: number };

export function readAgenda(month?: string) {
  const db = dispatchDatabase();
  try {
    const rows = db.prepare(`
      SELECT id, title, day, start_time AS start, end_time AS end, notes, important, urgent, done, removed
      FROM agenda_items WHERE ? IS NULL OR day = '' OR substr(day, 1, 7) = ?
      ORDER BY day = '', day, start_time, id
    `).all(month ?? null, month ?? null) as unknown as AgendaRow[];
    const agenda: AgendaItem[] = [], archivedAgenda: AgendaItem[] = [];
    for (const { removed, important, urgent, done, ...row } of rows) {
      const list = removed ? archivedAgenda : agenda;
      list.push({ ...row, important: !!important, urgent: !!urgent, done: !!done });
    }
    return { agenda, archivedAgenda };
  } finally { db.close(); }
}

export function setAgenda(data: Record<string, unknown>) {
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const day = String(data.day ?? ''), start = String(data.start ?? ''), end = String(data.end ?? '');
  const notes = typeof data.notes === 'string' ? data.notes.trim() : '';
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!title || title.length > 140 || notes.length > 1500 || (day && !validDay(day))
    || (start && !time.test(start)) || (end && !time.test(end)) || (end && (!start || end < start))
    || (!day && (start || end))) throw new DispatchInputError('Enter a title and a valid date and time.');
  const id = data.id === undefined ? null : Number(data.id);
  if (id !== null && (!Number.isSafeInteger(id) || id < 1)) throw new DispatchInputError('Choose a valid agenda item.');
  const values = [title, day, start, end, notes, Number(data.important === true), Number(data.urgent === true), Number(data.done === true)] as const;
  const db = dispatchDatabase();
  try {
    if (id !== null) {
      const result = db.prepare('UPDATE agenda_items SET title=?, day=?, start_time=?, end_time=?, notes=?, important=?, urgent=?, done=? WHERE id=? AND removed=0').run(...values, id);
      if (!result.changes) throw new DispatchInputError('The agenda item is unavailable.');
    } else {
      db.prepare('INSERT INTO agenda_items (title,day,start_time,end_time,notes,important,urgent,done) VALUES (?,?,?,?,?,?,?,?)').run(...values);
    }
  } finally { db.close(); }
}

export function changeAgenda(id: unknown, action: 'toggle' | 'archive') {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new DispatchInputError('Choose an agenda item.');
  const db = dispatchDatabase();
  try {
    const update = action === 'toggle' ? 'done = 1 - done' : 'removed = 1';
    if (!db.prepare('UPDATE agenda_items SET ' + update + ' WHERE id = ? AND removed = 0').run(id).changes) {
      throw new DispatchInputError('The agenda item is unavailable.');
    }
  } finally { db.close(); }
}

export function cacheTraining(day: string, items: TrainingItem[], now = Date.now(), details?: TrainingSessionDetail[]) {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO training_days VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET synced_ms = excluded.synced_ms').run(day, now);
    db.prepare('DELETE FROM training_items WHERE day = ?').run(day);
    const insert = db.prepare(`
      INSERT INTO training_items (id, day, title, kind, seconds, distance, distance_unit, started_ms, ended_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of items) {
      insert.run(item.id, day, item.title, item.kind, item.seconds, item.distance, item.distanceUnit, item.startedAt, item.endedAt);
    }
    if (details) db.prepare(`
      INSERT INTO training_details VALUES (?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET synced_ms = excluded.synced_ms, sessions = excluded.sessions
    `).run(day, now, JSON.stringify(details));
    db.exec('COMMIT');
  } finally { db.close(); }
}

export function trainingDetail(day: string): TrainingDayDetail | null {
  const db = dispatchDatabase();
  try {
    const row = db.prepare(`
      SELECT d.sessions FROM training_details d JOIN training_days t ON t.day = d.day
      WHERE d.day = ? AND d.synced_ms >= t.synced_ms
    `).get(day);
    return row ? { day, sessions: JSON.parse(String(row.sessions)) as TrainingSessionDetail[] } : null;
  } finally { db.close(); }
}

function readTrainingDays(db: DatabaseSync, dates: Dates) {
  return new Map(db.prepare('SELECT day, synced_ms FROM training_days WHERE day BETWEEN ? AND ? ORDER BY day')
    .all(dates.from, dates.to).map((row) => [String(row.day), Number(row.synced_ms)]));
}

export function lastTrainingDays(dates: Dates) {
  const db = dispatchDatabase();
  try { return readTrainingDays(db, dates); }
  finally { db.close(); }
}

export function trainingStats(dates: Dates, configured: boolean) {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN');
    const checks = readTrainingDays(db, dates);
    const last = Math.max(0, ...checks.values());
    const rows = db.prepare(`
      SELECT id, day, title, kind, seconds, distance, distance_unit AS distanceUnit,
        started_ms AS startedAt, ended_ms AS endedAt FROM training_items
      WHERE day BETWEEN ? AND ? ORDER BY day DESC, started_ms DESC, title
    `).all(dates.from, dates.to) as unknown as TrainingItem[];
    db.exec('COMMIT');
    return { configured, items: rows, syncedAt: last ? new Date(last).toISOString() : null, checkedDays: checks.size, checkedDates: [...checks.keys()] };
  } finally { db.close(); }
}

export const currentMonth = () => portalDay().slice(0, 7);
