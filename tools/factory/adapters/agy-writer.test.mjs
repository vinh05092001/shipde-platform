import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runWithTimeout } from '../proc.mjs';
import { runItem, Status, WRITER_SLOT } from '../runner.mjs';
import { launchStopProven, readCheckpoint, reconcileClaims, writeCheckpoint } from '../state.mjs';
import { runAgyJob } from './agy-launcher.mjs';

const ID = 'FEAT-TEST-01';
const AGY = { verified: true, launcher: 'agy-pool' };

// A repository, a writer slot and an agy01/agy02 mailbox root, all in temp.
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-writer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = {};
  for (const name of ['repo', 'slot', 'pilot']) {
    dirs[name] = path.join(root, name);
    fs.mkdirSync(dirs[name]);
  }
  for (const user of ['agy01', 'agy02', 'agy09', 'agy10'])
    fs.mkdirSync(path.join(dirs.pilot, user));
  const git = (...args) => execFileSync('git', args, { cwd: dirs.repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'factory-test@example.invalid');
  git('config', 'user.name', 'Factory Test');
  fs.mkdirSync(path.join(dirs.repo, 'docs', 'product-spec'), { recursive: true });
  fs.writeFileSync(path.join(dirs.repo, 'docs', 'product-spec', 'spec.md'), '# Spec\n');
  fs.writeFileSync(path.join(dirs.repo, '.gitignore'), '.factory/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { ...dirs, baseSha: git('rev-parse', 'HEAD') };
}

// The real launcher with a stand-in scheduler and clock. It shares the runner's
// clock at the start; aclMs and writeMs are how long those steps take.
function launcher(
  s,
  { onRun = () => {}, status = 0, aclMs = 0, writeMs = 0, step = 60_000, afterState = 'Ready' } = {}
) {
  const calls = [];
  const tasks = [];
  const start = Date.now();
  let clock = start;
  const runAgy = (job) => {
    calls.push(job);
    return runAgyJob({
      ...job,
      root: s.pilot,
      checkDirs: () => {
        clock += aclMs;
        return ['agy01', 'agy02', 'agy09', 'agy10'].map((user) => ({ user, ok: true }));
      },
      now: () =>
        clock + (fs.existsSync(path.join(s.pilot, job.user, 'claim', 'claim.json')) ? writeMs : 0),
      wait: async (ms) => {
        clock += Math.max(ms, step);
      },
      readTaskState: () => (tasks.length === 0 ? 'Ready' : afterState),
      schtasks: (args) => {
        tasks.push([args[0], clock - start]);
        if (args[0] !== '/Run') return { status: 0 };
        const box = path.join(s.pilot, job.user);
        const { jobId } = JSON.parse(fs.readFileSync(path.join(box, 'claim', 'claim.json')));
        const jobDir = path.join(box, 'jobs', jobId);
        const { timeoutSec } = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json')));
        onRun({ jobId, attempt: job.attempt, jobDir, timeoutSec });
        return { status };
      },
    });
  };
  return { calls, tasks, runAgy };
}

const answerOk = ({ jobId, attempt, jobDir }) => {
  fs.writeFileSync(
    path.join(jobDir, 'result.json'),
    JSON.stringify({ jobId, attempt, state: 'ok', exitCode: 0, activeAfter: 0 })
  );
  fs.writeFileSync(
    path.join(jobDir, 'out.json'),
    JSON.stringify({ event: 'result', result: { status: 'SUCCESS' } })
  );
};

const run = (s, runAgy, overrides = {}, adapter = AGY, verifyOptions = {}) =>
  runItem({
    repoRoot: s.repo,
    workdir: s.repo,
    slotRoot: s.slot,
    isolate: () => ({ ok: true }),
    adapters: { agy: adapter },
    catalog: { steps: { pass: { command: process.execPath, args: ['-e', '0'], kind: 'exit' } } },
    protectedPatterns: [],
    runProcess: () => assert.fail('no local process may start'),
    ...verifyOptions,
    runAgy,
    item: {
      id: ID,
      goal: 'Write ok into src/answer.txt',
      source: 'docs/product-spec/spec.md',
      baseSha: s.baseSha,
      risk: 'L1',
      allowedPaths: ['src/**'],
      acceptanceCriteria: [{ id: 'AC-1', text: 'src/answer.txt contains ok' }],
      verify: ['pass'],
      writer: { adapter: 'agy', profile: 'agy01' },
      budget: { wallMinutes: 240, repairRounds: 2 },
      ...overrides,
    },
  });

const held = (s) => [
  fs.existsSync(path.join(s.repo, '.factory', 'claims', ID)),
  fs.existsSync(path.join(s.slot, '.factory', 'claims', WRITER_SLOT)),
];

test('an unconfirmed AGY stop keeps every claim', async (t) => {
  for (const [name, options] of [
    ['reported ok while running', { onRun: answerOk, afterState: 'Running' }],
    ['no result', {}],
    ['start not confirmed', { status: 1 }],
  ]) {
    const s = setup(t);
    let atStart;
    let timeoutSec;
    const fake = launcher(s, {
      ...options,
      onRun: (job) => {
        atStart = readCheckpoint(s.repo, ID);
        timeoutSec = job.timeoutSec;
        options.onRun?.(job);
      },
    });
    const result = await run(s, fake.runAgy);
    assert.equal(result.status, Status.BLOCKED_STOP_UNVERIFIED, name);
    assert.deepEqual(held(s), [true, true], name);
    // One launch only: no gate and no repair round follows it.
    assert.equal(fake.calls.length, 1, name);

    // The launch was on the checkpoint before the start, and is no proof of a
    // stop there either, so a runner crash keeps the claims too.
    assert.equal(atStart.phase, 'WRITER', name);
    assert.deepEqual([atStart.launch.launcher, atStart.launch.user], ['agy-pool', 'agy01'], name);
    assert.equal(
      launchStopProven(atStart.launch, () => false),
      false,
      name
    );
    const cp = readCheckpoint(s.repo, ID);
    assert.equal(cp.claimsKept, true, name);
    assert.match(cp.launch.jobId, /^[0-9a-f]{32}$/, name);

    const [job] = fake.calls;
    assert.deepEqual([job.user, job.cwd, job.attempt], ['agy01', s.repo, 1], name);
    assert.match(job.prompt, /Work item FEAT-TEST-01/, name);
    // The launcher's own wait for a result also fits in the item's budget.
    assert.ok(timeoutSec > 14_000 && timeoutSec <= 14_310, name);
  }
});

test('a proven AGY stop moves on to normal writer validation and releases claims', async (t) => {
  const s = setup(t);
  const fake = launcher(s, { onRun: answerOk });
  const result = await run(s, fake.runAgy, {
    budget: { wallMinutes: 5, repairRounds: 0 },
  });
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.deepEqual(held(s), [false, false]);
  const { launch } = readCheckpoint(s.repo, ID);
  assert.equal(launchStopProven(launch), true);
  assert.equal(launchStopProven({ ...launch, attempt: launch.attempt + 1 }), false);
});

test('AGY persists stop proof before mailbox release and reconcile can finish the release', async (t) => {
  const s = setup(t);
  const fake = launcher(s, { onRun: answerOk });
  const mailbox = path.join(s.pilot, 'agy01', 'claim');
  const move = fs.renameSync;
  let persisted;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === mailbox) {
      persisted = readCheckpoint(s.repo, ID);
      throw Object.assign(new Error('simulated mailbox access failure'), { code: 'EPERM' });
    }
    return move(from, to);
  });

  const result = await run(s, fake.runAgy);
  assert.equal(result.status, Status.BLOCKED_ISOLATION);
  assert.match(result.failures.join(' '), /mailbox claim/);
  assert.equal(fake.tasks.filter(([verb]) => verb === '/Run').length, 1);
  assert.equal(launchStopProven(persisted.launch), true);
  assert.equal(launchStopProven(readCheckpoint(s.repo, ID).launch), true);
  assert.deepEqual(held(s), [true, true]);
  assert.equal(fs.existsSync(mailbox), true);

  t.mock.restoreAll();
  // The state on disk at the release boundary is what a dead runner leaves.
  writeCheckpoint(s.repo, ID, persisted);
  const claimFile = path.join(mailbox, 'claim.json');
  const original = fs.readFileSync(claimFile, 'utf8');
  fs.writeFileSync(claimFile, JSON.stringify({ ...JSON.parse(original), attempt: 2 }));
  assert.equal(reconcileClaims(s.repo, { alive: () => false })[0].action, 'KEPT_MAILBOX');
  assert.deepEqual(held(s), [true, true]);
  fs.writeFileSync(claimFile, original);
  assert.equal(reconcileClaims(s.repo, { alive: () => false })[0].action, 'FREED_STALE');
  assert.equal(reconcileClaims(s.slot, { alive: () => false })[0].action, 'FREED_STALE');
  assert.equal(fs.existsSync(mailbox), false);
  assert.deepEqual(held(s), [false, false]);
});

test('AGY commits the correct edit and passes the gate, including on a fresh repair job', async (t) => {
  for (const repair of [false, true]) {
    const s = setup(t);
    const jobIds = [];
    const fake = launcher(s, {
      onRun: (job) => {
        jobIds.push(job.jobId);
        if (!repair || jobIds.length > 1) {
          fs.mkdirSync(path.join(s.repo, 'src'), { recursive: true });
          fs.writeFileSync(path.join(s.repo, 'src', 'answer.txt'), 'ok\n');
        }
        answerOk(job);
      },
    });
    const result = await run(
      s,
      fake.runAgy,
      { budget: { wallMinutes: 5, repairRounds: 1 } },
      { ...AGY, commitByRunner: true },
      {
        runProcess: runWithTimeout,
        catalog: {
          steps: {
            pass: {
              command: process.execPath,
              args: [
                '-e',
                "if (require('node:fs').readFileSync('src/answer.txt', 'utf8').trim() !== 'ok') process.exit(1)",
              ],
              kind: 'exit',
            },
          },
        },
      }
    );
    assert.equal(result.status, Status.VERIFIED_LOCAL);
    assert.notEqual(result.sha, s.baseSha);
    assert.equal(new Set(jobIds).size, repair ? 2 : 1);
    assert.equal(fs.existsSync(path.join(s.pilot, 'agy01', 'claim')), false);
    assert.deepEqual(held(s), [false, false]);
  }
});

test('a claimed stop or a thrown launch never frees the claims', async (t) => {
  const claimed = setup(t);
  const result = await run(claimed, async () => ({
    launched: true,
    jobId: 'a'.repeat(32),
    exitCode: 0,
    timedOut: false,
    stoppedVerified: true,
  }));
  assert.equal(result.status, Status.BLOCKED_STOP_UNVERIFIED);
  assert.deepEqual(held(claimed), [true, true]);

  const thrown = setup(t);
  await assert.rejects(
    run(thrown, async () => {
      throw new Error('launcher crashed');
    }),
    /launcher crashed/
  );
  assert.deepEqual(held(thrown), [true, true]);
});

test('a launch refused before the start ends the run, frees the claims and pins the user', async (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.pilot, 'agy01', 'claim'));
  const fake = launcher(s, { onRun: () => assert.fail('the task must not start') });
  const result = await run(s, fake.runAgy);
  assert.equal(result.status, Status.BLOCKED_ISOLATION);
  assert.match(result.failures.join(' '), /mailbox is claimed by another job/);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(held(s), [false, false]);

  // POLICY D4: the item never moves to another agy user.
  const moved = await run(s, fake.runAgy, { writer: { adapter: 'agy', profile: 'agy02' } });
  assert.equal(moved.status, Status.BLOCKED_INVALID);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(held(s), [false, false]);
});

test('nothing launches without a named agy user, a known launcher or verification', async (t) => {
  const never = () => assert.fail('must not launch');
  for (const [overrides, adapter, reason] of [
    [{ writer: { adapter: 'agy' } }, AGY, /must name one agy worker/],
    [{ writer: { adapter: 'agy', profile: 'agy08' } }, AGY, /must name one agy worker/],
    [{}, { ...AGY, launcher: 'other' }, /unknown launcher other/],
    [{}, { ...AGY, verified: false }, /has not been verified/],
    [{ risk: 'L3' }, AGY, /needs a top-tier writer/],
  ]) {
    const s = setup(t);
    const result = await run(s, never, overrides, adapter);
    assert.equal(result.status, Status.BLOCKED_INVALID);
    assert.match(result.reasons.join(' '), reason);
    assert.equal(fs.existsSync(path.join(s.repo, '.factory')), false);
  }
});

test('agy09 and agy10 launch as their own users and keep the claims', async (t) => {
  for (const user of ['agy09', 'agy10']) {
    const s = setup(t);
    const fake = launcher(s, { onRun: answerOk, afterState: 'Running' });
    const result = await run(s, fake.runAgy, { writer: { adapter: 'agy', profile: user } });
    assert.equal(result.status, Status.BLOCKED_STOP_UNVERIFIED, user);
    assert.deepEqual(
      fake.calls.map((job) => job.user),
      [user]
    );
    assert.deepEqual(held(s), [true, true], user);
    assert.equal(readCheckpoint(s.repo, ID).writerProfile, user);
  }
});

test('the item deadline holds through the launch', async (t) => {
  const minutes = (wallMinutes) => ({ budget: { wallMinutes, repairRounds: 2 } });
  // Too little time from the start, after the ACL check, or after the job is written.
  for (const [wallMinutes, slow] of [
    [1, {}],
    [2, { aclMs: 125_000 }],
    [2, { writeMs: 125_000 }],
    // AGY would fit here, but the start and end calls would not.
    [2, { writeMs: 75_000 }],
  ]) {
    const s = setup(t);
    const fake = launcher(s, slow);
    const result = await run(s, fake.runAgy, minutes(wallMinutes));
    assert.deepEqual(fake.tasks, [], JSON.stringify(slow));
    assert.equal(result.status, Status.BLOCKED_DEADLINE);
    assert.deepEqual(held(s), [false, false]);
    assert.equal(fs.existsSync(path.join(s.pilot, 'agy01', 'claim')), false);
  }

  // A slow check shortens AGY's time, and the wait leaves room to end the task.
  const s = setup(t);
  let timeoutSec;
  const fake = launcher(s, {
    aclMs: 10_000,
    step: 0,
    onRun: (job) => {
      timeoutSec = job.timeoutSec;
    },
  });
  const result = await run(s, fake.runAgy, minutes(2));
  assert.equal(result.status, Status.BLOCKED_STOP_UNVERIFIED);
  assert.deepEqual(held(s), [true, true]);
  assert.ok(timeoutSec >= 15 && timeoutSec <= 22, String(timeoutSec));
  assert.deepEqual(
    fake.tasks.map(([name]) => name),
    ['/Run', '/End']
  );
  assert.ok(fake.tasks[1][1] <= 112_000, String(fake.tasks[1][1]));
});
