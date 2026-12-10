# FEAT-IMP-01 — Keep every uploaded statement file as immutable, checksummed evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-01` |
| Feature ID | `FEAT-IMP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 89, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`reconciliation:import_settlement_bank`), private object storage (`StorageService`, ADR-005) and the audit log. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Bank and carrier statements are Restricted data. A cross-tenant read, a silently replaced file or an audit row with an account number breaks financial lineage or privacy. |
| Allowed paths | `apps/api/src/raw-imports/**`, one additive import in `apps/api/src/app.module.ts`, one parser registration and (A2) one path guard registration in `applyBodyParsers` (`apps/api/src/body-parsers.ts`), test manifests `apps/api/test-manifest/530-raw-imports.txt`, `1690-raw-import-download.txt` and (A3) `1695-raw-import-revisions.txt`, its use in the raw-import supertest setup, `prisma/schema.prisma` (new model + Merchant relation), `prisma/migrations/20261202160000_feat_imp_01_raw_source_files/`, (A3) `prisma/migrations/20261205130100_feat_imp_01_raw_source_revisions/` (new table plus one additive unique index on `raw_source_files`) and one registration line of the A3 supersede body reader in `applyBodyParsers`, test registration in `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, (B1) `apps/web/src/features/raw-imports/**`, `apps/web/src/app/reconciliation/data-sources/**`, one navigation entry in `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/raw-imports-*.test.ts` and `apps/web/e2e/raw-imports*`, this Work Item and its register row. Never `apps/api/src/imports/**` (FEAT-COM-04, open follow-up #718). |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-imp-01-b3` |
| Pull Request | A1 #748 (merged, branch `feat/feat-imp-01-a1`). A2 #838 (merged). A3 #933 (merged, branch `feat/feat-imp-01-a3`). B1 #952 (merged). B2 #994 (merged, branch `feat/feat-imp-01-b2`). B3 pending on `feat/feat-imp-01-b3`, proposed title `[FEAT-IMP-01] Slice B3: see a statement file's revision history and replace it with a corrected file from the data sources screen`. |

## Business outcome

A finance user or shop owner uploads a carrier settlement statement or a bank statement. Ship Dễ keeps the exact bytes privately, with a SHA-256 checksum, size, safe original name, uploader and upload time that nobody can rewrite afterwards. Uploading the same file again returns the record already held instead of creating a second copy. Later import steps (FEAT-IMP-02..05) and audit runs can cite this record as the raw source of every normalized row. [Feature catalog, import governance](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Import lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md#import-lifecycle)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) FEAT-IMP-01 | Hash, metadata, revision and lineage. FEAT-IMP-04/05 own parsing of carrier and bank statements. |
| [Import lifecycle and Lineage](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md#import-lifecycle) | UPLOADED: private object stored, malware check and hash. Normalized records later store `source_file_id`, revision, sheet, row and raw hash. |
| [Domain model, Modeling rules](../docs/04-data/DOMAIN-MODEL-ERD.md#modeling-rules) | Entity `SourceFile`. Raw import payloads are immutable and stored separately from normalized fields. |
| [ADR-005 and ADR-007](../docs/06-architecture/ADR.md) | S3-compatible private storage for raw files. Raw import is never overwritten. |
| [Data classification](../docs/04-data/DATA-DICTIONARY.md#data-classification) | Bank statements and raw files are Restricted. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) "Import settlement/bank" | Owner and Finance: full; Ship Dễ operator: scoped; everyone else denied. Maps to permission `reconciliation:import_settlement_bank` (OWNER, ACCOUNTANT, FINANCE). |
| [UC-AUD-01](../docs/02-business/USE-CASES.md) and [STATE-MACHINES, Import and audit run](../docs/02-business/STATE-MACHINES.md) | Sources are validated before a snapshot. A1 creates only the UPLOADED evidence; VALIDATING onwards belongs to FEAT-IMP-02. |
| [Internal API conventions](../docs/05-api-integrations/INTERNAL-API.md#api-conventions) | Session-derived tenant, pagination, canonical error envelope with `meta.correlation_id`. |
| [TEST-STRATEGY](../docs/08-testing/TEST-STRATEGY.md) | Raw event/import/evidence is not overwritten. |
| [SCR-IMPORT-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Data source cards show raw file hash/revision (Slice B). |

## Preconditions and dependencies

Sessions, RBAC seed, `StorageService.putObject/getObject` and `AuditLog` are on main (`7beca86c`). FEAT-COM-04 owns `apps/api/src/imports/**` and the `imports` table for branch CSV imports; this item adds a separate module and table and only imports the exported `scanBufferForMalware` helper, without editing it.

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The decisions below were made by the author under the Operator's standing authorization; the Operator may override any of them.

1. **D1 — Separate SourceFile store, not the COM-04 `imports` table.** COM-04 rows carry branch-template parsing state and a mutable status; mixing Restricted statements into them would couple two features and an open PR. A1 adds `raw_source_files` (entity SourceFile) in its own module `apps/api/src/raw-imports/`.
2. **D2 — Raw bytes body.** `POST /api/v1/raw-imports?source_type=…&file_name=…` with `Content-Type: application/octet-stream`. The checksum is computed over exactly the bytes received, with no base64 overhead. A dedicated bounded reader runs only for that exact method and path (as Express matches it), before the global JSON parser, following the FEAT-ADR-01 route-scoped reader. It consumes every body on that route, caps it at `MAX_IMPORT_FILE_SIZE_BYTES` (413 `FILE_TOO_LARGE`), and writes its errors in the canonical envelope with `meta.correlation_id`. Only exactly `application/octet-stream` (no parameters or `+suffix`) becomes a buffer; any other body, including malformed JSON, is drained and reaches the controller unset, so it gets the canonical 415 after authentication instead of a framework parse error.
3. **D3 — Source types.** Closed enum `CARRIER_STATEMENT`, `BANK_STATEMENT` (DB CHECK and API validation). Source orders and contracts join when their features need raw retention.
4. **D4 — Accepted files.** Extensions `.csv` and `.xlsx`; the stored content type is derived from the extension, never from the client. An `.xlsx` must start with the ZIP signature. Empty files are rejected. The existing COM-04 signature scan is reused and fails closed when `MALWARE_SCANNER_ENABLED` is false (503).
5. **D5 — Name sanitization.** Keep only the final path segment, NFC-normalize, drop control and reserved characters (`<>:"/\|?*`), collapse whitespace, then check the extension on that full name. A name that becomes empty or has no allowed extension is rejected. Only then is it capped at 255 code points, cutting the stem and keeping `.csv`/`.xlsx`, so truncation can never change which extension was checked. The raw query value is limited to the published 1,024 characters before any path segment is dropped (400 `TOO_LONG`). The extension allowlist is a `Map`, so inherited object keys never match.
6. **D6 — Duplicates and idempotency.** Unique `(merchant_id, source_type, sha256)`. A repeat upload returns 200 with the existing record and `duplicate: true` and keeps the original name and uploader. A concurrent loser hits the unique index and returns the winner the same way. The content checksum is the idempotency key; no `Idempotency-Key` header is needed for this command. The same bytes under the other source type or another tenant are distinct records.
7. **D7 — Content-addressed, tenant-prefixed storage key.** `raw-imports/<merchant_id>/<source_type>/<sha256>.<csv|xlsx>`. The extension fixes the stored content type, so a retry or a race can only rewrite byte-identical content with the same metadata at that key, and no compensating delete is required. Concurrent uploads of the same bytes as `.csv` and `.xlsx` write different keys; the unique index picks one row, whose `storage_path` names its own object, and the loser's object is an unreferenced key like a failed commit (below). If storage fails nothing is committed (503 `STORAGE_UNAVAILABLE`, retryable). If the commit fails after storage, the object stays at its content key and the retry reuses it; a retention sweep of unreferenced keys belongs to a later slice.
8. **D8 — Database immutability.** A trigger rejects any UPDATE that changes a content column (all columns in A1) and every DELETE unless the transaction sets `shipde.raw_import_purge = 'on'`. The flag is reserved for the approved retention/tenant purge path (DATA-LIFECYCLE Retention) and test cleanup; the API never sets it.
9. **D9 — Audit.** One `RAW_IMPORT_UPLOADED` audit row per new record in the same transaction, with source type, size, checksum and a masked file name (runs of 4+ decimal digits in any script, Unicode `\p{Nd}` such as full-width digits, and e-mail addresses replaced). Duplicate replays write no audit row. IP is stored only as the existing truncated SHA-256 hash.
10. **D10 — Error filter.** `RawImportsExceptionFilter` catches everything on this controller: a payload passes through only when `error` is an object with string `code` and `message`; any other `HttpException` (Nest built-ins put a string in `error`) keeps a 4xx status as `HTTP_ERROR` without its free-text message, and a 5xx becomes retryable 503 `SERVICE_UNAVAILABLE` (FEAT-CAR-07 pattern); non-HTTP errors become 500 `INTERNAL_ERROR` without internal detail. Every body has `meta.correlation_id`.
11. **D11 — Download only after a re-hash (A2).** `GET /api/v1/raw-imports/{id}/content` reads the session, user, permission and tenant row in one RepeatableRead transaction with ordinary reads (no FOR UPDATE on a read; reuses `readActorPermissions`), then fetches the object and recomputes SHA-256 and size against the DB-immutable record. Missing object, other size or other checksum: 500 `RAW_IMPORT_INTEGRITY_FAILED` (not retryable: the evidence is damaged, an incident rather than a client error), one structured log and one `RAW_IMPORT_INTEGRITY_FAILED` audit row with expected and observed checksum; no byte is sent. The object counts as missing only when the S3 error name is `NoSuchKey` or StorageService reports `EmptyObject` (no body); the name decides, never a bare HTTP 404. `NoSuchBucket`, `AccessDenied`, any other 4xx/5xx or a network error: retryable 503 `STORAGE_UNAVAILABLE` with no integrity audit. Audit before outcome: the 500 is answered only after the `RAW_IMPORT_INTEGRITY_FAILED` row is written (auto-commit insert); if that write fails the answer is retryable 503 `SERVICE_UNAVAILABLE`, so the next attempt records it and no integrity failure ends without its row. The same rule holds for a good download: one `RAW_IMPORT_DOWNLOADED` audit row (Restricted data) must be written before any byte is sent; if that write fails nothing is sent and the answer is retryable 503 `SERVICE_UNAVAILABLE`. The object is fetched outside the transaction so no DB snapshot is held during storage I/O; a permission revoked in between only affects the next request.
12. **D12 — Response shape.** Exact stored bytes with the stored `Content-Type`, `Content-Length`, RFC 6266 `Content-Disposition: attachment` (ASCII fallback plus RFC 8187 UTF-8 name, encoded byte by byte so it never throws), `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, RFC 9530 `Repr-Digest` and hex `X-Raw-Import-SHA256`. Written with `res.end`, so Express adds no ETag and no 304 is reachable. The filter now writes every error with `res.end` too, rebuilds `fields` from string `field/code/message` only, forces `next_action: LOGIN` on 401 `SESSION_INVALID`, and logs unknown errors with `formatStructuredLog` (class name only, correlation id only when it is a UUID).
13. **D13 — Path and body guard.** `registerRawImportPathGuard` (in `applyBodyParsers`) rewrites an undecodable id segment (`%FF`) on `/raw-imports/{id}` and `/raw-imports/{id}/content` to a fixed unknown value, so 401/403 still come first and then the canonical 404 instead of Express's 400. A body sent with GET/HEAD on the list, record or content read is drained unread and the global JSON parser skips it.

14. **D14 — Revision table (A3).** Stored files stay untouched (D8). A new append-only table `raw_source_file_revisions` records one link per superseded file: `lineage_id` (the first file of the chain, revision 1), `raw_source_file_id` (the replacement), `supersedes_raw_source_file_id` (the file it replaces), `revision` (2 to 100), `linked_by_user_id`, `created_at`, `merchant_id` and `source_type`. All three file references are composite foreign keys on `(id, merchant_id, source_type)` of `raw_source_files` (new additive unique index), so a link can never join two tenants or two source types. Unique `raw_source_file_id` (a file is in at most one chain, once), unique `supersedes_raw_source_file_id` (no fork: a file is superseded at most once) and unique `(lineage_id, revision)`. A trigger rejects every UPDATE and every DELETE without `shipde.raw_import_purge = 'on'` (same flag as D8). A file with no link is revision 1 of its own lineage.
15. **D15 — Supersede command (A3).** `POST /api/v1/raw-imports/{id}/supersede` with strict JSON `{"replacement_raw_import_id": "<uuid>"}` (only that key, at most 1 KiB) replaces the current file `{id}` with an already uploaded corrected file. The body is set aside unread by a route reader (FEAT-IMP-05 helper, registered in `applyBodyParsers`) and read only after 401/403 and the shop check; malformed JSON 400 `VALIDATION_ERROR` (`INVALID_JSON`), oversized 413 `PAYLOAD_TOO_LARGE`, unknown key 400 `UNKNOWN_FIELD`, missing or non-UUID value 400. One transaction locks both file rows (`FOR UPDATE`, id order) before reading any link, so concurrent commands on the same files serialize. Rules in order: either file missing or foreign: 404 `RAW_IMPORT_NOT_FOUND`; the same file: 400 `SAME_FILE`; different source types: 409 `RAW_IMPORT_SOURCE_TYPE_MISMATCH`; the exact link already recorded: 200 with `replayed: true` and no new audit row (idempotent replay); `{id}` already superseded: 409 `RAW_IMPORT_ALREADY_SUPERSEDED`; the replacement already in a chain (as a replacement or as a superseded file): 409 `RAW_IMPORT_ALREADY_IN_LINEAGE`; the chain at revision 100: 409 `RAW_IMPORT_LINEAGE_FULL`. Otherwise 201 with the new revision `previous + 1` and one `RAW_IMPORT_SUPERSEDED` audit row in the same transaction (entity: the superseded file; new value: replacement id, lineage id, revision; no file name). A unique-index race the locks did not prevent answers retryable 409 `RAW_IMPORT_LINEAGE_CONFLICT`. Same permission `reconciliation:import_settlement_bank`.
16. **D16 — Lineage read (A3).** `GET /api/v1/raw-imports/{id}/lineage` returns the requested file's `revision` and `is_current`, plus the whole chain: `lineage_id`, `source_type`, `current_raw_import_id` (highest revision) and every revision in order with `supersedes_raw_import_id`, `superseded_by_raw_import_id`, `linked_by_user_id` and `linked_at` (null for revision 1). Bounded by the D14 cap of 100. Foreign or malformed id: 404 `RAW_IMPORT_NOT_FOUND`. A superseded file stays listed, readable and downloadable as evidence.
17. **D17 — Handoff to FEAT-IMP-02.** `RawImportLineageService` is exported by `RawImportsModule`. `resolve(merchantId, rawImportId)` returns `{source_file_id, revision, lineage_id, current_raw_import_id, superseded}`, the `(source_file_id, revision)` pair that normalized records cite (DATA-LIFECYCLE-IMPORTS Lineage), or null for a missing or foreign file. Wiring it into validation or promotion (refusing a superseded file, storing the pair on staged lines) belongs to FEAT-IMP-02/04 and is not changed here.
18. **D18 — Path guard (A3).** The D13 guard also covers `/raw-imports/{id}/supersede` and `/raw-imports/{id}/lineage`: an undecodable id becomes the fixed unknown value (401/403, then 404), and a body sent with GET/HEAD on the lineage read is drained unread.
19. **D19 — Screen and route (B1).** SCR-IMPORT-01 "Data sources" is `/reconciliation/data-sources`, linked from the shell navigation group "Đối soát" for users holding `reconciliation:import_settlement_bank` (the API still decides). B1 builds only the raw-file part of the screen: the upload card and the held raw file list. Mapping preview, validation counts and promote history belong to FEAT-IMP-02..05; revision and supersede history to Slice B3 after A3.
20. **D20 — Upload card (B1).** The user picks a source type (carrier statement or bank statement) and one file (`accept` hints `.csv,.xlsx`; the server alone validates extension, signature, emptiness and size, so no limit is hard-coded in the client). The exact file bytes go to `POST /raw-imports` as `application/octet-stream` with `source_type` and `file_name` from the chosen file. The command is frozen at submit and the button is disabled while it runs. 201: "stored" with size and SHA-256. 200 `duplicate: true`: a notice that this exact file is already held, naming the held record's original name, upload time and checksum (the held name is kept, D6). 400: the field codes (`INVALID_FILE_TYPE`, `EMPTY_FILE`, `file_name` `REQUIRED`/`TOO_LONG`, `INVALID_ENUM`) map to fixed Vietnamese text; 413: file too large; 415: format refused; 503 or a network failure: nothing stored, "Thử lại" resends the same frozen file (safe: the checksum is the idempotency key, D6). A 2xx whose body is off-contract claims no success: it says the file may have been stored and reloads the list. Server text is never shown; every failure shows its correlation id.
21. **D21 — Raw file list (B1).** `GET /raw-imports` with `limit` 25, `offset` paging driven by `has_more`, and an optional source type filter. Every item is decoded strictly (closed key set, UUIDs, 64-hex lowercase SHA-256, positive integer size, RFC 3339 time on a real calendar day); one off-contract item fails the whole answer, never a partial page. Columns: file name, source type, size, full SHA-256, uploaded at (Asia/Ho_Chi_Minh). A stored or duplicate upload reloads the list from the first page. Loading, empty (with and without filter), error with retry and 400 (clear filter) states.
22. **D22 — Access and session (B1).** Both routes share one permission, so a 403 from either answer replaces the whole screen with the dedicated forbidden state. A 401 signs the tab out only when its token is still the stored session; a stale tab whose session another tab replaced shows a reload notice instead and signs nobody out. The 401 correlation id is kept in module memory (bound to that token) so it survives the AppShell remount after sign-out, and the next sign-in clears it.

23. **D23 — Download action (B2).** Every row of the raw file list has a "Tải xuống" button (accessible name with the file name) that calls `GET /raw-imports/{id}/content` with the session bearer token; a plain link cannot carry it. One download runs at a time: every download button is disabled while it runs, and the list does not reload. The browser checks the received bytes against the record the list decoded (D21): the byte count must equal `size_bytes` and the SHA-256 computed with Web Crypto must equal `sha256`. Only then is a `Blob` with the record's `content_type` saved under the record's `file_name` (object URL, revoked after the click) and a notice names the file and its verified checksum. A mismatch saves nothing and says so. Web Crypto exists only in a secure context (HTTPS or localhost); without it nothing is saved and the notice says the checksum could not be checked (fail closed). The CORS-hidden `X-Raw-Import-SHA256` header is not needed.
24. **D24 — Download failures (B2).** Fixed Vietnamese text per answer, never the server message, always with the correlation id: 404 `RAW_IMPORT_NOT_FOUND` (the file is not held for this shop; no retry), 500 `RAW_IMPORT_INTEGRITY_FAILED` (the stored copy no longer matches its checksum, nothing was sent and the incident is recorded; no retry), 503 or a network failure (nothing saved, "Thử lại" repeats the same download), any other answer (including another 500 or a 2xx other than 200) is treated like 503. 403 locks the whole screen and 401 follows D22 through the same screen handler as B1.
25. **D25 — Test origin (B2).** The stubbed interaction harness serves the page at `http://localhost:47318` instead of `http://raw-imports.test`, so Chromium treats it as a secure context and Web Crypto runs as in production. Only HTTP answers stay stubbed.

26. **D26 — Revision history panel (B3).** Every row of the raw file list has a "Phiên bản" button (accessible name with the file name) that opens one history panel for that file over `GET /raw-imports/{id}/lineage` with the session bearer token. Opening another file aborts the previous read; only the newest answer renders. The answer is decoded strictly: closed key sets as in the A3 schemas, UUIDs, the source type enum, revisions numbered 1, 2, 3 … without a gap (at most 100), revision 1 with no predecessor and no link time, every later revision naming the one before it, `current_raw_import_id` equal to the last revision, and the requested file present with the stated `revision` and `is_current`. One off-contract detail fails the whole panel (error with retry), never a partial chain. The table lists revisions oldest first: revision number, file (its name when the file is on the loaded list page, otherwise its id), link time (Asia/Ho_Chi_Minh) or "Bản gốc" for revision 1, and markers "Hiện hành" and "Đang xem". A superseded file stays in the list and downloadable (D16).
27. **D27 — Replace with a corrected file (B3).** The panel offers the replace form only when the opened file is current. The candidates are files on the loaded list page with the same source type that are not already in this chain; the server still decides every rule (D15). A supersede cannot be undone, so a confirmation checkbox must be ticked before "Thay thế" is enabled. The command `{current id, replacement id}` is frozen at submit and sent as exactly `{"replacement_raw_import_id": …}` (`application/json`); the form is disabled while it runs. 201: "replaced" notice naming the new revision, and the panel shows the returned view (the replacement, now current). 200 `replayed: true`: a notice that this exact replacement was already recorded and nothing new was written. A 2xx whose body is off-contract claims no success: it says the replacement may have been recorded and reloads the history. Fixed Vietnamese text per answer, never the server message, always with the correlation id: 404 `RAW_IMPORT_NOT_FOUND`, 400 (including `SAME_FILE`), 409 `RAW_IMPORT_SOURCE_TYPE_MISMATCH`, `RAW_IMPORT_ALREADY_SUPERSEDED`, `RAW_IMPORT_ALREADY_IN_LINEAGE`, `RAW_IMPORT_LINEAGE_FULL` (no retry, the history is reloaded after an already-superseded or already-in-chain answer); 409 `RAW_IMPORT_LINEAGE_CONFLICT`, 503, any other answer or a network failure: "Thử lại" resends the same frozen command (safe: the exact link sent again is an idempotent replay, D15).
28. **D28 — Access and session (B3).** Both routes use the screen's failure handler: 403 locks the whole screen and 401 follows D22. The panel lives in screen state, so the AppShell remount after a 401 drops it; only the 401 correlation id survives, through the D22 module memory. Nothing else is promised across the remount.

## Author boundary

Claude authors API, persistence, contract, web and tests within the allowed paths. Codex reviews. Product owner may override D1–D28.

## Slice sizing rule

Plan + Slice A1 is the API vertical (route → validation → private storage → immutable row → audit → contract), about 400 production lines. Slice A2 was cut to the authorized download with the re-hash integrity check (D11 to D13, about 330 production lines). Slice A3 (logical revisions/supersede and lineage links handed to FEAT-IMP-02) adds a new revision table, because the D8 trigger forbids updating a stored row: the supersede command, the lineage read and the exported resolver (D14 to D18, about 400 production lines). Slice B was cut by the same rule: B1 is the SCR-IMPORT-01 upload card and the held raw file list over the A1 routes (D19 to D22, about 780 production lines of web code, one cohesive screen); B2 adds the download action over the A2 route (D23 to D25, about 240 production lines of web code); B3 adds the revision history panel and the replace form over the A3 routes (D26 to D28, about 570 production lines of web code, one cohesive panel). B3 completes the slices planned for this Work Item.

## In scope

- A1: upload, duplicate detection, list and detail of raw file metadata; DB-level immutability; tenant scope; RBAC; masked audit; OpenAPI and generated types.
- A2: authorized, audited download of the exact stored bytes after a SHA-256 and size re-check; canonical path and body guard for the record routes.
- A3: supersede a current file with an uploaded corrected file (append-only revision link, audited, idempotent replay), the lineage read, and the exported `resolve` handoff for FEAT-IMP-02 (D14 to D18).
- B1: the SCR-IMPORT-01 data sources screen with the upload card and the raw file list (D19 to D22).
- B2: the per-row download action over the A2 route with a browser-side size and SHA-256 check before saving (D23 to D25).
- B3: the per-row revision history panel over the A3 lineage read and the replace-with-a-corrected-file form over the A3 supersede command (D26 to D28).

## Out of scope

- Parsing, staging, validation, promotion (FEAT-IMP-02..05), including their use of the A3 `resolve` handoff; undoing a supersede; picking a replacement that is not on the loaded list page (B3 offers the loaded page only); retention purge job; real antivirus engine; changes to `apps/api/src/imports/**`.

## Business rules and edge cases

- Tenant comes from the session only; every query includes the session `merchant_id`. A foreign or malformed ID returns the same 404 `RAW_IMPORT_NOT_FOUND`.
- Missing session 401; a session without `reconciliation:import_settlement_bank` 403 on every route; nothing is stored or read.
- Invalid `source_type`, missing/unsafe name, disallowed extension, `.xlsx` without ZIP signature, empty file: 400 with field errors, nothing stored. Wrong content type 415. Oversize 413 before parsing.
- Duplicate per D6; storage failure per D7; immutability per D8.
- List is bounded: `limit` 1–100 (default 25), `offset` 0–10000, ordered newest first by `created_at DESC, id DESC`, optional `source_type` filter; `has_more` from a limit+1 read.

## Constitution check

- [x] **Tenant scope**: every read and write includes session `merchant_id`; storage key is tenant-prefixed.
- [x] **RBAC & permissions**: `SessionGuard` + `PermissionsGuard` with `reconciliation:import_settlement_bank` on every route.
- [x] **Audit & sensitive data**: masked file name in audit; storage path and IP never returned; errors carry no internal detail.
- [x] **VND integer arithmetic**: no money handled.
- [x] **Carrier reconciliation**: no carrier operation.
- [x] **Tests at the lowest useful level**: unit for pure helpers and the parser/filter, HTTP + PostgreSQL for routes and the trigger.

## UI states

No UI in A1 to A3. Slice B1: loading, empty list (with and without a filter), off-contract answer, list error with retry, filter 400, upload validation error per field code, 413/415 messages, duplicate notice naming the held record, storage or network retry of the same file, 403 for the whole screen, 401 sign-in with its correlation id and a stale-tab reload notice. Slice B2: download running (buttons disabled), saved with the verified checksum, received bytes do not match, checksum not checkable, 404, integrity failure, storage or network retry. Slice B3: history loading, history table with current and viewed markers, off-contract history with retry, superseded file without a form, no candidate file, confirmation required, replace running, replaced, replayed, unconfirmed, each refusal code, conflict or network retry.

## API, event and data impact

- `POST /api/v1/raw-imports` (octet-stream, query `source_type`, `file_name`) → 201 `{data:{raw_import, duplicate:false}}` or 200 with `duplicate:true`; 400/401/403/413/415/503.
- `GET /api/v1/raw-imports?source_type&limit&offset` → `{data:{items, has_more}}`.
- `GET /api/v1/raw-imports/{id}` → `{data:{raw_import}}`; 404 for foreign/missing.
- A2: `GET /api/v1/raw-imports/{id}/content` → 200 bytes with D12 headers; 401/403/404; 500 `RAW_IMPORT_INTEGRITY_FAILED`; 503 `STORAGE_UNAVAILABLE`. Audit actions `RAW_IMPORT_DOWNLOADED` and `RAW_IMPORT_INTEGRITY_FAILED`. No migration.
- A3: `POST /api/v1/raw-imports/{id}/supersede` (JSON `replacement_raw_import_id`) → 201 `{data:{lineage view, replayed:false}}` or 200 `replayed:true`; 400/401/403/404/409/413. `GET /api/v1/raw-imports/{id}/lineage` → `{data:{raw_import_id, revision, is_current, lineage}}`. Audit action `RAW_IMPORT_SUPERSEDED`. Migration: table `raw_source_file_revisions` (D14) and unique index `raw_source_files(id, merchant_id, source_type)`. Additive only.
- `RawImport` fields: `id, source_type, file_name, content_type, size_bytes, sha256, uploaded_by_user_id, created_at`. Storage path is internal.
- Migration: table `raw_source_files`, CHECKs on type, size and checksum format, unique `(merchant_id, source_type, sha256)`, index `(merchant_id, created_at DESC, id DESC)`, immutability trigger. Additive only. No event, job or worker.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-01-01 | A finance-capable user uploads a carrier statement CSV whose name has a path and a phone-like number. | 201 with SHA-256 and size of the sent bytes, sanitized name, uploader and UTC time. Stored object under the tenant prefix equals the bytes. One audit row whose file name is masked. | integration, HTTP + PostgreSQL + storage |
| AC-IMP-01-02 | The same bytes are uploaded again as the same type, then as the other type. | Repeat returns 200, `duplicate: true`, the original ID and name, and adds no row or audit. The other type creates a new record. | integration, HTTP + PostgreSQL |
| AC-IMP-01-03 | The owner lists and opens records; another tenant's owner lists and opens the same ID. | Owner sees own records newest first with `has_more`. The other tenant gets 404 for the ID and an empty list. | integration, HTTP + PostgreSQL |
| AC-IMP-01-04 | No session, or a role without the import permission, calls each route. | 401 and 403 canonical errors with `meta.correlation_id`; no record is written or returned. | integration, HTTP |
| AC-IMP-01-05 | Bad type, unsafe name, disallowed extension, fake xlsx, empty body, JSON body or a body over the limit. | 400 with field error, 415 or 413 `FILE_TOO_LARGE`; every body has `meta.correlation_id`; no row or object is stored. | integration, table-driven HTTP |
| AC-IMP-01-06 | A database client updates a content column or deletes a stored record, then deletes with the purge flag set. | UPDATE and DELETE are rejected by the trigger and the row is unchanged; deletion with the purge flag succeeds. | integration, PostgreSQL |
| AC-IMP-01-07 | Storage write fails during upload. | 503 `STORAGE_UNAVAILABLE`, retryable, no internal detail, no row or audit. | integration, HTTP + PostgreSQL |
| AC-IMP-01-09 | A finance-capable user downloads a stored statement (A2). | 200 with the exact bytes, stored content type, attachment name, `Repr-Digest` and `X-Raw-Import-SHA256` of the bytes, `no-store`, no ETag; one `RAW_IMPORT_DOWNLOADED` audit row without the file name. | unit + integration, HTTP + PostgreSQL + storage |
| AC-IMP-01-10 | The stored object was changed, truncated or removed; or storage is unreachable. | 500 `RAW_IMPORT_INTEGRITY_FAILED`, not retryable, no byte sent, one `RAW_IMPORT_INTEGRITY_FAILED` audit row with expected and observed checksum; an outage (including `NoSuchBucket`, `AccessDenied` or a bare 404) is a retryable 503 `STORAGE_UNAVAILABLE` with no audit; if the integrity audit row cannot be written, retryable 503 `SERVICE_UNAVAILABLE` instead of the 500. | unit + integration |
| AC-IMP-01-11 | Another tenant, a random, malformed or undecodable (`%FF`) id. | The same canonical 404 `RAW_IMPORT_NOT_FOUND` with `meta.correlation_id`; nothing audited as downloaded. | unit + integration |
| AC-IMP-01-12 | No session, a role without the permission (also with a `%FF` id), a GET with a malformed JSON body; filter helpers. | 401 and 403 before the id check; the body is drained and ignored; 401 `SESSION_INVALID` says LOGIN; error `fields` never echo values. | unit + integration |
| AC-IMP-01-13 | A finance-capable user replaces statement A with uploaded corrected file B, then B with C (A3). | 201 each time; A is revision 1, B revision 2, C revision 3 of lineage A, C is current; one `RAW_IMPORT_SUPERSEDED` audit row per link without a file name; the stored file rows are unchanged. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-01-14 | The same link is sent again; A is replaced again by another file; B is used to replace another file; A replaces itself; a bank file replaces a carrier file; a chain at revision 100 (A3). | Replay 200 `replayed: true` with no new row or audit; 409 `RAW_IMPORT_ALREADY_SUPERSEDED`, 409 `RAW_IMPORT_ALREADY_IN_LINEAGE`, 400 `SAME_FILE`, 409 `RAW_IMPORT_SOURCE_TYPE_MISMATCH`, 409 `RAW_IMPORT_LINEAGE_FULL`; nothing written on any refusal. | unit + integration |
| AC-IMP-01-15 | Another tenant's file on either side; no session or no permission; malformed, oversized, unknown-key or non-UUID body; an undecodable id (A3). | 404 `RAW_IMPORT_NOT_FOUND` for a foreign file; 401/403 before the body is read; 400 or 413 in the canonical envelope with `meta.correlation_id`; nothing written. | unit + integration |
| AC-IMP-01-16 | The lineage is read for each file of a chain and for a never-replaced file; FEAT-IMP-02 resolves a file (A3). | Every file returns the same chain with its own `revision` and `is_current`; a never-replaced file is revision 1 and current; `resolve` returns `(source_file_id, revision)`, the lineage, the current file and `superseded`, null for a foreign file. | unit + integration |
| AC-IMP-01-17 | A database client updates or deletes a revision link, or inserts a link across tenants or source types (A3). | UPDATE and DELETE without the purge flag are rejected by the trigger; the cross-tenant or cross-type link is rejected by the composite foreign key. | integration, PostgreSQL |
| AC-IMP-01-18 | A finance-capable user uploads a new carrier statement, then the same bytes again, from SCR-IMPORT-01 (B1). | The exact bytes go out as `application/octet-stream` with the chosen source type and file name; the first answer shows "stored" with size and SHA-256, the second the duplicate notice with the held record's original name; the list reloads from the first page and shows the record. | unit + stubbed interaction (Chromium) |
| AC-IMP-01-19 | The upload is refused (400 per field code, 413, 415), storage or the network fails, or a 2xx body is off-contract (B1). | Fixed Vietnamese text per case with the correlation id and no server text; a retryable failure resends the same file; an off-contract 2xx claims no success and reloads the list. | unit + stubbed interaction |
| AC-IMP-01-20 | The raw file list loads, is empty, is filtered by source type, pages with `has_more`, fails, or returns an off-contract item (B1). | Newest-first rows with name, type, size, full SHA-256 and local time; empty and filtered-empty states; next page asks `offset=25`; error with retry; one bad item fails the whole page. | unit + stubbed interaction |
| AC-IMP-01-21 | A role without the permission, an expired session, and a stale tab open the screen (B1). | 403: the dedicated forbidden state replaces the screen; 401: signed out with the sign-in panel and the 401 correlation id; a stale tab is not signed out and shows a reload notice. | unit + stubbed interaction |
| AC-IMP-01-22 | A finance-capable user downloads a listed statement from SCR-IMPORT-01 (B2). | `GET /raw-imports/{id}/content` with the bearer token; while it runs every download button is disabled; bytes whose size and SHA-256 equal the listed record are saved under the record's file name and content type, and the notice names the file and its checksum. | unit + stubbed interaction (Chromium) |
| AC-IMP-01-23 | The received bytes differ from the record in size or checksum, or Web Crypto is unavailable (B2). | Nothing is saved; a fixed notice says the file does not match its recorded checksum, or that it could not be checked, with the correlation id. | unit + stubbed interaction |
| AC-IMP-01-24 | The download answers 404, 500 `RAW_IMPORT_INTEGRITY_FAILED`, 503, another status, a network failure, 403 or 401 (B2). | Fixed Vietnamese text per case with the correlation id and no server text; only 503, other answers and network failures offer "Thử lại", which repeats the same download; 403 locks the screen; 401 signs out per D22. | unit + stubbed interaction |
| AC-IMP-01-25 | A finance-capable user opens the revision history of a file in a three-revision chain from SCR-IMPORT-01, and the answer is later off-contract (B3). | `GET /raw-imports/{id}/lineage` with the bearer token; revisions oldest first with file names, link times and the "Hiện hành" and "Đang xem" markers; a gap in revisions, an unknown key or a wrong current file fails the whole panel with a retry. | unit + stubbed interaction (Chromium) |
| AC-IMP-01-26 | The user replaces the current file with an uploaded corrected file of the same source type, then sends the same replacement again (B3). | Candidates exclude other source types and files already in the chain; "Thay thế" stays disabled until confirmed; the body is exactly `{"replacement_raw_import_id": …}`; 201 names the new revision and the panel shows the replacement as current; 200 `replayed` says nothing new was recorded; a superseded file's panel has no form. | unit + stubbed interaction |
| AC-IMP-01-27 | The replace answers each 409 code, 404, 400, 503, another status, an off-contract 2xx, a network failure, 403 or 401 (B3). | Fixed Vietnamese text per case with the correlation id and no server text; only `RAW_IMPORT_LINEAGE_CONFLICT`, 503, other answers and network failures offer "Thử lại", which resends the same command; an off-contract 2xx claims no success and reloads the history; 403 locks the screen; 401 signs out per D22. | unit + stubbed interaction |
| AC-IMP-01-08 | Pure helpers: name sanitizer, audit masking, parser on exact route and filter on a non-HTTP error. | Names reduce to the final safe segment; digits and e-mails are masked; other routes pass through; the filter returns 500 `INTERNAL_ERROR` with `meta.correlation_id`. | unit |

## Task breakdown

- [x] `T01` Plan, decisions D1–D10, register row and traceability.
- [x] `T02` [P] Write failing unit tests (AC-08) and HTTP/PostgreSQL tests (AC-01..07).
- [x] `T03` Implement migration, module, parser, filter, service and controller to pass `T02`.
- [x] `T04` Update OpenAPI, regenerate contracts, run verification.
- [x] `T05` Slice A2: download with re-hash (D11 to D13, AC-09..12).
- [x] `T06` Slice A3 revisions/supersede and lineage (D14 to D18, AC-13..17).
- [x] `T07` Slice B1 upload card and raw file list (D19 to D22, AC-18..21).
- [x] `T08` Slice B2 download action (D23 to D25, AC-22..24).
- [ ] `T09` Slice B3 revision history panel and replace form (D26 to D28, AC-25..27), in progress on `feat/feat-imp-01-b3`.

## Author checklist

- [ ] Run pnpm ai:check and paste its summary in the PR.

## Verification commands

```sh
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/raw-imports/raw-imports.unit.spec.ts
pnpm.cmd --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/raw-imports/raw-imports.supertest.spec.ts
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-IMP-01 --file docs/product-spec/work-items/FEAT-IMP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm.cmd test:specs
pnpm.cmd ai:check
git diff --check origin/main...HEAD
```

## WHERE (key files and lines)

- `apps/api/src/storage/storage.service.ts:75` — `putObject` reused unchanged.
- `apps/api/src/imports/import-file.ts:96` — `scanBufferForMalware` reused unchanged.
- `apps/api/src/imports/import-body-parser.ts:37` — pattern for the bounded upload reader.
- `apps/api/src/carrier-accounts/carrier-accounts-exception.filter.ts:11` — pattern for the canonical filter.
- `apps/api/src/rbac/rbac.constants.ts:112` — `reconciliation:import_settlement_bank`.

## Verify & RED

Smallest RED command, run before T03: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/raw-imports/raw-imports.unit.spec.ts`. Expected failure signature: `ERR_MODULE_NOT_FOUND` for the raw-imports helpers.

A1 writer receipt, 2026-12-02 (Claude), from `apps/api`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-08 | `apps/api/src/raw-imports/raw-imports.unit.spec.ts` | RED — `Cannot find module './raw-import-input'`, 1 failed. GREEN — 1 passed, 0 failed. |
| AC-IMP-01-01..07 | `apps/api/src/raw-imports/raw-imports.supertest.spec.ts` | Written before the implementation; not run by the writer (HTTP + PostgreSQL + object storage run in the controller's isolated gate). Registered in `apps/api/package.json` `test`. |

Local checks passed: `pnpm.cmd format:check`, `pnpm.cmd lint`, `pnpm.cmd typecheck`, `pnpm.cmd contract:generate` then `contract:check` (OpenAPI 3.1.0, 93 paths, no drift), the documentation validator, strict Work Item validation and `git diff --check`. The migration SQL came from `prisma migrate diff` between the base and the new schema plus the hand-written CHECKs and trigger; it has not been applied to a database by the writer.

A2 writer receipt, 2026-12-03 (Claude), from `apps/api`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-09..12 | `apps/api/src/raw-imports/raw-import-download.unit.spec.ts` | RED: `Cannot find module './raw-import-download.service'`. GREEN: 4 passed, 0 failed (with the A1 unit spec, 5 passed). |
| AC-IMP-01-09/10 (A2 review round 1) | `apps/api/src/raw-imports/raw-import-download.unit.spec.ts` | RED at `bead8d98`: 4 failed — `NoSuchBucket`/404 gave 500 (expected 503), failed integrity audit gave 500 (expected 503), failed download audit threw the raw Prisma error (filter: 500 `INTERNAL_ERROR`; expected 503 `SERVICE_UNAVAILABLE`), `isMissingObject({$metadata:{httpStatusCode:404}})` true. GREEN: 7 passed, 0 failed. |
| AC-IMP-01-09..12 | `apps/api/src/raw-imports/raw-import-download.supertest.spec.ts` | Written and type-checked; not run by the writer (HTTP + PostgreSQL + object storage run in the isolated gate). Registered in `apps/api/test-manifest/1690-raw-import-download.txt`. |

A3 writer receipt, 2026-12-04 (Claude), from `apps/api`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-13..16 | `apps/api/src/raw-imports/raw-import-lineage.unit.spec.ts`, `raw-import-lineage-service.unit.spec.ts` | GREEN: 8 passed, 0 failed (with the A1 and A2 unit specs, 16 passed). Causal RED: removing the replay rule in `decideSupersede` fails AC-13 and AC-14 (2 failed). |
| AC-IMP-01-13..17 | `apps/api/src/raw-imports/raw-import-lineage.supertest.spec.ts` | Written and type-checked; not run by the writer (HTTP + PostgreSQL + object storage run in CI). Registered in `apps/api/test-manifest/1695-raw-import-revisions.txt`. |

The A3 migration SQL came from `prisma migrate diff` between the base and the new schema plus the hand-written CHECKs and trigger; it has not been applied to a database by the writer.

B1 writer receipt, 2026-12-04 (Claude), from `apps/web`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-18..21 | `apps/web/src/tests/raw-imports-api.test.ts`, `raw-imports-session.test.ts` | GREEN: 6 passed, 0 failed (`bun test`). Causal RED: dropping the per-item decode in `fetchRawImports` fails AC-20 (1 failed). |
| AC-IMP-01-18..21 | `apps/web/e2e/raw-imports.interactions.spec.ts` | Written, formatted and linted; Playwright is not run by the writer (no local browser toolchain), it runs in CI `test:interactions` with an axe check per state. |

Local checks passed: `tsgo --noEmit` in `apps/web`, Biome format and lint, Oxlint on the changed files, `app-shell.test.tsx` with the new navigation entry.

B2 writer receipt, 2026-12-04 (Claude), from `apps/web`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-22..24 | `apps/web/src/tests/raw-imports-download.test.ts` | GREEN: 3 passed, 0 failed (with the B1 web specs, 9 passed; `bun test`). Causal RED: dropping the SHA-256 comparison in `downloadRawImport` fails AC-23 (1 failed). |
| AC-IMP-01-22..24 | `apps/web/e2e/raw-imports-download.interactions.spec.ts` | Written, formatted and linted; Playwright is not run by the writer (no local browser toolchain), it runs in CI `test:interactions` with an axe check per state. |

Local checks passed: `tsgo --noEmit` in `apps/web`, Biome format and lint, Oxlint on the changed files.

B3 writer receipt, 2026-12-04 (Claude), from `apps/web`:

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-01-25..27 | `apps/web/src/tests/raw-imports-lineage.test.ts` | GREEN: 4 passed, 0 failed (with the B1 and B2 web specs, 13 passed; `bun test`). Causal RED: dropping the gap-free numbering check in `isLineageView` fails AC-25 (1 failed). |
| AC-IMP-01-25..27 | `apps/web/e2e/raw-imports-lineage.interactions.spec.ts` | Written, formatted, linted and type-checked; Playwright is not run by the writer (no local browser toolchain), it runs in CI `test:interactions` with an axe check per state. |

Local checks passed: `tsgo --noEmit` in `apps/web`, Biome format and lint (`--diagnostic-level=error`, whole app), Oxlint (whole app).

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `72772824` | FAIL | 8 findings, fixed in the next commit: Unicode-digit masking (D9); extension in the storage key against the cross-extension race (D7); exact octet-stream reader that drains other bodies to a canonical 415 (D2); canonical-only filter pass-through (D10); extension checked before the code-point cap, `Map` allowlist and raw 1,024 cap (D5); AC-IMP-01-07 mocks the `StorageService` instance `RawImportsModule` injects (`strict: true`). |
| A2-1 | `bead8d98` | FAIL (CHANGES_REQUIRED) | 2 P1, fixed in the next commit: missing object classified by S3 error name only (`NoSuchKey`/`EmptyObject`), `NoSuchBucket`/`AccessDenied`/bare 404 → 503 `STORAGE_UNAVAILABLE` without audit; integrity and download outcomes answered only after their audit row is written, else retryable 503 `SERVICE_UNAVAILABLE` (D11). |
| A2-2 | `pending` | `pending` | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Revisions/supersede and lineage links: Slice A3 merged (#933). FEAT-IMP-02/04 still have to call `resolve` and store `(source_file_id, revision)` on their rows; owner FEAT-IMP-02.
- A2 buffers the stored object in memory to re-hash it; uploads are capped at `MAX_IMPORT_FILE_SIZE_BYTES`, but an object enlarged out of band is read whole before the size check fails. A ranged or streaming read with a length pre-check is a later hardening.
- Upload screen and raw file list: Slice B1 merged (#952). Download action in the UI: Slice B2 merged (#994). Revision history and replace form in the UI: Slice B3 on `feat/feat-imp-01-b3`; its replace form offers only files on the loaded list page, a search over all held files is a later refinement; owner Claude.
- Orphaned objects after a failed commit are not swept yet (D7); owner product/ops, retention slice.

## Source filter URL verification

The 08/12 UI cross-check listed two selects on `/reconciliation/data-sources`. "Loại nguồn" is the upload form's source type: it labels the next upload and is sent with "Tải lên" (`POST /api/v1/raw-imports?source_type=…`), so it correctly sends nothing on its own and is unchanged. "Lọc theo loại nguồn" already filtered server-side through `source_type` on `GET /api/v1/raw-imports`, but was lost on reload, Back and Forward. It is now read from `?source_type=` (unknown values open the whole list), an answered change (also one answered after "Thử lại") is pushed to history with other parameters kept, Back/Forward restore it with the page reset to 1, and "Xóa bộ lọc" shows beside the select while a filter is set. `apps/web/e2e/raw-imports.interactions.spec.ts` covers these cases in CI Chromium; `raw-imports-harness.ts` can now mount at a given address. Web typecheck, raw-imports unit tests (14 pass) and targeted lint/format passed locally.

## Order file access verification

The 09/12 authorization review (P1-3) found that `SOURCE_ORDER` raw files, the shop's order CSVs with recipient name, phone and address, were listed and downloaded with only `reconciliation:import_settlement_bank`, which FINANCE holds without `pii:unmask`. Reading an order file (list, detail, lineage, `/content`, supersede) now also needs `order:view` and `pii:unmask`; without them the rows are left out of the list and every id route answers 404 `RAW_IMPORT_NOT_FOUND` with no download audit row. Storing or superseding an order file also needs `order:view_create` (403 `FORBIDDEN` otherwise), so ACCOUNTANT can read order files but no longer store them. Carrier and bank statement files are unchanged. Raw files carry no branch or warehouse column, so no branch scope can be applied; order files stay shop-wide for callers holding the order and unmask permissions. Raw-import unit specs (19 pass), API typecheck and targeted lint/format passed locally; the new Supertest runs in CI Postgres.

### Data sources UI follow-up
The source page uses shared header, cards, filters and mobile rows, with references behind technical disclosure.
Uploads, URL-backed filtering, permissions, downloads and revision commands are unchanged.
