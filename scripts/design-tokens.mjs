#!/usr/bin/env node
// 设计令牌：把「颜色写在哪」从人眼约定变成机器门禁。
//
// 为什么需要它。`shared/design-tokens.css` 早就存在、三端也都引入了，端上确实也在用（--brand 162 处、
// --line 137 处、--muted 127 处……），但同时还有 839 处颜色是就地写的字面量，摊在 489 个不同的值上，
// 其中 396 个值只出现过一次。
// 真正的病灶不是同一个值被重复写（那种好收），而是长尾：同一种「略带蓝白的面板底色」被写成 #f7faff /
// #f8faff / #f5f9ff / #f6f9ff / #f8fbff……每种都是别人的一次目测。把它们并成同一个令牌会改变像素，
// 而本仓库没有浏览器可以核对这种差别，所以这里的取舍是：
//
//   apply  —— 做两件事，都不改肉眼可见的像素：
//             ① 等值替换：字面量的值恰好等于某个令牌 → var(--token)；
//             ② 目测抖动合并：与某个同用途的令牌 ΔE76 < 1（CIE76 的恰不感知差阈值）→ var(--token)，
//                每一处合并的 ΔE 都打进报告；带 alpha 的值只做①，不做②。
//             另外把兼容别名引用（var(--blue) / var(--light) / var(--text) …）改写成正式令牌名。
//   check  —— 门禁八件事：令牌表自洽（颜色的值可比、别名的解析得到、尺寸令牌必须落在某个尺度组里）；
//             端上不得把共享令牌重写成异值；①/② 该收的没收到就红灯；端上还在引用别名就红灯；
//             `var(--x, #兜底)` 的兜底必须等于令牌真值；颜色长尾与尺寸长尾各自只许下降不许上升
//             （两套棘轮，同一份基线文件 shared/design-tokens.baseline.json）。
//   inventory —— 打印长尾里同一用途、逐通道相近的簇，以及每簇到最近令牌的实际 ΔE。ΔE ≥ 1 的并色是
//             设计决策（会改变观感），脚本只给数据不动手。
//   sizes  —— 排版维度的同一件事：每组的 px 字面量摊在多少个不同值上、头部几档占多少处、尺度内外各多少，
//             以及「这一组为什么没动」的判据。是给 owner 定尺度用的数据包，不是替换清单。
//
// 尺寸维度（同一套机制，另一条判据）。排版和间距的失控比颜色更严重（下面这四个数是 `sizes` 命令的口径，
// 令牌定义文件与 var() 兜底都已排除）：`font-size` 就地写了 851 处、摊在 32 个字号上（12px×360、
// 13px×107、14px×94、11px×60……），`border-radius` 318 处摊在 22 个值上（最大的 12px 也只占 54 处），
// `min-height`/`min-width` 201 处摊在 83 个值上，而 padding/margin/gap 的 1869 处 px 字面量之所以
// 全是字面量，是因为令牌文件里根本没有间距尺度。
// 但颜色那套「值相等就接令牌」在这里不成立，原因是可证性不一样：
//
//   颜色能证——属性类别把语义说全了。`background:` 要的是面，`color:` 要的是字，同一个 #ffffff
//   落到哪个令牌由属性决定，不需要猜这块白是卡片还是文字。
//   字号不能证——`--body` 说的是「正文这一档」，而 `font-size: 14px` 只说明这里量出来是 14px。
//   实测过：851 处里有 496 处的值恰好等于某个已存在的字号令牌；再按紧邻选择器去认角色，词表已经
//   放宽到 title/heading/label/meta/footer/hint 这一类，也只对上 45 处（不到一成），用严格词表只有
//   8 处。剩下 450+ 处要接进 --body/--card-title，就得由脚本替人判断「这块文字扮演哪个角色」——
//   那是造出来的语义，改令牌时会全局错位，且本仓库没有浏览器可核对。
//
// 所以尺寸维度按「令牌名指的是什么」分三档处理：
//
//   ① 令牌名就是这条属性本身 → 等值替换。只有圆角符合：`--radius`  ↔ `border-radius`，
//      名字里没有角色，替换前后是同一个数，且令牌表里 9 处已经这么写了（先例在场）。
//   ② 属性是尺度形状（值本该来自一小套离散档位），但值落在尺度外 → 进棘轮，只许变短。
//      覆盖字号与圆角。加一档新字号的正规出口是把它写进 shared/design-tokens.css（那是一次尺度决策），
//      而不是让它继续以裸数字散落在端上。
//   ③ 属性名证明不了角色 → 只报告，不动替换也不进棘轮。点按区是这一档：`min-height: 44px` 的 44
//      等于 --tap，但 min-height 也可能只是某个板块的最小高度，把它接进 --tap 是宣称它是可点区域。
//      间距也是这一档，只是原因不同：今天没有尺度可谈，令牌表里一个 spacing 令牌都没有；等 owner
//      加了 `--space-*`，`scaleShaped` 会自动把它带进棘轮（见 SIZE_GROUPS 的注释）。
//
// 两处刻意的豁免。`packages/classroom-ui/src/editor.tsx` 里的 #ffffff/#246bfe 是新建课件时写进内容 JSON
// 的画布主题默认值，不是页面样式——本脚本只扫 .css，那行天然不在范围内，测试反向盯住它不许被换成 var()。
// `mask-image` 里的 #000 也豁免：遮罩通道用黑白表达「这一带显示多少」，属于结构不属于色板，既不计入
// 棘轮也不参与合并。第三处是 `var(--ink, #172238)` 这种自带兜底色的声明：它已经在用令牌了，兜底只是
// 「这个包可能被装在没有令牌文件的页面上」的安全网，把它换成 `var(--ink, var(--ink))` 等于把安全网拆了
// （自定义属性没定义时兜底又指向自己，整条声明在计算值阶段失效），所以兜底色不替换也不计长尾，
// 只由 fallbackConflicts() 盯住它别和令牌真值不一致。尺寸字面量共用同一套 var() 区间遮蔽：
// `font-size: var(--body, 14px)` 里那个 14px 也是安全网，不是第二套尺度。

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS_REL = 'shared/design-tokens.css';
const BASELINE_REL = 'shared/design-tokens.baseline.json';
const STYLE_DIRS = ['admin/src', 'learner/src', 'frontend/src', 'packages/classroom-ui/src', 'shared'];
// 白色在这套设计里干两份工作：内容面的白，以及压在品牌蓝/深色上的白字。值相同、语义不同，
// 所以按属性分流；两种替换前后都是同一个颜色。
const FOREGROUND_PROPERTIES = new Set([
  'color',
  'fill',
  'stroke',
  'caret-color',
  'outline-color',
  'text-decoration-color',
  '-webkit-text-fill-color',
]);
// 遮罩通道用黑白表达不透明度，写进令牌表只会让人以为它可调色。
const MASK_PROPERTIES = new Set(['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image']);
const KEYWORD_COLORS = { white: '#ffffff', black: '#000000' };
// 同名值 #ffffff 的两个用途要靠名字分流，不能靠「观测到的用途」——它们的值本来就相同。
const FIXED_ROLES = { '--surface': ['ground'], '--inverse': ['foreground'] };
// 恰不感知差（Just Noticeable Difference）阈值：CIE76 里 ΔE < 1 公认看不出。合并只在这个门槛内做。
const JND = 1;
// 视觉收口清单的判据：同一用途、逐通道差值都不超过这个数，就当作「同一件事被目测了两遍」。
const NEAR_DELTA = 10;
const HEX = /#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
// 尺寸维度只认 px。% 是相对父盒子的形状（`border-radius: 50%` 那 42 处就是圆形），rem/em 在本仓库
// 的这几个属性里出现 0 次，vh/vw 是视口约束——它们都不和「一小套离散档位」这个尺度概念同构。
const PX = /-?\d+(?:\.\d+)?px\b/gi;

/**
 * 尺寸尺度组。一个组 = 一组语义同构的属性 + 一组点名它的令牌 + 两条要不要动手的开关。
 *
 * `tokenPattern` 用名字认令牌，不写死名单：把 `--radius-sm: 8px` 或 `--text-sm: 13px` 加进
 * shared/design-tokens.css，它立刻算进对应组的尺度，棘轮里那些值当场从「尺度外」变成「尺度内」——
 * 决策的落点是令牌文件，不是这个脚本。
 * `substitute` 只在令牌名指的就是这条属性时开（`--radius` ↔ border-radius；名字里没有角色）；
 * `substitutePattern` 再收一层：只有「档位名」（--radius、--radius-sm、--radius-full）允许被自动接走，
 * 带上部件的变体（--radius-button）算进尺度但不自动接，因为那等于对每一条圆角宣称它属于哪个部件。
 * `scaleShaped` 表示这些属性的值本该来自一小套档位，于是尺度外可以当长尾来棘轮；组里一个令牌都没有时
 * 它自动不生效（今天的间距），组存在但属性名证明不了这组语义时手动关掉（今天的 min-height/--tap）。
 */
export const SIZE_GROUPS = [
  {
    name: 'type',
    label: '字号',
    properties: (prop) => prop === 'font-size' || prop === 'line-height',
    tokenPattern: /^--(page-title|section-title|card-title|body|meta|text-|type-|leading)/,
    substitute: false,
    scaleShaped: true,
    note: '令牌名指角色（--body 是「正文」这一档），851 处 font-size 里 496 处的值等于某个令牌，但按紧邻选择器能对上角色的只有 45 处（严格词表 8 处）；数值相等证不了角色，所以不替换，只把尺度外的档数进棘轮。',
  },
  {
    name: 'radius',
    label: '圆角',
    properties: (prop) => /^border(-top|-bottom)?(-left|-right)?-radius$/.test(prop),
    tokenPattern: /^--radius/,
    // 只有「档位名」能被自动接走：--radius，或 --radius-sm/lg/full 这类只说大小的名字。
    // STYLE-GUIDE 里写着「按钮 9 px」，将来它可能被登记成 --radius-button——那算进了尺度（9px 不再
    // 是尺度外），但不许自动接：名字里带上了部件，接进每一条 9px 圆角等于宣称所有 9px 都是按钮，
    // 而语料里 badge、chip、输入框都在用 9px。宣称由人做，脚本不替人做。
    substitutePattern: /^--radius(?:-(?:xs|sm|md|lg|xl|2xl|3xl|full|pill))?$/,
    substitute: true,
    scaleShaped: true,
    note: '唯一「令牌名就是这条属性」的一组：--radius 不含角色，等值替换零像素，且令牌表里已有 9 处这么写。名字里带部件的变体（--radius-button）只进尺度、不自动接。',
  },
  {
    name: 'tap',
    label: '点按区',
    properties: (prop) => prop === 'min-height' || prop === 'min-width',
    tokenPattern: /^--(tap|touch)/,
    substitute: false,
    scaleShaped: false,
    note: 'min-height: 44px 的 44 等于 --tap，但 min-height 也可能只是板块的最小高度；接进 --tap 等于宣称它是可点区域，属性名不背书，所以既不替换也不棘轮，只报告。',
  },
  {
    name: 'spacing',
    label: '间距',
    properties: (prop) =>
      /^(padding|margin)/.test(prop) || prop === 'gap' || prop === 'row-gap' || prop === 'column-gap',
    tokenPattern: /^--(space|gap|pad|margin)/,
    substitute: false,
    scaleShaped: true,
    note: '今天令牌表里一个间距令牌都没有，尺度无从谈起，所以只报告；一旦加了 --space-*，这一组会自动开始棘轮（尺度外只许变短）。',
  },
];

/** 十六进制/关键字 → 归一化的 #rrggbb 或 #rrggbbaa；不是合法颜色返回 null。 */
export function normalizeColor(raw) {
  const text = String(raw).trim().toLowerCase();
  if (KEYWORD_COLORS[text]) return KEYWORD_COLORS[text];
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (!match) return null;
  const body = match[1];
  if (body.length === 3)
    return `#${body
      .split('')
      .map((c) => c + c)
      .join('')}`;
  return `#${body}`;
}

/** `12.0px` / `0.50px` / `-0px` → `12px` / `0.5px` / `0px`；不是 px 长度返回 null。 */
export function normalizeLength(raw) {
  const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(String(raw).trim());
  if (!match) return null;
  return `${Number(match[1])}px`;
}

/** #rrggbb(aa) → [r, g, b, a]，没有 alpha 记 255。 */
export function channels(color) {
  const body = color.slice(1);
  return [
    parseInt(body.slice(0, 2), 16),
    parseInt(body.slice(2, 4), 16),
    parseInt(body.slice(4, 6), 16),
    body.length === 8 ? parseInt(body.slice(6, 8), 16) : 255,
  ];
}

/** 逐通道最大差值，用来把长尾归堆（同一用途、只差几档）。 */
export function channelDistance(a, b) {
  const ca = channels(a);
  const cb = channels(b);
  return Math.max(...ca.map((v, i) => Math.abs(v - cb[i])));
}

/** sRGB → CIE Lab。合并判据要用感知色差，RGB 欧氏距离在暗部与蓝黄方向都会骗人。 */
export function toLab(hex) {
  const body = hex.slice(1);
  const rgb = [0, 2, 4]
    .map((i) => parseInt(body.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const x = (rgb[0] * 0.4124 + rgb[1] * 0.3576 + rgb[2] * 0.1805) / 0.95047;
  const y = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const z = (rgb[0] * 0.0193 + rgb[1] * 0.1192 + rgb[2] * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 色差。只在两个都不带 alpha 的颜色之间比较（alpha 不同的「同色」语义差别太大，不猜）。 */
export function deltaE(a, b) {
  if (a.length !== 7 || b.length !== 7) return Infinity;
  const [la, lb] = [toLab(a), toLab(b)];
  return Math.sqrt(la.reduce((sum, v, i) => sum + (v - lb[i]) ** 2, 0));
}

/** 注释换成等长空格，保住后面所有绝对偏移量。 */
function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => ' '.repeat(comment.length));
}

/**
 * 逐条声明（属性 + 值 + 值在原文里的绝对偏移）。只认最内层花括号里的内容，于是
 * `a:hover { color: #fff }` 的伪类冒号和 `@media (max-width: 600px)` 都不会被误读成属性。
 */
export function* declarations(text) {
  const css = blankComments(text);
  for (const body of css.matchAll(/\{([^{}]*)\}/g)) {
    const bodyStart = body.index + 1;
    let offset = 0;
    for (const piece of body[1].split(';')) {
      const match = /^\s*([-\w]+)\s*:\s*(\S(?:[^;]*\S)?)\s*$/d.exec(piece);
      if (match) {
        yield {
          prop: match[1].toLowerCase(),
          value: match[2],
          start: bodyStart + offset + match.indices[2][0],
          chunkStart: bodyStart + offset,
          chunkLength: piece.length,
        };
      }
      offset += piece.length + 1;
    }
  }
}

/**
 * 一条声明值里的颜色字面量（十六进制与 white/black 关键字）及其绝对偏移。
 * 落在 `var(...)` 里面的那一枚标上 `inVar`：`color: var(--ink, #172238)` 已经是在用令牌了，
 * 兜底值只是「这个包可能在别人的页面上没有令牌文件」的安全网。把它换成
 * `var(--ink, var(--ink))` 不只是难看——自定义属性没定义时兜底又指向自己，整条声明会在
 * 计算值阶段失效，安全网反而被拆掉。所以这类字面量既不参与替换，也不计入长尾。
 */
/**
 * 返回 `at(pos)`：这个偏移是不是落在某个 `var(...)` 的括号里。颜色与尺寸共用——
 * 兜底值不是第二枚令牌，无论它是 #172238 还是 14px。
 */
function varMask(value) {
  const spans = [];
  for (const match of value.matchAll(/\b[a-z-]*var\(/gi)) {
    let depth = 1;
    let i = match.index + match[0].length;
    while (i < value.length && depth > 0) {
      if (value[i] === '(') depth += 1;
      else if (value[i] === ')') depth -= 1;
      i += 1;
    }
    spans.push([match.index, i]);
  }
  return (at) => spans.some(([from, to]) => at >= from && at < to);
}

export function colorLiterals(value, valueBase) {
  const insideVar = varMask(value);
  const found = [];
  for (const match of value.matchAll(HEX)) {
    const normalized = normalizeColor(match[0]);
    if (normalized)
      found.push({
        raw: match[0],
        value: normalized,
        at: valueBase + match.index,
        inVar: insideVar(match.index),
      });
  }
  for (const [keyword, color] of Object.entries(KEYWORD_COLORS)) {
    for (const match of value.matchAll(new RegExp(`\\b${keyword}\\b`, 'gi'))) {
      found.push({
        raw: match[0],
        value: color,
        at: valueBase + match.index,
        inVar: insideVar(match.index),
      });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** 一条声明值里的 px 字面量（含绝对偏移与 var() 兜底标记），判据与颜色一致。 */
export function sizeLiterals(value, valueBase) {
  const insideVar = varMask(value);
  const found = [];
  for (const match of value.matchAll(PX)) {
    const normalized = normalizeLength(match[0]);
    if (!normalized) continue;
    found.push({
      raw: match[0],
      value: normalized,
      at: valueBase + match.index,
      inVar: insideVar(match.index),
    });
  }
  return found;
}

/** 属性 → 尺寸组。`--x` 这类自定义属性不属于任何组：它们是尺度的定义处，不是使用处。 */
export function sizeGroupOf(prop) {
  if (prop.startsWith('--')) return null;
  return SIZE_GROUPS.find((group) => group.properties(prop)) || null;
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith('.css')) out.push(full);
  }
  return out;
}

function rel(pathLike) {
  return relative(ROOT, pathLike).replace(/\\/g, '/');
}

export function styleFiles() {
  const files = [];
  for (const dir of STYLE_DIRS) files.push(...walk(join(ROOT, dir), []));
  return [...new Set(files)].sort();
}

/**
 * 读令牌表：值是颜色的进 tokens，值是单个 px 长度的进 sizes（尺度），值是 var() 的是兼容别名
 * （可以解析到正式令牌，自己不是目标）。`--font-family` 这种既非颜色也非长度的定义两边都不进，
 * 由各自的自洽检查放过它。
 */
export function parseTokens(text) {
  const tokens = new Map();
  const aliases = new Map();
  const sizes = new Map();
  for (const declaration of declarations(text)) {
    if (!declaration.prop.startsWith('--')) continue;
    const normalized = normalizeColor(declaration.value);
    if (normalized && !/\s/.test(declaration.value)) {
      tokens.set(declaration.prop, normalized);
      continue;
    }
    const length = normalizeLength(declaration.value);
    if (length) {
      sizes.set(declaration.prop, length);
      continue;
    }
    const reference = /^var\((--[a-z0-9-]+)\)$/i.exec(declaration.value.trim());
    if (reference) aliases.set(declaration.prop, reference[1]);
  }
  return { tokens, aliases, sizes };
}

/** 别名 → 正式令牌名（跟着 var() 链走到底，最多五层，防环）。 */
export function canonicalOf(aliases, tokens, name) {
  let current = name;
  for (let depth = 0; depth < 5; depth += 1) {
    const next = aliases.get(current);
    if (!next) return tokens.has(current) ? current : null;
    current = next;
  }
  return null;
}

function roleOf(declaration) {
  if (MASK_PROPERTIES.has(declaration.prop)) return 'mask';
  if (declaration.prop.startsWith('--')) return 'any';
  return FOREGROUND_PROPERTIES.has(declaration.prop) ? 'foreground' : 'ground';
}

/**
 * 每个尺寸组的尺度：`byValue` 是「这个 px 值由哪个令牌命名」（多个就说明这个名字不够用，
 * 不能凭数值猜意图），`values` 是尺度集合本身，`substitutable` 是其中允许被自动接走的那部分
 * （名字只说大小，不说部件——见 SIZE_GROUPS 里的 substitutePattern）。
 */
export function sizeScales(sizes) {
  const scales = new Map();
  for (const group of SIZE_GROUPS) {
    const pick = group.substitutePattern || group.tokenPattern;
    const byValue = new Map();
    const substitutable = new Map();
    for (const [name, value] of sizes) {
      if (!group.tokenPattern.test(name)) continue;
      if (!byValue.has(value)) byValue.set(value, []);
      byValue.get(value).push(name);
      if (!pick.test(name)) continue;
      if (!substitutable.has(value)) substitutable.set(value, []);
      substitutable.get(value).push(name);
    }
    scales.set(group.name, { group, byValue, substitutable, values: new Set(byValue.keys()) });
  }
  return scales;
}

/**
 * 尺寸维度的逐字面量上下文（与颜色那条 `analyze` 同构，但判据不同：见文件头的三档处理）。
 * 只有 `substitute` 组且值被唯一一个令牌命名时才给 target——圆角组今天就是这种情况（--radius: 12px）。
 */
export function analyzeSizes(texts, table) {
  const scales = sizeScales(table.sizes || new Map());
  const entries = [];
  for (const [file, text] of texts) {
    const tokenFile = file === TOKENS_REL;
    for (const declaration of declarations(text)) {
      const group = sizeGroupOf(declaration.prop);
      if (!group) continue;
      const scale = scales.get(group.name);
      for (const literal of sizeLiterals(declaration.value, declaration.start)) {
        const named = tokenFile ? [] : scale.substitutable.get(literal.value) || [];
        entries.push({
          file,
          prop: declaration.prop,
          group: group.name,
          label: group.label,
          raw: literal.raw,
          value: literal.value,
          at: literal.at,
          line: text.slice(0, literal.at).split('\n').length,
          tokenFile,
          inVar: literal.inVar,
          onScale: scale.values.has(literal.value),
          scaleSize: scale.values.size,
          scaleShaped: group.scaleShaped,
          groupNote: group.note,
          target: group.substitute && !literal.inVar && named.length === 1 ? named[0] : null,
        });
      }
    }
  }
  return { entries, scales };
}

/** 计入尺寸棘轮：令牌定义文件与 `var(--x, 14px)` 的兜底豁免，与颜色同一套规则。 */
function countedSize(entry) {
  return !entry.tokenFile && !entry.inVar;
}

/**
 * 尺寸长尾 = 「这一组的属性是尺度形状 + 尺度已经定了 + 但这个值不在尺度里 + 也不是该接没接的令牌」。
 * 三条 `continue` 就是三档处理的落地：没尺度的组（间距）不棘轮，属性名不背书的组（点按区）不棘轮，
 * 尺度内的值不算长尾。
 */
export function sizeTailByGroup(entries) {
  const counts = new Map();
  for (const entry of entries) {
    if (!countedSize(entry)) continue;
    if (!entry.scaleShaped || entry.scaleSize === 0) continue;
    if (entry.target) continue;
    if (entry.onScale) continue;
    if (!counts.has(entry.file)) counts.set(entry.file, new Map());
    const byGroup = counts.get(entry.file);
    byGroup.set(entry.group, (byGroup.get(entry.group) || 0) + 1);
  }
  return counts;
}

export function readStyleTexts() {
  const texts = new Map();
  for (const file of styleFiles()) texts.set(rel(file), readFileSync(file, 'utf8'));
  return texts;
}

/**
 * 对给定的一组样式文本做分析：每条颜色字面量的上下文，以及它该并入哪个令牌（target）；同一批文本
 * 同时喂给 analyzeSizes，于是返回值里带着 sizeEntries——一次遍历、两套判据，重放测试才比得动。
 * 令牌的「用途资格」由观测决定：某个令牌的值在这批文本里被当作文色用过，它才允许吸收文色，
 * 免得把一个面板底色塞进 color: 里；还没有任何观测的新令牌两种用途都允许。
 */
export function analyze(texts, table) {
  const resolved = table || parseTokens(readFileSync(join(ROOT, TOKENS_REL), 'utf8'));
  const { tokens, aliases } = resolved;
  const byValue = new Map();
  for (const [name, value] of tokens) {
    if (!byValue.has(value)) byValue.set(value, []);
    byValue.get(value).push(name);
  }

  const raw = [];
  for (const [file, text] of texts) {
    const tokenFile = file === TOKENS_REL;
    for (const declaration of declarations(text)) {
      const role = roleOf(declaration);
      for (const literal of colorLiterals(declaration.value, declaration.start)) {
        raw.push({
          file,
          prop: declaration.prop,
          role,
          raw: literal.raw,
          value: literal.value,
          at: literal.at,
          line: text.slice(0, literal.at).split('\n').length,
          tokenFile,
          definition: declaration.prop.startsWith('--'),
          inVar: literal.inVar,
        });
      }
    }
  }

  const observed = new Map();
  const note = (name, role) => {
    if (role === 'mask' || role === 'any') return;
    if (!observed.has(name)) observed.set(name, new Set());
    observed.get(name).add(role);
  };
  for (const entry of raw) {
    if (entry.tokenFile || entry.role === 'mask') continue;
    for (const name of byValue.get(entry.value) || []) note(name, entry.role);
  }

  const eligible = (name, role) => {
    if (role === 'any' || role === 'mask') return true;
    const fixed = FIXED_ROLES[name];
    if (fixed) return fixed.includes(role);
    const roles = observed.get(name);
    return !roles || roles.has(role);
  };
  const pickExact = (value, role) => {
    if (value === '#ffffff') return role === 'foreground' ? '--inverse' : '--surface';
    const names = (byValue.get(value) || []).filter((name) => eligible(name, role));
    if (names.length === 1) return names[0];
    if (!names.length) return null;
    const preferred = names.filter((name) =>
      role === 'foreground'
        ? /ink|muted|faint|note|text|inverse|placeholder/.test(name)
        : /surface|canvas|line|divider|brand|soft/.test(name),
    );
    return preferred.length === 1 ? preferred[0] : names.sort()[0];
  };
  const pickNear = (value, role) => {
    let best = null;
    for (const [name, tokenValue] of tokens) {
      if (!eligible(name, role)) continue;
      const distance = deltaE(value, tokenValue);
      if (distance < JND && (!best || distance < best.distance)) best = { name, distance };
    }
    return best;
  };

  const entries = raw.map((entry) => {
    if (entry.tokenFile || entry.role === 'mask' || entry.inVar)
      return { ...entry, target: null, mergeDelta: 0 };
    const exact = pickExact(entry.value, entry.role);
    if (exact) return { ...entry, target: exact, mergeDelta: 0 };
    const near = pickNear(entry.value, entry.role);
    return { ...entry, target: near ? near.name : null, mergeDelta: near ? near.distance : 0 };
  });

  const size = analyzeSizes(texts, resolved);
  return {
    entries,
    tokens,
    aliases,
    sizeTokens: resolved.sizes,
    sizeEntries: size.entries,
    scales: size.scales,
    byValue,
    observed,
  };
}

export function scan(table) {
  return analyze(readStyleTexts(), table);
}

/** 计入棘轮：令牌定义、mask 通道、以及 `var(--x, #兜底)` 的兜底色豁免；色板外的字面量算长尾，端上自己定义的同值令牌也算长尾。 */
function counted(entry) {
  return !entry.tokenFile && entry.role !== 'mask' && !entry.inVar;
}

export function tailByFile(entries) {
  const counts = new Map();
  for (const entry of entries) {
    if (!counted(entry)) continue;
    if (entry.target && !entry.definition) continue;
    counts.set(entry.file, (counts.get(entry.file) || 0) + 1);
  }
  return counts;
}

/** 长尾里同一用途且逐通道相近的簇——给人看的视觉收口清单。 */
export function nearClusters(entries) {
  const values = new Map();
  for (const entry of entries) {
    if (!counted(entry) || (entry.target && !entry.definition)) continue;
    const key = `${entry.role} ${entry.value}`;
    if (!values.has(key))
      values.set(key, { role: entry.role, value: entry.value, count: 0, files: new Set() });
    const row = values.get(key);
    row.count += 1;
    row.files.add(entry.file);
  }
  const rows = [...values.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  const used = new Set();
  const clusters = [];
  for (const row of rows) {
    if (used.has(row)) continue;
    const members = rows.filter(
      (other) =>
        !used.has(other) && other.role === row.role && channelDistance(other.value, row.value) <= NEAR_DELTA,
    );
    members.forEach((member) => used.add(member));
    clusters.push({
      role: row.role,
      value: row.value,
      total: members.reduce((sum, member) => sum + member.count, 0),
      files: new Set(members.flatMap((member) => [...member.files])),
      members: members.sort((a, b) => b.count - a.count),
    });
  }
  return clusters.sort((a, b) => b.total - a.total);
}

/**
 * `var(--x, #兜底)` 里的兜底色与 `--x` 真实值不一致的地方。这类声明已经在用令牌，
 * 兜底只是给「没有令牌文件的使用方」留的保险；保险和真值不符时它就是第二个影子令牌，
 * 而且没人会注意到——真值一改，只有没引到令牌的页面才会看到那个错色。
 */
export function fallbackConflicts(texts, table) {
  const found = [];
  for (const [file, text] of texts) {
    if (file === TOKENS_REL) continue;
    for (const match of text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*,\s*([^()]*)\)/gi)) {
      const name = canonicalOf(table.aliases, table.tokens, match[1]);
      if (!name) continue;
      for (const literal of match[2].matchAll(HEX)) {
        const value = normalizeColor(literal[0]);
        if (value && value !== table.tokens.get(name))
          found.push({ file, name, fallback: value, token: table.tokens.get(name) });
      }
    }
  }
  return found;
}

/** 别名引用统计（令牌定义文件自己除外，那里是别名的出处）。 */
export function aliasReferences(texts, aliases) {
  const found = [];
  for (const [file, text] of texts) {
    if (file === TOKENS_REL) continue;
    for (const match of text.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
      if (aliases.has(match[1])) found.push({ file, name: match[1], at: match.index });
    }
  }
  return found;
}

/**
 * 对一份样式文本做改写：颜色接入令牌（等值或 ΔE<1）+ 兼容别名引用归位。
 * 纯函数——analysis 由同一批文本算出，所以测试可以拿 HEAD 版本重放这次改动并逐字符比对结果。
 */
/**
 * 对一份样式文本做改写：颜色接入令牌（等值或 ΔE<1）+ 圆角接入 --radius（只有等值）+ 兼容别名引用归位。
 * 纯函数——analysis 由同一批文本算出，所以测试可以拿 HEAD 版本重放这次改动并逐字符比对结果。
 * 两组替换的偏移都算在原文上，区间天然不相交（十六进制里不含 px，px 里不含 #），
 * 合并按偏移从后往前落地，才不会让先做的那次替换把后一次的偏移挪走。
 */
export function transformText(file, text, analysis) {
  const { aliases, tokens } = analysis;
  let next = text;
  const colors = analysis.entries.filter(
    (entry) => entry.file === file && counted(entry) && entry.target && !entry.definition,
  );
  const sizes = (analysis.sizeEntries || []).filter(
    (entry) => entry.file === file && countedSize(entry) && entry.target,
  );
  const edits = [...colors, ...sizes].sort((a, b) => b.at - a.at);
  for (const edit of edits) {
    next = `${next.slice(0, edit.at)}var(${edit.target})${next.slice(edit.at + edit.raw.length)}`;
  }
  let aliasCount = 0;
  if (file !== TOKENS_REL) {
    next = next.replace(/var\((--[a-z0-9-]+)\)/gi, (whole, name) => {
      if (!aliases.has(name)) return whole;
      const canonical = canonicalOf(aliases, tokens, name);
      if (!canonical || canonical === name) return whole;
      aliasCount += 1;
      return `var(${canonical})`;
    });
  }
  return { text: next, colors: colors.length, sizes: sizes.length, aliases: aliasCount };
}

/** 等值 + ΔE<1 合并 + 圆角接令牌 + 别名改写；逐文件报告改了多少处。 */
export function apply() {
  const texts = readStyleTexts();
  const analysis = analyze(texts);
  const changed = new Map();
  for (const [file, text] of texts) {
    const result = transformText(file, text, analysis);
    if (result.colors || result.aliases || result.sizes) {
      writeFileSync(join(ROOT, file), result.text);
      changed.set(file, { colors: result.colors, sizes: result.sizes, aliases: result.aliases });
    }
  }
  return changed;
}

/** 合并明细：按「字面量 → 令牌」聚合，带最大 ΔE，写进变更记录用。 */
export function mergeReport(table) {
  const { entries } = table || scan();
  const rows = new Map();
  for (const entry of entries) {
    if (entry.tokenFile || entry.role === 'mask' || !entry.target || entry.definition) continue;
    const key = `${entry.target} ← ${entry.value}${entry.mergeDelta ? `(ΔE≤${entry.mergeDelta.toFixed(2)})` : ''}`;
    rows.set(key, (rows.get(key) || 0) + 1);
  }
  return [...rows.entries()].sort((a, b) => b[1] - a[1]);
}

function sumGroups(map) {
  return [...map.values()].reduce((sum, n) => sum + n, 0);
}

function groupLabel(name) {
  return SIZE_GROUPS.find((group) => group.name === name)?.label || name;
}

/**
 * 棘轮基线：两套计数写在同一份文件里，因为判据不同——颜色的长尾是「色板外」，尺寸的长尾是
 * 「尺度外」；分开两段，也让读的人一眼看出是哪一类在涨。尺寸段按「文件 × 尺度组」记，
 * 没有尺度的组（间距）和不认属性的组（点按区）天然不在里面。
 */
export function baseline(analysis) {
  const counts = tailByFile(analysis.entries);
  const files = {};
  for (const [file, count] of [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
    files[file] = count;
  const byFile = sizeTailByGroup(analysis.sizeEntries);
  const sizeFiles = {};
  const byGroup = {};
  for (const [file, groups] of [...byFile.entries()].sort(
    (a, b) => sumGroups(b[1]) - sumGroups(a[1]) || a[0].localeCompare(b[0]),
  )) {
    sizeFiles[file] = Object.fromEntries([...groups].sort((a, b) => b[1] - a[1]));
    for (const [group, count] of groups) byGroup[group] = (byGroup[group] || 0) + count;
  }
  return {
    note: '由 `node scripts/design-tokens.mjs baseline` 生成。每个文件「色板外颜色字面量」数量的上限：只许下降，下降后重新生成；上升说明又就地写了一个新颜色——要么进 shared/design-tokens.css，要么说明为什么不该进。mask 通道与令牌定义文件豁免。',
    total: [...counts.values()].reduce((sum, n) => sum + n, 0),
    files,
    size: {
      note: '同一批文件「尺度外尺寸字面量」（px）的上限，按尺度组分列，同样只许下降。加一档新字号的正规出口是把它写进 shared/design-tokens.css 并让它落进某个组的 tokenPattern（那是一次尺度决策），然后把这一段的基线重新生成——数字变短或持平都算通过，变长要说明为什么这一档值得为它改尺度。间距组今天不在这里：令牌表里还没有间距令牌，尺度未定就棘轮等于把现状当设计。',
      total: sumGroups(new Map(Object.entries(byGroup).map(([k, v]) => [k, v]))),
      byGroup,
      files: sizeFiles,
    },
  };
}

export function readBaseline() {
  try {
    return JSON.parse(readFileSync(join(ROOT, BASELINE_REL), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { missing: true, total: 0, files: {} };
  }
}

/** 棘轮比较：返回问题清单，空数组代表通过。 */
export function compareBaseline(recorded, measured) {
  const problems = [];
  for (const [file, limit] of Object.entries(recorded.files || {})) {
    const now = measured.get(file) || 0;
    if (now > limit) problems.push(`${file}：色板外颜色字面量 ${limit} → ${now}，棘轮只许下降`);
  }
  const unbaselined = [...measured.keys()].filter((file) => !(file in (recorded.files || {})));
  if (unbaselined.length)
    problems.push(`这些文件有长尾颜色但没有基线条目：${unbaselined.join('、')}（新文件或需要重新 baseline）`);
  const total = [...measured.values()].reduce((sum, n) => sum + n, 0);
  if (recorded.total != null && total > recorded.total)
    problems.push(`长尾总数 ${recorded.total} → ${total}`);
  return problems;
}

/** 尺寸棘轮比较：逐文件、逐尺度组，再加一条总数。 */
export function compareSizeBaseline(recorded, measured) {
  if (!recorded) return ['基线里没有 size 段：跑 pnpm run design-tokens:baseline 生成尺寸棘轮'];
  const problems = [];
  for (const [file, groups] of Object.entries(recorded.files || {})) {
    const now = measured.get(file) || new Map();
    for (const [group, limit] of Object.entries(groups)) {
      const count = now.get(group) || 0;
      if (count > limit)
        problems.push(`${file} 的${groupLabel(group)}：尺度外尺寸字面量 ${limit} → ${count}，棘轮只许下降`);
    }
    const fresh = [...now.keys()].filter((group) => !(group in groups));
    if (fresh.length)
      problems.push(
        `${file} 冒出了基线里没有的尺度组：${fresh.map(groupLabel).join('、')}（尺度改了就要重新 baseline）`,
      );
  }
  const unbaselined = [...measured.keys()].filter((file) => !(file in (recorded.files || {})));
  if (unbaselined.length)
    problems.push(
      `这些文件有尺度外尺寸但没有基线条目：${unbaselined.join('、')}（新文件或需要重新 baseline）`,
    );
  const total = [...measured.values()].reduce((sum, groups) => sum + sumGroups(groups), 0);
  if (recorded.total != null && total > recorded.total)
    problems.push(`尺度外尺寸总数 ${recorded.total} → ${total}`);
  return problems;
}

/**
 * 尺寸的决策数据包（`sizes` 命令用）。每组给出摊在多少个不同值上、头部几档占多少处、
 * 尺度内/外各多少，以及这一组为什么动、为什么不动。
 */
export function sizeReport(analysis) {
  const rows = [];
  for (const group of SIZE_GROUPS) {
    const entries = analysis.sizeEntries.filter((entry) => entry.group === group.name && countedSize(entry));
    const values = new Map();
    for (const entry of entries) values.set(entry.value, (values.get(entry.value) || 0) + 1);
    const scale = analysis.scales.get(group.name);
    const inScale = entries.filter((entry) => entry.onScale).length;
    const tail = [...sizeTailByGroup(entries).values()].reduce((sum, byGroup) => sum + sumGroups(byGroup), 0);
    rows.push({
      group,
      total: entries.length,
      distinct: values.size,
      top: [...values.entries()].sort((a, b) => b[1] - a[1] || parseFloat(a[0]) - parseFloat(b[0])),
      scale: [...scale.byValue.entries()].flatMap(([value, names]) =>
        names.map((name) => `${name}=${value}`),
      ),
      inScale,
      tail,
      substituted: entries.filter((entry) => entry.target).length,
    });
  }
  return rows;
}

export function check(options = {}) {
  const table = parseTokens(readFileSync(join(ROOT, TOKENS_REL), 'utf8'));
  const { entries, tokens, aliases, sizeEntries, sizeTokens, scales } = scan(table);
  const problems = [];

  // 1) 令牌表自洽：值必须是可以比较的颜色，别名必须能解析到真令牌。
  for (const [name, value] of tokens) {
    if (!/^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(value))
      problems.push(`${TOKENS_REL}：${name} 的值不是可比较的颜色（${value}）`);
  }
  const dangling = [...aliases.keys()].filter((name) => !canonicalOf(aliases, tokens, name));
  if (dangling.length) problems.push(`${TOKENS_REL}：别名解析不到真令牌——${dangling.join('、')}`);
  // 尺寸令牌必须落进某个尺度组，否则门禁看不见它——写了等于没写，还留个「已经收口」的错觉。
  const orphanSizes = [...(table.sizes || new Map()).keys()].filter(
    (name) => !SIZE_GROUPS.some((group) => group.tokenPattern.test(name)),
  );
  if (orphanSizes.length)
    problems.push(
      `${TOKENS_REL}：尺寸令牌 ${orphanSizes.join('、')} 不属于任何尺度组，门禁管不到它（给它挑一个 SIZE_GROUPS 的命名前缀，或说明它为什么不该当尺度用）`,
    );

  // 2) 端上不得把共享令牌重写成另一个值。
  for (const entry of entries.filter((e) => e.definition && !e.tokenFile)) {
    if (tokens.has(entry.prop) && tokens.get(entry.prop) !== entry.value) {
      problems.push(
        `${entry.file}：把共享令牌 ${entry.prop} 另定义为 ${entry.value}（令牌表是 ${tokens.get(entry.prop)}）`,
      );
    }
  }

  // 3) 该接入令牌的字面量必须已经写成 var()：漏下的说明 apply 没跑完。
  const leftovers = entries.filter((e) => counted(e) && e.target && !e.definition);
  if (leftovers.length) {
    const summary = new Map();
    for (const entry of leftovers) {
      const key = `${entry.file} → var(${entry.target})`;
      summary.set(key, (summary.get(key) || 0) + 1);
    }
    const top = [...summary.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    problems.push(
      `有 ${leftovers.length} 处颜色本可以接入令牌（等值或 ΔE<1），必须写成 var()，跑 pnpm run design-tokens:apply：${top
        .map(([key, n]) => `${key} ×${n}`)
        .join('；')}`,
    );
  }

  // 4) 端上不得再引用兼容别名（别名只在令牌表里保留定义）。
  const aliasHits = aliasReferences(readStyleTexts(), aliases);
  if (aliasHits.length) {
    const byName = new Map();
    for (const hit of aliasHits) byName.set(hit.name, (byName.get(hit.name) || 0) + 1);
    problems.push(
      `端上还在引用兼容别名 ${aliasHits.length} 处（apply 会改写）：${[...byName.entries()]
        .map(([k, v]) => `${k}×${v}`)
        .join('、')}`,
    );
  }

  // 5) `var(--x, #兜底)` 的兜底必须和令牌真值一致，否则它就是第二个影子令牌。
  const conflicts = fallbackConflicts(readStyleTexts(), table);
  if (conflicts.length) {
    problems.push(
      `兜底色与令牌值不一致 ${conflicts.length} 处：${conflicts
        .slice(0, 5)
        .map((c) => `${c.file} 的 var(${c.name}, ${c.fallback})，而 ${c.name} 是 ${c.token}`)
        .join('；')}`,
    );
  }

  // 6) 棘轮：色板外字面量只许减少。
  const measured = tailByFile(entries);
  const recorded = readBaseline();
  if (recorded.missing) {
    problems.push(
      `${BASELINE_REL} 不存在：跑 pnpm run design-tokens:baseline 生成一次，然后把上限当作只许下降的基线。`,
    );
  } else {
    problems.push(...compareBaseline(recorded, measured));
    problems.push(...compareSizeBaseline(recorded.size, sizeTailByGroup(sizeEntries)));
  }

  // 7) 圆角尺度内的值必须写成 var(--radius)。只对 substitute 组生效——也就是「令牌名就是这条属性」
  //    的那一组；字号与点按区没有这一条，理由写在文件头第 ②/③ 档。
  const sizeLeftovers = sizeEntries.filter((entry) => countedSize(entry) && entry.target);
  if (sizeLeftovers.length) {
    const summary = new Map();
    for (const entry of sizeLeftovers) {
      const key = `${entry.file} → var(${entry.target})`;
      summary.set(key, (summary.get(key) || 0) + 1);
    }
    const top = [...summary.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    problems.push(
      `有 ${sizeLeftovers.length} 处圆角等于 --radius 的值却还写着字面量，跑 pnpm run design-tokens:apply：${top
        .map(([key, n]) => `${key} ×${n}`)
        .join('；')}`,
    );
  }

  const countedTotal = entries.filter(counted).length;
  const tailTotal = [...measured.values()].reduce((sum, n) => sum + n, 0);
  const merged = entries.filter((e) => counted(e) && e.target && !e.definition && e.mergeDelta > 0).length;
  const fallbacks = entries.filter((e) => e.inVar && e.role !== 'mask').length;
  const masks = entries.filter((e) => e.role === 'mask').length;
  const sizeCounted = sizeEntries.filter(countedSize);
  const sizeTail = sizeTailByGroup(sizeEntries);
  const sizeTailTotal = [...sizeTail.values()].reduce((sum, m) => sum + sumGroups(m), 0);
  const sizeSubstituted = sizeCounted.filter((e) => e.target).length;
  const sizeOnScale = sizeCounted.filter((e) => e.onScale && !e.target).length;
  const perGroup = SIZE_GROUPS.map((group) => {
    const n = sizeCounted.filter((entry) => entry.group === group.name).length;
    return `${group.label} ${n}`;
  }).join(' / ');
  const onScaleOf = (name) => sizeCounted.filter((entry) => entry.group === name && entry.onScale).length;
  if (options.report || problems.length) {
    console.log(
      `令牌 ${tokens.size} 个（别名 ${aliases.size}，尺寸 ${sizeTokens.size}）｜计入棘轮的颜色字面量 ${countedTotal} 处：接入令牌 ${countedTotal - tailTotal} 处（其中 ΔE<1 合并 ${merged} 处），色板外长尾 ${tailTotal} 处（基线 ${recorded.total}）｜豁免：var() 兜底 ${fallbacks} 处、mask 通道 ${masks} 处`,
    );
    console.log(
      `尺寸｜px 字面量 ${sizeCounted.length} 处（${perGroup}）｜值等于令牌的 ${sizeOnScale + sizeSubstituted} 处里：字号 ${onScaleOf('type')}、点按区 ${onScaleOf('tap')} 按判据保持字面量（角色不可证 / 属性名不指点按区），圆角待接 --radius ${sizeSubstituted} 处（非零就跑 apply）｜尺度外长尾 ${sizeTailTotal} 处（基线 ${recorded.size?.total ?? '未生成'}）`,
    );
  }
  if (options.report) {
    const clusters = nearClusters(entries);
    const distinct = clusters.filter((c) => c.members.length > 1);
    console.log(
      `同用途的目测抖动簇还剩 ${distinct.length} 组、${distinct.reduce((s, c) => s + c.total, 0)} 处（彼此 ΔE≥1 的并色是设计决策，脚本不动手）。最大 5 组：`,
    );
    for (const cluster of distinct.slice(0, 5)) {
      const members = cluster.members.map((m) => `${m.value}×${m.count}`).join(' ');
      console.log(
        `  ${cluster.role.padEnd(10)} ${String(cluster.total).padStart(3)} 处｜${cluster.files.size} 个文件｜${members}`,
      );
    }
    for (const row of sizeReport({ sizeEntries, scales })) {
      if (!row.total) continue;
      console.log(
        `  ${row.group.label.padEnd(4)} ${String(row.total).padStart(4)} 处摊在 ${String(row.distinct).padStart(2)} 个值上｜尺度 ${row.scale.length ? row.scale.join(' ') : '未定'}｜尺度内 ${row.inScale} 处，尺度外 ${row.group.scaleShaped && row.scale.length ? row.tail : '不棘轮'}`,
      );
    }
  }
  return problems;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const report = rest.includes('--report');
  if (command === 'inventory') {
    const { entries, tokens } = scan();
    const counts = tailByFile(entries);
    console.log(
      `令牌 ${tokens.size} 个｜计入棘轮的颜色字面量 ${entries.filter(counted).length} 处｜已接入 ${entries.filter((e) => counted(e) && e.target && !e.definition).length} 处｜长尾 ${[...counts.values()].reduce((s, n) => s + n, 0)} 处`,
    );
    for (const [file, count] of [...counts.entries()].sort((a, b) => b[1] - a[1]))
      console.log(String(count).padStart(4), file);
    const limit = Number(process.env.CLUSTERS || 10);
    console.log(`\n长尾里同一用途、逐通道差 ≤ ${NEAR_DELTA} 的簇（前 ${limit} 组，CLUSTERS=… 可调）：`);
    for (const cluster of nearClusters(entries)
      .filter((c) => c.members.length > 1)
      .slice(0, limit)) {
      console.log(
        `\n[${cluster.role}] ${cluster.total} 处 / ${cluster.files.size} 个文件，代表值 ${cluster.value}`,
      );
      for (const member of cluster.members)
        console.log(
          `   ${member.value}  ×${String(member.count).padStart(2)}  ${[...member.files].join(', ')}`,
        );
    }
    return 0;
  }
  if (command === 'apply') {
    const changed = apply();
    let colors = 0;
    let sizes = 0;
    let aliasTotal = 0;
    for (const [file, count] of changed) {
      console.log(
        String(count.colors).padStart(4),
        file,
        count.sizes ? `（圆角 ${count.sizes}）` : '',
        count.aliases ? `（别名改写 ${count.aliases}）` : '',
      );
      colors += count.colors;
      sizes += count.sizes;
      aliasTotal += count.aliases;
    }
    console.log(
      `颜色接入令牌 ${colors} 处（等值或 ΔE<1）、圆角接入 --radius ${sizes} 处（只有等值）、别名引用改写 ${aliasTotal} 处`,
    );
    if (!colors && !sizes) console.log('没有可接入的字面量——apply 已经跑过了。');
    return 0;
  }
  if (command === 'merge-report') {
    for (const [key, count] of mergeReport()) console.log(String(count).padStart(4), key);
    return 0;
  }
  if (command === 'baseline') {
    const data = baseline(scan());
    writeFileSync(join(ROOT, BASELINE_REL), `${JSON.stringify(data, null, 2)}\n`);
    console.log(
      `基线已写入 ${BASELINE_REL}：颜色长尾 ${data.total} 处 / ${Object.keys(data.files).length} 个文件；尺寸长尾 ${data.size.total} 处（${Object.entries(
        data.size.byGroup,
      )
        .map(([k, v]) => `${groupLabel(k)} ${v}`)
        .join('、')}）/ ${Object.keys(data.size.files).length} 个文件`,
    );
    return 0;
  }
  if (command === 'sizes') {
    const analysis = scan();
    console.log(
      `令牌表里的尺寸令牌：${[...analysis.sizeTokens].map(([k, v]) => `${k}=${v}`).join('、') || '（无）'}\n`,
    );
    for (const row of sizeReport(analysis)) {
      console.log(
        `[${row.group.label}] ${row.total} 处 px 字面量，摊在 ${row.distinct} 个不同值上｜尺度=${row.scale.length ? row.scale.join(' ') : '未定'}`,
      );
      console.log(
        `  尺度内 ${row.inScale} 处｜已接入 var() ${row.substituted} 处｜尺度外（进棘轮）${row.group.scaleShaped && row.scale.length ? row.tail : '不棘轮'}`,
      );
      console.log(
        `  头部档位：${row.top
          .slice(0, 12)
          .map(([v, n]) => `${v}×${n}`)
          .join(' ')}`,
      );
      console.log(`  为什么这么处理：${row.group.note}\n`);
    }
    const tail = sizeTailByGroup(analysis.sizeEntries);
    console.log('尺度外长尾按文件（棘轮盯的就是这些数）：');
    for (const [file, groups] of [...tail.entries()].sort((a, b) => sumGroups(b[1]) - sumGroups(a[1])))
      console.log(
        String(sumGroups(groups)).padStart(4),
        file,
        [...groups].map(([g, n]) => `${groupLabel(g)} ${n}`).join(' / '),
      );
    return 0;
  }
  if (command === 'check' || !command) {
    const problems = check({ report });
    if (problems.length) {
      for (const problem of problems) console.error(`✗ ${problem}`);
      return 1;
    }
    console.log(
      '✓ 设计令牌核对通过：可接入的颜色与圆角都已写成 var()，别名已收敛，两套长尾（色板外 / 尺度外）都未增长。',
    );
    return 0;
  }
  console.error(`未知命令：${command}（可用：check / apply / baseline / inventory / merge-report / sizes）`);
  return 1;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
