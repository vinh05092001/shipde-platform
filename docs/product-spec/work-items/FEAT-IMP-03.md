# FEAT-IMP-03 — Import source orders as canonical fields with quality metrics

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-03` |
| Feature ID | `FEAT-IMP-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 91, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`FEAT-RBAC-01`), the `order:view_create` permission and `OrderErrorFilter` of `FEAT-SRC-01`, and the shared CSV reader of the import framework (`FEAT-COM-04` A1a). Does not depend on the unmerged `FEAT-IMP-01` raw file register (PR #748) or on `FEAT-SRC-02` A3. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. The file holds the expected COD a shop will later reconcile against carrier statements; a rounded amount or a silently dropped row would distort that, and the file carries recipient data that must not leak back into responses or logs. A1 stores nothing. |
| Allowed paths | `apps/api/src/source-order-imports/**`, one import line in `apps/api/src/app.module.ts`, the reader registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/810-source-order-import.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-imp-03-a1` |
| Implementation checkout | `.worktrees/imp03` from main `2aaac0b7` |
| Pull Request | pending, proposed title `[FEAT-IMP-03] Slice A1: profile a source-order file against canonical fields with quality metrics` |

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
2. **D2 — Access.** `order:view_create` behind `SessionGuard` and `PermissionsGuard`, as source-order creation. A session without its own shop, or a platform admin, gets 403 before the file is looked at. The profile reads no shop data, so it needs no warehouse scope or in-transaction re-read; scope applies when rows are staged and promoted.
3. **D3 — Template v1.** Columns by exact name in any letter case: `source_order_id` and `expected_cod_vnd` (both required), `carrier_code`, `waybill`, `delivery_status`, `status_as_of`, `created_on`, `delivered_on`, `declared_weight_g`, `declared_value_vnd`, `fee_payer`. OMS-specific layouts become mapping versions later. The response carries `template_version: 1`.
4. **D4 — Cell rules.** ERROR: a missing required value; a present value that fails its format — `source_order_id` 1–128 visible ASCII; money 0–9 999 999 999 whole VND without sign, separator, decimal point or leading zero (`1.5`, `1,000` are errors, never rounded); `carrier_code` a catalog code or alias through `normalizeCarrierCode`, then a membership check (the alias map is a plain object); `waybill` 1–64 of letters, digits, `.`, `_`, `-`; `delivery_status` a shipment state after creation; `status_as_of` RFC 3339 with offset, a real calendar date and second < 60; dates `YYYY-MM-DD` that survive a calendar round trip; weight 1–9 999 999 g; `fee_payer` SHOP/RECIPIENT/OTHER. Dependent ERRORs: a waybill without `carrier_code`, a status without `status_as_of`. WARNING `DATA_INCOMPLETE` (BR-AUD-02): a handed-over status (PICKED onward) without waybill, DELIVERED without `delivered_on`. A repeated `source_order_id` is an ERROR (`DUPLICATE`) on every later row; a populated cell beyond the header is `EXTRA_CELLS`.
5. **D5 — File errors vs row issues.** An unreadable CSV (bad quoting, more than 50 000 records), an unknown, duplicate (any letter case) or missing required column, or no data row is 400 `VALIDATION_ERROR` with one `content` field code, because no row can be read reliably; unknown columns are refused, not ignored, so a misspelt required column is never silently missing. Column names and cell values are never echoed.
6. **D6 — Metrics.** Per field: `column_present`, `filled`, `missing`, `invalid`. Rows: total, valid (no issue), warning-only, error. `expected_cod_total_vnd` sums the valid COD cells; 50 000 rows of at most ten digits stay below 2^53, and a total that is not a safe integer fails closed with 500. `blocked` is true when any row has an ERROR. The first 200 issues in row order are listed with `issue_count` and `issues_truncated`; an issue is `{row, field, code, severity}`.
7. **D7 — Transport.** The body is the CSV itself (`text/csv`, optional `charset=utf-8`), read by a route-scoped reader registered in `applyBodyParsers` before the global JSON parser, so no JSON number or duplicate key question arises. The reader answers a declared or streamed size above `MAX_IMPORT_FILE_SIZE_BYTES` with 413, any other media type or a compressed body with 415 and invalid UTF-8 with 400, all in the canonical envelope with `meta.correlation_id`. The response includes the SHA-256 and size of the exact bytes, so a later upload can be matched to its profile.
8. **D8 — Errors.** The merged `OrderErrorFilter` (catch-all, `res.end`, `Cache-Control: private, no-store`, rebuilt `fields`, 401 `SESSION_INVALID` with `next_action: LOGIN`, class-name-only structured log with a withheld non-UUID correlation id) is reused unchanged. The 200 answer is also `private, no-store`.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-COM-04 imports module, the orders module, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Profile (this branch) | Stateless profile endpoint, template v1, contract, AC-01…04. About 400 production lines including the OpenAPI schemas. |
| A2 — Stage with lineage | Store the profiled file as a STAGED/BLOCKED revision with its rows, raw hash, mapping and normalization versions, on the FEAT-IMP-01 raw file once merged; same-hash replay; audit row. AC-05. |
| A3 — Promote and supersede | Promote a STAGED revision into the source-order snapshot used by reconciliation; a newer revision supersedes; scope per warehouse. AC-06. |
| B — SCR-IMPORT-01 source-order card | Upload, mapping preview, completeness, issues and revision history. AC-07. |

## In scope

`POST /api/v1/imports/source-orders/profile`, its route-scoped CSV reader, OpenAPI and generated contract types, unit tests and an HTTP + PostgreSQL test.

## Out of scope

Storing files or rows, revisions, promotion, OMS-specific mappings and XLSX, matching to existing orders or shipments, the screen, and creating orders from a file (FEAT-SRC-02 A3).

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

No UI in A1. Slice B covers upload, profiling, blocked with issues, not blocked with warnings, file refused, forbidden, session expired and retryable errors.

## API, event and data impact

New operation `profileSourceOrderImport` and schemas `SourceOrderImportField`, `SourceOrderImportFieldMetric`, `SourceOrderImportIssue`, `SourceOrderImportProfile`, `SourceOrderImportProfileEnvelope`; generated types in `@shipde/contracts`. No migration, event, job or change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-03-01 | A1. An owner profiles a template v1 file whose header uses mixed letter case and whose rows are valid. | 200, not blocked, row counts, per-field completeness (absent column counted as missing), expected COD total in whole VND, file SHA-256 and size, `private, no-store`; nothing stored. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-03-02 | A1. Rows have a fractional or separated COD, an unknown carrier, an impossible date, a bad timestamp, a waybill without carrier, a status without time, a repeated id, a surplus cell, a handed-over status without waybill. | Blocked; each issue names row, field, code and severity, ERROR vs WARNING per D4; counts cover every row and the list stops at 200; no submitted value appears. | unit + integration |
| AC-IMP-03-03 | A1. The file has an unknown, duplicate or missing column, no data row or broken quoting; the body is not CSV, not UTF-8 or too large. | 400, 415 or 413 canonical error with a `content` field code and meta.correlation_id; no column name or value echoed. | unit + integration |
| AC-IMP-03-04 | A1. No session; an accountant without `order:view_create`; a warehouse user with it. | 401 and 403 with correlation ID; the warehouse user gets 200. | integration, HTTP + PostgreSQL |
| AC-IMP-03-05 | A2. A profiled file is uploaded for staging, then again. | STAGED or BLOCKED revision with rows and lineage; the same bytes replay. | integration, HTTP + PostgreSQL |
| AC-IMP-03-06 | A3. A STAGED revision is promoted, then superseded. | Snapshot rows with actor and time; the newer revision replaces future use. | integration, HTTP + PostgreSQL |
| AC-IMP-03-07 | B. An operator profiles a file on SCR-IMPORT-01. | The card shows completeness, counts and issues. | e2e, browser + live API |

Cross-tenant negative test: not applicable to A1, the endpoint reads and writes no shop data (D1, D2); A2 adds it with the first stored row.

## Task breakdown

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement reader, profile, controller and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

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
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/source-order-imports/source-order-imports.controller.ts:31` — route, guards, permission and the shop-session check before the file.
- `apps/api/src/source-order-imports/source-order-template.ts:60` — template v1 columns and cell rules.
- `apps/api/src/source-order-imports/source-order-profile.ts:75` — file checks, duplicates, metrics and issue cap.
- `apps/api/src/source-order-imports/source-order-body-reader.ts:50` — route-scoped CSV reader.
- `docs/product-spec/contracts/openapi.yaml` — `profileSourceOrderImport` and `SourceOrderImport*` schemas.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/source-order-imports/source-order-imports.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-03-02 | `apps/api/src/source-order-imports/source-order-imports.unit.spec.ts` | RED with the waybill-without-carrier rule removed: row 3 loses its `carrier_code REQUIRED` error. RED with duplicate detection removed: the repeated id is not reported. GREEN: pass. |
| AC-IMP-03-03 | same | RED with unknown columns ignored: the `phone` column is accepted. GREEN: pass. |
| AC-IMP-03-01 | same | GREEN: completeness, counts and COD total. |
| AC-IMP-03-01…04 | `apps/api/src/source-order-imports/source-order-imports.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Pending: first review queued.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Nothing is stored until A2, so a profile cannot be retrieved later and does not count as an upload. Only template v1 is read: OMS exports must be renamed to it until mapping versions exist. The profile is synchronous and holds the whole file (at most `MAX_IMPORT_FILE_SIZE_BYTES`, 50 000 records) in memory. The HTTP + PostgreSQL suite was not executed locally.
