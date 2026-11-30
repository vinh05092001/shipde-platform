# TASK-AI-259 — Make Factory dashboard usage and retry status easier to scan

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-259` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 376 |
| Base | `8ba70ac7327fd45dbaafb717f50eae82c9b4df99` (TASK-AI-258) |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-259-dashboard-display` |
| Allowed paths | Factory dashboard and its tests, this Work Item and its register row |

## Outcome

An empty CLI usage window shows a dash. Unavailable counts show UNKNOWN. Retry dates only appear for quota blocks or cooldowns. Columns align on all three tabs.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Clean empty CLI windows show a dash, observed zeroes remain numeric, and incomplete or unavailable counts remain UNKNOWN. | Account fixture covers old, corrupt, zero-valued and missing receipts. |
| AC2 | Retry is a dash outside quota and cooldown states. Active states show the observed timestamp or UNKNOWN. | Account fixtures exercise a missing retry, an observed retry and unrelated statuses. |
| AC3 | Columns align by their widest cell without changing the counts or adding dependencies. | Fixture compares separator positions across the account table. |

## Limits

The dashboard still reads local receipts only. It does not query provider quotas.
