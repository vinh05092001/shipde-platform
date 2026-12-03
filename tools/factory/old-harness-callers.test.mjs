import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main, scan, scanScheduledTasks, scheduledTaskScript } from './old-harness-callers.mjs';

const CLI = fileURLToPath(new URL('./old-harness-callers.mjs', import.meta.url));

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'callers-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  git('add', '-A');
  return dir;
}

const check = (dir, ...args) =>
  spawnSync(process.execPath, [CLI, '--check', ...args], { cwd: dir, encoding: 'utf8' });

test('callers are found in any spelling; the old roots themselves are ignored', () => {
  const dir = repo({
    'tools/ai-brain/cli.js': "require('./jev');\n",
    'scripts/ai/control.ps1': 'tools/ai-brain/cli.js\n',
    'tools/controller-eval/render.js': "require('../ai-brain/prompt-compiler');\n",
    'tools/entry.cjs': "require('./ai-brain/cli.js');\n",
    'scripts/start.ps1': 'node Tools/AI-BRAIN/cli.js\n',
    'tools/é.js': "require('../ai-brain/cli.js');\n",
    'scripts/run.ps1': 'pwsh -File ./scripts/ai/control.ps1\n',
    'package.json': '{ "scripts": { "ci": "bun run test:brain" } }\n',
    '.github/workflows/app.yml': 'run: bun run test:prompts\n',
    'clean.js': 'console.log(1);\n',
  });
  assert.deepEqual(
    scan(dir).runtime.map((h) => h.file),
    [
      '.github/workflows/app.yml',
      'package.json',
      'scripts/run.ps1',
      'scripts/start.ps1',
      'tools/entry.cjs',
      'tools/é.js',
    ]
  );
});

test('instruction docs block like code; archive docs do not', () => {
  const dir = repo({
    'AGENTS.md': 'Run node tools/ai-brain/resume-status.js\n',
    'docs/product-spec/docs/10-ai-collaboration/RUNBOOK.md': 'tools/ai-brain/cli.js\n',
    'scripts/ai/README.md': 'control.ps1\n',
    'apps/api/AGENTS.md': 'node tools/ai-brain/cli.js goal resume\n',
    'docs/ai-audit/2026-11-07.md': 'Old: tools/ai-brain/jev.js\n',
  });
  const r = scan(dir);
  assert.deepEqual(
    r.instructions.map((h) => h.file),
    [
      'AGENTS.md',
      'apps/api/AGENTS.md',
      'docs/product-spec/docs/10-ai-collaboration/RUNBOOK.md',
      'scripts/ai/README.md',
    ]
  );
  assert.deepEqual(
    r.archive.map((h) => h.file),
    ['docs/ai-audit/2026-11-07.md']
  );
  assert.equal(check(dir).status, 1);
});

test('the CLI --check exits 1 with a caller and 0 on a clean repo, and warns without --host', () => {
  const dirty = check(repo({ 'tools/entry.cjs': "require('./ai-brain/cli.js');\n" }));
  assert.equal(dirty.status, 1);
  const clean = check(repo({ 'tools/ai-brain/jev.js': 'x\n', 'a.js': 'y\n' }));
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /host not scanned/);
});

const powershell = (script) =>
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });

test(
  'the scheduled-task query prints only task and state, never action arguments',
  { skip: process.platform !== 'win32' && 'scheduled tasks are Windows-only' },
  () => {
    const canary = 'CANARY-SECRET-7f3a';
    // A stand-in Get-ScheduledTask; PowerShell functions take precedence over cmdlets.
    const prelude = [
      'function Get-ScheduledTask {',
      `  [pscustomobject]@{ TaskPath = '\\ShipDe\\'; TaskName = 'Old'; State = 'Ready'; Actions = @([pscustomobject]@{ Execute = 'node'; Arguments = 'tools\\ai-brain\\x.js --token ${canary}' }) }`,
      `  [pscustomobject]@{ TaskPath = '\\'; TaskName = 'Other'; State = 'Ready'; Actions = @([pscustomobject]@{ Execute = 'node'; Arguments = 'other.js --token ${canary}' }) }`,
      '}',
    ].join('\n');
    const r = powershell(`${prelude}\n${scheduledTaskScript()}`);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, new RegExp(canary));
    assert.deepEqual([].concat(JSON.parse(r.stdout)), [{ task: '\\ShipDe\\Old', state: 'Ready' }]);
  }
);

test(
  'a failed scheduled-task query is an error, not an empty list',
  { skip: process.platform !== 'win32' && 'scheduled tasks are Windows-only' },
  () => {
    const prelude = "function Get-ScheduledTask { Write-Error 'access denied' }";
    const r = powershell(`${prelude}\n${scheduledTaskScript()}`);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /\[\]/);
  }
);

test('a scan started from a subdirectory still covers the whole repository', () => {
  const dir = repo({
    'tools/entry.cjs': "require('./ai-brain/cli.js');\n",
    'apps/web/src/index.ts': 'export {};\n',
  });
  const sub = path.join(dir, 'apps', 'web');
  assert.deepEqual(
    scan(sub).runtime.map((h) => h.file),
    ['tools/entry.cjs']
  );
  assert.equal(check(sub).status, 1);
});

test('an explicit --host scan that cannot run fails the check', () => {
  const clean = repo({ 'a.js': 'y\n' });
  const quiet = () => {};
  assert.throws(() => scanScheduledTasks({ platform: 'linux' }), /needs Windows/);
  assert.throws(() => scanScheduledTasks({ platform: 'win32', env: {} }), /SystemRoot/);
  const failing = () => {
    throw new Error('scheduled task scan needs Windows');
  };
  assert.equal(main(['--check', '--host'], { cwd: clean, log: quiet, hostScan: failing }), 1);
  assert.equal(main(['--check'], { cwd: clean, log: quiet, hostScan: failing }), 0);
  assert.equal(main(['--check', '--host'], { cwd: clean, log: quiet, hostScan: () => [] }), 0);
});
