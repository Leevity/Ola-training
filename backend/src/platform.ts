import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import type { Actor } from './auth.ts';
import { bad, conflict, forbidden, missing } from './errors.ts';
import { id } from './schemas.ts';
import { newToken, tokenHash } from './auth/password.ts';
import { nextOrgCode } from './orgs.ts';

const audit = (actorId: string, action: string, target: string) =>
  [randomBytes(16).toString('hex'), actorId, action, target.slice(0, 1000)] as const;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

export const requirePlatform = (req: FastifyRequest): Actor => {
  const a = req.actor!;
  if (!a.platformAdmin) throw forbidden();
  return a;
};

const mapOrganization = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  code: r.code,
  shortName: r.short_name,
  industry: r.industry,
  description: r.description,
  status: r.status,
  ownerAccountId: r.owner_account_id,
  createdAt: iso(r.created_at),
  members: Number(r.members ?? 0),
  activeMembers: Number(r.active_members ?? 0),
  courses: Number(r.courses ?? 0),
  lastSeenAt: iso(r.last_seen_at),
  voiceMinutes: Math.round(Number(r.audio_ms ?? 0) / 60000),
});

const ORG_COUNTS = `(SELECT count(*)::int FROM org_members m WHERE m.org_id=o.id) AS members,
 (SELECT count(*)::int FROM org_members m WHERE m.org_id=o.id AND m.status='active') AS active_members,
 (SELECT count(*)::int FROM courses c WHERE c.tenant_id=o.id) AS courses,
 (SELECT max(s.last_seen_at) FROM sessions s WHERE s.tenant_id=o.id) AS last_seen_at,
 COALESCE((SELECT sum(u.audio_ms)::int FROM usage_events u WHERE u.tenant_id=o.id AND u.created_at>=date_trunc('month',now())),0) AS audio_ms`;

const mapApplication = (r: Record<string, any>) => ({
  id: r.id,
  applicantAccountId: r.applicant_account_id,
  applicantName: r.applicant_name ?? null,
  applicantEmail: r.applicant_email ?? null,
  name: r.name,
  industry: r.industry,
  description: r.description,
  reason: r.reason,
  status: r.status,
  code: r.code,
  submittedAt: iso(r.submitted_at),
  reviewedAt: iso(r.reviewed_at),
  comment: r.comment,
});

export async function registerPlatformRoutes(app: FastifyInstance, db: Database, config: Config) {
  const prefix = '/api/platform';

  app.get(`${prefix}/organizations`, async (req) => {
    requirePlatform(req);
    const rows = (
      await db.query(
        `SELECT o.*,${ORG_COUNTS} FROM organizations o WHERE o.status<>'dissolved' ORDER BY o.name`,
      )
    ).rows;
    return { items: rows.map(mapOrganization) };
  });

  app.get(`${prefix}/organizations/:id`, async (req) => {
    requirePlatform(req);
    const orgId = id.parse((req.params as { id: string }).id);
    const row = (await db.query(`SELECT o.*,${ORG_COUNTS} FROM organizations o WHERE o.id=$1`, [orgId]))
      .rows[0];
    if (!row) throw missing();
    return mapOrganization(row);
  });

  app.put(`${prefix}/organizations/:id`, async (req) => {
    const a = requirePlatform(req);
    const orgId = id.parse((req.params as { id: string }).id);
    const input = z
      .object({
        name: z.string().trim().min(2).max(100),
        shortName: z.string().trim().min(1).max(30),
        industry: z.string().trim().max(80).default(''),
        description: z.string().trim().max(2000).default(''),
      })
      .parse(req.body);
    await db.transaction(async (tx) => {
      const updated = await tx.query(
        'UPDATE organizations SET name=$1,short_name=$2,industry=$3,description=$4 WHERE id=$5 RETURNING id',
        [input.name, input.shortName, input.industry, input.description, orgId],
      );
      if (!updated.rows.length) throw missing();
      // 过渡期 tenant 与 organization 同 id，资料要同步，否则老接口读到的仍是旧名字。
      await tx.query('UPDATE tenants SET name=$1,short_name=$2,description=$3 WHERE id=$4', [
        input.name,
        input.shortName,
        input.description,
        orgId,
      ]);
      await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
        ...audit(a.accountId, '修改组织资料', input.name),
      ]);
    });
    return { ok: true };
  });

  app.post(`${prefix}/organizations/:id/suspend`, async (req) => {
    const a = requirePlatform(req);
    const orgId = id.parse((req.params as { id: string }).id);
    const input = z.object({ suspended: z.boolean() }).parse(req.body);
    const org = (await db.query('SELECT id,name FROM organizations WHERE id=$1', [orgId])).rows[0];
    if (!org) throw missing();
    if (orgId === a.tenantId) throw bad('不能停用当前所在组织');
    await db.transaction(async (tx) => {
      await tx.query('UPDATE organizations SET status=$1 WHERE id=$2', [
        input.suspended ? 'suspended' : 'active',
        orgId,
      ]);
      if (input.suspended) await tx.query('DELETE FROM sessions WHERE tenant_id=$1', [orgId]);
      await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
        ...audit(a.accountId, input.suspended ? '停用组织' : '恢复组织', org.name),
      ]);
    });
    return { ok: true };
  });

  // —— 组织创建申请审核 ——
  const applicationSelect = `SELECT p.*,ac.email AS applicant_email,m.name AS applicant_name FROM org_applications p
    LEFT JOIN accounts ac ON ac.id=p.applicant_account_id
    LEFT JOIN (SELECT account_id,min(name) AS name FROM members GROUP BY account_id) m ON m.account_id=p.applicant_account_id`;

  app.get(`${prefix}/org-applications`, async (req) => {
    requirePlatform(req);
    const q = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }).parse(req.query);
    const rows = (
      await db.query(
        `${applicationSelect} WHERE ($1::text IS NULL OR p.status=$1) ORDER BY p.submitted_at DESC LIMIT 200`,
        [q.status ?? null],
      )
    ).rows;
    return { items: rows.map(mapApplication) };
  });

  /** 通过后在一个事务里建 tenant + organization（同 id）+ owner 成员关系，并分配 OLA 编号。 */
  app.post(`${prefix}/org-applications/:id/review`, async (req) => {
    const a = requirePlatform(req);
    const applicationId = id.parse((req.params as { id: string }).id);
    const input = z
      .object({ approved: z.boolean(), comment: z.string().trim().max(1000).default('') })
      .parse(req.body);
    return db.transaction(async (tx) => {
      const application = (
        await tx.query('SELECT * FROM org_applications WHERE id=$1 FOR UPDATE', [applicationId])
      ).rows[0];
      if (!application) throw missing();
      if (application.status !== 'pending') throw conflict('该申请已处理');
      if (!input.approved) {
        await tx.query(
          "UPDATE org_applications SET status='rejected',reviewed_at=now(),reviewer_account_id=$2,comment=$3 WHERE id=$1",
          [applicationId, a.accountId, input.comment],
        );
        await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
          ...audit(a.accountId, '拒绝组织创建申请', application.name),
        ]);
        return { ok: true, status: 'rejected' };
      }
      const orgId = randomUUID();
      const code = await nextOrgCode(tx);
      const account = (
        await tx.query('SELECT id,email FROM accounts WHERE id=$1', [application.applicant_account_id])
      ).rows[0];
      if (!account) throw bad('申请人账号不存在');
      await tx.query(
        'INSERT INTO tenants(id,name,short_name,description,departments) VALUES($1,$2,$3,$4,$5)',
        [
          orgId,
          application.name,
          application.name.slice(0, 12),
          application.description,
          JSON.stringify(['综合部']),
        ],
      );
      await tx.query(
        "INSERT INTO organizations(id,name,code,short_name,industry,description,status,owner_account_id,departments) VALUES($1,$2,$3,$4,$5,$6,'active',$7,$8)",
        [
          orgId,
          application.name,
          code,
          application.name.slice(0, 12),
          application.industry,
          application.description,
          account.id,
          JSON.stringify(['综合部']),
        ],
      );
      const memberId = randomUUID();
      await tx.query(
        "INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status) VALUES($1,$2,$3,'owner','综合部','ADMIN','active')",
        [memberId, orgId, account.id],
      );
      // 老接口（成员列表、任务分配）仍读 members 表，同步写入一条企业管理员记录。
      if (
        (await tx.query('SELECT 1 FROM members WHERE tenant_id=$1 AND account_id=$2', [orgId, account.id]))
          .rows.length === 0
      )
        await tx.query(
          "INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,'ADMIN','综合部','企业管理员',TRUE)",
          [memberId, orgId, account.id, account.email.split('@')[0]],
        );
      await tx.query(
        "UPDATE org_applications SET status='approved',code=$2,reviewed_at=now(),reviewer_account_id=$3,comment=$4 WHERE id=$1",
        [applicationId, code, a.accountId, input.comment],
      );
      await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
        ...audit(a.accountId, '通过组织创建申请', `${application.name}（${code}）`),
      ]);
      return { ok: true, status: 'approved', orgId, code };
    });
  });

  // —— 账号管理 ——
  app.get(`${prefix}/accounts`, async (req) => {
    requirePlatform(req);
    const q = z
      .object({
        query: z.string().trim().max(120).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    const like = q.query ? `%${q.query}%` : null;
    const where = `($1::text IS NULL OR ac.email ILIKE $1 OR EXISTS(SELECT 1 FROM members m WHERE m.account_id=ac.id AND m.name ILIKE $1))`;
    const total = (await db.query(`SELECT count(*)::int AS count FROM accounts ac WHERE ${where}`, [like]))
      .rows[0].count;
    const rows = (
      await db.query(
        `SELECT ac.id,ac.email,ac.active,ac.created_at,ac.platform_admin,ac.must_change_password,ac.locked_until,
           (SELECT max(s.last_seen_at) FROM sessions s WHERE s.account_id=ac.id) AS last_seen_at,
           (SELECT count(*)::int FROM org_members om WHERE om.account_id=ac.id AND om.status='active') AS orgs
         FROM accounts ac WHERE ${where} ORDER BY ac.created_at DESC LIMIT $2 OFFSET $3`,
        [like, q.limit, q.offset],
      )
    ).rows;
    return {
      items: rows.map((r) => ({
        id: r.id,
        email: r.email,
        status: r.active ? 'active' : 'disabled',
        platformAdmin: r.platform_admin,
        mustChangePassword: r.must_change_password,
        locked: Boolean(r.locked_until && new Date(r.locked_until).getTime() > Date.now()),
        orgs: Number(r.orgs),
        createdAt: iso(r.created_at),
        lastSeenAt: iso(r.last_seen_at),
      })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  });

  /** 重置密码只返回一次性链接，明文密码永不下发；链接 30 分钟有效、只能用一次。 */
  app.post(`${prefix}/accounts/:id/reset-password`, async (req) => {
    const a = requirePlatform(req);
    const accountId = id.parse((req.params as { id: string }).id);
    const account = (await db.query('SELECT id,email FROM accounts WHERE id=$1', [accountId])).rows[0];
    if (!account) throw missing();
    const token = newToken();
    await db.query(
      "INSERT INTO password_resets(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",
      [tokenHash(token), account.id],
    );
    await db.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
      ...audit(a.accountId, '生成密码重置链接', account.email),
    ]);
    return {
      link: `${config.origin.replace(/\/+$/, '')}/#reset-password?token=${encodeURIComponent(token)}`,
      expiresInMinutes: 30,
    };
  });

  app.post(`${prefix}/accounts/:id/status`, async (req) => {
    const a = requirePlatform(req);
    const accountId = id.parse((req.params as { id: string }).id);
    const input = z.object({ status: z.enum(['active', 'disabled']) }).parse(req.body);
    if (accountId === a.accountId) throw bad('不能停用当前登录的账号');
    await db.transaction(async (tx) => {
      const updated = await tx.query('UPDATE accounts SET active=$1 WHERE id=$2 RETURNING email', [
        input.status === 'active',
        accountId,
      ]);
      if (!updated.rows.length) throw missing();
      if (input.status === 'disabled')
        await tx.query('DELETE FROM sessions WHERE account_id=$1', [accountId]);
      await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
        ...audit(a.accountId, input.status === 'disabled' ? '停用账号' : '恢复账号', updated.rows[0].email),
      ]);
    });
    return { ok: true };
  });

  // —— 平台审计：platform_audit + 各企业 audit_logs 合并按时间倒序 ——
  app.get(`${prefix}/audit`, async (req) => {
    requirePlatform(req);
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    const rows = (
      await db.query(
        `SELECT * FROM (
           SELECT p.id,p.action,p.target,p.created_at,p.actor_account_id,ac.email AS actor_email,'platform' AS scope
           FROM platform_audit p LEFT JOIN accounts ac ON ac.id=p.actor_account_id
           UNION ALL
           SELECT a.id,a.action,a.target,a.created_at,a.actor_id,ac2.email,a.tenant_id
           FROM audit_logs a LEFT JOIN accounts ac2 ON ac2.id=a.actor_id
         ) x ORDER BY x.created_at DESC LIMIT $1 OFFSET $2`,
        [q.limit, q.offset],
      )
    ).rows;
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        target: r.target,
        scope: r.scope,
        actorEmail: r.actor_email,
        at: iso(r.created_at),
      })),
      limit: q.limit,
      offset: q.offset,
    };
  });

  app.get(`${prefix}/usage`, async (req) => {
    requirePlatform(req);
    const rows = (
      await db.query(
        `SELECT u.tenant_id,t.name,u.category,u.provider,count(*)::int AS calls,
           COALESCE(sum(u.audio_ms),0)::int AS audio_ms,COALESCE(sum(u.characters),0)::int AS characters
         FROM usage_events u JOIN tenants t ON t.id=u.tenant_id
         WHERE u.created_at>=date_trunc('month',now())
         GROUP BY u.tenant_id,t.name,u.category,u.provider ORDER BY t.name,u.category`,
      )
    ).rows;
    return {
      items: rows.map((row) => ({
        tenantId: row.tenant_id,
        tenantName: row.name,
        category: row.category,
        provider: row.provider,
        calls: Number(row.calls),
        audioMinutes: Math.round(Number(row.audio_ms) / 60000),
        characters: Number(row.characters),
      })),
    };
  });
}
