# FEAT-ADM-04 — Shop carrier performance access

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-04 |
| Feature ID | FEAT-ADM-04 |
| Status | READY_FOR_CODEX |
| Delivery order | 413 |
| Branch | feat/feat-adm-04-shop-entitlements-api-0912 |
| Difficulty | L4 |
| Reuse Decision | IN_REPO — AdminAuthGuard, report scope snapshot and AuditLog |
| Assigned author | Codex, delegated UI wave 2026-12-08; Claude took over after Codex credits ran out |
| Reviewer | Independent cross-family reviewer |
| Allowed paths | prisma/schema.prisma, prisma/migrations/*shop_entitlements/, apps/api/src/auth/, apps/api/src/carrier-performance/, apps/api/src/body-parsers.ts, apps/api/src/addresses/address-body-parser.ts, apps/api/test-manifest/1000-shop-entitlements.txt, apps/web/src/app/admin/shops/, apps/web/src/features/shop-entitlements/, apps/web/e2e/shop-entitlements.interactions.spec.ts, apps/web/e2e/feat-auth-02-admin-root-production.spec.ts, apps/web/e2e/carrier-performance.interactions.spec.ts, apps/web/src/tests/admin-shops.test.ts, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, this item and its register row |

## Business outcome

The operator accepted decisions 1–4 in b4b41f160:docs/ai-audit/shop-product-entitlements.md on 2026-12-08. Base 6c0786f09, checkout 1208-ui-admin-entitlements. The platform owns CARRIER_PERFORMANCE_READ for getCarrierPerformance (REP-CAR-01, SCR-REPORT-01). Missing assignment enables it at version zero for both creation paths. Only an active shopless platform administrator can change an active shop with SHOP_REQUEST or PLATFORM_REVIEW. History is private to the platform and survives deletion of the shop. Changes apply at commit.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC1 | Unassigned shops retain existing report permissions and scopes. | Migration and HTTP tests |
| AC2 | Tenant roles, support consent and invalid sessions grant no assignment access. | HTTP tests |
| AC3 | Revocation blocks the next same-session report for the target only. | Two-tenant HTTP tests |
| AC4 | Restore preserves scoped rows, permission denials and other tracking operations. | HTTP tests |
| AC5 | Transitions and audit commit atomically. Stale decisions conflict. Current-state replays have no effect. | PostgreSQL and HTTP tests |
| AC7 | The operator confirms a change with a reason and sees success only after the committed next version. Conflict, refusal, paused shop, failure and unknown outcomes stay distinct and require a reload. | Playwright interaction tests |

## WHERE

- apps/api/src/carrier-performance/carrier-performance.service.ts:41
- apps/api/src/auth/admin-auth.guard.ts:123
- apps/web/src/app/admin/shops/page.tsx (row link "Quyền dùng")
- apps/web/src/app/admin/shops/[id]/entitlements/page.tsx

## Verify & RED

bun test apps/api/src/carrier-performance/carrier-performance.supertest.spec.ts

bun test apps/api/src/auth/shop-entitlements.unit.spec.ts (a paused shop is refused with SHOP_INACTIVE, not FORBIDDEN)

## Verification commands

Run carrier performance unit and PostgreSQL HTTP suites, shop entitlement Playwright tests, package typechecks, scoped lint, contract checks and secret scan.

## Release and rollback

Migrate first. Deploy the enforcing reader to every report instance before routing traffic to the operator write endpoint. After a revocation, rollback requires an enforcing reader or taking the report offline. Retain assignments and audit history.

## Delivery onto main verification

The API slice was cherry-picked from feat/feat-adm-shop-entitlements (1fc7fe29f, ff4ec748a, the API half of 2d3662bb7 and 10920ac09) onto origin/main 43e5cff5f. Delivery order 413 is the next free number on main. The migration 20261208190000_shop_entitlements sorts after main's newest migration 20261207183000. prisma validate passed. On a disposable PostgreSQL 16 cluster, prisma migrate deploy applied every migration. The schema diff showed no drift for the new tables, the capability row was seeded enabled, and both update and delete of a shop.entitlement_changed audit row were refused. The shop entitlement and carrier performance unit specs passed 15 of 15. The PostgreSQL supertest suite runs in CI.

## Admin page verification

The web slice adds /admin/shops/[id]/entitlements and a "Quyền dùng" link on each /admin/shops row, kept inside main's current list layout. The page uses main's button and select classes instead of the integration-only UI kit. The Playwright suites for shop entitlements and carrier performance passed 22 of 22 in Chromium, including revocation clearing the visible carrier figures. The admin shops frontend test and the web typecheck passed.
