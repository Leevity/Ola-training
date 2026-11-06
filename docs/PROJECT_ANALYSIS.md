# ola-training 项目分析（2026-11-04 实测版）

分析方式：除阅读仓库文档外，本文的测试数、文件规模、重复代码与缺陷结论来自本机实际执行（`pnpm test`、各 workspace 测试、`pnpm lint`、`pnpm build`、`node scripts/check-format.mjs`、`git ls-files`、SQL 夹具启动后端）。文中「已完成」指代码存在且经上述实测，不等于对真实云模型、真实 App 宿主或生产环境的验收签字。

## 1. 交付形态

仓库是一个 pnpm workspace 单仓多端产品，不是纯后端库：

```text
ola-training/
├─ admin/                  PC 企业管理端（4180）
├─ learner/                PC 学员端（4181）
├─ frontend/               移动 H5 / PWA / App WebView（4173）
├─ backend/                Fastify 业务 API、认证、迁移（4190）
├─ shared/                 跨端领域类型、设计令牌与安全契约
├─ packages/
│  ├─ classroom-ui/        AI 课堂编辑器与播放器共享 UI
│  └─ learner-client/      学员端共享请求/业务客户端
├─ OpenMAIC/               内置的 AI 课件引擎（第三方快照，占仓库绝大多数文件）
├─ e2e/                    Playwright 端到端场景
├─ scripts/                格式化门禁、集成与负载脚本
├─ docs/                   商业化计划、部署与验收文档
├─ .github/workflows/      CI 验证流水线（verify.yml）
└─ compose.yaml            PostgreSQL + 后端 + 三端 + 可选 MinIO 编排
```

版本控制现状需要单独说明：`git ls-files` 在 `HEAD` 上共 4008 个受控文件 / 123MB，其中 3586 个（文件数 89.5%、体积 95.8%）位于 `OpenMAIC/`。该目录是整体拷入的上游快照（工作副本 132MB，另有磁盘上 166MB 的 `OpenMAIC/.git` 上游历史，根仓库 `.git` 才 98MB），单是 `OpenMAIC/assets/` 的 24 个演示媒体就 82MB，占全仓库受控内容的三分之二。我们对快照的 29 项改动（文本 13、只改权限位 2、二进制替换 13、新增 1）现在逐文件登记在 `vendor/openmaic/manifest.json` 与 `vendor/openmaic/patches/ola-local.patch`，由 `pnpm run openmaic:check` 核对并拦住体积增长；把它移出仓库的前提与三条路线见 [vendor/openmaic/README.md](../vendor/openmaic/README.md)。这使 diff、克隆与 CI 缓存成本主要由一个外部项目决定。

## 2. 功能目录

### 管理端（`admin/`）

工作台摘要与待办；学/训/考课程草稿、编辑、预览、发布为冻结版本、归档与恢复；题库编辑与发布校验；组合课程任务按成员或部门分配、日期与顺序设置、发布快照、复制与归档；知识文件上传、正文解析、分类、可见范围与归档；企业/部门/成员管理、账号开通、角色与状态、企业切换、邀请与入组审批；数据报告、审计、CSV 导出、平台控制台、会话与安全配置；企业模型与语音供应商配置校验、AI 制课大纲审阅与任务控制、课堂内容编辑。

### PC 学员端（`learner/`）

首页、课程中心、全局搜索、我的任务与顺序解锁；学习目录、文档/视频/AI 课堂、课时进度、收藏与评价；训练对话/跟读/表达与复盘，配置语音供应商后可走录音→识别→客户回复→合成链路；考试答题、自动保存、服务端计时与评分、成绩与打印（主观题由管理员阅卷）；成长记录、企业/部门排行、站内通知、账户与企业切换；ola 助手在授权范围内检索课程与知识原文并保存会话。

### 移动 H5 / PWA（`frontend/`）

学员核心流程的移动适配（任务、课程、学习、训练、考试、进度、消息、助手）；PWA 外壳与离线提示，API 不纳入离线缓存、离线时禁用写入；App WebView bridge v1 协议已实现，真实宿主登录/返回/下载/断网恢复未联调。

### 业务后端（`backend/`）

15 个迁移、53 张表；`pg`（设置 `DATABASE_URL`）与磁盘 PGlite 双数据层；`store.ts` 的 `mutate()` 在同一事务内做乐观版本校验与审计写入；`paged()` 统一 limit/offset 且上限 500。认证链路是单一全局 `preHandler`（会话 → 上下文一致性 → CSRF → 改密/MFA 闸门）加逐路由内联守卫（`requireStaff`/`requireContent`/`requireAdmin`/`requireTenant`/`requireOrg`）。对外 HTTP 收敛在 `outbound.ts`（DNS 固定、生产要求公网 IP、仅 POST、响应尺寸上限），AI 与语音均走该入口；`integration.ts` 的 OpenMAIC 桥是刻意例外（`redirect: 'error'`、20s 超时、10MB 上限）。限流分两层：全局纯 IP 桶（`limitKey()`，默认 1200/分钟）与 `authenticate()` 之后按已验证账号记账的额度（`account-quota.ts`，默认 600/分钟，超限 429），另有逐路由更严限制（登录 10/分钟、注册 5/小时、组织搜索 30/分钟、客户端错误上报 10/分钟）。知识文件单文件 10MB，TXT/Markdown/PDF 文本层/DOCX/PPTX 可解析，扫描件 OCR 与向量检索未接入。

### OpenMAIC 与共享包

`OpenMAIC/` 提供本地 AI 课件 DSL、生成、渲染、编辑能力；宿主端集成编辑器、课堂播放器、发布快照及课堂运行记录。消费面实测很窄：`pnpm-workspace.yaml` 声明 5 个包，宿主 `package.json` 只声明 4 个（`dsl`/`generation`/`renderer`/`editor`），`storage` 挂着但零引用；包间依赖是 `generation→dsl`、`renderer→dsl`、`editor→dsl+renderer`。所有引用都是裸包名，路径由 workspace 解析，因此「换来源」不需要改任何 import。`packages/classroom-ui/` 统一课堂 UI，`packages/learner-client/` 复用学员 API 客户端；`shared/` 放置跨端领域类型与设计令牌。

## 3. 实测基线

| 范围                                                   | 结果                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend` node:test                                    | 145 通过 / 0 失败                                                                                                                                                                                                                                             |
| `admin` 19、`learner` 11、`frontend` 36                | 共 66 通过                                                                                                                                                                                                                                                    |
| `packages/classroom-ui` 51、admin-ui 25、learner-ui 26 | 共 102 通过（jsdom + React.act）                                                                                                                                                                                                                              |
| 全部单元/集成测试                                      | 313 通过 / 0 失败                                                                                                                                                                                                                                             |
| `pnpm lint`                                            | 无告警                                                                                                                                                                                                                                                        |
| `pnpm run any-budget:check`                            | 通过：`backend/src` 剥注释后剩 1 处 `any`（`db.ts` 的 `Row`）；同口径 `origin/main` 81 处 / 16 文件 → HEAD 60 处 / 25 文件                                                                                                                                    |
| `pnpm run file-size:check`                             | 通过：`backend/src` 83 个源码文件 / 560,816 B，超 15 KB 的 8 个全部登记在 `backend/src/file-budget.json`（本批把 `auth.ts` 的登记值从 19,078 收紧到 19,009）；同口径 `HEAD` 10 个（`learning/training.ts` 36,320 B、`admin.ts` 23,254 B）、`origin/main` 4 个 |
| `pnpm run design-tokens:check`                         | 通过：22 枚颜色令牌 + 7 枚尺寸令牌，可接入项零残留，颜色长尾 479 处、尺寸长尾 618 处均未增长                                                                                                                                                                  |
| `pnpm run design-tokens:sizes`                         | 数据包：字号 851 处/32 值、圆角 318 处/22 值、点按区 201 处/83 值、间距 1869 处/73 值；棘轮只盯字号与圆角两组的尺度外部分                                                                                                                                     |
| `pnpm build`（含后端 `tsc --noEmit`）                  | 退出码 0                                                                                                                                                                                                                                                      |
| 文档尺寸（UTF-8 + LF 归一）                            | `IMPLEMENTATION_STATUS.md` **7,994 B**（`origin/main` 42,296 → 上一批 19,650）；`CHANGELOG.md` 110,207、`docs/COMMERCIAL_PLAN.md` 139,840 B——后两份只增不减，`file-size:check` 的口径目前不含 `.md`                                                           |
| `pnpm test:e2e`                                        | 本轮未运行（会写入本机 `backend/data`，且需三端常驻）                                                                                                                                                                                                         |

## 4. 核心业务流程

平台或企业管理员建组织与成员并开通账号 → 内容管理员上传知识或创建学/训/考课程并发布为冻结版本 → 管理员以课程版本与目标成员为基础创建并发布任务，顺序任务按阶段解锁 → 学员在 PC 或 H5 完成学习、训练、考试，进度与答案由服务端保存 → 管理员查看报告与审计、导出明细、对训练与主观题做人工复核。

组织接口仍是两条并行轨道：新的 `/api/orgs/:orgId`（注册→申请入组→审批→邀请→一账号多组织）与历史 `/api/tenants/:tenantId`（管理端与学员端的大部分数据接口）。`default` 租户是会话停车位（`PARKING_TENANT_ID`），个人账号可登录但不能被搜索或申请加入。**「谁属于哪个组织、以什么角色」现在只有一份答案**：`backend/src/orgs.ts` 的 `membershipsOf()`（`org_members` 优先，回填缺失时按 `members` 兜底）同时供 `/api/auth/me` 的可切换列表、`switch-tenant`、`requireTenant`/`requireOrg` 与 `orgFromRequest()` 使用，组织状态非 `active` 一律不算可用；写侧由 `admin/members.ts` 的 `saveMember()` 与 `org.ts` 的成员接口互相同步两张表。尚未收口的是命名与措辞：`/api/tenants/:tenantId` 的 URL 与请求体字段仍叫 tenant，三端界面对用户仍称「企业」，改成「组织」需要产品确认后再做一次跨端改名。

## 5. 本轮修好的问题

- 首启组织链路缺失。迁移 013 的组织回填在新管理员播种之前执行，实测全新数据库会得到 `tenants=[default]` 而 `organizations=[]`、`org_members=[]`，导致 `/api/orgs/:orgId` 一律 404。`backend/src/bootstrap.ts` 新增幂等 `syncOrganizations()`，在搜索索引准备后与首启播种事务末尾各调用一次；组织编码沿用 013 的 md5 派生，不占用 OLA- 序号。
- 限流拆成两层。第一版把 `limitKey()` 与 `authenticate()` 的 Cookie 选取对齐（抽出 `sessionTokenCandidate()` / `isSessionToken()`），但那只解决「两处口径不一致」，没解决 `onRequest` 阶段无法验证令牌有效性的问题——自备一枚合法格式随机 Cookie 就能换一个新桶。现在 `limit-key.ts` 只返回 `i:<req.ip>`，按身份记账改到 `authenticate()` 之后的 `account-quota.ts`，用已验证的 `req.actor.accountId` 作键，超限 429 `ACCOUNT_RATE_LIMITED` 带 `retry-after`；`/api/health` 回显两层配额，`GLOBAL_RATE_LIMIT_MAX`/`ACCOUNT_RATE_LIMIT_MAX` 可调并写入 `compose.yaml` 与 `backend/.env.example`。同时修掉 `@fastify/rate-limit` 裸 `Error` 被通用分支写成「请求格式不正确」的语义丢失，并新增 `tests/account-quota.test.ts`（9 例）。
- 组织参数缺失时静默降级。`requireTenant()` 在路由未绑定 `:tenantId` 时原先不校验范围，现改为显式 500 `TENANT_SCOPE_MISSING`（已核对仓库内租户路由均带该参数）。
- 停车租户可被搜索与申请。`/api/org-join-requests` 与匿名组织搜索现在排除 `PARKING_TENANT_ID`。
- 仓库卫生。29MB 的 PGlite 数据目录（含路径尾空格的 `backend/backend/data-acceptance `）此前不在忽略范围，`backend/` 根目录有 13 个 shell 误写产生的垃圾文件。现已加入 `.gitignore`（`**/data-acceptance/`、`**/persist/`、`backend/backend/`、`.plan/`、`tmp-*.txt`、`.trash-local-junk/`），垃圾文件移入 `.trash-local-junk/` 而非删除，未跟踪文件从 108 降到 94。
- 新增 `.gitattributes`，为 109 个受控二进制显式标注 `binary`，`*.svg text eol=lf`（实测 45 个受控 SVG 无 CRLF）。
- 文档口径对齐实测数字，并新增 `rate-limit-key.test.ts`（重写后 5 例）与 `tenant-scope.test.ts`（3 例），扩充 `p0-acceptance.test.ts` 与 `organizations.test.ts`。
- e2e 凭据出库：`e2e/lib/api.ts` 原先硬编码的 `admin@ola.local` 口令与本机 `backend/data/bootstrap-credentials.txt` 完全一致，等于把真实首启管理员口令写进受版本控制的文件；现改为只从 `E2E_ADMIN_PASSWORD` 等环境变量读取，缺失时 `signedIn()` 明确报错。同时把 `e2e/` 纳入 ESLint 与新增的 `tsconfig.e2e.json` 类型检查（顺带暴露并修掉 `createCourse()` 的重复 `kind` 赋值与 `authoring.spec.ts` 的只写变量），给 `playwright.config.ts` 补上后端 `webServer`，并把 CI 的 `e2e` job 改为仅标签触发——干净 checkout 没有播种账号，原配置在 main 上必然红灯。运行前提见 `docs/E2E.md`。
- 三端登录闸门收敛为单一实现。`auth-gates.tsx` 此前有三份（admin 453、learner 465、frontend 420 行，合计 1338 行），规则与文案各抄一遍且已分化：只有管理端拦得住重复提交，同一句「两次输入的新密码不一致」有三份措辞，邀请核对把请求写在 `useState(() => …)` 的渲染初值里（StrictMode 下同一枚令牌请求两遍、卸载后仍会写状态）。现在与视图无关的部分全部下沉到 `shared/auth-gates.ts`（一次性链接解析、口令长度与输入框属性、校验判定、全部可见文案）和 `@ola/classroom-ui/auth-form`（`useAuthSubmit` / `useLoadInfo` / `useCopy`），三端只保留各自的外壳与类名，分别降到 297／341／288 行；H5 与 PC 学员端因此同时拿到了重复提交保护、`autoComplete` 与长度约束、验证器密钥复制和 `otpauth` 链接。新增 `packages/classroom-ui/test/auth-gates.test.mjs`（10 例）既测契约与钩子行为，也反向扫描三份源码，禁止再出现第二份令牌正则、硬编码口令长度、复制的文案或塞进渲染初值的请求。
- 组织归属口径收口为一份成员关系。`/api/auth/me` 的 `tenants` 原先只 `JOIN members`，`switch-tenant` 另写一条 `org_members UNION members` 且不看组织状态，`requireTenant` 又只看会话快照——同一账号会拿到「列表里没有却能切进去」「组织已停用还能切过去」这类自相矛盾的会话。现在三者统一走 `membershipsOf()`，可切换列表额外排除状态非 `active` 的组织；同时删掉 `switch-tenant` 里 `liveSession === false` 的硬拦：申请刚通过的创建者会话还停在停放租户，成员关系已成立却被拒绝切换，除了退出重登没有第二条路。写侧补齐 `admin.ts` 的 `saveMember()`，停用或降级老表成员时在同一事务同步 `org_members` 的角色与状态，两张表不再互为盲区。三端「没有可用组织」不再有第三种答案：新增 `shared/org-access.ts`（`canEnterWorkspace` + 未入组／组织不可用两套文案），PC 学员端与 H5 用 `NoOrganization`／`MobileNoOrganization` 空态取代空白的企业切换器，并且不再请求注定为空的 `overview`。护栏见 `learner/ui-tests/no-organization.test.mjs`（4 例，含反向扫描端上不得再抄文案、`tenants` 缺字段时不崩）与 `backend/tests/organizations.test.ts` 新增段落。

- CSP 第一次真正下发到页面，并把「能不能转强制」变成可查的指标。此前 `backend/src/csp.ts` 那份指令表只随 helmet 落在 `/api/*` 的 JSON 响应上，三端 `index.html` 由 nginx 直出、浏览器侧一条策略都没有；`CSP_ENFORCE=1` 也因此只是个名义开关。现在 `pageCspPolicy()` 成为唯一序列化出口，三份 `nginx.conf` 的文档块各带一条 `Content-Security-Policy-Report-Only`，违规发到新增的匿名上报口 `POST /api/csp-report`（`application/csp-report` 与 `application/reports+json` 两种格式都认，URL 剥 query、`/api/widget/<签名 token>` 整段脱敏、未知指令丢弃、64KB 与 60 次/分钟双上限，只落日志不入库），并按指令聚合进 `ola_csp_violations_total{directive}`。顺带修掉三个自相矛盾之处：互动组件路由原先会同时带 helmet 的全局策略和自己的策略（转强制那天组件脚本与高度上报会被页面级 `script-src 'self'` 一起拦掉，现在发送前显式摘除，且响应头与文档内 `<meta>` 由 `widgetCsp()` 一处产出）；`add_header` 的继承规则让 H5 文档页与三端长缓存块一直没拿到 nosniff／Referrer；`script-src-attr` 补成 `'none'`，事件处理器属性不再跟样式一起被放行。两处 `'unsafe-inline'`（页面样式、互动组件脚本）核对后确认为保留项，换不掉的证据与转强制的四道门槛写在风险第 5 条。
- OpenMAIC 快照的本地改动从「未提交状态」变成受控登记件。29 项改动此前只活在磁盘上那份 166MB 的 `OpenMAIC/.git` 里，新克隆没有它，除内置化的三条路线也都要先从「算得出差异」出发。现在 `scripts/openmaic-vendor.mjs` 把差异导出为 `vendor/openmaic/patches/ola-local.patch`（13 个文本改动 + 1 个新增桥接文件 + 2 处权限位）与 `vendor/openmaic/manifest.json`（四类差异逐文件的 sha256，权限位与二进制替换单列，体积棘轮），13 个替换头像与 15 处权限位因为 `git apply` 表达不了而只记哈希与来源。`pnpm run openmaic:check` 已进 `verify` 链：`OpenMAIC/.git` 在场时它比对嵌套 HEAD、脏文件计数并反向 `git apply --check`；不在场时仍然核对得动，因为比的是根仓库自己的受控 blob。顺手量出两件此前只是估计的事：宿主实际只消费 4 个包（`storage` 仅在 workspace 声明、零引用），且所有引用都是裸包名——换来源不用改 import。移出去的三条路线、命令与门槛写在 `vendor/openmaic/README.md`；历史重写按约定没有执行（`origin/main` 已含这批文件，真正瘦身要 force-push 共享分支）。
- 设计令牌的色值第一次成为单一来源，并且有了只许变短的棘轮。`shared/design-tokens.css` 一直被大量 `var()` 引用（`--brand` 162 次），同时样式里还就地写着 839 处颜色字面量、489 个不同值、396 个值只出现过一次——同一个人凭目测把同一个颜色写了四遍。`scripts/design-tokens.mjs` 把可证明的那部分收掉：266 处等值接入 + 94 处 ΔE<1（CIE76 恰不感知差内，最大 0.974）的同色二次手写合并，合计 360 处变成 `var()`；145 处 `--blue`／`--light`／`--text` 一类兼容别名引用改写为正式令牌名；令牌从 12 枚扩到 22 枚，新增值全部取自代码里已在用的像素，既有 12 枚的值一个没改。用途资格由观测决定（文色只吸收被当文色用过的令牌值，`#ffffff` 按 `--surface`／`--inverse` 分流），`mask-image` 通道、课件主题默认值、以及 14 处 `var(--ink, #172238)` 自带兜底色的声明三处豁免——最后一类差点被换成 `var(--ink, var(--ink))`，那会把「包在没有令牌的页面上」的安全网变成定时炸弹。剩下 479 处色板外字面量逐文件进 `shared/design-tokens.baseline.json`，`pnpm run design-tokens:check` 进 `verify` 链与 CI：可接入的必须已写成 `var()`、端上不得把共享令牌重写成异值、不得再引用别名、兜底色必须与令牌真值一致、长尾只许下降。护栏是 `packages/classroom-ui/test/design-tokens.test.mjs`（本批 11 例，第二轨再加 4 例后共 15 例），最硬的一条把 `git show HEAD:<file>` 重放一遍 `transformText` 并要求与当前文件**内容**一致（忽略空白、语句分号、`.5`↔`0.5` 与引号风格这四类排版差异；换令牌名、换成异值字面量、动正文都仍会失配）。ΔE≥1 的 52 组近邻色（396 处）留给设计决策，本轮只报数不动手；未做浏览器同视口像素对照。
- 设计令牌的第二轨：排版维度按「角色能不能被证明」落地，判据与颜色不同。字号与间距比颜色更失控（`font-size` 就地写 851 处摊在 32 个值上、`border-radius` 318 处/22 个值、`min-height`／`min-width` 201 处/83 个值、padding／margin／gap 1869 处全是字面量），但颜色那套「值相等就接令牌」在这里不成立：颜色的语义由属性类别说全（`background:` 要面、`color:` 要字），而 `--body` 指的是「正文这一档」这个角色，`font-size: 14px` 只说明量出来是 14px——实测 851 处里有 **497 处**撞上某枚字号令牌，按紧邻选择器认角色（词表放宽到 title／heading／label／meta／footer／hint）只对上 **45 处**，严格词表只 8 处，剩下 450+ 处要接就得由脚本替人判断语义。于是分三档：**①令牌名就是这条属性**才等值接入——只有圆角符合，54 处 `border-radius: 12px`（含多值声明里逐值替换的 8 处、`12.0px` 这类归一化等值）接进 `--radius`，零像素，该令牌原有 9 处引用现共 63 处；**②值落在尺度外**进棘轮（新增 `size` 段按「文件 × 尺度组」列，字号 354 + 圆角 264 = 618 处只许变短，加一档的出口是命名进令牌文件）；**③属性名证明不了角色**只报告——点按区那 41 处 `min-height: 44px` 不接（min-height 也可能只是板块高度），间距 1869 处既不接也不棘轮（令牌表里一枚 `--space-*` 都没有，尺度未定就冻结等于把现状当设计；尺度一旦定下来这一组会自动开始被盯）。顺手堵了本轨自己造出来的洞：`substitutePattern` 只允许「说大小」的档位名被自动接走（`--radius-sm`／`--radius-full`），STYLE-GUIDE 里那句「按钮 9 px」若被登记成 `--radius-button` 就只进尺度、不自动改写——把语料里 33 处 9px（含 badge／chip／输入框）都宣称成按钮不是收敛，是造语义。新增 `pnpm run design-tokens:sizes` 出四组的分布与「为什么动／为什么不动」，是给设计侧定尺度的数据包；`check` 的门禁从六件事变八件事（多一条尺寸令牌必须落进某个尺度组，否则写了等于没写），护栏 11 例扩到 15 例（`packages/classroom-ui` 46 → 50，全量 292 → 296），重放那条现在也覆盖尺寸（累加接入数断言 >30，并新增「把 `var(--radius)` 换回 `12px` 必须失配」的反向用例）。仍未做浏览器像素对照，且棘轮的覆盖面如实有限：它只数被跟踪属性里的 **px** 字面量，尺度内的字面量（497 处字号、41 处点按区）、`%`／`rem`／无单位的 `line-height`，以及 `width`／`height`／偏移类属性都不在它眼里。
- 互动组件签名 token 的接受面收紧到「就是签出来的那一条」。`/api/widget/:token` 的 `verify()` 原先用 `const [body, mac] = token.split('.')` 取段，多出来的一段被静默丢掉，`<有效 token>.<任意后缀>` 也能通过；mac 一侧则直接 `Buffer.from(mac,'base64url')` 比字节，而 43 个 base64url 字符的末位只有高 4 位参与解码，`...A`／`...B`／`...C`／`...D` 解出的是同一串字节。两者都不构成越权（payload 里的租户、课程、版本、场景仍走同一道 HMAC 与场景校验），放宽的只是「同一个权能有多少种 URL 写法」——代价落在按 URL 去重的日志、按 URL 做键的缓存，以及「这条链接被动过没有」的可观测性上。现在要求恰好两段、且 mac 必须是规范编码。触发点是 `ops.test.ts` 那条「篡改签名必须被拒」的偶发红灯：它用正则翻最后一个字符，撞上等价组时签名依然有效（本机 200 个随机 mac 实测 8% 改末位改不出差别）。用例改为翻 mac 首位（6 位全有效），并补了「追加一段」「末位等价写法」两条 400 断言，其中先自证末位换字符确实解出同一串字节，避免用例自己变成掷骰子。
- 后端类型边界收敛：`backend/src` 的 `any` 从 81 处（`origin/main`，同口径实测）降到 1 处。这一批不是为了让数字好看——`any` 的实际代价出现在模型输出与上游 JSON 上：`generation/index.ts` 整条生成链路、`voice/openai-compatible.ts` 的 ASR 响应、`portal/helpers.ts` 的助手检索结果、`integration.ts` 的 OpenMAIC 桥以前写 `any`，读错一个键名不会报错，静静变成 `undefined` 进库；`learning/training.ts` 的评分 JSON 一旦换了字段名，落库的是 `NaN` 而不是任何异常。改法分四类，各按各自的可证性来：① 上游 JSON 一律 `unknown` + 逐键收窄，新增 `backend/src/json-value.ts`（`isRecord`/`recordOf`/`listOf`/`numberOf`/`stringOf`）作为唯一入口；② 数据库行走 `db.ts` 的 `Row = Record<string, any>`——这是全部查询结果共同的边界类型，也是这条预算里唯一保留的一处，换成 `unknown` 只会把收窄成本摊到每个调用点；③ Fastify 的 `req.params`/`req.body` 本来是 `unknown`，改由 `schemas.ts` 的 `pathValue`/`pathId`/`bodyValue`/`fieldValue` 收口，不再靠 `as` 跨过；④ 事务句柄统一成 `Queryable`，`maic-contract.ts` 只声明 `validateScene` 真正保证的那几个字段（`elements`/`viewport` 的类型仍由本文件自己校验，因为上游不保证）。口径同时被固化成命令：`scripts/count-any.mjs` 剥注释、按独立单词、只数 git 跟踪源码，`--ref <rev>` 让「改造前是多少」可复查（`origin/main` 81 / 本批 HEAD 60 / 工作副本 1），基线 `backend/src/any-budget.json` 逐文件点名，总数、单文件、冒出新文件三条都只许变短，`pnpm run any-budget:check` 已进 `verify` 与 CI，护栏是 `backend/tests/any-budget.test.ts`（8 例，含「把上限压低必须真的变红」与「名册外的文件必须被点名」两条反向用例）。行为逐点核对，两处刻意改变得更稳：`filterAssistantResult` 遇到库里为空的旧结果不再抛错，引用 id 或版本不可用时直接跳过，不再发起一次注定为空的查询。测试目录里另有 96 处 `any`（夹具构造成本低于收益），不在这条预算的口径内。
- 后端可读性预算的最后一项（`docs/REFACTOR_PLAN.md` P2·2.3）落地，并顺手拆掉一份从未注册的第二实现。`backend/src/admin.ts`（23,254 B）与 `backend/src/learning/training.ts`（36,320 B）按资源拆开：前者成为只剩编排的 `registerAdmin`，实现移到 `admin/{overview,courses-tasks,members,knowledge,questions,shared}.ts`（最大 11,337 B）；后者移到 `learning/training/{sessions,voice,replies,review,shared}.ts`（最大 11,280 B）。**拆的过程里发现了真缺陷**：`admin/courses-tasks.ts` 里压着一整套从未被 import 的老师端路由（`registerCourseAdmin`/`registerTaskAdmin`，`git grep` 只命中定义行，外部只用该文件的 `persistCourse`），而它与 `app.ts:51` 真正挂载的 `admin.ts` 那份已经分叉——副本 `courses/:id` 用 `requireAdmin`、线上用 `requireStaff`，副本自带一份 `writeTask`、线上走 `tasks-shared.ts`。留着的风险不是难看，是下一次有人照着副本改逻辑，改出一条看似生效实则不跑的权限与写入路径。本轮删副本、把这批路由按线上那份的语义搬进 `admin/`，URL／权限／写入语义零变化（`tsc --noEmit` 与后端 144 项测试佐证，既有断言未改）。尺寸这条也从文档里的一句话变成命令：`scripts/check-file-size.mjs`（`pnpm run file-size:check`，进 `verify` 与 CI）按 git 可见源码（含未跟踪新文件）以 UTF-8 + LF 归一计字节、15 KB 一条线，`backend/src/file-budget.json` 只登记确实超预算的 8 个历史文件，三条判据只许变短；`--ref` 让「拆之前是多少」可复查（`HEAD` 10 个超预算 / `origin/main` 4 个），护栏 `backend/tests/file-budget.test.ts` 7 例一律走 CLI。顺带把 `origin/main` 的代码密度量出来供参照：那份 `learning.ts` 全文件只有 116 行、44 行超 200 字符、最长 1,081 字符，一个处理器就是一整行；现在 `backend/src` 83 个文件里「超 200 字符的行」122 处、「调用后还接语句的合行」83 处，这条不做门禁——`.prettierrc.json` 的 `printWidth` 是 110，机械钉 80 只会让人为过门禁而手动折行。
- `IMPLEMENTATION_STATUS.md` 从「状态表 + 变更日志」退回成只有前一种角色，`docs/REFACTOR_PLAN.md` P3+ 4.1 第一次达成。这份文件拖着不瘦身的原因不在文笔：每做一批都同时往里加一条「未完成边界」和一段「本轮格式检查/体积明细」，只加不减，所以计划里那句「≤ 8 KB」从立项起就没满足过（`origin/main` 42,296 B，上一批 19,650 B）。本轮把逐轮叙述整体交给 `CHANGELOG.md`，只留当前能力表、未完成边界与验证基线，实测 **7,994 B（-59.3%）**，KiB 与十进制两种口径下 `≤ 8 KB` 都成立。压缩的判据不是「读起来短」而是「删掉的每一句都能在别处找到」：一次性探针把旧版 118 个可指向 token（带扩展名的文件名、斜杠路径、全大写常量、`:check` 命令、指标名、`--flag`）逐个拿去问「新版还在不在 / 哪份文档接住了」，结果 52 个仍在文中、64 个别处有据，报出的 2 个「无归属」是 `{a,b,c}.test.ts` 这类 brace 列表的组合差异（13 个分量逐个确认在文中），真正的无归属 **0 个**；探针用完即删不进仓库——它以旧版内容为输入，历史一动就自失效，与第十批那条「重放 `git show HEAD` 的断言」是同一类坑。压掉的内容里只有一件此前只活在本文：构建产物的 JS/CSS 分桶字节，已补进 `CHANGELOG.md` 第十二批基线。**尺寸守卫没有顺手扩到 `.md`**：`check-file-size.mjs` 的扩展名集合（`.ts/.tsx/.mjs/.js`）与 15 KB 预算都是按 `backend/src` 源码定的，`.md` 需要另一套 limit 与「按范围分别取扩展名」的口径，硬塞会让一条跑着的门禁变成两条互相牵制的判据；因此 `CHANGELOG.md`（110,207 B）与 `docs/COMMERCIAL_PLAN.md`（139,840 B）继续只增不减，这条边界写在 `IMPLEMENTATION_STATUS.md` 未完成边界第 11 项。
- CSRF 校验不再对个人账号开口子。`authenticate()` 的降级分支把 `sessions.csrf_token` 读了回来——令牌一直由 `startSession` 写入（列 `NOT NULL`），注册与登录响应也早就把它发给了客户端，缺的只是取回来这一步；preHandler 因此删掉那条「会话未绑定成员就跳过」的豁免，只写不读的 `liveSession` 快照字段一并移除（`orgFromRequest` 那处 `Object.assign` 只剩角色一行）。新增 `backend/tests/auth-lifecycle.test.ts` 一条用例，覆盖缺令牌 403／错令牌 403／带对 200 三档，并断言 `/api/auth/me` 回读的是同一枚令牌而不是每次现造（客户端 `CSRF_REFUSED` 恢复路径要求它非空，空串时代会把用户直接踢下线）。做过变异检查：把两处改动还原后，145 项里只有这条新用例变红。完整论证与仍然成立的既有防线写在风险第 7 条。
- 文档口径与实测基线按本轮重测（见第 3 节）。

## 6. 风险与技术债

按影响排序，除第 2 条（11-04）、第 5 条的下发与观测部分（本轮）、第 7 条（11-06）与第 10 条的判定部分已收敛外其余均未改动：

1. OpenMAIC 全量内置（见第 1 节），本轮把「差异」变成受控登记件，但没有把它移出去。
   - 实测：`HEAD` 上 4008 个受控文件 / 123MB，`OpenMAIC/` 占 3586 个 / 118MB（体积 95.8%）；`OpenMAIC/assets/` 的 24 个演示媒体独占 82MB。快照工作副本 132MB、`OpenMAIC/.git` 166MB，都比根仓库 `.git`（98MB）大。
   - 已做：29 项本地改动逐文件登记进 `vendor/openmaic/manifest.json` + `patches/ola-local.patch`，`pnpm run openmaic:check` 核对一致性并把体积做成棘轮（快照字节数只许持平或变小），已进 `verify` 链；新克隆没有 `OpenMAIC/.git` 也照样核对得动——这正是登记件存在的理由：丢了上游历史就再也算不出差异。
   - 未做（需要 owner）：移出去本身。三条路线的落点、命令与门槛见 [vendor/openmaic/README.md](../vendor/openmaic/README.md)，推荐先做 fork+submodule。历史重写没有在本轮执行：`origin/main` 已含这 3586 个文件，只重写本地分支不改变远端体积，而真正瘦身要对共享的 `main` force-push——分支当前尚未推送，正是代价最低的时候，但那是单独一次批准。
2. 三端仍各留一份登录外壳，但规则与文案已单一来源。`auth-gates.tsx` 的三份副本本轮收敛为 297／341／288 行，剩下的只有各自 DOM 结构与类名（`login-panel`／`login-form`／`mobile-login`），链接解析、口令约束、校验与全部文案在 `shared/auth-gates.ts` 与 `@ola/classroom-ui/auth-form`，并由 `packages/classroom-ui/test/auth-gates.test.mjs` 反向锁定，不会再各端复制一份。仍然存在的重复是三份外壳各自的色值与间距，需要并入设计令牌（第 3 条）。
3. 设计令牌的**色值**与**圆角**已收口为单一来源并各有棘轮；没收口的是近邻并色，以及排版里角色不可证的那三组（字号、点按区、间距）。
   - 已做：`shared/design-tokens.css` 现有 22 枚颜色令牌（本轮新增 10 枚，全部取自代码里已在用的像素）、5 枚兼容别名与 7 枚尺寸令牌（`--radius` 与五档字号、`--tap`，均为既有值），`scripts/design-tokens.mjs` 把 839 处就地字面量里的 360 处接入（266 处等值 + 94 处 ΔE<1 的同色二次手写，最大色差 0.974），145 处 `--blue`／`--light`／`--text` 一类兼容别名引用改写为正式令牌名；用途资格由观测决定（文色只吸收被当文色用过的令牌值，`#ffffff` 按 `--surface`／`--inverse` 分流），三处豁免：`mask-image` 通道（5 处，遮罩的黑白表达「这一带显示多少」，属于结构不属于色板）、课件主题默认值（不在 CSS 里，`var()` 会被渲染器当成非法颜色变成黑底）、以及 `var(--ink, #172238)` 这类自带兜底色的声明（14 处——它已经在用令牌，兜底是给没有令牌文件的使用方留的安全网，换成 `var(--ink, var(--ink))` 反而让整条声明在计算值阶段失效）。剩余 479 处色板外字面量逐文件写进 `shared/design-tokens.baseline.json`，`pnpm run design-tokens:check` 已进 `verify` 链与 CI：可接入的必须已写成 `var()`、端上不得再引用别名、不得把共享令牌重写成异值、兜底色必须与令牌真值一致、长尾只许下降；排版维度在同一批里开出第二轨，判据从「值相等」换成「属性名能不能证明这条声明的角色」，只有圆角过得了这道判据，于是 54 处 `border-radius: 12px` 接进 `--radius`（加既有 9 处共 63 处），尺度外的 618 处（字号 354／圆角 264）按「文件 × 尺度组」进同一份基线新增的 `size` 段，只许变短。护栏是 `packages/classroom-ui/test/design-tokens.test.mjs`（15 例），最硬的一条把 `git show HEAD:<file>` 重放一遍 `transformText` 并要求与当前文件内容一致（按「空白 / 语句分号 / `.5`↔`0.5` / 引号风格」四类归一后比对，排版差异不算改动，令牌名与值换了仍会失配）——第一版正是靠它抓到了那个 `var(--ink, var(--ink))`。
   - 未做（需要设计决策）：其一，彼此 ΔE≥1 的近邻色还剩 **52 组、396 处**（最大一组是 9 个文件里的 51 处 `#e7f2ff…#f4f8ff` 系浅蓝底，另一组是 5 个文件里 29 个不同值的 `#8190a4…#8b9aad` 系次级文字），并成几组是配色变更，脚本只报数不动手；其二，`packages/classroom-ui/src/assistant.css` 仍自带 `--assistant-blue: #2a70ff` 与 `--assistant-border: #e2eaf7`，与 `--brand`／`--line` 各差 ΔE≈3——肉眼可分，所以没并，它们已计入长尾不允许变多；其三，**排版的其余三组不是接入问题，是尺度问题，脚本不动**。`font-size` 的 851 处 px 字面量摊在 32 个值上，其中 497 处的值撞上某枚字号令牌——但「值撞上」不等于「这行就是正文」：按紧邻选择器能对上角色的最多 45 处（词表已放宽到 title／heading／label／meta／footer／hint，严格词表只 8 处），剩下 450+ 处要接就得让脚本替人判断层级；`min-height`／`min-width` 的 201 处里 41 处等于 `--tap`，同理（min-height 也可能只是板块最小高度，接进 `--tap` 等于宣称它可点）；`padding`／`margin`／`gap` 的 1869 处摊在 73 个值上，令牌表里一枚 `--space-*` 都没有，尺度未定就棘轮等于把现状当设计。三档判据写在 `frontend/STYLE-GUIDE.md`，逐组分布与「为什么动／为什么不动」跑 `pnpm run design-tokens:sizes`——那是给设计侧定尺度用的数据包。表里写了却没登记的档位（按钮 9 px、详情栏标题 17 px）和「13 px 到底是不是这套产品的一档」（现状 107 处，是第二大的字号）是同一类问题，等一次性定夺；定夺前暗色模式与品牌改造在字号与间距上仍会逐处落空。
   - 另外，本轮没有做浏览器同视口像素对照（仓库要求的验收证据见 `frontend/STYLE-GUIDE.md`），零像素结论建立在「等值替换 + ΔE<1 判据 + 改动集重放用例 + 三端构建通过」之上。
4. 无路由库。三端各自手写路由与守卫；`admin/src/App.tsx` 只有 123 行但最长单行 2673 字符（路由与页面被压成超长行），diff、review 与错误定位都很困难。
5. CSP：两处 `'unsafe-inline'` 是经核对的保留项，转强制缺的是数据而不是代码。
   - 此前**文档页根本没有 CSP**：helmet 挂在后端，只给 `/api/*` 的响应写头，而三端 `index.html` 由 nginx 直接吐出，浏览器拿到的是无策略页面。现在 `backend/src/csp.ts` 的指令表序列化成 `pageCspPolicy()`，三份 `nginx.conf` 的 `location /` 各下发一条 `Content-Security-Policy-Report-Only`（逐字符由 `backend/tests/csp.test.ts` 比对），配套匿名上报口 `POST /api/csp-report`（只落日志、URL 剥 query 且对 `/api/widget/<token>` 整段脱敏）与 `ola_csp_violations_total{directive}` 指标。顺带修掉两处 nginx `add_header` 继承漏洞：H5 的 `location /` 因为自带 `Cache-Control` 而一直没拿到 nosniff／Referrer，`/assets/` 的长缓存块同理。
   - `style-src 'unsafe-inline'` 是保留项：三端都在运行时注入 `<style>`（React 的 `style` 属性、`motion` 的动画关键帧、KaTeX 的度量样式），去掉即整站排版塌掉。脚本侧没有同类让步，且新补了 `script-src-attr 'none'`，事件处理器属性不再随样式一起放行。
   - 互动组件页的 `script-src 'unsafe-inline'` 换不掉，也不是遗漏：组件正文自带内联脚本（`authoring.ts` 的诊断项「互动组件的脚本未通过语法校验」就是针对它），而 CSP 里只要出现 nonce 或 hash，`'unsafe-inline'` 就整体失效——把自家的高度上报脚本 nonce 化会连带把所有组件脚本一起拦掉，表现为互动课全量空白。那份文档的真实防线是 `sandbox="allow-scripts"` 的不透明源（读不到 Cookie／storage／父 DOM）+ `default-src 'none'` + `connect-src 'none'`（注入成功也带不出数据），已写进 `shared/widget-frame.ts` 并由测试点名。
   - 转强制的四道门槛（写下来，不靠感觉）：其一，`ola_csp_violations_total` 在完整走完三端功能后保持全零；其二，先移除 `packages/classroom-ui/src/widget.tsx` 的 `srcDoc` 降级分支——srcdoc 文档继承父页面策略，页面转强制那天那份内联组件脚本必被拦；其三，确认 `connect-src 'self'` 之下前端没有直连第三方（AI 网关、对象存储预签名地址）的调用；其四，nginx 那份刻意不含 helmet 默认的 `upgrade-insecure-requests`，内网 http 部署一旦强制会把所有子资源改写成 https 而整站白屏。
6. 限流配额只在单进程内精确。账号额度由 `backend/src/account-quota.ts` 的进程内固定窗口计数，多实例部署时实际上限是「实例数 × `ACCOUNT_RATE_LIMIT_MAX`」；要跨实例精确配额需要接共享存储（Redis 等），本轮刻意不引入外部依赖。另一侧的已知代价：全局桶只认 IP，同一 NAT/出口后的合法用户共享额度，因此阈值放宽到 `GLOBAL_RATE_LIMIT_MAX=1200`。伪造 Cookie 换新桶的路径已关闭（见第 5 节）。
7. CSRF 校验对个人账号的豁免**已闭合（2026-11-06）**。此前 `authenticate()` 的降级分支把 `actor.csrf` 写成空串，preHandler 只能按「会话未绑定成员」跳过这一道，缺令牌的跨站表单可以以受害者身份提交组织创建申请、加入申请与接受邀请。令牌其实一直都在：`startSession` 给每条会话都写了 `sessions.csrf_token`（列 `NOT NULL`），注册与登录响应也把它发给了客户端——缺的从来不是令牌，是把它读回来。现在降级分支 `JOIN sessions` 取回同一枚，preHandler 对所有已认证主体一律校验，`liveSession` 这个随之只写不读的快照字段一并删掉（`orgFromRequest` 里那处 `Object.assign` 只剩角色一行）。护栏是 `backend/tests/auth-lifecycle.test.ts`「个人账号的写请求同样要带会话 CSRF 令牌，缺令牌与错令牌都拒绝」：缺令牌与错令牌 403、带对 200，且断言 `/api/auth/me` 回读的是**同一枚**而不是每次现造——客户端那条 `CSRF_REFUSED` 恢复路径正依赖这一点（它要求 `me.csrf` 非空，空串时代会直接把用户踢下线）。做过变异检查：把令牌改回空串并恢复豁免，全套 145 项里只有这一条新用例变红。不变的既有事实：会话 Cookie 是 `sameSite: 'strict'`，跨站请求本来就带不上令牌，CSRF 是 Origin 白名单之外的第二层。
8. 管理端仍会对低权限角色显示部分按钮，服务端会拒绝越权，属于体验问题而非安全问题。
9. 部门管理员只有本部门初始化视图，没有部门级编辑接口。
10. 组织语义的**判定**已收口（见第 4 节与第 5 节），剩下的两件事需要产品决策：其一，`/api/tenants/:tenantId` 的 URL、请求体字段与 `sessions.tenant_id` 等列名仍叫 tenant，把它改名成 orgs 是一次跨端契约变更（含迁移与三端调用点），不宜与判定收敛混在同一批；其二，三端界面对用户仍称「企业」，与「组织／加入申请／组织停用」这套新词并存。另外，无组织用户现在看到的是空态页（说明 + 退出登录），是否在此直接提供「申请创建组织」「输入邀请码」入口仍属产品口径。模型路由与训练自动评分同样是待决策项。
11. 凭据待轮换。e2e 文件里的硬编码口令已从工作区移除，并且用 `git filter-branch --index-filter` 重写了这 9 个**本地**提交，把引入口令的中间版本一并换成环境变量版本；删除 `refs/original`、过期 reflog 并 `git gc --prune=now` 后，`git cat-file --batch-all-objects` 全对象扫描对该口令 0 命中，重写后的最终树与重写前逐字节一致。分支仍未推送，`origin/main` 停在改动之前。**剩下的动作在使用方**：`admin@ola.local` 这个口令本身在本机依然有效，需要轮换；`backend/data/bootstrap-credentials.txt` 与 `learner-demo-credentials.txt` 是早期演示播种的残留（当前代码既不读也不写，`p0-acceptance.test.ts` 还反向断言不会生成它），可直接删除。
12. 磁盘上的双重历史。根 `.git` 实测 98MB，`OpenMAIC/` 工作副本 132MB，另有一份 166MB 的 `OpenMAIC/.git` 保存上游历史（HEAD 与 `shared/openmaic-baseline.json` 记录的 `ecb940c1` 一致），而根仓库同时又逐文件跟踪了这 3586 个快照文件；`audit/` 另有 51MB 已被忽略。那 29 项未提交改动现在不再只活在这份嵌套历史里——已逐文件登记为 `vendor/openmaic/` 的补丁与清单，删掉 `OpenMAIC/.git` 也能重建差异，所以 166MB 现在是可以随时扔的。整体体积由第 1 项的除内置化与历史重写解决。

## 7. 本地启动入口

根目录分别在独立终端运行：

```text
pnpm build:maic
pnpm --filter ola-training-backend dev
pnpm --filter ola-training-admin dev
pnpm --filter ola-training-learner dev
pnpm --filter ola-training dev
```

后端先启动；浏览器访问 `http://127.0.0.1:4180`、`:4181`、`:4173`，三端 `/api` 代理到 4190。首次启动必须设置 `BOOTSTRAP_ADMIN_EMAIL` 与至少 12 位的 `BOOTSTRAP_ADMIN_PASSWORD`；系统不生成演示内容，也不写凭据文件。未指定 `DATABASE_URL` 时使用磁盘 PGlite，不要同时以两个进程访问同一数据目录。pnpm 10.26.2、仓库要求 Node.js >=22.19.0（实测环境 Node v23.9.0）；根脚本为 `pnpm build`、`pnpm test`、`pnpm test:e2e`、`pnpm lint`、`pnpm verify`。真实验收边界见 [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) 的「未完成边界」。
