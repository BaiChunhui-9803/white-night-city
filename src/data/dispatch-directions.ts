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
export const unassignedColor = '#e26a63';

export type ShareSegment = { name: string; color: string; share: number };
export type DirectionSummary = ReturnType<typeof summarizeDirections>;

export function directionWeights(tasks: readonly TaskStats[], work?: Record<string, number>): Pick<DirectionReport, 'shares' | 'basis'> {
  if (!tasks.length) return { shares: {}, basis: 'count' };
  const scores = tasks.map(({ id }) => [id, work?.[id] ?? 0] as const);
  const weighted = scores.reduce((sum, [, value]) => sum + value, 0);
  if (weighted > 0) return { shares: Object.fromEntries(scores.map(([id, value]) => [id, value / weighted])), basis: 'weighted' };
  const metrics = (['milliseconds', 'exchanges', 'tokens'] as const).map((key) => ({
    key, total: tasks.reduce((sum, task) => sum + task[key], 0),
  })).filter(({ total }) => total > 0);
  const shares = Object.fromEntries(tasks.map((task) => [task.id, metrics.length
    ? metrics.reduce((sum, { key, total }) => sum + task[key] / total, 0) / metrics.length : 1 / tasks.length]));
  return { shares, basis: metrics.length ? 'activity' : 'count' };
}

export function summarizeDirections(tasks: readonly TaskStats[], palette: readonly PersonalDirection[], directions: readonly PersonalDirection[],
  { shares, basis }: Pick<DirectionReport, 'shares' | 'basis'>) {
  const carrying = new Set(tasks.map(({ directionId }) => directionId));
  const assigned = tasks.filter(({ directionId }) => directionId).length;
  const unassigned = tasks.length - assigned;
  const visible = [...palette, ...directions.filter(({ id }) => carrying.has(id) && !palette.some((item) => item.id === id))];
  const totals = new Map(visible.map(({ id }) => [id, 0]));
  let assignedShare = 0;
  let unassignedShare = 0;
  for (const { id, directionId } of tasks) {
    const share = shares[id] ?? 0;
    if (directionId && totals.has(directionId)) {
      totals.set(directionId, totals.get(directionId)! + share);
      assignedShare += share;
    } else {
      unassignedShare += share;
    }
  }
  const segments: ShareSegment[] = visible.map(({ id, name, color }) => ({
    name,
    color,
    share: assignedShare > 0 ? (totals.get(id) ?? 0) / assignedShare : 0,
  }));
  return { segments, assigned, unassigned, unassignedShare, total: tasks.length, basis };
}

const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
export function sharePercentages(segments: readonly ShareSegment[]) {
  const parts = segments.map(({ share }, index) => {
    const scaled = share * 1000, whole = Math.floor(scaled);
    return { index, whole, remainder: scaled - whole };
  });
  const remaining = 1000 - parts.reduce((sum, { whole }) => sum + whole, 0);
  parts.sort((a, b) => b.remainder - a.remainder);
  const labels: string[] = [];
  parts.forEach(({ index, whole }, rank) => {
    labels[index] = percent.format((whole + Number(rank < remaining && segments[index].share > 0)) / 1000);
  });
  return labels;
}
