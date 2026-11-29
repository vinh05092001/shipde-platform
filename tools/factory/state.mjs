// Durable runner state on disk: claims, checkpoints and attempts.
// Every write goes to a temporary file first and is renamed into place, so a
// crash leaves either the old or the new file, never half of one.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAlive } from './proc.mjs';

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
  { runId = randomUUID(), pid = process.pid, now = Date.now() } = {}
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
  const owner = { id, runId, pid, claimedAt: new Date(now).toISOString() };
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

function runIdsWithUnprovenStop(root) {
  const items = path.join(stateDir(root), 'items');
  const ids = new Set();
  if (!fs.existsSync(items)) return ids;
  for (const id of fs.readdirSync(items)) {
    const cp = readCheckpoint(root, id);
    if (cp && cp.status === 'BLOCKED_STOP_UNVERIFIED' && cp.runId) ids.add(cp.runId);
  }
  return ids;
}

/**
 * After a restart. A claim is freed only when all of these hold: its owner file
 * is readable, the owner process is gone, the item's checkpoint (if any) names
 * the same run, and that run is not one whose writer stop was never proven.
 * Freed items with a RUNNING checkpoint are marked INTERRUPTED so they resume
 * from their checkpoint. Anything else is kept for a person to look at.
 *
 * @returns {{ id, action: string, owner }[]} action is FREED_STALE or one of
 *   KEPT_LIVE, KEPT_UNREADABLE, KEPT_RUN_MISMATCH, KEPT_STOP_UNVERIFIED
 */
export function reconcileClaims(root, { alive = isAlive, now = Date.now() } = {}) {
  const base = path.join(stateDir(root), 'claims');
  if (!fs.existsSync(base)) return [];
  const unproven = runIdsWithUnprovenStop(root);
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
    if (unproven.has(owner.runId)) {
      results.push({ id, action: 'KEPT_STOP_UNVERIFIED', owner });
      continue;
    }
    const cp = readCheckpoint(root, id);
    if (cp && cp.runId && cp.runId !== owner.runId) {
      results.push({ id, action: 'KEPT_RUN_MISMATCH', owner });
      continue;
    }
    if (cp && cp.status === 'RUNNING') {
      writeCheckpoint(root, id, {
        ...cp,
        status: 'INTERRUPTED',
        interruptedAt: new Date(now).toISOString(),
        note: `owner pid ${owner.pid} was not running at reconcile`,
      });
    }
    fs.rmSync(dir, { recursive: true, force: true });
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
