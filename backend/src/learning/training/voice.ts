import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../../config.ts';
import type { Database } from '../../db.ts';
import { bad, conflict, HttpError, missing } from '../../errors.ts';
import { pathId } from '../../schemas.ts';
import { audioKey, openBlobStore } from '../../storage.ts';
import { MAX_RECORDING_MS_TOLERANCE, type Transcript } from '../../voice/openai-compatible.ts';
import { computeMetrics } from '../../voice/metrics.ts';
import { readVoiceSettings } from '../../voice/settings.ts';
import { recordCourse } from '../course-access.ts';
import { MessageRow, UNRECOGNIZED, readUtterance, recognize, sessionById } from './shared.ts';

/**
 * 按住说话的语音回合：第 1 步存录音并转写，识别失败时保留音频、允许原地重试。
 * 回复与合成音频在 `replies.ts`，两者共用同一条 `training_messages` 表。
 */
export async function registerTrainingVoice(app: FastifyInstance, db: Database, config: Config) {
  const storage = () => openBlobStore(config);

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
      const sessionId = pathId(req.params);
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
    const sessionId = pathId(req.params);
    const messageId = pathId(req.params, 'messageId');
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
}
