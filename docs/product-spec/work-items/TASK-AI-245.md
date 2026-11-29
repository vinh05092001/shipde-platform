# TASK-AI-245 — Let factory runs started from Git Bash prove their private directories

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-245` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 362 |
| Base | `fa72b09f` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-245-factory-sid-under-git-bash` |
| Allowed paths | `tools/factory/logs.mjs`, `tools/factory/logs.test.mjs`, this Work Item and its register row |

## Outcome

`makePrivateDir` reads the current user's SID to prove a directory is private. It called
`whoami /user`, and in Git Bash the POSIX `whoami` (no `/user`) comes first on PATH. Every factory
run started from Git Bash therefore ended `BLOCKED_ISOLATION`, and 49 of the factory tests failed
there. The SID now comes from the Windows identity API, which does not depend on PATH.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | With Git's `usr/bin` first on PATH, `makePrivateDir` proves a new directory private. | New test in `logs.test.mjs`: fails on `fa72b09f` ("cannot read the current user SID"), passes after the fix. |
| AC2 | The factory suite passes when run from Git Bash and from PowerShell. | `pnpm test:factory` from both shells. |

## Limits

The change touches only the SID lookup. The ACL proof itself is unchanged.
