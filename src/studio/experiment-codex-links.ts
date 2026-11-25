import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { AgentProvider } from '../data/agents.ts';
import type { ExperimentCodexReference } from '../data/experiment-console.ts';
import { experimentRecordRange, type ExperimentRecord } from '../data/experiment-groups.ts';
import {
  antigravityTranscriptsSince, antigravityTurnId, extractAntigravityUserText, parseAntigravityCompletedAt,
  readAntigravityIndex, stripAntigravityCommandHeader, type AntigravityTranscriptFile,
} from './antigravity-index.ts';
import { logsSince, scanFile, validThreadId } from './codex-activity.ts';
import { readTaskIndex, safeThreadTitle } from './codex-index.ts';
import { codexExperimentConversations } from './dispatch-db.ts';
import { displayExcerpt, recordedMessage } from './dispatch-qa.ts';
import { readRefreshSnapshot, storeRefreshSnapshot } from './refresh-control.ts';

const service = 'experiment-servers';
const resource = 'codex-references-v2';
const day = 86_400_000;
const nearby = 5 * 60_000;
const object = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
type Source = { key: string; id: string; start: number; end: number };
type Candidate = Omit<ExperimentCodexReference, 'title'> & { distance: number };
type Scan = { signature: string; matches: Record<string, Candidate> };
type Cache = { files: Record<string, Scan>; references: Record<string, ExperimentCodexReference> };

function excerpt(value: unknown, limit: number) {
  const text = recordedMessage(value).trim();
  if (!text || /^<|^\[\{"questionItemId"|^Another language model started/i.test(text)) return '';
  return (displayExcerpt(text)?.replace(/(?:密码|口令)\s*[:：=为]\s*\S+/g, '密码：[已隐藏]') ?? '').slice(0, limit);
}

function best(next: Candidate, previous?: Candidate) {
  return !previous || (next.method !== previous.method ? next.method === 'receipt' : next.distance < previous.distance);
}

async function scanCodex(log: ReturnType<typeof logsSince>['files'][number], sources: Source[]) {
  const filename = basename(log.path);
  const byId = new Map<string, Source[]>();
  for (const source of sources) byId.set(source.id, [...(byId.get(source.id) ?? []), source]);
  const pattern = new RegExp('(?<![\\w.-])(?:' + [...byId.keys()].map(escape).join('|') + ')(?![\\w.\\-])', 'g');
  let conversation = validThreadId(filename.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i)?.[0]);
  const turns = new Map<string, { question: string; answer: string; at: number }>();
  const matches: Record<string, Candidate> = {};
  await scanFile(log, undefined, 512 * 1024 * 1024, (line, current) => {
    if (!/"(?:session_meta|task_started|turn_context|user_message|UserMessage|task_complete|CommandExecution)"/.test(line)) return current;
    let event: Record<string, unknown>;
    try { event = object(JSON.parse(line)); } catch { return current; }
    const data = object(event.payload);
    if (event.type === 'session_meta') conversation = validThreadId(data.id) ?? conversation;
    const at = Date.parse(String(event.timestamp ?? ''));
    const turn = validThreadId(data.turn_id) ?? current;
    if (event.type === 'turn_context' || data.type === 'task_started') {
      if (turn && !turns.has(turn)) turns.set(turn, { question: '', answer: '', at });
      return turn;
    }
    if (!turn || !conversation || event.type !== 'event_msg') return current;
    const item = object(data.item);
    const info = turns.get(turn);
    if (info && !info.question && (data.type === 'user_message' || data.type === 'item_completed' && item.type === 'UserMessage')) {
      info.question = excerpt(data.message ?? item.content, 220);
    }
    if (info && data.type === 'task_complete') info.answer = excerpt(data.last_agent_message, 600);
    if (data.type !== 'item_completed' || item.type !== 'CommandExecution' || item.exit_code !== 0
      || typeof item.aggregated_output !== 'string' || !Number.isFinite(at)) return current;
    for (const match of item.aggregated_output.matchAll(pattern)) {
      for (const source of byId.get(match[0]) ?? []) {
        if (at < source.start - nearby || at > source.end + 14 * day) continue;
        const context = item.aggregated_output.slice(Math.max(0, match.index - 130), match.index + match[0].length + 65);
        const receipt = Math.abs(at - source.start) <= nearby && /\b(?:registered|submitted|enqueued)\b|已登记|已派发/i.test(context);
        const candidate: Candidate = { conversationId: conversation, provider: 'codex', turnId: turn, at, question: '', answer: '',
          method: receipt ? 'receipt' : 'reference', distance: Math.abs(at - source.start) };
        if (best(candidate, matches[source.key])) matches[source.key] = candidate;
      }
    }
    return current;
  });
  for (const candidate of Object.values(matches)) {
    const turn = turns.get(candidate.turnId);
    if (turn) {
      candidate.question = turn.question;
      candidate.answer = turn.answer;
      if (Number.isFinite(turn.at)) candidate.at = turn.at;
    }
  }
  return matches;
}

async function scanAntigravity(log: AntigravityTranscriptFile, sources: Source[]) {
  const byId = new Map<string, Source[]>();
  for (const source of sources) byId.set(source.id, [...(byId.get(source.id) ?? []), source]);
  const pattern = new RegExp('(?<![\\w.-])(?:' + [...byId.keys()].map(escape).join('|') + ')(?![\\w.\\-])', 'g');
  const conversation = log.conversationId;
  const turns = new Map<string, { question: string; answer: string; at: number }>();
  const matches: Record<string, Candidate> = {};
  let pendingTools: string[] = [];
  await scanFile(log, undefined, 512 * 1024 * 1024, (line, current) => {
    if (!/"(?:USER_INPUT|PLANNER_RESPONSE|GENERIC)"/.test(line)) return current;
    let step: Record<string, unknown>;
    try { step = object(JSON.parse(line)); } catch { return current; }
    const type = typeof step.type === 'string' ? step.type : '';
    const at = Date.parse(String(step.created_at ?? ''));
    if (type === 'USER_INPUT' && step.source !== 'SYSTEM') {
      const idx = typeof step.step_index === 'number' && Number.isSafeInteger(step.step_index) ? step.step_index : 0;
      const turn = antigravityTurnId(conversation, idx);
      const question = typeof step.content === 'string' ? excerpt(extractAntigravityUserText(step.content), 220) : '';
      turns.set(turn, { question, answer: '', at });
      pendingTools = [];
      return turn;
    }
    if (type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      pendingTools = calls.map((entry) => String(object(entry).name ?? ''));
      if (current && !calls.length && typeof step.content === 'string' && step.content.trim()) {
        const info = turns.get(current);
        if (info) info.answer = excerpt(step.content, 600);
      }
      return current;
    }
    if (type === 'GENERIC' && pendingTools.length) {
      const tool = pendingTools.shift();
      if (!current || tool !== 'run_command' || step.status !== 'DONE' || typeof step.content !== 'string') return current;
      if (/Command exited with code [1-9]\d*/.test(step.content.slice(0, 420))) return current;
      const output = stripAntigravityCommandHeader(step.content);
      const completedAt = parseAntigravityCompletedAt(step.content) || at;
      if (!Number.isFinite(completedAt)) return current;
      for (const match of output.matchAll(pattern)) {
        for (const source of byId.get(match[0]) ?? []) {
          if (completedAt < source.start - nearby || completedAt > source.end + 14 * day) continue;
          const context = output.slice(Math.max(0, match.index - 130), match.index + match[0].length + 65);
          const receipt = Math.abs(completedAt - source.start) <= nearby && /\b(?:registered|submitted|enqueued)\b|已登记|已派发/i.test(context);
          const candidate: Candidate = { conversationId: conversation, provider: 'antigravity', turnId: current, at: completedAt, question: '', answer: '',
            method: receipt ? 'receipt' : 'reference', distance: Math.abs(completedAt - source.start) };
          if (best(candidate, matches[source.key])) matches[source.key] = candidate;
        }
      }
    }
    return current;
  });
  for (const candidate of Object.values(matches)) {
    const turn = turns.get(candidate.turnId);
    if (turn) {
      candidate.question = turn.question;
      candidate.answer = turn.answer;
      if (Number.isFinite(turn.at)) candidate.at = turn.at;
    }
  }
  return matches;
}

let lastKey = '', checkedAt = 0;
let inFlight: Promise<Record<string, ExperimentCodexReference>> | undefined;

export async function experimentCodexReferences(records: ExperimentRecord[]) {
  const sources = [...new Map(records.flatMap((record) => {
    const { start, end } = experimentRecordRange(record);
    if (start === null || end === null) return [];
    const id = record.kind === 'request' ? record.request.spec.id : record.job.id;
    return [[record.key, { key: record.key, id, start, end }] as const];
  })).values()];
  if (!sources.length) return {};
  const cached = readRefreshSnapshot<Cache>(service, resource);
  const signature = JSON.stringify(sources);
  if (inFlight) return inFlight;
  if (signature === lastKey && Date.now() - checkedAt < 60_000) return cached?.references ?? {};
  lastKey = signature;
  checkedAt = Date.now();
  inFlight = (async () => {
    const earliest = Math.min(...sources.map(({ start }) => start));
    const files: Record<string, Scan> = {};
    const found: Record<string, Candidate> = {};
    for (const file of logsSince(new Date(earliest - nearby)).files) {
      const opened = Date.parse((basename(file.path).match(/^rollout-(\d{4}-\d\d-\d\d)/)?.[1] ?? '') + 'T00:00:00Z') - day;
      const possible = sources.filter(({ start, end }) => file.modified >= start - nearby && (!Number.isFinite(opened) || opened <= end + 14 * day));
      if (!possible.length) continue;
      const key = createHash('sha256').update(JSON.stringify([file.size, file.modified, possible])).digest('hex');
      const saved = cached?.files[file.key];
      if (saved?.signature === key) files[file.key] = saved;
      else {
        try { files[file.key] = { signature: key, matches: await scanCodex(file, possible) }; }
        catch { if (saved) files[file.key] = saved; }
      }
      for (const [id, match] of Object.entries(files[file.key]?.matches ?? {})) if (best(match, found[id])) found[id] = match;
    }
    for (const file of antigravityTranscriptsSince(new Date(earliest - nearby)).files) {
      const possible = sources.filter(({ start }) => file.modified >= start - nearby);
      if (!possible.length) continue;
      const key = createHash('sha256').update(JSON.stringify(['antigravity', file.size, file.modified, possible])).digest('hex');
      const saved = cached?.files[file.key];
      if (saved?.signature === key) files[file.key] = saved;
      else {
        try { files[file.key] = { signature: key, matches: await scanAntigravity(file, possible) }; }
        catch { if (saved) files[file.key] = saved; }
      }
      for (const [id, match] of Object.entries(files[file.key]?.matches ?? {})) if (best(match, found[id])) found[id] = match;
    }
    const ids = [...new Set(Object.values(found).map(({ conversationId }) => conversationId))];
    const savedConversations = new Map(codexExperimentConversations(ids).map((item) => [item.id, item]));
    const needCodexTitles = ids.some((id) => !savedConversations.has(id));
    const codexTitles = needCodexTitles ? readTaskIndex().titles : null;
    const antigravityTitles = needCodexTitles ? readAntigravityIndex().titles : null;
    const references = Object.fromEntries(Object.entries(found).map(([id, { distance: _, ...candidate }]) => {
      const provider: AgentProvider = candidate.provider ?? savedConversations.get(candidate.conversationId)?.provider ?? 'codex';
      const rawTitle = savedConversations.get(candidate.conversationId)?.title
        ?? (provider === 'antigravity' ? antigravityTitles?.get(candidate.conversationId)?.title : codexTitles?.get(candidate.conversationId)?.title)
        ?? '';
      return [id, {
        ...candidate,
        provider,
        title: safeThreadTitle(rawTitle) || (provider === 'antigravity' ? 'Antigravity 会话' : 'Codex 会话'),
      }];
    }));
    storeRefreshSnapshot(service, resource, { files, references });
    return references;
  })().catch(() => cached?.references ?? {}).finally(() => { inFlight = undefined; });
  return inFlight;
}
