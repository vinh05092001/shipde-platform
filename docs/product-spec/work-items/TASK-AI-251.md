# TASK-AI-251 — Let the factory runner commit on a machine without a Git identity

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-251` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 366 |
| Base | `6cab3f2e` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-251-runner-commit-identity` |
| Allowed paths | `tools/factory/gate.mjs`, `tools/factory/runner.test.mjs`, this Work Item and its register row |

## Outcome

Pilot Run 4b on 2026-11-30 produced the correct patch, but the runner ended
`RUNNER_COMMIT_FAILED`: the fresh clone and the machine had no Git `user.name` or `user.email`,
so `git commit` stopped with "Author identity unknown". The runner now commits with its own
identity, passed with `-c` for that one command, and reports whether staging or committing failed
without copying Git's output. Hooks still run.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | With no Git identity in the repository, the global or the system configuration, a runner-committed round reaches `VERIFIED_LOCAL`, the commit author is `ShipDe Factory Runner <factory-runner@shipde.invalid>`, and the repository configuration is unchanged. | Runner test; fails on `6cab3f2e` with `BLOCKED_REPAIR`. |
| AC2 | A rejecting pre-commit hook still runs and stops the round as `RUNNER_COMMIT_FAILED: git commit exit 1`. Hook output does not appear in the result. A staging failure is reported as `RUNNER_STAGE_FAILED`. | Runner test with a canary in the hook output. |

## Limits

The identity is fixed in `gate.mjs`; it marks commits as the runner's own and does not sign them.
