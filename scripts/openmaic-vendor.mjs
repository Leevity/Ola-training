// OpenMAIC 内置快照的本地改动登记件。
//
// `OpenMAIC/` 是上游 THU-MAIC/OpenMAIC 的整目录快照，逐文件被根仓库跟踪：3586 个文件，
// 占受控文件数约 92%、占 `HEAD` 全部 blob 体积约 90%。我们在它身上有两类改动——
// 一是被宿主消费的 workspace 包内的源码补丁（renderer 的 shiki 按需加载、可选 `renderAudio` 等），
// 二是 Next 应用侧的桥接（`instrumentation.ts`、`middleware.ts`、`lib/server/identity/host/ola-training.ts`）。
// 这两类改动过去只以「`OpenMAIC/.git` 里 29 项未提交修改」的形态存在：那 166MB 的嵌套历史一旦丢失
// （新克隆本来就没有它，删掉也不影响构建），「上游与我们的差异」就再也算不出来，
// 而除内置化的三条路——fork 成 submodule、发私有 registry 包、拆独立服务——哪一条都要先能重建这份差异。
//
// 这个脚本把差异固化成两份受控文件：`vendor/openmaic/patches/ola-local.patch`（文本补丁）
// 与 `vendor/openmaic/manifest.json`（带内容哈希的清单，含二进制替换与权限位变更）。
// 哈希一律取根仓库 `HEAD` 里的 blob，而不是磁盘文件——工作副本在 Windows 上是 CRLF，
// 取受控内容才能跨机器比。二进制文件不进补丁（Git 只写「Binary files differ」占位，没有重建价值），
// 改由清单记录哈希：它们的字节本来就在受控快照里。
//
// 用法：
//   node scripts/openmaic-vendor.mjs verify          # 只读核对，CI 与测试用；不需要 OpenMAIC/.git
//   node scripts/openmaic-vendor.mjs verify --report # 额外打印体积与消费面
//   node scripts/openmaic-vendor.mjs export          # 重新生成补丁与清单；需要 OpenMAIC/.git
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = 'OpenMAIC';
const PATCH_REL = 'vendor/openmaic/patches/ola-local.patch';
const MANIFEST_REL = 'vendor/openmaic/manifest.json';
const BASELINE_REL = 'shared/openmaic-baseline.json';
const HOST_MANIFESTS = [
  'package.json',
  'backend/package.json',
  'packages/classroom-ui/package.json',
  'admin/package.json',
  'learner/package.json',
  'frontend/package.json',
];
const FILE_FIELDS = ['patchedFiles', 'modeOnlyFiles', 'binaryFiles', 'newFiles'];

function git(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function gitBuffer(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
}

function gitOk(args, cwd = ROOT) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

/** 从标准输入喂补丁（参数 `-` 表示读 stdin），只关心成不成立。 */
function gitAccepts(args, input, cwd = ROOT) {
  try {
    execFileSync('git', args, { cwd, input, maxBuffer: 16 * 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

const snapshotPath = (...parts) => join(ROOT, SNAPSHOT, ...parts);
const nestedRepoPresent = () => existsSync(snapshotPath('.git'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (relativePath) => JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8'));
const listedFiles = (manifest) =>
  Object.fromEntries(FILE_FIELDS.map((field) => [field, manifest?.[field] || []]));
const pathsOf = (manifest, field) => listedFiles(manifest)[field].map((item) => item.path);

/** 根仓库 `HEAD` 里该路径的受控字节；文件不存在或没被跟踪时返回 null。 */
function trackedBlob(snapshotRelPath) {
  try {
    return gitBuffer(['cat-file', 'blob', `HEAD:${SNAPSHOT}/${snapshotRelPath}`]);
  } catch {
    return null;
  }
}

/**
 * 嵌套仓库相对上游基线的全部差异，分四类：有内容改动的文本文件、只有权限位改动的文件、
 * 被整体替换的二进制，以及上游没有的新增文件。
 */
function collectDelta() {
  if (!nestedRepoPresent()) {
    throw new Error(`${SNAPSHOT}/.git 不存在：export 需要上游历史，新克隆请只用 verify（登记件已受控）。`);
  }
  const head = git(['rev-parse', 'HEAD'], snapshotPath()).trim();
  const numstat = git(['diff', 'HEAD', '--numstat'], snapshotPath());
  const summary = git(['diff', 'HEAD', '--summary'], snapshotPath());
  const untracked = git(['ls-files', '--others', '--exclude-standard'], snapshotPath())
    .split('\n')
    .filter(Boolean);

  const modified = [];
  for (const line of numstat.split('\n').filter(Boolean)) {
    const [added, removed, path] = line.split('\t');
    if (!path) throw new Error(`numstat 解析失败：${line}`);
    if (path.includes('=>')) throw new Error(`检测到重命名，需要人工登记：${path}`);
    const binary = added === '-' && removed === '-';
    // 只有权限位变动的文件（上游两个 `.sh` 被我们从 755 改成 644）在补丁里没有 `+++` 段，
    // 单列一类，避免核对时误判成「登记了却没有 hunk」。
    modified.push({
      path,
      binary,
      modeOnly: !binary && Number(added) === 0 && Number(removed) === 0,
      added: binary ? null : Number(added),
      removed: binary ? null : Number(removed),
    });
  }

  const modes = new Map();
  for (const match of summary.matchAll(/^ mode change (\d+) => (\d+) (.+)$/gm)) {
    modes.set(match[3], { from: match[1], to: match[2] });
  }

  // 删除是另一件事：登记件只表达「上游 + 我们的改动」，被删掉的文件在 numstat 里和二进制替换
  // 长得一样（`- - path`），一旦被误登记，从上游重建出来的树就少东西。所以这里直接拦住。
  const deleted = [...summary.matchAll(/^ delete mode \d+ (.+)$/gm)].map((match) => match[1].trim());
  if (deleted.length) {
    throw new Error(
      `快照里有 ${deleted.length} 个文件被删除（例如 ${deleted[0]}）。除内置化完成前不要删快照文件；确需瘦身请走 vendor/openmaic/README.md 的历史重写流程。`,
    );
  }

  const added = untracked.map((path) => {
    const blob = trackedBlob(path);
    if (!blob) throw new Error(`${path} 在嵌套仓库里未跟踪，根仓库也没有受控它——先提交它，再 export。`);
    return { path, text: blob.toString('utf8') };
  });

  return { head, modified, added, modes };
}

/** 手写新增文件的补丁段：`--no-index` 会读出 CRLF 与临时 index 哈希，两边都不稳定。 */
function addedFilePatch(path, text) {
  const lines = text.split('\n');
  const trailingNewline = lines.at(-1) === '';
  if (trailingNewline) lines.pop();
  const body = lines.map((line) => `+${line}`).join('\n');
  const tail = trailingNewline ? '' : '\\ No newline at end of file';
  const hunk = `@@ -0,0 +1,${lines.length} @@`;
  return (
    [
      `diff --git a/${path} b/${path}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${path}`,
      hunk,
      body,
      tail,
    ].join('\n') + '\n'
  );
}

function buildPatch({ modified, added }) {
  const textPaths = modified.filter((row) => !row.binary).map((row) => row.path);
  const parts = [];
  if (textPaths.length) parts.push(git(['diff', 'HEAD', '--', ...textPaths], snapshotPath()));
  for (const file of added) parts.push(addedFilePatch(file.path, file.text));
  return parts.join('');
}

function entry(path) {
  const blob = trackedBlob(path);
  if (!blob) throw new Error(`${path} 未被根仓库跟踪，登记件无法自洽。`);
  return { path, sha256: sha256(blob), bytes: blob.length };
}

function buildManifest() {
  const delta = collectDelta();
  const baseline = readJson(BASELINE_REL);
  const sizes = trackedBytes();
  const row = (item) => ({ ...entry(item.path), added: item.added, removed: item.removed });
  return {
    note: '由 `node scripts/openmaic-vendor.mjs export` 生成，请勿手改。人读的补丁说明见 shared/openmaic-baseline.json，重建步骤见 vendor/openmaic/README.md。',
    snapshotPath: SNAPSHOT,
    upstream: { repository: baseline.repository, commit: delta.head },
    patch: PATCH_REL,
    consumed: consumption(),
    // 体积棘轮：除内置化没做完之前，这里只允许持平或变小。变大必须有理由并重新导出。
    volume: {
      trackedFiles: sizes.files,
      trackedBytes: sizes.bytes,
      snapshotFiles: sizes.snapshotFiles,
      snapshotBytes: sizes.snapshotBytes,
    },
    patchedFiles: delta.modified.filter((item) => !item.binary && !item.modeOnly).map(row),
    modeOnlyFiles: delta.modified.filter((item) => item.modeOnly).map((item) => entry(item.path)),
    binaryFiles: delta.modified.filter((item) => item.binary).map((item) => entry(item.path)),
    newFiles: delta.added.map((item) => entry(item.path)),
    modeChanges: [...delta.modes].map(([path, change]) => ({ path, ...change })),
  };
}

/** 宿主到底消费了哪几个包：workspace 声明面 + 各 package.json 的声明，两者相减就是可以不管的包。 */
function consumption() {
  const pattern = /OpenMAIC\/packages\/@openmaic\/([\w-]+)/g;
  const workspace = [...readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8').matchAll(pattern)].map(
    (match) => match[1],
  );
  const declared = new Set();
  for (const file of HOST_MANIFESTS) {
    if (!existsSync(join(ROOT, file))) continue;
    const pkg = readJson(file);
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const name of Object.keys(pkg[field] || {})) {
        if (name.startsWith('@openmaic/')) declared.add(name.slice('@openmaic/'.length));
      }
    }
  }
  return {
    workspace: [...new Set(workspace)].sort(),
    declaredByHost: [...declared].sort(),
    workspaceOnly: [...new Set(workspace)].filter((name) => !declared.has(name)).sort(),
  };
}

/** `diff --git` 头给出补丁覆盖的文件，`+++ b/` 头给出真正带 hunk 的文件；差集就是「只改权限位」。 */
function patchFilePaths(patchText, header) {
  const pattern = header === '+++' ? /^\+\+\+ b\/(.+)$/gm : /^diff --git a\/(.+?) b\/(.+)$/gm;
  return [...patchText.matchAll(pattern)].map((match) => match[1].trim());
}

function trackedBytes() {
  let files = 0;
  let bytes = 0;
  let snapshotFiles = 0;
  let snapshotBytes = 0;
  for (const line of git(['ls-tree', '-r', '-l', 'HEAD']).split('\n').filter(Boolean)) {
    const match = /^\S+ \S+ [0-9a-f]+\s+(\d+)\t(.+)$/.exec(line);
    if (!match) continue;
    const size = Number(match[1]);
    files += 1;
    bytes += size;
    if (match[2].startsWith(`${SNAPSHOT}/`)) {
      snapshotFiles += 1;
      snapshotBytes += size;
    }
  }
  const megabytes = (value) => `${(value / 1048576).toFixed(0)}MB`;
  const share = ((snapshotBytes / bytes) * 100).toFixed(1);
  return {
    files,
    bytes,
    snapshotFiles,
    snapshotBytes,
    summary: `受控文件 ${files} 个 / ${megabytes(bytes)}，其中 ${SNAPSHOT}/ ${snapshotFiles} 个 / ${megabytes(snapshotBytes)}（占体积 ${share}%）`,
  };
}

/**
 * 登记件与受控快照的一致性检查。`OpenMAIC/.git` 缺失时只跳过依赖上游历史的几项——
 * 新克隆和 CI 就是这个状态，此时仍然核对得动，因为比的是根仓库自己的受控内容。
 */
export function verify() {
  if (!existsSync(join(ROOT, MANIFEST_REL)) || !existsSync(join(ROOT, PATCH_REL))) {
    const missing = `登记件缺失：跑 node scripts/openmaic-vendor.mjs export 生成 ${MANIFEST_REL} 与 ${PATCH_REL}`;
    return { ok: false, problems: [missing] };
  }
  const manifest = readJson(MANIFEST_REL);
  const patchText = readFileSync(join(ROOT, PATCH_REL), 'utf8');
  const baseline = readJson(BASELINE_REL);
  const problems = [];

  if (manifest.upstream?.commit !== baseline.commit) {
    problems.push(
      `上游基线不一致：manifest=${manifest.upstream?.commit}，${BASELINE_REL}=${baseline.commit}`,
    );
  }
  for (const [field, list] of Object.entries(listedFiles(manifest))) {
    for (const item of list) {
      const blob = trackedBlob(item.path);
      if (!blob) {
        problems.push(`${field} 登记的文件已不在受控快照里：${item.path}`);
        continue;
      }
      if (sha256(blob) !== item.sha256) problems.push(`${item.path} 的受控内容与登记哈希不符（${field}）`);
    }
  }

  const withHunks = new Set([...pathsOf(manifest, 'patchedFiles'), ...pathsOf(manifest, 'newFiles')]);
  const modeOnly = new Set(pathsOf(manifest, 'modeOnlyFiles'));
  const hunkPaths = new Set(patchFilePaths(patchText, '+++'));
  const sectionPaths = new Set(patchFilePaths(patchText, 'diff'));
  for (const path of withHunks) if (!hunkPaths.has(path)) problems.push(`补丁里没有可应用的 hunk：${path}`);
  for (const path of hunkPaths) if (!withHunks.has(path)) problems.push(`补丁里有未登记的 hunk：${path}`);
  for (const path of sectionPaths)
    if (!withHunks.has(path) && !modeOnly.has(path)) problems.push(`补丁里有未登记的段：${path}`);
  for (const path of modeOnly) {
    if (!sectionPaths.has(path)) problems.push(`权限位改动没有进补丁：${path}`);
    if (!manifest.modeChanges?.some((item) => item.path === path))
      problems.push(`${path} 只改权限位，却没进 modeChanges`);
  }

  const host = consumption();
  for (const name of manifest.consumed?.workspace || []) {
    if (!host.workspace.includes(name))
      problems.push(`workspace 已不再声明 @openmaic/${name}，清单需重新导出`);
  }
  for (const name of host.declaredByHost) {
    if (!manifest.consumed?.declaredByHost?.includes(name))
      problems.push(`宿主新增了 @openmaic/${name} 依赖，清单需重新导出`);
  }

  // 体积棘轮：受控快照的字节数只允许持平或变小。除内置化没做完之前，这条是防止 90% 继续长大的唯一硬约束。
  const sizes = trackedBytes();
  const recorded = manifest.volume || {};
  const megabytes = (value) => `${(value / 1048576).toFixed(1)}MB`;
  if (recorded.snapshotBytes !== undefined && sizes.snapshotBytes !== recorded.snapshotBytes) {
    const direction = sizes.snapshotBytes > recorded.snapshotBytes ? '变大' : '变小';
    problems.push(
      `${SNAPSHOT}/ 受控内容${direction}：登记 ${megabytes(recorded.snapshotBytes)}，实测 ${megabytes(sizes.snapshotBytes)}。变大要有理由并重新导出；变小通常意味着有人删了快照文件——那属于历史重写流程，见 vendor/openmaic/README.md。`,
    );
  }

  if (nestedRepoPresent()) {
    const head = gitOk(['rev-parse', 'HEAD'], snapshotPath())?.trim();
    if (head && head !== manifest.upstream.commit)
      problems.push(`OpenMAIC/.git 的 HEAD=${head.slice(0, 12)} 与登记基线不一致`);
    if (head === manifest.upstream.commit) {
      const dirty = gitOk(['status', '--porcelain'], snapshotPath())?.split('\n').filter(Boolean).length ?? 0;
      const registered = Object.values(listedFiles(manifest)).flat().length;
      if (dirty !== registered)
        problems.push(
          `嵌套仓库有 ${dirty} 项未提交改动，清单登记了 ${registered} 项——快照被改过却没有重新 export`,
        );
    }
    if (patchText && !gitAccepts(['apply', '-R', '--check', '-'], patchText, snapshotPath())) {
      problems.push('补丁无法对当前快照反向应用：内容与登记件已经分叉');
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    manifest,
    patchBytes: Buffer.byteLength(patchText),
    sizes,
  };
}

function exportVendor() {
  const manifest = buildManifest();
  const patchText = buildPatch(collectDelta());
  mkdirSync(dirname(join(ROOT, PATCH_REL)), { recursive: true });
  writeFileSync(join(ROOT, PATCH_REL), patchText);
  writeFileSync(join(ROOT, MANIFEST_REL), `${JSON.stringify(manifest, null, 2)}\n`);
  const prettier = join(ROOT, 'node_modules/prettier/bin/prettier.cjs');
  execFileSync(process.execPath, [prettier, '--write', MANIFEST_REL], { cwd: ROOT, stdio: 'pipe' });
  const counts = FILE_FIELDS.map((field) => `${field} ${manifest[field].length}`).join('、');
  const kb = (Buffer.byteLength(patchText) / 1024).toFixed(1);
  console.log(
    `已导出 OpenMAIC 本地改动登记件：基线 ${manifest.upstream.commit.slice(0, 12)}，${counts}，补丁 ${kb}KB。`,
  );
  console.log(`  - ${PATCH_REL}\n  - ${MANIFEST_REL}`);
  console.log('下一步：node scripts/openmaic-vendor.mjs verify --report 复核，然后把登记件与文档一起提交。');
}

// 被测试 import 时只导出函数，不能拿测试进程的 argv 去跑 CLI，否则一个 process.exit 就能吃掉整个测试会话。
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const command = process.argv[2] || 'verify';
  if (command === 'export') exportVendor();
  else if (command === 'verify') {
    const result = verify();
    for (const problem of result.problems) console.error(`✗ ${problem}`);
    if (process.argv.includes('--report') && result.manifest) {
      const consumed = result.manifest.consumed;
      const declared = consumed.declaredByHost.join('/');
      const unused = consumed.workspaceOnly.join('/') || '无';
      console.log(result.sizes.summary);
      console.log(
        `消费面：workspace ${consumed.workspace.join('/')}｜宿主 ${declared}｜仅声明未消费 ${unused}`,
      );
      const fields = FILE_FIELDS.map((field) => `${field} ${result.manifest[field].length}`).join('、');
      console.log(`登记件：${fields}，补丁 ${(result.patchBytes / 1024).toFixed(1)}KB`);
    }
    if (!result.ok) process.exit(1);
    console.log('✓ OpenMAIC 本地改动登记件与受控快照一致。');
  } else {
    console.error(`未知命令：${command}（可用：verify / export）`);
    process.exit(2);
  }
}
