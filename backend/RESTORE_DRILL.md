# 生产 PostgreSQL 恢复演练

适用：`DATABASE_URL` 指向外部 PostgreSQL 的部署（`compose.yaml` 内的 `postgres` 或甲方托管实例）。本地 PGlite 的备份方式不同，见 `LOCAL_BACKUP.md`。

工具：`backend/src/pg-backup.ts` + `backend/scripts/pg-backup.ts`（`pnpm --filter ola-training-backend data:pg`）。需要 `pg_dump` / `pg_restore`（PostgreSQL 16 客户端）、`tar`，以及 `age` 或 `gpg` 之一。**三者缺少任何一个都拒绝生成备份**，不提供明文备份的逃生口。

## 备份包里有什么

| 内容                   | 说明                                                                             |
| ---------------------- | -------------------------------------------------------------------------------- |
| `dump.pgc`             | `pg_dump --format=custom --no-owner --no-privileges`，覆盖全部表                 |
| `data/files/**`        | 知识资料原件（`DATA_DIR/files`）                                                 |
| `data/assets/**`       | 课程素材（`DATA_DIR/assets`）                                                    |
| `data/objects/**`      | 语音资产（`DATA_DIR/objects`）。**配置了 S3 时不打包**，以对象存储的版本控制为准 |
| `ola-pg-manifest.json` | 迁移版本号、每张业务表行数、全部文件的路径/大小/SHA-256、存储类型                |

明确**不**进包：`AI_CONFIG_ENCRYPTION_KEY` / `WIDGET_SIGNING_KEY` / `SMTP_*` 等环境变量、`DATA_DIR/outbox`（可能含一次性链接明文）、`DATA_DIR/postgres`（PGlite 专用）。

## 备份

```powershell
cd backend
$env:DATABASE_URL = 'postgresql://ola:****@db.example.com:5432/ola_training'
$env:DATA_DIR     = 'D:\ola\data'
pnpm data:pg backup D:\backup\ola-20261026.tar.age --recipient=age:age1xxxxxxxx
# GPG: pnpm data:pg backup ... --recipient=ops@example.com --gpg
# 只存 S3 音频时加 --storage=s3，跳过 objects
```

- 数据库口令从连接串取出后用 `PGPASSWORD` 传给 `pg_dump`，不出现在命令行与进程列表里。
- 目标文件已存在直接失败，不会覆盖上一份可恢复的备份。
- 打包前先按清单自校验一遍；中途失败会清理 `.partial` 与中间 tar，不留半成品。

## 校验与解包

```powershell
pnpm data:pg verify D:\restore\ola-20261026          # 需要先解包成目录
pnpm data:pg unpack D:\backup\ola-20261026.tar.age D:\restore\ola-20261026
```

`verify` 会重新计算清单里每个文件的 SHA-256（全量，不是抽查 10 个），并检查路径是否越界、是否有重复项、是否含未知表。

## 恢复到空库

```powershell
$env:DATABASE_URL = 'postgresql://ola:****@db-drill.example.com:5432/ola_training_restore'
pnpm data:pg restore D:\restore\ola-20261026
```

`pg_restore --clean --if-exists` 之后必须同时满足三项，否则命令以非 0 退出：

1. `schema_migrations` 的最大版本号与清单一致；
2. 清单里每张表的行数与恢复后一致（差异会打印表名与两侧计数）；
3. 解包阶段的全文件 SHA-256 校验通过。

**只给数据库、不给加密密钥的演练**：恢复后用原 `AI_CONFIG_ENCRYPTION_KEY` 对应的实例启动，模型/语音配置应能解密；换成新密钥启动时，管理端「验证已保存配置」必须明确报 `AI_KEY_UNAVAILABLE`，而不是静默返回空配置。这一条每次演练都要做，否则「备份能恢复」只是文件层面成立。

## 演练记录模板（追加到 `CHANGELOG.md`）

```text
2026-XX-XX 生产备份恢复演练（PostgreSQL）
- 备份：<文件名>，<N> 文件 / <M> MB，迁移版本 <V>，pg_dump 耗时 <T>
- 恢复：空实例 <地址>，pg_restore 耗时 <T>；表计数逐项一致
- 抽查：登录、课程详情、学习进度、考试答卷、训练录音（本地存储模式）各 1 条
- 密钥：换密钥启动时按预期报 AI_KEY_UNAVAILABLE
- 结论：通过 / 失败原因
```

季度执行一次。没有实际日期与行数的「已计划演练」不算通过。

## 本地开发（PGlite）

仍然用 `pnpm --filter ola-training-backend data:local`，见 `LOCAL_BACKUP.md`。它复制整个 `DATA_DIR`（含 `objects/`），同样是先校验后改名；两者不要混用。
