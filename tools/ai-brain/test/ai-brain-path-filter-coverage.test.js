'use strict';

// TASK-AI-270 review mq2: the AI Brain workflow runs only when a watched path
// changes, so every repository file the suites read or assert by path has to be
// watched. Otherwise a PR that renames such a file (and updates its callers)
// skips the suite that would catch the stale reference. This test derives the
// files the suites depend on and fails when either path filter misses one, so a
// new dependency cannot be added without widening the filter.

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

test('TASK-AI-270: the pull_request and push path filters are identical', () => {
  const lists = filterLists();
  assert.ok(lists.pull_request && lists.pull_request.length > 0, 'pull_request paths');
  assert.deepEqual(lists.push, lists.pull_request);
});

test('TASK-AI-270 mq2: every repository file the AI Brain suites read by path is watched', () => {
  const lists = filterLists();
  const tracked = trackedFiles();
  const refs = referencedFiles(tracked);
  assert.ok(
    refs.has('apps/worker/src/queue/smoke.worker.ts'),
    'derivation finds the Group 7 caller paths'
  );
  for (const [event, globs] of Object.entries(lists)) {
    const patterns = globs.map(globToRegExp);
    const missing = [...refs]
      .filter(([rel]) => !patterns.some((p) => p.test(rel)))
      .map(([rel, from]) => rel + ' (read by ' + from + ')');
    assert.deepEqual(missing, [], event + ' paths miss files the suites depend on');
  }
});
