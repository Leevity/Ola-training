// P6 验收：迁移 009 在含演示数据的库上执行一次即清空演示租户，且重复启动不报错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import type { Config } from '../src/config.ts';

const preP009 = [
  '001_initial.sql',
  '002_learner_portal.sql',
  '003_ai_provider.sql',
  '004_authoring.sql',
  '005_classroom_runtime.sql',
  '006_content_audience.sql',
  '007_exam_answers_revision.sql',
  '008_course_assets.sql',
];

/** 与 bootstrap 相同的执行器：按 ASCII 分号切句，逐条执行。 */
async function applyMigrations(target: Database, names: string[]) {
  for (const name of names) {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    for (const statement of sql
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean))
      await target.query(statement);
  }
}

/** 009 之前的演示数据：两家演示租户，一家真实租户作为对照。 */
async function seedLegacyRows(target: Database, tenants: string[]) {
  for (const [id, name] of tenants.map((id) => [id, `${id} 企业`] as const))
    await target.query(
      "INSERT INTO tenants(id,name,short_name,description,departments) VALUES($1,$2,$2,'','[\"市场部\"]')",
      [id, name],
    );
  for (const tenant of tenants) {
    const account = `${tenant}-owner@example.com`;
    await target.query('INSERT INTO accounts(id,email,password_hash) VALUES($1,$1,$2)', [account, 'x']);
    await target.query(
      'INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [`${tenant}-m0`, tenant, account, `${tenant} 成员`, `E-${tenant}`, '市场部', '学员'],
    );
    await target.query(
      "INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data) VALUES($1,$2,'演示课程','learn','客户服务','published',1,'{}')",
      [`${tenant}-c0`, tenant],
    );
    await target.query(
      "INSERT INTO tasks(id,tenant_id,title,start_date,due_date,status) VALUES($1,$2,'演示任务',CURRENT_DATE,CURRENT_DATE+7,'published')",
      [`${tenant}-t1`, tenant],
    );
    await target.query(
      "INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,'初始化示例数据','课程')",
      [`${tenant}-a1`, tenant, account],
    );
  }
  // 开发期固定邮箱、且没有任何成员关系的孤儿账号：009 必须一并清掉。
  await target.query(
    "INSERT INTO accounts(id,email,password_hash) VALUES('admin@ola.local','admin@ola.local','x')",
  );
}

async function setup(dataDir: string, tenants: string[]) {
  const store = await testDatabase(dataDir);
  const db = await store.open();
  await applyMigrations(db, preP009);
  await seedLegacyRows(db, tenants);
  return { store, db };
}

const config = (dataDir: string): Config => ({
  production: false,
  host: '127.0.0.1',
  port: 4190,
  origin: 'http://127.0.0.1:4180',
  dataDir,
  adminEmail: 'migration-root@test.local',
  adminPassword: 'Migration-Root!2026',
  sessionHours: 12,
});

test('迁移 009 清空演示租户、保留其他租户，重复启动幂等', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'ola-migration-'));
  const { store, db } = await setup(rootDir, ['fujian', 'haichuan', 'keepco']);
  try {
    assert.equal(
      Number(
        (await db.query("SELECT count(*)::int AS n FROM courses WHERE tenant_id IN ('fujian','haichuan')"))
          .rows[0].n,
      ),
      2,
    );

    await initialize(db, config(rootDir));

    const tenants = (await db.query('SELECT id FROM tenants ORDER BY id')).rows.map((row) => row.id);
    assert.ok(!tenants.includes('fujian') && !tenants.includes('haichuan'), String(tenants));
    assert.ok(tenants.includes('keepco'), String(tenants));

    for (const table of [
      'courses',
      'course_versions',
      'tasks',
      'task_items',
      'assignments',
      'members',
      'audit_logs',
    ])
      assert.equal(
        Number(
          (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id IN ('fujian','haichuan')`))
            .rows[0].n,
        ),
        0,
        `${table} 仍有演示数据`,
      );

    // 非演示租户的业务数据与账号不受影响。
    assert.equal(
      Number((await db.query("SELECT count(*)::int AS n FROM courses WHERE tenant_id='keepco'")).rows[0].n),
      1,
    );
    const emails = (await db.query('SELECT email FROM accounts ORDER BY email')).rows.map((row) => row.email);
    assert.deepEqual(emails, ['keepco-owner@example.com']);

    const versions = (await db.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(
      (row) => row.version,
    );
    assert.ok(versions.length >= 9 && versions.every((v, i) => v === i + 1), String(versions));

    // 第二次启动：迁移全部跳过，数据不变，也不抛错。
    const courses = Number((await db.query('SELECT count(*)::int AS n FROM courses')).rows[0].n);
    await initialize(db, config(rootDir));
    assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM courses')).rows[0].n), courses);
    assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n), 1);
  } finally {
    await db.close();
    await store.dispose();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('只有演示数据的库升级后回到空库语义：清掉孤儿账号并重建唯一管理员', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'ola-migration-demo-'));
  const { store, db } = await setup(rootDir, ['fujian', 'haichuan']);
  try {
    const before = (await db.query('SELECT email FROM accounts ORDER BY email')).rows.map((r) => r.email);
    assert.equal(before.length, 3);

    await initialize(db, config(rootDir));

    const tenants = (await db.query('SELECT id FROM tenants')).rows;
    assert.deepEqual(
      tenants.map((row) => row.id),
      ['default'],
    );
    const accounts = (await db.query('SELECT email FROM accounts')).rows;
    assert.deepEqual(
      accounts.map((row) => row.email),
      ['migration-root@test.local'],
    );
    // 首启管理员仍绑定在 default 租户上，否则登录后选不到企业。
    assert.equal(
      Number(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM members WHERE tenant_id='default' AND account_id IS NOT NULL",
          )
        ).rows[0].n,
      ),
      1,
    );
    assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM courses')).rows[0].n), 0);
  } finally {
    await db.close();
    await store.dispose();
    await rm(rootDir, { recursive: true, force: true });
  }
});
