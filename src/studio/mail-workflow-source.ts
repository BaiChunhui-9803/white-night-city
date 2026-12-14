import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { safeThreadTitle, validConversationId } from '../data/agents.ts';
import type { MailWorkflowSource, MailWorkReview, MailWorkTurn } from '../data/mail-bridge-types.ts';
import { contentDirectory } from '../db/content.ts';

type Fields = Record<string, unknown>;
const month = 30 * 86_400_000;

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function readState(path: string): Fields {
  const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid workflow state');
  return data;
}

function timestamp(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : 0;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function step(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function code(value: unknown): string {
  return typeof value === 'string' && /^[a-z_][a-z_0-9-]{0,48}$/i.test(value) ? value : '';
}

// Resolve the exact review and delivery modules used by the handoff. Never run bridge code.
function readBinding(root: string, key: string) {
  const reviewPath = join(root, key + '_review.py');
  const handoffPath = join(root, key + '_handoff.py');
  const review = existsSync(reviewPath) ? readFileSync(reviewPath, 'utf8') : '';
  const agyId = validConversationId(/^CID\s*=\s*['"]([a-f\d-]+)['"]/im.exec(review)?.[1]);
  if (!agyId || !existsSync(handoffPath)) return { agyId, codexId: null };
  const script = readFileSync(handoffPath, 'utf8');
  const importsReview = new RegExp('^import[ \\t]+' + key + '_review\\b', 'm').test(script);
  const delivery = /^import[ \t]+((?:\w+_)?codex_delivery)\b/m.exec(script)?.[1];
  if (!importsReview || !delivery) return { agyId, codexId: null };
  const deliveryPath = join(root, delivery + '.py');
  const source = existsSync(deliveryPath) ? readFileSync(deliveryPath, 'utf8') : '';
  return { agyId, codexId: validConversationId(/^THREAD\s*=\s*['"]([a-f\d-]+)['"]/im.exec(source)?.[1]) };
}

type Handoff = MailWorkReview['handoffs'][number];

function readReview(root: string, key: string, markers: Map<Handoff, string>): MailWorkReview {
  const prefix = join(root, 'state', key);
  const review = readState(prefix + '_review.json');
  const statusPath = prefix + '_handoff_status.json';
  const ledgerPath = prefix + '_handoff.json';
  const status = existsSync(statusPath) ? readState(statusPath) : null;
  const ledger = existsSync(ledgerPath) ? readState(ledgerPath) : {};
  const cards: MailWorkReview['cards'] = [];
  const seen = new Set<string>();
  for (const row of Array.isArray(review.sent) ? review.sent : []) {
    const item = fields(row);
    const messageId = typeof item.mid === 'string' ? item.mid.trim() : '';
    const at = timestamp(item.at);
    if (!messageId || seen.has(messageId) || !at) continue;
    seen.add(messageId);
    cards.push({
      step: step(item.step), messageId, at, action: code(item.action),
      subject: typeof item.subject === 'string' ? safeThreadTitle(item.subject, 160) : '',
    });
  }
  // The review may already be showing the next question while the listener awaits the previous receipt.
  const record = typeof status?.event === 'string' ? fields(ledger[status.event]) : {};
  const lastCard = cards.at(-1);
  const passedStep = !review.pending && lastCard && ['done', 'skip'].includes(lastCard.action);
  const handoffStep = step(record.step) || (passedStep && status?.kind === lastCard.action ? lastCard.step - 1 : 0);
  const handoffs = Object.values(ledger).map((row) => {
    const item = fields(row);
    const handoff = { step: step(item.step), kind: code(item.kind), status: code(item.status), at: timestamp(item.time) };
    if (typeof item.marker === 'string' && /^[a-z0-9_-]{1,100}$/i.test(item.marker)) markers.set(handoff, item.marker);
    return handoff;
  }).filter((item) => item.at && item.step && item.status);
  return {
    key, ...readBinding(root, key), step: step(review.step), phase: code(review.phase), pending: !!review.pending,
    cards: cards.sort((a, b) => a.at - b.at),
    handoffs: handoffs.sort((a, b) => a.at - b.at),
    state: status && timestamp(status.at) ? {
      step: step(status.step), handoffStep, at: timestamp(status.at), decision: code(status.decision),
      agy: code(status.agy), codex: code(status.codex), phase: code(status.phase), pending: !!status.pending,
    } : null,
  };
}

function readTurns(source: MailWorkflowSource) {
  const db = new DatabaseSync(join(contentDirectory(), 'dispatch.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 300;');
    const linked = new Set(source.reviews.flatMap((r) => [r.codexId, r.agyId]).filter(Boolean));
    const since = Date.now() - month;
    // Bound each task independently so a long-running conversation cannot displace the others.
    const rows = db.prepare(`
      WITH recent AS (
        SELECT task_id, turn_id, started_ms, ended_ms, observed_ms, exchange,
               MAX(started_ms, ended_ms, observed_ms) AS activity,
               ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY MAX(started_ms, ended_ms, observed_ms) DESC, turn_id DESC) AS rank
        FROM codex_turns WHERE main = 1 AND thread_id = task_id
          AND (MAX(started_ms, ended_ms, observed_ms) >= ? OR task_id IN (SELECT value FROM json_each(?)))
      )
      SELECT t.provider AS agent, t.id AS taskId, t.title, d.id AS directionId, d.name AS direction,
             r.turn_id AS turnId, r.started_ms AS start, r.ended_ms AS end, r.observed_ms AS observed, r.exchange
      FROM recent r JOIN codex_tasks t ON t.id = r.task_id
      LEFT JOIN codex_direction_assignments a ON a.task_id = t.id
      LEFT JOIN codex_directions d ON d.id = a.direction_id
      WHERE t.provider IN ('codex', 'antigravity') AND r.activity > 0
        AND ((r.activity >= ? AND r.rank <= 160) OR r.rank <= 12)
      ORDER BY r.started_ms, r.turn_id
    `).all(since, JSON.stringify([...linked]), since) as unknown as (Omit<MailWorkTurn, 'exchange'> & { exchange: number })[];
    source.turns = rows.map((row) => ({
      ...row, title: safeThreadTitle(row.title), exchange: !!row.exchange,
    }));
    const sync = db.prepare("SELECT MAX(synced_at) AS at FROM dispatch_sync WHERE source IN ('codex', 'antigravity')").get();
    source.syncedAt = timestamp(sync?.at) || null;
  } finally {
    db.close();
  }
}

export function readMailWorkflowSource() {
  // Only the local transcript reader needs the private matching keys.
  const handoffMarkers = new Map<Handoff, string>();
  const source: MailWorkflowSource = { turns: [], reviews: [], syncedAt: null, unavailable: [] };
  const root = join(process.env.WNC_MAIL_HOME || homedir(), '.gemini', 'config', 'sidecars', 'email-163-reply-bridge');
  const state = join(root, 'state');
  try {
    for (const file of existsSync(state) ? readdirSync(state).sort() : []) {
      const key = /^([a-zA-Z0-9_]+)_review\.json$/.exec(file)?.[1];
      if (!key) continue;
      try {
        const review = readReview(root, key, handoffMarkers);
        if (key === 'dyim' || (review.codexId && review.agyId)) source.reviews.push(review);
      } catch {
        source.unavailable.push(key + ' 交接记录');
      }
    }
  } catch {
    source.unavailable.push('邮件交接');
  }
  try {
    readTurns(source);
  } catch {
    source.unavailable.push('任务记录');
  }
  return { source, handoffMarkers };
}
