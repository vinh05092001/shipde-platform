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
| Allowed paths | prisma/schema.prisma, prisma/migrations/20261209600001_prepaid_renewal/, prisma/migrations/20261209600002_prepaid_renewal_transaction_date/, packages/config/src/ (D10 flag), apps/api/src/billing/, apps/api/src/auth/shop-entitlements.service.ts (reuse live operator check), apps/api/test-manifest/, apps/web/src/features/billing-usage/, apps/web/src/components/shell/navigation.ts, apps/web/src/app/settings/billing/, apps/web/src/tests/, apps/web/e2e/billing-usage.interactions.spec.ts, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, .env.example, infra/prod/README.md, this item, catalog, register and traceability |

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
- D8. At the transfer deadline, hide the bank instructions and continue polling. Show the plan picker again once the API confirms a terminal outcome. A transfer settled before the deadline can still be paid when the owner returns to the page.
- D9 (owner decision 2026-12-09, delegated; recommended option). The deadline is judged on the bank transaction time, not on webhook arrival. The SePay `transactionDate` is Vietnam local time without an offset; it is parsed explicitly as Asia/Ho_Chi_Minh (UTC+7), validated as a real calendar time and stored on the receipt as `transaction_date`. A transfer made before the intent's expiry pays it automatically even when the webhook (or a retry) arrives after the deadline, including after the sweep marked the intent EXPIRED. A missing or invalid value, or one more than 10 minutes ahead of server time (spoofing guard, although the webhook is authenticated), falls back to the receive time and sets `transaction_date_fallback`. Duplicate deliveries stay idempotent on the SePay id. Manual reconciliation is unchanged.
- D10 (owner decision 2026-12-09, delegated; recommended option). Renewal stays off in production until approved prices exist. `BILLING_RENEWAL_ENABLED` is validated in packages/config (true, false or empty) and defaults to false when `NODE_ENV=production`, true in development and test; an invalid value fails validation and keeps renewal closed at request time. While off, `GET /billing/plans` and `POST /billing/payment-intents` answer 409 `RENEWAL_NOT_ACTIVE` with a Vietnamese message, the billing page shows that renewal is not open yet with no plan picker or QR, and the SePay webhook still stores every receipt as unmatched for platform reconciliation so no money is lost. The operator turns it on only after replacing the sample plans and prices and after the accountant approves the VAT treatment (infra/prod/README.md).
- D11 (review round 2, 2026-12-09, delegated; safer option). Only a SePay receipt whose `transferType` is exactly the string `in` is stored and can settle. Exactly `out` is acknowledged and ignored. Any other value (array such as `["in"]` or `["out"]`, object, other case, number, null or missing) answers 400 and stores nothing, so it can never be settled automatically or manually. Implemented by commit e53659f87, verified by a regression test that failed against the earlier coercing check.
- D12 (review round 2, 2026-12-09, delegated; safer option). Turning renewal off also closes open checkouts. While `BILLING_RENEWAL_ENABLED` is off, `GET /billing/payment-intents/{id}` and its `/qr` answer 409 `RENEWAL_NOT_ACTIVE` with no payment instructions, and the overview returns `pending: null`. The page stops polling on that answer, removes the QR and bank details and shows the closed notice. Receipts keep the D10 unmatched path.
- D13 (review round 2, 2026-12-09, delegated; safer option). A settlement grace window follows each transfer deadline: `BILLING_SETTLEMENT_GRACE_MINUTES`, default 30, whole minutes 0–9999, an invalid value fails the request. Inside it an elapsed intent (PENDING or swept EXPIRED) reads `CHECKING` without bank details, the overview keeps returning it, and the page keeps polling and says the payment is being checked and not to transfer again; it does not offer a new request. A shop has at most one request in progress: creating an intent while another one is open (other price) or inside the window answers 409 `PAYMENT_IN_PROGRESS` and the page reloads to show it; an open intent for the same price is returned again.
- D14 (review round 2, 2026-12-09, delegated; safer option). Automatic settlement never grants a second term for the same renewal. When an exact, on-time receipt matches an intent and another intent of the same shop was paid after this intent was created, the receipt is linked but not settled, the intent becomes `MISMATCH` and a `PAYMENT_MISMATCH` audit records `reason: ANOTHER_INTENT_PAID` with the other intent. The platform then refunds, or matches it manually with a reason (the existing D2/D3 manual path), which remains the operator's deliberate decision.

## Acceptance matrix

| ID | Expected outcome | Verification |
|---|---|---|
| AC1 | Authorized shop sees current plan, applicable terms and VAT and creates or resumes a QR intent | API and web tests |
| AC2 | Authenticated exact receipt renews once, duplicate and outgoing callbacks have no financial effect | Webhook unit and HTTP tests |
| AC3 | Unknown and incorrect amounts remain available for audited platform reconciliation | Matching tests |
| AC4 | Calendar months and grace boundaries apply in Vietnam and preserve shop state | Date and lifecycle tests |
| AC5 | Billing page supports keyboard selection, transfer memo copy, live outcome and payment history | Component test and web typecheck |
| AC6 | D9: an on-time `transactionDate` with a late webhook pays the intent (also after EXPIRED); a late one is not paid; a missing or invalid one falls back to receive time and is flagged; a future one (> 10 min) is rejected; duplicates stay idempotent | Webhook unit tests and HTTP test |
| AC7 | D10: the flag defaults off in production and on in test; while off, plans and payment-intent creation answer 409 RENEWAL_NOT_ACTIVE, receipts stay unmatched and the page shows a closed notice without QR | Config and service unit tests, HTTP test, component test |
| AC8 | D11: array, object, other-case, numeric, null or missing `transferType` answers 400, stores nothing and settles nothing; `out` is ignored | Webhook unit test (RED on the earlier check), HTTP test |
| AC9 | D12: while closed, the intent read and QR answer 409 RENEWAL_NOT_ACTIVE without bank details, the overview has no pending intent, and the page stops showing the QR on its next poll | Service unit tests, HTTP test, component test |
| AC10 | D13: inside the grace window an elapsed intent reads CHECKING without bank details, the page keeps polling without inviting a new request, and a second request answers 409 PAYMENT_IN_PROGRESS | Rule and service unit tests, HTTP test, component test |
| AC11 | D14: an on-time receipt for an older intent after another intent was paid becomes MISMATCH with an audited reason and buys no term | Webhook unit test, HTTP test |

## WHERE

- prisma/schema.prisma:3914
- apps/api/src/billing/
- apps/web/src/app/settings/billing/page.tsx

## Verify & RED

bun test apps/api/src/billing/renewal.unit.spec.ts
bun test apps/web/src/tests/prepaid-renewal.test.tsx

## Verification

| Check | Local evidence |
|---|---|
| API | From `apps/api`, `bun test src/billing/renewal.unit.spec.ts` passed 17 tests, including bank timestamps and the production activation flag. `bun test src/billing/renewal.supertest.spec.ts` passed on an isolated PostgreSQL 16 database after `prisma migrate deploy`. The HTTP test exercised a concurrent duplicate receipt, cross-shop reads, admin reconciliation, audit counts and expiry. |
| Web | From `apps/web`, `bun test src/tests/prepaid-renewal.test.tsx` passed 3 tests, including the closed-renewal notice. `bunx playwright test e2e/billing-usage.interactions.spec.ts --workers=1` passed all 6 Chromium tests with local HTTP fixtures. At 390px the deadline test initially failed because the browser aborted the final poll. It now shows the confirmed payment and history when the tab wakes. |
| Types and contracts | API `tsgo --noEmit` passed for both tsconfig files. Web `tsgo --noEmit -p tsconfig.json` passed. Prisma generation and OpenAPI generation and drift checks passed. |
| D9/D10 (2026-12-09) | From `apps/api`, `bun test ./src/billing/renewal.unit.spec.ts` passed 17 tests; before the service changes the 5 new D9/D10 behaviour tests failed (RED). `bun test ./src/billing/renewal.supertest.spec.ts` passed on a throwaway PostgreSQL 16 database (`bil03_d9`) after `prisma migrate deploy`, covering an on-time transfer delivered twice after the intent expired, a late transfer, an invalid date fallback, and the closed flag (409 RENEWAL_NOT_ACTIVE, receipt left unmatched). From `apps/web`, `bun test ./src/tests/prepaid-renewal.test.tsx` passed 3 tests including the closed state. |
| D11–D14 (2026-12-09, review round 2) | From `apps/api`, `bun test ./src/billing/renewal.unit.spec.ts` passed 24 tests. Before the changes the 6 new D12–D14 tests failed (RED). The D11 direction test failed against the `facdc4255` check and passes at `e53659f87`. `bun test ./src/billing/renewal.supertest.spec.ts` passed on a throwaway PostgreSQL 16 database (`bil03_r2`) after `prisma migrate deploy`. It covers malformed directions (400, nothing stored), PAYMENT_IN_PROGRESS while open and while CHECKING, CHECKING without bank details or QR, a second paid request followed by the first request's late on-time receipt (MISMATCH, no extra term, audited reason), and closed-renewal intent and QR reads (409, no bank details). From `apps/web`, `bun test ./src/tests/prepaid-renewal.test.tsx` passed 5 tests. The 2 new tests failed against the earlier panel. No migration: intent status is free text. |
| Repository | Strict Work Item validation, docs validation, diff check, formatting, UI audit and secret scan passed. Oxlint exited zero for both apps with two existing web warnings in BankAllocationsPanel. |

The final local verification also covered strict SePay direction validation. The regression assertion failed before the fix and passed afterward. Malformed directions return HTTP 400 before any bank receipt is stored. All 17 API unit tests and the PostgreSQL webhook supertest passed after the change.

The feature diff changes 2,155 lines counting additions and deletions outside documentation and generated contracts, including tests. The settings page covers the checkout, status and history. Reminders, provider polling and invoicing remain follow-up slices under D5. All payment verification used local fixtures. A live bank transfer still requires owner-provided receiving account settings and a SePay key.
