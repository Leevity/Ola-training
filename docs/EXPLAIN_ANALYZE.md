# PostgreSQL 查询计划留档

本机开发库使用 PGlite，无法产出可用于商用验收的 PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` 结果；Docker 与外部 PostgreSQL 未提供，因此本轮不伪造耗时或计划数据。

部署机准备含 500 名成员、300 份资料、800 道题库和代表性任务的 PostgreSQL 16 数据后，执行并把完整输出追加到本文件：

```sql
EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
SELECT * FROM courses
WHERE tenant_id = '<tenant-id>' AND status = 'published'
ORDER BY updated_at DESC;

EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
SELECT * FROM knowledge
WHERE tenant_id = '<tenant-id>'
  AND status <> 'archived'
ORDER BY updated_at DESC
LIMIT 50 OFFSET 0;

EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
SELECT * FROM questions
WHERE tenant_id = '<tenant-id>' AND course_id = '<course-id>'
ORDER BY id;
```

验收时记录 planning time、execution time、shared hit/read blocks、是否使用迁移 012 的索引，并与 `IMPLEMENTATION_STATUS.md` 和 `docs/COMMERCIAL_PLAN.md` §14 同步。
