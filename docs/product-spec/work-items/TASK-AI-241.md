# TASK-AI-241 — Reduce factory writer context and repeated checks

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-241` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 358 |
| Dependency | TASK-AI-240 landed in PR #674 |
| Base | `a74ffdc01946ee7d7b85d9a84ad5c1c043872ae6` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `fix/task-ai-241-factory-token-brief` |
| Allowed paths | `AGENTS.md`, `AGENT-OPERATING-RULES.md`, factory brief/schema/validator/test files, this Work Item and its register row |

## Outcome

Give the writer a concise operating card and optional navigation to the target symbol. Preserve all original rules and have the runner perform full verification.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The root card is about 56% smaller and the complete original rule text remains binding. | 10,732 to 4,631 bytes. Normalizing the relocated link destinations reproduces the old card exactly. Documentation validation passes. |
| AC2 | Short optional hints appear before acceptance criteria and do not widen edit scope. Full verification stays with the runner. | Old and new work items validate. Regression tests reject traversal, multiline text, extra fields and excessive hints. |
| AC3 | Replay the same Carrier Catalog regression with the same CLI and checks. | Run 3 reached VERIFIED_LOCAL on the first pass with Playwright 17/17 and published false. Run 2 to Run 3 input was 1,482,066 to 500,569, uncached input 55,250 to 41,433 and ready to terminal 212.793 to 180.294 seconds. |

## Limits

The comparison measures one matched pair and the combined pack. Independent review is required on the exact PR head. Launching new profiles, changing provider quotas, publishing output and modifying production data are outside scope.
