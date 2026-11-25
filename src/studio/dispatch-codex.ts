import { basename } from 'node:path';
import { readTaskIndex, safeThreadTitle } from './codex-index.ts';
import { logsSince, scanFile } from './codex-activity.ts';
import { storeCodex, type TurnMetric } from './dispatch-db.ts';
import { dayMilliseconds, midnight, type Dates, type TaskCategory } from '../data/dispatch.ts';
import { readCurrentPeriod } from './dispatch-periods.ts';
import { noteRefresh, refreshControl } from './refresh-control.ts';

type Obj = Record<string, unknown>;
interface Turn {
  id: string;
  started: number;
  ended: number;
  usageAt: number;
  observed: number;
  asked: boolean;
  answered: boolean;
  completed: boolean;
  modernTotal: number;
  hasModern: boolean;
  responseTokens: Map<string, number>;
  fallbackTokens: number;
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const recordTypes = /"(?:session_meta|turn_context|task_started|task_complete|turn_aborted|item_completed|user_message|token_usage_record|token_count)"/;
const turnEvents = new Set(['task_started', 'task_complete', 'turn_aborted', 'item_completed', 'user_message', 'token_usage_record', 'token_count']);
const exampleGroups: Record<string, { title: string; category: TaskCategory }> = {
  '01a1eb6e-4e8f-7d02-a459-636f8ddcd015': { title: '个人主页 + mini 游戏问题集平台', category: 'minigame' },
  '01a1e774-f12a-74b2-964a-714f27639f21': { title: '白夜城个人主页', category: 'misc' },
};
const obj = (value: unknown): Obj => value && typeof value === 'object' ? value as Obj : {};
const idOf = (value: unknown) => typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : '';
const amount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
function timestamp(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value >= 1e12 ? value : value * 1000;
  if (typeof value !== 'string') return 0;
  const date = Date.parse(value);
  return Number.isFinite(date) ? date : 0;
}

export function rolloutParser(fallback: string) {
  let threadId = idOf(fallback), current = '', previousTokens = 0;
  const turns = new Map<string, Turn>();
  function turn(id: string) {
    let item = turns.get(id);
    if (!item) {
      item = {
        id, started: 0, ended: 0, usageAt: 0, observed: 0, asked: false, answered: false, completed: false,
        modernTotal: 0, hasModern: false, responseTokens: new Map(), fallbackTokens: 0,
      };
      turns.set(id, item);
    }
    return item;
  }
  function line(input: string) {
    if (!recordTypes.test(input)) return;
    let event: Obj;
    try { event = obj(JSON.parse(input)); } catch { return; }
    const data = obj(event.payload);
    const at = timestamp(event.timestamp);
    if (event.type === 'session_meta') {
      threadId = idOf(data.id) || idOf(data.session_id) || threadId;
      return;
    }
    if (event.type === 'turn_context') {
      current = idOf(data.turn_id) || current;
      return;
    }
    const kind = event.type === 'token_usage_record' ? 'token_usage_record' : event.type === 'event_msg' ? data.type : '';
    if (typeof kind !== 'string' || !turnEvents.has(kind)) return;
    if (kind === 'task_started') {
      current = idOf(data.turn_id) || current;
      if (current) {
        const item = turn(current);
        item.started = timestamp(data.started_at) || at;
        item.observed = Math.max(item.observed, at);
      }
      return;
    }
    const tid = idOf(data.turn_id) || current;
    const item = tid ? turn(tid) : null;
    if (item) item.observed = Math.max(item.observed, at);
    if (kind === 'token_count') {
      const info = obj(data.info);
      if (!Object.hasOwn(info, 'total_token_usage')) return;
      const total = amount(obj(info.total_token_usage).total_tokens);
      const last = amount(obj(info.last_token_usage).total_tokens);
      const delta = previousTokens && total >= previousTokens ? total - previousTokens : last;
      previousTokens = total;
      if (item && delta) {
        item.fallbackTokens += delta;
        item.usageAt = Math.max(item.usageAt, at);
      }
      return;
    }
    if (!item) return;
    if (kind === 'token_usage_record') {
      const cumulative = obj(data.turn_token_usage).total_tokens;
      const response = obj(data.usage).total_tokens;
      item.usageAt = Math.max(item.usageAt, at);
      if (typeof cumulative === 'number') {
        item.hasModern = true;
        item.modernTotal = Math.max(item.modernTotal, amount(cumulative));
      }
      if (typeof data.response_id === 'string' && amount(response)) item.responseTokens.set(data.response_id, amount(response));
    } else if (kind === 'user_message') {
      item.asked = true;
    } else if (kind === 'item_completed') {
      const completed = obj(data.item);
      if (completed.type === 'UserMessage') item.asked = true;
      if (completed.type === 'AgentMessage' && ['final_answer', 'finalAnswer'].includes(String(completed.phase))) item.answered = true;
    } else if (kind === 'task_complete' || kind === 'turn_aborted') {
      item.completed = kind === 'task_complete';
      item.ended = timestamp(data.completed_at) || at;
      const duration = amount(data.duration_ms);
      const start = timestamp(data.started_at) || item.started;
      item.started = duration && item.ended > duration ? item.ended - duration : start;
      if (typeof data.last_agent_message === 'string' && data.last_agent_message.trim()) item.answered = true;
      if (current === tid) current = '';
    }
  }
  return {
    line,
    finish: () => ({
      threadId,
      turns: [...turns.values()].map((item) => ({
        turnId: item.id, started: item.started, ended: item.ended, usageAt: item.usageAt,
        lastActive: Math.max(item.started, item.ended, item.usageAt, item.observed),
        exchange: item.completed && item.asked && item.answered,
        tokens: item.hasModern ? item.modernTotal
          : item.responseTokens.size ? [...item.responseTokens.values()].reduce((sum, next) => sum + next, 0) : item.fallbackTokens,
      })),
    }),
  };
}

function parentTask(id: string, parents: Map<string, string>) {
  const seen = new Set<string>();
  let current = id;
  while (parents.has(current) && !seen.has(current)) {
    seen.add(current);
    current = parents.get(current)!;
  }
  return current;
}

export function taskMetadata(id: string, source?: { title: string; cwd: string }, providerLabel = 'Codex'): { title: string; category: TaskCategory } {
  if (exampleGroups[id]) return exampleGroups[id];
  const title = safeThreadTitle(source?.title ?? '') || (providerLabel + ' task ' + id.slice(-6));
  const clue = title + ' ' + (source?.cwd ?? '');
  const category = /副业|side[\s_-]*projects?|mini[\s_-]*game|mini\s*游戏|小游戏|问题集平台/i.test(clue) ? 'minigame'
    : /课题|科研|论文|消融|文献|manuscript|paper\b|ablation|research/i.test(clue) ? 'research' : 'misc';
  return { title, category };
}

interface ScanCoverage { size: number; modified: number; from: number; until: number; partial: boolean; }
interface ScanResult { files: number; turns: number; partial: boolean; }
const coveredFiles = new Map<string, ScanCoverage>();
const checkedRanges = new Map<string, { at: number; result: ScanResult }>();
let inFlight: { key: string; operation: Promise<ScanResult> } | null = null;

export async function syncDispatchCodex(dates: Dates, automatic = false): Promise<ScanResult> {
  const policy = automatic ? refreshControl('codex-sessions') : null;
  if (policy && !policy.enabled) return { files: 0, turns: 0, partial: false };
  const key = dates.from + '/' + dates.to;
  if (inFlight) {
    const { key: activeKey, operation } = inFlight;
    if (activeKey === key) return operation;
    await operation.catch(() => undefined);
    return syncDispatchCodex(dates, automatic);
  }
  const checked = checkedRanges.get(key);
  const startedAt = Date.now();
  if (policy && checked && startedAt - checked.at < policy.seconds * 1000) return checked.result;
  const scheduled = readCurrentPeriod();
  const coversSchedule = dates.from <= scheduled.from && dates.to >= scheduled.to;
  const task = async () => {
    const from = midnight(dates.from) - dayMilliseconds, until = midnight(dates.to) + 2 * dayMilliseconds;
    const { files, limited } = logsSince(new Date(from));
    const { titles, parents } = readTaskIndex();
    const metrics: TurnMetric[] = [];
    const labels = new Map<string, { title: string; category: TaskCategory }>();
    const scanned = new Map<string, ScanCoverage>();
    let partial = limited, inspected = 0;
    let cap = 768 * 1024 * 1024;
    for (const file of files) {
      const covered = coveredFiles.get(file.key);
      if (covered && covered.size === file.size && covered.modified === file.modified
        && covered.from <= from && covered.until >= until) {
        inspected++;
        partial ||= covered.partial;
        continue;
      }
      if (cap <= 0) { partial = true; break; }
      const parser = rolloutParser(basename(file.path).match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?=\.jsonl$)/i)?.[0] ?? '');
      try {
        const scan = await scanFile(file, undefined, cap, (line) => { parser.line(line); return null; });
        cap -= scan.bytes;
        partial ||= scan.limited;
        inspected++;
        if (scan.bytes === file.size) {
          scanned.set(file.key, { size: file.size, modified: file.modified, from, until, partial: scan.limited });
        }
        const result = parser.finish();
        if (!result.threadId) continue;
        const id = parentTask(result.threadId, parents);
        for (const row of result.turns) {
          if (row.lastActive < from || (row.started || row.usageAt || row.ended || row.lastActive) >= until) continue;
          labels.set(id, taskMetadata(id, titles.get(id)));
          metrics.push({ ...row, taskId: id, threadId: result.threadId, main: id === result.threadId });
        }
      } catch { partial = true; }
    }
    storeCodex(metrics, labels, inspected, partial);
    for (const [file, coverage] of scanned) coveredFiles.set(file, coverage);
    const result = { files: inspected, turns: metrics.length, partial };
    checkedRanges.set(key, { at: startedAt, result });
    return result;
  };
  const operation = task().then((result) => {
    if (coversSchedule) noteRefresh('codex-sessions', result.partial ? 'partial' : 'success');
    return result;
  }).catch((error: unknown) => {
    if (coversSchedule) noteRefresh('codex-sessions', 'failed');
    throw error;
  }).finally(() => { inFlight = null; });
  inFlight = { key, operation };
  return operation;
}
