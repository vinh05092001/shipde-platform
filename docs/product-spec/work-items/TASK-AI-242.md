# TASK-AI-242 — Bind staged factory review evidence and render the morning report

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-242` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 359 |
| Base | `c823684a1c0ff99036b25a7aee093ef39c206a5f` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-242-factory-review-report` |
| Allowed paths | Factory staging, reviewer and report modules and tests, root factory test script, this Work Item and its register row |

## Outcome

Persist a review verdict for an exact candidate in a private review directory. The staging publisher admits only that receipt and the required verification evidence. Generate a three-section report from current checkpoint and matching telemetry.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Independent reviewer transports receive the exact diff as data. The stored verdict binds to Work Item, base, head, adapter and observed upstream identity. | Positive and negative fixture tests for wrong route, family, runtime proof and head. |
| AC2 | A private local bare repo rejects invalid approval, stale base and protected paths. An existing same-head ref reconciles a repeated attempt. | Real Git ref fixtures, including the absent verdict and repeated apply. |
| AC3 | Report separates MERGED, VERIFIED_PR and BLOCKED using exact-head publication evidence and matching telemetry. | Fixture tests and a read-only report from the isolated Carrier Catalog pilot. |

## Limits

Staging runs against a private local bare repo. Reviewer transport fixtures do not establish a live provider route or separate OS principals. The runner still requires separately qualified publisher and reviewer identities before publishing to GitHub. This work makes no production deployment or merge policy changes.
