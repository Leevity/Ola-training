// 租户级接口的组织换视图与「路由必须带 :tenantId」这条不变式。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { requireTenant, type Actor } from '../src/auth.ts';
import { HttpError } from '../src/errors.ts';

const actor: Actor = {
  accountId: 'acc-1',
  tenantId: 'default',
  sessionTenantId: 'default',
  memberId: 'm-home',
  role: '学员',
  department: '销售部',
  orgId: 'default',
  orgRole: 'member',
  memberships: [
    { orgId: 'default', memberId: 'm-home', role: 'member', department: '销售部' },
    { orgId: 'acme', memberId: 'm-acme', role: 'manager', department: '培训部' },
  ],
} as unknown as Actor;

const request = (params: Record<string, string>, who: Actor = actor) =>
  ({ params, actor: who }) as unknown as FastifyRequest;

test('requireTenant：按 URL 所属组织换一份身份视图', () => {
  const view = requireTenant(request({ tenantId: 'acme' }));
  assert.equal(view.tenantId, 'acme');
  assert.equal(view.memberId, 'm-acme');
  assert.equal(view.department, '培训部');
  // 同一个账号在 `default` 是学员、在 `acme` 是 manager：manager 保留原企业角色的粒度，
  // 学员升级为内容作者，不会因是 manager 就拿到任务管理权。
  assert.equal(view.role, '内容作者');
});

test('requireTenant：不在该组织中一律 403', () => {
  assert.throws(
    () => requireTenant(request({ tenantId: 'someone-else' })),
    (error: unknown) => error instanceof HttpError && error.status === 403 && error.code === 'ORG_FORBIDDEN',
  );
});

test('requireTenant：路由缺 :tenantId 是实现错误，不再静默按会话租户放行', () => {
  // 旧写法在没有组织参数的路由上等于「谁都能带着自己的会话进来」，
  // 越权要等到有人忘记写参数才会出现，所以这里直接把它变成启动即可见的问题。
  assert.throws(
    () => requireTenant(request({})),
    (error: unknown) =>
      error instanceof HttpError && error.status === 500 && error.code === 'TENANT_SCOPE_MISSING',
  );
});
