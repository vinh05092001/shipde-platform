// Run one AGY job as an agyNN user through the factory's own scheduled task
// \ShipDe\ShipDe-Factory-agyNN (deploy-agy-pool.ps1 registers it; it runs
// agy-worker.ps1, which runs AGY inside a Windows Job Object). The legacy pool
// in C:\Tools\agy-pool and C:\Tools\agy-runs is never used: any local user can
// write there.
//
// One claim, one job, one answer. The launcher takes an exclusive claim on the
// user's mailbox (a directory only one creator can make), writes the job under
// jobs/<jobId>/, and reads only jobs/<jobId>/result.json carrying the same
// jobId and attempt. Under the local operator's trust model, the receipt and
// a subsequent Ready state from Task Scheduler are the normal stop check
// accepted by Vinh on 2026-12-01. The worker can forge its receipt, so this
// check depends on trusting the worker and operator.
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
// The longest one scheduler call may take. A call cut off here may still have worked.
const SCHEDULER_MS = 10_000;
const TERMINAL_STATES = new Set(['ok', 'error', 'timeout']);
export const MAX_TIMEOUT_SEC = 14_400;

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
    timeout: SCHEDULER_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: r.status };
}

function queryTaskState(user, timeout) {
  const exe = systemTool(['WindowsPowerShell', 'v1.0', 'powershell.exe']);
  if (!exe) return null;
  // user is an exact member of AGY_USERS before this function is called.
  const task =
    "Get-ScheduledTask -TaskPath '" +
    FACTORY_TASK_FOLDER +
    "' " +
    "-TaskName 'ShipDe-Factory-" +
    user +
    "' -ErrorAction Stop";
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '(' + task + ').State'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function agyStopProven(launch) {
  const proof = launch.stopEvidence;
  return (
    /^[0-9a-f]{32}$/.test(launch.jobId ?? '') &&
    Number.isInteger(launch.attempt) &&
    launch.attempt > 0 &&
    proof?.jobId === launch.jobId &&
    proof.attempt === launch.attempt &&
    proof.taskState === 'Ready' &&
    proof.activeAfter === 0 &&
    TERMINAL_STATES.has(proof.state)
  );
}

// Move the claim atomically, leaving a per-job marker so a second reconciler
// cannot move a newer claim into the same destination.
export function releaseAgyMailbox(launch) {
  const { mailboxRoot, user, jobId, attempt } = launch;
  if (typeof mailboxRoot !== 'string' || !path.isAbsolute(mailboxRoot) || !AGY_USERS.includes(user))
    return false;
  if (!agyStopProven(launch)) return false;
  const box = path.join(mailboxRoot, user);
  const claim = path.join(box, 'claim');
  const released = path.join(box, 'jobs', jobId, 'released-claim');
  const matches = (dir) => {
    const receipt = readJsonOrNull(path.join(dir, 'claim.json'));
    return receipt?.user === user && receipt.jobId === jobId && receipt.attempt === attempt;
  };
  if (matches(released)) return true;
  try {
    fs.lstatSync(claim);
  } catch (error) {
    return error.code === 'ENOENT';
  }
  if (!matches(claim)) return false;
  try {
    fs.renameSync(claim, released);
    return true;
  } catch {
    return matches(released);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `deadlineAt` is the caller's absolute limit on the `now` clock. The job gets
 * at most `timeoutSec`, less when the deadline is nearer, and the wait for its
 * result ends early enough to end the task. Too little time left before the
 * start is a refusal with `deadlinePassed`.
 * `onStop` must synchronously persist the proof before the mailbox is released.
 * Without that callback a proven stop leaves the mailbox claimed.
 *
 * @returns {Promise<{ launched: boolean, jobId?: string, exitCode: number|null, timedOut: boolean,
 *   stoppedVerified: boolean, claimKept?: boolean, state?: string, stdoutTail?: string, error?: string,
 *   deadlinePassed?: boolean }>}
 */
export async function runAgyJob({
  user,
  prompt,
  cwd,
  model = '',
  timeoutSec,
  attempt = 1,
  deadlineAt = Infinity,
  root = pilotRoot(),
  checkDirs = checkPilotDirs,
  schtasks = runSchtasks,
  readTaskState = queryTaskState,
  onStop,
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
  const late = () => ({ ...refused('not enough time left to start'), deadlinePassed: true });
  if (typeof deadlineAt !== 'number' || Number.isNaN(deadlineAt))
    return refused('deadlineAt must be a time');
  if (!AGY_USERS.includes(user)) return refused('unknown agy user');
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > MAX_TIMEOUT_SEC)
    return refused('timeoutSec must be 1 to 14400');
  if (!Number.isInteger(attempt) || attempt < 1)
    return refused('attempt must be a positive integer');
  if (typeof prompt !== 'string' || !prompt) return refused('empty prompt');
  if (!path.isAbsolute(String(cwd ?? ''))) return refused('cwd must be absolute');
  const dir = checkDirs({ root }).find((r) => r.user === user);
  if (!dir?.ok) return refused('pilot directory: ' + (dir?.reason ?? 'not checked'));

  // Counted after the directory check, which can be slow.
  const jobSec = Math.min(timeoutSec, Math.floor((deadlineAt - now() - graceMs) / 1000));
  if (jobSec < 1) return late();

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
    const queryMs = Math.min(SCHEDULER_MS, deadlineAt - now() - jobSec * 1000 - 2 * SCHEDULER_MS);
    if (queryMs < 1) {
      fs.rmdirSync(claimDir);
      return late();
    }
    const state = readTaskState(user, queryMs);
    if (state !== 'Ready') {
      fs.rmdirSync(claimDir);
      return refused(state ? 'scheduled task is ' + state : 'cannot query the scheduled task');
    }
    fs.mkdirSync(jobDir, { recursive: true });
    writeJsonAtomic(path.join(jobDir, 'job.json'), {
      jobId,
      attempt,
      cwd,
      prompt,
      model,
      timeoutSec: jobSec,
    });
    writeJsonAtomic(path.join(claimDir, 'claim.json'), {
      user,
      jobId,
      attempt,
      at: new Date(now()).toISOString(),
    });
  } catch {
    // The task was never asked to start, so nothing can run under this claim.
    fs.rmSync(claimDir, { recursive: true, force: true });
    return refused('cannot write the job');
  }
  // The job already names its time, so check that it still fits, with the
  // start and end calls. Nothing was asked to start, so the claim can go.
  if (now() + jobSec * 1000 + 2 * SCHEDULER_MS > deadlineAt) {
    fs.rmSync(claimDir, { recursive: true, force: true });
    return late();
  }
  // The scheduler call can time out after starting the task. Observe the
  // original job even in that case, and never retry its launch.
  const startConfirmed = schtasks(['/Run', '/TN', factoryTaskName(user)]).status === 0;

  const resultFile = path.join(jobDir, 'result.json');
  // Leaves room to end the task before the caller's deadline.
  const deadline = Math.min(now() + jobSec * 1000 + graceMs, deadlineAt - SCHEDULER_MS);
  let result = null;
  while (now() < deadline) {
    const r = readJsonOrNull(resultFile);
    if (r && r.jobId === jobId && r.attempt === attempt) {
      result = r;
      break;
    }
    await wait(Math.min(POLL_MS, deadline - now()));
  }
  if (!result && startConfirmed) schtasks(['/End', '/TN', factoryTaskName(user)]);

  let stopEvidence;
  if (result?.activeAfter === 0 && TERMINAL_STATES.has(result.state)) {
    const stopDeadline = Math.min(deadlineAt, now() + SCHEDULER_MS);
    while (now() < stopDeadline) {
      const taskState = readTaskState(user, stopDeadline - now());
      const proof = {
        jobId,
        attempt,
        taskState,
        activeAfter: result.activeAfter,
        state: result.state,
      };
      if (agyStopProven({ jobId, attempt, stopEvidence: proof })) {
        stopEvidence = proof;
        break;
      }
      const remaining = stopDeadline - now();
      if (remaining > 0) await wait(Math.min(POLL_MS, remaining));
    }
  }
  let claimKept = true;
  if (stopEvidence && onStop) {
    const stopped = { user, jobId, attempt, mailboxRoot: root, stopEvidence };
    onStop(stopped);
    claimKept = !releaseAgyMailbox(stopped);
  }

  // The worker's AGY output, redacted; a cut log is reported so usage is never read from it.
  let stdout = '';
  try {
    stdout = fs.readFileSync(path.join(jobDir, 'out.json'), 'utf8');
  } catch {
    // No output file: nothing to parse.
  }
  const stdoutTruncated = Buffer.byteLength(stdout) > MAX_LOG_BYTES;
  const terminal = !stdoutTruncated && readTerminalEvent(stdout);
  const error =
    result?.state === 'ok' &&
    (terminal?.event !== 'result' || terminal.result?.status !== 'SUCCESS')
      ? 'AGY did not report a successful completed turn'
      : undefined;
  return {
    launched: true,
    jobId,
    attempt,
    state: result?.state ?? (startConfirmed ? 'no-result' : 'start-unconfirmed'),
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
    timedOut: result?.timedOut === true || (!result && startConfirmed),
    stoppedVerified: Boolean(stopEvidence),
    claimKept,
    stopEvidence,
    streamDrained: Boolean(result),
    stdoutTruncated,
    stdoutTail: result && !stdoutTruncated ? redact(stdout) : '',
    error,
  };
}

function readTerminalEvent(stdout) {
  const output = stdout.trimEnd();
  try {
    return JSON.parse(output.slice(output.lastIndexOf('\n') + 1));
  } catch {
    return null;
  }
}
