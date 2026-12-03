# FEAT-MIS-01 — Tell a late COD transfer from one that is not due yet: six missing-statement states

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MIS-01` |
| Feature ID | `FEAT-MIS-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 106, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Mirrors the settlement policy shape of FEAT-SET-01 D3 (PR #730, not merged); imports none of its code (D1). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A milestone predicted too early raises a false "missing COD" alert on money the carrier is not yet due to pay; one predicted too late hides a real missing transfer. Pure computation: no database, no network, no route. |
| Allowed paths | `apps/api/src/missing-statements/**`, `apps/api/test-manifest/1300-missing-statement.txt`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/mis01-sparse-policy-arrays` |
| Implementation checkout | Slice A1: `.worktrees/mis01` from main `68f2e76d`. Post-merge fix: `.worktrees/mis01fix` from main `aa93b837`. |
| Pull Request | Slice A1 merged from `feat/feat-mis-01-a1` as #810 (`243deddd`). Post-merge fix pending, proposed title `[FEAT-MIS-01] Treat a settlement policy with holes in its weekday or holiday list as incomplete data, never overdue`. |

## Business outcome

A shop's finance team sees, for every delivered waybill the carrier has not yet reported, whether the COD is simply not due (not eligible, waiting for the next batch, batch closed and transfer pending), legitimately held back by an account-level threshold, impossible to judge because data is missing, or overdue and suspected missing. Only the last one is an alert, so no early false alarm reaches the team (E2E-08). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01 Audit results](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MIS-01 "Six states based on predicted milestones A/B/C". FEAT-MIS-02 owns re-evaluation history. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Missing statement classification table: A eligibility, B next batch close, C expected transfer; the six states; BR-MIS-01 threshold at account/batch aggregate. |
| [End-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md) | PR-05 step 9: classify source-only orders into six missing states. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | E2E-08 Missing COD: progresses through A/B/C, threshold checked, overdue suspicion, no early false alert. |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-MIS-01 Missing settlement: six states and aging. |
| FEAT-SET-01 Work Item D3 (PR #730) | Eligibility in calendar days, ISO batch weekdays with one HH:MM cutoff in Asia/Ho_Chi_Minh, transfer lag in business days, holidays close no batch and are not business days. |

## Preconditions and dependencies

No settlement policy storage is on main: FEAT-SET-01 (versions, approval, effective selection) is in review, and FEAT-SET-02 (threshold and carry-forward) is in the backlog. This slice depends on nothing unmerged.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions on 2026-12-03 under the Operator's standing authorization; each may be overridden in review.

1. **D1 — A1 is the domain classifier, without a route.** With no settlement policy on main, any route would answer DATA_INCOMPLETE for every waybill. A1 ships `predictMilestones` and `classifyMissingStatement` as a pure module whose input mirrors the FEAT-SET-01 D3 columns field by field (holidays as `YYYY-MM-DD`). A2 resolves the approved effective version per carrier account (FEAT-SET-01 A3), selects delivered waybills, and exposes the result with OpenAPI and HTTP tests.
2. **D2 — Milestone A.** A is the delivery instant plus N whole calendar days (`eligibility_days_after_delivery`). Asia/Ho_Chi_Minh has no daylight saving, so a day is exactly 24 hours and local dates use a fixed +07:00 offset.
3. **D3 — Milestone B.** B is the first batch close strictly after A: a local date whose ISO weekday is in `batch_weekdays` and that is not a listed holiday, at `batch_cutoff_time`. Strictly after, so a waybill eligible at the cutoff instant is not counted in that batch; the later B avoids a false alert. With at most 60 holidays the search always finds a close within holidays + 2 weeks; the bound only guards the loop.
4. **D4 — Milestone C.** The transfer day is B's local date moved forward by `transfer_lag_business_days` business days (Monday–Friday, not a listed holiday); lag 0 is the B day itself. C is the start of the next local day, so a transfer is overdue only after the whole expected transfer day has passed.
5. **D5 — Order of states.** A waybill with a carrier statement line is not missing and returns `null`. Otherwise: any milestone not calculable is DATA_INCOMPLETE; then now < A NOT_ELIGIBLE; now < B ELIGIBLE_WAITING_BATCH; a proven exclusion VALID_EXCLUSION; now < C BATCH_CLOSED_WAITING_TRANSFER; else OVERDUE_MISSING_COD_SUSPECTED. Each boundary instant belongs to the later state.
6. **D6 — Exclusion from B onward.** BR-MIS-01 evaluates the threshold at account/batch aggregate, which exists only once a batch closes, so a proven exclusion is reported from B on and is ignored before B. The verdict is an input (`valid_exclusion`) computed by FEAT-SET-02 at account level, never per waybill here.
7. **D7 — Fail closed to DATA_INCOMPLETE.** No delivery time, an invalid Date, no policy, or a policy outside the D3 shape (weekdays not 1–7 or duplicated or empty, cutoff not HH:MM, eligibility not an integer 0–90, lag not 0–30, an impossible or duplicate holiday, more than 60 holidays, an empty version id, a hole in `batch_weekdays` or `holidays`) gives DATA_INCOMPLETE with a `reason_code` and no milestones, so a broken policy can never produce an overdue alert. An invalid clock or non-boolean flags are programming errors (TypeError). Results are new frozen objects with ISO UTC milestones and the policy version id behind them.

8. **D8 — Every array element is read by index (post-merge fix).** `batch_weekdays` and `holidays` must be plain arrays (prototype exactly `Array.prototype`) and are copied index by index (`Array.from({ length })`, own indices only via `Object.hasOwn`) before validation, so a hole in a sparse array becomes `undefined` and fails the element check, and is never filled from an inherited index. `every()`, `map()` and `some()` skip holes while `new Set()` counts them, so before this fix `new Array(1)` as holidays, or a hole beside a valid weekday, passed the check and could reach OVERDUE_MISSING_COD_SUSPECTED. A decoded JSON policy cannot hold holes; the check protects callers that build the terms in code (A2 mapping).

## Author boundary and scope

In scope: milestone prediction, the six-state classifier, unit tests and the test manifest entry.

Out of scope: the route, OpenAPI and persisted classifications (A2), effective policy resolution (FEAT-SET-01 A3), threshold and carry-forward evaluation (FEAT-SET-02), aging and re-evaluation history (FEAT-MIS-02), case creation, the SCR-AUD-01 summary.

## Business rules and edge cases

- Six states only; a statement line takes the waybill out of the population instead of adding a seventh state.
- A delivery just after local midnight that is still the previous day in UTC uses the local date.
- A batch weekday that is a holiday closes nothing; the next listed weekday closes the batch.
- A holiday inside the transfer lag pushes C by one business day; weekends never count.
- BR-MIS-01: the exclusion is an account-level verdict passed in, never derived from one waybill.

## API, event and data impact

No route, contract, migration, event, job or persisted row in A1. Exports `predictMilestones(deliveredAt, terms)`, the `SettlementTerms`, `Milestones` and `MilestonePrediction` types from `apps/api/src/missing-statements/settlement-milestones.ts`, and `classifyMissingStatement(input)` with `MISSING_STATEMENT_STATES` from `apps/api/src/missing-statements/missing-statement-classifier.ts`.

## WHERE (key files)

- `apps/api/src/missing-statements/settlement-milestones.ts:140` — A, B and C (D2–D4) and the fail-closed policy check (D7, D8).
- `apps/api/src/missing-statements/missing-statement-classifier.ts:52` — state order and exclusion (D5, D6).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MIS-01-01 | A1. Tuesday/Friday 17:00 closes, 2 days eligibility, 3 business days lag; a Saturday close; a delivery at 01:00 local that is the previous day in UTC. | A, B and C as exact UTC instants in local calendar terms; weekends skipped; local date used. | unit |
| AC-MIS-01-02 | A1. Holidays on batch days and inside the lag; delivery exactly at a cutoff; 60 holidays on every batch Monday. | Holidays close no batch and do not count; B strictly after A; the 61st Monday closes. | unit |
| AC-MIS-01-03 | A1. One waybill with no statement line, clock just before and at A, B and C; the same waybill with a line. | NOT_ELIGIBLE, ELIGIBLE_WAITING_BATCH, BATCH_CLOSED_WAITING_TRANSFER, OVERDUE_MISSING_COD_SUSPECTED with milestones and policy version; frozen; null when a line exists. | unit |
| AC-MIS-01-04 | A1. Proven account-level exclusion at A, at B and after C. | ELIGIBLE_WAITING_BATCH, then VALID_EXCLUSION, then VALID_EXCLUSION. | unit |
| AC-MIS-01-05 | A1. No delivery time, invalid Date, no policy, or a malformed policy, long after delivery; invalid clock. | DATA_INCOMPLETE with the reason code and no milestones, never overdue; invalid clock TypeError. | unit |

## UI states

No UI in A1. SCR-AUD-01 (later slice) shows the six missing states with counts and aging.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Classifier (this branch) | Milestones and six states as a pure module, AC-01…05. About 260 production lines. |
| A2 — Missing statement list | After FEAT-SET-01 A3: tenant- and grant-scoped list of delivered waybills without a statement line with state, milestones and policy version; OpenAPI and HTTP + PostgreSQL tests. |
| B — Audit results summary | SCR-AUD-01 six missing states. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the module; reach GREEN.

## Constitution check

- [x] Tenant scope: no data is read; the classifier sees one waybill's facts and one policy version supplied by a scoped caller.
- [x] RBAC: no route in A1; A2 adds session, permission and carrier-account grant checks.
- [x] No PII, money amount or free text in results; only states, reason codes, ISO instants and the version id.
- [x] Integer day and minute arithmetic on epoch milliseconds; no floating money.
- [x] RED observed before GREEN.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/missing-statements/missing-statement.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MIS-01-01…05 | `apps/api/src/missing-statements/missing-statement.unit.spec.ts` | RED with `settlement-milestones.ts` absent: the spec fails to load (module not found). |
| AC-MIS-01-01 | same file | RED by mutation: with UTC instead of Asia/Ho_Chi_Minh days, the 01:00 local Friday delivery got the wrong B. GREEN restored. |
| AC-MIS-01-02 | same file | RED by mutation: B allowed at A (`>=`) gave the delivery-instant close; with the holiday skip removed B fell on 2026-12-04. GREEN restored. |
| AC-MIS-01-04 | same file | RED by mutation: an exclusion checked before B reported VALID_EXCLUSION at A. GREEN restored. |
| AC-MIS-01-01…05 | same file | GREEN: 5 of 5 pass. |
| AC-MIS-01-05 (D8, post-merge fix) | same file | RED on main `aa93b837`: `holidays` = `new Array(1)`, a hole beside `2026-12-04`, and a hole beside weekday 2 each gave OVERDUE_MISSING_COD_SUSPECTED long after delivery; a single-hole `batch_weekdays` gave DATA_INCOMPLETE with `NO_BATCH_CLOSE` instead of `INVALID_SETTLEMENT_POLICY`. GREEN after the index-by-index copy: all four give DATA_INCOMPLETE `INVALID_SETTLEMENT_POLICY`; 5 of 5 pass. |
| AC-MIS-01-05 (D8, review round 1) | same file | RED on `d68c63ce`: `batch_weekdays` = `Object.setPrototypeOf(new Array(1), [2])` gave OVERDUE_MISSING_COD_SUSPECTED long after delivery (the hole was filled from the inherited index). GREEN after the plain-array check and own-index copy: it and the matching inherited-holiday case give DATA_INCOMPLETE `INVALID_SETTLEMENT_POLICY`; 5 of 5 pass. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MIS-01 --file docs/product-spec/work-items/FEAT-MIS-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/missing-statements/missing-statement.unit.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Post-merge fixes

- 2026-12-03, `fix/mis01-sparse-policy-arrays`: Codex review of merge head `7bcbca9a` found a P1 (sparse policy arrays bypassed the D7 fail-closed check, AC-MIS-01-05). Fixed per D8 in `settlement-milestones.ts` `parseTerms`; `batch_weekdays` and `holidays` are the module's only policy arrays. Four sparse cases added to the AC-MIS-01-05 test.
  - Review round 1 (Codex, head `d68c63ce`): CHANGES_REQUIRED, P1 `denseArray` read inherited indexed values (`Object.setPrototypeOf(new Array(1), [2])` became `[2]`). Fixed: a non-plain array (prototype not `Array.prototype`) is rejected and only own indices are copied; two inherited-index cases added to AC-MIS-01-05.
  - Review round 2: pending.

## Residual limitations

Nothing calls the classifier in production until A2 wires it to stored policies after FEAT-SET-01 A3 merges. The term shape is copied from FEAT-SET-01 D3; if that review changes a column, A2 adapts the mapping. Holidays are only those listed on the policy version, so an unlisted public holiday can make C one day early. The test manifest uses a 4-digit prefix and needs TASK-AI-273 (PR #795) on main before this branch merges.
