# FEAT-DASH-01 — Staff open the console and see today's real order workload for what they may see

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-01` |
| Feature ID | `FEAT-DASH-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 123, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the source orders of `FEAT-SRC-01`/`FEAT-SRC-02` and their read scope rule (`apps/api/src/orders/order-scope.ts`), the non-locking in-snapshot actor read of `FEAT-TRK-04`, exception workbox `SCR-EXC-01` (`/exceptions`, `FEAT-EXC-02` Slice B), and merged `GET /api/v1/reports/dashboard` (A1 `#782`, A2 `#1021`). |
| Assigned author | `GEMINI` (Slice B, AGY CLI lane `agy02`, 2026-12-05); `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A count that includes another shop's or an ungranted warehouse's orders leaks business volume; a wrong day boundary shows yesterday's work as today's; a stale-session response could leak a previous account's figures. Read-only: no write, no external call, no money field. |
| Allowed paths | Slice B: `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/features/role-dashboard/**`, `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/navigation-routes.test.ts`, `apps/web/src/tests/role-dashboard-api.test.ts`, `apps/web/src/tests/role-dashboard-screen.test.tsx`, `apps/web/e2e/role-dashboard-harness.ts`, `apps/web/e2e/role-dashboard.interactions.spec.ts`, `apps/web/e2e/feat-dash-01-dashboard.production.spec.ts`, this Work Item (`docs/product-spec/work-items/FEAT-DASH-01.md`), its register row (`docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`) and its one TRACEABILITY row (`docs/product-spec/docs/00-control/TRACEABILITY.md`). Owner overview redesign (UI follow-up, 2026-12-08) adds: `apps/web/src/components/ui/{PageHeader,StatTile,EmptyState,Skeleton}.tsx`, `apps/web/src/components/ui/motion.ts`, `apps/web/src/app/globals.css` (motion tokens and skeleton only), `apps/web/src/features/role-dashboard/period.ts`. Console colour tokens slice (2026-12-09) adds: `apps/web/src/app/globals.css` (colour tokens, badge tones and operational motion), `apps/web/e2e/ui-colors.interactions.spec.ts`. Overview redesign (2026-12-10) adds: `apps/api/src/reports/dashboard.service.ts` and its specs (`dashboard*.spec.ts`), `apps/api/test-manifest/822-role-dashboard-daily.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `apps/web/src/tests/role-dashboard-overview.test.tsx` and `apps/web/e2e/role-dashboard-extras.ts`. (Merged Slice A1 `#782` and Slice A2 `#1021` touched `apps/api/src/reports/**`, `apps/api/src/session/session.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/orders/order-scope.ts`, `apps/api/src/tracking/tracking-actor.ts`, `apps/api/src/rbac/rbac.service.ts`, `apps/api/src/tracking/tracking-body-guard.ts`, `apps/api/test-manifest/820-role-dashboard.txt`, `apps/api/test-manifest/821-role-dashboard-sections.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`.) |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-01-b` |
| Implementation checkout | A1 (branch `feat/feat-dash-01-a1-role-dashboard`, merged `#782`) `.worktrees/dash01` from main `2aaac0b7`; A2 (merged `#1021`) `.worktrees/dash01a2` from main `84761547`; Slice B `.worktrees/20261205-dash01b-delivery` from `origin/main` `6837d6c48`. |
| Pull Request | A1 `#782` (merged). A2 `#1021` (merged). Slice B pending, proposed title `[FEAT-DASH-01] Slice B: SCR-DASH-01 role dashboard screen at /dashboard`. |

## Business outcome

When staff open Tổng quan theo vai trò (`SCR-DASH-01` at `/dashboard`), the first thing they need is today's real workload across the sections they are authorized to see: new source orders (today and last 7 days), open/overdue/due-soon delivery exception cases with direct drill-down to `/exceptions` (when holding `shipment:track_exceptions`), and expected/received returns (when holding `shipment:receive_return`), strictly scoped to the shop (`SHOP`) or granted branches/warehouses (`GRANTED`). Unrelated prototype Control Tower behavior at `/?view=dashboard` remains preserved intact. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-DASH-01 Tổng quan theo vai trò](../docs/03-ux/INFORMATION-ARCHITECTURE.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-01: role dashboard, today's work and outcome metrics. |
| [Reports catalog](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-OPS-01 shipment operations (created …); every summary supports drill-down to the underlying records (Slice B). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | View/create source order (`order:view`), track exceptions (`shipment:track_exceptions`), receive returns (`shipment:receive_return`); permission evaluation includes tenant, branch and warehouse scope. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/reports` resource group: role-scoped summaries; timestamps ISO-8601 UTC. |
| [Screens](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | SCR-DASH-01 `/dashboard`, Tổng quan theo vai trò; drill-down target SCR-EXC-01 `/exceptions`. |
| [Architecture](../docs/06-architecture/SYSTEM-ARCHITECTURE.md) | Read models and dashboard summaries can be rebuilt from authoritative records: live counts, no stored summary. |

## Preconditions and dependencies

`orders` (with `created_at`, `branch_id`, `warehouse_id` and the `(merchant_id, created_at)` index) is on main and is written by FEAT-SRC-01 manual create and FEAT-SRC-02 ingestion. Shipments, exceptions, returns and settlement data were added incrementally:

- Slice A1 (`#782`, merged): `GET /api/v1/reports/dashboard` counts live `orders` in today and last-7-days Vietnam windows.
- Slice A2 (`#1021`, merged): adds `exceptions` (`shipment:track_exceptions`, FEAT-EXC-02 scope/due-state rules) and `returns` (`shipment:receive_return`, FEAT-RET-01/02 rules) under the same snapshot.
- Slice B (this branch): consumes `GET /api/v1/reports/dashboard` (`RoleDashboardResponse`) at `/dashboard` (`SCR-DASH-01`). `SCR-EXC-01` (`/exceptions`, FEAT-EXC-02 Slice B) is merged on main and linked as the supported drill-down for `exceptions`.
- **Missing drill-down dependencies recorded separately:** `SCR-ORD-01` (`/orders` source order list screen) and `SCR-RET-01` (`/returns` expected-returns queue screen) do not exist on `origin/main` yet (the prototype tabs `/?view=shipments` and `/?view=returns` render mock data, and `/orders/ingestions` is a batch ingestion screen gated by `order:view_create`). No fabricated link or disabled action is rendered for `orders` or `returns`; they will be wired when `FEAT-SRC-01` Slice B and `FEAT-RET-01` Slice B land.

## Decisions and clarification markers

All A1/A2 decisions were taken by Claude (2026-12-03, 2026-12-04); Slice B UI decisions (D11–D16) were taken by Gemini (2026-12-05) under the Operator's standing authorization. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is one read.** `GET /api/v1/reports/dashboard` (`getRoleDashboard`) returns the orders section. Sections for shipments, exceptions, returns and money join as their features produce data; the SCR-DASH-01 screen is Slice B.
2. **D2 — Business day.** The calendar day in `Asia/Ho_Chi_Minh` (fixed UTC+7, no daylight saving) that contains the database clock read in the same snapshot (`meta.evaluated_at`). "Today" runs from 00:00 of that day up to and including `evaluated_at`; "last 7 days" from 00:00 six days earlier up to and including `evaluated_at`. An order whose `created_at` is later than the evaluation instant (clock skew), even on the same day, is never counted (review round 1).
3. **D3 — Permission.** `order:view` (the matrix "View/create source order" read, held by every shop role that sees orders). No new permission and no role change. Owners and holders of `search:tenant_wide` are tenant-wide (`scope: SHOP`); everyone else is `GRANTED`.
4. **D4 — Session and snapshot.** The route has `RbacSeedGuard` and `SessionGuard` only (the shared `PermissionsGuard` reads the user and device session by id without a shop predicate, so it is not used here; review round 2). The controller takes the user, shop and session ids SessionGuard resolved, refuses a session without a shop with 403 before any read, and the service authorizes by reading, with ordinary reads in one RepeatableRead snapshot (`inScopeSnapshot`, retried on serialization failure), the session (ACTIVE, not revoked, absolute expiry and the shared inactivity limit), user, role, permissions and grants through the merged FEAT-TRK-04 reader (no `FOR UPDATE`, so a read never queues behind role administration). A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`; a missing permission gets 403 before any order is read.
5. **D5 — Scope.** Exactly the merged order read rule: `orderScopes` and `orderInScope`, unchanged. A tenant-wide reader counts all of the shop's orders in the window. Anyone else counts per stored origin: the orders are grouped by `(branch_id, warehouse_id)` and each distinct reference is resolved by the new `orderOrigins`, which applies `orderOrigin`'s resolution (UUID to the row with that id, else the row with that code) in one read per dimension, then `orderInScope` decides. A reference no shop row matches stays unresolved: a specific grant never covers it, and a wildcard (`*`) grant on that dimension covers it, exactly as `getOrder` decides for the same order. Every query carries the session `merchant_id`, including the permission re-read (`tenantPinned`).
6. **D6 — Errors and caching.** Errors use the merged `/orders` catch-all filter (`OrderErrorFilter`). Every success is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body (any transfer coding, or a Content-Length that is not a decimal zero) is answered 400 `VALIDATION_ERROR` by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.
7. **D7 — A2 sections, each under its own permission.** The route's entry permission stays `order:view` (D3, unchanged, so A1's 403 is unchanged). The `exceptions` section is filled only when the same live permission set (read in the D4 snapshot) holds `shipment:track_exceptions` (the FEAT-EXC-02 workbox read); the `returns` section only with `shipment:receive_return` (the FEAT-RET-01 queue read). Without it the section is `null`, never zero and never a 403, and its table is not read. Both fields are always present (closed schema).
8. **D8 — Exceptions section.** Over the shop's cases (case and joined shipment pinned to the session `merchant_id`, as the workbox does) inside the FEAT-EXC-02 case scope (`caseScopeWhere`, the order read rule on the case's own branch and warehouse): `open` = status not RESCUED, RETURNED or UNRESOLVED (the workbox default list); `overdue` = open and `deadline_at` at or before `evaluated_at`; `due_soon` = open and `deadline_at` after `evaluated_at` and at most `DUE_SOON_HOURS` (4) later, the workbox `dueState` boundaries exactly; `opened_today` = cases of any status created in today's D2 window. The snapshot clock is the one A1 reads.
9. **D9 — Returns section.** `expected` is exactly the FEAT-RET-01 queue total (`expectedWhere` with `shipmentScopeWhere`: RETURNING or RETURNED shipments without a received return record of this shop). `received_today` counts this shop's return records whose `received_at` lies in today's D2 window and whose shipment is this shop's and inside the same shipment scope.
10. **D10 — Deferred sections.** A shipment section waits for a shipment list read (no shipment list route or shipment view permission distinct from tracking exists on main to drill down to); money sections stay in FEAT-DASH-04 (COD dashboard) and settlement screens. Both are Slice A3 or later.
11. **D11 — Slice B route, navigation and Control Tower preservation.** `SCR-DASH-01` mounts at the canonical IA route `apps/web/src/app/dashboard/page.tsx` (`/dashboard`), inheriting `RootLayout` (`AuthProvider` + `AppShell`). One additive entry `role-dashboard` (`Tổng quan theo vai trò`, `/dashboard`, permission `['order:view']`) joins `apps/web/src/components/shell/navigation.ts` under group `Tổng quan` so authorized staff reach `/dashboard` via sidebar, `Ctrl/Cmd+K` palette, and breadcrumbs. Existing Control Tower at `/?view=dashboard` (`apps/web/src/app/page.tsx` + `ControlTowerTab.tsx`) is untouched and passes `preservation-smoke.test.ts` (10/10).
12. **D12 — Authorized sections only, no fabricated sections or drill-downs.** The screen renders `orders` always (entry permission `order:view`), `exceptions` only when `data.exceptions !== null`, and `returns` only when `data.returns !== null`. A `null` section is completely omitted (never shown as zero or 403), and the grid adapts cleanly across 1, 2, or 3 authorized sections. Only `/exceptions` (`SCR-EXC-01`) is linked as a drill-down because `SCR-ORD-01` (`/orders`) and `SCR-RET-01` (`/returns`) are not yet built on `origin/main`; deferred shipment/money sections (D10) are not fabricated.
13. **D13 — Semantic status badges & WCAG `<dl>` structure.** Alert badges (`Cần xử lý ngay` via `.badge-risk` on `overdue`, `Sắp đến hạn` via `.badge-warn` on `due_soon`) render only when the count is strictly greater than zero and pair color with explicit Vietnamese text. Hints and badges live inside `<dd>` so every `<div>` group inside `<dl>` contains only `<dt>` and `<dd>` (0 `axe-core` `definition-list` violations).
14. **D14 — Fail-closed contract decode.** `decodeRoleDashboard` validates closed keys at every object level, non-empty `meta.correlation_id`, strict RFC 3339 `meta.evaluated_at` (`parseDateTime`), `data.time_zone === 'Asia/Ho_Chi_Minh'`, `data.scope` in `SHOP | GRANTED`, `data.business_date === businessDateOf(evaluatedMs)` (UTC+7), non-negative safe integer counts, `created_today <= created_last_7_days`, and `overdue + due_soon <= open`. Any off-contract payload fails closed to fixed Vietnamese `unavailable` copy without exposing raw server text.
15. **D15 — Session and request-order safety.** `RoleDashboardPanel` mounts with `key={token}` so switching accounts immediately drops prior tenant counts. `fetchRoleDashboard` invokes `onStatus` on headers arrival; `401` signs out via `logout()` only when `answeredStoredSession(token, storedSessionToken())` is true (preserving a newer tab's sign-in and rendering a reload prompt instead). A late `200` answering a replaced token is also discarded into the session-changed error view. Every `Tải lại` aborts any in-flight request and increments `requestSeq` so late responses never overwrite newer counts.
16. **D16 — Quiet-day empty state.** When every authorized figure is zero (`isQuietDay(data)` checks only non-null sections), an accessible `role="status"` notice explains that no new orders or authorized open exceptions/expected returns exist in scope and points to `Tải lại`, while keeping the authorized zeroed metric cards visible.

## Author boundary and scope

- **Slice A1 (merged `#782`) & Slice A2 (merged `#1021`):** `GET /api/v1/reports/dashboard` (orders, exceptions, returns); OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.
- **Slice B (this branch `feat/feat-dash-01-b`):** `SCR-DASH-01` at `/dashboard` consuming `GET /api/v1/reports/dashboard` via `@shipde/contracts`; additive `navigation.ts` link under `order:view`; authorized-section rendering (`orders`, optional `exceptions` + `/exceptions` drill-down, optional `returns`); `SHOP`/`GRANTED` scope & Vietnam business date strip; full UI states (`signed-out`, `loading`, `ready`, `quiet-day empty`, `403`, `401`/cross-tab session change, `503`/`500`/network/off-contract error with retry); unit tests and Playwright interaction tests.
- **Out of scope:** New API routes or OpenAPI/contract edits; editing Control Tower (`apps/web/src/app/page.tsx`, `ControlTowerTab.tsx`); `SCR-ORD-01` (`/orders`) or `SCR-RET-01` (`/returns`) screens; deferred shipment/money sections (Slice A3, D10); branch/warehouse filter controls; exports; protected path changes.

## 5-line design plan (Slice B, before JSX)

1. **Primary task:** Staff with `order:view` open `/dashboard` (`SCR-DASH-01`, Tổng quan theo vai trò) to review today's real workload across their authorized sections (`orders`, `exceptions` with `/exceptions` drill-down, `returns`) inside their granted scope.
2. **Layout & controls:** Single-column operational page inside `AppShell` (`max-w-7xl`): page title/subtitle header, compact status strip (`Ngày làm việc`, scope badge + description, `Cập nhật lúc` in `Asia/Ho_Chi_Minh`, `Tải lại` button), optional quiet-day status banner, adaptive 1–3 column section grid (`md:grid-cols-2`, `xl:grid-cols-3`), and monospace `correlation_id`.
3. **Tokens & primitives:** Reuse `globals.css` tokens (`--primary`, `--text-*`, `--bg-*`, `--border-*`, `--status-*`), `.modern-card`, `.btn-secondary`, `.badge-info`/`.badge-warn`/`.badge-risk`, `tabular-nums`, `font-mono`, Lucide icons (`aria-hidden="true"`), and `StatePanels` (`SignInPanel`, `ForbiddenPanel`, `LoadingPanel`, `CorrelationId`); zero arbitrary Tailwind values, zero hex literals, zero emojis, zero nested cards.
4. **Authorization & drill-down honesty:** Omit `null` sections completely (never zeroes or fake 403s); link only existing `/exceptions` (`SCR-EXC-01`) when `exceptions` is present; omit fabricated buttons for unbuilt `/orders` and `/returns` screens and deferred shipment/money sections.
5. **UI states:** Dedicated coverage for `signed-out` (`SignInPanel`, zero requests), `loading` (`LoadingPanel`), `ready` (full 3-section `SHOP` and partial `GRANTED` views), `empty` (quiet-day `role="status"`), `403` (`ForbiddenPanel`), `401` (stored-session logout vs newer-tab preservation + stale-200 drop), and `503`/`500`/network/off-contract retry.

## Business rules and edge cases

- The tenant comes only from the session; a platform admin and a session without a shop are refused.
- An order naming neither branch nor warehouse is counted for tenant-wide readers only.
- A user with an empty grant list counts zero, never the whole shop.
- Midnight in Ho Chi Minh City (17:00 UTC) starts a new business day.
- A `null` optional section means the caller lacks that section's permission and must never be coerced to `0`.

## API, event and data impact

Merged in A1/A2 (`#782`, `#1021`): operation `getRoleDashboard` with schemas `RoleDashboard`, `RoleDashboardExceptions`, `RoleDashboardReturns`, `RoleDashboardResponse` (closed objects), tag `Reports`; generated types exported from `@shipde/contracts`. Slice B makes zero API, contract, schema, migration, or event changes.

## WHERE (key files)

- `apps/api/src/reports/dashboard.controller.ts:26` — route, guards, permission and no-ETag response.
- `apps/api/src/reports/dashboard.service.ts:27` — business day and half-open windows.
- `apps/api/src/reports/dashboard.service.ts:54` — one snapshot: live actor, clock, scopes and counts.
- `apps/api/src/orders/order-scope.ts:103` — `orderOrigins`, batched origin resolution.
- `apps/api/src/reports/dashboard-body-guard.ts:15` — GET-with-body guard.
- `apps/web/src/app/dashboard/page.tsx:5` — SCR-DASH-01 `/dashboard` route entry.
- `apps/web/src/components/shell/navigation.ts:51` — additive `role-dashboard` (`/dashboard`) navigation target gated by `order:view`.
- `apps/web/src/features/role-dashboard/RoleDashboardPage.tsx:10` — session wrapper, `key={token}` remount, stored-session 401 guard.
- `apps/web/src/features/role-dashboard/api.ts:75` — fail-closed `decodeRoleDashboard`, UTC+7 `businessDateOf`, `isQuietDay`, and `fetchRoleDashboard`.
- `apps/web/src/features/role-dashboard/useRoleDashboard.ts:24` — AbortController, request sequence, and cross-tab session guard.
- `apps/web/src/features/role-dashboard/RoleDashboardPanel.tsx:136` — pure SCR-DASH-01 body (status strip, quiet-day banner, authorized metric sections, `/exceptions` drill-down, failure states).
- `apps/web/src/features/role-dashboard/labels.ts:7` — Vietnamese scope and canonical failure copy.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-01-01 | A1. The owner reads the dashboard; orders exist today, three days ago and ten days ago. | 200; business_date is the Ho Chi Minh day of meta.evaluated_at; scope SHOP; created_today and created_last_7_days count every order of the shop in the half-open windows; no-store, no ETag, meta with correlation_id and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-01-02 | A1. A warehouse-scoped user; orders stored at the granted warehouse by id and by code, another warehouse, no origin; another shop's owner. | scope GRANTED; only the granted warehouse's orders are counted; the other shop counts only its own orders. | unit + integration |
| AC-DASH-01-03 | A1. No session, a role without order:view, a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN (no order read), 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |
| AC-DASH-01-04 | A2. The owner reads the dashboard; the shop has open, overdue, due-soon and closed exception cases, expected returns and a return received today; another shop has its own. | exceptions `{open, overdue, due_soon, opened_today}` and returns `{expected, received_today}` count only the shop's rows with the D8/D9 rules; every query carries the session merchant_id. | unit + integration |
| AC-DASH-01-05 | A2. A warehouse-scoped user (holds both section permissions) granted one warehouse; cases and returns at the granted warehouse by id and code, another warehouse and no origin. | Only rows the case/shipment scope rule lets the user see are counted. | unit + integration |
| AC-DASH-01-06 | A2. Roles holding order:view but not shipment:track_exceptions and/or shipment:receive_return (Accountant, Ops/CSKH). | 200; each section whose permission is missing is null and its table is not read; the orders section is unchanged. | unit + integration |
| AC-DASH-01-07 | B. Signed-in owner opens `/dashboard` with all three sections authorized. | Sends `GET /api/v1/reports/dashboard` (`no-store`, Bearer); renders Vietnam `business_date`, `scope` (`SHOP`), `evaluated_at`, `correlation_id`, orders, exceptions (with alert badges only when `> 0` and real `/exceptions` drill-down), returns, `tabular-nums`, and 0 `axe-core` WCAG 2.1 A/AA violations. | unit + Playwright interaction |
| AC-DASH-01-08 | B. Partial-permission user (`GRANTED` scope, `exceptions: null` and/or `returns: null`) opens `/dashboard`; navigation & Control Tower checks. | Null sections are omitted completely (never zeroes, never 403, no `/exceptions` link when `exceptions === null`); no fabricated links on orders/returns; `/dashboard` registered under `order:view`; existing `/?view=dashboard` Control Tower preserved. | unit + Playwright interaction |
| AC-DASH-01-09 | B. Quiet day (all authorized counts are zero) and `Tải lại` reload. | Accessible `role="status"` empty notice names only authorized sections; zero alert badges omitted; clicking `Tải lại` enters loading and renders fresh counts cleanly. | unit + Playwright interaction |
| AC-DASH-01-10 | B. Off-contract payload (extra/missing keys, wrong `time_zone`/`scope`, `business_date` day mismatch, `created_today > created_last_7_days`, `overdue + due_soon > open`) and `503`/network failures. | Fails closed to fixed Vietnamese error states with `correlation_id` (never raw server text) and recovers cleanly on retry. | unit + Playwright interaction |
| AC-DASH-01-11 | B. Signed-out visit, `403 FORBIDDEN`, and `401` / late `200` across tabs. | Signed-out shows `SignInPanel` with 0 API requests; `403` renders `ForbiddenPanel` with `correlation_id`; `401` signs out only if the stored token matches, while preserving a newer tab's token and dropping stale-session responses with a reload prompt. | unit + Playwright interaction |

## UI states

`SCR-DASH-01` at `/dashboard` (Slice B) implements:

- **Signed out / unauthenticated:** `SignInPanel` (zero API requests sent).
- **Loading:** `LoadingPanel` skeleton during initial fetch and manual `Tải lại`.
- **Ready (data):** Business date (`DD/MM/YYYY`), scope badge (`Toàn shop` / `Kho & chi nhánh được cấp quyền`) with explanation, `evaluated_at` (`Asia/Ho_Chi_Minh`), `Tải lại` button, authorized metric sections only (`orders`, optional `exceptions` with `> 0` overdue/due-soon badges and `/exceptions` drill-down, optional `returns`), and `correlation_id`.
- **Empty (quiet day):** `role="status"` notice when every authorized figure is zero, mentioning only authorized sections.
- **Forbidden (403):** Dedicated `ForbiddenPanel` with `correlation_id`, link back to `/`, and permission re-check button.
- **Session expired / replaced (401 or cross-tab token change):** Stored-session logout into `SignInPanel`; if another tab replaced `shipde_token`, preserves the newer session and renders `role-dashboard-error-expired` with `Tải lại trang`.
- **Recoverable errors (503 / 500 / network / off-contract):** Fixed Vietnamese `role="alert"` panel (stating no data changed), `correlation_id`, and `Thử lại`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Today's order counts (merged `#782`) | Read-only counts, contract, AC-01…03. |
| A2 — Exception and return sections (merged `#1021`) | Exception workbox and returns counts, each under its own permission (D7–D9), contract, AC-04…06. |
| A3 — Later sections | Shipment counts once a shipment list read exists; money stays in FEAT-DASH-04 (D10). |
| B — Screen (this branch `feat/feat-dash-01-b`) | `SCR-DASH-01` at `/dashboard` consuming `GET /api/v1/reports/dashboard` with authorized sections, `/exceptions` drill-down, full state coverage, unit & Playwright interaction tests (D11–D16, AC-07…11). |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [x] T04 — Merged Slice A1 (`#782`).
- [x] T05 — Record D7–D10 and the A2 matrix (AC-DASH-01-04…06).
- [x] T06 — Implement the A2 sections and contract; A2 unit rows GREEN.
- [x] T07 — Merged Slice A2 (`#1021`).
- [x] T08 — Inspect IA, current dashboard route, report catalog and existing drill-down routes; record Slice B decisions (D11–D16), 5-line design plan, and AC-07…11.
- [x] T09 — Implement `SCR-DASH-01` `/dashboard`, `role-dashboard` feature module, and additive `order:view` nav entry while preserving Control Tower.
- [x] T10 — Write focused unit and Playwright interaction tests; observe causal RED/GREEN.
- [x] T11 — Run lint, typecheck, format, no-hardcode, `ui-audit.mjs`, `next build`, Playwright interactions (`--workers=1`), and Desktop 1440 / Mobile 390 visual verification.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session guard on the route and the permission check on shop-pinned reads in the snapshot; cross-tenant negative test; client remounts on token change (`key={token}`) and drops cross-tab stale responses.
- [x] Nothing is written or logged; only authorized counts are returned and rendered.
- [x] No money field is returned; no external call; no fabricated action or drill-down.

## Verify & RED

Unit rows (API A1/A2): `pnpm exec tsx --tsconfig tsconfig.json --test src/reports/dashboard.unit.spec.ts` / `bun test ./src/reports/dashboard-sections.unit.spec.ts`.
Unit rows (Web Slice B): `bun test ./src/tests/role-dashboard-api.test.ts ./src/tests/role-dashboard-screen.test.tsx`.
Playwright interactions (Web Slice B): `bunx playwright test -c playwright.interactions.config.ts e2e/role-dashboard.interactions.spec.ts --workers=1`.
Playwright real Next.js `/dashboard` production spec (Web Slice B, 1440×900 & 390×844, read-only fixtures, Axe A/AA + keyboard `/exceptions` drill-down): `bunx playwright test e2e/feat-dash-01-dashboard.production.spec.ts --workers=1` (6/6 Chromium passed after production build 8/8). Reviewed 1440×900 and 390×844 screenshots of loading, focused drill-down and the destination. The Axe audit is scoped to the dashboard. FEAT-EXC-02 owns the destination table keyboard-scroll follow-up.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-01-02 | `apps/api/src/reports/dashboard.unit.spec.ts` | RED with the `orderInScope` check removed from the grouped count: the warehouse user counted `{15, 22}` instead of `{5, 12}`. GREEN: pass. |
| AC-DASH-01-03 | `apps/api/src/reports/dashboard.unit.spec.ts` | RED with the guard not registered in `applyBodyParsers`: no `dashboardBodyGuard` ran before the JSON parser. GREEN: pass. |
| AC-DASH-01-01 | `apps/api/src/reports/dashboard.unit.spec.ts` | Review round 1: RED with today's window ending at next midnight instead of the snapshot clock. GREEN: both windows end at `evaluated_at`. |
| AC-DASH-01-02 | `apps/api/src/reports/dashboard.unit.spec.ts` | Review round 1 & 2: GREEN (9 of 9 pass; merged in `#782`). |
| AC-DASH-01-04…06 | `apps/api/src/reports/dashboard-sections.unit.spec.ts` | Slice A2: RED with scope dropped; GREEN 4 of 4 pass (merged in `#1021`). |
| AC-DASH-01-10 (B, causal RED/GREEN) | `apps/web/src/tests/role-dashboard-api.test.ts` | Causal RED by mutation: removing `data.business_date !== businessDateOf(evaluatedMs)` in `decodeRoleDashboard` failed `AC-DASH-01-10` at line 71 (`4 pass, 1 fail`, accepting `business_date: "2026-12-04"` for `evaluated_at: "2026-12-05T05:30:00.000Z"`). Restored guard -> GREEN: `9 pass, 0 fail` across `role-dashboard-api.test.ts` and `role-dashboard-screen.test.tsx`. |
| AC-DASH-01-08 (preservation) | `apps/web/src/tests/app-shell.test.tsx`, `notification-rules.test.ts`, `preservation-smoke.test.ts` | GREEN: all 3 pass (`preservation-smoke`: `10/10` surfaces including `SMOKE-DASH-01` Control Tower). |
| AC-DASH-01-07…11 (B, Playwright interactions) | `apps/web/e2e/role-dashboard.interactions.spec.ts`, `apps/web/e2e/role-dashboard-harness.ts` | Native Windows Playwright (`bunx playwright test -c playwright.interactions.config.ts e2e/role-dashboard.interactions.spec.ts --workers=1`, `bun build` harness): `5 passed` (0 failed, 10.5s). Every stub verified with 0 errors against `docs/product-spec/contracts/openapi.yaml` (`contractErrors('getRoleDashboard', ...)`), and 0 `axe-core` WCAG 2.1 A/AA violations. |

## UI Audit & Visual Evidence (Slice B)

- **`bun C:/ShipDeWorker/npm/ui-audit.mjs .`:** PASS — scanned 8 changed web/ui files against `origin/main`, 0 UI craft issues, `Style and VND guard checked 678 findings, 0 violations.`
- **`bun C:/ShipDeWorker/npm/ui-shot.mjs` blocker (recorded honestly):** Direct invocation against the compiled `next start` `/dashboard` failed with `EPERM: operation not permitted, mkdir 'C:\Users\gumac\AI\shipde-ops\shots\feat-dash-01-b'` because `ui-shot.mjs` hardcodes an output directory under `C:\Users\gumac\AI\shipde-ops\shots` where lane `agy02` has no write ACL.
- **Isolated Playwright visual capture & inspection (compiled `next build` + `next start` `/dashboard` inside real `AppShell` + `globals.css`):**
  - Signed-in Owner (`SHOP` scope, 3 sections + `/exceptions` drill-down): Desktop `1440x900` (`overflowX=0`, `unlabeledButtonsInMain=0`, `axeViolations=0`, `errors=[]`) and Mobile `390x844` (`overflowX=0`, `unlabeledButtonsInMain=0`, `axeViolations=0`, `errors=[]`).
  - Signed-in Warehouse (`GRANTED` scope, 2 sections, `exceptions: null` omitted): Desktop `1440x900` and Mobile `390x844` (`overflowX=0`, `unlabeledButtonsInMain=0`, `axeViolations=0`, `errors=[]`).
  - Visually inspected all 4 PNG screenshots: active sidebar highlight (`Tổng quan theo vai trò`), breadcrumbs (`Ship Dễ > Tổng quan > Tổng quan theo vai trò`), crisp Ink Navy / warm neutral palette, `tabular-nums`, semantic alert badges only on `> 0`, balanced 3-col / 2-col desktop & 1-col mobile stacking, zero overflow or clipping.

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-01 --file docs/product-spec/work-items/FEAT-DASH-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun C:/ShipDeWorker/npm/ui-audit.mjs .
bun run format:check
bun scripts/ai/check-no-hardcode.mjs
# inside apps/web:
bun run lint
bun run typecheck
bun test ./src/tests/role-dashboard-api.test.ts ./src/tests/role-dashboard-screen.test.tsx
bun src/tests/app-shell.test.tsx
bun src/tests/notification-rules.test.ts
bun src/tests/preservation-smoke.test.ts
bunx playwright test -c playwright.interactions.config.ts e2e/role-dashboard.interactions.spec.ts --workers=1
bunx playwright test e2e/feat-dash-01-dashboard.production.spec.ts --workers=1
bun run build
git -c safe.directory=* diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (`63349fbf`): CHANGES_REQUIRED, 3 P1, fixed in `ba100ce6` (see D2, D5).
- Round 2 (`216571e5`): CHANGES_REQUIRED, 1 P1, fixed in D4/D5.
- Round 3 (merge review mq3 at `c91ca824`): CHANGES_REQUIRED, 1 P1 (`session.service.ts` shop predicate), fixed.
- Round 4: Slice A1 merged as `#782`.
- Slice A2: merged as `#1021`.
- Slice B: pending independent exact-head review.

## Residual limitations

1. **Deferred dashboard sections (Slice A3, D10):** Shipments are not yet counted by `GET /api/v1/reports/dashboard` (waiting for a shipment list read); money/COD sections remain in `FEAT-DASH-04` and settlement screens.
2. **Missing drill-down screens on `origin/main`:** `SCR-ORD-01` (`/orders` source order list) and `SCR-RET-01` (`/returns` expected-returns queue) do not exist yet, so only the `exceptions` section links to its real screen (`SCR-EXC-01` `/exceptions`). Orders and returns drill-down links will be added when `FEAT-SRC-01` Slice B and `FEAT-RET-01` Slice B land.
3. **Host ACL blocker on `ui-shot.mjs`:** `C:/ShipDeWorker/npm/ui-shot.mjs` writes to hardcoded `C:\Users\gumac\AI\shipde-ops\shots`, which returns `EPERM` for `agy02`; real signed-in Desktop `1440x900` and Mobile `390x844` screenshots were captured and visually inspected via Playwright against the compiled `next start` `/dashboard` route in an isolated scratch output directory.

## UI follow-up — Prioritize delivery exceptions on the role dashboard (2026-12-08)

- Scope. Canonical /dashboard and its interaction and production specs. Preserve dashboard scopes, totals, role visibility and destination links.
- Acceptance. Place overdue and due-soon delivery exceptions and the workbox action first. Give returns and new orders secondary emphasis.
- Evidence. Five Chromium interactions, eight production-route scenarios using a synthetic API at desktop and mobile, and nine focused Bun tests passed in the pool.
- Verification limits. Canonical dashboard only. No Control Tower change or live backend verification.

## UI follow-up — Owner overview redesign (2026-12-08)

- Source. UI wave 08/12 cross-review of the Owner `/dashboard` (too much text, eight equal figures, no clickable figures, static scope text, lookup id on success, no motion). Branch `feat/feat-dash-owner-overview-redesign`.
- D17 — Supersedes the exceptions-first section order of the previous follow-up. One header row (`Tổng quan` | period chips + scope tag | `Cập nhật HH:mm` + refresh icon | `Tạo đơn`), then four KPI tiles in the order Đơn → Ngoại lệ mở → Quá hạn → Hoàn chờ nhận. Exception priority is kept by a red outline on `Quá hạn` when overdue > 0 (amber when only due-soon > 0) and the `Xử lý ngoại lệ` action, shown only while cases are open. All eight figures remain visible, as tile numbers or one-line footnotes.
- D18 — Period chips `Hôm nay | 7 ngày` live in the URL (`?period=7d`, default omitted, other params kept, Back restores). They switch the orders tile between `created_today` and `created_last_7_days` without a new request. `30 ngày` and a branch filter need API support and are follow-ups.
- D19 — Drill-down honesty is kept. `Ngoại lệ mở` and `Quá hạn` link to `/exceptions`, and `Hoàn chờ nhận` links to `/returns/expected`. The orders tile does not link, because `/?view=shipments` is a mock-data prototype and `SCR-ORD-01` does not exist yet. None of the targets accepts URL filters yet, so pre-filtered lists are a follow-up.
- D20 — The lookup id shows on error states only. The quiet day shows one line (`Chưa có việc cần xử lý`) with `Tạo đơn` and `Nhập Excel`, offered only to `order:view_create` holders. The header button is hidden that day, so the page has one primary CTA. Navigation labels: `Tổng quan` (role dashboard) and `Tổng hợp` (Control Tower). A target named like its group shows one breadcrumb.
- Motion. Tokens `--motion-fast|base|slow` (120/200/320 ms) and `--ease-out|in`, with a TS mirror in `components/ui/motion.ts`. Same-size skeleton tiles while loading, a spinning refresh icon, tile entrance 200 ms, a 400 ms count-up on KPI numbers only, and a hover lift. `prefers-reduced-motion` removes all of it.
- Evidence. 5 focused Bun tests, 8 Chromium interactions (incl. URL period, count-up and reduced motion, axe A/AA), and 8 production-route scenarios on `next start` at 1440 and 390 (axe incl. WCAG 2.2 AA, keyboard path, no overflow).
- Follow-ups. `Đang giao` and `COD chờ đối soát` tiles, a 7-day order sparkline, `30 ngày`, a branch filter, the startup checklist and pre-filtered drill-downs all need API or target-screen support.

## Console colour tokens verification

The console now uses one brand scale (`--brand-50` to `--brand-900`), warmer ink neutrals, a `--control-border` token for inputs, AA status text and 3:1 status borders, six colour-blind-safe chart hues and one brand gradient. Existing token names are kept, so no screen loses a variable. Badge tones share one rule. Motion is CSS-only (transform and opacity) and off under `prefers-reduced-motion`: a short active-navigation bar, a two-cycle urgent badge dot (`badge-urgent`), a KPI shimmer on the first load only, a hover lift on linked cards and tiles, and a success check stroke. KPI tiles use the status border token for their warn and risk outline. Colour-class swaps on auth, admin shops, catalog drafts and exception badges stay with their own Work Items. `ui-colors.interactions.spec.ts` checks every token pair for contrast and each motion with and without reduced motion.

## UI follow-up — Overview redesign to the approved mockup (2026-12-10)

- Source. Section 1 of the approved design direction (`shipde-ops/design-direction/preview.html`). The design-foundation screen showed four tiles over an empty page and a lone `Xử lý ngoại lệ` button. Branch `feat/1210-dashboard-redesign`, stacked on the design-foundation PR. Decisions taken by Claude under the owner's delegation of visual decisions (10/12).
- D21 — Orders per day. `GET /api/v1/reports/dashboard` adds `orders.created_by_day`: seven counts, oldest first, ending with `business_date`. Each earlier day runs from its Vietnam 00:00 up to, not including, the next 00:00. The last entry is `created_today`, and the seven add up to `created_last_7_days`. Each day is counted by the same `count` (D5 scope rule, same snapshot, same shop pin), so scope, permission and warehouse rules are identical to A1. There are six more count reads per request and no new permission or index. The web decoder refuses a series that is not seven non-negative integers ending with today and adding up to the week.
- D22 — Companion reads, real data only. The screen reuses three existing reads, each sent only when the live shell permissions hold its permission. A 401 or 403 hides the card or item silently, and any other failure offers `Thử lại`:
  - `GET /api/v1/shipments?limit=5` (`shipment:track_exceptions`) feeds `Vận đơn mới nhất`. The recipient is shown as initials (`N*** T*** H***`), even for a role holding `pii:unmask`.
  - `listPickupRequests` for `business_date`, status `REQUESTED` (`shipment:print_handover`), feeds the pickup to-do item.
  - `getCodDashboard` over its default 30-day window (`reconciliation:run_review_audit`) feeds the COD to-do item.
  - Not shown, because no read backs them on this base: unprinted labels (no read lists shipments without a print), and the exceptions summary of FEAT-EXC-02 A3 (#1479, not merged).
- D23 — `Việc cần làm ngay`. Items are built only from non-zero figures, sorted risk, then warn, then info:
  - Overdue exceptions (risk) open `/exceptions?due_state=OVERDUE`.
  - Due-soon exceptions (warn) open `?due_state=DUE_SOON`.
  - Today's pickups waiting for handover (warn) open `/pickups`.
  - COD lines that are short, over or on several statements (warn) open `/reconciliation/cod-dashboard`.
  - Returns waiting (info) open `/returns/expected`.
  - Each row has a coloured count tile, a title, one muted detail line (truncated, with the full text in a tooltip) and one action. With nothing waiting, the card shows a green `Không có việc gấp`. A new shop's quiet day shows the setup steps there instead. The floating `Xử lý ngoại lệ` button is removed.
- D24 — `Đơn 7 ngày qua`. A bar chart: today in brand orange, the other days in teal. Bars have rounded tops, each names its day and count on hover, and only today is labelled directly. A visually hidden table carries every figure. Days are labelled T2…CN and `dd/MM`. A week with no orders shows one line instead of empty bars.
- D25 — Header and KPI row. The header is the icon, title and one description line, period chips with the scope tag, `Cập nhật` with refresh, and one orange `Tạo đơn` (for `order:view_create`, now on every state). The tiles are `Đơn hôm nay`, `Ngoại lệ quá hạn`, `Sắp đến hạn (< 4 giờ)` and `Hoàn chờ nhận`:
  - Each has a left stripe in its tone and is neutral at zero.
  - Each links to its list. The exception tiles pass `due_state`. The orders tile links to `/orders`, which reads no filter from the address yet.
  - All eight figures stay visible: `Đang mở` and `Mới hôm nay` move to footnotes.
  - Layout: tiles, then to-do (3/5) beside the chart (2/5), then `Vận đơn mới nhất`. On a phone everything stacks, and the shipments table becomes cards.
- Acceptance (AC-DASH-01-12):
  - Given an owner with every read, the page shows the four linked tiles, five to-do items in urgency order, seven bars with today highlighted, and five shipments with masked recipients.
  - Given a role without `shipment:track_exceptions`, `shipment:print_handover` or `reconciliation:run_review_audit`, no exception tile or item, shipment card, pickup item or COD item appears, and no request is sent for them.
  - A refused companion read shows nothing, and a failed one offers a retry.
  - At 1440 no line wraps past two lines, and at 390 the page stacks without horizontal overflow.
- Evidence:
  - API: `dashboard-daily.unit.spec.ts` covers the day partition. `dashboard-daily.supertest.spec.ts` covers exact-midnight boundaries, the warehouse grant and another shop. It went RED with an inclusive day end, which double-counted the order at 00:00. The A1/A2 unit and supertest expectations now carry the series.
  - Web: `role-dashboard-api.test.ts` (series decode), `role-dashboard-screen.test.tsx` and `role-dashboard-overview.test.tsx`.
  - Interactions: `role-dashboard.interactions.spec.ts` (owner overview with axe, refused and failed companion reads) and `ui-colors.interactions.spec.ts`.
  - Production: `feat-dash-01-dashboard.production.spec.ts` on `next build` at 1440 and 390.
  - Screenshots: before and after, owner and warehouse role, in `shipde-ops/dashboard-redesign`.
- Follow-ups. Use the exceptions summary when FEAT-EXC-02 A3 merges. Add an unprinted-labels item once a read lists them, and pre-filter the order list once `/orders` reads filters from the address.

- **Merge with the navy theme and the workbox redesign (2026-12-10).** With Be Vietnam Pro the 7-day chart value label could overflow its column at 320 px: labels now stay inside the column (truncated, full value in the tooltip and the screen-reader table). The sticky 56 px top bar could hide part of a control after keyboard focus scrolled the page: `html` gets `scroll-padding-top` (WCAG 2.4.11). The page-gate spec answers the overview side reads (`/cod-ledger/dashboard`, `/shipments`). Additional allowed paths: `apps/web/e2e/page-gates-merchant-only.interactions.spec.ts`; `apps/web/src/app/globals.css` (scroll padding only).

### Tremor chart trial (draft, needs owner approval)
- Orders-by-day bar chart rebuilt with Tremor Raw on top of the existing Recharts 3; adds about 100KB gzip.
- Kept as a draft until the owner approves the dependency.
