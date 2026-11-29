import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makePrivateDir } from './logs.mjs';
import { publishStaged } from './staged-publication.mjs';
import { reviewStagedCandidate } from './reviewer.mjs';
import { writeJsonAtomic } from './state.mjs';

function fixture(t, changed = 'src/result.txt') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const repository = path.join(root, 'target.git');
  const reviewDir = path.join(root, 'review');
  assert.equal(makePrivateDir(reviewDir).ok, true);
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
    reviewer: { adapter: 'fixture-gemini', family: 'gemini' },
  };
  const key = { itemId: item.id, baseSha, headSha };
  const request = {
    repository,
    reviewDir,
    item,
    writer: { ...key, issuer: 'writer', upstreamModel: 'fixture-codex' },
    review: {
      ...key,
      issuer: 'reviewer',
      reviewerAdapter: 'fixture-gemini',
      upstreamModel: 'fixture-gemini',
      verdict: 'PASS',
      findings: [],
    },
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
  const saveReview = (review) =>
    writeJsonAtomic(path.join(reviewDir, 'review-verdict.json'), review);
  saveReview(request.review);
  return { request, saveReview, ref: (...args) => git(repository, ...args) };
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
  const { request, ref, saveReview } = fixture(t);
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
  ]) {
    saveReview(bad.review ?? review);
    assert.equal(publishStaged({ ...request, ...bad }).status, 'BLOCKED_PUBLICATION');
  }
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

test('a staged reviewer receives the immutable diff and returns independent publication evidence', async (t) => {
  const { request } = fixture(t);
  const { item, writer, modelFamilies, repository, reviewDir } = request;
  const file = path.join(reviewDir, 'review-verdict.json');
  fs.unlinkSync(file);
  assert.equal(publishStaged(request).status, 'BLOCKED_PUBLICATION');
  const adapter = {
    name: 'fixture-gemini',
    verified: true,
    issuer: 'reviewer',
    family: 'gemini',
    invoke: ({ itemId, baseSha, headSha, patch }) => {
      assert.match(patch, /\+candidate/);
      assert.equal(headSha, item.headSha);
      return {
        exitCode: 0,
        stoppedVerified: true,
        upstreamModel: 'fixture-gemini',
        stdout: JSON.stringify({
          itemId,
          baseSha,
          headSha,
          verdict: 'PASS',
          findings: ['Checked target.'],
        }),
      };
    },
  };
  const result = await reviewStagedCandidate({
    repository,
    item,
    writer,
    adapter,
    modelFamilies,
    reviewDir,
  });
  assert.equal(result.status, 'REVIEWED', JSON.stringify(result));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), result.review);
  assert.deepEqual(result.review.findings, ['Checked target.']);
  assert.equal(publishStaged(request).status, 'STAGED');
});

test('review rejects unverified dispatch, wrong runtime model and verdict for a different head', async (t) => {
  const { request } = fixture(t);
  const good = {
    name: 'fixture-gemini',
    verified: true,
    issuer: 'reviewer',
    family: 'gemini',
    invoke: ({ itemId, baseSha }) => ({
      exitCode: 0,
      stoppedVerified: true,
      upstreamModel: 'fixture-gemini',
      stdout: JSON.stringify({ itemId, baseSha, headSha: baseSha, verdict: 'PASS' }),
    }),
  };
  for (const adapter of [
    { ...good, verified: false, invoke: () => assert.fail('unexpected dispatch') },
    { ...good, name: 'different-route', invoke: () => assert.fail('unexpected dispatch') },
    {
      ...good,
      invoke: () => ({
        exitCode: 0,
        stoppedVerified: true,
        upstreamModel: 'fixture-codex',
        stdout: '{}',
      }),
    },
    good,
  ])
    assert.equal((await reviewStagedCandidate({ ...request, adapter })).status, 'BLOCKED_REVIEW');
});
