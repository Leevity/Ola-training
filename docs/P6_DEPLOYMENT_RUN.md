# P6 部署实跑记录

执行日期：2026-10-27（UTC）  
执行环境：Windows 开发机；无 Docker daemon、无外部 PostgreSQL、无 k6、无部署证书与真实供应商凭据。

## 已完成的本地可执行项

| 项目                      | 结果           | 证据                                                        |
| ------------------------- | -------------- | ----------------------------------------------------------- |
| Playwright 登录/改密/邀请 | 通过           | `pnpm test:e2e`，`e2e/auth.spec.ts`                         |
| 本地 ASR/TTS 语音链路     | 通过           | `e2e/voice.spec.ts`，本地 HTTP fixture                      |
| 制课暂停重试              | 通过           | `e2e/authoring.spec.ts`，fixture 模型第三次动作输出触发暂停 |
| 考试交卷                  | 通过           | `e2e/exam.spec.ts`                                          |
| PC → H5 续学              | 通过           | `e2e/cross-device.spec.ts`                                  |
| k6 脚本与 SLO 文档        | 已落盘，未实跑 | `scripts/load/*.js`、`docs/SLO.md`；本机未安装 k6           |

## 部署机执行清单

以下命令必须在具备 Docker、外部 PostgreSQL、MinIO、HTTPS 证书和测试供应商账号的部署机执行；本机未伪造成功结果：

```text
docker compose --profile storage up -d --build
pnpm run test:integration
k6 run scripts/load/overview.js
k6 run scripts/load/answers.js
k6 run scripts/load/voice.js
k6 run scripts/load/authoring.js
```

部署机需要把 compose 启动时间、迁移时间、首启建号、改密、邀请、模型/语音配置、资料解析、制课、发布、分配、PC 学习、H5 语音、评价和报表导出的耗时，以及所有错误样本追加到本记录和 `CHANGELOG.md`。未提供这些基础设施前，P6 的部署实跑验收保持未签字。

## 回滚演练要求

迁移只增不改；升级前执行 `pnpm --dir backend run data:pg` 并保存备份哈希。出现迁移或数据问题时切回上一镜像，停止写入并按 `backend/RESTORE_DRILL.md` 恢复备份，不执行 down migration。
