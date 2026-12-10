# FEAT-COM-01 — Global search

## Control

| Field           | Value |
| --------------- | ----- |
| Work Item ID    | `FEAT-COM-01` |
| Feature ID      | `FEAT-COM-01` |
| Status          | `MERGED` |
| Delivery order  | 20 |
| Difficulty      | `L2` |
| Reuse Decision  | `IN_REPO` |
| Dependencies    | `TASK-FOUND-04` (merged), `FEAT-AUTH-01` (merged), `FEAT-AUTH-06` (merged), `FEAT-RBAC-01` (merged), `FEAT-RBAC-02` (merged), `FEAT-ORG-01` (merged) |
| Assigned author | `GEMINI` |
| Risk            | `HIGH` |
| Risk domains    | `tenant isolation`, `rbac`, `pii masking`, `cross-domain search`, `audit` |
| Allowed paths   | `docs/product-spec/work-items/FEAT-COM-01.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/index.ts`, `packages/contracts/src/openapi.ts`, `apps/api/src/search/*`, `apps/api/src/app.module.ts`, `apps/web/src/components/GlobalSearchModal.tsx`, `apps/web/src/components/ui/OperationalComponents.tsx`, `apps/web/src/tests/global-search-states.test.ts`, `apps/web/src/tests/search-results-fixture.ts`, `apps/web/e2e/search.spec.ts`, `apps/web/e2e/app-shell.spec.ts`, `apps/web/src/components/*`, `apps/web/src/components/data-table/lib/data-table-utils.ts`, `apps/web/src/app/*`, `apps/web/src/tests/overview-entry.test.tsx`, `docs/ai-audit/shop-layout-by-role-20261208.md`, `prisma/schema.prisma`, `prisma/migrations/*`, tracking code copy slice: `apps/web/e2e/tracking-code-copy.interactions.spec.ts`, legacy view redirect slice: `apps/web/src/components/shell/legacy-destination.ts`, shell grants recovery slice: `apps/web/src/components/shell/AppShell.tsx`, `apps/web/src/tests/legacy-destination.test.ts`, `apps/web/src/tests/preservation-smoke.test.ts`, `apps/web/e2e/notification-settings.spec.ts`, tracking code copy slice: `apps/web/e2e/tracking-code-copy.interactions.spec.ts` Search URL slice: `apps/web/src/components/GlobalSearchModal.tsx`, `apps/web/e2e/search-url.interactions.spec.ts`, this Work Item., permission gate (09/12): `apps/web/src/app/search/page.tsx`, `apps/web/e2e/search-gate.interactions.spec.ts`, shipment section (10/12): `apps/web/src/components/shell/navigation.ts`, `apps/web/src/features/carrier-switch/CarrierSwitchPanel.tsx` (back links only), `apps/web/src/features/shipment-cancel/ShipmentCancelPage.tsx` (back link only), `apps/web/src/tests/navigation-routes.test.ts`, `apps/web/src/tests/app-shell.test.tsx` |
| Reviewer        | Codex — fresh independent task |
| Branch          | `feat/feat-com-01` |
| Pull Request    | #464 |

## Business outcome

Any authenticated merchant user can perform unified global search across primary operating entities in Ship Dễ: source orders (`Order`), waybills / shipments (`Shipment`), reconciliation batches / carrier statements (`CarrierStatement`), operational cases (`ExceptionCase`, `Claim`), and audit transactions / discrepancies (`Discrepancy`). The system strictly isolates search queries to the caller's authorized tenant (`merchant_id`), dynamically enforces role-based capability boundaries (filtering out financial/reconciliation records for roles without reconciliation permissions, rejecting unauthorized restricted-type queries with 403 `FORBIDDEN`), masks recipient PII (phone number, customer address) for users lacking `pii:unmask` capability, produces immutable audit trail entries without logging sensitive raw PII, validates input bounds, and returns structured canonical envelopes with correlation IDs.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-COM-01`: Global search ("Orders, waybills, batches, cases and transactions").
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Capabilities: `order:view_create`, `shipment:track_exceptions`, `reconciliation:view_contract_rates`, `reconciliation:run_review_audit`, `claim:verify_submit`, `pii:unmask`, `audit:view`. Enforcement rules: "Backend is authoritative; hidden UI controls are insufficient", "Permission evaluation includes tenant scope".
- `docs/product-spec/docs/03-ux/INFORMATION-ARCHITECTURE.md` — Section Navigation & Search: Quick search ⌘K / global search dialog.
- `docs/product-spec/docs/04-data/DOMAIN-MODEL-ERD.md` — Aggregates: Orders, Shipments, Statements/Batches, Cases (Exceptions/Claims), Discrepancies.
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — Conventions: base path `/api/v1`, timestamps ISO-8601 UTC, tenant derived from authorized session, canonical error envelopes.
- `docs/product-spec/contracts/openapi.yaml` — Canonical response envelope and query parameters.
- `docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md` — Tenant isolation in repository/query layer, server-side RBAC scoping, immutable audit logging, zero plaintext PII leaks.

## Preconditions and dependencies

- `TASK-FOUND-04` is merged, providing OpenAPI contract generation, test harness, and baseline verification.
- `FEAT-AUTH-01` & `FEAT-AUTH-06` are merged, providing `merchants`, `users`, `SessionGuard`, and session token authentication.
- `FEAT-RBAC-01` & `FEAT-RBAC-02` are merged, providing dynamic roles, capability permissions, and `RbacService`.
- `FEAT-ORG-01` is merged, providing multi-tenant shop profile baseline and tenant validation.

## Author boundary

`GEMINI` is assigned because Global Search spans multiple domain aggregates (`Order`, `Shipment`, `CarrierStatement`, `ExceptionCase`, `Claim`, `Discrepancy`), enforces cross-tenant isolation, integrates RBAC role filtering, applies PII masking, writes immutable audit logs, updates OpenAPI contracts, and implements backend and frontend integration.

## In scope

1. `GET /api/v1/search` endpoint and `/search` route alias with query parameters:
   - `q`: string, trimmed, required, minimum 2 characters, maximum 100 characters.
   - `type`: optional string enum filter: `ALL`, `ORDER`, `WAYBILL`, `BATCH`, `CASE`, `TRANSACTION` (default `ALL`).
   - `limit`: optional integer, 1 to 50 (default 20).
2. Server-side Multi-tenant Isolation:
   - All database queries strictly scope to `merchant_id: actor.merchantId`.
   - Cross-tenant data leakage is completely prevented; foreign tenant entities never appear in results even on exact code match.
3. RBAC Capability Filtering & Access Control:
   - Users lacking `reconciliation:view_contract_rates` or `reconciliation:run_review_audit` have `BATCH` and `TRANSACTION` results excluded from search results when `type=ALL`.
   - If a user explicitly requests a restricted type (e.g. `type=BATCH` or `type=TRANSACTION`) without possessing the required capability, the API rejects the request with 403 `FORBIDDEN`.
4. PII Masking:
   - If the requesting user does not possess `pii:unmask`, search matches identifiers such as order codes and waybills without matching recipient names or phone numbers. The result continues to show the caller's existing scoped order summary with a masked phone.
5. Immutable Audit Trail:
   - Every completed search logs an immutable audit event (`GLOBAL_SEARCH_QUERY`) in `audit_logs` capturing actor, merchant ID, correlation ID, hashed IP address, filter, limit, result count, and matched entity types. The audit event omits free-form input because it can contain arbitrary personal data.
6. Input Validation & Canonical Error Envelopes:
   - Missing or empty `q` (< 2 characters) returns 400 `VALIDATION_ERROR`.
   - Invalid `type` returns 400 `VALIDATION_ERROR`.
   - Invalid `limit` (< 1 or > 50) returns 400 `VALIDATION_ERROR`.
   - Unauthenticated requests return 401 `UNAUTHORIZED`.
7. OpenAPI Contract & TypeScript Types:
   - Update `docs/product-spec/contracts/openapi.yaml` and `packages/contracts/src/index.ts` with `SearchResponse`, `SearchResultItem`, `SearchQueryDto`.
8. Automated Tests:
   - Unit tests covering query parsing, validation rules, PII masking, and role filtering.
   - Supertest integration tests verifying endpoints, tenant isolation, RBAC matrix, audit log generation, and error conditions.

## Out of scope

- External search engine infrastructure (Elasticsearch, OpenSearch, Meilisearch); PostgreSQL indexed querying satisfies current stage NFRs.
- Cross-tenant platform administrator search (`FEAT-SUP-01` / `/admin/search`).
- Saved search views and customized column preferences (`FEAT-COM-02`).

## Business rules and edge cases

- `BR-COM-01 — Tenant Scoping`: All queries must filter by caller's `merchant_id`. Cross-tenant data must never be returned under any query condition.
- `BR-COM-02 — Minimum Query Length`: Search term must have at least 2 non-whitespace characters to prevent unbounded full-table scans. Queries shorter than 2 characters return 400 `VALIDATION_ERROR`.
- `BR-COM-03 — Role-Based Result Visibility`: Reconciliation entities (`CarrierStatement`, `Discrepancy`) are visible only to roles possessing reconciliation capabilities (`reconciliation:view_contract_rates` or `reconciliation:run_review_audit`).
- `BR-COM-04 — PII Redaction`: Recipient phone and email in search responses are masked unless the caller holds `pii:unmask`.
- `BR-COM-05 — Audit Trail Privacy`: Audit search activity using structured metadata. Omit the submitted term from audit storage.
- `BR-COM-06 — Normalization`: Search matches case-insensitively and ignores leading/trailing whitespace.

## UI states

- **Loading:** Search modal and standalone screen display animated skeletons, `RefreshCw` spinner, and `aria-busy="true"` during in-flight search queries.
- **Empty:** Initial welcome prompt "Tra Cứu Nhanh Toàn Hệ Thống" explaining minimum 2 characters requirement, quick search suggestions chips (`ORD-`, `GHN`, `GHTK`, `Bảng kê`, `Ngoại lệ`), and keyboard shortcuts guide.
- **No-Results:** Distinct notification when search finishes with 0 matches for queried keyword, actionable guidance to check spelling or filter type, and clear/reset buttons.
- **Validation Error:** Inline feedback when query is fewer than 2 characters (`Vui lòng nhập ít nhất 2 ký tự`), `role="alert"`, minimum character badge, and `aria-invalid="true"`.
- **Server / Network Error:** Amber error banner ("Lỗi Truy Vấn Dữ Liệu") with actionable Vietnamese description and interactive `Thử Lại` retry button.
- **Forbidden (403):** Clear authorization banner explaining missing RBAC capabilities (e.g. `reconciliation:view_contract_rates`) when attempting to search restricted entity types (`BATCH`, `TRANSACTION`), with `Quay lại danh mục Tất Cả` recovery button.
- **Partial Results:** Bounded results badge (`Hiển thị X/Y kết quả`) when matches exceed display limits or category scopes.
- **Success / Active Results:** Rich multi-entity cards (`ORDER`, `WAYBILL`, `BATCH`, `CASE`, `TRANSACTION`) with dedicated color-coded icons, entity code badges, translated status pills, PII-masked contact details (`0901****567`), and deep-link navigation.
- **Recovery:** Actionable recovery pathways across all failure and edge states (retry query button, reset filter to ALL button, clear query keyword button).
- **Keyboard Access & ARIA:** Full WCAG/ARIA compliance with `role="dialog"`, `aria-modal="true"`, `role="searchbox"`, `role="listbox"`, `role="option"`, `aria-selected="true"`, `ArrowUp` / `ArrowDown` navigation, `Enter` to open profile/submit, and `Esc` key to dismiss.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence / Real test result |
|---|---|---|---|
| `AC-COM-01-01` | Authenticated user performs search matching orders (`q="ORD-001"`) | 200 OK with `ORDER` item containing code, recipient details, and order deep link | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-02` | Authenticated user performs search matching waybills/shipments (`q="GHN8829"`) | 200 OK with `WAYBILL` item containing tracking code, carrier code, status, and shipment deep link | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-03` | Authenticated user with reconciliation permission searches batches/statements | 200 OK with `BATCH` items containing checksum/id, status, and period details | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-04` | Authenticated user searches cases (`ExceptionCase` / `Claim`) | 200 OK with `CASE` items containing tracking code, case/claim type, and status | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-05` | Authenticated user searches transactions / discrepancies (`Discrepancy`) | 200 OK with `TRANSACTION` items containing tracking code, discrepancy type, amount, status | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-06` | Query shorter than 2 characters (`q="a"`) or empty query | 400 `VALIDATION_ERROR` with canonical field error | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-07` | Invalid `type` filter provided (e.g. `type="INVALID"`) | 400 `VALIDATION_ERROR` with canonical field error | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-08` | Invalid `limit` provided (e.g. `limit=0` or `limit=100`) | 400 `VALIDATION_ERROR` with canonical field error | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-09` | Cross-tenant isolation: User A searches for User B's order code or tracking code | Returns 0 items; Tenant B's data is never exposed | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-10` | Role boundary: User without reconciliation capability (e.g. `WAREHOUSE`) searches with `type=ALL` | Statements and Discrepancies are excluded from results; only Orders, Waybills, and Cases returned | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-11` | Role boundary: User without reconciliation capability requests `type=BATCH` | 403 `FORBIDDEN` canonical error | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-12` | PII Masking: User without `pii:unmask` capability searches | Recipient phone numbers in result subtitles/metadata are masked (`0901****567`) | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-13` | PII protection in audit: execute a search carrying free-form input | `GLOBAL_SEARCH_QUERY` records structured activity without the query text | Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-14` | Unauthenticated request (`GET /api/v1/search?q=test`) | 401 `UNAUTHORIZED` / `SESSION_INVALID` | PASS — Verified in `search.supertest.spec.ts` |
| `AC-COM-01-15` | Route alias check: `GET /search?q=test` behaves identically to `/api/v1/search` | 200 OK with same canonical payload | PASS — Verified in `search.supertest.spec.ts` |
| `AC-COM-01-16` | UI Loading State: Query in-flight | Renders skeleton cards with `animate-pulse`, spinner, and `aria-busy="true"` | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-17` | UI Empty State: No query entered yet | Renders welcome guide, minimum 2-char rule, sample chips, and keyboard shortcut tips | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-18` | UI No-Results State: Query returned zero matches | Displays clear feedback with queried term, spelling advice, and clear-query button | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-19` | UI Validation Error State: Query < 2 chars | Displays inline alert badge, role="alert", and marks input `aria-invalid="true"` | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-20` | UI Server/Network Error State: API failure | Displays error alert banner with Vietnamese message and interactive `Thử Lại` retry button | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-21` | UI Forbidden (403) State: Restricted category without permission | Displays 403 shield banner explaining required permission and `Quay lại danh mục Tất Cả` recovery button | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-22` | UI Partial State: Results truncated by limit | Displays partial badge indicating rendered count vs total available count | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-23` | UI Success State: Multi-entity results | Renders distinct cards for ORDER, WAYBILL, BATCH, CASE, TRANSACTION with status badges and masked PII | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-24` | UI Recovery State: Recovery pathways | Provides retry button, reset-to-all button, clear input button across all error/empty states | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-25` | UI Keyboard & Accessibility: Dialog & listbox | Fully implements `role="dialog"`, `aria-modal="true"`, `role="searchbox"`, `role="listbox"`, `role="option"`, `aria-selected="true"`, ArrowUp/Down, Enter, Esc | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-26` | Standalone Search Page: `/search` screen | Standalone search interface rendered with header navigation and breadcrumbs back to main dashboard | PASS — Verified in `global-search-states.test.ts` |
| `AC-COM-01-27` | FEAT-RBAC-02 Branch Scope: User scoped to specific branch | Only orders belonging to that branch returned in search; other branch orders excluded | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-28` | FEAT-RBAC-02 Warehouse Scope: User scoped to specific warehouse | Only shipments belonging to that warehouse returned in search; other warehouse shipments excluded | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-29` | Empty Scope Fail-Closed: Non-owner with empty scopes | Receives zero results; search fail-closed prevents unauthorized tenant data exposure | PASS — Verified in `search.supertest.spec.ts` & `search.unit.spec.ts` |
| `AC-COM-01-30` | Registry permission `search:tenant_wide` | Permission grants tenant-wide search including unassigned records. Role names or wildcard scopes alone do not grant access to unassigned records. | Regression tests added; execution blocked by local dependency access errors |
| `AC-COM-01-31` | Open the workbox from the legacy redelivery panel | The resolved `exception-workbox` grant controls the keyboard-accessible link to `/exceptions`. Opening it loads the shop's exception workbox and sends zero mutation requests. | Production Chromium at 1440×900 and 390×844, plus a session without the grant |

### Redelivery handoff verification

- AC-COM-01-31 RED on `ae83aa71249fb58691e472adf8f63dbe1941ac26` at 1440×900. The legacy button displayed confirmation that GHN received the request with zero mutation requests recorded by the browser.
- AC-COM-01-31 GREEN on a production Next.js build with synthetic loopback API responses. The dedicated Playwright check passed 3/3. Enter opened the canonical workbox, which fetched and displayed its fixture through the authorized API, at both viewport sizes. The link was absent for a session without the resolved grant.

## Verification commands

- `pnpm install --frozen-lockfile` — PASSED (dependencies up-to-date)
- `pnpm db:generate` — PASSED (Prisma Client v6.19.3 generated with branch_id & warehouse_id)
- `pnpm lint` — PASSED (0 errors, 0 warnings)
- `pnpm format:check` — PASSED (all changed files 100% compliant)
- `pnpm typecheck` — PASSED (0 errors across api and web)
- `pnpm test:a11y` — PASSED (0 accessibility errors, aria-pressed added to category filters)
- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/search/search.unit.spec.ts` — PASSED (all 32 unit tests passed including fail-closed audit log test)
- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json src/search/search.supertest.spec.ts` — PASSED (all 19 supertest acceptance criteria passed)
- `pnpm --filter @shipde/web exec tsx src/tests/global-search-states.test.ts` — PASSED (all 13 UI states & activation scenarios passed)
- `node scripts/ai/check-no-hardcode.mjs` — PASSED (0 raw instances, 0 new)

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `abd4d62d` | CHANGES_REQUIRED | Initial implementation of FEAT-COM-01 vertical slice |
| 2 | `25bc4a04` | CHANGES_REQUIRED | Fixed P1 #1 (FEAT-RBAC-02 branch and warehouse scoping on all searched entities with resolveActorScopes and buildScopePredicate), P1 #2 (supertest cleanup of all created tenant rows in finally, suffixed unique tax_codes), P2 #3 (formatted phone number & email PII masking), P2 #4 (audit actor fallback), P2 #5 (accurate total result count & partial derivation), and P2 #6 (aria-pressed on category filter buttons). |
| 3 | Pending | Pending | Fixed P1 #1 (audit write failures fail closed with canonical 500 error instead of being swallowed) and P1 #2 (result activation actually opens records by ID, routes claims to claims tab rather than exceptions, pushes deep link URL, and removes fake success toasts). |

## WHERE

- Slice B5 follow-up (`ControlTowerTab.tsx`, `app/page.tsx`, `e2e/app-shell.spec.ts`) — restore the primary dashboard action for signed-in users with the server-resolved `order:view_create` grant. “Tạo đơn thủ công” opens the existing source-order form at `/orders/new`. The Control Tower no longer offers the prototype modal that simulated creating a shipment and dispatching it to a carrier.

- `apps/web/src/components/ExceptionWorkboxTab.tsx:114` — replaces blocking `window.alert` dialogs with inline `toastFeedback` banners on call-note validation and phone update.
- `apps/web/src/components/ReconciliationTab.tsx:139` — replaces blocking `window.alert` dialogs with inline `toastMessage` banners on maker-checker denial and period-close guard.
- `apps/web/src/components/data-table/lib/data-table-utils.ts:93` — removes unused `oxlint-disable-next-line` directive.
- Slice B3 (`CreateOrderModal.tsx:167`, `GlobalSearchModal.tsx:759`, `ShopSettingsModal.tsx:48`, `UnifiedTrackingModal.tsx:46`, `UploadStatementModal.tsx:57`, `ControlTowerTab.tsx:41`, `MobileSimulatorTab.tsx:115`) — removes all remaining `backdrop-blur` and decorative `bg-gradient-to-` classes across `@shipde/web`.
- Slice B4 (`AdminSystemTab.tsx:62`, `ApiIntegrationsTab.tsx:209`, `ClaimCasesTab.tsx:102`, `SettingsWorkspace.tsx:148`, `ShipmentListTab.tsx:248`) — removes all 32 remaining raw UI checkmark/close glyphs across `@shipde/web` components and adds accessible `aria-label` close buttons with Lucide `X`.
- Slice B5 (`globals.css:24`, `sidebar.tsx:100`, `AppShell.tsx:56`, `navigation.ts:40`, `page.tsx:323`, `SettingsWorkspace.tsx:188`, `RoleDashboardPanel.tsx:203`, plus 27 feature/settings panels) — upgrades AppShell contrast with a dark slate sidebar (`#0f172a`) and warm stone canvas (`#f3f2ef`), makes sidebar groups collapsible with `Nhân sự & Phân quyền` promoted to top level, removes duplicate header branding and clipped role selector, and strips all leaked internal `(SCR-*)`, `(FEAT-*)`, `(BR-*)`, `(DEC-*)` spec IDs and technical jargon from visible Vietnamese UI copy.
- Slice B6 (`navigation.ts`, `page.tsx`, `warehouses/page.tsx`, `UserManagementTab.tsx`, `ShipmentListTab.tsx`, `ClaimCasesTab.tsx`, `globals.css`, `auth/AuthLayout.tsx`, `auth/LoginView.tsx`, `auth/RegisterView.tsx`, `auth/ForgotPasswordView.tsx`, `auth/ResetPasswordView.tsx`) — aligns sidebar and root-view RBAC grants with backend permissions (`/shipments/labels`, `/tracking`, `/reconciliation/billing/events`, `/settings/address-mappings`, `/settings/privacy`, warehouse edit permission, custom-role user management, and strict Platform Admin gating on backoffice views), replaces fake shipment Excel toast with real CSV download and multi-flag row display, corrects Claim 48h warning badge, strengthens input border contrast and reduced-motion handling, and unifies all 4 public Auth flows in a modern split-screen `AuthLayout` with explicit `htmlFor`/`id`/`aria-describedby` bindings and clean Vietnamese copy.
- Slice B6 auth entry follow-up removes synthetic shipment identifiers, COD totals and live-looking rates from the shared unauthenticated layout. Desktop describes the actual workflow. Mobile brings the form above the fold. Account/password autocomplete and all password, OTP, MFA and recovery behavior are preserved. The password reveal control has a 44px target and visual focus. Browser evidence covers all three shared-layout entry routes at 1440 and 390, six MFA cases, and two form/hydration interactions.
- Slice B6 sign-in form refinement gives password and OTP distinct actions, puts focus on invalid fields and the active OTP step, and lets users paste a formatted OTP into one labeled input. Pending OTP requests lock conflicting actions. Local Chromium exercises rejected credentials, invalid OTP and duplicate submit handling with synthetic responses. Visual evidence covers 1440, 390 and 320px.

## Verify & RED

- RED: Browser-blocking `window.alert(...)` calls existed in `ExceptionWorkboxTab.tsx` (lines 115, 349) and `ReconciliationTab.tsx` (lines 140, 266), and `data-table-utils.ts:93` emitted an unused `oxlint-disable` warning.
- Command: `bun run lint && bun run typecheck && bun test apps/web/src/tests/global-search-states.test.ts`
- GREEN: Zero `window.alert` calls remain in `apps/web/src/`, `@shipde/web` lint warnings reduced, and all 12 Turbo typecheck + lint tasks pass.
- Slice B5 dashboard follow-up: On the production web build, `e2e/app-shell.spec.ts` opens the real source-order form from Control Tower at 1440px and 390px, confirms no horizontal overflow, and hides the link and old modal shortcut when a signed-in owner lacks `order:view_create` (3/3). UI craft audit, web typecheck, and functional preservation smoke (10/10) passed.

## Residual limitations

None

## Claim lookup handoff

- AC-COM-01-32. A user with the resolved claim grant can open the case search by keyboard, search by the carrier's claim code, and open `/claims/cases/{id}` from the tenant-scoped result. The console sends no mutation and forwards no fixture identifier. A user without the grant has no lookup link on the legacy claims view.
- RED on `ae83aa71249fb58691e472adf8f63dbe1941ac26`. The API unit test found `/claims/{id}` in the claim result. At both browser sizes, the legacy button displayed carrier acceptance and sent no mutation request.
- GREEN. The API result opens the existing claim page, and a duplicate ticket in another tenant is excluded. Production Chromium at 1440×900 and 390×844 verified the lookup, canonical route and read-only tracking display with synthetic API responses. The denied session did not launch a search.

## Phase 2 Search presentation evidence · 2026-12-06

Base `78b65590eddf60d0ee40fe0bbc14ec05451601aa`, checkout `20261206-phase2-route-shells`, branch `feat/feat-com-01-search-evidence`. This local follow-up covers AC-COM-01-22 through AC-COM-01-26.

| Evidence | Observation |
| --- | --- |
| Before the repair | The supplied production Next build and five serial fixture Chromium cases passed. In `shipde-ops/shots/20261206-search-production/search-results-390.png`, the fourth filter is clipped and the first two result titles are unreadable. The companion `search-results-1440.png` shows raw status and type codes. Document-level overflow and Axe alone did not catch these defects. |
| Responsive changes | All six filters wrap in source order. On mobile the status badge occupies a separate row below the result details. The title, code and subtitle can wrap. Desktop keeps the trailing badge. The option ID, selection handler and navigation target still come from the API item. |
| Vietnamese copy and privacy | Search uses the entity-specific labels for exception, claim and discrepancy metadata. The order badge describes its source. Each status appears once, and the claim ticket has a Vietnamese label. The order subtitle is displayed as supplied by the server. Shared fixtures use the API's masked phone shape, UUIDs, real enum values and metadata fields. |
| Browser regressions | `apps/web/e2e/search.spec.ts` checks all six filters inside the mobile viewport, the bounds of the rendered title text, localized result details, exact filter requests and Clear activated with Enter on a populated list. It retains the Axe, masking, recovery, keyboard navigation and destination checks. The result cases attach `search-results-1440.png` and `search-results-390.png` to their Playwright output on execution. |
| Local verification | Web typecheck, scoped Biome format/lint, Git whitespace checks, strict Work Item validation and direct Gitleaks scans passed. The UI audit and hardcode guard could not spawn Git (`EPERM`). The repository secret-scan wrapper could not resolve its Git base. |
| Post-change production verification | The controller ran a fresh production Next build and all five Chromium/Axe cases. The crowded desktop result panel needed a named, keyboard-focusable scroll region. The controller inspected both verified captures under `shipde-ops/shots/20261207-search-final/`. The 13 focused UI assertions also passed. |

Production verification commands from `apps/web` in Git Bash, using the owning worktree's installed dependencies:

```bash
export HEAVY_SLOTS=3 SHIPDE_A11Y_PORT=3238
heavy=/c/Users/gumac/AI/shipde-ops/_recovered-all/heavy.sh
bash "$heavy" bun run build &&
  bash "$heavy" bun src/tests/global-search-states.test.ts &&
  bash "$heavy" bun run test:a11y e2e/search.spec.ts --project=chromium --workers=1
```

## UI follow-up — Export shipments within the applied filters (2026-12-08)

- Scope. ShipmentListTab export action in the existing console list.
- Acceptance. Export the current filtered set before pagination, report the same total and skip a download for an empty result. Preserve columns and serialization.
- Evidence. Chromium with synthetic data reproduced the out-of-scope row on the base and verified one matching row, no download when empty, and two when filters are cleared at 1440 and 390 px.
- Verification limits. Legacy list data source and CSV serialization are outside this slice. Browser fixture contained two rows.

### Follow-up receipt (2026-12-08)

- `2026-12-08` (PR #1300): Added spreadsheet formula injection neutralization (`sanitizeCsvFormula`, `escapeCsvCell`, `buildShipmentsCsv`) to `ShipmentListTab.tsx` CSV export with unit tests.
- `2026-12-08` (`fix/feat-com-01-isolate-session-shipments`): Stopped mutating module-level `MASTER_SHIPMENTS` in `CreateOrderModal.tsx` and isolated session-created shipments in React state cleared on logout/account switch, preventing cross-account PII leakage in the same browser tab.
- `2026-12-08` (`fix/feat-com-01-robots-noindex`): Added `apps/web/public/robots.txt` (`Disallow: /`) and global `X-Robots-Tag: noindex, nofollow` in `apps/web/next.config.mjs` to block search/AI crawler indexing.

## UI follow-up — Repair shop console filters (2026-12-08)

- Scope. The legacy console shell and the shipment and rescue tabs, with focused browser coverage.
- Branch scope. Remove the common selector that only changed a label. Preserve the authorized session scope and existing per-view filters.
- Shipment date range. Filter the demo and session list by creation day in Vietnam and reset to page one. Export the same filtered set. Keep explicit search activation of a historical shipment reachable.
- Rescue queue. Sort cases by deadline, apply the strict under-four-hours boundary, and show case actions only for a visible selected case. Label the fixture assignee explicitly.
- Evidence. Chromium fixtures compare branch scope and evidence requests, shipment list and CSV, midnight boundaries, and rescue selection and keyboard behavior at 1440 and 390 pixels.
- Limits. This slice covers the legacy console and its current data sources. Each server-side API keeps its own existing authorization.

## UI follow-up — Shop console navigation failure (2026-12-08)

- Task. Keep shop operations available only after the shell resolves the session's grants.
- Layout. Keep the shell recovery and account menu in place. Hide the console toolbar and sample dashboard when grants are unavailable.
- Visual treatment. Use the existing text and spacing tokens for the sample data notice.
- States. Preserve login, navigation loading, 403 and network recovery. Restore the toolbar after a successful retry with grants. When the URL omits a view, prefer a legacy tab that matches both the existing role list and the shell menu.
- Controls. Remove the role simulation picker from the authenticated console. Keep the shell's “Thử lại” and “Đăng xuất” actions.

## UI follow-up — Shop layout P1 fixes (2026-12-08)

- Source. Owner UI audit (agy14, 08/12) P1s. Branch `fix/feat-com-01-shop-layout-p1`.
- Search links. Standalone search results open existing routes. A waybill opens `/shipments/{id}/tracking`, an exception case opens `/exceptions/{id}/assignment` and a discrepancy opens `/reconciliation/findings/{id}`, where the finding case is keyed by discrepancy id. The earlier links returned 404.
- Overview entry. A signed-in user who opens the bare `/` route, the brand link or the home breadcrumb goes to `/dashboard` when the shell grants it (`order:view`). Signed-out access at `/` still shows sign-in. Explicit `?view=` tabs, including the Control Tower target `/?view=dashboard`, are unchanged until the navigation work in #1317 lands.
- Honesty. The legacy Control Tower no longer shows the hardcoded 1,500,000 ₫ "Bồi thường đã thu hồi" tile, which claimed that money had reached the bank account.
- Audit. `docs/ai-audit/shop-layout-by-role-20261208.md` records the sidebar, landing page and first-screen blocks for each role. It also proposes a daily-work sidebar order. This branch changes no sidebar code.
- Evidence. Causal RED→GREEN covers `apps/api/src/search/search.unit.spec.ts` (3 RED → 30/30) and `apps/web/src/tests/overview-entry.test.tsx` (2 RED → 3/3). The new Chromium cases in `apps/web/e2e/app-shell.spec.ts` cover four roles at 1440 and 390 plus signed-out `/`. They run in CI and were not run locally because of memory limits.

## UI follow-up — Section index routes and order entry screens (2026-12-08)

- Scope. `/orders`, `/shipments`, `/returns` and `/reconciliation` returned 404 for every role. Each now forwards to the first section destination in the session's permission-filtered shell menu (`sectionDestination` in `navigation.ts`). A session without a matching destination sees a dedicated "Thiếu quyền" state. A signed-out visitor is sent to sign in.
- Order entry. `/orders/new` is laid out as steps (Người nhận, Kiện hàng, COD, Gửi), with a summary beside the save button. A failed local or API check moves focus to the first invalid field. `/orders/source-imports` shows a four-step stepper. Editing the CSV clears the preview, and saving stays disabled until the current content has been previewed. Labels and buttons are shortened. API contracts are unchanged.
- Ownership (operator decision 2026-12-08). Each change belongs to the Work Item that owns its path: shell navigation to FEAT-COM-01, the manual order form to FEAT-SRC-01, and source-order imports to FEAT-IMP-03. The PR contract allows only one Work Item file per PR, so this receipt lives here. The FEAT-SRC-01 and FEAT-IMP-03 entries follow in their own PRs.
- Evidence. `navigation-routes.test.ts` failed on the base, where `sectionDestination` was missing, and passes 4/4 now. The Chromium interaction suites (`source-order`, `source-order-imports`) pass 15/15. Three new assertions failed on the base components: stale preview, focus after a local error and focus after an API error. After-screenshots for OWNER and warehouse at 1440 and 390 px are in the ops shots folder `1208-wave/orders-flow/after`.
- Limits. The preview shop has no active warehouse, so screenshots of the filled form come from the stubbed harness. The other order screens in the audit (ingestions, validate, drafts, recovery, shipping options) are follow-ups.

## UI follow-up — Command dialogs in short windows (2026-12-08)

- Keep command dialog actions inside the viewport, including the retry action after an uncertain import response. The dialog scrolls internally if its content exceeds the available height.
- Chromium confirmed that the command palette extended to 242 px in a 220 px viewport before the fix. On the production build, the palette stays inside the viewport and opens the selected destination when clicked. Three AppShell navigation and focus tests passed.
- AC-COM-04-10f also passed at 1280×720 and 1280×600 with the compiled production CSS and stubbed API responses. The test reconciles the initial 500 response, then clicks retry and verifies the promoted result.

## UI follow-up — Legacy shipment list filters (2026-12-08)

- Open the permission-filtered `/shipments` section page and keep the shipment list grant on explicit `/?view=shipments` links. The create action follows its own navigation grant.
- Put the scope and date controls beside “Vận đơn”, with advanced filters above the horizontally scrollable table. Keep the waybill column visible and align COD amounts to the right.
- Use the existing theme tokens and expose applied date, carrier, status, warehouse, match, and open-case filters in the URL. Keep recipient searches in the current tab.
- Preserve the selected shipment when search opens an order outside the date window. Show “Xóa bộ lọc” or “Xem 90 ngày” when no rows match. Keep phone numbers masked and remove the ineffective network retry.
- Use “Tính lại kỳ lọc” for the local date-window refresh. Allow CSV export from all filtered rows or selected rows with the existing spreadsheet sanitization. The list contains sample data and orders created in the session. A tenant-scoped live shipment list remains separate work.
- `global-search-states.test.ts` reproduced a hidden historical in-session match before the fix and now passes all 13 scenarios.
- The production build passed 10 shipment Chromium cases and three focused AppShell cases. Shipment screenshots at 1440 × 900 and 390 × 844 verified the visible filter controls, desktop action column and horizontal table scrolling on mobile. Recipient cells were masked in screenshots.

## Sample tab removal verification

The exceptions, reconciliation, claims, settings and platform-admin `/?view=` tabs now open their live routes and keep query filters. A forbidden view still shows its notice. The deleted sample components carried fake-success actions (`Lưu SĐT`, `Chốt Kỳ Đối Soát`, the discrepancy confirm and the settings section menu). Shift+K search results open their live entity screen; off-site URLs fall back to `/search`. The preservation smoke now checks the redirect wiring and live route files; it failed on the old page and its negative case 4 still exits 1. The legacy destination test, all 13 global search scenarios, 10/10 preservation surfaces, 239 web unit files, typecheck, targeted lint and the style guard passed.

Legacy `/?view=` redirects now wait for `ShellGrantsKnown` and console grants: when /roles fails, `/?view=exceptions` stays on the shell recovery alert with no redirect and no `/api/v1/exceptions` read, and a successful retry opens `/exceptions` with its filters (new `app-shell.spec.ts` Chromium case; typecheck passed).

Platform links (`admin_matrix` → `/admin/catalog`, `admin_unmapped` → `/admin/tracking-status-mappings`) now redirect only after the shell confirms PLATFORM_ADMIN through this session's /me (`ShellConfirmedRole` with `ShellGrantsKnown`), not the cached role. A new Chromium case serves /me 503 to a cached platform admin on `/?view=admin_matrix`: no redirect and no carrier-catalog read; after "Thử lại" it lands on `/admin/catalog`. The plain sign-in landing is unchanged. All 32 `app-shell.spec.ts` cases and the web typecheck passed.

The confirmed audience uses the platform menu's own predicate (active and shopless): an inactive or shop-linked PLATFORM_ADMIN profile stays on `/?view=admin_matrix` with no catalog read (two app-shell cases).

## Tracking code copy verification

"Sao chép mã" now waits for the clipboard write. It announces "Đã sao chép" through a polite live region, or "Chưa sao chép được" when the browser refuses the write. The button is named with its code, and the copy icon also shows on keyboard focus. Chromium failed both cases on the base and passed 2/2 after the fix. Typecheck and targeted lint passed.

## Search URL verification

On the standalone `/search` page only the category lives in the address, as `?type=`. The keyword never enters the address or the browser history, because the Work Item allows searching by customer phone and email. Each category change adds one history entry, so reload, Back and Forward restore the pressed category and send the matching request. An unknown `type` falls back to "Tất cả". Unrelated query parameters are kept, but `q` is never copied. A legacy `/search?q=…` link still runs that search, and `history.replaceState` removes `q` from the current entry at once, before any category change pushes a new entry. "Xóa bộ lọc" appears while a keyword or category is set and clears both. The header search modal shares the component but never writes the address. Before the fix the page only read `?q`/`?type` on open and never wrote the category back. Chromium cases in `search-url.interactions.spec.ts` cover the category history, a phone and an email search that show results while `page.url()` and `history.length` stay unchanged, and a legacy `?q=` link scrubbed before a category change. Chromium passed all five cases, `global-search-states.test.ts` passed all 13 scenarios, and `lint:style-money` reported no violations after the clear button moved from `text-[11px]` to `text-xs`.

## Touch target and reduced motion verification

The 08/12 UI cross-check measured 40 × 40 px header icon buttons, 40 px `btn-secondary` buttons, 41 px text inputs at 390 px and a 22 × 22 px "Sao chép mã" icon. Under `(max-width: 640px), (pointer: coarse)`, `globals.css` now gives `.shell-icon-button` a 44 × 44 px minimum and `.btn-primary`, `.btn-secondary`, `.btn-danger`, `.modern-input` and `.input` a 44 px minimum height. The 1440 px desktop geometry is unchanged. The copy icon keeps its size and layout, and an invisible centred pad gives it a 32 px hit area on desktop and 44 px on touch. Under `prefers-reduced-motion: reduce`, a global rule ends every CSS animation and transition at once, including hard-coded durations and Tailwind transition utilities. The count-up hook and the auth layout already follow the user preference through `useReducedMotion` and `MotionConfig`. The `auth-blob` and `auth-card-wrap` classes no longer exist on main. The shipment list selects and search already have `aria-label`s on main, so the label item needed no change. `app-shell.spec.ts` checks that the header icon buttons are at least 44 px at 390 px and at least 32 px at 1440 px. Typecheck, Prettier and Biome passed.

## Platform Admin search gate verification

Shop search reads one shop's orders, waybills and cases. Platform Admin has no shop, so `/search` opened by URL sent a query that came back 403. The page is now wrapped in the shared `PermissionGate` from FEAT-SRC-03. Platform Admin sees "Không áp dụng cho quản trị nền tảng" with a link to `/admin` and no request is sent. Shop roles are unchanged. `apps/web/e2e/search-gate.interactions.spec.ts` covers the Platform Admin case. Typecheck and targeted lint and format passed.

## Follow-up: prototype views and mock routes removed (09/12)

UI QA on main found the last prototype screens still presenting sample data as the shop's own: the Control Tower at `/?view=dashboard` ("Khoản lệch cước & COD 1.978.000 đ", waybills such as GHN88291042), the shipment list at `/?view=shipments` with its `CreateOrderModal` that showed success without calling the API, and the three-ledger report at `/?view=three_ledgers` (period 08/2026) with a CSV export from the unauthenticated `/api/ledgers` handler. FEAT-DASH-01 D11 had kept the Control Tower on purpose; it now gives way, because its figures were fabricated.

- `legacyDestination` now sends `dashboard` to `/dashboard`, `shipments` to `/orders` and `three_ledgers` to `/reconciliation/cod-dashboard`. A forbidden view keeps its notice. `ControlTowerTab`, `ShipmentListTab`, `ThreeLedgersTab`, `CreateOrderModal` and `UnifiedTrackingModal` are deleted. The console toolbar's "+ Tạo đơn hàng" links to `/orders/new` under the `source-order-new` grant. Only the live returns workspace still renders on `/`.
- Navigation drops the "Tổng hợp" and "Báo cáo ba sổ" entries. "Quản lý vận đơn" opens `/orders` and needs `order:view`, the grant GET /api/v1/orders checks.
- `/orders` (SCR-ORD-01) now lists the shop's real source orders from GET /api/v1/orders, newest first: filters by source order code, recipient name and created-date range (kept in memory, never in the URL), previous/next paging on `has_more`, loading, empty, filtered-empty, 403, 401 and retry states, and links to each order, `/orders/new` and `/orders/ingestions` by grant. There is no shipment list endpoint yet, so `/shipments` resolves to the same order list. The phone filter (needs `pii:unmask`) is left out.
- The unauthenticated mock Next route handlers `/api/{ledgers,claims,orders,exceptions,reconciliation,returns,rate-cards}` and `/api/tracking/[code]` are deleted (nothing called them). `/api/shipments` GET now answers 410 like its retired POST.
- The preservation smoke checks the dashboard, shipments and three-ledger tabs as redirected surfaces and the toolbar's `/orders/new` link; negative case 5 now removes that link. Web typecheck, 245 unit files, preservation smoke 10/10 with the negative proof exiting 1, oxlint, Biome and the style guard passed.

## Follow-up: shipment section without a shipment list read (10/12)

UI QA round 2 as OPS_CSKH (finding N-2, P1) found that `/shipments`, `/?view=shipments` and the navigation item "Quản lý vận đơn" all opened the source-order list ("Đơn hàng — đơn nguồn"), so a screen named as the shipment list showed orders, and the "Về danh sách vận đơn" back links did the same.

*Spec gap.* No Work Item specifies a shipment list read. The API has no `GET /api/v1/shipments` (the contract's `/shipments` path has only the `createShipment` POST; every shipment read is per id: tracking, label, cancel, carrier switch, expected fee, findings), FEAT-DASH-01 D10 and FEAT-LBL-02 D7 wait for one, and the 08/12 follow-up above already records "a tenant-scoped live shipment list remains separate work". This follow-up therefore adds no endpoint and no list screen; it stops naming the order list as a shipment list and sends the shipment section to the best real shipment screen.

- The navigation target `shipments` (still `/orders`, `order:view`) is labelled "Danh sách đơn hàng", what it lists. Its id is kept, so `/orders` and the order section index keep their grant. The bulk label screen's empty-state link "Mở danh sách vận đơn" (FEAT-LBL-02) still opens this order list; it is left to that Work Item.
- `sectionDestination('shipments')` prefers `waybill-tracking` (`/tracking`, `shipment:track_exceptions`), then `shipment-labels` (`/shipments/labels`), and never the order list. A session with neither gets the section page's "Thiếu quyền".
- `legacyDestination('shipments')` now opens `/shipments`, so `/?view=shipments` lands where `/shipments` does; the console's forbidden notice for that view follows the same `sectionDestination` check.
- The not-found and forbidden back links on the cancel and carrier-switch screens read "Về tra cứu vận đơn" and point to `/shipments`.
- Order to shipment from the order screen is FEAT-SHP-01 Slice C (D14), a separate pull request.

Evidence: `navigation-routes.test.ts` (order:view alone has no shipment destination; track_exceptions opens `/tracking`; labels without it), `legacy-destination.test.ts` (`/?view=shipments&period=7d` opens `/shipments?period=7d`), `app-shell.test.tsx` (command palette finds "Danh sách đơn hàng" by unaccented "don"), preservation smoke SMOKE-SHP-01 now checks the shipments tab redirects to `/shipments`. `e2e/app-shell.spec.ts` (server suite, run by CI) expects `/?view=shipments` to open `/tracking` for a session with `shipment:track_exceptions` and the order sub-tab named "Danh sách đơn hàng". Web typecheck, 251 unit files, preservation smoke, lint, the carrier-switch, shipment-cancel and shop-lifecycle interaction specs (17 passed) and the style guard passed.

## Follow-up: Vietnamese breadcrumb labels on direct visits (10/12)

- Decision. Use the menu label or Vietnamese page title for every app route, including deep links opened with an empty menu. Only permitted menu destinations become parent links. For example, `/settings/carriers` reads “Ship Dễ › Cấu hình › Tài khoản hãng”.
- Evidence. `navigation-routes.test.ts` enumerates all 134 `page.tsx` routes (92 static, 42 dynamic), rejects fallback labels and checks that record identifiers stay out of the trail. The carrier and pickup-create assertions failed before the fix and pass afterward.

## Follow-up: shop search and claim lookup (10/12)

- Decision. Keep AC-COM-01-32. The claims shortcut opens `/search?type=CASE` with the claim grant. A dedicated claims queue needs its own Work Item.
- AC. On `/search`, Enter submits the keyword and type changes apply immediately. Show the API total for the submitted search. The response has no per-type counts. Keep carrier claim codes visible in the secondary line, preserve masked contact data, and put permission codes and error references under “Chi tiết kỹ thuật”. The shell breadcrumb provides the dashboard link.
- Evidence. Before the change, typing a keyword sent a request before Enter. Afterward all 257 web unit files, six search interaction cases and eight route cases passed, including claim activation and Axe at 1440 and 390 px. Web typecheck, targeted lint and the style guard passed. Added allowed path: `apps/web/src/components/SearchResultOption.tsx`.

- Follow-up for #1493: show the explicitly returned carrier claim ticket even when it looks like a UUID. Without a carrier ticket, show “Chưa có” and keep the internal claim ID out of the result label. The search route regression covers both cases at 1440 and 390 px.

## Reconciliation section landing follow-up (2026-12-10)
- Restyle only the reconciliation entry’s opening, denied and signed-out states with its own console heading and white recovery panel.
- Keep the permitted destination, replace navigation and query forwarding rules unchanged; other section indexes retain their existing presentation.
- Cover the permitted redirect, the 390 px no-grant state, and the signed-out sign-in link in the shell interaction suite.

## Tenant isolation follow-up (2026-12-10)

- AC-COM-01-09: run ORDER searches through the tenant RLS client while retaining explicit shop and branch/warehouse filters.
- The same P2 audit pass binds case-money writes and unlink/reversal deletes to the shop, and scopes billing row reads and counts through the parent statement. Existing errors, locks, and API contracts are unchanged.
- Regression specs assert the active search tenant, final query predicates, and the existing not-found responses without audit on a missed write.
