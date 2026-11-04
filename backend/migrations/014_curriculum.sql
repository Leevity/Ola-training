-- 任务编排与运营所需的课程/任务辅助表。
-- 成员分组只存「组 → 成员」关系，任务接收人按分组展开成 assignments，不改变既有分配语义。
CREATE TABLE IF NOT EXISTS member_groups (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(tenant_id,name), UNIQUE(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS member_group_members (
 tenant_id TEXT NOT NULL, group_id TEXT NOT NULL, member_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,group_id,member_id),
 FOREIGN KEY(tenant_id,group_id) REFERENCES member_groups(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,member_id) REFERENCES members(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS member_group_members_member ON member_group_members(tenant_id,member_id);
CREATE TABLE IF NOT EXISTS task_templates (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
 data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(tenant_id,id)
);
-- 运营首页布局是一份整文档，按租户 revision 做乐观锁；缺失时学员端不渲染轮播与专区。
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS home_layout JSONB;
CREATE TABLE IF NOT EXISTS notices (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), title TEXT NOT NULL,
 body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('draft','published','archived')),
 published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS notices_tenant ON notices(tenant_id,status,created_at DESC);
-- 知识正文按需读取（`/knowledge/:id/content`）：列表只带字符数，正文单独取。
ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS text_content TEXT;
-- 成员列表的稳定顺序：同一员工编号下按 id 兜底，分页才有确定边界。
CREATE INDEX IF NOT EXISTS members_tenant_employee ON members(tenant_id,employee_no,id);
