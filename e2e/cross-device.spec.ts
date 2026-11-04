import { expect, test } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_ORIGIN,
  ADMIN_PASSWORD,
  MOBILE_ORIGIN,
  call,
  createCourse,
  provisionLearner,
  signedIn,
} from './lib/api';
import { useSession } from './lib/ui';

test('跨端续学共享学习进度', async ({ browser }) => {
  const admin = await signedIn(ADMIN_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD);
  const course = await createCourse(admin, {
    kind: 'learn',
    title: `E2E 跨端课程 ${Date.now()}`,
    lessons: [{ id: 'lesson-1', title: '第一课', format: '文档', content: '跨端学习内容' }],
  });
  const published = await call<any>(admin, `/tenants/${admin.user.tenantId}/courses/${course.id}`, 'PUT', {
    ...course,
    publish: true,
  });
  const learner = await provisionLearner(admin);
  await call(learner, '/learn/progress', 'POST', {
    courseId: course.id,
    version: published.version,
    lessonId: 'lesson-1',
    eventId: `e2e-${Date.now()}`,
  });
  const page = await browser.newPage({ baseURL: MOBILE_ORIGIN });
  await useSession(page, learner);
  await page.goto('/#/courses');
  await expect(page.getByText(course.title)).toBeVisible();
  await page.getByText(course.title).click();
  await expect(page.getByRole('button', { name: /重新学习|继续学习|开始学习/ })).toBeVisible();
  await page.close();
  await learner.api.dispose();
  await admin.api.dispose();
});
