import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { isSessionToken, sessionTokenCandidate } from './auth/sessions.ts';

/**
 * 限流键：已登录请求按会话令牌派生（同一账号的不同设备共用账户额度），
 * 匿名请求退回真实客户端 IP。令牌只参与 sha256，不会出现在存储或日志里。
 *
 * 全局限流挂在 `onRequest` 上，那时 `req.actor` 尚未解析，因此这里直接读 Cookie，
 * 并且必须与 `authenticate()` 选同一枚令牌，否则限流桶和真实身份会错位。
 * 前置代理必须开启 `TRUST_PROXY`，否则 `req.ip` 是全站共享的代理地址。
 *
 * 已知残留：此处无法确认令牌是否对应有效会话，自带随机合法格式 Cookie 的请求会换到一个新桶。
 * 要彻底关掉这条路径，需要把全局限流退回纯 IP 键，再在 `authenticate()` 之后按 `req.actor`
 * 追加一层按账号的额度（见 backend/README 的限流一节）。
 */
export function limitKey(req: FastifyRequest): string {
  const token = sessionTokenCandidate(req);
  if (isSessionToken(token)) return `a:${createHash('sha256').update(token).digest('hex')}`;
  return `i:${req.ip}`;
}
