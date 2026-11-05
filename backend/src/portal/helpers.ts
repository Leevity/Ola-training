import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth.ts';
import type { Queryable } from '../db.ts';
import { knowledgeVisible } from '../content-access.ts';
import { listOf, numberOf, recordOf, stringOf } from '../json-value.ts';
import { accessible } from '../learning/index.ts';

/** Every portal route runs behind the auth hook, so `actor` is always set there. */
export function requireActor(req: FastifyRequest): Actor {
  return req.actor!;
}

/** Drops assistant sources whose course/knowledge permission changed after the answer was stored. */
export async function filterAssistantResult(tx: Queryable, a: Actor, result: unknown): Promise<unknown> {
  // result 来自 assistant_messages 的 JSON 列，读出来就是 unknown；按各分支真正用到的键逐个收窄。
  const document = recordOf(result);
  const rawSources = listOf(document.sources);
  const sources: unknown[] = [];
  for (const raw of rawSources) {
    const source = recordOf(raw);
    const sourceId = stringOf(source.id);
    if (source.type === 'course') {
      // id/version 形状不对时，原来那次查库必然落空并被 404 丢掉；这里直接判掉，少一次无用的查询。
      const version = numberOf(source.version);
      if (sourceId === undefined || version === undefined) continue;
      try {
        await accessible(tx, a, sourceId, version);
        sources.push(raw);
      } catch (e) {
        if (![403, 404].includes((e as { status?: number }).status ?? 0)) throw e;
      }
    }
    if (source.type === 'knowledge') {
      if (sourceId === undefined) continue;
      const row = (
        await tx.query<{ id: string; audience?: unknown }>(
          "SELECT id,audience FROM knowledge WHERE tenant_id=$1 AND id=$2 AND status='ready'",
          [a.tenantId, sourceId],
        )
      ).rows[0];
      if (
        row &&
        (await knowledgeVisible(tx, a, {
          id: row.id,
          audience: row.audience as Parameters<typeof knowledgeVisible>[2]['audience'],
        }))
      )
        sources.push(raw);
    }
  }
  return sources.length === rawSources.length
    ? result
    : { ...document, message: '部分参考内容权限已调整，请重新提问。', sources };
}
