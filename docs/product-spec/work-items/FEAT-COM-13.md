# FEAT-COM-13 — Console navy theme

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-COM-13 |
| Feature ID | FEAT-COM-13 |
| Status | READY_FOR_CODEX |
| Delivery order | 429 |
| Assigned author | Claude, assigned by the shop-owner console coordinator |
| Difficulty | L2 |
| Reuse Decision | IN_REPO |
| Risk | LOW |
| Branch | feat/1210-navy-theme |
| Checkout | 1210-navy-theme |
| Base | 316bc986a9e467913ce0aa83a11795658cbae345 (FEAT-COM-11 design foundation, #1478) |
| Allowed paths | `apps/web/**`, `DESIGN.md`, this Work Item, FEAT-COM-13 rows in the delivery register, master feature catalog and traceability matrix |
| Reviewer | Independent cross-family reviewer |

## Source requirements

The owner approved the mockup `shipde-ops/design-direction/preview.html` on 10/12 ("làm liền đi") after finding every screen plain white and monotonous. The mockup carries the sign-in panel's navy, teal and orange into the console. A second owner rule on 10/12 ("thêm icon vào thay bớt cho chữ. thấy có ô mà 3 dòng chữ kìa") asks for icons in place of extra words and no three-line cells. DESIGN.md and DESIGN-SYSTEM-UX-RULES still apply: one primary brand colour, WCAG AA and visible focus.

## Decisions

- D1 Navy sidebar and mobile drawer: background #0e1a2b, hover #16263b, active item #22364f with white semibold text and a 3px #ef6a34 bar on its left edge, item text #c4cfdd, group labels #8495ab at 11px/600 uppercase, an orange logo tile and red count badges. Every colour is a `--sidebar-*` token. Focus rings on navy use brand-400.
- D2 Palette: canvas #f3f1ed, card border #e4dfd8, teal #0f766e as the secondary hue for information and "đang vận chuyển" (`--status-info-*`), primary stays #c23807. KPI tiles and cards show their tone as a 4px left stripe, and a risk figure is red. Shared table headers are muted semibold on the stripe tone, with no column lines.
- D3 Font: Be Vietnam Pro (400/500/600/700, latin and vietnamese) replaces Inter, self-hosted through `next/font/google`. JetBrains Mono stays for codes and money, and numbers keep `tabular-nums`.
- D4 Top bar and header: a white 56px top bar with a muted breadcrumb trail, the current page in ink and a round teal avatar. PageHeader keeps one icon tile, title, one line of description and at most one primary button. When a page passes no icon, the header uses the icon of the page's own navigation destination.
- D5 Icons instead of words: every sidebar destination already has a required lucide icon, and a unit test now checks it. Shared card lines and plain table cells wrap to two lines at most from 768px, with the full text as a tooltip (`.clamp-2`). The users table shows name and role on one line and the email on the second. Icon-only shell controls carry an `aria-label` and a matching `title`.

## WHERE

`apps/web/src/app/globals.css` (tokens, shell, KPI stripe, tables, `.clamp-2`), `apps/web/src/app/layout.tsx` (fonts), `apps/web/src/components/shell/AppShell.tsx`, `apps/web/src/components/ui/*` and `apps/web/src/components/UserManagementTab.tsx`.

## Acceptance matrix

| ID | Observable outcome | Verification |
|---|---|---|
| AC-COM-13-01 | The sidebar and the mobile drawer are navy with the approved active, hover, label and badge colours. Text and focus rings keep WCAG AA. | `src/tests/navy-theme.test.tsx` contrast checks, Axe on `.shell-sidebar` in `e2e/app-shell.spec.ts`, 1440 and 390 screenshots |
| AC-COM-13-02 | Canvas, card border and teal info tokens match the mockup, and every text token keeps 4.5:1 on canvas and card. | `design-foundation` and `navy-theme` unit tests, `ui-colors` interaction suite |
| AC-COM-13-03 | Be Vietnam Pro with the Vietnamese subset is the UI font, and JetBrains Mono stays for codes. | Layout unit test and screenshots |
| AC-COM-13-04 | Every page header and sidebar destination shows an icon, and icon-only controls have a label and a tooltip. | Unit tests and screenshots |
| AC-COM-13-05 | At 1440px no shared card line or plain table cell wraps past two lines. The full text is the tooltip. | `navy-theme` DataTable test and the users screenshot |

## Verification

| Check | Result |
|---|---|
| Web `bunx tsgo --noEmit` | Clean |
| Web `bun run test` | 258 files passed, including the new `navy-theme.test.tsx` (7 tests) |
| Biome format and lint, oxlint on the changed files | Clean |
| `bun tools/factory/style-money-guard.mjs` | 0 violations |
| Interaction suites (`ui-colors`, `role-dashboard`, `shipment-list`, `user-list`, `user-bulk-status`, `user-bulk-status-session`, `user-saved-views`, `source-order-list`, `permission-gate`) | 59 passed |
| `next build` plus the default Playwright config (`app-shell`, `a11y`, `settings-users-a11y`, `feat-dash-01-dashboard.production`, `order-ingestion-handoff.responsive`, `exception-workbox.responsive`) | 68 passed, with zero Axe A/AA findings |
| Screenshots at 1440 and 390 of dashboard, shipments, exceptions and settings-users, plus the drawer and a sidebar focus ring | Before and after PNGs in `shipde-ops/navy-theme` |

## Follow-up

- `/exceptions` keeps its own header without an icon tile, because another lane is redesigning that screen. It picks up the navy frame, palette, font and table header style.
- The sidebar has no per-destination counts yet. The red badge style is ready for when the navigation carries them.
- Other custom tables that do not use the shared DataTable still need the two-line rule as they are adopted.
