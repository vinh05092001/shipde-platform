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

## Live platform-admin session verification

The shop provisioning guard validates the current signed access token through the canonical session service. It checks the live row against the token's hash and session ID, rejects setup-only tokens and unusable sessions, and requires an active platform administrator without merchant scope.

Native PostgreSQL Supertest passed AC-ADMIN-01–13 (including AC-ADMIN-01b), the list route and the defensive session/account cases. Bun passed 34 unit tests and API app/spec typechecks passed. The negative cases cover stale, revoked and rotated sessions, a suspended administrator, missing or wrong scope, and malformed or setup-only credentials.

## WHERE

- `apps/web/src/app/admin/shops/new/page.tsx:433` — session boundary for administrator provisioning.
- `apps/web/src/app/api/admin/shops/route.ts:1` — provisioning endpoint.

## Verify & RED

- `apps/web/e2e/feat-auth-02-admin-root-production.spec.ts` covers the production `/admin` entry, its announced redirect and the keyboard path from denial to sign-in at both 1440×900 and 390×844. The authorization fixture verifies that a shop owner stays on the denied screen.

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

### Follow-up receipt (2026-12-08)

- `2026-12-08` (PR #1302): Emitted `Cache-Control: private, no-store` at origin on all GET/POST responses in `/api/admin/shops` route bridge with acceptance assertions in `admin-shops.test.ts`.

## Platform shop search follow-up — 2026-12-08

The shop list is a read surface for the existing authenticated platform operator. Changing or clearing the name or code query invalidates older responses. The current admin session and request revision own the displayed rows, pending state and recovery state. The existing API still authorizes each list request.

| Evidence | Result |
|---|---|
| Delayed old success, delayed old error and clear while an old query is pending | Reproduced on the base at 1440 and 390 px. The new request owns the result after the fix. |
| Current read error, filtered empty response and denied access | The current error can be retried. Clearing the empty result returns keyboard focus to the search field. A denied operator sees the existing forbidden state. A tenant owner makes no platform shop list request. |
| Browser verification | 14 Chromium checks passed using synthetic responses at 1440 and 390 px. Both widths were visually inspected with zero document overflow. |

## Platform shop list and creation UI — 2026-12-08

- The list and create pages remain platform-admin-only. The list links back to the platform overview and sends its search query to the existing authorized route.
- Status and period filters work on the loaded rows. When the server total exceeds the loaded rows, both the controls and an inline message disclose that scope. Search, filters and browser history share the URL.
- The dedicated create page owns validation, loading and submit recovery. The success panel preserves text contrast throughout its reduced-motion-aware transition.
- Verification covers server-role refusal, list error recovery, filter/history composition, and the dedicated create form at desktop and mobile widths.

## Platform shop list follow-up — 2026-12-10

- AC-ADMIN-14: A shared `?search=` link prefills the search field and supplies the first list request. Older `?q=` links remain readable. Editing the search replaces the URL after 300 ms and preserves the selected status and period.
- Each shop links to its “Bảo mật” page alongside its other actions. At 390 px the row stacks and all four links fit without horizontal scrolling.
- Additional allowed paths: `apps/web/e2e/admin-shops-list.responsive.spec.ts` and `apps/web/e2e/admin-shop-security.interactions.spec.ts`. Unit coverage in `admin-shops.test.ts` checks URL mapping, including legacy links, Vietnamese text and clearing the search.

## Shop list and creation visual follow-up — 2026-12-10

- AC-ADMIN-14: The list keeps its 300 ms search and loaded-row filter scope. Status tiles and tabs select the same filter. Each shop has one keyboard-accessible menu for its four existing destinations, including on mobile. The list and creation form use shared headers, cards and recovery states. Field errors use Vietnamese copy selected by field and error code.
- Confirmation retains the merchant code for the operator. An unfamiliar status shows “Chưa xác định” first and a secondary short code when available.
- Additional allowed path: `apps/web/e2e/admin-shop-create.responsive.spec.ts`. Browser coverage includes the menu destinations, chip removal, filter history, duplicate-contact recovery, keyboard submission and axe checks at 1440 and 390 px.
