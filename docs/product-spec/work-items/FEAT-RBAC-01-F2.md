# FEAT-RBAC-01-F2 — A shopless session never acts for the user's current shop

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-RBAC-01-F2` |
| Feature ID | `FEAT-RBAC-01` (follow-up; the register row leaves `feature_id` empty so the feature keeps one row) |
| Status | `READY_FOR_CODEX` |
| Delivery order | 390 |
| Base | `b8d178a2` |
| Difficulty | L4 |
| Risk | HIGH: tenant isolation in shared RBAC code used by every shop-scoped route (L4 per AGENT-OPERATING-RULES difficulty routing: RBAC). One condition changes; grants, locking and transactions are unchanged. |
| Reuse Decision | IN_REPO: the existing 403 `FORBIDDEN` tenant-mismatch envelope in `resolveActorFromSession` |
| Assigned author | Claude |
| Reviewer | Codex, strongest cross-family reviewer, independent, exact head; operator merge sign-off under D5 (L4) |
| Branch | `fix/feat-rbac-01-f2-shopless-session` |
| Allowed paths | `apps/api/src/rbac/rbac.service.ts`, `apps/api/src/rbac/rbac.unit.spec.ts`, this Work Item, its register row and its traceability row |

## Outcome

Three cross-family reviews (02-03/12) found that `resolveActorFromSession` compared the session's shop with the
user's shop only when the session had one, and then took `merchantId` from the user row. A still-valid session issued
without a shop (a platform admin session, or one issued before the user joined a shop) could therefore act on the
user's current shop through every route that trusts `actorContext.merchantId` (PermissionsGuard and the controllers
that call the resolver). Now the actor is resolved only when the session's shop is a string equal to the user's shop;
otherwise the request gets the existing 403 `FORBIDDEN` before any shop read.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| AC-RBAC-01-F2-01 | The session has no shop (null, missing or empty) and the user now belongs to a shop | 403 FORBIDDEN, no actor, so no shop-scoped read or write runs | `rbac.unit.spec.ts` AC-RBAC-01-F2-01..03 |
| AC-RBAC-01-F2-02 | The session belongs to another shop than the user | 403 FORBIDDEN (unchanged) | `rbac.unit.spec.ts` AC-RBAC-01-F2-01..03 |
| AC-RBAC-01-F2-03 | The session's shop equals the user's shop | The actor resolves with that shop and the user's database role (unchanged) | `rbac.unit.spec.ts` AC-RBAC-01-F2-01..03 |

## Notes

- Decision: the follow-up gets its own id `FEAT-RBAC-01-F2`, like `FEAT-RBAC-01-F1`.
- Decision: the refusal reuses the existing 403 `FORBIDDEN` tenant-mismatch envelope, not 401 `SESSION_INVALID`,
  because the session itself is valid (it still works for `/api/v1/sessions`, logout and MFA setup) and the writer rules
  require a 403 for a session whose own `merchant_id` is null.
- Decision: the fix is at the source, so every caller is covered. The per-module checks already on main
  (`orders.controller.ts`, `support.controller.ts`) stay as defence in depth.
- Callers checked: `PermissionsGuard` (`rbac.guard.ts`) and the controllers addresses, attachments, branches, bulk,
  carrier-accounts, connection-test, carrier-capabilities, carrier-catalog, carrier-health, drafts, exports, imports,
  onboarding, orders, rbac, search, shipment-drafts, shops, support, warehouses, and `users.service.ts`
  (`checkActorManageUsersPermission` passes the session's string `merchantId`). All are shop-scoped; none needs a
  shopless actor.
- Null-shop flows checked and unchanged: platform admin routes (`/admin/shops`) use `AdminAuthGuard`, which reads the
  session itself and never calls this resolver; `/api/v1/sessions` (`session.controller.ts`) uses `req.merchantId`
  from `SessionGuard` directly; setup-only tokens are limited by `SessionGuard` to MFA status/setup/verify and logout in
  `auth.controller.ts`, which use only `SessionGuard`. A platform admin user has no shop, so the resolver already
  refused it before this change. No route needed the old fallback, so no explicit platform path is added.
- Login and `SessionService.create` copy `user.merchant_id` into the session and the token `mid`, so a session of a
  normal shop user always carries the shop; supertest fixtures create sessions with the user's shop.

## WHERE (key files and lines)

- `apps/api/src/rbac/rbac.service.ts:649-651` requires the session's shop to equal the user's shop.
- `apps/api/src/rbac/rbac.unit.spec.ts:2161-2218` covers the three criteria and the shopless platform admin.

## Verification commands

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
pnpm --filter @shipde/api exec tsx --test src/auth/admin-shops.unit.spec.ts
pnpm --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RBAC-01-F2 --file docs/product-spec/work-items/FEAT-RBAC-01-F2.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
```

RED: with `rbac.service.ts` from the base and this branch's spec, the AC-RBAC-01-F2 test fails ("Missing expected
rejection: session merchantId null must not borrow the user's shop"). GREEN: 81 of 81 RBAC unit tests pass on this
branch; `admin-shops.unit.spec.ts` (platform admin guard) passes 23 of 23 unchanged.
