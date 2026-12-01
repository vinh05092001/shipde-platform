// Connects the scheduled-task launcher to the runner as a writer.
import { agyStopProven, MAX_TIMEOUT_SEC } from './agy-launcher.mjs';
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
  let saved = false;
  // The launcher cuts the time to what the item's deadline leaves.
  const r = await runAgy({
    user,
    prompt,
    cwd,
    attempt,
    deadlineAt,
    timeoutSec: MAX_TIMEOUT_SEC,
    onStop: (stopped) => {
      onLaunch({ ...launch, ...stopped });
      saved = true;
    },
  });
  const launched = r.launched !== false;
  const completed = { ...launch, jobId: r.jobId, stopEvidence: r.stopEvidence };
  const stoppedVerified = !launched || agyStopProven(completed);
  if (launched && !saved) onLaunch(completed);
  return {
    ...r,
    launched,
    stoppedVerified,
    error:
      r.error ??
      (!stoppedVerified
        ? `AGY job state ${r.state}: stop unconfirmed by Task Scheduler and receipt`
        : launched && r.state !== 'ok'
          ? `AGY job state ${r.state}`
          : undefined),
    wallTimeMs: Date.now() - startedAt,
  };
}
