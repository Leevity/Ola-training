# 端到端验收（Playwright）运行说明

`pnpm test:e2e` 覆盖单元测不到的真实链路：登录与强制改密、邀请入组、语音对练（夹具 ASR/TTS）、AI 制课暂停重试、交卷与跨端进度同步。共 5 个场景文件（`e2e/*.spec.ts`）。

## 前置条件

- **账号必须是已存在的管理员**。场景通过 `signedIn()` 直接登录 `E2E_ADMIN_EMAIL`（默认 `admin@ola.local`），仓库里不放口令。脚本自身不创建管理员，只按需创建学员（`provisionLearner()` 走邀请链路）。
- **环境变量**：
  - `E2E_ADMIN_PASSWORD`（必填，缺失时 `signedIn()` 抛出明确错误而不是 401）
  - `E2E_ADMIN_EMAIL`（默认 `admin@ola.local`）
  - `E2E_LEARNER_PASSWORD`（可选；不提供时给每个自建学员账号生成随机一次性口令）
- **服务进程**：`playwright.config.ts` 的 `webServer` 会自动拉起后端 4190（健康探测 `GET /api/health`）与三端 4180/4181/4173；已在运行的进程会被复用（`reuseExistingServer: true`）。
- **本机数据目录**：邀请邮件由 `provisionLearner()` 从 `backend/data/outbox` 读取，所以测试直接对本机 PGlite 数据落库。运行前建议先备份 `backend/data`，或把 `DATABASE_URL` 指向一个可丢弃的库。

Windows PowerShell 示例：

```powershell
$env:E2E_ADMIN_PASSWORD = '<本机首启管理员口令>'
pnpm test:e2e
```

## 覆盖范围与限制

- `projects` 只声明了 learner 一个工程（baseURL 4181），但各场景用 `browser.newPage({ baseURL })` 自行指定管理端或 H5 源，因此不依赖默认 baseURL。
- 语音与模型供应商由 `e2e/lib/fixtures.ts` 的本地 HTTP 夹具提供，不调用真实云服务。
- `pnpm test:e2e` 前会先执行 `pnpm run typecheck:e2e`（`tsconfig.e2e.json`，已纳入 `pnpm verify` 与 `e2e/` 的 ESLint 范围），避免场景代码长期脱离类型检查。

## CI 为什么默认不跑

`verify.yml` 的 `e2e` job 只在 PR 打上 `e2e` 标签时触发。CI 是干净 checkout：没有已播种的管理员账号，也没有可复用的 `backend/data`，直接运行必然失败。要让它在 CI 常跑，需要先补一个全局 setup——用 `BOOTSTRAP_ADMIN_EMAIL/PASSWORD` 启动后端、创建管理员与学员、再交给场景使用；这一步尚未实现，见 [COMMERCIAL_PLAN.md](COMMERCIAL_PLAN.md) 的验收清单。

## 凭据说明

仓库内不再保留任何真实口令。历史上的 `e2e/lib/api.ts` 曾硬编码本机首启管理员与学员口令，这些值等同于真实凭据，应视为泄露并在环境内轮换（管理端「账号与安全」或后端改密接口均可完成）。`backend/data/bootstrap-credentials.txt` 与 `learner-demo-credentials.txt` 是早期演示播种留下的残留文件，当前代码不再生成凭据文件，可安全删除。
