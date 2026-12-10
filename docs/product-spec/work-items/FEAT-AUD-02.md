# FEAT-AUD-02 — Finance sees where the carrier's COD differs from what the shop expected

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-02` |
| Feature ID | `FEAT-AUD-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 99, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged staged carrier statement imports and lines of `FEAT-IMP-04`, sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`, `orders/order-scope.ts`), the carrier account scope of `FEAT-CAR-01` and the foundation `shipments` table. It does not need `FEAT-AUD-01` (no shared model; that branch adds no table). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06); `CODEX` (Phase 2 COD findings table keyboard follow-up, 2026-12-07). Under the Operator's standing authorization. |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked result exposes another shop's or warehouse's parcels and COD; a wrong outcome could make Finance chase a carrier for COD it paid correctly. The only writes are the stored results and one audit row; no carrier call. |
| Allowed paths | Slice B: `apps/web/src/features/cod-findings/**`, `apps/web/src/app/reconciliation/imports/[id]/cod-findings/**`, `apps/web/src/tests/cod-findings.test.ts`, `apps/web/e2e/cod-findings.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/carrier-statements/cod-check*.ts`, `apps/api/src/carrier-statements/cod-findings*.ts`, `apps/api/src/carrier-statements/carrier-statements.module.ts`, `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261203162000_feat_aud_02_cod_findings/**`, `apps/api/test-manifest/1020-cod-findings.txt`, `apps/api/test-manifest/1022-cod-findings-list.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `fix/feat-aud-02-findings-table-keyboard` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `d1005f703`. A2: `.worktrees/aud02a2`. |
| Pull Request | A1 #876 (merged), A2 merged. Slice B pending, proposed title `[FEAT-AUD-02] Slice B: statement COD findings UI (/reconciliation/imports/[id]/cod-findings)`. |

## Business outcome

After a carrier statement is staged, Finance runs one COD check and sees, per line, whether the COD the carrier reported equals the COD Ship Dễ expected for that waybill, which lines are short or over and by how much, and which lines could not be checked and why. The amounts are suspected only; they never become verified or accepted money here. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-02: expected source COD vs carrier COD. MAT-01: match on carrier account + normalized waybill. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-02 missing data affects only checks requiring it; BR-AUD-03 zero-to-many findings per waybill. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Finding.type` COD; `Finding.suspected_amount_vnd` as a separate evidence level. |
| [Import screen rules](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | No invalid blocking row silently enters an audit snapshot. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit. |

## Preconditions and dependencies

`carrier_statement_imports` and `carrier_statement_import_lines` (FEAT-IMP-04) hold each line's normalized waybill and COD in integer VND; a STAGED import has no ERROR line. Shipments carry the carrier account, upper-case tracking code, current status and COD. The audit run model (FEAT-AUD-08), processing statuses (FEAT-MAT-04) and fee findings (FEAT-AUD-03) are outside this slice.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Permission and scope.** `reconciliation:run_review_audit` (Owner, Accountant, Finance). The import is found only in the session shop and inside the actor's carrier account scope (the FEAT-IMP-04 rule); foreign, missing, malformed and out-of-scope ids give the same 404. Every matched shipment must pass the merged order read rule (`orderInScope`, tenant-wide or every named branch/warehouse granted); if one does not, the whole request is 403 and nothing is stored or shown, so a stored result never carries a shipment its reader could not open. The replay re-checks the stored shipments; one deleted since is readable tenant-wide only.
2. **D2 — Expected source COD.** The COD on the shipment the shop created from the source order (the amount the carrier was told to collect for that waybill). DELIVERED expects that amount; RETURNED and CANCELLED expect zero; any other status, or a negative stored COD, is not final or not usable and the line is `UNVERIFIABLE` (BR-AUD-02), never compared.
3. **D3 — Matching and outcomes.** A line matches the shop's shipment on the import's carrier account with the same normalized waybill (MAT-01, exact). Outcomes: `MATCHED`, `COD_SHORT` (carrier below expected), `COD_OVER`, `NO_SHIPMENT`, `UNVERIFIABLE`. Each line is checked on its own: a repeated waybill gives one result per line (duplicate deductions are FEAT-AUD-05).
4. **D4 — Money.** Integer VND in BigInt; `difference_vnd` is carrier minus expected and `suspected_amount_vnd` its absolute value (zero when not compared). A database CHECK enforces the arithmetic and the outcome sign, and names every column a compared outcome needs `IS NOT NULL` (a NULL inside `=` or `sign()` would otherwise pass), and allows a compared outcome only for DELIVERED, RETURNED or CANCELLED, with zero expected for the last two (D2). The reader re-checks each stored compared row; one whose arithmetic does not hold fails closed: it is counted `UNVERIFIABLE` and never listed as a COD amount. Money leaves BigInt only inside the safe range; otherwise a non-retryable 500.
5. **D5 — Input.** Only a STAGED import is checked; a BLOCKED one returns 409 `IMPORT_NOT_STAGED` (no invalid blocking row enters an audit result).
6. **D6 — Immutability and concurrency.** One stored row per statement line (`cod_findings`, unique import and row, FK to the line). The first request runs the check (201); later requests return the stored rows (200) and never recompute. Each request is one RepeatableRead transaction (actor locks via `lockAndAuthorizeActor`, then reads and the insert); a concurrent first run loses on the unique key, and a serialization failure or that conflict is retried (up to three attempts, then 409 `CONFLICT`, retryable), so the retry returns the winner's results.
7. **D7 — Response and audit.** Counts per outcome and the first 100 `COD_SHORT`/`COD_OVER` findings in row order (`findings_truncated`); paging the full list is a later slice. One audit row per run with counts only (no waybill, shipment or amount) and the correlation id only when it is a UUID.
8. **D8 — HTTP.** The request takes no body: a route guard registered before the global JSON parser answers any body with the canonical 400 unread, and rewrites an undecodable import id (`%FF`) to a fixed unknown id so it reaches the canonical 404. Responses use `res.end` with `Cache-Control: private, no-store` (no ETag); errors go through the FEAT-IMP-04 canonical filter.

### Slice A2 decisions (2026-12-04)

9. **D9 — A2 is the findings list.** `GET /api/v1/carrier-statements/imports/{id}/cod-findings` lists every stored result of one checked import (all five outcomes, not only the first 100 COD findings of D7), in row order. `outcome` (optional, one of the D3 outcomes) filters; page size 1–100 (default 50); `next_cursor` is the FEAT-IMP-04 A2 opaque cursor bound to the listing, the shop, the import and the filter, keyed on the row number. Every parameter appears at most once; an unknown or repeated parameter, another outcome or a cursor of another listing is 400 naming only the field (the FEAT-IMP-04 A2 query reader is reused). Each item carries the waybill, the matched shipment and status, the carrier COD and, for a compared outcome only, the expected COD, the difference and the suspected amount (null otherwise).
10. **D10 — Same reader as the replay.** `reconciliation:run_review_audit`; one RepeatableRead snapshot with ordinary reads (no lock, nothing written): the session, user and role are re-read with the shop bound (FEAT-IMP-04 A2 `readStatementActorPermissions`), then the query string, the import under the carrier account rule (the same 404 for foreign, missing, malformed and out-of-scope ids), BLOCKED is 409 `IMPORT_NOT_STAGED`, an import never checked is 409 `COD_CHECK_NOT_RUN` (run the A1 POST first). The D1 order read rule is applied exactly as on the A1 replay, over every stored shipment of the import (not only the page), so a reader who could not replay the check cannot page it either: 403 and nothing shown. The rule is moved into one shared helper used by both.
11. **D11 — Fail closed, as D4.** An item is listed under the outcome the A1 view reports: a stored compared row whose status or arithmetic does not hold (impossible under the CHECK) is listed as `UNVERIFIABLE` with no amounts. The `outcome` filter selects on the stored outcome and then keeps only items whose reported outcome equals it, so such a row never appears under a COD amount filter. Money leaves BigInt only inside the safe range (D4).
12. **D12 — HTTP.** The A1 route guard now also answers a GET or HEAD carrying a body with the canonical 400 unread (same as the POST, before the session guards); `%FF` is already rewritten for every method. Responses use `res.end` with `Cache-Control: private, no-store` (no ETag).

## Author boundary and scope

In scope: `POST /api/v1/carrier-statements/imports/{id}/cod-findings`; the `cod_findings` table and migration; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: audit runs and reruns (FEAT-AUD-08), fee, weight and duplicate findings, the processing status of each waybill, case creation, a paged findings list and the SCR-AUD-01 screen.

In scope for A2: the paged findings list (D9–D12), OpenAPI and generated types, unit and HTTP + PostgreSQL tests. No migration. Out of scope for A2: the SCR-AUD-01 screen (Slice B), totals over a filter, sorting other than row order.

## Business rules and edge cases

- The tenant comes only from the session. Another shop's import is indistinguishable from a missing one.
- A waybill that matches a shipment on another carrier account of the shop is `NO_SHIPMENT` for this statement.
- COD reported on a returned or cancelled parcel is `COD_OVER`.

## API, event and data impact

New operation `checkCarrierStatementCod` with schemas `CodCheck`, `CodCheckCounts`, `CodFinding` and `CodCheckResponse`; generated types exported from `@shipde/contracts`. New table `cod_findings` (migration `20261203162000_feat_aud_02_cod_findings`) with closed-vocabulary and arithmetic CHECKs. No event. A2: new operation `listCarrierStatementCodFindings` on the same path, schemas `CodResultItem`, `CodResultPage` and `CodResultPageResponse`; no table or migration.

## WHERE (key files)

- `apps/api/src/carrier-statements/cod-check.controller.ts:38` — route, guards and no-ETag response.
- `apps/api/src/carrier-statements/cod-check.service.ts:38` — transaction and retries (D6).
- `apps/api/src/carrier-statements/cod-check.service.ts:57` — scope, matching, storage and audit.
- `apps/api/src/carrier-statements/cod-check-scope.ts:36` — import lookup under the carrier account rule (D1, shared with A2).
- `apps/api/src/carrier-statements/cod-check-scope.ts:89` — order read rule over every stored shipment (D1 replay, D10).
- `apps/api/src/carrier-statements/cod-check-rules.ts:29` — expected COD and outcome (D2–D4).
- `apps/api/src/carrier-statements/cod-check-rules.ts:163` — counts and findings response (D7).
- `apps/api/src/carrier-statements/cod-check-guard.ts:48` — body-free route and path rewrite (D8, D12).
- `apps/api/src/carrier-statements/cod-check.controller.ts:48` — A2 list route (D9).
- `apps/api/src/carrier-statements/cod-findings.service.ts:29` — A2 snapshot read, scope and page (D10, D11).
- `apps/api/src/carrier-statements/cod-findings-query.ts:15` — A2 query string and cursor binding (D9).
- `apps/api/src/carrier-statements/cod-check-rules.ts:143` — A2 list item, fail-closed amounts (D11).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-02-01 | A1. Delivered, returned and cancelled shipments with equal, lower and higher carrier COD. | MATCHED, COD_SHORT or COD_OVER with expected, difference and suspected amount; counts per outcome; first 100 findings listed. | unit + integration |
| AC-AUD-02-02 | A1. No matching shipment; a shipment not final or with unusable COD. | NO_SHIPMENT or UNVERIFIABLE, no expected amount and no suspected amount. | unit + integration |
| AC-AUD-02-03 | A1. An accountant checks a staged import. | 201, one stored result per line, matched on the import's carrier account; masked audit row; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-02-04 | A1. A second request; a BLOCKED import; another shop's, unknown and malformed ids. | 200 with the stored results unchanged and nothing rewritten; 409 IMPORT_NOT_STAGED; the same 404. | unit + integration |
| AC-AUD-02-05 | A1. A shipment outside the actor's warehouse grant; a role without the permission; no session; a body; `%FF`. | 403 with nothing stored (also on replay); 403; 401; 400 VALIDATION_ERROR; 404; all with meta.correlation_id. | unit + integration |
| AC-AUD-02-06 | A2. A checked import holding every outcome; `outcome=COD_SHORT`; pages with `limit=1`. | Every result in row order with amounts only on compared outcomes; the filter lists only that outcome; the cursor walks every page once and ends with null; a broken stored compared row is listed UNVERIFIABLE without amounts and never under a COD filter. | unit + integration |
| AC-AUD-02-07 | A2. An unknown, repeated or bad `outcome`/`limit`/`cursor`, a cursor of another filter; a body on the GET; a BLOCKED import; an import not checked yet; a foreign, missing, malformed or `%FF` id. | 400 naming the field only; 400 VALIDATION_ERROR unread; 409 IMPORT_NOT_STAGED; 409 COD_CHECK_NOT_RUN; the same 404. | unit + integration |
| AC-AUD-02-08 | A2. A reader whose order scope excludes one stored shipment (on another page); a role without the permission; no session. | 403 with nothing listed; 403; 401; no-store, no ETag, nothing written. | unit + integration |
| AC-AUD-02-09 | B. Finance opens `/reconciliation/imports/[id]/cod-findings` on an unchecked import (`409 COD_CHECK_NOT_RUN`), runs body-free `POST` check, filters by `COD_SHORT`, and handles 403/401 safely. | Renders suspected-only notice, runs body-free COD check (`201`), shows outcome counts and integer VND findings table, filters cleanly by outcome, AxeBuilder 0 violations, safe 403/401 recovery without raw server text. | `apps/web/src/tests/cod-findings.test.ts` + `apps/web/e2e/cod-findings.interactions.spec.ts` |

## UI states

Slice B adds `/reconciliation/imports/[id]/cod-findings` inside `SessionScreen` covering loading, `409 COD_CHECK_NOT_RUN` initial-run prompt, body-free COD check summary counts, paged outcome-filterable table, `409 IMPORT_NOT_STAGED`, forbidden (`403`), not-found/error (`404`/`400`/`503`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — COD check (merged #876) | Stored per-line COD results for a staged import, contract, AC-01…05. |
| A2 — Findings list (merged) | Paged, filterable read of every result of an import (D9–D12, AC-06…08). No migration. |
| B — Screen (this branch) | COD findings UI at `/reconciliation/imports/[id]/cod-findings` (SCR-AUD-01); AC-AUD-02-09. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D9–D12 and the A2 matrix.
- [x] T06 — Write the A2 tests and implement the list; unit rows GREEN; causal RED recorded.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; shipments also by the import's carrier account.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] The audit row holds counts and a UUID correlation id only.
- [x] Integer VND; BigInt money fails closed outside the safe range. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/cod-check.unit.spec.ts src/carrier-statements/cod-check-schema.unit.spec.ts` (A1) and `bun test ./src/carrier-statements/cod-findings.unit.spec.ts ./src/carrier-statements/cod-check.unit.spec.ts ./src/carrier-statements/cod-check-schema.unit.spec.ts` (A2).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-02-05 | `apps/api/src/carrier-statements/cod-check.unit.spec.ts` | RED with the shipment scope check of the first run removed: a WH-A shipment was stored for a WH-B accountant. GREEN: 403, nothing stored. |
| AC-AUD-02-01 | same | RED with RETURNED/CANCELLED no longer expecting zero COD: the returned parcel was not compared. GREEN: pass. |
| AC-AUD-02-03 | same | RED with the carrier account filter removed from the shipment match: the match query assertion failed. GREEN: pass. |
| AC-AUD-02-02 | `apps/api/src/carrier-statements/cod-check-schema.unit.spec.ts` | Review round 1: RED at `99941a2d`: the migration's outcome CHECK listed `NOT_FINAL` while the code writes `UNVERIFIABLE` (any not-final shipment would hit 23514). GREEN: the CHECK lists equal `COD_OUTCOMES` and the Prisma shipment statuses. |
| AC-AUD-02-04 | same | Review round 1: RED at `99941a2d`: `codCheckView` with no stored row threw a TypeError on `rows[0]`. GREEN: non-retryable 500; the service also refuses a staged import without lines before writing. |
| AC-AUD-02-02 | `apps/api/src/carrier-statements/cod-check.unit.spec.ts` | Review round 2: RED at `739a8e2e`: a RETURNED (and CANCELLED) shipment with stored COD -1 and carrier COD 10,000 came out `COD_OVER` 10,000. GREEN: `UNVERIFIABLE`, no expected or suspected amount, for every status. |
| AC-AUD-02-02 | `cod-check-schema.unit.spec.ts`, `cod-check.supertest.spec.ts` | Review round 2: RED at `739a8e2e`: the compared branch of `cod_findings_compared_check` did not name `shipment_id`, `shipment_status` or `difference_vnd` `IS NOT NULL`, so a `COD_OVER` row with `difference_vnd` NULL passed. GREEN: all four named; the supertest expects the CHECK to refuse setting a stored COD_SHORT difference to NULL (isolated gate). |
| AC-AUD-02-02 | `cod-check.unit.spec.ts` | Review round 2: RED at `739a8e2e`: `codCheckView` with a stored COD_OVER row whose difference was NULL threw a 500 for the whole response. GREEN: broken rows (NULL difference, expected or shipment; wrong difference, suspected amount or sign) are counted UNVERIFIABLE and not listed; the consistent row is listed. |
| AC-AUD-02-02 | `cod-check.unit.spec.ts`, `cod-check-schema.unit.spec.ts`, `cod-check.supertest.spec.ts` | Review mq2: RED at `01a663ac`: a stored COD_OVER row with status IN_TRANSIT (or LOST, or RETURNED expecting 5,000) was accepted by the CHECK and listed by the reader with that status. GREEN: the CHECK limits compared rows to the three final statuses and zero expected on returns; the reader counts such a row UNVERIFIABLE and does not list it; the supertest expects the CHECK to refuse IN_TRANSIT on a stored compared row (isolated gate). |
| AC-AUD-02-01…05 | both unit specs | GREEN: 9 of 9 pass at `fc502d99`; round 2 rows run under a Bun harness of the same assertions (the specs need Node, not run locally by rule; CI is the gate). |
| AC-AUD-02-03…05 | `apps/api/src/carrier-statements/cod-check.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1020-cod-findings.txt` for the isolated gate. |
| AC-AUD-02-08 | `apps/api/src/carrier-statements/cod-findings.unit.spec.ts` | A2. RED with the stored-shipment scope check removed from the list: a WH-A reader paged an import whose second-page shipment sits in WH-B (1 fails). GREEN: 403 on every page, nothing written. |
| AC-AUD-02-06 | same | A2. RED with the reported-outcome filter removed: a stored COD_OVER row with broken arithmetic was listed under `outcome=COD_OVER` (1 fails). GREEN: listed only unfiltered, as UNVERIFIABLE without amounts. |
| AC-AUD-02-07 | same | A2. RED with the route guard back to POST only: a GET or HEAD with a body passed through to the global parser (1 fails). GREEN: canonical 400 unread; `%FF` rewritten. |
| AC-AUD-02-01…08 | `cod-findings.unit.spec.ts`, `cod-check.unit.spec.ts`, `cod-check-schema.unit.spec.ts` | A2: GREEN 19 of 19 under `bun test` (the A1 guard row now expects a GET body refused and PUT untouched; the A1 service uses the shared scope helpers unchanged in behaviour). |
| AC-AUD-02-06…08 | `apps/api/src/carrier-statements/cod-findings.supertest.spec.ts` | A2. Written and type-checked (`tsconfig.spec.json`), not run locally (no database by rule). Listed in `apps/api/test-manifest/1022-cod-findings-list.txt` for the isolated gate. |

### Phase 2 COD findings table keyboard receipt (2026-12-07)

AC-AUD-02-09 on `/reconciliation/imports/[id]/cod-findings`. The compiled RED candidate `c19eebcebe79b3954337bba6d1713212dd66b957` has byte-identical COD findings code to baseline `c6faca6cc5a8dc9840c0b9547ab8c654dddbd1ff`. It passed at 1440 × 900 and produced Axe `scrollable-region-focusable` at 390 × 844.

Both compiled GREEN cases passed. Tab from “Lọc theo kết quả” focuses “Bảng kết quả đối chiếu COD”. The region is the table's direct wrapper. It fits at 1440 px and scrolls horizontally at 390 px, where ArrowRight moves the scroll position. The expected unchecked 409, body-free POST, 201 summary, localized integer shortfall, and COD_SHORT filter passed at both widths. Both report zero Axe violations, unexpected browser errors and document-level overflow.

The registered interaction suite passed 3/3 including 403/401 and unit cases passed 2/2. UI audit, web typecheck, scoped lint, and the production build passed. The ops archive `shots/20261207-phase2-cod-findings-focus-green` contains the exact one-worker fixture and the visually inspected 1440 and 390 captures. The test uses synthetic loopback data.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-02 --file docs/product-spec/work-items/FEAT-AUD-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/cod-check.unit.spec.ts src/carrier-statements/cod-check-schema.unit.spec.ts src/carrier-statements/cod-check.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 at `99941a2d`: FAIL (one P1): the outcome CHECK allowed `NOT_FINAL` but the code writes `UNVERIFIABLE`. Fixed in the migration, with a spec pinning both CHECK lists to the code's vocabularies; the non-blocking empty-result guard in `codCheckView` was added too.
- Review round 2 at `739a8e2e`: CHANGES_REQUIRED (two P1). (1) A negative stored COD was unusable only for DELIVERED; RETURNED/CANCELLED compared it against zero. Fixed: a negative stored COD is `UNVERIFIABLE` for every status. (2) The compared-outcome CHECK accepted `difference_vnd` NULL (NULL arithmetic passes a CHECK) and the reader then returned 500. Fixed: the CHECK names `shipment_id`, `shipment_status`, `expected_cod_vnd` and `difference_vnd` `IS NOT NULL`; the reader verifies each stored compared row and counts a broken one `UNVERIFIABLE` without listing it.
- Review round mq2 at `01a663ac`: CHANGES_REQUIRED (one P1). The CHECK and the replay reader accepted a compared row with a non-final status (IN_TRANSIT), which the API then listed, against D2 and the OpenAPI status enum. Fixed: the compared branch requires `shipment_status IN ('DELIVERED', 'RETURNED', 'CANCELLED')` and zero expected COD unless DELIVERED; the reader counts any other compared row UNVERIFIABLE and does not list it.
- Review round mq3: pending.
- Slice A2: independent Claude subagent review pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

The expected COD follows Ship Dễ's stored shipment status; a parcel the carrier delivered but Ship Dễ still shows in transit is UNVERIFIABLE until tracking catches up (D2). Results are fixed at the first run; a rerun with newer shipment data needs FEAT-AUD-08 runs. Only the first 100 findings are returned by the check (D7); A2 pages every result. The HTTP + PostgreSQL suites (A1 and A2) were not executed locally. The A2 list applies the order read rule over every stored shipment of the import on each page, one indexed read per page; a filtered page can hold fewer items than `limit` only when a stored compared row is broken (D11).

### COD findings visual follow-up (2026-12-10)
- Localizes outcome and shipment labels, hides lookup references by default, and stacks the same result fields at 390 px.
- Keeps the first-run snapshot, outcome filter, cursor, and session/permission paths; rerun the desktop/mobile interaction spec.
