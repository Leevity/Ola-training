// P3 验收：生产 PostgreSQL 备份包（加密、清单、恢复三项校验）与密码不落命令行。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { openDatabase, type Database } from '../src/db.ts';
import { initialize } from '../src/bootstrap.ts';
import type { Config } from '../src/config.ts';
import {
  backupPg,
  dumpConnection,
  pgManifestName,
  restorePg,
  unpackPgBackup,
  verifyPgPackage,
  type Run,
} from '../src/pg-backup.ts';
import { seedDatabase as seedFixture } from './fixtures/seed.ts';

let rootDir: string, db: Database, config: Config, dataDir: string;
const databaseUrl = 'postgresql://ola:s3cret%40pass@postgres:5432/ola_training';
let seenDumpUrl = '';

/**
 * 用真实目录模拟 pg_dump / tar / age：archive 文件里写的是对应目录的快照路径，
 * 这样测试不依赖外部二进制，也能验证「先校验再打包、解密后再校验」的顺序。
 */
const run: Run = async (command, args) => {
  if (command === 'pg_dump') {
    const index = args.indexOf('--file');
    seenDumpUrl = args[args.indexOf('--dbname') + 1];
    await writeFile(args[index + 1], 'custom-format-dump-bytes');
    return { stdout: '' };
  }
  if (command === 'tar') {
    const extract = args.indexOf('-xf');
    if (extract >= 0) {
      await cp(await readFile(args[extract + 1], 'utf8'), args[args.indexOf('-C') + 1], { recursive: true });
      return { stdout: '' };
    }
    const archive = args[args.indexOf('-cf') + 1];
    await cp(args[args.indexOf('-C') + 1], `${archive}.dir`, { recursive: true });
    await writeFile(archive, `${archive}.dir`);
    return { stdout: '' };
  }
  if (command === 'age' || command === 'gpg') {
    const output = args[args.indexOf('--output') + 1];
    const snapshot = await readFile(args[args.length - 1], 'utf8');
    await cp(snapshot, `${output}.dir`, { recursive: true });
    await writeFile(output, `${output}.dir`);
    return { stdout: '' };
  }
  if (command === 'pg_restore') return { stdout: '' };
  throw new Error(`unexpected command ${command}`);
};

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-pg-backup-'));
  dataDir = join(rootDir, 'data');
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir,
    adminEmail: 'pg-backup@test.local',
    adminPassword: 'Pg-Backup-Test!2026',
    sessionHours: 12,
  };
  db = await openDatabase(undefined, join(rootDir, 'postgres'));
  await initialize(db, config, { seed: seedFixture });
  for (const [folder, name] of [
    ['files', 'fujian/资料.txt'],
    ['assets', 'fujian/素材.wav'],
    ['objects', 'voice/fujian/ab/audio.mp3'],
  ] as const) {
    const file = join(dataDir, folder, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `bytes of ${name}`);
  }
  // 密钥与 outbox 不进备份包。
  await writeFile(join(dataDir, 'ai-encryption-key'), '1'.repeat(64));
  await mkdir(join(dataDir, 'outbox'), { recursive: true });
  await writeFile(join(dataDir, 'outbox', 'mail.json'), '{}');
});

after(async () => {
  await db.close();
  await rm(rootDir, { recursive: true, force: true });
});

test('数据库连接串去掉密码，密码只经 PGPASSWORD 传递', () => {
  const { url, password } = dumpConnection(databaseUrl);
  assert.equal(password, 's3cret@pass');
  assert.ok(!url.includes('s3cret'));
  assert.ok(url.startsWith('postgresql://ola@postgres:5432/ola_training'));
});

test('备份包包含转储与本地产出、排除密钥与 outbox，并能解密解包后校验', async () => {
  const target = join(rootDir, 'backup.tar.age');
  const result = await backupPg({
    db,
    databaseUrl,
    dataDir,
    storage: 'local',
    target,
    recipient: { kind: 'age', value: 'age1test' },
    run,
  });
  assert.equal(result.schemaVersion, 16);
  assert.ok(result.files >= 4);
  assert.ok(!seenDumpUrl.includes('s3cret'), seenDumpUrl);

  const unpacked = join(rootDir, 'unpacked');
  const manifest = await unpackPgBackup({ file: target, into: unpacked, kind: 'age', run });
  const paths = manifest.files.map((file) => file.path).sort();
  assert.ok(paths.includes('dump.pgc'));
  assert.ok(paths.includes('data/files/fujian/资料.txt'));
  assert.ok(paths.includes('data/objects/voice/fujian/ab/audio.mp3'));
  assert.ok(!paths.some((path) => path.includes('ai-encryption-key') || path.includes('outbox')));
  assert.ok(manifest.counts.courses > 0);
  assert.ok(manifest.counts.members > 0);

  // 篡改任一文件都必须整包拒绝，而不是抽查放过。
  const tampered = join(rootDir, 'unpacked-2');
  await cp(unpacked, tampered, { recursive: true });
  await writeFile(join(tampered, 'data', 'files', 'fujian', '资料.txt'), 'tampered');
  await assert.rejects(verifyPgPackage(tampered), /SHA-256/);
});

test('S3 模式不打包 objects；目标已存在时拒绝覆盖', async () => {
  const target = join(rootDir, 'backup-s3.tar.age');
  const result = await backupPg({
    db,
    databaseUrl,
    dataDir,
    storage: 's3',
    target,
    recipient: { kind: 'age', value: 'age1test' },
    run,
  });
  const unpacked = join(rootDir, 'unpacked-s3');
  const manifest = await unpackPgBackup({ file: target, into: unpacked, kind: 'age', run });
  assert.equal(manifest.storage, 's3');
  assert.ok(!manifest.files.some((file) => file.path.startsWith('data/objects/')));
  assert.ok(result.files > 0);
  await assert.rejects(
    backupPg({
      db,
      databaseUrl,
      dataDir,
      storage: 's3',
      target,
      recipient: { kind: 'age', value: 'x' },
      run,
    }),
    /目标已存在/,
  );
});

test('恢复后逐表核对行数与迁移版本，不一致即失败', async () => {
  const target = join(rootDir, 'backup-restore.tar.age');
  await backupPg({
    db,
    databaseUrl,
    dataDir,
    storage: 'local',
    target,
    recipient: { kind: 'age', value: 'age1test' },
    run,
  });
  const packageDir = join(rootDir, 'package-restore');
  await unpackPgBackup({ file: target, into: packageDir, kind: 'age', run });

  const restored = await restorePg({ packageDir, databaseUrl, db, run });
  assert.equal(restored.schemaVersion, 16);

  await db.query(
    "INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status) VALUES('drill-extra','fujian','多出来的资料','测试',1,'text/plain','pending')",
  );
  await assert.rejects(restorePg({ packageDir, databaseUrl, db, run }), /行数不一致：knowledge/);
  await db.query("DELETE FROM knowledge WHERE id='drill-extra'");

  const manifest = JSON.parse(await readFile(join(packageDir, pgManifestName), 'utf8'));
  manifest.schemaVersion += 1;
  await writeFile(join(packageDir, pgManifestName), JSON.stringify(manifest));
  await assert.rejects(restorePg({ packageDir, databaseUrl, db, run }), /迁移版本不一致/);
});

test('清单缺少转储、路径越界、重复哈希都拒绝恢复', async () => {
  const packageDir = join(rootDir, 'broken');
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(packageDir, 'dump.pgc'), 'x');
  const base = {
    format: 2,
    database: 'postgres',
    createdAt: new Date().toISOString(),
    storage: 'local',
    schemaVersion: 11,
    counts: {},
    files: [{ path: '../escape', size: 1, sha256: 'a'.repeat(64) }],
  };
  await writeFile(join(packageDir, pgManifestName), JSON.stringify(base));
  await assert.rejects(verifyPgPackage(packageDir), /无效路径/);

  await writeFile(
    join(packageDir, pgManifestName),
    JSON.stringify({ ...base, files: [{ path: 'dump.pgc', size: 1, sha256: 'a'.repeat(64) }] }),
  );
  await assert.rejects(verifyPgPackage(packageDir), /SHA-256/);

  await writeFile(
    join(packageDir, pgManifestName),
    JSON.stringify({ ...base, files: [{ path: 'other.txt', size: 1, sha256: 'a'.repeat(64) }] }),
  );
  await writeFile(join(packageDir, 'other.txt'), 'x');
  await assert.rejects(verifyPgPackage(packageDir), /缺少数据库转储/);
});
