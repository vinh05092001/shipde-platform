'use strict';

// TASK-AI-270 review mq2: the AI Brain workflow runs only when a watched path
// changes, so every repository file the suites read or assert by path has to be
// watched. Otherwise a PR that renames such a file (and updates its callers)
// skips the suite that would catch the stale reference. This test derives the
// files the suites depend on and fails when the main-push filter misses one, so a
// new dependency cannot be added without widening the filter.
//
// TASK-AI-278: feature PRs no longer run the suite. The pull_request filter is the
// push filter minus the feature files listed in MAIN_ONLY (and with the delivery
// register excluded by a negated pattern); a feature change that breaks a suite
// is caught by the run on the push to main.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const WORKFLOW = '.github/workflows/ai-brain-tests.yml';

// The suites this workflow runs (test:brain, test:guard) ...
const TEST_DIRS = ['tools/ai-brain/test', 'tools/ai-guard/test', 'scripts/ai/test'];
// ... and the evidence the repo-integration suite reads caller paths out of.
const EVIDENCE_DIR = 'docs/product-spec/docs/10-ai-collaboration/repo-integration';
const EVIDENCE_FILES = ['tools/ai-brain/data/tool-manifest.json'];

// Tracked file names that appear in a suite only as fixture strings (a path fed to a
// classifier or written into a temporary repository), never read from this checkout.
// A new entry needs the same check: the suite must not open the file under the repo root.
const FIXTURE_ONLY = new Set([
  '.githooks/pre-commit', // writer-claim.test.js writes it into a temp repo
  'AGENTS.md', // task-ai-232: temp-repo fixture
  'README.md', // controller-canary: temp-repo fixture
  'DESIGN.md', // task-ai-109-ui: asserted in a generated prompt header
  'POLICY.md', // task-ai-263: changed-path fixture
  'biome.json', // task-ai-140: written into a temp dir
  'turbo.json', // task-ai-263: changed-path fixture
  'prisma/schema.prisma', // task-ai-263: changed-path fixture
  'apps/api/bunfig.toml', // task-ai-263: changed-path fixture
  'apps/api/tsconfig.json', // task-ai-263: changed-path fixture
  'apps/api/src/api.test.ts', // task-ai-162: fake git diff output
  'docs/ai-factory/Decision-Log.md', // task-ai-263: changed-path fixture
  'docs/ai-factory/performance-baseline.json', // task-ai-263: changed-path fixture
  'docs/product-spec/AGENTS.md', // task-ai-232: temp-repo fixture
  'docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md', // task-ai-141-part-g: temp repo
  'docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md', // task-ai-141-part-g: temp repo
  'docs/product-spec/docs/01-product/PRODUCT-VISION-SCOPE.md', // task-ai-141-part-g: temp repo
  'docs/product-spec/docs/03-ux/DESIGN-SYSTEM-UX-RULES.md', // task-ai-109-ui: prompt header text
  'docs/product-spec/evidence/CURRENT-IMPLEMENTATION-INVENTORY.md', // task-ai-232: temp repo
  'docs/product-spec/evidence/PROTOTYPE-GAPS-AND-RISKS.md', // task-ai-263: changed-path fixture
  'docs/product-spec/work-items/TASK-AI-238.md', // task-ai-232: temp-repo fixture
  'docs/product-spec/work-items/TASK-AI-263.md', // task-ai-263: changed-path fixture
  'tools/k6/run-health-smoke.sh', // task-ai-232: temp-repo fixture
]);

// Patterns the push-to-main filter watches and the pull_request filter leaves out:
// files feature PRs routinely change. Each still triggers AI Brain on main.
const MAIN_ONLY = [
  'apps/*/package.json', // dependency changes still trigger PRs through bun.lock
  'packages/*/package.json',
  'packages/testkit/src/**',
  'packages/contracts/src/openapi.ts',
  'packages/config/src/telemetry.ts',
  'apps/api/src/main.ts',
  'apps/web/e2e/a11y.spec.ts',
  'apps/worker/src/dispatcher/outbox.dispatcher.ts',
  'docs/product-spec/contracts/openapi.yaml',
  'apps/worker/src/queue/smoke.worker.ts',
  'prisma/schema.prisma',
];
// Negated pull_request patterns (files inside a watched tree that feature PRs change).
const PR_EXCLUDED = ['!docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv'];

function filterLists() {
  const text = fs.readFileSync(path.join(root, WORKFLOW), 'utf8');
  const onBlock = text.slice(0, text.search(/^permissions:|^jobs:/m));
  const lists = {};
  let event = null;
  let inPaths = false;
  for (const line of onBlock.split(/\r?\n/)) {
    const ev = /^ {2}([a-z_]+):\s*$/.exec(line);
    if (ev) {
      event = ev[1];
      inPaths = false;
      continue;
    }
    if (/^ {4}paths:\s*$/.test(line)) {
      inPaths = true;
      lists[event] = [];
      continue;
    }
    if (/^ {4}\S/.test(line)) inPaths = false;
    const item = /^ {6}- '([^']+)'\s*$/.exec(line);
    if (inPaths && item) lists[event].push(item[1]);
  }
  return lists;
}

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      out += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') out += '[^/]*';
    else out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + out + '$');
}

// GitHub paths semantics: patterns apply in order, a '!' pattern excludes what earlier
// patterns included, and the last matching pattern decides.
function matcher(globs) {
  const rules = globs.map((g) =>
    g.startsWith('!')
      ? { neg: true, re: globToRegExp(g.slice(1)) }
      : { neg: false, re: globToRegExp(g) }
  );
  return (rel) => {
    let hit = false;
    for (const r of rules) if (r.re.test(rel)) hit = !r.neg;
    return hit;
  };
}

function trackedFiles() {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(r.status, 0, r.stderr);
  return new Set(r.stdout.split('\0').filter(Boolean));
}

function walk(rel, out) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = rel + '/' + entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walk(child, out);
    } else out.push(child);
  }
  return out;
}

// Every token in a source that names a tracked file: a quoted path, a path cited
// in prose or a record, or the string arguments of path.join(root, 'a', 'b').
function referencedFiles(tracked) {
  const refs = new Map();
  const add = (candidate, from, fixtureListed) => {
    const rel = String(candidate)
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/[.,:;)]+$/, '');
    if (fixtureListed && FIXTURE_ONLY.has(rel)) return;
    if (tracked.has(rel) && !refs.has(rel)) refs.set(rel, from);
  };
  for (const dir of TEST_DIRS) {
    for (const file of walk(dir, [])) {
      if (!tracked.has(file) || !/\.(?:[cm]?js|ts)$/.test(file) || file.includes('/fixtures/'))
        continue;
      const src = fs.readFileSync(path.join(root, file), 'utf8');
      for (const m of src.matchAll(/['"`]([^'"`\s]+)['"`]/g)) add(m[1], file, true);
      for (const m of src.matchAll(/path\.(?:join|resolve)\(([^()]*)\)/g)) {
        const parts = [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map((p) => p[1] ?? p[2]);
        if (parts.length > 1) add(parts.join('/'), file, true);
      }
    }
  }
  // Records and prose the repo-integration suite checks for existing caller and
  // evidence paths (repo-integration-groups.test.js).
  for (const file of [...walk(EVIDENCE_DIR, []), ...EVIDENCE_FILES]) {
    if (!tracked.has(file)) continue;
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    for (const m of src.matchAll(/[\w.@/-]+/g)) if (m[0].includes('/')) add(m[0], file);
  }
  return refs;
}

test('TASK-AI-278: pull_request watches the push filter minus MAIN_ONLY and the register', () => {
  const lists = filterLists();
  assert.ok(lists.pull_request && lists.pull_request.length > 0, 'pull_request paths');
  assert.ok(lists.push && lists.push.length > 0, 'push paths');
  assert.ok(!lists.push.some((g) => g.startsWith('!')), 'push filter has no exclusions');
  const prPositive = lists.pull_request.filter((g) => !g.startsWith('!'));
  const prNegative = lists.pull_request.filter((g) => g.startsWith('!'));
  assert.deepEqual(
    prPositive,
    lists.push.filter((g) => !MAIN_ONLY.includes(g)),
    'pull_request = push filter minus MAIN_ONLY, same order'
  );
  for (const g of MAIN_ONLY) assert.ok(lists.push.includes(g), g + ' is watched on main');
  assert.deepEqual(prNegative, PR_EXCLUDED);
  const pr = matcher(lists.pull_request);
  const push = matcher(lists.push);
  const register = 'docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv';
  assert.equal(pr(register), false, 'feature PRs that only add a register row skip AI Brain');
  assert.equal(push(register), true, 'register changes run AI Brain on main');
  assert.equal(pr('docs/product-spec/docs/10-ai-collaboration/WORKER-PLAYBOOK.md'), true);
  assert.equal(pr('tools/ai-brain/brain.js'), true);
  assert.equal(pr('packages/contracts/src/openapi.ts'), false);
});

test('TASK-AI-278: one AI Brain run per pull request or branch', () => {
  const text = fs.readFileSync(path.join(root, WORKFLOW), 'utf8');
  const block = [
    'concurrency:',
    '  group: ai-brain-' + '$' + '{{ github.event.pull_request.number || github.ref }}',
    '  cancel-in-progress: true',
  ].join('\n');
  assert.ok(
    text.replace(/\r\n/g, '\n').includes('\n' + block + '\n'),
    'top-level concurrency block'
  );
});

test('TASK-AI-270 mq2: every repository file the AI Brain suites read by path is watched', () => {
  const lists = filterLists();
  const tracked = trackedFiles();
  const refs = referencedFiles(tracked);
  assert.ok(
    refs.has('apps/worker/src/queue/smoke.worker.ts'),
    'derivation finds the Group 7 caller paths'
  );
  // Every file a suite reads triggers AI Brain on the push to main.
  const push = matcher(lists.push);
  const missing = [...refs]
    .filter(([rel]) => !push(rel))
    .map(([rel, from]) => rel + ' (read by ' + from + ')');
  assert.deepEqual(missing, [], 'push paths miss files the suites depend on');
  // On pull requests, only MAIN_ONLY files and the excluded register may go unwatched.
  const pr = matcher(lists.pull_request);
  const mainOnly = matcher(MAIN_ONLY);
  const excluded = PR_EXCLUDED.map((g) => g.slice(1));
  const prMissing = [...refs]
    .filter(([rel]) => !pr(rel) && !mainOnly(rel) && !excluded.includes(rel))
    .map(([rel, from]) => rel + ' (read by ' + from + ')');
  assert.deepEqual(prMissing, [], 'pull_request paths miss non-feature files the suites depend on');
});
