import '../styles/companion.css';
import { companionLevel, companionName, companionRewards, defaultCompanionName, type CompanionState, type Growth } from '../data/companion';
import { portalDay, validDay } from '../data/dispatch';
import { biweeklyScene, sceneHash } from '../data/interiors';
import { element } from '../scripts/render-record';

const endpoint = '/studio/companion.json';
const storageKey = 'wnight-companion';
const empty: Growth = { xp: 0, focus: 0, momentum: 0, bond: 0 };
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'Asia/Shanghai' });
const dateLabel = (day: string) => dateFormat.format(new Date(day + 'T12:00:00+08:00'));
const stages = { kitten: 'Kitten', young: 'Young cat', adult: 'Adult cat' } as const;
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
  };
  return { state, earned };
}

function gains(growth: Growth) {
  return [['xp', 'XP'], ...attributes.map(([id, label]) => [id, label] as const)]
    .flatMap(([id, label]) => growth[id as keyof Growth] ? ['+' + growth[id as keyof Growth] + ' ' + label] : []).join(' · ');
}

export function mountCompanion(view: HTMLElement) {
  const lifetime = new AbortController();
  const workspace = element('div', 'companion-workspace');
  workspace.innerHTML = `
    <figure class="companion-stage" data-stage="kitten">
      <figcaption><strong data-name>${defaultCompanionName}</strong><span data-stage-label>Kitten</span></figcaption>
      <div class="companion-playfield" role="group" aria-label="Pixel companion room. Tap the floor or use the arrow keys to move." tabindex="0" aria-busy="true"></div>
      <div class="companion-visit">
        <button type="button" class="companion-button" data-hello disabled>Say hello</button>
        <button type="button" class="companion-button" data-walk disabled>Walk</button>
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
  const walk = stage.querySelector<HTMLButtonElement>('[data-walk]')!;
  let pet: ReturnType<typeof import('./companion-pet').createPet> | undefined;
  walk.addEventListener('click', () => pet?.walk(), { signal: lifetime.signal });
  const form = workspace.querySelector<HTMLFormElement>('.companion-name')!;
  const name = form.querySelector<HTMLInputElement>('input')!;
  const save = form.querySelector<HTMLButtonElement>('button')!;
  const hello = stage.querySelector<HTMLButtonElement>('[data-hello]')!;
  const log = workspace.querySelector<HTMLOListElement>('[data-growth-log]')!;
  const planProgress = workspace.querySelector<HTMLProgressElement>('[data-plan-progress]')!;
  const agenda = workspace.querySelector<HTMLAnchorElement>('[data-agenda]')!;
  let state: CompanionState | undefined;
  let pending = false;
  let attempt = 0;

  function write(selector: string, text: string) { workspace.querySelector(selector)!.textContent = text; }
  function say(text: string, error = false) { status.textContent = text; status.dataset.error = String(error); }

  void import('./companion-pet').then(({ createPet }) => {
    if (lifetime.signal.aborted) return;
    pet = createPet(field, lifetime.signal);
    if (state) pet.stage(companionLevel(state.totals.xp).stage);
    walk.disabled = false;
  }).catch(() => {
    if (lifetime.signal.aborted) return;
    field.removeAttribute('aria-busy');
    field.textContent = 'The room display is unavailable.';
  });

  function draw(next: CompanionState) {
    const { name: petName, totals, plans, today, todayGrowth, visited, events } = next;
    const level = companionLevel(totals.xp);
    const xp = workspace.querySelector<HTMLProgressElement>('.companion-xp progress')!;
    state = next;
    stage.dataset.stage = level.stage;
    pet?.stage(level.stage);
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
  }

  async function request(action?: { action: 'visit' } | { action: 'rename'; name: string }) {
    if (!import.meta.env.DEV) return browserCompanion(action);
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

  async function mutate(action: { action: 'visit' } | { action: 'rename'; name: string }) {
    if (pending || !state) return;
    pending = true;
    attempt++;
    hello.disabled = save.disabled = true;
    try {
      const result = await request(action);
      if (lifetime.signal.aborted) return;
      draw(result.state);
      if (action.action === 'visit') {
        pet?.greet();
        say(result.earned ? gains(companionRewards.visit) : result.state.name + ' looks up.');
      } else say('Name saved.');
    } catch (error) {
      if (!lifetime.signal.aborted) say(error instanceof Error ? error.message : 'The change could not be saved.', true);
    } finally {
      pending = false;
      hello.disabled = save.disabled = false;
    }
  }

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
  return () => { clearInterval(timer); lifetime.abort(); };
}
