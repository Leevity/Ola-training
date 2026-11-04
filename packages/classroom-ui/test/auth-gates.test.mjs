import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';

const { JSDOM } = createRequire(new URL('../package.json', import.meta.url))('jsdom');
// 组件按 classic JSX 编译，运行时需要全局 React（与三端 ui-tests 的既有写法一致）。
globalThis.React = React;

const {
  AUTH_COPY,
  PASSWORD,
  busyLabel,
  emailField,
  newPasswordField,
  oneTimeCodeField,
  parseAuthLink,
  roleLabel,
  validateNewPassword,
} = await import('../../../shared/auth-gates.ts');

const OK_TOKEN = 'a'.repeat(64);
const { createElement } = React;
const h = createElement;

/**
 * 三端登录闸门的共享契约（`shared/auth-gates.ts`）与共享表单状态（`src/auth-form.tsx`）。
 * 断言的是两条会真正分化的线：一次性链接的解析规则，以及「进行中 / 校验 / 错误 / 收尾」的唯一流程。
 */

test('一次性链接只认两种路径与 64 位十六进制令牌', () => {
  assert.deepEqual(parseAuthLink(`#reset-password?token=${OK_TOKEN}`), { kind: 'reset', token: OK_TOKEN });
  assert.deepEqual(parseAuthLink(`#/invite?token=${OK_TOKEN}`), { kind: 'invite', token: OK_TOKEN });
  assert.equal(parseAuthLink('#reset-password'), null, '缺令牌必须当作无效链接');
  assert.equal(parseAuthLink(`#reset-password?token=${'f'.repeat(63)}`), null, '63 位不是 32 字节');
  assert.equal(parseAuthLink(`#invite?token=${'g'.repeat(64)}`), null, '非十六进制不能用');
  assert.equal(parseAuthLink(`#admin?token=${OK_TOKEN}`), null, '未知路径不放行');
});

test('新密码只判两件事：一致与够长', () => {
  const short = 'a'.repeat(PASSWORD.min - 1);
  assert.equal(validateNewPassword('abc', 'abd'), AUTH_COPY.password.mismatch);
  assert.equal(validateNewPassword(short, short), AUTH_COPY.password.tooShort);
  assert.equal(validateNewPassword('a'.repeat(PASSWORD.min), 'a'.repeat(PASSWORD.min)), '');
});

test('输入框属性由共享常量给出，端上不可能漏掉 autoComplete 或长度', () => {
  assert.equal(newPasswordField.minLength, PASSWORD.min);
  assert.equal(newPasswordField.maxLength, PASSWORD.max);
  assert.equal(newPasswordField.autoComplete, 'new-password');
  assert.equal(emailField.maxLength, PASSWORD.emailMax);
  assert.equal(emailField.autoComplete, 'username');
  assert.equal(oneTimeCodeField.maxLength, PASSWORD.totpLength);
  assert.equal(oneTimeCodeField.autoComplete, 'one-time-code');
});

test('进行中文案与角色显示名只有一处定义', () => {
  assert.equal(busyLabel('保存'), '正在保存…');
  assert.equal(roleLabel('owner'), '组织创建者');
  assert.equal(roleLabel('manager'), '组织管理员');
  assert.equal(roleLabel('member'), '基础用户');
});

test('三端不再有第二份解析规则、口令长度与提交文案', () => {
  for (const end of ['admin', 'learner', 'frontend']) {
    const source = readFileSync(new URL(`../../../${end}/src/auth-gates.tsx`, import.meta.url), 'utf8');
    assert.equal(source.includes('../../shared/auth-gates.ts'), true, `${end} 没有引用共享契约`);
    assert.equal(source.includes('a-f0-9]{64}'), false, `${end} 又抄了一遍令牌正则`);
    assert.equal(/minLength=\{12\}|maxLength=\{128\}/.test(source), false, `${end} 又硬编码了口令长度`);
    assert.equal(source.includes('两次输入的新密码不一致'), false, `${end} 又复制了一遍文案`);
    assert.equal(/useState\(\(\) => \{/.test(source), false, `${end} 又把请求塞进渲染初值`);
  }
});

async function mount(node) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://ola.test/#/login' });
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
  const view = {
    dom,
    read: (selector) => dom.window.document.querySelector(selector),
    render: async (next) => {
      await act(async () => root.render(next));
    },
    click: async (selector) => {
      await act(async () => {
        view.read(selector).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
    },
  };
  await view.render(node);
  view.unmount = async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  };
  return view;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 预先造好一个失败响应：立刻挂一个 catch，测试进程不会报「未处理的 Promise 拒绝」。 */
function rejected(error) {
  const promise = Promise.reject(error);
  promise.catch(() => undefined);
  return promise;
}

/** 表单骨架：把钩子结果摊成可断言的 DOM。`impl` 是可变对象，换实现不必重挂组件。 */
const makeFormProbe =
  (useAuthSubmit) =>
  ({ impl }) => {
    const state = useAuthSubmit(impl);
    return h(
      'div',
      null,
      h('button', { onClick: state.submit }, '提交'),
      h('p', { className: 'busy' }, String(state.busy)),
      h('p', { className: 'error', role: 'alert' }, state.error),
    );
  };

test('提交进行中连点只发一次请求，成功后才交给调用方收尾', async () => {
  const { useAuthSubmit } = await import('../src/auth-form.tsx');
  const Probe = makeFormProbe(useAuthSubmit);
  const holder = { gate: deferred() };
  const done = [];
  let calls = 0;
  const impl = {
    run: () => {
      calls += 1;
      return holder.gate.promise;
    },
    onDone: () => done.push(1),
  };
  const view = await mount(h(Probe, { impl }));
  try {
    await view.click('button');
    assert.equal(view.read('.busy').textContent, 'true');
    await view.click('button');
    assert.equal(calls, 1, '请求飞行中的第二次点击必须被拦下');
    assert.equal(done.length, 0, '还没返回不能收尾');
    await act(async () => holder.gate.resolve());
    assert.equal(done.length, 1, '成功后收尾一次');
    assert.equal(view.read('.busy').textContent, 'false');

    // 失败：错误取服务端消息，且不触发收尾。
    holder.gate = { promise: rejected(new Error('原密码不正确')) };
    await view.click('button');
    assert.equal(calls, 2, '上一次结束后要能再次提交');
    assert.equal(view.read('.error').textContent, '原密码不正确');
    assert.equal(done.length, 1, '失败不能假装完成');
    assert.equal(view.read('.busy').textContent, 'false');
  } finally {
    await view.unmount();
  }
});

test('校验不通过就不打服务端，直接把提示写给用户', async () => {
  const { useAuthSubmit } = await import('../src/auth-form.tsx');
  const Probe = makeFormProbe(useAuthSubmit);
  let calls = 0;
  const impl = {
    run: async () => {
      calls += 1;
    },
    validate: () => AUTH_COPY.password.mismatch,
  };
  const view = await mount(h(Probe, { impl }));
  try {
    await view.click('button');
    assert.equal(calls, 0);
    assert.equal(view.read('.error').textContent, AUTH_COPY.password.mismatch);
    assert.equal(view.read('.busy').textContent, 'false');
    // 用户改对口令后再次提交：旧错误被清空，请求真正发出。
    impl.validate = () => '';
    await view.click('button');
    assert.equal(view.read('.error').textContent, '');
    assert.equal(calls, 1);
  } finally {
    await view.unmount();
  }
});

const makeInfoProbe =
  (useLoadInfo) =>
  ({ token, load }) => {
    const state = useLoadInfo(token, load);
    return h(
      'div',
      null,
      h('p', { className: 'loading' }, String(state.loading)),
      h('p', { className: 'name' }, state.data?.memberName ?? ''),
      h('p', { className: 'error', role: 'alert' }, state.error),
    );
  };

test('邀请核对：一次渲染只拉一次，令牌变化会重拉，失败给出错误而不是停在核对中', async () => {
  const { useLoadInfo } = await import('../src/auth-form.tsx');
  const Probe = makeInfoProbe(useLoadInfo);
  const calls = [];
  const holder = { gate: deferred() };
  const load = (token) => {
    calls.push(token);
    return holder.gate.promise;
  };
  const view = await mount(h(Probe, { token: OK_TOKEN, load }));
  try {
    assert.equal(view.read('.loading').textContent, 'true');
    assert.deepEqual(calls, [OK_TOKEN], '同一枚令牌不能请求两遍');
    await act(async () => holder.gate.resolve({ memberName: '张三' }));
    assert.equal(view.read('.name').textContent, '张三');
    assert.equal(view.read('.loading').textContent, 'false');

    // 换成另一枚令牌（重新打开链接）：回到加载态并重新拉取。
    holder.gate = deferred();
    const other = 'b'.repeat(64);
    await view.render(h(Probe, { token: other, load }));
    assert.deepEqual(calls, [OK_TOKEN, other]);
    assert.equal(view.read('.loading').textContent, 'true');

    holder.gate.reject(new Error('邀请已被使用'));
    await act(async () => holder.gate.promise.catch(() => undefined));
    assert.equal(view.read('.error').textContent, '邀请已被使用');
    assert.equal(view.read('.loading').textContent, 'false');
  } finally {
    await view.unmount();
  }
});

test('卸载后到达的响应被丢弃，不再触发渲染', async () => {
  const { useLoadInfo } = await import('../src/auth-form.tsx');
  const late = deferred();
  let renders = 0;
  const Probe = () => {
    renders += 1;
    const state = useLoadInfo(OK_TOKEN, () => late.promise);
    return h('p', { className: 'name' }, state.data?.memberName ?? '');
  };
  const view = await mount(h(Probe));
  await view.unmount();
  // `window.close()` 之后 jsdom 的节点不可再读，因此这里用渲染次数证明响应被丢弃。
  const before = renders;
  late.resolve({ memberName: '李四' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(renders, before, '卸载后不应因为状态写入而重渲染');
});

const CopyProbe = ({ useCopy, resetMs = 20 }) => {
  const { copied, copy } = useCopy(resetMs);
  return h(
    'div',
    null,
    h('button', { onClick: () => void copy('s3cr3t') }, '复制'),
    h('p', { className: 'copied' }, String(copied)),
  );
};

test('复制密钥：成功给一次性反馈，失败不假装已复制', async () => {
  const { useCopy } = await import('../src/auth-form.tsx');
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const written = [];
  const setClipboard = (writeText) =>
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      // react-dom 启动时会读 userAgent，替换 navigator 必须把它一起带上。
      value: { userAgent: 'node', clipboard: { writeText } },
    });
  setClipboard(async (value) => written.push(value));
  const view = await mount(h(CopyProbe, { useCopy }));
  try {
    await view.click('button');
    assert.deepEqual(written, ['s3cr3t']);
    assert.equal(view.read('.copied').textContent, 'true');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
    assert.equal(view.read('.copied').textContent, 'false', '反馈会自动收起');
  } finally {
    await view.unmount();
  }

  setClipboard(async () => {
    throw new Error('不允许访问剪贴板');
  });
  const failing = await mount(h(CopyProbe, { useCopy }));
  try {
    await failing.click('button');
    assert.equal(failing.read('.copied').textContent, 'false', '写入失败不能显示「已复制」');
  } finally {
    await failing.unmount();
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
    else delete globalThis.navigator;
  }
});
