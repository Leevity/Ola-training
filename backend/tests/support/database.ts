import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openDatabase, type Database } from '../../src/db.ts';

/**
 * 集成测试的数据库入口。
 * 默认用临时目录里的 PGlite，`pnpm verify` 因此不依赖任何外部服务；
 * 设置 `OLA_TEST_DATABASE_URL` 后改用真实 PostgreSQL，每次运行独占一个 schema，
 * 让 CI 的 integration job 覆盖 `db.kind==='postgres'` 的分支，同时不污染目标库。
 */
export function testDatabaseUrl(): string | undefined {
  const url = process.env.OLA_TEST_DATABASE_URL?.trim();
  return url || undefined;
}

export type TestDatabase = {
  kind: 'postgres' | 'pglite';
  /** 取一个连接；同一实例可以反复开关，用于模拟后端重启。 */
  open(): Promise<Database>;
  /** 只清理 PostgreSQL 的临时 schema；PGlite 目录由调用方的临时目录回收。 */
  dispose(): Promise<void>;
};

/**
 * pg_trgm 是数据库级对象，不随本次运行的 schema 建。测试进程并行跑，
 * 用 advisory lock 让跨进程的 CREATE EXTENSION 串行；失败（托管库不允许建扩展）
 * 时 prepareSearch 会退回 ILIKE，测试同样接受。
 */
async function ensureTrigram(base: string) {
  const admin = await openDatabase(base);
  try {
    await admin.query('SELECT pg_advisory_lock(72419002)');
    try {
      await admin.query('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public');
    } finally {
      await admin.query('SELECT pg_advisory_unlock(72419002)');
    }
  } catch {
    // 忽略：由 prepareSearch 的返回值体现能力差异。
  } finally {
    await admin.close();
  }
}

export async function testDatabase(dataDir: string): Promise<TestDatabase> {
  const base = testDatabaseUrl();
  if (!base) {
    return {
      kind: 'pglite',
      open: () => openDatabase(undefined, join(dataDir, 'postgres')),
      dispose: async () => {},
    };
  }
  await ensureTrigram(base);
  const schema = `ola_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const admin = await openDatabase(base);
  try {
    await admin.exec(`CREATE SCHEMA ${schema}`);
  } finally {
    await admin.close();
  }
  const scoped = new URL(base);
  // 每条连接的 search_path 都指向本次运行的 schema（public 用于 pg_trgm），
  // 迁移与业务查询都不需要改写表名。
  scoped.searchParams.set('options', `-c search_path=${schema},public`);
  const scopedUrl = scoped.toString();
  return {
    kind: 'postgres',
    open: () => openDatabase(scopedUrl),
    dispose: async () => {
      const cleanup = await openDatabase(base);
      try {
        await cleanup.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await cleanup.close();
      }
    },
  };
}
