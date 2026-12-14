import { lstatSync } from 'node:fs';
import { basename } from 'node:path';
import { addCalendarDays, midnight, portalDay, type Dates } from '../data/dispatch.ts';
import type { ConversationQAPage } from '../data/dispatch-directions.ts';
import { antigravityTranscriptFor, antigravityTurnId, extractAntigravityUserText } from './antigravity-index.ts';
import { logsSince, scanFile, validThreadId } from './codex-activity.ts';
import { conversationTurns, DispatchInputError, taskProvider } from './dispatch-db.ts';

const pageSize = 5;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};

export function recordedMessage(value: unknown) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map(object).filter((item) => item.type === 'text' || item.type === 'input_text' || item.type === 'output_text')
    .map((item) => typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n');
}

export function redactMessage(value: string) {
  return value.replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g, '[redacted key]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{14,}|gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, '[redacted credential]')
    .replace(/((?:api[_ -]?key|x-token|x-secret|access[_ -]?token)\b\s*[;,；，]\s*value\s*[:：]\s*)[^\s"'`,;；}\]]+/gi, '$1[redacted]')
    .replace(/((?:api[_ -]?key|x-token|x-secret|access[_ -]?token|password|authorization)\b[^\S\r\n"']*["']?\s*[:：=]\s*["']?(?:Bearer\s+)?(?:value\s*[:：]\s*)?)[^\s"'`,;；}\]]+/gi, '$1[redacted]')
    .replace(/[\x00-\x08\x0b-\x1f]/g, '').trim();
}

export function displayExcerpt(value: string) {
  const clean = redactMessage(value);
  return clean.length > 4800 ? clean.slice(0, 4800) + '\n…' : clean || null;
}

async function readAntigravityQA(id: string, wanted: Map<string, { question: string; answer: string }>) {
  const transcript = antigravityTranscriptFor(id);
  if (!transcript) return false;
  let source = transcript;
  try {
    const fullStat = lstatSync(transcript.fullPath);
    if (fullStat.isFile() && !fullStat.isSymbolicLink() && fullStat.size > 0) {
      source = { ...transcript, path: transcript.fullPath, size: fullStat.size, modified: fullStat.mtimeMs };
    }
  } catch {
    // Compact transcript.jsonl is used when transcript_full.jsonl is unavailable.
  }
  let current = '';
  await scanFile(source, undefined, 768 * 1024 * 1024, (line) => {
    if (!/"(?:USER_INPUT|PLANNER_RESPONSE)"/.test(line)) return null;
    let step: Record<string, unknown>;
    try { step = object(JSON.parse(line)); } catch { return null; }
    if (step.type === 'USER_INPUT' && step.source !== 'SYSTEM') {
      const idx = typeof step.step_index === 'number' && Number.isSafeInteger(step.step_index) ? step.step_index : 0;
      current = antigravityTurnId(id, idx);
      const target = wanted.get(current);
      if (target && !target.question && typeof step.content === 'string') {
        target.question = extractAntigravityUserText(step.content);
      }
      return null;
    }
    if (step.type === 'PLANNER_RESPONSE' && current) {
      const target = wanted.get(current);
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      if (target && !calls.length && typeof step.content === 'string' && step.content.trim()) {
        target.answer = step.content.trim();
      }
    }
    return null;
  }).catch(() => undefined);
  return true;
}

export async function readConversationQA(value: unknown, dates: Dates, from: unknown, turnId?: string): Promise<ConversationQAPage> {
  const id = validThreadId(value);
  const offset = Number(from ?? 0);
  if (!id || !Number.isSafeInteger(offset) || offset < 0) throw new DispatchInputError('Choose a conversation and a valid Q&A page.');
  const rows = conversationTurns(id, dates, offset, pageSize + 1, turnId);
  const page = rows.slice(0, pageSize);
  const next = rows.length > pageSize ? offset + pageSize : null;
  if (!page.length) return { items: [], next };
  const wanted = new Map(page.map(({ id }) => [id, { question: '', answer: '' }]));
  const provider = taskProvider(id);
  const readFromAntigravity = provider === 'antigravity' ? await readAntigravityQA(id, wanted) : false;
  if (!readFromAntigravity) {
    const first = portalDay(new Date(Math.min(...page.map(({ at }) => at))));
    const logName = new RegExp(`-${id}(?:_[a-f0-9-]+)?\\.jsonl$`, 'i');
    const file = logsSince(new Date(midnight(addCalendarDays(first, -1)))).files
      .find((candidate) => logName.test(basename(candidate.path)));
    if (file) {
      let current = '';
      await scanFile(file, undefined, 768 * 1024 * 1024, (line) => {
        if (!/"(?:task_started|task_complete|turn_aborted|turn_context|user_message|UserMessage|AgentMessage)"/.test(line)) return null;
        let event: Record<string, unknown>;
        try { event = object(JSON.parse(line)); } catch { return null; }
        const data = object(event.payload);
        const turn = typeof data.turn_id === 'string' ? data.turn_id : current;
        if (event.type === 'turn_context' || event.type === 'event_msg' && data.type === 'task_started') current = turn;
        if (event.type !== 'event_msg') return null;
        const item = object(data.item);
        const target = wanted.get(turn);
        if (target) {
          if (data.type === 'user_message' && !target.question) target.question = recordedMessage(data.message);
          if (data.type === 'item_completed' && item.type === 'UserMessage' && !target.question) target.question = recordedMessage(item.content);
          if (data.type === 'item_completed' && item.type === 'AgentMessage' && ['final_answer', 'finalAnswer'].includes(String(item.phase))) {
            target.answer = recordedMessage(item.content) || target.answer;
          }
          if (data.type === 'task_complete' && !target.answer) target.answer = recordedMessage(data.last_agent_message);
        }
        if ((data.type === 'task_complete' || data.type === 'turn_aborted') && turn === current) current = '';
        return null;
      }).catch(() => undefined);
    } else if (provider !== 'codex') {
      await readAntigravityQA(id, wanted);
    }
  }
  return { items: page.map(({ id, at }) => {
    const item = wanted.get(id)!;
    return { id, at, question: displayExcerpt(item.question), answer: displayExcerpt(item.answer) };
  }), next };
}
