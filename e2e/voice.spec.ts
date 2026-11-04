import { expect, test } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_ORIGIN,
  ADMIN_PASSWORD,
  call,
  createCourse,
  provisionLearner,
  signedIn,
} from './lib/api';
import { startVoiceFixture } from './lib/fixtures';
import { useSession } from './lib/ui';

test('语音训练使用本地 ASR/TTS fixture', async ({ browser }) => {
  const fixture = await startVoiceFixture();
  const admin = await signedIn(ADMIN_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD);
  const course = await createCourse(admin, {
    kind: 'train',
    lessons: [{ id: 'round-1', title: '第一轮', format: '文档', content: '请介绍产品价值。' }],
  });
  await call(admin, `/tenants/${admin.user.tenantId}/courses/${course.id}`, 'PUT', {
    ...course,
    publish: true,
  });
  await call(admin, `/tenants/${admin.user.tenantId}/voice/provider`, 'PUT', {
    ttsBaseUrl: fixture.baseUrl,
    ttsModel: 'fixture-tts',
    ttsVoice: 'alloy',
    asrBaseUrl: fixture.baseUrl,
    asrModel: 'fixture-asr',
    asrLanguage: 'zh',
    apiKey: 'e2e-fixture-key',
  });
  const learner = await provisionLearner(admin);
  const started = await call<any>(learner, '/learn/training', 'POST', {
    courseId: course.id,
    version: course.version,
  });
  const page = await browser.newPage({ baseURL: 'http://127.0.0.1:4181' });
  await useSession(page, learner);
  await page.goto(`/#/training/${started.id}`);
  await expect(page.getByRole('button', { name: '我已了解，开始录音' })).toBeVisible();
  await page.getByRole('button', { name: '我已了解，开始录音' }).click();
  await expect(page.locator('.training-mode-switch button').filter({ hasText: '按住说话' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.voice-record-button')).toBeVisible();
  await page.close();
  await learner.api.dispose();
  await admin.api.dispose();
  await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
});
