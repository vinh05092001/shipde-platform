import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const api = join(root, 'apps/api');
const temporaryDirectory = join(root, '.oc/tmp');
mkdirSync(temporaryDirectory, { recursive: true });

if (process.env.NODE_ENV === 'production') {
  console.error('Local test database runner is forbidden in production (NODE_ENV=production)');
  process.exit(1);
}

function discover(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory()
        ? discover(path)
        : entry.name.endsWith('.supertest.spec.ts')
          ? [path]
          : [];
    })
    .sort();
}

// Same runtime choice as apps/api/test-manifest: Bun runs a plain suite with
// `bun <file>` and a node:test suite with `bun test <file>`. Suites that use the
// node:test mock API or nested t.test() stay on Node + tsx, because Bun's
// node:test layer does not implement them (oven-sh/bun#5090).
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const NODE_ONLY =
  /import\s*\{[^}]*\bmock\b[^}]*\}\s*from\s*'node:test'|\b(t|ctx|context)\.(mock\.|test\()|\bmock\.(method|fn|timers|getter|setter|module)\(/;
function command(file) {
  const source = readFileSync(file, 'utf8');
  if (!source.includes("from 'node:test'")) return [process.execPath, [file]];
  if (NODE_ONLY.test(source)) return ['node', ['--import', tsx, '--test', file]];
  return [process.execPath, ['test', file]];
}

const files = discover(join(api, 'src'));
if (files.length === 0) throw new Error('No API integration suites discovered');
let pass = 0;
let fail = 0;
const skips = [];
for (const file of files) {
  const name = relative(api, file).replaceAll('\\', '/');
  console.log(`RUN ${name} (TEST_DB=local)`);
  const [executable, args] = command(file);
  const result = spawnSync(executable, args, {
    cwd: api,
    env: {
      ...process.env,
      TEST_DB: 'local',
      NODE_ENV: process.env.NODE_ENV || 'test',
      TEMP: temporaryDirectory,
      TMP: temporaryDirectory,
      TMPDIR: temporaryDirectory,
      TSX_TSCONFIG_PATH: join(api, 'tsconfig.json'),
      NODE_COMPILE_CACHE: join(temporaryDirectory, 'node-compile-cache'),
      DATABASE_URL: 'postgresql://local-test.invalid/offline',
      REDIS_HOST: 'local-test.invalid',
      REDIS_PORT: '6379',
      S3_ENDPOINT: 'http://local-test.invalid',
      FRONTEND_URL: 'http://localhost:3000',
      APP_BASE_URL: 'http://localhost:3000',
      // Existing auth suites share the process-local fallback used by their test config.
      AUTH_TOKEN_SECRET: '',
      AUDIT_IDENTIFIER_HMAC_KEY: 'fixture-local-db-audit-hmac-key-32-chars',
    },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('SHIPDE_TEST_SKIP ')) {
      const skipped = JSON.parse(line.slice('SHIPDE_TEST_SKIP '.length));
      skips.push({ suite: name, ...skipped });
      console.log(`SKIP ${skipped.name}: ${skipped.reason}`);
    }
  }
  // Old suites can return successfully when PostgreSQL is absent. That is never local proof.
  if (
    result.error ||
    result.status !== 0 ||
    /skipped offline|Skipping live|FAIL_CLOSED/.test(output)
  ) {
    fail++;
    console.error(`FAIL ${name}: ${result.error?.message ?? `exit ${result.status}`}`);
    console.error(output);
  } else {
    pass++;
    console.log(`PASS ${name}`);
  }
}
console.log(`API integration suites: pass=${pass} skip=0 fail=${fail}`);
console.log(`CI-only scenarios skipped inside API suites: ${skips.length}`);
console.log('Redis/MinIO and worker/outbox integration: run bun run test:integration in CI.');
console.log(
  `SHIPDE_LOCAL_DB_RESULT ${JSON.stringify({ suites: { pass, skip: 0, fail }, skippedScenarios: skips })}`
);
process.exitCode = fail ? 1 : 0;
