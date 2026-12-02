// Runs every apps/web unit test file (src/**/*.test.ts and *.test.tsx) with tsx,
// one process per file, in sorted path order. New test files are picked up by
// name, so adding one never edits package.json. The run stops at the first
// failing file and exits with its exit code. `--list` prints the files instead.
//
// Files owned by their own package scripts are left out here:
//   regression-audit.test.ts   -> test:audit
//   e2e-scenarios.test.ts      -> test:e2e
//   preservation-smoke.test.ts -> test:baseline
import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWN_SCRIPT = new Set([
  'src/tests/regression-audit.test.ts',
  'src/tests/e2e-scenarios.test.ts',
  'src/tests/preservation-smoke.test.ts',
]);

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = globSync('src/**/*.test.{ts,tsx}', { cwd: packageDir })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => !OWN_SCRIPT.has(file))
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
  console.log(`\n> tsx ${file}`);
  const result = spawnSync(`tsx ${file}`, { cwd: packageDir, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    console.error(`run-unit-tests: ${file} failed (exit ${result.status ?? result.signal})`);
    process.exit(result.status ?? 1);
  }
}
console.log(`\nrun-unit-tests: ${files.length} files passed`);
