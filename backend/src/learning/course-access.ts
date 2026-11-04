import type { Task } from '../../../shared/domain.ts';
import type { Actor } from '../auth.ts';
import { courseVisible } from '../content-access.ts';
import type { Queryable } from '../db.ts';
import { HttpError, missing } from '../errors.ts';
import { mapTasks } from '../store.ts';
import type {
  CourseContent,
  CoursePolicy,
  CourseRecord,
  CourseRow,
  ExamAttemptRow,
  LearnerTaskCourse,
  TrainingSessionRow,
} from './types.ts';

type VersionRow = { content: CourseContent };

export async function finished(tx: Queryable, a: Actor, courseId: string, version: number): Promise<boolean> {
  const v = (
    await tx.query<VersionRow>(
      'SELECT content FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3',
      [a.tenantId, courseId, version],
    )
  ).rows[0];
  if (!v) return false;
  if (v.content.kind === 'learn') {
    const expected = v.content.lessons.map((l) => l.id);
    const rows = (
      await tx.query<{ lesson_id: string }>(
        'SELECT lesson_id FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4',
        [a.tenantId, a.memberId, courseId, version],
      )
    ).rows;
    return expected.length > 0 && expected.every((lessonId) => rows.some((r) => r.lesson_id === lessonId));
  }
  if (v.content.kind === 'exam')
    return (
      (
        await tx.query(
          'SELECT 1 FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4 AND passed=TRUE LIMIT 1',
          [a.tenantId, a.memberId, courseId, version],
        )
      ).rows.length > 0
    );
  return (
    (
      await tx.query(
        "SELECT 1 FROM training_sessions WHERE tenant_id=$1 AND member_id=$2 AND course_id=$3 AND course_version=$4 AND status='completed' LIMIT 1",
        [a.tenantId, a.memberId, courseId, version],
      )
    ).rows.length > 0
  );
}

/** 批量完成判定：五条查询覆盖任意数量的课程版本，替代逐门课调用 `finished()`。 */
export async function finishedMap(
  tx: Queryable,
  a: Actor,
  pairs: { courseId: string; version: number }[],
): Promise<Set<string>> {
  const done = new Set<string>();
  const unique = [...new Map(pairs.map((p) => [`${p.courseId}:${p.version}`, p])).values()];
  if (!unique.length) return done;
  const courseIds = [...new Set(unique.map((p) => p.courseId))];
  const versions = (
    await tx.query<{ course_id: string; version: number; content: CourseContent }>(
      'SELECT course_id,version,content FROM course_versions WHERE tenant_id=$1 AND course_id=ANY($2::text[])',
      [a.tenantId, courseIds],
    )
  ).rows;
  const contentOf = new Map(versions.map((r) => [`${r.course_id}:${Number(r.version)}`, r.content]));
  const progress = new Set(
    (
      await tx.query<{ course_id: string; course_version: number; lesson_id: string }>(
        'SELECT course_id,course_version,lesson_id FROM learning_progress WHERE tenant_id=$1 AND member_id=$2 AND course_id=ANY($3::text[])',
        [a.tenantId, a.memberId, courseIds],
      )
    ).rows.map((r) => `${r.course_id}:${Number(r.course_version)}:${r.lesson_id}`),
  );
  const passed = new Set(
    (
      await tx.query<{ course_id: string; course_version: number }>(
        'SELECT DISTINCT course_id,course_version FROM exam_attempts WHERE tenant_id=$1 AND member_id=$2 AND passed=TRUE AND course_id=ANY($3::text[])',
        [a.tenantId, a.memberId, courseIds],
      )
    ).rows.map((r) => `${r.course_id}:${Number(r.course_version)}`),
  );
  const trained = new Set(
    (
      await tx.query<{ course_id: string; course_version: number }>(
        "SELECT DISTINCT course_id,course_version FROM training_sessions WHERE tenant_id=$1 AND member_id=$2 AND status='completed' AND course_id=ANY($3::text[])",
        [a.tenantId, a.memberId, courseIds],
      )
    ).rows.map((r) => `${r.course_id}:${Number(r.course_version)}`),
  );
  for (const pair of unique) {
    const key = `${pair.courseId}:${pair.version}`;
    const content = contentOf.get(key);
    if (!content) continue;
    if (content.kind === 'learn') {
      if (content.lessons.length && content.lessons.every((lesson) => progress.has(`${key}:${lesson.id}`)))
        done.add(key);
    } else if (content.kind === 'exam') {
      if (passed.has(key)) done.add(key);
    } else if (trained.has(key)) done.add(key);
  }
  return done;
}

type AccessRow = CourseRow;
type AssignmentRow = { task_id: string; position: number; sequential: boolean };

export async function accessible(
  tx: Queryable,
  a: Actor,
  courseId: string,
  version: number,
): Promise<CourseContent> {
  const r = (
    await tx.query<AccessRow>(
      'SELECT v.content,c.status,c.version,c.data FROM course_versions v JOIN courses c ON c.tenant_id=v.tenant_id AND c.id=v.course_id WHERE v.tenant_id=$1 AND v.course_id=$2 AND v.version=$3',
      [a.tenantId, courseId, version],
    )
  ).rows[0];
  if (!r || !courseVisible(a, r.data)) throw missing();
  const assignments = (
    await tx.query<AssignmentRow>(
      `SELECT i.task_id,i.position,t.sequential FROM task_items i JOIN tasks t ON t.tenant_id=i.tenant_id AND t.id=i.task_id JOIN assignments a ON a.tenant_id=i.tenant_id AND a.task_id=i.task_id WHERE i.tenant_id=$1 AND a.member_id=$2 AND i.course_id=$3 AND i.course_version=$4 AND t.status='published' AND t.start_date<=CURRENT_DATE AND t.due_date>=CURRENT_DATE`,
      [a.tenantId, a.memberId, courseId, version],
    )
  ).rows;
  if (!assignments.length) {
    if (r.status !== 'published' || r.version !== version) throw missing();
    return r.content;
  }
  const sequential = assignments.filter((row) => row.sequential && row.position > 0);
  if (!sequential.length) return r.content;
  // 一次取回全部前置课程项，再用批量判定替代逐门前置课程各查一次。
  const preceding = (
    await tx.query<{ task_id: string; course_id: string; course_version: number; position: number }>(
      'SELECT task_id,course_id,course_version,position FROM task_items WHERE tenant_id=$1 AND task_id=ANY($2::text[])',
      [a.tenantId, [...new Set(sequential.map((row) => row.task_id))]],
    )
  ).rows;
  const done = await finishedMap(
    tx,
    a,
    preceding.map((row) => ({ courseId: row.course_id, version: Number(row.course_version) })),
  );
  for (const assignment of sequential) {
    const prior = preceding.filter(
      (row) => row.task_id === assignment.task_id && row.position < assignment.position,
    );
    if (prior.every((row) => done.has(`${row.course_id}:${Number(row.course_version)}`))) return r.content;
  }
  throw new HttpError(403, 'STAGE_LOCKED', '请先完成任务中的前置课程');
}

/**
 * Existing records retain their frozen version across republishing; current ACL still applies.
 */
export async function recordCourse(tx: Queryable, a: Actor, record: CourseRecord): Promise<CourseContent> {
  if (record.tenant_id !== a.tenantId || record.member_id !== a.memberId) throw missing();
  try {
    return await accessible(tx, a, record.course_id, record.course_version);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
  }
  const row = (
    await tx.query<CourseRow>(
      'SELECT v.content,c.status,c.data FROM course_versions v JOIN courses c ON c.tenant_id=v.tenant_id AND c.id=v.course_id WHERE v.tenant_id=$1 AND v.course_id=$2 AND v.version=$3',
      [a.tenantId, record.course_id, record.course_version],
    )
  ).rows[0];
  if (!row || row.status !== 'published' || !courseVisible(a, row.data)) throw missing();
  return row.content;
}

/** 单条集合运算完成本人在期内任务的完成标记，替代「任务数 × 课程数」次逐门判定。 */
export async function updateAssignments(tx: Queryable, a: Actor): Promise<void> {
  await tx.query(
    `UPDATE assignments a SET completed_at=COALESCE(a.completed_at,now()) WHERE a.tenant_id=$1 AND a.member_id=$2
  AND EXISTS(SELECT 1 FROM tasks t WHERE t.tenant_id=a.tenant_id AND t.id=a.task_id AND t.status='published' AND t.start_date<=CURRENT_DATE AND t.due_date>=CURRENT_DATE)
  AND EXISTS(SELECT 1 FROM task_items i WHERE i.tenant_id=a.tenant_id AND i.task_id=a.task_id)
  AND NOT EXISTS(
   SELECT 1 FROM task_items i LEFT JOIN course_versions v ON v.tenant_id=i.tenant_id AND v.course_id=i.course_id AND v.version=i.course_version
   WHERE i.tenant_id=a.tenant_id AND i.task_id=a.task_id AND NOT COALESCE(CASE v.content->>'kind'
    WHEN 'learn' THEN jsonb_array_length(v.content->'lessons')>0 AND NOT EXISTS(
     SELECT 1 FROM jsonb_array_elements(v.content->'lessons') lesson WHERE NOT EXISTS(
      SELECT 1 FROM learning_progress p WHERE p.tenant_id=a.tenant_id AND p.member_id=a.member_id AND p.course_id=i.course_id AND p.course_version=i.course_version AND p.lesson_id=lesson->>'id'))
    WHEN 'exam' THEN EXISTS(SELECT 1 FROM exam_attempts e WHERE e.tenant_id=a.tenant_id AND e.member_id=a.member_id AND e.course_id=i.course_id AND e.course_version=i.course_version AND e.passed=TRUE)
    WHEN 'train' THEN EXISTS(SELECT 1 FROM training_sessions s WHERE s.tenant_id=a.tenant_id AND s.member_id=a.member_id AND s.course_id=i.course_id AND s.course_version=i.course_version AND s.status='completed')
    ELSE FALSE END,FALSE))`,
    [a.tenantId, a.memberId],
  );
}

/**
 * Existing completions count when a task is assigned later to the same immutable course versions.
 */
export async function reconcileTaskAssignments(
  tx: Queryable,
  tenantId: string,
  taskId: string,
): Promise<void> {
  await tx.query(
    `UPDATE assignments a SET completed_at=COALESCE(a.completed_at,now()) WHERE a.tenant_id=$1 AND a.task_id=$2
  AND EXISTS(SELECT 1 FROM task_items i WHERE i.tenant_id=a.tenant_id AND i.task_id=a.task_id)
  AND NOT EXISTS(
   SELECT 1 FROM task_items i LEFT JOIN course_versions v ON v.tenant_id=i.tenant_id AND v.course_id=i.course_id AND v.version=i.course_version
   WHERE i.tenant_id=a.tenant_id AND i.task_id=a.task_id AND NOT COALESCE(CASE v.content->>'kind'
    WHEN 'learn' THEN jsonb_array_length(v.content->'lessons')>0 AND NOT EXISTS(
     SELECT 1 FROM jsonb_array_elements(v.content->'lessons') lesson WHERE NOT EXISTS(
      SELECT 1 FROM learning_progress p WHERE p.tenant_id=a.tenant_id AND p.member_id=a.member_id AND p.course_id=i.course_id AND p.course_version=i.course_version AND p.lesson_id=lesson->>'id'))
    WHEN 'exam' THEN EXISTS(SELECT 1 FROM exam_attempts e WHERE e.tenant_id=a.tenant_id AND e.member_id=a.member_id AND e.course_id=i.course_id AND e.course_version=i.course_version AND e.passed=TRUE)
    WHEN 'train' THEN EXISTS(SELECT 1 FROM training_sessions s WHERE s.tenant_id=a.tenant_id AND s.member_id=a.member_id AND s.course_id=i.course_id AND s.course_version=i.course_version AND s.status='completed')
    ELSE FALSE END,FALSE))`,
    [tenantId, taskId],
  );
}

export const sanitizedCourse = (content: CourseContent) => {
  const { questions, audience: _audience, ...course } = content;
  return { ...course, questionCount: questions?.length || 0 };
};

export const catalogCourse = (content: CourseContent) => {
  const { questions, classroom: _classroom, audience: _audience, ...course } = content;
  return {
    ...course,
    questionCount: questions?.length || 0,
    role: '',
    objective: '',
    rubric: '',
    lessons: course.lessons.map((lesson) => ({ ...lesson, content: '' })),
  };
};

type TaskCourseRow = LearnerTaskCourse;

/**
 * 学员任务视图只取本人相关任务：先按 assignments 缩小任务集合，再取这些任务的课程项与本人分配，
 * 不再把全租户任务读进内存后过滤（大企业下任务数可达数千）。
 */
export async function learnerTasks(tx: Queryable, a: Actor): Promise<Task[]> {
  const allowed = new Set(
    (
      await tx.query<{ id: string; data: CoursePolicy }>('SELECT id,data FROM courses WHERE tenant_id=$1', [
        a.tenantId,
      ])
    ).rows
      .filter((r) => courseVisible(a, r.data))
      .map((r) => r.id),
  );
  const tasks = (
    await tx.query(
      'SELECT t.*,t.start_date::text AS start_text,t.due_date::text AS due_text FROM tasks t JOIN assignments a ON a.tenant_id=t.tenant_id AND a.task_id=t.id WHERE t.tenant_id=$1 AND a.member_id=$2 AND t.status=$3 ORDER BY t.assigned_at DESC NULLS LAST,t.id',
      [a.tenantId, a.memberId, 'published'],
    )
  ).rows;
  const taskIds = tasks.map((t) => t.id);
  const items = taskIds.length
    ? (
        await tx.query(
          'SELECT i.*,v.content FROM task_items i LEFT JOIN course_versions v ON v.tenant_id=i.tenant_id AND v.course_id=i.course_id AND v.version=i.course_version WHERE i.tenant_id=$1 AND i.task_id=ANY($2::text[]) ORDER BY i.position',
          [a.tenantId, taskIds],
        )
      ).rows
    : [];
  const assignments = taskIds.length
    ? (
        await tx.query(
          'SELECT * FROM assignments WHERE tenant_id=$1 AND member_id=$2 AND task_id=ANY($3::text[])',
          [a.tenantId, a.memberId, taskIds],
        )
      ).rows
    : [];
  return mapTasks(a.tenantId, tasks, items, assignments).map((t) => ({
    ...t,
    memberIds: [a.memberId],
    completedMemberIds: t.completedMemberIds.includes(a.memberId) ? [a.memberId] : [],
    snapshot: t.snapshot.map((c: TaskCourseRow) =>
      allowed.has(c.id) ? c : { ...c, title: '内容权限已调整' },
    ),
  }));
}

/** Unused re-exports kept out of the public surface; see `./exam.ts` for the row shapes. */
export type { ExamAttemptRow, TrainingSessionRow };
