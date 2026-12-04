# FEAT-MAT-01 — Match a carrier waybill to exactly one shipment of the same carrier account

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-01` |
| Feature ID | `FEAT-MAT-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 94, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`reconciliation:run_review_audit`), the carrier-account read rule (`FEAT-CAR-02`), the order read scope rule (`FEAT-SRC-01`), the non-locking in-snapshot actor reader (`FEAT-TRK-04`) and the foundation `shipments` and `carrier_accounts` tables. Slice A1 is merged (#851); Slice A2 is merged (#903). Slice B is merged (#943). Slice C1 adds one read over the stored A2 results and the per-line table on the Slice B screen. Slice A2 uses the merged staged statement imports and lines (`FEAT-IMP-04` A1/A2) and the matched-result precedent of `FEAT-AUD-04` (`weight_findings`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, Slice B and Slice C1, 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong match attaches one carrier's charge or COD to another parcel; a match across accounts or shops leaks or corrupts settlement data. A1 is read-only. A2 writes one immutable result row per statement line and one audit row; no carrier call. Slice B adds no API, table or contract change. Slice C1 adds one read operation; no table, migration or write. |
| Allowed paths | `apps/api/src/waybill-matching/**`, one import line in `apps/api/src/app.module.ts`, the body guard registrations in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/890-waybill-matching.txt`, A2: `apps/api/test-manifest/1740-statement-waybill-matching.txt`, `prisma/schema.prisma` (one model and back-relations), `prisma/migrations/20261205130000_feat_mat_01_waybill_match_results/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/features/waybill-matching/**`, `apps/web/src/app/reconciliation/imports/[id]/waybill-matches/page.tsx`, `apps/web/src/tests/waybill-matching-decode.test.ts`, `apps/web/e2e/waybill-matching*.ts`. Slice C1: `apps/api/src/waybill-matching/**`, `apps/api/src/body-parsers.ts` (comment only if needed), `apps/api/test-manifest/1741-statement-match-lines.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, `apps/web/src/features/waybill-matching/**`, `apps/web/src/tests/waybill-matching-lines.test.ts`, `apps/web/e2e/waybill-matching*.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mat-01-c` |
| Implementation checkout | A1 `.worktrees/mat01` from main `89fca20e`; A2 `.worktrees/mat01a2` from main `69a06880`; B `.worktrees/mat01b` from main `fd23f13d`; C1 `.worktrees/mat01c` from main `61b5d187`. |
| Pull Request | A1 #851 (merged from `feat/feat-mat-01-a1-primary-exact-match`). A2 #903 (merged from `feat/feat-mat-01-a2`). B #943 (merged from `feat/feat-mat-01-b`). C1 pending from `feat/feat-mat-01-c`, proposed title `[FEAT-MAT-01] Slice C1: see the stored waybill match result of every statement line on its screen`. |

## Business outcome

Finance staff reconciling a carrier statement need each carrier line tied to the right parcel. The primary rule is the strictest one: the same carrier account and the same waybill after normalization. Ship Dễ answers MATCHED with the one shipment, NO_MATCH, or AMBIGUOUS when two shipments of the account normalize to the same code, and never guesses. Later slices apply this rule to every staged statement line. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Glossary, Waybill](../docs/00-control/GLOSSARY.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MAT-01 Primary exact match: carrier account + normalized waybill. FEAT-MAT-02 (source order id), FEAT-MAT-03 (manual queue) and FEAT-MAT-04 (processing status) follow. |
| [Glossary](../docs/00-control/GLOSSARY.md) | A waybill is a carrier-issued code scoped by carrier account. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Shipment.normalized_waybill` is unique with the carrier account. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-03: one waybill has exactly one processing status; BR-BIL-01 uniqueness key tenant + carrier account + waybill. |
| [State machines, Processing status](../docs/02-business/STATE-MACHINES.md) | MATCHED, SOURCE_ONLY, CARRIER_ONLY, AMBIGUOUS, DATA_INCOMPLETE, owned by FEAT-MAT-04. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner and Finance full; maps to `reconciliation:run_review_audit` (OWNER, ACCOUNTANT, FINANCE). |
| [Vertical slice plan, Slice 8](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Exact matching/manual queue. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical error envelope with `meta.correlation_id`. |

## Preconditions and dependencies

`shipments` (with `carrier_account_id` and `tracking_code`) and `carrier_accounts` exist on main. FEAT-IMP-01 (raw statement files) is merged; FEAT-IMP-04 (staged statement lines with a normalized waybill) is in review on its own branch and is not touched or required. No table and no migration are added.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the rule as a read.** `GET /api/v1/waybill-matches?carrier_account_id=…&waybill=…` decides one waybill against the shipments of one carrier account. Running the rule over staged statement lines and storing results needs FEAT-IMP-04 and is Slice A2.
2. **D2 — Normalization version 1.** Drop surrounding whitespace (every character `String.prototype.trim` drops: tab, line feed, vertical tab, form feed, carriage return, space, no-break space, the Unicode space separators, line and paragraph separators, BOM), upper-case ASCII letters; nothing inside the code is removed or rewritten. A waybill is 1–64 characters of `A–Z a–z 0–9 . _ / -` starting with a letter or digit after trimming (the OpenAPI parameter therefore carries no `maxLength` on the submitted value), the same shape and rule FEAT-IMP-04 applies to statement waybills. The response states `normalization_version: 1`.
3. **D3 — Input.** Exactly one `carrier_account_id` (UUID) and one `waybill`. Missing, malformed, repeated (array) or unknown parameters give 400 `VALIDATION_ERROR` whose field errors name only the field and a code, never the submitted value. The pairs are read from the raw request target (`URLSearchParams` over `req.originalUrl`), not from Express's parsed `req.query`, whose parser stops at 1000 parameters and would silently drop a later unknown or repeated key.
4. **D4 — Decision.** Candidates are the shop's shipments of that account whose stored code, trimmed by the database of the same character set as D2 (`btrim(tracking_code, WAYBILL_TRIM_CHARS)`) and upper-cased under the C collation (ASCII letters only), equals the normalized waybill, so the read is a superset of v1 and never hides a twin; each candidate is re-checked with the same normalizer in code, so database case rules can never widen a match. One exact candidate is MATCHED; none is NO_MATCH; two or more is AMBIGUOUS with no shipment. At most 20 candidates are read; a 21st makes the answer AMBIGUOUS. No fuzzy, prefix, cross-account or cross-carrier fallback exists.
5. **D5 — Permission and session.** `reconciliation:run_review_audit` (no new permission). `SessionGuard` and `PermissionsGuard` run first, then a shop session is required before any parameter is read. The service re-reads session validity, user, role and permissions with ordinary reads (`readTrackingActor`) in one RepeatableRead snapshot (`inScopeSnapshot`, retried on serialization failure); a session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`. No `FOR UPDATE` on a read.
6. **D6 — Scope.** The account must pass the merged carrier-account read rule (`accountScope`: Owner unscoped; others need the account and its warehouse in their grants). Foreign, missing and out-of-scope accounts give the same 404 `RESOURCE_NOT_FOUND`. A MATCHED shipment must also pass the merged order read rule on its own branch and warehouse (`orderScopes`, `orderOrigin`, `orderInScope`), else the same 404. AMBIGUOUS and NO_MATCH name no shipment. No audit row is written for this read: it returns no Restricted data and has no write path.
7. **D7 — Errors and caching.** The merged `/orders` catch-all filter (`OrderErrorFilter`) rebuilds canonical payloads, maps other errors by status and logs only the error class. Responses are written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body (any transfer coding or a non-zero decimal Content-Length) is answered 400 by a route-scoped guard in `applyBodyParsers` before the global JSON parser, without reading it.

### Slice A2 decisions (2026-12-04)

8. **D8 — A2 runs the rule over a staged statement.** `POST /api/v1/carrier-statements/imports/{id}/waybill-matches` applies the A1 primary exact rule (normalizer v1, `decideExactMatch`, the same 20-candidate cap) to every line of one `STAGED` FEAT-IMP-04 import, against the shipments of the import's own carrier account in the session shop. A `BLOCKED` import is 409 `IMPORT_NOT_STAGED`. Foreign, missing, malformed and out-of-account-scope import ids are the same 404 `RESOURCE_NOT_FOUND`. Permission `reconciliation:run_review_audit`; the actor is re-read and locked in the transaction (`lockAndAuthorizeActor`), as the other statement checks do.
9. **D9 — One immutable result per line.** Table `waybill_match_results`, unique `(import_id, row_number)`, foreign keys to the import and to the line: the normalized waybill, `normalization_version` (1), `rule` (`PRIMARY_EXACT`), `status` (`MATCHED`, `NO_MATCH`, `AMBIGUOUS`), `reason` (`NO_CANDIDATE`, `AMBIGUOUS_CANDIDATES`; null when MATCHED) and the matched `shipment_id` snapshot (no foreign key, like `weight_findings`). CHECK constraints keep the vocabularies closed and tie `shipment_id` and `reason` to `status`. The `rule` and `reason` vocabularies already admit FEAT-MAT-02's `SECONDARY_EXACT` and `NO_SOURCE_ORDER_ID`, so FEAT-MAT-02 A2 needs no migration; A2 itself writes only `PRIMARY_EXACT` and, for a primary miss, `NO_CANDIDATE` (the primary rule found no shipment).
10. **D10 — Idempotent run.** The first run writes every result in one RepeatableRead transaction and answers 201; a later run reads the stored results and answers 200 without re-deciding (results are a snapshot of that run). A concurrent first run loses on the unique key and is retried, then 409 `CONFLICT` (retryable).
11. **D11 — Scope of matched shipments.** Every matched shipment (on a first run and on a re-read) must pass the merged order read rule on its branch and warehouse; one outside the caller's scope makes the whole run 403 `FORBIDDEN` with nothing written, as in FEAT-AUD-04. Unmatched lines name no shipment.
12. **D12 — Expression index.** `shipments_merchant_account_normalized_waybill_idx` on `(merchant_id, carrier_account_id, upper(btrim(tracking_code, <D2 set>) COLLATE "C"))`. The bulk read embeds the D2 set as the same constant SQL literal (generated from `WAYBILL_TRIM_CHARS`, unit-tested against the migration) so the planner can use the index; waybills are read in chunks of 1000 with at most 21 rows per normalized code (window cap), then re-checked in code.
13. **D13 — Response and audit.** The response carries the import id, carrier account, normalization version, line count, counts per status, and who ran it and when; no waybill, shipment or amount. One masked audit row `carrier_statement_import.waybills_matched` with counts only. No-store, no ETag. A body on the POST is refused with 400 `VALIDATION_ERROR` (`body`/`NOT_ALLOWED`) by a route-scoped guard before the global JSON parser, which also turns an undecodable import id into the canonical 404.

### Slice B decisions (2026-12-04)

14. **D14 — Route.** `/reconciliation/imports/{id}/waybill-matches` (under SCR-IMPORT-01, per statement import). No web screen lists carrier statement imports yet and listing carrier accounts needs the connect permission that accountants lack, so the screen is reached by this per-import address; a link from the statement imports screen comes with that screen. No navigation entry.
15. **D15 — Explicit run, safe resend.** Opening the screen sends nothing: the run is a write, so it starts only from the primary button "Khớp vận đơn". The button sends `matchCarrierStatementWaybills` with no body; while it waits the button is disabled and a status line is shown, so one click is one request. Because the command is idempotent (D10), every retry resends the same POST: a run that already happened answers 200 with the stored counts and is never decided twice.
16. **D16 — Strict success.** Only 201 (this request ran the match) and 200 (stored result) with a closed `StatementWaybillMatchResponse` are success: the import id must be the one sent, counts must be non-negative integers that add up to `line_count` ≥ 1, `matched_by` a UUID and `matched_at` a strict RFC 3339 time. Any other 2xx, a broken body, a 5xx, a 400 or no answer is "outcome unknown": nothing partial is shown, the screen says the match may have run and offers the safe resend.
17. **D17 — Outcomes.** 201 says the lines were just matched; 200 says the statement was already matched and shows when, with the stored counts, not re-run. Counts are shown per status (MATCHED, NO_MATCH, AMBIGUOUS) with the line count and normalization version. When any line is NO_MATCH or AMBIGUOUS a partial note says those lines need manual review (FEAT-MAT-03); when none matched it says so. The screen shows no waybill, shipment or amount (the API returns none).
18. **D18 — Failures.** Fixed Vietnamese text per answer, never the server message, always with the lookup code (body `meta.correlation_id`, else the `x-correlation-id` header): 403 is a dedicated forbidden state (no permission, or a matched shipment outside the caller's scope; nothing was stored); 404 not found or outside the caller's carrier accounts; 409 `IMPORT_NOT_STAGED` blocked statement; 409 `CONFLICT` another run in progress, with retry; 401 signs the tab out only when it answered the session still stored (a stale tab cannot end a newer sign-in) and shows the sign-in state.

### Slice C1 decisions (2026-12-04)

19. **D19 — C is split.** Slice C1 is the per-line result read and its table on the Slice B screen. The single-waybill lookup screen (Slice C2) needs a carrier-account picker readable by finance roles (listing carrier accounts needs the connect permission accountants lack), so it stays deferred to C2 with that picker.
20. **D20 — Read.** `GET /api/v1/carrier-statements/imports/{id}/waybill-matches` (`listCarrierStatementWaybillMatches`) returns the stored A2 results of one `STAGED` import in row order, one page at a time (`limit` 1–100, default 50; `cursor` the opaque `next_cursor` bound to the shop and the import, as the FEAT-IMP-04/FEAT-MAT-03 reads). Each item carries `row_number`, the normalized `waybill`, `rule`, `status`, `reason`, `shipment_id` and `shipment_in_scope`. An import not matched yet answers an empty page (`items: []`, `next_cursor: null`); nothing is decided or written by the read. No amount is returned.
21. **D21 — Access.** Permission `reconciliation:run_review_audit`; one RepeatableRead snapshot with ordinary reads re-reads the session, user and role (`readStatementActorPermissions`), then the query, then the import under the carrier-account rule. Foreign, missing, malformed, undecodable and out-of-account-scope ids are the same 404; a `BLOCKED` import is 409 `IMPORT_NOT_STAGED`; unknown, repeated or malformed parameters are 400 naming only the field. A matched shipment outside the caller's order read scope is listed with `shipment_id: null` and `shipment_in_scope: false` (the FEAT-MAT-03 queue rule), so the read never names a shipment the caller cannot read. A body on the GET is drained unread before the global JSON parser and answered 400 `body`/`NOT_ALLOWED` after 401/403. No-store, no ETag. No audit row: the read returns no Restricted data.
22. **D22 — Screen.** After a run or stored result is shown (Slice B), the button "Xem kết quả từng dòng" loads the first page and "Tải thêm dòng" the next; one click is one request. The table shows row, waybill, result, reason and the matched shipment (or "ngoài phạm vi của bạn"). Nothing is requested on open (D15 holds). The page is strictly decoded (closed items, rows strictly ascending and after the previous page, statuses, reasons and shipments consistent with D9); anything else is "outcome unknown" with retry and keeps the rows already shown.
23. **D23 — Line failures.** Fixed text with the lookup code for 403, 404, 409 and unknown; a 401 signs the tab out only when it answered the stored session (D18). Signing out remounts the panel per session (AppShell), so no lookup code is promised after a 401.

## Author boundary and scope

In scope: `GET /api/v1/waybill-matches`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Slice B in scope: the per-statement match screen over the merged A2 command (D14–D18), unit decode tests and stubbed browser interaction tests. No API, table or contract change.

Slice A2 in scope: `POST /api/v1/carrier-statements/imports/{id}/waybill-matches`, table `waybill_match_results`, the expression index, OpenAPI and contract types, unit and HTTP + PostgreSQL tests.

Slice C1 in scope: `listCarrierStatementWaybillMatches` and the per-line table on the Slice B screen (D19–D23), unit tests and stubbed browser journeys. No table, migration or write.

Out of scope: the single-waybill lookup on a screen (Slice C2: needs a carrier-account picker readable by finance roles), secondary match by source order id over statement lines (FEAT-MAT-02 A2), manual queue (FEAT-MAT-03), processing status (FEAT-MAT-04), carrier alias handling of the account (the account id fixes the carrier), an expression index for bulk matching (A2), any screen.

## Business rules and edge cases

- The tenant comes only from the session; the account id is looked up only inside the session shop.
- The same waybill on another account of the same shop, or in another shop, is never a candidate.
- A stored code with different case or surrounding whitespace (spaces, tabs, line breaks, no-break spaces) still matches; two such codes in one account are AMBIGUOUS.

## API, event and data impact

New operation `matchWaybill` with schemas `WaybillMatch` and `WaybillMatchResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/waybill-matching/waybill-match.ts:14` — D2 trim set shared with the SQL; `:22` normalizer v1 (D2).
- `apps/api/src/waybill-matching/waybill-match.ts:33` — raw query pairs (no 1000-parameter cut); `:61` query validation (D3).
- `apps/api/src/waybill-matching/waybill-match.ts:89` — exact decision (D4).
- `apps/api/src/waybill-matching/waybill-match.service.ts:55` — snapshot, live actor and account scope (D5, D6).
- `apps/api/src/waybill-matching/waybill-match.service.ts:84` — candidate read for one shop and account (D2 trim set, C-collation upper).
- `apps/api/src/waybill-matching/waybill-match.service.ts:97` — order read scope on the matched shipment.
- `apps/api/src/waybill-matching/waybill-match.controller.ts:27` — route, guards, permission, no-ETag response (D7).
- `apps/api/src/waybill-matching/waybill-match-body-guard.ts:25` — GET-with-body guard (D7).
- `apps/api/src/waybill-matching/statement-match-rules.ts:20` — the D2 trim set as the constant SQL literal shared with the index (D12); `:59` per-line decision with the 20-candidate cap (D8, D9); `:103` counts view (D13).
- `apps/api/src/waybill-matching/statement-match.service.ts:47` — retried RepeatableRead run, 409 after a lost race (D10); `:66` stored re-read or first run, scope, write, masked audit (D8–D11, D13); `:145` import lookup under the account rule (D8); `:176` indexed bulk candidate read (D12); `:198` order read scope of matched shipments (D11).
- `apps/api/src/waybill-matching/statement-match.controller.ts:23` — route, guards, permission, 201/200, no-store (D10, D13).
- `apps/api/src/waybill-matching/statement-match-guard.ts:43` — POST-with-body guard and undecodable id rewrite (D13).
- `prisma/migrations/20261205130000_feat_mat_01_waybill_match_results/migration.sql` — table, CHECKs, expression index (D9, D12).
- `apps/web/src/app/reconciliation/imports/[id]/waybill-matches/page.tsx` — per-statement route (D14).
- `apps/web/src/features/waybill-matching/api.ts:61` — strict decode for the sent import (D16); `:90` failure kinds (D18); `:104` body-free POST, status line before body (D15, D18).
- `apps/web/src/features/waybill-matching/StatementMatchPanel.tsx:24` — result, stored/just-run, partial and none-matched notes (D17); `:90` one request per click, safe resend (D15); `:114` forbidden state (D18).
- `apps/web/src/features/waybill-matching/WaybillMatchPage.tsx:14` — 401 signs out only the stored session (D18).
- `apps/api/src/waybill-matching/statement-match-lines.ts:38` — query and cursor binding (D20); `:51` item with the withheld out-of-scope shipment (D21).
- `apps/api/src/waybill-matching/statement-match-lines.service.ts:38` — snapshot read: actor, permission, query, import under the account rule, page (D20, D21); `:97` order read scope of the page's shipments (D21).
- `apps/api/src/waybill-matching/statement-match.controller.ts:39` — GET route, shop check, path id, refused body, no-store (D20, D21).
- `apps/api/src/waybill-matching/statement-match-guard.ts:63` — GET body answered after the guards; `:85` drained unread before the global parser (D21).
- `apps/web/src/features/waybill-matching/lines-api.ts:34` — closed item rules (D9, D22); `:51` strict page decode with row order across pages (D22); `:78` body-free GET, status line before body (D23).
- `apps/web/src/features/waybill-matching/MatchLines.tsx:21` — per-line table, one request per click, retry keeps rows (D22, D23).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-01-01 | A1. A waybill typed in lower case with spaces for a shipment of the account. | 200 MATCHED with that shipment, normalized waybill, normalization version 1, rule PRIMARY_EXACT; no-store, no ETag, meta.correlation_id. | unit + integration, HTTP + PostgreSQL |
| AC-MAT-01-02 | A1. No shipment has the code; two shipments of the account normalize to it; the candidate read is capped. | NO_MATCH with no shipment; AMBIGUOUS with no shipment. | unit + integration |
| AC-MAT-01-03 | A1. The same code exists on another account of the shop and in another shop. | Only the requested account's shipment is a candidate; another shop's account is 404; the other shop reads its own. | unit + integration |
| AC-MAT-01-04 | A1. Missing, malformed, repeated or unknown parameters; a body on the GET. | 400 VALIDATION_ERROR naming fields only, never echoing the value; body refused with NOT_ALLOWED. | unit + integration |
| AC-MAT-01-05 | A1. A warehouse-scoped accountant matches a shipment of a warehouse outside the grant. | 404 RESOURCE_NOT_FOUND; the same lookup in scope is MATCHED; the owner sees it. | unit + integration |
| AC-MAT-01-06 | A1. No session, a role without the permission (also with bad parameters), a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN before validation, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | integration |
| AC-MAT-01-07 | A2. A staged statement whose lines hit one shipment (stored code in another case/padding), no shipment, two twins, and the same code on another account of the shop. | 201; one stored result per line: MATCHED with that shipment, NO_MATCH (NO_CANDIDATE), AMBIGUOUS (AMBIGUOUS_CANDIDATES) with no shipment; the other account's shipment is never matched; each row carries rule PRIMARY_EXACT and normalization version 1; counts in the response; one masked audit row. | unit + integration |
| AC-MAT-01-08 | A2. The same statement is matched again, also concurrently. | 200 with the stored results, nothing re-decided or duplicated; a lost race is retried, never a 500. | unit + integration |
| AC-MAT-01-09 | A2. Another shop's import, an import of an account outside the grant, a malformed or undecodable id, a BLOCKED import, a body on the POST. | 404 RESOURCE_NOT_FOUND for the first three; 409 IMPORT_NOT_STAGED; 400 VALIDATION_ERROR body NOT_ALLOWED; nothing written. | unit + integration |
| AC-MAT-01-10 | A2. A warehouse-scoped accountant runs a statement that matches a shipment of a warehouse outside the grant; a role without the permission. | 403 FORBIDDEN with nothing written; the owner's run stores the match; 403 for the missing permission. | unit + integration |
| AC-MAT-01-11 | A2. Bulk lookups use the expression index. | The migration's index expression and the query's trim literal are the D2 set exactly (unit); the index exists after migration (integration). | unit + integration |
| AC-MAT-01-12 | B. A user opens a statement's match screen, sees nothing sent, presses "Khớp vận đơn"; later opens it again for a statement already matched. | No request on open; one POST with no body per click, button disabled with a status line while waiting; 201 shows "just matched" with counts per status, line count, version and time; 200 shows "already matched at …, stored result"; a partial note when NO_MATCH or AMBIGUOUS lines exist; a "none matched" note when MATCHED is 0. | unit + stubbed browser |
| AC-MAT-01-13 | B. The answer is a 5xx, a 400, no answer, a 2xx other than 200/201, or a body that breaks the contract (another import id, counts not adding up, an extra key). | "Outcome unknown" state, no partial counts; the retry resends the same POST and shows the stored counts. | unit + stubbed browser |
| AC-MAT-01-14 | B. The API answers 403, 404, 409 `IMPORT_NOT_STAGED`, 409 `CONFLICT`. | Dedicated forbidden state; not-found; blocked-statement; busy with retry; fixed text, server message never shown, lookup code shown. | unit + stubbed browser |
| AC-MAT-01-15 | B. The API answers 401 for the stored session; or for a session another tab already replaced. | The first signs out and shows the sign-in state; the second does not sign out the newer session. | stubbed browser |
| AC-MAT-01-16 | C1. A matched statement's lines are read in pages; an import not matched yet. | 200, items in row order with waybill, rule, status, reason and shipment; `next_cursor` continues after the last row and is null on the last page; a cursor of another import or shop is 400 INVALID_CURSOR; an unmatched import is an empty page; no-store, no ETag. | unit + integration |
| AC-MAT-01-17 | C1. A warehouse-scoped accountant reads a statement whose matched shipment is outside the grant; another shop's import; an out-of-account-scope import; a malformed id; a BLOCKED import; a role without the permission; unknown or repeated parameters; a body on the GET. | The line is listed with `shipment_id: null`, `shipment_in_scope: false`; 404, 404, 404; 409 IMPORT_NOT_STAGED; 403 FORBIDDEN; 400 naming the field only; 400 body NOT_ALLOWED after 401/403. | unit + integration |
| AC-MAT-01-18 | C1. On the screen, after the counts, the user presses "Xem kết quả từng dòng" and then "Tải thêm dòng". | Nothing requested on open; one GET per click; the table shows each row's waybill, result, reason and shipment (or out of scope); "Tải thêm dòng" appends the next page and disappears on the last. | unit + stubbed browser |
| AC-MAT-01-19 | C1. The line read answers off-contract (unsorted rows, MATCHED without a shipment, an extra key), 5xx, 403, 404, 409 or 401. | Outcome unknown with retry and the rows already shown kept; fixed text with the lookup code for 403/404/409; 401 signs out only the stored session. | unit + stubbed browser |

## UI states

No UI in A1 or A2. Slice B (`/reconciliation/imports/{id}/waybill-matches`) covers ready (nothing sent), pending, success (just matched / stored), partial (lines needing review, none matched), outcome unknown with safe retry, forbidden, not found, blocked statement, busy with retry and session expired. Empty does not exist for a staged statement (at least one line). Slice C1 adds the per-line table below the counts: ready (button), loading, rows, more, outcome unknown with retry, forbidden, not found, blocked and session expired.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Exact rule as a read (this branch) | Normalizer v1, decision, scoped read, contract, AC-01…06. About 300 production lines. |
| A2 — Statement line matching (branch `feat/feat-mat-01-a2`) | Apply the rule to FEAT-IMP-04 staged lines, persist one result per line with rule and normalization version, expression index (D8–D13, AC-07…11). |
| B — Screen (branch `feat/feat-mat-01-b`) | Run the A2 match for one statement from its screen and see the stored counts (D14–D18, AC-12…15). |
| C1 — Per-line results (branch `feat/feat-mat-01-c`) | The stored per-line result read and its table on the Slice B screen (D19–D23, AC-16…19). |
| C2 — Single lookup screen | The single-waybill lookup on a screen, with a carrier-account picker readable by finance roles. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D8–D13 and the A2 matrix rows AC-07…11.
- [x] T06 — Implement A2 (table, index, command, contract) with unit rows GREEN; HTTP suite listed for CI.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in CI.
- [x] T08 — Record D14–D18 and the Slice B rows AC-12…15.
- [x] T09 — Implement the Slice B screen with unit decode tests GREEN; stubbed browser tests run in CI (`test:interactions`).
- [x] T10 — Record D19–D23 and the Slice C1 rows AC-16…19.
- [x] T11 — Implement Slice C1 (read, contract, table) with unit rows GREEN; HTTP suite and browser journeys run in CI.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] No audit row and no log line carries a submitted value; errors echo nothing.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-match.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-01-02 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | RED with the `exact.length > 1` check removed: two codes normalizing alike returned MATCHED. GREEN: pass. |
| AC-MAT-01-05 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | RED with the `orderInScope` check disabled: a shipment of an ungranted warehouse was returned instead of 404. GREEN: pass. |
| AC-MAT-01-01…05 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | GREEN: 6 of 6 pass. |
| AC-MAT-01-02 (round 1 P1) | temporary `bun:test` harness outside the repo that runs `WaybillMatchService` with a `$queryRaw` stub emulating PostgreSQL `btrim`/`upper` over stored rows (the repo spec does not load under Bun) | RED at `7a647788`: stored `GHN1` wrapped in tabs plus `GHN1` answered MATCHED (bare `btrim` strips spaces only). GREEN after the fix: AMBIGUOUS for tab, LF, CRLF, NBSP, U+3000, BOM and U+2028 padding; a lone padded code is MATCHED. |
| AC-MAT-01-01 (round 1 P1) | same harness; new unit test `the SQL trim set is exactly what normalization v1 strips` | RED: `WAYBILL_TRIM_CHARS` did not exist. GREEN: the set equals every code point `String.prototype.trim` strips (scan of U+0000–U+10FFFF). |
| AC-MAT-01-04 (round 1 P1) | same harness reading `openapi.yaml` | RED: the `waybill` parameter schema had `maxLength: 64` on the raw value. GREEN: no raw `maxLength`; the description states the limit applies after trimming. |
| AC-MAT-01-02 (round 1 P1) | `apps/api/src/waybill-matching/waybill-match.supertest.spec.ts` | Adds a tab/newline-wrapped twin that must be AMBIGUOUS; runs in CI with PostgreSQL. |
| AC-MAT-01-04 (round 2 P1) | temporary `bun:test` harness outside the repo (qs 6.17 parse vs `rawQuery`); new unit test `a key past the 1000th pair is still refused`; supertest row `waybill=ABC` + 1000 `&` + `unknown=1` (CI) | RED at `0a6fbf9b`: the Express-parsed query of that URL has no `unknown` key and `matchQuery` accepts it (200). GREEN: `rawQuery` keeps `unknown=1` and `matchQuery` refuses it with `query:UNKNOWN_FIELD`; a repeated `waybill` stays an array (INVALID_FORMAT); `+` still decodes to a space. |
| AC-MAT-01-01…06 | `apps/api/src/waybill-matching/waybill-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/890-waybill-matching.txt` for the isolated gate. |

| AC-MAT-01-07…11 (A2) | `apps/api/src/waybill-matching/statement-match.unit.spec.ts` | `bun test ./src/waybill-matching/statement-match.unit.spec.ts` from `apps/api`: GREEN 9 of 9 (A1 and FEAT-MAT-02 unit files still 16 of 16). |
| AC-MAT-01-10 (A2) | same file | RED with the `orderInScope` check in `assertScope` disabled: the out-of-grant match was stored instead of 403. GREEN after restore. |
| AC-MAT-01-11 (A2) | same file | RED with one code point of `TRIM_SQL_LITERAL` changed: the migration no longer spells the query expression. GREEN after restore. |
| AC-MAT-01-07…11 (A2) | `apps/api/src/waybill-matching/statement-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1740-statement-waybill-matching.txt` for CI. |
| AC-MAT-01-12…15 (B) | `apps/web/src/tests/waybill-matching-decode.test.ts` | `bun test ./src/tests/waybill-matching-decode.test.ts` from `apps/web`: GREEN 6 of 6. RED with the `sum === d.line_count` check removed: counts that do not add up decoded as success (AC-13 failed). |
| AC-MAT-01-16…17 (C1) | `apps/api/src/waybill-matching/statement-match-lines.unit.spec.ts` | `bun test ./src/waybill-matching/statement-match-lines.unit.spec.ts` from `apps/api`: GREEN 6 of 6 (all waybill-matching unit files 43 of 43). RED with the `visible.has` check in `lineItem` removed: the out-of-grant shipment id was listed (AC-17 failed). |
| AC-MAT-01-16…17 (C1) | `apps/api/src/waybill-matching/statement-match-lines.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1741-statement-match-lines.txt` for CI. |
| AC-MAT-01-18…19 (C1) | `apps/web/src/tests/waybill-matching-lines.test.ts` | `bun test ./src/tests/waybill-matching-lines.test.ts` from `apps/web`: GREEN 4 of 4. RED with the row-order check in `decodeLines` removed: an unsorted page decoded (AC-19 failed). |
| AC-MAT-01-18…19 (C1) | `apps/web/e2e/waybill-matching-lines.interactions.spec.ts` | Stubbed Chromium journeys; every stub body was checked against `openapi.yaml` with the harness's `contractErrors` under Bun. Type-checked locally; run in CI (no Playwright locally by rule). |
| AC-MAT-01-12…15 (B) | `apps/web/e2e/waybill-matching.interactions.spec.ts` | Stubbed Chromium journeys with every stub checked against `openapi.yaml`; each action waits for the previous answer to render. Type-checked and bundled locally; run in CI (no Playwright locally by rule). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MAT-01 --file docs/product-spec/work-items/FEAT-MAT-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-match.unit.spec.ts src/waybill-matching/waybill-match.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Round 1 (Codex, head `7a647788`): CHANGES_REQUIRED. P1 candidate SQL used a bare `btrim` (spaces only) so a tab-wrapped twin was hidden and AMBIGUOUS became MATCHED — fixed by trimming the D2 set (`WAYBILL_TRIM_CHARS`) in SQL with `upper(... COLLATE "C")`, app-side re-check unchanged. P1 OpenAPI `maxLength: 64` on the raw query value rejected a valid padded waybill — removed; the description states the post-trim limit; `openapi.ts` regenerated.
- Round 2 (Codex, head `0a6fbf9b`): CHANGES_REQUIRED. P1 the controller validated Express's parsed `req.query`, whose parser stops at 1000 parameters, so `waybill=ABC` + 1000 `&` + `unknown=1` dropped `unknown=1` and returned 200 — fixed: the controller validates `rawQuery(req.originalUrl)` (`URLSearchParams`, no key limit, repeated keys kept as arrays) instead of `@Query()`; unit and supertest cases added.
- Round 3 (`200cc73e`): CHANGES_REQUIRED — P1 `??carrier_account_id=…` returned 200: `URLSearchParams` strips one leading `?`, so the literal key `?carrier_account_id` was read as `carrier_account_id` — fixed: the query is parsed as `&` + the raw query, so nothing is stripped and the key is refused as unknown (bun RED/GREEN on the parse; unit case added).
- Round 4: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

A1's single lookup binds the trim set as a parameter, so it does not use the A2 expression index; switching it to the constant literal is a follow-up outside A2 (it would touch the A1 service that FEAT-MAT-04 also edits). A2 has no per-line read; Slice B shows counts only, and the per-line table is Slice C1 and the single-waybill lookup screen is Slice C2. Slice B's browser journeys run in CI only. The HTTP + PostgreSQL suite was not executed locally.
