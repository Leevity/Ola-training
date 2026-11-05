// `any` 预算棘轮。守两件事：计数口径本身不许随人改（注释里的 any 不算、many 不算、真实写法要算），
// 以及基线方向只许变短。测试一律走 CLI，不去 import 脚本内部函数——判据属于这条命令的行为；
// 把内部函数导出来测，等于给一个只该有一条口径的脚本开了第二套契约。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const BUDGET_REL = 'backend/src/any-budget.json';

type Budget = {
  note: string;
  scope: string;
  total: number;
  files: number;
  rows: { file: string; count: number }[];
};
type Run = { status: number; stdout: string; stderr: string };
type Measurement = {
  total: number;
  files: number;
  rows: { file: string; count: number }[];
  ceiling: number;
  budget: number;
  ok: boolean;
  problems: string[];
};

function runCli(args: string[], input = ''): Run {
  try {
    const stdout = execFileSync(process.execPath, ['scripts/count-any.mjs', ...args], {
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

/** 口径探针：一份源码从 stdin 喂进去，拿回这条口径数到的 `any` 处数。 */
function countOf(source: string): number {
  const { status, stdout } = runCli(['--count-stdin'], source);
  assert.equal(status, 0, `--count-stdin 异常退出：${stdout}`);
  return Number(stdout.trim());
}

const budget = () => JSON.parse(readFileSync(resolve(ROOT, BUDGET_REL), 'utf8')) as Budget;
const measured = (args: string[] = []) => {
  const run = runCli(['--json', ...args]);
  return { run, value: JSON.parse(run.stdout) as Measurement };
};

test('口径：注释里的 any 不进计数，代码本体原样留着', () => {
  assert.equal(
    countOf('/** 这里以前写的是 any，现在改成 unknown 了。 */\nconst a: unknown = 1;\n// 又一次提到 any\n'),
    0,
  );
  // 判据的另一半：注释里那处不算，代码里那处必须算，否则「剥注释」会退化成「整行都不要」。
  assert.equal(countOf('const row: any = 1; // 这里以前也是 any\n'), 1);
});

test('口径：只数独立单词，many 与 anything 不算，真实写法都要算', () => {
  assert.equal(countOf('const manyThings = 1;\nconst anythingElse = 2;\n'), 0);
  assert.equal(
    countOf('const a: Record<string, any> = {};\nconst b: any[] = [];\nconst c = value as any;\n'),
    3,
  );
});

test('口径：跨行块注释整段摘掉，URL 里的双斜杠不被当成行注释', () => {
  assert.equal(countOf('/*\n * 说明：以前各处 as any 满天飞\n */\nconst v: any = 1;\n'), 1);
  assert.equal(countOf("const url = 'https://api.example.com/v1'; // any\n"), 0);
});

test('基线自洽：总额等于逐文件点名之和，且每一处都在允许名单里', () => {
  const current = budget();
  assert.equal(current.scope, 'backend/src');
  assert.equal(
    current.rows.reduce((sum, row) => sum + row.count, 0),
    current.total,
    '基线的总数与逐文件名册必须同一个口径，否则「还剩几处」又有两种说法',
  );
  assert.equal(current.files, current.rows.length);
  assert.deepEqual(
    [...new Set(current.rows.map((row) => row.file))].filter((file) => file !== 'backend/src/db.ts'),
    [],
    'db.ts 的 Row 之外再留 any，要在同一批里说明理由并重跑 `node scripts/count-any.mjs --write`',
  );
  assert.match(current.note, /只许/);
});

test('棘轮方向：工作副本不高于基线，CLI 就得以 0 退出', () => {
  const current = budget();
  const { run, value } = measured();
  assert.equal(run.status, 0, `棘轮检查失败：${run.stdout}${run.stderr}`);
  assert.equal(value.ok, true);
  assert.deepEqual(value.problems, []);
  assert.ok(value.total <= current.total, `any 从基线 ${current.total} 涨到 ${value.total}`);
  assert.ok(value.files <= current.files, `命中文件数从基线 ${current.files} 涨到 ${value.files}`);
  assert.equal(value.budget, current.total);
  assert.equal(value.ceiling, current.total);
});

test('失败分支真的会红：总额超上限点名「超过上限」，名册外的文件点名「基线里没有这个文件」', () => {
  const { value: passing } = measured();
  const overLine = runCli(['--ceiling', String(Math.max(passing.total - 1, 0))]);
  assert.equal(overLine.status, 1, '把上限压到实测值以下却没有失败，这条棘轮是空的');
  assert.match(overLine.stderr, /超过上限/);
  assert.match(overLine.stderr, /count-any\.mjs --write/);

  // 测试目录里还留着 any（这条预算只管 backend/src），拿它当「名册外文件」的天然样本。
  const { run, value } = measured(['backend/tests']);
  assert.equal(run.status, 1);
  assert.equal(value.ok, false);
  assert.match(value.problems.join('\n'), /基线里没有这个文件/);
});

test('同一口径能统计历史版本：HEAD 的 any 不少于工作副本', () => {
  const { value: head } = measured(['--ref', 'HEAD']);
  const { value: now } = measured();
  assert.ok(head.rows.length > 0, 'HEAD 版本本该还有可点名的 any');
  assert.ok(head.total >= now.total, `HEAD ${head.total} < 工作副本 ${now.total}，这条棘轮的统计方向有问题`);
});

test('未知参数直接拒绝，不静悄悄按默认口径跑', () => {
  const { status, stderr } = runCli(['--coount-stdin']);
  assert.equal(status, 2);
  assert.match(stderr, /未知参数/);
});
