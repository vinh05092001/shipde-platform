# FEAT-ADM-07 — Platform admin security operations on a shop

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-07 |
| Feature ID | FEAT-ADM-07 |
| Status | READY_FOR_CODEX |
| Delivery order | 417 |
| Dependencies | FEAT-AUTH-02 (PLATFORM_ADMIN), FEAT-AUTH-05 (MFA factors, setup flow, tenant admin reset), FEAT-AUTH-06 (sessions). Depends on no open branch. |
| Branch | `feat/feat-adm-07-security-ops-0912` |
| Difficulty | L4 |
| Reuse Decision | IN_REPO — AdminAuthGuard, SessionService.revokeTargetUserSessions, the FEAT-AUTH-05 factor reset (extracted to `users/mfa-factor-reset.ts`), the FEAT-AUTH-05 MFA setup flow and AuditLog |
| Risk | HIGH — signs users out and clears authentication factors of a shop |
| Assigned author | Claude, wave 4 (09/12) |
| Reviewer | Independent cross-family reviewer |
| Allowed paths | API slice: prisma/schema.prisma, prisma/migrations/20261209300001_admin_shop_security/, apps/api/src/admin-security/, apps/api/src/app.module.ts, apps/api/src/auth/auth.service.ts, apps/api/src/auth/mfa-enrollment-policy.ts, apps/api/src/users/users.service.ts, apps/api/src/users/mfa-factor-reset.ts, apps/api/test-manifest/1003-admin-shop-security.txt, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md (FEAT-ADM-07 row), docs/product-spec/docs/00-control/TRACEABILITY.md (FEAT-ADM-07 row), this item and its register row. Web slice: apps/web/src/app/admin/shops/[id]/security/, apps/web/src/features/shop-security/, apps/web/e2e/admin-shop-security.interactions.spec.ts, this item |

## Business outcome

The owner delegated wave 4 on 09/12 (C:/Users/gumac/AI/shipde-ops/security-1208/admin-capabilities-spec.md); decisions D2 and D7 there are binding. A platform administrator can protect a shop when an account is compromised or lost: sign every session of the shop out, or one user's; reset a user's MFA so the user must enroll again at the next login; and require MFA for every staff member of the shop. Each operation names a reason, is checked against the version the administrator saw and leaves an immutable platform audit row written in the same transaction. An IP allowlist is deferred (D7).

## WHERE

- API authorization and transaction handling live in `apps/api/src/admin-security/admin-security.service.ts:56`.
- The web slice on `feat/feat-adm-07-security-ops-web-0912` places the operator panel in `apps/web/src/features/shop-security/`.

## Decisions

| ID | Decision |
|---|---|
| D1 | Caller: an active, shopless PLATFORM_ADMIN (AdminAuthGuard) whose own session passed MFA within the FEAT-AUTH-05 fresh window (`isMfaAssuranceFresh`, 30 minutes). Writes check before locking the shop, then lock the operator's user and session and check again before applying changes. Otherwise 401 `SESSION_INVALID`, 403 `FORBIDDEN` or 403 `MFA_FRESH_AUTH_REQUIRED`. Reads need the same MFA assurance, because the read lists the shop's users. |
| D2 | Every write carries `expected_version` (the shop's `security_version`), a reason code (`SHOP_REQUEST`, `SECURITY_INCIDENT`, `ACCOUNT_RECOVERY`, `PLATFORM_REVIEW`) and an optional note of at most 500 code points without control characters. A stale version is 409 `VERSION_CONFLICT`. Every write bumps the version. Validation errors name the field and never echo the value. |
| D3 | The audit row has action `shop.security.settings_changed`, `shop.security.sessions_revoked` or `shop.security.mfa_reset`, entity `shop_security`/<shop id>, `merchant_id` null (as FEAT-ADM-04, so the platform record survives the shop) and is refused on update or delete by a trigger. The reused session revocation also writes its existing per-user `SESSIONS_REVOKED_ALL` row for the shop. |
| D4 | Force sign-out reuses `SessionService.revokeTargetUserSessions` per user, which also invalidates open MFA challenges. Without `user_id` it covers every user of the shop with an active session; with `user_id` the user must belong to the shop (404 otherwise). |
| D5 | MFA reset reuses the FEAT-AUTH-05 factor reset (ACTIVE and PENDING factors become RESET, recovery codes deleted), sets `users.mfa_enrollment_required_at`, and revokes the user's sessions in the same transaction. A user without factors can still be reset, so a locked-out owner can be recovered. Any user of the shop can be reset; the owner is the main case. |
| D6 | Login: a shop user without an ACTIVE factor goes into the existing MFA setup flow (403 `MFA_ENROLLMENT_REQUIRED` with a setup token) when the user is the owner (unchanged), when the shop has `require_mfa_all_staff`, or when `mfa_enrollment_required_at` is set. A user with an ACTIVE factor gets the usual challenge. The policy read fails closed. Password and OTP session issuance lock the shop, recheck the scoped user and commit the session under that same policy. |
| D7 | Shop status is not checked: a restricted, suspended or closed shop can still be secured. |
| D8 | Platform administrators enroll through FEAT-AUTH-05. The guard refuses sessions without MFA (403 `MFA_REQUIRED`). The security service additionally checks the 30-minute freshness window (403 `MFA_FRESH_AUTH_REQUIRED`). |

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC1 | No token 401. Tenant owner, shop-scoped platform admin 403. Platform admin without fresh MFA 403 `MFA_FRESH_AUTH_REQUIRED`. Unknown or malformed shop 404. | supertest (PostgreSQL), unit |
| AC2 | Missing or unknown reason, wrong types, negative version, unknown fields and a note over 500 code points are 400 `VALIDATION_ERROR`. A stale `expected_version` is 409 `VERSION_CONFLICT`. | supertest, unit |
| AC3 | `PUT /security` turns `require_mfa_all_staff` on; the audit row exists in the same transaction and cannot be updated or deleted. A staff user of that shop without MFA then gets `MFA_ENROLLMENT_REQUIRED` with a setup token after password or OTP verification; a staff user of another shop still signs in. | supertest |
| AC4 | `POST /sessions/revoke` with `user_id` revokes only that user's sessions; without it revokes every session of the shop and none of another shop. A user of another shop is 404. The owner's old token is then refused. | supertest |
| AC5 | `POST /users/:userId/mfa-reset` needs a reason, resets the factor, revokes the user's sessions, records the audit row and requires enrollment; a reset staff user must enroll even when the shop flag is off. | supertest |
| AC6 | The admin page `/admin/shops/[id]/security` shows the flag, the users with MFA and session counts, and offers the three actions. Destructive actions (sign out a shop, sign out a user, reset MFA) need the reason and a typed confirmation; success shows only after the server returns the next version; conflict, refusal, missing MFA and unknown outcomes stay distinct. | Playwright interaction spec |

## UI states

Loading skeleton; denied (not a platform admin, or 403); MFA required (403 `MFA_FRESH_AUTH_REQUIRED`); not found; load failure with retry; loaded; action dialog with reason, note and typed confirmation; pending; success status; conflict (reload); unknown outcome (reload).

## API, event and data impact

- `GET` and `PUT /api/v1/admin/shops/{merchant_id}/security`, `POST /api/v1/admin/shops/{merchant_id}/sessions/revoke`, `POST /api/v1/admin/shops/{merchant_id}/users/{user_id}/mfa-reset` (OpenAPI and `@shipde/contracts`).
- Migration `20261209300001_admin_shop_security`: `merchants.require_mfa_all_staff` (default false), `merchants.security_version` (default 0), `users.mfa_enrollment_required_at` (nullable), immutable audit trigger for `shop.security.%`. Additive only.

## Verify & RED

- From `apps/api`, run `bun test ./src/admin-security/admin-security.unit.spec.ts`. The operator lock regression fails on the prior API code and confirms that settings write is refused if the actor loses the session before its row lock is acquired.
- On PostgreSQL, sign-out and MFA reset previously returned 503 for a valid 500-character note. Both now succeed and retain the note in the platform audit only.

## Verification commands

- `bun test ./src/admin-security/admin-security.unit.spec.ts` (apps/api)
- `bun test ./src/admin-security/admin-security.supertest.spec.ts` (apps/api, PostgreSQL)
- `bun src/users/users.mfa-reset.supertest.spec.ts` and `bun src/auth/auth.login.supertest.spec.ts` (regression for the extracted factor reset and the login policy)
- `bun x playwright test e2e/admin-shop-security.interactions.spec.ts` (apps/web)

## Release and rollback

Migrate first; the columns default to the current behaviour (flag off, no enrollment requirement). Deploy the API, then the web page. Rollback: redeploy the previous API; the columns are ignored. Audit rows are kept.

## Delivery onto main verification

Built on origin/main 43e5cff5f. Migration `20261209300001_admin_shop_security` sorts after main's newest migration 20261207183000 and uses the reserved 3000xx range. On a disposable PostgreSQL 16 cluster, `prisma migrate deploy` applied every migration. Results on that cluster:

- `admin-security.supertest.spec.ts` passed. It covers AC1–AC5, including the immutable audit rows and the login enforcement through `/auth/login`.
- The regression suites `users.mfa-reset.supertest.spec.ts` (the extracted factor reset, all 18 criteria) and `auth.login.supertest.spec.ts` (the login policy) passed.
- `admin-security.unit.spec.ts` passed 9 of 9.

`tsgo` typecheck passed for apps/api, including the specs, and for apps/web. `contract:check` found no drift, and `validate_docs.py` and `format:check` passed. Chromium ran `admin-shop-security.interactions.spec.ts` 9 of 9 at 1440 and 390 pixels.

## Web slice verification

The web slice is stacked on the API slice (`feat/feat-adm-07-security-ops-web-0912`). `/admin/shops/[id]/security` shows the flag, every user with MFA state and active sessions, and the three actions. Each needs a reason, and the optional note shows a 500-character counter. Signing out the shop or one user needs the typed word `DANG XUAT`; an MFA reset needs `DAT LAI MFA`, and the sign-out word does not confirm it. Chromium (stubbed API) passed 9 of 9:

- shop sign-out at 1440 and 390 pixels, with no horizontal overflow;
- per-user sign-out and owner MFA reset sending `user_id` and the next version;
- turning the flag on with a reason and no typed word;
- a 409 conflict and a lost answer each dropping the state and offering a reload;
- a 200 without the next version not being reported as done;
- `MFA_FRESH_AUTH_REQUIRED` getting its own message;
- Escape and Cancel sending no write;
- a 401 signing the operator out.

## Follow-ups (09/12)

Branch `fix/feat-adm-07-followups-0912`, on main after FEAT-ADM-05 (#1416).

| Behaviour | Change | Tests |
|---|---|---|
| Audit notes refuse control characters | A note containing any of U+0000–U+001F or U+007F (tab and line breaks included) is 400 `VALIDATION_ERROR` on field `note` for all three actions. The raw note is checked before trimming, so a leading or trailing control character is refused, not stripped. No shared admin-note helper exists; FEAT-ADM-05 notes do not check control characters. | Unit: `all security actions reject ASCII control characters before trimming the note`. Supertest: AC2 bodies with `\n`, a leading `\t` and a trailing U+007F. |
| Session counts follow SessionGuard | `active_sessions` counts ACTIVE, unrevoked sessions before `expires_at` and with `last_active_at` after `inactivityThreshold(now)` from `session/session.service.ts` (30 days, the rule `AdminAuthGuard` and `assertOperator` already use). | Unit: `the shop view counts sessions strictly inside both expiry cutoffs`. Supertest: an owner session idle for 31 days is not counted. |
| `/auth/mfa/status` follows the shop policy | `isMfaEnrollmentRequired(role, policy)` in `auth/auth.service.ts` is the single D6 rule (required role, `require_mfa_all_staff`, or `mfa_enrollment_required_at`). Login applies it to the row locked by `lockMfaEnrollmentPolicy`, unchanged in order and transaction. `getMfaStatus` applies it to a read of the session user scoped by its shop. The response shape is unchanged. | Unit: `MFA status reflects the shop policy, an individual reset, and required roles`. Supertest: the setup token from `MFA_ENROLLMENT_REQUIRED` reads `required: true` after the shop flag and after an MFA reset. |
