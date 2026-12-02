# FEAT-COM-04 — Imports

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-04` |
| Feature ID | `FEAT-COM-04` |
| Status | `IN_PROGRESS` |
| Assigned author | `CODEX` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Branch | `feat/feat-com-04-a1a-branch-import` |
| Reviewer | Claude, independent review after author handoff |
| Delivery order | 23 |
| Starting head | `5d024b3d2eac1ea303e9d83bb71640a5c452af42` |
| Local origin/main | `f159a85711f88cab151883619a49f2f28d8ee0b4` |
| Allowed paths | `apps/api/src/imports/`, `apps/api/src/storage/storage.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/main.ts` (upload-route body parser registration only), `apps/api/package.json`, `packages/config/src/`, `packages/contracts/src/`, `packages/testkit/src/index.ts`, `prisma/schema.prisma`, `prisma/migrations/20261201120000_feat_com_04_imports/`, the superseded `prisma/migrations/20261029010000_feat_com_04_imports/` and `prisma/migrations/20261030120000_feat_com_04_header_mapping/` (removed), `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row |

## Slice A (API)

A1 is split into two stacked PRs for branch CSV. A1a (this branch) delivers template download, upload, background validation, durable row results, the issues report and the checksum replay fix, covering COM-04-01 through COM-04-06. It has no promotion route, so `POST /imports/{id}/promote` returns 404. A1a rejects warehouse templates and XLSX with 400. The migration `20261201120000_feat_com_04_imports` creates `imports` (without promotion columns), `import_rows` and `import_replay_keys`. The A1a endpoints are under `/imports` in `docs/product-spec/contracts/openapi.yaml`.

| Later PR | Scope | ACs |
| --- | --- | --- |
| A1b (next, stacked on A1a) | Branch promotion: per-row store scope, all-or-nothing branch writes, PROMOTED and SUPERSEDED transitions, `IMPORT_PROMOTED` and branch audit, the promote endpoint, and its own migration for `imports.promoted_at`, `imports.promoted_by_user_id` and the branch contact and address columns | COM-04-07 through COM-04-09 |
| A2 | Warehouse CSV validation, scoped promotion and entity audit | COM-04-01 through COM-04-09 for warehouses |
| A3 | XLSX templates, bounded archive validation and parsing for both entities | COM-04-01 through COM-04-06 for the additional format, with the same scope, promotion and audit guarantees in COM-04-07 through COM-04-09 |
| B | SCR-IMPORT-01 UI with authenticated downloads, preview, issues and revision history | COM-04-10 |

### Review repairs (2026-12-02)

- Private storage fails closed: an S3 write error fails the upload with 500 `STORAGE_ERROR` and nothing is written to local disk (ADR-005). Each upload attempt writes a unique object key, and compensation deletes an object only when no committed import references it.
- Malware check fails closed: with the scanner disabled an upload returns 503 `MALWARE_SCANNER_UNAVAILABLE` and nothing is staged. The `IMPORT_UPLOADED` audit records `malware_scan` (verdict, scanner, scanner version). The upload audit no longer carries the file name.
- The worker claims `UPLOADED` or expired `VALIDATING` imports with a timestamp. It downloads and validates outside the transaction. The tenant, status and claim timestamp fence both terminal transitions. Rows, totals and the validation audit commit together. Storage and database errors remain eligible for the 30-second sweep after the 2-minute claim expires.
- Validation stores the mapping and normalization versions with the source columns and in the validation audit. Issue row numbers count data records after the header, including blank records. Existing unversioned header mappings retain their public representation.
- Every import mutation and child-row query carries the tenant predicate. A non-UUID import ID returns 404 `IMPORT_NOT_FOUND`. Import error bodies include `meta.correlation_id`. Base64, `Idempotency-Key` (1-255), `file_name` (255) and `mime_type` (128) are validated at the boundary.
- The upload route accepts a JSON body sized for a base64 file at `MAX_IMPORT_FILE_SIZE_BYTES`; other routes keep Nest's default limit.
- An invalid branch code leaves `scope_identifier` null; the submitted value stays in `raw_data`. The parser rejects unterminated quotes and reports a populated cell under an empty header as `EXTRA_COLUMNS`. The issue report neutralizes spreadsheet formula prefixes and the phone issue no longer repeats the number. Detail returns the 20 latest revisions and the issue export reads issue columns in pages of 500.
- Controller decision, 2026-12-02, under the Operator's standing authorization: Slice A1a ships with the built-in signature scanner, which fails closed. An external antivirus service is required before production release; that release blocker stays with the Operator, who owns production release.

### Decision: checksum replay (controller, 2026-12-01)

On the starting head, replaying an already staged file under a second fresh idempotency key created another import revision with copied totals and no rows. The response returned the original import, and the latest-revision guard then rejected promotion of that original. Under the operator's standing authorization the controller decided to fix this in A1 (shipped in A1a):

- A second upload of the same file (same tenant, template and checksum) under a new idempotency key returns the original import with its own ID, revision and row results. The new key is bound to that import in `import_replay_keys`.
- It creates no revision, so the original stays the latest revision and remains eligible for promotion in A1b.
- A same-key replay with the same body returns the stored result. The same key with a different body returns 409 `IDEMPOTENCY_CONFLICT`.

## Business outcome and sources

Authorized users can upload and inspect imports, understand validation issues, and trace an immutable revision. The feature catalog defines templates, preview, row errors, checksum and revisions (`MASTER-FEATURE-CATALOG.md`, FEAT-COM-04). `DATA-LIFECYCLE-IMPORTS.md`, Import lifecycle and Lineage, requires private storage, malware check, hash, validation, staging, explicit promotion and source lineage; missing/invalid keys and control-total mismatches block promotion. `STATE-MACHINES.md`, Import and audit run, defines the lifecycle. `SCREEN-SPECIFICATIONS.md`, SCR-IMPORT-01, requires mapping preview, counts, control totals, issues and revision history. `INTERNAL-API.md`, Resource groups, identifies `/imports`; `ERROR-IDEMPOTENCY-RETRY.md` defines `IMPORT_BLOCKED`. `RBAC-APPROVAL-MATRIX.md` requires server-side permission and tenant, branch, warehouse and carrier-account scope. Canonical row schemas are in `contracts/imports/`.

## Preconditions and human decisions

The register records `TASK-FOUND-04`, `FEAT-RBAC-01` and `FEAT-RBAC-02` as MERGED.

HUMAN DECISION (operator delegated product decisions to the coordinator on 2026-10-29; record verbatim in the Work Item, replacing the blocking questions):
1. Scope of FEAT-COM-04: a shared import framework (template download, CSV/XLSX upload, malware/size/type checks from config, parse, validate, preview with per-row issues and control totals, immutable revisions, explicit promotion) plus the first two templates: branches and warehouses (non-financial entities that already exist). Order, shipment, carrier statement, COD and any money-related imports are OUT of scope and belong to the later FEAT-IMP-* Work Items.
2. Identity and idempotency: an import is identified by (tenant, template type, file checksum). Same checksum again returns the existing import and its result (no duplicate work). Changed content creates a new immutable revision of that import. A retry with the same idempotency key returns the same result; the same key with different content returns 409 CONFLICT. Only the latest fully validated revision can be promoted; promotion is explicit, all-or-nothing per revision, and audited.
3. Permissions and scope: upload, preview, job status, row results and report require the target entity's own manage permission (iam:shop_config for branches/warehouses); promotion requires the same permission plus FEAT-RBAC-02 scope for every affected row. A row with a missing, unknown or ambiguous scope identifier is a row error and is never guessed; rows outside the actor's scope are rejected per row.

## Acceptance matrix

| AC | Scenario | Expected result | Evidence required | Status |
| --- | --- | --- | --- | --- |
| COM-04-01 | Authorized user obtains a template and uploads a supported file (branches/warehouses) | Approved version and format are used; private storage, hash and malware check recorded; staging created | API and unit/integration tests | Pending |
| COM-04-02 | Invalid file format, size exceeds config limit, or malware scanner detects threat | Canonical failure (400/422); no unsafe staging or promotion | Negative validation tests | Pending |
| COM-04-03 | File has valid rows and invalid keys, missing scopes, or invalid formats | Preview and issue report identify each excluded row with severity; status set to BLOCKED; promotion blocked | Row-level and control-total tests | Pending |
| COM-04-04 | Optional data is missing | Nonblocking issue marked WARNING; dependent data marked incomplete; staging succeeds | Validation and preview tests | Pending |
| COM-04-05 | Summary stats and durable row results | Control totals (total, valid, error, warning) match row breakdown; durable rows queryable with pagination | Row results and report tests | Pending |
| COM-04-06 | Idempotency and checksum deduplication | Same checksum returns existing import without re-processing; same idempotency key with different content returns 409 CONFLICT | Idempotency and dedupe tests | Pending |
| COM-04-07 | User lacks permission or row scope, or accesses another tenant | Server denies access (403/404); promotion strictly verifies FEAT-RBAC-02 scope for every affected row; missing or unscoped row blocks promotion | Permission and per-row scope tests | Pending |
| COM-04-08 | Revision is promoted or superseded | Explicit promotion applies all-or-nothing mutations to domain entities (branches/warehouses); marks revision PROMOTED and prior revisions SUPERSEDED | Promotion and state transition tests | Pending |
| COM-04-09 | Import action audited | Audit log records IMPORT_PROMOTED with masked PII and actor context; canonical errors include correlation ID | Audit and error tests | Pending |
| COM-04-10 | SCR-IMPORT-01 UI presentation | Web UI states show truthful results and usable recovery | UI acceptance tests | Pending |

## WHERE (key files)

- `apps/api/src/imports/imports.controller.ts:46` serves the template; `:61` accepts the authenticated upload; `:169` lists rows; `:203` exports issues. Every route requires `iam:shop_config`.
- `apps/api/src/imports/imports.constants.ts:123` rejects every template other than branches.
- `apps/api/src/imports/import-file.ts:5` enforces size, CSV type, malware scan and the SHA-256 checksum.
- `apps/api/src/imports/imports.service.ts:43` registers the upload under the merchant lock; `:61` resolves checksum and key replays first.
- `apps/api/src/imports/import-replay.ts:5` implements the replay decision; `:37` binds a later key in `import_replay_keys`.
- `apps/api/src/imports/import-worker.ts` validates in the background, sets BLOCKED or STAGED and stores durable rows; `import-recovery.ts` holds the conditional claim, the stale-import sweep query and the conditional failure transition.
- `apps/api/src/imports/import-http.ts` validates IDs, base64 and the idempotency key and adds the correlation ID to error bodies; `import-body-parser.ts` sizes the upload-route JSON body.
- `apps/api/src/imports/branch-row.ts` validates one branch row.
- `apps/api/src/imports/import-audit.ts:22` writes masked audit entries with the correlation ID.
- `prisma/migrations/20261201120000_feat_com_04_imports/migration.sql` and the `Import`, `ImportRow` and `ImportReplayKey` models in `prisma/schema.prisma`.

## Verify & RED

| AC | Test |
| --- | --- |
| COM-04-01 | `import-upload.unit.spec.ts` template and staged upload; `imports-upload.supertest.spec.ts` template and upload |
| COM-04-02 | `import-upload.unit.spec.ts` rejected files; `imports-upload.supertest.spec.ts` rejected files |
| COM-04-03 | `import-validation.unit.spec.ts` blocked rows; `imports-upload.supertest.spec.ts` COM-04-03/05 |
| COM-04-04 | `import-validation.unit.spec.ts` warnings |
| COM-04-05 | `import-validation.unit.spec.ts` control totals and pagination |
| COM-04-06 | `import-replay.unit.spec.ts`; `imports-upload.supertest.spec.ts` replay |
| Review repairs | `import-storage.unit.spec.ts`, `import-worker.unit.spec.ts`, `import-tenancy.unit.spec.ts`, `import-rows.unit.spec.ts`, `import-boundary.unit.spec.ts`, `import-body-parser.unit.spec.ts`, `import-contracts.unit.spec.ts` and the new cases in `import-upload.unit.spec.ts` |

COM-04-07 through COM-04-09 are verified in A1b.

A1a repair evidence against `41198e81` (2026-12-02): the focused unit run failed 13 of 30 checks before production edits. All 13 passed after repair. They cover boundary decoding, source-record loss, transaction scope, claim ownership, parser and session envelopes, uncertain PUT cleanup, lineage, safe diagnostics, tenant key isolation, test-object cleanup and routine contract compilation. Two temporary verification probes covered teardown order and compiler inclusion. A further replay-during-validation case failed during repair and passed after preserving the claim timestamp. Database, live S3 and HTTP Supertests remain for independent verification.

RED for the replay decision: `import-replay.unit.spec.ts` run against the starting head's `apps/api/src` fails at `revisions.length` with `2 !== 1`, because the second key creates a duplicate revision. It passes on this branch. From `apps/api`:

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/imports/import-replay.unit.spec.ts
```

## Verification commands

From `apps/api` (use `pnpm.cmd` in PowerShell):

```sh
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec eslint src/imports
pnpm exec tsx --tsconfig tsconfig.json --test src/imports/*.unit.spec.ts
```

The Supertest needs an injected `DATABASE_URL` and fails closed without one:

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/imports/imports-upload.supertest.spec.ts
```

From the repository root run `pnpm contract:generate`, `pnpm contract:check`, `python docs/product-spec/scripts/validate_docs.py` and `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-04 --file docs/product-spec/work-items/FEAT-COM-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict`.
