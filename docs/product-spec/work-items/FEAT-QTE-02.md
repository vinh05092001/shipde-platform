# FEAT-QTE-02 — Every carrier price reads the same way: components, VAT, SLA, pickup window and expiry

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-02` |
| Feature ID | `FEAT-QTE-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 47, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged FEAT-CAR-01 fee component catalog vocabulary (revision `CATALOG-2026-10-31`, `CATALOG_REVISION` exported by `@shipde/contracts`). Slice A1 (#777), FEAT-QTE-01, FEAT-SEL-01, FEAT-SEL-03, FEAT-ADR-02, and FEAT-QTE-03 are merged on `main`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `GEMINI` (Slice A2, 2026-12-06) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrongly summed fee, a VAT amount guessed from a total, a leaked raw provider field, or a quote that never expires makes the shop compare and pay the wrong price. |
| Allowed paths | Slice A2: `apps/api/src/quotes/carrier-quote-client.ts`, `apps/api/src/quotes/quote-options.ts`, `apps/api/src/quotes/quote-fanout.ts`, `apps/api/src/quotes/quote-comparison.ts`, `apps/api/src/quotes/quote-options.unit.spec.ts`, `apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts`, `apps/api/src/quotes/live-quotes.supertest.spec.ts`, `apps/api/test-manifest/702-live-quote-options.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A1 (merged #777): `apps/api/src/quote-normalization/**`, `apps/api/test-manifest/700-quote-normalization.txt`. |
| Reviewer | Fresh cross-family independent review of the exact implementation head |
| Branch | `feat/feat-qte-02-a2-quote-normalization` |
| Implementation checkout | Slice A2: `.worktrees/20261206-qte02a2-delivery` from `origin/main` `5afa8f84f`. Slice A1: `.worktrees/qte02` from `5ef8dff3`. |
| Pull Request | Slice A1 merged (#777). Slice A2 pending. Proposed title `[FEAT-QTE-02] Slice A2: normalized fee breakdown on live quote options`. |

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
| FEAT-CAR-01 fee catalog (`packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts`) | Fee component codes and categories: BASE_FREIGHT, SURCHARGE, REMOTE_AREA_SURCHARGE, COD_FEE, INSURANCE_FEE, RETURN_FEE, OTHER_FEE, VAT. |
| [FEAT-QTE-01](FEAT-QTE-01.md), [FEAT-QTE-03](FEAT-QTE-03.md), [FEAT-SEL-01](FEAT-SEL-01.md) | Live-quote route, fan-out error boundary, comparison/routing consumers and immutable snapshot recomputation. |

## Preconditions and dependencies

Slice A1 shipped the pure domain normalizer (`normalizeCarrierQuote` and `quoteState`) on `main` (#777). FEAT-QTE-01 (`POST /api/v1/shipping-options/live-quotes`), FEAT-SEL-01 (`POST /api/v1/shipping-options/comparison`), FEAT-SEL-03 (`POST /api/v1/shipping-options/routing-decision`), FEAT-ADR-02 address gating, and FEAT-QTE-03 quote snapshots are all merged on `main`. No live carrier adapter is deployed yet in `apps/api` (`CARRIER_QUOTE_CLIENT` remains `UnconfiguredCarrierQuoteClient` until CAR-04).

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

### Slice A2 decisions (2026-12-06)

8. **D8 — Additive `normalized` on `LiveQuoteOption`, preserving legacy partial options.** `LiveQuoteOption` keeps its 4 required QTE-01/SEL-01 wire fields (`service_code`, `total_fee_vnd`, `expires_at`, `sla_days`) and adds optional `normalized: NormalizedQuoteOption` (`NormalizedQuote` + `state: AVAILABLE | EXPIRED`). When an adapter returns D2 breakdown data (`fees`), `readQuoteOptions` delegates to the merged `normalizeCarrierQuote` and `quoteState`, syncs `total_fee_vnd = normalized.total_payable_vnd`, `expires_at = normalized.expires_at`, and `sla_days` from `normalized.sla`, and attaches `normalized`. Legacy partial options without D2 data omit `normalized` and keep their exact 4-key published contract rather than inventing fee components, VAT, pickup window, or expiry.
9. **D9 — Missing info vs invalid explicit payload & live-quote bounds.** Any option carrying an explicit D2-only key (`fees`, `vat_included`, `estimated_delivery_at`, `pickup_window`) with a non-`undefined` value or accessor is routed strictly to `normalizeCarrierQuote`: `fees: null`, `fees: []`, missing `fees` alongside `vat_included`/`pickup_window`/`estimated_delivery_at`, `vat_included: null`, contradictory VAT line + flag, fee sum mismatch, fractional/negative VND, bad dates, inverted windows, getters, sparse arrays, or non-plain prototypes all fail closed as `UNKNOWN_ERROR` / `INVALID_RESPONSE` for that account only. Unknown or raw provider keys fail closed on both D2 and legacy options. Live-quote bounds (`OPTION_SERVICE_CODE` `/^[A-Za-z0-9_-]{1,32}$/`, `MAX_QUOTE_FEE_VND = 1_000_000_000`, `MAX_QUOTE_OPTIONS = 32`) are enforced on every option.
10. **D10 — Real answer receipt time & SEL consumer expiry reuse.** `quote-fanout.ts` captures `Date.now()` when each carrier account's promise resolves and passes it as `receivedAtMs` so `received_at`, `PLATFORM_POLICY` expiry (`+15 min` / `+24 h` cap), and `state` are derived from real receipt time. `quote-comparison.ts` (consumed by both `/shipping-options/comparison` and `/shipping-options/routing-decision`) reuses `quoteState(o.normalized, nowMs)` when `o.normalized` is present, keeping expired options out of ranked comparisons and routing overrides while preserving `ComparedQuoteOption` wire fields and tie-break semantics.
11. **D11 — Adapter seam honesty.** `CARRIER_QUOTE_CLIENT` remains bound to `UnconfiguredCarrierQuoteClient` in production until real adapters (CAR-04) land. Neither prototype web adapters (`apps/web/src/adapters/ghn.adapter.ts`) nor testkit mocks (`packages/testkit/src/carriers/mock-ghn.ts`) are wired into production live quotes.

## Author boundary and scope

In scope (Slice A2): extending `CarrierQuoteOption` / `QuotedOption`, `quote-options.ts` option reader/normalizer wiring, `quote-fanout.ts` receipt-time normalization, `quote-comparison.ts` `quoteState` reuse, OpenAPI `NormalizedQuote*` + `LiveQuoteOption.normalized` schemas and generated `@shipde/contracts` types, unit + HTTP/app + PostgreSQL supertest coverage, test manifest `702-live-quote-options.txt`, this Work Item, its register row, and its TRACEABILITY row.

Out of scope: real carrier adapter implementations (CAR-04), raw response persistence (QTE-03, already merged), `SCR-QUOTE-01` UI and `apps/web` strict decoders (Slice B), Prisma migrations, protected gate/CI files.

## Business rules and edge cases

- BR-QTE-01: the raw answer is read, never mutated; the normalized view is a fresh object with no raw provider keys or values.
- BR-SEL-01: the comparable figure is `total_fee_vnd === normalized.total_payable_vnd`, checked against the lines.
- BR-QTE-03 & BR-AVL-03: `quoteState` marks expired options `EXPIRED` and excludes them from comparison badges and routing selection/overrides.
- BR-AVL-02: invalid explicit D2 payloads, throwing getters, and timeouts settle only their own account as `UNKNOWN_ERROR` (`INVALID_RESPONSE` / `TIMEOUT`), never `UNSUPPORTED` and never stalling sibling accounts.

## API, event and data impact

No migration, event, job or persisted row. `POST /api/v1/shipping-options/live-quotes` (and `results[]` on `POST /api/v1/shipping-options/comparison` and `POST /api/v1/shipping-options/routing-decision`) now exposes optional `normalized: NormalizedQuoteOption` on `LiveQuoteOption` when the adapter seam supplies D2 fee breakdown data. Adds OpenAPI schemas `NormalizedQuoteFeeComponent`, `NormalizedQuoteVat`, `NormalizedQuoteSla`, `NormalizedQuotePickupWindow`, `NormalizedQuoteOption` and exports matching TypeScript types from `@shipde/contracts`.

## WHERE (key files)

- `apps/api/src/quote-normalization/quote-normalizer.ts:219` — `normalizeCarrierQuote` and `quoteState` (A1 D4–D7).
- `apps/api/src/quote-normalization/quote-wire.ts:19` — strict readers and RFC 3339 parsing (A1 D3, D6).
- `apps/api/src/quotes/carrier-quote-client.ts:40` — `CarrierQuoteOption` (optional D2 seam fields) and `QuotedOption` (`normalized?`).
- `apps/api/src/quotes/quote-options.ts:88` — `readNormalizedOption`, `readQuoteOption` (`quote-options.ts:139`) and `readQuoteOptions` (`quote-options.ts:169`) (A2 D8–D9).
- `apps/api/src/quotes/quote-fanout.ts:167` — `fanOutQuotes` wiring `readQuoteOptions` with per-account `Date.now()` receipt time (A2 D10).
- `apps/api/src/quotes/quote-comparison.ts:100` — `compareQuotes` reusing `quoteState(o.normalized, nowMs)` (A2 D10).
- `docs/product-spec/contracts/openapi.yaml:16519` — `NormalizedQuote*` schemas and `LiveQuoteOption.normalized`.
- `packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts:385` — fee component catalog mirrored by code.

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

## UI states

No UI in Slice A1 or Slice A2. SCR-QUOTE-01 (Slice B) will decode `LiveQuoteOption.normalized` and display the components, VAT state ("VAT not stated" for UNKNOWN), SLA, pickup window and an expiry countdown with refresh.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Normalizer (merged #777) | Pure normalization and expiry state, AC-01…05. |
| A2 — Live quotes carry normalized options (this branch) | Adapter seam accepts optional D2 fields while preserving legacy partial options; fan-out normalizes D2 options via `normalizeCarrierQuote` + `quoteState` at real answer receipt; SEL comparison reuses `quoteState`; OpenAPI, `@shipde/contracts`, unit and HTTP/app tests, AC-06…11. |
| B — Shipping options screen | SCR-QUOTE-01 breakdown and expiry UI + web decoder update. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the A1 module; reach GREEN (#777).
- [x] T04 — Record A2 decisions D8–D11, update OpenAPI and regenerate `@shipde/contracts`.
- [x] T05 — Write A2 unit and HTTP/app tests (`AC-QTE-02-06…10`) and observe causal RED.
- [x] T06 — Implement A2 seam, `quote-options.ts`, `quote-fanout.ts`, `quote-comparison.ts` and `AC-QTE-02-11`; reach GREEN across unit, HTTP/app, web consumer, lint, format, typecheck, and contract gates.

## Constitution check

- [x] Tenant scope: inherited unchanged from QTE-01's RepeatableRead eligibility transaction (`merchant_id` + `accountScope()`); verified by HTTP test `AC-QTE-02-10`.
- [x] RBAC: inherited unchanged (`RbacSeedGuard`, `SessionGuard`, `PermissionsGuard` with `shipment:quote_carrier`); verified 401/403 in `AC-QTE-02-10`.
- [x] No PII, credential or raw provider text in responses, errors or logs; unknown/raw option keys fail closed as `INVALID_RESPONSE`.
- [x] Integer VND only, exact sums, safe-range and 1e9 ceiling checks, no floating arithmetic; `bun run lint:style-money` reports 0 violations.
- [x] Causal RED observed before GREEN on all A1 and A2 tests.

## Verify & RED

Native Bun unit and HTTP/app command:

```sh
bun test --cwd apps/api ./src/quote-normalization/quote-normalizer.unit.spec.ts ./src/quotes/quote-options.unit.spec.ts ./src/quotes/live-quotes-normalization.http.unit.spec.ts ./src/quotes/quotes.unit.spec.ts ./src/quotes/quote-comparison.unit.spec.ts ./src/quotes/routing-decision.unit.spec.ts ./src/quotes/routing-policy.unit.spec.ts ./src/quotes/quote-address.unit.spec.ts ./src/quote-snapshots/quote-snapshot.unit.spec.ts ./src/quote-snapshots/quote-selection.unit.spec.ts ./src/quote-snapshots/quote-selection-access.unit.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-QTE-02-01…05 | `apps/api/src/quote-normalization/quote-normalizer.unit.spec.ts` | A1 RED before module existed (`Cannot find module`), mutation RED on total check and 24 h cap, GREEN 5/5 pass. |
| AC-QTE-02-06…09 | `apps/api/src/quotes/quote-options.unit.spec.ts` | A2 causal RED before implementation: 0 pass / 4 fail (`UNKNOWN_ERROR` on D2 options without `expires_at`, `normalized === undefined`, missing `SHORT_LIVED`/`ECO_POLICY` in comparison). |
| AC-QTE-02-10 | `apps/api/src/quotes/live-quotes-normalization.http.unit.spec.ts` | A2 causal RED before implementation: 0 pass / 3 fail (`TypeError: undefined is not an object (evaluating '...normalized...')` after 401/403/400/cross-tenant checks passed). |
| AC-QTE-02-01…10 + QTE-01/QTE-03/SEL-01/SEL-03/ADR-02 | 11 API spec files above | GREEN: 48 pass, 0 fail in 2.41s (`bun test --cwd apps/api ...`). |
| AC-QTE-02-11 | `apps/api/src/quotes/live-quotes.supertest.spec.ts` | Type-checked (`tsgo -p tsconfig.spec.json` pass); requires PostgreSQL `DATABASE_URL` in CI gate (no local Docker/WSL run). |
| Web consumer preservation | `apps/web/src/tests/live-quotes.test.ts`, `quote-comparison.test.ts`, `quote-snapshots.test.ts` | GREEN: 4 pass, 0 fail (`bun test`). |

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-QTE-02 --file docs/product-spec/work-items/FEAT-QTE-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run contract:check
bun run format:check
bun run lint
bun run typecheck
bun run lint:style-money
bun scripts/ai/check-no-hardcode.mjs
bun test --cwd apps/api ./src/quote-normalization/quote-normalizer.unit.spec.ts ./src/quotes/quote-options.unit.spec.ts ./src/quotes/live-quotes-normalization.http.unit.spec.ts ./src/quotes/quotes.unit.spec.ts ./src/quotes/quote-comparison.unit.spec.ts ./src/quotes/routing-decision.unit.spec.ts ./src/quotes/routing-policy.unit.spec.ts ./src/quotes/quote-address.unit.spec.ts ./src/quote-snapshots/quote-snapshot.unit.spec.ts ./src/quote-snapshots/quote-selection.unit.spec.ts ./src/quote-snapshots/quote-selection-access.unit.spec.ts
bun test apps/web/src/tests/live-quotes.test.ts apps/web/src/tests/quote-comparison.test.ts apps/web/src/tests/quote-snapshots.test.ts
git -c safe.directory=* diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and verification summary in the PR.
- [ ] Independent exact-head cross-family reviewer records a verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

1. `CARRIER_QUOTE_CLIENT` remains bound to `UnconfiguredCarrierQuoteClient` in production until real carrier adapters (FEAT-CAR-04) land, so production live quotes still answer `UNKNOWN_ERROR` / `ADAPTER_UNAVAILABLE` rather than invented prices.
2. `apps/api/src/quotes/live-quotes.supertest.spec.ts` (`AC-QTE-02-11`) requires a PostgreSQL `DATABASE_URL` and was not executed locally (no Docker/WSL); it is verified by `tsgo -p tsconfig.spec.json`, while full HTTP/app coverage ran locally in `live-quotes-normalization.http.unit.spec.ts` (`AC-QTE-02-10`).
3. `apps/web` strict response decoders (`apps/web/src/features/live-quotes/live-quotes-api.ts` and `quote-comparison-api.ts`) currently enforce a closed 4-key legacy `LiveQuoteOption` object; Slice B (UI) will extend those decoders and render the `normalized` breakdown on `SCR-QUOTE-01` before live D2 carrier adapters are enabled.
4. The fee component catalog mirrored in A1 (`CATALOG-2026-10-31`) requires a code update when a new catalog revision introduces new fee codes.
