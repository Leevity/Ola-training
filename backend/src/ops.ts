import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import { CSP_REPORT_PATH, cspDirectives } from './csp.ts';
import { HttpError, bad } from './errors.ts';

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
  // CSP 违规按指令计数。Report-Only 阶段唯一可靠的「能不能转强制」判据就是这张表：
  // 键集合由策略本身限定，外部灌不进来新标签，指标基数不会失控。
  const violations = new Map<string, number>();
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
    recordViolation(directive: string) {
      violations.set(directive, (violations.get(directive) ?? 0) + 1);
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
      for (const [directive, count] of violations)
        lines.push(`ola_csp_violations_total{directive="${escape(directive)}"} ${count}`);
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

/**
 * 上报体里的 URL 只留「协议 + 主机 + 路径」。
 *
 * query 常见课件编号、成员邮箱与回调参数，日志会长期留存甚至被采集到别处，所以一律剥掉；
 * 组件文档的地址形如 `/api/widget/<签名 token>`，token 在五分钟内可以直接重放出正文，
 * 因此整段替换成占位符。非 http(s) 协议（`data:`、`blob:`、`javascript:`）只留协议名，
 * 因为 `data:` 后面那串就是内容本身。
 */
export function cspUrlIdentity(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().slice(0, 2000) : '';
  if (!raw) return '';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw.slice(0, 200);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return parsed.protocol;
  const path = parsed.pathname.replace(/^\/api\/widget\/[^/]+$/, '/api/widget/[redacted]');
  return `${parsed.origin}${path}`.slice(0, 500);
}

/** 只统计策略里出现过的指令：既不认识的指令没有处置价值，也挡住别人用随机标签撑爆指标。 */
const KNOWN_DIRECTIVES = new Set(Object.keys(cspDirectives()));

export type CspViolation = {
  directive: string;
  documentUri: string;
  blockedUrl: string;
  sample: string;
  line?: number;
};

/**
 * 一条 CSP 报告 → 一个可记录的事实。返回 null 表示「不值得进日志」。
 *
 * 两种线上格式都要认：老式 `report-uri` 发 `{'csp-report': {…}}` 且键名带连字符，
 * Reporting API 发 `{type:'csp-violation', body:{…}}` 且键名是驼峰，还可以一次发一个数组。
 * 只写其中一种的话，浏览器换格式那天起报告就静默归零，而 Report-Only 阶段的全部依据就是这些报告。
 */
export function cspViolationOf(entry: unknown): CspViolation | null {
  if (!entry || typeof entry !== 'object') return null;
  const record = entry as Record<string, unknown>;
  // Reporting API 还承载 deprecation 等别的类型，不是我们的信号。
  if (typeof record.type === 'string' && record.type !== 'csp-violation') return null;
  const raw = record['csp-report'] ?? record.body ?? record;
  if (!raw || typeof raw !== 'object') return null;
  const fields = raw as Record<string, unknown>;
  const pick = (snake: string, camel: string) => fields[snake] ?? fields[camel];
  // `effective-directive` 实测是「指令名 + 命中的来源」，只要指令名。
  const directive = String(pick('effective-directive', 'effectiveDirective') ?? '')
    .trim()
    .split(' ')[0]
    .toLowerCase();
  if (!KNOWN_DIRECTIVES.has(directive)) return null;
  const line = Number(pick('line-number', 'lineNumber'));
  return {
    directive,
    documentUri: cspUrlIdentity(pick('document-uri', 'documentURL')),
    blockedUrl: cspUrlIdentity(pick('blocked-url', 'blockedURL')),
    // sample 是触发违规的那段代码，可能含课件正文：压成一行、截到 120 字，够定位不给内容。
    sample: String(fields['sample'] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120),
    ...(Number.isInteger(line) && line > 0 ? { line } : {}),
  };
}

const cspReportBody = z.union([
  z.array(z.record(z.string(), z.unknown())),
  z.record(z.string(), z.unknown()),
]);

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

  /**
   * CSP 违规上报。放在这里是因为它和 `/api/client-error` 是同一条判据链上的两半：
   * 页面崩了走 client-error，页面被策略拦了走这里，两边都只落日志。
   *
   * 浏览器发的是 `application/csp-report`（老格式，单个对象）与 `application/reports+json`
   * （Reporting API，数组），两者都不在 Fastify 内建的 JSON content-type 里，不登记解析器就是
   * 415——策略上线第一天就收不到任何报告，还以为是「没有违规」。
   */
  app.addContentTypeParser(
    ['application/csp-report', 'application/reports+json'],
    { parseAs: 'string' },
    (_req, body, done) => {
      const raw = String(body ?? '');
      // 体积在这里拦而不是靠路由级 `limits.bodyLimit`：自定义解析器走自己的读取路径，
      // 实测 70KB 的报告能直接进到 handler。单条报告几百字节，超上限只可能是在拿它当外发通道。
      if (raw.length > 64 * 1024) return done(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'CSP 报告过大'));
      try {
        done(null, JSON.parse(raw || 'null'));
      } catch {
        // 解析失败当成「无 body」交给 schema 报 400：浏览器不在意响应，我们也不需要区分坏 JSON 与坏结构。
        done(null, undefined);
      }
    },
  );

  app.post(
    CSP_REPORT_PATH,
    {
      // 违规风暴会一次刷几百条：按 IP 每分钟 60 次够真实浏览器用，也不够把它当外发通道。
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const input = cspReportBody.parse(req.body);
      const violations = (Array.isArray(input) ? input : [input])
        .slice(0, 50)
        .map(cspViolationOf)
        .filter((v): v is CspViolation => v !== null);
      // 全被丢弃就是没有可用字段：400 而不是 204，好让「策略在上报但格式不对」在指标里露出来。
      if (!violations.length) throw bad('CSP 报告缺少可用字段');
      for (const violation of violations) metrics.recordViolation(violation.directive);
      req.log.warn({ cspViolations: violations.slice(0, 20) }, 'CSP violation report');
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
