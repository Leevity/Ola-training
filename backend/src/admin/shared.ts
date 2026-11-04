import type { FastifyRequest } from 'fastify';
import type { Queryable } from '../db.ts';
import { bad } from '../errors.ts';
import { id } from '../schemas.ts';

export const prefix = '/api/tenants/:tenantId';

export const resourceId = (req: FastifyRequest) => id.parse((req.params as { id: string }).id);

export const unique = (values: string[]) => new Set(values).size === values.length;

export async function assertRefs(
  tx: Queryable,
  tenantId: string,
  table: 'courses' | 'members' | 'knowledge',
  ids: string[],
) {
  if (!unique(ids)) throw bad('关联记录不能重复');
  for (const ref of ids)
    if (!(await tx.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2`, [tenantId, ref])).rows.length)
      throw bad('关联记录不存在或不属于本企业');
}

/** One question as stored in the `questions.data` column. */
export type QuestionData = { active?: boolean; points: number };
