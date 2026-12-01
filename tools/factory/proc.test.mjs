import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAlive, quoteWindowsArg, runWithTimeout } from './proc.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-proc-'));
const log = (name) => path.join(dir, `${name}.log`);
const node = process.execPath;

// Spawns a detached grandchild that would outlive a plain kill of the parent,
// writes its pid to a file, then either hangs or exits.
const spawnGrandchild = (pidFile, thenExit) =>
  [
    "const cp=require('child_process');",
    "const g=cp.spawn(process.execPath,['-e','setTimeout(()=>{},120000)'],{stdio:'ignore',detached:true});",
    `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));`,
    'g.unref();',
    thenExit ? 'process.exit(0);' : 'setTimeout(()=>{},120000);',
  ].join('');

test('exit code and output are captured', async () => {
  const r = await runWithTimeout(node, ['-e', 'console.log(\'a "quoted" arg\'); process.exit(3)'], {
    cwd: dir,
    env: process.env,
    timeoutMs: 30_000,
    logFile: log('exit'),
  });
  assert.equal(r.exitCode, 3);
  assert.equal(r.timedOut, false);
  assert.equal(r.stoppedVerified, true);
  assert.match(fs.readFileSync(log('exit'), 'utf8'), /a "quoted" arg/);
});

test('stdin text reaches the command', async () => {
  const r = await runWithTimeout(
    node,
    ['-e', "process.stdin.on('data',d=>process.stdout.write('got:'+d))"],
    { cwd: dir, env: process.env, timeoutMs: 30_000, logFile: log('stdin'), stdinText: 'brief' }
  );
  assert.equal(r.exitCode, 0);
  assert.match(fs.readFileSync(log('stdin'), 'utf8'), /got:brief/);
});

test('on timeout the whole tree, including a detached grandchild, is stopped', async () => {
  const pidFile = path.join(dir, 'grandchild-hang.pid');
  const r = await runWithTimeout(node, ['-e', spawnGrandchild(pidFile, false)], {
    cwd: dir,
    env: process.env,
    timeoutMs: 3_000,
    logFile: log('hang'),
  });
  assert.equal(r.timedOut, true);
  assert.equal(r.stoppedVerified, true);
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(isAlive(grandchild), false, `grandchild ${grandchild} survived`);
});

test(
  'a descendant left behind after a normal exit is stopped too',
  { skip: process.platform !== 'win32' && 'Job Object behaviour is Windows-only' },
  async () => {
    const pidFile = path.join(dir, 'grandchild-orphan.pid');
    const r = await runWithTimeout(node, ['-e', spawnGrandchild(pidFile, true)], {
      cwd: dir,
      env: process.env,
      timeoutMs: 30_000,
      logFile: log('orphan'),
    });
    assert.equal(r.exitCode, 0);
    assert.equal(r.stoppedVerified, true);
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.equal(isAlive(grandchild), false, `orphan ${grandchild} survived`);
  }
);

test('Windows argument quoting round-trips the hard cases', () => {
  assert.equal(quoteWindowsArg('plain'), 'plain');
  assert.equal(quoteWindowsArg(''), '""');
  assert.equal(quoteWindowsArg('a b'), '"a b"');
  assert.equal(quoteWindowsArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteWindowsArg('C:\\dir with space\\'), '"C:\\dir with space\\\\"');
});

test('a failing callback after spawn does not break supervision', async () => {
  const r = await runWithTimeout(node, ['-e', 'process.exit(0)'], {
    cwd: dir,
    env: process.env,
    timeoutMs: 30_000,
    logFile: log('cb'),
    onSpawn: () => {
      throw new Error('disk full');
    },
  });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stoppedVerified, true);
  if (process.platform === 'win32') assert.deepEqual(r.callbackErrors, ['disk full']);
});

test(
  'nothing is started when the launch cannot be recorded',
  { skip: process.platform !== 'win32' && 'launch records are Windows job-host only' },
  async () => {
    const marker = path.join(dir, 'must-not-exist.txt');
    const r = await runWithTimeout(
      node,
      ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`],
      {
        cwd: dir,
        env: process.env,
        timeoutMs: 30_000,
        logFile: log('norecord'),
        onLaunch: () => {
          throw new Error('cannot persist');
        },
      }
    );
    assert.equal(r.launched, false);
    assert.match(r.error, /LAUNCH_RECORD_FAILED/);
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(fs.existsSync(marker), false);
  }
);

test('a child exit drains both pipes and keeps only stdout in usage evidence', async () => {
  const r = await runWithTimeout(
    node,
    ['-e', "process.stderr.write('diagnostic'); process.stdout.write('receipt')"],
    { cwd: dir, env: process.env, timeoutMs: 30_000, logFile: log('drain') }
  );
  assert.equal(r.exitCode, 0);
  assert.equal(r.streamDrained, true);
  assert.equal(r.stdoutTail, 'receipt\n');
  assert.match(fs.readFileSync(log('drain'), 'utf8'), /diagnostic/);
});
