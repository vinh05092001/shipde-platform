# TASK-AI-257 — Let the factory runner call the AGY launcher and keep its claims

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-257` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 378 |
| Base | `7d112cf7` |
| Difficulty | L4 |
| Risk | Security: decides whether the runner may free its claims after it asks another Windows user's task to start. Explicit human sign-off is needed before merge. |
| Reuse Decision | IN_REPO: `runAgyJob` in `tools/factory/adapters/agy-launcher.mjs`; the runner's launch record, claims and checkpoint |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-257-agy-runner` |
| Allowed paths | `tools/factory/adapters/agy-writer.mjs` and its test, the writer launch, admission and profile pin in `tools/factory/runner.mjs`, the deadline and scheduler time limits in `tools/factory/adapters/agy-launcher.mjs`, the `agy` note in `tools/factory/adapters.json`, the `test:factory` list, this Work Item and its register row |

## Outcome

TASK-AI-252 added a launcher for AGY, but the runner could not call it. An `agy` adapter with
`verified: true` crashed the runner during admission, because a launcher has no `args`. The runner
now calls the launcher. Once a start was requested, it never treats AGY as stopped. Nothing is
enabled: the adapter stays `verified: false`.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The runner refuses a launcher adapter before it creates any state if the launcher is unknown, the item does not name one of agy01 to agy07 in `writer.profile`, the adapter is not verified, or the risk is L3 or L4 (the `agy` entry has no top tier). | `agy-writer.test.mjs` |
| AC2 | The launch, with its agy user, is on the checkpoint before the start. It has no proof files, so reconcile never reads it as stopped. After the launcher returns, the record also has the `jobId`. | `agy-writer.test.mjs` |
| AC3 | Once a start was requested, the run ends as `BLOCKED_STOP_UNVERIFIED` and keeps the item claim and the writer slot. This holds for an `ok` report, no result, an unconfirmed start, and a launcher that claims a stop. A launcher that throws also keeps both claims. No gate or repair round follows. | `agy-writer.test.mjs` |
| AC4 | If the launcher refuses before the start, the run ends as `BLOCKED_ISOLATION` with the reason, or `BLOCKED_DEADLINE` if too little time is left. Both claims are freed, and no repair round follows. | `agy-writer.test.mjs` |
| AC5 | An item stays on its first agy user (POLICY D4). The launcher gets the item's absolute deadline. It sets the job's time after the directory check. Just before the start, it checks that the job and two scheduler calls still fit. If not, it removes its mailbox claim and does not ask for a start. Each scheduler call has a 10-second limit. The wait for a result ends early enough to end the task before the deadline. | `agy-writer.test.mjs`; the limit on a real `schtasks` call is checked by review |

## WHERE (key files and lines)

- `tools/factory/adapters/agy-writer.mjs` checks the adapter, records the launch before the start, and reports every requested start as not stopped.
- `tools/factory/adapters/agy-launcher.mjs:105` sets the job's time; `:143` checks it before the start; `:165` limits the wait; `:51` limits each scheduler call.
- `tools/factory/runner.mjs:226` checks a launcher adapter; `:311` pins the profile; `:466` calls the launcher; `:553` ends the run after a refusal.

## Verification commands

```sh
node --test tools/factory/adapters/agy-writer.test.mjs
npm run test:factory
node tools/ai-brain/validate-work-item.js --wi TASK-AI-257 --file docs/product-spec/work-items/TASK-AI-257.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node --test tools/factory/adapters/agy-writer.test.mjs
```

Both sets of tests were written before their code.

- On `7d112cf7`, the first 4 tests all fail with `adapter.args is not iterable`. This shows the
  crash, but not each rule.
- On `3007d40c`, the deadline test fails. With a 120-second item and a 125-second directory check,
  the start was requested at 125 seconds and the end at 245. The test stopped at this first
  failure. The case where AGY fits but the scheduler calls do not was added after the fix.

With the change, all 5 tests pass. For the rules, 19 guards were removed or changed one at a time
in a scratch copy. The unchanged copy passes 5 of 5, and each change makes at least one test fail:

- AC1: the launcher name check and the agy user check. The existing verified and tier checks were
  not part of this comparison.
- AC2: the launch record before the start, and the `jobId` on it.
- AC3: never trusting a stop claimed by the launcher.
- AC4: recording a refusal as not launched, and ending the run.
- AC5, user: choosing the user to pin, checking it, and saving it on the final checkpoint.
- AC5, time: passing the deadline on, refusing when no time is left, cutting the job's time, the
  check before the start, its room for the scheduler calls, removing the mailbox claim, cutting
  the wait, its room to end the task, and reporting `BLOCKED_DEADLINE`.

## Limits

- Tests use the real launcher with a stand-in scheduler, clock and directory check. Two cases
  replace the launcher to claim a stop or to throw. No real AGY, scheduled task or agy user was
  used.
- A requested start blocks the machine's writer slot until the operator confirms that AGY stopped
  and clears the runner's two claims and the mailbox claim. No AGY work can reach
  `VERIFIED_LOCAL`. This needs the supervisor described in TASK-AI-252, which is not built.
- The directory check has no time limit of its own. If it runs past the deadline, the run ends late,
  but no start is requested.
- The scheduler may start the task late, and AGY's own time counts from then. If the start is not
  confirmed, the launcher does not end the task. Either way, AGY may still run after the deadline,
  so the claims stay.
- If the launcher throws, both claims stay, but the checkpoint status is `BLOCKED_REPAIR`.
- AGY does not get the writer environment or the scope hook. It gets the default model, and its
  token use is not parsed. Its output stays in the mailbox and is not copied to the round's log.
- The brief asks the writer to commit. Whether an agy user can do that in a worktree is not tested.
- The other pre-pilot limits in TASK-AI-252 still apply: deployment, POLICY D4,
  `--dangerously-skip-permissions`, the permissions on `agy.exe` and access to the work root.
