import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../../auth.ts';
import type { Config } from '../../config.ts';
import type { Queryable } from '../../db.ts';
import { bad } from '../../errors.ts';
import { mediaType } from '../../course-assets.ts';
import { id } from '../../schemas.ts';
import type { TrainingSessionRow } from '../types.ts';
import { requireAsr, resolveVoiceProvider } from '../../voice/provider.ts';
import { readVoiceSettings } from '../../voice/settings.ts';
import type { VoiceMetrics } from '../../voice/metrics.ts';
import { MAX_RECORDING_BYTES, transcribe } from '../../voice/openai-compatible.ts';
import { assertVoiceQuota, recordUsage } from '../../usage.ts';

export const messageInput = z.object({ id, text: z.string().trim().min(1).max(10000) });
export const UNRECOGNIZED = '（语音，未识别）';

/** 训练会话行；`lock` 走 `FOR UPDATE`，同一会话的并发写只能串行。 */
export async function sessionById(tx: Queryable, a: Actor, sessionId: string, lock: boolean) {
  return (
    await tx.query<TrainingSessionRow>(
      `SELECT * FROM training_sessions WHERE tenant_id=$1 AND member_id=$2 AND id=$3${lock ? ' FOR UPDATE' : ''}`,
      [a.tenantId, a.memberId, sessionId],
    )
  ).rows[0];
}

export type MessageRow = {
  id: string;
  text: string;
  created_at: Date | string;
  speaker?: string;
  audio_asset_id?: string | null;
  transcript?: string | null;
  metrics?: VoiceMetrics | null;
};

/** Never expose storage keys; the learner-facing URL is derived from the asset id. */
export async function messagesOf(
  tx: Queryable,
  tenantId: string,
  sessionId: string,
  client: 'learn' | 'admin' = 'learn',
) {
  const rows = (
    await tx.query<MessageRow>(
      'SELECT id,text,created_at,speaker,audio_asset_id,transcript,metrics FROM training_messages WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at,id',
      [tenantId, sessionId],
    )
  ).rows;
  return rows.map((row) => ({
    id: row.id,
    text: row.text,
    created_at: row.created_at,
    speaker: row.speaker ?? 'learner',
    audioAssetId: row.audio_asset_id ?? null,
    audioUrl: row.audio_asset_id ? `/api/${client}/audio/${row.audio_asset_id}` : null,
    transcript: row.transcript ?? null,
    metrics: row.metrics ?? null,
  }));
}

export type UploadedFile = { bytes: Buffer; mime: string; ext: string };

/** Collects the single audio part and its form fields from a multipart request. */
export async function readUtterance(
  req: FastifyRequest,
): Promise<{ file: UploadedFile; clientMessageId: string; durationMs: number | null }> {
  let file: UploadedFile | undefined;
  const fields: Record<string, string> = {};
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      if (file) {
        await part.toBuffer().catch(() => {});
        throw bad('每次只能上传一条录音');
      }
      const bytes = await part.toBuffer();
      if (bytes.length > MAX_RECORDING_BYTES) throw bad('录音超过 8 MB，请缩短后重录');
      let type;
      try {
        type = mediaType(part.filename || 'recording.webm', bytes);
      } catch {
        throw bad('录音格式不支持，请使用浏览器录音功能重新录制');
      }
      if (!type.mime.startsWith('audio/') && !type.mime.includes('webm')) throw bad('上传内容不是音频文件');
      file = { bytes, mime: type.mime, ext: type.ext };
    } else {
      fields[part.fieldname] = String(part.value ?? '');
    }
  }
  if (!file) throw bad('请选择录音文件');
  const clientMessageId = id.safeParse(fields.clientMessageId);
  if (!clientMessageId.success) throw bad('缺少有效的 clientMessageId');
  const duration = fields.durationMs ? Number(fields.durationMs) : NaN;
  return {
    file,
    clientMessageId: clientMessageId.data,
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
  };
}

/** One ASR pass. Errors are surfaced to the route so the caller can keep the audio and offer a retry. */
export async function recognize(
  db: Queryable,
  config: Config,
  a: Actor,
  input: { bytes: Buffer; mime: string; ext: string; durationMs: number | null },
) {
  const provider = await resolveVoiceProvider(db, config, a.tenantId);
  const asr = requireAsr(provider);
  // 配额在任何外部调用之前拦截，避免额度用完后仍产生费用。
  const voice = await readVoiceSettings(db, a.tenantId);
  await assertVoiceQuota(db, a.tenantId, voice.monthlyMinutes);
  const started = Date.now();
  const transcript = await transcribe(config, asr, input, input.durationMs ?? undefined);
  const latencyMs = Date.now() - started;
  await recordUsage(db, {
    tenantId: a.tenantId,
    category: 'asr',
    provider: asr.adapter,
    model: asr.model,
    audioMs: input.durationMs ?? transcript.durationMs,
  });
  return { transcript, latencyMs, adapter: asr.adapter, model: asr.model };
}

/** 模型回复里的 JSON 片段。返回 unknown：形状只由提示词约束，调用点必须逐键收窄。 */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
