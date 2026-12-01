import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { treeState } from './gate.mjs';

const DRIVER = fileURLToPath(new URL('./repro-driver.mjs', import.meta.url));
const HOLDOUT = /^tests\/holdout\/[a-zA-Z0-9_-]+\.test\.mjs$/u;
const SHA = /^[a-f0-9]{40}$/u;
const plain = (v) =>
  typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);

export function resolveRepro(item, catalog) {
  if (!item.reproCheck) return null;
  const entry = Object.hasOwn(catalog.reproChecks ?? {}, item.reproCheck)
    ? catalog.reproChecks[item.reproCheck]
    : null;
  if (
    !entry ||
    !item.acceptanceCriteria.some(({ id }) => id === entry.acId) ||
    !HOLDOUT.test(entry.testFile ?? '') ||
    !SHA.test(entry.testBlob ?? '') ||
    !plain(entry.testName) ||
    !plain(entry.assertion)
  )
    return { error: 'Repro check needs a catalogued holdout and an AC on this item' };
  return { ...entry, id: item.reproCheck };
}

function testBlob(workdir, sha, file) {
  try {
    const entry = execFileSync('git', ['ls-tree', sha, '--', file], {
      cwd: workdir,
      encoding: 'utf8',
    });
    return /^100644 blob ([0-9a-f]{40})\t/u.exec(entry)?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function runRepro({
  workdir,
  baseSha,
  sha,
  check,
  env,
  logFile,
  remainingMs,
  runProcess,
  launchHooks,
}) {
  const receipt = { checkId: check.id, acId: check.acId, sha, verdict: 'UNKNOWN' };
  const before = treeState(workdir);
  const blob = testBlob(workdir, baseSha, check.testFile);
  if (
    before.head !== sha ||
    before.status ||
    blob !== check.testBlob ||
    testBlob(workdir, sha, check.testFile) !== blob
  )
    return { ...receipt, reason: 'snapshot or trusted holdout mismatch' };
  const timeoutMs = remainingMs();
  if (timeoutMs <= 0) return { ...receipt, reason: 'item deadline' };
  const result = await runProcess(
    process.execPath,
    [DRIVER, path.resolve(workdir, check.testFile), check.testName, check.assertion],
    { cwd: workdir, env, timeoutMs, logFile, ...launchHooks }
  );
  if (result.stoppedVerified !== true)
    return { ...receipt, stopUnverified: true, reason: 'stop not proven' };
  const after = treeState(workdir);
  if (after.head !== sha || after.status) return { ...receipt, reason: 'snapshot changed' };
  if (result.error || result.timedOut || result.streamDrained !== true || result.stdoutTruncated)
    return { ...receipt, reason: 'missing complete verification process evidence' };
  const value = result.stdoutTail?.trim();
  const expected = { 0: 'GREEN', 1: 'RED' }[result.exitCode];
  return expected && value === expected
    ? { ...receipt, testBlob: blob, verdict: expected }
    : { ...receipt, reason: 'expected assertion result missing' };
}
