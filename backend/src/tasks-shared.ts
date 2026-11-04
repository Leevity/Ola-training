import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { validateTask, type Member } from '../../shared/domain.ts';
import { requireTenant, type Actor } from './auth.ts';
import { courseVisible } from './content-access.ts';
import type { Database, Queryable } from './db.ts';
import { bad, conflict, missing } from './errors.ts';
import { reconcileTaskAssignments } from './learning/index.ts';
import { id, taskInput } from './schemas.ts';
import { listTasks, mapCourse } from './store.ts';

/**
 * 任务的保存与勿复制：租户端与组织端共用同一套写入。
 * 组织端只额外校验 org_members，其余（发布门槛、可见范围、冻结版本）完全一致。
 */
export type TaskSaveLevel = 'tenant' | 'org';

/**
 * 复制任务用的宽松解析：`taskInput` 的 `id` 不接受 UUID，复制时只借它做日期规范化与校验。
 * 与 `taskInput` 的字段和 refine 保持一致。
 */
const broadTaskInput = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().max(2000),
    start: z.iso.date(),
    due: z.iso.date(),
    sequential: z.boolean(),
    courseIds: z.array(id).max(100),
    memberIds: z.array(id).max(10000),
  })
  .refine((t) => t.start <= t.due, '截止日期不能早于开始日期');

/** 保存草稿或发布任务；`taskId` 已确定，调用方负责权限与调用上下文。 */
export async function persistTask(
  db: Database,
  a: Actor,
  input: z.infer<typeof taskInput>,
  publish: boolean,
  taskId: string,
  create: boolean,
) {
  return db.transaction((tx) => writeTask(tx, a, input, publish, taskId, create));
}

/** `persistTask` 的事务体：复制任务等已有事务的调用方直接复用，避免事务嵌套。 */
export async function writeTask(
  tx: Queryable,
  a: Actor,
  input: z.infer<typeof taskInput>,
  publish: boolean,
  taskId: string,
  create: boolean,
) {
  const prior = (await tx.query('SELECT * FROM tasks WHERE tenant_id=$1 AND id=$2', [a.tenantId, taskId]))
    .rows[0];
  if (create && prior) throw conflict('任务ID已存在');
  if (!create && !prior) throw missing();
  if (prior && prior.status !== 'draft') throw bad('已发布或已归档任务不可原地修改，请复制新任务');
  // 先查课程归属：不存在/跨企业的引用要报「关联记录不存在」，不能落到下面先报成员错误。
  await assertRefs(tx, a.tenantId, 'courses', input.courseIds);
  await assertRefs(tx, a.tenantId, 'members', input.memberIds);
  const courses = (await tx.query('SELECT * FROM courses WHERE tenant_id=$1', [a.tenantId])).rows.map(
    mapCourse,
  );
  const members = (
    await tx.query('SELECT id,tenant_id,active,department FROM members WHERE tenant_id=$1', [a.tenantId])
  ).rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    active: r.active,
    department: r.department,
  })) as Member[];
  const error = validateTask(
    { ...input, id: taskId, tenantId: a.tenantId, status: 'draft', snapshot: [], completedMemberIds: [] },
    courses,
    members,
    publish,
  );
  if (error) throw bad(error);
  if (publish)
    for (const courseId of input.courseIds)
      for (const memberId of input.memberIds) {
        const course = courses.find((c) => c.id === courseId)!;
        const member = members.find((m) => m.id === memberId)!;
        if (!courseVisible({ ...a, memberId: member.id, department: member.department }, course))
          throw bad('任务接收成员不在课程可见范围内');
      }
  const status = publish ? 'published' : 'draft';
  await tx.query(
    `INSERT INTO tasks(id,tenant_id,title,description,start_date,due_date,sequential,status,assigned_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,description=EXCLUDED.description,start_date=EXCLUDED.start_date,due_date=EXCLUDED.due_date,sequential=EXCLUDED.sequential,status=EXCLUDED.status,assigned_at=EXCLUDED.assigned_at WHERE tasks.tenant_id=EXCLUDED.tenant_id`,
    [
      taskId,
      a.tenantId,
      input.title,
      input.description,
      input.start,
      input.due,
      input.sequential,
      status,
      publish ? new Date() : null,
    ],
  );
  if (!(await tx.query('SELECT 1 FROM tasks WHERE id=$1 AND tenant_id=$2', [taskId, a.tenantId])).rows.length)
    throw conflict('无法创建任务');
  await tx.query('DELETE FROM task_items WHERE tenant_id=$1 AND task_id=$2', [a.tenantId, taskId]);
  await tx.query('DELETE FROM assignments WHERE tenant_id=$1 AND task_id=$2', [a.tenantId, taskId]);
  for (const [position, courseId] of input.courseIds.entries()) {
    const c = courses.find((x) => x.id === courseId)!;
    await tx.query(
      'INSERT INTO task_items(tenant_id,task_id,course_id,course_version,position) VALUES($1,$2,$3,$4,$5)',
      [a.tenantId, taskId, courseId, publish ? c.version : null, position],
    );
  }
  for (const memberId of input.memberIds)
    await tx.query('INSERT INTO assignments(tenant_id,task_id,member_id) VALUES($1,$2,$3)', [
      a.tenantId,
      taskId,
      memberId,
    ]);
  if (publish) await reconcileTaskAssignments(tx, a.tenantId, taskId);
  return (await listTasks(tx, a.tenantId)).find((t) => t.id === taskId);
}

/** 复制任务：新任务始终是草稿，课程与接收人原样带过来，发布后再单独校验可见范围。 */
export async function duplicateTask(db: Database, a: Actor, sourceId: string, title?: string) {
  // 直接开事务并复用 `writeTask`：嵌套 `db.transaction` 在 PGlite 下会互锁。
  return db.transaction(async (tx) => {
    const source = (
      await tx.query('SELECT * FROM tasks WHERE tenant_id=$1 AND id=$2', [a.tenantId, sourceId])
    ).rows[0];
    if (!source) throw missing();
    const courseIds = (
      await tx.query('SELECT course_id FROM task_items WHERE tenant_id=$1 AND task_id=$2 ORDER BY position', [
        a.tenantId,
        sourceId,
      ])
    ).rows.map((r) => r.course_id);
    const memberIds = (
      await tx.query('SELECT member_id FROM assignments WHERE tenant_id=$1 AND task_id=$2', [
        a.tenantId,
        sourceId,
      ])
    ).rows.map((r) => r.member_id);
    const copyFields = broadTaskInput.parse({
      id: randomUUID(),
      title: (title?.trim() || `${source.title} 副本`).slice(0, 100),
      description: source.description,
      start: dayText(source.start_date),
      due: dayText(source.due_date),
      sequential: source.sequential,
      courseIds,
      memberIds,
    });
    return writeTask(tx, a, copyFields, false, copyFields.id, true);
  });
}

/** 数据库里的 DATE 可能已经带上时区后缀，复制前统一成 `YYYY-MM-DD`。 */
const dayText = (value: unknown) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

/**
 * 按成员分组展开接收人：分组不改变分配语义，保存时仍展开成逐人 `memberIds`。
 * 停用成员不进入新的分配。
 */ export async function expandGroups(tx: Queryable, tenantId: string, groupIds: string[]) {
  if (!groupIds.length) return [];
  const rows = (
    await tx.query(
      `SELECT DISTINCT gmm.member_id FROM member_group_members gmm JOIN members m ON m.tenant_id=gmm.tenant_id AND m.id=gmm.member_id
       WHERE gmm.tenant_id=$1 AND gmm.group_id=ANY($2::text[]) AND m.active=TRUE ORDER BY gmm.member_id`,
      [tenantId, groupIds],
    )
  ).rows;
  return rows.map((r) => r.member_id as string);
}

/** 任务接收人 = 显式成员 ∪ 分组展开成员；返回去重后的稳定顺序。 */
export async function resolveRecipients(
  tx: Queryable,
  tenantId: string,
  memberIds: string[],
  groupIds: string[],
) {
  const fromGroups = await expandGroups(tx, tenantId, groupIds);
  return [...new Set([...memberIds, ...fromGroups])];
}

export const resourceId = (req: FastifyRequest) => id.parse((req.params as { id: string }).id);

/** 组织端把 `Actor` 的租户/成员/角色重定向到 URL 里的组织，任务写入与可见范围校验都据此判定。 */
export const actorForOrg = (a: Actor, orgId: string): Actor => {
  const membership = a.memberships?.find((m) => m.orgId === orgId);
  return {
    ...a,
    tenantId: orgId,
    memberId: membership?.memberId ?? (a.sessionTenantId === orgId ? a.memberId : ''),
    department: membership?.department ?? a.department,
    role:
      membership?.role === 'owner'
        ? '企业管理员'
        : membership?.role === 'manager'
          ? '部门管理员'
          : membership?.role === 'member'
            ? '学员'
            : a.role,
  };
};

export async function assertRefs(
  tx: Queryable,
  tenantId: string,
  table: 'courses' | 'members' | 'knowledge',
  ids: string[],
) {
  if (new Set(ids).size !== ids.length) throw bad('关联记录不能重复');
  for (const ref of ids)
    if (!(await tx.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2`, [tenantId, ref])).rows.length)
      throw bad('关联记录不存在或不属于本企业');
}

export { requireTenant };
