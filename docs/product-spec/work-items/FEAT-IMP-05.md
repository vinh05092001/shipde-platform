# FEAT-IMP-05 — Import a bank statement with inbound transactions, privacy and dedupe

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-05` |
| Feature ID | `FEAT-IMP-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 93, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`FEAT-RBAC-01`), private storage and the shared CSV reader and file checks of the import framework (`FEAT-COM-04` A1a). Does not depend on the unmerged `FEAT-IMP-01` raw file register (PR #748) or the unmerged `FEAT-IMP-04` carrier statement import. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slices A2 and A3, 2026-12-04); `MIMI` (Slice B bank statement import & promotion UI, 2026-12-06, under the Operator's standing authorization); `CODEX` (Phase 2 responsive keyboard follow-up, 2026-12-07, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Bank statements are restricted data: a counterparty name or free-text description leaked into the database or logs is a privacy incident, and a transaction counted twice or rounded would later prove a receipt that never happened (BR-BNK-04). |
| Allowed paths | `apps/api/src/bank-statements/**`, one import line in `apps/api/src/app.module.ts`, the body reader registration in `apps/api/src/body-parsers.ts`, two opt-in options of the shared CSV reader `apps/api/src/imports/imports.parser.ts` (D12, defaults unchanged), `apps/api/test-manifest/800-bank-statement-import.txt`, `prisma/schema.prisma` (two models, one Merchant relation line), `prisma/migrations/20261203122000_feat_imp_05_bank_statement_imports/`. Slice A2 adds new files under `apps/api/src/bank-statements/` (reads controller, service, query, views, route guard and their unit spec), the read guard registration in `apps/api/src/body-parsers.ts` and `apps/api/test-manifest/805-bank-statement-reads.txt`; it reuses the FEAT-IMP-04 A2 query splitter, cursor codec and shop-bound actor re-read, whose only change is exporting the existing `paging` reader of `apps/api/src/carrier-statements/statement-read-query.ts` (behavior unchanged), and adds no migration. Both slices: `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A3 adds new files `apps/api/src/bank-statements/bank-promotion*.ts` (controller, service, route guard, unit spec, supertest), two lines in `bank-statements.module.ts`, the route guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/807-bank-statement-promotion.txt`, `prisma/schema.prisma` (two models and their relation lines), `prisma/migrations/20261206120000_feat_imp_05_bank_transactions/`, `docs/product-spec/contracts/openapi.yaml` and `packages/contracts/src/{openapi,index}.ts`. Slice B adds `apps/web/src/features/bank-statements/**`, `apps/web/src/app/reconciliation/bank-statements/page.tsx`, `apps/web/src/tests/bank-statements.test.ts`, and `apps/web/e2e/bank-statements.interactions.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/feat-imp-05-keyboard-scroll` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main `8e13e2d49` |
| Pull Request | A1: #868 (merged, `feat/feat-imp-05-a1`). A2: #910 (merged, `feat/feat-imp-05-a2`). A3: merged (`feat/feat-imp-05-a3`). B: pending, proposed title `[FEAT-IMP-05] Slice B: bank statement import, masked lines and promotion UI (/reconciliation/bank-statements)` |

## Business outcome

A shop's accountant uploads the CSV export of the shop's bank account and sees at once whether it can be used: every transaction with its id, posting time, amount in whole VND, direction and transfer reference; how many inbound transactions are new candidates for carrier receipts; which lines repeat a transaction already imported; and every problem by row and field. Counterparty names of inbound transactions are kept only masked, outbound counterparties and free-text descriptions never leave the private raw file, the same file is never counted twice, and a transaction id that reappears with a different amount or time blocks the file instead of being silently overwritten. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-IMPORT-01 Data sources](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-IMP-05: inbound transactions, privacy and dedupe. FEAT-IMP-02: blocking vs non-blocking errors, no silent loss. |
| [Data lifecycle and imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Bank fields (transaction id, transfer reference, posting date, amount, direction); unrelated transaction PII masked or removed before ingestion; lifecycle UPLOADED → VALIDATING → BLOCKED/STAGED; no silent partial import; lineage (file, revision, row, raw payload/hash, mapping and normalization versions). |
| [Bank integrations](../docs/05-api-integrations/OMS-BANK-WEBHOOKS.md) | Initial mode is private CSV import; only inbound transactions are receipt candidates; raw bank file is restricted data. |
| [Canonical bank transaction](../contracts/imports/bank-transaction.schema.json) | `external_transaction_id`, `posted_at` (date-time), `amount_vnd` (integer ≥ 1), `direction` CREDIT/DEBIT, `transfer_reference`, `counterparty_name_masked`. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BNK-01 (exact batch reference may auto-match later, so the reference is kept exactly), BR-BNK-04 (received amounts need bank evidence, so a duplicate must never count twice). |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | Bank statements and raw files are Restricted. |
| [Schema](../docs/04-data/schema.dbml) | `bank_transactions` unique per tenant and `external_transaction_id`; promotion into it is a later slice. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Import settlement/bank". |
| [Security NFR](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | No full bank data in logs. |

## Preconditions and dependencies

No bank statement parser or transaction table exists (implementation inventory: `ABSENT`). The FEAT-COM-04 imports module is built for branch master data behind `iam:shop_config`; FEAT-IMP-01 and FEAT-IMP-04 are open PRs. This item therefore adds its own module and two tables, reuses the shared CSV reader, file checks (size, type, malware scan, SHA-256) and private storage without changing them, and copies none of the unmerged FEAT-IMP-04 code.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 stages, it does not promote.** A1 uploads, validates and stores the statement as STAGED or BLOCKED with every line. Promotion to `bank_transactions`, allocation, reading imports and the screen are later slices; nothing reads staged lines yet except the dedupe check of a later upload.
2. **D2 — Permission.** `reconciliation:import_settlement_bank` (Owner, Accountant, Finance). After the shop lock the grant is re-read with `RbacService.lockAndAuthorizeActor` in the write transaction. A session without its own shop gets 403 before the body is read: the route reader only sets the request aside and the controller reads the body after the guards and the shop check (D4). Statements belong to the shop; a bank account dimension is out of scope for A1, following the schema's uniqueness of a transaction id per tenant.
3. **D3 — Template v1.** One canonical CSV header (exact names, any letter case, any order): `transaction_id`, `posted_at`, `amount_vnd`, `direction`, and optional `transfer_reference`, `counterparty_name`, `description`. Bank-specific layouts become mapping versions later; `mapping_version` and `normalization_version` (both 1) are stored on every import. An unknown column is refused (it may hold data whose privacy class is unknown).
4. **D4 — Request and exact bytes.** `POST /api/v1/bank-statements/imports` with JSON `{file_name, content_base64}`. Base64 keeps the exact file bytes (BOM, line endings, encoding) for the private raw object and the SHA-256; only canonical base64 is accepted (round trip), because Node silently skips invalid characters. A route-scoped reader in `applyBodyParsers`, before the global JSON parser, records the content type and declared length, removes the length headers so the global JSON parser skips the request, and leaves the stream unread; after the guards and the shop check the controller reads it and accepts only `application/json` (optional `charset=utf-8`), valid UTF-8, no duplicate top-level key and at most the base64 size of the configured import limit plus 64 KiB; Content-Length is read as a decimal count. A malformed or oversized body is therefore 400/413 only for an authorized shop session; without a session it is 401, without the grant or a shop 403. The bytes then pass the FEAT-COM-04 file checks and must be strict UTF-8 without U+0000, else 400 `INVALID_ENCODING`.
5. **D5 — Values.** `transaction_id`: 1–128 characters `[A-Za-z0-9._:/-]`, starting alphanumeric, case kept. `posted_at`: RFC 3339 with an explicit offset (`Z` or `±HH:MM`, real calendar date, second < 60, offset ≤ 14 h, so `+14:00` is the last valid offset and `+14:30` is an error, a fraction of any length), read as the exact UTC instant (fraction kept as written without trailing zeros, at least 3 digits) for the canonical hash; the column stores it to the millisecond and `raw_payload` keeps the value as written; a value without an offset is an error, never guessed. `amount_vnd`: whole VND, 1–12 digits, at least 1 (`1.5`, `1,000`, `-5`, `0` are errors, never rounded); stored BIGINT, never read back into the response. `direction`: CREDIT or DEBIT (any case). `transfer_reference`: at most 140 characters, no control characters, kept exactly as written including surrounding spaces (BR-BNK-01), so `" GHN-BATCH-7"` is another reference than `GHN-BATCH-7`. A row with more cells than the header is `EXTRA_COLUMNS` even when the extra cells are empty.
6. **D6 — Privacy.** Before anything is written to the database: the counterparty name of a CREDIT line is masked to the first character of each word plus `***`; the counterparty of a DEBIT line is dropped (unrelated outbound PII); `description` is never stored outside the raw file; cells beyond the header are not stored. The line's `raw_payload` is the template cells after this redaction and `raw_sha256` hashes that payload; the original cells stay recoverable from the exact private raw file by row number. A counterparty name that is too long or has control characters only warns and is dropped.
7. **D7 — Dedupe.** A transaction is identified by its id; its canonical content is the SHA-256 of (id, instant, amount, direction, reference). Inside a file, a repeat with the same content is a `DUPLICATE_TRANSACTION` warning; with other content the later line gets a blocking `CONFLICTING_TRANSACTION`. Against the shop's earlier STAGED imports (BLOCKED imports are not trusted), the same rule applies, in one pass seeded with those imports (each line gets at most one dedupe issue; a conflicting copy never becomes known, so a second changed copy also conflicts instead of passing as its duplicate; a line whose reference failed validation has no canonical hash and never enters dedupe), so overlapping exports stage cleanly and a changed amount or time blocks the file. Duplicates are kept as evidence but never counted as candidates; `candidate_line_count` counts non-error, non-duplicate CREDIT lines.
8. **D8 — Errors.** Own catch-all filter: canonical errors pass with `code`, `message`, `retryable`, a string `next_action` and `fields` rebuilt from string `field`/`code`/`message` only; a 401 SESSION_INVALID always carries `next_action: LOGIN`; other HTTP errors get a generic code (5xx → 503); non-HTTP errors are 500 INTERNAL_ERROR without detail. Every 5xx writes one structured stderr line with the class name; a non-UUID correlation id is logged as `withheld:<uuid>`. All answers are `Cache-Control: private, no-store`, written with `res.end` (no ETag).
9. **D9 — Data, revisions, concurrency.** `bank_statement_imports` (revision per shop, STAGED/BLOCKED, file name, size, SHA-256, private storage path, rule versions, counts, author) and `bank_statement_import_lines` (row number, status, redacted raw payload and hash, transaction id, instant, amount, direction, reference, masked counterparty, canonical hash, duplicate flag, issues), lines bound to `(import_id, merchant_id)`. CHECKs: closed statuses and directions, SHA-256 formats, non-empty text, amount ≥ 1, masked counterparty only on CREDIT, complete canonical transaction on every non-ERROR line, duplicates only on WARNING lines, issues exactly on non-VALID lines, BLOCKED exactly when an error line exists. The upload runs in one READ COMMITTED transaction that first locks the shop row (`FOR NO KEY UPDATE`), so a later upload sees imports committed while it waited, both for the revision and the dedupe lookup. The same SHA-256 for the shop returns the stored import with 200 (no new revision, line or audit row). Unique indexes back revision and file; a residual collision is 409 CONFLICT (retryable). The exact bytes go to private storage under a fresh key inside the transaction; on failure the object is deleted unless a committed import references it. A storage failure is 503 STORAGE_UNAVAILABLE (retryable) with nothing written.
10. **D10 — Audit.** One `AuditLog` row per new import in the same transaction: revision, status, SHA-256, size, rule versions and counts. No file name (bank file names often carry account numbers), transaction id, reference, name or amount; the correlation id is recorded only when it is a UUID.
11. **D11 — Tests.** The HTTP + PostgreSQL suite overrides `StorageService` with an in-memory store to assert exact stored bytes and the storage-failure path, uses per-run transaction ids, the injected `DATABASE_URL`, the CI runner URL only when `GITHUB_ACTIONS` is `true`, and otherwise fails closed. The response lists the issues of the first 100 lines that have any, plus `issues_truncated`.
12. **D12 — Shared CSV reader boundary.** Bank statements need cells exactly as written and empty surplus cells reported, which the shared FEAT-COM-04 reader does not do. `parseCsv` gets two opt-in options, `keepCellWhitespace` (no trimming of data cells; headers still trimmed; a quote must be the first character of a cell; an all-blank record is still skipped) and `keepEmptySurplus` (an empty cell beyond the header width becomes an empty `__extra_<n>` key). Only `readBankStatement` passes them; FEAT-COM-04 imports and carrier statements call `parseCsv` without options and keep their behavior, checked by their unit specs. A later caller may add its own options to the same object.

### Slice A2 decisions (Claude, 2026-12-04)

13. **D13 — Routes and permission.** `GET /api/v1/bank-statements/imports` (list), `GET …/imports/{import_id}` (one import) and `GET …/imports/{import_id}/lines` (its lines), all behind `reconciliation:import_settlement_bank` like the upload (D2). A session without its own shop is 403 before the path, the query or any shop data is read. Each read is one REPEATABLE READ snapshot with ordinary reads: the session, the user and a custom role are re-read with the shop bound in the same predicate (the FEAT-IMP-04 A2 actor reader, reused unchanged), the grant is checked, then the query is validated, then the rows, so a page never mixes two states of the shop. Statements belong to the shop; there is no carrier account or bank account scope (D2).
14. **D14 — Query.** The query string is split by hand from the raw request target with the FEAT-IMP-04 A2 splitter: an unknown key (reported without its name), a repeated key or an undecodable segment is 400 `VALIDATION_ERROR`. List: `limit`, `cursor`. One import: no parameter. Lines: `status` (VALID, WARNING, ERROR), `direction` (CREDIT, DEBIT, exact upper case as stored), `issue_code` (`^[A-Z][A-Z0-9_]{0,63}$`, a line carrying at least one issue with that code), `limit`, `cursor`; filters combine with AND. `limit` is 1–100, default 50.
15. **D15 — Paging.** An opaque `next_cursor` bound to its listing (kind, shop, import and every line filter), encoded and strictly decoded by the FEAT-IMP-04 A2 cursor codec: imports newest revision first (the cursor holds the last revision, exclusive), lines in row order (the last row number, exclusive). A cursor from another listing, shop, import or filter set, or any other spelling, is 400 `INVALID_CURSOR`. `next_cursor` is null on the final or an empty page.
16. **D16 — Masked fields only.** The list shows each import's stored facts without its issues (`BankStatementImportSummary`); one import is answered exactly as the upload answered it (`BankStatementImport`, issues of its first 100 lines that have any). A line shows its row number, status, transaction id, posting instant (stored milliseconds), integer VND amount, direction, transfer reference, masked counterparty, duplicate flag, raw and canonical hashes, the redacted raw payload (D6: masked inbound name, no outbound name, no description) and every issue as field, code and severity. Never shown: the tenant, the private storage path, the raw file and line ids. A stored value outside the A1 invariants (status, direction, amount outside 1…10^12−1, hash format, issue shape, payload that is not an object of strings, issues present exactly on non-VALID lines) is never shown: non-retryable 500 `INTERNAL_ERROR`.
17. **D17 — Not found and transport.** Malformed, unknown and other-shop import ids are the same 404 `RESOURCE_NOT_FOUND`, answered after authorization. A route guard registered in `applyBodyParsers` rewrites an undecodable import id (`%FF`) to a fixed unknown id, so the guards answer 401/403 first and then the canonical 404, and answers a GET or HEAD with a body with the canonical 400 without reading it. Answers use the A1 filter (D8), `Cache-Control: private, no-store`, written with `res.end` (no ETag, no 304).

### Slice A3 decisions (Claude, 2026-12-04)

A3 was built before the A2 reads (PR #910) merged and reads no A2 code. Its decision and AC numbers follow A2's (D13–D17, AC-07…12).

18. **D18 — Route and permission.** `POST /api/v1/bank-statements/imports/{import_id}/promotion` with no body, behind `reconciliation:import_settlement_bank` like the upload (D2). A session without its own shop is 403 before the id is looked at. The write runs in one READ COMMITTED transaction that first takes the A1 shop lock (`FOR NO KEY UPDATE`, so uploads and promotions of one shop are serialized) and re-reads the grant with `RbacService.lockAndAuthorizeActor`. A malformed, unknown or other shop's import id is the same 404 `RESOURCE_NOT_FOUND`, answered after authorization. A route guard registered in `applyBodyParsers` rewrites an undecodable id (`%FF`) to a fixed unknown id and answers any body with the canonical 400 without reading it (the FEAT-BNK-01 D10 rule, reusing its `hasBody`). 201 for a new promotion, 200 for a replay; answers use the A1 filter (D8), `Cache-Control: private, no-store`.
19. **D19 — What is promoted.** Only a STAGED import (a BLOCKED one is 409 `IMPORT_NOT_STAGED`, nothing written). One `bank_transactions` row per non-ERROR line that is not a duplicate (D7), inbound and outbound alike (the schema's `bank_transactions` carries a direction; allocation reads only CREDIT): transaction id, posting instant (the stored milliseconds), integer VND amount, direction, transfer reference exactly as staged, masked counterparty (CREDIT only, D6), canonical hash and lineage to the staged line (import, line, row number). A duplicate line is evidence, never a second transaction: its transaction is the earlier line's. Unique per shop and transaction id (schema `bank_transactions`), never across shops.
20. **D20 — A transaction is never promoted twice or overwritten.** Under D7 a later copy of a staged transaction is a duplicate or blocks its file, so a candidate id should never be held already; if one is (for example a line staged before this rule existed), the request is 409 `TRANSACTION_ALREADY_PROMOTED` and nothing is written (all or nothing). A residual unique collision is 409 `CONFLICT` (retryable).
21. **D21 — Once per import, with actor and source file.** One `bank_statement_promotions` row per import (unique import id) records actor, time, the counts (transactions, inbound, outbound, duplicate lines left out) and the FEAT-IMP-01 raw source file of type `BANK_STATEMENT` with the same SHA-256 in the same shop when one is held (found by checksum, never named by the client; null otherwise). Every promoted transaction references its promotion. A replay answers 200 with the stored promotion and writes nothing. The import stays STAGED: FEAT-BNK-01/02/03 read STAGED imports and lines and are unchanged; promotion is a separate fact.
22. **D22 — Audit.** One `AuditLog` row `bank_statement_import.promoted` per new promotion in the same transaction: revision, the counts and whether a source file is linked; the correlation id only when it is a UUID. No file name, transaction id, reference, name or amount.
23. **D23 — Deferred to a later slice (A4).** The correction path for a conflicting transaction, the `import.promoted` outbox event, reading `bank_transactions`, and moving the FEAT-BNK consumers from staged lines to promoted transactions.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-COM-04 imports module except the opt-in reader options of D12, no change to `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Stage a bank statement (this branch) | Tables, upload API, contract, AC-01…06. One endpoint: module about 816 lines including its route-scoped body reader (139) and catch-all filter (102), migration 108, OpenAPI 147. Above the 600-line target because the reader, filter, privacy redaction and dedupe cannot be split from the endpoint without shipping an unsafe slice. |
| A2 — Read imports and lines | List imports, one import, its lines with filters (status, direction, issue code) and paging; masked fields only; AC-07…12, D13–D17. No migration: the A1 unique `(merchant_id, revision)` and `(import_id, row_number)` indexes back both orderings. |
| A3 — Promote (this branch) | Promote a STAGED import into `bank_transactions` (unique per shop and transaction id) with actor and time; link the FEAT-IMP-01 source file by checksum. AC-13…17, D18–D23. About 450 production lines: promotion service, controller, route guard, migration (two tables), OpenAPI. |
| A4 — Correct and publish | A correction path for conflicting transactions, the `import.promoted` event, reading promoted transactions. |
| B — SCR-IMPORT-01 bank statement screen (`/reconciliation/bank-statements`, this branch) | Upload CSV v1 statements, inspect revision history, SHA-256 hashes, candidate/duplicate/error counts, filter masked lines (`status`, `direction`, `issue_code`, cursor pagination), and promote STAGED imports body-free (`AC-IMP-05-18`). |

## In scope

A1: the two tables and migration, `POST /api/v1/bank-statements/imports`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests. A2: `GET /api/v1/bank-statements/imports`, `GET /api/v1/bank-statements/imports/{import_id}` and `GET /api/v1/bank-statements/imports/{import_id}/lines` with their route guard, OpenAPI and generated types, unit tests and an HTTP + PostgreSQL spec. A3: `POST /api/v1/bank-statements/imports/{import_id}/promotion`, tables `bank_transactions` and `bank_statement_promotions`, contract, unit tests and an HTTP + PostgreSQL spec.

## Out of scope

Correcting conflicting transactions and the promotion event (A4), bank allocation (FEAT-BNK-*), bank accounts as a dimension, bank-specific layouts and XLSX, bank APIs, the screen, and any change to other import modules.

## Business rules and edge cases

- The tenant comes only from the session; a body with `merchant_id` or any other unknown key is rejected.
- Blank lines are skipped by the shared reader; row numbers count data records after the header.
- A file with only warnings (duplicates, dropped bad names) is STAGED; one blocking line blocks the whole file, with every line kept.
- The same instant written with another offset is the same transaction.
- Another shop uploading the same bytes or transaction ids gets its own import and no duplicates: dedupe never crosses shops.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, the grant re-read in the write transaction; cross-tenant negative test.
- [x] Money is integer VND; invalid amounts are errors, never rounded.
- [x] Exact raw bytes in private storage; row number, redacted payload and hash per line (lineage).
- [x] Counterparty names masked or dropped, descriptions never stored; audit and logs carry no bank data.
- [x] No silent partial import; every excluded line has a visible issue.

## UI states

Slice B (`/reconciliation/bank-statements`) implements upload (CSV picker or paste with client-side filename/UTF-8 base64 encoding), STAGED/BLOCKED/duplicate-file feedback, paged revision history, import detail issues, filtered/paged masked line inspection (enforcing D6 DEBIT counterparty absence), body-free promotion (`201` new / `200` replay / `409` conflict), forbidden (`ForbiddenPanel`), session expired (`SessionScreen`), and retryable error (`ErrorPanel`) states.

S11 follow-up (AC-IMP-05-18, 2026-12-10). Show Vietnamese labels for import states, line directions, issues and filters. Keep the D3 headers in a downloadable blank CSV template and the D14 filter values on the wire. The bank statement unit and interaction specs cover the labels, file selection and filtered request. Additional allowed paths: `apps/web/src/lib/labels/bank-statements.ts` and `apps/web/src/components/ui/FilePicker.tsx`.

## API, event and data impact

A1: new tables `bank_statement_imports` and `bank_statement_import_lines` (additive migration). New operation `importBankStatement` and schemas `BankStatementImportInput`, `BankStatementImport`, `BankStatementIssue`, `BankStatementImportResponse`; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

A2: new read operations `listBankStatementImports`, `getBankStatementImport` and `listBankStatementImportLines`; new schemas `BankStatementImportSummary`, `BankStatementImportListResponse`, `BankStatementLineIssue`, `BankStatementLine`, `BankStatementLineListResponse`, exported from `@shipde/contracts`. No migration, no write, no audit row (reads), no change to the upload.

A3: new tables `bank_transactions` and `bank_statement_promotions` (additive migration). New operation `promoteBankStatementImport` and schemas `BankStatementPromotion`, `BankStatementPromotionResponse`, exported from `@shipde/contracts`. No outbox event (A4), no change to an existing operation or to the import status.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-05-01 | A1. An accountant imports a clean statement with an inbound and an outbound transaction. | 201 STAGED, revision 1, file SHA-256 of the exact bytes kept in private storage; each line with row number, instant, integer VND, direction, redacted payload and hash; the inbound name masked, the outbound name and descriptions absent; one candidate; one audit row without file name or bank data. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-05-02 | A1. A line has an invalid amount, impossible or offset-less time, invalid direction, bad id or extra cells; another has a bad counterparty name. | Blocking issues make the import BLOCKED with every line kept; issues name row, field, code and severity without values; a bad name only warns and is dropped. | unit + integration |
| AC-IMP-05-03 | A1. The file is not template v1 or not UTF-8, or the body is malformed, has a duplicate or unknown key, non-canonical base64, a bad name, or is too large. | 400 or 413 canonical error with meta.correlation_id; nothing is stored. | unit + integration |
| AC-IMP-05-04 | A1. The same file again; a file repeating a staged transaction; a transaction repeated with other content. | Same import with 200 and no new revision, line or audit row; the repeat is a DUPLICATE_TRANSACTION warning and not a candidate; other content is CONFLICTING_TRANSACTION and BLOCKED. | unit + integration |
| AC-IMP-05-05 | A1. No session, a role without the grant, and another shop uploading the same file. | 401 and 403 with nothing written; the other shop gets its own revision 1 with no duplicates. | integration, HTTP + PostgreSQL |
| AC-IMP-05-06 | A1. A handler fails with a non-HTTP error, or private storage is down. | 500 INTERNAL_ERROR without detail and one structured log line without the correlation text; storage down is 503 retryable with no import left. | unit filter + integration |
| AC-IMP-05-07 | A2. An accountant lists the shop's bank imports, more than one page. | 200 newest revision first with stored counts, status, hash and rule versions, no issues, no storage path or tenant; `next_cursor` continues exactly after the last revision and is null on the last page. | unit + integration |
| AC-IMP-05-08 | A2. The accountant opens one import; a malformed, unknown or other shop's id. | 200 with the import exactly as the upload answered it (issues of its first 100 lines with any, `issues_truncated`); the others are the same 404. | unit + integration |
| AC-IMP-05-09 | A2. The accountant lists an import's lines filtered by status, direction and issue code, paged. | Only matching lines in row order, each with integer VND, stored instant, masked inbound name, no outbound name or description, raw and canonical hashes and its issues; the cursor is bound to the import and filters. | unit + integration |
| AC-IMP-05-10 | A2. A query has an unknown, repeated or undecodable key, an out-of-range limit, a bad filter value or a cursor from another listing. | 400 VALIDATION_ERROR naming the parameter (an unknown key without its name); nothing read. | unit + integration |
| AC-IMP-05-11 | A2. No session, a role without the grant, a shopless session, a GET with a body, an undecodable id. | 401, 403, 403, 400 without reading the body, and 404 after the guards. | unit + integration |
| AC-IMP-05-12 | A2. A stored import or line breaks the A1 invariants. | Non-retryable 500 INTERNAL_ERROR; the value is never shown. | unit |
| AC-IMP-05-13 | A3. An accountant promotes a STAGED import with an inbound, an outbound and a duplicate line. | 201: one bank transaction per non-duplicate line with id, instant, integer VND, direction, reference, masked inbound name and lineage; the duplicate is not promoted; the promotion records actor, time and counts and links the FEAT-IMP-01 raw file of the same checksum when held; one audit row without bank data; the import stays STAGED. | unit + integration |
| AC-IMP-05-14 | A3. The same import is promoted again. | 200 with the stored promotion; no new transaction, promotion or audit row. | unit + integration |
| AC-IMP-05-15 | A3. A BLOCKED import; an import whose transaction id is already promoted. | 409 IMPORT_NOT_STAGED; 409 TRANSACTION_ALREADY_PROMOTED; nothing written. | unit + integration |
| AC-IMP-05-16 | A3. No session, a role without the grant, a shopless session, a malformed, unknown or other shop's id, an undecodable id, a request with a body. | 401, 403, 403, the same 404 after the guards, 404, and 400 without reading the body. | unit + integration |
| AC-IMP-05-17 | A3. Another shop promotes its own import holding the same transaction ids. | 201 with its own transactions: uniqueness is per shop. | integration, HTTP + PostgreSQL |
| AC-IMP-05-18 | B. Operator uploads a CSV bank statement, inspects masked lines with status/direction/issue_code filters, promotes STAGED import without body, handles 401/403/409/500 safely, and passes WCAG 2.1 AA axe checks. | Strict API decoder rejects unexpected fields or unmasked DEBIT counterparties; interactive UI renders upload/history/lines/promotion states cleanly with zero axe violations. | unit (`bank-statements.test.ts`) + Playwright Chromium & AxeBuilder (`bank-statements.interactions.spec.ts`) |

## Task breakdown

- [x] T01 — Record D1–D11 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D13–D17 and the A2 matrix (AC-07…12).
- [x] T06 — A2 unit tests, reads module and contract; unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL spec in CI.
- [x] T08 — Record D18–D23 and the A3 matrix (AC-13…17).
- [x] T09 — A3 unit tests, promotion module, migration and contract; unit rows GREEN.
- [ ] T10 — Run the A3 HTTP + PostgreSQL spec in CI.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-IMP-05 --file docs/product-spec/work-items/FEAT-IMP-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bank-statements/bank-statements.unit.spec.ts src/bank-statements/bank-statements.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/bank-statements/bank-statements.controller.ts:22` — route, guards, permission and the shop-session check before the body.
- `apps/api/src/bank-statements/bank-statements.service.ts:98` — file checks, shop lock, in-transaction grant, duplicate file, dedupe lookup, revision, private storage, lines and audit.
- `apps/api/src/bank-statements/bank-statement-lines.ts:138` — template v1, line validation, privacy redaction and in-file dedupe (pure); `settleBankStatement` at line 185 adds the earlier-import dedupe and statuses.
- `apps/api/src/bank-statements/bank-statement-input.ts:38` — strict body and canonical base64.
- `apps/api/src/bank-statements/bank-statement-body-parser.ts:89` — route reader that sets the body aside; `readBankStatementBody` reads it after authorization with the duplicate-key check.
- `apps/api/src/imports/imports.parser.ts:11` — opt-in `ParseCsvOptions` (D12).
- `apps/api/src/bank-statements/bank-statements.filter.ts:53` — catch-all canonical error envelope.
- `prisma/migrations/20261203122000_feat_imp_05_bank_statement_imports/migration.sql:1` — tables, keys, CHECK constraints.
- `apps/api/src/bank-statements/bank-statement-reads.controller.ts` — A2 routes and the shop-session check (D13).
- `apps/api/src/bank-statements/bank-statement-reads.service.ts` — REPEATABLE READ snapshot, grant re-read, tenant-bound queries, filters and cursors (D13–D15, D17).
- `apps/api/src/bank-statements/bank-statement-read-views.ts` — masked line and import views, fail-closed invariants (D16).
- `apps/api/src/bank-statements/bank-statement-read-query.ts` and `bank-statement-reads-guard.ts` — query rules (D14) and the path/body guard (D17).
- `apps/api/src/bank-statements/bank-promotion.controller.ts` — A3 route, guards, permission and the shop-session check (D18).
- `apps/api/src/bank-statements/bank-promotion.service.ts` — shop lock, grant re-read, tenant-bound import, replay, STAGED and held-transaction checks, raw file link, promotion, transaction copy and audit (D18–D22).
- `apps/api/src/bank-statements/bank-promotion-route-guard.ts` — undecodable id rewrite and body refusal (D18).
- `prisma/migrations/20261206120000_feat_imp_05_bank_transactions/migration.sql:1` — `bank_statement_promotions` and `bank_transactions`, keys and CHECK constraints (D19, D21).

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/bank-statements/bank-statements.unit.spec.ts` — 7 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-05-01 | `apps/api/src/bank-statements/bank-statements.unit.spec.ts` | RED with the counterparty stored unmasked: the clear name reaches the line (AC-IMP-05-01 fails). GREEN: pass. |
| AC-IMP-05-04 | same | RED with the earlier-import lookup ignored: an already staged transaction becomes a second candidate (AC-IMP-05-04 fails). GREEN: pass. |
| AC-IMP-05-03 | same | RED with the base64 round trip removed: non-canonical base64 is accepted (AC-IMP-05-03 fails). GREEN: pass. |
| AC-IMP-05-02, 06 | same | GREEN: line issues and blocking; filter hides unexpected errors, rebuilds fields, adds LOGIN. |
| AC-IMP-05-04 (review round 1) | `apps/api/src/bank-statements/bank-statements.unit.spec.ts` | RED at `c3bf0d04`: with an earlier STAGED `FT001`, two changed copies gave `[CONFLICTING, DUPLICATE]` (1 error, 1 warning, 1 duplicate) instead of two conflicts. Reverting only the reference guard: a line with a rejected reference still got a canonical hash and a dedupe issue. GREEN: one seeded pass, pass. |
| AC-IMP-05-02, 03 (review round 1) | same | RED at `c3bf0d04`: `+14:30` read as an instant; `.csv` accepted as a file name (OpenAPI `minLength: 5`). Each fix reverted alone makes the row fail. GREEN: pass. |
| AC-IMP-05-02, 04 (review round 3) | `apps/api/src/bank-statements/bank-statements.unit.spec.ts` | Run under Bun (no local Node) through a temporary `bun:test` harness outside the repo that stubs the Nest guards, service and `@shipde/config`: `bun test <harness>` 10/10 pass. RED at `97b3d6fa`: `" GHN-BATCH-7"` read as `GHN-BATCH-7` and the copy was a duplicate warning; `TX1,…,CREDIT,` under four headers staged; `.123456Z` was INVALID_DATE. Each fix reverted alone (reader options off, reference read trimmed, fraction capped at 3 digits or cut to milliseconds) makes its row fail. GREEN: pass. The FEAT-COM-04 `import-rows` (4/4) and carrier statement (6/6) unit specs pass unchanged. |
| AC-IMP-05-05 (review round 3) | same | RED at `97b3d6fa`: the route reader answered `{not json` with 400 before the guards and consumed the stream. GREEN: the reader calls `next` with the stream unread and the length headers removed; a shopless actor gets 403 with the stream still unread; with a shop, malformed JSON is 400 and an oversized body 413. The supertest adds 401/403/400 for a malformed body without session, without grant and with a shop (CI). |
| AC-IMP-05-07…12 (A2) | `apps/api/src/bank-statements/bank-statement-reads.unit.spec.ts`, `bank-statement-read-rules.unit.spec.ts` | `bun test` from `apps/api`: 7/7 pass; the A1 unit spec and the FEAT-IMP-04 A2 reads spec (shared splitter, `paging` now exported) still pass (27/27 together). RED: dropping the direction filter fails AC-09; dropping the "masked name only on CREDIT" check fails AC-12. Type-checked with `tsgo` including the specs. |
| AC-IMP-05-07…11 (A2) | `apps/api/src/bank-statements/bank-statement-reads.supertest.spec.ts` | Written and type-checked; not run locally (no database by rule); CI runs it through `apps/api/test-manifest/805-bank-statement-reads.txt`. |
| AC-IMP-05-13…16 (A3) | `apps/api/src/bank-statements/bank-promotion.unit.spec.ts` | `bun test` from `apps/api`: 6/6 pass; with the A1 and FEAT-BNK-01 unit specs 26/26. RED: removing the held-transaction refusal fails AC-15; dropping `NOT l.is_duplicate` from the copy fails AC-13. `tsgo --noEmit` and `tsgo -p tsconfig.spec.json` pass; oxlint clean. |
| AC-IMP-05-13…17 (A3) | `apps/api/src/bank-statements/bank-promotion.supertest.spec.ts` | Written and type-checked; not run locally (no database by rule); CI runs it through `apps/api/test-manifest/807-bank-statement-promotion.txt`. |
| AC-IMP-05-01…06 | `apps/api/src/bank-statements/bank-statements.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Round 1 at `c3bf0d04`: CHANGES_REQUIRED (3 × P1).
  - Dedupe ran twice (in the file, then against earlier imports, skipping in-file duplicates), so two changed copies of a staged transaction gave one conflict and one duplicate warning, and a row could get two dedupe issues. Fix: a single pass in `settleBankStatement` seeded with earlier STAGED hashes; conflicting copies never become known. Same class: a line with a rejected `transfer_reference` no longer hashes as `null` and enters dedupe.
  - `file_name` `.csv` passed while OpenAPI says `minLength: 5`. Fix: at least 5 characters after trimming.
  - `posted_at` offsets `±14:01`…`±14:59` were accepted. Fix: offset in minutes ≤ 840.
- Round 2 at `3bf5f135`: PASS. Merges with main at `2196ca50` and `c146c3f3`: PASS.
- Round 3 at `97b3d6fa`: CHANGES_REQUIRED (4 × P1).
  - Quoted cells were trimmed by the shared reader, so `" GHN-BATCH-7"` hashed like `GHN-BATCH-7` (duplicate instead of the D7 conflict; BR-BNK-01 keeps the reference exactly). Fix: `keepCellWhitespace` reader option for bank statements and the reference read from the untrimmed cell (D5, D12).
  - The shared reader dropped empty surplus cells, so `TX1,2026-11-30T10:00:00Z,100,CREDIT,` staged. Fix: `keepEmptySurplus` reader option; the row is `EXTRA_COLUMNS` (D12).
  - `posted_at` fractions were capped at 3 digits. Fix: any length; the canonical instant keeps every digit (no rounding), the column stores milliseconds.
  - The body was read and judged before the guards and the shop check. Fix: the route reader only sets the body aside; the controller reads it after the shop check (D2, D4). Same class: 401 and the missing grant also come before any body error now.
- Round 4 at `55dbae12`: Claude PASS; Codex CHANGES_REQUIRED (3 × P1).
  - The fraction's trailing zeros were cut with `/0+$/`, which rescans a long inner run of zeros quadratically (RED: 200 000 zeros then `1` took 36 s). Fix: a linear scan from the end.
  - `Date.UTC` reads years 0-99 as 1900-1999, so `0099-01-01T10:00:00.123456Z` was `INVALID_DATE`. Fix: `setUTCFullYear`/`setUTCHours` (D5).
  - The counterparty was trimmed before the control-character check, so a quoted `"Alice<TAB>"` was kept as `A***` with no warning. Fix: the check reads the cell as written, the mask uses the trimmed name (D6, AC-IMP-05-02).
  - RED/GREEN: bun:test harness outside the repo, 0/3 at `55dbae12`, 3/3 after; the repo unit spec adds the "review round 4" test (CI runs it).
- Round 5 at `856636bf`: CHANGES_REQUIRED (1 × P1): a counterparty cell holding only a tab trimmed to empty, so the warning was skipped. Fix: the warning keys on the cell as written (`rawName && badName`); RED/GREEN in the bun harness and a "review round 5" unit test.
- Round 6 at `7c53d9e1`: CHANGES_REQUIRED (1 × P1): `file_name` was trimmed before the control check, so `"\tstatement.csv"` was accepted. Fix: the control check reads the name as sent; same class swept: every required line cell is refused when the cell as written holds a control character (a tab trimmed off `"\tTX1"`), CRLF files unaffected. Also repaired the round-5 unit test, whose `\n` escapes had been written as raw newlines (unterminated string). RED 0/2 → GREEN 2/2 in the bun harness.
- Round 7 at `4362e639`: CHANGES_REQUIRED (1 × P1): a blank record wider than the header (`,,,,` under four headers) was skipped as blank before the surplus check, so the import staged. Fix: with `keepEmptySurplus` the reader keeps a blank record wider than the header, which then blocks as `EXTRA_COLUMNS` (D12); a header-width blank record is still skipped and the default reader is unchanged. RED 1/2 → GREEN 2/2 in the bun harness; "review round 7" unit test.
- Round 8 at `c4310fde`: CHANGES_REQUIRED (1 × P1): the upload transaction inherited the database isolation level; under a `REPEATABLE READ` default a second upload waiting on the shop lock could miss the first (409 instead of the stored import). Fix: the transaction sets `isolationLevel: ReadCommitted` (D9).
- Round 9: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

### Phase 2 responsive keyboard receipt (2026-12-07)

Scope and acceptance follow AC-IMP-05-18. Give the import history and line table scroll wrappers Vietnamese accessible names, keyboard tab stops and visible focus indicators. The existing API requests, permissions and data stay in place.

- RED at `c6faca6cc5a8dc9840c0b9547ab8c654dddbd1ff` with synthetic Chromium fixtures. At 390px, the line table scrolls sideways and Axe reports `scrollable-region-focusable` on the unfocusable wrapper. Its desktop case passes.
- GREEN on a compiled Next build with this UI patch. Tab from the filter moves focus to the named line region. ArrowRight scrolls that region at 390px. Upload, warning filter, masked values and body-free promotion still pass. At 1440 × 900 and 390 × 844, document overflow, WCAG 2.1 A/AA Axe violations and console/page errors were zero.
- UI audit, scoped oxlint, Biome and web TypeScript passed. Focused serial Playwright passed 3 of 7 combined interaction cases and `bun test apps/web/src/tests/bank-statements.test.ts` (2 of the 14 combined cases) passed. Two production route cases for this Work Item passed with one Chromium worker and loopback responses.
- Inspected `bank-import-lines-{1440,390}.png and bank-import-promoted-{1440,390}.png` under `shipde-ops/shots/20261207-phase2-reconciliation-fixed`. Exact reproduction and the local build and browser logs are indexed in `shipde-ops/PHASE-2-ROUTE-EVIDENCE-20261207.md`. Hosted CI and exact-head review are separate.

## Residual limitations

Imports and lines can be read (A2). A3 promotes a STAGED import into `bank_transactions`, but nothing reads them yet and the FEAT-BNK consumers still read staged lines (A4). Only the canonical template v1 is accepted: bank exports must be mapped to it, including an explicit time offset. Transaction ids are deduplicated per shop, not per bank account, so two banks reusing an id would block a file (visible, never silent) until bank accounts exist. A conflicting transaction cannot yet be corrected (A4). The upload is synchronous and holds the shop lock while the file is stored and its lines inserted (at most 50 000 lines per file). The `posted_at` column keeps milliseconds; finer digits live in `raw_payload` and the canonical hash only. The body of an upload is buffered by the connection while the guards run (bounded by the read limit once read). Round 3 was verified without local Node (Bun harness); typecheck, lint and the HTTP + PostgreSQL suite run in CI. The HTTP + PostgreSQL suite and the migration were not executed locally.

## UI follow-up — Bind bank statement promotion to the selected revision (2026-12-08)

- Scope. Bank statement selection and promotion, plus its existing interaction spec.
- Acceptance. Bind the displayed detail, line data and promotion controls to the current selection and keep late responses from an obsolete request from updating the active panel.
- Evidence. Six Chromium cases and two focused Bun tests passed. A two-revision case verified keyboard operation, delayed selection, and retry. Both viewports passed Axe and no-overflow checks.
- Verification limits. Chromium used fixture responses. No deployment, schema or API contract change.

### Follow-up receipt (2026-12-08)

- `2026-12-08` (PR #1298): Bound Load More pagination in `BankStatementsPanel.tsx` to `appliedFilters` instead of unsubmitted draft form inputs, with Chromium Playwright regression coverage.

## Form error verification

A rejected upload on `/reconciliation/bank-statements` now marks the field at fault (file name or CSV content) with `aria-invalid="true"`, links it to the `role="alert"` notice through `aria-describedby` and moves keyboard focus to it, without posting. Editing that field or picking a file clears the mark. Chromium passed the new rejected-upload case with the existing seven cases; typecheck, targeted lint, format and the unit tests passed.

## UI follow-up — Start bank statement imports empty (2026-12-10)

- Decision. Open the upload form with an empty file name and CSV body. Show a file name example only as a placeholder and list the required CSV columns in the label.
- Acceptance (AC-IMP-05-18). Submitting the untouched form focuses the file name and shows its Vietnamese validation message. With only a valid file name, validation focuses the CSV field. Both cases send zero upload requests. After the accountant enters both fields, the request carries the entered name and CSV bytes.

## UI follow-up — Review bank statements on desktop and mobile (2026-12-10)

- Decision. Accept a dropped CSV alongside file selection and paste. Keep the D3 headers in the downloadable template. History status counts cover the revisions loaded so far (D14). Line status counts cover the full selected revision. Show file checksums and request references under “Chi tiết kỹ thuật”.
- Acceptance (AC-IMP-05-18). Both tables stack at 390 px and retain their named keyboard regions. Status, direction and known issues apply immediately. A custom issue applies on Enter, and pagination uses the last successful filters. Checks cover retry, masked fields and promotion of the selected revision.
- Evidence. The forbidden-state test first exposed a visible request reference. All 9 bank statement interactions and both route permission checks passed in Chromium with fixture responses, including zero axe violations at 390 and 1440 px. Web typecheck, all 261 web unit-test files, Biome, oxlint and the style and VND guard passed.
