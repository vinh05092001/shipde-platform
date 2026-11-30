// Staging publisher. The caller supplies receipts from trusted processes and a
// private bare repository. This module has no network or PR credentials.
import path from 'node:path';
import { makePrivateDir } from './logs.mjs';
import {
  checkReviewEvidence,
  importReviewSnapshot,
  privateBareGit,
  readReviewVerdict,
  reviewStagedCandidate,
} from './reviewer.mjs';
import { outOfScope, treeState } from './gate.mjs';
import { findProtected, normalisePath } from './protected-paths.mjs';

const SHA = /^[a-f0-9]{40}$/;
const ITEM = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const BASE_REF = 'refs/heads/main';
const blocked = (reason) => ({ status: 'BLOCKED_PUBLICATION', reason });

export async function reviewAndStage({
  staging,
  item,
  adapter,
  usage,
  gate,
  repro,
  sha,
  wd,
  roundDir,
  protectedPatterns,
  remainingMs,
  persist,
}) {
  const failReview = (reason) => ({ status: 'BLOCKED_REVIEW', reason });
  const { repository, modelFamilies, reviewers } = staging;
  const reviewer = Object.hasOwn(reviewers ?? {}, item.reviewer.adapter)
    ? reviewers[item.reviewer.adapter]
    : null;
  if (item.risk !== 'L1' || reviewer?.verified !== true || typeof reviewer.invoke !== 'function')
    return failReview('independent staging review unavailable');
  const reviewDir = path.join(roundDir, 'review');
  if (!makePrivateDir(reviewDir).ok || !importReviewSnapshot(repository, wd, sha))
    return failReview('private review snapshot unavailable');
  const key = { itemId: item.id, baseSha: item.baseSha, headSha: sha };
  const snapshot = { ...item, headSha: sha };
  const writer = { ...key, upstreamModel: usage.upstreamModel, issuer: adapter.issuer };
  const checks = gate.verify.map(({ name, head, exitCode, stoppedVerified, counts }) => ({
    name,
    headSha: head,
    exitCode,
    stopVerified: stoppedVerified,
    counts,
  }));
  const verification = { ...key, status: 'VERIFIED_LOCAL', checks };
  let reviewStopProven = true;
  const verdict = await reviewStagedCandidate({
    repository,
    item: snapshot,
    writer,
    modelFamilies,
    reviewDir,
    evidence: structuredClone({
      acceptanceCriteria: item.acceptanceCriteria.map(({ id, text }) => ({ id, text })),
      verification,
      repro,
    }),
    adapter: {
      ...reviewer,
      async invoke(input) {
        const timeoutMs = remainingMs();
        if (timeoutMs <= 0) return null;
        persist({ status: 'BLOCKED_STOP_UNVERIFIED', phase: 'REVIEW' });
        reviewStopProven = false;
        let timer;
        try {
          const result = await Promise.race([
            reviewer.invoke(input, { timeoutMs }),
            new Promise((resolve) => {
              timer = setTimeout(() => resolve(null), timeoutMs);
            }),
          ]);
          reviewStopProven = result?.stoppedVerified === true;
          return result;
        } finally {
          clearTimeout(timer);
        }
      },
    },
  });
  if (!reviewStopProven)
    return { status: 'BLOCKED_STOP_UNVERIFIED', reason: 'reviewer stop not proven' };
  if (verdict.status !== 'REVIEWED') return verdict;
  const { review } = verdict;
  if (review.verdict !== 'PASS') return { ...failReview('changes required'), review };
  if (remainingMs() <= 0) return { ...blocked('item deadline'), review };
  const current = treeState(wd);
  if (current.head !== sha || current.status)
    return { ...blocked('worktree changed after verification'), review };
  const publication = publishStaged({
    repository,
    item: snapshot,
    writer,
    reviewDir,
    verification,
    requiredChecks: item.verify,
    modelFamilies,
    reviewerIssuer: reviewer.issuer,
    protectedPatterns,
  });
  return publication.status === 'STAGED'
    ? { status: 'STAGED', review, staging: publication }
    : { ...publication, review };
}

export function publishStaged({
  repository,
  item,
  writer,
  reviewDir,
  verification,
  requiredChecks,
  modelFamilies,
  reviewerIssuer,
  protectedPatterns,
}) {
  if (
    !ITEM.test(item?.id ?? '') ||
    item.risk !== 'L1' ||
    !SHA.test(item.baseSha ?? '') ||
    !SHA.test(item.headSha ?? '') ||
    !Array.isArray(item.allowedPaths) ||
    item.allowedPaths.length === 0 ||
    item.allowedPaths.some((entry) => typeof entry !== 'string' || !entry) ||
    !Array.isArray(protectedPatterns) ||
    protectedPatterns.length === 0 ||
    !Array.isArray(requiredChecks) ||
    requiredChecks.length === 0
  )
    return blocked('invalid staging request');
  const review = readReviewVerdict(reviewDir);
  if (!checkReviewEvidence({ item, writer, review, modelFamilies, reviewerIssuer }))
    return blocked('independent exact-head review is missing');
  if (
    verification?.itemId !== item.id ||
    verification.baseSha !== item.baseSha ||
    verification.headSha !== item.headSha ||
    verification.status !== 'VERIFIED_LOCAL' ||
    !Array.isArray(verification.checks) ||
    !requiredChecks.every((name) => {
      const matching = verification.checks.filter((check) => check?.name === name);
      return (
        matching.length === 1 &&
        matching[0].headSha === item.headSha &&
        matching[0].exitCode === 0 &&
        matching[0].stopVerified === true
      );
    })
  )
    return blocked('required verification receipts are missing');

  try {
    const git = privateBareGit(repository);
    if (!git) return blocked('staging needs a private bare repository without remotes');
    const base = git(['rev-parse', '--verify', BASE_REF]);
    const head = git(['cat-file', '-t', item.headSha]);
    if (
      base.status !== 0 ||
      base.stdout.trim() !== item.baseSha ||
      head.status !== 0 ||
      head.stdout.trim() !== 'commit' ||
      git(['merge-base', '--is-ancestor', item.baseSha, item.headSha]).status !== 0
    )
      return blocked('staging base or candidate changed');

    const diff = git(['diff', '--raw', '-z', '--no-renames', item.baseSha, item.headSha]);
    if (diff.status !== 0) return blocked('candidate diff unavailable');
    const fields = diff.stdout.split('\0').filter(Boolean);
    if (
      fields.length % 2 !== 0 ||
      fields.some((entry, i) => i % 2 === 0 && /^:[0-7]+ (120000|160000) /.test(entry))
    )
      return blocked('unsupported candidate path type');
    const changes = fields.filter((_, i) => i % 2 !== 0).map(normalisePath);
    if (
      !changes.length ||
      findProtected(changes, protectedPatterns).length ||
      outOfScope(changes, item.allowedPaths).length
    )
      return blocked('candidate scope check failed');

    const ref = 'refs/heads/factory/' + item.id.toLowerCase();
    // Git atomically verifies base and creates the ref. It never overwrites an
    // existing ref. After a crash, observing the same head reconciles the effect.
    const transaction = [
      'start',
      'verify ' + BASE_REF + ' ' + item.baseSha,
      'create ' + ref + ' ' + item.headSha,
      'prepare',
      'commit',
      '',
    ].join('\n');
    const publish = git(['update-ref', '--stdin'], transaction);
    if (publish.status === 0) return { status: 'STAGED', ref, headSha: item.headSha };
    const seen = git(['rev-parse', '--verify', ref]);
    const latest = git(['rev-parse', '--verify', BASE_REF]);
    if (
      seen.status === 0 &&
      latest.status === 0 &&
      seen.stdout.trim() === item.headSha &&
      latest.stdout.trim() === item.baseSha
    )
      return { status: 'STAGED', ref, headSha: item.headSha, reconciled: true };
    return blocked('staged ref conflicts or the base moved');
  } catch {
    return blocked('staging repository unavailable');
  }
}
