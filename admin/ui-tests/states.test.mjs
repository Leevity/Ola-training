import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act } from 'react';
const { JSDOM } = createRequire(new URL('../../packages/classroom-ui/package.json', import.meta.url))(
  'jsdom',
);

/**
 * P5-D 验收：三端共用的空态/错误态要能被读屏识别，弹窗要有可访问名并接管焦点。
 * 这里只测 admin 的 UI 套件；学员端同一组组件的无障碍语义由 resilience 用例覆盖。
 */
async function mount(render) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(render()));
  return {
    document: dom.window.document,
    async rerender(next) {
      await act(async () => root.render(next()));
    },
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, prior);
    },
  };
}

test('加载与失败态有可访问角色，重试按钮可用；空态给出标题与后续动作', async () => {
  const { Loading, ErrorState, Empty } = await import('../src/ui.tsx');
  let retries = 0;
  const view = await mount(() =>
    React.createElement(
      'div',
      null,
      React.createElement(Loading, { text: '正在读取成员…' }),
      React.createElement(ErrorState, {
        message: '成员列表读取失败：连接中断',
        retry: () => {
          retries++;
        },
        action: '重试读取成员',
      }),
      React.createElement(Empty, {
        title: '暂无成员',
        hint: '添加成员后即可分配任务',
        action: '添加成员',
        onAction: () => {},
      }),
    ),
  );
  try {
    const doc = view.document;
    const status = doc.querySelector('[role="status"]');
    assert.equal(status?.textContent, '正在读取成员…', '加载态要用 role=status 播报一次');
    const alert = doc.querySelector('[role="alert"]');
    assert.match(alert?.textContent ?? '', /连接中断/, '失败原因必须直接呈现，不能只留空白列表');
    const retry = [...doc.querySelectorAll('button')].find((b) => b.textContent === '重试读取成员');
    assert.ok(retry, '失败态要给出明确命名的重试入口');
    await act(async () => retry.click());
    assert.equal(retries, 1);

    assert.equal(doc.querySelector('.empty h3')?.textContent, '暂无成员');
    const action = [...doc.querySelectorAll('.empty button')][0];
    assert.equal(action?.textContent, '添加成员');
  } finally {
    await view.close();
  }
});

test('弹窗有可访问名、接管焦点，Esc 关闭', async () => {
  const { Modal } = await import('../src/ui.tsx');
  let closed = 0;
  const view = await mount(() =>
    React.createElement(
      Modal,
      {
        title: '编辑成员',
        description: '修改后保存即生效',
        onClose: () => {
          closed++;
        },
      },
      React.createElement('input', { 'aria-label': '姓名' }),
    ),
  );
  try {
    const doc = view.document;
    const dialog = doc.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    const labelId = dialog.getAttribute('aria-labelledby');
    assert.ok(labelId, '弹窗必须有 aria-labelledby');
    assert.equal(doc.getElementById(labelId)?.textContent, '编辑成员');
    assert.equal(dialog.contains(doc.activeElement), true, '打开后焦点应落在弹窗内');
    await act(async () => {
      doc.dispatchEvent(new view.document.defaultView.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(closed, 1);
  } finally {
    await view.close();
  }
});
