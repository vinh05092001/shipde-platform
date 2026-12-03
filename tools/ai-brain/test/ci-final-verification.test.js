'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { deriveInfraFreeCommand, toBunCommand } = require('../verification-split');
const { runVerificationCommand, measureFailBefore } = require('../orchestrate/writer-loop');
const ci = require('../ci-gate');

const SHA = 'a'.repeat(40);
const cfg = {
  infraDependentScripts: ['test', 'test:e2e'],
  infraFreeSupplements: ['contract:check', 'missing-script'],
};
const scripts = { 'contract:check': 'x', lint: 'x', test: 'x' };

test('infra-dependent scripts are deferred, free ones kept, supplements only if present', () => {
  const r = deriveInfraFreeCommand(
    'bun run db:generate && bun run lint && bun run typecheck && bun run test && bun run test:e2e',
    { config: cfg, scripts }
  );
  assert.equal(
    r.command,
    'bun run db:generate && bun run lint && bun run typecheck && bun run contract:check'
  );
  assert.deepEqual(r.deferred, ['test', 'test:e2e']);
  assert.deepEqual(r.added, ['contract:check']);
});

test('work items written with pnpm script calls are split the same way and run on Bun', () => {
  const r = deriveInfraFreeCommand('pnpm lint && pnpm run test && pnpm test:e2e', {
    config: cfg,
    scripts,
  });
  // TASK-AI-270 review mq1: a Bun-only worker has no pnpm, so a kept pnpm segment
  // would fail before lint runs.
  assert.equal(r.command, 'bun run lint && bun run contract:check');
  assert.deepEqual(r.deferred, ['test', 'test:e2e']);
  assert.deepEqual(r.added, ['contract:check']);
});

test('TASK-AI-270: every pnpm form a work item uses becomes its Bun equivalent', () => {
  const cases = [
    ['pnpm lint', 'bun run lint'],
    ['pnpm run typecheck', 'bun run typecheck'],
    ['pnpm test', 'bun run test'],
    ['pnpm test:e2e --workers=1', 'bun run test:e2e --workers=1'],
    ['pnpm --filter @shipde/api typecheck', 'bun run --filter @shipde/api typecheck'],
    ['pnpm -F @shipde/web run lint', 'bun run --filter @shipde/web lint'],
    ['pnpm --filter=@shipde/api test', 'bun run --filter=@shipde/api test'],
    ['pnpm -r build', "bun run --filter '*' build"],
    ['pnpm -C apps/web lint', 'bun run --cwd apps/web lint'],
    ['pnpm install --frozen-lockfile', 'bun install --frozen-lockfile'],
    ['pnpm i', 'bun install'],
    ['pnpm add -D x', 'bun add -D x'],
    ['pnpm exec oxlint src', 'bun run oxlint src'],
    ['pnpm dlx tsx x.ts', 'bun x.ts'],
    ['pnpm dlx prettier --check .', 'bunx prettier --check .'],
    ['pnpm vitest run a.test.ts', 'bun run vitest run a.test.ts'],
    ['bun run lint', 'bun run lint'],
    ['bun test ./x.test.js', 'bun test ./x.test.js'],
    ['python3 scripts/validate_docs.py', 'python3 scripts/validate_docs.py'],
  ];
  for (const [from, to] of cases) assert.equal(toBunCommand(from), to, from);
  assert.equal(
    toBunCommand('pnpm lint && pnpm typecheck || pnpm test; pnpm run format:check'),
    'bun run lint && bun run typecheck || bun run test; bun run format:check'
  );
});

function workspaceFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-ws-'));
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'root', workspaces: ['apps/*', 'packages/*'] })
  );
  for (const [dir, name] of [
    ['apps/api', '@shipde/api'],
    ['packages/testkit', '@shipde/testkit'],
  ]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify({ name }));
  }
  return root;
}

test('TASK-AI-270 mq2: node-only executables (tsx, node --test, npx) become their Bun form', () => {
  const root = workspaceFixture();
  try {
    const cases = [
      // FEAT-ADR-02 verification command, written before the migration.
      [
        'pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-address-mapping/carrier-address-mapping.unit.spec.ts',
        'bun --cwd=apps/api test ./src/carrier-address-mapping/carrier-address-mapping.unit.spec.ts',
      ],
      [
        'pnpm -F @shipde/testkit exec tsx --test src/database.test.ts src/notifications-migration.test.ts',
        'bun --cwd=packages/testkit test ./src/database.test.ts ./src/notifications-migration.test.ts',
      ],
      [
        'pnpm --filter=@shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/a.spec.ts',
        'bun --cwd=apps/api test ./src/a.spec.ts',
      ],
      ['pnpm -C apps/api exec tsx src/x.ts', 'bun --cwd=apps/api src/x.ts'],
      ['pnpm exec tsx scripts/run.ts --flag', 'bun scripts/run.ts --flag'],
      ['tsx src/worker.test.ts', 'bun src/worker.test.ts'],
      [
        'tsx --env-file-if-exists=.env src/addresses/reference-cli.ts',
        'bun --env-file=.env src/addresses/reference-cli.ts',
      ],
      [
        'tsx --tsconfig tsconfig.build.json src/a.ts',
        'bun --tsconfig-override=tsconfig.build.json src/a.ts',
      ],
      ['node --test tools/ai-brain/test/a.test.js', 'bun test ./tools/ai-brain/test/a.test.js'],
      // Review mq10: a test-name filter is a flag, not a spec path, and its quoted value stays whole.
      [
        'node --test --test-name-pattern="MERGED without a merge commit is an error" tools/ai-brain/test/reconcile.test.js',
        'bun test --test-name-pattern="MERGED without a merge commit is an error" ./tools/ai-brain/test/reconcile.test.js',
      ],
      // Review mq11: an operator inside quotes belongs to the word, not the command line.
      [
        'node --test --test-name-pattern="MERGED|CLEANED" tools/ai-brain/test/reconcile.test.js',
        'bun test --test-name-pattern="MERGED|CLEANED" ./tools/ai-brain/test/reconcile.test.js',
      ],
      ['node --import tsx --test ./a.spec.ts', 'bun test ./a.spec.ts'],
      ['node scripts/run-test-manifest.mjs', 'bun scripts/run-test-manifest.mjs'],
      ['npx tsx --test a.spec.ts', 'bun test ./a.spec.ts'],
      ['npx --yes oxlint src', 'bunx oxlint src'],
      ['node -e "process.exit(0)"', 'bun -e "process.exit(0)"'],
      ['npm test', 'bun run test'],
      ['npm run lint -- --fix', 'bun run lint -- --fix'],
      ['npm ci', 'bun install'],
      ['pnpm exec oxlint src', 'bun run oxlint src'],
    ];
    for (const [from, to] of cases) {
      const out = toBunCommand(from, { cwd: root });
      assert.equal(out, to, from);
      assert.doesNotMatch(out, /\b(?:pnpm|tsx|npx)\b|(?:^|\s)node\s/, from);
    }
    assert.equal(
      toBunCommand('pnpm lint && pnpm --filter @shipde/api exec tsx --test src/a.spec.ts', {
        cwd: root,
      }),
      'bun run lint && bun --cwd=apps/api test ./src/a.spec.ts'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TASK-AI-270 mq2: a node-only executable without a Bun form fails loudly, never passes through', () => {
  const root = workspaceFixture();
  try {
    for (const command of [
      'ts-node src/a.ts',
      'pnpm exec ts-node src/a.ts',
      'nodemon src/main.ts',
      'npm --version',
      'node --test -e x',
      'tsx watch src/main.ts',
      'node --inspect src/a.js',
      'node --loader ts-node/esm src/a.ts',
      'pnpm --filter @shipde/missing exec tsx --test src/a.spec.ts',
      'pnpm -r exec tsx --test src/a.spec.ts',
      'pnpm lint && pnpm exec ts-node x.ts',
    ]) {
      assert.throws(
        () => toBunCommand(command, { cwd: root }),
        { code: 'NODE_ONLY_COMMAND' },
        command
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TASK-AI-270 mq2: the writer loop reports a node-only verification command instead of running it', () => {
  const calls = [];
  const r = runVerificationCommand(
    { id: 'X-1', verification: { command: 'pnpm lint && pnpm exec ts-node x.ts' } },
    { cwd: os.tmpdir(), spawnSync: spawnRecorder(calls) }
  );
  assert.equal(calls.length, 0);
  assert.equal(r.pass, false);
  assert.equal(r.cause, 'VERIFICATION_NODE_ONLY_COMMAND');
  assert.match(r.detail, /NODE_ONLY_COMMAND/);
});

function spawnRecorder(calls) {
  return (command, opts) => {
    calls.push(typeof command === 'string' ? command : String(command));
    return { status: 1, stdout: '', stderr: 'stop' };
  };
}

test('TASK-AI-270: the writer loop executes Bun, never pnpm, for a pnpm work item', () => {
  for (const extra of [{ workerRoot: os.tmpdir() }, { cwd: os.tmpdir() }]) {
    const calls = [];
    runVerificationCommand(
      { id: 'X-1', verification: { command: 'pnpm lint && pnpm run typecheck' } },
      { ...extra, spawnSync: spawnRecorder(calls) }
    );
    assert.equal(calls.length, 1);
    assert.doesNotMatch(calls[0], /\bpnpm\b/);
    assert.match(calls[0], /^bun run lint && bun run typecheck/);
  }
});

test('TASK-AI-270: the fail-before measurement runs the Bun form of the command', () => {
  const calls = [];
  const check = (command, args) => {
    calls.push([command, args]);
    if (command === 'git' && args.includes('archive')) {
      fs.writeFileSync(args[args.indexOf('--output') + 1], '');
      return { status: 0, stdout: '' };
    }
    if (command === 'git' && args.includes('diff')) return { status: 0, stdout: 'a.test.js\0' };
    if (command === 'git' && args.includes('show')) return { status: 0, stdout: Buffer.from('x') };
    return { status: 0, stdout: '' };
  };
  measureFailBefore(os.tmpdir(), 'a'.repeat(40), 'b'.repeat(40), 'pnpm test', { spawnSync: check });
  const ran = calls.filter(
    ([c, a]) => c !== 'git' && c !== 'tar' && Array.isArray(a) && a.length === 0
  );
  assert.equal(ran.length, 1, JSON.stringify(calls.map((c) => c[0])));
  assert.equal(ran[0][0], 'bun run test');
});

test("bare `bun test` is Bun's own test runner, not the test script, and is kept", () => {
  const r = deriveInfraFreeCommand('bun run lint && bun test', { config: cfg, scripts });
  assert.equal(r.command, 'bun run lint && bun test');
  assert.deepEqual(r.deferred, []);
  assert.deepEqual(r.added, []);
});

test('a command with nothing to defer is unchanged', () => {
  const r = deriveInfraFreeCommand('bun run lint && bun run contract:check', {
    config: cfg,
    scripts,
  });
  assert.equal(r.command, 'bun run lint && bun run contract:check');
  assert.deepEqual(r.deferred, []);
  assert.deepEqual(r.added, []);
});

test('the shipped config defers DB-dependent suites', () => {
  const r = deriveInfraFreeCommand('bun run lint && bun run test', { scripts });
  assert.ok(r.deferred.includes('test'));
});

function gh(rollup, head = SHA, logText = 'FAIL: storage down') {
  return (args) => {
    if (args[0] === 'pr') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ headRefOid: head, statusCheckRollup: rollup }),
        stderr: '',
      };
    }
    if (args[0] === 'run') return { exitCode: 0, stdout: logText, stderr: '' };
    return { exitCode: 1, stdout: '', stderr: 'unexpected' };
  };
}

test('CI green on the exact SHA passes; red fails with the job log; pending/none never pass', () => {
  const ok = [
    { name: 'contract', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'application-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(ok) }).state, 'PASS');

  const bad = [
    {
      name: 'contract',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      detailsUrl: 'https://github.com/o/r/actions/runs/123/job/9',
    },
  ];
  const r = ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(bad) });
  assert.equal(r.state, 'FAIL');
  assert.match(r.log, /storage down/);

  assert.equal(
    ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh([{ name: 'v', status: 'IN_PROGRESS' }]) })
      .state,
    'PENDING'
  );
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh([]) }).state, 'MISSING');
  assert.equal(
    ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(ok, 'b'.repeat(40)) }).state,
    'HEAD_MOVED'
  );
});

test('missing required checks or SKIPPED/NEUTRAL checks fail closed', () => {
  // A sole unrelated success returns PENDING, not PASS
  const unrelated = [{ name: 'unrelated-job', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(unrelated) }).state, 'PENDING');

  // One required check missing returns PENDING
  const partial = [{ name: 'contract', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(partial) }).state, 'PENDING');

  // SKIPPED check returns FAIL
  const skipped = [
    { name: 'contract', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'application-gate', status: 'COMPLETED', conclusion: 'SKIPPED' },
  ];
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(skipped) }).state, 'FAIL');

  // NEUTRAL check returns FAIL
  const neutral = [
    { name: 'contract', status: 'COMPLETED', conclusion: 'NEUTRAL' },
    { name: 'application-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  assert.equal(ci.evaluateCi({ sha: SHA, prNumber: 1, ghRunner: gh(neutral) }).state, 'FAIL');
});

test('awaitCi polls until terminal and times out as not-pass', async () => {
  let n = 0;
  const runner = (args) => {
    if (args[0] !== 'pr') return { exitCode: 1, stdout: '', stderr: '' };
    n += 1;
    const roll =
      n < 3
        ? [{ name: 'contract', status: 'IN_PROGRESS' }]
        : [
            { name: 'contract', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { name: 'application-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
          ];
    return {
      exitCode: 0,
      stdout: JSON.stringify({ headRefOid: SHA, statusCheckRollup: roll }),
      stderr: '',
    };
  };
  const done = await ci.awaitCi({
    sha: SHA,
    prNumber: 1,
    ghRunner: runner,
    sleep: async () => {},
    pollIntervalMs: 1,
    timeoutMs: 1000,
  });
  assert.equal(done.state, 'PASS');

  let t = 0;
  const stuck = await ci.awaitCi({
    sha: SHA,
    prNumber: 1,
    ghRunner: gh([{ name: 'v', status: 'QUEUED' }]),
    sleep: async () => {
      t += 10;
    },
    now: () => t,
    pollIntervalMs: 1,
    timeoutMs: 25,
  });
  assert.equal(stuck.state, 'PENDING');
  assert.equal(stuck.timedOut, true);
});

test('a recorded CI failure feeds repair findings only for that exact SHA and redacts bearer credentials', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-gate-'));
  try {
    const rawLog =
      'Error: Bearer sk-mysecretkey12345678 failed to authenticate token=ghp_secrettoken99999999';
    ci.writeCiFailure(dir, 'FEAT-X-01', { sha: SHA, failed: ['verify'], log: rawLog });
    const f = ci.ciFindingsFor(dir, 'FEAT-X-01', SHA);
    assert.equal(f.length, 1);
    assert.equal(f[0].id, 'CI_FAILED');
    assert.doesNotMatch(f[0].detail, /sk-mysecretkey/);
    assert.doesNotMatch(f[0].detail, /ghp_secrettoken/);
    assert.match(f[0].detail, /\[REDACTED_SECRET\]/);

    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'ci-failure-FEAT-X-01.json'), 'utf8'));
    assert.doesNotMatch(saved.log, /sk-mysecretkey/);
    assert.doesNotMatch(saved.log, /ghp_secrettoken/);
    assert.match(saved.log, /\[REDACTED_SECRET\]/);

    assert.deepEqual(ci.ciFindingsFor(dir, 'FEAT-X-01', 'c'.repeat(40)), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
