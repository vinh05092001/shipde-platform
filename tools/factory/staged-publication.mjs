// Staging publisher. The caller supplies receipts from trusted processes and a
// private bare repository. This module has no network or PR credentials.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makePrivateDir } from './logs.mjs';
import { outOfScope } from './gate.mjs';
import { findProtected, normalisePath } from './protected-paths.mjs';

const SHA = /^[a-f0-9]{40}$/;
const ITEM = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const BASE_REF = 'refs/heads/main';
const blocked = (reason) => ({ status: 'BLOCKED_PUBLICATION', reason });

export function checkReviewEvidence({ item, writer, review, modelFamilies, reviewerIssuer }) {
  if (
    !item ||
    !writer ||
    !review ||
    !modelFamilies ||
    writer.upstreamModel === 'UNKNOWN' ||
    review.upstreamModel === 'UNKNOWN' ||
    !Object.hasOwn(modelFamilies, writer.upstreamModel) ||
    !Object.hasOwn(modelFamilies, review.upstreamModel)
  )
    return false;
  const writerFamily = modelFamilies[writer.upstreamModel];
  const reviewerFamily = modelFamilies[review.upstreamModel];
  return Boolean(
    writerFamily &&
    reviewerFamily &&
    writerFamily !== reviewerFamily &&
    writerFamily === item.writer?.family &&
    reviewerFamily === item.reviewer?.family &&
    review.issuer === reviewerIssuer &&
    reviewerIssuer &&
    writer.issuer &&
    writer.issuer !== reviewerIssuer &&
    review.verdict === 'PASS' &&
    writer.itemId === item.id &&
    review.itemId === item.id &&
    writer.baseSha === item.baseSha &&
    review.baseSha === item.baseSha &&
    writer.headSha === item.headSha &&
    review.headSha === item.headSha
  );
}

export function publishStaged({
  repository,
  item,
  writer,
  review,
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
    if (!path.isAbsolute(repository) || !makePrivateDir(repository, { readOnly: true }).ok)
      return blocked('staging needs a private local bare directory');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))
    );
    const git = (args, input) =>
      spawnSync('git', ['--git-dir', repository, ...args], {
        input,
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
    const bare = git(['rev-parse', '--is-bare-repository']);
    const remotes = git(['remote']);
    if (
      bare.status !== 0 ||
      bare.stdout.trim() !== 'true' ||
      remotes.status !== 0 ||
      remotes.stdout.trim()
    )
      return blocked('staging needs a bare repository without configured remotes');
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
