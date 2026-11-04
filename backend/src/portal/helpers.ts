import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth.ts';
import type { Queryable } from '../db.ts';
import { knowledgeVisible } from '../content-access.ts';
import { accessible } from '../learning/index.ts';

/** Every portal route runs behind the auth hook, so `actor` is always set there. */
export function requireActor(req: FastifyRequest): Actor {
  return req.actor!;
}

/** Drops assistant sources whose course/knowledge permission changed after the answer was stored. */
export async function filterAssistantResult(tx: Queryable, a: Actor, result: any) {
  const sources = [];
  for (const source of result.sources || []) {
    if (source.type === 'course') {
      try {
        await accessible(tx, a, source.id, source.version);
        sources.push(source);
      } catch (e) {
        if (![403, 404].includes((e as { status?: number }).status ?? 0)) throw e;
      }
    }
    if (source.type === 'knowledge') {
      const row = (
        await tx.query<{ id: string; audience?: unknown }>(
          "SELECT id,audience FROM knowledge WHERE tenant_id=$1 AND id=$2 AND status='ready'",
          [a.tenantId, source.id],
        )
      ).rows[0];
      if (
        row &&
        (await knowledgeVisible(tx, a, {
          id: row.id,
          audience: row.audience as Parameters<typeof knowledgeVisible>[2]['audience'],
        }))
      )
        sources.push(source);
    }
  }
  return sources.length === (result.sources || []).length
    ? result
    : { ...result, message: '部分参考内容权限已调整，请重新提问。', sources };
}
