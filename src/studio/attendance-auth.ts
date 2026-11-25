import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseEnv } from 'node:util';
import {
  attendanceDefaultApiBase, attendanceSiteUrl,
  type AttendanceAuthSource, type AttendanceAuthState, type AttendanceAuthSummary, type AttendanceCaptchaChallenge,
} from '../data/authorization.ts';
import { contentDirectory } from '../db/content.ts';

const SERVICE_ID = 'attendance';
const EXPIRING_SOON_MS = 24 * 3_600_000;
const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CHALLENGES = 16;
const MAX_CAPTCHA_BYTES = 256 * 1024;
const SUCCESS_CODES = new Set([20001, 20021, 20011, 20031, 20041, 20051, 20061, 20071, 20081]);

export class AuthInputError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function attendanceApiBase() {
  const custom = process.env.WNC_ATTENDANCE_API_BASE?.trim();
  const base = custom || attendanceDefaultApiBase;
  return base.replace(/\/+$/, '');
}

interface StoredRow {
  service: string;
  site_url: string;
  username_enc: string | null;
  password_enc: string | null;
  token_enc: string | null;
  secret_enc: string | null;
  dingtalk_id: number | null;
  expires_ms: number | null;
  account_updated_ms: number | null;
  token_updated_ms: number | null;
  last_verified_ms: number | null;
  last_error: string | null;
}

export interface ParsedAttendanceToken {
  dingtalkId: number;
  expiresAt: number | null;
}

export function inspectAttendanceToken(token: string): ParsedAttendanceToken | null {
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    const userRaw = payload.user;
    const user = typeof userRaw === 'string' ? JSON.parse(userRaw) as Record<string, unknown>
      : userRaw && typeof userRaw === 'object' ? userRaw as Record<string, unknown> : null;
    const dingtalkId = Number(user?.dingtalkId);
    if (!Number.isSafeInteger(dingtalkId) || dingtalkId <= 0) return null;
    const exp = Number(payload.exp);
    const expiresAt = Number.isFinite(exp) && exp > 0 ? Math.trunc(exp * 1000) : null;
    return { dingtalkId, expiresAt };
  } catch {
    return null;
  }
}

export function maskUsername(username: string | null): string | null {
  if (!username) return null;
  const trimmed = username.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 2) return trimmed[0] + '*';
  if (trimmed.length <= 5) return trimmed.slice(0, 1) + '***' + trimmed.slice(-1);
  return trimmed.slice(0, 2) + '****' + trimmed.slice(-2);
}

function keyFilePath() {
  return join(contentDirectory(), '.auth-key');
}

function loadMasterKey(createIfMissing: boolean): Buffer | null {
  const envKey = process.env.WNC_AUTH_KEY?.trim();
  if (envKey) {
    const decoded = /^[0-9a-f]{64}$/i.test(envKey) ? Buffer.from(envKey, 'hex') : Buffer.from(envKey, 'base64');
    if (decoded.length === 32) return decoded;
    throw new AuthInputError('WNC_AUTH_KEY must be a 32-byte base64 or 64-char hex key.', 500);
  }
  const path = keyFilePath();
  try {
    const raw = readFileSync(path, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length === 32) return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (!createIfMissing) return null;
  }
  if (!createIfMissing) return null;
  mkdirSync(contentDirectory(), { recursive: true });
  const generated = randomBytes(32);
  try {
    writeFileSync(path, generated.toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
    try { chmodSync(path, 0o600); } catch { /* Best-effort permission tightening on Windows. */ }
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64');
      if (existing.length === 32) return existing;
    }
    throw error;
  }
}

function encryptValue(plaintext: string): string {
  const key = loadMasterKey(true)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptValue(ciphertext: string | null): string | null {
  if (!ciphertext) return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  const key = loadMasterKey(false);
  if (!key) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const payload = Buffer.from(parts[3], 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function database() {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'auth.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS service_auth (
        service TEXT PRIMARY KEY,
        site_url TEXT NOT NULL,
        username_enc TEXT,
        password_enc TEXT,
        token_enc TEXT,
        secret_enc TEXT,
        dingtalk_id INTEGER,
        expires_ms INTEGER,
        account_updated_ms INTEGER,
        token_updated_ms INTEGER,
        last_verified_ms INTEGER,
        last_error TEXT
      ) STRICT;
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function readStoredRow(db: DatabaseSync): StoredRow | null {
  const row = db.prepare('SELECT * FROM service_auth WHERE service = ?').get(SERVICE_ID);
  return row ? row as unknown as StoredRow : null;
}

function readEnvFallback() {
  let token = process.env.WNC_ATTENDANCE_TOKEN?.trim() || '';
  let secret = process.env.WNC_ATTENDANCE_SECRET?.trim() || '';
  if (!token || !secret) {
    try {
      const env = parseEnv(readFileSync(new URL('../../.env.development.local', import.meta.url), 'utf8'));
      token ||= env.WNC_ATTENDANCE_TOKEN?.trim() || '';
      secret ||= env.WNC_ATTENDANCE_SECRET?.trim() || '';
    } catch { /* Process variables or auth.sqlite can supply credentials without an env file. */ }
  }
  return { token, secret };
}

function ensureRow(db: DatabaseSync) {
  db.prepare('INSERT OR IGNORE INTO service_auth (service, site_url) VALUES (?, ?)').run(SERVICE_ID, attendanceSiteUrl);
}

function tokenStatus(hasToken: boolean, hasSecret: boolean, parsed: ParsedAttendanceToken | null, now = Date.now()): AttendanceAuthState {
  if (!hasToken || !hasSecret) return 'missing';
  if (!parsed) return 'invalid';
  if (parsed.expiresAt !== null && parsed.expiresAt <= now) return 'expired';
  if (parsed.expiresAt !== null && parsed.expiresAt - now <= EXPIRING_SOON_MS) return 'expiring';
  return 'valid';
}

export interface ResolvedAttendanceCredentials {
  token: string;
  secret: string;
  source: Exclude<AttendanceAuthSource, 'none'>;
}

export function resolveAttendanceCredentials(): ResolvedAttendanceCredentials | null {
  const db = database();
  try {
    const row = readStoredRow(db);
    const dbToken = decryptValue(row?.token_enc ?? null)?.trim() || '';
    const dbSecret = decryptValue(row?.secret_enc ?? null)?.trim() || '';
    if (dbToken && dbSecret) return { token: dbToken, secret: dbSecret, source: 'database' };
    const env = readEnvFallback();
    if (dbToken && env.secret) return { token: dbToken, secret: env.secret, source: 'database' };
    if (env.token && env.secret) return { token: env.token, secret: env.secret, source: 'env' };
    return null;
  } finally {
    db.close();
  }
}

export function readAttendanceAuthSummary(now = Date.now()): AttendanceAuthSummary {
  const db = database();
  try {
    const row = readStoredRow(db);
    const username = decryptValue(row?.username_enc ?? null);
    const hasPassword = Boolean(decryptValue(row?.password_enc ?? null));
    const dbToken = decryptValue(row?.token_enc ?? null)?.trim() || '';
    const dbSecret = decryptValue(row?.secret_enc ?? null)?.trim() || '';
    const env = readEnvFallback();

    let source: AttendanceAuthSource = 'none';
    let token = '';
    let secret = '';
    if (dbToken || dbSecret) {
      source = 'database';
      token = dbToken;
      secret = dbSecret || env.secret;
    } else if (env.token || env.secret) {
      source = 'env';
      token = env.token;
      secret = env.secret;
    }

    const hasToken = Boolean(token);
    const hasSecret = Boolean(secret);
    const parsed = hasToken ? inspectAttendanceToken(token) : null;
    const status = tokenStatus(hasToken, hasSecret, parsed, now);
    const expiresAt = parsed?.expiresAt ?? (source === 'database' ? row?.expires_ms ?? null : null);
    const remainingMs = expiresAt !== null ? expiresAt - now : null;

    return {
      service: SERVICE_ID,
      siteUrl: row?.site_url || attendanceSiteUrl,
      apiBase: attendanceApiBase(),
      status,
      source,
      account: {
        saved: Boolean(username && hasPassword),
        maskedUsername: maskUsername(username),
        updatedAt: row?.account_updated_ms ?? null,
      },
      token: {
        hasToken,
        hasSecret,
        dingtalkId: parsed?.dingtalkId ?? (source === 'database' ? row?.dingtalk_id ?? null : null),
        expiresAt,
        remainingMs,
        updatedAt: row?.token_updated_ms ?? null,
        lastVerifiedAt: row?.last_verified_ms ?? null,
        lastError: row?.last_error ?? null,
      },
    };
  } finally {
    db.close();
  }
}

export function saveAttendanceAccount(usernameInput: unknown, passwordInput: unknown): AttendanceAuthSummary {
  const username = typeof usernameInput === 'string' ? usernameInput.trim() : '';
  const password = typeof passwordInput === 'string' ? passwordInput : '';
  if (!username || username.length > 120) throw new AuthInputError('Enter a valid account username.');
  if (!password || password.length > 200) throw new AuthInputError('Enter the account password.');
  const now = Date.now();
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    db.prepare(`
      UPDATE service_auth
      SET username_enc = ?, password_enc = ?, account_updated_ms = ?
      WHERE service = ?
    `).run(encryptValue(username), encryptValue(password), now, SERVICE_ID);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return readAttendanceAuthSummary(now);
}

export function clearAttendanceAccount(): AttendanceAuthSummary {
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    db.prepare(`
      UPDATE service_auth
      SET username_enc = NULL, password_enc = NULL, account_updated_ms = NULL
      WHERE service = ?
    `).run(SERVICE_ID);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return readAttendanceAuthSummary();
}

export function parseRawAttendanceHeaders(raw: string): { token?: string; secret?: string } {
  const result: { token?: string; secret?: string } = {};
  const tokenMatch = /(?:^|[\s"'`-])x-token\s*[:=]\s*["']?([A-Za-z0-9._-]{20,})["']?/i.exec(raw);
  const secretMatch = /(?:^|[\s"'`-])x-secret\s*[:=]\s*["']?([^\s"';,`\\]{4,})["']?/i.exec(raw);
  if (tokenMatch) result.token = tokenMatch[1].trim();
  if (secretMatch) result.secret = secretMatch[1].trim();
  return result;
}

export function saveAttendanceTokens(
  tokenInput: unknown,
  secretInput?: unknown,
  options: { rawHeaders?: unknown; verified?: boolean; now?: number } = {},
): AttendanceAuthSummary {
  let token = typeof tokenInput === 'string' ? tokenInput.trim() : '';
  let secret = typeof secretInput === 'string' ? secretInput.trim() : '';
  if (typeof options.rawHeaders === 'string' && options.rawHeaders.trim()) {
    const extracted = parseRawAttendanceHeaders(options.rawHeaders);
    token ||= extracted.token ?? '';
    secret ||= extracted.secret ?? '';
  }
  if (!token || token.length > 4096) throw new AuthInputError('Provide a valid X-Token value.');
  const parsed = inspectAttendanceToken(token);
  if (!parsed) throw new AuthInputError('The X-Token is not a valid attendance JWT.');

  const now = options.now ?? Date.now();
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    const existing = readStoredRow(db);
    const fallbackSecret = decryptValue(existing?.secret_enc ?? null)?.trim() || readEnvFallback().secret;
    const effectiveSecret = secret || fallbackSecret;
    if (!effectiveSecret || effectiveSecret.length > 1024) {
      db.exec('ROLLBACK');
      throw new AuthInputError('Provide X-Secret along with X-Token (no existing secret is stored).');
    }
    db.prepare(`
      UPDATE service_auth
      SET token_enc = ?, secret_enc = ?, dingtalk_id = ?, expires_ms = ?,
          token_updated_ms = ?, last_verified_ms = CASE WHEN ? THEN ? ELSE last_verified_ms END,
          last_error = NULL
      WHERE service = ?
    `).run(
      encryptValue(token),
      encryptValue(effectiveSecret),
      parsed.dingtalkId,
      parsed.expiresAt,
      now,
      options.verified ? 1 : 0,
      now,
      SERVICE_ID,
    );
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return readAttendanceAuthSummary(now);
}

export function clearAttendanceTokens(): AttendanceAuthSummary {
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    db.prepare(`
      UPDATE service_auth
      SET token_enc = NULL, secret_enc = NULL, dingtalk_id = NULL, expires_ms = NULL,
          token_updated_ms = NULL, last_verified_ms = NULL, last_error = NULL
      WHERE service = ?
    `).run(SERVICE_ID);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return readAttendanceAuthSummary();
}

export function noteAttendanceVerified(now = Date.now()) {
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    db.prepare('UPDATE service_auth SET last_verified_ms = ?, last_error = NULL WHERE service = ?').run(now, SERVICE_ID);
    db.exec('COMMIT');
  } catch { /* Non-fatal telemetry update. */ } finally {
    db.close();
  }
}

export function noteAttendanceError(message: string) {
  const clean = message.trim().slice(0, 240);
  if (!clean) return;
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRow(db);
    db.prepare('UPDATE service_auth SET last_error = ? WHERE service = ?').run(clean, SERVICE_ID);
    db.exec('COMMIT');
  } catch { /* Non-fatal telemetry update. */ } finally {
    db.close();
  }
}

export function updateAttendanceSessionFromHeaders(nextToken: string | null, nextSecret: string | null, now = Date.now()) {
  const token = nextToken?.trim() || '';
  const secret = nextSecret?.trim() || '';
  if (!token && !secret) return false;
  const current = resolveAttendanceCredentials();
  const effectiveToken = token || current?.token || '';
  const effectiveSecret = secret || current?.secret || '';
  if (!effectiveToken || !effectiveSecret) return false;
  if (current?.source === 'database' && effectiveToken === current.token && effectiveSecret === current.secret) {
    noteAttendanceVerified(now);
    return false;
  }
  const parsed = inspectAttendanceToken(effectiveToken);
  if (!parsed) return false;
  saveAttendanceTokens(effectiveToken, effectiveSecret, { verified: true, now });
  return true;
}

interface PendingChallenge {
  cookie: string;
  expiresAt: number;
}

const challenges = new Map<string, PendingChallenge>();

function pruneChallenges(now = Date.now()) {
  for (const [id, entry] of challenges) {
    if (entry.expiresAt <= now) challenges.delete(id);
  }
  while (challenges.size >= MAX_CHALLENGES) {
    const oldest = challenges.keys().next().value;
    if (!oldest) break;
    challenges.delete(oldest);
  }
}

function extractCookieHeader(headers: Headers): string {
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') ? [headers.get('set-cookie')!] : []);
  const pairs: string[] = [];
  for (const raw of setCookies) {
    const pair = raw.split(';')[0]?.trim();
    if (pair && pair.includes('=')) pairs.push(pair);
  }
  return pairs.join('; ');
}

export async function fetchAttendanceCaptcha(fetchImpl: typeof fetch = fetch): Promise<AttendanceCaptchaChallenge> {
  const url = `${attendanceApiBase()}/user/createCaptcha`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'image/*,*/*;q=0.8' },
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new AuthInputError('Could not reach the attendance login service to load a captcha.', 502);
  }
  if (!response.ok) {
    throw new AuthInputError(`The attendance service returned HTTP ${response.status} while loading the captcha.`, 502);
  }
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || 'image/png';
  if (!contentType.startsWith('image/')) {
    throw new AuthInputError('The attendance service did not return a captcha image.', 502);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_CAPTCHA_BYTES) {
    throw new AuthInputError('The captcha image response was empty or unexpectedly large.', 502);
  }
  const now = Date.now();
  pruneChallenges(now);
  const challengeId = randomUUID();
  const expiresAt = now + CHALLENGE_TTL_MS;
  challenges.set(challengeId, { cookie: extractCookieHeader(response.headers), expiresAt });
  return {
    challengeId,
    imageDataUrl: `data:${contentType};base64,${bytes.toString('base64')}`,
    expiresAt,
  };
}

export interface AttendanceLoginInput {
  challengeId: unknown;
  captcha: unknown;
  username?: unknown;
  password?: unknown;
  saveAccount?: unknown;
}

export async function loginAttendanceWithCaptcha(
  input: AttendanceLoginInput,
  fetchImpl: typeof fetch = fetch,
): Promise<AttendanceAuthSummary> {
  const challengeId = typeof input.challengeId === 'string' ? input.challengeId.trim() : '';
  const captcha = typeof input.captcha === 'string' ? input.captcha.trim() : '';
  if (!challengeId) throw new AuthInputError('Load a captcha image before signing in.');
  if (!captcha || captcha.length > 32) throw new AuthInputError('Enter the captcha text shown in the image.');

  const now = Date.now();
  const challenge = challenges.get(challengeId);
  challenges.delete(challengeId);
  if (!challenge || challenge.expiresAt <= now) {
    throw new AuthInputError('This captcha has expired. Refresh the captcha and try again.');
  }

  let username = typeof input.username === 'string' ? input.username.trim() : '';
  let password = typeof input.password === 'string' ? input.password : '';
  if (!username || !password) {
    const db = database();
    try {
      const row = readStoredRow(db);
      username ||= decryptValue(row?.username_enc ?? null)?.trim() || '';
      password ||= decryptValue(row?.password_enc ?? null) || '';
    } finally {
      db.close();
    }
  }
  if (!username || !password) {
    throw new AuthInputError('Save your attendance account credentials or enter username and password before signing in.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (challenge.cookie) headers.Cookie = challenge.cookie;

  let response: Response;
  try {
    response = await fetchImpl(`${attendanceApiBase()}/user/login`, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify({ username, password, captcha }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    noteAttendanceError('Could not reach the attendance login service.');
    throw new AuthInputError('Could not reach the attendance login service.', 502);
  }

  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  const code = typeof body?.code === 'number' ? body.code : null;
  const remoteMessage = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!response.ok || (code !== null && !SUCCESS_CODES.has(code))) {
    const message = remoteMessage || `Sign-in failed (HTTP ${response.status}).`;
    noteAttendanceError(message);
    throw new AuthInputError(message, response.status === 401 || response.status === 403 ? 401 : 400);
  }

  const data = body?.data && typeof body.data === 'object' ? body.data as Record<string, unknown> : {};
  const token = (typeof data.token === 'string' ? data.token.trim() : '') || (response.headers.get('x-token')?.trim() ?? '');
  const secret = (typeof data.secret === 'string' ? data.secret.trim() : '') || (response.headers.get('x-secret')?.trim() ?? '');
  if (!token || !secret || !inspectAttendanceToken(token)) {
    const message = remoteMessage || 'Sign-in succeeded but the service did not return a valid attendance token and secret.';
    noteAttendanceError(message);
    throw new AuthInputError(message, 502);
  }

  if (input.saveAccount === true || (typeof input.username === 'string' && input.username.trim() && typeof input.password === 'string' && input.password)) {
    saveAttendanceAccount(username, password);
  }
  return saveAttendanceTokens(token, secret, { verified: true });
}
