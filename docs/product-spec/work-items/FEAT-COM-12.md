# FEAT-COM-12 — Query indexes for lists and search

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-COM-12 |
| Feature ID | FEAT-COM-12 |
| Status | READY_FOR_CODEX |
| Delivery order | 426 |
| Slice / group | S01 / Shared platform |
| Assigned author | Codex, operator assignment for local delivery |
| Reviewer | Independent cross-family reviewer |
| Branch | feat/feat-com-12-query-indexes-0912 |
| Base / checkout | 4e464159e8dd2c403286187abd871d97f5f6b548 / 1209-pool-found07 |
| Difficulty | L3 |
| Reuse Decision | IN_REPO — existing Prisma migrations and order-list PostgreSQL supertest |
| Allowed paths | prisma/schema.prisma, prisma/migrations/20261209910000_feat_com_12_query_indexes/migration.sql, apps/api/src/orders/orders.list.supertest.spec.ts, apps/api/test-manifest/480-order-list.txt, infra/prod/README.md, this item, FEATURE-DELIVERY-REGISTER.csv, MASTER-FEATURE-CATALOG.md, TRACEABILITY.md |

## Source requirements

The operator approved the candidate review in the storage-scale lane report (§2 P2 list/search, §3 missing indexes) for owner-hosted PostgreSQL 16 with extensions. FEAT-SRC-01 defines order list filters and paging. FEAT-COM-01 defines scoped global search. FEAT-RET-01 defines the expected-return shipment queue. All three queries already enforce their own permissions and shop predicates.

## Decisions

| ID | Index and query |
|---|---|
| D1 | `shipments_merchant_id_created_at_id_idx (merchant_id, created_at DESC, id DESC)` serves the newest-first waybill search. With a fixed shop, a backward scan also supplies the exact oldest-first `created_at, id` order of the expected-return queue and shop-specific poll seeding. The poll claim itself orders by `tracking_poll_states.next_poll_at, shipment_id`. The order list already has `orders_merchant_id_created_at_idx`. |
| D2 | `shipments_order_id_idx (order_id)` narrows the tenant-scoped shipment count used by source-order edit refusal and cancellation sync. The existing shipment primary and merchant keys start with other columns. |
| D3 | `orders_merchant_id_recipient_phone_idx (merchant_id, recipient_phone)` serves the permitted order-list lookup with `IN` over the two normalized phone forms. |
| D4 | `orders_search_trgm_idx` indexes recipient name, order code and recipient phone. The list's name filter emits `ILIKE '%…%'`. Global order search ORs code with name and phone for a reader with PII access. Each OR arm needs a substring-capable index path. A multicolumn GIN with `gin_trgm_ops` on each column supports both the single filter and the complete OR, including the phone's `LIKE`. |
| D5 | `shipments_search_trgm_idx` covers both tracking code and order code in the waybill search's `ILIKE` disjunction. Existing unique B-trees serve exact keys. The owner installs `pg_trgm` before building GIN indexes. Prisma 6 can describe this extension's operator class using `ops: raw("gin_trgm_ops")`. |
| D6 | Omit the proposed `shipment_events(received_at)` index. There is no purge with a received-time range. The timeline filters by shipment and uses receipt time as a tie-breaker after event time. The dashboard's receipt window reads `return_records`. |

## WHERE

- apps/api/src/orders/orders.list.service.ts:48
- apps/api/src/orders/orders.edit.service.ts:113
- apps/api/src/search/search.service.ts:155
- apps/api/src/returns/returns-view.ts:28
- apps/api/src/tracking-poll/poll-store.ts:44
- apps/api/src/tracking/tracking-events.ts:35

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC-COM-12-01 | Five named indexes exist after deploy. Schema and migration agree on keys, directions and operator classes. | PostgreSQL catalog and schema-to-migrations diff |
| AC-COM-12-02 | An authorized recipient-name filter returns the scoped match and its SQL can use the order trigram index. | Order-list HTTP supertest and transaction-local EXPLAIN |
| AC-COM-12-03 | On a large database, an operator can build each index while writes continue, then deploy the same migration. | Production runbook and concurrent prebuild rehearsal |

## Verify & RED

`bun test ./src/orders/orders.list.supertest.spec.ts` from apps/api against the migrated base failed both new checks. The catalog returned zero of five names. EXPLAIN used a merchant B-tree and applied the name predicate as a filter. The existing HTTP test passed.

## Verification

- **Clean deploy.** On disposable PostgreSQL 16.9, `bunx prisma migrate deploy` applied all 149 migrations. The order-list supertest passed 3/3, including the scoped HTTP response and a bitmap index scan on `orders_search_trgm_idx`. The order-list unit spec passed 4/4.
- **Schema drift.** With Prisma 6.19.3, ran `bunx prisma migrate diff --from-schema-datamodel prisma/schema.prisma --to-migrations prisma/migrations --shadow-database-url "$SHADOW_URL" --script` against a disposable shadow database at the base SHA and after adding the migration. The SQL outputs were byte-identical. This preserves pre-existing drift and verifies all five new indexes, including the GIN operator classes. `bunx prisma generate` succeeded.
- **Query plans.** In a rolled-back fixture of 8,192 orders and 8,192 shipments in one shop, EXPLAIN used three GIN scans under BitmapOr for the global order filter and two for waybills. It used the phone B-tree for the exact phone pair, the order-ID B-tree for the shipment count, and a backward scan of the shipment paging index for ascending creation time and ID. These checks demonstrate available plans. Production selection depends on the search term, row distribution and statistics.
- **Concurrent prebuild.** On the migrated base, ran the production runbook in autocommit mode, checked all five definitions and validity flags, then ran `bunx prisma migrate deploy`. All five index OIDs and physical file numbers stayed the same. The same three supertests passed on that database.
- **Repository checks.** Both API `bunx tsgo --noEmit` projects, API `bunx oxlint`, `python docs/product-spec/scripts/validate_docs.py`, strict Work Item validation, `bun scripts/verify-formatting.ts`, the repository secret scan, the staged hardcode guard and `git diff --check` passed.

### Follow-up: in-memory test database (09/12)

The `pg_trgm` extension created by `20261209910000_feat_com_12_query_indexes` was not loaded by the in-memory PGlite database that `TEST_DB=local` uses, so every spec that applies the full migration history failed on main ("extension pg_trgm is not available"). `packages/testkit/src/database.ts` now loads PGlite's bundled `pg_trgm` next to `btree_gist`. Verified with `bun test` in `packages/testkit` (database spec 15/0) and the Viettel Post module/status specs (5/0, 7/0).
