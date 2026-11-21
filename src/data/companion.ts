export const defaultCompanionName = 'Moth';

export interface Growth {
  xp: number;
  focus: number;
  momentum: number;
  bond: number;
}

export const companionRewards = {
  plan: { xp: 6, focus: 2, momentum: 1, bond: 0 },
  clear: { xp: 5, focus: 0, momentum: 2, bond: 0 },
  visit: { xp: 2, focus: 0, momentum: 0, bond: 3 },
} as const;

export type CompanionSource = keyof typeof companionRewards;
export type CompanionStage = 'kitten' | 'young' | 'adult';

export interface GrowthEvent extends Growth {
  source: CompanionSource;
  day: string;
  title: string | null;
}

export interface CompanionState {
  name: string;
  today: string;
  visited: boolean;
  totals: Growth;
  todayGrowth: Growth;
  plans: { done: number; total: number } | null;
  events: GrowthEvent[];
}

export function companionLevel(xp: number) {
  // The cumulative cost for n level-ups is 20 + 28 + … = 4n(n + 4).
  const completed = Math.floor(Math.sqrt(xp / 4 + 4) - 2);
  const level = completed + 1;
  const stage: CompanionStage = level >= 8 ? 'adult' : level >= 3 ? 'young' : 'kitten';
  const progress = xp - 4 * completed * (completed + 4);
  const target = 20 + completed * 8;
  return { level, stage, progress, target, remaining: target - progress };
}

export function companionName(value: unknown) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').trim();
  return text && text.length <= 32 && !/[\x00-\x1f\x7f-\x9f]/u.test(text) ? text : null;
}
