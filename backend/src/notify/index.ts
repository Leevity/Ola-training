import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import { sendMail } from './smtp.ts';
import { sendSms } from './sms.ts';

export type MailKind = 'password-reset' | 'member-invite' | 'org-invite';

export type OutboxEntry = {
  kind: MailKind;
  to: string;
  subject: string;
  /** 正文里包含一次性链接，只在 outbox 文件里出现，不写日志、不进审计。 */
  text: string;
  createdAt: string;
};

export const passwordResetMail = (input: { name: string; link: string; minutes: number }) => ({
  subject: '重置你的登录密码',
  text: [
    `${input.name}，你好：`,
    '',
    `我们收到了重置登录密码的请求。请在 ${input.minutes} 分钟内打开下面的链接设置新密码：`,
    input.link,
    '',
    '如果这不是你的操作，请忽略本邮件，你的密码不会被修改。',
  ].join('\n'),
});

export const memberInviteMail = (input: {
  tenantName: string;
  name: string;
  link: string;
  days: number;
}) => ({
  subject: `邀请你加入${input.tenantName}`,
  text: [
    `${input.name}，你好：`,
    '',
    `${input.tenantName} 已为你开通培训平台账号。请在 ${input.days} 天内打开下面的链接设置登录密码：`,
    input.link,
    '',
    '链接仅可使用一次；如果已过期，请联系企业管理员重新发送。',
  ].join('\n'),
});

async function writeOutbox(config: Config, entry: OutboxEntry) {
  const dir = join(config.dataDir, 'outbox');
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `${stamp}-${entry.kind}-${randomUUID().slice(0, 8)}.json`);
  await writeFile(file, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * 统一的邮件出口。生产环境配置了 SMTP 就真实投递；否则（或投递失败且允许降级时）
 * 写入 `DATA_DIR/outbox`，让开发与测试可以取出链接验证完整流程。
 */
export async function deliverMail(
  config: Config,
  entry: Omit<OutboxEntry, 'createdAt'>,
  options: { allowOutboxFallback?: boolean } = {},
): Promise<{ delivered: 'smtp' | 'outbox'; file?: string }> {
  const record: OutboxEntry = { ...entry, createdAt: new Date().toISOString() };
  if (config.smtp) {
    try {
      await sendMail(config.smtp, entry);
      console.info(`mail: sent ${entry.kind} to ${entry.to}`);
      return { delivered: 'smtp' };
    } catch (error) {
      if (!options.allowOutboxFallback) throw error;
      console.warn(`mail: smtp failed (${(error as Error).message}); writing outbox instead`);
    }
  }
  const file = await writeOutbox(config, record);
  console.info(`mail: outbox ${entry.kind} → ${file}`);
  return { delivered: 'outbox', file };
}

/** 短信是可选通道；未配置或失败时只记录一行日志，不阻断找回密码（邮件仍可送达）。 */
export async function deliverSms(
  config: Config,
  phone: string,
  params: Record<string, string>,
): Promise<boolean> {
  if (!config.sms) return false;
  try {
    await sendSms(config.sms, phone, params);
    return true;
  } catch (error) {
    console.warn(`sms: failed (${(error as Error).message})`);
    return false;
  }
}
