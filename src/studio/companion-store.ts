import type { DatabaseSync } from 'node:sqlite';
import {
  companionRewards,
  defaultCompanionName,
  defaultPetConfig,
  validatePetConfig,
  type CompanionSource,
  type CompanionState,
  type Growth,
  type GrowthEvent,
  type PetConfig,
} from '../data/companion.ts';
import { portalDay, type AgendaItem, type Dates } from '../data/dispatch.ts';

export interface CompletedPlan { id: number | bigint; day: string; important: number; urgent: number; }

const growthTotals = 'COALESCE(SUM(xp), 0) AS xp, COALESCE(SUM(focus), 0) AS focus, COALESCE(SUM(momentum), 0) AS momentum, COALESCE(SUM(bond), 0) AS bond';

function plansOn(db: DatabaseSync, day: string) {
  return db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(done), 0) AS done
    FROM agenda_items WHERE day = ? AND (removed = 0 OR done = 1)`).get(day) as { total: number; done: number };
}

function grow(db: DatabaseSync, source: CompanionSource, key: string, day: string, now: number, amount: Growth) {
  return db.prepare(`INSERT INTO companion_growth (source, source_key, day, earned_ms, xp, focus, momentum, bond)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, source_key) DO NOTHING`)
    .run(source, key, day, now, amount.xp, amount.focus, amount.momentum, amount.bond).changes > 0;
}

function creditTask(db: DatabaseSync, item: CompletedPlan, day: string, now: number) {
  const reward = companionRewards.plan;
  grow(db, 'plan', String(item.id), day, now, {
    ...reward, focus: reward.focus + (item.important ? 2 : 0), momentum: reward.momentum + (item.urgent ? 1 : 0),
  });
}

function creditClear(db: DatabaseSync, day: string, now: number) {
  const { done, total } = plansOn(db, day);
  if (total > 0 && done === total) grow(db, 'clear', day, day, now, companionRewards.clear);
}

export function installCompanion(db: DatabaseSync, now = Date.now()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companion_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS companion_growth (
      id INTEGER PRIMARY KEY, source TEXT NOT NULL CHECK (source IN ('plan','clear','visit')),
      source_key TEXT NOT NULL, day TEXT NOT NULL, earned_ms INTEGER NOT NULL,
      xp INTEGER NOT NULL CHECK (xp >= 0), focus INTEGER NOT NULL CHECK (focus >= 0),
      momentum INTEGER NOT NULL CHECK (momentum >= 0), bond INTEGER NOT NULL CHECK (bond >= 0),
      UNIQUE (source, source_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS companion_growth_day ON companion_growth(day);
    CREATE INDEX IF NOT EXISTS companion_growth_recent ON companion_growth(earned_ms DESC, id DESC);
  `);
  db.prepare('INSERT OR IGNORE INTO companion_profile VALUES (1, ?)').run(defaultCompanionName);
  const today = portalDay(new Date(now));
  const completed = db.prepare('SELECT id, day, important, urgent FROM agenda_items WHERE done = 1 AND day = ? ORDER BY id').all(today) as unknown as CompletedPlan[];
  for (const item of completed) creditTask(db, item, today, now);
  creditClear(db, today, now);
}

export function recordPlanGrowth(db: DatabaseSync, item: CompletedPlan, now = Date.now()) {
  const today = portalDay(new Date(now));
  creditTask(db, item, today, now);
  if (item.day === today) creditClear(db, today, now);
}

export function visitCompanion(db: DatabaseSync, now = Date.now()) {
  const today = portalDay(new Date(now));
  return grow(db, 'visit', today, today, now, companionRewards.visit);
}

export function companionGrowthIn(db: DatabaseSync, dates: Dates) {
  return db.prepare(`SELECT ${growthTotals} FROM companion_growth WHERE day BETWEEN ? AND ?`)
    .get(dates.from, dates.to) as unknown as Growth;
}

export function readPetConfig(db: DatabaseSync): PetConfig {
  try {
    const row = db.prepare('SELECT config_json FROM companion_settings WHERE id = 1').get() as { config_json?: string } | undefined;
    if (!row?.config_json) return { ...defaultPetConfig, lines: [...defaultPetConfig.lines], reminder: { ...defaultPetConfig.reminder }, customAssets: { ...defaultPetConfig.customAssets } };
    return validatePetConfig(JSON.parse(row.config_json));
  } catch {
    return validatePetConfig(defaultPetConfig);
  }
}

export function savePetConfig(db: DatabaseSync, patch: unknown): PetConfig {
  const current = readPetConfig(db);
  const patchObj = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
  const merged = validatePetConfig(
    {
      ...current,
      ...patchObj,
      reminder: {
        ...current.reminder,
        ...(patchObj.reminder && typeof patchObj.reminder === 'object' ? (patchObj.reminder as Record<string, unknown>) : {}),
      },
      customAssets: {
        ...current.customAssets,
        ...(patchObj.customAssets && typeof patchObj.customAssets === 'object' ? (patchObj.customAssets as Record<string, unknown>) : {}),
      },
    },
    current,
  );
  db.prepare(`INSERT INTO companion_settings (id, config_json) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json`).run(JSON.stringify(merged));
  return merged;
}

export function readPendingAgenda(db: DatabaseSync): AgendaItem[] {
  const rows = db.prepare(`
    SELECT id, title, day, start_time AS start, end_time AS end, notes, important, urgent, done
    FROM agenda_items
    WHERE removed = 0 AND done = 0
    ORDER BY urgent DESC, important DESC, CASE WHEN day = '' THEN '9999-99-99' ELSE day END ASC, start_time ASC, id ASC
    LIMIT 24
  `).all() as Array<{
    id: number;
    title: string;
    day: string;
    start: string;
    end: string;
    notes: string;
    important: number;
    urgent: number;
    done: number;
  }>;
  return rows.map((row) => ({
    id: Number(row.id),
    title: String(row.title),
    day: String(row.day ?? ''),
    start: String(row.start ?? ''),
    end: String(row.end ?? ''),
    notes: String(row.notes ?? ''),
    important: row.important === 1,
    urgent: row.urgent === 1,
    done: row.done === 1,
  }));
}

export function readCompanion(db: DatabaseSync, now = Date.now()): CompanionState {
  const today = portalDay(new Date(now));
  const profile = db.prepare('SELECT name FROM companion_profile WHERE id = 1').get();
  const totals = db.prepare(`SELECT ${growthTotals} FROM companion_growth`).get() as unknown as Growth;
  const todayGrowth = companionGrowthIn(db, { from: today, to: today });
  const visited = !!db.prepare("SELECT 1 FROM companion_growth WHERE source = 'visit' AND source_key = ?").get(today);
  const events = db.prepare(`
    SELECT g.source, g.day, g.xp, g.focus, g.momentum, g.bond, a.title
    FROM companion_growth g LEFT JOIN agenda_items a ON g.source = 'plan' AND a.id = CAST(g.source_key AS INTEGER)
    ORDER BY g.earned_ms DESC, g.id DESC LIMIT 8
  `).all() as unknown as GrowthEvent[];
  return {
    name: String(profile?.name ?? defaultCompanionName),
    today,
    visited,
    totals,
    todayGrowth,
    plans: plansOn(db, today),
    events,
    pendingAgenda: readPendingAgenda(db),
    petConfig: readPetConfig(db),
  };
}
