import path from 'node:path';
import { AGY_USERS } from './adapters/agy-pool.mjs';
import { CODEX_PROFILE } from './codex-profiles.mjs';
import { claim, readJson, release, stateDir } from './state.mjs';
import { WORK_ITEM_ID } from './workitem.mjs';

export const WRITER_SLOT = 'WRITER-SLOT';

// This reserved ID cannot be used by a Work Item. Older controllers still see
// the legacy slot as held, and reconcile retains it without a matching item.
const PARALLEL_FENCE = '__PARALLEL_WRITER_FENCE__';

function isParallelFence(owner, root) {
  return owner?.id === WRITER_SLOT && owner.itemId === PARALLEL_FENCE && owner.repoRoot === root;
}

/**
 * Install once when the legacy slot is free. Trusted controllers share the
 * same isolated slot root. Drain all controllers before removing the fence.
 */
export function enableParallelSlots(slotRoot) {
  const root = path.resolve(slotRoot);
  const result = claim(root, WRITER_SLOT, {
    meta: { itemId: PARALLEL_FENCE, repoRoot: root },
  });
  if (result.ok || isParallelFence(result.holder, root)) return { ok: true };
  return result;
}

function writerSlotId(adapter, profile) {
  if (adapter === 'codex' && typeof profile === 'string' && CODEX_PROFILE.test(profile))
    return 'WRITER-PROFILE-' + profile.toUpperCase();
  if (adapter === 'agy' && AGY_USERS.includes(profile))
    return 'WRITER-PROFILE-' + profile.toUpperCase();
  if (adapter === 'claude' && profile === null) return 'WRITER-PROFILE-CLAUDE';
  return null;
}

/**
 * Reserve both the profile and item across checkout directories. A successful
 * caller releases only after persisting stop evidence, as with the legacy slot.
 */
export function claimParallelWriter(slotRoot, { adapter, profile, itemId, repoRoot, runId }) {
  const slotId = writerSlotId(adapter, profile);
  if (!slotId || typeof itemId !== 'string' || !WORK_ITEM_ID.test(itemId))
    return { ok: false, reason: 'INVALID_RESERVATION' };
  if (
    typeof runId !== 'string' ||
    !runId ||
    typeof repoRoot !== 'string' ||
    !path.isAbsolute(repoRoot)
  )
    return { ok: false, reason: 'INVALID_RESERVATION' };
  const root = path.resolve(slotRoot);
  const fence = readJson(path.join(stateDir(root), 'claims', WRITER_SLOT, 'owner.json'));
  if (!isParallelFence(fence, root)) return { ok: false, reason: 'PARALLEL_FENCE_REQUIRED' };

  const machineItemId = 'WRITER-ITEM-' + itemId;
  const options = { runId, meta: { repoRoot: path.resolve(repoRoot), itemId } };
  const machineItem = claim(root, machineItemId, options);
  if (!machineItem.ok) return { ...machineItem, reason: 'ITEM_BUSY' };
  const slot = claim(root, slotId, options);
  if (!slot.ok) {
    release(root, machineItemId, runId);
    return { ...slot, reason: 'PROFILE_BUSY' };
  }
  return {
    ok: true,
    release: () => release(root, slotId, runId) && release(root, machineItemId, runId),
  };
}
