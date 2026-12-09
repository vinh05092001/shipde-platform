# FEAT-TRK-04 — Staff see where a parcel is, and how recent that news is

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-04` |
| Feature ID | `FEAT-TRK-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 67, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`) and the foundation `shipments` and `shipment_events` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice A2, 2026-12-03; Slice B SCR-TRACK-01, 2026-12-03; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked timeline exposes another shop's or another warehouse's parcels; a wrong current state or a stale timeline shown as fresh makes staff act on old news. Read-only: no write except the denial audit row, no carrier call. |
| Allowed paths | `apps/api/src/tracking/**`, one import line in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, the `INACTIVITY_DAYS` export in `apps/api/src/session/session.service.ts`, `apps/api/test-manifest/660-tracking-timeline.txt`, `apps/api/test-manifest/960-tracking-waybill-paging.txt` (A2), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B2 adds `apps/web/src/features/waybill-tracking/**`, `apps/web/src/app/tracking/page.tsx`, `apps/web/src/app/tracking/[waybill]/page.tsx`, `apps/web/src/tests/waybill-tracking-api.test.ts`, `apps/web/e2e/waybill-tracking.interactions.spec.ts`, and `apps/web/e2e/feat-trk-04-waybill.production.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-trk-04-b2-waybill-lookup-ui` |
| Implementation checkout | `.worktrees/trk04b` from main `3a5a3a11` (B). A1 was authored in `.worktrees/trk04-a1` from main `c2b8da3d`; A2 in `.worktrees/trk04a2` from main `ac11a2e6`. |
| Pull Request | A1 merged as #761; A2 merged as #853. Slice B pending, proposed title `[FEAT-TRK-04] Slice B: staff see a shipment's journey, current state and freshness on SCR-TRACK-01`. |

## Business outcome

Operations, CS and warehouse staff open one shipment and see its carrier event history, newest first, the status the parcel is in now and whether that information is fresh, stale, final or not yet received. A late webhook for an older scan never moves the parcel backwards. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-TRACK-01 Hành trình](../docs/03-ux/INFORMATION-ARCHITECTURE.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-TRK-04: event history plus derived current state and freshness. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-TRK-01 raw event ledger is append-only (read here, never changed); BR-TRK-03 unknown carrier status remains raw (`raw_status` is returned beside the canonical status). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Carrier raw states never directly replace canonical history; mapping derives canonical transitions. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/tracking` resource: timeline/current state; the contract's existing `getTracking` operation (`GET /shipments/{id}/tracking`, "Canonical and raw-safe timeline"). |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | SCR-SHIP-01 shows the timeline; SCR-TRACK-01 is the journey page. |

## Preconditions and dependencies

`shipments` and `shipment_events` exist on main from the foundation schema (`occurred_at` is the column that decides state; `received_at` defaults to the database clock). Event producers are FEAT-TRK-01 (webhooks) and FEAT-TRK-02 (polling), both outside this slice. This slice adds no table and no migration. The scope rule is the merged FEAT-SRC-01 order read rule (`apps/api/src/orders/order-scope.ts`), reused, not changed.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the read.** The contract already names `getTracking` at `GET /api/v1/shipments/{id}/tracking`; A1 fills that stub. Lookup by waybill (SCR-TRACK-01 `/tracking/:waybill`), the recipient-safe view (FEAT-RECIP-01) and the screens are later slices.
2. **D2 — Current state.** The canonical `normalized_status` of the event that occurred last (`occurred_at` desc, then `received_at` desc, then `id` desc, so the order is total). A late-arriving older event never wins. Without events, the stored `shipments.current_status` stands, marked `SHIPMENT_RECORD`. The stored status is also returned as `recorded_status` so a disagreement is visible.
3. **D3 — Timeline size.** At most 200 events, newest first; `events_total` and `events_truncated` tell the reader when older events exist. Paging is left to a later slice.
4. **D4 — Freshness.** `NO_EVENTS` before the first event; `FINAL` once the current status is DELIVERED, RETURNED, CANCELLED, LOST or DAMAGED; `STALE` when the last event was received more than 24 hours before the database clock read in the same snapshot (`meta.evaluated_at`); else `FRESH`. Receipt time, not occurrence time, measures how recently Ship Dễ heard from the carrier.
5. **D5 — Permission and session.** `shipment:track_exceptions` (no new permission, no role change). The route has `SessionGuard` and `PermissionsGuard`; the service then re-reads, with ordinary reads in one RepeatableRead snapshot, the session (ACTIVE, not revoked, absolute expiry and the shared `INACTIVITY_DAYS` limit), the user, role, permissions and grants. No `FOR UPDATE`: a read must not queue behind role administration. A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`. Permission is decided before the id is looked at.
6. **D6 — Scope.** The merged order read rule on the shipment's own branch and warehouse: `orderScopes`, `orderOrigin` and `orderInScope` from `order-scope.ts`, unchanged. Foreign, missing, out-of-scope and malformed ids give the same 404 `RESOURCE_NOT_FOUND`, with one `TRACKING_READ_DENIED` audit row naming only the requested id, as getOrder does. Events are read only through the shop's own shipment (`shipment: { merchant_id }` in the event query).
7. **D7 — Privacy, errors and caching.** `raw_payload` is never returned (it can hold recipient data). Errors use the merged `/orders` catch-all filter (`OrderErrorFilter`), which rebuilds canonical payloads, maps other errors by status and logs only the error class. Every response is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body is answered 400 `VALIDATION_ERROR` by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.
8. **D8 — Waybill lookup (A2).** `GET /api/v1/tracking/waybills/{waybill}` returns the `getTracking` view. The `waybills/` segment keeps the route clear of other `/tracking/...` operations. The typed code is put in the stored form (NFC, all whitespace removed, upper case; `shipments.tracking_code` is stored that way) and matched exactly; `(merchant_id, tracking_code)` is unique, so at most one shipment matches. A code that cannot be stored (empty, over 128 characters, anything but A-Z, 0-9, `.`, `-`, `_`) is unknown. The optional `carrier` takes the shared boundary aliases in any case, looked up with `Object.hasOwn`; a repeated or unknown value is 400 after the permission check. Other-carrier, foreign, out-of-scope, unknown and malformed codes are one 404 with a denial row whose `entity_id` is the constant `waybill`: the typed code is free text and never stored. An undecodable segment is rewritten to `~invalid` (never a stored form) before routing.
9. **D9 — Event paging (A2).** `GET /api/v1/shipments/{id}/tracking/events?before=&limit=` pages in the timeline order. `before` is the id of the oldest event the reader holds; the next page is compared in SQL as the row value `(occurred_at, received_at, id) <` the cursor row, so microsecond timestamps never pass through a millisecond JavaScript Date and ties are never skipped or repeated. `limit` is a plain decimal 1–200, default 50; `next_cursor` is null at the oldest event. A malformed parameter or a cursor naming no event of this shipment is 400 after the permission check; everything else follows D5–D7.
10. **D10 — Correlation ids in denial rows.** A denial row keeps the correlation id only when it is a UUID; a client may send any 8–128 character token (a phone number, say). This also applies to the A1 route.
11. **D11 — Slice B, SCR-TRACK-01 by shipment id (2026-12-03, Claude).** Recorded under the Operator's standing authorization; rationale in each point.
    1. *Route.* `/shipments/{id}/tracking` (`apps/web/src/app/shipments/[id]/tracking/page.tsx`) mirrors the A1 operation. The IA path `/tracking/:waybill` (backed by the A2 waybill lookup, D8) is a later slice that will reuse the same screen. The SCR-SHIP-01 timeline panel is a separate slice and is untouched here.
    2. *Access.* No client-side permission gate: the page shows only what `getTracking` returns, and the server decides (D5, D6). 401, 403 and 404 are decided on the status line before any body is read, so the journey is hidden even if the body never arrives; 403 and 404 offer no retry. Server text is never shown, only the `x-correlation-id`. The 401 id stays on the sign-in panel after logout, although AppShell then remounts the page outside its frame (review round 3, see D11.3).
    3. *Session binding.* The screen body is keyed by token and shipment id. The only module memory is the session end (`session-end.ts`, in memory, never persisted): the token that got a 401 and its correlation id, bound to this tab's sign-in generation. A request captures its sign-in (token + generation) when it starts, and its 401 is recorded only while that is still the current generation and its token is still the stored one, so a late 401 from an earlier sign-in or a replaced session writes nothing and signs nothing out. Every new sign-in the screen sees (even with the same token string) starts a new generation and discards the record, and leaving the page (the screen unmounts with no remount in the same commit) discards it too, so the remounted sign-in panel shows only its own session's id (review round 3). An answer is applied only while the token that asked is still the stored one; otherwise it is stale and dropped whole: data, 401, 403, 404, error and late body alike show only "session changed in another tab" with no lookup code (the panel shows none; nothing from the stale response is shown, recorded or used), and nothing is cleared. A 401 for an earlier sign-in of this tab, which the session store refuses, is dropped the same way (review round 4). A 401 for the current token calls `logout()` before offering sign-in. The sign-in link calls `logout()` again before navigating only while the stored token is still the one that got the 401, or none; if another tab has stored a newer session since, nothing is cleared and the page reloads at `/` with that session (review round 1).
    4. *Decoding.* `ShipmentTracking` and its event are closed: exact keys, the requested `shipment_id` (both valid UUIDs compared case-insensitively, as A1 looks ids up lowercased; review round 1), known carrier and statuses, unique event ids, at most 200 events, `events_total` not below the events shown, `events_truncated` equal to `events_total > events.length`, `current_status_at` present exactly when the source is EVENT, `NO_EVENTS` exactly when `last_received_at` is null, strict RFC 3339 date-times checked by a slice-local pure-integer parser (`timestamp.ts`, no `Date` or `Intl`): year 0000-9999 on the proleptic Gregorian calendar, a real calendar day, hour 00-23, minute 00-59, second 00-59 (no leap second), any number of fraction digits, offset hours 00-23 and minutes 00-59, `T` and `Z` in either case. The same parser renders every time in UTC+07:00 as `HH:mm dd/MM/yyyy` and measures the age exactly, so years 0000-0099 are neither refused nor shown as 19xx or in local mean time (review round 4) and a non-empty `meta.correlation_id` with `meta.evaluated_at`. The response envelope and `meta` are open in the contract, so extra keys there are ignored. Anything else is shown as an error with retry, never in part.
    5. *Freshness.* The badge and note follow the A1 state; the age of the last carrier news is measured against `meta.evaluated_at` (the database clock), never the browser clock. A disagreement between the derived and the stored status is shown beside the current state.
    6. *Refresh.* "Làm mới" re-reads; it is disabled (click and Enter) while a read is pending, and the shown journey stays until the new answer replaces it.

## Author boundary and scope

In scope: `GET /api/v1/shipments/{id}/tracking` (A1); `GET /api/v1/tracking/waybills/{waybill}` and `GET /api/v1/shipments/{id}/tracking/events` (A2); OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: the recipient-safe view, any write, event ingestion and mapping (FEAT-TRK-01…03), the SCR-SHIP-01 timeline and SCR-TRACK-01 screens.

Slice B (SCR-TRACK-01 by shipment id, D11) allowed paths: `apps/web/src/features/tracking/**`, `apps/web/src/app/shipments/[id]/tracking/page.tsx`, `apps/web/src/tests/shipment-tracking.test.ts` with its `apps/web/package.json` test entry, `apps/web/e2e/shipment-tracking-harness.ts` and `apps/web/e2e/shipment-tracking.interactions.spec.ts` with their `apps/web/playwright.interactions.config.ts` match, this Work Item, its register row and its TRACEABILITY row. No API, contract or schema change. Out of scope for B: the SCR-SHIP-01 panel and the waybill route.

## Business rules and edge cases

- The tenant comes only from the session. A shipment of another shop is indistinguishable from a missing one.
- A shipment naming neither branch nor warehouse is visible only to tenant-wide readers (Owner or `search:tenant_wide`).
- A clock skew that puts the last receipt after `evaluated_at` reads as FRESH, never as an error.

## API, event and data impact

Operation `getTracking` gains its responses (A1); A2 adds `getTrackingByWaybill` and `listTrackingEvents` with `ShipmentTrackingEventPage` and `ShipmentTrackingEventPageResponse`. A1: and the schemas `ShipmentStatus`, `ShipmentTrackingEvent`, `ShipmentTracking`, `ShipmentTrackingResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation. `INACTIVITY_DAYS` becomes an export of the session service (same value).

## WHERE (key files)

- `apps/api/src/tracking/tracking.controller.ts:28` — route, guards, permission and no-ETag response.
- `apps/api/src/tracking/tracking.service.ts:42` — one snapshot, denial audit and 404.
- `apps/api/src/tracking/tracking.service.ts:66` — live actor, scope, events, counts and clock.
- `apps/api/src/tracking/tracking-view.ts:46` — current state, freshness and the raw-safe view.
- `apps/api/src/tracking/tracking-actor.ts:49` — non-locking in-snapshot session and permission re-read.
- `apps/api/src/tracking/tracking-body-guard.ts:26` — GET-with-body guard (decimal Content-Length, any transfer coding).
- `apps/api/src/tracking/tracking-path-guard.ts:27` — undecodable shipment id rewritten to a fixed unknown id before routing.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-04-01 | A1. The owner reads a shipment with events. | 200; events newest first with raw and canonical status, no raw payload; events_total and events_truncated; no-store, no ETag, meta with correlation and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-TRK-04-02 | A1. An older scan arrived after a newer one; a shipment has no event. | The newer-occurring event sets current_status (source EVENT); without events the stored status stands (source SHIPMENT_RECORD, current_status_at null). | unit + integration |
| AC-TRK-04-03 | A1. Recent, 30-hour-old, delivered and event-less shipments. | FRESH, STALE, FINAL and NO_EVENTS. | unit + integration |
| AC-TRK-04-04 | A1. A warehouse-scoped user, another shop's owner, unknown and malformed ids. | Granted warehouse (stored by id or code) readable; other warehouse, other shop, unknown and malformed ids all 404 RESOURCE_NOT_FOUND with one denial audit row. | unit + integration |
| AC-TRK-04-05 | A1. No session, a role without the permission, a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |
| AC-TRK-04-06 | A2. The owner types a waybill in lower case with a space, with and without a carrier alias; a warehouse user granted the shipment's warehouse. | 200 with the getTracking view of that shipment; the lookup is pinned to the session shop. | unit + integration |
| AC-TRK-04-07 | A2. Another carrier, another warehouse, another shop, an unknown, an impossible or an undecodable code; an unknown or repeated carrier; no session, no permission, a body. | One 404 RESOURCE_NOT_FOUND audited as `waybill` without the code; 400 VALIDATION_ERROR on carrier only after the permission; 401, 403 and 400 as A1. | unit + integration |
| AC-TRK-04-08 | A2. Paging one event at a time through four events, two with the same occurred_at; a foreign cursor; limits 0, 01 and 201; hidden and foreign shipments. | Every event once, in timeline order, next_cursor null at the end; 400 on bad cursor or limit (after the permission); 404 as A1; no-store, no ETag, no raw payload. | unit + integration |
| AC-TRK-04-09 | B. Staff open SCR-TRACK-01 for a shipment that is fresh, stale, final, event-less or truncated, and refresh it. | Current status with its source, stored-status disagreement, freshness badge and note, last carrier news aged against evaluated_at, events newest first with canonical and raw status, receipt time and source, truncation note, empty state; refresh disabled while pending. | web unit + stubbed interactions |
| AC-TRK-04-10 | B. 401 (current or replaced session), 403, 404, 5xx and off-contract answers. | 401 signs out the session that asked (never a newer one) and offers sign-in; 403/404 hide the journey from the status line with no retry; 5xx and off-contract answers show an error with retry; server text never shown. | web unit + stubbed interactions |
| AC-TRK-04-11 | B2. Staff open `/tracking` or `/tracking/[waybill]`, look up a waybill with optional carrier filter, and load older events via cursor pagination (`GET /shipments/{id}/tracking/events`). | Waybill input normalizes per D8 (NFC, whitespace stripped, uppercase); strict closed decoding verifies matching waybill, carrier filter, and cursor event page; renders status, disagreement banner, freshness badge, timeline, and "Tải thêm sự kiện cũ hơn" button; 404/403/401 render safe fixed Vietnamese panels without echoing raw server text; axe clean. | web unit + stubbed interactions |

## UI states

No UI in A1. Slice B ships SCR-TRACK-01 by shipment id with loading (skeleton), data, empty (no event yet), stale, final, truncated, forbidden, not found, session, session-changed and error states (D11). The SCR-SHIP-01 timeline panel is a later slice.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Timeline read (this branch) | Read-only timeline, current state, freshness, contract, AC-01…05. About 380 production lines. |
| A2 — Waybill lookup and paging | `GET /tracking/waybills/{waybill}` with carrier alias normalization; cursor paging of older events; AC-06…08. About 330 production lines. |
| B — Screens | SCR-TRACK-01 by shipment id (merged, D11, AC-09…10). |
| B2 — Waybill lookup & cursor paging UI (this branch) | SCR-TRACK-01 `/tracking` and `/tracking/[waybill]` calling `GET /tracking/waybills/{waybill}` and `GET /shipments/{id}/tracking/events` with unit tests and Playwright + axe spec (AC-11). |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D8–D10 and the A2 matrix (AC-06…08).
- [x] T06 — Write the A2 tests; RED against the A1 code, then implement; unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.
- [x] T08 — Slice B: SCR-TRACK-01 by shipment id (D11) with decoder unit tests and stubbed interaction tests.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Denials write one audit row holding only the requested id (or the constant `waybill`) and a UUID correlation id; nothing sensitive is logged or returned.
- [x] No money field is returned; no external call.

## Verify & RED

The Phase 2 browser check adds `apps/web/e2e/feat-trk-04-waybill.production.spec.ts` to Slice B2. It runs the production waybill route with fixture-backed staff access at 1440×900 and 390×844. Coverage includes keyboard lookup, carrier filtering, older events, loading and freshness, safe 401/403/404 states, and retry after 503. It verifies Axe A/AA, zero overflow, and that internal screen codes are absent from visible copy. The index route additionally covers idle and empty submission, no events, and terminal delivered data. All 16 production Chromium cases passed and desktop and mobile state images were reviewed.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/tracking/tracking.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-TRK-04-04 | `apps/api/src/tracking/tracking.unit.spec.ts` | RED with the `orderInScope` check disabled: the other warehouse's shipment was returned instead of 404. GREEN: pass. |
| AC-TRK-04-03 | `apps/api/src/tracking/tracking.unit.spec.ts` | RED with the FINAL rule removed: a delivered shipment read STALE. GREEN: pass. |
| AC-TRK-04-04 | `apps/api/src/tracking/tracking.unit.spec.ts` | Review round 1: RED with the path guard not registered: the first middleware in `applyBodyParsers` was a path-scoped reader, and `%FF` would reach Express's param decoder (router 2.2.0 `decodeParam` throws a 400 quoting the value, no audit). GREEN: `%FF`, `%E0%A4%A`, `ab%ZZ` become `invalid` before routing; the service answers the audited 404 storing `invalid-id` only. |
| AC-TRK-04-05 | `apps/api/src/tracking/tracking.unit.spec.ts` | Review round 1: RED with the user read by id alone: the recorded `where` had no `merchant_id`. GREEN: every user read is pinned to the session tenant. |
| AC-TRK-04-05 | `apps/api/src/tracking/tracking.unit.spec.ts` | Review round 1: RED with the text comparison: `Content-Length: 00` was refused as a body. GREEN: `0`, `00`, `000` pass; `1`, `01`, `-0`, `+0`, `0x0`, non-digits and any transfer coding are refused. |
| AC-TRK-04-01, 02, 05 | `apps/api/src/tracking/tracking.unit.spec.ts` | GREEN: 10 of 10 pass. |
| AC-TRK-04-01…05 | `apps/api/src/tracking/tracking.supertest.spec.ts` (incl. the `%FF` audited 404 and 401-first case) | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/660-tracking-timeline.txt` for the isolated gate. |
| AC-TRK-04-06…08 | `apps/api/src/tracking/tracking-a2.unit.spec.ts` | A2 RED with the A1 service, guards and controller restored from main: 6 of 9 failed (no `readByWaybill`/`readEvents`, `%FF` on the new routes not rewritten, bodies on the new routes not refused). GREEN: 9 of 9 pass, A1 rows still 10 of 10. |
| AC-TRK-04-06…08 | `apps/api/src/tracking/tracking-a2.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/960-tracking-waybill-paging.txt` for the isolated gate. |

Slice B (AC-TRK-04-09, 10), from `apps/web`:

```text
pnpm exec tsx --test src/tests/shipment-tracking.test.ts
pnpm exec playwright test -c playwright.interactions.config.ts shipment-tracking --workers=1
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-TRK-04-10 | `apps/web/src/tests/shipment-tracking.test.ts` | RED (2026-12-03) with the `shipment_id` binding removed from `decodeTracking`: pass 3, fail 1 ("another shipment"). GREEN: pass 4, fail 0. |
| AC-TRK-04-10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | RED with the stored-token check removed from `useShipmentTracking`: the replaced-session test failed (the 401 signed out the newer session). GREEN restored. |
| AC-TRK-04-10 | `apps/web/src/tests/shipment-tracking.test.ts` | Review round 1: RED with the verbatim `shipment_id` comparison: an uppercase URL id for the stored lowercase UUID was refused (pass 4, fail 1). GREEN: canonical comparison, pass 5, fail 0; another UUID, a padded id and a non-UUID stay refused. |
| AC-TRK-04-10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | Review round 1: RED with the unconditional second `logout()` on "Đăng nhập lại": after a 401, a session stored by another tab was wiped (token `null`). GREEN: the newer token and user are kept. |
| AC-TRK-04-10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | Review round 3: the harness now mounts the screen in a shell that swaps wrapped and bare children on the token, as AppShell does. RED at `3360007d` (401 id in component state): both 401 tests failed, the remounted sign-in panel had no `corr-401` (6 passed, 2 failed). GREEN with `session-end.ts`: 8 passed, 0 failed, 0 skipped. |
| AC-TRK-04-10 | `apps/web/src/tests/shipment-tracking.test.ts` | Review round 3: RED with the generation check removed from `reportSessionEnd`: a late 401 from an earlier sign-in was recorded (pass 7, fail 1); RED with new sign-ins not starting a generation: the record outlived the next sign-in and the late 401 was recorded (pass 6, fail 2). GREEN: pass 8, fail 0, including remount kept and leaving the page dropped. |
| AC-TRK-04-10 | `apps/web/src/tests/shipment-tracking.test.ts` | Review round 4: RED at `5c2f6ee5` (pass 8, fail 3): a stale 401 kept `corr-old` on the session-changed error; `0099-12-03T03:00:00Z` was refused (`Date.UTC` read year 99 as 1999); `formatTime` rendered `10:06 03/12/99` (two-digit year, pre-1906 local mean time). GREEN with `settleAnswer` dropping every stale answer whole and the pure-integer `timestamp.ts`: pass 11, fail 0 (stale success, 401, 403, 404, 503, off-contract body and network all show session changed with no code; the current session keeps its codes; years 0000-9999, lowercase `t`/`z`, nine fraction digits and +23:59 offsets accepted, invalid days, hours, offsets and five-digit years refused; render and age exact across year 0099/0100). |
| AC-TRK-04-10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | Review round 4: RED with the stale error re-carrying its header id: the session-changed panel showed "Mã tra cứu: corr-401" (1 failed). GREEN: 8 passed, 0 failed, 0 skipped. |
| AC-TRK-04-09, 10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | Stubbed transport, real screen bundle inside AuthProvider: 8 passed, 0 failed, 0 skipped; axe clean on data, stale/empty, 403 and 404. The retry test now allows the abort of the unread 503 body (a pre-existing flake, 4 of 6 runs at the round-1 head). |
| AC-TRK-04-10 | `apps/web/e2e/shipment-tracking.interactions.spec.ts` | Residual flake fixed after merge (#844): the replaced-session test ends on "Tải lại trang", whose reload drops the never-read stale 401 body; Chromium may report that as `net::ERR_ABORTED` on the tracking URL, which the harness counted as a failed request (random a11y gate failures on unrelated PRs). The reload loads only the bare host page, so no new tracking request starts; the test now calls `allowAbort(page)` as both 401 tests do. The harness is unchanged for other tests. Verified by CI's a11y gate (Playwright does not run locally). |
| AC-TRK-04-11 | `apps/web/src/tests/waybill-tracking-api.test.ts`, `apps/web/e2e/waybill-tracking.interactions.spec.ts` | Unit tests verify D8 waybill normalization/validation, strict closed decoding of waybill responses and cursor event pages. Playwright interaction suite verifies waybill + carrier lookup, recorded-status disagreement, cursor "Tải thêm sự kiện cũ hơn" pagination, 404/403/401 safe panels with no server-text echo, and 0 axe violations. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-04 --file docs/product-spec/work-items/FEAT-TRK-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking/tracking.unit.spec.ts src/tracking/tracking.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking/tracking-a2.unit.spec.ts src/tracking/tracking-a2.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Slice B review record:

- Round 1 (Codex, `6e57bdde`): CHANGES_REQUIRED, two P1. (1) "Đăng nhập lại" called `logout()` unconditionally and could clear a session signed in from another tab: it now signs out only the token that got the 401 (or none) and otherwise reloads with the newer session (D11.3). (2) The decoder compared `shipment_id` verbatim, so an uppercase URL UUID refused A1's lowercase answer: UUIDs are now compared canonically (D11.4).
- Round 2 (Codex, `561da29d`): PASS.
- Round 3 (Codex, `3360007d`, after merging main): CHANGES_REQUIRED, one P1. The 401 correlation id lived in the screen's state; logout makes AppShell remount the page outside its frame, so the sign-in panel lost `corr-401`, and the harness (mounted straight under AuthProvider) missed it. Fix: the id and the token that got the 401 move to a slice-local module store bound to the sign-in generation (`session-end.ts`, D11.2/D11.3); the harness now remounts the screen on the token like AppShell; unit tests cover a late 401 from an earlier sign-in, a new sign-in clearing the record, and remount versus leaving the page.
- Round 4 (Codex, `5c2f6ee5`): CHANGES_REQUIRED, two P1. (1) A stale 401 (started under session A, replaced by B in another tab) still showed `corr-old` on the session-changed panel: every stale answer now goes through `settleAnswer`, which drops it whole (no data, no code, no record) for success, 401, 403, 404, error and late body; the panel shows no lookup code (D11.3). (2) The date check used `Date.UTC`, so years 0000-0099 were refused: a slice-local pure-integer RFC 3339 parser (`timestamp.ts`) now decides every date-time, and the same parser replaces `Intl`/`new Date` in rendering and `Date.parse` in the age, the only other timestamp uses in the slice (D11.4).
- Round 5: pending.

## Residual limitations

Timelines stay empty in production until FEAT-TRK-01/02 store events. The timeline returns the newest 200 events (D3); older ones are read through the A2 events page. Waybills stored in another form than D8's would not be found by the lookup. Slice B has no link into SCR-TRACK-01 yet (the SCR-SHIP-01 panel and the waybill screen route will add one) and was verified against stubbed answers only. The HTTP + PostgreSQL suite was not executed locally.

## Field error verification

On `/tracking`, an empty or invalid waybill lookup now marks the waybill input `aria-invalid`, ties it to the message through `aria-describedby` (the message keeps `role="alert"`) and moves focus to the input. Typing clears the mark. Nothing is sent. `apps/web/e2e/waybill-tracking.interactions.spec.ts` covers an empty lookup. It failed on the original panel. Validation rules and messages are unchanged. Typecheck and targeted lint and format passed.
