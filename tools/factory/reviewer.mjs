// The runtime invokes an independently configured reviewer with only an exact
// patch. Only a trusted transport may provide the observed upstream identity.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makePrivateDir, redact } from './logs.mjs';
import { writeJsonAtomic } from './state.mjs';

const SHA = /^[a-f0-9]{40}$/;
const ITEM = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const BASE_REF = 'refs/heads/main';
const validFindings = (findings) =>
  Array.isArray(findings) &&
  findings.length <= 10 &&
  findings.every((finding) => typeof finding === 'string' && finding.length <= 500);
const REVIEW_FILE = 'review-verdict.json';

export function readReviewVerdict(directory) {
  try {
    if (!path.isAbsolute(directory) || !makePrivateDir(directory, { readOnly: true }).ok)
      return null;
    const file = path.join(directory, REVIEW_FILE);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8192) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function privateBareGit(repository) {
  if (
    typeof repository !== 'string' ||
    !path.isAbsolute(repository) ||
    !makePrivateDir(repository, { readOnly: true }).ok
  )
    return null;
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
  return bare.status === 0 &&
    bare.stdout.trim() === 'true' &&
    remotes.status === 0 &&
    !remotes.stdout.trim()
    ? git
    : null;
}

export function importReviewSnapshot(repository, workdir, headSha) {
  const git = privateBareGit(repository);
  if (!git || !SHA.test(headSha) || !path.isAbsolute(workdir) || /^[\\/]{2}/.test(workdir))
    return false;
  if (git(['cat-file', '-t', headSha]).stdout?.trim() === 'commit') return true;
  return (
    git([
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.file.allow=always',
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      '--no-recurse-submodules',
      '--',
      workdir,
      headSha,
    ]).status === 0
  );
}

// A verified transport receives the exact patch as data. It returns the actual
// upstream model and stop evidence outside the model-authored verdict JSON.
export async function reviewStagedCandidate({
  repository,
  item,
  writer,
  adapter,
  modelFamilies,
  reviewDir,
  evidence,
}) {
  const miss = (reason) => ({ status: 'BLOCKED_REVIEW', reason });
  if (
    !ITEM.test(item?.id ?? '') ||
    !SHA.test(item.baseSha ?? '') ||
    !SHA.test(item.headSha ?? '') ||
    adapter?.verified !== true ||
    !adapter.name ||
    adapter.name !== item.reviewer?.adapter ||
    typeof adapter.invoke !== 'function' ||
    !modelFamilies ||
    !writer ||
    writer.upstreamModel === 'UNKNOWN' ||
    !Object.hasOwn(modelFamilies, writer.upstreamModel) ||
    !adapter.issuer ||
    !writer.issuer ||
    adapter.issuer === writer.issuer ||
    modelFamilies[writer.upstreamModel] !== item.writer?.family ||
    !adapter.family ||
    adapter.family !== item.reviewer?.family ||
    adapter.family === item.writer?.family ||
    writer.itemId !== item.id ||
    writer.baseSha !== item.baseSha ||
    writer.headSha !== item.headSha
  )
    return miss('independent reviewer route unavailable');
  try {
    if (!path.isAbsolute(reviewDir) || !makePrivateDir(reviewDir, { readOnly: true }).ok)
      return miss('private review output directory unavailable');
    const git = privateBareGit(repository);
    if (!git) return miss('snapshot repository unavailable');
    const base = git(['rev-parse', '--verify', BASE_REF]);
    if (
      base.status !== 0 ||
      base.stdout.trim() !== item.baseSha ||
      git(['cat-file', '-t', item.headSha]).stdout?.trim() !== 'commit' ||
      git(['merge-base', '--is-ancestor', item.baseSha, item.headSha]).status !== 0
    )
      return miss('snapshot base or head changed');
    const diff = git([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      item.baseSha,
      item.headSha,
    ]);
    if (diff.status !== 0 || !diff.stdout || Buffer.byteLength(diff.stdout) > 128 * 1024)
      return miss('review snapshot unavailable or too large');

    const { id: itemId, baseSha, headSha } = item;
    const result = await adapter.invoke(
      Object.freeze({
        itemId,
        baseSha,
        headSha,
        patch: diff.stdout,
        ...(evidence
          ? {
              acceptanceCriteria: evidence.acceptanceCriteria,
              verification: evidence.verification,
              repro: evidence.repro,
            }
          : {}),
      })
    );
    if (
      !result ||
      result.exitCode !== 0 ||
      result.stoppedVerified !== true ||
      result.upstreamModel === 'UNKNOWN' ||
      !Object.hasOwn(modelFamilies, result.upstreamModel) ||
      modelFamilies[result.upstreamModel] !== adapter.family ||
      typeof result.stdout !== 'string' ||
      Buffer.byteLength(result.stdout) > 4096
    )
      return miss('review transport evidence is incomplete');
    const verdict = JSON.parse(result.stdout);
    if (
      verdict?.itemId !== itemId ||
      verdict.baseSha !== baseSha ||
      verdict.headSha !== headSha ||
      !['PASS', 'CHANGES_REQUIRED'].includes(verdict.verdict) ||
      !validFindings(verdict.findings)
    )
      return miss('review verdict does not bind to the snapshot');
    const review = {
      itemId,
      baseSha,
      headSha,
      verdict: verdict.verdict,
      findings: verdict.findings.map((finding) => redact(finding)),
      reviewerAdapter: adapter.name,
      issuer: adapter.issuer,
      upstreamModel: result.upstreamModel,
    };
    writeJsonAtomic(path.join(reviewDir, REVIEW_FILE), review);
    return { status: 'REVIEWED', review };
  } catch {
    return miss('review transport or verdict failed');
  }
}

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
      review.reviewerAdapter === item.reviewer?.adapter &&
      review.issuer === reviewerIssuer &&
      reviewerIssuer &&
      writer.issuer &&
      writer.issuer !== reviewerIssuer &&
      review.verdict === 'PASS' &&
      validFindings(review.findings) &&
      writer.itemId === item.id &&
      review.itemId === item.id &&
      writer.baseSha === item.baseSha &&
      review.baseSha === item.baseSha &&
      writer.headSha === item.headSha &&
      review.headSha === item.headSha
  );
}
