# 实施状态

本文只记录**当前能力**、**未完成边界**与实测基线；逐轮明细按批次写在 `CHANGELOG.md`。口径归属：门禁与运行 `WORKSPACE.md`、后端 `backend/README.md`、风险 `docs/PROJECT_ANALYSIS.md`、改造计划 `docs/REFACTOR_PLAN.md`、e2e `docs/E2E.md`。

最后核对：2026-11-06。

## 当前能力

| 领域 | 已实现 | 权威证据 |
| --- | --- | --- |
| 账号与企业 | 邮箱密码登录、HttpOnly 会话、CSRF 与 Origin 白名单、跨企业切换；企业/部门/成员三级隔离；登录锁定、强制改密、密码重置、成员邀请、设备会话、TOTP、OIDC 与平台控制台；个人注册 → 建组织申请 → 审核发号 → 一人多组织；组织归属只有一份判定（`membershipsOf`）；空库首启补建组织与成员关系 | `backend/tests/backend.test.ts` 会话与越权用例；`{auth-lifecycle,invites,totp,sso,organizations,tenant-scope,p0-acceptance}.test.ts`；`learner/ui-tests/no-organization.test.mjs` |
| 内容与权限 | 知识文件上传、PDF/DOCX/PPTX/TXT/MD 正文解析、可见范围、原件下载；课程、文件、助手引用与历史版本按当前范围授权，撤权即时生效 | 后端文件、范围与 ACL 用例；`CLASSROOM_QA.md` |
| AI 制课 | 资料快照 → 大纲与人工修订 → 逐场景生成 → 检查点、租约、暂停、显式重试 → 应用为课程草稿 → 发布冻结版本 | `backend/src/authoring.ts`、后端本地制课用例 |
| 课程与任务 | 课程草稿/发布/归档、题库 100 分校验、任务发布快照、顺序解锁、任务明细 CSV 导出 | 后端课程、任务与导出用例 |
| 学习 | PC 与 H5 共用后端；课堂运行记录、进度幂等、考试服务端评分与并发修订、训练记录与人工评价、语音对练（录音 → 转写 → AI 回复 → 合成 → 初评） | 后端学习与语音用例；两端 UI 测试 |
| 体积与护栏 | `pnpm verify` 串 lint → 格式 → `any` 预算 → 后端单文件尺寸 → 令牌核对 → 快照登记核对 → `typecheck:e2e` → 构建 → 测试；四道内容门禁各有一份只许变短的基线（`any-budget.json`、`file-budget.json`、`design-tokens.baseline.json`、`vendor/openmaic/manifest.json`）；产物已分块，口径见 `WORKSPACE.md` | `scripts/{count-any,check-file-size,design-tokens,openmaic-vendor,check-format}.mjs`；`backend/tests/{any-budget,file-budget,openmaic-vendor}.test.ts`；`.github/workflows/verify.yml` |
| 安全与运维 | 反向代理真实 IP；两层限流（全局纯 IP 桶 + 认证后账号额度）；CSP 指令表单一来源（`backend/src/csp.ts`）且**文档页与 API 都真的收到头**，违规上报聚合成 `ola_csp_violations_total`；互动组件短时 token 独立 CSP；nginx 缓存与安全头继承补齐；`/api/ready`、`/api/metrics`、增强 `/api/health`；语音月度配额；加密备份包与恢复演练文档 | `backend/tests/{ops,csp,account-quota,rate-limit-key,pg-backup}.test.ts`；`backend/RESTORE_DRILL.md` |
| 性能与数据 | 迁移 012 九个复合索引；`/api/bootstrap` 只下发 `textLength`；列表、助手会话、评价、操作记录服务端分页（`limit/offset` + `total`）；完成判定改批量集合查询；助手检索走 `pg_trgm` 索引 | `backend/tests/perf.test.ts` |
| 前端健壮性 | 三端渲染异常兜底与匿名上报、离线提示与写操作禁用、H5 PWA 外壳缓存（API 不缓存）、管理端统一加载/失败态；登录闸门的规则与文案在 `shared/auth-gates.ts`、提交与加载状态在 `@ola/classroom-ui/auth-form`；学员两端共用 `shared/org-access.ts` 的「有无可用组织」判定与空态文案 | `packages/classroom-ui/test/{resilience,auth-gates}.test.mjs`；`learner/ui-tests/no-organization.test.mjs`；`admin/ui-tests/states.test.mjs` |

## 未完成边界

以下能力**没有实现**，代码与文档都不宣称已完成；已展开在风险清单里的只留结论与条号。

1. **真实云模型端到端**：制课链路只用受控 HTTP 夹具验过故障分类与检查点恢复；真实供应商输出需管理员配置后实跑。
2. **外部 App 宿主**：H5 侧 bridge v1 与协议已实现，真实宿主的登录/返回/下载/断网恢复未联调，见 `frontend/APP_EMBEDDING.md`。
3. **生产部署**：夹具测试齐，但本机无 Docker、外部 PostgreSQL、HTTPS 与 MinIO——`compose.yaml` 真跑、`pg_dump`/`age` 联调、季度演练与 `EXPLAIN (ANALYZE, BUFFERS)` 待部署机签字，见 `docs/P6_DEPLOYMENT_RUN.md`、`docs/EXPLAIN_ANALYZE.md`。
4. **实时 PBL 导师**不做；语音对练已按 [商用计划](docs/COMMERCIAL_PLAN.md) P1 落地，但**初评不是终评**，最终结论仍由管理端人工评价给出；助手仅做授权原文检索。
5. **真实验证边界**：上述三项要部署方给密钥、设备或测试租户才能签字，代码与夹具已完成。
6. **限流的分布式配额**：账号额度是进程内固定窗口，多实例部署实际上限是「实例数 × 配额」；同一 NAT 出口的合法用户仍共享全局 IP 桶。见风险第 6 条与 `backend/README.md`「限流与账号额度」。
7. **两处结构性债务**：`OpenMAIC/` 仍是仓库内全量快照（118 MB，占受控体积 95.8%），本地改动已登记进 `vendor/openmaic/`，但**除内置化本身仍未做**，三条路线与前提见 `vendor/openmaic/README.md`；管理端仍是新旧双轨（`admin/src/App.tsx` 与 `admin/src/prototype/pages/*` 并存）。见风险第 1、12 条。
8. **e2e 自动播种**：场景要已有管理员账号，学员链路还要从 `backend/data/outbox` 读邀请邮件；播种删除后干净 checkout 不再满足，`e2e` job 因此只按标签触发；常驻 CI 需全局 setup，见 `docs/E2E.md`。
9. **组织语义的改名与措辞**：判定已收口为一份成员关系（见「账号与企业」行），但 URL、字段与 `sessions.tenant_id` 等列名仍叫 tenant，三端对用户仍说「企业」；改名是跨端契约变更，待产品定名，无组织用户是否就地提供入口同样待决策。见风险第 10 条。
10. **CSP 只到 Report-Only**：**生产仍在收集期，没有一条页面策略真正拦截**。转强制的四道门槛、两处 `'unsafe-inline'` 的论证与「组件正文收紧要先脚本外置」这条依赖见风险第 5 条；本机无 nginx，三份配置只由 `csp.test.ts` 逐字符比对保证。
11. **超预算的历史文件仍在**：`backend/src` 还有 8 个超 15 KB 的文件（最大 `auth/lifecycle.ts` 24,444 B）登记在 `file-budget.json`，`file-size:check` 拦住的是它们继续变胖，改到才拆；文档同样超标（`COMMERCIAL_PLAN.md` 136.6 KB、`CHANGELOG.md` 已过 100 KB），而这条尺寸门禁目前只覆盖 `backend/src`。

## 验证基线

- `pnpm verify` 全链退出码 0（11-06）：lint、格式、`any-budget`、`file-size`、`design-tokens`、`openmaic`、`typecheck:e2e`、构建，测试 312 例全绿（后端 144、管理端 19、PC 学员端 11、共享课堂 51、H5 36、管理端 UI 25、学员端 UI 26）；`pnpm lint` 已覆盖 `e2e/`。
- 构建产物：`admin/dist` 99 文件 / 6.01 MB（JS 4.64 MB、CSS 93.4 KB）、`learner/dist` 103 / 6.02 MB（JS 4.00 MB、CSS 123.5 KB）、`frontend/dist` 109 / 6.19 MB（JS 4.00 MB、CSS 119.9 KB）。「死资源 0」是 10-26 那轮的口径，至今未复测。
- `pnpm test:e2e` 的 5 个场景本轮按约定未运行，口令只从 `E2E_ADMIN_PASSWORD`／`E2E_LEARNER_PASSWORD` 读取、仓库内不留；`test:integration` 与部署机 PostgreSQL/k6 实跑不计入本地基线。逐轮增减明细见 `CHANGELOG.md` 各批「基线」。
- 本分支改动全部留在本地，未推送、未开 PR，等复核。凭据轮换（`admin@ola.local` 口令、`backend/data` 两份残留口令文件、曾明文出现的 DeepSeek key）仍是使用方动作，见风险第 11 条。
