// CSP 的策略本身：后端序列化、三份 nginx 的文档级下发、互动组件页的独立策略、上报体的归一化。
// 这个套件不起数据库也不建 app——纯函数与配置文件比对，跑得快，也是 CI 上最容易复现的一类守卫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CSP_REPORT_PATH, cspDirectives, pageCspPolicy, serializeCsp } from '../src/csp.ts';
import { createMetrics, cspUrlIdentity, cspViolationOf } from '../src/ops.ts';
import { sandboxHtml, widgetCsp } from '../../shared/widget-frame.ts';

const read = (end: string) => readFileSync(new URL(`../../${end}/nginx.conf`, import.meta.url), 'utf8');
const ENDS = ['admin', 'learner', 'frontend'];

/** 按块收集 add_header：`{` 压栈、`}` 出栈，proxy 块单独标记（那些头的 CSP 归后端 helmet 管）。 */
function blocks(text: string) {
  const stack: { name: string; headers: string[]; proxy: boolean }[] = [];
  const all: { name: string; headers: string[]; proxy: boolean }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const current = stack[stack.length - 1];
    if (line.startsWith('add_header') && current) current.headers.push(line);
    if (line.endsWith('{')) {
      const name = line.replace(/\s*\{.*$/, '');
      stack.push({ name, headers: [], proxy: false });
      all.push(stack[stack.length - 1]);
    } else if (line.startsWith('proxy_pass')) {
      if (current) current.proxy = true;
    } else if (line.startsWith('}')) {
      stack.pop();
    }
  }
  return all;
}

const valueOf = (directive: string, line: string) =>
  line
    .replace(new RegExp(`^add_header\\s+${directive}\\s+`), '')
    .replace(/\s+always;$/, '')
    .replace(/^"|"$/g, '');

test('页面策略由指令表序列化而来，且带上报入口', () => {
  const policy = pageCspPolicy();
  assert.equal(policy, `${serializeCsp(cspDirectives())}; report-uri ${CSP_REPORT_PATH}`);
  // 逐条点名：这几项才是「关掉内联脚本、关掉外联、关掉别人嵌我们」的实际承担者。
  for (const fragment of [
    "script-src 'self'",
    "script-src-attr 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "frame-src 'self'",
    `report-uri ${CSP_REPORT_PATH}`,
  ])
    assert.ok(policy.includes(fragment), `策略缺少 ${fragment}`);
});

test('nginx 三份配置的文档级策略与后端序列化结果逐字符一致', () => {
  for (const end of ENDS) {
    const text = read(end);
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('add_header Content-Security-Policy-Report-Only'));
    // 只允许一处：多写一份就等于给同一份文档下发两条策略，浏览器取交集，排查时最难想到它。
    assert.equal(lines.length, 1, `${end}/nginx.conf 有 ${lines.length} 条 CSP`);
    assert.equal(valueOf('Content-Security-Policy-Report-Only', lines[0]), pageCspPolicy(), end);
  }
});

test('下发的是 Report-Only：强制要等违规指标干净', () => {
  for (const end of ENDS) {
    const text = read(end);
    assert.doesNotMatch(text, /add_header Content-Security-Policy\s/, `${end} 已经在下发强制 CSP`);
    assert.match(text, /Content-Security-Policy-Report-Only/, end);
  }
});

test('写了 add_header 的自有块不会因 nginx 继承规则丢掉安全头', () => {
  for (const end of ENDS) {
    for (const block of blocks(read(end))) {
      if (block.proxy || !block.headers.length) continue;
      const names = block.headers.map((h) =>
        h
          .replace(/^add_header\s+/, '')
          .split(/\s+/)[0]
          .toLowerCase(),
      );
      for (const required of ['x-content-type-options', 'referrer-policy'])
        assert.ok(names.includes(required), `${end} 的「${block.name}」缺 ${required}`);
    }
  }
});

test('文档块带齐 nosniff、Referrer、frame 限制与 CSP，三端口径相同', () => {
  const SECURITY = [
    'x-content-type-options',
    'referrer-policy',
    'x-frame-options',
    'content-security-policy-report-only',
  ];
  const documentHeaders = ENDS.map((end) => {
    const root = blocks(read(end)).find((block) => block.name === 'location /');
    assert.ok(root, `${end} 没有 location /`);
    const names = root!.headers
      .map((h) =>
        h
          .replace(/^add_header\s+/, '')
          .split(/\s+/)[0]
          .toLowerCase(),
      )
      .filter((name) => SECURITY.includes(name))
      .sort();
    for (const required of SECURITY) assert.ok(names.includes(required), `${end} 的文档页缺 ${required}`);
    return names.join(',');
  });
  // 缓存策略三端本来就不同（H5 的 index.html 要 no-cache），这里只对齐安全头。
  assert.equal(new Set(documentHeaders).size, 1, '三端文档页的安全头集合不一致');
});

test('互动组件页的策略：meta 与响应头同源，联网与表单全关', () => {
  const policy = widgetCsp();
  const doc = sandboxHtml('<button>点我</button>');
  // 只有一份策略：header 与 meta 都出自 widgetCsp()，不会出现「改了 header 忘了 meta」。
  assert.ok(doc.includes(`content="${policy}"`));
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /connect-src 'none'/, '组件脚本不许联网外发');
  assert.match(policy, /form-action 'none'/);
  assert.match(policy, /base-uri 'none'/);
  // 保留项，且有明确原因：组件正文自带内联脚本，nonce 一旦出现在同一份 script-src 里
  // 就会让 'unsafe-inline' 整体失效，把全部互动课打成白屏。防线是沙箱不透明源 + connect-src 'none'。
  assert.match(policy, /script-src 'unsafe-inline'/);
  assert.doesNotMatch(policy, /nonce/, '策略里不该出现 nonce：它不会更安全，只会拦掉组件脚本');
});

test('上报 URL 只留协议+主机+路径，widget token 不落日志', () => {
  // hash 路由整段丢掉：`#/course/c-1?member=abc@ola.local` 里全是身份线索。
  assert.equal(
    cspUrlIdentity('https://mobile.example.com/#/course/c-1?member=abc@ola.local'),
    'https://mobile.example.com/',
  );
  assert.equal(
    cspUrlIdentity('https://admin.example.com/api/learn/x'),
    'https://admin.example.com/api/learn/x',
  );
  // 组件文档地址的路径段就是签名 token，五分钟内可重放，必须整段替换。
  assert.equal(
    cspUrlIdentity('https://api.example.com/api/widget/abc.def'),
    'https://api.example.com/api/widget/[redacted]',
  );
  // query 是主要的身份泄露面。
  assert.equal(cspUrlIdentity('https://a.example.com/p?token=secret#frag'), 'https://a.example.com/p');
  // 非 http(s) 只留协议名：`data:` 后面就是内容本身。
  assert.equal(cspUrlIdentity('data:text/html,<script>alert(1)</script>'), 'data:');
  assert.equal(cspUrlIdentity('javascript:alert(1)'), 'javascript:');
  assert.equal(cspUrlIdentity(undefined), '');
  assert.equal(cspUrlIdentity('not a url at all'), 'not a url at all');
});

test('两种上报格式都能归一化，未知指令与噪声一律丢弃', () => {
  const legacy = cspViolationOf({
    'csp-report': {
      'document-uri': 'https://admin.example.com/#/x',
      'effective-directive': "script-src 'self'",
      'blocked-url': 'https://evil.example.com/payload.js',
      'original-policy': pageCspPolicy(),
      sample: 'eval("  一段   可能带课件正文的片段  ")',
      'line-number': 42,
    },
  });
  assert.ok(legacy);
  assert.equal(legacy.directive, 'script-src');
  assert.equal(legacy.blockedUrl, 'https://evil.example.com/payload.js');
  assert.equal(legacy.line, 42);
  assert.equal(legacy.sample, 'eval(" 一段 可能带课件正文的片段 ")');
  // original-policy 不进日志：策略是我们自己写的，抄一份进日志只会放大正文。
  assert.deepEqual(Object.keys(legacy).sort(), ['blockedUrl', 'directive', 'documentUri', 'line', 'sample']);

  const reportingApi = cspViolationOf({
    type: 'csp-violation',
    body: {
      documentURL: 'https://a.example.com/',
      effectiveDirective: 'connect-src',
      blockedURL: 'blob:https://x/y',
    },
  });
  assert.ok(reportingApi);
  assert.equal(reportingApi.directive, 'connect-src');
  assert.equal(reportingApi.blockedUrl, 'blob:');
  assert.equal(reportingApi.line, undefined);

  assert.equal(cspViolationOf({ type: 'deprecation', body: { effectiveDirective: 'script-src' } }), null);
  // 未知指令：既没有处置价值，也是别人撑爆指标标签基数的入口。
  assert.equal(cspViolationOf({ 'csp-report': { 'effective-directive': 'made-up-src' } }), null);
  assert.equal(cspViolationOf(undefined), null);
  assert.equal(cspViolationOf({}), null);
});

test('违规按指令聚合进指标，作为转强制的判据', () => {
  const metrics = createMetrics();
  metrics.recordViolation('script-src');
  metrics.recordViolation('script-src');
  metrics.recordViolation('connect-src');
  const rendered = metrics.render([]);
  assert.match(rendered, /ola_csp_violations_total\{directive="script-src"\} 2/);
  assert.match(rendered, /ola_csp_violations_total\{directive="connect-src"\} 1/);
});
