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
| Allowed paths | `tools/factory/adapters/agy-writer.mjs` and its test, the writer launch, admission and profile pin in `tools/factory/runner.mjs`, the exported wait in `tools/factory/adapters/agy-launcher.mjs`, the `agy` note in `tools/factory/adapters.json`, the `test:factory` list, this Work Item and its register row |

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
| AC4 | If the launcher refuses before the start, the run ends as `BLOCKED_ISOLATION` with the reason. Both claims are freed, and no repair round follows. | `agy-writer.test.mjs` |
| AC5 | An item stays on its first agy user (POLICY D4). The launcher's wait for a result fits in the item's budget. If no time is left for AGY, nothing launches. | `agy-writer.test.mjs` |

## WHERE (key files and lines)

- `tools/factory/adapters/agy-writer.mjs` checks the adapter, records the launch before the start, and reports every requested start as not stopped.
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

The tests were written first. On `7d112cf7`, all 4 fail with the same error: `adapter.args is not
iterable`. This shows the crash, but not each rule. With the change, all 4 pass.

For the rules, 11 guards were removed or changed one at a time in a scratch copy. The unchanged
copy passes 4 of 4, and each change makes at least one test fail:

- AC1: the launcher name check and the agy user check. The existing verified and tier checks were
  not part of this comparison.
- AC2: the launch record before the start, and the `jobId` on it.
- AC3: never trusting a stop claimed by the launcher.
- AC4: recording a refusal as not launched, and ending the run.
- AC5: choosing the user to pin, checking it, saving it on the final checkpoint, and keeping back
  time for the launcher's wait.

## Limits

- Tests use the real launcher with a stand-in scheduler, clock and directory check. Two cases
  replace the launcher to claim a stop or to throw. No real AGY, scheduled task or agy user was
  used.
- A requested start blocks the machine's writer slot until the operator confirms that AGY stopped
  and clears the runner's two claims and the mailbox claim. No AGY work can reach
  `VERIFIED_LOCAL`. This needs the supervisor described in TASK-AI-252, which is not built.
- AGY does not get the writer environment or the scope hook. It gets the default model, and its
  token use is not parsed. Its output stays in the mailbox and is not copied to the round's log.
- The brief asks the writer to commit. Whether an agy user can do that in a worktree is not tested.
- The other pre-pilot limits in TASK-AI-252 still apply: deployment, POLICY D4,
  `--dangerously-skip-permissions`, the permissions on `agy.exe` and access to the work root.
