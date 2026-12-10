# FEAT-IMP-03 — Import source orders as canonical fields with quality metrics

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-03` |
| Feature ID | `FEAT-IMP-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 91, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`FEAT-RBAC-01`), the `order:view_create` permission and `OrderErrorFilter` of `FEAT-SRC-01`, and the shared CSV reader of the import framework (`FEAT-COM-04` A1a). Does not depend on the unmerged `FEAT-IMP-01` raw file register (PR #748) or on `FEAT-SRC-02` A3. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B source-order CSV profiling and staging UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. The file holds the expected COD a shop will later reconcile against carrier statements; a rounded amount or a silently dropped row would distort that, and the file carries recipient data that must not leak back into responses or logs. A1 stores nothing; A2 stores the file, every row and an audit row per shop. |
| Allowed paths | `apps/api/src/source-order-imports/**`, one import line in `apps/api/src/app.module.ts`, the reader registration in `apps/api/src/body-parsers.ts`, opt-in `parseCsv` options in `apps/api/src/imports/imports.parser.ts` (rounds 3–5, defaults unchanged), `apps/api/test-manifest/810-source-order-import.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. A2 adds: one migration `prisma/migrations/20261206170000_feat_imp_03_source_order_imports/`, the two models and the `Merchant` back-relations in `prisma/schema.prisma`, and `apps/api/test-manifest/811-source-order-staging.txt`. Slice B adds `apps/web/src/features/source-order-imports/**`, `apps/web/src/app/orders/source-imports/page.tsx`, `apps/web/src/tests/source-order-imports.test.ts`, and `apps/web/e2e/source-order-imports.interactions.spec.ts`. Permission gate (09/12) adds `apps/web/e2e/source-order-imports-gate.interactions.spec.ts`. Import copy (10/12) adds `apps/web/src/components/ui/FilePicker.tsx` and `apps/web/src/lib/labels/source-order-imports.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-imp-03-b-source-order-imports-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main `acd992120` |
| Pull Request | A1 #864 merged (`feat/feat-imp-03-a1`); A2 merged (`feat/feat-imp-03-a2`); B pending, proposed title `[FEAT-IMP-03] Slice B: source-order CSV profiling and staging UI (/orders/source-imports)` |

## Business outcome

A shop exports its orders from an OMS, POS or spreadsheet and, before anything enters Ship Dễ, sees whether the file can serve as the source-order side of reconciliation: which canonical fields it carries, how complete each one is, which rows are blocked and why, and the expected COD total it represents in whole VND. A file that is not the template is refused whole; a file with a bad row is reported as blocked, never partly accepted. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-IMPORT-01 Data sources](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-IMP-03: source order import, canonical fields and quality metrics. FEAT-IMP-01 owns raw immutable files; FEAT-IMP-02 blocking vs non-blocking errors, no silent loss. |
| [Data lifecycle and imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | "Required source-order fields": carrier/account and waybill if a shipment exists, source order ID, expected COD, delivery status with status_as_of, dates, declared weight, payer, declared value. Lifecycle VALIDATING → BLOCKED/STAGED; missing keys block; optional absence only marks dependent checks data-incomplete; every excluded row has a visible issue. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-02: missing data affects only dependent checks (warnings, not errors). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | "Shipment" states used for `delivery_status`; "Import and audit run" for the later STAGED/BLOCKED record. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "View/create source order": owner, ops manager, order operator A; warehouse S. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [OpenAPI](../contracts/openapi.yaml) | `/imports` resource group (upload, validation, staging, promotion); canonical errors with correlation ID; integer VND. |
| [FEAT-SRC-02](FEAT-SRC-02.md) | Creating orders from OMS data (and later from files, its A3) stays there; this item profiles and, later, stages the reconciliation snapshot. |

## Preconditions and dependencies

`parseCsv` (FEAT-COM-04), `order:view_create`, `OrderErrorFilter`, `SessionGuard`, `PermissionsGuard`, `normalizeCarrierCode` and the route-scoped body reader pattern (`applyBodyParsers`) are on `main`. The FEAT-COM-04 `imports` tables are built for branch master data behind `iam:shop_config`; FEAT-IMP-01 (raw file register) is an open PR. A1 therefore needs no table.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 profiles, it does not store.** `POST /api/v1/imports/source-orders/profile` reads the file, checks every row and returns the profile. No file, row, revision or audit row is written, so a BLOCKED file can never reach a snapshot. Staging with lineage on the FEAT-IMP-01 raw file (revision, row, raw hash, mapping version) is A2; promotion and supersede are A3.
2. **D2 — Access.** `order:view_create` behind `SessionGuard` and `PermissionsGuard`, as source-order creation. A missing session gets 401, and a session without its own shop, a platform admin or a role without the permission gets 403, before the file is looked at: the body reader only records a body problem, which the route answers after these checks (round 1). The profile reads no shop data, so it needs no warehouse scope or in-transaction re-read; scope applies when rows are staged and promoted.
3. **D3 — Template v1.** Columns by exact name in any letter case (an unnamed header column is an unknown column, round 1): `source_order_id` and `expected_cod_vnd` (both required), `carrier_code`, `waybill`, `delivery_status`, `status_as_of`, `created_on`, `delivered_on`, `declared_weight_g`, `declared_value_vnd`, `fee_payer`. OMS-specific layouts become mapping versions later. The response carries `template_version: 1`.
4. **D4 — Cell rules.** ERROR: a missing required value; a present value that fails its format — `source_order_id` 1–128 visible ASCII; money 0–9 999 999 999 whole VND without sign, separator, decimal point or leading zero (`1.5`, `1,000` are errors, never rounded); `carrier_code` a catalog code or alias through `normalizeCarrierCode`, then a membership check (the alias map is a plain object); `waybill` 1–64 of letters, digits, `.`, `_`, `-` in any position; `delivery_status` a shipment state after creation; `status_as_of` RFC 3339 with offset (any number of fractional digits, `T`/`Z` in either case), a real calendar date and second < 60; dates `YYYY-MM-DD` that survive a calendar round trip for every four-digit year, 0000–0099 included; weight 1–9 999 999 g; `fee_payer` SHOP/RECIPIENT/OTHER. Dependent ERRORs: once a shipment exists (the row has a waybill, `delivery_status`, `status_as_of` or `delivered_on`), a missing `carrier_code` or `waybill` is `REQUIRED` (DATA-LIFECYCLE-IMPORTS "Carrier/account and waybill if shipment exists", round 1); a status without `status_as_of`. WARNING `DATA_INCOMPLETE` (BR-AUD-02): DELIVERED without `delivered_on`. A repeated `source_order_id`, compared as written whether valid or not, is an ERROR (`DUPLICATE`) on every later row; a populated cell beyond the header is `EXTRA_CELLS`; empty trailing cells are not, also past the parser's 10 000-field limit (round 3).
5. **D5 — File errors vs row issues.** An unreadable CSV (bad quoting, including a quote that does not open its field such as `A, "1"` (round 3), more than 50 000 records, blank records included as they are in row numbers (round 4), and a final `""` record without a trailing newline among them (round 5)), an unknown (unnamed included), duplicate (any letter case) or missing required column, or no data row is 400 `VALIDATION_ERROR` with one `content` field code, because no row can be read reliably; unknown columns are refused, not ignored, so a misspelt required column is never silently missing. Column names and cell values are never echoed.
6. **D6 — Metrics.** Per field: `column_present`, `filled`, `missing`, `invalid`. Rows: total, valid (no issue), warning-only, error. `expected_cod_total_vnd` sums the valid COD cells; 50 000 rows of at most ten digits stay below 2^53, and a total that is not a safe integer fails closed with 500. `blocked` is true when any row has an ERROR. The first 200 issues in row order are listed with `issue_count` and `issues_truncated`; an issue is `{row, field, code, severity}`.
7. **D7 — Transport.** The body is the CSV itself (`text/csv`, optional `charset=utf-8`), read by a route-scoped reader registered in `applyBodyParsers` before the global JSON parser, so no JSON number or duplicate key question arises. The reader consumes the whole body before handing over, because body-parser 2 ignores `_body` and skips only a finished request (round 2: the global JSON and urlencoded parsers must never see a body still streaming, so malformed JSON cannot answer 400 before 401/403/415). It records a declared or streamed size above `MAX_IMPORT_FILE_SIZE_BYTES` (413, also when the type is wrong too: streamed bytes are counted for every body, round 3), any other media type or a compressed body (415) and invalid UTF-8 (400); after the access checks the route answers it in the canonical envelope with `meta.correlation_id`. An oversized body is drained without being kept. The response includes the SHA-256 and size of the exact bytes, so a later upload can be matched to its profile.
8. **D8 — Errors.** The merged `OrderErrorFilter` (catch-all, `res.end`, `Cache-Control: private, no-store`, rebuilt `fields`, 401 `SESSION_INVALID` with `next_action: LOGIN`, class-name-only structured log with a withheld non-UUID correlation id) is reused unchanged. The 200 answer is also `private, no-store`.

### Slice A2 decisions (2026-12-04)

9. **D9 — A2 stages, it does not promote.** `POST /api/v1/imports/source-orders?file_name=…` takes the same `text/csv` body through the same route-scoped reader (D7, now registered on this exact path as well) and profiles it with the A1 rules. A file-level problem (D5) is refused whole and stores nothing. Otherwise one revision is stored with every data row: `BLOCKED` when any row has an ERROR, else `STAGED` (DATA-LIFECYCLE-IMPORTS VALIDATING → BLOCKED/STAGED). Nothing reaches a source-order snapshot until A3 promotes a STAGED revision.
10. **D10 — Lineage.** The revision keeps a per-shop revision number, the sanitized file name, size, SHA-256 and private storage path of the exact bytes, `mapping_version` (template version 1), `normalization_version` 1, the row counts, the expected COD total (BIGINT, whole VND) and the A1 profile as computed at staging (no cell value or column name is in it). Each row keeps its row number (blank records counted, as in A1), status `VALID`/`WARNING`/`ERROR`, `raw_payload` (the template cells as written, keyed by the header as written), `raw_sha256` of that payload, the canonical values that passed D4 (`source_order_id`, `expected_cod_vnd`, `carrier_code`, `waybill`, `delivery_status` as columns, all of them in `canonical`) and its issues. A populated cell beyond the header is an `EXTRA_CELLS` ERROR and is not copied into the row; it stays only in the stored file. Rows are written in chunks of 1 000.
11. **D11 — Raw file.** The FEAT-IMP-01 raw register accepts only `CARRIER_STATEMENT` and `BANK_STATEMENT`; widening it belongs to FEAT-IMP-01. As FEAT-IMP-04 and FEAT-IMP-05 do, the revision keeps its own private object and checksum; A3 links the FEAT-IMP-01 raw file of the same checksum when one is held, as FEAT-IMP-05 A3 does at promotion.
12. **D12 — Same-bytes replay.** The same shop sending the same SHA-256 again gets 200 with the stored revision unchanged, whatever the file name: no new revision, row, object or audit row. A first upload gets 201. A lock on the shop row (`FOR NO KEY UPDATE`, READ COMMITTED) serializes revision numbers and replay; a unique-key race still lost is 409 `CONFLICT`, retryable, and the uncommitted object is discarded. Identical bytes in another shop are a separate revision of that shop: every read and write filters on the session's `merchant_id`.
13. **D13 — Access and file checks.** As D2: `order:view_create`, a shop session, platform admin 403, all before the body is looked at; the actor is re-read under lock (`lockAndAuthorizeActor`). A warehouse user may stage: template v1 carries no warehouse, so the revision is shop-wide and warehouse scope applies at promotion (A3). `file_name` is required, reduced to its final segment and sanitized as FEAT-IMP-01 does, and must end in `.csv` (400 `file_name` `REQUIRED` or `INVALID_FILE_TYPE`). The shared `checkFile` scans the bytes and fails closed (503) when scanning is off. A U+0000 character is 400 `content` `INVALID_ENCODING`, because PostgreSQL text cannot hold it. Storage failure is 503 `STORAGE_UNAVAILABLE`, retryable, and nothing is committed.
14. **D14 — Audit and response.** One audit row per new revision, `source_order_import.staged` or `.blocked`, with the revision, size, checksum, versions, counts and COD total; no file name, cell value or column name; the correlation id only when it is a UUID. The response is the revision without `merchant_id` and storage path, with its stored profile, `private, no-store`, in the D8 error envelope.


## Author boundary

Claude authors the plan, Slice A1 and Slice A2. Codex reviews independently. No change to the FEAT-COM-04 imports module except three opt-in `parseCsv` options (`strictQuotes`, `populatedOverflowOnly`, round 3; `countBlankRecords`, round 4) whose defaults leave its behaviour unchanged; no change to the orders module, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Profile (merged, #864) | Stateless profile endpoint, template v1, contract, AC-01…04. About 400 production lines including the OpenAPI schemas. |
| A2 — Stage with lineage (this branch) | Store the profiled file as a STAGED/BLOCKED revision with its rows, raw hash, mapping and normalization versions (D9–D14); same-hash replay; audit row. AC-05. Reading a stored revision and its rows, and the link to a FEAT-IMP-01 raw file (D11), move to A3. |
| A3 — Promote and supersede | Promote a STAGED revision into the source-order snapshot used by reconciliation; a newer revision supersedes; scope per warehouse. AC-06. |
| B — SCR-IMPORT-01 source-order screen (`/orders/source-imports`, this branch) | Upload/paste `text/csv`, run stateless profiling (`POST /imports/source-orders/profile`) and revision staging (`POST /imports/source-orders?file_name=...`), show field completeness, expected COD total in whole VND, issues, and 401/403/413/415/500 states (`AC-IMP-03-07`). |

## In scope

A1: `POST /api/v1/imports/source-orders/profile`, its route-scoped CSV reader, OpenAPI and generated contract types, unit tests and an HTTP + PostgreSQL test.

A2: `POST /api/v1/imports/source-orders` (stage), tables `source_order_imports` and `source_order_import_rows`, the reader on the staging path, OpenAPI and contract types, unit tests and an HTTP + PostgreSQL test.

## Out of scope

After A2: reading a stored revision or its rows, promotion and supersede (A3), OMS-specific mappings and XLSX, matching to existing orders or shipments, the screen, and creating orders from a file (FEAT-SRC-02 A3).

## Business rules and edge cases

- The tenant comes only from the session; nothing is read from or written to any shop.
- Blank records are skipped by the shared reader; row numbers count data records after the header, blank ones included.
- A UTF-8 byte order mark is accepted; cells are trimmed by the shared reader.
- A file with only warnings is not blocked; one ERROR row blocks the whole file.

## Constitution check

- [x] Tenant scope: no query reads or writes shop data; the shop comes only from the session.
- [x] RBAC & permissions: session, permission guard and a shop-session check on the route; 401 and 403 tested.
- [x] Audit & sensitive data: no cell value or column name in responses or logs; nothing is stored, so no audit row (D1).
- [x] VND integer arithmetic: whole VND cells only, safe-integer total, never rounded.
- [x] Carrier reconciliation: not applicable, no carrier call.
- [x] Tests at the lowest useful level, test-first: unit rows observed RED before the rule they cover.

## UI states

Slice B (`/orders/source-imports`) implements CSV file picker/paste, stateless profiling (`200`), revision staging (`201` new / `200` same-SHA replay), STAGED vs BLOCKED badges, per-field completeness table, integer VND expected COD total, capped issue list (`issues_truncated`), `ForbiddenPanel` (403), `SessionScreen` (401), and retryable `ErrorPanel`.

## API, event and data impact

New operation `profileSourceOrderImport` and schemas `SourceOrderImportField`, `SourceOrderImportFieldMetric`, `SourceOrderImportIssue`, `SourceOrderImportProfile`, `SourceOrderImportProfileEnvelope`; generated types in `@shipde/contracts`. No migration, event, job or change to an existing operation in A1. A2 adds operation `stageSourceOrderImport`, schemas `SourceOrderImportRevision` and `SourceOrderImportRevisionEnvelope`, and migration `20261206170000_feat_imp_03_source_order_imports` (two tables, tenant-composite foreign key, CHECK constraints on status, counts, hashes and amounts). No event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-03-01 | A1. An owner profiles a template v1 file whose header uses mixed letter case and whose rows are valid. | 200, not blocked, row counts, per-field completeness (absent column counted as missing), expected COD total in whole VND, file SHA-256 and size, `private, no-store`; nothing stored. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-03-02 | A1. Rows have a fractional or separated COD, an unknown carrier, an impossible date, a bad timestamp, a waybill without carrier, a status without time, a repeated (also malformed) id, a surplus cell, a shipment state without carrier or waybill. | Blocked; each issue names row, field, code and severity, ERROR vs WARNING per D4; counts cover every row and the list stops at 200; no submitted value appears. | unit + integration |
| AC-IMP-03-03 | A1. The file has an unknown, duplicate or missing column, no data row or broken quoting; the body is not CSV, not UTF-8 or too large. | 400, 415 or 413 canonical error with a `content` field code and meta.correlation_id; no column name or value echoed. | unit + integration |
| AC-IMP-03-04 | A1. No session; an accountant without `order:view_create`; a warehouse user with it. | 401 and 403 with correlation ID; the warehouse user gets 200. | integration, HTTP + PostgreSQL |
| AC-IMP-03-05 | A2. A profiled file is uploaded for staging, then again. | STAGED or BLOCKED revision with rows and lineage; the same bytes replay. | integration, HTTP + PostgreSQL |
| AC-IMP-03-06 | A3. A STAGED revision is promoted, then superseded. | Snapshot rows with actor and time; the newer revision replaces future use. | integration, HTTP + PostgreSQL |
| AC-IMP-03-07 | B. Operator profiles and stages a source-order CSV file on `/orders/source-imports`, handles 401/403/413/415 safely, and passes WCAG 2.1 AA axe checks. | Strict decoder rejects inconsistent blocked/status flags; UI sends `text/csv`, renders completeness table, integer VND COD total, issues, and revision summary with zero axe violations. | unit (`source-order-imports.test.ts`) + Playwright Chromium & AxeBuilder (`source-order-imports.interactions.spec.ts`) |

Cross-tenant negative test: not applicable to A1, the endpoint reads and writes no shop data (D1, D2). A2: a second shop staging the same bytes gets its own revision 1 (201), never the first shop's revision (D12), in the HTTP + PostgreSQL test.

## Task breakdown

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement reader, profile, controller and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D9–D14 for A2.
- [x] T06 — A2 staging: migration, rows and lineage, service, route, contract; unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite (`source-order-staging.supertest.spec.ts`) in the isolated gate.

## Author checklist

- [ ] Attach the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-IMP-03 --file docs/product-spec/work-items/FEAT-IMP-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/source-order-imports/source-order-imports.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/source-order-imports/source-order-body-reader.unit.spec.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/source-order-imports/source-order-imports.controller.ts:43` — route, guards, permission and the shop-session check before the file.
- `apps/api/src/source-order-imports/source-order-template.ts:59` — template v1 columns and cell rules.
- `apps/api/src/source-order-imports/source-order-profile.ts:85` — file checks, duplicates, metrics and issue cap.
- `apps/api/src/source-order-imports/source-order-body-reader.ts:56` — route-scoped CSV reader that records body problems for the route and hands over only a fully read request.
- `apps/api/src/imports/imports.parser.ts:10` — opt-in `strictQuotes`, `populatedOverflowOnly` and `countBlankRecords`, used only by the profile.
- `docs/product-spec/contracts/openapi.yaml` — `profileSourceOrderImport` and `SourceOrderImport*` schemas.
- A2: `apps/api/src/source-order-imports/source-order-imports.controller.ts:66` — staging route, same access order as the profile, then `file_name`.
- A2: `apps/api/src/source-order-imports/source-order-staging.service.ts:36` — shop lock, re-authorization, same-bytes replay, storage, revision, rows in chunks, audit (D12–D14).
- A2: `apps/api/src/source-order-imports/source-order-staging.ts:53` — stored row lineage (D10); `source-order-profile.ts:105` exposes the analysed rows.
- A2: `apps/api/src/source-order-imports/source-order-body-reader.ts:6` — the reader on the exact staging path.
- A2: `prisma/migrations/20261206170000_feat_imp_03_source_order_imports/migration.sql` — tables, tenant-composite foreign key, CHECK constraints.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/source-order-imports/source-order-imports.unit.spec.ts` and `src/source-order-imports/source-order-body-reader.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-03-02 | `apps/api/src/source-order-imports/source-order-imports.unit.spec.ts` | RED with the waybill-without-carrier rule removed: row 3 loses its `carrier_code REQUIRED` error. RED with duplicate detection removed: the repeated id is not reported. GREEN: pass. |
| AC-IMP-03-03 | same | RED with unknown columns ignored: the `phone` column is accepted. GREEN: pass. |
| AC-IMP-03-01 | same | GREEN: completeness, counts and COD total. |
| AC-IMP-03-04 (round 1) | `apps/api/src/source-order-imports/source-order-body-reader.unit.spec.ts` "the reader defers every file problem…" and `source-order-imports.unit.spec.ts` "a platform admin or a session without a shop gets 403…" | RED on `c521c4a8`: the reader answered 400 `NOT_UTF8` itself and the controller test could not reach a 403. GREEN: the reader passes `{problem}` on and the route answers 403 before it. |
| AC-IMP-03-03 (round 1) | same, "an unnamed header column is refused" | RED on `c521c4a8`: `source_order_id,expected_cod_vnd,,` was ACCEPTED. GREEN: `UNKNOWN_COLUMN`. |
| AC-IMP-03-02 (round 1) | same, "once a shipment exists…" | RED on `c521c4a8`: a CREATED row without carrier and waybill had no issue. GREEN: both `REQUIRED` ERRORs. |
| AC-IMP-03-02 (round 1) | same, "D4 formats accept…" | RED on `c521c4a8`: `_123`, `.a-b_`, `-`, ten fractional digits, lowercase `t`/`z` and year 0099 were INVALID. GREEN: only the real defects (`.Z`, 0099-02-29) remain. |
| AC-IMP-03-02 (round 1) | same, "every later occurrence of an id is a duplicate" | RED on `c521c4a8`: repeated `A B` had no `DUPLICATE`. GREEN: rows 2 and 4 report it; `issue_count` 5. |
| AC-IMP-03-04 (round 2) | `apps/api/src/source-order-imports/source-order-body-reader.unit.spec.ts`, "a JSON, form or oversized body never reaches the global parsers…" (reader, then the real body-parser 2.4.0 JSON and urlencoded parsers, body sent in two parts) | RED on `fa369b5b`: malformed `application/json` got the JSON parser's 400 before the route. GREEN: the route runs once the body has ended, the parsers skip it, and the problem is `not_csv` or `too_large`. |
| AC-IMP-03-04 (round 3) | `source-order-body-reader.unit.spec.ts`, "a JSON, form or oversized body never reaches…" (chunked `application/json` above the limit) | RED on `6b06a3e3` (bun:test harness outside the repo, same reader over real HTTP, chunked): `not_csv`. GREEN: `too_large`. |
| AC-IMP-03-03 (round 3) | `source-order-imports.unit.spec.ts`, "a file that is not template v1…" (`A, "1"`) | RED on `6b06a3e3` (same harness): ACCEPTED with COD total 1. GREEN: `INVALID_CSV`; the shared parser keeps its lenient default for other callers. |
| AC-IMP-03-02 (round 3) | same, "only populated cells past the field limit are EXTRA_CELLS" | RED on `6b06a3e3` (same harness): `A,1` + 9 999 commas was `blocked: true`. GREEN: unblocked, COD 1; a populated cell past the limit still gives `EXTRA_CELLS`. |
| AC-IMP-03-03 (round 4) | `source-order-imports.unit.spec.ts`, "a file that is not template v1…" (header + 50 001 blank records + `A,1`) | RED on `328787f8` (same bun:test harness): ACCEPTED, unblocked. GREEN: `INVALID_CSV`; 50 000 records in all are still read, and the shared parser's default still counts only populated records. |
| AC-IMP-03-03 (round 5) | same (header, `A,1`, 49 998 blank records and a final `""` at end of input: 50 001 records) | RED on `4b86e029` (same bun:test harness): ACCEPTED. GREEN: `INVALID_CSV`; `,` alone and `""` followed by blank lines were already counted; the parser's default (option off) is unchanged. |
| AC-IMP-03-05 (A2) | `apps/api/src/source-order-imports/source-order-staging.unit.spec.ts` (7 rows: row lineage and statuses, file name and U+0000, new revision with chunks and masked audit, replay without writes, storage failure, 403 before body and file name, exact staging path) | RED with the exact-path check removed: a POST to a later sub-route was read as a CSV. GREEN: 7 pass. |
| AC-IMP-03-05 (A2) | `apps/api/src/source-order-imports/source-order-staging.supertest.spec.ts` (201 then 200 replay, rows and audit stored, another shop's own revision 1, refused files and access store nothing, warehouse 201) | Written and type-checked (`tsconfig.spec.json`); not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-IMP-03-01…04 | `apps/api/src/source-order-imports/source-order-imports.supertest.spec.ts` (round 2 adds anonymous malformed JSON → 401 and owner malformed JSON → 415) | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Round 1 on `c521c4a8`: CHANGES_REQUIRED, seven P1. Fixed in this head:
  1. The reader answered invalid UTF-8 (and 413/415) before the session and access checks: it now only records the problem and the route answers it after 401/403 (D2, D7).
  2. Unnamed header columns were skipped: they are now `UNKNOWN_COLUMN` (D3, D5).
  3. A shipment state without carrier and waybill was valid: carrier and waybill are `REQUIRED` once a shipment exists (D4).
  4. The waybill pattern required an alphanumeric first character: any of letters, digits, `.`, `_`, `-` (D4).
  5. `status_as_of` capped fractional digits at nine and rejected lowercase `t`/`z`: both accepted (D4).
  6. `Date.UTC` mapped years 0000–0099 to 19xx: the year is set with `setUTCFullYear` for every date check (D4).
  7. Duplicates were tracked only for valid ids: every present id is compared as written (D4).
- Round 2 on `fa369b5b`: CHANGES_REQUIRED, one P1. Fixed in this head:
  1. A body problem known from the headers (non-CSV type, oversized declared length) called `next()` while the body was still streaming; body-parser 2.4.0 ignores `_body`, so malformed JSON got 400 before `SessionGuard` (401) or the route's 415. Every path now drains the body to its end before `next()`, so the JSON and urlencoded parsers skip the finished request (D7).
- Round 3 on `6b06a3e3`: CHANGES_REQUIRED, three P1. Fixed in this head:
  1. An over-limit `application/json` body was 413 with Content-Length but 415 when chunked, because a header-known `not_csv` stopped the byte count: the reader counts streamed bytes for every body and `too_large` wins over `not_csv` (D7).
  2. `A, "1"` (a quote after a space) was accepted and trimmed to `1`: the profile parses with `strictQuotes`, so a quote that does not open its field is `INVALID_CSV` (D5). The shared parser's default for FEAT-COM-04 and carrier statements is unchanged.
  3. A row with more than 10 000 empty trailing cells got the parser's `__extra_overflow` marker and a false `EXTRA_CELLS`: the profile parses with `populatedOverflowOnly`, so the marker is set only when a dropped cell is populated (D4).
- Round 4 on `328787f8`: CHANGES_REQUIRED, one P1. Fixed in this head:
  1. The 50 000-record limit counted only populated records, while row numbers count blank ones, so a header, 50 001 blank records and `A,1` was 200 unblocked: the profile parses with `countBlankRecords`, so every record counts toward the limit and the file is 400 `INVALID_CSV` (D5). The shared parser's default is unchanged.
- Round 5 on `4b86e029`: CHANGES_REQUIRED, one P1. Fixed in this head:
  1. A final `""` record at end of input without a trailing newline left the field and row empty, so the parser never finished it and it did not count toward the 50 000-record limit (a header, `A,1`, 49 998 blank records and `""` was 200): with `countBlankRecords` the parser finishes any started record at end of input (any character, a quote or delimiter included, starts one), so the file is 400 `INVALID_CSV` (D5). The default path is unchanged.
- Round 6: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Nothing is stored until A2, so a profile cannot be retrieved later and does not count as an upload. Only template v1 is read: OMS exports must be renamed to it until mapping versions exist. The profile is synchronous and holds the whole file (at most `MAX_IMPORT_FILE_SIZE_BYTES`, 50 000 records) in memory. The HTTP + PostgreSQL suite was not executed locally.

## Permission gate verification

`/orders/source-imports` profiles and stages files through `/api/v1/imports/source-orders/*`, which needs `order:view_create`. Opened by URL, the screen used to let an accountant or Platform Admin pick a file only to get 403. The page is now wrapped in the shared `PermissionGate` from FEAT-SRC-03. A shop role without the permission sees "Cần quyền tạo đơn hàng để nhập đơn từ tệp." Platform Admin has no shop and sees "Không áp dụng cho quản trị nền tảng" with a link to `/admin`. Neither sends a request. A role with the permission still gets the import screen. `apps/web/e2e/source-order-imports-gate.interactions.spec.ts` covers the three cases. Typecheck and targeted lint and format passed.

## Source-order import copy follow-up (2026-12-10)

- AC-IMP-03-07 uses Vietnamese column names in the preview, row issues and header errors. Operators can choose a CSV or open “Dán nội dung” to paste or edit it. The downloadable template retains the exact D3 headers.
- The existing unit and interaction suites cover the labels, picker, paste validation, permission message and CSV sent for preview and staging.

- Redesign: `/orders/source-imports` uses the shared header, status pills and flat result sections.
- Preview: field completeness has a desktop table and stacked mobile cards; technical references are collapsed.
- Follow-up: run import interactions (including axe) and permission gate regressions; no other screens changed.
