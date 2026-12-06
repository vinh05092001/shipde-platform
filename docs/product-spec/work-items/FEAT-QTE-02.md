# FEAT-QTE-02 — Every carrier price reads the same way: components, VAT, SLA, pickup window and expiry

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-02` |
| Feature ID | `FEAT-QTE-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 47, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged FEAT-CAR-01 fee component catalog vocabulary (revision `CATALOG-2026-10-31`, `CATALOG_REVISION` exported by `@shipde/contracts`). Slice A1 (#777), FEAT-QTE-01, FEAT-SEL-01, FEAT-SEL-03, FEAT-ADR-02, and FEAT-QTE-03 are merged on `main`. Slice B builds on reviewed Slice A2 commit `1004b25c4`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `GEMINI` (Slice A2, 2026-12-06); `GEMINI` (Slice B, 2026-12-06) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrongly summed fee, a VAT amount guessed from a total, a leaked raw provider field, or a quote that never expires makes the shop compare and pay the wrong price. |
| Allowed paths | Slice B: `apps/web/src/features/live-quotes/normalized-quote.ts`, `apps/web/src/features/live-quotes/NormalizedQuoteDetail.tsx`, `apps/web/src/features/live-quotes/live-quotes-api.ts`, `apps/web/src/features/live-quotes/LiveQuotesPanel.tsx`, `apps/web/src/features/quote-comparison/quote-comparison-api.ts`, `apps/web/src/tests/live-quotes.test.ts`, `apps/web/src/tests/quote-comparison.test.ts`, `apps/web/e2e/live-quotes.interactions.spec.ts`, `apps/web/e2e/quote-comparison.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2 (base `1004b25c4`): `apps/api/src/quotes/carrier-quote-client.ts`, `apps/api/src/quotes/quote-options.ts`, `apps/api/src/quotes/quote-fanout.ts`, `apps/api/src/quotes/quote-comparison.ts`, `apps/api/src/quotes/quote-options.unit.spec.ts`, `apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts`, `apps/api/src/quotes/live-quotes.supertest.spec.ts`, `apps/api/test-manifest/702-live-quote-options.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`. Slice A1 (merged #777): `apps/api/src/quote-normalization/**`, `apps/api/test-manifest/700-quote-normalization.txt`. |
| Reviewer | Fresh cross-family independent review of the exact implementation head |
| Branch | `feat/feat-qte-02-b-normalized-quote-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-qte02b-delivery` from reviewed A2 `1004b25c4`. Slice A2: `.worktrees/20261206-qte02a2-delivery` from `origin/main` `5afa8f84f`. Slice A1: `.worktrees/qte02` from `5ef8dff3`. |
| Pull Request | Slice A1 merged (#777). Slice A2 merged (#1110), reviewed at `1004b25c4`. Slice B pending; proposed title `[FEAT-QTE-02] Slice B: normalized quote breakdown, VAT states and expiry UI`. |

## Business outcome

An order operator comparing shipping options sees every carrier's price broken down the same way: base freight, surcharges, COD and insurance fees, a VAT state that is stated rather than guessed, the total payable, the delivery promise, the pickup window and until when the price holds. Cheapest and fastest (FEAT-SEL-01) and auto-routing (FEAT-SEL-03) can then compare like with like, and an expired price is refreshed before a shipment is created (BR-QTE-03). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-QTE-02 "Components, VAT, SLA, pickup window and expiry". QTE-01 owns the fan-out, QTE-03 the immutable snapshot. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-QTE-01 components are normalized but the raw response stays immutable; BR-QTE-03 an expired quote must be refreshed before create; BR-SEL-01 cheapest uses total payable cost; BR-AVL-02/03 timeout vs unsupported and unexpired eligibility. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | AC-QTE-01 (catalog level): all fee components, total, VAT state, SLA and expiry are normalized and raw snapshots remain traceable. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `CarrierQuote.components_json` normalized fee components; `total_fee_vnd` integer; `expires_at` "provider or platform policy". |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Quote: AVAILABLE → EXPIRED. |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | SCR-QUOTE-01 shows base fee, COD, insurance, VAT, surcharge and total; pickup window, SLA/EDD, quote expiry. |
| Repository `DESIGN.md` and [UX rules](../docs/03-ux/DESIGN-SYSTEM-UX-RULES.md) | Warm neutral canvas, Energy Orange accent, Ink Navy text, `tabular-nums` integer VND, semantic status badges with Vietnamese text, WCAG 2.1 AA contrast, keyboard navigation and mobile responsive stacking. |
| FEAT-CAR-01 fee catalog (`packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts`) | Fee component codes and categories: BASE_FREIGHT, SURCHARGE, REMOTE_AREA_SURCHARGE, COD_FEE, INSURANCE_FEE, RETURN_FEE, OTHER_FEE, VAT. |
| [FEAT-QTE-01](FEAT-QTE-01.md), [FEAT-QTE-03](FEAT-QTE-03.md), [FEAT-SEL-01](FEAT-SEL-01.md) | Live-quote route, fan-out error boundary, comparison/routing consumers and immutable snapshot recomputation. |

## Preconditions and dependencies

Slice A1 shipped the pure domain normalizer (`normalizeCarrierQuote` and `quoteState`) on `main` (#777). Slice A2 (`1004b25c4`) attached optional `normalized: NormalizedQuoteOption` to `LiveQuoteOption` in `POST /api/v1/shipping-options/live-quotes` (and propagated it through `results[]` on `/shipping-options/comparison` and `/shipping-options/routing-decision`), updated OpenAPI, and regenerated `@shipde/contracts`. FEAT-QTE-01, FEAT-SEL-01, FEAT-SEL-03, FEAT-ADR-02, and FEAT-QTE-03 are merged on `main`. No live carrier adapter is deployed yet in `apps/api` (`CARRIER_QUOTE_CLIENT` remains `UnconfiguredCarrierQuoteClient` until CAR-04).

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains.

### Slice A1 decisions (2026-12-03, merged #777)

1. **D1 — A1 is the domain normalizer, without a route.** A1 ships `normalizeCarrierQuote` and `quoteState` as a pure module; A2 attaches the normalized view to each AVAILABLE option of the live-quote response once QTE-01 is on main (where OpenAPI changes).
2. **D2 — Adapter answer shape.** One option is `{ service_code, fees[], total_fee_vnd, vat_included?, estimated_delivery_at?, sla_days?, pickup_window?, expires_at? }`. Each fee line carries a catalog code and integer VND. Adapters (CAR-04) map provider payloads to this shape and keep the raw payload for QTE-03.
3. **D3 — Untrusted, closed input.** Only own data properties of plain objects and dense arrays are read; getters, inherited keys, unknown keys, symbols and sparse arrays are refused. Any malformed field gives `{ ok: false, reason_code: INVALID_RESPONSE, field }` where `field` is a path such as `fees[1].code`; neither a value nor an unexpected key name is ever echoed. The input is never written to (BR-QTE-01) and the output is a new deep-frozen object.
4. **D4 — Components and totals.** Fee lines are 1..16, each code from the catalog at most once, exactly one BASE_FREIGHT. Amounts are integers in 0..MAX_SAFE_INTEGER; the sum must equal `total_fee_vnd` exactly and stay in the safe range, else INVALID_RESPONSE on `total_fee_vnd` (fail closed, no rounding). Components are returned in catalog order with category and `vat_applicable`, whatever order the carrier used. `total_payable_vnd` is the carrier's checked total.
5. **D5 — VAT state, never guessed.** A VAT fee line gives SEPARATE with its amount; `vat_included: true` gives INCLUDED and `false` EXCLUDED, both with amount null; nothing stated gives UNKNOWN. A VAT line together with `vat_included` is contradictory and refused. `subtotal_excl_vat_vnd` is given only when it is known (SEPARATE or EXCLUDED), else null. No VAT rate is applied to back-compute an amount.
6. **D6 — SLA and pickup window.** Date-times are strict RFC 3339 (real calendar date, second below 60, offset within ±23:59) and are returned in UTC ISO form so carriers compare. `sla_days` needs integers 0..60 with min ≤ max. A pickup window needs both ends and start before end. Absent values are null.
7. **D7 — Expiry.** A provider `expires_at` is used as given (source PROVIDER), even if already past, which then reads EXPIRED. Without one, the platform policy is receipt + 15 minutes (PLATFORM_POLICY). A provider expiry beyond receipt + 24 hours is capped there (PLATFORM_POLICY), so no price lives indefinitely. `quoteState(quote, now)` is EXPIRED at or after `expires_at`, and for a non-finite clock, else AVAILABLE. The receipt time must be an integer epoch; anything else is a programming error (TypeError).

### Slice A2 decisions (2026-12-06, reviewed at `1004b25c4`)

8. **D8 — Additive `normalized` on `LiveQuoteOption`, preserving legacy partial options.** `LiveQuoteOption` keeps its 4 required QTE-01/SEL-01 wire fields (`service_code`, `total_fee_vnd`, `expires_at`, `sla_days`) and adds optional `normalized: NormalizedQuoteOption` (`NormalizedQuote` + `state: AVAILABLE | EXPIRED`). When an adapter returns D2 breakdown data (`fees`), `readQuoteOptions` delegates to the merged `normalizeCarrierQuote` and `quoteState`, syncs `total_fee_vnd = normalized.total_payable_vnd`, `expires_at = normalized.expires_at`, and `sla_days` from `normalized.sla`, and attaches `normalized`. Legacy partial options without D2 data omit `normalized` and keep their exact 4-key published contract rather than inventing fee components, VAT, pickup window, or expiry.
9. **D9 — Missing info vs invalid explicit payload & live-quote bounds.** Any option carrying an explicit D2-only key (`fees`, `vat_included`, `estimated_delivery_at`, `pickup_window`) with a non-`undefined` value or accessor is routed strictly to `normalizeCarrierQuote`: `fees: null`, `fees: []`, missing `fees` alongside `vat_included`/`pickup_window`/`estimated_delivery_at`, `vat_included: null`, contradictory VAT line + flag, fee sum mismatch, fractional/negative VND, bad dates, inverted windows, getters, sparse arrays, or non-plain prototypes all fail closed as `UNKNOWN_ERROR` / `INVALID_RESPONSE` for that account only. Unknown or raw provider keys fail closed on both D2 and legacy options. Live-quote bounds (`OPTION_SERVICE_CODE` `/^[A-Za-z0-9_-]{1,32}$/`, `MAX_QUOTE_FEE_VND = 1_000_000_000`, `MAX_QUOTE_OPTIONS = 32`) are enforced on every option.
10. **D10 — Real answer receipt time & SEL consumer expiry reuse.** `quote-fanout.ts` captures `Date.now()` when each carrier account's promise resolves and passes it as `receivedAtMs` so `received_at`, `PLATFORM_POLICY` expiry (`+15 min` / `+24 h` cap), and `state` are derived from real receipt time. `quote-comparison.ts` (consumed by both `/shipping-options/comparison` and `/shipping-options/routing-decision`) reuses `quoteState(o.normalized, nowMs)` when `o.normalized` is present, keeping expired options out of ranked comparisons and routing overrides while preserving `ComparedQuoteOption` wire fields and tie-break semantics.
11. **D11 — Adapter seam honesty.** `CARRIER_QUOTE_CLIENT` remains bound to `UnconfiguredCarrierQuoteClient` in production until real adapters (CAR-04) land. Neither prototype web adapters (`apps/web/src/adapters/ghn.adapter.ts`) nor testkit mocks (`packages/testkit/src/carriers/mock-ghn.ts`) are wired into production live quotes.

### Slice B decisions (2026-12-06, this branch)

12. **D12 — Shared strict browser decoder for `LiveQuoteOption.normalized` preserving exact legacy 4-key behavior.** Both mounted browser decoders consuming `LiveQuoteOption` (`apps/web/src/features/live-quotes/live-quotes-api.ts` for `/shipping-options/quotes` and `apps/web/src/features/quote-comparison/quote-comparison-api.ts` for `/shipping-options/compare`) reuse `decodeNormalizedQuoteOption` (`normalized-quote.ts`). Legacy options omitting `normalized` keep the exact 4-key object `{ service_code, total_fee_vnd, expires_at, sla_days }` with no fabricated breakdown, VAT, pickup window, or expiry. When the `normalized` key is present, the decoder enforces closed plain own data properties (rejecting getters without invoking them, symbols, custom prototypes, sparse arrays, `normalized: null/undefined`, and raw provider keys), FEAT-CAR-01 catalog order/category/`vat_applicable`, exact integer VND sum `<= 1_000_000_000`, VAT/subtotal consistency for `SEPARATE`/`INCLUDED`/`EXCLUDED`/`UNKNOWN`, strict RFC 3339 date-times, non-inverted `pickup_window`, D7 expiry ceiling/policy TTL and receipt-time `state`, plus cross-checks against parent `service_code`, `total_fee_vnd`, `expires_at`, and `sla_days`. Any violation fails closed (`invalid`).
13. **D13 — Truthful QTE-02 presentation on `/shipping-options/quotes` (`SCR-QUOTE-01`).** `NormalizedQuoteDetail.tsx` and `LiveQuotesPanel.tsx` render every normalized option's catalog fee components in Vietnamese (`Cước chính`, `Phụ phí`, `Phụ phí vùng xa`, `Phí thu hộ`, `Phí bảo hiểm`, `Phí hoàn`, `Phí khác`, `Thuế GTGT`) with integer VND (`tabular-nums`), truthful VAT badge and explanation (`VAT tách dòng`, `Đã gồm VAT`, `Chưa gồm VAT`, `Chưa nêu VAT` — showing `Tạm tính chưa VAT` only for `SEPARATE`/`EXCLUDED`, never guessing VAT or subtotal), SLA days, EDD, pickup window (`Hãng không nêu khung lấy hàng` when null), receipt time, expiry + source (`Theo hãng vận chuyển` vs `Theo chính sách nền tảng`), and catalog revision. `effectiveQuoteState` honors server `EXPIRED` even under clock skew and updates via interval while unexpired quotes remain on screen; expired quotes display a `BR-QTE-03` notice and a single-account refresh button. Legacy options render honestly as `Báo giá cơ bản` with no synthetic defaults. `UNKNOWN_ERROR` (`TIMEOUT`, `ADAPTER_UNAVAILABLE`, `INVALID_RESPONSE`, `ADDRESS_MAPPING_UNAVAILABLE`), `UNSUPPORTED`, and `ACCOUNT_ACTION_REQUIRED` render distinct Vietnamese guidance and recovery actions.
14. **D14 — Keyboard-accessible disclosure and responsive 1440/390 layout.** Each normalized option toggles its breakdown via a native `<button type="button" aria-expanded aria-controls>` (40px+ target, Tab + Space/Enter, visible focus ring) controlling a labeled section with semantic `<table>/<caption>/<th scope>` and `<dl>` metadata grid. Surfaces and controls reuse `DESIGN.md` / `globals.css` tokens (`modern-card`, `modern-input`, `btn-primary`, `btn-secondary`, `badge-*`, CSS variables) with zero arbitrary Tailwind utilities, zero hardcoded hex colors, and zero fractional VND. Narrow mobile viewports (`390px`) stack option headers vertically (`flex-col sm:flex-row`) with zero horizontal overflow.
15. **D15 — Session and single-account retry isolation.** `requestLiveQuotes` accepts the tab's expected `token` and checks it against `storedSessionToken()` before sending, rejecting multi-tab token replacement as `stale-session` without transmitting or wiping the newer tab's token. Non-200 and malformed 200 responses resolve correlation IDs from `meta.correlation_id`, `x-correlation-id`, or client request ID without echoing raw server text. `LiveQuotesPanel` aborts in-flight fan-out and single-account retry requests on unmount or token change, resets stale quote data when `token` changes, transitions to `forbidden` if a single-account retry returns 403, and renders an inline per-account alert on recoverable retry errors without dropping sibling accounts.

## Author boundary and scope

In scope (Slice B): `apps/web/src/features/live-quotes/normalized-quote.ts`, `apps/web/src/features/live-quotes/NormalizedQuoteDetail.tsx`, `apps/web/src/features/live-quotes/live-quotes-api.ts`, `apps/web/src/features/live-quotes/LiveQuotesPanel.tsx`, `apps/web/src/features/quote-comparison/quote-comparison-api.ts`, unit tests (`live-quotes.test.ts`, `quote-comparison.test.ts`), interaction specs (`live-quotes.interactions.spec.ts`, `quote-comparison.interactions.spec.ts`), this Work Item, its register row, and its TRACEABILITY row.

Out of scope: backend/API or OpenAPI changes (completed in A1/A2), real carrier adapter implementations (CAR-04), Prisma migrations, `/shipping-options/compare` layout redesign (decoder compatibility only), protected gate/CI files, external carrier calls.

## Business rules and edge cases

- BR-QTE-01: the raw answer is read, never mutated; the normalized view is a fresh object with no raw provider keys or values.
- BR-SEL-01: the comparable figure is `total_fee_vnd === normalized.total_payable_vnd`, checked against the lines.
- BR-QTE-03 & BR-AVL-03: `quoteState` and browser `effectiveQuoteState` mark expired options `EXPIRED`, exclude them from comparison/routing, and require refresh on `/shipping-options/quotes`.
- BR-AVL-02: invalid explicit D2 payloads, throwing getters, and timeouts settle only their own account as `UNKNOWN_ERROR` (`INVALID_RESPONSE` / `TIMEOUT`), never `UNSUPPORTED` and never stalling sibling accounts.

## API, event and data impact

No migration, event, job, API route, or OpenAPI change in Slice B. Browser consumers on `/shipping-options/quotes` (`POST /api/v1/shipping-options/live-quotes`) and `/shipping-options/compare` (`POST /api/v1/shipping-options/comparison`) strictly decode optional `LiveQuoteOption.normalized` published by Slice A2 while preserving exact legacy 4-key behavior.

## WHERE (key files)

- `apps/api/src/quote-normalization/quote-normalizer.ts:219` — `normalizeCarrierQuote` and `quoteState` (A1 D4–D7).
- `apps/api/src/quote-normalization/quote-wire.ts:19` — strict readers and RFC 3339 parsing (A1 D3, D6).
- `apps/api/src/quotes/carrier-quote-client.ts:40` — `CarrierQuoteOption` (optional D2 seam fields) and `QuotedOption` (`normalized?`).
- `apps/api/src/quotes/quote-options.ts:88` — `readNormalizedOption`, `readQuoteOption` (`quote-options.ts:139`) and `readQuoteOptions` (`quote-options.ts:169`) (A2 D8–D9).
- `apps/api/src/quotes/quote-fanout.ts:167` — `fanOutQuotes` wiring `readQuoteOptions` with per-account `Date.now()` receipt time (A2 D10).
- `apps/api/src/quotes/quote-comparison.ts:100` — `compareQuotes` reusing `quoteState(o.normalized, nowMs)` (A2 D10).
- `docs/product-spec/contracts/openapi.yaml:16519` — `NormalizedQuote*` schemas and `LiveQuoteOption.normalized`.
- `apps/web/src/features/live-quotes/normalized-quote.ts:185` — `decodeNormalizedQuoteOption`, `effectiveQuoteState`, Vietnamese VAT/catalog/timing formatters and availability guidance (Slice B D12–D13).
- `apps/web/src/features/live-quotes/live-quotes-api.ts:218` — strict `decodeOption` extending `LiveQuoteOptionView` with optional `normalized` and `requestLiveQuotes` session-token validation (Slice B D12, D15).
- `apps/web/src/features/quote-comparison/quote-comparison-api.ts:262` — strict `decodeLiveOption` accepting optional `normalized` while preserving exact legacy 4-key behavior (Slice B D12).
- `apps/web/src/features/live-quotes/NormalizedQuoteDetail.tsx:44` — `LiveQuoteOptionRow` rendering catalog breakdown table, truthful VAT states, timing/expiry metadata, keyboard disclosure, expired BR-QTE-03 refresh CTA, and honest legacy row (Slice B D13–D14).
- `apps/web/src/features/live-quotes/LiveQuotesPanel.tsx:58` — `LiveQuotesContent` wiring live expiry tick, session/retry abort isolation, distinct unavailable states, and `DESIGN.md` tokens (Slice B D13–D15).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-QTE-02-01 | A1. A frozen carrier answer with five fee lines in random order, VAT line, EDD, SLA days, pickup window and provider expiry in +07:00. | Components in catalog order with categories; subtotal, SEPARATE VAT, total payable; UTC SLA, window and expiry; output frozen; raw unchanged. | unit |
| AC-QTE-02-02 | A1. VAT included, excluded, not stated, or a VAT line plus the flag. | INCLUDED, EXCLUDED, UNKNOWN with null amount and subtotal only when known; contradiction INVALID_RESPONSE. | unit |
| AC-QTE-02-03 | A1. No provider expiry, one 4 weeks out, one already past; clock just before and at expiry. | Receipt + 15 min, capped at receipt + 24 h, provider value kept; AVAILABLE then EXPIRED. | unit |
| AC-QTE-02-04 | A1. Total mismatch, fractional/negative/string fee, unknown or duplicate code, no base, unknown key, getter, inherited prototype, sparse list, bad dates, inverted window or SLA. | INVALID_RESPONSE naming only the field path. | unit |
| AC-QTE-02-05 | A1. Lines whose sum passes MAX_SAFE_INTEGER; a single line at the limit. | INVALID_RESPONSE on total_fee_vnd; the limit itself normalizes exactly. | unit |
| AC-QTE-02-06 | A2. Fan-out receives D2 options 250 ms after start: 5 unordered lines + SEPARATE VAT + SLA + window + provider expiry; minimal D2 option; VAT INCLUDED + >24 h expiry; VAT EXCLUDED + past expiry. | Components in catalog order, exact integer VND (`total_fee_vnd === total_payable_vnd`), stated VAT only, UTC timestamps, `received_at` = T0 + 250 ms, `PLATFORM_POLICY` (+15 m / +24 h cap) vs `PROVIDER`, `state` `AVAILABLE` or `EXPIRED`, raw frozen input unchanged. | unit (`quote-options.unit.spec.ts`) |
| AC-QTE-02-07 | A2. Adapter returns legacy partial options (no D2 fields) alongside D2 options, with and without `service_codes` filter. | Legacy options keep exact 4 keys `{ service_code, total_fee_vnd, expires_at, sla_days }` with `normalized` omitted; `service_codes` filter preserves both shapes. | unit (`quote-options.unit.spec.ts`) |
| AC-QTE-02-08 | A2. Explicit invalid payloads (`fees: null`, `fees: []`, `vat_included` / `pickup_window` / `estimated_delivery_at` without `fees`, `vat_included: null`, VAT contradiction, sum mismatch, fractional VND, >1e9 VND, dot `service_code`, raw provider keys on D2 or legacy, inverted window, bad date, getter, sparse array, inherited prototype, >32 options, 1 bad + 1 good). | Bad account fails closed as `UNKNOWN_ERROR` / `INVALID_RESPONSE` with `options: []` and zero raw leakage; sibling good account remains `AVAILABLE` with `normalized`. | unit (`quote-options.unit.spec.ts`) |
| AC-QTE-02-09 | A2. `compareQuotes` (SEL-01) and `decideRoute` (SEL-03) over normalized options: already-expired, short-lived (+5 s), platform-policy (+15 m), and future provider expiry. | `quoteState` excludes expired options at each clock instant; unexpired options rank by `total_payable_vnd` and `sla_days`; override of expired option is `REJECTED` (`OPTION_NOT_ELIGIBLE`). | unit (`quote-options.unit.spec.ts`) |
| AC-QTE-02-10 | A2. Real NestJS HTTP app (`POST /shipping-options/live-quotes`, `/comparison`, `/routing-decision` with `applyBodyParsers`, `CorrelationMiddleware`, guards, `QuotesErrorFilter`) covering D2 options, legacy options, isolated `INVALID_RESPONSE` and `TIMEOUT`, RBAC 401/403, tenant/account scope, and 400 validation. | 200 responses match OpenAPI `LiveQuoteResponse`, `QuoteComparisonResponse`, `RoutingDecisionResponse` with matching `x-correlation-id`; 401/403/400 and cross-tenant isolation invoke zero carrier calls; no raw provider data leaks. | HTTP/app (`live-quotes-normalization.http.unit.spec.ts`) |
| AC-QTE-02-11 | A2. PostgreSQL-backed HTTP supertest on `POST /shipping-options/live-quotes` with a valid D2 account and a sum-mismatched D2 account. | Valid account returns `AVAILABLE` with normalized breakdown and `PLATFORM_POLICY` expiry; mismatched account returns `UNKNOWN_ERROR` / `INVALID_RESPONSE`. | supertest DB (`live-quotes.supertest.spec.ts`, CI PostgreSQL gate) |
| AC-QTE-02-12 | B. Browser decoders (`live-quotes-api.ts` and `quote-comparison-api.ts`) receive normalized options across `SEPARATE`, `INCLUDED`, `EXCLUDED`, `UNKNOWN` VAT alongside legacy 4-key options. | Valid normalized options decode cleanly with exact integer VND and metadata; legacy options preserve exact 4 keys with `normalized` omitted and zero synthetic defaults. | unit (`live-quotes.test.ts`, `quote-comparison.test.ts`) + Chromium |
| AC-QTE-02-13 | B. Browser decoders receive malformed/contradictory normalized payloads (`normalized: null/undefined`, raw provider keys, missing `BASE_FREIGHT`, duplicate/out-of-order components, category/`vat_applicable` mismatch, sum mismatch, fractional VND, parent mismatches, VAT/subtotal contradictions, Feb 30 date, inverted pickup window, expired-vs-state contradiction, >24h or invalid `PLATFORM_POLICY` TTL, getter, custom prototype, sparse array). | Both live-quotes and comparison decoders fail closed (`invalid` / `null`) without invoking getters or rendering fabricated fees. | unit (`live-quotes.test.ts`, `quote-comparison.test.ts`) + Chromium |
| AC-QTE-02-14 | B. Session and auth checks on `/shipping-options/quotes`, cancellation during body reads, and a single-account refresh that returns a different account. | A replaced session or cancelled request cannot replace a current result. An out-of-request or duplicate account fails validation with a correlation ID and the existing rows stay visible. 401 ends the session, 403 shows `ForbiddenPanel`, and 503 shows the quote-budget status. | unit (`live-quotes.test.ts`) + Chromium |
| AC-QTE-02-15 | B. Live expiry calculation (`effectiveQuoteState`) and Vietnamese timing/availability helpers (`formatRemainingExpiry`, `formatSlaDays`, `formatPickupWindow`, `availabilityGuidance`). | Exact boundary flip at `expires_at`, server `EXPIRED` preserved under clock skew, non-finite clock fails closed as `EXPIRED`, `UNKNOWN_ERROR` never conflated with `UNSUPPORTED`. | unit (`live-quotes.test.ts`) |
| AC-QTE-02-16 | B. `/shipping-options/quotes` renders QTE-02 breakdown for all 4 VAT states, catalog fee lines, SLA/EDD, pickup window, expiry source, expired `BR-QTE-03` refresh CTA, legacy partial option, and `UNKNOWN_ERROR`/`UNSUPPORTED` accounts; keyboard Space/Enter toggles details; 1440×900 and 390×844 layouts inspected. | Truthful Vietnamese copy, integer VND (`tabular-nums`), zero invented VAT/subtotal, single-account refresh clears expired notice, zero axe violations, zero page/console errors, zero horizontal overflow at 1440px and 390px. | Chromium (`verify-qte02b-prod.mjs` on real `next build`/`next start`, plus CI spec `live-quotes.interactions.spec.ts`) |
| AC-QTE-02-17 | B. `/shipping-options/quotes` and `/shipping-options/compare` receive contradictory normalized 200 payload. | Both screens fail closed with Vietnamese contract error and `correlation_id`, rendering zero fabricated options and zero axe violations. | Chromium (`verify-qte02b-prod.mjs`, `live-quotes.interactions.spec.ts`, `quote-comparison.interactions.spec.ts`) |

## UI states

`SCR-QUOTE-01` (`/shipping-options/quotes`, Slice B) covers:

- **Idle / validation:** GSO route, parcel weight/dimensions (all-or-none), declared value, COD, optional service code filter, and inline validation alerts.
- **Loading:** `LoadingPanel` skeleton (`role="status"`).
- **Ready — normalized `AVAILABLE`:** Catalog fee breakdown table (`Cước chính`, `Phụ phí`, `Phụ phí vùng xa`, `Phí thu hộ`, `Phí bảo hiểm`, `Phí hoàn`, `Phí khác`, `Thuế GTGT`), integer VND (`tabular-nums`), truthful VAT badge and explanation (`VAT tách dòng`, `Đã gồm VAT`, `Chưa gồm VAT`, `Chưa nêu VAT`), `Tạm tính chưa VAT` shown only when known (`SEPARATE`/`EXCLUDED`), SLA/EDD, pickup window, received_at, expires_at + policy source, catalog revision, keyboard-accessible disclosure (`aria-expanded`, `aria-controls`), and live expiry state with `BR-QTE-03` refresh action when `EXPIRED`.
- **Ready — legacy `AVAILABLE`:** Honest `Báo giá cơ bản` row preserving exact 4-key data with no fabricated components or VAT.
- **Ready — `UNKNOWN_ERROR` / `UNSUPPORTED` / `ACCOUNT_ACTION_REQUIRED` / empty / truncated:** Isolated per-account cards with distinct Vietnamese guidance, canonical `reason_code`, single-account retry for `UNKNOWN_ERROR` with inline error isolation, link to `/settings/carriers` for `ACCOUNT_ACTION_REQUIRED` or empty scope, and 25-account truncation note.
- **Forbidden (403) / Error (503 budget, 400, malformed/contradictory 200, 5xx) / Session (401, stale-session):** `ForbiddenPanel`, `ErrorPanel` with correlation ID and retry, and `SessionScreen` signed-out / stale-tab recovery without echoing raw server text.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Normalizer (merged #777) | Pure normalization and expiry state, AC-01…05. |
| A2 — Live quotes carry normalized options (reviewed `1004b25c4`) | Adapter seam accepts optional D2 fields while preserving legacy partial options; fan-out normalizes D2 options via `normalizeCarrierQuote` + `quoteState` at real answer receipt; SEL comparison reuses `quoteState`; OpenAPI, `@shipde/contracts`, unit and HTTP/app tests, AC-06…11. |
| B — Shipping options screen (this branch) | Strict browser decoders for `/shipping-options/quotes` and `/shipping-options/compare` preserving exact legacy behavior; SCR-QUOTE-01 normalized breakdown, truthful VAT, timing/expiry, keyboard accessibility, session/retry safety, unit + Chromium verification + 1440/390 production captures, AC-12…17. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the A1 module; reach GREEN (#777).
- [x] T04 — Record A2 decisions D8–D11, update OpenAPI and regenerate `@shipde/contracts`.
- [x] T05 — Write A2 unit and HTTP/app tests (`AC-QTE-02-06…10`) and observe causal RED.
- [x] T06 — Implement A2 seam, `quote-options.ts`, `quote-fanout.ts`, `quote-comparison.ts` and `AC-QTE-02-11`; reach GREEN across unit, HTTP/app, web consumer, lint, format, typecheck, and contract gates.
- [x] T07 — Trace published `LiveQuoteOption.normalized` schema and every affected browser decoder/screen (`/shipping-options/quotes`, `/shipping-options/compare`); write causal RED tests (`AC-QTE-02-12…14`).
- [x] T08 — Implement shared strict `decodeNormalizedQuoteOption`, update `live-quotes-api.ts` and `quote-comparison-api.ts`, and render QTE-02 breakdown, truthful VAT states, timing/expiry, and keyboard-accessible controls on `/shipping-options/quotes`.
- [x] T09 — Run focused unit, lint, typecheck, style-money/hardcode/visual audits, production Next build, and serial Chromium interaction checks + 1440/390 screenshot inspection (catching and fixing mobile 390px header squish).
- [x] T10 — Align Work Item, traceability, and register; verify strict handoff validation.

## Constitution check

- [x] Tenant scope: inherited unchanged from QTE-01's RepeatableRead eligibility transaction (`merchant_id` + `accountScope()`); verified by HTTP test `AC-QTE-02-10`.
- [x] RBAC & session: inherited unchanged (`RbacSeedGuard`, `SessionGuard`, `PermissionsGuard` with `shipment:quote_carrier`); browser checks stale-tab token mismatch before fetch, 401 sign-out, and 403 `ForbiddenPanel` including on single-account retry (`AC-QTE-02-14`).
- [x] No PII, credential or raw provider text in responses, errors, UI or logs; unknown/raw option keys fail closed in both API and browser decoders.
- [x] Integer VND only, exact sums, safe-range and 1e9 ceiling checks, no floating arithmetic; `bun run lint:style-money` reports 0 violations.
- [x] Causal RED observed before GREEN on A1, A2, and Slice B tests.

## Verify & RED

Codex handoff verification (2026-12-06): the account mismatch case first failed because the browser accepted a different carrier account. The fix covers requested-account identity and cancellation during the response body read. The serial interaction suite checks that a rejected refresh leaves the original expired quote visible and that the next valid refresh updates it.

Native Bun focused unit test commands:

```sh
bun test apps/web/src/tests/live-quotes.test.ts apps/web/src/tests/quote-snapshots.test.ts
bun apps/web/src/tests/quote-comparison.test.ts
```

Native Bun unit, lint, typecheck, UI audit, and production Chromium verification (2026-12-06, `.worktrees/20261206-qte02b-delivery`, bun 1.4.5, no external carrier calls, no Docker/WSL):

| AC | Test location | Observed evidence |
|---|---|---|
| AC-QTE-02-01…05 | `apps/api/src/quote-normalization/quote-normalizer.unit.spec.ts` | A1 RED before module existed (`Cannot find module`), mutation RED on total check and 24 h cap, GREEN 5/5 pass. |
| AC-QTE-02-06…09 | `apps/api/src/quotes/quote-options.unit.spec.ts` | A2 causal RED before implementation: 0 pass / 4 fail; GREEN. |
| AC-QTE-02-10 | `apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts` | A2 causal RED before implementation: 0 pass / 3 fail; GREEN. |
| AC-QTE-02-11 | `apps/api/src/quotes/live-quotes.supertest.spec.ts` | Type-checked (`tsgo -p tsconfig.spec.json` pass); requires PostgreSQL `DATABASE_URL` in CI gate. |
| AC-QTE-02-12…15 (RED) | `apps/web/src/tests/live-quotes.test.ts`, `quote-comparison.test.ts` | Slice B causal RED before implementation: `live-quotes.test.ts` exited 1 (`AC-QTE-02-12` failed `error: invalid` at legacy 4-key `decodeOption:221`; `AC-QTE-02-14` failed stale-session check); `quote-comparison.test.ts` exited 1 (`comparison decoder must accept valid normalized option`). |
| AC-QTE-02-12…15 (GREEN) | `apps/web/src/tests/live-quotes.test.ts`, `quote-comparison.test.ts`, `quote-snapshots.test.ts` | GREEN: `live-quotes.test.ts` 6/6 pass, `quote-comparison.test.ts` pass, `quote-snapshots.test.ts` 2/2 pass. |
| UI & static gates | `apps/web` `typecheck`, `lint`, `biome check`, `lint:style-money`, `check-no-hardcode.mjs`, `test:visual`, `next build` | GREEN: `tsgo --noEmit` 0 errors, `oxlint` 0 errors, `biome lint/check` 0 errors, `lint:style-money` 0 violations (677 findings baseline), `hardcode-guard` PASS, `verify-visual` 10/10 PASS, `next build` 88/88 routes compiled cleanly. |
| AC-QTE-02-16…17 (Serial Chromium + 1440/390 captures) | Compiled production Next server (`next start`) driven serially by Playwright Chromium (`C:\Users\agy02\.gemini\antigravity-cli\brain\a5f738e1-407c-4f97-b981-8a037c1cdd77\scratch\verify-qte02b-prod.mjs`) + updated CI specs `apps/web/e2e/live-quotes.interactions.spec.ts` & `quote-comparison.interactions.spec.ts` | 8/8 serial production Chromium checks PASS with synthetic data: all 4 VAT states (`SEPARATE`, `INCLUDED`, `EXCLUDED`, `UNKNOWN`), catalog fee lines, SLA/EDD, pickup window, keyboard Space/Enter toggle, expired `BR-QTE-03` single-account refresh, legacy 4-key option, `UNKNOWN_ERROR`/`UNSUPPORTED` isolation, contradictory normalized 200 fail-closed, 403, 401, stale-session isolation, and `/shipping-options/compare` normalized + fail-closed checks. Zero page errors, zero console errors, zero axe-core violations, zero horizontal overflow (`1440/1440` and `390/390`). First visual inspection of `02-quotes-normalized-390.png` caught narrow flex squish on `EXPRESS`/`VTP_ECO`, fixed via `flex-col sm:flex-row` stacking and re-verified cleanly across 4 inspected captures under `C:\Users\agy02\.gemini\antigravity-cli\brain\a5f738e1-407c-4f97-b981-8a037c1cdd77\scratch\shots\` (`01-quotes-normalized-1440.png`, `02-quotes-normalized-390.png`, `03-quotes-invalid-1440.png`, `04-quotes-invalid-390.png`). |

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-QTE-02 --file docs/product-spec/work-items/FEAT-QTE-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun test apps/web/src/tests/live-quotes.test.ts
bun apps/web/src/tests/quote-comparison.test.ts
bun test apps/web/src/tests/quote-snapshots.test.ts
bun run --cwd apps/web typecheck
bun run --cwd apps/web lint
bunx biome check apps/web/src/features/live-quotes apps/web/src/features/quote-comparison/quote-comparison-api.ts apps/web/src/tests/live-quotes.test.ts apps/web/src/tests/quote-comparison.test.ts apps/web/e2e/live-quotes.interactions.spec.ts apps/web/e2e/quote-comparison.interactions.spec.ts
bun run lint:style-money
bun scripts/ai/check-no-hardcode.mjs
bun run test:visual
bun run --cwd apps/web build
git -c safe.directory=* diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and verification summary in the PR.
- [ ] Independent exact-head cross-family reviewer records a verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

1. `CARRIER_QUOTE_CLIENT` remains bound to `UnconfiguredCarrierQuoteClient` in production until real carrier adapters (FEAT-CAR-04) land, so production live quotes still answer `UNKNOWN_ERROR` / `ADAPTER_UNAVAILABLE` rather than invented prices; Slice B's 1440/390 captures and Chromium interaction tests use synthetic route responses matching the A2 OpenAPI contract.
2. In this isolated Windows worker account (`agy02`), `apps/web/e2e/cod-ledger-harness.ts` (`esbuild.build`) fails with `Cannot read directory "../../../../..": Access is denied` because `C:\Users\gumac\AI` denies `List Directory` to `agy02`. `cod-ledger-harness.ts` was left untouched; `apps/web/e2e/live-quotes.interactions.spec.ts` and `apps/web/e2e/quote-comparison.interactions.spec.ts` are updated, type-checked, and formatted for CI/host execution, while all 8 serial Chromium interaction, accessibility, session, fail-closed, and 1440/390 visual checks executed directly against the real compiled production `next build` / `next start` server.
3. `apps/api/src/quotes/live-quotes.supertest.spec.ts` (`AC-QTE-02-11`) requires PostgreSQL `DATABASE_URL` in CI (no local Docker/WSL run).
4. The pinned Linux screenshot baseline remains separate from local Windows production captures.
5. The fee component catalog mirrored in A1 and Slice B (`CATALOG-2026-10-31`) requires a code update when a new catalog revision introduces new fee codes.
