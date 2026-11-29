// Run a child process with a wall-time limit and stop its whole tree.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/** Kill a process and its descendants. Windows needs taskkill /T; POSIX uses the process group. */
export function killTree(pid) {
  if (!isAlive(pid)) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // The group may already be gone; fall back to the single process.
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }
}

function waitUntilGone(pid, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return !isAlive(pid);
}

/**
 * @returns {Promise<{ exitCode: number|null, signal: string|null, timedOut: boolean,
 *   stoppedVerified: boolean, wallTimeMs: number, pid: number }>}
 * Output goes to logFile so nothing is lost and nothing is printed to the runner's console.
 */
export function runWithTimeout(command, args, { cwd, env, timeoutMs, logFile, stdinText }) {
  const started = Date.now();
  const out = fs.openSync(logFile, 'a');
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['pipe', out, out],
    windowsHide: true,
    detached: process.platform !== 'win32',
    shell: false,
  });
  if (stdinText !== undefined) child.stdin.end(stdinText);
  else child.stdin.end();

  return new Promise((resolve) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    let done = false;
    const finish = (exitCode, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fs.closeSync(out);
      const stoppedVerified = waitUntilGone(child.pid, 5000);
      resolve({
        exitCode,
        signal,
        timedOut,
        stoppedVerified,
        wallTimeMs: Date.now() - started,
        pid: child.pid,
      });
    };
    child.on('error', () => finish(null, 'SPAWN_ERROR'));
    child.on('exit', (code, signal) => finish(code, signal));
  });
}
