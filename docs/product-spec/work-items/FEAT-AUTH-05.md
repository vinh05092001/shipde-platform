# FEAT-AUTH-05 — Two-factor authentication

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-AUTH-05` |
| Feature ID | `FEAT-AUTH-05` |
| Status | `IN_PROGRESS` |
| Delivery order | `9` |
| Dependencies | `TASK-FOUND-04` — `MERGED` by PR `#13` at `9d101f4e5d9de9b880cc4311126ce8fe06de4206`; the implementation baseline also contains merged `FEAT-AUTH-01` registration/verification (PR `#14`, merge `4f32b93b18db6087559169f34eaa619cfd56da49`), `FEAT-AUTH-03` login/session issuance (PR `#124`, merge `57a0f3c22013fa0739d99eb18fb78a5fa92feefe`), and `FEAT-AUTH-06` session management (PR `#126`, merge `85ee3d86f66b1d4090bde999bd66a2dbb6d8fadb`). Note: the `FEATURE-DELIVERY-REGISTER.csv` rows for merged `FEAT-AUTH-03`, `FEAT-AUTH-04`, and `FEAT-AUTH-06` are currently stale and are synced by a separate register-housekeeping change. |
| Assigned author | `GEMINI` (API and MFA screens, merged in #440). Slice B2: `CLAUDE` (2026-12-02, under the Operator's standing authorization). |
| Difficulty | `L3` |
| Reuse Decision | IN_REPO — B2 reuses the merged API, `Sheet`, `CorrelationId` and the FEAT-COM-09 frozen-command pattern; no new dependency. |
| Risk | `HIGH` |
| Allowed paths | `docs/product-spec/work-items/FEAT-AUTH-05.md`; `docs/product-spec/docs/00-control/TRACEABILITY.md`; `docs/product-spec/docs/02-business/BUSINESS-RULES-DECISION-TABLES.md`; `docs/product-spec/docs/02-business/USE-CASES.md`; `docs/product-spec/docs/03-ux/INFORMATION-ARCHITECTURE.md`; `docs/product-spec/docs/03-ux/SCREEN-SPECIFICATIONS.md`; `docs/product-spec/docs/04-data/DATA-DICTIONARY.md`; `docs/product-spec/docs/08-testing/ACCEPTANCE-AND-E2E.md`; `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`; `docs/product-spec/contracts/openapi.yaml`; `prisma/schema.prisma`; `prisma/migrations/**`; `apps/api/src/auth/**`; `apps/api/src/session/**`; `apps/api/src/users/**`; `apps/web/src/app/settings/security/**`; `apps/web/src/components/auth/**`; `apps/web/src/context/AuthContext.tsx`; `packages/config/**`; `packages/contracts/**`; `packages/testkit/**`; `infra/docker/seed.ts`. Defensive regression fixtures: `apps/api/src/audit/audit-correlation.response.unit.spec.ts` and `apps/api/src/bulk/bulk-fixture.test.ts`. Slice B2: `apps/web/src/components/users/mfa-reset/**`; `apps/web/src/components/UserManagementTab.tsx` (wiring only); `apps/web/e2e/admin-mfa-reset.interactions.spec.ts`; `apps/web/playwright.interactions.config.ts` (test match only); this Work Item, its register row and its TRACEABILITY row. Slice B3 (web only, no `apps/api`, `packages`, `.github` or gate paths): `apps/web/src/components/auth/**` (adds `mfa-challenge-terminal.ts` and its test), `apps/web/src/context/AuthContext.tsx` (two verify results only) and `apps/web/e2e/login-mfa-terminal.responsive.spec.ts`; this Work Item.; `apps/api/src/admin-finance/preview.supertest.spec.ts` (security review 09/12 P1-1: admin fixture session carries MFA assurance); `apps/api/src/carrier-performance/carrier-performance.supertest.spec.ts` (admin entitlements session fixture only); platform MFA fixtures only in `apps/api/src/admin-catalog/admin-catalog.supertest.spec.ts`, `apps/api/src/admin-catalog/catalog-draft.supertest.spec.ts`, `apps/api/src/admin-jobs/admin-jobs.supertest.spec.ts`, `apps/api/src/admin-jobs/outbox-command.supertest.spec.ts`, `apps/api/src/tracking-status-mapping/publish.supertest.spec.ts`, `apps/api/src/tracking-status-mapping/unmapped-queue.supertest.spec.ts`, `apps/api/src/audit-log/support-audit-log.supertest.spec.ts`, `apps/api/src/support-access/support-grant.supertest.spec.ts` |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-auth-05-b2-admin-mfa-reset` |
| Pull Request | `#440` (API and MFA screens, branch `feat/feat-auth-05`, merged). Slice B2 not yet opened; proposed title `[FEAT-AUTH-05] Admins reset another user's lost MFA from the users list`. |

## Business outcome

An active Ship Dễ user can protect their account with an authenticator-app second factor, complete the second-factor challenge during login, and use a one-time recovery code when the authenticator is unavailable. Owners and finance users cannot enter the tenant application until MFA enrollment is complete. An authorized tenant administrator can reset another user's lost factor without learning its secret or recovery codes; the reset revokes the target user's sessions and leaves an immutable audit trail.

This closes the `FEAT-AUTH-05` catalog outcome — “Setup, verify, recovery and admin reset” — and completes the MFA portion of `AC-AUTH-01`. It also establishes an authentication-assurance signal that later sensitive operations can require without inventing a second MFA mechanism.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-AUTH-05`: “MFA — Setup, verify, recovery and admin reset.”
- `docs/product-spec/docs/02-business/USE-CASES.md` — `UC-AUTH-01` main and alternative flows: successful login creates a scoped session; MFA challenge is an explicit alternative; invalid credentials and lockout are failures; success/failure metadata is audited without password or OTP.
- `docs/product-spec/docs/03-ux/SCREEN-SPECIFICATIONS.md` — `SCR-AUTH-01`: login includes an MFA challenge and recovery code; the shared screen contract requires loading, empty, validation, recoverable error, forbidden, submit lock, permission-aware controls and recovery behavior.
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — “Manage users/roles” grants Owner full access and Ops manager/Ship Dễ operator only scoped access; backend authorization is authoritative; sensitive actions require a fresh session or step-up authentication when configured.
- `docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md` — MFA/step-up is required for owners, finance and sensitive operations; OTP/auth routes are rate-limited; credentials are encrypted at rest; password, OTP and token values are prohibited from logs; security/audit events are immutable.
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — `/auth` owns MFA and login; `/me` owns user preferences; `/sessions` owns sessions; `/users` owns user administration; bearer identity and tenant membership are server-derived; APIs use the canonical error envelope.
- `docs/product-spec/docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md` — `VALIDATION_ERROR`, `FORBIDDEN`, `CONFLICT` and `RATE_LIMITED` semantics; same-state conflicts must be refetched rather than silently overwritten.
- `docs/product-spec/docs/04-data/DATA-DICTIONARY.md` — `User`, `Membership` and `UserSession` identity boundaries; restricted credentials must not be exposed; tenant identity is never inferred from a client payload.
- `docs/product-spec/docs/04-data/DOMAIN-MODEL-ERD.md` — identity aggregate contains `User`, `Membership`, `Role`, `Permission` and `UserSession`; business tables carry tenant and actor metadata where meaningful; timestamps are UTC.
- `docs/product-spec/docs/08-testing/ACCEPTANCE-AND-E2E.md` — `AC-AUTH-01`: only after login and MFA succeed may an active verified user enter authorized tenant/scope; failed attempts are rate-limited and audited; `E2E-10` requires cross-tenant attacks to fail without metadata leakage.
- `docs/product-spec/docs/07-ai-build/DEFINITION-OF-READY-DONE.md` — frontend/backend connection, migration, authorization, state coverage, audit, unit/integration/E2E evidence, contract/docs sync, accessibility and clean-checkout gates.
- `docs/product-spec/docs/07-ai-build/TECH-STACK-REPOSITORY.md` — NestJS/Prisma API, Next.js web, shared OpenAPI-generated contracts, server-authoritative state transitions, tenant-scoped repositories and Vitest/Supertest/Playwright evidence.
- `docs/product-spec/contracts/openapi.yaml` — `AuthResponse.status` already reserves `MFA_REQUIRED`; `/auth/login` and `/auth/login/otp/verify` are the two primary-login paths that must return an MFA challenge instead of a session for an enrolled user.
- `docs/product-spec/work-items/FEAT-AUTH-03.md` — merged login decisions establish real `device_sessions`, signed access tokens, generic invalid-credential responses, configured OTP login and the reserved `MFA_REQUIRED` response. This Work Item extends that contract; it does not create a parallel login/session design.

The implementation Pull Request must add the feature-specific traceability identifiers that the approved aggregate sources do not yet contain: `UC-AUTH-03` (enroll and use MFA), `BR-AUTH-14..19`, `SCR-AUTH-03` (`/settings/security`), `API-AUTH-MFA-*`, `ENT-MFA-FACTOR`, `ENT-MFA-RECOVERY-CODE`, `ENT-MFA-CHALLENGE`, and `AC-AUTH-05`. Those additions are part of this Work Item and must preserve the behavior specified below.

## Preconditions and dependencies

- The register's declared dependency `TASK-FOUND-04` is merged. It supplies OpenAPI generation/drift checks, test infrastructure and the repository quality gates.
- `FEAT-AUTH-01` is present on `origin/main` and supplies active/verified users, password re-authentication, verification delivery patterns, rate limiting and immutable auth audit behavior.
- `FEAT-AUTH-03` is present on `origin/main` and supplies password/configured-OTP primary login, `MFA_REQUIRED` in `AuthResponse`, signed tokens and persisted device sessions. MFA must extend these paths and must not issue a full session before the second factor succeeds.
- `FEAT-AUTH-06` is a merged prerequisite. This Work Item must reuse the session-module target-session revocation helper. `FEAT-AUTH-04` is not a prerequisite. It must not build password recovery or the session-management UI.
- No external carrier, email, SMS or payment capability is involved. Authenticator-app TOTP and locally generated recovery codes are deterministic and testable without a third-party provider.

## Author boundary

`GEMINI` is required because this is a high-risk authentication and authorization change spanning secret storage, login state, session issuance/revocation, tenant-scoped administration, UI, API contracts, migrations and security tests. It is prohibited work for `9ROUTER` under `AGENTS.md`.

The author must stay within the allowed paths and the decisions in this Work Item. Any proposal to add SMS/email as the second factor, let a trusted device bypass MFA, weaken the owner/finance requirement, expose the TOTP seed/recovery codes after initial display, permit cross-tenant or self-admin reset, or issue a tenant session before successful MFA is a consequential security/product change and requires human approval before implementation continues.

## In scope

- Authenticator-app TOTP enrollment for an authenticated, active user after fresh primary re-authentication.
- A setup transaction that returns an `otpauth://` provisioning URI and manual key once, stores the seed encrypted at rest, remains `PENDING`, and expires if not verified.
- Verification of setup with a current TOTP before the factor becomes `ACTIVE`; failed/expired verification never activates the factor.
- Atomic generation of exactly 10 high-entropy, single-use recovery codes upon activation; plaintext codes are displayed once and only non-reversible verifiers are stored.
- Login integration for both password and configured-OTP primary login: an enrolled user receives `MFA_REQUIRED` plus an opaque, short-lived, single-purpose challenge instead of an access token/device session; successful TOTP or recovery-code verification then creates the normal scoped session.
- Mandatory MFA enrollment for active `OWNER` role users. After successful primary login, a required-but-unenrolled user receives `MFA_ENROLLMENT_REQUIRED` and a setup-only token; the token authorizes only setup/status/logout endpoints and never tenant data. Other roles may enroll voluntarily. (Note: `FINANCE` will also become mandatory when `FEAT-RBAC-01` introduces that role.)
- Self-service MFA status and recovery-code regeneration under `/settings/security`. Regeneration requires fresh primary re-authentication plus a current TOTP, atomically invalidates all old unused recovery codes, and displays the replacement set once.
- Tenant-scoped admin reset of another user's MFA by an `OWNER` or a manager who currently has delegated `Manage users/roles` permission over the target. The actor must have completed MFA in the current fresh session. The endpoint must reject self-reset, cross-tenant targets, insufficient scope and a target that has no active/pending factor.
- Admin reset atomically disables/deletes the target factor material, invalidates pending MFA challenges and all recovery codes, revokes all target device sessions, records actor/target/reason/correlation ID, and leaves the target subject to mandatory enrollment on next login when their role requires it.
- Security events and metrics for setup started/completed/expired, challenge success/failure/rate limit, recovery-code use/regeneration and admin reset. No event/log/error/snapshot contains the TOTP seed, provisioning URI, raw TOTP, raw recovery code or access/setup/challenge token.
- OpenAPI/generated-contract, Prisma migration, data dictionary, business rule, use case, screen, traceability and acceptance documentation updates.
- Unit, API integration, component/accessibility and Playwright E2E evidence for the complete matrix below.

## Out of scope

- Password reset (`FEAT-AUTH-04`) and general session listing, refresh, logout-all or device-management UI (`FEAT-AUTH-06`).
- Admin reset UI (`SCR-USR-01`), which is deferred to `FEAT-USR-01`.
- SMS, email, push, passkey/WebAuthn, hardware-key or biometric second factors.
- Trusted-device MFA bypass. `remember_device` may affect the primary session only; every new login for an enrolled user requires MFA in this Work Item.
- Self-service disable/replace of an active factor. A user can regenerate recovery codes; a lost factor uses a recovery code to sign in and then an authorized administrator performs the audited reset.
- Ship Dễ support-operator reset without an active tenant-scoped, time-bound support grant (`FEAT-SEC-02`). No support bypass or global reset permission may be introduced here.
- Role/permission editor implementation (`FEAT-RBAC-01`/`FEAT-RBAC-02`), user lifecycle implementation (`FEAT-USR-02`), notification-center delivery (`FEAT-COM-09`) or policy UI for changing which roles require MFA.
- Retrofitting future finance/export/carrier commands with step-up checks. This Work Item exposes server-verifiable assurance (`mfa_verified_at`/assurance level) so each later sensitive-feature Work Item can enforce it.

## Business rules and edge cases

- `BR-AUTH-14 — Factor setup`: Only an authenticated `ACTIVE` user may start setup, and fresh primary re-authentication is required. Starting setup invalidates any older `PENDING` setup for that user but never replaces an `ACTIVE` factor. The TOTP seed is generated with a cryptographically secure RNG, encrypted at rest with a dedicated configured key, returned only during that setup response, and never returned by status/read endpoints.
- `BR-AUTH-15 — Activation`: A factor becomes `ACTIVE` only after a valid TOTP proves possession. Use interoperable TOTP defaults (6 digits, 30-second period) with a maximum verification window of one step before/current/one step after. A time step already accepted for the same factor cannot be replayed. Setup expires after 10 minutes; expired setup must restart with a new seed.
- `BR-AUTH-16 — Login challenge`: A successful primary credential for a user with an active factor returns an opaque MFA challenge, not a session/access token. The challenge is hashed at rest, bound to user + primary-login transaction + intended tenant, expires after 5 minutes, is single-use and is consumed on success or after 5 failed attempts. At most 5 failures per user and 10 per source IP are allowed per 15 minutes; excess returns `RATE_LIMITED` with a retry hint. TOTP errors do not reveal whether the challenge, user or factor exists.
- `BR-AUTH-17 — Recovery codes`: Activation and regeneration create exactly 10 independent high-entropy codes. Plaintext is shown once; stored values are non-reversible verifiers. Matching and consumption occur atomically so concurrent use of one code creates at most one session. A consumed code cannot be replayed. Successful use returns the number of unused codes remaining and emits a security event; zero remaining codes never silently disables MFA.
- `BR-AUTH-18 — Required roles and assurance`: `OWNER` users require an active factor before tenant access. An unenrolled required user may authenticate only into the bounded setup flow. A session created after MFA carries a server-verifiable `mfa_verified_at` and `auth_assurance=MFA`; client claims alone never satisfy step-up. Suspending/disabling the user or resetting the factor invalidates outstanding MFA challenges and blocks session issuance.
- `BR-AUTH-19 — Admin reset`: Reset is a tenant-scoped, high-risk command. The actor must be a different user, hold current manage-users permission over the target, have an MFA-verified fresh session, and provide a non-blank reason. Reset is atomic and idempotent for the same request key: it removes usable factor/recovery/challenge material, revokes every target session, records immutable before/after state without secrets, and returns only sanitized status. A repeated request with the same key returns the original result; a different request with the same key returns `IDEMPOTENCY_CONFLICT`.
- Concurrent setup verification accepts only one activation; the loser receives `CONFLICT` and no second recovery-code set.
- Concurrent recovery-code submissions consume the code once and issue at most one session.
- TOTP verification uses server time. A clock outside the accepted window returns an actionable invalid-code error without disclosing skew; no wider fallback window is permitted.
- An active factor's seed and codes are never exposed by GET, admin reset, database fixture, logs, errors, audit payloads, screenshots or test snapshots.
- A challenge issued before admin reset, suspension, disablement or factor replacement fails closed even if its TOTP is otherwise valid.
- Tenant/resource lookup for admin reset returns the repository's non-leaking forbidden/not-found behavior; changing a target UUID must never disclose another tenant's user or MFA status.

## UI states

`SCR-AUTH-03` at `/settings/security` and the MFA portion of `SCR-AUTH-01` must satisfy the shared screen and accessibility contracts.

- **Loading:** status/setup/regeneration/reset requests use skeletons or inline progress; each command locks its submit control and prevents duplicate submission.
- **Empty/not enrolled:** security settings explains MFA, role requirement and the primary action. Required-role users in the bounded setup flow cannot navigate into tenant application screens.
- **Setup:** show QR plus manual key, issuer/account label, verification field, expiration hint and restart action. The seed is not recoverable after leaving; navigation warns that returning starts a new setup.
- **Validation:** empty/malformed TOTP, recovery code and admin reason render field errors from the canonical envelope; screen-reader focus moves to the error summary.
- **MFA challenge:** after primary login, show TOTP input, recovery-code alternative and return-to-login action. It must not briefly route/render the tenant dashboard before verification.
- **Recovery:** recovery-code input is explicitly one-time; success reports remaining-code count without showing stored codes. Invalid/used codes share a non-enumerating error shape.
- **Success:** activation/regeneration shows all 10 codes exactly once with copy/download acknowledgment and a required “I saved these codes” confirmation before leaving. Subsequent visits show only active status and remaining count.
- **Expired:** expired setup/challenge explains that no session/factor change occurred and offers a safe restart from primary authentication.
- **Rate limited:** show retry timing and preserve only non-secret input; clear TOTP/recovery-code fields.
- **Error/recovery:** network/server errors state whether the command committed. Refetch status before offering setup/regenerate again; never guess success.
- **Forbidden/not found:** direct calls for admin reset are rejected server-side. Cross-tenant/not-found responses do not render target metadata.
- **Responsive/accessibility:** setup, challenge and code-save flows work at mobile width; QR has a labeled manual-key alternative; inputs have programmatic labels, visible focus, live async announcements and no color-only status.

## API, event and data impact

### API and contracts

- Extend `POST /auth/login` and `POST /auth/login/otp/verify`: enrolled users return `200 AuthResponse(status=MFA_REQUIRED, challenge_id, expires_in)` without `access_token`, `user`, `merchant` or a persisted device session. Required-but-unenrolled users return a `403` error envelope with code `MFA_ENROLLMENT_REQUIRED` containing a setup-only `access_token` and its `expires_in` (10 minutes).
- `GET /auth/mfa/status` — authenticated or setup-token query returning `NOT_ENROLLED`, `PENDING` or `ACTIVE`, `required`, and recovery-code count only; never seed/code material.
- `POST /auth/mfa/setup` — fresh primary re-authentication; returns one-time provisioning URI/manual key and setup expiry.
- `POST /auth/mfa/setup/verify` — TOTP activation; returns the one-time 10-code set and MFA-authenticated session (or upgrades the bounded setup context).
- `POST /auth/mfa/challenge/verify` — opaque challenge + TOTP; consumes challenge and creates the same `AuthResponse(status=AUTHENTICATED)`/device session shape as `FEAT-AUTH-03`.
- `POST /auth/mfa/recovery/verify` — opaque challenge + recovery code; atomically consumes both as applicable and creates the same authenticated session plus `recovery_codes_remaining`.
- `POST /auth/mfa/recovery-codes/regenerate` — authenticated active session, fresh primary re-authentication and current TOTP; invalidates old codes and returns replacement plaintext once.
- `POST /users/{user_id}/mfa/reset` — authenticated admin command with `Idempotency-Key`, reason and target path ID; returns sanitized reset/session-revocation counts and correlation ID.
- Add documented errors: `MFA_ENROLLMENT_REQUIRED`, `MFA_ALREADY_ENABLED`, `MFA_SETUP_EXPIRED`, `MFA_CHALLENGE_INVALID`, `MFA_CHALLENGE_EXPIRED`, `MFA_CODE_INVALID`, `MFA_RECOVERY_CODE_INVALID`, `MFA_FRESH_AUTH_REQUIRED`, alongside existing `VALIDATION_ERROR`, `FORBIDDEN`, `CONFLICT` and `RATE_LIMITED`.
- All new operations and schemas are added to `docs/product-spec/contracts/openapi.yaml`, generated into `packages/contracts`, and proven drift-free by `pnpm contract:check`.

### Data and events

- Add `MfaFactor`: user ID (unique active factor per user), tenant/merchant binding where required by repository convention, type `TOTP`, encrypted-secret ciphertext/key-version metadata, status `PENDING|ACTIVE|RESET`, setup expiry, activated/reset timestamps, last accepted TOTP step, created/updated actor and timestamps. Never persist the raw provisioning URI.
- Add `MfaRecoveryCode`: factor ID, non-reversible verifier, created/consumed timestamps and consuming correlation/session reference. No plaintext column.
- Add `MfaChallenge`: hashed opaque token, user/tenant, primary-login transaction reference, purpose, expiry, failed-attempt count, consumed/invalidated timestamp and correlation metadata. Raw challenge token is never stored.
- Extend `DeviceSession` or its canonical session metadata with `mfa_verified_at` and authentication assurance. Existing non-MFA sessions remain distinguishable and cannot be treated as stepped up.
- Add forward-only Prisma migration and deterministic seed/test fixtures containing encrypted test factor material and hashed recovery codes only. Migration rollback/forward notes must explain key availability and fail closed when the MFA encryption key is absent in production.
- Add immutable events: `AUTH_MFA_SETUP_STARTED`, `AUTH_MFA_SETUP_COMPLETED`, `AUTH_MFA_SETUP_EXPIRED`, `AUTH_MFA_CHALLENGE_SUCCEEDED`, `AUTH_MFA_CHALLENGE_FAILED`, `AUTH_MFA_RATE_LIMITED`, `AUTH_MFA_RECOVERY_USED`, `AUTH_MFA_RECOVERY_REGENERATED`, `AUTH_MFA_ADMIN_RESET`. Event payloads contain actor/target IDs, tenant, outcome, reason where required and correlation ID, never secrets/codes.
- Existing users are not silently marked enrolled. Owners/finance become setup-required at their next primary login; other roles retain normal login until voluntarily enrolled. No existing public request shape is removed; contract changes are additive except that successful primary login may now return the already-reserved `MFA_REQUIRED` status.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-AUTH-05-01` | Active user freshly re-authenticates and starts setup | Pending factor with encrypted seed and 10-minute expiry; QR/manual key returned once; logs/audit/database contain no plaintext seed or URI | Unit + Supertest + secret/log assertion |
| `AC-AUTH-05-02` | User verifies setup with valid current TOTP | Exactly one active factor and 10 one-time recovery codes are created atomically; authenticated MFA session has assurance metadata | Supertest integration test |
| `AC-AUTH-05-03` | Setup verification uses invalid, replayed-step or expired TOTP/setup | Activation fails closed; no recovery codes/session; replayed accepted time step is rejected | Unit clock-vector tests + Supertest |
| `AC-AUTH-05-04` | Two setup-verification requests race | One activation/code set succeeds; the other returns `CONFLICT`; one active factor exists | Concurrent database integration test |
| `AC-AUTH-05-05` | Enrolled user completes correct password login | Response is `MFA_REQUIRED` only; no access token or device session exists yet | Supertest + database assertion |
| `AC-AUTH-05-06` | Enrolled user completes configured-OTP primary login | Same `MFA_REQUIRED` behavior; primary OTP does not count as MFA | Supertest integration test |
| `AC-AUTH-05-07` | Valid TOTP verifies an unexpired MFA challenge | Challenge consumed once; one normal scoped device session issued with `auth_assurance=MFA` and `mfa_verified_at` | Supertest + token/session assertion |
| `AC-AUTH-05-08` | Challenge is expired, already consumed, invalidated or reaches five failures | No session; non-enumerating canonical error; rate limit/retry hint and audit are correct | Unit + Supertest |
| `AC-AUTH-05-09` | Valid unused recovery code verifies a challenge | Code consumed atomically, one session issued, remaining count returned, security event recorded without code | Supertest + database/log assertion |
| `AC-AUTH-05-10` | Same recovery code is submitted concurrently or replayed | At most one request/session succeeds; other request gets the same invalid-code shape | Concurrent integration test |
| `AC-AUTH-05-11` | Active user regenerates codes with fresh primary auth + current TOTP | Old unused codes fail; exactly 10 new codes display once; later status returns count only | Supertest + Playwright screenshot |
| `AC-AUTH-05-12` | Owner without a factor finishes primary login | `MFA_ENROLLMENT_REQUIRED` error envelope with a setup-only token (10-minute expiry); setup-only token cannot call a tenant data route; successful setup yields MFA session | API integration + authorization test |
| `AC-AUTH-05-13` | Optional-role user without a factor logs in | Existing authenticated login behavior remains compatible; no forced enrollment | Regression integration test |
| `AC-AUTH-05-14` | Authorized, MFA-verified owner or delegated manager resets another in-scope user's factor with reason | Factor/challenges/codes invalidated, all target sessions revoked, idempotent result returned and immutable actor/target/reason audit recorded | Supertest + database assertions |
| `AC-AUTH-05-15` | Admin reset is self-targeted, cross-tenant, out-of-scope, lacks permission/fresh MFA, omits reason, or target has no active/pending factor | Request fails closed with non-leaking `FORBIDDEN`/`VALIDATION_ERROR`; no target state/session changes | Security integration matrix |
| `AC-AUTH-05-16` | Suspended/disabled/reset target uses a pre-existing MFA challenge | Challenge fails and no session is issued even with a valid TOTP | Supertest regression test |
| `AC-AUTH-05-17` | Setup, challenge, and recovery UI states are exercised | All specified loading, validation, success, expired, rate-limited, forbidden, and recovery states are distinct, responsive and keyboard/screen-reader usable | Component/axe + Playwright E2E + screenshots |
| `AC-AUTH-05-18` | Attacker inspects logs, errors, audit, snapshots and stored records | No plaintext seed, provisioning URI, TOTP, recovery code or raw challenge/setup token is present | Automated secret/redaction test + `pnpm security:secrets` |
| `AC-AUTH-05-19` | OpenAPI/docs/generated contracts are checked | Feature traceability IDs, rules/use case/screens/data and generated types agree with implementation; zero contract drift | `pnpm contract:check` + diff review |
| `AC-AUTH-05-20` | Existing auth suites run after MFA changes | Registration and non-MFA login behavior remains green; no fake session or client-only bypass is introduced | Full unit/integration/E2E regression logs |
| `AC-AUTH-05-21` | Different request with same Idempotency-Key for admin reset | Returns `IDEMPOTENCY_CONFLICT` | Supertest integration test |
| `AC-AUTH-05-22` | Target user logs in after admin reset | User is subject to mandatory re-enrollment (receives `MFA_ENROLLMENT_REQUIRED` if required role) | Supertest integration test |
| `AC-AUTH-05-23` | User consumes their final recovery code | 0 remaining returned; MFA remains active and challenge still required on next login | Supertest integration test |
| `AC-AUTH-05-24` | Same IP fails MFA challenge 10 times in 15 minutes | Returns `RATE_LIMITED` even across different users/challenges | Supertest integration test |

## Slice B2 — admin reset on SCR-USR-01

The admin reset API (`POST /users/{user_id}/mfa/reset`, AC-14/15/21) merged in #440 without a screen; the residual note deferred it to FEAT-USR-01, which merged without it. Slice B2 closes that gap on the existing users list. Base `5065caba`.

Decisions (Claude, 2026-12-02, Operator's standing authorization; the Operator may override):

- **B2.1 Placement.** An "Đặt lại MFA" action on each member row of SCR-USR-01, hidden for the signed-in user (the API refuses self-reset) and for rows whose id is not a UUID. A UUID here is any canonical 8-4-4-4-12 hex string in either case, as PostgreSQL and the API produce (seeded ids such as `b0000000-0000-0000-0000-000000000002` carry no RFC 4122 version or variant). The tab already limits the members view to OWNER and OPS_CSKH; the API stays authoritative.
- **B2.2 Frozen command.** Submitting fixes the NFC-normalized, trimmed reason (1–500 code points), a random `Idempotency-Key` and a client request id. A lost answer, a 5xx or a response that fails the strict schema leaves the reset *uncertain*: the fields lock and the only action resends exactly that command, so the API replays the first result instead of resetting twice or answering 409. A 400, 404 or 409 settles with nothing changed, and the next submit gets a new key.
- **B2.3 Strict response.** 200 only, with exactly `{data, meta}`; `data` exactly `target_user_id` (UUID, equal to the requested user ignoring hex case), `reset: true`, a non-negative integer `revoked_sessions_count` and a string `message` that is never shown; `meta` exactly `{correlation_id}`.
- **B2.4 Status first.** The failure kind comes from the status before the body is read (400 rejected, 401 signed out, 403 forbidden, 404 not found, 409 conflict, anything else uncertain); the body only refines 403 `MFA_FRESH_AUTH_REQUIRED`. Copy is client-owned Vietnamese; server text is never shown. The lookup code is `meta.correlation_id`, then the `x-correlation-id` header, then the client request id.
- **B2.5 401 and 403.** A 401 calls `useAuth().logout()` and then offers sign-in. A 403 locks every reset action for the session, also when it arrives after the dialog closed; a 403 after an uncertain send keeps that send uncertain.
- **B2.6 Session bound.** All reset state belongs to the current token. A token change aborts in-flight requests and drops their answers. Enter or a second click while a request is pending sends nothing.

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-AUTH-05-25` | B2. Owner resets another member from the users list with a reason, retries after a lost or malformed answer, and meets 400/404/409, a late 403, `MFA_FRESH_AUTH_REQUIRED`, a 401 and a session end while pending | Own row has no action; one request per command; retries resend the same key and reason; success names the user and the revoked-session count with the correlation ID; each failure shows client copy and a lookup code; 403 locks all rows; 401 signs out; answers after a session change are dropped | Playwright interactions over stubbed transport (`apps/web/e2e/admin-mfa-reset.interactions.spec.ts`) |

## Slice B3 — terminal MFA challenge recovery on SCR-AUTH-01 (web only)

Base `bf01756ff`. The existing auth API already answers a spent login challenge with `410 MFA_CHALLENGE_EXPIRED` (`auth.service.ts` `verifyChallenge` and `verifyRecovery`: expired, consumed, invalidated or five failed attempts, with the Vietnamese text "Mã thử thách xác thực đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại."). The API and OpenAPI are unchanged. The web matched only the legacy codes `CHALLENGE_EXPIRED`, `CHALLENGE_CONSUMED` and `CHALLENGE_INVALIDATED`, which the API never sends. A terminal 410 therefore fell through to a field error under the code input of a challenge that could never succeed, and the user stayed on a dead form.

Exact note (Claude, 2026-12-06, Operator's standing authorization; the Operator may override):

- **B3.1 Trace.** `AuthContext.verifyMfaChallenge` and `verifyMfaRecovery` (`POST /auth/mfa/challenge/verify` and `/auth/mfa/recovery/verify`) return `challengeTerminal: true` only for the exact pair HTTP status `410` and `error.code === 'MFA_CHALLENGE_EXPIRED'` (`isTerminalMfaChallenge` in `apps/web/src/components/auth/mfa-challenge-terminal.ts`). `LoginView.handleVerifyMfaChallenge` and `handleVerifyMfaRecovery` act on that flag. The status is read from the response, not inferred from the message.
- **B3.2 Terminal route.** `LoginView` returns to the existing `CREDENTIALS` sign-in state. It drops the challenge id and expiry, clears the TOTP code, the recovery code and the password, clears field errors, and keeps the non-secret account identifier. It adds no new route, mode or API call and does not retry the spent challenge. No session or token is stored.
- **B3.3 Feedback.** A client-owned Vietnamese notice (`data-testid="login-mfa-expired"`, `role="alert"`, `tabIndex={-1}`) states that the two-factor session expired and that no sign-in session was created, and asks the user to sign in again. The server text is never shown. Focus moves to the notice and the next Tab stop is the account field. The notice is cleared by the next submit or by leaving the screen.
- **B3.4 Preserved recoverable failures.** Unchanged: `MFA_CODE_INVALID`/`MFA_RECOVERY_CODE_INVALID` (400) stay a field error on the same form; `RATE_LIMITED` (429) keeps the retry hint on the same form; 5xx and network failures keep the challenge and the form. A `410` with any other code, and the legacy `CHALLENGE_*` branches, behave as before.
- **B3.5 Late answer.** The challenge id the form currently answers is held in a ref. A terminal answer for a challenge the user already left (back to sign-in, or a newer challenge) is ignored, so it cannot end a newer challenge. `handleBackToCredentials` abandons the active challenge.

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-AUTH-05-08` (web) / `AC-AUTH-05-17` | Challenge answered `410 MFA_CHALLENGE_EXPIRED` on the TOTP or recovery step; or answered 400 wrong code, 429 or 503 | 410: sign-in state with the focused localized alert, account kept, password and codes cleared, no token stored, one verify request, a new sign-in then gets a new challenge and succeeds. Others: challenge form kept, no terminal notice, the same challenge still accepts the right code | `apps/web/src/components/auth/mfa-challenge-terminal.test.ts` (benign unit regression over stubbed `fetch`) and `apps/web/e2e/login-mfa-terminal.responsive.spec.ts` at 1440×900 and 390×844 (keyboard-driven, no horizontal overflow, axe WCAG A/AA on the new state, screenshots) |

Verification (author, 2026-12-06, from `apps/web`; the controller owns builds and browsers, and runs these):

```text
bun src/components/auth/mfa-challenge-terminal.test.ts
HEAVY_SLOTS=3 bash C:/Users/gumac/AI/shipde-ops/_recovered-all/heavy.sh bun x playwright test e2e/login-mfa-terminal.responsive.spec.ts e2e/mfa.spec.ts --workers=1
```

- Expected RED on the base `bf01756ff`: the unit test fails at the first terminal assertion (`challengeTerminal` is undefined), and the spec's two 410 tests fail (the form stays on the challenge with a field error and `login-mfa-expired` never appears).
- The controller verified the in-process assertions, the production build, six serial Chromium scenarios and their Axe checks. It inspected the 1440×900 and 390×844 captures under `shipde-ops/shots/20261207-mfa-terminal/`.

## Defensive backend follow-up

Challenge issue and verification acquire the current tenant user and factor in a consistent order. A successful attempt commits the consumed challenge, session and audit before returning the token. Rejected attempts commit their counter and audit without producing a session. The Redis connection and commands used for the attempt budget have bounded deadlines and fail closed; a post-commit refund failure does not invalidate an already-issued session.

Administrator reset requires the current `iam:manage_users` grant, checks target scopes under the existing tenant grant lock, and requires a usable MFA-verified session within the 30-minute assurance window. The idempotency key is bound to the tenant, actor, target and reason. Audit fields use canonical UUID correlation IDs where valid, otherwise null, and redact authentication material.

The independent review checked the lock order, scope and session ceilings, idempotent replay, Redis deadlines and audit metadata. The two adjacent fixtures are limited to restoring the bulk test's Prisma facade and proving audit correlation handling. Local verification includes focused Bun regression tests and native PostgreSQL MFA reset and user lifecycle cases. The adapter timeout fixture runs locally and does not represent a live Redis deployment.

## WHERE (key files)

- `apps/web/src/components/auth/mfa-challenge-terminal.ts` — `isTerminalMfaChallenge`, localized title and notice (B3).
- `apps/web/src/context/AuthContext.tsx` — `challengeTerminal` on the two verify results (B3).
- `apps/web/src/components/auth/LoginView.tsx` — `restartAfterTerminalChallenge`, `login-mfa-expired` notice and focus, `activeChallengeRef` (B3).
- `apps/web/src/components/users/mfa-reset/mfa-reset-api.ts:86` — `postMfaReset`: status-first failure kind, strict `parseSuccess`, correlation fallback.
- `apps/web/src/components/users/mfa-reset/useAdminMfaReset.ts:48` — session-bound state, frozen-command `send`, 403 lock, 401 logout, abort on token change.
- `apps/web/src/components/users/mfa-reset/mfa-reset-command.ts:44` — `createMfaResetCommand` (reason rules, key, request id).
- `apps/web/src/components/users/mfa-reset/AdminMfaResetDialog.tsx` — dialog, locked fields, uncertain resend; `AdminMfaResetNotices.tsx` — sign-in, lock and success notices.
- `apps/web/src/components/UserManagementTab.tsx` — hook, notices, row action and dialog wiring.

## Verify & RED

### Account security status (AC-AUTH-05-17)

- Production Chromium reproduced an enabled MFA setup button on the original page after a signed-out 401 and a synthetic 403, at both 1440×900 and 390×844. The fixed page shows the sign-in or retry action and keeps the MFA controls hidden until status loads successfully.
- Eight Chromium cases passed against the fixed Next production build. At both widths an enrolled owner could regenerate codes by keyboard and acknowledge their receipt, and a staff member without MFA could open and cancel setup. The four refusal cases sent zero write requests. The run used synthetic sessions and transport responses, with zero Axe findings or horizontal document overflow in the captured states.

From `apps/web`: `pnpm test:interactions --workers=1` (admin MFA reset 7 + carrier catalog 17).

- RED (2026-12-02), each mutation reverted afterwards: retry builds a new command → the lost-or-malformed-answer test fails; a 403 ignored once the dialog closed → the late-403 test fails; body read before status → the late-403 and 401 tests fail; pending guard removed → the Enter-while-pending test fails; open schema (extra keys, other target) → the malformed-answer test fails; no abort on session end → the session-end test fails.
- GREEN: 24 passed, 0 failed, 0 skipped.
- Review round 1 P1 (2026-12-02): the UUID check required RFC 4122 version `[1-8]` and variant `[89ab]` nibbles, so seeded/PostgreSQL ids hid the action and valid 200s were rejected. The fixture's target user is now the seeded-style `b0000000-0000-0000-0000-000000000002` and one success echoes it upper-cased. RED on `b01ab958`: 7 of 7 admin MFA reset tests fail (the row action never appears). GREEN after accepting any canonical 8-4-4-4-12 hex UUID: 7 passed, 0 failed, 0 skipped.

### Enrollment instructions contrast

The unenrolled account security screen uses the shared muted text token for both explanatory paragraphs. The existing enrollment and challenge flow passed Chromium and axe at 1440×900 and 390×844. Hosted run 48269417693 recorded the original contrast failures.

## Verification commands

Run from a clean checkout on the implementation branch:

```text
pnpm install --prod --frozen-lockfile
pnpm install --frozen-lockfile
pnpm db:generate
pnpm contract:check
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm test:baseline
pnpm security:secrets
pnpm build
```

Feature-focused evidence must additionally include the repository's actual filtered commands for the new API auth unit/Supertest suites and the Playwright MFA journey; record the exact commands and results in the implementation PR rather than substituting manual claims.

- `node --test apps/api/src/auth/totp.util.spec.ts && python docs/product-spec/scripts/validate_docs.py`

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
| --- | --- | --- | --- |
| — | — | — | Not yet implemented; fresh independent review required after author evidence and green CI |

## Residual limitations

Slice B2 adds the `SCR-USR-01` admin reset UI that was deferred to `FEAT-USR-01`. Its browser evidence uses a stubbed transport; a live-API journey needs an MFA-verified owner fixture. The users list does not show whether a member has a factor, so resetting a member without one is answered by the API with 400 and shown as nothing changed. Alternative second-factor methods, trusted-device bypass, support-operator reset and enforcement on future sensitive domain operations are explicitly out of scope, not incomplete behavior in this Work Item. Mandatory MFA enrollment for the `FINANCE` role will be enforced when `FEAT-RBAC-01` introduces that role.

## Platform admin MFA verification (security review 09/12 P1-1)

A platform administrator can no longer sign in with a password alone. Password and OTP login look up the factor for shopless users too: an enrolled administrator gets the MFA challenge, and one without a factor gets the 10-minute setup-only token, which every admin route refuses. MFA factors and login challenges may now carry no shop, so a shopless administrator can enroll and verify. Admin routes behind `AdminAuthGuard` refuse a session that did not pass MFA with 403 `MFA_REQUIRED`, and the migration revokes platform-admin sessions that were opened with a password only. The security settings page names the platform-admin requirement and links back to the admin area. The session supertest proves the password-only refusal, setup-token refusal, `MFA_REQUIRED` on the overview, shops and finance routes, shopless enrollment, and the challenge; locally it ran against PostgreSQL without Redis, so the challenge-verify step (rate limited through Redis) runs in CI only. API and web typecheck, the auth/session suite, the admin shops, overview and finance supertests, and the contract drift check passed.

## Platform MFA guard and reset verification

SessionGuard refuses platform sessions without MFA assurance, including admin routes that use the shared session guard. A consumed password reset after setup began invalidates the pending platform MFA factor before it can issue a session. API and spec typechecks, Biome and nine targeted Supertest suites against PostgreSQL 16 passed. These cover session, branch activity, catalog, catalog drafts, admin jobs, outbox commands, tracking mapping publish, the unmapped tracking queue and support audit.
