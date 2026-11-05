import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Database } from '../db.ts';
import { registerTrainingReplies } from './training/replies.ts';
import { registerTrainingReview } from './training/review.ts';
import { registerTrainingSessions } from './training/sessions.ts';
import { registerTrainingVoice } from './training/voice.ts';

/**
 * 语音对练的注册入口：`learning/index.ts` 只调这一个函数，路由按资源放在 `training/` 下。
 *
 * 拆前这里是 36 KB / 866 行的单文件，学员侧会话、语音回合、AI 回复与初评、管理端评价台
 * 全挤在一起，一处改动要把整份上下文读一遍。拆分是纯搬运：URL、权限、事务边界、
 * 幂等判定、降级分支与错误文案都按原样保留，只有路径参数改走 `schemas.ts` 的 `pathId`。
 */
export async function registerTrainingRoutes(app: FastifyInstance, db: Database, config: Config) {
  await registerTrainingSessions(app, db, config);
  await registerTrainingVoice(app, db, config);
  await registerTrainingReplies(app, db, config);
  await registerTrainingReview(app, db);
}
