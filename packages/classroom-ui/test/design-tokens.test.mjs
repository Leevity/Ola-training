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
 * 设计令牌的落地契约。这里盯的是四件会真正退化的事：
 * ① 能接令牌的地方必须已经接上——颜色按等值与 ΔE<1，尺寸只按「令牌名就是这条属性」那一组（圆角）；
 * ② 长尾只许变短——两套棘轮（色板外 / 尺度外）；
 * ③ 改动集恰好等于令牌接入——把 HEAD 版本重放一遍 transformText，结果必须与当前文件内容一致
 *    （按内容而非字节：排版不携带语义，但令牌名、值与声明少一条都照样失配）；
 * ④ 判据本身不许悄悄变宽——字号、点按区、间距为什么都不许接令牌，这里各钉了一枚反向用例。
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

test('尺寸令牌解析：单个 px 长度进尺度，颜色与字体族都不进', () => {
  assert.equal(TABLE.sizes.get('--radius-sm'), '8px');
  assert.equal(TABLE.sizes.get('--radius-button'), '9px');
  assert.equal(TABLE.sizes.get('--radius-md'), '10px');
  assert.equal(TABLE.sizes.get('--radius'), '12px');
  assert.equal(TABLE.sizes.get('--radius-lg'), '14px');
  assert.equal(TABLE.sizes.get('--radius-xl'), '18px');
  assert.equal(TABLE.sizes.get('--tap'), '44px');
  assert.equal(TABLE.sizes.get('--page-title'), '25px');
  assert.equal(TABLE.sizes.get('--text-xl'), '20px');
  assert.equal(TABLE.sizes.get('--text-lg'), '17px');
  assert.equal(TABLE.sizes.get('--text-sm'), '13px');
  assert.equal(TABLE.sizes.size, 15, `尺寸令牌应正好 15 个，实测 ${[...TABLE.sizes.keys()].join('、')}`);
  assert.ok(!TABLE.sizes.has('--font-family'), '字体族不是长度，不该被当成尺度');
  assert.ok(!TABLE.sizes.has('--brand'), '颜色令牌留在颜色表，两轨不混');
  // 每个尺寸令牌都必须落进某个尺度组，否则门禁数不到它——写了等于没写，还留下「已经收口」的错觉。
  for (const name of TABLE.sizes.keys())
    assert.ok(
      tokens.SIZE_GROUPS.some((group) => group.tokenPattern.test(name)),
      `${name} 不属于任何尺度组，SIZE_GROUPS 需要一条命名前缀`,
    );
});

test('尺寸替换只做「令牌名就是这条属性」那一组，其余四档都不许动', () => {
  const source = [
    '.card {border-radius: 12px}',
    '.sheet {border-radius: 12px 12px 0 0}',
    '.chip {border-radius: 7px}',
    '.copy {font-size: 14px}',
    '.btn {min-height: 44px}',
    '.box {padding: 12px 8px}',
    '.safe {font-size: var(--body, 14px)}',
    '.def {--local-radius: 12px}',
    '.half {border-radius: 12.0px}',
    '.small {border-radius: 8px}',
    '.action {border-radius: 9px}',
  ].join('\n');
  const fixture = new Map([
    ['fixture/s.css', source],
    ['shared/design-tokens.css', read('shared/design-tokens.css')],
  ]);
  const result = tokens.transformText('fixture/s.css', source, tokens.analyze(fixture, TABLE));
  const lines = result.text.split('\n');
  assert.equal(
    lines[0],
    '.card {border-radius: var(--radius)}',
    '圆角是唯一名字即属性的一组：等值接入零像素',
  );
  assert.equal(
    lines[1],
    '.sheet {border-radius: var(--radius) var(--radius) 0 0}',
    '多值圆角逐值替换，计算值不变',
  );
  assert.equal(lines[2], '.chip {border-radius: 7px}', '7px 不在尺度里：接令牌等于替设计做主');
  assert.equal(lines[3], '.copy {font-size: 14px}', '14px 等于 --body，但数值相等证明不了这一行就是正文');
  assert.equal(lines[4], '.btn {min-height: 44px}', '44px 等于 --tap，但 min-height 也可能只是板块高度');
  assert.equal(lines[5], '.box {padding: 12px 8px}', '令牌表里没有间距尺度，间距整组只报告');
  assert.equal(
    lines[6],
    '.safe {font-size: var(--body, 14px)}',
    'var() 兜底里的 px 是安全网，不是第二套尺度',
  );
  assert.equal(lines[7], '.def {--local-radius: 12px}', '自定义属性是尺度的定义处，不是使用处');
  assert.equal(
    lines[8],
    '.half {border-radius: var(--radius)}',
    '12.0px 与 12px 计算值相同，归一化后照样接入',
  );
  assert.equal(lines[9], '.small {border-radius: var(--radius-sm)}', '档位名 --radius-sm 等值自动接入');
  assert.equal(
    lines[10],
    '.action {border-radius: 9px}',
    '部件名 --radius-button 纳入尺度但不自动宣称部件归属',
  );
  assert.equal(result.sizes, 5, '接入 5 处：单值一枚、多值两枚、归一化一枚、--radius-sm 一枚');
  assert.equal(result.colors, 0, '这份夹具里没有颜色');
});

test('把决策写进令牌表就等于换判据：加一档 --radius-sm/--space-* 后同一批声明的归属立刻改变', () => {
  const source = ['.chip {border-radius: 8px}', '.gap {gap: 7px}', '.pad {padding: 12px}'].join('\n');
  const fixture = new Map([['fixture/t.css', source]]);
  const tailOf = (table) => {
    const counts = tokens.sizeTailByGroup(tokens.analyzeSizes(fixture, table).entries);
    return Object.fromEntries([...(counts.get('fixture/t.css') || new Map())].sort());
  };
  const targetOf = (table) =>
    tokens
      .analyzeSizes(fixture, table)
      .entries.filter((entry) => entry.target)
      .map((entry) => `${entry.prop}:${entry.value}→${entry.target}`);
  // 基线：仅有 --radius: 12px 时，8px 圆角是尺度外（进棘轮），间距整组没有尺度（不进棘轮，也不接令牌）。
  const minimal = tokens.parseTokens(':root { --radius: 12px; --body: 14px; }');
  assert.deepEqual(tailOf(minimal), { radius: 1 }, '圆角 8px 算尺度外长尾');
  assert.deepEqual(targetOf(minimal), []);
  // owner 把 8px 命名为 --radius-sm、并给间距定尺度之后：圆角 8px 从「长尾」变成「该接令牌」，
  // 间距的 7px 才开始被棘轮盯，而在尺度上的 12px 自动退出长尾。判据一个字没改，改的是设计系统的承诺。
  const decided = tokens.parseTokens(
    ':root { --radius: 12px; --radius-sm: 8px; --space-2: 8px; --space-3: 12px; --body: 14px; }',
  );
  assert.deepEqual(targetOf(decided), ['border-radius:8px→--radius-sm']);
  assert.deepEqual(tailOf(decided), { spacing: 1 });
  // 档位名可以自动接（--radius-sm 只说大小），部件名不行（--radius-button 是在宣称部件归属：
  // STYLE-GUIDE 写着「按钮 9 px」，而语料里 badge/chip/输入框也在用 9px）。部件名照样算进尺度，
  // 所以 9px 从棘轮里退出，但一条都不会被自动改写。
  const componentNamed = tokens.parseTokens(':root { --radius: 12px; --radius-button: 8px; }');
  assert.deepEqual(targetOf(componentNamed), [], '带部件的变体不许自动接走');
  assert.deepEqual(tailOf(componentNamed), {}, '但 8px 已经在尺度里，不再是长尾');
});

test('尺寸棘轮：组内增长、新组冒出来、整文件新出现，都只许变短', () => {
  const recorded = {
    total: 6,
    byGroup: { type: 4, radius: 2 },
    files: { 'a.css': { type: 4, radius: 2 }, 'b.css': { type: 0 } },
  };
  const flat = new Map([
    ['a.css', new Map([['type', 4]]).set('radius', 2)],
    ['b.css', new Map([['type', 0]])],
  ]);
  assert.deepEqual(tokens.compareSizeBaseline(recorded, flat), []);
  assert.deepEqual(
    tokens.compareSizeBaseline(
      recorded,
      new Map([
        [
          'a.css',
          new Map([
            ['type', 3],
            ['radius', 2],
          ]),
        ],
        ['b.css', new Map()],
      ]),
    ),
    [],
    '变短永远通过',
  );
  const grown = tokens.compareSizeBaseline(
    recorded,
    new Map([
      [
        'a.css',
        new Map([
          ['type', 5],
          ['radius', 2],
        ]),
      ],
    ]),
  );
  assert.equal(grown.length, 2, '单文件单组增长同时触发逐文件与总数两条');
  assert.match(grown[0], /字号.*只许下降/);
  const freshGroup = tokens.compareSizeBaseline(
    recorded,
    new Map([
      [
        'a.css',
        new Map([
          ['type', 4],
          ['radius', 2],
          ['spacing', 1],
        ]),
      ],
    ]),
  );
  assert.match(freshGroup.join('\n'), /冒出了基线里没有的尺度组/);
  const freshFile = tokens.compareSizeBaseline(
    recorded,
    new Map([...flat, ['c.css', new Map([['type', 1]])]]),
  );
  assert.match(freshFile.join('\n'), /没有基线条目/);
  assert.match(tokens.compareSizeBaseline(undefined, flat).join('\n'), /没有 size 段/);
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

test('当前全部样式文件重放 transformText 严格幂等（零漏接颜色、圆角与别名）', () => {
  const texts = tokens.readStyleTexts();
  const names = [...texts.keys()];
  assert.ok(names.length >= 10, `样式文件应不少于 10 个，实测 ${names.length}`);
  const current = tokens.analyze(texts, TABLE);
  assert.ok(current.entries.length > 300, `样式语料应当非空，实测 ${current.entries.length} 条颜色`);
  const contentSignature = (text) =>
    text
      .replace(/\s+/g, '')
      .replace(/;/g, '')
      .replaceAll('"', "'")
      .replace(/(?<![0-9a-f#._-])(-?(?:\d+\.?\d*|\.\d+))/gi, (m) => String(Number(m)))
      .toLowerCase();
  for (const name of names) {
    if (name === 'shared/design-tokens.css') continue;
    const raw = texts.get(name);
    const result = tokens.transformText(name, raw, current);
    assert.equal(result.colors, 0, `${name} 仍有 ${result.colors} 处可接入颜色未写成 var()`);
    assert.equal(result.sizes, 0, `${name} 仍有 ${result.sizes} 处可接入圆角未写成 var()`);
    assert.equal(result.aliases, 0, `${name} 仍有 ${result.aliases} 处兼容别名未改写`);
    assert.equal(
      contentSignature(result.text),
      contentSignature(raw),
      `${name} 重放 transformText 后内容发生变化，说明存在未收口的令牌引用`,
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
  assert.notEqual(
    contentSignature(sample),
    contentSignature(sample.replace('var(--radius)', '12px')),
    '把圆角令牌换回字面量必须看得出来——尺寸维度也在这条比对的覆盖范围里',
  );
  assert.notEqual(contentSignature(sample), contentSignature(sample.slice(0, -20)), '改动正文必须看得出来');
});

/**
 * 上面那条重放用例现在只能证明「HEAD 已经接完」，它不再能证明替换本身还在工作——
 * 接入落进 HEAD 之后，重放的替换数恒为 0。所以判据的可用性由这条合成语料钉住：
 * 属性名能证明角色的那一组（border-radius ↔ --radius）必须替换，证明不了的那三组必须原样留着。
 */
test('圆角替换的判据在合成语料上成立：只有属性名能证明角色的那组会被接走', () => {
  const name = 'admin/src/synthetic.css';
  const source =
    '.card{border-radius:12px}\n.label{font-size:13px}\n.hit{min-height:44px}\n.row{padding:10px}\n';
  const analysis = tokens.analyze(new Map([[name, source]]), TABLE);
  const result = tokens.transformText(name, source, analysis);
  assert.equal(result.sizes, 1, `只应替换圆角这一处，实测 ${result.sizes}`);
  assert.match(result.text, /border-radius:var\(--radius\)/, '令牌名就是这条属性的那组必须被接走');
  assert.match(result.text, /font-size:13px/, '字号的属性名证明不了角色，不许自动接入');
  assert.match(result.text, /min-height:44px/, '点按区同理：44px 在尺度内也不换');
  assert.match(result.text, /padding:10px/, '间距没有尺度，只统计不接入');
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
  assert.equal(replayed.sizes, 0, '尺寸同理：--radius: 12px 是自己的定义，不是自己的使用处');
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
  // 尺寸棘轮：段必须在场、组名必须认识、逐文件的数必须等于实测（基线漂移本身就是门禁失效）。
  const size = baseline.size;
  assert.ok(size, '基线里必须有 size 段：跑 pnpm run design-tokens:baseline');
  const knownGroups = new Set(tokens.SIZE_GROUPS.map((group) => group.name));
  for (const group of [...Object.keys(size.byGroup), ...Object.values(size.files).flatMap(Object.keys)])
    assert.ok(knownGroups.has(group), `基线里的尺度组 ${group} 在 SIZE_GROUPS 里不存在`);
  assert.ok(size.total > 300, `尺度外尺寸长尾应有数百处，实测 ${size.total}`);
  const measuredSize = tokens.sizeTailByGroup(tokens.scan(TABLE).sizeEntries);
  assert.deepEqual(
    Object.fromEntries([...measuredSize].map(([file, groups]) => [file, Object.fromEntries(groups)])),
    size.files,
    '尺寸棘轮基线与实测不符：改过排版却没重新 baseline（只许变短，变短后要重新生成）',
  );
  assert.equal(
    size.total,
    [...measuredSize.values()].reduce(
      (sum, groups) => sum + [...groups.values()].reduce((a, b) => a + b, 0),
      0,
    ),
  );
});

test('门禁 CLI 通过，并如实报出接入量与长尾量', () => {
  const output = execFileSync('node', ['scripts/design-tokens.mjs', 'check', '--report'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(output, new RegExp(`令牌 \\d+ 个（别名 5，尺寸 ${TABLE.sizes.size}）`));
  assert.match(output, /接入令牌 (\d+) 处（其中 ΔE<1 合并 (\d+) 处）/, '报告要区分等值接入与 ΔE 合并');
  assert.match(output, /色板外长尾 (\d+) 处（基线 \1）/, '长尾计数必须与基线一致');
  // 尺寸那一行：四组的分布、值等于令牌的总数、尺度外长尾与基线同源。
  assert.match(
    output,
    /尺寸｜px 字面量 (\d+) 处（字号 (\d+) \/ 圆角 (\d+) \/ 点按区 (\d+) \/ 间距 (\d+)）/,
    '尺寸报告要按组给出分布，四组都在（没尺度的组也必须出现，才看得见它为什么不动）',
  );
  assert.match(output, /尺度外长尾 (\d+) 处（基线 \1）/);
  assert.match(output, /✓ 设计令牌核对通过/);
  const sizes = execFileSync('node', ['scripts/design-tokens.mjs', 'sizes'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(sizes, /\[字号\] \d+ 处 px 字面量，摊在 \d+ 个不同值上/);
  assert.match(sizes, /尺度=.*--radius=12px/, '数据包要报出这一组的尺度由哪个令牌命名');
  assert.match(sizes, /点按区\] \d+ 处[\s\S]*?已接入 var\(\) 0 处｜尺度外（进棘轮）不棘轮/);
  assert.match(sizes, /间距\][\s\S]*?尺度=未定/, '间距今天没有尺度，报告必须这么写，不能让读者以为已收口');
});
