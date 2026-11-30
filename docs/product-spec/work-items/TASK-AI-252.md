# TASK-AI-252 — Launch one AGY job as an agy user through the factory's own task

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-252` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 369 |
| Base | `bf1d7ce8` (TASK-AI-248), then `main` once it merges |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-252-agy-pool-adapter` |
| Allowed paths | `tools/factory/adapters/agy-launcher.mjs`, `agy-worker.ps1`, `deploy-agy-pool.ps1` and the launcher test, `tools/factory/test-fixtures/fake-agy.mjs`, the `agy` entry in `tools/factory/adapters.json`, the launcher guard in `tools/factory/adapters/contract.mjs` and its test, the `test:factory` list, this Work Item and its register row |

## Outcome

AGY signs in once per Windows user, so the factory can only use agy01..agy07 by running AGY as
those users. The existing `\ShipDe\ShipDe-agyNN` tasks run the legacy worker in
`C:\Tools\agy-pool`, and they use the mailbox `C:\Tools\agy-runs`. Both folders inherit
`Authenticated Users: Modify`, so the factory does not use them. This item adds the factory's own
worker, a launcher, and a one-time deployment script for the operator. Nothing is enabled: the
adapter stays `verified: false`.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The launcher refuses an unknown user, a bad timeout, an empty prompt, a relative `cwd` or a pilot directory that fails the ACL check, and writes nothing. Otherwise it writes `job.json` atomically with a fresh 32-hex `jobId`, removes any earlier `result.json`, and starts `\ShipDe\ShipDe-Factory-agyNN`. | `agy-launcher.test.mjs` |
| AC2 | Only a `result.json` carrying the same `jobId` is an answer. A stale or foreign result, or none before the deadline, ends the task and reports no result and no output. | Launcher test |
| AC3 | A launch counts as stopped only when no `agy.exe` owned by that user is left. An unreadable process list is not a proven stop. Output is redacted, and a log over the size limit gives no output for usage. | Launcher test |
| AC4 | The worker runs only a job with a valid id, an absolute existing `cwd`, a non-empty prompt, a plain model name and a 1 to 14400 s timeout. It answers with that id, refuses others with `invalid` (or with no result when there is no valid id), and stops a hung AGY with its process tree at the timeout. | Launcher test running the real worker with a stand-in AGY (Windows) |
| AC5 | The deployment script refuses to run without elevation. It installs the worker in a folder that only SYSTEM and Administrators can change, and registers `ShipDe-Factory-agy01..07` with each user's password, which is never stored. The legacy tasks and folders are left alone, with a warning printed about them. | Script review; it is not run by an agent |

## Limits

- The runner does not call the launcher yet, and the adapter stays `verified: false`.
- The operator must run the deployment script. POLICY D4 requires checking, before any AGY pilot,
  that AGY is used through a route Google supports for scripted use.
- AGY token use is not parsed.
