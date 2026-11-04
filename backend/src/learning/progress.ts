import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bad, conflict } from '../errors.ts';
import { id, progressInput } from '../schemas.ts';
import type { Database } from '../db.ts';
import { sceneCompletion, type SceneState } from '../../../shared/classroom.ts';
import { accessible, catalogCourse, finished, learnerTasks, sanitizedCourse } from './course-access.ts';
import { updateAssignments } from './course-access.ts';
import { courseVisible } from '../content-access.ts';

const emptySceneState = (): SceneState => ({
  actionIndex: 0,
  answers: {},
  submitted: false,
  notes: {},
});

export async function registerProgressRoutes(app: FastifyInstance, db: Database) {
  app.get('/api/learn/tasks', async (req) => ({ items: await learnerTasks(db, req.actor!) }));

  app.get('/api/learn/courses', async (req) => {
    const a = req.actor!;
    return {
      items: (
        await db.query(
          "SELECT v.content,c.data AS policy FROM courses c JOIN course_versions v ON v.tenant_id=c.tenant_id AND v.course_id=c.id AND v.version=c.version WHERE c.tenant_id=$1 AND c.status='published' ORDER BY c.updated_at DESC",
          [a.tenantId],
        )
      ).rows
        .filter((r) => courseVisible(a, r.policy))
        .map((r) => catalogCourse(r.content)),
    };
  });

  app.get('/api/learn/courses/:id/versions/:version', async (req) => {
    const p = req.params as { id: string; version: string };
    const version = z.coerce.number().int().positive().parse(p.version);
    return sanitizedCourse(await accessible(db, req.actor!, id.parse(p.id), version));
  });

  app.get('/api/learn/progress', async (req) => {
    const a = req.actor!;
    return {
      items: (
        await db.query(
          'SELECT course_id AS "courseId",course_version AS version,lesson_id AS "lessonId",completed_at FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 ORDER BY completed_at',
          [a.tenantId, a.memberId],
        )
      ).rows,
    };
  });

  app.post('/api/learn/progress', async (req) => {
    const a = req.actor!;
    const input = progressInput.parse(req.body);
    return db.transaction(async (tx) => {
      await tx.query('SELECT id FROM members WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
        a.tenantId,
        a.memberId,
      ]);
      const course = await accessible(tx, a, input.courseId, input.version);
      if (course.kind !== 'learn') throw bad('训练或考试完成须由评价或评分结果确认');
      if (!course.lessons.some((l) => l.id === input.lessonId)) throw bad('课时不属于该课程版本');
      const prior = (
        await tx.query<{
          course_id: string;
          course_version: number;
          lesson_id: string;
        }>('SELECT * FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 AND event_id=$3', [
          a.tenantId,
          a.memberId,
          input.eventId,
        ])
      ).rows[0];
      if (
        prior &&
        (prior.course_id !== input.courseId ||
          prior.course_version !== input.version ||
          prior.lesson_id !== input.lessonId)
      )
        throw conflict('事件ID已用于其他进度记录');
      const already =
        (
          await tx.query(
            'SELECT 1 FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4 AND lesson_id=$5',
            [a.tenantId, a.memberId, input.courseId, input.version, input.lessonId],
          )
        ).rows.length > 0;
      if (!already) {
        const lesson = course.lessons.find((item) => item.id === input.lessonId);
        const scene =
          lesson?.format === 'AI课堂'
            ? course.classroom?.scenes.find((item) => (item as { id: string }).id === lesson.content)
            : null;
        const sceneType = (scene as { type?: string } | null)?.type;
        if (scene && sceneType && ['quiz', 'pbl'].includes(sceneType)) {
          const sceneId = (scene as { id: string }).id;
          const runtime = (
            await tx.query<{ state: SceneState | null }>(
              'SELECT state FROM classroom_runtime WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4 AND scene_id=$5',
              [a.tenantId, a.memberId, input.courseId, input.version, sceneId],
            )
          ).rows[0];
          const completion = sceneCompletion(scene, runtime?.state || emptySceneState());
          if (!completion.complete) throw bad(completion.hint);
        }
      }
      await tx.query(
        'INSERT INTO learning_progress(tenant_id,member_id,course_id,course_version,lesson_id,event_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
        [a.tenantId, a.memberId, input.courseId, input.version, input.lessonId, input.eventId],
      );
      await updateAssignments(tx, a);
      return { ok: true, completed: await finished(tx, a, input.courseId, input.version) };
    });
  });
}
