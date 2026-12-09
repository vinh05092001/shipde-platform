# FEAT-ADM-05 — Platform admin manages a shop's lifecycle

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-05 |
| Feature ID | FEAT-ADM-05 |
| Status | READY_FOR_CODEX |
| Delivery order | 415 |
| Branch | feat/feat-adm-05-shop-lifecycle-api-0912 |
| Difficulty | L4 |
| Reuse Decision | IN_REPO — AdminAuthGuard, SessionGuard, AuditLog and the FEAT-ADM-04 write pattern (row lock, expected_version, audit in the same transaction) |
| Assigned author | Claude, wave 4 of the 2026-12-09 platform admin delivery |
| Reviewer | Independent cross-family reviewer |
| Allowed paths | prisma/schema.prisma, prisma/migrations/*feat_adm_05_shop_lifecycle/, apps/api/src/shop-lifecycle/, apps/api/src/app.module.ts, apps/api/src/session/session.guard.ts, apps/api/src/session/session.service.ts, apps/api/src/auth/auth.service.ts, apps/api/src/users/me.service.ts, apps/api/src/shipment-drafts/shipment-drafts.controller.ts, apps/api/src/shipment-create/shipment-create.controller.ts, apps/api/src/shipment-update/shipment-update.controller.ts, apps/api/src/shipment-waybill-link/waybill-link.controller.ts, apps/api/src/shipment-cancel/shipment-cancel.controller.ts, apps/api/src/orders/orders.controller.ts, apps/api/src/source-order-imports/source-order-imports.controller.ts, apps/api/src/quotes/live-quotes.controller.ts, apps/api/src/quotes/quote-comparison.controller.ts, apps/api/src/quotes/routing-decision.controller.ts, apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts, apps/api/src/quote-snapshots/quote-snapshots.controller.ts, apps/api/src/pickup-requests/pickup-requests.controller.ts, apps/api/src/carrier-accounts/carrier-accounts.controller.ts, apps/api/test-manifest/1010-shop-lifecycle.txt, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md (catalog row), docs/product-spec/docs/00-control/TRACEABILITY.md (trace row), apps/web/src/app/admin/shops/, apps/web/src/features/shop-lifecycle/, apps/web/src/components/shell/AppShell.tsx, apps/web/e2e/shop-lifecycle.interactions.spec.ts, this item and its register row |

## Business outcome

A Ship Dễ platform admin can restrict, suspend, close and reopen a shop from `/admin/shops/[id]/lifecycle`. Each change needs a reason code and a note, is checked against the version the admin saw, and leaves an immutable history row. A shop that is not ACTIVE sees a banner in its console. RESTRICTED and SUSPENDED shops cannot start new shipping work, but tracking, carrier webhooks, statements, bank reconciliation, open claims and returns, reads and COD export keep running. A CLOSED shop keeps only its owner, for reads and export.

The web slice uses `feat/feat-adm-05-shop-lifecycle-web-0912`, stacked on the API branch.

## Decisions

Binding: D1 (lifecycle) and D2 (change control) of `shipde-ops/security-1208/admin-capabilities-spec.md`. D3 does not change anything here, because every existing shop starts ACTIVE. Local decisions, safer option chosen:

1. **L1 — Separate column, legacy mirror.** `merchants.lifecycle_state` (PostgreSQL enum `ShopLifecycleState`, default ACTIVE) and `merchants.lifecycle_version` (integer ≥ 0) are the source of truth. `merchants.status` stays as free text, but every lifecycle change writes `lower(state)` into it. Existing readers keep working without edits: admin finance (`lower(status)='active'`), the FEAT-ADM-04 entitlement check on its open branch (`status.toLowerCase() !== 'active'` gives SHOP_INACTIVE), the admin overview `shops_by_status` breakdown, and the login, admin-create and shop-profile responses.
2. **L2 — Status mapping.** See the table below. Text that was not "active" was never treated as active by any reader, so unknown values map to the mildest blocking state. The original text is kept in a migration audit row before the mirror is normalised.
3. **L3 — MFA.** Reads need an active, shopless PLATFORM_ADMIN. A change additionally needs `auth_assurance = MFA` on the admin session (403 `MFA_REQUIRED`). Today a shopless admin cannot enrol a TOTP factor, because `mfa_factors.merchant_id` is NOT NULL and login skips the factor lookup without a shop. Until platform-admin MFA exists (FEAT-ADM-07 or a follow-up), the panel shows the state and history but refuses changes. This is reported to the owner.
4. **L4 — One guard.** `ShopLifecycleGuard` sits after SessionGuard and PermissionsGuard on every new-work route. It uses the state that SessionGuard read with the session, or reads the shop row itself. RESTRICTED and SUSPENDED get 403 `SHOP_RESTRICTED`; CLOSED gets 403 `SHOP_CLOSED`.
5. **L5 — CLOSED in the session path.** SessionGuard reads the shop state and user role with the session row (one join, no extra query). In a CLOSED shop, a non-owner is refused on every request except logout (403 `SHOP_CLOSED`). The owner keeps GET/HEAD, export creation, its own auth routes and its sessions; other writes get 403 `SHOP_CLOSED`. Password, OTP and MFA logins share `createLoginSessionAndResponse`, which refuses non-owners of a CLOSED shop with 403 `SHOP_CLOSED` before any session row is written. Sessions are not revoked on close, so a reopen restores access.
6. **L6 — History.** History rows are platform audit rows (`merchant_id` null, `action` `shop.lifecycle_changed`, `entity_type` `shop_lifecycle`). They hold the old and new state and version, the note and the correlation id, and the reason code is in `reason`. A trigger refuses UPDATE and DELETE. The GET returns the newest 20. The shop only sees the banner (D2).
7. **L7 — Command.** The body is exactly `{state, expected_version, reason, note}`. The note is trimmed and must be 1–500 characters. REOPEN is only valid for a move to ACTIVE. Repeating the current state at the current version changes nothing and writes no history.

## Status mapping (migration 20261209100000_feat_adm_05_shop_lifecycle)

| Legacy `merchants.status` (trimmed, any case) | Lifecycle state |
|---|---|
| `active` | ACTIVE |
| `restricted`, `limited` | RESTRICTED |
| `suspended`, `paused`, `inactive`, `disabled`, `blocked`, `locked`, `frozen`, `on_hold` | SUSPENDED |
| `closed`, `deleted`, `terminated`, `archived`, `cancelled`, `canceled` | CLOSED |
| anything else (for example `pending`) | RESTRICTED |

Rows whose text was not already the lower-case state, such as `Active ` or `paused`, get one audit row with the original text. Their `status` is then rewritten to the lower-case state.

## Guarded endpoints (new work, D1)

Every controller with POST, PUT, PATCH or DELETE was checked (181 write routes in 2026-12-09 main). The guard is on:

| Area | Route |
|---|---|
| Shipment create | `POST /api/v1/shipment-drafts`, `PATCH /api/v1/shipment-drafts/:id`, `POST /api/v1/shipment-drafts/:id/create`, `POST /api/v1/shipment-drafts/:id/waybill-link` |
| Shipment bulk | `POST /api/v1/shipment-drafts/bulk-create`, `POST /api/v1/shipment-drafts/bulk-create-jobs` |
| Shipment update | `POST /api/v1/shipment-drafts/:id/update` |
| Shipment cancel | `POST /api/v1/shipments/:id/cancel` |
| Source orders and imports | `POST /api/v1/orders`, `PATCH /api/v1/orders/:id`, `POST /api/v1/orders/ingestions`, `POST /api/v1/orders/ingestions/files`, `POST /api/v1/imports/source-orders` |
| Quotes | `POST /api/v1/shipping-options/live-quotes`, `POST /api/v1/shipping-options/comparison`, `POST /api/v1/shipping-options/routing-decision`, `POST /api/v1/orders/:id/quote-snapshots` |
| Pickups | `POST /api/v1/pickup-requests` |
| Carrier accounts | `POST /api/v1/carrier-accounts` |

These routes are deliberately not guarded:

- Reads, which are all GET routes.
- Tracking poll and reconciliation (`/admin/shops/:id/tracking-reconciliation`, worker jobs), and carrier webhooks (`POST /api/v1/carrier-webhooks/:accountId`, which has no shop session).
- Statement and bank ingestion and reconciliation: carrier-statements, raw-imports, bank-statements, bank matches, allocations, manual matching, waybill matching, settlement periods and batches, billing.
- Open claims and returns: claims, claim evidence, deadlines, submissions and tracking; return scans, custody, evidence and issues; exception tasks and redelivery; finding cases.
- COD export and exports (`POST /api/v1/exports`), and label printing for existing shipments.
- Settings and administration: users, invitations, roles, branches, warehouses, master-data imports (`/api/v1/imports` for branches and warehouses), bulk-actions on users, branches and warehouses, policies, rate versions and contracts, routing policy, recommendation weights, retention, saved views, drafts, onboarding, notifications, support and sessions.
- Address normalisation preview, serviceability checks, `POST /api/v1/orders/validate` (saves nothing) and `POST /api/v1/shipment-drafts/:id/create/reconcile` (settles a create that is already in flight).
- Discarding a draft, and pickup cancel and handover, which close existing work.

Not part of D1's new-work list. In a CLOSED shop, L5 still blocks all of them except reads, export and the owner's own sessions.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC-ADM-05-01 | Only an active, shopless PLATFORM_ADMIN reads the lifecycle. Shop roles, shop-bound admins, suspended admins and invalid sessions get 401 or 403. A change without MFA gets 403 MFA_REQUIRED. | Unit and PostgreSQL supertest |
| AC-ADM-05-02 | A change locks the shop row, checks expected_version (409 VERSION_CONFLICT), and writes the state, the status mirror and an immutable audit row in one transaction. Two racing writers produce one 200 and one 409. A replay changes nothing. Invalid bodies get 400. | Unit and PostgreSQL supertest |
| AC-ADM-05-03 | RESTRICTED and SUSPENDED shops get 403 SHOP_RESTRICTED with a Vietnamese message on every guarded route, and reads keep working. ACTIVE shops pass. | Guard matrix and route metadata unit tests, supertest on pickup create and /me |
| AC-ADM-05-04 | In a CLOSED shop, non-owners are refused at login and on every request (SHOP_CLOSED). The owner keeps reads, export and its own sessions. | Policy unit tests, supertest on login, /me and pickup create |
| AC-ADM-05-05 | Existing `merchants.status` values map as documented, and readers that compare it to "active" keep their behaviour. | Migration replay on PostgreSQL 16 and the admin finance supertest |
| AC-ADM-05-06 | `/admin/shops` and the lifecycle panel show the state badge. A change needs a state, reason and note; SUSPENDED and CLOSED also need the shop name typed. Conflict, refusal, MFA, failure and unknown outcomes stay distinct. | Playwright interaction tests |
| AC-ADM-05-07 | The shop console shows a banner for RESTRICTED, SUSPENDED or CLOSED, read from /me. | Playwright interaction test |

## UI states

`/admin/shops/[id]/lifecycle` has these states: loading, loaded (state badge, version and history), the change dialog (state select, reason select, note with counter, typed shop-name confirmation for SUSPENDED and CLOSED, case and Unicode form ignored), saving, success, version conflict (reload), MFA required, forbidden, not found, unavailable, and unknown outcome (reload). On `/admin/shops`, each row shows a state badge and a "Trạng thái" link. In the shop console, AppShell shows a non-dismissable banner for RESTRICTED, SUSPENDED or CLOSED.

## WHERE

- apps/api/src/shop-lifecycle/shop-lifecycle.policy.ts (new-work and CLOSED rules)
- apps/api/src/shop-lifecycle/shop-lifecycle.guard.ts
- apps/api/src/shop-lifecycle/shop-lifecycle.service.ts, shop-lifecycle.module.ts
- apps/api/src/session/session.guard.ts (CLOSED), apps/api/src/auth/auth.service.ts (login refusal)
- `apps/api/src/shop-lifecycle/shop-lifecycle.supertest.spec.ts:203` (CLOSED-shop owner and staff coverage)
- apps/web/src/app/admin/shops/[id]/lifecycle/page.tsx, apps/web/src/components/shell/AppShell.tsx

## Verification

- `bun test ./src/shop-lifecycle/shop-lifecycle.unit.spec.ts` (apps/api)
- `bun test --timeout 60000 ./src/shop-lifecycle/shop-lifecycle.supertest.spec.ts` against migrated PostgreSQL
- `bun run contract:check`, `bun run typecheck` in apps/api and apps/web
- `bun run test:interactions shop-lifecycle.interactions` (apps/web)

## Verify & RED

- From `apps/api`, run `bun test --timeout 60000 ./src/shop-lifecycle/shop-lifecycle.supertest.spec.ts` against a migrated test database.
- Hosted API test run 48210602275 returned `429` on the CLOSED-shop login assertion because the test app did not resolve the synthetic client IP. The fixture now uses a trusted local test proxy so the login assertion reaches the lifecycle policy and still requires `403 SHOP_CLOSED`.

## Release and rollback

Migrate first. The migration only adds columns and normalises `status`; it removes nothing. Deploy the API next: SessionGuard and the new-work guard read the new column. Deploy the web last. To roll back the API, take the shop states back to ACTIVE first, through the endpoint, so the old code (which ignores the column) does not leave a shop blocked only in the UI. History rows stay.

## API delivery verification

Base origin/main 43e5cff5f. `prisma validate` and `prisma generate` passed. On a disposable PostgreSQL 16 cluster, `prisma migrate deploy` applied every migration. A schema diff showed no drift for `merchants` or `ShopLifecycleState`.

The migration was replayed onto a database seeded with `active`, `Active `, `suspended`, `paused`, `closed`, `restricted`, `pending` and `weird`. It produced ACTIVE, ACTIVE, SUSPENDED, SUSPENDED, CLOSED, RESTRICTED, RESTRICTED and RESTRICTED. It also wrote four audit rows carrying the original text, for `Active `, `paused`, `pending` and `weird`.

Unit spec: 8 of 8 passed (guard matrix, route metadata for all 19 guarded handlers, CLOSED policy, command parser, service transaction order, conflict, replay and audit failure). PostgreSQL supertest: 3 of 3 passed (authorization and MFA, version conflict, racing writers, immutable history, SHOP_RESTRICTED, SHOP_CLOSED at login and per request).

Regression runs:

- Unit: admin shops, sessions, me, orders, pickups, quotes, quote snapshots, shipment create, update, cancel and drafts, source-order imports, and the live-quote HTTP harness.
- PostgreSQL: admin finance preview, pickup requests, the login, auth, admin shops, session and me supertests.

API and spec typechecks and the contract drift check passed.

## Web delivery verification

Branch feat/feat-adm-05-shop-lifecycle-web-0912, stacked on the API branch.

- `/admin/shops/[id]/lifecycle` shows the "Trạng thái hoạt động" panel: the current badge and version, a change form and the history.
  - The change form has a state select, a reason select (REOPEN only offered for ACTIVE), a note with a 500-character counter, and the typed shop name for SUSPENDED and CLOSED.
  - A change counts as done only when the answer has the requested state at the next version.
  - Refusals stay distinct. MFA_REQUIRED and 400 keep the shown state. 409 and unknown outcomes clear it and ask for a reload. 403 and 404 lock the panel. 401 signs out.
- `/admin/shops` rows show the lifecycle badge (falling back to the status mirror) and a "Trạng thái" link next to "Xem nhật ký". The existing labels, including "Tạm khóa", are unchanged.
- AppShell reads `merchant.lifecycle_state` from /me and shows a non-dismissable banner for RESTRICTED, SUSPENDED and CLOSED. A 403 SHOP_CLOSED from /me also shows the closed banner.

Checks:

- `bun x playwright test -c playwright.interactions.config.ts shop-lifecycle.interactions`: 7 of 7 passed in Chromium.
  - The admin journey includes an Axe WCAG A/AA scan with no violations.
  - MFA, conflict, reload and unknown outcome.
  - Forbidden lock.
  - The three console banners, no banner for ACTIVE, and the SHOP_CLOSED refusal.
- apps/web `bun run typecheck` and oxlint (no findings in the changed files), biome lint and format.
- The `admin-shops`, `app-shell` and `navigation-routes` unit tests pass.

