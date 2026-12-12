# FEAT-CAR-ONB-G4 — Kết nối cửa hàng GHN hiện có bằng OTP

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-ONB-G4 |
| Feature ID | N/A |
| Status | BLOCKED |
| Delivery order | 435 |
| Dependencies | FEAT-CAR-02, FEAT-CAR-04, FEAT-CAR-10 |
| Assigned author | Codex, operator-assigned implementation |
| Difficulty | L4 |
| Risk | HIGH |
| Reuse Decision | IN_REPO |
| Branch | feat/1211-car-onb-g4 |
| Base | f1d321cf961d8ef55a664ad8c4146ec17e2d6b75 |
| G4b checkout / base | `feat/1212-car-onb-g4b` / `9d18c57a1b36ff6c65c3b0c49adb0f23fb274c0e` |
| Allowed paths | apps/api/src/{carrier-accounts,carrier-credentials,ghn,platform-settings}, apps/api/src/body-parsers.ts, apps/api/test-manifest, apps/web/src/features/carriers/accounts, apps/web/src/tests, apps/web/e2e, packages/config, prisma, OpenAPI, packages/contracts, this Work Item and delivery register |
| Reviewer | Independent cross-family reviewer |

## Business outcome

A signed-in shop operator with connect permission can ask GHN to send the owner's phone an OTP and link an existing GHN shop. The platform uses its own environment-specific credential and the verified customer's ShopId. Affiliate approval and configured partner credentials are prerequisites to enable this in production. New-store creation is outside G4.

## Source references

- DEC-002, FEAT-CAR-02 and FEAT-CAR-04 govern account ownership, scope and connection evidence.
- Operator G4 assignment and SPEC-CARRIER-ONBOARDING.md, section G4. GHN Affiliate Get OTP and Add Staff to Shop by OTP define the external commands.
- codex-rs-carrier-link.md, Owner sequence and Tenant isolation. The assignment accepts an owner-entered numeric ShopId, frozen at OTP send. Partner-wide visibility alone cannot establish tenant ownership after an uncertain mutation.

## WHERE

- apps/api/src/ghn/ghn-client.ts:39
- apps/api/src/carrier-accounts/carrier-account-scope.ts:113
- apps/api/src/ghn/ghn-credentials.ts:23
- apps/web/src/features/carriers/accounts/ConnectAccountDialog.tsx:1

## Acceptance matrix

| AC | Observable behavior | Evidence |
|---|---|---|
| 1 | Partner send preserves leading zero, carrier TTL, partner header context and customer body ShopId. Known refusals and ambiguous writes are distinct. | Bun client unit fixtures |
| 2 | Missing config or disabled flag returns 503. Shop, actor and warehouse authority are checked on both commands. | Supertest |
| 3 | Cooldown survives errors, verification expires at carrier TTL, at most five attempts can dispatch. Audit contains no phone or OTP. | Integration |
| 4 | Definitive owner grant and exact-shop probe create a partner reference. An ambiguous dispatch enters reconciliation and cannot replay the affiliate mutation. | Integration |
| 5 | Operational credential resolution uses the linked customer's shop context and existing capability gates. | Unit |
| 6 | Available GHN OTP tab supports send, expiry, verify, refusal, result and unlink help. | Web unit and mocked Playwright |

## Verify & RED

`bun test ./apps/api/src/ghn/ghn-affiliate.unit.spec.ts` failed on missing module before implementation and then passed all three transport tests.

## Verification commands and results

- Applied the migration chain to a fresh, isolated PostgreSQL 16 database using Bun and Prisma.
- API: 31 GHN transport, credential and PostgreSQL Supertests passed. Another 25 existing carrier-account, probe and connect regression tests passed. App and spec typechecks passed.
- Web: the OTP unit test and existing carrier-account assertions passed. Chromium passed 29 OTP and token-dialog interaction tests, including the 360px keyboard path and mobile expiry/resend.
- API and web app lint passed. OpenAPI regeneration and drift check passed. Native Gitleaks 8.24.0 reported zero findings.
- Desktop (1440×900) and mobile (390×844) rendered the OTP form without horizontal overflow. Carrier transport was mocked. No real SMS, staff grant, commercial entitlement or partner production approval was tested.

## Recovery and release conditions

A confirmed grant creates an observe-only account and uses the durable connection-test queue. An ambiguous grant runs the exact-shop lookup. Automatic recovery requires independent SHOP_ACCESS evidence for the same tenant, warehouse and store on a current shop-owned credential, predating the attempt, plus a fresh successful probe with that same credential. A first-time grant with ambiguous evidence stays in reconciliation for carrier confirmation. Rechecking never submits a second staff-add request. The feature defaults off.

Before the API/UI split, the staged slice added 2,189 lines excluding OpenAPI and the generated contract. The combined commit was held for the split below. A direct Biome format check with a 2 MiB limit checked all 29 changed TypeScript files successfully.

## Split and enablement gates (Claude, 2026-12-11)

- This PR is the API slice only. The web OTP form (GhnOtpForm, GhnLinkMethods, ConnectScopeSummary, dialog wiring, interaction spec) is held as a patch and lands with the FEAT-CAR-ONB-G1 connect wizard to avoid two rewrites of `ConnectAccountDialog.tsx`.
- **G4b enablement gate satisfied.** Before reserving an OTP or calling GHN, the API returns 409 `CARRIER_STORE_ALREADY_LINKED` for another merchant’s active GHN partner binding with the same environment and customer ShopId. The owning merchant can re-link within the existing alias, account-limit and SMS cooldown rules.
- Availability, send and verify read `ghn_otp_linking` and the environment’s partner pair through G3. Saved false and cleared credentials take precedence. With no saved setting, the canonical `GHN_{SANDBOX,PRODUCTION}_PARTNER_{TOKEN,SHOP_ID}` pairs take precedence over legacy suffix names, including sandbox’s `STAGING` alias. Connection tests, quotes, stations and shipment creation resolve the current token for the stored partner reference and use the customer ShopId.
- GHN affiliate approval, the partner token and live SMS are not exercised; all carrier calls are fixtures.

## G4b verification

- Before the guard, the PostgreSQL Supertest received 200 for another merchant’s active binding. It now verifies the Vietnamese 409, zero SMS calls, zero pending challenges and an accepted OTP request for the owner. Separate requests cover a different environment, revoked accounts and shop-owned credentials.
- Focused `bun test` runs passed 61 API tests, including the five GHN link Supertests on an isolated PostgreSQL 16 database. The partner unit test exercises token rotation and refuses a changed partner ShopId.
- API and web typechecks and lint, OpenAPI regeneration and drift checks, two web carrier-account unit suites, three mocked Chromium platform-settings interactions, formatting and the secret scan passed.
