// OpenMAIC 内置快照的本地改动登记件：补丁、清单与受控内容是否还互相对得上。
// 这一组测试不起数据库，代价是几次 git 子进程；它守的是「除内置化之前的唯一事实来源」，
// 一旦登记件与快照分叉，后面的 fork / registry / 独立服务三条路都会从错误的差异出发。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const MANIFEST_REL = 'vendor/openmaic/manifest.json';
const PATCH_REL = 'vendor/openmaic/patches/ola-local.patch';
const BASELINE_REL = 'shared/openmaic-baseline.json';

type RegisteredFile = { path: string; sha256: string; bytes: number; added?: number; removed?: number };
type Manifest = {
  snapshotPath: string;
  upstream: { repository: string; commit: string };
  patch: string;
  consumed: { workspace: string[]; declaredByHost: string[]; workspaceOnly: string[] };
  volume: { trackedFiles: number; trackedBytes: number; snapshotFiles: number; snapshotBytes: number };
  patchedFiles: RegisteredFile[];
  modeOnlyFiles: RegisteredFile[];
  binaryFiles: RegisteredFile[];
  newFiles: RegisteredFile[];
  modeChanges: { path: string; from: string; to: string }[];
};

const readText = (relativePath: string) => readFileSync(resolve(ROOT, relativePath), 'utf8');
const manifest = () => JSON.parse(readText(MANIFEST_REL)) as Manifest;

function runVendorCli(args: string[]) {
  return execFileSync(process.execPath, ['scripts/openmaic-vendor.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('登记件 CLI 核对通过，并能报出体积与消费面', () => {
  assert.ok(
    existsSync(resolve(ROOT, MANIFEST_REL)),
    `${MANIFEST_REL} 缺失：跑 node scripts/openmaic-vendor.mjs export`,
  );
  const output = runVendorCli(['verify', '--report']);
  assert.match(output, /受控文件 \d+ 个 \/ \d+MB，其中 OpenMAIC\/ \d+ 个 \/ \d+MB（占体积 \d+\.\d%）/);
  assert.match(output, /消费面：workspace [\w/]+｜宿主 [\w/]+｜仅声明未消费 (?:[\w/]+|无)/);
  assert.match(output, /✓ OpenMAIC 本地改动登记件与受控快照一致/);
});

test('清单的上游基线与 shared/openmaic-baseline.json 同一个提交', () => {
  const baseline = JSON.parse(readText(BASELINE_REL)) as { commit: string; repository: string };
  const current = manifest();
  assert.equal(current.upstream.commit, baseline.commit);
  assert.equal(current.upstream.repository, baseline.repository);
  assert.equal(current.snapshotPath, 'OpenMAIC');
  assert.equal(current.patch, PATCH_REL);
});

test('四类差异都非空，且每项登记的快照文件确实存在', () => {
  const current = manifest();
  assert.ok(current.patchedFiles.length >= 10, 'renderer/generation 的源码补丁应当仍在登记中');
  assert.ok(
    current.binaryFiles.length > 0 && current.newFiles.length > 0 && current.modeOnlyFiles.length > 0,
  );
  for (const item of [
    ...current.patchedFiles,
    ...current.binaryFiles,
    ...current.newFiles,
    ...current.modeOnlyFiles,
  ]) {
    assert.ok(!item.path.startsWith('OpenMAIC/'), `登记路径应相对快照根：${item.path}`);
    assert.ok(existsSync(resolve(ROOT, 'OpenMAIC', item.path)), `登记的快照文件不存在：${item.path}`);
    assert.ok(item.sha256.length === 64 && item.bytes > 0, `${item.path} 缺少内容哈希或字节数`);
  }
  for (const change of current.modeChanges) assert.match(change.from, /^10\d{4}$/);
});

test('两处关键本地改动都登记在案：renderer 的 shiki 补丁与宿主身份桥', () => {
  const current = manifest();
  const patched = current.patchedFiles.map((item) => item.path);
  assert.ok(
    patched.includes('packages/@openmaic/renderer/src/elements/code/BaseCodeElement.tsx'),
    'shiki 按需加载补丁没有登记，从上游重建会退回全量 bundle（多 608KB wasm 与 250+ 语言块）',
  );
  assert.deepEqual(
    current.newFiles.map((item) => item.path),
    ['lib/server/identity/host/ola-training.ts'],
    '桥接模式下 OpenMAIC 侧唯一的宿主身份适配文件应当作为新增登记',
  );
});

test('补丁路径相对快照根，能直接进 fork；hunk 覆盖所有需要内容改动的文件', () => {
  const patch = readText(PATCH_REL);
  const hunks = [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1].trim());
  const sections = [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((match) => match[1].trim());
  const current = manifest();
  const expected = [...current.patchedFiles, ...current.newFiles].map((item) => item.path);
  assert.deepEqual([...hunks].sort(), expected.slice().sort());
  assert.deepEqual(
    sections.filter((path) => !hunks.includes(path)).sort(),
    current.modeOnlyFiles.map((item) => item.path).sort(),
    '只有权限位改动的文件应出现在补丁里却没有 hunk',
  );
  for (const path of sections)
    assert.ok(!path.startsWith('OpenMAIC/'), `补丁段路径不应带快照目录名：${path}`);
  assert.ok(!patch.includes('Binary files'), '二进制替换不该混进补丁');
});

test('消费面：宿主只依赖四个包，storage 仅在 workspace 里挂着', () => {
  const current = manifest();
  assert.deepEqual(current.consumed.declaredByHost, ['dsl', 'editor', 'generation', 'renderer']);
  assert.ok(current.consumed.workspace.includes('storage'));
  assert.deepEqual(current.consumed.workspaceOnly, ['storage']);
  // 真源码里也不能出现 @openmaic/storage，否则「宿主没用它」这个结论就过期了。
  // git grep 没命中时是退出码 1，不是错误——这里把它当成「零引用」这个期望结果。
  let hits: string;
  try {
    hits = execFileSync(
      'git',
      [
        'grep',
        '-l',
        '@openmaic/storage',
        '--',
        'backend/src',
        'packages',
        'admin/src',
        'learner/src',
        'frontend/src',
        'shared',
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
      },
    );
  } catch (error) {
    const status = (error as { status?: number }).status;
    assert.equal(status, 1, `git grep 以异常退出码 ${String(status)} 结束，无法据此判断宿主引用`);
    hits = String((error as { stdout?: string }).stdout || '');
  }
  assert.deepEqual(
    hits.split('\n').filter((line) => line && !line.startsWith('OpenMAIC/')),
    [],
    '宿主源码直接引用了 storage，清单的消费面需要重新导出',
  );
});

test('体积棘轮：清单记的是受控内容的实测值，快照仍占绝大多数', () => {
  const current = manifest();
  const { trackedBytes, trackedFiles, snapshotBytes, snapshotFiles } = current.volume;
  assert.ok(snapshotBytes > 0 && snapshotBytes <= trackedBytes);
  assert.ok(snapshotFiles > 0 && snapshotFiles <= trackedFiles);
  assert.equal(
    snapshotFiles,
    3586,
    '快照文件数变了——增删快照文件要走 vendor/openmaic/README.md 的流程，不能顺手改',
  );
  const share = snapshotBytes / trackedBytes;
  assert.ok(share > 0.9, `快照占比 ${share.toFixed(2)}，与风险记录不符`);
});
