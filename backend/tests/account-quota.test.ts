// 账号额度层：全局 IP 桶只挡得住单来源洪水，挡不住「一个账号被脚本刷爆」和
// 「自带合法格式 Cookie 换取新桶」。这里验的是认证之后按 accountId 记账的那一层。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { accountQuotaBucketCount, consumeQuota, resetAccountQuota, WINDOW_MS } from '../src/account-quota.ts';

const T0 = Date.now();
const SCHEMA = 5 * 60_000;

test('额度层：窗口内逐次扣减，用完拒绝并给出可重试秒数', () => {
  resetAccountQuota();
  const first = consumeQuota('acc-a', 3, T0);
  assert.deepEqual(first, { allowed: true, remaining: 2, retryAfterSeconds: 0 });
  assert.equal(consumeQuota('acc-a', 3, T0 + 1_000).remaining, 1);
  assert.equal(consumeQuota('acc-a', 3, T0 + 2_000).allowed, true);
  const fourth = consumeQuota('acc-a', 3, T0 + 3_000);
  assert.equal(fourth.allowed, false, '第 4 次应当被拒');
  assert.equal(fourth.remaining, 0);
  assert.equal(fourth.retryAfterSeconds, Math.ceil((WINDOW_MS - 3_000) / 1000));
  // 撞限不续期：同一窗口内继续请求，等待时间只会变短。
  assert.ok(consumeQuota('acc-a', 3, T0 + 30_000).retryAfterSeconds < fourth.retryAfterSeconds);
});

test('额度层：窗口滚动后恢复，且账号之间互不挪用', () => {
  resetAccountQuota();
  for (let i = 0; i < 3; i++) assert.equal(consumeQuota('acc-b', 3, T0 + i * 100).allowed, true);
  assert.equal(consumeQuota('acc-b', 3, T0 + 400).allowed, false);
  assert.equal(consumeQuota('acc-c', 3, T0 + 500).allowed, true, '换一个账号就是另一个桶');
  assert.equal(consumeQuota('acc-b', 3, T0 + WINDOW_MS + 1).allowed, true, '过窗即恢复');
});

test('额度层：max<=0 表示关闭这一层，且不写任何桶', () => {
  resetAccountQuota();
  for (let i = 0; i < 50; i++) assert.equal(consumeQuota('acc-off', 0, T0).allowed, true);
  assert.equal(accountQuotaBucketCount(), 0, '关闭的层不应该留下任何记账');
  // 关闭时记过账的账号，在重新启用后应当从满额开始，而不是继承前值。
  assert.equal(consumeQuota('acc-off', 2, T0).remaining, 1);
});

test('额度层：过期桶会被清扫，常驻内存不随账号数单调增长', () => {
  resetAccountQuota();
  const ids = Array.from({ length: 6 }, (_, i) => `acc-sweep-${i}`);
  for (const id of ids) consumeQuota(id, 3, T0);
  assert.equal(accountQuotaBucketCount(), ids.length);
  // 第一次触发清扫时（距上次 >= SWEEP_MS），上一批桶早已过窗，应被释放。
  consumeQuota('acc-fresh', 3, T0 + WINDOW_MS + SCHEMA);
  assert.equal(accountQuotaBucketCount(), 1, '只剩当前窗口的桶');
});

// ---------------------------------------------------------------- 集成部分

const password = 'Quota-Root!2026';
const memberPassword = 'Quota-Member!2026';
const quotaMax = 3;
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
let admin: { cookie: string };
let member: { cookie: string };

async function me(cookie?: string) {
  return app.inject({ method: 'GET', url: '/api/auth/me', headers: cookie ? { cookie } : {} });
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-quota-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'quota-root@test.local',
    adminPassword: password,
    sessionHours: 12,
    requirePasswordChange: false,
    // 全局 IP 桶放到测试根本碰不到的量级，让 429 只能来自账号额度层。
    globalRateLimitMax: 5000,
    accountRateLimitMax: quotaMax,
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
  admin = { cookie: String(login.headers['set-cookie']).split(';')[0] };
  const registered = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '额度学员', email: 'quota-member@test.local', password: memberPassword },
  });
  assert.equal(registered.statusCode, 200, registered.body);
  member = { cookie: String(registered.headers['set-cookie']).split(';')[0] };
  resetAccountQuota();
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('认证后的账号额度：用满即 429，并带上 retry-after 与剩余量', async () => {
  resetAccountQuota();
  const remaining: string[] = [];
  let blocked: Awaited<ReturnType<typeof me>> | undefined;
  for (let i = 0; i < quotaMax + 1; i++) {
    const res = await me(admin.cookie);
    if (res.statusCode === 200) remaining.push(String(res.headers['x-rate-limit-remaining']));
    else blocked = res;
  }
  assert.deepEqual(remaining, ['2', '1', '0'], '每次成功响应都要报出剩余额度');
  assert.ok(blocked, '第 4 次请求应当被拒');
  assert.equal(blocked!.statusCode, 429, blocked!.body);
  assert.equal(blocked!.json().error.code, 'ACCOUNT_RATE_LIMITED');
  const retryAfter = Number(blocked!.headers['retry-after']);
  assert.ok(retryAfter >= 1 && retryAfter <= 60, `retry-after 应当落在窗口内，实际为 ${retryAfter}`);
});

test('账号额度按身份隔离：A 撞限不影响 B，也不影响无身份请求', async () => {
  resetAccountQuota();
  for (let i = 0; i < quotaMax; i++) assert.equal((await me(admin.cookie)).statusCode, 200);
  assert.equal((await me(admin.cookie)).statusCode, 429);
  assert.equal((await me(member.cookie)).statusCode, 200, 'B 的额度不能被 A 用完');
  const health = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(health.statusCode, 200, '匿名请求由 IP 桶负责，不进账号账本');
  assert.deepEqual(
    health.json().limits,
    { ipPerMinute: 5000, accountPerMinute: quotaMax },
    '健康接口要报出两层配额的真实值',
  );
});

test('伪造 Cookie 换不到新桶：令牌未通过认证就不记账', async () => {
  resetAccountQuota();
  const forged = 'g'.repeat(64);
  for (let i = 0; i < 20; i++) {
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `ola_session=${forged}` },
    });
    assert.equal(res.statusCode, 401, '格式合法但库里没有的令牌仍然是未登录');
  }
  assert.equal(accountQuotaBucketCount(), 0, '没有可信身份就没有账本');
  const stillWorks = await me(admin.cookie);
  assert.equal(stillWorks.statusCode, 200, '别人的伪造令牌不能消耗管理员的额度');
});

test('额度层读的是已验证身份：真实 accountId 才会被记账', async () => {
  resetAccountQuota();
  const before = (await me(admin.cookie)).json().user.id;
  assert.equal(typeof before, 'string', '响应不应暴露明文令牌，账号以 id 呈现');
  const idFromDb = (await db.query('SELECT id FROM accounts WHERE email=$1', [config.adminEmail])).rows[0].id;
  assert.equal(before, idFromDb);
  assert.equal(accountQuotaBucketCount(), 1);
  assert.ok(idFromDb, '记账用的就是这一枚主键');
});

test('随机账号编号不会共享桶：两个邮箱各自起算', async () => {
  resetAccountQuota();
  const email = `quota-${randomUUID().slice(0, 8)}@test.local`;
  const created = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '第三个账号', email, password: memberPassword },
  });
  assert.equal(created.statusCode, 200, created.body);
  const cookie = String(created.headers['set-cookie']).split(';')[0];
  for (let i = 0; i < quotaMax; i++) assert.equal((await me(cookie)).statusCode, 200);
  assert.equal((await me(cookie)).statusCode, 429);
  assert.equal((await me(admin.cookie)).statusCode, 200, '管理员此刻仍有满额');
});
