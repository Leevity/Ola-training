import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Database } from '../db.ts';
import { registerPortalAssistant } from './assistant.ts';
import { registerPortalSocial } from './social.ts';

export { filterAssistantResult, requireActor } from './helpers.ts';

export async function registerPortal(app: FastifyInstance, db: Database, config: Config) {
  await registerPortalSocial(app, db, config);
  await registerPortalAssistant(app, db, config);
}
