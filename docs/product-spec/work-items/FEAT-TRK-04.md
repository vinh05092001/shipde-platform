# FEAT-TRK-04 — Staff see where a parcel is, and how recent that news is

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-04` |
| Feature ID | `FEAT-TRK-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 67, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`) and the foundation `shipments` and `shipment_events` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked timeline exposes another shop's or another warehouse's parcels; a wrong current state or a stale timeline shown as fresh makes staff act on old news. Read-only: no write except the denial audit row, no carrier call. |
| Allowed paths | `apps/api/src/tracking/**`, one import line in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, the `INACTIVITY_DAYS` export in `apps/api/src/session/session.service.ts`, `apps/api/test-manifest/660-tracking-timeline.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-trk-04-a1` |
| Implementation checkout | `.worktrees/trk04-a1` from main `c2b8da3d`. |
| Pull Request | Pending. Proposed title `[FEAT-TRK-04] Slice A1: read a shipment's tracking timeline, current state and freshness`. |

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

## Author boundary and scope

In scope: `GET /api/v1/shipments/{id}/tracking`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: lookup by waybill, event paging, the recipient-safe view, any write, event ingestion and mapping (FEAT-TRK-01…03), the SCR-SHIP-01 timeline and SCR-TRACK-01 screens.

## Business rules and edge cases

- The tenant comes only from the session. A shipment of another shop is indistinguishable from a missing one.
- A shipment naming neither branch nor warehouse is visible only to tenant-wide readers (Owner or `search:tenant_wide`).
- A clock skew that puts the last receipt after `evaluated_at` reads as FRESH, never as an error.

## API, event and data impact

Operation `getTracking` gains its responses and the schemas `ShipmentStatus`, `ShipmentTrackingEvent`, `ShipmentTracking`, `ShipmentTrackingResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation. `INACTIVITY_DAYS` becomes an export of the session service (same value).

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

## UI states

No UI in A1. The SCR-SHIP-01 timeline and SCR-TRACK-01 (loading, empty, stale, forbidden and error states) are Slice B and consume this operation.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Timeline read (this branch) | Read-only timeline, current state, freshness, contract, AC-01…05. About 380 production lines. |
| A2 — Waybill lookup and paging | `GET /tracking/{waybill}` with carrier alias normalization; cursor paging of older events. |
| B — Screens | SCR-SHIP-01 timeline panel and SCR-TRACK-01. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Denials write one audit row holding only the requested id and correlation id; nothing sensitive is logged or returned.
- [x] No money field is returned; no external call.

## Verify & RED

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

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-04 --file docs/product-spec/work-items/FEAT-TRK-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking/tracking.unit.spec.ts src/tracking/tracking.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Timelines stay empty in production until FEAT-TRK-01/02 store events. Only the newest 200 events are returned (D3). The HTTP + PostgreSQL suite was not executed locally.
