import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import { bad, conflict, missing } from './errors.ts';
import { orgAudit } from './org.ts';
import { orgFromRequest } from './orgs.ts';
import { id } from './schemas.ts';
import { iso } from './store.ts';

/** 站内链接只接受 `#/` 相对路径或 https 外链，避免运营位把学员带到 `javascript:` 之类的地址。 */
const href = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (v) => v === '' || v.startsWith('#/') || /^https:\/\//.test(v),
    '链接必须是站内 #/ 路径或 https 地址',
  );

const image = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v.startsWith('/assets/') || /^https:\/\//.test(v), '图片必须是站内 /assets/ 或 https 地址');

export const layoutSchema = z.object({
  banners: z
    .array(
      z.object({
        id: id,
        title: z.string().trim().min(1).max(40),
        sub: z.string().trim().max(60).default(''),
        image,
        href: href.default('#/courses'),
      }),
    )
    .max(10)
    .default([]),
  sections: z
    .array(
      z.object({
        id: id,
        title: z.string().trim().min(1).max(40),
        kind: z.enum(['learn', 'train', 'exam']),
        courseIds: z.array(id).max(24).default([]),
      }),
    )
    .max(5)
    .default([]),
  recommendations: z.array(id).max(20).default([]),
});

export type HomeLayout = z.infer<typeof layoutSchema>;

export const emptyLayout: HomeLayout = { banners: [], sections: [], recommendations: [] };

/** 读布局并附带 revision：客户端带回 `If-Match` 才能提交，冲突时整份文档重来。 */
export async function readHomeLayout(db: Database, orgId: string) {
  const row = (await db.query('SELECT revision,home_layout FROM tenants WHERE id=$1', [orgId])).rows[0];
  if (!row) throw missing();
  const parsed = layoutSchema.safeParse(row.home_layout ?? {});
  return {
    ...(parsed.success ? parsed.data : emptyLayout),
    revision: Number(row.revision),
    configured: Boolean(row.home_layout),
  };
}

/** 学员端首页数据：运营管理配置的轮播/专区/推荐位 + 已发布公告（草稿不下发）。 */
export async function publicHome(db: Database, orgId: string) {
  const layout = await readHomeLayout(db, orgId).catch(() => null);
  const notices = (
    await db.query(
      "SELECT id,title,body,published_at FROM notices WHERE tenant_id=$1 AND status='published' ORDER BY published_at DESC LIMIT 20",
      [orgId],
    )
  ).rows;
  return {
    banners: layout?.banners ?? [],
    sections: layout?.sections ?? [],
    recommendations: layout?.recommendations ?? [],
    notices: notices.map((r) => ({
      id: `notice-${r.id}`,
      title: r.title,
      text: r.body,
      at: iso(r.published_at),
      href: '/messages',
    })),
  };
}

export async function registerOperations(app: FastifyInstance, db: Database) {
  const route = (path: string) => `/api/orgs/:orgId${path}`;

  app.get(route('/home-layout'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    return readHomeLayout(db, orgId);
  });

  app.patch(route('/home-layout'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = layoutSchema.parse(req.body);
    const expected = req.headers['if-match'];
    if (expected === undefined) throw bad('请刷新页面后重试：缺少布局版本号');
    for (const section of input.sections)
      if (section.courseIds.length) {
        const found = await db.query(
          'SELECT count(*)::int AS count FROM courses WHERE tenant_id=$1 AND id=ANY($2::text[])',
          [orgId, section.courseIds],
        );
        if (Number(found.rows[0].count) !== new Set(section.courseIds).size)
          throw bad('专区引用的课程不存在');
      }
    return db.transaction(async (tx) => {
      const current = (
        await tx.query('SELECT revision,home_layout FROM tenants WHERE id=$1 FOR UPDATE', [orgId])
      ).rows[0];
      if (!current) throw missing();
      if (String(expected).replaceAll('"', '') !== String(current.revision))
        throw conflict('首页布局已被其他人修改，请刷新后重新编辑');
      await tx.query('UPDATE tenants SET home_layout=$1,revision=revision+1 WHERE id=$2', [
        JSON.stringify(input),
        orgId,
      ]);
      await orgAudit(tx, orgId, req.actor!.accountId, '更新首页布局', `${input.banners.length} 张轮播`);
      return { ...input, revision: Number(current.revision) + 1, configured: true };
    });
  });

  app.get(route('/notices'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const rows = (
      await db.query(
        "SELECT * FROM notices WHERE tenant_id=$1 AND status<>'archived' ORDER BY created_at DESC LIMIT 200",
        [orgId],
      )
    ).rows;
    return { items: rows.map(mapNotice) };
  });

  const noticeInput = z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(5000).default(''),
    status: z.enum(['draft', 'published']).default('draft'),
  });

  app.post(route('/notices'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = noticeInput.parse(req.body);
    const noticeId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO notices(id,tenant_id,title,body,status,published_at) VALUES($1,$2,$3,$4,$5,$6)',
        [
          noticeId,
          orgId,
          input.title,
          input.body,
          input.status,
          input.status === 'published' ? new Date() : null,
        ],
      );
      await orgAudit(tx, orgId, req.actor!.accountId, '发布站内公告', input.title);
    });
    return { id: noticeId, ...input };
  });

  app.put(route('/notices/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = noticeInput.parse(req.body);
    const noticeId = id.parse((req.params as { id: string }).id);
    return db.transaction(async (tx) => {
      const prior = (
        await tx.query('SELECT status,published_at FROM notices WHERE tenant_id=$1 AND id=$2', [
          orgId,
          noticeId,
        ])
      ).rows[0];
      if (!prior) throw missing();
      const publishedAt = input.status === 'published' ? (prior.published_at ?? new Date()) : null;
      await tx.query(
        'UPDATE notices SET title=$1,body=$2,status=$3,published_at=$4 WHERE tenant_id=$5 AND id=$6',
        [input.title, input.body, input.status, publishedAt, orgId, noticeId],
      );
      await orgAudit(tx, orgId, req.actor!.accountId, '更新站内公告', input.title);
      return { id: noticeId, ...input };
    });
  });

  app.delete(route('/notices/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const noticeId = id.parse((req.params as { id: string }).id);
    const deleted = await db.query(
      "UPDATE notices SET status='archived' WHERE tenant_id=$1 AND id=$2 AND status<>'archived' RETURNING title",
      [orgId, noticeId],
    );
    if (!deleted.rows.length) throw missing();
    await db.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
      randomUUID(),
      orgId,
      req.actor!.accountId,
      '归档站内公告',
      deleted.rows[0].title,
    ]);
    return { ok: true };
  });

  /** 学员端公开读：只返回已发布公告，不暴露草稿；布局为空时前端整块不渲染。 */
  app.get('/api/operations/banners', async (req) => publicHome(db, req.actor!.tenantId));
}

const mapNotice = (r: Record<string, any>) => ({
  id: r.id,
  title: r.title,
  body: r.body,
  status: r.status,
  publishedAt: r.published_at ? iso(r.published_at) : null,
  createdAt: iso(r.created_at),
});
