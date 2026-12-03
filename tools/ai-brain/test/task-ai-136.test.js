'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const supervisor = require('../supervisor');
const decisions = require('../decisions');
const { getIsolatedLauncher, getFolderHash } = require('../isolation-launcher');
const { resolveBunCommand } = require('../isolation/carryover-exercise');

const upstreamDir = path.join(__dirname, '..', '..', '..', '.upstream-tmp');
const dirs = [];
function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
test.after(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const BASE_SHA = 'b'.repeat(40);
const realSpawnSync = cp.spawnSync.bind(cp);
// The same executable the launcher resolves, so the mock can tell it apart.
const BUN = resolveBunCommand();

function writeVerdict(hostCwd) {
  const verdictPath = path.join(hostCwd, 'verdict.json');
  fs.mkdirSync(path.join(hostCwd, 'scripts', 'ai', 'isolation'), { recursive: true });
  fs.writeFileSync(
    verdictPath,
    JSON.stringify({
      verdict: 'CLOSED',
      worktree: hostCwd,
      timestamp: new Date(Date.now() - 10000).toISOString(),
      policyHash: getFolderHash(path.join(hostCwd, 'scripts/ai/isolation')),
      sid: 'mock-sid',
      details: { check: 'PASS' },
    })
  );
  return verdictPath;
}

function installLaunchMocks(t, workerRoot, forcedInstallError = null) {
  const protectedRoot = path.resolve(workerRoot).toLowerCase();
  const realRmSync = fs.rmSync.bind(fs);
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.resolve(String(target)).toLowerCase() === protectedRoot) return undefined;
    return realRmSync(target, options);
  });
  t.mock.method(cp, 'spawnSync', (command, args, options) => {
    if (command === BUN && args[0] === 'install' && forcedInstallError) {
      const error = new Error(forcedInstallError.message);
      error.code = forcedInstallError.code;
      return { error, status: null, stdout: '', stderr: '' };
    }
    if (command === BUN) return realSpawnSync(command, args, options);
    if (command === 'powershell.exe') {
      const script = fs.readFileSync(args[args.length - 1], 'utf8');
      const nonce = script.match(/\$completionNonce = "([^"]+)"/)[1];
      const resultPath = script.match(/\$output \| ConvertTo-Json.*Out-File "([^"]+)"/)[1];
      fs.writeFileSync(
        resultPath,
        JSON.stringify({
          exitCode: 0,
          stdout: 'ok',
          stderr: '',
          timedOut: false,
          completed: true,
          completionNonce: nonce,
        })
      );
    }
    // This dependency fixture has no private carry-over ref.
    if (command === 'git' && args.some((arg) => String(arg).startsWith('refs/shipde/carry/')))
      return { status: 1, stdout: '' };
    return { status: 0, stdout: BASE_SHA };
  });
  t.mock.method(supervisor, 'withCleanGitEnv', (dir, callback) => callback('safegit'));
  t.mock.method(supervisor, 'safeGit', () => ({ status: 0, stdout: BASE_SHA }));
}

function launch(hostCwd, workerRoot, decisionDir, extra = {}) {
  return getIsolatedLauncher()({ id: 'dummy', command: 'node' }, [], {
    verdictPath: writeVerdict(hostCwd),
    cwd: hostCwd,
    workerRoot,
    baseSha: BASE_SHA,
    decisionDir,
    getWorkerSid: () => 'mock-sid',
    verifyBoundary: () => true,
    isolatedWorker: true,
    workItemId: 'TASK-AI-136',
    branch: 'fix/task-ai-136-deps-copy',
    ...extra,
  });
}

function assertBunAvailable() {
  const result = realSpawnSync(BUN, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(
    result.error,
    undefined,
    `bun is required for TASK-AI-136 integration tests; could not execute bun: ${result.error}`
  );
  assert.equal(result.status, 0, `bun --version failed: ${result.stderr || result.stdout}`);
}

const MANIFESTS = [
  'package.json',
  'bunfig.toml',
  'bun.lock',
  'packages/demo/package.json',
  'packages/base/package.json',
];

function writeWorkspace(host, worker) {
  const packageDir = path.join(host, 'packages', 'demo');
  const baseDir = path.join(host, 'packages', 'base');
  fs.mkdirSync(packageDir, { recursive: true });
  fs.mkdirSync(baseDir, { recursive: true });
  const packageJson = { name: 'task-ai-136-fixture', private: true, workspaces: ['packages/*'] };
  fs.writeFileSync(path.join(host, 'bunfig.toml'), '[install]\nlinker = "isolated"\n');
  fs.writeFileSync(
    path.join(packageDir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture-dep',
        version: '1.0.0',
        main: 'index.js',
        dependencies: { 'fixture-base': 'workspace:*' },
      },
      null,
      2
    )
  );
  fs.writeFileSync(path.join(packageDir, 'index.js'), 'module.exports = "fixture";');
  fs.writeFileSync(
    path.join(baseDir, 'package.json'),
    JSON.stringify({ name: 'fixture-base', version: '1.0.0', main: 'index.js' }, null, 2)
  );
  fs.writeFileSync(path.join(baseDir, 'index.js'), 'module.exports = "base";');
  fs.writeFileSync(
    path.join(host, 'package.json'),
    JSON.stringify({ ...packageJson, dependencies: { 'fixture-dep': 'workspace:*' } }, null, 2)
  );
  // Workspace-only graph: the lockfile is generated without any registry access.
  const install = realSpawnSync(BUN, ['install', '--lockfile-only'], {
    cwd: host,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(
    install.status,
    0,
    `fixture lockfile generation failed: ${install.stderr || install.stdout}`
  );
  for (const rel of MANIFESTS) {
    fs.mkdirSync(path.dirname(path.join(worker, rel)), { recursive: true });
    fs.copyFileSync(path.join(host, rel), path.join(worker, rel));
  }
}

test('WP-R01/WP-R02: manifest-only staging performs a real bun install and reuses the ready cache', (t) => {
  assertBunAvailable();
  const area = tmpDir('task-ai-136-success-');
  const host = path.join(area, 'host');
  const worker = path.join(area, 'worker');
  fs.mkdirSync(host, { recursive: true });
  fs.mkdirSync(worker, { recursive: true });
  writeWorkspace(host, worker);
  const decisionDir = path.join(area, 'decisions');
  installLaunchMocks(t, worker);

  const result = launch(host, worker, decisionDir);
  assert.equal(result.exitCode, 0);
  const warnings = decisions
    .readDecisionsDetailed({ dir: decisionDir })
    .records.filter((record) => record.warning === 'WORKER_DEPS_UNAVAILABLE');
  assert.deepEqual(warnings, []);

  const depsBase = path.join(path.dirname(worker), 'deps');
  const depsDir = path.join(
    depsBase,
    fs
      .readdirSync(depsBase)
      .find((name) => fs.existsSync(path.join(depsBase, name, '.shipde-deps-ready')))
  );
  const depsNodeModules = path.join(depsDir, 'node_modules');
  assert.ok(fs.existsSync(path.join(depsNodeModules, '.bun')), 'isolated bun store in cache');
  assert.ok(fs.existsSync(path.join(depsDir, 'bunfig.toml')), 'install policy staged');
  assert.ok(fs.existsSync(path.join(depsDir, 'bun.lock')));
  assert.ok(fs.existsSync(path.join(depsDir, 'packages', 'demo', 'package.json')));
  assert.ok(
    !fs.lstatSync(path.join(worker, 'node_modules')).isSymbolicLink(),
    'worker root owns its dependency graph'
  );
  assert.ok(
    !fs.lstatSync(path.join(worker, 'packages', 'demo', 'node_modules')).isSymbolicLink(),
    'workspace node_modules is worker-owned'
  );
  // Workspace links resolve to this worker's own packages, never the cache.
  assert.equal(
    fs.realpathSync(path.join(worker, 'node_modules', 'fixture-dep')),
    fs.realpathSync(path.join(worker, 'packages', 'demo'))
  );
  assert.equal(
    fs.realpathSync(path.join(worker, 'packages', 'demo', 'node_modules', 'fixture-base')),
    fs.realpathSync(path.join(worker, 'packages', 'base'))
  );

  const stamp = fs.statSync(path.join(depsDir, 'packages', 'demo', 'package.json')).mtimeMs;
  const secondWorker = path.join(area, 'worker-2');
  fs.mkdirSync(secondWorker, { recursive: true });
  for (const rel of MANIFESTS) {
    fs.mkdirSync(path.dirname(path.join(secondWorker, rel)), { recursive: true });
    fs.copyFileSync(path.join(worker, rel), path.join(secondWorker, rel));
  }
  launch(host, secondWorker, path.join(area, 'decisions-2'));
  assert.equal(fs.statSync(path.join(depsDir, 'packages', 'demo', 'package.json')).mtimeMs, stamp);
});

test('WP-R01: bun install failure records the error code and relative path without blocking', (t) => {
  const area = tmpDir('task-ai-136-error-');
  const host = path.join(area, 'host');
  const worker = path.join(area, 'worker');
  fs.mkdirSync(host, { recursive: true });
  fs.mkdirSync(worker, { recursive: true });
  fs.writeFileSync(path.join(host, 'bun.lock'), 'lock');
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host"}');
  fs.copyFileSync(path.join(host, 'package.json'), path.join(worker, 'package.json'));
  fs.copyFileSync(path.join(host, 'bun.lock'), path.join(worker, 'bun.lock'));
  const decisionDir = path.join(area, 'decisions');
  installLaunchMocks(t, worker, { code: 'EACCES', message: 'forced install failure' });

  const result = launch(host, worker, decisionDir);
  assert.equal(result.exitCode, 0, 'dependency provisioning failure must not block launch');
  const warnings = decisions
    .readDecisionsDetailed({ dir: decisionDir })
    .records.filter((record) => record.warning === 'WORKER_DEPS_UNAVAILABLE');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].detail, /code=EACCES/);
  assert.match(warnings[0].detail, /message=forced install failure/);
  assert.match(warnings[0].detail, /path=node_modules/);
  assert.ok(!warnings[0].detail.includes(area), 'warning does not expose an absolute host path');
});
