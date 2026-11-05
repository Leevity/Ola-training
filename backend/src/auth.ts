import { sessionContext } from '../../shared/session-context.ts';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import { accountInput, bodyValue, id, loginInput } from './schemas.ts';
import { forbidden, HttpError } from './errors.ts';
import { enforceAccountQuota } from './account-quota.ts';
import { hashPassword, newToken, tokenHash, verifyPassword } from './auth/password.ts';
import {
  clearSessionCookie,
  isSessionToken,
  listSessions,
  revokeOtherSessions,
  revokeSession,
  sessionTokenCandidate,
  startSession,
} from './auth/sessions.ts';
import {
  acceptsNullOrigin,
  allowedWhileMfaRequired,
  allowedWhilePasswordChangeRequired,
  isAnonymousPath,
} from './auth/paths.ts';
import { registerLifecycleRoutes } from './auth/lifecycle.ts';
import { membershipsOf, type Membership } from './orgs.ts';

export { hashPassword, tokenHash, verifyPassword };
export type Actor = {
  accountId: string;
  email: string;
  platformAdmin: boolean;
  tenantId: string;
  memberId: string;
  name: string;
  role: string;
  department: string;
  csrf: string;
  sessionHash: string;
  /** 首登/管理员代设密码后必须改密；preHandler 会拦截除白名单外的全部 /api 请求。 */
  mustChangePassword: boolean;
  /** 企业要求 MFA 且本人尚未绑定时为 true，仅放行绑定相关接口。 */
  mfaRequired: boolean;
  /** 账号所属的全部组织；组织级接口按它判定，而不是只看当前会话的租户。 */
  memberships: Membership[];
  /** 会话是否绑定了有效成员；个人账号（未加入任何组织）为 false，不能走租户级与学员级接口。 */
  liveSession: boolean;
  /** 会话所属租户（即使尚未建立成员关系），用于过渡期只读接口的兼容判断。 */
  sessionTenantId: string;
};
declare module 'fastify' {
  interface FastifyRequest {
    actor?: Actor;
  }
}
export async function authenticate(req: FastifyRequest, db: Database): Promise<Actor> {
  const token = sessionTokenCandidate(req);
  if (!isSessionToken(token)) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  const sessionHash = tokenHash(token);
  const { rows } = await db.query(
    `SELECT s.*,a.email,a.platform_admin,a.must_change_password,a.created_at AS account_created_at,t.settings AS tenant_settings,
    m.id AS member_id,m.name,m.role,m.department,
    EXISTS(SELECT 1 FROM totp_secrets t WHERE t.account_id=a.id AND t.confirmed_at IS NOT NULL) AS mfa_enrolled
    FROM sessions s JOIN accounts a ON a.id=s.account_id JOIN tenants t ON t.id=s.tenant_id
    JOIN members m ON m.tenant_id=s.tenant_id AND m.account_id=a.id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND a.active=TRUE AND m.active=TRUE`,
    [sessionHash],
  );
  const r = rows[0];
  if (!r) {
    // 新注册的个人账号还没有任何成员关系，会话仍落在默认租户上；这类账号只能使用个人空间。
    const account = (
      await db.query(
        'SELECT id,email,platform_admin,must_change_password FROM accounts WHERE id=(SELECT account_id FROM sessions WHERE token_hash=$1 AND expires_at>now()) AND active=TRUE',
        [sessionHash],
      )
    ).rows[0];
    if (account)
      return {
        accountId: account.id,
        email: account.email,
        platformAdmin: account.platform_admin,
        tenantId: '',
        memberId: '',
        name: account.email.split('@')[0],
        role: '学员',
        department: '',
        csrf: '',
        sessionHash,
        mustChangePassword: account.must_change_password === true,
        mfaRequired: false,
        memberships: [],
        liveSession: false,
        sessionTenantId: '',
      };
    throw new HttpError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录');
  }
  // 活跃时间每 5 分钟最多写一次，避免每个读请求都产生一次写。
  await db.query(
    "UPDATE sessions SET last_seen_at=now() WHERE token_hash=$1 AND last_seen_at<now()-interval '5 minutes'",
    [sessionHash],
  );
  const security = (r.tenant_settings?.security ?? {}) as { requireMfa?: boolean; mfaGraceDays?: number };
  const graceDays = Number(security.mfaGraceDays) || 0;
  const accountAgeDays = (Date.now() - new Date(r.account_created_at).getTime()) / 86400000;
  // 会话所属租户即使不在 org_members 里（回填前的老数据）也要计为成员，否则切换企业后会被判成「不在任何组织」。
  const memberships = await membershipsOf(db, r.account_id);
  if (!memberships.some((m) => m.orgId === r.tenant_id))
    memberships.push({
      orgId: r.tenant_id,
      memberId: r.member_id,
      role: r.role === '企业管理员' ? 'owner' : r.role === '学员' ? 'member' : 'manager',
      department: r.department,
    });
  return {
    accountId: r.account_id,
    email: r.email,
    platformAdmin: r.platform_admin,
    tenantId: r.tenant_id,
    memberId: r.member_id,
    name: r.name,
    role: r.role,
    department: r.department,
    csrf: r.csrf_token,
    sessionHash,
    mustChangePassword: r.must_change_password === true,
    mfaRequired: security.requireMfa === true && r.mfa_enrolled !== true && accountAgeDays > graceDays,
    memberships,
    liveSession: true,
    sessionTenantId: r.tenant_id,
  };
}
export const isManager = (a: Actor) => ['企业管理员', '内容作者'].includes(a.role);
export function requireContent(a: Actor) {
  if (!isManager(a)) throw forbidden();
}
export function requireAdmin(a: Actor) {
  if (a.role !== '企业管理员') throw forbidden();
}
export function requireStaff(a: Actor) {
  if (a.role === '学员') throw forbidden();
}
/**
 * 租户级接口继续可用：只要请求里的租户属于账号的任一组织即可，不再要求等于当前会话租户。
 * 同一个账号在不同企业可能是不同角色（例如 A 企业的部门管理员、B 企业的学员），
 * 因此按 URL 所属组织换一份视图。
 *
 * 路径必须带 `:tenantId`：早先版本在缺参时直接返回原 actor，等于让「忘带组织参数的新路由」
 * 静默降级成「按会话租户放行」，越权要等到有人写错路由才会出现。现在把这种写法当实现错误暴露出来。
 */
export function requireTenant(req: FastifyRequest) {
  const params = req.params as { tenantId?: string };
  const a = req.actor!;
  if (!params.tenantId)
    throw new HttpError(500, 'TENANT_SCOPE_MISSING', '接口未绑定组织参数，请检查路由定义');
  // 同一个账号在不同企业可能是不同角色（例如 A 企业的部门管理员、B 企业的学员），按 URL 所属组织换一份视图。
  const membership = a.memberships?.find((m) => m.orgId === params.tenantId);
  if (!membership) throw new HttpError(403, 'ORG_FORBIDDEN', '你不在该组织中，无法访问');
  return {
    ...a,
    tenantId: membership.orgId,
    memberId: membership.memberId,
    department: membership.department,
    role: roleFor(a, membership),
  };
}
/**
 * 组织角色 owner/manager/member 比企业角色粗：owner 恒为企业管理员，member 恒为学员；
 * manager 保留原企业角色的粒度（内容作者不会因是 manager 就获得任务管理权，也不会被降成学员）。
 */
const roleFor = (a: Actor, m: Membership) =>
  m.role === 'owner' ? '企业管理员' : m.role === 'member' ? '学员' : a.role === '学员' ? '内容作者' : a.role;

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

/** 密码正确但账号仍不可登录时的统一返回：锁定优先于 MFA 挑战。 */
async function blockedReason(db: Database, accountId: string) {
  const row = (await db.query('SELECT locked_until FROM accounts WHERE id=$1', [accountId])).rows[0];
  if (!row?.locked_until) return null;
  const until = new Date(row.locked_until).getTime();
  if (until <= Date.now()) return null;
  return Math.max(1, Math.ceil((until - Date.now()) / 1000));
}

/** 失败审计写成员所属企业；没有成员关系的账号只累加计数、不写审计。日志与审计都不含密码。 */
async function auditLogin(db: Database, accountId: string, action: string, target: string) {
  await db
    .query(
      'INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) SELECT $1,t.tenant_id,$2,$3,$4 FROM (SELECT tenant_id FROM members WHERE account_id=$2 LIMIT 1) t',
      [randomBytes(16).toString('hex'), accountId, action, target],
    )
    .catch(() => {});
}

async function recordFailure(db: Database, accountId: string) {
  const row = (
    await db.query(
      `UPDATE accounts SET failed_attempts=failed_attempts+1,
       locked_until=CASE WHEN failed_attempts+1>=${MAX_ATTEMPTS} THEN now()+interval '${LOCK_MINUTES} minutes' ELSE locked_until END
     WHERE id=$1 RETURNING failed_attempts,locked_until`,
      [accountId],
    )
  ).rows[0];
  await auditLogin(db, accountId, '登录失败', '密码错误');
  if (row && Number(row.failed_attempts) >= MAX_ATTEMPTS)
    await auditLogin(db, accountId, '登录锁定', `连续 ${MAX_ATTEMPTS} 次密码错误`);
  return row;
}

export async function registerAuth(app: FastifyInstance, db: Database, config: Config) {
  const dummy = await hashPassword(randomBytes(24).toString('hex'));
  app.addHook('preHandler', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.headers.origin &&
      ![
        config.origin,
        config.learnerOrigin,
        config.mobileOrigin,
        ...(config.allowedOrigins || []),
        ...(acceptsNullOrigin(path) ? ['null'] : []),
      ].includes(req.headers.origin)
    )
      throw new HttpError(403, 'ORIGIN_REFUSED', '请求来源不被允许');
    if (isAnonymousPath(path)) return;
    if (!path.startsWith('/api/')) return;
    req.actor = await authenticate(req, db);
    // 令牌已验证，此时才拿得到可信的 accountId；自带伪造 Cookie 的人在这里没有身份可用。
    enforceAccountQuota(req, reply, config.accountRateLimitMax ?? 0);
    if (
      path !== '/api/auth/me' &&
      req.headers['x-ola-context'] &&
      req.headers['x-ola-context'] !==
        sessionContext({
          id: req.actor.accountId,
          tenantId: req.actor.tenantId,
          memberId: req.actor.memberId,
        })
    )
      throw new HttpError(403, 'SESSION_CHANGED', '登录身份或企业已变化，请重新进入学习空间');
    // 个人账号没有绑定成员，没有可用于 CSRF 的会话令牌；它们只能访问个人空间的少数接口（见 accounts.ts）。
    if (
      req.actor.liveSession !== false &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.headers['x-csrf-token'] !== req.actor.csrf
    )
      throw new HttpError(403, 'CSRF_REFUSED', '安全校验失败，请刷新页面');
    if (req.actor.mustChangePassword && !allowedWhilePasswordChangeRequired(path))
      throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录请先设置新密码');
    if (req.actor.mfaRequired && !allowedWhileMfaRequired(path))
      throw new HttpError(403, 'MFA_REQUIRED', '企业要求开启二次验证，请先完成绑定');
  });

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const input = loginInput.parse(req.body);
      const { rows } = await db.query('SELECT * FROM accounts WHERE email=$1', [input.email]);
      const account = rows[0];
      const valid = await verifyPassword(input.password, account?.password_hash || dummy);
      if (!account || !account.active || !valid) {
        if (account?.active && !valid) await recordFailure(db, account.id);
        throw new HttpError(401, 'INVALID_CREDENTIAL', '账号或密码不正确');
      }
      const locked = await blockedReason(db, account.id);
      if (locked)
        throw new HttpError(
          423,
          'ACCOUNT_LOCKED',
          `密码错误次数过多，账号已临时锁定，请 ${Math.ceil(locked / 60)} 分钟后重试`,
        );
      await db.query('UPDATE accounts SET failed_attempts=0,locked_until=NULL WHERE id=$1', [account.id]);
      const memberships = await db.query(
        'SELECT tenant_id FROM members WHERE account_id=$1 AND active=TRUE ORDER BY tenant_id',
        [account.id],
      );
      // 个人账号没有任何成员关系时仍可登录，只是会话落在默认租户、只能使用个人空间。
      const tenantId =
        memberships.rows[0]?.tenant_id ||
        (await db.query("SELECT id FROM tenants WHERE id='default'")).rows[0]?.id ||
        (await db.query('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0]?.id;
      if (!tenantId) throw forbidden();
      const totp = (await db.query('SELECT confirmed_at FROM totp_secrets WHERE account_id=$1', [account.id]))
        .rows[0];
      if (totp?.confirmed_at) {
        // 密码通过后先发一个 5 分钟有效的一次性挑战，验证码通过才建会话。
        const challenge = newToken();
        await db.query(
          "INSERT INTO mfa_challenges(token_hash,account_id,tenant_id,expires_at) VALUES($1,$2,$3,now()+interval '5 minutes')",
          [tokenHash(challenge), account.id, tenantId],
        );
        await db.query('DELETE FROM mfa_challenges WHERE expires_at<=now()');
        return { ok: false, mfaRequired: true, challenge };
      }
      const session = await startSession(req, reply, db, config, { accountId: account.id, tenantId });
      return { ok: true, csrf: session.csrf, mustChangePassword: account.must_change_password === true };
    },
  );

  app.get('/api/auth/me', async (req) => ({
    user: publicActor(req.actor!),
    csrf: req.actor!.csrf,
    mustChangePassword: req.actor!.mustChangePassword,
    mfaRequired: req.actor!.mfaRequired,
    // 收口前这里只 JOIN members：靠邀请或加入申请进组的账号只写 org_members，于是切换器是空的，
    // 而切换器与 switch-tenant 一旦口径不同，用户就会看到「列表里没有、却能切过去」或反之。
    tenants: await switchableTenants(db, req.actor!.accountId),
  }));
  app.post('/api/auth/logout', async (req, reply) => {
    await db.query('DELETE FROM sessions WHERE token_hash=$1', [req.actor!.sessionHash]);
    clearSessionCookie(req, reply);
    return { ok: true };
  });
  app.post('/api/auth/switch-tenant', async (req) => {
    const tenantId = id.parse(bodyValue(req.body, 'tenantId'));
    // 与 /auth/me 的组织列表用同一份成员关系；原先这里另写了一条 org_members UNION members 的查询，
    // 既不看组织状态，也和列表各说各话。
    // 判定只看成员关系，不再按会话快照（liveSession）拒绝：申请刚通过、账号还停在停放租户时，
    // 成员关系已经成立，早先的写法会让列表里有、切换却回 403，用户除了退出重登没有别的路。
    const allowed = await membershipsOf(db, req.actor!.accountId);
    if (!allowed.some((m) => m.orgId === tenantId))
      throw new HttpError(
        403,
        'ORG_FORBIDDEN',
        allowed.length ? '你不在该组织中，无法访问' : '个人账号尚未加入任何组织，请先接受邀请或通过加入申请',
      );
    await db.query('UPDATE sessions SET tenant_id=$1 WHERE token_hash=$2', [
      tenantId,
      req.actor!.sessionHash,
    ]);
    return { ok: true };
  });
  app.post('/api/auth/password', async (req, reply) => {
    const input = accountInput
      .pick({ password: true })
      .extend({ currentPassword: loginInput.shape.password })
      .parse(req.body);
    const account = (await db.query('SELECT password_hash FROM accounts WHERE id=$1', [req.actor!.accountId]))
      .rows[0];
    if (!(await verifyPassword(input.currentPassword, account.password_hash)))
      throw new HttpError(400, 'INVALID_REQUEST', '当前密码不正确');
    if (input.currentPassword === input.password)
      throw new HttpError(400, 'INVALID_REQUEST', '新密码不能与当前密码相同');
    const hash = await hashPassword(input.password);
    await db.transaction(async (tx) => {
      await tx.query(
        'UPDATE accounts SET password_hash=$1,must_change_password=FALSE,password_changed_at=now(),failed_attempts=0,locked_until=NULL WHERE id=$2',
        [hash, req.actor!.accountId],
      );
      await tx.query('DELETE FROM sessions WHERE account_id=$1', [req.actor!.accountId]);
      await tx.query(
        "INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,'修改密码',$4)",
        [randomBytes(16).toString('hex'), req.actor!.tenantId, req.actor!.accountId, req.actor!.email],
      );
    });
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  app.get('/api/auth/sessions', async (req) =>
    listSessions(db, req.actor!.accountId, req.actor!.sessionHash),
  );
  app.post('/api/auth/sessions/revoke-others', async (req) => {
    await revokeOtherSessions(db, req.actor!.accountId, req.actor!.sessionHash);
    return { ok: true };
  });
  app.delete('/api/auth/sessions/:id', async (req) => {
    const prefix = id.parse((req.params as { id: string }).id);
    if (prefix.length < 8) throw new HttpError(400, 'INVALID_REQUEST', '会话标识无效');
    if (!(await revokeSession(db, req.actor!.accountId, prefix)))
      throw new HttpError(404, 'NOT_FOUND', '会话不存在或已被踢出');
    return { ok: true };
  });

  await registerLifecycleRoutes(app, db, config);
}
/**
 * 可切换的组织列表：成员关系（`membershipsOf`）决定「有哪些」，`tenants` 表提供展示名。
 * 组织行存在且状态非 active 时不再列出——停用的组织切过去只会被 `liveOrg` 拒绝，
 * 列在切换器里等于给用户一个必然失败的选项。
 * 用 LEFT JOIN 而不是 INNER JOIN：库里的租户行万一还没回填出组织行（老库、异常中断），
 * 保持与收口前一致的行为，不要让列表凭空少一项。
 */
async function switchableTenants(db: Database, accountId: string) {
  const orgIds = (await membershipsOf(db, accountId)).map((m) => m.orgId);
  if (!orgIds.length) return [];
  return (
    await db.query(
      `SELECT t.id,t.name,t.short_name AS "shortName" FROM tenants t
       LEFT JOIN organizations o ON o.id=t.id
       WHERE t.id=ANY($1::text[]) AND (o.id IS NULL OR o.status='active') ORDER BY t.id`,
      [orgIds],
    )
  ).rows;
}

export const publicActor = (a: Actor) => ({
  id: a.accountId,
  email: a.email,
  name: a.name,
  role: a.role,
  tenantId: a.tenantId,
  memberId: a.memberId,
  department: a.department,
  platformAdmin: a.platformAdmin,
  /** 组织管理端入口用：账号在每个组织中的角色，平台超管另由 platformAdmin 推导。 */
  organizations: (a.memberships ?? []).map((m) => ({ orgId: m.orgId, memberId: m.memberId, role: m.role })),
});
