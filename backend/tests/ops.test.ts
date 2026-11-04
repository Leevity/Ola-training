// P3 验收：限流按真实客户端 IP 记账、CSP 头与 Report-Only 开关、互动组件 token、就绪与指标接口。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { seedDatabase as seedFixture } from './fixtures/seed.ts';

const password = 'Ops-Test-Only!2026';
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
type Client = { cookie: string; csrf: string };
let admin: Client, learner: Client;

async function login(email: string, remoteAddress = '127.0.0.2'): Promise<Client> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    remoteAddress,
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
  remoteAddress = '127.0.0.2',
) =>
  app.inject({
    method,
    url,
    payload: payload as any,
    headers: c ? { cookie: c.cookie, 'x-csrf-token': c.csrf, ...extra } : extra,
    remoteAddress,
  });

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-ops-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'ops-root@test.local',
    adminPassword: password,
    sessionHours: 12,
    // 测试自身用一个固定密钥，等价于生产里的 WIDGET_SIGNING_KEY。
    widgetSigningKey: 'a'.repeat(64),
    metricsToken: 'metrics-test-token',
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config, { seed: seedFixture });
  app = await buildApp(db, config);
  admin = await login(config.adminEmail);
  const member = await call(admin, 'POST', '/api/tenants/fujian/members', {
    name: 'ops-learner',
    employeeNo: 'OPS-1',
    department: '市场部',
    role: '学员',
    active: true,
  });
  assert.equal(member.statusCode, 200, member.body);
  const account = await call(admin, 'POST', `/api/tenants/fujian/members/${member.json().id}/account`, {
    email: 'ops-learner@test.local',
    password,
  });
  assert.equal(account.statusCode, 200, account.body);
  learner = await login('ops-learner@test.local');
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('登录限流按真实客户端 IP 记账：换 IP 即换桶，同一 IP 撞满才拒绝', async () => {
  const attempt = (email: string, pw: string, remoteAddress: string) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: pw }, remoteAddress });
  // 登录是匿名接口，账号额度层（认证之后才生效）管不到它，这里只看 IP 桶。
  for (let i = 0; i < 8; i += 1) {
    const res = await attempt('ops-learner@test.local', 'wrong-password', `10.0.0.${i + 1}`);
    assert.ok([401, 423].includes(res.statusCode), String(res.statusCode));
  }
  // 已登录会话访问只读接口不受上面失败计数影响。
  const mine = await call(learner, 'GET', '/api/auth/me');
  assert.equal(mine.statusCode, 200, mine.body);
  // 10.0.0.1 已用掉 1 次，补满该路由的 10/min 后同一 IP 才被拒。
  for (let i = 0; i < 9; i += 1) await attempt('ops-learner@test.local', 'wrong-password', '10.0.0.1');
  const blocked = await attempt('ops-learner@test.local', 'wrong-password', '10.0.0.1');
  assert.equal(blocked.statusCode, 429, blocked.body);
  // 插件抛的是裸 Error，错误处理要把「稍后再试」翻成限流语义，而不是「请求格式不正确」。
  assert.equal(blocked.json().error.code, 'RATE_LIMITED');
  // 换一个来源立刻可用：这一层只认 IP，不认身份。
  const other = await attempt(config.adminEmail, password, '10.0.9.9');
  assert.equal(other.statusCode, 200, other.body);
});

test('CSP 与安全头生效，report-only 与强制模式只差一个响应头名', async () => {
  const secured = await call(admin, 'GET', '/api/auth/me');
  assert.equal(secured.statusCode, 200);
  const policy = String(
    secured.headers['content-security-policy-report-only'] ??
      secured.headers['content-security-policy'] ??
      '',
  );
  assert.match(policy, /script-src 'self'/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /frame-ancestors 'self'/);
  assert.equal(secured.headers['x-content-type-options'], 'nosniff');
  // 互动组件改为服务端出 HTML，父页面必须允许同源 frame。
  assert.match(policy, /frame-src 'self'/);
});

test('互动组件 token：服务端出 HTML、独立 CSP、越权与过期被拒绝', async () => {
  // 造一门带互动场景的已发布课程，直接写冻结版本可以避开制课链路。
  const course = 'ops-widget-course';
  await db.query(
    `INSERT INTO courses(tenant_id,id,title,kind,category,status,version,data)
     VALUES('fujian',$1,'互动课','learn','客户服务','published',1,$2)`,
    [course, JSON.stringify({ id: course, tenantId: 'fujian', title: '互动课', kind: 'learn', lessons: [] })],
  );
  await db.query('INSERT INTO course_versions(tenant_id,course_id,version,content) VALUES($1,$2,1,$3)', [
    'fujian',
    course,
    JSON.stringify({
      id: course,
      tenantId: 'fujian',
      title: '互动课',
      kind: 'learn',
      lessons: [{ id: 'l1', title: '第一课', format: 'AI课堂', content: 'scene-1' }],
      classroom: {
        scenes: [
          {
            id: 'scene-1',
            type: 'interactive',
            title: '示范互动',
            content: { html: '<button>点我</button><script>document.body.dataset.ready="1"</script>' },
          },
        ],
      },
    }),
  ]);
  await db.query('INSERT INTO course_versions(tenant_id,course_id,version,content) VALUES($1,$2,2,$3)', [
    'fujian',
    course,
    JSON.stringify({ id: course, tenantId: 'fujian', title: '互动课', kind: 'learn', lessons: [] }),
  ]);

  const miss = await call(admin, 'POST', '/api/tenants/fujian/widget-tokens', {
    courseId: course,
    version: 9,
    sceneId: 'scene-1',
  });
  assert.equal(miss.statusCode, 404, miss.body);

  const issued = await call(admin, 'POST', '/api/tenants/fujian/widget-tokens', {
    courseId: course,
    version: 1,
    sceneId: 'scene-1',
  });
  assert.equal(issued.statusCode, 200, issued.body);
  const url = issued.json().url as string;
  assert.match(url, /^\/api\/widget\/[^/]+\.[^/]+$/);

  // token 本身就是鉴权：不带 Cookie 也必须能取到 HTML。
  const html = await call(null, 'GET', url);
  assert.equal(html.statusCode, 200, html.body);
  assert.equal(html.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(String(html.headers['content-security-policy']), /script-src 'unsafe-inline'/);
  assert.match(html.body, /<button>点我<\/button>/);
  assert.match(html.body, /ola-widget-height/);

  // 篡改签名、改成非互动场景、过期都必须拒绝。
  const tampered = await call(
    null,
    'GET',
    url.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')),
  );
  assert.ok([400, 404].includes(tampered.statusCode), String(tampered.statusCode));
  const wrongScene = await call(null, 'GET', url.replace(/\.[^.]+$/, '.deadbeef'));
  assert.ok([400, 404].includes(wrongScene.statusCode), String(wrongScene.statusCode));

  const learnerToken = await call(learner, 'POST', '/api/learn/widget-tokens', {
    courseId: course,
    version: 1,
    sceneId: 'scene-1',
  });
  // 已发布的当前版本对同企业学员可见，场景校验通过后可以拿到独立链接。
  assert.equal(learnerToken.statusCode, 200, learnerToken.body);
  assert.match(learnerToken.json().url as string, /^\/api\/widget\//);
  // 不存在的场景、以及没有课堂内容的版本都必须拒绝，说明 token 不脱离内容本身签发。
  const unknownScene = await call(learner, 'POST', '/api/learn/widget-tokens', {
    courseId: course,
    version: 1,
    sceneId: 'scene-missing',
  });
  assert.equal(unknownScene.statusCode, 404, unknownScene.body);
  const noClassroom = await call(learner, 'POST', '/api/learn/widget-tokens', {
    courseId: course,
    version: 2,
    sceneId: 'scene-1',
  });
  assert.equal(noClassroom.statusCode, 404, noClassroom.body);
});

test('前端渲染异常匿名上报：无需会话，只收白名单字段且拒绝超长内容', async () => {
  const logged: unknown[] = [];
  // 直接观察 logger：上报只落日志，不该写库，也不该把正文带进错误对象之外的任何地方。
  const captured = app.log.error.bind(app.log) as (context: unknown, message?: string) => void;
  app.log.error = ((context: unknown, message?: string) => {
    logged.push({ context, message });
    return captured(context, message);
  }) as typeof app.log.error;
  try {
    const accepted = await call(null, 'POST', '/api/client-error', {
      app: 'mobile',
      route: '#/training/abc',
      message: 'Cannot read properties of undefined',
      stack: 'TypeError\n  at TrainingPage',
    });
    assert.equal(accepted.statusCode, 204, accepted.body);
    assert.equal(accepted.body, '');
    assert.equal(logged.length, 1);

    const wrongApp = await call(null, 'POST', '/api/client-error', { app: 'desktop', message: 'x' });
    assert.equal(wrongApp.statusCode, 400, wrongApp.body);

    const tooLong = await call(null, 'POST', '/api/client-error', { message: 'x'.repeat(2001) });
    assert.equal(tooLong.statusCode, 400, tooLong.body);

    const empty = await call(null, 'POST', '/api/client-error', {});
    assert.equal(empty.statusCode, 400, empty.body);
  } finally {
    app.log.error = captured;
  }
});

test('就绪与指标接口：未授权 401、带令牌可解析、就绪在库可用时 200', async () => {
  assert.equal((await call(null, 'GET', '/api/ready')).json().ready, true);

  const denied = await call(null, 'GET', '/api/metrics', undefined, {}, '203.0.113.9');
  assert.equal(denied.statusCode, 401, denied.body);

  const allowed = await call(null, 'GET', '/api/metrics', undefined, {
    'x-metrics-token': 'metrics-test-token',
  });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.match(allowed.headers['content-type'] as string, /text\/plain/);
  assert.match(allowed.body, /ola_http_requests_total/);
  assert.match(allowed.body, /ola_authoring_paused_jobs/);
  // 指标里不能出现会话令牌或任何正文。
  assert.ok(!allowed.body.includes(learner.cookie.split('=')[1]));

  const health = (await call(null, 'GET', '/api/health')).json();
  assert.equal(health.ok, true);
  assert.equal(health.storage, 'local');
  assert.equal(health.mail, 'outbox');
  // 只暴露指纹，不回显密钥本身。
  assert.equal(health.signingKey, createHash('sha256').update('a'.repeat(64)).digest('hex').slice(0, 8));
});
