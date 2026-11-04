import type { FastifyRequest } from 'fastify';
import type { Queryable } from './db.ts';
import type { Actor } from './auth.ts';
import { HttpError, missing } from './errors.ts';

/**
 * 组织与租户在过渡期一一对应（`organizations.id === tenants.id`，由 013 回填、由平台审核在建租户时同步建组织）。
 * 组织级接口一律走 `/api/orgs/:orgId/...`，这里集中处理「参数解析 + 成员关系校验 + 等级判定」。
 */
export type OrgRole = 'owner' | 'manager' | 'member';
export type OrgLevel = OrgRole;

/**
 * 停放租户：个人账号注册后、以及平台管理员尚未入组时，会话必须先落在一个满足
 * `sessions.tenant_id` 外键的租户上，`default` 就是这个占位企业（见 `accounts.ts` 与 `auth.ts`）。
 * 它不是一家真实企业，因此不能被匿名搜索到，也不能被申请加入。
 */
export const PARKING_TENANT_ID = 'default';

const RANK: Record<OrgRole, number> = { member: 1, manager: 2, owner: 3 };

export type Membership = { orgId: string; memberId: string; role: OrgRole; department: string };

/** 账号所属的全部有效组织（含回填缺失时按 members 推导的兼容分支）。 */
export async function membershipsOf(db: Queryable, accountId: string): Promise<Membership[]> {
  const rows = (
    await db.query(
      `SELECT om.org_id,om.id AS member_id,om.role,om.department FROM org_members om
       JOIN organizations o ON o.id=om.org_id
       WHERE om.account_id=$1 AND om.status='active' AND o.status='active'
       UNION ALL
       SELECT m.tenant_id,m.id,CASE m.role WHEN '企业管理员' THEN 'owner' WHEN '部门管理员' THEN 'manager' WHEN '内容作者' THEN 'manager' ELSE 'member' END,m.department
       FROM members m JOIN tenants t ON t.id=m.tenant_id
       WHERE m.account_id=$1 AND m.active=TRUE
         AND NOT EXISTS (SELECT 1 FROM org_members om2 WHERE om2.org_id=m.tenant_id AND om2.account_id=m.account_id)`,
      [accountId],
    )
  ).rows;
  return rows.map((r) => ({
    orgId: r.org_id,
    memberId: r.member_id,
    role: r.role as OrgRole,
    department: r.department,
  }));
}

export const roleOf = (
  a: Actor,
  orgId: string,
  options: { legacyFallback?: boolean } = {},
): OrgRole | null => {
  if (a.platformAdmin) return 'owner';
  const known = a.memberships?.find((m) => m.orgId === orgId);
  if (known) return known.role;
  // 过渡期加入组织的账号可能已有 members 记录、但 org_members 尚未回填，此时按「至少是成员」放行只读接口。
  if (options.legacyFallback && orgId === (a.sessionTenantId ?? a.tenantId)) return 'member';
  return null;
};

/**
 * 组织级权限校验。平台超管对任何组织视为 owner（但仍要求组织存在且未解散）。
 * 返回请求上下文里的组织角色，调用方据此决定只读还是可写。
 */
export function requireOrg(a: Actor, orgId: string, level: OrgLevel = 'member'): OrgRole {
  const role = roleOf(a, orgId, { legacyFallback: level === 'member' });
  if (!role) throw new HttpError(403, 'ORG_FORBIDDEN', '你不在该组织中，无法访问');
  if (RANK[role] < RANK[level]) throw new HttpError(403, 'ORG_FORBIDDEN', '当前角色没有此操作权限');
  return role;
}

/** 组织存在性校验：解散/停用的组织不再接受任何组织级请求。 */
export async function liveOrg(db: Queryable, orgId: string) {
  const row = (await db.query('SELECT id,name,status FROM organizations WHERE id=$1', [orgId])).rows[0];
  if (!row) throw missing();
  if (row.status !== 'active')
    throw new HttpError(
      403,
      'ORG_INACTIVE',
      row.status === 'suspended' ? '组织已停用，请联系平台管理员' : '组织已解散',
    );
  return row;
}

/** 解析 `/api/orgs/:orgId/...` 的 orgId：校验成员关系，再读取一次会话。 */
export async function orgFromRequest(req: FastifyRequest, db: Queryable, level: OrgLevel = 'member') {
  const orgId = String((req.params as { orgId?: string }).orgId || '');
  const a = req.actor!;
  // 个人账号（会话还未绑定成员）刚被审核通过或刚接受邀请时，会话快照里还没有这个组织：这里补一次成员关系。
  if (!a.platformAdmin && !a.memberships?.some((m) => m.orgId === orgId)) {
    const fresh = await membershipsOf(db, a.accountId);
    if (fresh.length) {
      a.memberships = fresh;
      const own = fresh.find((m) => m.orgId === orgId);
      // 管理层接口还要看企业角色，会话没有成员时按组织角色给一个等价的企业角色。
      if (own)
        Object.assign(a, {
          liveSession: true,
          role: own.role === 'owner' ? '企业管理员' : own.role === 'member' ? '学员' : '部门管理员',
        });
    }
  }
  requireOrg(a, orgId, level);
  return { orgId, org: await liveOrg(db, orgId) };
}

/** 把「当前组织」切到会话所在的 tenant，供既有 `/api/tenants/:tenantId` 接口继续工作。 */
export async function switchSessionTenant(
  db: Queryable,
  accountId: string,
  sessionHash: string,
  orgId: string,
) {
  await db.query('UPDATE sessions SET tenant_id=$1 WHERE account_id=$2 AND token_hash=$3', [
    orgId,
    accountId,
    sessionHash,
  ]);
}

export const mapOrg = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  code: r.code,
  shortName: r.short_name,
  industry: r.industry,
  description: r.description,
  status: r.status,
  ownerAccountId: r.owner_account_id,
  departments: r.departments ?? [],
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
});

export const mapOrgMember = (r: Record<string, any>) => ({
  id: r.id,
  orgId: r.org_id,
  accountId: r.account_id,
  name: r.name ?? '',
  email: r.email ?? null,
  role: r.role,
  department: r.department,
  employeeNo: r.employee_no,
  status: r.status,
  joinedAt: r.joined_at instanceof Date ? r.joined_at.toISOString() : r.joined_at,
});

/** 组织编号：OLA-0001 起递增；并发审核由唯一索引兜底，冲突时由调用方重试。 */
export async function nextOrgCode(db: Queryable) {
  const row = (
    await db.query(
      "SELECT COALESCE(max(CASE WHEN code ~ '^OLA-[0-9]+$' THEN substring(code from 5)::int END),0) AS n FROM organizations",
    )
  ).rows[0];
  return `OLA-${String(Number(row.n) + 1).padStart(4, '0')}`;
}
