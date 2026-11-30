import { dayMilliseconds, midnight, type Dates, type TaskCategory } from '../data/dispatch.ts';
import {
  antigravityTranscriptsSince, antigravityTurnId, extractAntigravityUserText, parseAntigravityCompletedAt, readAntigravityIndex,
} from './antigravity-index.ts';
import { scanFile } from './codex-activity.ts';
import { taskMetadata } from './dispatch-codex.ts';
import { storeCodex, type TurnMetric } from './dispatch-db.ts';
import { readCurrentPeriod } from './dispatch-periods.ts';
import { noteRefresh, refreshControl } from './refresh-control.ts';

type Obj = Record<string, unknown>;
interface Turn {
  id: string;
  started: number;
  ended: number;
  usageAt: number;
  observed: number;
  finalResponseAt: number;
  asked: boolean;
  answered: boolean;
  completed: boolean;
  tokens: number;
}

const recordTypes = /"(?:USER_INPUT|PLANNER_RESPONSE|GENERIC|ERROR_MESSAGE)"/;
const obj = (value: unknown): Obj => value && typeof value === 'object' ? value as Obj : {};
const amount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

function timestamp(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value >= 1e12 ? value : value * 1000;
  if (typeof value !== 'string') return 0;
  const date = Date.parse(value);
  return Number.isFinite(date) ? date : 0;
}

export function antigravityTranscriptParser(
  conversationId: string,
  options: { lastModifiedMs?: number; running?: boolean } = {},
) {
  const turns: Turn[] = [];
  let current: Turn | null = null;

  function openTurn(stepIndex: number, started: number, asked: boolean) {
    if (current && !current.ended && current.started > 0) {
      // A subsequent user turn closes an earlier unfinished turn as interrupted at its last observed activity.
      current.ended = Math.max(current.started, current.observed);
    }
    const item: Turn = {
      id: antigravityTurnId(conversationId, stepIndex),
      started,
      ended: 0,
      usageAt: 0,
      observed: started,
      finalResponseAt: 0,
      asked,
      answered: false,
      completed: false,
      tokens: 0,
    };
    turns.push(item);
    current = item;
    return item;
  }

  function line(input: string) {
    if (!recordTypes.test(input)) return;
    let step: Obj;
    try { step = obj(JSON.parse(input)); } catch { return; }
    const type = typeof step.type === 'string' ? step.type : '';
    const at = timestamp(step.created_at);
    const stepIndex = typeof step.step_index === 'number' && Number.isSafeInteger(step.step_index) ? step.step_index : turns.length;

    if (type === 'USER_INPUT' && step.source !== 'SYSTEM') {
      const content = typeof step.content === 'string' ? extractAntigravityUserText(step.content) : '';
      openTurn(stepIndex, at, content.length > 0);
      return;
    }

    if (type === 'PLANNER_RESPONSE') {
      const item = current ?? openTurn(0, at, false);
      if (!item.started && at) item.started = at;
      item.observed = Math.max(item.observed, at);
      const stepTokens = amount(step.input_tokens) + amount(step.cache_read_tokens) + amount(step.output_tokens);
      if (stepTokens > 0) {
        item.tokens += stepTokens;
        item.usageAt = Math.max(item.usageAt, at);
      }
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      const content = typeof step.content === 'string' ? step.content.trim() : '';
      const status = typeof step.status === 'string' ? step.status : 'DONE';
      if (content && !calls.length) {
        item.answered = true;
        item.completed = status === 'DONE';
        item.finalResponseAt = Math.max(item.finalResponseAt, at);
        item.ended = Math.max(item.ended, at);
      } else if (status === 'CANCELLED' || status === 'CANCELED') {
        item.completed = false;
        item.ended = Math.max(item.ended, at);
      }
      return;
    }

    if (type === 'GENERIC' && current) {
      const content = typeof step.content === 'string' ? step.content : '';
      const completedAt = parseAntigravityCompletedAt(content);
      current.observed = Math.max(current.observed, at, completedAt);
      return;
    }

    if (type === 'ERROR_MESSAGE' && current) {
      current.observed = Math.max(current.observed, at);
    }
  }

  return {
    line,
    finish: () => {
      const last = turns.at(-1);
      if (last && last.completed && last.finalResponseAt && !options.running && options.lastModifiedMs) {
        const delta = options.lastModifiedMs - last.finalResponseAt;
        if (delta >= 0 && delta <= 10 * 60_000) {
          last.ended = Math.max(last.ended, options.lastModifiedMs);
          last.observed = Math.max(last.observed, last.ended);
        }
      }
      return {
        threadId: conversationId,
        turns: turns.map((item) => ({
          turnId: item.id,
          started: item.started,
          ended: item.ended,
          usageAt: item.usageAt,
          lastActive: Math.max(item.started, item.ended, item.usageAt, item.observed),
          exchange: item.completed && item.asked && item.answered,
          tokens: item.tokens,
        })),
      };
    },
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

interface ScanCoverage { size: number; modified: number; from: number; until: number; partial: boolean; }
interface ScanResult { files: number; turns: number; partial: boolean; }
const coveredFiles = new Map<string, ScanCoverage>();
const checkedRanges = new Map<string, { at: number; result: ScanResult }>();
let inFlight: { key: string; operation: Promise<ScanResult> } | null = null;

export async function syncDispatchAntigravity(dates: Dates, automatic = false): Promise<ScanResult> {
  const policy = automatic ? refreshControl('antigravity-sessions') : null;
  if (policy && !policy.enabled) return { files: 0, turns: 0, partial: false };
  const key = dates.from + '/' + dates.to;
  if (inFlight) {
    const { key: activeKey, operation } = inFlight;
    if (activeKey === key) return operation;
    await operation.catch(() => undefined);
    return syncDispatchAntigravity(dates, automatic);
  }
  const checked = checkedRanges.get(key);
  const startedAt = Date.now();
  if (policy && checked && startedAt - checked.at < policy.seconds * 1000) return checked.result;
  const scheduled = readCurrentPeriod();
  const coversSchedule = dates.from <= scheduled.from && dates.to >= scheduled.to;
  const task = async () => {
    const from = midnight(dates.from) - dayMilliseconds, until = midnight(dates.to) + 2 * dayMilliseconds;
    const { files, limited } = antigravityTranscriptsSince(new Date(from));
    const { titles, parents } = readAntigravityIndex();
    const metrics: TurnMetric[] = [];
    const labels = new Map<string, { title: string; category: TaskCategory | null }>();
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
      const meta = titles.get(file.conversationId);
      const parser = antigravityTranscriptParser(file.conversationId, {
        lastModifiedMs: meta?.lastModifiedMs || Math.trunc(file.modified),
        running: meta?.running ?? false,
      });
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
          labels.set(id, taskMetadata(id, titles.get(id), 'Antigravity'));
          metrics.push({ ...row, taskId: id, threadId: result.threadId, main: id === result.threadId });
        }
      } catch {
        partial = true;
      }
    }
    storeCodex(metrics, labels, inspected, partial, 'antigravity');
    for (const [file, coverage] of scanned) coveredFiles.set(file, coverage);
    const result = { files: inspected, turns: metrics.length, partial };
    checkedRanges.set(key, { at: startedAt, result });
    return result;
  };
  const operation = task().then((result) => {
    if (coversSchedule) noteRefresh('antigravity-sessions', result.partial ? 'partial' : 'success');
    return result;
  }).catch((error: unknown) => {
    if (coversSchedule) noteRefresh('antigravity-sessions', 'failed');
    throw error;
  }).finally(() => { inFlight = null; });
  inFlight = { key, operation };
  return operation;
}
