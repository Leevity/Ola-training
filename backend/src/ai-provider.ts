import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Database, Queryable } from './db.ts';
import type { Config } from './config.ts';
import { requireAdmin, requireTenant } from './auth.ts';
import { HttpError, bad } from './errors.ts';
import { mutate } from './store.ts';
import { sealSecret, unsealSecret } from './crypto.ts';
import { aiMessages, postOutbound, validateOutboundUrl } from './outbound.ts';

const providerInput = z.object({
  baseUrl: z.string().url().max(500),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4096).optional(),
});
type Provider = { baseUrl: string; model: string; apiKey: string };

export const validateUrl = (input: string, production: boolean) => validateOutboundUrl(input, production, '模型地址');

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
    (!Number.isInteger(options.maxOutputTokens) || options.maxOutputTokens < 128 || options.maxOutputTokens > 16384)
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

export async function loadProvider(db: Queryable, config: Config, tenantId: string): Promise<Provider> {
  const row = (await db.query('SELECT * FROM ai_provider_settings WHERE tenant_id=$1', [tenantId])).rows[0];
  if (!row) throw new HttpError(503, 'AI_NOT_CONFIGURED', '请先在管理端配置模型服务');
  return { baseUrl: row.base_url, model: row.model, apiKey: await unsealSecret(config, tenantId, row.encrypted_key) };
}

export async function registerAIProvider(app: FastifyInstance, db: Database, config: Config) {
  const path = '/api/tenants/:tenantId/ai/provider';
  app.get(path, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const row = (
      await db.query('SELECT base_url,model,updated_at FROM ai_provider_settings WHERE tenant_id=$1', [a.tenantId])
    ).rows[0];
    return row
      ? { configured: true, baseUrl: row.base_url, model: row.model, hasKey: true, updatedAt: row.updated_at }
      : { configured: false, baseUrl: '', model: '', hasKey: false };
  });
  app.put(path, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = providerInput.parse(req.body);
    const baseUrl = validateUrl(input.baseUrl, config.production);
    await mutate(db, a, req.headers['if-match'], '更新模型服务配置', 'AI 模型服务', async (tx) => {
      const prior = (
        await tx.query('SELECT encrypted_key,base_url FROM ai_provider_settings WHERE tenant_id=$1', [a.tenantId])
      ).rows[0];
      if (!input.apiKey && !prior) throw bad('首次配置须填写模型密钥');
      if (!input.apiKey && prior.base_url !== baseUrl) throw bad('更换服务地址时须重新填写密钥');
      const encrypted = input.apiKey ? await sealSecret(config, a.tenantId, input.apiKey) : prior.encrypted_key;
      await tx.query(
        'INSERT INTO ai_provider_settings(tenant_id,base_url,model,encrypted_key) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id) DO UPDATE SET base_url=excluded.base_url,model=excluded.model,encrypted_key=excluded.encrypted_key,updated_at=now()',
        [a.tenantId, baseUrl, input.model, encrypted],
      );
    });
    return { saved: true };
  });
  app.post(path + '/test', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const provider = await loadProvider(db, config, a.tenantId);
    const started = Date.now();
    await callModel(config, provider, 'This is a connectivity check. Reply with OK.', 'Reply with OK.');
    return { connected: true, model: provider.model, latencyMs: Date.now() - started };
  });
}
