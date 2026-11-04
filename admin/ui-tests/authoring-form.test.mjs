import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act } from 'react';
const { JSDOM } = createRequire(new URL('../../packages/classroom-ui/package.json', import.meta.url))(
  'jsdom',
);
globalThis.React = React;
async function setup({ configured = false, createFailure = false, detailFailure = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const originalFetch = globalThis.fetch;
  const counts = { creates: 0, commands: 0, details: 0 };
  const state = { configured, createFailure, detailFailure, statusFailure: false };
  const jobs = [
    { id: 'j1', courseId: 'c1', state: 'awaiting_outline', createdAt: '2026-10-17T00:00:00Z' },
    { id: 'j2', courseId: 'c1', state: 'paused', createdAt: '2026-10-16T00:00:00Z' },
  ];
  const outline = {
    id: 's',
    type: 'slide',
    title: '原始标题',
    description: '说明',
    keyPoints: ['确认需求'],
    order: 1,
  };
  const detail = (id) => ({
    ...jobs.find((j) => j.id === id),
    revision: 1,
    outline: [outline],
    completedScenes: 0,
    totalScenes: 1,
    courseTitle: '验收课程',
    model: 'fixture-only',
  });
  const failure = (message) => Response.json({ error: { code: 'QA', message } }, { status: 503 });
  globalThis.fetch = async (path, options) => {
    if (path === '/api/auth/me')
      return Response.json({ user: { id: 'qa', tenantId: 'qa', memberId: 'm' }, csrf: 'fixture-only-csrf' });
    if (path.endsWith('/authoring/status'))
      return state.statusFailure
        ? failure('模拟模型状态读取失败')
        : Response.json({ configured: state.configured });
    if (path.endsWith('/authoring/jobs') && options.method === 'POST') {
      counts.creates++;
      return state.createFailure ? failure('模拟提交失败') : Response.json({ id: 'j1' });
    }
    if (path.endsWith('/authoring/jobs')) return Response.json({ items: jobs });
    if (path.endsWith('/outline'))
      return Response.json({ ...detail('j1'), revision: 2, outline: JSON.parse(options.body).outlines });
    if (path.endsWith('/commands')) {
      counts.commands++;
      return Response.json(detail('j1'));
    }
    if (path.endsWith('/authoring/jobs/j1') || path.endsWith('/authoring/jobs/j2')) {
      counts.details++;
      return state.detailFailure
        ? failure('模拟任务读取失败')
        : Response.json(detail(path.split('/').at(-1)));
    }
    if (path.endsWith('/openmaic/jobs')) return Response.json({ items: [] });
    return Response.json({ configured: false, connected: false });
  };
  await (await import('../src/api.ts')).me();
  const { IntegrationDialog } = await import('../src/service-dialogs.tsx');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  let closes = 0;
  await act(async () =>
    root.render(
      React.createElement(IntegrationDialog, {
        canConfigure: true,
        courses: [
          { id: 'c1', title: '验收课程', status: 'draft', kind: 'learn' },
          { id: 'c2', title: '另一课程', status: 'draft', kind: 'learn' },
        ],
        knowledge: [{ id: 'k', name: '验收资料', status: 'ready' }],
        onClose: () => closes++,
        onDataChange: async () => {},
      }),
    ),
  );
  const buttons = (text) =>
    [...document.querySelectorAll('button')].filter(
      (b) => b.textContent.trim() === text || b.getAttribute('aria-label') === text,
    );
  const click = (text) => act(async () => buttons(text)[0].click());
  const edit = async (selector, value) =>
    act(async () => {
      const node = document.querySelector(selector);
      Object.getOwnPropertyDescriptor(
        node.tagName === 'TEXTAREA'
          ? dom.window.HTMLTextAreaElement.prototype
          : node.tagName === 'SELECT'
            ? dom.window.HTMLSelectElement.prototype
            : dom.window.HTMLInputElement.prototype,
        'value',
      ).set.call(node, value);
      node.dispatchEvent(
        new dom.window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
      );
    });
  const escape = () =>
    act(async () =>
      document.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    );
  return {
    dom,
    state,
    counts,
    buttons,
    click,
    edit,
    escape,
    get closes() {
      return closes;
    },
    close: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      globalThis.fetch = originalFetch;
    },
  };
}

test('制课表单：要求、资料及课程选择均保护离页，取消保留，明确放弃后才加载任务', async () => {
  const v = await setup();
  try {
    await v.edit('form textarea', '未提交的制课要求');
    await v.click('关闭弹窗');
    assert.ok(v.buttons('放弃修改并关闭')[0]);
    assert.equal(v.closes, 0);
    assert.equal(document.activeElement, v.buttons('继续编辑')[0]);
    await v.escape();
    assert.equal(document.querySelector('form textarea').value, '未提交的制课要求');
    const before = new v.dom.window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(before);
    assert.equal(before.defaultPrevented, true);
    await act(async () => document.querySelector('[role="tab"]:last-child').click());
    assert.ok(v.buttons('放弃修改并切换')[0]);
    await v.click('继续编辑');
    assert.equal(document.querySelector('form textarea').value, '未提交的制课要求');
    await v.edit('form textarea', '');
    await act(async () => document.querySelector('form input[type="checkbox"]').click());
    await v.click('关闭弹窗');
    assert.ok(v.buttons('放弃修改并关闭')[0]);
    await v.escape();
    assert.equal(document.querySelector('form input[type="checkbox"]').checked, true);
    await act(async () => document.querySelector('form input[type="checkbox"]').click());
    await v.edit('form select', 'c2');
    await v.click('关闭弹窗');
    assert.ok(v.buttons('放弃修改并关闭')[0]);
    await v.escape();
    assert.equal(document.querySelector('form select').value, 'c2');
    await act(async () => v.buttons('查看')[0].click());
    assert.ok(v.buttons('放弃修改并加载')[0]);
    assert.equal(v.counts.details, 0);
    await v.click('继续编辑');
    assert.equal(document.querySelector('form select').value, 'c2');
    await act(async () => v.buttons('查看')[0].click());
    await v.click('放弃修改并加载');
    assert.equal(document.querySelector('form'), null);
    assert.equal(document.querySelector('input').value, '原始标题');
    await v.click('新建制课任务');
    assert.equal(document.querySelector('form textarea').value, '');
    assert.equal(document.querySelector('form select').value, 'c1');
  } finally {
    await v.close();
  }
});

test('未配置或状态读取失败：生成、确认及重试关闭；大纲仍可保存，刷新后恢复入口', async () => {
  const v = await setup();
  try {
    assert.equal(v.buttons('生成大纲')[0].disabled, true);
    await v.edit('form textarea', '虚构制课要求');
    await act(async () =>
      document
        .querySelector('form')
        .dispatchEvent(new v.dom.window.Event('submit', { bubbles: true, cancelable: true })),
    );
    assert.equal(v.counts.creates, 0);
    assert.match(document.querySelector('[role="alert"]').textContent, /尚未配置/);
    await act(async () => v.buttons('查看')[0].click());
    await v.click('放弃修改并加载');
    assert.equal(v.buttons('确认大纲并生成课堂')[0].disabled, true);
    await v.edit('input', '可离线修改的大纲');
    assert.equal(v.buttons('保存大纲')[0].disabled, false);
    await v.click('保存大纲');
    assert.equal(document.querySelector('input').value, '可离线修改的大纲');
    assert.equal(v.counts.commands, 0);
    v.state.statusFailure = true;
    await v.click('刷新状态');
    assert.equal(v.buttons('确认大纲并生成课堂')[0].disabled, true);
    assert.match(document.querySelector('[role="alert"]').textContent, /状态读取失败/);
    v.state.statusFailure = false;
    v.state.configured = true;
    await v.click('刷新状态');
    assert.equal(v.buttons('确认大纲并生成课堂')[0].disabled, false);
    await act(async () => v.buttons('查看')[1].click());
    assert.equal(v.buttons('保留已完成内容并重试')[0].disabled, false);
    v.state.configured = false;
    await v.click('刷新状态');
    assert.equal(v.buttons('保留已完成内容并重试')[0].disabled, true);
    assert.equal(v.counts.commands, 0);
  } finally {
    await v.close();
  }
});

test('提交失败保留表单；提交确认后详情失败只能只读恢复，不能重复生成', async () => {
  const v = await setup({ configured: true, createFailure: true });
  try {
    await v.edit('form textarea', '提交恢复验收');
    await v.click('生成大纲');
    assert.equal(v.counts.creates, 1);
    assert.equal(document.querySelector('form textarea').value, '提交恢复验收');
    await v.click('关闭弹窗');
    assert.ok(v.buttons('放弃修改并关闭')[0]);
    await v.escape();
    v.state.createFailure = false;
    v.state.detailFailure = true;
    await v.click('生成大纲');
    assert.equal(v.counts.creates, 2);
    assert.equal(document.querySelector('form'), null);
    assert.match(document.querySelector('[role="alert"]').textContent, /任务已提交/);
    assert.ok(v.buttons('重试读取任务')[0]);
    assert.equal(v.buttons('新建制课任务')[0].disabled, true);
    await v.click('重试读取任务');
    assert.equal(v.counts.creates, 2);
    assert.ok(v.buttons('重试读取任务')[0]);
    v.state.detailFailure = false;
    await v.click('重试读取任务');
    assert.equal(v.counts.creates, 2);
    assert.equal(v.buttons('重试读取任务').length, 0);
    assert.equal(document.querySelector('input').value, '原始标题');
    await v.click('关闭弹窗');
    assert.equal(v.closes, 1);
    assert.equal(v.buttons('放弃修改并关闭').length, 0);
  } finally {
    await v.close();
  }
});
