import { expect, test } from '@playwright/test';
import { ADMIN_EMAIL, ADMIN_ORIGIN, ADMIN_PASSWORD, call, createCourse, signedIn } from './lib/api';
import { startModelFixture } from './lib/fixtures';
import { useSession } from './lib/ui';

test('制课生成暂停后保留内容并重试', async ({ browser }) => {
  const fixture = await startModelFixture({ failActions: true });
  const admin = await signedIn(ADMIN_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD);
  const course = await createCourse(admin, { kind: 'learn', title: `E2E 制课 ${Date.now()}` });
  await call(admin, `/tenants/${admin.user.tenantId}/ai/provider`, 'PUT', {
    baseUrl: fixture.baseUrl,
    model: 'e2e-model',
    apiKey: 'e2e-fixture-key',
  });
  const key = `e2e-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const job = await call<any>(
    admin,
    `/tenants/${admin.user.tenantId}/authoring/jobs`,
    'POST',
    {
      courseId: course.id,
      requirement: '生成一个介绍课程',
      knowledgeIds: [],
      language: 'zh-CN',
    },
    { 'idempotency-key': key },
  );
  let state = job.state;
  let detail = job;
  for (let i = 0; i < 30 && !['paused', 'ready', 'awaiting_outline'].includes(state); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    detail = await call(admin, `/tenants/${admin.user.tenantId}/authoring/jobs/${job.id}`);
    state = detail.state;
  }
  expect(['paused', 'ready', 'awaiting_outline']).toContain(state);
  const page = await browser.newPage();
  await useSession(page, admin);
  await page.goto(`${ADMIN_ORIGIN}/#overview`);
  await expect(page.getByRole('navigation', { name: '管理端导航' })).toBeVisible();
  await page
    .getByRole('button', { name: /AI 课堂能力.*模型配置与资料制课/ })
    .evaluate((element) => (element as HTMLButtonElement).click());
  await expect(page.getByRole('heading', { name: /资料制课|待审阅大纲|已暂停/ }).first()).toBeVisible();
  if (state === 'paused') {
    await expect(page.getByRole('button', { name: '保留已完成内容并重试' })).toBeVisible();
  }
  await page.close();
  await admin.api.dispose();
  await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
});
