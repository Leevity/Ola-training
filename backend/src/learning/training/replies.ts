import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.ts';
import type { Database } from '../../db.ts';
import { conflict, HttpError, missing } from '../../errors.ts';
import { listOf, recordOf } from '../../json-value.ts';
import { id, pathId } from '../../schemas.ts';
import { callModel, loadProvider } from '../../ai-provider.ts';
import { requireTts, resolveVoiceProvider } from '../../voice/provider.ts';
import { readVoiceSettings } from '../../voice/settings.ts';
import { synthesize } from '../../voice/openai-compatible.ts';
import { DEFAULT_WEIGHTS, computeMetrics, fluencyScore, totalScore } from '../../voice/metrics.ts';
import { storeTtsAsset } from '../../voice/index.ts';
import { assertVoiceQuota, recordUsage } from '../../usage.ts';
import { recordCourse } from '../course-access.ts';
import { MessageRow, extractJson, sessionById } from './shared.ts';

/**
 * 训练回合的后半段：AI 客户回复（含合成语音）与按评价标准生成的初评。
 * 两条路由都是「先在事务里判定幂等，再调外部模型」，费用只在真正调用后记账。
 */
export async function registerTrainingReplies(app: FastifyInstance, db: Database, config: Config) {
  /** Step 2: AI customer reply plus synthesized audio. Idempotent per learner message. */
  app.post('/api/learn/training/:id/replies', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req.params);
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
    const provider = await loadProvider(db, config, a.tenantId, 'training_chat');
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
    const sessionId = pathId(req.params);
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

    const provider = await loadProvider(db, config, a.tenantId, 'evaluation');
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
}
