# TASK-AI-244 — List every live caller of the old harness before it is removed

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-244` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 361 |
| Base | `aca59b05` |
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
| AC1 | Any spelling of the old roots is found (case, `./` and `../` prefixes, non-ASCII paths), plus the `test:brain` and `test:prompts` scripts; files inside the old roots are ignored. | Fixture-repo test; it fails on the first scanner (`0ff87ea7`) and passes now. |
| AC2 | Instruction docs (`AGENTS.md` and `CLAUDE.md` at any depth, active runbooks, READMEs) block like code; archive docs and data files do not. `--check` exits 1 with a caller and 0 on a clean repo, and says when the host was not scanned. A scan started in a subdirectory covers the whole repository. | Fixture and CLI tests. |
| AC3 | `--host` prints only task path and state, never action arguments, and a host scan that cannot run (failed query, not Windows, no `SystemRoot`) fails `--check`. | PowerShell tests with a canary secret in the arguments and a failing query; unit tests for the unsupported host. |
| AC4 | The removal plan lists the real inventory at `aca59b05`: 27 runtime files, 24 instruction docs, 1 scheduled task. | `node tools/factory/old-harness-callers.mjs --host` output in the PR. |

## Limits

The scan is textual: a caller that builds the path at runtime from pieces is not found. A tracked-file
scan does not prove the host clean; the scheduled-task scan reads only the current Windows host, and
other host state (shortcuts, profiles, services) is not scanned. Gate, `.github` and deletion changes
are later slices (B–E).
