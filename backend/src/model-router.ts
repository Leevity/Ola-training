import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import { requireAdmin, requireTenant } from './auth.ts';
import { bad, missing } from './errors.ts';
import { pathId } from './schemas.ts';
import { iso, mutate } from './store.ts';
import { sealSecret, unsealSecret } from './crypto.ts';
import { callModel, MODEL_SCENES, validateUrl, type ModelScene } from './ai-provider.ts';

const channelBody = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().url().max(500),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4096).optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().default(true),
});

const routesBody = z.object({
  routes: z.array(
    z.object({
      scene: z.enum(MODEL_SCENES),
      channelId: z.string().trim().max(128).nullable(),
      enabled: z.boolean().default(true),
    }),
  ),
});

export async function registerModelRouter(app: FastifyInstance, db: Database, config: Config) {
  const base = '/api/tenants/:tenantId/ai';

  app.get(`${base}/router`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const channels = (
      await db.query(
        'SELECT id,name,base_url,model,is_default,enabled,updated_at FROM ai_channels WHERE tenant_id=$1 ORDER BY is_default DESC,created_at ASC',
        [a.tenantId],
      )
    ).rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      baseUrl: String(r.base_url),
      model: String(r.model),
      isDefault: r.is_default === true,
      enabled: r.enabled === true,
      hasKey: true,
      updatedAt: iso(r.updated_at),
    }));
    const routeRows = (
      await db.query('SELECT scene,channel_id,enabled FROM ai_scene_routes WHERE tenant_id=$1', [a.tenantId])
    ).rows;
    const routes: Record<ModelScene, { channelId: string | null; enabled: boolean }> = {
      authoring: { channelId: null, enabled: true },
      question_gen: { channelId: null, enabled: true },
      training_chat: { channelId: null, enabled: true },
      evaluation: { channelId: null, enabled: true },
      assistant_rag: { channelId: null, enabled: true },
    };
    for (const r of routeRows) {
      const scene = String(r.scene) as ModelScene;
      if ((MODEL_SCENES as readonly string[]).includes(scene)) {
        routes[scene] = {
          channelId: r.channel_id ? String(r.channel_id) : null,
          enabled: r.enabled !== false,
        };
      }
    }
    return {
      platformAvailable: Boolean(config.platformLlm),
      platformModel: config.platformLlm?.model || null,
      channels,
      routes,
    };
  });

  app.post(`${base}/channels`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = channelBody.parse(req.body);
    if (!input.apiKey) throw bad('新建模型渠道须填写 API 密钥');
    const baseUrl = validateUrl(input.baseUrl, config.production);
    const channelId = randomUUID();
    const encrypted = await sealSecret(config, a.tenantId, input.apiKey);
    await mutate(db, a, undefined, '新增模型渠道', input.name, async (tx) => {
      const count = Number(
        (await tx.query('SELECT count(*)::int AS n FROM ai_channels WHERE tenant_id=$1', [a.tenantId]))
          .rows[0].n,
      );
      if (count >= 20) throw bad('单个组织最多配置 20 个模型渠道');
      const makeDefault = input.isDefault === true || count === 0;
      if (makeDefault) {
        await tx.query('UPDATE ai_channels SET is_default=FALSE WHERE tenant_id=$1', [a.tenantId]);
      }
      await tx.query(
        `INSERT INTO ai_channels(id,tenant_id,name,base_url,model,encrypted_key,is_default,enabled)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [channelId, a.tenantId, input.name, baseUrl, input.model, encrypted, makeDefault, input.enabled],
      );
      if (makeDefault && input.enabled) {
        await tx.query(
          `INSERT INTO ai_provider_settings(tenant_id,base_url,model,encrypted_key)
           VALUES($1,$2,$3,$4)
           ON CONFLICT(tenant_id) DO UPDATE SET base_url=EXCLUDED.base_url,model=EXCLUDED.model,encrypted_key=EXCLUDED.encrypted_key,updated_at=now()`,
          [a.tenantId, baseUrl, input.model, encrypted],
        );
      }
    });
    return { id: channelId, saved: true };
  });

  app.put(`${base}/channels/:id`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const channelId = pathId(req.params);
    const input = channelBody.parse(req.body);
    const baseUrl = validateUrl(input.baseUrl, config.production);
    await mutate(db, a, undefined, '更新模型渠道', input.name, async (tx) => {
      const prior = (
        await tx.query('SELECT * FROM ai_channels WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
          a.tenantId,
          channelId,
        ])
      ).rows[0];
      if (!prior) throw missing();
      if (!input.apiKey && String(prior.base_url) !== baseUrl) throw bad('更换服务地址时须重新填写密钥');
      const encrypted = input.apiKey
        ? await sealSecret(config, a.tenantId, input.apiKey)
        : String(prior.encrypted_key);
      const makeDefault = input.isDefault === true ? true : Boolean(prior.is_default);
      if (input.isDefault === true) {
        await tx.query('UPDATE ai_channels SET is_default=FALSE WHERE tenant_id=$1 AND id<>$2', [
          a.tenantId,
          channelId,
        ]);
      }
      await tx.query(
        `UPDATE ai_channels SET name=$1,base_url=$2,model=$3,encrypted_key=$4,is_default=$5,enabled=$6,updated_at=now()
         WHERE tenant_id=$7 AND id=$8`,
        [input.name, baseUrl, input.model, encrypted, makeDefault, input.enabled, a.tenantId, channelId],
      );
      if (makeDefault && input.enabled) {
        await tx.query(
          `INSERT INTO ai_provider_settings(tenant_id,base_url,model,encrypted_key)
           VALUES($1,$2,$3,$4)
           ON CONFLICT(tenant_id) DO UPDATE SET base_url=EXCLUDED.base_url,model=EXCLUDED.model,encrypted_key=EXCLUDED.encrypted_key,updated_at=now()`,
          [a.tenantId, baseUrl, input.model, encrypted],
        );
      }
    });
    return { saved: true };
  });

  app.delete(`${base}/channels/:id`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const channelId = pathId(req.params);
    await mutate(db, a, undefined, '删除模型渠道', channelId, async (tx) => {
      const removed = (
        await tx.query('DELETE FROM ai_channels WHERE tenant_id=$1 AND id=$2 RETURNING is_default', [
          a.tenantId,
          channelId,
        ])
      ).rows[0];
      if (!removed) throw missing();
      if (removed.is_default) {
        const next = (
          await tx.query(
            'SELECT id,base_url,model,encrypted_key FROM ai_channels WHERE tenant_id=$1 AND enabled=TRUE ORDER BY created_at ASC LIMIT 1',
            [a.tenantId],
          )
        ).rows[0];
        if (next) {
          await tx.query('UPDATE ai_channels SET is_default=TRUE WHERE tenant_id=$1 AND id=$2', [
            a.tenantId,
            next.id,
          ]);
          await tx.query(
            `INSERT INTO ai_provider_settings(tenant_id,base_url,model,encrypted_key)
             VALUES($1,$2,$3,$4)
             ON CONFLICT(tenant_id) DO UPDATE SET base_url=EXCLUDED.base_url,model=EXCLUDED.model,encrypted_key=EXCLUDED.encrypted_key,updated_at=now()`,
            [a.tenantId, next.base_url, next.model, next.encrypted_key],
          );
        } else {
          await tx.query('DELETE FROM ai_provider_settings WHERE tenant_id=$1', [a.tenantId]);
        }
      }
    });
    return { deleted: true };
  });

  app.post(`${base}/channels/:id/test`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const channelId = pathId(req.params);
    const row = (
      await db.query('SELECT base_url,model,encrypted_key FROM ai_channels WHERE tenant_id=$1 AND id=$2', [
        a.tenantId,
        channelId,
      ])
    ).rows[0];
    if (!row) throw missing();
    const apiKey = await unsealSecret(config, a.tenantId, String(row.encrypted_key));
    const started = Date.now();
    await callModel(
      config,
      { baseUrl: String(row.base_url), model: String(row.model), apiKey },
      'This is a connectivity check. Reply with OK.',
      'Reply with OK.',
    );
    return { connected: true, model: String(row.model), latencyMs: Date.now() - started };
  });

  app.put(`${base}/routes`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = routesBody.parse(req.body);
    await mutate(db, a, undefined, '更新场景模型路由', 'AI 模型路由', async (tx) => {
      for (const item of input.routes) {
        const channelId = item.channelId?.trim() || null;
        if (channelId) {
          const exists = (
            await tx.query('SELECT 1 FROM ai_channels WHERE tenant_id=$1 AND id=$2', [a.tenantId, channelId])
          ).rows.length;
          if (!exists) throw bad('所选模型渠道不存在');
        }
        await tx.query(
          `INSERT INTO ai_scene_routes(tenant_id,scene,channel_id,enabled,updated_at)
           VALUES($1,$2,$3,$4,now())
           ON CONFLICT(tenant_id,scene) DO UPDATE SET channel_id=EXCLUDED.channel_id,enabled=EXCLUDED.enabled,updated_at=now()`,
          [a.tenantId, item.scene, channelId, item.enabled],
        );
      }
    });
    return { saved: true };
  });
}
