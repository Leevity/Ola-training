// P4 验收：bootstrap 瘦身、正文按需接口、列表服务端分页、查询数不随课程/任务数量增长。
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
import { prepareSearch } from '../src/search.ts';
import { seedDatabase as seedFixture } from './fixtures/seed.ts';

const password = 'Perf-Test-Only!2026';
let rootDir: string;
let store: TestDatabase;
let raw: Database;
let db: Database;
let app: Awaited<ReturnType<typeof buildApp>>;
let config: Config;
type Client = { cookie: string; csrf: string };
let admin: Client;
let learner: Client;

/** 包一层计数：路由拿到的 db 就是它，统计一次请求内实际发出的 SQL 条数。 */
function counting(source: Database) {
  const state = { count: 0 };
  const wrapped: Database = {
    ...source,
    query: ((sql: string, params?: unknown[]) => {
      state.count += 1;
      return source.query(sql, params);
    }) as Database['query'],
  };
  return { db: wrapped, state };
}

async function login(email: string): Promise<Client> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    remoteAddress: '127.0.0.3',
  });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: String(res.headers['set-cookie']).split(';')[0], csrf: res.json().csrf };
}

const call = (
  c: Client | null,
  method: 'GET' | 'POST',
  url: string,
  payload?: unknown,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    payload: payload as any,
    headers: c ? { cookie: c.cookie, 'x-csrf-token': c.csrf, ...extra } : extra,
    remoteAddress: '127.0.0.3',
  });

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-perf-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'perf-root@test.local',
    adminPassword: password,
    sessionHours: 12,
    widgetSigningKey: 'b'.repeat(64),
  };
  store = await testDatabase(rootDir);
  raw = await store.open();
  await initialize(raw, config, { seed: seedFixture });
  db = raw;
  app = await buildApp(db, config);
  admin = await login(config.adminEmail);

  const member = await call(admin, 'POST', '/api/tenants/fujian/members', {
    name: 'perf-learner',
    employeeNo: 'PERF-1',
    department: '市场部',
    role: '学员',
    active: true,
  });
  assert.equal(member.statusCode, 200, member.body);
  const account = await call(admin, 'POST', `/api/tenants/fujian/members/${member.json().id}/account`, {
    email: 'perf-learner@test.local',
    password,
  });
  assert.equal(account.statusCode, 200, account.body);
  learner = await login('perf-learner@test.local');
});

after(async () => {
  await app.close();
  await raw.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('bootstrap 不下发资料正文：列表只有 textLength，超大正文也不放大响应体', async () => {
  const before = await call(admin, 'GET', '/api/bootstrap');
  assert.equal(before.statusCode, 200, before.body);
  const rows = before.json().db.knowledge as { text?: string; textLength?: number }[];
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.text, undefined);
    assert.ok(Number(row.textLength) > 0);
  }
  const small = before.body.length;

  // 500K 字符的正文在旧实现里会让响应体直接膨胀到 1MB 以上。
  await raw.query(
    "INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status,text_content) VALUES('big-doc','fujian','超大资料.md','业务资料',1,'text/markdown','ready',$1)",
    ['客'.repeat(500000)],
  );
  const afterBody = await call(admin, 'GET', '/api/bootstrap');
  assert.equal(afterBody.statusCode, 200);
  assert.ok(
    afterBody.body.length - small < 2000,
    `bootstrap 体积应基本不变：${small} → ${afterBody.body.length}`,
  );
  const big = (afterBody.json().db.knowledge as { id: string; text?: string; textLength: number }[]).find(
    (row) => row.id === 'big-doc',
  );
  assert.equal(big?.text, undefined);
  assert.equal(big?.textLength, 500000);
});

test('正文按需读取：缓存禁用、内容与字符数一致、仅内容角色可读', async () => {
  const res = await call(admin, 'GET', '/api/tenants/fujian/knowledge/fujian-k1/content');
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = res.json();
  assert.equal(body.id, 'fujian-k1');
  assert.ok(body.text.includes('客户服务标准话术'));
  assert.equal(body.textLength, body.text.length);

  const denied = await call(learner, 'GET', '/api/tenants/fujian/knowledge/fujian-k1/content');
  assert.equal(denied.statusCode, 403, denied.body);
});

test('列表分页：total 与筛选一起作用，limit/offset 有上限', async () => {
  const first = await call(admin, 'GET', '/api/tenants/fujian/members?limit=3&offset=0');
  assert.equal(first.statusCode, 200, first.body);
  const page = first.json();
  assert.equal(page.items.length, 3);
  assert.equal(page.limit, 3);
  assert.equal(page.offset, 0);
  assert.ok(page.total >= 9);

  const second = await call(admin, 'GET', '/api/tenants/fujian/members?limit=3&offset=3');
  assert.deepEqual(
    second.json().items.map((m: { id: string }) => m.id),
    (await call(admin, 'GET', '/api/tenants/fujian/members?limit=6&offset=0'))
      .json()
      .items.slice(3, 6)
      .map((m: { id: string }) => m.id),
  );

  const filtered = await call(admin, 'GET', '/api/tenants/fujian/members?status=inactive&limit=50');
  assert.equal(filtered.statusCode, 200, filtered.body);
  assert.ok(filtered.json().items.every((m: { active: boolean }) => m.active === false));
  assert.ok(filtered.json().total < page.total);

  const knowledge = await call(admin, 'GET', '/api/tenants/fujian/knowledge?limit=1&offset=0');
  assert.equal(knowledge.statusCode, 200, knowledge.body);
  assert.equal(knowledge.json().items.length, 1);
  assert.equal(knowledge.json().items[0].text, undefined);
  assert.ok(knowledge.json().total >= 2);

  const questions = await call(admin, 'GET', '/api/tenants/fujian/questions?courseId=fujian-c3&limit=2');
  assert.equal(questions.statusCode, 200, questions.body);
  assert.equal(questions.json().total, 3);
  assert.equal(questions.json().items.length, 2);
  assert.ok(questions.json().items.every((q: { courseId: string }) => q.courseId === 'fujian-c3'));

  const audit = await call(admin, 'GET', '/api/tenants/fujian/audit?limit=1&offset=0');
  assert.equal(audit.statusCode, 200, audit.body);
  assert.equal(audit.json().items.length, 1);
  assert.ok(audit.json().total >= 2);
  assert.match(audit.json().items[0].at, /^\d{4}-\d{2}-\d{2}T/);

  const tooLarge = await call(admin, 'GET', '/api/tenants/fujian/members?limit=501');
  assert.equal(tooLarge.statusCode, 400, tooLarge.body);
});

test('概述接口的查询数不随课程与任务数量线性增长', async () => {
  // 20 门课程、30 个任务（旧实现每门课/每个任务各查一次，量级在 70 次以上）。
  for (let i = 0; i < 20; i += 1) {
    const courseId = `perf-c${i}`;
    const content = {
      id: courseId,
      tenantId: 'fujian',
      title: `压测课程 ${i}`,
      kind: 'learn',
      category: '客户服务',
      status: 'published',
      version: 1,
      lessons: [{ id: 'l1', title: '第一课', format: '文档', content: '内容' }],
      knowledgeIds: [],
      updatedAt: '2026-10-20T00:00:00.000Z',
    };
    await raw.query(
      "INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data) VALUES($1,'fujian',$2,'learn','客户服务','published',1,$3)",
      [courseId, content.title, JSON.stringify(content)],
    );
    await raw.query('INSERT INTO course_versions(tenant_id,course_id,version,content) VALUES($1,$2,1,$3)', [
      'fujian',
      courseId,
      JSON.stringify(content),
    ]);
  }
  const memberId = (
    await raw.query("SELECT id FROM members WHERE tenant_id='fujian' AND name='perf-learner'")
  ).rows[0].id;
  for (let i = 0; i < 30; i += 1) {
    const taskId = `perf-t${i}`;
    await raw.query(
      "INSERT INTO tasks(id,tenant_id,title,description,start_date,due_date,status,sequential,assigned_at) VALUES($1,'fujian',$2,'',CURRENT_DATE-1,CURRENT_DATE+30,'published',FALSE,now())",
      [taskId, `压测任务 ${i}`],
    );
    await raw.query(
      "INSERT INTO task_items(tenant_id,task_id,course_id,course_version,position) VALUES('fujian',$1,$2,1,0)",
      [taskId, `perf-c${i % 20}`],
    );
    await raw.query('INSERT INTO assignments(tenant_id,task_id,member_id) VALUES($1,$2,$3)', [
      'fujian',
      taskId,
      memberId,
    ]);
  }

  const counted = counting(raw);
  const countedApp = await buildApp(counted.db, config);
  try {
    const res = await countedApp.inject({
      method: 'GET',
      url: '/api/learn/overview',
      headers: { cookie: learner.cookie },
      remoteAddress: '127.0.0.3',
    });
    assert.equal(res.statusCode, 200, res.body);
    const taskCount = (res.json().tasks as unknown[]).length;
    assert.ok(taskCount >= 30, String(taskCount));
    // 认证 2 条 + 概述固定若干条；上限取 24 足以拦住任何一次"每课/每任务一次查询"的回归。
    assert.ok(counted.state.count <= 24, `查询数 ${counted.state.count} 超出预期`);
  } finally {
    await countedApp.close();
  }
});

test('训练与考试记录按页读取：total 准确、状态筛选支持排除、越权拿不到他人记录', async () => {
  const memberId = (
    await raw.query("SELECT id FROM members WHERE tenant_id='fujian' AND name='perf-learner'")
  ).rows[0].id;
  // 55 条训练 + 55 份答卷，超过工作台首屏的 50 条，必须靠分页补齐。
  for (let i = 0; i < 55; i += 1) {
    await raw.query(
      "INSERT INTO training_sessions(id,tenant_id,member_id,course_id,course_version,status,score,created_at) VALUES($1,'fujian',$2,'fujian-c2',1,$3,$4,now()-($5||' minutes')::interval)",
      [`perf-train-${i}`, memberId, i < 3 ? 'active' : 'completed', 80, String(i)],
    );
    await raw.query(
      "INSERT INTO exam_attempts(id,tenant_id,member_id,course_id,course_version,paper,status,score,passed,started_at,expires_at) VALUES($1,'fujian',$2,'fujian-c3',1,$3,$4,$5,TRUE,now()-($6||' minutes')::interval,now()+interval '1 hour')",
      [
        `perf-exam-${i}`,
        memberId,
        JSON.stringify({ questions: [], passScore: 60 }),
        // 同一课程版本只允许一份进行中的答卷（exam_single_active）。
        i < 1 ? 'active' : 'graded',
        90,
        String(i),
      ],
    );
  }

  const first = await call(learner, 'GET', '/api/learn/training?limit=20');
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().items.length, 20);
  assert.equal(first.json().total, 55);
  assert.ok(first.json().items.every((row: { title?: string }) => row.title === '新客接待模拟训练'));

  const second = await call(learner, 'GET', '/api/learn/training?limit=20&offset=20');
  assert.notEqual(second.json().items[0].id, first.json().items[0].id);
  const rest = await call(learner, 'GET', '/api/learn/training?limit=200&offset=40');
  assert.equal(rest.json().items.length, 15);

  const active = await call(learner, 'GET', '/api/learn/training?status=active');
  assert.equal(active.json().total, 3);
  const submitted = await call(learner, 'GET', '/api/learn/training?status=-active');
  assert.equal(submitted.json().total, 52);
  assert.ok(submitted.json().items.every((row: { status: string }) => row.status !== 'active'));

  const exams = await call(learner, 'GET', '/api/learn/attempts?limit=10');
  assert.equal(exams.statusCode, 200, exams.body);
  assert.equal(exams.json().total, 55);
  assert.equal(exams.json().limit, 10);
  assert.equal(exams.json().offset, 0);
  assert.equal((await call(learner, 'GET', '/api/learn/attempts?status=active')).json().total, 1);
  assert.equal((await call(learner, 'GET', '/api/learn/attempts?status=-active')).json().total, 54);

  const other = await call(admin, 'GET', '/api/learn/training?limit=5');
  assert.equal(other.statusCode, 200, other.body);
  assert.equal(other.json().total, 0, '管理员的记录页只返回本人记录');

  const tooLarge = await call(learner, 'GET', '/api/learn/training?limit=501');
  assert.equal(tooLarge.statusCode, 400, tooLarge.body);

  // 工作台只带最近 50 条，但累计统计必须是服务端算的全量。
  const overview = await call(learner, 'GET', '/api/learn/overview');
  assert.equal(overview.statusCode, 200, overview.body);
  assert.ok(overview.json().training.length <= 50);
  assert.deepEqual(overview.json().stats, { training: 52, passedExams: 54 });
});

test('检索索引按数据库能力选择路径，且不阻断启动', async () => {
  // PGlite 没有 pg_trgm，必须退回 ILIKE；PostgreSQL 建索引成功时返回 true。
  assert.equal(await prepareSearch(raw), raw.kind === 'postgres');
  const health = await call(null, 'GET', '/api/health');
  assert.equal(health.statusCode, 200, health.body);
});
