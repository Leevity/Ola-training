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

const password = 'Test-Only!Starter-2026';
let rootDir: string,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  store: TestDatabase;

type Client = { cookie: string; csrf: string };
async function call(c: Client, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as Record<string, unknown> | undefined,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
  });
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-starter-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    dataDir: rootDir,
    adminEmail: 'root@starter.local',
    adminPassword: password,
    sessionHours: 12,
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

test('个人空间会话回传 csrf 与租户上下文，新组织可幂等导入示例课程包', async () => {
  const adminRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'root@starter.local', password },
  });
  assert.equal(adminRes.statusCode, 200);
  const admin: Client = {
    cookie: String(adminRes.headers['set-cookie']).split(';')[0],
    csrf: adminRes.json().csrf,
  };

  const meRes = await call(admin, 'GET', '/api/accounts/me');
  assert.equal(meRes.statusCode, 200);
  const meBody = meRes.json();
  assert.equal(meBody.csrf, admin.csrf);
  assert.equal(typeof meBody.session?.tenantId, 'string');

  const regRes = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '林馆长', email: 'owner@starter.local', password },
  });
  assert.equal(regRes.statusCode, 200);
  const owner: Client = {
    cookie: String(regRes.headers['set-cookie']).split(';')[0],
    csrf: regRes.json().csrf,
  };

  const appRes = await call(owner, 'POST', '/api/org-applications', {
    name: '星火示范企业',
    industry: '企业服务',
    description: '测试示例包导入',
    reason: '新组织冷启动验收',
  });
  assert.equal(appRes.statusCode, 200, appRes.body);
  const reviewRes = await call(admin, 'POST', `/api/platform/org-applications/${appRes.json().id}/review`, {
    approved: true,
    comment: '同意',
  });
  assert.equal(reviewRes.statusCode, 200, reviewRes.body);
  const orgId = reviewRes.json().orgId as string;
  assert.ok(orgId);

  const outsiderReg = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '路人甲', email: 'outsider@starter.local', password },
  });
  const outsider: Client = {
    cookie: String(outsiderReg.headers['set-cookie']).split(';')[0],
    csrf: outsiderReg.json().csrf,
  };
  assert.equal((await call(outsider, 'POST', `/api/orgs/${orgId}/starter-pack`, {})).statusCode, 403);

  const first = await call(owner, 'POST', `/api/orgs/${orgId}/starter-pack`, {});
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { imported: true, courses: 3, questions: 4, knowledge: 1 });

  const second = await call(owner, 'POST', `/api/orgs/${orgId}/starter-pack`, {});
  assert.equal(second.statusCode, 200, second.body);
  assert.deepEqual(second.json(), { imported: false, courses: 0, questions: 0, knowledge: 0 });

  const coursesRes = await call(owner, 'GET', `/api/orgs/${orgId}/courses`);
  assert.equal(coursesRes.statusCode, 200);
  const items = coursesRes.json().items as {
    kind: string;
    status: string;
    classroom?: { scenes: unknown[] };
  }[];
  assert.equal(items.length, 3);
  assert.ok(items.every((c) => c.status === 'published'));
  const learn = items.find((c) => c.kind === 'learn');
  assert.equal(learn?.classroom?.scenes.length, 2);
});
