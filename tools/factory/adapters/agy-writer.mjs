// Connects the AGY launcher to the runner as a writer. AGY runs in another
// user's scheduled task, so no local job host can prove that it stopped. The
// launch record therefore has no proof files: state.mjs never reads it as
// stopped, and the runner keeps the item and the writer slot claimed.
import { RESULT_GRACE_MS } from './agy-launcher.mjs';
import { AGY_USERS } from './agy-pool.mjs';

const LAUNCHER = 'agy-pool';

/** Time kept back from the item's budget for the launcher's wait for a result. */
export const launcherGraceMs = (adapter) => (adapter.launcher ? RESULT_GRACE_MS : 0);

/** Why a launcher adapter cannot run this item, or null. */
export function launcherProblem(adapter, item) {
  if (adapter.launcher !== LAUNCHER) return `unknown launcher ${adapter.launcher}`;
  if (!AGY_USERS.includes(item.writer.profile))
    return 'writer.profile must name one agy user, agy01 to agy07';
  return null;
}

/** Run one AGY job and report it in the shape the runner reads. */
export async function runAgyWriter({ runAgy, user, prompt, cwd, attempt, timeoutMs, onLaunch }) {
  const launch = { launcher: LAUNCHER, user, attempt };
  // Recorded before the start, so a crash at any later point keeps the claims.
  onLaunch(launch);
  const startedAt = Date.now();
  const r = await runAgy({ user, prompt, cwd, attempt, timeoutSec: Math.ceil(timeoutMs / 1000) });
  const launched = r.launched !== false;
  if (launched) onLaunch({ ...launch, jobId: r.jobId });
  return {
    ...r,
    launched,
    // Only a refusal before the start means that nothing is running.
    stoppedVerified: !launched,
    error: r.error ?? `AGY job state ${r.state}: a report, not proof of a stop`,
    wallTimeMs: Date.now() - startedAt,
  };
}
