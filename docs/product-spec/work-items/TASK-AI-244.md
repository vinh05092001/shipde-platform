# TASK-AI-244 — List every live caller of the old harness before it is removed

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-244` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 361 |
| Base | `fa72b09f` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-244-old-harness-caller-guard` |
| Allowed paths | `tools/factory/old-harness-callers*.mjs`, root factory test script, `docs/ai-factory/removal-plan.md`, this Work Item and its register row |

## Outcome

G4.1 slice A. A read-only scanner lists every tracked file outside the old harness
(`tools/ai-brain`, `scripts/ai/control.ps1`) and the tools retired with it under D7
(`tools/ai-dashboard`, `tools/controller-eval`) that still refers to them, split into runtime
callers and docs, plus Windows scheduled tasks that run them. Its `--check` mode is the
zero-live-caller guard for the later deletion. The removal plan records the inventory at
`fa72b09f` with a planned step for each group. Nothing is retargeted or deleted.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Path references, relative `../ai-brain` requires and the `test:brain` and `test:prompts` scripts are found; files inside the old roots and docs are kept apart from runtime callers. | Fixture-repo tests in `old-harness-callers.test.mjs`. |
| AC2 | `--check` exits 1 while a runtime caller or (with `--host`) a scheduled task remains, and 0 on a clean repo. | Fixture test for the clean repo; real run at `fa72b09f` exits 1. |
| AC3 | The removal plan lists the real inventory: 26 runtime files, 113 docs files, 1 scheduled task. | `node tools/factory/old-harness-callers.mjs --host` output in the PR. |

## Limits

The scan is textual: a caller that builds the path at runtime from pieces is not found. The
scheduled-task scan reads only the current Windows host. Gate, `.github` and deletion changes
are later slices (B–E).
