import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import { addCalendarDays, portalDay, type Dates } from '../data/dispatch.ts';
import type { ActivityReport, SkillActivityRow, SkillActivitySource, SkillEvidenceSignal, SkillOutcome } from './skill-types.ts';
import { refreshControl } from './refresh-control.ts';

export interface ArchivedSkill {
  id: string;
  root_id: string;
  relative_dir: string;
  bucket: string;
  name: string;
  description: string;
}

export interface SkillEvidence {
  id: string;
  skillId: string;
  skillName: string;
  date: string;
  at: number;
  threadId: string | null;
  turnId: string | null;
  group: string;
  signal: SkillEvidenceSignal;
  method: string;
  outcome: SkillOutcome | null;
}

export const CODEX_PROVIDER = 'codex';

export function skillsDatabase() {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'skills.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS skill_archive (
        provider TEXT NOT NULL, id TEXT NOT NULL, root_id TEXT NOT NULL, relative_dir TEXT NOT NULL,
        bucket TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
        PRIMARY KEY (provider, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS skill_evidence (
        provider TEXT NOT NULL, evidence_id TEXT NOT NULL, signal TEXT NOT NULL,
        skill_id TEXT NOT NULL, skill_name TEXT NOT NULL, occurred_on TEXT NOT NULL,
        PRIMARY KEY (provider, evidence_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS skill_evidence_window ON skill_evidence(provider, signal, occurred_on);
      CREATE TABLE IF NOT EXISTS skill_sync (
        provider TEXT PRIMARY KEY, synced_at TEXT NOT NULL, files INTEGER NOT NULL, limited INTEGER NOT NULL
      ) STRICT;
    `);
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 3) {
      db.exec('BEGIN IMMEDIATE');
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) {
        db.exec(`
          ALTER TABLE skill_evidence ADD COLUMN observed_ms INTEGER;
          ALTER TABLE skill_evidence ADD COLUMN thread_id TEXT;
          ALTER TABLE skill_evidence ADD COLUMN turn_id TEXT;
          ALTER TABLE skill_evidence ADD COLUMN event_group TEXT;
          ALTER TABLE skill_evidence ADD COLUMN method TEXT NOT NULL DEFAULT 'legacy-read';
          ALTER TABLE skill_evidence ADD COLUMN outcome TEXT;
          CREATE TABLE skill_capture_offsets (
            provider TEXT NOT NULL, file_key TEXT NOT NULL, byte_offset INTEGER NOT NULL,
            thread_id TEXT, turn_id TEXT, modified_ms INTEGER NOT NULL, tail_key TEXT,
            PRIMARY KEY (provider, file_key)
          ) STRICT;
          CREATE INDEX skill_evidence_activity ON skill_evidence(provider, occurred_on, skill_id);
        `);
      }
      if (version === 0 || version === 2) {
        db.exec('ALTER TABLE skill_capture_offsets ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0; PRAGMA user_version = 3;');
      } else if (version !== 3) {
        throw new Error('Unsupported skill activity database version.');
      }
      db.exec('COMMIT');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function readArchives() {
  const db = skillsDatabase();
  try {
    return db.prepare('SELECT id, root_id, relative_dir, bucket, name, description FROM skill_archive WHERE provider = ? ORDER BY name').all(CODEX_PROVIDER) as unknown as ArchivedSkill[];
  } finally {
    db.close();
  }
}

export function activityDay(date: Date) {
  return portalDay(date);
}

export interface LogOffset {
  key: string;
  offset: number;
  turn: string | null;
  thread?: string | null;
  modified?: number;
  tail?: string | null;
  parserVersion?: number;
}

export function readOffsets() {
  const db = skillsDatabase();
  try {
    const rows = db.prepare(`SELECT file_key AS key, byte_offset AS offset, turn_id AS turn, thread_id AS thread,
      modified_ms AS modified, tail_key AS tail, parser_version AS parserVersion FROM skill_capture_offsets WHERE provider = ?`)
      .all(CODEX_PROVIDER) as unknown as LogOffset[];
    return new Map(rows.map((row) => [row.key, row]));
  } finally {
    db.close();
  }
}

function writeEvents(db: DatabaseSync, entries: SkillEvidence[]) {
  const insert = db.prepare(`
    INSERT INTO skill_evidence (provider,evidence_id,signal,skill_id,skill_name,occurred_on,observed_ms,thread_id,turn_id,event_group,method,outcome)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, evidence_id) DO UPDATE SET observed_ms = excluded.observed_ms, occurred_on = excluded.occurred_on,
      thread_id = excluded.thread_id, turn_id = excluded.turn_id, event_group = excluded.event_group,
      method = excluded.method, outcome = excluded.outcome
    WHERE skill_evidence.observed_ms IS NULL
      OR (skill_evidence.thread_id IS NULL AND excluded.thread_id IS NOT NULL)
      OR (skill_evidence.signal = 'skill-file-read' AND excluded.observed_ms < skill_evidence.observed_ms)
  `);
  let changed = 0;
  for (const entry of entries) {
    changed += Number(insert.run(CODEX_PROVIDER, entry.id, entry.signal, entry.skillId, entry.skillName, entry.date,
      entry.at, entry.threadId, entry.turnId, entry.group, entry.method, entry.outcome).changes);
  }
  return changed;
}

export function recordSkillExecution(entry: SkillEvidence) {
  const db = skillsDatabase();
  try { return writeEvents(db, [entry]); }
  finally { db.close(); }
}

export function writeEvidence(entries: SkillEvidence[], offsets: LogOffset[], files: number, limited: boolean, now: Date) {
  const db = skillsDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const inserted = writeEvents(db, entries);
    const saveOffset = db.prepare(`
      INSERT INTO skill_capture_offsets VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, file_key) DO UPDATE SET byte_offset = excluded.byte_offset, thread_id = excluded.thread_id,
        turn_id = excluded.turn_id, modified_ms = excluded.modified_ms, tail_key = excluded.tail_key, parser_version = excluded.parser_version
      WHERE excluded.parser_version > skill_capture_offsets.parser_version OR (excluded.parser_version = skill_capture_offsets.parser_version
        AND (excluded.modified_ms > skill_capture_offsets.modified_ms OR
          (excluded.modified_ms = skill_capture_offsets.modified_ms AND excluded.byte_offset >= skill_capture_offsets.byte_offset)))
    `);
    for (const offset of offsets) saveOffset.run(CODEX_PROVIDER, offset.key, offset.offset, offset.thread ?? null,
      offset.turn, offset.modified ?? 0, offset.tail ?? null, offset.parserVersion ?? 0);
    db.prepare(`
      INSERT INTO skill_sync VALUES (?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET synced_at = excluded.synced_at, files = excluded.files, limited = excluded.limited
    `).run(CODEX_PROVIDER, now.toISOString(), files, Number(limited));
    db.exec('COMMIT');
    return inserted;
  } finally {
    db.close();
  }
}

const skillObservation = (condition: string) => 'SELECT skill_id AS id, MAX(skill_name) AS name, MIN(occurred_on) AS date FROM skill_evidence WHERE '
  + condition + ' GROUP BY COALESCE(event_group,evidence_id), skill_id';
const rankObservations = (query: string) => 'SELECT id, MAX(name) AS name, COUNT(*) AS count, MAX(date) AS lastDate FROM (' + query
  + ') GROUP BY id ORDER BY count DESC, name';

export function savedSkillActivity(dates?: Dates) {
  const db = skillsDatabase();
  try {
    const stamp = db.prepare('SELECT synced_at FROM skill_sync WHERE provider = ?').get(CODEX_PROVIDER)?.synced_at;
    const rows = dates ? db.prepare(rankObservations(skillObservation('provider = ? AND occurred_on BETWEEN ? AND ?')))
      .all(CODEX_PROVIDER, dates.from, dates.to) as unknown as ActivityReport['ranking'] : [];
    return { syncedAt: typeof stamp === 'string' ? stamp : undefined, rows };
  } finally { db.close(); }
}

export function activityReport(range: 7 | 30, now = new Date(), source: SkillActivitySource = 'all', skill = '', page = 1): ActivityReport {
  const today = activityDay(now);
  const days = Array.from({ length: range }, (_, i) => ({ date: addCalendarDays(today, i - range + 1), count: 0 }));
  const start = days[0].date, end = days[days.length - 1].date;
  const db = skillsDatabase();
  try {
    const condition = 'provider = ? AND occurred_on BETWEEN ? AND ?';
    const params = [CODEX_PROVIDER, start, end];
    const filtered = condition + (source === 'all' ? '' : ' AND signal = ?');
    const filteredParams = source === 'all' ? params : [...params, source];
    const observations = skillObservation(filtered);
    const totals = db.prepare('SELECT date, COUNT(*) AS count FROM (' + observations + ') GROUP BY date').all(...filteredParams);
    const byDay = new Map(totals.map((row) => [String(row.date), Number(row.count)]));
    for (const day of days) day.count = byDay.get(day.date) ?? 0;
    const ranking = db.prepare(rankObservations(observations))
      .all(...filteredParams) as unknown as ActivityReport['ranking'];
    const bySignal: ActivityReport['bySignal'] = { 'skill-file-read': 0, 'skill-selected': 0, 'skill-executed': 0 };
    for (const row of db.prepare('SELECT signal, COUNT(DISTINCT COALESCE(event_group,evidence_id)) AS n FROM skill_evidence WHERE ' + condition + ' GROUP BY signal').all(...params)) {
      if (Object.hasOwn(bySignal, String(row.signal))) bySignal[row.signal as SkillEvidenceSignal] = Number(row.n);
    }
    const logCondition = filtered + (skill ? ' AND skill_id = ?' : '');
    const logParams = skill ? [...filteredParams, skill] : filteredParams;
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM skill_evidence WHERE ' + logCondition).get(...logParams)?.n ?? 0);
    const pageSize = 25;
    const currentPage = Math.max(1, Math.min(Math.ceil(total / pageSize), page));
    const rows = db.prepare(`
      SELECT evidence_id AS id, skill_id AS skillId, skill_name AS skillName, occurred_on AS day, observed_ms AS at,
        thread_id AS threadId, NULL AS threadTitle, turn_id AS turnId, signal, method, outcome FROM skill_evidence
      WHERE ${logCondition} ORDER BY occurred_on DESC, observed_ms DESC, skill_name, evidence_id LIMIT ? OFFSET ?
    `).all(...logParams, pageSize, (currentPage - 1) * pageSize) as unknown as SkillActivityRow[];
    const sync = db.prepare('SELECT synced_at, files, limited FROM skill_sync WHERE provider = ?').get(CODEX_PROVIDER);
    const policy = refreshControl('codex-skills');
    return {
      start, end, total: days.reduce((total, day) => total + day.count, 0), activeSkills: ranking.length, bySignal, days, ranking,
      lastSync: sync ? { at: String(sync.synced_at), files: Number(sync.files), limited: !!sync.limited } : null,
      automatic: policy.enabled, intervalSeconds: policy.seconds,
      log: { rows, total, page: currentPage, pageSize },
    };
  } finally {
    db.close();
  }
}
