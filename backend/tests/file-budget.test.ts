// 后端单文件尺寸棘轮。守两件事：字节口径本身不许随人改（换行风格不算差异、UTF-8 按字节不按字符），
// 以及三条方向判据——没登记就超预算、登记过的又涨长、超预算的文件数变多。
// 测试一律走 CLI，不去 import 脚本内部函数：判据属于这条命令的行为，不属于它的实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const BUDGET_REL = 'backend/src/file-budget.json';
const SCRIPT = 'scripts/check-file-size.mjs';

type Budget = {
  note: string;
  scope: string;
  limit: number;
  total: number;
  files: number;
  rows: { file: string; bytes: number }[];
};
type Run = { status: number; stdout: string; stderr: string };
type Measurement = {
  limit: number;
  files: number;
  total: number;
  over: { file: string; bytes: number }[];
  retired?: string[];
  budget: { limit: number; files: number; total: number };
  ok: boolean;
  problems: string[];
};

function runCli(args: string[], input = ''): Run {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      input,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    assert.notEqual(failure.status, undefined, `CLI 以非退出码方式结束：${String(error)}`);
    return {
      status: failure.status ?? -1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}

/** 字节口径探针：传进去什么就当是什么，不碰 git 也不碰基线。 */
function bytesOf(source: string) {
  const run = runCli(['--stdin-bytes'], source);
  assert.equal(run.status, 0, run.stderr);
  return Number(run.stdout.trim());
}

const budget = (): Budget => JSON.parse(readFileSync(resolve(ROOT, BUDGET_REL), 'utf8'));

function measured(args: string[] = []) {
  const run = runCli(['--json', ...args]);
  assert.doesNotThrow(
    () => JSON.parse(run.stdout),
    `--json 输出不是 JSON（退出码 ${run.status}）：${run.stdout}${run.stderr}`,
  );
  const parsed = JSON.parse(run.stdout) as Measurement;
  return { ...parsed, status: run.status, stderr: run.stderr };
}

/** 人造一份登记名册，用来点亮「涨过登记值」与「已瘦回预算内」这两条只能靠名册触发的分支。 */
function withRegister(rows: { file: string; bytes: number }[], files = 999) {
  const path = join(mkdtempSync(join(tmpdir(), 'ola-file-budget-')), 'register.json');
  writeFileSync(
    path,
    JSON.stringify({ note: '测试用名册', scope: 'backend/src', limit: 15360, total: 999999999, files, rows }),
    'utf8',
  );
  return ['--budget', path.replace(/\\/g, '/')];
}

test('字节口径：CRLF 与 LF 同尺寸，中文按 UTF-8 字节而非字符计', () => {
  assert.equal(bytesOf('a\r\nb\r\nc'), bytesOf('a\nb\nc'));
  assert.equal(bytesOf('a\r\nb\r\nc'), 5, '换行归一后每个换行只占 1 字节');
  // 「中文」在 UTF-8 里是 6 个字节；按字符数算就会把中文文件报小，两个平台的口径也会分叉。
  assert.equal(bytesOf('中文'), 6);
  assert.equal(bytesOf(''), 0);
});

test('基线自洽：登记的都是超预算文件，且 files 与 rows 一一对应', () => {
  const base = budget();
  assert.equal(base.limit, 15 * 1024, '单文件预算是计划里的 15 KB');
  assert.equal(base.scope, 'backend/src');
  assert.equal(base.files, base.rows.length);
  for (const row of base.rows)
    assert.ok(row.bytes > base.limit, `${row.file} 登记了 ${row.bytes} 字节，其实没超预算`);
  const sorted = [...base.rows].sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  assert.deepEqual(
    base.rows.map((row) => `${row.file}:${row.bytes}`),
    sorted.map((row) => `${row.file}:${row.bytes}`),
    '登记顺序就是「最该拆的排前面」',
  );
  assert.match(base.note, /只许/, '基线要写清方向：只许变短');
});

test('棘轮方向：当前工作副本不违规，超预算文件数不多于登记数', () => {
  const base = budget();
  const now = measured();
  assert.equal(now.status, 0, now.stderr);
  assert.equal(now.ok, true, now.problems.join('\n'));
  assert.deepEqual(now.problems, []);
  assert.equal(now.limit, base.limit);
  assert.ok(now.over.length <= base.files, `超预算 ${now.over.length} 个 > 登记 ${base.files} 个`);
  const listed = new Map(base.rows.map((row) => [row.file, row.bytes]));
  for (const row of now.over) {
    const allowed = listed.get(row.file);
    assert.notEqual(allowed, undefined, `${row.file} 超预算却没登记`);
    assert.ok(row.bytes <= (allowed as number), `${row.file} 超过登记值`);
  }
  // 拆完的热文件族必须整体在预算内——这是 P2·2.3 的验收线，不是口头结论。
  // 按「聚合文件 + 同名目录」判，往这两个目录里新加一个 20 KB 的文件同样会红。
  const inFamily = (file: string, family: string) => file === `${family}.ts` || file.startsWith(`${family}/`);
  for (const family of ['backend/src/admin', 'backend/src/learning/training'])
    assert.ok(!now.over.some((row) => inFamily(row.file, family)), `${family} 里还有超预算文件`);
});

test('总额口径包含未跟踪新文件：没登记就超预算一律点名', () => {
  const lowered = measured(['--limit', '10000']);
  assert.equal(lowered.status, 1, '压低预算后必须变红');
  assert.equal(lowered.ok, false);
  assert.ok(
    lowered.problems.some((line) => /超过单文件预算 10000，且不在登记里/.test(line)),
    lowered.problems.join('\n'),
  );
  // 人读那一侧要给可执行的下一步，而不是只说「超了」。
  const text = runCli(['--limit', '10000']);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /尺寸预算被突破/);
  assert.match(text.stderr, /check-file-size\.mjs --write/);
});

test('登记过的文件涨回去会变红，瘦回预算内只提示退出登记', () => {
  const grew = measured([...withRegister([{ file: 'backend/src/auth.ts', bytes: 100 }]), '--limit', '19000']);
  assert.equal(grew.status, 1);
  assert.ok(
    grew.problems.some((line) => /从登记的 100 涨到 \d+ 字节/.test(line)),
    grew.problems.join('\n'),
  );

  const retired = measured(withRegister([{ file: 'backend/src/admin.ts', bytes: 100 }]));
  assert.deepEqual(retired.retired, ['backend/src/admin.ts'], '登记值已在预算内，要提示把这行从名册删掉');
});

test('--ref 用同一口径统计历史版本，且 --limit 在历史路径上同样生效', () => {
  const run = runCli(['--json', '--ref', 'HEAD']);
  assert.equal(run.status, 0, run.stderr);
  const head = JSON.parse(run.stdout) as {
    limit: number;
    files: number;
    total: number;
    over: { file: string; bytes: number }[];
  };
  assert.equal(head.limit, 15 * 1024);
  assert.ok(head.files >= 50, `HEAD 只量到 ${head.files} 个文件，口径可能漂了`);
  assert.ok(head.total > 0);
  for (const row of head.over) assert.ok(row.bytes > head.limit, `${row.file} 不算超预算却进了清单`);
  const lowered = JSON.parse(runCli(['--json', '--ref', 'HEAD', '--limit', '5000']).stdout) as {
    over: unknown[];
  };
  assert.ok(
    lowered.over.length > head.over.length,
    `压低预算后清单必须变长：${lowered.over.length} 对 ${head.over.length}`,
  );
});

test('未知参数直接退出码 2，不静默按默认口径跑一遍', () => {
  const run = runCli(['--wrote']);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /未知参数：--wrote/);
});
