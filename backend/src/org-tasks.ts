import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import { bad, missing } from './errors.ts';
import { orgAudit } from './org.ts';
import { orgFromRequest } from './orgs.ts';
import { id } from './schemas.ts';
import { listTasks } from './store.ts';
import { readTaskReport, sendTaskReportCsv } from './task-reports.ts';
import {
  actorForOrg,
  assertRefs,
  duplicateTask,
  expandGroups,
  persistTask,
  resourceId,
} from './tasks-shared.ts';

const groupInput = z.object({
  name: z.string().trim().min(1).max(40),
  memberIds: z.array(id).max(5000),
});

const templateInput = z.object({
  name: z.string().trim().min(1).max(100),
  data: z.object({
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().max(2000).default(''),
    windowDays: z.number().int().min(1).max(365),
    sequential: z.boolean().default(false),
    courseIds: z.array(id).max(100).default([]),
    groupIds: z.array(id).default([]),
  }),
});

/**
 * 任务管理与成员分组。
 *
 * 分组只影响「选接收人」这一屏：保存时仍展开成逐人 `memberIds`，所以任务发布、可见范围校验、
 * 报表口径与租户端 `/api/tenants/:tenantId/tasks` 完全一致（共用 `tasks-shared.ts`）。
 */
export async function registerOrgTasks(app: FastifyInstance, db: Database) {
  const route = (path: string) => `/api/orgs/:orgId${path}`;
  const actor = (req: FastifyRequest, orgId: string) => actorForOrg(req.actor!, orgId);

  app.get(route('/tasks'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const q = z.object({ status: z.enum(['draft', 'published', 'archived']).optional() }).parse(req.query);
    const items = await listTasks(db, orgId);
    return { items: q.status ? items.filter((t) => t.status === q.status) : items };
  });

  const saveTask = async (req: FastifyRequest, create: boolean) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    // `taskInput` 带 refine，不能 `omit()`：字段与它保持一致，另加分组与发布开关。
    const input = z
      .object({
        id: id.optional(),
        title: z.string().trim().min(1).max(80),
        description: z.string().trim().max(2000),
        start: z.iso.date(),
        due: z.iso.date(),
        sequential: z.boolean(),
        courseIds: z.array(id).max(100),
        memberIds: z.array(id).max(10000).default([]),
        groupIds: z.array(id).max(200).default([]),
        publish: z.boolean().default(false),
      })
      .refine((t) => t.start <= t.due, '截止日期不能早于开始日期')
      .parse(req.body);
    const memberIds = await resolveGroups(db, orgId, input.memberIds, input.groupIds);
    if (input.publish && !memberIds.length) throw bad('发布任务前请选择接收成员或分组');
    const taskId = create ? input.id || randomUUID() : resourceId(req);
    const { groupIds: _groups, publish, ...value } = input;
    return persistTask(db, actor(req, orgId), { ...value, memberIds }, publish, taskId, create);
  };
  app.post(route('/tasks'), (req) => saveTask(req, true));
  app.put(route('/tasks/:id'), (req) => saveTask(req, false));

  for (const action of ['archive', 'restore'] as const)
    app.post(route(`/tasks/:id/${action}`), async (req) => {
      const { orgId } = await orgFromRequest(req, db, 'manager');
      const taskId = resourceId(req);
      return db.transaction(async (tx) => {
        const maybeRestore = action === 'restore';
        const changed = await tx.query(
          `UPDATE tasks SET status=$1 WHERE tenant_id=$2 AND id=$3 AND status=$4 RETURNING id`,
          [maybeRestore ? 'draft' : 'archived', orgId, taskId, maybeRestore ? 'archived' : 'published'],
        );
        if (!changed.rows.length) {
          const exists = (
            await tx.query('SELECT status FROM tasks WHERE tenant_id=$1 AND id=$2', [orgId, taskId])
          ).rows[0];
          if (!exists) throw missing();
          throw bad(maybeRestore ? '只有已归档任务可以恢复为草稿' : '只有已发布任务可以归档');
        }
        await orgAudit(tx, orgId, req.actor!.accountId, maybeRestore ? '恢复任务' : '归档任务', taskId);
        return { ok: true };
      });
    });

  app.post(route('/tasks/:id/duplicate'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = z.object({ title: z.string().trim().max(100).optional() }).parse(req.body ?? {});
    const copy = await duplicateTask(db, actor(req, orgId), resourceId(req), input.title);
    await db.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
      randomUUID(),
      orgId,
      req.actor!.accountId,
      '复制任务',
      String(copy?.title ?? ''),
    ]);
    return copy;
  });

  // —— 任务报表：与租户端共用读取与 CSV 拼接，「完成数」口径完全一致 ——
  const report = async (req: FastifyRequest, exporting: boolean) => {
    const { orgId } = await orgFromRequest(req, db);
    const pagination = exporting
      ? { limit: 10000, offset: 0 }
      : z
          .object({
            limit: z.coerce.number().int().min(1).max(100).default(30),
            offset: z.coerce.number().int().min(0).max(100000).default(0),
          })
          .parse(req.query);
    return readTaskReport(db, actor(req, orgId), resourceId(req), pagination, exporting);
  };
  app.get(route('/tasks/:id/report'), (req) => report(req, false));
  app.get(route('/tasks/:id/export'), async (req, reply) =>
    sendTaskReportCsv(reply, await report(req, true)),
  );

  // —— 任务模板：只存编排骨架（天数/课程/分组），使用时再展开成具体日期与成员 ——
  app.get(route('/task-templates'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const rows = (
      await db.query('SELECT * FROM task_templates WHERE tenant_id=$1 ORDER BY created_at DESC', [orgId])
    ).rows;
    return { items: rows.map(mapTemplate) };
  });
  app.post(route('/task-templates'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = templateInput.parse(req.body);
    const templateId = randomUUID();
    await db.transaction(async (tx) => {
      await assertRefs(tx, orgId, 'courses', input.data.courseIds);
      for (const groupId of input.data.groupIds)
        if (
          !(await tx.query('SELECT 1 FROM member_groups WHERE tenant_id=$1 AND id=$2', [orgId, groupId])).rows
            .length
        )
          throw bad('成员分组不存在');
      await tx.query('INSERT INTO task_templates(id,tenant_id,name,data) VALUES($1,$2,$3,$4)', [
        templateId,
        orgId,
        input.name,
        JSON.stringify(input.data),
      ]);
      await orgAudit(tx, orgId, req.actor!.accountId, '新建任务模板', input.name);
    });
    return { id: templateId, name: input.name, ...input.data };
  });
  app.delete(route('/task-templates/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const deleted = await db.query('DELETE FROM task_templates WHERE tenant_id=$1 AND id=$2 RETURNING name', [
      orgId,
      resourceId(req),
    ]);
    if (!deleted.rows.length) throw missing();
    await db.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
      randomUUID(),
      orgId,
      req.actor!.accountId,
      '删除任务模板',
      deleted.rows[0].name,
    ]);
    return { ok: true };
  });

  // —— 成员分组 ——
  app.get(route('/member-groups'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const groups = (
      await db.query(
        `SELECT g.id,g.name,g.created_at,COALESCE(json_agg(m.id ORDER BY m.employee_no) FILTER (WHERE m.id IS NOT NULL),'[]') AS member_ids
         FROM member_groups g LEFT JOIN member_group_members gm ON gm.tenant_id=g.tenant_id AND gm.group_id=g.id
         LEFT JOIN members m ON m.tenant_id=gm.tenant_id AND m.id=gm.member_id AND m.active=TRUE
         WHERE g.tenant_id=$1 GROUP BY g.id,g.name,g.created_at ORDER BY g.name`,
        [orgId],
      )
    ).rows.map(mapGroup);
    const total = (
      await db.query('SELECT count(*)::int AS count FROM members WHERE tenant_id=$1 AND active=TRUE', [orgId])
    ).rows[0].count;
    return { items: groups, total };
  });

  app.post(route('/member-groups'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = groupInput.parse(req.body);
    const groupId = randomUUID();
    return db.transaction(async (tx) => {
      await assertRefs(tx, orgId, 'members', input.memberIds);
      await tx.query('INSERT INTO member_groups(id,tenant_id,name) VALUES($1,$2,$3)', [
        groupId,
        orgId,
        input.name,
      ]);
      for (const memberId of input.memberIds)
        await tx.query('INSERT INTO member_group_members(tenant_id,group_id,member_id) VALUES($1,$2,$3)', [
          orgId,
          groupId,
          memberId,
        ]);
      await orgAudit(tx, orgId, req.actor!.accountId, '新建成员分组', input.name);
      return { id: groupId, name: input.name, members: input.memberIds.length, memberIds: input.memberIds };
    });
  });

  app.put(route('/member-groups/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = groupInput.parse(req.body);
    const groupId = resourceId(req);
    return db.transaction(async (tx) => {
      const changed = await tx.query(
        'UPDATE member_groups SET name=$1 WHERE tenant_id=$2 AND id=$3 RETURNING id',
        [input.name, orgId, groupId],
      );
      if (!changed.rows.length) throw missing();
      await assertRefs(tx, orgId, 'members', input.memberIds);
      await tx.query('DELETE FROM member_group_members WHERE tenant_id=$1 AND group_id=$2', [orgId, groupId]);
      for (const memberId of input.memberIds)
        await tx.query('INSERT INTO member_group_members(tenant_id,group_id,member_id) VALUES($1,$2,$3)', [
          orgId,
          groupId,
          memberId,
        ]);
      await orgAudit(tx, orgId, req.actor!.accountId, '更新成员分组', input.name);
      return { id: groupId, name: input.name, members: input.memberIds.length, memberIds: input.memberIds };
    });
  });

  app.delete(route('/member-groups/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const groupId = resourceId(req);
    return db.transaction(async (tx) => {
      const group = (
        await tx.query('SELECT name FROM member_groups WHERE tenant_id=$1 AND id=$2', [orgId, groupId])
      ).rows[0];
      if (!group) throw missing();
      await tx.query('DELETE FROM member_groups WHERE tenant_id=$1 AND id=$2', [orgId, groupId]);
      await orgAudit(tx, orgId, req.actor!.accountId, '删除成员分组', group.name);
      return { ok: true };
    });
  });
}

/** 分组与显式成员合并：停用成员不进新的分配，分组为空时发布会在保存处被拦下。 */
async function resolveGroups(db: Database, orgId: string, memberIds: string[], groupIds: string[]) {
  if (!groupIds.length) return [...new Set(memberIds)];
  const fromGroups = await expandGroups(db, orgId, groupIds);
  return [...new Set([...memberIds, ...fromGroups])];
}

const mapGroup = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  members: (r.member_ids as string[]).length,
  memberIds: r.member_ids as string[],
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
});

const mapTemplate = (r: Record<string, any>) => ({ id: r.id, name: r.name, ...r.data });
