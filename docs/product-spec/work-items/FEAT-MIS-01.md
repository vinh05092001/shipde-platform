# FEAT-MIS-01 — Tell a late COD transfer from one that is not due yet: six missing-statement states

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MIS-01` |
| Feature ID | `FEAT-MIS-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 106, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 mirrors the settlement policy shape of FEAT-SET-01 D3 and imports none of its code (D1). A2 uses FEAT-SET-01 A3 (#899, merged: effective version resolver and loader), FEAT-MAT-01 A2 (#903, merged: stored waybill match results) and FEAT-MAT-03 (merged: manual line links). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2 and Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A milestone predicted too early raises a false "missing COD" alert on money the carrier is not yet due to pay; one predicted too late hides a real missing transfer. A1 is pure computation. A2 adds a read-only route; a scope mistake would show another branch's or another shop's waybills. |
| Allowed paths | `apps/api/src/missing-statements/**`, `apps/api/test-manifest/1300-missing-statement.txt`, this Work Item, its register row and one TRACEABILITY row. A2: `apps/api/test-manifest/1305-missing-statement-list.txt`, one import and one module line in `apps/api/src/app.module.ts`, one drain registration and one doc-comment sentence in `apps/api/src/body-parsers.ts`, an exported scope-reference helper in `apps/api/src/cod-ledger/cod-scope.ts` (no behaviour change to `shipmentScope`), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. Slice B: `apps/web/src/features/missing-statements/**`, `apps/web/src/app/reconciliation/missing-statements/page.tsx`, one target in `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/missing-statements-*.test.ts`, `apps/web/e2e/missing-statements*.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mis-01-b` |
| Implementation checkout | Slice A1: `.worktrees/mis01` from main `68f2e76d`. Post-merge fix: `.worktrees/mis01fix` from main `aa93b837`. Slice A2: `.worktrees/mis01a2` from main `3459fa0b`. Slice B: `.worktrees/mis01b` from main `b37d62dc`. |
| Pull Request | Slice A1 merged from `feat/feat-mis-01-a1` as #810 (`243deddd`). Post-merge fix merged as #826 (`511b5cb1`). Slice A2 merged from `feat/feat-mis-01-a2` as #940 (`19ae1533`). Slice B pending, proposed title `[FEAT-MIS-01] Slice B: finance sees how many unreported delivered waybills are in each of the six missing-statement states, and which ones`. |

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

A1: no settlement policy storage was on main, so A1 depended on nothing unmerged. A2: FEAT-SET-01 A3 (approved version in force, loader), FEAT-MAT-01 A2 and FEAT-MAT-03 (statement line matches) are merged. FEAT-SET-02 has no approved threshold version or carry verdict on main, so A2 never reports VALID_EXCLUSION (D12).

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

9. **D9 — A2 route: classify on read.** `GET /api/v1/missing-statements` lists one page of the session shop's delivered waybills (`current_status = DELIVERED`, with or without a delivery time) that have no statement line (D10), each with its state, reason code, milestones A, B and C and the id of the settlement policy version behind them. The state is computed at the server clock on every read; nothing is persisted (stored history is FEAT-MIS-02). Query: `carrier_account_id` (UUID), `page` (1–100000, default 1), `page_size` (1–200, default 50), parsed by FEAT-SET-01 `listInput`; another value is 400 `VALIDATION_ERROR` naming the field. Order: `delivered_at` ascending with undated waybills first, then id, so the oldest (most likely overdue) and the unclassifiable come first. One extra row is read to set `meta.has_more`; there is no total count.
10. **D10 — What counts as a statement line in A2.** A waybill has a statement line when a stored FEAT-MAT-01/MAT-02 waybill match result for it is `MATCHED`, or a FEAT-MAT-03 manual link to it is `LINKED`, in the same shop. A staged line that matching has not processed yet does not count: PR-05 classifies source-only orders after matching (step 9). The exclusion is a SQL anti-join on both tables (indexed by `merchant_id, shipment_id`), so paging counts only missing waybills.
11. **D11 — Permission and scope.** Either `reconciliation:run_review_audit` or `reconciliation:view_audit` reads the list (RBAC matrix "Run/review audit", SCR-AUD-01), checked by the FEAT-DASH-03 guard; a session without a shop is 403. Inside one RepeatableRead snapshot the session, user and permissions are re-read with ordinary reads (FEAT-COD-01 `readActor`: an ended session is 401 `SESSION_INVALID` with `next_action: LOGIN`), and a waybill is listed only when (a) it is visible under the order read rule on its own branch and warehouse (FEAT-COD-01 `shipmentScope`, the same references, expressed in SQL) and (b) its carrier account is inside the caller's carrier-account grants (FEAT-CAR-02 `accountScope`). A `carrier_account_id` filter of another shop or outside the grants gives an empty page, never 403 or 404, so account ids cannot be probed. A serialization failure is a retryable 503.
12. **D12 — Policy version and exclusion.** One query loads the APPROVED versions of the page's carrier accounts (FEAT-SET-01 A3 loader, D14 there); the version in force on the Asia/Ho_Chi_Minh delivery date is resolved per waybill (FEAT-SET-01 D13) and classified by A1 `classifyMissingStatement`. Two versions in force give DATA_INCOMPLETE `INVALID_SETTLEMENT_POLICY` with no policy version, never a guess. `valid_exclusion` is always false in A2: FEAT-SET-02 has no approved threshold version or account-level carry verdict on main, so VALID_EXCLUSION is deferred and a waybill held back by a threshold shows its time-based state.
13. **D13 — Response.** Each item: `shipment_id`, `tracking_code`, `carrier_account_id`, `delivered_at` (ISO UTC or null), `state`, `reason_code`, `policy_version_id`, `milestones` (`{a, b, c}` ISO UTC, or null for DATA_INCOMPLETE). No money amount, recipient data or free text. Every response is written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304); errors use the FEAT-SET-01 canonical filter. A body sent with the GET is drained unread before the global JSON parser (repo drain pattern). Read-only: no audit row.
14. **D14 — Slice B screen.** `/reconciliation/missing-statements` is the "Six missing states" part of SCR-AUD-01 (data quality, processing statuses, findings and money levels belong to other Work Items). It is read-only: on open it reads `listMissingStatements` page 1 with `page_size` 200, and "Tải thêm" reads the next page while `has_more` is true. One navigation target in the Đối soát group is shown for either audit grant (D11); the API still decides access.
15. **D15 — Counts are over loaded rows only.** A2 has no total, so the six summary cards count the waybills loaded so far. All six states are always shown, zero included, with the number of loaded waybills; while `has_more` is true the summary says more waybills exist and the counts are not complete. A waybill repeated on a later page (offset paging over a live list) is counted and listed once, by `shipment_id`. "Tải lại" restarts from page 1 at the current server clock. Only OVERDUE_MISSING_COD_SUSPECTED is styled as an alert; DATA_INCOMPLETE is a warning; the four not-due states are neutral. The VALID_EXCLUSION card says the threshold rule is not applied yet (D12).
16. **D16 — Strict decoding.** The answer must be the closed A2 shape for the page that was asked: `meta.page` equal to the request, `page_size` 1–200, `has_more` boolean, items with exactly the D13 keys, UUID ids, a non-empty tracking code, a known state, and either DATA_INCOMPLETE with a known `reason_code`, `milestones` null and a UUID or null version, or another state with `reason_code` null, a UUID version, a delivery time and milestones A ≤ B ≤ C as RFC 3339 instants. Any other answer shows nothing from it and is reported as an unknown failure.
17. **D17 — Failures.** 401 signs out only when the stored session is still the one that was sent (FEAT-MAT-01 Slice B D18) and shows the sign-in panel; 403 shows the forbidden panel; 503 and every other answer (400, 5xx, no answer, off-contract) show a retry. Server text is never shown; the correlation id is. A failed "Tải thêm" keeps the rows already loaded and retries only that page.
18. **D18 — Row display.** Each row shows the tracking code, the delivery time, the state label, the reason label for DATA_INCOMPLETE, milestones A, B and C, and the policy version id. Times are shown in Asia/Ho_Chi_Minh; nothing else (no money, no recipient) is on the screen.

## Author boundary and scope

In scope: milestone prediction, the six-state classifier, unit tests and the test manifest entry.

A2 in scope: the list route, its scope and permission checks, the SQL anti-join, OpenAPI and generated contract types, unit tests and a PostgreSQL spec of the query.

Out of scope: persisted classifications and re-evaluation history (FEAT-MIS-02), a state filter or per-state counts (Slice B: the state is computed per row after paging), VALID_EXCLUSION from an approved threshold (FEAT-SET-02 later slice), aging, case creation. Slice B (D14–D18) adds the SCR-AUD-01 six missing states summary screen; a carrier-account filter, server-side per-state totals, aging and drill-down to the waybill stay out of scope.

## Business rules and edge cases

- Six states only; a statement line takes the waybill out of the population instead of adding a seventh state.
- A delivery just after local midnight that is still the previous day in UTC uses the local date.
- A batch weekday that is a holiday closes nothing; the next listed weekday closes the batch.
- A holiday inside the transfer lag pushes C by one business day; weekends never count.
- BR-MIS-01: the exclusion is an account-level verdict passed in, never derived from one waybill.

## API, event and data impact

A2: `GET /api/v1/missing-statements` (operationId `listMissingStatements`), schemas `MissingStatementItem` and `MissingStatementListResponse`. No migration, event, job, audit row or persisted row.

A1: no route, contract, migration, event, job or persisted row. Exports `predictMilestones(deliveredAt, terms)`, the `SettlementTerms`, `Milestones` and `MilestonePrediction` types from `apps/api/src/missing-statements/settlement-milestones.ts`, and `classifyMissingStatement(input)` with `MISSING_STATEMENT_STATES` from `apps/api/src/missing-statements/missing-statement-classifier.ts`.

## WHERE (key files)

- `apps/api/src/missing-statements/settlement-milestones.ts:140` — A, B and C (D2–D4) and the fail-closed policy check (D7, D8).
- `apps/api/src/missing-statements/missing-statement-classifier.ts:52` — state order and exclusion (D5, D6).
- `apps/api/src/missing-statements/missing-statement-list.repository.ts` — A2 tenant-, grant- and scope-bound page with the statement line anti-join (D9–D11).
- `apps/api/src/missing-statements/missing-statement-list.ts` — A2 per-waybill policy resolution and classification (D12, D13).
- `apps/api/src/missing-statements/missing-statement-list.service.ts` and `.controller.ts` — A2 snapshot, permission re-check and HTTP envelope (D11, D13).
- `apps/web/src/features/missing-statements/` — Slice B decoding, counts and screen (D14–D18).
- `apps/api/src/cod-ledger/cod-scope.ts` `shipmentScopeRefs` — the references `shipmentScope` already resolved, exported unchanged so A2 binds them into SQL (D11).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MIS-01-01 | A1. Tuesday/Friday 17:00 closes, 2 days eligibility, 3 business days lag; a Saturday close; a delivery at 01:00 local that is the previous day in UTC. | A, B and C as exact UTC instants in local calendar terms; weekends skipped; local date used. | unit |
| AC-MIS-01-02 | A1. Holidays on batch days and inside the lag; delivery exactly at a cutoff; 60 holidays on every batch Monday. | Holidays close no batch and do not count; B strictly after A; the 61st Monday closes. | unit |
| AC-MIS-01-03 | A1. One waybill with no statement line, clock just before and at A, B and C; the same waybill with a line. | NOT_ELIGIBLE, ELIGIBLE_WAITING_BATCH, BATCH_CLOSED_WAITING_TRANSFER, OVERDUE_MISSING_COD_SUSPECTED with milestones and policy version; frozen; null when a line exists. | unit |
| AC-MIS-01-04 | A1. Proven account-level exclusion at A, at B and after C. | ELIGIBLE_WAITING_BATCH, then VALID_EXCLUSION, then VALID_EXCLUSION. | unit |
| AC-MIS-01-05 | A1. No delivery time, invalid Date, no policy, or a malformed policy, long after delivery; invalid clock. | DATA_INCOMPLETE with the reason code and no milestones, never overdue; invalid clock TypeError. | unit |
| AC-MIS-01-06 | A2. A page with waybills of two carrier accounts: each side of a policy version boundary, an account without an approved version, two versions in force, no delivery time; clock past C. | The version in force on the local delivery date names `policy_version_id` with A, B, C and OVERDUE_MISSING_COD_SUSPECTED; NO_SETTLEMENT_POLICY, INVALID_SETTLEMENT_POLICY (no version id) and NO_DELIVERY_TIME as DATA_INCOMPLETE; never VALID_EXCLUSION. | unit |
| AC-MIS-01-07 | A2. The page query for an owner, a branch/warehouse-scoped user, an account filter, and a caller with no granted account. | One tenant-bound SQL read of DELIVERED shipments with the MATCHED and LINKED anti-joins, the granted account list and the scope clauses; page_size + 1 read, `has_more` set and the extra row dropped; no granted account reads no shipment. | unit (query shape) + integration, PostgreSQL |
| AC-MIS-01-08 | A2. Neither audit grant, the view-only grant, an ended session, a filter outside the grants, an invalid query value. | 403; 200; 401 SESSION_INVALID LOGIN; empty page; 400 VALIDATION_ERROR on the field. | unit |
| AC-MIS-01-09 | B. A closed answer for the page asked; answers with an extra key, another page, an unknown state or reason, a reason on a timed state, milestones on DATA_INCOMPLETE, milestones out of order, an invalid date, a timed state without delivery time or version. | The closed answer decodes; every other answer decodes to nothing (D16). | unit |
| AC-MIS-01-10 | B. Loaded rows across two pages with a repeated waybill, some states absent, `has_more` true then false. | Six counts, zeros included, each waybill counted once; the summary says counts are incomplete while more pages exist (D15). | unit |
| AC-MIS-01-11 | B. 401, 403, 503, 400, 500, no answer, an off-contract 200; the request URL. | expired, forbidden, busy, unknown with the correlation id; server text never shown; one page of 200 asked (D14, D17). | unit |
| AC-MIS-01-12 | B. Open the screen; load more with a repeated waybill; an empty list; a failed load more; no answer and an off-contract body; 403; 401 for the stored session and for a session another tab replaced. | Page 1 with page_size 200 is read once on open; six cards, the overdue alert and the rows show; load more appends, counts the repeat once and completes the counts; empty state without alert; a failed load more keeps the rows and retries that page; unknown with retry; forbidden panel; sign-in panel, while a stale 401 keeps the newer sign-in (D14–D18). | e2e interactions (CI) |

## UI states

**2026-12-10 visual follow-up (D15, D17, D18; AC-MIS-01-12).** Tiles and tabs filter the loaded waybills. Tracking-code search applies on Enter. Counts include all loaded rows. Nonzero overdue and incomplete counts use risk and warning tones respectively. The complete empty list is green. At 390px each waybill stacks its milestones and history action. D18 requires the policy version ID, shown in muted monospace below “Phiên bản chính sách”. Lookup references open under “Chi tiết kỹ thuật”.

- AC-MIS-01-12: RED on the original screen (missing tile tone and unstacked row at 390px). GREEN: all 14 list/history interactions passed, including axe checks, and all 261 web unit test files passed. Existing Slice B paths cover the change.

No UI in A1 or A2. Slice B: loading (status skeleton), loaded (six cards, overdue alert when any, table), empty (no unreported delivered waybill), partial (more pages exist: counts incomplete, "Tải thêm"), load-more failure (rows kept, retry), forbidden (403 panel), signed out (401 sign-in panel), failure (retry with correlation id). Aging stays deferred.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Classifier (this branch) | Milestones and six states as a pure module, AC-01…05. About 260 production lines. |
| A2 — Missing statement list (branch `feat/feat-mis-01-a2`) | Tenant- and grant-scoped list of delivered waybills without a matched or linked statement line, with state, milestones and policy version (D9–D13); OpenAPI; AC-06…08 unit tests and a PostgreSQL spec of the query. |
| B — Audit results summary (branch `feat/feat-mis-01-b`) | SCR-AUD-01 six missing states: counts over loaded rows, the list with milestones, paging, failure states (D14–D18); AC-09…12. |
| Later | Carrier-account filter, server-side per-state totals, aging and drill-down. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the module; reach GREEN.
- [x] T04 — Record D9–D13 and the A2 matrix.
- [x] T05 — Implement the A2 route, OpenAPI and tests; unit rows GREEN.
- [ ] T06 — Run the A2 PostgreSQL spec in CI.
- [x] T07 — Record D14–D18 and the Slice B matrix.
- [x] T08 — Implement the Slice B screen with unit tests and e2e interactions.
- [ ] T09 — Run the Slice B e2e interactions in CI.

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
| AC-MIS-01-06…08 (A2) | `apps/api/src/missing-statements/missing-statement-list.unit.spec.ts`, `missing-statement-list.service.unit.spec.ts` | RED by mutation: an ambiguous version passed to the classifier as "no policy" (NO_SETTLEMENT_POLICY instead of INVALID_SETTLEMENT_POLICY), the MATCHED status filter dropped from the anti-join, and the audit permission re-check removed each failed its AC test. GREEN restored: 5 of 5 pass (`bun test` from `apps/api`). |
| AC-MIS-01-09…11 (B) | `apps/web/src/tests/missing-statements-decode.test.ts` | RED by mutation: milestone order check removed (B after C decoded), the repeated-waybill skip removed in `mergeRows` (five rows, two counted for GHN2), and 503 not mapped to busy each failed their AC test. GREEN restored: 5 of 5 pass (`bun test` from `apps/web`); `run-unit-tests.mjs` 84 files pass. |
| AC-MIS-01-12 (B) | `apps/web/e2e/missing-statements.interactions.spec.ts` | Runs in CI only (no local Node or Playwright): stubbed `listMissingStatements` answers are checked against the OpenAPI response schema by the harness. |
| AC-MIS-01-07 (A2, PostgreSQL) | `apps/api/src/missing-statements/missing-statement-list.integration.spec.ts` | Runs in CI only (no local database): shop, account, status, MATCHED and LINKED exclusion, UNLINKED kept, order, paging and scope against real SQL. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MIS-01 --file docs/product-spec/work-items/FEAT-MIS-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/missing-statements/missing-statement.unit.spec.ts
(cd apps/api && bun test ./src/missing-statements/missing-statement-list.unit.spec.ts ./src/missing-statements/missing-statement-list.service.unit.spec.ts)
bun scripts/verify-contracts.ts
(cd apps/web && bun test ./src/tests/missing-statements-decode.test.ts)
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

A2 never reports VALID_EXCLUSION until FEAT-SET-02 approves thresholds (D12). A waybill whose statement line is staged but not yet matched is still listed (D10). A2 has no state filter or totals, so the Slice B counts cover only the loaded pages and say so (D15); offset paging over a live list can skip a waybill that moves up a page between two reads until the screen is reloaded. The term shape is copied from FEAT-SET-01 D3; if that review changes a column, A2 adapts the mapping. Holidays are only those listed on the policy version, so an unlisted public holiday can make C one day early. The test manifest uses a 4-digit prefix and needs TASK-AI-273 (PR #795) on main before this branch merges.
