# FEAT-ONB-TRACKING — Shorten shop setup and shipment tracking

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ONB-TRACKING |
| Feature ID | FEAT-ONB-01 / FEAT-TRK-04 / recipient tracking |
| Status | READY_FOR_CODEX |
| Difficulty | L2 |
| Reuse Decision | IN_REPO |
| Assigned author | Codex, operator-assigned UI wave of 2026-12-08 |
| Branch | fix/feat-onb-tracking-ui-wave |
| Base | 47e3773533178fa4b1606be100c8d487d7cba242 |
| Checkout | .worktrees/1208-ui-onboarding-tracking |
| Allowed paths | apps/web/src/app/onboarding/page.tsx, apps/web/src/components/{OnboardingFlow,OnboardingScreen}.tsx, apps/web/src/features/{waybill-tracking,tracking,recipient-tracking}/, apps/web/src/features/cod-ledger/SessionScreen.tsx, apps/web/src/tests/onboarding-page-states.test.ts, scoped browser specs under apps/web/e2e/, this Work Item, delivery register and docs/ai-audit/ui-onboarding-tracking-20261208.md |
| Reviewer | Independent cross-family review pending |

## Scope and acceptance

| Route | Outcome | Evidence |
|---|---|---|
| /onboarding (SCR-ONB-01, PR-01) | Show the required profile, then carrier, warehouse and first order. Deduplicate prerequisites, expose optional settings, preserve server progress, view-only state, warehouse validation, reset and dismiss. | UI states and Playwright at two widths |
| /tracking and /tracking/[waybill] (SCR-TRACK-01, AC-TRK-04-11) | Associate validation with the input, restore submitted carrier and waybill, show current status before search results and distinguish the newest event after pagination. | Interaction and route tests including keyboard, URL history and Axe |
| /recipient-tracking/[token] | Show masked public status, newest event, link/retry states and conditional recipient actions. | Browser tests and screenshots at both widths |

## Verification

Run the web package lint and typecheck, onboarding UI state suite, affected Playwright suites with one worker, UI audit and secret scan. See the dated UI audit for local results.

## WHERE

- `apps/web/src/components/OnboardingFlow.tsx:1` renders the server checklist.
- `apps/web/src/features/waybill-tracking/WaybillTrackingPanel.tsx:1` owns authenticated lookup and pagination.
- `apps/web/src/features/recipient-tracking/RecipientTrackingPage.tsx:1` validates the recipient projection.

## Verify & RED

`bun run test:interactions onboarding.interactions waybill-tracking.interactions --workers=1` with the wave assertions failed on the base. The shipping list had zero steps and an invalid search had no field-level error association.
