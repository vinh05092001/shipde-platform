import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

function execute(command, args, options) {
  // Windows cannot exec a .cmd shim directly. All arguments below are fixed
  // literals or a validated Git OID, never caller-supplied shell text.
  if (process.platform === 'win32' && command === 'pnpm') {
    return spawnSync('cmd.exe', ['/d', '/s', '/c', ['pnpm.cmd', ...args].join(' ')], options);
  }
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
// Workspaces read by root steps of `pnpm test`: verify-a11y.ts (packages/ui,
// apps/web), verify-visual.ts and verify-perf.ts (apps/web) and contract:check
// (packages/contracts).
const ROOT_STEP_DIRS = ['apps/web/', 'packages/ui/', 'packages/contracts/'];

function succeeded(result) {
  return result?.status === 0 && !result.error && !result.signal;
}

// Documentation nothing in `pnpm test` reads (TASK-AI-263). Readers found by
// grep stay excluded and force the full run: contracts/** (contract:check, RBAC
// spec), docs/product-spec/scripts/** (validators and PR policy) and the files
// scripts/verify-inventory.ts reads. Non-Markdown docs always count as code.
const REGISTER = 'docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv';
const DOC_READ_BY_CODE = new Set([
  'docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md',
  'docs/product-spec/evidence/CURRENT-IMPLEMENTATION-INVENTORY.md',
  'docs/product-spec/evidence/PROTOTYPE-GAPS-AND-RISKS.md',
]);
// pnpm may ignore more than isIgnorableDoc; any such file has already forced full.
const DOC_IGNORE_ARGS = ['*.md', 'docs/**/*.md', REGISTER].flatMap((pattern) => [
  '--changed-files-ignore-pattern',
  pattern,
]);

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
    ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'turbo.json'].includes(name) ||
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

// Returns pnpm arguments for the test gate, or [] when only ignorable docs changed.
export function affectedTestArgs(run, options, cwd) {
  if (options.env?.SHIPDE_AI_CHECK_FULL === '1') return ['test'];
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
    if (untracked) return ['test'];

    const oid = probe('git', ['merge-base', 'origin/main', 'HEAD']).trim();
    if (!/^[a-f0-9]{40}$/.test(oid)) return ['test'];
    const filter = `...[${oid}]`;

    // Turbo can ignore root files, deleted workspaces or staged reversions.
    // Require coverage of all three diffs before either runner narrows tests.
    const changed = [];
    for (const refs of [[oid, 'HEAD'], ['--cached'], []]) {
      const files = probe('git', ['diff', '--name-only', '--no-renames', '-z', ...refs]);
      if (files && !files.endsWith('\0')) return ['test'];
      changed.push(...files.split('\0').filter(Boolean));
    }
    if (!changed.length) return ['test'];
    const code = changed.filter((file) => !isIgnorableDoc(file));
    if (!code.length) return [];
    if (code.some(isConfigFile)) return ['test'];
    const ignore = code.length < changed.length ? DOC_IGNORE_ARGS : [];

    const packages = JSON.parse(
      probe('pnpm', ['--filter', filter, ...ignore, 'list', '--depth', '-1', '--json'])
    );
    if (!Array.isArray(packages) || packages.length === 0) return ['test'];
    const directories = [];
    for (const pkg of packages) {
      if (typeof pkg?.path !== 'string' || !isAbsolute(pkg.path)) return ['test'];
      const dir = relative(cwd, pkg.path).replaceAll('\\', '/');
      if (!dir || dir === '..' || dir.startsWith('../') || isAbsolute(dir)) return ['test'];
      directories.push(`${dir}/`);
    }
    if (code.some((file) => !directories.some((dir) => file.startsWith(dir)))) {
      return ['test'];
    }
    // Root steps of `pnpm test` (a11y, visual, perf, contract:check) read these
    // workspaces directly, so no workspace filter can stand in for them.
    if (directories.some((dir) => ROOT_STEP_DIRS.includes(dir))) return ['test'];
    // Root `pnpm test` runs test:audit too; a narrowed run must not drop it.
    const audited = packages
      .filter((pkg) => {
        const manifest = JSON.parse(readFileSync(join(pkg.path, 'package.json'), 'utf8'));
        return Boolean(manifest?.scripts?.['test:audit']);
      })
      .map((pkg) => pkg.name);

    // Name each workspace so Turbo keeps its build graph (test dependsOn build)
    // without change detection, which may count the ignored docs as global.
    // There is no pnpm-filter fallback: anything unverified runs full tests.
    const names = [...new Set([...packages.map((pkg) => pkg.name), ...ALWAYS])].sort();
    if (!names.every((name) => typeof name === 'string' && PACKAGE_NAME.test(name))) {
      return ['test'];
    }
    const args = ['exec', 'turbo', 'run', ...TASKS, ...names.map((name) => `--filter=${name}`)];
    const turbo = extractJson(probe('pnpm', [...args, '--dry-run=json']));
    if (!Array.isArray(turbo?.tasks)) return ['test'];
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
    return covered ? args : ['test'];
  } catch {
    return ['test'];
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
    ['pnpm', ['format:check']],
    ['pnpm', ['lint']],
    ['pnpm', ['typecheck']],
    ['pnpm', ['security:secrets']],
    ['git', ['diff', '--check', 'origin/main...HEAD']],
    ['pnpm', null],
  ];
  for (const [command, fixedArgs] of gates) {
    const args = fixedArgs ?? affectedTestArgs(run, options, cwd);
    if (!args.length) {
      write('PASS pnpm test (docs only)');
      continue;
    }
    const label = fixedArgs
      ? [command, ...args].join(' ')
      : `pnpm test${args.length > 1 ? ' (affected workspaces)' : ''}`;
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
