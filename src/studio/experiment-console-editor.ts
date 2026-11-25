import { agentLabel } from '../data/agents';
import {
  experimentMaps, experimentAlgorithms, experimentModes, generalTaskType, smacTaskType,
  type ExperimentConversation, type ExperimentGroup, type ExperimentProject, type ExperimentProjectOption,
  type ExperimentServer, type ExperimentTaskField, type ExperimentTaskType, type TaskParameter,
} from '../data/experiment-console';
import { element } from '../scripts/render-record';
import { builtInTaskTypes, supportsTaskType } from '../data/experiment-task-types';

const orderKey = 'wnc-experiment-server-order';
const number = new Intl.NumberFormat('en');

export function projectPicker() {
  const view = element('div', 'experiment-project-fields');
  const repository = element('select');
  const panel = element('select');
  for (const [title, control] of [['Repository', repository], ['Panel', panel]] as const) {
    const label = element('label', '', title);
    label.append(control);
    view.append(label);
  }
  let projects: ExperimentProjectOption[] = [];
  function panels(value: string) {
    const choices = projects.find((item) => item.repository === repository.value)?.panels ?? [];
    panel.replaceChildren(new Option('No linked panel', ''), ...choices.map(({ id, title }) => new Option(title, id)));
    panel.value = choices.some(({ id }) => id === value) ? value : '';
  }
  repository.addEventListener('change', () => panels(''));
  return {
    view,
    value: () => ({ repository: repository.value, panel: panel.value }),
    update(options: ExperimentProjectOption[], selected?: ExperimentProject | null) {
      const repo = selected === undefined ? repository.value : selected?.repository ?? '';
      const chosen = selected === undefined ? panel.value : selected?.panel ?? '';
      projects = options;
      repository.replaceChildren(new Option('No linked repository', ''), ...projects.map(({ repository: id, title }) => new Option(title, id)));
      repository.value = projects.some(({ repository: id }) => id === repo) ? repo : '';
      panels(chosen);
    },
  };
}

type GroupSource = { record: string } | { batch: string };

export function experimentGroupEditor(readConversations: () => Promise<ExperimentConversation[]>, save: (body: object) => Promise<boolean | undefined>) {
  const view = element('dialog', 'experiment-project-dialog');
  view.setAttribute('aria-labelledby', 'experiment-group-label');
  view.innerHTML = `
    <form>
      <h3 id="experiment-group-label"></h3>
      <label data-placement>Destination<select name="placement"></select></label>
      <fieldset class="experiment-group-fields">
        <label>Group name<input name="title" maxlength="100" required /></label>
        <label>Purpose or hypothesis<textarea name="purpose" maxlength="1500" rows="3"></textarea></label>
        <label>Agent Activity conversation<input name="conversation" list="experiment-conversations" autocomplete="off"
          placeholder="Search titles or paste a Codex / Antigravity link" maxlength="200" /></label>
        <datalist id="experiment-conversations"></datalist>
      </fieldset>
      <p class="experiment-note" role="status"></p>
      <div class="experiment-actions">
        <button class="experiment-button" type="button" data-close>Close</button>
        <button class="experiment-button experiment-primary" type="submit">Save group</button>
      </div>
    </form>`;
  const form = view.querySelector('form')!;
  const heading = view.querySelector('h3')!;
  const placement = form.elements.namedItem('placement') as HTMLSelectElement;
  const fields = view.querySelector('fieldset')!;
  const title = form.elements.namedItem('title') as HTMLInputElement;
  const purpose = form.elements.namedItem('purpose') as HTMLTextAreaElement;
  const conversation = form.elements.namedItem('conversation') as HTMLInputElement;
  const status = view.querySelector<HTMLElement>('[role="status"]')!;
  const submit = view.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const list = view.querySelector('datalist')!;
  const names = new Map<string, string>();
  const label = ({ id, title, provider }: ExperimentConversation) => '[' + agentLabel(provider ?? 'codex') + '] ' + title + ' · ' + id;
  let source: GroupSource | undefined;
  let editing: ExperimentGroup | undefined;
  let loaded = false, pending = false;

  function mode() {
    fields.hidden = fields.disabled = !!source && placement.value !== 'new';
    submit.textContent = fields.hidden ? 'Save assignment' : 'Save group';
  }

  placement.addEventListener('change', mode);
  view.querySelector('[data-close]')!.addEventListener('click', () => view.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    status.textContent = 'Saving experiment organization…';
    try {
      const body = fields.hidden ? { action: 'assign-group', groupId: placement.value, ...source }
        : { action: 'save-group', groupId: editing?.id, title: title.value, purpose: purpose.value,
          conversation: names.get(conversation.value) ?? conversation.value, ...source };
      if (await save(body)) view.close();
      else status.textContent = 'The change could not be saved. Try again.';
    } catch (error) { status.textContent = (error as Error).message; }
    finally { submit.disabled = false; }
  });

  return { view, open(groups: ExperimentGroup[], options: { source?: GroupSource; editing?: ExperimentGroup; suggested?: string; current?: string; conversationId?: string } = {}) {
    source = options.source;
    editing = options.editing;
    heading.textContent = editing ? 'Edit experiment group' : source ? 'Organize experiment records' : 'New experiment group';
    placement.closest('label')!.hidden = !source;
    placement.replaceChildren(new Option('Automatic grouping', ''), ...groups.map(({ id, title }) => new Option(title, id)), new Option('Create a group', 'new'));
    placement.value = options.current ?? (source && 'record' in source ? '' : 'new');
    title.value = editing?.title ?? options.suggested ?? '';
    purpose.value = editing?.purpose ?? '';
    const id = editing?.conversationId ?? options.conversationId;
    conversation.value = id && editing?.conversationTitle ? label({ id, title: editing.conversationTitle, provider: editing.conversationProvider }) : id ?? '';
    if (id && editing?.conversationTitle) names.set(conversation.value, id);
    status.textContent = '';
    mode();
    view.showModal();
    if (loaded || pending) return;
    pending = true;
    void readConversations().then((items) => {
      for (const item of items) names.set(label(item), item.id);
      list.replaceChildren(...items.map((item) => new Option(label(item))));
      loaded = true;
    }).catch(() => { /* A chat link can still be entered manually. */ }).finally(() => { pending = false; });
  } };
}

export function serverPreferencePicker(changed: () => void = () => {}) {
  const view = element('div', 'experiment-preference');
  view.setAttribute('role', 'group');
  view.setAttribute('aria-label', 'Server preference order');
  const list = element('ol');
  const empty = element('p', 'experiment-note', 'No servers registered for this task type.');
  view.append(element('p', '', 'Servers in dispatch order'), list, empty);
  let servers: ExperimentServer[] = [];
  let order: string[] = [];

  function draw() {
    const rows = [...order, ...servers.filter(({ id }) => !order.includes(id)).map(({ id }) => id)];
    empty.hidden = rows.length > 0;
    list.replaceChildren(...rows.map((id) => {
      const server = servers.find((entry) => entry.id === id)!;
      const index = order.indexOf(id);
      const row = element('li');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = index >= 0;
      check.setAttribute('aria-label', 'Include ' + server.label);
      check.addEventListener('change', () => {
        order = check.checked ? [...order, id] : order.filter((value) => value !== id);
        draw();
        changed();
      });
      const label = element('label');
      label.append(check, server.label + ' · ' + server.device.toUpperCase());
      row.append(element('span', '', index >= 0 ? String(index + 1) : '—'), label);
      if (index >= 0) {
        for (const [text, description, offset] of [['↑', 'Move up', -1], ['↓', 'Move down', 1]] as const) {
          const move = element('button', 'experiment-button', text);
          move.type = 'button';
          move.setAttribute('aria-label', description + ' ' + server.label);
          const next = index + offset;
          move.disabled = next < 0 || next >= order.length;
          move.addEventListener('click', () => {
            [order[index], order[next]] = [order[next], order[index]];
            draw();
            changed();
          });
          row.append(move);
        }
      }
      return row;
    }));
  }

  return {
    view,
    value: () => [...order],
    update(next: ExperimentServer[], preferred = order) {
      servers = next;
      const ids = servers.map(({ id }) => id);
      order = [...new Set(preferred)].filter((id) => ids.includes(id));
      draw();
    },
  };
}

function customField(field: ExperimentTaskField) {
  const label = element('label', '', field.label);
  let control: HTMLInputElement | HTMLSelectElement;
  if (field.type === 'choice') {
    control = element('select');
    control.append(new Option('Choose…', ''), ...(field.choices ?? []).map((value) => new Option(value, value)));
  } else {
    control = element('input');
    if (field.type === 'boolean') control.type = 'checkbox';
    else if (field.type === 'text') { control.type = 'text'; control.maxLength = 500; }
    else {
      control.type = 'number';
      control.step = field.type === 'integer' ? '1' : 'any';
      if (field.min !== undefined) control.min = String(field.min);
      if (field.max !== undefined) control.max = String(field.max);
    }
  }
  control.required = field.required === true && field.type !== 'boolean';
  label.classList.toggle('experiment-boolean-field', field.type === 'boolean');
  label.append(control);
  return { label, value: () => {
    if (control instanceof HTMLInputElement && control.type === 'checkbox') return control.checked;
    if (!control.value) return undefined;
    return control instanceof HTMLInputElement && control.type === 'number' ? control.valueAsNumber : control.value;
  } };
}

export function experimentRegistration(submit: (body: object) => Promise<boolean | undefined>, notice: (text: string) => void) {
  const view = element('details', 'experiment-submit');
  view.innerHTML = `
    <summary>Register a task</summary>
    <form><fieldset disabled data-fields>
      <div class="experiment-project-fields">
        <label>Task name<input type="text" name="title" maxlength="100" required /></label>
        <label>Task type<select name="kind"></select></label>
        <label>Experiment group<select name="group"></select></label>
      </div>
      <label>Notes<textarea name="notes" maxlength="1000" rows="2"></textarea></label>
      <fieldset data-smac hidden disabled>
        <div class="experiment-fields">
          <label>Map<select name="map">${experimentMaps.map((map) => `<option>${map}</option>`).join('')}</select></label>
          <label>Algorithm<select name="algorithm">${experimentAlgorithms.map((algorithm) => `<option value="${algorithm}">${algorithm.toUpperCase()}</option>`).join('')}</select></label>
          <label>Mode<select name="mode">${Object.entries(experimentModes).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
          <label>Steps per seed<input type="number" name="steps" min="9600" max="20000000" step="3200" value="10000000" required /></label>
        </div>
        <div class="experiment-seeds" role="group" aria-label="Seeds">Seeds
          ${[1, 2, 3].map((seed) => `<label><input type="checkbox" name="seed" value="${seed}" checked />${seed}</label>`).join('')}
        </div>
        <label class="experiment-mmm2" hidden><input type="checkbox" name="mmm2" /> Authorize the additional MMM2 training budget</label>
        <p class="experiment-note" data-profile></p><p class="experiment-note" data-budget></p>
      </fieldset>
      <div class="experiment-fields" data-custom></div>
      <button class="experiment-button experiment-primary" type="submit">Save task</button>
    </fieldset></form>`;
  const field = view.querySelector<HTMLFieldSetElement>('[data-fields]')!;
  const form = view.querySelector('form')!;
  const kind = form.elements.namedItem('kind') as HTMLSelectElement;
  const group = form.elements.namedItem('group') as HTMLSelectElement;
  const title = form.elements.namedItem('title') as HTMLInputElement;
  const notes = form.elements.namedItem('notes') as HTMLTextAreaElement;
  const training = field.querySelector<HTMLFieldSetElement>('[data-smac]')!;
  const map = form.elements.namedItem('map') as HTMLSelectElement;
  const mode = form.elements.namedItem('mode') as HTMLSelectElement;
  const steps = form.elements.namedItem('steps') as HTMLInputElement;
  const budget = form.elements.namedItem('mmm2') as HTMLInputElement;
  const custom = field.querySelector<HTMLElement>('[data-custom]')!;
  const button = field.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const project = projectPicker();
  const preference = serverPreferencePicker(saveOrder);
  button.before(project.view, preference.view);
  let servers: ExperimentServer[] = [];
  let types = builtInTaskTypes;
  let savedOrders: Record<string, string[]> = {};
  let defaultOrder: string[] | null = null;
  let draftOrders: Record<string, string[]> = {};
  let requestId: string | undefined;
  let fields: { key: string; value: () => TaskParameter | undefined }[] = [];
  let renderedSchema = '';

  try {
    const data = JSON.parse(localStorage.getItem(orderKey) ?? '{}');
    if (Array.isArray(data)) savedOrders = { [smacTaskType]: data.filter((id) => typeof id === 'string') };
    else if (data && typeof data === 'object') {
      savedOrders = Object.fromEntries(Object.entries(data).flatMap(([key, value]) =>
        Array.isArray(value) && value.every((id) => typeof id === 'string') ? [[key, value as string[]]] : []));
    }
  } catch {}

  function updateDetails() {
    button.textContent = preference.value().length ? 'Queue task' : 'Save task';
    const qualificationOnly = mode.value === 'qualify_only';
    const mmm2 = map.value === 'MMM2' && !qualificationOnly;
    budget.closest('label')!.hidden = !mmm2;
    budget.required = mmm2;
    steps.disabled = qualificationOnly;
    const profile = servers.find(({ id }) => id === preference.value()[0])?.snapshot?.profiles[map.value];
    field.querySelector('[data-profile]')!.textContent = profile ? [
      profile.epochs ? profile.epochs + ' PPO epochs' : '',
      profile.miniBatches ? profile.miniBatches + ' mini-batches' : '',
      profile.rolloutThreads && profile.episodeLength ? profile.rolloutThreads + ' × ' + profile.episodeLength + ' rollout' : '',
    ].filter(Boolean).join(' · ') : '';
    const count = form.querySelectorAll('input[name="seed"]:checked').length;
    field.querySelector('[data-budget]')!.textContent = qualificationOnly ? 'Existing model qualification'
      : Number.isFinite(steps.valueAsNumber) ? 'Training budget up to ' + number.format(steps.valueAsNumber * count) + ' environment steps' : '';
  }

  function drawType() {
    const smac = kind.value === smacTaskType;
    training.hidden = training.disabled = !smac;
    const selected = types.find(({ id }) => id === kind.value);
    const schema = JSON.stringify(selected);
    if (renderedSchema !== schema) {
      renderedSchema = schema;
      custom.replaceChildren();
      fields = (selected?.fields ?? []).map((field) => {
        const widget = customField(field);
        custom.append(widget.label);
        return { key: field.key, value: widget.value };
      });
      custom.hidden = !fields.length;
      requestId = undefined;
    }
    const eligible = servers.filter((server) => supportsTaskType(server, kind.value));
    const preferred = defaultOrder === null ? savedOrders[kind.value] ?? eligible.slice(0, 1).map(({ id }) => id)
      : draftOrders[kind.value] ?? defaultOrder;
    preference.update(eligible, preferred);
    updateDetails();
  }

  function saveOrder() {
    requestId = undefined;
    if (defaultOrder !== null) draftOrders[kind.value] = preference.value();
    else {
      savedOrders[kind.value] = preference.value();
      try { localStorage.setItem(orderKey, JSON.stringify(savedOrders)); } catch {}
    }
    updateDetails();
  }

  kind.addEventListener('change', drawType);
  form.addEventListener('input', () => { requestId = undefined; updateDetails(); });
  form.addEventListener('change', () => { requestId = undefined; updateDetails(); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (field.disabled) return;
    const data = new FormData(form);
    let parameters: Record<string, unknown>;
    if (kind.value === smacTaskType) {
      const seeds = data.getAll('seed').map(Number);
      if (!seeds.length) { notice('Choose at least one seed.'); return; }
      parameters = { map: map.value, algorithm: data.get('algorithm'), mode: mode.value,
        seeds, steps: steps.valueAsNumber || 10_000_000, allow_mmm2_training: budget.checked };
    } else parameters = Object.fromEntries(fields.flatMap(({ key, value }) => {
      const item = value();
      return item === undefined ? [] : [[key, item]];
    }));
    requestId ??= 'wnc_' + crypto.randomUUID().replaceAll('-', '');
    void submit({
      action: 'submit', id: requestId, title: title.value, notes: notes.value, taskType: kind.value, parameters,
      preference: preference.value(), groupId: group.value, ...project.value(),
    }).then((saved) => {
      if (!saved) return;
      requestId = undefined;
      if (defaultOrder !== null) { delete draftOrders[kind.value]; drawType(); }
    });
  });
  return {
    view, form,
    disable(value: boolean) { field.disabled = value; },
    update(next: ExperimentServer[], projects: ExperimentProjectOption[], availableTypes: ExperimentTaskType[], groups: ExperimentGroup[], order: string[] | null) {
      servers = next;
      types = availableTypes ?? builtInTaskTypes;
      if (JSON.stringify(defaultOrder) !== JSON.stringify(order)) draftOrders = {};
      defaultOrder = order;
      const previous = kind.value || generalTaskType;
      kind.replaceChildren(...types.map(({ id, label }) => new Option(label, id)));
      kind.value = types.some(({ id }) => id === previous) ? previous : generalTaskType;
      const assigned = group.value;
      group.replaceChildren(new Option('Automatic grouping', ''), ...groups.map(({ id, title }) => new Option(title, id)));
      group.value = groups.some(({ id }) => id === assigned) ? assigned : '';
      project.update(projects);
      drawType();
    },
  };
}
