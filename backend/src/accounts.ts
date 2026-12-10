import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database, Queryable, Row } from './db.ts';
import type { Config } from './config.ts';
import type { Actor } from './auth.ts';
import { bad, conflict, forbidden, HttpError, missing } from './errors.ts';
import { id } from './schemas.ts';
import { hashPassword, tokenHash } from './auth/password.ts';
import { startSession } from './auth/sessions.ts';
import { mapOrg, PARKING_TENANT_ID, switchSessionTenant } from './orgs.ts';
import { authenticate } from './auth.ts';

const passwordInput = z.string().min(12).max(128);
const emailInput = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
const audit = (actorId: string, action: string, target: string) =>
  [randomBytes(16).toString('hex'), actorId, action, target.slice(0, 1000)] as const;

/** 个人空间只信账号本身；平台超管不属于任何组织时仍能列全部组织并进入。 */
async function me(db: Queryable, a: Actor) {
  // 成员关系直接在查询里 join 出来：会话里的快照可能早于「刚接受的邀请」或「刚通过的组织申请」。
  const organizations = (
    await db.query(
      a.platformAdmin
        ? `SELECT o.*,om.role,om.id AS member_id,om.department FROM organizations o
           LEFT JOIN org_members om ON om.org_id=o.id AND om.account_id=$1 AND om.status='active'
           WHERE o.status<>'dissolved' ORDER BY o.name`
        : `SELECT o.*,om.role,om.id AS member_id,om.department FROM organizations o
           JOIN org_members om ON om.org_id=o.id AND om.account_id=$1 AND om.status='active'
           WHERE o.status='active' ORDER BY o.name`,
      [a.accountId],
    )
  ).rows.map((row) => ({
    ...mapOrg(row),
    role: row.role ?? (a.platformAdmin ? 'owner' : null),
    memberId: row.member_id ?? null,
    department: row.department ?? '',
    joined: Boolean(row.role) || a.platformAdmin,
  }));
  const applications = (
    await db.query(
      'SELECT id,name,status,code,submitted_at,reviewed_at,comment FROM org_applications WHERE applicant_account_id=$1 ORDER BY submitted_at DESC LIMIT 20',
      [a.accountId],
    )
  ).rows.map(mapApplication);
  const joinRequests = (
    await db.query(
      `SELECT r.id,r.org_id,o.name AS org_name,r.status,r.submitted_at,r.reviewed_at FROM org_join_requests r
       JOIN organizations o ON o.id=r.org_id WHERE r.account_id=$1 ORDER BY r.submitted_at DESC LIMIT 20`,
      [a.accountId],
    )
  ).rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    orgName: r.org_name,
    status: r.status,
    submittedAt: iso(r.submitted_at),
    reviewedAt: iso(r.reviewed_at),
  }));
  const invitations = (
    await db.query(
      `SELECT i.id,i.org_id,o.name AS org_name,i.role,i.expires_at FROM org_invitations i
       JOIN organizations o ON o.id=i.org_id
       WHERE lower(i.email)=lower($1) AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()
       ORDER BY i.created_at DESC`,
      [a.email],
    )
  ).rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    orgName: r.org_name,
    role: r.role,
    expiresAt: iso(r.expires_at),
  }));
  const account = (await db.query('SELECT must_change_password FROM accounts WHERE id=$1', [a.accountId]))
    .rows[0];
  return {
    user: { id: a.accountId, email: a.email, name: a.name, platformAdmin: a.platformAdmin },
    csrf: a.csrf,
    session: { tenantId: a.tenantId, memberId: a.memberId },
    organizations,
    applications,
    joinRequests,
    invitations,
    mustChangePassword: account?.must_change_password === true,
  };
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

const mapApplication = (r: Row) => ({
  id: r.id,
  name: r.name,
  status: r.status,
  code: r.code,
  submittedAt: iso(r.submitted_at),
  reviewedAt: iso(r.reviewed_at),
  comment: r.comment,
});

/** 账号注册后与「平台管理员控制的租户」解耦：新账号没有任何组织，需申请或受邀。 */
async function registerAccount(db: Database, req: FastifyRequest, reply: FastifyReply, config: Config) {
  const input = z
    .object({ name: z.string().trim().min(1).max(30), email: emailInput, password: passwordInput })
    .parse(req.body);
  if ((await db.query('SELECT 1 FROM accounts WHERE email=$1', [input.email])).rows.length)
    throw conflict('该邮箱已注册，请直接登录');
  const accountId = randomUUID();
  const hash = await hashPassword(input.password);
  await db.query('INSERT INTO accounts(id,email,password_hash,password_changed_at) VALUES($1,$2,$3,now())', [
    accountId,
    input.email,
    hash,
  ]);
  // 个人账号不属于任何组织：sessions.tenant_id 有外键，先落到默认租户，进入组织时再切换。
  const tenant = (await db.query("SELECT id FROM tenants WHERE id='default'")).rows[0];
  const home =
    tenant?.id || (await db.query('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0]?.id;
  if (!home) throw bad('平台尚未初始化企业空间，请联系管理员');
  const session = await startSession(req, reply, db, config, { accountId, tenantId: home });
  return { ok: true, csrf: session.csrf, accountId };
}

export async function registerAccountRoutes(app: FastifyInstance, db: Database, config: Config) {
  app.post(
    '/api/accounts/register',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    (req, reply) => registerAccount(db, req, reply, config),
  );

  app.get('/api/accounts/me', async (req) => me(db, req.actor!));

  /** 匿名组织搜索只返回活跃组织的编号/名称/简称，避免未登录者枚举组织成员与课程。 */
  app.get(
    '/api/organizations/search',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const q = z
        .object({ query: z.string().trim().max(120).optional(), code: z.string().trim().max(64).optional() })
        .parse(req.query);
      const keyword = q.code || q.query;
      const rows = (
        await db.query(
          `SELECT id,name,code,short_name,industry FROM organizations
           WHERE status='active' AND id<>$2
             AND ($1::text IS NULL OR code ILIKE $1 OR name ILIKE $1 OR short_name ILIKE $1)
           ORDER BY code LIMIT 20`,
          [keyword ? `%${keyword}%` : null, PARKING_TENANT_ID],
        )
      ).rows;
      return {
        items: rows.map((r) => ({
          id: r.id,
          name: r.name,
          code: r.code,
          shortName: r.short_name,
          industry: r.industry,
        })),
      };
    },
  );

  // —— 创建组织申请 ——
  const applicationInput = z.object({
    name: z.string().trim().min(2).max(100),
    industry: z.string().trim().max(80).default(''),
    description: z.string().trim().max(2000).default(''),
    reason: z.string().trim().max(2000).default(''),
    code: z.string().trim().max(64).optional(),
  });
  app.post('/api/org-applications', async (req) => {
    const a = req.actor!;
    const input = applicationInput.parse(req.body);
    const pending = (
      await db.query("SELECT id FROM org_applications WHERE applicant_account_id=$1 AND status='pending'", [
        a.accountId,
      ])
    ).rows[0];
    if (pending) throw conflict('已有一份待审核的组织创建申请，请等待平台审核');
    if ((await db.query('SELECT 1 FROM organizations WHERE lower(name)=lower($1)', [input.name])).rows.length)
      throw conflict('已有同名组织，请加入已有组织或更换名称');
    const applicationId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO org_applications(id,applicant_account_id,name,industry,description,reason,status,code) VALUES($1,$2,$3,$4,$5,$6,'pending',$7)",
        [
          applicationId,
          a.accountId,
          input.name,
          input.industry,
          input.description,
          input.reason,
          input.code || null,
        ],
      );
      await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
        ...audit(a.accountId, '提交组织创建申请', input.name),
      ]);
    });
    return { id: applicationId, status: 'pending' };
  });

  app.get('/api/org-applications', async (req) => ({
    items: (
      await db.query(
        'SELECT * FROM org_applications WHERE applicant_account_id=$1 ORDER BY submitted_at DESC LIMIT 50',
        [req.actor!.accountId],
      )
    ).rows.map(mapApplication),
  }));

  app.delete('/api/org-applications/:id', async (req) => {
    const a = req.actor!;
    const applicationId = id.parse((req.params as { id: string }).id);
    const result = await db.query(
      "UPDATE org_applications SET status='rejected',reviewed_at=now(),comment='申请人撤回' WHERE id=$1 AND applicant_account_id=$2 AND status='pending' RETURNING id",
      [applicationId, a.accountId],
    );
    if (!result.rows.length) throw missing();
    return { ok: true };
  });

  // —— 加入申请 ——
  app.post('/api/org-join-requests', async (req) => {
    const a = req.actor!;
    const input = z.object({ orgId: id, message: z.string().trim().max(1000).default('') }).parse(req.body);
    const org = (await db.query('SELECT id,name,status FROM organizations WHERE id=$1', [input.orgId]))
      .rows[0];
    if (!org || org.status !== 'active') throw missing();
    // 停放租户不是真实企业：知道它的 id 也不能提交加入申请（与匿名搜索的排除一致）。
    if (org.id === PARKING_TENANT_ID) throw missing();
    if (a.memberships.some((m) => m.orgId === org.id)) throw conflict('你已经是该组织成员');
    const pending = (
      await db.query(
        "SELECT id FROM org_join_requests WHERE org_id=$1 AND account_id=$2 AND status='pending'",
        [org.id, a.accountId],
      )
    ).rows[0];
    if (pending) throw conflict('已提交过加入申请，请等待组织管理员处理');
    const requestId = randomUUID();
    await db.query(
      "INSERT INTO org_join_requests(id,org_id,account_id,message,status) VALUES($1,$2,$3,$4,'pending')",
      [requestId, org.id, a.accountId, input.message],
    );
    return { id: requestId, status: 'pending' };
  });

  app.get('/api/org-join-requests', async (req) => ({
    items: (
      await db.query(
        `SELECT r.id,r.org_id,o.name AS org_name,r.status,r.submitted_at,r.reviewed_at FROM org_join_requests r
         JOIN organizations o ON o.id=r.org_id WHERE r.account_id=$1 ORDER BY r.submitted_at DESC LIMIT 50`,
        [req.actor!.accountId],
      )
    ).rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      orgName: r.org_name,
      status: r.status,
      submittedAt: iso(r.submitted_at),
      reviewedAt: iso(r.reviewed_at),
    })),
  }));

  // —— 邀请（按邮箱，发给已注册账号） ——
  const inviteByToken = async (token: string) =>
    (
      await db.query(
        `SELECT i.*,o.name AS org_name,o.status AS org_status FROM org_invitations i
         JOIN organizations o ON o.id=i.org_id
         WHERE i.token_hash=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()`,
        [tokenHash(token)],
      )
    ).rows[0];

  app.get('/api/org-invitations/:token', async (req) => {
    const token = z
      .string()
      .min(20)
      .max(200)
      .parse((req.params as { token: string }).token);
    const invite = await inviteByToken(token);
    if (!invite || invite.org_status !== 'active') throw conflict('邀请链接无效或已过期，请联系组织管理员');
    return { orgId: invite.org_id, orgName: invite.org_name, email: invite.email, role: invite.role };
  });

  /** 接受邀请：已注册账号直接入组并切换会话；未注册账号需先注册（返回 409 引导）。 */
  app.post('/api/org-invitations/:token/accept', async (req, reply) => {
    // 邀请前缀对匿名请求放行（落地页展示用），接受邀请本身必须登录。
    req.actor ??= await authenticate(req, db);
    const a = req.actor;
    if (!a) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
    const token = z
      .string()
      .min(20)
      .max(200)
      .parse((req.params as { token: string }).token);
    const invite = await inviteByToken(token);
    if (!invite) throw conflict('邀请链接无效或已过期，请联系组织管理员');
    if (invite.email.toLowerCase() !== a.email.toLowerCase()) throw forbidden();
    await acceptInvitation(db, a, invite, token);
    await switchSessionTenant(db, a.accountId, a.sessionHash, invite.org_id);
    void reply;
    return { ok: true, orgId: invite.org_id };
  });
}

export async function acceptInvitation(db: Database, a: Actor, invite: Row, token: string) {
  await db.transaction(async (tx) => {
    const claimed = await tx.query(
      'UPDATE org_invitations SET accepted_at=now() WHERE token_hash=$1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',
      [tokenHash(token)],
    );
    if (!claimed.rows.length) throw conflict('邀请已被使用');
    const existing = (
      await tx.query('SELECT id FROM org_members WHERE org_id=$1 AND account_id=$2', [
        invite.org_id,
        a.accountId,
      ])
    ).rows[0];
    if (existing)
      await tx.query("UPDATE org_members SET status='active',role=$1 WHERE id=$2", [
        invite.role,
        existing.id,
      ]);
    else
      await tx.query(
        "INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status) VALUES($1,$2,$3,$4,$5,$6,'active')",
        [randomUUID(), invite.org_id, a.accountId, invite.role, '', `INV-${a.accountId.slice(0, 8)}`],
      );
    // 老接口仍读 members 表：补一条成员记录，学员端与任务分配才能看到这个账号。
    if (
      !(
        await tx.query('SELECT 1 FROM members WHERE tenant_id=$1 AND account_id=$2', [
          invite.org_id,
          a.accountId,
        ])
      ).rows.length
    )
      await tx.query(
        "INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,$5,'',$6,TRUE)",
        [
          randomUUID(),
          invite.org_id,
          a.accountId,
          a.name || a.email.split('@')[0],
          `INV-${a.accountId.slice(0, 8)}`,
          invite.role === 'owner' ? '企业管理员' : invite.role === 'manager' ? '部门管理员' : '学员',
        ],
      );
    await tx.query('INSERT INTO platform_audit(id,actor_account_id,action,target) VALUES($1,$2,$3,$4)', [
      ...audit(a.accountId, '接受组织邀请', invite.org_name),
    ]);
  });
}
