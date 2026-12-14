import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentFilter, AgentProvider } from '../data/agents.ts';
import { contentDirectory } from '../db/content.ts';
import type { WorkTurn } from '../data/dispatch-work.ts';
import type { PersonalDirection } from '../data/dispatch-directions.ts';
import type { ExperimentConversation } from '../data/experiment-console.ts';
import { activeBiweeklyPeriod } from '../data/biweekly.ts';
import { installCompanion, recordPlanGrowth, type CompletedPlan } from './companion-store.ts';
import {
  addCalendarDays, categories, dateCount, dayMilliseconds, midnight, portalDay, validDay,
  type AgendaItem, type Dates, type TaskCategory, type TaskStats, type TrainingDayDetail, type TrainingItem, type TrainingSessionDetail,
} from '../data/dispatch.ts';

export class DispatchInputError extends Error {}
const schemaVersion = 6;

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
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS codex_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
        category_override TEXT CHECK (category_override IN ('research','minigame','misc')),
        provider TEXT NOT NULL DEFAULT 'codex'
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
      CREATE TABLE IF NOT EXISTS codex_directions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, color TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS codex_direction_assignments (
        task_id TEXT PRIMARY KEY REFERENCES codex_tasks(id) ON DELETE CASCADE,
        direction_id TEXT NOT NULL REFERENCES codex_directions(id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX IF NOT EXISTS codex_by_direction ON codex_direction_assignments(direction_id);
      CREATE TABLE IF NOT EXISTS agenda_items (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
        notes TEXT NOT NULL, important INTEGER NOT NULL, urgent INTEGER NOT NULL,
        done INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS agenda_days ON agenda_items(removed, day);
      CREATE TABLE IF NOT EXISTS dispatch_edits (module TEXT PRIMARY KEY, updated_ms INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS training_days (day TEXT PRIMARY KEY, synced_ms INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS training_items (
        id TEXT PRIMARY KEY, day TEXT NOT NULL REFERENCES training_days(day), title TEXT NOT NULL, kind TEXT NOT NULL,
        seconds REAL, distance REAL, distance_unit TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS training_dates ON training_items(day);
      CREATE TABLE IF NOT EXISTS training_details (
        day TEXT PRIMARY KEY REFERENCES training_days(day), synced_ms INTEGER NOT NULL, sessions TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS companion_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), config_json TEXT NOT NULL
      ) STRICT;
    `);
    if (db.prepare('PRAGMA user_version').get()?.user_version !== schemaVersion) {
      db.exec('BEGIN IMMEDIATE');
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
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
        `);
      } else if (!Number.isInteger(version) || version < 0 || version > schemaVersion) {
        throw new Error('Unsupported Dispatch database schema version.');
      }
      if (version <= 2) installCompanion(db);
      if (version <= 3) installBiweekly(db);
      if (version === 4) {
        const update = db.prepare('UPDATE biweekly_boundaries SET start_day = ? WHERE period_id = ?');
        for (const [id, day] of readBiweeklyBoundaries(db)) update.run(addCalendarDays(day, -7), id);
      }
      const taskColumns = db.prepare('PRAGMA table_info(codex_tasks)').all().map((row) => String(row.name));
      if (!taskColumns.includes('provider')) {
        db.exec("ALTER TABLE codex_tasks ADD COLUMN provider TEXT NOT NULL DEFAULT 'codex'");
      }
      db.exec(`PRAGMA user_version = ${schemaVersion}`);
      db.exec('COMMIT');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function installBiweekly(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS biweekly_boundaries (
      period_id INTEGER PRIMARY KEY, start_day TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS codex_period_directions (
      period_id INTEGER NOT NULL,
      direction_id TEXT NOT NULL REFERENCES codex_directions(id),
      name TEXT NOT NULL, color TEXT NOT NULL,
      active INTEGER NOT NULL CHECK (active IN (0, 1)),
      PRIMARY KEY (period_id, direction_id)
    ) STRICT;
  `);
  const { id } = activeBiweeklyPeriod(readBiweeklyBoundaries(db));
  db.prepare(`
    INSERT OR IGNORE INTO codex_period_directions (period_id, direction_id, name, color, active)
    SELECT ?, id, name, color, 1 FROM codex_directions ORDER BY rowid
  `).run(id);
}

export function readBiweeklyBoundaries(db: DatabaseSync) {
  const rows = db.prepare('SELECT period_id AS id, start_day AS day FROM biweekly_boundaries').all() as { id: number; day: string }[];
  return new Map(rows.map(({ id, day }) => [id, day]));
}

export function periodForDirectionWrite(db: DatabaseSync, expected: unknown) {
  const current = activeBiweeklyPeriod(readBiweeklyBoundaries(db));
  if (expected !== undefined && expected !== current.id) throw new DispatchInputError('The current period changed. Reopen Personal directions and try again.');
  return current;
}

export function codexPeriodDirections(db: DatabaseSync, id: number, includeRemoved = false) {
  return db.prepare(`
    SELECT direction_id AS id, name, color FROM codex_period_directions
    WHERE period_id = ? AND (active = 1 OR ?) ORDER BY rowid
  `).all(id, Number(includeRemoved)) as unknown as PersonalDirection[];
}

export function addPeriodDirection(db: DatabaseSync, period: number, { id, name, color }: PersonalDirection) {
  db.prepare(`
    INSERT INTO codex_period_directions (period_id, direction_id, name, color, active) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(period_id, direction_id) DO UPDATE SET name = excluded.name, color = excluded.color, active = 1
  `).run(period, id, name, color);
}

export function dateRange(from: unknown, to: unknown): Dates {
  if (typeof from !== 'string' || typeof to !== 'string' || !validDay(from) || !validDay(to) || to < from
    || dateCount({ from, to }) > 366) throw new DispatchInputError('Choose a valid date range of up to 366 days.');
  return { from, to };
}

export function storeCodex(
  rows: TurnMetric[],
  metadata: Map<string, { title: string; category: TaskCategory | null }>,
  files: number,
  limited: boolean,
  provider: AgentProvider = 'codex',
) {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const task = db.prepare(`
      INSERT INTO codex_tasks (id, title, category, provider) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        provider = excluded.provider,
        category = CASE
          WHEN codex_tasks.category IN ('research', 'minigame', 'misc') THEN codex_tasks.category
          ELSE excluded.category
        END
    `);
    for (const [id, data] of metadata) task.run(id, data.title, data.category ?? 'unassigned', provider);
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
      INSERT INTO dispatch_sync VALUES (?, ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET synced_at = excluded.synced_at, files = excluded.files, limited = excluded.limited
    `).run(provider, new Date().toISOString(), files, Number(limited));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function codexTasksIn(db: DatabaseSync, dates: Dates, agent: AgentFilter = 'all') {
  const from = midnight(dates.from), until = midnight(dates.to) + dayMilliseconds;
  const filter = agent === 'all' ? '' : ' AND m.provider = ?';
  const params = agent === 'all' ? [from, until] : [from, until, agent];
  return db.prepare(`
      SELECT t.task_id AS id, m.provider, m.title, NULLIF(COALESCE(m.category_override, m.category), 'unassigned') AS category, d.direction_id AS directionId,
        SUM(CASE WHEN t.main = 1 AND t.started_ms > 0 AND t.ended_ms > from_ms AND t.started_ms < until_ms
            THEN MAX(0, MIN(t.ended_ms, until_ms) - MAX(t.started_ms, from_ms)) ELSE 0 END) AS milliseconds,
        SUM(CASE WHEN t.main = 1 AND t.ended_ms >= from_ms AND t.ended_ms < until_ms THEN t.exchange ELSE 0 END) AS exchanges,
        SUM(CASE WHEN t.usage_ms >= from_ms AND t.usage_ms < until_ms THEN t.tokens ELSE 0 END) AS tokens,
        NULLIF((SELECT MAX(observed_ms) FROM codex_turns AS latest WHERE latest.task_id = m.id), 0) AS lastActive
      FROM codex_turns t JOIN codex_tasks m ON m.id = t.task_id
      LEFT JOIN codex_direction_assignments d ON d.task_id = t.task_id
      CROSS JOIN (SELECT ? AS from_ms, ? AS until_ms)
      WHERE ((t.started_ms > 0 AND t.ended_ms > from_ms AND t.started_ms < until_ms)
        OR (t.ended_ms >= from_ms AND t.ended_ms < until_ms) OR (t.usage_ms >= from_ms AND t.usage_ms < until_ms)
        OR (t.observed_ms >= from_ms AND t.observed_ms < until_ms) OR (t.started_ms >= from_ms AND t.started_ms < until_ms))${filter}
      GROUP BY t.task_id ORDER BY tokens DESC, m.title
  `).all(...params) as unknown as TaskStats[];
}

export function taskProvider(id: string): AgentProvider | null {
  const db = dispatchDatabase();
  try {
    const row = db.prepare('SELECT provider FROM codex_tasks WHERE id = ?').get(id);
    return row?.provider === 'antigravity' ? 'antigravity' : row?.provider === 'codex' ? 'codex' : null;
  } finally { db.close(); }
}

export function codexExperimentConversations(ids?: string[]): ExperimentConversation[] {
  if (ids && !ids.length) return [];
  const db = dispatchDatabase();
  try {
    if (!ids) return db.prepare(`SELECT id, title, provider FROM codex_tasks AS task
      ORDER BY (SELECT MAX(observed_ms) FROM codex_turns WHERE task_id = task.id) DESC, title
      LIMIT 200`).all() as unknown as ExperimentConversation[];
    const find = db.prepare('SELECT id, title, provider FROM codex_tasks WHERE id=?');
    return [...new Set(ids)].flatMap((id) => (find.get(id) as unknown as ExperimentConversation | undefined) ?? []);
  } finally { db.close(); }
}

function readSyncSummary(db: DatabaseSync, agent: AgentFilter) {
  if (agent !== 'all') {
    const sync = db.prepare('SELECT synced_at, files, limited FROM dispatch_sync WHERE source = ?').get(agent);
    return sync ? { at: String(sync.synced_at), files: Number(sync.files), limited: !!sync.limited } : null;
  }
  const rows = db.prepare("SELECT synced_at, files, limited FROM dispatch_sync WHERE source IN ('codex', 'antigravity')").all();
  if (!rows.length) return null;
  const latest = rows.reduce((best, item) => String(item.synced_at) > String(best.synced_at) ? item : best);
  return {
    at: String(latest.synced_at),
    files: rows.reduce((sum, item) => sum + Number(item.files), 0),
    limited: rows.some((item) => !!item.limited),
  };
}

export function codexStats(dates: Dates, periodId?: number, agent: AgentFilter = 'all') {
  const db = dispatchDatabase();
  try {
    const tasks = codexTasksIn(db, dates, agent);
    const reviewed = readSyncSummary(db, agent);
    const directions = db.prepare('SELECT id, name, color FROM codex_directions ORDER BY rowid').all() as unknown as PersonalDirection[];
    const palette = codexPeriodDirections(db, periodId ?? activeBiweeklyPeriod(readBiweeklyBoundaries(db)).id);
    return { tasks, directions, palette, reviewed };
  } finally { db.close(); }
}

export function saveDirection(input: Record<string, unknown>): PersonalDirection {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const color = typeof input.color === 'string' ? input.color.toLowerCase() : '';
  const requested = typeof input.id === 'string' ? input.id : undefined;
  if (!name || name.length > 64 || /[\x00-\x1f]/.test(name) || !/^#[a-f0-9]{6}$/.test(color)) {
    throw new DispatchInputError('Enter a short direction name and a valid color.');
  }
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const { id: period } = periodForDirectionWrite(db, input.period);
    const active = codexPeriodDirections(db, period);
    const same = db.prepare('SELECT id, name, color FROM codex_directions WHERE name = ?').get(name) as PersonalDirection | undefined;
    if (same && (requested ? requested !== same.id : active.some((item) => item.id === same.id))) {
      throw new DispatchInputError('A direction with that name already exists.');
    }
    if (requested && !active.some(({ id }) => id === requested)) throw new DispatchInputError('That direction is outside the current palette.');
    const item = { id: requested ?? same?.id ?? randomUUID(), name, color };
    if (requested || same) db.prepare('UPDATE codex_directions SET name = ?, color = ? WHERE id = ?').run(name, color, item.id);
    else db.prepare('INSERT INTO codex_directions VALUES (?, ?, ?)').run(item.id, name, color);
    addPeriodDirection(db, period, item);
    db.exec('COMMIT');
    return item;
  } finally { db.close(); }
}

export function removePeriodDirection(id: string, expectedPeriod?: unknown) {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const { id: period } = periodForDirectionWrite(db, expectedPeriod);
    db.prepare('UPDATE codex_period_directions SET active = 0 WHERE period_id = ? AND direction_id = ?').run(period, id);
    db.exec('COMMIT');
  } finally { db.close(); }
}

export function assignDirection(task: string, direction: unknown) {
  const db = dispatchDatabase();
  try {
    if (direction === null) {
      db.prepare('DELETE FROM codex_direction_assignments WHERE task_id = ?').run(task);
      return;
    }
    if (typeof direction !== 'string' || !db.prepare(`
      INSERT INTO codex_direction_assignments (task_id, direction_id)
      SELECT t.id, d.id FROM codex_tasks t JOIN codex_directions d ON d.id = ? WHERE t.id = ?
      ON CONFLICT(task_id) DO UPDATE SET direction_id = excluded.direction_id
    `).run(direction, task).changes) throw new DispatchInputError('Choose an available conversation and direction.');
  } finally { db.close(); }
}

export function conversationTurns(task: string, dates: Dates, offset: number, limit: number, turn?: string) {
  const db = dispatchDatabase();
  try {
    return db.prepare(`SELECT turn_id AS id, ended_ms AS at FROM codex_turns
      WHERE task_id = ? AND thread_id = ? AND main = 1 AND exchange = 1 AND ended_ms >= ? AND ended_ms < ?
      ${turn ? 'AND turn_id = ?' : ''} ORDER BY ended_ms DESC, turn_id DESC LIMIT ? OFFSET ?`)
      .all(task, task, midnight(dates.from), midnight(dates.to) + dayMilliseconds, ...(turn ? [turn] : []), limit, offset) as { id: string; at: number }[];
  } finally { db.close(); }
}

export function categorizeTask(id: string, category: string | null) {
  const pending = category === null || category === '' || category === 'unassigned';
  if (!pending && !Object.hasOwn(categories, category)) throw new DispatchInputError('Choose one of the three task groups or pending assignment.');
  const db = dispatchDatabase();
  try {
    const result = pending
      ? db.prepare("UPDATE codex_tasks SET category = 'unassigned', category_override = NULL WHERE id = ?").run(id)
      : db.prepare('UPDATE codex_tasks SET category_override = ? WHERE id = ?').run(category, id);
    if (!result.changes) {
      throw new DispatchInputError('The task is not in the local catalogue.');
    }
  } finally { db.close(); }
}

export function codexWorkTurns(dates: Dates, agent: AgentFilter = 'all') {
  const db = dispatchDatabase();
  try {
    const from = midnight(dates.from), until = midnight(dates.to) + dayMilliseconds;
    const filter = agent === 'all' ? '' : ' AND m.provider = ?';
    const params = agent === 'all' ? [from, until] : [from, until, agent];
    return db.prepare(`
      SELECT t.task_id AS conversationId, m.title, NULLIF(COALESCE(m.category_override, m.category), 'unassigned') AS category,
        t.started_ms AS started, CASE WHEN t.main = 1 THEN t.ended_ms ELSE 0 END AS ended,
        CASE WHEN t.main = 1 THEN t.exchange ELSE 0 END AS exchanges,
        t.tokens, t.usage_ms AS usageAt
      FROM codex_turns t JOIN codex_tasks m ON m.id = t.task_id
      CROSS JOIN (SELECT ? AS from_ms, ? AS until_ms)
      WHERE ((t.main = 1 AND t.started_ms > 0 AND t.ended_ms > from_ms AND t.started_ms < until_ms)
        OR (t.main = 1 AND t.exchange > 0 AND t.ended_ms >= from_ms AND t.ended_ms < until_ms)
        OR (t.tokens > 0 AND t.usage_ms >= from_ms AND t.usage_ms < until_ms))${filter}
    `).all(...params) as unknown as WorkTurn[];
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

export function noteDispatchEdit(db: DatabaseSync, module: 'agenda' | 'biweekly') {
  db.prepare(`INSERT INTO dispatch_edits VALUES (?,?) ON CONFLICT(module) DO UPDATE SET updated_ms = excluded.updated_ms`)
    .run(module, Date.now());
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
    db.exec('BEGIN IMMEDIATE');
    let itemId: number | bigint;
    let wasDone = false;
    if (id !== null) {
      const previous = db.prepare('SELECT done FROM agenda_items WHERE id = ? AND removed = 0').get(id);
      if (!previous) throw new DispatchInputError('The agenda item is unavailable.');
      wasDone = previous.done === 1;
      db.prepare('UPDATE agenda_items SET title=?, day=?, start_time=?, end_time=?, notes=?, important=?, urgent=?, done=? WHERE id=?').run(...values, id);
      itemId = id;
    } else {
      itemId = db.prepare('INSERT INTO agenda_items (title,day,start_time,end_time,notes,important,urgent,done) VALUES (?,?,?,?,?,?,?,?)').run(...values).lastInsertRowid;
    }
    if (!wasDone && data.done === true) recordPlanGrowth(db, { id: itemId, day, important: values[5], urgent: values[6] });
    noteDispatchEdit(db, 'agenda');
    db.exec('COMMIT');
  } finally { db.close(); }
}

export function changeAgenda(id: unknown, action: 'toggle' | 'archive') {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new DispatchInputError('Choose an agenda item.');
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const update = action === 'toggle' ? 'done = 1 - done' : 'removed = 1';
    const item = db.prepare('UPDATE agenda_items SET ' + update + ' WHERE id = ? AND removed = 0 RETURNING id, day, important, urgent, done')
      .get(id) as (CompletedPlan & { done: number }) | undefined;
    if (!item) throw new DispatchInputError('The agenda item is unavailable.');
    if (action === 'toggle' && item.done === 1) recordPlanGrowth(db, item);
    noteDispatchEdit(db, 'agenda');
    db.exec('COMMIT');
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
