# FEAT-AUTH-02 — Admin-created shop account

## Control

| Field           | Value                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Work Item ID    | FEAT-AUTH-02                                                                                         |
| Feature ID      | FEAT-AUTH-02                                                                                         |
| Status          | MERGED                                                                                              |
| Delivery order  | 6                                                                                                    |
| Dependencies    | TASK-FOUND-04                                                                                        |
| Assigned author | GEMINI                                                                                               |
| Risk            | HIGH                                                                                                 |
| Difficulty      | L3 |
| Reuse Decision  | IN_REPO |
| Allowed paths   | `docs/product-spec/work-items/FEAT-AUTH-02.md`; `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`; `docs/product-spec/contracts/openapi.yaml`; `packages/contracts/**`; `prisma/schema.prisma`; `prisma/migrations/**`; `apps/api/package.json`; `apps/api/src/auth/**`; `apps/web/package.json`; `apps/web/eslint.config.mjs`; `apps/web/src/app/admin/**`; `apps/web/src/app/api/admin/**`; `apps/web/src/tests/**`; `eslint.config.mjs`; `package.json`; `pnpm-lock.yaml` |
| Branch          | feat/feat-auth-02-admin-shop                                                                         |
| Pull Request    | #447 |

## Business Outcome

Platform operator provisions initial shop owner accounts without exposing public self-registration.

## Acceptance criteria

| AC/Test ID | Scenario | Expected result |
| --- | --- | --- |
| `AC-ADMIN-01` | Missing or invalid session | Returns 401 SESSION_INVALID |
| `AC-ADMIN-02` | Missing PLATFORM_ADMIN role | Returns 403 FORBIDDEN |
| `AC-ADMIN-03` | Valid PLATFORM_ADMIN session with email-only | Creates verified active user and shop (audit actor = operator user id) |
| `AC-ADMIN-04` | Database records verification | Records include active status and verified timestamps |
| `AC-ADMIN-05` | Generated merchant code | Unique and follows standard format |
| `AC-ADMIN-06` | Phone-only registration | Supported with verified status |
| `AC-ADMIN-07` | Custom password provided | Bypasses temporary password generation |
| `AC-ADMIN-08` | Duplicate email provided | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-09` | Missing both email and phone | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-10` | Invalid email format | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-11` | Invalid phone format | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-12` | Password shorter than 8 characters | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-13` | merchant_name longer than 255 characters | Returns 400 VALIDATION_ERROR |
| `AC-ADMIN-14` | Admin shop list and create routes | Expose loading, empty, validation, error, forbidden and success states |
| `AC-ADMIN-15` | Signed-out users access admin routes | Reach the forbidden state before any loading skeleton or in-flight state |
| `AC-ADMIN-16` | The session is replaced while `/admin/shops/new` stays open | Clear the previous draft and displayed result. Discard any pending response from the previous session. |

## Verification commands

- `pnpm install --frozen-lockfile`
- `pnpm db:generate`
- `pnpm contract:check`
- `pnpm lint`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`

## Security Notes

- Platform operator authenticated via normal server session, authorized by platform-scoped PLATFORM_ADMIN role
- Static ADMIN_API_KEY auth path removed entirely
- Audit actor records operator user id from server session
- CSRF/origin protection enforced on admin mutations
- Tenant isolation enforced via merchant_id scoping
- Passwords hashed with argon2id
- No PII in logs or error responses

## Session replacement review follow-up

- The local repair starts from `6cbf2beff` and covers the state and POST response handling of `/admin/shops/new`. The form stays single-flight within its session. An unknown create outcome still directs the operator to check the shop list before retrying.
- `AuthProvider` writes storage on sign-in and removes it on sign-out. It restores storage at mount, and its token-change event follows context updates. The admin shell's sign-out and the home page's sign-in can therefore replace storage from a second tab while the create route remains open. The page uses the storage subscription already used by the admin jobs and catalog screens and keys its form to the active token. Its sign-in link reloads the document when the context and stored token differ.
- On the handoff build at `6cbf2beff`, `node .turbo/auth02-proof/preview.cjs session-red -g "session replacement"` failed in all three synthetic browser cases. The pending `201` displayed success after replacement, and the rendered success and draft stayed visible in their respective cases.
- The loopback production build and TypeScript checks passed with `node ./node_modules/next/dist/bin/next build` from `apps/web`. The production browser suite (`node .turbo/auth02-proof/preview.cjs session-green`) passed 13 tests with zero failures and zero skips. The three new cases passed and authorized renders reported no browser errors. The suite also confirmed one POST for overlapping submits, the check-the-list instruction for unknown outcomes, and the forbidden state after signed-out hydration.
- `bun --cwd apps/web src/tests/admin-shops.test.ts` passed. Web lint passed with three existing warnings outside the route. The synthetic regression and raw logs are in the local `.turbo/auth02-proof` directory.
- AC-ADMIN-15 still has a first-paint limitation. The JavaScript-disabled request renders the shared shell skeleton before the create route can render its forbidden state. The local proof used a synthetic loopback upstream.

## Phase 2 browser proof for `/admin/shops/new`

The focused Chromium spec at `apps/web/e2e/admin-shop-create.responsive.spec.ts` uses the production Next route with synthetic browser sessions. At 1440×900 and 390×844 it tabs through the form, submits with contact information missing, checks the visible and accessible error and zero POSTs, then corrects the email by keyboard. It expects exactly one intercepted POST with the intended fields and a confirmation containing the fixture shop code. A tenant-owner case checks the sign-in guidance and absence of the create action. The spec runs full-page WCAG A/AA Axe checks on these states and saves form, validation and confirmation screenshots.

The existing 13-case production acceptance run recorded above covers overlapping submissions, refused and uncertain outcomes, and session replacement with a draft, a displayed result or a pending response. The following full-page captures come from that run. The create page and shell component match this checkout byte for byte.

| Production viewport | Form | Synthetic confirmation |
| --- | --- | --- |
| 1440×900 | [Desktop form](../evidence/FEAT-AUTH-02/session-green-form-1440x900.png) | [Desktop confirmation](../evidence/FEAT-AUTH-02/session-green-success-1440x900.png) |
| 390×844 | [Mobile form](../evidence/FEAT-AUTH-02/session-green-form-390x844.png) | [Mobile confirmation](../evidence/FEAT-AUTH-02/session-green-success-390x844.png) |

On base `78b65590e`, the native Next production build and official UI audit passed. The focused Chromium suite passed 3/3 with one worker. Both widths passed Axe and horizontal-overflow checks. Six fresh PNGs for the form, validation and confirmation are archived under `shipde-ops/shots/20261206-auth02-admin-shop`. Against a built checkout, the focused browser command from `apps/web` is:

```bash
HEAVY_SLOTS=3 bash C:/Users/gumac/AI/shipde-ops/_recovered-all/heavy.sh bun x playwright test e2e/admin-shop-create.responsive.spec.ts --workers=1
```

## Live AdminAuthGuard defensive follow-up

- Starts from base `bf01756ff` on branch `fix/feat-auth-02-live-admin-guard`, strictly within Allowed paths (`apps/api/src/auth/**`, `docs/product-spec/work-items/FEAT-AUTH-02.md`).
- Hardens `apps/api/src/auth/admin-auth.guard.ts` to reject opaque non-`v1.` tokens, verify signed `v1.` access tokens before scope checks, reject `scope === 'setup'` MFA-setup tokens with `403 FORBIDDEN` without querying `device_sessions`, validate active sessions through `SessionService.validateSession` (strict SHA-256 `session_token_hash`, `user_id`, nullable `merchant_id`, `sid` match, 30-day inactivity and 90-day absolute expiry with DB `EXPIRED` persistence), re-read the live `deviceSession` + `user` with `is_revoked: false` and `isSessionUsable`, and require platform-only active `PLATFORM_ADMIN` status (`merchant_id === null`, `isUserActiveStatus(session.user.status)`).
- Normal NestJS DI: `AuthModule` imports `PrismaModule` and `SessionModule` (which exports `SessionService`), so NestJS injects the container `SessionService` into `AdminAuthGuard`'s `@Optional() @Inject(SessionService)` parameter while keeping direct `new AdminAuthGuard(mockPrisma)` construction backward-compatible for unit tests.
- Windows verification (reusing installed repository dependencies because `C:\ShipDeWorker\npm\bun.exe` returns `Access is denied` under the current Windows account; no build or browser run):
  - `apps/api/src/auth/admin-shops.unit.spec.ts` via `tsx --tsconfig apps/api/tsconfig.json --test`: `34/34` passed (exit `0`), covering `AuthModule` DI injection, setup-token rejection without DB lookup, expired setup token (`401`), rotated token, `is_revoked=true`, DB `EXPIRED`, 30-day inactivity + exact boundary, absolute `expires_at`, suspended/disabled/pending/demoted users, tenant-bound `PLATFORM_ADMIN`, and opaque tokens.
  - Related unit suites (`apps/api/src/auth/totp.util.spec.ts`, `apps/api/src/auth/default-verification-adapter.unit.spec.ts`, `apps/api/src/session/session.spec.ts`) via `tsx --tsconfig apps/api/tsconfig.json --test`: `62/62` passed (exit `0`).
  - API typecheck via installed `tsgo` (`7.0.0-dev.20260707.2`) against `apps/api/tsconfig.json` and `apps/api/tsconfig.spec.json` (with scratch dependency path mapping to installed repo `node_modules`): `MAIN_EXIT=0` and `SPEC_EXIT=0`.
  - Work Item validation: `node tools/ai-brain/validate-work-item.js --wi FEAT-AUTH-02 --file docs/product-spec/work-items/FEAT-AUTH-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` passed (`ok: true`, `ready: true`, 0 errors, 0 warnings).
- Unverified limits in this local Windows run: live PostgreSQL Supertest execution (`apps/api/src/auth/admin-shops.supertest.spec.ts`), `gitleaks` native CLI (`scripts/verify-secrets.ts` exited `2` because `gitleaks` is absent from PATH), `oxlint` type-aware binary (`oxlint-tsgolint`), and web build/browser checks (explicitly out of scope for this patch).

## WHERE

- `apps/api/src/auth/admin-auth.guard.ts:19` — live platform-admin session and account guard.
- `apps/api/src/auth/admin-shops.unit.spec.ts:167` — offline unit tests for `AdminAuthGuard` and admin shop provisioning.
- `apps/api/src/auth/admin-shops.supertest.spec.ts:482` — live database Supertest defense checks for `AdminAuthGuard`.
- `apps/web/src/app/admin/shops/new/page.tsx:433` — session boundary for administrator provisioning.
- `apps/web/src/app/api/admin/shops/route.ts:1` — provisioning endpoint.

## Verify & RED

- From `apps/api`, run `bun test ./src/auth/admin-shops.unit.spec.ts` and `bun run typecheck` (or on Windows without Bun access, `tsx --tsconfig apps/api/tsconfig.json --test apps/api/src/auth/admin-shops.unit.spec.ts` and `tsgo --noEmit` against `apps/api/tsconfig.json` and `apps/api/tsconfig.spec.json`). Verify normal `AuthModule` DI injection, `403 FORBIDDEN` on `scope: 'setup'` without DB lookup, `401 SESSION_INVALID` on rotated/revoked/stale/expired/opaque tokens, and `403 FORBIDDEN` on non-active or tenant-scoped users.
- From `apps/web`, run `bun src/tests/admin-shops.test.ts`. Verify authorization outcomes, safe handling of response errors, and fixture-preserving retries.
- In a built browser preview, replace the active session while a create response is pending. The old form and result must clear, and the newer session must stay active.

## Open questions

### Decision HUMAN-DECISION-AUTH02-PLATFORM-ADMIN-2026-10-28: option (a) PLATFORM_ADMIN role via normal session

Platform operators are real users authenticated through the normal login/session flow and authorized by a platform-scoped role PLATFORM_ADMIN in RBAC. NOT a static ADMIN_API_KEY.

## E2E and build evidence

- **Timestamp**: 2026-10-28T07:41:00+07:00
- **Workspace**: `C:/Users/gumac/AI/shipde-platform/.worktrees/p-auth-02`
- **HEAD Commit**: `c0c6a393`

### 1. `pnpm build`
- **Exit Code**: `0`
- **Summary**:
  - Tasks: 8 successful, 8 total
  - Cached: 0 cached, 8 total
  - Counts: 8 passed, 0 failed
  - Time: 36.858s
  - Summary Lines:
    ```
    Tasks:    8 successful, 8 total
    Cached:    0 cached, 8 total
      Time:    36.858s
    ```

### 2. `pnpm test:e2e`
- **Exit Code**: `0`
- **Summary**:
  - Tasks: 1 successful, 1 total
  - Cached: 0 cached, 1 total
  - Counts: 1 task passed, 0 failed
  - E2E Scenarios (E2E-01 .. E2E-12): 12 passed, 0 failed (100%)
  - Comprehensive Audit Rules (BR-01 .. BR-50): 42 passed, 0 failed (100%)
  - Time: 2.026s
  - Summary Lines:
    ```
    KẾT QUẢ: 12/12 KỊCH BẢN ĐẠT CHUẨN (100%)
    🏁 KẾT QUẢ KIỂM TOÁN: 42/42 QUY TẮC ĐẠT CHUẨN (100%)
    Tasks:    1 successful, 1 total
    Cached:    0 cached, 1 total
      Time:    2.026s
    ```
