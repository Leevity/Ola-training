import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import type { Actor } from './auth.ts';
import { requireContent, requireTenant } from './auth.ts';
import { HttpError, bad, missing } from './errors.ts';
import { id } from './schemas.ts';
import { accessible } from './learning/course-access.ts';
import { sandboxHtml, widgetCsp } from '../../shared/widget-frame.ts';

/**
 * 互动组件是一次性 HTML。父页面把 CSP 收紧到 `script-src 'self'` 之后，`srcDoc` 里的
 * 内联脚本会被直接拦掉；而 iframe 是 `sandbox="allow-scripts"` 的不透明源，带不了
 * `SameSite=strict` 的会话 Cookie。因此改为服务端签发短时 token，由服务端出 HTML 并附独立 CSP。
 *
 * token 只证明「本次请求已通过服务端鉴权读取该场景」，不携带任何正文。
 */

const TTL_MS = 5 * 60 * 1000;

type Payload = { t: string; c: string; v: number; s: string; e: number };

const key = (config: Config) => {
  if (config.widgetSigningKey) return Buffer.from(config.widgetSigningKey, 'hex');
  if (config.aiEncryptionKey) return Buffer.from(config.aiEncryptionKey, 'hex');
  throw new HttpError(503, 'WIDGET_KEY_MISSING', '请先配置 WIDGET_SIGNING_KEY 或 AI_CONFIG_ENCRYPTION_KEY');
};

const sign = (config: Config, payload: Payload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', key(config)).update(body).digest('base64url');
  return `${body}.${mac}`;
};

function verify(config: Config, token: string): Payload {
  // base64url 的字母表里没有 `.`，所以 `<payload>.<mac>` 恰好两段。用解构取前两段的话，
  // 后面多出来的一段会被静默丢掉，`/api/widget/<有效 token>.<任意后缀>` 照样通过验签——
  // 同一个访问权限于是有无限种 URL 写法，看起来「改链接就会被拒」而其实不会。
  const parts = token.split('.');
  if (parts.length !== 2) throw bad('互动组件链接无效');
  const [body, mac] = parts;
  if (!body || !mac) throw bad('互动组件链接无效');
  const expected = createHmac('sha256', key(config)).update(body).digest();
  const actual = Buffer.from(mac, 'base64url');
  // 只接受规范编码的 mac。base64url 解码会丢掉最后一个字符的低 2 位，所以 `...A`、`...B`、
  // `...C`、`...D` 解出的是同一串字节：不要求规范形式的话，一个有效签名就有四种写法，
  // 「改一个字符就必须被拒绝」这条断言也变成约 1/4 概率的掷骰子（ops.test.ts 曾在此偶发红灯）。
  if (actual.toString('base64url') !== mac) throw bad('互动组件链接无效');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw bad('互动组件链接无效');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Payload;
  if (!payload?.e || payload.e < Date.now()) throw bad('互动组件链接已过期，请重新打开课时');
  return payload;
}

/** 场景 HTML 只从冻结版本里取：改草稿不会影响正在学习的人。 */
async function sceneHtml(db: Database, payload: Payload) {
  const row = (
    await db.query(
      `SELECT content->'classroom'->'scenes' AS scenes FROM course_versions
       WHERE tenant_id=$1 AND course_id=$2 AND version=$3`,
      [payload.t, payload.c, payload.v],
    )
  ).rows[0];
  const scenes: { id: string; type?: string; content?: { html?: string } }[] = Array.isArray(row?.scenes)
    ? row.scenes
    : [];
  const scene = scenes.find((entry) => entry?.id === payload.s);
  if (!scene || scene.type !== 'interactive') throw missing();
  return scene.content?.html || '';
}

const tokenInput = z.object({
  courseId: id,
  version: z.number().int().positive(),
  sceneId: id,
});

/** 学员走 `accessible()` 的既有语义（含任务顺序与可见范围）；管理员只要版本存在。 */
async function authorizeLearner(db: Database, a: Actor, input: z.infer<typeof tokenInput>) {
  const course = await accessible(db, a, input.courseId, input.version);
  const scenes = (course as { classroom?: { scenes?: { id: string; type?: string }[] } }).classroom?.scenes;
  if (!Array.isArray(scenes) || !scenes.some((s) => s.id === input.sceneId && s.type === 'interactive'))
    throw missing();
}

export async function registerWidgetRoutes(app: FastifyInstance, db: Database, config: Config) {
  app.post('/api/learn/widget-tokens', async (req) => {
    const a = req.actor!;
    const input = tokenInput.parse(req.body);
    await authorizeLearner(db, a, input);
    return {
      url: `/api/widget/${sign(config, {
        t: a.tenantId,
        c: input.courseId,
        v: input.version,
        s: input.sceneId,
        e: Date.now() + TTL_MS,
      })}`,
      expiresInSeconds: TTL_MS / 1000,
    };
  });

  app.post('/api/tenants/:tenantId/widget-tokens', async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const input = tokenInput.parse(req.body);
    const found = (
      await db.query('SELECT 1 FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3', [
        a.tenantId,
        input.courseId,
        input.version,
      ])
    ).rows[0];
    if (!found) throw missing();
    return {
      url: `/api/widget/${sign(config, {
        t: a.tenantId,
        c: input.courseId,
        v: input.version,
        s: input.sceneId,
        e: Date.now() + TTL_MS,
      })}`,
      expiresInSeconds: TTL_MS / 1000,
    };
  });

  // 该路由的 token 本身就是鉴权，不能再要求会话 Cookie，因此登记在匿名白名单里。
  app.get(
    '/api/widget/:token',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const token = String((req.params as { token: string }).token || '');
      // 路由参数长度由 Fastify 的 maxParamLength（512）兜底，这里直接验签。
      const html = await sceneHtml(db, verify(config, token));
      // 组件文档必须跑自己的内联脚本，而它只能有一份策略。helmet 在 onRequest 就把全局策略
      // 写进了响应头，所以这里要在发送前摘掉——否则一旦 `CSP_ENFORCE=1`，同一份文档会同时
      // 生效两条策略（取交集），页面级的 `script-src 'self'` 会直接把组件脚本与高度上报一起
      // 拦掉，看起来只是「互动区高度不对」，很难联想到 CSP。
      reply.removeHeader('content-security-policy');
      reply.removeHeader('content-security-policy-report-only');
      return (
        reply
          .header('content-type', 'text/html; charset=utf-8')
          .header('cache-control', 'private, max-age=300')
          .header('x-content-type-options', 'nosniff')
          .header('referrer-policy', 'no-referrer')
          // 与 sandboxHtml 里的 meta 出自同一个函数：只可能有一份策略，不会改了一处漏了另一处。
          .header('content-security-policy', widgetCsp())
          .send(sandboxHtml(html))
      );
    },
  );
}
