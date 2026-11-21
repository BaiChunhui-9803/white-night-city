import type { DatabaseSync } from 'node:sqlite';
import {
  activeBiweeklyPeriod, biweeklyBoundaryLimits, biweeklyPeriod, boundaryDay, defaultBiweeklyStart,
  type BiweeklyPeriod, type BiweeklySchedule,
} from '../data/biweekly.ts';
import { portalDay, validDay } from '../data/dispatch.ts';
import type { DirectionHistory, HistoricalDirection, PersonalDirection } from '../data/dispatch-directions.ts';
import { companionGrowthIn } from './companion-store.ts';
import {
  addPeriodDirection, codexPeriodDirections, codexTasksIn, dispatchDatabase, DispatchInputError,
  periodForDirectionWrite, readBiweeklyBoundaries,
} from './dispatch-db.ts';

const historyPageSize = 8;

function periodNumber(value: unknown, fallback?: number) {
  if ((value === null || value === undefined) && fallback !== undefined) return fallback;
  const id = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || Math.abs(id) > 10_000) {
    throw new DispatchInputError('Choose a valid biweekly period.');
  }
  return id;
}

export function readCurrentPeriod() {
  const db = dispatchDatabase();
  try { return activeBiweeklyPeriod(readBiweeklyBoundaries(db)); }
  finally { db.close(); }
}

export function readBiweeklySchedule(value: unknown): BiweeklySchedule {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN');
    const today = portalDay();
    const boundaries = readBiweeklyBoundaries(db);
    const current = activeBiweeklyPeriod(boundaries, today).id;
    const selected = periodNumber(value, current);
    const periods = Array.from({ length: 7 }, (_, offset) => {
      const period = biweeklyPeriod(selected - 3 + offset, boundaries);
      const tasks = codexTasksIn(db, period);
      return {
        period,
        conversations: tasks.length,
        assigned: tasks.filter((task) => task.directionId !== null).length,
        milliseconds: tasks.reduce((sum, task) => sum + task.milliseconds, 0),
        exchanges: tasks.reduce((sum, task) => sum + task.exchanges, 0),
        tokens: tasks.reduce((sum, task) => sum + task.tokens, 0),
        growth: companionGrowthIn(db, period),
      };
    });
    return { today, current, selected, periods };
  } finally { db.close(); }
}

export function moveBiweeklyBoundary(value: unknown, day: unknown, expected: unknown) {
  const id = periodNumber(value);
  if (typeof day !== 'string' || !validDay(day) || typeof expected !== 'string' || !validDay(expected)) {
    throw new DispatchInputError('Enter a valid start date for this boundary.');
  }
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const boundaries = readBiweeklyBoundaries(db);
    if (boundaryDay(id, boundaries) !== expected) throw new DispatchInputError('This boundary changed. Reload the calendar and try again.');
    const { min, max } = biweeklyBoundaryLimits(boundaryDay(id - 1, boundaries), boundaryDay(id + 1, boundaries));
    if (day < min || day > max) throw new DispatchInputError('Choose a date between ' + min + ' and ' + max + '.');
    if (day === defaultBiweeklyStart(id)) db.prepare('DELETE FROM biweekly_boundaries WHERE period_id = ?').run(id);
    else db.prepare(`
      INSERT INTO biweekly_boundaries (period_id, start_day) VALUES (?, ?)
      ON CONFLICT(period_id) DO UPDATE SET start_day = excluded.start_day
    `).run(id, day);
    db.exec('COMMIT');
  } finally { db.close(); }
}

function historyDirections(db: DatabaseSync, period: BiweeklyPeriod, current: number): HistoricalDirection[] {
  const available = new Set(codexPeriodDirections(db, current).map(({ id }) => id));
  const history = new Map(codexPeriodDirections(db, period.id, true).map((direction) => [direction.id, { ...direction, recorded: true }]));
  const carried = new Set(codexTasksIn(db, period).flatMap(({ directionId }) => directionId ? [directionId] : []));
  const directions = db.prepare('SELECT id, name, color FROM codex_directions ORDER BY rowid').all() as unknown as PersonalDirection[];
  for (const direction of directions) {
    if (carried.has(direction.id) && !history.has(direction.id)) history.set(direction.id, { ...direction, recorded: false });
  }
  return [...history.values()].map((direction) => ({ ...direction, available: available.has(direction.id) }));
}

export function readDirectionHistory(value: unknown): DirectionHistory {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN');
    const boundaries = readBiweeklyBoundaries(db);
    const current = activeBiweeklyPeriod(boundaries).id;
    const selected = periodNumber(value, current - 1);
    if (selected >= current) throw new DispatchInputError('Choose a completed biweekly period.');
    const end = current - 1 - Math.floor((current - 1 - selected) / historyPageSize) * historyPageSize;
    return {
      current, selected,
      periods: Array.from({ length: historyPageSize }, (_, offset) => biweeklyPeriod(end - offset, boundaries)),
      directions: historyDirections(db, biweeklyPeriod(selected, boundaries), current),
    };
  } finally { db.close(); }
}

export function reuseDirections(value: unknown, requested: unknown, expected: unknown) {
  const source = periodNumber(value);
  if (!Array.isArray(requested) || !requested.length || requested.some((id) => typeof id !== 'string')) {
    throw new DispatchInputError('Choose directions to reuse.');
  }
  const ids = new Set<string>(requested);
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const current = periodForDirectionWrite(db, expected).id;
    if (source >= current) throw new DispatchInputError('Choose a completed biweekly period.');
    const past = historyDirections(db, biweeklyPeriod(source, readBiweeklyBoundaries(db)), current);
    if ([...ids].some((id) => !past.some((item) => item.id === id))) {
      throw new DispatchInputError('One of the selected directions is no longer in this history.');
    }
    const get = db.prepare('SELECT id, name, color FROM codex_directions WHERE id = ?');
    for (const id of ids) addPeriodDirection(db, current, get.get(id) as unknown as PersonalDirection);
    const palette = codexPeriodDirections(db, current);
    db.exec('COMMIT');
    return palette;
  } finally { db.close(); }
}
