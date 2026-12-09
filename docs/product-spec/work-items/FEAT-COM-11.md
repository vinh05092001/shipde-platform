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
