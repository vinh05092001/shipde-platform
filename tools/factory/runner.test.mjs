import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePrivateDir } from './logs.mjs';
import { runWithTimeout } from './proc.mjs';
import { buildBrief, buildEnv, runItem, Status, WRITER_SLOT } from './runner.mjs';
import { claim, readCheckpoint, reconcileClaims, writeCheckpoint } from './state.mjs';
import { validateWorkItem } from './workitem.mjs';
import { claimParallelWriter, enableParallelSlots } from './writer-slots.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'test-fixtures', 'fake-writer.mjs');
const PROTECTED = JSON.parse(
  fs.readFileSync(path.join(HERE, 'protected-paths.json'), 'utf8')
).protected;

const ANSWER_OK =
  "process.exit(require('fs').readFileSync('src/answer.txt','utf8').trim()==='ok'?0:1)";
const CATALOG = {
  steps: {
    'answer-is-ok': { command: process.execPath, args: ['-e', ANSWER_OK], kind: 'exit' },
    'touches-tree': {
      command: process.execPath,
      args: ['-e', "require('fs').writeFileSync('src/answer.txt','changed by verify\\n')"],
      kind: 'exit',
    },
    'no-summary-tests': { command: process.execPath, args: ['-e', '0'], kind: 'node-test' },
    'real-node-tests': {
      command: process.execPath,
      args: ['--test', 'src/ok.test.mjs'],
      kind: 'node-test',
      productTest: true,
    },
  },
};

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-test-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'factory-test@example.invalid');
  git('config', 'user.name', 'Factory Test');
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.factory/\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'docs', 'product-spec'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'product-spec', 'spec.md'), '# Spec\n');
  fs.writeFileSync(path.join(dir, 'src', 'answer.txt'), 'todo\n');
  fs.writeFileSync(
    path.join(dir, 'src', 'ok.test.mjs'),
    "import test from 'node:test'; test('ok', () => {});\n"
  );
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { dir, baseSha: git('rev-parse', 'HEAD') };
}

// Hosted Windows Job Object startup can make ordinary repair fixtures take over a minute.
const fixtureWallMinutes = 4;
const restartStartupPolls = 600; // Allow up to 60 seconds for the hosted Windows job host.

function item(baseSha, overrides = {}) {
  return {
    id: 'FEAT-TEST-01',
    goal: 'Write ok into src/answer.txt',
    source: 'docs/product-spec/spec.md',
    baseSha,
    risk: 'L1',
    allowedPaths: ['src/**'],
    acceptanceCriteria: [{ id: 'AC-1', text: 'src/answer.txt contains ok' }],
    verify: ['answer-is-ok'],
    writer: { adapter: 'fake' },
    budget: { wallMinutes: fixtureWallMinutes, repairRounds: 2 },
    ...overrides,
  };
}

function adapters(mode) {
  return {
    fake: {
      verified: true,
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_MODE: mode },
    },
  };
}

function readTelemetry(dir) {
  const file = path.join(dir, '.factory', 'telemetry.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

// Each test gets its own machine-level slot directory so tests do not share a slot.
const newSlotRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'factory-slot-'));

test('parallel writer slots fence the legacy slot and keep the fence after reconcile', (t) => {
  const slotRoot = newSlotRoot();
  t.after(() => fs.rmSync(slotRoot, { recursive: true, force: true }));
  const legacy = claim(slotRoot, WRITER_SLOT, { runId: 'legacy' });
  assert.equal(legacy.ok, true);
  assert.equal(enableParallelSlots(slotRoot).ok, false);
  assert.equal(
    claimParallelWriter(slotRoot, {
      adapter: 'codex',
      profile: 'codex-1',
      itemId: 'FEAT-TEST-01',
      repoRoot: slotRoot,
      runId: 'opt-in',
    }).reason,
    'PARALLEL_FENCE_REQUIRED'
  );

  // The legacy owner exits. After switching modes the old executable's claim
  // and reconcile calls see the existing global slot as held.
  assert.equal(reconcileClaims(slotRoot, { alive: () => false })[0].action, 'FREED_STALE');
  assert.equal(enableParallelSlots(slotRoot).ok, true);
  assert.equal(enableParallelSlots(slotRoot).ok, true);
  assert.equal(reconcileClaims(slotRoot, { alive: () => false })[0].action, 'KEPT_NO_EVIDENCE');
  assert.equal(claim(slotRoot, WRITER_SLOT).ok, false);
});

test('parallel writer slots keep profiles and item IDs unique across checkout directories', (t) => {
  const slotRoot = newSlotRoot();
  t.after(() => fs.rmSync(slotRoot, { recursive: true, force: true }));
  assert.equal(enableParallelSlots(slotRoot).ok, true);
  const reserve = (profile, itemId, dir) =>
    claimParallelWriter(slotRoot, {
      adapter: 'codex',
      profile,
      itemId,
      repoRoot: path.join(slotRoot, dir),
      runId: dir + itemId,
    });
  const first = reserve('codex-1', 'FEAT-TEST-01', 'checkout-a');
  assert.equal(first.ok, true);
  assert.equal(reserve('codex-2', 'FEAT-TEST-01', 'checkout-b').reason, 'ITEM_BUSY');
  assert.equal(reserve('codex-1', 'FEAT-TEST-02', 'checkout-b').reason, 'PROFILE_BUSY');
  const second = reserve('codex-2', 'FEAT-TEST-02', 'checkout-b');
  assert.equal(second.ok, true);
  assert.equal(first.release(), true);
  assert.equal(second.release(), true);
  assert.equal(reserve('codex-1', 'FEAT-TEST-01', 'checkout-b').ok, true);
});

test('parallel writer slots keep AGY claims until matching stop proof and mailbox release', (t) => {
  const slotRoot = newSlotRoot();
  t.after(() => fs.rmSync(slotRoot, { recursive: true, force: true }));
  assert.equal(enableParallelSlots(slotRoot).ok, true);
  const repoRoot = path.join(slotRoot, 'owner-checkout');
  const itemId = 'FEAT-TEST-01';
  const runId = 'agy-worker';
  const reservation = { adapter: 'agy', profile: 'agy01', itemId, repoRoot, runId };
  assert.equal(claimParallelWriter(slotRoot, reservation).ok, true);
  const jobId = '0'.repeat(32);
  const mailboxRoot = path.join(slotRoot, 'mailbox');
  const box = path.join(mailboxRoot, 'agy01');
  fs.mkdirSync(path.join(box, 'claim'), { recursive: true });
  fs.mkdirSync(path.join(box, 'jobs', jobId), { recursive: true });
  const launch = { launcher: 'agy-pool', mailboxRoot, user: 'agy01', jobId, attempt: 1 };

  const actions = () =>
    reconcileClaims(slotRoot, { alive: () => false })
      .filter(({ id }) => id !== WRITER_SLOT)
      .map(({ action }) => action);
  assert.deepEqual(actions(), ['KEPT_NO_EVIDENCE', 'KEPT_NO_EVIDENCE']);
  writeCheckpoint(repoRoot, itemId, { status: 'RUNNING', runId, launch });
  assert.deepEqual(actions(), ['KEPT_LAUNCH_UNPROVEN', 'KEPT_LAUNCH_UNPROVEN']);
  launch.stopEvidence = { jobId, attempt: 1, activeAfter: 0, taskState: 'Ready', state: 'ok' };
  writeCheckpoint(repoRoot, itemId, { status: 'RUNNING', runId, launch });
  assert.deepEqual(actions(), ['KEPT_MAILBOX', 'KEPT_MAILBOX']);
  fs.writeFileSync(
    path.join(box, 'claim', 'claim.json'),
    JSON.stringify({ user: 'agy01', jobId, attempt: 1 })
  );
  assert.deepEqual(actions(), ['FREED_STALE', 'FREED_STALE']);
  assert.equal(fs.existsSync(path.join(box, 'jobs', jobId, 'released-claim', 'claim.json')), true);
  assert.equal(claimParallelWriter(slotRoot, { ...reservation, runId: 'another-run' }).ok, true);
});

test('parallel writer slots require explicit runner opt-in and release after a stopped writer', async (t) => {
  const slotRoot = newSlotRoot();
  const repo = makeRepo();
  t.after(() => fs.rmSync(slotRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  const wi = item(repo.baseSha, {
    writer: { adapter: 'claude' },
    budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 },
  });
  let launches = 0;
  const input = {
    repoRoot: repo.dir,
    item: wi,
    adapters: { claude: adapters('success').fake },
    catalog: CATALOG,
    protectedPatterns: PROTECTED,
    workdir: repo.dir,
    slotRoot,
    isolate: () => ({ ok: true }),
    runProcess: () => {
      launches++;
      return { exitCode: 1, stoppedVerified: true };
    },
  };
  assert.deepEqual(await runItem({ ...input, parallelSlots: true }), {
    status: Status.BLOCKED_ISOLATION,
    reasons: ['PARALLEL_FENCE_REQUIRED'],
  });
  assert.equal(enableParallelSlots(slotRoot).ok, true);
  assert.equal((await runItem(input)).status, Status.WRITER_SLOT_BUSY);
  assert.equal(launches, 0);
  assert.equal((await runItem({ ...input, parallelSlots: true })).status, Status.BLOCKED_REPAIR);
  assert.equal(launches, 1);
  assert.equal(readCheckpoint(repo.dir, wi.id).claimsKept, false);
  assert.deepEqual(fs.readdirSync(path.join(slotRoot, '.factory', 'claims')), [WRITER_SLOT]);
});

async function run(mode, overrides, extra = {}) {
  const repo = extra.repo ?? makeRepo();
  const slotRoot = extra.slotRoot ?? newSlotRoot();
  const result = await runItem({
    repoRoot: repo.dir,
    item: item(repo.baseSha, overrides),
    adapters: extra.adapters ?? adapters(mode),
    catalog: extra.catalog ?? CATALOG,
    protectedPatterns: PROTECTED,
    workdir: repo.dir,
    env: extra.env ?? process.env,
    slotRoot,
    ...(extra.runProcess ? { runProcess: extra.runProcess } : {}),
    ...(extra.modelTiers ? { modelTiers: extra.modelTiers } : {}),
    ...(extra.staging ? { staging: extra.staging } : {}),
  });
  return { dir: repo.dir, slotRoot, result, telemetry: readTelemetry(repo.dir) };
}

const once = { budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 } };

test('opt-in review stages only an independently verified exact-head candidate', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-run-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const outcome of ['PASS', 'CHANGES_REQUIRED', 'same issuer', 'unknown model', 'no stop']) {
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    t.after(() => {
      fs.rmSync(repo.dir, { recursive: true, force: true });
      fs.rmSync(slotRoot, { recursive: true, force: true });
    });
    const repository = path.join(root, outcome + '.git');
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    git('clone', '--bare', repo.dir, repository);
    git('--git-dir', repository, 'remote', 'remove', 'origin');
    assert.equal(makePrivateDir(repository).ok, true);
    let seen;
    const staged = await run(
      'json-usage',
      {
        ...once,
        writer: { adapter: 'fake', family: 'codex' },
        reviewer: { adapter: 'fixture', family: 'gemini' },
      },
      {
        repo,
        slotRoot,
        adapters: {
          fake: { ...adapters('json-usage').fake, usageParser: 'json-usage', issuer: 'writer' },
        },
        staging: {
          repository,
          modelFamilies: { 'fake-model-1': 'codex', 'fixture-model': 'gemini' },
          reviewers: {
            fixture: {
              name: 'fixture',
              family: 'gemini',
              verified: true,
              issuer: outcome === 'same issuer' ? 'writer' : 'reviewer',
              invoke(input) {
                seen = input;
                const { itemId, baseSha, headSha } = input;
                return {
                  exitCode: 0,
                  stoppedVerified: outcome !== 'no stop',
                  upstreamModel: outcome === 'unknown model' ? 'UNKNOWN' : 'fixture-model',
                  stdout: JSON.stringify({
                    itemId,
                    baseSha,
                    headSha,
                    verdict: outcome === 'CHANGES_REQUIRED' ? outcome : 'PASS',
                    findings: [],
                  }),
                };
              },
            },
          },
        },
      }
    );
    assert.equal(
      staged.result.status,
      {
        PASS: 'STAGED',
        'no stop': 'BLOCKED_STOP_UNVERIFIED',
      }[outcome] ?? 'BLOCKED_REVIEW',
      JSON.stringify(staged.result)
    );
    assert.equal(Boolean(seen), outcome !== 'same issuer');
    const cp = readCheckpoint(repo.dir, 'FEAT-TEST-01');
    assert.equal(cp.claimsKept, outcome === 'no stop');
    assert.equal(cp.published, false);
    assert.equal(
      git('--git-dir', repository, 'for-each-ref', '--format=%(objectname)', 'refs/heads/factory/'),
      outcome === 'PASS' ? cp.headSha : ''
    );
    if (seen) {
      assert.deepEqual(Object.keys(seen).sort(), [
        'acceptanceCriteria',
        'baseSha',
        'headSha',
        'itemId',
        'patch',
        'repro',
        'verification',
      ]);
      assert.deepEqual(seen.acceptanceCriteria, item(repo.baseSha).acceptanceCriteria);
      assert.match(seen.patch, /\+ok/);
      assert.deepEqual(
        seen.verification.checks.map(({ name, headSha, exitCode, stopVerified }) => [
          name,
          headSha,
          exitCode,
          stopVerified,
        ]),
        [['answer-is-ok', cp.headSha, 0, true]]
      );
    }
  }
});

test('validate uses runner admission without creating state or launching a writer', () => {
  const { dir, baseSha } = makeRepo();
  const file = path.join(dir, 'item.json');
  const spec = item(baseSha, { writer: { adapter: 'unknown-in-fixture' } });
  for (const source of ['docs/product-spec/missing.md', spec.source]) {
    fs.writeFileSync(file, JSON.stringify({ ...spec, source }));
    const probe = spawnSync(process.execPath, [path.join(HERE, 'runner.mjs'), 'validate', file], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(probe.status, 1, probe.stderr);
    const result = JSON.parse(probe.stdout);
    assert.equal(result.status, Status.BLOCKED_INVALID);
    assert.match(
      result.reasons[0],
      source === spec.source ? /unknown adapter/ : /does not exist at/
    );
    assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
  }
});

test('status reads an exact item checkpoint and rejects path input and a missing checkpoint', () => {
  const { dir } = makeRepo();
  const runner = path.join(HERE, 'runner.mjs');
  const status = (id) =>
    spawnSync(process.execPath, [runner, 'status', id], { cwd: dir, encoding: 'utf8' });
  assert.equal(status('../FEAT-TEST-01').status, 2);
  assert.equal(status('FEAT-TEST-01').status, 1);
  assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
  writeCheckpoint(dir, 'FEAT-TEST-01', { status: Status.INTERRUPTED, attempt: 1 });
  const present = status('FEAT-TEST-01');
  assert.equal(present.status, 0, present.stderr);
  assert.equal(JSON.parse(present.stdout).status, Status.INTERRUPTED);
});

test('a correct first round is VERIFIED_LOCAL with honest telemetry', async () => {
  const { dir, result, telemetry } = await run('good');
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  assert.equal(result.repairRounds, 0);
  assert.equal(telemetry.length, 1);
  const t = telemetry[0];
  assert.equal(t.firstPass, true);
  assert.equal(t.sha, result.sha);
  assert.equal(t.tokens, 'UNKNOWN');
  assert.equal(t.founderMinutes, 'UNKNOWN');
  for (const key of [
    'writerWallMs',
    'verifyWallMs',
    'roundWallMs',
    'minFreeMemMb',
    'freeMemSamples',
  ])
    assert.ok(key in t, key);
  const cp = readCheckpoint(dir, 'FEAT-TEST-01');
  assert.equal(cp.published, false);
  assert.equal(cp.headSha, result.sha);
  assert.ok(cp.itemWallMs >= t.roundWallMs);
});

test('a failing round is repaired with the failure fed back', async () => {
  const { dir, result, telemetry } = await run('fail-then-fix');
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  assert.equal(result.repairRounds, 1);
  assert.deepEqual(
    telemetry.map((t) => t.status),
    ['ROUND_FAILED', Status.VERIFIED_LOCAL]
  );
  const brief = fs.readFileSync(
    path.join(dir, '.factory', 'items', 'FEAT-TEST-01', 'attempt-1', 'round-1', 'brief.md'),
    'utf8'
  );
  assert.match(brief, /VERIFY_FAILED: answer-is-ok exit 1/);
});

test('repairs stop at the budget', async () => {
  const { result, telemetry } = await run('always-wrong');
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.equal(telemetry.length, 3);
});

test('a writer that exits non-zero is never VERIFIED_LOCAL, even with correct files', async () => {
  const { result } = await run('good-exit1', once);
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.ok(result.failures.includes('WRITER_EXIT: 1'));
});

test('a writer that times out is never VERIFIED_LOCAL, even after a good commit', async () => {
  const { result, telemetry } = await run('good-then-hang', {
    budget: { wallMinutes: 0.05, repairRounds: 0 },
  });
  assert.equal(telemetry[0].writerTimedOut, true);
  assert.equal(telemetry[0].writerStopVerified, true);
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.ok(result.failures.some((f) => f.startsWith('WRITER_TIMEOUT')));
});

test('a change outside allowedPaths fails the gate', async () => {
  const { result } = await run('outside', once);
  assert.ok(result.failures.includes('OUT_OF_SCOPE: other/elsewhere.txt'));
});

test('a change to a protected path fails even when it is in scope', async () => {
  const { result } = await run('protected', { ...once, allowedPaths: ['src/**', 'tests/**'] });
  assert.ok(result.failures.some((f) => f.startsWith('PROTECTED_PATH: tests/holdout/cheat.txt')));
});

test('a verify step that changes the tree fails as drift', async () => {
  const { result } = await run('good', { ...once, verify: ['touches-tree'] });
  assert.ok(result.failures.some((f) => f.startsWith('VERIFY_DRIFT: touches-tree')));
});

test('a test step must print structured counts with every test passing', async () => {
  const missing = await run('good', { ...once, verify: ['no-summary-tests'] });
  assert.ok(missing.result.failures.some((f) => f.startsWith('VERIFY_NO_COUNTS')));
  const real = await run('good', { ...once, verify: ['real-node-tests'] });
  assert.equal(real.result.status, Status.VERIFIED_LOCAL);
  assert.deepEqual(real.telemetry[0].verify[0].counts.tests, 1);
});

test('verify steps must come from the trusted catalog', async () => {
  const { result } = await run('good', { verify: ['rm-everything'] });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.match(result.reasons[0], /not in the catalog/);
});

test('the spec source must exist at the base commit', async () => {
  const { result } = await run('good', { source: 'docs/product-spec/missing.md' });
  assert.equal(result.status, Status.BLOCKED_INVALID);
});

test('a structured quota error stops with BLOCKED_QUOTA and an unknown retry time', async () => {
  const { result } = await run('quota');
  assert.equal(result.status, Status.BLOCKED_QUOTA);
  assert.equal(result.retryAt, 'UNKNOWN');
});

test('the writer gets an allowlisted environment, not the runner’s secrets', async () => {
  const { dir, result } = await run('env-probe', once, {
    env: { ...process.env, SECRET_TOKEN: 'must-not-leak' },
  });
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'src', 'env.txt'), 'utf8')), {
    secret: null,
  });
  assert.equal(buildEnv({ SECRET_TOKEN: 'x', PATH: 'p' }).SECRET_TOKEN, undefined);
});

test('the writer receives the allowed paths for the scope hook', async () => {
  const probe = {
    fake: {
      verified: true,
      command: process.execPath,
      args: [
        '-e',
        "require('fs').writeFileSync('src/answer.txt', process.env.FACTORY_ALLOWED_PATHS)",
      ],
    },
  };
  const { dir } = await run(null, once, { adapters: probe });
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'answer.txt'), 'utf8'), '["src/**"]');
});

test('an adapter not verified by a pilot is refused', async () => {
  const unverified = { fake: { ...adapters('good').fake, verified: false } };
  const { result } = await run(null, {}, { adapters: unverified });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.match(result.reasons[0], /not been verified/);
});

test('an invalid work item is refused before anything runs', async () => {
  const { dir, result } = await run('good', { allowedPaths: ['../outside/**'] });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.ok(!fs.existsSync(path.join(dir, '.factory', 'telemetry.jsonl')));
});

test('one writer slot for the whole machine: an item in another checkout waits', async () => {
  const slotRoot = newSlotRoot();
  // A writer from a different checkout holds the machine slot.
  const other = makeRepo();
  claim(slotRoot, WRITER_SLOT, { runId: 'other-checkout-run', pid: process.pid });
  const repo = makeRepo();
  assert.notEqual(other.dir, repo.dir);
  const { result } = await run('good', { id: 'FEAT-TEST-02' }, { repo, slotRoot });
  assert.equal(result.status, Status.WRITER_SLOT_BUSY);
  // The item claim was released so the item can run once the slot is free.
  assert.equal(claim(repo.dir, 'FEAT-TEST-02', { runId: 'later' }).ok, true);
});

test('a verify step whose stop is not proven halts everything and keeps both claims', async () => {
  let callsAfterUnproven = 0;
  let unprovenSeen = false;
  const { runWithTimeout } = await import('./proc.mjs');
  const runProcess = async (command, args, opts) => {
    if (unprovenSeen) callsAfterUnproven += 1;
    const isVerify = args[0] === '-e' && args[1] === ANSWER_OK;
    if (isVerify) {
      unprovenSeen = true;
      return { exitCode: null, timedOut: false, stoppedVerified: false, error: 'simulated' };
    }
    return runWithTimeout(command, args, opts);
  };
  const { dir, slotRoot, result } = await run(
    'fail-then-fix',
    { verify: ['answer-is-ok', 'real-node-tests'] },
    { runProcess }
  );
  assert.equal(result.status, Status.BLOCKED_STOP_UNVERIFIED);
  assert.equal(callsAfterUnproven, 0, 'no writer or verify call may follow');
  assert.equal(claim(dir, 'FEAT-TEST-01', { runId: 'x' }).ok, false, 'item claim kept');
  assert.equal(claim(slotRoot, WRITER_SLOT, { runId: 'x' }).ok, false, 'slot kept');
});

test('a sandbox breaker stops repairs and keeps claims only if stop is unproven', async (t) => {
  for (const stoppedVerified of [true, false]) {
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
    t.after(() => fs.rmSync(slotRoot, { recursive: true, force: true }));
    let calls = 0;
    const { result, telemetry } = await run(
      'good',
      {},
      {
        repo,
        slotRoot,
        runProcess: async () => {
          calls += 1;
          return {
            circuitBreakerTripped: true,
            error: 'CIRCUIT_BREAKER_SANDBOX_LOOP',
            exitCode: 124,
            stoppedVerified,
            timedOut: false,
          };
        },
      }
    );
    assert.equal(
      result.status,
      stoppedVerified ? Status.BLOCKED_ISOLATION : Status.BLOCKED_STOP_UNVERIFIED
    );
    assert.equal(calls, 1);
    assert.equal(telemetry.length, 1);
    assert.equal(claim(repo.dir, 'FEAT-TEST-01', { runId: 'later' }).ok, stoppedVerified);
    assert.equal(claim(slotRoot, WRITER_SLOT, { runId: 'later' }).ok, stoppedVerified);
  }
});

test('the wall-time budget covers the whole item, not each round', async () => {
  const { result, telemetry } = await run('hang', {
    budget: { wallMinutes: 0.05, repairRounds: 2 },
  });
  assert.equal(telemetry.length, 1, 'no second round once the budget is spent');
  assert.equal(result.status, Status.BLOCKED_DEADLINE);
});

test('each risk level requires the steps the catalog names', async () => {
  const catalog = { ...CATALOG, requiredByRisk: { L1: { steps: ['answer-is-ok'] } } };
  const { result } = await run('good', { verify: ['real-node-tests'] }, { catalog });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.match(result.reasons[0], /L1 requires verify steps: answer-is-ok/);
});

test('L3 and L4 require a catalogued product behavior test before launch', async () => {
  const production = JSON.parse(fs.readFileSync(path.join(HERE, 'verify-catalog.json'), 'utf8'));
  const steps = Object.fromEntries(
    Object.entries(production.steps).map(([name, step]) => [
      name,
      {
        ...step,
        command: process.execPath,
        args: step.kind === 'node-test' ? ['--test', 'src/ok.test.mjs'] : ['-e', '0'],
        cwd: '.',
      },
    ])
  );
  const catalog = { ...production, steps };
  const top = adapters('good');
  top.fake.tier = 'top';
  const basics = ['lint', 'typecheck', 'format-check'];
  for (const risk of ['L3', 'L4']) {
    for (const verify of [basics, [...basics, 'factory-tests']]) {
      const { dir, result } = await run('good', { risk, verify }, { catalog, adapters: top });
      assert.equal(result.status, 'BLOCKED_INVALID');
      assert.match(result.reasons[0], /product behavior test/);
      assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
    }
  }
  const { result } = await run(
    'good',
    { risk: 'L4', verify: [...basics, 'api-branches-unit'] },
    { catalog, adapters: top }
  );
  assert.equal(result.status, Status.VERIFIED_LOCAL);
});

test('a pending product decision blocks validate and run without creating state', () => {
  const { dir, baseSha } = makeRepo();
  const filename = path.join(dir, 'decision.json');
  fs.writeFileSync(filename, JSON.stringify(item(baseSha, { pendingDecision: 'DEC-TEST-01' })));
  for (const command of ['validate', 'run']) {
    const result = spawnSync(process.execPath, [path.join(HERE, 'runner.mjs'), command, filename], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      status: 'BLOCKED_DECISION',
      decisionId: 'DEC-TEST-01',
    });
    assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
  }
  assert.match(
    validateWorkItem(item(baseSha, { pendingDecision: 'invalid free text' })).join(' '),
    /short decision ID/
  );
});

test('a catalogued assertion is RED on the exact base and GREEN on the changed head', async () => {
  const repo = reproRepo();
  const { result, dir } = await run(
    'good',
    { reproCheck: 'answer-focus', ...once },
    { repo, catalog: repo.catalog }
  );
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  const receipt = readCheckpoint(dir, 'FEAT-TEST-01').repro;
  assert.equal(receipt.base.sha, repo.baseSha);
  assert.equal(receipt.base.verdict, 'RED');
  assert.equal(receipt.head.sha, result.sha);
  assert.equal(receipt.head.verdict, 'GREEN');
  assert.equal(receipt.base.testBlob, receipt.head.testBlob);
  assert.equal(receipt.head.checkId, 'answer-focus');
  assert.equal(receipt.head.acId, 'AC-1');
});

test('a skipped or unrelated failure, or already-green base, never launches the writer', async () => {
  for (const [body, verdict] of [
    ["assert.equal(1, 2, 'wrong assertion');", 'UNKNOWN'],
    ["throw new Error('fixture unavailable');", 'UNKNOWN'],
    ["t.skip('fixture unavailable');", 'UNKNOWN'],
    ["assert.equal(1, 1, 'expected answer');", 'GREEN'],
  ]) {
    const repo = reproRepo(body);
    let writerCalls = 0;
    const runProcess = (command, args, options) => {
      if (options.logFile.endsWith('writer.log')) writerCalls += 1;
      return runWithTimeout(command, args, options);
    };
    const { result } = await run(
      'good',
      { reproCheck: 'answer-focus', ...once },
      { repo, catalog: repo.catalog, runProcess }
    );
    assert.equal(result.status, 'BLOCKED_REPRO');
    assert.equal(result.repro.base.verdict, verdict);
    assert.equal(writerCalls, 0);
  }
});

test('a base probe timeout stays UNKNOWN and prevents any writer launch', async () => {
  const runProcess = (command, args, options) => {
    assert.ok(options.logFile.endsWith('repro-base.log'));
    return { timedOut: true, stoppedVerified: true, exitCode: 1, stdoutTail: 'RED' };
  };
  const repo = reproRepo();
  const { result } = await run(
    'good',
    { reproCheck: 'answer-focus', ...once },
    { repo, catalog: repo.catalog, runProcess }
  );
  assert.equal(result.status, Status.BLOCKED_REPRO);
  assert.equal(result.repro.base.verdict, 'UNKNOWN');
});

test('a skipped head proof blocks an otherwise green gate without spending another writer round', async () => {
  const repo = reproRepo(
    "if (readFileSync('src/answer.txt', 'utf8').trim() === 'ok') t.skip('head skipped'); " +
      "else assert.fail('expected answer');"
  );
  const { result, telemetry } = await run(
    'good',
    { reproCheck: 'answer-focus' },
    { repo, catalog: repo.catalog }
  );
  assert.equal(result.status, Status.BLOCKED_REPRO);
  assert.equal(result.repro.base.verdict, 'RED');
  assert.equal(result.repro.head.verdict, 'UNKNOWN');
  assert.equal(telemetry.length, 1);
  assert.equal(telemetry[0].gateOk, false);
});

const reproCatalog = {
  ...CATALOG,
  reproChecks: {
    'answer-focus': {
      acId: 'AC-1',
      testFile: 'tests/holdout/answer.test.mjs',
      testName: 'answer is ok',
      assertion: 'expected answer',
    },
  },
};

function reproRepo(
  body = "assert.equal(readFileSync('src/answer.txt', 'utf8').trim(), 'ok', 'expected answer');"
) {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo.dir, 'tests', 'holdout'), { recursive: true });
  fs.writeFileSync(
    path.join(repo.dir, reproCatalog.reproChecks['answer-focus'].testFile),
    "import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';\n" +
      `test('answer is ok', (t) => { ${body} });\n`
  );
  const git = (...args) => execFileSync('git', args, { cwd: repo.dir, encoding: 'utf8' }).trim();
  git('add', 'tests/holdout');
  git('commit', '-m', 'pin trusted holdout');
  const baseSha = git('rev-parse', 'HEAD');
  const check = reproCatalog.reproChecks['answer-focus'];
  const testBlob = git('rev-parse', `${baseSha}:${check.testFile}`);
  return {
    ...repo,
    baseSha,
    catalog: { ...reproCatalog, reproChecks: { 'answer-focus': { ...check, testBlob } } },
  };
}

test('a Playwright step must report every test passing and none skipped', async () => {
  const report = (stats) =>
    `process.stdout.write(JSON.stringify({config:{},suites:[],stats:${JSON.stringify(stats)}}))`;
  const catalog = {
    steps: {
      ...CATALOG.steps,
      'pw-ok': {
        command: process.execPath,
        args: ['-e', report({ expected: 3, unexpected: 0, flaky: 0, skipped: 0 })],
        kind: 'playwright-json',
      },
      'pw-skip': {
        command: process.execPath,
        args: ['-e', report({ expected: 3, unexpected: 0, flaky: 0, skipped: 1 })],
        kind: 'playwright-json',
      },
    },
  };
  const ok = await run('good', { ...once, verify: ['pw-ok'] }, { catalog });
  assert.equal(ok.result.status, Status.VERIFIED_LOCAL);
  const skip = await run('good', { ...once, verify: ['pw-skip'] }, { catalog });
  assert.ok(skip.result.failures.some((f) => f.startsWith('VERIFY_SKIPPED: pw-skip')));
});

test('the job host identity is in the checkpoint while the writer runs', async () => {
  const { result } = await run('host-probe', once);
  assert.equal(result.status, Status.VERIFIED_LOCAL, JSON.stringify(result));
});

test('a secret printed by the writer is redacted in the kept log', async () => {
  const { dir } = await run('leak', once);
  const log = fs.readFileSync(
    path.join(dir, '.factory', 'items', 'FEAT-TEST-01', 'attempt-1', 'round-0', 'writer.log'),
    'utf8'
  );
  assert.match(log, /\[REDACTED\]/);
  assert.doesNotMatch(log, /sk-x{32}/);
});

test(
  'a real restart: the runner dies mid-run, the writer stops, WIP stays and nothing runs twice',
  { skip: process.platform !== 'win32' && 'job host is Windows-only', timeout: 120_000 },
  async () => {
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    const specFile = path.join(os.tmpdir(), `victim-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(
      specFile,
      JSON.stringify({
        repoRoot: repo.dir,
        slotRoot,
        item: item(repo.baseSha, { budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 } }),
        adapters: adapters('wip-then-hang'),
        catalog: CATALOG,
        protectedPatterns: PROTECTED,
      })
    );
    const { spawn } = await import('node:child_process');
    const victim = spawn(
      process.execPath,
      [path.join(HERE, 'test-fixtures', 'runner-victim.mjs'), specFile],
      {
        stdio: 'ignore',
      }
    );
    // Wait until the writer runs inside its job and the host is recorded.
    let cp = null;
    for (let i = 0; i < restartStartupPolls && !cp?.host?.childPid; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      cp = readCheckpoint(repo.dir, 'FEAT-TEST-01');
    }
    assert.ok(cp && cp.host && cp.host.childPid, 'host recorded in checkpoint');
    for (let i = 0; i < 50 && !fs.existsSync(path.join(repo.dir, 'src', 'wip.txt')); i += 1)
      await new Promise((r) => setTimeout(r, 100));

    victim.kill(); // the runner process dies; its job host and writer are not killed by us
    const { isAlive } = await import('./proc.mjs');
    for (let i = 0; i < 100 && (isAlive(cp.host.childPid) || isAlive(cp.host.hostPid)); i += 1)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(isAlive(cp.host.childPid), false, 'writer stopped after the runner died');
    assert.equal(isAlive(cp.host.hostPid), false, 'job host exited');

    const repoActions = Object.fromEntries(reconcileClaims(repo.dir).map((r) => [r.id, r.action]));
    const slotActions = Object.fromEntries(
      reconcileClaims(slotRoot, { checkpointRoot: repo.dir }).map((r) => [r.id, r.action])
    );
    assert.equal(repoActions['FEAT-TEST-01'], 'FREED_STALE');
    assert.equal(slotActions[WRITER_SLOT], 'FREED_STALE');
    assert.equal(readCheckpoint(repo.dir, 'FEAT-TEST-01').status, Status.INTERRUPTED);
    assert.equal(
      fs.readFileSync(path.join(repo.dir, 'src', 'wip.txt'), 'utf8'),
      'unfinished work\n',
      'WIP is kept'
    );

    // Resuming does not start a second writer over the WIP.
    const again = await run('good', {}, { repo, slotRoot });
    assert.equal(again.result.status, Status.BLOCKED_WORKTREE);
  }
);

test('a worktree with uncommitted work is kept, not reused', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo.dir, 'src', 'wip.txt'), 'someone else is here\n');
  const { result } = await run('good', {}, { repo });
  assert.equal(result.status, Status.BLOCKED_WORKTREE);
  assert.equal(
    fs.readFileSync(path.join(repo.dir, 'src', 'wip.txt'), 'utf8'),
    'someone else is here\n'
  );
});

test('a hung writer is killed with its tree at the wall-time budget', async () => {
  const { result, telemetry } = await run('hang', {
    budget: { wallMinutes: 0.05, repairRounds: 0 },
  });
  assert.equal(telemetry[0].writerTimedOut, true);
  assert.equal(telemetry[0].writerStopVerified, true);
  assert.equal(result.status, Status.BLOCKED_REPAIR);
});

test('only one runner can claim an item', () => {
  const { dir } = makeRepo();
  assert.equal(claim(dir, 'FEAT-TEST-01', { runId: 'a' }).ok, true);
  const second = claim(dir, 'FEAT-TEST-01', { runId: 'b' });
  assert.equal(second.ok, false);
  assert.equal(second.holder.runId, 'a');
});

test('reconcile frees only provably stale claims', () => {
  const { dir } = makeRepo();
  const alive = (pid) => pid === process.pid;
  // Dead owner, matching RUNNING checkpoint: freed and marked INTERRUPTED.
  claim(dir, 'FEAT-STALE-01', { runId: 'r1', pid: 999_991 });
  writeCheckpoint(dir, 'FEAT-STALE-01', { id: 'FEAT-STALE-01', runId: 'r1', status: 'RUNNING' });
  // Live owner: kept.
  claim(dir, 'FEAT-LIVE-01', { runId: 'r2', pid: process.pid });
  // Dead owner but the checkpoint belongs to another run: kept.
  claim(dir, 'FEAT-MISMATCH-01', { runId: 'r3', pid: 999_993 });
  writeCheckpoint(dir, 'FEAT-MISMATCH-01', {
    id: 'FEAT-MISMATCH-01',
    runId: 'r9',
    status: 'RUNNING',
  });
  // Dead owner whose writer stop was never proven: item and slot kept.
  claim(dir, 'FEAT-UNPROVEN-01', { runId: 'r4', pid: 999_994 });
  claim(dir, WRITER_SLOT, {
    runId: 'r4',
    pid: 999_994,
    meta: { repoRoot: dir, itemId: 'FEAT-UNPROVEN-01' },
  });
  writeCheckpoint(dir, 'FEAT-UNPROVEN-01', {
    id: 'FEAT-UNPROVEN-01',
    runId: 'r4',
    status: 'BLOCKED_STOP_UNVERIFIED',
  });

  const byId = Object.fromEntries(reconcileClaims(dir, { alive }).map((r) => [r.id, r.action]));
  assert.deepEqual(byId, {
    'FEAT-STALE-01': 'FREED_STALE',
    'FEAT-LIVE-01': 'KEPT_LIVE',
    'FEAT-MISMATCH-01': 'KEPT_RUN_MISMATCH',
    'FEAT-UNPROVEN-01': 'KEPT_STOP_UNVERIFIED',
    [WRITER_SLOT]: 'KEPT_STOP_UNVERIFIED',
  });
  assert.equal(readCheckpoint(dir, 'FEAT-STALE-01').status, Status.INTERRUPTED);
});

test('work item validation names each problem', () => {
  const errors = validateWorkItem({
    id: 'bad',
    goal: 'x',
    risk: 'L9',
    verify: [{ command: 'rm' }],
    budget: { wallMinutes: 0, repairRounds: 3 },
  });
  for (const fragment of [
    'id must',
    'goal is too short',
    'baseSha',
    'risk must',
    'allowedPaths',
    'catalog step name',
    'source must',
    'writer.adapter',
    'wallMinutes',
    'repairRounds',
  ])
    assert.ok(
      errors.some((e) => e.includes(fragment)),
      fragment
    );
});

test('reconcile keeps a claim whose launch host is still alive, and only one reconcile runs', () => {
  const { dir } = makeRepo();
  claim(dir, 'FEAT-HOST-01', { runId: 'h1', pid: 999_995 });
  writeCheckpoint(dir, 'FEAT-HOST-01', {
    id: 'FEAT-HOST-01',
    runId: 'h1',
    status: 'RUNNING',
    launch: { launchId: 'l1', hostPid: process.pid },
  });
  const alive = (pid) => pid === process.pid;
  const first = reconcileClaims(dir, { alive });
  assert.deepEqual(
    first.map((r) => r.action),
    ['KEPT_LAUNCH_UNPROVEN']
  );

  fs.mkdirSync(path.join(dir, '.factory', 'reconcile.lock'));
  fs.writeFileSync(
    path.join(dir, '.factory', 'reconcile.lock', 'owner.json'),
    JSON.stringify({ pid: process.pid })
  );
  assert.deepEqual(
    reconcileClaims(dir, { alive }).map((r) => r.action),
    ['RECONCILE_BUSY']
  );
});

test('the writer slot is reconciled from its owner checkout, whichever checkout asks', () => {
  const alive = (pid) => pid === process.pid;
  const owner = makeRepo(); // the checkout that ran the writer
  const asker = makeRepo(); // another checkout running reconcile
  const slotRoot = newSlotRoot();
  const takeSlot = (runId) =>
    claim(slotRoot, WRITER_SLOT, {
      runId,
      pid: 999_981,
      meta: { repoRoot: owner.dir, itemId: 'FEAT-OWN-01' },
    });
  const slotAction = () =>
    reconcileClaims(slotRoot, { alive, checkpointRoot: asker.dir }).find(
      (r) => r.id === WRITER_SLOT
    ).action;
  const free = () => fs.rmSync(path.join(slotRoot, '.factory', 'claims'), { recursive: true });

  // No checkpoint in the owner checkout: no evidence, keep.
  takeSlot('s1');
  assert.equal(slotAction(), 'KEPT_NO_EVIDENCE');
  free();

  // The owner's job host is still alive: keep.
  takeSlot('s2');
  writeCheckpoint(owner.dir, 'FEAT-OWN-01', {
    runId: 's2',
    status: 'RUNNING',
    launch: { hostPid: process.pid },
  });
  assert.equal(slotAction(), 'KEPT_LAUNCH_UNPROVEN');
  free();

  // The owner's run is stop-unverified: keep.
  takeSlot('s3');
  writeCheckpoint(owner.dir, 'FEAT-OWN-01', { runId: 's3', status: 'BLOCKED_STOP_UNVERIFIED' });
  assert.equal(slotAction(), 'KEPT_STOP_UNVERIFIED');
  free();

  // Proven stopped by the host's receipt: freed.
  takeSlot('s4');
  const receiptPath = path.join(owner.dir, 'receipt.json');
  fs.writeFileSync(receiptPath, JSON.stringify({ activeAfter: 0 }));
  writeCheckpoint(owner.dir, 'FEAT-OWN-01', {
    runId: 's4',
    status: 'RUNNING',
    launch: { hostPid: 999_982, receiptPath },
  });
  assert.equal(slotAction(), 'FREED_STALE');
});

test('a crash between launch and spawn keeps the claim until a stop is proven', () => {
  const { dir } = makeRepo();
  const alive = () => false;
  const receiptPath = path.join(dir, 'launch.receipt.json');
  const startedPath = path.join(dir, 'launch.started.json');
  claim(dir, 'FEAT-HANDOFF-01', { runId: 'h', pid: 999_971 });
  // The launch was recorded, but no host pid and no proof file exist yet.
  writeCheckpoint(dir, 'FEAT-HANDOFF-01', {
    runId: 'h',
    status: 'RUNNING',
    phase: 'WRITER',
    launch: { launchId: 'x', receiptPath, startedPath },
  });
  assert.deepEqual(
    reconcileClaims(dir, { alive }).map((r) => r.action),
    ['KEPT_LAUNCH_UNPROVEN']
  );
  // The host later writes its receipt (it saw the runner die and emptied the job).
  fs.writeFileSync(receiptPath, JSON.stringify({ activeAfter: 0, parentDied: true }));
  assert.deepEqual(
    reconcileClaims(dir, { alive }).map((r) => r.action),
    ['FREED_STALE']
  );
});

test(
  'a real restart during verify: the verifier stops and the claims follow its proof',
  { skip: process.platform !== 'win32' && 'job host is Windows-only', timeout: 120_000 },
  async () => {
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    const catalog = {
      steps: {
        ...CATALOG.steps,
        'hang-verify': {
          command: process.execPath,
          args: ['-e', 'setTimeout(()=>{},120000)'],
          kind: 'exit',
        },
      },
    };
    const specFile = path.join(os.tmpdir(), `victim-verify-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(
      specFile,
      JSON.stringify({
        repoRoot: repo.dir,
        slotRoot,
        item: item(repo.baseSha, {
          verify: ['hang-verify'],
          budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 },
        }),
        adapters: adapters('good'),
        catalog,
        protectedPatterns: PROTECTED,
      })
    );
    const { spawn } = await import('node:child_process');
    const victim = spawn(
      process.execPath,
      [path.join(HERE, 'test-fixtures', 'runner-victim.mjs'), specFile],
      { stdio: 'ignore' }
    );
    let cp = null;
    for (let i = 0; i < restartStartupPolls; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      cp = readCheckpoint(repo.dir, 'FEAT-TEST-01');
      if (cp && cp.phase === 'VERIFY:hang-verify' && cp.launch && cp.launch.started) break;
    }
    assert.equal(cp.phase, 'VERIFY:hang-verify', 'checkpoint points at the verify launch');
    const verifyChild = cp.launch.started.childPid;
    const verifyHost = cp.launch.hostPid;
    assert.ok(verifyChild && verifyHost);

    victim.kill();
    const { isAlive } = await import('./proc.mjs');
    for (let i = 0; i < 100 && (isAlive(verifyChild) || isAlive(verifyHost)); i += 1)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(isAlive(verifyChild), false, 'verify child stopped after the runner died');

    const repoActions = Object.fromEntries(reconcileClaims(repo.dir).map((r) => [r.id, r.action]));
    const slotActions = Object.fromEntries(reconcileClaims(slotRoot).map((r) => [r.id, r.action]));
    assert.equal(repoActions['FEAT-TEST-01'], 'FREED_STALE');
    assert.equal(slotActions[WRITER_SLOT], 'FREED_STALE');
  }
);

for (const phase of ['writer', 'verify']) {
  test(`a failure after the ${phase} launch keeps both claims and the launch on the checkpoint`, async () => {
    const { runWithTimeout } = await import('./proc.mjs');
    const runProcess = async (command, args, opts) => {
      const isVerify = args[0] === '-e' && args[1] === ANSWER_OK;
      if ((phase === 'verify') !== isVerify) return runWithTimeout(command, args, opts);
      // The launch is recorded and the host spawned, then supervision breaks
      // before any proof of stop exists.
      opts.onLaunch({
        launchId: 'fault',
        startedPath: path.join(os.tmpdir(), `never-started-${Date.now()}.json`),
        receiptPath: path.join(os.tmpdir(), `never-receipt-${Date.now()}.json`),
      });
      opts.onSpawn({ hostPid: 999_961 });
      throw new Error('simulated failure after spawn');
    };
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    await assert.rejects(
      runItem({
        repoRoot: repo.dir,
        item: item(repo.baseSha, once),
        adapters: adapters('good'),
        catalog: CATALOG,
        protectedPatterns: PROTECTED,
        workdir: repo.dir,
        slotRoot,
        runProcess,
      }),
      /simulated failure after spawn/
    );
    const cp = readCheckpoint(repo.dir, 'FEAT-TEST-01');
    assert.equal(cp.claimsKept, true);
    assert.equal(cp.launch.launchId, 'fault');
    assert.equal(cp.launch.hostPid, 999_961);
    assert.equal(claim(repo.dir, 'FEAT-TEST-01', { runId: 'x' }).ok, false, 'item claim kept');
    assert.equal(claim(slotRoot, WRITER_SLOT, { runId: 'x' }).ok, false, 'slot kept');
    // A later reconcile also keeps them: the launch has no proof of stop.
    const alive = () => false;
    assert.deepEqual(
      reconcileClaims(repo.dir, { alive }).map((r) => r.action),
      ['KEPT_LAUNCH_UNPROVEN']
    );
    assert.deepEqual(
      reconcileClaims(slotRoot, { alive }).map((r) => r.action),
      ['KEPT_LAUNCH_UNPROVEN']
    );
  });
}

test('a stale observation cannot free a claim that has a new owner', async () => {
  const { freeStaleClaim } = await import('./state.mjs');
  const { dir } = makeRepo();
  claim(dir, 'FEAT-RACE-01', { runId: 'old', pid: 999_951 });
  const observed = { runId: 'old', pid: 999_951 };
  // First reconciler frees the stale claim.
  assert.equal(freeStaleClaim(dir, 'FEAT-RACE-01', observed), true);
  // A new runner claims the item.
  assert.equal(claim(dir, 'FEAT-RACE-01', { runId: 'new', pid: process.pid }).ok, true);
  // A second reconciler acting on the same old observation must not touch it.
  assert.equal(freeStaleClaim(dir, 'FEAT-RACE-01', observed), false);
  const again = claim(dir, 'FEAT-RACE-01', { runId: 'third' });
  assert.equal(again.ok, false);
  assert.equal(again.holder.runId, 'new', 'the new owner still holds the claim');
});

test('two takeovers of the same stale reconcile lock: only the first wins', async () => {
  const { takeOverStaleLock } = await import('./state.mjs');
  const { dir } = makeRepo();
  const lockDir = path.join(dir, '.factory', 'reconcile.lock');
  fs.mkdirSync(lockDir, { recursive: true });
  const dead = { pid: 999_941, token: 'dead-token' };
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(dead));
  assert.equal(takeOverStaleLock(dir, dead), true);
  // The winner creates its own lock.
  fs.mkdirSync(lockDir);
  fs.writeFileSync(
    path.join(lockDir, 'owner.json'),
    JSON.stringify({ pid: process.pid, token: 'live' })
  );
  // The second taker, from the same stale observation, fails and leaves it alone.
  assert.equal(takeOverStaleLock(dir, dead), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')).token, 'live');
});

test('a checkpoint without a run id is not evidence for a run', () => {
  const { dir } = makeRepo();
  claim(dir, 'FEAT-NORUN-01', { runId: 'r', pid: 999_931 });
  writeCheckpoint(dir, 'FEAT-NORUN-01', { status: 'RUNNING' });
  assert.deepEqual(
    reconcileClaims(dir, { alive: () => false }).map((r) => r.action),
    ['KEPT_RUN_MISMATCH']
  );
});

for (const phase of ['writer', 'verify']) {
  test(`a ${phase} launch the supervisor confirms was never started releases the slot`, async () => {
    const { runWithTimeout } = await import('./proc.mjs');
    const runProcess = async (command, args, opts) => {
      const isVerify = args[0] === '-e' && args[1] === ANSWER_OK;
      if ((phase === 'verify') !== isVerify) return runWithTimeout(command, args, opts);
      // What proc.mjs returns when the launch record cannot be written: nothing spawned.
      opts.onLaunch({
        launchId: 'no-launch',
        startedPath: path.join(os.tmpdir(), `no-started-${Date.now()}.json`),
        receiptPath: path.join(os.tmpdir(), `no-receipt-${Date.now()}.json`),
      });
      return {
        exitCode: null,
        timedOut: false,
        stoppedVerified: true,
        launched: false,
        wallTimeMs: 0,
        pid: null,
        host: null,
        receipt: null,
        peakJobMemoryMb: null,
        error: 'LAUNCH_RECORD_FAILED: simulated',
      };
    };
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    const first = await runItem({
      repoRoot: repo.dir,
      item: item(repo.baseSha, once),
      adapters: adapters('good'),
      catalog: CATALOG,
      protectedPatterns: PROTECTED,
      workdir: repo.dir,
      slotRoot,
      runProcess,
    });
    assert.equal(first.status, Status.BLOCKED_REPAIR);
    const cp = readCheckpoint(repo.dir, 'FEAT-TEST-01');
    assert.equal(cp.claimsKept, false);
    assert.equal(cp.launch.notLaunched, true);
    // A new item in another checkout gets the machine slot.
    const next = await run('good', { id: 'FEAT-TEST-02' }, { slotRoot });
    assert.equal(next.result.status, Status.VERIFIED_LOCAL);
  });
}

async function race(specs) {
  const { spawn } = await import('node:child_process');
  const script = path.join(HERE, 'test-fixtures', 'contend.mjs');
  const runs = specs.map((spec) => {
    const file = path.join(
      os.tmpdir(),
      `contend-${process.pid}-${Math.random().toString(16).slice(2)}.json`
    );
    fs.writeFileSync(file, JSON.stringify(spec));
    const child = spawn(process.execPath, [script, file], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    return new Promise((resolve) =>
      child.on('exit', () => resolve(JSON.parse(out.trim().split('\n').pop())))
    );
  });
  return Promise.all(runs);
}

test('stress: eight real processes race for the writer slot and exactly one wins', async () => {
  for (let round = 0; round < 5; round += 1) {
    const slotRoot = newSlotRoot();
    const startAt = Date.now() + 1500;
    const results = await race(
      Array.from({ length: 8 }, () => ({ mode: 'claim', slotRoot, startAt }))
    );
    const winners = results.filter((r) => r.ok);
    assert.equal(winners.length, 1, `round ${round}: ${JSON.stringify(results)}`);
    const owner = JSON.parse(
      fs.readFileSync(path.join(slotRoot, '.factory', 'claims', WRITER_SLOT, 'owner.json'), 'utf8')
    );
    assert.equal(owner.runId, `contender-${winners[0].pid}`, 'owner file names the winner');
  }
});

test(
  'stress: two real runners from different checkouts race; one writes, the other never launches',
  { timeout: 180_000 },
  async () => {
    const slotRoot = newSlotRoot();
    const startAt = Date.now() + 2500;
    const repos = [makeRepo(), makeRepo()];
    const results = await race(
      repos.map((repo, i) => ({
        mode: 'run',
        slotRoot,
        startAt,
        run: {
          repoRoot: repo.dir,
          item: item(repo.baseSha, { id: `FEAT-RACE-0${i + 1}`, ...once }),
          adapters: adapters('slow-good'),
          catalog: CATALOG,
          protectedPatterns: PROTECTED,
        },
      }))
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [Status.VERIFIED_LOCAL, Status.WRITER_SLOT_BUSY].sort());
    for (const [i, repo] of repos.entries()) {
      const id = `FEAT-RACE-0${i + 1}`;
      const busy = results[i].status === Status.WRITER_SLOT_BUSY;
      const telemetry = readTelemetry(repo.dir);
      // The loser launched nothing: no telemetry round and no attempt directory.
      if (busy) {
        assert.equal(telemetry.length, 0, `${id} launched a writer`);
        assert.equal(fs.existsSync(path.join(repo.dir, '.factory', 'items', id)), false);
      } else {
        assert.equal(telemetry.length, 1);
        // State is well formed: the checkpoint parses and names one run.
        assert.equal(readCheckpoint(repo.dir, id).status, Status.VERIFIED_LOCAL);
      }
    }
    // The slot is free again afterwards.
    assert.equal(claim(slotRoot, WRITER_SLOT, { runId: 'after' }).ok, true);
  }
);

test('L3 and L4 items need a top-tier writer', async () => {
  const standard = { fake: { ...adapters('good').fake, tier: 'standard' } };
  for (const risk of ['L3', 'L4']) {
    const { result } = await run(null, { risk }, { adapters: standard });
    assert.equal(result.status, Status.BLOCKED_INVALID, risk);
    assert.match(result.reasons[0], /needs a top-tier writer/);
  }
  const top = { fake: { ...adapters('good').fake, tier: 'top' } };
  const { result } = await run(
    null,
    { risk: 'L3', ...once, verify: ['real-node-tests'] },
    { adapters: top }
  );
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  const lower = await run(null, { risk: 'L2', ...once }, { adapters: standard });
  assert.equal(lower.result.status, Status.VERIFIED_LOCAL);
});

test('tokens and the upstream model come from the CLI JSON, otherwise UNKNOWN', async () => {
  const withParser = { fake: { ...adapters('json-usage').fake, usageParser: 'json-usage' } };
  const parsed = await run(null, once, { adapters: withParser });
  assert.equal(parsed.result.status, Status.VERIFIED_LOCAL);
  assert.deepEqual(parsed.telemetry[0].tokens, {
    input: 120,
    output: 30,
    cacheRead: 800,
    cacheWrite: 'UNKNOWN',
  });
  assert.equal(parsed.telemetry[0].upstreamModel, 'fake-model-1');
  const noParser = await run('json-usage', once);
  assert.equal(noParser.telemetry[0].tokens, 'UNKNOWN');
  assert.equal(noParser.telemetry[0].upstreamModel, 'UNKNOWN');
});

for (const deniedRoot of ['state', 'slot']) {
  test(
    'unproven ' + deniedRoot + ' isolation blocks before reconcile, claim or launch',
    async () => {
      const { dir, baseSha } = makeRepo();
      const slotRoot = newSlotRoot();
      const deniedPath = path.join(deniedRoot === 'state' ? dir : slotRoot, '.factory');
      const result = await runItem({
        repoRoot: dir,
        item: item(baseSha),
        adapters: adapters('ok'),
        catalog: CATALOG,
        protectedPatterns: PROTECTED,
        slotRoot,
        reconcile: true,
        isolate: (root) => ({ ok: root !== deniedPath, reason: 'fixture denied' }),
        runProcess: () => assert.fail('must not dispatch'),
      });
      assert.equal(result.status, Status.BLOCKED_ISOLATION);
      assert.deepEqual(result.reasons, [deniedRoot + ' directory: fixture denied']);
      assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
      assert.equal(fs.existsSync(path.join(slotRoot, '.factory')), false);
    }
  );
}

test('a quota phrase on a failed writer is not quota evidence by itself', async () => {
  const { result } = await run('plain-quota', {
    budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 },
  });
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.match(result.failures.join(' '), /WRITER_EXIT: 1/);
});

for (const [mode, failure] of [
  ['wip', null],
  ['wip-outside', /OUT_OF_SCOPE/],
  ['wip-staged', /INDEX_CHANGED/],
  ['wip-protected', /PROTECTED_PATH/],
  ['wip-symlink', /SYMLINK/],
]) {
  test('runner-commit validates scope and index before committing: ' + mode, async () => {
    const config = adapters(mode);
    config.fake.commitByRunner = true;
    const repo = makeRepo();
    const { result, telemetry } = await run(
      mode,
      {
        allowedPaths: ['src/**', 'tests/**'],
        budget: { wallMinutes: fixtureWallMinutes, repairRounds: 0 },
      },
      { repo, adapters: config }
    );
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo.dir,
      encoding: 'utf8',
    }).trim();
    if (mode === 'wip') {
      assert.equal(result.status, Status.VERIFIED_LOCAL, JSON.stringify(result));
      assert.notEqual(head, repo.baseSha);
      assert.equal(telemetry[0].verify[0].exitCode, 0);
    } else {
      assert.equal(result.status, Status.BLOCKED_REPAIR);
      assert.match(result.failures.join(' '), failure);
      assert.equal(head, repo.baseSha);
      assert.deepEqual(telemetry[0].verify, []);
    }
  });
}

test('optional target hints put navigation before acceptance without changing scope', () => {
  const wi = item('a'.repeat(40), {
    targetHints: [{ path: 'src/answer.txt', symbol: 'answer', note: 'Read the current value.' }],
  });
  assert.deepEqual(validateWorkItem(wi), []);
  const text = buildBrief(wi, [], []);
  assert.match(text, /src\/answer\.txt :: answer/);
  assert.ok(text.indexOf('Read the current value.') < text.indexOf('Acceptance criteria:'));
  assert.match(text, /Change only these paths: src\/\*\*/);
  assert.match(text, /Do not run the full test suite/);
  assert.doesNotMatch(buildBrief(item('a'.repeat(40)), [], []), /Target hints/);
});

test('target hints reject traversal, multiline text, unbounded entries and extra fields', () => {
  const hint = { path: 'src/answer.txt', symbol: 'answer', note: 'Read.' };
  for (const targetHints of [
    [{ ...hint, path: '../answer.txt' }],
    [{ ...hint, path: 'C:/answer.txt' }],
    [{ ...hint, note: 'Line one\nLine two' }],
    [{ ...hint, note: 'x'.repeat(181) }],
    [{ ...hint, command: 'unexpected' }],
    Array(7).fill(hint),
  ]) {
    assert.match(validateWorkItem(item('a'.repeat(40), { targetHints })).join(' '), /targetHints/);
  }
});

test('writerProfile is restricted to a single named native Codex home', () => {
  const baseSha = 'a'.repeat(40);
  const writer = { adapter: 'codex' };
  assert.deepEqual(validateWorkItem(item(baseSha, { writer, writerProfile: 'codex-5' })), []);
  for (const overrides of [
    { writer, writerProfile: '../codex-1' },
    { writer, writerProfile: 'codex-6' },
    { writer, writerProfile: 'all' },
    { writerProfile: 'codex-1' },
    { writer: { ...writer, profile: 'codex-2' }, writerProfile: 'codex-1' },
  ]) {
    assert.match(validateWorkItem(item(baseSha, overrides)).join(' '), /writerProfile/);
  }
  assert.equal(buildEnv({ CODEX_HOME: 'host' }, { Codex_Home: 'extra' }).CODEX_HOME, undefined);
});

for (const profile of [undefined, 'codex-1']) {
  test(`Codex requires an explicit pool writerProfile (writer.profile=${profile})`, async (t) => {
    const repo = makeRepo();
    const slotRoot = newSlotRoot();
    t.after(() => {
      fs.rmSync(repo.dir, { recursive: true, force: true });
      fs.rmSync(slotRoot, { recursive: true, force: true });
    });

    let launches = 0;
    const { result, telemetry } = await run(
      'good',
      { writer: { adapter: 'codex', profile }, ...once },
      {
        repo,
        slotRoot,
        adapters: { codex: adapters('good').fake },
        runProcess: () => {
          launches++;
          return { launched: false, stoppedVerified: true, exitCode: null };
        },
      }
    );
    assert.equal(launches, 0);
    assert.equal(result.status, Status.BLOCKED_INVALID);
    assert.match(result.reasons.join(' '), /writerProfile/);
    assert.deepEqual(telemetry, []);
    assert.equal(fs.existsSync(path.join(repo.dir, '.factory')), false);
    assert.deepEqual(fs.readdirSync(slotRoot), []);
  });
}

test('a missing or unverified profile blocks without dispatching or repairing permissions', async () => {
  const { dir, baseSha } = makeRepo();
  const root = path.join(os.tmpdir(), 'missing-' + path.basename(dir));
  const result = await runItem({
    repoRoot: dir,
    item: item(baseSha, { writer: { adapter: 'codex' }, writerProfile: 'codex-1' }),
    adapters: { codex: adapters('good').fake },
    catalog: CATALOG,
    protectedPatterns: PROTECTED,
    workdir: dir,
    slotRoot: newSlotRoot(),
    profileRoot: root,
    runProcess: () => assert.fail('writer must not run with missing ACL'),
  });
  assert.equal(result.status, Status.BLOCKED_ISOLATION);
  assert.equal(fs.existsSync(root), false);
  assert.equal(fs.existsSync(path.join(dir, '.factory')), false);
});

test('the selected Codex home reaches only the writer and remains pinned after restart', async () => {
  const { dir, baseSha } = makeRepo();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-codex-profiles-'));
  for (const target of [root, path.join(root, 'codex-1'), path.join(root, 'codex-2')])
    assert.equal(makePrivateDir(target).ok, true);

  const calls = [];
  const common = {
    repoRoot: dir,
    adapters: {
      codex: { ...adapters('good').fake, env: { FAKE_MODE: 'good', Codex_Home: 'wrong' } },
    },
    catalog: CATALOG,
    protectedPatterns: PROTECTED,
    workdir: dir,
    slotRoot: newSlotRoot(),
    profileRoot: root,
    env: { ...process.env, CODEX_HOME: 'wrong' },
    runProcess: (command, args, options) => {
      const writer = args.includes(FAKE);
      calls.push({ writer, home: options.env.CODEX_HOME });
      assert.equal(options.env.Codex_Home, undefined);
      if (writer) {
        assert.deepEqual(args.slice(0, 2), ['-c', 'cli_auth_credentials_store=file']);
        args = args.slice(2); // The fixture is Node, not the native Codex executable.
      }
      return runWithTimeout(command, args, options);
    },
  };
  const writer = { adapter: 'codex' };
  const first = await runItem({
    ...common,
    item: item(baseSha, { writer, writerProfile: 'codex-1' }),
  });
  assert.equal(first.status, Status.VERIFIED_LOCAL, JSON.stringify(first));
  assert.deepEqual(calls, [
    { writer: true, home: path.join(root, 'codex-1') },
    { writer: false, home: undefined },
  ]);
  assert.equal(readCheckpoint(dir, 'FEAT-TEST-01').writerProfile, 'codex-1');

  const changed = await runItem({
    ...common,
    item: item(baseSha, { writer, writerProfile: 'codex-2' }),
  });
  assert.equal(changed.status, Status.BLOCKED_INVALID);
  assert.equal(calls.length, 2);
  assert.equal(readCheckpoint(dir, 'FEAT-TEST-01').writerProfile, 'codex-1');
});

test('every round asks for the risk level model and effort; a missing choice launches nothing', async () => {
  const tiers = {
    adapters: {
      fake: {
        efforts: ['low', 'medium'],
        top: { model: 'm-top', effort: 'medium' },
        risks: {
          L1: { model: 'm-small', effort: 'low' },
          L3: { model: 'm-small', effort: 'low' },
        },
      },
    },
  };
  const fake = adapters('always-wrong').fake;
  const withModel = {
    fake: {
      ...fake,
      tier: 'top',
      args: [...fake.args, '--model', '{model}', '--effort', '{effort}'],
    },
  };
  const writerArgs = [];
  const runProcess = (command, args, opts) => {
    if (opts.logFile?.endsWith('writer.log')) writerArgs.push(args.slice(1));
    return runWithTimeout(command, args, opts);
  };
  const { result, telemetry } = await run(
    null,
    {},
    { adapters: withModel, modelTiers: tiers, runProcess }
  );
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  // Failed rounds do not change the model: there is no escalation.
  assert.deepEqual(writerArgs, Array(3).fill(['--model', 'm-small', '--effort', 'low']));
  assert.deepEqual(
    telemetry.map((t) => [t.requestedModel, t.requestedEffort]),
    Array(3).fill(['m-small', 'low'])
  );

  for (const [risk, reason] of [
    ['L2', /no L2 model and effort/],
    ['L3', /must use the top model/],
  ]) {
    writerArgs.length = 0;
    const blocked = await run(
      null,
      { risk },
      { adapters: withModel, modelTiers: tiers, runProcess }
    );
    assert.equal(blocked.result.status, Status.BLOCKED_INVALID, risk);
    assert.match(blocked.result.reasons[0], reason);
    assert.equal(writerArgs.length, 0);
  }
});

// The machine running the factory may have no Git identity at all.
async function runWithoutGitIdentity(prepare, ambient = {}) {
  const repo = makeRepo();
  for (const key of ['user.name', 'user.email'])
    execFileSync('git', ['config', '--unset', key], { cwd: repo.dir });
  prepare?.(repo);
  const emptyConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'no-git-id-')), 'config');
  fs.writeFileSync(emptyConfig, '');
  const vars = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', ...ambient };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    const config = adapters('wip');
    config.fake.commitByRunner = true;
    return { repo, ...(await run('wip', once, { repo, adapters: config })) };
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
}

test('the runner commits with its own identity on a machine without one', async () => {
  const { repo, result } = await runWithoutGitIdentity();
  assert.equal(result.status, Status.VERIFIED_LOCAL, JSON.stringify(result));
  const author = execFileSync('git', ['log', '-1', '--format=%an <%ae>'], {
    cwd: repo.dir,
    encoding: 'utf8',
  }).trim();
  assert.equal(author, 'ShipDe Factory Runner <factory-runner@shipde.invalid>');
  // The repository's own configuration is left untouched.
  assert.throws(() =>
    execFileSync('git', ['config', 'user.name'], { cwd: repo.dir, stdio: 'ignore' })
  );
});

test('a commit hook still runs, and its rejection is reported without Git output', async () => {
  const canary = 'hook-output-canary-do-not-print';
  const { result } = await runWithoutGitIdentity((repo) => {
    const hook = path.join(repo.dir, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho ' + canary + ' >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
  });
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.deepEqual(result.failures, ['RUNNER_COMMIT_FAILED: git commit exit 1']);
  assert.ok(!JSON.stringify(result).includes(canary));
});

test('ambient Git author and committer variables do not replace the runner identity', async () => {
  const ambient = {
    GIT_AUTHOR_NAME: 'Ambient Author',
    GIT_AUTHOR_EMAIL: 'ambient-author@example.invalid',
    GIT_COMMITTER_NAME: 'Ambient Committer',
    GIT_COMMITTER_EMAIL: 'ambient-committer@example.invalid',
  };
  const { repo, result } = await runWithoutGitIdentity(undefined, ambient);
  assert.equal(result.status, Status.VERIFIED_LOCAL, JSON.stringify(result));
  const people = execFileSync('git', ['log', '-1', '--format=%an <%ae>|%cn <%ce>'], {
    cwd: repo.dir,
    encoding: 'utf8',
  }).trim();
  const runner = 'ShipDe Factory Runner <factory-runner@shipde.invalid>';
  assert.equal(people, runner + '|' + runner);
  for (const key of Object.keys(ambient)) assert.equal(process.env[key], undefined, key);
});

test('a rejecting hook runs but its output never reaches the runner process output', () => {
  const canary = 'hook-output-canary-must-stay-private';
  const repo = makeRepo();
  const hook = path.join(repo.dir, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(
    hook,
    ['#!/bin/sh', 'echo ' + canary, 'echo ' + canary + ' >&2', 'exit 1', ''].join('\n')
  );
  fs.chmodSync(hook, 0o755);
  fs.writeFileSync(path.join(repo.dir, 'src', 'answer.txt'), 'ok\n');
  const gateUrl = new URL('./gate.mjs', import.meta.url).href;
  // A separate process, so anything Git or the hook writes to inherited stdio is captured here.
  const probe = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'const { commitWriterChanges } = await import(process.argv[1]);' +
        'const [dir, base] = process.argv.slice(2);' +
        "const item = { id: 'FEAT-TEST-01', baseSha: base, allowedPaths: ['src/**'] };" +
        'console.log(JSON.stringify(commitWriterChanges(dir, base, item, [])));',
      gateUrl,
      repo.dir,
      repo.baseSha,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout.trim()), ['RUNNER_COMMIT_FAILED: git commit exit 1']);
  assert.ok(!probe.stdout.includes(canary) && !probe.stderr.includes(canary), 'hook output leaked');
  // The hook did run: nothing was committed.
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repo.dir,
    encoding: 'utf8',
  }).trim();
  assert.equal(head, repo.baseSha);
});
