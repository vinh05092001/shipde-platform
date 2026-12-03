# TASK-AI-271 — Keep login text clear of its icons and hydrate the console without a mismatch

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-271` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 398 |
| Base | `e2bff59d` |
| Difficulty | L2 |
| Risk | Tier B web fix. Moves the geometry (padding, width, radius, min-height, display, gap) of the shared control classes in `globals.css` into `@layer components`, so spacing utilities combined with them now apply on every screen, and changes what `useAuth()` returns while a component hydrates. No API, contract, data or `.github/` change. |
| Reuse Decision | IN_REPO: Tailwind v4 cascade layers already imported by `globals.css`; React's `useSyncExternalStore` server snapshot; the esbuild and stubbed-transport harness of the existing interaction suites. No new dependency. |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/web-login-form-layout` |
| Allowed paths | `apps/web/src/app/globals.css`, `apps/web/src/context/AuthContext.tsx`, `apps/web/e2e/login-form.interactions.spec.ts`, the test match in `apps/web/playwright.interactions.config.ts`, this Work Item and its register row |

## Outcome

The owner opened the live preview (`e2bff59d`) and found the login form broken:

1. The mail and lock icons sat on top of the placeholder and the typed text. The inputs carry
   `modern-input pl-10` (and `pr-10` beside the show-password button), but `.modern-input { padding: 9px 14px }` in
   `globals.css` was unlayered CSS. With Tailwind v4 (`@import 'tailwindcss'`) utilities live in `@layer utilities`, and
   unlayered rules beat every layer, so `pl-10` and `pr-10` were ignored on every screen. The same applied to every other
   utility combined with `.modern-card`, `.btn-*`, `.badge-*` and the shell classes.
2. Next dev showed "1 Issue": a hydration mismatch at `LoginView.tsx:366` inside `ShipDeConsoleApp`. The server renders
   `AppShell` while `AuthProvider` is still restoring (`isHydrating: true`), so it sends the shell skeleton. The root
   layout puts `AppShell` in a `Suspense` boundary, which hydrates after the root has committed. By then
   `AuthProvider`'s restore effect has already set `isHydrating` to false, so the boundary hydrated with "signed out,
   restored" and rendered `LoginView` against the server's skeleton.

## Decisions

- D1. Only the geometry of the shared classes moves into `@layer components`: padding, width, min-height, border
  radius, display and gap of `.modern-card`, `.btn-*`, `.modern-input`, `.badge-*` and `.modern-table th/td`. A
  screen's spacing and size utilities (`pl-10`, `pr-10`, `py-3`, `w-40`, `rounded-lg`) now win, as Tailwind intends.
  Shell classes are unchanged; no screen combines them with conflicting utilities.
- D2. Colours, borders, shadows, font weight and the 14px control text stay unlayered and keep beating utilities, so
  screens keep their current DESIGN.md look. A first attempt layered the whole classes; the before/after screenshots
  showed what that unlocks: 77 inputs and about 100 buttons carry `text-xs` (12px, below DESIGN.md §1), the roles page
  turns its primary buttons blue (`bg-blue-600`, outside the single brand accent), and the reconciliation header turns
  `bg-slate-900` while its `Money` amount keeps `text-slate-900` and disappears. Those are screen-level decisions, not
  part of this fix.
- D3. `useAuth()` returns the server's view (no user, merchant or token, `isHydrating: true`) while the calling component
  hydrates, using `useSyncExternalStore` with a server snapshot. React uses that snapshot for every component it
  hydrates, including a boundary that hydrates later, and re-renders it with the real value right after. Every consumer
  (shell, console, support, notifications, return evidence) therefore matches the server HTML without its own check.
  Client-only renders (`createRoot`, the unit and interaction harnesses) read the real value from the first render.
- D4. The check is a stubbed interaction suite rather than the built-app a11y run, so it runs in seconds without a Next
  build. It compiles the real `globals.css` with the app's own `@tailwindcss/postcss` plugin, server-renders the real
  `AuthProvider`, `AppShell` and `LoginView`, then hydrates them with the shell arriving late as in the app.
- D5. Branch name `fix/web-login-form-layout` was set by the controller before the Work Item id existed.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | In every login input the text starts at least 4px to the right of the leading icon, and the password text ends at least 4px before the show-password button, in both password states and in the OTP step. | `e2e/login-form.interactions.spec.ts` "keeps typed text clear of its icons" |
| AC2 | Hydrating the console with the shell arriving after the session restore reports no recoverable error, console error or page error, for a signed-out visitor and a stored session. | Same suite; both tests assert `onRecoverableError` and console stay empty |
| AC3 | A stored session still restores after hydration and the login form never shows. | "a stored session restores after hydration" |
| AC4 | Controls keep 14px text and brand colours where screens add `text-xs` or colour utilities; other screens keep their layout apart from their own spacing utilities. | Before/after screenshots of login, register, forgot and reset password, onboarding, dashboard, shipments, reconciliation and settings |
| AC5 | Web typecheck, lint, Prettier, `lint:style-money`, web unit tests, `test:baseline` and `test:interactions --workers=1` pass. | Verification commands below |

## WHERE (key files and lines)

- `apps/web/src/app/globals.css:230-269` `@layer components` block with the geometry of the shared control classes; the
  unlayered rules above it (from `globals.css:89`) keep colours, borders, shadows and font size.
- `apps/web/src/context/AuthContext.tsx:994-1019` `SERVER_VIEW` and `useAuth`, which returns it while hydrating.
- `apps/web/e2e/login-form.interactions.spec.ts:44-57` server render, then hydration with the shell arriving late.
- `apps/web/e2e/login-form.interactions.spec.ts:139-157` `expectClearOfIcons`.
- `apps/web/playwright.interactions.config.ts:10` test match adds `login-form`.

## Verification commands

```sh
pnpm --filter @shipde/web typecheck
pnpm --filter @shipde/web lint
pnpm --filter @shipde/web exec prettier --check src/app/globals.css src/context/AuthContext.tsx e2e/login-form.interactions.spec.ts playwright.interactions.config.ts
pnpm lint:style-money
pnpm --filter @shipde/web test
pnpm --filter @shipde/web test:baseline
pnpm --filter @shipde/web test:interactions --workers=1
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-271 --file docs/product-spec/work-items/TASK-AI-271.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/web exec playwright test -c playwright.interactions.config.ts e2e/login-form.interactions.spec.ts --workers=1
```

- RED, `globals.css` from `e2bff59d`, `useAuth` fixed: "keeps typed text clear of its icons" fails at the first
  `expectClearOfIcons` (text starts at x=464, icon ends at x=479 plus the 4px gap: 483). 1 failed, 1 passed.
- RED, `AuthContext.tsx` from `e2bff59d`, CSS fixed: the same test fails in `afterEach` with React's "Hydration failed
  because the server rendered HTML didn't match the client" in `onRecoverableError`. 1 failed, 1 passed. The
  stored-session test passes either way (a signed-in shell renders its skeleton on both sides), so it guards the
  restore, not the mismatch.
- GREEN: both fixes applied, the whole interaction run is 77 passed, 0 failed, 0 skipped. On `next dev` the console
  shows no Issue badge and the login inputs compute `padding-left: 40px`.

## Residual limitations

- The screenshots come from `next dev` on Windows Chromium, not a pinned Linux image; there is no screenshot baseline yet
  (DESIGN.md §4).
- Spacing utilities that were dead until now take effect on every screen (D1). The screens listed in AC4 were compared;
  the remaining console tabs were not opened one by one.
- Pre-existing and unchanged: the reconciliation header and the integrations code card ask for a dark background with
  light text, but the unlayered card background keeps them white, so their titles are barely visible (D2).
