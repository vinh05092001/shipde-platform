# TASK-AI-260 — Show observed account usage and capture provider quota

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-260` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 377 |
| Base | `f4e525cbf94df6a23a099e7b37c59a566f37d974` (TASK-AI-259 squash merge) |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-260-dashboard-coverage` |
| Allowed paths | Dashboard, dashboard tests, shared usage reader, statusline quota writer, this Work Item and its register row |

## Outcome

Accounts with absent evidence show a dash. Partial usage remains visible as an observed subtotal, accompanied by the reason for incomplete coverage. The statusline writer publishes only account-level quota percentages and reset times.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Unobserved usage or quota shows a dash. Unreadable data shows UNKNOWN when no subtotal is available. The coordinator is cyan and displayed as COORDINATOR. | Account fixtures cover empty, unreadable, partial and observed-zero data. |
| AC2 | Valid Claude usage remains visible beside a yellow PARTIAL marker with the number of malformed rows. | A mixed valid and corrupt transcript fails the old renderer and passes the new one. |
| AC3 | The statusline writer validates account, percentages and reset timestamps, then atomically publishes a numeric receipt for account-scoped consumption. | Standalone process fixtures cover Claude, default and explicit AGY buckets, zero, invalid payloads, replacement and disallowed account names. |
| AC4 | Refresh updates only changed terminal rows and preserves the current view while reading receipts. | Frame regression verifies unchanged, changed and removed lines. |
| AC5 | Account monitoring lists agy01 through agy10 and displays the Windows task state separately from Factory ACL readiness. | Regression covers all ten profiles and checks that the three monitor-only lanes stay outside Factory dispatch. |
| AC6 | Claude usage includes home, repository and configured Claude log directories and counts copied responses once. | A dashboard fixture combines the three directories into the same account's rolling five-hour and local-day totals. |

## Local statusline setup

Use the current provider's statusline command to pipe JSON to the writer. Configure Claude with the command `node <absolute-forward-slash-path>/tools/factory/statusline-quota-writer.mjs claude`. Claude emits the five-hour and seven-day fields independently after an eligible response. The script keeps the previous snapshot when no valid window arrives. It never sends a provider request.

For AGY, use `node <absolute-path>/tools/factory/statusline-quota-writer.mjs agy01 <five-hour-bucket> <weekly-bucket>`. The documented example weekly bucket is `gemini-weekly`. If a bucket is unverified or inapplicable, pass `-` for that window. Omitting both bucket arguments selects only the documented weekly bucket. Use the current Windows user's account name. Each writer publishes to its own home. A dashboard running as a different user needs a separately configured, authorized receipt handoff.

Sources are the [Claude Code statusline](https://code.claude.com/docs/en/statusline) and the [Antigravity CLI statusline](https://antigravity.google/docs/cli/statusline/).
