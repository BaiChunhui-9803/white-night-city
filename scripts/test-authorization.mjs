import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AuthInputError, clearAttendanceAccount, clearAttendanceTokens, fetchAttendanceCaptcha,
  inspectAttendanceToken, loginAttendanceWithCaptcha, parseRawAttendanceHeaders,
  readAttendanceAuthSummary, resolveAttendanceCredentials, saveAttendanceAccount, saveAttendanceTokens,
} from '../src/studio/attendance-auth.ts';
import { clearAttendanceCache, readAttendance } from '../src/studio/dispatch-attendance.ts';

const scratch = resolve('work');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-authorization-'));
process.env.WNC_CONTENT_DIR = temporary.path;
process.env.WNC_ATTENDANCE_API_BASE = 'https://backend.maisblog.cn/api';

const savedEnv = {
  token: process.env.WNC_ATTENDANCE_TOKEN,
  secret: process.env.WNC_ATTENDANCE_SECRET,
  key: process.env.WNC_AUTH_KEY,
};
delete process.env.WNC_ATTENDANCE_TOKEN;
delete process.env.WNC_ATTENDANCE_SECRET;
delete process.env.WNC_AUTH_KEY;

function makeJwt(dingtalkId, expSeconds) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ user: JSON.stringify({ dingtalkId }), exp: expSeconds })).toString('base64url');
  return `${header}.${payload}.sig`;
}

const nowSec = Math.floor(Date.now() / 1000);
const expiredToken = makeJwt(42001, nowSec - 3600);
const expiringToken = makeJwt(42001, nowSec + 3600);
const freshToken = makeJwt(42001, nowSec + 7 * 86400);
const slidingToken = makeJwt(42001, nowSec + 14 * 86400);

try {
  // 1. Token parser & raw header extractor
  assert.deepEqual(inspectAttendanceToken(freshToken), { dingtalkId: 42001, expiresAt: (nowSec + 7 * 86400) * 1000 });
  assert.equal(inspectAttendanceToken('not-a-jwt'), null);
  assert.deepEqual(
    parseRawAttendanceHeaders(`curl -H "X-Token: ${freshToken}" -H "X-Secret: header-sec-99"`),
    { token: freshToken, secret: 'header-sec-99' },
  );

  // 2. Encrypted account storage — verify plaintext never appears in auth.sqlite
  const userSecretPass = 'SuperSecretPassword!2026';
  const userAccount = '20261125008';
  const afterAccount = saveAttendanceAccount(userAccount, userSecretPass);
  assert.equal(afterAccount.account.saved, true);
  assert.equal(afterAccount.account.maskedUsername, '20****08');
  assert.ok(afterAccount.account.updatedAt > 0);
  const rawDbText = readFileSync(join(temporary.path, 'auth.sqlite')).toString('latin1');
  assert.ok(!rawDbText.includes(userSecretPass), 'Password must not be stored in plaintext.');
  assert.ok(!rawDbText.includes(userAccount), 'Username must not be stored in plaintext.');

  // 3. Manual token save + status transitions (expired -> expiring -> valid)
  const expiredSummary = saveAttendanceTokens(expiredToken, 'secret-one');
  assert.equal(expiredSummary.status, 'expired');
  assert.equal(expiredSummary.source, 'database');
  assert.equal(expiredSummary.token.dingtalkId, 42001);
  assert.ok(expiredSummary.token.updatedAt > 0);
  const dbAfterToken = readFileSync(join(temporary.path, 'auth.sqlite')).toString('latin1');
  assert.ok(!dbAfterToken.includes(expiredToken), 'Token must not be stored in plaintext.');
  assert.ok(!dbAfterToken.includes('secret-one'), 'Secret must not be stored in plaintext.');

  const expiringSummary = saveAttendanceTokens(expiringToken);
  assert.equal(expiringSummary.status, 'expiring');
  assert.equal(resolveAttendanceCredentials()?.secret, 'secret-one', 'Manual token update reuses existing stored secret.');

  // 4. Human-verified captcha challenge + login using saved encrypted account
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9dyW4AAAAASUVORK5CYII=', 'base64');
  let capturedCookie = '';
  let capturedLoginBody = null;
  const mockFetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname === '/api/user/createCaptcha') {
      return new Response(png, {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Set-Cookie': 'JSESSIONID=captcha-sess-77; Path=/; HttpOnly' },
      });
    }
    if (url.pathname === '/api/user/login') {
      capturedCookie = new Headers(init.headers).get('cookie') || '';
      capturedLoginBody = JSON.parse(String(init.body));
      if (capturedLoginBody.captcha !== 'AB12') {
        return new Response(JSON.stringify({ code: 50001, message: '验证码错误' }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        code: 20001,
        message: '登录成功',
        data: { token: freshToken, secret: 'fresh-secret-22', roleId: [3] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected URL: ' + url.href);
  };

  // Wrong captcha fails and consumes single-use challenge
  const wrongChallenge = await fetchAttendanceCaptcha(mockFetch);
  assert.ok(wrongChallenge.imageDataUrl.startsWith('data:image/png;base64,'));
  await assert.rejects(
    () => loginAttendanceWithCaptcha({ challengeId: wrongChallenge.challengeId, captcha: 'XXXX' }, mockFetch),
    (err) => err instanceof AuthInputError && /验证码错误/.test(err.message),
  );
  await assert.rejects(
    () => loginAttendanceWithCaptcha({ challengeId: wrongChallenge.challengeId, captcha: 'AB12' }, mockFetch),
    /expired/i,
  );

  // Correct human-entered captcha signs in with saved encrypted credentials and updates DB token
  const challenge = await fetchAttendanceCaptcha(mockFetch);
  const loggedIn = await loginAttendanceWithCaptcha({ challengeId: challenge.challengeId, captcha: 'AB12' }, mockFetch);
  assert.equal(capturedCookie, 'JSESSIONID=captcha-sess-77');
  assert.deepEqual(capturedLoginBody, { username: userAccount, password: userSecretPass, captcha: 'AB12' });
  assert.equal(loggedIn.status, 'valid');
  assert.equal(loggedIn.source, 'database');
  assert.equal(loggedIn.token.dingtalkId, 42001);
  assert.equal(loggedIn.token.lastError, null);
  assert.ok(loggedIn.token.lastVerifiedAt > 0);
  assert.deepEqual(resolveAttendanceCredentials(), { token: freshToken, secret: 'fresh-secret-22', source: 'database' });

  // 5. Attendance request uses DB token and applies sliding x-token/x-secret renewal headers
  const originalFetch = globalThis.fetch;
  clearAttendanceCache();
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.pathname, '/api/attendance/dayDetail');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-token'), freshToken);
    assert.equal(headers.get('x-secret'), 'fresh-secret-22');
    return new Response(JSON.stringify({
      code: 20041,
      data: [{ signRun: '上午上班卡', signTime: '08:30:00', signState: 'Normal' }],
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'x-token': slidingToken,
        'x-secret': 'sliding-secret-33',
      },
    });
  };
  try {
    const dayReport = await readAttendance('day', '2026-11-25', true);
    assert.equal(dayReport.days[0].punches[0].time, '08:30:00');
    assert.deepEqual(resolveAttendanceCredentials(), { token: slidingToken, secret: 'sliding-secret-33', source: 'database' });
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 6. Clearing account & DB token leaves clean state
  const clearedAccount = clearAttendanceAccount();
  assert.equal(clearedAccount.account.saved, false);
  assert.equal(clearedAccount.account.maskedUsername, null);
  clearAttendanceTokens();
  const afterClear = readAttendanceAuthSummary();
  assert.equal(afterClear.token.updatedAt, null);
} finally {
  if (savedEnv.token === undefined) delete process.env.WNC_ATTENDANCE_TOKEN; else process.env.WNC_ATTENDANCE_TOKEN = savedEnv.token;
  if (savedEnv.secret === undefined) delete process.env.WNC_ATTENDANCE_SECRET; else process.env.WNC_ATTENDANCE_SECRET = savedEnv.secret;
  if (savedEnv.key === undefined) delete process.env.WNC_AUTH_KEY; else process.env.WNC_AUTH_KEY = savedEnv.key;
}

console.log('Authorization tests passed: encrypted storage, status transitions, human captcha login, sliding token renewal, and manual fallback.');
