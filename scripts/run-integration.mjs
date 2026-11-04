// Integration test runner.
//
// `pnpm verify` runs the same backend suite against PGlite so it needs no
// services. This entry point is the only one that requires a real PostgreSQL:
// set OLA_TEST_DATABASE_URL to a disposable database and the whole suite —
// migrations, advisory locks, pg_trgm search and the 009 demo purge — runs
// against it. Each test file creates and drops its own schema, so one shared
// database is enough for the CI service container.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const url = process.env.OLA_TEST_DATABASE_URL?.trim();
if (!url) {
  console.error('缺少 OLA_TEST_DATABASE_URL，集成测试需要可用的 PostgreSQL。');
  console.error('示例：OLA_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ola_test');
  process.exit(1);
}
if (/\/\/localhost|@127\.0\.0\.1|@\[::1\]/.test(url)) console.log('集成测试目标：本机 PostgreSQL');
else console.log('集成测试目标：外部 PostgreSQL');

const backend = resolve('backend');
const require = createRequire(resolve(backend, 'package.json'));
const tsx = require.resolve('tsx/cli');

try {
  execFileSync(process.execPath, [tsx, '--test', 'tests/*.test.ts'], {
    cwd: backend,
    stdio: 'inherit',
    env: process.env,
  });
} catch (error) {
  process.exit(error.status ?? 1);
}
