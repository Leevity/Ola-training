import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { Database } from './db.ts';

/**
 * 生产（外部 PostgreSQL）备份：pg_dump 自定义格式 + 本地文件卷清单，整体加密成一个包。
 *
 * 与 `local-backup.ts` 的区别是这里不复制 PGlite 目录、不信任 tar 之外的任何工具，
 * 也不提供「跳过加密」的口子：拿不到收件人公钥就拒绝产出备份，避免明文数据库落在磁盘上。
 */

export const pgManifestName = 'ola-pg-manifest.json';
const dumpName = 'dump.pgc';

/** 备份与恢复都要比对的业务表；缺表会被当成结构不一致。 */
export const pgTables = [
  'tenants',
  'accounts',
  'members',
  'sessions',
  'courses',
  'course_versions',
  'tasks',
  'task_items',
  'assignments',
  'learning_progress',
  'exam_attempts',
  'training_sessions',
  'training_messages',
  'knowledge',
  'course_assets',
  'course_asset_refs',
  'audio_assets',
  'usage_events',
  'authoring_jobs',
  'audit_logs',
  'member_invites',
  'password_resets',
  'totp_secrets',
  'sso_configs',
];

/** 本地卷里需要进备份的三类文件；`postgres/` 由 pg_dump 负责，密钥与 outbox 明确排除。 */
const dataSections = ['files', 'assets', 'objects'];

type Entry = { path: string; size: number; sha256: string };

export type PgManifest = {
  format: 2;
  database: 'postgres';
  createdAt: string;
  storage: 's3' | 'local';
  schemaVersion: number;
  counts: Record<string, number>;
  files: Entry[];
};

export type BackupRecipient = { kind: 'age' | 'gpg'; value: string };

export type Run = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string }>;

export const runCommand: Run = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...options?.env }, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve({ stdout })
        : reject(new Error(`${command} 退出码 ${code}：${(stderr || stdout).trim().slice(0, 400)}`)),
    );
  });

/** 密码改为 PGPASSWORD 传递：命令行参数在进程列表里对所有本机用户可见。 */
export function dumpConnection(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password || '');
  url.password = '';
  return { url: url.toString(), password: password || undefined };
}

async function hashFile(path: string) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

async function rowCounts(db: Database, tables: string[]) {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const row = (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0];
    counts[table] = Number(row?.n ?? 0);
  }
  const version = (await db.query('SELECT COALESCE(max(version),0)::int AS v FROM schema_migrations'))
    .rows[0];
  return { counts, schemaVersion: Number(version?.v ?? 0) };
}

/** 把本地卷复制进包目录并逐文件记哈希；S3 模式下音频不进包，只记 storage 标记。 */
async function collectData(dataDir: string, staging: string, storage: 's3' | 'local') {
  const files: Entry[] = [];
  const copy = async (section: string, from: string, to: string) => {
    const walk = async (folder: string) => {
      for (const item of await readdir(folder, { withFileTypes: true })) {
        const source = join(folder, item.name);
        const info = await lstat(source);
        if (info.isSymbolicLink()) throw new Error('数据目录包含符号链接，拒绝备份。');
        // 归档内路径必须保留相对层级，否则同名文件会互相覆盖。
        const name = relative(from, source).replaceAll('\\', '/');
        const target = join(to, name);
        if (info.isDirectory()) {
          await mkdir(target, { recursive: true });
          await walk(source);
        } else if (info.isFile()) {
          const bytes = await readFile(source);
          await writeFile(target, bytes);
          files.push({
            path: `data/${section}/${name}`,
            size: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          });
        } else throw new Error('数据目录包含不支持的特殊文件。');
      }
    };
    if (await exists(from)) await walk(from);
  };
  for (const section of dataSections) {
    if (section === 'objects' && storage === 's3') continue;
    await copy(section, join(dataDir, section), join(staging, 'data', section));
  }
  return files;
}

function safePath(path: string) {
  return (
    typeof path === 'string' &&
    !path.includes('\\') &&
    !path.includes(':') &&
    !isAbsolute(path) &&
    !path.split('/').some((part) => !part || part === '.' || part === '..')
  );
}

/** 校验包目录：清单结构、路径安全、全文件哈希。全量校验强于抽查 10 个文件。 */
export async function verifyPgPackage(packageDir: string): Promise<PgManifest> {
  const raw = JSON.parse(await readFile(join(packageDir, pgManifestName), 'utf8')) as PgManifest;
  if (
    raw?.format !== 2 ||
    raw.database !== 'postgres' ||
    !Array.isArray(raw.files) ||
    !raw.files.length ||
    !Number.isSafeInteger(raw.schemaVersion) ||
    typeof raw.counts !== 'object' ||
    raw.counts === null ||
    !['s3', 'local'].includes(raw.storage)
  )
    throw new Error('备份清单格式不受支持');
  for (const table of Object.keys(raw.counts))
    if (!pgTables.includes(table)) throw new Error(`备份清单包含未知表 ${table}`);
  const seen = new Set<string>();
  for (const file of raw.files) {
    if (!safePath(file.path) || !Number.isSafeInteger(file.size) || file.size < 0) {
      throw new Error('备份清单包含无效路径');
    }
    if (!/^[a-f0-9]{64}$/.test(file.sha256) || seen.has(file.path.toLowerCase()))
      throw new Error('备份清单包含重复或无效哈希');
    seen.add(file.path.toLowerCase());
  }
  if (!raw.files.some((file) => file.path === dumpName)) throw new Error('备份缺少数据库转储');
  for (const file of raw.files) {
    const path = join(packageDir, file.path);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile() || info.size !== file.size || (await hashFile(path)) !== file.sha256)
      throw new Error(`${file.path} 缺失或 SHA-256 不一致，拒绝恢复`);
  }
  return raw;
}

export type BackupOptions = {
  db: Database;
  databaseUrl: string;
  dataDir: string;
  storage: 's3' | 'local';
  /** 最终加密包路径；已存在即拒绝，避免覆盖上一份可恢复的备份。 */
  target: string;
  recipient: BackupRecipient;
  run?: Run;
};

/** 生成并加密备份包。任何一步失败都不会留下最终文件。 */
export async function backupPg(options: BackupOptions) {
  const run = options.run ?? runCommand;
  if (await exists(options.target)) throw new Error('目标已存在；请使用新的包路径，不会覆盖已有备份。');
  const staging = `${options.target}.partial`;
  const archive = `${options.target}.tar`;
  await rm(staging, { recursive: true, force: true });
  await rm(archive, { force: true });
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const { url, password } = dumpConnection(options.databaseUrl);
    const dump = join(staging, dumpName);
    await run(
      'pg_dump',
      ['--format=custom', '--no-owner', '--no-privileges', '--file', dump, '--dbname', url],
      {
        env: password ? { PGPASSWORD: password } : undefined,
      },
    );
    const files: Entry[] = [
      { path: dumpName, size: (await lstat(dump)).size, sha256: await hashFile(dump) },
      ...(await collectData(options.dataDir, staging, options.storage)),
    ];
    const { counts, schemaVersion } = await rowCounts(options.db, pgTables);
    const manifest: PgManifest = {
      format: 2,
      database: 'postgres',
      createdAt: new Date().toISOString(),
      storage: options.storage,
      schemaVersion,
      counts,
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
    };
    await writeFile(join(staging, pgManifestName), JSON.stringify(manifest, null, 2), {
      flag: 'wx',
      mode: 0o600,
    });
    await verifyPgPackage(staging);
    await run('tar', ['-cf', archive, '-C', staging, '.']);
    const { recipient } = options;
    await run(
      recipient.kind === 'age' ? 'age' : 'gpg',
      recipient.kind === 'age'
        ? ['--encrypt', '--recipient', recipient.value, '--output', options.target, archive]
        : [
            '--batch',
            '--yes',
            '--encrypt',
            '--recipient',
            recipient.value,
            '--output',
            options.target,
            archive,
          ],
    );
    if (!(await exists(options.target))) throw new Error('加密包未生成，请检查加密工具输出');
    return {
      file: options.target,
      files: manifest.files.length,
      bytes: (await lstat(options.target)).size,
      schemaVersion,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(archive, { force: true });
  }
}

/** 解密并解包到新目录；不做任何覆盖。解密失败（缺密钥）与清单不一致都必须直接失败。 */
export async function unpackPgBackup(options: {
  file: string;
  into: string;
  kind: 'age' | 'gpg';
  run?: Run;
}) {
  const run = options.run ?? runCommand;
  if (await exists(options.into)) throw new Error('恢复目录已存在；请使用新的空路径，不会覆盖已有数据。');
  await mkdir(options.into, { recursive: true, mode: 0o700 });
  const archive = `${options.into}.tar`;
  try {
    await run(
      options.kind === 'age' ? 'age' : 'gpg',
      options.kind === 'age'
        ? ['--decrypt', '--output', archive, options.file]
        : ['--batch', '--yes', '--decrypt', '--output', archive, options.file],
    );
    await run('tar', ['-xf', archive, '-C', options.into]);
    return await verifyPgPackage(options.into);
  } finally {
    await rm(archive, { force: true });
  }
}

/** 恢复后必须三项一致：迁移版本、各表行数、清单全文件哈希（已在 unpack 时校验）。 */
export async function restorePg(options: {
  packageDir: string;
  databaseUrl: string;
  db: Database;
  run?: Run;
}) {
  const run = options.run ?? runCommand;
  const manifest = await verifyPgPackage(options.packageDir);
  const { url, password } = dumpConnection(options.databaseUrl);
  await run(
    'pg_restore',
    [
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--dbname',
      url,
      join(options.packageDir, dumpName),
    ],
    {
      env: password ? { PGPASSWORD: password } : undefined,
    },
  );
  const actual = await rowCounts(options.db, Object.keys(manifest.counts));
  const differences = Object.entries(manifest.counts)
    .filter(([table, count]) => actual.counts[table] !== count)
    .map(([table, count]) => `${table}: 备份 ${count} / 恢复后 ${actual.counts[table]}`);
  if (actual.schemaVersion !== manifest.schemaVersion)
    throw new Error(`迁移版本不一致：备份 ${manifest.schemaVersion} / 恢复后 ${actual.schemaVersion}`);
  if (differences.length) throw new Error(`行数不一致：${differences.slice(0, 10).join('；')}`);
  return { schemaVersion: actual.schemaVersion, tables: Object.keys(manifest.counts).length };
}
