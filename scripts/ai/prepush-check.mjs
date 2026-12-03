import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

function execute(command, args, options) {
  // bun is a native executable on every platform, so no shell or .cmd shim is
  // involved. All arguments below are fixed literals or a validated Git OID.
  return spawnSync(command, args, options);
}

function extractJson(text) {
  if (typeof text !== 'string') return null;
  try {
    // Accept Turbo's version banner, never a JSON fragment inside diagnostics.
    return JSON.parse(text.replace(/^\s*• turbo \S+[ \t]*\r?\n/, ''));
  } catch {
    return null;
  }
}

const TASKS = ['test', 'test:audit'];
// Workspaces read by root steps of `bun run test`: verify-a11y.ts (packages/ui,
// apps/web), verify-visual.ts and verify-perf.ts (apps/web) and contract:check
// (packages/contracts).
const ROOT_STEP_DIRS = ['apps/web/', 'packages/ui/', 'packages/contracts/'];

function succeeded(result) {
  return result?.status === 0 && !result.error && !result.signal;
}

// Documentation nothing in `bun run test` reads (TASK-AI-263). Readers found by
// grep stay excluded and force the full run: contracts/** (contract:check, RBAC
// spec), docs/product-spec/scripts/** (validators and PR policy) and the files
// scripts/verify-inventory.ts reads. Non-Markdown docs always count as code.
const REGISTER = 'docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv';
const DOC_READ_BY_CODE = new Set([
  'docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md',
  'docs/product-spec/evidence/CURRENT-IMPLEMENTATION-INVENTORY.md',
  'docs/product-spec/evidence/PROTOTYPE-GAPS-AND-RISKS.md',
]);
// Every ignorable doc lives outside apps/* and packages/*, so it can never add
// a workspace to Turbo's change filter; it is only dropped from the coverage
// check below. Any other file outside a listed workspace forces the full run.

export function isIgnorableDoc(file) {
  if (file === REGISTER) return true;
  if (!file.endsWith('.md')) return false;
  if (!file.includes('/')) return true;
  return (
    file.startsWith('docs/') &&
    !file.startsWith('docs/product-spec/contracts/') &&
    !file.startsWith('docs/product-spec/scripts/') &&
    !DOC_READ_BY_CODE.has(file)
  );
}

// Manifests and shared config change install, build or lint for every workspace.
// The clean-install audit (apps/web regression-audit) only runs in the full suite.
export function isConfigFile(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  return (
    [
      'package.json',
      'bun.lock',
      'bun.lockb',
      'bunfig.toml',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.npmrc',
      'turbo.json',
    ].includes(name) ||
    /^tsconfig.*\.json$/.test(name) ||
    /^(\.eslintrc.*|eslint\.config\..*|\.eslintignore)$/.test(name) ||
    /^(\.prettierrc.*|prettier\.config\..*|\.prettierignore)$/.test(name) ||
    /^(\.oxlintrc.*|oxlint\..*\.json|biome\.jsonc?)$/.test(name) ||
    name.endsWith('.grit') ||
    file.startsWith('prisma/') ||
    name.endsWith('.prisma')
  );
}

// Always tested in a narrowed run: they hold cross-workspace assertions, e.g.
// packages/testkit/src/database.test.ts checks the API readiness diagnostic.
const ALWAYS = ['@shipde/config', '@shipde/testkit'];
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

const FULL = ['run', 'test'];
// `bun run turbo ...` resolves the workspace's pinned Turbo binary only; it
// never downloads a package the way `bunx` can.
const TURBO = ['run', 'turbo'];

// Returns bun arguments for the test gate, or [] when only ignorable docs changed.
export function affectedTestArgs(run, options, cwd) {
  if (options.env?.SHIPDE_AI_CHECK_FULL === '1') return FULL;
  const capture = (command, args) =>
    run(command, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  const probe = (command, args) => {
    const result = capture(command, args);
    if (!succeeded(result) || typeof result.stdout !== 'string') throw new Error();
    return result.stdout;
  };
  try {
    const untracked = probe('git', ['ls-files', '--others', '--exclude-standard', '-z']);
    // Filter selectors include tracked dirty files, but not untracked new files.
    if (untracked) return FULL;

    const oid = probe('git', ['merge-base', 'origin/main', 'HEAD']).trim();
    if (!/^[a-f0-9]{40}$/.test(oid)) return FULL;
    const filter = `...[${oid}]`;

    // Turbo can ignore root files, deleted workspaces or staged reversions.
    // Require coverage of all three diffs before either runner narrows tests.
    const changed = [];
    for (const refs of [[oid, 'HEAD'], ['--cached'], []]) {
      const files = probe('git', ['diff', '--name-only', '--no-renames', '-z', ...refs]);
      if (files && !files.endsWith('\0')) return FULL;
      changed.push(...files.split('\0').filter(Boolean));
    }
    if (!changed.length) return FULL;
    const code = changed.filter((file) => !isIgnorableDoc(file));
    if (!code.length) return [];
    if (code.some(isConfigFile)) return FULL;
    // Turbo lists the changed workspaces (committed, staged and dirty files
    // since the merge base) and every workspace that depends on them, with
    // repository-relative paths. Root files never appear as a workspace.
    const listed = extractJson(
      probe('bun', [...TURBO, 'ls', `--filter=${filter}`, '--output=json'])
    );
    const items = listed?.packages?.items;
    if (!Array.isArray(items) || items.length === 0) return FULL;
    if (listed.packages.count !== items.length) return FULL;
    const packages = [];
    const directories = [];
    for (const pkg of items) {
      if (typeof pkg?.path !== 'string' || !pkg.path || isAbsolute(pkg.path)) return FULL;
      const dir = relative(cwd, resolve(cwd, pkg.path)).replaceAll('\\', '/');
      if (!dir || dir === '..' || dir.startsWith('../') || isAbsolute(dir)) return FULL;
      directories.push(`${dir}/`);
      packages.push({ name: pkg.name, path: join(cwd, dir) });
    }
    if (code.some((file) => !directories.some((dir) => file.startsWith(dir)))) {
      return FULL;
    }
    // Root steps of `bun run test` (a11y, visual, perf, contract:check) read these
    // workspaces directly, so no workspace filter can stand in for them.
    if (directories.some((dir) => ROOT_STEP_DIRS.includes(dir))) return FULL;
    // Root `bun run test` runs test:audit too; a narrowed run must not drop it.
    const audited = packages
      .filter((pkg) => {
        const manifest = JSON.parse(readFileSync(join(pkg.path, 'package.json'), 'utf8'));
        return Boolean(manifest?.scripts?.['test:audit']);
      })
      .map((pkg) => pkg.name);

    // Name each workspace so Turbo keeps its build graph (test dependsOn build)
    // without change detection, which may count the ignored docs as global.
    // There is no package-manager filter fallback: anything unverified runs
    // full tests.
    const names = [...new Set([...packages.map((pkg) => pkg.name), ...ALWAYS])].sort();
    if (!names.every((name) => typeof name === 'string' && PACKAGE_NAME.test(name))) {
      return FULL;
    }
    const args = [...TURBO, 'run', ...TASKS, ...names.map((name) => `--filter=${name}`)];
    const turbo = extractJson(probe('bun', [...args, '--dry-run=json']));
    if (!Array.isArray(turbo?.tasks)) return FULL;
    const runnable = (name, pkg) =>
      turbo.tasks.some(
        (task) =>
          task?.task === name &&
          task.package === pkg &&
          typeof task.command === 'string' &&
          task.command.trim() &&
          task.command !== '<NONEXISTENT>'
      );
    const covered =
      packages.every((pkg) => runnable('test', pkg.name)) &&
      audited.every((pkg) => runnable('test:audit', pkg)) &&
      runnable('test', '@shipde/testkit');
    return covered ? args : FULL;
  } catch {
    return FULL;
  }
}

export function runChecks({ run = execute, write = console.log, cwd = root } = {}) {
  const options = {
    cwd,
    env: {
      ...process.env,
      BASE_SHA: 'origin/main',
      TURBO_SCM_BASE: 'origin/main',
    },
    encoding: 'utf8',
    // Gate tools may print source lines, credentials or environment values.
    // Do not inherit, retain or replay their output, even on failure.
    stdio: 'ignore',
    windowsHide: true,
  };
  const gates = [
    ['bun', ['run', 'format:check']],
    ['bun', ['run', 'lint']],
    ['bun', ['run', 'typecheck']],
    ['bun', ['run', 'security:secrets']],
    ['git', ['diff', '--check', 'origin/main...HEAD']],
    ['bun', null],
  ];
  for (const [command, fixedArgs] of gates) {
    const args = fixedArgs ?? affectedTestArgs(run, options, cwd);
    if (!args.length) {
      write('PASS bun run test (docs only)');
      continue;
    }
    const label = fixedArgs
      ? [command, ...args].join(' ')
      : `bun run test${args[1] === 'turbo' ? ' (affected workspaces)' : ''}`;
    let passed = false;
    try {
      const result = run(command, args, options);
      passed = succeeded(result);
    } catch {
      // Exception text can contain command output or environment values.
    }
    write(`${passed ? 'PASS' : 'FAIL'} ${label}`);
    if (!passed) {
      write('FAIL ai:check');
      return 1;
    }
  }
  write('PASS ai:check');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runChecks();
}
