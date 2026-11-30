# TASK-AI-248 — Show token use per AI and check the AGY pilot directories

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-248` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 365 |
| Base | `786fc139` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-248-token-usage-summary` |
| Allowed paths | `tools/factory/usage-summary.mjs` and its test, `tools/factory/adapters/agy-pool.mjs` and its test, `tools/factory/adapters/contract.mjs` and its test, `tools/factory/test-fixtures/fake-cli.mjs`, the `test:factory` list in `package.json`, this Work Item and its register row |

## Outcome

The operator asked on 2026-11-29 at 21:54 (relayed by AGY 08) to see the token use of each AI and
to unlock the AGY pool. One read-only command now sums tokens per day, source and model from logs
already on the machine. A second read-only command checks that each AGY pilot directory has
exactly the ACL the operator provisioned.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `node tools/factory/usage-summary.mjs [--days N] [--json]` sums input, cached input, cache writes and output per day, source and model from Claude Code transcripts, Codex sessions (the main home and `codex-1` to `codex-5`) and `.factory/telemetry.jsonl`. Each response counts once per source, across files (a resumed or copied session does not count twice). Missing, `UNKNOWN` or impossible counts are unknown, never zero, per field: a bucket shows `UNKNOWN` for any field one of its records could not supply, and for every field when one of its records has no counts at all, so a partial sum is never shown as a total; an observed zero stays zero. Factory rows show the observed model, or `requested:` and the requested model when none was observed. Factory rows are marked as overlapping the CLI rows and are never added to them. Each source reports files read, no data or incomplete. An unreadable file or a damaged record makes the source incomplete and the command exit 1; an unfinished last line is reported as pending and also makes the source incomplete. | `usage-summary.test.mjs`; on real Codex logs the summed records equal Codex's own running total (500,569 input for Run 3). |
| AC2 | The output contains only dates, source labels, model names and counts: no message text, paths or account ids. Model and adapter names from logs are printed only as short plain identifiers, otherwise `UNKNOWN`. | A canary in prompts, paths and account fields never reaches stdout or stderr. |
| AC3 | `node tools/factory/adapters/agy-pool.mjs` reports `READY` only for an `agyNN` directory owned by the operator, not inheriting, with exactly `SYSTEM`, `Administrators` and the operator at full control and its own `agyNN` user at Modify. The pilot root must be a real directory with only `SYSTEM`, `Administrators` and the operator at full control, and each `agyNN` must be a real directory, not a link. Anything else, or an unreadable ACL, is `BLOCKED_ISOLATION`, and errors carry no paths. The result is scoped to the ACL. | `agy-pool.test.mjs`; the real root and all seven directories report `READY`. |
| AC4 | `node tools/factory/adapters/contract.mjs codex --profile codex-N [--live --risk L1]` runs both checks in that native Codex home with the runner's ACL proof, environment and credential-store argv. An unknown, missing or unproven profile launches nothing and never falls back to the default home. Only `--live`, `--risk VALUE` and `--profile VALUE` are accepted, once each; any other or malformed option (`--profile=codex-1`, a typo, a repeat, a missing value, a profile for another adapter) exits 2 before any launch. | `contract.test.mjs`: the fake CLI reports the home it ran in; bad profiles and malformed options record no launch. |

## Limits

- This is not an AGY writer adapter. Launching AGY as an `agyNN` user (AGY signs in per Windows
  user) needs stored credentials or a scheduled task and is not built. POLICY D4 requires checking
  that AGY is used through a route Google supports for scripted use before any AGY pilot.
- AGY's own token use is not read: no AGY log format is parsed.
- Token counts come from local logs only, so they say nothing about remaining quota.
