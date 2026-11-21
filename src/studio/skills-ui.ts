import '../styles/skills-workshop.css';
import { element } from '../scripts/render-record';
import { setPageQuery } from '../scripts/copy-link';
import type { ActivityReport, SkillDocument, WorkshopState } from './skill-types';
import { drawActivity } from './skills-activity-ui';

const endpoint = '/studio/skills.json';
const template = '---\nname: my-skill\ndescription: Describe when Codex should use this skill.\n---\n\n# My skill\n\n';

async function request<T>(query: string, body: Record<string, unknown> | undefined, signal: AbortSignal) {
  const response = await fetch(endpoint + query, {
    signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The workshop request failed.');
  return data as T;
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
        <label>Evidence <select id="skill-evidence-source">
          <option value="all">All sources</option>
          <option value="skill-file-read">File reads</option>
          <option value="skill-selected">Attached skills</option>
          <option value="skill-executed">Verified executions</option>
        </select></label>
        <button type="button" class="workshop-action" data-sync>Sync local activity</button>
      </div>
      <div class="workshop-report"></div>
      <p class="activity-explainer">The treemap groups evidence by skill and turn. The log shows each source separately. A read or attachment records how the skill was observed. Verified executions require an instrumented action.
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
  const source = panel.querySelector<HTMLSelectElement>('#skill-evidence-source')!;
  const newButton = panel.querySelector<HTMLButtonElement>('[data-new-skill]')!;
  const syncButton = panel.querySelector<HTMLButtonElement>('[data-sync]')!;
  let state: WorkshopState | null = null;
  let selected: SkillDocument | null = null;
  let selection = 0;
  let updateSequence = 0;
  let saving = false;
  let skillFilter = '';
  let page = 1;
  const lifetime = new AbortController();
  const send = <T>(query = '', body?: Record<string, unknown>) => request<T>(query, body, lifetime.signal);

  function say(message: string, error = false) {
    if (!view.isConnected || lifetime.signal.aborted) return;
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
    setPageQuery({ skills: which === 'activity' ? 'activity' : null, skill: null, skillId: which === 'library' ? selected?.id ?? null : null });
    if (which === 'activity') refreshActivity();
  }

  function activityQuery() { return new URLSearchParams({ range: range.value, source: source.value, skill: skillFilter, page: String(page) }); }

  function renderActivity(data: ActivityReport) {
    page = data.log.page;
    drawActivity(report, data, {
      skill: skillFilter,
      choose(id) { skillFilter = id; page = 1; refreshActivity(); },
      page(wanted) { page = wanted; refreshActivity(); },
      viewSkill(id) {
        const skill = state?.skills.find((item) => item.id === id);
        if (!skill) { say('This skill file is no longer in the local library.'); return; }
        archiveFilter.checked = skill.archived;
        search.value = '';
        tab('library');
        void selectSkill(id);
      },
    });
  }

  async function loadState() {
    const ticket = ++updateSequence;
    const next = await send<WorkshopState>('?' + activityQuery());
    if (!view.isConnected || lifetime.signal.aborted || ticket !== updateSequence) return;
    state = next;
    renderList();
    renderActivity(next.activity);
  }

  async function loadActivity() {
    if (!state) return;
    const ticket = ++updateSequence;
    const query = activityQuery();
    query.set('activity', '1');
    const next = await send<ActivityReport>('?' + query);
    if (!view.isConnected || lifetime.signal.aborted || ticket !== updateSequence) return;
    state.activity = next;
    renderActivity(next);
  }

  function refreshActivity() {
    void loadActivity().catch((error: unknown) => {
      if (!lifetime.signal.aborted) say(error instanceof Error ? error.message : 'The activity report could not be loaded.', true);
    });
  }

  function task(action: string, data: Record<string, unknown>, button: HTMLButtonElement) {
    if (saving) return;
    saving = true;
    button.disabled = true;
    say(action === 'sync' ? 'Reading the saved session events…' : 'Updating the local skill library…');
    void (async () => {
      try {
        const result = await send<{ id?: string; added?: number; files?: number; limited?: boolean }>('', { action, ...data });
        await loadState();
        if (action === 'sync') {
          say((result.added ?? 0) + ' records added or enriched · ' + result.files + ' session files checked'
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
      const { skill } = await send<{ skill: SkillDocument }>('?id=' + encodeURIComponent(id));
      if (!view.isConnected || lifetime.signal.aborted || ticket !== selection) return;
      selected = skill;
      setPageQuery({ skills: null, skill: null, skillId: skill.id });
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
  for (const field of [range, source]) field.addEventListener('change', () => { page = 1; refreshActivity(); });
  newButton.addEventListener('click', () => {
    selection++;
    selected = null;
    setPageQuery({ skillId: null, skill: null });
    archiveFilter.checked = false;
    renderList();
    renderEditor(null, true);
    say('Set the name and description in the Markdown front matter.');
    editor.querySelector('textarea')?.focus();
  });
  renderEditor(null);
  void loadState().then(() => {
    if (!state) return;
    const params = new URLSearchParams(location.search);
    const requested = params.get('skill');
    const requestedId = params.get('skillId');
    const match = state.skills.find((skill) => skill.id === requestedId || requested && !skill.archived && skill.name === requested);
    if (match) {
      search.value = match.name;
      void selectSkill(match.id);
    } else {
      say(state.skills.filter((skill) => !skill.archived).length + ' local skill files');
      if (params.get('skills') === 'activity') tab('activity');
    }
  }).catch((error: unknown) => say(error instanceof Error ? error.message : 'Unable to load the local library.', true));
  const timer = setInterval(() => {
    if (!activity.hidden && !saving && document.visibilityState === 'visible' && !report.contains(document.activeElement)) refreshActivity();
  }, 15_000);
  return () => { clearInterval(timer); lifetime.abort(); };
}
