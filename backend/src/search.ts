import type { Database } from './db.ts';

/**
 * 三元组索引只用于 PostgreSQL：PGlite 没有 pg_trgm，检索保持 LIKE 路径。
 * `CREATE EXTENSION` 需要权限，托管库常不允许；失败时记一次告警并退回 LIKE，
 * 不写 schema_migrations，也不阻断启动。
 */
export async function prepareSearch(db: Database): Promise<boolean> {
  if (db.kind !== 'postgres') return false;
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await db.query(
      "CREATE INDEX IF NOT EXISTS knowledge_text_trgm ON knowledge USING gin ((name||' '||COALESCE(text_content,'')) gin_trgm_ops)",
    );
    return true;
  } catch (error) {
    console.warn(
      'warning: pg_trgm unavailable, assistant search falls back to ILIKE and will slow down on large corpora:',
      (error as Error).message,
    );
    return false;
  }
}
