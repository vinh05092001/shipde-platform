import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makePrivateDir } from './logs.mjs';
import { publishStaged } from './staged-publication.mjs';

function fixture(t, changed = 'src/result.txt') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const repository = path.join(root, 'target.git');
  fs.mkdirSync(source);
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', 'user.name', 'Factory fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(source, 'README.md'), 'base\n');
  git(source, 'add', '.');
  git(source, 'commit', '-qm', 'base');
  const baseSha = git(source, 'rev-parse', 'HEAD');
  git(source, 'switch', '-qc', 'candidate');
  const destination = path.join(source, changed);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, 'candidate\n');
  git(source, 'add', '.');
  git(source, 'commit', '-qm', 'candidate');
  const headSha = git(source, 'rev-parse', 'HEAD');
  git(root, 'clone', '-q', '--bare', source, repository);
  git(repository, 'remote', 'remove', 'origin');
  assert.equal(makePrivateDir(repository).ok, true);
  const item = {
    id: 'FEAT-FIX-01',
    risk: 'L1',
    allowedPaths: [changed],
    baseSha,
    headSha,
    writer: { family: 'codex' },
    reviewer: { family: 'gemini' },
  };
  const key = { itemId: item.id, baseSha, headSha };
  const request = {
    repository,
    item,
    writer: { ...key, issuer: 'writer', upstreamModel: 'fixture-codex' },
    review: { ...key, issuer: 'reviewer', upstreamModel: 'fixture-gemini', verdict: 'PASS' },
    verification: {
      ...key,
      status: 'VERIFIED_LOCAL',
      checks: [{ name: 'test', headSha, exitCode: 0, stopVerified: true }],
    },
    requiredChecks: ['test'],
    modelFamilies: { 'fixture-codex': 'codex', 'fixture-gemini': 'gemini' },
    reviewerIssuer: 'reviewer',
    protectedPatterns: ['tests/holdout/**'],
  };
  return { request, ref: (...args) => git(repository, ...args) };
}

test('staged ref is created once and a lost receipt reconciles the same effect', (t) => {
  const { request, ref } = fixture(t);
  const first = publishStaged(request);
  assert.equal(first.status, 'STAGED', JSON.stringify(first));
  const retry = publishStaged(request);
  assert.equal(retry.reconciled, true);
  assert.equal(ref('rev-parse', first.ref), request.item.headSha);
  assert.equal(ref('for-each-ref', '--format=%(refname)', 'refs/heads/factory/'), first.ref);
});

test('staging refuses the wrong SHA, a same-family reviewer, or missing runtime check', (t) => {
  const { request, ref } = fixture(t);
  const { review, verification, item } = request;
  for (const bad of [
    { review: { ...review, headSha: item.baseSha } },
    { review: { ...review, upstreamModel: 'fixture-codex' } },
    { review: { ...review, upstreamModel: 'UNKNOWN' } },
    { review: { ...review, issuer: request.writer.issuer } },
    { verification: { ...verification, checks: [] } },
    {
      verification: {
        ...verification,
        checks: [{ ...verification.checks[0], stopVerified: false }],
      },
    },
  ])
    assert.equal(publishStaged({ ...request, ...bad }).status, 'BLOCKED_PUBLICATION');
  assert.equal(ref('for-each-ref', '--format=%(refname)', 'refs/heads/factory/'), '');
});

test('staging refuses a protected path and a ref already pointing to a different SHA', (t) => {
  const protectedFixture = fixture(t, 'tests/holdout/README.md');
  assert.equal(publishStaged(protectedFixture.request).status, 'BLOCKED_PUBLICATION');

  const { request, ref } = fixture(t);
  const name = 'refs/heads/factory/feat-fix-01';
  ref('update-ref', name, request.item.baseSha);
  assert.equal(publishStaged(request).status, 'BLOCKED_PUBLICATION');
  assert.equal(ref('rev-parse', name), request.item.baseSha);
});

test('staging leaves the factory ref untouched when the base has changed', (t) => {
  const { request, ref } = fixture(t);
  ref('update-ref', 'refs/heads/main', request.item.headSha);
  assert.equal(publishStaged(request).status, 'BLOCKED_PUBLICATION');
  assert.equal(ref('for-each-ref', '--format=%(refname)', 'refs/heads/factory/'), '');
});
