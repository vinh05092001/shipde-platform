# FEAT-COM-10 — Email and OTP delivery

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-COM-10 |
| Feature ID | FEAT-COM-10 |
| Status | READY_FOR_CODEX |
| Delivery order | 419, S01, COM |
| Branch | feat/feat-com-10-email-otp-providers-0912 |
| Base SHA | 88ebccc076045a92853bf12cb486f1e45cfb5fca |
| Checkout | .worktrees/1209-pool-com10 |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L3 |
| Reuse Decision | IN_REPO |
| Allowed paths | `packages/config/src/{index,delivery,smtp}.ts`, `packages/contracts/src/index.ts`, `apps/api/src/auth/{auth.service,default-verification-adapter,default-verification-adapter.unit.spec,otp-channels,otp-channels.unit.spec,verification-provider.unit.spec,register-enumeration.unit.spec,admin-shops.unit.spec}.ts`, `apps/api/src/invitations/invitations.unit.spec.ts`, `apps/api/src/notifications/{delivery-config,smtp}.unit.spec.ts`, `apps/api/test-manifest/{020-auth-session,110-notifications}.txt`, `apps/worker/src/{main,app.module}.ts`, `apps/worker/src/notifications/notification-email.transport.ts`, `.env.example`, `infra/prod/README.md`, this Work Item, delivery register, feature catalog and traceability matrix |

## Source requirements

[FEAT-COM-09 D5](FEAT-COM-09.md) reserves real sending for a subsequent Work Item and defines the worker's durable attempt, retry and recovery states. [FEAT-AUTH-03 CD-5](FEAT-AUTH-03.md) requires verified destinations for login OTP. Owner research section 5 selects SES/Brevo SMTP and approved domestic OTP templates.

## Decisions

- **D1.** Both services consume one Node SMTP implementation through the existing shared workspace package. Require authenticated TLS with certificate validation. Keep the worker's submission ID in a message header for investigation. Record the final SMTP acceptance ID separately.
- **D2.** A definitive SMTP refusal follows COM-09's failed-attempt policy. A timeout, lost connection or missing provider receipt holds the attempt as UNKNOWN. The API adapter reports success only for an acknowledged submission.
- **D3.** Follow the configured OTP order for eligible destinations. Login may use another verified contact belonging to the same user. An account-verification OTP stays bound to its original destination. Email password resets and account-verification tokens use SMTP directly. ZNS uses the approved OTP template. D10 covers phone links.
- **D4.** Post one request per attempted phone channel. Fall through on missing configuration, an unavailable destination or explicit rejection. Stop on acceptance, timeout, ambiguous provider codes or an unreadable response. Use the approved ZNS template parameter `otp` and eSMS customer-care `SmsType=2`. [Zalo Open APIs](https://docs.zaloplatforms.com/open-apis) and [error codes](https://docs.zaloplatforms.com/docs/ZBS/bang-ma-loi) · [eSMS OTP API](https://developers.esms.vn/en/esms-api/send-sms-api/send-otp-customer-care-message) and [error codes](https://developers.esms.vn/en/esms-api/table-of-error-codes)
- **D5.** Real delivery plugs into the FEAT-AUTH-03 provider check from #1399. `VERIFICATION_DELIVERY_PROVIDER=smtp` selects the SMTP/ZNS/SMS adapter only when `NOTIFICATION_EMAIL_PROVIDER_MODE=smtp` and every SMTP setting is present. Otherwise the API starts, logs one error without values, and answers verification flows with `503 VERIFICATION_UNAVAILABLE`. The development stub is unchanged.
- **D6.** Every caller reads the adapter's `{ success }` result. Admin shop creation keeps `503 DELIVERY_FAILED` and invitations keep `502 DELIVERY_FAILED`. Forgot password, verification resend, OTP login and registration are anti-enumeration routes. Each one already answers identically for unknown accounts. A refused, ambiguous or thrown send therefore keeps the same public reply. The service logs the error class only. Forgot password writes `AUTH_FORGOT_PASSWORD_DELIVERY_FAILED` instead of `AUTH_FORGOT_PASSWORD_TOKEN_ISSUED`. Resend and OTP login record `delivered: false` in their audit row.
- **D7.** A phone recipient tries the phone channels first, in their configured relative order. ZNS then SMS applies when the order lists neither, including the `email` default. Email comes last and only for a login OTP to the same user's verified address. An email recipient follows the configured order. Reset links keep the #1398 format, which the web page strips after reading.

- **D8.** API startup validates the format of supplied SMTP settings. Missing settings disable verification delivery. Its factory logs one error naming the fields to configure. Production workers in SMTP mode still require all seven fields at startup.
- **D9.** Registration, verification resend, forgot password and login OTP persist tokens and charge rate limits before returning their existing generic replies. Provider I/O starts on the next event-loop turn. The service records the eventual adapter result in the delivery audit, including `delivered: false` on refusal or exception. Registration records an outcome per matching contact. Dispatch is in-process and can be lost on process exit. The existing resend or request flow can issue a new token.
- **D10.** A phone invitation, password setup/reset or existing-owner notice sends its full link in an eSMS customer-care message to the matching phone. These purposes have no configured ZNS link template. The ZNS OTP template stays exclusive to codes. Invitation dispatch and admin setup still await a receipt. On admin setup failure, retrying the same shop issues another setup link for the committed owner.
- **D11.** An email login tries the configured OTP order, appending the primary email as fallback if omitted. Only a verified alternate contact can receive a login OTP. Account verification stays bound to its requested contact.

## Allowed paths

The Control table lists the author boundary. The public API, database schema and worker retry policy keep their existing contracts.

## Acceptance criteria

| ID | Observable outcome | Evidence |
|---|---|---|
| AC-COM-10-01 | Production workers reject incomplete SMTP settings. Both services reject malformed settings by field name. | delivery-config.unit.spec.ts |
| AC-COM-10-02 | Authenticated STARTTLS and implicit TLS submit mail and return the provider ID. Auth refusal fails and a timeout or missing ID yields UNKNOWN. | smtp.unit.spec.ts |
| AC-COM-10-03 | Notifications, verification, password reset and email OTP use the shared SMTP client. | Worker and API bindings, otp-channels.unit.spec.ts |
| AC-COM-10-04 | Configured ZNS/SMS send the approved OTP payload. Definite failure permits the next eligible channel, while ambiguity stops delivery. | otp-channels.unit.spec.ts |
| AC-COM-10-05 | Delivery logs exclude full recipients, tokens, OTPs and SMTP credentials. | default-verification-adapter.unit.spec.ts, delivery-config.unit.spec.ts |
| AC-COM-10-06 | `smtp` is selected only with complete SMTP settings. Otherwise the API fails closed with 503 and the adapter reports success only for an acknowledged submission. | verification-provider.unit.spec.ts |
| AC-COM-10-07 | Forgot password and resend keep their public reply when delivery fails and audit the failure. | verification-provider.unit.spec.ts |
| AC-COM-10-08 | Phone recipients use ZNS then SMS before any email fallback, including under the default order. | otp-channels.unit.spec.ts |
| AC-COM-10-09 | Production API validation accepts an omitted SMTP field. The factory logs one field-name diagnostic and verification becomes unavailable. | delivery-config.unit.spec.ts, verification-provider.unit.spec.ts |
| AC-COM-10-10 | The four public auth routes return independently of provider latency. Eventual outcomes are audited. | verification-provider.unit.spec.ts, register-enumeration.unit.spec.ts |
| AC-COM-10-11 | A phone-only invitation reaches PENDING with an SMS acceptance link. A refused phone setup link can be retried for the same shop and owner. | invitations.unit.spec.ts AC-USR-01-02, admin-shops.unit.spec.ts AC-ADMIN-06 and Finding 5 |
| AC-COM-10-12 | Email login with SMS first uses the verified phone. Phone login and verification keep their OTP-only rules. | otp-channels.unit.spec.ts |

## WHERE

- `apps/worker/src/notifications/notification-email.transport.ts:31` binds COM-09 delivery to SMTP.
- `apps/api/src/auth/default-verification-adapter.ts:1` binds verification delivery to the API.

## Verify & RED

`bun test apps/api/src/notifications/delivery-config.unit.spec.ts` failed all three cases on the baseline. Production accepted incomplete SMTP configuration, invalid settings passed validation and structured logs exposed sensitive metadata.

## Verification

Build the config and contracts workspaces. In `apps/api`, run both `bunx tsgo --noEmit -p tsconfig.json` and `bunx tsgo --noEmit -p tsconfig.spec.json`, the manifest entries for the four focused specs, and `bunx oxlint`. Run `python docs/product-spec/scripts/validate_docs.py`, `bun scripts/verify-formatting.ts` and the strict Work Item validator from the root. Protocol tests use in-memory sockets and HTTP responses. Live delivery requires provider credentials and approved sender identities.

Local verification on 2026-12-09 passed both API type checks, the worker type check, 15 API cases across four focused specs, two existing worker cases, API lint, formatting, documentation and strict Work Item validation. The OpenAPI compatibility check passed for all 294 endpoints. The staged secret scan reported zero findings.

### Second review repair

| Decision | RED on `58bcd2483` | GREEN on the repair |
|---|---|---|
| D8 | Production validation threw on an omitted SMTP field before provider selection. The factory-only check also missed the field name in its diagnostic. | All seven omissions passed API validation, selected the unavailable adapter and logged the missing field once. Production worker validation rejected each omission. |
| D9 | The provider started before the reply on forgot password, resend, login OTP and all three phone registration branches. | With the provider receipt held open, each route returned first. Tests checked the eventual audit, including refused and thrown sends. |
| D10 | The provider returned `NOT_CONFIGURED` for phone invitation, password reset/setup and existing-owner links. | Captured eSMS bodies contained the full link. AC-USR-01-02 reached PENDING. AC-ADMIN-06 retried a refused SMS, matched the new token to its stored hash and retained one owner and one shop. The existing Finding 5 retry test passed. |
| D11 | Email login selected SMTP ahead of the configured SMS channel. | The verified phone received the OTP with `OTP_CHANNEL_ORDER=sms`. |

The focused RED run had 12 failures across four specs. From `apps/api`, Bun passed all 146 auth, TOTP and SMTP/config cases and all 129 invitation cases, including the Prisma diff against local PostgreSQL. Both API `tsgo` projects, worker and config type checks, API oxlint, two worker notification tests, documentation, strict Work Item validation, formatting and the 294-endpoint OpenAPI check passed. The config package has no package-local test files. Its delivery validation tests live in the API notification suite. Provider receipts were simulated locally.
