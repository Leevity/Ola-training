// P2-A 验收：强制改密门、登录锁定、忘记/重置密码（走 outbox）、会话管理。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';

const FIRST = 'Lifecycle-First!2026';
const SECOND = 'Lifecycle-Second!2026';
const RESET = 'Lifecycle-Reset!2026';
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
let ip = 0;
type Client = { cookie: string; csrf: string };

async function login(
  email: string,
  password: string,
): Promise<{ res: Awaited<ReturnType<typeof request>>; client: Client }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    remoteAddress: `127.0.2.${++ip % 250}`,
  });
  const setCookie = res.headers['set-cookie'];
  return {
    res,
    client: { cookie: setCookie ? String(setCookie).split(';')[0] : '', csrf: res.json()?.csrf || '' },
  };
}
async function request(c: Client, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as never,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
    remoteAddress: `127.0.3.${++ip % 250}`,
  });
}
async function outbox(kind: string) {
  const dir = join(rootDir, 'outbox');
  const names = (await readdir(dir).catch(() => [] as string[]))
    .filter((name) => name.endsWith('.json') && name.includes(kind))
    .sort();
  return Promise.all(
    names.map(
      async (name) => JSON.parse(await readFile(join(dir, name), 'utf8')) as { to: string; text: string },
    ),
  );
}
const tokenIn = (text: string) => /token=([a-f0-9]{64})/.exec(text)?.[1] ?? '';

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-auth-lifecycle-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'lifecycle-root@test.local',
    adminPassword: FIRST,
    sessionHours: 12,
    requirePasswordChange: true,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('首登强制改密：改密前除白名单外全部拒绝，改密后会话失效并可用新密码登录', async () => {
  const first = await login(config.adminEmail, FIRST);
  assert.equal(first.res.statusCode, 200, first.res.body);
  assert.equal(first.res.json().mustChangePassword, true);

  const me = await request(first.client, 'GET', '/api/auth/me');
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().mustChangePassword, true);
  assert.equal(me.json().mfaRequired, false);

  const blocked = await request(first.client, 'GET', '/api/bootstrap');
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.json().error.code, 'PASSWORD_CHANGE_REQUIRED');

  // 改密白名单里的会话列表仍可用，否则用户无法确认自己的登录设备。
  assert.equal((await request(first.client, 'GET', '/api/auth/sessions')).statusCode, 200);

  const wrong = await request(first.client, 'POST', '/api/auth/password', {
    currentPassword: 'not-the-password',
    password: SECOND,
  });
  assert.equal(wrong.statusCode, 400);

  const same = await request(first.client, 'POST', '/api/auth/password', {
    currentPassword: FIRST,
    password: FIRST,
  });
  assert.equal(same.statusCode, 400);

  const changed = await request(first.client, 'POST', '/api/auth/password', {
    currentPassword: FIRST,
    password: SECOND,
  });
  assert.equal(changed.statusCode, 200, changed.body);

  // 改密会删除全部会话，旧 Cookie 立即失效。
  assert.equal((await request(first.client, 'GET', '/api/auth/me')).statusCode, 401);

  const flag = (await db.query('SELECT must_change_password,password_changed_at FROM accounts')).rows[0];
  assert.equal(flag.must_change_password, false);
  assert.ok(flag.password_changed_at);

  const second = await login(config.adminEmail, SECOND);
  assert.equal(second.res.statusCode, 200, second.res.body);
  assert.equal(second.res.json().mustChangePassword, false);
  assert.equal((await request(second.client, 'GET', '/api/bootstrap')).statusCode, 200);
});

test('登录锁定：连续 5 次错误后 423，并写审计；解锁后恢复', async () => {
  for (let i = 0; i < 5; i++) {
    const attempt = await login(config.adminEmail, 'wrong-password');
    assert.equal(attempt.res.statusCode, 401);
    assert.equal(attempt.res.json().error.code, 'INVALID_CREDENTIAL');
  }
  const locked = await login(config.adminEmail, SECOND);
  assert.equal(locked.res.statusCode, 423);
  assert.equal(locked.res.json().error.code, 'ACCOUNT_LOCKED');
  assert.match(locked.res.json().error.message, /分钟/);

  const failures = await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='登录失败'");
  assert.equal(Number(failures.rows[0].n), 5);
  const lockAudit = await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='登录锁定'");
  assert.equal(Number(lockAudit.rows[0].n), 1);
  const auditText = (await db.query('SELECT action,target FROM audit_logs')).rows.map(
    (row) => `${row.action}:${row.target}`,
  );
  assert.ok(!auditText.some((line) => line.includes('wrong-password')));

  await db.query('UPDATE accounts SET failed_attempts=0,locked_until=NULL WHERE email=$1', [
    config.adminEmail,
  ]);
  const recovered = await login(config.adminEmail, SECOND);
  assert.equal(recovered.res.statusCode, 200, recovered.res.body);
});

test('忘记密码：未知邮箱返回同一响应且不发信；重置链接一次性、旧会话全部失效', async () => {
  const before = (await outbox('password-reset')).length;
  const unknown = await app.inject({
    method: 'POST',
    url: '/api/auth/forgot-password',
    payload: { email: 'nobody-here@test.local' },
    remoteAddress: `127.0.4.${++ip % 250}`,
  });
  assert.equal(unknown.statusCode, 200);
  assert.deepEqual(unknown.json(), { ok: true });

  const known = await app.inject({
    method: 'POST',
    url: '/api/auth/forgot-password',
    payload: { email: config.adminEmail },
    remoteAddress: `127.0.5.${++ip % 250}`,
  });
  assert.equal(known.statusCode, 200);
  assert.deepEqual(known.json(), { ok: true });

  const mails = await outbox('password-reset');
  assert.equal(mails.length, before + 1);
  assert.equal(mails.at(-1)!.to, config.adminEmail);
  const token = tokenIn(mails.at(-1)!.text);
  assert.match(token, /^[a-f0-9]{64}$/);

  // 库中只有 sha256，没有明文令牌。
  const stored = (await db.query('SELECT token_hash FROM password_resets ORDER BY created_at DESC LIMIT 1'))
    .rows[0];
  assert.notEqual(stored.token_hash, token);

  const session = await login(config.adminEmail, SECOND);
  assert.equal(session.res.statusCode, 200);
  assert.equal((await request(session.client, 'GET', '/api/auth/me')).statusCode, 200);

  const weak = await app.inject({
    method: 'POST',
    url: '/api/auth/reset-password',
    payload: { token, password: 'short' },
    remoteAddress: `127.0.6.${++ip % 250}`,
  });
  assert.equal(weak.statusCode, 400);

  const invalid = await app.inject({
    method: 'POST',
    url: '/api/auth/reset-password',
    payload: { token: 'a'.repeat(64), password: RESET },
    remoteAddress: `127.0.7.${++ip % 250}`,
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, 'RESET_INVALID');

  const reset = await app.inject({
    method: 'POST',
    url: '/api/auth/reset-password',
    payload: { token, password: RESET },
    remoteAddress: `127.0.8.${++ip % 250}`,
  });
  assert.equal(reset.statusCode, 200, reset.body);
  assert.equal((await request(session.client, 'GET', '/api/auth/me')).statusCode, 401);

  const reused = await app.inject({
    method: 'POST',
    url: '/api/auth/reset-password',
    payload: { token, password: SECOND },
    remoteAddress: `127.0.9.${++ip % 250}`,
  });
  assert.equal(reused.statusCode, 400);

  const after = await login(config.adminEmail, RESET);
  assert.equal(after.res.statusCode, 200, after.res.body);
});

test('会话管理：列出全部设备、踢出其他会话、踢出后立即 401', async () => {
  const a = await login(config.adminEmail, RESET);
  assert.equal(a.res.statusCode, 200);
  // 先清掉前面测试遗留的会话，本用例只关心 A、B 两台设备。
  assert.equal((await request(a.client, 'POST', '/api/auth/sessions/revoke-others')).statusCode, 200);
  const b = await login(config.adminEmail, RESET);
  assert.equal(b.res.statusCode, 200);

  const listed = await request(a.client, 'GET', '/api/auth/sessions');
  assert.equal(listed.statusCode, 200, listed.body);
  const sessions = listed.json() as {
    id: string;
    current: boolean;
    ip: string | null;
    userAgent: string | null;
  }[];
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((session) => session.current).length, 1);
  assert.ok(sessions.every((session) => session.id.length === 8));
  assert.ok(sessions.every((session) => 'lastSeenAt' in session));

  // 当前会话以外的记录被删除后，另一浏览器的 Cookie 立即失效。
  assert.equal((await request(a.client, 'POST', '/api/auth/sessions/revoke-others')).statusCode, 200);
  assert.equal((await request(b.client, 'GET', '/api/auth/me')).statusCode, 401);
  assert.equal((await request(a.client, 'GET', '/api/auth/me')).statusCode, 200);

  const remaining = (await request(a.client, 'GET', '/api/auth/sessions')).json() as { id: string }[];
  assert.equal(remaining.length, 1);
  assert.equal((await request(a.client, 'DELETE', `/api/auth/sessions/${remaining[0].id}`)).statusCode, 200);
  assert.equal((await request(a.client, 'GET', '/api/auth/me')).statusCode, 401);

  // 不属于自己的会话标识一律 404，不泄露存在性。
  const c = await login(config.adminEmail, RESET);
  assert.equal((await request(c.client, 'DELETE', '/api/auth/sessions/deadbeef')).statusCode, 404);
});

// 风险第 7 条闭合：个人账号也要过 CSRF 这道。原先 authenticate() 的降级分支把令牌读成空串，
// preHandler 只能按「会话未绑定成员」跳过校验，缺令牌的跨站表单就能以受害者身份提交组织申请。
test('个人账号的写请求同样要带会话 CSRF 令牌，缺令牌与错令牌都拒绝', async () => {
  const registered = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '无证账号', email: 'csrf-personal@test.local', password: SECOND },
    remoteAddress: `127.0.4.${++ip % 250}`,
  });
  assert.equal(registered.statusCode, 200, registered.body);
  const cookie = String(registered.headers['set-cookie']).split(';')[0];
  const csrf = registered.json().csrf as string;
  // 令牌来自会话本身：注册响应、/auth/me 与后端比对的是同一枚，客户端那条 CSRF_REFUSED 恢复路径才拿得到它。
  assert.ok(csrf.length >= 32, '注册就要返回真实令牌');
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().csrf, csrf, '/auth/me 要回读同一枚令牌，而不是每次现造');
  assert.equal(me.json().user.tenantId, '', '仍然是未绑定组织的个人账号');

  const application = {
    name: 'CSRF 验证文化有限公司',
    industry: '文化传播',
    description: '虚构测试企业',
    reason: '验收',
  };
  const post = (headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/api/org-applications',
      payload: application,
      headers: { cookie, ...headers },
      remoteAddress: `127.0.5.${++ip % 250}`,
    });
  assert.equal((await post({})).statusCode, 403, '不带令牌必须拒绝');
  assert.equal((await post({ 'x-csrf-token': 'f'.repeat(48) })).statusCode, 403, '错令牌必须拒绝');
  const ok = await post({ 'x-csrf-token': csrf });
  assert.equal(ok.statusCode, 200, ok.body);
  // 通过一次校验不等于把校验关掉：第二次仍按同一枚令牌判定，只是这次撞上「已有待审申请」的业务约束。
  assert.equal((await post({ 'x-csrf-token': csrf })).statusCode, 409);
});
