# FEAT-DASH-01 — Staff open the console and see today's real order workload for what they may see

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-01` |
| Feature ID | `FEAT-DASH-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 123, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the source orders of `FEAT-SRC-01`/`FEAT-SRC-02` and their read scope rule (`apps/api/src/orders/order-scope.ts`), and the non-locking in-snapshot actor read of `FEAT-TRK-04`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A count that includes another shop's or an ungranted warehouse's orders leaks business volume; a wrong day boundary shows yesterday's work as today's. Read-only: no write, no external call, no money field. |
| Allowed paths | `apps/api/src/reports/**`, the shop predicate on the expiry write in `apps/api/src/session/session.service.ts` (review mq3), one import line and one module entry in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, the additive `orderOrigins` export in `apps/api/src/orders/order-scope.ts`, the optional denial message and the tenant-pinned permission re-read in `apps/api/src/tracking/tracking-actor.ts`, the opt-in `tenantPinned` option of `getActorPermissions` in `apps/api/src/rbac/rbac.service.ts` (default unchanged), the `hasBody` export in `apps/api/src/tracking/tracking-body-guard.ts`, `apps/api/test-manifest/820-role-dashboard.txt`; Slice A2: `apps/api/src/reports/**` and `apps/api/test-manifest/821-role-dashboard-sections.txt` only (it imports the merged `exceptions-scope.ts`, `exceptions-input.ts`, `returns-scope.ts` and `returns-view.ts` without changing them), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-01-a2` |
| Implementation checkout | A1 (branch `feat/feat-dash-01-a1-role-dashboard`, merged #782) `.worktrees/dash01` from main `2aaac0b7`; A2 `.worktrees/dash01a2` from main `84761547`. |
| Pull Request | A1 #782 (merged). A2 pending, proposed title `[FEAT-DASH-01] Slice A2: the dashboard adds open and overdue exception cases and expected and received returns for staff who handle them`. |

## Business outcome

When staff open Tổng quan (SCR-DASH-01), the first thing they need is how much work arrived today. Slice A1 gives the dashboard its first real metric: the number of source orders created today and in the last seven days, counted only over the orders the caller may read, so an owner sees the whole shop and a warehouse keeper sees only their warehouse. It replaces nothing yet; the prototype Control Tower keeps rendering until Slice B consumes this operation. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-DASH-01 Tổng quan theo vai trò](../docs/03-ux/INFORMATION-ARCHITECTURE.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-01: role dashboard, today's work and outcome metrics. |
| [Reports catalog](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-OPS-01 shipment operations (created …); every summary supports drill-down to the underlying records (Slice B). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | View/create source order (order:view); permission evaluation includes tenant, branch and warehouse scope. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/reports` resource group: role-scoped summaries; timestamps ISO-8601 UTC. |
| [Screens](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | SCR-DASH-01 `/dashboard`, Tổng quan theo vai trò. |
| [Architecture](../docs/06-architecture/SYSTEM-ARCHITECTURE.md) | Read models and dashboard summaries can be rebuilt from authoritative records: A1 counts live rows, no stored summary. |

## Preconditions and dependencies

`orders` (with `created_at`, `branch_id`, `warehouse_id` and the `(merchant_id, created_at)` index) is on main and is written by FEAT-SRC-01 manual create and FEAT-SRC-02 ingestion. Shipments, exceptions, returns and settlement data are not yet produced on main, so A1 counts orders only (real data only, no placeholder metric). No table, migration or event is added.

Slice A2 (2026-12-04): the exception workbox (FEAT-EXC-02 A1/A2, `exception_cases` with its scope rule `caseScopeWhere` and due-state rule) and the expected-returns queue and return receipts (FEAT-RET-01 A1 `expectedWhere` + `shipmentScopeWhere`, FEAT-RET-02 `return_records.received_at`) are on main, so their counts join the dashboard. Still no table, migration or event.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is one read.** `GET /api/v1/reports/dashboard` (`getRoleDashboard`) returns the orders section. Sections for shipments, exceptions, returns and money join as their features produce data; the SCR-DASH-01 screen is Slice B.
2. **D2 — Business day.** The calendar day in `Asia/Ho_Chi_Minh` (fixed UTC+7, no daylight saving) that contains the database clock read in the same snapshot (`meta.evaluated_at`). "Today" runs from 00:00 of that day up to and including `evaluated_at`; "last 7 days" from 00:00 six days earlier up to and including `evaluated_at`. An order whose `created_at` is later than the evaluation instant (clock skew), even on the same day, is never counted (review round 1).
3. **D3 — Permission.** `order:view` (the matrix "View/create source order" read, held by every shop role that sees orders). No new permission and no role change. Owners and holders of `search:tenant_wide` are tenant-wide (`scope: SHOP`); everyone else is `GRANTED`.
4. **D4 — Session and snapshot.** The route has `RbacSeedGuard` and `SessionGuard` only (the shared `PermissionsGuard` reads the user and device session by id without a shop predicate, so it is not used here; review round 2). The controller takes the user, shop and session ids SessionGuard resolved, refuses a session without a shop with 403 before any read, and the service authorizes by reading, with ordinary reads in one RepeatableRead snapshot (`inScopeSnapshot`, retried on serialization failure), the session (ACTIVE, not revoked, absolute expiry and the shared inactivity limit), user, role, permissions and grants through the merged FEAT-TRK-04 reader (no `FOR UPDATE`, so a read never queues behind role administration). A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`; a missing permission gets 403 before any order is read.
5. **D5 — Scope.** Exactly the merged order read rule: `orderScopes` and `orderInScope`, unchanged. A tenant-wide reader counts all of the shop's orders in the window. Anyone else counts per stored origin: the orders are grouped by `(branch_id, warehouse_id)` and each distinct reference is resolved by the new `orderOrigins`, which applies `orderOrigin`'s resolution (UUID to the row with that id, else the row with that code) in one read per dimension, then `orderInScope` decides. A reference no shop row matches stays unresolved: a specific grant never covers it, and a wildcard (`*`) grant on that dimension covers it, exactly as `getOrder` decides for the same order. The count deliberately keeps parity with the readable orders (a dashboard that disagreed with what the user can open would be wrong either way); changing the merged rule itself is outside this Work Item and would change FEAT-SRC-01 and FEAT-TRK-04 reads. Every query carries the session `merchant_id`, including the permission re-read: `readTrackingActor` now asks `RbacService.getActorPermissions` for a tenant-pinned user read (`tenantPinned`, review round 1), so the user row is read only inside the session shop. Review round 2: with `PermissionsGuard` removed from the route, no user or device session row is read before the shop-pinned reads in the snapshot, so a user moved from shop A to shop B with a live shop A session never has the shop B row read. Changing the shared `PermissionsGuard` is platform-wide and left to a separate follow-up.
6. **D6 — Errors and caching.** Errors use the merged `/orders` catch-all filter (`OrderErrorFilter`). Every success is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body (any transfer coding, or a Content-Length that is not a decimal zero) is answered 400 `VALIDATION_ERROR` by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.

7. **D7 — A2 sections, each under its own permission.** The route's entry permission stays `order:view` (D3, unchanged, so A1's 403 is unchanged). The `exceptions` section is filled only when the same live permission set (read in the D4 snapshot) holds `shipment:track_exceptions` (the FEAT-EXC-02 workbox read); the `returns` section only with `shipment:receive_return` (the FEAT-RET-01 queue read). Without it the section is `null`, never zero and never a 403, and its table is not read. Both fields are always present (closed schema).
8. **D8 — Exceptions section.** Over the shop's cases (case and joined shipment pinned to the session `merchant_id`, as the workbox does) inside the FEAT-EXC-02 case scope (`caseScopeWhere`, the order read rule on the case's own branch and warehouse): `open` = status not RESCUED, RETURNED or UNRESOLVED (the workbox default list); `overdue` = open and `deadline_at` at or before `evaluated_at`; `due_soon` = open and `deadline_at` after `evaluated_at` and at most `DUE_SOON_HOURS` (4) later, the workbox `dueState` boundaries exactly; `opened_today` = cases of any status created in today's D2 window. The snapshot clock is the one A1 reads.
9. **D9 — Returns section.** `expected` is exactly the FEAT-RET-01 queue total (`expectedWhere` with `shipmentScopeWhere`: RETURNING or RETURNED shipments without a received return record of this shop). `received_today` counts this shop's return records whose `received_at` lies in today's D2 window and whose shipment is this shop's and inside the same shipment scope.
10. **D10 — Deferred sections.** A shipment section waits for a shipment list read (no shipment list route or shipment view permission distinct from tracking exists on main to drill down to); money sections stay in FEAT-DASH-04 (COD dashboard) and settlement screens. Both are Slice A3 or later.

## Author boundary and scope

In scope: `GET /api/v1/reports/dashboard`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: the SCR-DASH-01 screen and its drill-down links (Slice B); shipment, exception, return, settlement and money sections; per-role section selection beyond the order permission; branch or warehouse filters; caching or stored read models; exports.

## Business rules and edge cases

- The tenant comes only from the session; a platform admin and a session without a shop are refused.
- An order naming neither branch nor warehouse is counted for tenant-wide readers only.
- A user with an empty grant list counts zero, never the whole shop.
- Midnight in Ho Chi Minh City (17:00 UTC) starts a new business day.

## API, event and data impact

New operation `getRoleDashboard` with schemas `RoleDashboard` and `RoleDashboardResponse` (closed objects), tag `Reports`; generated types exported from `@shipde/contracts`. Additive exports: `orderOrigins` in `order-scope.ts`, `hasBody` in the tracking body guard and an optional denial message parameter on `readTrackingActor` (tracking behaviour unchanged). No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/reports/dashboard.controller.ts:26` — route, guards, permission and no-ETag response.
- `apps/api/src/reports/dashboard.service.ts:27` — business day and half-open windows.
- `apps/api/src/reports/dashboard.service.ts:54` — one snapshot: live actor, clock, scopes and the two counts.
- `apps/api/src/reports/dashboard.service.ts:81` — scoped count by grouped origin.
- `apps/api/src/orders/order-scope.ts:103` — `orderOrigins`, batched origin resolution.
- `apps/api/src/reports/dashboard-body-guard.ts:15` — GET-with-body guard.
- `apps/api/src/rbac/rbac.service.ts:709` — `getActorPermissions` with the opt-in `tenantPinned` user read.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-01-01 | A1. The owner reads the dashboard; orders exist today, three days ago and ten days ago. | 200; business_date is the Ho Chi Minh day of meta.evaluated_at; scope SHOP; created_today and created_last_7_days count every order of the shop in the half-open windows; no-store, no ETag, meta with correlation_id and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-01-02 | A1. A warehouse-scoped user; orders stored at the granted warehouse by id and by code, another warehouse, no origin; another shop's owner. | scope GRANTED; only the granted warehouse's orders are counted; the other shop counts only its own orders. | unit + integration |
| AC-DASH-01-03 | A1. No session, a role without order:view, a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN (no order read), 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |
| AC-DASH-01-04 | A2. The owner reads the dashboard; the shop has open, overdue, due-soon and closed exception cases, expected returns and a return received today; another shop has its own. | exceptions `{open, overdue, due_soon, opened_today}` and returns `{expected, received_today}` count only the shop's rows with the D8/D9 rules; every query carries the session merchant_id. | unit + integration |
| AC-DASH-01-05 | A2. A warehouse-scoped user (holds both section permissions) granted one warehouse; cases and returns at the granted warehouse by id and code, another warehouse and no origin. | Only rows the case/shipment scope rule lets the user see are counted. | unit + integration |
| AC-DASH-01-06 | A2. Roles holding order:view but not shipment:track_exceptions and/or shipment:receive_return (Accountant, Ops/CSKH). | 200; each section whose permission is missing is null and its table is not read; the orders section is unchanged. | unit + integration |

## UI states

No UI in A1. SCR-DASH-01 (loading, empty, forbidden, session-ended and error states, drill-down to the order list) is Slice B and consumes this operation.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Today's order counts (this branch) | Read-only counts, contract, AC-01…03. About 320 production lines. |
| A2 — Exception and return sections (this branch) | Exception workbox and returns counts, each under its own permission (D7–D9), contract, AC-04…06. About 250 production lines. |
| A3 — Later sections | Shipment counts once a shipment list read exists; money stays in FEAT-DASH-04 (D10). |
| B — Screen | SCR-DASH-01 panel in the console with real counts and drill-down. |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D7–D10 and the A2 matrix (AC-DASH-01-04…06).
- [x] T06 — Implement the A2 sections and contract; A2 unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session guard on the route and the permission check on shop-pinned reads in the snapshot; cross-tenant negative test.
- [x] Nothing is written or logged; only counts are returned.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/reports/dashboard.unit.spec.ts` (A2: `bun test ./src/reports/dashboard-sections.unit.spec.ts`).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-01-02 | `apps/api/src/reports/dashboard.unit.spec.ts` | RED with the `orderInScope` check removed from the grouped count: the warehouse user counted `{15, 22}` instead of `{5, 12}`. GREEN: pass. |
| AC-DASH-01-03 | `apps/api/src/reports/dashboard.unit.spec.ts` | RED with the guard not registered in `applyBodyParsers`: no `dashboardBodyGuard` ran before the JSON parser. GREEN: pass. |
| AC-DASH-01-01 | `apps/api/src/reports/dashboard.unit.spec.ts` | Review round 1: RED with today's window ending at next midnight instead of the snapshot clock. GREEN: both windows end at `evaluated_at`. |
| AC-DASH-01-02 | `apps/api/src/reports/dashboard.unit.spec.ts` | Review round 1: RED with `readTrackingActor` calling `getActorPermissions` without `tenantPinned`: the permission re-read looked the user up by id alone. GREEN: every user read carries the session `merchant_id`; the real `RbacService` runs in the unit fixture. A wildcard grant counts the unresolved reference, as `getOrder` would allow it (parity test). |
| AC-DASH-01-02 | `apps/api/src/reports/dashboard.unit.spec.ts` | Review round 2: RED with the round-1 controller (`PermissionsGuard` on the route, actor taken from it): the route test fails because the unpinned guard is registered and the controller has no actor without it. GREEN: the controller runs on SessionGuard's ids; every user and device session read carries the session `merchant_id`; a shopless session is 403 with no read. HTTP fixtures no longer fall into yesterday just after Ho Chi Minh midnight. |
| AC-DASH-01-01…03 | `apps/api/src/reports/dashboard.unit.spec.ts` | GREEN: 9 of 9 pass (round 2). Round 1: 7 of 7 pass. RBAC unit suite 81 of 81. FEAT-TRK-04 and FEAT-SRC-01 unit suites still pass (14 of 14). |
| AC-DASH-01-01…03 | `apps/api/src/reports/dashboard.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/820-role-dashboard.txt` for the isolated gate. |
| AC-DASH-01-04, 05 | `apps/api/src/reports/dashboard-sections.unit.spec.ts` | Slice A2: RED with the case scope dropped from the exception counts (the warehouse user counted every open case) and with the shipment scope dropped from `received_today` (the Owner counted another shop's return). GREEN: 4 of 4 pass; A1 unit suite 9 of 9 (its Owner view now carries `exceptions: null, returns: null` for an order:view-only role). |
| AC-DASH-01-06 | `apps/api/src/reports/dashboard-sections.unit.spec.ts` | GREEN: without the section permission the section is null and no `exception_cases`, `shipments` or `return_records` count runs. |
| AC-DASH-01-04…06 | `apps/api/src/reports/dashboard-sections.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/821-role-dashboard-sections.txt`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-01 --file docs/product-spec/work-items/FEAT-DASH-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/reports/dashboard.unit.spec.ts src/reports/dashboard.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (`63349fbf`): CHANGES_REQUIRED, 3 P1, fixed in `ba100ce6` (see D2, D5).
- Round 2 (`216571e5`): CHANGES_REQUIRED, 1 P1: the route's shared `PermissionsGuard` read the user and device session by id without a shop predicate. Fixed: the route drops `PermissionsGuard` and authorizes only through the shop-pinned snapshot reads (D4, D5); non-blocking: allowed paths now list `rbac.service.ts`, and HTTP fixtures stay inside today just after Ho Chi Minh midnight.
- Round 3 (merge review mq3 at `c91ca824`): CHANGES_REQUIRED (1 × P1): `SessionGuard`'s expiry branch (`session.service.ts`, merged code the dashboard route runs) wrote the EXPIRED status by `id` and `status` only. Fix: `merchant_id: session.merchant_id` joins the same `where` (writer rule: shop predicate on every tenant-owned write). The existing session unit mocks do not assert the `where` shape; CI runs the session supertests.
- Round 4: merged as #782.
- Slice A2: pending independent review.
- Slice A2 CI fix (run 47366615193, manifest 821): the HTTP fixture created one `carrier_accounts` row per shipment with the same label `dash`, so the second shipment of a shop hit `@@unique([merchant_id, carrier_code, label])` (P2002) inside `before`, and most rows were never seeded (AC-DASH-01-04…06 then saw 1 case instead of 5). Fix (test only): each fixture account gets a unique label; assertions unchanged.

## Residual limitations

Shipments are not yet counted (D10). The exception and return sections cost one count per figure (four and two) plus the scope-row reads, inside the same snapshot. A non-tenant-wide count groups the window's orders by origin in the database, so its cost grows with the number of distinct stored origins, not with orders. The HTTP + PostgreSQL suite was not executed locally.
