-- 组织（organizations）与多组织成员关系。
-- 过渡期 organization 与 tenant 一一对应（id 同值），既有 tenant_id 语义与会话字段全部不变；
-- 一个账号可同时属于多个组织，由 org_members 表达。
CREATE TABLE IF NOT EXISTS organizations (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, short_name TEXT NOT NULL,
 industry TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('active','suspended','dissolved')),
 owner_account_id TEXT, departments JSONB NOT NULL DEFAULT '[]',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS org_members (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), account_id TEXT NOT NULL REFERENCES accounts(id),
 role TEXT NOT NULL CHECK(role IN ('owner','manager','member')), department TEXT NOT NULL DEFAULT '',
 employee_no TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK(status IN ('active','inactive')),
 joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(org_id,account_id), UNIQUE(org_id,id)
);
CREATE INDEX IF NOT EXISTS org_members_account ON org_members(account_id,status);
CREATE TABLE IF NOT EXISTS org_applications (
 id TEXT PRIMARY KEY, applicant_account_id TEXT NOT NULL REFERENCES accounts(id),
 name TEXT NOT NULL, industry TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
 code TEXT, submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(), reviewed_at TIMESTAMPTZ, reviewer_account_id TEXT, comment TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS org_applications_pending ON org_applications(applicant_account_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS org_applications_status ON org_applications(status,submitted_at DESC);
CREATE TABLE IF NOT EXISTS org_join_requests (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), account_id TEXT NOT NULL REFERENCES accounts(id),
 message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
 submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(), reviewed_at TIMESTAMPTZ, reviewer_account_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS org_join_requests_pending ON org_join_requests(org_id,account_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS org_invitations (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), email TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','manager','member')),
 invited_by TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_invitations_org ON org_invitations(org_id,created_at DESC);
CREATE INDEX IF NOT EXISTS org_invitations_email ON org_invitations(lower(email),accepted_at);
-- 平台操作不属于任何 tenant，audit_logs 的 tenant_id 外键写不进去，单独一张表，查询时与 audit_logs 合并。
CREATE TABLE IF NOT EXISTS platform_audit (
 id TEXT PRIMARY KEY, actor_account_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_audit_created ON platform_audit(created_at DESC);

-- 回填：每个 tenant 一条 organization，id 与 tenant 同值；code 取默认编号，后续由平台改号。
INSERT INTO organizations(id,name,code,short_name,industry,description,status,departments,created_at)
 SELECT t.id,t.name,COALESCE(NULLIF(upper(left(md5(t.id),8)),''),'ORG'),t.short_name,'',t.description,'active',t.departments,t.created_at
 FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id=t.id)
 ON CONFLICT DO NOTHING;
-- 成员关系回填：企业管理员→owner，部门管理员/内容作者→manager，学员→member；员工编号与部门原样保留。
INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status,joined_at)
 SELECT m.id,m.tenant_id,m.account_id,
   CASE m.role WHEN '企业管理员' THEN 'owner' WHEN '部门管理员' THEN 'manager' WHEN '内容作者' THEN 'manager' ELSE 'member' END,
   m.department,m.employee_no,CASE WHEN m.active THEN 'active' ELSE 'inactive' END,now()
 FROM members m
 WHERE m.account_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id=m.tenant_id AND om.account_id=m.account_id)
 ON CONFLICT DO NOTHING;
UPDATE organizations o SET owner_account_id=(
  SELECT om.account_id FROM org_members om WHERE om.org_id=o.id AND om.role='owner' AND om.status='active'
  ORDER BY om.joined_at LIMIT 1
) WHERE o.owner_account_id IS NULL;
INSERT INTO schema_migrations(version) VALUES(13) ON CONFLICT DO NOTHING;
