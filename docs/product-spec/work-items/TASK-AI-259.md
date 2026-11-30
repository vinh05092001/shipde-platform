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
| Allowed paths | Factory dashboard and its tests, shared usage reader, this Work Item and its register row |

## Outcome

An empty CLI usage window shows a dash. Unavailable counts show UNKNOWN. Retry dates only appear for quota blocks or cooldowns. Columns align on all three tabs. Accounts display the latest observed model and token totals for the last five hours, today in local time, and the last 168 hours.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Clean empty CLI windows show a dash, observed zeroes remain numeric, and incomplete or unavailable counts remain UNKNOWN. | Account fixture covers old, corrupt, zero-valued and missing receipts. |
| AC2 | Retry is a dash outside quota and cooldown states. Active states show the observed timestamp or UNKNOWN. | Account fixtures exercise a missing retry, an observed retry and unrelated statuses. |
| AC3 | Columns align by their widest cell without changing the counts or adding dependencies. | Fixtures compare separators and verify the model and token columns fit a narrow terminal. |
| AC4 | The account view waits for the account status probes and reads all three usage windows in a single scan. | Fixtures exercise asynchronous status, seven-day cutoff, latest observed model and exact totals. |
| AC5 | Account quota shows the latest valid provider percentage used and reset in UTC for 5h and 7d independently. Expired receipts are STALE and missing receipts are UNKNOWN. | Fixture covers out-of-order and future events, other buckets, invalid values, an observed zero and expiration. |

## Limits

The dashboard reads local receipts. A narrow terminal uses rounded K/M/B counts to fit the columns. Use `--once` for exact counts. Quota comes from Codex session events or the optional Claude status-line receipt at `~/.factory-cache/claude-rate-limits.json`. The Claude file contains only the `five_hour` and `seven_day` objects from status-line `rate_limits`, with numeric `used_percentage` and Unix-second `resets_at`. AGY quota remains UNKNOWN.
