import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act } from 'react';
const { JSDOM } = createRequire(new URL('../../packages/classroom-ui/package.json', import.meta.url))(
  'jsdom',
);
globalThis.React = React;

/**
 * 个人空间 / 组织端 / 平台端现在都读真实接口。这里用 fetch 替身返回固定 JSON，
 * 断言每个页面至少请求了自己的数据接口，并且按角色渲染正确的内容。
 */
const account = {
  user: { id: 'acct-li', email: 'li@ola.local', name: '李一舟', platformAdmin: false },
  organizations: [
    {
      id: 'org-shanghai',
      name: '上海海川科技有限公司',
      code: 'OLA-0001',
      shortName: '海川科技',
      industry: '互联网',
      description: '客户培训',
      status: 'active',
      ownerAccountId: 'acct-li',
      departments: ['客户成功', '销售部'],
      createdAt: '2026-08-01T00:00:00.000Z',
      role: 'owner',
      memberId: 'm-1',
      department: '客户成功',
      joined: true,
    },
    {
      id: 'org-hangzhou',
      name: '杭州明远贸易有限公司',
      code: 'OLA-0002',
      shortName: '明远贸易',
      industry: '零售贸易',
      description: '跨境贸易培训',
      status: 'active',
      ownerAccountId: 'acct-chen',
      departments: ['运营部'],
      createdAt: '2026-08-10T00:00:00.000Z',
      role: 'manager',
      memberId: 'm-2',
      department: '运营部',
      joined: true,
    },
  ],
  applications: [],
  joinRequests: [],
  invitations: [],
  mustChangePassword: false,
};

const calls = [];

/**
 * 知识文件的状态由本测试驱动：先返回「待解析」，点击重新解析后返回「已解析」，
 * 用来验证页面在解析完成后会重新拉取列表并更新状态列。
 */
let parsed = false;
const baseKnowledge = () => ({
  id: 'k-1',
  tenantId: 'org-shanghai',
  name: '客服话术.txt',
  category: '业务资料',
  size: 2048,
  mime: 'text/plain',
  status: parsed ? 'ready' : 'pending',
  hasBlob: true,
  updatedAt: '2026-08-02T00:00:00.000Z',
  textLength: parsed ? 12 : 0,
});
const parsedFile = () => ({
  ...baseKnowledge(),
  status: 'ready',
  textLength: 12,
});
/** 只按接口本身匹配，查询串（如 `?limit=200`）不影响路由。 */
const resolve = (pathname) => pathname.split('?')[0];

function respond(path, method) {
  if (path === '/api/accounts/me') return [200, account];
  if (path === '/api/auth/me') return [200, { user: account.user, csrf: 'csrf', tenants: [] }];
  if (path === '/api/orgs/org-shanghai/profile')
    return [200, { ...account.organizations[0], revision: 3, role: 'owner', status: 'active' }];
  if (path === '/api/orgs/org-shanghai/members')
    return [
      200,
      {
        total: 1,
        items: [
          {
            id: 'm-1',
            orgId: 'org-shanghai',
            accountId: 'acct-li',
            name: '李一舟',
            email: 'li@ola.local',
            role: 'owner',
            department: '客户成功',
            employeeNo: 'ADMIN',
            status: 'active',
            joinedAt: '2026-08-01T00:00:00.000Z',
          },
        ],
      },
    ];
  if (path === '/api/orgs/org-shanghai/join-requests') return [200, { items: [] }];
  if (path === '/api/orgs/missing/profile')
    return [404, { error: { code: 'NOT_FOUND', message: '记录不存在或不可访问' } }];
  if (path === '/api/orgs/org-hangzhou/profile')
    return [403, { error: { code: 'ORG_FORBIDDEN', message: '你不在该组织中，无法访问' } }];
  if (path === '/api/orgs/org-shanghai/tasks-gone') return [404, { error: { message: '不存在' } }];
  // 组织端内容接口：知识、课程、题库、成员分组、任务与概览。
  if (path === '/api/orgs/org-shanghai/knowledge')
    return [
      200,
      {
        total: 1,
        limit: 200,
        offset: 0,
        items: [baseKnowledge()],
      },
    ];
  if (path === '/api/orgs/org-shanghai/knowledge/k-1/parse') {
    parsed = true;
    return [200, parsedFile()];
  }
  if (path === '/api/orgs/org-shanghai/knowledge-categories')
    return [200, { items: [{ name: '业务资料', files: 1, ready: parsed ? 1 : 0 }] }];
  if (path === '/api/orgs/org-shanghai/courses') return [200, { items: [] }];
  if (path === '/api/orgs/org-shanghai/course-categories') return [200, { items: [] }];
  if (path === '/api/orgs/org-shanghai/questions') return [200, { items: [], total: 0 }];
  if (path === '/api/orgs/org-shanghai/member-groups') return [200, { items: [], total: 0 }];
  if (path === '/api/orgs/org-shanghai/tasks') return [200, { items: [] }];
  if (path === '/api/orgs/org-shanghai/reports/overview')
    if (path === '/api/orgs/org-shanghai/task-templates') return [200, { items: [] }];
  if (path === '/api/orgs/org-shanghai/home-layout')
    return [200, { banners: [], sections: [], recommendations: [], revision: 3, configured: false }];
  if (path === '/api/orgs/org-shanghai/notices') return [200, { items: [] }];
  if (path === '/api/orgs/org-shanghai/reports/courses')
    return [200, { total: 0, assigned: 0, completed: 0, completionRate: null, items: [] }];
  if (path === '/api/orgs/org-shanghai/reports/members') return [200, { items: [] }];
  return [
    200,
    {
      courses: 2,
      publishedCourses: 1,
      knowledge: 3,
      publishedTasks: 1,
      assignments: 4,
      completed: 1,
      completionRate: 25,
    },
  ];
  if (path.startsWith('/api/orgs/org-hangzhou/'))
    return [403, { error: { code: 'ORG_FORBIDDEN', message: '你不在该组织中，无法访问' } }];
  if (path.startsWith('/api/orgs/missing/'))
    return [404, { error: { code: 'NOT_FOUND', message: '记录不存在或不可访问' } }];
  if (path.startsWith('/api/tenants/org-shanghai/courses')) return [200, { items: [] }];
  if (path.startsWith('/api/tenants/org-shanghai/tasks')) return [200, { items: [] }];
  if (path.startsWith('/api/tenants/org-shanghai/knowledge')) return [200, { items: [], total: 0 }];
  if (path.startsWith('/api/tenants/org-shanghai/members')) return [200, { items: [], total: 0 }];
  if (path === '/api/platform/organizations')
    return [
      200,
      {
        items: [
          {
            ...account.organizations[0],
            members: 1,
            activeMembers: 1,
            courses: 0,
            lastSeenAt: null,
            voiceMinutes: 0,
          },
        ],
      },
    ];
  if (path === '/api/platform/org-applications') return [200, { items: [] }];
  if (path.startsWith('/api/platform/audit')) return [200, { items: [] }];
  if (path.startsWith('/api/platform/accounts')) return [200, { items: [], total: 0 }];
  if (path.startsWith('/api/platform/usage')) return [200, { items: [] }];
  return [404, { error: { code: 'NOT_FOUND', message: `未模拟的接口 ${method} ${path}` } }];
}

// React 19 的 `act` 认为「没有挂起更新」时同步结束，`await act(...)` 只排一个微任务；
// 而 fetch 替身返回的已解析 Promise 与组件里的若干 await 需要多轮宏任务才会落地。
// 用 setImmediate 让出事件循环，更新才会真正提交。
const tick = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

test('路由分派与页面数据源：每个可见页面都会请求自己的接口并按角色渲染', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/#/login' });
  // Node 21+ 自带只读的 navigator：传输层会用 navigator.onLine 判断离线，这里换成可控对象。
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true, userAgent: 'jsdom' },
    configurable: true,
    writable: true,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    history: dom.window.history,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: clearTimeout,
  });
  dom.window.scrollTo = () => {};
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = (init.method || 'GET').toUpperCase();
    calls.push(`${method} ${path}`);
    const [status, body] = respond(resolve(path), method);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };

  const { parseRoute } = await import('../src/routes.ts');
  const { PrototypeApp } = await import('../src/prototype/app.tsx');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  const flush = async () => {
    for (let i = 0; i < 6; i++) await tick();
  };
  const main = () => (document.querySelector('main') ?? document.body).textContent;
  const nav = () =>
    [...document.querySelectorAll('nav[aria-label="原型导航"] a')].map((a) => a.getAttribute('href'));
  const groups = () =>
    [...document.querySelectorAll('nav[aria-label="原型导航"] .nav-group')].map((b) => b.textContent.trim());
  const groupToggles = () => [...document.querySelectorAll('nav[aria-label="原型导航"] .nav-group')];
  const render = async (hash) => {
    dom.window.history.replaceState(null, '', hash);
    await act(async () => root.render(React.createElement(PrototypeApp, { route: parseRoute(hash) })));
    await flush();
    // 重新进入组织会把外壳组件清空重挂：等它把导航渲染出来再断言，避免与被卸载的旧外壳竞争。
    for (let i = 0; i < 20 && !document.querySelector('nav[aria-label="原型导航"]'); i++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  try {
    // —— 路由解析 ——
    assert.deepEqual(parseRoute('#overview'), { kind: 'legacy', page: 'overview' });
    assert.deepEqual(parseRoute('#/register'), { kind: 'register' });
    assert.deepEqual(parseRoute('#/account/organizations/search'), {
      kind: 'account',
      page: 'organizations/search',
    });
    assert.deepEqual(parseRoute('#/account/unknown'), { kind: 'account', page: 'overview' });
    assert.deepEqual(parseRoute('#/platform/organization-applications/app-1'), {
      kind: 'platform',
      page: 'organization-applications',
      param: 'app-1',
    });
    assert.deepEqual(parseRoute('#/org/org-shanghai/courses/list'), {
      kind: 'org',
      orgId: 'org-shanghai',
      page: 'courses/list',
      section: 'courses',
    });
    // 旧版平铺 URL 重定向到新的两段路径，书签不会失效。
    const legacy = (page) => parseRoute(`#/org/org-shanghai/${page}`).page;
    assert.equal(legacy('dashboard'), 'overview');
    assert.equal(legacy('courses'), 'courses/list');
    assert.equal(legacy('tasks'), 'tasks/list');
    assert.equal(legacy('knowledge'), 'knowledge/files');
    assert.equal(legacy('members'), 'settings/members');
    assert.equal(legacy('roles'), 'settings/members');
    assert.equal(legacy('join-requests'), 'settings/join-requests');
    assert.equal(legacy('reports'), 'operations/reports');
    assert.equal(legacy('settings'), 'settings/profile');
    assert.deepEqual(parseRoute('#/org/org-shanghai/unknown'), {
      kind: 'org',
      orgId: 'org-shanghai',
      page: 'overview',
      section: 'overview',
    });

    // —— 登录页：已登录会跳回个人空间；未登录展示真实表单 ——
    await render('#/account/overview');
    assert.match(main(), /你好，李一舟/);
    assert.ok(calls.includes('GET /api/accounts/me'));
    assert.equal(document.querySelector('input[type="password"]'), null);

    // —— 个人空间各页 ——
    await render('#/account/organizations');
    assert.match(main(), /上海海川科技有限公司/);
    assert.match(main(), /组织创建者/);
    await render('#/account/organizations/search');
    assert.ok(document.querySelector('input[placeholder="输入组织 ID 或组织名称"]'));
    await render('#/account/applications');
    assert.match(main(), /还没有提交创建申请/);
    await render('#/account/invitations');
    assert.match(main(), /没有待处理的邀请/);
    await render('#/account/sessions');
    assert.ok(calls.includes('GET /api/auth/sessions'));

    // —— 组织管理端：五个一级分组 + 二级路径 ——
    await render('#/org/org-shanghai/dashboard');
    assert.ok(calls.includes('GET /api/orgs/org-shanghai/profile'));
    assert.match(main(), /上海海川科技有限公司/);
    assert.deepEqual(groups(), ['概览', '知识管理', '课程管理', '任务管理', '运营管理', '系统设置']);
    assert.ok(calls.includes('GET /api/orgs/org-shanghai/reports/overview'));

    // 进入课程库：五组里的课程组自动展开，其余分组折叠。
    await render('#/org/org-shanghai/courses/list');
    assert.ok(calls.includes('GET /api/orgs/org-shanghai/courses'), calls.join('\n'));
    // 概览只有一项，始终可见；其余四组在进入别的页面时收起。
    assert.deepEqual(nav(), [
      '#/org/org-shanghai/overview',
      '#/org/org-shanghai/knowledge/files',
      '#/org/org-shanghai/knowledge/categories',
      '#/org/org-shanghai/knowledge/applications',
      '#/org/org-shanghai/courses/list',
      '#/org/org-shanghai/courses/categories',
      '#/org/org-shanghai/courses/questions',
      '#/org/org-shanghai/courses/classroom',
      '#/org/org-shanghai/courses/training-modes',
      '#/org/org-shanghai/tasks/list',
      '#/org/org-shanghai/tasks/new',
      '#/org/org-shanghai/tasks/progress',
      '#/org/org-shanghai/operations/banners',
      '#/org/org-shanghai/operations/sections',
      '#/org/org-shanghai/operations/notices',
      '#/org/org-shanghai/operations/reports',
      '#/org/org-shanghai/settings/profile',
      '#/org/org-shanghai/settings/members',
      '#/org/org-shanghai/settings/join-requests',
      '#/org/org-shanghai/settings/ai',
      '#/org/org-shanghai/settings/security',
      '#/org/org-shanghai/settings/audit',
    ]);

    // —— 知识库：上传后状态从「待解析」变「已解析」 ——
    await render('#/org/org-shanghai/knowledge/files');
    assert.ok(
      calls.some((c) => c.startsWith('GET /api/orgs/org-shanghai/knowledge?')),
      calls.join('\n'),
    );
    assert.match(main(), /客服话术\.txt/);
    assert.match(main(), /待解析/);
    const parseButton = [...document.querySelectorAll('main button')].find((b) =>
      /重新解析/.test(b.textContent),
    );
    assert.ok(parseButton, '知识库应有重新解析按钮');
    await act(async () => parseButton.click());
    await flush();
    assert.ok(calls.includes('POST /api/orgs/org-shanghai/knowledge/k-1/parse'), calls.join('\n'));
    // 只看表格里的状态列：筛选下拉里本身就有「待解析」选项。
    const statusOf = () => document.querySelector('main table tbody tr td:nth-child(4)').textContent;
    assert.equal(statusOf(), '已解析', '解析后表格状态应为已解析');

    // —— 分组折叠：点击非当前组的分组标题后，该组链接从 DOM 中消失 ——
    await render('#/org/org-shanghai/tasks/list');
    assert.ok(calls.includes('GET /api/orgs/org-shanghai/tasks'), calls.join('\n'));
    const courseGroup = groups().indexOf('课程管理');
    const courseToggle = groupToggles()[courseGroup];
    // 前一次渲染的知识库留在外壳的折叠状态里：课程组仍是展开的，先确认收起再展开。
    assert.equal(courseToggle.getAttribute('aria-expanded'), 'true');
    await act(async () => courseToggle.click());
    await flush();
    assert.equal(groupToggles()[courseGroup].getAttribute('aria-expanded'), 'false');
    assert.ok(!nav().some((href) => href.includes('/courses/')), '收起后课程组链接从 DOM 中消失');
    await act(async () => groupToggles()[courseGroup].click());
    await flush();
    assert.equal(groupToggles()[courseGroup].getAttribute('aria-expanded'), 'true');
    assert.ok(
      nav().some((href) => href.includes('/courses/list')),
      '展开后出现课程库',
    );

    await render('#/org/org-shanghai/settings/members');
    assert.ok(
      calls.some((c) => c.startsWith('GET /api/orgs/org-shanghai/members')),
      calls.join('\n'),
    );
    assert.match(main(), /李一舟/);
    // 不在该组织中：服务端 403 直接展示无权限页，不再渲染导航。
    await render('#/org/org-hangzhou/overview');
    assert.match(main(), /你不在该组织中/);
    assert.deepEqual(nav(), []);
    await render('#/org/missing/overview');
    assert.match(main(), /组织不存在或已被解散/);

    // —— 平台控制台：非平台账号被拒绝 ——
    await render('#/platform/dashboard');
    assert.match(main(), /没有平台控制台权限/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    globalThis.fetch = originalFetch;
  }
});
