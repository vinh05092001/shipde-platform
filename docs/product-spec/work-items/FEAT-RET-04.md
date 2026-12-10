# FEAT-RET-04 — Warehouse staff capture direct evidence of a returned parcel

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RET-04` |
| Feature ID | `FEAT-RET-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 78, S06, Returns |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reuses the merged `FEAT-COM-06` Slice A1 return upload (#708: private object storage, server SHA-256, idempotency, rollback), sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` scopes), `lockAndAuthorizeActor`, the audit correlation rule (#787) and the foundation `return_records` table. Does not need the unmerged FEAT-RET-01/02 branches: branched from `origin/main` `5a152e47`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B direct evidence capture & list UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. Direct evidence backs the return issue case and the carrier claim (FEAT-RET-06, FEAT-CLM). Evidence that names the wrong waybill, actor or time, that can be altered after capture, or that is linked to another shop's or warehouse's return weakens or corrupts a claim. No money moves and no carrier is called. |
| Allowed paths | `apps/api/src/return-evidence/**`, `apps/api/src/attachments/attachments.service.ts` (optional in-transaction `link` hook only), `apps/api/src/attachments/upload.supertest-support.ts` (exposes the owner token), `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts` (registration only), `apps/api/test-manifest/1190-return-direct-evidence.txt`, `prisma/schema.prisma` (`ReturnDirectEvidence` and its back-relations), `prisma/migrations/20261204091500_feat_ret_04_direct_evidence/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2 adds `apps/api/test-manifest/1191-return-direct-evidence-read.txt` and adapts `apps/api/src/attachments/return-scope.ts` and `apps/api/src/return-issues/return-issue-access.ts` so this read can reuse the same checks in its transaction; it changes no migration, no schema and no `app.module.ts` line. Slice B adds `apps/web/src/features/return-direct-evidence/**`, `apps/web/src/app/returns/[id]/direct-evidence/page.tsx`, `apps/web/src/tests/return-direct-evidence.test.ts`, and `apps/web/e2e/return-direct-evidence.interactions.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-ret-04-b-direct-evidence-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery`, from `origin/main` `12e3f47e4`. |
| Pull Request | A1: #858 (merged). A2: merged (`feat/feat-ret-04-a2`). B: pending, proposed title `[FEAT-RET-04] Slice B: return direct evidence capture and audited list UI (/returns/[id]/direct-evidence)`. |

## Business outcome

While receiving a returned parcel, the warehouse operator photographs it and sends the photo. Ship Dễ keeps the original bytes privately and records, for that return, the waybill, who captured it, when the server received it and the SHA-256 of the stored bytes. None of these four facts comes from the device, so the evidence holds up in an issue case or a carrier claim. A resend from a flaky connection returns the same evidence instead of a second copy. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RET-01 Return receiving](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-04 Direct evidence capture: original media, server time, actor, waybill and checksum. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-RET-01: scan → validate → checklist → direct evidence → issue case → confirm; evidence metadata immutable. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Return scenario: direct evidence is linked to actor, server time, waybill and original hash. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Evidence.sha256` (integrity after ingestion), `Evidence.server_captured_at` (direct capture evidence); evidence media is Restricted. |
| [ADR](../docs/06-architecture/ADR.md) | ADR-005 private object storage for evidence; ADR-007 immutable evidence, raw evidence never overwritten. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Receive return/evidence (Owner A, Warehouse A). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-IDEM-02 replay and conflict (as applied by FEAT-COM-06). |
| [FEAT-COM-06](FEAT-COM-06.md) | BR-COM06-02 server SHA-256 and client checksum match; Slice A1 upload pipeline reused unchanged. |

## Preconditions and dependencies

A return is a `return_records` row of the shop; its `tracking_code` is the waybill. The upload path, PNG content gate, size limit, storage, key reservation, rollback and the return scope rule (`apps/api/src/attachments/return-scope.ts`) come from FEAT-COM-06 A1 on main.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is the capture command, on the COM-06 upload.** `POST /api/v1/returns/{return_id}/direct-evidence` (operation `captureReturnDirectEvidence`), `return_id` being the return record UUID. The bytes go through `AttachmentsService.uploadAttachment` unchanged; the only change to COM-06 is an optional `link` callback that runs inside its commit transaction, after its own audit. The evidence row and its audit therefore commit or roll back with the attachment, and a failed link deletes the stored object through the COM-06 rollback. Reading, listing and SCR-RET-01 are later slices.
2. **D2 — The client sends media only.** The body is exactly `file_name`, `mime_type` (`image/png`), `content_base64` and optional `checksum_sha256`. Any other key (waybill, time, actor, entity, retention, metadata, scope) is 400 `VALIDATION_ERROR` with `UNKNOWN_FIELD`, never ignored. `mime_type` must be exactly `image/png` (no trimming or case folding); any other string is 400 `INVALID_FILE_TYPE` without quoting the submitted value, so only the canonical value reaches storage as `Content-Type`. A `checksum_sha256` that is not exactly 64 hex characters (whitespace included) is 400 `VALIDATION_ERROR` (`INVALID_HASH_FORMAT`). `file_name` is only used after COM-06 sanitizes it and `content_base64` only as the validated decoded bytes, so no trimmed-then-forwarded input remains. The server fixes the waybill (the return's `tracking_code`, read inside the commit transaction), the actor (session user), `server_captured_at` (the database clock, `DEFAULT CURRENT_TIMESTAMP`; Prisma sends no value) and the SHA-256 of the stored bytes; a client checksum must match it (COM-06 400 `CHECKSUM_MISMATCH`). The object is the submitted bytes, never re-encoded.
3. **D3 — Authorize again at commit.** The upload checks permission and scope before storage. Inside the commit transaction (READ COMMITTED, as COM-06 runs it) the link re-runs `lockAndAuthorizeActor` (FOR UPDATE on session, user, role and grants, so it sees grants committed while it waited), requires `shipment:receive_return` or `iam:shop_config`, and re-derives the return scope with the COM-06 rule. Both the pre-storage check and the commit check look the return up by its exact ID only (`resolveReturnScope` option `exactId`), and the evidence row is written for the ID that check returned, so a return whose tracking code equals the path UUID can never authorize the write; COM-06 uploads keep the ID-or-tracking-code lookup. A revoked grant is 403 `FORBIDDEN`; a scope that no longer matches the stored attachment is 403 `SCOPE_FORBIDDEN`. Both roll back the attachment and remove its object. A return without a waybill is 409 `WAYBILL_MISSING`.
4. **D4 — Order and tenancy.** The route reader answers an unreadable body (400) or an oversized one (413) with the canonical envelope before authentication, as the merged FEAT-IMP-04 and ADR-01 readers do. Then the guards; a session without its own shop is 403 before the path or body is validated. Then permission (403), then the return: a malformed (including any leading or trailing whitespace; the UUID check never trims), unknown or other-shop id is one 404 `RETURN_NOT_FOUND`, and the exact checked value is the one every query uses; then scope (403 `SCOPE_FORBIDDEN`); then the body (400). Every query filters by the session `merchant_id`.
5. **D5 — Idempotency and immutability.** The optional `Idempotency-Key` is the COM-06 key. A matching replay returns the stored evidence (201) without a second row. A key whose stored attachment has no evidence row for this return (for example a key first used on `/attachments/upload`) is 409 `IDEMPOTENCY_CONFLICT`. `return_direct_evidence` has a unique `attachment_id`, explicit CHECKs (`mime_type IN ('image/png')`, lowercase hex SHA-256, positive size, non-empty waybill) and a BEFORE UPDATE trigger that refuses any change; deletes follow the merchant or return only. The `merchant_id` and `return_record_id` FKs cascade; the `attachment_id` FK is `ON DELETE NO ACTION` (Prisma `onDelete: NoAction`), so deleting an attachment that holds evidence fails with a foreign-key error and both rows stay. NO ACTION rather than RESTRICT because it is checked at the end of the statement, so a merchant delete that cascades to both tables never depends on cascade order. No code path on main hard-deletes an `attachments` row (COM-06 rollback is a transaction rollback; cleanup removes S3 objects and `attachment_orphan_cleanups` rows; tests delete the merchant), so nothing existing changes; a later attachment delete or retention purge must refuse or skip attachments that hold return evidence.
6. **D6 — Transport, filter and audit.** A route-scoped reader registered in `applyBodyParsers` matches the pathname Express routes on (`req.path`), so an absolute-form target (`http://host/api/...`) cannot skip it, reads the body strictly (JSON media type, UTF-8, no duplicate key, the COM-06 size limit; 400/413 canonical) and rewrites an undecodable id (`%FF`) to a fixed unknown id in an origin-form target, so it gets the canonical 404 after the guards. A catch-all filter returns the canonical envelope with `meta.correlation_id`, rebuilds `fields` from string field, code and message only, adds `next_action: LOGIN` to `SESSION_INVALID`, maps other HTTP errors by status (5xx to 503) and writes one structured line with the class name for any 5xx or non-HTTP error; a non-UUID correlation id is logged as `withheld:<uuid>`. Responses are `private, no-store`. One `RETURN_EVIDENCE_CAPTURED` audit row per capture holds the evidence and attachment ids, SHA-256, size and the correlation id only when it is a UUID (`auditCorrelationId`, `auditCorrelationReason`); no waybill or file name. The same UUID-only rule covers every row the capture persists: capture hands COM-06 the UUID or an empty value, so the upload reservation (`attachment_orphan_cleanups.correlation_id`) and the `ATTACHMENT_UPLOADED` audit store null for a non-UUID id. COM-06's own upload endpoint keeps its existing handling. The response `meta.correlation_id` and header still echo the client's value.

## Author boundary and scope

In scope: `captureReturnDirectEvidence`; the `return_direct_evidence` table; the COM-06 `link` hook; OpenAPI and generated types; unit and HTTP + PostgreSQL tests.

Out of scope: listing or downloading evidence (COM-06 A3 reads), other media types or video, device capture time, chain of custody (FEAT-RET-05), issue cases (FEAT-RET-06), the receipt's final state and SCR-RET-01.

## Business rules and edge cases

- The tenant comes only from the session; another shop's return is the same 404 as an unknown one.
- Evidence facts are server-owned and append-only; a correction is a new capture.
- A grant or scope removed while the bytes upload stops the capture at commit and leaves no object.

## API, event and data impact

New operation `captureReturnDirectEvidence` with schemas `CaptureReturnEvidenceRequest`, `ReturnDirectEvidence` and `ReturnDirectEvidenceResponse`; generated types exported from `@shipde/contracts`. Migration `20261204091500_feat_ret_04_direct_evidence` creates `return_direct_evidence` (FKs to `merchants` and `return_records` with cascade, to `attachments` with NO ACTION, CHECKs, unique `attachment_id`, index on merchant and return, update trigger). `uploadAttachment` gains an optional last parameter; its contract and behaviour without it are unchanged. No event or job.

## WHERE (key files)

- `apps/api/src/return-evidence/return-evidence.service.ts:63` — order of checks, upload with link, replay lookup.
- `apps/api/src/return-evidence/return-evidence.service.ts:119` — commit-time authorization, waybill snapshot, evidence and audit.
- `apps/api/src/return-evidence/return-evidence-input.ts:33` — closed body and the COM-06 upload command.
- `apps/api/src/return-evidence/return-evidence-body-parser.ts:54` — strict reader and undecodable id.
- `apps/api/src/attachments/attachments.service.ts:145` — the in-transaction link hook.
- `prisma/migrations/20261204091500_feat_ret_04_direct_evidence/migration.sql:5` — table, CHECKs, trigger.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-04-01 | A1. The owner sends a PNG with its checksum for a return. | 201; evidence with the return's waybill, the session user, database time, the server SHA-256 and size; the stored object equals the sent bytes; one audit row without waybill. | unit + integration, HTTP + PostgreSQL |
| AC-RET-04-02 | A1. Body with waybill, time or entity; another media type; a non-string field; a wrong checksum. | 400 `UNKNOWN_FIELD`, `INVALID_FILE_TYPE` (value not quoted), `VALIDATION_ERROR`, `CHECKSUM_MISMATCH`; nothing stored. | unit |
| AC-RET-04-03 | A1. No permission; malformed, unknown or other-shop return; ungranted scope; no session. | 403 before 404; one 404 `RETURN_NOT_FOUND`; 403 `SCOPE_FORBIDDEN`; 401; nothing stored. | unit + integration |
| AC-RET-04-04 | A1. Grant or scope removed while the bytes upload. | 403 at commit; object removed; no evidence row. | unit |
| AC-RET-04-05 | A1. Same key resent; key reused with another file; key from a plain upload; an UPDATE of a row; a delete of the linked attachment. | Same evidence, one row; 409 `IDEMPOTENCY_CONFLICT` twice; the database refuses the update and the attachment delete, and the evidence row stays. | unit + integration |
| AC-RET-04-06 | A1. Non-UUID correlation id. | Audit and upload reservation store null; the audit has a fixed reason; the value appears in no persisted row. | unit |
| AC-RET-04-07 | A1. Duplicate key, malformed or empty JSON, oversized body, `%FF` id. | 400/413 canonical with the correlation id; the id becomes the fixed unknown id. | unit |
| AC-RET-04-08 | A1. Session invalid without next_action; fields with extra values; an unexpected error. | `LOGIN` added; fields rebuilt; 500 `INTERNAL_ERROR` and one log line with the class name only. | unit |

## UI states

Slice B (`/returns/[id]/direct-evidence`) implements original PNG selection with PNG magic-byte verification, Web Crypto SHA-256 digesting, stable `Idempotency-Key` retention across retryable 5xx/network errors, 201 waybill/server-time/hash confirmation, audited evidence table (`GET /returns/{id}/direct-evidence`), `403 FORBIDDEN`/`SCOPE_FORBIDDEN` panels, `404 RETURN_NOT_FOUND` alert, `SessionScreen` (401), and retryable `ErrorPanel`.

## Slice A2 — Read

Staff who may capture a return's evidence can list it: for each capture the waybill, who captured it, the server time, the SHA-256, the size and the media type, so an issue case or claim reviewer sees what was recorded without the bytes. Every read leaves one access audit row. Downloading the bytes stays with the FEAT-COM-06 A3 reads.

7. **D7 — List operation.** `GET /api/v1/returns/{return_id}/direct-evidence` (operation `listReturnDirectEvidence`) answers 200 `{ success, data: ReturnDirectEvidence[], meta }`, ordered by `server_captured_at`, then `id`, possibly empty. Each item has exactly the A1 capture fields (`formatEvidence` reused); no file name, storage key, object path, bucket or uploader IP is selected or returned. No query parameter is read; the list is not paged (captures per return are few; paging is a later slice if a screen needs it).
8. **D8 — Same checks as capture, exact row.** Permission (`shipment:receive_return` or `iam:shop_config`, 403 `FORBIDDEN`), then a malformed (no trimming), unknown or other-shop return one 404 `RETURN_NOT_FOUND`, then the exact-ID scope of the return (403 `SCOPE_FORBIDDEN`), using the FEAT-RET-06 `authorizeReturn` helper (the same `returnScopes`, strict `isUuid` and `resolveReturnScope` `exactId` rule as A1). Revalidate the live session and evaluate permissions, return scope, attachment rows and access audit in one non-locking RepeatableRead snapshot. An undecodable id (`%FF`) on the GET is rewritten by the A1 route reader to the fixed unknown id, so it gets the canonical 404 after the guards; the GET body is never read.
9. **D9 — Per-row evidence scope.** On top of the return check, each evidence row is listed only when its attachment belongs to the session shop and is not `DELETED`, and its stored warehouse and branch pass BR-COM06-05 for the reading actor (the FEAT-RET-06 `evidenceScopeWhere` filter). Evidence stored under a scope the reader lacks is omitted, its id included, never returned as a 403.
10. **D10 — Access audit before data.** Every successful list writes one `RETURN_EVIDENCE_VIEWED` audit row (entity `RETURN`, the return id) holding the listed evidence ids, their count and the correlation id only when it is a UUID (`auditCorrelationId`, `auditCorrelationReason`); no waybill, checksum or file name. The data leaves only after that row is written; a failed audit write is 503 `SERVICE_UNAVAILABLE` (retryable) with no evidence in the body. A refused read (401, 403, 404) writes no row. Responses are `private, no-store` and sent without an ETag, so no 304 can serve a cached list.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-04-09 | A2. The owner lists a return with two captures. | 200; both items in capture order with exactly the capture fields; no file name or storage key; one `RETURN_EVIDENCE_VIEWED` row with the ids and count, UUID-only correlation, no waybill. | unit + integration, HTTP + PostgreSQL |
| AC-RET-04-10 | A2. No permission; malformed, padded, unknown or other-shop return; out-of-scope return; `%FF` id. | 403 `FORBIDDEN` before 404; one 404 `RETURN_NOT_FOUND`; 403 `SCOPE_FORBIDDEN`; `%FF` becomes the fixed unknown id; no audit row. | unit |
| AC-RET-04-11 | A2. Evidence of another return or shop; an attachment outside the reader's warehouse grant; a `DELETED` attachment. | Never listed; the query is bound to the session shop, the exact return and the per-row scope filter. | unit |
| AC-RET-04-12 | A2. The audit write fails; a non-UUID correlation id. | 503 `SERVICE_UNAVAILABLE` retryable, no data; the audit stores a null correlation id and a fixed reason. | unit |
| AC-RET-04-13 | B. Warehouse staff capture original PNG direct evidence with SHA-256 + `Idempotency-Key` and browse audited evidence on `/returns/[id]/direct-evidence`, handling 401/403/404/503 safely and passing axe WCAG 2.1 AA. | Strict decoder rejects extra fields or non-PNG mime; UI computes SHA-256, keeps `Idempotency-Key` on retryable errors, renders server-fixed waybill/time/hash, and passes axe with zero violations. | unit (`return-direct-evidence.test.ts`) + Playwright Chromium & AxeBuilder (`return-direct-evidence.interactions.spec.ts`) |

A2 key files: `apps/api/src/return-evidence/return-evidence-read.service.ts` (checks, scoped query, audit), `return-evidence.controller.ts` (the GET, sent without ETag), `return-evidence-body-parser.ts` (GET `%FF` rewrite). Deferred: download of the bytes (FEAT-COM-06 A3), paging, the SCR-RET-01 evidence step (Slice B).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Capture (this branch) | Capture command, evidence table, commit-time authorization, contract, AC-01…08. About 630 hand-written production lines (module 548, migration and schema 68, wiring 13) plus 93 OpenAPI and 97 generated contract lines. |
| A2 — Read (`feat/feat-ret-04-a2`) | `listReturnDirectEvidence` with per-row scope and an access audit row per read, AC-09…12 (D7–D10). Download of the bytes stays with FEAT-COM-06 A3. |
| B — Screen (`/returns/[id]/direct-evidence`, this branch) | Evidence capture and audited list step on SCR-RET-01 (`AC-RET-04-13`). |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests; implement the module, migration and contract; unit rows GREEN with causal RED.
- [ ] T03 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T04 — Record D7–D10 and the A2 matrix (AC-RET-04-09…12).
- [x] T05 — Implement A2 with unit rows GREEN; the A2 HTTP + PostgreSQL rows run in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant, waybill, actor or time.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row holds ids, hash and size only; nothing sensitive is logged or returned.
- [x] No money field; no external call.

## Verify & RED

AC-RET-04-13 mobile keyboard regression. At 390px, Axe flagged the recorded evidence table because Tab skipped its horizontal scroll region. Chromium now focuses the named table region from the refresh button, and ArrowRight scrolls it in the production build. Axe reported zero violations in the 1440px and 390px production views.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/return-evidence/return-evidence.unit.spec.ts src/return-evidence/return-evidence-http.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RET-04-01, 05, 06 | `return-evidence.unit.spec.ts` | RED with the `link` call removed from `uploadAttachment`: 4 of 6 failed (no evidence row). GREEN: pass. |
| AC-RET-04-04 | `return-evidence.unit.spec.ts` | RED with the commit-time permission and scope checks disabled: the capture committed after the grant was revoked. GREEN: pass. |
| AC-RET-04-07 | `return-evidence-http.unit.spec.ts` | Round 1 fix. RED before the fix: `POST http://api.example/api/v1/returns/%FF/direct-evidence` got Express's 400 `URIError: Failed to decode param '%FF'` (the reader matched `req.url` and skipped). GREEN: the reader matches `req.path`; the id maps to `invalid`, and duplicate-key, malformed and oversized bodies get the canonical 400/413. |
| AC-RET-04-03, 04 | `return-evidence.unit.spec.ts` | Round 3 fix. RED before the fix: return B in scope with `tracking_code` = return A's UUID, A out of scope: the capture of A returned 201 (scope matched B, evidence written to A); and with the collision appearing during the upload, the commit check matched B and wrote to A. Both new tests failed. GREEN: 403 `SCOPE_FORBIDDEN`, nothing stored; with only the commit check reverted to the shared lookup the second test fails again. COM-06 `upload.unit.spec.ts` stays 6/6. |
| AC-RET-04-01, 03; AC-COM-06-01 | `return-evidence.unit.spec.ts`, `upload.unit.spec.ts` | Round 4 fix. The shared upload fixture's `attachment.create` now rejects any key that is not an `Attachment` column, as Prisma does. RED before the fix: the round 3 `return_id` spread into the create data failed every valid upload (12 of 17 tests, COM-06 and direct evidence alike); and with A in scope and out-of-scope B carrying A's UUID as its tracking code, capture got 403 `SCOPE_FORBIDDEN` from the upload path's ID-or-tracking lookup. GREEN: the create data names `warehouse_id` and `branch_id` explicitly and both callers' create keys are asserted to be Attachment columns only; `uploadAttachment` takes `{ exactId }` and capture passes `true`, so the capture succeeds for A. With only that argument reverted the collision test fails again. |
| AC-RET-04-06 | `return-evidence.unit.spec.ts` | Round 5 fix. RED before the fix: a capture with `X-Correlation-ID: phone-0912345678` left `attachment_orphan_cleanups.correlation_id` = `'phone-0912345678'` (expected null). GREEN: capture passes `auditCorrelationId(correlationId) ?? ''` to `uploadAttachment`, so the reservation stores null and a UUID is still kept; a direct COM-06 upload keeps its own value (preservation test). |
| AC-RET-04-02, 03 | `return-evidence.unit.spec.ts` | Round 6 fix. RED before the fix: with the database stub rejecting a malformed UUID as Prisma does, a capture for a valid UUID with a leading space reached the query (the shared `isUuid` trims) and failed with that error, a 500 instead of 404; a capture with `mime_type: 'image/png\n'` passed the trimmed comparison and reached `putObject` with that Content-Type (503 `STORAGE_UNAVAILABLE`). Both new tests failed. GREEN: capture uses the strict `orders/order-input` `isUuid` (no trim), so padded IDs are 404 `RETURN_NOT_FOUND` with no query; `mime_type` must equal `image/png` exactly, padded or case-varied values are 400 `INVALID_FILE_TYPE`, a padded checksum is 400 `VALIDATION_ERROR`, nothing is stored, and a valid capture stores `Content-Type` `image/png`. The shared `branches.service` helper is unchanged. |
| AC-RET-04-01…08 | both unit files | GREEN: 13 of 13 pass in `return-evidence.unit.spec.ts`; the COM-06 upload unit files stay green (`upload.unit.spec.ts` 7/7, `upload-idempotency.unit.spec.ts`). |
| AC-RET-04-05 (D5 delete) | migration in in-memory PGlite (`@electric-sql/pglite` 0.3.16) with stub `merchants`, `return_records`, `attachments` | Round 2 fix. RED with `ON DELETE CASCADE` on `attachment_id`: `DELETE FROM attachments` succeeded and the evidence row went 1→0. GREEN with `NO ACTION`: the attachment delete is refused (FK violation), evidence stays 1; a return delete removes its evidence; a merchant delete removes both. The supertest now also asserts the attachment delete is rejected and the row remains. |
| AC-RET-04-09…12 | `return-evidence-read.unit.spec.ts`, `return-evidence-http.unit.spec.ts` | Slice A2, from `apps/api`: `bun test ./src/return-evidence/return-evidence-read.unit.spec.ts ./src/return-evidence/return-evidence-http.unit.spec.ts` 10 of 10 pass; A1 `return-evidence.unit.spec.ts` stays 13 of 13. RED with the attachment status and scope filter removed: AC-RET-04-11 failed (deleted and out-of-grant evidence listed). RED with a failed audit write swallowed: AC-RET-04-12 failed (evidence returned without its access row). |
| AC-RET-04-09 | `return-evidence-read.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1191-return-direct-evidence-read.txt`. |
| AC-RET-04-01, 03, 05 | `return-evidence.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1190-return-direct-evidence.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-04 --file docs/product-spec/work-items/FEAT-RET-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/return-evidence/return-evidence.unit.spec.ts src/return-evidence/return-evidence.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Round 1 (claude-hunter, head `98fcdee7`): CHANGES_REQUIRED. P1 an absolute-form target skipped the route reader (no strict body read, no `%FF` rewrite). Fix: match `req.path` as the merged readers do and rebuild the rewritten target in origin form; causal RED→GREEN above. P2 D4 wording aligned with the reader order. P2 `resolveReturnScope` tracking-code lookup is shared COM-06 code on main, unchanged.
- Round 2 (codex, head `2fd76e5f`): CHANGES_REQUIRED. P1 the `attachment_id` FK cascaded, so deleting the linked attachment deleted its evidence while the return and merchant remained, against D5. Fix: the FK is `ON DELETE NO ACTION` in this branch's own unmerged migration and `onDelete: NoAction` in Prisma; D5 records the rule and that no existing path on main deletes attachments; PGlite RED→GREEN above; supertest asserts the refusal. The round 1 P1 was confirmed resolved.
- Round 3 (codex, head `4ae4c497`): CHANGES_REQUIRED. Rounds 1 and 2 P1s confirmed resolved. P1 capture authorized via `resolveReturnScope`, which matches ID or tracking code, then wrote by ID, so a return whose tracking code was the path UUID could authorize the write to another return (AC-RET-04-03). Fix: `resolveReturnScope` gains an `exactId` option and returns the matched `return_id`; capture's pre-check and commit check use `exactId`, and the evidence is written for that `return_id`; COM-06 callers unchanged. Causal RED→GREEN above.
- Round 4 (codex, head `ca0ea5a6`): CHANGES_REQUIRED. The round 1–3 P1s were confirmed resolved. P1 the round 3 `return_id` in the shared scope result was spread into `tx.attachment.create`; `Attachment` has no such column, so every valid upload (COM-06 and capture) failed with `UPLOAD_FAILED`. Fix: the create data lists `warehouse_id` and `branch_id` explicitly; the unit fixture rejects unknown create keys. P1 the upload path still resolved the return by ID or tracking code, so an out-of-scope return whose tracking code was the path UUID could 403 an authorized capture. Fix: `uploadAttachment` takes `{ exactId }` and passes it to `resolveReturnScope`; capture passes `true`, COM-06 callers keep the default lookup. Causal RED→GREEN above.
- Round 5 (codex, head `3970d414`): CHANGES_REQUIRED. The round 1–4 fixes were confirmed. P1 capture forwarded a non-UUID `X-Correlation-ID` (for example `phone-0912345678`) to the COM-06 upload, which stored it in `attachment_orphan_cleanups.correlation_id`, against AC-RET-04-06. Fix: capture passes the correlation id to the upload only when it is a UUID (empty otherwise, stored as null); every persisted correlation id in the capture flow (reservation, `ATTACHMENT_UPLOADED` audit, `RETURN_EVIDENCE_CAPTURED` audit) is now UUID-only; COM-06 callers unchanged. Causal RED→GREEN above.
- Round 6 (codex, head `8e778da5`): CHANGES_REQUIRED. The round 1–5 fixes were confirmed. P1 the return ID check used the shared trimming `isUuid` and then queried with the untrimmed value, so `/returns/%20{uuid}/direct-evidence` sent a malformed UUID to PostgreSQL (500) instead of 404 `RETURN_NOT_FOUND` (D4, AC-RET-04-03). Fix: capture uses the strict, non-trimming `orders/order-input` `isUuid`; the shared `branches.service` helper is unchanged. P1 `mime_type` was compared trimmed but forwarded as sent, so `image/png\n` reached S3 as `Content-Type` (503) instead of 400 (D2). Fix: `mime_type` must be exactly `image/png`, so only the canonical value is forwarded. Sweep of the other body fields: `checksum_sha256` is now also exact (no trim); `file_name` and `content_base64` are only used sanitized or decoded. Causal RED→GREEN above.
- Round 7: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

PNG only, as in COM-06 A1. Evidence cannot be listed or downloaded through this route in A1. The capture time is the server's; a device time is not recorded. The HTTP + PostgreSQL suite was not executed locally.

### Direct evidence design follow-up
The capture and history screen uses the shared header, cards, statistics, and stacked mobile evidence rows.
Permissions, original PNG validation, and safe retries are unchanged; lookup codes now sit behind the technical disclosure.
