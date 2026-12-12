# FEAT-SEL-01 — Compare live quotes: cheapest, fastest and balanced

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEL-01` |
| Feature ID | `FEAT-SEL-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 49, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-QTE-01` A1 (`feat/feat-qte-01-a1`, PASSed, not yet merged): reuses its route guards, eligibility read, fan-out and error filter. Reads the `FEAT-QTE-02` A1 `sla_days` bounds on main. `FEAT-DASH-02` (carrier performance) is not on main, so history is reported unavailable (D5). |
| Assigned author | `CLAUDE` (Plan + Slice A1); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong badge steers an operator to a dearer or slower carrier; an expired price must never be presented as bookable. |
| Allowed paths | Task C: this item, quote comparison API/module/tests, carrier-performance service/module/view, web comparison components/decoder/tests and interaction spec, OpenAPI and generated contracts. Slice B: `apps/web/src/features/quote-comparison/**`, `apps/web/src/app/shipping-options/compare/**`, `apps/web/src/tests/quote-comparison.test.ts`, `apps/web/e2e/quote-comparison.interactions.spec.ts`, this Work Item, its register row and its traceability row. A1 (merged): `apps/api/src/quotes/**`, `apps/api/src/quote-normalization/quote-normalizer.ts`, `apps/api/test-manifest/1200-quote-comparison.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-sel-01-b-comparison-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `8a26cee3c`. A1: `.worktrees/sel01`. |
| Pull Request | A1 merged. Slice B pending, proposed title `[FEAT-SEL-01] Slice B: live quote comparison UI (cheapest, fastest, balanced on SCR-QUOTE-01)`. |

## Task C — Shop carrier reliability (2026-12-11)

Owner-assigned implementation on `feat/1211-qtemap-c`, checkout `.worktrees/1211-qtemap-c`, base `b3fd125114f8979e735eb02c97d1513dcb9c4743`.

The comparison reads DASH-02 outcome counts in the eligibility transaction. The cohort uses shipment creation dates, today plus the previous 29 Asia/Ho_Chi_Minh calendar days, the session merchant, and the caller's authorized order origins. Returned includes RETURNING. Permission and entitlement denials hide counts and rate. Each bookable service of a carrier gets the same shop/carrier sample. The legacy history envelope and ranking retain their existing contract.

## Business outcome

An order operator sees, for one parcel and route, every bookable carrier price side by side with the cheapest, the fastest and the best price-for-speed option marked, so the choice takes one look instead of a manual comparison. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-02](../docs/02-business/USE-CASES.md)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SEL-01 "Cheapest, fastest, balanced and historical performance". SEL-02 owns shop weights and reasons, SEL-03 auto-routing. |
| [BR-SEL-01, BR-SEL-03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Cheapest uses total payable cost. Historical performance may influence ranking only after a minimum sample and never creates availability. |
| [AC-SEL-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md#ac-sel-01) | Cheapest uses total fee, fastest uses comparable SLA, balanced exposes a score. Manual override is recorded at selection (SEL-03, QTE-03), not here. |
| [SCR-QUOTE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Cheapest/fastest/balanced badges. |
| [FEAT-QTE-01](FEAT-QTE-01.md) and [FEAT-QTE-02](FEAT-QTE-02.md) | Live fan-out, guards and budget; `sla_days` shape and 0..60 day bound. |

## Preconditions and dependencies

QTE-01 A1 provides `POST /shipping-options/live-quotes`, its body reader, guards, eligibility transaction and adapter seam. Its options carried only service, fee and expiry, so the comparison could not mark a fastest option. No carrier adapter is deployed, so production answers stay `ADAPTER_UNAVAILABLE` and the comparison is empty until adapters bind.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions under the operator's standing authorization; each may be overridden in review.

1. **D1 — Route.** `POST /api/v1/shipping-options/comparison` (`compareQuotes`), synchronous 200, same body, body reader, guards, permission `shipment:quote_carrier`, account scope, budget and errors as `getLiveQuotes`. A read: nothing is chosen, routed or stored. The response repeats the per-account `results` so unavailable carriers stay explained, and adds `compared_at`, `options` and `history`.
2. **D2 — Comparable options.** Every option of an AVAILABLE account whose `expires_at` is null or later than `compared_at` (taken once, after the last carrier answered). A leap-second expiry ends one second after `:59`; "later" is judged on every fractional-second digit, so `00:00:00.0009Z` is later than `00:00:00.000Z` (round 2 fix); an unparseable expiry is treated as expired.
3. **D3 — Badges.** CHEAPEST: lowest `total_fee_vnd`, the carrier's total payable (BR-SEL-01). FASTEST: lowest guaranteed `sla_days.max_days`, then `min_days`. BALANCED: highest `balanced_score`. Ties, per badge: CHEAPEST by the lower `max_days` (an option without an SLA last), then input order; FASTEST by the lower fee, then input order; BALANCED by the lower fee, then the lower `max_days`, then input order. Input order is account creation, then carrier answer order; `min_days` breaks ties for FASTEST only. An option without an SLA can be CHEAPEST but not FASTEST or BALANCED, and its score is null. One option can hold several badges. **Decision 2026-12-11 (owner-delegated):** a carrier-stated delivery estimate counts as `sla_days`. GHN's quote `leadtime` is converted to whole calendar days in Asia/Ho_Chi_Minh (clamped 0–60, `min_days = max_days`), so it can hold FASTEST/BALANCED and feed SEL-03 routing. The UI labels it an estimate ("Giao trong X ngày"). Carriers whose fee API states no timing (Viettel Post, GHTK, J&T today) stay untimed: a speed is never guessed from distance.
4. **D4 — Balanced score.** Integer 0..100 over options that state an SLA: `round(50 × price + 50 × speed)`, where each part scales linearly from 1 (lowest fee or `max_days`) to 0 (highest); one distinct value scores 1. Fixed equal weights until SEL-02 shop weights land.
5. **D5 — Historical performance.** FEAT-DASH-02 is not on main, so `history` is `{ available: false, reason_code: PERFORMANCE_SOURCE_UNAVAILABLE }` and every option's `historical_performance` is null. No second branch is stacked for it. History never changes a badge in A1 (BR-SEL-03 sample rule belongs with the source).
6. **D6 — SLA in the fan-out.** The adapter option gains optional `sla_days { min_days, max_days }` in the QTE-02 wire shape: whole days 0..60 (`MAX_SLA_DAYS`, now exported), `min_days <= max_days`, no other key. Absent or null is "no SLA"; anything malformed makes the account UNKNOWN_ERROR INVALID_RESPONSE like any other malformed field. Every adapter field (outcome kind, reason, options, each option field including `sla_days`) is read exactly once inside a per-account error boundary and the checked copy is what passes through: a field that throws or changes between reads fails only its own account with UNKNOWN_ERROR INVALID_RESPONSE, and a final catch on each account keeps the fan-out `Promise.all` from ever rejecting (round 1 fix). Live-quote options now always carry `sla_days` (nullable), so `LiveQuoteOption` lists it.

## Author boundary and scope

In scope: the comparison route, SLA pass-through, badge and score rules, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: shop weights and reason text (SEL-02), auto-routing, selection and override records (SEL-03), snapshots (QTE-03), carrier performance data (DASH-02), the SCR-QUOTE-01 screen (Slice B).

## Business rules and edge cases

- Money is integer VND; the comparison never computes a fee, it only orders the carrier's totals.
- Expired, unavailable, timed-out and malformed answers never receive a badge.
- An empty or all-unavailable fan-out gives `options: []` and no badges.

## API, event and data impact

`POST /api/v1/shipping-options/comparison` returns `QuoteComparisonResponse` `{ data: { results[], truncated, compared_at, options[], history }, meta }`. `LiveQuoteOption` gains required nullable `sla_days`. Errors as `getLiveQuotes`. No migration, event, job or persisted row.

## WHERE (key files)

- `apps/api/src/quotes/quote-comparison.ts:85` — comparable options, score and badges (D2–D5).
- `apps/api/src/quotes/quote-comparison.controller.ts:52` — route (D1).
- `apps/api/src/quotes/quote-fanout.ts:87` — `slaDays`, `readOption` and the per-account `classify` boundary: one read per adapter field, validation and pass-through (D6).
- `apps/api/src/quotes/quote-body-parser.ts:8`, `quotes.module.ts` — body reader and receipt stamp cover the new route.
- `docs/product-spec/contracts/openapi.yaml:3353` — `compareQuotes`, `QuoteComparisonResponse`, `ComparedQuoteOption`, `QuoteSlaDays`.

## Acceptance matrix

AC IDs are local to this plan. Each ID names one executable test.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEL-01-01 | A1. Four options with mixed fees and SLAs, one without SLA; tie cases. | Cheapest is the lowest fee (the no-SLA option), fastest the lowest max_days, balanced the highest score (63); ties resolve by fee, SLA, then order. | unit |
| AC-SEL-01-02 | A1. Timed-out account, an option expiring exactly now, an unparseable expiry, a leap-second expiry. | Only the live option is compared; leap second ends one second later. | unit |
| AC-SEL-01-03 | A1. Adapter sends valid, absent and malformed `sla_days` (min > max, 61, fractional, extra key, string, array). | Valid passes through, absent is null, malformed is UNKNOWN_ERROR INVALID_RESPONSE. | unit, fan-out |
| AC-SEL-01-04 | A1. Any comparison. | `history` unavailable with reason; `historical_performance` null; badges unaffected. | unit |
| AC-SEL-01-05 | A1. Owner, three ACTIVE accounts, one hangs. | 200 with three results (one TIMEOUT) and ECO cheapest, EXP fastest, STD balanced; correlation matches header. | integration, HTTP + PostgreSQL |
| AC-SEL-01-06 | A1. Tenant B names tenant A's account. | 200 with no results, no options, foreign account never asked. | integration, HTTP + PostgreSQL |
| AC-SEL-01-07 | A1. No session, WAREHOUSE role, negative COD, malformed JSON. | 401, 403, 400 naming the field, 400 canonical; no carrier asked. | integration, HTTP + PostgreSQL |
| AC-SEL-01-08 | Slice B. Operator compares live quotes on `/shipping-options/compare` (SCR-QUOTE-01) with mixed fees, SLAs, and a timed-out carrier account. | Renders `Rẻ nhất`/`Nhanh nhất`/`Cân bằng` badges, integer VND totals, secondary balanced score, quiet "no performance history yet" note (`history.available === false`), and isolated `UNKNOWN_ERROR`/`TIMEOUT` account row; passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-SEL-01-09 | Slice B. Partial dimensions blocked client-side, `403` missing permission, `503 QUOTE_BUDGET_EXHAUSTED`, and `401` session expiry. | Client guard blocks partial dimensions; `403` displays safe warning banner without leaking raw server text; `401` ends session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |
| AC-SEL-01-10 | 0, 29, 30, 99 and 100 settled observations | Hide rate below 30, mark 30–99 indicative and 100+ rankable. Rate is the delivered fraction in [0,1]. | API unit |
| AC-SEL-01-11 | Multiple GHN services, foreign shop, excluded dates/statuses, report entitlement disabled | Counts agree across services and exclude other shops and out-of-window shipments. Denied readers see null counts and rate. | HTTP + PostgreSQL |
| AC-SEL-01-12 | Compare with eligible and small samples or a legacy payload | Show percentage, sample and 30-day scope, label indicative rates, show “Chưa đủ dữ liệu” for small samples. Legacy responses still decode. | web unit + Chromium + axe |

## Task B — handoff verdicts, VAT and fees

The owner assigned the comparison API, carrier quote adapters, OpenAPI, generated contracts and this Work Item on `feat/1211-qtemap-b2`. The verification base is `a414be0db9d2b8d572bcc18be13295b618dd7805`, including the scoped reliability projection. Carrier evidence is from injected transport responses for the requested account and route.

| Acceptance criterion | Observed evidence |
|---|---|
| AC-SEL-01-13. Show a verdict for delivery, pickup and drop-off with carrier source and receipt time. | GHTK’s explicit delivery flag and an explicit pickup window confirm their respective handoffs. Price-only replies and GHN remote fees leave handoffs unverified. The PostgreSQL HTTP test compares the option receipt with the account’s normalization time before the slower account times out. |
| AC-SEL-01-14. Preserve supplied integer fee lines, including zero, and explicit VAT flags. | GHN and GHTK adapter tests check the fee components. GHTK retains its original null expiry. The comparison unit checks both boolean flags, missing VAT and separately itemized VAT. Total-only quotes have an empty fee list. |
| AC-SEL-01-15. Keep carrier refusals verbatim when safe and preserve account isolation and consumer compatibility. | GHN, GHTK, Viettel Post and J&T transport fixtures cover provider refusals. The comparison Supertest covers a refusal alongside a timeout and available options. The existing web decoder accepted all five successful HTTP response bodies, including the combined reliability and handoff fields. |

The regression test initially observed `CONFIRMED` for delivery on a price-only GHN quote where `UNVERIFIED` was required. After the fix, all 62 focused API tests passed across the comparison, live normalization, four quote adapters and J&T/Viettel transports. All three comparison Supertests passed against a disposable PostgreSQL 16 cluster with the repository migrations.

Verification used `bun test` in each app, including the web quote-route and quote-comparison suites. The mocked Chromium interaction spec passed 8/8. Both app typechecks, the API spec typecheck, both app lints, `contract:generate`, `contract:check` (322 paths), and `format:check` passed. Carrier credentials and live provider traffic were outside this verification.

## UI states

Slice B (`/shipping-options/compare`, SCR-QUOTE-01) renders:
- Route/parcel/COD/declared-value form with full-dimension or weight-only validation.
- Quiet historical-performance unavailable notice while `history.available` is `false`.
- Bookable compared options table with `CHEAPEST`/`FASTEST`/`BALANCED` badges, canonical integer `formatVnd` totals, SLA day ranges, secondary `balanced_score`, and quote expiry.
- Per-account fan-out table showing `AVAILABLE`/`UNKNOWN_ERROR`/`UNSUPPORTED`/`ACCOUNT_ACTION_REQUIRED`, reason codes, and `latency_ms` so slow or timed-out carriers stay explained.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Comparison API (merged) | Route, SLA pass-through, badges, score, contract. AC-01 through AC-07. |
| B — Badges on SCR-QUOTE-01 (this branch) | `/shipping-options/compare` live quote comparison UI with cheapest/fastest/balanced badges, secondary score, quiet history note, and per-account fan-out status (AC-08…09). |
| C — Shop carrier reliability | Scoped DASH-02 counts enrich the comparison via the separate `reliability` field (AC-10…12). |

- [x] T01 — Record D1–D6 and the matrix.
- [x] T02 — Write unit tests; observe RED by mutation.
- [x] T03 — Implement module and contract; reach GREEN.
- [x] T04 — Isolated HTTP + PostgreSQL run merged in A1.
- [x] T05 — Slice B: implement `/shipping-options/compare` UI (`quote-comparison-api.ts`, `QuoteComparisonPanel.tsx`, `app/shipping-options/compare/page.tsx`), unit tests (`quote-comparison.test.ts`), and Playwright Chromium + axe suite (`quote-comparison.interactions.spec.ts`).

## Constitution check

- [x] Tenant and scope come from the QTE-01 eligibility read; nothing new is read from the database.
- [x] SessionGuard plus PermissionsGuard on the route.
- [x] No PII or credentials in responses or logs. The comparison can return safe carrier refusal text as specified in Task B. No audit event: the read changes nothing.
- [x] Integer VND only.
- [x] RED observed before GREEN on the unit rows.

## Verify & RED

Task C, 2026-12-11. RED on the real comparison endpoint returned no `reliability`, and the closed web decoder rejected the enriched option. A full-report projection also reproduced HTTP 500 when aggregate fees exceeded the report's safe integer range. The comparison now reads only scoped settled counts.

- `bun test` on the comparison and carrier-performance unit and Supertest files in `apps/api` passed all 27 cases against disposable PostgreSQL 16.
- Web display of reliability ships with FEAT-QTE-MAP slice A (`quote-facts.ts` decodes `reliability`, `QuoteOptionRow.tsx` shows rate, sample and 30-day scope; covered by `quote-comparison.interactions.spec.ts`). This API slice therefore lands after slice A, because the pre-A closed web decoder rejects the enriched option. The duplicate web refactor from the Task C lane was dropped.
- API and web `bunx tsgo --noEmit`, API spec typecheck, both app lint scripts, formatting, OpenAPI regeneration/drift check, UI audit and the native Gitleaks scan passed.

A1 writer receipt, 2026-12-03. The unit file runs locally; the supertest runs in the isolated gate:

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/quote-comparison.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/quote-comparison.supertest.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SEL-01-01–03 | `apps/api/src/quotes/quote-comparison.unit.spec.ts` | RED by mutation: dropping the expiry filter, the SLA validation and the price weight failed 4 of 5 tests. GREEN restored. |
| AC-SEL-01-01–04 and AC-QTE-01-01–05 | same file and `quotes.unit.spec.ts` | GREEN: 10 passed, 0 failed. |
| AC-SEL-01-03 (round 1 fix) | `quote-comparison.unit.spec.ts` "a throwing or shifting adapter field fails only its own account" | RED on `e134aa3a`: a throwing `sla_days` getter rejected the fan-out (`Error: getter` at `quote-fanout.ts:103`). GREEN after the fix: 11 passed, 0 failed with `quotes.unit.spec.ts`. |
| AC-SEL-01-05–07 | `apps/api/src/quotes/quote-comparison.supertest.spec.ts` | Written and type-checked, not run locally: needs the isolated PostgreSQL gate. |
| AC-SEL-01-08–09 | `apps/web/src/tests/quote-comparison.test.ts`, `apps/web/e2e/quote-comparison.interactions.spec.ts` | Unit tests verify request builder (rejecting partial dimensions) and closed-schema `QuoteComparisonData` decoding (enforcing D3 no-SLA badge/score invariants); Playwright Chromium + axe suite verifies cheapest/fastest/balanced badges, integer VND totals, quiet history note, timed-out account isolation, axe 0 violations, safe `403`, and `401` session end. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SEL-01 --file docs/product-spec/work-items/FEAT-SEL-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate && pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/quote-comparison.unit.spec.ts src/quotes/quote-comparison.supertest.spec.ts
pnpm lint && pnpm format:check && pnpm typecheck
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review rounds:

| Round | Head | Reviewer | Verdict | Findings and fixes |
|---|---|---|---|---|
| 1 | `e134aa3a` (merge `018c9327`) | Codex | CHANGES_REQUIRED | P1: `sla_days` was read before the validator's error boundary, so a throwing getter rejected `Promise.all` and both quote routes answered 500. Fix: one read per field inside a per-account boundary plus a final per-account catch (D6). Non-blocking: per-badge tie-breaks now spelled out in the contract, D3 and the code comment; ranking unchanged. |
| 2 | pending | Codex | pending | — |

## Residual limitations

A1 originally had no deployed adapters or performance source. Task C exposes authorized DASH-02 history as a separate metric. Comparison badge weights remain fixed at 50/50. `estimated_delivery_at` is not compared; only day ranges are.

## Field error verification

On `/shipping-options/compare`, "So sánh báo giá trực tiếp" is no longer disabled while the form is invalid, so a rejected submit gives feedback. The rejected fields (for example the empty origin district and ward codes) are marked `aria-invalid`, tied to the message through `aria-describedby`, the message keeps `role="alert"`, and focus moves to the first rejected field. Nothing is sent. The marks follow the live draft and clear once the value is fixed. `buildQuoteComparisonRequest` now names the rejected fields; its messages and rules are unchanged. `apps/web/e2e/quote-comparison.interactions.spec.ts` covers empty origin codes; it failed on the original build (the button could not be clicked). Typecheck, the quote-comparison unit test, Biome and Oxlint passed, and the spec file passed 5/5 locally in Chromium.
