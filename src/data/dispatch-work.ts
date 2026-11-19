import type { TaskCategory } from './dispatch';

export const workWeights = { work: .8, off: .2 } as const;

export interface WorkTurn {
  category: TaskCategory;
  started: number;
  ended: number;
  exchanges: number;
  tokens: number;
  usageAt: number;
}

export type ClockSpan = [from: number, to: number];

export interface WorkDay {
  date: string;
  reason: string | null;
  work: ClockSpan[];
  activity: Record<TaskCategory, ClockSpan[]>;
  elapsed: number;
  workElapsed: number;
  visibleUntil: number;
}

export interface WorkReport {
  shares: Record<TaskCategory, number> | null;
  days: WorkDay[];
  missingHolidayYear: boolean;
}
