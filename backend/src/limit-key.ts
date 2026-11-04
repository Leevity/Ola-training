import type { FastifyRequest } from 'fastify';

/**
 * 全局限流键：只用真实客户端 IP。
 *
 * 之前这里会优先用会话令牌派生桶，但 `onRequest` 阶段无法确认令牌对应有效会话，
 * 自带随机合法格式 Cookie 的请求就能换一个新桶，等于账号额度可以凭空刷新。
 * 现在把「按身份记账」这一步交给 `account-quota.ts`——它跑在 `authenticate()`
 * 之后，拿得到已验证的 `req.actor.accountId`。
 *
 * 代价是同处 NAT/出口 IP 的合法用户共享这一个桶，所以 `GLOBAL_RATE_LIMIT_MAX`
 * 放宽到默认 1200/分钟，而单个账号仍受 `ACCOUNT_RATE_LIMIT_MAX`（默认 600/分钟）约束。
 * 前置代理必须开启 `TRUST_PROXY`，否则 `req.ip` 是全站共享的代理地址，这一层形同关闭。
 */
export function limitKey(req: FastifyRequest): string {
  return `i:${req.ip}`;
}
