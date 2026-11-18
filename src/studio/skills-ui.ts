import '../styles/skills-workshop.css';
import { element } from '../scripts/render-record';
import type { ActivityReport, SkillDocument, WorkshopState } from './skill-types';

const endpoint = '/studio/skills.json';
const template = '---\nname: my-skill\ndescription: Describe when Codex should use this skill.\n---\n\n# My skill\n\n';

async function request<T>(query = '', body?: Record<string, unknown>) {
  const response = await fetch(endpoint + query, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The workshop request failed.');
  return data as T;
}

function drawActivity(target: HTMLElement, report: ActivityReport, select: (id: string) => void) {
  target.replaceChildren();
  const totals = element('div', 'skill-activity-totals');
  for (const [value, label] of [[report.total, 'Observed reads'], [report.activeSkills, 'Skills observed']]) {
    const cell = element('div', '');
    cell.append(element('strong', '', String(value)), element('span', '', String(label)));
    totals.append(cell);
  }
  const period = element('div', 'skill-period');
  period.append(element('span', '', report.start + ' – ' + report.end));
  if (report.lastSync) {
    period.append(element('small', '', [
      report.lastSync.files + ' saved session files checked',
      report.lastSync.limited ? 'partial scan' : '',
      'synced ' + new Date(report.lastSync.at).toLocaleString(),
    ].filter(Boolean).join(' · ')));
  }
  totals.append(period);
  const chart = element('div', 'skill-chart');
  chart.style.setProperty('--columns', String(report.days.length));
  chart.setAttribute('role', 'list');
  chart.setAttribute('aria-label', 'Daily observed reads');
  const maximum = Math.max(1, ...report.days.map((day) => day.count));
  for (const day of report.days) {
    const bar = element('div', 'skill-chart-day');
    bar.setAttribute('role', 'listitem');
    bar.setAttribute('aria-label', day.date + ': ' + day.count + ' observed reads');
    bar.title = day.date + ' · ' + day.count + ' observed reads';
    bar.dataset.empty = String(day.count === 0);
    bar.style.setProperty('--bar-height', String(day.count / maximum * 100) + '%');
    const label = report.days.length === 7 || day.date.endsWith('-01') || day.date === report.start || day.date === report.end;
    bar.append(element('i', ''), element('span', '', label ? day.date.slice(5) : ''));
    chart.append(bar);
  }
  const ranking = element('div', 'skill-usage-ranking');
  ranking.append(element('h3', '', 'Most observed'));
  if (!report.ranking.length) {
    ranking.append(element('p', 'skills-muted', report.lastSync ? 'No supported skill reads were found in this period.' : 'Sync saved sessions to see activity.'));
  } else {
    const list = element('ol', '');
    for (const hit of report.ranking.slice(0, 10)) {
      const row = element('li', '');
      const name = element('button', 'text-link', hit.name);
      name.type = 'button';
      name.addEventListener('click', () => select(hit.id));
      row.style.setProperty('--ratio', String(hit.count / report.ranking[0].count * 100) + '%');
      row.append(name, element('span', '', String(hit.count)));
      list.append(row);
    }
    ranking.append(list);
  }
  target.append(totals, chart, ranking);
}

export function mountSkillsWorkshop(view: HTMLElement) {
  const panel = element('div', 'workshop-panel');
  panel.innerHTML = `
    <div class="workshop-nav">
      <div class="workshop-tabs">
        <button type="button" data-panel="library" aria-pressed="true">Library</button>
        <button type="button" data-panel="activity" aria-pressed="false">Activity</button>
      </div>
      <span class="workshop-source">Codex · This computer</span>
    </div>
    <p class="workshop-status" role="status">Loading local skills…</p>
    <section class="workshop-library">
      <div class="workshop-catalogue">
        <div class="workshop-tools">
          <label class="sr-only" for="skill-search">Search skills</label>
          <input id="skill-search" type="search" placeholder="Find a skill" autocomplete="off" />
          <button type="button" data-new-skill class="workshop-action">New skill</button>
        </div>
        <label class="workshop-filter"><input type="checkbox" data-show-archive /> Show archive</label>
        <div class="workshop-skill-list" aria-label="Local skills"></div>
      </div>
      <div class="workshop-editor"></div>
    </section>
    <section class="workshop-activity" hidden>
      <div class="activity-tools">
        <label>Period <select><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option></select></label>
        <button type="button" class="workshop-action" data-sync>Sync local activity</button>
      </div>
      <div class="workshop-report"></div>
      <p class="activity-explainer">One count per skill and turn when a successful <code>SKILL.md</code> read appears in a saved Codex session. Skills loaded without a recorded read may be absent.
        <a href="https://help.openai.com/en/articles/20001478-reviewing-work-and-codex-usage-and-using-personal-analytics-in-chatgpt-desktop" target="_blank" rel="noopener noreferrer">Official skill activity ↗</a></p>
    </section>`;
  view.append(panel);
  const library = panel.querySelector<HTMLElement>('.workshop-library')!;
  const activity = panel.querySelector<HTMLElement>('.workshop-activity')!;
  const report = panel.querySelector<HTMLElement>('.workshop-report')!;
  const status = panel.querySelector<HTMLElement>('.workshop-status')!;
  const search = panel.querySelector<HTMLInputElement>('#skill-search')!;
  const archiveFilter = panel.querySelector<HTMLInputElement>('[data-show-archive]')!;
  const list = panel.querySelector<HTMLElement>('.workshop-skill-list')!;
  const editor = panel.querySelector<HTMLElement>('.workshop-editor')!;
  const range = panel.querySelector<HTMLSelectElement>('.activity-tools select')!;
  const newButton = panel.querySelector<HTMLButtonElement>('[data-new-skill]')!;
  const syncButton = panel.querySelector<HTMLButtonElement>('[data-sync]')!;
  let state: WorkshopState | null = null;
  let selected: SkillDocument | null = null;
  let selection = 0;
  let updateSequence = 0;
  let saving = false;

  function say(message: string, error = false) {
    if (!view.isConnected) return;
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function renderList() {
    if (!state) return;
    const query = search.value.trim().toLowerCase();
    const matching = state.skills.filter((skill) => skill.archived === archiveFilter.checked
      && (skill.name + ' ' + skill.description + ' ' + skill.scope).toLowerCase().includes(query));
    list.replaceChildren(...matching.map((skill) => {
      const button = element('button', 'workshop-skill-row');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(skill.id === selected?.id));
      button.append(element('strong', '', skill.name), element('small', '', skill.archived ? 'Archived' : skill.scope));
      button.addEventListener('click', () => { void selectSkill(skill.id); });
      return button;
    }));
    if (!matching.length) list.append(element('p', 'skills-muted workshop-no-results', 'No matching skills.'));
  }

  function tab(which: 'library' | 'activity') {
    library.hidden = which !== 'library';
    activity.hidden = which !== 'activity';
    for (const button of panel.querySelectorAll<HTMLButtonElement>('.workshop-tabs [data-panel]')) {
      button.setAttribute('aria-pressed', String(button.dataset.panel === which));
    }
  }

  async function loadState() {
    const ticket = ++updateSequence;
    const next = await request<WorkshopState>('?range=' + range.value);
    if (!view.isConnected || ticket !== updateSequence) return;
    state = next;
    renderList();
    drawActivity(report, next.activity, (id) => {
      const skill = next.skills.find((item) => item.id === id);
      if (!skill) { say('This skill file is no longer in the local library.'); return; }
      archiveFilter.checked = skill.archived;
      search.value = '';
      tab('library');
      void selectSkill(id);
    });
  }

  function task(action: string, data: Record<string, unknown>, button: HTMLButtonElement) {
    if (saving) return;
    saving = true;
    button.disabled = true;
    say(action === 'sync' ? 'Reading the saved session events…' : 'Updating the local skill library…');
    void (async () => {
      try {
        const result = await request<{ id?: string; added?: number; files?: number; limited?: boolean }>('', { action, ...data });
        await loadState();
        if (action === 'sync') {
          say((result.added ?? 0) + ' new observations · ' + result.files + ' session files checked'
            + (result.limited ? ' · Partial scan. Sync again to continue where possible.' : ''));
          return;
        }
        archiveFilter.checked = action === 'archive';
        if (result.id) await selectSkill(result.id);
        say(action === 'archive' ? 'Skill archived. You can restore it from the archive.'
          : action === 'restore' ? 'Skill restored to its original folder.' : 'SKILL.md saved to the local Codex library.');
      } catch (error) {
        say(error instanceof Error ? error.message : 'The workshop request failed.', true);
      } finally {
        saving = false;
        button.disabled = false;
      }
    })();
  }

  function renderEditor(skill: SkillDocument | null, creating = false) {
    editor.replaceChildren();
    if (!skill && !creating) {
      editor.append(element('p', 'skills-muted', 'Choose a skill to read or edit its SKILL.md.'));
      return;
    }
    const heading = element('h3', '', skill?.name ?? 'New skill');
    const detail = element('p', 'skill-location', skill ? skill.scope + ' / ' + skill.relativePath : 'Saved to the personal Codex skill folder');
    const label = element('label', 'sr-only', 'SKILL.md');
    label.htmlFor = 'skill-markdown';
    const input = element('textarea', 'skill-markdown');
    input.id = 'skill-markdown';
    input.spellcheck = false;
    input.value = skill?.markdown ?? template;
    input.readOnly = !!skill && !skill.editable;
    const actions = element('div', 'skill-edit-actions');
    if (creating || skill?.editable) {
      const save = element('button', 'workshop-action', creating ? 'Create skill' : 'Save SKILL.md');
      save.type = 'button';
      save.addEventListener('click', () => task(creating ? 'create' : 'save', { id: skill?.id, revision: skill?.revision, markdown: input.value }, save));
      actions.append(save);
    }
    if (skill?.editable || skill?.archived) {
      const move = element('button', 'text-link', skill.archived ? 'Restore skill' : 'Archive skill');
      move.type = 'button';
      move.addEventListener('click', () => task(skill.archived ? 'restore' : 'archive', { id: skill.id, revision: skill.revision }, move));
      actions.append(move);
    }
    if (skill && !skill.editable && !skill.archived) actions.append(element('p', 'skills-muted', 'Read-only skill source.'));
    editor.append(heading, detail, label, input, actions);
  }

  async function selectSkill(id: string) {
    const ticket = ++selection;
    try {
      const { skill } = await request<{ skill: SkillDocument }>('?id=' + encodeURIComponent(id));
      if (!view.isConnected || ticket !== selection) return;
      selected = skill;
      renderEditor(skill);
      renderList();
      say(skill.valid ? skill.scope + ' skill loaded.' : 'This SKILL.md needs valid front matter.');
    } catch (error) {
      if (ticket === selection) say(error instanceof Error ? error.message : 'The skill could not be read.', true);
    }
  }

  panel.querySelector('[data-panel="library"]')?.addEventListener('click', () => tab('library'));
  panel.querySelector('[data-panel="activity"]')?.addEventListener('click', () => tab('activity'));
  syncButton.addEventListener('click', () => task('sync', {}, syncButton));
  search.addEventListener('input', renderList);
  archiveFilter.addEventListener('change', renderList);
  range.addEventListener('change', () => { void loadState().catch(() => say('The activity report could not be loaded.', true)); });
  newButton.addEventListener('click', () => {
    selection++;
    selected = null;
    archiveFilter.checked = false;
    renderList();
    renderEditor(null, true);
    say('Set the name and description in the Markdown front matter.');
    editor.querySelector('textarea')?.focus();
  });
  renderEditor(null);
  void loadState().then(() => {
    if (!state) return;
    const requested = new URLSearchParams(location.search).get('skill');
    const match = requested && state.skills.find((skill) => !skill.archived && skill.name === requested);
    if (match) {
      search.value = match.name;
      void selectSkill(match.id);
    } else {
      say(state.skills.filter((skill) => !skill.archived).length + ' local skill files');
    }
  }).catch((error: unknown) => say(error instanceof Error ? error.message : 'Unable to load the local library.', true));
}
