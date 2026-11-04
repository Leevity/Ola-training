// P3 验收：成员分组 → 建任务 → 发布 → 学员完成 1 门课 → 任务报表与课程报表完成数 = 1；
// 「成员不在课程可见范围」仍 400；CSV 列数与表头一致；home-layout 并发写旧 revision 返回 409。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { hashPassword } from '../src/auth.ts';

let rootDir: string,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  store: TestDatabase,
  admin: Record<string, string>,
  orgId: string,
  courseId: string;

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-tasks-reports-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    dataDir: rootDir,
    adminEmail: 'root@test.local',
    adminPassword: 'Test-Only!Tasks-Reports-2026',
    sessionHours: 12,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
  admin = await login(config.adminEmail, config.adminPassword || '');
  // 平台超管开通组织：同时建 tenant、organization 与 owner 的 org_members。
  const created = await app.inject({
    method: 'POST',
    url: '/api/platform/tenants',
    headers: admin,
    payload: {
      name: '苏州云链',
      shortName: '云链',
      description: '测试组织',
      departments: ['市场部', '财务部'],
    },
  });
  assert.equal(created.statusCode, 200, created.body);
  orgId = created.json().id as string;

  // 平台超管在组织端视为 owner，用它建一门已发布的学习课。
  const course = await app.inject({
    method: 'POST',
    url: `/api/orgs/${orgId}/courses`,
    headers: admin,
    payload: {
      title: '客服入门',
      kind: 'learn',
      category: '入职培训',
      summary: '话术与流程',
      cover: '/assets/ola-app-icon.png',
      duration: 15,
      requirement: '掌握开场与结束语',
      knowledgeIds: [],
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
  assert.equal(course.statusCode, 200, course.body);
  courseId = course.json().id as string;
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

const org = (path: string) => `/api/orgs/${orgId}${path}`;

async function login(email: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: String(res.headers['set-cookie']).split(';')[0], 'x-csrf-token': res.json().csrf };
}

/** 直接写一条可登录的学员成员：分组、任务与学员端都要用到同一个 member 行。 */
async function addMember(name: string, department: string) {
  const email = `${name}@test.local`;
  const accountId = randomUUID();
  const memberId = randomUUID();
  await db.query('INSERT INTO accounts(id,email,password_hash) VALUES($1,$2,$3)', [
    accountId,
    email,
    await hashPassword('Test-Only!Tasks-Reports-2026'),
  ]);
  await db.query(
    'INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,$5,$6,$7,TRUE)',
    [memberId, orgId, accountId, name, name.toUpperCase(), department, '学员'],
  );
  return { memberId, email };
}

const today = new Date().toISOString().slice(0, 10);
const plus = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

test('分组 → 任务发布 → 学员完成 1 门课 → 报表完成数 = 1', async () => {
  const zhang = await addMember('zhang', '市场部');
  const li = await addMember('li', '市场部');

  const group = await app.inject({
    method: 'POST',
    url: org('/member-groups'),
    headers: admin,
    payload: { name: '市场部新员工', memberIds: [zhang.memberId, li.memberId] },
  });
  assert.equal(group.statusCode, 200, group.body);
  const groupId = group.json().id as string;

  const groups = await app.inject({ method: 'GET', url: org('/member-groups'), headers: admin });
  assert.equal(groups.statusCode, 200, groups.body);
  const listed = groups.json().items.find((g: { id: string }) => g.id === groupId);
  assert.equal(listed.members, 2);
  assert.deepEqual([...listed.memberIds].sort(), [zhang.memberId, li.memberId].sort());

  // 只选分组不选成员：保存时展开成逐人 memberIds。
  const task = await app.inject({
    method: 'POST',
    url: org('/tasks'),
    headers: admin,
    payload: {
      title: '入职第一周',
      description: '先学客服入门',
      start: today,
      due: plus(7),
      sequential: false,
      courseIds: [courseId],
      memberIds: [],
      groupIds: [groupId],
      publish: true,
    },
  });
  assert.equal(task.statusCode, 200, task.body);
  const taskId = task.json().id as string;
  assert.equal(task.json().status, 'published');
  assert.deepEqual([...task.json().memberIds].sort(), [zhang.memberId, li.memberId].sort());

  const learner = await login(zhang.email, 'Test-Only!Tasks-Reports-2026');
  for (const lessonId of ['l1', 'l2']) {
    const done = await app.inject({
      method: 'POST',
      url: '/api/learn/progress',
      headers: learner,
      payload: { courseId, version: 1, lessonId, eventId: randomUUID() },
    });
    assert.equal(done.statusCode, 200, done.body);
  }

  const report = await app.inject({ method: 'GET', url: org(`/tasks/${taskId}/report`), headers: admin });
  assert.equal(report.statusCode, 200, report.body);
  assert.equal(report.json().total, 2);
  assert.equal(report.json().completed, 1);
  const zhangRow = report.json().items.find((i: { memberId: string }) => i.memberId === zhang.memberId);
  assert.equal(zhangRow.completed, true);
  assert.equal(zhangRow.stages[0].completed, true);

  const overview = await app.inject({ method: 'GET', url: org('/reports/overview'), headers: admin });
  assert.equal(overview.statusCode, 200, overview.body);
  assert.equal(overview.json().completed, 1);
  assert.equal(overview.json().assignments, 2);
  assert.equal(overview.json().completionRate, 50);

  const courses = await app.inject({ method: 'GET', url: org('/reports/courses'), headers: admin });
  assert.equal(courses.statusCode, 200, courses.body);
  const row = courses.json().items.find((c: { courseId: string }) => c.courseId === courseId);
  assert.equal(row.assigned, 2);
  assert.equal(row.started, 1);
  assert.equal(row.completed, 1);
  assert.equal(row.averageProgress, 100);

  const members = await app.inject({ method: 'GET', url: org('/reports/members'), headers: admin });
  assert.equal(members.statusCode, 200, members.body);
  const zhangReport = members.json().items.find((m: { memberId: string }) => m.memberId === zhang.memberId);
  assert.equal(zhangReport.completed, 1);
  assert.equal(zhangReport.completionRate, 100);
});

test('导出 CSV 的列数与表头一致', async () => {
  // 导出口径需要至少一名接收人：复用第一条用例里的学员，单独建任务。
  const zhangId = (await db.query("SELECT id FROM members WHERE tenant_id=$1 AND name='zhang'", [orgId]))
    .rows[0].id as string;
  const task = await app.inject({
    method: 'POST',
    url: org('/tasks'),
    headers: admin,
    payload: {
      title: '导出用任务',
      description: '',
      start: today,
      due: plus(3),
      sequential: false,
      courseIds: [courseId],
      memberIds: [zhangId],
      groupIds: [],
      publish: true,
    },
  });
  assert.equal(task.statusCode, 200, task.body);
  const taskId = task.json().id as string;
  const exported = await app.inject({ method: 'GET', url: org(`/tasks/${taskId}/export`), headers: admin });
  assert.equal(exported.statusCode, 200, exported.body);
  const lines = exported.body
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n');
  const columns = (line: string) => line.slice(1, -1).split('","').length;
  assert.ok(lines.length > 1);
  for (const line of lines) assert.equal(columns(line), columns(lines[0]), line);
});

test('成员不在课程可见范围时不允许发布任务', async () => {
  const outsider = await addMember('wang', '市场部');
  const restricted = await app.inject({
    method: 'POST',
    url: org('/courses'),
    headers: admin,
    payload: {
      title: '仅市场部可学',
      kind: 'learn',
      category: '入职培训',
      summary: '部门制度',
      cover: '/assets/ola-app-icon.png',
      duration: 10,
      requirement: '了解制度',
      knowledgeIds: [],
      audience: { mode: 'departments', memberIds: [], departments: ['财务部'] },
      trainingMode: '人机训练',
      role: '员工',
      objective: '了解制度',
      rubric: '',
      examPass: 60,
      examMinutes: 30,
      examAttempts: 1,
      lessons: [{ id: 'l1', title: '制度', format: '文档', content: '制度正文' }],
      publish: true,
    },
  });
  assert.equal(restricted.statusCode, 200, restricted.body);
  const blocked = await app.inject({
    method: 'POST',
    url: org('/tasks'),
    headers: admin,
    payload: {
      title: '越界任务',
      description: '',
      start: today,
      due: plus(3),
      sequential: false,
      courseIds: [restricted.json().id],
      memberIds: [outsider.memberId],
      groupIds: [],
      publish: true,
    },
  });
  assert.equal(blocked.statusCode, 400, blocked.body);
  assert.match(blocked.json().error.message, /可见范围/);
});

test('home-layout 并发写：旧 revision 返回 409，学员端首页只读已发布配置', async () => {
  const layout = {
    banners: [
      {
        id: 'b1',
        title: '欢迎回来',
        sub: '今天也要加油',
        image: '/assets/ola-app-icon.png',
        href: '#/tasks',
      },
    ],
    sections: [{ id: 's1', title: '入职专区', kind: 'learn', courseIds: [courseId] }],
    recommendations: [courseId],
  };
  const read = await app.inject({ method: 'GET', url: org('/home-layout'), headers: admin });
  assert.equal(read.statusCode, 200, read.body);
  const revision = String(read.json().revision);
  const first = await app.inject({
    method: 'PATCH',
    url: org('/home-layout'),
    headers: { ...admin, 'if-match': revision },
    payload: layout,
  });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(String(first.json().revision), String(Number(revision) + 1));

  const stale = await app.inject({
    method: 'PATCH',
    url: org('/home-layout'),
    headers: { ...admin, 'if-match': revision },
    payload: { ...layout, recommendations: [] },
  });
  assert.equal(stale.statusCode, 409, stale.body);

  // 外链必须是 https、轮播最多 10 张。
  const badLink = await app.inject({
    method: 'PATCH',
    url: org('/home-layout'),
    headers: { ...admin, 'if-match': String(first.json().revision) },
    payload: { ...layout, banners: [{ ...layout.banners[0], href: 'javascript:alert(1)' }] },
  });
  assert.equal(badLink.statusCode, 400, badLink.body);

  const notice = await app.inject({
    method: 'POST',
    url: org('/notices'),
    headers: admin,
    payload: { title: '本周培训安排', body: '周五下午三点', status: 'published' },
  });
  assert.equal(notice.statusCode, 200, notice.body);

  const zhang = await db.query("SELECT account_id FROM members WHERE tenant_id=$1 AND name='zhang'", [orgId]);
  const learner = await login(
    (await db.query('SELECT email FROM accounts WHERE id=$1', [zhang.rows[0].account_id])).rows[0].email,
    'Test-Only!Tasks-Reports-2026',
  );
  const overview = await app.inject({ method: 'GET', url: '/api/learn/overview', headers: learner });
  assert.equal(overview.statusCode, 200, overview.body);
  assert.equal(overview.json().home.banners[0].title, '欢迎回来');
  assert.equal(overview.json().home.sections[0].courseIds[0], courseId);
  assert.ok(overview.json().notifications.some((n: { title: string }) => n.title === '本周培训安排'));
});

test('任务复制生成草稿', async () => {
  const source = await app.inject({ method: 'GET', url: org('/tasks'), headers: admin });
  const published = source
    .json()
    .items.find(
      (t: { title: string; status: string }) => t.title === '入职第一周' && t.status === 'published',
    );
  const copy = await app.inject({
    method: 'POST',
    url: org(`/tasks/${published.id}/duplicate`),
    headers: admin,
    payload: {},
  });
  assert.equal(copy.statusCode, 200, copy.body);
  assert.equal(copy.json().status, 'draft');
  assert.equal(copy.json().title, '入职第一周 副本');
  assert.deepEqual(copy.json().courseIds, published.courseIds);
  assert.deepEqual(copy.json().memberIds, published.memberIds);
});
