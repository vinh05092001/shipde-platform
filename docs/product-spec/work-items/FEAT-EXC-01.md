# FEAT-EXC-01 — Slow pickups and stuck parcels become exception cases with a carrier-time deadline

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-01` |
| Feature ID | `FEAT-EXC-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 70, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order scope rule (`FEAT-SRC-01`), the FEAT-TRK-04 event order and the foundation `shipments`, `shipment_events` and `exception_cases` tables. |
| Assigned author | `MIMI` (Slice B UI, 2026-12-06; Slice A1 by `CLAUDE`) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A case opened for another shop's or another warehouse's shipment leaks it; a deadline measured from the wrong clock hides an overdue parcel. One idempotent row insert per shipment and type; no carrier call. |
| Allowed paths | `apps/api/src/exception-detection/**`, one import line in `apps/api/src/app.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/750-exception-detection.txt`, `apps/web/src/features/exception-detection/**`, `apps/web/src/app/shipments/[id]/exception-detection/page.tsx`, `apps/web/src/tests/exception-detection.test.ts`, `apps/web/e2e/exception-detection.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-exc-01-b-exception-detection-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main. |
| Pull Request | Slice A1 merged; Slice B pending (`[FEAT-EXC-01] Slice B: shipment exception-detection runner UI (/shipments/[id]/exception-detection)`). |

## Business outcome

When a parcel has waited too long for pickup or has not moved in transit, Ship Dễ opens one delivery exception case for it, with a rescue deadline counted from when the carrier says the last scan happened. The FEAT-EXC-02 workbox then lists it by that deadline, so operators see slow pickups and stuck parcels before they turn into returns. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-EXC-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-EXC-01: exception detection for slow pickup, stuck, delivery failure and return risk. |
| [Use cases, UC-EXC-01](../docs/02-business/USE-CASES.md) | Main flow starts with "detect", then prioritize and assign. |
| [Processes, PR-03](../docs/02-business/END-TO-END-PROCESSES.md) | Step 4: detect pickup/delivery exceptions after the derived current state is updated. |
| [Business rules, BR-EXC-01](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Priority considers SLA; the deadline stored here is that SLA. |
| Data schema `prisma/schema.prisma` | `exception_cases.deadline_at` "computed from the carrier occurred_at"; `shipment_events.occurred_at` is the column that decides state; unique `(shipment_id, exception_type)` (BR-31). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions. |
| [FEAT-TRK-04](FEAT-TRK-04.md) D2 | The current state is the event that occurred last (`occurred_at`, `received_at`, `id`). |
| FEAT-EXC-02 Work Item (open PR #763) | The workbox reads `exception_cases` by `deadline_at`, status and the case's own branch and warehouse; the rows written here carry exactly those fields. |

## Preconditions and dependencies

All tables exist on main; this slice adds no table and no migration. Event producers (FEAT-TRK-01 webhooks, FEAT-TRK-02 polling) are not merged, so A1 is a per-shipment command the later producers and a scheduled sweep call through the same service. FEAT-EXC-02 is an open PR; nothing here imports its code.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is one command.** `POST /api/v1/shipments/{id}/exception-detection` evaluates one shipment and opens its case. The scheduled sweep, the call from event ingestion, delivery failure and return risk are later slices.
2. **D2 — Rules.** PICKING for at least 24 hours opens `PICKUP_DELAY`; IN_TRANSIT for at least 48 hours opens `STUCK_IN_TRANSIT`. The rescue windows after detection are the legacy CN-08 SLA hours (6 and 48), so `deadline_at` is `occurred_at` + 30 hours and + 96 hours. Delivery failure and return risk need a canonical failed-attempt status, which `ShipmentStatusEnum` does not have before FEAT-TRK-03 mapping, so they are not guessed here.
3. **D3 — Clock.** The basis is the event that occurred last (FEAT-TRK-04 D2 order). Elapsed time is the database clock minus the carrier `occurred_at`; the deadline depends only on `occurred_at`, never on receipt time, the shipment record or when detection ran, so every run computes the same deadline. Without an event nothing is detected. A future `occurred_at` (carrier clock skew) detects nothing.
4. **D4 — One case per shipment and type.** The insert skips an existing `(shipment_id, exception_type)` row whatever its status; that case is returned unchanged with `opened: false`. Reopening a finished case is FEAT-EXC-03. The case stores the shipment's own `branch_id`, `warehouse_id` and `tracking_code`, status `OPEN`, `priority_score` 0 (FEAT-EXC-02 does not order by it) and the carrier's `raw_status` as `carrier_raw_reason`.
5. **D5 — Permission and session.** `shipment:track_exceptions` (no new permission, no role change). `SessionGuard` and `PermissionsGuard` on the route; the service then calls `lockAndAuthorizeActor` (a write) and re-reads the session with every SessionGuard rule (ACTIVE, not revoked, absolute expiry, the shared `INACTIVITY_DAYS` limit). A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`. A session without a shop gets 403 before the id is looked at.
6. **D6 — Scope and concurrency.** The shipment must be the session shop's (`FOR UPDATE` on `id` and `merchant_id`). Unless the caller holds every branch and warehouse (Owner, or `*` grants), the shipment's own branch and warehouse must be granted under the merged order rule with `search:tenant_wide` ignored, since that grant widens reads only. The same rule then applies to the case returned: an existing case is read with its own stored branch and warehouse, and one outside the caller's grants (for example stored under another warehouse) is refused like an out-of-scope shipment, so its id, status and deadline never leak (review round 1). Foreign, missing, out-of-scope and malformed ids give the same 404 with one `EXCEPTION_DETECTION_DENIED` audit row naming only the requested id. Everything runs in one RepeatableRead snapshot (`inScopeSnapshot`); the shipment row lock serializes runs, and a run whose insert meets a case committed after its snapshot aborts with a serialization failure and is retried, then returns that case with `opened: false`.
7. **D7 — Errors, audit and caching.** Errors use the merged catch-all `OrderErrorFilter`. An opened case writes one `EXCEPTION_CASE_OPENED` audit row (case id, shipment id, type, deadline; no client correlation id or free text) in the same transaction. Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag). A route-scoped guard in `applyBodyParsers`, before the global JSON parser, answers any request body with 400 `VALIDATION_ERROR` without reading it (decimal Content-Length, any transfer coding) and rewrites an undecodable id (`%FF`) to a fixed unknown id so it reaches the audited 404 after the 401/403 checks.

## Author boundary and scope

In scope: the detection command, the two time rules, idempotent case creation with audit, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: delivery failure and return risk rules, the scheduled sweep and the ingestion hook, notifications and `exception.opened` webhooks, priority scoring, reopening, any UI.

## Business rules and edge cases

- The tenant comes only from the session; another shop's shipment is indistinguishable from a missing one, and a case is never written for it.
- A late-arriving older PICKING scan does not reopen pickup delay once a newer IN_TRANSIT event exists.
- Repeated and concurrent runs leave exactly one case per shipment and type.
- No money is read or written; no carrier is called.

## API, event and data impact

New operation `detectShipmentExceptions` and schemas `ExceptionDetectionCase`, `ExceptionDetection`, `ExceptionDetectionResponse`; types `ExceptionDetection` and `ExceptionDetectionResponse` exported from `@shipde/contracts`. The case enums are inline with the same values as FEAT-EXC-02's `ExceptionType` and `ExceptionCaseStatus`; once both are merged they can become `$ref`s. Writes `exception_cases` and `audit_logs` rows; no migration, event or change to an existing operation.

## WHERE (key files)

- `apps/api/src/exception-detection/detection-rules.ts:36` — the two rules and the carrier-time deadline.
- `apps/api/src/exception-detection/detection.controller.ts:36` — route, guards, permission and no-ETag response.
- `apps/api/src/exception-detection/detection.service.ts:52` — snapshot, denial audit and 404.
- `apps/api/src/exception-detection/detection.service.ts:75` — locked actor, live session, shipment lock, scope of the shipment and of the returned case, basis event and idempotent insert.
- `apps/api/src/exception-detection/detection-guards.ts:50` — body guard and undecodable-id rewrite.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-01-01 | A1. The owner runs detection on a shipment picked-pending for 26 hours. | 200; one OPEN `PICKUP_DELAY` case for the shop, deadline `occurred_at` + 30 h, the shipment's warehouse stored, `opened: true`, one `EXCEPTION_CASE_OPENED` audit row; no-store, no ETag, meta with correlation and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-01-02 | A1. A warehouse-scoped user runs detection on a parcel in transit for 50 hours, then it runs again and twice at once. | `STUCK_IN_TRANSIT`, deadline `occurred_at` + 96 h; repeat and concurrent runs return the same case with `opened: false` and leave one row. | unit + integration |
| AC-EXC-01-03 | A1. Recent, moved-on (older scan arrived last) and event-less shipments; detection run late. | No case; the basis is the event that occurred last; the deadline is the same whenever detection runs. | unit + integration |
| AC-EXC-01-04 | A1. Out-of-scope warehouse, another shop, unknown and `%FF` ids; a granted shipment whose existing case is stored under another warehouse. | Same 404 `RESOURCE_NOT_FOUND`, one denial audit row, no case written or returned (the owner still gets that case); the other shop's own run writes its case in its shop only. | integration |
| AC-EXC-01-05 | A1. No session, a role without the permission, a body, a revoked session. | 401 UNAUTHENTICATED (also for `%FF`), 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; no case written. | unit + integration |
| AC-EXC-01-06 | B. An authorized operator triggers body-free exception detection on `/shipments/[id]/exception-detection` and repeats the run; forbidden and unauthenticated calls are handled safely. | Body-free POST (`Content-Type` and `body` omitted) renders basis status, carrier `occurred_at`, newly opened vs idempotent existing case and deadline, passes AxeBuilder; 403 and 401 never echo raw server text. | unit + Chromium interaction + AxeBuilder |

## UI states

Slice B (`/shipments/[id]/exception-detection`): idle trigger panel, running disabled button, ready state showing basis status + carrier `occurred_at` + opened/idempotent/no-case summary + link to `/exceptions`, `403` `ForbiddenPanel` (`shipment:track_exceptions`), `404` out-of-scope/not-found alert, `401` clean signed-out recovery, and retryable error panel with correlation ID. Cases appear in SCR-EXC-01 through FEAT-EXC-02.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Detection command (merged) | Two time rules, idempotent case, contract, AC-01…05. About 360 production lines. |
| B — Shipment exception-detection runner UI (this branch) | `/shipments/[id]/exception-detection` body-free POST runner, strict closed-schema decoder, unit + Chromium/AxeBuilder specs (AC-EXC-01-06). |
| A2 — Sweep and failure rules | Scheduled sweep over active shipments; delivery failure and return risk once FEAT-TRK-03 maps failed attempts; `exception.opened` notification. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query and the insert are pinned to the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, locked re-authorization in the transaction; cross-tenant negative test.
- [x] Audit rows hold ids, type and deadline only; nothing sensitive is logged or returned.
- [x] No money field and no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/exception-detection/detection.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-EXC-01-01…03 | `apps/api/src/exception-detection/detection.unit.spec.ts` | RED with the deadline counted from the detection clock instead of `occurred_at`: 3 of 5 fail (both deadlines and the late-run equality). GREEN: pass. |
| AC-EXC-01-03 | `apps/api/src/exception-detection/detection.unit.spec.ts` | RED with the rule looked up without `Object.hasOwn`: an inherited status name (`constructor`) selected a rule. GREEN: pass. |
| AC-EXC-01-01…05 | `apps/api/src/exception-detection/detection.unit.spec.ts` | GREEN: 5 of 5 pass. |
| AC-EXC-01-04 (review round 1) | `apps/api/src/exception-detection/detection.supertest.spec.ts` | The existing-case scope check is covered by the `split` fixture (case stored under the ungranted warehouse): the scoped caller must get 404, the owner the case. Without the check the scoped caller received 200 with the case (reviewer's static trace); not run locally (no database). |
| AC-EXC-01-01…05 | `apps/api/src/exception-detection/detection.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/750-exception-detection.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-EXC-01 --file docs/product-spec/work-items/FEAT-EXC-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/exception-detection/detection.unit.spec.ts src/exception-detection/detection.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Nothing calls detection automatically until A2 (sweep or ingestion hook), and production has no events until FEAT-TRK-01/02. Delivery failure and return risk are not detected yet (D2). The thresholds are author decisions (D2) open to product review. The HTTP + PostgreSQL suite was not executed locally.

## Exception detection design follow-up (2026-12-10)
- Use the shared icon header, section cards, outcome stat and status chips; put case and support references behind the technical disclosure.
- Keep the tracking gate and body-free detection request unchanged; cover repeat runs, 390 px layout, access states and retry in the Chromium interaction spec.

## Mapped delivery failures on carrier intake (2026-12-11)

An exact `DELIVERY_FAILED` mapping in force at the scan's occurrence opens the
existing `DELIVERY_FAIL` case if the scan is the latest ledger event. Intake
and the manual detection command use the CN-08 rescue deadline, carrier
`occurred_at` + 12 hours, and the existing one-case-per-shipment/type key.
Replays do not reopen or change a case. An older out-of-order event is still
stored, but does not open a case after a more recent scan supersedes it.
No new sweep, notification or backfill is introduced.

The tracking response reports the latest mapped failure as `DELIVERY_FAILED`.
The recorded shipment and the event storage projection remain `IN_TRANSIT`
(FEAT-TRK-02 D19), preserving pickup/attempt metrics and redelivery eligibility.
A later event wins normally. No enum migration is needed.
