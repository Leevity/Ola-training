import { expect, test } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_ORIGIN,
  ADMIN_PASSWORD,
  LEARNER_ORIGIN,
  call,
  createCourse,
  provisionLearner,
  signedIn,
} from './lib/api';
import { useSession } from './lib/ui';

test('考试答题并交卷', async ({ browser }) => {
  const admin = await signedIn(ADMIN_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD);
  const course = await createCourse(admin, {
    kind: 'exam',
    title: `E2E 考试 ${Date.now()}`,
  });
  const baseQuestion = {
    courseId: course.id,
    active: true,
    type: 'single',
    title: 'E2E 题目',
    options: [
      { id: 'a', text: '正确答案' },
      { id: 'b', text: '其他答案' },
    ],
    answers: ['a'],
    explanation: '测试解释',
    points: 100,
  };
  await call(admin, `/tenants/${admin.user.tenantId}/questions`, 'POST', baseQuestion);
  const published = await call<any>(admin, `/tenants/${admin.user.tenantId}/courses/${course.id}`, 'PUT', {
    ...course,
    publish: true,
  });
  const learner = await provisionLearner(admin);
  const attempt = await call<any>(learner, `/learn/exams/${course.id}/attempts`, 'POST', {
    version: published.version,
  });
  const page = await browser.newPage({ baseURL: LEARNER_ORIGIN });
  await useSession(page, learner);
  await page.goto(`/#/exam/${attempt.id}`);
  await expect(page.getByText(/已答 0\/1 题/)).toBeVisible();
  await page.locator('input[type="radio"]').first().check();
  await page.getByRole('button', { name: '提交答卷' }).click();
  await expect(page.getByRole('button', { name: '确认提交' })).toBeVisible();
  await page.getByRole('button', { name: '确认提交' }).click();
  await expect(page.getByText(/已通过|未通过|待阅卷/)).toBeVisible();
  await page.close();
  await learner.api.dispose();
  await admin.api.dispose();
});
