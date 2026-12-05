# FEAT-DASH-02 — Managers compare carriers by delivery outcome, exceptions, returns and cost

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-02` |
| Feature ID | `FEAT-DASH-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 124, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the in-snapshot actor read of `FEAT-TRK-04` and the foundation `shipments` and `exception_cases` tables. Does not depend on `FEAT-DASH-01` (not merged). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked figure exposes another shop's or another warehouse's volume and fees; a wrong rate or a silently rounded fee misleads carrier choice. Read-only: no write, no carrier call. |
| Allowed paths | `apps/api/src/carrier-performance/**`, one import and one module entry in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/910-carrier-performance.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-02-a1-carrier-performance` |
| Implementation checkout | `.worktrees/dash02` from main `2316e7a7`. |
| Pull Request | Pending. Proposed title `[FEAT-DASH-02] Slice A1: compare carriers by delivery outcome, exceptions, returns and cost`. |

## Business outcome

An owner or operations manager picks a date range and sees, for each carrier the shop used, how many parcels it carried, how many were delivered, returned, cancelled or lost, the delivery-success, return and exception rates, and what the carrier charged against what was quoted. The figures are the shop's own data, limited to the warehouses and branches the user may see. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-CAR-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-02: cost, SLA, success, exception and return. |
| [Report catalog](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-CAR-01 Carrier performance: SLA, delivery success, exceptions, return, fee variance. |
| [Personas](../docs/01-product/ACTORS-PERSONAS.md) | OPS_MANAGER manages carrier performance. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/reports`: role-scoped summaries. |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | SCR-REPORT-01 `/reports`. |

## Preconditions and dependencies

`shipments` (carrier, status, branch/warehouse origin, `quoted_fee`, `charged_fee`, `created_at`) and `exception_cases` exist on main from the foundation schema. Their producers (shipment creation, tracking, exception detection) are other features; this slice only reads. No table, migration or event is added. The scope rule is the merged order read rule (`apps/api/src/orders/order-scope.ts`), reused unchanged.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the per-carrier read.** `GET /api/v1/reports/carrier-performance` returns one row per carrier. SLA (on-time delivery) needs a promised delivery time that no stored row carries yet; it is Slice A2. Drill-down to shipments (FEAT-REP-01), export and the screen are later slices.
2. **D2 — Permission.** `shipment:track_exceptions` (matrix "Track/view exceptions"), no new permission or role change. The route has `SessionGuard` and `PermissionsGuard`; the service re-reads session, user, role, permissions and grants with ordinary reads in one RepeatableRead snapshot (`readTrackingActor`, no `FOR UPDATE`). A session that ended in between is 401 `SESSION_INVALID` with `next_action: LOGIN`. A session without a shop is 403 before anything else, and the permission is decided before any parameter is checked.
3. **D3 — Window.** `from` and `to` are inclusive Asia/Ho_Chi_Minh calendar dates (UTC+7). `to` defaults to today and `from` to 29 days before `to`, clamped to 1970-01-01. Supported dates start on 1970-01-01: an earlier `from` or `to` (year 0000 included) is refused with code `OUT_OF_RANGE` on that field, so every instant sent to PostgreSQL is an ordinary four-digit-year `timestamptz`. No ceiling is needed: `from` is never after today and a window spans at most 92 days, so `to` stays within today + 91 days. At most 92 days; `from` not after `to` and not after today. Strict `YYYY-MM-DD` with a calendar round-trip (Feb 30 is refused). Dates are built with `setUTCFullYear`, never `Date.UTC` (which maps years 00-99 to 1900-1999), so the floor check sees the real year and a returned default window always replays. Unknown or repeated parameters are refused. Each failure is 400 `VALIDATION_ERROR` whose fields name the field and a code, never the value. A shipment counts when its `created_at` falls in the window.
4. **D4 — Measures.** Draft shipments are never counted. Each shipment counts once by its current status: PICKING, IN_TRANSIT, OUT_FOR_DELIVERY in progress; DELIVERED delivered; RETURNING, RETURNED returned; CANCELLED cancelled; LOST, DAMAGED lost or damaged. Settled = delivered + returned + lost or damaged. Delivery success = delivered / settled, return = returned / settled, exception = shipments with at least one exception case / shipments. Rates are integer basis points rounded half up, null when the base is zero. Carriers with no counted shipment are omitted; rows follow GHN, GHTK, VIETTEL_POST, JT.
5. **D5 — Money.** Integer VND. Cost counts only shipments with a carrier-charged fee: their total, the average (rounded down), the quoted fees of the same shipments and the variance (charged minus quoted, may be negative). Sums are computed in PostgreSQL and read as decimal text into BigInt. A negative stored fee, a total outside the safe integer range, or a status or carrier outside the contract fails closed with a non-retryable 500 and one class-only log line.
6. **D6 — Scope and snapshot.** One RepeatableRead snapshot (`inScopeSnapshot`) holds the actor read, the database clock, grants, shop rows and the aggregate. The aggregate groups by carrier, status and stored origin (branch, warehouse); a tenant-wide reader (Owner or `search:tenant_wide`) keeps all groups (`scope: SHOP`), anyone else keeps the groups whose stored origin the merged order read rule (`orderOrigin` + `orderInScope`) allows (`scope: GRANTED`). An origin with neither branch nor warehouse is tenant-wide only. Every query is pinned to the session `merchant_id`; exception cases count only through the shop's own shipment.
7. **D7 — Errors and caching.** The merged `/orders` catch-all filter (`OrderErrorFilter`) writes every error. Responses use `res.end` with `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body is answered 400 `VALIDATION_ERROR` by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.
8. **D8 — Test fixtures respect stored constraints (review round 1).** `carrier_accounts` is unique on `(merchant_id, label)`, so every fixture carrier account in the HTTP suite carries its own `perf-<uuid>` label. No other fixture row in the suite repeats a unique key (warehouse codes, order codes and tracking codes are distinct; one exception case per shipment).
9. **D9 — Early calendar years (review rounds mq1, mq2).** Years 0000-0099 are read as themselves (no `Date.UTC`), and since round mq2 every date before 1970-01-01 is 400 `OUT_OF_RANGE` (`?from=0000-02-29&to=0000-02-29` names both fields, never the value) instead of reaching PostgreSQL, which rejects year 0000 (500). `?to=1970-01-10` returns `from` `1970-01-01` (clamped default); replaying `?from=1970-01-01&to=1970-01-10` is 200 with the same window. Every date in the window module is built from milliseconds or `setUTCFullYear`; no `Date.UTC` or `new Date(y, m, d)` remains.

## Author boundary and scope

In scope: `GET /api/v1/reports/carrier-performance`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: SLA/on-time measures, quote-response latency, drill-down, export, per-warehouse breakdown, any write, the SCR-REPORT-01 screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's shipments never enter any figure.
- A carrier with only cancelled or in-progress parcels shows null success and return rates, never 0 %.
- A shipment counts in the window of its creation date, so later status changes move it between outcomes, not between windows.

## API, event and data impact

New operation `getCarrierPerformance` with schemas `CarrierPerformanceRow`, `CarrierPerformance`, `CarrierPerformanceResponse` and the tag `Reports`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/carrier-performance/carrier-performance.controller.ts:30` — route, guards, shopless 403 and no-ETag response.
- `apps/api/src/carrier-performance/carrier-performance.service.ts:41` — snapshot: actor, clock, window, scopes, aggregate.
- `apps/api/src/carrier-performance/carrier-performance.service.ts:73` — tenant-pinned aggregate by carrier, status and origin.
- `apps/api/src/carrier-performance/carrier-performance.service.ts:99` — scope decision per distinct stored origin.
- `apps/api/src/carrier-performance/carrier-performance-view.ts:116` — outcomes, rates, cost and fail-closed money.
- `apps/api/src/carrier-performance/carrier-performance-window.ts:64` — date window parsing and limits.
- `apps/api/src/carrier-performance/carrier-performance-body-guard.ts:25` — GET-with-body guard.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-02-01 | A1. The owner reads carrier performance for the default window. | 200; one row per carrier with shipments, outcome counts, settled, success/return/exception basis points and cost (charged total, average, quoted of charged, variance); drafts and older shipments excluded; no-store, no ETag, meta with correlation and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-02-02 | A1. Default, explicit, invalid, repeated, unknown, reversed, too long and future windows. | Default 30 Vietnam days ending today; explicit window counts only its days; every invalid input is 400 VALIDATION_ERROR naming the field, never the value. | unit + integration |
| AC-DASH-02-03 | A1. A warehouse-scoped user and another shop's owner. | The scoped user counts only shipments of its granted warehouse (stored by id or code), scope GRANTED; another shop's shipments never appear. | unit + integration |
| AC-DASH-02-04 | A1. A negative fee, an unsafe total, an unknown status or carrier. | Non-retryable 500; no figure returned. | unit |
| AC-DASH-02-05 | A1. No session, a role without the permission (also with bad parameters), a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |

## UI states

No UI in A1. SCR-REPORT-01 (loading, empty, forbidden, error and stale-window states) is Slice B and consumes this operation.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Per-carrier read (this branch) | Outcomes, rates, exceptions, cost, contract, AC-01…05. About 360 production lines. |
| A2 — SLA | On-time delivery against the promised time once shipments store it; per-warehouse breakdown. |
| B — Screen | SCR-REPORT-01 carrier comparison table with date range. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Money is integer VND read without rounding; unsafe or negative values fail closed.
- [x] No write, no external call, nothing sensitive logged or returned.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-performance/carrier-performance.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-02-03 | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts` | RED with the scope decision replaced by `true`: the warehouse user counted 15 shipments instead of 3. GREEN: pass. |
| AC-DASH-02-05 | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts` | RED with the window parsed before the actor read: a caller without the permission got 400 instead of 403. GREEN: pass. |
| AC-DASH-02-04 | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts` | RED with the negative-fee check removed: a negative stored fee produced figures instead of 500. GREEN: pass. |
| AC-DASH-02-01, 02, 04, 05 | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts` | GREEN: 7 of 7 pass. |
| AC-DASH-02-01…03, 05 | `apps/api/src/carrier-performance/carrier-performance.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/910-carrier-performance.txt` for the isolated gate. |
| AC-DASH-02-01…03, 05 (round 1) | `apps/api/src/carrier-performance/carrier-performance.supertest.spec.ts` | RED (by the schema, not executed locally): `before()` created six GHN/GHTK accounts for the same shop with the constant label `perf`, so the second insert breaks `carrier_accounts_merchant_id_label_key` (P2002) and no HTTP row runs. GREEN: each account gets `perf-<uuid>`; specs `tsc --noEmit`, eslint and prettier pass; the PostgreSQL run is the isolated gate. |
| AC-DASH-02-02 (round mq1) | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts`, `carrier-performance.supertest.spec.ts` | RED via a Bun harness on `reportWindow` (auth exception stubbed) at `891f279a`: 4 of 7, `from=0099-12-03&to=0100-01-01`, `0000-02-29` and `0001-01-01` refused as INVALID_DATE. GREEN with `setUTCFullYear`: 7 of 7 (Feb 30 and 1900-02-29 still refused). The supertest replay row (`?to=0100-01-01` then `?from=0099-12-03&to=0100-01-01` → 200) runs in CI. |
| AC-DASH-02-02 (round mq2) | `apps/api/src/carrier-performance/carrier-performance.unit.spec.ts`, `carrier-performance.supertest.spec.ts` | RED via a Bun harness on `reportWindow` (auth exception stubbed) at `ef656b7d`: 3 of 7, `0000-02-29`, `1969-12-31` and `to=0100-01-01` accepted and `to=1970-01-10` defaulting to `1969-12-12`. GREEN with the 1970-01-01 floor and clamped default: 10 of 10 (Feb 30, RANGE_TOO_LONG, IN_FUTURE unchanged). The mq1 rows on years 0099/0100/0000 now expect OUT_OF_RANGE; the supertest rows (`?from=0000-02-29&to=0000-02-29` → 400 OUT_OF_RANGE on both fields, clamped replay → 200) run in CI. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-02 --file docs/product-spec/work-items/FEAT-DASH-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-performance/carrier-performance.unit.spec.ts src/carrier-performance/carrier-performance.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- Review round 1 (Codex CHANGES_REQUIRED on `3313aeff`). P1: the HTTP suite's `before()` reused the label `perf` for every fixture carrier account of one shop, breaking the `(merchant_id, label)` unique index, so the suite aborted before any row. Fix: unique `perf-<uuid>` label per fixture account (D8); production code unchanged.
- Review round 2: pending.
- Review round mq1 (Codex CHANGES_REQUIRED on `6d3b5281`). P1: the head conflicted with origin/main `c3e475a4` (FEAT-SRC-01 `GET /api/v1/orders` and other readers). Fix: merged origin/main in `891f279a`; `body-parsers.ts` keeps main's order and comment plus `registerCarrierPerformanceBodyGuard`; contracts regenerated with no drift (134 endpoints). P1: `Date.UTC` read years 00-99 as 1900-1999, so a returned default window (`0099-12-03`…`0100-01-01`) replayed as 400 INVALID_DATE. Fix: `setUTCFullYear` (D9) with unit and HTTP replay rows.
- Review round mq2 (Codex CHANGES_REQUIRED on `ef656b7d`). P1: `?from=0000-02-29&to=0000-02-29` passed date validation, then PostgreSQL rejected the year-0 `timestamptz` and the endpoint returned 500. Fix: supported dates start on 1970-01-01; earlier dates are 400 `OUT_OF_RANGE` on the field and the default `from` is clamped to the floor (D3, D9); OpenAPI parameter descriptions state the floor, contracts regenerated with no drift (136 endpoints).
- Review round mq3: pending.

## Residual limitations

SLA is not measured until shipments store a promised delivery time (Slice A2). Figures stay empty in production until shipment creation and tracking features store shipments and statuses. The HTTP + PostgreSQL suite was not executed locally.
