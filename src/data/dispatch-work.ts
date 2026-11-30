import type { TaskCategory } from './dispatch';

export const workWeights = { work: .8, off: .2 } as const;

export interface WorkTurn {
  conversationId: string;
  title: string;
  category: TaskCategory | null;
  started: number;
  ended: number;
  exchanges: number;
  tokens: number;
  usageAt: number;
}

export type ClockSpan = [from: number, to: number];

export interface WorkActivitySpan {
  from: number;
  to: number;
  conversationIds: string[];
}

export interface WorkDay {
  date: string;
  reason: string | null;
  work: ClockSpan[];
  activity: Record<TaskCategory, WorkActivitySpan[]>;
  elapsed: number;
  workElapsed: number;
  visibleUntil: number;
}

export interface WorkReport {
  shares: Record<TaskCategory, number> | null;
  conversationShares: Record<string, number>;
  days: WorkDay[];
  conversationTitles: Record<string, string>;
  pendingConversationIds: string[];
  missingHolidayYear: boolean;
}
