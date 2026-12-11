# FEAT-COM-11 — Console visual consistency

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-COM-11 |
| Feature ID | FEAT-COM-11 |
| Status | READY_FOR_CODEX |
| Delivery order | 424 |
| Assigned author | Codex, assigned by the shop-owner console operator |
| Difficulty | L2 |
| Reuse Decision | IN_REPO |
| Risk | LOW |
| Branch | feat/feat-com-11-console-consistency-0912 |
| Checkout | 1209-pool-com11 |
| Base | 4212de06fd1065eab61519db7cdaaa5d4dceec37 (FEAT-DASH-01, #1395) |
| Allowed paths | `apps/web/**`, this Work Item, FEAT-COM-11 rows in the delivery register, master feature catalog and traceability matrix |
| Reviewer | Independent cross-family reviewer |

## Source requirements

Shop-owner feedback on 09/12 and three 1440 × 900 screenshots of the dashboard, shipments and COD reconciliation. Follow the visual foundation in DESIGN-SYSTEM-UX-RULES and preserve FEAT-DASH-01 D13/D16 authorized zero counts and drill-downs.

## Decisions

Use 400 for body and control values, 500 for labels, tabs, navigation, chips and secondary buttons, 600 for primary buttons and card titles, and 700 for page titles and tabular KPI numbers. Use the existing 4/8/12/16/24/32px spacing scale. Keep page insets at 16px, with 12px between sections and 16px card padding. Pin the overflow disclosure outside the scrolling list. Show setup steps only on a successful quiet-day response and only for permitted destinations.

## WHERE

`apps/web/src/app/globals.css:752` and `apps/web/src/components/shell/AppShell.tsx:253` own the shared section navigation.

## Acceptance matrix

| ID | Observable outcome | Verification |
|---|---|---|
| AC-COM-11-01 | Form values, labels, tabs, toolbar actions, headings and KPI numbers use their shared role styles. | Computed styles on all three screens |
| AC-COM-11-02 | Tabs and the keyboard-operable overflow menu share one row. A single destination needs no tab bar. | 1440px and 390px browser checks |
| AC-COM-11-03 | Empty shipment and COD results pair an icon and explanation with a relevant next action. | Empty window and filter recovery |
| AC-COM-11-04 | A quiet dashboard offers authorized carrier, order, import and staff setup destinations. | Quiet and populated dashboard tests |
| AC-COM-11-05 | Shared spacing reduces the gap below headers. Keyboard focus and 44px mobile controls remain usable. | Desktop and mobile browser checks |

## Verify & RED

The supplied desktop screenshots show the second overflow row, conflicting control weights and short empty cards. The new quiet-day assertion in `bun test src/tests/role-dashboard-screen.test.tsx` failed on the missing carrier link before implementation (4 passed, 1 failed). All five tests pass with the permission-filtered checklist.

## Verification

| Check | Result |
|---|---|
| Web `bunx tsgo --noEmit -p tsconfig.json`, `bunx oxlint` and `bunx biome lint --diagnostic-level=error .` | Passed. Oxlint reported two existing hook dependency warnings in BankAllocationsPanel. |
| Focused `bun test` | Passed across the dashboard, shell, ingestion handoff, shipment CSV, COD decoder, global search and preservation suites. |
| Web `bun run build` | Passed with the repository's default production bundler. |
| Playwright at 1440 × 900 and 390 × 844 | Dashboard production suite (8), tab row and keyboard regression (2), shipment date/filter/CSV suite (10) passed. COD, role dashboard and color/motion interaction suites passed. |
| Browser measurements on the three reviewed pages | Zero horizontal page overflow and zero Axe A/AA findings. Toolbar actions measured 14px/500, form values 14px/400 and dashboard KPI numbers 32px/700. Mobile field and toolbar heights measured 44px. Local screenshots are in `.lane-context/after-*.png`. |
| `bun scripts/verify-formatting.ts`, `python docs/product-spec/scripts/validate_docs.py`, strict Work Item handoff, secret scan, UI audit and static a11y check | Passed. |
| `bun scripts/verify-visual.ts` | Passed 10/10 after the remerge. Main already includes the visual baseline replacement in #1425. |

## Follow-up: UI QA polish (2026-12-09)

UI QA found small console inconsistencies outside the original three screens. Fixed in one PR:

- MFA setup renders a scannable QR locally from `provisioning_uri`, with the manual key kept as fallback. Pinned OSS reuse: [qrcode.react 4.2.0](https://www.npmjs.com/package/qrcode.react/v/4.2.0) (SPDX ISC), no transitive dependencies.
- Admin overview and `/admin/shops` label and count restricted, suspended and closed shops in Vietnamese.
- Forms that validate in the app (`/admin/shops/new`, shop profile, warehouse) set `noValidate`, so the browser's English tooltips no longer replace Vietnamese field messages.
- `/returns/scan` focuses the waybill field on load and after every scan.
- `/shipping-options/serviceability` shows a 400 with field errors as a validation error and marks the named fields.
- `/orders/source-imports` lists the required columns on a header error, offers the sample CSV, labels row issues in Vietnamese and no longer counts invalid cells as filled.
- An explicit sign-out lands on the login screen. The signed-out panel no longer mentions hidden notifications.
- View-only warehouse users see role-appropriate copy without permission codes.
- The account menu shows the Vietnamese role label. The mobile breadcrumb no longer starts with a bare separator.

Verification: web `bunx tsgo --noEmit`, `bun run test` (245 files passed), oxlint and biome on changed files.

## Follow-up: design foundation (2026-12-10)

Source: owner feedback on 10/12 that every screen looks plain white and monotonous. The owner delegated the visual decisions to Claude; the choices below are recorded as delegated decisions.

Root cause: `--bg-app` (#fdfcfb) and `--bg-card` (#fff) were nearly identical, so a page read as one white sheet, and screens rarely used the brand palette or status tokens for emphasis.

Decisions (delegated, 10/12):

- Canvas `--bg-app` becomes the warm grey #f4f2ef. Cards stay white with `--border-card` #e4e0da and `--shadow-card`. Table stripes move to `--bg-stripe` #faf9f7. New tokens: `--shadow-card-hover`, `--section-header-bg`/`-text`/`-border`, and a light brand surface (`--surface-brand` = brand-50, `--surface-brand-strong`, `--surface-brand-border`, `--surface-brand-text` = brand-800) for highlights.
- Contrast on the new canvas: text-muted 5.6:1, primary (brand-700) 4.9:1, status texts at least 6.3:1, control border 3.4:1. A unit test recomputes these from `globals.css`.
- Shared building blocks live in `apps/web/src/components/ui` (where PageHeader, EmptyState and StatTile already were). PageHeader gains description, icon, breadcrumb, secondary and primary action slots. New: SectionCard, StatCard (tones ok/warn/risk/info/brand, icon, link or pressed toggle), FilterBar, StatusBadge (tone-based, with shipment and staff status maps). EmptyState gains `action` and a `plain` variant for use inside a SectionCard. StatTile gains `icon` and the info/brand tones. Every API change is additive.
- FilterBar applies every change on its own, with no separate "Lọc" step. Selects and dates apply on change. Search and text fields apply on Enter or blur. Rarely used filters sit behind "Thêm bộ lọc". The filters in force show as removable chips, with "Xóa lọc" to clear them all. A refused value stays in the browser with its message.
- First screens adopted: `/dashboard` (page icon and description, KPI icons and tones), `/orders` and `/shipments` (PageHeader, FilterBar, SectionCard and tone badges for shipment status; the filtered-empty state offers "Xóa lọc"), and `/settings/users` (PageHeader, brand sub-tabs and StatusBadge). `/exceptions` is untouched because another agent is redesigning it.

Verification: web `bunx tsgo --noEmit`, `bun run test` (257 files passed), the new `src/tests/design-foundation.test.tsx` (9 tests), `bun tools/factory/style-money-guard.mjs` (0 violations), and biome and oxlint on the changed files. Interaction suites for shipment-list (11, rewritten for apply-on-change), role-dashboard, source-order, the user list, invite, export, bulk status, saved views, ui-colors, permission-gate and related suites: 129 passed. After `next build`, the default Playwright config ran a11y, app-shell, settings-users-a11y, order-ingestion handoff and source-order address responsive, the FEAT-DASH-01 production suite and notification-center: 75 passed, all with zero Axe findings.

Review fixes on PR #1478 (10/12):

- P1: in Chromium, typing a date reports 0002-…, 0020-… and 0202-… before the year is complete. FilterBar date fields now keep a local draft. A change applies only once the value is a complete real date from year 1000 on. Anything else applies on Enter or blur and is then refused with its message. The shipment `isDay` and the orders date check also reject years before 1000.
- New interaction tests type the dates digit by digit and assert exactly one request (and, on `/shipments`, one history entry). There is also a new `/orders` filter-bar suite, `e2e/source-order-list.interactions.spec.ts`.
- P2: the dashboard "Ngoại lệ mở" tile is warn when cases are open and ok when there are none. The "Hoàn chờ nhận" tile is warn when returns are waiting and neutral when none are. Disabled `.btn-primary` and `.btn-secondary` buttons and the users pager now render readable grey (text-muted on bg-hover, 5.3:1) instead of 50% opacity.
- DESIGN.md still lists the old `--bg-app`. It is outside this Work Item's allowed paths, so it was left unchanged.

Polish P2s from the second review (10/12):

- Retyping the day or month of a filled date no longer applies twice. A complete date now applies after 400 ms without further keys, or at once on Enter or blur.
- The staff and invitation sub-tabs on `/settings/users` are now WAI-ARIA tabs: tablist, tab with `aria-selected` and `aria-controls`, and tabpanel. They support Arrow, Home and End keys with a roving tabindex.
- A disabled primary button keeps a faint brand cue: brand-800 on brand-100, 5.9:1 contrast.

### Raw identifier copy sweep: app routes and shared components (2026-12-10)

User-visible labels, hints and messages in app routes and shared components no longer show the word UUID, snake_case field names, raw enum values or spec ids (BR-*, AC-*); they use Vietnamese wording or the existing label maps. Input names, API requests and validation rules are unchanged; the specs that asserted the old text assert the new text. Drafted by a ChatGPT Dot from origin/main, applied and verified by Claude.

### Raw identifier copy sweep: features d–z (2026-12-10)

User-visible labels, hints and messages in features d–z no longer show the word UUID, snake_case field names, raw enum values or spec ids (BR-*, AC-*); they use Vietnamese wording or the existing label maps. Input names, API requests and validation rules are unchanged; the specs that asserted the old text assert the new text. Drafted by a ChatGPT Dot from origin/main, applied and verified by Claude.

### Raw identifier copy sweep: features a–c (2026-12-10)

User-visible labels, hints and messages in features a–c no longer show the word UUID, snake_case field names, raw enum values or spec ids (BR-*, AC-*); they use Vietnamese wording or the existing label maps. Input names, API requests and validation rules are unchanged; the specs that asserted the old text assert the new text. Drafted by a ChatGPT Dot from origin/main, applied and verified by Claude.

## Follow-up: shipment and order creation-date filters (2026-12-10)

- Decision: use one “Ngày tạo” calendar under “Thêm bộ lọc” on both lists. Keep the two independently removable date chips, including their labels and test IDs. A one-sided shipment link shows “Từ” or “Đến” on the picker.
- Acceptance: a finished range or preset applies both `created_from` and `created_to` in one request. Dismissing a partial choice keeps the applied filters. Shipments add one history entry per change and restore the previous bounds on Back. Orders keep filters out of the address.

### Visual design review fixes (Dot rd-202, 2026-12-10)

Static design-review P1 fixes drafted by a ChatGPT Dot (layout at 390px, raw identifiers, duplicated controls, empty-state copy); behaviour, API calls and test ids unchanged; verified by Claude.

### Visual design review fixes (Dot rd-201, 2026-12-10)

Static design-review P1 fixes drafted by a ChatGPT Dot (layout at 390px, raw identifiers, duplicated controls, empty-state copy); behaviour, API calls and test ids unchanged; verified by Claude.

### Dashboard production spec follow-up (2026-12-10)

- The dashboard error and forbidden states now use the shared empty state, so the `alert` role sits on its message block. The forbidden state names who to ask instead of the raw `order:view` permission code. `e2e/feat-dash-01-dashboard.production.spec.ts` asserts both, and its 10 tests pass against a production build.
- Presets and the calendar highlight resolve the current Vietnam civil day each time the picker opens; manually picked dates keep their original calendar values.
- Either open-ended action applies one bound and clears the other in one request (and one shipment history entry); dismissing an unfinished choice still changes nothing.
- The first click announces “Đã chọn … · chọn ngày thứ hai” because the selected day can become either bound. `e2e/shadcn-primitives.interactions.spec.ts` checks the exact announcement, zero callbacks after the first click and one callback with both dates after the second.

UAT follow-up (2026-12-11): three screens still showed raw identifiers during the real GHN staging run: the shipment draft ("Đơn gốc" + order UUID), the warehouse address confirmation ("79 / 760 / 26740 · reference label") and live-quote result cards (account UUID, reason enum, "Độ trễ: 0 ms"). They now show a "Xem đơn gốc" link, place names with codes inside "Chi tiết kỹ thuật", and the carrier label with Vietnamese reasons. Interaction suites for address confirmation, live quotes, shipment draft and warehouse pickup pass (22).

### Carrier statement UAT labels and technical references (2026-12-11)

- Carrier statement issue filters, active filters, groups, and rows show Vietnamese labels without raw codes. The original filter values and requests stay unchanged.
- Promotion confirms the scoped carrier account label, statement revision and filename, and the period date range when known. The full IDs, source-file and replacement lineage, checksum, and lookup references remain available under collapsed “Chi tiết kỹ thuật”. Carrier-provided batch references remain visible for reconciliation.
- The manual period entry remains available in technical details when the period list cannot be read. This changes presentation only, not authorization, the promotion payload, exact replay, or period enforcement.

- 2026-12-11: The upload validation card reflects a verified 201 promotion or 200 replay for the displayed import and revision. Pending or failed requests do not change the promotion copy; validation warnings and line counts remain visible.
