# FEAT-AUD-03 — Finance sees which fee components a carrier charged differently from what was expected

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-03` |
| Feature ID | `FEAT-AUD-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 100, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Slice A1 merged (#852) on `FEAT-AUD-01` A1: it reuses that slice's snapshot, permissions, order read rule and expected base freight. Uses the merged staged carrier statement imports and lines of `FEAT-IMP-04` and the carrier account scope of `FEAT-CAR-01`. Slice A2 adds the merged approved rate versions of `FEAT-RATE-02/03/04` (#861). It does not depend on the unmerged `FEAT-AUD-01` A2. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked result exposes another shop's, warehouse's or carrier account's parcels, statement charges and contract prices; a wrong outcome could make Finance dispute a correct charge. Read-only: no write except the denial audit row, no carrier call. |
| Allowed paths | Slice B: `apps/web/src/features/fee-discrepancies/**`, `apps/web/src/app/shipments/[id]/fee-discrepancies/**`, `apps/web/src/tests/fee-discrepancies.test.ts`, `apps/web/e2e/fee-discrepancies.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/expected-fees/**`, `apps/api/test-manifest/1135-fee-discrepancy-vat.txt`, `apps/api/src/tracking/tracking-path-guard.ts`, `apps/api/test-manifest/1130-fee-discrepancy.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-aud-03-b-fee-discrepancy-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `8ab0f1728`. A2: `.worktrees/aud03a2`. A1: `.worktrees/aud03`. |
| Pull Request | A1 #852 (merged), A2 merged. Slice B pending, proposed title `[FEAT-AUD-03] Slice B: shipment fee discrepancy comparison UI (/shipments/[id]/fee-discrepancies)`. |

## Business outcome

Finance opens one shipment and sees, for every staged carrier statement line of its waybill, the freight, surcharge, COD fee, insurance, return fee and VAT the carrier charged next to what Ship Dễ expects: which components match, which are over or under and by how much, and which cannot be checked yet and why. Overcharges and undercharges are totalled separately, so two errors never hide each other. Every result is suspected only. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-05 step 7](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-03: freight, insurance, return, VAT and surcharges. MAT-01: carrier account + normalized waybill. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-01 compare each fee component, matching totals do not hide offsetting errors; BR-AUD-02 missing data affects only checks needing it; BR-AUD-04 rate check uses carrier weight; BR-RATE-01/02 unapproved rules give suspected results only. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Finding.type` FEE/SURCHARGE; `Finding.suspected_amount_vnd` as a separate evidence level. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit and View contract rates. |

## Preconditions and dependencies

`carrier_statement_import_lines` (FEAT-IMP-04) hold each line's upper-case waybill, carrier weight and six fee columns in integer VND; a STAGED import has no ERROR line. FEAT-AUD-01 A1 computes the expected base freight from the foundation rate card. No rule exists yet for surcharges, COD fee, insurance or VAT. This slice adds no table and no migration.

Slice A2: `rate_contract_versions` (FEAT-RATE-02) carry, per carrier account and service, the VAT terms `vat_rate_bps`, `prices_include_vat` and `vat_rounding`; only `APPROVED` versions are effective (FEAT-RATE-03/04). They carry no surcharge, COD fee, insurance or return terms. A shipment records no service code. A2 adds no table and no migration.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Permission and scope.** Exactly the FEAT-AUD-01 read: `reconciliation:run_review_audit` on the route, `reconciliation:view_contract_rates` re-checked (expected freight reveals tier prices), session, role, permissions and grants re-read with ordinary reads in one RepeatableRead snapshot, the merged order read rule on the shipment. In addition the shipment's carrier account must be inside the actor's carrier account grants (`accountScope`, the FEAT-IMP-04 rule), because statement lines belong to the account. Foreign, missing, malformed and out-of-scope ids, including an account outside the grants, give the same 404 with one `FEE_DISCREPANCY_READ_DENIED` audit row (requested id and a UUID correlation id only). `ExpectedFeeService` gains `readShipment(build)` so both reads share one snapshot and one denial path; FEAT-AUD-01 behaviour is unchanged.
2. **D2 — Expected freight.** Per line, the FEAT-AUD-01 result computed with the weight the carrier charged on that line (BR-AUD-04); a line without a positive weight uses the shipment's own inputs. Card, route and tiers come from the shipment as in FEAT-AUD-01.
3. **D3 — Lines and components.** Lines of the shop's STAGED imports on the shipment's carrier account whose waybill equals the shipment's tracking code (exact; both upper-case), never ERROR lines, ordered by import revision then row number. Each line is compared on its own (a repeated line is FEAT-AUD-05). Components map one-to-one to the statement columns: FREIGHT (`fee_base_vnd`), SURCHARGE, COD_FEE, INSURANCE, RETURN, VAT. COD_FEE is listed so that every charged column is accounted for (BR-AUD-01).
4. **D4 — Expectations.** FREIGHT expects the D2 amount when FEAT-AUD-01 is CALCULATED, else `UNVERIFIABLE`/`EXPECTED_FEE_UNAVAILABLE` with the FEAT-AUD-01 status and reasons on the line. RETURN expects 0 for a DELIVERED shipment (a delivered parcel was not sent back). Every other component, and RETURN in any other status, has no rule yet: `UNVERIFIABLE`/`NO_RULE`. A null charge is `UNVERIFIABLE`/`NOT_REPORTED`.
5. **D5 — Outcomes and money.** `difference_vnd` is charged minus expected: 0 `MATCHED`, positive `OVERCHARGED`, negative `UNDERCHARGED`. `suspected_overcharge_vnd` and `suspected_undercharge_vnd` sum positive and negative differences separately, never netted. Integer VND in BigInt; money leaves BigInt only inside the safe range (signed for differences), otherwise a non-retryable 500. `authoritative` is always false (BR-RATE-01).
6. **D6 — Bounds.** At most 50 historical lines are returned (`lines_truncated`). Counts and sums cover at most 50 effective lines, selected independently of the historical page.
7. **D7 — HTTP.** As FEAT-AUD-01: `res.end` with `Cache-Control: private, no-store` (no ETag), a GET body gets the canonical 400 unread (the expected-fee body guard now matches both routes), an undecodable id is rewritten before routing (tracking path guard), errors through the `/orders` filter.

### Slice A2 decisions (2026-12-04)

8. **D8 — VAT terms from approved rate versions.** In the same snapshot, after the D1 account check, Ship Dễ reads the shop's `APPROVED` rate versions on the shipment's carrier account that cover the shipment's rate date (the FEAT-AUD-01 Vietnam calendar date; both ends inclusive, an open end covers every later date, as FEAT-RATE-04). A shipment records no service code, so every covering service counts. The read groups by the three VAT terms and takes at most 2 groups. One group: `vat_rule.status = APPLIED` with its terms. None: `NO_APPROVED_RATE`. Two or more (services disagree): `RATE_VERSION_AMBIGUOUS`. Ship Dễ never picks one. Same permissions as A1: `reconciliation:view_contract_rates` is the rate versions' own view permission.
9. **D9 — Expected VAT of a line.** The VAT base is the sum of the five charged non-VAT columns of that line (freight, surcharge, COD fee, insurance, return), as charged. The check tests the carrier's VAT arithmetic on its own charges, so a freight error is counted once (on FREIGHT) and never again through VAT (BR-AUD-01). Prices exclusive of VAT: expected = base × bps / 10000. Prices inclusive of VAT: expected = base − base × 10000 / (10000 + bps). Both are rounded as `vat_rounding` says, with the FEAT-RATE-05 `divide` (exact BigInt). A null non-VAT column makes the VAT check `UNVERIFIABLE`/`VAT_BASE_INCOMPLETE` (BR-AUD-02: only VAT is affected); a null VAT column stays `NOT_REPORTED`.
10. **D10 — VAT reasons.** VAT without an `APPLIED` rule is `UNVERIFIABLE` with the `vat_rule.status` as its reason (`NO_APPROVED_RATE`, `RATE_VERSION_AMBIGUOUS`), never `NO_RULE`. SURCHARGE, COD_FEE and INSURANCE stay `NO_RULE`: approved versions have no terms for them. `authoritative` stays false: freight still comes from the unapproved foundation card, and the result is not yet a stored finding.
11. **D11 — Evidence.** The report gains `vat_rule {status, vat_rate_bps, prices_include_vat, vat_rounding}` (terms null unless `APPLIED`). Money rules are unchanged (D5).

## Author boundary and scope

In scope: `GET /api/v1/shipments/{id}/fee-discrepancies`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

A2 in scope: the VAT rule of D8–D11 on the same route, its contract fields, unit tests and HTTP + PostgreSQL tests.

Out of scope: stored findings in the audit run (Slice A3), rules for surcharges, COD fee and insurance (approved rate versions have no terms for them yet), weight findings (FEAT-AUD-04), duplicate deductions (FEAT-AUD-05), a per-statement view, paging and the SCR-AUD-01 screen.

## Business rules and edge cases

- The tenant comes only from the session. Another shop's shipment is indistinguishable from a missing one.
- A BLOCKED import and an ERROR line never reach the comparison.
- A shipment with no statement line returns an empty `lines` list with zero counts.

## API, event and data impact

New operation `getShipmentFeeDiscrepancies` with schemas `FeeDiscrepancyReport`, `FeeDiscrepancyLine` and `FeeDiscrepancyResponse`; generated types exported from `@shipde/contracts`. No table, migration or event.

## WHERE (key files)

- `apps/api/src/expected-fees/expected-fee.controller.ts:47` — route, guards and no-ETag response.
- `apps/api/src/expected-fees/expected-fee.service.ts:80` — shared snapshot, `readShipment` and the audited 404 (D1).
- `apps/api/src/expected-fees/fee-discrepancy.service.ts:37` — account grant and statement lines (D1, D3).
- `apps/api/src/expected-fees/fee-discrepancy-rules.ts:66` — expectations, outcomes and money (D2, D4–D6, D10).
- `apps/api/src/expected-fees/fee-vat-rule.ts:32` — A2 VAT terms and expected VAT (D8, D9).
- `apps/api/src/expected-fees/fee-discrepancy.service.ts:88` — A2 approved-version query (D8).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-03-01 | A1. Lines with matching, higher and lower freight (line weight), a return fee on a delivered parcel. | Per-component outcomes and signed differences; over and under totalled separately; components without a rule UNVERIFIABLE/NO_RULE. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-03-02 | A1. No rate card, a null charge, more than 50 lines, money out of range. | EXPECTED_FEE_UNAVAILABLE with the FEAT-AUD-01 reasons, NOT_REPORTED, 50 lines with `lines_truncated`, non-retryable 500. | unit |
| AC-AUD-03-03 | A1. Line query. | Shop, carrier account, STAGED import, non-ERROR line and exact waybill; at most 51 rows read; a BLOCKED import ignored. | unit + integration |
| AC-AUD-03-04 | A1. Account outside the grants, another shop, unknown, malformed id, missing rates permission. | Same audited 404 (`FEE_DISCREPANCY_READ_DENIED`, no client correlation value); 403 without view_contract_rates. | unit + integration |
| AC-AUD-03-05 | A1. Undecodable id, a body on the GET, no session, no permission. | Rewritten id, 400 VALIDATION_ERROR unread, 401, 403; no-store. | unit + integration |
| AC-AUD-03-06 | A2. One approved version covering the date, prices exclusive and inclusive of VAT, each rounding mode; a VAT charge equal to, above and below the expectation. | `vat_rule` APPLIED with its terms; VAT expected from the line's charged base; MATCHED, OVERCHARGED or UNDERCHARGED with signed difference counted in the separate totals. | unit + integration |
| AC-AUD-03-07 | A2. No approved version (draft or in-review only, or none covering the date), two services with different VAT terms, a null non-VAT column. | NO_APPROVED_RATE or RATE_VERSION_AMBIGUOUS on `vat_rule` and as the VAT reason; VAT_BASE_INCOMPLETE for VAT only, other components still compared. | unit + integration |
| AC-AUD-03-08 | A2. Version query. | Shop, shipment's carrier account, APPROVED, effective_from ≤ rate date, effective_to null or ≥ rate date; grouped by the three VAT terms, at most 2 groups; read only after the account grant passes. | unit |
| AC-AUD-03-09 | B. Finance opens `/shipments/[id]/fee-discrepancies` with overcharged freight, matched return, undercharged VAT under an APPLIED 8% approved VAT rule, and NO_RULE components, plus 403/401 responses. | Renders BR-RATE-01 suspected notice, separate suspected overcharge and undercharge totals (never netted), APPLIED VAT terms, 6-component table with integer VND formatting, 0 AxeBuilder violations, safe 403 panel without raw server text, and clean 401 session end. | `apps/web/src/tests/fee-discrepancies.test.ts` + `apps/web/e2e/fee-discrepancies.interactions.spec.ts` |

## UI states

Slice B adds `/shipments/[id]/fee-discrepancies` inside `SessionScreen` with loading, ready (separate suspected over/under cards, VAT rule status, truncation notice, 6-component per-line table), empty-lines, forbidden (`403`), not-found/error (`404`/`400`/`503`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Per-shipment component comparison (merged #852) | Read-only comparison, contract, AC-01…05. |
| A2 — VAT rule from approved rate versions (merged) | D8–D11, AC-06…08: VAT checked against the approved version's VAT terms on the same route. |
| A3 — Stored findings | Over- and undercharged components stored as findings in the FEAT-AUD-08 audit run. |
| B — Screen (this branch) | Per-shipment fee discrepancy comparison UI at `/shipments/[id]/fee-discrepancies` (SCR-AUD-01); AC-AUD-03-09. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the route and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D8–D11 and AC-06…08.
- [x] T06 — A2: implement the VAT rule and contract; unit rows GREEN; causal RED recorded.
- [ ] T07 — A2: run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; lines also by the import's shop and carrier account.
- [x] Session, RBAC, permission and carrier account guards; cross-tenant negative test.
- [x] Denials write one audit row holding only the requested id; `new_value.correlation_id` is always null on this route (no client correlation value, AC-AUD-03-04).
- [x] Integer VND; BigInt money fails closed outside the safe range. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/expected-fees/fee-discrepancy.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-03-01 | `apps/api/src/expected-fees/fee-discrepancy.unit.spec.ts` | RED with undercharges added to the overcharge sum: totals netted, test failed. GREEN: pass. |
| AC-AUD-03-01 | same | RED with the line weight ignored: freight compared at the shipment weight, test failed. GREEN: pass. |
| AC-AUD-03-01 | same | RED with the DELIVERED return rule removed: return fee became NO_RULE, test failed. GREEN: pass. |
| AC-AUD-03-04 | same | RED with the carrier account check disabled: an actor without the account grant got 200. GREEN: audited 404. |
| AC-AUD-03-04 | same (through `ExpectedFeeController.readDiscrepancies`) | Round 1 fix. RED with the route forwarding the client `X-Correlation-ID` UUID `123e4567-…` to the shared denial handler: the audit row held it in `new_value.correlation_id`, test failed. GREEN: `{ correlation_id: null }` and the UUID nowhere in the row. |
| AC-AUD-03-01…05 | same, plus `expected-fee.unit.spec.ts`, `expected-fee-edge.unit.spec.ts`, `src/tracking/tracking.unit.spec.ts` | GREEN: 29 of 29 pass. |
| AC-AUD-03-06 | `apps/api/src/expected-fees/fee-vat-rule.unit.spec.ts` | A2. RED with the COD fee left out of the VAT base: expected 2,400 instead of 2,800, test failed. GREEN: pass. |
| AC-AUD-03-08 | `apps/api/src/expected-fees/fee-discrepancy.unit.spec.ts` | A2. RED with the APPROVED filter removed from the version query: query assertion failed. GREEN: pass. |
| AC-AUD-03-06…08 | `fee-vat-rule.unit.spec.ts`, `fee-discrepancy.unit.spec.ts` (bun test) | A2 GREEN: 9 of 9 pass; also `expected-fee*`, `audit-runs` and `rate-effective` unit specs, 40 of 40. Listed in `apps/api/test-manifest/1135-fee-discrepancy-vat.txt`. |
| AC-AUD-03-06/07 | `apps/api/src/expected-fees/fee-discrepancy.supertest.spec.ts` | A2. Draft ignored, one approved version applied (UNDERCHARGED −1,520), a second disagreeing service ambiguous. Written, not run locally (no database by rule). |
| AC-AUD-03-01…05 | `apps/api/src/expected-fees/fee-discrepancy.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1130-fee-discrepancy.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-03 --file docs/product-spec/work-items/FEAT-AUD-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/expected-fees/fee-discrepancy.unit.spec.ts src/expected-fees/fee-discrepancy.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Codex, `ccb20f34`..`85f6276b`): CHANGES_REQUIRED. P1: the `FEE_DISCREPANCY_READ_DENIED` audit kept a client UUID `X-Correlation-ID` in `new_value.correlation_id`, against AC-AUD-03-04. Fix: `readShipment` takes a nullable correlation id and `FeeDiscrepancyService.read` no longer receives one, so this route's only audit write stores `correlation_id: null`; FEAT-AUD-01 keeps its behaviour. Unit test through the controller (causal RED recorded) and the supertest now asserts the stored `new_value`.
- Review round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Results are never authoritative (D5, D10). A2: VAT is judged only when every approved version covering the shipment's account and date agrees on its VAT terms, because a shipment records no service code (D8). Only freight, and the return fee of a delivered parcel, have an expectation; the other components are reported but not judged (D4). Counts cover at most 50 effective lines (D6). The branch is stacked on FEAT-AUD-01 and must merge after it. The HTTP + PostgreSQL suite was not executed locally.

### Money audit follow-up (2026-12-10)
- The discrepancy KPI uses only the newest STAGED version per shop, carrier account and batch reference, even if a newer version removes the waybill. Older rows remain visible as evidence; BLOCKED imports never supersede.
- FEAT-BIL-01/02 companion fix: billable events use one post-lock PostgreSQL wall-clock instant; the existing usage ledger uses it for the Vietnam month and effective unit price. Historical events are not rewritten.
