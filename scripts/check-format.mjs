// Incremental formatting gate.
//
// The repository still contains large legacy modules written in a compact
// style. Reformatting them in bulk would discard `git blame`, so this check
// only enforces Prettier on:
//   * files added in this change, and
//   * modified files that were already Prettier-clean at the base revision.
//
// A modified legacy file therefore stays untouched, while anything new cannot
// drift away from the configured style.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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

const changed = new Set();
for (const line of git(['diff', '--name-only', '--diff-filter=AM', base]).split('\n').filter(Boolean)) {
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
  const result = run(['--check', path]);
  if (!result.ok) failures.push({ path, output: result.output });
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
