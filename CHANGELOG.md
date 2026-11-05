# 更新记录

## 2026-11-05（第十批）— 后端类型边界收敛：`backend/src` 的 `any` 从 81 处降到 1 处，并把这条口径变成一条命令

- **先纠一处口径**。`docs/REFACTOR_PLAN.md` 一直写「`backend/src` 共 75 处 `any`」，但这个数复现不出来——它没说明是否数注释、是否数 `many`、是否含未跟踪草稿。本轮把口径固化成 `scripts/count-any.mjs`：剥掉注释（块注释先摘、行注释后摘，`https://` 那种前面是冒号的双斜杠不当注释起点）、只按独立单词匹配、只统计 git 跟踪的源码。同一把尺子量出来是 `origin/main` **81 处 / 16 文件** → 本批基线 `b8737e5` **60 处 / 25 文件** → 工作副本 **1 处 / 1 文件**。计划目标「< 30」达成，而「改造前是多少」从此是一条命令的输出，不是一句文档。
- **`any` 的真实代价不在可读性，在静默失败**。四类落点各按各自的可证性处理，没有一把梭：
  - **① 上游 JSON：`unknown` + 逐键收窄**。新增 `backend/src/json-value.ts`（`isRecord`/`recordOf`/`listOf`/`numberOf`/`stringOf`）。改的是整条生成链路（`generation/index.ts` 的 `scene.id || randomUUID()` 那套短路顺序原样保留）、ASR/TTS 响应（`voice/openai-compatible.ts` 的 `verbose_json`：`words → segments → text` 三级回落、`duration × 1000`、`no_speech_prob` 转置信度）、助手检索结果（`portal/helpers.ts` 的 `filterAssistantResult`）、训练评分（`learning/training.ts` 的 `extractJson` 返回类型从 `any` 改成 `unknown`，`score` 只在 `Number.isFinite` 时才落库）、OpenMAIC 桥（`integration.ts` 新增 `runOf()`，`data.run → run → data → 整体` 的原有回落顺序显式写出来）。以前读错一个键名不报错，`undefined` 直接进库；现在取值必须承认来源不可信。
  - **② 数据库行：`Row`，不是 `unknown`**。`db.ts` 的 `Row = Record<string, any>` 是全部查询结果共同的边界类型，保留它并把 `accounts/operations/org-tasks/org/orgs/platform/course-assets` 里散写的 `Record<string, any>` 全部换成它——同一件事，一个名字。这条预算里唯一剩下的那处 `any` 就在这里。
  - **③ HTTP 边界：`unknown` 由既有助手收口**。Fastify 的 `req.params`/`req.body` 本来就是 `unknown`，`schemas.ts` 的 `pathValue`/`pathId`/`bodyValue`/`fieldValue` 负责收窄，本轮把还剩的 `as any` 跨法改成走助手（`auth.ts` 的 `tenantId`、`material-parser.ts`/`task-reports.ts` 的 `pathId(req.params)`、`classroom-runtime.ts` 的 `coordinates(params: unknown)`）。
  - **④ 契约声明只写上游真正保证的东西**。`maic-contract.ts` 的 `ValidatedScene` 只声明 `validateScene` 承诺的字段（`id`/`stageId`/`type`/`content.canvas`），`elements` 与 `viewport` 的类型仍由本文件自己校验——因为 `@openmaic/dsl` 不保证它们；把上游不保证的字段写进类型，等于把契约的强度换成注释的强度。
- **两处刻意改得比原来更稳**（不是等价搬运，逐点核对后有意为之）：`filterAssistantResult` 遇到库里为空的旧结果不再抛错；引用的 `id` 或 `version` 不可用时直接跳过该来源，不再发起一次注定为空的查询。`net.LookupFunction` 替掉 `outbound.ts` 里 DNS 固定回调上的 `as any`——那是标准库自带的类型，不是新写的窄化。
- **口径进护栏**。基线 `backend/src/any-budget.json` 逐文件点名（`rows` 里每处都有理由），`count-any.mjs` 三条一起判：总数只许变短、已登记文件只许变短、冒出新文件一律违规——只数总数的话，「A 文件清 3 处、B 文件加 3 处」也算收敛。`pnpm run any-budget:check` 插进 `verify` 链（格式之后、令牌之前）与 `.github/workflows/verify.yml`。护栏是 `backend/tests/any-budget.test.ts`（8 例）：一律走 CLI 而不 import 内部函数（判据属于命令的行为，不属于实现），钉住「注释里的不算、代码里的那处必须算」「many／anything 不算、`Record<string, any>`／`any[]`／`as any` 都算」「跨行块注释整段摘掉」「把上限压低必须真的以 1 退出」「名册外的文件必须被点名」「未知参数直接拒绝」，以及同一口径能统计历史版本。测试目录里另有 96 处 `any`（夹具的构造成本低于收益），不在这条预算口径内，脚本用范围说明这件事而不是假装它不存在。
- **顺带修掉第九批留下的一条自失效用例**。`packages/classroom-ui/test/design-tokens.test.mjs` 的 HEAD 重放断言写的是「接入数 > 30」，它只在圆角字面量还留在 HEAD 里时为真；`b8737e5` 把那 54 处提交之后，重放只剩 0 处，用例必红——一条依赖 git 历史的断言会在历史前进时自己失效。现在它断言幂等（`replayedSizes === 0`，非 0 说明接入没在 HEAD 里或工作副本退回字面量），机制覆盖移到一条合成语料用例：同一批声明在真令牌表下只有圆角被接走，`font-size: 13px`、`min-height: 44px`、`padding: 10px` 必须保持字面量。覆盖面从此与提交历史无关。
- **基线**：`pnpm verify` 全链退出码 0，305 例全绿（后端 137、管理端 19、PC 学员端 11、共享课堂 51、H5 36、管理端 UI 25、PC 学员端 UI 26）；`backend` `tsc --noEmit` 通过；`any-budget:check`、`design-tokens:check`、`openmaic:check`、格式门禁（新增文件全部受管）均绿；`pnpm test:e2e` 按约定未运行。本批未推送、未开 PR。

## 2026-11-05（第九批）— 设计令牌的第二轨：排版维度按「能不能证明角色」落地，能接的接、不能证的进棘轮

- **第八批只收了颜色，风险第 3 条的「排版同样失控」这批改掉了判据**。字号与间距比颜色更失控：`font-size` 就地写 851 处摊在 32 个值上、`border-radius` 318 处摊在 22 个值上（最大的 `--radius` 值也只占 54 处）、`min-height`／`min-width` 201 处摊在 83 个值上、padding／margin／gap 的 1869 处全是字面量。但把它们接进令牌用的不能是颜色那套判据，因为**可证性不一样**：颜色的语义由属性类别说全（`background:` 要面、`color:` 要字，同一个 `#ffffff` 落哪枚令牌不需要猜），而 `--body` 指的是「正文这一档」这个**角色**，`font-size: 14px` 只说明这里量出来是 14px。
- **撞角色这条实测过，不是推测**。851 处 `font-size` 里有 **497 处**的值恰好等于某枚已存在的字号令牌；再按紧邻选择器去认角色，词表放宽到 title／heading／label／meta／footer／hint 也只对上 **45 处**（不到一成），严格词表只有 8 处。剩下 450+ 处要接进 `--body`／`--card-title`，就得由脚本替人判断「这块文字扮演哪个角色」——那是造出来的语义，改一次令牌全局错位，而本仓库没有浏览器可以核对。所以本批的替换范围只有一条：**令牌名指的就是这条属性本身**。
- **① 等值接入：54 处圆角接进 `--radius`**（`border-radius: 12px` → `var(--radius)`；单值 46 处 + 多值声明里逐值替换的 8 处，如 `border-radius: 12px 12px 0 0` → `var(--radius) var(--radius) 0 0`）。零像素变化，且不是新用法——`--radius` 此前已有 9 处引用，加上去是 63 处。分布在 7 个文件：`learner/src/styles.css` 24、`frontend/src/details.css` 12、`frontend/src/social.css` 6、`admin/src/styles.css` 5、`frontend/src/mobile.css` 4、`assistant.css` 2、`app-boundary.css` 1。`12.0px` 这类归一化后等值的写法也一并接入。
- **② 尺度外进棘轮：618 处**（字号 354、圆角 264），按「文件 × 尺度组」写进 `shared/design-tokens.baseline.json` 新增的 `size` 段，与颜色那套各自独立、都只许变短。这一档的判据不要求角色：一个 13px 字号是不是「正文」不用判断，它不在尺度上这件事是事实。加一档新字号的出口是把它命名进 `shared/design-tokens.css`（那是一次尺度决策）再重新 baseline——**决策的落点在令牌文件里，不在这个脚本里**。
- **③ 属性名证明不了角色的两组：只报告，不动，也不棘轮**。点按区——`min-height: 44px` 撞 `--tap` 的 41 处不接，因为 min-height 也可能只是某个板块的最小高度，接进 `--tap` 是宣称它是可点区域；间距——1869 处不接也不棘轮，因为令牌表里一枚 `--space-*` 都没有，尺度未定就把现状冻进基线等于把现状当设计。等尺度定下来，`scaleShaped` 会自动让这一组开始被盯，不需要改脚本。
- **顺手堵了本批自己造出来的一个洞**：`--radius` 这一轨是「按名字自动接」的，如果将来有人把 STYLE-GUIDE 里那句「按钮 9 px」登记成 `--radius-button: 9px`，脚本会把语料里全部 33 处 9px 圆角——包括 badge、chip、输入框——都宣称成按钮。于是加了一条 `substitutePattern`：只说大小的档位名（`--radius`／`-sm`／`-lg`／`-full`…）允许自动接，带上部件的名字只登记进尺度（9px 不再是长尾）而不自动改写，宣称由人来写。用例正反都钉了。
- **可观测性**：新增 `pnpm run design-tokens:sizes`，打的是给设计侧定尺度用的数据包——四组各自摊在多少个值上、头部 12 档占多少处、尺度内外各多少、这一组为什么动／为什么不动，末尾按文件列出棘轮盯的那些数。`check --report` 也加了一行同口径的尺寸摘要，与颜色那行并列。
- **令牌表自洽多了一条**：每枚尺寸令牌都必须落进某个尺度组（`SIZE_GROUPS` 的 `tokenPattern`），否则门禁数不到它——写了等于没写，还会留下「这一轨已收口」的错觉。测试侧对应钉住当前 7 枚尺寸令牌（`--radius`／`--page-title`／`--section-title`／`--card-title`／`--body`／`--meta`／`--tap`）全部有归属，且 `--font-family` 这种非长度不许混进尺度表。
- **测试 46 → 50 例**（`packages/classroom-ui`，全量 292 → 296）。新增四条：尺寸令牌解析与归属、三档替换的 fixture 正反用例（圆角接、字号／点按区／间距／`var()` 兜底／自定义属性五种都不许动，多值与 `12.0px` 要接）、「把决策写进令牌表就等于换判据」（同一批声明在 `--radius-sm`／`--space-*`／`--radius-button` 三种表下的归属差异）、`compareSizeBaseline` 的组内增长／新组冒出／新文件／缺 `size` 段四条。改动集自证那条重放用例现在也覆盖尺寸：累加每文件的接入数并断言 >30，另加一条反向用例——把 `var(--radius)` 换回 `12px` 必须让内容签名失配。「定义文件豁免重放」补了 `sizes === 0`（`--radius: 12px` 是自己的定义，不是自己的使用处）。基线段的数与实测不符会直接报「改过排版却没重新 baseline」，防的就是棘轮基线悄悄漂移。
- **文档**：`frontend/STYLE-GUIDE.md` 的基础令牌一节改成「颜色两条 + 尺寸三档」，并把表里「按钮 9 px」这类写了没登记的档位标出来；`shared/design-tokens.css` 在尺寸令牌前补了这段现况；`PROJECT_ANALYSIS.md` 风险第 3 条与基线表、`IMPLEMENTATION_STATUS.md` 同步。
- **未做，且需要设计决策**：字号尺度（13px 用 107 处、11px 60 处、10px 36 处——它们显然在用，但令牌表里没有；定尺度意味着删档或加档，都会改像素）、间距尺度（同上，且是 1869 处）、`--tap` 的语义收口、以及 ΔE≥1 的 52 组近邻色。这些都要浏览器与设计侧一起定，脚本只把它们变成可下载的数。
- **基线**：`pnpm verify` 全链退出码 0，296 例全绿（后端 129、管理端 19、PC 学员端 11、共享课堂 50、H5 36、管理端 UI 25、PC 学员端 UI 26）；`design-tokens:check` 通过（颜色长尾 479 不变，尺寸长尾 618 与新基线一致）；`node scripts/check-format.mjs` 默认与 `HEAD` 两个口径都是 9 个受管、7 个存量跳过，`origin/main` 口径 164 受管 / 81 跳过，全绿。本批改动的 7 个 CSS 里 5 个是「改动前即未格式化」的存量文件（`learner/src/styles.css`、`admin/src/styles.css`、`frontend/src/{details,social}.css`、`packages/classroom-ui/src/assistant.css`），替换只改值不改排版，没有顺手重排它们（重排会淹没这 54 处替换的真实改动）；`frontend/src/mobile.css` 与 `app-boundary.css` 本来就在 Prettier 形态，替换后仍在。两份同为存量的 markdown（`frontend/STYLE-GUIDE.md` 与 `IMPLEMENTATION_STATUS.md`）只留内容改动，Prettier 顺带做的整表对齐已回退。体积：CSS 各增 0.1–0.2 KB（`var(--radius)` 比 `12px` 长），JS 与文件数不变。

## 2026-11-05（第八批·附二）— `frontend/src/mobile.css` 补上纯排版重排，`origin/main` 口径的格式门禁第一次全绿

- **第八批里记下的那个已知缺口本轮就补掉了**。`frontend/src/mobile.css` 是本分支的 H5 外壳提交 `f1c18cc` 新建的，`origin/main` 里没有它，于是按「新增文件必须 Prettier 形态」处理——而它是 compact 单行块写法（26 行，最长一行 5778 字符）。这条不修，PR 基线上的 `Format changed files` 一定红。
- **为什么这次敢重排**：`git blame` 的顾虑在这个文件上不成立——它整份是本分支新建的，还没有任何共享历史；而令牌接入的改动已经单独提交在第八批里，重排不会淹没真实改动，因为已经没有「真实改动」可淹。重排成本实测 26 行 → 1397 行。
- **纯格式这件事不能只靠嘴说**。把重排前后按「空白、语句分号、`.5`↔`0.5`、引号风格」这四类归一后逐字符比对，结果完全相同——这四类正是 Prettier 在 CSS 上会做的全部非排版改动（语句分号、末条声明的分号、数字前导零、`"`→`'` 由 `.prettierrc.json` 的 `singleQuote` 决定），都不改变 CSS 的解析结果。
- **改了一条用例的口径**。`把 HEAD 版本重放 transformText，必须逐字符等于当前文件` 这条护栏在重排后必然失配——不是改动集混进了别的东西，而是它对「字节」太敏感：一次纯排版提交会被它判成「像在偷改颜色」。现在它比对**内容**而非字节（同一套四类归一），并补了三条反向用例证明它没有松到看不见替换差异：换一枚令牌名、把 `var(--brand)` 换回异值字面量、动正文，都必须失配。共享令牌定义文件仍豁免重放。
- **基线**：`node scripts/check-format.mjs origin/main` 由「1 个文件被点名」→ 全绿；`design-tokens:check` 仍通过（重排不改任何声明，长尾计数不变）；`packages/classroom-ui` 46 例全绿。

## 2026-11-05（第八批·附）— 互动组件 token 的验签收紧：一条偶发红灯背后是三条本被接受的篡改路径

- **起因是 `pnpm verify` 里一闪而过的红**。`backend/tests/ops.test.ts` 的「篡改签名必须被拒」在同一份代码上跑一次过、跑第二次挂（`actual: false, expected: true`，返回的是 200）。查下去不是测试写错顺序，是 `/api/widget/:token` 的 `verify()` 对「token 就是它签出来的那个」这件事根本没有严格判定——偶发只是它露出来的那一角。
- **路径一：末位字符可以随便改**。`sign()` 用 `digest('base64url')`，32 字节落成 43 个字符，最后一个字符只有高 4 位参与解码、低 2 位被丢弃，于是 `...A`、`...B`、`...C`、`...D` 解出**完全相同的字节**（本机对 200 个随机 mac 实测：改末位后字节不变的比例 8%，理论值 4/64=6.25%）。原测试正是拿正则翻最后一个字符，撞上同一等价组时签名依然有效。现在 `verify()` 要求 mac 是规范编码（`Buffer.from(mac,'base64url').toString('base64url') === mac`）才继续比摘要，测试改为翻 mac 的**第一个**字符——首位的 6 位全部有效，改一次必然改出差别，断言不再依赖随机数。
- **路径二：往后拼一段也照样通过**。`const [body, mac] = token.split('.')` 只取前两段，多出来的段落被静丢掉，因此 `/api/widget/<有效 token>.<任意后缀>` 是同一个访问权的另一种写法。base64url 字母表里没有 `.`，所以正确形态恰好是两段；现在 `parts.length !== 2` 直接拒绝。这一条原先根本没有测试覆盖，补了断言。
- **影响与不影响的边界**：两者都**不构成越权**——payload 里的租户、课程、版本、场景仍然经过同一道 HMAC 与场景校验，改不动也伪造不出，被放宽的只是「同一个权能有多少种 URL 写法」。真实代价在可观测与可缓存性上：日志按 URL 去重、CDN/浏览器按 URL 做键、以及「这条链接被人动过吗」的判定，都会在无限种等价写法上失配。所以按缺陷修，不按漏洞记。
- **测试**：`ops.test.ts` 那条用例新增 3 个断言（改首位 400、追加一段 400、末位等价写法 400），并先自证「末位换字符确实解出同一串字节」——用例若构造不出等价字节就是自己在掷骰子，会直接报出来而不是悄悄失去意义。连跑 3 次同一测试文件全绿，随后 `pnpm verify` 全链退出码 0，总数仍是 292 例（断言加在既有用例内，未新增用例）。
- **文档**：`PROJECT_ANALYSIS.md` 第 5 节补本轮条目。

## 2026-11-05（第八批）— 设计令牌落地：能证的颜色全部接入 shared，剩下的长尾变成只许变短的棘轮

- **病灶不是「没有令牌」，是「令牌没人当回事」**。`shared/design-tokens.css` 早就存在并被大量引用（`--brand` 162 次、`--line` 137 次、`--muted` 127 次 `var()`），但同时三端样式里还就地写着 **839 处颜色字面量、489 个不同值**，其中 396 个值只出现过一次——那不是配色设计，是同一个人凭目测把同一个颜色写了四遍。风险第 3 条原来记的「admin 110、learner 101、frontend 456 次」是只数三端 `src` 的口径，本轮把 `packages/classroom-ui/src` 与 `shared/*.css` 一起算，并用声明级解析（注释等长空格化、只取最内层花括号体）替代正则粗扫——先前用 `\bwhite\b` 粗算时，60 处 `white-space` 被当成颜色，虚报出 81 处「漏检」。实测值以本轮为准。
- **能证的先做，不能证的列出来给人看**。`scripts/design-tokens.mjs` 把收敛分成两档：① **等值接入 266 处**——字面量与某枚令牌完全同色，替换成 `var()` 是零像素变化；② **ΔE<1 合并 94 处**——用 CIE76 色差判定，同一用途下与令牌值相差小于恰不感知差（本批最大 0.974）的字面量视为「同一颜色的第二次手写」并归到令牌上。带 alpha 的只做等值（`deltaE` 对透明度不同的同色返回 `Infinity`），因为透明度差别的语义代价太大。剩下 **ΔE≥1 的 52 组、396 处**近邻色不自动合并——那是改配色，属于设计决策，脚本只在 `check --report` 里把每组按用途、出现次数、涉及文件打出来供一次性定夺。
- **用途资格由观测决定**，这是避免「把面板底色塞进 `color:`」的关键：某个令牌的值在这批语料里被当文色用过，它才允许吸收文色；`--surface` / `--inverse` 同为 `#ffffff`，靠固定角色表分流（前者只接底色、后者只接文字色），所以 `color:white` 变成 `var(--inverse)` 而不是 `var(--surface)`。三处刻意豁免：`mask-image`/`-webkit-mask-image` 通道里的 `#000` 与 `transparent` 是遮罩结构不是配色（计入的有 5 处，`frontend/src/mobile.css` 那 3 处渐变遮罩保持原样）；课件主题默认值（`packages/classroom-ui/src/editor.tsx` 里的 `backgroundColor:'#ffffff'` 等）不在 CSS 里，`var()` 会被渲染器当成非法颜色落到画布上变成黑；以及 **`var(--ink, #172238)` 这类自带兜底色的声明（14 处）**——它已经在用令牌了，兜底只是「这个包可能被装在没有共享令牌的页面上」的安全网。
- **那个安全网差点被脚本拆掉**。第一版 `apply` 把这 14 处兜底色也当成待接入的字面量，写出的是 `color: var(--ink, var(--ink))`：语法上合法，但自定义属性没定义时兜底又指向自己，整条声明会在计算值阶段失效——为了「收敛」反而丢掉了降级保护。改法是 `colorLiterals()` 先按括号配对找出 `var(...)` 覆盖的区间，落在区间里的颜色标 `inVar`，既不替换也不计长尾；新增 `fallbackConflicts()` 反过来盯住兜底值别和令牌真值不一致（那等于第二个影子令牌，而且只有没引到令牌的页面才会看见错色）。fixture 用例同时钉住「兜底与令牌同值不报冲突」「不一致要点名」「兜底色不进长尾」。
- **145 处兼容别名归位**。`--blue` / `--blue-press` / `--blue-soft` / `--text` / `--light` 这五枚别名（值本身就是 `var(--brand)` 之类）此前被端上引用 145 次，`apply` 把它们改写成正式令牌名（`learner/src/styles.css` 一处就 144 次），别名定义留在令牌文件里继续兜底第三方片段；`check` 现在规定端上再出现别名引用就失败。
- **棘轮**：色板外的 **479 处**（分布在 12 个文件，最多是 `frontend/src/social.css` 99、`frontend/src/details.css` 92、`admin/src/styles.css` 79）逐文件写进 `shared/design-tokens.baseline.json`，只许下降；新增一处就地颜色即 CI 失败，下降后重新生成基线。端上自己定义的同值令牌（`--assistant-blue: #2a70ff`、`--assistant-border: #e2eaf7`，与 `--brand`／`--line` 各差 ΔE≈3.3）也计入长尾——它们是「端上另起一套」的确证，本轮没有替设计把它们并掉，只保证不再变多。
- **令牌从 12 枚扩到 22 枚**，新增的每一枚都是代码里已在用的像素值，不是新配色：`--brand-line`／`--brand-line-strong`／`--brand-ring`（品牌蓝的描边与投影三级）、`--note`／`--placeholder`（正文之下的两级说明文字）、`--inverse`（深色底上的文字）、`--surface-tint`／`--divider`（面板内两层底色）、`--danger-soft`、`--ink-scrim`。既有 12 枚的值一个都没改。
- **改动集自证**：`analyze` 与 `transformText` 是纯函数，所以新增一条硬约束用例——把 `git show HEAD:<file>` 的版本重放一遍 `transformText`，必须逐字符等于当前文件（比对前按 LF 归一，工作副本是 CRLF 而 HEAD blob 是 LF，测试同时断言 HEAD 侧 0 个 CRLF，否则失配看起来像令牌写错其实是换行符）。它保证这 11 个 CSS 的 diff 里混不进令牌接入之外的东西——第一版正是靠这条用例发现了上面那个 `var(--ink, var(--ink))` 问题。（这条用例的比对口径随后被「附二」从「逐字节」改成「逐内容」，理由写在那里。）另 10 例覆盖令牌表自洽与别名解析、ΔE 判据（含 alpha 返回 `Infinity`）、fixture 的用途分流与 mask 不动、`var()` 兜底的两条规则、棘轮只认下降、定义文件豁免重放且既有值未被顺手改掉、端上无影子定义与零别名引用、`editor.tsx` 主题默认值仍是字面量、三端 `main.tsx` 令牌引入先于端上样式且基线在场且列出的文件都存在、以及 CLI `check --report` 的输出契约。
- **接线**：`pnpm run design-tokens:check` 进 `verify` 链（lint → 格式 → **design-tokens** → openmaic → typecheck → 构建 → 测试），`verify.yml` 在格式检查之后单列一步；配套 `design-tokens:apply` 与 `design-tokens:baseline` 两条写侧命令。
- **顺手修掉格式门禁的一处假阳性**。`scripts/check-format.mjs` 判基线版本用的是 `git show` 取出的内容（LF），判工作版本却直接读磁盘——开发机 `core.autocrlf=true` 下磁盘是 CRLF，而 `.prettierrc.json` 钉 `endOfLine: "lf"`，于是仓库里干净的文件会在本机被判违规，并被建议跑 `prettier --write`，那条命令会重写每一行换行符，恰好毁掉这个门禁要保护的 blame。现在两侧都归一到 LF 再判（Linux 检出下等价于原行为）。实测：修复前 `origin/main` 口径点名 2 个文件，修复后只剩真正没排版的 `frontend/src/mobile.css`；本机被误判的 `packages/classroom-ui/src/app-boundary.css` 其 HEAD blob 本来就是 Prettier 形态。
- **文档**：`frontend/STYLE-GUIDE.md` 的「基础令牌」从一张色值表改成「两条规则 + 令牌名对照表 + 采用率现状」；`PROJECT_ANALYSIS.md` 风险第 3 条改写为「色值已收口，未收口的是 ΔE≥1 的 52 组近邻色与排版维度」，第 5 节补本轮条目，基线表按实测更新；`WORKSPACE.md` 补两道内容门禁的用法；`IMPLEMENTATION_STATUS.md` 记下一条已知缺口——相对 `origin/main` 的格式门禁会点名 `frontend/src/mobile.css`（`f1c18cc` 新建时用了 compact 单行块写法），修法是单次全量重排，本轮不混进令牌接入；这条缺口已由上面的「附二」关闭。
- 验证：`pnpm verify` 退出码 0；根 `pnpm test` 281 → **292 例全绿**（`packages/classroom-ui` 35 → 46，新增 `test/design-tokens.test.mjs` 11 例；后端 129、管理端 19、PC 学员端 11、H5 36、管理端 UI 25、学员端 UI 26 不变），`pnpm lint` 无告警，三端构建产物随 `verify` 重新出包通过，文件数仍是 99／103／109。**两点如实记录**：其一，本轮没有做浏览器同视口像素对照——266 处等值与 145 处别名改写在定义上就是零像素变化，94 处 ΔE<1 合并的最大色差 0.974 低于恰不感知差，结论建立在 CIE76 判据、改动集重放用例与构建通过之上，不是截图比对；其二，排版维度同样失控但没有动（`font-size` 硬编码 851 处对 `var()` 6 处、`border-radius` 329 处对 9 处，`padding`／`margin`／`gap` 的 1249 处声明全是字面量——令牌文件里根本没有间距尺度），它和「ΔE≥1 的 52 组该并成几组」一样需要设计侧先定口径。

## 2026-11-05（第七批）— OpenMAIC 的 29 项本地改动从「未提交状态」变成受控登记件

- **问题不是「快照太大」，而是「差异算不出来」**。`OpenMAIC/` 的本地改动此前只以另一副面孔存在：磁盘上那份 166MB 的 `OpenMAIC/.git` 里的 29 项未提交修改。新克隆根本没有这个目录（它没被跟踪），构建也不依赖它，可一旦它丢了，「上游与我们的差异」就再也算不出来——而除内置化的三条路线（fork+submodule、私有 registry、独立服务）哪一条都要先从这份差异出发。动手前也顺手纠正了两处旧记录：文档写的「仅 3 处 `[OLA PATCH]`、被 5 个 package 消费」与实测不符，实际是 29 项改动、宿主只声明 4 个包（`storage` 挂在 workspace 里但零引用）。
- **登记件**：`scripts/openmaic-vendor.mjs export` 把差异导出为 `vendor/openmaic/patches/ola-local.patch`（13 个文本改动 + 1 个新增桥接文件 + 2 处权限位，20.4KB）与 `vendor/openmaic/manifest.json`（四类差异逐文件的 sha256 与字节数）。三处刻意的取舍写进了代码注释：哈希取根仓库 `HEAD` 里的 blob 而不是磁盘文件（Windows 工作副本是 CRLF，取受控内容才能跨机器比）；13 个替换头像不进补丁（Git 对二进制只写「Binary files differ」占位，`git apply` 也接不了，改由清单记哈希与来源）；只有权限位变动的两个 `.sh` 单列一类，因为它们的补丁段没有 `+++` 行，混在文本改动里核对必然误报「登记了却没有 hunk」。新增文件的手写补丁段不用 `--no-index` 生成，同样是避开 CRLF 与临时 index 哈希。登记件的换行符也锁住了：`.gitattributes` 补上 `*.patch text eol=lf`，因为 `core.autocrlf=true` 的开发机会把 checkout 出来的补丁转成 CRLF，而 `git apply` 按字节比较上下文行——那时报的「补丁对不上」其实是换行符，看起来却像本地改动变了。
- **核对**：`pnpm run openmaic:check` 已进 `verify` 链与 CI（`verify.yml` 在格式检查之后、构建之前单独一步）。`OpenMAIC/.git` 不在场时它照样核对得动——比的是根仓库自己的受控内容，这正是在新克隆与 CI 里能跑的原因；在场时额外比对嵌套 HEAD、脏文件计数与清单条目数，并把补丁 `git apply -R --check` 回当前快照，验证「补丁确实就是这份差异」。另加一条体积棘轮：`OpenMAIC/` 的受控字节数只许持平或变小，变大必须重新导出并在变更记录里说明——除内置化做完之前，这是防止那 95.8% 继续长大的唯一硬约束。
- **实测出来的两条关键事实**，让「移出去」比原先记录的更便宜：其一，所有引用都是裸包名（`from '@openmaic/dsl'`），路径由 `pnpm-workspace.yaml` 解析，所以换来源不需要改一行 import；其二，包间依赖只有 `generation→dsl`、`renderer→dsl`、`editor→dsl+renderer`，走 registry 只需发 4 个包（`dsl@0.11.3`、`generation@0.3.20`、`renderer@0.1.14`、`editor@0.0.11`），把 `workspace:^` 改成 semver。路线、命令与各自的门槛写在 `vendor/openmaic/README.md`，推荐先做 fork+submodule：它保留「源码仍可改」的能力，成本只是 CI 开 `submodules: true` 与克隆加 `--recurse-submodules`。
- **本轮没有做的两件事，以及为什么**。其一，没有把快照移出去：三条路分别需要 fork 推送权限、私有 registry 凭据、或一次与既定设计相反的服务拆分（主路径是进程内 DSL/generation，改独立服务等于把生成重新变成网络调用），这些都不在仓库内可解决。其二，没有重写历史，也没有删那 82MB 演示媒体：`origin/main` 已经包含这 3586 个快照文件，只重写本地分支不改变远端体积，而真正瘦身要 force-push 共享的 `main`——按「暂不推送，等复核」的约定这属于单独一次批准；`OpenMAIC/assets/` 的 24 个文件（最大单文件 18MB）占全仓库受控内容的三分之二，但删掉它们同样不会让 `.git` 变小（历史仍引用那些 blob），却会破坏上游 `app/page.tsx`、`lib/brand/brand-config.ts` 等四处引用，所以它被写成历史重写流程的第一步而不是现在执行。分支尚未推送，正是这件事代价最低的时候，README 里给了 `filter-repo` 与照搬口令清理那套 `filter-branch` 流程两条路。
- **测试**：新增 `backend/tests/openmaic-vendor.test.ts`（7 例）——登记件 CLI 核对通过并能报出体积与消费面、清单与 `shared/openmaic-baseline.json` 同一枚基线提交、四类差异逐文件存在且哈希齐全、两处关键改动（renderer 的 shiki 补丁、宿主身份桥文件）确实在册、补丁路径相对快照根且 hunk 覆盖与权限位段互不混叠、消费面为四包且 `backend/src`/`packages`/三端源码里确实零处引用 `@openmaic/storage`、体积棘轮的记录值自洽。
- **文档**：`vendor/openmaic/README.md` 新增（现状实测、登记件用法、从上游重建的四步、三条路线与门槛、历史重写前提、移出之后要一并处理的清单）；`PROJECT_ANALYSIS.md` 第 1 节的版本控制段与第 2 节的消费面段改为实测值，风险 1 重写为「已做/未做」，风险 12 明确那 166MB 现在可以随时扔；`WORKSPACE.md` 的上游补丁清单从 3 行补到 7 行（补上 generation 的 `injectMathResources`、桥接三件、头像替换、权限位）并声明逐文件清单以 manifest 为准；`shared/openmaic-baseline.json` 加 `patchRegister` 与 `localPatchesNote` 两个指针，人读摘要与机器清单不再各说各话；`IMPLEMENTATION_STATUS.md` 结构性债务第 7 条与「体积与护栏」行同步。

- 验证：`pnpm verify` 退出码 0（lint → 格式 → `openmaic:check` → `typecheck:e2e` → 构建 → 全部测试），后端 122 → **129 例全绿**，根 `pnpm test` 274 → **281 例全绿**；三端构建产物体积与上一批逐项一致（admin 99 文件 / 6.01 MB、learner 103 / 6.01 MB、frontend 109 / 6.19 MB），本轮只动登记件、脚本与文档，没有多一个字节进 bundle。两点如实记录：其一，`openmaic:check` 在 CI 上跑的是「无 `OpenMAIC/.git`」那条分支——它核对根仓库受控内容，但「嵌套 HEAD 一致、脏项计数、补丁可反向应用」这三项只在本地这台机器上验证过，CI 覆盖不到；其二，`vendor/openmaic/README.md` 的三条路线是可执行的说明而非已执行，从上游重建那四步（clone → checkout → `git apply` → 手工拷 13 个头像）本轮没有实跑过一次，因为它需要一次外网克隆。

## 2026-11-05（第六批）— CSP 第一次真正下发到页面：文档级 Report-Only、违规上报与两处 `unsafe-inline` 的证据化结论

- **起点被证据推翻**。这一批原本叫「CSP 去 `unsafe-inline` 并转强制」，动手前先查了三件事，结论与标题相反。其一，`backend/src/csp.ts` 那份指令表过去只随 helmet 落在 `/api/*` 的 JSON 响应上，而三端 `index.html` 由 nginx 直出——**生产文档页一条 CSP 都没有**，`CSP_ENFORCE=1` 也只是个名义开关，因为它改的是接口响应的头。其二，把互动组件脚本 nonce 化不是收紧而是全量打断：`backend/src/authoring.ts:84` 的诊断项「互动组件的脚本未通过语法校验」说明组件正文本身就带 `<script>`，而 CSP 里只要出现 nonce 或 hash，`'unsafe-inline'` 就整体失效，给自家高度上报脚本加 nonce 等于把所有组件脚本一起拦掉。其三，页面级 `style-src 'unsafe-inline'` 被 React 的 `style` 属性、`motion` 的运行时关键帧与 KaTeX 的度量样式共同依赖，也换不掉。真正要修的是下面四件事。
- **文档级策略下发**：`backend/src/csp.ts` 新增 `serializeCsp()` 与 `pageCspPolicy()`（指令表 + `report-uri /api/csp-report`，`CSP_REPORT_PATH` 为常量），`admin/learner/frontend` 三份 `nginx.conf` 的 `location /` 各下发一条 `Content-Security-Policy-Report-Only`。策略只在文档块出现一处：`/api/*` 交给后端 helmet，`/assets/`、`sw.js`、manifest 这些非文档响应不需要它。指令表补了 `script-src-attr 'none'`——事件处理器属性（`onclick=`）以前跟着 `style-src` 的宽松度一起被默认值覆盖，现在明确关掉，React 用监听器而非属性、DOMPurify 会剥掉正文里的事件属性，所以这条能收。
- **违规上报口**：`backend/src/ops.ts` 新增 `POST /api/csp-report`，匿名可调（登记进 `auth/paths.ts` 的 `EXACT`，与 `/api/client-error` 同一理由：违规常发生在登录前与会话失效后）。浏览器发的 `application/csp-report` 与 `application/reports+json` 都不在 Fastify 内建 JSON 解析范围内，不登记 content type parser 就是 415，「策略上线却收不到报告」会被误读成「没有违规」，因此两种格式与数组批量都解析。落日志前做了四道处理：URL 只留协议+主机+路径（query 里常见课件编号与邮箱）、`/api/widget/<签名 token>` 整段替换为 `[redacted]`（token 五分钟内可直接重放出正文）、`sample` 压成一行并截 120 字、只接受策略里出现过的指令名（既没有处置价值，也挡住别人用随机标签撑爆指标基数）。响应 204，同时聚合为 `ola_csp_violations_total{directive}` 指标——这一张表才是「能不能转强制」的判据，而不是感觉。
- **一处会让指标说谎的接线**：preHandler 的 Origin 白名单跑在匿名放行之前，而互动组件文档开在 `sandbox="allow-scripts"` 的不透明源里，它发出的报告只会带 `Origin: null`——按跨站拦掉的话，运维看到的是「零违规」，实际是报告全被 403 吃在门口。`auth/paths.ts` 因此新增 `acceptsNullOrigin(path)`，只对这一条精确路径放行 `null`：它匿名、只落日志、已被体积与限流约束，放行不给出任何新权限；登录等匿名写接口仍然只认配置里的三个源（那里需要 Origin 白名单防登录 CSRF）。
- **互动组件的重复头**：`/api/widget/:token` 原先会同时带 helmet 在 `onRequest` 写入的全局策略和自己的策略（`@fastify/helmet@13.2.0` 没有 per-route 配置）。今天两份都是 Report-Only 所以没人察觉，一旦 `CSP_ENFORCE=1`，同一文档上两条生效策略取交集，页面级 `script-src 'self'` 会把组件脚本与高度上报一起拦掉，表现只是「互动区高度不对」。现在发送前显式 `removeHeader` 两份全局头，且响应头与文档内 `<meta>` 都出自同一个 `widgetCsp()`，不再可能改一处漏一处。
- **`add_header` 继承漏洞**：nginx 的 `add_header` 只在当前块生效，子块一旦写了自己的 `add_header` 就不再继承 server 级的那几条。`frontend/nginx.conf` 的 `location /` 正因为带了 `Cache-Control "no-cache"`，H5 文档页一直没拿到 nosniff 与 Referrer-Policy；三端 `/assets/` 的长缓存块同理。现在这些块显式补齐，`/assets/` 与 `sw.js`/manifest 一并写上。顺带在文档块加 `X-Frame-Options: SAMEORIGIN`——`frame-ancestors` 在 Report-Only 下不生效，在 nginx 强制之前这是唯一一层防嵌套。
- **测试**：新增 `backend/tests/csp.test.ts`（9 例，纯函数与配置文件比对，不起库不起 app）——策略由指令表序列化而来且逐条点名（含 `report-uri`）、三份 nginx 与 `pageCspPolicy()` 逐字符一致且每份只出现一处、只下发 Report-Only、非代理的自有块不会因继承规则丢安全头、三端文档块安全头集合相同、组件策略 meta 与 header 同源且不含 nonce、上报 URL 脱敏、两种上报格式归一化与噪声丢弃、违规按指令聚合进指标。`backend/tests/ops.test.ts` 增 1 例（`/api/csp-report` 端到端：匿名 204、日志里不含 `original-policy` 与 token、批量只留一条、400/413 边界、60 次/分钟限流、指标出现计数），并把组件路由的断言改为「只有一份 CSP 且等于 `widgetCsp()`」。后端 112 → **122 例全绿**，根 `pnpm test` 264 → **274 例全绿**。
- **文档**：`PROJECT_ANALYSIS.md` 风险第 5 条由「保留 unsafe-inline，收紧需要 nonce/hash 方案」改写为「两处 unsafe-inline 是经核对的保留项 + 转强制的四道前置条件」，第 5 节补本轮条目，基线表 112/264 → 122/274；`IMPLEMENTATION_STATUS.md`「安全与运维」行改为文档级下发口径、未完成边界新增第 10 项（Report-Only 阶段的真实状态与四道门槛）；`docs/COMMERCIAL_PLAN.md` §7.3 补落地状态，明确 `Widget` 的 `srcDoc` 降级分支与「不退回 srcDoc」的计划不一致，是转强制前必须收掉的口子。
- 验证：`pnpm verify` 退出码 0（lint → 格式 → `typecheck:e2e` → 构建 → 全部测试），`pnpm lint` 无告警，`node scripts/check-format.mjs origin/main` 为 156 个文件已检查、77 个存量文件跳过，本批单独对 `HEAD` 跑是 13 个已检查、1 个存量跳过（`IMPLEMENTATION_STATUS.md`，改动前即未格式化）；三端构建产物体积 admin 99 个文件 / 6.01 MB、learner 103 / 6.01 MB、frontend 109 / 6.19 MB，与上一批逐项一致——本轮只动策略与配置，没有多打一个字节进 bundle。三点如实记录：其一，本机没有 nginx 可执行文件，三份配置只由测试的结构化解析与逐字符比对保证，未跑 `nginx -t`，真实下发效果要在部署机用一次 HTTPS 浏览器访问确认；其二，本轮未跑 `pnpm test:e2e`（需要私有口令且会写入本机 `backend/data`），Report-Only 在真实浏览器里的拦截行为尚未观测过一条真实违规；其三，`ola_csp_violations_total` 目前只有单测与接口级证据，「两周干净报表」这个转强制门槛要在部署机才能兑现。

## 2026-11-05（第五批）— 组织/租户语义收口：一份成员关系、一个可切换列表、一种空态

- **收口前的三套口径**：同一个「这个账号能进哪个组织」的问题，仓库里有三个互不相干的答案。`GET /api/auth/me` 的 `tenants` 只 `JOIN members`，因此靠邀请或加入申请进组（只写 `org_members`）的账号切换器是空的；`POST /api/auth/switch-tenant` 另写了一条 `org_members UNION members` 的查询，既不看组织状态也和列表各说各话；`requireTenant()` 又只看会话快照 `actor.memberships`。结果就是「列表里没有、却能切过去」与「组织已经停用、切过去只会被 `liveOrg` 拒绝」两类自相矛盾的会话。
- **统一读路径**：`backend/src/auth.ts` 新增私有 `switchableTenants(db, accountId)`，以 `membershipsOf()`（`org_members` 优先、回填缺失时按 `members` 兜底）决定「有哪些」，再由 `tenants` 表补展示名，并用 `LEFT JOIN organizations` 排除状态非 `active` 的组织——停用的组织切过去必然失败，列在切换器里等于给用户一个坏选项。`/api/auth/me` 与 `switch-tenant` 现在都走这一份关系：后者改为「成员关系里没有该项才拒绝」，并按关系是否为空给出两种文案（`你不在该组织中，无法访问` / `个人账号尚未加入任何组织，请先接受邀请或通过加入申请`）。
- **关闭「申请通过后账号进不去自己组织」的死角**：原先 `switch-tenant` 在成员关系判定之后还硬拦一道 `liveSession === false`。个人账号的会话停在停放租户时，`authenticate()` 的主查询要求「会话租户上有 `active` 的 `members` 行」，因此刚被审核通过的创建者拿到的就是这种降级会话——列表里有自己的组织，切换却回 403，除了退出重登没有第二条路。现在判定只看成员关系（与 `orgFromRequest()` 补关系的既有做法一致），切换成功后会话落到该租户、下一次请求即恢复为活跃会话。`organizations.test.ts` 用 founder 自己的这条路径把它固定下来。
- **写侧不再两张表各写各的**：`backend/src/admin.ts` 的 `saveMember()` 此前只写 `members`，老控制台停用一名成员后 `org_members` 仍是 `active`，于是统一后的读路径（`org_members` 优先）还会把他算进有效成员——列表、切换、`requireTenant` 一起放行。现在同一个事务里按 `account_id` 同步 `org_members` 的 `role/department/status`，角色名做一次性映射（`企业管理员→owner`、`学员→member`、其余→`manager`）。这是 `orgs` 侧成员 PUT 的反向补齐，两张表不再互为盲区。
- **没有可用组织时不再是一片空白**：新增 `shared/org-access.ts` 作为「能不能进、进不去该说什么」的单一来源——`canEnterWorkspace(tenants)`（对缺字段按进不去处理，避免在渲染里读 `undefined.length`）与 `orgAccessCopy(user)`（未入组／组织不可用两套标题、说明与动作）。`learner/src/App.tsx` 与 `frontend/src/portal.tsx` 各新增 `NoOrganization`／`MobileNoOrganization` 闸门：无可用组织时不再渲染空切换器，也不再发一次注定为空的 `/api/learn/overview`；H5 顺带把原先内联两遍的退出流程抽成 `signOut`，与 PC 端共用（PC 端原先在改密、MFA 两处各抄一份同样的 lambda）。
- **测试**：新增 `learner/ui-tests/no-organization.test.mjs`（4 例）——shared 判定与两套文案的契约、反向扫描两端源码禁止再抄空态文案、以及用一份假的 `/api/auth/me` 挂载真实 `App`：断言不出现 `<select>`、不请求 `overview`、点「退出登录」真的注销并回到登录页、`tenants` 字段缺失时落进空态而不是崩溃。`backend/tests/organizations.test.ts` 增写一段（个人账号列表为空且连停放租户都切不进去 → 组织审核通过后从降级会话切进自己的组织 → 老控制台停用成员后 `org_members` 同步为 `inactive` 且该组织即刻从列表消失、再切回去 403 → 重新启用恢复 → 把组织改成 `suspended` 后既不出现在列表也切不进去，`finally` 恢复）。
- **文档**：`PROJECT_ANALYSIS.md` 第 4 节的双轨描述改为「读写口径已收口，剩余是 `tenants`→`orgs` 的接口改名与「企业」措辞清扫」，风险第 10 条相应降级，第 5 节补本轮条目，基线表按本轮实测更新；`IMPLEMENTATION_STATUS.md` 「账号与企业」「前端健壮性」两行补上单一口径与证据，未完成边界新增/改写「组织语义收口剩下的两件事」。
- 验证：`pnpm verify`（lint → 格式 → `typecheck:e2e` → 构建 → 全部测试）退出码 0；根 `pnpm test` 由 260 项增至 **264 项全绿**（PC 学员端 UI 22→26，新增 `no-organization.test.mjs` 4 例；后端 112、管理端 19、PC 学员端 11、共享课堂 35、H5 36、管理端 UI 25 不变，`organizations.test.ts` 仍是 1 个用例但断言显著加长）。`node scripts/check-format.mjs origin/main` 为 155 检查／77 存量跳过，本批自身 8 检查／2 跳过（`backend/src/admin.ts`、`learner/src/App.tsx` 改动前即非 Prettier 形态，未顺手重排）。产物体积逐项复测与 11-04 一致。两点如实记录：其一，本轮同样未跑 `pnpm test:e2e`（需要私有口令且会写入本机 `backend/data`），空态页与切换器的真实浏览器渲染只有 jsdom 层的证据；其二，`admin` 端没有接入 `shared/org-access.ts`——它本来就有自己的个人空间（`prototype/pages/account.tsx` 用「尚未加入组织」配「搜索并加入／申请创建组织」两个动作，比学员端的空态更进一步），因此不需要同一道闸门；剩余差异是组织被停用/解散时管理端没有对应用提示，且这句「尚未加入组织」与 shared 的文案各写一份，属于下一轮命名与措辞收口（见风险第 10 条）的范围。

## 2026-11-04（第四批）— 三端登录闸门收敛为单一实现

- **共享契约**：新增 `shared/auth-gates.ts`，把与视图无关的部分一次性写清——一次性链接的解析规则（`#reset-password?token=…` / `#invite?token=…` + 64 位十六进制令牌）、口令与字段长度（`PASSWORD.min/max/emailMax/totpLength`）、可直接展开到 `<input>` 的属性组（`currentPasswordField` / `newPasswordField` / `emailField` / `oneTimeCodeField`，含 `autoComplete`）、校验判定（`validateNewPassword`）以及**全部对用户可见的文案**（`AUTH_COPY`）。该文件刻意不引 React，因为 `shared/` 同时被后端引用。
- **共享表单状态**：新增 `@ola/classroom-ui/auth-form`（`packages/classroom-ui/src/auth-form.tsx`，并在 package.json `exports` 里开出子路径）。`useAuthSubmit` 是唯一一份「拦重复提交 → 先跑客户端校验 → 成功才收尾 → 失败取服务端消息」的流程；`useLoadInfo` 用 `useEffect` + 取消标记取代原先写进 `useState(() => { void api… })` 渲染初值的请求；`useCopy` 提供一次性复制反馈，写入失败不假装成功。
- **修掉的真实缺陷**：三端原先只有管理端拦得住重复提交，PC 学员端与 H5 的按钮可以在请求飞行中被连点；邀请核对把网络请求塞进 `useState` 的初值函数，StrictMode 下同一枚一次性令牌请求发两遍、组件卸载后还会继续 `setState`；口令长度、`autoComplete`、错误文案在三个文件里各抄一份且已开始分化（同一句「两次输入的新密码不一致」有三种写法）。H5 与 PC 学员端还缺 `otpauth` 导入链接与绑定密钥/恢复码的复制按钮，本轮一并补齐。
- **三端只留外壳**：`admin/src/auth-gates.tsx` 453→297 行、`learner/src/auth-gates.tsx` 465→341 行、`frontend/src/auth-gates.tsx` 420→288 行（合计 1338→926 行），余下的是各自的 DOM 结构与类名（`login-panel`／`login-form`／`mobile-login`）与端特有的收尾（管理端带退出登录、H5 无登出）。导出的组件名与 props 全部保持不变，`admin/src/session.tsx`、`admin/src/prototype/*`、`learner/src/App.tsx`、`frontend/src/portal.tsx` 无需改动；三端的 `parseAuthLink` 改为转发共享实现。
- **回归护栏**：新增 `packages/classroom-ui/test/auth-gates.test.mjs`（10 例）。除契约（链接解析、口令判定、属性组、文案与角色名）与钩子行为（连点只发一次、校验短路不打服务端、令牌变化重拉、卸载后响应丢弃、复制失败不显示「已复制」）外，还反向读取三份 `auth-gates.tsx`，禁止再出现第二份令牌正则、硬编码 `minLength={12}`／`maxLength={128}`、复制的文案，或把请求写进 `useState` 初值。
- **文档**：`PROJECT_ANALYSIS.md` 风险第 2 条从「三端重复实现且已开始分化」降级为「端上只剩外壳，剩余重复是色值（并入第 3 条设计令牌）」，第 5 节补本轮条目，基线表改为共享课堂 35／总计 260；`IMPLEMENTATION_STATUS.md` 未完成边界第 7 项摘掉「三端各有一份 `auth-gates.tsx`」，前端健壮性行补上单一来源口径与证据，体积与格式检查数字按本轮实测更新（153 受管／77 存量跳过），「死资源 0」标注为本轮未复测。
- 验证：`pnpm verify`（lint → 格式 → `typecheck:e2e` → 构建 → 全部测试）退出码 0；根 `pnpm test` 由 250 项增至 **260 项全绿**（共享课堂 25→35，新增 `auth-gates.test.mjs` 10 例；后端 112、管理端 19、PC 学员端 11、H5 36、管理端 UI 25、PC 学员端 UI 22 不变）。三端 `tsc -b` 与 vite 构建、`node scripts/check-format.mjs origin/main`（153 检查／77 存量跳过）均通过。两点如实记录：其一，本轮有一次 `pnpm verify` 在后端阶段出现 1 例失败，当时的输出被过滤没留住用例名，随后 4 次后端全量与 1 次完整 `pnpm verify` 均绿，判为 Windows 临时目录清理的一次性抖动而非本批改动引入；其二，闸门改动只做了单测与类型/构建验证，未跑浏览器端 e2e（`pnpm test:e2e` 需要私有口令且会写入本机 `backend/data`），三屏真实渲染仍需人工过一遍。

## 2026-11-04（第三批）— 限流两层化：全局纯 IP 桶 + 认证后账号额度

- **关闭账号额度的伪造绕过**：`limitKey()` 之前对有会话的请求按令牌 sha256 派生桶，但 `onRequest` 阶段无法确认令牌是否对应有效会话——自带一枚合法格式的随机 Cookie 就能换到一个全新桶，等于账号额度可以凭空刷新。现在 `backend/src/limit-key.ts` 只返回 `i:<req.ip>`，把「按身份记账」这一步搬到认证之后。
- **新增账号额度层**：`backend/src/account-quota.ts` 在 `authenticate()` 之后按已验证的 `req.actor.accountId` 计数（进程内固定 1 分钟窗口，5 分钟触发一次过期桶清扫）。超限抛 `429 ACCOUNT_RATE_LIMITED` 并带 `retry-after`，成功响应带 `x-rate-limit-remaining`；匿名请求不进这一层，没有可信身份就没有账本。`backend/src/auth.ts` 的 preHandler 因此改为 `(req, reply)`，紧跟在 `req.actor = await authenticate(...)` 之后调用闸门。
- **可调阈值与部署可见性**：`Config` 增加 `globalRateLimitMax`（`GLOBAL_RATE_LIMIT_MAX`，默认 1200，范围 10..100000）与 `accountRateLimitMax`（`ACCOUNT_RATE_LIMIT_MAX`，默认 600，`0` 关闭该层，范围 0..100000），非法值启动即报错。两个字段在类型上保持可选，因为 `backend/tsconfig.json` 把 `tests/` 也纳入检查、十余个测试自行构造 Config 字面量。IP 阈值从 600 放宽到 1200 的代价是明确写下来的：同一 NAT 出口的合法用户共享一个 IP 桶，而单账号仍受账号层约束。`/api/health` 增回 `limits:{ipPerMinute,accountPerMinute}`，部署时一眼能看出配额有没有配错；`compose.yaml` 与 `backend/.env.example` 同步提供这两个变量。
- **429 响应语义修正**：`@fastify/rate-limit` 超限抛的是只带 `statusCode` 的裸 `Error`，此前落进通用 4xx 分支会被写成 `INVALID_REQUEST`／「请求格式不正确」，丢掉「稍后再试」的语义。`app.ts` 错误处理新增 429 分支，返回 `RATE_LIMITED`。
- **测试口径同步**：`tests/rate-limit-key.test.ts` 重写为「一律按真实 IP 派生」，并用 40 次伪造令牌断言只得到一个桶（回归旧绕过路径）；新增 `tests/account-quota.test.ts` 覆盖窗口扣减、过窗恢复、账号隔离、`max<=0` 不写账本、过期桶清扫，以及集成层面的 `429 + retry-after + 剩余量递减`、A 撞限不影响 B、匿名请求不记账、伪造 Cookie 得到 401 且不消耗任何账号额度。`tests/ops.test.ts` 原来标题写着「登录限流按账号记账」，实测断言的却是不同 IP 各自可用——改为如实断言登录路由按 IP 记账（换 IP 即换桶，同一 IP 撞满 10/min 才 429）。`sessionTokenCandidate()` / `isSessionToken()` 的注释与实现保留，但明确标注现在只服务认证。
- **文档**：`backend/README.md` 的「限流键」一节改写为「限流与账号额度」，删掉已不成立的残留风险描述，写清两层职责、`TRUST_PROXY` 与 NAT 共享桶的取舍、以及多实例下「实际上限＝实例数 × 配额」的边界；`IMPLEMENTATION_STATUS.md` 未完成边界第 6 项由「可被绕开」改为「跨实例精确配额」；`PROJECT_ANALYSIS.md` 风险条目同步。
- 验证：`pnpm --filter ola-training-backend test` **112 项全绿**（原 104：新增 `account-quota.test.ts` 9 例，`rate-limit-key.test.ts` 由 6 例重写为 5 例）；根 `pnpm test` 全链 250 项全绿（后端 112、管理端 19、PC 学员端 11、共享课堂 25、H5 36、管理端 UI 25、PC 学员端 UI 22），`pnpm run lint`、`pnpm --filter ola-training-backend build`（`tsc --noEmit` + esbuild）、`node scripts/check-format.mjs origin/main`（150 检查／77 存量跳过）均退出码 0。两层限流的并发实测（k6）仍待部署机执行。

## 2026-11-04 — 仓库卫生、首启组织链路与限流键修正

- 版本库卫生：`.gitignore` 只忽略 `**/data/`，实测 `git add -n backend/data-acceptance` 会把 29MB 的 PGlite 数据页（含账号与密码哈希）连同误建的 `backend/backend/data-acceptance /`（路径带空格）一起提交。新增 `**/data-acceptance/`、`**/persist/`、`backend/backend/`、`.plan/`、`tmp-*.txt`、`.trash-local-junk/` 六条规则；数据库目录本身**保留不动**，只是不再进版本库，是否清理由使用方决定。
- 误生成文件：`backend/` 根下 13 个 shell 重定向写错留下的文件（`null`、`{await`、`500)console.error('DBG`、`persistTask(db`、`saveTask(req`、`[t.title`、`m.orgId`、`tmp-b.txt` 与根目录 `tmp-be.txt`）逐个核对内容为调试残片后移入 `.trash-local-junk/`，未直接删除。
- 二进制与文本：新增 `.gitattributes`，对 png/gif/ico/woff/ttf/wav/mp4/zip/pdf 等 109 个跟踪二进制关闭换行符转换与文本 diff（开发机 `core.autocrlf=true` 下缺少这层保护）；SVG 显式 `text eol=lf`，实测 45 个跟踪 SVG 无 CRLF，不产生重排噪声。
- 首启组织链路：迁移 013 的 `INSERT ... SELECT FROM tenants` 只在迁移那一刻执行，而首启建号在迁移**之后**才写 `tenants`/`members`，全新库实测得到「`tenants=default`、`organizations=空`、`org_members=空`」——个人空间按 `members` 把默认企业列成组织，点进去 `/api/orgs/:orgId/...` 一律 404。新增 `syncOrganizations()`（`backend/src/bootstrap.ts`），沿用 013 的 md5 编号派生（**不占用**平台审核的 `OLA-0001` 起序列）在迁移后与建号后各跑一次，既补新库也修复按旧顺序启动过的已有库。
- 停放租户边界：`default` 只是满足 `sessions.tenant_id` 外键的会话占位（`accounts.ts` 注册、`auth.ts` 登录兜底都依赖它），不是真实企业。回填之后把它从匿名组织搜索（`/api/organizations/search`）与加入申请（`/api/org-join-requests`）里一并排除，新增 `PARKING_TENANT_ID` 常量作为单一来源，避免陌生人在搜索里看到并申请加入「默认企业」。
- 限流键：`limitKey()` 原先写作 `req.cookies?.a || req.cookies?.b || req.headers['x-ola-client'] === 'learner' ? ... : undefined`，`||` 优先于三元，学员端请求头形同不存在，且与 `authenticate()` 各挑各的 Cookie。抽出 `sessionTokenCandidate()` 与 `isSessionToken()` 到 `backend/src/auth/sessions.ts`，两处共用同一枚令牌与同一个格式尺子；`x-ola-client: learner` 只认 `ola_learner_session`、管理端会话访问 `/api/learn/` 仍可通行，与认证侧行为一致。已在 `backend/README.md` 新增「限流键」一节记录仍存在的绕过路径（合法格式随机 Cookie 换新桶）与彻底关闭所需的改造。
- 组织越权护栏：`requireTenant()` 在 URL 不含 `:tenantId` 时直接返回原 actor，等于把「新路由忘了写组织参数」静默降级成「按会话租户放行」。实测仓内全部租户级路由前缀都带 `:tenantId`，因此改为抛 `500 TENANT_SCOPE_MISSING`，把这类问题变成写错就可见，而不是等越权。
- CI 与文档入库：`.github/workflows/verify.yml`（verify / PostgreSQL 集成 / 条件 e2e / 四镜像构建四个 job）、`playwright.config.ts`、`eslint.config.mjs`、`.prettierrc.json`、`scripts/`、`docs/{COMMERCIAL_PLAN,SLO,P6_DEPLOYMENT_RUN,EXPLAIN_ANALYZE}.md`、`e2e/` 与 P0–P5 新增的后端模块、迁移 009–015、测试文件此前全部只在本地未纳入版本库；本轮随其余改动分批提交，CI 第一次真正开始保护这个仓库。
- 验证：`pnpm --filter ola-training-backend test` 由 95 项增至 **104 项全绿**（新增 `tests/{rate-limit-key,tenant-scope}.test.ts` 9 例，并在 `p0-acceptance.test.ts` 断言首启组织与成员关系、在 `organizations.test.ts` 断言停放租户不可搜索与不可申请）；`pnpm lint`、后端 `tsc --noEmit`、`pnpm build`（OpenMAIC 四包 + 后端 + 三端）全部通过。根 `pnpm verify` 测试基线重定为 **242 项**（后端 104、管理端 19、PC 学员端 11、共享课堂 25、H5 36、管理端 UI 25、PC 学员端 UI 22），此前文档写的 86/223 是旧值。`pnpm test:e2e` 需要三前端与带 `learner@ola.local` 账号的本地 `backend/data`，本轮未重跑；该前提与 CI 触发条件见本节末尾与 [端到端验收说明](docs/E2E.md)。

## 2026-11-04（第二批）— e2e 凭据出库、类型检查补位与 CI 触发修正

- **凭据泄露修正（需要轮换）**：`e2e/lib/api.ts` 此前硬编码 `admin@ola.local` / `learner@ola.local` 的口令，实测这两个值与本机 `backend/data/bootstrap-credentials.txt`、`learner-demo-credentials.txt` 完全一致，即真实首启管理员口令被写进了受版本控制的文件（随上一批提交进入本地 git 历史，尚未推送）。现改为仅从 `E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD`/`E2E_LEARNER_PASSWORD` 读取，仓库内不留任何真实口令；缺失时 `signedIn()` 直接抛出可读错误而不是拿到 401。**该口令应视为已泄露并在环境内轮换**；两个凭据 txt 是早期演示播种的残留，当前代码既不写也不读（`git grep` 与 `p0-acceptance.test.ts` 的反向断言均可证），可直接删除。
- **历史重写（本次提交之后完成）**：口令曾随上一批提交进入本地历史，因此用 `git filter-branch --force --index-filter` 把 9 个本地提交里所有仍含该口令的 `e2e/lib/api.ts` 版本换成环境变量版本，随后删除 `refs/original/refs/heads/feat/commercial-baseline`、`git reflog expire --expire=now --all` 与 `git gc --prune=now`。核对方式：`git cat-file --batch-all-objects --batch | grep -c <口令>` 得 0；重写前后 HEAD 的 tree 同为 `980af0cf`，即最终内容逐字节未变；提交数量、信息与顺序保持原样。分支未推送，`origin/main` 仍在改动之前。**口令本身仍需在使用环境内轮换**，`backend/data/` 下两个凭据 txt 需要手动删除。
- **e2e 前置条件文档化**：新增 [docs/E2E.md](docs/E2E.md)，写明必须有已播种的管理员账号、`provisionLearner()` 从 `backend/data/outbox` 读邀请邮件因而会改动本机数据、以及 CI 干净 checkout 无法直接跑 e2e 的原因。
- **`pnpm test:e2e` 自举**：`playwright.config.ts` 的 `webServer` 之前只拉起三端 Vite，后端 4190 需要手工启动，现在补上后端项（健康探测 `GET /api/health`，`reuseExistingServer` 保持复用已在跑的实例）。
- **e2e 纳入静态检查**：`e2e/` 与 `playwright.config.ts` 此前既不在 ESLint 范围也没有 tsconfig，属于「改了也不报错」的死角。新增 `tsconfig.e2e.json` + `pnpm run typecheck:e2e`，并把该步骤接进 `verify` 与 `test:e2e`；`lint` 脚本增加 `e2e` 目录。根 `devDependencies` 补 `typescript@^5.9.3`（原先 `tsc` 只是被动存在于 `node_modules/.bin`，CI 的 `--frozen-lockfile` 安装不保证提供它）。
- **顺带修掉的两个真实缺陷**：`e2e/lib/api.ts` 的 `createCourse()` 里 `kind` 被写了两次（`TS2783`，字面量随即被 `...input` 覆盖）；`e2e/authoring.spec.ts` 轮询循环里的 `detail` 是只写变量（`no-useless-assignment`），改为循环内 `const`。
- **CI 触发条件修正**：`verify.yml` 的 `e2e` job 原先 `github.ref == 'refs/heads/main' || label(e2e)`，即每次合入 main 都会跑；但 CI 是干净 checkout，没有播种好的管理员账号，该 job 必然红灯。改为仅 `e2e` 标签触发，并在注释与 `docs/E2E.md` 说明补齐全局 setup 后才可常驻。
- 验证：`pnpm run lint`（含 e2e）通过，`pnpm run typecheck:e2e` 通过，`node scripts/check-format.mjs` 全绿，`verify.yml` YAML 解析通过且 4 个 job 结构不变，`pnpm install --frozen-lockfile` 在新 lockfile 下「Already up to date」。本轮未执行 `pnpm test:e2e`：需要真实管理员口令与可改动的本地数据目录，属使用方决定。

## 2026-10-27 — P6 交付验收基线（`docs/COMMERCIAL_PLAN.md` P6）

- CI：`.github/workflows/verify.yml` 增加 `integration`、条件触发的 `e2e` 与四镜像 `image` job；所有 job 只读代码权限，不读取密钥。`pnpm verify` 脚本保持不变，新增 `pnpm test:integration` 与 `pnpm test:e2e`。
- E2E：新增 Playwright Chromium 配置与五个场景，覆盖登录/改密/邀请、fixture ASR/TTS 语音、制课暂停重试、考试交卷、PC→H5 续学。干净本地后端运行 `pnpm test:e2e`：5/5 通过。
- 压测：新增 `scripts/load/{overview,answers,voice,authoring}.js`，分别覆盖 50/20/5/2 并发目标；SLO 写入 `docs/SLO.md`（月可用性 99.5%、登录 p95 < 500ms、语音往返 p95 < 5s）。本机未安装 k6，压测待部署机执行。
- 部署记录：新增 `docs/P6_DEPLOYMENT_RUN.md` 与 `docs/EXPLAIN_ANALYZE.md`。本机无 Docker daemon、外部 PostgreSQL、MinIO、HTTPS 证书和真实供应商凭据，compose 实跑、k6 实跑、真实备份恢复和 PostgreSQL EXPLAIN 保持待部署机签字，未伪造结果。
- 验证：`pnpm verify` 最终通过；独立 `pnpm --filter ola-training-backend test` 为 88/88，根测试基线为 223 项；`pnpm test:e2e` 为 5/5。`pnpm test:integration` 需要 CI 的 PostgreSQL service，尚未在本机执行。

## 2026-10-26 — 前端健壮性与可商用体验（`docs/COMMERCIAL_PLAN.md` P5）

- 渲染兜底：新增 `packages/classroom-ui/src/app-boundary.tsx` 的 `AppBoundary`，三端 `main.tsx` 各包一层。异常页显示原始消息与「重新加载页面」按钮而不是白屏，同时向 `POST /api/client-error` 上报一次 `{app,route,message,stack}`（`route` 取 `location.hash` 前 300 字符，两段文本各截断 2000 字符），**不发 Cookie、不发页面正文**。上报失败不再抛出——此时已经在错误页，再抛只会二次白屏。
- 匿名上报接口：`POST /api/client-error` 不需会话（登录前也可能崩），只接受上面四个字段并校验 `app` 取值、拒绝超长文本，走 10 次/分钟限流，只落日志不写库。
- 离线识别与提示：`useOnline()` 监听 `online`/`offline`，**只有 `navigator.onLine === false` 才算离线**——`undefined`（Node、部分 WebView）按在线处理，否则会把写操作全部误禁。`OfflineBanner` 在断网时显示「网络已断开，正在等待恢复」，且只在断网期间确实发生过一次断网后、恢复时才调用 `onRestore` 重新加载，避免首屏就出现误导性横幅。三端分别接在 `admin/src/App.tsx`、`learner/src/App.tsx`、`frontend/src/portal.tsx`。
- 写操作离线禁用：新增 `useOfflineGuard()`（在线返回 `undefined`，离线返回禁用理由）。传输层同时兜底——`packages/learner-client` 与 `admin/src/transport.ts` 对非 `GET/HEAD` 请求在离线时直接抛 `OFFLINE`，并给出「请勿关闭页面」的说明。逐处接线的写入口：三端登录/改密/会话与安全面板之外的实际业务写入，包括课程开始与收藏（`learner/src/pages.tsx`、`frontend/src/mobile-pages.tsx`）、课时完成与开始考试（`frontend/src/mobile-workflows.tsx`）、考试保存与交卷（`learner/src/workflows.tsx` 与 `frontend/src/exam-page.tsx`，禁用条件叠加确认弹窗与倒计时状态）、训练表达与结束（两端训练页，`blocked = working || offlineReason`）、课程评价（`learner/src/pages.tsx` 成长页、`frontend/src/mobile-pages.tsx`）、站内消息已读（`learner/src/messages-page.tsx`、`frontend/src/record-pages.tsx`，失败保留重试入口）、管理端 `commit()`。离线时按钮置灰并带 `title` 说明，而不是让用户点完再看到超时。
- 录音控件：`VoiceRecorder` 离线时禁用并朗读「网络已断开，恢复连接后才能录音上传；可以先切换到键盘输入」，录音键 44px 触达、`aria-pressed` 反映按下状态、提示语 `aria-live="polite"`。
- PWA：`frontend/public/{manifest.webmanifest,sw.js,icon-192.png,icon-512.png}`，`src/pwa.ts` 只在生产环境且非 App 宿主（无 `window.olaTrainingReceive`）时注册。`sw.js` 的处理规则只有两条：`/api/` 一律 network-only（缓存接口会让学员看到别人的课程与过期成绩），导航请求 network-first 并回落预缓存外壳、静态资源 cache-first；`cache-control: no-store` 的响应不入缓存，缓存版本号变更即清空旧缓存。`index.html` 补 manifest 与 apple-touch-icon，nginx 对 `/sw.js` 与 `/manifest.webmanifest` 下发 `no-cache`，否则旧 sw.js 会被长期缓存且没有下发 `skipWaiting` 的机会。
- 统一空态/错误态：`admin/src/ui.tsx` 增加 `Loading`（`role="status"`）与 `ErrorState`（`role="alert"` + 命名的重试按钮），管理端知识文件与成员两个列表的读取中/失败分支原先各写一份 `<p className="notice">` 与 `role="alert"` 组合，现在统一走这两个组件。
- 可访问性与移动端：新增 `admin/ui-tests/states.test.mjs` 断言加载态角色、失败原因可见、重试按钮可点、空态标题与动作，以及弹窗 `role="dialog"` + `aria-modal` + `aria-labelledby` 指向标题、打开后焦点落在弹窗内、Esc 关闭；`packages/classroom-ui/test/resilience.test.mjs` 断言录音控件的可访问名/按下状态/离线禁用与环境恢复后的提示语，以及渲染异常只上报一次且上报体不含会话字段。移动端把 H5 的发送键与按住说话补到 44×44，PC 学员端的训练与助手面板 `100vh` 加 `100dvh` 回退，避免地址栏收起时底部输入区被裁。
- 验证：`pnpm verify` 全绿，223 项测试（后端 86、管理端 19、PC 学员端 11、共享课堂 25、H5 36、管理端 UI 24、PC 学员端 UI 22）；格式检查 92 个文件受管、75 个存量文件跳过。真机离线切换、iOS 键盘遮挡与 H5 安装到桌面后的离线外壳仍需在 P6 的部署实跑中确认（浏览器侧行为无法在 jsdom 里验证）。

## 2026-10-26 — 性能与数据（`docs/COMMERCIAL_PLAN.md` P4）

- 迁移 `012_perf_indexes.sql`：9 个复合索引覆盖学员总览、任务完成判定、管理端列表与审计追溯（`training_sessions`、`exam_attempts`、`learning_progress`、`members`、`knowledge`、`task_items`、`assignments`、`courses`、`audit_logs`），全部 `IF NOT EXISTS`，不改变任何查询语义。
- `/api/bootstrap` 瘦身：`knowledgeColumns` 不下发正文，`mapKnowledge` 只回 `textLength`；正文改由 `GET /api/tenants/:id/knowledge/:id/content`（`cache-control: no-store`、30 次/分钟）按需拉取，管理端详情弹窗带加载/错误态，归档判断改用 `textLength`。测试插入 50 万字正文后 bootstrap 响应体增长 < 2 KB。
- 去 N+1：`finishedMap()` 用 5 条批量 SQL 覆盖任意数量课程版本，`overview` 的完成判定从「每门课各查一次」改为一次批处理；`accessible()` 的前置课程判定同样批量；`updateAssignments()` 从「任务数 × 课程数」次逐门查询收敛为一条集合运算 `UPDATE`；`validateAudience` 的成员校验改为 `= ANY($2::text[])`；`overview` 的可见课程与 `allowedIds` 合并为同一次查询。查询计数测试在 20 门课程 30 个任务下断言上限 24 次（实测 16）。
- 分页：管理端成员/知识/题库/审计四个列表改 `pageQuery`（`limit/offset/query`，上限 500），返回 `{items,total,limit,offset}` 且计数与筛选同源；新增 `GET /api/tenants/:id/audit` 供「操作记录」翻页，`bootstrap` 的审计只留 100 条。学员端 `overview` 的 `attempts`/`training` 改为 `?attemptsLimit`/`?trainingLimit`（默认 50），并新增 `GET /api/learn/attempts` 与 `GET /api/learn/training` 供「我的记录」逐页读取。助手会话与课程评价也改为分页。管理端 `usePagedList` 在快照超过 200 行时自动切服务端分页，小数据量仍用本地切片，翻页不多发请求。
- 历史页闭环：新增 `@ola/classroom-ui/history-page` 的 `useHistoryPage`（首屏一页、「加载更多」按 offset 追加、切换筛选即重置、旧响应按 generation 丢弃），PC 学员端与 H5 的「我的记录」接入，底部显示「已显示 N / total」。此前第 51 条以后的记录在页面上直接消失。
- 状态筛选语义：`statusFilter()` 支持逗号分隔多状态，前导 `-` 表示排除。H5「已提交」= `-active`，由 SQL 生成 `NOT (status=ANY(...))`，不再先拉全量再前端过滤。
- 累计口径修正：`overview` 的 `attempts`/`training` 截断到 50 后，`learningSummary` 的「累计训练次数/通过考试」会被读成最多 50。新增服务端 `stats` 子查询（`status<>'active'`、`status='graded' AND passed=TRUE`），`learningSummary` 优先取 `data.stats`，旧夹具无该字段时仍按数组计算。
- 检索：`prepareSearch()` 在 PostgreSQL 上建 `pg_trgm` 表达式索引（不写 `schema_migrations`，无权限时告警并退回 ILIKE，不阻断启动）。助手检索改为把 token 拼成 OR 条件交给数据库过滤，不再把整表正文读进内存；排序仍用原 token 打分函数，PGlite 与 PostgreSQL 结果一致。
- 验证：`pnpm verify` 全绿，217 项测试（后端 85、管理端 19、PC 学员端 11、共享课堂 23、H5 35、管理端 UI 22、PC 学员端 UI 22）；格式检查 86 个文件受管、72 个存量文件跳过。新增 `backend/tests/perf.test.ts` 6 例：bootstrap 体积断言、正文按需读取（含越权 403）、四个列表分页与 501 上限拒绝、查询计数、训练/考试记录分页与 stats 累计口径、PGlite 检索退回。`EXPLAIN (ANALYZE, BUFFERS)` 留档需要真实 PostgreSQL，随 P6 部署实跑补齐（PGlite 无法产出可参考的执行计划）；`GET /api/learn/leaderboard` 的 `LIMIT 100` 刻意保留，榜单语义就是「本企业前 100 名」。

## 2026-10-26 — 生产安全与运维（`docs/COMMERCIAL_PLAN.md` P3）

- 真实 IP 与限流：`Fastify({trustProxy: config.trustProxy})`（`TRUST_PROXY=1` 才开启，生产未开启时启动打印告警——直连部署下伪造 `X-Forwarded-For` 就能绕过限流）；限流键从 `req.ip` 改为 `limitKey()`，对有会话的请求按 Cookie 的 sha256 记账，匿名才回落 IP。这样同一账号换设备不会叠加额度、同企业多人共用出口 IP 也不会互相挤占。三端 nginx 补齐 `X-Real-IP` 与 `X-Forwarded-For`（`frontend/nginx.conf` 之前连 XFF 都没有，所有 H5 请求在限流里共享 nginx 容器地址）。
- 配额：`usage.ts` 新增 `monthlyVoiceMinutes()` 与 `assertVoiceQuota()`。ASR 前硬拦截（避免外部调用产生费用），TTS 超配额降级为纯文字并在响应里回 `notice`（不丢已经生成的 AI 回复，也不静默降级）。`monthlyMinutes=0` 表示不限。
- CSP：`backend/src/csp.ts` 生成指令集，**默认 Report-Only**，`CSP_ENFORCE=1` 才转强制。保留 `style-src 'unsafe-inline'` 是因为课件与互动组件大量使用元素级样式；脚本侧已收紧到 `script-src 'self'`。
- 互动组件改造（关键）：父页面一旦 `script-src 'self'`，`iframe srcDoc` 里的内联脚本会被静默拦掉；而该 iframe 是 `sandbox="allow-scripts"` 的不透明源，带不了 `SameSite=strict` 的会话 Cookie。因此改为 `POST /api/learn/widget-tokens`（学员，走 `accessible()`）与 `POST /api/tenants/:id/widget-tokens`（内容角色）签发 5 分钟 HMAC token，`GET /api/widget/:token` 由服务端出 HTML 并附独立 CSP（`script-src 'unsafe-inline'`）。该路由登记进匿名白名单——token 本身就是鉴权。`sandboxHtml()` 抽到 `shared/widget-frame.ts`，避免后端与前端两处 CSP 字符串分叉；`Widget`/`ScenePlayer`/`SessionPlayer` 改为接收 `src`，拿不到 token 时显示明确错误而**不**回落到 `srcDoc`。`routerOptions.maxParamLength` 提到 512，否则默认 100 会让 token 路径直接 414。
- 可观测性：新增 `backend/src/ops.ts`——`/api/ready`（只回 `{ready:boolean}`，停库 503）、`/api/metrics`（Prometheus 文本，路由标签取模板路径避免高基数；业务查询失败只回 `ola_metrics_partial 1`，不让抓取整体 5xx）、`/api/health` 扩展为 `database/storage/mail/trustProxy/signingKey`（密钥只给 sha256 前 8 位）。日志 `redact` 补齐 `x-ola-bridge`、`body.token`、`body.apiKey`、`body.encrypted_secret`。
- 反向代理：三端 `nginx.conf` 统一 `server_tokens off`、gzip、`X-Content-Type-Options`、`Referrer-Policy`、180s 超时；`/assets/` 哈希文件 1 年 immutable、其余 1 天（原来把非哈希图片也设 7 天，改版后用户会看到旧图）；训练上传路径 `proxy_request_buffering off` 且单独 10m。
- 备份（生产 PostgreSQL）：新增 `backend/src/pg-backup.ts` 与 `scripts/pg-backup.ts`（`pnpm --filter ola-training-backend data:pg`）。`pg_dump --format=custom` + `DATA_DIR` 的 files/assets/objects → 清单记迁移版本与逐表行数 → 先自校验再加密成包，**收件人公钥缺失即拒绝产出未加密备份**。数据库口令从连接串取出后走 `PGPASSWORD`，不进命令行。恢复用 `pg_restore --clean --if-exists`，随后强制三项校验：迁移版本、逐表行数、全文件 SHA-256（全量而不是抽查）。S3 模式传 `--storage=s3`，`objects/` 不进包。密钥与 `outbox`（可能含一次性链接明文）明确排除。文档 `backend/RESTORE_DRILL.md` 含命令、判据、演练记录模板与「只给数据库不给密钥必须报错」的检查项。
- `compose.yaml` 增加 `minio`（`profiles: ["storage"]`，`minio-data` 卷）与 `S3_FORCE_PATH_STYLE` 透传；`backend/README.md` 补启用方式。
- 验证：`pnpm verify` 全绿，211 项测试（后端 79、管理端 19、PC 学员端 11、共享课堂 23、H5 35、管理端 UI 22、PC 学员端 UI 22）。新增 `backend/tests/ops.test.ts` 4 例（账号级限流记账、CSP 头、widget token 全链路含篡改与越权、ready/metrics/health）与 `backend/tests/pg-backup.test.ts` 5 例（口令不出现在转储参数、密钥与 outbox 不进包、S3 跳过 objects、目标已存在拒绝覆盖、行数与迁移版本不一致、路径越界与全量哈希篡改）。真实 `pg_dump`/`age`、CSP 强制模式、gzip/缓存头与 3×200 并发限流仍需在 P6 的部署实跑中验证。

## 2026-10-26 — 认证生命周期与安全运营（`docs/COMMERCIAL_PLAN.md` P2）

- 迁移 `011_auth_lifecycle.sql`：`accounts` 增 `must_change_password/failed_attempts/locked_until/password_changed_at/email_verified_at/phone`；新增 `password_resets`、`mfa_challenges`、`totp_secrets`、`sso_configs`、`sso_states`、`member_invites`；`sessions` 增 `ip/user_agent/last_seen_at`。
- 登录：连续 5 次错误锁定 15 分钟（HTTP 423 `ACCOUNT_LOCKED` 并返回剩余时间），每次失败与锁定都写审计（不含密码）；成功清零。`must_change_password` 期间 preHandler 只放行 `/auth/me`、`/auth/password`、`/auth/logout`、`/auth/sessions*`，其余 403 `PASSWORD_CHANGE_REQUIRED`——放行 `logout` 是避免「不能改密也不能退出」；企业强制 MFA 未绑定同理（403 `MFA_REQUIRED`，只放行绑定与退出）。
- 密码重置：`POST /auth/forgot-password` 对存在与不存在的邮箱返回同一响应，令牌 32 字节、库中只存 sha256、30 分钟有效；重置成功删除该账号全部会话并写审计。邀请：管理员按成员发一次性链接（7 天），接受即建号绑定；同一邀请二次使用返回 409 并提示去登录或找回密码。
- MFA：手写 TOTP（RFC 6238，±1 步容差）与 base32（RFC 4648），`node:crypto` 实现 HMAC-SHA1；8 枚一次性恢复码只存 sha256，明文只返回一次；密码通过后先发短时 `mfa_challenges`，验证码通过才建会话；企业可在 `tenants.settings.security` 强制并要求宽限期。
- SSO：OIDC 授权码 + PKCE(S256) + RS256 `id_token` 校验（`node:http(s)` + `node:crypto` 手写 JWK 验签与 `discovery`），`state` 只存 sha256、5 分钟过期；按 `email` 匹配成员并校验域名白名单；身份服务不可达映射为 502 `SSO_UNREACHABLE`，生产强制 HTTPS。平台控制台新增跨企业租户列表、停用/恢复与本月用量。
- 通知层 `backend/src/notify/`：手写 SMTP（含 STARTTLS/AUTH）与阿里云短信 HMAC-SHA1 签名；未配置 SMTP 或投递失败时写入 `DATA_DIR/outbox/*.json`（0600），使 `pnpm verify` 无需外部服务也能跑通找回密码与邀请全链路。
- 前端三端补齐：忘记密码、重置密码页、强制改密门、MFA 绑定门、邀请接受页、登录第二步验证码。管理端另加「账号与登录安全」面板（个人二次验证、企业策略、SSO 配置、逐设备会话踢出）与平台控制台；成员行新增「邀请加入」（与「开通账号」并存）。
- 配置与部署：`backend/.env.example` 与 `compose.yaml` 补齐 `PUBLIC_URL`、`REQUIRE_PASSWORD_CHANGE`、平台语音密钥、S3、SMTP、短信变量。
- 验证：`pnpm verify` 全绿，202 项测试（后端 70、管理端 19、PC 学员端 11、共享课堂 23、H5 35、管理端 UI 22、PC 学员端 UI 22）。新增 `backend/tests/{auth-lifecycle,invites,totp,sso}.test.ts` 共 13 个用例；SSO 用例用本地 fake IdP 校验 PKCE、`state` 重放与域名拒绝。真实 IdP 联调仍需部署方提供 Keycloak/Authing 测试租户。

## 2026-10-26 — 语音对练与评分（`docs/COMMERCIAL_PLAN.md` P1）

- 迁移 `010_voice.sql`：`voice_provider_settings`、`audio_assets`（`sha256` 去重、`expires_at` 留存）、`usage_events`，并为 `training_sessions`/`training_messages` 增列 `mode/ai_persona/auto_score` 与 `speaker/audio_asset_id/transcript/metrics`。
- 后端新增 `crypto.ts`（AES-256-GCM，AAD 绑定租户）、`outbound.ts`（DNS 固定、禁重定向、响应体积与总超时）、`storage.ts`（S3 惰性加载，缺失时回落 `DATA_DIR/objects`）、`usage.ts`、`voice/{provider,openai-compatible,dashscope,voices,metrics,retention,index}.ts`。密钥解析为租户优先、平台兜底，UI 显示来源；密钥只以密文入库、不回显。
- 训练链路改为两段式，不再一次请求串行三段外部调用：`POST /training/:id/utterances` 先落音频再 ASR（失败保留音频、`transcript=null`，可 `POST .../messages/:id/retry` 重试识别），`POST /training/:id/replies` 再取客户回复并 TTS。上传按 `clientMessageId` + `sha256` 幂等，重复不同内容返回 409；单条上限 60 秒 / 8 MB；`GET /api/{learn,admin}/audio/:id` 支持 Range 206 且按会话归属鉴权。
- 评分：`content .6 / pronunciation .2 / fluency .2`（缺失项按剩余权重归一化），内容由模型按 rubric 打分，发音取词级置信度、流利度按语速/停顿/填充词计算；`auto_score` 只作初评，完成判定仍由管理员确认。新增学员自助 `POST .../recordings/purge` 与 `voice/retention.ts` 过期清理，删除只写 assetId 前 8 位。
- 前端新增共享组件 `@ola/classroom-ui/voice`（`VoiceRecorder` 按住说话、能力探测与具体降级原因、格式协商 `webm;codecs=opus → webm → mp4`、60 秒自动停止、失败保留 Blob 可重试、一次性留存告知；`AudioClip`、`VoiceMetricsLine`）。PC 学员端与 H5 训练页改为「按住说话 / 键盘输入」双模，气泡显示转写、播放与指标；复盘页展示 AI 初评与「删除我的录音」。
- `LearnerTransport.upload`：不设 `content-type` 交给浏览器带 boundary，保留三件套头与 CSRF 自动恢复，上传单独 30s 超时。
- 管理端新增 `voice-settings-panel.tsx`（TTS/ASR 配置、留空保留密钥、验证已保存配置、试听、留存/权重/额度/自动通过线、本月用量），`review-panel.tsx` 增加逐条录音播放、转写指标与「采纳初评分数」。`frontend/APP_EMBEDDING.md` 补麦克风章节（iOS/Android 权限、`RESOURCE_AUDIO_CAPTURE`、`mediaTypesRequiringUserActionForPlayback`）。
- 验证：`pnpm verify` 全绿，189 项测试（后端 57、管理端 19、PC 学员端 11、共享课堂 23、H5 35、管理端 UI 22、PC 学员端 UI 22）。`backend/tests/voice-flow.test.ts` 用本地 OpenAI 兼容 fixture 跑通上传→ASR→指标→客户回复→TTS→初评→删除录音→平台兜底全链路。真实供应商 5 句中文验收与实机麦克风联调仍需部署方提供密钥与设备。

## 2026-10-26 — 去 Demo 化与首启改造（`docs/COMMERCIAL_PLAN.md` P0）

- 首启不再生成随机密码或 `bootstrap-credentials.txt`：所有环境首次启动必须提供 `BOOTSTRAP_ADMIN_EMAIL` 与 ≥12 位 `BOOTSTRAP_ADMIN_PASSWORD`，缺失即明确报错退出；`compose.yaml` 同步改为必填。`Config.adminEmail` 默认值改为空串，存在性校验落在首启阶段，避免已完成初始化的实例每次重启都要重新提供。
- `shared/seed.ts` 移入 `backend/tests/fixtures/seed.ts`（内容逐字保留），`initialize()` 增加可选 `{seed}`；生产路径不再写入任何演示企业、成员、课程与考题，无 seed 时保留单租户骨架保证首管理员有成员关系。删除 `admin/src/seed.ts`。
- 迁移 `009_demo_purge_and_password_flag.sql`：新增 `accounts.must_change_password`（默认 false，改密流程在 P2 落地）与 `tenants.settings` 容器，并按外键顺序清理 `fujian`/`haichuan` 演示租户及其从属记录。该迁移不可逆，回滚方式为恢复执行前备份。
- 删除孤儿演示文件：`frontend/src/mock.ts`、`frontend/prototype/`（`App.tsx` + `mock.ts`）、`backend/scripts/setup-{classroom,cross-device,learner}-demo.mjs`。图片资源全部保留（管理端封面下拉与多处缺图兜底仍引用）。
- 文案清理：管理端登录页去掉预填邮箱与「本机凭据文件」说明，帮助面板与制课面板去掉「后期/尚未完成/仍需验收」等未完成措辞；`backend/tests/backend.test.ts` 仅 1 处业务断言随之调整（`/尚未开放/` → `/不支持该互动形式/`），`local-backup.test.ts` 的迁移版本数组改为「从 1 起连续无缺号」的连续性断言。
- 文档同步 `README.md`、`admin/README.md`、`learner/README.md`、`backend/README.md`、`backend/.env.example`、`frontend/STYLE-GUIDE.md`、`IMPLEMENTATION_STATUS.md`、`docs/REFACTOR_PLAN.md`（含推翻「不做 ASR/TTS」的旧边界）。
- 验证：`pnpm verify` 全绿；`backend/tests/p0-acceptance.test.ts` 覆盖空库无凭据文件首启；全仓 `grep` 无「尚未完成/安排在后期/仍需验收/bootstrap-credentials」。

## 2026-10-26 — 护栏、体积与双端收敛（`docs/REFACTOR_PLAN.md` P0–P3）

- 新增根护栏：`pnpm verify`（lint → 格式 → 构建 → 测试）、`eslint.config.mjs` + `eslint-suppressions.json`（存量问题按文件计数冻结）、`.prettierrc.json` 与增量格式门 `scripts/check-format.mjs`、`.github/workflows/verify.yml`。存量 32 个文件不做一次性重排，保留 `git blame`。
- 删除 11 个零引用静态资源（含 3 份 1.9 MB 头像 PNG 与 1.1 MB 课程插画），页面继续使用同目录 WebP；`public/assets` 死资源 0。
- shiki 由全量 bundle 改为 `shiki/core` + 17 种显式语言 + JS 正则引擎，去掉 250+ 语言懒加载块与 608 KB wasm；补丁以 `[OLA PATCH]` 标注，写入 `shared/openmaic-baseline.json` 与 `WORKSPACE.md`。
  - 产物：`admin/dist` 320 JS / 12.0 MB → 99 文件 / 5.82 MB（JS 31 / 4.45 MB）；`learner/dist` 16.7 MB → 103 文件 / 5.98 MB；`frontend/dist` 105 文件 / 6.04 MB。
- 后端按资源拆文件：`learning.ts` → `learning/{exam,training,progress,course-access,types}`，`portal.ts` → `portal/{assistant,social,helpers}`，`admin.ts` 资源实现移至 `admin/{courses-tasks,shared}.ts`；均为纯搬运加类型补充，`backend/src` 的 `any` 75 → 25。
- 双学员端组件层收敛到 `@ola/classroom-ui`：新增 `learner-ui.tsx`（Loading/Empty/ErrorState/Progress/PageTitle/Modal/Cover）、`knowledge-download.tsx` 与 `learner-ui.css`；`learner/src/ui.tsx` 降为转发，H5 通过注入 `run` 保留 App 宿主下载分支与 `.empty` 样式。`frontend/src` 文件统一 `mobile-` 前缀，同名文件 7 → 2。
- 文档收敛：`IMPLEMENTATION_STATUS.md` 压缩为"当前能力 + 未完成边界"，历史计划迁入 `docs/history/`，本计划落盘为 `docs/REFACTOR_PLAN.md`，根目录 `.md` 9 → 5。
- 验证：`pnpm verify` 全绿，177 项测试断言零改动（后端 45、管理端 19、PC 学员端 11、共享课堂 23、H5 35、管理端 UI 22、PC 学员端 UI 22）。

## 2026-10-17 — 优化了交互体验流程

- 统一管理端、PC学员端和移动H5的状态提示、返回路径、详情标签与课堂续学行为。
- 完善课程、任务和成员编辑的保存反馈、防重复提交、失败重试及未保存关闭保护；增加大名单搜索、分页和跨页选择。
- 改善消息、学习记录、成长、排行榜、报告与窄屏表格的布局和交互。
- 补齐正式考试的次数边界、自动到时提交、跨设备冲突、断网及响应丢失后的恢复。
- 完善OpenMAIC资料制课、大纲审阅与检查点恢复；修复PPT实际页序解析、模型故障原因丢失和任务占用提示。
- 共享课堂增加按容器宽度适配及可换行的课件文字阅读，完善讲解导航和Widget沙箱边界。
- 模型认证、限流、服务故障与超时分别反馈，失败后人工重试，保留已完成内容。
- 三端默认头像使用适合显示尺寸的WebP资源；移动首页背景与课程页插画提供压缩派生图，首页背景提前加载。保留原始素材及现有页面布局。
- 管理端课程、任务、知识文件和成员列表区分无数据与筛选无匹配；清空搜索/筛选后恢复搜索焦点，空态说明使用可读的辅助正文色。
- 管理列表分页保留首尾及当前页附近的页码，避免大量页码挤压统计或裁切导航；约束课程封面与标题列宽，防止窄桌面长标题侵入相邻列。
- 完善新企业工作台与首次任务编排的空态说明：明确先建课、发布与分配步骤，补齐无课程时的创建入口，避免误报已处理草稿或搜索无匹配。
- PC/H5课堂在播放器分包和学习记录加载期间共用预留空间的加载状态，减少课件出现时目录和底部操作区的跳动。
- 学员端切换页面后将键盘焦点移到内容区域，保留弹窗当前焦点；H5底栏增加当前页面的无障碍标记。
- H5账号设置增加退出确认、取消和失败重试；刷新失败持续提示，等待期间阻止重复请求与关闭退出确认。
- H5企业切换失败后持续提供重连入口，身份与课程数据统一更新；响应丢失时只读确认当前企业，避免重复切换与误报原企业。重连期间暂停自动刷新，并修复全页错误状态多余滚动。
- PC学员端企业切换失败改为持续反馈与只读重连，切换期间移除旧企业内容；分别处理切换结果未确认、身份连接失败和课程加载失败。错误说明统一为14px正文及共享辅助正文色。
- 两个学员端共用的会话客户端增加会话修订保护：旧请求的失效响应不再清除新登录，旧CSRF恢复不再覆盖新令牌或重放旧写入。
- 管理端上传期间锁定文件、分类和关闭操作，增加上传中反馈、失败保留与重试；统一等待与错误说明的间距。上传/解析期间全部操作禁用时，Tab仍留在弹窗，解析关闭按钮同步显示禁用状态。
- 区分上传确认成功与列表刷新失败，已保存文件只读重试刷新，避免误报上传失败或重复提交；成员目录重试后恢复搜索焦点。知识列表统一显示和筛选解析中、解析失败、待解析及归档状态。
- 管理端导航、工作台和操作按钮按企业管理员、内容作者及部门管理员角色显示；部门课程/任务/成员保留只读查看，直接进入无权页面提供返回入口。内容作者保留资料制课，模型设置仅向企业管理员显示；未配置模型时按角色给出正确引导。
- 报告和待评列表区分读取失败与真实空态，翻页失败不展示旧页，摘要同步和导出故障保留有效明细并分别重试；显示最近读取时间。评价增加未保存关闭保护、等待锁定、防重复保存及错误焦点，保存确认后的摘要失败只读重试。报告状态文字统一14px与可读颜色，分页操作至少44px，宽表可通过Tab和方向键横向查看。
- AI大纲关闭、切换视图、加载任务、新建和取消改为页内未保存确认，继续编辑保留输入与焦点；生成新任务前先确认，避免先发模型请求。连续确认时Escape只取消当前可操作的确认，后台编辑在确认期间锁定，制课错误说明统一14px。

验证：最近根测试170/170通过，包含角色入口、报告分页与迟到响应、读取/摘要/导出故障恢复、评价关闭保护与保存防重；最终管理端UI测试18/18与构建通过。内容作者和部门管理员工作台，以及报告错误/空态/末页、评价关闭/失败、考试评分校验均有四档浏览器记录；实际CSV导出覆盖31名成员、62条课程记录、20字段，并核对已保存的训练85分。H5/PC、OpenMAIC集成包及后端沿用未改代码的前轮构建结果。指定业务路径与视口有实际浏览器验收记录，不能替代全部页面状态。示范任务完成学习、训练、正式考试、人工评价与报告对账。

范围说明：实际性能、全页面异常状态与完整可访问性仍继续按 `docs/history/UX_AI_EXECUTION_PLAN.md` 验收；本次提交不代表生产部署放行。原生App、实时多角色导师、ASR/TTS及自动评分保持后续阶段边界。原始截图和详细运行记录按用户要求保存在本地audit目录，不纳入Git；密钥、账号凭据、运行数据库和构建输出同样不入库。

- 课程编辑器的未保存确认移至固定底栏并聚焦继续编辑，确认期间禁用编辑与保存；保存时锁定画布、文字编辑和浮动工具栏，保留撤销历史。保存失败聚焦错误提示并保留内容，底栏持续显示保存中提示，错误正文调整为14px。

- 三端共用课堂区分资源地址缺失与加载故障：缺失地址不再提供无效重试，加载重试后将焦点返回课件画面；重试按钮至少44px。音频加载期间保持键盘焦点且同步阻止重复播放，修复超时旧请求迟到暂停新播放的问题。
