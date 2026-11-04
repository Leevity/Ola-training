# SLO 与压测基线

## 服务目标

| 指标         |     目标 | 统计范围                               |
| ------------ | -------: | -------------------------------------- |
| 月可用性     |  ≥ 99.5% | `/api/ready` 返回 200 且核心页面可用   |
| 登录 p95     | < 500 ms | `POST /api/auth/login`，不含浏览器渲染 |
| 语音往返 p95 |    < 5 s | 录音上传、ASR 与回复链路               |

## k6 场景

压测脚本位于 `scripts/load/`，均使用环境变量注入账号和业务记录，不读取仓库密钥：

| 场景     | 脚本           | 并发 | 阈值                                        |
| -------- | -------------- | ---: | ------------------------------------------- |
| 学习总览 | `overview.js`  |   50 | p95 < 400 ms，错误率 < 0.1%                 |
| 答题保存 | `answers.js`   |   20 | p95 < 300 ms，错误率 < 0.1%，不出现误报 409 |
| 语音上传 | `voice.js`     |    5 | p95 < 4 s，错误率 < 1%                      |
| 制课租约 | `authoring.js` |    2 | 只允许一个活动租约，其他请求应明确返回 409  |

示例：

```text
k6 run -e BASE_URL=https://staging.example.com -e E2E_EMAIL=... -e E2E_PASSWORD=... scripts/load/overview.js
k6 run -e BASE_URL=https://staging.example.com -e ATTEMPT_ID=... -e QUESTION_ID=... scripts/load/answers.js
k6 run -e BASE_URL=https://staging.example.com -e TRAINING_ID=... scripts/load/voice.js
k6 run -e BASE_URL=https://staging.example.com -e TENANT_ID=... -e COURSE_ID=... scripts/load/authoring.js
```

压测前需准备专用租户、已发布考试/训练课程和测试账号；压测后记录 k6 summary、数据库连接数、CPU/内存和错误样本。生产或共享环境不得使用演示账号。
