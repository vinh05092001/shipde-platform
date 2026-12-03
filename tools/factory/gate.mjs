// Local gate: checks a writer's work before anything leaves the machine.
// The writer cannot change these rules; the runner reads them from its own
// checkout, not from the writer's worktree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findProtected, globToRegExp, normalisePath } from './protected-paths.mjs';
import { runWithTimeout } from './proc.mjs';

// The runner's own commits carry a fixed identity, set for that one command, so
// they do not depend on (or change) the machine's Git configuration. Hooks run.
export const RUNNER_GIT_IDENTITY = Object.freeze({
  name: 'ShipDe Factory Runner',
  email: 'factory-runner@shipde.invalid',
});

/** A bounded reason for a failed Git step; Git's own output is never copied. */
function gitFailure(phase, err) {
  const status = Number.isInteger(err?.status) ? err.status : 'unknown';
  return (
    phase + ': git ' + (phase === 'RUNNER_STAGE_FAILED' ? 'add' : 'commit') + ' exit ' + status
  );
}

// Git's output, including any hook output, stays in private pipes and never
// reaches the runner's own stdout or stderr.
function git(cwd, args, env) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(env ? { env } : {}),
  });
}

/**
 * The environment for the runner's commit: author and committer variables
 * override -c user.* in Git, so ambient values are replaced for this command.
 */
export function runnerCommitEnv(source = process.env) {
  const env = { ...source };
  for (const role of ['AUTHOR', 'COMMITTER']) {
    for (const key of Object.keys(env))
      if (
        key.toUpperCase() === 'GIT_' + role + '_NAME' ||
        key.toUpperCase() === 'GIT_' + role + '_EMAIL'
      )
        delete env[key];
    env['GIT_' + role + '_NAME'] = RUNNER_GIT_IDENTITY.name;
    env['GIT_' + role + '_EMAIL'] = RUNNER_GIT_IDENTITY.email;
  }
  return env;
}

/**
 * Every path the writer changed relative to the base: committed changes,
 * staged and unstaged edits, and untracked files. Renames and copies report
 * both sides. Symlinks are listed separately.
 */
export function collectChanges(workdir, baseSha) {
  const paths = new Set();
  const symlinks = new Set();
  const raw = git(workdir, ['diff', '--raw', '-z', '--find-renames', '--find-copies', baseSha]);
  const fields = raw.split('\0').filter((f) => f !== '');
  for (let i = 0; i < fields.length; ) {
    const meta = fields[i].split(' ');
    const newMode = meta[1];
    const status = meta[4] || '';
    const count = /^[RC]/.test(status) ? 2 : 1;
    const names = fields.slice(i + 1, i + 1 + count).map(normalisePath);
    names.forEach((n) => paths.add(n));
    if (newMode === '120000') symlinks.add(names[names.length - 1]);
    i += 1 + count;
  }
  const untracked = git(workdir, ['ls-files', '--others', '--exclude-standard', '-z'])
    .split('\0')
    .filter(Boolean)
    .map(normalisePath);
  for (const p of untracked) paths.add(p);
  for (const p of paths) {
    let entry = workdir;
    for (const part of p.split('/')) {
      entry = path.join(entry, part);
      const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
      if (!stat) break; // Deleted path.
      if (stat.isSymbolicLink()) {
        symlinks.add(p);
        break;
      }
    }
  }
  return { paths: [...paths].sort(), symlinks: [...symlinks].sort() };
}

export function outOfScope(paths, allowedPaths) {
  const allowed = allowedPaths.map((p) => globToRegExp(normalisePath(p)));
  return paths.filter((p) => !allowed.some((re) => re.test(p)));
}

/**
 * Test runner summary; null when the output has none. Reads `node --test`
 * (`ℹ tests N`) and `bun test` (` N pass`, ` N fail`, `Ran N tests across M files.`).
 * Bun prints ` N error(s)` for errors outside a test; they count as failures.
 */
export function parseTestCounts(text) {
  const read = (name) => {
    const m = text.match(new RegExp(`^ℹ ${name} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tests = read('tests');
  if (tests === null) return parseBunTestCounts(text);
  return {
    tests,
    pass: read('pass'),
    fail: read('fail'),
    skipped: read('skipped'),
    todo: read('todo'),
    cancelled: read('cancelled'),
  };
}

// A step may chain several `bun test` runs (test:factory runs one per file), each with
// its own summary block, so every count is summed over all blocks: a skip or failure
// in any file is seen, not only the first file's.
function parseBunTestCounts(text) {
  const ran = [...text.matchAll(/^Ran (\d+) tests? across \d+ files?\./gm)];
  if (ran.length === 0) return null;
  const sum = (pattern) =>
    [...text.matchAll(new RegExp(`^\\s*(\\d+) ${pattern}$`, 'gm'))].reduce(
      (total, m) => total + Number(m[1]),
      0
    );
  const passLines = [...text.matchAll(/^\s*\d+ pass$/gm)].length;
  return {
    tests: ran.reduce((total, m) => total + Number(m[1]), 0),
    pass: passLines ? sum('pass') : null,
    fail: sum('fail') + sum('errors?'),
    skipped: sum('skip'),
    todo: sum('todo'),
    cancelled: 0,
  };
}

/** Commit and working-tree fingerprint; any change during verification is drift. */
export function treeState(workdir) {
  return {
    head: git(workdir, ['rev-parse', 'HEAD']).trim(),
    status: git(workdir, ['status', '--porcelain', '--untracked-files=all']),
  };
}

/**
 * Playwright JSON reporter summary; null when the log holds no report.
 * @returns {{ expected, unexpected, flaky, skipped } | null}
 */
export function parsePlaywrightStats(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const stats = JSON.parse(text.slice(start, end + 1)).stats;
    if (!stats || typeof stats.expected !== 'number') return null;
    return {
      expected: stats.expected,
      unexpected: stats.unexpected,
      flaky: stats.flaky,
      skipped: stats.skipped,
    };
  } catch {
    return null;
  }
}

function checkCounts(step, text, failures) {
  if (step.kind === 'node-test') {
    const counts = parseTestCounts(text);
    if (!counts) failures.push(`VERIFY_NO_COUNTS: ${step.name} printed no test summary`);
    else {
      if (counts.tests === 0) failures.push(`VERIFY_NO_TESTS: ${step.name} ran 0 tests`);
      if (counts.fail !== 0 || counts.pass !== counts.tests)
        failures.push(`VERIFY_COUNTS: ${step.name} pass ${counts.pass}/${counts.tests}`);
      if (counts.skipped || counts.todo || counts.cancelled)
        failures.push(`VERIFY_SKIPPED: ${step.name} skipped, todo or cancelled tests`);
    }
    return counts;
  }
  if (step.kind === 'playwright-json') {
    const stats = parsePlaywrightStats(text);
    if (!stats) failures.push(`VERIFY_NO_COUNTS: ${step.name} printed no Playwright JSON report`);
    else {
      if (stats.expected === 0) failures.push(`VERIFY_NO_TESTS: ${step.name} ran 0 tests`);
      if (stats.unexpected || stats.flaky)
        failures.push(
          `VERIFY_COUNTS: ${step.name} ${stats.unexpected} failed, ${stats.flaky} flaky`
        );
      if (stats.skipped) failures.push(`VERIFY_SKIPPED: ${step.name} skipped ${stats.skipped}`);
    }
    return stats;
  }
  return null;
}

function changeFailures(changes, item, protectedPatterns) {
  const failures = [];
  if (changes.paths.length === 0) failures.push('NO_CHANGES: the writer changed nothing');

  for (const hit of findProtected(changes.paths, protectedPatterns)) {
    failures.push(`PROTECTED_PATH: ${hit.path} (matches ${hit.pattern})`);
  }
  for (const p of outOfScope(changes.paths, item.allowedPaths)) {
    failures.push(`OUT_OF_SCOPE: ${p}`);
  }
  for (const p of changes.symlinks) failures.push(`SYMLINK: ${p}`);

  return failures;
}

/** Stage only validated paths after a workspace-only writer exits. */
export function commitWriterChanges(workdir, startHead, item, protectedPatterns) {
  try {
    if (treeState(workdir).head !== startHead) return ['HEAD_MOVED: writer changed HEAD'];
    if (git(workdir, ['diff', '--cached', '--name-only', '-z']))
      return ['INDEX_CHANGED: writer staged files'];

    const changes = collectChanges(workdir, item.baseSha);
    const failures = changeFailures(changes, item, protectedPatterns);
    if (failures.length) return failures;
    const pending = collectChanges(workdir, startHead).paths;
    if (!pending.length) return []; // Re-verify an unchanged repair round.

    try {
      git(workdir, ['--literal-pathspecs', 'add', '-A', '--', ...pending]);
    } catch (err) {
      return [gitFailure('RUNNER_STAGE_FAILED', err)];
    }
    const staged = git(workdir, ['diff', '--cached', '--raw', '-z', '--no-renames']);
    if (
      staged
        .split('\0')
        .some((field, index) => index % 2 === 0 && /^:[0-7]+ (120000|160000) /.test(field))
    )
      return ['UNSAFE_INDEX_MODE: staged symlink or gitlink'];
    const stagedPaths = git(workdir, ['diff', '--cached', '--name-only', '-z', '--no-renames'])
      .split('\0')
      .filter(Boolean)
      .map(normalisePath);
    if (stagedPaths.some((p) => !pending.includes(p)))
      return ['INDEX_CHANGED: unexpected staged files'];
    try {
      git(
        workdir,
        [
          '-c',
          'user.name=' + RUNNER_GIT_IDENTITY.name,
          '-c',
          'user.email=' + RUNNER_GIT_IDENTITY.email,
          'commit',
          '-m',
          'Factory replay ' + item.id,
        ],
        runnerCommitEnv()
      );
    } catch (err) {
      return [gitFailure('RUNNER_COMMIT_FAILED', err)];
    }
    return [];
  } catch {
    return ['RUNNER_COMMIT_FAILED: Git could not stage or commit the validated changes'];
  }
}

/**
 * @param {object} o
 * @param {object[]} o.steps     verify steps resolved from the trusted catalog
 * @param {object} o.env         environment for verify commands (already filtered)
 * @param {() => number} o.remainingMs  time left in the item's budget
 * @param {Function} [o.runProcess]     process runner (tests inject one)
 * @returns {Promise<{ ok, failures, changes, verify, verifyWallMs, stopUnverified }>}
 *   stopUnverified is true when a verify step's stop was not proven; the gate
 *   stops at that step and the caller must keep its claims.
 */
export async function runGate({
  workdir,
  item,
  steps,
  env,
  protectedPatterns,
  logDir,
  remainingMs = () => 600_000,
  runProcess = runWithTimeout,
  launchHooks = () => ({}),
}) {
  const changes = collectChanges(workdir, item.baseSha);
  const failures = changeFailures(changes, item, protectedPatterns);
  const status = git(workdir, ['status', '--porcelain']).trim();
  if (status) failures.push('DIRTY_TREE: uncommitted or untracked files remain');

  const verify = [];
  const verifyStarted = Date.now();
  let stopUnverified = false;
  if (failures.length === 0) {
    fs.mkdirSync(logDir, { recursive: true });
    for (const [i, step] of steps.entries()) {
      const timeoutMs = remainingMs();
      if (timeoutMs <= 0) {
        failures.push(`ITEM_DEADLINE: no time left before ${step.name}`);
        break;
      }
      const logFile = path.join(logDir, `verify-${i}-${step.name.replace(/[^\w.-]/g, '_')}.log`);
      const before = treeState(workdir);
      const r = await runProcess(step.command, step.args, {
        cwd: path.join(workdir, step.cwd || '.'),
        env,
        timeoutMs,
        logFile,
        ...launchHooks(`VERIFY:${step.name}`),
      });
      if (!r.stoppedVerified) {
        // Something from this step may still be running in the worktree.
        // Stop the whole pipeline here; nothing else runs.
        failures.push(`VERIFY_STOP_UNVERIFIED: ${step.name}`);
        verify.push({ name: step.name, kind: step.kind, stoppedVerified: false, logFile });
        stopUnverified = true;
        break;
      }
      const after = treeState(workdir);
      const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      const stepFailures = [];
      const counts = checkCounts(step, text, stepFailures);
      verify.push({
        name: step.name,
        kind: step.kind,
        exitCode: r.exitCode,
        timedOut: r.timedOut,
        stoppedVerified: r.stoppedVerified,
        wallTimeMs: r.wallTimeMs,
        peakJobMemoryMb: r.peakJobMemoryMb,
        head: before.head,
        counts,
        logFile,
      });
      if (r.timedOut) failures.push(`VERIFY_TIMEOUT: ${step.name}`);
      else if (r.exitCode !== 0) failures.push(`VERIFY_FAILED: ${step.name} exit ${r.exitCode}`);
      if (r.error) failures.push(`VERIFY_ERROR: ${step.name} ${r.error}`);
      if (before.head !== after.head || before.status !== after.status)
        failures.push(`VERIFY_DRIFT: ${step.name} changed the commit or the working tree`);
      failures.push(...stepFailures);
    }
  }
  return {
    ok: failures.length === 0,
    failures,
    changes,
    verify,
    verifyWallMs: Date.now() - verifyStarted,
    stopUnverified,
  };
}
