import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { factoryTaskName, runAgyJob } from './agy-launcher.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGY = path.join(HERE, '..', 'test-fixtures', 'fake-agy.mjs');
const WORKER = path.join(HERE, 'agy-worker.ps1');
const ready = () => [{ user: 'agy01', ok: true }];

function pilot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pilot-'));
  fs.mkdirSync(path.join(root, 'agy01'));
  return root;
}

// A stand-in for the scheduled task: on /Run it answers like the worker would.
function fakeTask(root, answer) {
  const calls = [];
  const schtasks = (args) => {
    calls.push(args);
    if (args[0] === '/Run') {
      const box = path.join(root, 'agy01');
      const job = JSON.parse(fs.readFileSync(path.join(box, 'job.json'), 'utf8'));
      answer(job, box);
    }
    return { status: 0 };
  };
  return { calls, schtasks };
}

const base = (root, extra) => ({
  user: 'agy01',
  prompt: 'say ok',
  cwd: root,
  timeoutSec: 1,
  root,
  checkDirs: ready,
  agyOwners: () => ({ owners: [] }),
  wait: async () => {},
  graceMs: 0,
  ...extra,
});

test('a result with the job id is the answer; the run counts as stopped with no AGY left', async () => {
  const root = pilot();
  const { calls, schtasks } = fakeTask(root, (job, box) => {
    fs.writeFileSync(
      path.join(box, 'out.json'),
      JSON.stringify({ status: 'SUCCESS', token: 'sk-' + 'a'.repeat(30) })
    );
    fs.writeFileSync(
      path.join(box, 'result.json'),
      JSON.stringify({ jobId: job.jobId, state: 'ok', exitCode: 0 })
    );
  });
  const r = await runAgyJob(base(root, { schtasks }));
  assert.equal(r.launched, true);
  assert.equal(r.state, 'ok');
  assert.equal(r.exitCode, 0);
  assert.equal(r.timedOut, false);
  assert.equal(r.stoppedVerified, true);
  assert.match(r.jobId, /^[0-9a-f]{32}$/);
  assert.ok(!r.stdoutTail.includes('sk-aaaa'), 'secret-shaped text is redacted');
  assert.deepEqual(calls, [['/Run', '/TN', factoryTaskName('agy01')]]);
  assert.equal(factoryTaskName('agy01'), '\\ShipDe\\ShipDe-Factory-agy01');
  const job = JSON.parse(fs.readFileSync(path.join(root, 'agy01', 'job.json'), 'utf8'));
  assert.deepEqual(Object.keys(job).sort(), ['cwd', 'jobId', 'model', 'prompt', 'timeoutSec']);
});

test('a stale or foreign result is never taken as the answer', async () => {
  const root = pilot();
  fs.writeFileSync(
    path.join(root, 'agy01', 'result.json'),
    JSON.stringify({ jobId: 'f'.repeat(32), state: 'ok', exitCode: 0 })
  );
  const { calls, schtasks } = fakeTask(root, (job, box) => {
    fs.writeFileSync(
      path.join(box, 'result.json'),
      JSON.stringify({ jobId: 'e'.repeat(32), state: 'ok', exitCode: 0 })
    );
  });
  const r = await runAgyJob(base(root, { schtasks }));
  assert.equal(r.state, 'no-result');
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, null);
  assert.equal(r.stdoutTail, '');
  // Without an answer the task is ended.
  assert.deepEqual(calls.at(-1), ['/End', '/TN', factoryTaskName('agy01')]);
});

test('AGY still running as that user, or an unreadable process list, is not a proven stop', async () => {
  const root = pilot();
  const answer = (job, box) =>
    fs.writeFileSync(
      path.join(box, 'result.json'),
      JSON.stringify({ jobId: job.jobId, state: 'ok', exitCode: 0 })
    );
  for (const agyOwners of [
    () => ({ owners: ['someone', 'AGY01'] }),
    () => ({ error: 'cannot list processes' }),
  ]) {
    const r = await runAgyJob(base(root, { schtasks: fakeTask(root, answer).schtasks, agyOwners }));
    assert.equal(r.stoppedVerified, false);
  }
  const other = await runAgyJob(
    base(root, {
      schtasks: fakeTask(root, answer).schtasks,
      agyOwners: () => ({ owners: ['agy02'] }),
    })
  );
  assert.equal(other.stoppedVerified, true);
});

test('bad input, an unproven directory or a task that will not start launch nothing', async () => {
  const root = pilot();
  let runs = 0;
  const schtasks = () => {
    runs += 1;
    return { status: 0 };
  };
  for (const [extra, reason] of [
    [{ user: 'agy08' }, /unknown agy user/],
    [{ timeoutSec: 0 }, /timeoutSec/],
    [{ prompt: '' }, /empty prompt/],
    [{ cwd: 'relative/dir' }, /absolute/],
    [
      { checkDirs: () => [{ user: 'agy01', ok: false, reason: 'unexpected entry' }] },
      /pilot directory/,
    ],
  ]) {
    const r = await runAgyJob(base(root, { schtasks, ...extra }));
    assert.equal(r.launched, false);
    assert.match(r.error, reason);
  }
  assert.equal(runs, 0);
  assert.equal(fs.existsSync(path.join(root, 'agy01', 'job.json')), false);
  const down = await runAgyJob(base(root, { schtasks: () => ({ status: 1 }) }));
  assert.equal(down.launched, false);
  assert.match(down.error, /did not start/);
});

const powershell = () =>
  path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
function runWorker(root, mode, extraArgs = []) {
  return spawnSync(
    powershell(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      WORKER,
      '-Name',
      'agy01',
      '-Root',
      root,
      '-AgyExe',
      process.execPath,
      '-AgyPrefix',
      FAKE_AGY,
      '-GraceSec',
      '0',
      ...extraArgs,
    ],
    { encoding: 'utf8', env: { ...process.env, FAKE_AGY_MODE: mode }, timeout: 60_000 }
  );
}
const writeJob = (root, job) =>
  fs.writeFileSync(path.join(root, 'agy01', 'job.json'), JSON.stringify(job));
const readResult = (root) =>
  JSON.parse(fs.readFileSync(path.join(root, 'agy01', 'result.json'), 'utf8'));

test(
  'the worker runs a valid job and answers with its id',
  { skip: process.platform !== 'win32' },
  () => {
    const root = pilot();
    const jobId = 'a'.repeat(32);
    writeJob(root, { jobId, cwd: root, prompt: 'hello', model: '', timeoutSec: 30 });
    const r = runWorker(root, 'ok');
    assert.equal(r.status, 0, r.stderr);
    const result = readResult(root);
    assert.equal(result.jobId, jobId);
    assert.equal(result.state, 'ok');
    assert.equal(result.exitCode, 0);
    assert.match(fs.readFileSync(path.join(root, 'agy01', 'out.json'), 'utf8'), /"echoed":5/);
    assert.equal(
      fs.existsSync(path.join(root, 'agy01', 'prompt.txt')),
      false,
      'prompt file removed'
    );
  }
);

test(
  'the worker refuses a malformed job and stops a hung AGY at the timeout',
  { skip: process.platform !== 'win32' },
  () => {
    const root = pilot();
    writeJob(root, { jobId: 'b'.repeat(32), cwd: 'not-absolute', prompt: 'x', timeoutSec: 30 });
    assert.equal(runWorker(root, 'ok').status, 2);
    assert.equal(readResult(root).state, 'invalid');
    // No valid id: no result at all.
    fs.rmSync(path.join(root, 'agy01', 'result.json'));
    writeJob(root, { jobId: 'nope', cwd: root, prompt: 'x', timeoutSec: 30 });
    assert.equal(runWorker(root, 'ok').status, 2);
    assert.equal(fs.existsSync(path.join(root, 'agy01', 'result.json')), false);
    // A hung AGY is stopped with its tree after the timeout.
    writeJob(root, { jobId: 'c'.repeat(32), cwd: root, prompt: 'x', timeoutSec: 1 });
    assert.equal(runWorker(root, 'hang').status, 0);
    const result = readResult(root);
    assert.equal(result.state, 'timeout');
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, null);
  }
);
