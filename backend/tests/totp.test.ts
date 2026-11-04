// P2-C 验收：TOTP（RFC 6238 官方测试向量）、base32、恢复码、两步登录与企业强制策略。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import {
  base32Decode,
  base32Encode,
  otpauthUrl,
  recoveryCodes,
  totpCode,
  verifyTotp,
} from '../src/auth/totp.ts';

const password = 'Totp-Root!2026';
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
type Client = { cookie: string; csrf: string };
let admin: Client;

/** RFC 6238 附录 B 的种子与时间点（SHA1）。 */
const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));
const rfcVectors: [number, string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

async function request(c: Client, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as never,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
  });
}
async function login() {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: config.adminEmail, password },
  });
  return {
    res,
    client: { cookie: String(res.headers['set-cookie'] ?? '').split(';')[0], csrf: res.json()?.csrf },
  };
}
const currentCode = (secret: string) => totpCode(base32Decode(secret), Math.floor(Date.now() / 30000));

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-totp-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'totp-root@test.local',
    adminPassword: password,
    sessionHours: 12,
    requirePasswordChange: false,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
  admin = (await login()).client;
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('TOTP 与 base32 对齐 RFC 6238 / RFC 4648 测试向量', () => {
  assert.equal(rfcSecret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32Decode('MZXW6YTBOI').toString(), 'foobar');
  assert.equal(base32Decode('mzxw 6ytb oi').toString(), 'foobar');
  for (const [seconds, expected] of rfcVectors)
    assert.equal(totpCode(base32Decode(rfcSecret), Math.floor(seconds / 30), 8), expected, String(seconds));

  // 6 位口令与 ±1 步容差：同一口令在相邻步长内仍可用，超窗口一律拒绝。
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 30000);
  assert.ok(verifyTotp(rfcSecret, totpCode(base32Decode(rfcSecret), step), now));
  assert.ok(verifyTotp(rfcSecret, totpCode(base32Decode(rfcSecret), step - 1), now));
  assert.ok(verifyTotp(rfcSecret, totpCode(base32Decode(rfcSecret), step + 1), now));
  assert.ok(!verifyTotp(rfcSecret, totpCode(base32Decode(rfcSecret), step + 3), now));
  assert.ok(!verifyTotp(rfcSecret, '12345', now));
  assert.ok(!verifyTotp(rfcSecret, 'abcdef', now));
  assert.ok(!verifyTotp(rfcSecret, '', now));

  const url = otpauthUrl({ secret: rfcSecret, account: 'a@b.com', issuer: 'ola-training' });
  assert.match(url, /^otpauth:\/\/totp\//);
  assert.match(url, /algorithm=SHA1/);
  assert.match(url, /digits=6/);
  assert.match(url, /period=30/);
});

test('恢复码为一次性明文，只存 sha256，且形如 5-5 分组', () => {
  const codes = recoveryCodes(8);
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const code of codes) assert.match(code, /^[0-9A-F]{5}-[0-9A-F]{5}$/);
});

test('两步登录：绑定 → 登录需验证码 → 错误码锁定 → 恢复码可用一次 → 强制策略下不可关闭', async () => {
  const before = (await request(admin, 'GET', '/api/auth/totp')).json();
  assert.equal(before.enabled, false);

  const enrolled = await request(admin, 'POST', '/api/auth/totp/enroll', {});
  assert.equal(enrolled.statusCode, 200, enrolled.body);
  const secret: string = enrolled.json().secret;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(enrolled.json().otpauth, /^otpauth:\/\/totp\//);

  // 未确认前登录仍走密码单步；确认码错误不落库。
  const wrong = await request(admin, 'POST', '/api/auth/totp/confirm', { code: '000000' });
  assert.equal(wrong.statusCode, 400);

  const confirmed = await request(admin, 'POST', '/api/auth/totp/confirm', { code: currentCode(secret) });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  const codes: string[] = confirmed.json().recoveryCodes;
  assert.equal(codes.length, 8);
  const stored = (await db.query('SELECT secret,recovery_hashes FROM totp_secrets')).rows[0];
  assert.equal(stored.secret, secret);
  assert.equal(stored.recovery_hashes.length, 8);
  assert.ok(!JSON.stringify(stored.recovery_hashes).includes(codes[0]));

  const status = (await request(admin, 'GET', '/api/auth/totp')).json();
  assert.equal(status.enabled, true);
  assert.equal(status.recoveryCodesLeft, 8);

  // 密码正确只发挑战，不建会话。
  const step1 = await login();
  assert.equal(step1.res.statusCode, 200, step1.res.body);
  assert.equal(step1.res.json().ok, false);
  assert.equal(step1.res.json().mfaRequired, true);
  assert.equal(step1.res.headers['set-cookie'], undefined);
  const challenge: string = step1.res.json().challenge;
  assert.match(challenge, /^[a-f0-9]{64}$/);

  const stale = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge: 'c'.repeat(64), code: currentCode(secret) },
  });
  assert.equal(stale.statusCode, 400);
  assert.equal(stale.json().error.code, 'MFA_CHALLENGE_INVALID');

  // 恢复码与 TOTP 同走一个入口；先验错误码，再验恢复码。
  const badCode = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge, code: '111111' },
  });
  assert.equal(badCode.statusCode, 401);
  assert.equal(badCode.json().error.code, 'MFA_INVALID');

  const ok = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge, code: currentCode(secret) },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().ok, true);
  assert.ok(ok.json().csrf);
  const session = { cookie: String(ok.headers['set-cookie']).split(';')[0], csrf: ok.json().csrf };
  assert.equal((await request(session, 'GET', '/api/auth/me')).statusCode, 200);

  // 同一挑战只能用一次。
  const replay = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge, code: currentCode(secret) },
  });
  assert.equal(replay.statusCode, 400);

  const second = await login();
  const recovery = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge: second.res.json().challenge, code: codes[0] },
  });
  assert.equal(recovery.statusCode, 200, recovery.body);
  assert.equal((await request(admin, 'GET', '/api/auth/totp')).json().recoveryCodesLeft, 7);

  const third = await login();
  const reusedRecovery = await app.inject({
    method: 'POST',
    url: '/api/auth/login/totp',
    payload: { challenge: third.res.json().challenge, code: codes[0] },
  });
  assert.equal(reusedRecovery.statusCode, 401);

  // 企业强制后，个人无法关闭二次验证。
  assert.equal(
    (await request(admin, 'PUT', '/api/tenants/default/security', { requireMfa: true, mfaGraceDays: 0 }))
      .statusCode,
    200,
  );
  const forced = await request(admin, 'POST', '/api/auth/totp/disable', { password });
  assert.equal(forced.statusCode, 409);

  assert.equal(
    (await request(admin, 'PUT', '/api/tenants/default/security', { requireMfa: false, mfaGraceDays: 30 }))
      .statusCode,
    200,
  );
  const wrongPassword = await request(admin, 'POST', '/api/auth/totp/disable', { password: 'nope' });
  assert.equal(wrongPassword.statusCode, 400);
  const disabled = await request(admin, 'POST', '/api/auth/totp/disable', { password });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal((await request(admin, 'GET', '/api/auth/totp')).json().enabled, false);
  assert.equal((await login()).res.json().ok, true);
});

test('企业强制 MFA 且宽限期已过：只有绑定接口与退出可用', async () => {
  await db.query("UPDATE tenants SET settings=jsonb_set(settings,'{security}',$1::jsonb,TRUE)", [
    JSON.stringify({ requireMfa: true, mfaGraceDays: 0 }),
  ]);
  const logged = await login();
  assert.equal(logged.res.statusCode, 200, logged.res.body);
  const me = await request(logged.client, 'GET', '/api/auth/me');
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().mfaRequired, true);

  const blocked = await request(logged.client, 'GET', '/api/bootstrap');
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.json().error.code, 'MFA_REQUIRED');

  const enroll = await request(logged.client, 'POST', '/api/auth/totp/enroll', {});
  assert.equal(enroll.statusCode, 200, enroll.body);
  const secret: string = enroll.json().secret;
  assert.equal(
    (await request(logged.client, 'POST', '/api/auth/totp/confirm', { code: currentCode(secret) }))
      .statusCode,
    200,
  );
  assert.equal((await request(logged.client, 'GET', '/api/bootstrap')).statusCode, 200);

  // 宽限期内不拦截。
  await db.query("UPDATE tenants SET settings=jsonb_set(settings,'{security}',$1::jsonb,TRUE)", [
    JSON.stringify({ requireMfa: true, mfaGraceDays: 30 }),
  ]);
  await db.query('DELETE FROM totp_secrets');
  assert.equal((await request(logged.client, 'GET', '/api/bootstrap')).statusCode, 200);
  assert.equal((await request(logged.client, 'GET', '/api/auth/me')).json().mfaRequired, false);
});
