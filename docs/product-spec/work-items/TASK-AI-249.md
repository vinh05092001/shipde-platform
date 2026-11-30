# TASK-AI-249 — Require behavior checks and stop for pending product decisions

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-249` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 366 |
| Base | `6cab3f2e4bb9df575c18a6fde6e2dd79a25ac945` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-249-factory-verification` |
| Allowed paths | `.github/workflows/current-application.yml`, Factory runner and runner tests, work-item validator and schema, verification catalog, this Work Item and its register row |

## Outcome

High-risk items need at least one catalogued product behavior test. Application CI runs the
existing Tailwind and VND check. Items with an unresolved operator decision stop before launch.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | L3 and L4 require the standard checks and a catalogued product behavior test with a structured test report. The Factory suite alone does not qualify. | The runner fixture uses the shipped catalog to reject both risks before state is created. A product test produces a valid result. |
| AC2 | The existing application gate includes `pnpm lint:style-money`. | The workflow invokes the check directly. A local positive run and a temporary negative fixture exercise the same entry point. |
| AC3 | A valid item with `pendingDecision` returns `BLOCKED_DECISION` with that ID from both `validate` and `run`, before creating state or launching work. | CLI fixture checks the result and absence of Factory state. Omitted field preserves existing behavior. |

## Limits

The planner records an unresolved decision ID in the item. The runner does not infer missing
product decisions or resolve them. The product test is a minimum and does not attest every AC.
Base-to-head assertion evidence is a separate change.
