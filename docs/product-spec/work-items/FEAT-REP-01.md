# FEAT-REP-01 — Drill-down reports: from a summary to its source row, rule and evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-REP-01` |
| Feature ID | `FEAT-REP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 127, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged COD ledger (`FEAT-COD-01`: `apps/api/src/cod-ledger/**`), the `carrier_statements` and `statement_rows` tables, sessions, RBAC (`FEAT-RBAC-01`) and the FEAT-RBAC-02 order scope rule. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06); `CODEX` (Phase 2 source-table keyboard follow-up, 2026-12-07). Under the Operator's standing authorization. |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A drill-down that disagrees with its summary misleads a money decision; a leaked row exposes another shop's statement lines. |
| Allowed paths | Slice B: `apps/web/src/features/cod-drill-down/**`, `apps/web/src/app/reconciliation/cod-ledger/[id]/drill-down/**`, `apps/web/src/tests/cod-drill-down.test.ts`, `apps/web/e2e/cod-drill-down.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A2: `apps/api/src/batch-drill-down/**`, `apps/api/src/app.module.ts`, `apps/api/test-manifest/1345-batch-drill-down.txt`. A1: `apps/api/src/cod-drill-down/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1340-cod-drill-down.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `fix/feat-rep-01-source-table-keyboard` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `16b8e5f0c`. A2 `.worktrees/rep01a2`; A1 `.worktrees/rep01`. |
| Pull Request | A1 #817 (merged), A2 merged. Slice B pending, proposed title `[FEAT-REP-01] Slice B: COD ledger line drill-down UI (/reconciliation/cod-ledger/[id]/drill-down)`. |

## Business outcome

Every report summary must lead to the records, calculation and source lineage behind it. A1 delivers that path for the first money summary on main, the COD ledger line: finance opens a SHORT or MULTIPLE_STATEMENTS line and sees which carrier statement rows produced it, which rule counted them, which rows were left out and in which imported file (by SHA-256 and line number) each row sits. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md)

A2 does the same for the next money summary on main, the settlement batch (FEAT-BAT-01 A3 member waybills): finance opens one member line and sees the statement row it was promoted from, the fee components behind its net, and which imported file revision (by SHA-256) and which held raw file it came from.

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-REP-01: summary to source row/rule/evidence. |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | Every summary supports drill-down to underlying records, calculation and source lineage; REP-COD-01 is the COD ledger. |
| [FEAT-COD-01](FEAT-COD-01.md) | The ledger line, its state rule (D4, D5), scope (D7) and error handling (D8) this drill-down reuses. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. Scope includes branch and warehouse. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors. |

## Preconditions and dependencies

`GET /api/v1/cod-ledger` (FEAT-COD-01 A1) is on main with its pure line builder (`ledgerEntry`), the non-locking actor re-read and the shipment scope filter (`cod-scope.ts`) and its catch-all filter. Statement rows carry `line_number`, `match_status` and `matched_shipment_id`; their statement carries the file checksum. A1 writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — One concrete path, read-only.** `GET /api/v1/cod-ledger/{shipment_id}/drill-down` (`getCodLedgerDrillDown`). The COD ledger is the only money summary on main with stored source rows; other reports (missing settlement, batches, cases) get their own drill-down when their summaries exist. No write, event, job or migration.
2. **D2 — Same lines, same gate.** Permission `reconciliation:run_review_audit`, platform sessions denied, and exactly the shipments `listCodLedger` lists (session shop, DELIVERED, COD above zero, FEAT-COD-01 D7 scope). Any other id, malformed, unknown, foreign, out of scope or not a ledger line, gives the same 404 NOT_FOUND, so existence never leaks. A malformed id is checked only after authorization.
3. **D3 — Source rows.** Every statement row whose statement belongs to the session shop and that matching linked to the shipment (`matched_shipment_id`), whatever its match status. Another shop's row naming this shipment never appears. Rows only sharing a tracking code but not linked by matching are out of A1.
4. **D4 — Rule.** `rule.rule_id` names the rule that produced `summary.state` (`FEAT-COD-01/D5`), `counted_match_status` is `MATCHED_EXACT`, and `counted_row_count` / `excluded_row_count` cover every linked row. Each source row says whether it was `counted`.
5. **D5 — Summary equals the ledger.** `summary` is built by the same `ledgerEntry` from the same grouped exact sums, so it is byte-for-byte the line the list shows. At most 200 source rows are returned (oldest statement first, then line number); `source_rows_truncated` says when more exist, and summary and counts still cover all.
6. **D6 — Evidence, not payload.** Each row carries its statement id, line number, carrier account, period, statement status, import time and the SHA-256 of the imported file. The raw carrier payload (`raw_data`, may hold recipient names and phones) and the storage key are never returned.
7. **D7 — One snapshot.** The FEAT-COD-01 D6 non-locking re-authorization, the ledger line, the rule counts and the rows are read in one RepeatableRead transaction, so the summary always equals the counted rows shown even while a statement lands.
8. **D8 — Errors and caching.** The FEAT-COD-01 catch-all filter (canonical pass-through, 5xx to 503, non-HTTP to 500 with one class-name log). Any query parameter is 400 VALIDATION_ERROR on `query` without echo, decided from the raw request target as well as the parsed query (node:querystring keeps only the first 1000 `&` pieces, so a parameter after 1000 separators parses to `{}`); an empty query (`?`, `?&&`) sends no parameter. Responses are `Cache-Control: private, no-store` via `res.end` (no ETag, never 304). A route-scoped guard registered in `applyBodyParsers` turns an undecodable id (`%FF`) into a fixed unknown id, so guards answer 401/403 first and the service the canonical 404, and drains any body unread.

### Slice A2 decisions (2026-12-04)

9. **D9 — Settlement batch line, read-only.** `GET /api/v1/audit-periods/{id}/settlement-batches/{batchId}/waybills/{lineId}/drill-down` (`getSettlementLineDrillDown`). Of the summaries merged since A1, the settlement batch (FEAT-BAT-01 A3) is the one whose lines keep stored lineage to a source row (FEAT-IMP-04 A3 `settlement_lines.import_id, row_number`). No write, event, job or migration.
10. **D10 — Same lines, same gate as the batch list.** Permission `reconciliation:run_review_audit`, platform sessions denied, and the FEAT-BAT-01 D18 carrier-account and warehouse grants re-read in the snapshot. The period must be the session shop's and inside the grants, the batch must be in that period and the line in that batch; anything else, malformed, unknown, foreign or out of grant, is the same 404 NOT_FOUND, checked only after the 403.
11. **D11 — Summary equals the list row.** `summary` is built by the same `toWaybill` from the same stored line, so it is exactly the row `listSettlementBatchWaybills` shows.
12. **D12 — Rule.** `rule.rule_id` is `FEAT-BAT-01/D16` (net is COD minus the fee total, the rule FEAT-IMP-04 sets the batch amount by), with the fee components the carrier reported on the source row (base, surcharge, COD fee, insurance, return, VAT, total; null when the carrier left one out). Components are shown as reported, not re-added.
13. **D13 — Evidence, not payload.** The source row gives its import line id, row number, staged status, waybill, source order id, batch reference, reported day and the SHA-256 of the raw row. The file gives import id, revision, status, file SHA-256, mapping and normalization versions and import time; the promotion gives its time and the held raw source file id (FEAT-IMP-01), both null when absent. The raw payload, the row issues, the storage path and the file name are never returned.
14. **D14 — One snapshot, existing reader.** Re-authorization, grants, period, batch, line, source row and promotion are read in one RepeatableRead transaction. The existing `/audit-periods` body reader already rewrites `%FF` and drains a GET body, so `body-parsers.ts` is unchanged; the FEAT-BAT-02 period error filter answers errors; any query parameter is 400 VALIDATION_ERROR on `query` without echo (A1's raw-target check); `Cache-Control: private, no-store`.

## Author boundary and scope

In scope: the drill-down operation, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

A2 in scope: the settlement line drill-down, its OpenAPI and contract types, unit and HTTP tests. Later (A3): the missing-statement waybill (FEAT-MIS-01) drill-down to its milestones and policy version, the bank receipt/allocation drill-down (FEAT-BNK-01/03), and filter plus rule version on export.

Out of scope: drill-downs for other reports; the bank leg (FEAT-COD-01 A2); exports with filters and rule version; the screen (Slice B); any write or carrier call.

## Business rules and edge cases

- The tenant comes only from the session; statement rows are read only through statements of the session shop.
- Fuzzy, ambiguous and unmatched linked rows are shown as evidence but never counted.
- Validation errors name the field and never echo submitted values.

## API, event and data impact

New operation `getCodLedgerDrillDown` and schemas `CodDrillDownMatchStatus`, `CodDrillDownRule`, `CodDrillDownEvidence`, `CodDrillDownSourceRow`, `CodDrillDown`, `CodDrillDownResponse` (reusing `CodLedgerEntry`); generated types exported from `@shipde/contracts`. No migration, event, job or change to an existing operation. A2: new operation `getSettlementLineDrillDown` and schemas `SettlementLineDrillDownRule`, `SettlementLineDrillDownSource`, `SettlementLineDrillDownFile`, `SettlementLineDrillDown`, `SettlementLineDrillDownResponse` (reusing `SettlementBatchWaybill`); no migration.

## WHERE (key files)

- `apps/api/src/cod-drill-down/cod-drill-down.controller.ts:34` — route, guards, permission, session tenant, query rejection, no-store response.
- `apps/api/src/cod-drill-down/cod-drill-down.service.ts:36` — snapshot read: re-authorization, id check, scoped line, grouped sums, rule counts, rows.
- `apps/api/src/cod-drill-down/cod-drill-down-view.ts:41` — source row with evidence and the rule (pure).
- `apps/api/src/cod-drill-down/cod-drill-down-path-guard.ts:40` — undecodable id rewrite and GET body drain.
- A2 `apps/api/src/batch-drill-down/batch-drill-down.controller.ts:43` — route, guards, shop check, path ids, body problem, query rejection, no-store response.
- A2 `apps/api/src/batch-drill-down/batch-drill-down.service.ts:63` — snapshot read: re-authorization, grants, period, batch, line with source row, promotion.
- A2 `apps/api/src/batch-drill-down/batch-drill-down-view.ts:62` — summary, rule with fee components, source row and file (pure).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-REP-01-01 | A1. A SHORT line with one exact and one fuzzy linked row. | Summary equals the listCodLedger line; rule FEAT-COD-01/D5 with 1 counted and 1 excluded; both rows with line number, amount, counted flag and file SHA-256; no raw payload. | unit + integration, HTTP + PostgreSQL |
| AC-REP-01-02 | A1. Another shop's statement links a row to this shop's shipment; each shop drills the other's line. | The foreign row never appears; each shop gets 404 for the other's line. | unit + integration |
| AC-REP-01-03 | A1. No session, a role without the permission, a malformed id without permission, an unknown and a non-ledger shipment, a query parameter. | 401 / 403 canonical (403 before the id check); 404 NOT_FOUND; 400 on `query` without echo. | unit + integration |
| AC-REP-01-04 | A1. `%FF` and non-UUID ids; a warehouse-scoped reader. | Canonical 404; the scoped reader drills its warehouse line and gets 404 for a line without branch or warehouse. | unit + integration |
| AC-REP-01-05 | A1. A GET with a malformed body; a revoked session. | Body ignored (200); 401 SESSION_INVALID with LOGIN; all `private, no-store`, no ETag. | integration |
| AC-REP-01-06 | A2. A batch line promoted from row 7 of a held statement revision. | Summary equals the list row (COD, fee, net); rule FEAT-BAT-01/D16 with the reported fee components; source row with row number, status, batch reference and row SHA-256; file revision, status and SHA-256; promotion time and held file id; no raw payload, issues, storage path or file name. | unit + integration |
| AC-REP-01-07 | A2. Another shop's period or batch, a batch of another period, a line of another batch, a period outside the carrier-account or warehouse grant. | The same 404 NOT_FOUND and no line or source row is read. | unit + integration |
| AC-REP-01-08 | A2. A role without the permission (also with a malformed id), a platform session, a query parameter, `%FF` in the line id. | 403 before the id check; 400 on `query` without echo; canonical 404; `private, no-store`. | unit + integration |
| AC-REP-01-09 | A2. A line whose import has no promotion record or no held raw file. | `promoted_at` and `raw_source_file_id` are null, everything else unchanged. | unit |
| AC-REP-01-10 | B. Finance opens `/reconciliation/cod-ledger/[id]/drill-down` on a SHORT line with one exact and one excluded fuzzy row, plus 403 and 401 responses. | Renders integer VND summary, `FEAT-COD-01/D5` counted/excluded counts, exact vs excluded badges, file SHA-256 checksum without raw payload, 0 AxeBuilder violations, safe 403 panel without raw server text, and clean 401 session end. | `apps/web/src/tests/cod-drill-down.test.ts` + `apps/web/e2e/cod-drill-down.interactions.spec.ts` |

## UI states

Slice B adds `/reconciliation/cod-ledger/[id]/drill-down` inside `SessionScreen` with loading, ready (summary + rule provenance + truncation notice + source rows & SHA-256 evidence table), empty-source-rows, forbidden (`403`), not-found/error (`404`/`400`/`503`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — COD ledger line drill-down (merged #817) | Read API, contract, AC-01…05. |
| A2 — Settlement batch line (merged) | Settlement line drill-down: summary, net rule with fee components, source row and file evidence. AC-06…09. |
| A3 — Further summaries | Missing-statement waybill and bank receipt drill-downs, and filter/rule version on export. |
| B — Screen (this branch) | COD ledger drill-down screen at `/reconciliation/cod-ledger/[id]/drill-down`; AC-REP-01-10. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D9–D14 and AC-06…09.
- [x] T06 — A2: tests, module and contract; unit rows GREEN.
- [ ] T07 — A2: run the HTTP + PostgreSQL suite (manifest 1345) in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/cod-drill-down/cod-drill-down.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-REP-01-01, 02 | `apps/api/src/cod-drill-down/cod-drill-down.unit.spec.ts` | RED with the statement `merchant_id` filter removed from the linked-row query: the row query no longer names the shop. GREEN: pass. |
| AC-REP-01-03 | `apps/api/src/cod-drill-down/cod-drill-down.unit.spec.ts` | RED with the id check moved before re-authorization: a caller without the permission got 404 instead of 403. GREEN: pass. |
| AC-REP-01-01, 04 | `apps/api/src/cod-drill-down/cod-drill-down.unit.spec.ts` | GREEN: pass. |
| AC-REP-01-05 | `apps/api/src/cod-drill-down/cod-drill-down.unit.spec.ts` | Round 1 fix. RED before the raw-target check: `?` + 1000 `&` + `merchant_id=m2` parsed to `{}` and the controller answered 200 (missing expected rejection). GREEN: 400 VALIDATION_ERROR; 6/6 pass. |
| AC-REP-01-06…09 | `apps/api/src/batch-drill-down/batch-drill-down.unit.spec.ts` | A2. RED with the batch filter removed from the line read: AC-REP-01-07 "line of another batch" answered 200 instead of 404. GREEN: 4/4 pass (`bun test ./src/batch-drill-down/batch-drill-down.unit.spec.ts`). |
| AC-REP-01-06…08 | `apps/api/src/batch-drill-down/batch-drill-down.supertest.spec.ts` | A2. Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1345-batch-drill-down.txt` in the isolated gate. |
| AC-REP-01-01…05 | `apps/api/src/cod-drill-down/cod-drill-down.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1340-cod-drill-down.txt` in the isolated gate. |

### Phase 2 source table keyboard receipt (2026-12-07)

AC-REP-01-10 on `/reconciliation/cod-ledger/[id]/drill-down`. The original source table overflows at 1440 × 900 and 390 × 844. At both sizes Axe reported `scrollable-region-focusable` on the existing overflow wrapper. The compiled RED runtime `c19eebcebe79b3954337bba6d1713212dd66b957` uses the same drill-down page and feature files as baseline `c6faca6cc5a8dc9840c0b9547ab8c654dddbd1ff`.

On the candidate, Tab from “Tải lại dữ liệu nguồn” focuses “Bảng đối chiếu dòng nguồn COD”. The table is the region's direct child and ArrowRight moves its horizontal scroll position at both widths. Exact counted and fuzzy excluded rows, the source rule and hash, and Enter on the return link still pass. Both compiled Chromium cases passed with zero Axe or unexpected browser errors and zero document-level horizontal overflow. Inspect both focused captures under ops `shots/20261207-phase2-cod-source-focus-green`.

The registered one-worker Playwright suite passed all three success/403/401 cases. UI audit, web typecheck, scoped oxlint and Biome, two unit cases, and the production build passed. The archived real-route fixture uses synthetic loopback data.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-REP-01 --file docs/product-spec/work-items/FEAT-REP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/cod-drill-down/cod-drill-down.unit.spec.ts src/cod-drill-down/cod-drill-down.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- Round 1 (Codex, `b9be6b29`): CHANGES_REQUIRED, one P1: query rejection relied on the parsed query, which drops keys past node:querystring's 1000-piece limit. Fixed: the controller also checks the raw request target (`sendsQueryParameter`), RED/GREEN above. Round 2: pending.
- A2 CI fix (run 47366614721, head `dfd764ab`): the batch drill-down Supertest seed failed on `carrier_statement_import_lines_complete_check` (a VALID staged row must carry every fee component, summing to the total) because the fixture left surcharge, COD fee, insurance and return null; `before` aborted, the ids stayed undefined and every request was the canonical 404. Fixed in the fixture only: those components are reported as 0 and AC-REP-01-06 now asserts all seven components as reported (D12). Production code unchanged; null components stay covered by the unit spec.

## Residual limitations

Only the COD ledger line (A1) and the settlement batch line (A2) drill down; missing-statement and bank receipt drill-downs are A3. A2 shows fee components as reported and does not re-add them. Rows a carrier reported for the waybill that matching did not link to the shipment are not shown. More than 200 linked rows are flagged as truncated rather than paged. The HTTP + PostgreSQL suite was not executed locally.

### Follow-up receipt (2026-12-08)

- `2026-12-08` (`fix/feat-rep-01-drilldown-bind-session-token`): Bound `fetchCodLedgerDrillDown` to the active `SessionScreen` token instead of re-reading `localStorage` on each call, with Chromium Playwright cross-tab token regression coverage.

- UI follow-up: the COD drill-down uses an icon header, shared white sections and semantic amount tiles; source rows stack on narrow screens.
- Source statuses have Vietnamese labels, while the rule identifier and lookup references are available only in technical disclosures. Line numbers and SHA-256 evidence remain available.
- The scoped read, permission gate, integer money, exact-match counting, 200-row truncation and session recovery are unchanged.
