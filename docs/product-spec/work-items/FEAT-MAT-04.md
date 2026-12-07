# FEAT-MAT-04 — Give each waybill exactly one processing status

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-04` |
| Feature ID | `FEAT-MAT-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 97, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-MAT-01` Slice A1 (branch `feat/feat-mat-01-a1-primary-exact-match`, head `841a5faf`, PASSed, not merged): reuses its normalizer, query validation, exact rule, snapshot and body guard. Uses the merged carrier statement imports (`FEAT-IMP-04`), sessions, RBAC, carrier-account and order read scope rules. Slice A1 merged (#887). Slice A2 uses the merged statement match results (`FEAT-MAT-01` A2, `FEAT-MAT-02` A2), manual line links (`FEAT-MAT-03` A1) and the manual queue reader, paging and guard (`FEAT-MAT-03` A2). Slice A2 merged (#1011). Slice B1 is a screen over the merged A2 list only: no API, table or migration change; it reuses the web sign-in, state panels, failure kinds and statement-route conventions of the merged `FEAT-MAT-01` B and `FEAT-AUD-06` B screens. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2 and Slice B1, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong status sends a parcel's charge or COD down the wrong audit path (for example a carrier-only line treated as matched). A1 is read-only: no write, no carrier call. |
| Allowed paths | `apps/api/src/waybill-matching/**`, `apps/api/src/body-parsers.ts` (comment only), `apps/api/test-manifest/1050-waybill-processing-status.txt`, A2: `apps/api/src/manual-matching/manual-queue-guard.ts` (route list and refusal message generalized, queue behavior unchanged), `apps/api/src/manual-matching/manual-queue.service.ts` (the order-scope check extracted as `readableShipments`, unchanged), `apps/api/test-manifest/1325-statement-processing-statuses.txt`, B1: `apps/web/src/features/processing-status/**`, `apps/web/src/app/reconciliation/imports/[id]/processing-statuses/page.tsx`, `apps/web/src/tests/processing-status-*.test.ts(x)`, `apps/web/e2e/processing-status.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mat-04-b1` |
| Implementation checkout | B1: `.worktrees/mat04next` from `origin/main` `8bf873a94`. A2 (merged #1011): `.worktrees/mat04a2` from `origin/main` `de3507eb2`. A1 (branch `feat/feat-mat-04-a1`, merged #887): `.worktrees/mat04`. |
| Pull Request | A1: #887 (merged). A2: #1011 (merged). B1: pending, proposed title `[FEAT-MAT-04] Slice B1: Finance sees one processing status per waybill of a carrier statement on screen`. |

## Business outcome

Finance staff reconciling a carrier account need to know, per waybill, whether Ship Dễ and the carrier both know it (MATCHED), only Ship Dễ has it (SOURCE_ONLY), only the carrier billed it (CARRIER_ONLY), it cannot be tied to one parcel (AMBIGUOUS) or the carrier's line is unusable (DATA_INCOMPLETE). Each waybill gets exactly one of these. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [State machines, Processing status](../docs/02-business/STATE-MACHINES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MAT-04 Processing status: matched/source-only/carrier-only/ambiguous/data-incomplete. |
| [State machines, Processing status](../docs/02-business/STATE-MACHINES.md) | Exactly one of MATCHED, SOURCE_ONLY, CARRIER_ONLY, AMBIGUOUS, DATA_INCOMPLETE per waybill snapshot; findings are separate. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-03: one waybill has exactly one processing status and zero-to-many findings. |
| [Error codes](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | DATA_INCOMPLETE: evidence missing for a rule; next action is to add data. |
| [Acceptance and E2E](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Matched, source-only, carrier-only, ambiguous and incomplete records each have exactly one processing status. |
| [FEAT-MAT-01](FEAT-MAT-01.md) | Primary exact rule (carrier account + normalized waybill v1). |
| [FEAT-IMP-04](FEAT-IMP-04.md) | Staged carrier statement imports: STAGED or BLOCKED, lines with a normalized waybill. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit" maps to `reconciliation:run_review_audit`. |

## Preconditions and dependencies

`shipments`, `carrier_accounts`, `carrier_statement_imports` and `carrier_statement_import_lines` exist on main. The FEAT-MAT-01 A1 module is on the base branch. No table and no migration are added.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the status rule as a read.** `GET /api/v1/waybill-processing-statuses?carrier_account_id=…&waybill=…` answers one waybill of one carrier account. Listing and persisting a status per waybill snapshot (with audit runs) is A2.
2. **D2 — The two sides.** Source side: the FEAT-MAT-01 primary exact rule over the account's shipments (MATCHED, NO_MATCH, AMBIGUOUS). Carrier side: lines of the account's FEAT-IMP-04 statement imports carrying the normalized waybill, counted by import status (`staged`, `blocked`). FEAT-IMP-04 stores line waybills already normalized with the same v1 rule, so the comparison is plain equality.
3. **D3 — One status, first rule that applies.** AMBIGUOUS when the exact rule is ambiguous (never pick one); with a line of a STAGED import, MATCHED when one shipment matches, else CARRIER_ONLY; with lines of BLOCKED imports only, DATA_INCOMPLETE (the carrier evidence cannot be used until a corrected statement is staged); one shipment and no line, SOURCE_ONLY; neither side knows the waybill, 404. A STAGED line wins over BLOCKED ones because the corrected statement is the usable evidence. A missing charged weight (a WARNING with code DATA_INCOMPLETE on the line) only makes weight checks incomplete (BR-AUD-02) and does not change the processing status.
4. **D4 — Snapshot, permission and scope.** Exactly FEAT-MAT-01 D5/D6: `reconciliation:run_review_audit`, shop session required before parameters are read, live session, user and grants re-read with ordinary reads in one RepeatableRead snapshot, carrier-account read rule, and the order read rule on a matched shipment. The statement lines are read in the same snapshot, filtered by the session shop on both tables and by the account. FEAT-MAT-01's snapshot step is extracted into `exactMatchInSnapshot` and reused unchanged.
5. **D5 — Same 404 for anything not visible.** A foreign, missing or out-of-scope account, a matched shipment outside the caller's branch/warehouse scope, and a waybill neither side knows give the same 404 `RESOURCE_NOT_FOUND`.
6. **D6 — Errors, caching and body.** Same as FEAT-MAT-01 D3/D7: the shared query validation (400 naming fields only), the `/orders` catch-all filter, `res.end` with `Cache-Control: private, no-store` and no ETag, and a route-scoped GET-body check. On this route the pre-routing guard only drains the body unread, marks the request and drops its body headers (so no later parser answers 400/413/415); the controller raises the same 400 `VALIDATION_ERROR` with `body NOT_ALLOWED` after the session, permission and shop checks, so 401/403 always come first (AC-MAT-04-05). The FEAT-MAT-01 match route keeps its immediate answer unchanged.

### Slice A2 decisions (2026-12-04)

7. **D7 — A2 unit: the statement snapshot.** `GET /api/v1/carrier-statements/imports/{import_id}/waybill-processing-statuses` lists one status per distinct normalized waybill of one carrier statement import, derived only from what is stored for that statement: its immutable match results (`waybill_match_results`, one per line, written once by `FEAT-MAT-01` A2 and `FEAT-MAT-02` A2) and its active manual links (`carrier_statement_line_matches` with status `LINKED`, `FEAT-MAT-03`). Those rows are the persisted per-statement snapshot; the status is a pure function of them, so A2 adds no table and no migration (storing the status again could only drift from its evidence). Persisting a status per audit run waits for period runs: the `FEAT-AUD-08` A1 runs on main audit one shipment and carry no statement.
8. **D8 — One status per waybill of the statement, same order as D3.** A BLOCKED import: every waybill on its lines is DATA_INCOMPLETE (lines without a waybill are not listed). A STAGED import: a line's shipment is its active manual link, else its automatic result's shipment when MATCHED (an active link overrides the automatic result, as the `FEAT-MAT-03` queue does). Then: a line still AMBIGUOUS without a link, or lines naming more than one shipment, → AMBIGUOUS (never pick one); exactly one shipment → MATCHED; none → CARRIER_ONLY. SOURCE_ONLY never appears in a statement list: it needs the period's shipments (A3). A waybill billed on several lines is one item with its `line_count`; the repetition stays a finding (`FEAT-AUD-05`).
9. **D9 — Not matched yet.** A STAGED import with no stored match result is 409 `WAYBILL_MATCH_NOT_RUN` (run the statement match first); nothing is computed live.
10. **D10 — Snapshot, permission and scope.** Exactly the `FEAT-MAT-03` A2 read: one RepeatableRead snapshot with ordinary reads; `reconciliation:run_review_audit` re-read with the session, user and role bound to the shop (403 before the query string is read); the import under the carrier account rule (malformed, unknown, foreign and out-of-scope ids are the same 404); every join bound to the line's shop. A MATCHED item names its shipment only when the caller may read it under the order read rule (`matched_shipment.in_scope`), as `FEAT-MAT-03` D12; other items name no shipment.
11. **D11 — Paging and transport.** Items in the order of each waybill's first row; `limit` 1–100 (default 50) and `cursor` read once each by the `FEAT-IMP-04` A2 strict reader (unknown or repeated keys 400 naming the field). The cursor is the `FEAT-MAT-03` cursor bound to `waybill-processing-statuses`, the shop and the import, carrying the last first-row number. The `FEAT-MAT-03` queue guard also covers this route: an undecodable import id is rewritten to the canonical 404, a body is drained unread and refused 400 `VALIDATION_ERROR` (`body NOT_ALLOWED`) after 401/403 and the path id. No-store, no ETag.

### Slice B1 decisions (2026-12-04)

12. **D12 — B1 unit: one statement's statuses on screen.** `/reconciliation/imports/{id}/processing-statuses` (SCR-IMPORT-01, next to the merged `waybill-matches`, `weight-findings` and `late-delivery` statement screens) reads `listStatementWaybillProcessingStatuses` and shows one row per waybill: the waybill, the status as a Vietnamese label with a one-line meaning, the first row number, the line count and, for MATCHED, whether the shipment is inside the caller's scope (its id is shown only when the server named it). The screen only reads; it never runs the match and computes no status. The status filter and the status column on the other reconciliation screens are B2 (see the slice plan).
13. **D13 — Strict decode.** Only a closed `StatementWaybillProcessingStatusResponse` for exactly the import requested counts: `normalization_version` 1, at most `limit` items, each item closed with a known status, `first_row_number` strictly increasing (also across pages), no waybill twice, `matched_shipment` set only on MATCHED with `in_scope` true exactly when an id is named; a BLOCKED import lists only DATA_INCOMPLETE and a STAGED import never does; a later page must carry the same import status and carrier account. Anything else is the `unknown` failure with its lookup code; nothing off-contract is rendered.
14. **D14 — Paging.** The first page loads on mount with `limit=50`; "Tải thêm" sends the `next_cursor` once and appends; a failed next page keeps the loaded rows and offers the same cursor again. No list is shown before an answer arrives; no setState runs synchronously in an effect (the request starts in the effect, state changes only in its callbacks).
15. **D15 — Failures, fixed text.** 409 `WAYBILL_MATCH_NOT_RUN` → `not_matched`: the statement has not been matched yet, with a link to the `waybill-matches` screen to run it; 403 → the forbidden panel; 404 → not found or outside the caller's account scope; 400, 5xx, no answer and off-contract → `unknown` with Thử lại. The server message is never shown; the lookup code is shown on every failure state except signed-out.
16. **D16 — Session.** The panel is keyed by the session token. A 401 signs out only when it answered the session still stored (the `FEAT-AUD-06` B rule); AppShell then remounts the page signed out and the sign-in panel is shown without a lookup code. A 401 for an older tab's token keeps the page and shows the fixed `expired` text with the lookup code.

## Author boundary and scope

In scope: `GET /api/v1/waybill-processing-statuses`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

A2 in scope: `GET /api/v1/carrier-statements/imports/{import_id}/waybill-processing-statuses`; OpenAPI and generated contract types; unit tests.

B1 in scope: the `/reconciliation/imports/{id}/processing-statuses` screen over the merged A2 list (D12–D16); web unit tests. No API, contract, table or migration change.

Out of scope: listing statuses per audit period with SOURCE_ONLY over the period's shipments and persisting them per audit run (A3, needs period runs from `FEAT-AUD-08`), secondary match by source order id (FEAT-MAT-02), manual queue (FEAT-MAT-03), findings (FEAT-AUD-*); in B1: the status filter (needs a server-side `status` parameter on the A2 list) and the status column on the other reconciliation screens (B2).

## Business rules and edge cases

- The tenant comes only from the session; statement lines and shipments of another account or shop never count.
- Two shipments of the account normalizing to the waybill are AMBIGUOUS even when the carrier billed it.
- A waybill billed twice in staged statements stays one status; the repetition is a duplicate-deduction finding (FEAT-AUD-05), not a status.

## API, event and data impact

New operation `getWaybillProcessingStatus` with schemas `WaybillProcessingStatus` and `WaybillProcessingStatusResponse`; generated types exported from `@shipde/contracts`. `matchWaybill` is unchanged in behavior. No table, migration or event.

A2: new operation `listStatementWaybillProcessingStatuses` with schemas `StatementWaybillProcessingStatus`, `StatementWaybillProcessingStatusPage` and `StatementWaybillProcessingStatusResponse`, exported from `@shipde/contracts`. No table, migration or event; the manual queue read is unchanged in behavior.

## WHERE (key files)

- `apps/api/src/waybill-matching/waybill-status.ts:22` — status decision (D3).
- `apps/api/src/waybill-matching/waybill-status.service.ts:23` — snapshot and statement evidence read (D2, D4).
- `apps/api/src/waybill-matching/waybill-match.service.ts:54` — shared exact-match snapshot (D4).
- `apps/api/src/waybill-matching/waybill-status.controller.ts:21` — route, guards, permission, no-ETag response (D6).
- `apps/api/src/waybill-matching/waybill-match-body-guard.ts:7` — status-route body mark, drained unread (D6).
- `apps/api/src/waybill-matching/waybill-status.controller.ts:40` — body refusal raised after the shop check (D6).
- `apps/api/src/waybill-matching/statement-status.ts:27` — A2 per-waybill rule over a statement snapshot (D8).
- `apps/api/src/waybill-matching/statement-status.service.ts:32` — A2 grouping query over match results and active links (D8, D10).
- `apps/api/src/waybill-matching/statement-status.service.ts:115` — A2 not-matched-yet refusal (D9).
- `apps/api/src/waybill-matching/statement-status.controller.ts:27` — A2 route, shop check, path id, body refusal (D11).
- `apps/api/src/manual-matching/manual-queue-guard.ts:10` — the queue guard's route list now includes the A2 list (D11).
- `apps/api/src/manual-matching/manual-queue.service.ts:41` — shared order-scope check of named shipments (D10).
- `apps/web/src/features/processing-status/api.ts` — B1 strict decode, request and failure kinds (D13, D15).
- `apps/web/src/features/processing-status/useStatusList.ts` — B1 paging (D14).
- `apps/web/src/features/processing-status/ProcessingStatusPanel.tsx` — B1 states and rows (D12, D15).
- `apps/web/src/features/processing-status/ProcessingStatusPage.tsx` — B1 session handling (D16).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-04-01 | A1. Waybills that are matched, only on a shipment, only on a staged line, on two shipments, only on a blocked line. | 200 with MATCHED, SOURCE_ONLY, CARRIER_ONLY, AMBIGUOUS, DATA_INCOMPLETE respectively; shipment only when one matched; line counts; no-store, no ETag, meta.correlation_id. | unit + integration, HTTP + PostgreSQL |
| AC-MAT-04-02 | A1. Ambiguous source with carrier lines; staged and blocked lines together. | AMBIGUOUS; the staged line decides (MATCHED or CARRIER_ONLY). | unit |
| AC-MAT-04-03 | A1. The same waybill on lines of another account of the shop and of another shop. | Those lines are not counted; another shop's account is 404; the other shop reads its own. | unit + integration |
| AC-MAT-04-04 | A1. A waybill neither side knows; a matched shipment outside the caller's warehouse grant. | 404 RESOURCE_NOT_FOUND; the owner reads the in-scope status. | unit + integration |
| AC-MAT-04-05 | A1. Bad or unknown parameters; a body on the GET; no session; no permission; a revoked session. | 400 VALIDATION_ERROR echoing nothing, body NOT_ALLOWED; 401 UNAUTHENTICATED; 403 FORBIDDEN before validation; 401 SESSION_INVALID with next_action LOGIN. | unit + integration |
| AC-MAT-04-06 | A2. A STAGED statement with lines MATCHED by the primary and by the secondary rule, NO_MATCH, AMBIGUOUS, and one waybill on two lines. | One item per waybill in first-row order: MATCHED, MATCHED, CARRIER_ONLY, AMBIGUOUS; the repeated waybill is one item with line_count 2; no SOURCE_ONLY. | unit |
| AC-MAT-04-07 | A2. Active manual links on a NO_MATCH and on an AMBIGUOUS line; two lines of one waybill naming different shipments; a BLOCKED statement. | MATCHED, MATCHED, AMBIGUOUS; every waybill of the BLOCKED statement DATA_INCOMPLETE. | unit |
| AC-MAT-04-08 | A2. A STAGED statement not matched yet; an unknown, malformed or out-of-scope import; a role without the permission; a bad limit, an unknown key or a foreign cursor; a body. | 409 WAYBILL_MATCH_NOT_RUN; the same 404; 403 before the query is read; 400 VALIDATION_ERROR naming the field; the queue guard covers the route and the body is refused 400 after 401/403. | unit |
| AC-MAT-04-09 | A2. A MATCHED waybill whose shipment is outside the caller's order read scope; paging. | The item keeps MATCHED with `matched_shipment` id null and in_scope false; the page query binds the shop and the import; next_cursor continues after the last first row. | unit |
| AC-MAT-04-10 | B1. A STAGED statement page with MATCHED (in and out of scope), CARRIER_ONLY and AMBIGUOUS waybills; a BLOCKED statement page. | One row per waybill with its Vietnamese status label and meaning, first row, line count; the out-of-scope shipment shows no id; the BLOCKED page explains that every waybill is DATA_INCOMPLETE; an empty page says so. | unit (web) |
| AC-MAT-04-11 | B1. An off-contract answer: another import, a DATA_INCOMPLETE item on a STAGED page, a shipment on a non-MATCHED item, an id with in_scope false, rows out of order, a repeated waybill, extra keys. | Rejected as `unknown`; nothing rendered from it. | unit (web) |
| AC-MAT-04-12 | B1. A next page: same import status and account with rows after the last loaded row; a page going back or switching status. | Appended once; the bad page is `unknown` and the loaded rows stay. The request carries `limit=50` and the cursor, no body. | unit (web) |
| AC-MAT-04-13 | B1. 409 WAYBILL_MATCH_NOT_RUN, 403, 404, 401, 5xx, no answer. | Not matched yet with a link to run the match; forbidden; not found; signed out only when the stored session got the 401, else the fixed expired text; unknown with retry; fixed text and the lookup code, never the server message. | unit (web) |
| AC-MAT-04-14 | B2a. Select a processing status, then load another page or change the selection. | The server filters grouped waybills before pagination, the cursor is bound to the filter, and changing status restarts at page one with the filter still focused. An empty selection result has its own message. | API unit, database query, Chromium interactions and screenshots |

## UI states

No UI in A1 or A2. B1 (SCR-IMPORT-01, `/reconciliation/imports/{id}/processing-statuses`): loading; list (one row per waybill, MATCHED shipment in or out of scope); empty; BLOCKED notice; not matched yet with a link to `waybill-matches`; forbidden; not found; unknown with retry; signed out; stale-tab expired; next page loading and failed.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Status rule as a read (this branch) | Decision, evidence read, contract, AC-01…05. About 150 production lines. |
| A2 — Per-statement statuses (this branch) | One status per waybill of a carrier statement from its stored match snapshot and manual links (D7–D11), AC-06…09. |
| A3 — Period statuses | List per audit period with SOURCE_ONLY over the period's shipments; persist per audit run once period runs exist (`FEAT-AUD-08`). |
| B1 — Statement status screen (this branch) | One status per waybill of a carrier statement on screen, paged, with every failure state (D12–D16), AC-10…13. |
| B2a — Statement status filter | A `status` filter on the A2 list (API + screen), AC-14. |
| B2b — Waybill matches status column | The status column on the `waybill-matches` screen once `FEAT-MAT-01` C lands. |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the route and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D7–D11 and the A2 matrix.
- [x] T06 — Write the A2 unit tests and observe RED.
- [x] T07 — Implement the A2 route and contract; unit rows GREEN.
- [x] T08 — Record D12–D16 and the B1 matrix.
- [x] T09 — Write the B1 web tests and observe RED.
- [x] T10 — Implement the B1 screen; web rows GREEN.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] No audit row and no log line carries a submitted value; errors echo nothing.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-status.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-04-02 | `apps/api/src/waybill-matching/waybill-status.unit.spec.ts` | RED with the AMBIGUOUS rule moved after the staged-line rule: an ambiguous waybill with a staged line returned CARRIER_ONLY. GREEN: pass. |
| AC-MAT-04-03 | `apps/api/src/waybill-matching/waybill-status.unit.spec.ts` | RED with the account filter removed from the evidence read: the query-shape assertion failed. GREEN: pass. |
| AC-MAT-04-05 | `apps/api/src/waybill-matching/waybill-status.unit.spec.ts` | Round 1 fix (body before 401/403). RED with the guard still answering the status route itself: the guard row got `[passed, answered, marked] = [false, true, false]` and the controller row reported "Missing expected rejection". GREEN: pass. |
| AC-MAT-04-01…05 | `apps/api/src/waybill-matching/waybill-status.unit.spec.ts` | GREEN: 6 of 6 pass; FEAT-MAT-01 unit spec still 6 of 6 after the extraction. |
| AC-MAT-04-07 | `apps/api/src/waybill-matching/statement-status.unit.spec.ts` | A2 RED with the one-shipment rule moved before the ambiguity rule: a linked line next to a still-ambiguous line of the same waybill returned MATCHED. GREEN: AMBIGUOUS. |
| AC-MAT-04-08 | same | A2 RED with the not-matched-yet check removed: a STAGED statement without stored results returned an empty page instead of 409 `WAYBILL_MATCH_NOT_RUN`. GREEN: 409. |
| AC-MAT-04-09 | same | A2 RED with the shipment id always returned: the out-of-scope shipment id appeared in the item. GREEN: id null, in_scope false. |
| AC-MAT-04-06…09 | `statement-status.unit.spec.ts`, plus `manual-queue.unit.spec.ts` and `manual-queue-http.unit.spec.ts` (shared guard and scope check) | GREEN: `bun test` from `apps/api`, 15 of 15 pass. Listed in `apps/api/test-manifest/1325-statement-processing-statuses.txt`. |
| AC-MAT-04-11 | `apps/web/src/tests/processing-status-decode.test.ts` | B1 RED with a STAGED page allowed to list DATA_INCOMPLETE: the row "DATA_INCOMPLETE on a STAGED page" decoded. GREEN: rejected. |
| AC-MAT-04-13 | `apps/web/src/tests/processing-status-screen.test.tsx` | B1 RED with the run-the-match link shown on 404 instead of 409: the not-matched state had no link. GREEN: link on 409 only. |
| AC-MAT-04-10…13 | `processing-status-decode.test.ts`, `processing-status-screen.test.tsx` | GREEN: `bun test` from `apps/web`, 9 of 9 pass; web `tsgo --noEmit`, `oxlint` and `biome lint --diagnostic-level=error .` clean. |
| AC-MAT-04-01, 03…05 | `apps/api/src/waybill-matching/waybill-status.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1050-waybill-processing-status.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MAT-04 --file docs/product-spec/work-items/FEAT-MAT-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-status.unit.spec.ts src/waybill-matching/waybill-status.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1: CHANGES_REQUIRED. P1: a GET body on the status read was answered 400 by the pre-routing guard before the 401/403 checks. Fix: the guard marks and drains the body on this route only; the controller raises the 400 after the session, permission and shop checks; supertest rows added for no session + body (401) and no permission + body (403).
- Review round 2: PASS at `80b697ba9` (cross-family). Two late FAIL verdicts (Codex cx and the Claude hunter) were taken on the round 1 head `7fefa201b` and repeat the round 1 P1 (body 400 before 401/403); already fixed by `80b697ba9`, no new finding. Round 3: merged origin/main (`396082735`; `WaybillMatchModule` now imports the shared `PrismaModule`), no code change for the findings.
- [ ] Record READY-to-merge time, repairs, gate time and cleanup in the PR receipt.

## Residual limitations

A1 answers one waybill at a time and stores nothing; "per waybill snapshot" is the live state of the account's shipments and statement imports at read time until A2 persists audit-run snapshots. A shipment with no statement line is SOURCE_ONLY regardless of whether its statement is due yet; the missing-statement classification is FEAT-MIS-01. The evidence read uses the existing `(merchant_id, waybill)` line index. The HTTP + PostgreSQL suite was not executed locally. Merges only after FEAT-MAT-01.

A2 lists statuses per statement only: SOURCE_ONLY (shipments of a period no statement billed) and per-audit-run persistence are A3. A2 is proved by unit tests over the query shape and a stand-in transaction; the grouping SQL has no HTTP + PostgreSQL test yet. Lines of a BLOCKED statement without a waybill are not listed.

B1 shows statuses one statement at a time and cannot filter them by status yet (B2); no screen links to it yet, it is opened by its address like the other statement screens. The web rows run render and decode functions; the browser interaction is not exercised by an e2e spec in B1.

### Slice B mobile readability follow-up

The processing status table retains its five desktop columns. At 390 px, each
row groups the waybill, status explanation, first row, row count, and Ship Dễ
shipment under readable labels. Screen readers retain the table headers and row
associations. This covers AC-MAT-04-10 through AC-MAT-04-13.

Five focused Bun tests and two serial Chromium interaction tests passed. In the
production build, Chromium exercised pagination with Enter and verified the
409 recovery link. The status list and 409 state were inspected at 1440 and 390
px. Axe reported zero violations and neither viewport had horizontal overflow.

### Slice B2a statement status filter

Finance can select MATCHED, CARRIER_ONLY, AMBIGUOUS or DATA_INCOMPLETE.
The statement read applies its existing waybill classification before the limit
and binds its pagination cursor to the selected status. Omitting the filter
keeps the existing list and accepts its existing unfiltered cursors. The reader
preserves merchant, statement and shipment visibility checks. The UI resets to
the first page when a user changes the selection and checks the status of each
row before rendering it.

AC-MAT-04-14 reproduced HTTP 400 before the API accepted the parameter.
PostgreSQL exercised the actual grouped queries with synthetic rows, including
pagination, manual links, ambiguous groups, and tenant and import boundaries.
The Chromium interaction suite and a production build exercised the filter.
At 1440 and 390 px, keyboard selection retained focus, updated the visible
rows, and showed zero Axe violations and no page overflow.
