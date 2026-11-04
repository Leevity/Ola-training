// 限流键与账号额度的分工：全局只认 IP，账号额度在认证之后记账。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { limitKey } from '../src/limit-key.ts';
import { SESSION_COOKIE, isSessionToken, sessionTokenCandidate } from '../src/auth/sessions.ts';

const ACCOUNT = 'a'.repeat(64);
const MANAGER = 'b'.repeat(64);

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

test('限流键：一律按真实 IP 派生，带不带 Cookie 都一样', () => {
  assert.equal(limitKey(fakeRequest({})), 'i:203.0.113.9');
  assert.equal(limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.admin]: MANAGER } })), 'i:203.0.113.9');
  assert.equal(
    limitKey(
      fakeRequest({
        cookies: { [SESSION_COOKIE.learner]: ACCOUNT },
        headers: { 'x-ola-client': 'learner' },
        url: '/api/learn/courses',
      }),
    ),
    'i:203.0.113.9',
  );
});

test('限流键：自带合法格式 Cookie 换不来新桶（旧绕过路径已关闭）', () => {
  const keys = new Set<string>();
  for (let i = 0; i < 40; i += 1) {
    keys.add(limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.admin]: (i % 2 ? 'c' : 'd').repeat(64) } })));
  }
  assert.deepEqual([...keys], ['i:203.0.113.9'], '伪造令牌不得影响限流键');
  assert.ok(!limitKey(fakeRequest({ cookies: { [SESSION_COOKIE.admin]: ACCOUNT } })).includes(ACCOUNT));
});

test('限流键：不同客户端 IP 落在不同桶', () => {
  assert.notEqual(
    limitKey(fakeRequest({ ip: '203.0.113.9' })),
    limitKey(fakeRequest({ ip: '198.51.100.7' })),
  );
});

test('令牌选取仍与 authenticate() 同规（现在只服务认证，不再参与限流键）', () => {
  const learnerHeaders = { 'x-ola-client': 'learner' };
  // 学员端请求头只认学员 Cookie，管理端 Cookie 不能冒充学员身份。
  assert.equal(
    sessionTokenCandidate(
      fakeRequest({
        cookies: { [SESSION_COOKIE.admin]: ACCOUNT },
        headers: learnerHeaders,
        url: '/api/learn/courses',
      }),
    ),
    undefined,
  );
  // 管理端会话访问 /api/learn/ 时用的是管理端 Cookie。
  assert.equal(
    sessionTokenCandidate(
      fakeRequest({ cookies: { [SESSION_COOKIE.admin]: MANAGER }, url: '/api/learn/me' }),
    ),
    MANAGER,
  );
  assert.equal(
    sessionTokenCandidate(
      fakeRequest({ cookies: { [SESSION_COOKIE.learner]: ACCOUNT }, headers: learnerHeaders }),
    ),
    ACCOUNT,
  );
});

test('令牌格式判定与生成端一致：32 字节十六进制', () => {
  assert.ok(isSessionToken(ACCOUNT));
  assert.ok(!isSessionToken(undefined));
  assert.ok(!isSessionToken(ACCOUNT.slice(0, 63)));
  assert.ok(!isSessionToken('z'.repeat(64)), '非十六进制字符不算合法令牌');
});
