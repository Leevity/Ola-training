import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.ts';
import type { Database } from '../../db.ts';
import { bad, conflict, missing } from '../../errors.ts';
import { id, pathId } from '../../schemas.ts';
import { openBlobStore } from '../../storage.ts';
import { pageQuery, statusFilter } from '../../store.ts';
import { readVoiceSettings } from '../../voice/settings.ts';
import { accessible, recordCourse } from '../course-access.ts';
import { messageInput, messagesOf, sessionById } from './shared.ts';

/**
 * 学员侧的训练会话：开工、键盘输入的表达、删除录音、收工与历史翻页。
 * 语音回合在 `voice.ts`，AI 回复与初评在 `replies.ts`，管理端评价在 `review.ts`。
 */
export async function registerTrainingSessions(app: FastifyInstance, db: Database, config: Config) {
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
    const sessionId = pathId(req.params);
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

  app.post('/api/learn/training/:id/recordings/purge', async (req) => {
    const a = req.actor!;
    const sessionId = pathId(req.params);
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
    // 对象存储的删除放在事务外：库里的引用已经清掉，存储失败不能让学员以为录音还在。
    for (const asset of assets)
      await storage()
        .delete(asset.storage_key)
        .catch(() => {});
    return { deleted: assets.length, transcriptKept: true };
  });

  app.post('/api/learn/training/:id/finish', async (req) => {
    const a = req.actor!;
    const input = z.object({ draft: messageInput.optional() }).parse(req.body ?? {});
    const sessionId = pathId(req.params);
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
    const session = await sessionById(db, a, pathId(req.params), false);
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
}
