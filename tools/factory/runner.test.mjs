import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runItem, Status } from './runner.mjs';
import { claim, readCheckpoint, reconcileClaims, writeCheckpoint } from './state.mjs';
import { validateWorkItem } from './workitem.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'test-fixtures', 'fake-writer.mjs');
const PROTECTED = JSON.parse(
  fs.readFileSync(path.join(HERE, 'protected-paths.json'), 'utf8')
).protected;

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-test-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'factory-test@example.invalid');
  git('config', 'user.name', 'Factory Test');
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.factory/\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'answer.txt'), 'todo\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { dir, baseSha: git('rev-parse', 'HEAD') };
}

function item(baseSha, overrides = {}) {
  return {
    id: 'FEAT-TEST-01',
    goal: 'Write ok into src/answer.txt',
    baseSha,
    risk: 'L1',
    allowedPaths: ['src/**'],
    acceptanceCriteria: [{ id: 'AC-1', text: 'src/answer.txt contains ok' }],
    verify: [
      {
        name: 'answer-is-ok',
        command: process.execPath,
        args: [
          '-e',
          "process.exit(require('fs').readFileSync('src/answer.txt','utf8').trim()==='ok'?0:1)",
        ],
      },
    ],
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

async function run(mode, overrides) {
  const { dir, baseSha } = makeRepo();
  const result = await runItem({
    repoRoot: dir,
    item: item(baseSha, overrides),
    adapters: adapters(mode),
    protectedPatterns: PROTECTED,
    workdir: dir,
  });
  const telemetry = fs
    .readFileSync(path.join(dir, '.factory', 'telemetry.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  return { dir, result, telemetry };
}

test('a correct first round is VERIFIED_LOCAL with full telemetry', async () => {
  const { dir, result, telemetry } = await run('good');
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  assert.equal(result.repairRounds, 0);
  assert.equal(telemetry.length, 1);
  const t = telemetry[0];
  assert.equal(t.firstPass, true);
  assert.equal(t.sha, result.sha);
  assert.equal(t.tokens, 'UNKNOWN');
  for (const key of ['wallTimeMs', 'minFreeMemMb', 'writerExitCode', 'founderMinutes'])
    assert.ok(key in t, key);
  assert.equal(readCheckpoint(dir, 'FEAT-TEST-01').published, false);
});

test('a failing round is repaired with the failure fed back', async () => {
  const { dir, result, telemetry } = await run('fail-then-fix');
  assert.equal(result.status, Status.VERIFIED_LOCAL);
  assert.equal(result.repairRounds, 1);
  assert.deepEqual(
    telemetry.map((t) => t.status),
    ['GATE_FAILED', Status.VERIFIED_LOCAL]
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

test('a change outside allowedPaths fails the gate', async () => {
  const { result } = await run('outside', { budget: { wallMinutes: 1, repairRounds: 0 } });
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.ok(result.failures.includes('OUT_OF_SCOPE: other/elsewhere.txt'));
});

test('a change to a protected path fails even when it is in scope', async () => {
  const { result } = await run('protected', {
    allowedPaths: ['src/**', 'tests/**'],
    budget: { wallMinutes: 1, repairRounds: 0 },
  });
  assert.ok(result.failures.some((f) => f.startsWith('PROTECTED_PATH: tests/holdout/cheat.txt')));
});

test('a quota message stops with BLOCKED_QUOTA and an unknown retry time', async () => {
  const { result } = await run('quota');
  assert.equal(result.status, Status.BLOCKED_QUOTA);
  assert.equal(result.retryAt, 'UNKNOWN');
});

test('a hung writer is killed at the wall-time budget and verified stopped', async () => {
  const { result, telemetry } = await run('hang', {
    budget: { wallMinutes: 0.05, repairRounds: 0 },
  });
  assert.equal(telemetry[0].writerTimedOut, true);
  assert.equal(telemetry[0].writerStopVerified, true);
  assert.equal(result.status, Status.BLOCKED_REPAIR);
  assert.ok(result.failures.some((f) => f.startsWith('NO_CHANGES')));
});

test('an invalid work item is refused before anything runs', async () => {
  const { dir, baseSha } = makeRepo();
  const result = await runItem({
    repoRoot: dir,
    item: item(baseSha, { allowedPaths: ['../outside/**'] }),
    adapters: adapters('good'),
    protectedPatterns: PROTECTED,
    workdir: dir,
  });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.ok(!fs.existsSync(path.join(dir, '.factory', 'telemetry.jsonl')));
});

test('an adapter not verified by a pilot is refused', async () => {
  const { dir, baseSha } = makeRepo();
  const unverified = { fake: { ...adapters('good').fake, verified: false } };
  const result = await runItem({
    repoRoot: dir,
    item: item(baseSha),
    adapters: unverified,
    protectedPatterns: PROTECTED,
    workdir: dir,
  });
  assert.equal(result.status, Status.BLOCKED_INVALID);
  assert.match(result.reasons[0], /not been verified/);
});

test('the writer receives the allowed paths for the scope hook', async () => {
  const { dir, baseSha } = makeRepo();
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
  await runItem({
    repoRoot: dir,
    item: item(baseSha, { budget: { wallMinutes: 1, repairRounds: 0 } }),
    adapters: probe,
    protectedPatterns: PROTECTED,
    workdir: dir,
  });
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'answer.txt'), 'utf8'), '["src/**"]');
});

test('only one runner can claim an item', () => {
  const { dir } = makeRepo();
  assert.equal(claim(dir, 'FEAT-TEST-01', { runId: 'a' }).ok, true);
  const second = claim(dir, 'FEAT-TEST-01', { runId: 'b' });
  assert.equal(second.ok, false);
  assert.equal(second.holder.runId, 'a');
});

test('after a restart a dead owner is freed and the attempt marked INTERRUPTED', () => {
  const { dir } = makeRepo();
  claim(dir, 'FEAT-TEST-01', { runId: 'dead', pid: 999_999 });
  writeCheckpoint(dir, 'FEAT-TEST-01', { id: 'FEAT-TEST-01', status: Status.RUNNING, attempt: 1 });
  claim(dir, 'FEAT-LIVE-01', { runId: 'live', pid: process.pid });

  const results = reconcileClaims(dir, { alive: (pid) => pid === process.pid });
  const byId = Object.fromEntries(results.map((r) => [r.id, r.action]));
  assert.equal(byId['FEAT-TEST-01'], 'FREED_STALE');
  assert.equal(byId['FEAT-LIVE-01'], 'KEPT_LIVE');
  assert.equal(readCheckpoint(dir, 'FEAT-TEST-01').status, Status.INTERRUPTED);
  assert.equal(claim(dir, 'FEAT-TEST-01', { runId: 'new' }).ok, true);
});

test('work item validation names each problem', () => {
  const errors = validateWorkItem({
    id: 'bad',
    goal: 'x',
    risk: 'L9',
    budget: { wallMinutes: 0, repairRounds: 3 },
  });
  for (const fragment of [
    'id must',
    'goal is too short',
    'baseSha',
    'risk must',
    'allowedPaths',
    'verify',
    'writer.adapter',
    'wallMinutes',
    'repairRounds',
  ])
    assert.ok(
      errors.some((e) => e.includes(fragment)),
      fragment
    );
});
