import { basename } from 'node:path';
import { addCalendarDays, midnight, portalDay, type Dates } from '../data/dispatch.ts';
import type { ConversationQAPage } from '../data/dispatch-directions.ts';
import { logsSince, scanFile, validThreadId } from './codex-activity.ts';
import { conversationTurns, DispatchInputError } from './dispatch-db.ts';

const pageSize = 5;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};

export function recordedMessage(value: unknown) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map(object).filter((item) => item.type === 'text' || item.type === 'input_text' || item.type === 'output_text')
    .map((item) => typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n');
}

export function displayExcerpt(value: string) {
  const clean = value.replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g, '[redacted key]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{14,}|gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, '[redacted credential]')
    .replace(/((?:api[_ -]?key|x-token|x-secret|access[_ -]?token)\b\s*[;,；，]\s*value\s*[:：]\s*)[^\s"'`,;；}\]]+/gi, '$1[redacted]')
    .replace(/((?:api[_ -]?key|x-token|x-secret|access[_ -]?token|password|authorization)\b[^\S\r\n"']*["']?\s*[:：=]\s*["']?(?:Bearer\s+)?(?:value\s*[:：]\s*)?)[^\s"'`,;；}\]]+/gi, '$1[redacted]')
    .replace(/[\x00-\x08\x0b-\x1f]/g, '').trim();
  return clean.length > 4800 ? clean.slice(0, 4800) + '\n…' : clean || null;
}

export async function readConversationQA(value: unknown, dates: Dates, from: unknown, turnId?: string): Promise<ConversationQAPage> {
  const id = validThreadId(value);
  const offset = Number(from ?? 0);
  if (!id || !Number.isSafeInteger(offset) || offset < 0) throw new DispatchInputError('Choose a conversation and a valid Q&A page.');
  const rows = conversationTurns(id, dates, offset, pageSize + 1, turnId);
  const page = rows.slice(0, pageSize);
  const next = rows.length > pageSize ? offset + pageSize : null;
  if (!page.length) return { items: [], next };
  const first = portalDay(new Date(Math.min(...page.map(({ at }) => at))));
  const logName = new RegExp(`-${id}(?:_[a-f0-9-]+)?\\.jsonl$`, 'i');
  const file = logsSince(new Date(midnight(addCalendarDays(first, -1)))).files
    .find((candidate) => logName.test(basename(candidate.path)));
  const wanted = new Map(page.map(({ id }) => [id, { question: '', answer: '' }]));
  let current = '';
  if (file) await scanFile(file, undefined, 768 * 1024 * 1024, (line) => {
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
  return { items: page.map(({ id, at }) => {
    const item = wanted.get(id)!;
    return { id, at, question: displayExcerpt(item.question), answer: displayExcerpt(item.answer) };
  }), next };
}
