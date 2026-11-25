import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validConversationId } from '../data/agents.ts';

const MAX_FILES = 200;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const antigravityHome = () => resolve(
  process.env.WNC_ANTIGRAVITY_HOME || process.env.ANTIGRAVITY_HOME || process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity'),
);

export const geminiConfigHome = () => resolve(
  process.env.WNC_GEMINI_CONFIG || join(homedir(), '.gemini', 'config'),
);

export function antigravityTurnId(conversationId: string, stepIndex: number) {
  const hex = digest(`antigravity-turn\0${conversationId.toLowerCase()}\0${stepIndex}`).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface AntigravityConversationMeta {
  title: string;
  cwd: string;
  lastModifiedMs: number;
  running: boolean;
}

export interface AntigravityTranscriptFile {
  conversationId: string;
  path: string;
  fullPath: string;
  key: string;
  size: number;
  modified: number;
}

function decodeWorkspaceUris(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    for (const entry of list) {
      if (typeof entry !== 'string') continue;
      if (entry.startsWith('file://')) {
        try {
          const url = new URL(entry);
          const decoded = decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1');
          if (decoded) return decoded;
        } catch {
          return entry;
        }
      }
      if (entry.trim()) return entry.trim();
    }
  } catch {
    return raw.trim();
  }
  return '';
}

function parseSummaryTimestamp(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return 0;
  // SQLite datetime strings look like "2026-11-25 09:00:52.647924+00:00"
  const normalized = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/, '$1T$2');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

export function readAntigravityIndex() {
  const titles = new Map<string, AntigravityConversationMeta>();
  const parents = new Map<string, string>();
  let db: DatabaseSync | undefined;
  try {
    const dbPath = join(antigravityHome(), 'conversation_summaries.db');
    if (!lstatSync(dbPath).isFile()) return { titles, parents };
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasSummaries = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_summaries'").get();
    if (hasSummaries) {
      const columns = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map((row) => String(row.name)));
      const select = [
        'conversation_id',
        columns.has('title') ? 'title' : "'' AS title",
        columns.has('preview') ? 'preview' : "'' AS preview",
        columns.has('workspace_uris') ? 'workspace_uris' : "'' AS workspace_uris",
        columns.has('parent_conversation_id') ? 'parent_conversation_id' : "'' AS parent_conversation_id",
        columns.has('last_modified_time') ? 'last_modified_time' : "'' AS last_modified_time",
        columns.has('status') ? 'status' : "'' AS status",
      ].join(', ');
      for (const row of db.prepare('SELECT ' + select + ' FROM conversation_summaries').all()) {
        const id = validConversationId(row.conversation_id);
        if (!id) continue;
        const title = String(row.title ?? '').trim() || String(row.preview ?? '').trim();
        const cwd = decodeWorkspaceUris(row.workspace_uris);
        const lastModifiedMs = parseSummaryTimestamp(row.last_modified_time);
        const running = String(row.status ?? '') === 'CASCADE_RUN_STATUS_RUNNING';
        titles.set(id, { title, cwd, lastModifiedMs, running });
        const parent = validConversationId(row.parent_conversation_id);
        if (parent && parent !== id) parents.set(id, parent);
      }
    }
    const hasParents = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_parents'").get();
    if (hasParents) {
      for (const row of db.prepare('SELECT conversation_id, parent_id FROM conversation_parents').all()) {
        const child = validConversationId(row.conversation_id);
        const parent = validConversationId(row.parent_id);
        if (child && parent && child !== parent) parents.set(child, parent);
      }
    }
  } catch {
    // Transcript files can still be scanned when the optional summary index is absent.
  } finally {
    db?.close();
  }
  return { titles, parents };
}

export function antigravityTranscriptFor(conversationId: string): AntigravityTranscriptFile | null {
  const id = validConversationId(conversationId);
  if (!id) return null;
  const logsDir = join(antigravityHome(), 'brain', id, '.system_generated', 'logs');
  const compact = join(logsDir, 'transcript.jsonl');
  const full = join(logsDir, 'transcript_full.jsonl');
  try {
    const stat = lstatSync(compact);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) return null;
    return { conversationId: id, path: compact, fullPath: full, key: digest('antigravity:' + id), size: stat.size, modified: stat.mtimeMs };
  } catch {
    return null;
  }
}

export function antigravityTranscriptsSince(since: Date) {
  const brain = join(antigravityHome(), 'brain');
  const files: AntigravityTranscriptFile[] = [];
  let skipped = false;
  let entries;
  try {
    const info = lstatSync(brain);
    if (!info.isDirectory() || info.isSymbolicLink()) return { files, limited: false };
    entries = readdirSync(brain, { withFileTypes: true });
  } catch {
    return { files, limited: false };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const id = validConversationId(entry.name);
    if (!id) continue;
    const logsDir = join(brain, entry.name, '.system_generated', 'logs');
    const compact = join(logsDir, 'transcript.jsonl');
    const full = join(logsDir, 'transcript_full.jsonl');
    try {
      const stat = lstatSync(compact);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.mtimeMs < since.getTime()) continue;
      files.push({
        conversationId: id,
        path: compact,
        fullPath: full,
        key: digest('antigravity:' + id),
        size: stat.size,
        modified: stat.mtimeMs,
      });
    } catch {
      // Directories without a transcript yet are ignored; unreadable entries count as skipped only if not ENOENT.
      try {
        lstatSync(compact);
        skipped = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') skipped = true;
      }
    }
  }
  files.sort((a, b) => b.modified - a.modified);
  return { files: files.slice(0, MAX_FILES), limited: skipped || files.length > MAX_FILES };
}

export function extractAntigravityUserText(raw: string) {
  const request = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  if (request) return request[1].trim();
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .trim();
}

export function unwrapAntigravityToolArg(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall back to the raw string when the serialized argument is malformed.
    }
  }
  return value;
}

export function parseAntigravityCompletedAt(content: string) {
  const match = /(?:^|\n)Completed At:\s*([^\r\n]+)/.exec(content);
  if (!match) return 0;
  const ms = Date.parse(match[1].trim());
  return Number.isFinite(ms) ? ms : 0;
}

export function stripAntigravityCommandHeader(content: string) {
  const output = /\r?\nCommand output:\r?\n([\s\S]*)$/.exec(content);
  if (output) return output[1];
  return content.replace(/^(?:Created At:[^\r\n]*\r?\n|Completed At:[^\r\n]*\r?\n|Command exited with code[^\r\n]*\r?\n|\r?\n)+/, '');
}
