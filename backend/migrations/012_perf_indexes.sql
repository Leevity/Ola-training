-- 核心查询索引：学员端总览、任务完成判定、管理端列表与审计追溯。
-- 全部带 IF NOT EXISTS，重复执行不改变结果。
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
