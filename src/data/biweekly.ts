import { addCalendarDays, dayMilliseconds, midnight, portalDay } from './dispatch.ts';
import type { Growth } from './companion.ts';
import type { Dates } from './dispatch.ts';

// A Monday that keeps the pre-calendar Dispatch window on 9–22 November 2026.
const anchor = '2026-11-09';
const defaultLength = 14;
export const biweeklyChangeKey = 'wnight-biweekly-changed';

export interface BiweeklyPeriod extends Dates {
  id: number;
  customStart: boolean;
  customEnd: boolean;
}

export interface BiweeklySummary {
  period: BiweeklyPeriod;
  conversations: number;
  assigned: number;
  milliseconds: number;
  exchanges: number;
  tokens: number;
  growth: Growth;
}

export interface BiweeklySchedule {
  today: string;
  current: number;
  selected: number;
  periods: BiweeklySummary[];
}

export function defaultBiweeklyStart(id: number) {
  return addCalendarDays(anchor, id * defaultLength);
}

export function boundaryDay(id: number, boundaries: ReadonlyMap<number, string>) {
  return boundaries.get(id) ?? defaultBiweeklyStart(id);
}

export function biweeklyPeriod(id: number, boundaries: ReadonlyMap<number, string>): BiweeklyPeriod {
  return {
    id,
    from: boundaryDay(id, boundaries),
    to: addCalendarDays(boundaryDay(id + 1, boundaries), -1),
    customStart: boundaries.has(id),
    customEnd: boundaries.has(id + 1),
  };
}

export function biweeklyBoundaryLimits(previous: string, next: string) {
  const fromPrevious = addCalendarDays(previous, 1);
  const fromNext = addCalendarDays(next, -366);
  const toNext = addCalendarDays(next, -1);
  const toPrevious = addCalendarDays(previous, 366);
  return { min: fromPrevious > fromNext ? fromPrevious : fromNext, max: toNext < toPrevious ? toNext : toPrevious };
}

export function activeBiweeklyPeriod(boundaries: ReadonlyMap<number, string>, day = portalDay()) {
  let id = Math.floor((midnight(day) - midnight(anchor)) / (dayMilliseconds * defaultLength));
  while (day < boundaryDay(id, boundaries)) id--;
  while (day >= boundaryDay(id + 1, boundaries)) id++;
  return biweeklyPeriod(id, boundaries);
}
