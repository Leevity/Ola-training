# 实施状态

本文只记录**当前能力**与**未完成边界**。历史过程按时间顺序保留在 `CHANGELOG.md` 与 `docs/history/`，不在此复述，也不再出现"覆盖以上旧描述"式段落。

最后核对：2026-11-05。

## 当前能力

| 领域       | 已实现                                                                                                                                                                                                                                                 | 权威证据                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| 账号与企业 | 邮箱密码登录、HttpOnly 会话、CSRF、Origin 白名单、跨企业切换；企业/部门/成员三级数据隔离；登录锁定、强制改密、密码重置、成员邀请、设备会话管理、TOTP 二次验证、OIDC 单点登录与平台控制台；个人注册 → 申请建组织 → 平台审核发 `OLA-xxxx` 编号 → 邀请与加入申请 → 一人多组织；空库首启即为已有企业补建组织与成员关系，`default` 停放租户不进组织搜索也不可申请加入；「属于哪些组织」只有一份判定（`membershipsOf`），可切换列表、`switch-tenant`、租户级与组织级鉴权同源，组织停用即同时从列表与切换中收回，老控制台停用成员会同步组织层关系 | `backend/tests/backend.test.ts` 会话与越权用例；`backend/tests/{auth-lifecycle,invites,totp,sso,organizations,tenant-scope,rate-limit-key}.test.ts`；`backend/tests/p0-acceptance.test.ts` 首启组织回填；`learner/ui-tests/no-organization.test.mjs` |
| 内容       | 知识文件上传、PDF/DOCX/PPTX/TXT/MD 正文解析、可见范围、原件下载                                                                                                                                                                                        | 后端文件与范围用例；`CLASSROOM_QA.md`                                                                     |
| AI 制课    | 资料快照 → 大纲生成与人工修订 → 逐场景生成 → 检查点、租约、暂停、显式重试 → 应用为课程草稿 → 发布冻结版本                                                                                                                                              | `backend/src/authoring.ts`、后端本地制课用例                                                              |
| 课程与任务 | 课程草稿/发布/归档、题库 100 分校验、任务发布快照、顺序解锁、任务明细 CSV 导出                                                                                                                                                                         | 后端课程/任务/导出用例                                                                                    |
| 学习       | PC 与 H5 共用后端；课堂运行记录、进度幂等、考试服务端评分与并发修订、训练记录与人工评价、语音对练（录音 → 转写 → AI 回复 → 语音合成 → 初评）                                                                                                           | 后端学习与语音用例；两端 UI 测试                                                                          |
| 内容权限   | 课程、文件、助手引用、历史版本统一按当前范围授权，撤权即时生效                                                                                                                                                                                         | 后端 ACL 用例                                                                                             |
| 体积与护栏 | 根 `pnpm verify`（lint → 格式 → 构建 → 测试）、CI、eslint 与 prettier 配置；产物语言包与死资源已清理                                                                                                                                                   | `.github/workflows/verify.yml`；`docs/REFACTOR_PLAN.md` 度量表                                            |
| 安全与运维 | 反向代理真实 IP、全局纯 IP 桶与认证后账号额度的两层限流、CSP 指令表单一来源（`backend/src/csp.ts`）且**文档页与 API 都真的收到头**——三端 nginx 在文档块下发 `Content-Security-Policy-Report-Only`，后端 helmet 按 `CSP_ENFORCE` 决定 report-only/强制，违规经匿名 `POST /api/csp-report` 只落日志并聚合为 `ola_csp_violations_total{directive}`、互动组件短时 token 独立 CSP（响应头与文档 `<meta>` 同源，且发送前摘掉 helmet 的全局头以免两份策略取交集）、三端 nginx gzip/超时/缓存头与安全头继承补齐、`/api/ready`、`/api/metrics`、增强 `/api/health`（含两层配额）、语音月度配额、加密备份包 `data:pg` 与恢复演练文档 | `backend/tests/{ops,csp,account-quota,rate-limit-key,pg-backup}.test.ts`；`backend/RESTORE_DRILL.md`                |
| 性能与数据 | 迁移 012 九个复合索引；`/api/bootstrap` 只下发 `textLength`、正文按需读取；管理端与学员端列表、助手会话、课程评价、操作记录全部服务端分页（`limit/offset` + `total`）；完成判定与任务完成标记改为批量集合查询；助手检索走 `pg_trgm` 表达式索引 | `backend/tests/perf.test.ts` |
| 前端健壮性 | 三端渲染异常兜底与匿名上报、离线提示与写操作禁用（入口按钮 + 传输层双保险）、H5 PWA 外壳缓存（API 永不缓存）、管理端统一加载/失败态、录音与移动端可访问性；三端登录闸门（强制改密／找回／重置／邀请／二次验证）共用 `shared/auth-gates.ts` 的链接解析、口令约束与文案，以及 `@ola/classroom-ui/auth-form` 的提交/加载/复制状态，端上只留外壳；学员两端共用 `shared/org-access.ts` 的「有无可用组织」判定与两套空态文案，未入组或组织停用时不再显示空的企业切换器、也不再拉取学习数据 | `packages/classroom-ui/test/{resilience,auth-gates}.test.mjs`、`learner/ui-tests/no-organization.test.mjs`、`admin/ui-tests/states.test.mjs`、`backend/tests/ops.test.ts` |

## 未完成边界

以下能力**没有实现**，代码与文档都不宣称已完成：

1. **真实云模型端到端**：制课链路只用受控 HTTP 夹具验证过故障分类与检查点恢复；真实供应商输出需管理员配置后实跑。
2. **外部 App 宿主**：H5 侧 bridge v1 与协议已实现，真实宿主登录/返回/下载/断网恢复未联调，见 `frontend/APP_EMBEDDING.md`。
3. **生产部署**：备份脚本、恢复演练流程与监控接口已实现并有夹具测试；本轮已记录部署执行清单，但本机无 Docker daemon、外部 PostgreSQL、HTTPS 与 MinIO，`compose.yaml`/Dockerfile、`pg_dump`/`age` 真实联调、季度恢复演练和 PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` 仍待部署机签字，见 `docs/P6_DEPLOYMENT_RUN.md`、`docs/EXPLAIN_ANALYZE.md`。
4. **训练自动评分、语音对练（ASR/TTS）、实时 PBL 导师**：语音对练（录音、语音识别、语音合成、自动初评）已在 P1 落地，见 [商用改造完善计划](docs/COMMERCIAL_PLAN.md)；实时 PBL 导师仍不做。助手仅做授权原文检索。
5. **真实验证边界**：真实云模型与真实语音供应商的输出、外部 App 宿主、真实 IdP 联调都需要部署方提供密钥/设备/测试租户后才能签字，代码与夹具已完成。
6. **限流的分布式配额**：限流现在是两层——全局纯 IP 桶（`GLOBAL_RATE_LIMIT_MAX`，默认 1200/分钟）与 `authenticate()` 之后按 `req.actor.accountId` 记账的账号额度（`ACCOUNT_RATE_LIMIT_MAX`，默认 600/分钟，超限 429 `ACCOUNT_RATE_LIMITED`）。原先「自备合规 Cookie 即可换新桶」的绕过路径已关闭，见 `backend/tests/{rate-limit-key,account-quota}.test.ts`。仍留下的边界：账号计数是进程内固定窗口，多实例部署实际上限为「实例数 × 配额」，需要跨实例精确配额要接共享存储（Redis 等）；同处 NAT 出口的合法用户仍共享一个 IP 桶。详见 `backend/README.md` 的「限流与账号额度」一节。
7. **两处结构性债务**：`OpenMAIC/` 是上游全量快照（3586 个跟踪文件，占仓库 93%，298MB），实际只消费 5 个包、上游改动仅 3 处 `[OLA PATCH]`；管理端处于新旧双轨（`admin/src/App.tsx` 的旧工作台与 `admin/src/prototype/pages/*` 的新组织工作台并存）。两者都不影响当前功能，影响交付体积与后续演进，需要单独立项。原先并列在这个括号里的「三端各有一份 `auth-gates.tsx`」已在 11-04 收敛：规则与文案进 `shared/auth-gates.ts`，提交/加载/复制状态进 `@ola/classroom-ui/auth-form`，端上只剩各自外壳。
8. **e2e 自动播种**：5 个 Playwright 场景依赖一个已存在的管理员账号，且学员链路要从 `backend/data/outbox` 读邀请邮件；演示数据删除后，干净 checkout 不再满足该前提，所以 `verify.yml` 的 `e2e` job 只按 `e2e` 标签触发。要让它在 CI 常驻，需要新增全局 setup（用 `BOOTSTRAP_ADMIN_*` 起后端、建管理员与学员）并配 CI 环境变量，见 [端到端验收说明](docs/E2E.md)。
9. **组织语义的改名与措辞**：判定口径已在 11-05 收口为一份成员关系（见「账号与企业」行），但 `/api/tenants/:tenantId` 的 URL、请求/响应字段与 `sessions.tenant_id` 等列名仍叫 tenant，三端对用户仍说「企业」。把它统一改名成 orgs／组织是一次跨端契约变更（迁移 + 三端调用点 + 管理端界面），需要产品确认命名后再单独做一轮；无组织用户当前只看到空态与退出登录，是否就地提供「申请创建组织」「输入邀请码」入口同样待产品决策。

10. **CSP 只到 Report-Only**：文档页策略、匿名上报口与违规指标本轮已建好，但**生产仍在收集期，没有一条页面策略真正拦截**。转强制的四个前置条件写在 `PROJECT_ANALYSIS.md` 风险第 5 条：违规指标在完整功能走查后保持全零；先移除 `packages/classroom-ui/src/widget.tsx` 的 `srcDoc` 降级分支（srcdoc 文档继承父页面策略，强制那天内联组件脚本必被拦）；确认前端没有直连第三方的 `connect-src` 需求；nginx 那份不带 helmet 默认的 `upgrade-insecure-requests`。两处 `'unsafe-inline'` 是核对后的保留项而非遗漏——页面样式靠 React／`motion`／KaTeX 的运行时注入，互动组件正文自带内联脚本（CSP 里只要出现 nonce，`'unsafe-inline'` 就整体失效，nonce 化自家上报脚本等于把所有组件一起拦掉），组件页的实际防线是沙箱不透明源 + `connect-src 'none'`。另外本轮没有本机 `nginx -t` 的证据（开发机无 nginx 可执行文件），三份配置只由 `backend/tests/csp.test.ts` 的结构化解析与逐字符比对保证，真实下发效果要在部署机用一次带 TLS 的浏览器访问确认。

## 验证基线

- `pnpm verify` 串联 lint、格式检查、`build:maic`、三端与后端构建、全部测试。
- 当前 `pnpm verify` 测试基线（2026-11-05 实测）：后端 122、管理端 19、PC 学员端 11、共享课堂 35、H5 36、管理端 UI 25、PC 学员端 UI 26，共 274 项；`pnpm verify`（lint → 格式 → `typecheck:e2e` → 构建 → 测试）退出码 0，`pnpm lint` 已覆盖 `e2e/`。独立 `pnpm test:e2e` 另有 5 个 Playwright 场景，前置条件由使用方决定：需要已播种的管理员账号（口令只从 `E2E_ADMIN_PASSWORD` 读取，仓库内不留）与可被写入的本地 `backend/data`（学员链路从 `backend/data/outbox` 读邀请邮件）。演示播种已删除，干净后端因此不再满足该前提；10-27 记录的「5/5」发生在播种仍在时，本轮不复现，`verify.yml` 的 `e2e` job 已改为仅 `e2e` 标签触发，见 [docs/E2E.md](docs/E2E.md)。`test:integration` 与部署机 PostgreSQL/k6 实跑不计入本地 verify 基线。
- 体积（11-05 实测，`pnpm verify` 构建产物）：`admin/dist` 99 文件 / 6.01 MB（JS 31 文件 / 4.64 MB），`learner/dist` 103 文件 / 6.01 MB（JS 30 文件 / 4.00 MB），`frontend/dist` 109 文件 / 6.19 MB（JS 31 文件 / 4.00 MB）。与 11-04 那轮逐项一致，本轮改动没有增加产物体积。此前记录的「死资源 0」是 10-26 那轮的度量口径，本轮仍未复测，只重测了文件数与字节数。
- 格式检查（11-05）：相对 `origin/main` 的全部改动共 155 个文件受管、77 个存量文件跳过（改动前即未格式化，保留 blame）。本批单独看：8 个文件受管、2 个存量文件跳过（`backend/src/admin.ts` 与 `learner/src/App.tsx` 在改动前就不是 Prettier 形态，本轮只在其上做了必要修改，不顺手重排）。`IMPLEMENTATION_STATUS.md` 自身也在这 77 个存量之列，因此本轮没有为它做全表重排。
