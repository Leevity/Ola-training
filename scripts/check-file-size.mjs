#!/usr/bin/env node
/**
 * 后端单文件尺寸棘轮：`backend/src` 里每个源码文件的字节数只许变短，不许变长。
 *
 * 为什么要有这个脚本：REFACTOR_PLAN 的 P2·2.3「按资源拆文件」把验收写成「三个热文件各 < 15 KB」，
 * 这句话在文档里没有可执行口径——文件拆完就没人再量，下次往里加 4 KB 处理器不会有任何东西变红。
 * 这里把口径钉成一条命令：
 *   - 范围是 `backend/src` 下 git 可见的 `.ts/.tsx/.mjs/.js`，未跟踪的新文件也算，
 *     所以「新拆一个巨型文件」当场违规（与 `count-any.mjs` 同一套扩展名与 git 口径）；
 *   - 字节按 UTF-8 + LF 计：Windows 检出可能是 CRLF，`core.autocrlf` 会凭空加一倍的换行字节，
 *     与 `check-format.mjs` 同理，两边先归一成 LF，「现在 vs 历史」才只反映代码变化；
 *   - 基线 `backend/src/file-budget.json` 只登记超预算的文件，逐文件点名字节数。
 * 判据三条一起才防得住假收敛：单个文件超过登记值违规、超预算文件总数变多违规、
 * 冒出一个没登记就超预算的文件一律违规；拆成多个小文件让总字节变大是允许的，
 * 因为预算管的是「一个文件要不要读完一整份才能改」。
 * `--ref <rev>` 用同一口径统计历史版本（「拆之前 36 KB」因此不是口头数字）；
 * `--write` 在确实要收紧口径时把实测写成基线；`--limit <字节>` 临时压低预算，只用于验证失败分支真的会红；
 * `--stdin-bytes` 只量 stdin 传进来的那份内容，是口径探针。
 *
 * 用法：
 *   node scripts/check-file-size.mjs [scope...]     对照基线做棘轮检查（默认 backend/src）
 *   node scripts/check-file-size.mjs --ref <rev>    用同一口径统计某个历史版本
 *   node scripts/check-file-size.mjs --write        把实测写成基线
 *   node scripts/check-file-size.mjs --json         机器可读输出，给测试和 CI 用
 *   node scripts/check-file-size.mjs --limit <n>    临时压低单文件预算，用来验证失败分支
 *   node scripts/check-file-size.mjs --budget <路径> 换一份登记名册（测试用），默认 backend/src/file-budget.json
 *   node scripts/check-file-size.mjs --stdin-bytes  只量 stdin：换行归一与字节口径探针
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_REL = 'backend/src/file-budget.json';
const DEFAULT_SCOPES = ['backend/src'];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js']);
const LIMIT = 15 * 1024;

function git(list) {
  return execFileSync('git', list, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** 字节数按 UTF-8、LF 计——换行风格不该让同一个文件在两台机器上算出两个尺寸。 */
const bytesOf = (source) => Buffer.byteLength(source.replaceAll('\r\n', '\n'), 'utf8');

/** 跟踪文件 + 未跟踪新文件都进口径；产物与 `.d.ts` 不算。`ref` 存在时只看那个版本。 */
function sourceFiles(ref, scope) {
  const list = ref
    ? git(['ls-tree', '-r', '--name-only', ref, '--', scope])
    : `${git(['ls-files', '--', scope])}\n${git(['ls-files', '--others', '--exclude-standard', '--', scope])}`;
  return [...new Set(list.split('\n').filter(Boolean))]
    .filter((file) => SOURCE_EXTENSIONS.has(extname(file)) && !file.endsWith('.d.ts'))
    .sort();
}

/**
 * 按口径量若干目录：逐文件字节数、文件数与总字节。
 * 「超预算清单」不在这里算——它取决于本次生效的 limit，`--limit` 压低预算时才看得见失败分支。
 */
function measure({ ref = '', scopes = DEFAULT_SCOPES } = {}) {
  const read = (file) => (ref ? git(['show', `${ref}:${file}`]) : readFileSync(resolve(ROOT, file), 'utf8'));
  const rows = [];
  for (const scope of scopes)
    for (const file of sourceFiles(ref, scope)) rows.push({ file, bytes: bytesOf(read(file)) });
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  return { limit: LIMIT, files: rows.length, total, rows };
}

/** 超过 `limit` 的文件，按字节倒序；同尺寸按文件名排，输出才稳定可 diff。 */
const overLimit = (rows, limit) =>
  rows.filter((row) => row.bytes > limit).sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));

/**
 * 三条判据：没登记就超预算、登记的又涨长、超预算的文件数变多。
 * `limit` 只压低「超预算」这条判据（测试用它点亮失败分支），登记名册始终按基线走。
 * 已瘦回预算内的登记文件不算违规，只提示退出登记——否则「把大文件拆小」这件事本身会变红。
 */
function problems(measured, budget, limit) {
  const listed = new Map(budget.rows.map((row) => [row.file, row.bytes]));
  const found = [];
  const retired = [];
  for (const row of measured.over) {
    const allowed = listed.get(row.file);
    if (allowed === undefined)
      found.push(`${row.file} ${row.bytes} 字节，超过单文件预算 ${limit}，且不在登记里`);
    else if (row.bytes > allowed) found.push(`${row.file} 从登记的 ${allowed} 涨到 ${row.bytes} 字节`);
  }
  if (measured.over.length > budget.files)
    found.push(`超预算文件从 ${budget.files} 个变成 ${measured.over.length} 个`);
  for (const row of budget.rows)
    if (row.bytes <= limit && !measured.over.some((item) => item.file === row.file)) retired.push(row.file);
  return { found, retired };
}

function parseArgs(argv) {
  const parsed = {
    ref: '',
    limit: Number.NaN,
    json: false,
    write: false,
    stdin: false,
    budget: BUDGET_REL,
    scopes: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--ref') parsed.ref = argv[++index] ?? '';
    else if (arg === '--limit') parsed.limit = Number(argv[++index]);
    else if (arg === '--budget') parsed.budget = argv[++index] ?? '';
    else if (arg === '--json') parsed.json = true;
    else if (arg === '--write') parsed.write = true;
    else if (arg === '--stdin-bytes') parsed.stdin = true;
    else if (!arg.startsWith('-')) parsed.scopes.push(arg);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!parsed.scopes.length) parsed.scopes = DEFAULT_SCOPES;
  if (!parsed.budget) throw new Error('--budget 需要一个基线文件路径');
  return parsed;
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const report = (rows) =>
  rows
    .map((row) => `  ${String(row.bytes).padStart(6)}  ${kb(row.bytes).padStart(8)}  ${row.file}`)
    .join('\n');

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.message || error));
    return 2;
  }

  // 口径探针：stdin 进、字节数出，不碰基线也不碰 git。测试用它钉住「CRLF 与 LF 同尺寸」。
  if (options.stdin) {
    process.stdout.write(`${bytesOf(readFileSync(0, 'utf8'))}\n`);
    return 0;
  }

  const measured = measure({ ref: options.ref, scopes: options.scopes });
  const { total, files, rows } = measured;
  // --limit 只压低「超预算」这条判据（测试用它点亮失败分支）；基线文件本身不许被它改掉，
  // 所以 `--write` 始终按 `measured.limit` 那份清单登记。
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : measured.limit;
  const over = overLimit(rows, limit);

  if (options.ref) {
    if (options.json)
      process.stdout.write(`${JSON.stringify({ ref: options.ref, limit, files, total, over })}\n`);
    else {
      console.log(
        `${options.ref}：${files} 个后端源码文件，其中超 ${limit} 字节的 ${over.length} 个，口径总字节 ${total}。`,
      );
      if (over.length) console.log(report(over));
    }
    return 0;
  }

  // `--budget` 让测试能拿一份人造名册点亮「涨过登记值」与「已退出预算」两条分支，
  // 默认就是仓库里的 `backend/src/file-budget.json`。
  const budgetPath = resolve(ROOT, options.budget);
  const budget = JSON.parse(readFileSync(budgetPath, 'utf8'));

  if (options.write) {
    const registered = limit === measured.limit ? over : overLimit(rows, measured.limit);
    const next = { ...budget, limit: measured.limit, files: registered.length, total, rows: registered };
    writeFileSync(budgetPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    console.log(`已写入后端尺寸基线：超预算 ${registered.length} 个文件，口径总字节 ${total}`);
    if (registered.length) console.log(report(registered));
    return 0;
  }

  const { found, retired } = problems({ limit, files, total, over }, budget, limit);

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ limit, files, total, over, retired, budget: { limit: budget.limit, files: budget.files, total: budget.total }, ok: !found.length, problems: found })}\n`,
    );
    return found.length ? 1 : 0;
  }

  console.log(
    `后端源码 ${files} 个文件、口径总字节 ${total}（基线 ${budget.total}）；超 ${limit} 字节 ${over.length} 个（登记 ${budget.files} 个）。`,
  );
  if (over.length) console.log(report(over));
  if (found.length) {
    console.error(
      `\n尺寸预算被突破：\n${found.map((line) => `  - ${line}`).join('\n')}\n` +
        '超预算的文件要按资源拆开（参照 backend/src/admin/ 与 backend/src/learning/training/ 的做法）。' +
        '确实要收紧口径，就在同一批里说明理由并重跑 `node scripts/check-file-size.mjs --write`。',
    );
    return 1;
  }
  if (retired.length)
    console.log(
      `登记里 ${retired.length} 个文件已瘦回预算内（${retired.join(', ')}），运行 \`node scripts/check-file-size.mjs --write\` 让它们退出登记。`,
    );
  console.log(
    over.length === budget.files && total === budget.total
      ? `与基线持平；超预算的文件点名在 ${BUDGET_REL}，口径见该文件的 note。`
      : `超预算文件数 ${over.length} 对基线 ${budget.files}，口径见 ${BUDGET_REL}。`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
