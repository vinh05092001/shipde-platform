# FEAT-QTE-02 — Every carrier price reads the same way: components, VAT, SLA, pickup window and expiry

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-02` |
| Feature ID | `FEAT-QTE-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 47, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged FEAT-CAR-01 fee component catalog vocabulary (revision `CATALOG-2026-10-31`, the `CATALOG_REVISION` exported by `@shipde/contracts`). Does not use the unmerged FEAT-QTE-01 branch (PR #754); see D1. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrongly summed fee, a VAT amount guessed from a total, or a quote that never expires makes the shop compare and pay the wrong price. Pure computation: no database, no network, no route. |
| Allowed paths | `apps/api/src/quote-normalization/**`, `apps/api/test-manifest/700-quote-normalization.txt`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-qte-02-a1-normalize` |
| Implementation checkout | `.worktrees/qte02` from main `5ef8dff3`. |
| Pull Request | Pending. Proposed title `[FEAT-QTE-02] Slice A1: normalize a carrier quote into fee components, VAT state, SLA, pickup window and expiry`. |

## Business outcome

An order operator comparing shipping options sees every carrier's price broken down the same way: base freight, surcharges, COD and insurance fees, a VAT state that is stated rather than guessed, the total payable, the delivery promise, the pickup window and until when the price holds. Cheapest and fastest (FEAT-SEL-01) can then compare like with like, and an expired price is refreshed before a shipment is created (BR-QTE-03). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-QTE-02 "Components, VAT, SLA, pickup window and expiry". QTE-01 owns the fan-out, QTE-03 the immutable snapshot. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-QTE-01 components are normalized but the raw response stays immutable; BR-QTE-03 an expired quote must be refreshed before create; BR-SEL-01 cheapest uses total payable cost. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | AC-QTE-01 (catalog level): all fee components, total, VAT state, SLA and expiry are normalized and raw snapshots remain traceable. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `CarrierQuote.components_json` normalized fee components; `total_fee_vnd` integer; `expires_at` "provider or platform policy". |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Quote: AVAILABLE → EXPIRED. |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | SCR-QUOTE-01 shows base fee, COD, insurance, VAT, surcharge and total; pickup window, SLA/EDD, quote expiry. |
| FEAT-CAR-01 fee catalog (`packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts`) | Fee component codes and categories: BASE_FREIGHT, SURCHARGE, REMOTE_AREA_SURCHARGE, COD_FEE, INSURANCE_FEE, RETURN_FEE, OTHER_FEE, VAT. |

## Preconditions and dependencies

The fee component vocabulary is merged (FEAT-CAR-01). No carrier adapter is deployed (CAR-04/06 unmerged), and the only route that produces quotes, `POST /shipping-options/live-quotes`, is in the open FEAT-QTE-01 PR. This slice therefore depends on nothing unmerged.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions on 2026-12-03 under the Operator's standing authorization; each may be overridden in review.

1. **D1 — A1 is the domain normalizer, without a route.** The only quote source is FEAT-QTE-01's live-quote route, still unmerged. A route that normalizes a client-sent price would let a client invent fees, so none is added. A1 ships `normalizeCarrierQuote` and `quoteState` as a pure module; A2 attaches the normalized fields to each AVAILABLE option of the live-quote response once QTE-01 is on main (that is where OpenAPI changes).
2. **D2 — Adapter answer shape.** One option is `{ service_code, fees[], total_fee_vnd, vat_included?, estimated_delivery_at?, sla_days?, pickup_window?, expires_at? }`. Each fee line carries a catalog code and integer VND. Adapters (CAR-04) map provider payloads to this shape and keep the raw payload for QTE-03.
3. **D3 — Untrusted, closed input.** Only own data properties of plain objects and dense arrays are read; getters, inherited keys, unknown keys, symbols and sparse arrays are refused. Any malformed field gives `{ ok: false, reason_code: INVALID_RESPONSE, field }` where `field` is a path such as `fees[1].code`; neither a value nor an unexpected key name is ever echoed. The input is never written to (BR-QTE-01) and the output is a new deep-frozen object.
4. **D4 — Components and totals.** Fee lines are 1..16, each code from the catalog at most once, exactly one BASE_FREIGHT. Amounts are integers in 0..MAX_SAFE_INTEGER; the sum must equal `total_fee_vnd` exactly and stay in the safe range, else INVALID_RESPONSE on `total_fee_vnd` (fail closed, no rounding). Components are returned in catalog order with category and `vat_applicable`, whatever order the carrier used. `total_payable_vnd` is the carrier's checked total.
5. **D5 — VAT state, never guessed.** A VAT fee line gives SEPARATE with its amount; `vat_included: true` gives INCLUDED and `false` EXCLUDED, both with amount null; nothing stated gives UNKNOWN. A VAT line together with `vat_included` is contradictory and refused. `subtotal_excl_vat_vnd` is given only when it is known (SEPARATE or EXCLUDED), else null. No VAT rate is applied to back-compute an amount.
6. **D6 — SLA and pickup window.** Date-times are strict RFC 3339 (real calendar date, second below 60, offset within ±23:59) and are returned in UTC ISO form so carriers compare. `sla_days` needs integers 0..60 with min ≤ max. A pickup window needs both ends and start before end. Absent values are null.
7. **D7 — Expiry.** A provider `expires_at` is used as given (source PROVIDER), even if already past, which then reads EXPIRED. Without one, the platform policy is receipt + 15 minutes (PLATFORM_POLICY). A provider expiry beyond receipt + 24 hours is capped there (PLATFORM_POLICY), so no price lives indefinitely. `quoteState(quote, now)` is EXPIRED at or after `expires_at`, and for a non-finite clock, else AVAILABLE. The receipt time must be an integer epoch; anything else is a programming error (TypeError).

## Author boundary and scope

In scope: the normalizer, strict readers, expiry state, unit tests and the test manifest entry.

Out of scope: the route and OpenAPI (A2, after QTE-01), adapter mapping of real provider payloads (CAR-04), raw response storage and `raw_response_ref` (QTE-03), ranking (SEL-01/02), the SCR-QUOTE-01 screen.

## Business rules and edge cases

- BR-QTE-01: the raw answer is read, never mutated; the normalized view is a separate frozen object.
- BR-SEL-01: the comparable figure is `total_payable_vnd`, checked against the lines.
- BR-QTE-03: `quoteState` gives the EXPIRED decision create must honour.
- Fractional, negative, string or oversized amounts, unknown or duplicate codes, a missing base freight, impossible dates, leap-second `:60` and inverted windows are INVALID_RESPONSE.

## API, event and data impact

No route, contract, migration, event, job or persisted row in A1. Exports `normalizeCarrierQuote(raw, { receivedAtMs })`, `quoteState(quote, nowMs)`, `PLATFORM_QUOTE_TTL_MS`, `MAX_QUOTE_TTL_MS` and the `NormalizedQuote` type from `apps/api/src/quote-normalization/quote-normalizer.ts`.

## WHERE (key files)

- `apps/api/src/quote-normalization/quote-normalizer.ts` — components, VAT, SLA, window, expiry (D4–D7).
- `apps/api/src/quote-normalization/quote-wire.ts` — strict readers and RFC 3339 parsing (D3, D6).
- `packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts:385` — fee component catalog mirrored by code.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-QTE-02-01 | A1. A frozen carrier answer with five fee lines in random order, VAT line, EDD, SLA days, pickup window and provider expiry in +07:00. | Components in catalog order with categories; subtotal, SEPARATE VAT, total payable; UTC SLA, window and expiry; output frozen; raw unchanged. | unit |
| AC-QTE-02-02 | A1. VAT included, excluded, not stated, or a VAT line plus the flag. | INCLUDED, EXCLUDED, UNKNOWN with null amount and subtotal only when known; contradiction INVALID_RESPONSE. | unit |
| AC-QTE-02-03 | A1. No provider expiry, one 4 weeks out, one already past; clock just before and at expiry. | Receipt + 15 min, capped at receipt + 24 h, provider value kept; AVAILABLE then EXPIRED. | unit |
| AC-QTE-02-04 | A1. Total mismatch, fractional/negative/string fee, unknown or duplicate code, no base, unknown key, getter, inherited prototype, sparse list, bad dates, inverted window or SLA. | INVALID_RESPONSE naming only the field path. | unit |
| AC-QTE-02-05 | A1. Lines whose sum passes MAX_SAFE_INTEGER; a single line at the limit. | INVALID_RESPONSE on total_fee_vnd; the limit itself normalizes exactly. | unit |

## UI states

No UI in A1. SCR-QUOTE-01 (Slice B) shows the components, VAT state ("VAT not stated" for UNKNOWN), SLA, pickup window and an expiry countdown with refresh.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Normalizer (this branch) | Pure normalization and expiry state, AC-01…05. About 270 production lines. |
| A2 — Live quotes carry normalized options | After QTE-01 merges: adapter seam returns D2 options; each AVAILABLE option exposes the normalized view; OpenAPI and HTTP tests. |
| B — Shipping options screen | SCR-QUOTE-01 breakdown and expiry. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the module; reach GREEN.

## Constitution check

- [x] Tenant scope: no data is read; the normalizer sees only one adapter answer.
- [x] RBAC: no route in A1; A2 inherits QTE-01's guards.
- [x] No PII, credential or provider text in results or errors; failures carry a field path only.
- [x] Integer VND only, exact sums, safe-range checks, no floating arithmetic.
- [x] RED observed before GREEN.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/quote-normalization/quote-normalizer.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-QTE-02-01…05 | `apps/api/src/quote-normalization/quote-normalizer.unit.spec.ts` | RED before the module existed: `Error: Cannot find module './quote-normalizer'`. |
| AC-QTE-02-04 | same file | RED by mutation: with the total check removed, `rawQuote({ total_fee_vnd: 70401 })` normalized instead of failing. GREEN with it restored. |
| AC-QTE-02-03 | same file | RED by mutation: without the 24 h cap a 2027 provider expiry was kept. GREEN with the cap. |
| AC-QTE-02-01…05 | same file | GREEN: 5 of 5 pass. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-QTE-02 --file docs/product-spec/work-items/FEAT-QTE-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quote-normalization/quote-normalizer.unit.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Nothing calls the normalizer in production until A2 wires it into live quotes after FEAT-QTE-01 merges, and real adapters (CAR-04) produce the D2 shape. The fee codes mirror catalog revision 2026-10-31 in code; a new catalog revision needs a code change.
