# FEAT-COM-04 — Imports

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-04` |
| Feature ID | `FEAT-COM-04` |
| Status | `IN_PROGRESS` |
| Assigned author | `CODEX` (Slices A1a and A1b); `CLAUDE` (Slices B1b, B1c); `GEMINI` (Slice B1a, trimmed for reviewability by `CLAUDE`; Slice B1d) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Branch | `feat/feat-com-04-b2-warehouse-import` |
| Reviewer | Independent reviewer that did not write the slice (Slice A1b: Claude, after author handoff; Slices B1b and B1c: an independent Claude subagent; Slice B1a: `CODEX`; Slice B1d: independent reviewer pending) |
| Delivery order | 23 |
| Starting head | `23e670477b2a53c49acb654d0cae7cc745b74b01` (Slice B1d); `8f5c2c93c7f2d87a1552ffe559f4cbd6e4b8a92d` (Slice A1b); `7662bbab` (Slice B1c); `911eae93` (Slice B1b); `ab248e6e` (Slice B1a); A1a from `5d024b3d2eac1ea303e9d83bb71640a5c452af42` |
| Local origin/main | `23e670477b2a53c49acb654d0cae7cc745b74b01` (Slice B1d); `0683baec` (A1b, after merging origin/main); `7662bbab` (B1c) |
| Allowed paths | Slice B1d: see `Allowed paths (Slice B1d)` below. Slice A1b (merged as #718): `apps/api/src/imports/`, `apps/api/package.json`, `apps/api/test-manifest/180-imports.txt`, `packages/contracts/src/`, `prisma/schema.prisma`, `prisma/migrations/20261206430400_feat_com_04_branch_promotion/`, `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row. Slice B1c (merged as #968): see `Allowed paths (Slice B1c)` below. Slice B1b (merged as #965): see `Allowed paths (Slice B1b)` below. Slice B1a (merged as #770): `apps/web/src/app/settings/imports/`, `apps/web/src/features/imports/`, `apps/web/e2e/imports-support.ts`, `apps/web/e2e/imports-upload.interactions.spec.ts`, `apps/web/e2e/imports-session.interactions.spec.ts`, `apps/web/playwright.interactions.config.ts`, `apps/web/src/tests/import-state.test.ts`, `apps/web/src/tests/import-upload-store.test.ts`, `apps/web/package.json` (test script only), this Work Item, its register row and one `TRACEABILITY.md` row. Slice A1a (merged): `apps/api/src/imports/`, `apps/api/src/storage/storage.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/main.ts` (upload-route body parser registration only), `apps/api/package.json`, `packages/config/src/`, `packages/contracts/src/`, `packages/testkit/src/index.ts`, `prisma/schema.prisma`, `prisma/migrations/20261201120000_feat_com_04_imports/`, the superseded `prisma/migrations/20261029010000_feat_com_04_imports/` and `prisma/migrations/20261030120000_feat_com_04_header_mapping/` (removed), `docs/product-spec/contracts/openapi.yaml`, this Work Item and its delivery register row |

## Slice A (API)

A1a merged in PR #711 at `8f5c2c93`. It delivered template download, upload, background validation, durable row results, the issues report and the checksum replay fix, covering COM-04-01 through COM-04-06. Promotion is implemented in A1b. A1a rejects warehouse templates and XLSX with 400. The migration `20261201120000_feat_com_04_imports` creates `imports` (without promotion columns), `import_rows` and `import_replay_keys`. The A1a endpoints are under `/imports` in `docs/product-spec/contracts/openapi.yaml`.

| Later PR | Scope | ACs |
| --- | --- | --- |
| A1b (in progress on the merged A1a base) | Branch promotion: per-row store scope, all-or-nothing branch writes, PROMOTED and SUPERSEDED transitions, `IMPORT_PROMOTED` and branch audit, the promote endpoint, and its own migration for `imports.promoted_at`, `imports.promoted_by_user_id` and the branch contact and address columns | COM-04-07 through COM-04-09 |
| A2a | Warehouse CSV template, upload, validation, revision history and issue export | COM-04-01 through COM-04-06 for warehouse CSV |
| A2b | Scoped, atomic warehouse promotion and entity audit | COM-04-07 through COM-04-09 for warehouses |
| A3 | XLSX templates, bounded archive validation and parsing for both entities | COM-04-01 through COM-04-06 for the additional format, with the same scope, promotion and audit guarantees in COM-04-07 through COM-04-09 |
| B | SCR-IMPORT-01 UI with authenticated downloads, preview, issues and revision history | COM-04-10 |

### A1b decisions (2026-12-02)

- Use the same merchant-row lock as uploads, validation and branch management. A higher revision in any state fences an older STAGED revision. Successful promotion supersedes only earlier PROMOTED revisions for that tenant and template. A repeated promotion returns `400 IMPORT_ALREADY_PROMOTED`.
- Read the active session user’s grants by merchant under a shared row lock so a concurrent scope change serializes with promotion. A user whose stored role is OWNER is unrestricted, as in `BranchesService`. For any other role an empty grant list denies every row and a wildcard covers the tenant. Match branch codes case-insensitively and reserve UUID grants for existing branch IDs. Include the row numbers of scope denials in the canonical error. A change of default requires scope on the displaced branch too.
- Reconcile every durable row against the stored valid, warning, error and total counts before applying it. A missing or ambiguous row key, a control-total mismatch or an invalid default blocks the entire revision. Preserve omitted optional fields on updates. Store the structured contact and address along with the phone and address fields used by the current branch API.
- Apply changes and audit in one transaction. The first import into an empty tenant uses the first active row as default unless the file designates one. Default changes are evaluated across the whole revision. Audit only the branch state, masked contact phone, source import, revision and row. Keep user-entered names, addresses and filenames out of the promotion audit.
- Row bound (review repair, 2026-12-02): promotion writes one branch update or create and one audit row per data row inside the merchant-locked transaction (120-second timeout). A revision with more than `MAX_PROMOTION_ROWS` (5,000) rows returns `400 IMPORT_BLOCKED` before any write, keeping at most 10,000 writes under the lock. This is the simplest safe option; batched writes for larger files stay with Slice B.
- Review repairs (2026-12-02): inside the transaction, after the merchant lock, promotion re-reads the actor's effective permissions from the locked user row (`RbacService.lockAndAuthorizeActor`) and returns `403 FORBIDDEN` without `iam:shop_config`; grants come from that same locked row. The contact phone is normalized as the branch API does (trim, strip spaces, dots and hyphens) and an invalid result blocks the revision. Lineage uses the stored import ID. The branch audit records the `phone` column the branch API reads and writes, before and after.
- Review round at `6683e6c7` (2026-12-03): CHANGES_REQUIRED with two P1 findings, both fixed. (1) Deadlock with role deletion: the actor lock takes the user row and then its custom role, while role deletion locks the role and then its assignees, so PostgreSQL can abort promotion as the deadlock victim, which returned 500. Promotion now retries a deadlock or serialization failure (`isDeadlockOrSerializationError`, as RBAC uses) in a fresh transaction up to three attempts; nothing is written by an aborted attempt. A conflict that persists answers the retryable `409 CONFLICT` RBAC already uses, documented on the route. (2) The branch and `IMPORT_PROMOTED` audits and `promoted_by_user_id` now use the locked actor snapshot returned by `lockAndAuthorizeActor`, not the request actor (COM-04-09). Next review round pending.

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
| COM-04-10 | SCR-IMPORT-01 UI presentation | Web UI states show truthful results and usable recovery | UI acceptance tests | In Progress (B1a #770, B1b #965, B1c #968 merged; B1d implemented) |
| AC-COM-04-10a | Open SCR-IMPORT-01 with imports, with none, with 500/503, with 403, with 401. | List with status labels and totals; empty state with next actions; error with retry and correlation id; dedicated forbidden state resolved from `GET /me` + `GET /roles`; session-expired guidance. | interactions spec | Implemented (Slice B1b) |
| AC-COM-04-10b | Download the branch template; the download fails. | Authenticated download of `branches-template.csv`; failure shows error + correlation id, no success text. | interactions spec | Implemented (Slice B1b) |
| AC-COM-04-10c | Upload a branch CSV: 202, the same file again (200), 400, 409, 503/404/off-contract 2xx then retry, page remount, 403 with an unreadable body, 401, double submit / Enter while pending. | 202/200 show the validation-result summary (status label, total/valid/blocking/warning counts, truthful note, no promote action); only 400/409 settle, with safe client text; every other outcome keeps the frozen command and retry resends the identical Idempotency-Key and body, also after a remount; one request per submit; 403 locks the form on the status line; 401 shows session-expired guidance; correlation id shown, server text never. | unit + interactions spec | Implemented (Slice B1a) |
| AC-COM-04-10d | Detail of a VALIDATING import refreshed to BLOCKED; STAGED import. | Status label, counts, hash and revisions shown; manual refresh updates; BLOCKED explains blocking rows; eligible latest STAGED exposes promote action in B1d. | interactions spec | Implemented (Slice B1c, updated B1d) |
| AC-COM-04-10e | Row results filtered by ERROR, paged, with a slow stale response arriving after a faster one. | Only the latest request's rows are shown; issues show severity, field, code and message; raw data never rendered. | interactions spec + unit | Implemented (Slice B1c) |
| AC-COM-04-10f | Apply the latest staged branch CSV and handle rejected, conflicting or uncertain replies. | Require explicit confirmation and block duplicate submissions. Show committed counts and refresh revision history on a valid 200. Lock on 401 or permission denial, show rejected row numbers on scope denial, and reconcile an uncertain outcome before retry. | unit + interactions spec + visual inspection | Implemented (Slice B1d) |
| AC-COM-04-10g | Download the issue CSV for a branch-import revision; retry after an invalid response. | Sends the active session to the selected revision's export and gives a valid CSV to the browser. Invalid responses show a retry. Lost permission locks the screen and a closed detail or ended session cannot save a late file. | interactions spec + visual inspection | Implemented (Slice B1e) |
| AC-COM-04-10h | Browse more than 20 branch-import revisions. Move to the last page and back. | Uses the server total and offset, keeps pages separate, disables unavailable navigation and resets to the first page for a new session or upload result. | unit + interactions spec + visual inspection | Implemented (Slice B1f) |
| AC-COM-04-10i | Open branch imports from Settings with shop configuration access. Check the same menu with shop read access only. | Desktop and mobile navigation open the correct route and announce the active page. The route appears in navigation and search only with shop configuration access. | shell assertions, live Playwright, 1440/390 visual inspection | Implemented (Slice B1g) |
| AC-COM-04-11a | Upload and review a warehouse CSV revision. | The warehouse template, validation, issue export and replay work end to end. Warehouse history requires an explicit template filter. Promotion rejects the staged warehouse revision without writing location records. | import validation unit spec and upload HTTP spec | Implemented (Slice A2a) |
| AC-COM-04-11b | Apply the latest staged warehouse revision. | Require shop configuration permission and live warehouse scope for every affected row and any displaced default. Apply the warehouse rows, revision transitions and audit in one transaction. Report denied row numbers. | promotion HTTP spec | Implemented (Slice A2b) |
| AC-COM-04-12a | Choose warehouse CSV, download the template, upload and read the revision, then switch back to branches. | The template, upload payload, history and detail use the selected data type. The active session owns the request and its result. Switching data type clears the previous file and result. | serial Chromium interactions, UI audit and visual inspection | Implemented (Slice B2a) |
| AC-COM-04-12b | Confirm and apply a staged warehouse revision. | The dialog explains the tenant transaction and scope on a displaced default. Scope denial shows safe row numbers and a lookup code. Successful promotion refreshes the revision history. An uncertain result is checked before retry. | serial Chromium interactions, UI audit and visual inspection | Implemented (Slice B2b) |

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
- Slice B1a web: `apps/web/src/features/imports/api.ts:75` reports the status line before any body read, `:88` decodes `ImportSummary` strictly (RFC 3339 `created_at`/`updated_at` with a real calendar date, hours 00-23, minutes and seconds 00-59 (a leap second `:60` is rejected) and an in-range offset), `:124` requires `meta.correlation_id`, `:138` posts the frozen command with its own owner's token; `apps/web/src/features/imports/import-state.ts:69` mints the Idempotency-Key, `:94` lets only 400/409 settle; `apps/web/src/features/imports/upload-store.ts:66` keys the module store (command, pending request, result, lock) to the signed-in token and merchant, `:102` keeps the sticky 403 lock, `:110` submits and `:115` discards a command whose owner is no longer signed in; `apps/web/src/features/imports/ImportsScreen.tsx:43` signs out before the 401 sign-in link; `apps/web/e2e/imports-upload.interactions.spec.ts:1`, `apps/web/e2e/imports-session.interactions.spec.ts:1`.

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

The rollback test reproduced the hosted failure locally with an isolated PostgreSQL 16 database. The original failure injection missed the transaction's audit write. The repaired test injects the failure at the actual transaction delegate and verifies that branch changes, revision status and audit rows roll back. All six focused promotion cases passed.

RED/GREEN on 2026-12-02: `pnpm.cmd --dir apps/api exec tsx --tsconfig tsconfig.json --test src/imports/import-promotion.unit.spec.ts` failed all three cases before wiring promotion (`promoteImport is not a function`), then passed all three. HTTP/PostgreSQL coverage includes foreign tenant, permissions, scoped rows, rollback on audit failure, default replacement and audited supersession. Execution is reserved for the isolated controller gate.

RED/GREEN for the `6683e6c7` review repairs (2026-12-03), same command: with the starting `import-promotion.ts` the two new cases fail (audit actors `['OWNER', 'OWNER']` instead of the locked `['MANAGER', 'MANAGER']`; a deadlock-aborted transaction answers `500 INTERNAL_ERROR`). With the repair all five pass, and `src/imports/*.unit.spec.ts` passes 37 of 37.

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

## Slice B1a (web)

Slice B1a delivers the upload part of `SCR-IMPORT-01` at `apps/web/src/app/settings/imports/page.tsx` for `template_type=branches` (CSV only), consuming the merged A1a endpoint `POST /api/v1/imports/upload`. The operator chooses a `.csv`, uploads it with one frozen command and Idempotency-Key, and sees the validation-result summary from the 202/200 answer.

Slice split (2026-12-03): Gemini wrote Slice B1 as one 1,900-line screen; Claude trimmed it to this reviewable slice (about 770 production lines) and deleted the code for the deferred ACs. Slice B1b was planned to deliver AC-COM-04-10a (import history list, empty/error states and a permission pre-gate from `GET /me` + `GET /roles` via `resolveRolePermissions`), AC-COM-04-10b (template download), AC-COM-04-10d (detail with manual refresh, hash and revisions) and AC-COM-04-10e (row results with stale-response guard); on 2026-12-04 it was split again (see Slice B1b below), and 10d and 10e move to Slice B1c. Out of scope for both: issues CSV export, promotion and supersede history (requires A1b), warehouse template, XLSX upload and navigation menu changes.

### Design Plan (5 lines)

1. **Primary task:** A shop operator uploads a branch `.csv` on `SCR-IMPORT-01` and reads the validation result of that upload.
2. **Layout:** One surface separated by `1px` hairlines (`--border-subtle`) and an 8px rhythm: title, file picker with the primary upload action, alerts, then the result summary (status badge, four tabular counts, one truthful note).
3. **Reused tokens:** `apps/web/src/app/globals.css` variables (`--bg-app`, `--bg-card`, `--border-subtle`, `--border-focus`, `--text-primary`, `--text-secondary`, `--text-muted`, `--status-risk-*`), `.btn-primary`, `.btn-secondary`, `.modern-input`, `.badge-*`, `.tabular-nums`, `.font-mono`.
4. **UI states:** Empty (no file chosen, upload disabled), reading, pending (input, upload and Enter locked, also after a remount), success (202) and duplicate (200) summaries, safe-text errors with correlation id and a retry that resends the same command, a notice when a command was discarded because another account signed in, dedicated 403 forbidden lock, 401 session-expired guidance.
5. **Safety & privacy:** Status line before body, strict decoding of the 2xx answer, only code/field codes/correlation id kept from errors, no row data rendered, no promote action.

### Decisions (Slice B1a)

Recorded on 2026-12-02 by the author (Gemini) and revised on 2026-12-03 by Claude when trimming, under the Operator's standing authorization; local to Slice B1a.

- **D-B1-1 — Manual refresh instead of background polling (moved to B1b):** B1a shows the summary of the upload answer only; the refresh button belongs with the detail view in B1b. The UPLOADED/VALIDATING note says the detail view arrives later.
- **D-B1-2 — Row payloads never rendered:** B1a decodes only `ImportSummary` counts and labels; `preview_rows` is checked to be an array and never read, so `raw_data` and `normalized_data` never enter UI state.
- **D-B1-3 — Promotion deferred with plain note and no fake CTA:** The STAGED note states that applying arrives in a later release; the summary renders no button. The FAILED note tells the operator to correct the file first, because identical bytes replay the same failed import.
- **D-B1-4 — Frozen upload command:** Choosing a `.csv` reads its bytes and freezes `{ idempotencyKey, body }` with one key from `newIdempotencyKey()` (`crypto.randomUUID()`, else RFC 4122 v4 from `crypto.getRandomValues` on plain HTTP). Only a 400 or 409 settles the command; any other answer (401, 403, 404, 413, 5xx, network, off-contract 2xx) keeps it and retry resends the identical key and body. The command, the pending request, its answer (summary or error) and the 403 lock live in a module store (`upload-store.ts`, never browser storage), so an AppShell remount keeps them: a form remounted while a request is pending shows it pending and then the summary, and cannot double-submit. The command is bound to the token and merchant id captured when the file was chosen, before its bytes are read; the read sequence and the in-progress read live in the store too, so a read that is no longer current (a newer file was chosen, or the session changed, also when its form has since unmounted) is a pure no-op: its bytes are dropped and the current owner's command, Idempotency-Key, error, result and notice stay untouched. A session change during a read shows the owner-changed notice once, when the store resets for the new owner. The command is sent only with its own token; if another session has since signed in (for example in a second tab), the store drops everything for the old owner and the command is discarded without being sent. One module-level storage listener detects the owner change, resets the store and notifies every subscriber, so no part of the screen keeps the previous account's result or lock. A cancelled file chooser keeps the command; a new file mints a new key.
- **D-B1-5 — Status line first, strict decoding, no server text:** The client reports the HTTP status before reading any body, so a 403 locks the form even when its body never arrives or is unreadable; the lock is sticky for the signed-in owner, also across remounts. 2xx answers other than 200/202, `success !== true`, a missing `meta.correlation_id`, a missing `mapping`/`preview_rows`/`revisions` array or any off-contract `ImportSummary` field (UUIDs, `template_type=branches`, status enum, non-negative integer counts, revision at least 1, RFC 3339 `created_at`/`updated_at` with a real calendar date, hours 00-23, minutes and seconds 00-59 (a leap second `:60` is rejected) and an in-range offset) are errors. Errors keep only a well-formed `code`, field `code`s and a safe correlation id; server `message` text and echoed values are never rendered.
- **D-B1-6 — Thin Server Component page:** `apps/web/src/app/settings/imports/page.tsx` renders the client `ImportsScreen`. The stale-response guard for row queries moves to B1b with the rows table.
- **D-B1-7 — No client permission pre-gate in B1a:** The server enforces `iam:shop_config` on upload and the client locks on its 403. The pre-gate from `GET /me` + `GET /roles` (as AppShell resolves it, never `user.permissions` from login) ships in B1b with the history list. The 401 guidance link first calls `logout()` (clearing the stored token, user and merchant) and then loads `/` in full, so the revoked session cannot be restored and signing in starts clean.

### Allowed paths (Slice B1a)

- `apps/web/src/app/settings/imports/`
- `apps/web/src/features/imports/`
- `apps/web/e2e/imports-support.ts`
- `apps/web/e2e/imports-upload.interactions.spec.ts`
- `apps/web/e2e/imports-session.interactions.spec.ts`
- `apps/web/playwright.interactions.config.ts`
- `apps/web/src/tests/import-state.test.ts`
- `apps/web/src/tests/import-upload-store.test.ts`
- `apps/web/package.json` (`test` script only)
- `docs/product-spec/work-items/FEAT-COM-04.md`
- `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`
- `docs/product-spec/docs/00-control/TRACEABILITY.md`

### Verify & RED (Slice B1a)

| AC | Test location | Observed evidence |
| --- | --- | --- |
| AC-COM-04-10c | `apps/web/src/tests/import-state.test.ts` | `9 pass, 0 fail` via `pnpm --filter @shipde/web exec tsx src/tests/import-state.test.ts`: status labels, safe error projection, only 400/409 settle, frozen command with frozen owner and v4 fallback, strict `ImportSummary` decoding (including non-RFC 3339 `created_at`/`updated_at` with a real calendar date, hours 00-23, minutes and seconds 00-59 (a leap second `:60` is rejected) and an in-range offset), 202/200/off-contract upload answers (including `meta: {}`), the request carries the command's own token, 403 status reported before a never-arriving body, summary markup without a button, FAILED note asks for a corrected file. RED: letting 404 settle fails 1 test; at `a84c2f41` the date-time, `meta.correlation_id` and FAILED-note checks fail 3 tests. |
| AC-COM-04-10c | `apps/web/src/tests/import-upload-store.test.ts` | `5 pass, 0 fail`: a retry after a different token or merchant signed in is discarded and never sent, no request without a session, the pending request and its answer live in the store, a late answer for a previous owner is dropped, the 403 lock stays for its owner and clears for the next. |
| AC-COM-04-10c | `apps/web/e2e/imports-upload.interactions.spec.ts`, `apps/web/e2e/imports-session.interactions.spec.ts` | `pnpm --filter @shipde/web test:interactions --workers=1`: 34 passed, 0 failed, 0 skipped (8 import tests). RED at `a84c2f41`: the off-contract 202 retry test (`created_at: "yesterday"`, `meta: {}`), the remount-while-pending test, the cross-merchant retry test, the 403-after-remount test, the 401 session-clearing test and the remount-keeps-error test fail (6 of 7). Round 2 repair: the read-time session-switch test (merchant B signs in while A's file is read) fails when the owner is captured after `file.arrayBuffer()` and passes once it is captured before the read. |

### Residual limitations (Slice B1a)

- Proven against stubbed HTTP through the Playwright interaction harness (`page.route` + real esbuild-bundled `ImportsScreen`); no live API/database journey runs in this slice.
- The interaction harness cannot hold a response body open, so the status-line 403 lock is proven at the client level by the unit test; the interaction test proves the lock with an unreadable body.
- The page is reachable by URL only until B1b adds the navigation entry together with the permission pre-gate.

## Slice B1b (web)

Slice B1b adds the import history and the template download to `SCR-IMPORT-01`, so an operator who opens the screen sees their earlier branch imports (or a clear first step) and can get the template before uploading. It consumes the merged A1a endpoints `GET /api/v1/imports` and `GET /api/v1/imports/templates/branches?format=csv`, plus `GET /api/v1/me` and `GET /api/v1/roles` for the permission pre-gate. It needs no API, contract or migration change and does not depend on the open A1b promotion PR.

Covers AC-COM-04-10a and AC-COM-04-10b. Slice B1c (pending) delivers AC-COM-04-10d (detail with manual refresh, hash and revisions) and AC-COM-04-10e (row results with the stale-response guard). Still out of scope: issues CSV export, promotion and supersede history (requires A1b), warehouse template, XLSX upload and the navigation menu entry.

### Decisions (Slice B1b)

Recorded on 2026-12-04 by Claude under the Operator's standing authorization; local to Slice B1b.

- **D-B1b-1 — Permission pre-gate resolved like the app shell:** The screen asks `GET /me` and `GET /roles` in parallel with the stored token and resolves the role's permission codes with `resolveRolePermissions` (never `user.permissions` from login). Without `iam:shop_config` the screen shows the existing dedicated forbidden state and locks the upload form; the server still enforces the permission on every route. A 401 from either request shows the session-expired guidance; a 403 shows the forbidden state; any other failure or an off-contract answer is an error with retry and correlation id, never a grant.
- **D-B1b-2 — One lock for the whole screen:** A 401 or 403 from the access check, the history list or the template download sets the same owner-bound screen lock that the upload uses (`upload-store.ts`), so the forbidden or session state is shown once and the upload form is locked too. A lock is applied only while the session that sent the request is still the signed-in one.
- **D-B1b-3 — History list is strict and newest first:** The list shows the latest 20 branch imports as the API orders them (newest first). Every item is decoded with the same strict `ImportSummary` decoder as the upload answer; an off-contract item, `success !== true` or a missing `meta.correlation_id` or `meta.total` makes the whole answer an error with retry. Only the file name, revision, status label, the four counts and the creation time are rendered. Only the latest load may update the list (a sequence guard), and the list reloads after an upload answer arrives and when the signed-in session changes.
- **D-B1b-4 — Empty state with next actions:** With no imports the screen says so and points to the two next actions on the same screen: download the template, then choose a CSV file.
- **D-B1b-5 — Authenticated template download:** The template is fetched with the bearer token (a plain link would carry no token) and saved as `branches-template.csv` from an object URL that is revoked afterwards. Success text appears only after the file has been handed to the browser; a failure shows safe client text and the correlation id, never server text, and no success text.

### Allowed paths (Slice B1b)

- `apps/web/src/features/imports/`
- `apps/web/e2e/imports-support.ts`
- `apps/web/e2e/imports-history.interactions.spec.ts`
- `apps/web/src/tests/import-history.test.ts`
- `docs/product-spec/work-items/FEAT-COM-04.md`
- `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv` (this Work Item's row only)
- `docs/product-spec/docs/00-control/TRACEABILITY.md` (this Work Item's row only)

### Verify & RED (Slice B1b)

| AC | Test location |
| --- | --- |
| AC-COM-04-10a | `apps/web/src/tests/import-history.test.ts` (access resolution, strict list decoding); `apps/web/e2e/imports-history.interactions.spec.ts` (list, empty, 500 with retry, 503, 403 from the pre-gate, 401) |
| AC-COM-04-10b | `apps/web/src/tests/import-history.test.ts` (download error projection); `apps/web/e2e/imports-history.interactions.spec.ts` (download saved as `branches-template.csv` with the bearer token; failure shows the correlation id and no success text) |

### Residual limitations (Slice B1b)

- Proven against stubbed HTTP through the Playwright interaction harness; no live API or database journey runs in this slice.
- The history shows the first 20 imports only; paging the history list is not in this slice.

## Slice B1c (web)

Slice B1c lets an operator open one branch import from the history on `SCR-IMPORT-01`, see its status, counts, file hash and revisions, refresh it by hand, and read its row results filtered and paged. It consumes the merged A1a endpoints `GET /api/v1/imports/{id}` and `GET /api/v1/imports/{id}/rows` and reuses the B1b history list, pre-gate, screen lock and interaction harness. It needs no API, contract or migration change and does not depend on the open A1b promotion PR.

Covers AC-COM-04-10d and AC-COM-04-10e. Still out of scope: issues CSV export, promotion and supersede history (requires A1b), warehouse template, XLSX upload, paging the history list and the navigation menu entry.

### Decisions (Slice B1c)

Recorded on 2026-12-04 by Claude under the Operator's standing authorization; local to Slice B1c.

- **D-B1c-1 — Detail opened from the history:** Each history row gets a "Xem chi tiết" button; one import is open at a time and a close button hides it. The selection is bound to the session token that opened it, so a different signed-in session never sees or reloads it.
- **D-B1c-2 — Manual refresh, no polling (continues D-B1-1):** A refresh button re-reads the detail and the current rows page. Only the latest detail load may update the view (a sequence guard). An UPLOADED or VALIDATING import says that validation is still running and asks the operator to refresh; a BLOCKED import says how many rows block applying and points to the "Lỗi chặn" filter; a STAGED import says applying arrives in a later release. No promote button is rendered.
- **D-B1c-3 — Strict detail decoding:** The import and every revision are decoded with the B1a `ImportSummary` decoder, and the file hash must be a non-empty string. `mapping` and `preview_rows` are only checked to be arrays and never read (D-B1-2). `success !== true`, a missing `meta.correlation_id` or any off-contract item makes the answer an error with retry. Rendered: file name, status label, revision, the four counts, the full file hash, creation and update time, and the revisions (newest first, current one marked).
- **D-B1c-4 — Row results with a stale-response guard:** Rows are read from `GET /imports/{id}/rows` with `limit=50`, a status filter (all, `ERROR`, `WARNING`, `VALID`) and previous/next paging over `meta.total`. Every request takes a sequence number and only the latest request may update the table, so a slow earlier answer arriving after a faster later one is dropped. Each row is decoded to its id, row number, status and issues (severity, field, code, message); `raw_data`, `normalized_data` and `scope_identifier` are never read into UI state. An off-contract row or `meta` makes the answer an error with retry.
- **D-B1c-5 — Issue text and errors:** An issue's validation message is the server's per-row validation result for the operator's own file, so it is rendered as plain escaped text, capped at 300 characters; error envelopes stay as before (code and correlation id only, never server text). A 401 or 403 from the detail or rows read locks the screen through the owner-bound lock (D-B1b-2); a 404 or any other failure shows safe client text with the correlation id and a retry.

### Allowed paths (Slice B1c)

- `apps/web/src/features/imports/`
- `apps/web/e2e/imports-detail-support.ts`
- `apps/web/e2e/imports-detail.interactions.spec.ts`
- `apps/web/src/tests/import-detail.test.ts`
- `docs/product-spec/work-items/FEAT-COM-04.md`
- `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv` (this Work Item's row only)
- `docs/product-spec/docs/00-control/TRACEABILITY.md` (this Work Item's row only)

### Verify & RED (Slice B1c)

| AC | Test location |
| --- | --- |
| AC-COM-04-10d | `apps/web/src/tests/import-detail.test.ts` (strict detail decoding, safe errors, status notes); `apps/web/e2e/imports-detail.interactions.spec.ts` (VALIDATING refreshed to BLOCKED, STAGED with hash and revisions, no promote button, 404 with retry, 403 lock) |
| AC-COM-04-10e | `apps/web/src/tests/import-detail.test.ts` (row decoding drops raw data, query building, stale-answer guard); `apps/web/e2e/imports-detail.interactions.spec.ts` (ERROR filter, paging, slow stale answer dropped, issues rendered, raw data absent) |

### Residual limitations (Slice B1c)

- Proven against stubbed HTTP through the Playwright interaction harness; no live API or database journey runs in this slice. The interaction specs are not part of the required CI jobs and were not run by the writer (no local Playwright); the unit tests run in CI.
- The detail shows the 20 latest revisions the API returns; there is no promotion or supersede action until A1b is merged.

## Slice B1d (web)

Slice B1d delivers explicit branch-CSV promotion on `SCR-IMPORT-01` against the merged A1b endpoint `POST /api/v1/imports/{id}/promote`, reusing the existing history/detail views, permission pre-gate, owner-bound screen lock (`upload-store.ts`), safe error projection (`api.ts`), and native confirmation `Sheet` primitive (`@/components/ui/sheet`). No warehouse template, XLSX upload, navigation menu change, backend/API/migration change, or issues CSV export is in this slice.

Covers `AC-COM-04-10f` (and updates `AC-COM-04-10d` STAGED note/action now that A1b is merged).

### Design Plan (5 lines, Slice B1d)

1. **Primary task:** An operator with `iam:shop_config` inspects an eligible latest `STAGED` branch import in `ImportDetail`, explicitly confirms all-or-nothing promotion in `Sheet`, and sees the truthful committed outcome, refreshed history/detail and superseded revision history (or actionable rejection/reconciliation).
2. **Layout:** Keeps the existing single-card `1px` hairline layout (`--border-subtle`, 8px rhythm): adds the primary `Áp dụng phiên bản này` CTA to the `ImportDetail` action bar only when eligible; opens `Sheet` (`variant="command"`) stating file name, revision, row counts, warnings and supersede impact; renders inline promoted/rejected/uncertain feedback directly inside `ImportDetail` above `Các phiên bản`.
3. **Reused tokens & primitives:** `apps/web/src/app/globals.css` (`.btn-primary`, `.btn-secondary`, `.badge-ok`, `.badge-warn`, `.badge-risk`, `.badge-info`, `--status-ok-*`, `--status-warn-*`, `--status-risk-*`, `--border-subtle`, `--border-focus`, `.tabular-nums`, `.font-mono`), `@/components/ui/sheet` (`Sheet`), `Notice` and `FOCUS_RING`.
4. **UI states:** Eligible latest `STAGED` (promote CTA enabled) vs ineligible/older `STAGED` (no promote CTA, clear reason), confirmation required validation, pending disabled lock (blocks double submit / Enter / close / refresh), committed `PROMOTED` banner + refreshed detail/rows/history + `SUPERSEDED` history with `promoted_at`, settled rejections (`403 SCOPE_UNAUTHORIZED` with row numbers without locking the screen, `400 IMPORT_ALREADY_PROMOTED` / `REVISION_NOT_LATEST` / `IMPORT_NOT_ELIGIBLE` / `IMPORT_BLOCKED` with auto-refresh, `404`), `409 CONFLICT` retry, uncertain 5xx / network / off-contract 2xx reconciliation via `GET /imports/{id}`, and `401` / `403 FORBIDDEN` owner-bound screen lock.
5. **Safety & privacy:** Strict `PromoteImportResponse` decoding (UUID match, `status === 'PROMOTED'`, non-negative integer counts, RFC 3339 `promoted_at`, `meta.correlation_id`), off-contract 2xx treated as uncertain (never fake success), server error text never rendered, `promoted_by_user_id` never stored in UI state, and session-owner check before sending and before applying answers.

### Decisions (Slice B1d)

Recorded on 2026-12-05 under the Operator's standing authorization; local to Slice B1d.

- **D-B1d-1 — Eligibility fenced to latest valid STAGED branch revision:** Promotion CTA renders only when `status === 'STAGED'`, `error_rows === 0`, `total_rows > 0`, and no revision in `detail.revisions` has a higher `revision` number (mirroring `import-promotion.ts`). An older `STAGED` revision shows a plain note that a newer revision exists and offers no promote CTA. `ImportResultSummary` (upload answer) still renders no promote button so operators inspect detail/rows first.
- **D-B1d-2 — Explicit confirmation `Sheet` with pending lock:** Uses the existing native `<dialog>` `Sheet` (`variant="command"`). Requires an explicit acknowledgement checkbox before sending `POST /api/v1/imports/{id}/promote`. While pending, submit, cancel, close, and detail refresh are disabled and form resubmit/Enter is blocked, so only one request is sent.
- **D-B1d-3 — Distinguish `403 SCOPE_UNAUTHORIZED` from `403 FORBIDDEN`:** `403` with `error.code === 'SCOPE_UNAUTHORIZED'` keeps `SCR-IMPORT-01` unlocked (the actor still holds `iam:shop_config`), closes the confirmation sheet, and displays safe client text with deduplicated positive integer row numbers parsed strictly from `rows[N].scope_identifier` plus the correlation id. Any other `403` (including `FORBIDDEN` or unreadable body) and `401` lock the screen via `lockForOwner`.
- **D-B1d-4 — Truthful promotion result, refresh and superseded history:** Only a strictly decoded `200 PromoteImportResponse` displays the committed banner (`promoted_rows_count`, `superseded_revisions_count`, `promoted_at`, `correlation_id`) and triggers refresh of detail, rows, and history list (`ImportHistory` `refreshKey`). `decodeImportDetail` strictly decodes optional `promoted_at` on the import and every revision (rejecting invalid RFC 3339 values while dropping `promoted_by_user_id`), and `Revisions` displays `PROMOTED`/`SUPERSEDED` badges, superseded count, and `promoted_at` timestamps directly from the detail DTO.
- **D-B1d-5 — Known conflicts and uncertain reconciliation:** `400 IMPORT_ALREADY_PROMOTED`, `REVISION_NOT_LATEST`, `IMPORT_NOT_ELIGIBLE`, and `IMPORT_BLOCKED` show safe rejection copy and refresh detail + history so the real server state is visible. `409 CONFLICT` keeps confirmation open for direct retry (`Thử lại áp dụng`). `5xx`, network failures, and off-contract `2xx` enter an explicit uncertain state (`Kiểm tra lại trạng thái` calls `GET /imports/{id}` to reconcile whether the server committed `PROMOTED` or remains `STAGED` before retrying).
  Retrying from the uncertain state is disabled until the detail request confirms the revision still qualifies for promotion. The Chromium 500 case failed when the retry button was enabled without that check and passes after the gate.

### Allowed paths (Slice B1d)

- `apps/web/src/features/imports/api.ts`
- `apps/web/src/features/imports/detail-api.ts`
- `apps/web/src/features/imports/promote-api.ts`
- `apps/web/src/features/imports/PromoteImportDialog.tsx`
- `apps/web/src/features/imports/ImportDetail.tsx`
- `apps/web/src/features/imports/ImportHistory.tsx`
- `apps/web/src/features/imports/ImportsScreen.tsx`
- `apps/web/src/features/imports/ImportResultSummary.tsx`
- `apps/web/src/tests/import-detail.test.ts`
- `apps/web/src/tests/import-promote.test.ts`
- `apps/web/e2e/imports-support.ts`
- `apps/web/e2e/imports-detail.interactions.spec.ts`
- `apps/web/e2e/imports-promote.interactions.spec.ts`
- `docs/product-spec/work-items/FEAT-COM-04.md`
- `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv` (this Work Item's row only)
- `docs/product-spec/docs/00-control/TRACEABILITY.md` (this Work Item's row only)

### Verify & RED (Slice B1d)

| AC | Test location | Observed evidence |
| --- | --- | --- |
| AC-COM-04-10f | `apps/web/src/tests/import-promote.test.ts`, `apps/web/src/tests/import-detail.test.ts` | `bun test ./src/tests/import-state.test.ts ./src/tests/import-upload-store.test.ts ./src/tests/import-history.test.ts ./src/tests/import-detail.test.ts ./src/tests/import-promote.test.ts`: `31 pass, 0 fail` across 5 files. Causal RED: mutating `classifyPromoteError` so 403 always returns `forbidden` failed `import-promote.test.ts:154` (`3 pass, 1 fail`, actual `'forbidden'` vs expected `'scope_unauthorized'`); restoring the branch returned `4 pass, 0 fail`. |
| AC-COM-04-10a..f | `apps/web/e2e/imports-promote.interactions.spec.ts` (+ `imports-detail`, `imports-history`, `imports-upload`, `imports-session`) | `bunx playwright test -c playwright.interactions.config.ts e2e/imports-upload.interactions.spec.ts e2e/imports-session.interactions.spec.ts e2e/imports-history.interactions.spec.ts e2e/imports-detail.interactions.spec.ts e2e/imports-promote.interactions.spec.ts --workers=1`: `32 passed (19.3s)`, 0 failed. Contract-shaped `promoteImport` 200 fixture verified via `contractErrors('promoteImport', 200, json) === []` against `docs/product-spec/contracts/openapi.yaml`. Causal RED: first Chromium run caught a WCAG 1.3.1 `definition-list` axe violation on `<dl>` in `ImportDetail.tsx`; moving the timestamps line into `<p>` outside `<dl>` brought `axe-core` to 0 violations on both the open confirmation dialog and the promoted screen. |
| UI Audit & Visual | `bun C:/ShipDeWorker/npm/ui-audit.mjs .`; production `next build` + `next start` `/settings/imports` | Layer 1 UI audit PASS (`scanned 8 changed web/ui file(s) against origin/main`, `Style and VND guard checked 677 findings, 0 violations`), `check-no-hardcode.mjs` PASS, `format:check` PASS, `bun run lint` PASS (0 errors), `bun run typecheck` PASS, `bun run build` PASS. Visually inspected 6 native production Next screenshots (`C:/Users/agy02/shipde-ops/shots/20261205-com04b1d`): confirmation (`1440x900`, `390x844`), pending (`1440x900`), promoted + superseded history (`1440x900`, `390x844`), and `403 SCOPE_UNAUTHORIZED` rejection (`1440x900`) — all 6 have `overflowX=0`, `unlabeledButtonsInMain=0`, and zero console/page errors. |

### Residual limitations (Slice B1d)

- Proven against stubbed HTTP responses validated against `openapi.yaml` through the Playwright interaction harness and compiled production `next start`; no live API/PostgreSQL journey runs in this UI slice.
- Host ACL on `C:\Users\gumac\AI\shipde-ops\shots` denies write access to lane `agy02` (`Access is denied`), so PNG visual evidence is stored outside the PR under `C:\Users\agy02\shipde-ops\shots\20261205-com04b1d\`.
- Warehouse CSV templates and XLSX upload remain deferred to subsequent slices. Slice B1e delivers issue CSV export. Slice B1f delivers history pagination. Slice B1g exposes the route in Settings navigation.

## Slice B1e — CSV lỗi và cảnh báo

1. Place the export next to the validation counts and row results for the selected revision.
2. Offer it when the revision has blocking errors or warnings.
3. Show the pending, browser handoff and retry states using existing Vietnamese controls.
4. Bind every request to the active session and selected revision.
5. Keep the action in the detail column at 390 px and use the existing row-table overflow.

Allowed paths include `ImportDetail.tsx`, `ImportIssuesDownload.tsx`, `detail-api.ts` under `apps/web/src/features/imports/`, the import detail interaction spec, this Work Item, and its exact register and traceability rows.

AC-COM-04-10g was RED when the export button was missing. The serial Chromium detail and promotion suites passed all 16 cases, including a JSON-shaped 200 followed by an actual browser CSV download with the session and a revision-specific filename. UI audit and pre-build web TypeScript passed. Native production screenshots in `shipde-ops/shots/20261205-com04b1e` were visually inspected at 1440 and 390 px. Both had zero page overflow, browser errors and detail-panel axe violations.

## Slice B1f — History pagination

1. Place previous and next controls below the existing history table.
2. Use the server total and 20-row pages, with existing newest-first ordering.
3. Bind one visible result to the active owner and requested page.
4. Announce the current page and preserve accessible loading, empty, error and retry states.
5. Let the table scroll within the card at 390 px. Keep navigation buttons within the page width.

Allowed paths include `ImportHistory.tsx` and `history-api.ts` in the import feature, existing history unit and Chromium specs, this Work Item, and its exact register and traceability rows.

AC-COM-04-10h was RED when the next-page button was missing. All 17 serial Chromium history and detail cases passed. The five unit tests cover strict history response parsing and authenticated requests at both offsets. UI audit and clean pre-build web TypeScript passed.

Native production screenshots were inspected at 1440 and 390 px in "shipde-ops/shots/20261205-com04b1f". Both had zero document overflow, page errors, and axe violations. The 390 px table keeps the file, status, and detail control visible. The detail view includes the counts, revision, and timestamp.

## Slice B1g — Settings navigation

1. Use the current screen title for the Settings link.
2. Filter it with the same `iam:shop_config` permission used by the import routes.
3. Reuse the sidebar, mobile sheet, command search and breadcrumb.
4. Mark the link as current on `/settings/imports` and close the mobile sheet on selection.
5. Use the existing navigation loading and recovery states.

Allowed paths cover the shell navigation definition, its existing unit and browser specs, and this Work Item's register and traceability rows. The route adds no new API or permissions.

The shell assertion failed before the link was present. All eight serial browser checks passed against the compiled app. UI audit, targeted oxlint/format and pre-build web TypeScript passed. The 1440 and 390 px screenshots in `shipde-ops/shots/20261205-com04b1g` were visually inspected. Both navigation surfaces passed axe with zero page overflow.

## Slice A2a — Warehouse CSV staging

The warehouse CSV reuses the private upload, scanner verdict, checksum replay and per-tenant revision history. Warehouse rows require code, name, pickup contact, phone, street address, district and city. Validation rejects an inactive default warehouse and reports issues through the existing revision endpoints. Call `GET /imports?template_type=warehouses` for warehouse history. Existing callers without a filter retain branch history.

The warehouse staging test first failed with `INVALID_TEMPLATE_TYPE`. After implementation, all 38 import unit cases and all 7 upload HTTP cases passed against native PostgreSQL and the private object-store fixture. API typecheck, scoped lint and the generated OpenAPI contract check passed.

## Slice A2b — Warehouse CSV promotion

The promotion endpoint reads current warehouse grants under the actor lock and uses the same tenant warehouse lock as warehouse CRUD. An empty warehouse grant list denies all rows, including for an Owner. A wildcard, the existing warehouse ID or the warehouse code grants access. Replacing the default also requires scope on the displaced warehouse. The transaction resolves the canonical pickup address while preserving unrelated settings. Warehouse audit entries record the source import, revision, row number, status and default flag. The same transaction supersedes older promoted warehouse revisions.

The warehouse promotion case was RED with HTTP 400 where scope denial required 403. The final pass covered denial for a foreign tenant, missing warehouse grants and a missing grant on the old default, plus successful replacement, warehouse audit and superseding the previous revision. All 9 upload and promotion HTTP cases and 38 import unit cases passed. API typecheck, scoped lint and the OpenAPI contract check passed.

## Slice B2a — Warehouse CSV in SCR-IMPORT-01

1. Put the data type selector before template download and upload.
2. Use the same controls, revision list, row results and issue export for both data types.
3. Show the selected type in the headings and upload result so operators can identify the data they are staging.
4. Keep the selection and requests bound to the active shop session. Prevent type changes while a file is being read, an upload is pending or a revision is open.
5. Keep the selector, CSV actions and revision actions legible at 390 px.

Allowed paths are `apps/web/src/features/imports/`, `apps/web/e2e/imports-history.interactions.spec.ts`, this Work Item and its register and traceability rows.

AC-COM-04-12a was RED with no data type selector. All 35 import interactions passed serially after implementation. Web TypeScript, scoped lint, UI audit and 31 import unit tests passed. The UI uses synthetic HTTP fixtures. Applying staged warehouse rows is Slice B2b. XLSX remains open.

Production captures in `shipde-ops/shots/20261206-com04b2` show the warehouse selector, upload and history, and the selected revision at 1440 and 390 px. The screen title now uses the app shell's existing banner landmark. Both viewports passed with zero axe violations in the import screen, zero page overflow and zero browser errors.

## Slice B2b — Apply a warehouse CSV revision

1. Put the apply action beside the refresh and close controls for the newest eligible revision.
2. Reuse the confirmation dialog with warehouse copy that explains scope on the affected rows and any replaced default.
3. Keep the existing pending guard, authoritative refresh and uncertain-outcome reconciliation.
4. Show denied row numbers and lookup codes without displaying server error text.
5. Keep the confirmation controls and committed result legible at 390 px.

Allowed paths are `apps/web/src/features/imports/`, the imports history and promotion interaction specs, `apps/web/src/tests/import-promote.test.ts`, this Work Item, and its register and traceability rows.

AC-COM-04-12b was RED when the warehouse revision lacked the apply action. Serial Chromium passed the 21 affected history and promotion cases, and the other 15 import interaction cases passed. Web TypeScript, scoped lint, UI audit, 31 import unit tests and native production compilation passed. Four inspected captures at 1440 and 390 px in `shipde-ops/shots/20261206-com04b2b` show the warehouse confirmation and committed result. Both viewports had zero axe findings in the confirmation and result, page overflow or browser errors. Browser HTTP responses are synthetic.
