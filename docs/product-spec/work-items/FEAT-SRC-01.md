# FEAT-SRC-01 — A shop user creates a source order by hand

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SRC-01` |
| Feature ID | `FEAT-SRC-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 39, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-RBAC-01`, `FEAT-RBAC-02` scopes, `FEAT-WH-01` warehouses, `FEAT-ORG-02` branches and the `TASK-AI-154` orders RLS pilot. Does not depend on the in-flight `FEAT-ADR-01` branch. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. An order holds recipient PII and COD money, and is the input to every quote and shipment. |
| Allowed paths | `apps/api/src/orders/**`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `apps/api/src/rbac/rbac.constants.ts` (D5 permission), `apps/api/src/session/session.service.ts` (D11 shared session-validity helper), `apps/api/src/cors.ts` and `apps/api/src/cors.supertest.spec.ts` (Idempotency-Key header), `apps/web/src/components/shell/navigation.ts` (D5 nav visibility), `apps/web/src/components/forms/InviteUserModal.tsx` and `apps/web/src/components/UserManagementTab.tsx` (D10 role label), `prisma/schema.prisma`, `prisma/migrations/20261202170000_feat_src_01_manual_order/**`, `prisma/migrations/20261205130000_feat_src_01_order_version/**` (A3), `apps/api/test-manifest/995-order-edit.txt` (A3), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. Slice B adds `apps/web/src/features/orders/source-order/**`, `apps/web/src/app/orders/**`, `apps/web/e2e/source-order.interactions.spec.ts`, `apps/web/e2e/source-order-fixtures.ts`, `apps/web/playwright.interactions.config.ts` (test match only) and `apps/api/src/warehouses/warehouses.service.ts` (D22 Owner list scope only). |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-src-01-b` |
| Pull Request | A1 #715, A2 #776 and A3 #908 merged. Slice B #745. |

## Business outcome

An order operator whose order did not come from an OMS types it in once: sender warehouse, recipient, address, items, one parcel, COD, fee payer and a note. The order is saved for the shop and can be opened again with exactly what was entered, so the next step (shipping options) starts from a real record. A double click or a network retry never creates a second order. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-ORD-02](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ord-02-source-order-form)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SRC-01: sender, recipient, items, parcel, COD, payer and notes. FEAT-SRC-02 owns import, FEAT-SRC-03 owns validation of restricted goods and duplicates. |
| [Glossary](../docs/00-control/GLOSSARY.md) | A source order is received from OMS/POS or created manually. A shipment is linked to a source order. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "View/create source order": owner, ops manager, order operator A; CS and finance V; warehouse S; Ship Dễ operator S. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-IDEM-01 (key lineage per tenant and source order), BR-ADR-01 (canonical address confirmation, deferred here). |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#source-order-and-parcel) and [schema.dbml](../docs/04-data/schema.dbml) | source_system, source_order_code unique within tenant, expected_cod_vnd ≥ 0, fee_payer SHOP/RECIPIENT/OTHER, weight_gram > 0, declared_value_vnd ≥ 0, address line is PII. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | WAREHOUSE originates SOURCE_ORDER; SOURCE_ORDER contains ORDER_ITEM and packs PARCEL. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [OpenAPI](../contracts/openapi.yaml) | `/orders` resource group, integer VND, Idempotency-Key on commands, canonical errors with correlation ID. `createOrder` and `SourceOrderInput` already existed without a response. |
| [SCR-ORD-02](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ord-02-source-order-form) | Sections of the form; validation never clears entered data. |

## Preconditions and dependencies

`prisma/schema.prisma` already has `Order` (`orders`), read by search (FEAT-COM-01) and support context checks (FEAT-SUP-01) and protected by the TASK-AI-154 RLS policy. `order:view_create` was a seeded permission held by OWNER, OPS_CSKH, WAREHOUSE and ACCOUNTANT; A1 adds the view-only `order:view` (D5). Warehouses and branches carry `status`; users carry `store_scopes` and `warehouse_scopes`.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Reuse `orders`.** The existing `Order` model is the source order. A1 adds nullable columns (`recipient_district`, `recipient_ward`, `fee_payer`, `note`, `created_by`, `create_idempotency_key`, `create_request_hash`) and an `order_items` table bound to its order by a composite `(order_id, merchant_id)` key. Mapping: `source_type='manual'` → `source_system=MANUAL`, `order_code` → `source_order_code`, `cod_amount` → `expected_cod_vnd`, `declared_weight_g`/`dimensions`/`item_value` → the single parcel. Rationale: search, support and RLS already use this table; a second order table would split them. A `parcels` table arrives with multi-parcel (A3).
2. **D2 — Address as entered.** Line, ward, district and province are stored as typed. No canonical matching and no dependency on the in-flight FEAT-ADR-01 branch. BR-ADR-01 confirmation joins in a later slice.
3. **D3 — Idempotency.** The key (16–128 chars) is stored on the order, unique per shop, with no expiry: the key names that order (BR-IDEM-01). The hash covers the parsed input, so key order or padding outside the address is not a conflict; the address is hashed as typed (D2). Same key and body returns the order (201); another body returns 409 `IDEMPOTENCY_CONFLICT`. Concurrency is resolved by the unique index (P2002 → replay), not a shop-wide lock.
4. **D4 — Order code.** The existing `(merchant_id, order_code)` unique index applies across sources; a taken code returns 409 `DUPLICATE_ORDER_CODE`. Similarity and duplicate warnings are FEAT-SRC-03.
5. **D5 — Access.** RBAC matrix "View/create source order" gives finance V, so A1 adds the seeded view-only `order:view` (contracts `ORDER_VIEW`). GET requires `order:view`; POST requires `order:view_create`. OWNER holds both; OPS_CSKH (ops manager A) and WAREHOUSE (S) hold both; ACCOUNTANT drops `order:view_create` for `order:view`; FINANCE gains `order:view`. The guard checks first, then each route rechecks the permission, scopes and PII grant from one `lockAndAuthorizeActor` snapshot in a transaction, so a revocation after the guard is honoured. A create (or replay) reads its own order back under `order:view_create`. Read scope follows search: warehouse and optional branch must be granted or wildcarded, and `search:tenant_wide` widens reads only. Write scope comes only from warehouse (and branch) grants, never from `search:tenant_wide`. The system Owner (no custom role) is unscoped, as for carrier accounts. A warehouse or branch grant may be a UUID or a code (FEAT-WH-01, `branches.service` scope check); each grant reaches the granted row by its id and its code, so an order storing either form matches. Matching follows the warehouse access policy (`warehouseScopeMatch`, `hasWarehouseAccess`) and is never case-insensitive: only a canonical lowercase UUID value is compared with granted ids, and every value is compared exactly with granted codes, so a code shaped like another row's UUID cannot reach that row. `order:view` is appended last to the seeded permissions, because seeded permission ids derive from array position and existing ids must never move. PLATFORM_ADMIN is refused; consented support access belongs to FEAT-SUP. Custom roles need `order:view` to read orders. `FINANCE` is not a `RoleEnum` value and the resolver reads a custom role only from the user's own shop, so a finance user is a shop custom role holding `order:view` (as FEAT-ORG-01 provisions finance); the global `FINANCE` system role stays a template with `order:view`; the web navigation accepts either order permission.
6. **D6 — PII.** The reader without `pii:unmask` gets a masked phone and `***` for the address line. Audit rows hold order facts only (warehouse, branch, counts, VND amounts, payer, correlation), never recipient data.
7. **D7 — A1 input.** Exactly one parcel (contract `maxItems: 1`), fee payer required, items carry name, optional SKU and quantity 1–9999, no item price (declared value is parcel-level). Money is a non-negative JS safe integer in VND.
8. **D8 — Error envelope.** `OrderErrorFilter` catches everything, and an app-wide `OrderBodyErrorFilter` (APP_FILTER) gives `/api/v1/orders` the same envelope for malformed JSON, which the body parser rejects before routing (400 `VALIDATION_ERROR`, field `body`), an oversized body (413 `PAYLOAD_TOO_LARGE`) and an unsupported charset or encoding (415 `UNSUPPORTED_MEDIA_TYPE`); the path match is case-insensitive like Express routing; other paths keep Nest's default handling: HTTP errors go through the shared `SupportExceptionFilter` (guard errors keep `meta.correlation_id`), and any other failure becomes 500 `INTERNAL_ERROR` with `meta.correlation_id` and no internal detail. The API CORS policy now allows the `Idempotency-Key` request header, so the browser can send it.
9. **D9 — Test database.** The supertest requires an injected `DATABASE_URL` and has no fallback, so it never writes into a shared development database. Before any setup it throws `[FAIL_CLOSED]` unless the URL parses as `postgres:`/`postgresql:` with a host and a database name; `GITHUB_ACTIONS` grants no fallback (A2 review).
10. **D10 — OPS_CSKH keeps create.** `OPS_CSKH` is the only seeded operations role and already held `order:view_create` before A1; it maps to the matrix's Ops manager row (A), not the CS row (V). Making it view-only would take order creation from every shop's operations staff. The invite label and the Edit User role selector now read "Vận Hành / CSKH (Tạo đơn, ...)" so the inviter sees it grants order creation; a view-only CS user is a shop custom role holding `order:view`.

### Slice A2 decisions (2026-12-02)

11. **D11 — Read-only authorization.** `GET /orders` reads the session, user, permissions, scopes and order rows with ordinary reads inside one repeatable-read transaction. It takes none of the `lockAndAuthorizeActor` row locks, which on a read path queue every shop's readers behind role edits and can deadlock with role deletion. The session read applies every rule the guard applies (ACTIVE, `expires_at`, and the 30-day inactivity limit on `last_active_at` through the exported `isSessionExpired` of `session.service.ts`, so the limit is defined once); a session that became invalid after the guard returns 401 `SESSION_INVALID` with `next_action: LOGIN`; a user who left the shop, was disabled or lost `order:view` gets 403. A database failure inside the read is a retryable 503 `SERVICE_UNAVAILABLE`.
12. **D12 — Scope before paging.** The D5 read rule becomes a query predicate (`order-list-scope.ts`): for each scope dimension the accepted stored values are the granted rows' ids and codes, minus any code equal to another shop row's id (that value resolves to the other row, as in `orderOrigin`); a wildcard grant drops the dimension; an order with neither branch nor warehouse needs tenant-wide read. Paging runs on the filtered query, so a page is never short of visible rows. Empty scope answers an empty page without reading orders.
13. **D13 — Filters.** `source_order_code` is exact and case-sensitive (the `(merchant_id, order_code)` unique index; codes may contain `_`, a LIKE wildcard, so prefix search is deferred). `recipient_phone` is at most 32 characters as sent (the OpenAPI `maxLength`), then exact after removing spaces, dots and dashes, and matches both the `0…` and `+84…` forms. It requires `pii:unmask`: without it the request is 403 `FORBIDDEN`, because a match next to a visible order code would confirm a masked number (A2 review). 403 rather than ignoring the filter, so a caller never mistakes an unfiltered page for a filtered one, and rather than 400, because the input is valid and only the permission is missing. `recipient_name` is a case-insensitive part of the name, 2–255 code points, trimmed and NFC-normalised; `%`, `_` and backslash are rejected so the match is literal whatever the driver escapes. `created_from` and `created_to` are calendar days (YYYY-MM-DD, years 0001–9999 as the contract states, round-trip checked so 2026-02-30 and year 0000 fail; the year is set with `setUTCFullYear` because `Date.UTC` maps years 0–99 into the 1900s) in Vietnam time (UTC+07:00), both inclusive. Unknown, repeated (array) or malformed parameters return one 400 `VALIDATION_ERROR` listing every bad field, without echoing values.
14. **D14 — Page shape.** `page` 1–100000 (default 1), `page_size` 1–200 (default 50, the shared `PageSize`). Order is `created_at` desc then `id` desc, a total order, so over an unchanged set of orders pages never repeat or skip a row. Pages are offsets (the FEAT-COM-02 D2 convention for lists; cursor paging stays with append-only streams): an order created or deleted between two requests shifts later pages, so a row can repeat or be skipped. The contract says so and promises consistent pages only while the matching set is unchanged; no filter freezes it (`created_to` still admits orders created later that day) (A2 review rounds 1–2; the guarantee was limited rather than adding cursor paging). `meta` holds `correlation_id`, `page`, `page_size` and `has_more` (one extra row is read instead of a count). Rows are `SourceOrderSummary`: no items, parcel or address line; the phone is masked without `pii:unmask` (D6). The list is sent with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 is produced.
15. **D15 — Error filter.** `OrderErrorFilter` now writes every `/orders` error with `res.end` and `private, no-store` (no ETag), passes a payload through only when `code` and `message` are strings, `retryable` is a boolean and `next_action` is a string if present, rebuilds a passed payload from its known members only (`fields` entries keep only string `field`, `code` and `message`; other members are dropped, so submitted data cannot ride along), adds `next_action: LOGIN` to a 401 `SESSION_INVALID` that lacks it (thrown by `lockAndAuthorizeActor` on the A1 routes), maps any other HTTP error to `HTTP_ERROR` without free text while keeping its own status (A1 behaviour: a 502 stays 502, retryable for 5xx; only the Nest body text is no longer echoed), and logs unhandled failures with `console.error(formatStructuredLog(...))` naming only the error class, because production runs Nest with `logger: false`. The logged correlation id is the request's only when it is a UUID, otherwise `withheld:<fresh UUID>`, since a client-sent id may hold a phone number; the response's `meta.correlation_id` is unchanged. Non-HTTP failures stay 500 `INTERNAL_ERROR` (D8). Merged with FEAT-SRC-02 (main `e04e24cc`), which rewrote the same filter in parallel: the shared filter now follows FEAT-SRC-02 D9, so a non-canonical 5xx HTTP error becomes 503 `SERVICE_UNAVAILABLE` (declared on every `/orders` operation, `listOrders` included) instead of keeping its own status, and a malformed `fields` entry is dropped rather than voiding the payload; the other D15 rules are unchanged.

### Slice B decisions

16. **D16 — Slice B uses the merged create and read APIs.** The operator must affirm the prohibited-goods declaration required by FEAT-SRC-03 D10 before saving. B covers one parcel and the order detail. List, edit and multi-parcel screens are separate slices.
17. **D17 — Primary action is "Lưu đơn".** SCR-ORD-02 names "Save and find shipping options", but handing off to quotes belongs to a later UI slice. A button that promised options would be a fake primary action, so B saves and opens the order; the quote hand-off joins with FEAT-QTE.
18. **D18 — One key per distinct body.** The form generates a 32-hex Idempotency-Key from `crypto.getRandomValues` (works outside a secure context) and reuses it while the body is unchanged. A retry after a 5xx or no response therefore replays the same order (BR-IDEM-01); any edit, or 409 `IDEMPOTENCY_CONFLICT`, gets a fresh key. The button is disabled while a save is in flight.
19. **D19 — Server field paths are the form's keys.** Values are kept by API path (`recipient.phone`, `parcels[0].weight_gram`), so `error.fields[]` from a 400 marks the same input; paths the form does not render are listed in the summary. `DUPLICATE_ORDER_CODE` marks the code, `SCOPE_FORBIDDEN` marks the warehouse. The client checks only blanks and whole numbers; a dot, comma or space counts as a thousand separator only between full three-digit groups used consistently (`450.000`), so `12,5` or `1.5` is rejected, never read as 125 or 15. Every other rule stays with the API. Each server field error shows a client-owned Vietnamese message chosen by field path; server wording is never displayed. The partial-dimensions error (`parcels[0]`) marks length, width and height invalid and is linked to each by `aria-describedby`. The form is locked while a save is in flight, so returned field paths always describe the rows that were sent. A failure shows the server lookup id from `meta.correlation_id` or, for a non-JSON reply, the `x-correlation-id` header; with no response it shows the browser's request id (a create's Idempotency-Key). No failure clears a value.
20. **D20 — Routes and navigation.** `/orders/new` loads active warehouses (`GET /warehouses?status=active&limit=100`, scope decided by the API) and the form; a saved order opens in place and the address moves to `/orders/{id}` with `history.replaceState`, so a reload reads it back through `GET /orders/{id}`. Navigation shows "Tạo đơn thủ công" to holders of `order:view_create`. Branch selection is not offered in B: the order is stored without a branch, which A1 accepts. The legacy mock `CreateOrderModal` and `/api/orders` route are untouched.
21. **D21 — Stubbed browser suite.** `apps/web/e2e/source-order.interactions.spec.ts` bundles the real components with esbuild and stubs the API through `page.route`, as the carrier catalog suite does; `playwright.interactions.config.ts` automatically discovers both suites. It fails on page or console errors, foreign or failed requests and undeclared HTTP errors. The controller gate covers the live API journey. The delivery check below also exercised it against a private database.
22. **D22 — The system Owner lists every shop warehouse.** A1 treats the system Owner (role OWNER, no custom role) as unscoped for orders, as carrier accounts do, but the warehouse list returned only the stored `warehouse_scopes`, which registration leaves empty. The Owner could then create an order for any warehouse while `/orders/new` listed none and showed the no-warehouse state. The fix is narrow: only `WarehousesService.listWarehouses` (the `GET /warehouses` list the form loads) resolves the system Owner to `*` in their own shop, so the list and the order scope agree. `getActorWarehouseScopes` is unchanged, so warehouse create, update, set-default, deactivate, single read and the onboarding warehouse step keep main's rule that shop config permission alone cannot bypass warehouse scope (onboarding AC, `onboarding.supertest.spec.ts`). An Owner with empty scopes sees the order's sender warehouse by id on the order page when the single read is denied. Every list query still filters by the session's `merchant_id`; an Owner with a custom role and every other user keep exactly their grants. Rejected: widening `getActorWarehouseScopes` for every caller (first review head), which broke that onboarding AC; special-casing the Owner in the web form, which would leave the API list disagreeing with order scope.
    Superseded (09/12) by the FEAT-WH-01 follow-up "the shop owner is shop-wide" (PR #1454): `getActorWarehouseScopes` now resolves the system owner (role OWNER, no custom role, read from the database) to `*` in their own shop for warehouse list, single read, create, update, set default and deactivate, plus the onboarding warehouse step and the warehouse export that reuse it. An owner with a custom role and every other user keep exactly their stored grants, and every query still filters by the session's `merchant_id`. The onboarding case that needed the strict rule now uses a non-owner holding `iam:shop_config` through a custom role.
23. **D23 — Dirty form and expired session.** The shared screen contract requires a dirty-form navigation warning and draft recovery. B adds the warning: while the form differs from its initial state, closing or reloading the tab triggers the browser prompt and any same-tab link (including shell links) asks first. After a 401 the form offers sign-in in a new tab; the token is read on every request, so the operator signs in there and saves from this tab with nothing retyped. Persisted recovery after the tab is closed is not added here: FEAT-COM-08 D1 rejects browser-only storage (shared terminals, recipient PII), and its closed form registry (D2) lists only `support_request`; an order entry with its capability and field limits is a FEAT-COM-08 "later forms" slice.

### Slice A3 decisions (2026-12-04)

Numbered from D24 because the in-flight Slice B branch (`feat/feat-src-01-b`) uses D16–D23.

24. **D24 — Edit is a full replacement.** `PATCH /api/v1/orders/{id}` takes every `SourceOrderCreateInput` field plus `version`, parsed by the same reader as create (D7, one parcel), so every invalid field is reported in one 400 and nothing changes. The prohibited-goods acknowledgement (FEAT-SRC-03 D10) must be given again and is re-stamped with the editor and time; the address is matched again against the active reference (FEAT-ADR-01 D12). `source_order_code` may change; a code taken by another order is 409 `DUPLICATE_ORDER_CODE` (D4). The create key and hash are not touched. The body goes through the global JSON parser with the `/orders` envelope of D8, as `POST /orders` does, so no route-scoped reader is added.
25. **D25 — Version check.** `orders.version` (integer, default 1, so existing rows start at 1) is returned on every order read. An edit claims the row with `UPDATE … WHERE id, merchant_id, version = :version`; when no row moved, the edit is 409 `VERSION_CONFLICT` with `current_version` (the version read in the same snapshot) and nothing changes. A saved edit increments the version by one and sets `updated_by` and `updated_at`. No Idempotency-Key: a retried edit that already committed gets `VERSION_CONFLICT` with the new version, and the client reloads (as FEAT-SHP-01 drafts do). `OrderErrorFilter` now passes an integer `current_version` through.
26. **D26 — Only before shipment, only manual orders.** An order with a shipment row, or with a shipment draft that is not released (`CREATE_FAILED`, `DISCARDED`), is 409 `ORDER_NOT_EDITABLE`: the draft or shipment already holds the parcel and recipient, and the open draft is discarded first. Orders ingested from an OMS (FEAT-SRC-02) are 409 `ORDER_NOT_EDITABLE` too, since the OMS stays their source of truth. Shipment and draft creation do not lock the order row, so an edit racing the first draft of the same order can still commit (residual limit).
27. **D27 — Edit access.** `order:view_create` at the guard and again in the locked `lockAndAuthorizeActor` snapshot. A foreign, missing, malformed or out-of-read-scope id is the same 404 as a read, with an `ORDER_EDIT_DENIED` audit row in the editor's shop. An order the editor can read but whose current origin is outside the write scope is 403 `SCOPE_FORBIDDEN`; the new warehouse and branch are checked as on create (active, same shop, in write scope).
28. **D28 — Masked audit.** One `ORDER_UPDATE` audit row per saved edit holds `before` and `after` order facts (code, warehouse, branch, item count, weight, declared value, COD, payer, version) and `changed`, the names of every changed field. Recipient name, phone, address and note appear only by name in `changed`, never by value (D6).
29. **D29 — Sender warehouse preselection (UI QA round 2, F-4, 2026-12-10).** `/orders/new` preselected the shop default warehouse (`is_default`) even after the user saved a personal default warehouse in the profile (FEAT-PRO-01 `default_warehouse_id`, "operational defaults"). The page now reads `GET /me/preferences` next to the warehouse list and preselects the profile default when it is in the listed warehouses, else the shop default, else the first listed (`pickSenderWarehouse` in `form-model.ts`). The preference read is optional: its failure or a default outside the list falls back silently and never blocks the form; the API still decides scope on save. Evidence: `form-model.test.ts` (selection order) and `source-order.interactions.spec.ts` "the sender warehouse starts at the profile default, else the shop default" (profile default chosen; a failed preference read falls back to the shop default).

30. **D30 — Order detail presentation (owner design follow-up, 2026-12-10).** The saved and reopened order use one header with the existing permission-gated draft action and responsive sections for recipient, origin, parcel, payment and recorded milestones. Only a synchronized shipping status is shown as a shipment outcome. Unresolved warehouses use a Vietnamese placeholder. Lookup references remain available under “Chi tiết kỹ thuật”. Additional allowed path: `apps/web/src/features/shipment-drafts/OrderDraftEntry.tsx` (header presentation and lookup disclosure only). AC-SRC-01-06/11 evidence: `source-order.interactions.spec.ts` covers the saved header, payment, masked detail and lookup disclosure; the shipment draft order-entry suite covers grants and idempotency. Rendered detail at 390/1440 px: one/two columns, 16/24 px gutters, no horizontal overflow and zero axe violations.

## Author boundary and scope

In scope (A1): `POST /api/v1/orders` and `GET /api/v1/orders/{id}`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (A2): `GET /api/v1/orders` (paged, scoped, filtered), its contract and tests; no schema change. In scope (A3): `PATCH /api/v1/orders/{id}` with the version check, the `version`/`updated_by`/`updated_at` columns, `version` on order reads, its contract and tests. Out of scope (A3): multi-parcel and the `parcels` table (Slice A4, AC-10). Out of scope: prefix or full-text search, caller-chosen sort, a total count, edit, cancel, multi-parcel, insurance, restricted-goods acknowledgment, canonical address, quotes, web form, import (FEAT-SRC-02).

In scope (B): SCR-ORD-02 create form at `/orders/new` (source code, sender warehouse, recipient, address as typed, item lines, the required goods declaration, one parcel, COD, fee payer, note), the read-only order page `/orders/{id}`, their loading, empty, error, forbidden, validation and recovery states, and the navigation entry. Out of scope (B): branch picker, list, edit, multi-parcel, insurance, carrier-specific restrictions, quotes.

## Business rules and edge cases

- Tenant comes from the session only. Warehouse and branch must be active rows of the same shop; a foreign or inactive one is a field error, never a lookup of another shop.
- Every invalid field is reported in one 400 response (`error.fields`), and nothing is stored.
- Foreign, missing, malformed and out-of-scope IDs return the same 404 and write an `ORDER_READ_DENIED` audit row in the reader's shop.
- An order with neither branch nor warehouse (legacy rows) is visible only to tenant-wide readers.

## API, event and data impact

`createOrder` gains a `SourceOrderEnvelope` response, 401/403/409 and a closed `SourceOrderInput` (adds `items`, `branch_id`, `note`; one parcel). New `getOrder` at `/orders/{id}`. A2 fills the `listOrders` stub with filters, `SourceOrderListResponse` and `SourceOrderSummary`. Migration `20261202170000_feat_src_01_manual_order` is additive; existing rows are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/orders/orders.list.service.ts:20` — A2 non-locking actor read; the scoped, paged list in one snapshot follows.
- `apps/api/src/orders/order-list-scope.ts:35` — A2 scope predicate; `apps/api/src/orders/order-list-input.ts:53` — A2 query parser.
- `apps/api/src/orders/orders.controller.ts:38` — routes (A2 adds the list at `:67`), SessionGuard + PermissionsGuard, `order:view_create` on POST and `order:view` on GET; `apps/api/src/orders/order-error.filter.ts:40` catch-all envelope.
- `apps/api/src/orders/order-input.ts:109` — closed input parser, field errors, VND and parcel rules.
- `apps/api/src/orders/orders.create.service.ts:83` — keyed create, replay and duplicate handling; `:24` origin and scope check; `:137` locked authorization, insert and masked audit.
- `apps/api/src/orders/orders.read.service.ts:23` — locked permission, scope and PII snapshot, scoped read and denial audit.
- `apps/api/src/orders/order-scope.ts:34` — scopes (owner, code or UUID grants); `:65` read rule; `:75` write rule.
- `apps/api/src/rbac/rbac.constants.ts:53` — `order:view` and role grants.
- `apps/api/src/orders/order-view.ts:13` — contract-typed projection and PII masking.
- `prisma/schema.prisma:739` — `OrderItem`; `prisma/schema.prisma:725` — create key on `Order`.
- `docs/product-spec/contracts/openapi.yaml:2251` — `createOrder`, `getOrder` and `SourceOrderInput`.
- A3: `apps/api/src/orders/orders.edit.service.ts` — locked edit, scope, refusal, claim, items and audit; `order-edit-input.ts` — edit body, `editRefusal` and `VERSION_CONFLICT`; `order-edit-audit.ts` — masked before/after and changed fields; `orders.create.service.ts` `orderFields` — columns shared by create and edit; `prisma/migrations/20261205130000_feat_src_01_order_version` — `version`, `updated_by`, `updated_at`.
- B: `apps/web/src/features/orders/source-order/SourceOrderForm.tsx` — submit, key reuse (D18), save lock and server error mapping (D19); `form-model.ts` — path-keyed values, whole-number rule and body builder; `api.ts` — envelope decoding and lookup ids; `field-messages.ts` — client-owned field messages; `leave-guard.ts` — dirty-form warning (D23); `apps/api/src/warehouses/warehouses.service.ts` — Owner warehouse list scope (D22); `SourceOrderDetail.tsx` — order page and loader; `NewSourceOrder.tsx` — warehouse states and open-after-save; `apps/web/src/components/shell/navigation.ts` — nav entry.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SRC-01-01 | A1. An owner POSTs a valid order with two items, one parcel with dimensions, COD, payer and note, then GETs it. | 201 and 200 return the same order: MANUAL, the entered code and address, items in line order, integer VND. The audit row holds no phone or address. | integration, HTTP + PostgreSQL |
| AC-SRC-01-02 | A1. Two concurrent POSTs share one key and body; the key is reused with a changed body; a POST has no key. | Both concurrent calls return 201 with one order and one row. The changed body gets 409 IDEMPOTENCY_CONFLICT; the keyless call gets 400. | integration, HTTP + PostgreSQL |
| AC-SRC-01-03 | A1. A body has a missing phone, fractional COD, zero quantity, partial dimensions, negative declared value, an unknown payer and an unknown field. | 400 VALIDATION_ERROR lists every invalid field at once and stores nothing. A valid body keeps the address exactly as typed. | unit + integration |
| AC-SRC-01-04 | A1. Shop B reads shop A's order ID and posts an order with shop A's warehouse. | The read returns 404 RESOURCE_NOT_FOUND with correlation ID and a denial audit in shop B. The post returns a warehouse_id field error. Shop B has no order. | integration, HTTP + PostgreSQL |
| AC-SRC-01-05 | A1. No session; a role without order permissions; a user granted W1 by code creates and reads on W2 and W1; accountant and finance users scoped to W1. | 401, then 403. The scoped user gets 403 SCOPE_FORBIDDEN on W2 create and 404 on W2 read, and creates and reads on W1. Finance roles read W1 but get 403 on create. Tenant-wide search never grants a write. Empty scope reaches nothing. | unit + integration |
| AC-SRC-01-06 | A1. A reader without pii:unmask and one with it open the same order. | Without the grant the phone is masked and the address line is ***, with pii_masked true. With it both appear as entered. | unit, projection |
| AC-SRC-01-07 | A1. A second order reuses a taken source_order_code under a new key. | 409 DUPLICATE_ORDER_CODE and still one order with that code. | integration, HTTP + PostgreSQL |
| AC-SRC-01-08 | A2. A scoped user lists orders with paging and filters. | The page contains only the shop's orders inside the user's scope, newest first, with a bounded page size. | integration, HTTP + PostgreSQL |
| AC-SRC-01-09 | A3. An order is edited with a stale version, then with the current one. | The stale edit returns 409; the current edit saves and audits a masked before/after. | integration, HTTP + PostgreSQL |
| AC-SRC-01-10 | A4. An order is created with several parcels. | Each parcel is stored with its sequence, weight and declared value and read back in order. | integration, HTTP + PostgreSQL |
| AC-SRC-01-11 | B. An operator fills SCR-ORD-02 and saves; a retry follows an unknown outcome. | The connected form creates the order through the API and opens it. An unchanged retry resends the same key; a changed body sends a new one. | e2e, browser + stubbed API; live API in controller gate |
| AC-SRC-01-12 | B. The API rejects some fields, the code, the warehouse scope or the session. | The form marks those fields, says what to do and keeps every entered value. | e2e, browser + stubbed API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (#715, merged) | Create and read one manual order. AC-01 to AC-07. |
| A2 (#776, merged) | Paged, scoped order list with code/recipient/date filters. AC-08. |
| A3 (#908, merged) | Edit before shipment with version check. AC-09. |
| A4 | `parcels` table and multi-parcel create and read. AC-10. Split from A3 to keep each slice under the size limit. |
| B (`feat/feat-src-01-b`) | SCR-ORD-02 web form and order page wired to A1. AC-11, AC-12. |
| B follow-up | SCR-ORD-02 sends the confirmed FEAT-ADR-01 candidate with the entered recipient address (BR-ADR-01). |
| Later | Remaining restricted goods and duplicate checks with FEAT-SRC-03. |

### SCR-ORD-02 address confirmation follow-up

FEAT-ADR-01 D8 and D12 govern the optional preview and the create payload. Scope extends Slice B to `apps/web/src/features/addresses/AddressNormalizeField.tsx`, its preview client `api.ts` and `apps/web/e2e/source-order-address.responsive.spec.ts`. The picker owns the three administrative inputs. All three remain required on order save. A matched preview or an explicitly confirmed radio choice supplies the reference version and codes. Editing an administrative field clears the selection. A stale or rejected choice requires another check or a corrected address. Unchecked and unmatched text can use the existing manual create path.

For a two-tier release, create preserves district text and matches province and ward. After a district miss, the order picker can preview those two levels and use the returned choices only when the reference version agrees and each ward is directly under the province. The create transaction rechecks the choice after authorization and origin validation.

Verification on base `beb33cdc2` for AC-SRC-01-11/12 and AC-ADR-01-09:

| Directory | Command | Result |
|---|---|---|
| `apps/web` | `bun test ./src/tests/address-normalize.test.tsx ./src/features/orders/source-order/form-model.test.ts ./src/features/orders/source-order/preview-order-address.test.ts` | 7 passed. The two form-model tests first failed against the original body builder. |
| `apps/api` | `bun test ./src/addresses/canonical-address.unit.spec.ts ./src/addresses/canonical-address.lock-order.unit.spec.ts ./src/orders/orders.unit.spec.ts` | 14 passed, including address preservation, scoped access, and reference changes while waiting for a write. |
| `apps/web` | `bun run test:interactions source-order.interactions.spec.ts --workers=1` | 11 passed. Covers save rejection, choice, stale version and retry through the form. |
| `apps/web` | `bun run test:a11y source-order-address.responsive.spec.ts --workers=1` | 2 passed after a successful 8-task production build. Chromium exercised the route against synthetic responses, passed Axe on the picker, and recorded visually checked screenshots at 390 × 844 and 1440 × 900. UI audit passed. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertests (controller gate), cross-family review.
- [x] T05 A2 decisions D11–D15, list endpoint, contract, unit tests with causal RED.
- [ ] T06 A2 isolated PostgreSQL run of `orders.list.supertest.spec.ts`, cross-family review.
- [x] T10 A3 decisions D24–D28, edit endpoint, migration, contract, unit tests.
- [ ] T11 A3 isolated PostgreSQL run of `orders.edit.supertest.spec.ts`, cross-family review.
- [x] T12 B form, order page, navigation and decisions D16–D23.
- [x] T13 B interaction suite; causal RED on key reuse and value retention.
- [ ] T14 B controller verification and cross-family review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] Integer VND only; no float money.
- [x] PII masked on read without grant and absent from audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/orders.unit.spec.ts src/orders/orders.list.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.supertest.spec.ts src/orders/orders.list.supertest.spec.ts
(cd apps/web && bun run test:interactions source-order.interactions.spec.ts --workers=1)
```

| AC | Test | Observed |
|---|---|---|
| AC-SRC-01-03, 05, 06 | `apps/api/src/orders/orders.unit.spec.ts` | RED (Claude, 2026-12-02): with the partial-dimension check removed, masking bypassed and the no-dimension scope rule dropped, 0 pass / 3 fail. GREEN: 3 pass / 0 fail. |
| AC-SRC-01-11, 12 | `apps/web/e2e/source-order.interactions.spec.ts` | RED (Claude, 2026-12-02): with a new key on every submit and values reset after a failure, 4 pass / 3 fail. GREEN: 7 pass / 0 fail / 0 skipped; with the carrier suite 24 / 0 / 0. Review round 1 (D14, D17, D18): 10 source-order tests, with the carrier suite 27 / 0 / 0. |
| AC-SRC-01-01, 02, 04, 05, 07 | `apps/api/src/orders/orders.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with `tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.supertest.spec.ts` and an injected `DATABASE_URL`. |
| AC-SRC-01-08 | `apps/api/src/orders/orders.list.unit.spec.ts` | RED (Claude, 2026-12-02): with empty scope answered as unrestricted, the shadowed-code exclusion removed and the day end moved to its start, 2 pass / 2 fail; with the phone mask bypassed, 3 pass / 1 fail. GREEN: 4 pass / 0 fail. |
| AC-SRC-01-08 | `apps/api/src/orders/orders.list.supertest.spec.ts` | Written, not run by the author (no local database by rule). Covers a W1 scope granted by code over id- and code-stored orders, newest-first paging with `has_more`, each filter, the phone filter refused (403) without `pii:unmask`, masking, owner and cross-shop reads, empty scope, 400 and 401 envelopes, no-store and no ETag. Fails closed before setup without an injected PostgreSQL URL (checked locally with `GITHUB_ACTIONS=true` and no `DATABASE_URL`, a `mysql:` URL and a URL without a database). |
| AC-SRC-01-08 | Review fixes, throwaway checks (Claude, 2026-12-02) | Against the reviewed head and then the fix: a 31-day idle session read 200 then 401 `SESSION_INVALID` `LOGIN`; a phone filter without `pii:unmask` 200 then 403; `created_from=0099-12-01` rejected then accepted; a 35-character spaced phone accepted then rejected; an extra `value` in a `fields` entry echoed then dropped; `BadGatewayException` 503 then 502; `SESSION_INVALID` without `next_action` then with `LOGIN`; a non-UUID correlation id logged verbatim then `withheld:`. |
| AC-SRC-01-08 | Review round 2 fixes, throwaway checks (Claude, 2026-12-02) | Session guard clock: a session expiring 50 ms into a 100 ms lookup was rejected and marked `EXPIRED` at `0e29d74c` (0 pass / 1 fail), accepted with `now` read before the lookup again (1 pass / 0 fail). Paging: the OpenAPI description, the generated contract and D14 now promise consistent pages only over an unchanged matching set; the offset implementation is unchanged. |

| AC-SRC-01-09 | `apps/api/src/orders/orders.edit.unit.spec.ts` | RED (Claude, 2026-12-04): with `current_version` dropped by the filter, version 0 accepted and raw jsonb dimensions compared, 0 pass / 3 fail. GREEN: 3 pass / 0 fail. |
| AC-SRC-01-09 | `apps/api/src/orders/orders.edit.supertest.spec.ts` | Written, not run by the author (no local database by rule). Covers create at version 1, an edit at version 1 saved as version 2, the same edit again 409 `VERSION_CONFLICT` with `current_version` 2 and nothing changed, the `ORDER_UPDATE` audit with no recipient value, a cross-shop edit 404 with `ORDER_EDIT_DENIED`, a missing version 400 and an ingested order 409 `ORDER_NOT_EDITABLE`. Manifest `apps/api/test-manifest/995-order-edit.txt`. |

## Slice B remerge verification

On base `7be1a01caed916ddc3b32013e8c2705d17454dde` the native Chromium interaction run passed 10 of 10 with one worker. The signed-in operator saved one order through the merged API (HTTP 201) and reopened the persisted detail on reload against private PostgreSQL. Both existing malformed notification destinations reached the shared 404. The registered branch remains `feat/feat-src-01-b`.

The UI audit scanned 15 files with zero violations. Signed-in captures of `/orders/new` at 1440×900 and 390×844 showed zero horizontal overflow. The screenshot command returned 1 on both captures for the main shell’s logout button inside a closed account menu. Slice B2 replaced the raw empty-warehouse anchor in `NewSourceOrder.tsx` with Next.js `Link` (`source-order.interactions.spec.ts` 10/10 PASS, 0 oxlint errors).

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd lint:style-money
pnpm.cmd typecheck
pnpm.cmd --filter @shipde/web test:interactions
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SRC-01 --file docs/product-spec/work-items/FEAT-SRC-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) pnpm.cmd test:specs
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.supertest.spec.ts
git diff --check origin/main...HEAD
```

## Residual limitations

Only one parcel per order until A4. An edit can race the first shipment draft of the same order (D26). The A2 list has no total count, no prefix code search and no caller-chosen sort; a name stored in another Unicode form than NFC may not match the name filter. The B form offers no branch picker or insurance and no quote hand-off (D16, D17, D20); the warehouse picker reads at most 100 active warehouses. A draft survives an expired session only while its tab stays open; recovery after the tab is closed waits for an order entry in the FEAT-COM-08 registry (D23). The leave warning does not cover the browser Back button inside the app. `order_items` is merchant-scoped in every query but not yet under the orders RLS policy.

## Follow-up: order form and detail presentation (2026-12-10)
- Manual creation uses the shared page header and section cards; warehouse states put lookup references behind a disclosure.
- The detail uses semantic payment tiles; request data, permissions, focus and form behavior stay unchanged.

UAT follow-up (2026-12-11): a new manual order now starts "Bên trả phí" at the shop profile's default payer when it maps to an existing option, the same way the default warehouse is preselected. The field stays required, a user's choice is never overwritten, and saved orders keep their recorded payer. `source-order-payer.interactions.spec.ts` covers prefill, no default and user choice; it failed before the change. The carrier settings route also gains its `<main>` landmark like branches and warehouses.
