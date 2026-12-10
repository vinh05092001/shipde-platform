# FEAT-COM-14 — shadcn/ui primitives on the Ship Dễ tokens

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-COM-14 |
| Feature ID | FEAT-COM-14 |
| Status | READY_FOR_CODEX |
| Delivery order | 430 |
| Slice / group | S01 / COM |
| Assigned author | Claude, assigned by the operator after the owner approved shadcn/ui on 10/12 |
| Reviewer | Independent cross-family reviewer |
| Difficulty | L2 |
| Reuse Decision | EXTERNAL_OSS https://www.npmjs.com/package/radix-ui pin:1.8.4 SPDX:MIT — shadcn/ui component sources copied in (MIT), Radix UI primitives `radix-ui` 1.8.4 (MIT), `cmdk` 1.1.1 (MIT), `react-day-picker` 10.0.2 (MIT), `date-fns` 4.4.0 (MIT), `class-variance-authority` 0.7.1 (Apache-2.0), `clsx` 2.1.1 (MIT), `tailwind-merge` 3.7.3 (MIT), `get-nonce` 1.0.1 (MIT, already used by Radix's scroll lock; pinned to set the CSP nonce) |
| Risk | LOW — presentation layer only, no API, data or permission change |
| Branch | feat/1210-shadcn-primitives |
| Base | main at 7f723108d (FEAT-COM-11 design foundation, #1478); started from the #1478 head 316bc986a |
| Allowed paths | `apps/web/**`, `bun.lock`, this Work Item, FEAT-COM-14 rows in the delivery register, master feature catalog and traceability matrix |

## Source requirements

- Owner approval on 10/12 to adopt shadcn/ui as the primitive layer, with quality over speed.
- Approved mockup `shipde-ops/design-direction/preview.html` (navy sidebar, warm canvas, white cards, one orange primary, teal info, ok/warn/risk tones, pill badges).
- Design audit `shipde-ops/design-audit/REPORT.md`, sections S5 (one date picker, dd/MM/yyyy, presets), S6 (table: nowrap badges, one row action, clamped text), S7 (one Badge with tone and text), S8 (button hierarchy, no filled orange for selection, filled red only in a confirm dialog) and S9 (five empty-state kinds, lookup codes behind "Chi tiết kỹ thuật").
- Owner rule on 10/12: "thêm icon vào thay bớt cho chữ" — icon buttons with names and tooltips, badge icons, initials avatars, carrier chips and two-line clamped cells.

## Decisions

| ID | Decision |
|---|---|
| D1 | `apps/web/components.json` stays the shadcn config (new-york, `@/components/ui`, `@/lib/utils`). `cn` lives in `apps/web/src/lib/utils.ts` (clsx + tailwind-merge). |
| D2 | The shadcn variables are mapped in `apps/web/src/app/shadcn-theme.css`, imported once from `globals.css` after Tailwind. Every variable points at an existing token (`--background` → `--bg-app`, `--ring` → `--border-focus`, `--selected` → `--surface-brand`, …). The file adds no colour; the token block of `globals.css` is unchanged, so the navy-theme change recolours the primitives too. Motion is keyed on the primitives' `data-slot`/`data-state` with the existing motion tokens (no global animation utilities, so older `animate-in` classes in screens stay inert). |
| D3 | Primitives live in `apps/web/src/components/ui`: button (with IconButton), badge, card, tabs, table (with TruncateText), select, popover, calendar, dropdown-menu, dialog, sheet, tooltip, command, separator, Skeleton, avatar, carrier-chip and date-range-picker. Existing file names are kept (`sheet.tsx`, `Skeleton.tsx`). |
| D4 | Button variants render the existing `.btn-primary`, `.btn-secondary` and `.btn-danger` classes plus new `.btn-ghost`, `.btn-link` and `.btn-danger-solid`, so legacy `className="btn-…"` markup and `Button` look the same. Every button style gets one 2px brand focus ring. Secondary buttons get the stronger `--border-strong` edge from the mockup. |
| D5 | Badge tones render the existing `.badge-*` classes, now pill-shaped (radius 999px, 13px/600) with a soft tone border; a new `.badge-neutral` is warm grey instead of the info hue. StatusBadge keeps its props and accepts a lucide icon or `icon="auto"` (tone icon). |
| D6 | The legacy `Sheet` keeps `{ open, onOpenChange, title, children, variant }` and its close button name "Đóng {title}", and becomes a Radix dialog: a bottom sheet below 640px, a centred dialog sized to its content above. Controlled dialogs return focus to the element that opened them. Specs that selected `dialog[open]` now select `dialog[open], [role="dialog"]`. While a modal is open Radix hides the page with `aria-hidden`, so two export specs close the dialog before looking for the launcher and the app-shell palette test counts the sidebar links before opening it. The command palette focuses its search field with `autoFocus` and finds its results under `[role="dialog"]`. The mobile navigation drawer uses the new `drawer` variant. |
| D7 | SectionCard is composed from the Card parts with the same classes, props and heading. EmptyState gains `kind` (first-use, filtered, all-clear, error, forbidden) with Vietnamese default titles and a `details` disclosure "Chi tiết kỹ thuật"; `icon` and `title` become optional. The older OperationalComponents StatusBadge, EmptyState and ConfirmDialog now render the shared Badge, EmptyState and Dialog. |
| D8 | Tabs: Radix tabs with a `line` (underline, counts) and a `segmented` variant; the selected tab uses the brand tint or underline, never filled orange. `/orders/ingestions` uses Tabs. The two mode switches on bank allocations and manual match keep their markup and keyboard handling and take the segmented style. |
| D9 | DateRangePicker: a button showing dd/MM/yyyy – dd/MM/yyyy opens a popover with presets Hôm nay / 7 ngày / 30 ngày / Tháng này and a Vietnamese calendar (Monday first, T2…CN, "Tháng 12/2026", Vietnamese screen-reader labels), two months from 768px and one on a phone. It calls `onChange` once per finished choice (second day, preset, or Xóa with null), never on the first click. FilterBar gains a `date-range` field kind (one picker for two keys, one chip, `onRangeChange` with both ends in one call); existing screens keep their `date` fields until their own redesigns switch over. |
| D10 | AccountMenu (DropdownMenu with initials avatar, role label, personal links and "Đăng xuất") is added in `components/shell/AccountMenu.tsx` but AppShell keeps its current menu. The swap belongs with the navy-theme topbar change so the app-shell specs that open the menu move in the same PR. |

## Acceptance matrix

| ID | Observable outcome | Verification |
|---|---|---|
| AC-COM-14-01 | The shadcn variables resolve to existing tokens and the bridge adds no colour literal. | `src/tests/shadcn-primitives.test.tsx`, style guard |
| AC-COM-14-02 | Buttons, badges, cards, tabs, dialogs and empty states keep their public props and test ids; existing screens render without edits. | Unit tests, full interaction suite |
| AC-COM-14-03 | Every primitive is keyboard operable with a visible 2px brand focus ring, and open dialogs, menus and the date popover have zero Axe findings. | `e2e/shadcn-primitives.interactions.spec.ts` |
| AC-COM-14-04 | DateRangePicker commits once per finished choice, shows dd/MM/yyyy in Vietnamese, offers the four presets and fits a 390px screen with one month. | Unit and interaction tests |
| AC-COM-14-05 | IconButton, StatusBadge icons, Avatar, CarrierChip and TruncateText let screens replace text with named icons and clamp long cells to two lines with a tooltip. | Unit and interaction tests |
| AC-COM-14-06 | Dashboard, shipments, settings-users and one dialog look consistent with the mockup at 1440 and 390. | Before/after screenshots |

## Verification

Recorded in the PR body.

## Follow-up: CSP nonce for the scroll lock (10/12)

CI's accessibility gate caught a production CSP violation at 390px on `/returns/expected`: opening the mobile navigation drawer made Radix's scroll lock (react-style-singleton) inject a style element without the nonce. The root layout now reads the nonce from the policy that `proxy.ts` puts on the request and hands it to `get-nonce` through `components/StyleNonce.tsx`. The CSP is unchanged. All production specs (dashboard, expected returns, waybill tracking, admin root) pass after `next build`.

## Follow-up: confirmation dialogs (10/12)

- D6 / AC-COM-14-02–03: use the shared shadcn Dialog for shipment cancellation, pickup cancellation, handover, settlement period transitions, shop security and entitlements. A backdrop click keeps the decision open. Escape or the back button dismisses an idle decision without submitting. In-flight forms stay locked. Destructive confirmations use the solid danger variant.
- Verification: the shipment regression first found the old primary button. All 56 interactions across the six affected suites pass, including focus return, cancellation and pending Escape. Web typecheck, 261 unit-test files, production build, UI audit and style guard pass. Both production settlement scenarios pass at 390px and 1440px with zero Axe findings.

## WHERE

Follow-up (10/12) in `apps/web/src/components/shell/AppShell.tsx:474`.

- D10: AppShell now uses AccountMenu with the existing role-filtered destinations and current-session logout handler. The trigger and menu retain `account-menu-trigger` and `account-menu`.

## Verify & RED

From `apps/web`, `bun run test` checks the shell units. With the old production build, `bunx playwright test e2e/app-shell.spec.ts -g "explicit logout revokes only"` failed at the missing `account-menu-trigger`. AC-COM-14-03: `e2e/app-shell.spec.ts` covers keyboard focus on the profile item, Escape returning focus to the trigger, mobile profile navigation for a platform admin, and disabled logout while session revocation is pending.
