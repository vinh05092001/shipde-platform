import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { globToRegExp, findProtected } from './protected-paths.mjs';

const policy = JSON.parse(readFileSync(new URL('./protected-paths.json', import.meta.url), 'utf8'));

test('globs match the intended paths only', () => {
  assert.ok(globToRegExp('tests/holdout/**').test('tests/holdout/a/b.spec.ts'));
  assert.ok(!globToRegExp('tests/holdout/**').test('tests/holdoutx/a.ts'));
  assert.ok(globToRegExp('apps/*/.oxlintrc.json').test('apps/api/.oxlintrc.json'));
  assert.ok(!globToRegExp('apps/*/.oxlintrc.json').test('apps/api/src/.oxlintrc.json'));
  assert.ok(globToRegExp('**/package.json').test('package.json'));
  assert.ok(globToRegExp('**/package.json').test('apps/web/package.json'));
  assert.ok(globToRegExp('.gitleaks*').test('.gitleaks.toml'));
});

test('product source and tests outside holdout are allowed', () => {
  const hits = findProtected(
    ['apps/web/src/app/carriers/page.tsx', 'apps/api/src/branches/branches.unit.spec.ts'],
    policy.protected
  );
  assert.deepEqual(hits, []);
});

test('holdout, workflows, gate configs and the factory itself are protected', () => {
  const changed = [
    'tests/holdout/carrier-catalog.spec.ts',
    '.github/workflows/current-application.yml',
    'packages/config/oxlint.base.json',
    'apps/api/.oxlintrc.json',
    'biome.json',
    'tools/biome/react-no-deprecated.grit',
    'tools/factory/protected-paths.json',
    'pnpm-lock.yaml',
    'bun.lock',
    'bunfig.toml',
    'apps/web/package.json',
  ];
  const hits = findProtected(changed, policy.protected).map((h) => h.path);
  assert.deepEqual(hits, changed);
});

test('Windows separators are normalised before matching', () => {
  const hits = findProtected(['tests\\holdout\\x.ts'], policy.protected);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, 'tests/holdout/x.ts');
});
