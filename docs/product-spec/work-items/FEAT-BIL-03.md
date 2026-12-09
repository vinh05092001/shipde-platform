# FEAT-BIL-03 — Prepaid VietQR plan renewal

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-BIL-03 |
| Feature ID | FEAT-BIL-03 |
| Status | READY_FOR_CODEX |
| Delivery order | 421, BIL |
| Difficulty | L4 |
| Assigned author | Codex under the operator's local implementation instruction |
| Reviewer | Independent cross-family reviewer |
| Reuse Decision | IN_REPO — session, RBAC, admin guard, audit log, billing page and API maintenance timer |
| Branch | feat/feat-bil-03-prepaid-renewal-vietqr-0912 |
| Implementation checkout | 1209-pool-bil03 at 88ebccc076045a92853bf12cb486f1e45cfb5fca |
| Allowed paths | prisma/schema.prisma, prisma/migrations/20261209600001_prepaid_renewal/, apps/api/src/billing/, apps/api/src/auth/shop-entitlements.service.ts (reuse live operator check), apps/api/test-manifest/, apps/web/src/features/billing-usage/, apps/web/src/components/shell/navigation.ts, apps/web/src/app/settings/billing/, apps/web/src/tests/, apps/web/e2e/billing-usage.interactions.spec.ts, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, .env.example, infra/prod/README.md, this item, catalog, register and traceability |

## Source requirements

Owner's FEAT-BIL-03 brief and local payment-renewal research §§0, 1.1, 4, 5.2–5.5, owner action guide §6. Preserve DEC-012 and the FEAT-BIL-01/02 usage ledger. The platform collects its own plan fees. [Existing usage statement](FEAT-BIL-02.md).

## Decisions

- D1. Merchant is the shop. Reuse the system Owner and shop-wide billing authorization. Platform reconciliation requires AdminAuthGuard. The only public exception is the API-key-authenticated SePay callback.
- D2. Versioned prices carry a VAT treatment set by accounting. Example prices switch at midnight in Vietnam on 1 January 2027. The intent fixes the total and price version for 30 minutes. Exact inbound funds alone can extend a subscription, including after manual identification. A discrepancy requires accounting review.
- D3. Keep platform SePay evidence in BillingBankTransaction because the existing BankTransaction represents a shop's COD statement import. Deduplicate the provider ID and settle bank evidence, intent, subscription and audits in one transaction. The admin supplies a reason.
- D4. Calendar months clamp to the last local day. Periods extend from the later of settlement and the existing end. Expiry changes subscription status only. The operator retains every shop lifecycle decision.
- D5. This slice includes the owner payment history and grace/expiry banners. Scheduled reminders, invoicing, credits, plan proration and automated provider polling are follow-up work.
- D6. Each paid intent records the period it bought. The owner sees the term in use today and, when renewed ahead, the paid-through date.
- D7. Webhook and billing transactions wait up to 10 s for a connection and run up to 15 s, inside SePay's 30 s answer window.
- D8. A pending intent that passes its expiry on screen turns into the expired outcome and the plan picker returns.

## Acceptance matrix

| ID | Expected outcome | Verification |
|---|---|---|
| AC1 | Authorized shop sees current plan, applicable terms and VAT and creates or resumes a QR intent | API and web tests |
| AC2 | Authenticated exact receipt renews once, duplicate and outgoing callbacks have no financial effect | Webhook unit and HTTP tests |
| AC3 | Unknown and incorrect amounts remain available for audited platform reconciliation | Matching tests |
| AC4 | Calendar months and grace boundaries apply in Vietnam and preserve shop state | Date and lifecycle tests |
| AC5 | Billing page supports keyboard selection, transfer memo copy, live outcome and payment history | Component test and web typecheck |

## WHERE

- prisma/schema.prisma:3914
- apps/api/src/billing/
- apps/web/src/app/settings/billing/page.tsx

## Verify & RED

bun test apps/api/src/billing/renewal.unit.spec.ts
bun test apps/web/src/tests/prepaid-renewal.test.tsx

## Verification

Run focused unit tests, PostgreSQL HTTP flow, API and web typechecks, docs validation, lint, formatting, generated contract comparison, secret scan and diff check.
