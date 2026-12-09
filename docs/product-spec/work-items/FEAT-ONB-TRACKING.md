# FEAT-ONB-TRACKING — Shorten shop setup and shipment tracking

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ONB-TRACKING |
| Feature ID | FEAT-ONB-01 / FEAT-TRK-04 / recipient tracking |
| Status | READY_FOR_CODEX |
| Delivery order | 414 |
| Difficulty | L2 |
| Reuse Decision | IN_REPO |
| Assigned author | Codex, operator-assigned UI wave of 2026-12-08 |
| Branch | fix/feat-onb-tracking-0912 |
| Base | 43e5cff5f (origin/main, 2026-12-09) |
| Checkout | .worktrees/0912-onbtrk |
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

## Main re-delivery verification (2026-12-09)

The UI wave reached the integration preview only. This branch re-applies it on fresh `origin/main` with `git cherry-pick -x` of 5e7b8be27, 03d5b30af, 3bacacdd6 and b2ad23a9b.

| Conflict | Resolution |
|---|---|
| `OnboardingFlow.tsx` against #1384 (FEAT-ONB-01) | The checklist never offers a bare "Hoàn thành" for the warehouse or carrier step, so the server never sees a bare completion. The #1384 reason text stays, now under the checklist row (`complete-reason-WAREHOUSE`, `complete-reason-CARRIER_ACCOUNT`) and tied to the row action with `aria-describedby`. The #1384 browser test now asserts no `complete-step-*` button and the visible reason. |
| `WaybillTrackingPanel.tsx` against #1388 (FEAT-TRK-04) | The status-first layout keeps #1388's field marks: a rejected lookup marks the named field (`waybill-code-input`, or `waybill-carrier-select` for an unknown carrier) with `aria-invalid` and `aria-describedby="waybill-form-error"`, focuses it, and typing clears it. The #1388 test follows the new button name "Tra vận đơn". |

Delivery order 414 (413 went to FEAT-ADM-04 in #1405). The register `feature_id` is empty because FEAT-ONB-01 already owns its feature row.

## Tracking lookup history verification

Typed waybill codes stay in the current authenticated page's memory. Back and Forward restore earlier lookups during that session. The query string holds only the carrier, and browser history state holds an opaque lookup identifier. The dedicated waybill route remains available. The Chromium tracking interaction suite passed 4 of 4 checks.
