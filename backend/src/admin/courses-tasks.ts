import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateCourse, validateTask, type Course, type Member } from '../../../shared/domain.ts';
import { courseInput, taskInput } from '../schemas.ts';
import { getCourse, knowledgeColumns, listTasks, mapCourse, mapKnowledge, mutate } from '../store.ts';
import { requireAdmin, requireContent, requireStaff, requireTenant } from '../auth.ts';
import { bad, conflict, missing } from '../errors.ts';
import type { Actor } from '../auth.ts';
import type { Database } from '../db.ts';
import { reconcileTaskAssignments } from '../learning/index.ts';
import { courseVisible, validateAudience } from '../content-access.ts';
import { validateCourseAssets } from '../course-assets.ts';
import { assertRefs, prefix, resourceId, type QuestionData } from './shared.ts';

type CourseBody = z.infer<typeof courseInput> & { publish: boolean };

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
    requireAdmin(a);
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

type TaskBody = z.infer<typeof taskInput> & { publish: boolean };

function memberCourses(
  rows: { id: string; tenant_id: string; active: boolean; department: string }[],
): Member[] {
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    active: r.active,
    department: r.department,
  })) as Member[];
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
    const input: TaskBody = taskInput.safeExtend({ publish: z.boolean().default(false) }).parse(req.body);
    const taskId = create ? input.id || randomUUID() : resourceId(req);
    return mutate(
      db,
      a,
      req.headers['if-match'],
      input.publish ? '发布并分配任务' : '保存任务',
      input.title,
      async (tx) => {
        const prior = (
          await tx.query('SELECT * FROM tasks WHERE tenant_id=$1 AND id=$2', [a.tenantId, taskId])
        ).rows[0];
        if (create && prior) throw conflict('任务ID已存在');
        if (!create && !prior) throw missing();
        if (prior && prior.status !== 'draft') throw bad('已发布或已归档任务不可原地修改，请复制新任务');
        await assertRefs(tx, a.tenantId, 'courses', input.courseIds);
        await assertRefs(tx, a.tenantId, 'members', input.memberIds);
        const courses = (await tx.query('SELECT * FROM courses WHERE tenant_id=$1', [a.tenantId])).rows.map(
          mapCourse,
        );
        const members = memberCourses(
          (
            await tx.query<{ id: string; tenant_id: string; active: boolean; department: string }>(
              'SELECT id,tenant_id,active,department FROM members WHERE tenant_id=$1',
              [a.tenantId],
            )
          ).rows,
        );
        const error = validateTask(
          {
            ...input,
            id: taskId,
            tenantId: a.tenantId,
            status: 'draft',
            snapshot: [],
            completedMemberIds: [],
          },
          courses,
          members,
          input.publish,
        );
        if (error) throw bad(error);
        requireAssigneesVisible(a, input, courses, members);
        await writeTask(tx, a.tenantId, taskId, input, courses);
        return (await listTasks(tx, a.tenantId)).find((t) => t.id === taskId);
      },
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

/** A published task may only reach members who can already see every course in it. */
function requireAssigneesVisible(a: Actor, input: TaskBody, courses: Course[], members: Member[]) {
  if (!input.publish) return;
  for (const courseId of input.courseIds)
    for (const memberId of input.memberIds) {
      const course = courses.find((c) => c.id === courseId)!;
      const member = members.find((m) => m.id === memberId)!;
      if (!courseVisible({ ...a, memberId: member.id, department: member.department }, course))
        throw bad('任务接收成员不在课程可见范围内');
    }
}

async function writeTask(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  tenantId: string,
  taskId: string,
  input: TaskBody,
  courses: Course[],
) {
  const status = input.publish ? 'published' : 'draft';
  await tx.query(
    `INSERT INTO tasks(id,tenant_id,title,description,start_date,due_date,sequential,status,assigned_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,description=EXCLUDED.description,start_date=EXCLUDED.start_date,due_date=EXCLUDED.due_date,sequential=EXCLUDED.sequential,status=EXCLUDED.status,assigned_at=EXCLUDED.assigned_at WHERE tasks.tenant_id=EXCLUDED.tenant_id`,
    [
      taskId,
      tenantId,
      input.title,
      input.description,
      input.start,
      input.due,
      input.sequential,
      status,
      input.publish ? new Date() : null,
    ],
  );
  if (!(await tx.query('SELECT 1 FROM tasks WHERE id=$1 AND tenant_id=$2', [taskId, tenantId])).rows.length)
    throw conflict('无法创建任务');
  await tx.query('DELETE FROM task_items WHERE tenant_id=$1 AND task_id=$2', [tenantId, taskId]);
  await tx.query('DELETE FROM assignments WHERE tenant_id=$1 AND task_id=$2', [tenantId, taskId]);
  for (const [position, courseId] of input.courseIds.entries()) {
    const course = courses.find((c) => c.id === courseId)!;
    await tx.query(
      'INSERT INTO task_items(tenant_id,task_id,course_id,course_version,position) VALUES($1,$2,$3,$4,$5)',
      [tenantId, taskId, courseId, input.publish ? course.version : null, position],
    );
  }
  for (const memberId of input.memberIds)
    await tx.query('INSERT INTO assignments(tenant_id,task_id,member_id) VALUES($1,$2,$3)', [
      tenantId,
      taskId,
      memberId,
    ]);
  if (input.publish) await reconcileTaskAssignments(tx, tenantId, taskId);
}
