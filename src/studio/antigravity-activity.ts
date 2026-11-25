import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readSync } from 'node:fs';
import {
  antigravityTranscriptsSince, antigravityTurnId, parseAntigravityCompletedAt, readAntigravityIndex,
  stripAntigravityCommandHeader, unwrapAntigravityToolArg, type AntigravityTranscriptFile,
} from './antigravity-index.ts';
import { confirmedPowerShellReads, knownFile, skillTurnGroup } from './codex-activity.ts';
import { trackedSkillPaths } from './codex-skills.ts';
import { noteRefresh, watchBackgroundRefresh } from './refresh-control.ts';
import { activityDay, ANTIGRAVITY_PROVIDER, readOffsets, writeEvidence, type LogOffset, type SkillEvidence } from './skills-db.ts';
import type { SkillSummary } from './skill-types.ts';

const MAX_SYNC_BYTES = 512 * 1024 * 1024;
const MAX_LINE_BYTES = 2 * 1024 * 1024;
const PARSER_VERSION = 1;

type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => value && typeof value === 'object' ? value as Obj : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';

interface PendingCall {
  name: string;
  args: Obj;
  at: number;
  turn: string;
}

interface TranscriptScanState {
  conversationId: string;
  cwd: string;
  turn: string | null;
  pending: PendingCall[];
  plannerStartOffset: number;
}

function stepTimestamp(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value >= 1e12 ? value : value * 1000;
  if (typeof value !== 'string') return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function readSucceeded(status: string, content: string) {
  if (status && status !== 'DONE') return false;
  if (/\bShowing (?:lines|bytes) \d+/i.test(content)) return true;
  const head = stripAntigravityCommandHeader(content).slice(0, 300);
  if (!head.trim()) return false;
  return !/^(?:Error:|Failed to read|File not found|ENOENT|Permission denied|Path does not exist)/i.test(head.trim());
}

export function parseAntigravityEvidenceLine(
  line: string,
  lineStartOffset: number,
  state: TranscriptScanState,
  known: ReadonlyMap<string, SkillSummary>,
  since: Date,
) {
  const matches: SkillEvidence[] = [];
  if (!/"(?:USER_INPUT|PLANNER_RESPONSE|GENERIC)"/.test(line)) return matches;
  let step: Obj;
  try { step = object(JSON.parse(line)); } catch { return matches; }
  const type = text(step.type);
  const at = stepTimestamp(step.created_at);

  if (type === 'USER_INPUT' && text(step.source) !== 'SYSTEM') {
    const idx = typeof step.step_index === 'number' && Number.isSafeInteger(step.step_index) ? step.step_index : 0;
    state.turn = antigravityTurnId(state.conversationId, idx);
    state.pending = [];
    return matches;
  }

  if (type === 'PLANNER_RESPONSE') {
    state.pending = [];
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    if (calls.length) {
      const turn = state.turn ?? antigravityTurnId(state.conversationId, 0);
      state.turn = turn;
      state.plannerStartOffset = lineStartOffset;
      for (const raw of calls) {
        const call = object(raw);
        state.pending.push({ name: text(call.name), args: object(call.args), at, turn });
      }
    }
    return matches;
  }

  if (type === 'GENERIC' && state.pending.length) {
    const call = state.pending.shift()!;
    const content = text(step.content);
    const status = text(step.status);
    const completedAt = parseAntigravityCompletedAt(content) || at || call.at;
    if (!Number.isSafeInteger(completedAt) || completedAt <= 0 || completedAt > 8_640_000_000_000_000 || completedAt < since.getTime()) {
      return matches;
    }

    function append(skill: SkillSummary, method: string) {
      const group = skillTurnGroup(call.turn, skill.id);
      matches.push({
        id: group,
        group,
        signal: 'skill-file-read',
        method,
        skillId: skill.id,
        skillName: skill.name,
        at: completedAt,
        date: activityDay(new Date(completedAt)),
        threadId: state.conversationId,
        turnId: call.turn,
        outcome: null,
      });
    }

    if (call.name === 'read_file' || call.name === 'view_file') {
      const target = unwrapAntigravityToolArg(call.args.Path ?? call.args.AbsolutePath ?? call.args.path);
      const skill = knownFile(target, state.cwd, known);
      if (skill && readSucceeded(status, content)) append(skill, 'antigravity-read-file');
    } else if (call.name === 'run_command') {
      const command = unwrapAntigravityToolArg(call.args.CommandLine ?? call.args.command);
      if (command && !/Tool is running as a background task/i.test(content.slice(0, 260))) {
        const successful = status === 'DONE' && !/Command exited with code [1-9]\d*/.test(content.slice(0, 420));
        const output = stripAntigravityCommandHeader(content);
        for (const skill of confirmedPowerShellReads(command, state.cwd, output, known, successful)) {
          append(skill, 'antigravity-powershell-read');
        }
      }
    }
  }
  return matches;
}

async function scanTranscriptBytes(
  file: AntigravityTranscriptFile,
  startOffset: number,
  limit: number,
  onLine: (line: string, lineStart: number, lineEnd: number) => void,
) {
  const start = startOffset <= file.size ? startOffset : 0;
  const end = Math.min(file.size, start + limit);
  let offset = start;
  let chunkStart = start;
  let lineStart = start;
  let partial: Buffer | undefined;
  let oversized = false;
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
          partial = undefined;
          oversized = true;
        }
        if (newline < 0) break;
        const lineEnd = chunkStart + newline + 1;
        if (!oversized && partial) onLine(partial.toString('utf8'), lineStart, lineEnd);
        skippedLine ||= oversized;
        offset = lineEnd;
        lineStart = lineEnd;
        oversized = false;
        partial = undefined;
        begin = newline + 1;
      }
      chunkStart += chunk.length;
    }
  }
  return { offset, bytes: end - start, limited: end < file.size || skippedLine };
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

async function importAntigravityActivity(now: Date) {
  const since = new Date(now);
  since.setDate(since.getDate() - 29);
  since.setHours(0, 0, 0, 0);
  const known = trackedSkillPaths();
  const { files, limited: excluded } = antigravityTranscriptsSince(since);
  const { titles } = readAntigravityIndex();
  const offsets = readOffsets(ANTIGRAVITY_PROVIDER);
  const changes: LogOffset[] = [];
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
      const state: TranscriptScanState = {
        conversationId: file.conversationId,
        cwd: titles.get(file.conversationId)?.cwd ?? '',
        turn: usable?.turn ?? null,
        pending: [],
        plannerStartOffset: usable?.offset ?? 0,
      };
      const result = await scanTranscriptBytes(file, usable?.offset ?? 0, budget, (line, lineStart) => {
        for (const hit of parseAntigravityEvidenceLine(line, lineStart, state, known, since)) {
          const existing = evidence.get(hit.id);
          if (!existing || existing.at > hit.at) evidence.set(hit.id, hit);
        }
      });
      budget -= result.bytes;
      limited ||= result.limited;
      // Hold cursor before an unmatched PLANNER_RESPONSE so trailing GENERIC tool results pair cleanly on the next scan.
      const committedOffset = state.pending.length ? state.plannerStartOffset : result.offset;
      changes.push({
        key: file.key,
        offset: committedOffset,
        thread: file.conversationId,
        turn: state.turn,
        modified,
        tail: tailDigest(file.path, committedOffset),
        parserVersion: PARSER_VERSION,
      });
    } catch {
      limited = true;
    }
  }
  return {
    added: writeEvidence([...evidence.values()], changes, checked, limited, now, ANTIGRAVITY_PROVIDER),
    files: checked,
    limited,
  };
}

let pending: ReturnType<typeof importAntigravityActivity> | undefined;
export function syncAntigravitySkillActivity(now = new Date()) {
  pending ??= importAntigravityActivity(now).then((result) => {
    noteRefresh('antigravity-skills', result.limited ? 'partial' : 'success');
    return result;
  }).catch((error: unknown) => {
    noteRefresh('antigravity-skills', 'failed');
    throw error;
  }).finally(() => { pending = undefined; });
  return pending;
}

export function startAntigravitySkillCollector(options: { keepAlive?: boolean; onError?: () => void; onSync?: () => void } = {}) {
  return watchBackgroundRefresh('antigravity-skills', () => syncAntigravitySkillActivity().then(() => options.onSync?.()), options);
}
