import type { FastifyInstance } from 'fastify';
import { requireAdmin, requireContent, requireStaff, requireTenant } from '../auth.ts';
import type { Database } from '../db.ts';
import { bootstrap, iso, pageQuery, paged } from '../store.ts';
import { prefix } from './shared.ts';

/**
 * 管理端的概览与只读出口：内容目录、首屏快照、审计流水与管理报表。
 * `/api/bootstrap` 按角色裁剪，未授权的整块数据不能出网关，前端拿不到也就不渲染。
 */
export async function registerOverviewAdmin(app: FastifyInstance, db: Database) {
  app.get(`${prefix}/content-directory`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    return {
      items: (
        await db.query('SELECT id,name,department,active FROM members WHERE tenant_id=$1 ORDER BY name', [
          a.tenantId,
        ])
      ).rows,
    };
  });

  app.get('/api/bootstrap', async (req) => {
    const actor = req.actor!;
    requireStaff(actor);
    const result = await bootstrap(db, actor);
    if (actor.role === '内容作者') {
      result.db.members = [];
      result.db.tasks = [];
      result.db.audit = [];
    }
    if (actor.role === '部门管理员') {
      const own = result.db.members.filter((m) => m.department === actor.department);
      const ids = new Set(own.map((m) => m.id));
      result.db.members = own;
      result.db.tasks = result.db.tasks
        .filter((t) => t.memberIds.some((memberId) => ids.has(memberId)))
        .map((t) => ({
          ...t,
          memberIds: t.memberIds.filter((memberId) => ids.has(memberId)),
          completedMemberIds: t.completedMemberIds.filter((memberId) => ids.has(memberId)),
        }));
      result.db.audit = [];
    }
    return result;
  });

  app.get(`${prefix}/audit`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const q = pageQuery.parse(req.query);
    return paged(
      db,
      'SELECT id,tenant_id AS "tenantId",action,target,created_at FROM audit_logs WHERE tenant_id=$1 ORDER BY created_at DESC,id',
      [a.tenantId],
      q,
      (r) => ({ id: r.id, tenantId: r.tenantId, action: r.action, target: r.target, at: iso(r.created_at) }),
    );
  });

  app.get(`${prefix}/reports`, async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const b = await bootstrap(db, a);
    const published = b.db.tasks.filter((t) => t.status === 'published');
    return {
      courses: b.db.courses.length,
      publishedTasks: published.length,
      assignedMembers: new Set(published.flatMap((t) => t.memberIds)).size,
      completedAssignments: b.db.tasks.reduce((n, t) => n + t.completedMemberIds.length, 0),
      audit: b.db.audit,
    };
  });
}
