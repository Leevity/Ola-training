import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db.ts';
import type { Config } from '../config.ts';
import { accountInput, id, loginInput } from '../schemas.ts';
import { bad, conflict, HttpError, missing } from '../errors.ts';
import { hashPassword, newToken, tokenHash, verifyPassword } from './password.ts';
import { clearSessionCookie, startSession } from './sessions.ts';
import { requireAdmin, requireTenant } from '../auth.ts';
import { deliverMail, deliverSms, memberInviteMail, passwordResetMail } from '../notify/index.ts';
import { sealSecret, unsealSecret } from '../crypto.ts';
import { newTotpSecret, otpauthUrl, recoveryCodes, verifyTotp } from './totp.ts';
import {
  authorizeUrl,
  discover,
  exchangeCode,
  pkce,
  ssoCallbackUrl,
  stateHash,
  verifyIdToken,
} from './oidc.ts';
import { readSecuritySettings } from '../voice/settings.ts';

const audit = (tenantId: string, actorId: string, action: string, target: string) =>
  [randomBytes(16).toString('hex'), tenantId, actorId, action, target.slice(0, 1000)] as const;

const RESET_MINUTES = 30;
const INVITE_DAYS = 7;

/** 生产强制 HTTPS；开发与测试允许 HTTP，便于本地 fake IdP 联调。 */
const oidcOptions = (config: Config) => ({ allowInsecure: !config.production });

/** 身份服务不可达要与「配置写错」区分开：统一映射成 502，避免暴露内部堆栈。 */
async function reachable(issuer: string, config: Config) {
  try {
    return await discover(issuer, oidcOptions(config));
  } catch (error) {
    throw new HttpError(502, 'SSO_UNREACHABLE', `无法连接身份服务：${(error as Error).message}`);
  }
}

const hashRecovery = (code: string) => tokenHash(code.replace(/[^A-Z0-9]/gi, '').toUpperCase());

function normalizeBase(origin: string) {
  return origin.replace(/\/+$/, '');
}

/** 一次性链接统一落在管理端；学员与 H5 由同一路径的页面承接（三端共用同一套 hash 路由语义）。 */
const linkFor = (config: Config, path: string, token: string) =>
  `${normalizeBase(config.origin)}/#${path}?token=${encodeURIComponent(token)}`;

async function accountForEmail(db: Database, email: string) {
  return (await db.query('SELECT id,email,active,must_change_password FROM accounts WHERE email=$1', [email]))
    .rows[0];
}

export async function registerLifecycleRoutes(app: FastifyInstance, db: Database, config: Config) {
  app.post(
    '/api/auth/forgot-password',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (req) => {
      const input = z
        .object({
          email: z
            .email()
            .max(254)
            .transform((v) => v.toLowerCase()),
        })
        .parse(req.body);
      const account = await accountForEmail(db, input.email);
      // 不论邮箱是否存在都返回同一结构，避免枚举账号。查询与发信都在后台完成后再统一返回。
      if (account?.active) {
        const token = newToken();
        await db.query(
          "INSERT INTO password_resets(token_hash,account_id,expires_at) VALUES($1,$2,now()+($3||' minutes')::interval)",
          [tokenHash(token), account.id, String(RESET_MINUTES)],
        );
        await db.query('DELETE FROM password_resets WHERE expires_at<=now()').catch(() => {});
        const mail = passwordResetMail({
          name: input.email.split('@')[0],
          link: linkFor(config, 'reset-password', token),
          minutes: RESET_MINUTES,
        });
        await deliverMail(config, { kind: 'password-reset', to: input.email, ...mail }).catch((error) => {
          console.warn(`password reset mail failed: ${(error as Error).message}`);
        });
        const phone = (await db.query('SELECT phone FROM accounts WHERE id=$1', [account.id])).rows[0]?.phone;
        if (phone) await deliverSms(config, phone, { minutes: String(RESET_MINUTES) });
      }
      return { ok: true };
    },
  );

  app.post(
    '/api/auth/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const input = z
        .object({ token: z.string().min(20).max(200), password: accountInput.shape.password })
        .parse(req.body);
      const row = (
        await db.query(
          'SELECT * FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()',
          [tokenHash(input.token)],
        )
      ).rows[0];
      if (!row) throw new HttpError(400, 'RESET_INVALID', '重置链接无效或已过期，请重新申请');
      const hash = await hashPassword(input.password);
      await db.transaction(async (tx) => {
        await tx.query(
          'UPDATE accounts SET password_hash=$1,must_change_password=FALSE,password_changed_at=now(),failed_attempts=0,locked_until=NULL WHERE id=$2',
          [hash, row.account_id],
        );
        await tx.query('UPDATE password_resets SET used_at=now() WHERE token_hash=$1', [row.token_hash]);
        await tx.query('DELETE FROM sessions WHERE account_id=$1', [row.account_id]);
        const membership = (
          await tx.query('SELECT tenant_id FROM members WHERE account_id=$1 LIMIT 1', [row.account_id])
        ).rows[0];
        if (membership)
          await tx.query(
            'INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',
            [...audit(membership.tenant_id, row.account_id, '重置密码', '通过邮件链接')],
          );
      });
      clearSessionCookie(req, reply);
      return { ok: true };
    },
  );

  // —— 成员邀请 ——
  app.post('/api/tenants/:tenantId/members/:id/invite', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const memberId = id.parse((req.params as { id: string }).id);
    const input = z
      .object({
        email: z
          .email()
          .max(254)
          .transform((v) => v.toLowerCase()),
      })
      .parse(req.body);
    const member = (
      await db.query('SELECT * FROM members WHERE tenant_id=$1 AND id=$2', [a.tenantId, memberId])
    ).rows[0];
    if (!member) throw missing();
    if (member.account_id) throw conflict('成员已有登录账号，请使用密码重置');
    if (!member.active) throw bad('请先启用成员');
    if ((await db.query('SELECT 1 FROM accounts WHERE email=$1', [input.email])).rows.length)
      throw conflict('此邮箱已有账号，请使用其他邮箱');
    const tenant = (await db.query('SELECT name FROM tenants WHERE id=$1', [a.tenantId])).rows[0];
    const token = newToken();
    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM member_invites WHERE tenant_id=$1 AND member_id=$2', [
        a.tenantId,
        memberId,
      ]);
      await tx.query(
        "INSERT INTO member_invites(token_hash,tenant_id,member_id,email,expires_at,invited_by) VALUES($1,$2,$3,$4,now()+($5||' days')::interval,$6)",
        [tokenHash(token), a.tenantId, memberId, input.email, String(INVITE_DAYS), a.accountId],
      );
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(a.tenantId, a.accountId, '邀请成员', member.name),
      ]);
    });
    const mail = memberInviteMail({
      tenantName: tenant?.name || '企业培训平台',
      name: member.name,
      link: linkFor(config, 'invite', token),
      days: INVITE_DAYS,
    });
    await deliverMail(config, { kind: 'member-invite', to: input.email, ...mail });
    return { sent: true, expiresInDays: INVITE_DAYS };
  });

  const inviteByToken = async (token: string) =>
    (
      await db.query(
        `SELECT i.*,m.name,m.active,t.name AS tenant_name FROM member_invites i
         JOIN members m ON m.tenant_id=i.tenant_id AND m.id=i.member_id
         JOIN tenants t ON t.id=i.tenant_id
         WHERE i.token_hash=$1 AND i.accepted_at IS NULL AND i.expires_at>now()`,
        [tokenHash(token)],
      )
    ).rows[0];

  /** 已使用的邀请与无效邀请要区分：前者提示去登录，后者才提示联系管理员。 */
  const usedInvite = async (token: string) =>
    (
      await db.query(
        'SELECT accepted_at FROM member_invites WHERE token_hash=$1 AND accepted_at IS NOT NULL',
        [tokenHash(token)],
      )
    ).rows[0];

  app.get('/api/auth/invites/:token', async (req) => {
    const token = z
      .string()
      .min(20)
      .max(200)
      .parse((req.params as { token: string }).token);
    const invite = await inviteByToken(token);
    if (!invite || !invite.active) {
      if (await usedInvite(token)) throw conflict('该邀请已使用，请直接登录或在登录页找回密码');
      throw new HttpError(404, 'INVITE_INVALID', '邀请链接无效或已过期，请联系企业管理员');
    }
    return { tenantName: invite.tenant_name, memberName: invite.name, email: invite.email };
  });

  app.post('/api/auth/invites/:token/accept', async (req, reply) => {
    const token = z
      .string()
      .min(20)
      .max(200)
      .parse((req.params as { token: string }).token);
    const input = z.object({ password: accountInput.shape.password }).parse(req.body);
    const invite = await inviteByToken(token);
    if (!invite || !invite.active) {
      if (await usedInvite(token)) throw conflict('该邀请已使用，请直接登录或在登录页找回密码');
      throw new HttpError(404, 'INVITE_INVALID', '邀请链接无效或已过期，请联系企业管理员');
    }
    if ((await db.query('SELECT 1 FROM accounts WHERE email=$1', [invite.email])).rows.length)
      throw conflict('此邮箱已有账号，请使用密码登录或找回密码');
    const accountId = randomUUID();
    const hash = await hashPassword(input.password);
    await db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO accounts(id,email,password_hash,password_changed_at) VALUES($1,$2,$3,now())',
        [accountId, invite.email, hash],
      );
      await tx.query('UPDATE members SET account_id=$1 WHERE tenant_id=$2 AND id=$3', [
        accountId,
        invite.tenant_id,
        invite.member_id,
      ]);
      await tx.query('UPDATE member_invites SET accepted_at=now() WHERE token_hash=$1', [invite.token_hash]);
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(invite.tenant_id, accountId, '接受邀请', invite.name),
      ]);
    });
    const session = await startSession(req, reply, db, config, { accountId, tenantId: invite.tenant_id });
    return { ok: true, csrf: session.csrf };
  });

  // —— 会话与密码已完成；以下为 MFA ——
  app.post(
    '/api/auth/login/totp',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const input = z
        .object({ challenge: z.string().min(20).max(200), code: z.string().trim().min(6).max(20) })
        .parse(req.body);
      const challenge = (
        await db.query('SELECT * FROM mfa_challenges WHERE token_hash=$1 AND expires_at>now()', [
          tokenHash(input.challenge),
        ])
      ).rows[0];
      if (!challenge) throw new HttpError(400, 'MFA_CHALLENGE_INVALID', '验证已过期，请重新登录');
      const totp = (await db.query('SELECT * FROM totp_secrets WHERE account_id=$1', [challenge.account_id]))
        .rows[0];
      if (!totp?.confirmed_at) throw new HttpError(400, 'MFA_NOT_ENROLLED', '账号尚未完成二次验证绑定');
      const normalized = input.code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const recovery: string[] = Array.isArray(totp.recovery_hashes) ? totp.recovery_hashes : [];
      const usedRecovery = recovery.includes(hashRecovery(normalized));
      if (!usedRecovery && !verifyTotp(totp.secret, input.code)) {
        await db.query(
          "UPDATE accounts SET failed_attempts=failed_attempts+1,locked_until=CASE WHEN failed_attempts+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END WHERE id=$1",
          [challenge.account_id],
        );
        throw new HttpError(401, 'MFA_INVALID', '验证码不正确');
      }
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM mfa_challenges WHERE token_hash=$1', [challenge.token_hash]);
        if (usedRecovery)
          await tx.query('UPDATE totp_secrets SET recovery_hashes=$1 WHERE account_id=$2', [
            JSON.stringify(recovery.filter((hash) => hash !== hashRecovery(normalized))),
            challenge.account_id,
          ]);
        await tx.query('UPDATE accounts SET failed_attempts=0,locked_until=NULL WHERE id=$1', [
          challenge.account_id,
        ]);
      });
      const session = await startSession(req, reply, db, config, {
        accountId: challenge.account_id,
        tenantId: challenge.tenant_id,
      });
      const account = (
        await db.query('SELECT must_change_password FROM accounts WHERE id=$1', [challenge.account_id])
      ).rows[0];
      return { ok: true, csrf: session.csrf, mustChangePassword: account?.must_change_password === true };
    },
  );

  app.post('/api/auth/totp/enroll', async (req) => {
    const a = req.actor!;
    const existing = (
      await db.query('SELECT confirmed_at FROM totp_secrets WHERE account_id=$1', [a.accountId])
    ).rows[0];
    if (existing?.confirmed_at) throw conflict('二次验证已启用，请先关闭后再重新绑定');
    const secret = newTotpSecret();
    await db.query(
      `INSERT INTO totp_secrets(account_id,secret) VALUES($1,$2)
       ON CONFLICT(account_id) DO UPDATE SET secret=EXCLUDED.secret,confirmed_at=NULL,recovery_hashes='[]'`,
      [a.accountId, secret],
    );
    return { secret, otpauth: otpauthUrl({ secret, account: a.email, issuer: 'ola-training' }) };
  });

  app.post('/api/auth/totp/confirm', async (req) => {
    const a = req.actor!;
    const input = z.object({ code: z.string().trim().min(6).max(10) }).parse(req.body);
    const row = (await db.query('SELECT * FROM totp_secrets WHERE account_id=$1', [a.accountId])).rows[0];
    if (!row || row.confirmed_at) throw bad('请先获取绑定密钥');
    if (!verifyTotp(row.secret, input.code)) throw bad('验证码不正确，请确认设备时间后重试');
    const codes = recoveryCodes();
    await db.transaction(async (tx) => {
      await tx.query('UPDATE totp_secrets SET confirmed_at=now(),recovery_hashes=$1 WHERE account_id=$2', [
        JSON.stringify(codes.map(hashRecovery)),
        a.accountId,
      ]);
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(a.tenantId, a.accountId, '启用二次验证', a.email),
      ]);
    });
    return { recoveryCodes: codes };
  });

  app.post('/api/auth/totp/disable', async (req) => {
    const a = req.actor!;
    const input = z.object({ password: loginInput.shape.password }).parse(req.body);
    const account = (await db.query('SELECT password_hash FROM accounts WHERE id=$1', [a.accountId])).rows[0];
    if (!(await verifyPassword(input.password, account?.password_hash || ''))) throw bad('登录密码不正确');
    const settings = await readSecuritySettings(db, a.tenantId);
    if (settings.requireMfa) throw conflict('企业已要求开启二次验证，无法关闭；请联系企业管理员');
    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM totp_secrets WHERE account_id=$1', [a.accountId]);
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(a.tenantId, a.accountId, '关闭二次验证', a.email),
      ]);
    });
    return { ok: true };
  });

  app.get('/api/auth/totp', async (req) => {
    const a = req.actor!;
    const row = (
      await db.query('SELECT confirmed_at,recovery_hashes FROM totp_secrets WHERE account_id=$1', [
        a.accountId,
      ])
    ).rows[0];
    return {
      enabled: Boolean(row?.confirmed_at),
      confirmedAt: row?.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
      recoveryCodesLeft: Array.isArray(row?.recovery_hashes) ? row.recovery_hashes.length : 0,
    };
  });

  // —— 企业安全策略 ——
  app.get('/api/tenants/:tenantId/security', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    return readSecuritySettings(db, a.tenantId);
  });

  app.put('/api/tenants/:tenantId/security', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = z
      .object({ requireMfa: z.boolean(), mfaGraceDays: z.number().int().min(0).max(365) })
      .parse(req.body);
    await db.transaction(async (tx) => {
      await tx.query(
        "UPDATE tenants SET settings=jsonb_set(settings,'{security}',$2::jsonb,TRUE) WHERE id=$1",
        [a.tenantId, JSON.stringify(input)],
      );
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(
          a.tenantId,
          a.accountId,
          '更新安全策略',
          input.requireMfa ? '要求二次验证' : '未要求二次验证',
        ),
      ]);
    });
    return { ok: true };
  });

  // —— SSO ——
  app.get('/api/tenants/:tenantId/sso', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const row = (await db.query('SELECT * FROM sso_configs WHERE tenant_id=$1', [a.tenantId])).rows[0];
    return row
      ? {
          configured: true,
          issuer: row.issuer,
          clientId: row.client_id,
          allowedDomains: row.allowed_domains ?? [],
          enabled: row.enabled,
          hasSecret: true,
        }
      : { configured: false, issuer: '', clientId: '', allowedDomains: [], enabled: false, hasSecret: false };
  });

  app.put('/api/tenants/:tenantId/sso', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = z
      .object({
        issuer: z.url().max(500),
        clientId: z.string().trim().min(1).max(300),
        clientSecret: z.string().trim().min(1).max(4096).optional(),
        allowedDomains: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
        enabled: z.boolean(),
      })
      .parse(req.body);
    // 生产强制 HTTPS；开发与测试允许 HTTP 以便接入本地 IdP。
    if (config.production && !input.issuer.startsWith('https://')) throw bad('身份服务地址必须使用 HTTPS');
    const prior = (
      await db.query('SELECT encrypted_secret FROM sso_configs WHERE tenant_id=$1', [a.tenantId])
    ).rows[0];
    if (!input.clientSecret && !prior) throw bad('首次配置须填写客户端密钥');
    const encrypted = input.clientSecret
      ? await sealSecret(config, a.tenantId, input.clientSecret)
      : prior.encrypted_secret;
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO sso_configs(tenant_id,issuer,client_id,encrypted_secret,allowed_domains,enabled) VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(tenant_id) DO UPDATE SET issuer=EXCLUDED.issuer,client_id=EXCLUDED.client_id,encrypted_secret=EXCLUDED.encrypted_secret,allowed_domains=EXCLUDED.allowed_domains,enabled=EXCLUDED.enabled,updated_at=now()`,
        [
          a.tenantId,
          input.issuer,
          input.clientId,
          encrypted,
          JSON.stringify(input.allowedDomains),
          input.enabled,
        ],
      );
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        ...audit(a.tenantId, a.accountId, '更新单点登录', input.enabled ? '已启用' : '已停用'),
      ]);
    });
    return { ok: true };
  });

  app.post('/api/tenants/:tenantId/sso/test', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const row = (await db.query('SELECT * FROM sso_configs WHERE tenant_id=$1', [a.tenantId])).rows[0];
    if (!row) throw bad('请先保存单点登录配置');
    const discovery = await reachable(row.issuer, config);
    return { ok: true, issuer: discovery.issuer, authorizationEndpoint: discovery.authorization_endpoint };
  });

  app.get('/api/auth/sso/:tenantId/start', async (req, reply) => {
    const tenantId = id.parse((req.params as { tenantId: string }).tenantId);
    const row = (await db.query('SELECT * FROM sso_configs WHERE tenant_id=$1 AND enabled=TRUE', [tenantId]))
      .rows[0];
    if (!row) throw new HttpError(404, 'SSO_DISABLED', '该企业未启用单点登录');
    const discovery = await reachable(row.issuer, config);
    const state = newToken();
    const nonce = newToken();
    const { verifier, challenge } = pkce();
    const redirectTo = z
      .string()
      .max(500)
      .optional()
      .parse((req.query as { redirect?: string })?.redirect);
    await db.query(
      "INSERT INTO sso_states(state_hash,tenant_id,nonce,code_verifier,redirect_to,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes')",
      [stateHash(state), tenantId, nonce, verifier, redirectTo ?? null],
    );
    await db.query('DELETE FROM sso_states WHERE expires_at<=now()').catch(() => {});
    const url = authorizeUrl(discovery, {
      clientId: row.client_id,
      redirectUri: ssoCallbackUrl(config, tenantId),
      state,
      nonce,
      challenge,
    });
    return reply.code(302).header('cache-control', 'no-store').redirect(url);
  });

  app.get('/api/auth/sso/:tenantId/callback', async (req, reply) => {
    const tenantId = id.parse((req.params as { tenantId: string }).tenantId);
    const query = z
      .object({ code: z.string().min(1).max(4000), state: z.string().min(20).max(200) })
      .parse(req.query);
    const state = (
      await db.query('SELECT * FROM sso_states WHERE state_hash=$1 AND tenant_id=$2 AND expires_at>now()', [
        stateHash(query.state),
        tenantId,
      ])
    ).rows[0];
    if (!state) throw new HttpError(400, 'SSO_STATE_INVALID', '登录请求已过期，请重新发起单点登录');
    await db.query('DELETE FROM sso_states WHERE state_hash=$1', [state.state_hash]);
    const row = (await db.query('SELECT * FROM sso_configs WHERE tenant_id=$1 AND enabled=TRUE', [tenantId]))
      .rows[0];
    if (!row) throw new HttpError(404, 'SSO_DISABLED', '该企业未启用单点登录');
    const discovery = await reachable(row.issuer, config);
    const secret = await unsealSecret(config, tenantId, row.encrypted_secret);
    const tokens = await exchangeCode(discovery, oidcOptions(config), {
      code: query.code,
      clientId: row.client_id,
      clientSecret: secret,
      redirectUri: ssoCallbackUrl(config, tenantId),
      verifier: state.code_verifier,
    });
    const claims = await verifyIdToken(tokens.id_token, {
      discovery,
      clientId: row.client_id,
      nonce: state.nonce,
      options: oidcOptions(config),
    });
    const email = (claims.email || claims.preferred_username || '').toLowerCase();
    const domains: string[] = Array.isArray(row.allowed_domains) ? row.allowed_domains : [];
    if (!email) throw new HttpError(403, 'SSO_EMAIL_MISSING', '身份服务未返回邮箱，请联系企业管理员');
    if (domains.length && !domains.some((domain) => email.endsWith(`@${domain.toLowerCase()}`)))
      throw new HttpError(403, 'SSO_DOMAIN_DENIED', '此邮箱域名不在允许范围内，请联系企业管理员');
    const member = (
      await db.query(
        `SELECT m.id,m.account_id FROM members m JOIN accounts a ON a.id=m.account_id
         WHERE m.tenant_id=$1 AND m.active=TRUE AND lower(a.email)=$2`,
        [tenantId, email],
      )
    ).rows[0];
    if (!member) throw new HttpError(403, 'SSO_MEMBER_NOT_FOUND', '该账号尚未加入此企业，请联系企业管理员');
    await startSession(req, reply, db, config, {
      accountId: member.account_id,
      tenantId,
    });
    await db.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
      ...audit(tenantId, member.account_id, '单点登录', email),
    ]);
    const target = `${normalizeBase(config.origin)}/#overview`;
    return reply
      .code(302)
      .header('cache-control', 'no-store')
      .redirect(state.redirect_to && /^https?:\/\//.test(state.redirect_to) ? state.redirect_to : target);
  });
}
