// TASK-AI-273: the manifest runner accepts 3- and 4-digit prefixes and orders
// files by numeric prefix. Runs a copy of the runner against a temp manifest.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = join(dirname(fileURLToPath(import.meta.url)), 'run-test-manifest.mjs');

function list(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'test-manifest'));
  copyFileSync(runner, join(root, 'scripts', 'run-test-manifest.mjs'));
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(root, 'test-manifest', name), text);
  return spawnSync(process.execPath, [join(root, 'scripts', 'run-test-manifest.mjs'), '--list'], {
    encoding: 'utf8',
  });
}

test('4-digit prefixes are accepted and run after 3-digit ones in numeric order', (t) => {
  const result = list(t, {
    '1010-quote-snapshot.txt': 'echo 1010\n',
    '985-audit.txt': '# header\necho 985\n',
    '020-early.txt': 'echo 020\n',
    '1240-late.txt': 'echo 1240\n',
    '0990-padded.txt': 'echo 0990\n',
    '990-b.txt': 'echo 990b\n',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    'echo 020',
    'echo 985',
    'echo 0990',
    'echo 990b',
    'echo 1010',
    'echo 1240',
  ]);
});

for (const name of ['10-short.txt', '12345-long.txt', '1010_x.txt', '1010-Upper.txt']) {
  test(`rejects ${name}`, (t) => {
    const result = list(t, { '010-ok.txt': 'echo ok\n', [name]: 'echo bad\n' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`unexpected entries .*${name.replace('.', '\.')}`));
  });
}

test('TASK-AI-270: a tsx --test line runs as one bun test per spec; other lines are unchanged', (t) => {
  const result = list(t, {
    '100-legacy.txt':
      'tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/a.unit.spec.ts ./src/b.supertest.spec.ts\n',
    '200-bun.txt': 'bun test ./src/c.unit.spec.ts\necho tsx --test kept\n',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    'bun test ./src/a.unit.spec.ts && bun test ./src/b.supertest.spec.ts',
    'bun test ./src/c.unit.spec.ts',
    'echo tsx --test kept',
  ]);
});
