# TASK-AI-246 — Verify Factory recovery commands in Windows CI

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-246` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 363 |
| Base | `786fc139aa91ee2e38693ab98040738df2920094` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-246-factory-windows-ci` |
| Allowed paths | `.github/workflows/ai-brain-tests.yml`, Factory runner and work-item modules and tests, `tools/factory/logs.mjs` and its tests for hosted ACL compatibility, `docs/ai-factory/removal-plan.md`, this Work Item and its register row |

## Outcome

Give Factory Work Items read-only validation and recovery commands. Run the Factory suite on a hosted Windows runner alongside the legacy Controller suite before any caller is removed.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The new Windows job runs `pnpm test:factory`. The existing job retains its checks. | Compare parsed workflow structures and verify the hosted run. |
| AC2 | `runner.mjs validate` checks the JSON, pinned spec source, configured adapter and trusted verify catalog before dispatch without creating a claim or launching a writer. | CLI fixtures prove invalid inputs fail and leave Factory state absent. |
| AC3 | `runner.mjs status` reports the checkpoint for a valid ID, rejects path input and exits 1 for a missing checkpoint. | CLI fixtures cover existing, missing and invalid IDs. |
| AC4 | ACL readback uses the system PowerShell module manifests when cmdlet autoloading is unavailable. | A Windows regression test reproduces the command-not-found diagnostic with autoloading disabled and passes with explicit imports. |
| AC5 | Provisioning can replace the built-in Administrators owner with the current user. Read-only validation still requires an approved owner and cannot change permissions. | Windows tests cover successful and ineffective owner updates, a read-only call, and a foreign owner. |

## Limits

The first hosted Windows run proved ACL provisioning, but two repair fixtures exceeded their one-minute item budget and the job reached its 15-minute limit. Ordinary fixtures now use four minutes, explicit deadline tests keep their original budgets, and the job has 45 minutes to run the full suite. The legacy Markdown handoff and Controller jobs remain available during cutover.
