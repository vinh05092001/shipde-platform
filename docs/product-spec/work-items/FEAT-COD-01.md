# FEAT-COD-01 — COD ledger: expected against carrier-reported COD per shipment

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-COD-01` |
| Feature ID | `FEAT-COD-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 114, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged `shipments`, `carrier_statements` and `statement_rows` tables, sessions, RBAC (`FEAT-RBAC-01`) and the FEAT-RBAC-02 order scope rule (`apps/api/src/orders/order-scope.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice B, 2026-12-03; Slice A2, 2026-12-04; Slice B2, 2026-12-06; under the Operator's standing authorization); `CODEX` (Phase 2 responsive keyboard follow-up, 2026-12-07, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong ledger line hides missing cash or invents a shortfall; a leaked line exposes another shop's COD amounts. |
| Allowed paths | `apps/api/src/cod-ledger/**`, one import and one module line in `apps/api/src/app.module.ts`, one import and one call in `apps/api/src/body-parsers.ts`, the `isSessionExpired` helper in `apps/api/src/session/session.service.ts` (byte-identical to the FEAT-ADR-02 hunk), `apps/api/test-manifest/610-cod-ledger.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B adds `apps/web/src/features/cod-ledger/**`, `apps/web/src/app/reconciliation/cod-ledger/page.tsx`, one navigation entry in `apps/web/src/components/shell/navigation.ts`, `apps/web/e2e/cod-ledger*.ts` and their `testMatch` entry in `apps/web/playwright.interactions.config.ts`, `apps/web/src/tests/cod-ledger-session-decode.test.ts` and its entry in the `apps/web/package.json` `test` script (review round 1), and `apps/web/src/context/auth-events.ts` with one import and one token-change effect in `apps/web/src/context/AuthContext.tsx` (review round 2). Slice A2 adds `apps/api/test-manifest/611-cod-ledger-a2.txt` and one compatibility case in `apps/web/src/tests/cod-ledger-session-decode.test.ts`; no migration, no change to `CodLedgerEntry` or its consumers. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/feat-cod-01-mobile-ledger-scroll` |
| Implementation checkout | A2: `.worktrees/cod01a2` from main `4a198983`. B: `.worktrees/cod01b` from main `3a5a3a11`. A1 was `.worktrees/cod01-a1` from main `ab248e6e`. B2: `.worktrees/20261206-mimi-delivery` from main `1f2c929db`. |
| Pull Request | A1: #753 (merged from `feat/feat-cod-01-a1`). B: #870 (merged). A2: merged. B2: pending, proposed title `[FEAT-COD-01] Slice B2: bank-received column, delivery period filter, and period summary on /reconciliation/cod-ledger`. |

## Business outcome

A shop's finance team sees, for every delivered shipment that carries COD, how much cash the carrier owes (expected), how much the carrier's statement says it collected, and whether the two agree. Shortfalls and doubtful double reports become visible per waybill before money is settled (DEC-009: a carrier report alone cannot prove receipt, so the bank leg follows in A2). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-COD-01: expected, carrier reported and bank received. |
| [Baseline DEC-009](../docs/00-control/BASELINE-AND-DECISIONS.md) | Ship Dễ provides a COD ledger and bank reconciliation; a carrier report alone cannot prove receipt. |
| [Reports REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md) | COD ledger: expected, carrier reported and actually received. |
| [Data lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Expected COD comes from the approved source order; carrier COD from the carrier statement. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. Scope includes branch and warehouse. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, page pagination, canonical errors. |

## Preconditions and dependencies

`shipments.cod_amount`, `carrier_statements` and `statement_rows` (with `match_status` and `matched_shipment_id`) exist on main. No module reads them as a ledger yet. Statement import (FEAT-IMP-04), matching (FEAT-MAT-01) and bank allocation (FEAT-BNK-01) are other Work Items; A1 reads whatever they have stored and writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the read-only expected and carrier legs.** `GET /api/v1/cod-ledger` lists ledger lines. The bank-received leg needs bank transactions and allocations that no merged module stores yet, so it is A2; the contract adds it additively. No write, event or job in A1.
2. **D2 — Permission.** `reconciliation:run_review_audit` (Owner, Accountant, Finance hold it; Warehouse and Ops/CS do not). No new permission or role change. Platform sessions without a shop are denied.
3. **D3 — Which shipments.** One line per shipment of the session shop with `current_status = DELIVERED` and `cod_amount > 0`: COD is owed once the parcel is delivered. Returned, lost or in-transit shipments owe no COD and are out of A1; COD reported for them is a discrepancy (FEAT-AUD-02).
4. **D4 — Carrier-reported amount.** Current evidence is the sum of the promoted lines linked to the shipment by MAT-01's primary exact waybill match, per import. Unpromoted or superseded rows and secondary, fuzzy, ambiguous and unmatched rows do not count. For a shipment without any such evidence, preserve the legacy exact-row read; never mix the two sources. A zero amount still counts as one report.
5. **D5 — State.** `AWAITING_CARRIER_REPORT` (no exact row), `MULTIPLE_STATEMENTS` (rows from more than one statement: a revised or duplicate statement must be reviewed, never summed into a silent match), otherwise `MATCHED`, `SHORT` or `OVER` by exact integer comparison. Amounts from distinct statements stay separate: `statement_reports` lists each statement's own sum (ordered by statement id), and `carrier_reported_cod_vnd` and `difference_vnd` (reported minus expected) are set only when exactly one statement reports the line, so they are null for AWAITING_CARRIER_REPORT and MULTIPLE_STATEMENTS. Amounts are integer VND; a value outside the safe-integer range fails the request (500) instead of being rounded.
6. **D6 — Fresh authorization without locks.** The permission, user, role and session (status, absolute expiry and the 30-day inactivity limit through `isSessionExpired` from `session.service.ts`) are re-read with ordinary reads in the same RepeatableRead transaction as the ledger rows. A read takes no FOR UPDATE locks, which would deadlock with role deletion and serialize shops on the system role rows. An invalid session gives 401 SESSION_INVALID with `next_action: LOGIN`.
7. **D7 — Scope.** The FEAT-RBAC-02 order read rule applies to the shipment's own `branch_id` and `warehouse_id`: the system Owner and `search:tenant_wide` holders see all lines; others see a line only when every present dimension resolves to a granted row, and never a line with neither. Resolution matches order-scope exactly (a canonical UUID resolves to the row with that id first, then by code), expressed as a query filter so paging stays correct. Empty grants deny. A wildcard (`*`) grant covers its whole dimension, including a stored reference that no longer resolves, exactly as `allows()` in `order-scope.ts` decides it for orders.
8. **D8 — Errors and caching.** A catch-all filter passes a canonical error only with string `code`/`message` and boolean `retryable`, rebuilds `fields` from strings, maps other 4xx by status and any 5xx to 503 SERVICE_UNAVAILABLE, and any non-HTTP error to 500 INTERNAL_ERROR with one structured log line (class name only; a non-UUID correlation id is withheld). Every response is `Cache-Control: private, no-store`, written with `res.end` so no ETag and never a 304. A body sent on the GET is drained unread by a route-scoped reader registered in `applyBodyParsers`, so the global JSON parser cannot answer it with a non-canonical 400/413/415.
9. **D9 — Paging.** `page` 1–100000 (default 1) and `page_size` 1–200 (default 50); unknown query keys are rejected as `query` without echoing names or values. Order: newest delivery first, then shipment id.
10. **D10 — Screen route and entry.** The information architecture lists no COD ledger screen, so B serves it at `/reconciliation/cod-ledger` beside the other reconciliation screens and adds one navigation entry in the Reconciliation group, shown as the shell resolves permissions (`GET /me` + roles through `resolveRolePermissions`) for `reconciliation:run_review_audit`, the permission `listCodLedger` requires. The API still decides access: a 403 is a dedicated forbidden state. The screen offers no action that changes data. It touches no FEAT-DASH-04 dashboard or FEAT-REP-01 evidence file; the per-statement evidence drill-down (rows, rule, file) is FEAT-REP-01's.
11. **D11 — Filters.** Carrier is a server filter (`carrier_code`, page reset to 1). `listCodLedger` has no state parameter, so the state chips narrow the loaded page only; their legend says "on page N" and each chip shows its count on that page, so the chips never imply a shop-wide total. Changing carrier or page clears the chip. There is no total count: "next" is enabled only after a full page of 50.
12. **D12 — Money and drill-down.** Every amount goes through the existing `Money` component (`tabular-nums`, `vi-VN` grouping, `đ`); the difference shows its sign. A null reported amount or difference shows a dash with a screen-reader reason, never 0. The per-line detail shows the state's meaning, the shipment id and each statement's own amount from `statement_reports`; MULTIPLE_STATEMENTS lines never show a summed amount. MATCHED reads "matches the carrier report" and the page says it is not bank receipt (DEC-009).
13. **D13 — Strict decoding.** A 200 is used only with a non-empty `meta.correlation_id`, the requested `page`/`page_size`, at most 50 items, each exactly the closed `CodLedgerEntry` keys with UUIDs, known carrier and state, strict RFC 3339 `delivered_at` on a real calendar day (second below 60) or null, safe-integer VND with expected at least 1, and the A1 D5 invariants: `statement_count` equals the reports, AWAITING has none and MULTIPLE more than one with null reported and difference, and MATCHED/SHORT/OVER have one report equal to the reported amount with difference = reported − expected of the matching sign; the reports name distinct statements in strictly ascending `statement_id` order, as A1 emits them, so two reports of one statement can never pass as MULTIPLE_STATEMENTS (review round 1). Anything else is an error state, never partial data.
14. **D14 — Errors and session.** The failure kind comes from the status alone, before the body is read (a 403 locks at once); the state shows the `x-correlation-id` header id at once, and the body's `meta.correlation_id` (else the header id, else a client request id) replaces it when the body has been read. Server text is never shown. A 401 calls `logout()` only when the token that got it is still the stored token; a stale tab's 401 shows "session changed in another tab" with a reload, leaving the newer login intact. Review round 1: signing out makes AppShell remount the page, so the 401 record (token, correlation id, stale) lives in a module-memory store (`session-end.ts`, read through `useSyncExternalStore`) bound to the exact token that got the 401: it is written at the status line with the header id before `logout()`, the body's id fills it in later, reports for any non-current token are dropped and never overwrite another token's record, and a new sign-in discards it. Review round 2: the discard no longer depends on the ledger page being mounted. `AuthProvider` announces every token change (restore, sign-in, sign-out) through `auth-events.ts`, which `session-end.ts` subscribes to at module load; every new sign-in in the tab (even with the same token string) starts a new sign-in generation and clears the record, and the record is shown only in the generation that created it, so signing in as B and out again on another screen and going Back to the ledger never shows A's code. Review round 3: every write is generation-checked, not only token-checked. Each request captures its sign-in (token and generation, announcing the token first so the first request after a sign-in never captures the previous generation) when it starts; every callback (answer, 401 status, 401 body, error body) carries it, the hook drops any callback once it is no longer the current sign-in, and `reportSessionEnd` records and calls `logout()` only for the current generation, so a delayed 401 body from before a same-token re-sign-in neither writes a record nor signs out the new sign-in. A request that got a 401 is never aborted, so unmounting on logout cannot cut off its body. Otherwise the list mounts with `key={token}`, and every filter, page or retry aborts the previous request and drops its answer.

### Slice A2 decisions (Claude, 2026-12-04, Operator's standing authorization)

15. **D15 — Which batch a line belongs to.** A settlement batch is FEAT-BNK-03's: a carrier account and batch reference of the account's latest STAGED carrier statement import revision that carries the reference (FEAT-BNK-03 D4). A shipment belongs to a batch when a non-ERROR line of that revision names the shipment's `tracking_code` exactly as its `waybill`, on the shipment's own carrier account. A line of an older revision, or of a revision a later one replaced for that reference, never places a shipment in a batch.
16. **D16 — Bank status per line.** Each line's bank leg is a `CodLedgerBankLeg` in the response's `bank_legs` array (D20). Its `bank_status` is independent of the carrier state (BR-BAT-01): `NOT_IN_BATCH` (no batch names it), `MULTIPLE_BATCHES` (two or more batches name it: reviewed, never summed), `RESTRICTED` (its carrier account lies outside the caller's carrier account grants, FEAT-BNK-03 D4: no batch figure is shown), and for one batch by its live confirmed allocations (FEAT-BNK-03; a reversed link is deleted and never counts) against its net transfer: `NO_TRANSFER_DUE` (net 0 or less: fees absorb the COD, so no bank evidence can exist), `AWAITING_BANK` (nothing allocated), `PARTIALLY_RECEIVED` (allocated below net), `RECEIVED` (allocated at least the net, including a batch a later revision left over-allocated).
17. **D17 — Bank-received amount.** `bank_received_cod_vnd` is set only for `RECEIVED`: the COD the batch's lines report for this shipment, because the batch's whole net transfer is evidenced in the bank. A partly paid batch is never prorated into per-line figures (DEC-009, BR-BNK-04): the line shows null and `bank_batch` gives the batch's own `batch_ref`, `carrier_statement_import_id`, `net_vnd` and `allocated_vnd`. `bank_batch` is null for `NOT_IN_BATCH`, `MULTIPLE_BATCHES` and `RESTRICTED`.
18. **D18 — Period filter.** Optional `from` and `to` (`YYYY-MM-DD`, Vietnam calendar days, UTC+7) keep only lines delivered inside the window. They follow FEAT-DASH-04 D4 exactly, through its `dashboardQuery`, so the ledger and the dashboard read the same window: `to` defaults to today, `from` to the 30 days ending on `to`, at most 92 days, a start in the future, `from` after `to` or a bad date is 400 `VALIDATION_ERROR` naming the field without echo. Without either key the A1 behaviour is unchanged (every delivered COD line, including those without a delivery time).
19. **D19 — Totals per state.** With a period, the response carries `summary`: `from`, `to`, one row per ledger state and a `total`, each with `shipment_count`, `expected_cod_vnd`, `carrier_reported_cod_vnd` (the single-statement amount for MATCHED, SHORT and OVER; null for AWAITING_CARRIER_REPORT and MULTIPLE_STATEMENTS, which are never summed; the total sums only MATCHED, SHORT and OVER), `bank_received_count` and `bank_received_cod_vnd` (D17 amounts only). It covers every line of the filtered set (carrier, period and the caller's scope), not just the page, read in the same RepeatableRead snapshot as the page in id-ordered chunks of 5 000 (FEAT-DASH-04 D7). Without a period `summary` is null, so an unbounded shop history is never aggregated on a page read.
20. **D20 — Consumer compatibility.** `CodLedgerEntry` is closed and is also the FEAT-REP-01 drill-down `summary`, so it does not change. The list response gains two top-level keys: `bank_legs`, one `CodLedgerBankLeg` per `data` item in the same order with its `shipment_id`, and `summary` (D19). Slice B's strict decoder reads only `data` and `meta`, so the merged screen keeps working unchanged; it shows no bank column yet (Slice B2), and its text that MATCHED is not bank receipt stays true.

## Author boundary and scope

In scope: `GET /api/v1/cod-ledger` with `carrier_code` (canonical code or the shared VTP / JT_EXPRESS aliases, normalized by `normalizeCarrierCode` from `@shipde/contracts`), `page`, `page_size`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Slice B scope: the ledger screen (D10–D14) over the merged `listCodLedger`; no API or contract change.

Slice A2 scope: the bank leg per line (D15–D17), the period filter (D18) and the per-state summary (D19) on `listCodLedger`, additive contract fields, and the compatibility check of the merged Slice B decoder (D20).

Out of scope: showing the bank leg and summary on the screen (Slice B2); exports; discrepancy findings and cases (FEAT-AUD-02, FEAT-CAS-01); any write or carrier call.

## Business rules and edge cases

- The tenant comes only from the session; another shop's statement row that names this shop's shipment never counts.
- Two statements reporting the same shipment never produce MATCHED or OVER by summing; the line says MULTIPLE_STATEMENTS, with null single reported amount and difference and each statement's amount in `statement_reports`.
- Validation errors name the field and never echo submitted values.

## API, event and data impact

New operation `listCodLedger` and schemas `CodLedgerState`, `CodLedgerEntry`, `CodLedgerStatementReport`, `CodLedgerListResponse`; generated types exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation. `isSessionExpired` is extracted in `session.service.ts` without behaviour change (same hunk as FEAT-ADR-02, so either merge order is clean).

## WHERE (key files)

- `apps/api/src/cod-ledger/cod-ledger.controller.ts:24` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/cod-ledger/cod-ledger.service.ts:27` — snapshot read: re-authorization, scoped page, grouped exact statement amounts.
- `apps/api/src/cod-ledger/cod-scope.ts:25` — non-locking actor re-read and the scope filter.
- `apps/api/src/cod-ledger/cod-ledger-view.ts:31` — ledger state and line (pure).
- `apps/api/src/cod-ledger/cod-ledger-input.ts:34` — strict query.
- `apps/api/src/cod-ledger/cod-ledger.filter.ts:61` — catch-all canonical envelope.
- `apps/api/src/cod-ledger/cod-ledger-body-drain.ts:14` — GET body drain, registered in `applyBodyParsers`.
- `apps/api/src/cod-ledger/cod-bank-leg.ts:31` — A2: batch membership, net and live allocations (D15), bank status and received amount (D16, D17).
- `apps/api/src/cod-ledger/cod-ledger-summary.ts:36` — A2: per-state totals (D19).
- `apps/api/src/cod-ledger/cod-ledger.service.ts` — A2: period filter, carrier account grants, chunked summary in the same snapshot.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-COD-01-01 | A1. Delivered COD shipments with an exact full report, a short report plus a fuzzy row, reports on two statements, and none. | MATCHED, SHORT with the difference (fuzzy ignored), MULTIPLE_STATEMENTS with count 2, null reported and difference and one amount per statement, AWAITING_CARRIER_REPORT with null reported and difference; integer VND. | unit + integration, HTTP + PostgreSQL |
| AC-COD-01-02 | A1. Another shop's owner lists; its statement also names this shop's shipment. | Each shop sees only its own lines; the foreign row never changes this shop's amounts. | integration, HTTP + PostgreSQL |
| AC-COD-01-03 | A1. No session, a role without `reconciliation:run_review_audit`, and a holder. | 401 / 403 canonical with meta.correlation_id and no data; the holder gets 200. | integration, HTTP |
| AC-COD-01-04 | A1. In-transit and zero-COD shipments exist; carrier filter, paging, bad and unknown query values. | Only delivered COD lines; filter (aliases VTP and JT_EXPRESS normalized) and paging honoured with meta page/page_size; 400 VALIDATION_ERROR naming the field without echo. | unit + integration |
| AC-COD-01-05 | A1. An accountant scoped to one warehouse. | Sees only lines in that warehouse (stored by code or id); lines with no branch or warehouse are hidden; empty grants deny. | unit + integration |
| AC-COD-01-06 | A1. A non-HTTP failure, a 5xx, a forged field value, a GET with a malformed body, a revoked session. | 500 INTERNAL_ERROR without detail and one class-name log; 503; no echoed value; body ignored (200); 401 SESSION_INVALID with LOGIN; all `private, no-store`, no ETag. | unit + integration |
| AC-COD-01-07 | B. A finance user opens the ledger with MATCHED, SHORT, AWAITING and MULTIPLE_STATEMENTS lines, opens a line, filters by carrier and pages. | Each line shows waybill, order, carrier, delivery time, expected, reported and signed difference in VND with its state; nulls show a dash; the detail lists each statement's own amount and never a sum; carrier goes to the API from page 1; paging and empty states offer the next step. Keyboard and axe clean. | e2e, browser with stubbed API |
| AC-COD-01-08 | B. The user picks a state chip, including one with no line on the page. | Only that state's lines on the loaded page; counts per chip; no request is sent; an empty chip offers "show all". | e2e, browser with stubbed API |
| AC-COD-01-10 | A2. Lines in a fully allocated batch, a partly allocated batch, an unallocated batch, a batch whose fees exceed its COD, two batches, no batch, a batch replaced by a later revision, and one whose only allocation was reversed. | RECEIVED with the batch's COD for the line; PARTIALLY_RECEIVED, AWAITING_BANK and NO_TRANSFER_DUE with null amount and the batch's net and allocated; MULTIPLE_BATCHES and NOT_IN_BATCH with null batch; the older revision and the reversed link never count. | unit + integration, HTTP + PostgreSQL |
| AC-COD-01-11 | A2. The caller's carrier account grants exclude a line's account; another shop allocates to a batch with the same reference. | RESTRICTED with no batch figures; the foreign allocation never changes this shop's status or amount. | unit + integration |
| AC-COD-01-12 | A2. `from`/`to` given, malformed, reversed, longer than 92 days; neither given. | Only lines delivered inside the Vietnam window; 400 VALIDATION_ERROR naming the field without echo; without a period every line as in A1 and `summary` null. | unit + integration |
| AC-COD-01-13 | A2. A period whose lines span more than one page and every state. | `summary` counts every line of the window, per state and in total, with expected, single-statement reported (null for AWAITING and MULTIPLE) and bank-received amounts in integer VND. | unit + integration |
| AC-COD-01-14 | A2. Slice B's decoder receives an A2 response. | The lines decode unchanged; `bank_legs` and `summary` never make the screen fail. | unit (web) |
| AC-COD-01-15 | B2. Finance user filters `/reconciliation/cod-ledger` by delivery period (`from`/`to`), views the bank-received column, opens batch drill-down, views period totals summary, and enters an invalid >92-day range. | D18 period validator rejects partial/reversed/>92-day ranges locally; `decodeLedgerA2` rejects prorated/inconsistent bank legs while keeping Slice B responses backward-compatible; summary card and bank column render cleanly; 0 axe violations; all Slice B tests stay green. | unit (`cod-ledger-b2-bank-summary.test.ts`); Playwright + axe (`cod-ledger-b2.interactions.spec.ts`) |
| AC-COD-01-09 | B. The API answers 400, 401 (current or stale token), 403 with an unreadable body, 503, an internally inconsistent line, or an older filter's answer arrives late. | Validation with clear-filter, sign-in after logout with the 401 id, stale-tab notice without logout, dedicated forbidden with the header id, retryable error with no partial rows; server text never shown; the late answer never renders. | e2e, browser with stubbed API |

## UI states

No UI in A1. Slice B (`/reconciliation/cod-ledger`) covers loading (skeleton), empty (none yet, carrier filter, page past the end, state chip with no line), data with a per-line statement drill-down, validation, forbidden, session expired, stale-tab session and retryable error with correlation id.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Expected and carrier legs (merged #753) | Read API, contract, AC-01…06. About 450 production lines. |
| A2 — Bank leg and totals (this branch) | Bank-received amount from confirmed FEAT-BNK-03 allocations (D15–D17), period filter (D18), totals per state (D19), additive `bank_legs` and `summary` with `CodLedgerEntry` unchanged (D20). AC-10…14. |
| B2 — Bank column and totals on the screen | Bank-received column, batch drill-down, D18 delivery period picker, and period totals summary on `/reconciliation/cod-ledger`. AC-15. |
| B — Screen (merged #870) | Ledger view with carrier and page-local state filters and per-line statement drill-down. AC-07…09. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — B: interaction specs, screen, causal RED per key behaviour.
- [x] T06 — A2: record D15–D20 and AC-10…14; unit rows RED then GREEN; HTTP + PostgreSQL rows written for the isolated gate.
- [x] T07 — B2: bank-received column, batch drill-down, period picker, and period summary on `/reconciliation/cod-ledger` with unit (`cod-ledger-b2-bank-summary.test.ts`) and Playwright + axe (`cod-ledger-b2.interactions.spec.ts`).

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/cod-ledger/cod-ledger.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-COD-01-01 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with the MULTIPLE_STATEMENTS check removed: the two-statement case is reported as MATCHED. GREEN: pass. |
| AC-COD-01-05 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with UUID-code shadowing removed: the other row's id appears among granted references. GREEN: pass. |
| AC-COD-01-01 (D5, review round 1) | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with `cod-ledger-view.ts` at dcdd5212: expected 100 000 with two statements of 100 000 each gave `carrier_reported_cod_vnd` 200000 (expected null) and no `statement_reports`. GREEN: pass. |
| AC-COD-01-04 (aliases, review round 1) | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with `cod-ledger-input.ts` at dcdd5212: `carrier_code=VTP` threw 400 VALIDATION_ERROR on `carrier_code`. GREEN: VTP gives VIETTEL_POST, JT_EXPRESS gives JT; `vtp`, `constructor`, `__proto__` stay 400. |
| AC-COD-01-04, 06 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | GREEN: pass. |
| AC-COD-01-07, 08 | `apps/web/e2e/cod-ledger.interactions.spec.ts` | GREEN: 4 passed (axe clean with a statement drill-down open). |
| AC-COD-01-09 | `apps/web/e2e/cod-ledger-errors.interactions.spec.ts` | RED with the D5 consistency check removed from `isLedgerEntry`: the 503/off-contract test fails (the contradictory MATCHED line is rendered). RED with the stored-token comparison removed (every 401 logs out): the stale-tab test fails. GREEN: 7 passed; both specs 22/22 with `--repeat-each=2`. |
| AC-COD-01-09 (D14, review round 1) | `apps/web/e2e/cod-ledger-errors.interactions.spec.ts`, harness now mounting the page inside the real `AppShell` | RED with page, hook and list at 8156eddb: "401 for the current session" fails (signed-out panel without `corr-401`: AppShell remounted the page) and "a 401 signs out at its status line with the header id" fails (no `corr-401-header`). GREEN: 12 passed across both cod-ledger specs. |
| AC-COD-01-09 (D14, review round 2) | `apps/web/src/tests/cod-ledger-session-decode.test.ts`, `apps/web/e2e/cod-ledger-errors.interactions.spec.ts` | RED at a81802e5 (store with no auth-layer subscription): the Codex repro (401 for A, then only AuthProvider announcements B and null, the ledger page unmounted) keeps A's record with `corr-a`. GREEN: 6 passed in the unit file (repro, same-token re-sign-in starts a new generation); interaction spec "a sign-in elsewhere discards the 401 code before Back to the ledger" (sign in as B and out on another screen through the real AuthProvider, then back to the ledger: signed-out panel without `corr-401`), 9 passed in the errors spec. |
| AC-COD-01-09 (D14, review round 3) | `apps/web/src/tests/cod-ledger-session-decode.test.ts` | RED at d041d76c (token-only checks): the Codex repro (401 headers, logout, same-token sign-in, release the old body) recreated the record and called `logout()` a second time. GREEN: 8 passed in the unit file (repro: no record, no logout, the new sign-in's own 401 still signs out once; the first request after a sign-in captures the new generation before AuthProvider's effect); both cod-ledger interaction specs 13 passed. |
| AC-COD-01-09 (D13, D14, review round 1) | `apps/web/src/tests/cod-ledger-session-decode.test.ts` | RED with the distinct/ordered `statement_id` check removed: the Codex repro (MULTIPLE_STATEMENTS, `statement_count` 2, two reports of one statement, null amounts) decodes. GREEN: 4 passed (session-end store: header id then body id, an older session's late body dropped, stale tab keeps the newer login; MULTIPLE_STATEMENTS needs distinct, ordered statements). |
| AC-COD-01-07, 08 | `apps/web/e2e/cod-ledger.interactions.spec.ts` | Residual flake fixed after merge (#870): "carrier filter queries the API from page 1; paging moves through full pages" changed the carrier right after "Trang 2" appeared, but that label shows as soon as page 2 is requested. The carrier change then aborts the in-flight page-2 request (D14: every filter aborts the previous request), which Chromium may report as `net::ERR_ABORTED` on `cod-ledger?page=2&page_size=50` and the harness counts as a failed request (random a11y gate failures on unrelated PRs). The test now waits for page 2's row, which renders only after its body is read, before changing the carrier; it asserts the same values and the harness is unchanged. Verified by CI's a11y gate (Playwright does not run locally). |
| AC-COD-01-09 | `apps/web/e2e/cod-ledger-errors.interactions.spec.ts` | Same flake class, found by a scan after #870: "a sign-in elsewhere discards the 401 code before Back to the ledger" signed out right after B's token was stored, while AppShell's `/me` and `/roles` reads for B could still be in flight; signing out aborts them (`AppShell.tsx` effect cleanup), which the harness counts as a failed request. The test now waits for B's shell navigation link, which renders only after both bodies are read, before signing out. Harness unchanged. |
| AC-COD-01-10, 11 | `apps/api/src/cod-ledger/cod-ledger-a2.unit.spec.ts` | RED with the RESTRICTED check removed: the out-of-grant line shows its batch. RED with the MULTIPLE_BATCHES check removed: two batches give one batch's status and amount. GREEN: pass. |
| AC-COD-01-12, 13 | `apps/api/src/cod-ledger/cod-ledger-a2.unit.spec.ts` | RED with MULTIPLE_STATEMENTS amounts summed into the reported total: the summary test fails. GREEN: 5 passed (with A1's unit file, 11 passed). |
| AC-COD-01-14 | `apps/web/src/tests/cod-ledger-session-decode.test.ts` | GREEN: 10 passed; the A2 answer decodes its lines unchanged. |
| AC-COD-01-10…13 | `apps/api/src/cod-ledger/cod-ledger-bank.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/611-cod-ledger-a2.txt` in the isolated gate. |
| AC-COD-01-01…06 | `apps/api/src/cod-ledger/cod-ledger.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/610-cod-ledger.txt` in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-COD-01 --file docs/product-spec/work-items/FEAT-COD-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/cod-ledger/cod-ledger.unit.spec.ts src/cod-ledger/cod-ledger.supertest.spec.ts
pnpm ai:check
git diff --check
# Slice B
pnpm --filter @shipde/web typecheck
pnpm --filter @shipde/web lint
pnpm lint:style-money
pnpm --filter @shipde/web test:interactions --workers=1
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- Codex review round 1 at `8156eddb`: CHANGES_REQUIRED. P1 401 correlation id lost when AppShell remounts the page after `logout()` (and the body read aborted, header id never shown): fixed with the token-bound module-memory session-end store, status-line report with the header id, unaborted 401 body, harness through the real AppShell. P1 MULTIPLE_STATEMENTS accepted with repeated `statement_id`: decoder now requires distinct statements in strictly ascending id order.
- Codex review round 2 at `a81802e5`: CHANGES_REQUIRED. P1 a new sign-in on another screen left A's 401 code visible on Back to the ledger (the store was cleared only when the ledger page saw a new token): fixed at the source, `AuthProvider` announces every token change through `auth-events.ts`, the store subscribes at module load, each sign-in starts a new generation and discards the record, and a record is shown only in its own generation.
- Codex review round 3 at `d041d76c`: CHANGES_REQUIRED. P1 a delayed 401 body from before a same-token re-sign-in passed the token check, wrote a record in the new generation and called `logout()` again: fixed with generation-checked writes, each request captures its `LedgerSession` (token and generation) at start, every hook callback and every store report is dropped unless that is the current sign-in, and `logout()` runs only for the current generation.
- Codex review round 4: pending.

### Phase 2 responsive keyboard receipt (2026-12-07)

Scope and acceptance follow AC-COD-01-07. Give the table wrapper a Vietnamese accessible name, visible keyboard focus and a positioned containing block for the existing visually hidden labels. The existing API requests, permissions and data stay in place.

- RED at `c6faca6cc5a8dc9840c0b9547ab8c654dddbd1ff` with synthetic Chromium fixtures. At 390px, the document reaches 620px while the table wrapper has its own scroll range. Setting only the existing wrapper's position to relative restores document width to 390px before and after expanding the row.
- GREEN on a compiled Next build with this UI patch. Tab from the final state filter focuses the ledger region. ArrowRight scrolls within it. Enter expands and closes the selected row. The matched versus received notice and separate amounts for multiple statements remain visible. At 1440 × 900 and 390 × 844, document overflow, WCAG 2.1 A/AA Axe violations and console/page errors were zero.
- UI audit, scoped oxlint, Biome and web TypeScript passed. Focused serial Playwright passed 4 of 7 combined interaction cases and `bun test apps/web/src/tests/cod-ledger-session-decode.test.ts apps/web/src/tests/cod-ledger-b2-bank-summary.test.ts` (12 of the 14 combined cases) passed. Two production route cases for this Work Item passed with one Chromium worker and loopback responses.
- Inspected `cod-ledger-detail-{1440,390}.png` under `shipde-ops/shots/20261207-phase2-reconciliation-fixed`. Exact reproduction and the local build and browser logs are indexed in `shipde-ops/PHASE-2-ROUTE-EVIDENCE-20261207.md`. Hosted CI and exact-head review are separate.

## Residual limitations

The bank leg is in the API since A2 but not on the screen yet (B2), so on screen MATCHED means "carrier report agrees", not "cash received" (DEC-009). The HTTP + PostgreSQL suite was not executed locally. A shipment whose stored branch or warehouse reference resolves to no shop row is visible only to tenant-wide readers and to readers holding the wildcard grant for that dimension, as for orders.

## Ledger filter URL verification

The 08/12 UI cross-check found that the carrier and delivery period on `/reconciliation/cod-ledger` were lost on reload, Back and Forward. Both filters were already sent to `GET /api/v1/cod-ledger` (`carrier_code`, `from`, `to`; server-side); the state chips still narrow only the loaded page (D2) and stay out of the address. The carrier and period are now read from the address (unknown carriers and half or invalid periods open unfiltered), an answered change is pushed to history keyed by its filters (so an answer after "Thử lại" also counts) with unrelated parameters kept, Back/Forward and dashboard links restore them with page 1, typed dates stay a draft until "Lọc kỳ giao", and "Xóa bộ lọc" shows while a filter is set. `apps/web/e2e/cod-ledger-url.interactions.spec.ts` covers these in CI Chromium through the dashboard bundle's address-aware mount (the shared ledger harness is unchanged). Web typecheck, ledger unit tests (12 pass) and targeted lint/format passed locally.

CI follow-up (09/12): Next reports the screen's own `pushState` through its search params a little later. When "Xoá bộ lọc" was clicked on an empty carrier answer before that late report arrived, the report was read as a new address and put the carrier back, so the whole ledger never reloaded. The hook now remembers the addresses it pushed and ignores their late reports. Links and Back/Forward still restore filters. The failing `cod-ledger.interactions.spec.ts` case failed locally on the old head and passed after the fix (19 cod-ledger cases, `--repeat-each 5`: 45/45 pass).

- **Ledger redesign follow-up (2026-12-10).** Use the shared page header, filter, summary tiles and result states. Keep carrier, delivery-period and state filter behavior unchanged.
- On wide screens keep the ledger table; at 390 px use stacked rows with labeled amounts. Show statement references and support codes under “Chi tiết kỹ thuật”, without combining statement amounts.
- Chromium coverage checks the responsive table, keyboard detail access, disclosure, filters and session recovery. Scope is the ledger list only; the dedicated drill-down and finding screens are unchanged.
- PR #1519 CI follow-up (2026-12-10). Additional allowed path: `apps/web/e2e/exception-workbox-redesign.interactions.spec.ts` for AC-EXC-02-19. Delaying the unfiltered `ALL` reply reproduced the failed request when Back superseded it. The test now verifies the rendered rows after each tab or carrier change, including the second carrier appearing after clear and disappearing after Back restores GHN. The same delayed reply passed with these assertions.

### 2026-12-10 · Go-live: RLS cho nguồn tài chính (slice 1)

- Các bảng ngân hàng, phân bổ, kỳ/lô đối soát, kết quả ghép vận đơn, phí sử dụng và dòng sao kê COD trong migration `20261210174000_money_tenant_rls` từ chối đọc/ghi khi chế độ enforce được bật và khi thiếu phạm vi shop. Dòng sao kê cũ lấy phạm vi từ bản ghi sao kê cha. API gắn `app.current_merchant_id` chỉ trong giao dịch của yêu cầu có token hợp lệ; các kiểm tra SessionGuard, RBAC và điều kiện merchant hiện hữu vẫn bắt buộc.
- **2026-12-11 · Rollout an toàn:** migration chỉ tạo policy, chưa bật RLS cho các bảng tiền. Mặc định `off` giữ nguyên một kết nối và kiểm tra sẵn sàng cũ. DBA chuyển sang `audit` để quan sát các trường hợp sẽ bị từ chối, rồi `enforce` khi đã kiểm chứng. Xem [các bước chuyển đổi và quay lui](../docs/09-delivery/OPERATIONS-RUNBOOK.md#money-table-row-security-rollout-self-hosted-postgresql). Suite CI kiểm tra ba chế độ, hai tenant và quyền operator.
- Slice 2: `orders` (pilot cũ), `shipments` (dữ liệu vận hành/COD dự kiến, vẫn lọc merchant ở ứng dụng), `shipment_events`, `carrier_accounts`, `bank_reference_matches`, `bank_reference_unlinks`, `bank_match_suggestion_rejections`, `billing_adjustments`, `finding_case_recoveries`, `settlement_policy_versions`, `settlement_threshold_versions`, `settlement_opening_carries`, `settlement_cutoff_invalidations`, `missing_statement_evaluations`, khiếu nại và tệp đính kèm. Cần tách recipient link, webhook, tracking và các job vận hành theo tenant trước khi đóng policy của shipments.

### Money-audit follow-up, Slice A (2026-12-10)
- The COD ledger and the shipment evidence drill-down consume the same tenant- and account-bound promotion/match lineage. The response keeps its existing keys; for current evidence the statement ID is the import UUID and the row ID is the original import-line UUID. The linked settlement period gives the evidence window; carrier-reported COD is not proof of bank receipt.
- Keep only the active promoted batch revision; staging is reversible and is not billing. Regression: `apps/api/src/waybill-matching/statement-match.supertest.spec.ts` uploads, matches, promotes, reads the ledger and its evidence, then supersedes and replays without creating a charge.
- Test follow-up (2026-12-10): the legacy drill-down fixture returns no promoted evidence, and the CSV fixture deletes settlement batches before removing the test shops.
### Money-audit follow-up, Slice B (2026-12-11)

- `GET …/settlement-batches/{batchId}/conclusion` reports current eligibility. Body-free `POST …/settlement-batches/{batchId}/conclusions/{importId}` requires the existing audit permission and live shop/account/scope grants, returns 201 for the new exact-revision receipt or 200 for its replay, and refuses a stale or incomplete revision without writing.
- The reference lock precedes the period lock. Qualifying primary exact-match import-line and shipment pointers are frozen with the receipt; usage metering timestamps use the database clock after the locks and the existing durable shop/account/waybill key. Later corrections never rewrite the charge; use the existing adjustment path.
- Usage reads both evidence sources; opt into the discriminator and original line UUID with `evidence_source=1`. Add the confirmed batch-detail action, migration, and CSV regression for before/after, replays and supersession. Renewal and charging flags remain unchanged.
