# FEAT-CAS-04 — An unresolved finding case is carried into the next settlement period without changing its status

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAS-04` |
| Feature ID | `FEAT-CAS-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 118, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-CAS-01` (finding cases, Codex PASS, not yet merged): this branch is stacked on its head `1e803acd`. Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants) and the order scope rule (`FEAT-SRC-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked link exposes another shop's or another warehouse's case; a carry that moves a case back, or changes its status, misstates which period still owes money. No carrier call, no money movement. |
| Allowed paths | `apps/api/src/finding-cases/case-period*`, `apps/api/src/finding-cases/case-periods*`, the module registration in `apps/api/src/finding-cases/finding-cases.module.ts`, `visibleFinding` visibility in `apps/api/src/finding-cases/finding-cases.service.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, one new migration, `apps/api/test-manifest/1440-finding-case-carry-forward.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-cas-04-a1` |
| Implementation checkout | `.worktrees/cas04`, stacked on `feat/feat-cas-01-a1-open-read-case` at `1e803acd` (origin/main `138796bc` has no finding cases yet). |
| Pull Request | Pending. Proposed title `[FEAT-CAS-04] Slice A1: carry a finding case forward into a later settlement period`. |

## Business outcome

At period close, finance staff carry each finding case that is still open into the next settlement period, so it stays on the next period's work list. A case that is already closed can also be linked to a later period (for example a recovery receipt arriving later). Carrying forward never changes the case's status, and the case keeps a history of every period it was carried into. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CAS-04: carry-forward, an independent case-to-period relation. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-CAS-03: carry-forward is independent of case status. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | "Carry-forward is a case-period link, not a case state." |
| [End-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md) | PR-05 step 12: review, close period or carry cases forward. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit. |

## Preconditions and dependencies

Cases are the `finding_cases` rows of FEAT-CAS-01. No settlement period entity exists yet (FEAT-BAT-01 and the planned `audit_periods` table are BACKLOG), so A1 names a period by its calendar month (D2). The scope rule is FEAT-CAS-01's finding visibility (`FindingCasesService.visibleFinding`), reused, not changed; only its `private` modifier is dropped.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A link, not a state.** A new table `finding_case_periods` holds one row per period a case was carried into. Carrying is allowed in every case state, including closed ones, and never reads or writes `finding_cases.status`; transitions (FEAT-CAS-03) never touch the links. The legacy finding status `CARRIED_FORWARD` is not used.
2. **D2 — Period key.** A period is one calendar month written `YYYY-MM`, the monthly settlement cycle, until a settlement period entity exists (FEAT-BAT-01 can then map each month to its period). The value is type-checked and matched exactly (seven characters, month 01–12) or refused with 400 `VALIDATION_ERROR`, field `period`, code `INVALID_FORMAT`, without echoing it. A DB CHECK holds the same format.
3. **D3 — Forward only, near term.** The case's origin period is the Vietnam (UTC+7, no daylight saving) month it was opened in. A carry must name a later month (`NOT_AFTER_ORIGIN`) and at most the month after the current Vietnam month (`TOO_FAR_AHEAD`), which stops typing errors such as 2099-01 and allows carrying into next month at period close.
4. **D4 — Idempotent per case and period.** `PUT /api/v1/findings/{id}/case/periods/{period}` returns 201 when it linked the period and 200 when the link already existed, writing nothing. A unique index on `(case_id, period)`; a concurrent carry that loses the race (P2002) is retried once in a fresh snapshot, which returns the winner's link with 200; a second loss is 409 `CONFLICT` (retryable).
5. **D5 — Response.** Both operations return the case id, the finding id, the origin period and every carried period with its actor and time, oldest first. `GET /api/v1/findings/{id}/case/periods` lists them; the read is capped at 600 rows, beyond any reachable count under D3.
6. **D6 — Permission, session and scope.** `reconciliation:run_review_audit` for both (PR-05 step 12 is part of the audit review). FEAT-CAS-01's `authorizeCaseActor` re-reads the session, user and live permissions in one RepeatableRead snapshot; the carry first takes the actor row locks, the list takes none. Permission is decided before the period or the finding is looked at. The carry uses the open's read and write scope rules (`search:tenant_wide` does not widen a write); the list uses the read rule. Foreign, missing, out-of-scope and malformed ids are the same 404 `RESOURCE_NOT_FOUND`; a visible finding without a case is 404 `CASE_NOT_OPENED`. The link carries a composite foreign key `(case_id, merchant_id)` to the case, so it can never belong to another shop.
7. **D7 — Audit and privacy.** One `finding_case.carried_forward` audit row per new link holding only the finding id and the period; no correlation id, no client text.
8. **D8 — Errors, caching and bodies.** Errors use the merged catch-all `/orders` filter. Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag or 304). Neither operation takes a body (the period is in the path): a guard registered in `applyBodyParsers` before the global JSON parser answers any body with 400 `VALIDATION_ERROR` without reading it, and rewrites an undecodable id or period segment (`%FF`) to a fixed value, so the session guards still run first and the service answers its canonical 404 or 400 instead of Express's 400.

## Author boundary and scope

In scope: the `finding_case_periods` table and migration; `carryFindingCaseForward` and `listFindingCasePeriods`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: removing a link, a period-wide list of carried cases, period close and reopen (FEAT-BAT-03), mapping months to settlement periods (FEAT-BAT-01), and every screen.

## Business rules and edge cases

- The tenant comes only from the session. A case of another shop is indistinguishable from a missing finding.
- A closed case (`CLOSED_RECOVERED`, `CLOSED_UNRECOVERED`, `DISMISSED`) can be carried and stays closed.
- The month boundary is Vietnam time: 2026-11-30T17:00Z is already 2026-12.
- Deleting the case (through its finding) cascades to its links.

## API, event and data impact

New operations `carryFindingCaseForward` and `listFindingCasePeriods` with schemas `FindingCasePeriods` and `FindingCasePeriodsResponse`, exported from `@shipde/contracts`. New table `finding_case_periods` (additive migration) and a unique index on `finding_cases (id, merchant_id)` as the composite foreign-key target. No event and no change to another operation.

## WHERE (key files)

- `apps/api/src/finding-cases/case-periods.controller.ts:58` — routes, guards, shop-session check and no-ETag response.
- `apps/api/src/finding-cases/case-periods.service.ts:45` — idempotent carry with one retry after a lost unique race.
- `apps/api/src/finding-cases/case-periods.service.ts:71` — carry in one snapshot: locks, period, scope, window, link and audit row.
- `apps/api/src/finding-cases/case-periods.service.ts:104` — the case of a visible finding under FEAT-CAS-01's scope rules.
- `apps/api/src/finding-cases/case-periods.ts:34` — period format, the forward window and the Vietnam month.
- `apps/api/src/finding-cases/case-period-guard.ts:69` — body refusal and undecodable-segment rewrite before routing.
- `prisma/migrations/20261205100000_feat_cas_04_finding_case_periods/migration.sql:6` — table, unique and composite keys, CHECK.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-04-01 | A1. A finance user carries an in-scope case into the next month. | 201 with the case id, finding id, origin period and the new period; one link row; one audit row holding only the finding id and the period; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-CAS-04-02 | A1. The case is closed or in any other state. | The carry succeeds and the case status is unchanged. | unit + integration |
| AC-CAS-04-03 | A1. The same period again, two carries at once, then the list. | 200 and nothing written; concurrent carries give one 201 and one 200 and one link; a lost race retried once, a second loss 409 CONFLICT retryable; the list returns every period oldest first and takes no row lock. | unit + integration |
| AC-CAS-04-04 | A1. A malformed period, the origin month or earlier, or beyond next month. | 400 VALIDATION_ERROR, field period, INVALID_FORMAT / NOT_AFTER_ORIGIN / TOO_FAR_AHEAD; nothing written; the value is not echoed. | unit + integration |
| AC-CAS-04-05 | A1. Other warehouse, other shop, unknown and malformed ids; no case; a tenant-wide reader. | 404 RESOURCE_NOT_FOUND on both operations; 404 CASE_NOT_OPENED; search:tenant_wide lists but cannot carry an out-of-scope case. | unit + integration |
| AC-CAS-04-06 | A1. No session, no permission, a body, a revoked session, `%FF`. | 401 UNAUTHENTICATED, 403 FORBIDDEN before any lookup, 400 VALIDATION_ERROR NOT_ALLOWED, 401 SESSION_INVALID with LOGIN, canonical 404; all with meta.correlation_id. | unit + integration |

## UI states

No UI in A1. The carry-forward action and the case's period history (loading, empty, forbidden, not opened and error states) are Slice B and consume these operations.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Carry and list (this branch) | Table, idempotent carry, list, contract, AC-01…06. About 450 production lines incl. contract. |
| A2 — Period view | Cases carried into a given period, for the period close screen. |
| B — Screens | Carry-forward action and period history on the case panel. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on both routes; cross-tenant negative test per operation.
- [x] The audit row holds ids and the period only; nothing sensitive is logged or returned.
- [x] No money is written or returned. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-periods.unit.spec.ts src/finding-cases/case-period-guard.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAS-04-04 | `apps/api/src/finding-cases/case-periods.unit.spec.ts` | RED with the window check removed: the origin month, 2000-01 and a month two ahead were linked. GREEN: 400 with nothing written. |
| AC-CAS-04-01 | `apps/api/src/finding-cases/case-periods.unit.spec.ts` | RED with the carry taking no actor row locks. GREEN: one `lockAndAuthorizeActor` call. |
| AC-CAS-04-03 | `apps/api/src/finding-cases/case-periods.unit.spec.ts` | RED with no retry after P2002: the first lost race was a 409. GREEN: the winner's link with 200. |
| AC-CAS-04-05 | `apps/api/src/finding-cases/case-periods.unit.spec.ts` | RED with the carry using the read scope: a tenant-wide reader carried an out-of-scope case. GREEN: 404, nothing written. |
| AC-CAS-04-06 | `apps/api/src/finding-cases/case-period-guard.unit.spec.ts` | RED with the period segment not rewritten: `%FF` reached Express. GREEN: rewritten to a fixed value. |
| AC-CAS-04-01…06 | `apps/api/src/finding-cases/case-periods.unit.spec.ts`, `apps/api/src/finding-cases/case-period-guard.unit.spec.ts` | GREEN: 10 of 10 pass. |
| AC-CAS-04-01…06 | `apps/api/src/finding-cases/case-periods.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1440-finding-case-carry-forward.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAS-04 --file docs/product-spec/work-items/FEAT-CAS-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-periods.unit.spec.ts src/finding-cases/case-period-guard.unit.spec.ts src/finding-cases/case-periods.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | pending | pending | — |

## Residual limitations

Periods are calendar months until FEAT-BAT-01 adds settlement periods; a carrier with a non-monthly cycle is linked by month. A link cannot be removed in A1. The branch is stacked on the unmerged FEAT-CAS-01 and must be rebased once it lands. The HTTP + PostgreSQL suite was not executed locally.
