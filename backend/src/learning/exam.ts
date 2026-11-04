import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../auth.ts';
import { requireAdmin, requireTenant } from '../auth.ts';
import { bad, conflict, HttpError, missing } from '../errors.ts';
import { id } from '../schemas.ts';
import { iso, mutate, pageQuery, statusFilter } from '../store.ts';
import type { Database, Queryable } from '../db.ts';
import { accessible, recordCourse, updateAssignments } from './course-access.ts';
import type { CourseContent, ExamAttemptRow, ExamPaper, PublicPaper } from './types.ts';

const answerSchema = z.record(z.string().max(128), z.array(z.string().max(10000)).max(12));

const publicPaper = (paper: ExamPaper): PublicPaper => ({
  ...paper,
  questions: paper.questions.map(({ answers: _answers, explanation: _explanation, ...q }) => q),
});

const publicAttempt = (r: ExamAttemptRow) => ({
  serverNow: new Date().toISOString(),
  id: r.id,
  answersRevision: r.answers_revision,
  courseId: r.course_id,
  version: r.course_version,
  status: r.status,
  score: r.score,
  passed: r.passed,
  answers: r.answers,
  startedAt: iso(r.started_at),
  expiresAt: iso(r.expires_at),
  paper: publicPaper(r.paper),
});

function validateAnswers(paper: ExamPaper, answers: Record<string, string[]>) {
  for (const [questionId, selected] of Object.entries(answers)) {
    const q = paper.questions.find((question) => question.id === questionId);
    if (!q) throw bad('答案包含试卷外题目');
    if (new Set(selected).size !== selected.length) throw bad('答案不能重复');
    if (['single', 'boolean', 'fill', 'text'].includes(q.type) && selected.length > 1)
      throw bad('题目只接受一个答案');
    if (
      ['single', 'multiple', 'boolean'].includes(q.type) &&
      selected.some((v) => !q.options.some((o) => o.id === v))
    )
      throw bad('答案选项不合法');
  }
}

function answerConflict() {
  return new HttpError(409, 'ANSWER_CONFLICT', '答卷已在其他页面或设备更新，请先加载服务端答卷再继续。');
}

function sameAnswers(a: Record<string, string[]>, b: Record<string, string[]>) {
  const keys = Object.keys(a).sort();
  return (
    JSON.stringify(keys) === JSON.stringify(Object.keys(b).sort()) &&
    keys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
  );
}

const attemptById = async (tx: Queryable, a: Actor, attemptId: string, lock: boolean) =>
  (
    await tx.query<ExamAttemptRow>(
      `SELECT * FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND id=$3${lock ? ' FOR UPDATE' : ''}`,
      [a.tenantId, a.memberId, attemptId],
    )
  ).rows[0];

/** Reads the request path parameter without repeating the cast in every handler. */
const pathId = (req: { params: unknown }) => id.parse((req.params as { id: string }).id);

export async function registerExamRoutes(app: FastifyInstance, db: Database) {
  app.post('/api/learn/exams/:id/attempts', async (req) => {
    const a = req.actor!;
    const courseId = pathId(req);
    const { version } = z.object({ version: z.number().int().positive() }).parse(req.body);
    return db.transaction(async (tx) => {
      await tx.query('SELECT id FROM members WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
        a.tenantId,
        a.memberId,
      ]);
      const course: CourseContent = await accessible(tx, a, courseId, version);
      if (course.kind !== 'exam') throw bad('此课程不是考试');
      const active = (
        await tx.query<ExamAttemptRow>(
          "SELECT * FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4 AND status='active'",
          [a.tenantId, a.memberId, courseId, version],
        )
      ).rows[0];
      if (active) return publicAttempt(active);
      const count = (
        await tx.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4',
          [a.tenantId, a.memberId, courseId, version],
        )
      ).rows[0].count;
      if (count >= (course.examAttempts ?? 0)) throw conflict('考试次数已用完');
      const questions = course.questions || [];
      if (!questions.length || questions.reduce((n, q) => n + q.points, 0) !== 100)
        throw bad('该版本试题尚未配置完成，总分须为100');
      const attemptId = randomUUID();
      const expires = new Date(Date.now() + (course.examMinutes ?? 0) * 60000);
      const paper: ExamPaper = { questions, passScore: course.examPass ?? 0 };
      const row = (
        await tx.query<ExamAttemptRow>(
          'INSERT INTO exam_attempts(id,tenant_id,member_id,course_id,course_version,paper,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',
          [attemptId, a.tenantId, a.memberId, courseId, version, JSON.stringify(paper), expires],
        )
      ).rows[0];
      return publicAttempt(row);
    });
  });

  app.put('/api/learn/attempts/:id/answers', async (req) => {
    const a = req.actor!;
    const input = z
      .object({ answers: answerSchema, revision: z.number().int().min(0).optional() })
      .parse(req.body);
    const answers = input.answers;
    const attemptId = pathId(req);
    return db.transaction(async (tx) => {
      const r = await attemptById(tx, a, attemptId, true);
      if (!r) throw missing();
      await recordCourse(tx, a, r);
      if (r.status !== 'active' || new Date(r.expires_at).getTime() < Date.now())
        throw conflict('考试已结束，不能继续作答');
      validateAnswers(r.paper, answers);
      if (input.revision === undefined) throw answerConflict();
      const same = sameAnswers(r.answers, answers);
      if (input.revision !== r.answers_revision && !same) throw answerConflict();
      if (same) return { ok: true, revision: r.answers_revision };
      const saved = (
        await tx.query<{ answers_revision: number }>(
          'UPDATE exam_attempts SET answers=$1,answers_revision=answers_revision+1 WHERE tenant_id=$2 AND id=$3 RETURNING answers_revision',
          [JSON.stringify(answers), a.tenantId, r.id],
        )
      ).rows[0];
      return { ok: true, revision: saved.answers_revision };
    });
  });

  app.post('/api/learn/attempts/:id/submit', async (req) => {
    const a = req.actor!;
    const input = z
      .object({ answers: answerSchema.optional(), revision: z.number().int().min(0).optional() })
      .parse(req.body || {});
    const attemptId = pathId(req);
    return db.transaction(async (tx) => {
      const r = await attemptById(tx, a, attemptId, true);
      if (!r) throw missing();
      await recordCourse(tx, a, r);
      if (r.status !== 'active') return publicAttempt(r);
      const acceptInput = new Date(r.expires_at).getTime() >= Date.now() && input.answers;
      if (acceptInput && (input.revision === undefined || input.revision !== r.answers_revision))
        throw answerConflict();
      const answers = acceptInput ? input.answers! : r.answers;
      validateAnswers(r.paper, answers);
      let score = 0;
      const pending = r.paper.questions.some((q) => q.type === 'text');
      for (const q of r.paper.questions) {
        const selected = (answers[q.id] || []).map((s) => s.trim());
        if (
          q.type !== 'text' &&
          new Set(selected).size === selected.length &&
          selected.length === q.answers.length &&
          selected.every((s) => q.answers.map((v) => v.trim()).includes(s))
        )
          score += q.points;
      }
      const row = (
        await tx.query<ExamAttemptRow>(
          'UPDATE exam_attempts SET answers=$1,answers_revision=answers_revision+1,status=$2,score=$3,passed=$4,submitted_at=now() WHERE tenant_id=$5 AND id=$6 RETURNING *',
          [
            JSON.stringify(answers),
            pending ? 'pending_review' : 'graded',
            score,
            pending ? null : score >= r.paper.passScore,
            a.tenantId,
            r.id,
          ],
        )
      ).rows[0];
      await updateAssignments(tx, a);
      return publicAttempt(row);
    });
  });

  // 历史页按页读取：工作台只带最近 50 条，翻页走这里，避免整表下发。
  app.get('/api/learn/attempts', async (req) => {
    const a = req.actor!;
    const q = pageQuery.extend({ status: z.string().trim().max(120).optional() }).parse(req.query);
    // 逗号分隔可列出多个状态；整体带前导 `-` 表示排除（H5「已提交」= 除进行中以外）。
    const filter = statusFilter(q.status);
    const params: unknown[] = [a.tenantId, a.memberId, filter.statuses];
    const where = `e.tenant_id=$1 AND e.member_id=$2 AND ($3::text[] IS NULL OR ${filter.excluded ? 'NOT ' : ''}(e.status=ANY($3::text[])))`;
    const total = (
      await db.query(`SELECT count(*)::int AS count FROM exam_attempts e WHERE ${where}`, params)
    ).rows[0].count;
    const items = (
      await db.query(
        `SELECT e.id,e.course_id AS "courseId",e.course_version AS version,e.status,e.score,e.passed,e.started_at AS "startedAt",e.expires_at AS "expiresAt",v.content->>'title' AS title FROM exam_attempts e JOIN course_versions v ON v.tenant_id=e.tenant_id AND v.course_id=e.course_id AND v.version=e.course_version WHERE ${where} ORDER BY e.started_at DESC,e.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.limit, q.offset],
      )
    ).rows;
    return { items, total, limit: q.limit, offset: q.offset };
  });

  app.get('/api/learn/attempts/:id', async (req) => {
    const a = req.actor!;
    const r = await attemptById(db, a, pathId(req), false);
    if (!r) throw missing();
    await recordCourse(db, a, r);
    return publicAttempt(r);
  });

  app.post('/api/tenants/:tenantId/exam-attempts/:id/review', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const grades = z
      .record(id, z.number().int().min(0).max(100))
      .parse((req.body as { grades?: unknown } | undefined)?.grades);
    const attemptId = pathId(req);
    return mutate(db, a, req.headers['if-match'], '人工阅卷', attemptId, async (tx) => {
      const r = (
        await tx.query<ExamAttemptRow>(
          'SELECT * FROM exam_attempts WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [a.tenantId, attemptId],
        )
      ).rows[0];
      if (!r) throw missing();
      if (r.status !== 'pending_review') throw conflict('试卷不在待阅卷状态');
      let score = r.score ?? 0;
      for (const q of r.paper.questions.filter((question) => question.type === 'text')) {
        if (grades[q.id] === undefined || grades[q.id] > q.points) throw bad('主观题分数缺失或超过题目分值');
        score += grades[q.id];
      }
      await tx.query(
        "UPDATE exam_attempts SET score=$1,passed=$2,status='graded' WHERE tenant_id=$3 AND id=$4",
        [score, score >= r.paper.passScore, a.tenantId, r.id],
      );
      await updateAssignments(tx, { ...a, memberId: r.member_id });
      return { score, passed: score >= r.paper.passScore };
    });
  });

  app.get('/api/tenants/:tenantId/exam-attempts', async (req) => {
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
          `SELECT r.*,m.name AS member_name,v.content->>'title' AS course_title FROM exam_attempts r JOIN members m ON m.tenant_id=r.tenant_id AND m.id=r.member_id LEFT JOIN course_versions v ON v.tenant_id=r.tenant_id AND v.course_id=r.course_id AND v.version=r.course_version WHERE r.tenant_id=$1 AND ($2::text IS NULL OR r.status=$2) ORDER BY r.started_at DESC,r.id LIMIT $3 OFFSET $4`,
          [a.tenantId, query.status || null, query.limit, query.offset],
        )
      ).rows,
    };
  });

  app.get('/api/tenants/:tenantId/exam-attempts/:id', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const record = (
      await db.query(
        `SELECT r.*,v.content AS course_content,m.name AS member_name FROM exam_attempts r LEFT JOIN course_versions v ON v.tenant_id=r.tenant_id AND v.course_id=r.course_id AND v.version=r.course_version JOIN members m ON m.tenant_id=r.tenant_id AND m.id=r.member_id WHERE r.tenant_id=$1 AND r.id=$2`,
        [a.tenantId, pathId(req)],
      )
    ).rows[0];
    if (!record) throw missing();
    return { record };
  });
}
