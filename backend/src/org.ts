import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import { bad, conflict, HttpError, missing } from './errors.ts';
import { id } from './schemas.ts';
import { newToken, tokenHash } from './auth/password.ts';
import { mapOrg, mapOrgMember, orgFromRequest, requireOrg, type OrgRole } from './orgs.ts';
import { deliverMail } from './notify/index.ts';

const ROLE_LABELS: Record<OrgRole, string> = {
  owner: '组织创建者',
  manager: '组织管理员',
  member: '基础用户',
};
const INVITE_DAYS = 7;

/** 组织端审计：租户与组织同 id，所以 audit_logs 直接可写；actions 与 mutation 保持同一粒度。 */
export async function orgAudit(
  tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  orgId: string,
  actorId: string,
  action: string,
  target: string,
) {
  await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
    randomBytes(16).toString('hex'),
    orgId,
    actorId,
    action,
    target.slice(0, 1000),
  ]);
}

const mapInvitation = (r: Record<string, any>) => ({
  id: r.id,
  orgId: r.org_id,
  email: r.email,
  role: r.role,
  invitedBy: r.invited_by,
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  expiresAt: r.expires_at instanceof Date ? r.expires_at.toISOString() : r.expires_at,
  status: r.accepted_at
    ? 'accepted'
    : r.revoked_at
      ? 'revoked'
      : new Date(r.expires_at).getTime() < Date.now()
        ? 'expired'
        : 'pending',
});

const mapJoinRequest = (r: Record<string, any>) => ({
  id: r.id,
  orgId: r.org_id,
  accountId: r.account_id,
  accountEmail: r.email,
  message: r.message,
  status: r.status,
  submittedAt: r.submitted_at instanceof Date ? r.submitted_at.toISOString() : r.submitted_at,
  reviewedAt: r.reviewed_at ?? null,
});

export async function registerOrgRoutes(app: FastifyInstance, db: Database, config: Config) {
  const prefix = '/api/orgs/:orgId';

  app.get(`${prefix}/profile`, async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const row = (await db.query('SELECT * FROM organizations WHERE id=$1', [orgId])).rows[0];
    const revision =
      (await db.query('SELECT revision FROM tenants WHERE id=$1', [orgId])).rows[0]?.revision ?? 1;
    return { ...mapOrg(row), revision, role: requireOrg(req.actor!, orgId) };
  });

  app.put(`${prefix}/profile`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'owner');
    const a = req.actor!;
    const input = z
      .object({
        name: z.string().trim().min(2).max(100),
        shortName: z.string().trim().min(1).max(30),
        industry: z.string().trim().max(80).default(''),
        description: z.string().trim().max(2000).default(''),
        departments: z.array(z.string().trim().min(1).max(80)).min(1).max(100),
      })
      .parse(req.body);
    const departments = [...new Set(input.departments)];
    return db.transaction(async (tx) => {
      const current = (await tx.query('SELECT revision FROM tenants WHERE id=$1 FOR UPDATE', [orgId]))
        .rows[0];
      if (!current) throw missing();
      const expected = req.headers['if-match'];
      if (expected !== undefined && String(expected).replaceAll('"', '') !== String(current.revision))
        throw conflict();
      const removed = (await tx.query('SELECT department FROM members WHERE tenant_id=$1', [orgId])).rows
        .map((r) => r.department)
        .filter((d) => d && !departments.includes(d));
      if (removed.length)
        throw conflict(`待移除部门仍有成员（${[...new Set(removed)].join('、')}），请先调整成员部门`);
      await tx.query(
        'UPDATE organizations SET name=$1,short_name=$2,industry=$3,description=$4,departments=$5 WHERE id=$6',
        [input.name, input.shortName, input.industry, input.description, JSON.stringify(departments), orgId],
      );
      await tx.query('UPDATE tenants SET name=$1,short_name=$2,description=$3,departments=$4 WHERE id=$5', [
        input.name,
        input.shortName,
        input.description,
        JSON.stringify(departments),
        orgId,
      ]);
      await tx.query('UPDATE tenants SET revision=revision+1 WHERE id=$1', [orgId]);
      await orgAudit(tx, orgId, a.accountId, '更新组织资料', input.name);
      return { ok: true };
    });
  });

  // —— 成员与角色 ——
  app.get(`${prefix}/members`, async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const q = z
      .object({
        query: z.string().trim().max(120).optional(),
        department: z.string().trim().max(80).optional(),
        role: z.enum(['owner', 'manager', 'member']).optional(),
        status: z.enum(['active', 'inactive']).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    const params: unknown[] = [
      orgId,
      q.query ? `%${q.query}%` : null,
      q.department ?? null,
      q.role ?? null,
      q.status ?? null,
    ];
    const where = `om.org_id=$1 AND ($2::text IS NULL OR om.employee_no ILIKE $2 OR ac.email ILIKE $2 OR m.name ILIKE $2)
      AND ($3::text IS NULL OR om.department=$3) AND ($4::text IS NULL OR om.role=$4) AND ($5::text IS NULL OR om.status=$5)`;
    const total = (
      await db.query(
        `SELECT count(*)::int AS count FROM org_members om LEFT JOIN accounts ac ON ac.id=om.account_id
         LEFT JOIN members m ON m.tenant_id=om.org_id AND m.account_id=om.account_id WHERE ${where}`,
        params,
      )
    ).rows[0].count;
    const items = (
      await db.query(
        `SELECT om.*,ac.email,m.name FROM org_members om LEFT JOIN accounts ac ON ac.id=om.account_id
         LEFT JOIN members m ON m.tenant_id=om.org_id AND m.account_id=om.account_id
         WHERE ${where} ORDER BY om.role,om.employee_no,om.id LIMIT $6 OFFSET $7`,
        [...params, q.limit, q.offset],
      )
    ).rows.map(mapOrgMember);
    return { items, total, limit: q.limit, offset: q.offset, role: requireOrg(req.actor!, orgId) };
  });

  app.put(`${prefix}/members/:id`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const a = req.actor!;
    const memberId = id.parse((req.params as { id: string }).id);
    const input = z
      .object({
        role: z.enum(['owner', 'manager', 'member']),
        department: z.string().trim().max(80),
        status: z.enum(['active', 'inactive']),
      })
      .parse(req.body);
    return db.transaction(async (tx) => {
      const prior = (await tx.query('SELECT * FROM org_members WHERE org_id=$1 AND id=$2', [orgId, memberId]))
        .rows[0];
      if (!prior) throw missing();
      // 只有组织创建者能变更角色；管理员只能调整部门与启停。
      if (input.role !== prior.role && requireOrg(a, orgId) !== 'owner')
        throw new HttpError(403, 'ORG_FORBIDDEN', '只有组织创建者可以变更成员角色');
      if (prior.role === 'owner' && (input.role !== 'owner' || input.status !== 'active')) {
        const owners = (
          await tx.query(
            "SELECT count(*)::int AS count FROM org_members WHERE org_id=$1 AND role='owner' AND status='active'",
            [orgId],
          )
        ).rows[0].count;
        if (owners <= 1) throw conflict('不能停用或降级最后一名组织创建者');
      }
      const departments: string[] =
        (await tx.query('SELECT departments FROM tenants WHERE id=$1', [orgId])).rows[0]?.departments ?? [];
      if (input.department && !departments.includes(input.department)) throw bad('所属部门不存在');
      await tx.query('UPDATE org_members SET role=$1,department=$2,status=$3 WHERE org_id=$4 AND id=$5', [
        input.role,
        input.department,
        input.status,
        orgId,
        memberId,
      ]);
      // 老接口仍读 members 表：角色与启停要同步，否则 bootstrap/任务分配看到的还是旧数据。
      const legacyRole =
        input.role === 'owner' ? '企业管理员' : input.role === 'manager' ? '部门管理员' : '学员';
      await tx.query(
        'UPDATE members SET role=$1,department=$2,active=$3 WHERE tenant_id=$4 AND account_id=$5',
        [legacyRole, input.department, input.status === 'active', orgId, prior.account_id],
      );
      if (input.status === 'inactive')
        await tx.query('DELETE FROM sessions WHERE account_id=$1 AND tenant_id=$2', [
          prior.account_id,
          orgId,
        ]);
      await orgAudit(tx, orgId, a.accountId, input.status === 'inactive' ? '停用成员' : '更新成员', memberId);
      return { ok: true };
    });
  });

  // —— 加入申请 ——
  app.get(`${prefix}/join-requests`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const q = z
      .object({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') })
      .parse(req.query);
    const items = (
      await db.query(
        `SELECT r.*,ac.email FROM org_join_requests r LEFT JOIN accounts ac ON ac.id=r.account_id
         WHERE r.org_id=$1 AND r.status=$2 ORDER BY r.submitted_at DESC LIMIT 200`,
        [orgId, q.status],
      )
    ).rows.map(mapJoinRequest);
    return { items };
  });

  app.post(`${prefix}/join-requests/:id/review`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const a = req.actor!;
    const requestId = id.parse((req.params as { id: string }).id);
    const input = z.object({ approved: z.boolean() }).parse(req.body);
    return db.transaction(async (tx) => {
      const request = (
        await tx.query('SELECT * FROM org_join_requests WHERE id=$1 AND org_id=$2 FOR UPDATE', [
          requestId,
          orgId,
        ])
      ).rows[0];
      if (!request) throw missing();
      if (request.status !== 'pending') throw conflict('该申请已处理');
      await tx.query(
        'UPDATE org_join_requests SET status=$1,reviewed_at=now(),reviewer_account_id=$2 WHERE id=$3',
        [input.approved ? 'approved' : 'rejected', a.accountId, requestId],
      );
      if (input.approved) {
        const existing = (
          await tx.query('SELECT id FROM org_members WHERE org_id=$1 AND account_id=$2', [
            orgId,
            request.account_id,
          ])
        ).rows[0];
        if (existing) await tx.query("UPDATE org_members SET status='active' WHERE id=$1", [existing.id]);
        else
          await tx.query(
            "INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status) VALUES($1,$2,$3,'member','',$4,'active')",
            [randomUUID(), orgId, request.account_id, `JOIN-${String(request.account_id).slice(0, 8)}`],
          );
        // 老接口仍读 members 表：同步一条学员记录，学员端与任务分配才能看到这个账号。
        const account = (await tx.query('SELECT email FROM accounts WHERE id=$1', [request.account_id]))
          .rows[0];
        if (
          !(
            await tx.query('SELECT 1 FROM members WHERE tenant_id=$1 AND account_id=$2', [
              orgId,
              request.account_id,
            ])
          ).rows.length
        )
          await tx.query(
            "INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,$5,'','学员',TRUE)",
            [
              randomUUID(),
              orgId,
              request.account_id,
              String(account?.email ?? 'member').split('@')[0],
              `JOIN-${String(request.account_id).slice(0, 8)}`,
            ],
          );
      }
      await orgAudit(
        tx,
        orgId,
        a.accountId,
        input.approved ? '通过加入申请' : '拒绝加入申请',
        request.account_id,
      );
      return { ok: true };
    });
  });

  // —— 邀请 ——
  app.get(`${prefix}/invitations`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const items = (
      await db.query('SELECT * FROM org_invitations WHERE org_id=$1 ORDER BY created_at DESC LIMIT 200', [
        orgId,
      ])
    ).rows.map(mapInvitation);
    return { items, inviteUrl: `${config.origin.replace(/\/+$/, '')}/#/invite?token=` };
  });

  app.post(`${prefix}/invitations`, async (req, reply) => {
    const { orgId, org } = await orgFromRequest(req, db, 'manager');
    const a = req.actor!;
    const input = z
      .object({
        email: z
          .email()
          .max(254)
          .transform((v) => v.toLowerCase()),
        role: z.enum(['owner', 'manager', 'member']).default('member'),
      })
      .parse(req.body);
    if (input.role !== 'member' && requireOrg(a, orgId) !== 'owner')
      throw new HttpError(403, 'ORG_FORBIDDEN', '只有组织创建者可以邀请管理员');
    const account = (await db.query('SELECT id,email FROM accounts WHERE email=$1', [input.email])).rows[0];
    if (
      account &&
      (await db.query('SELECT 1 FROM org_members WHERE org_id=$1 AND account_id=$2', [orgId, account.id]))
        .rows.length
    )
      throw conflict('该账号已是组织成员');
    const token = newToken();
    const invitationId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        'DELETE FROM org_invitations WHERE org_id=$1 AND lower(email)=lower($2) AND accepted_at IS NULL AND revoked_at IS NULL',
        [orgId, input.email],
      );
      await tx.query(
        "INSERT INTO org_invitations(id,org_id,email,role,invited_by,token_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '7 days')",
        [invitationId, orgId, input.email, input.role, a.accountId, tokenHash(token)],
      );
      await orgAudit(tx, orgId, a.accountId, '邀请成员', input.email);
    });
    const link = `${config.origin.replace(/\/+$/, '')}/#/invite?token=${encodeURIComponent(token)}`;
    const delivery = await deliverMail(config, {
      kind: 'org-invite',
      to: input.email,
      subject: `邀请你加入${org.name}`,
      text: [
        `${input.email.split('@')[0]}，你好：`,
        '',
        `${org.name} 邀请你加入（${INVITE_DAYS} 天内有效）。${account ? '用此邮箱登录后打开下面的链接即可加入：' : '请先用此邮箱注册个人账号，再打开下面的链接：'}`,
        link,
        '',
        '链接仅可使用一次；如果已过期，请联系组织管理员重新发送。',
      ].join('\n'),
    }).then(
      (r) => r.delivered,
      () => null,
    );
    // 只有投递到本地 outbox（开发/测试没有 SMTP）时回显链接，方便管理员转发；真实投递成功则不回显。
    void reply;
    return {
      id: invitationId,
      link: delivery === 'outbox' ? link : null,
      expiresInDays: INVITE_DAYS,
    };
  });

  app.delete(`${prefix}/invitations/:id`, async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const invitationId = id.parse((req.params as { id: string }).id);
    const result = await db.query(
      'UPDATE org_invitations SET revoked_at=now() WHERE id=$1 AND org_id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',
      [invitationId, orgId],
    );
    if (!result.rows.length) throw missing();
    return { ok: true };
  });

  // —— 角色说明：静态定义 + 当前人数，供前端只读展示 ——
  app.get(`${prefix}/roles`, async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const counts = (
      await db.query(
        "SELECT role,count(*)::int AS count FROM org_members WHERE org_id=$1 AND status='active' GROUP BY role",
        [orgId],
      )
    ).rows;
    const permissions: Record<OrgRole, string[]> = {
      owner: ['组织资料与部门', '成员与角色', '全部内容与任务', '运营管理与报表', '系统设置与安全策略'],
      manager: ['课程、知识、任务与运营管理', '报表与导出', '成员只读', '不能变更角色或安全策略'],
      member: ['学员端学习空间', '不能进入组织管理端'],
    };
    return {
      items: (['owner', 'manager', 'member'] as const).map((role) => ({
        role,
        label: ROLE_LABELS[role],
        members: Number(counts.find((c) => c.role === role)?.count ?? 0),
        permissions: permissions[role],
      })),
    };
  });
}

export type { FastifyRequest };
