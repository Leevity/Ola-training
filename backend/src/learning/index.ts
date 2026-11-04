import type { FastifyInstance } from 'fastify';
import type { Database } from '../db.ts';
import type { Config } from '../config.ts';
import { registerExamRoutes } from './exam.ts';
import { registerProgressRoutes } from './progress.ts';
import { registerTrainingRoutes } from './training.ts';

export {
  accessible,
  catalogCourse,
  finished,
  finishedMap,
  learnerTasks,
  recordCourse,
  reconcileTaskAssignments,
  sanitizedCourse,
  updateAssignments,
} from './course-access.ts';

export async function registerLearning(app: FastifyInstance, db: Database, config: Config) {
  await registerProgressRoutes(app, db);
  await registerExamRoutes(app, db);
  await registerTrainingRoutes(app, db, config);
}
