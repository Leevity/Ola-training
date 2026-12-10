import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../auth.ts';
import type { Config } from '../config.ts';
import { callModel, tryLoadProvider } from '../ai-provider.ts';
import { courseVisible, knowledgeVisible } from '../content-access.ts';
import type { Database } from '../db.ts';
import { conflict, missing } from '../errors.ts';
import { personalLearningAnswer } from '../assistant-learning.ts';
import type { CoursePolicy } from '../learning/types.ts';
import { id } from '../schemas.ts';
import { filterAssistantResult, requireActor } from './helpers.ts';
import { pageQuery } from '../store.ts';
import { recordUsage } from '../usage.ts';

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

export async function registerPortalAssistant(app: FastifyInstance, db: Database, config: Config) {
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
    const prepared = await db.transaction(async (tx) => {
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
        return { done: await filterAssistantResult(tx, a, prior.result), session: null, sources: [] };
      }
      const learning = session.app === 'terminal' ? await personalLearningAnswer(tx, a, input.text) : null;
      if (learning) {
        await tx.query(
          'INSERT INTO assistant_messages(tenant_id,session_id,id,text,result) VALUES($1,$2,$3,$4,$5)',
          [a.tenantId, session.id, input.id, input.text, JSON.stringify(learning)],
        );
        return { done: learning, session: null, sources: [] };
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
      const sources = [...courses, ...documents].sort((x, y) => y.score - x.score);
      if (!sources.length) {
        const emptyResult = {
          mode: 'retrieval',
          message: '未找到匹配内容，可以换一个关键词，或联系管理员补充资料。',
          sources: [],
        };
        await tx.query(
          'INSERT INTO assistant_messages(tenant_id,session_id,id,text,result) VALUES($1,$2,$3,$4,$5)',
          [a.tenantId, session.id, input.id, input.text, JSON.stringify(emptyResult)],
        );
        return { done: emptyResult, session: null, sources: [] };
      }
      return { done: null, session, sources };
    });
    if (prepared.done) return prepared.done;

    let mode = 'retrieval';
    let message = '已找到相关课程与知识原文，请结合原文使用。';
    const ragRoute = await tryLoadProvider(db, config, a.tenantId, 'assistant_rag');
    if (ragRoute.provider && !ragRoute.disabled) {
      try {
        const context = prepared.sources
          .map((s, idx) => `[资料${idx + 1}·${s.title}]\n${s.excerpt || ''}`)
          .join('\n\n')
          .slice(0, 16000);
        const system = [
          '你是企业学习助手 ola。请仅依据下方已授权的企业课程与知识原文回答员工提问。',
          '要求：直接给出清晰简洁的业务解答（200字以内），严禁编造资料中未提及的数字、价格、政策或承诺；若资料不足以回答某细节，请明确指出需以原文或管理员说明为准。不要输出 Markdown 标题。',
        ].join('\n');
        const userPrompt = `员工问题：${input.text}\n\n已授权参考资料：\n${context}`;
        const reply = await callModel(config, ragRoute.provider, system, userPrompt, {
          maxOutputTokens: 600,
        });
        await recordUsage(db, {
          tenantId: a.tenantId,
          category: 'llm',
          provider: 'openai-compatible',
          model: ragRoute.provider.model,
          characters: reply.length + userPrompt.length,
        });
        mode = 'rag';
        message = reply.trim();
      } catch {
        // 模型服务超时或异常时平滑降级回原文检索结果，不阻断员工查资料。
      }
    }

    const result = { mode, message, sources: prepared.sources };
    return db.transaction(async (tx) => {
      const prior = (
        await tx.query<{ text: string; result: unknown }>(
          'SELECT text,result FROM assistant_messages WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
          [a.tenantId, prepared.session!.id, input.id],
        )
      ).rows[0];
      if (prior) {
        if (prior.text !== input.text) throw conflict('消息ID重复');
        return filterAssistantResult(tx, a, prior.result);
      }
      await tx.query(
        'INSERT INTO assistant_messages(tenant_id,session_id,id,text,result) VALUES($1,$2,$3,$4,$5)',
        [a.tenantId, prepared.session!.id, input.id, input.text, JSON.stringify(result)],
      );
      return result;
    });
  });
}
