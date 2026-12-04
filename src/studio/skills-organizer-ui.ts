import '../styles/skills-organizer.css';
import { element } from '../scripts/render-record';
import { buildSkillTaskPrompt, findOrganizedSkill, rankTaskRecipes, recipeSteps, relationLabels, skillCategories } from '../data/skill-organization';
import type { OrganizedSkill, RoutePreview, SkillOrganization, SkillRelation, TaskRecipe } from '../data/skill-organization';
import type { AgentFilter } from '../data/agents';

interface OrganizerOptions {
  send<T>(query?: string, body?: Record<string, unknown>): Promise<T>;
  agent(): AgentFilter;
  openFile(id: string): void;
  openActivity(id: string): void;
}

function button(label: string, action: () => void, className = 'workshop-action') {
  const control = element('button', className, label);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

function selectField(label: string, entries: { value: string; label: string }[], value: string) {
  const wrapper = element('label', 'organizer-field', label);
  const input = document.createElement('select');
  input.setAttribute('aria-label', label);
  for (const entry of entries) input.add(new Option(entry.label, entry.value));
  input.value = value;
  wrapper.append(input);
  return { wrapper, input };
}

function textField(label: string, value: string, multiline = false) {
  const wrapper = element('label', 'organizer-field', label);
  const input = multiline ? document.createElement('textarea') : document.createElement('input');
  input.value = value;
  wrapper.append(input);
  return { wrapper, input };
}

export function mountSkillsOrganizer(host: HTMLElement, options: OrganizerOptions) {
  host.innerHTML = `<div class="organizer-heading"><div><h3>现在要完成什么任务？</h3><p>选择任务路径，核对材料，再把调用指令带入 Codex。</p></div><div class="organizer-actions"></div></div>
    <div class="organizer-search"><label class="sr-only" for="organizer-search">搜索任务与技能</label><input id="organizer-search" type="search" placeholder="搜索任务或技能，例如：英文摘要、架构图、实验巡检" autocomplete="off" /></div>
    <p class="organizer-status" role="status">正在读取技能与任务路径…</p><div class="organizer-layout"><aside class="organizer-tree" aria-label="技能分类树"></aside><div class="organizer-main"></div></div>`;
  const actions = host.querySelector<HTMLElement>('.organizer-actions')!;
  const search = host.querySelector<HTMLInputElement>('#organizer-search')!;
  const status = host.querySelector<HTMLElement>('.organizer-status')!;
  const tree = host.querySelector<HTMLElement>('.organizer-tree')!;
  const main = host.querySelector<HTMLElement>('.organizer-main')!;
  let state: SkillOrganization | null = null;
  let collection = 'research';
  let focus = 'skill:dyim-research-ops';
  let taskId = '';
  let project = 'general';
  let directory = '';
  let request = '';
  let materials = '';
  let draftPrompt: string | null = null;
  let busy = false;
  let sequence = 0;
  let disposed = false;

  function say(message: string, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function available() {
    const agent = options.agent();
    return (state?.nodes ?? []).filter((node) => agent === 'all' || node.variants.some((variant) => variant.agents?.includes(agent)));
  }

  function selectedNodes() {
    const query = search.value.trim().toLowerCase();
    const recommended = new Set(rankTaskRecipes(state?.tasks ?? [], query)
      .flatMap((recipe) => recipeSteps(recipe, project))
      .map((key) => findOrganizedSkill(state?.nodes ?? [], key)?.id));
    return available().filter((node) => (collection === 'all' || node.annotation.research)
      && (!query || `${node.name} ${node.title} ${node.purpose}`.toLowerCase().includes(query) || recommended.has(node.id)));
  }

  async function load() {
    const ticket = ++sequence;
    try {
      const next = await options.send<SkillOrganization>('?view=organization');
      if (disposed || ticket !== sequence) return;
      state = next;
      render();
    } catch (error) { if (!disposed) say(error instanceof Error ? error.message : '读取技能目录失败。', true); }
  }

  async function mutate(action: string, data: Record<string, unknown>, nextFocus = focus) {
    if (busy || !state) return;
    busy = true;
    say('正在保存组织方式…');
    try {
      const next = await options.send<SkillOrganization>('', { action, revision: state.revision, ...data });
      if (disposed) return;
      state = next;
      focus = nextFocus;
      if (action === 'organization-task') draftPrompt = null;
      render();
      say('组织方式已保存。');
    } catch (error) { say(error instanceof Error ? error.message : '保存失败，请刷新后重试。', true); }
    finally { busy = false; }
  }

  function chooseNode(id: string) {
    focus = id;
    render();
    main.querySelector('.organizer-skill-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function renderTree() {
    tree.replaceChildren();
    const collections = element('div', 'organizer-collections');
    for (const [value, label] of [['research', '学术科研'], ['all', '全部技能']]) {
      const control = button(label, () => { collection = value; render(); });
      control.setAttribute('aria-pressed', String(collection === value));
      collections.append(control);
    }
    tree.append(collections);
    const nodes = selectedNodes();
    for (const category of skillCategories) {
      const members = nodes.filter((node) => node.annotation.category === category.id);
      if (!members.length) continue;
      const branch = element('details', 'organizer-branch');
      branch.open = true;
      branch.append(element('summary', '', `${category.label} · ${members.length}`));
      for (const node of members) {
        const control = button(node.title, () => chooseNode(node.id), 'organizer-tree-skill');
        control.title = node.name;
        control.setAttribute('aria-pressed', String(focus === node.id));
        branch.append(control);
      }
      tree.append(branch);
    }
    if (!nodes.length) tree.append(element('p', 'skills-muted', '当前筛选下没有匹配技能。'));
  }

  function renderTask(recipe: TaskRecipe) {
    const section = element('section', 'organizer-card organizer-task-detail');
    section.append(element('h4', '', recipe.title), element('p', 'organizer-purpose', recipe.description));
    const fields = element('div', 'organizer-context');
    const context = selectField('项目背景', [{ value: 'general', label: '通用科研任务' }, { value: 'dyim', label: 'DyIM / SC2BA' }], project);
    context.input.addEventListener('change', () => {
      project = context.input.value;
      if (!directory && project === 'dyim') directory = state!.projectDirectories[recipe.workspace];
      draftPrompt = null;
      render();
    });
    const workspace = textField('工作目录', directory);
    workspace.input.placeholder = '填写本次项目或稿件目录';
    const requirements = textField('本次任务要求', request, true);
    requirements.input.placeholder = recipe.description;
    const sources = textField('本次材料', materials, true);
    sources.input.placeholder = recipe.inputs.join('；');
    const prompt = textField('Codex 调用指令（可编辑）', draftPrompt ?? buildSkillTaskPrompt(recipe, state!.nodes, { project, directory, request, materials }), true);
    prompt.input.classList.add('organizer-prompt');
    prompt.input.addEventListener('input', () => { draftPrompt = prompt.input.value; });
    function updatePrompt() {
      draftPrompt = null;
      prompt.input.value = buildSkillTaskPrompt(recipe, state!.nodes, { project, directory, request, materials });
    }
    workspace.input.addEventListener('input', () => { directory = workspace.input.value; updatePrompt(); });
    requirements.input.addEventListener('input', () => { request = requirements.input.value; updatePrompt(); });
    sources.input.addEventListener('input', () => { materials = sources.input.value; updatePrompt(); });
    fields.append(context.wrapper, workspace.wrapper, requirements.wrapper, sources.wrapper);
    const steps = element('ol', 'organizer-steps');
    const unavailable: string[] = [];
    for (const key of recipeSteps(recipe, project)) {
      const node = findOrganizedSkill(state!.nodes, key);
      const row = element('li', '');
      if (node) {
        row.append(button(node.title, () => chooseNode(node.id), 'text-link'), element('span', '', node.purpose));
        if (!node.preferred.valid || !node.annotation.confirmed) unavailable.push(node.name);
      } else { row.textContent = key + ' · 当前未安装'; unavailable.push(key); }
      steps.append(row);
    }
    section.append(fields, element('h5', '', '推荐顺序与用途'), steps);
    section.append(element('p', 'organizer-purpose', '预期交付 · ' + recipe.output));
    if (unavailable.length) section.append(element('p', 'organizer-warning', '请先安装或确认以下技能副本 · ' + unavailable.join('、')));
    const copy = button('复制 Codex 调用指令', () => {
      void navigator.clipboard.writeText(prompt.input.value).then(() => say('调用指令已复制，可发送到 Codex。'))
        .catch(() => { prompt.input.focus(); prompt.input.select(); say('请复制已选中的调用指令。'); });
    });
    copy.disabled = unavailable.length > 0;
    section.append(prompt.wrapper, copy, taskEditor(recipe));
    return section;
  }

  function taskEditor(recipe: TaskRecipe) {
    const details = element('details', 'organizer-edit');
    details.append(element('summary', '', project === 'dyim' ? '编辑 DyIM 项目任务路径' : '编辑通用任务路径'));
    const form = document.createElement('form');
    const title = textField('任务名称', recipe.title);
    const inputs = textField('所需材料（每行一项）', recipe.inputs.join('\n'), true);
    const steps = textField('技能顺序（每行一个技能名）', recipeSteps(recipe, project).join('\n'), true);
    const output = textField('交付要求', recipe.output, true);
    const save = element('button', 'workshop-action', '保存任务路径');
    save.type = 'submit';
    form.append(title.wrapper, inputs.wrapper, steps.wrapper, output.wrapper, save);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void mutate('organization-task', { id: recipe.id, project, title: title.input.value,
        inputs: inputs.input.value.split('\n').filter((value) => value.trim()), steps: steps.input.value.split('\n').filter((value) => value.trim()), output: output.input.value });
    });
    details.append(form);
    return details;
  }

  function drawGraph(node: OrganizedSkill, relations: SkillRelation[]) {
    const wrapper = element('div', 'organizer-graph');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const incoming = relations.filter((edge) => edge.to === node.id);
    const outgoing = relations.filter((edge) => edge.from === node.id);
    const height = Math.max(230, Math.max(incoming.length, outgoing.length) * 78 + 40);
    svg.setAttribute('viewBox', `0 0 780 ${height}`);
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', node.title + '的已确认技能关系图');
    const make = (tag: string, attrs: Record<string, string>) => {
      const child = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, value);
      return child;
    };
    const defs = make('defs', {});
    const marker = make('marker', { id: 'organizer-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '5', markerHeight: '5', orient: 'auto-start-reverse' });
    marker.append(make('path', { d: 'M 0 0 L 10 5 L 0 10 z' }));
    defs.append(marker); svg.append(defs);
    const centerY = height / 2;
    const cards: { item: OrganizedSkill; x: number; y: number; center?: boolean; relation?: string }[] = [{ item: node, x: 390, y: centerY, center: true }];
    for (const [edges, isIncoming] of [[incoming, true], [outgoing, false]] as const) {
      edges.forEach((edge, index) => {
        const other = state!.nodes.find((item) => item.id === (isIncoming ? edge.from : edge.to))!;
        const y = (height - (edges.length - 1) * 78) / 2 + index * 78;
        const x1 = isIncoming ? 245 : 505, y1 = isIncoming ? y : centerY;
        const x2 = isIncoming ? 275 : 535, y2 = isIncoming ? centerY : y;
        const path = make('path', { d: `M ${x1} ${y1} C ${isIncoming ? 260 : 520} ${y1}, ${isIncoming ? 260 : 520} ${y2}, ${x2} ${y2}`, class: 'organizer-edge', 'marker-end': 'url(#organizer-arrow)' });
        const title = make('title', {}); title.textContent = relationLabels[edge.kind] + ' · ' + edge.evidence; path.append(title);
        svg.append(path);
        cards.push({ item: other, x: isIncoming ? 130 : 650, y, relation: relationLabels[edge.kind] });
      });
    }
    for (const card of cards) {
      const group = make('g', { class: 'organizer-graph-node' + (card.center ? ' is-focus' : ''), role: 'button', tabindex: '0', 'aria-label': card.item.name });
      group.append(make('rect', { x: String(card.x - 115), y: String(card.y - 27), width: '230', height: '54', rx: '6' }));
      const title = make('text', { x: String(card.x), y: String(card.y - 3), 'text-anchor': 'middle' }); title.textContent = card.relation ? card.item.title.slice(0, 14) + ' · ' + card.relation : card.item.title.slice(0, 26);
      const name = make('text', { x: String(card.x), y: String(card.y + 15), 'text-anchor': 'middle', class: 'organizer-graph-name' }); name.textContent = card.item.name.slice(0, 36);
      group.append(title, name);
      group.addEventListener('click', () => chooseNode(card.item.id));
      group.addEventListener('keydown', (event) => { const key = (event as KeyboardEvent).key; if (key === 'Enter' || key === ' ') { event.preventDefault(); chooseNode(card.item.id); } });
      svg.append(group);
    }
    wrapper.append(svg);
    return wrapper;
  }

  function renderSkill(node: OrganizedSkill) {
    const section = element('section', 'organizer-card organizer-skill-detail');
    section.append(element('h4', '', node.title), element('p', 'organizer-skill-name', node.name), element('p', 'organizer-purpose', node.purpose));
    const files = element('div', 'organizer-files');
    files.append(element('p', 'organizer-purpose', `${node.variants.length} 份来源文件 · 近 30 天 ${node.observations} 条回合／执行记录（各副本合计）`));
    const links = element('div', 'organizer-actions');
    links.append(button('查看首选 SKILL.md', () => options.openFile(node.preferred.id)), button('查看首选副本 Activity', () => options.openActivity(node.preferred.id)));
    files.append(links);
    const copies = element('details', 'organizer-edit');
    copies.append(element('summary', '', '来源与副本'));
    for (const variant of [...node.variants].sort((a, b) => Number(Boolean(b.agents?.includes('codex'))) - Number(Boolean(a.agents?.includes('codex'))))) {
      const row = element('div', 'organizer-file');
      row.append(button(`${variant.scope}${variant.id === node.preferred.id ? ' · 首选' : ''}`, () => options.openFile(variant.id), 'text-link'), element('small', '', variant.path));
      copies.append(row);
    }
    files.append(copies); section.append(files);
    if (!node.annotation.confirmed) section.append(element('p', 'organizer-warning', '这些同名副本需要核对是否属于同一能力，再确认归集或拆分。'));
    const form = document.createElement('form'); form.className = 'organizer-metadata';
    const category = selectField('技能分类', skillCategories.map((item) => ({ value: item.id, label: item.label })), node.annotation.category);
    const preferred = selectField('首选来源', node.variants.map((file) => ({ value: file.id, label: file.scope + ' / ' + file.relativePath })), node.preferred.id);
    const research = element('label', 'organizer-check'); const rcheck = document.createElement('input'); rcheck.type = 'checkbox'; rcheck.checked = node.annotation.research;
    research.append(rcheck, document.createTextNode('属于学术科研集合'));
    const confirmed = element('label', 'organizer-check'); const ccheck = document.createElement('input'); ccheck.type = 'checkbox'; ccheck.checked = !!node.annotation.confirmed;
    confirmed.append(ccheck, document.createTextNode('已确认这些副本属于同一能力'));
    const save = element('button', 'workshop-action', '保存组织方式'); save.type = 'submit';
    form.append(category.wrapper, preferred.wrapper, research, confirmed, save);
    form.addEventListener('submit', (event) => { event.preventDefault(); void mutate('organization-annotate', { id: node.id, category: category.input.value, research: rcheck.checked, confirmed: ccheck.checked, preferred: preferred.input.value }); });
    if (node.variants.length > 1) form.append(button('单独管理所选副本', () => { void mutate('organization-split', { id: node.id, fileId: preferred.input.value }, 'file:' + preferred.input.value); }));
    const canonical = state!.nodes.find((item) => item.id === 'skill:' + node.name.toLowerCase());
    if (canonical && canonical.id !== node.id) form.append(button('归入同名能力', () => { void mutate('organization-merge', { id: node.id }, canonical.id); }));
    section.append(form);
    const relations = state!.relations.filter((edge) => edge.from === node.id || edge.to === node.id);
    const accepted = relations.filter((edge) => edge.status === 'accepted');
    section.append(element('h5', '', '局部关系图'), drawGraph(node, accepted));
    if (!accepted.length) section.append(element('p', 'skills-muted', '可以从下方候选关系或手动维护开始建立连接。'));
    const evidence = element('details', 'organizer-edit');
    evidence.append(element('summary', '', `关系与来源依据 · ${accepted.length} 已确认 / ${relations.length - accepted.length} 待核对`));
    for (const edge of relations) {
      const row = element('div', 'organizer-relation');
      const from = state!.nodes.find((item) => item.id === edge.from)!, to = state!.nodes.find((item) => item.id === edge.to)!;
      row.append(element('p', '', from.title + ' → ' + to.title));
      const kind = selectField('关系类型', Object.entries(relationLabels).map(([value, label]) => ({ value, label })), edge.kind);
      row.append(kind.wrapper, element('p', 'organizer-evidence', edge.evidence));
      if (edge.sourceFile) row.append(button(`查看来源 · 第 ${edge.sourceLine} 行`, () => options.openFile(edge.sourceFile), 'text-link'));
      row.append(button(edge.status === 'candidate' ? '采纳关系' : '保存关系类型', () => { void mutate('organization-relation', { id: edge.id, kind: kind.input.value, status: 'accepted', sourceRevision: edge.sourceRevision }); }),
        button('移除关系', () => { void mutate('organization-relation', { id: edge.id, kind: edge.kind, status: 'dismissed', sourceRevision: edge.sourceRevision }); }, 'text-link'));
      evidence.append(row);
    }
    const add = document.createElement('form'); add.className = 'organizer-add-relation';
    const to = selectField('添加关联技能', state!.nodes.filter((item) => item.id !== node.id).map((item) => ({ value: item.id, label: item.title + ' / ' + item.name })), '');
    const kind = selectField('关系类型', Object.entries(relationLabels).map(([value, label]) => ({ value, label })), 'collaborates');
    const submit = element('button', 'workshop-action', '添加关系'); submit.type = 'submit';
    add.append(to.wrapper, kind.wrapper, submit);
    add.addEventListener('submit', (event) => { event.preventDefault(); void mutate('organization-add-relation', { id: node.id, to: to.input.value, kind: kind.input.value }); });
    evidence.append(add); section.append(evidence);
    return section;
  }

  function render() {
    if (!state || disposed) return;
    const agent = options.agent();
    const files = available().flatMap((node) => node.variants).filter((file) => agent === 'all' || file.agents?.includes(agent));
    say(`${available().length} 项技能能力 · ${files.length} 份当前来源文件 · 关系来源可在详情中核对`);
    renderTree(); main.replaceChildren();
    const grid = element('div', 'organizer-task-grid');
    for (const recipe of rankTaskRecipes(state.tasks, search.value)) {
      const control = button('', () => {
        taskId = recipe.id;
        draftPrompt = null;
        const primary = findOrganizedSkill(state!.nodes, recipeSteps(recipe, project)[0]);
        if (primary) focus = primary.id;
        render();
        main.querySelector('.organizer-task-detail')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 'organizer-task-card');
      control.setAttribute('aria-pressed', String(taskId === recipe.id));
      control.append(element('strong', '', recipe.title), element('span', '', recipe.description)); grid.append(control);
    }
    if (!grid.childElementCount) grid.append(element('p', 'skills-muted', '没有匹配的任务路径，可在分类树中查找技能。'));
    main.append(grid);
    const recipe = state.tasks.find((item) => item.id === taskId);
    if (recipe) main.append(renderTask(recipe));
    const node = available().find((item) => item.id === focus);
    if (node) main.append(renderSkill(node));
  }

  async function previewRoutes() {
    if (!state || busy) return;
    const targets = state.nodes.filter((node) => ['dyim-research-ops', 'academic-writing-hub'].includes(node.name))
      .flatMap((node) => node.variants.filter((file) => file.editable && file.agents?.includes('codex')));
    const dialog = document.createElement('dialog'); dialog.className = 'organizer-route-dialog';
    const heading = element('h3', '', '同步总控路由');
    const target = selectField('Codex 总控技能', targets.map((file) => ({ value: file.id, label: file.name + ' / ' + file.scope })), targets[0]?.id ?? '');
    const content = element('div', 'organizer-route-content');
    const message = element('p', 'organizer-status', '预览将显示 SKILL.md 与路由参考文件的内容。');
    let preview: RoutePreview | null = null;
    let pending = false;
    const close = button('关闭', () => dialog.close(), 'text-link');
    const apply = button('同步此预览', () => {
      if (!preview || pending) return;
      pending = true; apply.disabled = true; target.input.disabled = true;
      void options.send<{ backup: string }>('', { action: 'organization-apply', targetId: preview.targetId, organizationRevision: preview.organizationRevision,
        skillRevision: preview.skillRevision, referenceRevision: preview.referenceRevision }).then(async (result) => {
        message.textContent = '总控路由已同步。备份目录 · ' + result.backup;
        preview = null;
        await load();
      }).catch((error: unknown) => { message.textContent = error instanceof Error ? error.message : '同步失败。'; })
        .finally(() => { pending = false; target.input.disabled = false; apply.disabled = !preview; });
    });
    apply.disabled = true;
    const inspect = button('生成同步预览', () => {
      if (pending) return;
      pending = true; inspect.disabled = true; apply.disabled = true; target.input.disabled = true;
      void options.send<RoutePreview>('', { action: 'organization-preview', targetId: target.input.value }).then((result) => {
        preview = result;
        content.replaceChildren();
        const skill = textField(result.skillPath + ' · 同步后', result.after, true);
        const reference = textField(result.referencePath + ' · 同步后', result.referenceAfter, true);
        skill.input.readOnly = true; reference.input.readOnly = true;
        const before = element('details', 'organizer-edit'); before.append(element('summary', '', '查看同步前内容'));
        const source = textField('SKILL.md · 同步前', result.before, true); source.input.readOnly = true; before.append(source.wrapper);
        const oldReference = textField('路由参考 · 同步前', result.referenceBefore || '尚未创建', true); oldReference.input.readOnly = true; before.append(oldReference.wrapper);
        content.append(skill.wrapper, reference.wrapper, before);
        message.textContent = '同步时会核对本次预览的文件修订和组织版本，并备份原内容。';
      }).catch((error: unknown) => { preview = null; message.textContent = error instanceof Error ? error.message : '预览失败。'; })
        .finally(() => { pending = false; inspect.disabled = false; target.input.disabled = false; apply.disabled = !preview; });
    });
    target.input.addEventListener('change', () => { preview = null; content.replaceChildren(); apply.disabled = true; });
    inspect.disabled = !targets.length;
    dialog.append(heading, target.wrapper, inspect, message, content, apply, close);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    host.append(dialog); dialog.showModal();
  }

  actions.append(button('刷新技能目录', () => { void load(); }), button('同步总控路由', () => { void previewRoutes(); }));
  search.addEventListener('input', render);
  return { load, render, dispose() { disposed = true; sequence++; host.querySelector('dialog')?.remove(); } };
}
