import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const tokens = await import('../../../scripts/design-tokens.mjs');

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');
const TABLE = tokens.parseTokens(read('shared/design-tokens.css'));

/**
 * 设计令牌的落地契约。这里盯的是三件会真正退化的事：
 * ① 能接令牌的地方必须已经接上——等值与 ΔE<1 的目测抖动都不许再以字面量留在端上；
 * ② 长尾只许变短——棘轮基线；
 * ③ 改动集恰好等于令牌接入——把 HEAD 版本重放一遍 transformText，结果必须与当前文件内容一致
 *    （按内容而非字节：排版不携带语义，但令牌名、值与声明少一条都照样失配）。
 */

test('令牌表自洽：值可比、别名解析得到正式令牌', () => {
  assert.ok(TABLE.tokens.size >= 20, `令牌数量应不少于 20，实测 ${TABLE.tokens.size}`);
  for (const [name, value] of TABLE.tokens) {
    assert.match(value, /^#([0-9a-f]{6}|[0-9a-f]{8})$/, `${name} 的值必须是归一化后的十六进制颜色`);
  }
  assert.equal(tokens.canonicalOf(TABLE.aliases, TABLE.tokens, '--blue'), '--brand');
  assert.equal(tokens.canonicalOf(TABLE.aliases, TABLE.tokens, '--light'), '--faint');
  assert.equal(
    tokens.canonicalOf(TABLE.aliases, TABLE.tokens, '--brand'),
    '--brand',
    '正式令牌自己解析到自己',
  );
  assert.equal(tokens.canonicalOf(TABLE.aliases, TABLE.tokens, '--nope'), null);
});

test('ΔE 判据：合并只发生在恰不感知差以内', () => {
  // 同一次目测的两种写法：差一两个通道。
  assert.ok(tokens.deltaE('#f7faff', '#f8faff') < 1, '#f8faff 与 #f7faff 是同一个颜色的两次手写');
  assert.ok(tokens.deltaE('#eaf2ff', '#e8f1ff') < 1);
  // 真的不一样：品牌蓝与它的浅底、白与深墨。
  assert.ok(tokens.deltaE('#246bfe', '#eaf2ff') > 20);
  assert.ok(tokens.deltaE('#ffffff', '#172238') > 40);
  // 带 alpha 的不比较：透明度不同的「同色」语义差别太大，宁可留在原地。
  assert.equal(tokens.deltaE('#17223866', '#172238'), Infinity);
});

test('替换按用途分流：白分表面与前景，面板底色不许进 color，mask 不动', () => {
  const source = [
    '.tint {background: #f7faff}',
    '.panel {background: #f8faff; color: white; border: 1px solid #e5ebf2}',
    '.chip {color: #f8faff}',
    '.mask {mask-image: linear-gradient(90deg, transparent, #000 28%)}',
    '.fire {color: #ff0000}',
    '.ref {box-shadow: 0 3px 8px var(--blue)}',
    '.already {color: var(--ink, #172238); background: var(--nope, #172238)}',
  ].join('\n');
  const fixture = new Map([
    ['fixture/a.css', source],
    ['shared/design-tokens.css', read('shared/design-tokens.css')],
  ]);
  const analysis = tokens.analyze(fixture, TABLE);
  const transformed = tokens.transformText('fixture/a.css', source, analysis);
  const lines = transformed.text.split('\n');

  assert.equal(lines[0], '.tint {background: var(--surface-tint)}', '令牌自己的值被写出来时也要接上');
  assert.match(lines[1], /background: var\(--surface-tint\)/, 'ΔE<1 的面板底色并入令牌');
  assert.match(lines[1], /color: var\(--inverse\)/, 'white 作文字色时并入 --inverse，而不是 --surface');
  assert.match(lines[1], /border: 1px solid var\(--line\)/, '#e5ebf2 是 --line 的目测抖动');
  assert.match(lines[2], /color: #f8faff/, '面板令牌只被观测到作底色用，就不许吸收文字色');
  assert.match(lines[3], /#000/, 'mask 通道的黑白是结构，不换令牌');
  assert.match(lines[4], /#ff0000/, '色板外且超出 ΔE 阈值的颜色保持原样');
  assert.match(lines[5], /var\(--brand\)/, '兼容别名引用改写为正式令牌');
  // 兜底色是「包在没有令牌文件的页面上时」的安全网。换成 var(--ink, var(--ink)) 不是收敛，
  // 是把安全网拆了：自定义属性没定义时兜底又指向自己，整条声明在计算值阶段失效。
  assert.equal(lines[6], '.already {color: var(--ink, #172238); background: var(--nope, #172238)}');
  assert.deepEqual(tokens.fallbackConflicts(fixture, TABLE), [], '兜底与令牌同值时不该报冲突');
  assert.equal(transformed.aliases, 1);
  assert.equal(transformed.colors, 4, '接入 4 处：两枚面板底（含令牌自己的值被写出来）、一枚白字、一条边框');
});

test('var() 兜底与令牌值不一致要被点名，且兜底色不计入长尾', () => {
  const fixture = new Map([
    ['fixture/b.css', '.x {color: var(--brand, #ff0000)}'],
    ['shared/design-tokens.css', read('shared/design-tokens.css')],
  ]);
  const conflicts = tokens.fallbackConflicts(fixture, TABLE);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].name, '--brand');
  assert.equal(conflicts[0].fallback, '#ff0000');
  const analysis = tokens.analyze(fixture, TABLE);
  assert.deepEqual(
    analysis.entries.filter((entry) => entry.file === 'fixture/b.css' && !entry.inVar),
    [],
  );
});

test('棘轮只认下降：增长与缺失条目都要报', () => {
  const recorded = { total: 10, files: { 'admin/src/styles.css': 6, 'frontend/src/details.css': 4 } };
  const same = new Map([
    ['admin/src/styles.css', 6],
    ['frontend/src/details.css', 4],
  ]);
  assert.deepEqual(tokens.compareBaseline(recorded, same), []);
  assert.deepEqual(
    tokens.compareBaseline(
      recorded,
      new Map([
        ['admin/src/styles.css', 5],
        ['frontend/src/details.css', 4],
      ]),
    ),
    [],
  );
  const grown = tokens.compareBaseline(
    recorded,
    new Map([
      ['admin/src/styles.css', 7],
      ['frontend/src/details.css', 4],
    ]),
  );
  assert.equal(grown.length, 2, '单文件增长会同时触发逐文件与总数两条');
  assert.match(grown[0], /只许下降/);
  const added = tokens.compareBaseline(
    recorded,
    new Map([...same, ['packages/classroom-ui/src/new.css', 1]]),
  );
  assert.match(added.join('\n'), /没有基线条目/);
});

test('把 HEAD 版本重放 transformText，除排版外必须与当前文件逐字符一致', () => {
  const names = [...tokens.readStyleTexts().keys()];
  assert.ok(names.length >= 10, `样式文件应不少于 10 个，实测 ${names.length}`);
  const head = new Map();
  const missing = [];
  for (const name of names) {
    try {
      const text = execFileSync('git', ['show', `HEAD:${name}`], { cwd: ROOT, encoding: 'utf8' });
      // HEAD 里的 blob 必须是 LF。仓库里 core.autocrlf=true，工作副本可能是 CRLF；
      // 一旦提交把某个 .css 存成 CRLF，这条「重放＝改动集」的比对就会整文件失配，
      // 而失配看起来像令牌接入写错了，实际是换行符。
      assert.ok(!/\r\n/.test(text), `${name} 在 HEAD 里带 CRLF，先去 .gitattributes 里定死 eol=lf`);
      head.set(name, text);
    } catch {
      missing.push(name);
    }
  }
  assert.deepEqual(missing, [], '有样式文件不在 HEAD 里：接入前请先提交，否则这条用例覆盖不到它');
  const replay = tokens.analyze(head, TABLE);
  assert.ok(replay.entries.length > 300, `HEAD 语料应当非空，实测 ${replay.entries.length} 条颜色`);
  // 比对的是「内容」而不是字节：空白与语句分号在 CSS 里不携带语义，Prettier 还会把 `.5` 写成
  // `0.5`、把 `"` 换成 `'`。逐字节比对会让一次纯排版提交看起来像在偷改颜色，而按内容比对仍然
  // 盯得住真正会被改错的东西——令牌名、字面量值与声明本身（见下面那组反向用例）。
  const contentSignature = (text) =>
    text
      .replace(/\s+/g, '')
      .replace(/;/g, '')
      .replaceAll('"', "'")
      .replace(/(?<![0-9a-f#._-])(-?(?:\d+\.?\d*|\.\d+))/gi, (m) => String(Number(m)))
      .toLowerCase();
  for (const name of names) {
    if (name === 'shared/design-tokens.css') continue;
    const result = tokens.transformText(name, head.get(name), replay);
    assert.equal(
      contentSignature(result.text),
      contentSignature(read(name)),
      `${name} 与「HEAD 重放令牌接入」的结果内容不一致：改动集里混进了令牌接入之外的东西`,
    );
  }
  // 这条比对不能松到看不见替换差异：改令牌名、把 var() 换回异值字面量、删掉一条声明，都必须失配。
  const sample = read('packages/classroom-ui/src/assistant.css');
  const swapped = sample.replace('var(--brand)', 'var(--note)');
  assert.notEqual(contentSignature(sample), contentSignature(swapped), '换一个令牌名必须看得出来');
  assert.notEqual(
    contentSignature(sample),
    contentSignature(sample.replace('var(--brand)', '#2a70ff')),
    '把令牌换成一枚不同值的字面量必须看得出来',
  );
  assert.notEqual(contentSignature(sample), contentSignature(sample.slice(0, -20)), '改动正文必须看得出来');
});

test('令牌定义文件豁免重放，且既有令牌的值没被顺手改掉', () => {
  const name = 'shared/design-tokens.css';
  const headText = execFileSync('git', ['show', `HEAD:${name}`], { cwd: ROOT, encoding: 'utf8' });
  const headTable = tokens.parseTokens(headText);
  const corpus = new Map([
    [name, headText],
    ['admin/src/styles.css', read('admin/src/styles.css')],
  ]);
  // 这文件的改动集本来就是「新增令牌」，而 transformText 只做颜色替换：
  // 定义行带 definition 标记被跳过，别名改写又只对非定义文件生效，所以重放必须一字不动。
  const replayed = tokens.transformText(name, headText, tokens.analyze(corpus, TABLE));
  assert.equal(replayed.text, headText, '定义文件里的令牌值不许被替换成 var()');
  assert.equal(replayed.colors, 0);
  for (const [token, value] of headTable.tokens) {
    assert.equal(TABLE.tokens.get(token), value, `${token} 的值被改了：改既有令牌＝全局变色，要单独一批说明`);
  }
});

test('端上没有第二套令牌定义，也不再引用兼容别名', () => {
  const { entries, aliases } = tokens.scan(TABLE);
  const shadowed = entries.filter(
    (entry) => entry.definition && !entry.tokenFile && TABLE.tokens.has(entry.prop),
  );
  assert.deepEqual(shadowed, [], '端上不得把共享令牌另定义成别的值');
  const hits = tokens.aliasReferences(tokens.readStyleTexts(), aliases);
  assert.deepEqual(hits, [], `端上还在引用别名：${hits.map((hit) => `${hit.file}:${hit.name}`).join(', ')}`);
});

test('课件主题默认值仍是字面量：那里没有 CSS，var() 会变成画布上的黑色', () => {
  const editor = read('packages/classroom-ui/src/editor.tsx');
  assert.match(editor, /backgroundColor:'#ffffff'/, '新建课件的画布底色必须写死值');
  assert.match(editor, /themeColors:\['#246bfe'\]/);
  assert.doesNotMatch(
    editor,
    /var\(--/,
    '主题 JSON 里不许出现 var()：渲染器按这份数据画幻灯片，不经过样式表',
  );
});

test('三端在页面样式之前引入共享令牌，且棘轮基线在场', () => {
  for (const entry of ['admin/src/main.tsx', 'learner/src/main.tsx', 'frontend/src/main.tsx']) {
    const source = read(entry);
    assert.match(source, /shared\/design-tokens\.css/, `${entry} 必须引入共享令牌`);
    const tokensAt = source.indexOf('design-tokens.css');
    const ownAt = source.search(/import '\.\/[^']*\.css'/);
    assert.ok(ownAt < 0 || tokensAt < ownAt, `${entry} 的令牌引入要排在端上样式之前`);
  }
  assert.ok(existsSync(resolve(ROOT, 'shared/design-tokens.baseline.json')), '棘轮基线必须在场');
  const baseline = JSON.parse(read('shared/design-tokens.baseline.json'));
  assert.ok(baseline.total > 0 && baseline.total < 600, `基线总数应在合理区间，实测 ${baseline.total}`);
  for (const file of Object.keys(baseline.files)) {
    assert.ok(
      existsSync(resolve(ROOT, file)),
      `基线里有已不存在的文件：${file}，跑 pnpm run design-tokens:baseline 重新生成`,
    );
  }
});

test('门禁 CLI 通过，并如实报出接入量与长尾量', () => {
  const output = execFileSync('node', ['scripts/design-tokens.mjs', 'check', '--report'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(output, /令牌 \d+ 个（别名 5）/);
  assert.match(output, /接入令牌 (\d+) 处（其中 ΔE<1 合并 (\d+) 处）/, '报告要区分等值接入与 ΔE 合并');
  assert.match(output, /色板外长尾 (\d+) 处（基线 \1）/, '长尾计数必须与基线一致');
  assert.match(output, /✓ 设计令牌核对通过/);
});
