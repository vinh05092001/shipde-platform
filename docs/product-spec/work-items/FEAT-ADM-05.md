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
| Allowed paths | prisma/schema.prisma, prisma/migrations/*feat_adm_05_shop_lifecycle/, apps/api/src/shop-lifecycle/, apps/api/src/app.module.ts, apps/api/src/session/session.guard.ts, apps/api/src/session/session.service.ts, apps/api/src/auth/auth.service.ts, apps/api/src/auth/login-reset-race.unit.spec.ts, apps/api/src/auth/totp.util.spec.ts, apps/api/src/users/me.service.ts, apps/api/src/shipment-drafts/shipment-drafts.controller.ts, apps/api/src/shipment-create/shipment-create.controller.ts, apps/api/src/shipment-update/shipment-update.controller.ts, apps/api/src/shipment-waybill-link/waybill-link.controller.ts, apps/api/src/shipment-cancel/shipment-cancel.controller.ts, apps/api/src/orders/orders.controller.ts, apps/api/src/source-order-imports/source-order-imports.controller.ts, apps/api/src/quotes/live-quotes.controller.ts, apps/api/src/quotes/quote-comparison.controller.ts, apps/api/src/quotes/routing-decision.controller.ts, apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts, apps/api/src/quote-snapshots/quote-snapshots.controller.ts, apps/api/src/pickup-requests/pickup-requests.controller.ts, apps/api/src/carrier-accounts/carrier-accounts.controller.ts, apps/api/test-manifest/1010-shop-lifecycle.txt, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md (catalog row), docs/product-spec/docs/00-control/TRACEABILITY.md (trace row), apps/web/src/app/admin/shops/, apps/web/src/features/shop-lifecycle/, apps/web/src/components/shell/AppShell.tsx, apps/web/e2e/shop-lifecycle.interactions.spec.ts, apps/web/src/features/shop-security/StepUp.tsx, apps/web/src/features/shop-security/ShopSecurityPanel.tsx (shared step-up sign-in, L13), this item and its register row |

## Business outcome

A Ship Dễ platform admin can restrict, suspend, close and reopen a shop from `/admin/shops/[id]/lifecycle`. Each change needs a reason code and a note, is checked against the version the admin saw, and leaves an immutable history row. A shop that is not ACTIVE sees a banner in its console. RESTRICTED and SUSPENDED shops cannot start new shipping work, but tracking, carrier webhooks, statements, bank reconciliation, open claims and returns, reads and COD export keep running. A CLOSED shop keeps only its owner, for reads and export.

The web slice uses `feat/feat-adm-05-shop-lifecycle-web-0912`, stacked on the API branch.

## Source requirements

FEAT-ADM-05 follows D1 and D2 of `shipde-ops/security-1208/admin-capabilities-spec.md`. FEAT-AUTH-06 scopes device listing and revocation to the authenticated user and shop. FEAT-AUTH-05 supplies the platform MFA session requirement. The review repair starts at `5962a2b3a55dad6b4aa27288720ba49445b9b3bd` on the API branch.

## Decisions

Binding: D1 (lifecycle) and D2 (change control) of `shipde-ops/security-1208/admin-capabilities-spec.md`. D3 does not change anything here, because every existing shop starts ACTIVE. Local decisions, safer option chosen:

1. **L1 — Separate column, legacy mirror.** `merchants.lifecycle_state` (PostgreSQL enum `ShopLifecycleState`, default ACTIVE) and `merchants.lifecycle_version` (integer ≥ 0) are the source of truth. `merchants.status` stays as free text, but every lifecycle change writes `lower(state)` into it. Existing readers keep working without edits: admin finance (`lower(status)='active'`), the FEAT-ADM-04 entitlement check on its open branch (`status.toLowerCase() !== 'active'` gives SHOP_INACTIVE), the admin overview `shops_by_status` breakdown, and the login, admin-create and shop-profile responses.
2. **L2 — Status mapping.** See the table below. Text that was not "active" was never treated as active by any reader, so unknown values map to the mildest blocking state. The original text is kept in a migration audit row before the mirror is normalised.
3. **L3 — MFA.** Reads and changes require an active, shopless PLATFORM_ADMIN with `auth_assurance = MFA` and a recorded MFA verification time (403 `MFA_REQUIRED`). FEAT-AUTH-05 requires platform admins to enroll a factor before issuing an MFA session. Changes also need fresh MFA (L13).
4. **L4 — One guard.** `ShopLifecycleGuard` sits after SessionGuard and PermissionsGuard on every new-work route. It uses the state that SessionGuard read with the session, or reads the shop row itself. RESTRICTED and SUSPENDED get 403 `SHOP_RESTRICTED`; CLOSED gets 403 `SHOP_CLOSED`.
5. **L5 — CLOSED in the session path.** SessionGuard reads the shop state and user role with the session row (one join, no extra query). In a CLOSED shop, a non-owner is refused on every request except logout (403 `SHOP_CLOSED`). The owner keeps GET/HEAD, export creation, its own auth routes and its sessions; other writes get 403 `SHOP_CLOSED`. Password, OTP and MFA logins share `createLoginSessionAndResponse`, which refuses non-owners of a CLOSED shop with 403 `SHOP_CLOSED` before any session row is written. Sessions are not revoked on close, so a reopen restores access.
6. **L6 — History.** History rows are platform audit rows (`merchant_id` null, `action` `shop.lifecycle_changed`, `entity_type` `shop_lifecycle`). They hold the old and new state and version, the note and the correlation id, and the reason code is in `reason`. A trigger refuses UPDATE and DELETE. The GET returns the newest 20. The shop only sees the banner (D2).
7. **L7 — Command.** The body is exactly `{state, expected_version, reason, note}`. The note is trimmed and must be 1–500 characters. REOPEN is only valid for a move to ACTIVE. Repeating the current state at the current version changes nothing and writes no history.
8. **L8 — Staff sign-out after closure.** The policy allows POST to the plain logout paths, GET on the session collection and DELETE on the authenticated session ID. A CLOSED-shop staff member sees only the current device. Other device IDs, bulk revocation, heartbeat and shop data stay blocked.
9. **L9 — Login during closure.** Each shop session issuer locks the merchant FOR SHARE before locking the user. The lock covers the lifecycle decision, device insert and commit. A waiting staff login sees a committed closure and receives SHOP_CLOSED. Password login still rechecks the verified hash under the user lock.
10. **L10 — History identity.** New audit rows use PostgreSQL's canonical shop UUID. The lookup also accepts mixed-case keys in existing immutable history.
11. **L11 — Read assurance.** The service checks MFA assurance and verification time before reading lifecycle data. Writes repeat the same check under the operator lock.
12. **L12 — Migration history fields.** The history schema accepts null for previous state, reason, note and actor. Non-null state and reason use the existing enums.
13. **L13 — Fresh MFA for changes.** Recorded on 2026-12-10 under the Operator's standing authorization (owner said: tự quyết). A lifecycle change (restrict, suspend, reactivate, close or reopen) needs MFA verified in the last 30 minutes, the shop security rule of FEAT-ADM-07 D1/D8 (`isMfaAssuranceFresh`, 403 `MFA_FRESH_AUTH_REQUIRED`). Reads keep L3 unchanged. A session without MFA still gets 403 `MFA_REQUIRED` first. The check order follows shop security: the fresh check is part of the first operator check in the transaction, before the body is parsed, the shop row is locked or anything is written, and it is repeated under the operator lock (L11). The lifecycle route has no idempotency store, so no replay record exists to protect. The admin panel shows the shop security step-up (the same "Đăng nhập lại với xác thực hai yếu tố" sign-in link, shared from `features/shop-security/StepUp.tsx`) for both codes, says nothing was saved, clears the shown state and sends no further request.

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
| AC-ADM-05-01 | Only an active, shopless PLATFORM_ADMIN with an MFA session can read or change the lifecycle. Shop roles, shop-bound admins, suspended admins and invalid sessions get 401 or 403. A read or change without MFA gets 403 MFA_REQUIRED. | Unit and PostgreSQL supertest |
| AC-ADM-05-02 | A change locks the shop row, checks expected_version (409 VERSION_CONFLICT), and writes the state, the status mirror and an immutable audit row in one transaction. Two racing writers produce one 200 and one 409. A replay changes nothing. Invalid bodies get 400. | Unit and PostgreSQL supertest |
| AC-ADM-05-03 | RESTRICTED and SUSPENDED shops get 403 SHOP_RESTRICTED with a Vietnamese message on every guarded route, and reads keep working. ACTIVE shops pass. | Guard matrix and route metadata unit tests, supertest on pickup create and /me |
| AC-ADM-05-04 | In a CLOSED shop, non-owners are refused at login and on shop routes (SHOP_CLOSED). They retain self sign-out under AC-ADM-05-08. The owner keeps reads, export and its own sessions. | Policy unit tests, supertest on login, /me and pickup create |
| AC-ADM-05-05 | Existing `merchants.status` values map as documented, and readers that compare it to "active" keep their behaviour. | Migration replay on PostgreSQL 16 and the admin finance supertest |
| AC-ADM-05-06 | `/admin/shops` and the lifecycle panel show the state badge. A change needs a state, reason and note; SUSPENDED and CLOSED also need the shop code typed. Conflict, refusal, MFA, failure and unknown outcomes stay distinct. | Playwright interaction tests |
| AC-ADM-05-07 | The shop console shows a banner for RESTRICTED, SUSPENDED or CLOSED, read from /me. | Playwright interaction test |
| AC-ADM-05-08 | CLOSED staff can discover and revoke the current session. Another device on the same account stays hidden and active. The revoked token receives 401. | Policy matrix and two-device session supertest |
| AC-ADM-05-09 | Password and OTP logins overlapping closure wait for the merchant lock. After closure commits they return 403 SHOP_CLOSED and leave zero sessions. | PostgreSQL lock observation and HTTP assertions for both login methods |
| AC-ADM-05-10 | An uppercase PUT returns its history immediately. GET through either UUID casing returns the same history, including previously stored uppercase keys. | Audit key unit assertion and PostgreSQL PUT/GET supertest |
| AC-ADM-05-11 | A change with MFA verified more than 30 minutes ago gets 403 MFA_FRESH_AUTH_REQUIRED and changes nothing: state, version, status mirror and history stay the same, even for an invalid body. MFA that goes stale while waiting for the shop lock is refused under the lock. A read with the same session gets 200. A session without MFA still gets MFA_REQUIRED. MFA verified 29 minutes ago is accepted. The panel shows the shop security step-up sign-in and treats the change as not applied. | Unit, PostgreSQL supertest and Playwright interaction tests |

## UI states

`/admin/shops/[id]/lifecycle` has these states: loading, loaded (state badge, version and history), the change dialog (state select, reason select, note with counter, typed shop-name confirmation for SUSPENDED and CLOSED, case and Unicode form ignored), saving, success, version conflict (reload), MFA required or stale (step-up sign-in, L13), forbidden, not found, unavailable, and unknown outcome (reload). On `/admin/shops`, each row shows a state badge and a "Trạng thái" link. In the shop console, AppShell shows a non-dismissable banner for RESTRICTED, SUSPENDED or CLOSED.

## WHERE

- apps/api/src/shop-lifecycle/shop-lifecycle.policy.ts (new-work and CLOSED rules)
- apps/api/src/shop-lifecycle/shop-lifecycle.guard.ts
- apps/api/src/shop-lifecycle/shop-lifecycle.service.ts, shop-lifecycle.module.ts
- apps/api/src/session/session.guard.ts (CLOSED), apps/api/src/auth/auth.service.ts (login refusal)
- `apps/api/src/shop-lifecycle/shop-lifecycle.supertest.spec.ts:227` (CLOSED-shop owner and staff coverage)
- `apps/api/src/shop-lifecycle/shop-lifecycle-login-race.supertest.spec.ts` (password and OTP issuance during closure)
- apps/web/src/app/admin/shops/[id]/lifecycle/page.tsx, apps/web/src/components/shell/AppShell.tsx

## Verification

- `bun test ./src/shop-lifecycle/shop-lifecycle.unit.spec.ts` (apps/api)
- `bun test --timeout 60000 ./src/shop-lifecycle/shop-lifecycle.supertest.spec.ts` against migrated PostgreSQL
- `bun run contract:check`, `bun run typecheck` in apps/api and apps/web
- `bun run test:interactions shop-lifecycle.interactions` (apps/web)

## Verify & RED

| Review criterion | Before repair at 5962a2b3a | Local verification after repair |
|---|---|---|
| AC-ADM-05-08, staff sign-out | The policy and HTTP tests received 403 on the session list. | Lifecycle unit and PostgreSQL supertests passed. The list contained one current device, DELETE on another device returned SHOP_CLOSED, and the revoked token returned 401. |
| AC-ADM-05-09, login during closure | The PostgreSQL race returned 200 for both password and OTP. | `bun test --timeout 60000 ./src/shop-lifecycle/shop-lifecycle-login-race.supertest.spec.ts` passed both methods on PostgreSQL 16. Each waited on the closing transaction and returned 403 with zero device rows. |
| AC-ADM-05-10, history | The unit captured an uppercase text key and the uppercase PUT returned empty history. | The unit captured the canonical key. PostgreSQL returned matching histories for uppercase and lowercase IDs and found an older uppercase audit row. |
| AC-ADM-05-01, MFA | A direct service read with password assurance returned 200. | The service unit and HTTP tests returned 403 MFA_REQUIRED for reads and writes. |
| L12, null fields | The history schema used OpenAPI 3.0 nullable annotations. | Draft 2020-12 validation accepted nulls and valid enum values and rejected unknown enum values. Contract generation and drift verification passed. |

The lifecycle, session, password-reset race and MFA unit suites passed (90 tests). The lifecycle PostgreSQL suites passed (5 tests), as did the FEAT-AUTH-03 login supertest. Both API typechecks, API oxlint, documentation validation, strict Work Item validation and repository formatting passed.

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

Branch feat/feat-adm-05-shop-lifecycle-web-0912. The API slice merged in #1416; the web branch merged main after it.

- `/admin/shops/[id]/lifecycle` shows the "Trạng thái hoạt động" panel: the current badge and version, a change form and the history.
  - The change form has a state select, a reason select (REOPEN only offered for ACTIVE), a note with a 500-character counter, and the typed shop name for SUSPENDED and CLOSED.
  - A change counts as done only when the answer has the requested state at the next version.
  - Refusals stay distinct. 400 keeps the shown state. MFA_REQUIRED and, since L13, MFA_FRESH_AUTH_REQUIRED show the shop security step-up sign-in and lock the panel. 409 and unknown outcomes clear it and ask for a reload. 403 and 404 lock the panel. 401 signs out.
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

## Fresh MFA for lifecycle changes (10/12)

Platform-admin QA found that a lifecycle change succeeded with MFA verified more than 30 minutes earlier, while shop security (FEAT-ADM-07) refuses the same session. L13 records the decision on 2026-12-10 under the Operator's standing authorization (owner said: tự quyết). FEAT-ADM-06 follows the same rule for capabilities and limits in its own PR.

- API: `liveOperator` in `shop-lifecycle.service.ts` now checks `isMfaAssuranceFresh` when the call is a change, after the existing `MFA_REQUIRED` check. It runs first in the transaction and again under the operator lock, so a refusal comes before the body is parsed or any lock, update or audit row. The contract description of `PUT /admin/shops/{merchant_id}/lifecycle` names both codes.
- Web: the lifecycle panel maps `MFA_FRESH_AUTH_REQUIRED` and `MFA_REQUIRED` to the shop security step-up. It shows a message that nothing was saved and the shared `StepUpSignIn` link, then locks the panel. `ShopSecurityPanel` now renders the same component.

AC-ADM-05-11 evidence:

- `shop-lifecycle.unit.spec.ts`: a stale change is refused after the session read only, an invalid body included. A session that goes stale under the lock is refused after the locks with no update or audit row. A stale read returns 200 and 29 minutes passes. This test failed against the previous service (8 passed, 1 failed) and passes now: 9 of 9.
- `shop-lifecycle.supertest.spec.ts` on PostgreSQL 16: a stale admin gets 403 `MFA_FRESH_AUTH_REQUIRED` for a valid and an invalid body. State, version, status and history are unchanged, and the stale read returns 200. A no-MFA admin gets `MFA_REQUIRED`, and an admin verified 29 minutes ago restricts and reopens the shop. 4 of 4 passed, and the login-race supertest passed 11 of 11.
- `shop-lifecycle.interactions.spec.ts`: `MFA_FRESH_AUTH_REQUIRED` and `MFA_REQUIRED` on PUT, plus `MFA_REQUIRED` on GET, each show the step-up text and the sign-in link. There is no success notice or form, reload is disabled, one PUT is sent, and the link signs out. 10 of 10 passed with `admin-shop-security.interactions` (12 of 12) unchanged.
