// P1 验收：注册 → 申请创建组织 → 平台审核 → 邀请 → 接受邀请 → 多组织隔离。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';

const password = 'Test-Only!Org-2026';
let rootDir: string,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  store: TestDatabase;

type Client = { cookie: string; csrf: string };
async function call(c: Client, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as any,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
  });
}
async function login(email: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: String(res.headers['set-cookie']).split(';')[0], csrf: res.json().csrf };
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-org-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    dataDir: rootDir,
    adminEmail: 'root@test.local',
    adminPassword: password,
    sessionHours: 12,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
});
after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

test('注册、申请创建组织、平台审核、邀请与接受邀请，多组织访问互相隔离', async () => {
  const platform = await login(config.adminEmail);

  // —— 注册个人账号：匿名可调用，注册后直接有会话 ——
  const registered = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '周云链', email: 'Founder@Example.com', password },
  });
  assert.equal(registered.statusCode, 200, registered.body);
  const founder: Client = {
    cookie: String(registered.headers['set-cookie']).split(';')[0],
    csrf: registered.json().csrf,
  };
  assert.equal(registered.json().ok, true);

  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '重复', email: 'founder@example.com', password },
  });
  assert.equal(duplicate.statusCode, 409);
  const weak = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '弱密码', email: 'weak@example.com', password: 'short' },
  });
  assert.equal(weak.statusCode, 400);

  // 新账号不属于任何组织，只能看到个人空间。
  const empty = await call(founder, 'GET', '/api/accounts/me');
  assert.equal(empty.statusCode, 200, empty.body);
  assert.deepEqual(empty.json().organizations, []);

  // 未入组的个人账号：列表为空，连停放租户也切不进去。收口前列表按 members 推、切换按 org_members 推，
  // 两套规则会给出「列表里没有、却能切过去」这类自相矛盾的会话。
  const listed = async (c: Client) =>
    ((await call(c, 'GET', '/api/auth/me')).json().tenants as { id: string }[]).map((t) => t.id);
  assert.deepEqual(await listed(founder), [], '个人账号没有可切换组织');
  assert.equal(
    (await call(founder, 'POST', '/api/auth/switch-tenant', { tenantId: 'default' })).statusCode,
    403,
    '知道停放租户的 id 也不能把会话切过去',
  );

  // —— 申请创建组织：平台待审列表能看到，申请人不能重复提交 ——
  const applied = await call(founder, 'POST', '/api/org-applications', {
    name: '苏州云链文化传播有限公司',
    industry: '文化传播',
    description: '虚构测试企业',
    reason: '团队培训',
  });
  assert.equal(applied.statusCode, 200, applied.body);
  const again = await call(founder, 'POST', '/api/org-applications', { name: '苏州云链文化传播有限公司' });
  assert.equal(again.statusCode, 409);

  const pending = (await call(platform, 'GET', '/api/platform/org-applications?status=pending')).json().items;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].applicantEmail, 'founder@example.com');

  // 普通账号看不到平台待审列表。
  assert.equal((await call(founder, 'GET', '/api/platform/org-applications')).statusCode, 403);

  // —— 平台审核通过：生成 OLA-0001、owner 入组 ——
  const approved = await call(platform, 'POST', `/api/platform/org-applications/${pending[0].id}/review`, {
    approved: true,
    comment: '资料完整',
  });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().code, 'OLA-0001');
  const orgId = approved.json().orgId as string;
  // 同一申请不能重复审核。
  assert.equal(
    (
      await call(platform, 'POST', `/api/platform/org-applications/${pending[0].id}/review`, {
        approved: true,
      })
    ).statusCode,
    409,
  );

  const me = (await call(founder, 'GET', '/api/accounts/me')).json();
  assert.equal(me.organizations.length, 1);
  assert.equal(me.organizations[0].id, orgId);
  assert.equal(me.organizations[0].role, 'owner');
  assert.equal(me.organizations[0].code, 'OLA-0001');
  assert.equal(me.applications[0].status, 'approved');

  // 组织级接口：owner 可以读成员与角色，也能改资料。
  const members = await call(founder, 'GET', `/api/orgs/${orgId}/members`);
  assert.equal(members.statusCode, 200, members.body);
  assert.equal(members.json().total, 1);
  assert.equal(members.json().items[0].role, 'owner');
  const roles = (await call(founder, 'GET', `/api/orgs/${orgId}/roles`)).json().items;
  assert.deepEqual(
    roles.map((r: any) => [r.role, r.members]),
    [
      ['owner', 1],
      ['manager', 0],
      ['member', 0],
    ],
  );

  // —— 邀请：未注册邮箱也能邀请，返回可转发的链接；接受需要先注册 ——
  const invited = await call(founder, 'POST', `/api/orgs/${orgId}/invitations`, {
    email: 'specialist@example.com',
    role: 'manager',
  });
  assert.equal(invited.statusCode, 200, invited.body);
  // 测试配置不带邮件通道，接口按约定回显可转发的链接；配置了通道则不回显。
  const link = invited.json().link as string;
  assert.match(link, /#\/invite\?token=[a-f0-9]{64}$/);
  const token = decodeURIComponent(link.split('token=')[1]);

  await db
    .query('DELETE FROM sessions WHERE account_id=(SELECT id FROM accounts WHERE email=$1)', [
      'specialist@example.com',
    ])
    .catch(() => {});
  const registeredSpecialist = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '孙专家', email: 'specialist@example.com', password },
  });
  assert.equal(registeredSpecialist.statusCode, 200, registeredSpecialist.body);
  const specialist: Client = {
    cookie: String(registeredSpecialist.headers['set-cookie']).split(';')[0],
    csrf: registeredSpecialist.json().csrf,
  };
  const inviteInfo = await app.inject({ method: 'GET', url: `/api/org-invitations/${token}` });
  assert.equal(inviteInfo.statusCode, 200, inviteInfo.body);
  assert.equal(inviteInfo.json().orgName, '苏州云链文化传播有限公司');
  const accepted = await call(specialist, 'POST', `/api/org-invitations/${token}/accept`);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal((await call(specialist, 'POST', `/api/org-invitations/${token}/accept`)).statusCode, 409);

  const specialistMe = (await call(specialist, 'GET', '/api/accounts/me')).json();
  assert.deepEqual(
    specialistMe.organizations.map((o: any) => [o.id, o.role]),
    [[orgId, 'manager']],
  );
  // 接受邀请后会话切到该组织，租户级接口立即可用。
  assert.equal((await call(specialist, 'GET', `/api/tenants/${orgId}/ai/provider`)).statusCode, 403);
  assert.equal((await call(specialist, 'GET', `/api/orgs/${orgId}/profile`)).statusCode, 200);

  // manager 不能改角色、不能改组织资料；owner 可以改资料并校验 revision。
  const target = (await call(founder, 'GET', `/api/orgs/${orgId}/members`))
    .json()
    .items.find((m: any) => m.role === 'manager');
  assert.equal(
    (
      await call(specialist, 'PUT', `/api/orgs/${orgId}/members/${target.id}`, {
        role: 'owner',
        department: '综合部',
        status: 'active',
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await call(specialist, 'PUT', `/api/orgs/${orgId}/profile`, {
        name: '改名',
        shortName: '改名',
        departments: ['综合部'],
      })
    ).statusCode,
    403,
  );
  const profile = (await call(founder, 'GET', `/api/orgs/${orgId}/profile`)).json();
  const saveProfile = (revision: number, departments: string[]) =>
    app.inject({
      method: 'PUT',
      url: `/api/orgs/${orgId}/profile`,
      payload: { name: '苏州云链', shortName: '云链', industry: '文化传播', departments },
      headers: { cookie: founder.cookie, 'x-csrf-token': founder.csrf, 'if-match': String(revision) },
    });
  // 「综合部」下还有成员：移除该部门必须被拒绝，并且事务不得提前写 revision。
  const saved = await saveProfile(profile.revision, ['市场部']);
  assert.equal(saved.statusCode, 409, saved.body);
  assert.match(saved.json().error.message, /部门仍有成员/);
  // 保留部门时正常保存，revision 递增；用旧 revision 再提交必须 409。
  const moved = await saveProfile(profile.revision, ['综合部', '市场部']);
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal((await saveProfile(profile.revision, ['综合部', '市场部'])).statusCode, 409);

  // —— 加入申请：陌生账号搜索组织 → 申请加入 → 管理员通过 ——
  const search = await app.inject({ method: 'GET', url: '/api/organizations/search?query=OLA-0001' });
  assert.equal(search.statusCode, 200, search.body);
  assert.deepEqual(
    search.json().items.map((o: any) => o.id),
    [orgId],
  );
  const joiner = await app.inject({
    method: 'POST',
    url: '/api/accounts/register',
    payload: { name: '陈入职', email: 'joiner@example.com', password },
  });
  const joinerClient: Client = {
    cookie: String(joiner.headers['set-cookie']).split(';')[0],
    csrf: joiner.json().csrf,
  };
  assert.equal(
    (await call(joinerClient, 'POST', '/api/org-join-requests', { orgId, message: '市场部新人' })).statusCode,
    200,
  );
  assert.equal((await call(joinerClient, 'POST', '/api/org-join-requests', { orgId })).statusCode, 409);
  // 停放租户 `default` 只是会话占位，不是真实企业：首启回填会让它有一条组织行，
  // 但它既不能被匿名搜索命中，也不能被申请加入。
  const parkingSearch = await app.inject({ method: 'GET', url: '/api/organizations/search?query=默认' });
  assert.equal(parkingSearch.statusCode, 200, parkingSearch.body);
  assert.deepEqual(parkingSearch.json().items, [], '默认企业不应出现在组织搜索里');
  const allSearch = await app.inject({ method: 'GET', url: '/api/organizations/search' });
  assert.ok(
    !allSearch.json().items.some((o: any) => o.id === 'default'),
    '不带关键词的全量列表也不能暴露停放租户',
  );
  assert.equal(
    (await call(joinerClient, 'POST', '/api/org-join-requests', { orgId: 'default' })).statusCode,
    404,
    '知道停放租户的 id 也不能提交加入申请',
  );
  const requests = (await call(founder, 'GET', `/api/orgs/${orgId}/join-requests`)).json().items;
  assert.equal(requests.length, 1);
  assert.equal(
    (
      await call(founder, 'POST', `/api/orgs/${orgId}/join-requests/${requests[0].id}/review`, {
        approved: true,
      })
    ).statusCode,
    200,
  );
  assert.deepEqual(
    (await call(joinerClient, 'GET', '/api/accounts/me')).json().organizations.map((o: any) => o.role),
    ['member'],
  );
  // 学员身份不能进入组织管理接口。
  assert.equal((await call(joinerClient, 'GET', `/api/orgs/${orgId}/invitations`)).statusCode, 403);

  // —— 多组织隔离：第二个组织通过平台直接建，第一个组织的管理员访问不到 ——
  const second = await call(platform, 'POST', '/api/platform/tenants', {
    name: '杭州隔离企业',
    shortName: '隔离',
    description: '',
    departments: ['产品部'],
  });
  assert.equal(second.statusCode, 200, second.body);
  const otherId = second.json().id as string;
  assert.equal((await call(founder, 'GET', `/api/orgs/${otherId}/members`)).statusCode, 403);
  assert.equal((await call(founder, 'GET', `/api/orgs/${otherId}/profile`)).statusCode, 403);
  assert.equal((await call(founder, 'GET', `/api/tenants/${otherId}/courses`)).statusCode, 403);
  // 平台超管对任意组织视为 owner。
  assert.equal((await call(platform, 'GET', `/api/orgs/${otherId}/profile`)).statusCode, 200);

  // 平台账号列表、审计与停用：停用后该账号立刻失去会话。
  const accounts = (await call(platform, 'GET', '/api/platform/accounts?query=joiner')).json();
  assert.equal(accounts.total, 1);
  const reset = await call(platform, 'POST', `/api/platform/accounts/${accounts.items[0].id}/reset-password`);
  assert.equal(reset.statusCode, 200, reset.body);
  assert.match(reset.json().link, /#reset-password\?token=/);
  assert.equal(
    (
      await call(platform, 'POST', `/api/platform/accounts/${accounts.items[0].id}/status`, {
        status: 'disabled',
      })
    ).statusCode,
    200,
  );
  assert.equal((await call(joinerClient, 'GET', '/api/accounts/me')).statusCode, 401);
  const audit = (await call(platform, 'GET', '/api/platform/audit')).json().items.map((a: any) => a.action);
  for (const action of ['通过组织创建申请', '停用账号', '生成密码重置链接'])
    assert.ok(audit.includes(action), `审计缺少 ${action}`);

  // —— 可切换组织与成员关系同一口径 ——
  // specialist 通过加入申请进入第二家组织，于是可切换列表应当等于成员关系集合（按 id 排序）。
  assert.equal(
    (await call(specialist, 'POST', '/api/org-join-requests', { orgId: otherId, message: '跨组织验收' }))
      .statusCode,
    200,
  );
  const otherRequests = (await call(platform, 'GET', `/api/orgs/${otherId}/join-requests`)).json().items;
  assert.equal(
    (
      await call(platform, 'POST', `/api/orgs/${otherId}/join-requests/${otherRequests[0].id}/review`, {
        approved: true,
      })
    ).statusCode,
    200,
  );
  const expected = [orgId, otherId].sort();
  assert.deepEqual(await listed(specialist), expected, '可切换组织必须与成员关系同集合');
  assert.equal(
    (await call(specialist, 'POST', '/api/auth/switch-tenant', { tenantId: otherId })).statusCode,
    200,
  );

  // 老控制台停用成员时只写 members 的话，org_members 仍是 active，列表会把他算进去。
  // 先让 founder 从停放租户切进自己的组织：收口前会话快照里没有组织，切换器列得出来却切不进去，
  // 只能退出重登；现在成员关系成立即可切换，切换后租户级（老控制台）接口随之可用。
  assert.deepEqual(await listed(founder), [orgId]);
  assert.equal((await call(founder, 'POST', '/api/auth/switch-tenant', { tenantId: orgId })).statusCode, 200);
  const legacyMembers = await call(founder, 'GET', `/api/tenants/${orgId}/members`);
  assert.equal(legacyMembers.statusCode, 200, legacyMembers.body);
  const legacyRow = (legacyMembers.json().items as any[]).find((m) => m.email === 'specialist@example.com');
  assert.ok(legacyRow, '邀请接受的成员应当在老表里有一条带账号的记录');
  const saveLegacyMember = (active: boolean) =>
    call(founder, 'PUT', `/api/tenants/${orgId}/members/${legacyRow.id}`, {
      id: legacyRow.id,
      name: legacyRow.name,
      employeeNo: legacyRow.employeeNo,
      department: legacyRow.department || '综合部',
      role: legacyRow.role,
      active,
    });
  assert.equal((await saveLegacyMember(false)).statusCode, 200);
  assert.equal(
    (
      await db.query(
        'SELECT status FROM org_members WHERE org_id=$1 AND account_id=(SELECT id FROM accounts WHERE email=$2)',
        [orgId, 'specialist@example.com'],
      )
    ).rows[0].status,
    'inactive',
    '老表停用成员必须同步组织层，否则成员关系仍说他是活跃成员',
  );
  assert.deepEqual(await listed(specialist), [otherId], '停用后这家组织不再可切');
  assert.equal(
    (await call(specialist, 'POST', '/api/auth/switch-tenant', { tenantId: orgId })).statusCode,
    403,
  );
  // 重新启用后列表与切换一起恢复：证明收回的只是这条状态，不是把成员关系写坏了。
  assert.equal((await saveLegacyMember(true)).statusCode, 200);
  assert.deepEqual(await listed(specialist), expected);

  // 组织被停用：只翻 status 列，隔离读规则（平台端点还会顺手删掉该组织的会话）。
  await db.query("UPDATE organizations SET status='suspended' WHERE id=$1", [otherId]);
  try {
    assert.deepEqual(await listed(specialist), [orgId], '停用的组织不该出现在切换器里');
    assert.equal(
      (await call(specialist, 'POST', '/api/auth/switch-tenant', { tenantId: otherId })).statusCode,
      403,
      '切进已停用的组织只会在下一步被 liveOrg 拒绝',
    );
  } finally {
    await db.query("UPDATE organizations SET status='active' WHERE id=$1", [otherId]);
  }
  assert.deepEqual(await listed(specialist), expected, '恢复后组织重新可选');
});
