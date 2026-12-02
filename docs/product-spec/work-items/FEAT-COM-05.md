# FEAT-COM-05 — Exports

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-05` |
| Feature ID | `FEAT-COM-05` |
| Status | `IN_PROGRESS` |
| Assigned author | `CODEX` |
| Reviewer | Claude, independent exact-head review. L4 requires human sign-off. |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Delivery order | 24 |
| Dependencies | `TASK-FOUND-04`, `FEAT-AUTH-01`, `FEAT-AUTH-06`, `FEAT-RBAC-01`, `FEAT-RBAC-02`, `FEAT-ORG-01`, `FEAT-WH-01` |
| Branch | `feat/feat-com05-a1` |
| Checkout | `.worktrees/com05-a1`, starting head `629d001a9bb2aa2453604d99b8e03682e2ae221f`, local `origin/main` `cfe58917bff7e5a5b0f6819499be2a83ca16c8c0` |
| Risk | HIGH. Tenant isolation, RBAC, audit and PII handling. |
| Allowed paths | `apps/api/src/exports/`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `pnpm-lock.yaml` (restore the `origin/main` lockfile when removing the unused jszip dependency), `packages/config/src/`, `packages/contracts/src/`, `prisma/schema.prisma`, `prisma/migrations/20261201010000_feat_com_05_user_exports/`, deletion of `prisma/migrations/20261029170000_feat_com_05_exports/`, `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row |
| Pull Request | A1 replaces the API scope of #482. Web UI work is tracked separately in #470. |

## Slice A (API)

### A1 — synchronous user CSV exports

Users with `iam:manage_users` can create an export with `POST /api/v1/exports`, inspect its row results with `GET /api/v1/exports/{id}` and download the CSV with `GET /api/v1/exports/{id}/download`. The same routes are available under `/exports`. This slice covers **AC-COM-05-01, 02, 06, 07, 08, 09, 10, 11, 12, 13, 16 and 17** for user CSV.

- The session determines the tenant. The user query runs within that tenant and accepts role, status and clamp filters. Warehouse row scopes apply to A2.
- Each exported user has a result row. Generation records the actual row counts, rule version, data checksum and file checksum. TTL cleanup and stale-job recovery remain tenant-scoped.
- The database commits the job and `EXPORT_REQUESTED` audit together. Download enforces current permissions, checks the file's PII marker, and records `EXPORT_DOWNLOADED`. Audit filters are always masked.
- The DTO rejects other resources and formats, unsupported filters and `sync: false`. Collection history is deferred.
- **Controller decision, 2026-12-02 (BR-IDEM-02).** A1 accepts an optional `Idempotency-Key` header. A retained job reserves the key for its merchant and stores a SHA-256 hash of the validated request. A match returns the stored job with current viewer permissions and request correlation metadata. A changed request returns 409 `IDEMPOTENCY_CONFLICT`. Only the reservation winner audits and generates the CSV. A concurrent replay can see the job still processing. TTL cleanup releases the key with the job. Unkeyed requests create a fresh export.

A1 validates role names against the user role enum before reserving a job or writing its audit.

### Later PRs

| Slice | Scope | Acceptance IDs |
| --- | --- | --- |
| A2 | Warehouse XLSX with warehouse row scopes and authorized download | AC-COM-05-03, 05 and shared 01, 06–13 |
| A3 | Ledger PDF with financial scopes and reconciliation data | AC-COM-05-04 and shared 01, 06–12 |
| A4 | Audit-log exports, remaining resource/format combinations, collection history and queued generation under ADR-004 | Shared AC-COM-05-01, 06–12 |
| B | Export modal and export history page | AC-COM-05-14, 15 |

## WHERE (key files)

- `apps/api/src/exports/exports.dto.ts:13` limits the accepted request to user CSV.
- `apps/api/src/exports/exports.service.ts:32` checks current permissions. The job creation transaction and the download path use the same audit helper.
- `apps/api/src/exports/export-request.store.ts:7` reserves the key before file generation.
- `apps/api/src/exports/export-job.executor.ts:20` claims a job and publishes bytes only while its worker holds the lease.
- `apps/api/src/exports/user-export.rows.ts:10` scopes the query and builds the masked or unmasked rows. `apps/api/src/exports/generators/csv.generator.ts:51` serializes them.
- `apps/api/src/exports/export-audit.ts:7` builds the two tenant audit records.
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

Authorized operators can download a file of their tenant's users with generation metadata, truthful row results and role-based masking.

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
- `BR-COM05-09`: Synchronous user CSV exports enforce the lower of `EXPORT_MAX_ROWS` and 10,000. Requests yielding more rows than allowed fail closed or clamp to the limit with explicit status note.
- `BR-COM05-10`: Every export request and download is recorded in immutable tenant audit logs with masked PII.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-COM-05-01` | Create export job with valid parameters | 201 Created; job created with `status: completed` (or pending); metadata populated; total_rows accurate | Unit & Supertest tests (Slice A) |
| `AC-COM-05-02` | Export users to CSV (RFC 4180) | 200 OK; valid CSV formatted with UTF-8 BOM; metadata banner; properly escaped fields; PII masked if no `pii:unmask` | Unit CSV generator test (Slice A) |
| `AC-COM-05-03` | Export warehouses to XLSX | 200 OK; valid SpreadsheetML XML workbook with Data sheet and Metadata sheet | Unit XLSX generator test (Slice A) |
| `AC-COM-05-04` | Export ledgers to PDF | 200 OK; valid PDF 1.4 syntax (`%PDF-1.4`); metadata header; table layout; `%%EOF` trailer | Unit PDF generator test (Slice A) |
| `AC-COM-05-05` | FEAT-RBAC-02 scoped actor exports warehouses | Only permitted warehouses appear in file; unpermitted warehouses recorded as `SCOPE_FORBIDDEN` in `row_results` | Unit scope test (Slice A) |
| `AC-COM-05-06` | Actor lacking resource permission requests export | 403 `FORBIDDEN` with canonical error; zero export rows generated | Unit RBAC test (Slice A) |
| `AC-COM-05-07` | Actor queries or downloads export from another tenant | 404 `EXPORT_NOT_FOUND`; zero data leaked | Multi-tenant isolation test (Slice A) |
| `AC-COM-05-08` | Download completed export file | 200 OK; streaming response with correct Content-Type, Content-Disposition, and X-Export-Checksum header | Supertest download test (Slice A) |
| `AC-COM-05-09` | Download pending/processing export | 409 `EXPORT_NOT_READY` with actionable retry advice | Supertest lifecycle test (Slice A) |
| `AC-COM-05-10` | Invalid format or resource requested | 400 `VALIDATION_ERROR` with canonical field errors; zero job created | DTO validation negative test (Slice A) |
| `AC-COM-05-11` | DTO rejects non-string types on string fields | 400 `VALIDATION_ERROR` with `INVALID_TYPE` (never 500) | DTO type safety test (Slice A) |
| `AC-COM-05-12` | Audit log recorded for export creation and download | `audit_logs` contains `EXPORT_REQUESTED` and `EXPORT_DOWNLOADED` with masked PII | Audit log test (Slice A) |
| `AC-COM-05-13` | Actor with `pii:unmask` receives unmasked identifiers | Phone and email in export appear in plaintext | PII privilege test (Slice A) |
| `AC-COM-05-14` | Web UI ExportModal state coverage | All 8 required AGENTS.md states (idle, loading, empty, validation, forbidden, partial, success, error) rendered and verified | `exports-page-states.test.ts` (Slice B — PR #470) |
| `AC-COM-05-15` | Web UI ExportsSettingsPage history and triggers | History table renders with status badges, resource filter toolbar, and launch button | `exports-page-states.test.ts` (Slice B — PR #470) |
| `AC-COM-05-16` | Repeat the validated request with the same merchant and key | Return the stored job with no additional job, file or audit. Another merchant can use the same key independently. | Keyed replay unit test (A1) |
| `AC-COM-05-17` | Reuse a merchant's key for a different validated request | 409 `IDEMPOTENCY_CONFLICT`; stored job, file and audit are untouched | Key conflict unit test (A1) |
