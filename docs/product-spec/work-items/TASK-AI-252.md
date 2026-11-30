# TASK-AI-252 — Launch one AGY job as an agy user through the factory's own task

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-252` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 369 |
| Base | `28827f58` |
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
| AC1 | The launcher refuses an unknown user, a bad timeout or attempt, an empty prompt, a relative `cwd` or a pilot directory that fails the ACL check, and writes nothing. Otherwise it takes an exclusive claim on that user's mailbox (a directory only one creator can make), writes `jobs/<jobId>/job.json` with a fresh 32-hex `jobId` and the attempt, and starts `\ShipDe\ShipDe-Factory-agyNN`. | `agy-launcher.test.mjs` |
| AC2 | A launch counts as stopped only when `jobs/<jobId>/result.json` has the same `jobId` and attempt and the worker's Job Object reports 0 active processes. Only then is the claim released. No result, a foreign or unproven result, or a scheduler error on start keeps the claim. A second launch is then refused and overwrites nothing, including when the start failed but the task took the job. | Launcher tests |
| AC3 | Output is redacted. No result, or a log over the size limit, gives no output for usage. | Launcher tests for redaction and no result; the size limit is checked by review |
| AC4 | The worker runs only the claimed job, once, inside the Job Object host (`job-host.ps1`), with the prompt on stdin and not on the command line. It answers with the job's id and attempt. At the timeout it stops AGY and its process tree. It refuses, as `invalid`, a `cwd` outside the work root or reached through a link. Without a valid claimed id it writes no result. | Launcher tests running the real worker and Job Object host with a stand-in AGY (Windows) |
| AC5 | The deployment script refuses to run without elevation. It needs `-WorkRoot`: an existing directory that is not a drive root and is not reached through a link. It installs the worker and `job-host.ps1` in a folder that only SYSTEM and Administrators can change, and registers `ShipDe-Factory-agy01..07` for that work root with each user's password, which is never stored. The legacy tasks and folders are left alone, with a warning printed about them. | Script review; it is not run by an agent |

## Limits

- The runner does not call the launcher yet, and the adapter stays `verified: false`.
- The operator must run the deployment script. POLICY D4 requires checking, before any AGY pilot,
  that AGY is used through a route Google supports for scripted use.
- AGY token use is not parsed.
- The agy user can write to its own mailbox, so AGY could forge its result. The receipt shows how
  the worker ended this job; it is not independent proof against AGY itself.
- Nothing clears a kept claim automatically. The operator checks the job, then removes the claim.
- The script does not change permissions on the work root. The agy users need access to it.
