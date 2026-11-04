import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { courseVisible, knowledgeVisible } from '../content-access.ts';
import { requireActor } from './helpers.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db.ts';
import { accessible, catalogCourse, finished, finishedMap, learnerTasks } from '../learning/index.ts';
import { conflict, missing } from '../errors.ts';
import { id } from '../schemas.ts';
import { iso, pageQuery } from '../store.ts';
import { publicHome } from '../operations.ts';

export async function registerPortalSocial(app: FastifyInstance, db: Database, config: Config) {
  app.get('/api/learn/overview', async (req) => {
    const a = requireActor(req);
    // 工作台只需要最近若干条记录；历史页改用下面的分页接口继续往前翻。
    const limits = z
      .object({
        attemptsLimit: z.coerce.number().int().min(1).max(200).default(50),
        trainingLimit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    // 一次取回本企业全部课程的可见范围：可见课程目录与 allowedIds 共用同一批行。
    const visibleCourses = (
      await db.query(
        'SELECT c.id,c.data,c.status,v.content FROM courses c LEFT JOIN course_versions v ON v.tenant_id=c.tenant_id AND v.course_id=c.id AND v.version=c.version WHERE c.tenant_id=$1 ORDER BY c.updated_at DESC',
        [a.tenantId],
      )
    ).rows.filter((row) => courseVisible(a, row.data));
    const courses = visibleCourses
      .filter((row) => row.status === 'published' && row.content)
      .map(({ content }) => catalogCourse(content));
    const tasks = await learnerTasks(db, a);
    const allowedIds = new Set(visibleCourses.map((row) => row.id));
    // 一次批量判定本次返回的全部课程版本，替代每个版本两次查询的循环。
    const completed = [
      ...(await finishedMap(
        db,
        a,
        [...courses, ...tasks.flatMap((t) => t.snapshot)].map((c) => ({
          courseId: c.id,
          version: c.version,
        })),
      )),
    ];
    const progress = (
      await db.query(
        'SELECT course_id AS "courseId",course_version AS version,lesson_id AS "lessonId",completed_at FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 ORDER BY completed_at DESC',
        [a.tenantId, a.memberId],
      )
    ).rows;
    const attempts = (
      await db.query(
        'SELECT e.id,e.course_id AS "courseId",e.course_version AS version,e.status,e.score,e.passed,e.started_at AS "startedAt",e.expires_at AS "expiresAt",v.content->>\'title\' AS title FROM exam_attempts e JOIN course_versions v ON v.tenant_id=e.tenant_id AND v.course_id=e.course_id AND v.version=e.course_version WHERE e.tenant_id=$1 AND e.member_id=$2 ORDER BY e.started_at DESC LIMIT $3',
        [a.tenantId, a.memberId, limits.attemptsLimit],
      )
    ).rows.filter((row) => allowedIds.has(row.courseId));
    const training = (
      await db.query(
        'SELECT s.id,s.course_id AS "courseId",s.course_version AS version,s.status,s.score,s.evaluation,s.created_at AS "createdAt",v.content->>\'title\' AS title FROM training_sessions s JOIN course_versions v ON v.tenant_id=s.tenant_id AND v.course_id=s.course_id AND v.version=s.course_version WHERE s.tenant_id=$1 AND s.member_id=$2 ORDER BY s.created_at DESC LIMIT $3',
        [a.tenantId, a.memberId, limits.trainingLimit],
      )
    ).rows.filter((row) => allowedIds.has(row.courseId));
    // 工作台只带最近若干条，累计统计必须由服务端算总数，否则会被首页读成「最多 50 次」。
    const stats = (
      await db.query(
        `SELECT (SELECT count(*)::int FROM training_sessions WHERE tenant_id=$1 AND member_id=$2 AND status<>'active') AS training,
         (SELECT count(*)::int FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND status='graded' AND passed=TRUE) AS passed_exams`,
        [a.tenantId, a.memberId],
      )
    ).rows[0];
    const favorites = (
      await db.query('SELECT course_id FROM learner_favorites WHERE tenant_id=$1 AND member_id=$2', [
        a.tenantId,
        a.memberId,
      ])
    ).rows.map((r) => r.course_id);
    const reviews = (
      await db.query(
        'SELECT course_id AS "courseId",version,rating,comment FROM course_reviews WHERE tenant_id=$1 AND member_id=$2',
        [a.tenantId, a.memberId],
      )
    ).rows;
    const read = (
      await db.query('SELECT notification_id FROM notification_reads WHERE tenant_id=$1 AND member_id=$2', [
        a.tenantId,
        a.memberId,
      ])
    ).rows.map((r) => r.notification_id);
    // 运营管理配置的首页布局与站内公告：未配置时 `home` 为空数组，前端整块不渲染。
    const home = await publicHome(db, a.tenantId);
    const notifications = [
      ...tasks.map((t) => ({
        id: `task-${t.id}`,
        title: '新的学习任务',
        text: t.title + ' · 截止 ' + t.due,
        at: t.assignedAt || t.start,
        href: `/task/${t.id}`,
      })),
      ...attempts
        .filter((r) => r.status === 'graded')
        .map((r) => ({
          id: `exam-${r.id}`,
          title: '考试成绩已出',
          text: `${r.title} · ${r.score} 分`,
          at: iso(r.startedAt),
          href: `/exam/${r.id}`,
        })),
      ...training
        .filter((r) => r.status === 'completed' || r.status === 'failed')
        .map((r) => ({
          id: `train-${r.id}`,
          title: '训练评价已出',
          text: r.title,
          at: iso(r.createdAt),
          href: `/recap/${r.id}`,
        })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((n) => ({ ...n, read: read.includes(n.id) }));
    return {
      courses,
      tasks: tasks.map((t) => ({
        ...t,
        memberIds: [a.memberId],
        completedMemberIds: t.completedMemberIds.includes(a.memberId) ? [a.memberId] : [],
      })),
      completed,
      progress,
      attempts,
      training,
      // 累计口径（不随分页截断变化），首页与成长页直接展示这两个数字。
      stats: { training: Number(stats.training), passedExams: Number(stats.passed_exams) },
      favorites,
      reviews,
      notifications: [...notifications, ...home.notices].sort((a, b) => b.at.localeCompare(a.at)),
      home: { banners: home.banners, sections: home.sections, recommendations: home.recommendations },
    };
  });

  app.put('/api/learn/favorites/:id', async (req) => {
    const a = requireActor(req);
    const courseId = id.parse((req.params as { id: string }).id);
    const input = z.object({ favorite: z.boolean() }).parse(req.body);
    const course = (
      await db.query('SELECT data FROM courses WHERE tenant_id=$1 AND id=$2', [a.tenantId, courseId])
    ).rows[0];
    if (!course || !courseVisible(a, course.data)) throw missing();
    if (input.favorite)
      await db.query(
        'INSERT INTO learner_favorites(tenant_id,member_id,course_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [a.tenantId, a.memberId, courseId],
      );
    else
      await db.query('DELETE FROM learner_favorites WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3', [
        a.tenantId,
        a.memberId,
        courseId,
      ]);
    return { ok: true };
  });

  app.put('/api/learn/courses/:id/review', async (req) => {
    const a = requireActor(req);
    const courseId = id.parse((req.params as { id: string }).id);
    const input = z
      .object({
        version: z.number().int().positive(),
        rating: z.number().int().min(1).max(5),
        comment: z.string().trim().max(2000),
      })
      .parse(req.body);
    await accessible(db, a, courseId, input.version);
    if (!(await finished(db, a, courseId, input.version))) throw conflict('完成课程后可提交评价');
    await db.query(
      'INSERT INTO course_reviews(tenant_id,member_id,course_id,version,rating,comment) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,member_id,course_id,version) DO UPDATE SET rating=EXCLUDED.rating,comment=EXCLUDED.comment,updated_at=now()',
      [a.tenantId, a.memberId, courseId, input.version, input.rating, input.comment],
    );
    return { ok: true };
  });

  app.get('/api/learn/courses/:id/reviews', async (req) => {
    const a = requireActor(req);
    const courseId = id.parse((req.params as { id: string }).id);
    const q = pageQuery.parse(req.query);
    const course = (
      await db.query('SELECT data FROM courses WHERE tenant_id=$1 AND id=$2', [a.tenantId, courseId])
    ).rows[0];
    if (!course || !courseVisible(a, course.data)) throw missing();
    const total = (
      await db.query(
        'SELECT count(*)::int AS count FROM course_reviews WHERE tenant_id=$1 AND course_id=$2',
        [a.tenantId, courseId],
      )
    ).rows[0].count;
    const items = (
      await db.query(
        'SELECT r.rating,r.comment,r.version,r.updated_at,m.name FROM course_reviews r JOIN members m ON m.tenant_id=r.tenant_id AND m.id=r.member_id WHERE r.tenant_id=$1 AND r.course_id=$2 ORDER BY r.updated_at DESC,m.id LIMIT $3 OFFSET $4',
        [a.tenantId, courseId, q.limit, q.offset],
      )
    ).rows;
    return { items, total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/learn/notifications/read', async (req) => {
    const a = requireActor(req);
    const { ids } = z.object({ ids: z.array(z.string().min(1).max(160)).max(500) }).parse(req.body);
    await db.transaction(async (tx) => {
      for (const item of ids)
        await tx.query(
          'INSERT INTO notification_reads(tenant_id,member_id,notification_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [a.tenantId, a.memberId, item],
        );
    });
    return { ok: true };
  });

  app.get('/api/learn/leaderboard', async (req) => {
    const a = requireActor(req);
    const rows = (
      await db.query(
        `SELECT m.id,m.name,m.department,(SELECT count(*)::int FROM assignments x WHERE x.tenant_id=m.tenant_id AND x.member_id=m.id AND x.completed_at IS NOT NULL) AS tasks,(SELECT count(*)::int FROM learning_progress p WHERE p.tenant_id=m.tenant_id AND p.member_id=m.id) AS lessons,(SELECT count(*)::int FROM exam_attempts e WHERE e.tenant_id=m.tenant_id AND e.member_id=m.id AND e.passed=TRUE) AS exams FROM members m WHERE m.tenant_id=$1 AND m.active=TRUE ORDER BY tasks DESC,lessons DESC,exams DESC,m.name LIMIT 100`,
        [a.tenantId],
      )
    ).rows;
    return {
      items: rows.map((r, index) => ({ ...r, rank: index + 1, isMe: r.id === a.memberId })),
    };
  });

  app.get('/api/learn/knowledge/:id/download', async (req, reply) => {
    const a = requireActor(req);
    const query = z
      .object({ courseId: id.optional(), version: z.coerce.number().int().positive().optional() })
      .refine(
        (value) => (value.courseId === undefined) === (value.version === undefined),
        '课程与版本须同时提供',
      )
      .parse(req.query);
    const knowledgeId = id.parse((req.params as { id: string }).id);
    const k = (
      await db.query<{
        id: string;
        name: string;
        status: string;
        audience?: unknown;
        file_key?: string | null;
        text_content?: string | null;
      }>('SELECT * FROM knowledge WHERE tenant_id=$1 AND id=$2', [a.tenantId, knowledgeId])
    ).rows[0];
    if (!k) throw missing();
    if (query.courseId !== undefined && query.version !== undefined) {
      const c = await accessible(db, a, query.courseId, query.version);
      if (!c.knowledgeIds.includes(knowledgeId)) throw missing();
    } else if (
      k.status === 'archived' ||
      !(await knowledgeVisible(db, a, {
        id: k.id,
        audience: k.audience as Parameters<typeof knowledgeVisible>[2]['audience'],
      }))
    )
      throw missing();
    reply
      .header('cache-control', 'no-store')
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(k.name)}`);
    return reply.send(
      k.file_key
        ? await readFile(join(config.dataDir, 'files', k.file_key))
        : Buffer.from(k.text_content || ''),
    );
  });
}
