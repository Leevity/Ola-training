import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Course } from '../../shared/domain.ts';
import { courseInput, id, questionInput } from './schemas.ts';
import { getCourse, getKnowledge, iso, knowledgeColumns, mapCourse, mapKnowledge } from './store.ts';
import { requireContent } from './auth.ts';
import { bad, conflict, missing } from './errors.ts';
import type { Actor } from './auth.ts';
import type { Config } from './config.ts';
import type { Database, Queryable } from './db.ts';
import { orgFromRequest } from './orgs.ts';
import { persistCourse } from './admin/courses-tasks.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKnowledge } from './material-parser.ts';

/**
 * 组织端的课程/知识/题库/成员分组读写。
 *
 * 与 `/api/tenants/:tenantId/*` 的区别只有两点：
 *   1. 权限按 `org_members` 判定，平台超管可以进入任一组织；
 *   2. 写操作不再要求 `If-Match` 整库修订号，避免两门课程互相冲突。
 * 组织与租户过渡期同 id，所以底层仍按 tenant_id 读写。
 */
export async function registerOrgContent(app: FastifyInstance, db: Database, config: Config) {
  const route = (path: string) => `/api/orgs/:orgId${path}`;

  // —— 课程 ——
  app.get(route('/courses'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    return {
      items: (
        await db.query<Parameters<typeof mapCourse>[0]>(
          'SELECT * FROM courses WHERE tenant_id=$1 ORDER BY updated_at DESC',
          [orgId],
        )
      ).rows.map(mapCourse),
    };
  });

  app.get(route('/courses/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    return getCourse(db, orgId, resourceId(req));
  });

  app.post(route('/courses'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = courseInput.extend({ publish: z.boolean().default(false) }).parse(req.body);
    return persistCourse(db, actorFor(req.actor!, orgId), req, input, input.id || randomUUID(), true);
  });

  app.put(route('/courses/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = courseInput.extend({ publish: z.boolean().default(false) }).parse(req.body);
    const courseId = resourceId(req);
    return persistCourse(db, actorFor(req.actor!, orgId), req, input, courseId, false);
  });

  for (const action of ['archive', 'restore'] as const)
    app.post(route(`/courses/:id/${action}`), async (req) => {
      const { orgId } = await orgFromRequest(req, db, 'manager');
      const courseId = resourceId(req);
      const course = await getCourse(db, orgId, courseId);
      return auditWrite(
        db,
        req.actor!,
        orgId,
        action === 'archive' ? '归档课程' : '恢复课程',
        course.title,
        async (tx) => {
          if (action === 'archive') {
            const used = (
              await tx.query(
                `SELECT 1 FROM task_items i JOIN tasks t ON t.id=i.task_id AND t.tenant_id=i.tenant_id WHERE i.tenant_id=$1 AND i.course_id=$2 AND t.status='published' LIMIT 1`,
                [orgId, course.id],
              )
            ).rows.length;
            if (used) throw conflict('课程已被已发布任务引用，请先归档对应任务');
            await tx.query(
              "UPDATE courses SET status='archived',updated_at=now() WHERE tenant_id=$1 AND id=$2",
              [orgId, course.id],
            );
            return { ok: true };
          }
          if (course.status !== 'archived') throw bad('课程未归档');
          // 归档前的同一版本可能已冻结在 course_versions，恢复时顺延版本号，避免覆盖历史发布。
          const frozen = (
            await tx.query(
              'SELECT 1 FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3',
              [orgId, course.id, course.version],
            )
          ).rows.length;
          await tx.query(
            "UPDATE courses SET status='draft',version=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2",
            [orgId, course.id, course.version + (frozen ? 1 : 0)],
          );
          return { ok: true };
        },
      );
    });

  app.get(route('/courses/:id/versions'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    const courseId = resourceId(req);
    await getCourse(db, orgId, courseId);
    return {
      items: (
        await db.query(
          'SELECT version,published_at FROM course_versions WHERE tenant_id=$1 AND course_id=$2 ORDER BY version DESC',
          [orgId, courseId],
        )
      ).rows.map((r) => ({ version: r.version, publishedAt: iso(r.published_at) })),
    };
  });

  /** 课程分类是课程上已用过的 `category` 值集合：不做单独表，删除时以是否仍有课程引用为准。 */
  app.get(route('/course-categories'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    const rows = (
      await db.query(
        "SELECT category,count(*)::int AS count FROM courses WHERE tenant_id=$1 AND category<>'' GROUP BY category ORDER BY category",
        [orgId],
      )
    ).rows;
    return { items: rows.map((r) => ({ name: r.category, courses: r.count })) };
  });

  // —— 题库 ——
  app.get(route('/questions'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    const q = z
      .object({
        courseId: id.optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    const params: unknown[] = [orgId];
    let where = 'tenant_id=$1';
    if (q.courseId) {
      params.push(q.courseId);
      where += ` AND course_id=$${params.length}`;
    }
    const total = (await db.query(`SELECT count(*)::int AS count FROM questions WHERE ${where}`, params))
      .rows[0].count;
    const items = (
      await db.query(
        `SELECT data FROM questions WHERE ${where} ORDER BY id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.limit, q.offset],
      )
    ).rows.map((r) => r.data);
    return { items, total, limit: q.limit, offset: q.offset };
  });

  const saveQuestion = async (req: FastifyRequest, create: boolean) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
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
    return auditWrite(db, req.actor!, orgId, '保存试题', input.title, async (tx) => {
      const course = await getCourse(tx, orgId, input.courseId);
      if (course.kind !== 'exam' || course.status === 'archived') throw bad('试题必须属于未归档考试课程');
      const questionId = create ? input.id || randomUUID() : resourceId(req);
      if (create)
        await tx.query('INSERT INTO questions(id,tenant_id,course_id,data) VALUES($1,$2,$3,$4)', [
          questionId,
          orgId,
          course.id,
          JSON.stringify({ ...input, id: questionId }),
        ]);
      else {
        const prior = (
          await tx.query('SELECT course_id FROM questions WHERE tenant_id=$1 AND id=$2', [orgId, questionId])
        ).rows[0];
        if (!prior) throw missing();
        if (prior.course_id !== course.id) throw bad('不能改变试题所属课程');
        await tx.query('UPDATE questions SET data=$1 WHERE tenant_id=$2 AND id=$3', [
          JSON.stringify({ ...input, id: questionId }),
          orgId,
          questionId,
        ]);
      }
      return { id: questionId };
    });
  };
  app.post(route('/questions'), (req) => saveQuestion(req, true));
  app.put(route('/questions/:id'), (req) => saveQuestion(req, false));

  // —— 知识 ——
  app.post(route('/knowledge'), async (req) => {
    // 上传走 `mutate()`，它会对会话里的企业行加锁：这里单独造一份按组织重定向的 actor。
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const file = await req.file();
    if (!file) throw bad('请选择文件');
    const category = z
      .string()
      .trim()
      .min(1)
      .max(80)
      .parse((file.fields.category as { value?: string } | undefined)?.value || '业务资料');
    const buffer = await file.toBuffer();
    const name = file.filename.split(/[\\/]/).pop()!.slice(0, 200);
    const extension = name.split('.').pop()?.toLowerCase();
    const id = randomUUID();
    await mkdir(join(config.dataDir, 'files', orgId), { recursive: true });
    await writeFile(join(config.dataDir, 'files', orgId, id), buffer, { flag: 'wx' });
    return auditWrite(db, req.actor!, orgId, '上传知识文件', name, async (tx) => {
      const row = (
        await tx.query(
          'INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status,text_content,file_key,audience) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
          [
            id,
            orgId,
            name,
            category,
            buffer.length,
            'text/plain',
            extension === 'txt' || extension === 'md' ? 'ready' : 'pending',
            extension === 'txt' || extension === 'md' ? buffer.toString('utf8') : null,
            `${orgId}/${id}`,
            JSON.stringify({ mode: 'members', memberIds: [], departments: [] }),
          ],
        )
      ).rows[0];
      return mapKnowledge(row);
    });
  });

  app.post(route('/knowledge/:id/parse'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    requireContent(req.actor!);
    return parseKnowledge(db, config, req.actor!, orgId, resourceId(req));
  });

  app.get(route('/knowledge'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    const q = z
      .object({
        query: z.string().trim().max(120).optional(),
        status: z.enum(['ready', 'pending', 'parsing', 'failed', 'archived']).optional(),
        category: z.string().trim().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    // 解析中/解析失败是派生状态，与 `/api/tenants/:id/knowledge` 用同一套判断。
    const filters: Record<string, string> = {
      ready: "status='ready'",
      pending: "status='pending' AND parse_error IS NULL",
      parsing: "parse_token IS NOT NULL AND parse_started_at>now()-interval '3 minutes'",
      failed: 'parse_error IS NOT NULL',
      archived: "status='archived'",
    };
    const params: unknown[] = [orgId, q.query ? `%${q.query}%` : null];
    let where = 'tenant_id=$1 AND ($2::text IS NULL OR name ILIKE $2 OR category ILIKE $2)';
    if (q.status) where += ` AND ${filters[q.status]}`;
    if (q.category) {
      params.push(q.category);
      where += ` AND category=$${params.length}`;
    }
    const total = (await db.query(`SELECT count(*)::int AS count FROM knowledge WHERE ${where}`, params))
      .rows[0].count;
    const items = (
      await db.query(
        `SELECT ${knowledgeColumns} FROM knowledge WHERE ${where} ORDER BY updated_at DESC,id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.limit, q.offset],
      )
    ).rows.map(mapKnowledge);
    return { items, total, limit: q.limit, offset: q.offset };
  });

  app.get(route('/knowledge-categories'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    requireContent(req.actor!);
    const rows = (
      await db.query(
        "SELECT category,count(*)::int AS count,count(*) FILTER (WHERE status='ready')::int AS ready FROM knowledge WHERE tenant_id=$1 AND status<>'archived' GROUP BY category ORDER BY category",
        [orgId],
      )
    ).rows;
    return { items: rows.map((r) => ({ name: r.category, files: r.count, ready: r.ready })) };
  });

  for (const action of ['archive', 'restore'] as const)
    app.post(route(`/knowledge/:id/${action}`), async (req) => {
      const { orgId } = await orgFromRequest(req, db, 'manager');
      const knowledgeId = resourceId(req);
      return auditWrite(
        db,
        req.actor!,
        orgId,
        action === 'archive' ? '归档文件' : '恢复文件',
        knowledgeId,
        async (tx) => {
          const current = await getKnowledge(tx, orgId, knowledgeId);
          if (action === 'archive') {
            // 仍有未归档课程引用时不能归档，否则课程发布版本会指向看不见的资料。
            const used = (
              await tx.query(
                "SELECT 1 FROM course_knowledge ck JOIN courses c ON c.id=ck.course_id AND c.tenant_id=ck.tenant_id WHERE ck.tenant_id=$1 AND ck.knowledge_id=$2 AND c.status<>'archived' LIMIT 1",
                [orgId, current.id],
              )
            ).rows.length;
            if (used) throw conflict('文件已被课程引用，请先解除关联');
          }
          await tx.query('UPDATE knowledge SET status=$1,updated_at=now() WHERE tenant_id=$2 AND id=$3', [
            action === 'archive' ? 'archived' : current.text_content !== null ? 'ready' : 'pending',
            orgId,
            current.id,
          ]);
          return { ok: true };
        },
      );
    });

  /** 改名与改分类：归档资料不允许修改，避免解冻前的资料被重新引用。 */
  app.put(route('/knowledge/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = z
      .object({ name: z.string().trim().min(1).max(200), category: z.string().trim().min(1).max(80) })
      .parse(req.body);
    const knowledgeId = resourceId(req);
    return auditWrite(db, req.actor!, orgId, '编辑知识文件', input.name, async (tx) => {
      const updated = await tx.query(
        "UPDATE knowledge SET name=$1,category=$2,updated_at=now() WHERE tenant_id=$3 AND id=$4 AND status<>'archived' RETURNING *",
        [input.name, input.category, orgId, knowledgeId],
      );
      if (!updated.rows.length) throw missing();
      return mapKnowledge(updated.rows[0]);
    });
  });
}

/** `mutate()` 以 `a.tenantId` 写审计与修订号：组织端路由按 URL 里的组织重定向这两个字段。 */
const actorFor = (a: Actor, orgId: string): Actor => ({
  ...a,
  tenantId: orgId,
  memberId: a.memberships?.find((m) => m.orgId === orgId)?.memberId ?? a.memberId,
});

/** 组织端写操作只写审计，不推进整库修订号：`If-Match` 冲突在多页面并发时没有意义。 */
async function auditWrite<T>(
  db: Database,
  a: Actor,
  orgId: string,
  action: string,
  target: string,
  fn: (tx: Queryable) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    const result = await fn(tx);
    await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
      randomUUID(),
      orgId,
      a.accountId,
      action,
      target.slice(0, 1000),
    ]);
    return result;
  });
}

const resourceId = (req: FastifyRequest) => id.parse((req.params as { id: string }).id);
const unique = (values: unknown[]) => new Set(values).size === values.length;

/** 供概览页使用的课程数量最小的形态。 */
export type OrgCourseSummary = Pick<Course, 'id' | 'title' | 'kind' | 'status'>;
