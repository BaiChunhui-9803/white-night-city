import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseDocument } from 'yaml';
import type { AgentFilter, AgentProvider } from '../data/agents.ts';
import { antigravityHome, geminiConfigHome } from './antigravity-index.ts';
import { ANTIGRAVITY_PROVIDER, CODEX_PROVIDER, readArchives, skillsDatabase, type ArchivedSkill } from './skills-db.ts';
import type { SkillDocument, SkillSummary } from './skill-types.ts';

const MAX_FILE_BYTES = 512 * 1024;
const skillIdPattern = /^[a-f0-9]{40}$/;
export const codexHome = () => resolve(process.env.WNC_CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex'));
export const pathKey = (name: string) => process.platform === 'win32' ? name.replace(/^\\\\\?\\/, '').toLowerCase() : name;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const slash = (path: string) => path.split(sep).join('/');

export class WorkshopError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface Root {
  id: string;
  provider: AgentProvider;
  agents: AgentProvider[];
  folder: string;
  scope: string;
  writable: boolean;
}
export interface LocalSkill {
  summary: SkillSummary;
  root: Root;
  directory: string;
  file: string;
}

function stat(path: string) {
  try { return lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function pluginSkillRoots(configRoot: string): Root[] {
  const pluginsDir = join(configRoot, 'plugins');
  const info = stat(pluginsDir);
  if (!info?.isDirectory() || info.isSymbolicLink()) return [];
  const discovered: Root[] = [];
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const skillsDir = join(pluginsDir, entry.name, 'skills');
    const skillsInfo = stat(skillsDir);
    if (!skillsInfo?.isDirectory() || skillsInfo.isSymbolicLink()) continue;
    discovered.push({
      id: 'antigravity-plugin:' + entry.name,
      provider: ANTIGRAVITY_PROVIDER,
      agents: ['antigravity'],
      folder: skillsDir,
      scope: 'Antigravity plugin · ' + entry.name,
      writable: false,
    });
  }
  return discovered;
}

function roots(): Root[] {
  const codex = codexHome();
  const antigravity = antigravityHome();
  const geminiConfig = geminiConfigHome();
  const list: Root[] = [
    { id: 'user', provider: CODEX_PROVIDER, agents: ['codex'], folder: resolve(process.env.WNC_USER_SKILLS || join(homedir(), '.agents', 'skills')), scope: 'User', writable: true },
    { id: 'codex', provider: CODEX_PROVIDER, agents: ['codex'], folder: join(codex, 'skills'), scope: 'Codex home', writable: true },
    { id: 'system', provider: CODEX_PROVIDER, agents: ['codex'], folder: join(codex, 'skills', '.system'), scope: 'Codex bundled', writable: false },
    { id: 'antigravity-global', provider: ANTIGRAVITY_PROVIDER, agents: ['antigravity'], folder: join(geminiConfig, 'skills'), scope: 'Antigravity global', writable: true },
    { id: 'antigravity-builtin', provider: ANTIGRAVITY_PROVIDER, agents: ['antigravity'], folder: join(antigravity, 'builtin', 'skills'), scope: 'Antigravity built-in', writable: false },
    ...pluginSkillRoots(geminiConfig),
    { id: 'project', provider: CODEX_PROVIDER, agents: ['codex', 'antigravity'], folder: resolve('.agents', 'skills'), scope: 'This project', writable: false },
  ];
  const projectAgent = resolve('.agent', 'skills');
  if (pathKey(projectAgent) !== pathKey(resolve('.agents', 'skills')) && stat(projectAgent)?.isDirectory()) {
    list.push({ id: 'project-agent', provider: ANTIGRAVITY_PROVIDER, agents: ['antigravity'], folder: projectAgent, scope: 'This project (.agent)', writable: false });
  }
  return list;
}

function inside(parent: string, path: string) {
  const key = relative(parent, path);
  return key !== '' && !isAbsolute(key) && key !== '..' && !key.startsWith('..' + sep);
}

function plainDirectory(path: string, anchor: string) {
  const info = stat(path);
  if (!info?.isDirectory() || info.isSymbolicLink()) return false;
  const target = realpathSync(path);
  return inside(anchor, target) && pathKey(target) === pathKey(path);
}

function rootDirectory(root: Root, create = false) {
  if (create && !stat(root.folder)) mkdirSync(root.folder, { recursive: true });
  const info = stat(root.folder);
  if (!info?.isDirectory() || info.isSymbolicLink()) return null;
  return realpathSync(root.folder);
}

function readMarkdown(file: string) {
  const info = stat(file);
  if (!info?.isFile() || info.isSymbolicLink()) throw new WorkshopError('The SKILL.md file is unavailable.', 404);
  if (info.size > MAX_FILE_BYTES) throw new WorkshopError('This SKILL.md exceeds the 512 KB editor limit.');
  return readFileSync(file, 'utf8');
}

function metadata(markdown: string) {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (!header || header[1].length > 32768) return null;
  try {
    const doc = parseDocument(header[1], { schema: 'core', uniqueKeys: true });
    if (doc.errors.length) return null;
    const fields = doc.toJS({ maxAliasCount: 0 }) as { name?: unknown; description?: unknown } | null;
    if (typeof fields?.name !== 'string' || typeof fields.description !== 'string') return null;
    const name = fields.name.trim(), description = fields.description.trim();
    if (!name || name.length > 120 || /\r|\n/.test(name) || !description || description.length > 4096) return null;
    return { name, description };
  } catch {
    return null;
  }
}

function validatedMarkdown(value: unknown) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_FILE_BYTES || value.includes('\0')) {
    throw new WorkshopError('Enter a Markdown skill of 512 KB or less.');
  }
  const fields = metadata(value);
  if (!fields) throw new WorkshopError('Add valid YAML front matter with a name and a description.');
  return { markdown: value, ...fields };
}

function idFor(root: Root, path: string) {
  return digest(root.provider + '\0' + root.id + '\0' + pathKey(path)).slice(0, 40);
}

export function installedSkills(): LocalSkill[] {
  const seen = new Set<string>();
  const output: LocalSkill[] = [];
  for (const root of roots()) {
    const canon = rootDirectory(root);
    if (!canon) continue;
    const walk = (directory: string, depth: number) => {
      if (depth > 5 || output.length >= 3000) return;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const child = join(directory, entry.name);
        if (!plainDirectory(child, canon)) continue;
        const file = join(child, 'SKILL.md');
        if (!stat(file)?.isFile()) { walk(child, depth + 1); continue; }
        const key = pathKey(file);
        if (seen.has(key)) continue;
        seen.add(key);
        let fields: ReturnType<typeof metadata> = null;
        try { fields = metadata(readMarkdown(file)); }
        catch (error) {
          if (!(error instanceof WorkshopError)) continue;
        }
        const relativeDir = relative(canon, child);
        output.push({
          root, directory: child, file,
          summary: {
            id: idFor(root, relativeDir), relativePath: slash(relativeDir + sep + 'SKILL.md'),
            name: fields?.name ?? entry.name, description: fields?.description ?? 'Invalid or unreadable front matter.',
            scope: root.scope, editable: root.writable, archived: false, valid: !!fields, agents: root.agents,
          },
        });
      }
    };
    walk(canon, 1);
  }
  return output.sort((a, b) => a.summary.name.localeCompare(b.summary.name) || a.summary.scope.localeCompare(b.summary.scope));
}

function archivedSummary(row: ArchivedSkill): SkillSummary {
  const root = roots().find((item) => item.id === row.root_id);
  const agents: AgentProvider[] = root?.agents ?? [row.provider === ANTIGRAVITY_PROVIDER ? 'antigravity' : 'codex'];
  return {
    id: row.id, name: row.name, description: row.description, relativePath: slash(row.relative_dir + sep + 'SKILL.md'),
    scope: root?.scope ?? (row.provider === ANTIGRAVITY_PROVIDER ? 'Antigravity' : 'Codex'),
    editable: false, archived: true, valid: true, agents,
  };
}

export function catalogue(agent: AgentFilter = 'all') {
  const all = [...installedSkills().map(({ summary }) => summary), ...readArchives().map(archivedSummary)];
  return agent === 'all' ? all : all.filter((skill) => skill.agents?.includes(agent));
}

export function trackedSkillPaths() {
  const paths = new Map(installedSkills().map((item) => [pathKey(item.file), item.summary]));
  for (const row of readArchives()) {
    const source = roots().find((root) => root.id === row.root_id);
    const anchor = source ? rootDirectory(source) : null;
    if (!anchor) continue;
    const original = resolve(anchor, row.relative_dir, 'SKILL.md');
    const key = pathKey(original);
    if (inside(anchor, original) && !paths.has(key)) paths.set(key, archivedSummary(row));
  }
  return paths;
}

function checkedId(value: unknown) {
  if (typeof value !== 'string' || !skillIdPattern.test(value)) throw new WorkshopError('Choose a skill.', 404);
  return value;
}

function findInstalled(id: string) {
  const found = installedSkills().find((skill) => skill.summary.id === id);
  if (!found) throw new WorkshopError('The skill has moved or is unavailable. Refresh the library.', 404);
  return found;
}

function archiveRoot(root: Root, anchor: string, create: boolean) {
  const folder = join(dirname(anchor), '.wnc-skills-archive-' + root.id);
  if (create && !stat(folder)) mkdirSync(folder);
  if (!plainDirectory(folder, dirname(anchor))) throw new WorkshopError('The skill archive is unavailable.', 409);
  return folder;
}

function archivedLocation(row: ArchivedSkill) {
  const root = roots().find((item) => item.id === row.root_id);
  const anchor = root?.writable ? rootDirectory(root) : null;
  if (!root || !anchor) throw new WorkshopError('The original skill directory is unavailable.', 409);
  if (!/^[a-f0-9-]{36}$/.test(row.bucket)) throw new WorkshopError('The archive entry is invalid.', 409);
  const parent = archiveRoot(root, anchor, false);
  const folder = join(parent, row.bucket);
  if (!plainDirectory(folder, parent)) throw new WorkshopError('The archived skill directory is missing.', 404);
  return { anchor, folder };
}

export function readSkill(value: unknown): SkillDocument {
  const id = checkedId(value);
  const archived = readArchives().find((row) => row.id === id);
  if (archived) {
    const { folder } = archivedLocation(archived);
    const markdown = readMarkdown(join(folder, 'SKILL.md'));
    return { ...archivedSummary(archived), markdown, revision: digest(markdown) };
  }
  const { summary, file } = findInstalled(id);
  const markdown = readMarkdown(file);
  return { ...summary, markdown, revision: digest(markdown) };
}

export function createSkill(value: unknown, target: AgentProvider = CODEX_PROVIDER) {
  const { name, markdown } = validatedMarkdown(value);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
    throw new WorkshopError('For a new skill, choose a lowercase name with letters, numbers, and hyphens.');
  }
  const wantedRootId = target === ANTIGRAVITY_PROVIDER ? 'antigravity-global' : 'user';
  const root = roots().find((item) => item.id === wantedRootId) ?? roots()[0];
  const anchor = rootDirectory(root, true);
  if (!anchor) throw new WorkshopError('The personal skill directory is unavailable.', 409);
  const directory = join(anchor, name);
  if (stat(directory) || readArchives().some((row) => row.id === idFor(root, name))) {
    throw new WorkshopError('That skill already exists or is in the archive.', 409);
  }
  mkdirSync(directory);
  try { writeFileSync(join(directory, 'SKILL.md'), markdown, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) {
    try { rmdirSync(directory); } catch { /* A concurrently changed directory stays intact. */ }
    throw error;
  }
  return idFor(root, name);
}

function writableSkill(value: unknown, revision: unknown) {
  const item = findInstalled(checkedId(value));
  const canon = rootDirectory(item.root);
  if (!item.root.writable || !canon || !plainDirectory(item.directory, canon)) throw new WorkshopError('This source is read-only.', 403);
  if (revision !== digest(readMarkdown(item.file))) throw new WorkshopError('The file changed. Reopen it before saving or archiving.', 409);
  return { ...item, anchor: canon };
}

export function saveSkill(value: unknown, revision: unknown, content: unknown) {
  const item = writableSkill(value, revision);
  const { markdown } = validatedMarkdown(content);
  const temp = join(item.directory, '.wnc-' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, markdown, { encoding: 'utf8', flag: 'wx', mode: stat(item.file)?.mode });
    if (revision !== digest(readMarkdown(item.file))) throw new WorkshopError('The file changed while saving. Reopen it and try again.', 409);
    renameSync(temp, item.file);
  } finally {
    if (stat(temp)) unlinkSync(temp);
  }
  return item.summary.id;
}

export function archiveSkill(value: unknown, revision: unknown) {
  const item = writableSkill(value, revision);
  const bucket = randomUUID(), destination = join(archiveRoot(item.root, item.anchor, true), bucket);
  const db = skillsDatabase();
  let moved = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO skill_archive VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      item.root.provider, item.summary.id, item.root.id, relative(item.anchor, item.directory), bucket, item.summary.name, item.summary.description,
    );
    renameSync(item.directory, destination);
    moved = true;
    db.exec('COMMIT');
  } catch (error) {
    if (moved) renameSync(destination, item.directory);
    throw error;
  } finally {
    db.close();
  }
  return item.summary.id;
}

export function restoreSkill(value: unknown) {
  const id = checkedId(value);
  const row = readArchives().find((entry) => entry.id === id);
  if (!row) throw new WorkshopError('The archive entry no longer exists.', 404);
  const { anchor, folder } = archivedLocation(row);
  const target = resolve(anchor, row.relative_dir), parent = dirname(target);
  if (!inside(anchor, target) || stat(target) || (parent !== anchor && !plainDirectory(parent, anchor))) {
    throw new WorkshopError('The original folder is occupied or is no longer available.', 409);
  }
  const db = skillsDatabase();
  let moved = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('DELETE FROM skill_archive WHERE provider = ? AND id = ?').run(row.provider, id);
    renameSync(folder, target);
    moved = true;
    db.exec('COMMIT');
  } catch (error) {
    if (moved) renameSync(target, folder);
    throw error;
  } finally {
    db.close();
  }
  return id;
}
