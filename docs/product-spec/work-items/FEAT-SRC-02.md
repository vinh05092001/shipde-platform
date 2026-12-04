# FEAT-SRC-02 — Orders from an OMS/POS are ingested once, with lineage

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SRC-02` |
| Feature ID | `FEAT-SRC-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 40, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reuses the merged `FEAT-SRC-01` orders module (input rules, scope, origin checks, error envelope) and the `TASK-AI-154` orders RLS client. Does not depend on the unmerged `FEAT-IMP-01` raw import branch; D7 leaves the seam. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Ingestion writes many orders with recipient PII and COD money in one call, and a duplicate order becomes a duplicate shipment later. |
| Allowed paths | `apps/api/src/orders/**`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261202190500_feat_src_02_order_ingestion/**`, (B) `apps/web/src/app/orders/ingestions/**`, `apps/web/src/features/order-ingestion/**`, `apps/web/src/tests/order-ingestion.test.ts`, (B2) `apps/web/src/tests/order-ingestion-open.test.ts`, `apps/web/e2e/order-ingestion.interactions.spec.ts`, (B3) `prisma/migrations/20261206120000_feat_src_02_ingestion_history/**`, `apps/api/test-manifest/1765-order-ingestion-history.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-src-02-b3` |
| Pull Request | A1 #734 (merged, branch `feat/feat-src-02-a1`). B #949 (merged, branch `feat/feat-src-02-b`). B2 #960 (merged, branch `feat/feat-src-02-b2`). B3 pending, proposed title `[FEAT-SRC-02] Slice B3: every ingestion batch keeps its row outcomes and can be read back later`. |

## Business outcome

A shop whose orders live in an OMS or POS (Pancake first) sends them to Ship Dễ in batches instead of typing them again. Each order is created once: sending the same order again, after a timeout or a sync restart, returns the order already made, and an order that changed upstream under the same id is flagged instead of silently duplicated or overwritten. Every ingested order records where it came from, so later audit and COD checks can trace it back. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SRC-02: idempotent order ingestion with lineage. FEAT-IMP-01 owns raw immutable import files. |
| [OMS integrations](../docs/05-api-integrations/OMS-BANK-WEBHOOKS.md) | Pancake/OMS adapter: keyed by tenant + source system + source order code, preserve source payload/revision, CSV/XLSX import remains fallback. |
| [Data lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Source order is an OMS/manual approved source. Lineage: raw payload/hash, mapping version, promotion time and actor; no silent partial import, every excluded row has a visible issue. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-IDEM-01: create idempotency is tenant + source order + attempt lineage. No BR-SRC family exists; D2 and D3 decide the rest. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#source-order-and-parcel) and [schema.dbml](../docs/04-data/schema.dbml) | `source_system` MANUAL/PANCAKE/..., `source_order_code` unique within tenant/source, `(tenant_id, source_system, source_order_code)` unique. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "View/create source order": owner, ops manager, order operator A; warehouse S; finance V. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [OpenAPI](../contracts/openapi.yaml) | `/orders` resource group, integer VND, canonical errors with correlation ID. |
| [FEAT-SRC-01](FEAT-SRC-01.md) | Order input rules (D7), write scope (D5), PII (D6), error envelope (D8) and order code uniqueness (D4) are reused unchanged. |

## Preconditions and dependencies

`orders`, `order_items`, `order:view_create`, `OrdersReadService`, `manualOrderInput`, `orderScopes`, `orderWritable`, `inScopeSnapshot` and `OrderErrorFilter` are on `main` from FEAT-SRC-01. `orders.source_type` already defaults to `pancake` and is read back upper-cased as `source_system`. FEAT-IMP-01 (raw files, revisions, staging) is not merged.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — One endpoint, per-row outcomes.** `POST /api/v1/orders/ingestions` takes `{source_system, orders: [{external_order_id, order}]}` with 1–100 rows, where `order` is FEAT-SRC-01's `SourceOrderInput`. A processed batch returns 200 with `CREATED`, `REPLAYED` or `REJECTED` for every row (with the error code, the status the row would have had alone, and its fields) and the counts. A malformed envelope (unknown source, no rows, more than 100, unknown key) is a 400 for the request; a malformed row only rejects that row. Text PostgreSQL cannot store (NUL, a lone surrogate) is a row field error, never a failed insert that aborts the batch. Rationale: the data lifecycle forbids silent partial import, and per-row outcomes leave no doubt about what a batch did.
2. **D2 — Idempotency per external id.** A lineage row is unique per `(merchant_id, source_system, external_order_id)` in the database. The same id with the same payload hash returns the order it created (`REPLAYED`); another payload is `REJECTED` with `IDEMPOTENCY_CONFLICT` (409). The OMS spec's upsert of a newer source revision needs order edit with a version check (FEAT-SRC-01 A3) and arrives in A2. The id is the OMS's immutable order id; `order.source_order_code` stays the display code under FEAT-SRC-01 D4 (unique per shop across sources, `DUPLICATE_ORDER_CODE` on a clash). No `Idempotency-Key` header: the external id is the key.
3. **D3 — Payload hash.** SHA-256 of the parsed input (FEAT-SRC-01 parser) in Unicode NFC, without trimming. Key order and composed versus decomposed letters are not a change; any value change is.
4. **D4 — One snapshot.** Permission, scopes, existing lineage, active warehouses and branches, taken codes, every row decision, every insert and the audit row run in one repeatable-read transaction after `lockAndAuthorizeActor`. A unique violation from a concurrent batch rolls the whole batch back and retries once in a new snapshot, where the colliding rows become replays or conflicts; a second collision returns 409 `INGESTION_CONFLICT` (retryable).
5. **D5 — Access and scope.** Requires `order:view_create`, as manual creation. Each new row needs an active warehouse (and optional branch) of the shop inside the write scope (FEAT-SRC-01 D5): a foreign or inactive origin is a row field error, an origin outside scope is a row `SCOPE_FORBIDDEN`. A known id is checked against its stored order's origin before replay or conflict. Ingestion stores resolved row ids, so they compare directly with granted ids. Empty scope reaches nothing; PLATFORM_ADMIN is refused.
6. **D6 — Lineage and PII.** `order_ingestions` holds source system, external id, payload hash, channel, mapping version, batch id, row number, actor and time, bound to its order by `(order_id, merchant_id)`. The raw payload is not stored: it holds recipient PII, and private raw storage belongs to FEAT-IMP-01. One `ORDER_INGEST` audit row per batch holds counts and created order ids only, and not the client's correlation id: an OMS may correlate by a recipient phone. The server-generated batch id (also in the response) links the audit row to the call. The response returns order ids, not order bodies, so no PII leaves in bulk.
7. **D7 — File import seam.** The service works on an `IngestBatch` (source, channel, parsed rows). FEAT-IMP-01 will feed promoted file rows through it with channel `FILE` and add the source file, revision and row to lineage; the `channel` CHECK widens then. Until then `channel` is `API` only.
8. **D8 — Sources.** PANCAKE, HARAVAN, SAPO and KIOTVIET (explicit list in the contract and a DB CHECK). MANUAL stays on `POST /orders`. A new source is a contract and migration change.
9. **D9 — Shared filter.** `OrderErrorFilter` (all `/orders` routes) writes every error with `res.end` and `Cache-Control: private, no-store`. It passes a canonical payload through only when code and message are strings, retryable is a boolean and next_action, when present, is a string (401 `UNAUTHENTICATED` has none), rebuilding `fields` from their string members. Other HTTP errors map by status (4xx `HTTP_ERROR`, 5xx 503 `SERVICE_UNAVAILABLE`, now declared on every `/orders` operation). A 401 `SESSION_INVALID` from the in-transaction recheck gets `next_action: LOGIN`. Unexpected errors log only `exception.constructor.name` as a structured line and return 500. The response keeps `meta.correlation_id` as the platform sets it, but the log line carries it only when it is a UUID: a client may send another id (even a recipient phone), which is withheld and replaced by a fresh server UUID, since a hash of a phone number is easy to reverse.
10. **D10 — Shared parser hardening (FEAT-SRC-01 `manualOrderInput`).** Applied in the shared parser so `POST /orders` behaves the same: free text with NUL or a lone surrogate is a 400 `INVALID` field error, and an unknown property is reported once as `UNKNOWN_FIELD` on its containing object (`body`, `address`, `orders[i]`, `orders[i].order`), never by its name, since a misconfigured mapping can put personal data in a key.

### Slice B decisions (2026-12-04)

D16–D19 are left for Slice A2 (revision upsert); A3 uses D11–D15 on its own branch.

20. **D20 — Ingestion screen (B).** `/orders/ingestions` ("Nhận đơn từ OMS/POS") is where an operator sends one OMS/POS batch over `ingestOrders` and reviews its result: pick the source system, load an exported `.json` file or paste it (an array of `{external_order_id, order}` rows, or an object with that array under `orders`), send. The result is that call's answer. Batches an automated sync sends are not listed here: rejected rows are not stored (D6), so a history of past batches needs a stored row-outcome read API, deferred to Slice B3.
21. **D21 — Client checks and resend (B).** Before sending, the screen only checks that the text is JSON with 1–100 rows of objects; otherwise nothing is sent and the screen says why. Each order is judged by the server, row by row. One request is in flight at a time. Resending is safe because the external id is the key (D2): rows already created come back `REPLAYED`, so the screen offers "Gửi lại" after an unknown outcome or `INGESTION_CONFLICT`, with no `Idempotency-Key`. The pasted batch holds recipient PII and stays in component memory only: never in `localStorage`, `sessionStorage` or the URL.
22. **D22 — Strict result decoding (B).** A 200 is shown only when it matches `OrderIngestionEnvelope` exactly: known keys, a UUID batch id, the source that was sent, one row per sent row numbered 1..n in order, an order UUID exactly for `CREATED`/`REPLAYED`, an error exactly for `REJECTED`, and counts equal to the rows' tallies. Anything else is the "outcome unknown" state with the correlation id, since resending is safe. A row error shows its code (labelled for VALIDATION_ERROR, SCOPE_FORBIDDEN, IDEMPOTENCY_CONFLICT, DUPLICATE_ORDER_CODE; any other upper-case code verbatim) and each field's path and code. Server messages are never shown, and a field path or code outside a safe character set is dropped.
23. **D23 — Request failure states (B).** 401 signs the session out and offers login; 403 names `order:view_create`; 400 says the batch was refused whole and nothing was stored, with each field's path and code; 409 `INGESTION_CONFLICT` and 413 have their own states; any other status, a network failure or a timeout is "outcome unknown, resend is safe". Every state shows the correlation id from the body or the `x-correlation-id` header.
24. **D24 — Opening an order (B2).** Moved out of B to keep the slice within size; B shows each created or replayed row's order id. A `CREATED` or `REPLAYED` row has "Xem đơn", which reads `getOrder` and shows the code, source, recipient name, phone and address as the API serves them (masked without `pii:unmask`), province, COD, item count and creation time in place. SCR-ORD-01/02 pages are FEAT-SRC-01 Slice B; until they exist the order opens inline, and 401/403/404/other failures each have a state.

### Slice B2 decisions (2026-12-04)

25. **D25 — Reading the order (B2).** "Xem đơn" sends `GET /api/v1/orders/{id}` with the row's order id; one read per row at a time, and closing the row or leaving the screen aborts it. A 200 is shown only when `data` is an object whose `id` is the requested id and whose shown fields have their contract types (code, source, recipient name and phone, address line, province, optional district and ward, integer COD, the items array, a date-time `created_at`, boolean `pii_masked`); other contract fields are not checked, so a later additive field does not break the view. Anything else is "outcome unknown" with the correlation id and a retry. The values are shown exactly as served: the screen never unmasks, and says "đã che" when `pii_masked` is true. 401 signs the session out as on send (D23); 403 names `order:view`, the permission `getOrder` needs; 404 says the order is not found or outside the reader's scope, since the API answers foreign, missing and out-of-scope ids alike; any other status, a network failure or a timeout is "could not load", with a retry. Every state shows the correlation id; server messages are never shown. The order stays in component memory only.

### Slice B3 decisions (2026-12-04)

A3 (open PR #935) uses D11–D15 and AC-07 on its own branch; B3 numbers D26–D29 and AC-11, AC-12 and builds only on `main`.

26. **D26 — Stored row outcomes (B3).** Every processed batch (a 200 from `ingestOrders`) stores one `order_ingestion_batches` row (batch id, source, channel, actor, time and the three counts) and one `order_ingestion_batch_rows` row per sent row (row number, external id or null, outcome, order id for `CREATED`/`REPLAYED`, and for `REJECTED` the error status, code and each field's path and code). They are written in the batch's own snapshot after the audit row, so a batch that rolls back (a 400 envelope, a 409 `INGESTION_CONFLICT`, any failure) stores no history, and a stored batch always matches what its response said. Server messages are not stored: the screen never shows them (D22), and keeping codes only leaves no free text to carry personal data. No raw payload, recipient data or client correlation id is stored (D6). The channel CHECK already admits `FILE` (D7), so file batches from A3 can be stored without another migration.
27. **D27 — History read API (B3).** `GET /api/v1/orders/ingestions` lists the shop's batches newest first (`ingested_at`, then `id`) with `page` (1–100000) and `page_size` (1–50, default 20) and `has_more`, like `listOrders`; each item is the batch without its rows. `GET /api/v1/orders/ingestions/{batch_id}` returns one batch with every row in row order. Unknown, repeated or malformed query keys are a 400 `VALIDATION_ERROR` that echoes no value. Both are sent with `Cache-Control: private, no-store` and no ETag, through the shared `OrderErrorFilter` (D9).
28. **D28 — Who reads which batch (B3).** Both reads need `order:view` and a shop session; PLATFORM_ADMIN is refused. A reader whose scope covers the whole shop (the system Owner, a tenant-wide reader, or wildcard warehouse and branch grants) reads every batch; any other reader reads only the batches they sent, since a batch can mix warehouses and its rejected rows have no stored origin. A batch outside that rule, of another shop or missing is the same 404 `RESOURCE_NOT_FOUND`. The reads take no row locks: the session, user and permissions are read in the same repeatable-read snapshot as the batches (the `listOrders` reader). Order ids in a batch are references only; opening one still goes through `getOrder` and its scope.
29. **D29 — Screen deferred (B3 → B4).** To keep B3 within size, the `/orders/ingestions` history list and batch view on the screen are a later slice (B4) over these two reads. B3 changes no web code.

## Author boundary and scope

In scope (A1): `POST /api/v1/orders/ingestions`, the `order_ingestions` migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: source revision upsert, Pancake pull/webhook adapter, file upload (FEAT-IMP-01), lineage read API, web screen.

In scope (B, AC-SRC-02-08 and AC-SRC-02-09): the `/orders/ingestions` web screen over the merged `ingestOrders` (D20–D23), unit tests for parsing, decoding and failure mapping, and a Playwright interactions spec with stubbed API answers. No API, contract or migration change. Deferred to B2: opening a created order in place over `getOrder` (D24, AC-SRC-02-10). Deferred to B3: a stored row-outcome read API and a history of batches sent by an automated sync.

In scope (B2, AC-SRC-02-10): "Xem đơn" on each `CREATED` or `REPLAYED` row of the result, reading the merged `getOrder` in place (D24, D25); unit tests for the order decoding and failure mapping; interactions tests with stubbed answers. No API, contract or migration change. The SCR-ORD-01/02 order pages stay with FEAT-SRC-01 Slice B.

In scope (B3, AC-SRC-02-11 and AC-SRC-02-12): stored batch and row outcomes written inside the ingestion snapshot (D26), the migration `20261206120000_feat_src_02_ingestion_history`, `listOrderIngestions` and `getOrderIngestion` (D27, D28), OpenAPI and generated contracts, unit tests and an HTTP + PostgreSQL spec. Deferred to B4: the history list and batch view on the `/orders/ingestions` screen (D29).

## Business rules and edge cases

- Tenant comes from the session only; the same external id in two shops is two orders.
- Inside one batch, a repeated id replays the earlier row's order (same payload) or conflicts (another payload), and a repeated code is `DUPLICATE_ORDER_CODE`.
- A replay never re-validates the origin: a warehouse deactivated after ingestion still replays, if the reader's scope covers the stored order.
- `external_order_id` is 1–128 visible ASCII characters; anything else is a row field error and the row reports `external_order_id: null`.

## API, event and data impact

New `ingestOrders` at `/orders/ingestions` with `OrderIngestionInput`, `OrderIngestionEnvelope` and per-row `OrderIngestionRow`. Migration `20261202190500_feat_src_02_order_ingestion` adds `order_ingestions` with CHECKs on source, id shape, hash shape, channel, mapping version and row number. Ingested orders store `source_type` as the lowercase source. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/orders/orders.controller.ts:65` — route, guards and `order:view_create`.
- `apps/api/src/orders/ingest-input.ts:106` — envelope and row parsing; `:56` payload hash; `:31` the `IngestBatch` seam.
- `apps/api/src/orders/ingest-plan.ts:31` — snapshot reads; `:82` row decision; `:116` in-batch memory.
- `apps/api/src/orders/orders.ingest.service.ts:45` — retry on unique violation; `:78` locked snapshot, inserts and masked audit.
- `prisma/schema.prisma:893` — `OrderIngestion`; `prisma/migrations/20261202190500_feat_src_02_order_ingestion/migration.sql` — CHECKs and unique key.
- `docs/product-spec/contracts/openapi.yaml:2737` — `ingestOrders` and `OrderIngestion*` schemas.
- B: `apps/web/src/features/order-ingestion/ingestion-api.ts` — `parseBatch` (D21), `decodeIngestion` and `fieldIssues` (D22), `ingestFailureOf` and `postIngestion` (D23); `OrderIngestionPanel.tsx` — form, single in-flight send, resend and failure states; `IngestionResult.tsx` — counts and row table; route `apps/web/src/app/orders/ingestions/page.tsx`.
- B2: `apps/web/src/features/order-ingestion/order-view-api.ts` — `decodeOrderView`, `orderFailureOf` and `getOrderView` (D25); `OrderView.tsx` — the in-place order and its failure states; `IngestionResult.tsx` — "Xem đơn" per created or replayed row.

- B3: `apps/api/src/orders/ingest-history.ts` — `storeOutcomes` and `storedRow` (D26), `rowOutcome`, `readsEveryBatch` (D28) and `historyQuery` (D27); `apps/api/src/orders/orders.ingest-history.service.ts` — `list` and `detail` in one unlocked snapshot; `orders.ingest.service.ts` stores the outcomes after the audit row; `orders.controller.ts` — `GET ingestions` and `GET ingestions/:batchId`, declared before `:id`; migration `20261206120000_feat_src_02_ingestion_history`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SRC-02-01 | A1. An owner ingests a Pancake batch of two valid rows and one row with fractional COD. | 200 lists CREATED, REJECTED, CREATED with the bad field. Two orders exist, read back as PANCAKE. Each has lineage with source, external id, hash, batch id, row and actor. The audit row holds no phone or address. | integration, HTTP + PostgreSQL |
| AC-SRC-02-02 | A1. The same batch is sent twice at once, then with a changed COD under the same external id. | One order and one lineage row; the two calls report CREATED and REPLAYED with the same order id. The changed payload is REJECTED IDEMPOTENCY_CONFLICT with status 409. Key order and Unicode form do not change the hash. | unit + integration |
| AC-SRC-02-03 | A1. The envelope has an unknown source, no rows, 101 rows or an unknown key; rows have a bad id, a bad field or no order object. | The envelope gets 400 VALIDATION_ERROR and stores nothing. Each bad row is rejected alone with its fields prefixed by its position. | unit |
| AC-SRC-02-04 | A1. Shop B ingests with shop A's warehouse, then with shop A's external id on its own warehouse. Rows repeat an id or a code in one batch. | The foreign warehouse is a row field error. The reused id creates shop B's own order and shop B cannot read shop A's. Repeats replay or get DUPLICATE_ORDER_CODE. | unit + integration |
| AC-SRC-02-05 | A1. No session; a view-only accountant; a warehouse user outside the row's warehouse; a user with empty scope. | 401 and 403 with correlation ID. The out-of-scope rows are REJECTED SCOPE_FORBIDDEN and no order is stored. | unit + integration |
| AC-SRC-02-06 | A2. An external id is re-sent with a newer source revision before shipment. | The order is updated under a version check and lineage keeps both revisions. | integration, HTTP + PostgreSQL |
| AC-SRC-02-07 | A3. A promoted FEAT-IMP-01 file is ingested. | Each row's lineage names the source file, revision and row, through the same idempotency. | integration, HTTP + PostgreSQL |
| AC-SRC-02-08 | B. An operator loads a batch file, picks the source and sends it; the answer has a created, a replayed and a rejected row; then 400, 401, 403, 409 and an off-contract 200 answer. | The screen lists each row's number, external id, outcome, order id or the rejected row's labelled code and fields, the counts, the batch id and the correlation id; each failure has its own state with the correlation id and no server message; nothing PII-bearing is stored in the browser. | e2e, browser + stubbed API (interactions) |
| AC-SRC-02-09 | B. Unit: batch text that is not JSON, has 0 or 101 rows or non-object rows; answers with a missing row, a wrong count, an order id on a rejected row, extra keys or an unsafe field path; each error status. | Nothing is sent for bad text; off-contract answers decode to null; unsafe paths are dropped; statuses map to D23's states. | unit |
| AC-SRC-02-11 | B3. An owner sends a batch with a created, a replayed and a rejected row; then lists batches and opens it; an order operator scoped to one warehouse lists and opens batches; a view-only reader, no session, another shop, a malformed query. | The batch is listed newest first with its counts, and opened it shows every row's outcome, order id or error status, code and field codes, without messages. The scoped operator sees only the batches they sent and gets 404 for the owner's; another shop's batch is 404; 401 and 400 have the canonical envelope; a 400 envelope batch stores nothing. | integration, HTTP + PostgreSQL |
| AC-SRC-02-12 | B3. Unit: query parsing (unknown key, repeated key, out-of-range page and page size), row-outcome mapping to stored rows and back, and the read rule for full-scope and scoped readers. | Bad queries give one 400 without values; a stored row reads back as the response row without its messages; only full-scope readers read every batch. | unit |
| AC-SRC-02-10 | B2. An operator opens a created or replayed row's order from the result; then 401, 403, 404, 503 and an off-contract 200 answer. | The order shows as `getOrder` serves it (masked without `pii:unmask`, with a masked note); 401, 403, 404 and other failures each have a state with the correlation id and no server message; a rejected row has no "Xem đơn". | unit + e2e, browser + stubbed API (interactions) |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | API batch ingestion with per-row idempotency and lineage. AC-01 to AC-05. |
| A2 | Source revision upsert after FEAT-SRC-01 A3 edit. AC-06. |
| A3 | File rows from FEAT-IMP-01 through the `IngestBatch` seam. AC-07. |
| B (`feat/feat-src-02-b`) | `/orders/ingestions` screen: send a batch, review each row's outcome and order id (D20–D23). AC-08, AC-09. |
| B2 (`feat/feat-src-02-b2`) | Open a created order in place over `getOrder` (D24, D25). AC-10. |
| B3 (`feat/feat-src-02-b3`) | Stored row outcomes and the history read API (D26–D28). AC-11, AC-12. |
| B4 | The `/orders/ingestions` screen lists past batches and opens one over the B3 reads (D29). |
| Later | Pancake pull/webhook adapter after OI-003 partner confirmation. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T08 B plan: D20–D24, AC-08 detail, AC-09, register and traceability rows; D24 and AC-10 moved to B2.
- [x] T09 B unit tests (causal RED), screen, interactions spec.
- [ ] T10 B interactions spec in the CI gate; independent review.
- [x] T11 B2 plan: D25, AC-10 detail, register and traceability rows.
- [x] T12 B2 unit tests (causal RED), in-place order view, interactions tests.
- [ ] T13 B2 interactions tests in the CI gate; independent review.
- [x] T14 B3 plan: D26–D29, AC-11, AC-12, register and traceability rows.
- [x] T15 B3 unit tests (causal RED), stored outcomes, read API, migration and contracts.
- [ ] T16 B3 HTTP + PostgreSQL spec in the CI gate; independent review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test.
- [x] Integer VND only (FEAT-SRC-01 parser).
- [x] No PII in lineage, audit or the batch response.
- [x] Additive migration with explicit CHECKs; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/ingest.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/ingest.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SRC-02-02, 03, 04, 05 | `apps/api/src/orders/ingest.unit.spec.ts` | RED (Claude, 2026-12-02): without NFC in the hash, without the stored-origin scope check and without remembering created codes, 1 pass / 3 fail. GREEN: 4 pass / 0 fail. |
| AC-SRC-02-09 (B) | `apps/web/src/tests/order-ingestion.test.ts` (`bun test ./src/tests/order-ingestion.test.ts` in `apps/web`) | RED (Claude, 2026-12-04): with the count tally check and the safe field-path check removed, 3 fail / 3 pass. GREEN: 6 pass / 0 fail. |
| AC-SRC-02-08 (B) | `apps/web/e2e/order-ingestion.interactions.spec.ts` | Written and type-checked, not run by the author (no local browser by rule); runs in the CI interactions job. |
| AC-SRC-02-10 (B2) | `apps/web/src/tests/order-ingestion-open.test.ts` and the B2 tests in `apps/web/e2e/order-ingestion.interactions.spec.ts` | RED (Claude, 2026-12-04): with the requested-id check and the 404 state removed from `order-view-api.ts`, 1 pass / 3 fail. GREEN: 4 pass / 0 fail (`bun test ./src/tests/order-ingestion-open.test.ts` in `apps/web`). Interactions tests written and type-checked, not run by the author (no local browser by rule); they run in the CI interactions job. |
| AC-SRC-02-12, AC-SRC-02-11 (read rule) (B3) | `apps/api/src/orders/ingest-history.unit.spec.ts` (`bun test ./src/orders/ingest-history.unit.spec.ts` in `apps/api`) | RED (Claude, 2026-12-04): with `readsEveryBatch` always true and field messages kept in stored rows, 1 pass / 3 fail. GREEN: 4 pass / 0 fail. |
| AC-SRC-02-11 (B3) | `apps/api/src/orders/ingest-history.supertest.spec.ts` | Written, not run by the author (no local database by rule); listed in test manifest `1765-order-ingestion-history.txt`. |
| AC-SRC-02-01, 02, 04, 05 | `apps/api/src/orders/ingest.supertest.spec.ts` | Written, not run by the author (no local database by rule). Uses `DATABASE_URL`, falls back to the `.env.example` URL only when `GITHUB_ACTIONS=true`, otherwise fails fast. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SRC-02 --file docs/product-spec/work-items/FEAT-SRC-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) pnpm.cmd test:specs
git diff --check origin/main...HEAD
```

## Residual limitations

The B screen shows the result of a batch it sent and opens each created or replayed order in place (B2); B3 stores every batch's row outcomes and serves them over two reads; the screen lists them in B4. No revision upsert: a changed upstream order is flagged, not applied, until A2. Lineage keeps the payload hash, not the payload. `order_ingestions` is merchant-scoped in every query but not under the orders RLS policy. A batch holds up to 100 rows in one transaction.
