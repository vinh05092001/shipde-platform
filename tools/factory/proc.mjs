// Run a child process with a wall-time limit and prove its whole tree stopped.
//
// On Windows the command runs inside a Job Object (tools/factory/job-host.ps1):
// the tree is terminated on timeout, leftover descendants are terminated when
// the root exits, and the receipt reports how many processes remain in the job.
// Elsewhere the command runs in its own process group, which is killed.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLogSink } from './logs.mjs';
import { SANDBOX_LOOP } from './sandbox-breaker.mjs';

const JOB_HOST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'job-host.ps1');
// Time the host itself may take beyond the command's limit (Add-Type compile, teardown).
const HOST_GRACE_MS = 60_000;
// How long to wait for the pipes to close after the process exits.
const STREAM_DRAIN_MS = 5_000;

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/** Quote one argument the way CommandLineToArgvW reads it back. */
export function quoteWindowsArg(arg) {
  const s = String(arg);
  if (s !== '' && !/[\s"]/.test(s)) return s;
  let out = '"';
  let slashes = 0;
  for (const ch of s) {
    if (ch === '\\') {
      slashes += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(slashes * 2 + 1) + '"';
      slashes = 0;
    } else {
      out += '\\'.repeat(slashes) + ch;
      slashes = 0;
    }
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
  }
}

/**
 * @returns {Promise<{ exitCode: number|null, timedOut: boolean, stoppedVerified: boolean,
 *   wallTimeMs: number, pid: number|null, peakJobMemoryMb: number|null, error?: string }>}
 * stdout and stderr go to logFile.
 */
export function runWithTimeout(command, args, options) {
  return process.platform === 'win32'
    ? runInJob(command, args, options)
    : runInGroup(command, args, options);
}

/**
 * CreateProcess only appends .exe, so a .cmd shim (npx, npm) is not found by
 * name. Resolve bare names through PATH and PATHEXT first.
 */
export function resolveWindowsCommand(command, env) {
  if (path.isAbsolute(command) || /[\\/]/.test(command) || path.extname(command)) return command;
  const dirs = String(env.PATH ?? env.Path ?? '')
    .split(';')
    .filter(Boolean);
  const exts = String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext.toLowerCase());
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return command;
}

/**
 * Launch protocol, the same for writers and verify steps:
 *   1. onLaunch({ launchId, startedPath, receiptPath }) runs BEFORE the host is
 *      spawned, so the caller can persist where the proof will appear.
 *   2. onSpawn({ hostPid }) runs synchronously right after the spawn call.
 *   3. The host writes startedPath once the child is in the job, before the
 *      child is resumed; onStarted(info) runs when the runner sees it.
 *   4. The host writes receiptPath after the job is empty.
 * The started and receipt files are kept (not deleted) as durable evidence
 * for reconcile after a crash.
 */
function runInJob(
  command,
  args,
  {
    cwd,
    env,
    timeoutMs,
    logFile,
    stdinText,
    stdoutMaxBytes,
    circuitBreaker,
    onLaunch,
    onSpawn,
    onStarted,
  }
) {
  const started = Date.now();
  command = resolveWindowsCommand(command, env);
  const tag = randomUUID();
  const specPath = `${logFile}.${tag}.spec.json`;
  const receiptPath = `${logFile}.${tag}.receipt.json`;
  const startedPath = `${logFile}.${tag}.started.json`;
  const stopPath = circuitBreaker ? `${logFile}.${tag}.stop` : null;
  // No launch without its record: if the caller cannot persist where the proof
  // will appear, nothing is started.
  if (onLaunch) {
    try {
      onLaunch({ launchId: tag, startedPath, receiptPath });
    } catch (err) {
      return Promise.resolve({
        exitCode: null,
        timedOut: false,
        stoppedVerified: true,
        launched: false,
        wallTimeMs: 0,
        pid: null,
        host: null,
        receipt: null,
        peakJobMemoryMb: null,
        error: `LAUNCH_RECORD_FAILED: ${err.message}`,
      });
    }
  }
  const callbackErrors = [];
  // Later callbacks must not break supervision: their failures are recorded,
  // the host keeps being watched and its receipt is still collected.
  const safely = (fn, arg) => {
    if (!fn) return;
    try {
      fn(arg);
    } catch (err) {
      callbackErrors.push(err.message);
    }
  };
  fs.writeFileSync(
    specPath,
    JSON.stringify({
      fileName: command,
      arguments: args.map(quoteWindowsArg).join(' '),
      cwd,
      timeoutMs,
      parentPid: process.pid,
      startedPath,
      receiptPath,
      stopPath,
    })
  );
  const sink = createLogSink(logFile, { stdoutMaxBytes });
  const host = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      JOB_HOST,
      '-Spec',
      specPath,
    ],
    { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  );
  const streamErrors = [];
  let breakerError;
  host.stdout.on('data', (d) => {
    sink.write('stdout', d);
    if (!circuitBreaker || breakerError || !circuitBreaker(d)) return;
    breakerError = SANDBOX_LOOP;
    try {
      fs.writeFileSync(stopPath, '', { flag: 'wx' });
    } catch {
      breakerError = `${SANDBOX_LOOP}: STOP_REQUEST_FAILED`;
    }
  });
  host.stderr.on('data', (d) => sink.write('stderr', d));
  for (const [name, stream] of [
    ['stdout', host.stdout],
    ['stderr', host.stderr],
    ['stdin', host.stdin],
  ])
    stream.on('error', (err) => streamErrors.push(`${name}: ${err.message}`));
  safely(onSpawn, { hostPid: host.pid });
  host.stdin.end(stdinText ?? '');
  let hostInfo = null;
  const readStarted = () => {
    if (hostInfo) return;
    try {
      hostInfo = JSON.parse(fs.readFileSync(startedPath, 'utf8'));
      safely(onStarted, hostInfo);
    } catch {
      // Not written yet.
    }
  };
  const startedPoll = setInterval(readStarted, 100);
  return new Promise((resolve) => {
    let hostKilled = false;
    // If the host itself hangs, killing it closes the job handle, which kills the tree.
    const guard = setTimeout(() => {
      hostKilled = true;
      spawnSync('taskkill', ['/PID', String(host.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    }, timeoutMs + HOST_GRACE_MS);
    host.on('error', (err) => streamErrors.push(`spawn: ${err.message}`));
    // Output is collected until both pipes have closed ('close'), not only until
    // the host exits; a bounded wait covers a pipe that never closes.
    let exited = false;
    let drainTimer = null;
    const done = new Promise((r) => {
      host.on('close', () => r('closed'));
      host.on('exit', () => {
        exited = true;
        drainTimer = setTimeout(() => r('drain-timeout'), STREAM_DRAIN_MS);
      });
    });
    done.then((how) => {
      clearTimeout(drainTimer);
      clearTimeout(guard);
      clearInterval(startedPoll);
      readStarted();
      const log = sink.end();
      let receipt = null;
      try {
        receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      } catch {
        receipt = null;
      }
      fs.rmSync(specPath, { force: true });
      if (stopPath) {
        try {
          fs.rmSync(stopPath, { force: true });
        } catch {
          streamErrors.push('stop request cleanup failed');
        }
      }
      const error =
        breakerError ??
        (receipt ? receipt.error : hostKilled ? 'JOB_HOST_HUNG' : 'JOB_HOST_NO_RECEIPT');
      resolve({
        exitCode: receipt ? receipt.exitCode : null,
        timedOut: receipt ? receipt.timedOut : hostKilled,
        stoppedVerified: Boolean(receipt && receipt.activeAfter === 0),
        wallTimeMs: Date.now() - started,
        pid: receipt ? receipt.pid : null,
        host: hostInfo,
        receipt,
        launched: true,
        callbackErrors,
        streamErrors,
        streamDrained: how === 'closed' && exited,
        stdoutTail: log.stdoutTail,
        stdoutTruncated: log.stdoutTruncated,
        logDroppedBytes: log.dropped,
        peakJobMemoryMb: receipt ? receipt.peakJobMemoryMb : null,
        ...(breakerError ? { circuitBreakerTripped: true } : {}),
        ...(error ? { error } : {}),
      });
    });
  });
}

function runInGroup(command, args, { cwd, env, timeoutMs, logFile, stdinText, stdoutMaxBytes }) {
  const started = Date.now();
  const sink = createLogSink(logFile, { stdoutMaxBytes });
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  child.stdout.on('data', (d) => sink.write('stdout', d));
  child.stderr.on('data', (d) => sink.write('stderr', d));
  const streamErrors = [];
  for (const [name, stream] of [
    ['stdout', child.stdout],
    ['stderr', child.stderr],
    ['stdin', child.stdin],
  ])
    stream.on('error', (err) => streamErrors.push(`${name}: ${err.message}`));
  child.stdin.end(stdinText ?? '');
  return new Promise((resolve) => {
    let timedOut = false;
    let done = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const finish = (exitCode, error, drained) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const log = sink.end();
      killGroup(child.pid);
      resolve({
        streamErrors,
        streamDrained: Boolean(drained),
        stdoutTail: log.stdoutTail,
        stdoutTruncated: log.stdoutTruncated,
        logDroppedBytes: log.dropped,
        exitCode,
        timedOut,
        stoppedVerified: !isAlive(child.pid),
        wallTimeMs: Date.now() - started,
        pid: child.pid,
        peakJobMemoryMb: null,
        ...(error ? { error } : {}),
      });
    };
    child.on('error', (err) => finish(null, `SPAWN_ERROR: ${err.message}`));
    let exitCode = null;
    let drainTimer = null;
    child.on('exit', (code) => {
      exitCode = code;
      drainTimer = setTimeout(() => finish(exitCode, null, false), STREAM_DRAIN_MS);
    });
    child.on('close', (code) => {
      clearTimeout(drainTimer);
      finish(exitCode ?? code, null, true);
    });
  });
}
