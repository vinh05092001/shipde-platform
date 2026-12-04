# FEAT-IMP-04 — Import a carrier statement with fee components, batches and control totals

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-04` |
| Feature ID | `FEAT-IMP-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 92, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`FEAT-RBAC-01`), carrier accounts and their scope filter (`FEAT-CAR-02`), private storage and the shared CSV reader and file checks of the import framework (`FEAT-COM-04` A1a). Does not depend on the unmerged `FEAT-IMP-01` raw file register (PR #748). |
| Assigned author | `CLAUDE` (Plan + Slice A1, then Slice A2, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Carrier statements carry the amounts a shop will claim back; a dropped line, a rounded amount or a statement counted twice changes money, and another shop's statement is confidential. |
| Allowed paths | A2: `apps/api/src/carrier-statements/statement-read*.ts` and `statement-reads*.ts` (new), the `export` on `toImport` in `carrier-statements.service.ts`, two lines in `carrier-statements.module.ts`, the reads guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1650-carrier-statement-reads.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and TRACEABILITY row. A1: `apps/api/src/carrier-statements/**`, one import line in `apps/api/src/app.module.ts`, the statement body reader registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/730-carrier-statement-import.txt`, `prisma/schema.prisma` (two models, one Merchant and one CarrierAccount relation line), `prisma/migrations/20261203090000_feat_imp_04_carrier_statement_imports/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-imp-04-a2-read-statement-imports` |
| Implementation checkout | `.worktrees/imp04a2` from main `7279d0f3` (A1: `.worktrees/imp04` from `5ef8dff3`) |
| Pull Request | A1 #783 (merged, branch `feat/feat-imp-04-a1-carrier-statement`). A2 pending, proposed title `[FEAT-IMP-04] Slice A2: read statement imports per account, one import and its lines with filters and strict paging` |

## Business outcome

A shop's accountant uploads the settlement statement a carrier sent for one carrier account and sees at once whether it can be used: every line with its COD, each fee component and charged weight in whole VND, every batch with the line sums next to the totals the carrier declared, and every problem by row and field. A file with a bad line or a batch that does not add up is kept but BLOCKED, never partly imported; the same file is never counted twice. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-IMPORT-01 Data sources](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-IMP-04: fee components, batch and totals. FEAT-IMP-02: blocking vs non-blocking errors, no silent loss. |
| [Data lifecycle and imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Carrier statement fields (account, waybill, source order, batch reference, COD, fee components, charged weight, batch totals, report dates); lifecycle UPLOADED → VALIDATING → BLOCKED/STAGED; no silent partial import; line lineage (file, revision, row, raw payload/hash, mapping and normalization versions). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-01 (each fee component is compared, so components are kept apart), BR-AUD-02 (missing data affects only dependent checks). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Import and audit run states. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Import settlement/bank": Owner and Finance roles. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | SourceFile, ImportBatch, ImportRow, ImportIssue; SettlementBatch/SettlementLine come later; integer VND; carrier waybill unique per carrier account. |
| [Prototype gaps](../evidence/PROTOTYPE-GAPS-AND-RISKS.md) | Raw statement files must be archived to private object storage. |
| [Test data](../docs/08-testing/TEST-DATA-MOCKS.md) | Duplicate deduction is a statement scenario the audit must later detect, so it is evidence, not an import error. |

## Preconditions and dependencies

`imports`/`import_rows` (FEAT-COM-04) are built for branch and warehouse master data behind `iam:shop_config`, with branch-specific validation, an asynchronous worker and two open PRs (#718 promotion, #770 screen) on those files. The legacy `carrier_statements`/`statement_rows` tables have no batch reference, no fee components, no lineage and no issue records, and are read by search and support. FEAT-IMP-01 (raw file register) is still an open PR. This item therefore adds its own module and two tables, reuses the shared CSV reader, file checks (size, type, malware scan, SHA-256), private storage and carrier account scope filter without changing them, and leaves the legacy tables untouched.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 stages, it does not promote.** A1 uploads, validates and stores the statement as STAGED or BLOCKED with every line. Promotion to SettlementBatch/SettlementLine, supersede, waybill matching and the screen are later slices. Nothing reads staged lines yet, so a BLOCKED file can never reach an audit snapshot.
2. **D2 — Permission and scope.** `reconciliation:import_settlement_bank` (Owner, Accountant, Finance). After the shop lock the grant is re-read with `RbacService.lockAndAuthorizeActor`, then the carrier account is read with the CAR-02 `accountScope` filter in the same transaction. A foreign, unknown, unconnected (no environment) or out-of-scope account is the same `400 carrier_account_id NOT_FOUND`. A session without its own shop gets 403 before the body is read.
3. **D3 — Template v1.** One canonical CSV header (exact names, any letter case): `waybill`, `source_order_id` (optional value), `batch_ref`, `reported_on`, `cod_vnd`, one column per `FeeComponentCategory` (`fee_base_vnd`, `fee_surcharge_vnd`, `fee_cod_vnd`, `fee_insurance_vnd`, `fee_return_vnd`, `fee_vat_vnd`), `charged_weight_g`, `batch_total_cod_vnd`, `batch_total_fee_vnd`. Carrier-specific layouts become mapping versions later; `mapping_version` and `normalization_version` (both 1) are stored on every import.
4. **D4 — Money.** Amounts are whole VND: 1 to 10 digits, no sign, separator or decimal point (`1.5`, `1,000` and `-5` are line errors, never rounded). Ten digits keep every per-batch sum of at most 50 000 lines exact in a JavaScript number; a sum that is not a safe integer fails closed (500). Lines store BIGINT; the response never reads BIGINT back. Negative adjustments are out of scope for v1. Declared batch totals are sums, not line amounts: 1 to 16 digits and a safe integer (round 1), so a valid batch above 9 999 999 999 VND is never blocked.
5. **D5 — File errors vs line errors.** A file that is not template v1 (unparseable CSV, unknown or duplicate column, missing column, no data line) is rejected with `400 VALIDATION_ERROR` (`content` + code) and nothing is stored, because no line can be read reliably. An unknown column is rejected rather than ignored: it may be a fee component the template does not know. Every other problem is a line issue `{field, code, severity}` stored on the line; values are never echoed.
6. **D6 — Lines and batches.** Blocking: missing or malformed waybill or batch reference, impossible date, invalid amount, invalid weight, too long source order id, cells beyond the header, and a line whose declared batch totals differ from the batch's first line (one issue per differing column, named by that column). Warning only: missing charged weight (`DATA_INCOMPLETE`, BR-AUD-02) and a waybill repeated in the same batch (`DUPLICATE_WAYBILL`; a carrier's duplicate deduction is audit evidence). Per batch, the sum of line COD and of line fee totals must equal the declared totals: `MATCHED`, `MISMATCH`, or `UNVERIFIABLE` when a line of the batch has a blocking issue. The import is STAGED only when no line is an ERROR and every batch is MATCHED; otherwise BLOCKED, with every line kept.
7. **D7 — Request.** `POST /api/v1/carrier-statements/imports` with JSON `{carrier_account_id, file_name, content}` (CSV text). A route-scoped reader registered in `applyBodyParsers` before the global JSON parser accepts only `application/json` (optional `charset=utf-8`), valid UTF-8, no duplicate top-level key, at most twice the configured import file size plus 64 KiB, and answers anything else with the canonical 400/413 envelope. Unknown keys, a non-UUID account, a file name that is not `.csv` with at least one character before it, has a path separator, a control character or lone surrogate (checked before trimming) or more than 255 characters, and content with U+0000 or a lone surrogate are field errors. File size, type and the malware scan reuse the FEAT-COM-04 checks on the UTF-8 bytes.
8. **D8 — Errors.** Own catch-all filter: canonical errors pass with `code`, `message`, `retryable`, a string `next_action` and `fields` rebuilt from string `field`/`code`/`message` only; a 401 SESSION_INVALID always carries `next_action: LOGIN`; other HTTP errors get a generic code (5xx → 503); non-HTTP errors are 500 INTERNAL_ERROR without detail. Every 5xx writes one structured stderr line with the class name; a non-UUID correlation id is logged as `withheld:<uuid>`. All answers are `Cache-Control: private, no-store`, written with `res.end` (no ETag).
9. **D9 — Data.** `carrier_statement_imports` (revision per shop and account, status STAGED/BLOCKED, file name, size, SHA-256, private storage path, rule versions, counts, batch totals as JSON, author) and `carrier_statement_import_lines` (row number, status, raw payload, raw SHA-256, normalized waybill, source order id, batch reference, report date, COD, six fee components and their total, charged weight, issues). Lines reference `(import_id, merchant_id)` so they cannot change tenant. The account foreign key is `(merchant_id, carrier_account_id)`. CHECK constraints: closed status lists, SHA-256 format, non-empty text, non-negative amounts and counts, a BLOCKED status whenever an error line exists, complete keys and amounts with `fee_total = sum of components` on every non-ERROR line, and issues present exactly on non-VALID lines.
10. **D10 — Revisions, duplicates, concurrency.** The upload runs in one READ COMMITTED transaction that first locks the shop row (`FOR NO KEY UPDATE`); each later statement therefore sees imports committed while it waited. The same SHA-256 for the same account returns the stored import with 200 (no new revision, line or audit row); otherwise the next revision is taken. Unique indexes back both; a residual collision is 409 CONFLICT (retryable). The exact uploaded bytes are written to private storage under a fresh key inside the transaction; if the transaction fails, the object is deleted unless a committed import references it. A storage failure is 503 STORAGE_UNAVAILABLE (retryable) with nothing written.
11. **D11 — Audit.** One `AuditLog` row per new import in the same transaction: account, revision, status, SHA-256, size, counts, batch count and rule versions. No file name, batch reference or line content; the correlation id is recorded only when it is a UUID.
12. **D12 — Tests.** The HTTP + PostgreSQL suite overrides `StorageService` with an in-memory store, so it needs no object store and can assert the exact stored bytes and the storage-failure path. It uses the injected `DATABASE_URL`, falls back to the CI runner URL only when `GITHUB_ACTIONS` is `true`, and otherwise fails closed unless the URL is PostgreSQL with a host and database name.
13. **D13 — Response.** The import with its batches and the issues of the first 100 lines that have any, in row order, plus `issues_truncated`. Every issue stays stored on its line for the later lines read (A2).
14. **D14 — A2 query strings are split by hand.** The three reads parse the raw request target themselves (split on `&` and the first `=`, `+` is a space, percent-decoding with `decodeURIComponent`), never `req.query`: Express's parser drops pairs after the 1000th and could hide a repeated key. Empty segments are skipped. An undecodable pair is `query INVALID_ENCODING`, an unknown key `query UNKNOWN_PARAMETER` (its name is client text and is not echoed), a repeated key `<key> DUPLICATE_PARAMETER`. `GET /imports/{import_id}` takes no parameter at all.
15. **D15 — Filters and page size.** `GET /imports` requires `carrier_account_id` (UUID). Lines take optional `status` (`VALID`, `WARNING`, `ERROR`), `batch_ref` (the A1 batch reference shape, exact match) and `issue_code` (UPPER_SNAKE; the line carries at least one issue with that code, JSONB containment); filters combine with AND. `limit` is 1–100 without a leading zero, default 50. Imports are newest revision first, lines in row order.
16. **D16 — Strict cursor.** `next_cursor` is base64url of a JSON array: listing kind, shop, account or import, every filter value, then the last revision or row number (exclusive keyset on the two unique keys). It must re-encode to exactly the same text, have exactly that length, the same binding (another account, import, shop or filter is rejected) and a last key that is an integer 1..2^31-1; otherwise `400 cursor INVALID_CURSOR`. It is checked only after the shop and grant are known. Round 3: the decoded text goes through the module's one strict JSON reader `strictJson` (`strict-json.ts`, shared with `storedJson`: a number only as a plain safe-integer literal, no duplicate key at any depth), so `1.00000000000000001` is rejected instead of rounding to 1, and the decoded array must re-encode (`encodeCursor`) to exactly the same base64url text, so no fraction, exponent, whitespace, escape or non-canonical base64url spelling is continued. Module audit of every `JSON.parse` / `Number()` / `parseInt` of client or stored input (`apps/api/src/carrier-statements`): cursor JSON (`statement-read-query.ts` `decodeCursor`) and the upload body (`statement-body-parser.ts` `parseStatementBody`, now also duplicate keys at any depth) go through `strictJson`; stored JSONB is in D17; `limit` (`^[1-9]\d{0,2}$`), `Content-Length` in the body parser and both GET guards (`^[0-9]+$` / `^\d+$`), CSV amounts and weight in `statement-lines.ts` (digit-only regexes, then `Number.isSafeInteger`) are digit-only before `Number()`; `vnd` converts BIGINT only within 0..MAX_SAFE_INTEGER; `parseInt`/`parseFloat` are not used; the remaining `JSON.parse` in `hasDuplicateKey` only unescapes an already-validated key string.
17. **D17 — Fail closed on stored data.** Every read path (list, one import, lines, and the upload answer) builds its body only from strict decoders in `statement-read-views.ts`, one per stored JSON, enum and money column, derived from the OpenAPI schemas and the A1 writer's output: BIGINT amounts become JSON numbers only within 0..`Number.MAX_SAFE_INTEGER`; INTEGER columns must be safe integers at their schema minimum; statuses must be in their closed list; SHA-256 columns must match the pattern; `batches` must be an array of objects with exactly the seven `CarrierStatementBatch` keys (non-empty `batch_ref`, `line_count` ≥ 1, safe non-negative integer totals, nullable declared totals, `control_status` MATCHED/MISMATCH/UNVERIFIABLE); `issues` must be NULL on a VALID line and otherwise a non-empty array of objects with exactly `field`, `code` (non-empty strings) and `severity` BLOCKING/WARNING, with the line status ERROR exactly when one issue is BLOCKING (as the writer derives it); a raw payload must be an object of strings. JSONB columns (`batches`, `issues`, `raw_payload`) are re-read as PostgreSQL text in the same snapshot (`statement-read-json.ts`) and decoded by `storedJson`, which delegates to the shared `strictJson` (round 3; also rejects a duplicate key at any depth) and accepts a number only when its source literal is a plain safe integer (no fraction, exponent or `-0`), because Prisma's JSON.parse rounds `1.00000000000000001` to 1; a row the text query does not return is corrupt. Round 6: `issues::text` keeps SQL NULL (no text, the writer's VALID state, shown as `[]`) apart from a stored JSONB `null` (the text `null`), which is corrupt on any line; a JSONB `null` in `raw_payload` or `batches` already fails its object/array decoder. `reported_on` and `created_at` must have a year in 0000..9999 and are formatted field by field as RFC 3339 `YYYY-MM-DD` and `YYYY-MM-DDTHH:mm:ss.sssZ`, never sliced from `toISOString()` (round 2). Each import field is copied by name, so a new column never leaks into the closed schema. Anything else answers a non-retryable 500 `INTERNAL_ERROR` (one structured log line from the A1 filter), never an off-contract body (round 1). Round 4 tenant audit: both text re-reads bind the authenticated merchant in the same WHERE as the entity ids (`withImportJson`: `merchant_id = $1 AND id = ANY($2)`; `withLineJson`: `import_id = $1 AND merchant_id = $2 AND row_number = ANY($3)`), and the A1 upload answer (`CarrierStatementsService.view`) now takes the authenticated merchant id instead of the row's own `merchant_id` for its issue-line, import-text and line-text reads. Every other query in `apps/api/src/carrier-statements` already had `merchant_id` beside the entity id: `merchants` row lock (`id = merchantId`, the tenant row itself), user lookups (`id` + `merchant_id`, three services), carrier account lookups (`id` + `merchant_id` + scope, upload and list), import `findFirst`s (idempotent hash and last revision on `merchant_id` + `carrier_account_id`; one-import read and weight check on `id` + `merchant_id` + account scope; storage cleanup on `merchant_id` + `storage_path`), import `create` and line `createMany` (rows built with `merchant_id`), import list (`merchant_id` + `carrier_account_id`), line reads (`import_id` + `merchant_id`, detail, lines page and weight check), weight findings read/create (`import_id` + `merchant_id`), shipment lookups (`merchant_id` + ids or tracking codes), and audit rows (written with `merchant_id`). Round 5: the actor re-read of the three reads no longer uses the shared `readActorPermissions` (`carrier-address-mapping/read-actor.ts`), which reads the user by `id` alone and checks `merchant_id` in memory, then `RbacService.getActorPermissions` (`rbac/rbac.service.ts`), which reads the user by `id` alone again. The slice-local `readStatementActorPermissions` (`statement-read-actor.ts`) reads the session on `id` + `user_id` + `merchant_id`, the user on `id` + `merchant_id` and a custom role on `id` + `merchant_id` (system roles are global `is_system` rows); an actor outside the shop finds no row and gets 401 `SESSION_INVALID` (session) or 403 `FORBIDDEN` (user). Same pattern elsewhere, not changed in this slice: the shared `readActorPermissions` and `getActorPermissions` on main (used by other merged read endpoints) and `RbacService.lockAndAuthorizeActor` (`SELECT ... FROM users WHERE id = ... FOR UPDATE`, used by the A1 upload and the weight check) still read the actor by `id` alone; recorded as a platform follow-up.
18. **D18 — Read isolation.** Each read is one REPEATABLE READ transaction with ordinary reads (no `FOR UPDATE`, which would deadlock with role deletion): session validity (status, expiry, inactivity), the user and the role are re-read with the slice-local `readStatementActorPermissions`, every actor query binding the authenticated shop (round 5, D17), then the grant (`reconciliation:import_settlement_bank`, as A1), then the query, then the carrier account scope and the rows, so a page never mixes two states. A session without its own shop gets 403 in the controller before the path or query is read.
19. **D19 — Not found.** A malformed, unknown, foreign or out-of-account-scope import id is the same 404 `RESOURCE_NOT_FOUND`; an unknown, foreign or out-of-scope `carrier_account_id` on the list is the same `400 carrier_account_id NOT_FOUND` as on upload (A1 D2). Unlike upload, an account without a connected environment is still listed, so its history stays readable. A platform admin or a missing member is 403.
20. **D20 — Path and body guard.** `statement-reads-guard.ts`, registered in `applyBodyParsers` before the global JSON parser, rewrites an undecodable `{import_id}` (`%FF`) on the one-import and lines reads to a fixed unknown id (canonical 404 after the session guards instead of Express's 400), and answers a GET or HEAD on the three reads that carries a body (any transfer coding, or a Content-Length that is not decimal zero) with the canonical 400 without reading it. Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, no 304). `GET /imports/{import_id}` returns exactly the upload's response shape (the A1 `toImport`, now exported).
21. **D21 — Shared guard actor reads are out of A2 scope (round 6).** Every query this slice owns binds the authenticated `merchant_id` beside the entity id (D17, D18): the JSONB text re-reads, the slice-local actor re-read (`statement-read-actor.ts`) and every import, line, account and scope read. Before the handler runs, the platform `PermissionsGuard` (`rbac/rbac.service.ts`, the user and device-session reads by `id`) loads the actor by id alone, as it does for every merged route on main; that is shared platform code outside this Work Item's allowed paths, and the slice does not rely on it for tenant scope (the in-transaction re-read binds the shop and refuses an actor outside it). Changing it here would alter every route's authorization, so it stays as pre-existing main behaviour, tracked as the platform follow-up recorded in D17 (shared `readActorPermissions`, `getActorPermissions`, `lockAndAuthorizeActor` and the guard's actor reads), out of scope for IMP-04 A2.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-COM-04 imports module, the legacy statement tables, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Stage a statement (this branch) | Tables, upload API, contract, AC-01…06. One endpoint: module about 830 lines including its route-scoped body reader (132) and catch-all filter (103), migration 116, OpenAPI 175. Above the 600-line target because the reader, filter and lineage storage cannot be split from the endpoint without shipping an unsafe slice. |
| A2 — Read imports and lines (this branch) | List imports per account, one import, its lines with filters (status, batch, issue code) and paging, AC-07…12. About 545 production lines in five new files (query 150, views 84, service 172, controller 63, guard 75), OpenAPI 325; the only change to A1 code is the `toImport` export. |
| A3 — Promote and supersede | Promote a STAGED import into SettlementBatch/SettlementLine with actor and time; a newer revision for the same batches supersedes; link the FEAT-IMP-01 source file once merged. |
| B — SCR-IMPORT-01 statement card | Upload, validation counts, control totals, issues, hash and revision history. |

## In scope

A1: the two tables and migration, `POST /api/v1/carrier-statements/imports`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests. A2: `GET /api/v1/carrier-statements/imports`, `GET /api/v1/carrier-statements/imports/{import_id}`, `GET /api/v1/carrier-statements/imports/{import_id}/lines`, their contract and tests.

## Out of scope

Promotion, supersede, carrier-specific layouts and XLSX, negative adjustments, waybill matching (FEAT-MAT-01), the screen, bank statements (FEAT-IMP-05) and any change to the legacy `carrier_statements` tables.

## Business rules and edge cases

- The tenant comes only from the session; a body with `merchant_id` or any other unknown key is rejected.
- A waybill is normalized to upper case; the raw cell stays in the raw payload.
- Blank lines are skipped by the shared reader; row numbers count data records after the header.
- A file with only warnings is STAGED; one blocking line or one unmatched batch blocks the whole file.
- Re-uploading the same bytes for another carrier account is a separate import.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, the grant re-read in the write transaction; cross-tenant negative test.
- [x] Money is integer VND; invalid amounts are errors, never rounded.
- [x] Raw file bytes in private storage and the raw payload and hash of every line are kept (lineage).
- [x] Audit metadata is structured; no file name, batch reference, line content or non-UUID correlation.
- [x] No silent partial import; every excluded line has a visible issue.

## UI states

No UI in A1. Slice B (SCR-IMPORT-01 statement card) covers upload, validating, STAGED, BLOCKED with issues and control totals, duplicate file, forbidden, session expired and retryable errors.

## API, event and data impact

New tables `carrier_statement_imports` and `carrier_statement_import_lines` (additive migration). New operation `importCarrierStatement` and schemas `CarrierStatementImport*`, `CarrierStatementBatch`, `CarrierStatementIssue`; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation. A2 adds the read operations `listCarrierStatementImports`, `getCarrierStatementImport` and `listCarrierStatementImportLines` and the schemas `CarrierStatementImportSummary`, `CarrierStatementImportListResponse`, `CarrierStatementLine`, `CarrierStatementLineIssue` and `CarrierStatementLineListResponse`; no table or migration change.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-04-01 | A1. An accountant imports a clean statement for an account in scope. | 201 STAGED, revision 1, file SHA-256, batch totals equal to the declared totals in integer VND; exact bytes in private storage; each line stored with row number, raw payload, raw hash and fee components; one audit row without file name, batch or line content. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-04-02 | A1. A statement has an invalid amount, impossible date, bad key, extra cell, inconsistent or unmatched batch total, a missing weight or a repeated waybill. | Blocking issues make the import BLOCKED with every line kept; issues name row, field, code and severity without values; a missing weight or repeated waybill only warns. | unit + integration |
| AC-IMP-04-03 | A1. The file is not template v1, or the body is malformed, has a duplicate or unknown key, a bad id, name or content, or is too large. | 400 or 413 canonical error with meta.correlation_id; nothing is stored. | unit + integration |
| AC-IMP-04-04 | A1. The same file is uploaded again for the same account, then a changed file. | The same import is returned with 200 and no new revision, line or audit row; the changed file is the next revision. | integration, HTTP + PostgreSQL |
| AC-IMP-04-05 | A1. No session, a role without the grant, and another shop's owner naming this shop's account. | 401, 403, and a 400 carrier_account_id NOT_FOUND identical to an unknown id; nothing is written in either shop. | integration, HTTP + PostgreSQL |
| AC-IMP-04-06 | A1. A handler fails with a non-HTTP error, or private storage is down. | 500 INTERNAL_ERROR without detail and one structured log line; storage down is 503 retryable with no import left. | unit filter + integration |
| AC-IMP-04-07 | A2. An accountant lists the imports of one account a page at a time. | Newest revision first, without tenant or storage path; `next_cursor` continues the same listing, is null on the last page and cannot continue another listing. | integration, HTTP + PostgreSQL |
| AC-IMP-04-08 | A2. One import is read by id (any letter case). | 200 with exactly the body the upload answered. | integration, HTTP + PostgreSQL |
| AC-IMP-04-09 | A2. Lines are read with status, batch and issue code filters and paging. | Row order; integer VND, raw cells, raw hash and every issue per line; filters combine with AND; paging is exclusive. | unit + integration |
| AC-IMP-04-10 | A2. Unknown, repeated or undecodable query keys, a bad limit or cursor, a body, or an undecodable id. | Canonical 400 naming the field (unknown keys not echoed), repeats found even after 1000 segments; a `%FF` id is 404. | unit + integration |
| AC-IMP-04-11 | A2. No session, no grant, an account outside the user's scope, another shop. | 401; 403 before the query is checked; out-of-scope and foreign imports are the same 404 as unknown; a foreign account on the list is the same 400 as an unknown one. | integration, HTTP + PostgreSQL |
| AC-IMP-04-12 | A2. A stored amount, status, issue or raw payload breaks the A1 invariants. | Non-retryable 500 INTERNAL_ERROR, never an off-contract body or a rounded amount. | unit |

## Task breakdown

- [x] T01 — Record D1–D13 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D14–D21 and AC-07…12; unit tests with causal RED; reads, guard and contract GREEN.
- [ ] T06 — A2: run `statement-reads.supertest.spec.ts` in CI.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-IMP-04 --file docs/product-spec/work-items/FEAT-IMP-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/carrier-statements.unit.spec.ts src/carrier-statements/carrier-statements.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/statement-reads.unit.spec.ts src/carrier-statements/statement-read-views.unit.spec.ts src/carrier-statements/statement-reads.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-statements/carrier-statements.controller.ts:19` — route, guards, permission and the shop-session check before the body.
- `apps/api/src/carrier-statements/carrier-statements.service.ts:89` — shop lock, in-transaction grant and account scope, duplicate file, revision, private storage, lines and audit.
- `apps/api/src/carrier-statements/statement-lines.ts:144` — template v1, line validation and batch control totals (pure).
- `apps/api/src/carrier-statements/statement-input.ts:31` — strict body validation.
- `apps/api/src/carrier-statements/statement-body-parser.ts:90` — route-scoped body reader with duplicate-key check.
- `apps/api/src/carrier-statements/carrier-statements.filter.ts:53` — catch-all canonical error envelope.
- `prisma/migrations/20261203090000_feat_imp_04_carrier_statement_imports/migration.sql:1` — tables, keys, CHECK constraints.
- A2 `apps/api/src/carrier-statements/statement-read-query.ts:44` — hand-split query (D14), filters and limit (D15), strict cursor (D16).
- A2 `apps/api/src/carrier-statements/statement-reads.service.ts:39` — REPEATABLE READ reads, grant, scope and keyset paging (D18, D19).
- A2 `apps/api/src/carrier-statements/statement-read-views.ts:71` — strict decoders for every stored column; fail-closed line and summary views (D17).
- A2 `apps/api/src/carrier-statements/strict-json.ts:45` — the module's one strict JSON reader for cursor, upload body and stored JSONB (D16/D17 round 3).
- A2 `apps/api/src/carrier-statements/statement-read-actor.ts:39` — actor re-read with the shop bound in every query (D17/D18 round 5).
- A2 `apps/api/src/carrier-statements/statement-read-json.ts:12` — JSONB columns re-read as text and strictly decoded (D17 round 2).
- A2 `apps/api/src/carrier-statements/statement-reads-guard.ts:45` — `%FF` id rewrite and GET body refusal (D20).

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/carrier-statements.unit.spec.ts` — 6 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-04-03 | `apps/api/src/carrier-statements/carrier-statements.unit.spec.ts` | RED with the unknown-column check removed: the extra `vat_extra_vnd` column is accepted (AC-IMP-04-03 fails). GREEN: pass. |
| AC-IMP-04-02 | same | RED with the batch MISMATCH status removed: the unmatched batch stays MATCHED (AC-IMP-04-02 fails). GREEN: pass. |
| AC-IMP-04-06 | same | RED with the filter forwarding `fields` unchanged: the submitted `value` reaches the body (AC-IMP-04-06 fails). GREEN: pass. |
| AC-IMP-04-01 | same | GREEN: fee components, line total, batch totals and raw hash. |
| AC-IMP-04-02 (round 1) | same, `review round 1` tests | RED on `3f90fcac`: an inconsistent `batch_total_fee_vnd` was reported as `batch_total_cod_vnd`. GREEN after comparing each declared column on its own. |
| AC-IMP-04-01 (round 1) | same | RED on `3f90fcac` (fix 1 applied): a clean batch declaring `12000000000` COD was BLOCKED. GREEN after declared totals accept 1–16 digits within `Number.MAX_SAFE_INTEGER`; `90071992547409930` and `-1` stay INVALID_AMOUNT. |
| AC-IMP-04-03 (round 1) | same | RED on `3f90fcac`: `file_name: ".csv"` was accepted. GREEN after the 5-character minimum; `"
a.csv"` and a lone surrogate are rejected on the raw value. |
| AC-IMP-04-03 (round 1, P2) | same | RED: `hasDuplicateTopLevelKey('{"a')` never returned (test file hung). GREEN after the end-of-text guard. |
| AC-IMP-04-01…06 | `apps/api/src/carrier-statements/carrier-statements.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-IMP-04-10 (A2) | `apps/api/src/carrier-statements/statement-reads.unit.spec.ts` | RED with the repeated-key check removed: `a=1` + 1100 `&` + `a=2` was accepted. GREEN: pass. |
| AC-IMP-04-10 (A2) | same | RED with the cursor binding check removed: a cursor for `status=ERROR` continued `status=WARNING` and another shop. GREEN: pass. |
| AC-IMP-04-12 (A2) | same | RED with the BIGINT range check removed: `MAX_SAFE_INTEGER + 1` and `-1` became numbers. GREEN: pass. |
| AC-IMP-04-12 (A2 round 1) | `apps/api/src/carrier-statements/statement-read-views.unit.spec.ts` | RED on `74269cba`: `batches = [null]` was returned by the list (and the detail passed batches and a severity `INFO` issue through unchecked). GREEN after the strict decoders: one malformed value per field (batch keys, types, ranges, enum; import status, counts, hash, date; issue shape, severity, status consistency; line status, row, weight, hash, payload, amounts, date) is a non-retryable 500 on the list, the one-import read and the lines read. |
| AC-IMP-04-12 (A2 round 1) | same | GREEN (no false 500): twelve writer-produced files (clean, missing weight, duplicate waybill, each blocking issue, mismatch, inconsistent declared totals, a 16-digit declared total) round-tripped through JSONB read back through every decoder. |
| AC-IMP-04-12 (A2 round 2) | `apps/api/src/carrier-statements/statement-read-views.unit.spec.ts` | RED on `f51d8729` (JSON.parse stub for `storedJson`): batches with `cod_total_vnd` `1.00000000000000001` returned a summary with 1. GREEN after the source-literal check: `1.00000000000000001`, `1.0`, `1e2`, `1E+2`, `-0`, `9007199254740993` are a non-retryable 500 for batches (decoder and loader) and issues; exact integers read back unchanged; a row missing from the text query is a 500. |
| AC-IMP-04-12 (A2 round 2) | same | RED on `f51d8729`: `reported_on` `+010000-01-01` was returned as `+010000-01`. GREEN after the 0000..9999 year check and field-by-field formatting: years 10000 and -1 are a 500 for `reported_on` and `created_at`; `0000-01-02` and `9999-12-31T23:59:59.999Z` keep the contract format. |
| AC-IMP-04-12 (A2 round 2) | `apps/api/src/carrier-statements/statement-reads.supertest.spec.ts` | The exact PostgreSQL repros (`jsonb_set(batches, '{0,cod_total_vnd}', '1.00000000000000001')`, `reported_on = DATE '10000-01-01'`): 500 `INTERNAL_ERROR` on detail, list and lines, state restored afterwards. Runs in CI. |
| AC-IMP-04-10 (A2 round 3) | `apps/api/src/carrier-statements/statement-reads.unit.spec.ts` | RED on `cd1a042f` (the exact Codex repro): a lines cursor whose last key `1` was respelled `1.00000000000000001` decoded to 1 and was accepted. GREEN after `decodeCursor` reads through `strictJson` and requires the re-encoded text to equal the cursor: that repro plus `1.0`, `1e0`, `, 1`, an escaped `"lines"` and leading whitespace are `400 cursor INVALID_CURSOR`; the canonical cursor still continues. |
| AC-IMP-04-03/12 (A2 round 3) | `carrier-statements.unit.spec.ts`, `statement-read-views.unit.spec.ts` | RED on `cd1a042f`: a nested duplicate key in the upload body (`{"b":{"a":"x","a":"y"}}`) was accepted, and stored JSONB text with a nested duplicate key decoded. GREEN after both go through `strictJson`: the body also rejects `1.00000000000000001`, `1.0`, `1e0`, `-0`, `9007199254740993`; integers still parse. |
| AC-IMP-04-12 (A2 round 4) | `apps/api/src/carrier-statements/statement-read-views.unit.spec.ts` | RED with `merchant_id` removed from the `withImportJson` SQL, and separately from the `withLineJson` SQL: the test fails (the SQL lacks the merchant binding and another merchant's id still returns the row). GREEN: both queries carry `merchant_id = $::uuid` in their WHERE; the owner's id reads the text back; another merchant's id with the same entity ids returns nothing and fails closed with a non-retryable 500. |
| AC-IMP-04-11 (A2 round 5) | `apps/api/src/carrier-statements/statement-read-actor.unit.spec.ts` | RED on `a1032a6c` (service still on the shared `readActorPermissions` + `getActorPermissions`): the session read is `{ id, user_id }` and the user read `{ id }`, without `merchant_id`, for the token's own shop and for another shop. RED again with `merchant_id` removed from the new user query: `user read binds merchant_id` fails. GREEN: the session, user and custom-role reads all carry the token's `merchant_id`; the owner passes the grant; a token naming another shop is refused (401/403) before any shop read. |
| AC-IMP-04-12 (A2 round 6) | `apps/api/src/carrier-statements/statement-read-views.unit.spec.ts` | RED on `3af2f593` (the Codex repro, `issues = 'null'::jsonb` on a VALID line): `withLineJson` decoded the text `null` to the same value as SQL NULL and the line showed `issues: []` (`Missing expected rejection: JSONB null issues`). GREEN after a non-NULL text that decodes to `null` is corrupt: the text `null` (and ` null`) is a non-retryable 500; SQL NULL on a VALID line still reads `[]`. Same class guarded: JSONB `null` in `raw_payload` and `batches` is a 500. |
| AC-IMP-04-07…11 (A2) | `apps/api/src/carrier-statements/statement-reads.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; runs in CI through `apps/api/test-manifest/1650-carrier-statement-reads.txt`, not locally (no database by rule). |

## Codex review record

- Round 1 on `3f90fcac` (Gemini cross-family review): CHANGES_REQUIRED, three P1.
  1. `BATCH_TOTAL_INCONSISTENT` always named `batch_total_cod_vnd`. Fixed: each declared column is compared on its own and named; both are reported when both differ (`statement-lines.ts`).
  2. Declared batch totals used the 10-digit line regex, blocking valid batches ≥ 10 000 000 000 VND. Fixed: declared totals accept 1–16 digits and must be a safe integer; line amounts keep 10 digits; OpenAPI and D4 aligned.
  3. `file_name: ".csv"` was accepted against `minLength: 5`. Fixed: at least 5 characters after trimming. Same class: control characters and lone surrogates are now checked on the raw name before trimming (P2), and the duplicate-key scanner stops at the end of unterminated text (P2).
- Round 2: pending.
- Slice A2 round 1 on `74269cba` (Codex): CHANGES_REQUIRED, two P1.
  1. The one-import read passed stored issues to `toImport` unvalidated (a severity `INFO` issue gave 200). Fixed: `toImport` decodes every issue line with `storedIssues` (closed keys, severity, status consistency) and reads the line status for it.
  2. Both import reads passed `batches` through with only an array check (`[null]` gave 200). Fixed: `storedBatches` decodes each item against `CarrierStatementBatch`. Same class: every stored column of the list, detail and lines reads now goes through one strict decoder (D17).
- Slice A2 round 2 on `f51d8729` (Codex): CHANGES_REQUIRED, two P1.
  1. A JSONB amount such as `1.00000000000000001` reached the decoder as JavaScript 1 and passed `Number.isSafeInteger`. Fixed: every read path (list, detail, lines, the upload answer) re-reads `batches`, `issues` and `raw_payload` as PostgreSQL text and decodes it with `storedJson`, which rejects any number literal that is not a plain safe integer.
  2. The date helper sliced `toISOString()`: `DATE '10000-01-01'` became `+010000-01` and an extended-year `created_at` lost its `Z`. Fixed: `isoDate`/`isoDateTime` check the year is 0000..9999 (else non-retryable 500) and format each field.
- Slice A2 round 3 on `cd1a042f` (Codex): CHANGES_REQUIRED, one P1.
  1. `decodeCursor` JSON.parsed the cursor before checking the key, so `1.00000000000000001` rounded to 1 and continued after row 1. Fixed: the cursor is decoded by the shared strict reader `strictJson` (source-literal integers only, no duplicate keys; `storedJson` now delegates to it) and must re-encode to the exact same base64url text. Same class: the upload body parser now uses `strictJson` too (nested duplicate keys and non-integer literals rejected); every other `Number()` of client or stored input in the module is digit-regex-gated or range-checked (listed in D16).
- Slice A2 round 4 on `f0bfed50` (Codex): CHANGES_REQUIRED, one P1.
  1. `withImportJson` re-read `batches` with only `id = ANY(...)`, without `merchant_id` in the same predicate (apps/api/AGENTS.md Prisma rule). Fixed: it takes the authenticated merchant id and binds `merchant_id = $1 AND id = ANY($2)`; `withLineJson` already bound it. Same class: the A1 upload answer now passes the authenticated merchant id (not `row.merchant_id`) to its issue-line and both text reads; every other query in the module was audited and already carries `merchant_id` beside the entity id (listed in D17).
- Slice A2 round 5 on `a1032a6c` (Codex): CHANGES_REQUIRED, one P1.
  1. The three reads authorized through the shared `readActorPermissions`, which reads the user by `id` alone (membership checked in memory), and `RbacService.getActorPermissions`, which reads the user by `id` alone again. Fixed: slice-local `readStatementActorPermissions` (`statement-read-actor.ts`) reads session, user and custom role with the authenticated `merchant_id` in the same predicate; 403 when the actor is not in the shop. Shared helpers on main left unchanged (other modules); platform follow-up recorded (D17).
- Slice A2 round 6 on `3af2f593` (Codex): CHANGES_REQUIRED, two P1.
  1. `PermissionsGuard` reads the user and device session by `id` alone before the handler (`rbac/rbac.service.ts`). Not changed: shared platform code on main used by every merged route, outside this Work Item's paths; the slice's own queries all bind `merchant_id` and its in-transaction actor re-read refuses an actor outside the shop. Recorded as decision D21 and the existing platform follow-up (D17).
  2. A stored JSONB `null` in `issues` on a VALID line decoded like SQL NULL and gave 200 `issues: []`. Fixed: `withLineJson` keeps SQL NULL (no text) apart from the text `null`, which is corrupt (non-retryable 500, D17). Same class: JSONB `null` in `raw_payload` and `batches` is covered by the same test and already fails closed.
- Slice A2 round 7: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Nothing is promoted yet (A3), so staged data is read-only evidence. The one-import read keeps the A1 issue list (issues of the first 100 lines that have any); the full list is paged through the lines read with `status` or `issue_code`. The A2 HTTP + PostgreSQL suite runs only in CI. Only the canonical template v1 is accepted: carrier exports must be mapped to it until carrier layouts exist. Negative adjustments are rejected. The upload is synchronous and holds the shop lock while the file is stored and its lines inserted (at most 50 000 lines per file). The HTTP + PostgreSQL suite and the migration were not executed locally.
