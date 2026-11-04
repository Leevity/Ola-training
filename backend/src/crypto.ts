import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { HttpError } from './errors.ts';

/** 密钥材料：生产环境必须由环境变量提供，开发环境首次使用时生成并落盘。 */
export async function encryptionKey(config: Config) {
  if (config.aiEncryptionKey) return Buffer.from(config.aiEncryptionKey, 'hex');
  if (config.production)
    throw new HttpError(503, 'AI_KEY_NOT_CONFIGURED', '请先设置服务端 AI_CONFIG_ENCRYPTION_KEY');
  await mkdir(config.dataDir, { recursive: true });
  const path = join(config.dataDir, 'ai-encryption-key');
  try {
    await writeFile(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const encoded = (await readFile(path, 'utf8')).trim();
  if (!/^[a-fA-F0-9]{64}$/.test(encoded)) throw new Error('Invalid stored AI encryption key');
  return Buffer.from(encoded, 'hex');
}

/** AES-256-GCM 密封。aad 绑定归属（租户 ID，平台级密钥用 `'platform'`），密文不能跨归属复用。 */
export async function sealSecret(config: Config, aad: string, value: string) {
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', await encryptionKey(config), nonce);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [nonce, cipher.getAuthTag(), ciphertext].map((v) => v.toString('base64url')).join('.');
}

export async function unsealSecret(config: Config, aad: string, value: string) {
  try {
    const [nonce, tag, encrypted] = value.split('.').map((v) => Buffer.from(v, 'base64url'));
    const cipher = createDecipheriv('aes-256-gcm', await encryptionKey(config), nonce);
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(encrypted), cipher.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, 'AI_KEY_UNAVAILABLE', '模型密钥无法解密，请检查服务端加密密钥或重新保存配置');
  }
}
