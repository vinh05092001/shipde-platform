import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from './scope-guard.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scope-guard.mjs');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-guard-'));
fs.mkdirSync(path.join(cwd, 'src'));
const opts = { cwd, allowedPaths: ['src/**'] };

test('edits inside allowed paths pass', () => {
  assert.equal(decide({ tool_name: 'Write', tool_input: { file_path: 'src/a.ts' } }, opts), null);
  assert.equal(
    decide(
      { tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'src', 'new', 'b.ts') } },
      opts
    ),
    null
  );
});

test('edits outside allowed paths or the worktree are blocked', () => {
  assert.match(
    decide({ tool_name: 'Edit', tool_input: { file_path: 'other/a.ts' } }, opts),
    /not in/
  );
  assert.match(
    decide({ tool_name: 'Write', tool_input: { file_path: '../x.ts' } }, opts),
    /outside/
  );
  assert.match(
    decide({ tool_name: 'Write', tool_input: { file_path: 'src/../pkg.json' } }, opts),
    /not in/
  );
});

test('destructive commands and .env access are blocked', () => {
  for (const command of [
    'rm -rf node_modules',
    'git push origin HEAD',
    'git reset --hard HEAD~1',
    'git commit --no-verify -m x',
    'docker volume rm data',
    'gh pr merge 12',
    'cat .env',
  ]) {
    assert.ok(decide({ tool_name: 'Bash', tool_input: { command } }, opts), command);
  }
  assert.ok(decide({ tool_name: 'Read', tool_input: { file_path: 'apps/api/.env' } }, opts));
  assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'bun run test' } }, opts), null);
  assert.equal(
    decide({ tool_name: 'Read', tool_input: { file_path: '.env.example.md' } }, opts),
    null
  );
});

test('as a hook process it exits 2 to block and 0 to allow', () => {
  const env = { ...process.env, FACTORY_ALLOWED_PATHS: JSON.stringify(['src/**']) };
  const block = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: 'other/a.ts' } }),
    env,
    encoding: 'utf8',
  });
  assert.equal(block.status, 2);
  assert.match(block.stderr, /not in this work item's allowed paths/);
  const allow = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: 'src/a.ts' } }),
    env,
    encoding: 'utf8',
  });
  assert.equal(allow.status, 0);
  const missing = spawnSync(process.execPath, [HOOK], {
    input: '{}',
    env: { ...process.env, FACTORY_ALLOWED_PATHS: '' },
    encoding: 'utf8',
  });
  assert.equal(missing.status, 2);
});
