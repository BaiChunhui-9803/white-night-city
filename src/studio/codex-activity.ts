import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { codexHome, pathKey, trackedSkillPaths } from './codex-skills.ts';
import { activityDay, readOffsets, writeEvidence, type LogOffset, type SkillEvidence } from './skills-db.ts';
import type { SkillSummary } from './skill-types.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const MAX_SYNC_BYTES = 512 * 1024 * 1024;
const MAX_LINE_BYTES = 256 * 1024;
const MAX_FILES = 200;

interface LogFile { path: string; key: string; size: number; modified: number; }
interface EventPayload {
  type?: string;
  turn_id?: unknown;
  item?: {
    type?: string;
    status?: string;
    exit_code?: number;
    cwd?: unknown;
    parsed_cmd?: { type?: string; path?: unknown }[];
  };
}

// Codex's local JSONL is version-dependent. Only a successful structured file read counts.
// Tool text, prompts, selection candidates, file writes, and skill discovery never count.
export function parseEvidenceLine(line: string, currentTurn: string | null, known: ReadonlyMap<string, SkillSummary>, since: Date) {
  const entries: SkillEvidence[] = [];
  if (!/"(?:task_started|task_complete|turn_aborted|item_completed)"/.test(line)) return { turn: currentTurn, entries };
  let record: { type?: string; payload?: EventPayload; timestamp?: string };
  try { record = JSON.parse(line); } catch { return { turn: currentTurn, entries }; }
  if (record?.type !== 'event_msg') return { turn: currentTurn, entries };
  const payload = record.payload;
  if (payload?.type === 'task_started') {
    return { turn: typeof payload.turn_id === 'string' && payload.turn_id ? digest(payload.turn_id) : null, entries };
  }
  if (payload?.type === 'task_complete' || payload?.type === 'turn_aborted') return { turn: null, entries };
  const item = payload?.item;
  if (payload?.type !== 'item_completed' || !currentTurn || item?.type !== 'CommandExecution'
    || item.status !== 'completed' || item.exit_code !== 0 || !Array.isArray(item.parsed_cmd) || typeof record.timestamp !== 'string') {
    return { turn: currentTurn, entries };
  }
  const timestamp = new Date(record.timestamp);
  if (!Number.isFinite(timestamp.getTime()) || timestamp < since) return { turn: currentTurn, entries };
  for (const command of item.parsed_cmd) {
    if (command?.type !== 'read' || typeof command.path !== 'string' || !/[/\\]SKILL\.md$|^SKILL\.md$/i.test(command.path)) continue;
    const fullPath = isAbsolute(command.path) ? resolve(command.path)
      : typeof item.cwd === 'string' && isAbsolute(item.cwd) ? resolve(item.cwd, command.path) : null;
    const skill = fullPath ? known.get(pathKey(fullPath)) : undefined;
    if (skill) entries.push({
      id: digest(currentTurn + '\0' + skill.id), skillId: skill.id, skillName: skill.name, date: activityDay(timestamp),
    });
  }
  return { turn: currentTurn, entries };
}

export function logsSince(since: Date) {
  const files = new Map<string, LogFile>();
  let skipped = false;
  function scan(directory: string, depth: number) {
    if (depth > 6) return;
    let entries;
    try {
      const stat = lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { scan(path, depth + 1); continue; }
      if (!entry.isFile() || !/^rollout-[\da-z_.-]+\.jsonl$/i.test(entry.name)) continue;
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size === 0 || stat.mtimeMs < since.getTime()) continue;
        const key = digest(entry.name.toLowerCase());
        const previous = files.get(key);
        if (!previous || previous.modified < stat.mtimeMs) files.set(key, { path, key, size: stat.size, modified: stat.mtimeMs });
      } catch { skipped = true; }
    }
  }
  const home = codexHome();
  for (const folder of ['sessions', 'archived_sessions']) scan(join(home, folder), 0);
  const sorted = [...files.values()].sort((a, b) => b.modified - a.modified);
  return { files: sorted.slice(0, MAX_FILES), limited: skipped || sorted.length > MAX_FILES };
}

// Bound both I/O and line size. Persist byte offsets only at complete newline boundaries.
export async function scanFile(file: LogFile, previous: LogOffset | undefined, limit: number, line: (input: string, turn: string | null) => string | null) {
  const start = previous && previous.offset <= file.size ? previous.offset : 0;
  let turn = start > 0 ? previous?.turn ?? null : null;
  const end = Math.min(file.size, start + limit);
  let offset = start;
  let chunkStart = start;
  let partial: Buffer | undefined;
  let oversized = false;
  if (start < end) {
    for await (const block of createReadStream(file.path, { start, end: end - 1 })) {
      const chunk = block as Buffer;
      let begin = 0;
      while (begin < chunk.length) {
        const newline = chunk.indexOf(10, begin);
        const segment = chunk.subarray(begin, newline < 0 ? chunk.length : newline);
        if (!oversized && segment.length + (partial?.length ?? 0) <= MAX_LINE_BYTES) {
          partial = partial ? Buffer.concat([partial, segment]) : segment;
        } else {
          partial = undefined;
          oversized = true;
        }
        if (newline < 0) break;
        if (!oversized && partial) turn = line(partial.toString('utf8'), turn);
        offset = chunkStart + newline + 1;
        oversized = false;
        partial = undefined;
        begin = newline + 1;
      }
      chunkStart += chunk.length;
    }
  }
  return { cursor: { key: file.key, offset, turn }, bytes: end - start, limited: end < file.size };
}

async function importActivity(now: Date) {
  const since = new Date(now);
  since.setDate(since.getDate() - 29);
  since.setHours(0, 0, 0, 0);
  const known = trackedSkillPaths();
  const { files, limited: excluded } = logsSince(since);
  const offsets = readOffsets(), changes: LogOffset[] = [];
  const evidence = new Map<string, SkillEvidence>();
  let budget = MAX_SYNC_BYTES, checked = 0, limited = excluded;
  for (const file of files) {
    if (!budget) { limited = true; break; }
    checked++;
    try {
      const result = await scanFile(file, offsets.get(file.key), budget, (line, turn) => {
        const match = parseEvidenceLine(line, turn, known, since);
        for (const hit of match.entries) evidence.set(hit.id, hit);
        return match.turn;
      });
      budget -= result.bytes;
      limited ||= result.limited;
      changes.push(result.cursor);
    } catch { limited = true; }
  }
  return { added: writeEvidence([...evidence.values()], changes, checked, limited, now), files: checked, limited };
}

let pending: ReturnType<typeof importActivity> | undefined;
export function syncActivity(now = new Date()) {
  pending ??= importActivity(now).finally(() => { pending = undefined; });
  return pending;
}
