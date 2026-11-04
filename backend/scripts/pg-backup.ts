import { join } from 'node:path';
import { openDatabase } from '../src/db.ts';
import {
  backupPg,
  restorePg,
  unpackPgBackup,
  verifyPgPackage,
  type BackupRecipient,
} from '../src/pg-backup.ts';

/**
 * 生产 PostgreSQL 备份/恢复 CLI。用法：
 *   pg-backup backup   <包路径> --recipient age:<公钥> [--gpg] [--storage s3]
 *   pg-backup verify   <包目录>
 *   pg-backup unpack   <包文件> <新目录> [--gpg]
 *   pg-backup restore  <包目录> [--skip-verify]
 *
 * DATABASE_URL 与 DATA_DIR 从环境变量读取，与后端同一套配置。
 */
const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((value) => value.startsWith('--')));
const args = rest.filter((value) => !value.startsWith('--'));

function recipientOf(values: string[]): BackupRecipient {
  const flag = values.find((value) => value.startsWith('--recipient='));
  const value = flag?.slice('--recipient='.length);
  if (!value)
    throw new Error('backup 需要 --recipient=age:<公钥> 或 --recipient=<GPG 收件人>，不提供明文备份');
  const kind = values.includes('--gpg') ? 'gpg' : 'age';
  const target = kind === 'age' ? value.replace(/^age:/, '') : value;
  if (!target.trim()) throw new Error('收件人为空');
  return { kind, value: target.trim() };
}

async function withDatabase<T>(fn: (db: Awaited<ReturnType<typeof openDatabase>>) => Promise<T>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('请设置 DATABASE_URL（本命令只备份外部 PostgreSQL）');
  const db = await openDatabase(url);
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

const dataDir = process.env.DATA_DIR || join(process.cwd(), 'data');

try {
  if (command === 'backup') {
    if (args.length !== 1) throw new Error('用法：pg-backup backup <包路径> --recipient=age:<公钥> [--gpg]');
    const result = await withDatabase((db) =>
      backupPg({
        db,
        databaseUrl: process.env.DATABASE_URL!,
        dataDir,
        storage: flags.has('--storage=s3') ? 's3' : 'local',
        target: args[0],
        recipient: recipientOf(rest),
      }),
    );
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'verify') {
    if (args.length !== 1) throw new Error('用法：pg-backup verify <包目录>');
    const manifest = await verifyPgPackage(args[0]);
    console.log(
      JSON.stringify({
        valid: true,
        createdAt: manifest.createdAt,
        schemaVersion: manifest.schemaVersion,
        files: manifest.files.length,
      }),
    );
  } else if (command === 'unpack') {
    if (args.length !== 2) throw new Error('用法：pg-backup unpack <包文件> <新目录> [--gpg]');
    const manifest = await unpackPgBackup({
      file: args[0],
      into: args[1],
      kind: flags.has('--gpg') ? 'gpg' : 'age',
    });
    console.log(
      JSON.stringify({
        directory: args[1],
        schemaVersion: manifest.schemaVersion,
        files: manifest.files.length,
      }),
    );
  } else if (command === 'restore') {
    if (args.length !== 1 || !process.env.DATABASE_URL)
      throw new Error('用法：pg-backup restore <包目录>（需要 DATABASE_URL）');
    const result = await withDatabase((db) =>
      restorePg({ packageDir: args[0], databaseUrl: process.env.DATABASE_URL!, db }),
    );
    console.log(JSON.stringify({ restored: true, ...result }));
  } else throw new Error('命令不正确：backup | verify | unpack | restore');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
