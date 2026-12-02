# FEAT-COM-04 — Imports

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-04` |
| Feature ID | `FEAT-COM-04` |
| Status | `IN_PROGRESS` |
| Assigned author | `CODEX` |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Branch | `feat/feat-com-04-a1b-promotion` |
| Reviewer | Claude, independent review after author handoff |
| Delivery order | 23 |
| Starting head | `8f5c2c93c7f2d87a1552ffe559f4cbd6e4b8a92d` |
| Local origin/main | `8f5c2c93c7f2d87a1552ffe559f4cbd6e4b8a92d` |
| Allowed paths | `apps/api/src/imports/`, `apps/api/package.json`, `packages/contracts/src/`, `prisma/schema.prisma`, `prisma/migrations/20261202120000_feat_com_04_branch_promotion/`, `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row |

## Slice A (API)

A1a merged in PR #711 at `8f5c2c93`. It delivered template download, upload, background validation, durable row results, the issues report and the checksum replay fix, covering COM-04-01 through COM-04-06. Promotion is implemented in A1b. A1a rejects warehouse templates and XLSX with 400. The migration `20261201120000_feat_com_04_imports` creates `imports` (without promotion columns), `import_rows` and `import_replay_keys`. The A1a endpoints are under `/imports` in `docs/product-spec/contracts/openapi.yaml`.

| Later PR | Scope | ACs |
| --- | --- | --- |
| A1b (in progress on the merged A1a base) | Branch promotion: per-row store scope, all-or-nothing branch writes, PROMOTED and SUPERSEDED transitions, `IMPORT_PROMOTED` and branch audit, the promote endpoint, and its own migration for `imports.promoted_at`, `imports.promoted_by_user_id` and the branch contact and address columns | COM-04-07 through COM-04-09 |
| A2 | Warehouse CSV validation, scoped promotion and entity audit | COM-04-01 through COM-04-09 for warehouses |
| A3 | XLSX templates, bounded archive validation and parsing for both entities | COM-04-01 through COM-04-06 for the additional format, with the same scope, promotion and audit guarantees in COM-04-07 through COM-04-09 |
| B | SCR-IMPORT-01 UI with authenticated downloads, preview, issues and revision history | COM-04-10 |

### A1b decisions (2026-12-02)

- Use the same merchant-row lock as uploads, validation and branch management. A higher revision in any state fences an older STAGED revision. Successful promotion supersedes only earlier PROMOTED revisions for that tenant and template. A repeated promotion returns `400 IMPORT_ALREADY_PROMOTED`.
- Read the active session user’s grants by merchant under a shared row lock so a concurrent scope change serializes with promotion. A user whose stored role is OWNER is unrestricted, as in `BranchesService`. For any other role an empty grant list denies every row and a wildcard covers the tenant. Match branch codes case-insensitively and reserve UUID grants for existing branch IDs. Include the row numbers of scope denials in the canonical error. A change of default requires scope on the displaced branch too.
- Reconcile every durable row against the stored valid, warning, error and total counts before applying it. A missing or ambiguous row key, a control-total mismatch or an invalid default blocks the entire revision. Preserve omitted optional fields on updates. Store the structured contact and address along with the phone and address fields used by the current branch API.
- Apply changes and audit in one transaction. The first import into an empty tenant uses the first active row as default unless the file designates one. Default changes are evaluated across the whole revision. Audit only the branch state, masked contact phone, source import, revision and row. Keep user-entered names, addresses and filenames out of the promotion audit.
- Row bound (review repair, 2026-12-02): promotion writes one branch update or create and one audit row per data row inside the merchant-locked transaction (120-second timeout). A revision with more than `MAX_PROMOTION_ROWS` (5,000) rows returns `400 IMPORT_BLOCKED` before any write, keeping at most 10,000 writes under the lock. This is the simplest safe option; batched writes for larger files stay with Slice B.
- Review repairs (2026-12-02): inside the transaction, after the merchant lock, promotion re-reads the actor's effective permissions from the locked user row (`RbacService.lockAndAuthorizeActor`) and returns `403 FORBIDDEN` without `iam:shop_config`; grants come from that same locked row. The contact phone is normalized as the branch API does (trim, strip spaces, dots and hyphens) and an invalid result blocks the revision. Lineage uses the stored import ID. The branch audit records the `phone` column the branch API reads and writes, before and after.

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

| AC/Test ID | Scenario | Expected Result | Evidence required | Status |
| --- | --- | --- | --- | --- |
| COM-04-01 | Authorized user obtains a template and uploads a supported file (branches/warehouses) | Approved version and format are used; private storage, hash and malware check recorded; staging created | API and unit/integration tests | Pending |
| COM-04-02 | Invalid file format, size exceeds config limit, or malware scanner detects threat | Canonical failure (400/422); no unsafe staging or promotion | Negative validation tests | Pending |
| COM-04-03 | File has valid rows and invalid keys, missing scopes, or invalid formats | Preview and issue report identify each excluded row with severity; status set to BLOCKED; promotion blocked | Row-level and control-total tests | Pending |
| COM-04-04 | Optional data is missing | Nonblocking issue marked WARNING; dependent data marked incomplete; staging succeeds | Validation and preview tests | Pending |
| COM-04-05 | Summary stats and durable row results | Control totals (total, valid, error, warning) match row breakdown; durable rows queryable with pagination | Row results and report tests | Pending |
| COM-04-06 | Idempotency and checksum deduplication | Same checksum returns existing import without re-processing; same idempotency key with different content returns 409 CONFLICT | Idempotency and dedupe tests | Pending |
| COM-04-07 | User lacks permission or row scope, or accesses another tenant | Server denies access (403/404); promotion strictly verifies FEAT-RBAC-02 scope for every affected row; missing or unscoped row blocks promotion | Permission and per-row scope tests | A1b unit PASS; isolated HTTP/DB pending |
| COM-04-08 | Revision is promoted or superseded | Explicit promotion applies all-or-nothing mutations to domain entities (branches/warehouses); marks revision PROMOTED and prior revisions SUPERSEDED | Promotion and state transition tests | A1b unit PASS; isolated HTTP/DB pending |
| COM-04-09 | Import action audited | Audit log records IMPORT_PROMOTED with masked PII and actor context; canonical errors include correlation ID | Audit and error tests | A1b unit PASS; isolated HTTP/DB pending |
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

A1b evidence for COM-04-07 through COM-04-09 is in `import-promotion.unit.spec.ts` and `imports-promote.supertest.spec.ts`. The route is implemented in `imports.controller.ts`, transaction and lineage in `import-promotion.ts` and row, scope and default checks in `branch-promotion-plan.ts`. The migration adds only nullable columns, preserving existing branches and revisions.

RED/GREEN on 2026-12-02: `pnpm.cmd --dir apps/api exec tsx --tsconfig tsconfig.json --test src/imports/import-promotion.unit.spec.ts` failed all three cases before wiring promotion (`promoteImport is not a function`), then passed all three. HTTP/PostgreSQL coverage includes foreign tenant, permissions, scoped rows, rollback on audit failure, default replacement and audited supersession. Execution is reserved for the isolated controller gate.

A1a repair evidence against `41198e81` (2026-12-02): the focused unit run failed 13 of 30 checks before production edits. All 13 passed after repair. They cover boundary decoding, source-record loss, transaction scope, claim ownership, parser and session envelopes, uncertain PUT cleanup, lineage, safe diagnostics, tenant key isolation, test-object cleanup and routine contract compilation. Two temporary verification probes covered teardown order and compiler inclusion. A further replay-during-validation case failed during repair and passed after preserving the claim timestamp. Database, live S3 and HTTP Supertests remain for independent verification.

RED for the replay decision: `import-replay.unit.spec.ts` run against the starting head's `apps/api/src` fails at `revisions.length` with `2 !== 1`, because the second key creates a duplicate revision. It passes on this branch. From `apps/api`:

```sh
pnpm exec tsx --tsconfig tsconfig.json --test src/imports/import-replay.unit.spec.ts
```

### A1b local verification

| Check | Result |
| --- | --- |
| `pnpm.cmd exec prisma generate` and config, contracts and testkit builds | PASS on Prisma 6.19.3 |
| `pnpm.cmd contract:generate` and `pnpm.cmd contract:check` | PASS, 92 endpoints and zero generated contract drift |
| `pnpm.cmd exec prisma migrate diff` between base and proposed datamodels | Eight nullable columns match the migration across two tables |
| `pnpm.cmd format:check`, `pnpm.cmd lint` and `pnpm.cmd typecheck` | PASS |
| `pnpm.cmd --dir apps/api exec tsx --tsconfig tsconfig.json --test src/imports/*.unit.spec.ts` | 35 passed, including the three promotion cases |
| Strict TypeScript compile of the two new test files | PASS |
| Documentation validator and strict Work Item/register validation | PASS, A1b remains IN_PROGRESS |
| Controller verification | PostgreSQL migration, HTTP Supertests and isolated `ai:check` pending |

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
