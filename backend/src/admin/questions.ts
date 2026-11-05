import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireContent, requireTenant } from '../auth.ts';
import type { Database } from '../db.ts';
import { bad, missing } from '../errors.ts';
import { id, questionInput } from '../schemas.ts';
import { getCourse, mutate, pageQuery, paged } from '../store.ts';
import { prefix, resourceId, unique } from './shared.ts';

/** 租户管理端的试题路由：试题必须属于本企业一份未归档的考试课程，且不允许原地换课程。 */
export async function registerQuestionAdmin(app: FastifyInstance, db: Database) {
  app.get(`${prefix}/questions`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const q = pageQuery.extend({ courseId: id.optional() }).parse(req.query);
    return paged(
      db,
      'SELECT data FROM questions WHERE tenant_id=$1' +
        (q.courseId ? ' AND course_id=$2' : '') +
        ' ORDER BY id',
      q.courseId ? [a.tenantId, q.courseId] : [a.tenantId],
      q,
      (r) => r.data,
    );
  });

  const saveQuestion = async (req: FastifyRequest, create: boolean) => {
    const a = requireTenant(req);
    requireContent(a);
    const input = questionInput.parse(req.body);
    if (!unique(input.options.map((o) => o.id)) || !unique(input.answers)) throw bad('选项和答案不能重复');
    if (['single', 'multiple', 'boolean'].includes(input.type)) {
      if (
        input.options.length < 2 ||
        input.answers.some((answer) => !input.options.some((o) => o.id === answer))
      )
        throw bad('至少两个选项，标准答案必须属于题目选项');
      if (input.type !== 'multiple' && input.answers.length !== 1)
        throw bad('单选或判断题只能有一个标准答案');
    }
    return mutate(db, a, req.headers['if-match'], '保存试题', input.title, async (tx) => {
      const course = await getCourse(tx, a.tenantId, input.courseId);
      if (course.kind !== 'exam' || course.status === 'archived') throw bad('试题必须属于未归档考试课程');
      const questionId = create ? input.id || randomUUID() : resourceId(req);
      if (create)
        await tx.query('INSERT INTO questions(id,tenant_id,course_id,data) VALUES($1,$2,$3,$4)', [
          questionId,
          a.tenantId,
          course.id,
          JSON.stringify({ ...input, id: questionId }),
        ]);
      else {
        const prior = (
          await tx.query('SELECT course_id FROM questions WHERE tenant_id=$1 AND id=$2', [
            a.tenantId,
            questionId,
          ])
        ).rows[0];
        if (!prior) throw missing();
        if (prior.course_id !== course.id) throw bad('不能改变试题所属课程');
        await tx.query('UPDATE questions SET data=$1 WHERE tenant_id=$2 AND id=$3', [
          JSON.stringify({ ...input, id: questionId }),
          a.tenantId,
          questionId,
        ]);
      }
      return { id: questionId };
    });
  };
  app.post(`${prefix}/questions`, (req) => saveQuestion(req, true));
  app.put(`${prefix}/questions/:id`, (req) => saveQuestion(req, false));
}
