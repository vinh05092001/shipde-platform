import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scan } from './old-harness-callers.mjs';

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'callers-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  git('add', '-A');
  return dir;
}

test('runtime callers and docs are told apart; the old harness itself is ignored', () => {
  const dir = repo({
    'tools/ai-brain/cli.js': "require('./jev');\n",
    'scripts/ai/control.ps1': 'tools/ai-brain/cli.js\n',
    'tools/repomix/proof.js': "const x = require('../ai-brain/context-pack');\n",
    'scripts/run.ps1': 'pwsh -File ./scripts/ai/control.ps1\n',
    'package.json': '{ "scripts": { "ci": "pnpm test:brain" } }\n',
    '.github/workflows/app.yml': 'run: pnpm test:prompts\n',
    'tools/controller-eval/render.js': "require('../ai-brain/prompt-compiler');\n",
    'docs/history.md': 'Old: tools/ai-brain/jev.js\n',
    'clean.js': 'console.log(1);\n',
  });
  const r = scan(dir);
  assert.deepEqual(
    r.runtime.map((h) => h.file),
    ['.github/workflows/app.yml', 'package.json', 'scripts/run.ps1', 'tools/repomix/proof.js']
  );
  assert.deepEqual(
    r.docs.map((h) => h.file),
    ['docs/history.md']
  );
});

test('a repo with no callers reports none', () => {
  const r = scan(repo({ 'tools/ai-brain/jev.js': 'x\n', 'a.js': 'y\n' }));
  assert.deepEqual(r, { runtime: [], docs: [] });
});
