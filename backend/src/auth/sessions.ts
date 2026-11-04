import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Database, Queryable } from '../db.ts';
import type { Config } from '../config.ts';
import { tokenHash } from './password.ts';

export const SESSION_COOKIE = { admin: 'ola_session', learner: 'ola_learner_session' } as const;

/** 学员端与管理端共用一个后端，靠这个请求头区分该读哪一枚会话 Cookie。 */
export const LEARNER_CLIENT = 'learner';

export const isLearnerClient = (req: FastifyRequest) => req.headers['x-ola-client'] === LEARNER_CLIENT;

export const cookieName = (req: FastifyRequest) =>
  isLearnerClient(req) ? SESSION_COOKIE.learner : SESSION_COOKIE.admin;

/**
 * 请求此刻可能出示的会话令牌，只服务 `authenticate()`：
 * 学员端只认学员 Cookie；学员走 `/api/learn/` 时允许带管理端 Cookie（从管理端跳进学习空间）；
 * 其余按管理端 Cookie。限流键不再读这里——`onRequest` 阶段无法确认令牌有效，
 * 按账号记账必须等到认证之后（见 `account-quota.ts`）。
 */
export const sessionTokenCandidate = (req: FastifyRequest): string | undefined => {
  const cookies = req.cookies ?? {};
  if (isLearnerClient(req)) return cookies[SESSION_COOKIE.learner];
  if (req.url.startsWith('/api/learn/'))
    return cookies[SESSION_COOKIE.learner] || cookies[SESSION_COOKIE.admin];
  return cookies[SESSION_COOKIE.admin];
};

/** 会话令牌是 32 字节十六进制；`startSession` 生成，`authenticate` 用同一把尺子校验。 */
export const isSessionToken = (token: string | undefined): token is string =>
  typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);

export const requestIp = (req: FastifyRequest) => req.ip?.slice(0, 60) || null;

export const requestAgent = (req: FastifyRequest) =>
  String(req.headers['user-agent'] || '')
    .slice(0, 300)
    .trim() || null;

/** 创建一个会话并写 Cookie。MFA 通过后与普通登录共用这一条路径。 */
export async function startSession(
  req: FastifyRequest,
  reply: {
    setCookie: (name: string, value: string, options: Record<string, unknown>) => unknown;
  },
  db: Queryable,
  config: Config,
  input: { accountId: string; tenantId: string },
) {
  const token = randomBytes(32).toString('hex');
  const csrf = randomBytes(24).toString('hex');
  const hash = tokenHash(token);
  await db.query('DELETE FROM sessions WHERE expires_at<=now()');
  await db.query(
    'INSERT INTO sessions(token_hash,account_id,tenant_id,csrf_token,expires_at,ip,user_agent) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [
      hash,
      input.accountId,
      input.tenantId,
      csrf,
      new Date(Date.now() + config.sessionHours * 3600000),
      requestIp(req),
      requestAgent(req),
    ],
  );
  reply.setCookie(cookieName(req), token, {
    httpOnly: true,
    secure: config.production,
    sameSite: 'strict',
    path: '/api',
    maxAge: config.sessionHours * 3600,
  });
  return { csrf, sessionHash: hash, token };
}

export function clearSessionCookie(
  req: FastifyRequest,
  reply: { clearCookie: (name: string, options: Record<string, unknown>) => unknown },
) {
  reply.clearCookie(cookieName(req), { path: '/api' });
}

/** 会话列表只暴露 token_hash 的前 8 位，足够定位又不能反推出令牌。 */
export async function listSessions(db: Database, accountId: string, currentHash: string) {
  const rows = (
    await db.query(
      `SELECT token_hash,tenant_id,created_at,last_seen_at,expires_at,ip,user_agent
       FROM sessions WHERE account_id=$1 AND expires_at>now() ORDER BY last_seen_at DESC`,
      [accountId],
    )
  ).rows;
  return rows.map((row) => ({
    id: String(row.token_hash).slice(0, 8),
    tenantId: row.tenant_id,
    createdAt: new Date(row.created_at).toISOString(),
    lastSeenAt: new Date(row.last_seen_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    ip: row.ip,
    userAgent: row.user_agent,
    current: String(row.token_hash) === currentHash,
  }));
}

/** 按前 8 位前缀定位并删除单个会话；前缀不唯一时拒绝，避免误踢其他设备。 */
export async function revokeSession(db: Database, accountId: string, prefix: string) {
  const matches = await db.query(
    'SELECT token_hash FROM sessions WHERE account_id=$1 AND token_hash LIKE $2 AND expires_at>now()',
    [accountId, `${prefix}%`],
  );
  if (matches.rows.length !== 1) return false;
  await db.query('DELETE FROM sessions WHERE account_id=$1 AND token_hash=$2', [
    accountId,
    matches.rows[0].token_hash,
  ]);
  return true;
}

export const revokeOtherSessions = (db: Queryable, accountId: string, keepHash: string) =>
  db.query('DELETE FROM sessions WHERE account_id=$1 AND token_hash<>$2', [accountId, keepHash]);

export const revokeAllSessions = (db: Queryable, accountId: string) =>
  db.query('DELETE FROM sessions WHERE account_id=$1', [accountId]);
