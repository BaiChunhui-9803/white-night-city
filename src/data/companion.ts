import type { AgendaItem } from './dispatch';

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

export type PetState = 'idle' | 'working' | 'making' | 'celebrate';
export type PetSkinId = 'huigou' | 'pixel-cat' | 'custom';
export type PetReminderMode = 'random' | 'periodic' | 'off';

export interface PetReminderConfig {
  enabled: boolean;
  mode: PetReminderMode;
  intervalMinutes: number;
  minMinutes: number;
  maxMinutes: number;
  desktopNotify: boolean;
}

export interface CustomPetAssets {
  staticImage: string | null;
  idle: string | null;
  working: string | null;
  making: string | null;
  celebrate: string | null;
}

export interface PetConfig {
  skin: PetSkinId;
  sizePx: number;
  lines: string[];
  reminder: PetReminderConfig;
  customAssets: CustomPetAssets;
}

export const defaultHuigouLines: string[] = [
  '汪，我在呢',
  '今天也要加油呀',
  '摸摸头，歇一会儿也没关系呀',
  '有什么想做的，告诉我一起推进吧',
  '一点一点来，我会一直陪着你哦',
  '刚忙完一阵吗？记得喝口水呀',
];

export const defaultPetConfig: PetConfig = {
  skin: 'huigou',
  sizePx: 156,
  lines: [...defaultHuigouLines],
  reminder: {
    enabled: true,
    mode: 'random',
    intervalMinutes: 20,
    minMinutes: 15,
    maxMinutes: 35,
    desktopNotify: false,
  },
  customAssets: {
    staticImage: null,
    idle: null,
    working: null,
    making: null,
    celebrate: null,
  },
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeAssetUrl(value: unknown, fallback: string | null): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/studio/companion-asset/') || trimmed.startsWith('/pets/')) {
    return trimmed.slice(0, 260);
  }
  return fallback;
}

export function validatePetConfig(raw: unknown, base: PetConfig = defaultPetConfig): PetConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const skin: PetSkinId = obj.skin === 'huigou' || obj.skin === 'pixel-cat' || obj.skin === 'custom'
    ? obj.skin
    : base.skin;
  const sizePx = clampInt(obj.sizePx, base.sizePx, 110, 220);

  let lines = base.lines;
  if (Array.isArray(obj.lines)) {
    const cleaned = obj.lines
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.normalize('NFC').replace(/[\x00-\x1f\x7f-\x9f]/gu, '').trim())
      .filter((item) => item.length > 0 && item.length <= 80)
      .slice(0, 20);
    if (cleaned.length > 0) lines = cleaned;
  }

  const rawRem = obj.reminder && typeof obj.reminder === 'object' ? (obj.reminder as Record<string, unknown>) : {};
  const mode: PetReminderMode = rawRem.mode === 'random' || rawRem.mode === 'periodic' || rawRem.mode === 'off'
    ? rawRem.mode
    : base.reminder.mode;
  const minMinutes = clampInt(rawRem.minMinutes, base.reminder.minMinutes, 1, 240);
  const maxMinutes = Math.max(minMinutes, clampInt(rawRem.maxMinutes, base.reminder.maxMinutes, 1, 240));
  const reminder: PetReminderConfig = {
    enabled: typeof rawRem.enabled === 'boolean' ? rawRem.enabled : base.reminder.enabled,
    mode,
    intervalMinutes: clampInt(rawRem.intervalMinutes, base.reminder.intervalMinutes, 1, 240),
    minMinutes,
    maxMinutes,
    desktopNotify: typeof rawRem.desktopNotify === 'boolean' ? rawRem.desktopNotify : base.reminder.desktopNotify,
  };

  const rawAssets = obj.customAssets && typeof obj.customAssets === 'object'
    ? (obj.customAssets as Record<string, unknown>)
    : {};
  const customAssets: CustomPetAssets = {
    staticImage: sanitizeAssetUrl(rawAssets.staticImage, base.customAssets.staticImage),
    idle: sanitizeAssetUrl(rawAssets.idle, base.customAssets.idle),
    working: sanitizeAssetUrl(rawAssets.working, base.customAssets.working),
    making: sanitizeAssetUrl(rawAssets.making, base.customAssets.making),
    celebrate: sanitizeAssetUrl(rawAssets.celebrate, base.customAssets.celebrate),
  };

  return { skin, sizePx, lines: [...lines], reminder, customAssets };
}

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
  pendingAgenda?: AgendaItem[];
  petConfig?: PetConfig;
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
