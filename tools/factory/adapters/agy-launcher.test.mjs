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
const JOB_HOST = path.join(HERE, '..', 'job-host.ps1');
const WORKER = path.join(HERE, 'agy-worker.ps1');
const ready = () => [{ user: 'agy01', ok: true }];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function pilot(t) {
  // The real path: the worker refuses a path that passes through a link.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pilot-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const box = path.join(root, 'agy01');
  fs.mkdirSync(box);
  return { root, box, claim: path.join(box, 'claim') };
}

// A stand-in for the scheduled task: on /Run it answers like the worker would.
function fakeTask(box, answer, status = 0) {
  const calls = [];
  const schtasks = (args) => {
    calls.push(args);
    if (args[0] !== '/Run') return { status: 0 };
    const { jobId } = readJson(path.join(box, 'claim', 'claim.json'));
    const jobDir = path.join(box, 'jobs', jobId);
    answer(readJson(path.join(jobDir, 'job.json')), jobDir);
    return { status };
  };
  return { calls, schtasks };
}
const reply = (extra) => (job, jobDir) =>
  fs.writeFileSync(
    path.join(jobDir, 'result.json'),
    JSON.stringify({
      jobId: job.jobId,
      attempt: job.attempt,
      state: 'ok',
      exitCode: 0,
      activeAfter: 0,
      ...extra,
    })
  );

// The clock moves one second per poll, so a missing result reaches the deadline.
function base(root, extra) {
  let clock = 0;
  return {
    user: 'agy01',
    prompt: 'say ok',
    cwd: root,
    timeoutSec: 1,
    root,
    checkDirs: ready,
    readTaskState: () => 'Ready',
    onStop: () => {},
    now: () => clock,
    wait: async () => {
      clock += 1000;
    },
    graceMs: 0,
    ...extra,
  };
}

test('a matching terminal receipt and a Ready task prove the stop', async (t) => {
  const { root, box, claim } = pilot(t);
  let seen;
  const { calls, schtasks } = fakeTask(box, (job, jobDir) => {
    seen = job;
    fs.writeFileSync(
      path.join(jobDir, 'out.json'),
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', token: 'sk-' + 'a'.repeat(30) },
      })
    );
    reply()(job, jobDir);
  });
  const r = await runAgyJob(base(root, { schtasks, attempt: 2 }));
  assert.equal(r.launched, true);
  assert.equal(r.state, 'ok');
  assert.equal(r.exitCode, 0);
  assert.equal(r.error, undefined);
  assert.equal(r.stoppedVerified, true);
  assert.equal(r.claimKept, false);
  assert.equal(fs.existsSync(claim), false);
  assert.match(r.jobId, /^[0-9a-f]{32}$/);
  assert.ok(!r.stdoutTail.includes('sk-aaaa'), 'secret-shaped text is redacted');
  assert.deepEqual(calls, [['/Run', '/TN', factoryTaskName('agy01')]]);
  assert.equal(factoryTaskName('agy01'), '\\ShipDe\\ShipDe-Factory-agy01');
  assert.equal(seen.attempt, 2);
  assert.deepEqual(Object.keys(seen).sort(), [
    'attempt',
    'cwd',
    'jobId',
    'model',
    'prompt',
    'timeoutSec',
  ]);
});

test('an unproven stop keeps the claim and a second launch overwrites nothing', async (t) => {
  // A result for another job or attempt is not this job's answer.
  for (const [extra, state] of [
    [{ activeAfter: 1 }, 'ok'],
    [{ state: 'invalid' }, 'invalid'],
    [{ jobId: 'e'.repeat(32) }, 'no-result'],
    [{ attempt: 9 }, 'no-result'],
  ]) {
    const { root, box, claim } = pilot(t);
    const first = await runAgyJob(base(root, { schtasks: fakeTask(box, reply(extra)).schtasks }));
    assert.equal(first.state, state);
    assert.equal(first.stoppedVerified, false, JSON.stringify(extra));
    assert.equal(first.claimKept, true);
    assert.equal(readJson(path.join(claim, 'claim.json')).jobId, first.jobId);
    const again = fakeTask(box, reply());
    const second = await runAgyJob(base(root, { schtasks: again.schtasks }));
    assert.equal(second.launched, false);
    assert.match(second.error, /claimed by another job/);
    assert.deepEqual(again.calls, []);
    assert.deepEqual(fs.readdirSync(path.join(box, 'jobs')), [first.jobId]);
  }
});

test('a Ready task is required before launch and after the receipt', async (t) => {
  const { root, box, claim } = pilot(t);
  const { calls, schtasks } = fakeTask(box, reply());
  const refused = await runAgyJob(base(root, { schtasks, readTaskState: () => null }));
  assert.equal(refused.launched, false);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(claim), false);

  const unknownStop = await runAgyJob(
    base(root, { schtasks, readTaskState: () => (calls.length === 0 ? 'Ready' : 'Running') })
  );
  assert.equal(unknownStop.stoppedVerified, false);
  assert.equal(fs.existsSync(claim), true);
});

test('no result ends the task, gives no output and keeps the claim', async (t) => {
  const { root, box, claim } = pilot(t);
  const { calls, schtasks } = fakeTask(box, (job, jobDir) =>
    fs.writeFileSync(path.join(jobDir, 'out.json'), 'partial')
  );
  const r = await runAgyJob(base(root, { schtasks }));
  assert.equal(r.state, 'no-result');
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, null);
  assert.equal(r.stdoutTail, '');
  assert.equal(r.stoppedVerified, false);
  assert.equal(fs.existsSync(claim), true);
  assert.deepEqual(calls.at(-1), ['/End', '/TN', factoryTaskName('agy01')]);
});

test('a start error after the task took the job keeps that job and its claim', async (t) => {
  const { root, box, claim } = pilot(t);
  let taken;
  const { schtasks } = fakeTask(box, (job) => (taken = job.jobId), 1);
  const first = await runAgyJob(base(root, { schtasks }));
  // Not "launched: false": the runner frees its own claims on that.
  assert.equal(first.launched, true);
  assert.equal(first.state, 'start-unconfirmed');
  assert.equal(first.stoppedVerified, false);
  assert.equal(first.jobId, taken);
  const jobFile = path.join(box, 'jobs', taken, 'job.json');
  const before = fs.readFileSync(jobFile, 'utf8');
  const second = await runAgyJob(base(root, { schtasks, prompt: 'other work' }));
  assert.equal(second.launched, false);
  assert.match(second.error, /claimed by another job/);
  assert.equal(readJson(path.join(claim, 'claim.json')).jobId, taken);
  assert.equal(fs.readFileSync(jobFile, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.join(box, 'jobs')), [taken]);
});

test('a start call that times out can still have a matching stopped job', async (t) => {
  const { root, box, claim } = pilot(t);
  const { calls, schtasks } = fakeTask(box, reply(), null);
  const result = await runAgyJob(base(root, { schtasks }));
  assert.equal(result.stoppedVerified, true);
  assert.match(result.error, /did not report a successful completed turn/);
  assert.equal(fs.existsSync(claim), false);
  assert.equal(calls.length, 1);
});

test('bad input or an unproven directory launches and writes nothing', async (t) => {
  const { root, box } = pilot(t);
  let runs = 0;
  const schtasks = () => {
    runs += 1;
    return { status: 0 };
  };
  for (const [extra, reason] of [
    [{ user: 'agy08' }, /unknown agy user/],
    [{ timeoutSec: 0 }, /timeoutSec/],
    [{ attempt: 0 }, /attempt/],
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
  assert.deepEqual(fs.readdirSync(box), []);
});

const windows = { skip: process.platform !== 'win32' };
const powershell = () =>
  path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
// The real worker and Job Object host, with a stand-in AGY.
function runWorker({ root, workRoot, mode = 'ok', name = 'agy01', worker = WORKER }) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', worker];
  args.push('-Name', name, '-Root', root, '-WorkRoot', workRoot);
  if (worker === WORKER) args.push('-JobHost', JOB_HOST);
  args.push('-AgyExe', process.execPath, '-AgyPrefix', FAKE_AGY);
  // The worker clears AGY's memory under USERPROFILE: never the real one in a test.
  const env = { ...process.env, FAKE_AGY_MODE: mode, USERPROFILE: path.join(root, 'profile') };
  return spawnSync(powershell(), args, { encoding: 'utf8', env, timeout: 60_000 });
}
function claimJob({ box, claim }, jobId, job) {
  const jobDir = path.join(box, 'jobs', jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.mkdirSync(claim, { recursive: true });
  fs.writeFileSync(path.join(claim, 'claim.json'), JSON.stringify({ jobId }));
  fs.writeFileSync(
    path.join(jobDir, 'job.json'),
    JSON.stringify({ jobId, attempt: 1, model: '', timeoutSec: 30, prompt: 'hello', ...job })
  );
  return { jobDir, result: () => readJson(path.join(jobDir, 'result.json')) };
}
function workDirs(root) {
  const workRoot = path.join(root, 'work');
  const cwd = path.join(workRoot, 'item');
  fs.mkdirSync(cwd, { recursive: true });
  return { workRoot, cwd };
}

test('the worker accepts agy09 and agy10, and never agy08', windows, (t) => {
  const { root } = pilot(t);
  const { workRoot } = workDirs(root);
  // No claim exists, so an accepted name exits with code 2 and runs nothing.
  for (const name of ['agy09', 'agy10'])
    assert.equal(runWorker({ root, workRoot, name }).status, 2, name);
  for (const name of ['agy08', 'agy00', 'agy010', 'agy11']) {
    const r = runWorker({ root, workRoot, name });
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, /ParameterArgumentValidationError/, name);
  }
});

test('the worker runs a claimed job once, inside a Job Object', windows, (t) => {
  const p = pilot(t);
  const { workRoot, cwd } = workDirs(p.root);
  const { jobDir, result } = claimJob(p, 'a'.repeat(32), { cwd });
  // The deployed scripts sit together, and Task Scheduler omits -JobHost.
  const worker = path.join(p.root, 'agy-worker.ps1');
  fs.copyFileSync(WORKER, worker);
  fs.copyFileSync(JOB_HOST, path.join(p.root, 'job-host.ps1'));
  const r = runWorker({ root: p.root, workRoot, worker });
  assert.equal(r.status, 0, r.stderr);
  const done = result();
  assert.equal(done.jobId, 'a'.repeat(32));
  assert.equal(done.attempt, 1);
  assert.equal(done.state, 'ok');
  assert.equal(done.exitCode, 0);
  assert.equal(done.activeAfter, 0);
  assert.match(fs.readFileSync(path.join(jobDir, 'out.json'), 'utf8'), /"echoed":5/);
  assert.equal(fs.existsSync(path.join(jobDir, 'prompt.txt')), false, 'prompt file removed');
  const spec = readJson(path.join(jobDir, 'spec.json'));
  assert.ok(!spec.arguments.includes('hello'));
  assert.doesNotMatch(spec.arguments, /"--print"/);
  assert.match(spec.arguments, /"--mode" "accept-edits"/);
  assert.match(spec.arguments, /"--input-format" "stream-json"/);
  assert.match(spec.arguments, /"--output-format" "stream-json"/);
  assert.doesNotMatch(spec.arguments, /"--sandbox"/);
  assert.doesNotMatch(spec.arguments, /--dangerously-skip-permissions/);
  // The same claim again neither reruns the job nor replaces its answer.
  assert.equal(runWorker({ root: p.root, workRoot }).status, 3);
  assert.deepEqual(result(), done);
});

test('a hung AGY is stopped at the timeout with an empty Job Object', windows, (t) => {
  const p = pilot(t);
  const { workRoot, cwd } = workDirs(p.root);
  const { result } = claimJob(p, 'c'.repeat(32), { cwd, timeoutSec: 1 });
  assert.equal(runWorker({ root: p.root, workRoot, mode: 'hang' }).status, 0);
  assert.equal(result().state, 'timeout');
  assert.equal(result().timedOut, true);
  assert.equal(result().activeAfter, 0);
});

test('the worker refuses a cwd outside the work root or through a link', windows, (t) => {
  const p = pilot(t);
  const { workRoot } = workDirs(p.root);
  const sibling = workRoot + '-other';
  fs.mkdirSync(sibling);
  const link = path.join(workRoot, 'link');
  fs.symlinkSync(sibling, link, 'junction');
  for (const [i, cwd] of [sibling, link, 'not-absolute'].entries()) {
    const { jobDir, result } = claimJob(p, String(i).repeat(32), { cwd });
    assert.equal(runWorker({ root: p.root, workRoot }).status, 2, cwd);
    assert.equal(result().state, 'invalid');
    assert.equal(result().activeAfter, null, 'no Job Object ran');
    assert.equal(fs.existsSync(path.join(jobDir, 'started.json')), false);
  }
  // Without a valid claimed id there is nobody to answer.
  fs.writeFileSync(path.join(p.claim, 'claim.json'), JSON.stringify({ jobId: 'nope' }));
  assert.equal(runWorker({ root: p.root, workRoot }).status, 2);
});
