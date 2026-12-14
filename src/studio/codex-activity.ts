import { createHash } from 'node:crypto';
import { closeSync, createReadStream, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { AgentProvider } from '../data/agents.ts';
import { antigravityTranscriptFor, antigravityTurnId } from './antigravity-index.ts';
import { codexHome, pathKey, trackedSkillPaths } from './codex-skills.ts';
import { activityDay, readOffsets, writeEvidence, type LogOffset, type SkillEvidence } from './skills-db.ts';
import type { SkillSummary } from './skill-types.ts';
import { noteRefresh, watchBackgroundRefresh } from './refresh-control.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const MAX_SYNC_BYTES = 512 * 1024 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_FILES = 200;
const PARSER_VERSION = 1;

interface LogFile { path: string; key: string; size: number; modified: number; }
type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => value && typeof value === 'object' ? value as Obj : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const turnId = (value: unknown) => /^[A-Za-z0-9_-]{1,128}$/.test(text(value)) ? text(value) : null;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const validThreadId = (value: unknown) => uuid.test(text(value)) ? text(value).toLowerCase() : null;
const filenameThread = (path: string) => validThreadId(basename(path).match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?=\.jsonl$)/i)?.[0]);
export const skillTurnGroup = (turn: string, skill: string) => digest(digest(turn) + '\0' + skill);

interface CaptureContext { thread: string | null; turn: string | null; }
export type SkillInvocationContext = { provider?: AgentProvider; threadId: string | null; turnId: string | null };

export function knownFile(path: unknown, cwd: unknown, known: ReadonlyMap<string, SkillSummary>) {
  if (!/(?:^|[\\/])SKILL\.md$/i.test(text(path))) return undefined;
  const fullPath = isAbsolute(text(path)) ? resolve(text(path))
    : isAbsolute(text(cwd)) ? resolve(text(cwd), text(path)) : '';
  return fullPath ? known.get(pathKey(fullPath)) : undefined;
}

function namesInOutput(output: unknown) {
  const names = new Set<string>();
  const frontMatter = /^---[ \t]*\r?\n([\s\S]{0,4096}?)^---[ \t]*\r?$/gm;
  for (const block of text(output).matchAll(frontMatter)) {
    const name = /^[ \t]*name:[ \t]*(['"]?)([^\r\n'"#]+)\1[ \t]*$/m.exec(block[1])?.[2].trim();
    if (name) names.add(name);
  }
  return names;
}

function powerShellStatements(script: string) {
  const statements: string[] = [];
  let hereEnd = '';
  let quote = '';
  for (const line of script.split(/\r?\n/)) {
    if (hereEnd) {
      if (line.trim() === hereEnd) hereEnd = '';
      continue;
    }
    const beganInQuote = !!quote;
    let place = 0;
    let end = line.length;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\x60' && quote !== "'") { i++; continue; }
      if (quote) {
        if (ch === quote && line[i + 1] === quote) { i++; continue; }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) { end = i; break; }
      if (ch === '@' && /['"]\s*$/.test(line.slice(i + 1))) { hereEnd = line[i + 1] + '@'; end = i; break; }
      if (ch === "'" || ch === '"') quote = ch;
      if (ch === ';') {
        if (!beganInQuote || place > 0) statements.push(line.slice(place, i));
        place = i + 1;
      }
    }
    if (!quote && (!beganInQuote || place > 0)) statements.push(line.slice(place, end));
  }
  return statements.map((value) => value.trim()).filter(Boolean);
}

// A failed batch can corroborate only its first plain read, when the output starts with that file's frontmatter.
export function confirmedPowerShellReads(command: unknown, cwd: unknown, output: unknown,
  known: ReadonlyMap<string, SkillSummary>, successful: boolean) {
  const parts = Array.isArray(command) ? command.map(text) : [text(command)];
  const arg = parts.findIndex((value) => /^(?:-command|-c)$/i.test(value));
  const script = (arg < 0 ? parts : parts.slice(arg + 1)).join('\n');
  if (!/\bGet-Content\b/i.test(script)) return [];
  const statements = powerShellStatements(script);
  if (!successful && statements.length < 2) return [];
  const outputText = text(output).replace(/^\uFEFF/, '');
  const firstHeader = /^---[ \t]*\r?\n[\s\S]{0,4096}?\r?\n---[ \t]*(?=\r?\n|$)/.exec(outputText)?.[0] ?? '';
  const matchedNames = namesInOutput(successful ? outputText : firstHeader);
  const skills = new Map<string, SkillSummary>();
  for (const value of successful ? statements : statements.slice(0, 1)) {
    const path = /^Get-Content\s+(?:(?:-LiteralPath|-Path|-Raw)\s+|-Encoding\s+[\w-]+\s+)*(?:'([^']+)'|"([^"$\x60]+)"|([^\s$();|\x60]+))(?=\s|[|;]|$)/i.exec(value);
    if (!path) continue;
    if (!successful && !/^(?:\s+(?:-Raw|-Encoding\s+[\w-]+))*\s*$/i.test(value.slice(path[0].length))) continue;
    const skill = knownFile(path[1] ?? path[2] ?? path[3], cwd, known);
    if (skill && matchedNames.has(skill.name)) skills.set(skill.id, skill);
  }
  return [...skills.values()];
}

function parseLine(line: string, context: CaptureContext) {
  if (!/"(?:session_meta|task_started|task_complete|turn_aborted|item_completed)"/.test(line)) return null;
  let record: Obj;
  try { record = object(JSON.parse(line)); } catch { return null; }
  const payload = object(record.payload);
  if (record.type === 'session_meta') {
    context.thread = validThreadId(payload.id) ?? validThreadId(payload.session_id) ?? context.thread;
    return null;
  }
  if (record.type !== 'event_msg') return null;
  if (payload.type === 'task_started') {
    context.turn = turnId(payload.turn_id);
    return null;
  }
  if (payload.type === 'task_complete' || payload.type === 'turn_aborted') {
    if (!payload.turn_id || payload.turn_id === context.turn) context.turn = null;
    return null;
  }
  return payload.type === 'item_completed' ? { record, payload, item: object(payload.item) } : null;
}

export function parseEvidenceLine(line: string, context: CaptureContext, known: ReadonlyMap<string, SkillSummary>, since: Date) {
  const matches: SkillEvidence[] = [];
  const event = parseLine(line, context);
  if (!event) return matches;
  const { record, payload, item } = event;
  const turn = turnId(payload.turn_id) ?? context.turn;
  const at = typeof payload.completed_at_ms === 'number' ? payload.completed_at_ms : Date.parse(text(record.timestamp));
  if (!turn || !Number.isSafeInteger(at) || at > 8_640_000_000_000_000 || at < since.getTime()) return matches;
  const thread = validThreadId(payload.thread_id) ?? context.thread;
  function append(skill: SkillSummary, signal: SkillEvidence['signal'], method: string) {
    const group = skillTurnGroup(turn!, skill.id);
    matches.push({
      id: signal === 'skill-file-read' ? group : digest(group + '\0' + signal),
      group, signal, method, skillId: skill.id, skillName: skill.name, at, date: activityDay(new Date(at)),
      threadId: thread, turnId: turn, outcome: null,
    });
  }
  if (item.type === 'UserMessage' && Array.isArray(item.content)) {
    for (const entry of item.content) {
      const value = object(entry);
      const skill = value.type === 'skill' ? knownFile(value.path, '', known) : undefined;
      if (skill && (!value.name || value.name === skill.name)) append(skill, 'skill-selected', 'typed-skill');
    }
  } else if (item.type === 'CommandExecution' && (item.status === 'completed' || item.status === 'failed')) {
    const successful = item.status === 'completed' && item.exit_code === 0;
    const verified = new Set<string>();
    for (const entry of successful && Array.isArray(item.parsed_cmd) ? item.parsed_cmd : []) {
      const value = object(entry);
      const skill = value.type === 'read' ? knownFile(value.path, item.cwd, known) : undefined;
      if (!skill || verified.has(skill.id)) continue;
      verified.add(skill.id);
      append(skill, 'skill-file-read', 'structured-read');
    }
    for (const skill of confirmedPowerShellReads(item.command, item.cwd, item.aggregated_output, known, successful)) {
      if (!verified.has(skill.id)) append(skill, 'skill-file-read', 'powershell-read');
    }
  }
  return matches;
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
export async function scanFile(file: LogFile, previous: LogOffset | undefined, limit: number,
  line: (input: string, turn: string | null, offset: number) => string | null) {
  const start = previous && previous.offset <= file.size ? previous.offset : 0;
  let turn = start > 0 ? previous?.turn ?? null : null;
  const end = Math.min(file.size, start + limit);
  let offset = start;
  let chunkStart = start;
  let partial: Buffer | undefined;
  let oversized = false;
  let relevantOversize = false;
  let skippedLine = false;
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
          if (!oversized) {
            const prefix = (partial ?? segment).subarray(0, 512).toString('utf8');
            // Compaction summaries and raw response items are outside the tracked event types.
            const header = /^\s*\{\s*(?:(?:"timestamp"\s*:\s*"[^"]*"|"ordinal"\s*:\s*\d+)\s*,\s*)*"type"\s*:\s*"([^"]+)"/.exec(prefix);
            relevantOversize = header?.[1] !== 'compacted' && header?.[1] !== 'response_item';
          }
          partial = undefined;
          oversized = true;
        }
        if (newline < 0) break;
        if (!oversized && partial) turn = line(partial.toString('utf8'), turn, offset);
        skippedLine ||= oversized && relevantOversize;
        offset = chunkStart + newline + 1;
        oversized = false;
        relevantOversize = false;
        partial = undefined;
        begin = newline + 1;
      }
      chunkStart += chunk.length;
    }
  }
  return { cursor: { key: file.key, offset, turn }, bytes: end - start, limited: end < file.size || skippedLine };
}

function tailDigest(path: string, offset: number) {
  if (!offset) return null;
  const start = Math.max(0, offset - 512);
  const buffer = Buffer.alloc(offset - start);
  const descriptor = openSync(path, 'r');
  try {
    const bytes = readSync(descriptor, buffer, 0, buffer.length, start);
    return bytes === buffer.length ? createHash('sha256').update(buffer).digest('hex') : null;
  } finally { closeSync(descriptor); }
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
      const saved = offsets.get(file.key);
      const previous = saved?.parserVersion === PARSER_VERSION ? saved : undefined;
      const modified = Math.trunc(file.modified);
      if (previous && previous.offset === file.size && previous.modified === modified) continue;
      const usable = previous && previous.offset <= file.size
        && (!previous.offset || previous.tail === tailDigest(file.path, previous.offset)) ? previous : undefined;
      const context: CaptureContext = { thread: usable?.thread ?? filenameThread(file.path), turn: usable?.turn ?? null };
      const result = await scanFile(file, usable, budget, (line) => {
        for (const hit of parseEvidenceLine(line, context, known, since)) {
          const existing = evidence.get(hit.id);
          if (!existing || existing.at > hit.at) evidence.set(hit.id, hit);
        }
        return null;
      });
      budget -= result.bytes;
      limited ||= result.limited;
      changes.push({ ...result.cursor, thread: context.thread, turn: context.turn, modified,
        tail: tailDigest(file.path, result.cursor.offset), parserVersion: PARSER_VERSION });
    } catch { limited = true; }
  }
  return { added: writeEvidence([...evidence.values()], changes, checked, limited, now), files: checked, limited };
}

let pending: ReturnType<typeof importActivity> | undefined;
export function syncActivity(now = new Date()) {
  pending ??= importActivity(now).then((result) => {
    noteRefresh('codex-skills', result.limited ? 'partial' : 'success');
    return result;
  }).catch((error: unknown) => {
    noteRefresh('codex-skills', 'failed');
    throw error;
  }).finally(() => { pending = undefined; });
  return pending;
}

export async function activeSkillContext(thread?: string | null): Promise<SkillInvocationContext> {
  const codexThread = thread !== undefined ? validThreadId(thread) : validThreadId(process.env.CODEX_THREAD_ID);
  if (codexThread) {
    const { files } = logsSince(new Date(Date.now() - 7 * 86400_000));
    const file = files.find((candidate) => filenameThread(candidate.path) === codexThread);
    if (!file) return { provider: 'codex', threadId: codexThread, turnId: null };
    const context: CaptureContext = { thread: codexThread, turn: null };
    try {
      // The current turn normally appears near the end of the rollout. The bounded tail leaves older prompts untouched.
      const offset = Math.max(0, file.size - 64 * 1024 * 1024);
      await scanFile(file, { key: file.key, offset, turn: null }, file.size, (line) => {
        parseLine(line, context);
        return null;
      });
    } catch {
      return { provider: 'codex', threadId: codexThread, turnId: null };
    }
    return { provider: 'codex', threadId: codexThread, turnId: context.turn };
  }
  const antigravityConversation = thread === undefined ? validThreadId(process.env.ANTIGRAVITY_CONVERSATION_ID) : null;
  if (!antigravityConversation) return { threadId: null, turnId: null };
  const transcript = antigravityTranscriptFor(antigravityConversation);
  if (!transcript) return { provider: 'antigravity', threadId: antigravityConversation, turnId: null };
  let latestTurn: string | null = null;
  try {
    const offset = Math.max(0, transcript.size - 64 * 1024 * 1024);
    await scanFile(transcript, { key: transcript.key, offset, turn: null }, transcript.size, (line) => {
      if (!/"USER_INPUT"/.test(line)) return null;
      try {
        const step = object(JSON.parse(line));
        if (step.type === 'USER_INPUT' && step.source !== 'SYSTEM' && typeof step.step_index === 'number') {
          latestTurn = antigravityTurnId(antigravityConversation, step.step_index);
        }
      } catch { /* Ignore partial or malformed lines. */ }
      return null;
    });
  } catch {
    return { provider: 'antigravity', threadId: antigravityConversation, turnId: null };
  }
  return { provider: 'antigravity', threadId: antigravityConversation, turnId: latestTurn };
}

export function startSkillCollector(options: { keepAlive?: boolean; onError?: () => void; onSync?: () => void } = {}) {
  return watchBackgroundRefresh('codex-skills', () => syncActivity().then(() => options.onSync?.()), options);
}
