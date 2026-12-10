# FEAT-RET-02 — Warehouse staff scan a returned parcel once and get exactly one receipt

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RET-02` |
| Feature ID | `FEAT-RET-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 76, S06, Returns |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order scope rule (`FEAT-SRC-01`, `apps/api/src/orders/order-scope.ts`), the locked actor re-read (`lockAndAuthorizeActor`) and the foundation `shipments` and `return_records` tables. Does not depend on the open `FEAT-RET-01` (expected queue) or `FEAT-COM-06` (return evidence) branches. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A second receipt for one parcel double-counts a return and its later claim; a scan accepted for another shop's or another warehouse's parcel corrupts that shop's returns. No money moves and no carrier is called. |
| Allowed paths | Slice B: `apps/web/src/features/return-scans/**`, `apps/web/src/app/returns/scan/**`, `apps/web/src/tests/return-scan.test.ts`, `apps/web/e2e/return-scan.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2 (merged): `apps/api/src/return-scans/**`, `apps/api/test-manifest/868-return-scan-device-time.txt`, `prisma/migrations/20261207002800_feat_ret_02_a2_device_scan_time/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/840-return-scan-receipt.txt`, `prisma/schema.prisma`, `prisma/migrations/20261203124200_feat_ret_02_return_scan_receipt/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-ret-02-b-scan-ui` |
| Implementation checkout | Slice B: `.worktrees/20261205-ret02b-delivery` from main `b94cb789c`. A2: `.worktrees/ret02a2` from main `b4256a2f`. A1: `.worktrees/ret02` from main `2aaac0b7`. |
| Pull Request | A1 #865 (`097a5715a`), A2 #1022 (`f127deac3`), and Slice B #1061 (`32ae41467`) merged. |
| Phase 2 dashboard repair | Operator assigned Codex this local repair on `feat/feat-ret-02-replace-preview`, checkout `.worktrees/20261206-roadmap-return-scan-real`, base `bf01756ffe72de8b44f9231df99f34a6a3e7cd7b` (COM06 B7 #1214). |
| Phase 2 allowed paths | `apps/web/src/app/page.tsx`, `apps/web/src/components/ReturnScanTab.tsx`, `apps/web/src/components/shell/AppShell.tsx`, `apps/web/src/features/return-scans/ReturnScanPanel.tsx`, `apps/web/src/tests/return-scan.test.ts`, `apps/web/e2e/return-scan-handoff.responsive.spec.ts`, `apps/web/e2e/app-shell.spec.ts`, and this Work Item. |
| Phase 2 visual baseline | Update only the SMOKE-RET-01 entry in `tests/visual-baselines/critical-surfaces.json` for AC-RET-02-09/10. |

## Phase 2 dashboard handoff

At the repair base, `page.tsx:549` mounted a second receipt experience. In `ReturnScanTab.tsx`, line 31 seeded a history containing personal-looking records, lines 53–103 inserted receipts or “synced” them in component memory, and lines 78 and 232 supplied a fixed photo URL and toggled a flag. None of these actions called the receipt producer. This conflicted with AC-RET-01 and the requirement for a committed receipt.

The dashboard now opens SCR-RET-01 through **Mở bàn quét nhập hàng hoàn**, before the existing evidence upload, evidence list/quarantine, and issue panels. The link uses the current token’s `returns` navigation target. The shell resolves that target from `GET /api/v1/me` and `GET /api/v1/roles`, including custom roles, and requires `shipment:receive_return`. An evidence manager with only `iam:shop_config` retains the evidence panel. The dashboard role selector and store preview supply no scan authority.

**Producer trace.** `/returns/scan` → `SessionScreen` → `ReturnScanPanel` → `submitReturnScan` → `POST /api/v1/returns/scans`. The API guards require a shop session and the receipt permission. The transaction rechecks the actor, finds the shipment in the session merchant, checks branch/warehouse write grants and return status, and commits the receipt. A lost-response retry with the same key and payload replays the receipt. A different key for the same received parcel yields `409 RETURN_ALREADY_RECEIVED` and the existing receipt ID. The handoff sends no scan command.

| Acceptance / verification | Local evidence on the repair base plus working diff |
|---|---|
| Causal RED → GREEN | Running the new `return-scan.test.ts` assertions with only the tab import pointed at the base implementation failed on the permitted link (`false !== true`, exit 1). With the replacement the same assertions passed. Bun server-rendered the tab inside `AuthProvider` and `ShellTargets.Provider` with `getNavigation` results. The link appeared for `shipment:receive_return` and was absent for `iam:shop_config` alone and empty grants. All three assertions passed. |
| Native installation | Bun 1.4.5. The initial `bun install --frozen-lockfile` hit EPERM on the shared cache. With a writable temporary copy of the Bun cache, `bun install --frozen-lockfile --offline --backend hardlink` exited 0. `bun run db:generate` succeeded using installed Prisma 6.19.3 Windows engines at the required hash `c2990dca591cba766e3b7ef5d9e8a84796e47ab7`. |
| Receipt and ownership regression | `bun test --tsconfig-override <temp-config> ./apps/api/src/return-scans/{return-scans,return-scan-receipt,return-scan-http,return-scan-device-time}.unit.spec.ts` (four expanded paths) passed 13/13. The temporary config extends the checkout's API tsconfig and points the two workspace package aliases at their checked-in sources. Includes replay, concurrent duplicate and scope refusal. No live database receipt was created. |
| Web and B7 regression | In `apps/web`, `bun test ./src/tests/return-scan.test.ts ./src/tests/return-evidence-read.test.ts ./src/tests/app-shell.test.tsx` passed (10 registered tests, receipt decoder and shell assertions). Includes the confirmed B7 target and quarantine clearance. `bun run test:baseline` passed 10/10 surfaces. Web `tsgo --noEmit`, focused workspace Oxlint and Biome format checks passed. |
| Whole-route browser proof | Production build and 3/3 Chromium tests passed on one worker through the shared heavy wrapper with HEAVY_SLOTS=3. Coverage includes keyboard navigation at 1440 and 390 pixels, full-document Axe, mobile form layout and visibility for an evidence-only role. Reviewed the resulting PNGs at both widths. |
| Audit and hygiene | The official UI audit and staged-file verification are part of the publication preflight. The changed dashboard messages use plain text and the session controls use named icons. |

The register still tracks the broader feature lifecycle. The receipt producer from #1061 and the COM06 B7 evidence panel remain part of the verified base.

### 2026-12-10 — Returns desk and scan layout

- Operator-approved follow-up, Codex on `pool/1210-design-ops2`, base `7191d535760f896d051b27e23d04c60b020da5a4`. The returns desk opens on saved evidence. Switching to upload or issue reporting preserves form state. The scan handoff follows the existing server grant.
- AC-RET-02-09/10: count distinct committed receipts and unsuccessful scan attempts in this session. A successful retry counts as one receipt. Each row shows the waybill, server receipt time in Vietnam and one action opening both downstream links. Support references remain available under **Chi tiết kỹ thuật**. Warehouse-wide totals and camera capture are outside this receipt slice.
- AC-RET-02-09 keeps the carrier code visible beneath its Vietnamese name. Each count filters the session list. The embedded evidence list groups permitted file actions behind one button. AC-COM-06-26 retains the attachment ID and checksum as secondary upload receipt metadata. Case IDs and evidence metadata remain available in the case disclosure for AC-RET-06-14.
- Additional allowed paths under `apps/web` for presentation, accessibility and coverage: `src/components/ReturnScanTab.module.css`, `src/components/ui/{PageHeader,StatCard}.tsx`, `src/components/notifications/StatePanels.tsx`, `src/features/cod-ledger/SessionScreen.tsx`, `src/features/return-evidence/{ReturnEvidenceListPanel,ReturnEvidencePanel}.tsx`, `src/features/return-issues/{ReturnIssuePanel.tsx,labels.ts}`, and `e2e/return-issue.interactions.spec.ts`.
- Verification: the retry interaction first failed because the receipt count could not filter the list. Mobile axe caught two task labels that differed from their accessible names. After the fixes, 44 Chromium interactions and five production-route checks passed, including axe and keyboard use at 1440px and 390px. The production build, web typecheck, all 257 unit-test files, changed-file Biome/Oxlint and the style guard passed. Browser checks used stubbed API responses.

## Business outcome

A warehouse operator scans the waybill of a parcel the carrier brought back. The shop gets one receipt for that parcel, stamped with the server time and the operator; scanning it again, on the same or another device, or replaying a scan that was queued offline, never creates a second receipt. A waybill of another shop, of a warehouse the operator is not granted, or of a parcel that is not on its way back is refused. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RET-01 Return receiving](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-02 Scan receipt: duplicate prevention and ownership validation. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-RET-01 Receive a returned parcel (actor WAREHOUSE_OPERATOR): scan → validate; duplicate receipt blocked. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Return receipt `EXPECTED → SCANNED`; later states (`INSPECTING`, `RECEIVED_OK`, `RECEIVED_WITH_ISSUE`) belong to FEAT-RET-03/04. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Receive return/evidence (Owner A, Warehouse A). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-IDEM-01 idempotency key lineage, applied to the scan key. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/returns` resource: expected returns, scan and evidence; external-effect commands take Idempotency-Key. |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | SCR-RET-01: waybill scan/input, ownership/duplicate banner. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | AC-RET-01: given an expected return, when scanned twice, the second receipt is blocked. |
| [Test data](../docs/08-testing/TEST-DATA-MOCKS.md) | Return: valid, duplicate, wrong tenant/warehouse. |
| [Prototype evidence](../evidence/CURRENT-IMPLEMENTATION-INVENTORY.md) | FEAT-RET-02 PARTIAL: offline scan queue with duplicate elimination (`duplicates_skipped`). |

## Preconditions and dependencies

`shipments` (canonical `current_status`, `tracking_code` unique per shop, stored upper-case) and `return_records` (one per shipment, `received_at`, `received_by`) exist on main from the foundation schema. Statuses come from FEAT-TRK-01…03, outside this slice. The scope rule is the merged order rule (`orderScopes`, `orderOrigin`, `orderInScope`), reused unchanged; the RepeatableRead decision wrapper is the merged `inScopeSnapshot`.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is the scan command.** `POST /api/v1/returns/scans` (operation `scanReturn`). The expected queue is FEAT-RET-01; checklist, evidence and inspection states are FEAT-RET-03/04; SCR-RET-01 is a later slice.
2. **D2 — Input.** The body is exactly `{ "waybill": "<code>" }`: visible ASCII without spaces, 1…128 characters, matched upper-case (the form `shipments.tracking_code` stores). Unknown keys, a repeated key and a non-string value are 400 `VALIDATION_ERROR` naming the field, echoing no value.
3. **D3 — Duplicate scans and the offline queue.** The receipt is the shop's `return_records` row of the shipment with `received_at` (server time) and `received_by` (user id). `Idempotency-Key` (16…128 characters, required) is the offline queue's scan id and is stored with a SHA-256 of the normalised body, unique per shop. The same key and waybill replay the same receipt (201), so a queue resend after a lost response is safe; the key with another waybill is 409 `IDEMPOTENCY_CONFLICT`. Any other scan of a parcel that already has a receipt is 409 `RETURN_ALREADY_RECEIVED` carrying `receipt_id`, a terminal answer the queue drops as a duplicate. 503 is retryable and keeps the scan queued. The device's own scan time is not stored in A1.
4. **D4 — Permission and session.** `shipment:receive_return`, no new permission. `SessionGuard` and `PermissionsGuard` run first; a session without its own shop or a platform admin is 403 before the key or body is read. Inside the transaction `lockAndAuthorizeActor` re-reads the session (401 `SESSION_INVALID`, `next_action: LOGIN`), user, role and permissions, so a revocation after the guard is honoured.
5. **D5 — Ownership and scope.** The shipment is looked up by waybill inside the session shop only. Visibility is the merged order read rule; a parcel the caller cannot read (another shop, unknown, or an ungranted warehouse/branch) is one 404 `RESOURCE_NOT_FOUND`. Receiving is a write: tenant-wide search never grants it (403 `SCOPE_FORBIDDEN`), every present dimension must be granted, and a parcel naming neither warehouse nor branch needs every grant (the Owner). Only `RETURNING` or `RETURNED` shipments can be received (409 `RETURN_NOT_EXPECTED`), the FEAT-RET-01 D2 definition of expected.
6. **D6 — Transport.** A route-scoped body reader before the global JSON parser classifies an oversized body (> 4 KiB) 413, malformed JSON or a repeated key 400, and a non-JSON or compressed body 415, all in the canonical envelope. The reader never answers: it buffers at most 4 KiB, drains the rest unread, records the problem in a module-private `WeakMap` and continues, so `SessionGuard` and `PermissionsGuard` answer 401/403 first (D4) and the handler raises the problem after the shop check; Content-Length is read as a plain decimal (`00` is empty, `0x10` is refused). A catch-all filter rebuilds canonical errors from known keys (a `receipt_id` only when it is a UUID), maps the rest to `HTTP_ERROR` or 503, and logs only the exception class with a UUID correlation id. Responses are written with `res.end` and `private, no-store`.
7. **D7 — Concurrency.** One RepeatableRead snapshot (`inScopeSnapshot`) decides the scan: actor lock, shipment, scope, key, existing receipt, write and audit. Concurrent scans of one parcel resolve through the unique `return_records.shipment_id` (P2002, retried once in a new snapshot that sees the winner and answers 409) or, for an existing unreceived record, the conditional claim `received_at IS NULL` (a concurrent update aborts the snapshot with a serialization failure, which `inScopeSnapshot` retries). A reused key races through the unique `(merchant_id, receipt_idempotency_key)` the same way and is replayed.
8. **D8 — Audit.** One `RETURN_SCAN_RECEIVE` audit row per receipt with the shipment id and, only when it is a UUID, the correlation id. No waybill or free text is written.
9. **D9 — Device scan time (A2).** The scan body may carry `device_scanned_at`, the time the device read the label, as an RFC 3339 date-time with an explicit offset (`Z` or `±hh:mm`). It is stored next to the server `received_at`, which stays the time of record; `received_at` is never taken from the device. A device time more than 5 minutes after the server time, or more than 30 days before it, is 400 `VALIDATION_ERROR` on `device_scanned_at` (no value echoed): a queue older than 30 days is not trusted. The normalised UTC instant joins the request hash only when present, so A1 receipts and keys keep their hash; the same key with another device time is 409 `IDEMPOTENCY_CONFLICT`. A replay returns the stored device time. A receipt scanned without it shows `device_scanned_at: null`.
10. **D10 — Read one receipt (A2).** `GET /api/v1/returns/scans/{receipt_id}` (operation `getReturnScanReceipt`) returns the same receipt view as the scan, with 200. Same guards and permission (`shipment:receive_return`); the read runs in one RepeatableRead snapshot after `lockAndAuthorizeActor`. Reading is the merged order read rule (D5 `read` or `write` access, so tenant-wide search may read). A receipt of another shop, an unknown or malformed id, an unscanned return record or a parcel outside the caller's scope is one 404 `RESOURCE_NOT_FOUND`. An undecodable path segment is rewritten by the FEAT-RET-03 path guard, now also matching this route, so it is the same canonical 404 after 401/403. `private, no-store`, no ETag; no audit row for a read.
11. **D11 — Storage (A2).** One nullable `device_scanned_at TIMESTAMPTZ` column on `return_records`, with a CHECK that it is set only on a received record. Migration `20261207002800_feat_ret_02_a2_device_scan_time`.

## Author boundary and scope

In scope: `POST /api/v1/returns/scans`; two nullable columns, a CHECK and a unique index on `return_records`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

A2 in scope: the optional device scan time on `scanReturn` (D9), `GET /api/v1/returns/scans/{receipt_id}` (D10), one column and CHECK (D11), OpenAPI and generated types, unit tests and an HTTP + PostgreSQL suite (manifest 868).

Out of scope: the expected queue (FEAT-RET-01), condition checklist and inspection states (FEAT-RET-03), direct evidence capture (FEAT-RET-04, FEAT-COM-06), issue cases, scanning by return warehouse, listing receipts, events, reports (REP-RET-01) and SCR-RET-01 (Slice B).

## Business rules and edge cases

- The tenant comes only from the session; another shop's waybill is the same 404 as an unknown one.
- A parcel has at most one receipt, whatever the number of scans, devices or keys.
- An existing unreceived return record (for example with an expected date) is completed, not duplicated.
- A legacy receipt without a scan key still blocks a second receipt.

## API, event and data impact

New operation `scanReturn` with schemas `ReturnScanInput`, `ReturnScanReceipt`, `ReturnScanReceiptEnvelope` and `ReturnScanConflictError`; generated types exported from `@shipde/contracts`. Migration `20261203124200_feat_ret_02_return_scan_receipt` adds `receipt_idempotency_key` and `receipt_request_hash` (both null on existing rows), a CHECK that they travel together with `received_at` and `received_by`, and a unique index per shop. No event, job or change to another operation.

## WHERE (key files)

- `apps/api/src/return-scans/return-scans.service.ts:62` — key, retry once on a unique violation.
- `apps/api/src/return-scans/return-scans.service.ts:84` — one snapshot: authorise, own, scope, key, state, claim, audit.
- `apps/api/src/return-scans/return-scan-access.ts:54` — read versus receive scope.
- `apps/api/src/return-scans/return-scan-body-parser.ts:67` — route-scoped body reader.
- `apps/api/src/return-scans/return-scan-error.filter.ts:66` — canonical catch-all filter.
- `prisma/migrations/20261203124200_feat_ret_02_return_scan_receipt/migration.sql:1` — columns, CHECK, unique key.
- `apps/api/src/return-scans/return-scan-device-time.ts:24` — A2 device time parse and window (D9).
- `apps/api/src/return-scans/return-scans.service.ts` `read` — A2 one receipt by id (D10).
- `prisma/migrations/20261207002800_feat_ret_02_a2_device_scan_time/migration.sql:1` — A2 column and CHECK (D11).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-02-01 | A1. The owner scans the waybill (any letter case) of a returning parcel of the shop. | 201; one return record with server `received_at` and the user as `received_by`; body with ids, waybill, carrier and `SCANNED`; one audit row with ids only; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RET-02-02 | A1. The same scan resent; another key for the same parcel; the key reused for another waybill; two devices racing on one parcel. | Replay returns the same receipt; 409 RETURN_ALREADY_RECEIVED with receipt_id; 409 IDEMPOTENCY_CONFLICT; exactly one 201 and one 409, one record. | unit + integration |
| AC-RET-02-03 | A1. Another shop's waybill, an unknown waybill, a parcel of an ungranted warehouse, tenant-wide search only, a parcel in transit, an existing unreceived record. | 404 RESOURCE_NOT_FOUND (same for the first three); 403 SCOPE_FORBIDDEN; 409 RETURN_NOT_EXPECTED; the existing record is completed. Nothing written on refusal. | unit + integration |
| AC-RET-02-04 | A1. Unknown key, spaces or non-ASCII in the waybill, short scan key, repeated JSON key, malformed JSON, body over 4 KiB, non-JSON content type, non-decimal Content-Length. | 400 VALIDATION_ERROR naming fields only; 413; 415; all in the canonical envelope. | unit + integration |
| AC-RET-02-06 | A2. An offline scan sends `device_scanned_at` with an offset; a resend of it; the same key with another device time; a scan without it. | 201 with `received_at` the server time and `device_scanned_at` the device instant in UTC, stored on the record; the resend replays it; 409 IDEMPOTENCY_CONFLICT; `device_scanned_at: null`. | unit + integration |
| AC-RET-02-07 | A2. A device time without offset, not a date, not a string, more than 5 minutes ahead or more than 30 days behind the server. | 400 VALIDATION_ERROR naming `device_scanned_at` only, no value echoed; nothing written. | unit + integration |
| AC-RET-02-08 | A2. The owner or a granted operator opens a receipt by id; another shop's receipt, an unknown or malformed id, an unscanned record, a receipt outside the caller's grants, an undecodable path segment; no session; no permission. | 200 with the receipt view (including the device time), no-store; one 404 RESOURCE_NOT_FOUND for every refusal; 401; 403. Nothing is written. | unit + integration |
| AC-RET-02-05 | A1. No session, a role without the permission (with a bad key), a revoked session; an unexpected failure. | 401; 403 FORBIDDEN before input validation; 401 SESSION_INVALID with LOGIN; 503 SERVICE_UNAVAILABLE retryable, nothing internal leaked. | unit + integration |
| AC-RET-02-09 | Slice B. Warehouse operator scans or enters a waybill on `/returns/scan` and submits a receipt. | `POST /api/v1/returns/scans` sends `Idempotency-Key` header, trimmed upper-case `waybill`, and RFC 3339 `device_scanned_at`; appends the receipt to the session table (`waybill`, `carrier_code`, server `received_at`) and renders direct links to `/returns/scans/{id}/condition` and `/returns/{id}/custody`. | unit + Playwright Chromium + axe |
| AC-RET-02-10 | Slice B. Duplicate receipt (`409 RETURN_ALREADY_RECEIVED`), scope/ownership refusal (`403`/`404`), non-expected parcel (`409 RETURN_NOT_EXPECTED`), retryable `503` retaining `Idempotency-Key` and `device_scanned_at` across retries, and `401` session expiry. | `409 RETURN_ALREADY_RECEIVED` renders a warning banner with links to the existing receipt's condition checklist and custody screens; `404`/`403`/`409` render warning banners with correlation id and without leaking tenant internals; `503` keeps the same waybill, `Idempotency-Key`, and `device_scanned_at` for an idempotent retry; `401` redirects to login via `SessionScreen`. | unit + Playwright Chromium + axe |

## UI states

SCR-RET-01 (`/returns/scan`, Slice B):
- **Ready / Scan form**: waybill input (trimmed and upper-cased on submit), submit button with `aria-busy` pending state, and link to `/returns/expected`.
- **Success receipt + session list**: success banner with correlation id and direct links to condition checklist (`/returns/scans/{id}/condition`) and chain of custody (`/returns/{id}/custody`), plus a session table of scanned receipts (`waybill`, `carrier_code`, server `received_at`).
- **Duplicate banner (`409 RETURN_ALREADY_RECEIVED`)**: warning banner alerting that the parcel was already received, with direct links to the existing receipt when `receipt_id` is returned.
- **Ownership / scope / state banners**: `404 RESOURCE_NOT_FOUND` (not found or outside tenant/warehouse scope), `403 SCOPE_FORBIDDEN` / `FORBIDDEN`, `409 RETURN_NOT_EXPECTED`, `409 IDEMPOTENCY_CONFLICT`, `400 VALIDATION_ERROR`.
- **Retryable failure (`503 SERVICE_UNAVAILABLE` or network error)**: error banner keeping the current waybill, `Idempotency-Key`, and `device_scanned_at` intact so clicking submit again replays idempotently without creating a second receipt.
- **Session states**: `LoadingPanel` and `401` login redirect via `SessionScreen`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Scan receipt (merged) | Scan command, duplicate prevention, ownership and scope, contract, AC-01…05. |
| A2 — Device time and lookup (merged) | Store the device scan time for offline scans (D9); read one receipt by id (D10); AC-06…08. |
| B — Screen (this branch) | `/returns/scan` (SCR-RET-01): waybill scan receipt form with `Idempotency-Key` + `device_scanned_at` retry preservation, session scanned-receipts list, duplicate/ownership/scope banners, and direct links to condition & custody; AC-09…10. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests; implement the module, migration and contract; unit rows GREEN with causal RED.
- [x] T03 — Run the HTTP + PostgreSQL suite in the isolated gate (merged in A1).
- [x] T04 — Record D9–D11 and the A2 matrix.
- [x] T05 — A2: device time, receipt read, migration, contract and tests (merged in A2).
- [x] T06 — Run the A2 HTTP + PostgreSQL rows in the isolated gate (merged in A2).
- [x] T07 — Slice B: implement `/returns/scan` UI (`return-scan-api.ts`, `ReturnScanPanel.tsx`, `app/returns/scan/page.tsx`), unit tests (`return-scan.test.ts`), and Playwright Chromium + axe interaction suite (`return-scan.interactions.spec.ts`).

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row holds ids only; nothing sensitive is logged or returned.
- [x] No money field; no external call.

## Verify & RED

SMOKE-RET-01 visual baseline checks the production `/returns/scan` route and `ReturnScanPanel` handoff. The stale sample-component entry failed the visual check (9/10). The production entry passed all 10 checks on the original branch base. On the updated base `2355ee34f`, SMOKE-RET-01 passes and the unrelated SMOKE-DASH-01 still fails, so the full visual check reports 9/10. Chromium passed 3/3 handoff cases and 3/3 return scan interactions with the 1440px and 390px handoff views inspected.

AC-RET-02-07 HTTP regression: the fixture sends a correlation ID containing the digits of the invalid numeric input. The response must retain that ID in metadata and never reflect the submitted value in the canonical error. Searching the whole response reproduced a false failure; the scoped error assertion passes on PostgreSQL 16.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/return-scans/return-scans.unit.spec.ts src/return-scans/return-scan-http.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RET-02-01 | `return-scans.unit.spec.ts` | RED with the UUID check on the audit correlation id removed: the phone-like id reached the audit row. GREEN: pass. |
| AC-RET-02-02 | `return-scans.unit.spec.ts` | RED with the key replay disabled: the resent scan got 409 instead of its receipt. RED with the retry on a unique violation removed: the raced scan surfaced a raw P2002. GREEN: pass. |
| AC-RET-02-03 | `return-scans.unit.spec.ts` | RED with every readable parcel treated as receivable: tenant-wide search received a parcel of an ungranted warehouse. GREEN: pass. |
| AC-RET-02-04 | `return-scan-http.unit.spec.ts` | RED with the repeated-key check removed: `{"waybill":"A","waybill":"B"}` was accepted. GREEN: pass. |
| AC-RET-02-05 (merge review m1) | `return-scan-http.unit.spec.ts` | RED at `d34fa92d`: the reader answered a 5000-byte declared body itself (`res.end`) instead of continuing to the guards. GREEN: every oversized, chunked-oversized, non-JSON, malformed, hex-length and repeated-key body continues and raises 413/415/400 only from `throwScanBodyProblem`. Supertest adds anonymous 401 and unpermitted 403 for a malformed, oversized and non-JSON body; the authorized 400/413/415 rows are unchanged. |
| AC-RET-02-01…05 | both unit files | GREEN: 7 of 7 pass. |
| AC-RET-02-06 | `return-scan-receipt.unit.spec.ts`, `return-scan-device-time.unit.spec.ts` | RED with the device time dropped from the receipt write: the stored and returned `device_scanned_at` were null. GREEN: pass; an A1 scan keeps its `sha256('{"waybill":…}')` hash. |
| AC-RET-02-07 | `return-scan-device-time.unit.spec.ts` | GREEN: no offset, impossible dates, hour 24, second 60, non-strings, 5 min + 1 s ahead and 30 days + 1 s behind are `device_scanned_at` INVALID; both window edges pass. |
| AC-RET-02-08 | `return-scan-receipt.unit.spec.ts` | RED with the path guard limited to `/condition` again: `/returns/scans/%FF` was not rewritten. GREEN: pass. |
| AC-RET-02-01…08 | five `return-scans` unit files (with FEAT-RET-03) | GREEN: 18 of 18 pass with `bun test` from `apps/api`. |
| AC-RET-02-06…08 | `return-scans.supertest.spec.ts` | Written and type-checked (`tsgo -p tsconfig.spec.json`), not run locally (no database by rule). |
| AC-RET-02-01…05 | `return-scans.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/840-return-scan-receipt.txt` for the isolated gate. |
| AC-RET-02-09…10 | `apps/web/src/tests/return-scan.test.ts`, `apps/web/e2e/return-scan.interactions.spec.ts` | Unit tests cover waybill normalization, receipt decoding, and error mapping (409 duplicate/not-expected/conflict, 404/403 ownership/scope, 503 retryable, 401 session); Playwright Chromium + axe suite verifies scan receipt creation, session receipt list + next-step links, 409 duplicate banner with existing receipt links, 404/403 ownership banners, 503 idempotent retry preserving `Idempotency-Key` + `device_scanned_at`, and 401 session redirect. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-02 --file docs/product-spec/work-items/FEAT-RET-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/return-scans/return-scans.unit.spec.ts src/return-scans/return-scan-http.unit.spec.ts src/return-scans/return-scans.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Merge review m1 (Codex, exact head `d34fa92d`): CHANGES_REQUIRED. P1: the route-scoped reader answered malformed JSON 400 before `SessionGuard` (401) and `PermissionsGuard` (403), against D4 and AC-RET-02-05. Fix: the reader records every transport problem (400/413/415) and continues; the controller raises it after the guards and the shop check. The same class covered the 413 and 415 paths, which now also wait for authorization; the AC-RET-02-04 415 supertest uses an authorized session.
- Round m2: pending.

## Residual limitations

Receipts can be taken only once FEAT-TRK-01…03 set canonical return statuses. The device scan time is informational: it is the device's clock, bounded but not proven (D9). The HTTP + PostgreSQL suite was not executed locally.
