import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Database as DomainDatabase } from '../../shared/domain.ts';
import type { Database, Queryable } from './db.ts';
import type { Config } from './config.ts';
import { hashPassword } from './auth.ts';
import { prepareSearch } from './search.ts';

/** 首启建号只创建企业与成员关系，不写入任何演示课程、任务或资料。 */
export function emptyDatabase(): DomainDatabase {
  return {
    schemaVersion: 1,
    tenants: [
      { id: 'default', name: '默认企业', shortName: '默认企业', description: '', departments: ['管理部'] },
    ],
    members: [],
    courses: [],
    tasks: [],
    knowledge: [],
    audit: [],
  };
}

export type InitializeOptions = { seed?: () => DomainDatabase };

/**
 * 组织与成员关系回填（幂等）。
 *
 * 迁移 013 的 `INSERT ... SELECT FROM tenants` 只在迁移那一刻执行，而首启建号是在迁移**之后**
 * 才写入 `tenants`/`members` 的，所以全新数据库会出现「有 `default` 企业、没有 `default` 组织」：
 * 个人空间按 `members` 推导出这份成员关系并把它当组织列出来，点进去 `/api/orgs/:orgId/...` 却全部 404。
 * 这里用与 013 完全相同的映射补三份数据：组织行（编号同样由 md5 派生，**不占用**平台审核用的
 * `OLA-0001` 起序列）、成员关系行、以及 `owner_account_id`。在迁移后与建号后各调用一次——
 * 前者修复按旧顺序启动过的库，后者保证新库首启即完整。
 */
export async function syncOrganizations(db: Queryable) {
  await db.query(
    `INSERT INTO organizations(id,name,code,short_name,industry,description,status,departments,created_at)
     SELECT t.id,t.name,COALESCE(NULLIF(upper(left(md5(t.id),8)),''),'ORG'),t.short_name,'',t.description,'active',t.departments,t.created_at
     FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id=t.id)
     ON CONFLICT DO NOTHING`,
  );
  await db.query(
    `INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status,joined_at)
     SELECT m.id,m.tenant_id,m.account_id,
       CASE m.role WHEN '企业管理员' THEN 'owner' WHEN '部门管理员' THEN 'manager' WHEN '内容作者' THEN 'manager' ELSE 'member' END,
       m.department,m.employee_no,CASE WHEN m.active THEN 'active' ELSE 'inactive' END,now()
     FROM members m
     WHERE m.account_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM organizations o WHERE o.id=m.tenant_id)
       AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id=m.tenant_id AND om.account_id=m.account_id)
     ON CONFLICT DO NOTHING`,
  );
  await db.query(
    `UPDATE organizations o SET owner_account_id=(
       SELECT om.account_id FROM org_members om
       WHERE om.org_id=o.id AND om.role='owner' AND om.status='active'
       ORDER BY om.joined_at LIMIT 1
     ) WHERE o.owner_account_id IS NULL`,
  );
}

export async function initialize(db: Database, config: Config, options: InitializeOptions = {}) {
  const migrations = await Promise.all(
    [
      '001_initial.sql',
      '002_learner_portal.sql',
      '003_ai_provider.sql',
      '004_authoring.sql',
      '005_classroom_runtime.sql',
      '006_content_audience.sql',
      '007_exam_answers_revision.sql',
      '008_course_assets.sql',
      '009_demo_purge_and_password_flag.sql',
      '010_voice.sql',
      '011_auth_lifecycle.sql',
      '012_perf_indexes.sql',
      '013_organizations.sql',
      '014_curriculum.sql',
      '015_ai_generation.sql',
      '016_model_router.sql',
    ].map((name) => readFile(new URL('../migrations/' + name, import.meta.url), 'utf8')),
  );
  await db.transaction(async (tx) => {
    if (db.kind === 'postgres') await tx.query('SELECT pg_advisory_xact_lock(72419001)');
    await tx.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const versions = (await tx.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(
      (r) => r.version,
    );
    if (versions.some((v) => v > migrations.length))
      throw new Error('Database schema is newer than this backend');
    for (const [index, sql] of migrations.entries())
      if (!versions.includes(index + 1))
        for (const statement of sql
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean))
          await tx.query(statement);
  });
  // 检索索引不属于 schema_migrations：PG 上可选，缺失时自动退回 ILIKE，不能因此阻断启动。
  await prepareSearch(db);
  // 已有库可能是在「先迁移、后建号」的旧顺序下启动的，这里先补一次，再决定是否首启建号。
  await syncOrganizations(db);
  if ((await db.query('SELECT id FROM accounts LIMIT 1')).rows.length) return;
  if (!config.adminEmail) throw new Error('First boot requires BOOTSTRAP_ADMIN_EMAIL');
  if (!config.adminPassword)
    throw new Error('First boot requires BOOTSTRAP_ADMIN_PASSWORD (at least 12 characters)');
  const password = config.adminPassword;
  const hash = await hashPassword(password);
  const seed = options.seed?.() ?? emptyDatabase();
  const accountId = randomUUID();
  await db.transaction(async (tx) => {
    if (db.kind === 'postgres') await tx.query('SELECT pg_advisory_xact_lock(72419002)');
    if ((await tx.query('SELECT id FROM accounts LIMIT 1')).rows.length) return false;
    await tx.query(
      'INSERT INTO accounts(id,email,password_hash,platform_admin,must_change_password) VALUES($1,$2,$3,TRUE,$4)',
      [accountId, config.adminEmail.toLowerCase(), hash, config.requirePasswordChange === true],
    );
    for (const t of seed.tenants)
      await tx.query(
        'INSERT INTO tenants(id,name,short_name,description,departments) VALUES($1,$2,$3,$4,$5)',
        [t.id, t.name, t.shortName, t.description, JSON.stringify(t.departments)],
      );
    for (const m of seed.members)
      await tx.query(
        'INSERT INTO members(id,tenant_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [m.id, m.tenantId, m.name, m.employeeNo, m.department, m.role, m.active],
      );
    for (const t of seed.tenants)
      await tx.query(
        'INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [randomUUID(), t.id, accountId, '平台管理员', 'ADMIN', t.departments[0], '企业管理员'],
      );
    for (const c of seed.courses) {
      await tx.query(
        'INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [c.id, c.tenantId, c.title, c.kind, c.category, c.status, c.version, JSON.stringify(c), c.updatedAt],
      );
      if (c.status === 'published')
        await tx.query(
          'INSERT INTO course_versions(tenant_id,course_id,version,content) VALUES($1,$2,$3,$4)',
          [c.tenantId, c.id, c.version, JSON.stringify(c)],
        );
    }
    for (const k of seed.knowledge)
      await tx.query(
        'INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status,text_content) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [k.id, k.tenantId, k.name, k.category, k.size, k.mime, k.status, k.text],
      );
    for (const t of seed.tasks) {
      await tx.query(
        'INSERT INTO tasks(id,tenant_id,title,description,start_date,due_date,status,sequential,assigned_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          t.id,
          t.tenantId,
          t.title,
          t.description,
          t.start,
          t.due,
          t.status,
          t.sequential,
          t.assignedAt || null,
        ],
      );
      for (const [i, courseId] of t.courseIds.entries())
        await tx.query(
          'INSERT INTO task_items(tenant_id,task_id,course_id,course_version,position) VALUES($1,$2,$3,$4,$5)',
          [t.tenantId, t.id, courseId, t.status === 'published' ? 1 : null, i],
        );
      for (const memberId of t.memberIds)
        await tx.query('INSERT INTO assignments(tenant_id,task_id,member_id) VALUES($1,$2,$3)', [
          t.tenantId,
          t.id,
          memberId,
        ]);
    }
    for (const c of seed.courses.filter((c) => c.kind === 'exam')) {
      const questions = [
        {
          id: 'q1',
          type: 'single',
          title: '推荐方案前应先做什么？',
          options: [
            { id: 'A', text: '询问使用场景' },
            { id: 'B', text: '直接介绍全部产品' },
          ],
          answers: ['A'],
          points: 40,
          explanation: '先确认客户需求。',
        },
        {
          id: 'q2',
          type: 'multiple',
          title: '需要了解哪些信息？',
          options: [
            { id: 'A', text: '预算' },
            { id: 'B', text: '使用人数' },
            { id: 'C', text: '手机壳颜色' },
          ],
          answers: ['A', 'B'],
          points: 40,
          explanation: '预算和人数影响方案选择。',
        },
        {
          id: 'q3',
          type: 'fill',
          title: '确认使用场景和______。',
          options: [],
          answers: ['预算'],
          points: 20,
          explanation: '预算是重要约束。',
        },
      ];
      for (const q of questions)
        await tx.query('INSERT INTO questions(id,tenant_id,course_id,data) VALUES($1,$2,$3,$4)', [
          `${c.id}-${q.id}`,
          c.tenantId,
          c.id,
          JSON.stringify({ ...q, id: `${c.id}-${q.id}`, courseId: c.id }),
        ]);
      await tx.query(
        "UPDATE course_versions SET content=jsonb_set(content,'{questions}',$3::jsonb) WHERE tenant_id=$1 AND course_id=$2",
        [
          c.tenantId,
          c.id,
          JSON.stringify(questions.map((q) => ({ ...q, id: `${c.id}-${q.id}`, courseId: c.id }))),
        ],
      );
    }
    // 建号写入的 tenants/members 必须在同一事务里长成组织与组织成员，否则新库首启即缺 `default` 组织。
    await syncOrganizations(tx);
  });
}
