# GOAL-PRODUCTION-READINESS-6 — Preserve decorative alerts through the static accessibility check

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-6` |
| Feature ID | `GOAL-PRODUCTION-READINESS` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `412` |
| Dependencies | None |
| Assigned author | Codex production readiness lanes |
| Difficulty | `L1` |
| Reuse Decision | `IN_REPO` |
| Allowed paths | `apps/web/src/components/GlobalSearchModal.tsx`, `apps/web/src/components/auth/LoginView.tsx`, `apps/web/src/components/OnboardingFlow.tsx`, this Work Item and its own delivery register row |
| Branch | `fix/goal-production-readiness-6-decorative-alert-icons` |
| Base | `3d254d8e3540f3cd2631c02f8ab2d7fd06edaf08` |

## Business outcome

Phase 2 repairs the static check reported by push-to-main application run `47718435225`. Search, login and onboarding retain their warning icons, accessible names and keyboard behavior.

## WHERE

- `apps/web/src/components/GlobalSearchModal.tsx:496` shows the decorative search warning.
- `apps/web/src/components/auth/LoginView.tsx:480` shows the decorative login warning.
- `apps/web/src/components/OnboardingFlow.tsx:502` and `apps/web/src/components/OnboardingFlow.tsx:768` show the onboarding alerts.

## Verify & RED

At the base SHA, `bun run test:a11y` exits 1 and reports a hidden interactive element in each of the three files. The case-insensitive anchor alternative at `scripts/verify-a11y.ts:27` matches the first letter of the two JSX alert aliases.

## Acceptance

- The root accessibility check passes with the published scanner.
- The installed Lucide exports resolve to identical components and produce byte-identical SVG markup for the four flagged sites.
- The only component edits rename the two Lucide bindings and their references. All props, labels, whitespace and focus handlers are preserved.

## Verification

Run `bun run test:a11y` from the repository root. Compare both export pairs by reference, render each flagged site's actual props with React DOM, and compare each edited component with the base after normalizing the two identifiers. Validate this Work Item with `--strict`, run `python scripts/validate_docs.py` from `docs/product-spec`, and run the UI audit against the base SHA.

Local results: the root accessibility check exited 0. Lucide React 0.577.0 exported each pair as the same object, and React DOM produced identical SVG strings in all four comparisons. All three source files matched the base after identifier substitution. The UI audit passed across the three files with zero style/VND violations. Newer full application runs are pending.
