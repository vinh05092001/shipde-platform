// TASK-AI-263: documentation that no test reads does not force the full local test run.
// Kept apart from task-ai-162-prepush-check.test.js, which is already over the size limit.
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test, before } = require('node:test');

let runChecks;
let isIgnorableDoc;
let isConfigFile;
before(async () => {
  ({ runChecks, isIgnorableDoc, isConfigFile } =
    await import('../../../scripts/ai/prepush-check.mjs'));
});

const base = 'b'.repeat(40);
const register = 'docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv';
const workItem = 'docs/product-spec/work-items/TASK-AI-263.md';
const ignore = [
  '--changed-files-ignore-pattern *.md',
  '--changed-files-ignore-pattern docs/**/*.md',
  `--changed-files-ignore-pattern ${register}`,
].join(' ');
const committed = `git diff --name-only --no-renames -z ${base} HEAD`;
const narrowProbe = `pnpm --filter ...[${base}] ${ignore} list --depth -1 --json`;
const plainProbe = `pnpm --filter ...[${base}] list --depth -1 --json`;
const turboFor = (...names) =>
  `pnpm exec turbo run test test:audit ${names.map((n) => `--filter=${n}`).join(' ')}`;
const turboRun = turboFor('@shipde/api', '@shipde/config', '@shipde/testkit');
const turboProbe = `${turboRun} --dry-run=json`;
const api = { name: '@shipde/api', path: join(process.cwd(), 'apps/api') };
const turboTasks = (...packages) => ({
  status: 0,
  stdout: JSON.stringify({
    tasks: [...packages, '@shipde/testkit'].map((pkg) => ({
      task: 'test',
      package: pkg,
      command: 'node test.js',
    })),
  }),
});

function fixture(files, overrides = {}, env = {}, cwd = process.cwd()) {
  const calls = [];
  const lines = [];
  const run = (command, args) => {
    const name = [command, ...args].join(' ');
    calls.push(name);
    if (Object.hasOwn(overrides, name)) {
      if (overrides[name] instanceof Error) throw overrides[name];
      return overrides[name];
    }
    if (args[0] === 'merge-base') return { status: 0, stdout: base };
    if (name === committed) return { status: 0, stdout: files.map((f) => `${f}\0`).join('') };
    if (name === narrowProbe || name === plainProbe) {
      return { status: 0, stdout: JSON.stringify([api]) };
    }
    if (name === turboProbe) return turboTasks('@shipde/api');
    return { status: 0, stdout: '' };
  };
  const saved = { ...process.env };
  delete process.env.SHIPDE_AI_CHECK_FULL;
  Object.assign(process.env, env);
  try {
    const code = runChecks({ run, write: (line) => lines.push(line), cwd });
    return { calls, lines, code, testCall: calls.at(-1) };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test('docs-only changes skip the test gate but keep every other gate', () => {
  const result = fixture([workItem, register, 'docs/ai-factory/Decision-Log.md', 'README.md']);
  assert.equal(result.code, 0);
  assert.ok(!result.calls.some((c) => c === 'pnpm test' || c.endsWith(' test')));
  assert.ok(!result.calls.some((c) => c.includes(' list ')));
  assert.deepEqual(result.lines.slice(-3), [
    'PASS git diff --check origin/main...HEAD',
    'PASS pnpm test (docs only)',
    'PASS ai:check',
  ]);
  assert.equal(result.lines.length, 7);
});

test('docs plus a workspace change narrow to named workspaces plus testkit and config', () => {
  const result = fixture([workItem, register, 'apps/api/src/api.test.ts']);
  assert.ok(result.calls.includes(narrowProbe));
  assert.ok(result.calls.includes(turboProbe));
  assert.equal(result.testCall, turboRun);
  assert.ok(!result.calls.some((c) => c.includes('--affected')));
  assert.equal(result.lines.at(-2), 'PASS pnpm test (affected workspaces)');
});

test('a narrowed run needs a runnable testkit test; the pnpm filter never runs tests', () => {
  for (const stdout of [
    JSON.stringify({ tasks: [{ task: 'test', package: '@shipde/api', command: 'node t.js' }] }),
    JSON.stringify({ tasks: [] }),
  ]) {
    const result = fixture([workItem, 'apps/api/src/api.test.ts'], {
      [turboProbe]: { status: 0, stdout },
    });
    assert.equal(result.testCall, 'pnpm test');
  }
  const result = fixture(['apps/api/src/api.test.ts']);
  assert.ok(result.calls.includes(plainProbe));
  assert.equal(result.testCall, turboRun);
  assert.ok(!result.calls.some((c) => / --filter \S+ (\S+ )*test$/.test(c)));
});

test('manifest and shared config changes anywhere force the full run', () => {
  for (const path of [
    'apps/worker/package.json',
    'apps/api/tsconfig.json',
    'apps/api/tsconfig.build.json',
    'apps/worker/eslint.config.mjs',
    'apps/worker/.prettierrc.json',
    'apps/api/.npmrc',
    'apps/api/src/schema.prisma',
  ]) {
    assert.equal(isConfigFile(path), true, path);
    const result = fixture([workItem, path, 'apps/api/src/api.test.ts']);
    assert.equal(result.testCall, 'pnpm test', path);
  }
  for (const path of ['apps/api/src/api.test.ts', 'apps/api/src/package-json.ts', 'README.md']) {
    assert.equal(isConfigFile(path), false, path);
  }
});

test('docs that code or tests read force the full run', () => {
  for (const path of [
    'docs/product-spec/contracts/openapi.yaml',
    'docs/product-spec/contracts/events/README.md',
    'docs/product-spec/scripts/pr_contract_policy.json',
    'docs/product-spec/scripts/NOTES.md',
    'docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md',
    'docs/product-spec/evidence/CURRENT-IMPLEMENTATION-INVENTORY.md',
    'docs/product-spec/evidence/PROTOTYPE-GAPS-AND-RISKS.md',
    'docs/ai-factory/performance-baseline.json',
    'docs/product-spec/docs/10-ai-collaboration/other.csv',
    'package.json',
    'turbo.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'prisma/schema.prisma',
    'scripts/ai/prepush-check.mjs',
  ]) {
    for (const files of [[path], [workItem, path], [path, 'apps/api/src/api.test.ts']]) {
      const result = fixture(files);
      assert.equal(result.testCall, 'pnpm test', files.join(', '));
      assert.equal(result.lines.at(-2), 'PASS pnpm test');
    }
  }
});

test('SHIPDE_AI_CHECK_FULL=1 forces the full run without probing scope', () => {
  for (const files of [[workItem], [workItem, 'apps/api/src/api.test.ts']]) {
    const result = fixture(files, {}, { SHIPDE_AI_CHECK_FULL: '1' });
    assert.equal(result.testCall, 'pnpm test');
    assert.ok(!result.calls.some((c) => c.startsWith('git ls-files') || c.includes(' list ')));
  }
  for (const value of ['', '0', 'true', 'yes']) {
    const result = fixture([workItem], {}, { SHIPDE_AI_CHECK_FULL: value });
    assert.equal(result.lines.at(-2), 'PASS pnpm test (docs only)', value);
  }
});

test('untracked files and failed probes still force the full run with docs changed', () => {
  for (const overrides of [
    { 'git ls-files --others --exclude-standard -z': { status: 0, stdout: 'docs/new.md\0' } },
    { 'git merge-base origin/main HEAD': { status: 1 } },
    { [committed]: { status: 1 } },
    { [committed]: { status: 0, stdout: workItem } },
    { [narrowProbe]: { status: 1 } },
    { [narrowProbe]: { status: 0, stdout: JSON.stringify([{ path: process.cwd() }]) } },
  ]) {
    const result = fixture([workItem, 'apps/api/src/api.test.ts'], overrides);
    assert.equal(result.testCall, 'pnpm test');
  }
});

test('any Turbo probe failure forces the full run, never a pnpm filter (AC3)', () => {
  for (const failure of [
    { status: 1, stdout: 'shallow clone' },
    { status: 0, signal: 'SIGTERM', stdout: '' },
    new Error('private turbo exception'),
  ]) {
    const result = fixture([workItem, 'apps/api/src/api.test.ts'], { [turboProbe]: failure });
    assert.equal(result.testCall, 'pnpm test');
  }
});

test('workspaces the root a11y, visual, perf or contract steps read force the full run', () => {
  for (const dir of ['apps/web', 'packages/ui', 'packages/contracts']) {
    const pkg = { name: dir, path: join(process.cwd(), dir) };
    const result = fixture([workItem, `${dir}/src/x.ts`], {
      [narrowProbe]: { status: 0, stdout: JSON.stringify([pkg]) },
      [turboProbe]: turboTasks(dir),
    });
    assert.equal(result.testCall, 'pnpm test', dir);
  }
});

test('a workspace with test:audit narrows only when Turbo runs that task too', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai263-'));
  mkdirSync(join(cwd, 'apps/aud'), { recursive: true });
  const scripts = { test: 'node t.js', 'test:audit': 'node a.js' };
  writeFileSync(join(cwd, 'apps/aud/package.json'), JSON.stringify({ scripts }));
  const aud = { name: '@x/aud', path: join(cwd, 'apps/aud') };
  const run = turboFor('@shipde/config', '@shipde/testkit', '@x/aud');
  const task = (name, pkg) => ({ task: name, package: pkg, command: 'node x.js' });
  const tasks = (...list) => ({
    status: 0,
    stdout: JSON.stringify({ tasks: [...list, task('test', '@shipde/testkit')] }),
  });
  const files = ['apps/aud/src/a.test.ts'];
  const probes = (turbo) => ({
    [plainProbe]: { status: 0, stdout: JSON.stringify([aud]) },
    [`${run} --dry-run=json`]: turbo,
  });
  const both = tasks(task('test', aud.name), task('test:audit', aud.name));
  assert.equal(fixture(files, probes(both), {}, cwd).testCall, run);
  const noAudit = tasks(task('test', aud.name));
  assert.equal(fixture(files, probes(noAudit), {}, cwd).testCall, 'pnpm test');
});

test('a workspace file the ignore patterns hide from pnpm still forces the full run', () => {
  const result = fixture([workItem, 'apps/web/src/page.tsx']);
  assert.equal(result.testCall, 'pnpm test');
});

test('the ignore rule is an explicit Markdown and register allow-list', () => {
  for (const path of [workItem, register, 'POLICY.md', 'docs/ai-audit/x.md', 'docs/a/b/c.md']) {
    assert.equal(isIgnorableDoc(path), true, path);
  }
  for (const path of [
    'apps/api/README.md',
    'docs/product-spec/docs/00-control/TRACEABILITY.csv',
    'docs/ai-factory/performance-baseline.json',
    'docs.md/x.ts',
    'tools/ai-brain/README.md',
  ]) {
    assert.equal(isIgnorableDoc(path), false, path);
  }
});
