# FEAT-ADM-FINANCE — Monthly recorded usage

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-FINANCE |
| Feature ID | FEAT-ADM-FINANCE |
| Status | READY_FOR_CODEX |
| Delivery order | 413 |
| Dependencies | FEAT-BIL-01, FEAT-BIL-02 |
| Assigned author | Codex, local author delegated by operator |
| Difficulty | L4 |
| Risk | HIGH |
| Reuse Decision | IN_REPO |
| Allowed paths | apps/api/src/admin-finance/**, apps/api/src/app.module.ts, apps/api/test-manifest/*-admin-finance.txt, apps/web/src/app/admin/finance/**, apps/web/src/components/shell/{AppShell.tsx,navigation.ts}, apps/web/e2e/admin-finance.interactions.spec.ts, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/openapi.ts, this item and delivery register |
| Reviewer | Independent high-tier cross-family reviewer |
| Branch | feat/feat-adm-finance-usage-preview |

## Scope and acceptance

Operator decision of 2026-12-08 authorizes an active shopless PLATFORM_ADMIN session to read recorded billing usage for all active shops, one Vietnam calendar month per request. A shop-specific entitlement table is unnecessary for this policy. The operator excluded export and tenant drill-down. Authority for the aggregate and UI is the first vertical slice at `8570cd792:docs/ai-audit/platform-admin-finance-preview.md`. DEC-009/010/012/015 and BR-BIL-01…03 govern ledger separation and billing grain.

1. Authorize before validation, bind all joins to the active population, audit safely and disable caching.
2. Use half-open Vietnam months, original charge prices and deduplicated ledger identities.
3. Reconcile component amounts and signed units against A/B merchant statements.
4. Distinguish empty, complete, partial and unpriced. Bound numeric output and fail closed. Read consistently during concurrent adjustments.
5. Only billing sources contribute. Revenue, adjustments, costs and profit retain their unavailable reasons.
6. Admin navigation and month history reach a read-only Vietnamese summary with distinct pending, success, empty, session, forbidden and retry states.

## WHERE

Base 6c0786f09a7d314e91d258fac3ce5e10acb5e4d4 in 1208-ui-admin-finance. Reuse apps/api/src/billing/usage-ledger.ts:55 for calendar validation and apps/api/src/auth/admin-auth.guard.ts:68 for session enforcement.

## Verify & RED

Before implementation, `bun test ./src/admin-finance/preview.supertest.spec.ts` returned 404 for the expected 401 and 200 cases against migrated PostgreSQL. The unit suite could not import the presenter. The Playwright journey could not resolve the finance page.

## Verification

- API and BIL compatibility: 12 passing tests across the two finance and two usage-statement suites. Reconciliation covered a change in price between original charge and waiver, a blocked reader during concurrent reinstatement, an excluded shop, zero and missing prices, and a bank-backed carrier transfer. The injected database failure returned a redacted, retryable 503.
- Browser: four passing Chromium journeys using `bun run test:interactions admin-finance.interactions --workers=1`. The shell obtained its finance entry from the live operator profile. Fixtures covered loading, coverage states, failure and retry, keyboard focus, URL history, empty-month recovery, and replacement or expiry of the session.
- Visual proof: `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/admin-finance/{before,after}-{1440,390}.png`. Before captures show the absent route on the reference preview. After captures used this checkout's Next app, Nest API and an isolated PostgreSQL database with synthetic usage. Both widths passed the overflow check and the WCAG A/AA Axe scan.
- The OpenAPI contract generated and checked cleanly. Local author handoff is on the assigned branch. Independent review and CI follow publication by the operator.
