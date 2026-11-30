// Run one AGY job as an agyNN user through the factory's own scheduled task
// \ShipDe\ShipDe-Factory-agyNN (deploy-agy-pool.ps1 registers it; it runs
// agy-worker.ps1, which runs AGY inside a Windows Job Object). The legacy pool
// in C:\Tools\agy-pool and C:\Tools\agy-runs is never used: any local user can
// write there.
//
// One claim, one job, one receipt. The launcher takes an exclusive claim on the
// user's mailbox (a directory only one creator can make), writes the job under
// jobs/<jobId>/, and accepts only jobs/<jobId>/result.json carrying the same
// jobId and attempt. The launch counts as stopped only when that result holds
// the Job Object receipt with activeAfter 0; then the claim is released.
// Anything else keeps the claim, so no later job can overwrite this one.
// Nothing here is enabled: the adapter stays verified:false.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_LOG_BYTES, redact, systemTool } from '../logs.mjs';
import { AGY_USERS, checkPilotDirs, pilotRoot } from './agy-pool.mjs';

export const FACTORY_TASK_FOLDER = '\\ShipDe\\';
export const factoryTaskName = (user) => FACTORY_TASK_FOLDER + 'ShipDe-Factory-' + user;
const POLL_MS = 1000;
// How long past the job's own timeout the worker may take to write its result.
const RESULT_GRACE_MS = 90_000;

function writeJsonAtomic(file, value) {
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
  fs.renameSync(tmp, file);
}

function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function runSchtasks(args) {
  const exe = systemTool(['schtasks.exe']);
  if (!exe) return { status: null };
  const r = spawnSync(exe, args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: r.status };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The worker's result proves a stop only through its Job Object receipt. */
export function provenStop(result, jobId, attempt) {
  return Boolean(
    result &&
    result.jobId === jobId &&
    result.attempt === attempt &&
    result.state !== 'stop-unproven' &&
    result.activeAfter === 0
  );
}

/**
 * @returns {Promise<{ launched: boolean, jobId?: string, exitCode: number|null, timedOut: boolean,
 *   stoppedVerified: boolean, claimKept?: boolean, state?: string, stdoutTail?: string, error?: string }>}
 */
export async function runAgyJob({
  user,
  prompt,
  cwd,
  model = '',
  timeoutSec,
  attempt = 1,
  root = pilotRoot(),
  checkDirs = checkPilotDirs,
  schtasks = runSchtasks,
  wait = sleep,
  now = Date.now,
  graceMs = RESULT_GRACE_MS,
}) {
  const refused = (error) => ({
    launched: false,
    exitCode: null,
    timedOut: false,
    stoppedVerified: true,
    error,
  });
  if (!AGY_USERS.includes(user)) return refused('unknown agy user');
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 14400)
    return refused('timeoutSec must be 1 to 14400');
  if (!Number.isInteger(attempt) || attempt < 1)
    return refused('attempt must be a positive integer');
  if (typeof prompt !== 'string' || !prompt) return refused('empty prompt');
  if (!path.isAbsolute(String(cwd ?? ''))) return refused('cwd must be absolute');
  const dir = checkDirs({ root }).find((r) => r.user === user);
  if (!dir?.ok) return refused('pilot directory: ' + (dir?.reason ?? 'not checked'));

  const box = path.join(root, user);
  const claimDir = path.join(box, 'claim');
  // Only one creator can make this directory: a second launch, or one left
  // unproven, finds it and stops.
  try {
    fs.mkdirSync(claimDir);
  } catch (err) {
    return refused(
      err?.code === 'EEXIST' ? 'mailbox is claimed by another job' : 'cannot claim mailbox'
    );
  }
  const jobId = randomBytes(16).toString('hex');
  const jobDir = path.join(box, 'jobs', jobId);
  try {
    fs.mkdirSync(jobDir, { recursive: true });
    writeJsonAtomic(path.join(jobDir, 'job.json'), {
      jobId,
      attempt,
      cwd,
      prompt,
      model,
      timeoutSec,
    });
    writeJsonAtomic(path.join(claimDir, 'claim.json'), {
      jobId,
      attempt,
      at: new Date(now()).toISOString(),
    });
  } catch {
    // The task was never asked to start, so nothing can run under this claim.
    fs.rmSync(claimDir, { recursive: true, force: true });
    return refused('cannot write the job');
  }
  if (schtasks(['/Run', '/TN', factoryTaskName(user)]).status !== 0) {
    // An error here does not prove the task did not start, so this is reported
    // as a launch with no proven stop, and the claim stays until reconciled.
    return {
      launched: true,
      jobId,
      attempt,
      state: 'start-unconfirmed',
      exitCode: null,
      timedOut: false,
      stoppedVerified: false,
      claimKept: true,
      error: 'the scheduler did not confirm the start',
    };
  }

  const resultFile = path.join(jobDir, 'result.json');
  const deadline = now() + timeoutSec * 1000 + graceMs;
  let result = null;
  while (now() < deadline) {
    const r = readJsonOrNull(resultFile);
    if (r && r.jobId === jobId) {
      result = r;
      break;
    }
    await wait(POLL_MS);
  }
  if (!result) schtasks(['/End', '/TN', factoryTaskName(user)]);
  const stoppedVerified = provenStop(result, jobId, attempt);
  // An unproven stop keeps the claim: the job and its mailbox stay as they are.
  if (stoppedVerified) fs.rmSync(claimDir, { recursive: true, force: true });

  // The worker's AGY output, redacted; a cut log is reported so usage is never read from it.
  let stdout = '';
  try {
    stdout = fs.readFileSync(path.join(jobDir, 'out.json'), 'utf8');
  } catch {
    // No output file: nothing to parse.
  }
  const stdoutTruncated = Buffer.byteLength(stdout) > MAX_LOG_BYTES;
  return {
    launched: true,
    jobId,
    attempt,
    state: result?.state ?? 'no-result',
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
    timedOut: !result || result.timedOut === true,
    stoppedVerified,
    claimKept: !stoppedVerified,
    streamDrained: Boolean(result),
    stdoutTruncated,
    stdoutTail: result && !stdoutTruncated ? redact(stdout) : '',
  };
}
