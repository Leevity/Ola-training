import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import { missing } from './errors.ts';
import { orgFromRequest } from './orgs.ts';
import { id } from './schemas.ts';

/**
 * 运营管理 / 数据报表。
 *
 * 课程报表按「课程当前版本」聚合：任务项冻结的是发布时的版本，跨版本的历史进度仍计入本人记录，
 * 但分配人数只算当前版本，避免同一门课发布两次后人数翻倍。
 * 学员报表与任务报表口径一致：完成 = 本人在任一已发布任务里全部课程项完成。
 */
export async function registerOrgReports(app: FastifyInstance, db: Database) {
  const route = (path: string) => `/api/orgs/:orgId${path}`;

  app.get(route('/reports/overview'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const stats = (
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM courses WHERE tenant_id=$1) AS courses,
           (SELECT count(*)::int FROM courses WHERE tenant_id=$1 AND status='published') AS published_courses,
           (SELECT count(*)::int FROM knowledge WHERE tenant_id=$1 AND status<>'archived') AS knowledge,
           (SELECT count(*)::int FROM tasks WHERE tenant_id=$1 AND status='published') AS published_tasks,
           (SELECT count(*)::int FROM assignments x JOIN tasks t ON t.tenant_id=x.tenant_id AND t.id=x.task_id WHERE x.tenant_id=$1 AND t.status='published') AS assignments,
           (SELECT count(*)::int FROM assignments x JOIN tasks t ON t.tenant_id=x.tenant_id AND t.id=x.task_id WHERE x.tenant_id=$1 AND t.status='published' AND x.completed_at IS NOT NULL) AS completed,
           (SELECT count(*)::int FROM members WHERE tenant_id=$1 AND active=TRUE) AS members,
           (SELECT count(*)::int FROM org_join_requests WHERE org_id=$1 AND status='pending') AS pending_joins`,
        [orgId],
      )
    ).rows[0];
    return {
      courses: stats.courses,
      publishedCourses: stats.published_courses,
      knowledge: stats.knowledge,
      publishedTasks: stats.published_tasks,
      assignments: stats.assignments,
      completed: stats.completed,
      completionRate: stats.assignments ? Math.round((stats.completed / stats.assignments) * 100) : null,
      members: stats.members,
      pendingJoins: stats.pending_joins,
    };
  });

  app.get(route('/reports/courses'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    return db.transaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const rows = await courseRows(tx, orgId);
      return {
        ...summarize(rows),
        limit: q.limit,
        offset: q.offset,
        items: rows.slice(q.offset, q.offset + q.limit),
      };
    });
  });

  app.get(route('/reports/courses/:id'), async (req, reply) => {
    const { orgId } = await orgFromRequest(req, db);
    const courseId = id.parse((req.params as { id: string }).id);
    const csv = String((req.query as { format?: string }).format ?? '') === 'csv';
    return db.transaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = (
        await tx.query('SELECT id,title,kind,status,version FROM courses WHERE tenant_id=$1 AND id=$2', [
          orgId,
          courseId,
        ])
      ).rows[0];
      if (!course) throw missing();
      const learners = (
        await tx.query(
          `SELECT m.id,m.name,m.employee_no,m.department,m.active,CURRENT_DATE BETWEEN t.start_date AND t.due_date AS in_window
           FROM assignments a JOIN tasks t ON t.tenant_id=a.tenant_id AND t.id=a.task_id
           JOIN task_items i ON i.tenant_id=a.tenant_id AND i.task_id=a.task_id AND i.course_id=$2
           JOIN members m ON m.tenant_id=a.tenant_id AND m.id=a.member_id
           WHERE a.tenant_id=$1 AND t.status='published' ORDER BY m.employee_no`,
          [orgId, courseId],
        )
      ).rows;
      const progress = new Map<string, Set<string>>();
      for (const row of (
        await tx.query<{ member_id: string; lesson_id: string }>(
          'SELECT member_id,lesson_id FROM learning_progress WHERE tenant_id=$1 AND course_id=$2 AND course_version=$3',
          [orgId, courseId, course.version],
        )
      ).rows)
        progress.set(row.member_id, (progress.get(row.member_id) ?? new Set()).add(row.lesson_id));
      const exams = new Map(
        (
          await tx.query<{ member_id: string; score: number | null; passed: boolean }>(
            'SELECT member_id,score,passed FROM exam_attempts WHERE tenant_id=$1 AND course_id=$2 AND course_version=$3',
            [orgId, courseId, course.version],
          )
        ).rows.map((r) => [r.member_id, r]),
      );
      const training = new Map(
        (
          await tx.query<{ member_id: string; score: number | null; status: string }>(
            'SELECT member_id,score,status FROM training_sessions WHERE tenant_id=$1 AND course_id=$2 AND course_version=$3',
            [orgId, courseId, course.version],
          )
        ).rows.map((r) => [r.member_id, r]),
      );
      const lessons = await lessonIds(tx, orgId, courseId, course.version);
      const byMember = new Map<string, typeof learners>();
      for (const member of learners) byMember.set(member.id, [...(byMember.get(member.id) ?? []), member]);
      const items = [...byMember.values()].map(([member]) => {
        const done = progress.get(member.id)?.size ?? 0;
        const exam = exams.get(member.id);
        const trained = training.get(member.id);
        const complete =
          course.kind === 'learn'
            ? lessons.length > 0 && done >= lessons.length
            : course.kind === 'exam'
              ? exam?.passed === true
              : trained?.status === 'completed';
        const score = course.kind === 'learn' ? null : (exam?.score ?? trained?.score ?? null);
        return {
          memberId: member.id,
          name: member.name,
          employeeNo: member.employee_no,
          department: member.department,
          active: member.active,
          inWindow: member.in_window === true,
          completed: complete,
          completedLessons: done,
          totalLessons: lessons.length,
          score: score === null || score === undefined ? null : Number(score),
        };
      });
      const summary = {
        course: {
          id: course.id,
          title: course.title,
          kind: course.kind,
          status: course.status,
          version: Number(course.version),
        },
        assigned: items.length,
        completed: items.filter((i) => i.completed).length,
        completionRate: items.length
          ? Math.round((items.filter((i) => i.completed).length / items.length) * 100)
          : null,
      };
      if (!csv) return { ...summary, items };
      return sendCsv(reply, course.title, [
        [
          '课程ID',
          '课程名称',
          '版本',
          '成员ID',
          '姓名',
          '员工编号',
          '部门',
          '成员状态',
          '任务进行中',
          '学习状态',
          '已完成课时',
          '总课时',
          '最高分数',
        ],
        ...items.map((item) => [
          course.id,
          course.title,
          course.version,
          item.memberId,
          item.name,
          item.employeeNo,
          item.department,
          item.active ? '启用' : '停用',
          item.inWindow ? '进行中' : '不在任务期',
          item.completed ? '已完成' : '未完成',
          item.completedLessons,
          item.totalLessons,
          item.score ?? '',
        ]),
      ]);
    });
  });

  app.get(route('/reports/members'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const rows = (
      await db.query(
        `SELECT m.id,m.name,m.employee_no,m.department,m.active,
           (SELECT count(*)::int FROM assignments a JOIN tasks t ON t.tenant_id=a.tenant_id AND t.id=a.task_id WHERE a.tenant_id=$1 AND a.member_id=m.id AND t.status='published') AS assigned,
           (SELECT count(*)::int FROM assignments a JOIN tasks t ON t.tenant_id=a.tenant_id AND t.id=a.task_id WHERE a.tenant_id=$1 AND a.member_id=m.id AND t.status='published' AND a.completed_at IS NOT NULL) AS completed,
           (SELECT count(*)::int FROM learning_progress p WHERE p.tenant_id=$1 AND p.member_id=m.id) AS lessons,
           (SELECT COALESCE(round(avg(e.score)),0)::int FROM exam_attempts e WHERE e.tenant_id=$1 AND e.member_id=m.id AND e.score IS NOT NULL) AS exam_score
         FROM members m WHERE m.tenant_id=$1 ORDER BY m.employee_no LIMIT $2`,
        [orgId, q.limit],
      )
    ).rows;
    return {
      items: rows.map((r) => ({
        memberId: r.id,
        name: r.name,
        employeeNo: r.employee_no,
        department: r.department,
        active: r.active,
        assigned: r.assigned,
        completed: r.completed,
        completionRate: r.assigned ? Math.round((r.completed / r.assigned) * 100) : null,
        lessons: r.lessons,
        averageExamScore: Number(r.exam_score) || null,
      })),
    };
  });
}

type Queryable = Parameters<Parameters<Database['transaction']>[0]>[0];

type CourseReportRow = {
  courseId: string;
  title: string;
  kind: string;
  status: string;
  version: number;
  assigned: number;
  started: number;
  completed: number;
  averageProgress: number | null;
  averageScore: number | null;
  sceneScore: string | null;
};

/** 单条 SQL 取齐「分配 / 开始 / 完成 / 平均进度 / 平均分」：完成后按课程类型分别判定。 */
async function courseRows(tx: Queryable, orgId: string): Promise<CourseReportRow[]> {
  const rows = (
    await tx.query(
      `WITH progress AS (
         SELECT course_id,course_version,member_id,count(*)::int AS lessons,min(completed_at) AS started_at
         FROM learning_progress WHERE tenant_id=$1 GROUP BY 1,2,3
       ), exams AS (
         SELECT course_id,course_version,member_id,bool_or(passed) AS passed,max(score) AS score
         FROM exam_attempts WHERE tenant_id=$1 GROUP BY 1,2,3
       ), training AS (
         SELECT course_id,course_version,member_id,bool_or(status='completed') AS passed,max(score) AS score
         FROM training_sessions WHERE tenant_id=$1 GROUP BY 1,2,3
       ), scoped AS (
         SELECT c.id,c.title,c.kind,c.status,c.version,COALESCE(jsonb_array_length(c.data->'lessons'),0) AS total_lessons,a.member_id
         FROM courses c
         JOIN task_items i ON i.tenant_id=c.tenant_id AND i.course_id=c.id AND i.course_version=c.version
         JOIN tasks t ON t.tenant_id=i.tenant_id AND t.id=i.task_id AND t.status='published'
         JOIN assignments a ON a.tenant_id=i.tenant_id AND a.task_id=i.task_id
         WHERE c.tenant_id=$1
       )
       SELECT s.id,s.title,s.kind,s.status,s.version,
         count(DISTINCT s.member_id)::int AS assigned,
         count(DISTINCT p.member_id)::int AS started,
         count(DISTINCT CASE
           WHEN s.kind='learn' THEN CASE WHEN COALESCE(p.lessons,0)>0 AND p.lessons>=s.total_lessons THEN s.member_id END
           WHEN s.kind='exam' THEN CASE WHEN e.passed THEN s.member_id END
           ELSE CASE WHEN tr.passed THEN s.member_id END END)::int AS completed,
         CASE WHEN count(DISTINCT p.member_id)=0 THEN NULL
           ELSE round(100.0*sum(COALESCE(p.lessons,0))/NULLIF(count(DISTINCT p.member_id)*max(s.total_lessons),0))::int END AS average_progress,
         round(max(COALESCE(e.score,tr.score)))::int AS average_score
       FROM scoped s
       LEFT JOIN progress p ON p.course_id=s.id AND p.course_version=s.version AND p.member_id=s.member_id
       LEFT JOIN exams e ON e.course_id=s.id AND e.course_version=s.version AND e.member_id=s.member_id
       LEFT JOIN training tr ON tr.course_id=s.id AND tr.course_version=s.version AND tr.member_id=s.member_id
       GROUP BY s.id,s.title,s.kind,s.status,s.version
       ORDER BY s.title`,
      [orgId],
    )
  ).rows;
  const sceneRows = (
    await tx.query(
      'SELECT a.course_id,a.course_version,a.scene_id,a.answers,a.points,r.member_id,r.state FROM course_scene_answers a LEFT JOIN classroom_runtime r ON r.tenant_id=a.tenant_id AND r.course_id=a.course_id AND r.course_version=a.course_version AND r.scene_id=a.scene_id WHERE a.tenant_id=$1',
      [orgId],
    )
  ).rows;
  const sceneScores = new Map<string, { correct: number; total: number; answered: boolean }>();
  const countedQuestions = new Set<string>();
  for (const row of sceneRows) {
    const key = `${row.course_id}:${row.course_version}`;
    const score = sceneScores.get(key) ?? { correct: 0, total: 0, answered: false };
    const answers = row.answers ?? {};
    const points = row.points ?? {};
    const stateAnswers = row.state?.answers ?? {};
    for (const questionId of Object.keys(points)) {
      const questionKey = `${key}:${row.scene_id}:${questionId}`;
      if (!countedQuestions.has(questionKey)) {
        countedQuestions.add(questionKey);
        score.total += 1;
      }
      const submitted = stateAnswers[questionId];
      if (Array.isArray(submitted)) {
        score.answered = true;
        const expected = Array.isArray(answers[questionId]) ? answers[questionId] : [answers[questionId]];
        if (JSON.stringify([...submitted].sort()) === JSON.stringify([...expected].sort()))
          score.correct += 1;
      }
    }
    sceneScores.set(key, score);
  }
  return rows.map((r) => {
    const scene = sceneScores.get(`${r.id}:${r.version}`);
    return {
      courseId: r.id,
      title: r.title,
      kind: r.kind,
      status: r.status,
      version: Number(r.version),
      assigned: Number(r.assigned),
      started: Number(r.started),
      completed: Number(r.completed),
      averageProgress: r.average_progress === null ? null : Number(r.average_progress),
      averageScore: r.average_score === null ? null : Number(r.average_score),
      sceneScore: scene?.answered ? `${scene.correct}/${scene.total}` : null,
    };
  });
}

function summarize(rows: CourseReportRow[]) {
  const assigned = rows.reduce((sum, r) => sum + r.assigned, 0);
  const completed = rows.reduce((sum, r) => sum + r.completed, 0);
  return {
    total: rows.length,
    assigned,
    completed,
    completionRate: assigned ? Math.round((completed / assigned) * 100) : null,
  };
}

async function lessonIds(tx: Queryable, orgId: string, courseId: string, version: number) {
  const row = (
    await tx.query<{ content: { lessons?: { id: string }[] } }>(
      'SELECT content FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3',
      [orgId, courseId, version],
    )
  ).rows[0];
  return (row?.content.lessons ?? []).map((l) => l.id);
}

function sendCsv(reply: FastifyReply, title: string, rows: unknown[][]) {
  const cell = (value: unknown) => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\s]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('cache-control', 'private, no-store')
    .header(
      'content-disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(`课程学习明细-${title}.csv`)}`,
    );
  return reply.send('\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n'));
}
