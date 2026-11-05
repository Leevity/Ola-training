# 商用改造完善计划

## 1. 目标与结论

当前仓库是一个**功能闭环完整、但交付形态仍是内网试点**的 AI 培训平台：制课链路（资料快照 → 大纲 → 人工确认 → 逐场景生成 → 检查点/租约/暂停 → 应用 → 冻结版本）是真实实现，177 项测试与 `pnpm verify` 全绿，租户隔离与版本冻结的设计没有偷工。

不满足商用标准的是三类问题，本计划逐条消除：

| 类别         | 事实（已核对）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 商用影响                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Demo 残留    | 首启随机密码写入 `backend/data/bootstrap-credentials.txt`（`backend/src/bootstrap.ts:40`）；首启写入两家演示企业、8 名成员、7/3 门课程与 3 道写死考题（`shared/seed.ts`、`bootstrap.ts:20-38`）；管理端登录页预填 `admin@ola.local` 并显示「首次本机启动账号保存在 backend/data/bootstrap-credentials.txt」（`admin/src/session.tsx:14-15`）；帮助文案写「App 后期复用 H5」「语音评分尚未完成」「仍需验收」（`admin/src/usage-guide.tsx:10/14/15`）；孤儿文件 `frontend/src/mock.ts`、`frontend/prototype/`（`App.tsx` + `mock.ts`，共 77 KB）、`admin/src/seed.ts`、`backend/scripts/setup-*-demo.mjs` 三个 | 无法面对客户演示，也不该出现在交付物               |
| 语音能力缺失 | 训练消息只有文本（`backend/src/learning/training.ts:50-72`，返回 `aiReply:null` 与 `notice:'消息已保存，自动对练引擎尚未连接'`）；课堂朗读只有浏览器 `speechSynthesis`（`packages/classroom-ui/src/player.tsx:43-46`）；无音频资产表、无音色配置、无用量计量                                                                                                                                                                                                                                                                                                                                                 | App 语音对练是本项目的核心卖点，缺它等于品类不成立 |
| 生产化缺口   | `trustProxy:false` + nginx 透传 `X-Forwarded-For` ⇒ 全站共享一个 IP 的限流额度（`backend/src/app.ts:22`；admin/learner 的 nginx 有 XFF，`frontend/nginx.conf` **连 XFF 都没有**）；CSP 关闭；`overview`/`updateAssignments`/`content-access` 存在 N+1；6 个索引覆盖不到核心查询；`/api/bootstrap` 下发全部资料正文；管理端列表无服务端分页；无 ErrorBoundary、无 PWA、无密码重置/登录锁定/会话管理/邀请/MFA/SSO；无监控、无压测、无备份演练                                                                                                                                                                  | 上线即事故，或无法通过甲方安全评审                 |

## 2. 已确认的产品与架构决策

以下 11 项由用户确认，本计划不再讨论替代方案。

| #   | 决策                                                              | 落地含义                                                                                                     |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| D1  | 语音对练首期做**按键说话（push-to-talk）轮次式**                  | 录音 → 上传 → ASR → 大模型客户回复 → TTS 播放；复用现有 HTTP 事务、幂等键与检查点思路，不做 WebSocket 长连接 |
| D2  | 语音供应商**平台默认 + 租户可覆盖**（两者都要）                   | 平台级密钥走环境变量；租户密钥 AES-GCM 加密入库；解析时租户优先、平台兜底，UI 显示来源                       |
| D3  | 评分深度：**内容评分 + 发音/流利度指标**                          | 用 ASR 词级时间戳与置信度计算客观指标，语义层由大模型按 rubric 评分；不引入第三方音素评测                    |
| D4  | 现有演示数据**直接清空**                                          | 新增数据迁移硬删 `fujian`/`haichuan` 及其从属记录                                                            |
| D5  | 首个管理员：**环境变量必填 + 首登强制改密**                       | 删除随机密码与凭据文件分支；`accounts.must_change_password` 强制走改密流程                                   |
| D6  | 账号能力：**密码重置 + 登录锁定 + 会话管理 + 成员邀请 + MFA/SSO** | 分四步落地，OSS 依赖可控                                                                                     |
| D7  | 音频存储：**S3 兼容为主，本地目录回退**                           | 新增存储抽象层；compose 提供 `minio` profile                                                                 |
| D8  | 录音留存：**保留转写，录音可配过期（默认 90 天）**                | 定时清理任务 + 学员自助删除 + 删除审计                                                                       |
| D9  | 完成标准：**本期必须可上线**                                      | compose + 外部 PostgreSQL + HTTPS 实跑、压测、监控、备份恢复演练都是交付项，不是"后续"                       |
| D10 | 通知渠道：**SMTP + 云短信**                                       | 开发环境写 outbox 文件不发信                                                                                 |
| D11 | 计划落点：**新建 `docs/COMMERCIAL_PLAN.md`**                      | `docs/REFACTOR_PLAN.md` 保留为已完成的工程改造记录，并在其末尾加一行指向新计划                               |

## 3. 阶段划分与依赖

```text
P0 去 Demo 化 + 数据清理        2.5 天   阻塞其余全部（先让产品"看起来是真的"）
P1 语音对练（TTS/ASR/音色/评分） 13 天   依赖 P0（凭据与配置模型要先正）
P2 认证与账号生命周期            10 天   可与 P1 并行（不同文件）
P3 生产安全与运维                5 天    依赖 P0、P2（限流键依赖身份）
P4 性能与数据                    4 天    依赖 P3（索引脚本在迁移框架稳定后加）
P5 前端健壮性与可商用体验        3 天    依赖 P1（语音 UI 与三端结构定稿）
P6 交付与验收                    6 天    收口，依赖全部
```

总工期约 **43.5 人日**。P1 与 P2 由两人并行可压到约 27 个自然日。

P2 的 10 天构成：A 首登改密+密码重置 2.5 / B 成员邀请 2 / C MFA 2 / D SSO 2.5 / 平台控制台 1（与 D 并行，不额外增加日历天）。

关键依赖只有两条：P0 是所有阶段的前置（否则新功能会继续长在 demo 结构上）；P3 的限流键依赖 P2 的 `actor` 与登录审计字段。

## 4. P0 · 去 Demo 化与数据清理（2.5 天）

### 4.1 首个管理员初始化（删除凭据文件）

**改法**

| 文件                                | 动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/bootstrap.ts:18-19,40` | 删除 `randomBytes(20)` 随机密码分支与 `writeFile(...bootstrap-credentials.txt)`；把 `:18` 的守卫从「仅生产环境」改为**所有环境**：`if(!config.adminEmail) throw new Error('First boot requires BOOTSTRAP_ADMIN_EMAIL')`、`if(!config.adminPassword) throw new Error('First boot requires BOOTSTRAP_ADMIN_PASSWORD (at least 12 characters)')`。**这两行必须留在 `:17` 的「已有账号即早退」之后**——否则已上线的实例每次重启都要重新提供首启变量。**P0 不写 `must_change_password`**：强制改密的开关与改密界面同在 P2.1 上线，避免出现"被锁在改密页但没有界面"的中间状态；P0 只负责迁移 009 建好该列（默认 FALSE） |
| `backend/src/config.ts:8`           | `adminEmail` 的默认值由 `'admin@ola.local'` 改为 `''`（`process.env.BOOTSTRAP_ADMIN_EMAIL?.trim()                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |     | ''`），**`Config.adminEmail`的类型仍保持`string`**——不要改成 `adminEmail?: string`。理由：`backend/tests/backend.test.ts:26,554`直接用`config.adminEmail`调`login(email:string)`，改成可选会让这两处出现类型错误；而空字符串既表达了"未配置"，又不需要在 `bootstrap.ts`里写`!` 断言。`readConfig`里不再对`adminEmail`做存在性校验（存在性校验在`bootstrap.ts` 的首启阶段做，见上一行） |
| `backend/.env.example:12-14`        | 改为「必填；账号创建后首次登录必须改密」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `compose.yaml:21`                   | `BOOTSTRAP_ADMIN_EMAIL` 去掉默认值，改为 `${BOOTSTRAP_ADMIN_EMAIL:?Set initial admin email}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**边界**：已存在任何 `accounts` 行时完全跳过（保留 `bootstrap.ts:17` 的早退）；不得在日志里打印密码。

**删完要收尾**：`bootstrap.ts:1-2` 的 `readFile/mkdir/writeFile`、`randomBytes`、`join` 会变成未使用导入，`hashPassword` 仍在用（建管理员），`randomUUID` 仍在用。ESLint 的 `no-unused-vars` 会让 `pnpm lint` 失败——这是预期信号，按报错逐个删导入即可，不要用 `void x` 之类的方式压掉。

### 4.2 演示种子数据

**改法**

1. 把 `shared/seed.ts` 整体移动到 `backend/tests/fixtures/seed.ts`（内容逐字保留，含 `fujian`/`haichuan` 与 3 道考题），只把类型 import 改为 `../../../shared/domain.ts`。**不要删 `shared/domain.ts` 的类型**：`Course`/`Database`/`Kind` 仍被该文件的 `validateCourse`/`validateTask` 等业务校验使用。同时删除 `admin/src/seed.ts`（只有一行转发，全仓零引用，已 grep 核实）。
2. `backend/src/bootstrap.ts` 去掉 `seedDatabase` 导入；`initialize(db, config)` 增加第三参数 `options?: {seed?: () => Database}`，`server.ts` 不传；`backend/tests/backend.test.ts` 现有 `config.seedDemo:true` 改为 `await initialize(db, config, {seed: seedFixture})`（该文件有 3 处 `initialize` 调用：`:26`、`:394`、`:526`，都要带 seed）。
   - **无 seed 时必须保留单租户结构**：`bootstrap.ts:21` 的 `!config.seedDemo` 分支改为 `const seed=options.seed?.() ?? emptyDatabase()`，`emptyDatabase()` 就地定义在 `bootstrap.ts`（不进 shared）为 `{schemaVersion:1,tenants:[{id:'default',name:'默认企业',shortName:'默认企业',description:'',departments:['管理部']}],members:[],courses:[],tasks:[],knowledge:[],audit:[]}`。原因：`bootstrap.ts:29` 按 `seed.tenants` 给管理员插入成员行；租户列表为空会让首个管理员没有任何成员关系，登录后选不到企业。
   - **为什么这样做**：`backend/tests/backend.test.ts` 有 44 行断言引用 `fujian-c0`/`haichuan-c3` 这类固定课程 ID，另有 2 行引用固定成员/任务 ID，`fujian`/`haichuan` 两个租户名更是遍布全文件（`provision('…','…','haichuan')` 等）。改断言等于把回归基线推倒重来；把 fixture 移到测试目录，可把这部分改动降为零，同时生产代码不再含演示数据。
3. `config.seedDemo` 字段删除（`config.ts:5,8`、`backend/tests/backend.test.ts:26` 与 `backend/tests/local-backup.test.ts:39` 的 `seedDemo:true` 同步删）。`local-backup.test.ts` 的 `initialize` 调用（`:30`）也改为传 `{seed: seedFixture}`——该测试要在 `fujian` 租户上插资料与素材，依赖 fixture。
4. `backend/tests/local-backup.test.ts:90` 的 `assert.deepEqual(audit.migrations, [1,2,3,4,5,6,7,8])` 是全仓唯一一处硬编码迁移版本号，本计划会依次新增 009–012，**每加一个迁移就要同步扩这个数组**。为避免四次改同一行，P0 改为 `assert.ok(audit.migrations.length>=9); assert.ok(audit.migrations.every((v,i)=>v===i+1))`——"从 1 起连续无缺号且至少到 9"，新增迁移时不需要再改测试，同时仍能捕获缺号与乱序。
5. `shared/seed.ts` 被 `backend/tests/backend.test.ts` 之外还有谁引用？只有 `backend/src/bootstrap.ts:6` 与 `admin/src/seed.ts:1`（已 grep 全仓核实，`.deploy/initial-commit.log` 是历史日志不算）。两处都在本次改动里消失，因此 `shared/` 目录下**不需要**任何替代文件。

### 4.3 清理演示数据 + 首登改密标记（迁移 009）

新增 `backend/migrations/009_demo_purge_and_password_flag.sql`（一条 DDL + 一批数据删除）：

```sql
-- 首登强制改密标记；P2 的 011 会以 ADD COLUMN IF NOT EXISTS 重复声明，保持幂等。
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
-- 租户级配置容器：P1 写 settings.voice，P2 写 settings.security，P3 写配额。放在 009 以保证 P1/P2 可并行开发。
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';

-- 删除本地开发期写入的演示企业及其全部从属记录。
-- 顺序按外键依赖手工展开，避免依赖 ON DELETE CASCADE（001 未定义级联）。
DELETE FROM authoring_events WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM authoring_jobs   WHERE tenant_id IN ('fujian','haichuan');
-- generation_jobs 有指向 courses(tenant_id,course_id) 的外键（001_initial.sql:92-96），漏删会阻止删课程。
DELETE FROM generation_jobs  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM classroom_runtime_events WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM classroom_runtime        WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM training_messages WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM training_sessions WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM exam_attempts     WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM learning_progress WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM notification_reads WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assistant_messages WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assistant_sessions WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_reviews     WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM learner_favorites  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_asset_refs  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_assets      WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_knowledge   WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM knowledge          WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM questions          WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assignments        WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM task_items         WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM tasks              WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_versions    WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM courses            WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM members            WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM audit_logs         WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM ai_provider_settings WHERE tenant_id IN ('fujian','haichuan');
-- sessions 直接外键引用 tenants(id)，必须先删，否则删租户会违反外键。
DELETE FROM sessions           WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM tenants            WHERE id IN ('fujian','haichuan');
-- 演示租户删除后，bootstrap.ts:17 的"存在任一账号即跳过建号"会让首启不再创建管理员。
-- 只清理两类确定是演示残留的账号：开发期固定邮箱，以及已经没有任何成员关系的孤儿账号。
DELETE FROM accounts WHERE lower(email)='admin@ola.local'
  AND NOT EXISTS (SELECT 1 FROM members m WHERE m.account_id=accounts.id);
DELETE FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.account_id=a.id);
INSERT INTO schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING;
```

**必须同时处理**：`bootstrap.ts:9` 的迁移文件名数组加入该文件。迁移执行器按 ASCII `;` 切分语句（`bootstrap.ts:15`），因此：① 上述每行必须是一条独立语句；② **注释里不得出现 ASCII 分号**（中文全角 `；` 无影响，但写 `(001:92-96; see)` 会把语句切断）；③ 不要把多条语句塞进一个 `DO $ … $` 块（块内分号同样会被切开）。

**新库也要能跑**：全新数据库上 001→009 顺序执行时这些 DELETE 匹配 0 行，不报错；不要加「仅当存在演示租户才执行」的条件分支（迁移必须是无条件幂等的）。

**风险与对策**：若某实例已经把这些租户当真实客户使用，删数据不可逆。执行前 `initialize` 逐个表执行 `DELETE ... RETURNING 1` 并在日志汇总被删行数（不含正文），同时写一条 `audit_logs`（`tenant_id` 用被删租户，随租户一起被删则改为写入 `docs/` 与 `CHANGELOG.md` 记录）；生产实例由运维先做一次备份（见 7.6）。**测试 fixture 仍包含同名租户**，因此迁移只在 PGlite 开发库与真实库首次升级时生效一次，不影响测试（测试每次新建临时库并直接 seed）。

### 4.4 删除 Demo/未完成类文案与孤儿文件

| 文件:行                                  | 现状                                                                                                                                                          | 改为                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin/src/session.tsx:14`               | `useState('admin@ola.local')` 预填                                                                                                                            | `useState('')`，`autoComplete="username"` 保留                                                                                                                                                                                                                                                                                                                                                                                        |
| `admin/src/session.tsx:15`               | `login-dev-note`「首次本机启动账号保存在 backend/data/bootstrap-credentials.txt；密码不存入浏览器」                                                           | 整段删除；同时删 `.login-dev-note` 样式（`admin/src/styles.css:14`）                                                                                                                                                                                                                                                                                                                                                                  |
| `admin/src/usage-guide.tsx:10`           | 「App 后期复用 H5，当前先使用 PC 和 H5」                                                                                                                      | 「手机端与 PC 端账号、课程与进度互通，可在任一设备继续学习」——**不提「App 后期」也不宣称 App 已联调**（外部宿主仍未实测，见 `IMPLEMENTATION_STATUS.md:24`）                                                                                                                                                                                                                                                                           |
| `admin/src/usage-guide.tsx:14`           | 「训练支持表达记录、提交和管理员人工评价；实时 AI 角色对练、语音评分尚未完成」                                                                                | **P0 只能写当前真实能力**：「训练逐轮记录表达，结束后提交，由管理员评分与反馈」。P1 交付后才追加语音轮次对练与自动初评；P0 不得提前宣称语音可用                                                                                                                                                                                                                                                                                       |
| `admin/src/usage-guide.tsx:15`           | 「真实模型制课与生产部署仍需验收；App 集成安排在后期。手工课件和本地测试成绩不能代替这些验证」                                                                | 删除整行（这是开发过程说明，不属于产品内帮助文档；对应事实移入 `IMPLEMENTATION_STATUS.md` 与交付说明）                                                                                                                                                                                                                                                                                                                                |
| `admin/src/local-authoring-panel.tsx:43` | 「生成内容仍需人工审阅后发布」                                                                                                                                | 保留语义但改写为产品规则：「生成内容须经人工审阅后发布」，去掉"仍需"的未完成语气                                                                                                                                                                                                                                                                                                                                                      |
| `admin/src/local-authoring-panel.tsx:67` | 「操作流程组件尚未开放」「互动配置缺失…」「生成后仍需预览每个按钮和反馈」                                                                                     | 三处分别处理：① 下拉里 `outline.widgetType` 不在 5 项内的兜底 `<option>` **保留**（否则历史大纲会静默显示成第一项，用户以为已改成「模拟练习」），文案改为「历史互动形式（请重新选择）」；② `procedural-skill` 的提示文案改为产品规则「当前版本不支持该互动形式，请在大纲中选择其他形式后保存」，同步改 `backend/src/authoring.ts:28` 的同一句话（两处必须一致）；③ 「生成后仍需预览每个按钮和反馈」改为「发布前请预览每个按钮与反馈」 |
| `backend/tests/backend.test.ts:385`      | `assert.match(retry.body,/尚未开放/)`                                                                                                                         | 与上一条联动，必须改为 `assert.match(retry.body,/不支持该互动形式/)`。这是 P0 **唯一**一处业务断言改动，需在提交说明里单独列出；除此之外该文件的业务断言行零改动                                                                                                                                                                                                                                                                      |
| `frontend/src/training-page.tsx:23`      | 「当前为文字表达练习，结束后由管理员评价」「自动对练尚未开放」                                                                                                | **P0 只去掉"未开放"这类未完成措辞，不得提前宣称语音可用**：改为「围绕训练目标完成表达，结束后由管理员确认评价」。P1 再替换为语音对练真实说明                                                                                                                                                                                                                                                                                          |
| `learner/src/workflows.tsx:735`          | `notify('朗读暂不可用，请阅读参考内容')`                                                                                                                      | P0 改为中性降级文案「当前设备无法朗读，请阅读参考内容」；P1 改为优先服务端 TTS、失败才回落                                                                                                                                                                                                                                                                                                                                            |
| `learner/src/workflows.tsx:790`          | 「当前支持记录练习，自动客户对话和语音评分尚未开通」                                                                                                          | P0 直接删除该句；P1 换成对练引导语                                                                                                                                                                                                                                                                                                                                                                                                    |
| `learner/src/pages.tsx:802`              | 「当前支持文字练习与人工评价；自动对练和语音评分暂未开通」                                                                                                    | P1 改；P0 删除                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `backend/src/learning/training.ts:70`    | `notice:'消息已保存，自动对练引擎尚未连接'`                                                                                                                   | P0 删除该字段（前端已不读）；P1 改为真实 `aiReply`                                                                                                                                                                                                                                                                                                                                                                                    |
| `IMPLEMENTATION_STATUS.md:23-27`         | 5 条"未完成边界"（`:23` 真实云模型端到端、`:24` 外部 App 宿主、`:25` 生产部署、`:26` 训练自动评分/ASR/TTS/实时 PBL 导师、`:27` 完整多角色/PBL/Widget 运行态） | P0 只改第 4 条的训练部分措辞（去掉"TTS/ASR"的肯定式描述前先看 P1 是否已交付；若 P0 先上线则改为"语音对练在商用改造计划 P1 中交付"）；**其余 4 条必须保持如实**——它们本来就是真话，删掉就成了虚假宣传。P1/P2/P6 完成后逐条更新为已完成并附证据文件。                                                                                                                                                                                   |

**删除文件**：`frontend/src/mock.ts`（`frontend/src` 下零引用，已 grep 核实；仅 `frontend/STYLE-GUIDE.md:64` 提到它，同次删除该行说明）、`frontend/prototype/`（整个目录：`App.tsx` 70.1 KB + `mock.ts` 7.3 KB，全仓零引用，`frontend/tsconfig.json:3` 的 `include:["src"]` 不含它，也不被 vite 构建）——这两个文件是原型遗留，也是"看起来像 demo"的来源之一；`admin/src/seed.ts`（1 行转发，零引用）；`backend/scripts/setup-classroom-demo.mjs`、`setup-cross-device-demo.mjs`、`setup-learner-demo.mjs`（均读 `bootstrap-credentials.txt`，且不在任何 `package.json` 脚本里）。

**注意 `frontend/src/mock.ts` 与 `frontend/prototype/mock.ts` 是两个不同文件，不要混为一谈**：前者在 `src` 内、会被 `tsconfig` 与 lint 覆盖；后者在 `prototype/` 内、只在历史日志里出现。两者一起删，但要在同一次提交里说明，避免后来者以为漏删。

**种子搬迁不影响任何图片资源（已核对，避免误删）**：`shared/seed.ts` 确实引用了 5 张封面，但搬走后它们**仍有引用**——`admin/src/editors.tsx:44` 的课程封面上拉框把 5 张全部列出（`course-prompting.webp`、`course-analysis.webp`、`course-communication.webp`、`ai-training-cover.jpg`、`follow-read-cover.jpg`），且 `packages/classroom-ui/src/assistant.tsx:199,203`、`frontend/src/mobile-ui.tsx:254`、`frontend/src/restored-pages.tsx:649,654` 都用 `course-communication.webp` 作缺图兜底。因此本节**不删除任何图片**；`docs/REFACTOR_PLAN.md:62` 的「必须保留」结论继续成立。

**保留**：`packages/classroom-ui/src/player.tsx` 的浏览器 `speechSynthesis` 作为 P1 服务端 TTS 失败时的降级路径，但定位从"唯一能力"改为"离线降级"。

### 4.5 文档与配置同步

| 文件                         | 改动                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md:3,5,9,19`         | 删「原浏览器演示数据不会自动导入」「真实云模型待管理员稍后配置」「外部 App 宿主未实测」「训练自动评分、语音…仍在后续计划中」；改为指向 `docs/COMMERCIAL_PLAN.md`；首启说明改为「必须设置 `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`，首登强制改密」                                                           |
| `admin/README.md:16`         | 删「首次登录随机密码见 backend/data/bootstrap-credentials.txt」                                                                                                                                                                                                                                                         |
| `admin/README.md:38`         | 「当前边界」段：删除「现有移动 H5 尚未接入」与「AI 对练…仍待实现」两句（前者已过期，后者见 P1）；「真实上游与模型尚未配置」按 P6 结果改写                                                                                                                                                                               |
| `learner/README.md:18-25`    | 删除 `setup-learner-demo.mjs` 段落（连末句「当前工作区已完成此步骤…可以直接用该文件中的账号登录」一起删），并确认 `backend/data/learner-demo-credentials.txt` 不被任何文档再引用                                                                                                                                        |
| `learner/README.md:56-63`    | 5 条边界中 `:58`「录音上传、语音识别未接入」按 P1 结果改写；`:61`「PDF/Office 解析与 OpenMAIC 互动课堂播放器尚未接入」**已是过期陈述**（两者均已实现，见 `IMPLEMENTATION_STATUS.md:12-13`），直接删除该条；`:59` 助手检索边界与「最多 200 条需分页」保留至 P4 完成                                                      |
| `learner/README.md:75`       | 「原移动 H5 尚未改为调用新 API」**是过期陈述**——`frontend/src/portal.tsx` 已走真实后端，删除该句                                                                                                                                                                                                                        |
| `admin/README.md:30`         | 「PDF/Word/PPT待解析」已是过期陈述（解析接口已上线），改为「PDF/Word/PPT 可解析正文，扫描件需 OCR」                                                                                                                                                                                                                     |
| `backend/README.md:34`       | 首启说明改为「所有环境首次启动必须设置 `BOOTSTRAP_ADMIN_EMAIL` 与 ≥12 位 `BOOTSTRAP_ADMIN_PASSWORD`；不生成演示内容、不写凭据文件」                                                                                                                                                                                     |
| `backend/.env.example:12-14` | 注释改为「必填（首次启动）；账号创建后由 P2 的强制改密流程要求首次登录修改」；P1/P2/P3 新增变量在此汇聚                                                                                                                                                                                                                 |
| `frontend/STYLE-GUIDE.md:64` | 删除「`src/mock.ts`：仅保留原版参考数据」一行（文件同批删除）                                                                                                                                                                                                                                                           |
| `docs/REFACTOR_PLAN.md` 末尾 | 增加一行：「商用化阶段见 [COMMERCIAL_PLAN.md](COMMERCIAL_PLAN.md)」。**同时必须改 `:136`**——该处「不做的事」写着「不补训练自动评分 / ASR / TTS / 实时 PBL 导师」，与本计划 P1 直接冲突；在那一行后加「（该边界已被 `docs/COMMERCIAL_PLAN.md` P1 取代：语音对练、TTS 音色与自动初评纳入商用范围；实时 PBL 导师仍不做）」 |
| `README.md:7,9`              | 技术文档索引处增加 `docs/COMMERCIAL_PLAN.md` 链接（与 `IMPLEMENTATION_STATUS.md`、`docs/REFACTOR_PLAN.md` 并列），使商用计划在根 README 可发现                                                                                                                                                                          |
| `CHANGELOG.md`               | 每个阶段收尾都追加一节（日期 + 改动清单 + 验证命令与输出结论）。P0 这节要写明"删除了哪些 demo 文件/文案"与"迁移 009 不可逆"，因为它是唯一无法 `git revert` 的一步                                                                                                                                                       |

### 4.6 P0 验收

1. `rm -rf backend/data` 后不带任何环境变量启动 → 进程以明确错误退出，错误文本包含 `BOOTSTRAP_ADMIN_EMAIL`；`backend/data/` 下不出现 `bootstrap-credentials.txt`（`ls` 证据）。
2. 设置 `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD`（≥12 位）启动 → 只创建一个账号、一个租户，`SELECT count(*) FROM courses` 为 0，审计表无「初始化示例数据」。
3. `pnpm verify` 全绿，且 `git diff` 中 `backend/tests/backend.test.ts` 的改动只允许三类：3 处 `initialize` 调用加 `{seed}`、`config` 对象去掉 `seedDemo`、`:385` 的 `/尚未开放/` 改为 `/不支持该互动形式/`（见 4.4 末行）——其中**业务断言行仅 `:385` 一处**；`backend/tests/local-backup.test.ts:90` 的迁移数组断言改为连续性断言（见 4.2 第 4 点）。
4. 浏览器实测：管理端登录页邮箱为空、无 `login-dev-note`；帮助面板无「后期/尚未完成/仍需验收」字样（`grep -rn "尚未完成\|安排在后期\|仍需验收\|bootstrap-credentials" admin/src learner/src frontend/src backend/src` 无输出）。
5. 迁移 009 在含演示数据的库上执行一次后：`SELECT count(*) FROM tenants` 为 1，`fujian`/`haichuan` 的所有表计数为 0，`accounts` 只剩新管理员；重启进程不报错（迁移幂等）。

### 4.7 回滚

迁移 009 不可逆 → 回滚方式为「恢复执行前的数据库备份」；这一步必须在 P6 的备份脚本可用后对生产实例执行（开发库直接删 `backend/data` 重建）。其余为文件删除与文案替换，`git revert` 即可。

## 5. P1 · 语音对练：TTS + ASR + 音色 + 评分（13 天）

### 5.1 架构总览

```text
H5/PC 训练页（按住说话）
   │ 1. POST /api/learn/training/:id/utterances  (multipart 音频, clientMessageId)
   ▼
[存储抽象] ──► S3 / DATA_DIR  (audio_assets, sha256 去重)
   │ 2. ASR（租户 provider → 平台默认）→ transcript + words[] + confidence
   │ 3. 指标计算（语速/停顿/填充词/置信度/完成度）→ training_messages.metrics
   ▼
4. POST /api/learn/training/:id/replies  (messageId)
   │ LLM（复用 backend/src/ai-provider.ts 的加密与固定解析传输）
   │ TTS（同一 provider 解析链）→ 音频写入对象存储
   ▼
5. GET /api/learn/audio/:assetId (Range, private) → <audio> 播放
```

不做实时流式；每条录音上限 **60 秒 / 8 MB**，超出直接 400 并提示重录。

### 5.2 数据模型（迁移 010）

`backend/migrations/010_voice.sql`：

```sql
-- tenants.settings 已在 009 创建（P1/P2 共用同一容器）。
CREATE TABLE IF NOT EXISTS voice_provider_settings (
 tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
 tts_base_url TEXT, tts_model TEXT, tts_voice TEXT, tts_format TEXT NOT NULL DEFAULT 'mp3',
 tts_speed REAL NOT NULL DEFAULT 1.0 CHECK(tts_speed BETWEEN 0.5 AND 2.0),
 tts_volume REAL NOT NULL DEFAULT 1.0 CHECK(tts_volume BETWEEN 0 AND 2.0),
 asr_base_url TEXT, asr_model TEXT, asr_language TEXT NOT NULL DEFAULT 'zh',
 encrypted_key TEXT,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audio_assets (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
 kind TEXT NOT NULL CHECK(kind IN ('recording','tts')),
 sha256 TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
 duration_ms INTEGER, storage_key TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ,
 UNIQUE(tenant_id,sha256)
);
CREATE INDEX IF NOT EXISTS audio_assets_expiry ON audio_assets(expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'text';
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS ai_persona JSONB;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS auto_score JSONB;
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS speaker TEXT NOT NULL DEFAULT 'learner';
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS audio_asset_id TEXT REFERENCES audio_assets(id);
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS transcript TEXT;
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS metrics JSONB;
CREATE TABLE IF NOT EXISTS usage_events (
 id BIGSERIAL PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
 category TEXT NOT NULL CHECK(category IN ('llm','tts','asr')),
 provider TEXT NOT NULL, model TEXT, characters INTEGER NOT NULL DEFAULT 0,
 audio_ms INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_tenant_month ON usage_events(tenant_id,category,created_at DESC);
CREATE INDEX IF NOT EXISTS training_messages_session ON training_messages(tenant_id,session_id,created_at);
INSERT INTO schema_migrations(version) VALUES(10) ON CONFLICT DO NOTHING;
```

`bootstrap.ts:9` 迁移数组同步追加 `010_voice.sql`。

### 5.3 密钥与供应商解析

1. 把 `backend/src/ai-provider.ts:19-40` 的 `encryptionKey` / `seal` / `unseal` 抽到新文件 `backend/src/crypto.ts`，导出 `sealSecret(config, aad, value)` / `unsealSecret(config, aad, value)`；`ai-provider.ts` 改为导入（行为与 AAD=tenantId 不变）。平台级密钥用 AAD `'platform'`。
2. 新增 `backend/src/voice/provider.ts`：
   - `type VoiceProvider = { tts?: {baseUrl,model,voice,format,speed,volume,apiKey,source}; asr?: {baseUrl,model,language,apiKey,source} }`
   - `resolveVoiceProvider(db, config, tenantId)`：租户行存在且字段完整 → `source:'tenant'`；否则读 `PLATFORM_TTS_*` / `PLATFORM_ASR_*` → `source:'platform'`；都没有 → `HttpError(503,'VOICE_NOT_CONFIGURED','请先在管理端配置语音服务')`。
3. 新增 `backend/src/voice/openai-compatible.ts`：`synthesize()` 走 `POST {base}/audio/speech`（`response_format` 由 `tts_format` 决定），`transcribe()` 走 `POST {base}/audio/transcriptions`（`response_format=verbose_json` 取 `segments[].words[]`）。**传输层复用 `ai-provider.ts` 的 DNS 固定解析、不跟随重定向、响应体积上限、超时与错误分类**——把该传输抽成 `backend/src/outbound.ts`（`postJson` 与 `postMultipart`），AI 与语音共用；错误码复用 `AI_*`，映射为 `VOICE_AUTH_FAILED` / `VOICE_TIMEOUT` / `VOICE_UPSTREAM_ERROR`。
4. 新增 `backend/src/voice/dashscope.ts`：阿里云 DashScope 兼容模式（同为 OpenAI 协议，差异在音色清单与 `format`），只覆盖一个国内供应商以证明适配层不是"只支持 OpenAI"。腾讯云/讯飞**本期不实现**，在 `voice/provider.ts` 留 `registerAdapter()` 注册点与接口注释。
5. 音色清单 `backend/src/voice/voices.ts`：`{providerId, voices:[{id,label,language,gender,tags}]}`；未知 provider 返回空数组，前端显示「由供应商决定，请填写音色 ID」输入框（不伪造清单）。

### 5.4 存储抽象（D7）

新增 `backend/src/storage.ts`：

```ts
export type BlobStore = {
  put(key, bytes, mime): Promise<void>;
  get(key, range?): Promise<{ bytes; size }>;
  delete(key): Promise<void>;
  kind: 's3' | 'local';
};
export async function openBlobStore(config): Promise<BlobStore>;
```

- 配置：`S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`S3_FORCE_PATH_STYLE`；任一缺失 → 本地实现（`DATA_DIR/objects/{key}`），日志打印 `storage: local`。
- 新依赖：`@aws-sdk/client-s3`（后端 `dependencies`，版本锁定）。
- key 规则：`voice/{tenantId}/{sha256.slice(0,2)}/{sha256}.{ext}`；`course_assets` **本期不迁移**（保持 `DATA_DIR/assets`），仅在 P6 备份清单中一起纳入。
- `GET /api/learn/audio/:assetId` 与 `GET /api/admin/audio/:assetId`：鉴权复用训练会话归属（`training_messages.audio_asset_id → session.member_id`）或租户管理权限；支持 Range（复用 `course-assets.ts:53-60` 的逻辑），`cache-control: private, max-age=86400`，`x-content-type-options: nosniff`。

### 5.5 后端 API

| 方法/路径                                         | 权限       | 行为                                                                                                                                                                |
| ------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /api/tenants/:tenantId/voice/provider`       | 企业管理员 | 保存租户覆盖配置；`If-Match` revision；apiKey 缺省则保留旧密文（同 `ai-provider.ts:99-101` 的语义）                                                                 |
| `GET /api/tenants/:tenantId/voice/provider`       | 企业管理员 | 返回 `{source, tts:{baseUrl,model,voice,format,speed,volume,hasKey}, asr:{...}}`，**不返回密钥**                                                                    |
| `POST /api/tenants/:tenantId/voice/test`          | 企业管理员 | TTS 合成「连接验证」4 字 + ASR 回传同一段音频；返回 `{tts:{ok,latencyMs,bytes},asr:{ok,latencyMs,text}}`                                                            |
| `GET /api/tenants/:tenantId/voice/voices`         | 企业管理员 | 音色清单（含 `source`）                                                                                                                                             |
| `POST /api/tenants/:tenantId/voice/preview`       | 企业管理员 | `{text?,voice?,speed?}` → 返回 `assetId` 与播放地址，用于试听；限流 30/天/租户                                                                                      |
| `PUT /api/tenants/:tenantId/voice/settings`       | 企业管理员 | `{enabled,retentionDays,autoPassScore,weights:{content,pronunciation,fluency}}` 写入 `tenants.settings.voice`                                                       |
| `POST /api/learn/training/:id/utterances`         | 学员本人   | multipart 单文件 + `clientMessageId`；幂等（同 id 同 sha256 返回原结果，不同则 409）；返回 `{messageId,transcript,transcriptConfidence,metrics,assetId,durationMs}` |
| `POST /api/learn/training/:id/replies`            | 学员本人   | `{messageId}` → 调 LLM 生成客户回复，再 TTS 合成；返回 `{reply:{id,text,audioAssetId,audioUrl}}`；幂等（同 messageId 已有回复直接返回）                             |
| `GET /api/learn/training/:id`                     | 学员本人   | 消息结构扩展为 `{id,speaker,text,audioAssetId,transcript,metrics,created_at}`；AI 回复也在此返回                                                                    |
| `POST /api/learn/training/:id/score`              | 学员本人   | 生成 `auto_score`（`{content:{score,breakdown},pronunciation,fluency,total,summary}`）；重复调用覆盖未提交的初评                                                    |
| `POST /api/learn/training/:id/recordings/purge`   | 学员本人   | 删除本会话录音资产（保留转写与指标），写审计；供 D8 自助删除                                                                                                        |
| `POST /api/tenants/:tenantId/training/:id/review` | 企业管理员 | 现有接口，`evaluation` 增加 `{scoreAdjustment,confirmedAutoScore}`；不改完成判定语义                                                                                |
| `GET /api/tenants/:tenantId/usage`                | 企业管理员 | 本月 `llm/tts/asr` 用量与配额余量（P1 只读报表，配额拦截在 P3）                                                                                                     |

**并发与幂等**：`utterances` 与 `replies` 均在 `training_sessions ... FOR UPDATE` 事务内校验 `status='active'`；同一 session 天然串行。ASR/TTS 的网络调用放在事务外，先落 `audio_assets` + `training_messages`（`metrics` 为空），再补写转写，失败时保留音频与 `transcript:null`，前端可点「重试识别」。**不允许**一次请求同时做 ASR + LLM + TTS 三段外部调用（超时叠加会突破 90s 网关）。

**接线（容易漏）**：`registerTrainingRoutes(app, db)` 现在只有两个参数（`learning/index.ts:21`、`training.ts:36`），而语音要读 `Config`（平台密钥、`DATA_DIR`、超时）。改法：`registerTrainingRoutes(app, db, config)` → `registerLearning(app, db, config)` → `app.ts:35` 传 `config`；`learning/index.ts:19-21` 三处调用同步。`backend/tests/backend.test.ts:26` 的 `buildApp(db,config)` 已传 config，不受影响。

**消息映射**：`messagesOf()`（`training.ts:27-34`）现在 `SELECT id,text,created_at`。改为 `SELECT id,text,created_at,speaker,audio_asset_id,transcript,metrics`，并在返回前把 `audio_asset_id` 映射为 `audioUrl:'/api/learn/audio/'+id`（无则 `null`）——**不要**在列表里返回裸 assetId 之外的存储 key。

**必须处理的边界**：

1. **ASR 返回空转写**：`training_messages.text` 是 `NOT NULL`（`001_initial.sql:88`）。空结果时写 `text='（语音，未识别）'` 并置 `transcript=NULL`，响应带 `needsRetry:true`；不得用空串插入，也不得让该条进入评分（评分时跳过 `transcript IS NULL` 的消息并在 `auto_score` 里标注「N 条未识别，未计入」）。
2. **长录音**：60 秒后前端自动停止上传，服务端再按 `duration_ms > 65000` 兜底拒绝，防止客户端被绕过。
3. **重复提交**：同一 `clientMessageId` + 相同 `sha256` 直接返回首次结果（幂等），不同 `sha256` 返回 409「消息 ID 重复」——与现有 `training.ts:57-63` 的语义一致。
4. **训练已结束**：`status!=='active'` 时返回 409，不产生音频资产（避免"结束后还能继续录"绕过评价流程）。
5. **权限撤销中途**：`recordCourse()` 在每次上传前调用（现有 `training.ts:56`），撤权后立刻 404。
6. **ASR 置信度全为 0（静音/噪音）**：`metrics.confidence < 0.3` 时前端提示「未听清，请重录」，不进入 LLM 回复，避免模型基于噪音生成无关对话。

### 5.6 指标与评分（D3）

`backend/src/voice/metrics.ts`（纯函数，可单测）：

| 指标       | 计算                                                                 | 数据来源             |
| ---------- | -------------------------------------------------------------------- | -------------------- |
| 语速       | 有效字数 / 说话时长 × 60                                             | `words[]` 首尾时间戳 |
| 停顿       | 相邻词间隔 > 400ms 的次数与总时长                                    | `words[]`            |
| 填充词     | 「呃/啊/嗯/那个/就是/这个」计数与密度                                | `transcript` 正则    |
| 识别置信度 | `words[].confidence` 均值（无则用 `segments[].no_speech_prob` 反推） | ASR                  |
| 完成度     | rubric 关键点命中率（由 LLM 判定后返回布尔数组）                     | LLM                  |
| 时长合规   | `duration_ms` 与课程 `objective` 期望语速偏差                        | `audio_assets`       |

评分公式（权重来自 `tenants.settings.voice.weights`，默认 `content 0.6 / pronunciation 0.2 / fluency 0.2`，三项权重之和必须为 1，保存时校验）：

- `content` = LLM 按 `course.rubric` 打 0–100 并返回逐项 `breakdown`；**完成度（rubric 关键点命中率）作为 `content` 的组成部分**，不单独计权，避免权重口径重复；
- `pronunciation` = 置信度 × 100（无词级置信度时该项置 null 并从总分中剔除，**不伪造分数**）；
- `fluency` = 语速落在 160–260 字/分得满分，线性衰减；每两次停顿扣 2 分，填充词密度 >5% 每 1% 扣 3 分；
- 总分 = 各有效项加权后按剩余权重归一化（例如 pronunciation 缺失时，总分 = (0.6·content + 0.2·fluency) / 0.8），得分保留整数。

`auto_score` 只作初评。完成判定仍由管理员 `review` 决定；租户可设 `autoPassScore`，当 `total ≥ autoPassScore` 时前端显示"已达自动通过线，等待管理员确认"，**不自动把 session 置为 completed**（避免无人复核的合规风险）。

### 5.7 前端

**共享组件**：新增 `packages/classroom-ui/src/voice-recorder.tsx` + `voice.css`：

- 能力探测：`navigator.mediaDevices?.getUserMedia` 存在且 `window.isSecureContext`；否则按钮置灰并提示「当前访问方式不支持录音，请使用 HTTPS」。
- 格式协商：依次尝试 `audio/webm;codecs=opus` → `audio/webm` → `audio/mp4`（iOS Safari/WebView）→ 不支持则退回文字输入。
- 交互：按住录音（`pointerdown`/`pointerup` + 触摸取消）、松手即上传；录音中显示波形占位与剩余秒数（60s 自动停止并上传）；上传中禁用；失败可重试且不丢录音（内存保留 `Blob`）。
- 首次录音前弹一次性告知（`localStorage` 标记 + 租户 `retentionDays` 文案 + 「我的录音可在复盘页删除」），符合 D8。

**接入位置**：

| 文件                                                             | 改动                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/src/training-page.tsx`                                 | 现有纯文本 composer 变为「按住说话 / 键盘输入」双模；AI 消息气泡增加播放按钮（服务端 TTS 音频）；复盘页 `speech` 页签显示每条录音的转写 + 语速/停顿/填充词 + 播放                                                                                                                                                                                                                  |
| `learner/src/workflows.tsx:706-809`                              | 同上；`speak()`（720-739）改为优先播放服务端 TTS，失败再回落 `speechSynthesis`                                                                                                                                                                                                                                                                                                     |
| `learner/src/pages.tsx:802`、`frontend/src/training-page.tsx:23` | 文案替换为真实能力描述                                                                                                                                                                                                                                                                                                                                                             |
| `packages/learner-client/src/api.ts`                             | 新增 `sendUtterance(id, blob, clientMessageId)`、`requestReply(id, messageId)`、`scoreTraining(id)`、`purgeRecordings(id)`                                                                                                                                                                                                                                                         |
| `packages/learner-client/src/transport.ts`                       | 现在 `request()` 固定 `JSON.stringify(body)`（`:26,29`），**必须新增 `upload(path, formData, {timeoutMs})` 方法**：不发 `content-type`（交给浏览器设 boundary），保留 `x-ola-client` / `x-ola-context` / `x-csrf-token` 三个头与 `CSRF_REFUSED` 重试逻辑（`:32-41`），并对上传单独放宽 30s 超时                                                                                    |
| `packages/learner-client/src/types.ts`                           | `Training` 消息结构扩展（`speaker`/`transcript`/`metrics`/`audioUrl`）                                                                                                                                                                                                                                                                                                             |
| `admin/src/review-panel.tsx:39`                                  | 训练评价页：逐条播放录音、显示转写与指标、展示 AI 初评与 rubric 明细、管理员可采纳/修改分数                                                                                                                                                                                                                                                                                        |
| `admin/src/voice-settings-panel.tsx`（新增）                     | 语音服务配置页：来源标识（平台默认/企业自有）、TTS 地址/模型/音色/语速/音量/格式、ASR 地址/模型/语言、保存、验证、试听；**直接沿用 `admin/src/ai-provider-panel.tsx` 的交互范式**（`Forbidden` 分支、`hasKey` 留空保留密钥、保存后「验证已保存配置」按钮、`onBusyChange` 上报）；入口挂在 `admin/src/settings-panel.tsx:49-51` 的「服务能力」卡片旁与 `admin/src/App.tsx` 的路由表 |
| `admin/src/api.ts`                                               | 新增 voice 相关调用                                                                                                                                                                                                                                                                                                                                                                |
| `admin/src/styles.css`                                           | `.voice-*` 样式（与现有 `.surface`/`.field` 一致）                                                                                                                                                                                                                                                                                                                                 |

**App 宿主**：`frontend/APP_EMBEDDING.md` 增加「麦克风」小节——iOS 需 `NSMicrophoneUsageDescription`，Android 需 `RECORD_AUDIO`；WebView 必须 `setMediaPlaybackRequiresUserGesture(false)` 且允许 `getUserMedia`（`onPermissionRequest` 放行 `RESOURCE_AUDIO_CAPTURE`）；H5 侧新增 `capabilities:["microphone"]` 声明，宿主未声明时页面提示「当前 App 版本不支持录音，请更新或使用键盘输入」。

### 5.8 留存与清理（D8）

- `tenants.settings.voice.retentionDays` 默认 90；写入 `audio_assets.expires_at`。
- 新增 `backend/src/voice/retention.ts`，在 `server.ts` 内以 `setInterval(6h)` 启动（与 `authoring.ts:174-177` 的 worker 同为进程内任务）：删除过期 `recording` 资产（对象存储 + 行 + 置 `training_messages.audio_asset_id=NULL`），TTS 资产按 `30 天` 清理且不依赖会话；单次最多 500 条，记录日志。
- 删除审计：`audit_logs` 新增动作文案「清理过期录音」「学员删除录音」，`target` 只写 assetId 前 8 位，不写转写内容。

### 5.9 P1 验收

1. **供应商契约测试**（`backend/tests/voice.test.ts`，仿 `ai-provider.test.ts` 的本地 fixture server）：TTS 返回 mp3 字节流、429、500、超时、响应过大五种路径；ASR 返回 `verbose_json`、无 `words`、`no_speech_prob` 高、401 四种路径。断言错误码与用户文案。
2. **指标单测**（`backend/tests/voice-metrics.test.ts`）：给定 4 组 fixture 词级时间戳（正常 200 字/分、过慢 90 字/分、含 6 次停顿、含 5 个填充词），断言四项指标与 `fluency` 分数，误差 < 0.5。
3. **端到端（真实密钥）**：配置 DashScope 或 OpenAI 真实 TTS/ASR，跑 5 句中文（含数字、专有名词、长句）：
   - ASR 字错率 < 15%（人工比对）；
   - TTS 首字节 < 3s、整段 < 8s；
   - 音频在 H5 `<audio>` 与 PC 播放器可播、可拖动进度（Range 206）。
4. **界面**：H5 与 PC 各完成一次「录音 → 转写 → AI 回复播放 → 结束 → 复盘播放录音」全流程；管理端评价页能听到录音并看到 AI 初评分。
5. **降级**：拒绝麦克风权限、断网、ASR 超时、TTS 失败四种情况下，页面均给出明确提示且文字输入仍可用；不得出现空白气泡或假分数。
6. **权限**：另一企业管理员访问该 `audioAssetId` → 404；同企业其他学员 → 404；停用成员 → 401。
7. **留存**：把 `retentionDays` 改为 0 后触发清理任务 → 资产行与对象消失，`training_messages` 保留转写。
8. `pnpm verify` 全绿。

### 5.10 回滚

- 配置开关：`tenants.settings.voice.enabled=false` 立即让训练页回到文字模式（服务端 `utterances` 返回 409 并附提示），无需回退代码。
- 迁移 010 只增列增表，旧版本后端可继续运行（`ADD COLUMN` 带默认值）；回退镜像即可，不需要回滚 SQL。

## 6. P2 · 认证与账号生命周期（10 天）

### 6.1 阶段 A：首登强制改密 + 密码重置（2.5 天）

迁移 `011_auth_lifecycle.sql`（`must_change_password` 已在 009 创建，此处用 `IF NOT EXISTS` 重复声明，两处独立幂等；`sso_states` 供 6.4 使用，一并建在此处）：

```sql
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS password_resets (
 token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
 expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_expiry ON password_resets(expires_at);
CREATE TABLE IF NOT EXISTS totp_secrets (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id),
 secret TEXT NOT NULL, confirmed_at TIMESTAMPTZ, recovery_hashes JSONB NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS sso_configs (
 tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
 issuer TEXT NOT NULL, client_id TEXT NOT NULL, encrypted_secret TEXT NOT NULL,
 allowed_domains JSONB NOT NULL DEFAULT '[]', enabled BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sso_states (
 state_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
 nonce TEXT NOT NULL, code_verifier TEXT NOT NULL, redirect_to TEXT,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sso_states_expiry ON sso_states(expires_at);
CREATE TABLE IF NOT EXISTS member_invites (
 token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, member_id TEXT NOT NULL,
 email TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ,
 invited_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,member_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES members(tenant_id,id)
);
-- 会话列表需要来源与活跃时间；sessions 现在只有 token_hash/account_id/tenant_id/csrf/expires/created。
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
INSERT INTO schema_migrations(version) VALUES(11) ON CONFLICT DO NOTHING;
```

**接口**（`backend/src/auth.ts` 扩展，或拆到 `backend/src/auth/` 子目录以匹配 `learning/` 的既有风格）：

| 路径                                    | 说明                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/auth/login`                  | 增加：`locked_until > now()` → 423 `ACCOUNT_LOCKED`（带剩余秒数）；失败累加 `failed_attempts`，达 5 次置 `locked_until=now()+15min` 并审计；成功清零；`must_change_password` 时返回 `{ok,csrf,mustChangePassword:true}`，后续非改密接口由 preHandler 拦截为 403 `PASSWORD_CHANGE_REQUIRED` |
| `POST /api/auth/password`               | 现有接口；成功写 `password_changed_at` 并清 `must_change_password`                                                                                                                                                                                                                         |
| `POST /api/auth/forgot-password`        | 邮箱存在则生成 32 字节 token（只存 sha256）、有效期 30 分钟、发信；**无论存在与否都返回 `{ok:true}`**；限流 5/小时/邮箱+IP                                                                                                                                                                 |
| `POST /api/auth/reset-password`         | `{token,password}`；命中且未用且未过期 → 改密、删全部会话、置 `must_change_password=false`、审计                                                                                                                                                                                           |
| `GET /api/auth/sessions`                | 当前账号全部会话：`{id:前8位,created_at,last_seen_at,ip,user_agent,current}`                                                                                                                                                                                                               |
| `POST /api/auth/sessions/revoke-others` | 删当前会话以外的记录                                                                                                                                                                                                                                                                       |
| `DELETE /api/auth/sessions/:id`         | 按前 8 位前缀匹配（避免暴露完整 hash），只能删自己的                                                                                                                                                                                                                                       |

**`last_seen_at` 的写法**：不要在每次请求里 `UPDATE sessions`（会给每个读请求加一次写，直接打掉 P4 的性能目标）。改为在 `authenticate()` 里用单条 `UPDATE sessions SET last_seen_at=now() WHERE token_hash=$1 AND last_seen_at < now()-interval '5 minutes'`，只在超过 5 分钟时更新；`sessions` 已有 `expires_at` 索引，无需再加。

**强制改密不能把人锁死**：`must_change_password=TRUE` 时 preHandler 只放行 5 个路径——`/api/auth/me`（前端需要它判断状态）、`/api/auth/password`（改密本身）、`/api/auth/logout`、`/api/auth/sessions`（查看自己的登录设备）、`/api/auth/sessions/revoke-others`；其余 `/api/` 一律 403 `PASSWORD_CHANGE_REQUIRED`。放行列表漏掉 `logout` 会导致「不能改密、也不能退出」的死局，漏掉 `me` 会让前端无限重定向。

**匿名路由必须登记**：`backend/src/auth.ts:35` 的 preHandler 白名单现在只有 `/api/health` 与 `/api/auth/login`，其余 `/api/` 一律强制 `authenticate()`。P2 新增的 `/api/auth/forgot-password`、`/api/auth/reset-password`、`/api/auth/invites/:token`、`/api/auth/invites/:token/accept`、`/api/auth/sso/:tenantId/start|callback` 全部必须显式加入该白名单（否则未登录用户直接 401，功能永远走不通）；P3 的 `GET /api/widget/:token` 同理。**白名单必须按精确路径或前缀匹配列表实现，不能用 `startsWith('/api/auth/')` 一把梭**——那会顺带放行 `/api/auth/me`、`/api/auth/password`、`/api/auth/sessions`。

**通知层**：`backend/src/notify/` — `smtp.ts`（新依赖 `nodemailer`）、`sms.ts`（阿里云/腾讯云短信签名，用 `node:http` 手写签名，不引 SDK）、`index.ts` 统一 `sendMail`/`sendSms`。开发环境（`NODE_ENV!=='production'` 或未配 SMTP）写 `DATA_DIR/outbox/*.eml|*.json` 并 `console.info` 一行摘要（不含 token）。模板：`templates/password-reset.ts`、`templates/member-invite.ts`，中文字符串集中管理。

**前端**：

- `admin/src/session.tsx` 增加「忘记密码」链接与 `ForgotPasswordDialog`；`mustChangePassword` 时渲染 `ChangePasswordGate` 而非主界面（`admin/src/session.tsx:10-11` 的 `SessionGate` 分支处插入）。
- 学员端登录表单在 `learner/src/App.tsx:160-210`（邮箱+密码+「账号由企业管理员开通」提示，`:206`）；H5 端在 `frontend/src/portal.tsx:217-260`（不是 `restored-pages.tsx`——那里只有退出登录）。两端各自加「忘记密码」入口与重置页，不在 P2 抽共享组件（P5 再统一空态/表单）。
- **登录响应要扩字段**：`POST /api/auth/login` 现在只回 `{ok,csrf}`（`backend/src/auth.ts:51`），P2 追加 `mustChangePassword`、`lockedUntil`（仅错误时）；`packages/learner-client/src/api.ts:23-30` 的 `login()` 与 `admin/src/api.ts:11` 都要读该字段。

### 6.2 阶段 B：成员邀请（2 天）

| 变更                                             | 细节                                                                                                                                                                                                                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 迁移                                             | 并入 011（见上）：`member_invites(token_hash PK, tenant_id, member_id, email, expires_at, accepted_at, invited_by, created_at)`，`UNIQUE(tenant_id,member_id)` 只允许一个邀请；`member_invites` 不存 `role`/`department`——角色与部门在成员创建时已确定，邀请只负责绑定账号 |
| `POST /api/tenants/:tenantId/members/:id/invite` | 管理员为无账号成员发邀请（替代现在 `POST .../account` 手填密码）；7 天有效；返回 `{sent:true}`，不返回 token                                                                                                                                                               |
| `GET /api/auth/invites/:token`                   | 返回 `{tenantName,memberName,email}` 供设置密码页展示                                                                                                                                                                                                                      |
| `POST /api/auth/invites/:token/accept`           | `{password}` → 建账号、绑定 member、置 `must_change_password=false`、发会话                                                                                                                                                                                                |
| 保留                                             | 现有 `POST .../members/:id/account` 保留但标记为「管理员代设密码」，仅 `platformAdmin` 或企业管理员可用，且强制 `must_change_password=TRUE`                                                                                                                                |
| 前端                                             | `admin/src/App.tsx` 成员行增加「邀请加入」；新页面 `/invite/:token`（三端共用路径，落在各自 hash 路由）                                                                                                                                                                    |

### 6.3 阶段 C：MFA（2 天）

| 变更 | 细节                                                                                                                                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TOTP | `backend/src/auth/totp.ts`：`node:crypto` HMAC-SHA1、30s 窗口、±1 步容差、`base32` 编解码自写（不引依赖）；`otpauth://` URL 与二维码由前端 `qrcode` 渲染（新增前端依赖）或直接展示密钥文本（无依赖，先做文本 + 复制） |
| 接口 | `POST /api/auth/totp/enroll`（返回 secret + recovery codes，明文只返回一次）、`POST /api/auth/totp/confirm`、`POST /api/auth/totp/disable`（需密码）、登录第二步 `POST /api/auth/login/totp`                          |
| 策略 | `tenants.settings.security: {requireMfa: boolean, mfaGraceDays}`；企业管理员可强制，宽限期内每次登录提示                                                                                                              |
| UI   | `admin/src/security-panel.tsx`（企业策略 + 个人二次验证）                                                                                                                                                             |

### 6.4 阶段 D：SSO（2.5 天，最后做）

OIDC 授权码 + PKCE，手写实现（`node:http`，不引 SDK）：
`GET /api/auth/sso/:tenantId/start` → 302 到 IdP（`state`/`nonce` 存 `sso_states` 表，5 分钟过期）→ `GET /api/auth/sso/:tenantId/callback` 校验 `state`、换 token、验 `id_token`（RS256，`jose` 新依赖，或复用 `node:crypto` 手写 JWK 验签——**倾向引 `jose`，手写验签风险高于收益**）→ 按 `email` 匹配成员，未匹配则拒绝并提示联系管理员。

`admin/src/sso-panel.tsx`：issuer/clientId/secret/允许域名/启用开关；`POST /api/auth/sso/:tenantId/test` 只校验 discovery 文档可达。

**边界**：本期只保证与一个真实 IdP（Keycloak 或 Authing，二选一，由部署方提供）联调通过；不支持 SAML。

### 6.5 平台管理员控制台（并入 P2，1 天，与 D 阶段并行，不额外增加日历天）

现状只有 `POST /api/platform/tenants`（`backend/src/admin.ts:40`），没有任何界面。新增：

| 变更 | 细节                                                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 接口 | `GET /api/platform/tenants`（列表 + 成员数/课程数/最近登录）、`POST /api/platform/tenants/:id/suspend`、`GET /api/platform/usage`（跨租户用量） |
| 前端 | `admin/src/platform-panel.tsx`，仅 `platformAdmin` 可见（`Identity.platformAdmin` 已存在，`admin/src/api.ts:3`）                                |
| 隔离 | 平台管理员查看租户列表但不自动获得该租户内容；查看内容仍需 `switch-tenant` 且必须是该租户成员——保持现有 `authenticate()` 的成员校验语义         |

### 6.6 P2 验收

1. 空库 + 环境变量首启 → 登录 → 被强制跳改密 → 改密后进入工作台；`accounts.must_change_password` 为 false。
2. 连续 5 次错密码 → 第 6 次返回 `ACCOUNT_LOCKED` 且带剩余时间；15 分钟后可登录；`audit_logs` 有 5 条失败记录（不含密码）。
3. 忘记密码：开发环境下 `DATA_DIR/outbox/` 出现邮件，取链接 → 重置 → 旧会话全部失效（旧 cookie 调 `/api/auth/me` 返回 401）。
4. 邀请成员：管理端邀请 → 邮件链接 → 设置密码 → 学员登录可看到自己的任务；同一邀请二次使用返回 409。
5. 会话管理：两个浏览器登录 → A 踢出其他会话 → B 立即 401。
6. MFA：开启后登录需验证码；错误验证码 5 次锁定；恢复码可用一次且不可重用。
7. SSO：与真实 IdP 完成一次登录；`state` 重放与 `email` 未匹配均被拒绝并给出明确提示。
8. 安全断言：`/api/auth/forgot-password` 对存在/不存在邮箱返回体与耗时一致（测试断言同一 JSON 与 `latency < 2×` 粗判）；令牌在库中只有 sha256。
9. `pnpm verify` 全绿；新增测试 `backend/tests/auth-lifecycle.test.ts`、`backend/tests/invites.test.ts`、`backend/tests/totp.test.ts`、`backend/tests/sso.test.ts`（SSO 用本地 fake IdP）。

### 6.7 回滚

全部为新增表与新增列；`tenants.settings.security.requireMfa=false` 可即时关闭强制 MFA；SSO 按租户 `enabled` 开关关闭即回落密码登录。不做破坏性变更。

## 7. P3 · 生产安全与运维（5 天）

### 7.1 真实 IP 与分层限流

| 文件                                         | 改动                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend/src/config.ts`                      | 新增 `trustProxy: boolean`（`TRUST_PROXY=1` 开启），默认 false；生产环境未开启时启动日志打印一行警告（**不能默认开启**：直连部署下伪造 `X-Forwarded-For` 就能绕过限流）              |
| `backend/src/app.ts:22`                      | `trustProxy: config.trustProxy`；同时把 `helmet.contentSecurityPolicy` 从 `false` 改为配置对象（见 7.3）                                                                             |
| `backend/src/app.ts:23`                      | 限流 `keyGenerator: (req) => req.actor?.accountId ?? req.ip`，`max:600/1min` 保持全局                                                                                                |
| `compose.yaml`                               | backend 增加 `TRUST_PROXY=1`                                                                                                                                                         |
| `admin/nginx.conf:9`、`learner/nginx.conf:9` | 已有 `X-Forwarded-For $proxy_add_x_forwarded_for`，保留；补 `proxy_set_header X-Real-IP $remote_addr;` 与 `proxy_http_version 1.1;`                                                  |
| `frontend/nginx.conf:8-14`                   | **只设了 `Host` 与 `X-Forwarded-Proto`，没有 `X-Forwarded-For`**（已核对）。必须补 `X-Real-IP` + `X-Forwarded-For $proxy_add_x_forwarded_for`，否则 H5 侧所有请求共享 nginx 容器地址 |

**分路由限流**（沿用 `auth.ts:45` 的 `config.rateLimit` 写法）：登录 10/min/IP、忘记密码 5/hour、语音上传 20/min/成员、语音试听 30/day/租户、AI 制课启动 5/min/租户、TTS+ASR 合并月度配额（见 7.2）。

### 7.2 用量与配额（承接 P1 的 `usage_events`）

- `backend/src/usage.ts`：`record(tx, {tenantId,category,provider,model,characters,audioMs,tokens})`；在 ASR/TTS/LLM 调用成功后写一行。
- 配额：`tenants.settings.voice.monthlyMinutes`（默认 600 分钟）、`llm` 不设硬限只报表。
- 超限行为：`HttpError(429,'VOICE_QUOTA_EXCEEDED','本月语音额度已用完，请联系企业管理员')`；**不静默降级**。
- 管理端 `admin/src/usage-panel.tsx`：本月卡片 + 明细表 + 导出 CSV。

### 7.3 CSP 与安全响应头

先 `Content-Security-Policy-Report-Only` 上线两周，收集违规后转强制。指令草案：

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
media-src 'self' blob:;
font-src 'self' data:;
connect-src 'self';
frame-src 'self';
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'self';
```

保留 `style-src 'unsafe-inline'` 的理由：课件与互动组件大量使用元素级 `style` 属性（`packages/classroom-ui` 生成的内容经 DOMPurify 白名单过滤后仍带样式），去掉会整体破坏课件排版；脚本侧才是真正的 XSS 面，`script-src 'self'` 已关闭内联脚本。`blob:` 只保留在 `media-src`（录音上传前本地试听）与 `img-src`，`frame-src` 不再需要 `blob:`。

**必须验证的冲突点**：互动组件当前以 `iframe srcDoc` 渲染内联 `<script>`（`packages/classroom-ui/src/widget.tsx:20`，HTML 由 `packages/classroom-ui/src/safety.ts:39-43` 的 `sandboxHtml()` 包一层自带 CSP 的文档）。两点事实决定只能改架构、不能只调 CSP：

1. **`srcDoc` 与 `blob:` 文档都继承嵌入页面的 CSP**，内部 `<meta http-equiv="Content-Security-Policy">` 只能收紧、不能放宽。父页面一旦 `script-src 'self'`，互动组件的内联脚本会被直接拦掉。
2. 该 iframe 用 `sandbox="allow-scripts"`（无 `allow-same-origin`），文档处于**不透明源**，请求按跨站处理，`SameSite=strict` 的会话 Cookie 不会随请求发出。因此服务端渲染方案不能用 Cookie 鉴权。

**方案（唯一可行）**：

- 新增 `GET /api/widget/:token`（无需 Cookie）：`token` 为 `HMAC-SHA256(tenantId|courseId|version|sceneId|exp)` 的 base64url，5 分钟有效，服务端用 `WIDGET_SIGNING_KEY`（64 hex 环境变量，未配置时用 `AI_CONFIG_ENCRYPTION_KEY` 派生）验签后从 `course_versions.content` 取出该场景 HTML，外包与现在相同的 `sandboxHtml()` 头，返回 `text/html`，并带响应头 `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'` 与 `X-Content-Type-Options: nosniff`、`Cache-Control: private, max-age=300`。
- `Widget` 组件改为 `src={widgetUrl}`，`ref`/高度上报的 `postMessage` 逻辑不变（`event.source` 校验仍在）。
- **token 由谁签发**：`Widget` 现在只收 `{html,title}`（`packages/classroom-ui/src/widget.tsx:6`）。改为增加可选 `src?:string`；`ScenePlayer`（`player.tsx:28`）增加 `widgetSrc?:(sceneId:string)=>string|undefined` 透传。宿主页面在 `scene.type==='interactive'` 时调用 `POST /api/learn/widget-tokens {courseId,version,sceneId}`（带 Cookie 与 CSRF，走现有 `accessible()` 鉴权）拿 `{url}`，再渲染。管理端预览用 `POST /api/tenants/:tenantId/widget-tokens`（`requireContent`）。拿不到 token 时渲染现有「课件暂时无法显示」提示，不退回 `srcDoc`（否则 CSP 会静默白屏）。
- 父页面 CSP 因此只需 `frame-src 'self'`；`script-src 'self'` 可以真正关闭内联脚本。
- **`/api/widget/:token` 必须加进 `backend/src/auth.ts:35` 的 preHandler 白名单**（与 6.1 的匿名路由同批登记），否则它会被 `authenticate()` 拦成 401——这是本方案唯一的接线陷阱：token 就是鉴权本身，路由内不能再要求 Cookie。该路由还需单独配限流（60/min/IP）与 `Content-Type: text/html; charset=utf-8`。
- 发布快照里的场景 HTML 本身仍是静态内容，token 只证明"当前用户已通过服务端鉴权读取该版本"，不泄露其他租户数据（token 内含 tenantId，且签名密钥不出服务端）。

**落地状态（11-05）**：上面这套 token 方案与「服务端出 HTML + 独立 CSP」已实现，且 `Widget` 拿不到 token 时仍会退回 `srcDoc`（`packages/classroom-ui/src/widget.tsx` 的 `srcDoc` 分支未删），这一条与「不退回 `srcDoc`」的计划不一致，是转强制前必须收掉的口子——srcdoc 文档继承父页面策略，父页面一旦强制，降级分支里的组件脚本必被拦。本节的指令草案另有两处已过时：实际策略多了 `script-src-attr 'none'`（事件处理器属性不随样式一起放行）与 `report-uri /api/csp-report`，权威定义在 `backend/src/csp.ts`，三端 nginx 的文档块按 `pageCspPolicy()` 逐字符下发（由 `backend/tests/csp.test.ts` 比对）。另外核实：组件正文自带内联脚本，所以**组件文档那份** `script-src 'unsafe-inline'` 不是过渡状态而是保留项——CSP 里只要出现 nonce 或 hash，`'unsafe-inline'` 就整体失效，给自家高度上报脚本加 nonce 等于把所有组件脚本一起拦掉；该文档的实际防线是不透明源 + `default-src 'none'` + `connect-src 'none'`。

### 7.4 反向代理

三端 `nginx.conf` 统一补齐：

| 项                                           | 值                                                                                                           | 理由                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `gzip on` + `gzip_types`                     | `text/css application/javascript application/json image/svg+xml`                                             | 当前三端全无 gzip                                                                                                         |
| `proxy_read_timeout`                         | 180s（`/api/tenants/*/authoring/*`、`/api/tenants/*/knowledge/*/parse`）                                     | AI 制课与资料解析是同步请求，管理端默认 60s 会 504（`admin/nginx.conf` 当前无该指令）                                     |
| `proxy_request_buffering`                    | `on`（默认）；语音上传路径 `off`                                                                             | 大文件上传与超时                                                                                                          |
| `client_max_body_size`                       | 12m（已有），语音端点单独 10m                                                                                | 单条录音 ≤8 MB                                                                                                            |
| `/assets/` 缓存                              | 哈希文件 `~* -[A-Za-z0-9_-]{8}\.(js\|css\|woff2)$` → `expires 1y, immutable`；其余 `/assets/` → `expires 1d` | 现有 `frontend/nginx.conf:15` 把全部 `/assets/`（含 `home-banner-mobile.webp` 等非哈希图片）设成 7d，改版后客户端会拿旧图 |
| `X-Content-Type-Options` / `Referrer-Policy` | 三端补齐                                                                                                     | `frontend/nginx.conf` 有 nosniff，admin/learner 无                                                                        |
| `server_tokens off`                          | 三端                                                                                                         | 隐藏版本号                                                                                                                |

### 7.5 日志、监控、审计

- `backend/src/app.ts:22` 的 `redact` 增加 `body.currentPassword` 已存在，补 `req.headers['x-ola-bridge']`、`body.token`、`body.apiKey`、`body.encrypted_secret`。
- 新增 `GET /api/ready`（检查 DB + 存储可达）与 `GET /api/metrics`（Prometheus 文本：请求数、延迟直方图、ASR/TTS 失败计数、制课队列积压、音频资产总量）。两者都要进 `auth.ts:35` 的 preHandler 白名单（探针与抓取端不带 Cookie），并各自用 `METRICS_TOKEN` 头鉴权；未配置 token 时只允许私有网段 `req.ip`（`127.0.0.1`、`10/8`、`172.16/12`、`192.168/16`、`::1`）。`/api/ready` 未配置 token 时要能匿名访问（否则 k8s 探针失效），且只返回 `{ready:boolean}`，不泄露错误细节。
- 审计补全：模型配置变更、语音配置变更、密码重置、会话踢出、配额超限、录音删除、企业停用。

落地说明（已实现，`backend/src/ops.ts`）：

- 指标是**拉模式、进程内聚合**（`Map<'METHOD route', 计数/错误/耗时桶>`），重启即归零，定位是「看单实例是否健康」，不做长期存储；长周期趋势交给 Prometheus 自己抓。路由标签取 `req.routeOptions.url`（模板路径，不是真实 URL），因此不会把课程 ID 之类的高基数字段带进标签。
- 桶固定为 50/100/200/400/800/1500/3000 ms；业务侧另外抓三组 gauge：`ola_authoring_paused_jobs`、`ola_audio_assets_total`、`ola_voice_ms_month_total`。业务查询失败只回 `ola_metrics_partial 1`，抓取不会因业务表异常而整体 5xx——否则「数据库挂了」这件事连告警都发不出去。
- `/api/metrics` 与 `/api/ready` 都登记进匿名白名单（探针与抓取端不带 Cookie）；`/api/metrics` 限流关闭（抓取是固定频率），改由 `METRICS_TOKEN` 或私有网段收口。`/api/ready` 只回 `{ready:boolean}`，停库时 503。
- `/api/health` 扩为运维自检：`database`、`storage(s3|local)`、`mail(smtp|outbox)`、`trustProxy`、`signingKey`（只给 sha256 前 8 位，用于确认「配的是不是我预期那把密钥」，不回显原文）。

告警草案（PromQL，指标名与 `ops.ts` 一致）：

```promql
# 5xx 比例 >1%（5 分钟）
sum(rate(ola_http_errors_total[5m])) / clamp_min(sum(rate(ola_http_requests_total[5m])), 1) > 0.01
# 请求延迟 p95 > 1s（桶按 ms 记录，需按桶边界换算）
histogram_quantile(0.95, sum by (le) (rate(ola_http_duration_ms_bucket[5m]))) > 1000
# 制课暂停积压 >10
ola_authoring_paused_jobs > 10
# 语音用量接近月度配额（配额按租户配置，这里给总量趋势，超限拦截在应用层）
increase(ola_voice_ms_month_total[1h]) > 0 and ola_voice_ms_month_total > 0
# 指标抓取自身不完整（业务表查询失败）
ola_metrics_partial == 1
```

ASR/TTS 失败率目前只体现在 `ola_http_errors_total` 的语音路由上；若部署方需要单独的供应商失败率，按 `usage_events` 与审计日志另做报表，不在进程内指标里重复计数。

### 7.6 备份与恢复

现状：`backend/src/local-backup.ts` 只支持 **PGlite 目录**（manifest 里 `database:"pglite"`），逐文件 SHA-256 清单 + 拒绝覆盖 + 恢复后 `auditRestoredData` 校验迁移版本与计数。这套逻辑对生产用的外部 PostgreSQL **完全不适用**——`DATABASE_URL` 模式下 `DATA_DIR/postgres` 根本不存在。

| 场景                | 方案                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 开发/单机（PGlite） | 保持现有 `local-backup.ts`（`pnpm --filter ola-training-backend data:local`），只把 `objects/`（P1 新增的音频目录）纳入归档                                                                                                                                                                                                                |
| 生产（PostgreSQL）  | 新增 `backend/src/pg-backup.ts` + `scripts/pg-backup.ts`：`pg_dump --format=custom` → 与对象存储/DATA_DIR 的 files、assets、objects 合成一个包 → 记录 `schema_migrations` 最大版本号与各表行数 → 输出 `ola-pg-manifest.json`。恢复用 `pg_restore --clean --if-exists`，恢复后必须校验三件事：迁移版本号一致、行数一致、全文件 SHA-256 一致 |
| 加密                | 两种场景都用 `age`（或 GPG，脚本探测可用性）；**缺失时拒绝生成未加密备份**，不提供跳过加密的逃生口                                                                                                                                                                                                                                         |
| 密钥                | `ai-encryption-key` / `AI_CONFIG_ENCRYPTION_KEY` **不与数据库备份同包**，单独存放；恢复演练必须验证"只给数据库、不给密钥"时能明确报错而不是静默失败                                                                                                                                                                                        |
| 对象存储            | 有 S3 时以对象存储的版本控制/生命周期为准，备份只记录清单；本地目录模式必须整目录归档                                                                                                                                                                                                                                                      |
| 演练                | 新建 `backend/RESTORE_DRILL.md`：写清命令、校验点、失败判据；每季度执行一次并把结果写入 `CHANGELOG.md`（不是"计划执行"，要有实际日期与行数）                                                                                                                                                                                               |

落地说明（已实现）：

- 口令从 `DATABASE_URL` 取出后经 `PGPASSWORD` 传给 `pg_dump`/`pg_restore`，命令行与进程列表里不出现明文；`dumpConnection()` 有单测。
- 打包前先按清单自校验，失败清理 `.partial` 与中间 tar；目标文件已存在直接拒绝，不覆盖上一份可恢复的备份。
- `verify` 做**全量**哈希校验而不是抽查 10 个文件（抽查漏掉一个被改动的知识原件就等于"校验通过但恢复出来是坏数据"）。
- 恢复失败分三类明确报错：`迁移版本不一致` / `行数不一致：<表名> 备份 N / 恢复后 M` / `缺失或 SHA-256 不一致`。
- S3 模式传 `--storage=s3`，`objects/` 不进包，清单里记 `storage:"s3"`，避免恢复时误以为本地音频缺失。
- 测试 `backend/tests/pg-backup.test.ts` 用桩替换 `pg_dump`/`tar`/`age`，覆盖：转储路径不含口令、密钥与 outbox 不进包、S3 模式跳过 objects、目标已存在拒绝覆盖、逐表行数不一致、迁移版本不一致、路径越界、全量哈希被篡改。真实 `pg_dump`/`age` 的联调放在 P6 部署实跑。

`compose.yaml` 增加 `minio` 服务（`profiles: ["storage"]`），并在 README 说明 `--profile storage` 的启用方式。

### 7.7 P3 验收

1. 通过 nginx 访问，`backend` 日志中的 `req.ip` 为真实客户端 IP（不是容器 IP）；同一账号不同 IP 共用账户级限流，不同账号互不影响（并发脚本 3 组 × 200 请求，断言只有一组被 429）。
2. `curl -I` 三端：`content-encoding: gzip`（对 js/css/json）、`x-content-type-options`、`referrer-policy`、`server` 无版本号；`/assets/*-<hash>.js` 为 `max-age=31536000, immutable`。
3. 管理端触发一次真实 AI 制课（>60s），无 504；网络面板可见响应完成。
4. CSP 转强制后：管理端全部页面、AI 课堂四种场景类型（slide/quiz/interactive/pbl）、助手、录音播放与上传全部可用；`report-only` 阶段无 `script-src` 违规。
5. `/api/metrics` 未带 token → 401；带 token → 可解析；`/api/ready` 在停掉 DB 时返回 503。
6. 备份脚本产出加密包，恢复到空环境后：登录、课程、进度、考试记录、录音（按留存策略）全部一致（逐项 diff 计数）。
7. `pnpm verify` 全绿。

### 7.8 回滚

`TRUST_PROXY`、CSP 模式（report-only/强制）、配额开关均为环境变量或租户设置，可即时回退；nginx 配置随镜像回滚。

## 8. P4 · 性能与数据（4 天）

### 8.1 索引（迁移 012）

```sql
CREATE INDEX IF NOT EXISTS training_tenant_member ON training_sessions(tenant_id,member_id,created_at DESC);
CREATE INDEX IF NOT EXISTS exam_attempts_tenant_member ON exam_attempts(tenant_id,member_id,started_at DESC);
CREATE INDEX IF NOT EXISTS progress_tenant_member ON learning_progress(tenant_id,member_id,course_id);
CREATE INDEX IF NOT EXISTS members_tenant_department ON members(tenant_id,department);
CREATE INDEX IF NOT EXISTS knowledge_tenant_updated ON knowledge(tenant_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS task_items_course ON task_items(tenant_id,course_id);
CREATE INDEX IF NOT EXISTS assignments_member ON assignments(tenant_id,member_id);
CREATE INDEX IF NOT EXISTS courses_tenant_updated ON courses(tenant_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS audit_actor ON audit_logs(tenant_id,actor_id,created_at DESC);
INSERT INTO schema_migrations(version) VALUES(12) ON CONFLICT DO NOTHING;
```

**注意**：`CREATE INDEX` 在 PGlite 与 PostgreSQL 上语法一致，无扩展依赖，可直接进迁移。

### 8.2 去 N+1

| 位置                                                                | 现状                                                                             | 改法                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/learning/course-access.ts:121-147` `updateAssignments` | 每个任务 1 次 `task_items` + 每门课 1 次 `finished()` ⇒ 任务数 × 课程数 次查询   | 改为单条集合运算 SQL（复用 `reconcileTaskAssignments` 的 `NOT EXISTS` 结构，按 `a.member_id=$2` 限定），保留原有"已有完成记录不回退"的语义                                                                     |
| `course-access.ts:59-99` `accessible`                               | 顺序任务逐门课调 `finished()`                                                    | 新增 `finishedMap(tx, a, pairs)`：3 条批量 SQL（learn/exam/train）返回 `Set<'courseId:version'>`；`accessible` 一次取前置课程后走内存判断。**`finished()` 本身保留**（单课程判断仍在用），只是循环调用改为批量 |
| `backend/src/portal/social.ts:31-35`                                | `for (const c of [...courses, ...tasks...]) await finished(...)`，最多 2C 次查询 | 改用 `finishedMap`。注意循环体里先查 `completed.includes(...)` 去重——批量版仍要保持同一去重语义                                                                                                                |
| `backend/src/content-access.ts:11`                                  | `validateAudience` 里每个 memberId 一次查询                                      | `WHERE tenant_id=$1 AND id = ANY($2::text[])` 一次取回，再比对差集（差集非空即报「可见成员不存在」）                                                                                                           |
| `backend/src/portal/social.ts:26-30`                                | 另一次 `SELECT id,data FROM courses` 只为算 `allowedIds`                         | 与 `:17-24` 的课程查询合并（同一条 SQL 同时取 `content` 与 `data`），避免同一请求内两次全表扫                                                                                                                  |
| `backend/src/store.ts:19-24` `listTasks`                            | 3 条全租户查询后内存 join（可接受）                                              | 保持；**不要**为学员端加"按成员过滤"的参数——学员端已有独立 `learnerTasks()`（`course-access.ts:192`），两套语义不同，合并会引入越权风险                                                                        |

**验收方式**：`backend/tests` 增加查询计数钩子（测试用 `db.query` 包装器计数），断言 `/api/learn/overview` 在 20 门课程 30 个任务下查询数 ≤ 12（当前约 70+）。

### 8.3 `/api/bootstrap` 瘦身

- `backend/src/store.ts:10-15` `mapKnowledge` 去掉 `text` 字段（仅保留 `textLength`）。
- 新增 `GET /api/tenants/:tenantId/knowledge/:id/text`（管理员/内容作者，限流 30/min）返回正文。
- `admin/src/knowledge-detail-dialog.tsx:19-22` 改为打开详情时按需拉取正文（加载态 + 错误态）。
- `admin/src/App.tsx:75` 中 `k.text!==undefined` 的判断改为 `k.textLength>0`（恢复归档时用）。
- **验收**：4 份 ≤50K 资料下 `/api/bootstrap` 响应体从 117.8 KB 降到 < 20 KB；再把一份资料正文设为 500K 字符，响应体基本不变。

### 8.4 分页

| 接口                                                        | 现状                                 | 改法                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `GET /api/tenants/:id/members`（`backend/src/admin.ts:23`） | 全量                                 | `?offset&limit&query&department&status`，返回 `{items,total}`                                                |
| `GET /api/tenants/:id/knowledge`（`:41`）                   | 全量                                 | 同上                                                                                                         |
| `GET /api/tenants/:id/questions`（`:54`）                   | 全量                                 | `?courseId&offset&limit`                                                                                     |
| `GET /api/bootstrap`                                        | 全量课程/成员/知识/任务/500 条审计   | 保留（工作台需要），但审计降为 100 条，并新增 `GET /api/tenants/:id/audit?offset&limit` 供"操作记录"页翻页   |
| `GET /api/learn/overview`                                   | `attempts`/`training` 各 `LIMIT 200` | 改为 `?attemptsLimit`（默认 50）+ 独立 `GET /api/learn/attempts?cursor` 与 `/training?cursor` 供"我的记录"页 |
| 助手会话/评价                                               | `LIMIT 100`                          | 加 `offset/limit`                                                                                            |

前端同步：`admin/src/App.tsx:75` 等处的 `.slice((page-1)*6,page*6)` 改为服务端分页（请求带 `offset/limit`），翻页触发请求而非内存切片。

### 8.5 检索

- 现在助手是整词 + 2-gram 全量扫描 `knowledge.text_content`（`backend/src/portal/assistant.ts:27-40`）。
- **不要新增 `013_*.sql`**：`bootstrap.ts:14` 有 `if(versions.some(v=>v>migrations.length))throw new Error('Database schema is newer than this backend')`，而迁移数组长度就是文件数。任何写进 `schema_migrations` 却不在数组里的版本号会让下次启动直接失败。
- 改为在 `bootstrap.ts` 的迁移事务之后、建号之前，加一段**按 `db.kind` 分支的附加索引**（不写 `schema_migrations`）：
  ```ts
  if (db.kind === 'postgres') {
    await db.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await db.query(
      "CREATE INDEX IF NOT EXISTS knowledge_text_trgm ON knowledge USING gin ((name||' '||COALESCE(text_content,'')) gin_trgm_ops)",
    );
  }
  ```
  PGlite 走原 `LIKE` 路径。两处都必须是 `IF NOT EXISTS`，保证每次启动幂等。
- 检索 SQL 改为 `... WHERE name ILIKE $2 OR text_content ILIKE $2 ORDER BY similarity(name||' '||COALESCE(text_content,''), $3) DESC LIMIT 20`，保留现有 token 拆分与权限过滤；`db.kind!=='postgres'` 时去掉 `similarity()` 排序，退回原打分函数。
- 量级目标：500 份资料（每份 5K 字）下 `/api/learn/assistant` p95 < 300ms。
- **`CREATE EXTENSION` 需要数据库超级用户或托管服务的扩展白名单**。甲方环境若不允许，启动时不要崩：把这段包在 `try/catch` 里，失败时 `console.warn` 一次并记 `db.kind==='postgres'` 但 `trgm: false` 的内存标记，检索退回 `ILIKE` 双路径（无 `similarity()` 排序）。日志里必须说明"未启用三元组索引，检索仍可用但大数据量下会变慢"，不得静默降级。

### 8.6 P4 验收

1. 查询计数测试通过（见 8.2）。
2. `EXPLAIN (ANALYZE, BUFFERS)` 输出附在 `CHANGELOG.md`：`overview`、`updateAssignments`、`assistant` 三条核心语句均走索引，无 `Seq Scan` 全表扫超过 1 万行。
3. 管理端 500 成员 / 300 资料 / 800 题目下，列表首屏 < 1s，翻页 < 400ms（本地实测 + 记录）。
4. `/api/bootstrap` 体积断言（自动化测试）。
5. `pnpm verify` 全绿。

### 8.7 回滚

索引可 `DROP INDEX`（无行为依赖）；分页为增量参数，旧前端不带参时退化为原行为（保留 `limit` 上限保护）；`bootstrap` 去正文需要前后端同时上线（同一 PR），回退用镜像回滚。

## 9. P5 · 前端健壮性与可商用体验（3 天）

| #   | 动作                                | 落点                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1 | 三端 `ErrorBoundary` + 全局错误上报 | `admin/src/main.tsx`、`learner/src/main.tsx`、`frontend/src/main.tsx` 包一层 `<AppBoundary>`（新增 `packages/classroom-ui/src/app-boundary.tsx`），`componentDidCatch` 调用 `POST /api/client-error`（限流 10/min，只收 `message/stack 前 2KB/route/ua`，不含 token 与正文）                                                                                                                   |
| 5.2 | 离线与网络状态                      | 新增 `shared/online.ts`（`useOnline()`）；三端顶部条「网络已断开，正在等待恢复」；恢复后自动重试当前视图的 `load()`；写操作离线时明确禁用按钮                                                                                                                                                                                                                                                  |
| 5.3 | PWA（H5 与学员端）                  | `frontend/public/manifest.webmanifest` + `frontend/public/sw.js`（仅预缓存 shell：`index.html` + 哈希 assets；**API 一律 network-only，绝不缓存**）；`frontend/index.html` 注册（当前 `<head>` 只有 icon/theme-color，无 manifest 与 SW）。图标：三端 `public/assets/ola-app-icon.png` 各一份、尺寸未标注，需按 192/512 两档生成并写进 manifest 的 `icons`（`purpose: "any maskable"` 分两条） |
| 5.4 | 统一空态/错误态                     | `packages/classroom-ui/src/learner-ui.tsx` 已有的 `Empty/ErrorState/Loading` 推广到 `admin/src`（新增 `admin/src/ui/states.tsx` 或复用 `admin/src/ui.tsx`），替换各处手写 `<p className="notice">`                                                                                                                                                                                             |
| 5.5 | 可访问性                            | 三端 `ui-tests` 增加断言：所有交互控件有可访问名、弹窗焦点陷阱（已有）、`aria-live` 提示；对录音按钮补 `aria-pressed` 与状态朗读；不减动效偏好（已有）                                                                                                                                                                                                                                         |
| 5.6 | 键盘与移动端细节                    | 录音按钮 44×44 最小触达；安全区 `env(safe-area-inset-bottom)` 在 `frontend/src/mobile.css` 的 composer 上补齐；iOS 键盘弹起时 composer 不被遮挡（实测）                                                                                                                                                                                                                                        |

**验收**：三端各自触发一次渲染异常 → 显示友好错误页而白屏消失，且 `/api/client-error` 收到一条记录；断网后页面提示且恢复自动重新加载；H5 安装到桌面可离线打开外壳（内容需联网）；`pnpm test:admin-ui` 与 `test:learner-ui` 全绿。

**回滚**：每个子项独立文件，`git revert` 单项即可；PWA 若引起缓存陈旧，删除 `sw.js` 注册并下发一次 `skipWaiting`。

## 10. P6 · 交付与验收（6 天，本期必须可上线）

### 10.1 CI/CD 分环境

`.github/workflows/verify.yml` 扩展为三个 job（保持不读任何密钥）：

| Job              | 内容                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify`（现有） | lint → format → build → unit（177 → 目标 260+）                                                                                                                                                                             |
| `integration`    | `services: postgres:16`；`DATABASE_URL` 指向服务；跑 `backend/tests` + 迁移幂等性（连续两次 `initialize`）+ 迁移 009 在含演示数据的库上执行一次                                                                             |
| `e2e`            | 仅在 `main` 与 PR 标签 `e2e` 触发；Playwright（新增 devDependency `@playwright/test`）覆盖：登录/改密、邀请、语音（用本地 fixture ASR/TTS 服务，不依赖真实密钥）、制课暂停重试（载入既有 fixture 服务）、考试交卷、跨端续学 |
| `image`          | `docker build` 四个镜像（不推送），验证 Dockerfile 仍可构建                                                                                                                                                                 |

`pnpm verify` 不变；新增 `pnpm test:e2e` 与 `pnpm test:integration` 单独脚本，不并入 `verify`（避免本地无 Docker 时卡住）。

### 10.2 部署实跑（D9）

1. `docker compose up -d --build` + 外部 PostgreSQL（不是 compose 内 postgres）+ HTTPS（Caddy 或 nginx + 证书）。
2. 通过 `S3_*` 接 MinIO（`--profile storage`）验证语音资产读写。
3. 逐项走一遍：首启建号 → 强制改密 → 邀请成员 → 配置模型与语音 → 上传资料 → 制课 → 发布 → 分配任务 → PC 学习 → H5 录音对练 → 管理端评价 → 导出报表。
4. 过程中记录实际耗时与错误，写入 `CHANGELOG.md`。

### 10.3 压测与 SLO

新增 `scripts/load/` （k6 脚本，`k6 run`，不引 npm 依赖）：

| 场景                                  | 目标                                                           |
| ------------------------------------- | -------------------------------------------------------------- |
| 50 并发学员浏览 `/api/learn/overview` | p95 < 400ms，错误率 < 0.1%                                     |
| 20 并发考试答题（含答案保存）         | p95 < 300ms，无 409 误报                                       |
| 5 并发语音上传（500KB/条）            | p95 < 4s（含 ASR 外部调用），错误率 < 1%                       |
| 2 并发制课任务                        | 不出现租约互相抢占（`authoring_active_course` 唯一索引不冲突） |

SLO 写入 `docs/COMMERCIAL_PLAN.md` 的运维章节：可用性 99.5%/月；登录 p95 < 500ms；语音往返 p95 < 5s。

### 10.4 灰度与回滚

- 单实例部署 → 直接替换镜像，回滚 = 上一 tag。
- 多实例：先停旧版、跑迁移、再起新版（迁移全部向后兼容：只增列/增表/加索引）。**禁止**在迁移里删列或改列类型。
- 迁移回滚策略明确写为「备份恢复」，不写 `down` 脚本（避免半执行状态）。

### 10.5 商用验收清单（作为 `docs/COMMERCIAL_PLAN.md` 的附录，随阶段勾选）

- [ ] 无 `bootstrap-credentials.txt`、无 `admin@ola.local` 默认值、无演示租户
- [ ] 首登强制改密、忘记密码、会话管理、邀请、MFA、SSO 均可实测
- [ ] 语音对练：录音 → ASR → AI 回复 → TTS 播放 → 初评 → 人工确认全链路
- [ ] 音色可按租户配置并试听；平台默认与租户覆盖来源在 UI 可见
- [ ] 录音留存可配、学员可删除、删除有审计
- [ ] 用量报表可按月查看；超配额提示明确
- [ ] 真实 IP 限流、CSP（强制模式）、gzip、缓存头、超时全部生效
- [ ] 备份加密 + 恢复演练有记录
- [ ] 监控/告警/健康检查/就绪检查可用
- [ ] 压测达标；SLO 文档化（SLO 已写入 `docs/SLO.md`，k6 实跑待部署机）
- [ ] App 宿主（真实 Android/iOS）录音权限、播放、下载、断网恢复联调通过
- [ ] `pnpm verify`、`test:integration`、`test:e2e` 全绿（`test:e2e` 已通过；其余待最终验收）

### 10.6 回滚

P6 本身不改业务代码；回滚为「切回上一镜像 + 保留数据库（迁移向后兼容）」。

## 11. 关键文件清单（供实施时逐项打勾）

**新增**

```text
backend/migrations/009_demo_purge_and_password_flag.sql
backend/migrations/010_voice.sql
backend/migrations/011_auth_lifecycle.sql
backend/migrations/012_perf_indexes.sql
backend/src/crypto.ts
backend/src/outbound.ts
backend/src/storage.ts
backend/src/usage.ts
backend/src/pg-backup.ts
backend/scripts/pg-backup.ts
backend/RESTORE_DRILL.md
backend/src/voice/{provider,openai-compatible,dashscope,voices,metrics,retention,index}.ts
backend/src/notify/{index,smtp,sms,templates}.ts
backend/src/auth/{totp,invites,password-reset,sso}.ts
backend/tests/{voice,voice-metrics,auth-lifecycle,invites,totp,sso,perf}.test.ts
backend/tests/fixtures/seed.ts（由 shared/seed.ts 移入）
packages/classroom-ui/src/{voice-recorder.tsx,voice.css,app-boundary.tsx}
packages/learner-client/src/voice.ts
admin/src/{voice-settings-panel.tsx,usage-panel.tsx,security-panel.tsx,sso-panel.tsx,platform-panel.tsx,change-password-gate.tsx}
frontend/public/{manifest.webmanifest,sw.js}
scripts/load/*.js
docs/COMMERCIAL_PLAN.md
```

**删除**

```text
shared/seed.ts（移至 backend/tests/fixtures/seed.ts）
frontend/src/mock.ts
frontend/prototype/（整目录：App.tsx、mock.ts）
admin/src/seed.ts
backend/scripts/setup-classroom-demo.mjs
backend/scripts/setup-cross-device-demo.mjs
backend/scripts/setup-learner-demo.mjs
```

**修改（高频）**

```text
backend/src/{bootstrap,config,app,auth,store,admin,ai-provider}.ts
backend/src/learning/{index,training,course-access}.ts
backend/src/portal/social.ts
backend/src/content-access.ts
packages/classroom-ui/src/{widget,player,safety}.tsx（widget token 方案）
packages/learner-client/src/{api,transport,types}.ts（multipart 上传与消息扩展）
admin/src/{session,usage-guide,local-authoring-panel,review-panel,settings-panel,knowledge-detail-dialog,App,api,styles}.tsx
learner/src/{App,workflows,pages}.tsx（登录页加忘记密码）
frontend/src/{training-page,portal,restored-pages}.tsx
frontend/APP_EMBEDDING.md
{admin,learner,frontend}/nginx.conf
{README.md,admin/README.md,learner/README.md,backend/README.md,frontend/STYLE-GUIDE.md,backend/.env.example,compose.yaml,IMPLEMENTATION_STATUS.md,docs/REFACTOR_PLAN.md}
.github/workflows/verify.yml
```

## 12. 不做的事（明确排除，避免范围蔓延）

- 不做实时全双工语音（WebSocket/VAD/打断）——D1 已排除；架构上 `utterances`/`replies` 分离已为将来流式留位。
- 不做自研 ASR/TTS 模型；不接第三方音素级评测（D3）。
- 不做向量检索 RAG；助手保持"授权原文检索 + 大模型可选增强"的现状边界，P4 只做索引与延迟。
- 不合并 `learner/` 与 `frontend/`。
- 不引入 ORM、不迁移到 Prisma/Drizzle；继续手写 SQL。
- 不在迁移里删列、改列类型或写 `down` 脚本。
- 不做 SAML；SSO 仅 OIDC。
- 不为 `course_assets` 迁移存储后端（P6 只纳入备份范围）。

## 13. 风险与待办提醒

| 风险                             | 说明                                                                                                                                                                               | 对策                                                                                                                                                                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 迁移 009 不可逆                  | 删演示租户会同时删掉可能被当作真实数据的本地内容                                                                                                                                   | 执行前打印计数 + 要求备份；开发库直接重建                                                                                                                                                                                                          |
| 真实语音供应商未定               | 契约测试用 fixture，真实效果需密钥                                                                                                                                                 | P1 第 1 天就要拿到至少一个供应商的测试账号；验收第 3 条是硬门槛                                                                                                                                                                                    |
| iOS WebView 录音格式             | Safari 产 `audio/mp4`，部分旧版仅 `audio/wav`                                                                                                                                      | 格式协商链 + 服务端按 magic bytes 校验（复用 `course-assets.ts:14-26` 的写法）                                                                                                                                                                     |
| CSP 打断互动组件                 | `srcDoc` 继承父 CSP，且 iframe 为不透明源、Cookie 不随请求发送                                                                                                                     | 必须先完成 7.3 的 widget token 方案（服务端出 HTML + 独立 CSP），再转强制；report-only 阶段收集证据                                                                                                                                                |
| `style-src 'unsafe-inline'` 保留 | 课件元素级样式无法外提                                                                                                                                                             | 视为已知残余风险，在验收清单里明示；脚本侧已完全收紧                                                                                                                                                                                               |
| 迁移版本号断言                   | `local-backup.test.ts:90` 硬编码 1–8                                                                                                                                               | P0 改为连续性断言，否则每加一个迁移都要改测试                                                                                                                                                                                                      |
| 首个管理员初始化顺序             | 迁移 009 会清掉孤儿账号；若先建号再升级，管理员会被删                                                                                                                              | `initialize()` 里迁移先于建号执行（现有顺序已如此），但必须在发布说明里写清"升级期间不要并发注册"                                                                                                                                                  |
| SSO 依赖外部 IdP                 | 无 IdP 则无法验收                                                                                                                                                                  | 部署方需提前提供 Keycloak/Authing 测试租户；否则 P2-D 顺延并明确写在进度表                                                                                                                                                                         |
| 新增依赖                         | `nodemailer`、`@aws-sdk/client-s3`、`jose`、`@playwright/test`、`qrcode`                                                                                                           | 全部锁定版本，`pnpm-lock.yaml` 一并提交；`pnpm verify` 必须仍在本机无外部服务时可跑                                                                                                                                                                |
| **新增测试文件不会自动被执行**   | `backend/package.json:21` 的 `test` 脚本是**显式文件列表**（`tests/backend.test.ts tests/local-backup.test.ts tests/material-parser.test.ts tests/ai-provider.test.ts`），不是通配 | 每个新测试文件（`voice`、`voice-metrics`、`auth-lifecycle`、`invites`、`totp`、`sso`、`perf`）都要在同一 PR 里追加进该列表，否则 `pnpm verify` 会"全绿"但新测试一条都没跑。建议顺手改为 `tsx --test tests/*.test.ts`（该目录下没有需要排除的文件） |
| API 密钥                         | DeepSeek 密钥已在会话中明文出现                                                                                                                                                    | 上线前轮换该密钥；仓库内未落盘（`ai_provider_settings` 加密存储），但对话记录不再可信                                                                                                                                                              |

## 14. 进度记录表（实施时填写，与 `docs/COMMERCIAL_PLAN.md` 同步）

| 阶段            | 状态   | 完成日期   | 验证方式                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0 去 Demo 化   | 已完成 | 2026-10-26 | 空库首启无凭据文件（`backend/tests/p0-acceptance.test.ts`）；`pnpm verify` 全绿；`grep` 无 demo 文案                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| P1 语音对练     | 已完成 | 2026-10-26 | `backend/tests/{voice,voice-metrics,voice-flow}.test.ts` 契约与端到端（本地 OpenAI 兼容 fixture）；`pnpm verify` 189 项全绿；真实供应商 5 句中文与实机麦克风验收待部署方提供密钥后补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| P2 账号生命周期 | 已完成 | 2026-10-26 | 登录锁定 423 + 强制改密门 + 重置/邀请/MFA/SSO/会话管理；`backend/tests/{auth-lifecycle,invites,totp,sso}.test.ts` 13 个用例；`pnpm verify` 202 项全绿；真实 IdP 联调待部署方提供测试租户                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| P3 安全与运维   | 已完成 | 2026-10-26 | 两层限流（11-04 修订：全局纯 IP 桶 + `authenticate()` 后按账号额度，见 `backend/README.md`）+ `TRUST_PROXY`；CSP 默认 Report-Only（`CSP_ENFORCE=1` 转强制）与 `/api/widget/:token` 独立 CSP；三端 nginx gzip/超时/缓存头；`/api/ready`、`/api/metrics`、`/api/health`；语音月度配额；`data:pg` 加密备份与 `RESTORE_DRILL.md`。`backend/tests/{ops,pg-backup}.test.ts` 9 个用例；`pnpm verify` 211 项全绿。nginx/限流并发实测、CSP 强制模式与真实 `pg_dump`/`age` 联调随 P6 部署实跑完成                                                                                                                                                                                                                                                                                                                    |
| P4 性能与数据   | 已完成 | 2026-10-26 | 迁移 012 九个索引；`/api/bootstrap` 只下发 `textLength`（50 万字正文下响应体增长 < 2 KB），正文走 `GET .../knowledge/:id/content`；`finishedMap` 批量判定、`updateAssignments` 单条集合运算、`validateAudience` 改 `= ANY()`；管理端成员/知识/题库/审计与学员端记录、助手会话、课程评价全部服务端分页（`pageQuery` + `total`），新增 `/api/learn/attempts`、`/api/learn/training`、`/api/tenants/:id/audit`；`status=-active` 排除语义与 `stats` 累计口径；`pg_trgm` 表达式索引 + 数据库侧候选过滤。`backend/tests/perf.test.ts` 6 例，`pnpm verify` 217 项全绿。`EXPLAIN (ANALYZE, BUFFERS)` 与 500 成员/300 资料/800 题库的首屏实测需要真实 PostgreSQL，随 P6 部署实跑补齐                                                                                                                               |
| P5 前端健壮性   | 已完成 | 2026-10-26 | 三端 `AppBoundary` + 匿名 `POST /api/client-error`（10 次/分钟、白名单字段、不写库）；`useOnline`/`OfflineBanner` 三端接线（只有 `navigator.onLine === false` 才算离线）；`useOfflineGuard` 覆盖课程开始/收藏、课时完成、开始考试、考试保存与交卷、训练表达与结束、课程评价、消息已读与管理端 `commit()`，两套传输层对非 `GET/HEAD` 离线直接拒绝；H5 `manifest.webmanifest` + `sw.js`（`/api/` 永不缓存、`no-store` 响应不入缓存、nginx 对 sw 与清单 `no-cache`、仅生产且非 App 宿主注册）；管理端统一 `Loading`/`ErrorState`；录音控件 `aria-pressed`/`aria-live`/44px、H5 发送键 44px、PC 面板 `100dvh` 回退。`packages/classroom-ui/test/resilience.test.mjs` 2 例、`admin/ui-tests/states.test.mjs` 2 例，`pnpm verify` 223 项全绿。真机离线切换、iOS 键盘遮挡与安装到桌面的离线外壳随 P6 部署实跑确认 |
| P6 交付与验收   | 进行中 | 2026-10-27 | P6-A3 CI 四 job 与 P6-A4 五个 Playwright 场景已落地；`pnpm test:e2e` 5/5 通过；`scripts/load/*.js` 与 `docs/SLO.md` 已落地。部署机 compose、外部 PostgreSQL/MinIO/HTTPS、k6 实跑和 `EXPLAIN (ANALYZE, BUFFERS)` 尚待具备 Docker 与基础设施的环境，记录见 `docs/P6_DEPLOYMENT_RUN.md`、`docs/EXPLAIN_ANALYZE.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## 15. 首个动作（实施开始时按此顺序）

0. 先把本文件整篇落到 `docs/COMMERCIAL_PLAN.md`（标题用「商用改造完善计划」，把题注里的「落地位置」一句删掉），并在 `docs/REFACTOR_PLAN.md` 末尾追加一行「商用化阶段见 [COMMERCIAL_PLAN.md](COMMERCIAL_PLAN.md)」、在 `README.md` 的技术文档索引处加同一链接。此后进度只更新 `docs/COMMERCIAL_PLAN.md`，不再维护两份。
1. 建分支 `feat/commercial-baseline`，先只做 P0：迁移 009 + bootstrap 改写 + fixture 搬迁 + 文案与孤儿文件清理。
2. 跑 `pnpm verify`，确认 `backend/tests/backend.test.ts` 只有 4.4 末行允许的那一处断言改动（`/尚未开放/` → `/不支持该互动形式/`），其余业务断言行零改动通过。
3. 删 `backend/data` 重建开发库，用环境变量首启，浏览器确认管理端登录页与帮助面板已无本机凭据说明。
4. 再开 P1 的表结构与应用内配置页，拿到真实语音供应商账号后立刻跑契约与 5 句中文验收。
