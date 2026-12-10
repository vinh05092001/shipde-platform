# FEAT-DASH-02 — Managers compare carriers by delivery outcome, exceptions, returns and cost

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-02` |
| Feature ID | `FEAT-DASH-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 124, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the in-snapshot actor read of `FEAT-TRK-04` and the foundation `shipments` and `exception_cases` tables. Does not depend on `FEAT-DASH-01` (not merged). |
| Assigned author | `GEMINI` (Slice B, AGY CLI lane `agy02`, 2026-12-05); `CLAUDE` (Plan + Slice A1, 2026-12-03) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked figure exposes another shop's or another warehouse's volume and fees; a wrong rate, a stale window response, or a silently rounded VND fee misleads carrier choice. Read-only: no write, no carrier call. |
| Allowed paths | Slice B: `apps/web/src/app/reports/page.tsx`, `apps/web/src/features/carrier-performance/**`, `apps/web/src/tests/carrier-performance-*.test.{ts,tsx}`, `apps/web/e2e/carrier-performance-harness.ts`, `apps/web/e2e/carrier-performance.interactions.spec.ts`, this Work Item (`docs/product-spec/work-items/FEAT-DASH-02.md`), its register row (`docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`) and its one TRACEABILITY row (`docs/product-spec/docs/00-control/TRACEABILITY.md`). (Merged Slice A1 touched `apps/api/src/carrier-performance/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/910-carrier-performance.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`.) |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-02-b-carrier-performance-ui` |
| Implementation checkout | `.worktrees/dash02b` from clean `origin/main` `a1a66458c13b2ad145071280e95466f6e6040be8`. |
| Pull Request | Pending. Proposed title `[FEAT-DASH-02] Slice B: SCR-REPORT-01 carrier performance comparison screen at /reports`. |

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
10. **D10 — Slice B route and shell reuse.** `SCR-REPORT-01` lives at `apps/web/src/app/reports/page.tsx` (`/reports`), inheriting `RootLayout` (`AuthProvider` + `AppShell`). No speculative edits to `navigation.ts`, no new API route, no SLA/drill-down/export, no mutations.
11. **D11 — Strict closed-shape decode & window verification.** The web client decodes `CarrierPerformanceResponse` fail-closed: closed keys on envelope, `meta` (`correlation_id`, strict RFC 3339 `evaluated_at`), `data` (`from`, `to`, `time_zone === 'Asia/Ho_Chi_Minh'`, `scope` in `SHOP | GRANTED`, unique carriers in canonical `GHN, GHTK, VIETTEL_POST, JT` order), row outcome sums (`=== shipments`), `settled`, exact half-up `bps` (`null` iff denominator is `0`), integer VND invariants (`average_charged_fee === null` iff `charged_shipments === 0`, `fee_variance_total === charged_fee_total - quoted_fee_of_charged` checked with `BigInt`). Whenever an explicit `from` or `to` was requested, the decoded `data.from`/`data.to` must match it; otherwise the response is rejected as off-contract (`unavailable`).
12. **D12 — Date window inputs & validation.** Users can submit the default 30-day Vietnam window (omitting `from`/`to`), an explicit `from`/`to` pair, or one bound (`from` or `to`). Client validation enforces strict `YYYY-MM-DD` calendar dates (no Feb 30 rollover, built with `setUTCFullYear`), floor `1970-01-01`, `from <= to`, and `<= 92` inclusive days before issuing a request. Server `400 VALIDATION_ERROR` responses are mapped strictly from canonical `error.fields` (`field` + `code`, e.g. `IN_FUTURE`, `AFTER_TO`, `RANGE_TOO_LONG`, `OUT_OF_RANGE`, `INVALID_DATE`, `UNKNOWN_PARAMETER`) to fixed Vietnamese messages; untrusted server `message` text is never rendered.
13. **D13 — Old-response and stale-window safety.** Every request holds its own `AbortController` and monotonic sequence ID; starting a new window read or reload aborts any previous in-flight request, clears the active table into `loading`, and ignores any late response whose sequence ID or stored session token is no longer current. Editing date inputs while a loaded report is on screen shows an explicit `role="status"` stale-window banner naming the currently displayed window vs the unapplied draft inputs until submitted.
14. **D14 — Integer VND and basis-point presentation.** All VND values (`quoted_fee_of_charged`, `charged_fee_total`, `average_charged_fee`, `fee_variance_total`) use exact integer string grouping (`1.250.000 ₫`, `+15.000 ₫`, `-10.000 ₫`) with `tabular-nums`, zero floating-point arithmetic, and explicit text/semantic labels for variance direction (never color alone). Basis points (`0..10000`) format via integer arithmetic (`85,25%`); `null` rates and `null` average fee render as `—` (never `0%` or `0 ₫`).
15. **D15 — Session and access failure discipline.** `CarrierPerformancePanel` mounts with `key={token}` so switching accounts drops prior tenant figures immediately. A `401` triggers `logout()` on the status line only when the request's token still equals `storedSessionToken()`; if another tab already replaced `shipde_token`, the newer session is preserved and the panel shows an expired-session notice asking to reload. `403` renders the dedicated `ForbiddenPanel` with `correlation_id`; `503` and `500`/network/off-contract render fixed Vietnamese error states with retry and `correlation_id`.

## Author boundary and scope

- **Slice A1 (merged):** `GET /api/v1/reports/carrier-performance`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.
- **Slice B (this branch):** `SCR-REPORT-01` at `/reports` consuming `GET /api/v1/reports/carrier-performance`; date window filter, carrier comparison table (counts, outcomes, rates, integer VND quoted vs charged and variance), scope/metadata display, full UI state coverage (data, loading, empty, 401/403, validation, error, old-response/stale-window), unit tests and Playwright interaction tests.
- **Out of scope:** New API routes or contract changes, SLA/on-time measures (Slice A2), drill-down (`FEAT-REP-01`), export, per-warehouse breakdown, speculative navigation changes, any write/mutation, or protected path changes.

## 5-line design plan (Slice B, before JSX)

1. **Primary task:** Operations managers and owners pick a Vietnam calendar date window (default 30 days, max 92 days, floor `1970-01-01`) at `/reports` (`SCR-REPORT-01`) to compare carriers on shipment counts, outcomes, delivery-success/return/exception rates, and quoted vs charged integer VND fees.
2. **Layout & controls:** Single-column operational page inside `AppShell` (`max-w-7xl`): concise header, horizontal date-window filter bar (`Từ ngày`, `Đến ngày`, `Xem báo cáo`, `Mặc định 30 ngày`, `Tải lại`), scope/time-zone/evaluation strip, and a sticky-header desktop comparison table with stacked mobile cards (`< md`) so no figure is dropped or overflows.
3. **Tokens & primitives:** Reuse `globals.css` tokens (`--primary`, `--text-*`, `--bg-*`, `--border-*`, `--status-*`), `.modern-card`, `.modern-input`, `.modern-table`, `.btn-primary`, `.btn-secondary`, `.badge-*`, `tabular-nums`, `font-mono`, and shared `StatePanels` (`SignInPanel`, `ForbiddenPanel`, `LoadingPanel`, `CorrelationId`); zero arbitrary Tailwind values, zero hex literals, zero floating-point VND math.
4. **Numeric & domain clarity:** Outcomes stay distinct (`Đang xử lý`, `Đã giao`, `Hoàn`, `Đã hủy`, `Thất lạc/Hư hỏng`, `Đã kết thúc`); integer basis-point rates render `—` when `null` (never `0%`); cost columns keep quoted, charged, average, and signed variance (`+`/`-` + Vietnamese label) separate for charged shipments only.
5. **UI states:** Dedicated coverage for `loading` (skeleton), `data`, `empty`, `stale-window` (unsaved input notice + aborted/ignored old responses + echoed window check), `validation` (client + server `400`), `forbidden` (`403`), `401` (stored-session sign-out vs newer-tab preservation), and `error` (`503`/`500`/network/off-contract with retry & `correlation_id`).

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
- `apps/web/src/app/reports/page.tsx:5` — SCR-REPORT-01 `/reports` route entry.
- `apps/web/src/features/carrier-performance/CarrierPerformancePage.tsx:10` — session wrapper, `key={token}` remount, stored-session 401 guard.
- `apps/web/src/features/carrier-performance/api.ts:116` — Vietnam calendar window validation (`1970-01-01` floor, `<= 92` days, no `Date.UTC`), strict closed-shape decoder (`decodeCarrierPerformance:241`), and `GET /api/v1/reports/carrier-performance` client (`fetchCarrierPerformance:326`).
- `apps/web/src/features/carrier-performance/useCarrierPerformance.ts:46` — AbortController, request sequencing, stale-window detection, and 401 stored-session guard.
- `apps/web/src/features/carrier-performance/CarrierPerformancePanel.tsx:148` — filter bar, stale-window banner, scope/metadata strip, and full UI state coverage.
- `apps/web/src/features/carrier-performance/CarrierPerformanceTable.tsx:61` — desktop sticky-header comparison table and responsive mobile cards with integer VND & basis-point formatting.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-02-01 | A1. The owner reads carrier performance for the default window. | 200; one row per carrier with shipments, outcome counts, settled, success/return/exception basis points and cost (charged total, average, quoted of charged, variance); drafts and older shipments excluded; no-store, no ETag, meta with correlation and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-02-02 | A1. Default, explicit, invalid, repeated, unknown, reversed, too long and future windows. | Default 30 Vietnam days ending today; explicit window counts only its days; every invalid input is 400 VALIDATION_ERROR naming the field, never the value. | unit + integration |
| AC-DASH-02-03 | A1. A warehouse-scoped user and another shop's owner. | The scoped user counts only shipments of its granted warehouse (stored by id or code), scope GRANTED; another shop's shipments never appear. | unit + integration |
| AC-DASH-02-04 | A1. A negative fee, an unsafe total, an unknown status or carrier. | Non-retryable 500; no figure returned. | unit |
| AC-DASH-02-05 | A1. No session, a role without the permission (also with bad parameters), a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |
| AC-DASH-02-06 | B. Opening `/reports` loads the default Vietnam 30-day window and renders one row per carrier with counts, outcomes, settled, integer basis-point rates (`—` when null, never `0%`), and integer VND quoted vs charged, average, and signed variance, plus scope (`SHOP`/`GRANTED`), `evaluated_at`, and `correlation_id`. | Strict closed-shape decode; canonical carrier order; desktop table and mobile cards show all metrics with `tabular-nums`; zero WCAG 2.1 A/AA violations. | unit + Playwright interaction |
| AC-DASH-02-07 | B. Changing the date window (`from`/`to`), resetting to default 30 days, client validation (`< 1970-01-01`, `from > to`, `> 92` days, invalid calendar date), and server `400 VALIDATION_ERROR` (e.g. `IN_FUTURE`). | Valid window submits `GET /api/v1/reports/carrier-performance?from=...&to=...` and updates table; invalid inputs show accessible field/summary errors in fixed Vietnamese without exposing server text. | unit + Playwright interaction |
| AC-DASH-02-08 | B. Old-response and stale-window safety: editing dates before submit, submitting a second window while the first is in flight, or receiving a mismatched window echo. | Unsubmitted input changes show a stale-window status notice naming the currently shown window; submitting a new window aborts the previous read, ignores late answers, and rejects mismatched window echoes as off-contract. | unit + Playwright interaction |
| AC-DASH-02-09 | B. Empty state (`carriers: []`), loading skeleton, `503`/network/`500`/off-contract error with retry. | Empty state clearly explains no counted non-draft shipments exist in the window/scope; errors show fixed Vietnamese text + `correlation_id` and retry cleanly. | unit + Playwright interaction |
| AC-DASH-02-10 | B. Signed-out visit, `403 FORBIDDEN`, and `401` (stored session vs session replaced by another tab). | Signed-out shows `SignInPanel`; `403` renders dedicated `ForbiddenPanel` with `correlation_id`; `401` signs out only if the request answered the currently stored token and preserves a newer tab's sign-in. | unit + Playwright interaction |

## UI states

`SCR-REPORT-01` at `/reports` (Slice B) implements:

- **Signed out / unauthenticated:** `SignInPanel` (no API request sent).
- **Loading:** `LoadingPanel` skeleton during initial load, window change, or reload.
- **Data:** Carrier comparison table (desktop sticky-header table + mobile stacked cards) with volume, outcomes, settled, rates (`—` when null), integer VND quoted/charged/average/variance, scope badge (`Toàn shop` / `Kho & chi nhánh được cấp quyền`), window summary, `evaluated_at`, and `correlation_id`.
- **Stale window (draft edit):** `role="status"` notice when date inputs differ from the loaded report window.
- **Empty:** Dedicated empty panel when `carriers` is empty for the active window and scope, with quick reset to default 30 days when viewing a custom range.
- **Validation error:** Client-side pre-flight checks and server `400 VALIDATION_ERROR` field-code mapping (fixed Vietnamese, never raw server text) with `aria-invalid` and `aria-describedby`.
- **Forbidden (403):** Dedicated `ForbiddenPanel` with `correlation_id`, home link, and re-check permission retry.
- **Session expired (401):** Stored-session logout into `SignInPanel`; if replaced by a newer session in another tab, preserves the newer token and shows an expired-tab notice asking to reload.
- **Error (503 / 500 / network / off-contract):** Dedicated error alert with fixed Vietnamese guidance (stating nothing changed), `correlation_id`, and retry button.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Per-carrier read (merged in `#824`) | Outcomes, rates, exceptions, cost, contract, AC-01…05. |
| A2 — SLA (later) | On-time delivery against the promised time once shipments store it; per-warehouse breakdown. |
| B — Screen (this branch `feat/feat-dash-02-b-carrier-performance-ui`) | SCR-REPORT-01 at `/reports`: date window, carrier comparison table, integer VND & basis-point rates, full state coverage, unit & Playwright interaction tests (D10–D15, AC-06…10). |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [x] T04 — Merged Slice A1 (`603f5ea6a`).
- [x] T05 — Record Slice B decisions (D10–D15), narrow allowed paths, 5-line design plan, and AC-06…10.
- [x] T06 — Implement Slice B client, window validation, state hook, and SCR-REPORT-01 `/reports` screen.
- [x] T07 — Add unit tests and Playwright interaction tests; observe causal RED/GREEN.
- [x] T08 — Run lint, typecheck, format, style/money guard, tests, UI audit, and desktop/mobile visual verification.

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
| AC-DASH-02-06…10 (B, unit + causal RED) | `apps/web/src/tests/carrier-performance-api.test.ts`, `apps/web/src/tests/carrier-performance-screen.test.tsx` | Causal RED by mutation: disabling the requested-window echo check in `decodeCarrierPerformance` caused `AC-DASH-02-08 & AC-DASH-02-09` to fail (accepted `2026-10-01..2026-10-30` when `2026-11-01..2026-11-30` was asked). GREEN restored: 9 of 9 pass; full `apps/web` `run-unit-tests.mjs` 128 files pass. |
| AC-DASH-02-06…10 (B, Playwright interactions + Chrome visual) | `apps/web/e2e/carrier-performance.interactions.spec.ts`, `apps/web/e2e/carrier-performance-harness.ts` | All interaction stubs (`200` data, `200` empty, `400`, `401`, `403`, `503`) verified with 0 errors against `docs/product-spec/contracts/openapi.yaml` via `contractErrors('getCarrierPerformance', ...)`. Real headless Chrome (`1280x800` desktop & `390x844` mobile) against production `next build` + `next start` `/reports` passed all 5 suites: default data, `GRANTED`/`SHOP` scope, `null` rates as `—`, integer VND & variance semantics, stale-window banner, slow old-response superseding, mismatched-window rejection, client & server 400 validation, empty, 503 retry, 403 forbidden, 401 stored-session logout & newer-tab preservation, signed-out zero-request, keyboard tab order, 0px horizontal overflow, and 0 `axe-core` WCAG 2.1 A/AA violations. Local `playwright test -c playwright.interactions.config.ts` blocker: `agy02` lacks `ListDirectory` ACL on `C:\Users\gumac` (`esbuild` exits with `Cannot read directory "../../../../..": Access is denied`) and Playwright's bundled `chromium-1255` is absent under `agy02`'s profile (`ms-playwright`); CI Linux executes the `esbuild` spec natively. |

## UI Audit & Visual Evidence (Slice B)

| # | Dimension | Score | Key Finding |
|---|---|---|---|
| 1 | Accessibility | 4/4 | 0 `axe-core` WCAG 2.1 A/AA violations on desktop (`1280x800`) and mobile (`390x844`). Fixed `scrollable-region-focusable` caught during real Chrome audit by adding `role="region"`, `aria-label`, `tabIndex={0}`, and focus-visible ring to the table scroll container; `aria-invalid`/`aria-describedby` always reference a mounted alert ID; variance pairs color with explicit Vietnamese text. |
| 2 | Performance | 4/4 | Zero unnecessary dependencies, zero layout-thrashing animations, lean client bundle compiled cleanly in `next build` (1.2s Turbopack). |
| 3 | Responsive Design | 4/4 | `0px` horizontal overflow on both `1280x800` desktop (all 8 columns visible unclipped alongside the 256px sidebar after compacting cell padding to `px-2.5` and stacking outcomes single-column) and `390x844` mobile (structured hairline list with full metric parity, `>= 40px` touch targets). |
| 4 | Theming | 4/4 | 100% `globals.css` tokens (`--primary`, `--text-*`, `--bg-*`, `--border-*`, `--status-*`), 0 findings in `scanStyleMoney` (no arbitrary Tailwind utilities, no hex literals, no fractional VND arithmetic). |
| 5 | Implementation Integrity | 4/4 | Reuses `AppShell`, `AuthContext`, `storedSessionToken`, `StatePanels`, `parseDateTime`/`formatDateTime`, and `formatVnd`/`formatAmount`; zero nested cards, zero decorative filler, strict fail-closed contract decoding. |
| **Total** | | **20/20** | **Excellent** |

Visual inspection rounds (real headless Chrome against compiled `next build` `/reports`):
- Round 1 caught awkward 2-line Vietnamese wrapping in desktop `Kết quả giao nhận` and `Chênh lệch cước` badges, plus `scrollable-region-focusable` from `axe-core` and ~50px right-edge table clip at `1280x800` with sidebar open.
- Round 2 confirmed all 8 desktop columns unclipped at `1280x800`, crisp single-line outcomes/badges/VND, clean `390x844` mobile parity, and 0 `axe-core` violations across data, stale-window + validation, empty, 403 forbidden, and 503 error states.

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-02 --file docs/product-spec/work-items/FEAT-DASH-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run contract:check
bun run format:check
bun --cwd apps/web run lint
bun --cwd apps/web run typecheck
bun --cwd apps/web test ./src/tests/carrier-performance-api.test.ts ./src/tests/carrier-performance-screen.test.tsx
bun --cwd apps/web run test
bun --cwd apps/web run build
bun scripts/ai/check-no-hardcode.mjs
git -c safe.directory=* diff --check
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

## URL date window verification

The `/reports` date window now lives in the page address. An accepted window adds `?from=…&to=…` as a history entry, Back and Forward restore the inputs and send the matching report request, and reload or a shared link opens that window with one request. A missing, impossible, reversed or over-92-day window in the address falls back to the default 30 days. Unrelated query parameters are kept. "Xóa bộ lọc" appears while a window is set and returns to the default. Rejected drafts stay local and never enter the address. Chromium reproduced the lost window on the base (Apply left the address unchanged and a filtered link opened the default window) and passed all 11 carrier-performance interactions after the fix. Unit tests for the URL reader and writer, the screen tests and the web typecheck passed.

Follow-up regression: when an explicit date window or reset fails transiently, keeping its history update pending allows “Thử lại” to record the window only after the retry succeeds. The Chromium regression reproduced a stale URL after 503 and a successful retry at the prior head, then verifies the accepted URL and the matching request on a real browser reload.

- The report uses the shared icon header, white sections, date-filter frame and status pills; the carrier count has a neutral zero state.
- Preserve submitted windows, signed values, authorization, and mobile metric parity; keep correlation and permission references in technical disclosures.
- Extend browser and render assertions for the carrier count and for opening the retained forbidden-state references.
