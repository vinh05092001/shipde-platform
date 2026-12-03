# FEAT-RATE-05 — Simulate and explain a fee on a structured rate version

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-05` |
| Feature ID | `FEAT-RATE-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 85, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-RATE-02` A1 (branch `feat/feat-rate-02-a1`, PR #794, base `fcd1b38d5`): it reads RATE-02's `rate_contract_versions`/`rate_rules`, reuses its read service, filter and path guard, and implements its golden examples. Merge after #794. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The calculation becomes the expected-freight basis of FEAT-AUD-01: a wrong rounding, bracket or VAT step would call a correct carrier charge wrong; a leak would expose another shop's negotiated contract. |
| Allowed paths | `apps/api/src/rate-versions/rate-calculation.ts`, `rate-simulation-input.ts`, `rate-simulation.{unit,supertest}.spec.ts`, the simulation route in `rate-versions.controller.ts`, the path-guard pattern in `rate-version-body-parser.ts`, `apps/api/test-manifest/1470-rate-simulation.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-rate-05-a1` |
| Pull Request | pending, proposed title `[FEAT-RATE-05] Plan + Slice A1: simulate one worked example on a rate version with every calculation step` |

## Business outcome

A rate author or reviewer types a test parcel (zone, weight, box size) against a rate version and sees how Ship Dễ prices it: volumetric weight, chargeable weight, rounded weight, the bracket used, extra steps, fee, VAT and total, next to the exact version terms used. The same version and example always give the same answer, so the golden examples of FEAT-RATE-02 can be checked before approval (UC-RATE-01: normalize → simulate → submit) and FEAT-AUD-01 can reuse the same pure calculation. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-RATE-01](../docs/02-business/USE-CASES.md) · [SCR-RATE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RATE-05: test examples and reproducible calculation. |
| [UC-RATE-01](../docs/02-business/USE-CASES.md) | Main flow: normalize rules → simulate → submit → approve. |
| [BR-RATE-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Only approved effective rules decide a finding; missing coverage is data-incomplete. |
| [FEAT-RATE-02 golden examples](FEAT-RATE-02.md) | GOLD-1 and GX-01…GX-08 are the interpretation contract this item implements. |
| [SCR-RATE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Simulator tab (Slice B1). |
| [Vertical slice plan, Slice 7](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Exit: approved rate calculation reproduces golden examples. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/rates` resource group, session-derived tenant, canonical errors. |

## Preconditions and dependencies

FEAT-RATE-02 A1 (unmerged, PR #794) provides the tables, `RateVersionsService.get` (tenant, carrier-account grant, one 404), the catch-all filter and the `%FF` path guard; this branch is stacked on its head `fcd1b38d5` and must merge after it. FEAT-RATE-03 (approval) and FEAT-RATE-04 (effective selection) are not needed: the simulator prices the version the caller names.

## Ambiguity and clarification markers

No open `[NEEDS CLARIFICATION]` marker. Decisions taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Read-only simulation of any visible version.** `GET /api/v1/rates/versions/{id}/simulation` prices one example on one version, DRAFT included (UC-RATE-01 simulates before submit). It writes nothing (no row, no audit) and never decides a finding: the answer carries the version with its status, and only FEAT-AUD-01 on an approved effective version may call a charge wrong (BR-RATE-01). A GET with a query keeps the worked example in the URL, so the request itself is the reproducible record.
2. **D2 — The FEAT-RATE-02 golden interpretation, exactly.** `calculateRate` is pure and uses BigInt only: volumetric g = ⌈L×W×H×1000/divisor⌉ (null without a divisor or box size), chargeable = max(actual, volumetric), rounded = max(step, ⌈chargeable/step⌉×step), fee = first bracket with rounded ≤ `up_to_g`, else last fee + ⌈(rounded − last `up_to_g`)/`step_g`⌉ × step fee. VAT on top: VAT = round(fee×bps/10,000); VAT included: pre-tax = round(fee×10,000/(10,000+bps)), VAT = fee − pre-tax. `HALF_UP` rounds halves up, `UP` ceils, `DOWN` floors (all amounts are non-negative).
3. **D3 — Data-incomplete, never a guessed fee.** A zone without rules is `ZONE_NOT_PRICED`; a weight above the last bracket without an extra step is `ABOVE_LAST_BRACKET` (GX-04); a total above 2^53−1 is `AMOUNT_OUT_OF_RANGE`. Each answers 200 with `outcome: DATA_INCOMPLETE`, the weights and the bracket considered, and every amount null.
4. **D4 — Bounds.** Actual weight 0–1,000,000 g; each side 1–1,000 cm, all three or none. Every intermediate weight then stays below 10^12 g; money is computed in BigInt and checked against 2^53−1 before it becomes a JSON number.
5. **D5 — Strict query.** The query is read from the raw request target (also absolute-form), not Express's `req.query`, which turns repeated keys into arrays and `a[b]` into objects. Keys are the closed set `zone`, `actual_weight_g`, `length_cm`, `width_cm`, `height_cm`; the query is split by hand (on `&`, each pair on its first `=`), not with `URLSearchParams`, which strips a leading `?` from the first key, reads `+` as a space and percent-decodes numbers; keys are strictly percent-decoded (a malformed escape is an unknown key), numeric values must be literal ASCII digits (no `%33`, no `+`) and `zone` is strictly percent-decoded; an unknown key (including `?zone` from `??zone=`) is 400 on `query` (`UNKNOWN_FIELD`, never echoed), a repeated key 400 `DUPLICATE_KEY` on that key, a value that is not a plain decimal integer (`3e2`, `300.0`, `+300`, `0300`, blank) or out of bounds 400 `INVALID_VALUE`, a partial box 400 `DIMENSIONS_INCOMPLETE` on the first missing side. Values are never echoed.
6. **D6 — Same access and same 404 as the version read.** Permission `reconciliation:view_contract_rates`; the version is read through `RateVersionsService.get` (plain reads in one RepeatableRead transaction, session revalidated, carrier-account grant applied) before the query is validated, so a foreign, out-of-grant, unknown, malformed or `%FF` id is the same 404 and another shop learns nothing from a bad query. The `%FF` path guard now also covers the `/simulation` suffix.
7. **D7 — Transport.** Answers use the FEAT-RATE-02 filter and `res.end` with `Cache-Control: private, no-store` (no ETag, no 304). A body sent with the GET is drained by the existing route-scoped reader (413 above 32 KiB).

## Golden examples (implemented)

| ID | Input on GOLD-1 | Result | Test |
|---|---|---|---|
| GX-01 | INTRA_PROVINCE, 300 g, 10×10×10 | volumetric 200, rounded 500, fee 15,000, VAT 1,200, total 16,200 | unit |
| GX-02 | INTRA_PROVINCE, 900 g, 30×20×10 | volumetric 1,200, rounded 1,500, fee 22,000, VAT 1,760, total 23,760 | unit |
| GX-03 | INTRA_PROVINCE, 3,200 g | rounded 3,500, 22,000 + 3 × 2,500 = 29,500, VAT 2,360, total 31,860 | unit + HTTP |
| GX-04 | INTER_REGION, 1,400 g | DATA_INCOMPLETE `ABOVE_LAST_BRACKET` | unit + HTTP |
| GX-05 | INTRA_PROVINCE, 500 g | 15,000, VAT 1,200 | unit |
| GX-06 | INTRA_PROVINCE, 0 g | rounded 500, 15,000 | unit |
| GX-07 | fee 15,569, 800 bps on top | VAT HALF_UP 1,246, UP 1,246, DOWN 1,245 | unit |
| GX-08 | fee 16,200, 800 bps included | pre-tax 15,000, VAT 1,200, total 16,200 | unit |

## Author boundary

Claude authors API and contract within the allowed paths. No consequential product decision needs human approval beyond D1–D7.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Single worked example (this branch) | Pure calculator, simulation route, contract, AC-01…06. |
| A2 — Saved test examples | Store named examples with expected results per version and re-run them on approval (FEAT-RATE-03 gate). |
| B1 — Simulator tab | SCR-RATE-01 simulator tab over this route. |

## In scope

`GET /api/v1/rates/versions/{id}/simulation`, `calculateRate` for reuse by FEAT-AUD-01, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

## Out of scope

Saved examples, add-on components (COD, insurance, return, remote area: FEAT-RATE-02 A2), zone resolution from addresses, effective-version selection, findings, the simulator screen.

## Business rules and edge cases

- Tenant and carrier-account grant from the session only; the query cannot name a shop.
- Upper bracket bounds are inclusive; 0 g still pays one rounding step (GX-06).
- Without a divisor or a box size the actual weight decides.
- No amount is shown when the data cannot price the parcel.

## Constitution check

- [x] **Tenant scope**: the version is read through the RATE-02 service, filtered by session `merchant_id` and the carrier-account grant.
- [x] **RBAC & permissions**: guards plus the in-transaction recheck of the read; cross-tenant and cross-grant negative tests.
- [x] **Audit & sensitive data**: nothing written; errors never echo values or client key names.
- [x] **VND integer arithmetic**: BigInt only, safe-integer check before output.
- [x] **Carrier reconciliation**: not applicable, no carrier call.
- [x] **Tests at the lowest useful level, test-first where executable**: see the matrix.

## UI states

No UI in A1 (SCR-RATE-01 simulator tab is Slice B1).

## API, event and data impact

New read operation `simulateRateVersion` and schemas `RateSimulation*`, `RateCalculation`. No table, migration, outbox event or job; no change to an existing operation's behaviour.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-05-01 | GX-01, GX-02, GX-03, GX-05, GX-06 on GOLD-1; a viewer simulates GX-03 twice. | Exact weights, bracket, extra steps and amounts; over HTTP 200 with the version as read, the parsed example and the same answer twice; nothing written; `private, no-store`, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RATE-05-02 | GX-04 and a zone without rules. | 200 `DATA_INCOMPLETE` with the reason and every amount null. | unit + integration |
| AC-RATE-05-03 | GX-07 and GX-08. | VAT 1,246 / 1,246 / 1,245; pre-tax 15,000, VAT 1,200, total 16,200. | unit |
| AC-RATE-05-04 | No divisor; a 10 m cube at divisor 1,000 with 1 g steps of 1,000,000,000 VND. | Actual weight decides; the total above 2^53−1 is `AMOUNT_OUT_OF_RANGE` with no amount. | unit |
| AC-RATE-05-05 | Missing zone or weight, bad zone, decimal/exponent/signed/leading-zero/blank/out-of-range values, unknown or repeated key, partial box. | 400 VALIDATION_ERROR naming the field (`query` for unknown keys) without echoing values or key names. | unit + integration |
| AC-RATE-05-06 | No session; no view grant; another shop; account-B-only grant on an account-A version; unknown, malformed and `%FF` ids; another shop with a bad query. | 401, 403, then the same 404 everywhere (before any query check). | unit (path guard) + integration, HTTP + PostgreSQL |

## Task breakdown

- [x] `T01` Record D1–D7 and the matrix.
- [x] `T02` Write unit rows and observe RED per key behaviour.
- [x] `T03` Implement calculator, query reader, route and contract; unit rows GREEN.
- [x] `T04` [P] Write the HTTP + PostgreSQL suite (AC-01, 02, 05, 06).
- [ ] `T05` Run the HTTP + PostgreSQL suite in the isolated gate.

## Author checklist

- [ ] Run pnpm ai:check (isolated gate) and paste its summary in the PR.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RATE-05 --file docs/product-spec/work-items/FEAT-RATE-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-simulation.unit.spec.ts src/rate-versions/rate-simulation.supertest.spec.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/rate-versions/rate-calculation.ts:47` — `calculateRate`, the golden interpretation in BigInt.
- `apps/api/src/rate-versions/rate-simulation-input.ts:45` — strict query reader.
- `apps/api/src/rate-versions/rate-versions.controller.ts:79` — simulation route: read (authorize, 404) before the query.
- `apps/api/src/rate-versions/rate-version-body-parser.ts:17` — `%FF` guard covering `/simulation`.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-simulation.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RATE-05-01 | `rate-simulation.unit.spec.ts` golden table | RED with the volumetric weight ignored (chargeable = actual): GX-01/GX-02 fail. GREEN: pass. |
| AC-RATE-05-02 | `rate-simulation.unit.spec.ts` data-incomplete test | RED with a weight above the last bracket priced at the last fee: GX-04 fails. GREEN: pass. |
| AC-RATE-05-03 | `rate-simulation.unit.spec.ts` VAT test | RED with `HALF_UP` computed as `DOWN`: GX-07 fails. GREEN: pass. |
| AC-RATE-05-04 | `rate-simulation.unit.spec.ts` bounds test | RED with the 2^53−1 check disabled: the 10 m cube returns an amount. GREEN: pass. |
| AC-RATE-05-05 | `rate-simulation.unit.spec.ts` query table | RED with the repeated-key check removed: `zone` twice accepted. GREEN: pass. |
| AC-RATE-05-05 (round 1 fix) | `rate-simulation.unit.spec.ts` raw-key rows | RED on `e4cdfe0f` (URLSearchParams): `??zone=INTRA_PROVINCE&actual_weight_g=300` accepted (origin- and absolute-form). GREEN with the hand-split query: `?zone`, `%3Fzone`, `zone+`, `%FF` keys are 400 `UNKNOWN_FIELD` on `query`; `%33%30%30`, `300+`, `+300` are 400 `INVALID_VALUE`. |
| AC-RATE-05-06 | `rate-simulation.unit.spec.ts` path guard | RED with the path guard pattern restored to RATE-02 (no `/simulation`): `%FF/simulation` not rewritten. GREEN: pass. |
| AC-RATE-05-01, 02, 05, 06 | `rate-simulation.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); runs in the isolated gate via `apps/api/test-manifest/1470-rate-simulation.txt`. |

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `e4cdfe0f` | CHANGES_REQUIRED (Codex) | P1 `??zone=` accepted as `zone` via URLSearchParams → hand-split raw query with strict key decoding; P2 `%33%30%30`/`+` decoding → numeric values must be literal ASCII digits. |
| 2 | pending | pending | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Add-on components are not priced until FEAT-RATE-02 A2; owner: RATE-02 A2 then this item; risk LOW because the simulator states only base freight.
- Saved test examples are Slice A2; owner: this item.
- The HTTP + PostgreSQL suite was not executed locally; the isolated gate runs it.
