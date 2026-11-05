#!/usr/bin/env node
/**
 * `any` 预算棘轮：统计后端源码里 `any` 的出现次数，只许下降，不许上升。
 *
 * 为什么要有这个脚本：REFACTOR_PLAN 里「75 → 30」这类口径以前只写在文档里，靠人复查，
 * 一句「这里以前是 any」的注释就能把计数口径带偏。这里把口径钉死成一条命令：
 *   - 先剥掉注释（块注释与行注释），说明文字里提到 `any` 不算数；
 *   - 只匹配独立单词 `any`，所以 `many`、`anything` 不算；
 *   - 只统计 git 跟踪的源码，产物与未跟踪草稿不进口径。
 * 基线 backend/src/any-budget.json 按文件点名列出每一处：总数只许变短、已登记文件只许变短、
 * 冒出新文件一律算违规——三条一起才防得住「A 文件清了 3 处、B 文件加 3 处」这种假收敛。
 * `--ref <rev>` 用同一口径统计历史版本，「改造前是多少」因此不是一个口头数字；
 * `--write` 在确实要收紧口径时把实测写成基线。
 *
 * 用法：
 *   node scripts/count-any.mjs [scope...]       对照基线做棘轮检查（默认 backend/src）
 *   node scripts/count-any.mjs --ref <rev>      用同一口径统计某个历史版本
 *   node scripts/count-any.mjs --write          把实测值写成基线
 *   node scripts/count-any.mjs --json           机器可读输出，给测试和 CI 用
 *   node scripts/count-any.mjs --count-stdin    只数 stdin 传进来的那份源码：口径探针
 *   node scripts/count-any.mjs --ceiling <n>    临时压低总额上限，用来验证失败分支真的会红
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_REL = 'backend/src/any-budget.json';
const DEFAULT_SCOPES = ['backend/src'];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js']);

/**
 * 去掉注释，保留其余字节与换行位置（行号不变，报错时能对上原文）。
 * 顺序很重要：先整块摘掉块注释，再摘掉行注释，所以写在块注释里的 `//` 不会被当成第二遍的起点。
 * 已知口径偏差：字符串里出现 `//` 且前面不是冒号时会被多摘一点——那行剩下的部分不再参与计数，
 * 只会把数字往小了偏；而这条预算要守的是「不许上升」，偏小那一侧由 tsc 与 code review 兜。
 */
function stripComments(source) {
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:])\/\/[^\n]*/g, (whole, prefix) => prefix + blank(whole.slice(prefix.length)));
}

/** 一份源码剥掉注释后还剩几处独立单词 `any`。 */
function countAny(source) {
  return (stripComments(source).match(/\bany\b/g) || []).length;
}

function git(...list) {
  return execFileSync('git', list, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/**
 * `ref` 存在时按那个版本的目录树列文件，否则按当前索引；两边用同一套扩展名过滤，
 * 「改造前 vs 现在」的差值才只反映代码变化，不反映文件枚举方式的变化。
 */
function trackedFiles(ref, scope) {
  const list = ref ? git('ls-tree', '-r', '--name-only', ref, '--', scope) : git('ls-files', '--', scope);
  return list.split('\n').filter((file) => SOURCE_EXTENSIONS.has(extname(file)) && !file.endsWith('.d.ts'));
}

/** 按口径统计若干目录，返回总数、命中文件数与逐文件明细（按命中数倒序）。 */
function measure({ ref = '', scopes = DEFAULT_SCOPES } = {}) {
  const read = (file) => (ref ? git('show', `${ref}:${file}`) : readFileSync(resolve(ROOT, file), 'utf8'));
  const rows = [];
  let total = 0;
  for (const scope of scopes) {
    for (const file of trackedFiles(ref, scope)) {
      const count = countAny(read(file));
      if (count) rows.push({ file, count });
      total += count;
    }
  }
  rows.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  return { total, files: rows.length, rows };
}

/**
 * 与基线的偏差分三类判：总额涨、已登记文件涨、冒出新文件。
 * `ceiling` 只压低「总额」那一条（测试用它点亮失败分支），登记名册始终按基线走。
 */
function problems({ total, rows }, budget, ceiling) {
  const listed = new Map(budget.rows.map((row) => [row.file, row.count]));
  const found = [];
  if (total > ceiling)
    found.push(
      ceiling === budget.total
        ? `总数从基线 ${budget.total} 涨到 ${total}`
        : `总数 ${total} 超过上限 ${ceiling}（基线 ${budget.total}，本次由 --ceiling 压低）`,
    );
  for (const row of rows) {
    const allowed = listed.get(row.file);
    if (allowed === undefined) found.push(`${row.file} 有 ${row.count} 处 any，基线里没有这个文件`);
    else if (row.count > allowed) found.push(`${row.file} 从基线 ${allowed} 涨到 ${row.count} 处`);
  }
  return found;
}

function parseArgs(argv) {
  const parsed = { ref: '', ceiling: Number.NaN, json: false, write: false, stdin: false, scopes: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--ref') parsed.ref = argv[++index] ?? '';
    else if (arg === '--ceiling') parsed.ceiling = Number(argv[++index]);
    else if (arg === '--json') parsed.json = true;
    else if (arg === '--write') parsed.write = true;
    else if (arg === '--count-stdin') parsed.stdin = true;
    else if (!arg.startsWith('-')) parsed.scopes.push(arg);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!parsed.scopes.length) parsed.scopes = DEFAULT_SCOPES;
  return parsed;
}

const pad = (count) => String(count).padStart(3);
const report = (rows) => rows.map((row) => `  ${pad(row.count)}  ${row.file}`).join('\n');

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.message || error));
    return 2;
  }

  // 口径探针：stdin 进、计数出，不碰基线也不碰 git。测试用它把「注释不算、many 不算」钉住，
  // 而不是去 import 内部函数——判据属于这条命令的行为，不属于它的实现。
  if (options.stdin) {
    process.stdout.write(`${countAny(readFileSync(0, 'utf8'))}\n`);
    return 0;
  }

  const measured = measure({ ref: options.ref, scopes: options.scopes });
  const { total, files, rows } = measured;
  const budget = JSON.parse(readFileSync(resolve(ROOT, BUDGET_REL), 'utf8'));

  if (options.ref) {
    if (options.json) process.stdout.write(`${JSON.stringify(measured)}\n`);
    else {
      console.log(`${options.ref} any 计数（已剥注释）：${total} 处，分布在 ${files} 个文件。`);
      if (rows.length) console.log(report(rows));
    }
    return 0;
  }

  if (options.write) {
    const next = { ...budget, total, files, rows };
    writeFileSync(resolve(ROOT, BUDGET_REL), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    console.log(`已写入 any 预算基线：total=${total} files=${files}`);
    if (rows.length) console.log(report(rows));
    return 0;
  }

  // --ceiling 只压低总额那一条，用来验证「超预算就红」真的会红；基线文件本身不许被它改掉。
  const ceiling = Number.isFinite(options.ceiling) ? options.ceiling : budget.total;
  const found = problems(measured, budget, ceiling);
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ ...measured, ceiling, budget: budget.total, ok: !found.length, problems: found })}\n`,
    );
    return found.length ? 1 : 0;
  }

  console.log(
    `工作副本 any 计数（已剥注释）：${total} 处，分布在 ${files} 个文件；基线 ${budget.total} 处。`,
  );
  if (rows.length) console.log(report(rows));
  if (found.length) {
    console.error(
      `\nany 预算被突破：\n${found.map((line) => `  - ${line}`).join('\n')}\n` +
        '新增的 any 要换成 unknown + 收窄（backend/src/json-value.ts）或已有的行/实体类型。' +
        '确实要放宽口径，就在同一批里说明理由并重跑 `node scripts/count-any.mjs --write`。',
    );
    return 1;
  }
  console.log(
    total === budget.total
      ? `与基线持平；剩余每一处都点名在 ${BUDGET_REL}，口径见该文件的 note。`
      : `比基线少 ${budget.total - total} 处，运行 \`node scripts/count-any.mjs --write\` 把口径收到这个数。`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
