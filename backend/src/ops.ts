import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import type { Config } from './config.ts';

/** 探针与抓取端不带 Cookie，只带共享令牌；未配置令牌时仅允许私有网段直连。 */
const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:127\.)/;

function authorized(req: FastifyRequest, config: Config) {
  const token = req.headers['x-metrics-token'];
  if (config.metricsToken) return typeof token === 'string' && token === config.metricsToken;
  return PRIVATE_IP.test(req.ip);
}

const escape = (label: string) => label.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** 一次请求的计数与耗时都在这里聚合；进程重启即归零，适合拉模式而不是长期存储。 */
type Metric = { requests: number; errors: number; durationMs: number; buckets: number[] };
const BUCKETS = [50, 100, 200, 400, 800, 1500, 3000];

export function createMetrics() {
  const routes = new Map<string, Metric>();
  const entry = (key: string) => {
    let value = routes.get(key);
    if (!value) {
      value = { requests: 0, errors: 0, durationMs: 0, buckets: new Array(BUCKETS.length).fill(0) };
      routes.set(key, value);
    }
    return value;
  };
  return {
    record(method: string, route: string, status: number, durationMs: number) {
      const value = entry(`${method} ${route}`);
      value.requests += 1;
      if (status >= 500) value.errors += 1;
      value.durationMs += durationMs;
      for (let i = 0; i < BUCKETS.length; i += 1) if (durationMs <= BUCKETS[i]) value.buckets[i] += 1;
    },
    render(extra: string[]) {
      const lines: string[] = [];
      for (const [key, value] of routes) {
        const [method, route] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
        const labels = `method="${escape(method)}",route="${escape(route)}"`;
        lines.push(`ola_http_requests_total{${labels}} ${value.requests}`);
        lines.push(`ola_http_errors_total{${labels}} ${value.errors}`);
        for (let i = 0; i < BUCKETS.length; i += 1)
          lines.push(`ola_http_duration_ms_bucket{${labels},le="${BUCKETS[i]}"} ${value.buckets[i]}`);
        lines.push(`ola_http_duration_ms_bucket{${labels},le="+Inf"} ${value.requests}`);
        lines.push(`ola_http_duration_ms_sum{${labels}} ${value.durationMs}`);
        lines.push(`ola_http_duration_ms_count{${labels}} ${value.requests}`);
      }
      return [...lines, ...extra].join('\n') + '\n';
    },
  };
}

/** 抓取时需要业务侧计数的三组数字；失败只影响指标，不影响接口本身。 */
async function businessGauges(db: Database) {
  try {
    const row = (
      await db.query(
        `SELECT
         (SELECT count(*)::int FROM authoring_jobs WHERE state='paused') AS paused,
         (SELECT count(*)::int FROM audio_assets) AS assets,
         (SELECT COALESCE(sum(audio_ms),0)::int FROM usage_events WHERE created_at>=date_trunc('month',now())) AS voice_ms`,
      )
    ).rows[0];
    return [
      `ola_authoring_paused_jobs ${row?.paused ?? 0}`,
      `ola_audio_assets_total ${row?.assets ?? 0}`,
      `ola_voice_ms_month_total ${row?.voice_ms ?? 0}`,
    ];
  } catch {
    return ['ola_metrics_partial 1'];
  }
}

export async function registerOpsRoutes(app: FastifyInstance, db: Database, config: Config) {
  const metrics = createMetrics();
  app.addHook('onResponse', async (req, reply) => {
    metrics.record(req.method, req.routeOptions?.url ?? 'unmatched', reply.statusCode, reply.elapsedTime);
  });

  // 探针必须匿名可用，因此只回一个布尔值，不泄露数据库错误细节。
  app.get('/api/ready', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { ready: true };
    } catch {
      return reply.code(503).send({ ready: false });
    }
  });

  app.get('/api/metrics', { config: { rateLimit: false } }, async (req, reply) => {
    if (!authorized(req, config))
      return reply.code(401).send({ error: { code: 'METRICS_UNAUTHORIZED', message: '需要指标令牌' } });
    reply.header('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    reply.header('cache-control', 'no-store');
    return metrics.render(await businessGauges(db));
  });

  /**
   * 前端渲染异常上报：登录页也可能崩，所以必须匿名可调，因此只落日志、不入库。
   * 收字段而不是整段页面状态：正文、会话与请求体一律不进这里。
   */
  app.post(
    '/api/client-error',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const input = z
        .object({
          app: z.enum(['admin', 'learner', 'mobile']).optional(),
          route: z.string().max(300).optional(),
          message: z.string().min(1).max(2000),
          stack: z.string().max(2000).optional(),
        })
        .parse(req.body);
      req.log.error(
        { clientError: { ...input, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) } },
        'Client render error',
      );
      return reply.code(204).send();
    },
  );

  /** 供运营确认密钥指纹，避免「配置了但不是我预期的那把密钥」。 */
  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return {
      ok: true,
      database: db.kind,
      storage: config.s3 ? 's3' : 'local',
      mail: config.smtp ? 'smtp' : 'outbox',
      trustProxy: config.trustProxy,
      // 两层限流的生效值：账号层为 0 表示只靠 IP 桶，部署时能一眼看出配额有没有配错。
      limits: {
        ipPerMinute: config.globalRateLimitMax ?? 600,
        accountPerMinute: config.accountRateLimitMax ?? 0,
      },
      signingKey: config.widgetSigningKey
        ? createHash('sha256').update(config.widgetSigningKey).digest('hex').slice(0, 8)
        : null,
    };
  });
}
