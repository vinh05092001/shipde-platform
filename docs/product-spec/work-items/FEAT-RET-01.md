# FEAT-RET-01 — Warehouse staff see which parcels are on their way back and not yet received

## Control

| Field                   | Value                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work Item ID            | `FEAT-RET-01`                                                                                                                                                                                                                                                                                                                                                                     |
| Feature ID              | `FEAT-RET-01`                                                                                                                                                                                                                                                                                                                                                                     |
| Status                  | `IN_PROGRESS`                                                                                                                                                                                                                                                                                                                                                                     |
| Delivery order          | 75, S06, Returns                                                                                                                                                                                                                                                                                                                                                                  |
| Dependencies            | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the non-locking actor re-read of `FEAT-TRK-04` and the foundation `shipments`, `shipment_events` and `return_records` tables. Does not depend on the open `FEAT-COM-06` return evidence slices. |
| Assigned author         | `CLAUDE` (Plan + Slice A1, 2026-12-03); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty              | `L2` |
| Reuse Decision          | `IN_REPO` |
| Risk                    | MEDIUM. A leaked queue exposes another shop's or another warehouse's parcels; a received parcel left in the queue, or an expected one missing, makes the warehouse chase the wrong parcels. Read-only: no write, no carrier call. |
| Allowed paths           | B: `apps/web/src/app/returns/expected/page.tsx`, `apps/web/src/features/expected-returns/expected-returns-api.ts`, `apps/web/src/features/expected-returns/ExpectedReturnsPanel.tsx`, `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/expected-returns.test.ts`, `apps/web/e2e/expected-returns.interactions.spec.ts`, `apps/web/e2e/feat-ret-01-expected-returns.production.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/returns/**`, one import line in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/760-expected-returns.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer                | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch                  | `feat/feat-ret-01-b-expected-returns-ui` |
| Implementation checkout | B: `.worktrees/20261205-ret01b-delivery` from `origin/main` `6357f17f3`. |
| Pull Request            | A1: merged on main. B: pending, proposed title `[FEAT-RET-01] Slice B: expected returns queue UI (SCR-RET-01)`. |

## Business outcome

Warehouse staff and the owner open one queue that lists every parcel the carrier is bringing back (or has brought back) to the shop and that nobody has received yet, with the date the return started and any expected arrival date. It is the expectation half of return receiving: the scan (FEAT-RET-02) checks a parcel against this queue. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RET-01 Return receiving](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority                                                       | Applies here                                                                                                            |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-01 Expected returns: queue from tracking/canonical status.                                                     |
| [Use cases](../docs/02-business/USE-CASES.md)                   | UC-RET-01 Receive a returned parcel (actor WAREHOUSE_OPERATOR); A1 supplies the expectation the scan validates against. |
| [State machines](../docs/02-business/STATE-MACHINES.md)         | Shipment `DELIVERY_FAILED → RETURNING → RETURNED`; Return receipt starts at `EXPECTED`.                                 |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md)      | Receive return/evidence (Owner A, Warehouse A).                                                                         |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md)  | `/returns` resource: expected returns, scan and evidence.                                                               |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md)               | SCR-RET-01 Return receiving: shipment/item expectation.                                                                 |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md)         | REP-RET-01 Return receiving: expected, received.                                                                        |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md)          | AC-RET-01 starts from "an expected return"; the duplicate-scan half is FEAT-RET-02.                                     |

## Preconditions and dependencies

`shipments` (canonical `current_status`), `shipment_events` (canonical `normalized_status`, `occurred_at`) and `return_records` (`received_at`, `expected_return_at`) exist on main from the foundation schema. Statuses are produced by FEAT-TRK-01…03, outside this slice. This slice adds no table and no migration. The scope rule is the merged FEAT-SRC-01 order read rule (`apps/api/src/orders/order-scope.ts`), reused unchanged; the actor re-read is the merged FEAT-TRK-04 `readTrackingActor`, reused unchanged.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is the queue read.** `GET /api/v1/returns/expected` (operation `listExpectedReturns`). The scan and receipt (FEAT-RET-02), return evidence (FEAT-COM-06) and SCR-RET-01 are later slices or other items.
2. **D2 — Which parcels are expected.** A shipment of the session shop whose stored canonical `current_status` is `RETURNING` or `RETURNED`, unless the shop holds a return record for it with `received_at` set. `RETURNED` stays in the queue because the carrier finishing the return is not the warehouse receiving it. Order: oldest shipment (`created_at`) first, then id, so paging is total and stable.
3. **D3 — Row content.** Shipment, order and carrier identifiers, waybill, status, the stored warehouse and branch references, `returning_since` (the `occurred_at` of the earliest `RETURNING` event, read only through the shop's own shipment; null without one), and the shop's unreceived return record id and `expected_return_at` (null without one). Return records are read in a separate query that carries the session `merchant_id` (and the shipment's), so a record another shop linked to the parcel is never fetched. Raw payloads, recipient data and money are never returned, so no BigInt is converted.
4. **D4 — Permission, session and validation order.** `shipment:receive_return` (no new permission, no role change; the FINANCE "V" column of the matrix is not seeded with this code and is left to a later slice). The route has `SessionGuard` and `PermissionsGuard`; a session without its own shop gets 403 before anything is read. The service then re-reads, with ordinary reads in one RepeatableRead snapshot (`inScopeSnapshot`), the session (ACTIVE, not revoked, absolute expiry and the shared `INACTIVITY_DAYS` limit), the user, role, permissions and grants through `readTrackingActor`, then the branch/warehouse grants (`orderScopes`); no `FOR UPDATE`, so a read never queues behind role administration. Only then is the query validated. A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
5. **D5 — Scope.** The merged order read rule on the shipment's own branch and warehouse, expressed as a query: tenant-wide readers (Owner or `search:tenant_wide`) see every shipment of the shop; anyone else needs every present dimension granted, an empty grant denies, and a shipment naming neither is visible tenant-wide only. Stored references resolve as `orderOrigin` does: a granted row's id always matches, its code matches unless that code is also the id of another, ungranted row of the shop. The same snapshot holds the grants, the page and its total.
6. **D6 — Query, errors and caching.** Only `page` (1…100000, default 1) and `page_size` (1…200, default 50), each at most once, as unsigned decimals without leading zero; anything else is 400 `VALIDATION_ERROR`. `fields[0].field` names the offending key (an unknown key matching the lowercase-only pattern `^[a-z_][a-z0-9_]{0,63}$` is named as itself; any other key text is reported as `query`, since it could carry data); a submitted value is never echoed. Errors use the merged `/orders` catch-all filter (`OrderErrorFilter`). Every response is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body (any transfer coding or a Content-Length that is not a decimal zero) is answered 400 by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.

## Author boundary and scope

In scope: `GET /api/v1/returns/expected`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: filters (warehouse, carrier, age), the scan and duplicate block (FEAT-RET-02), creating return records, return evidence (FEAT-COM-06), events `return.expected`, SCR-RET-01 and any write.

## Business rules and edge cases

- The tenant comes only from the session. Another shop's shipments and return records never appear.
- A received return record removes the parcel from the queue even while the carrier still reports `RETURNING`.
- A shipment naming neither branch nor warehouse is visible only to tenant-wide readers.

## API, event and data impact

New operation `listExpectedReturns` with schemas `ExpectedReturn` and `ExpectedReturnListResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/returns/returns.controller.ts:28` — route, guards, shopless 403 and no-ETag response.
- `apps/api/src/returns/returns.service.ts:34` — live actor and grants first, then query, scope, page, total and the shop's return records in one snapshot.
- `apps/api/src/returns/returns-view.ts:34` — queue condition, the shop-pinned return-record read (`:54`) and the raw-safe row.
- `apps/api/src/returns/returns-scope.ts:16` — order read rule as a query, with the code-shadowing rule.
- `apps/api/src/returns/returns-input.ts:33` — strict query; an unknown key is named, never its value.
- `apps/api/src/returns/returns-body-guard.ts:25` — GET-with-body guard.

## Acceptance matrix

| AC/Test ID   | Scenario                                                                                                                 | Expected result                                                                                                                                                                                 | Evidence required                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| AC-RET-01-01 | A1. The owner reads the queue of a shop with returning, returned, received, in-transit, unplaced and foreign shipments.  | 200; returning and returned unreceived shipments of this shop only, oldest first; meta with correlation, page, page_size and total; no raw payload, recipient data or money; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RET-01-02 | A1. A shipment with RETURNING events; one with a shop return record; one whose record belongs to another shop.           | returning_since is the earliest RETURNING occurred_at; return_record_id and expected_return_at come from the shop's own record only.                                                            | unit + integration                    |
| AC-RET-01-03 | A1. A warehouse-scoped user (warehouse stored by id or code), another shop's owner, a code shadowed by another row's id. | Only granted warehouses' parcels; the other shop sees only its own; a shadowed code is not granted.                                                                                             | unit + integration                    |
| AC-RET-01-04 | A1. page/page_size paging; page 0, page_size 201, a repeated or unknown key.                                             | Stable pages with the full total; 400 VALIDATION_ERROR whose fields[0].field names the key (e.g. `status`), echoing no value.                                                                   | unit + integration                    |
| AC-RET-01-05 | A1. No session, a role without the permission (also with a bad key), a body on the GET, a revoked session.               | 401 UNAUTHENTICATED, 403 FORBIDDEN (before query validation), 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store.                      | unit + integration                    |
| AC-RET-01-06 | B. Strict closed-schema decoder for expected returns queue pages, optional timestamps/UUIDs, page/size/total bounds and status enum. | Valid RETURNING/RETURNED pages decode; page/total mismatches, non-returning statuses and malformed timestamps return null. | unit |
| AC-RET-01-07 | B. Real Next.js + Chromium queue screen at 1440x900 and 390x844 renders rows without horizontal overflow, preserves keyboard focus across page-size filter/refresh/pagination, follows read-only tracking and shell list links, passes axe a11y (`options({ preload: { assets: ['media'] } })` before `withTags`), shows empty state, and recovers from retryable errors, 403 and 401. | Pagination and page-size filter query exact `page`/`page_size`; 0 axe violations and 0 horizontal overflow at 1440px and 390px; row tracking link opens `/shipments/{id}/tracking` and shell nav returns to `/returns/expected`; empty, 503 retry, 403 forbidden and 401 signed-out states render cleanly without leaking server text. | interaction + production Next.js Playwright, Chromium |

## UI states

Slice B ships `/returns/expected` (SCR-RET-01 expected queue) inside `SessionScreen`: loading (`role="status"`), empty queue state, responsive paginated table (8-column desktop table + compact mobile `<dl>` metadata with 40px touch-target row links) with focus-safe page-size selector and refresh, 403 `ForbiddenPanel`, 401 `signed-out`, and retryable error recovery.

## Slice plan and task breakdown

| Slice                             | Deliverable                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| A1 — Expected queue (merged)      | Read-only queue, contract, AC-01…05. About 300 production lines.                                |
| A2 — Filters and waybill lookup   | Warehouse, carrier and age filters; look up one expected parcel by waybill for the scan screen. |
| B — Screen (this branch)          | `/returns/expected` queue on SCR-RET-01 with strict decoder, unit tests and Chromium specs. AC-06…07. |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] No audit row is needed for a list read; nothing sensitive is logged or returned.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/returns/returns.unit.spec.ts`.

| AC              | Test location                                    | Observed evidence                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-RET-01-03    | `apps/api/src/returns/returns.unit.spec.ts`      | RED with the code-shadowing filter removed: the code naming another row's id was granted. GREEN: pass.                                                                                                                               |
| AC-RET-01-05    | `apps/api/src/returns/returns.unit.spec.ts`      | RED with the query validated before the actor re-read: a caller without the permission got 400 instead of 403. Review round 1: RED with the query validated before `orderScopes`: no grant row was read before the 400. GREEN: pass. |
| AC-RET-01-06    | `apps/web/src/tests/expected-returns.test.ts`    | B GREEN (2026-12-05): `bun src/tests/expected-returns.test.ts` passed all queue decoder and negative schema checks. |
| AC-RET-01-07    | `apps/web/e2e/expected-returns.interactions.spec.ts`, `apps/web/e2e/feat-ret-01-expected-returns.production.spec.ts` | B GREEN (2026-12-05): 5/5 serial Chromium interaction tests passed. Canonical production Next.js suite (`feat-ret-01-expected-returns.production.spec.ts`, 2026-12-07) adds 1440x900 + 390x844 responsive layout, keyboard focus/navigation, read-only tracking + shell list link verification, and `AxeBuilder` (`options({ preload: { assets: ['media'] } })` before `withTags`), alongside targeted `ExpectedReturnsPanel.tsx` fixes for 390px horizontal overflow, toolbar focus retention, `<select>` surface tokens, and 40px row-link touch targets; all 4 production Chromium cases passed. The 8/8 production build, UI audit, and inspection of populated screenshots at both viewport widths passed. |
| AC-RET-01-05    | `apps/api/src/returns/returns.unit.spec.ts`      | RED with the body guard not registered in `applyBodyParsers`: a GET with a body passed. GREEN: `0`, `00`, `000` pass; `1`, `01`, `-0`, `+0`, `0x0`, non-digits and any transfer coding are refused.                                  |
| AC-RET-01-02    | `apps/api/src/returns/returns.unit.spec.ts`      | Review round 1: RED with the shop filter removed from the return-record query: the recorded `where` had no `merchant_id`. GREEN: the read carries `merchant_id` and `shipment.merchant_id`.                                          |
| AC-RET-01-04    | `apps/api/src/returns/returns.unit.spec.ts`      | Review round 1: RED with every unknown key reported as `query`: `?status=` did not name `status`. GREEN: pass.                                                                                                                       |
| AC-RET-01-04 | `apps/api/src/returns/returns.unit.spec.ts` | Review round 2: RED with the key pattern case-insensitive: `STATUS` was named instead of `query`. GREEN: the pattern is lowercase only, as D6 states. |
| AC-RET-01-01…05 | `apps/api/src/returns/returns.unit.spec.ts`      | GREEN: 9 of 9 pass.                                                                                                                                                                                                                  |
| AC-RET-01-01…05 | `apps/api/src/returns/returns.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/760-expected-returns.txt` for the isolated gate.                                                                                  |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-01 --file docs/product-spec/work-items/FEAT-RET-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/web exec playwright test e2e/feat-ret-01-expected-returns.production.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/returns/returns.unit.spec.ts src/returns/returns.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

The queue stays empty in production until FEAT-TRK-01…03 set canonical return statuses. `returning_since` is null for shipments whose RETURNING scan never arrived as an event. The HTTP + PostgreSQL suite was not executed locally.
