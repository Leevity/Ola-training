import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireTenant, hashPassword } from '../auth.ts';
import type { Database } from '../db.ts';
import { bad, conflict, forbidden, missing } from '../errors.ts';
import { nextOrgCode } from '../orgs.ts';
import { accountInput, memberInput, tenantInput } from '../schemas.ts';
import { getMember, mapMember, mutate, pageQuery, paged } from '../store.ts';
import { prefix, resourceId } from './shared.ts';

/**
 * 租户管理端的组织架构路由：成员、登录账号、企业设置与平台开通企业。
 * 成员写入同时回写 `org_members`，原因见 `saveMember` 里的注释。
 */
export async function registerMemberAdmin(app: FastifyInstance, db: Database) {
  app.get(`${prefix}/members`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const q = pageQuery.extend({ status: z.enum(['active', 'inactive']).optional() }).parse(req.query);
    const where = q.status === undefined ? '' : ' AND m.active=' + (q.status === 'active');
    return paged(
      db,
      'SELECT m.*,a.email FROM members m LEFT JOIN accounts a ON a.id=m.account_id WHERE m.tenant_id=$1' +
        where +
        ' ORDER BY m.employee_no,m.id',
      [a.tenantId],
      q,
      mapMember,
    );
  });

  const saveMember = async (req: FastifyRequest, create: boolean) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = memberInput.parse(req.body);
    const memberId = create ? input.id || randomUUID() : resourceId(req);
    return mutate(db, a, req.headers['if-match'], '保存成员', input.name, async (tx) => {
      const prior = (
        await tx.query('SELECT * FROM members WHERE tenant_id=$1 AND id=$2', [a.tenantId, memberId])
      ).rows[0];
      if (create && prior) throw conflict('成员ID已存在');
      if (!create && !prior) throw missing();
      const t = (await tx.query('SELECT departments FROM tenants WHERE id=$1', [a.tenantId])).rows[0];
      if (!t.departments.includes(input.department)) throw bad('所属部门不存在');
      if (
        (
          await tx.query('SELECT 1 FROM members WHERE tenant_id=$1 AND employee_no=$2 AND id<>$3', [
            a.tenantId,
            input.employeeNo,
            memberId,
          ])
        ).rows.length
      )
        throw conflict('本企业员工编号已存在');
      if (
        prior?.role === '企业管理员' &&
        prior.account_id &&
        (!input.active || input.role !== '企业管理员')
      ) {
        const admins = (
          await tx.query(
            "SELECT count(*)::int AS count FROM members WHERE tenant_id=$1 AND active=TRUE AND role='企业管理员' AND account_id IS NOT NULL",
            [a.tenantId],
          )
        ).rows[0].count;
        if (admins <= 1) throw conflict('不能停用或降级最后一名可登录企业管理员');
      }
      await tx.query(
        `INSERT INTO members(id,tenant_id,name,employee_no,department,role,active) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,employee_no=EXCLUDED.employee_no,department=EXCLUDED.department,role=EXCLUDED.role,active=EXCLUDED.active WHERE members.tenant_id=EXCLUDED.tenant_id`,
        [memberId, a.tenantId, input.name, input.employeeNo, input.department, input.role, input.active],
      );
      if (!input.active && prior?.account_id)
        await tx.query('DELETE FROM sessions WHERE account_id=$1 AND tenant_id=$2', [
          prior.account_id,
          a.tenantId,
        ]);
      // 组织层同步：老表只管 members 的话，被停用的成员在 org_members 里仍是 active，
      // 而 /auth/me 的组织列表、switch-tenant 与 requireTenant 都以成员关系（org_members 优先）为准，
      // 于是「这里已经停用、那里还能进」——与 org.ts 的成员 PUT 互为反向，两张表不能再各写各的。
      if (prior?.account_id)
        await tx.query(
          'UPDATE org_members SET role=$1,department=$2,status=$3 WHERE org_id=$4 AND account_id=$5',
          [
            input.role === '企业管理员' ? 'owner' : input.role === '学员' ? 'member' : 'manager',
            input.department,
            input.active ? 'active' : 'inactive',
            a.tenantId,
            prior.account_id,
          ],
        );
      return getMember(tx, a.tenantId, memberId);
    });
  };
  app.post(`${prefix}/members`, (req) => saveMember(req, true));
  app.put(`${prefix}/members/:id`, (req) => saveMember(req, false));

  app.post(`${prefix}/members/:id/account`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = accountInput.parse(req.body);
    const hash = await hashPassword(input.password);
    const memberId = resourceId(req);
    return mutate(db, a, req.headers['if-match'], '开通登录账号', memberId, async (tx) => {
      const m = (await tx.query('SELECT * FROM members WHERE tenant_id=$1 AND id=$2', [a.tenantId, memberId]))
        .rows[0];
      if (!m) throw missing();
      if (m.account_id) throw conflict('成员已有登录账号');
      if (!m.active) throw bad('请先启用成员');
      if ((await tx.query('SELECT 1 FROM accounts WHERE email=$1', [input.email])).rows.length)
        throw conflict('此邮箱已有账号，请使用其他邮箱');
      const accountId = randomUUID();
      await tx.query('INSERT INTO accounts(id,email,password_hash) VALUES($1,$2,$3)', [
        accountId,
        input.email,
        hash,
      ]);
      await tx.query('UPDATE members SET account_id=$1 WHERE tenant_id=$2 AND id=$3', [
        accountId,
        a.tenantId,
        m.id,
      ]);
      return { email: input.email };
    });
  });

  app.put(`${prefix}/settings`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = tenantInput.parse(req.body);
    return mutate(db, a, req.headers['if-match'], '更新企业设置', input.name, async (tx) => {
      const departments = [...new Set(input.departments)];
      const members = (await tx.query('SELECT department FROM members WHERE tenant_id=$1', [a.tenantId]))
        .rows;
      if (members.some((m) => !departments.includes(m.department)))
        throw conflict('待移除部门仍有成员，请先调整成员部门');
      await tx.query('UPDATE tenants SET name=$1,short_name=$2,description=$3,departments=$4 WHERE id=$5', [
        input.name,
        input.shortName,
        input.description,
        JSON.stringify(departments),
        a.tenantId,
      ]);
      return { ok: true };
    });
  });

  // 平台管理员开通企业：老表 `tenants`/`members` 与组织表 `organizations`/`org_members` 一起写，
  // 否则新企业在 /auth/me 的组织列表里根本不出现。
  app.post('/api/platform/tenants', async (req) => {
    const a = req.actor!;
    if (!a.platformAdmin) throw forbidden();
    const input = tenantInput.parse(req.body);
    const tenantId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO tenants(id,name,short_name,description,departments) VALUES($1,$2,$3,$4,$5)',
        [tenantId, input.name, input.shortName, input.description, JSON.stringify(input.departments)],
      );
      await tx.query(
        'INSERT INTO members(id,tenant_id,account_id,name,employee_no,department,role) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [randomUUID(), tenantId, a.accountId, a.name, 'ADMIN', input.departments[0], '企业管理员'],
      );
      const orgCode = await nextOrgCode(tx);
      await tx.query(
        "INSERT INTO organizations(id,name,code,short_name,industry,description,status,owner_account_id,departments) VALUES($1,$2,$3,$4,'',$5,'active',$6,$7)",
        [
          tenantId,
          input.name,
          orgCode,
          input.shortName,
          input.description,
          a.accountId,
          JSON.stringify(input.departments),
        ],
      );
      await tx.query(
        "INSERT INTO org_members(id,org_id,account_id,role,department,employee_no,status) VALUES($1,$2,$3,'owner',$4,'ADMIN','active')",
        [randomUUID(), tenantId, a.accountId, input.departments[0]],
      );
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        randomUUID(),
        tenantId,
        a.accountId,
        '开通企业',
        input.name,
      ]);
    });
    return { id: tenantId };
  });
}
