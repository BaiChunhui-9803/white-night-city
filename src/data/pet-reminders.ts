import { agendaCountdown } from './agenda-countdown.ts';
import type { PetReminderConfig } from './companion.ts';
import { portalDay, type AgendaItem } from './dispatch.ts';

export interface PetAgendaReminder {
  item: AgendaItem;
  urgency: 'overdue' | 'today' | 'upcoming' | 'normal';
  badge: string;
  petState: 'working' | 'making';
  message: string;
  pendingCount: number;
}

interface Candidate {
  reminder: PetAgendaReminder;
  score: number;
}

export function pickNextAgendaReminder(
  items: readonly AgendaItem[],
  now = Date.now(),
  recentIds: readonly number[] = [],
): PetAgendaReminder | null {
  const pending = items.filter((item) => !item.done);
  if (pending.length === 0) return null;

  const today = portalDay(new Date(now));
  const recentSet = new Set(recentIds);
  const unshown = pending.filter((item) => !recentSet.has(item.id));
  const pool = unshown.length > 0 ? unshown : pending;
  const pendingCount = pending.length;

  const candidates: Candidate[] = pool.map((item) => {
    const cd = agendaCountdown(item, now);
    const title = item.title;
    const priorityBonus = (item.important ? 80 : 0) + (item.urgent ? 120 : 0);

    if (cd.state === 'overdue') {
      return {
        score: 1000 + priorityBonus,
        reminder: {
          item,
          urgency: 'overdue',
          badge: `已超期 ${cd.duration}`,
          petState: 'working',
          message: `汪！提醒一下，「${title}」已经超过计划时间 ${cd.duration} 啦，要不要先看看？`,
          pendingCount,
        },
      };
    }

    if (cd.state === 'running' || (cd.state === 'pending' && item.day === today)) {
      const remainingMs = Math.max(0, cd.target - now);
      const soonBonus = remainingMs < 24 * 3600_000 ? 60 : 0;
      return {
        score: 700 + priorityBonus + soonBonus,
        reminder: {
          item,
          urgency: 'today',
          badge: `今日待办 · ${cd.duration}`,
          petState: 'working',
          message: `今天还有「${title}」还没完成哦（${cd.duration}），我陪你一起推进吧～`,
          pendingCount,
        },
      };
    }

    if (cd.state === 'pending') {
      const remainingMs = Math.max(0, cd.target - now);
      const daysLeft = remainingMs / 86_400_000;
      const proximityBonus = Math.max(0, Math.round(60 - Math.min(60, daysLeft * 2)));
      const flagPrefix = item.important && item.urgent
        ? '重要·紧急 · '
        : item.important
          ? '重要 · '
          : item.urgent
            ? '紧急 · '
            : '';
      return {
        score: 400 + priorityBonus + proximityBonus,
        reminder: {
          item,
          urgency: 'upcoming',
          badge: `${flagPrefix}剩余 ${cd.duration}`,
          petState: item.urgent ? 'working' : 'making',
          message: `汪～距「${title}」还有 ${cd.duration}，现在推进一点点就会轻松很多呀！`,
          pendingCount,
        },
      };
    }

    return {
      score: 100 + priorityBonus,
      reminder: {
        item,
        urgency: 'normal',
        badge: '待办清单',
        petState: 'making',
        message: `Agenda 里还有 ${pendingCount} 项未完成任务，比如「${title}」，想先做哪一件呀？`,
        pendingCount,
      },
    };
  });

  candidates.sort((a, b) => b.score - a.score || a.reminder.item.id - b.reminder.item.id);
  return candidates[0]?.reminder ?? null;
}

export function computeNextReminderDelayMs(
  config: PetReminderConfig,
  rng: () => number = Math.random,
): number | null {
  if (!config.enabled || config.mode === 'off') return null;
  if (config.mode === 'periodic') {
    return Math.max(1, config.intervalMinutes) * 60_000;
  }
  const min = Math.max(1, config.minMinutes);
  const max = Math.max(min, config.maxMinutes);
  const ratio = Math.max(0, Math.min(1, rng()));
  return Math.round((min + ratio * (max - min)) * 60_000);
}
