import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireContent, requireTenant } from '../auth.ts';
import type { Database, Queryable } from '../db.ts';
import type { Config } from '../config.ts';
import { HttpError, bad, missing } from '../errors.ts';
import { id } from '../schemas.ts';
import { mutate } from '../store.ts';
import { sealSecret } from '../crypto.ts';
import { openBlobStore, audioKey } from '../storage.ts';
import { recordUsage, monthlyUsage } from '../usage.ts';
import { listAdapters, requireAsr, requireTts, resolveVoiceProvider } from './provider.ts';
import { synthesize, transcribe } from './openai-compatible.ts';
import { voiceCatalog } from './voices.ts';
import './dashscope.ts';
import {
  readVoiceSettings,
  writeVoiceSettings,
  DEFAULT_VOICE_SETTINGS,
  type VoiceSettings,
} from './settings.ts';

export const voiceProviderInput = z.object({
  ttsBaseUrl: z.string().url().max(500).optional(),
  ttsModel: z.string().trim().max(200).optional(),
  ttsVoice: z.string().trim().max(200).optional(),
  ttsFormat: z.enum(['mp3', 'wav', 'opus', 'aac', 'flac']).optional(),
  ttsSpeed: z.number().min(0.5).max(2).optional(),
  ttsVolume: z.number().min(0).max(2).optional(),
  asrBaseUrl: z.string().url().max(500).optional(),
  asrModel: z.string().trim().max(200).optional(),
  asrLanguage: z.string().trim().max(20).optional(),
  apiKey: z.string().trim().min(1).max(4096).optional(),
});

export type StoredVoiceAsset = { id: string; storageKey: string; mime: string; ext: string };

/** Writes a synthesized clip into the blob store and records the asset row. */
export async function storeTtsAsset(
  tx: Queryable,
  config: Config,
  input: { tenantId: string; bytes: Buffer; mime: string; ext: string; expiresInDays: number },
): Promise<StoredVoiceAsset> {
  const digest = createHash('sha256').update(input.bytes).digest('hex');
  const existing = (
    await tx.query(
      'SELECT id,storage_key,mime FROM audio_assets WHERE tenant_id=$1 AND sha256=$2 AND kind=$3',
      [input.tenantId, digest, 'tts'],
    )
  ).rows[0];
  if (existing)
    return { id: existing.id, storageKey: existing.storage_key, mime: existing.mime, ext: input.ext };
  const key = audioKey(input.tenantId, digest, input.ext);
  await openBlobStore(config).put(key, input.bytes, input.mime);
  const assetId = randomUUID();
  await tx.query(
    `INSERT INTO audio_assets(id,tenant_id,kind,sha256,mime,size,storage_key,expires_at)
     VALUES($1,$2,'tts',$3,$4,$5,$6,now()+($7||' days')::interval)`,
    [
      assetId,
      input.tenantId,
      digest,
      input.mime,
      input.bytes.length,
      key,
      String(Math.max(1, input.expiresInDays)),
    ],
  );
  return { id: assetId, storageKey: key, mime: input.mime, ext: input.ext };
}

export async function registerVoiceRoutes(app: FastifyInstance, db: Database, config: Config) {
  const base = '/api/tenants/:tenantId/voice';

  const publicProvider = async (tenantId: string) => {
    const provider = await resolveVoiceProvider(db, config, tenantId);
    return {
      tts: provider.tts
        ? {
            baseUrl: provider.tts.baseUrl,
            model: provider.tts.model,
            voice: provider.tts.voice,
            format: provider.tts.format,
            speed: provider.tts.speed,
            volume: provider.tts.volume,
            source: provider.tts.source,
            adapter: provider.tts.adapter,
            hasKey: true,
          }
        : {
            baseUrl: '',
            model: '',
            voice: '',
            format: 'mp3',
            speed: 1,
            volume: 1,
            source: null,
            adapter: null,
            hasKey: false,
          },
      asr: provider.asr
        ? {
            baseUrl: provider.asr.baseUrl,
            model: provider.asr.model,
            language: provider.asr.language,
            source: provider.asr.source,
            adapter: provider.asr.adapter,
            hasKey: true,
          }
        : { baseUrl: '', model: '', language: 'zh', source: null, adapter: null, hasKey: false },
      platformAvailable: Boolean(config.platformTts || config.platformAsr),
    };
  };

  app.get(base + '/provider', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    return publicProvider(a.tenantId);
  });

  app.put(base + '/provider', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = voiceProviderInput.parse(req.body);
    await mutate(db, a, req.headers['if-match'], '更新语音服务配置', '语音服务', async (tx) => {
      const prior = (await tx.query('SELECT * FROM voice_provider_settings WHERE tenant_id=$1', [a.tenantId]))
        .rows[0];
      const next = {
        ttsBaseUrl: input.ttsBaseUrl ?? prior?.tts_base_url ?? null,
        ttsModel: input.ttsModel ?? prior?.tts_model ?? null,
        ttsVoice: input.ttsVoice ?? prior?.tts_voice ?? null,
        ttsFormat: input.ttsFormat ?? prior?.tts_format ?? 'mp3',
        ttsSpeed: input.ttsSpeed ?? prior?.tts_speed ?? 1,
        ttsVolume: input.ttsVolume ?? prior?.tts_volume ?? 1,
        asrBaseUrl: input.asrBaseUrl ?? prior?.asr_base_url ?? null,
        asrModel: input.asrModel ?? prior?.asr_model ?? null,
        asrLanguage: input.asrLanguage ?? prior?.asr_language ?? 'zh',
      };
      if ((next.ttsBaseUrl && !next.ttsModel) || (next.ttsModel && !next.ttsBaseUrl))
        throw bad('TTS 地址与模型名称须同时填写');
      if ((next.asrBaseUrl && !next.asrModel) || (next.asrModel && !next.asrBaseUrl))
        throw bad('ASR 地址与模型名称须同时填写');
      if (!input.apiKey && !prior && (next.ttsBaseUrl || next.asrBaseUrl))
        throw bad('首次配置须填写语音服务密钥');
      const encrypted = input.apiKey
        ? await sealSecret(config, a.tenantId, input.apiKey)
        : (prior?.encrypted_key ?? null);
      await tx.query(
        `INSERT INTO voice_provider_settings(tenant_id,tts_base_url,tts_model,tts_voice,tts_format,tts_speed,tts_volume,asr_base_url,asr_model,asr_language,encrypted_key)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT(tenant_id) DO UPDATE SET tts_base_url=excluded.tts_base_url,tts_model=excluded.tts_model,tts_voice=excluded.tts_voice,tts_format=excluded.tts_format,tts_speed=excluded.tts_speed,tts_volume=excluded.tts_volume,asr_base_url=excluded.asr_base_url,asr_model=excluded.asr_model,asr_language=excluded.asr_language,encrypted_key=excluded.encrypted_key,updated_at=now()`,
        [
          a.tenantId,
          next.ttsBaseUrl,
          next.ttsModel,
          next.ttsVoice,
          next.ttsFormat,
          next.ttsSpeed,
          next.ttsVolume,
          next.asrBaseUrl,
          next.asrModel,
          next.asrLanguage,
          encrypted,
        ],
      );
    });
    return { saved: true };
  });

  app.post(base + '/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const provider = await resolveVoiceProvider(db, config, a.tenantId);
    const result: Record<string, unknown> = {};
    if (provider.tts) {
      const started = Date.now();
      const tts = requireTts(provider);
      const audio = await synthesize(config, tts, '连接验证');
      result.tts = { ok: true, latencyMs: Date.now() - started, bytes: audio.bytes.length };
      if (provider.asr) {
        const asrStarted = Date.now();
        const transcript = await transcribe(config, requireAsr(provider), audio, 0);
        result.asr = { ok: true, latencyMs: Date.now() - asrStarted, text: transcript.text };
      }
    } else result.tts = { ok: false, reason: '未配置 TTS' };
    if (provider.asr && !result.asr) {
      result.asr = { ok: false, reason: '配置 TTS 后可回传音频验证识别' };
    }
    return result;
  });

  app.get(base + '/voices', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const provider = await resolveVoiceProvider(db, config, a.tenantId);
    const catalog = voiceCatalog(listAdapters());
    const current = provider.tts?.adapter ?? 'openai-compatible';
    return {
      adapters: catalog,
      current,
      voices: catalog.find((entry) => entry.providerId === current)?.voices ?? [],
      source: provider.tts?.source ?? null,
    };
  });

  app.post(base + '/preview', { config: { rateLimit: { max: 30, timeWindow: '1 day' } } }, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = z
      .object({
        text: z.string().trim().max(200).default('您好，请问有什么可以帮您？'),
        voice: z.string().trim().max(200).optional(),
        speed: z.number().min(0.5).max(2).optional(),
      })
      .parse(req.body ?? {});
    const provider = await resolveVoiceProvider(db, config, a.tenantId);
    const tts = {
      ...requireTts(provider),
      voice: input.voice || provider.tts!.voice,
      speed: input.speed ?? provider.tts!.speed,
    };
    const audio = await synthesize(config, tts, input.text);
    const asset = await storeTtsAsset(db, config, {
      tenantId: a.tenantId,
      bytes: audio.bytes,
      mime: audio.mime,
      ext: audio.ext,
      expiresInDays: 30,
    });
    await recordUsage(db, {
      tenantId: a.tenantId,
      category: 'tts',
      provider: tts.adapter,
      model: tts.model,
      characters: input.text.length,
      audioMs: 0,
    });
    return { assetId: asset.id, audioUrl: `/api/admin/audio/${asset.id}` };
  });

  app.get(base + '/settings', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    return readVoiceSettings(db, a.tenantId);
  });

  app.put(base + '/settings', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = z
      .object({
        enabled: z.boolean(),
        retentionDays: z.number().int().min(0).max(3650),
        autoPassScore: z.number().int().min(0).max(100).nullable(),
        weights: z.object({
          content: z.number().min(0).max(1),
          pronunciation: z.number().min(0).max(1),
          fluency: z.number().min(0).max(1),
        }),
        monthlyMinutes: z.number().int().min(0).max(100000).default(DEFAULT_VOICE_SETTINGS.monthlyMinutes),
      })
      .parse(req.body);
    await mutate(db, a, req.headers['if-match'], '更新语音与评分设置', '语音服务', async (tx) => {
      await writeVoiceSettings(tx, a.tenantId, input as VoiceSettings);
    });
    return { saved: true };
  });

  app.get('/api/tenants/:tenantId/usage', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const settings = await readVoiceSettings(db, a.tenantId);
    return { ...(await monthlyUsage(db, a.tenantId)), monthlyMinutes: settings.monthlyMinutes };
  });

  /** Range-capable audio streaming. Learner access goes through the owning training session. */
  for (const client of ['admin', 'learn'] as const)
    app.get(`/api/${client}/audio/:id`, async (req, reply) => {
      const actor = req.actor!;
      if (client === 'admin') requireContent(actor);
      const assetId = id.parse((req.params as { id: string }).id);
      const asset = (
        await db.query('SELECT * FROM audio_assets WHERE tenant_id=$1 AND id=$2', [actor.tenantId, assetId])
      ).rows[0];
      if (!asset) throw missing();
      if (client === 'learn') {
        const owned = await db.query(
          `SELECT 1 FROM training_messages m JOIN training_sessions s ON s.tenant_id=m.tenant_id AND s.id=m.session_id
           WHERE m.tenant_id=$1 AND m.audio_asset_id=$2 AND s.member_id=$3 LIMIT 1`,
          [actor.tenantId, assetId, actor.memberId],
        );
        if (!owned.rows.length) throw missing();
      }
      let stored: { bytes: Buffer; size: number; total: number };
      try {
        const range = parseRange(req.headers.range, asset.size);
        stored = await openBlobStore(config).get(asset.storage_key, range ?? undefined);
        reply
          .header('content-type', asset.mime)
          .header('cache-control', 'private, max-age=86400')
          .header('accept-ranges', 'bytes')
          .header('x-content-type-options', 'nosniff');
        if (range) {
          if (range.invalid) return reply.code(416).header('content-range', `bytes */${asset.size}`).send();
          return reply
            .code(206)
            .header('content-range', `bytes ${range.start}-${range.end}/${asset.size}`)
            .header('content-length', stored.size)
            .send(stored.bytes);
        }
        return reply.header('content-length', stored.size).send(stored.bytes);
      } catch (error) {
        if (error instanceof HttpError && error.status === 404)
          throw new HttpError(503, 'ASSET_UNAVAILABLE', '音频文件暂不可用，请联系管理员');
        throw error;
      }
    });
}

export function parseRange(
  header: string | undefined,
  total: number,
): { start: number; end: number; invalid: boolean } | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return { start: 0, end: 0, invalid: true };
  const start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total)
    return { start: 0, end: 0, invalid: true };
  return { start, end, invalid: false };
}
