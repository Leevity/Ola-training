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
import { cspDirectives, pageCspPolicy } from '../src/csp.ts';
import { widgetCsp } from '../../shared/widget-frame.ts';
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
  // 指令表与文档页共用一份；差别只在 API 响应不收违规报告。
  assert.doesNotMatch(policy, /report-uri/);
  // helmet 会按自己的顺序输出并补默认项，所以这里比的是「表里的每一条都在」，不是整串相等。
  for (const [name, sources] of Object.entries(cspDirectives()))
    assert.ok(policy.includes(`${name} ${sources.join(' ')}`), `helmet 没按表下发 ${name}`);
  assert.doesNotMatch(
    pageCspPolicy(),
    /upgrade-insecure-requests/,
    '文档页不能带它：内网 http 部署一转强制就整站白屏',
  );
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
  // 组件文档只应该有一份 CSP：helmet 在 onRequest 就写了全局头，不摘干净的话，
  // `CSP_ENFORCE=1` 那天同一文档上会有两条生效策略取交集，组件脚本与高度上报一起被拦。
  assert.equal(html.headers['content-security-policy-report-only'], undefined);
  assert.equal(typeof html.headers['content-security-policy'], 'string');
  assert.equal(String(html.headers['content-security-policy']), widgetCsp());
  assert.match(widgetCsp(), /script-src 'unsafe-inline'/);
  assert.match(widgetCsp(), /connect-src 'none'/);
  // meta 与响应头同源：两份策略出自同一个函数，改一处不会漏另一处。
  assert.match(
    html.body,
    new RegExp(
      `http-equiv="Content-Security-Policy" content="${widgetCsp().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`,
    ),
  );
  assert.match(html.body, /<button>点我<\/button>/);
  assert.match(html.body, /ola-widget-height/);

  // 篡改签名、改成非互动场景、过期都必须拒绝。
  // 这里翻的是 mac 的**第一个**字符而不是最后一个：base64url 解码会丢掉末位字符的低 2 位，
  // `...A`/`...B` 解出同一串字节，改末位在约 1/4 的签名上根本改不出差别（上一轮 CI 就是这样
  // 偶发地红在这条断言上）。末位的等价写法由 `verify()` 的规范编码检查单独拒绝，见下面两例。
  const macOf = (link: string) => link.slice(link.lastIndexOf('.') + 1);
  const flipFirst = (link: string) => {
    const head = link.slice(0, link.lastIndexOf('.') + 1);
    const mac = macOf(link);
    return `${head}${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`;
  };
  const tampered = await call(null, 'GET', flipFirst(url));
  assert.equal(tampered.statusCode, 400, String(tampered.statusCode));
  // 追加一段：解构取前两段的话它会被静默丢掉，同一个 token 就有了无限种 URL 写法。
  const suffixed = await call(null, 'GET', `${url}.deadbeef`);
  assert.equal(suffixed.statusCode, 400, String(suffixed.statusCode));
  // 末位等价写法：与规范 mac 解出完全相同的字节，却必须被拒——否则「签名被改过」这件事
  // 在日志与缓存键上是看不出来的。
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const lastIndex = ALPHABET.indexOf(macOf(url).slice(-1));
  const nonCanonical = `${url.slice(0, -1)}${ALPHABET[Math.floor(lastIndex / 4) * 4 + (((lastIndex % 4) + 1) % 4)]}`;
  assert.equal(
    Buffer.from(macOf(nonCanonical), 'base64url').equals(Buffer.from(macOf(url), 'base64url')),
    true,
    '构造用例失败：末位换字符必须解出同一串字节',
  );
  assert.notEqual(nonCanonical, url);
  const rewritten = await call(null, 'GET', nonCanonical);
  assert.equal(rewritten.statusCode, 400, String(rewritten.statusCode));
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

test('CSP 违规上报：匿名可调、两种格式都收、只落日志且带进指标', async () => {
  const logged: unknown[] = [];
  const captured = app.log.warn.bind(app.log) as (context: unknown, message?: string) => void;
  app.log.warn = ((context: unknown, message?: string) => {
    logged.push({ context, message });
    return captured(context, message);
  }) as typeof app.log.warn;
  // 这一串单独占一个 IP：下面的限流用例会把这个桶打满，不能污染其他用例。
  const ip = '198.51.100.77';
  const report = (
    body: unknown,
    type = 'application/csp-report',
    address = ip,
    headers: Record<string, string> = {},
  ) => call(null, 'POST', '/api/csp-report', body, { 'content-type': type, ...headers }, address);
  try {
    // 浏览器发的是 application/csp-report，不在 Fastify 内建 JSON 解析里；没登记解析器这里是 415。
    const legacy = await report(
      JSON.stringify({
        'csp-report': {
          'document-uri': 'https://admin.example.com/#/courses',
          'effective-directive': "script-src 'self'",
          'blocked-url': 'https://evil.example.com/x.js',
          'original-policy': 'script-src https://evil.example.com/secret-page-token',
          sample: '<script>偷一段课件正文</script>',
        },
      }),
    );
    assert.equal(legacy.statusCode, 204, legacy.body);
    assert.equal(legacy.body, '');
    // 不带 Cookie 也能上报：报告常常就发生在登录页与会话失效后。
    assert.equal(logged.length, 1);
    const entry = (logged[0] as { context: { cspViolations: Record<string, unknown>[] } }).context
      .cspViolations[0];
    assert.equal(entry.directive, 'script-src');
    assert.equal(entry.blockedUrl, 'https://evil.example.com/x.js');
    // 策略与正文片段都不留全份：original-policy 根本不进日志，sample 压成一行。
    assert.deepEqual(Object.keys(entry).sort(), ['blockedUrl', 'directive', 'documentUri', 'sample']);
    assert.doesNotMatch(JSON.stringify(logged[0]), /secret-page-token/);

    // Reporting API：数组 + 驼峰键名，将来浏览器换格式不能静默丢报告。
    const batch = await report(
      JSON.stringify([
        {
          type: 'csp-violation',
          body: { documentURL: 'https://a.example.com/', effectiveDirective: 'connect-src' },
        },
        { type: 'deprecation', body: { effectiveDirective: 'script-src' } },
      ]),
      'application/reports+json',
    );
    assert.equal(batch.statusCode, 204, batch.body);
    assert.equal((logged[1] as { context: { cspViolations: unknown[] } }).context.cspViolations.length, 1);

    // 组件文档的地址就是签名 token，不能进日志。
    const widgetUrl = await report(
      JSON.stringify({
        'csp-report': {
          'document-uri': 'https://api.example.com/api/widget/aaa.bbb',
          'effective-directive': 'script-src',
        },
      }),
    );
    assert.equal(widgetUrl.statusCode, 204, widgetUrl.body);
    assert.match(JSON.stringify(logged[2]), /\/api\/widget\/\[redacted\]/);
    assert.doesNotMatch(JSON.stringify(logged[2]), /aaa\.bbb/);

    assert.equal(
      (await report(JSON.stringify({ 'csp-report': { 'effective-directive': 'made-up-src' } }))).statusCode,
      400,
    );
    assert.equal((await report('not json at all')).statusCode, 400);
    assert.equal((await report(JSON.stringify({}))).statusCode, 400);
    // 组件文档在 `sandbox="allow-scripts"` 的不透明源里，它的报告只会带 `Origin: null`。
    // 这一条不能按跨站拦掉：否则指标永远为零，而真实原因是报告被 Origin 白名单吃了。
    const opaque = await report(
      JSON.stringify({
        'csp-report': {
          'document-uri': 'https://a.example.com/api/widget/x.y',
          'effective-directive': 'media-src',
        },
      }),
      'application/csp-report',
      ip,
      { origin: 'null' },
    );
    assert.equal(opaque.statusCode, 204, opaque.body);
    // 陌生源仍然拒绝，登录也一样：Origin 白名单防的是登录 CSRF，不因上报口而放宽。
    const stranger = await report(
      JSON.stringify({ 'csp-report': { 'effective-directive': 'media-src' } }),
      'application/csp-report',
      ip,
      { origin: 'https://evil.example' },
    );
    assert.equal(stranger.statusCode, 403, stranger.body);
    const loginFromNull = await call(
      null,
      'POST',
      '/api/auth/login',
      { email: 'ops-learner@test.local', password: 'x' },
      { origin: 'null' },
    );
    assert.equal(loginFromNull.statusCode, 403, loginFromNull.body);
    // 64KB 上限：报告本身几百字节，超出的只可能是有人在拿它当外发通道。
    const huge = await report(
      JSON.stringify({
        'csp-report': { 'effective-directive': 'script-src', sample: 'x'.repeat(70 * 1024) },
      }),
    );
    assert.equal(huge.statusCode, 413, huge.body);

    const metrics = await call(
      null,
      'GET',
      '/api/metrics',
      undefined,
      { 'x-metrics-token': 'metrics-test-token' },
      ip,
    );
    assert.equal(metrics.statusCode, 200, metrics.body);
    // 转强制的唯一判据是这张表，不是「感觉没问题」。
    assert.match(metrics.body, /ola_csp_violations_total\{directive="script-src"\} 2/);
    assert.match(metrics.body, /ola_csp_violations_total\{directive="connect-src"\} 1/);
  } finally {
    app.log.warn = captured;
  }
  // 违规风暴：这一层按 IP 限，超过 60 条/分钟就拒绝，避免上报口本身变成放大点。
  const flood = JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src' } });
  let accepted = 0;
  let blocked = 0;
  for (let i = 0; i < 60; i += 1) {
    const res = await report(flood);
    if (res.statusCode === 429) {
      blocked = 429;
      break;
    }
    assert.equal(res.statusCode, 204, res.body);
    accepted += 1;
  }
  assert.equal(blocked, 429, '上报口没有按 IP 限流');
  // 每分钟最多 60 次：前面已有 7 次（4 次故意失败），所以这里必然少于 60 次才撞墙。
  assert.ok(accepted <= 60 && accepted > 45, `实际接受 ${accepted} 次`);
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
