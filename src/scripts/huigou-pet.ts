import '../styles/huigou-pet.css';
import {
  defaultPetConfig,
  validatePetConfig,
  type CompanionState,
  type PetConfig,
  type PetState,
} from '../data/companion';
import { companionScene, sceneHash } from '../data/interiors';
import { computeNextReminderDelayMs, pickNextAgendaReminder, type PetAgendaReminder } from '../data/pet-reminders';
import type { AgendaItem } from '../data/dispatch';
import { createPetStage, isReducedMotion, type PetStageHandle } from './pet-stage';

const HIDDEN_KEY = 'wnight-huigou-pet-hidden';
const SNOOZE_KEY = 'wnight-huigou-pet-snooze-until';
const LAST_REMINDED_KEY = 'wnight-huigou-pet-last-reminded';
const RECENT_IDS_KEY = 'wnight-huigou-pet-recent-ids';

export interface HuigouPetOptions {
  basePath?: string;
  sizePx?: number;
  lines?: string[];
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* ignore */ }
}

function readRecentIds(): number[] {
  try {
    const parsed = JSON.parse(readStorage(RECENT_IDS_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : [];
  } catch {
    return [];
  }
}

function pushRecentId(id: number) {
  const prev = readRecentIds().filter((x) => x !== id);
  prev.unshift(id);
  writeStorage(RECENT_IDS_KEY, JSON.stringify(prev.slice(0, 6)));
}

let mountedCleanup: (() => void) | null = null;

export function mountHuigouPet(options: HuigouPetOptions = {}): () => void {
  if (typeof document === 'undefined' || !document.body) return () => {};
  if (mountedCleanup) return mountedCleanup;

  const basePath = options.basePath ?? '/pets/huigou';
  const ac = new AbortController();

  let config: PetConfig = validatePetConfig({
    ...defaultPetConfig,
    ...(options.sizePx ? { sizePx: options.sizePx } : {}),
    ...(options.lines?.length ? { lines: options.lines } : {}),
  });
  let pendingAgenda: AgendaItem[] = [];
  let hidden = readStorage(HIDDEN_KEY) === '1';
  let hovering = false;
  let inOneShot = false;
  let lineIndex = Math.floor(Math.random() * config.lines.length);
  let clickTimestamps: number[] = [];
  let lastInteractionAt = Date.now();
  let bubbleTimer: number | null = null;
  let idleBehaviorTimer: number | null = null;
  let reminderTimer: number | null = null;
  let pollTimer: number | null = null;
  let lastPollAt = 0;
  let activeReminder: PetAgendaReminder | null = null;
  let stage: PetStageHandle | null = null;

  const root = document.createElement('aside');
  root.className = 'huigou-pet-root';
  root.setAttribute('aria-label', '辉狗桌面小宠物');
  root.style.setProperty('--pet-size', `${config.sizePx}px`);
  root.hidden = hidden;

  // Speech & Agenda reminder bubble
  const bubble = document.createElement('div');
  bubble.className = 'huigou-pet-bubble';
  bubble.hidden = true;
  bubble.setAttribute('role', 'status');

  const bubbleHead = document.createElement('div');
  bubbleHead.className = 'huigou-pet-bubble-head';
  const bubbleTag = document.createElement('span');
  bubbleTag.className = 'huigou-pet-bubble-tag';
  const bubbleClose = document.createElement('button');
  bubbleClose.type = 'button';
  bubbleClose.className = 'huigou-pet-bubble-close';
  bubbleClose.setAttribute('aria-label', '关闭提醒气泡');
  bubbleClose.textContent = '×';
  bubbleHead.append(bubbleTag, bubbleClose);

  const bubbleText = document.createElement('p');
  bubbleText.className = 'huigou-pet-bubble-text';
  const bubbleActions = document.createElement('div');
  bubbleActions.className = 'huigou-pet-bubble-actions';
  bubble.append(bubbleHead, bubbleText, bubbleActions);

  // Character container + quick action strip
  const actorWrap = document.createElement('div');
  actorWrap.className = 'huigou-pet-actor-wrap';

  const controls = document.createElement('div');
  controls.className = 'huigou-pet-controls';

  const remindBtn = document.createElement('button');
  remindBtn.type = 'button';
  remindBtn.className = 'huigou-pet-ctrl-btn';
  remindBtn.title = '查看 Agenda 未完成任务提醒';
  remindBtn.setAttribute('aria-label', '查看 Agenda 未完成任务提醒');
  const remindIcon = document.createElement('span');
  remindIcon.textContent = '日程';
  const remindBadge = document.createElement('span');
  remindBadge.className = 'huigou-pet-badge';
  remindBadge.hidden = true;
  remindBtn.append(remindIcon, remindBadge);

  const roomLink = document.createElement('a');
  roomLink.className = 'huigou-pet-ctrl-btn';
  roomLink.href = `/${sceneHash(companionScene)}`;
  roomLink.title = '打开宠物空间 · 换肤与提醒设置';
  roomLink.setAttribute('aria-label', '打开宠物空间与设置');
  roomLink.textContent = '设置';

  const hideBtn = document.createElement('button');
  hideBtn.type = 'button';
  hideBtn.className = 'huigou-pet-ctrl-btn';
  hideBtn.title = '隐藏小宠物';
  hideBtn.setAttribute('aria-label', '隐藏小宠物');
  hideBtn.textContent = '×';

  controls.append(remindBtn, roomLink, hideBtn);

  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'huigou-pet-trigger';
  triggerBtn.setAttribute('aria-label', '辉狗桌面小宠物，点击互动');

  const stageSlot = document.createElement('div');
  stageSlot.className = 'huigou-pet-stage-slot';
  stageSlot.style.width = '100%';
  stageSlot.style.height = '100%';
  triggerBtn.append(stageSlot);

  actorWrap.append(controls, triggerBtn);
  root.append(bubble, actorWrap);
  document.body.append(root);

  function syncPendingBadge() {
    const cnt = pendingAgenda.filter((item) => !item.done).length;
    remindBadge.textContent = String(cnt);
    remindBadge.hidden = cnt === 0;
  }

  function closeBubble() {
    if (bubbleTimer !== null) {
      window.clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
    activeReminder = null;
    root.dataset.hasReminder = 'false';
    bubble.hidden = true;
  }

  function showSpeechBubble(text: string, tagText = '辉狗', durationMs = 4200) {
    if (bubbleTimer !== null) window.clearTimeout(bubbleTimer);
    activeReminder = null;
    root.dataset.hasReminder = 'false';
    bubble.dataset.kind = 'speech';
    bubble.dataset.urgency = 'normal';
    bubbleTag.textContent = tagText;
    bubbleText.textContent = text;
    bubbleActions.replaceChildren();
    bubbleActions.hidden = true;
    bubble.hidden = false;
    bubbleTimer = window.setTimeout(() => {
      if (!activeReminder) bubble.hidden = true;
    }, durationMs);
  }

  function triggerState(next: PetState, opts: { once?: boolean } = {}) {
    if (!stage || hidden || config.skin === 'pixel-cat') return;
    if (opts.once) {
      inOneShot = true;
      stage.setState(next, {
        once: true,
        onDone: () => {
          inOneShot = false;
          stage?.setState(hovering ? 'working' : 'idle');
        },
      });
    } else {
      stage.setState(next);
    }
  }

  function showReminderBubble(reminder: PetAgendaReminder, manual = false) {
    if (hidden) return;
    if (bubbleTimer !== null) window.clearTimeout(bubbleTimer);
    activeReminder = reminder;
    root.dataset.hasReminder = 'true';
    bubble.dataset.kind = 'reminder';
    bubble.dataset.urgency = reminder.urgency;
    bubbleTag.textContent = reminder.badge;
    bubbleText.textContent = reminder.message;
    bubbleActions.replaceChildren();
    bubbleActions.hidden = false;

    const goLink = document.createElement('a');
    goLink.className = 'huigou-pet-act huigou-pet-act-primary';
    goLink.href = '/?view=agenda#dispatch';
    goLink.textContent = '去处理 ↗';

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'huigou-pet-act';
    doneBtn.textContent = '已完成 ✓';
    doneBtn.addEventListener('click', async () => {
      doneBtn.disabled = true;
      doneBtn.textContent = '同步中…';
      try {
        const res = await fetch('/studio/dispatch.json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'toggle-agenda', id: reminder.item.id }),
        });
        if (!res.ok) throw new Error('failed');
        pendingAgenda = pendingAgenda.filter((item) => item.id !== reminder.item.id);
        syncPendingBadge();
        activeReminder = null;
        root.dataset.hasReminder = 'false';
        triggerState('celebrate', { once: true });
        showSpeechBubble(`太棒啦！「${reminder.item.title}」已标记完成，继续保持呀～`, '完成打卡', 4500);
        void fetchCompanionState(true);
      } catch {
        doneBtn.disabled = false;
        doneBtn.textContent = '已完成 ✓';
      }
    });

    const snoozeBtn = document.createElement('button');
    snoozeBtn.type = 'button';
    snoozeBtn.className = 'huigou-pet-act';
    snoozeBtn.textContent = '稍后提醒';
    snoozeBtn.addEventListener('click', () => {
      writeStorage(SNOOZE_KEY, String(Date.now() + 30 * 60_000));
      closeBubble();
      showSpeechBubble('好哒，过会儿我再来提醒你～', '小休息', 2600);
    });

    bubbleActions.append(goLink, doneBtn, snoozeBtn);
    bubble.hidden = false;

    pushRecentId(reminder.item.id);
    if (!manual) {
      writeStorage(LAST_REMINDED_KEY, String(Date.now()));
    }

    triggerState(reminder.petState, { once: true });

    if (
      !manual
      && config.reminder.desktopNotify
      && typeof Notification !== 'undefined'
      && Notification.permission === 'granted'
      && document.visibilityState !== 'visible'
    ) {
      try {
        new Notification('辉狗任务提醒 · White Night City', {
          body: reminder.message,
          silent: false,
        });
      } catch { /* ignore */ }
    }

    // Reminder stays visible gently up to 24s unless user interacts
    bubbleTimer = window.setTimeout(() => {
      if (activeReminder?.item.id === reminder.item.id) closeBubble();
    }, 24_000);
  }

  function scheduleNextReminder(initialBoot = false) {
    if (reminderTimer !== null) {
      window.clearTimeout(reminderTimer);
      reminderTimer = null;
    }
    if (ac.signal.aborted || hidden || config.skin === 'pixel-cat') return;
    const delayMs = computeNextReminderDelayMs(config.reminder);
    if (delayMs === null) return;

    const minCooldownMs = config.reminder.mode === 'periodic'
      ? Math.max(60_000, config.reminder.intervalMinutes * 60_000)
      : Math.max(60_000, config.reminder.minMinutes * 60_000);

    let waitMs = delayMs;
    if (initialBoot) {
      const snoozeUntil = Number(readStorage(SNOOZE_KEY) ?? '0');
      const lastReminded = Number(readStorage(LAST_REMINDED_KEY) ?? '0');
      const readyNow = Date.now() > snoozeUntil && Date.now() - lastReminded >= minCooldownMs;
      if (readyNow && pendingAgenda.some((i) => !i.done)) {
        waitMs = 30_000;
      }
    }

    reminderTimer = window.setTimeout(() => {
      if (ac.signal.aborted || hidden) return;
      const snoozeUntil = Number(readStorage(SNOOZE_KEY) ?? '0');
      if (Date.now() < snoozeUntil) {
        scheduleNextReminder(false);
        return;
      }
      if (document.visibilityState === 'visible') {
        const next = pickNextAgendaReminder(pendingAgenda, Date.now(), readRecentIds());
        if (next) showReminderBubble(next, false);
      }
      scheduleNextReminder(false);
    }, waitMs);
  }

  function scheduleIdleMotion() {
    if (idleBehaviorTimer !== null) window.clearTimeout(idleBehaviorTimer);
    if (ac.signal.aborted || hidden || config.skin === 'pixel-cat' || isReducedMotion()) return;
    idleBehaviorTimer = window.setTimeout(() => {
      if (ac.signal.aborted || hidden) return;
      const sinceInteract = Date.now() - lastInteractionAt;
      if (sinceInteract >= 58_000 && !hovering && !inOneShot && document.visibilityState === 'visible') {
        const pick: PetState = Math.random() < 0.55 ? 'working' : 'making';
        triggerState(pick, { once: true });
        lastInteractionAt = Date.now();
      }
      scheduleIdleMotion();
    }, 62_000);
  }

  function ensureStageMounted() {
    const shouldShow = !hidden && config.skin !== 'pixel-cat';
    root.hidden = !shouldShow;
    root.style.setProperty('--pet-size', `${config.sizePx}px`);
    if (!shouldShow) {
      stage?.destroy();
      stage = null;
      return;
    }
    if (!stage) {
      stage = createPetStage(stageSlot, {
        config,
        basePath,
        signal: ac.signal,
      });
    } else {
      stage.updateConfig(config, basePath);
    }
  }

  async function fetchCompanionState(force = false) {
    if (!import.meta.env.DEV || ac.signal.aborted) return;
    const now = Date.now();
    if (!force && now - lastPollAt < 45_000) return;
    lastPollAt = now;
    try {
      const res = await fetch('/studio/companion.json', { signal: ac.signal, cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { state?: CompanionState };
      if (!data?.state || ac.signal.aborted) return;
      if (data.state.petConfig) {
        config = validatePetConfig(data.state.petConfig);
      }
      pendingAgenda = Array.isArray(data.state.pendingAgenda) ? data.state.pendingAgenda : [];
      syncPendingBadge();
      ensureStageMounted();
      if (reminderTimer === null) scheduleNextReminder(true);
    } catch { /* silent fallback on static/offline preview */ }
  }

  function handleInteractionClick() {
    lastInteractionAt = Date.now();
    const now = Date.now();
    clickTimestamps = clickTimestamps.filter((ts) => now - ts < 4000);
    clickTimestamps.push(now);

    if (clickTimestamps.length >= 5) {
      clickTimestamps = [];
      triggerState('celebrate', { once: true });
      showSpeechBubble('汪汪！触发隐藏庆祝啦～今天也超级棒！', '触发庆祝', 4800);
      return;
    }

    const lines = config.lines.length > 0 ? config.lines : defaultPetConfig.lines;
    const line = lines[lineIndex++ % lines.length];
    triggerState('making', { once: true });
    showSpeechBubble(line, config.skin === 'custom' ? '桌宠' : '辉狗');
  }

  triggerBtn.addEventListener('pointerenter', () => {
    lastInteractionAt = Date.now();
    hovering = true;
    if (!inOneShot) triggerState('working');
  }, { signal: ac.signal });

  triggerBtn.addEventListener('pointerleave', () => {
    hovering = false;
    if (!inOneShot) triggerState('idle');
  }, { signal: ac.signal });

  triggerBtn.addEventListener('click', () => {
    handleInteractionClick();
  }, { signal: ac.signal });

  bubbleClose.addEventListener('click', () => closeBubble(), { signal: ac.signal });

  remindBtn.addEventListener('click', () => {
    lastInteractionAt = Date.now();
    const next = pickNextAgendaReminder(pendingAgenda, Date.now(), readRecentIds());
    if (next) {
      showReminderBubble(next, true);
    } else {
      triggerState('celebrate', { once: true });
      showSpeechBubble('Agenda 里的任务全都清完啦，汪！真厉害～', 'Agenda 已清空', 3800);
    }
  }, { signal: ac.signal });

  hideBtn.addEventListener('click', () => {
    hidden = true;
    writeStorage(HIDDEN_KEY, '1');
    closeBubble();
    ensureStageMounted();
    window.dispatchEvent(new CustomEvent('wnight-pet-visibility-changed', { detail: { hidden: true } }));
  }, { signal: ac.signal });

  // External coordination events (from Companion Room or manual reminder button)
  window.addEventListener('wnight-pet-config-changed', (ev) => {
    const custom = (ev as CustomEvent<{ config?: PetConfig }>).detail;
    if (custom?.config) {
      config = validatePetConfig(custom.config);
      ensureStageMounted();
      scheduleNextReminder(false);
    } else {
      void fetchCompanionState(true);
    }
  }, { signal: ac.signal });

  window.addEventListener('wnight-pet-visibility-changed', (ev) => {
    const detail = (ev as CustomEvent<{ hidden?: boolean }>).detail;
    const nextHidden = typeof detail?.hidden === 'boolean' ? detail.hidden : readStorage(HIDDEN_KEY) === '1';
    if (nextHidden !== hidden) {
      hidden = nextHidden;
      if (hidden) closeBubble();
      ensureStageMounted();
      if (!hidden) {
        scheduleNextReminder(false);
        scheduleIdleMotion();
      }
    }
  }, { signal: ac.signal });

  window.addEventListener('wnight-pet-remind-now', () => {
    if (hidden) {
      hidden = false;
      writeStorage(HIDDEN_KEY, null);
      ensureStageMounted();
    }
    const next = pickNextAgendaReminder(pendingAgenda, Date.now(), readRecentIds());
    if (next) showReminderBubble(next, true);
    else showSpeechBubble('当前 Agenda 没有未完成任务啦，可以安心休息～', 'Agenda 检查', 3600);
  }, { signal: ac.signal });

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      void fetchCompanionState(false);
    }
  };
  document.addEventListener('visibilitychange', onVisible, { signal: ac.signal });
  window.addEventListener('focus', onVisible, { signal: ac.signal });

  ensureStageMounted();
  scheduleIdleMotion();
  void fetchCompanionState(true);
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void fetchCompanionState(false);
  }, 5 * 60_000);

  const cleanup = () => {
    mountedCleanup = null;
    if (pollTimer !== null) window.clearInterval(pollTimer);
    if (idleBehaviorTimer !== null) window.clearTimeout(idleBehaviorTimer);
    if (reminderTimer !== null) window.clearTimeout(reminderTimer);
    if (bubbleTimer !== null) window.clearTimeout(bubbleTimer);
    ac.abort();
    stage?.destroy();
    root.remove();
  };

  mountedCleanup = cleanup;
  return cleanup;
}
