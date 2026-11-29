import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEnv, runItem, Status, WRITER_SLOT } from './runner.mjs';
import { claim, readCheckpoint, reconcileClaims, writeCheckpoint } from './state.mjs';
import { validateWorkItem } from './workitem.mjs';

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
    budget: { wallMinutes: 1, repairRounds: 2 },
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
      quotaPattern: 'usage limit reached',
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

async function run(mode, overrides, extra = {}) {
  const repo = extra.repo ?? makeRepo();
  const result = await runItem({
    repoRoot: repo.dir,
    item: item(repo.baseSha, overrides),
    adapters: extra.adapters ?? adapters(mode),
    catalog: CATALOG,
    protectedPatterns: PROTECTED,
    workdir: repo.dir,
    env: extra.env ?? process.env,
  });
  return { dir: repo.dir, result, telemetry: readTelemetry(repo.dir) };
}

const once = { budget: { wallMinutes: 1, repairRounds: 0 } };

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

test('a quota message stops with BLOCKED_QUOTA and an unknown retry time', async () => {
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

test('one writer slot for the whole machine: a second item waits', async () => {
  const repo = makeRepo();
  claim(repo.dir, WRITER_SLOT, { runId: 'other-run', pid: process.pid });
  const { result } = await run('good', { id: 'FEAT-TEST-02' }, { repo });
  assert.equal(result.status, Status.WRITER_SLOT_BUSY);
  // The item claim was released so the item can run once the slot is free.
  assert.equal(claim(repo.dir, 'FEAT-TEST-02', { runId: 'later' }).ok, true);
});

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
  claim(dir, WRITER_SLOT, { runId: 'r4', pid: 999_994 });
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
