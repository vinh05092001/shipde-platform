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
| Allowed paths | `apps/api/src/orders/**`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261202190500_feat_src_02_order_ingestion/**`, (A3) `prisma/migrations/20261205140000_feat_src_02_file_ingestion/**`, the one-entry `RAW_SOURCE_TYPES` widening in `apps/api/src/raw-imports/raw-import-input.ts` (D14), `apps/api/test-manifest/1715-order-file-ingestion.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-src-02-a3` (A1 `feat/feat-src-02-a1`, merged #734) |
| Pull Request | A1 #734 (merged). A3 pending, proposed title `[FEAT-SRC-02] Slice A3: ingest the order rows of a stored source file once per external id, with file, revision and row lineage`. |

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

`orders`, `order_items`, `order:view_create`, `OrdersReadService`, `manualOrderInput`, `orderScopes`, `orderWritable`, `inScopeSnapshot` and `OrderErrorFilter` are on `main` from FEAT-SRC-01. `orders.source_type` already defaults to `pancake` and is read back upper-cased as `source_system`. For A3, FEAT-IMP-01 A1/A2 (immutable `raw_source_files`, content-addressed by SHA-256) and FEAT-IMP-03 A1 (stateless source-order profile) are on `main`; FEAT-IMP-01 A3 (revision chain) and FEAT-IMP-03 A2/A3 (staging, promotion) are not, and A3 does not depend on them (D12).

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
11. **D11 — File channel (A3).** `POST /api/v1/orders/ingestions/files` takes `{source_system, raw_import_id, orders: [{source_row, external_order_id, order}]}` with 1–100 rows: the rows a promotion step took from one stored source file. Each row goes through the A1 row parser, snapshot, decisions, retry and audit unchanged (D1–D6), with `channel` `FILE`. The server does not re-read the file in A3: no full-order file template exists yet (FEAT-IMP-03 template v1 profiles the reconciliation fields only) and promotion is FEAT-IMP-03 A3, so the caller vouches that each row came from the named record; the server proves the record exists in the shop with that checksum.
12. **D12 — File, revision and row in lineage (A3).** `raw_import_id` must name a `SOURCE_ORDER` raw file of the session shop, read inside the batch snapshot; anything else (foreign, missing, malformed, another source type) is the whole request's 404 `RAW_IMPORT_NOT_FOUND`, and nothing is stored. Each created lineage row stores `raw_source_file_id`, `raw_source_file_sha256` and `source_row`. The checksum is the revision: raw files are immutable and content-addressed (FEAT-IMP-01 D6, D8), so it names the exact bytes; when FEAT-IMP-01 A3's revision chain lands it maps the file id to its revision number with no change here. A DB CHECK requires all three for `FILE` and none for `API`; the file reference is a foreign key with no cascade, so lineage never points at a missing file.
13. **D13 — Same idempotency (A3).** The key stays (shop, source system, external id) whatever the channel: a file row whose id was already ingested, by API or an earlier file, replays on the same payload hash (its lineage stays the first one) and conflicts on another. One file row creates at most one order: `(raw_source_file_id, source_row)` is unique; a row number repeated in the batch is a row field error `DUPLICATE`, and a row number already linked to another external id is REJECTED `SOURCE_ROW_CONFLICT` (409). `source_row` is a data-record number after the header, 1–50 000 (FEAT-IMP-03 D5).
14. **D14 — Raw source type `SOURCE_ORDER` (A3).** FEAT-IMP-01 D3 adds a source type when a feature needs raw retention: `SOURCE_ORDER` joins its closed list (API and DB CHECK). Uploading still needs `reconciliation:import_settlement_bank` (owner, accountant, finance), unchanged; ingesting from a stored file needs only `order:view_create` and reads the record's id, type and checksum, never its bytes or name.
15. **D15 — Audit and response (A3).** The `ORDER_INGEST` audit row also holds `raw_source_file_id` and its checksum (no file name, which may hold personal data). The response adds `raw_import_id` and each row's `source_row` for a file batch; an API batch's response is unchanged.

## Author boundary and scope

In scope (A1): `POST /api/v1/orders/ingestions`, the `order_ingestions` migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: source revision upsert, Pancake pull/webhook adapter, file upload (FEAT-IMP-01), lineage read API, web screen.

In scope (A3, AC-SRC-02-07): `POST /api/v1/orders/ingestions/files` (D11–D15), the additive migration `20261205140000_feat_src_02_file_ingestion` (three nullable lineage columns, channel and consistency CHECKs, file foreign key, unique file row, `SOURCE_ORDER` in the raw file CHECK), OpenAPI and generated contracts, unit tests and an HTTP + PostgreSQL test. Deferred: server-side parsing of the stored file and promotion (FEAT-IMP-03 A2/A3), the revision number from FEAT-IMP-01 A3, A2 revision upsert, the B screen.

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
- A3: `apps/api/src/orders/ingest-file-input.ts` — file envelope, `source_row` and in-batch repeats (D11, D13); `apps/api/src/orders/ingest-plan.ts` `fileRows` — claimed file rows and `SOURCE_ROW_CONFLICT`; `apps/api/src/orders/orders.ingest.service.ts` `sourceFile`/`lineage` — the shop's `SOURCE_ORDER` file read in the snapshot and the file, checksum and row in lineage and audit (D12, D15); `prisma/migrations/20261205140000_feat_src_02_file_ingestion/migration.sql` — columns, CHECKs, composite file key, unique file row, `SOURCE_ORDER` (D14); `ingestOrderFile` in the OpenAPI.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SRC-02-01 | A1. An owner ingests a Pancake batch of two valid rows and one row with fractional COD. | 200 lists CREATED, REJECTED, CREATED with the bad field. Two orders exist, read back as PANCAKE. Each has lineage with source, external id, hash, batch id, row and actor. The audit row holds no phone or address. | integration, HTTP + PostgreSQL |
| AC-SRC-02-02 | A1. The same batch is sent twice at once, then with a changed COD under the same external id. | One order and one lineage row; the two calls report CREATED and REPLAYED with the same order id. The changed payload is REJECTED IDEMPOTENCY_CONFLICT with status 409. Key order and Unicode form do not change the hash. | unit + integration |
| AC-SRC-02-03 | A1. The envelope has an unknown source, no rows, 101 rows or an unknown key; rows have a bad id, a bad field or no order object. | The envelope gets 400 VALIDATION_ERROR and stores nothing. Each bad row is rejected alone with its fields prefixed by its position. | unit |
| AC-SRC-02-04 | A1. Shop B ingests with shop A's warehouse, then with shop A's external id on its own warehouse. Rows repeat an id or a code in one batch. | The foreign warehouse is a row field error. The reused id creates shop B's own order and shop B cannot read shop A's. Repeats replay or get DUPLICATE_ORDER_CODE. | unit + integration |
| AC-SRC-02-05 | A1. No session; a view-only accountant; a warehouse user outside the row's warehouse; a user with empty scope. | 401 and 403 with correlation ID. The out-of-scope rows are REJECTED SCOPE_FORBIDDEN and no order is stored. | unit + integration |
| AC-SRC-02-06 | A2. An external id is re-sent with a newer source revision before shipment. | The order is updated under a version check and lineage keeps both revisions. | integration, HTTP + PostgreSQL |
| AC-SRC-02-07 | A3. An owner ingests rows of a stored `SOURCE_ORDER` file, sends them again, sends a row whose id was ingested by API, repeats a row number, reuses a row number under another id, and names a foreign or a statement file. | Each created row's lineage names the file, its checksum (revision) and the row, with channel FILE; the resend and the API id replay; a changed payload conflicts; the repeated row is a field error, the reused row `SOURCE_ROW_CONFLICT`; the foreign or statement file is 404 `RAW_IMPORT_NOT_FOUND` with nothing stored. | unit + integration, HTTP + PostgreSQL |
| AC-SRC-02-08 | B. An operator reviews an ingestion result. | The screen lists each row's outcome and opens created orders. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | API batch ingestion with per-row idempotency and lineage. AC-01 to AC-05. |
| A2 | Source revision upsert after FEAT-SRC-01 A3 edit. AC-06. |
| A3 (`feat/feat-src-02-a3`) | Rows of a stored FEAT-IMP-01 file through the `IngestBatch` seam with file, checksum and row lineage (D11–D15). AC-07. |
| B | Ingestion result screen. AC-08. |
| Later | Pancake pull/webhook adapter after OI-003 partner confirmation. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A3 plan: D11–D15, AC-07 detail, register and traceability rows.
- [x] T06 A3 unit tests (causal RED), implementation, migration and contracts.
- [ ] T07 A3 supertest in the CI gate; independent review.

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
| AC-SRC-02-07 (A3) | `apps/api/src/orders/ingest-file.unit.spec.ts` | RED (Claude, 2026-12-04): with the claimed-row check removed, "a claimed file row never becomes a second order" fails; with `source_row` dropped from lineage, "lineage names the file, its checksum and the row" fails. GREEN: 4 pass / 0 fail (with the A1 unit spec, 8 pass). |
| AC-SRC-02-07 (A3) | `apps/api/src/orders/ingest-file.supertest.spec.ts` | Written and type-checked, not run by the author (no local database); manifest `apps/api/test-manifest/1715-order-file-ingestion.txt`. |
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

No revision upsert: a changed upstream order is flagged, not applied, until A2. A3 trusts the caller's row numbers and contents (D11) until FEAT-IMP-03 promotion reads the file server-side; uploading a `SOURCE_ORDER` file still needs the statement-import permission (D14). Lineage keeps the payload hash, not the payload. `order_ingestions` is merchant-scoped in every query but not under the orders RLS policy. A batch holds up to 100 rows in one transaction.
