import { expect, type Page } from '@playwright/test';
import type { Session } from './api';

export async function useSession(page: Page, session: Session) {
  const state = await session.api.storageState();
  await page.context().addCookies(state.cookies);
}

export async function loginLearner(page: Page, email: string, password: string) {
  await page.goto('/#/home');
  const heading = page.getByRole('heading', { name: '登录学习中心' });
  if (await heading.isVisible().catch(() => false)) {
    await page.getByLabel('登录邮箱').fill(email);
    await page.getByLabel('密码').fill(password);
    await page.getByRole('button', { name: '登录' }).click();
  }
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
}

export async function loginMobile(page: Page, email: string, password: string) {
  await page.goto('/#/home');
  const emailField = page.getByLabel('邮箱');
  await expect(emailField).toBeVisible();
  await emailField.fill(email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
}
