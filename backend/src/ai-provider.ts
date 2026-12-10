import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Database, Queryable } from './db.ts';
import type { Config } from './config.ts';
import { requireAdmin, requireTenant } from './auth.ts';
import { HttpError, bad } from './errors.ts';
import { mutate } from './store.ts';
import { sealSecret, unsealSecret } from './crypto.ts';
import { aiMessages, postOutbound, validateOutboundUrl } from './outbound.ts';

export const MODEL_SCENES = [
  'authoring',
  'question_gen',
  'training_chat',
  'evaluation',
  'assistant_rag',
] as const;
export type ModelScene = (typeof MODEL_SCENES)[number];
export type Provider = { baseUrl: string; model: string; apiKey: string; channelId?: string };

const providerInput = z.object({
  baseUrl: z.string().url().max(500),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4096).optional(),
});

export const defaultChannelId = (tenantId: string) =>
  `default-${createHash('md5').update(tenantId).digest('hex').slice(0, 16)}`;

export const validateUrl = (input: string, production: boolean) =>
  validateOutboundUrl(input, production, '模型地址');

/** OpenAI-compatible transport. DNS address is pinned to the request; redirects are never followed. */
export async function callModel(
  config: Config,
  provider: Provider,
  system: string,
  user: string,
  options: { maxOutputTokens?: number } = {},
): Promise<string> {
  if (
    options.maxOutputTokens !== undefined &&
    (!Number.isInteger(options.maxOutputTokens) ||
      options.maxOutputTokens < 128 ||
      options.maxOutputTokens > 16384)
  )
    throw bad('模型输出额度须为128–16384整数');
  const payload = JSON.stringify({
    model: provider.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    stream: false,
    ...(options.maxOutputTokens === undefined ? {} : { max_tokens: options.maxOutputTokens }),
  });
  const response = await postOutbound(config, {
    baseUrl: provider.baseUrl,
    path: '/chat/completions',
    headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
    body: Buffer.from(payload),
    codePrefix: 'AI',
    label: '模型',
    messages: aiMessages,
  });
  let value;
  try {
    value = JSON.parse(response.bytes.toString('utf8'));
  } catch {
    throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型未返回有效文本内容');
  }
  const choice = value?.choices?.[0];
  if (choice?.finish_reason === 'length')
    throw new HttpError(
      502,
      'AI_OUTPUT_TRUNCATED',
      '模型输出达到长度上限，未完整生成。请减少单场景内容或调整模型服务的输出额度后重试。',
    );
  if (choice?.finish_reason === 'content_filter')
    throw new HttpError(502, 'AI_OUTPUT_FILTERED', '模型服务未允许生成当前内容，请调整课程要求后重试。');
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim())
    throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型未返回有效文本内容');
  return content;
}

/**
 * Resolves the effective model channel for `(tenantId, scene)`:
 * 1. Explicit `ai_scene_routes` override (if `enabled=false`, returns null);
 * 2. Tenant default channel in `ai_channels` or legacy `ai_provider_settings`;
 * 3. Platform fallback `config.platformLlm` when configured.
 */
export async function tryLoadProvider(
  db: Queryable,
  config: Config,
  tenantId: string,
  scene: ModelScene = 'authoring',
): Promise<{ provider: Provider | null; disabled: boolean }> {
  const route = (
    await db.query('SELECT channel_id,enabled FROM ai_scene_routes WHERE tenant_id=$1 AND scene=$2', [
      tenantId,
      scene,
    ])
  ).rows[0];
  if (route && route.enabled === false) return { provider: null, disabled: true };
  if (route?.channel_id) {
    const ch = (
      await db.query(
        'SELECT id,base_url,model,encrypted_key FROM ai_channels WHERE tenant_id=$1 AND id=$2 AND enabled=TRUE',
        [tenantId, route.channel_id],
      )
    ).rows[0];
    if (ch) {
      return {
        disabled: false,
        provider: {
          channelId: String(ch.id),
          baseUrl: String(ch.base_url),
          model: String(ch.model),
          apiKey: await unsealSecret(config, tenantId, String(ch.encrypted_key)),
        },
      };
    }
  }
  const legacy = (await db.query('SELECT * FROM ai_provider_settings WHERE tenant_id=$1', [tenantId]))
    .rows[0];
  if (legacy) {
    return {
      disabled: false,
      provider: {
        baseUrl: String(legacy.base_url),
        model: String(legacy.model),
        apiKey: await unsealSecret(config, tenantId, String(legacy.encrypted_key)),
      },
    };
  }
  const fallbackCh = (
    await db.query(
      'SELECT id,base_url,model,encrypted_key FROM ai_channels WHERE tenant_id=$1 AND enabled=TRUE ORDER BY is_default DESC,created_at ASC LIMIT 1',
      [tenantId],
    )
  ).rows[0];
  if (fallbackCh) {
    return {
      disabled: false,
      provider: {
        channelId: String(fallbackCh.id),
        baseUrl: String(fallbackCh.base_url),
        model: String(fallbackCh.model),
        apiKey: await unsealSecret(config, tenantId, String(fallbackCh.encrypted_key)),
      },
    };
  }
  if (config.platformLlm) {
    return { disabled: false, provider: { ...config.platformLlm, channelId: 'platform' } };
  }
  return { provider: null, disabled: false };
}

export async function loadProvider(
  db: Queryable,
  config: Config,
  tenantId: string,
  scene: ModelScene = 'authoring',
): Promise<Provider> {
  const resolved = await tryLoadProvider(db, config, tenantId, scene);
  if (resolved.disabled) throw new HttpError(409, 'AI_SCENE_DISABLED', '当前业务场景已关闭 AI 模型调用');
  if (!resolved.provider) throw new HttpError(503, 'AI_NOT_CONFIGURED', '请先在管理端配置模型服务');
  return resolved.provider;
}

export async function authoringStatus(db: Queryable, config: Config, tenantId: string) {
  const resolved = await tryLoadProvider(db, config, tenantId, 'authoring');
  return {
    configured: Boolean(resolved.provider) && !resolved.disabled,
    model: resolved.provider?.model || null,
  };
}

export async function registerAIProvider(app: FastifyInstance, db: Database, config: Config) {
  const path = '/api/tenants/:tenantId/ai/provider';
  app.get(path, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const row = (
      await db.query('SELECT base_url,model,updated_at FROM ai_provider_settings WHERE tenant_id=$1', [
        a.tenantId,
      ])
    ).rows[0];
    if (row)
      return {
        configured: true,
        baseUrl: row.base_url,
        model: row.model,
        hasKey: true,
        updatedAt: row.updated_at,
      };
    const ch = (
      await db.query(
        'SELECT base_url,model,updated_at FROM ai_channels WHERE tenant_id=$1 AND enabled=TRUE ORDER BY is_default DESC,created_at ASC LIMIT 1',
        [a.tenantId],
      )
    ).rows[0];
    return ch
      ? { configured: true, baseUrl: ch.base_url, model: ch.model, hasKey: true, updatedAt: ch.updated_at }
      : { configured: false, baseUrl: '', model: '', hasKey: false };
  });
  app.put(path, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = providerInput.parse(req.body);
    const baseUrl = validateUrl(input.baseUrl, config.production);
    await mutate(db, a, req.headers['if-match'], '更新模型服务配置', 'AI 模型服务', async (tx) => {
      const prior = (
        await tx.query('SELECT encrypted_key,base_url FROM ai_provider_settings WHERE tenant_id=$1', [
          a.tenantId,
        ])
      ).rows[0];
      if (!input.apiKey && !prior) throw bad('首次配置须填写模型密钥');
      if (!input.apiKey && prior.base_url !== baseUrl) throw bad('更换服务地址时须重新填写密钥');
      const encrypted = input.apiKey
        ? await sealSecret(config, a.tenantId, input.apiKey)
        : prior.encrypted_key;
      await tx.query(
        'INSERT INTO ai_provider_settings(tenant_id,base_url,model,encrypted_key) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id) DO UPDATE SET base_url=excluded.base_url,model=excluded.model,encrypted_key=excluded.encrypted_key,updated_at=now()',
        [a.tenantId, baseUrl, input.model, encrypted],
      );
      const chId = defaultChannelId(a.tenantId);
      await tx.query('UPDATE ai_channels SET is_default=FALSE WHERE tenant_id=$1 AND id<>$2', [
        a.tenantId,
        chId,
      ]);
      await tx.query(
        `INSERT INTO ai_channels(id,tenant_id,name,base_url,model,encrypted_key,is_default,enabled)
         VALUES($1,$2,'默认模型渠道',$3,$4,$5,TRUE,TRUE)
         ON CONFLICT(id) DO UPDATE SET base_url=EXCLUDED.base_url,model=EXCLUDED.model,encrypted_key=EXCLUDED.encrypted_key,is_default=TRUE,enabled=TRUE,updated_at=now()`,
        [chId, a.tenantId, baseUrl, input.model, encrypted],
      );
    });
    return { saved: true };
  });
  app.post(path + '/test', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const provider = await loadProvider(db, config, a.tenantId, 'authoring');
    const started = Date.now();
    await callModel(config, provider, 'This is a connectivity check. Reply with OK.', 'Reply with OK.');
    return { connected: true, model: provider.model, latencyMs: Date.now() - started };
  });
}
