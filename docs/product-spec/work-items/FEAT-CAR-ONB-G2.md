# FEAT-CAR-ONB-G2 — Kết nối hãng thay shop

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-ONB-G2 |
| Feature ID | N/A (child slice G2) |
| Status | BLOCKED |
| Delivery order | 439 |
| Dependencies | FEAT-SEC-02; FEAT-CAR-ONB-G1; FEAT-CAR-05 |
| Assigned author | Codex (operator assignment) |
| Difficulty | L4 |
| Risk | HIGH |
| Reuse Decision | IN_REPO |
| Allowed paths | apps/api/src/{body-parsers.ts,carrier-accounts/**,carrier-credentials/**,support-access/**}, apps/web/src/{app/admin/shops/**,features/carriers/**,tests/**}, apps/web/e2e/**, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/openapi.ts, this Work Item, its register row and screenshot evidence |
| Reviewer | Independent high-tier cross-family reviewer |
| Branch | feat/1212-car-onb-g2 |
| Base SHA | 16f5537a0cf10cc335b3c96977e577ef1a626298 |

## Scope and acceptance

The operator assigned G2 on the G1 checkout. A shopless platform administrator can use the same GHN/GHTK wizard for one shop while that shop's owner-issued CARRIER_CONNECTION grant is live. The support flow connects OBSERVE accounts. Credential rotation requires fresh operator MFA. [Grant decisions D9–D11](FEAT-SEC-02.md), [credential lifecycle decisions D1–D6](FEAT-CAR-05.md), [G1 acceptance](FEAT-CAR-ONB-G1.md).

| AC | Outcome | Evidence |
|---|---|---|
| G2-01 | Each operation denies missing, expired, withdrawn, foreign-shop and different-purpose consent. Tenant users cannot act as staff. | PostgreSQL Supertest |
| G2-02 | READ_ONLY lists and performs a GET diagnostic with no account or capability transition. Writes require READ_WRITE. | PostgreSQL Supertest and Chromium |
| G2-03 | Connect reuses the vault, queue and idempotency receipt. The owner sees the attributed staff name and timestamp. | PostgreSQL Supertest and web unit |
| G2-04 | The admin shop menu launches the G1 wizard. A 202 receipt prompts a scoped result read. Withdrawal removes account actions. | Chromium at 1440 and 390 pixels |
| G2-05 | Rotation checks the live grant and operator MFA, erases the retired ciphertext and commits one version on replay. The audit includes the staff actor and represented shop. | PostgreSQL Supertest |

## Decisions

- G2-02. The support probe is a read-only diagnostic. The API rechecks the grant immediately before decryption, immediately before each outbound request including each GHN follow-up, and before returning the result. Each authorization transaction ends before carrier HTTP. A withdrawal in the sub-second gap between the request check and dispatch can allow at most one read-only request to reach the carrier. The API discards that result and denies the staff request.
- G2-03. Owner-facing attribution uses a fixed ShipDe support label and a suffix from the verified platform staff ID. The connect audit snapshots the label and the authenticated actor ID. The owner view uses the audited actor ID for historical rows as well.

## WHERE

- `apps/api/src/carrier-accounts/carrier-support-access.ts:9` checks consent within the data operation.
- `apps/api/src/carrier-credentials/credential-lifecycle.service.ts:43` shares credential retirement and replay with the owner path.
- `apps/web/src/features/carriers/accounts/SupportCarrierAccounts.tsx:17` presents the staff flow.

## Verify & RED

```powershell
bunx tsgo --noEmit -p apps/web
bun ./node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts support-carrier-accounts --workers=1
```

Causal registration check: with the scoped support controller omitted, `bun test src/support-access/support-grant.supertest.spec.ts` failed on the first required denial (expected 403, received 404). Restoring the controller produced three passes.

The interrupted checkout failed the web typecheck because the support page passed a property absent from the G1 wizard. The initial desktop interaction failed before the shop action was reachable in the harness.

## Verification

- Both application typechecks, API spec typecheck and app lint scripts passed under Bun.
- The focused API run passed 40 tests across nine files using disposable PostgreSQL and a scripted carrier. The final G2 Supertest rerun passed all three cases after the lint adjustment.
- The four web unit files passed. Chromium passed five owner and staff interactions, including the wizard WCAG AA scan at 1440 and 390 pixels. [Desktop](../evidence/FEAT-CAR-ONB-G2/support-wizard-1440.png) and [mobile](../evidence/FEAT-CAR-ONB-G2/support-wizard-390.png).
- OpenAPI generation and drift verification, the strict Work Item validator, the working-tree secret scan and `git diff --check` passed.

## UI polish verification

- The scoped staff account list returns the shop display name, write permission and grant expiry from the same authorized read. The page and wizard use that context and the wizard closes when the grant expires. Times are displayed in Vietnam local time.
- The owner and staff wizard share the shop scope treatment, full-width credential inputs and compact advanced disclosure. The staff account list uses the standard empty state with a primary connection action when the grant allows writes.
- Before the fix, the new Chromium assertions reproduced the missing staff context at both widths, a 305 px token field beside a 622 px alias field on desktop, and a 62 px collapsed disclosure on mobile.
- `bun run test` in `apps/web` passed all 271 test files. Chromium passed all 31 interactions across the two onboarding specs and the two existing carrier account specs. The staff cases passed the WCAG AA-tagged axe checks on the page and dialog at 1440 and 390 pixels, including read-only and expiration behavior in the interaction flow. [Desktop](../evidence/FEAT-CAR-ONB-G2/support-wizard-1440.png) and [mobile](../evidence/FEAT-CAR-ONB-G2/support-wizard-390.png).
- `bun test src/support-access/support-grant.supertest.spec.ts src/support-access/support-grant.unit.spec.ts` in `apps/api` passed 10 tests with disposable migrated PostgreSQL. API and web typechecks, targeted lint and OpenAPI drift checks passed.

## Review repair round 1

- G2-01 and G2-03. PostgreSQL regressions cover grant expiry during connect writes, owner withdrawal while connect waits on the merchant lock, and foreign and revoked connect-result reads. The tests check account, credential, job and audit rollback and inspect support success and error responses for credential material.
- G2-02 and G2-05. PostgreSQL regressions cover grant and MFA expiry at the rotation account lock and during mutation. The diagnostic tests cover withdrawal between decryption and dispatch and withdrawal during the carrier call. GHN paging checks consent before its next request. Rotation audit reasons retain only UUID correlation IDs.
- G2-04. Chromium verifies that a result poll returning 403 clears the receipt and account actions and closes the wizard. The web unit suite checks that a missing command retains its receipt-level notice.
- With the pre-repair production code, the focused API run failed nine assertions across the support grant and connection test specs. The new Chromium case failed because the support page did not enter the denied state.
- `bun run typecheck` and `bun run lint` passed in both apps, including the API spec typecheck. Running `bun test --env-file=../../.env.example <spec>` for each carrier-accounts, carrier-credentials and support-access spec passed 99 tests across 24 files with disposable PostgreSQL. `bun test src/tests/support-carrier` and `bun --bun ./node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts support-carrier-accounts.interactions.spec.ts --workers=1` in `apps/web` each passed all three tests.

## Review repair round 2

- The new regressions reproduced the owner-visible profile name and showed that GHN could send two requests with only a follow-up authorization check. The repaired probe checks both pages and the real withdrawal test confirms that only the first page is dispatched when consent is withdrawn during that request.
- `bun test --env-file=../../.env.example <spec>` for each carrier-accounts, carrier-credentials and support-access spec passed 101 tests across 24 files on local PostgreSQL after `bun run db:migrate:status` confirmed all 172 migrations. The HTTP tests cover both withdrawal orderings, public response keys for all five routes, and absence of both vault version IDs.
- `bun run typecheck` and `bun run lint` passed in both apps, including the API spec typecheck. `bun test src/tests/support-carrier` and `bun --bun ./node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts support-carrier-accounts.interactions.spec.ts --workers=1` in `apps/web` each passed three tests.

## Residual limitations

The application diff, including regression tests and moved code, exceeds the approximate 400-line target. The carrier grant race fixture, existing admin shop list and delivery register exceed 300 lines. Carrier transport is mocked. No production credentials were used.
