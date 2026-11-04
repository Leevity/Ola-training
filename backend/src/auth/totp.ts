import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP（RFC 6238）与 base32（RFC 4648）的最小实现。
 * 只依赖 `node:crypto`：动态口令是标准算法，引入第三方便利性不足以抵消供应链成本。
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export const newTotpSecret = () => base32Encode(randomBytes(20));

export function totpCode(secret: Buffer, counter: number, digits = 6): string {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', secret).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** `window` 允许前后各偏移一个 30 秒步长，容忍客户端时钟偏差。 */
export function verifyTotp(secret: string, code: string, now = Date.now(), window = 1): boolean {
  if (!/^\d{6}$/.test(code.trim())) return false;
  const key = base32Decode(secret);
  const step = Math.floor(now / 30000);
  const candidate = Buffer.from(code.trim());
  for (let offset = -window; offset <= window; offset++) {
    const expected = Buffer.from(totpCode(key, step + offset));
    if (expected.length === candidate.length && timingSafeEqual(expected, candidate)) return true;
  }
  return false;
}

export function otpauthUrl(input: { secret: string; account: string; issuer: string }) {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** 恢复码用一次性口令的形式保存：只存 sha256，明文仅返回一次。 */
export const recoveryCodes = (count = 8) =>
  Array.from({ length: count }, () =>
    randomBytes(5)
      .toString('hex')
      .toUpperCase()
      .match(/.{1,5}/g)!
      .join('-'),
  );
