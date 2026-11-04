// P0 验收：空库首启必须要求环境变量、且不写凭据文件；带变量时只建一个账号与一个租户。
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { testDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { readConfig } from '../src/config.ts';

const dir = await mkdtemp(join(tmpdir(), 'ola-p0-acceptance-'));
const store = await testDatabase(dir);
try {
  {
    const saved = {
      email: process.env.BOOTSTRAP_ADMIN_EMAIL,
      password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
    };
    delete process.env.BOOTSTRAP_ADMIN_EMAIL;
    delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
    const config = readConfig();
    assert.equal(config.adminEmail, '');
    const db = await store.open();
    try {
      await assert.rejects(() => initialize(db, config), /BOOTSTRAP_ADMIN_EMAIL/);
    } finally {
      await db.close();
    }
    const entries = await readdir(dir, { recursive: true });
    assert.ok(!entries.some((name) => String(name).includes('bootstrap-credentials')));
    if (saved.email !== undefined) process.env.BOOTSTRAP_ADMIN_EMAIL = saved.email;
    if (saved.password !== undefined) process.env.BOOTSTRAP_ADMIN_PASSWORD = saved.password;
  }

  {
    process.env.BOOTSTRAP_ADMIN_EMAIL = 'first-admin@example.com';
    process.env.BOOTSTRAP_ADMIN_PASSWORD = 'Acceptance-Only!2026';
    const config = readConfig();
    const db = await store.open();
    try {
      await initialize(db, config);
      await initialize(db, config); // 重启：已有账号即早退，迁移幂等
      const accounts = await db.query('SELECT id,email FROM accounts');
      assert.equal(accounts.rows.length, 1);
      assert.equal(accounts.rows[0].email, 'first-admin@example.com');
      const tenants = await db.query('SELECT id,name FROM tenants');
      assert.deepEqual(
        tenants.rows.map((row) => row.id),
        ['default'],
      );
      for (const table of ['courses', 'tasks', 'knowledge', 'questions', 'members'])
        assert.equal(
          Number((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n),
          table === 'members' ? 1 : 0,
          table,
        );
      const audit = await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE '%示例%'");
      assert.equal(Number(audit.rows[0].n), 0);
      const versions = (await db.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(
        (r) => r.version,
      );
      assert.ok(versions.length >= 9 && versions.every((v, i) => v === i + 1), String(versions));
      const settings = await db.query("SELECT settings FROM tenants WHERE id='default'");
      assert.deepEqual(settings.rows[0].settings, {});
      const flag = await db.query('SELECT must_change_password FROM accounts');
      assert.equal(flag.rows[0].must_change_password, false);
      // 首启建号必须同步长出组织与组织成员：缺了它们，全新环境的 `/api/orgs/:orgId` 首启即 404，
      // 管理端新工作台看不到组织，个人注册后也进不去任何组织。
      const orgs = await db.query('SELECT id,code,status,owner_account_id FROM organizations ORDER BY id');
      assert.deepEqual(
        orgs.rows.map((row) => row.id),
        ['default'],
        'default 企业应有同 id 的组织',
      );
      assert.match(String(orgs.rows[0].code), /^[A-Z0-9]{3,}$/, '回填的组织编号沿用 013 的派生方式');
      assert.ok(!/^OLA-/.test(String(orgs.rows[0].code)), '回填不占用平台审核用的 OLA-0001 起序列');
      assert.equal(orgs.rows[0].status, 'active');
      assert.ok(orgs.rows[0].owner_account_id, '组织 owner 应回填为首启管理员');
      const orgMembers = await db.query(
        "SELECT role FROM org_members WHERE org_id='default' AND status='active'",
      );
      assert.deepEqual(
        orgMembers.rows.map((row) => row.role),
        ['owner'],
      );
      // 修复路径：早先版本先迁移后建号，已有库可能永远缺组织行；重启时必须补上。
      await db.query("INSERT INTO tenants(id,name,short_name) VALUES('late','迟到企业','迟到')");
      await initialize(db, config);
      const repaired = await db.query("SELECT id FROM organizations WHERE id='late'");
      assert.equal(repaired.rows.length, 1, '重启应补建缺失的组织');
    } finally {
      await db.close();
    }
    const entries = await readdir(dir, { recursive: true });
    assert.ok(!entries.some((name) => String(name).includes('bootstrap-credentials')));
  }
  console.log(
    'P0 验收通过：空库首启需环境变量、无凭据文件、单租户单账号、组织与成员关系同步建齐、迁移 1..9 连续',
  );
} finally {
  await store.dispose();
  await rm(dir, { recursive: true, force: true });
}
