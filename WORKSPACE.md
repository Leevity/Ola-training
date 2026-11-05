# 工作区运行与构建

环境：Node.js 22.19+，pnpm 10.26.2。根目录执行 `pnpm install --frozen-lockfile`，然后 `pnpm build`。`pnpm test` 运行业务后端、管理端、PC学员端、共享课堂安全及H5/共享SDK的回归测试。

`pnpm verify` 之外还有四道内容门禁，都在同一条链里：`pnpm run design-tokens:check` 核对三端色值确实走 `shared/design-tokens.css` 的令牌（可接入的必须写成 `var()`、端上不得把共享令牌重定义成异值、色板外的字面量按 `shared/design-tokens.baseline.json` 逐文件只许下降），改颜色用 `pnpm run design-tokens:apply`，长尾下降后用 `pnpm run design-tokens:baseline` 收紧基线；`pnpm run openmaic:check` 核对内置上游快照的本地改动与登记件是否分叉；`pnpm run any-budget:check` 核对 `backend/src` 的 `any` 没有变多（口径为剥注释后按独立单词计数，只数 git 跟踪源码，基线 `backend/src/any-budget.json` 逐文件点名，总数／单文件／新文件三条都只许变短），用 `node scripts/count-any.mjs --ref <rev>` 查历史版本的同一口径，长尾下降后 `--write` 收紧基线；`pnpm run file-size:check` 核对 `backend/src` 的单文件尺寸没有变胖（口径为 git 可见的 `.ts/.tsx/.js/.mjs` 按 UTF-8 + LF 计字节，未跟踪的新文件同样算，单文件预算 15 KB，基线 `backend/src/file-budget.json` 只登记确实超预算的历史文件，三条判据——单文件不许超过登记值、超预算文件总数不许变多、没登记就超预算一律违规——只许变短），用 `node scripts/check-file-size.mjs --ref <rev>` 复查「拆之前是多少」，把文件拆小之后 `pnpm run file-size:baseline` 收紧登记。

根 `pnpm-lock.yaml` 是当前业务项目依赖的唯一锁文件；四个应用旧 npm 锁文件已移除。OpenMAIC 自身的独立锁文件仍保留用于其上游开发，不用于本项目构建。不要在子应用运行 `npm install` 或 `npm ci`，因为后端本地依赖使用 `workspace:*`。

开发时分别运行：

```text
pnpm --filter ola-training-backend dev
pnpm --filter ola-training-admin dev
pnpm --filter ola-training-learner dev
pnpm --filter ola-training dev
```

首次使用或上游包变更后先执行 `pnpm build:maic`，生成本地 DSL、generation、renderer、editor 的构建产物。后端4190，管理端4180，PC学员端4181，H5默认4173。浏览器访问各前端的 `/api` 代理；不要让浏览器直接访问受限端口4190。

Dockerfile 已改用根工作区依赖和 pnpm；后端使用 deploy 打包本地 generation 的提示词资源和 DSL。实际容器构建与外部 PostgreSQL 仍待有 Docker 的环境验收。

OpenMAIC 基线见 `shared/openmaic-baseline.json`。本轮本地适配没有改写生成器或 DSL 逻辑。renderer 构建脚本依据锁定 KaTeX 版本重新生成了 `src/snapshot/katex-fonts-embed.ts`；这是生成产物差异。原有头像、脚本和桥接修改保留。

## 上游本地补丁清单

`OpenMAIC/` 是上游源码快照，下表是人读要点；**逐文件的完整清单与内容哈希在 `vendor/openmaic/manifest.json`，文本差异本身在 `vendor/openmaic/patches/ola-local.patch`**（`pnpm run openmaic:check` 每次 verify 都会核对两者与受控内容是否分叉，`pnpm run openmaic:export` 重新导出）。升级时必须逐条核对（源码内以 `[OLA PATCH]` 注释标记）：

| 文件 | 补丁 | 原因 |
| --- | --- | --- |
| `packages/@openmaic/renderer/src/elements/code/BaseCodeElement.tsx` | `import('shiki')` 改为 `shiki/core` + 17 个显式 `shiki/langs/*.mjs`；oniguruma wasm 引擎改为 `createJavaScriptRegexEngine({forgiving:true})` | 全量 bundle 让 250+ 语言各成一个懒加载 chunk（约 9 MB）再加 608 KB wasm，培训场景只需这 17 种 |
| `packages/@openmaic/renderer/src/context.tsx`、`SlideCanvas.tsx`、`SlideElement.tsx`、`elements/audio/BaseAudioElement.tsx` | 新增可选 `renderAudio`，沿 SlideCanvas 到 SlideElement 到 BaseAudioElement 传递 | 宿主需要中文音频控件、播放许可与网络失败反馈 |
| `packages/@openmaic/renderer/src/snapshot/katex-fonts-embed.ts` | 按锁定 KaTeX 版本重新生成 | 构建产物差异，不是手写逻辑 |
| `packages/@openmaic/generation/src/interactive-post-processor.ts`、`scene-generator.ts`（含各自 test） | `postProcessInteractiveHtml()` 与 `SceneContentOptions` 新增可选 `injectMathResources` | 内网与离线部署不能让课件去 CDN 取 KaTeX；宿主传 `false`，缺省仍是上游行为 |
| `instrumentation.ts`、`middleware.ts`、`lib/server/identity/host/ola-training.ts`（新增） | 桥接模式：只允许宿主调用、宿主身份接入 | 兼容模式，需要 `OPENMAIC_URL` 与 `OLA_BRIDGE_SECRET`；主路径是进程内 DSL/generation，不经过这里 |
| `public/avatars/*.png`（13 个） | 整体替换为平台自绘头像 | 二进制替换 `git apply` 表达不了，清单里逐文件记哈希 |
| `render-service/scripts/egress-smoke.sh`、`scripts/ci-run-parallel.sh` | 权限位 755 → 644 | 快照在 Windows 工作副本上没有可执行位；只在重建 fork 时需要恢复 |

shiki 补丁的等价性已核对：17 种语法在 JS 正则引擎与 wasm 引擎下输出 HTML 逐字节一致，`forgiving:false` 下全部可加载；构建后 renderer 在 jsdom 中实测 python、javascript、sql 高亮正常。


## 上游媒体扩展与升级检查

本地renderer新增可选renderAudio扩展，沿SlideCanvas / SlideRendererProvider → SlideElement → BaseAudioElement传递；省略时保留上游默认控件。宿主课堂UI负责中文控件、播放许可/网络失败提示和重试，不将业务逻辑写入生成器或DSL。图片和视频继续使用已有renderImage/renderVideo扩展，图片保留上游裁切、滤镜和遮罩内容。

升级OpenMAIC时须核对这四个源文件的renderAudio签名及传递，并先构建renderer再运行`pnpm --filter @ola/classroom-ui test`。该测试包含宿主/Provider覆盖、空输出和默认行为契约。上游包重建后开发服务器可能缓存旧依赖，必要时重启三端dev并加--force；只刷新浏览器不能证明新包已加载。上游renderer独立Vitest套件本轮未运行（包没有链接vitest命令），不要把共享UI测试称为全部上游测试通过。
