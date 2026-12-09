// Runs the API test commands listed in apps/api/test-manifest/ (TASK-AI-266).
//
// Each feature or area owns one file named NNN-<slug>.txt or NNNN-<slug>.txt
// (3- or 4-digit prefix, TASK-AI-273). Files run in ascending numeric prefix
// order, so 1010-x runs after 985-y, ties broken by file name; lines run in
// order, one shell command per line, and blank lines and lines starting with #
// are skipped. Each command runs through the platform shell the way package
// scripts run (cmd.exe on Windows, sh elsewhere), with the inherited
// environment and apps/api as its directory.
// The run stops at the first failing command and exits with its exit code.
// `--list` prints the commands instead of running them.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE_NAME = /^(\d{3,4})-[a-z0-9][a-z0-9-]*\.txt$/;

// Ascending numeric prefix, then file name; only called on names FILE_NAME accepts.
function byPrefix(a, b) {
  const diff = Number(FILE_NAME.exec(a)[1]) - Number(FILE_NAME.exec(b)[1]);
  if (diff) return diff;
  return a < b ? -1 : a > b ? 1 : 0;
}
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestDir = join(packageDir, 'test-manifest');

function fail(message) {
  console.error(`run-test-manifest: ${message}`);
  process.exit(1);
}

function loadCommands() {
  let names;
  try {
    names = readdirSync(manifestDir);
  } catch (error) {
    fail(`cannot read ${manifestDir}: ${error.code ?? 'unknown error'}`);
  }
  const unexpected = names.filter((name) => !FILE_NAME.test(name));
  if (unexpected.length) {
    fail(
      `unexpected entries (want NNN-slug.txt or NNNN-slug.txt): ${unexpected.sort().join(', ')}`
    );
  }
  if (!names.length) fail(`no manifest files in ${manifestDir}`);
  names.sort(byPrefix);

  const commands = [];
  for (const name of names) {
    let text;
    try {
      text = readFileSync(join(manifestDir, name), 'utf8');
    } catch (error) {
      fail(`cannot read ${name}: ${error.code ?? 'unknown error'}`);
    }
    const before = commands.length;
    text.split('\n').forEach((raw, index) => {
      const command = raw.trim();
      if (command && !command.startsWith('#')) commands.push({ name, line: index + 1, command });
    });
    if (commands.length === before) fail(`${name} lists no commands`);
  }
  return commands;
}

// TASK-AI-270: the API runs its tests with Bun. A manifest line still written for the
// retired tsx/node:test runner (`tsx [--tsconfig X] --test [--test-concurrency=N] a.spec.ts ...`,
// optionally behind npx or pnpm exec) runs as one `bun test ./<spec>` per spec, in order, so a
// manifest merged from an older branch keeps working. Any other line runs unchanged.
const TSX_TEST =
  /^(?:npx |pnpm exec )?tsx(?: --tsconfig \S+)? --test(?: --test-concurrency=\d+)? (\S.*)$/;
function toBunCommand(command) {
  const m = TSX_TEST.exec(command);
  if (!m) return command;
  return m[1]
    .trim()
    .split(/\s+/)
    .map((spec) => `bun test ./${spec.replace(/^\.\//, '')}`)
    .join(' && ');
}

// Risk 3 (09/12 review): an unset NODE_ENV now means production. Test commands keep the
// development defaults they always had by naming the mode explicitly; `bun test` still sets
// NODE_ENV=test itself, and an explicit NODE_ENV or SHIPDE_ENV from the caller wins.
function testEnvironment(env = process.env) {
  if (env.NODE_ENV?.trim() || env.SHIPDE_ENV?.trim()) return env;
  return { ...env, SHIPDE_ENV: 'development' };
}

const commands = loadCommands();
if (process.argv.includes('--list')) {
  for (const { command } of commands) console.log(toBunCommand(command));
  process.exit(0);
}

for (const { name, line, command } of commands) {
  console.log(`\n> [${name}:${line}] ${command}`);
  const result = spawnSync(toBunCommand(command), {
    cwd: packageDir,
    env: testEnvironment(),
    shell: true,
    stdio: 'inherit',
  });
  if (result.status === 0) continue;
  const reason = result.error
    ? `could not start (${result.error.code ?? 'unknown error'})`
    : result.signal
      ? `was killed by ${result.signal}`
      : `exited with code ${result.status}`;
  console.error(`run-test-manifest: ${name}:${line} ${reason}: ${command}`);
  process.exit(result.status || 1);
}
