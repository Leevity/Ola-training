// Incremental formatting gate.
//
// The repository still contains large legacy modules written in a compact
// style. Reformatting them in bulk would discard `git blame`, so this check
// only enforces Prettier on:
//   * files added in this change, and
//   * modified files that were already Prettier-clean at the base revision.
//
// A modified legacy file therefore stays untouched, while anything new cannot
// drift away from the configured style. Line endings are not part of the
// judgement: the repository stores LF and the working tree may not, so both
// sides are compared as LF (see `workingSource`).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';

const base = process.argv[2] || process.env.FORMAT_BASE || 'HEAD';
const prettierCli = resolve('node_modules/prettier/bin/prettier.cjs');
const extensions = new Set(['.ts', '.tsx', '.mjs', '.js', '.json', '.css', '.md', '.yml', '.yaml']);
const ignored = /(^|\/)(node_modules|dist|\.next|data|evidence|\.ui-audit|audit|\.deploy|OpenMAIC)\//;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function run(args, options = {}) {
  try {
    // Call the Prettier CLI entry point directly: a `.cmd` shim cannot be
    // executed without a shell, and shell quoting breaks Windows paths.
    execFileSync(process.execPath, [prettierCli, ...args], {
      stdio: 'pipe',
      encoding: 'utf8',
      ...options,
    });
    return { ok: true, output: '' };
  } catch (error) {
    return { ok: false, output: `${error.stdout || ''}${error.stderr || ''}` };
  }
}

function isClean(source, path) {
  return run(['--check', '--stdin-filepath', path], { input: source }).ok;
}

// Both sides of the comparison must be seen in the same bytes. Prettier pins
// `endOfLine: "lf"` and git stores LF blobs, but a `core.autocrlf=true` checkout
// puts CRLF on disk, so reading the working file straight from disk made clean
// files fail locally and told people to run `prettier --write` on them — which
// would rewrite every line ending and destroy the blame this gate protects.
// The base revision is therefore compared as `git show` gives it (LF) and the
// working copy is normalized to the same thing before checking. On a Linux
// checkout this is a no-op.
function workingSource(path) {
  return readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
}

const changed = new Set();
// `R` is part of the filter on purpose: a staged rename reports as `RM` (renamed,
// then modified), and `--diff-filter` only matches the primary letter, so without
// `R` a moved-and-edited file disappears from this gate entirely. Below, the base
// lookup at the new path fails, which is exactly the "added file" branch — a move
// therefore has to arrive in Prettier form, the same rule as a brand-new file.
for (const line of git(['diff', '--name-only', '--diff-filter=AMR', base]).split('\n').filter(Boolean)) {
  changed.add(line);
}
for (const line of git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
  changed.add(line);
}

const candidates = [...changed].filter(
  (path) => existsSync(path) && extensions.has(extname(path)) && !ignored.test(path.replaceAll('\\', '/')),
);

const skippedLegacy = [];
const failures = [];
const checked = [];

for (const path of candidates) {
  let baseSource;
  try {
    baseSource = execFileSync('git', ['show', `${base}:${path}`], { encoding: 'utf8', stdio: 'pipe' });
  } catch {
    baseSource = null; // Added file.
  }
  if (baseSource !== null && !isClean(baseSource, path)) {
    skippedLegacy.push(path);
    continue;
  }
  checked.push(path);
  if (!isClean(workingSource(path), path)) failures.push({ path });
}

console.log(`格式检查：${checked.length} 个文件已检查，${skippedLegacy.length} 个存量文件跳过。`);
if (skippedLegacy.length) {
  console.log(`  跳过（改动前即未格式化，不在本次重排）：${skippedLegacy.join(', ')}`);
}
if (failures.length) {
  console.error(`\n以下 ${failures.length} 个文件格式不符合 .prettierrc.json：`);
  for (const { path } of failures) console.error(`  - ${path}`);
  console.error('\n运行 `pnpm exec prettier --write <文件>` 修复。');
  process.exit(1);
}
