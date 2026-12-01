// Connects the AGY launcher to the runner as a writer. AGY runs in another
// user's scheduled task, so no local job host can prove that it stopped. The
// launch record therefore has no proof files: state.mjs never reads it as
// stopped, and the runner keeps the item and the writer slot claimed.
import { MAX_TIMEOUT_SEC } from './agy-launcher.mjs';
import { AGY_USERS } from './agy-pool.mjs';

const LAUNCHER = 'agy-pool';

/** Why a launcher adapter cannot run this item, or null. */
export function launcherProblem(adapter, item) {
  if (adapter.launcher !== LAUNCHER) return `unknown launcher ${adapter.launcher}`;
  if (!AGY_USERS.includes(item.writer.profile))
    return 'writer.profile must name one agy worker: ' + AGY_USERS.join(', ');
  return null;
}

/** Run one AGY job and report it in the shape the runner reads. */
export async function runAgyWriter({ runAgy, user, prompt, cwd, attempt, deadlineAt, onLaunch }) {
  const launch = { launcher: LAUNCHER, user, attempt };
  // Recorded before the start, so a crash at any later point keeps the claims.
  onLaunch(launch);
  const startedAt = Date.now();
  // The launcher cuts the time to what the item's deadline leaves.
  const r = await runAgy({
    user,
    prompt,
    cwd,
    attempt,
    deadlineAt,
    timeoutSec: MAX_TIMEOUT_SEC,
  });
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
