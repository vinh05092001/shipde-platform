# FEAT-SHP-08 — A shop user lists the shop's shipments, newest first, filtered and within their warehouses

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-08` |
| Feature ID | `FEAT-SHP-08` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 428, S04, Shipment, pickup and labels |
| Dependencies | Merged on main: `FEAT-TRK-04` (single-shipment read, `shipment:track_exceptions`, `readTrackingActor`), `FEAT-RBAC-02` and `FEAT-WH-01` order scopes (`orderScopes`, `listScopeWhere`, `orderOrigins`), `FEAT-SRC-01` order list (Vietnam-day `created_from`/`created_to`), `FEAT-COM-12` index `shipments_merchant_id_created_at_id_idx` and `shipments_search_trgm_idx`. |
| Assigned author | `CLAUDE` (Slices A1 and B, under the Operator's standing authorization of 2026-12-01) |
| Difficulty | `L2` |
| Reuse Decision | IN_REPO — the tracking read actor and permission, the order list scope predicate, origin resolution and day parsing, and the audit-log cursor pattern |
| Risk | MEDIUM. A list leaks across shops or warehouses if scope is not a query predicate, and a cursor that skips rows hides shipments from operators. |
| Allowed paths | A1: `apps/api/src/shipment-list/**`, one import and one module entry in `apps/api/src/app.module.ts`, exports and the shared where type in `apps/api/src/orders/order-list-scope.ts` and `apps/api/src/orders/order-list-input.ts`, `apps/api/test-manifest/2120-shipment-list.txt`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, type aliases in `packages/contracts/src/index.ts`, this Work Item, its register, catalog and TRACEABILITY rows. B: `apps/web/src/features/shipment-list/**`, `apps/web/src/app/shipments/page.tsx`, the `shipment-list` target in `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/shipment-list.test.ts`, `apps/web/e2e/shipment-list.interactions.spec.ts`, the legacy-link case in `apps/web/e2e/app-shell.spec.ts`, and this Work Item. |
| Reviewer | Independent cross-family reviewer at the exact pushed SHA |
| Branch | `feat/feat-shp-08-shipment-list-web` |
| Pull Request | A1: #1463 `[FEAT-SHP-08] Slice A1: list the shop's shipments with cursor paging, filters and warehouse scope (API)`. B: `[FEAT-SHP-08] Slice B: shop users browse, filter and page the shipment list on /shipments` |

## Business outcome

An operator, warehouse keeper or owner can see the shop's shipments as a list (newest first), narrow it by status, carrier, creation day, warehouse or a waybill/order code, and page through it without gaps. Until now only one shipment could be read at a time, by id or by waybill code, so the shipment section (FEAT-COM-01), the dashboard drill-down (FEAT-DASH-01 D10) and bulk label selection (FEAT-LBL-02) had no list to open. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-08 (this item): merchant shipment list. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Track/view exceptions" (`shipment:track_exceptions`), the permission of the single-shipment read. |
| [FEAT-TRK-04](FEAT-TRK-04.md) | D5 one snapshot read; D6 the order read rule on the shipment's own branch and warehouse. |
| [FEAT-SRC-01](FEAT-SRC-01.md) | Order list: scope as a predicate before paging, Vietnam calendar days, literal search. |
| [FEAT-DASH-01](FEAT-DASH-01.md) | D10: the shipment section waits for a shipment list read. |
| [FEAT-LBL-02](FEAT-LBL-02.md) | Selecting shipments for bulk print waits for a shipment list. |
| [FEAT-COM-01](FEAT-COM-01.md) | The shipment section points at the waybill lookup until a list exists. |
| [FEAT-COM-12](FEAT-COM-12.md) | D1/D5: the newest-first and trigram indexes this list uses. |

## Preconditions and dependencies

`shipments` stores `merchant_id`, `branch_id` and `warehouse_id` (an id or a code, as orders do), `current_status`, `carrier_code`, `tracking_code` (upper case, no spaces), `order_code`, `cod_amount` and `created_at` (microseconds). The recipient name is on the source order. All dependencies listed in Control are merged.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01; product decisions delegated, safer option chosen); the Operator may override. No `[NEEDS CLARIFICATION]` remains.

1. **D1 — Route.** `GET /api/v1/shipments` (operationId `listShipments`) beside the contract's `POST /shipments`. Session shop only; platform admins and sessions without a shop are 403. Errors use the /shipments `OrderErrorFilter` envelope. Responses are `private, no-store` with no ETag.
2. **D2 — Cursor paging.** Default 20, maximum 100 (`limit`). Order is `created_at DESC, id DESC`, a total order. `next_cursor` is opaque base64url JSON bound to the shop and every filter value, plus the last row id (the audit-log pattern); a cursor from another shop or other filters, a malformed one, or one naming a row the shop does not hold is 400 `INVALID_CURSOR`. The boundary is compared inside PostgreSQL against the cursor row (Prisma `cursor`), so microsecond times are kept; the cursor row is dropped by id, never by `skip`, so a row that stopped matching the filters since the last page cannot make the next page skip a real row. No total count (a count would scan the whole scoped set on every page).
3. **D3 — Filters.** `status` (canonical stored status), `carrier_code`, `created_from`/`created_to` (Vietnam calendar days, inclusive, as the order list), `warehouse_id` (a warehouse UUID of the shop; it matches shipments storing that warehouse's id or code, as scope does; another shop's or unknown warehouse returns an empty page), `q` (3 to 64 characters; matches the waybill code with spaces removed and upper-cased, or the order code case-insensitively, as a literal substring; `%`, `_` and `\` are refused as in the order list). Filters combine with AND. Unknown, repeated or malformed parameters are one 400 listing every field; values are never echoed.
4. **D4 — Permission and scope.** Same permission as the single-shipment read: `shipment:track_exceptions` (Owner, Ops/CSKH, Warehouse, Finance). Session, user, permissions, scope rows and shipments are read in one RepeatableRead snapshot (`inScopeSnapshot`, `readTrackingActor`). Scope is the order read rule as a query predicate before paging (`listScopeWhere`): the system Owner and `search:tenant_wide` see all (FEAT-WH-01 follow-up); other users see a shipment only when every branch and warehouse it names is granted by their stored scopes, and one naming neither only tenant-wide. Empty scope is an empty page.
5. **D5 — Row summary and PII.** `id`, `tracking_code`, `carrier_code`, `status`, `order_code`, `recipient_name`, `cod_amount` (integer VND), `warehouse_id` (the resolved shop warehouse id, or null when none or unresolved), `created_at`. The recipient name is masked (`N*** V*** A***`, the existing `maskedName`) unless the reader holds `pii:unmask`; no phone, address, credential or raw payload is returned. The status is the stored canonical status; the per-shipment tracking read stays the place for the latest carrier event.
6. **D6 — Read only.** No write, no audit row, no migration; the list uses the FEAT-COM-12 indexes.

## Author boundary and scope

In scope (A1): the list read, validation, cursor, scope, masking, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (B): the `/shipments` web list, its filters in the page address, cursor paging, states, the "Quản lý vận đơn" navigation entry, and selection handed to bulk label print. Out of scope: shipment counts on the dashboard (FEAT-DASH-01 A3), list selection for bulk print (FEAT-LBL-02), saved views and CSV export of shipments.

## Business rules and edge cases

- Session tenant only; a foreign shipment, warehouse or cursor never reaches the result.
- A shipment storing its warehouse by code is filtered and reported by the warehouse id.
- Two shipments created in the same microsecond are ordered by id and both appear exactly once.

## API, event and data impact

New read `GET /api/v1/shipments` returning `ShipmentListResponse`: `data.items[]` (`ShipmentListItem`), `data.next_cursor`, `meta.correlation_id`, `meta.limit`; 400/401/403/500/503 declared. No migration, event or outbox change; existing operations unchanged. `listScopeWhere` now returns a where type that fits orders and shipments; the order list is unchanged.

## WHERE (key files)

- `apps/api/src/shipment-list/shipment-list-query.ts:56` — parameters; `:140` cursor binding.
- `apps/api/src/shipment-list/shipment-list.service.ts:41` — filters; `:62` row summary and masking; `:89` the snapshot read and cursor.
- `apps/api/src/shipment-list/shipment-list.controller.ts:30` — guarded route.
- `apps/api/src/orders/order-list-scope.ts:42` — the shared scope predicate.
- B: `apps/web/src/features/shipment-list/api.ts:106` — client validation; `:149` filters from the address; `:212` closed decoder; `:252` the read and its outcomes.
- B: `apps/web/src/features/shipment-list/useShipmentList.ts:69` — loads, address history and lock; `:178` Tải thêm and the INVALID_CURSOR restart.
- B: `apps/web/src/features/shipment-list/ShipmentListScreen.tsx:129` — states, table and bulk-print selection.
- B: `apps/web/src/app/shipments/page.tsx` — list for `shipment-list` readers, section index for the rest.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-08-01 | A1. The owner lists seven shipments (two created in the same instant) without a limit and with limits 1, 2 and 3; a row stops matching the status filter between two pages; cursors tampered with, from other filters or naming no row of the shop. | Default 20; every shipment exactly once, newest first, ties by id; the next page does not skip the following row; 400 `INVALID_CURSOR`. | unit, integration (HTTP + PostgreSQL) |
| AC-SHP-08-02 | A1. Filters by status, carrier, created day range, warehouse (also a shipment storing the warehouse code), waybill code typed in lower case with a space, and order code; invalid values. | Only matching rows, combined with AND; one 400 listing every invalid field. | unit, integration |
| AC-SHP-08-03 | A1. Another shop's owner lists; the owner filters by another shop's warehouse or searches another shop's waybill; another shop replays the owner's cursor. | Each shop sees only its own shipments; empty pages; 400 `INVALID_CURSOR`. | integration |
| AC-SHP-08-04 | A1. A Warehouse user scoped to warehouse A lists, filters by warehouse B and searches a warehouse-B order. | Only warehouse-A shipments (none naming no warehouse); empty pages; recipient names masked. | integration |
| AC-SHP-08-05 | A1. No session; Accountant (no `shipment:track_exceptions`); a reader without and with `pii:unmask`. | 401; 403; name masked as `N*** V*** A***`, clear with the permission; no phone in the body. | unit, integration |
| AC-SHP-08-06 | B. A shop user opens the shipment list screen. | The list with filters and "Tải thêm" paging; loading, empty, forbidden and failure states with the correlation ID; rows link to the shipment and to bulk label print. | e2e, browser |

## UI states

B. Loading skeleton, empty ("Chưa có vận đơn"), filtered-empty, forbidden (403, the list is hidden), session ended (401, "Đăng nhập lại" signs out only the refused session), refused filter, failure with correlation ID and "Thử lại" (also for an off-contract answer, never partial rows), and "Tải thêm" while `next_cursor` is not null. A failed "Tải thêm" keeps the rows and offers "Thử tải thêm lại"; a refused cursor (400 `INVALID_CURSOR`) reloads from the first page with a notice.

### Slice B decisions

- B1. `/shipments` shows the list to readers with `shipment:track_exceptions` (navigation target `shipment-list`, "Quản lý vận đơn", group "Đơn hàng"). Other readers keep the FEAT-COM-01 section index (label printing, or "Thiếu quyền"). `/?view=shipments` therefore opens the list for them too.
- B2. Filters (`status`, `carrier_code`, `created_from`, `created_to`, `warehouse_id`, `q`) are kept in the page address under the API's names, so reload, Back and a shared link reopen the same list; a malformed address value is dropped, never sent. The client refuses what the API refuses (D3: q 3–64 characters after trimming, no `%`, `_` or `\`; real days; from ≤ to).
- B3. The decoder is closed: any extra key, unknown status or carrier, non-integer or negative COD, more rows than `meta.limit`, a duplicate id, or a cursor on an empty page fails the whole answer.
- B4. Columns: waybill code (link to `/tracking/{code}`), carrier, status (the tracking label map), order code (text: the API gives no order id), recipient (masked by the API), COD (integer VND), created time (Vietnam time), warehouse (name from `GET /api/v1/warehouses`, else the first 8 characters of its id). At 390px the table scrolls inside its card.
- B5. Readers who may print (`shipment:print_handover`) can tick rows and open `/shipments/labels?ids=…` (FEAT-LBL-02, at most 50).

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — List API (`feat/feat-shp-08-shipment-list-api`, #1463) | Guarded read, filters, cursor, scope, masking, OpenAPI. AC-01 through AC-05. |
| B — Web list screen (`feat/feat-shp-08-shipment-list-web`) | `/shipments` list replacing the waybill-lookup landing for list readers (FEAT-COM-01, PR #1460), with row selection for bulk label print (FEAT-LBL-02). The dashboard drill-down link is FEAT-DASH-01 D10's own change. AC-06. |

- [x] T01 — Record D1–D6 and the acceptance matrix.
- [x] T02 — Write the unit and HTTP tests.
- [x] T03 — Implement the route, query, service and contract; tests GREEN.
- [x] T04 — Observe RED on the paging and scope rows by reverting the two safeguards.
- [x] T05 — Slice B: list screen, filters in the address, cursor paging, states, navigation, unit and interaction tests.

## Constitution check

- [x] Tenant and warehouse scope are query predicates in the same snapshot as the permission; foreign rows and cursors never return.
- [x] Permission is checked by the guard and re-read in the snapshot; denials are canonical 401/403.
- [x] Recipient name masked without `pii:unmask`; no phone, address or payload in the response.
- [x] `cod_amount` is the stored integer VND.
- [x] No carrier call, no write.
- [x] Tests at the lowest useful level: unit for parsing, cursor and masking; HTTP + PostgreSQL for paging, filters, isolation and scope.

## Verify & RED

From `apps/api` with `.env` from `.env.example` and a scratch PostgreSQL 16 database: `bun test ./src/shipment-list/shipment-list.supertest.spec.ts` (expected failure signature: `AssertionError` on the expected key order).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SHP-08-01 | `shipment-list.supertest.spec.ts` | RED with Prisma `skip: 1` instead of dropping the cursor row by id: "a row that stops matching" failed. GREEN: pass. |
| AC-SHP-08-04 | `shipment-list.supertest.spec.ts` | RED with the scope predicate replaced by `{}`: the warehouse-scoped test failed. GREEN: pass. |
| AC-SHP-08-01, 02, 05 | `shipment-list.unit.spec.ts` | 5 pass. |
| AC-SHP-08-01…05 | `shipment-list.supertest.spec.ts` | 6 pass. |
| AC-SHP-08-06 | `apps/web/src/tests/shipment-list.test.ts` | 9 pass: query and address mapping, client validation, closed decoder (21 off-contract bodies refused), merge, navigation target. |
| AC-SHP-08-06 | `apps/web/e2e/shipment-list.interactions.spec.ts` | 10 pass: list render (labels, links, VND, Vietnam time, warehouse name or short id), filters to request and address (reload, Back, clear), Tải thêm with failure and retry, INVALID_CURSOR restart, empty, refused filter, off-contract and 500 with Thử lại, 403, 401 sign-out, bulk-print selection, 390px. |

## Verification commands

```sh
bun run contract:check
cd apps/api && bunx tsgo --noEmit && bunx tsgo -p tsconfig.spec.json --noEmit
cd apps/api && bun test ./src/shipment-list/shipment-list.unit.spec.ts
cd apps/api && DATABASE_URL=postgresql://postgres@127.0.0.1:5433/scratch bun test ./src/shipment-list/shipment-list.supertest.spec.ts
cd apps/api && bun test ./src/orders/orders.list.unit.spec.ts ./src/orders/orders.list.supertest.spec.ts
cd apps/web && bunx tsgo --noEmit && bun run test
cd apps/web && bunx playwright test -c playwright.interactions.config.ts shipment-list.interactions
bun tools/factory/style-money-guard.mjs
python docs/product-spec/scripts/validate_docs.py
bun scripts/verify-formatting.ts
```

## Author checklist, review record and receipt

- [x] AC-to-test mapping and local results recorded above and in the PR.
- [ ] An independent reviewer records an exact-head verdict. This document carries no approval.

## Residual limitations

- The list shows the stored status; a carrier event not yet folded into the stored status shows on the shipment's tracking read first. Owner: FEAT-TRK-02 poller; risk LOW.
- No total count and no sort other than newest first (D2). A later slice may add a bounded count if the screen needs one.
- The list cannot link a row to its source order: the API returns the order code, not the order id (D5). Owner: a later A-slice if operators need it; risk LOW.
- The warehouse names come from the first 100 warehouses the reader can list; a shop with more shows short ids for the rest. Risk LOW.
