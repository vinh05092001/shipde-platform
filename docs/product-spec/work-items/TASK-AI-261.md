# TASK-AI-261 — Add agy09 and agy10 as AGY workers and keep agy08 as coordinator

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-261` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 379 |
| Base | `0bafd976` |
| Difficulty | L4 |
| Risk | Security: decides which Windows users the Factory may ask to run AGY, and changes POLICY D4. Explicit human sign-off is needed before merge. |
| Reuse Decision | IN_REPO: `AGY_USERS` in `tools/factory/adapters/agy-pool.mjs`, which the runner, launcher and directory check already use |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-261-agy-workers` |
| Allowed paths | `agy-pool.mjs`, `agy-writer.mjs`, `agy-worker.ps1`, `deploy-agy-pool.ps1` and the AGY tests in `tools/factory/adapters/`, the `agy` note in `tools/factory/adapters.json`, `tools/factory/dashboard.mjs` and its test, `POLICY.md` (D4), `docs/ai-factory/Decision-Log.md`, this Work Item and its register row |

## Outcome

The Factory accepts nine AGY workers: agy01 to agy07, agy09 and agy10. agy08 stays the coordinator
and is refused as a worker. The dashboard shows the directory check result for agy09 and agy10
instead of a fixed `MONITOR_ONLY`. This replaces the monitor-only rule for these two accounts in
TASK-AI-260 AC5. Nothing is enabled: the adapter stays `verified: false`.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The worker list is exactly agy01 to agy07, agy09 and agy10. The directory check covers each of them in its own directory. | `agy-pool.test.mjs` |
| AC2 | The runner launches agy09 and agy10 as their own users, pins them and keeps both claims. The runner and launcher refuse agy08. | `agy-writer.test.mjs`, `agy-launcher.test.mjs` |
| AC3 | The worker script accepts agy09 and agy10. It refuses agy08, agy00, agy010 and agy11. | `agy-launcher.test.mjs` (Windows) |
| AC4 | The deployment script's default list and name check match the worker list. | Checked without running the script; see the PR |
| AC5 | The dashboard lists agy01 to agy10 once each, in order. agy08 is always `COORDINATOR`. agy09 and agy10 show their own directory check result. Without one, they are never `READY`, even if their Windows task is ready or running. | `dashboard.test.mjs` |
| AC6 | POLICY D4 names the same workers and says agy08 is never a worker. The rest of D4 is unchanged. The Decision-Log keeps the operator's direct answers apart from relays. | Review |

## WHERE (key files and lines)

- `tools/factory/adapters/agy-pool.mjs:20` is the list for the runner, launcher, directory check and dashboard accounts.
- `tools/factory/adapters/agy-worker.ps1:17` and `tools/factory/adapters/deploy-agy-pool.ps1:99` have the same users as a name pattern. `deploy-agy-pool.ps1:21` is the default list.
- `tools/factory/dashboard.mjs:12` lists the accounts; `:310` keeps agy08 as coordinator; `:600` reads the check results.

## Verification commands

```sh
node --test tools/factory/adapters/agy-pool.test.mjs tools/factory/adapters/agy-writer.test.mjs tools/factory/adapters/agy-launcher.test.mjs tools/factory/dashboard.test.mjs
npm run test:factory
node tools/ai-brain/validate-work-item.js --wi TASK-AI-261 --file docs/product-spec/work-items/TASK-AI-261.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node --test tools/factory/adapters/agy-pool.test.mjs tools/factory/adapters/agy-writer.test.mjs tools/factory/adapters/agy-launcher.test.mjs tools/factory/dashboard.test.mjs
```

The tests were written before the code. On `0bafd976`:

- `agy-pool.test.mjs`: 2 of 5 tests fail (the exact list and the result count).
- `agy-writer.test.mjs`: 2 of 6 fail. One is the agy09 and agy10 launch. The other fails because the
  refusal message changed; agy08 was already refused.
- `agy-launcher.test.mjs`: 1 of 9 fails (the worker script's names).
- `dashboard.test.mjs`: the file does not load, because `readinessProbes` does not exist yet. This
  does not show each dashboard rule. The PR lists what happened when each rule was changed.

With the change, all 35 tests pass on Windows.

## Limits

- The tests use a stand-in scheduler, clock and directory check. The worker name test starts the
  real script with no claim, so it stops before any job. No real AGY, scheduled task or agy user
  was used.
- The users are named in `AGY_USERS`, two PowerShell patterns, the deployment default and the
  dashboard's result pattern. Nothing generates these from one list.
- `READY` is only a directory permission check. The dashboard's task column reads the legacy
  `ShipDe-agyNN` tasks, not the Factory tasks. Neither shows that AGY can run.
- The directories, permissions and Factory tasks for agy09 and agy10 were not created, changed or
  checked. The operator must set them up.
- Until the agy09 and agy10 directories pass the check, `agy-pool.mjs` exits with code 1, even if
  the other seven pass. Each worker's own result still decides whether it can launch.
- TASK-AI-252 and TASK-AI-257 keep their original agy01 to agy07 text as records of that work.
  Their other limits before a pilot still apply.
