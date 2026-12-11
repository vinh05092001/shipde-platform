# FEAT-CAR-ONB-G1 — Kết nối hãng không cần IT

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-ONB-G1 |
| Feature ID | N/A (child slice G1) |
| Status | READY_FOR_CODEX |
| Delivery order | 438 |
| Dependencies | FEAT-CAR-02; FEAT-CAR-04; FEAT-CAR-11 |
| Assigned author | Codex |
| Difficulty | L3 |
| Reuse Decision | IN_REPO |
| Risk | MEDIUM |
| Allowed paths | apps/web/src/features/carriers/accounts/** and carrier-launch.ts, apps/web/src/tests/carrier-accounts.test.ts and carrier-launch.test.tsx, apps/web/e2e/carrier-accounts* and carrier-connect-wizard*, apps/api/src/carrier-accounts/connect-result.ts and connection-test controller/service and connect-consumer Supertest, OpenAPI and generated types, this Work Item and its register row |
| Reviewer | Codex — fresh independent task |
| Branch | feat/feat-car-onb-g1-connect-wizard |

## Scope and acceptance

SCR-CAR-01: a shop owner can connect GHN or GHTK without IT. Source: operator G1 request 2026-12-11, FEAT-CAR-02 D3/D4/B2/B4, FEAT-CAR-04 A2/D9 and FEAT-CAR-11 authentication-only GHTK evidence. Base `f1d321cf961d8ef55a664ad8c4146ec17e2d6b75`.

| AC | Expected outcome | Evidence |
|---|---|---|
| G1-01 | Choose GHN or GHTK; see vendor help and token-only inputs; Viettel Post and J&T are disabled. | Chromium at 390 px |
| G1-02 | Show the chosen environment before submit. Default to Thực tế in G1 as directed by the operator; change to Thử nghiệm in Nâng cao. GHN requires numeric ShopId, GHTK sends null. Switching carrier/environment discards the token. | Web unit and Chromium |
| G1-03 | 202 means queued, not verified. Existing consumer probes once, and only the receipt for that account and exact CONNECT command explains the outcome. GHTK success is token authentication only. | PostgreSQL Supertest and Chromium |
| G1-04 | Explain rejected credentials (including possible environment mismatch), inaccessible GHN shop and temporary failures without raw provider text or a claim that connectivity proves shipping permissions. | Chromium and existing probe unit |
| G1-05 | Live shop/warehouse/account scope, session, least privilege, distinct missing/unavailable UI, and same-key replay. Never put the carrier token in responses, URLs, logs or browser storage. | PostgreSQL Supertest and existing/new Chromium |

## Rules and boundaries

- The G1 operator decision preselects the environment **only in the form**. The selection is visible, and every request still includes an explicit environment; the API does not infer production. Existing whole-shop/warehouse and OBSERVE/ACTION rules, including fresh MFA, remain in force.
- Use FEAT-CAR-04's existing consumer, vault and outcomes. Poll an additive, read-only scoped receipt route; never POST a second test automatically. A missing test result is not a failed token or permission to resubmit a connect. A recorded verification is historical and not a guarantee of current availability or shipment capability.
- G2/G3/G4, platform configuration, access grants, OTP, carrier rollout, production testing, and backend connect/probe changes are out of scope. No migration. No support for passwords. Catalog launch labels remain in place; GHTK token verification does not enable shipment actions. [GHN help](https://developer.ghn.vn/vi/docs/token/get-token) and [GHTK help](https://api.ghtk.vn/docs/submit-order/logistic-overview/) are public vendor sources, not signed-in UI proof.

## Verification commands

- `bun run contract:generate && bun run contract:check`
- From apps/api with a disposable migrated PostgreSQL database: `bun test src/carrier-accounts/connect-consumer.supertest.spec.ts src/carrier-accounts/connection-test.unit.spec.ts`
- From apps/web: `bun test src/tests/carrier-accounts.test.ts src/tests/carrier-connection-test.test.ts`; `bun ./node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts 'carrier-accounts|carrier-connect-wizard' --workers=1`
- API/web TypeScript and targeted lint/format, strict Work Item validator and `git diff --check`.

## WHERE

- `apps/web/src/features/carriers/accounts/ConnectAccountDialog.tsx:53` — explicit wizard state and exact-key replay.
- `apps/web/src/features/carriers/accounts/ConnectResultNotice.tsx:10` — poll without posting a carrier test.
- `apps/api/src/carrier-accounts/connect-result.ts:13` — scoped receipt projection.

## Verify & RED

`bun test apps/api/src/carrier-accounts/connect-consumer.supertest.spec.ts` against disposable PostgreSQL failed on main: expected the exact receipt GET to return 200, got 404; the three existing consumer cases still passed. Both new Chromium paths on main failed at the absent generic connect entry point. See patch handoff for green evidence.

## Residual limitations

No real carrier calls, production credentials, signed-in carrier UI or rollout tested. Carrier-specific authorization and platform configuration still determine whether the existing probe can run. An unavailable result prompt never claims the account was not saved.
