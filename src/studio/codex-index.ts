import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { safeThreadTitle } from '../data/agents.ts';
import { codexHome } from './codex-skills.ts';

export { safeThreadTitle };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function readTaskIndex() {
  const titles = new Map<string, { title: string; cwd: string }>();
  const parents = new Map<string, string>();
  let db: DatabaseSync | undefined;
  try {
    const source = readdirSync(codexHome(), { withFileTypes: true })
      .filter((file) => file.isFile() && /^state_\d+\.sqlite$/.test(file.name))
      .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))[0];
    if (!source) return { titles, parents };
    db = new DatabaseSync(join(codexHome(), source.name), { readOnly: true });
    const columns = db.prepare('PRAGMA table_info(threads)').all().map((row) => row.name);
    const title = columns.includes('name') ? "COALESCE(NULLIF(name, ''), title)" : 'title';
    for (const row of db.prepare('SELECT id, ' + title + ' AS title, cwd FROM threads').all()) {
      const id = String(row.id ?? '').toLowerCase();
      if (uuid.test(id)) titles.set(id, { title: String(row.title ?? ''), cwd: String(row.cwd ?? '') });
    }
    if (db.prepare("SELECT name FROM sqlite_master WHERE name = 'thread_spawn_edges'").get()) {
      for (const row of db.prepare('SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges').all()) {
        const parent = String(row.parent_thread_id ?? '').toLowerCase(), child = String(row.child_thread_id ?? '').toLowerCase();
        if (uuid.test(parent) && uuid.test(child)) parents.set(child, parent);
      }
    }
  } catch {
    // Log evidence is still available if the optional thread index cannot be read.
  } finally { db?.close(); }
  return { titles, parents };
}
