import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runItem, Status, WRITER_SLOT } from '../runner.mjs';
import { launchStopProven, readCheckpoint } from '../state.mjs';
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
  for (const user of ['agy01', 'agy02']) fs.mkdirSync(path.join(dirs.pilot, user));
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

// The real launcher with a stand-in scheduler and clock.
function launcher(s, { onRun = () => {}, status = 0 } = {}) {
  const calls = [];
  let clock = 0;
  const runAgy = (job) => {
    calls.push(job);
    return runAgyJob({
      ...job,
      root: s.pilot,
      checkDirs: () => ['agy01', 'agy02'].map((user) => ({ user, ok: true })),
      now: () => clock,
      wait: async () => {
        clock += 60_000;
      },
      schtasks: (args) => {
        if (args[0] !== '/Run') return { status: 0 };
        const box = path.join(s.pilot, job.user);
        const { jobId } = JSON.parse(fs.readFileSync(path.join(box, 'claim', 'claim.json')));
        onRun({ jobId, attempt: job.attempt, jobDir: path.join(box, 'jobs', jobId) });
        return { status };
      },
    });
  };
  return { calls, runAgy };
}

const answerOk = ({ jobId, attempt, jobDir }) =>
  fs.writeFileSync(
    path.join(jobDir, 'result.json'),
    JSON.stringify({ jobId, attempt, state: 'ok', exitCode: 0, activeAfter: 0 })
  );

const run = (s, runAgy, overrides = {}, adapter = AGY) =>
  runItem({
    repoRoot: s.repo,
    workdir: s.repo,
    slotRoot: s.slot,
    isolate: () => ({ ok: true }),
    adapters: { agy: adapter },
    catalog: { steps: { pass: { command: process.execPath, args: ['-e', '0'], kind: 'exit' } } },
    protectedPatterns: [],
    runProcess: () => assert.fail('no local process may start'),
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

test('a requested AGY start keeps every claim, whatever comes back', async (t) => {
  for (const [name, options] of [
    ['reported ok', { onRun: answerOk }],
    ['no result', {}],
    ['start not confirmed', { status: 1 }],
  ]) {
    const s = setup(t);
    let atStart;
    const fake = launcher(s, {
      ...options,
      onRun: (job) => {
        atStart = readCheckpoint(s.repo, ID);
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
    assert.ok(job.timeoutSec > 14_000 && job.timeoutSec <= 14_310, name);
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

test('nothing launches without a named agy user, a known launcher, verification or time', async (t) => {
  const never = () => assert.fail('must not launch');
  for (const [overrides, adapter, reason] of [
    [{ writer: { adapter: 'agy' } }, AGY, /agy01 to agy07/],
    [{ writer: { adapter: 'agy', profile: 'agy08' } }, AGY, /agy01 to agy07/],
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
  const s = setup(t);
  const short = await run(s, never, { budget: { wallMinutes: 1, repairRounds: 0 } });
  assert.equal(short.status, Status.BLOCKED_DEADLINE);
  assert.deepEqual(held(s), [false, false]);
});
