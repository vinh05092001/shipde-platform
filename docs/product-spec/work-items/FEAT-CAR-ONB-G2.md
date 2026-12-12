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

## Residual limitations

Git staging requires permission to write the linked worktree index outside the workspace. The approval request failed, so the commit and commit hooks are pending. The application diff, including regression tests and moved code, exceeds the approximate 400-line target. The existing admin shop list and delivery register exceed 300 lines. All new source files fit the limit. Carrier transport is mocked. No production credentials were used.
