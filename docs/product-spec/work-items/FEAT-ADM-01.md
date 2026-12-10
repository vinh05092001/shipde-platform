# FEAT-ADM-01 — Ship Dễ operators can see which carrier catalog revisions exist and which one is live

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADM-01` |
| Feature ID | `FEAT-ADM-01` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 130, S11, EPIC-REPORT (Reporting, billing and administration) |
| Dependencies | `TASK-FOUND-04` (MERGED). Uses the merged carrier catalog tables (`FEAT-CAR-01`), sessions (`FEAT-AUTH-06`) and the PLATFORM_ADMIN role (`FEAT-AUTH-02`). The finance usage slice reads the billing ledger of `FEAT-BIL-01` and `FEAT-BIL-02`. Depends on no open branch. |
| Assigned author | `CODEX` (A3 assigned 2026-12-06; platform overview and finance usage assigned 2026-12-08) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | `HIGH` — the platform slices read counts and recorded billing usage across all shops and require an active, shopless administrator |
| Allowed paths | Slice A3 paths under Author boundary and the platform overview and finance usage slices below; field-error slice (09/12): `apps/web/src/features/admin-catalog-drafts/AdminCatalogDraftsPanel.tsx`, `apps/web/e2e/admin-catalog-drafts.interactions.spec.ts`, this Work Item |
| Reviewer | Fresh independent high-tier cross-family review of the exact implementation head |
| Branch | `feat/feat-adm-finance-usage-preview` |
| Pull Request | A1 #775, B #956, A2 #916, and B2 #1126 merged. A3 was authored on `feat/feat-adm-01-a3-catalog-publish`. Platform overview #1316 merged from `feat/feat-adm-admin-overview`. Finance usage is #1319. |

A1 was authored on `feat/feat-adm-01-a1` in `.worktrees/adm01-a1` at `3144d33b`, A2 in `.worktrees/adm01a2` at `0577cae1`, and B on `feat/feat-adm-01-b` in `.worktrees/adm01b` at `9fd7da06`.

## Platform overview slice — operator decision 2026-12-08

Codex owns the local implementation on `feat/feat-adm-admin-overview` in `.worktrees/1208-admin-overview` from `6c0786f09a7d314e91d258fac3ce5e10acb5e4d4`. This read of the platform shop registry belongs to FEAT-ADM-01. Allowed paths are the auth module registration and overview controller/query/test in `apps/api/src/auth`, body-free GET registration in `apps/api/src/body-parsers.ts`, API test manifest, admin root, shop navigation, `apps/web/src/features/admin-overview`, shell navigation, related web tests, additive OpenAPI and generated/shared contracts, this item and its register entry.

| Acceptance | Evidence |
|---|---|
| An active platform admin with a shopless session sees every shop status and account role, including users without shops in platform totals. Shop details expose only shop id, name and counts by stored account role. | HTTP and PostgreSQL fixtures, including tenant denial and shops without users. |
| New registrations use merchants.created_at within inclusive Vietnam calendar dates (up to 93 days). Weeks begin Monday. Zero buckets and partial boundary periods are included. Per-shop results use pages of ten. | Boundary, input validation and pagination checks. |
| /admin supports pending, empty, failure, recovery and forbidden states, desktop and mobile. Revenue reads “Chưa có nguồn hạch toán”. | Browser checks at 1440 and 390 pixels. |

The read endpoint is `GET /api/v1/admin/overview`. Registration windows affect only new shops. Other counts include registered shops and accounts in every status. The account grouping uses `users.role`. The web offers 7, 30 and 90 days ending on the Vietnam date when the page opened.

- Operator follow-up (2026-12-10, base `fcd29efbe`). The `/admin` registration chart has a dated breakdown including zero periods. Revenue shows “—” with “Chưa có nguồn hạch toán”. The tiles summarize platform totals and registrations; the period controls filter registrations and reset shop pagination. Both tables stack at 390px.
- Browser evidence and allowed test paths: `apps/web/e2e/admin-overview.interactions.spec.ts` verifies zero periods and filter resets. All six cases in `apps/web/e2e/feat-auth-02-admin-root-production.spec.ts` passed, including 24px/16px gutters and axe checks at 1440px and 390px.

Local verification from this checkout:

- `bun test ./src/auth/admin-overview.supertest.spec.ts` in `apps/api` against a private migrated PostgreSQL 16 instance. Before the route existed the request returned 404 instead of the expected 401. After implementation the HTTP fixture suite passed, including pagination and the local-date boundaries.
- `bun run playwright test e2e/feat-auth-02-admin-root-production.spec.ts --workers=1` in `apps/web` against the production build. Six cases cover KPIs, filters, paging, pending, empty, retry and denial. Both viewports pass the accessibility and horizontal overflow assertions. The suite saves screenshots in its test output.
- API and web TypeScript checks, production web build, shell navigation test, OpenAPI generation/drift check and focused lint pass locally. Independent review and hosted CI are pending.

## Platform finance usage slice — operator decision 2026-12-08

Codex authored this slice on `feat/feat-adm-finance-usage-preview` in `.worktrees/1208-ui-admin-finance` from `6c0786f09a7d314e91d258fac3ce5e10acb5e4d4`. It was first registered as a separate `FEAT-ADM-FINANCE` item. That ID is not in the master feature catalog, so the slice belongs here as a platform administration read. The operator decision of 2026-12-08 authorizes an active shopless PLATFORM_ADMIN session to read recorded billing usage for all active shops, one Vietnam calendar month per request. The operator excluded export and tenant drill-down. The authority for the aggregate and UI is `8570cd792:docs/ai-audit/platform-admin-finance-preview.md`. DEC-009/010/012/015 and BR-BIL-01…03 govern ledger separation and billing grain.

Allowed paths are `apps/api/src/admin-finance/**`, `apps/api/src/app.module.ts`, `apps/api/test-manifest/*-admin-finance.txt`, `apps/web/src/app/admin/finance/**`, the shell `AppShell.tsx` and `navigation.ts` with the shell navigation test, `apps/web/e2e/admin-finance.interactions.spec.ts`, additive OpenAPI and generated contracts, this item and its register entry.

| Acceptance | Evidence |
|---|---|
| Authorize before validation, bind all joins to the active population, audit safely and disable caching. | HTTP and PostgreSQL fixtures, including denial and an excluded shop. |
| Use half-open Vietnam months, original charge prices and deduplicated ledger identities. | Window boundary checks and a price change between original charge and waiver. |
| Reconcile component amounts and signed units against A/B merchant statements. | Reconciliation fixtures against the usage statement. |
| Distinguish empty, complete, partial and unpriced coverage. Bound numeric output and fail closed. Read consistently during concurrent adjustments. | Zero and missing prices, a blocked reader during concurrent reinstatement, and a redacted retryable 503 on database failure. |
| Only billing sources contribute. Revenue, adjustments, costs and profit keep their unavailable reasons. | A bank-backed carrier transfer is excluded. Accounting figures return null with `SOURCE_ABSENT`. |
| Admin navigation and month history reach a read-only Vietnamese summary with distinct pending, success, empty, session, forbidden and retry states. | Chromium journeys and Axe at 1440 and 390 pixels. |

The read endpoint is `GET /api/v1/admin/finance/usage-preview`. The platform menu lists overview, shops, carrier catalog, background jobs and finance for an active shopless administrator.

Local verification from this checkout:

- `bun test ./src/admin-finance/preview.supertest.spec.ts` returned 404 for the expected 401 and 200 cases before implementation. Afterwards 12 tests passed across the two finance and two usage-statement suites against migrated PostgreSQL.
- `bun run test:interactions admin-finance.interactions --workers=1` ran four passing Chromium journeys. They cover loading, coverage states, failure and retry, keyboard focus, URL history, empty-month recovery, and replacement or expiry of the session.
- Screenshots are in `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/admin-finance/{before,after}-{1440,390}.png`. Both widths passed the overflow check and the WCAG A/AA Axe scan.
- The OpenAPI contract generated and checked without drift after the merge with #1316.
- AC6 month navigation regression (2026-12-09). A delayed February response reproduced the hosted failure when the test switched to April after checking only the month field. Waiting for February's unpriced state passed with the same delay. All four Chromium journeys passed with strict request-failure checks enabled.

## Business outcome

FEAT-CAR-01 made the carrier catalog a platform-owned, revisioned reference and introduced `CATALOG-2026-10-31`. A1 gave operators an inventory of revisions with counts for carriers, services, statuses, fee components and mappings. A2 added draft creation and row edits. A3 lets an operator publish a complete draft as a new immutable row set and switch the revision that every shop reads (BR-CAR-01, CAR-GAP-01).

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog §11](../docs/01-product/MASTER-FEATURE-CATALOG.md#11-reporting-billing-and-administration) | FEAT-ADM-01: reference/config management of carriers, services, fees, statuses and calendars. |
| [FEAT-CAR-01](FEAT-CAR-01.md) | BR-CAR-01 platform-owned revisioned catalog, later revisions published by FEAT-ADM-01, never updated in place; BR-CAR-09 platform audit `PLATFORM_CARRIER_CATALOG_UPDATED` for changes; CAR-GAP-01/03. |
| [Actors](../docs/01-product/ACTORS-PERSONAS.md) | SYSTEM_ADMIN: platform configuration; no default business-data browsing. |
| [Admin shops (FEAT-AUTH-02)](FEAT-AUTH-02.md) | Precedent: platform operations are authorized by the PLATFORM_ADMIN role, not by a tenant permission. |
| [Security](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Session guard, no unmasked PII in logs, canonical errors with correlation ID. |

## Preconditions and dependencies

The five catalog tables (`carriers`, `carrier_services`, `canonical_status_references`, `fee_component_references`, `catalog_compatibility_mappings`), each with a `catalog_revision` column and index, and the `CATALOG_REVISION` constant in `@shipde/contracts` are on main (FEAT-CAR-01). Sessions with the inactivity rule and the PLATFORM_ADMIN role are on main. No other open branch is required.

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The sources leave the following open; Claude decided them under the Operator's standing authorization (2026-12-02). The Operator may override; the dependent rows then change before A2.

1. **D1 — Audience.** An active PLATFORM_ADMIN user without a shop (`merchant_id` null). `SessionGuard` proves the session; the service then re-reads the session (ACTIVE, not revoked, before expiry and the `inactivityThreshold` exported by `SessionService`) and the user role and status with ordinary reads inside the read transaction. No `PermissionsGuard`: the tenant permission catalog has no platform capability, as in FEAT-AUTH-02. Shop users, including owners, get 403. Read-only, so no FOR UPDATE locks.
2. **D2 — Consistency.** The revision list and every count are read in one RepeatableRead transaction after authorization.
3. **D3 — Listing and bound.** A revision is listed when any of the five tables has a row for it. The database returns the distinct revisions in descending identifier order (newest first for `CATALOG-YYYY-MM-DD` identifiers), limited to 101; the response keeps 100 and sets `meta.truncated` when more exist. No pagination: revisions are few and platform-published.
4. **D4 — Disclosure and counts.** A closed summary: `catalog_revision`, `live` and counts of carriers, services, statuses, fee components, mappings and unmapped mappings (`disposition` UNMAPPED) for exactly the listed revisions. A table without rows for a revision counts 0. `meta.live_revision` is `CATALOG_REVISION`, the revision tenant reads serve, even when it has no rows. No row content is returned.
5. **D5 — No input.** The route takes no query parameters; unknown ones are ignored.
6. **D6 — Placement and transport.** New `admin-catalog` module, route `GET /api/v1/admin/carrier-catalog/revisions`, its own catch-all filter. Success and error bodies are written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304. A request body is drained unread before the global JSON parser, so a malformed or oversized body cannot bypass the envelope. Failures log only the error class, with the correlation ID only in UUID form (`withheld:<uuid>` otherwise).

## Slice A2 — draft revisions and row edits (AC-ADM-01-07)

Merged in #916. A Ship Dễ platform operator creates a draft revision as a copy of the live row set, then corrects individual rows of the draft. The live rows never change. Every change writes a platform audit row (no shop). Covers AC-ADM-01-07. Claude decided D7–D12 under the Operator's standing authorization (2026-12-04).

7. **D7 — Draft register.** New table `carrier_catalog_drafts` (`catalog_revision` primary key, `source_revision`, `status` default `DRAFT`, `created_by`, `created_at`). Only a revision registered there with status `DRAFT` accepts edits; the live revision and every revision created before A2 are not registered and are therefore never edited. A3 moves a draft to `PUBLISHED`.
8. **D8 — Create.** `POST /api/v1/admin/carrier-catalog/revisions` with exactly `{"catalog_revision":"CATALOG-YYYY-MM-DD"}`: a real calendar date, sorting after the live revision (so A1 lists it newest first). The register row is inserted with `ON CONFLICT DO NOTHING`, so a concurrent create of the same identifier waits and then gets 409 `CATALOG_REVISION_EXISTS`; an identifier that already has rows in any catalog table gets the same 409. In the same READ COMMITTED transaction, under a `FOR SHARE` lock on the operator's user row (as FEAT-ADM-02 D10), every row of the five live tables is copied with new ids; services are re-linked to the copied carrier of the same code. 201 returns the identifier, source revision, status and the copied row counts.
9. **D9 — Edit.** `PATCH /api/v1/admin/carrier-catalog/revisions/{revision}/{kind}/{id}`, `kind` one of `carriers`, `services`, `statuses`, `fee-components`, `mappings`. The body is a JSON object with at least one editable field and nothing else: carriers `name`, `description` (nullable), `is_active`; services `name`, `description`, `is_active`; statuses `label`, `description`; fee components `name`, `description`, `is_refundable`, `vat_applicable`; mappings `disposition` and `canonical_code` together. Codes, keys, revision, stage order and evidence are not editable. Text is trimmed, non-empty and within the column length (`description` at most 2000 characters). A mapping is `UNMAPPED` with `canonical_code` null, or `MAPPED` with a code that exists in the same draft for its domain (status, fee component or carrier). 200 returns every editable field of the row after the change.
10. **D10 — Edit concurrency and errors.** The draft register row is locked `FOR UPDATE`, so edits of one draft serialize (and A3 publish will take the same lock). Order: session and role (401/403), then input (400 `VALIDATION_ERROR` with the field names only, or 404 for an unknown kind, a malformed revision or a non-UUID id), then 409 `CATALOG_REVISION_NOT_EDITABLE` for a revision that is not a draft, then 404 `RESOURCE_NOT_FOUND` for a row not in that draft. The last write wins inside a draft; the audit trail keeps every before/after.
11. **D11 — Audit.** Platform audit rows (`merchant_id` null, actor the operator, `reason` `correlation_id:<uuid>` only for a UUID correlation): `PLATFORM_CARRIER_CATALOG_DRAFT_CREATED` (entity `CarrierCatalogRevision`, new value source and counts) and `PLATFORM_CARRIER_CATALOG_ROW_UPDATED` (entity the row model, old and new value of the changed fields plus the revision). `PLATFORM_CARRIER_CATALOG_UPDATED` stays reserved for publish (A3, BR-CAR-09).
12. **D12 — Transport.** One route-scoped reader for the two write routes, registered where the A1 body skip was: it keeps the text of a UTF-8 `application/json` body up to 4 KB (larger gets the canonical 413) for the service to parse after authorization, and rewrites an undecodable path segment to a fixed unknown value so the service answers its own 404. Other methods on the list route keep the A1 drain. The filter now passes through a well-typed `fields` list on a 400. Responses keep `res.end` and `Cache-Control: private, no-store`.

Deferred from A2: listing a draft's rows, the draft status in the A1 list, adding or deleting rows, discarding a draft (A3 or later); publish (A3); screen (B); calendars.

## Author boundary

Claude authors A1: a bounded read on merged code with no side effect; Codex reviews. A1 paths:

- `apps/api/src/admin-catalog/**`, one module registration in `apps/api/src/app.module.ts`, the body skip in `apps/api/src/body-parsers.ts`, the exported `inactivityThreshold` helper in `apps/api/src/session/session.service.ts` (byte-identical to the FEAT-ADM-02 helper), the test manifest `apps/api/test-manifest/510-admin-carrier-catalog.txt`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-ADM-01 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 adds draft revisions (copy of the live set) and row edits in `apps/api/src/admin-catalog/**` with platform audit, plus the draft register migration and model, the reader in `body-parsers.ts` (replacing the A1 skip registration), the `tooLarge` export in `apps/api/src/admin-jobs/outbox-command-body.ts`, OpenAPI and generated contracts, and the manifest `apps/api/test-manifest/511-admin-catalog-drafts.txt`; A3 adds publish (switching tenant reads from the constant to a published pointer, with `PLATFORM_CARRIER_CATALOG_UPDATED`); B adds `apps/web/src/app/admin/catalog/**`. Calendars are a later slice.

B paths: `apps/web/src/app/admin/catalog/page.tsx`, `apps/web/src/features/admin-catalog/**`, `apps/web/src/tests/admin-catalog-revisions-decode.test.ts`, `apps/web/e2e/admin-catalog-harness.ts`, `apps/web/e2e/admin-catalog*.interactions.spec.ts`, this Work Item, its register row and its TRACEABILITY row. No API, contract or migration change.

A3 checkout `.worktrees/20261206-adm01a3-catalog-publish` is based on `5f88824bcc87a2eec8d66b8a975ab86dbb000e41`. The operator approved AC-ADM-01-08 and assigned this checkout to one writer. A3 paths are `apps/api/src/admin-catalog/**`, `apps/api/src/carrier-catalog/**`, `apps/api/src/rate-versions/rate-version-catalog*`, its approval test fixture `rate-version-review.unit.spec.ts`, `apps/api/src/serviceability/serviceability.service*`, `apps/api/src/shipping-recovery/live-read.ts`, `prisma/schema.prisma` and the additive A3 migration, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/index.ts` and generated `openapi.ts`, this Work Item, its register row and its TRACEABILITY row. A later slice owns publish UI, draft recovery controls and any calendar changes.

## Slice sizing rule

A1 is about 300 hand-written production lines (module about 220, OpenAPI about 80, wiring about 10); generated contracts are outside the estimate. Every file stays under 300 lines.

## In scope

A1: the guarded revision inventory with per-table counts, the live flag and truncation, canonical errors with `meta.correlation_id`, body skip, OpenAPI and generated types, unit tests and Supertests.

## Out of scope

A1: creating, editing or publishing a revision (A2/A3). A2: publishing and changing which revision tenants read (A3); listing draft rows, adding or deleting rows, discarding a draft; calendars; UI (B).

## Business rules and edge cases

- Every request re-reads the session and role in the read snapshot; a session revoked, expired or idle past the limit gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
- Shop users and suspended operators get 403 without data.
- An empty catalog returns `data: []`, `truncated: false` and the live revision in meta.
- The counts query never runs with an empty revision list.
- Repeated GETs are safe and change no row.

## Constitution check

- [x] **Tenant scope**: no tenant data is read or returned; the catalog is platform-owned. Shop sessions are denied.
- [x] **RBAC & permissions**: `SessionGuard` plus a live PLATFORM_ADMIN re-read in the transaction (D1).
- [x] **Audit & sensitive data**: no PII in responses or logs; a read changes nothing, so no audit row (A2/A3 audit changes).
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: no carrier operation.
- [x] **Tests at the lowest useful level**: bounding, counting, error mapping and body skip by unit tests; HTTP + PostgreSQL for authorization and counts.

## UI states

Slice B at `/admin/catalog`: loading, empty catalog, revision table with the live badge and counts, truncated notice, forbidden for non-operators, session-expired sign-in, 503 retry with correlation ID.

## Slice B — revision inventory screen (AC-ADM-01-09, AC-ADM-01-10)

Merged in #956 from `feat/feat-adm-01-b`. A Ship Dễ platform operator opens `/admin/catalog` and sees the A1 inventory: every catalog revision newest first, which one shops read, and how complete each one is. Read-only; it uses only the merged A1 route and depends on no open branch (A2's draft routes are not called). Claude decided D13–D16 under the Operator's standing authorization (2026-12-04); A2 holds D7–D12, so A3 starts at D17.

13. **D13 — Access is the API's answer.** The screen never guesses access from the login profile: it calls `GET /api/v1/admin/carrier-catalog/revisions` with the stored session and shows what the API decides. 401 and 403 are decided on the status line alone, before (and without) reading the body. A 401 signs out only the session that asked (a newer login from another tab stays) and shows the sign-in panel; a 403 shows the forbidden panel with the header correlation ID and a recheck. Once access is denied no answer is applied, not even a 200 already in flight, until the recheck sends a fresh read. It reuses the FEAT-ADM-02 Slice B stored-token helpers and state panels.
14. **D14 — Strict decode.** A 200 is shown only if it matches A1 exactly: each item has exactly `catalog_revision` (non-empty, at most 40 printable characters as the column allows, unique in the list), `live` and `counts` with exactly the six non-negative integer counts, and `unmapped_mappings` not above `mappings`; at most 100 items; `meta` has a printable `correlation_id`, a non-empty `live_revision` and a boolean `truncated`; an item is `live` exactly when its revision equals `meta.live_revision`; `truncated` is true only with 100 items. Anything else is an error with no partial data. Server messages are never shown; each failure has fixed Vietnamese text and the correlation ID.
15. **D15 — Display.** Rows keep the server order (A1 D3). The live row carries a "Đang phục vụ cửa hàng" badge; the live revision is also named above the table, with a note when it has no rows. Counts use vi-VN grouping; a non-zero unmapped count is shown as a warning. A truncated answer shows a notice that older revisions are left out. An empty catalog shows its own state. Reload re-reads; nothing is cached (the API sends `no-store`).
16. **D16 — Placement.** New `apps/web/src/app/admin/catalog/page.tsx` and `apps/web/src/features/admin-catalog/**`. One `h1` per page; no second banner landmark. No entry in the shell navigation: its menu filters by tenant permission, and a shopless operator has none (the same gap as `/admin/jobs`); the route is reached by URL.

Deferred from B: draft creation and row editing on screen (needs A2 merged), publish (A3), the draft status in the list, a shell navigation entry for platform operators, calendars.

## API, event and data impact

- `GET /api/v1/admin/carrier-catalog/revisions` → `data[]` of `CarrierCatalogRevisionSummary`, `meta { correlation_id, live_revision, truncated }`. 401, 403, 503. Additive.
- No schema change, migration, event or job in A1.
- A2: `POST /api/v1/admin/carrier-catalog/revisions` → 201 `CarrierCatalogDraftResponse`; `PATCH /api/v1/admin/carrier-catalog/revisions/{revision}/{kind}/{id}` → 200 `CarrierCatalogRowResponse`. 400, 401, 403, 404, 409, 413, 503. Additive. New table `carrier_catalog_drafts`; no event or job.
- A3: `POST /api/v1/admin/carrier-catalog/revisions/{revision}/publish` → 200 `CarrierCatalogPublishResponse`. 400, 401, 403, 404, 409, 413, 503. The revision-list and tenant-read schemas keep their existing shape. New tables `carrier_catalog_live` and `carrier_catalog_publications`. Publish writes the platform audit synchronously.

## Slice A3 — publish and switch tenant reads (AC-ADM-01-08)

17. **D17 — Command and authorization.** A shopless active PLATFORM_ADMIN submits `{}` as UTF-8 JSON for a real `CATALOG-YYYY-MM-DD` path revision. Reuse the A2 reader and its 4 KiB transport limit. Recheck the session and platform role in the write transaction with the A2 user-row lock before validating the path and body. An unknown or malformed revision gets 404, and a body outside the empty-object schema gets 400. The command returns the published revision, its previous live revision, and `PUBLISHED`.
18. **D18 — Completeness and stale drafts.** Each of the source's five row sets must be present. The draft must preserve those exact row identities, including the nullable carrier key on a global mapping. Every service must point to the matching carrier in the same revision, and each mapping must satisfy D9 and refer to a carrier in that revision where it names one. Incomplete or inconsistent drafts get `CATALOG_DRAFT_INCOMPLETE`. The draft's recorded source must still be live, and the candidate must sort after it. A competing publication makes other drafts from that source stale (`CATALOG_DRAFT_STALE`); operators can create a fresh draft from the new live revision.
19. **D19 — Atomic publication and replay.** At READ COMMITTED, lock the singleton pointer, then use the same register-row lock as edits. Check session validity again after lock waits. Append the immutable publication record, freeze the draft as `PUBLISHED`, advance the pointer, and write exactly one `PLATFORM_CARRIER_CATALOG_UPDATED` platform audit in that transaction. The audit stores the operator, the old/new revision metadata and UUID correlation under D11. The revision identifier identifies a publication for safe replay. Replays return its original predecessor and status even after a successor becomes live. They leave the pointer and audit history intact.
20. **D20 — Default and consumers.** The migration initializes the pointer and first history entry to `CATALOG-2026-10-31`, including an unseeded installation. A1 inventory reads it in the counts snapshot. Draft copying, tenant catalog lists/detail/compatibility lookup, serviceability, recovery and rate approval select it once per operation. Serviceability carries the selected revision through to the response. FEAT-QTE-02's code-defined fee taxonomy remains pinned to its original provenance (FEAT-QTE-02 residual limitation 5). The tenant catalog UI and publish UI are outside A3.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADM-01-01 | A1. Operator lists revisions with two test revisions: one with a carrier, a service and two mappings (one unmapped), one with a fee component | 200 newest first, exact counts with zeros, only the live revision flagged, live revision in meta, no ETag, request correlation | integration, HTTP + PostgreSQL |
| AC-ADM-01-02 | A1. No token, and an operator session idle past the limit | 401 UNAUTHENTICATED without next_action; 401 SESSION_INVALID with LOGIN and matching correlation; no data | integration, HTTP + PostgreSQL |
| AC-ADM-01-03 | A1. A shop owner and a suspended operator | 403 FORBIDDEN without data | integration, HTTP + PostgreSQL |
| AC-ADM-01-04 | A1. Bound the list and count per table | Database order kept, at most 100 with truncated flag, non-string rows dropped, zero defaults, foreign groups ignored | unit |
| AC-ADM-01-05 | A1. Map guard and service errors | Typed fields pass through, no field list; SESSION_INVALID always has LOGIN; non-canonical bodies rejected; logs keep only UUID correlation | unit |
| AC-ADM-01-06 | A1. A malformed JSON body is sent with the GET | Body drained unread; 200 canonical response; other routes untouched | unit and integration |
| AC-ADM-01-07 | A2. Operator creates a draft revision from the live one and edits a row | 201 with copied counts; a draft row changes, its live counterpart does not; editing the live revision gets 409; duplicate identifier 409; invalid body 400 with field names; shop user 403; platform audit rows for create and edit | integration, HTTP + PostgreSQL; unit for body, edit validation and reader |
| AC-ADM-01-08 | A3. Operator publishes a complete draft | Tenant reads and new draft copies use the new live revision. Only complete, current-source drafts can publish. An edit and publish serialize. Competing publishes preserve one winner per source. Replay preserves the original response and exactly one platform audit per publication. | integration, HTTP + native PostgreSQL |
| AC-ADM-01-09 | B. Operator opens `/admin/catalog` with the live revision and an older one, then an empty catalog and a truncated answer | Loading state, rows in server order with counts, the live badge only on the live row, the live revision named above the table, unmapped warning, truncated notice, empty state, response correlation ID; reload re-reads | Playwright interaction (stubbed HTTP) and web unit |
| AC-ADM-01-10 | B. Access and failures on `/admin/catalog`: 403, 401, a 401 for a session another tab replaced, 503, off-contract answers | 403 forbidden panel with correlation and recheck, no rows; 401 signs out and offers sign-in; a newer login stays; 503 retry with correlation, server text never shown; off-contract answers are errors with no partial data | Playwright interaction (stubbed HTTP) and web unit |
| AC-ADM-01-11 | B2. Platform operator creates a `CATALOG-YYYY-MM-DD` draft revision from live and edits a draft row on `/admin/catalog/drafts`; non-admin 403 and 401 are handled safely | Strict `CATALOG-YYYY-MM-DD` calendar validation, per-kind editable field builders (`carriers`, `services`, `statuses`, `fee-components`, `mappings`), closed-schema draft & row decoders, AxeBuilder 0 violations; 403/401 never echo raw server text | unit + Chromium interaction + AxeBuilder |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-04 to AC-06) and Supertests (AC-01 to AC-03, AC-06).
- [x] `T02` Implement module, service, filter, body skip and contract to pass `T01`.
- [x] `T03` A2: failing tests for AC-07, then drafts, edits and audit.
- [x] `T04` A3: prove AC-08 with failing HTTP tests followed by the publish implementation and focused verification.
- [x] `T05` B: failing decode unit test and interaction specs for AC-09/10, then the `/admin/catalog` screen.

## Author checklist

- [ ] Run pnpm ai:check and paste its summary in the PR (controller runs it in the isolated gate).

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-ADM-01 --file docs/product-spec/work-items/FEAT-ADM-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-catalog/admin-catalog.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-catalog/admin-catalog.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/admin-catalog/admin-catalog.service.ts:91` — D1 session and role re-read; bounded revision union at `:47`, counts at `:67`.
- `apps/api/src/admin-catalog/catalog-revisions.ts:24` — D3 bound and truncation; D4 summaries at `:38`.
- `apps/api/src/admin-catalog/admin-catalog.filter.ts:53` — catch-all filter; pass-through at `:31`, log correlation at `:23`.
- `apps/api/src/admin-catalog/admin-catalog-body.ts:13` — GET body drained before the global parser, registered at `apps/api/src/body-parsers.ts:17`.
- `apps/api/src/admin-catalog/admin-catalog.controller.ts:19` — guarded GET.
- `apps/api/src/session/session.service.ts:21` — shared inactivity threshold.
- `docs/product-spec/contracts/openapi.yaml:2573` — listAdminCarrierCatalogRevisions; schemas at `:5298`.
- `prisma/schema.prisma:1449` — existing catalog models.
- A2 `apps/api/src/admin-catalog/catalog-draft.service.ts:70` — D8 create: register insert `ON CONFLICT DO NOTHING` at `:77`, copy of the five tables, audit at `:121`; D9/D10 edit at `:136` with the draft `FOR UPDATE` lock at `:143`, audit at `:161`, mapped-code check at `:185`.
- A2 `apps/api/src/admin-catalog/catalog-drafts.ts:23` — editable fields per kind; identifier `:113`, path target `:120`, body `:143`, mapping rule `:171`.
- A2 `apps/api/src/admin-catalog/admin-catalog-body.ts:87` — D12 reader (path rewrite at `:34`); filter field list at `apps/api/src/admin-catalog/admin-catalog.filter.ts:55`; routes at `apps/api/src/admin-catalog/admin-catalog.controller.ts:62` and `:71`.
- A2 `prisma/schema.prisma:2499` and `prisma/migrations/20261205130000_feat_adm_01_catalog_drafts/migration.sql` — D7 register; OpenAPI `docs/product-spec/contracts/openapi.yaml:2890`, `:2928`, schemas at `:10018`.
- B `apps/web/src/features/admin-catalog/catalog-api.ts:73` — D14 strict decode; D13 status-line 401/403 at `:122`.
- B `apps/web/src/features/admin-catalog/useCatalogRevisions.ts:43` — D13 denial lock and epoch; recheck at `:59`.
- B `apps/web/src/features/admin-catalog/CatalogRevisions.tsx:95` — D15 states; live summary at `:51`, truncated notice at `:66`.
- B `apps/web/src/app/admin/catalog/page.tsx:19` — D13/D16 page; only the session that got the 401 is dropped.
- A3 `apps/api/src/admin-catalog/catalog-publish.service.ts` — D17–D19 authorization, transaction, audit and replay. `catalog-completeness.ts` checks source identities, service links and mapping targets. The A3 migration installs the publication history and live pointer.
- A3 `apps/api/src/carrier-catalog/live-revision.ts` supplies the same selector to inventory, draft copy, tenant list/detail/compatibility, serviceability, recovery and rate approval.

## Verify & RED

Unit: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-catalog/admin-catalog.unit.spec.ts`.

- RED (2026-12-02, revision page without the 100 bound and the filter passing `fields` through): pass 2, fail 2 (AC-04 bound, AC-05 pass-through).
- GREEN: pass 4, fail 0, skipped 0.

A2 unit (2026-12-04, `bun test` from `apps/api`): `src/admin-catalog/catalog-drafts.unit.spec.ts` and `src/admin-catalog/catalog-draft-body.unit.spec.ts` pass 7, fail 0, together with the A1 and FEAT-ADM-02 command unit specs (17 pass). A2 Supertest `src/admin-catalog/catalog-draft.supertest.spec.ts` (manifest 511) was written and type-checked but not run by the author (no database locally); expected RED on the base: 404 for the POST and PATCH routes.

Supertest: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-catalog/admin-catalog.supertest.spec.ts` with an injected PostgreSQL `DATABASE_URL`. Not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: 404 for every request. The spec type-checks under a temporary tsconfig that includes it.

B web unit (2026-12-04, `bun src/tests/admin-catalog-revisions-decode.test.ts` from `apps/web`): all assertions pass. RED: with the live-flag rule removed from the decoder the test fails at `live flag on another revision`. The B interaction specs `apps/web/e2e/admin-catalog.interactions.spec.ts` (AC-09) and `apps/web/e2e/admin-catalog-access.interactions.spec.ts` (AC-10) type-check under the web tsconfig but run only in CI (no Playwright locally); expected RED on the base: the page module does not exist, so the bundle fails.

PR #916 remerge verification on Windows (2026-12-05), against `6837d6c48fbd481312123e08e68907c22ce700b1`. All 129 tracked migrations applied to a disposable PostgreSQL 16.9 database. Commands from `apps/api`:

- `bun test ./src/admin-catalog/admin-catalog.unit.spec.ts ./src/admin-catalog/catalog-drafts.unit.spec.ts ./src/admin-catalog/catalog-draft-body.unit.spec.ts ./src/admin-jobs/outbox-command.unit.spec.ts` passed all 17 tests.
- `bun test ./src/admin-catalog/admin-catalog.supertest.spec.ts` passed all 4 inventory HTTP tests.
- `bun test ./src/admin-catalog/catalog-draft.supertest.spec.ts` passed the draft create/edit HTTP test (AC-ADM-01-07).

A3 verification on Windows (2026-12-06), based on `5f88824bcc87a2eec8d66b8a975ab86dbb000e41`:

- **RED.** On the merged route set, `bun test ./src/admin-catalog/catalog-draft.supertest.spec.ts` passed A2. The AC-08 authorization test got 400 instead of 403 because the global parser handled malformed JSON before authorization. The incomplete-draft test got 404 instead of 409 because there was no publish route.
- **Migration and HTTP GREEN.** Applied all 142 SQL migrations with `psql -X -v ON_ERROR_STOP=1` on disposable native PostgreSQL 16.9. The pointer selected `CATALOG-2026-10-31` before any carrier rows were seeded. `bun test ./src/admin-catalog/catalog-draft.supertest.spec.ts` passed all four tests on both the migration-only and seeded catalog. The A1 inventory HTTP suite passed four tests. The standalone `bun src/carrier-catalog/carrier-catalog.supertest.spec.ts`, serviceability HTTP suite and shipping recovery HTTP suite passed. Serviceability exercised a locally decided `TESTING` account in AC-08. No real carrier calls were used.
- **Consumers and schema.** API source and spec typechecks, Prisma generation and schema validation, and 58 focused API unit tests passed. The web inventory decoder, two draft decoder tests and carrier catalog UI helper suite passed. The OpenAPI validator passed. Independent regeneration with the repository's OpenAPI TypeScript generator and Biome formatter matched `packages/contracts/src/openapi.ts` byte for byte. Comparing the YAML to the base after removing the one new path and one new schema yielded exact structural equality. The Windows sandbox denied subprocess spawning by the Prisma migration and contract wrappers, so SQL deployment and generator/formatter verification ran directly.
- **Scope.** Focused Oxlint, Biome, documentation validation and strict Work Item validation passed. Publish UI, Docker, WSL, CI gates and independent review were outside this authoring run.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | pending | pending | pending |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Draft creation and row edits are available from B2. A follow-up slice owns publish controls, adding/deleting rows and discarding a draft. Owner: this Work Item.
- Order is the database's descending identifier order, which is chronological only for `CATALOG-YYYY-MM-DD` identifiers. A2 requires that format for every new revision (D8).
- B has no shell navigation entry: the menu filters by tenant permission and a shopless operator has none. Owner: a later platform-navigation change.
- B interaction specs run only in CI (no Playwright locally).
- Each request counts rows across five catalog tables; the tables hold hundreds of rows per revision, served by the `catalog_revision` indexes.
- Independent review and CI for the A2 merge commit are pending.

## Field error verification

On `/admin/catalog/drafts`, a rejected draft code in "Tạo bản nháp từ bản live" and a rejected draft code, row id or value in "Lưu chỉnh sửa dòng nháp" now mark that field `aria-invalid`, tie it to the `role="alert"` message through `aria-describedby` and move focus to it. Editing the field clears the mark. Nothing is sent. `apps/web/e2e/admin-catalog-drafts.interactions.spec.ts` covers an empty draft code and an invalid row id. Typecheck and targeted lint and format passed.

## Bounded admin reads verification

Security review finding P1-d: the platform overview and the finance usage preview each start their transaction with `SET LOCAL statement_timeout = '5s'`, so a slow cross-shop aggregate ends the statement instead of holding a pooled connection. The finance preview preserves case-insensitive active status matching for legacy shops, verified with a mixed-case test fixture. `apps/api/src/admin-finance/admin-query-bounds.unit.spec.ts` checks both timeouts run before aggregate reads. The per-admin throttle bucket from the same finding ships with the global API throttle (P0-2). Unit tests, API typecheck and targeted format passed.
