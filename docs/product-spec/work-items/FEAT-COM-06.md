# FEAT-COM-06 — Attachments

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-06` |
| Feature ID | `FEAT-COM-06` |
| Status | `IN_PROGRESS` |
| Delivery order | 25 |
| Dependencies | `TASK-FOUND-04`, `FEAT-AUTH-01`, `FEAT-AUTH-06`, `FEAT-RBAC-01`, `FEAT-RBAC-02`, `FEAT-ORG-01` |
| Assigned author | B7: `CODEX` (recovered under operator assignment). B1c: `CODEX` (operator assignment, 2026-12-06). A2d: CODEX (2026-12-06). A3b2: `GEMINI` (2026-12-06, sole writer `agy02`). A2c5: `CODEX` (2026-12-06). A2b1: `CODEX` (2026-12-06). A2c4: `CODEX` (2026-12-06). A2c2: `GEMINI` (2026-12-06, sole writer `agy02`). A2c1: `GEMINI` (2026-12-06, sole writer `agy02`). B1b: `GEMINI` (2026-12-06, sole writer `agy02`). B2b: `GEMINI` (2026-12-06, sole writer `agy02`). B2a: `GEMINI` (2026-12-05, sole writer `agy02`). A4b2: `ANTIGRAVITY` (operator assignment, 2026-12-05, sole write handover from `CODEX`). A4b1: `CODEX` (operator assignment, 2026-12-05). `CODEX` (Slice A1). Slice A3: `CLAUDE` (2026-12-01, under the Operator's standing delivery authorization). Slice B1: `CLAUDE` (2026-12-03, under the Operator's standing authorization). Slice A2a: `CLAUDE` (2026-12-04, under the Operator's standing delivery authorization). Slice A4a: `CLAUDE` (2026-12-03, under the Operator's standing authorization). |
| Difficulty | L3 |
| Reuse Decision | IN_REPO |
| Risk | HIGH |
| Risk domains | `tenant isolation`, `rbac`, `FEAT-RBAC-02 scopes`, `s3 private storage`, `tamper-proof sha256`, `access audit`, `retention lifecycle`, `malware/mime validation` |
| Allowed paths | `docs/product-spec/work-items/FEAT-COM-06.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, `packages/config/src/*`, `packages/contracts/src/*`, `packages/testkit/src/*`, `prisma/schema.prisma`, `prisma/migrations/20261202000000_feat_com_06_return_upload/*`, `prisma/migrations/20261029010000_feat_com_06_attachments/*` and `prisma/migrations/20261030120000_feat_com_06_orphan_cleanup/*` (remove old migrations), `docs/product-spec/contracts/openapi.yaml`, `apps/api/package.json`, `apps/api/src/attachments/*`, `apps/api/src/app.module.ts`, `apps/api/src/storage/storage.service.ts`, `apps/api/src/main.ts` (raises the JSON body limit so a base64 file up to `MAX_ATTACHMENT_SIZE_BYTES` reaches the upload size check) Slice B1: `apps/web/src/features/return-evidence/**`; `apps/web/src/app/page.tsx` (mounting on the returns view only); `apps/web/e2e/return-evidence*.ts`; `apps/web/playwright.interactions.config.ts` (test match only); `docs/product-spec/docs/00-control/TRACEABILITY.md` (this feature's row). Slice A4a adds `apps/api/test-manifest/1720-attachment-retention.txt`. A4b1 adds `apps/api/src/body-parsers.ts` (delete reader registration) and `apps/api/test-manifest/1721-attachment-delete.txt`. A4b2 adds `apps/api/test-manifest/1722-attachment-bulk-delete.txt`. Slice B2a adds `apps/web/src/features/return-evidence/{evidence-read-api.ts,useReturnEvidenceRead.ts,ReturnEvidenceListPanel.tsx}`, `apps/web/src/tests/return-evidence-read.test.ts`, `apps/web/e2e/return-evidence-read.interactions.spec.ts`, and updates `apps/web/e2e/return-evidence-fixtures.ts`, `apps/web/src/app/page.tsx`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, and this file. Slice B2b adds `apps/web/src/features/return-evidence/{evidence-delete-api.ts,EvidenceDeleteDialog.tsx}`, `apps/web/src/tests/return-evidence-delete.test.ts`, `apps/web/e2e/return-evidence-delete.interactions.spec.ts`, and updates `apps/web/src/features/return-evidence/{useReturnEvidenceRead.ts,ReturnEvidenceListPanel.tsx}`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, and this file. Slice B1b adds `apps/web/src/tests/return-evidence-upload.test.ts` and updates `apps/web/src/features/return-evidence/{evidence-command.ts,evidence-api.ts,ReturnEvidencePanel.tsx}`, `apps/web/e2e/{return-evidence-fixtures.ts,return-evidence.interactions.spec.ts}`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, and this file. Slice A2c4 adds the scoped STATEMENT image upload helper and unit test, and extends attachment upload fixtures and `apps/api/test-manifest/142-attachment-claim-upload.txt`. Slice A2c1 adds `apps/api/src/attachments/{claim-scope.ts,claim-upload.unit.spec.ts,claim-upload.http.unit.spec.ts,claim-upload.supertest.spec.ts}`, `apps/api/test-manifest/142-attachment-claim-upload.txt`, and updates `apps/api/src/attachments/{attachments.dto.ts,attachments.service.ts}`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, and this file. Slice A2c2 adds `apps/api/src/attachments/{claim-attachments.controller.ts,claim-read.unit.spec.ts,claim-read.http.unit.spec.ts,claim-read.supertest.spec.ts}`, `apps/api/test-manifest/143-attachment-claim-read.txt`, and updates `apps/api/src/attachments/{claim-scope.ts,read-query.ts,upload-result.ts,attachment-read.service.ts,attachments.controller.ts,attachments.module.ts}`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, and this file. Slice B3a adds the claim attachment file section and focused changes to the shared evidence read client and claim screen in `apps/web/src/features/{claim-evidence,claim-submit,return-evidence}/`, plus the existing `apps/web/e2e/claim-submit.interactions.spec.ts`. Slice B4a adds `apps/web/src/app/reconciliation/statements/[id]/page.tsx`, `apps/web/src/features/statement-evidence/StatementEvidencePage.tsx` and `apps/web/e2e/statement-evidence.interactions.spec.ts`, and extends the existing shared evidence read client and this feature’s register and trace rows. Slice B5 adds `apps/web/src/app/settings/attachments/page.tsx` and updates `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/app-shell.test.tsx`, `apps/web/src/features/return-evidence/ReturnEvidencePanel.tsx`, `apps/web/e2e/return-evidence-read.interactions.spec.ts`, this Work Item, and its register and TRACEABILITY rows. Slice B4b edits `apps/web/src/features/statement-evidence/StatementEvidencePage.tsx`, adds `apps/web/src/features/return-evidence/ScopedEvidenceUpload.tsx`, reuses it from `apps/web/src/features/claim-evidence/ClaimAttachmentUpload.tsx`, and extends `apps/web/src/features/return-evidence/{evidence-api,evidence-command}.ts`, `apps/web/e2e/statement-evidence.interactions.spec.ts`, and the existing register and trace rows. Slice B6 also updates `apps/web/src/features/finding-cases/FindingCasePanel.tsx` and `apps/web/e2e/finding-case.interactions.spec.ts`. Slice A2b2 adds `bun.lock`, `apps/api/test-manifest/142-attachment-claim-upload.txt`, the exact package dependency inventory in `docs/product-spec/docs/10-ai-collaboration/repo-integration/GROUP-7-PRODUCT-TOOLCHAIN.md` and the statement XLSX inspector and fixture in `apps/api/src/attachments/`. Slice A2d adds `apps/api/test-manifest/141-attachment-formats.txt`. A4b3 adds `apps/api/test-manifest/1723-attachment-quarantine.txt`. B4c updates the shared scoped uploader, list and command, `apps/web/src/tests/return-evidence-upload.test.ts` and the statement evidence interaction test; adds `apps/web/e2e/statement-evidence-xlsx.fixture.ts`. |
| Reviewer | A3: Cross-family exact-head review: Claude reviewed A1 and Codex reviews A3. B1: Claude — independent exact-head review |
| Branch | `feat/feat-com-06-b7-quarantine-ready` |
| Starting head | B7 replay: `04ce902c8cf4172898a270c7c4c0aaa4538069d6`. A2d: 3aeec0539. A2b2: `d8ed9317c36aaccdf143dc950838508598c45e79` (merged scoped discrepancy reads #1157). A3b2: `9dc7eddd2b09dba4784fee9a008fe59394af3a62` (stacked on A2c5 / #1149 + merged A3b1 #1150). A2c2: `3d44e579cd58c831ab64ee41b0d32b4990922b38` (merged A2c1 #1102). A2c1: `f680e0011cd81dff8b1564bedb87a58039857f6a` (includes merged RETURN attachment API and SCR-RET-01 uploader UI). B1b: `14b6ac628aaa2f14c81115484eb314f516051b6c` (stacked on pending B2b exact handoff). B2b: `ed261f897e74171d1934a29e1cf0303dae108875` (stacked on rebased B2a with merged API PRs #1071 and #1075). B2a: `493a3b25b5e657cf82bb94e893ea4b570bf81a43`. A4b2: `f514e950c6a4530af7cb63ed83f25215f56cb8b4` (stacked on A4b1 / PR #1071). A4b1: `3b8be6dff9914cccbc16e957fa4dd73b03fc3e7f` (merged A4a). A4a: `8d8962ce07f1ac992689db0bf06d276d443af350`. A3: `80c3feec515e291e0d7baeba4cf0384f42c921da`. A1 started at `09b679eb9f026edb574bc4e4af13452394248c93`. B1: `09b679eb9f026edb574bc4e4af13452394248c93` |
| Integration base | A3: A3 branches from `origin/main` at `80c3feec515e291e0d7baeba4cf0384f42c921da`, which contains A1 (PR #708). B1: `origin/main` started at `cfe58917bff7e5a5b0f6819499be2a83ca16c8c0` and advanced to `5d10b8ca67b0a2153b00489ed8e1a3741138ee75` during verification. Branch merge base is `86c881cdeb7a1e7ff6728d11620693253b5497e2`. |

## Slice A (API)

| PR | Scope | Acceptance IDs |
| --- | --- | --- |
| A1, merged in PR #708 | Upload one PNG to a return identified by UUID or tracking code. Validate content, resolve the merchant and both location scopes, store private bytes, then commit the attachment, retention deadline and masked audit together. | AC-COM-06-01 through 06, upload case of 24, 25, BR-IDEM-02 replay and conflict |
| A2a, on `feat/feat-com-06-a2` from `origin/main` `da0a90b4a8e0f47f98c8cf5b7813f2903c469321` | Return evidence upload also accepts JPEG and WebP, with a signature gate per format. PDF stays refused as an unsupported type. | JPEG and WebP cases of AC-COM-06-01, 02, 04, 05 and 06; PDF refusal case of 04 |
| A2b1 | UTF-8 CSV evidence for statements, using live A2c4 scope and the existing CSV parser. | AC-COM-06-34 |
| A2b2 | XLSX statement evidence with bounded archive inspection. | AC-COM-06-42 and supported XLSX cases of 01 through 06, 24 and 25 |
| A2c1, merged in PR #1102 | Claim image attachment upload (`entity_type: CLAIM`, PNG/JPEG/WebP, `claim:verify_submit`, tenant-only claim resolution, CLM-02..04 warehouse/branch write scope, preserved `RETURN` idempotency and non-widened `RETURN` read/download/delete). | Claim upload cases of 01 through 06, 23 through 25, BR-IDEM-02, and `AC-COM-06-30` |
| A2c2 | Parent-scoped explicit CLAIM attachment list, metadata and audited binary download (`GET /api/v1/claims/:claim_id/attachments`, `/:id`, `/:id/download`) with live tenant-pinned `claim:verify_submit`, current claim/shipment and stored row location scopes (`search:tenant_wide` never bypasses), SQL-filtered pagination, shared verified storage owner/clearance/SHA-256/audit release path, and preserved `RETURN` routes and CLM-02 checklist. | Claim read cases of 07 through 14, 22 through 25, and `AC-COM-06-31` |
| A2c3 | Confirmed single claim attachment delete, with live authorization, row fencing and storage recovery. | Claim deletion cases of 15 through 18, 22, 24, 25 and AC-COM-06-32 |
| A2c4 | Scope STATEMENT image uploads to the canonical CarrierStatement, live reconciliation permission and carrier-account and location grants. | AC-COM-06-33 |
| A2c5 | Upload discrepancy images within the finding and shipment write scopes. | AC-COM-06-35 |
| A3b1 | List, inspect and download scoped evidence for a canonical carrier statement. | AC-COM-06-36 |
| A3b2 | List, inspect and download scoped discrepancy finding evidence under `/api/v1/findings/{finding_id}/attachments*`. | AC-COM-06-39 |
| A2c remaining | Shop entity uploads. | Remaining entity cases of 01 through 06, 24 and 25 |
| A2d | PDF return evidence behind a real PDF parser (see "Slice A2d requirements"). | PDF cases of 01, 02, 04, 05 and 06 |
| A3, in progress on this checkout | List, metadata and download of return evidence with scope filtering, clearance and access audit. | 07 through 14, read cases of 22 through 25 |
| A4a | Scheduled retention purge of expired attachments and reconciliation of abandoned or rolled-back upload intents. No route. | 19, purge and reconciliation cases of 22, 24 and 25 |
| A4b1 | Confirmed single delete of return evidence. | 15 through 18, single-delete cases of 22 through 25 |
| A4b2 | Confirmed bulk delete of return evidence. | 20, 21 and bulk-delete cases of 18, 22, 24, 25 |
| A4b3 | Confirmed quarantine of private RETURN evidence. | AC-COM-06-46 |
| B7 | Confirm and inspect quarantined RETURN evidence on /settings/attachments and SCR-RET-01. | AC-COM-06-47 |

Controller decision of 2026-12-02 under operator authority (BR-IDEM-02). The optional `Idempotency-Key` header is unique per merchant. Reserve the key and request hash in the upload cleanup intent before writing to S3. On completion, commit the stored result with the attachment and audit. A matching replay returns that result after scope checks. A different request gets 409 `IDEMPOTENCY_CONFLICT` without writes. An unkeyed upload keeps its independent object and receipt. The existing JSON contract has no body key.

A storage failure keeps the durable cleanup intent. A concurrent retry can return retryable 503 `UPLOAD_PENDING` while the original upload is incomplete. A key whose upload failed replays its original error with `retryable: false` and a `next_action` to upload again with a new `Idempotency-Key`. An ambiguous commit reply never deletes the object of a committed attachment, with or without a key. Recovery of abandoned intents belongs to A4.

Other entities and formats fail input validation. A4a runs purge as a job. A4b1 exposes the single-delete route.

### Slice A3 decisions

Authored by Claude on 2026-12-02 under the Operator's standing delivery authorization.

- Reads use the upload permission rule: `shipment:receive_return` or `iam:shop_config`, checked against the live user. Each row must be in scope for every linked location. A row with neither location needs the same tenant-wide reach as an unlinked upload. `return-scope.ts` holds this rule twice: as a Prisma filter for the list and as a row check. A unit case checks that both agree for every combination of scope, permission and location. An empty scope list matches no linked row (AC-09).
- A3 reads only `RETURN` rows with status `ACTIVE`. When A2 adds entity types, each type needs its own read permission. Until then the list hides those rows and a read returns 404. `entity_type` accepts only `RETURN`.
- A1 stores the return reference as submitted, so it can be a UUID or a tracking code. A list filter on either form resolves the tenant's return and matches both.
- Download is a private read through the API. A presigned URL would need `@aws-sdk/s3-request-presigner`, which is not an approved dependency, and it would release bytes before the server can verify them. The API reads at most the stored `file_size` bytes, checks the stored SHA-256 and writes `ATTACHMENT_ACCESSED` before sending. A missing, oversized or altered object returns 500 `ATTACHMENT_INTEGRITY_FAILED`. A storage error returns retryable 503 `STORAGE_UNAVAILABLE`. Neither case writes an access audit. The response carries `Content-Disposition: attachment`, `nosniff`, `no-store` and a sandbox CSP.
- Clearance: only `scan_status` `HEURISTIC_PASSED` (the A1 gate) or `CLEAN` can be downloaded. Any other or missing value returns 409 `ATTACHMENT_NOT_CLEARED`. Trusted antivirus clearance and quarantine remain A4.
- Metadata reuses the upload response shape, so a read and an upload return the same fields. The bucket and S3 credentials are never returned.
- Errors on every attachment route use `AttachmentsExceptionFilter`, which adds `meta.correlation_id` (matching the response header) to the canonical envelope. The shared `CanonicalExceptionFilter` that A1 used returns only `error`. The isolated gate caught this on the AC-23 400 responses. A DB-free probe of the real controller and filter, with guards stubbed, showed all three 400s without `meta` before the change and with it after.
- Review repair (Codex FAIL on `9fefb4bf`):
  - Download no longer trusts the row's bucket or key. The key must sit under the A1 prefix `merchants/<session merchant>/attachments/<row id>/` and the bucket must be the configured `S3_BUCKET`. Any other row returns 404 `ATTACHMENT_NOT_FOUND` without a storage read or an access audit. `StorageService.readPrivateObject` reads only the configured bucket.
  - `AttachmentsExceptionFilter` catches every exception. A non-HTTP failure becomes 500 `INTERNAL_ERROR` with `meta.correlation_id` and no internal message. The upload route reuses the FEAT-COM-04 bounded JSON reader (`registerJsonUploadParser`), so a malformed body returns the canonical 400 with `meta.correlation_id` before Nest's parser runs.
  - `sanitizeFileName` turns every Unicode whitespace run into one plain space and every other non-ASCII or control character into `_`. Download sends `filename` (ASCII) plus RFC 5987 `filename*`, and builds and validates that header before writing `ATTACHMENT_ACCESSED`.
  - Uploads store a UUID return reference in lowercase. The list filter compares UUID references case-insensitively, so rows A1 stored with an uppercase UUID still match (AC-07). Tracking codes still compare exactly.
- Review repair round 1 (Codex FAIL on `dceb75c9`):
  - List, metadata and download authorize and read in one RepeatableRead transaction without `FOR UPDATE` locks: the user's scopes, the permissions (`getActorPermissions` with the transaction client), the return lookup, the count and the page. A concurrent role or scope change can no longer pair a permission from one state with scopes from another. The storage read and the access audit stay outside the snapshot.
  - `AttachmentsExceptionFilter` passes an error through only when `code` and `message` are strings, `retryable` is a boolean and `next_action` is absent or a string. It rebuilds the envelope from those fields and string-typed `fields` entries only. Any other HTTP error gets a generic message by status, never `exception.message`; a non-canonical 5xx becomes retryable 503 `SERVICE_UNAVAILABLE`. Every 5xx writes one `formatStructuredLog` line with the error class name only. The correlation id is logged only when it is a UUID, otherwise as `withheld:<random UUID>`; the response `meta.correlation_id` is unchanged.
  - An attachment id with surrounding whitespace returns 400 `VALIDATION_ERROR` (AC-23) instead of reaching the `uuid` column; the id is matched in lowercase.
  - OpenAPI declares 500 and 503 on list and metadata, and 500 on upload.
- Pagination uses `page` (default 1) and `page_size` (default 20, at most 100), newest first. `meta` carries `total`, `page`, `page_size` and `correlation_id`. The web management interface is tracked in Slice B on the existing UI branch.

### Slice A2a decisions

Authored by Claude on 2026-12-04 under the Operator's standing delivery authorization; the Operator may override. The entity stays `RETURN` and every A1 rule (scope, idempotency, storage, rollback, audit) is unchanged.

- **A2a.1 Formats.** `mime_type` accepts `image/png`, `image/jpeg` and `image/webp` (BR-COM06-03), compared after trimming and lower-casing. The stored `mime_type` and the object `Content-Type` are that canonical value; A1 stored the untrimmed value. Any other type, `application/pdf` included, stays 400 `INVALID_FILE_TYPE` with field code `INVALID_MIME_TYPE`; PDF moves to A2d (decision of 2026-12-04 after the A2a review found the heuristic PDF gate bypassable).
- **A2a.2 Name matches type.** A file name with an extension must use one that belongs to the declared type (`.png`; `.jpg` or `.jpeg`; `.webp`), otherwise 400 `INVALID_FILE_TYPE` with field code `EXTENSION_MISMATCH`. A name without an extension is still accepted, as in A1. The blocked-extension list is checked first.
- **A2a.3 Content gate per format.** The bytes must start with the declared format's signature: PNG as in A1; JPEG `FF D8 FF`; WebP a `RIFF` header whose size field equals the remaining length, the `WEBP` tag and a `VP8 `, `VP8L` or `VP8X` first chunk. The A1 embedded-script and PE scan runs on every format. A mismatch is 400 `INVALID_FILE_TYPE`.
- **A2a.4 PDF deferred.** The heuristic PDF gate drafted for A2a was cut before merge: review found a quadratic scan and active-content bypasses. A2a ships no PDF code; see "Slice A2d requirements".
- **A2a.5 Callers.** FEAT-RET-04 direct evidence keeps its own PNG-only check before the shared validator, so it is unchanged. The SCR-RET-01 form (B1) still sends PNG only; widening it is a later web slice.
- **A2a.6 No schema change.** `attachments.mime_type` is `VARCHAR(128)` without a CHECK, so no migration is needed. OpenAPI lists the three types on `UploadAttachmentRequest.mime_type`.

Deferred from A2: spreadsheets and archive inspection (A2b), other entity types (A2c), PDF (A2d), and web support for the new formats.

A2a key files: `apps/api/src/attachments/evidence-formats.ts` (format table, extension and content gate), `apps/api/src/attachments/attachments.dto.ts` (validator wiring) and `attachments.service.ts` (canonical media type). Evidence: `evidence-formats.unit.spec.ts` (01, 02, 04 including the PDF refusal, 05, 06), listed in `apps/api/test-manifest/141-attachment-formats.txt`. RED on `da0a90b4`: the JPEG and WebP cases failed with the PNG-only validator.

### Slice A2c1 decisions (CLAIM image attachment upload)

Authored on 2026-12-06 from base `f680e0011cd81dff8b1564bedb87a58039857f6a`. Adds `entity_type: CLAIM` to `POST /api/v1/attachments/upload` only while preserving every `RETURN` upload, idempotency, read, download and delete behavior unchanged.

- **A2c1.1 Entity contract & formats.** `UploadAttachmentRequest.entity_type` accepts `RETURN` and `CLAIM` (trimmed and upper-cased; stored canonically). `CLAIM` accepts only a valid UUID `entity_id` (stored lowercase via `canonicalEntityId`; non-UUID returns 400 `VALIDATION_ERROR`). Media types remain PNG (`image/png`), JPEG (`image/jpeg`), and WebP (`image/webp`) behind the existing A2a extension/signature/malware content gates; PDF, spreadsheets, and `STATEMENT`/`DISCREPANCY`/`SHOP` stay rejected.
- **A2c1.2 Permission & live actor snapshot.** `resolveClaimUploadScope` (`apps/api/src/attachments/claim-scope.ts`) runs inside one `RepeatableRead` transaction: verifies active live session (`assertLiveSession` -> 401 `SESSION_INVALID`), active non-platform-admin shop user, and live `claim:verify_submit` (`RbacService.getActorPermissions(..., { tenantPinned: true })` -> 403 `FORBIDDEN`) before any claim lookup, idempotency check, or storage write. Roles with only `shipment:receive_return` or `iam:shop_config` are refused.
- **A2c1.3 Tenant-only resolution & CLM-02..04 write scope.** The claim query pins both `claim.merchant_id` and `claim.shipment.merchant_id` to the session merchant (missing and foreign-tenant claims both return 400 `VALIDATION_ERROR`, zero cross-tenant oracle). Reuses `orderScopes`, `orderOrigin`, and `writable` (`claim-tracking-scope.ts`) on both `claim.shipment` and any `branch_id`/`warehouse_id` named on `claim` itself (`search:tenant_wide` never grants a write; empty scopes, unresolved references, or unscoped claims for non-wildcard users return 403 `SCOPE_FORBIDDEN`). The stored `attachments.warehouse_id` and `attachments.branch_id` record explicit canonical claim scope (claim's resolved location when set, else shipment's; optional client-supplied `warehouse_id`/`branch_id` must exist in tenant, lie in actor write scope, and not conflict with derived claim ownership).
- **A2c1.4 Idempotency & RETURN preservation.** `requestIdentity` hashes the full sorted JSON request body (including `entity_type`) unchanged for backward compatibility with committed `RETURN` keys, and `authorizeReplay` additionally verifies `replayed.entity_type === entityType` plus unchanged `warehouse_id`/`branch_id`. When the same actor reuses an `Idempotency-Key` across `RETURN` and `CLAIM` even with overlapping `entity_id`, the second request returns 409 `IDEMPOTENCY_CONFLICT` with zero writes while preserving the first entity's replay receipt.
- **A2c1.5 Non-widening & CLM-02 checklist trace.** `AttachmentReadService` (`GET /attachments`, `/:id`, `/:id/download`) and `AttachmentDeleteService` (`DELETE /attachments/:id`, `POST /attachments/bulk-delete`, `claimConfirmed`) remain strictly filtered to `entity_type: 'RETURN'`, so uploaded `CLAIM` attachments are never exposed or mutated by return endpoints. Tracing `ClaimEvidenceService` (`apps/api/src/claim-evidence/claim-evidence.service.ts`) confirms it intentionally reads `entity_type: 'RETURN'` via the claim's shipment's `returnRecord`; therefore `CLAIM` uploads leave existing CLM-02 checklist behavior untouched. Claim attachment read/download/delete APIs and UI wait for subsequent slices.

### Slice A2c2 decisions (scoped CLAIM attachment list, metadata and binary download)

Authored on 2026-12-06 from merged A2c1 base `3d44e579cd58c831ab64ee41b0d32b4990922b38`. Adds opt-in parent-scoped CLAIM attachment read routes while keeping legacy `GET /api/v1/attachments*` RETURN routes, deletes, UI, gates/allowlists, and CLM-02 `GET /api/v1/claims/:id/evidence` untouched.

- **A2c2.1 Parent-scoped explicit routes.** `ClaimAttachmentsController` (`apps/api/src/attachments/claim-attachments.controller.ts`) exposes `GET /api/v1/claims/:claim_id/attachments`, `GET /api/v1/claims/:claim_id/attachments/:id`, and `GET /api/v1/claims/:claim_id/attachments/:id/download` behind `RbacSeedGuard`, `SessionGuard`, `PermissionsGuard`, and `AttachmentsExceptionFilter`. Every JSON response sets `Cache-Control: private, no-store` without ETag; list accepts only `page` (1..1_000_000, default 1) and `page_size` (1..100, default 20) and rejects unknown query overrides with 400 `VALIDATION_ERROR`.
- **A2c2.2 Live session, capability & parent/row scope.** `authorizeClaimReadActor`, `authorizeClaimParent`, `claimAttachmentRowInScope`, and `claimAttachmentRowScopeWhere` (`apps/api/src/attachments/claim-scope.ts`) run inside one `RepeatableRead` snapshot per request: verify live merchant session (`assertLiveSession` -> 401 `SESSION_INVALID`), active non-`PLATFORM_ADMIN` shop user, and live tenant-pinned `claim:verify_submit` (`RbacService.getActorPermissions(..., { tenantPinned: true })` -> 403 `FORBIDDEN`) before validating IDs/query or touching claim/storage records. Both the current `claim` and its `shipment` must belong to the session merchant and pass `writable` (`claim-tracking-scope.ts`, so `search:tenant_wide` never bypasses warehouse or branch grants). Out-of-scope same-tenant parent/shipment/row returns 403 `SCOPE_FORBIDDEN`; missing or foreign-tenant claim returns 404 `RESOURCE_NOT_FOUND` on list and 404 `ATTACHMENT_NOT_FOUND` on metadata/download.
- **A2c2.3 SQL-filtered list & identical metadata/download checks.** `AttachmentReadService.listClaimAttachments` filters `{ merchant_id, entity_type: 'CLAIM', entity_id: claimId, status: 'ACTIVE', deleted_at: null }` plus `claimAttachmentRowScopeWhere` in SQL before `count` and `findMany` pagination (newest first). `getClaimAttachment` and `downloadClaimAttachment` share `authorizedClaimAttachment` with exact parity between `claimAttachmentRowScopeWhere` and `claimAttachmentRowInScope` across UUIDs, codes, UUID-code collisions, nulls, empty scopes, and `search:tenant_wide`. Inactive (`DELETED`, `PURGING`, `ARCHIVED`, non-null `deleted_at`), cross-claim, and `RETURN` rows return 404 `ATTACHMENT_NOT_FOUND` without reading storage or auditing.
- **A2c2.4 Shared verified download & safe errors.** `AttachmentReadService.releaseDownload` and `writeAttachmentDownloadResponse` (`apps/api/src/attachments/upload-result.ts`) are shared by both RETURN and CLAIM downloads: storage bucket/key ownership (`ownsObject` -> 404), clearance (`HEURISTIC_PASSED`/`CLEAN` -> else 409 `ATTACHMENT_NOT_CLEARED`), bounded `readPrivateObject` (-> 503 `STORAGE_UNAVAILABLE`), SHA-256 verification (-> 500 `ATTACHMENT_INTEGRITY_FAILED`), RFC 5987 `Content-Disposition` validation, and masked `ATTACHMENT_ACCESSED` audit before releasing PNG/JPEG/WebP bytes with hardened download headers. All canonical errors omit claim/shipment/location identifiers and internal storage keys.

### Slice A2c3 decisions (confirmed claim attachment deletion)

`DELETE /api/v1/claims/{claim_id}/attachments/{id}` requires literal own `confirm: true` in the bounded JSON body. The service verifies the live shop session and tenant-pinned `claim:verify_submit` under the actor lock, then the current claim and shipment scope, the stored row location and the private object owner. The database claim binds the merchant, attachment and exact parent, then records the confirming audit. A completed storage removal marks the fenced row deleted and records the second audit. If storage fails, retention can recover the hidden row after the existing lease. Legacy RETURN deletion, bulk deletion and the claim checklist keep their existing API paths.

This slice updates the claim controller, shared delete service, fence and confirmation reader under `apps/api/src/attachments/`, the existing claim HTTP and PostgreSQL specifications, and the contract, trace and register.

Verification (2026-12-06): the causal HTTP test expected a confirmation error and received 404 before the route existed. All 22 focused unit and Nest HTTP cases passed after implementation. A fresh native PostgreSQL and loopback S3 fixture verified that the claim path removed the object and wrote both audits while the legacy route refused the same file. Eight existing PostgreSQL HTTP cases confirmed the legacy single and bulk delete behavior, concurrent fencing and retention recovery.

### Slice A2b2 requirements

- The statement upload accepts a .xlsx workbook after the existing live merchant, carrier-account and location checks. It verifies the uploaded bytes with the usual checksum and retains them unchanged.
- Inspect ZIP entries one at a time without extracting to disk. The limits are 256 parts, 8 MiB per part, 32 MiB expanded in total, and 64 nested XML elements. A valid workbook has the standard content declaration, internal workbook relationship and at least one worksheet.
- The supported evidence profile contains literal data in the standard workbook and XML parts. Linked external resources, formula cells, macros, embedded files and unsupported parts are refused. Invalid content fails before reserving or storing an attachment.
- Pinned OSS reuse: [yauzl 3.4.0](https://www.npmjs.com/package/yauzl/v/3.4.0) (SPDX MIT) for bounded ZIP entry streams; [saxes 6.0.0](https://www.npmjs.com/package/saxes/v/6.0.0) (SPDX ISC) for namespace-aware XML; [@types/yauzl 2.10.3](https://www.npmjs.com/package/@types/yauzl/v/2.10.3) (SPDX MIT) for development types.

### Slice A3b2 decisions (scoped DISCREPANCY attachment reads)

Authored on 2026-12-06 from stacked A2c5 base `9dc7eddd2b09dba4784fee9a008fe59394af3a62`. Tracing the canonical SCR-CASE-01 finding entry point (`apps/web/src/app/reconciliation/findings/[id]/page.tsx` and `FindingCasesController` under `@Controller('api/v1/findings')`) confirms finding routes live under `/api/v1/findings/{finding_id}/...` with `CASE_PERMISSION` (`reconciliation:run_review_audit`) for case views and `CASE_PERMISSION` + `claim:verify_submit` for case actions and A2c5 discrepancy evidence uploads (`discrepancy-upload-scope.ts`).

- **Routes & contract:** `FindingAttachmentsController` exposes `GET /api/v1/findings/:finding_id/attachments`, `/:id`, and `/:id/download` behind `RbacSeedGuard`, `SessionGuard`, `PermissionsGuard`, `@RequirePermissions(CASE_PERMISSION, Permission.CLAIM_VERIFY_SUBMIT)`, and `AttachmentsExceptionFilter`, with `Cache-Control: private, no-store` and no ETag. List accepts only `page` (1..1_000_000, default 1) and `page_size` (1..100, default 20).
- **Shared scope & live snapshot:** `authorizeDiscrepancyActor` and `resolveDiscrepancyOrigin` in `discrepancy-upload-scope.ts` are shared by A2c5 upload and A3b2 reads inside one `RepeatableRead` snapshot: live session (401 `SESSION_INVALID`) and live tenant-pinned `reconciliation:run_review_audit` + `claim:verify_submit` (403 `FORBIDDEN`) run before UUID/query validation (400 `VALIDATION_ERROR`), followed by tenant-pinned finding + shipment location write scope (`writable`, so `search:tenant_wide` never bypasses). Missing, foreign, or out-of-scope findings return uniform 404 (`RESOURCE_NOT_FOUND` on list, `ATTACHMENT_NOT_FOUND` on metadata/download).
- **Active rows, pagination & verified download:** Queries filter `{ merchant_id, entity_type: 'DISCREPANCY', entity_id: findingId, status: 'ACTIVE', deleted_at: null, ...origin }` in SQL before `count` and `findMany` pagination (newest first), hiding moved, deleted/purging/archived, and other-entity rows. Download reuses `AttachmentReadService.releaseDownload` and `writeAttachmentDownloadResponse` (storage ownership, clearance, bounded read, SHA-256, RFC 5987 `Content-Disposition`, and masked `ATTACHMENT_ACCESSED` audit). Legacy `/api/v1/attachments*` routes remain strictly `RETURN`-only.

### Slice A2d requirements (PDF)

PDF (`application/pdf`, `.pdf`) returns only behind a real PDF parser, not a regex scan. The two blocking findings from the A2a review (2026-12-04, reviewer `am1441`) are requirements:

- **A2d.1 Linear time.** Inspection runs in time linear in the upload size. A file with many `stream` tokens and no object headers must not re-scan a growing dictionary window (A2a finding P1-1: about 9 minutes of synchronous CPU at the 10 MiB limit). A regression test covers many dictionary-less stream tokens.
- **A2d.2 No active-content bypass.** Streams are bounded by a direct-integer `/Length`, not by searching for `endstream`; an indirect or inconsistent `/Length` fails closed. The parser accepts the syntax readers tolerate (comments and whitespace between the dictionary and `stream`, whitespace after `stream`, a lone `CR`) and fails closed as `PDF_UNINSPECTABLE` on a dictionary it cannot parse, on `/DecodeParms` with a `/Predictor` it does not apply, and on any `FlateDecode` stream that does not inflate to its end (no sync-flush truncation). A stored zlib block holding a fake `endstream` must not hide later deflated content (A2a finding P1-2 a-c and predictors).
- **A2d.3 Blocked names and caps** as drafted for A2a: `#xx`-decoded names `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile(s)`, `/RichMedia`, `/XFA`, `/OpenAction`, `/AA`, `/SubmitForm`, `/ImportData`, `/GoToR` give `PDF_ACTIVE_CONTENT`; `/Encrypt` and uninspectable object streams give `PDF_UNINSPECTABLE`; total inflate output is capped. The P2 false-positive risk of scanning raw image or font stream bytes for names is addressed or accepted explicitly.

The admitted profile uses one classic cross-reference table and original physical objects. Page, font and image streams may be unfiltered or use Flate; JPEG image streams may use DCT. The structural inspector reads names from PDF syntax and treats stream payload bytes as data. It limits expansion to 32 MiB, alongside object, parsed-value and nesting limits. Files requiring another stream filter, a predictor, encryption, object streams, another revision, or annotations are refused. Existing return scope, private object storage, canonical MIME, checksum and download disposition apply. The direct return photo route retains its PNG requirement.

## Slice B4a (web) — read carrier statement attachments from global search

- Entry: the canonical statement result in global search opens `/reconciliation/statements/[id]`, using the ID emitted by the search API.
- Layout: show the file name, byte count and clearance action in the existing card style, with one column at narrow widths.
- Actions: provide a search return link, keyboard-accessible download for cleared files, and pagination in groups of ten.
- Scope: validate the returned statement and merchant and discard lists or pending downloads when their session changes.
- Feedback: show localized loading, empty and error states. Keep private object keys and raw errors out of the UI.

## Slice B1c (web) — PDF return evidence

- Entry: use the existing return-evidence panel and the same permission check.
- Layout: keep the single file input and show the supported format list in Vietnamese.
- Actions: choose an image or a .pdf and submit with Enter. An uncertain answer keeps the original command and retry key.
- Validation: check the filename and PDF header in the browser. The API inspects the complete document.
- Feedback: keep upload state, final receipt and localized server refusal in the existing panels.

Verification on candidate `b59d9bdd0` covered 13 focused Bun tests, 30 serial Chromium tests across return and claim evidence, and a clean UI audit. The production build captured the list, empty form, selected PDF and saved receipt at 1440 px and 390 px. Keyboard upload and byte-identical download passed at both widths, with zero axe violations or horizontal overflow.

## Slice B5 (web) — attachment management in Cấu hình

- Entry: open `/settings/attachments` from Cấu hình using either existing return-evidence permission.
- Layout: put the searchable return evidence list before upload, using the existing mobile and desktop layouts.
- Actions: reuse pagination, metadata, verified download, confirmed single and bulk delete, and return image upload with a Vietnamese file chooser.
- Scope: keep the server's tenant, branch, warehouse, resource and session checks on the existing RETURN API.
- Feedback: use the existing localized empty, forbidden, error and per-file outcome states.

## Slice B4b (web) — upload attachments on the canonical carrier statement

- Design follow-up (2026-12-10, Codex, base `4f56e10c`): the statement detail uses a shared page header, a scoped file count and clearance badges, and a separate upload section beneath the files. Show a table on desktop and one card per file on mobile. Keep support references under “Chi tiết kỹ thuật”. Additional allowed path: `apps/web/src/features/statement-evidence/StatementFileTable.tsx`.
- AC-COM-06-37/38/43: the statement interaction spec checks the 1440/390 px layouts, keyboard access to the picker and pager, hidden error references, verified downloads and replay of uncertain uploads.

- Entry: use the existing canonical statement detail and show the form once the scoped file list can be read.
- Layout: put the Vietnamese file picker and upload action below the file list, stacking the controls on narrow screens.
- Actions: accept UTF-8 CSV, PNG, JPEG or WebP up to 10 MB and refresh the current page of files after upload.
- Scope: submit to the current statement and session only. A refusal clears previously displayed files.
- Feedback: show a localized result or error. When the outcome is uncertain, retry with the same bytes and Idempotency-Key.

## Slice B4c (web) — XLSX evidence on the canonical statement

The picker accepts a data-only XLSX workbook, sends the original bytes under the canonical MIME type and refreshes the statement list after a successful upload. A cleared workbook uses the existing checksum-verified download. The server validates the full archive.

A generic upload validation refusal can indicate either a hidden statement or a malformed file. Remove the displayed files and the form, cancel pending downloads and supersede outstanding list reads. Read the same statement through its scoped attachment route. A successful read restores only the fresh rows and an empty picker with localized correction feedback. A failed read uses the existing safe read error.

## Slice B6 (web) — finding evidence

- The finding detail at `/reconciliation/findings/[id]` shows the paginated list after the case lookup confirms access. It also works when the finding is accessible and has no case yet.
- Use the scoped finding attachment API and accept only matching merchant and finding rows. Give cleared files a verified download action.
- Accept PNG, JPEG and WebP through the shared upload command, refresh on success, and reuse the exact upload request on an uncertain result. Clear file state if the server revokes access or the session changes.

## Slice B3a (web) — read claim attachments on SCR-CASE-01

List active files on the claim detail screen, with the original filename, byte size and download state. A user can move between 10-file pages, retry a failed page and download a cleared attachment. The list rejects rows for another claim or merchant. Download uses the claim-scoped route and the shared MIME, SHA-256 and safe filename handling. A changed session aborts outstanding operations and clears the list. Scope refusal clears previously visible files and shows a safe lookup code. The evidence checklist, submission and carrier tracking sections keep their own existing flows.

Verification (2026-12-06): the causal Chromium read/download assertion failed because the claim file section did not exist. The 18-case single-worker Chromium run passed, including pagination retry and focus, a binary download, denial of uncleared files, session replacement, claim submission and existing RETURN reads. Eleven targeted RETURN/evidence unit tests passed. The UI audit and web typecheck passed, and two inspected production-build captures at 1440 and 390 px showed zero axe violations or horizontal overflow with synthetic files.

## Slice B3b (web) — upload claim images on SCR-CASE-01

The claim files panel accepts PNG, JPEG and WebP images up to 10 MB after the claim-scoped list loads. It uses the existing upload route with the current claim ID and verifies the stored result before reloading the newest files. A retry after an uncertain response reuses the exact image bytes and idempotency key while the claim and session remain open. A changed session aborts the request and discards the pending upload. The form and shared upload client changes are in `apps/web/src/features/{claim-evidence,return-evidence}/`, with coverage in `apps/web/e2e/claim-submit.interactions.spec.ts`.

Verification (2026-12-06): the added browser scenario first failed without an upload control. Nineteen Chromium cases and four upload unit tests passed. The browser scenario verified exact retry after an uncertain response and the refreshed file list. The UI audit and web typecheck passed. Inspected production-build captures at 1440 and 390 px cover a ready form and a completed upload using synthetic responses, with zero axe violations, page errors or document overflow.

## Slice B3c (web) — confirm claim attachment removal on SCR-CASE-01

The current claim's file list offers single-file deletion with explicit confirmation. The shared dialog names the claim attachment and warns that removal is permanent. The request is bound to the active session, current claim and selected attachment. The browser accepts success only for a matching attachment ID with status `DELETED`. It reloads the scoped list after success, a missing file, an in-progress removal or an unknown outcome, without resending the command. A late result from an ended session is discarded.

Coverage for AC-COM-06-32 uses Chromium to check cancel and focus return, the exact scoped route and confirmation body, reconciliation after an off-contract acknowledgement, and a refreshed list after verified success. The existing return-evidence deletion cases exercise the shared dialog and client. UI audit and production Next captures at 1440 and 390 px cover confirmation and the refreshed list.

## Slice B1 (web) — return evidence upload on SCR-RET-01

Slice A1 merged the upload API (#708) without a screen. B1 lets a returns operator attach a damage photo to a return from the returns view (`/?view=returns`, `SCR-RET-01`), above the existing scan desk. Base `2c1042bb`. The listing, download and delete screens wait for A3 and A4.

Decisions (Claude, 2026-12-03, under the Operator's standing authorization; the Operator may override):

- **B1.1 Access.** The form appears only when the role resolved from `GET /me` and `GET /roles` (the app shell's `resolveRolePermissions`) holds `shipment:receive_return` or `iam:shop_config`, the two capabilities `return-scope.ts` accepts. Otherwise a dedicated forbidden state replaces it. 401 signs out; another failure offers a retry. The API stays authoritative.
- **B1.2 Frozen command.** Submit reads the file once and fixes the exact JSON body (`file_name`, `image/png`, base64 content, `entity_type: RETURN`, the trimmed tracking code or return id, and `checksum_sha256` from Web Crypto when the origin has it), a random `Idempotency-Key` and a client request id. Client checks: code 1–255 code points without control characters, a `.png` name, the PNG signature, not empty, at most 10 MB (the API default). The API repeats every check.
- **B1.3 Settling.** The kind comes from the status before the body is read. 400 and 409 settle with nothing stored, and the next submit gets a new key; a 400 body only refines the copy for `EMPTY_FILE`, `FILE_TOO_LARGE`, `INVALID_FILE_TYPE` and `CHECKSUM_MISMATCH`. A 5xx whose canonical body says `STORAGE_UNAVAILABLE` or `UPLOAD_FAILED` with `retryable: false` is the API's replay of a key whose upload failed for good (`upload-request.store.ts`): nothing was stored, so it settles too. Anything else (no answer, another 5xx, an off-contract 201 or any non-201 success) leaves the upload uncertain: the fields lock and the only action resends exactly the same command, so the API replays the first attachment.
- **B1.4 Strict response.** 201 only, with exactly `{success: true, data, meta: {correlation_id}}`; `data` exactly the 18 `FormattedAttachment` fields, bound to the command: same return reference, same byte size, `image/png`, `RETURN`, `ACTIVE`, and the same checksum when one was sent. Server text is never shown; the lookup code is `meta.correlation_id`, then `x-correlation-id`, then the client request id. The storage key is not shown.
- **B1.5 403 and 401.** A 403 locks uploads for the session as soon as its status arrives, also after the panel was left. A 403 after an unanswered send keeps that send uncertain. A 401 calls `useAuth().logout()`, and the console route then shows its sign-in view.
- **B1.6 Memory, not storage.** Upload state lives in an in-memory store keyed by shop and user, so it survives the returns view or the shell remounting the panel, a late answer and a 401. A command is bound to the user and session that created it and is sent with that session's token only; one created in a session that has since ended or changed is dropped unsent. The store follows the tab's live session even when the panel is not mounted (while a request is in flight it watches the stored session and the `storage` event): a session change aborts the request in flight and keeps it as uncertain, and a late answer (201 or 401) for an ended session is dropped and never signs out the next session. After the same user signs in again the form offers to resend it with the same key. Another user starts empty. Nothing is written to browser storage. Results, errors and the 403 lock belong to one session.

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-COM-06-26` | B1. A returns operator uploads a PNG to a return by tracking code, retries after a lost or off-contract answer, and meets 400/409, a failed key, a late 403, a 401, a session end while pending and a role without the capability | Client checks stop bad input before sending; one request per command with the checksum; retries resend the same key and body; success shows the file, size, SHA-256, attachment id and lookup code; 400/409 and a failed key settle with client copy; 403 locks for the session and survives a remount; 401 signs out and the unanswered upload can be resent after signing in; no capability shows the forbidden state | Playwright interactions over stubbed transport (`apps/web/e2e/return-evidence.interactions.spec.ts`, `return-evidence-session.interactions.spec.ts`) |

B1 key files: `apps/web/src/features/return-evidence/evidence-command.ts` (client checks and frozen body), `evidence-api.ts` (access check, status-first upload, strict decoding), `useReturnEvidence.ts` (in-memory session store), `ReturnEvidencePanel.tsx` (states), mounted in `apps/web/src/app/page.tsx` on the returns view.

B1 verification (Claude, 2026-12-03): `pnpm --filter @shipde/web test:interactions --workers=1` passes (41 passed, 0 failed, 0 skipped); the two return-evidence suites have 8 tests and mount the panel behind the same sign-in gate as the console route. Round 1 repair RED: with the store bound only from the mounted panel, ending the session mid-upload never aborted the request and a late 401 for the ended session signed out the next one (2 failed). Round 2 repair RED: after leaving the returns view, signing out did not abort the pending upload (1 failed); GREEN: 8 passed. RED: with signing out wiping the user's memory, the 401 and session-end tests failed; with the failed-key replay treated as uncertain, the settle test failed (3 failed, 4 passed). GREEN: 7 passed. Residual: the evidence uses a stubbed transport; a live journey needs a seeded return with private object storage. Users with restricted scopes whose return has no warehouse or branch get the API's 403, which locks the panel for the session.

## Slice B2a (web) — browse and download return evidence on SCR-RET-01

Slice B2a adds the read half of `FEAT-COM-06` next to `ReturnEvidencePanel` on `/?view=returns` (`SCR-RET-01`) while preserving B1 upload behavior. No delete UI, no new API, and no gate changes.

### 5-line design plan (B2a)

1. **Primary task:** Browse session-scoped `RETURN` evidence (`GET /api/v1/attachments`), inspect live operator metadata (`GET /api/v1/attachments/{id}`), and download cleared binaries (`GET /api/v1/attachments/{id}/download`).
2. **Layout & filter:** Sibling `ReturnEvidenceListPanel` below `ReturnEvidencePanel` with optional return ID/tracking-code filter (`entity_type=RETURN` + optional `entity_id`), desktop table / stacked mobile cards (`1440px`/`390px`, zero horizontal overflow), inline detail view, and contract pagination (`page`, `page_size=20`, `total`).
3. **Tokens & craft:** Reuses `globals.css` warm neutral tokens (`modern-card`, `modern-input`, `btn-primary`, `btn-secondary`, `modern-table`, `badge-ok`, `badge-warn`), `font-mono` for IDs/SHA-256, `tabular-nums` for sizes/counts/dates, Lucide icons, zero arbitrary classes or hardcoded hex.
4. **States:** Separate loading, unfiltered/filtered empty, permission (`403` / missing capability), error (`400`/`5xx`/network with correlation ID and retry), and explicit download outcomes (audited success, denied `403`, uncleared `409`, failed `500`/`503`/`404`, JSON-as-200 blocked).
5. **Accessibility & safety:** Explicit button types and labels, keyboard-accessible inspect/download/pagination controls, WCAG 1.3.1 `<dl>` metadata (no `storage_key` or raw storage URL), RFC 5987 sanitized filename, blob URL cleanup, and abort guards on filter/page/session changes.

B2a key files: `apps/web/src/features/return-evidence/evidence-read-api.ts` (query builder, strict 18-key decode stripping `storage_key`, filename sanitization, verified binary download, blob cleanup), `useReturnEvidenceRead.ts` (filter, pagination, detail, download, session/request abort guards), `ReturnEvidenceListPanel.tsx` (states and responsive UI), mounted in `apps/web/src/app/page.tsx`.

## Slice B2b (web) — confirmed deletion of return evidence on SCR-RET-01

Slice B2b adds confirmed single (`DELETE /api/v1/attachments/{id}`) and page-scoped bulk (`POST /api/v1/attachments/bulk-delete`) deletion to the existing B2a `ReturnEvidenceListPanel` on `/?view=returns` (`SCR-RET-01`) while preserving B1 upload and B2a browse/download. No API changes or gate edits.

### 5-line design plan (B2b)

1. **Primary task:** Confirm single (`DELETE /api/v1/attachments/{id}`) and page-scoped bulk (`POST /api/v1/attachments/bulk-delete`) deletion of `RETURN` evidence directly inside `ReturnEvidenceListPanel` on `SCR-RET-01`.
2. **Layout & controls:** Page-scoped row and select-all checkboxes (`>= 40px` touch targets on mobile), bulk toolbar with selected count, per-row/detail `btn-danger` delete triggers, and `EvidenceDeleteDialog` (`Sheet variant="command"`) stating scope, selected count, and file list before sending literal `confirm: true`.
3. **Tokens & craft:** Reuses `globals.css` warm neutral tokens (`btn-danger`, `btn-secondary`, `--status-ok-*`, `--status-warn-*`, `--status-risk-*`), `tabular-nums` counts, `font-mono` IDs/correlation codes, and Lucide icons with zero arbitrary hex or browser `window.confirm`.
4. **States & safety:** No optimistic removal; strict ID and partition validation; post-delete list refresh; partial-failure summary naming succeeded count and failed files (client copy only, never raw backend messages) while retaining only applicable retryable failed selections; unknown transport lock requiring explicit refresh/reconciliation with zero automatic retry.
5. **Accessibility & concurrency:** Native `<dialog>` focus trap and Escape cancel returning focus to the trigger, programmatic focus to delete outcome/reconciliation banners after completion, mutex against simultaneous mutations, and abort guards clearing selection and dropping late results on filter, page, or session change.

B2b key files: `apps/web/src/features/return-evidence/evidence-delete-api.ts` (strict single/bulk delete contracts, ID/partition verification, page selection & retryable failed-selection helpers), `EvidenceDeleteDialog.tsx` (accessible `Sheet` confirmation dialog), `useReturnEvidenceRead.ts` (selection, delete mutex, reconciliation lock, post-delete refresh & abort guards), and `ReturnEvidenceListPanel.tsx` (selection controls, bulk bar, result/reconciliation states).

## Slice B1b (web) — widen SCR-RET-01 return-evidence upload to PNG, JPEG and WebP

Slice B1b widens the existing `ReturnEvidencePanel` upload on `/?view=returns` (`SCR-RET-01`) from PNG-only (B1) to match the merged A2a API contract (`image/png`, `image/jpeg`, `image/webp`) while preserving all B1 upload guarantees (scope, 10 MB cap, canonical response validation, SHA-256 checksum, single-keyed frozen idempotent command, stale-session abort, 401/403 behavior) and leaving `FEAT-RET-04`, B2a/B2b, and all backend/security files untouched.

### 5-line design plan (B1b)

1. **Primary task:** Upload PNG, JPEG (`.jpg`/`.jpeg`), or WebP (`.webp`) return-damage photos on `SCR-RET-01` via the existing `POST /api/v1/attachments/upload` endpoint.
2. **Format & signature parity:** Reuse `UploadAttachmentRequest['mime_type']` from `@shipde/contracts`; match case-insensitive filename extensions against actual file bytes (PNG 8-byte signature, JPEG `FF D8 FF`, WebP `RIFF` + exact uint32 LE remaining length + `WEBP` + `VP8 `/`VP8L`/`VP8X` first chunk); reject mismatched extensions, trailing/truncated WebP bytes, and PDF/GIF/extensionless files before calling the API.
3. **Frozen command & MIME binding:** Detect canonical `mimeType` from extension and bytes (never trusting browser `file.type`), freeze `mimeType` alongside the single-keyed JSON body and `Idempotency-Key`, and require the 201 `data.mime_type` to equal `command.mimeType` exactly (any mismatch becomes `unavailable`/uncertain so the operator can safely resend the same frozen key).
4. **Layout & Vietnamese copy:** Keep the exact existing `ReturnEvidencePanel` card layout and warm neutral tokens; widen the file chooser `accept` (`image/png,.png,image/jpeg,.jpg,.jpeg,image/webp,.webp`) and update the label, helper paragraph, client validation, and `INVALID_FILE_TYPE` copy to name PNG, JPEG, and WebP clearly.
5. **Verification:** Causal RED/GREEN unit tests, serial Chromium upload/session + `AC-COM-06-29` interactions with `axe-core` WCAG 2.1 AA, and 1440/390 production `next start` screenshots.

B1b key files: `apps/web/src/features/return-evidence/evidence-command.ts` (format table, case-insensitive extension + signature/WebP RIFF checks, `EVIDENCE_FILE_ACCEPT`, frozen `mimeType`), `evidence-api.ts` (201 `data.mime_type === command.mimeType` binding), `ReturnEvidencePanel.tsx` (widened chooser and Vietnamese copy), `apps/web/src/tests/return-evidence-upload.test.ts`, and `apps/web/e2e/{return-evidence-fixtures.ts,return-evidence.interactions.spec.ts}`.

## Slice A4a (API) — retention purge and upload-intent reconciliation

A4 was cut in two (Claude, 2026-12-03, under the Operator's standing authorization; the Operator may override). Delete, bulk delete and quarantine need the A3 read scope, error filter and object read, which are still in review (#717). The background half needs only A1, so it ships first as A4a. Base `8d8962ce`.

- **D-A4.1 Job, no route.** `AttachmentRetention` (`attachment-retention.ts`) runs every 10 minutes in each API instance, like the FEAT-COM-08 draft purge. A run returns `{run_id, succeeded_ids, failed_ids, results}`, one result per claimed row with `kind` (`RETENTION` or `ORPHAN`), `outcome` (`DELETED`, `KEPT`, `FAILED`, `SUPERSEDED`) and `error_code`. A platform trigger route waits for the admin jobs screen (FEAT-ADM-02); AC-19's "200 OK" is this report.
- **D-A4.2 Claim before delete.** One statement moves up to 100 expired `ACTIVE` rows (`expires_at` at or before the database clock) to `PURGING` with `FOR UPDATE SKIP LOCKED`, at most five batches per run, so concurrent instances take disjoint rows. Only then is the object deleted (the row's own bucket and key). The row becomes `DELETED` with `deleted_at` and one `ATTACHMENT_DELETED` audit row in one transaction. The audit holds ids, the expiry and the run id. It has no file name, key or content. The actor is `SYSTEM` with no IP.
- **D-A4.3 Fencing and lease.** Each claim statement writes the database clock at that claim (`clock_timestamp()`, truncated to milliseconds so it survives the trip through a JS `Date`) to `updated_at` and returns it per row; eligibility uses the same statement's `statement_timestamp()`. The process clock and the run start are never used, so a later batch or the intent pass gets its full lease however long earlier batches took. The settle matches the row's own claim instant, so a stale run cannot settle a row another run reclaimed (`SUPERSEDED`, no audit). A failed object delete or settle leaves the row `PURGING`, hidden from active reads, and another run reclaims it after a 30-minute lease. Deleting a missing object succeeds, so the retry settles it. A run never retries a row it claimed itself.
- **D-A4.4 Upload intents.** The job takes `PENDING` intents reserved over an hour ago (abandoned: no request can still own them) and `ORPHANED` intents untouched for 10 minutes (left by a failed put or rollback delete). The claim makes the intent `ORPHANED`, adds one to `attempts` (the fencing token) and records `UPLOAD_FAILED` when no code was set. A late commit of that upload then fails its own finalize with A1's `UPLOAD_EXPIRED`; the transaction has rolled back its attachment, so that request deletes the object it wrote (best effort, a failure is logged with the intent id only), and a keyed replay ends as a failed key with a new-key `next_action` instead of `UPLOAD_PENDING` forever. When an attachment that is not `DELETED` references the object, the object is kept (`KEPT`). Otherwise it is deleted. The intent becomes `DONE` only while its attempt still holds. A failed delete stays `ORPHANED` for a later run. Intents are storage bookkeeping, so they write no audit row. The intent row keeps the status, attempts and time. Round 1 repair, the hour assumption is enforced: the upload's `PutObject` carries a 5-minute deadline (`UPLOAD_PUT_DEADLINE_MS`, an `AbortSignal` over the whole SDK send including retries). The put starts after the reservation, so by the time an intent is an hour old its put has stored or aborted, and the reconciler's delete always follows it. A put that completed but lost the finalize race deletes its own object (above). A crash between put and finalize leaves the intent `PENDING`, which the hour cutoff reclaims. Decision: a storage re-check of `DONE` intents was not added, because with the deadline no write can land after the claim; it would cost a `HeadObject` per closed intent for no case left open.
- **D-A4.5 Isolation and logging.** Claims are single autocommit statements at the database default READ COMMITTED; each settle is its own transaction. Every update names both `id` and `merchant_id`, including both claim statements, which select `id, merchant_id` and join back on both. `run({ merchantId })` narrows both claims to one merchant; only the integration spec sets it (the schedule never does), so concurrent spec instances never claim each other's rows. A failed run logs only the error class; a run that leaves failed rows logs counts.

| AC/Test ID | Test location | Observed evidence |
| --- | --- | --- |
| `AC-COM-06-19`, purge cases of 22 and 24 | `apps/api/src/attachments/attachment-retention.unit.spec.ts` | RED (2026-12-03, Claude): with the settle audited even when the fenced update matched nothing and the ownership check removed, 2 passed, 2 failed (a superseded row was reported `DELETED`, an owned object was deleted). GREEN: 4 passed, 0 failed. |
| `AC-COM-06-19`, 22, 24, 25 | `apps/api/src/attachments/attachment-retention.integration.spec.ts` (PostgreSQL, in-memory object store) | Written and type-checked, not run locally (needs an injected PostgreSQL); CI runs it from `apps/api/test-manifest/1720-attachment-retention.txt`. Every run is scoped to one of the suite's own fresh merchants (a run for the first shop leaves the second shop's expired row `ACTIVE`); a live row, a failed delete retried once its claim is moved back past the lease, abandoned, owned and closed intents; cleanup in `after`. |
| D-A4.3, D-A4.5, `AC-COM-06-25` (round 1 repair) | `apps/api/src/attachments/attachment-retention.unit.spec.ts` | RED (2026-12-03, Claude, on `78fc3474`): 6 of 7 failed. The settles of two batches both used the run start, not each claim's instant; both claims joined on `id` only; the claims took the process clock and no merchant scope. GREEN: 7 passed, 0 failed. |
| `AC-COM-06-24` late put (round 1 repair) | `apps/api/src/attachments/upload.unit.spec.ts` | RED (2026-12-03, Claude, on `78fc3474`): 2 failed. A put that finished after the reconciler closed its intent left its object in storage; the upload put had no deadline. GREEN: 8 passed, 0 failed (`upload-idempotency.unit.spec.ts` 3 passed). |

A4a key files: `apps/api/src/attachments/retention-claims.ts` (claim and fenced settle SQL, upload put deadline), `attachment-retention.ts` (schedule, run, per-row results), registered in `attachments.module.ts`; round 1 repair also touches `attachments.service.ts` (deadline, expired-finalize delete) and `apps/api/src/storage/storage.service.ts` (optional put deadline).

A4a review: round 1 (Codex, `78fc3474`) CHANGES_REQUIRED, four P1: later batches got shortened leases (run-start claim time); a put landing after reconciliation left untracked bytes and no storage deadline enforced the hour; both claim updates joined on `id` only; the integration spec ran a database-wide purge. Fixes: per-claim database clock (D-A4.3); 5-minute put deadline plus self-delete on `UPLOAD_EXPIRED` (D-A4.4); joins on `id` and `merchant_id` (D-A4.5); merchant-scoped runs in the spec. Round 2: pending.

Residual: the integration spec uses an in-memory object store, so a live S3 delete is not exercised. Expired rows are hidden only once claimed; until a run claims them, A1 and A3 reads still see an expired `ACTIVE` row. No legal hold exists yet; when one is added, the claim must skip held rows.

### Slice A4b1 — single confirmed delete

`DELETE /api/v1/attachments/{id}` accepts one JSON field, `confirm: true`. Success returns the attachment ID, `DELETED` status and correlation envelope. The service rechecks the live session, either A3 return permission, both the attachment and current parent return location scopes, and the object's configured bucket and tenant/attachment prefix. A missing or ambiguous parent fails closed, including an ID that also names another return by tracking code.

The authorization transaction claims one `ACTIVE` row using A4a's database-clock fence and records `ATTACHMENT_DELETE_CONFIRMED` with the confirming actor and masked IP. After object removal, the matching claim settles the row and writes `ATTACHMENT_DELETED` together. A repeat after completion gets 404. A request overlapping a live purge gets retryable 409 `ATTACHMENT_DELETE_PENDING`. A storage error returns retryable 503 `STORAGE_UNAVAILABLE` and leaves the row hidden. After the existing 30-minute lease, retention can finish the confirmed deletion with the original actor, masked IP and correlation ID, even before the retention deadline.

On the starting head, the authenticated Supertest confirmation case expected 400 and received 404. The A4b1 manifest runs the confirmation unit test and authenticated Supertest cases for denial, storage failure, duplicate calls, competing claims and stale settlement. Local verification uses PostgreSQL 16 with applied migrations and a loopback S3 test double.

From `apps/api`, `bun test` with the 12 attachment spec paths and `--timeout 30000` passed all 50 tests. API and spec type checks, changed API file lint, incremental formatting, the generated OpenAPI contract check and strict Work Item validation passed.

### Slice A4b2 — bulk confirmed delete

`POST /api/v1/attachments/bulk-delete` reuses A4b1's strict duplicate-key rejecting raw JSON reader (`registerAttachmentDeleteParser` + `readDeleteConfirmation`, 16 KiB body cap) after live session and return-evidence permission preflight (`authorizeBulk`). The request requires literal own `confirm: true`, only `confirm` and `ids` keys, a bounded array of 1 to 100 string IDs, and zero duplicate canonical IDs (case-insensitive for trimmed UUIDs, exact for non-UUID strings) before any mutation; missing/non-literal confirmation returns 400 `CONFIRMATION_REQUIRED`, and invalid shape, oversized batch, non-string elements, extra fields, duplicate IDs or malformed/duplicate-key JSON return 400 `VALIDATION_ERROR` (oversized raw payloads return 413 `PAYLOAD_TOO_LARGE`).

Each ID runs sequentially through `AttachmentDeleteService.remove` so every item preserves live RBAC, live session, tenant isolation, row and current parent return location scopes, object ownership, durable `PURGING` claim fencing, and `ATTACHMENT_DELETE_CONFIRMED` / `ATTACHMENT_DELETED` audits. Results keep exact input order and partition `succeeded_ids` and `failed_ids` in a 200 OK `Cache-Control: private, no-store` envelope with canonical allowlisted per-item safe `error_code` and `retryable` flags (error fields omit backend messages and storage metadata). Unexpected per-item failures map to retryable `INTERNAL_ERROR` and log only the error class name with a UUID-only or withheld correlation ID. Failures at storage (`STORAGE_UNAVAILABLE`) or after storage (`INTERNAL_ERROR`) keep the row fenced as `PURGING` for A4a recovery after the 30-minute lease with the original confirming actor, masked IP and correlation ID while later items in the batch still execute.

Causal RED on starting head `f514e950c6a4530af7cb63ed83f25215f56cb8b4`: `attachment-bulk-delete.supertest.spec.ts` failed `0 pass, 2 fail` against PostgreSQL 16.9 + loopback S3 (AC-20 expected 200 got 404; AC-21 expected 400 got 404). Causal GREEN: `bun test --timeout 30000` across all 14 attachment spec files passed `59 pass, 0 fail` (including 4 A4b2 unit cases and 5 authenticated A4b2 Supertest cases covering AC-18/20/21/22/24/25, storage/post-storage lease recovery, and mid-batch RBAC revocation), registered in `apps/api/test-manifest/1722-attachment-bulk-delete.txt`. Note on local Windows verification: the worktree's `node_modules/.bun/*` hardlinks belong to the host owner account and return `EPERM` to this runner user, so Bun tests, `contract:generate`/`contract:check`, `tsgo`, `oxlint` and formatting checks ran against an exact scratch verification mirror installed from this user's offline Bun cache, while `validate-work-item.js --strict` and `git diff --check` ran directly in the worktree.

### Slice B7 — confirmed quarantine on the shared return evidence list

B7 uses the existing `ReturnEvidenceListPanel` on `/settings/attachments` and SCR-RET-01 (`/?view=returns`). Its allowed changes are the return-evidence access, read client, hook and list panel, the existing read unit and interaction tests, and this feature's Work Item, trace and delivery register entry.

The list resolves the current system or custom role from `/me` and `/roles`. Receive-return or shop-configuration permission grants the existing evidence actions. Shop configuration additionally enables single-file quarantine. The upload and return-issue panels continue to consume the existing allow/deny result. A4b3 checks the live session, merchant, return and attachment location on the server. AC-COM-06-46 verifies private object retention, download fencing and audited replay there.

AC-COM-06-47 uses the generated `quarantineReturnAttachment` request and verifies a matching active RETURN attachment with `QUARANTINED` metadata before acknowledging success. A lost or malformed reply triggers a scoped list read. Each further mutation requires another confirmation in the current session.

## Business outcome

Merchant operators, warehouse supervisors, and CS staff can securely upload, link, retrieve, download, and manage private evidence attachments (such as return damage photos, carrier claim documents, statement spreadsheets, and discrepancy proofs) with cryptographic SHA-256 integrity verification, S3-compatible private object storage, server-side tenant isolation, per-row FEAT-RBAC-02 warehouse and branch scoping, immutable access audit trails, configurable retention policies, and asynchronous retention cleanup / bulk processing with truthful per-row results.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-COM-06`: Attachments ("Private upload, hash, access audit and retention").
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Capabilities: `shipment:receive_return` (return evidence), `claim:verify_submit` (claim evidence), `reconciliation:import_settlement_bank` (statements), `order:view_create` / `iam:shop_config` (general/shop attachments), `audit:view` (access audit).
- `docs/product-spec/docs/04-data/DATA-DICTIONARY.md` — Section Case & claim: `Evidence.sha256` (cryptographic integrity after ingestion), `Evidence.server_captured_at`. Section Data classification: "Restricted: credentials, bank statements, raw files, recipient contact/address, evidence media. Access is narrower than normalized operational data."
- `docs/product-spec/docs/04-data/DATA-LIFECYCLE-IMPORTS.md` — Section Import lifecycle: "1. UPLOADED: private object stored; malware check and hash."
- `docs/product-spec/docs/06-architecture/ADR.md` — `ADR-005`: S3-compatible private object storage for raw files, labels, contract sources, and evidence. `ADR-007`: Immutable event/evidence and audit snapshots; raw evidence is never overwritten.
- `docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md` — Section Threat highlights: "Malicious upload: Type/size/malware scan and private staging." "Privacy: Raw source/evidence access is narrower than normalized operational data. Retention is configurable and documented; deletion is audited."
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — Canonical error envelope `{ error: { code, message, details, next_action }, meta: { correlation_id } }`, ISO-8601 UTC timestamps, session-derived tenant context.
- `docs/product-spec/docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md` — Canonical error codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `SCOPE_FORBIDDEN`, `NOT_FOUND`, `CHECKSUM_MISMATCH`, `CONFIRMATION_REQUIRED`, `IDEMPOTENCY_CONFLICT`.

## Preconditions and dependencies

- Foundation architecture, multi-tenancy, and authentication (`TASK-FOUND-04`, `FEAT-AUTH-01`, `FEAT-AUTH-06`) are merged.
- Platform RBAC and FEAT-RBAC-02 scope enforcement (`FEAT-RBAC-01`, `FEAT-RBAC-02`) are merged and provide `RbacService`, `SessionGuard`, `store_scopes`, and `warehouse_scopes`.
- Shop configuration (`FEAT-ORG-01`) is merged.
- S3 storage client foundation (`StorageService` using `@aws-sdk/client-s3`) is available in `apps/api/src/storage/storage.service.ts`.

## Out of scope

- Direct browser-to-S3 presigned multipart upload for multi-gigabyte files (deferred to bulk import engine FEAT-COM-04).
- Antivirus daemon sidecar installation (ClamAV daemon process container orchestration is an infrastructure ops task; A1 records the heuristic PNG scan result and leaves external clearance and quarantine to later work).

## Business rules and edge cases

- `BR-COM06-01`: Tenant isolation: all attachments strictly belong to the session merchant. Access across tenants returns 404 `ATTACHMENT_NOT_FOUND`.
- `BR-COM06-02`: Integrity hash: Every uploaded file has its cryptographic SHA-256 hash computed on the server. If the client supplies `checksum_sha256`, it must match server computation; mismatch returns 400 `CHECKSUM_MISMATCH`.
- `BR-COM06-03`: Dangerous file blocking: Executable, script, or active media MIME types (`application/x-msdownload`, `application/x-sh`, `text/html`, `application/javascript`, `image/svg+xml`) are strictly rejected with 400 `INVALID_FILE_TYPE`. Allowed types: standard images (`image/jpeg`, `image/png`, `image/webp`), PDF (`application/pdf`), and tabular spreadsheets/data (`text/csv`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`).
- `BR-COM06-04`: Size bounds: Uploads exceeding `MAX_ATTACHMENT_SIZE_BYTES` are rejected with 400 `FILE_TOO_LARGE`. Empty files (0 bytes) are rejected with 400 `EMPTY_FILE`.
- `BR-COM06-05`: FEAT-RBAC-02 Scope enforcement per row: Non-wildcard users cannot view, download, or delete attachments linked to warehouses or branches outside their assigned scopes. Unauthorized access returns 403 `SCOPE_FORBIDDEN`.
- `BR-COM06-06`: Access audit: Every retrieval of file content (`/download`) records an immutable `AuditLog` entry with action `ATTACHMENT_ACCESSED`, recording actor ID, tenant ID, attachment ID, and masked IP address.
- `BR-COM06-07`: Destructive action confirmation: Deletion requires explicit `confirm: true`. Omitting confirmation returns 400 `CONFIRMATION_REQUIRED`.
- `BR-COM06-08`: Retention computation: Attachments inherit tenant default retention (`ATTACHMENT_DEFAULT_RETENTION_DAYS`) unless overridden by explicit `retention_days`. `expires_at` is set to `created_at + retention_days`.
- `BR-COM06-09`: Retention purge: Retention purge processes only expired items (`expires_at <= NOW()`), removes S3 objects, marks records `DELETED`, and returns truthful per-row results (`succeeded_ids`, `failed_ids`, `results`).
- `BR-COM06-10`: Bulk delete: Bulk deletion checks permissions and scopes per item, returning partial failure results without aborting valid items.

### Slice A4b3 — confirmed return evidence quarantine

`POST /api/v1/attachments/{id}/quarantine` requires literal `confirm: true`, live `iam:shop_config`, and the return-evidence access required at the current return and attachment locations. It reuses the bounded JSON reader and tenant/object ownership checks. The transaction records `QUARANTINED` clearance and one `ATTACHMENT_QUARANTINED` audit. An authorized replay returns the current metadata. Existing deletion and retention remain available.

The return download path checks current clearance again after verifying the stored bytes. A row lock orders the final clearance check and access audit with quarantine and deletion. The changed code stays within `apps/api/src/attachments/`, the OpenAPI contract, this feature's trace and register, and `apps/api/test-manifest/1723-attachment-quarantine.txt`.

## Acceptance matrix

| AC / Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-COM-06-01` | Upload valid attachment (PNG image, valid size, valid entity) | 201 Created; S3 object stored; SHA-256 computed; metadata returned with status ACTIVE | Supertest & Unit test |
| `AC-COM-06-02` | Upload file with matching client checksum | 201 Created; server verifies hash matches; attachment created | Supertest & Unit test |
| `AC-COM-06-03` | Upload file with mismatched checksum | 400 `CHECKSUM_MISMATCH`; no S3 object stored; zero DB rows | Supertest & Unit test |
| `AC-COM-06-04` | Upload file with disallowed MIME type (.exe, .html, .svg) | 400 `INVALID_FILE_TYPE`; fail closed | Supertest & Unit test |
| `AC-COM-06-05` | Upload file exceeding size limit | 400 `FILE_TOO_LARGE`; fail closed | Supertest & Unit test |
| `AC-COM-06-06` | Upload empty file (0 bytes) | 400 `EMPTY_FILE`; fail closed | Supertest & Unit test |
| `AC-COM-06-07` | List attachments with pagination and entity filter | 200 OK; returns paginated array conforming to list contract; metadata includes total and correlation_id | Supertest & Unit test |
| `AC-COM-06-08` | List attachments with FEAT-RBAC-02 warehouse scope | User with restricted warehouse scope only receives attachments for assigned warehouse; other warehouses omitted | Supertest & Unit test |
| `AC-COM-06-09` | Actor with empty scopes lists attachments | Returns empty list (fail-closed); no unauthorized access | Supertest & Unit test |
| `AC-COM-06-10` | Get attachment metadata by ID within same tenant | 200 OK; returns complete metadata without exposing S3 secret credentials | Supertest & Unit test |
| `AC-COM-06-11` | Cross-tenant access attempt to get attachment | 404 `ATTACHMENT_NOT_FOUND`; zero cross-tenant leakage | Supertest & Unit test |
| `AC-COM-06-12` | Actor with restricted warehouse scope accesses attachment of another warehouse | 403 `SCOPE_FORBIDDEN`; request denied | Supertest & Unit test |
| `AC-COM-06-13` | Download attachment content | 200 OK; binary stream returned with correct MIME type and Content-Disposition; creates `ATTACHMENT_ACCESSED` audit log | Supertest & Unit test |
| `AC-COM-06-14` | Download attachment of another warehouse without scope | 403 `SCOPE_FORBIDDEN`; no audit or data leak | Supertest & Unit test |
| `AC-COM-06-15` | Delete attachment with `confirm: true` | 200 OK; attachment marked DELETED; S3 object removed; creates `ATTACHMENT_DELETED` audit log | Supertest & Unit test |
| `AC-COM-06-16` | Delete attachment without `confirm: true` | 400 `CONFIRMATION_REQUIRED`; record unchanged | Supertest & Unit test |
| `AC-COM-06-17` | Delete attachment belonging to another tenant | 404 `ATTACHMENT_NOT_FOUND`; record unchanged | Supertest & Unit test |
| `AC-COM-06-18` | Delete attachment outside actor's warehouse scope | 403 `SCOPE_FORBIDDEN`; record unchanged | Supertest & Unit test |
| `AC-COM-06-19` | Run retention purge job for expired attachments | The run report lists expired items purged; unexpired items preserved; truthful per-row results returned (A4a D-A4.1: a scheduled job, no route) | Integration (PostgreSQL) & Unit test |
| `AC-COM-06-20` | Bulk delete attachments with partial valid and invalid IDs | 200 OK; per-row results returned; `succeeded_ids` and `failed_ids` clearly partitioned | Supertest & Unit test |
| `AC-COM-06-21` | Bulk delete without `confirm: true` | 400 `CONFIRMATION_REQUIRED`; zero items deleted | Supertest & Unit test |
| `AC-COM-06-22` | Audit trail verification: All access and deletions generate audit entries | `audit_logs` contains entries with actor, merchant_id, action, masked IP, and correlation ID | Supertest & Unit test |
| `AC-COM-06-23` | Negative test: Invalid UUID formats return canonical 400 | 400 `VALIDATION_ERROR` with canonical error envelope | Supertest & Unit test |
| `AC-COM-06-24` | S3 storage error resilience: S3 failure returns 503 `STORAGE_UNAVAILABLE` | Graceful failure without leaking stack trace or credentials | Supertest & Unit test |
| `AC-COM-06-25` | Test tenant isolation & cleanup | Tests create and delete only their own tenant rows in finally blocks | Clean DB state |
| `AC-COM-06-27` | B2a. Operator on SCR-RET-01 browses paginated RETURN evidence, filters by return ID or tracking code, inspects metadata via keyboard, downloads cleared bytes, and hits denied/uncleared/failed/JSON-as-200 or filter/session changes | Explicit entity_type=RETURN query with pagination, separate loading/empty/permission/error states, operator-relevant metadata only (no storage_key or raw URL), authenticated fetch with sanitized filename and blob cleanup, blocked JSON-as-200/403/409/5xx, and stale-request abort on filter or session change | Unit tests, serial Chromium interactions + axe, 1440/390 production screenshots |
| `AC-COM-06-28` | B2b. Operator on SCR-RET-01 confirms or cancels single/bulk deletion, handles partial failure, unknown transport, and stale session | Page-scoped selection, dialog with count sending confirm:true only after confirm, no optimistic removal, exact ID/partition check, partial summary retaining only applicable failed rows, reconcile lock with no auto-retry, stale abort | Unit tests, serial Chromium + axe, 1440/390 shots |
| `AC-COM-06-29` | B1b. Operator on SCR-RET-01 uploads PNG, JPEG (.jpg/.jpeg) and WebP (.webp) return evidence, gets mismatched extensions or bad WebP/PDF blocked before API, and holds response MIME mismatch as uncertain | Case-insensitive extension + PNG/JPEG/WebP RIFF length+chunk checks, canonical MIME frozen once with Idempotency-Key and checksum, 201 mime_type bound to exact command MIME (mismatch -> uncertain retry with same key), widened chooser and Vietnamese copy, PNG/session/401/403 preserved | Unit tests, serial Chromium + axe, 1440/390 shots |
| `AC-COM-06-30` | A2c1. Upload a PNG, JPEG or WebP image to a claim and retry with the same key. | 201 stores tenant-scoped claim evidence and audit. Refuse missing permission, out-of-scope or foreign claims. Matching replay is stable and RETURN behavior is preserved. | Claim upload unit, controller and PostgreSQL HTTP specs |
| `AC-COM-06-31` | A2c2. List, inspect metadata and download scoped PNG, JPEG or WebP CLAIM attachments under `/api/v1/claims/:claim_id/attachments*`. | Enforces live session, live tenant-pinned `claim:verify_submit`, current claim/shipment and stored row location scopes (`search:tenant_wide` never bypasses), SQL-filtered pagination, shared verified owner/clearance/SHA-256/`ATTACHMENT_ACCESSED` download path, safe canonical errors, inactive/foreign/cross-claim 404 isolation, and preserved legacy `RETURN` routes and CLM-02 checklist. | Claim read unit, HTTP controller and PostgreSQL Supertest specs |
| `AC-COM-06-32` | A2c3. Confirm deletion by claim and file ID from a live authorized shop session. | Mutation and removal require the exact parent, tenant, entity type, object owner and current scope. Success removes the private object and records both masked audits. Scope denials leave the row and object intact. Storage failure keeps a recoverable fenced row. | Claim HTTP and PostgreSQL Supertest specs |
| `AC-COM-06-33` | A2c4. Upload a PNG, JPEG or WebP image to an authorized carrier statement. | The live actor needs reconciliation import permission, carrier-account access and the statement branch and warehouse. Location overrides fail. Foreign or account-hidden statements return the same response as a missing statement. Replays use the original attachment. Legacy RETURN and CLAIM routes keep their existing boundaries. | Statement upload unit and native PostgreSQL Supertest |
| `AC-COM-06-34` | A2b1. Upload valid UTF-8 CSV data to a carrier statement and replay it. | Canonical text/csv and a .csv file name are mandatory. Invalid encoding, quoting, surplus columns and formula-like cells fail the content gate. CSV is admitted only for STATEMENT and subject to its existing grants. Exact original bytes and hash are preserved. | Statement CSV unit and native PostgreSQL Supertest |
| `AC-COM-06-35` | A2c5. Upload an image for an authorized discrepancy. | Rechecks live audit and case-write grants, the finding and its shipment in the same shop, and canonical branch and warehouse. A foreign or out-of-scope finding returns 404. Reject mismatching locations. Replays must still pass the current scope. | DTO unit and native PostgreSQL Supertest |
| `AC-COM-06-36` | A3b1. Browse, inspect and download evidence under `/api/v1/carrier-statements/{statement_id}/attachments`. | The canonical statement and active rows are resolved in one tenant-scoped snapshot. Reconciliation permission and current account/location grants are required. Pagination counts only rows at the statement's current location. Download verifies private object ownership, clearance, size and SHA-256, then records `ATTACHMENT_ACCESSED` before sending bytes. Foreign or account-hidden parents and moved rows are hidden. | Native PostgreSQL and loopback object storage Supertest |
| `AC-COM-06-37` | B4a. Find files at the canonical statement URL emitted by global search. | Show a paginated list for the same merchant and statement, allow verified downloads only when cleared, and clear stale files after access is lost. | Serial Chromium and production Next at 1440 and 390 |
| `AC-COM-06-38` | B4b. Upload a CSV or image from the canonical statement. | Refresh linked files after success, retain the same bytes and Idempotency-Key when retrying an uncertain outcome, and clear stale files on refusal. | Serial Chromium and production Next at 1440 and 390 |
| `AC-COM-06-40` | B5. Open Tệp đính kèm from Cấu hình with an attachment permission. | Show the existing scoped return upload, list, verified download and confirmed deletion workspace. A role with neither permission has no menu entry. | Shell permission checks, serial Chromium and production screenshots |
| `AC-COM-06-39` | A3b2. Browse, inspect and download discrepancy evidence under `/api/v1/findings/{finding_id}/attachments*`. | Enforces live session, `reconciliation:run_review_audit` + `claim:verify_submit`, and finding + shipment write scope in one snapshot (`search:tenant_wide` never bypasses). Counts only active matching rows; downloads verify owner, clearance, size and SHA-256 before `ATTACHMENT_ACCESSED`. Foreign/out-of-scope findings return 404; moved/inactive rows stay hidden; legacy routes stay isolated. | Attachment unit, Nest HTTP controller and native PostgreSQL/S3 Supertest specs |
| `AC-COM-06-41` | B6. Manage attached images on the authorized discrepancy finding. | Upload images, refresh the paginated scoped list, download only cleared files, and hide stale files when access is lost. | UI audit, serial Chromium, and production Next at 1440 and 390 |
| `AC-COM-06-42` | A2b2. Upload a formula-free statement workbook, repeat the same request and download it. | Refuse other parents, wrong extensions and incomplete archives. Preserve the original bytes, statement scope, checksum and idempotency with no new attachment on invalid content. | Focused Bun and native PostgreSQL, Nest HTTP and loopback object storage |
| `AC-COM-06-43` | B4c. Upload and download XLSX evidence on an authorized statement. | Preserve exact bytes, clearance and checksum. After an ambiguous upload refusal, hide stale names and controls until a fresh scoped read permits correction. Ignore stale responses. | Focused Bun, serial Chromium, UI audit and production screenshots at 1440 and 390 px |
| `AC-COM-06-44` | A2d. Upload and retrieve a passive PDF as RETURN evidence. | Enforce .pdf and the passive profile before reservation, preserve tenant and location scope, return the canonical media type and exact bytes and SHA-256, and keep replay stable. | Format and parser Bun tests plus native PostgreSQL and private-download Supertest |
| `AC-COM-06-45` | B1c. Choose a PDF in the existing return evidence form, submit with a keyboard and retry when the result is uncertain. | Keep image choices and CLAIM image-only behavior. Show a local format error or localized server refusal and preserve the original request body and key on retry. | Focused Bun and serial Chromium tests plus production 1440/390 captures |
| `AC-COM-06-46` | A4b3. Confirm quarantine on a scoped return attachment. | Keep the attachment visible with quarantined status and retain the private object. Deny a download waiting on storage if quarantine commits first. Authorized repeat requests produce one audit. Confirmed deletion can still remove the object. | PostgreSQL and Nest Supertest with isolated private object storage |
| `AC-COM-06-47` | B7. Open scoped RETURN evidence with either return-access grant. Only a shop configuration grant offers quarantine. | Confirm a named file and return reference by keyboard. Show verified quarantine clearance in the table, mobile card and details, omit download and retain confirmed delete. On uncertain results refresh scoped metadata without replay. Discard stale session actions and results. | Focused client tests, serial Chromium interactions with axe and production screenshots at 1440/390 |

## WHERE (key files)

- `apps/api/src/attachments/{pdf-content.ts,pdf-object-reader.ts}` inspect bounded PDF syntax and verify the physical index and stream boundaries before storage. `apps/api/test-manifest/141-attachment-formats.txt` includes the parser test.

- `apps/web/src/features/return-evidence/evidence-command.ts:1` — PNG/JPEG/WebP format table reusing `UploadAttachmentRequest['mime_type']`, case-insensitive extension + byte/WebP RIFF checks, `EVIDENCE_FILE_ACCEPT`, and single-keyed frozen upload command.
- `apps/web/src/features/return-evidence/evidence-api.ts:95` — strict 201 `AttachmentSingleResponse` decoder binding `data.mime_type === command.mimeType` (mismatch -> `unavailable`/uncertain).
- `apps/web/src/features/return-evidence/ReturnEvidencePanel.tsx:24` — widened file chooser and Vietnamese copy for PNG, JPEG, and WebP in the existing layout.
- `apps/web/src/tests/return-evidence-upload.test.ts:1` — unit tests for PNG/JPEG/WebP acceptance, extension/signature/WebP RIFF rejections, size/empty guards, and response MIME mismatch.

- `apps/web/src/features/return-evidence/evidence-delete-api.ts:1` — strict `DELETE /attachments/{id}` and `POST /attachments/bulk-delete` decoders, exact ID/partition validation, page-scoped selection and retryable failed-selection helpers.
- `apps/web/src/features/return-evidence/EvidenceDeleteDialog.tsx:1` — accessible confirmation dialog (`Sheet`) displaying selected count, file list, and irreversible impact before `confirm: true`.

- `apps/web/src/features/return-evidence/evidence-read-api.ts:1` — explicit `RETURN` query, strict 18-key decode (strips `storage_key`), RFC 5987 sanitized filename, verified binary download and blob cleanup.
- `apps/web/src/features/return-evidence/useReturnEvidenceRead.ts:1` — list/filter/pagination/detail/download hook with session and request abort isolation.
- `apps/web/src/features/return-evidence/ReturnEvidenceListPanel.tsx:1` — `SCR-RET-01` browse, metadata detail, and audited download states.
- `apps/web/src/app/page.tsx:542` — mounts `ReturnEvidenceListPanel` next to `ReturnEvidencePanel` on `/?view=returns`.

- `apps/api/src/attachments/attachments.controller.ts:41` handles the guarded upload.
- `apps/api/src/attachments/return-scope.ts:70` checks live return permissions and tenant-owned location references.
- `apps/api/src/attachments/claim-scope.ts:76` authorizes `CLAIM` uploads and scoped reads in a RepeatableRead snapshot (`claim:verify_submit`, tenant-only claim + shipment lookup, `orderScopes`/`orderOrigin`/`writable` location scope, SQL row-scope filter `claimAttachmentRowScopeWhere`, and single-row check `claimAttachmentRowInScope`).
- `apps/api/src/attachments/claim-attachments.controller.ts:1` exposes parent-scoped `GET /api/v1/claims/:claim_id/attachments`, `/:id`, and `/:id/download` behind `AttachmentsExceptionFilter` and shared `writeAttachmentDownloadResponse`.
- `apps/api/src/attachments/finding-attachments.controller.ts:1` exposes parent-scoped `GET /api/v1/findings/:finding_id/attachments`, `/:id`, and `/:id/download` behind `AttachmentsExceptionFilter`, `@RequirePermissions(CASE_PERMISSION, Permission.CLAIM_VERIFY_SUBMIT)`, and shared `writeAttachmentDownloadResponse`.
- `apps/api/src/attachments/discrepancy-upload-scope.ts:1` exports shared `authorizeDiscrepancyActor` and `resolveDiscrepancyOrigin` reused by both A2c5 discrepancy uploads and A3b2 finding attachment reads.
- `apps/api/src/attachments/claim-upload.unit.spec.ts:1`, `claim-upload.http.unit.spec.ts:1`, `claim-upload.supertest.spec.ts:1` — A2c1 unit, HTTP controller, and CI PostgreSQL Supertest coverage registered in `apps/api/test-manifest/142-attachment-claim-upload.txt`.
- `apps/api/src/attachments/claim-read.unit.spec.ts:1`, `claim-read.http.unit.spec.ts:1`, `claim-read.supertest.spec.ts:1` — A2c2 unit, HTTP controller, and CI PostgreSQL Supertest coverage registered in `apps/api/test-manifest/143-attachment-claim-read.txt`.
- `apps/api/src/attachments/upload-request.store.ts:96` reserves the merchant key and reads the stored result.
- `prisma/migrations/20261202000000_feat_com_06_return_upload/migration.sql:1` creates the two upload tables. The foundation migration supplies merchants, returns and audit logs.
- `apps/api/src/attachments/attachment-read.service.ts` lists, reads and downloads return evidence.
- `apps/api/src/attachments/return-scope.ts` holds the shared row scope rule (`rowInScope`, `scopeFilter`).
- `apps/api/src/storage/storage.service.ts` adds the bounded private `getObject` read.

## Inherited issues observed during the cut

- At `09b679eb:apps/api/src/attachments/attachments.service.ts:257`, a warehouse or branch code also enters a native UUID predicate. PostgreSQL can reject a non-UUID code before matching the code column. A1 fixes this for upload: `return-scope.ts` matches the id column only for a UUID.
- At `09b679eb:apps/api/src/attachments/attachments.dto.ts:837`, validation accepts a numeric string for retention. The upload passes the original value to Prisma’s integer field.
- At `09b679eb:apps/api/src/attachments/attachments.dto.ts:722`, the Node base64 decoder tolerates malformed characters. The PNG gate checks the signature and scans for embedded content, so a signature alone can pass.
- At `09b679eb:apps/api/src/main.ts:64`, Nest’s default 100 KB JSON parser rejected a large base64 request with 413 before the configured decoded-byte limit produced the application’s 400. A1 sets the JSON limit from `MAX_ATTACHMENT_SIZE_BYTES` in `main.ts` and the HTTP fixture.
- At `09b679eb:apps/api/src/attachments/attachments.service.ts:718`, an ambiguous database commit reply can trigger object deletion. A1 claims the pending intent before any compensation, keyed or not, and keeps the object when the claim fails.

Two A1 boundary changes also affect malformed or inconsistent inputs. A missing MIME type on the old head could reach an unconditional `.trim()` at `09b679eb:apps/api/src/attachments/attachments.dto.ts:776`. The PNG-only DTO returns validation fields. The return lookup also checks the linked shipment's merchant when deriving scope.

## Verification

A1 has twelve unit cases and two HTTP specs. A3 covers the read rules in `read.unit.spec.ts` and the authenticated routes in `attachment-read.supertest.spec.ts`. The HTTP specs require an injected test DATABASE_URL, configured private object storage and the A1 migration. The shared fixture checks isolation, object removal and tenant row cleanup in finally blocks (AC-25).

## Verify & RED

Slice A2d (2026-12-06) failed on the passive PDF and RETURN admission checks before implementation. The four parser and DTO checks and six format checks now pass. Seven native Nest/PostgreSQL and private-storage cases pass, including failure before any upload reservation, original bytes and checksum, idempotent replay and merchant isolation. API typecheck and focused Oxlint pass.

Slice A3b2 (2026-12-06, sole writer `agy02`, base `9dc7eddd2b09dba4784fee9a008fe59394af3a62`):

- Causal RED: `cd apps/api; bun test ./src/attachments/claim-read.unit.spec.ts` failed (`6 pass, 2 fail`, `TypeError: f.service.listFindingAttachments is not a function`) and `cd apps/api; bun test ./src/attachments/claim-read.http.unit.spec.ts` failed (`4 pass, 1 fail`, `expected 200 "OK", got 404 "Not Found"` on `GET /api/v1/findings/:finding_id/attachments`) before implementing A3b2.
- Causal GREEN & Regression: `cd apps/api; bun test` across all 14 attachment unit/Nest HTTP spec files (`69 pass, 0 fail`) and 6 finding-cases unit spec files (`45 pass, 0 fail`).
- Native Gates: `bun run contract:generate && bun run contract:check` (`283` endpoints, 0 drift); `bun run --cwd apps/api typecheck` (`tsgo --noEmit` + `tsgo -p tsconfig.spec.json` PASS); `bun run --cwd apps/api lint` (`oxlint`: 0 warnings, 0 errors across 1603 files); `bun run --cwd apps/api build` (PASS); `bun run format:check` (`14/14` changed Biome files PASS); `bun scripts/ai/check-no-hardcode.mjs` (PASS); `bun run lint:style-money` (`677` findings, `0` violations); `bun run test:specs` (0 failing); `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` (`ok: true, ready: true`); `git -c safe.directory=* diff --check` (PASS).
- Tests not run locally: `apps/api/src/attachments/claim-upload.supertest.spec.ts` (and other PostgreSQL/S3 supertest specs) are typechecked via `tsgo -p tsconfig.spec.json` and covered by existing manifest `apps/api/test-manifest/142-attachment-claim-upload.txt`, not executed locally because `DATABASE_URL` is absent in this Windows session; `bun run security:secrets` could not invoke `gitleaks` because the native `gitleaks` binary is not installed in PATH (targeted diff secret scan ran cleanly instead).

Slice A2c5: The discrepancy PNG test failed before DISCREPANCY was admitted. DTO coverage verifies strict UUIDs and keeps CSV limited to statements. Native PostgreSQL and object storage tests verify shop and branch denials, successful upload, replay, changed origin denial and legacy route isolation.

Slice B6 (2026-12-06):

- The Chromium case failed before the evidence region existed. It now loads evidence from the finding URL and clears names and controls if the download request gets a 403.
- The statement evidence interactions run against the shared list to preserve pagination, verified bytes and idempotent upload behavior.

Slice B4b (2026-12-06):

- Before B4b, the statement list offered no upload. Serial Chromium covers the exact request bytes, list refresh, uncertain-outcome replay, access refusal, and existing claim upload behavior. The production build was inspected at 1440 and 390 px.

Slice B4a (2026-12-06):

- The global search result already emitted the canonical statement URL, but Next had no route for it.
- The statement page uses a Next Link for the return to search. In the production fixture, Enter on the visible link reached `/search` at 1440×900 and 390×844. The focused header passed Axe A/AA with zero page overflow.
- Serial Chromium verifies paginated keyboard access, exact UTF-8 CSV bytes, clearance, retry after a mismatched response, and clearing previously displayed files on a 403. Production Next checks list and empty states at 1440 and 390, including keyboard download, with zero axe violations and document overflow.
Slice B7 (2026-12-06), AC-COM-06-47:

- Replay on the merged PDF slice passed the native Next production build, 12 serial Chromium read/delete cases and 10 focused read assertions, including rejection of a quarantine response for a different return reference.
- Captured 12 fresh production images at 1440×900 and 390×844. Whole-page Axe WCAG 2.1 A/AA passed on attachment settings. The evidence panel and confirmation passed on the returns dashboard. Both routes had zero horizontal overflow and passed keyboard confirmation, cancel focus return and single-write checks with synthetic API responses. Images are archived under `shipde-ops/shots/20261206-com06b7-production`. The separate returns scanner has an existing contrast follow-up.
- RED at `3bf33a399290bf323dc57fabfd8d294e6002f58e`: the metadata unit test received `uncleared` for a quarantined RETURN. GREEN: `bun test apps/web/src/tests/return-evidence-{read,delete,upload}.test.ts` (three explicit paths) passed 23 tests.
- The read and delete interaction specs ran serially with `playwright test -c playwright.interactions.config.ts --workers=1` in apps/web. All 12 passed, including keyboard cancel and focus return, exact confirmed POST, privilege revocation, omitted downloads, delete access, uncertain response refresh and stale-session confirmation. The dialog and evidence list passed axe. Web lint passed with four warnings outside this slice. UI audit against the A4b3 SHA checked four changed UI files with zero violations.
- Windows copyfile dependency installation failed in the long checkout path. Production verification used a short copy of the exact base with hash-checked changed web files and a frozen offline web install. Standard `next build` passed TypeScript and generated 100/100 pages. An exploratory webpack build in the worktree reported generated route type errors on existing pages.
- Captured and inspected eight `next start` screenshots with fixture-backed API responses. Both routes passed scoped axe and had zero horizontal overflow, console errors or page errors at 1440×900 and 390×844. Files are in `C:/Users/agy15/shipde-ops/shots/20261206-com06b7/{settings,returns}-{confirm,quarantined}-{1440,390}.png`. Live storage and database semantics are covered separately by AC-COM-06-46.

Slice B5 (2026-12-06):

- Shell permission assertion failed because the Cấu hình destination was missing. The assertion passes with both supported grants, and excludes the view-only shop grant. Five serial Chromium cases passed, including the settings route and the existing scoped evidence states.

Slice A2b2 (2026-12-06):

- RED: the known-good workbook did not pass the existing statement upload DTO. GREEN: the workbook is admitted for statement evidence, with archive inspection before storage. The native fixture exercises wrong scope, a truncated upload, idempotency and exact download bytes.

Slice A2b1 (2026-12-06, Codex):

- RED: the CSV unit case with a valid BOM and Vietnamese headers was rejected as an unsupported media type.
- The content gate reuses the CSV parser with strict quoting and a 50,000-record ceiling, and caps allocation using at most 1,000,000 comma bytes. Signed literal numbers remain valid. The stored bytes are untouched.

Slice A3b1 (2026-12-06):

- The scoped GET returned 404 before the controller was registered. With the routes wired into the attachment module, three native PostgreSQL and loopback object storage tests passed, covering the statement list, individual metadata, verified bytes and access audit, tenant and location boundaries, and existing CLAIM and RETURN upload behavior.
- The 18 focused attachment unit and Nest HTTP tests passed, along with API production and spec typechecks, changed TypeScript format and OpenAPI drift checks.

Slice A2c4 (2026-12-06):

- RED: the focused statement DTO test rejected a valid PNG before STATEMENT support was added.
- GREEN: native Nest/PostgreSQL with loopback S3 covers scoped image upload, stable replay, wrong account and branch, missing permission, location override, foreign tenant and legacy-route isolation.

Slice A2c2 (2026-12-06, sole writer `agy02`, base `3d44e579cd58c831ab64ee41b0d32b4990922b38`):

- Causal RED: `cd apps/api; bun test ./src/attachments/claim-read.unit.spec.ts` failed (`0 pass, 2 fail`, `TypeError: f.service.listClaimAttachments is not a function`) before implementing A2c2.
- Causal GREEN & Regression: `cd apps/api; bun test ./src/attachments/claim-read.unit.spec.ts ./src/attachments/claim-read.http.unit.spec.ts ./src/attachments/read.unit.spec.ts ./src/attachments/claim-upload.unit.spec.ts ./src/attachments/claim-upload.http.unit.spec.ts ./src/attachments/upload.unit.spec.ts ./src/attachments/upload-idempotency.unit.spec.ts ./src/attachments/evidence-formats.unit.spec.ts ./src/attachments/png-validation.unit.spec.ts ./src/attachments/attachment-delete.unit.spec.ts ./src/attachments/attachment-bulk-delete.unit.spec.ts ./src/attachments/attachment-retention.unit.spec.ts ./src/claim-evidence/claim-evidence.unit.spec.ts ./src/claim-tracking/claim-tracking-read.unit.spec.ts` (`67 pass, 0 fail` across 14 files, including combinatorial SQL-vs-single-row scope parity, `search:tenant_wide` non-bypass, PNG/JPEG/WebP audited downloads, clearance/integrity/owner/storage conservation, safe canonical errors, and preserved RETURN and CLM-02/CLM-04 behavior).
- Targeted Native Gates: `bun run contract:generate && bun run contract:check` (`276` endpoints, 0 drift); `bun run --cwd apps/api typecheck` (`tsgo --noEmit` + `tsgo -p tsconfig.spec.json` PASS); `bun run --cwd apps/api lint` (`oxlint`: 0 warnings, 0 errors across 1589 files); `bun run --cwd apps/api build` (PASS); `bun run format:check` (`11/11` changed Biome files PASS); `bun scripts/ai/check-no-hardcode.mjs` (PASS); `bun run lint:style-money` (`677` findings, `0` violations); `bun run test:specs` (`185/209` matrices valid, `0` failing); `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` (`ok: true`, `ready: true`); `git -c safe.directory=* diff --check` (PASS).
- Residual limits: `claim-read.supertest.spec.ts` is typechecked (`tsgo -p tsconfig.spec.json`) and registered in `apps/api/test-manifest/143-attachment-claim-read.txt`, but not executed against live PostgreSQL/S3 locally because `DATABASE_URL` is absent in this Windows session (no WSL/Docker used); `gitleaks` native CLI is not installed in PATH, so a targeted diff secret-pattern check was run instead.

Slice B1b (2026-12-06, sole writer `agy02`, base `14b6ac628aaa2f14c81115484eb314f516051b6c`):

- Causal RED: `cd apps/web; bun test ./src/tests/return-evidence-upload.test.ts` failed (`1 pass, 3 fail`, `expected hop-rach.jpg (image/jpeg) to be accepted, got {"problem":"not_png"}`) before implementing B1b.
- Layer 1 (Unit, TS, Lint, Format, UI Audit, Spec/Work-Item Gates): `cd apps/web; bun test ./src/tests/return-evidence-upload.test.ts ./src/tests/return-evidence-read.test.ts ./src/tests/return-evidence-delete.test.ts` (`21 pass, 0 fail`); `bun run --cwd apps/web typecheck` (`tsgo --noEmit` PASS); `bun run --cwd apps/web lint` (`0 errors`, 3 pre-existing warnings); `bun run format:check` (`12/12` changed files PASS); `bun scripts/ai/check-no-hardcode.mjs` (PASS); `bun C:/ShipDeWorker/npm/ui-audit.mjs . 14b6ac628aaa2f14c81115484eb314f516051b6c` (`3` changed files, `0` UI craft issues, `style-money=PASS`); `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` (`ok: true`); `bun run test:specs` (`0 failing`).
- Layer 2 (Serial Playwright + axe): `bunx --cwd apps/web playwright test -c playwright.interactions.config.ts e2e/return-evidence.interactions.spec.ts e2e/return-evidence-session.interactions.spec.ts e2e/return-evidence-read.interactions.spec.ts e2e/return-evidence-delete.interactions.spec.ts --workers=1` (`17 passed, 0 failed, 0 skipped`, `0` `axe-core` WCAG 2.1 AA violations on desktop and mobile; covers `AC-COM-06-29` JPEG/WebP acceptance, mismatched extension & WebP RIFF/chunk/PDF rejection before API, response MIME mismatch held as uncertain with identical-key retry, plus all preserved B1/B2a/B2b suites).
- Layer 3 (Production Build + 1440/390 Visual): `bun run --cwd apps/web build` PASS (`77/77` routes); visually inspected production `next start` `/?view=returns` screenshots at `C:\Users\agy02\shipde-ops\shots\20261206-com06b1b\{upload,page,reject,uncertain}-{desktop-1440x900,mobile-390x844}.png` (`overflowX=0`, `unlabeledButtonsInPanel=0`, `0` console/page errors, `0` `axe-core` WCAG 2.1 AA violations).
- Residual gaps: stubbed API transport in web interaction/visual checks (live PostgreSQL + S3 PNG/JPEG/WebP upload validation is verified by merged API PR #954).

Slice B2b (2026-12-06, sole writer `agy02`, base `ed261f897e74171d1934a29e1cf0303dae108875`):

- Causal RED: `bun test ./apps/web/src/tests/return-evidence-delete.test.ts` failed (`0 pass, 1 fail`, `Cannot find module '../features/return-evidence/evidence-delete-api'`) before implementing B2b.
- Layer 1 (Unit, Lint, Typecheck, Format, UI Audit, Spec/Work-Item Gates): `bun test ./apps/web/src/tests/return-evidence-delete.test.ts ./apps/web/src/tests/return-evidence-read.test.ts` (`17 pass, 0 fail`); `bun run --cwd apps/web typecheck` (`tsgo --noEmit` PASS); `bun run --cwd apps/web lint` (`0 errors`, 3 pre-existing warnings); `bun run format:check` (`11/11` changed files PASS); `bun scripts/ai/check-no-hardcode.mjs` (PASS); `bun C:/ShipDeWorker/npm/ui-audit.mjs . ed261f897e74171d1934a29e1cf0303dae108875` (`4` changed files, `0` UI craft issues, `style-money=PASS`); `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` (`ok: true`); `bun run test:specs` (`gated 1 changed, 0 failing`).
- Layer 2 (Serial Playwright + axe): `bunx --cwd apps/web playwright test -c playwright.interactions.config.ts e2e/return-evidence.interactions.spec.ts e2e/return-evidence-session.interactions.spec.ts e2e/return-evidence-read.interactions.spec.ts e2e/return-evidence-delete.interactions.spec.ts --workers=1` (`16 passed, 0 failed, 0 skipped`, `0` `axe-core` WCAG 2.1 AA violations on desktop and mobile; covers single/bulk cancel & confirm, partial failure with applicable failed-selection retention, unknown transport reconciliation lock, stale session abort, plus preserved B1 upload and B2a browse/download).
- Layer 3 (Production Build + 1440/390 Visual): `bun run --cwd apps/web build` PASS (`77/77` routes); visually inspected production `next start` `/?view=returns` screenshots at `C:\Users\agy02\shipde-ops\shots\20261206-com06b2b\{confirm,result}-{desktop-1440x900,mobile-390x844}.png` (`overflowX=0`, `unlabeledButtonsInPanel=0`, `0` console/page errors; visual polish pass fixed mobile button wrapping, long filename stacking, and sticky-header scroll margin on focused feedback banners).
- Residual gaps: stubbed API transport in web interaction/visual checks (live PostgreSQL + S3 single/bulk delete persistence is verified by merged API PRs #1071 and #1075).

Slice B2a (2026-12-05, sole writer `agy02`, base `493a3b25b5e657cf82bb94e893ea4b570bf81a43`):

- Causal RED: `bun test ./src/tests/return-evidence-read.test.ts` failed (`0 pass, 1 fail`, `Cannot find module '../features/return-evidence/evidence-read-api'`) before implementing B2a.
- Layer 1 (Unit, Lint, Typecheck, Format, UI Audit): `bun test ./src/tests/return-evidence-read.test.ts` (`8 pass, 0 fail`); `bun run --cwd apps/web lint` (`0 errors`, 3 pre-existing warnings); `bun run --cwd apps/web typecheck` (`tsgo --noEmit` PASS); `bun run format:check` (7/7 changed files PASS); `bun scripts/ai/check-no-hardcode.mjs` (PASS); `node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` (`ok: true`); `bun run test:specs` (0 failing); `bun C:/ShipDeWorker/npm/ui-audit.mjs .` (`style-money=PASS`, 0 findings in all B2a files; 4 pre-existing `✓`/`✕` lines in untouched sections of `apps/web/src/app/page.tsx`).
- Layer 2 (Serial Playwright + axe): `bunx playwright test -c playwright.interactions.config.ts e2e/return-evidence.interactions.spec.ts e2e/return-evidence-session.interactions.spec.ts e2e/return-evidence-read.interactions.spec.ts --workers=1` (`12 passed, 0 failed, 0 skipped`, 0 `axe-core` WCAG 2.1 AA violations on desktop and mobile).
- Layer 3 (Production Build + 1440/390 Visual): `bun run --cwd apps/web build` PASS (77/77 routes); visually inspected production `next start` `/?view=returns` screenshots at `C:\Users\agy02\shipde-ops\shots\20261205-com06b2a\{desktop-1440x900,mobile-390x844}.png` (`overflowX=0`, `unlabeledButtonsInPanel=0`, 0 console/page errors).
- Residual gaps: stubbed API transport (no live PostgreSQL/S3 in this UI slice); `gitleaks` and `python` binaries are not installed in this Windows account PATH.

A3 adds routes that do not exist on the starting head: `GET /api/v1/attachments`, `/:id` and `/:id/download` answered 404 there. The read specs fail at import there because `attachment-read.service.ts` is missing.

A1 evidence: from `apps/api`, the two BR-IDEM-02 cases failed against `09b679eb`. An identical retry produced a different attachment ID and object key. Changing only the filename produced a second success. Review repairs on `5f7bd72f` added three cases that failed before the source change. A scratch Nest probe answered 413 for a 109 KB JSON body without `useBodyParser` and 201 with it.

Round 1 repair, RED on `dceb75c9` sources and GREEN after the change (each check run against both):

- Snapshot: the read fixture exposes rows only on the RepeatableRead transaction client and checks that permissions are read through it. Five read cases failed against the old service; all six pass.
- Filter: a scratch probe of `AttachmentsExceptionFilter` (not committed) failed five checks against the old filter: echoed `Unexpected token 'secret'`, passed `{ error: null, debug: 'leak' }` through, answered a plain 5xx with 500 and no log, wrote no log line for a driver error, and kept an undefined `next_action` key. All five pass after the change, including the class-name-only log with a withheld non-UUID correlation id.
- Padded id: with only `read-query.ts` reverted, the AC-23 case `get(' <uuid>')` returned 404 instead of 400; it passes after the change.
- OpenAPI: a scratch check reported 500 and 503 missing on list and metadata and 500 missing on upload; it passes after the change.

```powershell
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/attachments/read.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/attachments/upload-idempotency.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/attachments/upload.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/attachments/png-validation.unit.spec.ts
pnpm.cmd exec tsc --noEmit -p tsconfig.json
pnpm.cmd exec eslint src/attachments src/storage
```

From the repository root:

```powershell
pnpm.cmd contract:generate
pnpm.cmd contract:check
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-COM-06 --file docs/product-spec/work-items/FEAT-COM-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check
```

## Review inventory

Slice A3 diff against `80c3feec`. Line counts are whole files at writer handoff, including imports and blank lines. A dagger marks a new file. Paths starting with `attachments/` are under `apps/api/src/`.

| File | Lines | Scope |
| --- | ---: | --- |
| `apps/api/package.json` | 42 | Runs the two A3 specs |
| `attachments/attachment-read.service.ts` † | 181 | List, metadata and audited download |
| `attachments/attachment-read.supertest.spec.ts` † | 125 | 07 through 14, read cases of 22 through 24 |
| `attachments/attachments.controller.ts` | 147 | Three guarded GET routes |
| `attachments/attachments-exception.filter.ts` † | 112 | Strict canonical envelope with `meta.correlation_id`, class-name-only 5xx log (23) |
| `attachments/attachments.dto.ts` | 259 | Header-safe file name, RFC 5987 `Content-Disposition`, upload route paths |
| `attachments/upload-errors.supertest.spec.ts` | 51 | Malformed JSON carries `meta.correlation_id` (05, 23) |
| `apps/api/src/imports/import-body-parser.ts` | 92 | Bounded JSON reader shared with the attachment upload route |
| `apps/api/src/main.ts` | 112 | Registers the attachment upload reader |
| `attachments/attachments.module.ts` | 27 | Registers the read service |
| `attachments/attachments.service.ts` | 181 | Renamed audit helper, lowercase UUID return reference |
| `attachments/read-query.ts` † | 54 | List query and id validation (23) |
| `attachments/read.unit-support.ts` † | 109 | In-memory read fixture |
| `attachments/read.unit.spec.ts` † | 127 | 07 through 14, read cases of 22 through 24 |
| `attachments/return-scope.ts` | 174 | Shared row scope rule |
| `attachments/upload-audit.ts` | 93 | Audit action parameter for `ATTACHMENT_ACCESSED` |
| `attachments/upload.supertest-support.ts` | 217 | Exposes the owner token |
| `apps/api/src/storage/storage.service.ts` | 202 | Bounded private read of the configured bucket |
| `docs/product-spec/contracts/openapi.yaml` | 6804 | Read HTTP contract |
| `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv` | 351 | Branch |
| `docs/product-spec/work-items/FEAT-COM-06.md` | 199 | Scope, decisions and verification |
| `packages/contracts/src/index.ts` | 2087 | Exports the list response type |
| `packages/contracts/src/openapi.ts` | 6802 | Generated API types |

### Follow-up receipt (2026-12-08)

- `2026-12-08` (`fix/feat-com-06-commit-scope-recheck`): Re-validated actor permissions and warehouse/branch scope inside the commit transaction for `RETURN` and `CLAIM` attachment uploads (matching `STATEMENT`/`DISCREPANCY`), ensuring mid-upload revocation rolls back and deletes the uploaded object, with unit test coverage in `upload.unit.spec.ts` and `claim-upload.unit.spec.ts`.

## Rejected evidence fields (2026-12-09)

On the upload form an empty or invalid return code now marks that input `aria-invalid`, and a missing or rejected file marks the file input; the message is tied to the field through `aria-describedby` and the field receives focus. In the evidence list an over-long filter code marks the filter invalid and focuses it on every submit, and no request is sent. `apps/web/e2e/return-evidence.interactions.spec.ts` and `apps/web/e2e/return-evidence-read.interactions.spec.ts` assert the marked, focused field. Upload, list and delete requests are unchanged.

## List filter URL verification

On `/settings/attachments` the applied evidence list filter ("Lọc theo mã vận đơn hoặc mã hồ sơ hàng hoàn") is now kept in the address as `return_ref`. Opening a filtered address fills the filter and sends one scoped list read from page 1; an invalid code falls back to the full list and unrelated parameters are kept. Each accepted "Tra cứu" and "Xóa lọc" adds one history entry, so browser Back and Forward restore the previous filter and read the list again from page 1. A rejected filter stays local and is not written to the address. "Mã vận đơn hoặc mã hồ sơ hàng hoàn" on the upload form is a form field, not a list filter, so it is not synced. `apps/web/e2e/return-evidence-url-filter.interactions.spec.ts` failed on the base (the filter stayed empty after opening `?return_ref=GHN123456`) and passed after the fix, as did the existing read, upload, delete and session cases. Typecheck, targeted lint and format passed.
