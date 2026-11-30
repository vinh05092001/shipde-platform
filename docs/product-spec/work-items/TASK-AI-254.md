# TASK-AI-254 — Show each factory round's model, tokens and outcome, and stop flagging live transcripts as corrupt

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-254` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 370 |
| Base | `28827f58` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-254-usage-per-item` |
| Allowed paths | `tools/factory/usage-summary.mjs` and its test, this Work Item and its register row |

## Outcome

On 2026-11-30 at 08:34 the operator asked to follow token use and working method per factory
assignment (relayed by AGY 08). `usage-summary.mjs --per-item` now prints one row per factory round
from `.factory/telemetry.jsonl`. Every non-blank telemetry line must parse, so a torn or malformed
line is never reported as clean. The fixed-snapshot read this item first carried reached `main`
with the dashboard work, so this branch keeps `main`'s version of it.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `--per-item [--telemetry FILE] [--json]` prints one row per round with time, work item, attempt, round, adapter, profile, requested model and effort, observed model, input, cached, uncached, output, wall seconds and status. Counts follow the summary's unknown rules. Labels are plain identifiers or `UNKNOWN`, and no raw text or paths are printed. | `usage-summary.test.mjs`. On the Run 4 pilot telemetry it shows three `codex-1` rounds, `gpt-6.2-astra`/low, upstream `UNKNOWN` and 27,812 uncached in the last. |
| AC2 | Each file is read up to the size taken when reading starts (`main`'s reader). Every non-blank factory telemetry line must parse, in `--per-item` and in the summary: a torn last line is pending, any other unparsable line is corrupt. Round times are printed only as ISO or `UNKNOWN`. | `usage-summary.test.mjs`: the torn/malformed telemetry test and the canonical time test; `main`'s append test covers the snapshot. |
| AC3 | Only `--days N`, `--json`, `--per-item` and `--telemetry FILE` are accepted, once each, in valid combinations. Anything else exits 2. | Argument test |

## Limits

`--per-item` reads one telemetry file. Pilot clones keep their own, so name it with `--telemetry`.
