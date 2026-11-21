import type { Dates, TaskStats } from './dispatch';
import type { BiweeklyPeriod } from './biweekly';

export interface PersonalDirection {
  id: string;
  name: string;
  color: string;
}

export interface DirectionReport {
  dates: Dates;
  period: BiweeklyPeriod;
  directions: PersonalDirection[];
  palette: PersonalDirection[];
  tasks: TaskStats[];
  shares: Record<string, number>;
  basis: 'weighted' | 'activity' | 'count';
}

export interface HistoricalDirection extends PersonalDirection {
  recorded: boolean;
  available: boolean;
}

export interface DirectionHistory {
  periods: BiweeklyPeriod[];
  selected: number;
  current: number;
  directions: HistoricalDirection[];
}

export interface ConversationQA {
  id: string;
  at: number;
  question: string | null;
  answer: string | null;
}

export interface ConversationQAPage {
  items: ConversationQA[];
  next: number | null;
}

export const directionColors = ['#7bd8c1', '#e79cda', '#a8ca78', '#f0ac75', '#9b9ce9', '#e391a3', '#70bfd9', '#d0be82'];
export const unassignedColor = '#74838a';
