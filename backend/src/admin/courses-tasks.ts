import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateCourse, type Course } from '../../../shared/domain.ts';
import { courseInput, taskInput } from '../schemas.ts';
import { getCourse, knowledgeColumns, listTasks, mapCourse, mapKnowledge, mutate } from '../store.ts';
import { requireAdmin, requireContent, requireStaff, requireTenant } from '../auth.ts';
import { bad, conflict, missing } from '../errors.ts';
import type { Actor } from '../auth.ts';
import type { Database } from '../db.ts';
import { validateAudience } from '../content-access.ts';
import { validateCourseAssets } from '../course-assets.ts';
import { assertRefs, writeTask } from '../tasks-shared.ts';
import { prefix, resourceId, type QuestionData } from './shared.ts';

type CourseBody = z.infer<typeof courseInput> & { publish: boolean };

/**
 * 租户管理端的课程与任务路由。
 *
 * 这里原本是另一套实现：`courses/:id` 用 `requireAdmin`、任务写入自带一份 `writeTask`，
 * 从来没有被 `registerAdmin` 注册过，和 `admin.ts` 的在线版本各写各的，改一边另一边静默不变。
 * 现在只留一份，语义按线上那份走（`courses/:id` 是 `requireStaff`，任务写入走 `tasks-shared.ts`）。
 */
export async function registerCourseAdmin(app: FastifyInstance, db: Database) {
  app.get(`${prefix}/courses`, async (req) => {
    const a = requireTenant(req);
    requireStaff(a);
    return {
      items: (
        await db.query<Parameters<typeof mapCourse>[0]>(
          'SELECT * FROM courses WHERE tenant_id=$1 ORDER BY updated_at DESC',
          [a.tenantId],
        )
      ).rows.map(mapCourse),
    };
  });

  app.get(`${prefix}/courses/:id`, async (req) => {
    const a = requireTenant(req);
    requireStaff(a);
    return getCourse(db, a.tenantId, resourceId(req));
  });

  app.get(`${prefix}/courses/:id/versions`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const courseId = resourceId(req);
    await getCourse(db, a.tenantId, courseId);
    return {
      items: (
        await db.query(
          'SELECT version,content,published_at FROM course_versions WHERE tenant_id=$1 AND course_id=$2 ORDER BY version DESC',
          [a.tenantId, courseId],
        )
      ).rows,
    };
  });

  const saveCourse = async (req: FastifyRequest, create: boolean) => {
    const a = requireTenant(req);
    requireContent(a);
    const input: CourseBody = courseInput.extend({ publish: z.boolean().default(false) }).parse(req.body);
    const courseId = create ? input.id || randomUUID() : resourceId(req);
    return persistCourse(db, a, req, input, courseId, create);
  };
  app.post(`${prefix}/courses`, (req) => saveCourse(req, true));
  app.put(`${prefix}/courses/:id`, (req) => saveCourse(req, false));

  app.post(`${prefix}/courses/:id/archive`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const course = await getCourse(db, a.tenantId, resourceId(req));
    return mutate(db, a, req.headers['if-match'], '归档课程', course.title, async (tx) => {
      const used = (
        await tx.query(
          `SELECT 1 FROM task_items i JOIN tasks t ON t.id=i.task_id AND t.tenant_id=i.tenant_id WHERE i.tenant_id=$1 AND i.course_id=$2 AND t.status='published' LIMIT 1`,
          [a.tenantId, course.id],
        )
      ).rows.length;
      if (used) throw conflict('课程已被已发布任务引用，请先归档对应任务');
      await tx.query("UPDATE courses SET status='archived',updated_at=now() WHERE tenant_id=$1 AND id=$2", [
        a.tenantId,
        course.id,
      ]);
      return { ok: true };
    });
  });

  app.post(`${prefix}/courses/:id/restore`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const course = await getCourse(db, a.tenantId, resourceId(req));
    const courseId = course.id;
    return mutate(db, a, req.headers['if-match'], '恢复课程', course.title, async (tx) => {
      const current = await getCourse(tx, a.tenantId, courseId);
      if (current.status !== 'archived') throw bad('课程未归档');
      const used = (
        await tx.query('SELECT 1 FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3', [
          a.tenantId,
          current.id,
          current.version,
        ])
      ).rows.length;
      await tx.query(
        "UPDATE courses SET status='draft',version=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [a.tenantId, current.id, current.version + (used ? 1 : 0)],
      );
      return { ok: true };
    });
  });
}

export async function persistCourse(
  db: Database,
  a: Actor,
  req: FastifyRequest,
  input: CourseBody,
  courseId: string,
  create: boolean,
) {
  return mutate(
    db,
    a,
    req.headers['if-match'],
    input.publish ? '发布课程' : '保存课程',
    input.title,
    async (tx) => {
      const prior = (
        await tx.query('SELECT * FROM courses WHERE tenant_id=$1 AND id=$2', [a.tenantId, courseId])
      ).rows[0];
      if (create && prior) throw conflict('课程ID已存在');
      if (!create && !prior) throw missing();
      if (prior?.status === 'archived') throw bad('请先恢复归档课程');
      await assertRefs(tx, a.tenantId, 'knowledge', input.knowledgeIds);
      await validateAudience(tx, a.tenantId, input.audience);
      if (
        input.publish &&
        input.audience.mode !== 'enterprise' &&
        !(input.audience.mode === 'members' ? input.audience.memberIds : input.audience.departments).length
      )
        throw bad('发布课程前请选择可见成员或部门');
      // 校验只需要标识与状态，不把全部资料正文读进内存。
      const knowledge = (
        await tx.query(`SELECT ${knowledgeColumns} FROM knowledge WHERE tenant_id=$1`, [a.tenantId])
      ).rows.map(mapKnowledge);
      const version = prior ? (prior.status === 'published' ? prior.version + 1 : prior.version) : 1;
      const value: Course = {
        ...input,
        id: courseId,
        tenantId: a.tenantId,
        status: input.publish ? 'published' : 'draft',
        version,
        updatedAt: new Date().toISOString(),
      };
      requireClassroomLessons(value);
      const assets = await validateCourseAssets(tx, a.tenantId, courseId, value.classroom);
      if (value.classroom) value.classroom = assets.document as typeof value.classroom;
      const error = validateCourse(value, knowledge, input.publish);
      if (error) throw bad(error);
      await tx.query(
        `INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,kind=EXCLUDED.kind,category=EXCLUDED.category,status=EXCLUDED.status,version=EXCLUDED.version,data=EXCLUDED.data,updated_at=now() WHERE courses.tenant_id=EXCLUDED.tenant_id`,
        [
          courseId,
          a.tenantId,
          value.title,
          value.kind,
          value.category,
          value.status,
          version,
          JSON.stringify(value),
        ],
      );
      if (
        !(await tx.query('SELECT 1 FROM courses WHERE id=$1 AND tenant_id=$2', [courseId, a.tenantId])).rows
          .length
      )
        throw conflict('无法创建课程');
      await tx.query('DELETE FROM course_knowledge WHERE tenant_id=$1 AND course_id=$2', [
        a.tenantId,
        courseId,
      ]);
      for (const knowledgeId of input.knowledgeIds)
        await tx.query('INSERT INTO course_knowledge(tenant_id,course_id,knowledge_id) VALUES($1,$2,$3)', [
          a.tenantId,
          courseId,
          knowledgeId,
        ]);
      if (input.publish) await freezeVersion(tx, a.tenantId, courseId, version, value, assets.ids);
      return value;
    },
  );
}

/** Classroom lessons must reference an existing scene of the same id. */
function requireClassroomLessons(value: Course) {
  if (!value.lessons.some((lesson) => lesson.format === 'AI课堂')) return;
  if (value.kind !== 'learn' || !value.classroom) throw bad('AI 课堂课时必须关联完整学习课堂文档');
  const scenes = value.classroom.scenes as { id: string }[];
  if (
    value.lessons.some(
      (lesson) =>
        lesson.format === 'AI课堂' &&
        !scenes.some((scene) => scene.id === lesson.content && scene.id === lesson.id),
    )
  )
    throw bad('课堂课时和场景引用不一致');
}

/** Publishing freezes the content and its asset references for the immutable version. */
async function freezeVersion(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  tenantId: string,
  courseId: string,
  version: number,
  value: Course,
  assetIds: string[],
) {
  const questionRows: QuestionData[] =
    value.kind === 'exam'
      ? (
          await tx.query<{ data: QuestionData }>(
            'SELECT data FROM questions WHERE tenant_id=$1 AND course_id=$2 ORDER BY id',
            [tenantId, courseId],
          )
        ).rows
          .map((r) => r.data)
          .filter((q) => q.active !== false)
      : [];
  if (
    value.kind === 'exam' &&
    (!questionRows.length || questionRows.reduce((sum, q) => sum + q.points, 0) !== 100)
  )
    throw bad('发布考试前请配置启用试题，分值合计必须为100分');
  await tx.query('INSERT INTO course_versions(tenant_id,course_id,version,content) VALUES($1,$2,$3,$4)', [
    tenantId,
    courseId,
    version,
    JSON.stringify({ ...value, questions: questionRows }),
  ]);
  for (const assetId of assetIds)
    await tx.query(
      'INSERT INTO course_asset_refs(tenant_id,course_id,course_version,asset_id) VALUES($1,$2,$3,$4)',
      [tenantId, courseId, version, assetId],
    );
}

export async function registerTaskAdmin(app: FastifyInstance, db: Database) {
  app.get(`${prefix}/tasks`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    return { items: await listTasks(db, a.tenantId) };
  });

  const saveTask = async (req: FastifyRequest, create: boolean) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = taskInput.safeExtend({ publish: z.boolean().default(false) }).parse(req.body);
    const taskId = create ? input.id || randomUUID() : resourceId(req);
    const { publish, ...value } = input;
    // 任务写入只有 `tasks-shared.ts` 一份：发布门槛、可见范围、版本冻结与组织端完全一致。
    return mutate(
      db,
      a,
      req.headers['if-match'],
      publish ? '发布并分配任务' : '保存任务',
      input.title,
      (tx) => writeTask(tx, a, value, publish, taskId, create),
    );
  };
  app.post(`${prefix}/tasks`, (req) => saveTask(req, true));
  app.put(`${prefix}/tasks/:id`, (req) => saveTask(req, false));

  app.post(`${prefix}/tasks/:id/archive`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const taskId = resourceId(req);
    return mutate(db, a, req.headers['if-match'], '归档任务', taskId, async (tx) => {
      const r = await tx.query(
        "UPDATE tasks SET status='archived' WHERE tenant_id=$1 AND id=$2 RETURNING id",
        [a.tenantId, taskId],
      );
      if (!r.rows.length) throw missing();
      return { ok: true };
    });
  });
}
