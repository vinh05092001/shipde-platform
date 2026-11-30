// Run one AGY job as an agyNN user through the factory's own scheduled task
// \ShipDe\ShipDe-Factory-agyNN (deploy-agy-pool.ps1 registers it; agy-worker.ps1
// is what it runs). The legacy pool in C:\Tools\agy-pool and C:\Tools\agy-runs
// is never used: any local user can write there.
//
// One job, one result: the job carries a fresh id, the result must carry the
// same id, and the launch counts as stopped only when no agy.exe owned by that
// user is left. Anything else fails closed. Nothing here is enabled: the
// adapter stays verified:false until a pilot, and POLICY D4 still requires
// checking that AGY may be used this way.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_LOG_BYTES, redact, systemTool } from '../logs.mjs';
import { AGY_USERS, checkPilotDirs, pilotRoot } from './agy-pool.mjs';

export const FACTORY_TASK_FOLDER = '\\ShipDe\\';
export const factoryTaskName = (user) => FACTORY_TASK_FOLDER + 'ShipDe-Factory-' + user;
const POWERSHELL = ['WindowsPowerShell', 'v1.0', 'powershell.exe'];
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

/** Owners of running agy.exe processes, or { error } when they cannot be listed. */
export function listAgyOwners() {
  const exe = systemTool(POWERSHELL);
  if (!exe) return { error: 'no PowerShell' };
  const script =
    "$ErrorActionPreference = 'Stop'; try { @(Get-CimInstance Win32_Process -Filter \"Name='agy.exe'\" | " +
    'ForEach-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User }) | ConvertTo-Json -Compress ' +
    '} catch { exit 3 }';
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) return { error: 'cannot list processes' };
  const text = (r.stdout ?? '').trim();
  if (!text) return { owners: [] };
  try {
    return { owners: [JSON.parse(text)].flat().map(String) };
  } catch {
    return { error: 'process list is not JSON' };
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @returns {Promise<{ launched: boolean, jobId?: string, exitCode: number|null, timedOut: boolean,
 *   stoppedVerified: boolean, state?: string, stdoutTail?: string, error?: string }>}
 */
export async function runAgyJob({
  user,
  prompt,
  cwd,
  model = '',
  timeoutSec,
  root = pilotRoot(),
  checkDirs = checkPilotDirs,
  schtasks = runSchtasks,
  agyOwners = listAgyOwners,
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
  if (typeof prompt !== 'string' || !prompt) return refused('empty prompt');
  if (!path.isAbsolute(String(cwd ?? ''))) return refused('cwd must be absolute');
  const dir = checkDirs({ root }).find((r) => r.user === user);
  if (!dir?.ok) return refused('pilot directory: ' + (dir?.reason ?? 'not checked'));

  const box = path.join(root, user);
  const resultFile = path.join(box, 'result.json');
  // No earlier result may be read as this job's answer.
  fs.rmSync(resultFile, { force: true });
  const jobId = randomBytes(16).toString('hex');
  writeJsonAtomic(path.join(box, 'job.json'), { jobId, cwd, prompt, model, timeoutSec });
  if (schtasks(['/Run', '/TN', factoryTaskName(user)]).status !== 0)
    return { ...refused('scheduled task did not start'), jobId };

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
  // A launch is stopped only when that user runs no AGY process any more.
  if (!result) schtasks(['/End', '/TN', factoryTaskName(user)]);
  const left = agyOwners();
  const stoppedVerified =
    !left.error && !left.owners.some((owner) => owner.toLowerCase() === user.toLowerCase());
  // The worker's AGY output, redacted; a cut log is reported so usage is never read from it.
  let stdout = '';
  try {
    stdout = fs.readFileSync(path.join(box, 'out.json'), 'utf8');
  } catch {
    // No output file: nothing to parse.
  }
  const stdoutTruncated = Buffer.byteLength(stdout) > MAX_LOG_BYTES;
  return {
    launched: true,
    jobId,
    state: result?.state ?? 'no-result',
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
    timedOut: !result || result.timedOut === true,
    stoppedVerified,
    streamDrained: Boolean(result),
    stdoutTruncated,
    stdoutTail: result && !stdoutTruncated ? redact(stdout) : '',
  };
}
