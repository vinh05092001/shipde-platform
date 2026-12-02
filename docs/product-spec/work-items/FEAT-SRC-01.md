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
| Allowed paths | `apps/api/src/orders/**`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `apps/api/src/rbac/rbac.constants.ts` (D5 permission), `apps/api/src/cors.ts` and `apps/api/src/cors.supertest.spec.ts` (Idempotency-Key header), `apps/web/src/components/shell/navigation.ts` (D5 nav visibility), `apps/web/src/components/forms/InviteUserModal.tsx` and `apps/web/src/components/UserManagementTab.tsx` (D10 role label), `prisma/schema.prisma`, `prisma/migrations/20261202170000_feat_src_01_manual_order/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. Slice B adds `apps/web/src/features/orders/source-order/**`, `apps/web/src/app/orders/**`, `apps/web/e2e/source-order.interactions.spec.ts`, `apps/web/e2e/source-order-fixtures.ts`, `apps/web/playwright.interactions.config.ts` (test match only) and `apps/api/src/warehouses/warehouses.service.ts` (D17 Owner list scope only). |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-src-01-b` |
| Pull Request | Slice A1 #715 (merged, branch `feat/feat-src-01-a1`). Slice B pending, proposed title `[FEAT-SRC-01] Order operators type a manual order into SCR-ORD-02 and open it (Slice B)`. |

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
9. **D9 — Test database.** The supertest requires an injected `DATABASE_URL` and has no fallback, so it never writes into a shared development database.
10. **D10 — OPS_CSKH keeps create.** `OPS_CSKH` is the only seeded operations role and already held `order:view_create` before A1; it maps to the matrix's Ops manager row (A), not the CS row (V). Making it view-only would take order creation from every shop's operations staff. The invite label and the Edit User role selector now read "Vận Hành / CSKH (Tạo đơn, ...)" so the inviter sees it grants order creation; a view-only CS user is a shop custom role holding `order:view`.
11. **D11 — Slice B is wired to A1 only.** A2 (list) and A3 (edit, multi-parcel) are not merged, so B ships the create form and the order page for one parcel. List, edit and multi-parcel screens follow their API slices.
12. **D12 — Primary action is "Lưu đơn".** SCR-ORD-02 names "Save and find shipping options", but quotes (FEAT-QTE) do not exist yet. A button that promised options would be a fake primary action, so B saves and opens the order; the quote hand-off joins with FEAT-QTE.
13. **D13 — One key per distinct body.** The form generates a 32-hex Idempotency-Key from `crypto.getRandomValues` (works outside a secure context) and reuses it while the body is unchanged. A retry after a 5xx or no response therefore replays the same order (BR-IDEM-01); any edit, or 409 `IDEMPOTENCY_CONFLICT`, gets a fresh key. The button is disabled while a save is in flight.
14. **D14 — Server field paths are the form's keys.** Values are kept by API path (`recipient.phone`, `parcels[0].weight_gram`), so `error.fields[]` from a 400 marks the same input; paths the form does not render are listed in the summary. `DUPLICATE_ORDER_CODE` marks the code, `SCOPE_FORBIDDEN` marks the warehouse. The client checks only blanks and whole numbers; a dot, comma or space counts as a thousand separator only between full three-digit groups used consistently (`450.000`), so `12,5` or `1.5` is rejected, never read as 125 or 15. Every other rule stays with the API. Each server field error shows a client-owned Vietnamese message chosen by field path; server wording is never displayed. The partial-dimensions error (`parcels[0]`) marks length, width and height invalid and is linked to each by `aria-describedby`. The form is locked while a save is in flight, so returned field paths always describe the rows that were sent. A failure shows the server lookup id from `meta.correlation_id` or, for a non-JSON reply, the `x-correlation-id` header; with no response it shows the browser's request id (a create's Idempotency-Key). No failure clears a value.
15. **D15 — Routes and navigation.** `/orders/new` loads active warehouses (`GET /warehouses?status=active&limit=100`, scope decided by the API) and the form; a saved order opens in place and the address moves to `/orders/{id}` with `history.replaceState`, so a reload reads it back through `GET /orders/{id}`. Navigation shows "Tạo đơn thủ công" to holders of `order:view_create`. Branch selection is not offered in B: the order is stored without a branch, which A1 accepts. The legacy mock `CreateOrderModal` and `/api/orders` route are untouched.
16. **D16 — Stubbed browser suite.** `apps/web/e2e/source-order.interactions.spec.ts` bundles the real components with esbuild and stubs the API through `page.route`, as the carrier catalog suite does; `playwright.interactions.config.ts` now matches both suites. It fails on page or console errors, foreign or failed requests and undeclared HTTP errors. The live-API journey of AC-11 needs a running API and database and stays with the controller gate.
17. **D17 — The system Owner lists every shop warehouse.** A1 treats the system Owner (role OWNER, no custom role) as unscoped for orders, as carrier accounts do, but the warehouse list returned only the stored `warehouse_scopes`, which registration leaves empty. The Owner could then create an order for any warehouse while `/orders/new` listed none and showed the no-warehouse state. The fix is narrow: only `WarehousesService.listWarehouses` (the `GET /warehouses` list the form loads) resolves the system Owner to `*` in their own shop, so the list and the order scope agree. `getActorWarehouseScopes` is unchanged, so warehouse create, update, set-default, deactivate, single read and the onboarding warehouse step keep main's rule that shop config permission alone cannot bypass warehouse scope (onboarding AC, `onboarding.supertest.spec.ts`). An Owner with empty scopes sees the order's sender warehouse by id on the order page when the single read is denied. Every list query still filters by the session's `merchant_id`; an Owner with a custom role and every other user keep exactly their grants. Rejected: widening `getActorWarehouseScopes` for every caller (first review head), which broke that onboarding AC; special-casing the Owner in the web form, which would leave the API list disagreeing with order scope.
18. **D18 — Dirty form and expired session.** The shared screen contract requires a dirty-form navigation warning and draft recovery. B adds the warning: while the form differs from its initial state, closing or reloading the tab triggers the browser prompt and any same-tab link (including shell links) asks first. After a 401 the form offers sign-in in a new tab; the token is read on every request, so the operator signs in there and saves from this tab with nothing retyped. Persisted recovery after the tab is closed is not added here: FEAT-COM-08 D1 rejects browser-only storage (shared terminals, recipient PII), and its closed form registry (D2) lists only `support_request`; an order entry with its capability and field limits is a FEAT-COM-08 "later forms" slice.

## Author boundary and scope

In scope (A1): `POST /api/v1/orders` and `GET /api/v1/orders/{id}`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: list/search page, edit, cancel, multi-parcel, insurance, restricted-goods acknowledgment, canonical address, quotes, web form, import (FEAT-SRC-02).

In scope (B): SCR-ORD-02 create form at `/orders/new` (source code, sender warehouse, recipient, address as typed, item lines, one parcel, COD, fee payer, note), the read-only order page `/orders/{id}`, their loading, empty, error, forbidden, validation and recovery states, and the navigation entry. Out of scope (B): branch picker, list, edit, multi-parcel, insurance, restricted goods, quotes.

## Business rules and edge cases

- Tenant comes from the session only. Warehouse and branch must be active rows of the same shop; a foreign or inactive one is a field error, never a lookup of another shop.
- Every invalid field is reported in one 400 response (`error.fields`), and nothing is stored.
- Foreign, missing, malformed and out-of-scope IDs return the same 404 and write an `ORDER_READ_DENIED` audit row in the reader's shop.
- An order with neither branch nor warehouse (legacy rows) is visible only to tenant-wide readers.

## API, event and data impact

`createOrder` gains a `SourceOrderEnvelope` response, 401/403/409 and a closed `SourceOrderInput` (adds `items`, `branch_id`, `note`; one parcel). New `getOrder` at `/orders/{id}`. Migration `20261202170000_feat_src_01_manual_order` is additive; existing rows are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/orders/orders.controller.ts:34` — routes, SessionGuard + PermissionsGuard, `order:view_create` on POST and `order:view` on GET; `apps/api/src/orders/order-error.filter.ts:10` catch-all envelope.
- `apps/api/src/orders/order-input.ts:109` — closed input parser, field errors, VND and parcel rules.
- `apps/api/src/orders/orders.create.service.ts:83` — keyed create, replay and duplicate handling; `:24` origin and scope check; `:137` locked authorization, insert and masked audit.
- `apps/api/src/orders/orders.read.service.ts:23` — locked permission, scope and PII snapshot, scoped read and denial audit.
- `apps/api/src/orders/order-scope.ts:34` — scopes (owner, code or UUID grants); `:65` read rule; `:75` write rule.
- `apps/api/src/rbac/rbac.constants.ts:53` — `order:view` and role grants.
- `apps/api/src/orders/order-view.ts:13` — contract-typed projection and PII masking.
- `prisma/schema.prisma:739` — `OrderItem`; `prisma/schema.prisma:725` — create key on `Order`.
- `docs/product-spec/contracts/openapi.yaml:2251` — `createOrder`, `getOrder` and `SourceOrderInput`.
- B: `apps/web/src/features/orders/source-order/SourceOrderForm.tsx` — submit, key reuse (D13), save lock and server error mapping (D14); `form-model.ts` — path-keyed values, whole-number rule and body builder; `api.ts` — envelope decoding and lookup ids; `field-messages.ts` — client-owned field messages; `leave-guard.ts` — dirty-form warning (D18); `apps/api/src/warehouses/warehouses.service.ts` — Owner warehouse list scope (D17); `SourceOrderDetail.tsx` — order page and loader; `NewSourceOrder.tsx` — warehouse states and open-after-save; `apps/web/src/components/shell/navigation.ts` — nav entry.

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
| AC-SRC-01-10 | A3. An order is created with several parcels. | Each parcel is stored with its sequence, weight and declared value and read back in order. | integration, HTTP + PostgreSQL |
| AC-SRC-01-11 | B. An operator fills SCR-ORD-02 and saves; a retry follows an unknown outcome. | The connected form creates the order through the API and opens it. An unchanged retry resends the same key; a changed body sends a new one. | e2e, browser + stubbed API; live API in controller gate |
| AC-SRC-01-12 | B. The API rejects some fields, the code, the warehouse scope or the session. | The form marks those fields, says what to do and keeps every entered value. | e2e, browser + stubbed API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Create and read one manual order. AC-01 to AC-07. |
| A2 | Paged, scoped order list with code/recipient/date filters. AC-08. |
| A3 | Edit before shipment with version check; `parcels` table and multi-parcel. AC-09, AC-10. |
| B (`feat/feat-src-01-b`) | SCR-ORD-02 web form and order page wired to A1. AC-11, AC-12. Screens for A2 and A3 follow those slices. |
| Later | Canonical address from FEAT-ADR-01 (BR-ADR-01); restricted goods and duplicate checks with FEAT-SRC-03. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertests (controller gate), cross-family review.
- [x] T05 B form, order page, navigation and decisions D11–D18.
- [x] T06 B interaction suite; causal RED on key reuse and value retention.
- [ ] T07 B live-API journey and cross-family review (controller).

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] Integer VND only; no float money.
- [x] PII masked on read without grant and absent from audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/orders.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.supertest.spec.ts
pnpm --filter @shipde/web test:interactions
```

| AC | Test | Observed |
|---|---|---|
| AC-SRC-01-03, 05, 06 | `apps/api/src/orders/orders.unit.spec.ts` | RED (Claude, 2026-12-02): with the partial-dimension check removed, masking bypassed and the no-dimension scope rule dropped, 0 pass / 3 fail. GREEN: 3 pass / 0 fail. |
| AC-SRC-01-11, 12 | `apps/web/e2e/source-order.interactions.spec.ts` | RED (Claude, 2026-12-02): with a new key on every submit and values reset after a failure, 4 pass / 3 fail. GREEN: 7 pass / 0 fail / 0 skipped; with the carrier suite 24 / 0 / 0. Review round 1 (D14, D17, D18): 10 source-order tests, with the carrier suite 27 / 0 / 0. |
| AC-SRC-01-01, 02, 04, 05, 07 | `apps/api/src/orders/orders.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with `tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.supertest.spec.ts` and an injected `DATABASE_URL`. |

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

Only one parcel per order and no list or edit until A2 and A3. The B form offers no branch, insurance or restricted-goods input and no quote hand-off (D11, D12, D15); the warehouse picker reads at most 100 active warehouses. A draft survives an expired session only while its tab stays open; recovery after the tab is closed waits for an order entry in the FEAT-COM-08 registry (D18). The leave warning does not cover the browser Back button inside the app. Address quality depends on what the user typed until canonical matching lands. `order_items` is merchant-scoped in every query but not yet under the orders RLS policy.
