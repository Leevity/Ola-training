import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act } from 'react';

const { JSDOM } = createRequire(new URL('../package.json', import.meta.url))('jsdom');
// 组件按 classic JSX 编译，运行时需要全局 React（与三端 ui-tests 的既有写法一致）。
globalThis.React = React;

/**
 * P5 验收：录音控件的可访问名与状态朗读、离线禁用，以及渲染异常兜底的匿名上报。
 * 只断言组件自己负责的部分——服务端如何记录上报由 backend/tests/ops.test.ts 覆盖。
 */
async function mount(prepare, render) {
  const dom = new JSDOM(`<div id="root"></div>`, { url: 'https://ola.test/#/training/abc' });
  prepare?.(dom.window);
  const globals = {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const prior = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => root.render(render()));
    return { dom, root, html: () => dom.window.document.body.innerHTML };
  } finally {
    // 调用方负责 unmount，这里只登记恢复动作，避免提前拆掉仍要断言的 DOM。
    mount.cleanup = async () => {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, value] of Object.entries(prior)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
      mount.cleanup = undefined;
    };
  }
}

test('录音按钮有可访问名与按下状态，离线时禁用并朗读原因', async () => {
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const priorRecorder = globalThis.MediaRecorder;
  const setOnline = (onLine) =>
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      // react-dom 启动时会读 userAgent，替换 navigator 必须把它一起带上。
      value: {
        onLine,
        userAgent: 'node',
        mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
      },
    });
  setOnline(true);
  globalThis.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
  };
  setOnline(true);
  const { VoiceRecorder } = await import('../src/voice-recorder.tsx');
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  // 录音前的一次性告知已经确认过：直接测录音按钮本身，而不是告知框里的确认键。
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => '1', setItem: () => {} },
  });
  const view = await mount(
    // jsdom 默认按 URL 判断安全上下文但不保证为 true，录音能力探测以它为前置条件。
    (win) => Object.defineProperty(win, 'isSecureContext', { configurable: true, value: true }),
    () => React.createElement(VoiceRecorder, { retentionDays: 30, noticeId: 'qa' }),
  );
  try {
    const group = view.dom.window.document.querySelector('[role="group"][aria-label="语音录音"]');
    assert.ok(group, '录音控件需要有分组可访问名');
    const button = group.querySelector('.voice-record-button');
    assert.equal(button.textContent.includes('按住说话'), true);
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(button.disabled, false);
    assert.match(
      view.dom.window.document.getElementById('voice-record-hint').textContent,
      /松开后自动上传识别/,
    );
    assert.equal(
      view.dom.window.document.getElementById('voice-record-hint').getAttribute('aria-live'),
      'polite',
    );

    // 离线：按钮禁用，提示语说明恢复后再录，而不是让用户录完再上传失败。
    setOnline(false);
    await act(async () => {
      globalThis.window.dispatchEvent(new globalThis.window.Event('offline'));
    });
    assert.equal(group.querySelector('.voice-record-button').disabled, true);
    assert.match(view.dom.window.document.getElementById('voice-record-hint').textContent, /网络已断开/);
  } finally {
    await mount.cleanup();
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage);
    else delete globalThis.localStorage;
    if (priorRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = priorRecorder;
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
    else delete globalThis.navigator;
  }
});

test('渲染异常显示可操作错误页并匿名上报，不含会话与正文', async () => {
  const posts = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posts.push({ url, init });
    return new Response(null, { status: 204 });
  };
  const { AppBoundary } = await import('../src/app-boundary.tsx');
  const Boom = () => {
    throw new Error('QA 渲染失败');
  };
  const view = await mount(null, () =>
    React.createElement(AppBoundary, { app: 'mobile' }, React.createElement(Boom)),
  );
  try {
    const alert = view.dom.window.document.querySelector('[role="alert"]');
    assert.ok(alert, '异常时必须给出 role=alert 的错误页而不是白屏');
    assert.match(alert.textContent, /QA 渲染失败/);
    assert.equal(view.dom.window.document.querySelectorAll('.app-boundary-retry').length, 1);

    assert.equal(posts.length, 1, '异常只上报一次');
    assert.equal(posts[0].url, '/api/client-error');
    assert.equal(posts[0].init.method, 'POST');
    assert.equal(posts[0].init.credentials, 'same-origin');
    const body = JSON.parse(posts[0].init.body);
    assert.deepEqual(Object.keys(body).sort(), ['app', 'message', 'route', 'stack']);
    assert.equal(body.app, 'mobile');
    assert.equal(body.message, 'QA 渲染失败');
    assert.match(body.route, /^#\/training\/abc/);
    assert.equal(/cookie|csrf|password/i.test(posts[0].init.body), false);
  } finally {
    await mount.cleanup();
    globalThis.fetch = priorFetch;
  }
});
