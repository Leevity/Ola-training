// 限流键：令牌选取必须与 authenticate() 一致，否则限流桶与真实身份错位。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { limitKey } from '../src/limit-key.ts';
import { SESSION_COOKIE, isSessionToken, sessionTokenCandidate } from '../src/auth/sessions.ts';

const ACCOUNT = 'a'.repeat(64);
const MANAGER = 'b'.repeat(64);
const accountKey = (token: string) => `a:${createHash('sha256').update(token).digest('hex')}`;

const fakeRequest = (input: {
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  ip?: string;
  url?: string;
}) =>
  ({
    cookies: input.cookies ?? {},
    headers: input.headers ?? {},
    ip: input.ip ?? '203.0.113.9',
    url: input.url ?? '/api/bootstrap',
  }) as unknown as FastifyRequest;

test('限流键：带合法会话 Cookie 的请求按账号派生', () => {
  const req = fakeRequest({ cookies: { [SESSION_COOKIE.admin]: MANAGER } });
  assert.equal(limitKey(req), accountKey(MANAGER));
});

test('限流键：无 Cookie 或格式非法时退回真实 IP', () => {
  assert.equal(limitKey(fakeRequest({})), 'i:203.0.113.9');
  assert.equal(limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.admin]: 'short' } })), 'i:203.0.113.9');
  assert.equal(
    limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.admin]: 'g'.repeat(64) } })),
    'i:203.0.113.9',
    '非十六进制的伪造 Cookie 不应换来一个账号桶',
  );
});

test('限流键：学员端只认学员 Cookie，管理端 Cookie 不能冒充学员身份', () => {
  const req = fakeRequest({
    cookies: { [SESSION_COOKIE.admin]: ACCOUNT },
    headers: { 'x-ola-client': 'learner' },
    url: '/api/learn/courses',
  });
  assert.equal(sessionTokenCandidate(req), undefined);
  assert.equal(limitKey(req), 'i:203.0.113.9');
});

test('限流键：管理端会话访问 /api/learn/ 时两处认同一枚令牌', () => {
  // PC 管理端跳进学习空间会带管理端 Cookie，`authenticate()` 认它，限流键也必须认它。
  const req = fakeRequest({ cookies: { [SESSION_COOKIE.admin]: MANAGER }, url: '/api/learn/me' });
  assert.equal(sessionTokenCandidate(req), MANAGER);
  assert.equal(limitKey(req), accountKey(MANAGER));
});

test('限流键：同一令牌得到稳定键，不同令牌得到不同桶', () => {
  const learnerHeaders = { 'x-ola-client': 'learner' };
  assert.equal(
    limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.learner]: ACCOUNT }, headers: learnerHeaders })),
    limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.learner]: ACCOUNT }, headers: learnerHeaders })),
  );
  assert.notEqual(
    limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.learner]: ACCOUNT }, headers: learnerHeaders })),
    limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.learner]: MANAGER }, headers: learnerHeaders })),
    '两个账号必须落在不同的桶里，否则一个人能替另一个人用完额度',
  );
  assert.ok(
    !limitKey(
      fakeRequest({ cookies: { [SESSION_COOKIE.learner]: ACCOUNT }, headers: learnerHeaders }),
    ).includes(ACCOUNT),
    '键里不能出现明文令牌',
  );
});

test('令牌格式判定与生成端一致：32 字节十六进制', () => {
  assert.ok(isSessionToken(ACCOUNT));
  assert.ok(!isSessionToken(undefined));
  assert.ok(!isSessionToken(ACCOUNT.slice(0, 63)));
  assert.ok(!isSessionToken('z'.repeat(64)), '非十六进制字符不算合法令牌');
});
