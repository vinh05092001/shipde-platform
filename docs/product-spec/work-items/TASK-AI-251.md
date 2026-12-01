# TASK-AI-251 — Let the factory runner commit on a machine without a Git identity

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-251` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 368 |
| Base | `cbe8b78b` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-251-runner-commit-identity` |
| Allowed paths | `tools/factory/gate.mjs`, `tools/factory/runner.test.mjs`, this Work Item and its register row |

## Outcome

Pilot Run 4b on 2026-11-30 produced the correct patch, but the runner ended
`RUNNER_COMMIT_FAILED`: the fresh clone and the machine had no Git `user.name` or `user.email`,
so `git commit` stopped with "Author identity unknown". The runner now commits with its own
identity for that one command (`-c user.*` and the four `GIT_AUTHOR_*`/`GIT_COMMITTER_*` variables, which Git would otherwise let ambient values override), keeps Git output in private pipes, and reports whether staging or committing failed
without copying Git's output. Hooks still run.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | With no Git identity in the repository, the global or the system configuration, a runner-committed round reaches `VERIFIED_LOCAL`, the commit author is `ShipDe Factory Runner <factory-runner@shipde.invalid>`, and the repository configuration is unchanged. Ambient `GIT_AUTHOR_*` and `GIT_COMMITTER_*` values do not replace the runner identity for author or committer. | Runner tests; on `6cab3f2e` the first ends `BLOCKED_REPAIR`, and on `2ec06161` the ambient author and committer win. |
| AC2 | A rejecting pre-commit hook still runs and stops the round as `RUNNER_COMMIT_FAILED: git commit exit 1`. Hook and Git output appear neither in the result nor in the runner process stdout or stderr. A staging failure is reported as `RUNNER_STAGE_FAILED`. | Runner tests with a canary in the hook output, one in a separate process whose stdout and stderr are captured; on `2ec06161` the canary leaks. |

## Limits

The identity is fixed in `gate.mjs`; it marks commits as the runner's own and does not sign them.
