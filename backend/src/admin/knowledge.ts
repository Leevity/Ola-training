import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../auth.ts';
import { requireContent, requireTenant } from '../auth.ts';
import type { Database } from '../db.ts';
import { bad, conflict, missing } from '../errors.ts';
import type { Config } from '../config.ts';
import { bodyValue, audienceSchema, fieldValue } from '../schemas.ts';
import { validateAudience } from '../content-access.ts';
import { sameAudience, enterpriseAudience } from '../../../shared/audience.ts';
import { getKnowledge, knowledgeColumns, mapKnowledge, mutate, pageQuery, paged } from '../store.ts';
import { prefix, resourceId } from './shared.ts';

/** 知识文件上传：租户端与组织端共用；解析结果由 `/parse` 接口异步补写。 */
export async function uploadKnowledge(
  req: FastifyRequest,
  db: Database,
  config: Config,
  a: Actor,
  tenantId: string,
) {
  const file = await req.file();
  if (!file) throw missing();
  const buffer = await file.toBuffer();
  const name = file.filename.split(/[\\/]/).pop()!.slice(0, 200);
  const extension = name.split('.').pop()?.toLowerCase();
  if (!extension || !['pdf', 'docx', 'pptx', 'txt', 'md'].includes(extension))
    throw bad('仅支持PDF、DOCX、PPTX、TXT、MD');
  if (extension === 'pdf' && !buffer.subarray(0, 5).equals(Buffer.from('%PDF-')))
    throw bad('PDF文件格式不正确');
  if (['docx', 'pptx'].includes(extension) && buffer.subarray(0, 2).toString() !== 'PK')
    throw bad('Office文件格式不正确');
  const category = z
    .string()
    .trim()
    .min(1)
    .max(80)
    .parse(fieldValue(file.fields, 'category') || '业务资料');
  const fileId = randomUUID();
  const key = `${tenantId}/${fileId}`;
  const filename = join(config.dataDir, 'files', key);
  await mkdir(join(config.dataDir, 'files', tenantId), { recursive: true });
  let text: string | null = null;
  if (['txt', 'md'].includes(extension)) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw bad('文本文件须为UTF-8编码');
    }
    if (text.length > 500000) throw bad('文本内容不能超过50万字符');
  }
  const mime = (
    {
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      txt: 'text/plain',
      md: 'text/markdown',
    } as Record<string, string>
  )[extension];
  await writeFile(filename, buffer, { flag: 'wx' });
  try {
    return await mutate(db, { ...a, tenantId }, req.headers['if-match'], '上传知识文件', name, async (tx) => {
      await tx.query(
        'INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status,text_content,file_key,sha256,audience) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [
          fileId,
          tenantId,
          name,
          category,
          buffer.length,
          mime,
          text === null ? 'pending' : 'ready',
          text,
          key,
          createHash('sha256').update(buffer).digest('hex'),
          JSON.stringify({ mode: 'members', memberIds: [], departments: [] }),
        ],
      );
      return mapKnowledge(await getKnowledge(tx, tenantId, fileId));
    });
  } catch (e) {
    await unlink(filename).catch(() => {});
    throw e;
  }
}

/** 租户管理端的知识资料路由。 */
export async function registerKnowledgeAdmin(app: FastifyInstance, db: Database, config: Config) {
  app.get(`${prefix}/knowledge`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const q = pageQuery.parse(req.query);
    return paged(
      db,
      `SELECT ${knowledgeColumns} FROM knowledge WHERE tenant_id=$1 ORDER BY updated_at DESC,id`,
      [a.tenantId],
      q,
      mapKnowledge,
    );
  });

  app.post(`${prefix}/knowledge`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    return uploadKnowledge(req, db, config, a, a.tenantId);
  });

  app.get(`${prefix}/knowledge/:id/content`, async (req, reply) => {
    const a = requireTenant(req);
    requireContent(a);
    const k = await getKnowledge(db, a.tenantId, resourceId(req));
    const text = k.text_content ?? '';
    reply.header('cache-control', 'no-store');
    return { id: k.id, name: k.name, status: k.status, text, textLength: text.length };
  });

  app.get(`${prefix}/knowledge/:id/download`, async (req, reply) => {
    const a = requireTenant(req);
    requireContent(a);
    const k = await getKnowledge(db, a.tenantId, resourceId(req));
    const body = k.file_key
      ? await readFile(join(config.dataDir, 'files', k.file_key))
      : Buffer.from(k.text_content || '');
    reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(k.name)}`)
      .header('cache-control', 'no-store');
    return reply.send(body);
  });

  app.put(`${prefix}/knowledge/:id/audience`, async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const audience = audienceSchema.parse(req.body);
    const expectedAudience = audienceSchema.parse(bodyValue(req.body, 'expectedAudience'));
    const knowledgeId = resourceId(req);
    return mutate(db, a, req.headers['if-match'], '设置知识可见范围', knowledgeId, async (tx) => {
      const current = await getKnowledge(tx, a.tenantId, knowledgeId);
      if (current.status === 'archived') throw bad('请先恢复归档资料');
      if (!sameAudience(current.audience || enterpriseAudience(), expectedAudience))
        throw conflict('知识使用范围已被修改，请重新加载范围后核对');
      await validateAudience(tx, a.tenantId, audience);
      await tx.query('UPDATE knowledge SET audience=$1,updated_at=now() WHERE tenant_id=$2 AND id=$3', [
        JSON.stringify(audience),
        a.tenantId,
        knowledgeId,
      ]);
      return mapKnowledge(await getKnowledge(tx, a.tenantId, knowledgeId));
    });
  });

  for (const action of ['archive', 'restore'] as const)
    app.post(`${prefix}/knowledge/:id/${action}`, async (req) => {
      const a = requireTenant(req);
      requireContent(a);
      const knowledgeId = resourceId(req);
      return mutate(
        db,
        a,
        req.headers['if-match'],
        action === 'archive' ? '归档文件' : '恢复文件',
        knowledgeId,
        async (tx) => {
          const k = await getKnowledge(tx, a.tenantId, knowledgeId);
          if (
            action === 'archive' &&
            (
              await tx.query(
                "SELECT 1 FROM course_knowledge ck JOIN courses c ON c.id=ck.course_id AND c.tenant_id=ck.tenant_id WHERE ck.tenant_id=$1 AND ck.knowledge_id=$2 AND c.status<>'archived' LIMIT 1",
                [a.tenantId, k.id],
              )
            ).rows.length
          )
            throw conflict('文件已被课程引用，请先解除关联');
          await tx.query('UPDATE knowledge SET status=$1,updated_at=now() WHERE tenant_id=$2 AND id=$3', [
            action === 'archive' ? 'archived' : k.text_content !== null ? 'ready' : 'pending',
            a.tenantId,
            k.id,
          ]);
          return { ok: true };
        },
      );
    });
}
