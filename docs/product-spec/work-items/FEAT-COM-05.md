# FEAT-COM-05 — Exports

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-05` |
| Feature ID | `FEAT-COM-05` |
| Status | `IN_PROGRESS` |
| Assigned author | `CLAUDE` (A2, A4a, A4b, B1); `GEMINI` (B2a). A1 was authored by Codex and repaired by Claude. |
| Reviewer | A2: Codex, independent exact-head review. A4b: a separate Claude reviewer, independent exact-head review; no Codex review. B1/B2a: independent exact-head review. L4 requires human sign-off. |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Delivery order | 24 |
| Dependencies | `TASK-FOUND-04`, `FEAT-AUTH-01`, `FEAT-AUTH-06`, `FEAT-RBAC-01`, `FEAT-RBAC-02`, `FEAT-ORG-01`, `FEAT-WH-01` |
| Branch | `feat/feat-com-05-b2b-export-history` |
| Checkout | A4b: `.worktrees/com05a4b`, starting head and `origin/main` `42ab95856`. B1: `.worktrees/com05-b1`, starting head and `origin/main` `ab248e6ec3ff53dfc3df1b7ef004d2d0a63c8556`. B2a: `.worktrees/20261206-com05b2a-delivery`, starting head `48f9758e9f786affda6462ae91867fdcb953ef40`. |
| Risk | HIGH. Tenant isolation, RBAC, audit and PII handling. |
| Allowed paths | A2: `apps/api/src/exports/`, `apps/api/package.json`, `packages/contracts/src/`, `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row. A4a: the same paths plus `apps/api/test-manifest/1760-export-history.txt`. A4b: the A2 paths plus `apps/api/src/audit-log/audit-log-query.ts`, `apps/api/src/audit-log/audit-log.service.ts` and `apps/api/test-manifest/1770-audit-log-export.txt`. B1: `apps/web/src/features/exports/`, `apps/web/src/app/settings/warehouses/page.tsx`, `apps/web/e2e/warehouse-export*`, `apps/web/e2e/warehouse-list-harness.ts`, this Work Item, its register row and `TRACEABILITY.md`. B2a: `apps/web/src/features/exports/`, `apps/web/src/app/settings/users/page.tsx`, `apps/web/e2e/user-export*`, `apps/web/src/tests/user-export-state.test.ts`, this Work Item, its register row and `TRACEABILITY.md`. No backend, schema, migration, lockfile or dependency change. |
| Pull Request | A1 merged in #707 and replaced the API scope of #482. A2 merged in #732. A4a merged in #963. A4b merged in #967. B1 merged in #771; the earlier web draft #470 is closed. B2a (user CSV export dialog on `/settings/users`) is #1106. B2b adds the history page. |

## Slice A (API)

### A1 — synchronous user CSV exports (`MERGED`, #707)

Users with `iam:manage_users` can create an export with `POST /api/v1/exports`, inspect its row results with `GET /api/v1/exports/{id}` and download the CSV with `GET /api/v1/exports/{id}/download`. The same routes are available under `/exports`. This slice covers **AC-COM-05-01, 02, 06, 07, 08, 09, 10, 11, 12, 13, 16 and 17** for user CSV.

- The session determines the tenant. The user query runs within that tenant and accepts role, status and clamp filters. Warehouse row scopes apply to A2.
- Each exported user has a result row. Generation records the actual row counts, rule version, data checksum and file checksum. TTL cleanup and stale-job recovery remain tenant-scoped.
- The database commits the job and `EXPORT_REQUESTED` audit together. Download enforces current permissions, checks the file's PII marker, and records `EXPORT_DOWNLOADED`. Audit filters are always masked.
- The DTO rejects other resources and formats, unsupported filters and `sync: false`. Collection history is deferred.
- **Controller decision, 2026-12-02 (BR-IDEM-02).** A1 accepts an optional `Idempotency-Key` header. A retained job reserves the key for its merchant and stores a SHA-256 hash of the validated request. A match returns the stored job with current viewer permissions and request correlation metadata. A changed request returns 409 `IDEMPOTENCY_CONFLICT`. Only the reservation winner audits and generates the CSV. A concurrent replay can see the job still processing. TTL cleanup releases the key with the job. Unkeyed requests create a fresh export.

A1 validates role names against the user role enum before reserving a job or writing its audit.

### A2 — scoped warehouse CSV exports (`MERGED`, #732)

Users with `iam:shop_config` can create, inspect and download `{ "resource": "warehouses", "format": "csv" }` through the A1 routes, job, keyed replay, audit and download machinery. The request accepts `status` and `clamp` filters. This slice covers **AC-COM-05-05** for CSV and the shared AC-COM-05-01, 06, 07, 10 and 12 for the warehouse resource.

- The caller's live `warehouse_scopes` are read inside the session merchant. PostgreSQL returns only the merchant's warehouses whose id or code is in the scope list. `*` matches all and an empty list matches none, like `WarehousesService.hasWarehouseAccess`. The reader then rechecks each row with that method.
- Each permitted warehouse is a succeeded row result. Each other warehouse of the merchant is a skipped `SCOPE_FORBIDDEN` row result without an `entity_id`.
- Contact phone and email are masked without `pii:unmask`. Return contacts, printer settings and schedules are not exported.
- Download also requires the viewer's live scopes to cover every exported warehouse. Otherwise it returns 403 `SCOPE_FORBIDDEN` and records no download audit.
- `GET /exports/{id}` and keyed replay apply the same live-scope check to `row_results`. A succeeded row whose warehouse the viewer no longer covers keeps its status but loses its `entity_id`.

#### A2 decisions (Claude, 2026-12-02)

- **XLSX waits for a dependency approval.** No workspace package depends on `exceljs`, `xlsx`, `xlsx-populate`, `node-xlsx`, `excel4node` or `write-excel-file` (`pnpm why -r` and the lockfile are empty for each), and this slice may not add a dependency or change the lockfile. A hand-written OOXML zip writer would be an unreviewed binary format. A2 therefore delivers warehouses in CSV through the A1 generator. AC-COM-05-03 moves to slice X1, which starts once a writer dependency is approved.
- **`iam:shop_config` gates warehouse exports.** It is the capability that configures warehouses in FEAT-WH-01, and the Owner holds it by default. `iam:manage_users` alone does not grant warehouse exports.
- **Out-of-scope rows are counted, never loaded.** The reader counts the merchant's matching warehouses and the scoped subset. The difference becomes `SCOPE_FORBIDDEN` row results with no id, so the file and the job response reveal no out-of-scope id, code or contact to a scoped actor. Only the count is visible.
- **Scope matching stays exact.** Only canonical lowercase UUID entries are compared with the UUID column, so a malformed entry never reaches PostgreSQL and an uppercase UUID matches neither check. Code entries compare case-sensitively in both places.
- **Download rechecks scopes.** Export permission alone does not let a narrowed or different viewer download warehouses outside their current scopes. A file with no exported warehouse needs no scope.
- **Every export error carries `meta.correlation_id`.** The isolated gate showed that `CanonicalExceptionFilter` returned export errors without `meta`. `ExportsExceptionFilter` catches every exception and adds the correlation id from the response header. A non-HTTP failure, such as a database error, returns 503 `SERVICE_UNAVAILABLE` with `retryable: true`, like the carrier-account and branch-activity filters. Only the error class is logged. The OpenAPI `UserExportError` response reuses `ErrorResponse`, so typed clients see `meta`.
- **Inspection redacts what download would refuse (review fix).** Rationale: an export permission alone must not reveal warehouse ids the viewer can no longer see. Redacting only the id keeps the counts truthful and the response shape stable.
- **One snapshot per scope read.** Generation reads the scopes, the tenant count, the scoped count and the rows in one `RepeatableRead` transaction. Rationale: a concurrent status change between separate reads could fabricate a `SCOPE_FORBIDDEN` row. The inspection and download scope check also reads scopes and warehouses together.
- **The request contract is resource-discriminated.** `UserCsvExportRequest` accepts `role`, `status` and `clamp`. `WarehouseCsvExportRequest` accepts only `status` and `clamp`, so generated types reject a warehouse `role` filter, which the DTO answers with `UNSUPPORTED_FILTER`.
- **The row ceiling counts every matching warehouse of the merchant**, including out-of-scope ones, so the A1 limit and clamp rule (BR-COM05-09) applies unchanged. TTL cleanup and stale-job recovery now cover warehouse jobs too.
- **The public request type is the generated one (second review fix).** `CreateExportJobRequest` in `@shipde/contracts` is the generated POST body, so it rejects a warehouse `role` filter like the API does. The API keeps its own normalized `CreateExportJobDto`. The DTO rejects unknown top-level fields with `UNSUPPORTED_FIELD`, because a misplaced `status` would otherwise broaden the export. The filter passes a payload through only when `code`, `message` and `retryable` have the canonical types. All three operations declare 503. The row-limit check runs right after the tenant count, inside the snapshot, before any warehouse row is loaded.
- **Third review fix: failures keep their declared status.** A non-HTTP failure during generation, such as a database read, is rethrown after the job is marked failed, so the filter answers 503 `SERVICE_UNAVAILABLE` with `retryable: true` instead of an undeclared 500. A lost lease answers the now-declared 408 `PROCESSING_TIMEOUT`, and a completed job with no stored file answers 410 `EXPORT_EXPIRED`. Explicit `filters: null` and `sync: null` return 400 `INVALID_TYPE`, because the request schema declares neither as nullable. `applyBodyParsers` registers the import-upload, draft and address readers before global JSON, so HTTP specs that use the helper get the production order.

### A4a — export history (`MERGED`, #963)

`GET /api/v1/exports` (also `/exports`) lists the session merchant's retained export jobs, newest first, so a user can find and reopen an earlier export. It accepts optional `resource`, `status`, `limit` and `cursor` query parameters and returns `{ data: { items, next_cursor }, meta }`. This slice covers **AC-COM-05-18** and **AC-COM-05-19**, and the shared AC-COM-05-06, 07, 10 and 11 for the list. The history page that consumes it stays in B2.

#### A4a decisions (Claude, 2026-12-04)

- **D-A4-1 History follows the live export permission.** The list contains only jobs whose resource the viewer can export now: `users` with `iam:manage_users`, `warehouses` with `iam:shop_config`. A viewer with neither gets 403 `FORBIDDEN`. A `resource` filter for a resource the viewer may not export also gets 403 `FORBIDDEN`. Rationale: `GET /exports/{id}` already lets any member with the resource permission inspect a tenant job, so the list reveals nothing that the detail route would refuse.
- **D-A4-2 Items are summaries.** An item carries the job id, requester id, resource, format, status, filters, row counts, file name, size and checksum, error code, `created_at`, `completed_at`, `expires_at` and `download_url`. It never carries `row_results`, generation metadata, `error_message` or file bytes. Rationale: warehouse row results hold warehouse ids that A2 redacts by live scope; a summary has none to redact, and the detail route stays the one place that applies the scope check.
- **D-A4-3 Filters are masked like the detail route.** Without `pii:unmask` the stored filters pass through `sanitizeMetadataFilters`, the same function `formatExportJobItem` uses.
- **D-A4-4 Only retained jobs are listed, with a truthful download link.** A job whose `expires_at` has passed is omitted, whether or not TTL cleanup has deleted it yet. `download_url` is present only for a completed job, and omitted when the file holds unmasked PII and the viewer lacks `pii:unmask`, because download would refuse it. A warehouse file can still answer 403 `SCOPE_FORBIDDEN` on download when the viewer's live scopes no longer cover it; the list does not load row results to predict that.
- **D-A4-5 Keyset paging on the microsecond timestamp.** Items are ordered by `created_at DESC, id DESC`. `limit` is 1 to 100, default 25. `next_cursor` encodes the merchant, the `resource` and `status` filters, the `created_at` text with microseconds and the id, as the branch activity feed does. A cursor from another merchant, other filters or a malformed value returns 400 `VALIDATION_ERROR`. The existing `(merchant_id, created_at)` index serves the query, so no migration is needed.
- **D-A4-6 The query string is validated strictly.** An unknown parameter returns 400 `VALIDATION_ERROR` with `UNSUPPORTED_FIELD`. A repeated or non-string parameter returns `INVALID_TYPE`. An unknown `status` returns `INVALID_VALUE`. An unknown `resource` returns 400 `UNSUPPORTED_RESOURCE`, like `POST /exports`.
- **D-A4-7 Reading the history writes no audit**, like `GET /exports/{id}`. `EXPORT_REQUESTED` and `EXPORT_DOWNLOADED` stay the audited events.

A4a defers audit-log exports, the other resource and format combinations and queued generation under ADR-004 to A4b and A4c.

### A4b — audit-log CSV exports (`IN_PROGRESS`)

An audit reader can create, inspect, list and download `{ "resource": "audit_logs", "format": "csv" }` through the A1 routes, job, keyed replay, audit, history and download machinery. The request accepts `entity_type`, `action`, `from_date`, `to_date` and `clamp` filters. The file holds the shop's audit trail, newest first, in the same masked projection as `GET /api/v1/audit-logs` (FEAT-ADM-03). This slice covers the shared **AC-COM-05-01, 06, 07, 08, 10, 11 and 12** for the audit-log resource.

#### A4b decisions (Claude, 2026-12-04)

- **D-A4b-1 The audit reader rule gates audit exports.** Create, inspect, download and history call `authorizeAuditReader` from FEAT-ADM-03 in a `RepeatableRead` transaction: an active session, an active user of the session merchant, live `audit:view`, no `PLATFORM_ADMIN`, and the `*` store scope for anyone but the Owner. Rationale: an export must not reveal more of the log than the list route, and the shop-wide log covers every branch and warehouse. A failed check answers the reader's own 401 `SESSION_INVALID` or 403 `FORBIDDEN`. History lists `audit_logs` jobs only while the same check passes (D-A4-1).
- **D-A4b-2 Rows are the list projection.** Each row is `projectAuditRow`: id, `occurred_at` with microseconds, action, entity type, the entity and actor ids only when they are UUIDs, the allowlisted `before` and `after` values as JSON and `protected_changes`. Reasons, IP addresses, actor labels and every withheld field are never read into the file. The rule check, the row count and the rows share one snapshot.
- **D-A4b-3 Filters follow the list route.** `entity_type` and `action` use the list route's shapes (`INVALID_FORMAT`). `from_date` (inclusive) and `to_date` (exclusive) are RFC 3339 instants with at most microseconds (`INVALID_DATE_TIME`), and `to_date` must be after `from_date` (`INVALID_RANGE`). They are named `from_date` and `to_date` so the masked filter metadata keeps their dates, like other date filters. Unknown filters answer `UNSUPPORTED_FILTER`.
- **D-A4b-4 An audit file holds no PII.** The projection discloses only ids, state names, flags and the shop's UUID scopes, so the file is the same for every reader and is stored as masked. Any reader who passes D-A4b-1 may download it without `pii:unmask`.
- **D-A4b-5 The row ceiling is the A1 rule.** The count of matching rows runs before any row is read. Above `EXPORT_MAX_ROWS` (at most 10,000) the request fails with `EXPORT_LIMIT_EXCEEDED` unless `clamp` is true, which keeps the newest rows and records the truncation note (BR-COM05-09).
- **D-A4b-6 The export sees its own request.** `EXPORT_REQUESTED` commits with the job before generation, so a file without filters that exclude it lists its own request event. This is the truthful state of the log at generation time.

A4b ships only the audit-log CSV. XLSX for any resource waits for X1 (dependency approval). PDF for users, warehouses and audit logs needs the PDF generator that A3 brings, and moves to A4d. Queued generation stays in A4c.

### B1 — warehouse export dialog (`IN_PROGRESS`)

Users with `iam:shop_config` open "Xuất danh sách kho" on `/settings/warehouses` (SCR-WH-01). The dialog sends `POST /api/v1/exports` with `{ resource: "warehouses", format: "csv", sync: true }`, an optional `status` filter and the `clamp` choice. It shows the job's own row counts and metadata and downloads the CSV through `GET /api/v1/exports/{id}/download` with the session token. This slice covers **AC-COM-05-14** for warehouses: idle, loading, empty, validation, forbidden, partial, success and error.

#### B1 decisions (Claude, 2026-12-02)

- **D-B1-1 A frozen command per submission.** The body and a fresh v4 `Idempotency-Key` are frozen at submit. "Thử lại" after a network error, 408 or 5xx resends exactly that command, so a job the API already created is replayed, not duplicated. A changed form gets a new key. Rationale: BR-IDEM-02 replay is only safe with an unchanged body.
- **D-B1-2 Only the newest answer counts, except 403.** Each request has a sequence number, and closing the dialog aborts it. A stale answer is dropped, but a stale 403 still locks the dialog. Loading disables the fieldset and the submit button, and Enter is ignored while pending. Review round 2: the api layer reports a 403 through `onForbidden` as soon as the status line is known, before any body is read, on the create POST and the status GET. Every caller passes it whether its request is current or not, so neither a newer request nor an abort can discard a known 403. A download 403 needs its code (D-B1-4), so it reports forbidden after the body, and an aborted or unreadable body counts as forbidden (fail closed).
- **D-B1-3 Counts come from the job.** `succeeded_rows` is the exported count. Skipped `SCOPE_FORBIDDEN` row results are shown as outside the viewer's scope; other failed rows are counted separately. A `truncation_note` in the metadata shows the clamp note. Zero rows is the empty state and offers no download.
- **D-B1-4 Server messages are never shown.** Only `error.code`, field names and `meta.correlation_id` are read from an error envelope. A download 403 `SCOPE_FORBIDDEN` explains that scopes changed and keeps the dialog usable. Any other 403 is the forbidden state.
- **D-B1-5 The download never follows a server URL.** The client builds `/api/v1/exports/{id}/download` from the job id and saves the file under `file_name` only when it is a plain `.csv` name.
- **D-B1-6 The button follows the API gate.** `WarehouseExportLauncher` shows the export button only when the caller's role grants `iam:shop_config`. It resolves the role the way the app shell does, from `GET /api/v1/me` and `GET /api/v1/roles` through `resolveRolePermissions`, because the login response stores no permissions on the user. The launcher fails closed while loading and on any error, and the dialog still handles a live 403.
- **D-B1-7 Evidence is a stubbed interaction suite.** The suite bundles the real launcher and dialog. It answers `/api/v1/me`, `/api/v1/roles` and `/api/v1/exports` with `page.route`, like the address picker. No unit test file is added, so `apps/web/package.json` is unchanged.
- **D-B1-8 A pending job is kept (review round 1).** "Kiểm tra lại" reads `GET /api/v1/exports/{id}` with the dialog's abort signal, so closing the dialog cancels it. A failed status check keeps the job and offers the check again. A pending job keeps its frozen command, so "Xuất CSV" with unchanged filters replays the same key instead of creating a second export. The recheck stays in B1 because a replayed key can answer `processing`, and without it the dialog would have no way forward.
- **D-B1-9 A download blocks a new export (review round 1).** While the CSV downloads, the form and "Xuất CSV" are disabled and a submit is ignored. A new submission therefore cannot unmount the result and drop a late download 403.
- **D-B1-10 The dialog uses the shared `Sheet` (review round 1).** The native modal dialog from `components/ui/sheet.tsx` traps Tab, closes on Escape and returns focus to the launcher (DESIGN-SYSTEM-UX-RULES "Dialog focus trap and return").
- **D-B1-11 A status check blocks a new export (review round 2).** While "Kiểm tra lại" runs, the form, "Xuất CSV", Enter and "Thử lại" are disabled, as during a download (D-B1-9). A new submission therefore cannot abort the check.

### B2a — user export dialog (`IN_PROGRESS`)

Users with `iam:manage_users` open "Xuất danh sách người dùng" on `/settings/users` (SCR-USR-01). The dialog sends `POST /api/v1/exports` with `{ resource: "users", format: "csv", sync: true }`, optional `role` (`OWNER`, `OPS_CSKH`, `ACCOUNTANT`, `WAREHOUSE`), lowercase `status` (`active`, `suspended`, `disabled`, `pending_verification`, `invited` — matching `User.status` exact equality in `user-export.rows.ts`), and `clamp` filters, and downloads the server-generated (masked unless caller holds `pii:unmask`) CSV via `GET /api/v1/exports/{id}/download` with the session token. This slice covers **AC-COM-05-14** for users across all eight states: idle, loading, empty, validation, forbidden, partial, success and error.

#### B2a decisions (Gemini, 2026-12-06)

- **D-B2a-1 Shared export state machine & client reuse.** Extracted `useExportDialog` and `useExportPermission` from B1 so `UserExportDialog` and `WarehouseExportDialog` share frozen-command idempotency, status-line 403 locking before body reads, abort-on-close, and form locking during loading/check/download while preserving warehouse behavior verbatim. `ExportResult` and `export-state.ts` select resource-specific Vietnamese copy from `job.resource` / `ExportDialogResource`.
- **D-B2a-2 Exact user export contract values.** `userExportBody` sends only set filters (`role`, `status`, `clamp`), omitting `search` (not in `FILTERS[ExportResource.USERS]`). `status` sends stored lowercase values (`active`, `suspended`, `disabled`, `pending_verification`, `invited`) because `readUserRows` compares `userWhere.status = dto.filters.status` case-sensitively without backend changes.
- **D-B2a-3 Page state preservation on `/settings/users`.** `UserExportLauncher` mounts in `apps/web/src/app/settings/users/page.tsx` (omitted when `initialForbidden` is set, and gated on live `iam:manage_users` from `GET /api/v1/me` + `GET /api/v1/roles`), leaving `UserManagementTab` state (search, filters, table rows, bulk selection) untouched and never modifying `UserManagementTab.tsx`.
- **D-B2a-4 Clamped truncation counts as partial.** `jobOutcome` classifies a completed export as `partial` when `outOfScope > 0`, `otherFailed > 0`, or `metadata.truncation_note` is present (so clamped user CSV exports render the partial warning while keeping download enabled).

### B2b — export history (`IN_PROGRESS`)

`/settings/exports` covers **AC-COM-05-15**. Navigation and launchers follow the viewer's live capabilities.
The server remains authoritative for the available resources and download permission. The history consumes the cursor
from A4a's collection endpoint, resets it on resource changes and clears prior results on an expired or denied session.
The list retains display fields only. Download is available for completed CSV jobs only when the summary includes the
canonical entitlement. The browser builds the authenticated request, checks the response type and sanitizes the filename.
On mobile, the same accessible table lays out rows vertically so the status and download action fit without side scrolling.

Allowed paths for B2b are `apps/web/src/app/settings/exports/`, `apps/web/src/features/exports/`,
`apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/export-history.test.ts`,
`apps/web/e2e/export-history.interactions.spec.ts`, this Work Item, its register row and traceability row.

The new unit suite failed before the decoder existed and now passes. The 36 serial Chromium checks cover the new page
and existing warehouse and user launchers, including date/status rendering, paging, filter resets, retry, permission and
session changes, and authenticated CSV versus a JSON response. The page suite passes axe on Chromium mobile. The
production Next build with synthetic responses was inspected at 1440×900 and 390×844 in populated and empty states.
The two viewports had no horizontal overflow, browser errors or axe violations in the history panel.
Artifacts are under `shipde-ops/shots/20261206-com05b2b-final`.

### Later PRs

| Slice | Scope | Acceptance IDs |
| --- | --- | --- |
| A2 (`MERGED`, #732) | Warehouse CSV with warehouse row scopes and authorized download | AC-COM-05-05 and shared 01, 06, 07, 10, 12 |
| X1 (blocked on dependency approval) | XLSX for users and warehouses with Data and Metadata sheets | AC-COM-05-03 and shared 01, 08, 13 |
| A3 | Ledger PDF with financial scopes and reconciliation data | AC-COM-05-04 and shared 01, 06–12 |
| A4a (`MERGED`, #963) | Export history list with permission-filtered summaries and keyset paging | AC-COM-05-18, 19 and shared 06, 07, 10, 11 |
| A4b (`MERGED`, #967) | Audit-log CSV exports for audit readers, in the list route's masked projection | Shared AC-COM-05-01, 06, 07, 08, 10, 11, 12 |
| A4d (after A3 and X1) | PDF for users, warehouses and audit logs with A3's generator; XLSX for audit logs with X1's writer | Shared AC-COM-05-01, 08, 13 |
| A4c | Queued generation under ADR-004 | Shared AC-COM-05-01, 08, 09 |
| B1 (`MERGED`, #771) | Warehouse export dialog on the warehouse settings page | AC-COM-05-14 for warehouses |
| B2a (`IN_PROGRESS`) | User CSV export dialog on `/settings/users` | AC-COM-05-14 for users |
| B2b (`IN_PROGRESS`) | Export history page on A4a's collection history | AC-COM-05-15 |

## WHERE (key files)

- `apps/api/src/exports/exports.dto.ts:13` limits the accepted request to user CSV.
- `apps/api/src/exports/exports.service.ts:32` checks current permissions. The job creation transaction and the download path use the same audit helper.
- `apps/api/src/exports/export-request.store.ts:7` reserves the key before file generation.
- `apps/api/src/exports/export-job.executor.ts:20` claims a job and publishes bytes only while its worker holds the lease.
- `apps/api/src/exports/user-export.rows.ts:27` scopes the query and builds the masked or unmasked rows. `apps/api/src/exports/warehouse-export.rows.ts:51` builds the scoped warehouse query, `:63` reads and rechecks the rows on one snapshot, `:167` redacts inspection and `:188` guards download. `apps/api/src/exports/generators/csv.generator.ts:51` serializes them.
- `apps/api/src/exports/export-audit.ts:7` builds the two tenant audit records.
- `apps/api/src/exports/export-history.query.ts` validates the history query and binds the cursor (D-A4-5, D-A4-6). `apps/api/src/exports/export-history.ts` reads one page and projects summaries (D-A4-2 to D-A4-4). `ExportsService.listExportJobs` applies D-A4-1.
- `apps/api/src/exports/audit-log-export.rows.ts` validates the audit filters (D-A4b-3), applies the reader rule (D-A4b-1) and reads the projected rows (D-A4b-2, D-A4b-5). `apps/api/src/audit-log/audit-log.service.ts` `countRows` shares the list route's filter clause.
- `prisma/migrations/20261201010000_feat_com_05_user_exports/migration.sql:3` creates the export table. `docs/product-spec/contracts/openapi.yaml:26` defines the public contract.

## Verify & RED

Claude repair on `51911158` (only the Supertest helper differed from reviewed `9c76e413`). Before source edits, the export unit specs and two temporary checks produced 7 passes and 8 failures. The failures captured a malformed ID reaching Prisma, the jszip manifest entry, skipped suspended-merchant maintenance, three unnecessary file reads, the million-row ceiling, an accepted unknown role, missing download cache protection and a 410 during key reservation. After repair, the same 15 checks passed. The dependency and ceiling checks were temporary. The three retained unit specs cover the A1 acceptance criteria with in-memory fixtures. Database concurrency and HTTP verification remain pending.

In PowerShell, use `pnpm.cmd` for `pnpm`. From `apps/api`, the new AC-COM-05-10 test on the starting implementation failed because the DTO accepted warehouses. The same command passes with the A1 validator. Before the keyed POST change, the new AC-COM-05-16/17 unit spec failed both tests on the uncommitted A1 cut. The retry returned a different job ID and checksum, and the changed request resolved instead of rejecting with 409.

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/exports-dto.unit.spec.ts
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/user-export.unit.spec.ts
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/export-idempotency.unit.spec.ts
pnpm.cmd exec tsc --noEmit -p tsconfig.json
pnpm.cmd exec eslint src/exports
```

The HTTP specs require an injected `DATABASE_URL` for a disposable migrated database. The commands below are for the DB verification environment. HTTP execution is pending.

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/export-download.supertest.spec.ts
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/export-access.supertest.spec.ts
```

### A2 RED and GREEN

Before the A2 source edits, `warehouse-export.unit.spec.ts` and the updated `exports-dto.unit.spec.ts` failed 6 of 7 tests on the A1 code because the warehouse resource was rejected. A separate check removed only the download scope guard, and the narrowed-scope download test failed. With A2, the four export unit specs pass 18 of 18. `warehouse-export.supertest.spec.ts` covers the PostgreSQL query, the empty scope, cross-tenant 404 probes and the narrowed-scope 403. It runs in the isolated DB gate. That gate failed twice at `9ce19789`. One assertion expected a masked phone, but the HTTP Owner holds `pii:unmask`. Each warehouse now has a distinct phone, and the test asserts that no out-of-scope id, code or phone appears. The 403 response had no `meta`, which the filter above fixes.

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/warehouse-export.unit.spec.ts
pnpm exec tsx --tsconfig tsconfig.json --test src/exports/warehouse-export.supertest.spec.ts
```

### A4a RED and GREEN

From `apps/api`, the two new unit specs pass 7 of 7 and the six export unit specs pass 25 of 25. Two causal REDs were each reverted. Listing every resource regardless of permission failed the AC-COM-05-18 resource test and the AC-COM-05-06 refusal test. Always emitting `download_url` for a completed job failed the summary test. `export-history.supertest.spec.ts` covers PostgreSQL paging, expired-job omission, tenant isolation, the 403 and a foreign cursor; it runs in the isolated DB gate and was not run locally.

```sh
bun test ./src/exports/export-history-query.unit.spec.ts
bun test ./src/exports/export-history.unit.spec.ts
bun test ./src/exports/export-history.supertest.spec.ts
```

### A4b RED and GREEN

From `apps/api`, `audit-log-export.unit.spec.ts` passes 5 of 5, and the eight other export and audit-log unit specs pass 36 of 36 after the shared count refactor. Two causal REDs were each reverted. Gating audit exports on `audit:view` alone, without the reader rule, failed the AC-COM-05-06 test: a non-owner without the `*` store scope could export. Storing the creator's `pii:unmask` flag on an audit file failed the AC-COM-05-08 test: a reader who lost `pii:unmask` could not download a file that holds no PII. `exports-dto.unit.spec.ts` and `export-history-query.unit.spec.ts` no longer list `audit_logs` as unsupported. `audit-log-export.supertest.spec.ts` covers PostgreSQL filtering, tenant isolation, withheld reasons, IPs and phones, history and the 403; it runs in the isolated DB gate and was not run locally.

```sh
bun test ./src/exports/audit-log-export.unit.spec.ts
bun test ./src/exports/audit-log-export.supertest.spec.ts
```

### B1 RED and GREEN

`pnpm --filter @shipde/web test:interactions --workers=1` runs 16 warehouse-export tests (42 in the suite). Four causal REDs each failed exactly one test and were reverted: removing the stale-403 lock (forbidden test), rebuilding the retry command from the edited form (503 retry test), dropping the pending guard (loading test) and ignoring `SCOPE_FORBIDDEN` skips (partial test).

Review round 1 replaced the close-button test with five tests, each shown RED first. With the round-0 `WarehouseExportDialog.tsx` and `ExportResult.tsx` restored under the new launcher, four tests failed. The status-check test found no `export-check-problem`, because the job was replaced by an error. The close test saw no aborted status request. The download test found "Xuất CSV" enabled mid-download. The focus test lost focus outside the dialog on Tab. A launcher that gated on the stored login user's `permissions` never showed the button to an OWNER, so the D-B1-6 test failed. All 42 interaction tests pass with the fixes.

Review round 2 added `warehouse-export-forbidden.interactions.spec.ts` with three tests. A fixture answers one request in the page with 403 headers and a body that never finishes until aborted. All three failed on the round-1 code (`a62e3696`). The status-check test reproduces the finding: a submission during a 403 check showed no forbidden state. The create test stayed loading with no forbidden state. The check-blocking test found "Xuất CSV" enabled during the check. Each half of the fix was then removed alone. Without the early `onForbidden` in the api layer, both 403 tests and the plain forbidden test failed. Without the status-check lock, only the check-blocking test failed. All 45 interaction tests pass with the fixes.

Review round 3 found that main's FEAT-COM-02 warehouse-list harness bundles the real page, so the launcher's GET /me and GET /roles on mount landed in its `writes` list and broke three write assertions. `apps/web/e2e/warehouse-list-harness.ts` now answers those two reads with a role without `iam:shop_config`, so the launcher stays hidden, and keeps them out of `writes`. Every list-suite assertion keeps its meaning. The fix is left to CI, since local runs use no Node or Playwright. The 401 logout pattern was not adopted: it needs an `AuthProvider` in the export harness and changes to the dialog, result and specs.

```sh
pnpm --filter @shipde/web test:interactions --workers=1
pnpm --filter @shipde/web typecheck
pnpm --filter @shipde/web lint
pnpm lint:style-money
```

### B2a RED and GREEN

- Playwright Chromium (`--workers=1`): `bun run --cwd apps/web test:interactions user-export.interactions.spec.ts user-export-forbidden.interactions.spec.ts user-list.interactions.spec.ts --workers=1 --retries=0` — **22 passed** (14 in `user-export.interactions.spec.ts`, 3 in `user-export-forbidden.interactions.spec.ts`, 5 in `user-list.interactions.spec.ts` proving zero regression on `/settings/users`).
- Two causal REDs were executed and reverted: omitting `truncated` from `jobOutcome`'s `partial` classification failed `clamped truncation without failed rows still renders partial state` (`export-partial` missing); omitting `onForbidden` from `useExportDialog.begin` failed `a create 403 locks before its body loads` (`export-forbidden` missing).
- Focused unit & preservation checks: `bun test ./src/tests/user-export-state.test.ts` (6 pass, 0 fail — covers `userExportBody`, `warehouseExportBody`, `jobOutcome`, `requestProblem`, `downloadProblem`, `exportFileName`, and SSR of both `UserExportDialog` and `WarehouseExportDialog`); `bun ./src/app/settings/users/users-page-states.test.ts` (PASS).
- Native gates: `bun run --cwd apps/web typecheck` (`tsgo --noEmit`, PASS), `bun run --cwd apps/web lint` (`oxlint` 0 errors + `biome lint` 0 errors), `bun run format:check` (13/13 changed files PASS), `bun run lint:style-money` (677 findings, 0 violations), `bun scripts/ai/check-no-hardcode.mjs` (PASS), `bun run contract:check` (OpenAPI 3.1.0, 273 endpoints, 0 drift), `bun C:/ShipDeWorker/npm/ui-audit.mjs . HEAD` (9 changed web/ui files, 0 UI craft issues, style-money PASS), `bun run --cwd apps/web build` (Next.js production build PASS).
- Visual verification (`C:/Users/agy02/shipde-ops/shots/20261206-com05b2a`): captured and visually inspected 8 production Next.js `/settings/users` PNGs (`idle`, `success`, `partial` at `1440x900` and `390x844`; `error` and `forbidden` at `1440x900`) — all 8 reported `overflowX=0`, `dlgOverflowX=0`, `unlabeledButtons=0`, and zero console/page errors.
- Unverified local limits: `gitleaks` native binary is not installed in PATH on this host (`bun run security:secrets` unavailable locally); `warehouse-export-fixtures.ts` uses `esbuild` which cannot read ancestor user directory `C:\Users\gumac` under the `agy02` worker account (warehouse preservation verified via `user-export-state.test.ts` and shared `useExportDialog`).

```sh
bun run --cwd apps/web test:interactions user-export.interactions.spec.ts user-export-forbidden.interactions.spec.ts user-list.interactions.spec.ts --workers=1 --retries=0
bun test apps/web/src/tests/user-export-state.test.ts
bun apps/web/src/app/settings/users/users-page-states.test.ts
bun C:/ShipDeWorker/npm/ui-audit.mjs . HEAD
bun run --cwd apps/web typecheck
bun run --cwd apps/web lint
bun run format:check
bun run contract:check
```

## Verification commands

From the repository root, run the contract generator before the drift check.

```sh
pnpm.cmd contract:generate
pnpm.cmd contract:check
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-COM-05 --file docs/product-spec/work-items/FEAT-COM-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check
```

## Business outcome

Authorized operators can download a file of their tenant's users, of the warehouses in their scope, or of the shop's masked audit trail, with generation metadata, truthful row results and role-based masking, and can find their tenant's earlier exports in a history list.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-COM-05`: Exports ("Permission-aware CSV/XLSX/PDF with generation metadata").
- `docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md` — `DEC-002`: Strict tenant isolation; `DEC-016`: Shared contracts and validation.
- `docs/product-spec/docs/01-product/PRODUCT-VISION-SCOPE.md` — Non-negotiable product rules: strict tenant isolation, no cross-tenant existence oracle.
- `docs/product-spec/docs/02-business/NOTIFICATIONS-REPORTS.md` — Section `REP-SEC-01`: "Sensitive views, exports, deletes and support access. Every summary supports drill-down to underlying records, calculation and source lineage. Export includes generation time, filters and data/rule version."
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Capability "Export PII/finance": Owner full action (`A`), Finance scoped (`S`), others denied (`–`). Rule: "Permission evaluation includes tenant, branch, warehouse and carrier-account scope".
- `docs/product-spec/docs/03-ux/INFORMATION-ARCHITECTURE.md` — "Export with filter/version metadata".
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — API conventions, canonical error envelope, correlation ID, tenant scoping.
- `docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md` — Sensitive data masking in UI/log/export; PII classification controls view/export permissions; immutable audit logging.
- `docs/product-spec/docs/06-architecture/ADR.md` — Async job processing for reports and exports.

## Business rules and edge cases

- `BR-COM05-01`: Tenant isolation is mandatory. An actor can only create, list, inspect, and download exports within their authenticated `merchant_id`. Inquiries for export IDs belonging to other tenants return 404 `EXPORT_NOT_FOUND` (no existence oracle).
- `BR-COM05-02`: Resource export requires appropriate capability permissions. Unauthorized requests are rejected immediately with 403 `FORBIDDEN`.
- `BR-COM05-03`: FEAT-RBAC-02 scope enforcement is applied per row. For scoped entities (such as warehouses), rows outside the actor's permitted `warehouse_scopes` are omitted from the export data and recorded as `failed`/`skipped` with `SCOPE_FORBIDDEN` in `row_results`.
- `BR-COM05-04`: PII protection is fail-closed. Requesters without `pii:unmask` receive masked phone numbers and emails (`maskIdentifier`).
- `BR-COM05-05`: Supported formats are strictly `csv`, `xlsx`, and `pdf`. Unsupported format requests fail with 400 `UNSUPPORTED_FORMAT`.
- `BR-COM05-06`: Supported resources are strictly `users`, `warehouses`, `audit_logs`, and `ledgers`. Unsupported resources fail with 400 `UNSUPPORTED_RESOURCE`.
- `BR-COM05-07`: Generation metadata is mandatory in all export formats and must include: Export ID, generated at timestamp, tenant ID, requester user ID & role, filter parameters, rule version, total row count, and SHA-256 checksum.
- `BR-COM05-08`: Export downloads must verify job completion. Downloading a job that is still `PENDING` or `PROCESSING` returns 409 `EXPORT_NOT_READY`. Downloading a `FAILED` job returns 400 `EXPORT_FAILED`.
- `BR-COM05-09`: Synchronous user and warehouse CSV exports enforce the lower of `EXPORT_MAX_ROWS` and 10,000. Requests yielding more rows than allowed fail closed or clamp to the limit with explicit status note.
- `BR-COM05-10`: Every export request and download is recorded in immutable tenant audit logs with masked PII.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-COM-05-01` | Create export job with valid parameters | 201 Created; job created with `status: completed` (or pending); metadata populated; total_rows accurate | Unit & Supertest tests (Slice A) |
| `AC-COM-05-02` | Export users to CSV (RFC 4180) | 200 OK; valid CSV formatted with UTF-8 BOM; metadata banner; properly escaped fields; PII masked if no `pii:unmask` | Unit CSV generator test (Slice A) |
| `AC-COM-05-03` | Export warehouses to XLSX | 200 OK; valid SpreadsheetML XML workbook with Data sheet and Metadata sheet | Unit XLSX generator test (Slice X1, after dependency approval) |
| `AC-COM-05-04` | Export ledgers to PDF | 200 OK; valid PDF 1.4 syntax (`%PDF-1.4`); metadata header; table layout; `%%EOF` trailer | Unit PDF generator test (Slice A) |
| `AC-COM-05-05` | FEAT-RBAC-02 scoped actor exports warehouses | Only permitted warehouses appear in file; unpermitted warehouses recorded as `SCOPE_FORBIDDEN` in `row_results` | Unit scope test and PostgreSQL supertest (A2, CSV) |
| `AC-COM-05-06` | Actor lacking resource permission requests export | 403 `FORBIDDEN` with canonical error; zero export rows generated | Unit RBAC test (Slice A) |
| `AC-COM-05-07` | Actor queries or downloads export from another tenant | 404 `EXPORT_NOT_FOUND`; zero data leaked | Multi-tenant isolation test (Slice A) |
| `AC-COM-05-08` | Download completed export file | 200 OK; streaming response with correct Content-Type, Content-Disposition, and X-Export-Checksum header | Supertest download test (Slice A) |
| `AC-COM-05-09` | Download pending/processing export | 409 `EXPORT_NOT_READY` with actionable retry advice | Supertest lifecycle test (Slice A) |
| `AC-COM-05-10` | Invalid format or resource requested | 400 `VALIDATION_ERROR` with canonical field errors; zero job created | DTO validation negative test (Slice A) |
| `AC-COM-05-11` | DTO rejects non-string types on string fields | 400 `VALIDATION_ERROR` with `INVALID_TYPE` (never 500) | DTO type safety test (Slice A) |
| `AC-COM-05-12` | Audit log recorded for export creation and download | `audit_logs` contains `EXPORT_REQUESTED` and `EXPORT_DOWNLOADED` with masked PII | Audit log test (Slice A) |
| `AC-COM-05-13` | Actor with `pii:unmask` receives unmasked identifiers | Phone and email in export appear in plaintext | PII privilege test (Slice A) |
| `AC-COM-05-14` | Web UI ExportModal state coverage | All 8 required AGENTS.md states (idle, loading, empty, validation, forbidden, partial, success, error) rendered and verified | `apps/web/e2e/warehouse-export.interactions.spec.ts` and `warehouse-export-forbidden.interactions.spec.ts` (B1, warehouses); `apps/web/e2e/user-export.interactions.spec.ts` and `user-export-forbidden.interactions.spec.ts` (B2a, users) |
| `AC-COM-05-15` | Web UI ExportsSettingsPage history and triggers | History table renders with status badges, resource filter toolbar, and launch button | Slice B2b, `apps/web/e2e/export-history.interactions.spec.ts` |
| `AC-COM-05-16` | Repeat the validated request with the same merchant and key | Return the stored job with no additional job, file or audit. Another merchant can use the same key independently. | Keyed replay unit test (A1) |
| `AC-COM-05-17` | Reuse a merchant's key for a different validated request | 409 `IDEMPOTENCY_CONFLICT`; stored job, file and audit are untouched | Key conflict unit test (A1) |
| `AC-COM-05-18` | List export history | 200 with the merchant's retained jobs, newest first, only for resources the viewer can export; summaries with masked filters and no row results; 403 `FORBIDDEN` with no export permission; another tenant's jobs never appear | `export-history.unit.spec.ts` and `export-history.supertest.spec.ts` (A4a) |
| `AC-COM-05-19` | Page and validate the history query | `next_cursor` continues without gaps or repeats; a cursor bound to another merchant or filter, a bad `limit`, an unknown parameter or status returns 400 `VALIDATION_ERROR` | `export-history-query.unit.spec.ts` (A4a) |
