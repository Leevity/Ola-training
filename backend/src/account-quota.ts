import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from './errors.ts';

/** 窗口长度：固定 1 分钟。固定窗而非滑动窗，是为了让计数O(1)且语义可解释。 */
export const WINDOW_MS = 60_000;
/** 距离上次清扫超过这个间隔就顺带清一次过期桶，避免账号表只增不减。 */
const SWEEP_MS = 5 * 60_000;

type Bucket = { count: number; resetAt: number };

/**
 * 进程内的账号额度计数表，键是已通过认证校验的 `accountId`。
 * 多实例部署时每个进程各算各的，实际上限是「实例数 × ACCOUNT_RATE_LIMIT_MAX」；
 * 需要跨实例精确配额请改用共享存储（Redis 等），当前不依赖任何外部服务。
 */
const buckets = new Map<string, Bucket>();
let lastSweepAt = 0;

function sweep(now: number) {
  if (now - lastSweepAt < SWEEP_MS) return;
  lastSweepAt = now;
  for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
}

export type QuotaResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

/**
 * 消费一次账号额度。`max <= 0` 表示关闭这一层（仍由 `limitKey()` 的纯 IP 全局限流兜底）。
 * 超限时不延长窗口终点，因此持续撞限的请求会在同一个 `retryAfterSeconds` 上排队。
 */
export function consumeQuota(accountId: string, max: number, now = Date.now()): QuotaResult {
  if (max <= 0) return { allowed: true, remaining: Number.MAX_SAFE_INTEGER, retryAfterSeconds: 0 };
  sweep(now);
  const bucket = buckets.get(accountId);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(accountId, { count: 1, resetAt: now + WINDOW_MS });
    return { allowed: true, remaining: max - 1, retryAfterSeconds: 0 };
  }
  bucket.count += 1;
  if (bucket.count <= max)
    return { allowed: true, remaining: Math.max(0, max - bucket.count), retryAfterSeconds: 0 };
  return {
    allowed: false,
    remaining: 0,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

/**
 * 在 `authenticate()` 之后调用的账号额度闸门。
 * 匿名请求直接返回——它们没有可记账的身份，由全局限流的 IP 桶负责。
 */
export function enforceAccountQuota(req: FastifyRequest, reply: FastifyReply, max: number) {
  const accountId = req.actor?.accountId;
  if (!accountId || max <= 0) return;
  const result = consumeQuota(accountId, max);
  reply.header('x-rate-limit-remaining', String(result.remaining));
  if (result.allowed) return;
  reply.header('retry-after', String(result.retryAfterSeconds));
  throw new HttpError(429, 'ACCOUNT_RATE_LIMITED', '该账号请求过于频繁，请稍后再试');
}

/** 测试与进程内复位用。 */
export function resetAccountQuota() {
  buckets.clear();
  lastSweepAt = 0;
}

/** 当前驻留的账号桶数量，只为证明清扫确实会释放内存；不参与任何决策。 */
export const accountQuotaBucketCount = () => buckets.size;
