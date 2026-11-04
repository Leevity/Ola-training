import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../auth.ts';
import { courseVisible, knowledgeVisible } from '../content-access.ts';
import type { Database } from '../db.ts';
import { conflict, missing } from '../errors.ts';
import { personalLearningAnswer } from '../assistant-learning.ts';
import type { CoursePolicy } from '../learning/types.ts';
import { id } from '../schemas.ts';
import { filterAssistantResult, requireActor } from './helpers.ts';
import { pageQuery } from '../store.ts';

const sessionId = (req: { params: unknown }) => id.parse((req.params as { id: string }).id);

type AssistantSource = {
  type: 'course' | 'knowledge';
  id: string;
  title: string;
  excerpt?: string;
  version?: number;
  score: number;
};

type AssistantSession = { id: string; app: string; title: string; created_at: Date | string };

/** Splits a question into search terms: whole words plus overlapping 2-grams. */
function searchTokens(text: string): string[] {
  return [
    ...new Set(
      text
        .replace(/[，。？！、,.?!\s]/g, ' ')
        .split(' ')
        .filter(Boolean)
        .flatMap((word) =>
          word.length > 2
            ? [word, ...Array.from({ length: Math.min(word.length - 1, 30) }, (_, i) => word.slice(i, i + 2))]
            : [word],
        ),
    ),
  ].slice(0, 35);
}

function scorer(tokens: string[]) {
  return (text: string) =>
    tokens.reduce((n, w) => n + (text.toLowerCase().includes(w.toLowerCase()) ? w.length : 0), 0);
}

async function ownSession(db: Database, a: Actor, sessionIdValue: string) {
  const r = (
    await db.query<AssistantSession>(
      'SELECT * FROM assistant_sessions WHERE tenant_id=$1 AND member_id=$2 AND id=$3',
      [a.tenantId, a.memberId, sessionIdValue],
    )
  ).rows[0];
  if (!r) throw missing();
  return r;
}

export async function registerPortalAssistant(app: FastifyInstance, db: Database) {
  app.get('/api/learn/assistant/sessions', async (req) => {
    const a = requireActor(req);
    const q = pageQuery.parse(req.query);
    const total = (
      await db.query(
        'SELECT count(*)::int AS count FROM assistant_sessions WHERE tenant_id=$1 AND member_id=$2',
        [a.tenantId, a.memberId],
      )
    ).rows[0].count;
    return {
      items: (
        await db.query(
          'SELECT id,app,title,created_at FROM assistant_sessions WHERE tenant_id=$1 AND member_id=$2 ORDER BY created_at DESC,id LIMIT $3 OFFSET $4',
          [a.tenantId, a.memberId, q.limit, q.offset],
        )
      ).rows,
      total,
      limit: q.limit,
      offset: q.offset,
    };
  });

  app.post('/api/learn/assistant/sessions', async (req) => {
    const a = requireActor(req);
    const input = z
      .object({
        app: z.enum(['terminal', 'sales', 'faq', 'product', 'policy', 'service', 'cases']),
        title: z.string().trim().min(1).max(80),
      })
      .parse(req.body);
    const newId = randomUUID();
    await db.query(
      'INSERT INTO assistant_sessions(id,tenant_id,member_id,app,title) VALUES($1,$2,$3,$4,$5)',
      [newId, a.tenantId, a.memberId, input.app, input.title],
    );
    return { id: newId };
  });

  app.get('/api/learn/assistant/sessions/:id', async (req) => {
    const a = requireActor(req);
    const session = await ownSession(db, a, sessionId(req));
    const rows = (
      await db.query<{ id: string; text: string; result: unknown; created_at: Date | string }>(
        'SELECT id,text,result,created_at FROM assistant_messages WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at,id',
        [a.tenantId, session.id],
      )
    ).rows;
    return {
      session,
      messages: await Promise.all(
        rows.map(async (row) => ({
          ...row,
          result: await filterAssistantResult(db, a, row.result),
        })),
      ),
    };
  });

  app.post('/api/learn/assistant/sessions/:id/messages', async (req) => {
    const a = requireActor(req);
    const input = z.object({ id, text: z.string().trim().min(1).max(2000) }).parse(req.body);
    const targetId = sessionId(req);
    return db.transaction(async (tx) => {
      const session = (
        await tx.query<AssistantSession>(
          'SELECT * FROM assistant_sessions WHERE tenant_id=$1 AND member_id=$2 AND id=$3 FOR UPDATE',
          [a.tenantId, a.memberId, targetId],
        )
      ).rows[0];
      if (!session) throw missing();
      const prior = (
        await tx.query<{ text: string; result: unknown }>(
          'SELECT text,result FROM assistant_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
          [a.tenantId, session.id, input.id],
        )
      ).rows[0];
      if (prior) {
        if (prior.text !== input.text) throw conflict('消息ID重复');
        return filterAssistantResult(tx, a, prior.result);
      }
      const learning = session.app === 'terminal' ? await personalLearningAnswer(tx, a, input.text) : null;
      if (learning) {
        await tx.query(
          'INSERT INTO assistant_messages(tenant_id,session_id,id,text,result) VALUES($1,$2,$3,$4,$5)',
          [a.tenantId, session.id, input.id, input.text, JSON.stringify(learning)],
        );
        return learning;
      }
      const score = scorer(searchTokens(input.text));
      const courses: AssistantSource[] = (
        await tx.query<{
          id: string;
          title: string;
          data: CoursePolicy & { summary: string; version: number };
        }>("SELECT id,title,data FROM courses WHERE tenant_id=$1 AND status='published'", [a.tenantId])
      ).rows
        .filter((row) => courseVisible(a, row.data))
        .map((r) => ({
          type: 'course' as const,
          id: r.id,
          title: r.title,
          excerpt: r.data.summary,
          version: r.data.version,
          score: score(r.title + ' ' + r.data.summary),
        }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);
      const visibleDocuments: {
        id: string;
        name: string;
        text_content: string;
        audience?: unknown;
      }[] = [];
      // 候选交给数据库过滤：逐个 token 拆成 OR 条件，PostgreSQL 上可走 `knowledge_text_trgm`
      // 表达式索引的位图扫描（`ILIKE ANY(数组)` 用不到该索引）。这样不再把整表正文读进内存，
      // 排序仍由上面的 token 打分完成，PGlite 与 PG 结果一致（score>0 等价于命中任一 token）。
      const patterns = searchTokens(input.text).map(
        (token) => `%${token.replace(/[\\%_]/g, (char) => `\\${char}`)}%`,
      );
      const matched = patterns.length
        ? ` AND (${patterns
            .map((_, index) => `(name||' '||COALESCE(text_content,'')) ILIKE ${'$' + (index + 2)}`)
            .join(' OR ')})`
        : ' AND FALSE';
      for (const row of (
        await tx.query<{ id: string; name: string; text_content: string; audience?: unknown }>(
          `SELECT id,name,text_content,audience FROM knowledge WHERE tenant_id=$1 AND status='ready' AND text_content IS NOT NULL${matched}`,
          [a.tenantId, ...patterns],
        )
      ).rows)
        if (
          await knowledgeVisible(tx, a, {
            id: row.id,
            audience: row.audience as Parameters<typeof knowledgeVisible>[2]['audience'],
          })
        )
          visibleDocuments.push(row);
      const documents: AssistantSource[] = visibleDocuments
        .map((row) => ({
          type: 'knowledge' as const,
          id: row.id,
          title: row.name,
          excerpt: String(row.text_content).slice(0, 1500),
          score: score(row.name + ' ' + row.text_content),
        }))
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);
      const result = {
        mode: 'retrieval',
        message:
          courses.length + documents.length
            ? '已找到相关课程与知识原文，请结合原文使用。'
            : '未找到匹配内容，可以换一个关键词，或联系管理员补充资料。',
        sources: [...courses, ...documents].sort((a, b) => b.score - a.score),
      };
      await tx.query(
        'INSERT INTO assistant_messages(tenant_id,session_id,id,text,result) VALUES($1,$2,$3,$4,$5)',
        [a.tenantId, session.id, input.id, input.text, JSON.stringify(result)],
      );
      return result;
    });
  });
}
