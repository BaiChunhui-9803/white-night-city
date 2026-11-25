import { agentConversationHref, agentLabel, parseAgentConversationId, type AgentProvider } from '../data/agents';
import type { ConversationQAPage } from '../data/dispatch-directions';
import type { ExperimentConversation, ExperimentProjectOption } from '../data/experiment-console';
import { experimentProjectHref } from '../data/experiment-project-links';
import { repositorySections, sectionLabels } from '../data/repository-catalog';
import { type RoadmapResource } from '../data/roadmaps';
import { element } from '../scripts/render-record';

type Options = { projects: ExperimentProjectOption[]; conversations: ExperimentConversation[] };
type QA = ConversationQAPage['items'][number];
const time = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const types = { repository: 'Experiment repository', panel: 'Panel or embedded project', conversation: 'Agent conversation', qa: 'Agent Q&A' } as const;
const firstLine = (text: string | null) => text?.split('\n').find((line) => line.trim())?.trim().slice(0, 95) || 'Recorded question';

export function roadmapResourceEditor(request: <T>(values: Record<string, string>) => Promise<T>,
  add: (resource: RoadmapResource) => void, remove: (id: string) => void) {
  const view = element('details', 'roadmap-resources');
  view.innerHTML = `<summary>Related resources</summary>
    <ul class="roadmap-resource-list"></ul>
    <form class="roadmap-attach">
      <label>Resource type<select name="kind"></select></label>
      <fieldset class="roadmap-repository" data-project>
        <legend>Repository</legend>
        <details class="roadmap-repository-picker"><summary>Choose repository</summary><div class="roadmap-repository-groups"></div></details>
      </fieldset>
      <label data-panel hidden>Panel<select name="panel"></select></label>
      <label data-chat hidden>Agent conversation<input name="chat" list="roadmap-chat-list" autocomplete="off" placeholder="Choose a chat or paste a Codex / Antigravity link" /></label>
      <datalist id="roadmap-chat-list"></datalist>
      <label data-turn hidden>Recorded Q&amp;A<select name="turn"></select></label>
      <button type="button" data-more hidden>Older Q&amp;A</button>
      <button type="submit" data-attach>Attach</button>
      <span role="status" class="roadmap-quiet"></span>
    </form>`;
  const list = view.querySelector('ul')!;
  const form = view.querySelector('form')!;
  const field = (name: string) => form.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  const kind = field('kind'), panel = field('panel'), turn = field('turn');
  const project = form.querySelector<HTMLFieldSetElement>('[data-project]')!;
  const picker = project.querySelector('details')!;
  const projectLabel = picker.querySelector('summary')!;
  const groups = picker.querySelector('.roadmap-repository-groups')!;
  const chat = form.querySelector('input')!;
  const more = form.querySelector<HTMLButtonElement>('[data-more]')!;
  const message = form.querySelector<HTMLElement>('[role="status"]')!;
  const attach = form.querySelector<HTMLButtonElement>('[data-attach]')!;
  let options: Options | undefined;
  let selectedProject: ExperimentProjectOption | undefined;
  let loadingOptions = false;
  let turns: QA[] = [], offset: number | null = null, ticket = 0;
  let rows = '';
  const known = new Map<string, ExperimentConversation>();
  kind.append(...Object.entries(types).map(([id, label]) => new Option(label, id)));

  function selectedChat(): ExperimentConversation | null {
    const value = chat.value.trim();
    const matched = known.get(value);
    if (matched) return matched;
    const id = parseAgentConversationId(value);
    if (!id) return null;
    const existing = options?.conversations.find((item) => item.id === id);
    const inferred: AgentProvider = /^(?:antigravity|conversation):\/\//i.test(value) ? 'antigravity' : (existing?.provider ?? 'codex');
    return { id, title: existing?.title ?? (agentLabel(inferred) + ' · ' + id.slice(-8)), provider: inferred };
  }

  function syncVisibility() {
    const byProject = kind.value === 'repository' || kind.value === 'panel';
    project.hidden = !byProject;
    panel.closest('label')!.hidden = kind.value !== 'panel';
    chat.closest('label')!.hidden = byProject;
    turn.closest('label')!.hidden = kind.value !== 'qa';
    more.hidden = kind.value !== 'qa' || offset === null;
    attach.disabled = byProject ? !selectedProject || (kind.value === 'panel' && !panel.value) : !selectedChat() || (kind.value === 'qa' && !turn.value);
  }

  function panels() {
    const available = selectedProject?.panels ?? [];
    panel.replaceChildren(...(available.length ? available.map(({ title, id }) => new Option(title, id)) : [new Option('No linked panels', '')]));
    syncVisibility();
  }

  function projectGroup(key: string, label: string, projects: ExperimentProjectOption[]) {
    const group = element('details', 'roadmap-repository-group');
    group.dataset.section = key;
    const summary = element('summary');
    summary.append(element('span', '', label), element('small', '', String(projects.length)));
    const choices = element('ul');
    for (const item of projects) {
      const row = element('li');
      const button = element('button', '');
      button.type = 'button';
      button.dataset.repository = item.repository;
      button.setAttribute('aria-pressed', String(item.repository === selectedProject?.repository));
      button.append(element('strong', '', item.title));
      button.addEventListener('click', () => {
        selectedProject = item;
        projectLabel.textContent = item.title;
        for (const choice of groups.querySelectorAll<HTMLButtonElement>('[data-repository]')) {
          choice.setAttribute('aria-pressed', String(choice.dataset.repository === item.repository));
        }
        panels();
        picker.open = false;
        projectLabel.focus({ preventScroll: true });
      });
      row.append(button);
      choices.append(row);
    }
    if (!projects.length) choices.append(element('li', 'roadmap-quiet', 'No repositories in this section.'));
    group.append(summary, choices);
    return group;
  }

  async function chatsPage(append = false) {
    const chat = selectedChat();
    const requestId = ++ticket;
    if (!append) { turns = []; offset = null; turn.replaceChildren(); }
    syncVisibility();
    if (!chat || kind.value !== 'qa') return;
    message.textContent = 'Reading recorded Q&A…';
    try {
      const page = await request<ConversationQAPage>({ view: 'qa', conversation: chat.id, offset: String(append ? offset ?? 0 : 0) });
      if (requestId !== ticket) return;
      turns = [...turns, ...page.items];
      offset = page.next;
      const previous = turn.value;
      turn.replaceChildren(...turns.map((item) => new Option(time.format(item.at) + ' · ' + firstLine(item.question), item.id)));
      if (turns.some(({ id }) => id === previous)) turn.value = previous;
      message.textContent = turns.length ? '' : 'No Q&A from this chat is indexed in Agent Activity.';
    } catch (error) { if (requestId === ticket) message.textContent = (error as Error).message; }
    finally { syncVisibility(); }
  }

  async function loadOptions() {
    if (!view.open || options || loadingOptions || form.hidden) return;
    loadingOptions = true;
    message.textContent = 'Reading resource catalogue…';
    try {
      options = await request<Options>({ view: 'resources' });
      const projects = options.projects;
      groups.replaceChildren(...repositorySections.map((section) =>
        projectGroup(section, sectionLabels[section], projects.filter(({ sections }) => sections.includes(section)))));
      const unfiled = projects.filter(({ sections }) => !sections.length);
      if (unfiled.length) groups.append(projectGroup('unfiled', 'Unfiled', unfiled));
      const names = options.conversations.map((item) => {
        const value = '[' + agentLabel(item.provider ?? 'codex') + '] ' + item.title + ' · ' + item.id;
        known.set(value, item);
        return new Option(value);
      });
      form.querySelector('datalist')!.replaceChildren(...names);
      message.textContent = '';
      panels();
    } catch (error) { message.textContent = (error as Error).message; }
    finally { loadingOptions = false; }
  }
  view.addEventListener('toggle', () => void loadOptions());
  kind.addEventListener('change', () => { message.textContent = ''; void chatsPage(); });
  panel.addEventListener('change', syncVisibility);
  turn.addEventListener('change', syncVisibility);
  chat.addEventListener('input', syncVisibility);
  chat.addEventListener('change', () => void chatsPage());
  more.addEventListener('click', () => void chatsPage(true));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const item = selectedProject;
    const id = crypto.randomUUID();
    const chat = selectedChat();
    if (kind.value === 'repository' && item) add({ id, kind: 'repository', repository: item.repository, title: item.title });
    else if (kind.value === 'panel' && item) {
      const choice = item.panels.find(({ id }) => id === panel.value);
      if (choice) add({ id, kind: 'panel', repository: item.repository, panel: choice.id, title: choice.title });
    } else if (kind.value === 'conversation' && chat) add({ id, kind: 'conversation', conversation: chat.id, title: chat.title, ...(chat.provider ? { provider: chat.provider } : {}) });
    else if (kind.value === 'qa' && chat) {
      const entry = turns.find(({ id }) => id === turn.value);
      if (entry) add({ id, kind: 'qa', conversation: chat.id, turn: entry.id, at: entry.at, title: chat.title + ' · ' + firstLine(entry.question), ...(chat.provider ? { provider: chat.provider } : {}) });
    }
  });

  function attachedResource(resource: RoadmapResource, readOnly: boolean) {
    const li = element('li');
    const link = element('a', 'text-link', resource.title);
    const provider = resource.kind === 'conversation' || resource.kind === 'qa'
      ? resource.provider ?? options?.conversations.find((item) => item.id === resource.conversation)?.provider ?? 'codex'
      : undefined;
    link.href = resource.kind === 'repository' || resource.kind === 'panel'
      ? experimentProjectHref({ repository: resource.repository, panel: resource.kind === 'panel' ? resource.panel : null }, resource.kind === 'panel')
      : agentConversationHref(resource.conversation, provider);
    const row = element('div', 'roadmap-resource-row');
    const kindLabel = provider ? agentLabel(provider) + ' · ' + types[resource.kind] : types[resource.kind];
    row.append(link, element('small', 'roadmap-quiet', kindLabel));
    if (!readOnly) {
      const detach = element('button', '', 'Remove');
      detach.type = 'button';
      detach.setAttribute('aria-label', 'Remove ' + resource.title);
      detach.addEventListener('click', () => remove(resource.id));
      row.append(detach);
    }
    li.append(row);
    if (resource.kind === 'qa') {
      const details = element('details');
      const quote = element('div', 'roadmap-quote');
      details.append(element('summary', '', 'Read linked Q&A'), quote);
      details.addEventListener('toggle', async () => {
        if (!details.open || quote.childElementCount) return;
        quote.append(element('p', '', 'Reading Q&A…'));
        try {
          const answer = await request<ConversationQAPage>({ view: 'qa', conversation: resource.conversation, turn: resource.turn });
          const item = answer.items[0];
          if (!item) quote.replaceChildren(element('p', '', 'The indexed Q&A is no longer available.'));
          else quote.replaceChildren(element('small', '', time.format(item.at)), element('h4', '', 'Question'),
            element('p', '', item.question ?? 'Question text unavailable.'), element('h4', '', 'Answer'), element('p', '', item.answer ?? 'Answer text unavailable.'));
        } catch (error) { quote.replaceChildren(element('p', '', (error as Error).message)); }
      });
      li.append(details);
    }
    return li;
  }

  syncVisibility();
  return { view, update(resources: RoadmapResource[], readOnly: boolean) {
    form.hidden = readOnly;
    if (!readOnly) void loadOptions();
    const signature = JSON.stringify([resources, readOnly]);
    if (signature === rows) return;
    rows = signature;
    list.replaceChildren(...resources.map((resource) => attachedResource(resource, readOnly)));
    if (!resources.length) list.append(element('li', 'roadmap-quiet', 'No related resources.'));
  } };
}
