# Mini AI Factory policy

Status: **DRAFT, not signed.** The operator signs this once by merging it. Until then the
factory runs only in pilot mode: local commits, no push, no pull request, no merge.

## What the factory may do on its own

- Pick the next work item whose JSON validates (`tools/factory/schemas/work-item.schema.json`)
  and whose source is an approved spec in `docs/product-spec/`.
- Create a `factory/<id>` worktree from the item's base commit.
- Call a writer adapter marked `verified: true` in `tools/factory/adapters.json`.
- Repair at most `budget.repairRounds` times (never more than 2), then stop as `BLOCKED_REPAIR`.
- Stop as `BLOCKED_QUOTA` with `retryAt: UNKNOWN` when the provider reports a limit. It does
  not switch accounts to get around a limit.
- Record every round in `.factory/telemetry.jsonl`.

## What it may never do

- Change anything in `tools/factory/protected-paths.json` from a `factory/*` branch: holdout
  tests, `.github/`, lint and scan configs, hook config, dependency manifests, this policy,
  `AGENTS.md` or the factory itself.
- Push, open or merge a pull request in pilot mode.
- Read `.env` files or production credentials, or run destructive commands
  (`tools/factory/hooks/scope-guard.mjs` lists them).
- Approve its own work. A bot approval never counts toward a required approval.

## Where a person decides

| Change                                        | Who signs off                                                                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1 / L2                                       | Required CI and an independent cross-family review of the exact head. Auto-merge only after this policy enables it and the pilot evidence is accepted. |
| L3 (migration, webhook, job, multi-table)     | High-tier author and high-tier cross-family review (`AGENTS.md`), then the normal merge rule.                                                          |
| L4 (money, auth, RBAC, tenant, gate/security) | As L3 plus explicit human sign-off (`AGENTS.md`).                                                                                                      |
| Release to production                         | The operator.                                                                                                                                          |
| Product decision not in the spec              | The operator. The item stops as `BLOCKED_DECISION`.                                                                                                    |

## Reporting

Each morning the operator gets one list grouped as MERGED, VERIFIED_PR and BLOCKED, each with
a link to its evidence (commit, gate log, review verdict).
