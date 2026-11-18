import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import type { ActivityReport } from './skill-types.ts';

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
      CREATE TABLE IF NOT EXISTS skill_log_offsets (
        provider TEXT NOT NULL, file_key TEXT NOT NULL, byte_offset INTEGER NOT NULL, turn_key TEXT,
        PRIMARY KEY (provider, file_key)
      ) STRICT;
    `);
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

// Studio uses local calendar days in the timezone of the machine running Codex.
export function activityDay(date: Date) {
  return [String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export interface LogOffset {
  key: string;
  offset: number;
  turn: string | null;
}

export function readOffsets() {
  const db = skillsDatabase();
  try {
    const rows = db.prepare('SELECT file_key AS key, byte_offset AS offset, turn_key AS turn FROM skill_log_offsets WHERE provider = ?')
      .all(CODEX_PROVIDER) as unknown as LogOffset[];
    return new Map(rows.map((row) => [row.key, row]));
  } finally {
    db.close();
  }
}

export function writeEvidence(entries: SkillEvidence[], offsets: LogOffset[], files: number, limited: boolean, now: Date) {
  const db = skillsDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const insert = db.prepare(`
      INSERT OR IGNORE INTO skill_evidence (provider, evidence_id, signal, skill_id, skill_name, occurred_on)
      VALUES (?, ?, 'skill-file-read', ?, ?, ?)
    `);
    let inserted = 0;
    for (const entry of entries) {
      inserted += Number(insert.run(CODEX_PROVIDER, entry.id, entry.skillId, entry.skillName, entry.date).changes);
    }
    const saveOffset = db.prepare(`
      INSERT INTO skill_log_offsets VALUES (?, ?, ?, ?)
      ON CONFLICT(provider, file_key) DO UPDATE SET byte_offset = excluded.byte_offset, turn_key = excluded.turn_key
    `);
    for (const offset of offsets) saveOffset.run(CODEX_PROVIDER, offset.key, offset.offset, offset.turn);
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

export function activityReport(range: 7 | 30, now = new Date()): ActivityReport {
  const days = Array.from({ length: range }, (_, i) => {
    const date = new Date(now);
    date.setDate(date.getDate() - (range - 1 - i));
    return { date: activityDay(date), count: 0 };
  });
  const start = days[0].date, end = days[days.length - 1].date;
  const db = skillsDatabase();
  try {
    const condition = "provider = ? AND signal = 'skill-file-read' AND occurred_on BETWEEN ? AND ?";
    const totals = db.prepare('SELECT occurred_on AS date, COUNT(*) AS count FROM skill_evidence WHERE ' + condition + ' GROUP BY occurred_on')
      .all(CODEX_PROVIDER, start, end);
    const byDay = new Map(totals.map((row) => [String(row.date), Number(row.count)]));
    for (const day of days) day.count = byDay.get(day.date) ?? 0;
    const ranking = db.prepare(`
      SELECT skill_id AS id, MAX(skill_name) AS name, COUNT(*) AS count, MAX(occurred_on) AS lastDate
      FROM skill_evidence WHERE ${condition} GROUP BY skill_id ORDER BY count DESC, name
    `).all(CODEX_PROVIDER, start, end) as unknown as ActivityReport['ranking'];
    const sync = db.prepare('SELECT synced_at, files, limited FROM skill_sync WHERE provider = ?').get(CODEX_PROVIDER);
    return {
      start, end, total: days.reduce((total, day) => total + day.count, 0), activeSkills: ranking.length, days, ranking,
      lastSync: sync ? { at: String(sync.synced_at), files: Number(sync.files), limited: !!sync.limited } : null,
    };
  } finally {
    db.close();
  }
}
