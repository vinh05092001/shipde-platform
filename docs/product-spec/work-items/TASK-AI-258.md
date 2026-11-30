# TASK-AI-258 — View Factory accounts, work items and alerts in the terminal

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-258` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 375 |
| Base | `13fe7d32b487c209e5ba7cdf3ffc7e511eb0581a` (TASK-AI-253) |
| Assigned author | Codex |
| Reviewer | AGY 08 or Claude, independent, exact head |
| Branch | `feat/task-ai-258-factory-dashboard` |
| Allowed paths | Factory dashboard and its tests, usage summary reader, package scripts, this Work Item and its register row |

## Outcome

Run `pnpm factory:dash` from the Factory checkout to see local account status, usage and work item receipts. The dashboard reads state without modifying accounts, queues or checkpoints.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The ANSI dashboard refreshes every five seconds. Keys 1–3 switch tabs, r refreshes and q exits. The `--once --tab 2` form produces a plain snapshot. | Interactive smoke and non-TTY CLI fixture. |
| AC2 | Account usage uses distinct local responses in the rolling five-hour window and local calendar day. Factory receipts supply AGY usage if attributed to an AGY profile. Active quota blocks and reported retry times come from runner records. | Exact window, duplicate response and quota fixtures. |
| AC3 | Work item totals include all distinct recorded rounds. A matching final checkpoint supplies status. Missing fields stay UNKNOWN and incomplete sources are marked. Alerts show blocked items and repeated failures. | Multi-attempt, unknown-field and interrupted telemetry fixtures. |

## Limits

Account login and ACL probes do not check provider quota. Remaining quota stays UNKNOWN. AGY READY means the pilot directory passed its ACL check. The dashboard uses Node built-ins and streams local transcripts. On this host, Node alone used 55 MiB RSS, so the 20 MB process target is above what this implementation can guarantee.
