-- 首登强制改密标记，P2 的 011 会以 ADD COLUMN IF NOT EXISTS 重复声明，保持幂等。
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
-- 租户级配置容器：P1 写 settings.voice，P2 写 settings.security，P3 写配额。放在 009 以保证 P1/P2 可并行开发。
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';

-- 删除本地开发期写入的演示企业及其全部从属记录。
-- 顺序按外键依赖手工展开，避免依赖 ON DELETE CASCADE（001 未定义级联）。
DELETE FROM authoring_events WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM authoring_jobs   WHERE tenant_id IN ('fujian','haichuan');
-- generation_jobs 有指向 courses(tenant_id,course_id) 的外键（001_initial.sql 92-96 行），漏删会阻止删课程。
DELETE FROM generation_jobs  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM classroom_runtime_events WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM classroom_runtime        WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM training_messages WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM training_sessions WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM exam_attempts     WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM learning_progress WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM notification_reads WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assistant_messages WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assistant_sessions WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_reviews     WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM learner_favorites  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_asset_refs  WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_assets      WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_knowledge   WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM knowledge          WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM questions          WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM assignments        WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM task_items         WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM tasks              WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM course_versions    WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM courses            WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM members            WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM audit_logs         WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM ai_provider_settings WHERE tenant_id IN ('fujian','haichuan');
-- sessions 直接外键引用 tenants(id)，必须先删，否则删租户会违反外键。
DELETE FROM sessions           WHERE tenant_id IN ('fujian','haichuan');
DELETE FROM tenants            WHERE id IN ('fujian','haichuan');
-- 演示租户删除后，bootstrap 的「存在任一账号即跳过建号」会让首启不再创建管理员。
-- 只清理两类确定是演示残留的账号：开发期固定邮箱，以及已经没有任何成员关系的孤儿账号。
DELETE FROM accounts WHERE lower(email)='admin@ola.local'
  AND NOT EXISTS (SELECT 1 FROM members m WHERE m.account_id=accounts.id);
DELETE FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.account_id=a.id);
INSERT INTO schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING;
