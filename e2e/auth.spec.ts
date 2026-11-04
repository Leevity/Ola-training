import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  ADMIN_EMAIL,
  ADMIN_ORIGIN,
  ADMIN_PASSWORD,
  LEARNER_ORIGIN,
  call,
  createMember,
  signedIn,
} from './lib/api';

async function inviteToken() {
  const dir = resolve('backend/data/outbox');
  const files = (await readdir(dir))
    .filter((name) => name.includes('member-invite'))
    .sort()
    .reverse();
  expect(files.length).toBeGreaterThan(0);
  const mail = JSON.parse(await readFile(join(dir, files[0]), 'utf8'));
  const token = /#invite\?token=([a-f0-9]{64})/.exec(mail.text)?.[1];
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  return { token: token!, email: mail.to };
}

test('登录、邀请与改密', async ({ browser }) => {
  const admin = await signedIn(ADMIN_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD);
  const { tenantId, member } = await createMember(admin);
  const invitedEmail = `e2e-${Date.now()}@example.test`;
  await call(admin, `/tenants/${tenantId}/members/${member.id}/invite`, 'POST', { email: invitedEmail });
  const invite = await inviteToken();

  const adminPage = await browser.newPage();
  await adminPage.goto(`${ADMIN_ORIGIN}/#overview`);
  await expect(adminPage.getByRole('heading', { name: '登录管理工作台' })).toBeVisible();
  await adminPage.getByLabel('账号邮箱').fill(ADMIN_EMAIL);
  await adminPage.getByLabel('登录密码').fill(ADMIN_PASSWORD);
  await adminPage.getByRole('button', { name: '登录工作台' }).click();
  await expect(adminPage.getByRole('navigation', { name: '管理端导航' })).toBeVisible();
  await adminPage.close();

  const invitePage = await browser.newPage();
  await invitePage.goto(`${ADMIN_ORIGIN}/#invite?token=${invite.token}`);
  await expect(invitePage.getByRole('heading', { name: /加入/ })).toBeVisible();
  const newPassword = 'E2E-invited-password-2026';
  await invitePage.getByLabel('新密码（至少 12 位）').fill(newPassword);
  await invitePage.getByLabel('再次输入新密码').fill(newPassword);
  await invitePage.getByRole('button', { name: '设置密码并开始学习' }).click();
  await expect(invitePage).toHaveURL(/#overview/);
  await invitePage.close();

  const invited = await signedIn(ADMIN_ORIGIN, invitedEmail, newPassword);
  const changedPassword = 'E2E-invited-password-2027';
  await call(invited, '/auth/password', 'POST', {
    currentPassword: newPassword,
    password: changedPassword,
  });
  await invited.api.dispose();

  const learnerPage = await browser.newPage({ baseURL: LEARNER_ORIGIN });
  await learnerPage.goto('/#home');
  await expect(learnerPage.getByRole('heading', { name: '登录学习中心' })).toBeVisible();
  await learnerPage.getByLabel('登录邮箱').fill(invitedEmail);
  await learnerPage.getByLabel('密码').fill(changedPassword);
  await learnerPage.getByRole('button', { name: '登录' }).click();
  await expect(learnerPage.getByRole('navigation', { name: '主导航' })).toBeVisible();
  await learnerPage.close();
  await admin.api.dispose();
});
