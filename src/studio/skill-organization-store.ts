import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentDirectory } from '../db/content.ts';
import { defaultSkillTasks, curatedSkillRelations } from '../data/skill-task-recipes.ts';
import { findOrganizedSkill, preferredVariant, recipeSteps, relationLabels, researchSkills, skillCategories } from '../data/skill-organization.ts';
import type { OrganizationConfig, OrganizedSkill, RoutePreview, SkillAnnotation, SkillCategory, SkillOrganization, SkillRelation, SkillRelationKind, SkillVariant } from '../data/skill-organization.ts';
import { installedSkills, readSkill, saveSkill, WorkshopError } from './codex-skills.ts';
import { activityReport, skillsDatabase } from './skills-db.ts';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const relationKey = (from: string, to: string) => JSON.stringify([from, to]);
const startMarker = '<!-- WNC-SKILL-ROUTES:START -->';
const endMarker = '<!-- WNC-SKILL-ROUTES:END -->';
const emptyConfig = (): OrganizationConfig => ({ annotations: {}, groups: {}, relations: {}, tasks: structuredClone(defaultSkillTasks) });

function organizationDatabase() {
  const db = skillsDatabase();
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS skill_organization (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL
    ) STRICT;`);
    if (!db.prepare('SELECT id FROM skill_organization WHERE id = 1').get()) {
      db.prepare('INSERT OR IGNORE INTO skill_organization VALUES (1, 0, ?)').run(JSON.stringify(emptyConfig()));
    }
    return db;
  } catch (error) { db.close(); throw error; }
}

function readConfig() {
  const db = organizationDatabase();
  try {
    let row = db.prepare('SELECT revision, payload FROM skill_organization WHERE id = 1').get() as { revision: number; payload: string };
    if (!(JSON.parse(row.payload) as OrganizationConfig).initialized) {
      db.exec('BEGIN IMMEDIATE');
      try {
        row = db.prepare('SELECT revision, payload FROM skill_organization WHERE id = 1').get() as typeof row;
        const config = JSON.parse(row.payload) as OrganizationConfig;
        if (!config.initialized) {
          const installed = installedSkills();
          for (const [pair, kind] of Object.entries(curatedSkillRelations)) {
            const [from, to] = pair.split('>');
            const id = relationKey('skill:' + from, 'skill:' + to);
            if (config.relations[id]) continue;
            const files = installed.filter((item) => item.summary.name === from && item.summary.valid);
            const source = files.find((item) => item.root.id === 'codex') ?? files.find((item) => item.root.provider === 'codex');
            if (!source) continue;
            try {
              const markdown = readFileSync(source.file, 'utf8');
              if (markdown.includes('`' + to + '`') || markdown.includes('`' + to + '/SKILL.md`')) {
                config.relations[id] = { kind, status: 'accepted', sourceRevision: hash(markdown) };
              }
            } catch { /* A removed source can be discovered on the next catalogue scan. */ }
          }
          config.initialized = true;
          db.prepare('UPDATE skill_organization SET revision = revision + 1, payload = ? WHERE id = 1').run(JSON.stringify(config));
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      row = db.prepare('SELECT revision, payload FROM skill_organization WHERE id = 1').get() as typeof row;
    }
    return { revision: row.revision, config: JSON.parse(row.payload) as OrganizationConfig };
  } finally { db.close(); }
}

export function readSkillOrganization(): SkillOrganization {
  const { revision, config } = readConfig();
  const documents = new Map<string, string>();
  const groups = new Map<string, SkillVariant[]>();
  for (const item of installedSkills()) {
    let text = '';
    try {
      const info = lstatSync(item.file);
      if (info.isFile() && !info.isSymbolicLink() && info.size <= 512 * 1024) text = readFileSync(item.file, 'utf8');
    } catch { /* Keep an unavailable copy visible while another source can be selected. */ }
    documents.set(item.summary.id, text);
    const key = config.groups[item.summary.id] ?? 'skill:' + item.summary.name.toLowerCase();
    const variant = { ...item.summary, valid: item.summary.valid && !!text, path: item.file.replace(/\\/g, '/'), revision: hash(text) };
    const variants = groups.get(key) ?? [];
    variants.push(variant);
    groups.set(key, variants);
  }
  const observed = new Map(activityReport(30).ranking.map((entry) => [entry.id, entry.count]));
  const nodes: OrganizedSkill[] = [...groups].map(([id, variants]) => {
    const name = variants[0].name;
    const seed = Object.hasOwn(researchSkills, name) ? researchSkills[name] : null;
    const annotation: SkillAnnotation = config.annotations[id] ?? { category: seed?.category ?? 'other', research: !!seed, confirmed: !!seed || variants.length === 1 };
    const preferred = preferredVariant(variants, annotation.preferred);
    return { id, name, title: seed?.title ?? name, purpose: seed?.purpose ?? preferred.description, annotation, variants,
      preferred, observations: variants.reduce((sum, file) => sum + (observed.get(file.id) ?? 0), 0) };
  });
  nodes.sort((a, b) => Number(b.annotation.research) - Number(a.annotation.research) || a.name.localeCompare(b.name));
  const relations: SkillRelation[] = [];
  for (const node of nodes) {
    const file = node.preferred;
    const lines = (documents.get(file.id) ?? '').split(/\r?\n/);
    const bodyStart = lines.findIndex((line, index) => index > 0 && line.trim() === '---') + 1;
    const targets = new Set<string>();
    for (let line = bodyStart; line < lines.length; line++) {
      for (const match of lines[line].matchAll(/`\$?([a-z0-9][a-z0-9-]+)(?:\/SKILL\.md)?`/gi)) {
        const target = findOrganizedSkill(nodes, match[1]);
        if (!target || target.id === node.id || targets.has(target.id)) continue;
        targets.add(target.id);
        const id = relationKey(node.id, target.id);
        const decision = config.relations[id];
        if (decision?.sourceRevision === 'manual' && decision.status === 'dismissed') continue;
        const current = decision?.sourceRevision === file.revision;
        if (current && decision.status === 'dismissed') continue;
        relations.push({ id, from: node.id, to: target.id, kind: decision?.kind ?? 'collaborates',
          status: current ? 'accepted' : 'candidate', sourceFile: file.id,
          sourceLine: line + 1, sourceRevision: file.revision, evidence: lines[line].trim().slice(0, 500) });
      }
    }
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  for (const [id, decision] of Object.entries(config.relations)) {
    if (decision.sourceRevision !== 'manual' || decision.status !== 'accepted' || !decision.from || !decision.to
      || !nodeIds.has(decision.from) || !nodeIds.has(decision.to)) continue;
    const existing = relations.findIndex((relation) => relation.id === id);
    const manual: SkillRelation = { id, from: decision.from, to: decision.to, kind: decision.kind, status: 'accepted',
      sourceFile: '', sourceLine: 0, sourceRevision: 'manual', evidence: '在 Skills 工作坊中手动维护。' };
    if (existing < 0) relations.push(manual);
    else relations[existing] = manual;
  }
  const projectSource = findOrganizedSkill(nodes, 'dyim-research-ops');
  const projectMarkdown = projectSource ? documents.get(projectSource.preferred.id) ?? '' : '';
  const directoryFor = (label: string) => {
    const row = projectMarkdown.split(/\r?\n/).find((line) => line.startsWith('| **' + label + '** |'));
    return row?.match(/\| `([^`]+)`/)?.[1].replace(/\\/g, '/') ?? '';
  };
  return { revision, nodes, relations, tasks: config.tasks,
    projectDirectories: { paper: directoryFor('IEEE TETCI Paper'), experiments: directoryFor('Experiments & Models') } };
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new WorkshopError('请输入有效的文字内容。');
  return value.trim();
}

function strings(value: unknown, max: number, length = 240) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new WorkshopError('列表内容不完整或过长。');
  return [...new Set(value.map((item) => text(item, length)))];
}

export function updateSkillOrganization(input: Record<string, unknown>) {
  const state = readSkillOrganization();
  if (input.revision !== state.revision) throw new WorkshopError('组织方式已更新，请刷新后重试。', 409);
  const node = state.nodes.find((item) => item.id === input.id);
  const db = organizationDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT revision, payload FROM skill_organization WHERE id = 1').get() as { revision: number; payload: string };
    if (input.revision !== row.revision) throw new WorkshopError('组织方式已更新，请刷新后重试。', 409);
    const config = JSON.parse(row.payload) as OrganizationConfig;
    switch (input.action) {
      case 'organization-annotate': {
        if (!node || !skillCategories.some((category) => category.id === input.category)
          || typeof input.research !== 'boolean' || typeof input.confirmed !== 'boolean') throw new WorkshopError('请选择有效的技能分类。');
        if (!node.variants.some((file) => file.id === input.preferred)) throw new WorkshopError('请选择已安装的技能副本。');
        config.annotations[node.id] = { category: input.category as SkillCategory, research: input.research,
          confirmed: input.confirmed, preferred: input.preferred as string };
        break;
      }
      case 'organization-split': {
        const file = node?.variants.find((item) => item.id === input.fileId);
        if (!node || !file || node.variants.length < 2) throw new WorkshopError('请选择需要单独管理的副本。');
        const id = 'file:' + file.id;
        config.groups[file.id] = id;
        config.annotations[id] = { ...node.annotation, preferred: file.id, confirmed: true };
        break;
      }
      case 'organization-merge': {
        const target = state.nodes.find((item) => item.id === 'skill:' + node?.name.toLowerCase());
        if (!node || !target || node.id === target.id || !node.variants.every((file) => file.name === target.name)) throw new WorkshopError('请选择已确认的同名能力。');
        for (const file of node.variants) delete config.groups[file.id];
        break;
      }
      case 'organization-relation': {
        const relation = state.relations.find((item) => item.id === input.id);
        if (!relation || !Object.hasOwn(relationLabels, String(input.kind)) || !['accepted', 'dismissed'].includes(String(input.status))) throw new WorkshopError('请选择有效的技能关系。');
        if (input.sourceRevision !== relation.sourceRevision) throw new WorkshopError('关系的来源文件已更新，请刷新后重新核对。', 409);
        config.relations[relation.id] = { kind: input.kind as SkillRelationKind, status: input.status as 'accepted' | 'dismissed',
          sourceRevision: relation.sourceRevision, ...(relation.sourceRevision === 'manual' ? { from: relation.from, to: relation.to } : {}) };
        break;
      }
      case 'organization-add-relation': {
        const target = state.nodes.find((item) => item.id === input.to);
        if (!node || !target || node.id === target.id || !Object.hasOwn(relationLabels, String(input.kind))) throw new WorkshopError('请选择两个不同的技能及关系类型。');
        config.relations[relationKey(node.id, target.id)] = { kind: input.kind as SkillRelationKind, status: 'accepted', sourceRevision: 'manual', from: node.id, to: target.id };
        break;
      }
      case 'organization-task': {
        const existing = config.tasks.find((task) => task.id === input.id);
        if (!existing) throw new WorkshopError('请选择有效的任务路径。');
        const steps = strings(input.steps, 20, 120);
        const names = new Set(state.nodes.flatMap((item) => [item.name, item.id]));
        if (steps.some((name) => !names.has(name))) throw new WorkshopError('任务路径包含未安装的技能。');
        existing.title = text(input.title, 80);
        existing.inputs = strings(input.inputs, 20);
        existing.output = text(input.output, 1000);
        if (input.project === 'dyim') existing.dyimSteps = steps;
        else existing.steps = steps;
        break;
      }
      default: throw new WorkshopError('未知的技能组织操作。');
    }
    const payload = JSON.stringify(config);
    if (Buffer.byteLength(payload) > 768 * 1024) throw new WorkshopError('技能组织数据过大。');
    db.prepare('UPDATE skill_organization SET revision = revision + 1, payload = ? WHERE id = 1').run(payload);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  finally { db.close(); }
  return readSkillOrganization();
}

function routeTarget(id: unknown) {
  const item = installedSkills().find((skill) => skill.summary.id === id);
  if (!item || !['dyim-research-ops', 'academic-writing-hub'].includes(item.summary.name)
    || item.root.provider !== 'codex' || !item.summary.editable) throw new WorkshopError('请选择可编辑的 Codex 总控技能。', 403);
  const references = join(item.directory, 'references');
  if (existsSync(references) && (!lstatSync(references).isDirectory() || lstatSync(references).isSymbolicLink())) throw new WorkshopError('总控参考目录不可用。', 409);
  const referencePath = join(references, 'wnc-skill-routes.md');
  if (existsSync(referencePath) && (!lstatSync(referencePath).isFile() || lstatSync(referencePath).isSymbolicLink() || lstatSync(referencePath).size > 512 * 1024)) throw new WorkshopError('路由参考文件不可用。', 409);
  return { item, references, referencePath };
}

export function previewSkillRoutes(targetId: unknown): RoutePreview {
  const { item, referencePath } = routeTarget(targetId);
  const state = readSkillOrganization();
  const document = readSkill(item.summary.id);
  const project = item.summary.name === 'dyim-research-ops' ? 'dyim' : 'general';
  const tasks = state.tasks.filter((task) => project === 'dyim' || task.workspace === 'paper');
  const reference = ['# Skills Workshop task routes', '', '这些路径由本地 Skills 工作坊维护。按本次任务选择相应路径，并核对实际材料与项目状态。', ''];
  for (const task of tasks) {
    reference.push('## ' + task.title, '', task.description, '', '所需材料', ...task.inputs.map((value) => '- ' + value), '', '技能顺序');
    for (const name of recipeSteps(task, project)) {
      const node = findOrganizedSkill(state.nodes, name);
      if (!node?.preferred.valid || !node.annotation.confirmed) throw new WorkshopError(`请先确认任务「${task.title}」中的 ${name} 副本。`, 409);
      reference.push(`- [${name}](<${node.preferred.path}>) — ${node.purpose}`);
    }
    reference.push('', '交付要求', task.output, '');
  }
  reference.push('## 已确认的总控关系', '');
  for (const relation of state.relations.filter((edge) => edge.status === 'accepted' && state.nodes.find((node) => node.id === edge.from)?.name === item.summary.name)) {
    const target = state.nodes.find((node) => node.id === relation.to)!;
    reference.push(`- ${relationLabels[relation.kind]} → ${target.name}。依据：${relation.evidence.replace(/\n/g, ' ')}`);
  }
  const newline = document.markdown.includes('\r\n') ? '\r\n' : '\n';
  const block = [startMarker, '## Skills Workshop task routes', '', '需要选择或组合科研技能时，按 [工作坊任务路径](references/wnc-skill-routes.md) 加载本次任务所需的技能与材料。', endMarker].join(newline);
  const start = document.markdown.indexOf(startMarker), end = document.markdown.indexOf(endMarker);
  if ((start < 0) !== (end < 0) || end >= 0 && end < start
    || start >= 0 && document.markdown.indexOf(startMarker, start + 1) >= 0
    || end >= 0 && document.markdown.indexOf(endMarker, end + 1) >= 0) throw new WorkshopError('总控路由标记不完整，请先核对 SKILL.md。', 409);
  const after = start < 0 ? document.markdown + newline + block + newline
    : document.markdown.slice(0, start) + block + document.markdown.slice(end + endMarker.length);
  const referenceBefore = existsSync(referencePath) ? readFileSync(referencePath, 'utf8') : '';
  return { targetId: item.summary.id, organizationRevision: state.revision, skillRevision: document.revision,
    referenceRevision: existsSync(referencePath) ? hash(referenceBefore) : null,
    skillPath: item.file.replace(/\\/g, '/'), referencePath: referencePath.replace(/\\/g, '/'),
    before: document.markdown, after, referenceBefore, referenceAfter: reference.join(newline) };
}

function writeAtomic(path: string, text: string) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try { writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' }); renameSync(temporary, path); }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}

export function applySkillRoutes(input: Record<string, unknown>) {
  readConfig();
  const { references, referencePath } = routeTarget(input.targetId);
  const db = organizationDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const preview = previewSkillRoutes(input.targetId);
    if (input.skillRevision !== preview.skillRevision || input.referenceRevision !== preview.referenceRevision
      || input.organizationRevision !== preview.organizationRevision) throw new WorkshopError('技能文件或组织方式已变化，请重新预览后同步。', 409);
    const backup = join(contentDirectory(), 'skill-route-backups', randomUUID());
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, 'SKILL.md'), preview.before, 'utf8');
    if (preview.referenceRevision !== null) writeFileSync(join(backup, 'wnc-skill-routes.md'), preview.referenceBefore, 'utf8');
    mkdirSync(references, { recursive: true });
    writeAtomic(referencePath, preview.referenceAfter);
    try { saveSkill(preview.targetId, preview.skillRevision, preview.after); }
    catch (error) {
      if (existsSync(referencePath) && hash(readFileSync(referencePath, 'utf8')) === hash(preview.referenceAfter)) {
        if (preview.referenceRevision === null) unlinkSync(referencePath);
        else writeAtomic(referencePath, preview.referenceBefore);
      }
      throw error;
    }
    const row = db.prepare('SELECT payload FROM skill_organization WHERE id = 1').get() as { payload: string };
    const config = JSON.parse(row.payload) as OrganizationConfig;
    const source = readSkill(preview.targetId);
    for (const [id, decision] of Object.entries(config.relations)) {
      const [from] = JSON.parse(id) as string[];
      if ((from === 'skill:' + source.name || from === 'file:' + source.id) && decision.sourceRevision === preview.skillRevision) {
        decision.sourceRevision = source.revision;
      }
    }
    db.prepare('UPDATE skill_organization SET revision = revision + 1, payload = ? WHERE id = 1').run(JSON.stringify(config));
    db.exec('COMMIT');
    return { id: preview.targetId, backup, referencePath: preview.referencePath };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  finally { db.close(); }
}
