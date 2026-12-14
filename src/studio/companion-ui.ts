import '../styles/companion.css';
import '../styles/huigou-pet.css';
import {
  companionLevel,
  companionName,
  companionRewards,
  defaultCompanionName,
  defaultPetConfig,
  validatePetConfig,
  type CompanionState,
  type CustomPetAssets,
  type Growth,
  type PetConfig,
  type PetReminderMode,
  type PetSkinId,
  type PetState,
} from '../data/companion';
import { portalDay, validDay } from '../data/dispatch';
import { biweeklyScene, sceneHash } from '../data/interiors';
import { element } from '../scripts/render-record';
import { createPetStage, type PetStageHandle } from '../scripts/pet-stage';

const endpoint = '/studio/companion.json';
const uploadEndpoint = '/studio/companion-upload';
const storageKey = 'wnight-companion';
const petHiddenKey = 'wnight-huigou-pet-hidden';
const empty: Growth = { xp: 0, focus: 0, momentum: 0, bond: 0 };
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'Asia/Shanghai' });
const dateLabel = (day: string) => dateFormat.format(new Date(day + 'T12:00:00+08:00'));
const stages = { kitten: 'Kitten', young: 'Young cat', adult: 'Adult cat' } as const;
const stageLabelsZh: Record<PetState, string> = {
  idle: '待机 (idle)',
  working: '工作中 (working)',
  making: '做东西 (making)',
  celebrate: '庆祝 (celebrate)',
};
const assetSlotDefs: Array<{ slot: keyof CustomPetAssets; label: string; accept: string; hint: string }> = [
  { slot: 'staticImage', label: '基础静态形象', accept: 'image/png,image/webp,image/gif,image/jpeg', hint: '推荐透明底 PNG / WebP（1:1 构图），用于上传首图或 Safari 兜底' },
  { slot: 'idle', label: '待机动作 (idle)', accept: 'video/webm,video/mp4,image/webp,image/gif,image/png', hint: '5s 循环 VP9+alpha WebM 或静态/动图' },
  { slot: 'working', label: '工作动作 (working)', accept: 'video/webm,video/mp4,image/webp,image/gif,image/png', hint: '鼠标悬停 / 任务提醒时播放' },
  { slot: 'making', label: '互动动作 (making)', accept: 'video/webm,video/mp4,image/webp,image/gif,image/png', hint: '点击宠物时播放一轮' },
  { slot: 'celebrate', label: '庆祝动作 (celebrate)', accept: 'video/webm,video/mp4,image/webp,image/gif,image/png', hint: '连续点击 5 次 / 任务完成庆祝' },
];
const musePromptTemplate = `基于我上传的角色静态图，保持角色造型、配色、画风完全一致（1:1 正方形构图，纯透明背景 VP9 + Alpha 通道，不要黑框），生成 4 个网页小宠物状态循环/动作动画：
1. idle-alpha.webm（5秒循环，待机呼吸、眨眼、轻微晃动）
2. working-alpha.webm（循环，认真看文档/敲键盘或专注工作的动作）
3. making-alpha.webm（单轮动作约4-5秒，开心点头、比手势或动手创作）
4. celebrate-alpha.webm（单轮动作约4-5秒，欢呼跳跃、撒花庆祝）
另附带一张 480x480 透明静态图 static-alpha.webp，文件保持 1:1 比例。`;

const attributes = [
  ['focus', 'Focus', 'Completed and important plans', '#8acbb7'],
  ['momentum', 'Momentum', 'Urgent plans and completed days', '#d8b776'],
  ['bond', 'Bond', 'Daily visits', '#94accf'],
] as const;

function browserCompanion(action?: { action: 'visit' } | { action: 'rename'; name: string }) {
  const today = portalDay();
  let saved: { name?: unknown; visits?: unknown } | null = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch {}
  const visits = new Set<string>(Array.isArray(saved?.visits) ? saved.visits.filter((date): date is string =>
    typeof date === 'string' && validDay(date) && date <= today) : []);
  const name = action?.action === 'rename' ? action.name : companionName(saved?.name) ?? defaultCompanionName;
  const earned = action?.action === 'visit' && !visits.has(today);
  if (earned) visits.add(today);
  if (action) localStorage.setItem(storageKey, JSON.stringify({ name, visits: [...visits] }));
  const state: CompanionState = {
    name, today, visited: visits.has(today), plans: null,
    totals: { ...empty, xp: visits.size * companionRewards.visit.xp, bond: visits.size * companionRewards.visit.bond },
    todayGrowth: visits.has(today) ? { ...companionRewards.visit } : { ...empty },
    events: [...visits].sort().reverse().slice(0, 8).map((day) => ({ source: 'visit', title: null, day, ...companionRewards.visit })),
    pendingAgenda: [],
    petConfig: validatePetConfig(defaultPetConfig),
  };
  return { state, earned };
}

function gains(growth: Growth) {
  return [['xp', 'XP'], ...attributes.map(([id, label]) => [id, label] as const)]
    .flatMap(([id, label]) => growth[id as keyof Growth] ? ['+' + growth[id as keyof Growth] + ' ' + label] : []).join(' · ');
}

function readFloatingHidden(): boolean {
  try { return localStorage.getItem(petHiddenKey) === '1'; } catch { return false; }
}

function writeFloatingHidden(hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(petHiddenKey, '1');
    else localStorage.removeItem(petHiddenKey);
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('wnight-pet-visibility-changed', { detail: { hidden } }));
}

export function mountCompanion(view: HTMLElement) {
  const lifetime = new AbortController();
  const workspace = element('div', 'companion-workspace');
  workspace.innerHTML = `
    <figure class="companion-stage" data-stage="kitten" data-skin="huigou">
      <figcaption><strong data-name>${defaultCompanionName}</strong><span data-stage-label>Kitten</span></figcaption>
      <div class="companion-playfield" role="group" aria-label="Companion room stage" tabindex="0" aria-busy="true"></div>
      <div class="companion-state-bar" data-state-bar>
        <button type="button" class="companion-button" data-preview-state="idle" aria-pressed="true">待机</button>
        <button type="button" class="companion-button" data-preview-state="working" aria-pressed="false">工作中</button>
        <button type="button" class="companion-button" data-preview-state="making" aria-pressed="false">做东西</button>
        <button type="button" class="companion-button" data-preview-state="celebrate" aria-pressed="false">庆祝</button>
        <span class="companion-stage-speech" data-stage-speech hidden></span>
      </div>
      <div class="companion-visit">
        <button type="button" class="companion-button" data-hello disabled>Say hello</button>
        <button type="button" class="companion-button" data-walk disabled hidden>Walk</button>
        <span data-visit-state>First hello of the day earns Bond.</span>
      </div>
    </figure>
    <aside class="companion-profile" aria-label="Growth and daily plans">
      <section aria-labelledby="companion-growth">
        <div class="companion-section-heading"><h3 id="companion-growth">Growth</h3><span class="companion-level" data-level>Level 1</span></div>
        <div class="companion-xp">
          <strong data-next-level>20 XP to Level 2</strong><span data-xp>0 / 20 XP</span>
          <progress max="20" value="0" aria-label="Experience toward the next level"></progress>
        </div>
        <div class="companion-attribute-chart" role="group" aria-label="Lifetime attribute totals">
          <div class="companion-chart-axis" aria-hidden="true"><span data-scale-top>10</span><span data-scale-middle>5</span><span>0</span></div>
          <dl class="companion-attributes">
            ${attributes.map(([id, label, description, color]) => `
              <div style="--stat-color: ${color}">
                <dt title="${description}">${label}</dt>
                <dd>
                  <div class="companion-stat-track" data-stat-track="${id}" aria-hidden="true"><i></i></div>
                  <div class="companion-stat-values"><strong data-stat="${id}">0</strong><small data-gain="${id}"></small></div>
                </dd>
              </div>`).join('')}
          </dl>
        </div>
      </section>
      <section class="companion-today" aria-labelledby="companion-today">
        <div class="companion-section-heading"><h3 id="companion-today">Today</h3><time data-today></time></div>
        <p data-plan-state>Opening the room…</p>
        <progress max="1" value="0" data-plan-progress aria-label="Today's plan completion" hidden></progress>
        <div class="companion-today-actions"><a class="text-link" href="/?view=agenda#dispatch" data-agenda hidden>Open Agenda ↗</a><span data-today-xp></span></div>
      </section>
      <form class="companion-name">
        <label for="companion-name">Name</label>
        <div><input type="text" id="companion-name" maxlength="32" required autocomplete="off" value="${defaultCompanionName}" /><button type="submit" class="companion-button" disabled>Save name</button></div>
      </form>
    </aside>
    <section class="companion-panel-card" aria-labelledby="companion-skin-heading">
      <div class="companion-section-heading">
        <h3 id="companion-skin-heading">形象与自定义皮肤</h3>
        <span class="companion-subnote" data-skin-status>当前：辉狗 (VP9 透明动画)</span>
      </div>
      <div class="companion-skin-controls">
        <div class="companion-seg-row" role="group" aria-label="选择宠物形象">
          <button type="button" class="companion-button" data-skin-btn="huigou" aria-pressed="true">辉狗 (VP9 透明动画)</button>
          <button type="button" class="companion-button" data-skin-btn="custom" aria-pressed="false">自定义上传形象</button>
          <button type="button" class="companion-button" data-skin-btn="pixel-cat" aria-pressed="false">像素小猫</button>
        </div>
        <label class="companion-inline-check">
          <input type="checkbox" data-floating-visible checked />
          <span>在页面右下角显示桌面宠物</span>
        </label>
        <label class="companion-inline-field">
          <span>尺寸</span>
          <select data-pet-size>
            <option value="140">小号 (140px)</option>
            <option value="156" selected>标准 (156px)</option>
            <option value="180">大号 (180px)</option>
          </select>
        </label>
      </div>
      <div class="companion-upload-box" data-upload-box>
        <div class="companion-upload-head">
          <p class="companion-subnote">参考 Muse / 小豆智能体工作流：先上传静态角色图，再上传 4 个状态透明 WebM 动作视频；也可复制提示词让 Muse 自动生成。</p>
          <button type="button" class="companion-button" data-copy-muse-prompt>复制 Muse 动作生成提示词</button>
        </div>
        <div class="companion-upload-grid" data-upload-grid></div>
      </div>
    </section>
    <section class="companion-panel-card" aria-labelledby="companion-reminder-heading">
      <div class="companion-section-heading">
        <h3 id="companion-reminder-heading">Agenda 任务提醒</h3>
        <span class="companion-level" data-pending-badge>当前未完成任务：0 项</span>
      </div>
      <div class="companion-reminder-form">
        <label class="companion-inline-check">
          <input type="checkbox" data-rem-enabled checked />
          <span>由桌面宠物自动提醒 Agenda 未完成任务</span>
        </label>
        <div class="companion-reminder-fields">
          <label class="companion-inline-field">
            <span>提醒频率</span>
            <select data-rem-mode>
              <option value="random">不定时随机提醒</option>
              <option value="periodic">固定周期提醒</option>
              <option value="off">仅手动查看</option>
            </select>
          </label>
          <label class="companion-inline-field" data-periodic-wrap hidden>
            <span>每隔（分钟）</span>
            <input type="number" min="1" max="240" value="20" data-rem-interval />
          </label>
          <label class="companion-inline-field" data-random-wrap>
            <span>随机间隔（分钟）</span>
            <span class="companion-range-pair">
              <input type="number" min="1" max="240" value="15" data-rem-min />
              <span>~</span>
              <input type="number" min="1" max="240" value="35" data-rem-max />
            </span>
          </label>
          <label class="companion-inline-check">
            <input type="checkbox" data-rem-desktop />
            <span>标签页后台时弹出系统桌面通知</span>
          </label>
        </div>
        <div class="companion-reminder-actions">
          <button type="button" class="companion-button" data-save-pet-config>保存提醒设置</button>
          <button type="button" class="companion-button" data-remind-now>立即让宠物提醒一次</button>
        </div>
      </div>
    </section>
    <section class="companion-history" aria-labelledby="companion-history">
      <div class="companion-section-heading">
        <h3 id="companion-history">Growth log</h3>
        ${import.meta.env.DEV ? '<a class="text-link" href="/' + sceneHash(biweeklyScene) + '">Growth by period ↗</a>' : ''}
      </div>
      <ol data-growth-log></ol>
    </section>`;
  view.append(workspace);

  const status = element('p', 'companion-status', 'Opening the room…');
  status.setAttribute('role', 'status');
  workspace.querySelector('.companion-visit')!.after(status);

  const stage = workspace.querySelector<HTMLElement>('.companion-stage')!;
  const field = stage.querySelector<HTMLElement>('.companion-playfield')!;
  const stateBar = stage.querySelector<HTMLElement>('[data-state-bar]')!;
  const stateButtons = [...stateBar.querySelectorAll<HTMLButtonElement>('[data-preview-state]')];
  const stageSpeech = stage.querySelector<HTMLElement>('[data-stage-speech]')!;
  const walk = stage.querySelector<HTMLButtonElement>('[data-walk]')!;
  const form = workspace.querySelector<HTMLFormElement>('.companion-name')!;
  const name = form.querySelector<HTMLInputElement>('input')!;
  const save = form.querySelector<HTMLButtonElement>('button')!;
  const hello = stage.querySelector<HTMLButtonElement>('[data-hello]')!;
  const log = workspace.querySelector<HTMLOListElement>('[data-growth-log]')!;
  const planProgress = workspace.querySelector<HTMLProgressElement>('[data-plan-progress]')!;
  const agenda = workspace.querySelector<HTMLAnchorElement>('[data-agenda]')!;

  const skinStatus = workspace.querySelector<HTMLElement>('[data-skin-status]')!;
  const skinButtons = [...workspace.querySelectorAll<HTMLButtonElement>('[data-skin-btn]')];
  const floatingVisibleCheck = workspace.querySelector<HTMLInputElement>('[data-floating-visible]')!;
  const petSizeSelect = workspace.querySelector<HTMLSelectElement>('[data-pet-size]')!;
  const copyMusePromptBtn = workspace.querySelector<HTMLButtonElement>('[data-copy-muse-prompt]')!;
  const uploadGrid = workspace.querySelector<HTMLElement>('[data-upload-grid]')!;
  const uploadBox = workspace.querySelector<HTMLElement>('[data-upload-box]')!;

  const pendingBadge = workspace.querySelector<HTMLElement>('[data-pending-badge]')!;
  const remEnabledCheck = workspace.querySelector<HTMLInputElement>('[data-rem-enabled]')!;
  const remModeSelect = workspace.querySelector<HTMLSelectElement>('[data-rem-mode]')!;
  const periodicWrap = workspace.querySelector<HTMLElement>('[data-periodic-wrap]')!;
  const randomWrap = workspace.querySelector<HTMLElement>('[data-random-wrap]')!;
  const remIntervalInput = workspace.querySelector<HTMLInputElement>('[data-rem-interval]')!;
  const remMinInput = workspace.querySelector<HTMLInputElement>('[data-rem-min]')!;
  const remMaxInput = workspace.querySelector<HTMLInputElement>('[data-rem-max]')!;
  const remDesktopCheck = workspace.querySelector<HTMLInputElement>('[data-rem-desktop]')!;
  const savePetConfigBtn = workspace.querySelector<HTMLButtonElement>('[data-save-pet-config]')!;
  const remindNowBtn = workspace.querySelector<HTMLButtonElement>('[data-remind-now]')!;

  let pixelPet: ReturnType<typeof import('./companion-pet').createPet> | undefined;
  let pixelAbort: AbortController | null = null;
  let alphaStage: PetStageHandle | null = null;
  let stageClickTimes: number[] = [];
  let stageLineIdx = 0;
  let speechTimer: number | null = null;
  let state: CompanionState | undefined;
  let pending = false;
  let attempt = 0;

  function write(selector: string, text: string) { workspace.querySelector(selector)!.textContent = text; }
  function say(text: string, error = false) { status.textContent = text; status.dataset.error = String(error); }

  function showStageSpeech(text: string) {
    if (speechTimer !== null) window.clearTimeout(speechTimer);
    stageSpeech.textContent = text;
    stageSpeech.hidden = false;
    speechTimer = window.setTimeout(() => {
      stageSpeech.hidden = true;
    }, 3600);
  }

  function syncStateButtons(active: PetState) {
    for (const btn of stateButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.previewState === active));
    }
  }

  function syncModeInputs() {
    const mode = remModeSelect.value as PetReminderMode;
    periodicWrap.hidden = mode !== 'periodic';
    randomWrap.hidden = mode !== 'random';
  }

  function renderUploadSlots(cfg: PetConfig) {
    if (!import.meta.env.DEV) {
      uploadBox.hidden = true;
      return;
    }
    uploadBox.hidden = false;
    uploadGrid.replaceChildren();
    for (const def of assetSlotDefs) {
      const currentUrl = cfg.customAssets[def.slot];
      const row = element('div', 'companion-upload-row');
      const info = element('div', 'companion-upload-info');
      info.append(
        element('strong', '', def.label),
        element('span', 'companion-subnote', currentUrl ? '已上传自定义素材' : def.hint),
      );
      const actions = element('div', 'companion-upload-actions');
      if (currentUrl) {
        if (/\.(webm|mp4)$/i.test(currentUrl)) {
          const tag = element('span', 'companion-asset-pill', '视频已就绪');
          actions.append(tag);
        } else {
          const thumb = document.createElement('img');
          thumb.className = 'companion-asset-thumb';
          thumb.src = currentUrl;
          thumb.alt = def.label;
          actions.append(thumb);
        }
      }
      const fileLabel = element('label', 'companion-button companion-upload-btn', currentUrl ? '替换' : '上传');
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = def.accept;
      input.hidden = true;
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file) return;
        say(`正在上传 ${def.label}…`);
        const fd = new FormData();
        fd.set('slot', def.slot);
        fd.set('file', file);
        try {
          const res = await fetch(uploadEndpoint, { method: 'POST', body: fd, signal: lifetime.signal });
          const body = await res.json() as { state?: CompanionState; error?: string };
          if (!res.ok || !body.state) throw new Error(body.error || '上传失败');
          draw(body.state);
          window.dispatchEvent(new CustomEvent('wnight-pet-config-changed', { detail: { config: body.state.petConfig } }));
          say(`${def.label} 已上传并切换生效。`);
        } catch (err) {
          if (!lifetime.signal.aborted) say(err instanceof Error ? err.message : '上传失败', true);
        } finally {
          input.value = '';
        }
      });
      fileLabel.append(input);
      actions.append(fileLabel);
      if (currentUrl) {
        const clearBtn = element('button', 'companion-button', '清除');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          try {
            const res = await fetch(uploadEndpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'clear-slot', slot: def.slot }),
              signal: lifetime.signal,
            });
            const body = await res.json() as { state?: CompanionState; error?: string };
            if (!res.ok || !body.state) throw new Error(body.error || '清除失败');
            draw(body.state);
            window.dispatchEvent(new CustomEvent('wnight-pet-config-changed', { detail: { config: body.state.petConfig } }));
            say(`已清除 ${def.label}。`);
          } catch (err) {
            if (!lifetime.signal.aborted) say(err instanceof Error ? err.message : '清除失败', true);
          }
        });
        actions.append(clearBtn);
      }
      row.append(info, actions);
      uploadGrid.append(row);
    }
  }

  function mountStageRenderer(cfg: PetConfig) {
    stage.dataset.skin = cfg.skin;
    const isPixel = cfg.skin === 'pixel-cat';
    stateBar.hidden = isPixel;
    walk.hidden = !isPixel;

    if (isPixel) {
      alphaStage?.destroy();
      alphaStage = null;
      field.classList.remove('is-alpha-pet');
      if (!pixelPet) {
        pixelAbort?.abort();
        pixelAbort = new AbortController();
        const combined = AbortSignal.any
          ? AbortSignal.any([lifetime.signal, pixelAbort.signal])
          : pixelAbort.signal;
        field.setAttribute('aria-busy', 'true');
        void import('./companion-pet').then(({ createPet }) => {
          if (combined.aborted || !state || (state.petConfig?.skin ?? 'huigou') !== 'pixel-cat') return;
          pixelPet = createPet(field, combined);
          pixelPet.stage(companionLevel(state.totals.xp).stage);
          walk.disabled = false;
        }).catch(() => {
          if (!combined.aborted) {
            field.removeAttribute('aria-busy');
            field.textContent = 'The room display is unavailable.';
          }
        });
      }
      return;
    }

    // Alpha WebM / custom image pet stage
    if (pixelPet) {
      pixelAbort?.abort();
      pixelAbort = null;
      pixelPet = undefined;
    }
    walk.disabled = true;
    field.removeAttribute('aria-busy');
    field.classList.add('is-alpha-pet');

    if (!alphaStage) {
      const box = element('div', 'companion-alpha-box');
      field.replaceChildren(box);
      alphaStage = createPetStage(box, { config: cfg, signal: lifetime.signal });
      syncStateButtons('idle');
    } else {
      alphaStage.updateConfig(cfg);
    }
  }

  // Interactive clicks inside alpha stage playfield (click -> making, 5 clicks -> celebrate)
  field.addEventListener('click', () => {
    if (!alphaStage) return;
    const now = Date.now();
    stageClickTimes = stageClickTimes.filter((t) => now - t < 4000);
    stageClickTimes.push(now);
    const cfg = validatePetConfig(state?.petConfig);
    if (stageClickTimes.length >= 5) {
      stageClickTimes = [];
      syncStateButtons('celebrate');
      alphaStage.setState('celebrate', {
        once: true,
        onDone: () => syncStateButtons('idle'),
      });
      showStageSpeech('汪汪！触发庆祝动作啦～');
      return;
    }
    const line = cfg.lines[stageLineIdx++ % cfg.lines.length] ?? '汪，我在呢';
    syncStateButtons('making');
    alphaStage.setState('making', {
      once: true,
      onDone: () => syncStateButtons('idle'),
    });
    showStageSpeech(line);
  }, { signal: lifetime.signal });

  for (const btn of stateButtons) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.previewState as PetState;
      if (!alphaStage || !target) return;
      syncStateButtons(target);
      alphaStage.setState(target, {
        once: target === 'making' || target === 'celebrate',
        onDone: () => {
          syncStateButtons('idle');
          alphaStage?.setState('idle');
        },
      });
      say(`正在预览：${stageLabelsZh[target]}`);
    }, { signal: lifetime.signal });
  }

  walk.addEventListener('click', () => pixelPet?.walk(), { signal: lifetime.signal });

  function syncPetSettingsPanel(next: CompanionState) {
    const cfg = validatePetConfig(next.petConfig);
    const skinLabels: Record<PetSkinId, string> = {
      huigou: '辉狗 (VP9 透明动画)',
      custom: '自定义上传形象',
      'pixel-cat': '像素小猫',
    };
    skinStatus.textContent = `当前：${skinLabels[cfg.skin]}`;
    for (const btn of skinButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.skinBtn === cfg.skin));
    }
    floatingVisibleCheck.checked = !readFloatingHidden();
    const matchedSize = ['140', '156', '180'].includes(String(cfg.sizePx)) ? String(cfg.sizePx) : '156';
    petSizeSelect.value = matchedSize;

    const pendingCount = (next.pendingAgenda ?? []).filter((item) => !item.done).length;
    pendingBadge.textContent = `当前未完成任务：${pendingCount} 项`;

    remEnabledCheck.checked = cfg.reminder.enabled;
    remModeSelect.value = cfg.reminder.mode;
    remIntervalInput.value = String(cfg.reminder.intervalMinutes);
    remMinInput.value = String(cfg.reminder.minMinutes);
    remMaxInput.value = String(cfg.reminder.maxMinutes);
    remDesktopCheck.checked = cfg.reminder.desktopNotify;
    syncModeInputs();
    renderUploadSlots(cfg);
    mountStageRenderer(cfg);
  }

  function draw(next: CompanionState) {
    const { name: petName, totals, plans, today, todayGrowth, visited, events } = next;
    const level = companionLevel(totals.xp);
    const xp = workspace.querySelector<HTMLProgressElement>('.companion-xp progress')!;
    state = next;
    stage.dataset.stage = level.stage;
    pixelPet?.stage(level.stage);
    write('[data-name]', petName);
    write('[data-stage-label]', stages[level.stage]);
    write('[data-level]', 'Level ' + level.level);
    xp.max = level.target;
    xp.value = level.progress;
    write('[data-xp]', level.progress + ' / ' + level.target + ' XP');
    write('[data-next-level]', level.remaining + ' XP to Level ' + (level.level + 1));
    const scale = Math.max(10, ...attributes.map(([id]) => Math.ceil(totals[id] / 10) * 10));
    write('[data-scale-top]', String(scale));
    write('[data-scale-middle]', String(scale / 2));
    for (const [id] of attributes) {
      write('[data-stat="' + id + '"]', String(totals[id]));
      write('[data-gain="' + id + '"]', todayGrowth[id] ? '+' + todayGrowth[id] + ' today' : '');
      workspace.querySelector<HTMLElement>('[data-stat-track="' + id + '"]')!.style.setProperty('--stat-fill', totals[id] / scale * 100 + '%');
    }
    write('[data-visit-state]', visited ? 'Daily Bond earned.' : 'First hello of the day earns Bond.');
    if (document.activeElement !== name) name.value = petName;
    const day = workspace.querySelector<HTMLTimeElement>('[data-today]')!;
    day.dateTime = today;
    day.textContent = dateLabel(today);
    planProgress.hidden = !plans?.total;
    planProgress.max = plans?.total || 1;
    planProgress.value = plans?.done ?? 0;
    agenda.hidden = !plans;
    write('[data-plan-state]', plans ? plans.total ? plans.done + ' of ' + plans.total + ' plans complete' : 'No plans on today’s agenda.' : 'This browser saves your visits. Plan rewards connect through the local preview.');
    write('[data-today-xp]', todayGrowth.xp ? '+' + todayGrowth.xp + ' XP today' : '');
    const rows = events.map((event) => {
      const row = element('li', '');
      const time = element('time', '', dateLabel(event.day));
      time.dateTime = event.day;
      const label = event.source === 'plan' ? event.title || 'Plan completed' : event.source === 'clear' ? 'Daily plan cleared' : 'Daily hello';
      row.append(time, element('span', 'companion-entry-label', label), element('strong', '', gains(event)));
      return row;
    });
    if (!rows.length) rows.push(element('li', 'companion-empty', 'Growth will appear after a completed plan or a hello.'));
    log.replaceChildren(...rows);

    syncPetSettingsPanel(next);
  }

  type CompanionAction =
    | { action: 'visit' }
    | { action: 'rename'; name: string }
    | { action: 'save-pet-config'; config: Partial<PetConfig> };

  async function request(action?: CompanionAction) {
    if (!import.meta.env.DEV) return browserCompanion(action?.action === 'save-pet-config' ? undefined : action);
    const response = await fetch(endpoint, {
      signal: lifetime.signal,
      ...(action ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) } : {}),
    });
    const body = await response.json() as { state: CompanionState; earned?: boolean; error?: string };
    if (!response.ok) throw new Error(body.error ?? 'The companion room is unavailable.');
    return body;
  }

  async function load() {
    if (pending || lifetime.signal.aborted) return;
    const ticket = ++attempt;
    try {
      const { state: snapshot } = await request();
      if (ticket !== attempt || lifetime.signal.aborted) return;
      const first = !state;
      if (!state || JSON.stringify(state) !== JSON.stringify(snapshot)) draw(snapshot);
      hello.disabled = save.disabled = false;
      if (first || status.dataset.error === 'true') say('');
    } catch {
      if (ticket === attempt && !lifetime.signal.aborted) say('The room is unavailable. It will retry while this view is open.', true);
    }
  }

  async function mutate(action: CompanionAction) {
    if (pending || !state) return;
    pending = true;
    attempt++;
    hello.disabled = save.disabled = savePetConfigBtn.disabled = true;
    try {
      const result = await request(action);
      if (lifetime.signal.aborted) return;
      draw(result.state);
      if (action.action === 'visit') {
        pixelPet?.greet();
        if (alphaStage) {
          syncStateButtons('celebrate');
          alphaStage.setState('celebrate', { once: true, onDone: () => syncStateButtons('idle') });
          showStageSpeech(result.earned ? '汪！今日签到成功，成长值增加啦～' : `${result.state.name} 摇了摇尾巴～`);
        }
        say(result.earned ? gains(companionRewards.visit) : result.state.name + ' looks up.');
      } else if (action.action === 'save-pet-config') {
        window.dispatchEvent(new CustomEvent('wnight-pet-config-changed', { detail: { config: result.state.petConfig } }));
        say('宠物形象与 Agenda 提醒设置已保存。');
      } else {
        say('Name saved.');
      }
    } catch (error) {
      if (!lifetime.signal.aborted) say(error instanceof Error ? error.message : 'The change could not be saved.', true);
    } finally {
      pending = false;
      hello.disabled = save.disabled = savePetConfigBtn.disabled = false;
    }
  }

  function collectConfigFromControls(overrideSkin?: PetSkinId): Partial<PetConfig> {
    const base = validatePetConfig(state?.petConfig);
    const minM = Math.max(1, Math.min(240, Math.round(Number(remMinInput.value) || 15)));
    const maxM = Math.max(minM, Math.min(240, Math.round(Number(remMaxInput.value) || 35)));
    return {
      skin: overrideSkin ?? base.skin,
      sizePx: Number(petSizeSelect.value) || base.sizePx,
      reminder: {
        enabled: remEnabledCheck.checked,
        mode: remModeSelect.value as PetReminderMode,
        intervalMinutes: Math.max(1, Math.min(240, Math.round(Number(remIntervalInput.value) || 20))),
        minMinutes: minM,
        maxMinutes: maxM,
        desktopNotify: remDesktopCheck.checked,
      },
    };
  }

  for (const btn of skinButtons) {
    btn.addEventListener('click', () => {
      const targetSkin = btn.dataset.skinBtn as PetSkinId;
      if (!targetSkin) return;
      void mutate({ action: 'save-pet-config', config: collectConfigFromControls(targetSkin) });
    }, { signal: lifetime.signal });
  }

  floatingVisibleCheck.addEventListener('change', () => {
    writeFloatingHidden(!floatingVisibleCheck.checked);
    say(floatingVisibleCheck.checked ? '已在右下角恢复显示桌面宠物。' : '已隐藏右下角桌面宠物（可随时在此恢复）。');
  }, { signal: lifetime.signal });

  petSizeSelect.addEventListener('change', () => {
    void mutate({ action: 'save-pet-config', config: collectConfigFromControls() });
  }, { signal: lifetime.signal });

  remModeSelect.addEventListener('change', syncModeInputs, { signal: lifetime.signal });
  remDesktopCheck.addEventListener('change', () => {
    if (remDesktopCheck.checked && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  }, { signal: lifetime.signal });

  savePetConfigBtn.addEventListener('click', () => {
    void mutate({ action: 'save-pet-config', config: collectConfigFromControls() });
  }, { signal: lifetime.signal });

  remindNowBtn.addEventListener('click', () => {
    if (readFloatingHidden()) {
      writeFloatingHidden(false);
      floatingVisibleCheck.checked = true;
    }
    window.dispatchEvent(new Event('wnight-pet-remind-now'));
    say('已触发桌面宠物弹出一条 Agenda 未完成任务提醒。');
  }, { signal: lifetime.signal });

  copyMusePromptBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard?.writeText(musePromptTemplate);
      say('已复制 Muse 四态透明 WebM 动作生成提示词，可直接粘贴给 Muse 使用。');
    } catch {
      say('提示词模板已准备，可在页面中手动复制或直接联系 Muse 导出。');
    }
  }, { signal: lifetime.signal });

  window.addEventListener('wnight-pet-visibility-changed', () => {
    floatingVisibleCheck.checked = !readFloatingHidden();
  }, { signal: lifetime.signal });

  hello.addEventListener('click', () => void mutate({ action: 'visit' }), { signal: lifetime.signal });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = companionName(name.value);
    if (value) void mutate({ action: 'rename', name: value });
    else say('Choose a name of 1 to 32 characters.', true);
  }, { signal: lifetime.signal });
  const update = () => { if (document.visibilityState === 'visible') void load(); };
  document.addEventListener('visibilitychange', update, { signal: lifetime.signal });
  window.addEventListener('focus', update, { signal: lifetime.signal });
  if (!import.meta.env.DEV) window.addEventListener('storage', (event) => { if (event.key === storageKey) update(); }, { signal: lifetime.signal });
  const timer = setInterval(update, 20_000);
  void load();
  return () => {
    if (speechTimer !== null) window.clearTimeout(speechTimer);
    pixelAbort?.abort();
    alphaStage?.destroy();
    clearInterval(timer);
    lifetime.abort();
  };
}
