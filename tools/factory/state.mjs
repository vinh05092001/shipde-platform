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

/**
 * After a restart: a claim whose owner process is gone is stale. Record the
 * interrupted attempt on the checkpoint and free the claim, so the item can be
 * resumed from its last checkpoint. A claim without a readable owner is kept;
 * it may be mid-write by a live runner.
 *
 * @returns {{ id, action: 'KEPT_LIVE' | 'KEPT_UNREADABLE' | 'FREED_STALE', owner }[]}
 */
export function reconcileClaims(root, { alive = isAlive, now = Date.now() } = {}) {
  const base = path.join(stateDir(root), 'claims');
  if (!fs.existsSync(base)) return [];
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
    const cp = readCheckpoint(root, id);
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
