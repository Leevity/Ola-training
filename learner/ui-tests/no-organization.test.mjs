import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';

const { JSDOM } = createRequire(new URL('../../packages/classroom-ui/package.json', import.meta.url))(
  'jsdom',
);
globalThis.React = React;

// 「没有可用组织」的文案与判定只有一份，写在 shared/org-access.ts 里；端上只负责外壳。
const { canEnterWorkspace, orgAccessCopy } = await import('../../shared/org-access.ts');
const personal = orgAccessCopy({ tenantId: '' });
const unavailable = orgAccessCopy({ tenantId: 'a' });

test('shared 的空态判定：未入组与组织不可用是两句话，只在列表为空时触发', () => {
  assert.equal(canEnterWorkspace([]), false);
  assert.equal(canEnterWorkspace([{ id: 'a' }]), true);
  // 字段缺失（旧后端、灰度实例）按「进不去」处理，不能在渲染里读 undefined.length。
  assert.equal(canEnterWorkspace(undefined), false);
  assert.equal(canEnterWorkspace(null), false);
  assert.equal(orgAccessCopy({}).title, personal.title, '没有 tenantId 一律按未入组处理');
  assert.notEqual(unavailable.title, personal.title, '入过组但组织不可用不能写成同一句话');
  for (const path of ['../../learner/src/App.tsx', '../../frontend/src/portal.tsx']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(source, /shared\/org-access/, `${path} 应使用 shared 的判定`);
    assert.equal(/尚未加入任何组织|当前组织暂不可用/.test(source), false, `${path} 不该再抄一份空态文案`);
  }
});

/** 用一份 /auth/me 响应挂载学员端，返回渲染文本、请求过的路径与退出次数。 */
async function mountSession(user, tenants) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/#/home',
    pretendToBeVisual: true,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    history: dom.window.history,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  });
  dom.window.scrollTo = () => {};
  const priorFetch = globalThis.fetch;
  const paths = [];
  let logouts = 0;
  globalThis.fetch = async (path) => {
    paths.push(String(path));
    if (path === '/api/auth/me') return Response.json({ user, tenants, csrf: 'fixture-only-csrf' });
    if (path === '/api/auth/logout') {
      logouts++;
      return Response.json({ ok: true });
    }
    throw new Error('空态页不该再请求学习数据：' + String(path));
  };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  const App = (await import('../src/App.tsx')).default;
  await act(async () => root.render(React.createElement(App)));
  return {
    paths,
    text: () => dom.window.document.body.textContent,
    query: (selector) => dom.window.document.querySelector(selector),
    logouts: () => logouts,
    dispose: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      globalThis.fetch = priorFetch;
    },
    click: async (label) => {
      const button = [...dom.window.document.querySelectorAll('button')].find(
        (item) => item.textContent.trim() === label,
      );
      assert.ok(button, `需要「${label}」按钮`);
      await act(async () => button.click());
    },
  };
}

test('未入组的个人账号看到空态而不是空切换器，也不去拉学习数据', async () => {
  const view = await mountSession(
    // 个人账号的会话没有绑定成员：tenantId 与成员关系都是空的。
    { id: 'qa', tenantId: '', memberId: '', name: '虚构学员', department: '' },
    [],
  );
  try {
    assert.ok(view.text().includes(personal.title), view.text());
    assert.ok(view.text().includes(personal.hint), '空态要说清下一步该做什么');
    assert.equal(view.query('select'), null, '没有可选项时不应留下切换器');
    assert.equal(view.paths.filter((path) => path.includes('overview')).length, 0);
    await view.click(personal.action);
    assert.equal(view.logouts(), 1, '退出登录要真的注销会话');
    assert.ok(view.query('input[type="email"]'), '退出后应回到登录页');
  } finally {
    await view.dispose();
  }
});

test('组织被停用后同样给出可操作的空态，而不是一个空的切换器', async () => {
  const view = await mountSession(
    // 会话还停在旧租户上（tenantId 有值），但成员关系已经不含它：组织被停用或解散。
    { id: 'qa', tenantId: 'a', memberId: 'member-a', name: '虚构学员', department: '验收部' },
    [],
  );
  try {
    assert.ok(view.text().includes(unavailable.title), view.text());
    assert.ok(view.text().includes(unavailable.hint), '不能只说「暂无数据」');
    assert.equal(view.paths.filter((path) => path.includes('overview')).length, 0);
    assert.equal(view.text().includes(personal.title), false, '这不是未入组，别写成申请加入');
  } finally {
    await view.dispose();
  }
});

test('me 响应漏掉 tenants 字段时落进空态，而不是把页面渲染成一次崩溃', async () => {
  const view = await mountSession(
    { id: 'qa', tenantId: 'a', memberId: 'member-a', name: '虚构学员', department: '验收部' },
    undefined,
  );
  try {
    assert.ok(view.text().includes(unavailable.title), view.text());
    assert.equal(view.paths.filter((path) => path.includes('overview')).length, 0);
  } finally {
    await view.dispose();
  }
});
