// Runs the API test commands listed in apps/api/test-manifest/ (TASK-AI-266).
//
// Each feature or area owns one file named NNN-<slug>.txt. Files run in sorted
// filename order and their lines in order, one shell command per line; blank
// lines and lines starting with # are skipped. Each command runs through the
// platform shell exactly as pnpm runs a package script (cmd.exe on Windows,
// sh elsewhere), with the inherited environment and apps/api as its directory.
// The run stops at the first failing command and exits with its exit code.
// `--list` prints the commands instead of running them.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE_NAME = /^\d{3}-[a-z0-9][a-z0-9-]*\.txt$/;
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestDir = join(packageDir, 'test-manifest');

function fail(message) {
  console.error(`run-test-manifest: ${message}`);
  process.exit(1);
}

function loadCommands() {
  let names;
  try {
    names = readdirSync(manifestDir).sort();
  } catch (error) {
    fail(`cannot read ${manifestDir}: ${error.code ?? 'unknown error'}`);
  }
  const unexpected = names.filter((name) => !FILE_NAME.test(name));
  if (unexpected.length) fail(`unexpected entries (want NNN-slug.txt): ${unexpected.join(', ')}`);
  if (!names.length) fail(`no manifest files in ${manifestDir}`);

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

const commands = loadCommands();
if (process.argv.includes('--list')) {
  for (const { command } of commands) console.log(command);
  process.exit(0);
}

for (const { name, line, command } of commands) {
  console.log(`\n> [${name}:${line}] ${command}`);
  const result = spawnSync(command, { cwd: packageDir, shell: true, stdio: 'inherit' });
  if (result.status === 0) continue;
  const reason = result.error
    ? `could not start (${result.error.code ?? 'unknown error'})`
    : result.signal
      ? `was killed by ${result.signal}`
      : `exited with code ${result.status}`;
  console.error(`run-test-manifest: ${name}:${line} ${reason}: ${command}`);
  process.exit(result.status || 1);
}
