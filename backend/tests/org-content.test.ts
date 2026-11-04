// P2 验收：组织端知识上传 → 解析 → 课程引用 → 发布 → 被引用资料不能归档。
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
import { membershipsOf } from '../src/orgs.ts';

let rootDir: string,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  store: TestDatabase,
  headers: Record<string, string>,
  orgId: string;

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-org-content-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    dataDir: rootDir,
    adminEmail: 'root@test.local',
    adminPassword: 'Test-Only!Org-Content-2026',
    sessionHours: 12,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: config.adminEmail, password: config.adminPassword },
  });
  assert.equal(login.statusCode, 200, login.body);
  headers = {
    cookie: String(login.headers['set-cookie']).split(';')[0],
    'x-csrf-token': login.json().csrf,
  };
  // 空库没有迁移回填的组织，先由平台开通一个企业（同时建组织与 owner 成员），平台超管据此进入组织端。
  const created = await app.inject({
    method: 'POST',
    url: '/api/platform/tenants',
    headers,
    payload: { name: '苏州云链', shortName: '云链', description: '测试组织', departments: ['市场部'] },
  });
  assert.equal(created.statusCode, 200, created.body);
  orgId = created.json().id as string;
});
after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

const org = (path: string) => `/api/orgs/${orgId}${path}`;

test('组织端知识上传解析、课程引用发布与归档保护', async () => {
  const boundary = '----ola-org-content';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="category"\r\n\r\n业务资料\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="huashu.txt"\r\nContent-Type: text/plain\r\n\r\n`,
    ),
    Buffer.from('开场白：您好，很高兴为您服务。\n结束语：还有其它问题吗？', 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const upload = await app.inject({
    method: 'POST',
    url: org('/knowledge'),
    headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  assert.equal(upload.statusCode, 200, upload.body);
  const fileId = upload.json().id as string;

  const parsed = await app.inject({
    method: 'POST',
    url: org(`/knowledge/${fileId}/parse`),
    headers,
    payload: {},
  });
  assert.equal(parsed.statusCode, 200, parsed.body);
  assert.equal(parsed.json().status, 'ready');

  const listed = await app.inject({ method: 'GET', url: org('/knowledge?status=ready'), headers });
  assert.equal(listed.statusCode, 200, listed.body);
  assert.ok(listed.json().items.some((item: { id: string }) => item.id === fileId));

  const categories = await app.inject({ method: 'GET', url: org('/knowledge-categories'), headers });
  assert.equal(categories.statusCode, 200, categories.body);
  assert.ok(categories.json().items.some((item: { name: string }) => item.name === '业务资料'));

  const renamed = await app.inject({
    method: 'PUT',
    url: org(`/knowledge/${fileId}`),
    headers,
    payload: { name: '客服话术', category: '标准话术' },
  });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().category, '标准话术');

  const created = await app.inject({
    method: 'POST',
    url: org('/courses'),
    headers,
    payload: {
      title: '客服入门',
      kind: 'learn',
      category: '入职培训',
      summary: '话术与流程',
      cover: '/assets/ola-app-icon.png',
      duration: 15,
      requirement: '掌握开场与结束语',
      knowledgeIds: [fileId],
      audience: { mode: 'enterprise', memberIds: [], departments: [] },
      trainingMode: '人机训练',
      role: '客服专员',
      objective: '能独立完成一次客服接待',
      rubric: '',
      examPass: 60,
      examMinutes: 30,
      examAttempts: 2,
      lessons: [
        { id: 'l1', title: '开场白', format: '文档', content: '您好，很高兴为您服务。' },
        { id: 'l2', title: '结束语', format: '文档', content: '还有其它问题吗？' },
      ],
      publish: true,
    },
  });
  assert.equal(created.statusCode, 200, created.body);
  const courseId = created.json().id as string;
  assert.equal(created.json().status, 'published');

  const courseCategories = await app.inject({ method: 'GET', url: org('/course-categories'), headers });
  assert.deepEqual(courseCategories.json().items, [{ name: '入职培训', courses: 1 }]);

  const archive = await app.inject({
    method: 'POST',
    url: org(`/knowledge/${fileId}/archive`),
    headers,
    payload: {},
  });
  assert.equal(archive.statusCode, 409, archive.body);
  assert.match(archive.json().error.message, /课程引用/);

  const archivedCourse = await app.inject({
    method: 'POST',
    url: org(`/courses/${courseId}/archive`),
    headers,
    payload: {},
  });
  assert.equal(archivedCourse.statusCode, 200, archivedCourse.body);
  const courseList = await app.inject({ method: 'GET', url: org('/courses'), headers });
  const archived = courseList.json().items.find((course: { id: string }) => course.id === courseId) as {
    status: string;
  };
  assert.equal(archived.status, 'archived');

  // 课程归档后资料才能归档。
  const archiveAfter = await app.inject({
    method: 'POST',
    url: org(`/knowledge/${fileId}/archive`),
    headers,
    payload: {},
  });
  assert.equal(archiveAfter.statusCode, 200, archiveAfter.body);

  const overview = await app.inject({ method: 'GET', url: org('/reports/overview'), headers });
  assert.equal(overview.statusCode, 200, overview.body);
  assert.equal(overview.json().courses, 1);
  assert.equal(overview.json().publishedCourses, 0);
  assert.equal(overview.json().knowledge, 0);

  const finalGroups = await app.inject({ method: 'GET', url: org('/member-groups'), headers });
  assert.equal(finalGroups.statusCode, 200, finalGroups.body);
  for (const group of finalGroups.json().items) assert.equal(group.memberIds.length, group.members);
});
