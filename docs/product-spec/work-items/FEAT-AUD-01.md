# FEAT-AUD-01 — Finance sees what a shipment should have cost, line by line

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-01` |
| Feature ID | `FEAT-AUD-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 98, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the address folding and province reference (`FEAT-ADR-01`), the session re-read and body/path guards of `FEAT-TRK-04`, and the foundation `shipments`, `orders`, `warehouses`, `rate_cards` and `rate_tiers` tables. The approved rate versions of `FEAT-RATE-02`/`FEAT-RATE-03` are not on main (D1). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked result exposes another shop's or warehouse's parcels and contract prices; a wrong amount shown as authoritative could make Finance dispute a correct carrier charge. Read-only: no write except the denial audit row, no carrier call. |
| Allowed paths | `apps/api/src/expected-fees/**`, the shared guards in `apps/api/src/tracking/{tracking-actor,tracking-body-guard,tracking-path-guard}.ts` (generalized, tracking behaviour unchanged), one import line in `apps/api/src/app.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/940-expected-fee.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-aud-01-a1-expected-fee` |
| Implementation checkout | `.worktrees/aud01` from main `2316e7a7`. |
| Pull Request | Pending. Proposed title `[FEAT-AUD-01] Slice A1: calculate a shipment's expected base freight from the shop's rate card`. |

## Business outcome

Finance and the shop owner open one shipment and see the base freight Ship Dễ expects from the shop's rate card: which card and tier applied, which weight counted and why, and which fee components the card does not cover yet. When an input is missing or the rate data is ambiguous, they see why instead of a guessed number. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-05 step 7](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-01: approved rate version and component-by-component result. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-RATE-01 only approved effective rules can declare a charge wrong; BR-RATE-02 unapproved/ambiguous rules give suspected or data-incomplete results; BR-AUD-02 missing data affects only checks needing it; BR-AUD-04 the rate check uses carrier weight. |
| [Processes](../docs/02-business/END-TO-END-PROCESSES.md) | PR-05 steps 6–7: select effective rate rules, compute expected fee components. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit and View contract rates. |
| Carrier catalog fee components (`packages/testkit/src/carriers/catalog/catalog-2026-10-31.data.ts`) | Canonical fee component codes (`BASE_FREIGHT` … `VAT`). |

## Preconditions and dependencies

The foundation `rate_cards` (per carrier account, version, effective dates, volumetric divisor) and `rate_tiers` (route type, weight band, base fee, step fee) exist on main; they carry no approval state. Shipments carry declared and carrier-charged weight and dimensions. This slice adds no table and no migration. Rate authoring and approval (FEAT-RATE-02/03) and the audit run (later FEAT-AUD slices) are outside it.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Basis and authority.** A1 calculates from the foundation `rate_cards`, the only rate data on main. They have no approval record, so every result carries `authoritative: false`: per BR-RATE-01/02 it may inform Finance but never declares a carrier charge wrong. When FEAT-RATE-03 lands, a later slice switches to approved versions and lifts the flag.
2. **D2 — Permission.** `reconciliation:run_review_audit` (route guard) and `reconciliation:view_contract_rates` (re-checked in the snapshot), because the result reveals tier prices. No new permission or role change. Session, user, role, permissions and grants are re-read with ordinary reads in one RepeatableRead snapshot (the FEAT-TRK-04 reader, given its own denial message); a session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
3. **D3 — Card selection.** The shop's cards for the shipment's carrier account in force on the shipment's calendar date in Vietnam (UTC+7): `effective_from <= date` and `effective_to` null or `>= date` (inclusive). None is `NO_RATE`; two or more is `RATE_AMBIGUOUS` (never the newest guessed).
4. **D4 — Components.** The card holds only base-freight rules, so A1 returns `BASE_FREIGHT` and lists the other canonical components (`SURCHARGE`, `REMOTE_AREA_SURCHARGE`, `COD_FEE`, `INSURANCE_FEE`, `RETURN_FEE`, `OTHER_FEE`, `VAT`) as `uncovered_components`; `expected_total` is the base freight only.
5. **D5 — Weight (BR-AUD-04).** The carrier's charged weight when reported; otherwise the larger of the declared weight and the volumetric weight `ceil(L × W × H cm × 1000 / divisor)` grams. Zero weights do not count. Dimensions that are not three positive integers up to 10,000 cm add `DIMENSIONS_INVALID` and are ignored, with or without a card. The volumetric weight is exact in BigInt (at most 10^15 g, a safe integer) and never capped: a weight above every tier is `NO_TIER`, never replaced by the lighter declared weight. With usable dimensions and no carrier weight, a weight needs the card's divisor: without a single card the weight is unknown (not `WEIGHT_MISSING`), and a divisor that is not a positive integer is `RATE_AMBIGUOUS` / `RATE_CARD_INVALID` (review round 1).
6. **D6 — Route.** `INTRA_PROVINCE` when the warehouse's province (`warehouses.city`) equals the order's `recipient_province`, else `INTER_PROVINCE`. Provinces in the FEAT-ADR-01 reference compare by code (aliases such as "TP. HCM"); others by the folded name without "Tỉnh"/"Thành phố". A missing side is `DATA_INCOMPLETE` / `ROUTE_UNRESOLVED`. `SPECIAL` tiers are never chosen in A1.
7. **D7 — Tier and price.** A tier covers weights above `weight_from_g` up to and including `weight_to_g`. The fee is `base_fee + step_fee × ceil((weight − weight_from_g) / step_weight_g)` when `step_fee > 0`. No covering tier is `NO_RATE`/`NO_TIER`; two are `TIER_OVERLAP`; a negative fee, an empty or reversed band or a step fee without a step weight is `TIER_INVALID` — any invalid tier of the route's table is checked before coverage, since an empty band covers no weight (review round 1); more than 200 tiers is `TOO_MANY_TIERS` (all `RATE_AMBIGUOUS`). `TIER_INVALID` and `TOO_MANY_TIERS` judge the route's table without a weight, so they are reported whenever the tiers were read (single card, known route), even when a missing weight or an unusable divisor already set the status (review round 2).
8. **D8 — Status and money.** The first failing input sets `status`; `reasons` lists every one found — a missing card does not hide a weight that no input could give (no carrier, declared or usable dimensions), and a missing weight or an unusable divisor does not hide an invalid tier table (review round 2). Only `CALCULATED` carries `components` and `expected_total`. Money is computed in BigInt and leaves it only inside 0…MAX_SAFE_INTEGER; anything else is a non-retryable 500, never a rounded number.
9. **D9 — Scope, errors and caching.** As FEAT-TRK-04: the merged order read rule on the shipment's branch and warehouse; foreign, missing, out-of-scope and malformed ids give the same 404 with one `EXPECTED_FEE_READ_DENIED` audit row naming only the requested id and the correlation id when it is a UUID (any other client value, which may be a phone number, is stored as null; review round 1); the `/orders` catch-all filter; `res.end` with `Cache-Control: private, no-store` (no ETag); a GET body gets 400 unread; an undecodable id is rewritten before routing. The tracking guards are generalized to serve both routes. Rate rows are read only through the shop's own card (`rate_card: { merchant_id }`).

## Author boundary and scope

In scope: `GET /api/v1/shipments/{id}/expected-fee`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: approved rate versions, surcharges, COD/insurance/return fees and VAT, comparison with carrier statements and findings, the audit run, any write, and the SCR-AUD-01 screen.

## Business rules and edge cases

- The tenant comes only from the session. Another shop's shipment is indistinguishable from a missing one.
- A shipment naming neither branch nor warehouse is visible only to tenant-wide readers; with no resolvable warehouse its route is `ROUTE_UNRESOLVED`.
- A weight exactly on a band edge belongs to the lower band (D7).

## API, event and data impact

New operation `getShipmentExpectedFee` with schemas `ShipmentExpectedFee` and `ShipmentExpectedFeeResponse`; generated types exported from `@shipde/contracts`. No table, migration or event. `readTrackingActor` gains an optional denial message; the tracking body guard becomes `registerBodyFreeGuard` (tracking keeps its message); the tracking path guard also matches `/expected-fee`.

## WHERE (key files)

- `apps/api/src/expected-fees/expected-fee.controller.ts:28` — route, guards and no-ETag response.
- `apps/api/src/expected-fees/expected-fee.service.ts:56` — snapshot, denial audit and 404.
- `apps/api/src/expected-fees/expected-fee.service.ts:80` — permissions, scope, route, card and tiers.
- `apps/api/src/expected-fees/expected-fee-calc.ts` — weight, route, tier and money rules.
- `apps/api/src/expected-fees/expected-fee-view.ts` — status, reasons and the response.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-01-01 | A1. The owner reads a shipment with a rate card. | 200 CALCULATED, `authoritative: false`, BASE_FREIGHT with its tier, uncovered components, card id/version/dates; band edges and started steps priced per D7; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-01-02 | A1. Carrier weight reported; only declared and dimensions. | Carrier weight counts; otherwise the larger of declared and volumetric, with its basis. | unit + integration |
| AC-AUD-01-03 | A1. Same and different warehouse and recipient provinces, aliases. | INTRA_PROVINCE for the same province in any spelling the reference knows; INTER_PROVINCE otherwise. | unit + integration |
| AC-AUD-01-04 | A1. No card, two cards, no route, no weight, no tier, overlapping or invalid tiers. | NO_RATE, RATE_AMBIGUOUS or DATA_INCOMPLETE with the reason; no amount. | unit + integration |
| AC-AUD-01-05 | A1. A warehouse-scoped accountant, another shop's owner, unknown and malformed ids. | Granted warehouse readable; other warehouse, other shop, unknown and malformed ids the same audited 404. | unit + integration |
| AC-AUD-01-06 | A1. No session, a role without either permission, a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |

## UI states

No UI in A1. SCR-AUD-01 shows the result in a later slice (loading, not authoritative, data incomplete, forbidden and error states).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Expected base freight (this branch) | Read-only calculation from the foundation rate card, contract, AC-01…06. About 575 hand-written production lines plus 269 OpenAPI and generated contract lines. |
| A2 — Approved versions and components | Calculate from approved FEAT-RATE versions (authoritative), surcharges, COD, insurance, return and VAT. |
| B — Screen | Expected fee panel in SCR-AUD-01 / shipment detail. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the module and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; tiers only through the shop's card.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Denials write one audit row holding only the requested id and a UUID correlation id (never a client free-text value).
- [x] Integer VND; BigInt money fails closed outside the safe range. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/expected-fees/expected-fee.unit.spec.ts src/expected-fees/expected-fee-edge.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-01-01 | `apps/api/src/expected-fees/expected-fee.unit.spec.ts` | RED with the tier lower bound made inclusive: 500 g matched two tiers. GREEN: pass. |
| AC-AUD-01-05 | same | RED with `rate_card: { merchant_id }` removed from the tier query: the tenant pin assertion failed. GREEN: pass. |
| AC-AUD-01-06 | same | RED with the `view_contract_rates` re-check disabled: a role with only run_review_audit got 200. GREEN: 403. |
| AC-AUD-01-06 | same | RED with `expected-fee` removed from the path guard: `%FF` was not rewritten. GREEN: rewritten to `invalid`. |
| AC-AUD-01-05 | `apps/api/src/expected-fees/expected-fee.unit.spec.ts` | Review round 1: RED at `dde391d0`: a denied read with correlation id `0912345678` stored it in `new_value`. GREEN: stored as null. |
| AC-AUD-01-04 | `apps/api/src/expected-fees/expected-fee-edge.unit.spec.ts` | Review round 1: RED at `dde391d0`: an empty band `[500, 500]` at 500 g gave `NO_RATE`/`NO_TIER`. GREEN: `RATE_AMBIGUOUS`/`TIER_INVALID` (also a reversed band). |
| AC-AUD-01-02 | same | Review round 1: RED at `dde391d0`: 3,000 cm sides, divisor 5,000, 500 g declared counted 500 g (`SHOP_DECLARED`). GREEN: `VOLUMETRIC` 5,400,000,000 g, `NO_TIER` on a `(0, 500]` table. |
| AC-AUD-01-04 | same | Review round 1: RED at `dde391d0`: divisor 0 with usable dimensions gave `CALCULATED` with `DIMENSIONS_INVALID`. GREEN: `RATE_AMBIGUOUS`/`RATE_CARD_INVALID`; without dimensions the divisor is not needed. |
| AC-AUD-01-04 | same | Review round 1: RED at `dde391d0`: no card and no weight gave only `NO_RATE_CARD`. GREEN: `NO_RATE` with `NO_RATE_CARD` and `WEIGHT_MISSING` (also with overlapping cards and invalid dimensions); valid dimensions without a card stay inconclusive. |
| AC-AUD-01-04 | `apps/api/src/expected-fees/expected-fee-edge.unit.spec.ts` | Review round 2: RED at `b58133d3`: one card, known route, no weight and an empty band `[500, 500]` gave `DATA_INCOMPLETE` with only `WEIGHT_MISSING`. GREEN: `DATA_INCOMPLETE` with `WEIGHT_MISSING` and `TIER_INVALID`, no amount; also `TOO_MANY_TIERS` without a weight and `TIER_INVALID` after `RATE_CARD_INVALID`. |
| AC-AUD-01-01…06 | both unit specs, plus `src/tracking/tracking.unit.spec.ts` (guards shared) | GREEN: 15 of 15 and 12 of 12 pass. |
| AC-AUD-01-01…06 | `apps/api/src/expected-fees/expected-fee.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/940-expected-fee.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-01 --file docs/product-spec/work-items/FEAT-AUD-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/expected-fees/expected-fee.unit.spec.ts src/expected-fees/expected-fee-edge.unit.spec.ts src/expected-fees/expected-fee.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 at `dde391d0`: CHANGES_REQUIRED (four P1): client correlation id stored in the denial audit row; an empty tier band read as `NO_TIER`; a volumetric weight above 2^31 g replaced by the declared weight; a missing card hid `WEIGHT_MISSING`. Fixed as recorded in D5, D7, D8 and D9 with the RED/GREEN rows above; the same class was fixed for an unusable card divisor (`RATE_CARD_INVALID`) and for `DIMENSIONS_INVALID` hidden without a card.
- Review round 2 at `b58133d3`: CHANGES_REQUIRED (one P1): a missing weight hid an invalid tier table (`status === null` gated tier validation). Fixed as recorded in D7 and D8 with the RED/GREEN row above: the table check (`tierTableFault`) runs regardless of weight; the same class was fixed for `TOO_MANY_TIERS` and for an unusable card divisor hiding `TIER_INVALID`.
- Review round 3 (agy14 on `5da2af4f`): CHANGES_REQUIRED, one P1: with 201 tiers including an empty band and no weight, only `TOO_MANY_TIERS` was reported because `tierTableFault` returned the first fault. Fix: `tierTableFaults` lists every table fault (count and every loaded tier checked), the view reports each (D8). RED at `5da2af4f`: reasons lacked `TIER_INVALID`; GREEN: `expected-fee-edge.unit.spec.ts` 5/5, with `expected-fee.unit.spec.ts` 15/15.
- Review round 4: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Results are never authoritative until approved rate versions exist (D1). Only base freight is calculated (D4). Provinces outside the FEAT-ADR-01 seed reference compare by folded name, so an unusual spelling of the same province reads as inter-province (D6). The HTTP + PostgreSQL suite was not executed locally.
