import type { FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import type { Database } from './db.ts';
import { registerCourseAdmin, registerTaskAdmin } from './admin/courses-tasks.ts';
import { registerKnowledgeAdmin } from './admin/knowledge.ts';
import { registerMemberAdmin } from './admin/members.ts';
import { registerOverviewAdmin } from './admin/overview.ts';
import { registerQuestionAdmin } from './admin/questions.ts';

/**
 * 租户管理端路由的注册入口：`app.ts` 只调这一个函数，具体路由按资源放在 `admin/` 下。
 *
 * 拆分前这里是 23 KB 的单文件，而 `admin/courses-tasks.ts` 里还压着同一批课程/任务路由的
 * 另一份实现——它从未被注册过，于是「改了一处、另一处静默不变」：`courses/:id` 线上用
 * `requireStaff`、那份用 `requireAdmin`；任务写入线上走 `tasks-shared.ts`、那份自带一份
 * `writeTask`。现在按资源拆开，URL、权限与写入语义一律按线上那份保留，同一份路由只留一处实现。
 */
export async function registerAdmin(app: FastifyInstance, db: Database, config: Config) {
  await registerOverviewAdmin(app, db);
  await registerCourseAdmin(app, db);
  await registerTaskAdmin(app, db);
  await registerMemberAdmin(app, db);
  await registerKnowledgeAdmin(app, db, config);
  await registerQuestionAdmin(app, db);
}
