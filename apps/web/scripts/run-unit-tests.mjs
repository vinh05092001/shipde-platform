// Runs every apps/web unit test file (src/**/*.test.ts and *.test.tsx) with Bun,
// one process per file, in sorted path order. New test files are picked up by
// name, so adding one never edits package.json. A file that imports node:test or
// bun:test runs as `bun test ./<file>`; any other file is a plain script and runs
// as `bun <file>`. The run stops at the first failing file and exits with its exit
// code. `--list` prints the files instead.
//
// Files owned by their own package scripts are left out here:
//   regression-audit.test.ts   -> test:audit
//   e2e-scenarios.test.ts      -> test:e2e
//   preservation-smoke.test.ts -> test:baseline
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWN_SCRIPT = new Set([
  'src/tests/regression-audit.test.ts',
  'src/tests/e2e-scenarios.test.ts',
  'src/tests/preservation-smoke.test.ts',
]);
const TEST_FILE = /\.test\.tsx?$/;
const TEST_RUNNER_IMPORT = /from\s+['"](?:node|bun):test['"]/;

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(join(packageDir, 'src'), { recursive: true })
  .map((file) => `src/${String(file).split(sep).join('/')}`)
  .filter((file) => TEST_FILE.test(file) && !OWN_SCRIPT.has(file))
  .sort();

if (!files.length) {
  console.error('run-unit-tests: no test files found under src/');
  process.exit(1);
}
if (process.argv.includes('--list')) {
  for (const file of files) console.log(file);
  process.exit(0);
}

for (const file of files) {
  const usesTestRunner = TEST_RUNNER_IMPORT.test(readFileSync(join(packageDir, file), 'utf8'));
  const args = usesTestRunner ? ['test', `./${file}`] : [file];
  console.log(`\n> bun ${args.join(' ')}`);
  const result = spawnSync(process.execPath, args, { cwd: packageDir, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`run-unit-tests: ${file} failed (exit ${result.status ?? result.signal})`);
    process.exit(result.status ?? 1);
  }
}
console.log(`\nrun-unit-tests: ${files.length} files passed`);
