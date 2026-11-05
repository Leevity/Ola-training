import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireTenant } from '../auth.ts';
import { requireAdmin } from '../auth.ts';
import { bad, conflict, missing, HttpError } from '../errors.ts';
import { id } from '../schemas.ts';
import { listOf, recordOf } from '../json-value.ts';
import { mutate, pageQuery, statusFilter } from '../store.ts';
import type { Database, Queryable } from '../db.ts';
import type { Actor } from '../auth.ts';
import type { Config } from '../config.ts';
import { accessible, recordCourse, updateAssignments } from './course-access.ts';
import type { TrainingSessionRow } from './types.ts';
import { mediaType } from '../course-assets.ts';
import { openBlobStore, audioKey } from '../storage.ts';
import { recordUsage, assertVoiceQuota } from '../usage.ts';
import { callModel, loadProvider } from '../ai-provider.ts';
import { resolveVoiceProvider, requireAsr, requireTts } from '../voice/provider.ts';
import {
  MAX_RECORDING_BYTES,
  MAX_RECORDING_MS_TOLERANCE,
  synthesize,
  transcribe,
  type Transcript,
} from '../voice/openai-compatible.ts';
import { readVoiceSettings } from '../voice/settings.ts';
import {
  DEFAULT_WEIGHTS,
  computeMetrics,
  fluencyScore,
  totalScore,
  type VoiceMetrics,
} from '../voice/metrics.ts';
import { storeTtsAsset } from '../voice/index.ts';

const messageInput = z.object({ id, text: z.string().trim().min(1).max(10000) });
const UNRECOGNIZED = '（语音，未识别）';

const pathId = (req: { params: unknown }) => id.parse((req.params as { id: string }).id);

async function sessionById(tx: Queryable, a: Actor, sessionId: string, lock: boolean) {
  return (
    await tx.query<TrainingSessionRow>(
      `SELECT * FROM training_sessions WHERE tenant_id=$1 AND member_id=$2 AND id=$3${lock ? ' FOR UPDATE' : ''}`,
      [a.tenantId, a.memberId, sessionId],
    )
  ).rows[0];
}

type MessageRow = {
  id: string;
  text: string;
  created_at: Date | string;
  speaker?: string;
  audio_asset_id?: string | null;
  transcript?: string | null;
  metrics?: VoiceMetrics | null;
};

/** Never expose storage keys; the learner-facing URL is derived from the asset id. */
async function messagesOf(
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

type UploadedFile = { bytes: Buffer; mime: string; ext: string };

/** Collects the single audio part and its form fields from a multipart request. */
async function readUtterance(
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
async function recognize(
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
function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function registerTrainingRoutes(app: FastifyInstance, db: Database, config: Config) {
  const storage = () => openBlobStore(config);

  app.post('/api/learn/training', async (req) => {
    const a = req.actor!;
    const input = z.object({ courseId: id, version: z.number().int().positive() }).parse(req.body);
    const course = await accessible(db, a, input.courseId, input.version);
    if (course.kind !== 'train') throw bad('此课程不是训练');
    const sessionId = randomUUID();
    const voice = await readVoiceSettings(db, a.tenantId);
    await db.query(
      'INSERT INTO training_sessions(id,tenant_id,member_id,course_id,course_version,mode) VALUES($1,$2,$3,$4,$5,$6)',
      [sessionId, a.tenantId, a.memberId, input.courseId, input.version, voice.enabled ? 'voice' : 'text'],
    );
    return { id: sessionId, status: 'active', mode: course.trainingMode, voiceEnabled: voice.enabled };
  });

  app.post('/api/learn/training/:id/messages', async (req) => {
    const a = req.actor!;
    const input = messageInput.parse(req.body);
    const sessionId = pathId(req);
    return db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      await recordCourse(tx, a, session);
      if (session.status !== 'active') throw conflict('训练已结束');
      const prior = (
        await tx.query<{ text: string }>(
          'SELECT text FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
          [a.tenantId, session.id, input.id],
        )
      ).rows[0];
      if (prior && prior.text !== input.text) throw conflict('消息ID重复');
      await tx.query(
        'INSERT INTO training_messages(tenant_id,session_id,id,text,speaker) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [a.tenantId, session.id, input.id, input.text, 'learner'],
      );
      return { ok: true, aiReply: null };
    });
  });

  /**
   * Push-to-talk round trip, step 1: store the recording and transcribe it.
   * The recording is persisted before the ASR call so a failed recognition can
   * be retried without re-recording.
   */
  app.post(
    '/api/learn/training/:id/utterances',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const a = req.actor!;
      const sessionId = pathId(req);
      const upload = await readUtterance(req);
      if (upload.durationMs !== null && upload.durationMs > MAX_RECORDING_MS_TOLERANCE)
        throw bad('单条录音不能超过 60 秒，请重录');
      const digest = createHash('sha256').update(upload.file.bytes).digest('hex');

      const prepared = await db.transaction(async (tx) => {
        const session = await sessionById(tx, a, sessionId, true);
        if (!session) throw missing();
        await recordCourse(tx, a, session);
        const settings = await readVoiceSettings(tx, a.tenantId);
        if (!settings.enabled)
          throw new HttpError(409, 'VOICE_DISABLED', '企业已关闭语音对练，请使用键盘输入');
        if (session.status !== 'active') throw conflict('训练已结束');
        const prior = (
          await tx.query<{ audio_asset_id: string | null }>(
            'SELECT audio_asset_id FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
            [a.tenantId, session.id, upload.clientMessageId],
          )
        ).rows[0];
        if (prior) {
          const same = prior.audio_asset_id
            ? (
                await tx.query('SELECT sha256 FROM audio_assets WHERE tenant_id=$1 AND id=$2', [
                  a.tenantId,
                  prior.audio_asset_id,
                ])
              ).rows[0]?.sha256 === digest
            : false;
          if (!same) throw conflict('消息ID重复');
          return { replay: prior.audio_asset_id!, settings };
        }
        const existing = (
          await tx.query(
            'SELECT id,storage_key FROM audio_assets WHERE tenant_id=$1 AND sha256=$2 AND kind=$3',
            [a.tenantId, digest, 'recording'],
          )
        ).rows[0];
        let assetId = existing?.id as string | undefined;
        if (!assetId) {
          const key = audioKey(a.tenantId, digest, upload.file.ext);
          await storage().put(key, upload.file.bytes, upload.file.mime);
          assetId = randomUUID();
          const expires = settings.retentionDays > 0 ? String(settings.retentionDays) : null;
          await tx.query(
            `INSERT INTO audio_assets(id,tenant_id,kind,sha256,mime,size,duration_ms,storage_key,expires_at)
             VALUES($1,$2,'recording',$3,$4,$5,$6,$7,${expires ? "now()+($8||' days')::interval" : 'NULL'})`,
            [
              assetId,
              a.tenantId,
              digest,
              upload.file.mime,
              upload.file.bytes.length,
              upload.durationMs,
              key,
              expires,
            ],
          );
        }
        await tx.query(
          'INSERT INTO training_messages(tenant_id,session_id,id,text,speaker,audio_asset_id) VALUES($1,$2,$3,$4,$5,$6)',
          [a.tenantId, session.id, upload.clientMessageId, '（语音，识别中）', 'learner', assetId],
        );
        return { assetId: assetId!, settings, replay: null as string | null };
      });

      if (prepared.replay) {
        const message = (
          await db.query<MessageRow>(
            'SELECT id,text,created_at,speaker,audio_asset_id,transcript,metrics FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
            [a.tenantId, sessionId, upload.clientMessageId],
          )
        ).rows[0];
        return {
          messageId: upload.clientMessageId,
          transcript: message?.transcript ?? null,
          transcriptConfidence: message?.metrics?.confidence ?? null,
          metrics: message?.metrics ?? null,
          audioUrl: `/api/learn/audio/${prepared.replay}`,
          durationMs: upload.durationMs,
          needsRetry: !message?.transcript,
          replayed: true,
        };
      }

      try {
        const result = await recognize(db, config, a, {
          bytes: upload.file.bytes,
          mime: upload.file.mime,
          ext: upload.file.ext,
          durationMs: upload.durationMs,
        });
        const transcript: Transcript = result.transcript;
        if (!transcript.text) {
          await db.query(
            'UPDATE training_messages SET text=$1,transcript=NULL,metrics=$2 WHERE tenant_id=$3 AND session_id=$4 AND id=$5',
            [
              UNRECOGNIZED,
              JSON.stringify({ ...computeMetrics(transcript, upload.durationMs ?? 0), confidence: null }),
              a.tenantId,
              sessionId,
              upload.clientMessageId,
            ],
          );
          return {
            messageId: upload.clientMessageId,
            transcript: null,
            transcriptConfidence: null,
            metrics: null,
            audioUrl: `/api/learn/audio/${prepared.assetId}`,
            durationMs: upload.durationMs,
            needsRetry: true,
            notice: '未识别到语音内容，请重录或改用键盘输入',
          };
        }
        const metrics = computeMetrics(transcript, upload.durationMs ?? transcript.durationMs);
        await db.query(
          'UPDATE training_messages SET text=$1,transcript=$2,metrics=$3 WHERE tenant_id=$4 AND session_id=$5 AND id=$6',
          [
            transcript.text.slice(0, 10000),
            transcript.text.slice(0, 10000),
            JSON.stringify(metrics),
            a.tenantId,
            sessionId,
            upload.clientMessageId,
          ],
        );
        return {
          messageId: upload.clientMessageId,
          transcript: transcript.text,
          transcriptConfidence: metrics.confidence,
          metrics,
          audioUrl: `/api/learn/audio/${prepared.assetId}`,
          durationMs: upload.durationMs ?? transcript.durationMs,
          needsRetry: metrics.confidence !== null && metrics.confidence < 0.3,
          notice: metrics.confidence !== null && metrics.confidence < 0.3 ? '未听清，请重录' : undefined,
          latencyMs: result.latencyMs,
        };
      } catch (error) {
        // The audio is kept and the transcript stays null: the learner can retry recognition.
        await db.query(
          'UPDATE training_messages SET text=$1,transcript=NULL,metrics=NULL WHERE tenant_id=$2 AND session_id=$3 AND id=$4',
          [UNRECOGNIZED, a.tenantId, sessionId, upload.clientMessageId],
        );
        const failure = error as HttpError;
        return {
          messageId: upload.clientMessageId,
          transcript: null,
          transcriptConfidence: null,
          metrics: null,
          audioUrl: `/api/learn/audio/${prepared.assetId}`,
          durationMs: upload.durationMs,
          needsRetry: true,
          error: {
            code: failure.code ?? 'VOICE_ASR_FAILED',
            message: failure.message ?? '语音识别失败，请重试',
          },
        };
      }
    },
  );

  /** Retry recognition for a stored recording, without uploading it again. */
  app.post('/api/learn/training/:id/utterances/:messageId/retry', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req);
    const messageId = id.parse((req.params as { messageId: string }).messageId);
    const message = await db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      await recordCourse(tx, a, session);
      if (session.status !== 'active') throw conflict('训练已结束');
      return (
        await tx.query<
          MessageRow & { storage_key: string; mime: string; size: number; duration_ms: number | null }
        >(
          `SELECT m.*,a.storage_key,a.mime,a.size,a.duration_ms FROM training_messages m JOIN audio_assets a ON a.tenant_id=m.tenant_id AND a.id=m.audio_asset_id
           WHERE m.tenant_id=$1 AND m.session_id=$2 AND m.id=$3`,
          [a.tenantId, session.id, messageId],
        )
      ).rows[0];
    });
    if (!message) throw missing();
    const stored = await storage().get(message.storage_key);
    const ext = message.storage_key.split('.').pop() || 'webm';
    try {
      const result = await recognize(db, config, a, {
        bytes: stored.bytes,
        mime: message.mime,
        ext,
        durationMs: message.duration_ms,
      });
      if (!result.transcript.text) {
        await db.query(
          'UPDATE training_messages SET text=$1,transcript=NULL,metrics=NULL WHERE tenant_id=$2 AND session_id=$3 AND id=$4',
          [UNRECOGNIZED, a.tenantId, sessionId, messageId],
        );
        return {
          transcript: null,
          transcriptConfidence: null,
          metrics: null,
          needsRetry: true,
          notice: '未识别到语音内容，请重录',
        };
      }
      const metrics = computeMetrics(result.transcript, message.duration_ms ?? result.transcript.durationMs);
      await db.query(
        'UPDATE training_messages SET text=$1,transcript=$2,metrics=$3 WHERE tenant_id=$4 AND session_id=$5 AND id=$6',
        [
          result.transcript.text.slice(0, 10000),
          result.transcript.text.slice(0, 10000),
          JSON.stringify(metrics),
          a.tenantId,
          sessionId,
          messageId,
        ],
      );
      return {
        transcript: result.transcript.text,
        transcriptConfidence: metrics.confidence,
        metrics,
        needsRetry: metrics.confidence !== null && metrics.confidence < 0.3,
        notice: metrics.confidence !== null && metrics.confidence < 0.3 ? '未听清，请重录' : undefined,
      };
    } catch (error) {
      const failure = error as HttpError;
      return {
        transcript: null,
        transcriptConfidence: null,
        metrics: null,
        needsRetry: true,
        error: {
          code: failure.code ?? 'VOICE_ASR_FAILED',
          message: failure.message ?? '语音识别失败，请重试',
        },
      };
    }
  });

  /** Step 2: AI customer reply plus synthesized audio. Idempotent per learner message. */
  app.post('/api/learn/training/:id/replies', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req);
    const input = z.object({ messageId: id }).parse(req.body);
    const prepared = await db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      const course = await recordCourse(tx, a, session);
      if (session.status !== 'active') throw conflict('训练已结束');
      const replyId = `reply-${input.messageId}`;
      const prior = (
        await tx.query<MessageRow>(
          'SELECT id,text,audio_asset_id,transcript,metrics FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
          [a.tenantId, session.id, replyId],
        )
      ).rows[0];
      if (prior)
        return {
          replay: {
            id: prior.id,
            text: prior.text,
            audioUrl: prior.audio_asset_id ? `/api/learn/audio/${prior.audio_asset_id}` : null,
          },
        };
      const learner = (
        await tx.query<MessageRow>(
          'SELECT id,text,transcript,metrics FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
          [a.tenantId, session.id, input.messageId],
        )
      ).rows[0];
      if (!learner) throw missing();
      if (!learner.transcript) throw conflict('这条消息还没有可用的转写，请先重试识别或改用键盘输入确认文本');
      const confidence = learner.metrics?.confidence ?? null;
      if (confidence !== null && confidence < 0.3) throw conflict('未听清，请重录后再发送');
      const history = (
        await tx.query<MessageRow>(
          'SELECT id,text,speaker,transcript FROM training_messages WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at,id',
          [a.tenantId, session.id],
        )
      ).rows;
      const transcript = learner.transcript;
      return { replay: null, replyId, course, transcript, history, session };
    });
    if (prepared.replay) return { reply: prepared.replay };

    const { replyId, course, transcript, history } = prepared;
    const system = [
      '你是企业培训中的客户角色扮演对象，请用中文回答。',
      `你的角色：${course.role || '客户'}`,
      `训练目标：${course.objective || '完成一次真实业务沟通'}`,
      `评价标准：${course.rubric || '需求确认、表达清晰、方案匹配'}`,
      '要求：以客户身份回应学员上一句话，60-160 字，可以提出一个自然的追问；不要评价学员，不要出戏，不要输出任何标题或 Markdown。',
    ].join('\n');
    const conversation = history
      .map((m) => `${m.speaker === 'ai' ? '客户' : '学员'}：${m.transcript || m.text}`)
      .join('\n');
    const provider = await loadProvider(db, config, a.tenantId);
    const text = await callModel(
      config,
      provider,
      system,
      `对话记录：\n${conversation}\n\n学员刚才说：${transcript}\n请以客户身份回复。`,
      { maxOutputTokens: 512 },
    );
    await recordUsage(db, {
      tenantId: a.tenantId,
      category: 'llm',
      provider: 'openai-compatible',
      model: provider.model,
      characters: text.length + transcript.length,
    });

    let audioUrl: string | null = null;
    let audioAssetId: string | null = null;
    const voiceProvider = await resolveVoiceProvider(db, config, a.tenantId);
    // 额度用完时语音回复降级为纯文字，回复本身照常保存。
    let quotaLeft = true;
    if (voiceProvider.tts) {
      try {
        await assertVoiceQuota(db, a.tenantId, (await readVoiceSettings(db, a.tenantId)).monthlyMinutes);
      } catch {
        quotaLeft = false;
      }
    }
    if (voiceProvider.tts && quotaLeft) {
      try {
        const tts = requireTts(voiceProvider);
        const audio = await synthesize(config, tts, text);
        await db.transaction(async (tx) => {
          const own = await sessionById(tx, a, sessionId, true);
          if (!own) throw missing();
          const stored = await storeTtsAsset(tx, config, {
            tenantId: a.tenantId,
            bytes: audio.bytes,
            mime: audio.mime,
            ext: audio.ext,
            expiresInDays: 30,
          });
          audioAssetId = stored.id;
          audioUrl = `/api/learn/audio/${stored.id}`;
          await tx.query(
            'INSERT INTO training_messages(tenant_id,session_id,id,text,speaker,audio_asset_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
            [a.tenantId, own.id, replyId, text.slice(0, 10000), 'ai', stored.id],
          );
          await recordUsage(tx, {
            tenantId: a.tenantId,
            category: 'tts',
            provider: tts.adapter,
            model: tts.model,
            characters: text.length,
          });
        });
      } catch {
        // TTS 失败不影响文字回复；前端回落到浏览器朗读。
      }
    }
    if (!audioAssetId) {
      await db.query(
        'INSERT INTO training_messages(tenant_id,session_id,id,text,speaker) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [a.tenantId, sessionId, replyId, text.slice(0, 10000), 'ai'],
      );
    }
    return {
      reply: { id: replyId, text, audioAssetId, audioUrl },
      notice: quotaLeft ? undefined : '本月语音额度已用完，本次回复仅提供文字，请联系企业管理员',
    };
  });

  app.post('/api/learn/training/:id/score', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req);
    const prepared = await db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      const course = await recordCourse(tx, a, session);
      if (session.status === 'completed' || session.status === 'failed')
        throw conflict('训练已完成评价，不能再生成初评');
      const messages = (
        await tx.query<MessageRow>(
          "SELECT id,text,transcript,metrics FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND speaker='learner' ORDER BY created_at,id",
          [a.tenantId, session.id],
        )
      ).rows;
      const settings = await readVoiceSettings(tx, a.tenantId);
      return { session, course, messages, settings };
    });
    const { course, messages, settings } = prepared;
    const recognized = messages.filter((m) => m.transcript);
    const skipped = messages.length - recognized.length;
    if (!recognized.length) throw conflict('暂无可评分的表达内容');

    const metrics = recognized.map(
      (m) =>
        m.metrics ?? computeMetrics({ text: m.transcript ?? '', words: [], segments: [], durationMs: 0 }, 0),
    );
    const fluency = metrics.length ? metrics.reduce((s, m) => s + fluencyScore(m), 0) / metrics.length : 0;
    const confidences = metrics.map((m) => m.confidence).filter((v): v is number => v !== null);
    const pronunciation = confidences.length
      ? Math.round((confidences.reduce((s, v) => s + v, 0) / confidences.length) * 100)
      : null;

    const provider = await loadProvider(db, config, a.tenantId);
    const rubricPrompt = [
      '你是企业培训的评分教师。请按评价标准为学员的表达打分。',
      `角色：${course.role || '客户'}`,
      `训练目标：${course.objective || ''}`,
      `评价标准：${course.rubric || ''}`,
      '只输出 JSON，不要任何解释或 Markdown：',
      '{"score":0-100整数,"breakdown":[{"item":"标准条目","score":0-100整数,"comment":"不超过40字"}],"summary":"不超过80字的总体建议","keyPoints":[{"point":"关键点","hit":true或false}]}',
    ].join('\n');
    const transcriptText = recognized.map((m, i) => `第${i + 1}轮：${m.transcript}`).join('\n');
    const reply = await callModel(config, provider, rubricPrompt, `学员表达：\n${transcriptText}`, {
      maxOutputTokens: 1200,
    });
    await recordUsage(db, {
      tenantId: a.tenantId,
      category: 'llm',
      provider: 'openai-compatible',
      model: provider.model,
      characters: reply.length + transcriptText.length,
    });
    const parsed = recordOf(extractJson(reply));
    const content = Number.isFinite(Number(parsed.score))
      ? Math.max(0, Math.min(100, Math.round(Number(parsed.score))))
      : null;
    if (content === null)
      throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型未返回可解析的评分结果，请重试');
    const weights = settings.weights ?? DEFAULT_WEIGHTS;
    const total = totalScore(content, pronunciation, fluency, weights);
    const autoScore = {
      content: {
        score: content,
        breakdown: listOf(parsed.breakdown)
          .slice(0, 20)
          .map((raw) => {
            const entry = recordOf(raw);
            return {
              item: String(entry.item ?? '').slice(0, 80),
              score: Number.isFinite(Number(entry.score)) ? Math.round(Number(entry.score)) : 0,
              comment: String(entry.comment ?? '').slice(0, 80),
            };
          }),
        keyPoints: listOf(parsed.keyPoints)
          .slice(0, 20)
          .map((raw) => {
            const entry = recordOf(raw);
            return { point: String(entry.point ?? '').slice(0, 80), hit: entry.hit === true };
          }),
      },
      pronunciation,
      fluency: Math.round(fluency),
      total,
      weights,
      summary: String(parsed.summary ?? '').slice(0, 400),
      skippedMessages: skipped,
      scoredAt: new Date().toISOString(),
      autoPass: settings.autoPassScore !== null ? total >= settings.autoPassScore : null,
    };
    await db.query('UPDATE training_sessions SET auto_score=$1 WHERE tenant_id=$2 AND id=$3', [
      JSON.stringify(autoScore),
      a.tenantId,
      sessionId,
    ]);
    return { autoScore };
  });

  app.post('/api/learn/training/:id/recordings/purge', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req);
    const assets = await db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      await recordCourse(tx, a, session);
      const rows = (
        await tx.query<{ id: string; storage_key: string }>(
          `SELECT DISTINCT v.id,v.storage_key FROM audio_assets v JOIN training_messages m ON m.tenant_id=v.tenant_id AND m.audio_asset_id=v.id
           WHERE m.tenant_id=$1 AND m.session_id=$2 AND v.kind='recording'`,
          [a.tenantId, session.id],
        )
      ).rows;
      for (const asset of rows) {
        await tx.query(
          'UPDATE training_messages SET audio_asset_id=NULL WHERE tenant_id=$1 AND session_id=$2 AND audio_asset_id=$3',
          [a.tenantId, session.id, asset.id],
        );
        await tx.query('DELETE FROM audio_assets WHERE tenant_id=$1 AND id=$2', [a.tenantId, asset.id]);
      }
      if (rows.length)
        await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
          randomUUID(),
          a.tenantId,
          a.accountId,
          '学员删除录音',
          `${rows.length} 条 · ${session.id.slice(0, 8)}`,
        ]);
      return rows;
    });
    for (const asset of assets)
      await storage()
        .delete(asset.storage_key)
        .catch(() => {});
    return { deleted: assets.length, transcriptKept: true };
  });

  app.post('/api/learn/training/:id/finish', async (req) => {
    const a = req.actor!;
    const input = z.object({ draft: messageInput.optional() }).parse(req.body ?? {});
    const sessionId = pathId(req);
    return db.transaction(async (tx) => {
      const session = await sessionById(tx, a, sessionId, true);
      if (!session) throw missing();
      await recordCourse(tx, a, session);
      if (input.draft) {
        const prior = (
          await tx.query<{ text: string }>(
            'SELECT text FROM training_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
            [a.tenantId, session.id, input.draft.id],
          )
        ).rows[0];
        if (prior && prior.text !== input.draft.text) throw conflict('消息ID重复，不能替换已保存表达');
        if (!prior) {
          if (session.status !== 'active') throw conflict('训练已结束，不能新增表达');
          await tx.query(
            'INSERT INTO training_messages(tenant_id,session_id,id,text,speaker) VALUES($1,$2,$3,$4,$5)',
            [a.tenantId, session.id, input.draft.id, input.draft.text, 'learner'],
          );
        }
      }
      if (session.status !== 'active') return { status: session.status };
      await tx.query("UPDATE training_sessions SET status='pending_review' WHERE tenant_id=$1 AND id=$2", [
        a.tenantId,
        session.id,
      ]);
      return { status: 'pending_review' };
    });
  });

  // 历史页按页读取训练记录：工作台只带最近若干条，其余在这里翻页。
  app.get('/api/learn/training', async (req) => {
    const a = req.actor!;
    const q = pageQuery.extend({ status: z.string().trim().max(120).optional() }).parse(req.query);
    // 逗号分隔可列出多个状态；整体带前导 `-` 表示排除（H5「已提交」= 除进行中以外）。
    const filter = statusFilter(q.status);
    const params: unknown[] = [a.tenantId, a.memberId, filter.statuses];
    const where = `s.tenant_id=$1 AND s.member_id=$2 AND ($3::text[] IS NULL OR ${filter.excluded ? 'NOT ' : ''}(s.status=ANY($3::text[])))`;
    const total = (
      await db.query(`SELECT count(*)::int AS count FROM training_sessions s WHERE ${where}`, params)
    ).rows[0].count;
    const items = (
      await db.query(
        `SELECT s.id,s.course_id AS "courseId",s.course_version AS version,s.status,s.score,s.evaluation,s.created_at AS "createdAt",v.content->>'title' AS title FROM training_sessions s JOIN course_versions v ON v.tenant_id=s.tenant_id AND v.course_id=s.course_id AND v.version=s.course_version WHERE ${where} ORDER BY s.created_at DESC,s.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.limit, q.offset],
      )
    ).rows;
    return { items, total, limit: q.limit, offset: q.offset };
  });

  app.get('/api/learn/training/:id', async (req) => {
    const a = req.actor!;
    const session = await sessionById(db, a, pathId(req), false);
    if (!session) throw missing();
    const course = await recordCourse(db, a, session);
    const voice = await readVoiceSettings(db, a.tenantId);
    return {
      session,
      voice: {
        enabled: voice.enabled,
        retentionDays: voice.retentionDays,
        autoPassScore: voice.autoPassScore,
      },
      course: {
        id: course.id,
        title: course.title,
        version: session.course_version,
        role: course.role,
        objective: course.objective,
        rubric: course.rubric,
        trainingMode: course.trainingMode,
      },
      messages: await messagesOf(db, a.tenantId, session.id),
    };
  });

  app.post('/api/tenants/:tenantId/training/:id/review', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = z
      .object({
        score: z.number().int().min(0).max(100),
        feedback: z.string().trim().min(1).max(10000),
        passed: z.boolean(),
        scoreAdjustment: z.number().int().min(-100).max(100).optional(),
        confirmedAutoScore: z.boolean().optional(),
      })
      .parse(req.body);
    const sessionId = pathId(req);
    return mutate(db, a, req.headers['if-match'], '评价训练', sessionId, async (tx) => {
      const session = (
        await tx.query<TrainingSessionRow>(
          'SELECT * FROM training_sessions WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [a.tenantId, sessionId],
        )
      ).rows[0];
      if (!session) throw missing();
      if (session.status !== 'pending_review') throw conflict('训练不在待评价状态');
      await tx.query(
        'UPDATE training_sessions SET status=$1,score=$2,evaluation=$3 WHERE tenant_id=$4 AND id=$5',
        [
          input.passed ? 'completed' : 'failed',
          input.score,
          JSON.stringify({ ...input, reviewer: a.memberId }),
          a.tenantId,
          session.id,
        ],
      );
      await updateAssignments(tx, { ...a, memberId: session.member_id });
      return { ok: true };
    });
  });

  app.get('/api/tenants/:tenantId/training', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const query = z
      .object({
        offset: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        status: z.enum(['active', 'pending_review', 'graded', 'completed', 'failed']).optional(),
      })
      .parse(req.query);
    return {
      items: (
        await db.query(
          `SELECT r.*,m.name AS member_name,v.content->>'title' AS course_title FROM training_sessions r JOIN members m ON m.tenant_id=r.tenant_id AND m.id=r.member_id LEFT JOIN course_versions v ON v.tenant_id=r.tenant_id AND v.course_id=r.course_id AND v.version=r.course_version WHERE r.tenant_id=$1 AND ($2::text IS NULL OR r.status=$2) ORDER BY r.created_at DESC,r.id LIMIT $3 OFFSET $4`,
          [a.tenantId, query.status || null, query.limit, query.offset],
        )
      ).rows,
    };
  });

  app.get('/api/tenants/:tenantId/training/:id', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const sessionId = pathId(req);
    const record = (
      await db.query(
        `SELECT r.*,v.content AS course_content,m.name AS member_name FROM training_sessions r LEFT JOIN course_versions v ON v.tenant_id=r.tenant_id AND v.course_id=r.course_id AND v.version=r.course_version JOIN members m ON m.tenant_id=r.tenant_id AND m.id=r.member_id WHERE r.tenant_id=$1 AND r.id=$2`,
        [a.tenantId, sessionId],
      )
    ).rows[0];
    if (!record) throw missing();
    return { record, messages: await messagesOf(db, a.tenantId, record.id, 'admin') };
  });
}
