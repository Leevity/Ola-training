# OpenMAIC 内置快照：登记件与除内置化说明

`OpenMAIC/` 是上游 [THU-MAIC/OpenMAIC](https://github.com/THU-MAIC/OpenMAIC) 在 `ecb940c136cc`（applicationVersion 1.2.0-rc.2）上的整目录快照，逐文件被本仓库跟踪。这里记录我们对它做的改动、如何重建这份改动，以及把它移出仓库需要哪些前提。

## 现状（实测）

- 受控内容 4008 个文件 / 123MB，其中 `OpenMAIC/` 3586 个 / 118MB，占体积 95.8%、占文件数 89.5%。
- 仅 `OpenMAIC/assets/` 的 24 个演示媒体就有 82.3MB（最大单文件 18MB 的 GIF），占全仓库受控内容的三分之二。
- 磁盘上还有一份 `OpenMAIC/.git`（约 166MB）保存着上游历史；新克隆没有它，构建也不依赖它。
- 我们的改动共 29 项：文本 13、只改权限位 2、二进制替换 13、上游没有的新增文件 1。
- 宿主只消费四个包：`@openmaic/dsl`、`@openmaic/generation`、`@openmaic/renderer`、`@openmaic/editor`；`@openmaic/storage` 只在 `pnpm-workspace.yaml` 里声明，没有任何宿主源码引用它。
- 关键事实：所有引用都是裸包名（`import ... from '@openmaic/dsl'`），路径由 workspace 解析。所以换掉「源码从哪来」不需要改一行 import——这是三条路线共同的落点。

## 登记件

| 文件                                      | 内容                                                             |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `vendor/openmaic/patches/ola-local.patch` | 13 个文本改动 + 1 个新增文件 + 2 处权限位，路径相对快照根        |
| `vendor/openmaic/manifest.json`           | 基线提交、四类差异的文件与内容哈希、权限位变更、消费面、体积棘轮 |

- `pnpm run openmaic:check`（已进 `pnpm verify` 链）核对登记件与受控内容是否一致，并拦住 `OpenMAIC/` 体积增长。它不需要 `OpenMAIC/.git`，CI 与新克隆都跑得动。
- `pnpm run openmaic:export` 重新生成两份文件，需要本地有 `OpenMAIC/.git`。改过快照内容之后必须重新导出，否则核对失败。
- 哈希取的是根仓库 `HEAD` 里的 blob 而非磁盘文件：Windows 工作副本是 CRLF，取受控内容才能跨机器比。
- 二进制替换不进补丁（Git 只写占位行，没有重建价值），字节本来就在受控快照里；清单逐个记哈希。
- 补丁固定按 LF 存取：`.gitattributes` 里有 `*.patch text eol=lf`。缺这条时 `core.autocrlf=true` 的开发机会把 checkout 出来的补丁变成 CRLF，`git apply` 按字节比较上下文行于是失败，而报错长得和「本地改动变了」一模一样。上面重建用的那台 Windows 机器核对过：索引里的 blob 20924 字节、0 个 CRLF。

## 从上游重建这份快照

```bash
git clone https://github.com/THU-MAIC/OpenMAIC openmaic-fork
git -C openmaic-fork checkout ecb940c136cc5b4ea56dc81b2505e64eff1dea29
git -C openmaic-fork apply <本仓库>/vendor/openmaic/patches/ola-local.patch
```

补丁覆盖文本改动与新增的 `lib/server/identity/host/ola-training.ts`。13 个 `public/avatars/*.png` 是整体替换，`git apply` 处理不了，需要从受控快照按 `manifest.json` 里的哈希拷贝过去；`render-service/scripts/egress-smoke.sh` 与 `scripts/ci-run-parallel.sh` 只是从 755 改成 644。

## 三条路线

1. **fork + submodule（推荐先做这条）**：把上游 fork 到组织内，按上面步骤把 29 项改动落成一串提交并推送，然后 `git rm -r --cached OpenMAIC && git submodule add <fork-url> OpenMAIC`。`pnpm-workspace.yaml` 里那 5 行路径不用动，import 也不用动。代价：克隆要 `--recurse-submodules`，CI checkout 要开 `submodules: true`。
2. **私有 registry 包**：发布 `dsl@0.11.3`、`generation@0.3.20`、`renderer@0.1.14`、`editor@0.0.11` 四个包（内部依赖 `workspace:^` 要改成 semver），宿主把 `workspace:*` 换成版本号，`pnpm-workspace.yaml` 删掉那 5 行。好处最实在：CI 不再为一个外部项目付缓存与构建成本。代价：每次跟进上游都要走发布流程，需要 registry 与 CI 登录凭据。
3. **独立服务**：桥接模式已经在了（`OPENMAIC_URL` + `OLA_BRIDGE_SECRET` + `OpenMAIC/lib/server/identity/host/ola-training.ts`），但主路径是进程内调用 DSL/generation，改这条路等于把生成重新变成网络调用，与制课链路（检查点、租约、暂停）的既定设计相反。除非确定不再需要进程内生成，否则不选。

三条路都需要 owner 提供我们手上没有的东西：fork 推送权限、私有 registry，或者一次服务拆分。因此本轮把「差异固化 + 棘轮 + 执行手册」做完，把「移出去」留给有权限的人按上面的顺序执行。

## 为什么本轮没有重写历史

`origin/main` 已经包含这 3586 个快照文件（`31f9080` 初始化、`1c86bd7` 后续提交）。只重写本地分支不改变远端体积，而要真正瘦身必须对共享的 `main` 执行 force-push——这是需要 owner 单独批准的操作，本轮按约定不推送。

真要动手，当前分支还没推，正是代价最低的时候：

```bash
git filter-repo --path OpenMAIC/assets --invert-paths   # 先只删 82MB 演示媒体，风险最小
git filter-repo --path OpenMAIC --invert-paths          # 或者整目录移出，配合上面的路线 1/2
```

第一步要注意：`assets/` 里 `logo-horizontal.png`、`banner.png`、`feishu-qrcode.png` 被上游的 `app/page.tsx`、`lib/brand/brand-config.ts`、`components/stage/scene-sidebar.tsx`、`components/workbench/workspace-shell.css` 引用。我们从不构建那个 Next 应用，但桥接模式若启用，落地页会缺图。

工具选择上有个先例可复用：此前的口令清理用 `git filter-branch --index-filter` 重写了同一批未推送提交（见 `docs/PROJECT_ANALYSIS.md` 风险 11），流程与验证方式（删 `refs/original`、过期 reflog、`git gc --prune=now`、`git cat-file --batch-all-objects` 全对象扫描）可以直接照搬。`git filter-repo` 快得多，但通常要求在全新克隆里跑，且会移除 `origin` 远端配置，需要重新添加。

## 移出之后要一并处理

- 删掉本目录与 `scripts/openmaic-vendor.mjs`，把 `openmaic:check` 从 `verify` 链里移除；如果走 registry 路线，改成一枚校验包版本的检查。
- `shared/openmaic-baseline.json` 的 `packages` 版本号变成真实依赖版本；`docs/PROJECT_ANALYSIS.md` 第 1 节与风险 1、12 改写；`pnpm-workspace.yaml` 与 `pnpm-lock.yaml` 重新生成。
- 测试基线里那两条与快照耦合的用例（`backend/tests/backend.test.ts` 直接 import `OpenMAIC/lib/server/identity/host/ola-training.ts`，`backend/tsconfig.json` 的 `@/lib/server/identity` 路径映射）需要跟着换来源。
