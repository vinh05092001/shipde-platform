# FEAT-RATE-01 — Keep the shop's carrier contract as a private, citable source document

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-01` |
| Feature ID | `FEAT-RATE-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 81, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 also uses merged RBAC (`FEAT-RBAC-01/02`), sessions, private storage (`FEAT-COM-06` attachments) and carrier accounts (`carrier_accounts` table). |
| Assigned author | `CLAUDE` (Plan + Slice A1); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Contracts are Confidential data. A leak across shops or carrier-account grants exposes negotiated prices; an untrusted stored key could read or delete another shop's object. |
| Allowed paths | Slice B: `apps/web/src/features/rate-contracts/**`, `apps/web/src/app/reconciliation/rates/documents/**`, `apps/web/src/tests/rate-contracts.test.ts`, `apps/web/src/tests/rate-contract-detail-api.test.ts`, `apps/web/e2e/rate-contracts.interactions.spec.ts`, `apps/web/e2e/rate-contract-detail.interactions.spec.ts`, this Work Item, its register row and its traceability row. A1 (merged): `apps/api/src/rate-contracts/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/cors.ts`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261203124400_feat_rate_01_contract_documents/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-rate-01-b2-document-detail-ui` |
| Pull Request | A1 merged. Slice B pending; proposed title `[FEAT-RATE-01] Slice B: private rate contract source documents UI (SCR-RATE-01)`. |

## Business outcome

A rate author stores the shop's actual signed carrier contract once, privately, against the carrier account it prices, with its version label and effective dates. Later rate rules (FEAT-RATE-02) cite this document by page and clause, so a reviewer can trace every structured rate back to the signed source. [Feature catalog §8](../docs/01-product/MASTER-FEATURE-CATALOG.md#8-rate-policy-and-import-governance)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RATE-01: private source files with page/clause references. FEAT-RATE-02..05 own structured rules, maker-checker, effective selection and simulator. |
| [Actors](../docs/01-product/ACTORS-PERSONAS.md) and [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | RATE_AUTHOR and RATE_REVIEWER work on contract documents. "View contract rates" and "Author rate/policy" are distinct grants (`reconciliation:view_contract_rates`, `reconciliation:author_rate_policy`). |
| [UC-RATE-01](../docs/02-business/USE-CASES.md) and [BR-RATE-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | The flow starts with "upload source". Only approved rules can declare a charge wrong; a draft source document has no pricing effect. |
| [SCR-RATE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | "Source documents" tab; every rule shows source page/clause. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md), [schema.dbml](../docs/04-data/schema.dbml), [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | ContractDocument entity; RateContractVersion keyed by carrier account with version and effective dates; `RateRule.source_clause` is page/clause evidence; contracts/rates are Confidential. |
| [Security and NFR](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Private object storage with short-lived authorized downloads; file type, size and malware validation; private staging. |
| [Vertical slice plan, Slice 7](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | "Contract source/private files" is the first deliverable of the rate slice. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md), [OpenAPI](../contracts/openapi.yaml), [retry policy](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Session-derived tenant, canonical errors with correlation, Idempotency-Key on commands. |

## Preconditions and dependencies

Carrier accounts exist per shop (`carrier_accounts`, unique `(merchant_id, id)`). The private S3 `StorageService` and the attachment orphan ledger (`attachment_orphan_cleanups`) are merged. No ContractDocument table, route or screen exists (inventory: `ABSENT`).

## Decisions and clarification markers

Decided by the author (Claude) under the Operator's standing authorization; the Operator or reviewer may override.

1. **D1 — Slice split.** A1 is register + list + read of one PDF per document with metadata. Page/clause references are FEAT-RATE-02's `source_clause` on a rule, so A2 adds the authorized short-lived download (needed to verify a citation) and B adds the SCR-RATE-01 "Source documents" tab. Status transitions beyond DRAFT belong to FEAT-RATE-03.
2. **D2 — Audience and scope.** GET requires `reconciliation:view_contract_rates`; POST requires `reconciliation:author_rate_policy` (both via `PermissionsGuard`). Rows are additionally filtered by carrier account: owners (system OWNER without custom role) see all; others see `carrier_account_scopes` (`*` = all). An empty grant list returns nothing. Foreign, missing and out-of-scope IDs share one 404.
3. **D3 — Object key.** `merchants/{merchant_id}/rate-contracts/{document_id}/{sha256[0:16]}.pdf`. No user-controlled name enters the key. Stored bucket/key are trusted only when the bucket is the configured one and the key is inside the tenant prefix without `..` (`ownsObject`); bucket and key never leave the API.
4. **D4 — File type and size.** PDF only, sent as base64 JSON like attachments. MIME is derived from the `%PDF-` signature, not the client. Size limit reuses `MAX_ATTACHMENT_SIZE_BYTES` (default 10 MB), which already sizes the JSON body parser. Optional `checksum_sha256` must match.
5. **D5 — Malware gate.** Active PDF content (`/JavaScript`, `/Launch`, `/EmbeddedFile`, `/RichMedia`) is refused before storage. Accepted files record `scan_status = HEURISTIC_PASSED`; A2's download must stay blocked until a trusted AV clearance exists, as for attachments.
6. **D6 — Storage consistency.** Reuse the attachment orphan ledger: a PENDING row (reason `RATE_CONTRACT_UPLOAD`) commits before the S3 write. Exactly one side owns the object, decided by a conditional update of that row: the document transaction must move it PENDING → DONE (one row, else it rolls back), and cleanup after a failed write or a failed or unacknowledged commit must first claim it PENDING → ORPHANED. Only the claimant deletes the object (prefix-checked) and then marks DONE; a delete failure leaves ORPHANED. A lost claim means the commit won, so the object is kept and the document returned. If the claim cannot run, the object stays under its PENDING row. No new storage code or sweeper.
7. **D7 — Idempotency and conflicts.** Idempotency-Key (16–128 printable) is required. Key + body fingerprint unique per shop; the fingerprint hashes the raw NFC file name, untrimmed and unsanitized (only the stored display name is trimmed and sanitized). The replay checks the actor's account scope before the fingerprint, so an out-of-scope key returns the same 404 as a fresh one. Replay returns 200 with the stored document, a changed body 409 `IDEMPOTENCY_CONFLICT`. Version label unique per carrier account (409 `CONTRACT_VERSION_EXISTS`); a taken version first re-checks the key, so a concurrent identical request replays instead of conflicting. Errors list field names only, never values or bytes.
8. **D8 — Errors and audit.** Module filter catches everything: HTTP errors keep their canonical body; anything else becomes 500 `INTERNAL_ERROR` without detail. Every error carries `meta.correlation_id` equal to the response header; a route-scoped reader reads every POST body on the register route before the global parsers: gzip, deflate and br are inflated as before with the size cap on decoded bytes; another media type, another Content-Encoding or malformed JSON is 400 `VALIDATION_ERROR` (field `body`), oversized is 413 `PAYLOAD_TOO_LARGE`, both with the same envelope. CORS allows the `Idempotency-Key` request header so the web origin can register. One masked AuditLog row `RATE_CONTRACT_DOCUMENT_REGISTERED` (account, version, dates, status, size, checksum; no title or file name; only the free-text version is masked, so dates stay exact) commits with the document, reason `correlation_id:<id>`.

## Author boundary and scope

In scope: the three routes, the `rate_contract_documents` table, OpenAPI and generated types, A1 tests. Out of scope: download, page/clause citations, delete/archive, status transitions, rate rules, the web screen, trusted AV integration and an orphan sweeper.

## Business rules and edge cases

- Tenant comes only from the session; every query has `merchant_id` with the entity ID. The carrier account must belong to the shop and be in the actor's account scope.
- `effective_from` is required; `effective_to` is optional, inclusive and not before `effective_from`; both are real calendar dates. Overlap between versions is FEAT-RATE-04's rule for approved versions, not enforced for drafts.
- Title ≤ 200 and version ≤ 32 characters, no control characters; unknown body fields are rejected (a client cannot supply `storage_key`).
- A replay re-checks the actor's current account scope before returning the stored document.

## API, event and data impact

`POST /api/v1/rate-contract-documents` (201 created, 200 replay), `GET /api/v1/rate-contract-documents?page&page_size&carrier_account_id`, `GET /api/v1/rate-contract-documents/{id}`. Closed response DTO: id, carrier account, title, version, dates, status `DRAFT`, file (name, MIME, size, checksum, scan status), uploader ID, created time. New table `rate_contract_documents` with FK `(merchant_id, carrier_account_id)` → `carrier_accounts(merchant_id, id)`, unique `(merchant_id, idempotency_key)` and `(merchant_id, carrier_account_id, version)`, index `(merchant_id, created_at)`. Additive migration only. No outbox event.

## WHERE (key files)

- `apps/api/src/rate-contracts/rate-contracts.controller.ts:37` — routes, guards, filter.
- `apps/api/src/rate-contracts/rate-contracts.service.ts:55` — account scope; `:123` register; `:93` replay; `:115` committed-row return after a lost cleanup claim.
- `apps/api/src/rate-contracts/rate-contract-input.ts:54` — PDF validation; `:80` body validation and fingerprint.
- `apps/api/src/rate-contracts/rate-contract-body-parser.ts:62` — route-scoped body reader (inflation, canonical 400/413).
- `apps/api/src/rate-contracts/rate-contract-file.ts:14` — tenant-prefix trust check; `:22` orphan-ledger reservation; `:48` claim-then-delete cleanup.
- `apps/api/src/rate-contracts/rate-contracts-exception.filter.ts:10` — catch-all canonical envelope.
- `prisma/schema.prisma:801` — model. `docs/product-spec/contracts/openapi.yaml:2576` — routes.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-01-01 | A1. Owner registers a PDF for an own carrier account, then reads it by ID and list. | 201 DRAFT with file metadata and no storage key; object under the tenant prefix; masked audit row with the request correlation; GET and list return the same DTO. | integration, HTTP + PostgreSQL |
| AC-RATE-01-02 | A1. Same key and body twice; same key with a changed body; a new key reusing the version label. | Replay 200 with the same document; 409 IDEMPOTENCY_CONFLICT; 409 CONTRACT_VERSION_EXISTS; exactly one row. | integration, HTTP + PostgreSQL |
| AC-RATE-01-03 | A1. Non-PDF bytes, active PDF content, end before start, impossible date, unknown field, bad or missing key. | 400 VALIDATION_ERROR listing field names with correlation; no object and no row stored. | integration, table-driven HTTP |
| AC-RATE-01-04 | A1. No session; a role without the view grant; a viewer without the author grant posts. | 401 UNAUTHENTICATED; 403 FORBIDDEN on all three routes; viewer reads but cannot register. All bodies carry meta.correlation_id. | integration, HTTP |
| AC-RATE-01-05 | A1. Shop B reads and lists A's document and posts with A's account; a reader scoped to one account or to none. | Same 404 for foreign IDs and accounts, empty foreign list, no B row; scoped reader sees only the granted account; empty scope sees nothing. | integration, HTTP + PostgreSQL |
| AC-RATE-01-06 | A1. Private storage write fails during registration. | 503 STORAGE_UNAVAILABLE, retryable; no document row; the ledger reservation is no longer PENDING. | integration, HTTP + PostgreSQL |
| AC-RATE-01-07 | A1. An unexpected non-HTTP error reaches the module filter. | 500 INTERNAL_ERROR with meta.correlation_id equal to the header; the error message never appears in the body. | unit, filter |
| AC-RATE-01-08 | A1. A stored key from another tenant, another bucket, another module or with a traversal segment. | ownsObject accepts only this tenant's rate-contracts prefix in the configured bucket. | unit, storage trust |
| AC-RATE-01-09 | Slice B. Rate author opens `/reconciliation/rates/documents`, inspects scoped PDF contract documents, and registers a new `%PDF-` contract with `Idempotency-Key`, title, version, and effective dates. | `GET /api/v1/rate-contract-documents` renders metadata without any storage key; `POST /api/v1/rate-contract-documents` sends `Idempotency-Key` + base64 PDF and refreshes the list; passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-RATE-01-10 | Slice B. Non-PDF file rejected client-side, `409 CONTRACT_VERSION_EXISTS`, `403` missing permission, `503` storage retry, and `401` expired session. | Invalid PDF signature shows inline alert; `409` displays a safe Vietnamese warning with correlation ID without raw server text; `403` renders `ForbiddenPanel`; `401` ends session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |
| AC-RATE-01-11 | Slice B2. Reader opens `/reconciliation/rates/documents/[id]` (`GET /api/v1/rate-contract-documents/{id}`), inspects full metadata, SHA-256 checksum, and `HEURISTIC_PASSED` status, or encounters 404/403/401. | Strict closed decoding verifies matching document ID with no storage key leak; renders metadata, checksum, scan badge, and D5 download-gate note; 404/403/401 render safe fixed Vietnamese panels without echoing raw server text; passes axe 0 violations. | unit + Playwright Chromium + axe |

## UI states

Slice B (`/reconciliation/rates/documents`, SCR-RATE-01 "Source documents" tab): lists private PDF documents per carrier account with version, effective date range, file size, SHA-256 checksum prefix, status (`DRAFT`), and scan status (`HEURISTIC_PASSED`); upload form validates `%PDF-` signature, <= 10 MB size, and date range client-side and sends a per-draft `Idempotency-Key`; full empty, loading, forbidden, conflict, and storage-retry states with correlation IDs.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Register and read (merged) | AC-RATE-01-01…08. |
| A2 — Authorized download | Short-lived download gated by scope and AV clearance, audited; reuse `StorageService`. |
| B — Source documents tab (merged, #1067) | SCR-RATE-01 `/reconciliation/rates/documents` consuming A1 list/register with accessible states (AC-RATE-01-09…10). |
| B2 — Contract document detail screen (this branch) | SCR-RATE-01 `/reconciliation/rates/documents/[id]` consuming `GET /api/v1/rate-contract-documents/{id}` with strict closed decoding, SHA-256 & scan status display, safe 404/403/401 panels, unit tests and Playwright + axe spec (AC-RATE-01-11). |

- [x] T01 — Decide D1–D8 and write the A1 matrix.
- [x] T02 — Implement routes, scope, storage reuse, contract and tests.
- [x] T03 — Isolated Docker gate ran the supertests and A1 merged.
- [x] T04 — Slice B: implement `/reconciliation/rates/documents` UI (`rate-contracts-api.ts`, `RateContractDocumentsPanel.tsx`, `app/reconciliation/rates/documents/page.tsx`), unit tests (`rate-contracts.test.ts`), and Playwright Chromium + axe suite (`rate-contracts.interactions.spec.ts`).

## Constitution check

- [x] Every query is tenant-scoped from the session and filtered by carrier-account grants; empty scope denies.
- [x] SessionGuard + PermissionsGuard on every route; cross-tenant negative test per route.
- [x] Audit metadata is an allow-listed, masked projection; errors carry field names only.
- [x] No monetary calculation; a draft has no pricing effect.

## Verify & RED

Writer receipt, 2026-12-02:

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-contracts/rate-contracts.unit.spec.ts
```

RED: with the filter treating any `Error` as HTTP and with the `..` check removed from `ownsObject`, both tests failed (0/2). GREEN: 2/2 pass. The supertests (AC-01…06) were written but not run locally (no private database by rule); the controller runs them in the isolated Docker gate.

Slice B (AC-RATE-01-09…10): `apps/web/src/tests/rate-contracts.test.ts` verifies `%PDF-` signature detection, base64 encoding, and closed-schema `RateContractDocument` decoding (rejecting `storage_key` leaks); `apps/web/e2e/rate-contracts.interactions.spec.ts` verifies list + PDF upload with `Idempotency-Key` + refresh + axe 0 violations, `409 CONTRACT_VERSION_EXISTS` safe banner, `403 ForbiddenPanel`, and `401` session end.

Slice B2 (AC-RATE-01-11): `apps/web/src/tests/rate-contract-detail-api.test.ts` and `apps/web/e2e/rate-contract-detail.interactions.spec.ts` verify `GET /api/v1/rate-contract-documents/{id}` detail rendering, SHA-256 checksum & `HEURISTIC_PASSED` badge, 404/403/401 safe panels with zero raw server-text echo, and 0 axe violations.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RATE-01 --file docs/product-spec/work-items/FEAT-RATE-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-contracts/rate-contracts.unit.spec.ts src/rate-contracts/rate-contracts.supertest.spec.ts
pnpm lint && pnpm format:check && pnpm typecheck
git diff --check origin/main...HEAD
```

## Residual limitations

No sweeper processes ORPHANED ledger rows yet (shared with attachments). Active-content detection is a heuristic over uncompressed bytes; trusted AV is required before any download.

- **Document detail follow-up (2026-12-10).** The detail route uses the shared page header, separate metadata and PDF cards, and Vietnamese draft and scan badges.
- Document, account, uploader and support references move behind “Chi tiết kỹ thuật”. The full checksum stays visible, and preliminary screening does not enable PDF download.
- The detail interaction suite covers desktop and 390 px, keyboard disclosure, metadata, safe error recovery and axe. List, registration, API payloads and permissions are unchanged.
