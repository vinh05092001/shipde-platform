# FEAT-TRK-03 — Map raw carrier tracking statuses to canonical statuses, versioned, never guessed

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-03` |
| Feature ID | `FEAT-TRK-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 66, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 uses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01` capabilities and the `FEAT-CAR-01` carrier codes and canonical status taxonomy. It depends on no unmerged branch. `FEAT-TRK-01` (ingestion) and `FEAT-TRK-04` (timeline) consume the resolution later. |
| Assigned author | `MIMI` (Slice B UI, 2026-12-06; Slices A1–A3 by `CLAUDE`) |
| Difficulty | `L3` |
| Reuse Decision | IN_REPO — SessionGuard, RbacSeedGuard, PermissionsGuard, `RbacService.lockAndAuthorizeActor`, CanonicalApiException, CorrelationMiddleware, `applyBodyParsers`, `CarrierCodeEnum` and `CARRIER_BOUNDARY_ALIASES`. No new dependency. |
| Risk | MEDIUM. A guessed or stale canonical status drives wrong exceptions, COD and claim decisions downstream. |
| Allowed paths | `apps/api/src/tracking-status-mapping/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts` (D7 and D10 parser order), `apps/api/src/session/session.service.ts` (D6: export `isSessionExpired` only), `apps/api/test-manifest/540-tracking-status-mapping.txt`, `apps/api/test-manifest/541-tracking-status-mapping-publish.txt` (A2), `prisma/schema.prisma`, `prisma/migrations/20261202190000_feat_trk_03_tracking_status_mappings/**`, `prisma/migrations/20261205130000_feat_trk_03_a2_golden_status_crosswalk/**` (A2, data only), `apps/api/test-manifest/542-tracking-status-mapping-unmapped.txt` (A3), `apps/web/src/features/tracking-status-mappings/**`, `apps/web/src/app/admin/tracking-status-mappings/page.tsx`, `apps/web/src/tests/tracking-status-mappings.test.ts`, `apps/web/e2e/tracking-status-mappings.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and `docs/product-spec/docs/00-control/TRACEABILITY.md`. |
| Reviewer | Codex, independent cross-family review of the exact head |
| Branch | `feat/feat-trk-03-b-status-mappings-ui` |
| Pull Request | A1: #759 (merged). A2: #897 (merged). A3: merged. Slice B pending (`[FEAT-TRK-03] Slice B: tracking status mapping admin screen (/admin/tracking-status-mappings)`). |

## Business outcome

Each carrier reports progress in its own words ("delivering", "4", "Đang giao hàng"). Ship Dễ turns those raw statuses into one canonical shipment status so shops see one timeline, exceptions and COD follow-up across carriers. The translation comes from a versioned mapping, so a carrier's later wording change does not rewrite how an earlier event was read. A raw status nobody has mapped stays exactly as the carrier sent it and is marked unmapped; Ship Dễ never guesses a status for it. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-TRK-03: versioned mapping; unknown raw status preserved. |
| [BR-TRK-03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Unknown carrier status remains raw and enters the mapping work queue. |
| [UC-TRK-01](../docs/02-business/USE-CASES.md) and [AC-TRK-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Ingest → verify → dedupe → canonicalize; unknown status: preserve raw, mark mapping required, do not guess. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Carrier raw states never directly replace canonical history; mapping derives canonical transitions. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) and [schema.dbml](../docs/04-data/schema.dbml) | `TrackingEvent.raw_status` is never discarded; `TrackingEvent.canonical_status` is null if unmapped. |
| [FEAT-CAR-01](FEAT-CAR-01.md) CAR-GAP-05 and CAR-GAP-06 | Operational canonical taxonomy; golden GHN/GHTK crosswalk; unknown raw statuses resolve `UNMAPPED`/null and never default to `IN_TRANSIT`; GHN `delivery_fail` is `DELIVERY_FAILED`; GHTK `13` is unmapped. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `/tracking` resource group, canonical error envelope; adapters own status mapping and unknown-status preservation. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Track/view exceptions" capability (`shipment:track_exceptions`). |

## Decisions

Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization. The Operator may override; each choice is local to the slices named.

1. **D1 — Platform reference data, no production rows in A1.** A carrier's status vocabulary is carrier-wide, not per shop, so the tables carry no `merchant_id` and every shop reads the same rows. A1 ships the versioned store and the resolution read; no version is seeded, so production resolves every status `UNMAPPED`/`NO_EFFECTIVE_VERSION` until A2 publishes the FEAT-CAR-01 golden crosswalk as the first evidenced GHN and GHTK versions. Rationale: data and its provenance check are a separable review, and an empty store can only under-map, never guess. The cross-tenant check therefore asserts that two shops get identical results containing no shop data.
2. **D2 — Unknown means `UNMAPPED`, canonical null, raw kept.** The brief's "UNKNOWN" is expressed with the spec's vocabulary: `disposition: UNMAPPED`, `canonical_status: null` (data dictionary "null if unmapped", CAR-GAP-06) and `raw_status` returned byte-for-byte as submitted, with `reason` `NO_EFFECTIVE_VERSION` or `RAW_STATUS_NOT_MAPPED`. There is no catch-all canonical value. The mappable taxonomy is the twelve operational statuses of FEAT-CAR-01 without `DRAFT` (a carrier never reports a draft) and without command states; a database CHECK holds the explicit list, and the mapper also refuses any stored value outside it.
3. **D3 — Versions cannot overlap, enforced by the database.** A version has one start, `effective_from`, and is in force until the same carrier's next start. `(carrier_code, effective_from)` and `(carrier_code, version)` are unique, so one carrier's versions partition time and the version for an instant is exactly one row: the latest start at or before it. The boundary instant belongs to the later version. Versions also carry required `source` and `evidence_ref` (CHECK: not blank). "Blank" in every CHECK means made only of the characters JavaScript `trim()` strips (the resolver's rule), listed explicitly in a regular expression, because one-argument `btrim` strips ordinary spaces only. Rationale: no `effective_to` means no range to overlap and no `btree_gist` extension; retiring a mapping is a new version without that key. Versions are append-only: no update or delete API exists.
4. **D4 — Exact keys only.** A raw status maps only when it equals a key of the version in force, case-sensitively and without trimming or Unicode normalization; nothing falls back to an older version, another carrier, a prefix or a default. Rationale: carrier codes are opaque, and any folding is a guess. Stored keys are never blank (CHECK).
5. **D5 — API input.** `GET /api/v1/tracking/status-mappings/resolve` with `carrier_code` (canonical, or the documented boundary aliases `VTP`/`JT_EXPRESS` per CAR-GAP-04, looked up as own keys only), `raw_status` (1–100 code points, not blank, no C0/C1 controls or unpaired surrogates; same bound as the column) and optional `at` (RFC 3339 with seconds, an explicit zone and at most millisecond precision; impossible dates fail a round-trip check built with `setUTCFullYear`/`setUTCHours`, since `Date.UTC` reads years 0–99 as 1900–1999; an instant whose UTC form leaves 0000–9999 is `INVALID_FORMAT`; default now). PostgreSQL has no ISO year 0000, so an instant before 0001-01-01Z precedes every version and resolves `NO_EFFECTIVE_VERSION` without a database read. Values are type-checked before any pattern. Unknown parameters give one `query`/`UNKNOWN_FIELD`, repeated ones `INVALID_TYPE`; values and names are never echoed. A status code is not personal data, so a query string is acceptable.
6. **D6 — Result and access.** A valid request is 200 with `MAPPED` or `UNMAPPED`. Guards: RbacSeedGuard, SessionGuard and PermissionsGuard with `shipment:track_exceptions`; a session without a shop is 403. The read re-authorizes in the same RepeatableRead transaction against the session's shop, so a role or shop change between guard and read cannot use the old grant. The endpoint is read-only, so it uses ordinary reads, not `lockAndAuthorizeActor`'s FOR UPDATE locks (which would contend with role deletion and serialize every shop on the system role rows): the session (ACTIVE, not revoked, not past `expires_at` and not past the inactivity limit, via `isSessionExpired` exported from session.service.ts), the user (active, same shop) and the grant (`RbacService.getActorPermissions` on the transaction). A session that ended after the guard is 401 `SESSION_INVALID` with `next_action: LOGIN`. Responses are `private, no-store` and written with `res.end`, so no ETag is generated and the route never answers 304.
7. **D7 — Errors and body.** Own catch-all filter: an error passes through only with string `code` and `message`, boolean `retryable`, an absent or string `next_action` (shared guards send `LOGIN` or a Vietnamese sentence, e.g. PermissionsGuard's 403 `FORBIDDEN`; like the carrier-fallback filter, its content is not policed) and absent or well-formed `fields`, and is rebuilt from those members only; a 401 `SESSION_INVALID` without `next_action` gains `LOGIN`; any other 4xx is `HTTP_ERROR`; every 5xx and non-HTTP failure is a retryable 503 `SERVICE_UNAVAILABLE` without detail, logged by class name only with a structured `console.error` (production runs Nest with `logger: false`). Error responses are written with `res.end`, like success, so they carry no ETag. The route takes no body: a route-scoped guard registered in `applyBodyParsers` before the global JSON parser rejects any request body (malformed, oversized or not) unread with the canonical 400 `body`/`NOT_ALLOWED`, before authentication, so the global parser's non-canonical error is unreachable. `Content-Length` is read as a decimal number (`0` and `00` are empty, anything else non-numeric is a body); a chunked body is decided by its bytes: the first byte rejects at once, a zero-byte chunked body passes.
8. **D8 — HTTP test database and fixtures.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable. Its synthetic `VIETTEL_POST` versions use one of 5000 disjoint 64-day slots between the years 1001 and 1900 and a per-run tag of a full UUID (32 hex digits) for version labels and cleanup ownership; a concurrent run picking the same slot fails on the unique start and retries elsewhere, and can neither collide on a label nor delete another run's rows. Cleanup deletes by the run's evidence tag.


### Slice A2 decisions (2026-12-04, Claude, Operator standing authorization)

9. **D9 — Who publishes.** `POST /api/v1/admin/tracking-status-mappings/versions`. SessionGuard proves the session; inside the write transaction the operator's user row is held `FOR SHARE` and FEAT-ADM-02's shared `authorizePlatformAdmin` re-reads the session (ACTIVE, not revoked, not expired, not inactive) and requires an active `PLATFORM_ADMIN` with no shop. Shop roles, `shipment:track_exceptions` included, never publish platform reference data: 403 `FORBIDDEN`. The body is validated only after authorization, so a non-operator learns nothing about it.
10. **D10 — Command body.** A JSON object with exactly `carrier_code` (canonical code only: a write names the carrier unambiguously, so the read-side aliases are refused), `version` (1–40 code points), optional `effective_from` (the D5 instant format), `source` and `evidence_ref` (1–200 code points each) and `entries` (1–500 objects of exactly `raw_status`, with the D5 raw-status rule, and `canonical_status`, one of the twelve D2 statuses). Text is never blank by the JavaScript `trim()` rule and holds no C0/C1 controls or unpaired surrogates. A raw status repeated within the entries is refused (D4: one key, one reading). Any violation is 400 `VALIDATION_ERROR` naming field paths (`entries[3].canonical_status`) and reasons, never values, and nothing is stored. The body is read by a route-scoped reader in `applyBodyParsers` before the global JSON parser: at most 1 MiB, enough for 500 fully escaped entries (canonical 413 `PAYLOAD_TOO_LARGE`), UTF-8 `application/json` only (else 400 `body`/`INVALID_FORMAT` after authorization).
11. **D11 — Time only moves forward.** `effective_from` defaults to the server's current instant. A given start must not be earlier than the server's current instant, so a publication never changes how an instant already past reads (`effective_from`/`IN_PAST`), and it must be later than the carrier's latest existing start, so a version is never slotted between two others. Publications for one carrier are serialized by a transaction-scoped advisory lock. A start that is not after the latest, a repeated start or a repeated version label is 409 `MAPPING_VERSION_CONFLICT` and nothing is stored; the database's unique keys and CHECKs (D3) back this up and a unique violation is the same 409. Publishing is not an idempotent replay: a retry after a lost response gets the 409, and the stored version is visible through the resolve read.
12. **D12 — Audit.** The version, its entries and one platform audit row (`merchant_id` null, `action` `TRACKING_STATUS_MAPPING_VERSION_PUBLISHED`, `entity_type` `TrackingStatusMappingVersion`, `entity_id` the version id, `new_value` carrier, label, start, source, evidence and entry count, `reason` `correlation_id:<uuid>` per the audit-correlation rule) commit in one transaction, so no version exists without its audit row. Response 201 returns the stored version and its entries with `private, no-store`, written with `res.end` (no ETag). Errors use the D7 filter.
13. **D13 — Golden crosswalk as the first versions.** A data-only migration publishes, for GHN and GHTK, version `CAR-01-2026-10-31` with source `FEAT-CAR-01 golden crosswalk` and evidence `CATALOG-2026-10-31; HUMAN-DECISION-FEAT-CAR-01-2026-10-31`, holding exactly the CAR-01 `MAPPED` STATUS rows (GHN 17, GHTK 15; GHTK `13` absent, so it stays `UNMAPPED`), each with a platform audit row whose actor is `system:migration`. They start at `0001-01-01T00:00:00Z`, the first storable instant: no earlier evidenced version exists, so the baseline reads every earlier event, and every later change is an operator publication under D11. Viettel Post and J&T get no version (CAR-01 names none).

### Slice A3 decisions (2026-12-04, Claude, Operator standing authorization)

The queue table `tracking_unmapped_statuses` and its feed from polled scans shipped in FEAT-TRK-02 A3 (#988, D20/D21 there). The webhook feed waits for FEAT-TRK-01 (#760, not merged), which writes through the same `queueUnmapped`. A3 adds the operators' read of that queue; it writes nothing.

14. **D14 — Who reads the queue.** `GET /api/v1/admin/tracking-status-mappings/unmapped-statuses`. Like D9: SessionGuard proves the session, and inside one RepeatableRead snapshot FEAT-ADM-02's `authorizePlatformAdmin` re-reads the session and requires an active `PLATFORM_ADMIN` with no shop. Shop roles get 403 `FORBIDDEN`: mapping work is platform work, and the queue holds carrier vocabulary only. The query is validated only after authorization, so a non-operator learns nothing about it.
15. **D15 — Query and order.** Optional `carrier_code` (canonical code or a D5 boundary alias), `page` (1–100000, default 1) and `page_size` (1–200, default 50), each a single decimal value without sign or leading zero. Unknown parameters give one `query`/`UNKNOWN_FIELD`, repeated ones `INVALID_TYPE`, a bad value `INVALID_FORMAT`; values and names are never echoed. Rows are ordered by `last_seen_at` newest first, then `id`, so the page order is total and stable.
16. **D16 — Today's reading.** Each row carries `current`: the D2–D4 resolution of its carrier and raw status at the read's instant, through the version in force then. A queued status that a later publication maps shows `MAPPED` with that version, so operators can see what is already handled; one still unmapped shows the reason. The read loads, per carrier on the page, only the version in force and its entries for the page's raw statuses. A queued raw status longer than 100 code points (the queue column allows 128) can never be a key and is `UNMAPPED` without a lookup. The read never changes or removes a queue row; history is A4.
17. **D17 — Response, body and errors.** 200 with `data` (the rows) and `meta` (`correlation_id`, the applied `carrier_code` or null, `page`, `page_size`, `total`), `private, no-store`, written with `res.end` (no ETag). The route takes no body: the A1 route-scoped guard (D7) also covers this path, so any body is refused with 400 `body`/`NOT_ALLOWED` before authentication and `body-parsers.ts` is unchanged. Errors use the D7 filter.

## Out of scope

Importing mapping files (A2 accepts one JSON version per request), retiring or editing a published version (versions are append-only), writing the unmapped-status queue (FEAT-TRK-02 A3 for polling, FEAT-TRK-01 for webhooks), re-deriving canonical history when a version is published and wiring ingestion (A4, with FEAT-TRK-01/04), adapter runtime fixes (FEAT-TRK-01) and UI (B).

## Business rules and edge cases

- Never guess: a raw status absent from the version in force is `UNMAPPED`, even if an older version or another carrier maps it.
- Case, surrounding spaces and Unicode form are significant: `Delivered`, ` delivered` and `delivered` are three raw statuses.
- Before a carrier's first version there is no version in force (`NO_EFFECTIVE_VERSION`).
- The same input and data give the same result; the resolution writes nothing.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-03-01 | A1. A raw status that the carrier's version in force maps, including the CAR-01 golden cases GHN `delivery_fail` and GHTK `9`, `20`, `-1`. | MAPPED with the canonical status, the version label and its start; GHN `delivery_fail` is DELIVERY_FAILED, never RETURNING. | unit |
| AC-TRK-03-02 | A1. A raw status the version does not map: unknown text, a case or spacing variant, GHTK `13`, a prototype name, a stored value outside the taxonomy, another carrier's key. | UNMAPPED, canonical status null, reason RAW_STATUS_NOT_MAPPED and the raw status returned exactly as sent; never IN_TRANSIT or another default. | unit |
| AC-TRK-03-03 | A1. The instant is before the carrier's first version, just before a later version, or exactly at its start, where the later version dropped a key. | The version with the latest start at or before the instant is used; at the boundary the later one, with no fallback; before any version NO_EFFECTIVE_VERSION. | unit |
| AC-TRK-03-04 | A1. The query misses or repeats a parameter, has an unknown one, an unknown carrier, a blank, control-character or over-100-code-point raw status, an impossible instant, or any request body. | 400 VALIDATION_ERROR with field reasons in the canonical envelope with meta.correlation_id and private no-store, never echoing values or names; a body is refused before authentication. | unit + integration, HTTP + PostgreSQL |
| AC-TRK-03-05 | A1. A shop user with shipment:track_exceptions resolves a Vietnamese raw status, an unknown one via the VTP alias, a dropped key and one before any version. | 200 with the expected MAPPED or UNMAPPED result, raw status kept, meta.correlation_id equal to the header, private no-store, no ETag, and no other carrier's mapping used. | integration, HTTP + PostgreSQL |
| AC-TRK-03-06 | A1. Two shops resolve the same status; a request has no session; a user's role lacks shipment:track_exceptions. | Both shops get identical data with no shop identifiers; 401 UNAUTHENTICATED and 403 FORBIDDEN in the canonical envelope without mapping data. | integration, HTTP + PostgreSQL |
| AC-TRK-03-07 | A1. A second version with the same carrier and start, an entry with a canonical status outside the taxonomy (UNKNOWN, DRAFT, empty), a blank raw key or a version with blank provenance is inserted. | The database rejects each write and the stored versions and entries are unchanged. | integration, PostgreSQL |
| AC-TRK-03-08 | A1. The read fails unexpectedly, or an error arrives with a malformed payload. | Retryable 503 SERVICE_UNAVAILABLE without detail, logged by class name only; a malformed 4xx payload becomes HTTP_ERROR; envelopes keep meta.correlation_id. | unit + integration, HTTP |
| AC-TRK-03-09 | A2. A platform operator publishes a carrier version with source and evidence, including the CAR-01 golden crosswalk, or one that repeats a start. | The version is stored immutably with an audit event; a repeated start or an entry outside the taxonomy is refused whole. | integration, HTTP + PostgreSQL |
| AC-TRK-03-10 | A3. Ingestion meets a raw status the version in force does not map, several times. | One work-queue item per carrier and raw status with first and last seen and a count; the event keeps the raw status and a null canonical status. | integration, PostgreSQL (polling: FEAT-TRK-02 AC-TRK-02-15; webhooks: FEAT-TRK-01) |
| AC-TRK-03-11 | A4. A new version maps a previously unmapped raw status. | Events recorded under the older version keep their original reading; re-derivation is explicit and audited, and raw statuses are never overwritten. | integration, PostgreSQL |
| AC-TRK-03-13 | A3. A platform operator lists the unmapped queue, all carriers or one (by code or alias), across pages, where one queued status is now mapped by a later version and one is longer than 100 code points. | 200 with the rows newest seen first (first and last seen, count, last reason), `current` MAPPED with the version for the now-mapped status and UNMAPPED with the reason for the others, total and paging in meta, private no-store, no ETag, no shop data. | unit + integration, HTTP + PostgreSQL |
| AC-TRK-03-14 | A3. A shop user (even with shipment:track_exceptions), a request without a session, a bad, repeated or unknown query parameter, or a request body. | 403 FORBIDDEN, 401, 400 VALIDATION_ERROR naming fields only after authorization, and 400 body/NOT_ALLOWED before authentication; no queue data in any error. | unit + integration, HTTP + PostgreSQL |
| AC-TRK-03-12 | B. A platform operator reviews the unmapped queue and the versions of a carrier, then stages a raw status to publish. | The screen lists versions, entries and unmapped statuses accessibly, read-only unless the operator holds the publish capability. Under D2, D4 and D10, every new or staged row starts with no canonical status. Publish requires an explicit choice on every row and sends no request until all choices have been made. | e2e, browser + live API |

## WHERE (key files)

- `apps/api/src/tracking-status-mapping/status-mapper.ts:53` — pure mapper: version in force, exact key, UNMAPPED with raw kept (D2–D4); `:35` version selection.
- `apps/api/src/tracking-status-mapping/resolve-query.ts:79` — query validation (D5).
- `apps/api/src/tracking-status-mapping/tracking-status-mapping.service.ts:29` — in-transaction non-locking re-authorization and read (D6).
- `apps/api/src/tracking-status-mapping/tracking-status-mapping.controller.ts:32` — route, shop check, `res.end` without ETag.
- `apps/api/src/tracking-status-mapping/tracking-status-mapping.filter.ts:80` — catch-all canonical envelope (D7).
- `apps/api/src/tracking-status-mapping/resolve-body-guard.ts:49` — body refused before the global parser (D7); `apps/api/src/body-parsers.ts:14` order.
- `prisma/migrations/20261202190000_feat_trk_03_tracking_status_mappings/migration.sql:53` — taxonomy CHECK; `:46`, `:49` blank CHECKs; unique start (D3).
- `docs/product-spec/contracts/openapi.yaml:2829` — operation; `:4823` schemas.
- A2: `apps/api/src/tracking-status-mapping/publish.service.ts` — authorization, forward-only start, carrier lock, store and audit (D9, D11, D12); `publish-input.ts` — body validation (D10); `publish-body.ts` — route-scoped reader (D10); `publish.controller.ts` — route; `prisma/migrations/20261205130000_feat_trk_03_a2_golden_status_crosswalk/migration.sql` — CAR-01 baseline (D13).
- A3: `apps/api/src/tracking-status-mapping/unmapped-query.ts` — query validation (D15); `unmapped-queue.service.ts` — authorization, page read and today's reading (D14, D16); `unmapped-queue.controller.ts` — route (D17); `resolve-body-guard.ts` — the no-body path list (D17).

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Versioned mapping store and resolve API (this PR) | Two platform tables with DB-enforced non-overlap and taxonomy, a pure mapper, one guarded read-only endpoint, OpenAPI and generated types. About 470 hand-written production TypeScript lines plus a 50-line migration, 30 schema lines, 90 OpenAPI lines and 118 generated; every file under 300. AC-01 to AC-08. |
| A2 — Publish a version (this PR) | `POST /api/v1/admin/tracking-status-mappings/versions` for platform operators (D9–D12) and a data migration that publishes the CAR-01 golden GHN/GHTK crosswalk as the first versions (D13). OpenAPI and generated types. AC-09. Deferred: the admin screen (B), the unmapped queue (A3) and re-derivation (A4). |
| A3 — Unmapped status work queue (this PR) | The queue and its polling feed shipped in FEAT-TRK-02 A3 (#988). This slice: `GET /api/v1/admin/tracking-status-mappings/unmapped-statuses` for platform operators with today's reading of every row (D14–D17), OpenAPI and generated types. About 290 hand-written production TypeScript lines, 77 OpenAPI lines and 103 generated; every file under 300. AC-13, AC-14; AC-10 is met for polling by FEAT-TRK-02 and for webhooks by FEAT-TRK-01. Deferred: the screen (B), re-derivation (A4), filtering by today's reading. |
| A4 — Canonical history under new versions | Explicit, audited re-derivation of canonical history (with FEAT-TRK-04). AC-11. |
| B — Mapping admin screen (this branch) | `/admin/tracking-status-mappings` unmapped-status work queue with today's reading, append-only version publish form with strict 12-status taxonomy & provenance checks, read-only resolve tester, unit + Chromium/AxeBuilder specs (AC-TRK-03-12). |

- [x] T01 — Record decisions D1–D8 and the slice plan.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement A1 and the contract; unit tests GREEN; write the HTTP spec.
- [ ] T04 — Cross-family review of the exact head.
- [ ] T05 — Isolated gate runs the HTTP spec and `pnpm ai:check`.
- [x] T06 — A2: record decisions D9–D13 and the slice scope.
- [x] T07 — A2: implement the publish command, the crosswalk migration and the contract; unit tests GREEN; write the HTTP spec.
- [x] T08 — A3: record decisions D14–D17 and the slice scope.
- [x] T09 — A3: implement the unmapped-queue read and the contract; unit tests GREEN; write the HTTP spec.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/tracking-status-mapping/status-mapper.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-TRK-03-01–03 | `apps/api/src/tracking-status-mapping/status-mapper.unit.spec.ts` | RED (2026-12-02, Claude): mapper mutated to default an unmatched key to `IN_TRANSIT` (the CAR-GAP-06 defect), AC-02 and AC-03 failed (2 of 5). GREEN: 5 passed, 0 failed. |
| AC-TRK-03-04, 08 | same file | GREEN; validator, body detection and filter are pure. |
| AC-TRK-03-06, 08 (review round 2) | `status-mapper.unit.spec.ts` AC-TRK-03-08 test, extended: PermissionsGuard's real 403 `FORBIDDEN` with its sentence `next_action` | RED (2026-12-02, Claude): against the round-2 filter (upper-snake `next_action` only) the case failed (4 passed, 1 failed: `HTTP_ERROR` for `FORBIDDEN`); a scratch probe also showed SessionGuard's 2FA 403 `FORBIDDEN` becoming `HTTP_ERROR`. GREEN after accepting any string `next_action`, as the carrier-fallback filter does: 5 passed, 0 failed; probe: both 403s keep `FORBIDDEN` and `next_action`, 401 `SESSION_INVALID`/`LOGIN` unchanged, RbacSeedGuard's 503 stays a retryable 503 `SERVICE_UNAVAILABLE` (5xx branch). |
| AC-TRK-03-09 (A2) | `publish-input.unit.spec.ts`, `publish.service.unit.spec.ts`, `golden-crosswalk.unit.spec.ts` (`bun test`, from `apps/api`) | RED (2026-12-04, Claude): with the latest-start check removed, the publish service spec failed (2 passed, 1 failed); with GHN `delivery_fail` seeded as `RETURNING`, the crosswalk spec failed (0 passed, 2 failed). GREEN: 9 passed, 0 failed. |
| AC-TRK-03-09 (A2) | `publish.supertest.spec.ts` | Written, not run locally (needs an injected PostgreSQL). |
| AC-TRK-03-13, 14 (A3) | `unmapped-query.unit.spec.ts`, `unmapped-queue.service.unit.spec.ts` (`bun test`, from `apps/api`) | RED (2026-12-04, Claude): with the version read not bounded by the request instant (a future version counted as in force), AC-TRK-03-13 failed (2 passed, 1 failed); with the query validated before `authorizePlatformAdmin`, AC-TRK-03-14 failed (2 passed, 1 failed: 400 instead of 403 for a shop user). GREEN: 6 passed, 0 failed. |
| AC-TRK-03-13, 14 (A3) | `unmapped-queue.supertest.spec.ts` | Written, not run locally (needs an injected PostgreSQL); listed in `apps/api/test-manifest/542-tracking-status-mapping-unmapped.txt`. |
| AC-TRK-03-04–08 | `apps/api/src/tracking-status-mapping/tracking-status-mapping.supertest.spec.ts` | Written, not run locally (needs an injected PostgreSQL). Run by the isolated gate: `tsx --tsconfig tsconfig.json --test src/tracking-status-mapping/tracking-status-mapping.supertest.spec.ts`. |

## Verification

```sh
python docs/product-spec/scripts/validate_docs.py
BASE_SHA=$(git merge-base HEAD origin/main) pnpm test:specs
pnpm format:check
pnpm lint
pnpm typecheck
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking-status-mapping/status-mapper.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking-status-mapping/tracking-status-mapping.supertest.spec.ts
pnpm ai:check
git diff --check origin/main...HEAD
```

## Residual limitations

Until A2 merges no version is seeded, so production resolves every status `UNMAPPED` (D1); A2 seeds GHN and GHTK only (D13). Exact matching treats a carrier's cosmetic variant as a new raw status by design (D4). The HTTP spec has not run outside the isolated gate.

## Field error verification

On `/admin/tracking-status-mappings`, a rejected publish now marks the field it names `aria-invalid`, ties it to the message through `aria-describedby` (the message keeps `role="alert"`) and moves focus there. A missing canonical status marks that row's select. Other client checks mark the version, source, evidence, effective time or raw status field. The lookup form does the same for an empty raw status. Editing the field clears the mark. Nothing is sent. `apps/web/e2e/tracking-status-mappings.interactions.spec.ts` covers an empty publish, a missing version and an empty lookup. Validation rules and messages are unchanged. Typecheck and targeted lint and format passed.

### Theo dõi thiết kế màn hình ánh xạ
- Đồng bộ hàng đợi, bộ lọc và trạng thái; dùng thẻ xếp dọc trên điện thoại.
- Giữ nguyên mã gốc làm dữ liệu đối chiếu, quyền phát hành và thao tác tra cứu chỉ đọc.
