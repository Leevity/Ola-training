import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireTenant } from '../../auth.ts';
import type { Database } from '../../db.ts';
import { conflict, missing } from '../../errors.ts';
import { pathId } from '../../schemas.ts';
import { mutate } from '../../store.ts';
import type { TrainingSessionRow } from '../types.ts';
import { updateAssignments } from '../course-access.ts';
import { messagesOf } from './shared.ts';

/**
 * 管理端的训练评价台：人工复核、待评价列表与单条详情。
 * 这些路由走 `requireTenant` + `requireAdmin`，与学员侧的 `req.actor!` 是两条不同的入口。
 */
export async function registerTrainingReview(app: FastifyInstance, db: Database) {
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
    const sessionId = pathId(req.params);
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
      // 完成度按被评价的那名学员结算，不是按点「提交评价」的管理员。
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
    const sessionId = pathId(req.params);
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
