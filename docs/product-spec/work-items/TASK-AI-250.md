# TASK-AI-250 — Verify the same regression assertion on base and head

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-250` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 367 |
| Base | `ba78b6367d71295e71c55bb1e67b5d888c013746` (TASK-AI-249 implementation) |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-250-repro-evidence` |
| Allowed paths | Factory runner, repro supervisor and driver, runner tests, work-item validator and schema, verify catalog, Carrier holdout test, this Work Item and its register row |

## Outcome

A replay item can name a trusted catalog check tied to an AC. The runner runs it on the
exact clean base before writer dispatch. The same holdout blob and named test must pass on
the candidate head after the existing gate. The checkpoint records both receipts.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The base produces RED only for the selected assertion in the pinned holdout and on the exact base SHA. A green or unknown base never launches a writer. | Native Node holdout and runner fixtures cover expected failure, unrelated error, wrong assertion, skip, timeout and already-green base. |
| AC2 | HEAD must pass the same holdout blob, check ID and AC. UNKNOWN blocks the item without retrying the writer. | Runner fixture records RED and GREEN with the two exact SHAs. A skipped head blocks even when the normal gate succeeds. |
| AC3 | Carrier focus recovery is a catalogued example with a trusted holdout blob. | On disposable copies, the removed focus return triggers the named assertion and the original hook passes. |

## Limits

Existing items without a reproduction check keep their original behavior. The Carrier
holdout runs the real hook with a mocked DOM and React lifecycle. Browser evidence still
comes from Playwright. A replay starting from a changed worktree needs a fresh exact-base
checkout. Test evidence attests the named behavior, not a broad root-cause claim.
