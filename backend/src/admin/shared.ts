import type { FastifyRequest } from 'fastify';
import { pathId } from '../schemas.ts';

/** 管理端各资源模块共用的路由前缀——URL 里仍是 `tenantId`，改名见 `docs/PROJECT_ANALYSIS.md` 风险第 10 条。 */
export const prefix = '/api/tenants/:tenantId';

/** 路径里的资源 id。走 `schemas.ts` 的边界助手，不把整个 `params` 断言成已知形状。 */
export const resourceId = (req: FastifyRequest) => pathId(req.params);

export const unique = (values: string[]) => new Set(values).size === values.length;

/** 关联引用校验只有 `tasks-shared.ts` 那一份定义，租户端与组织端共用。 */

/** One question as stored in the `questions.data` column. */
export type QuestionData = { active?: boolean; points: number };
