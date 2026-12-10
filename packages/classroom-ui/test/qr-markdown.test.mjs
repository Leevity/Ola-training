import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act } from 'react';

const { JSDOM } = createRequire(new URL('../package.json', import.meta.url))('jsdom');
globalThis.React = React;

const { TotpQrCode, encodeQrMatrix } = await import('../src/auth-form.tsx');
const { MarkdownDocument } = await import('../src/markdown.tsx');
const { extractInviteToken } = await import('../../../shared/auth-gates.ts');

test('TOTP 二维码矩阵：含三处标准定位图案，可为 otpauth 链接生成可访问 SVG', async () => {
  const uri = 'otpauth://totp/ola-training:admin%40ola.local?secret=JBSWY3DPEHPK3PXP&issuer=ola-training';
  const matrix = encodeQrMatrix(uri);
  assert.ok(matrix && matrix.length >= 29);
  for (const [r, c] of [
    [0, 0],
    [0, matrix.length - 7],
    [matrix.length - 7, 0],
  ]) {
    assert.equal(matrix[r][c], true);
    assert.equal(matrix[r + 3][c + 3], true);
    assert.equal(matrix[r + 1][c + 1], false);
  }

  const dom = new JSDOM('<div id="root"></div>');
  const prior = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(TotpQrCode, { value: uri })));
    const svg = dom.window.document.querySelector('svg[role="img"]');
    assert.ok(svg);
    assert.equal(svg.getAttribute('aria-label'), '二次验证绑定二维码');
    assert.ok(svg.querySelector('path')?.getAttribute('d')?.startsWith('M'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('MarkdownDocument 与邀请令牌提取：安全渲染标题、加粗、代码块和外链，拒绝伪造令牌', async () => {
  const token = 'e'.repeat(64);
  assert.equal(extractInviteToken(`https://ola.example/#/invite?token=${token}`), token);
  assert.equal(extractInviteToken(token), token);
  assert.equal(extractInviteToken('https://ola.example/#reset-password?token=' + token), null);
  assert.equal(extractInviteToken('not-a-valid-token'), null);

  const dom = new JSDOM('<div id="root"></div>');
  const prior = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root'));
  const sample = [
    '# 一级标题',
    '- **关键步骤**与`编号`及[规范链接](https://example.com/guide)',
    '```',
    'const safe = "<script>alert(1)</script>";',
    '```',
  ].join('\n');
  try {
    await act(async () => root.render(React.createElement(MarkdownDocument, { text: sample })));
    const doc = dom.window.document;
    assert.equal(doc.querySelector('h2')?.textContent, '一级标题');
    assert.equal(doc.querySelector('strong')?.textContent, '关键步骤');
    assert.equal(doc.querySelector('p code')?.textContent, '编号');
    assert.equal(doc.querySelector('a')?.getAttribute('href'), 'https://example.com/guide');
    assert.equal(doc.querySelector('script'), null);
    assert.match(doc.querySelector('pre code')?.textContent ?? '', /<script>alert\(1\)<\/script>/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});
