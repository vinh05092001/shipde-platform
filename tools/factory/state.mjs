// Durable runner state on disk: claims, checkpoints and attempts.
// Every write goes to a temporary file first and is renamed into place, so a
// crash leaves either the old or the new file, never half of one.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAlive } from './proc.mjs';
import { agyStopProven, releaseAgyMailbox } from './adapters/agy-launcher.mjs';

export function stateDir(root) {
  return path.join(root, '.factory');
}

export function itemDir(root, id) {
  return path.join(stateDir(root), 'items', id);
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function claimDir(root, id) {
  return path.join(stateDir(root), 'claims', id);
}

/**
 * Claim a work item for one runner. mkdir is atomic on NTFS and POSIX, so only
 * one caller can create the claim directory. The owner file is written after
 * the directory exists; a claim with no readable owner is treated as held.
 *
 * @returns {{ ok: true, claim } | { ok: false, reason, holder }}
 */
export function claim(
  root,
  id,
  { runId = randomUUID(), pid = process.pid, now = Date.now(), meta = {} } = {}
) {
  const dir = claimDir(root, id);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.mkdirSync(dir);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { ok: false, reason: 'CLAIMED', holder: readJson(path.join(dir, 'owner.json')) };
    }
    throw err;
  }
  // meta locates the evidence for this claim (for the machine-wide writer
  // slot: the repository and item whose checkpoint describes the run).
  const owner = { id, runId, pid, claimedAt: new Date(now).toISOString(), ...meta };
  writeJsonAtomic(path.join(dir, 'owner.json'), owner);
  return { ok: true, claim: owner };
}

/** Release only a claim this run owns. */
export function release(root, id, runId) {
  const dir = claimDir(root, id);
  const owner = readJson(path.join(dir, 'owner.json'));
  if (!owner || owner.runId !== runId) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Move a directory out of the way under a name derived from the owner that
 * was observed. rename is atomic and fails when the target exists, so a
 * second actor working from the same old observation cannot move a directory
 * that has since gained a new owner: its rename collides with the tombstone
 * the first actor left. Tombstones are kept for this reason.
 *
 * @returns true when this call moved the directory
 */
export function moveToTombstone(dir, tombRoot, name) {
  fs.mkdirSync(tombRoot, { recursive: true });
  try {
    fs.renameSync(dir, path.join(tombRoot, name));
    return true;
  } catch (err) {
    if (err && ['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EBUSY'].includes(err.code)) return false;
    throw err;
  }
}

/**
 * Free a claim judged stale from `observed`. The claim moves to a tombstone
 * named after the observed run, and the moved owner file is checked to be the
 * observed one; if it is not, it is moved back.
 *
 * @returns true when the observed stale claim was freed
 */
export function freeStaleClaim(root, id, observed) {
  const dir = claimDir(root, id);
  const tombs = path.join(stateDir(root), 'claims-freed');
  const name = `${id}.${observed.runId}`;
  if (!moveToTombstone(dir, tombs, name)) return false;
  const moved = readJson(path.join(tombs, name, 'owner.json'));
  if (!moved || moved.runId !== observed.runId) {
    // Not the claim we judged. Put it back where its owner expects it.
    fs.renameSync(path.join(tombs, name), dir);
    return false;
  }
  return true;
}

/**
 * Take over a reconcile lock whose observed owner is dead, using the same
 * tombstone rename keyed by that owner's token.
 */
export function takeOverStaleLock(root, observed) {
  const dir = path.join(stateDir(root), 'reconcile.lock');
  const tombs = path.join(stateDir(root), 'reconcile-locks-freed');
  const name = String(observed.token);
  if (!moveToTombstone(dir, tombs, name)) return false;
  const moved = readJson(path.join(tombs, name, 'owner.json'));
  if (!moved || moved.token !== observed.token) {
    fs.renameSync(path.join(tombs, name), dir);
    return false;
  }
  return true;
}

/**
 * Only one reconcile at a time per state directory. Returns a release
 * function, or null when another live reconcile holds the lock or the lock
 * cannot be proven stale.
 */
function lockReconcile(root, alive) {
  const dir = path.join(stateDir(root), 'reconcile.lock');
  fs.mkdirSync(stateDir(root), { recursive: true });
  const token = randomUUID();
  for (let i = 0; i < 2; i += 1) {
    try {
      fs.mkdirSync(dir);
      writeJsonAtomic(path.join(dir, 'owner.json'), { pid: process.pid, token });
      return () => {
        // Release only our own lock, by moving it to a name only we use.
        const owner = readJson(path.join(dir, 'owner.json'));
        if (!owner || owner.token !== token) return;
        const tombs = path.join(stateDir(root), 'reconcile-locks-freed');
        if (moveToTombstone(dir, tombs, `${token}.done`))
          fs.rmSync(path.join(tombs, `${token}.done`), { recursive: true, force: true });
      };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const owner = readJson(path.join(dir, 'owner.json'));
      if (!owner || !owner.token || alive(owner.pid)) return null;
      if (!takeOverStaleLock(root, owner)) return null;
    }
  }
  return null;
}

/**
 * Whether the last launch recorded on a checkpoint is proven stopped.
 * Proof is either the host's receipt with no active process left in the job,
 * or the host gone after it wrote started.json (the child was in the job, and
 * the job dies with the host's handle: KILL_ON_JOB_CLOSE). Anything else,
 * including a launch whose host pid was never recorded, is not proof.
 */
export function launchStopProven(launch, alive = isAlive) {
  if (!launch) return true;
  // The supervisor confirmed nothing was started (the launch record could not
  // be written, so no host was spawned).
  if (launch.notLaunched === true) return true;
  if (launch.launcher === 'agy-pool') return agyStopProven(launch);
  const receipt = launch.receiptPath ? readJson(launch.receiptPath) : null;
  if (receipt && receipt.activeAfter === 0) return true;
  const started = launch.startedPath ? readJson(launch.startedPath) : null;
  const hostPid = launch.hostPid ?? started?.hostPid;
  if (hostPid && !alive(hostPid) && started) return true;
  return false;
}

/**
 * After a restart. A claim is freed only when all of these hold: the owner file
 * is readable, the owner runner is gone, a checkpoint for that exact run is
 * found, that run is not stop-unverified, and its last launch (writer or verify
 * step) is proven stopped. Freed items with a RUNNING checkpoint are marked
 * INTERRUPTED so they resume from their checkpoint. Anything else is kept.
 *
 * Item claims read checkpoints from `checkpointRoot` (default `root`). The
 * machine-wide writer slot records the repository and item that own it, and
 * its evidence is read from there, whichever checkout runs the reconcile.
 *
 * @returns {{ id, action: string, owner }[]} action is FREED_STALE or one of
 *   KEPT_LIVE, KEPT_UNREADABLE, KEPT_NO_EVIDENCE, KEPT_RUN_MISMATCH,
 *   KEPT_STOP_UNVERIFIED, KEPT_LAUNCH_UNPROVEN, KEPT_MAILBOX, KEPT_CHANGED_OWNER, RECONCILE_BUSY
 */
export function reconcileClaims(
  root,
  { alive = isAlive, now = Date.now(), checkpointRoot = root } = {}
) {
  const base = path.join(stateDir(root), 'claims');
  if (!fs.existsSync(base)) return [];
  const unlock = lockReconcile(root, alive);
  if (!unlock) return [{ id: null, action: 'RECONCILE_BUSY', owner: null }];
  try {
    return reconcileLocked(root, base, checkpointRoot, alive, now);
  } finally {
    unlock();
  }
}

function reconcileLocked(root, base, checkpointRoot, alive, now) {
  const results = [];
  for (const id of fs.readdirSync(base)) {
    const dir = path.join(base, id);
    const owner = readJson(path.join(dir, 'owner.json'));
    if (!owner) {
      results.push({ id, action: 'KEPT_UNREADABLE', owner: null });
      continue;
    }
    if (alive(owner.pid)) {
      results.push({ id, action: 'KEPT_LIVE', owner });
      continue;
    }
    // Where the evidence for this claim lives: the slot names its owner item.
    const evidenceRoot = owner.repoRoot ?? checkpointRoot;
    const evidenceItem = owner.itemId ?? id;
    const cp = readCheckpoint(evidenceRoot, evidenceItem);
    if (owner.itemId && !cp) {
      results.push({ id, action: 'KEPT_NO_EVIDENCE', owner });
      continue;
    }
    // A checkpoint with no run id is not evidence for this run either.
    if (cp && cp.runId !== owner.runId) {
      results.push({ id, action: owner.itemId ? 'KEPT_NO_EVIDENCE' : 'KEPT_RUN_MISMATCH', owner });
      continue;
    }
    if (cp && cp.status === 'BLOCKED_STOP_UNVERIFIED') {
      results.push({ id, action: 'KEPT_STOP_UNVERIFIED', owner });
      continue;
    }
    if (cp && !launchStopProven(cp.launch, alive)) {
      results.push({ id, action: 'KEPT_LAUNCH_UNPROVEN', owner });
      continue;
    }
    if (
      cp?.launch?.launcher === 'agy-pool' &&
      cp.launch.mailboxRoot &&
      !releaseAgyMailbox(cp.launch)
    ) {
      results.push({ id, action: 'KEPT_MAILBOX', owner });
      continue;
    }
    if (!owner.itemId && cp && cp.status === 'RUNNING') {
      writeCheckpoint(checkpointRoot, id, {
        ...cp,
        status: 'INTERRUPTED',
        interruptedAt: new Date(now).toISOString(),
        note: `owner pid ${owner.pid} was not running at reconcile`,
      });
    }
    if (!freeStaleClaim(root, id, owner)) {
      results.push({ id, action: 'KEPT_CHANGED_OWNER', owner });
      continue;
    }
    results.push({ id, action: 'FREED_STALE', owner });
  }
  return results;
}

export function readCheckpoint(root, id) {
  return readJson(path.join(itemDir(root, id), 'checkpoint.json'));
}

export function writeCheckpoint(root, id, checkpoint) {
  writeJsonAtomic(path.join(itemDir(root, id), 'checkpoint.json'), {
    ...checkpoint,
    updatedAt: new Date().toISOString(),
  });
}

export function appendJsonl(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
}
