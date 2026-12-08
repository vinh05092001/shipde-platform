# FEAT-ADM-FINANCE — Monthly recorded usage

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-FINANCE |
| Feature ID | FEAT-ADM-FINANCE |
| Status | READY_FOR_AUTHOR |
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

Run `bun test ./src/admin-finance/preview.supertest.spec.ts` from apps/api with a migrated disposable PostgreSQL database. The unimplemented route returns 404. Run the admin-finance interaction spec before adding the page.

## Verification

Focused unit/HTTP/PostgreSQL and Playwright suites, before/after desktop and mobile captures, contract generation and drift check, affected typechecks and lint, diff and secret scans. Independent review follows local author handoff.
