// P2-B 验收：成员邀请、一次性令牌、接受后直接建会话、重复使用被拒。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';

const password = 'Invite-Root!2026';
const invitePassword = 'Invite-Member!2026';
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
let admin: { cookie: string; csrf: string };

async function request(
  c: { cookie: string; csrf: string },
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) {
  return app.inject({
    method,
    url,
    payload: payload as never,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
  });
}
async function latestInviteToken() {
  const dir = join(rootDir, 'outbox');
  const names = (await readdir(dir)).filter((name) => name.includes('member-invite')).sort();
  const entry = JSON.parse(await readFile(join(dir, names.at(-1)!), 'utf8')) as { to: string; text: string };
  return { to: entry.to, token: /token=([a-f0-9]{64})/.exec(entry.text)?.[1] ?? '' };
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-invites-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'invite-root@test.local',
    adminPassword: password,
    sessionHours: 12,
    requirePasswordChange: false,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: config.adminEmail, password },
  });
  assert.equal(login.statusCode, 200, login.body);
  admin = { cookie: String(login.headers['set-cookie']).split(';')[0], csrf: login.json().csrf };
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('邀请成员：发信 → 读取邀请 → 设置密码 → 直接进入学习空间 → 邀请不可重用', async () => {
  const tenants = (await db.query('SELECT id,departments FROM tenants')).rows;
  const tenantId = tenants[0].id;
  const created = await request(admin, 'POST', `/api/tenants/${tenantId}/members`, {
    name: '受邀学员',
    employeeNo: `INV-${randomUUID().slice(0, 8)}`,
    department: tenants[0].departments[0],
    role: '学员',
    active: true,
  });
  assert.equal(created.statusCode, 200, created.body);
  const memberId = created.json().id;
  const email = 'invitee@test.local';

  // 只有企业管理员能发邀请；且重复发同一成员的邀请会替换旧链接。
  const first = await request(admin, 'POST', `/api/tenants/${tenantId}/members/${memberId}/invite`, {
    email,
  });
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { sent: true, expiresInDays: 7 });
  const again = await request(admin, 'POST', `/api/tenants/${tenantId}/members/${memberId}/invite`, {
    email,
  });
  assert.equal(again.statusCode, 200, again.body);

  const { to, token } = await latestInviteToken();
  assert.equal(to, email);
  assert.match(token, /^[a-f0-9]{64}$/);

  // 库里只有 sha256，邀请链接本身不进数据库。
  const stored = (
    await db.query('SELECT token_hash,email FROM member_invites WHERE member_id=$1', [memberId])
  ).rows[0];
  assert.notEqual(stored.token_hash, token);
  assert.equal(stored.email, email);

  const info = await app.inject({ method: 'GET', url: `/api/auth/invites/${token}` });
  assert.equal(info.statusCode, 200, info.body);
  assert.equal(info.json().email, email);
  assert.equal(info.json().memberName, '受邀学员');
  assert.ok(info.json().tenantName);

  // 未登录也能访问（匿名白名单），但明文令牌不会被写进审计。
  const accepted = await app.inject({
    method: 'POST',
    url: `/api/auth/invites/${token}/accept`,
    payload: { password: invitePassword },
  });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.ok(accepted.json().csrf);
  const cookie = String(accepted.headers['set-cookie']).split(';')[0];
  const member = { cookie, csrf: accepted.json().csrf as string };
  assert.equal((await request(member, 'GET', '/api/auth/me')).statusCode, 200);

  // 成员已绑定账号，管理端不能再发邀请。
  const duplicate = await request(admin, 'POST', `/api/tenants/${tenantId}/members/${memberId}/invite`, {
    email: 'other@test.local',
  });
  assert.equal(duplicate.statusCode, 409);

  const reused = await app.inject({
    method: 'POST',
    url: `/api/auth/invites/${token}/accept`,
    payload: { password: 'Another-Password!2026' },
  });
  assert.equal(reused.statusCode, 409);
  assert.equal(reused.json().error.code, 'CONFLICT');

  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: invitePassword },
  });
  assert.equal(login.statusCode, 200, login.body);
  assert.equal(login.json().mustChangePassword, false);

  const actions = (await db.query('SELECT action FROM audit_logs')).rows.map((row) => row.action);
  assert.ok(actions.includes('邀请成员'));
  assert.ok(actions.includes('接受邀请'));
  const rows = JSON.stringify((await db.query('SELECT action,target FROM audit_logs')).rows);
  assert.ok(!rows.includes(token));
  assert.ok(!rows.includes(invitePassword));
});

test('邀请的边界：未启用成员、已占用邮箱、无效令牌、非管理员', async () => {
  const tenants = (await db.query('SELECT id,departments FROM tenants')).rows;
  const tenantId = tenants[0].id;
  const inactive = await request(admin, 'POST', `/api/tenants/${tenantId}/members`, {
    name: '停用成员',
    employeeNo: `INV-${randomUUID().slice(0, 8)}`,
    department: tenants[0].departments[0],
    role: '学员',
    active: false,
  });
  assert.equal(inactive.statusCode, 200, inactive.body);
  const disabled = await request(
    admin,
    'POST',
    `/api/tenants/${tenantId}/members/${inactive.json().id}/invite`,
    {
      email: 'disabled@test.local',
    },
  );
  assert.equal(disabled.statusCode, 400);

  const other = await request(admin, 'POST', `/api/tenants/${tenantId}/members`, {
    name: '邮箱冲突成员',
    employeeNo: `INV-${randomUUID().slice(0, 8)}`,
    department: tenants[0].departments[0],
    role: '学员',
    active: true,
  });
  const taken = await request(admin, 'POST', `/api/tenants/${tenantId}/members/${other.json().id}/invite`, {
    email: 'invitee@test.local',
  });
  assert.equal(taken.statusCode, 409);

  const unknown = await app.inject({ method: 'GET', url: `/api/auth/invites/${'b'.repeat(64)}` });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().error.code, 'INVITE_INVALID');

  // 学员没有邀请权限。
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'invitee@test.local', password: invitePassword },
  });
  const learner = { cookie: String(login.headers['set-cookie']).split(';')[0], csrf: login.json().csrf };
  const denied = await request(
    learner,
    'POST',
    `/api/tenants/${tenantId}/members/${other.json().id}/invite`,
    {
      email: 'nobody@test.local',
    },
  );
  assert.equal(denied.statusCode, 403);
});
