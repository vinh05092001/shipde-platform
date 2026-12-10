# FEAT-RATE-05 — Simulate and explain a fee on a structured rate version

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-05` |
| Feature ID | `FEAT-RATE-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 85, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-RATE-02` A1 (branch `feat/feat-rate-02-a1`, PR #794, base `fcd1b38d5`): it reads RATE-02's `rate_contract_versions`/`rate_rules`, reuses its read service, filter and path guard, and implements its golden examples. Merge after #794. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04; Slice B1, 2026-12-04; Slice B2, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The calculation becomes the expected-freight basis of FEAT-AUD-01: a wrong rounding, bracket or VAT step would call a correct carrier charge wrong; a leak would expose another shop's negotiated contract. |
| Allowed paths | A1: `apps/api/src/rate-versions/rate-calculation.ts`, `rate-simulation-input.ts`, `rate-simulation.{unit,supertest}.spec.ts`, the simulation route in `rate-versions.controller.ts`, the path-guard pattern in `rate-version-body-parser.ts`, `apps/api/test-manifest/1470-rate-simulation.txt`. A2: `apps/api/src/rate-versions/rate-test-example*.ts` (input, check, service, unit and supertest specs), the example routes in `rate-versions.controller.ts`, the example target in `rate-version-body-parser.ts`, the approve gate in `rate-version-review.service.ts` (and its unit harness), `rate-versions.module.ts`, `prisma/schema.prisma`, one new migration `prisma/migrations/*_feat_rate_05_test_examples`, `apps/api/test-manifest/1475-rate-test-examples.txt`. B1: `apps/web/src/features/rate-simulation/**`, `apps/web/src/app/reconciliation/rates/simulator/page.tsx`, one tab entry in `apps/web/src/components/rates/RatesTabs.tsx`, `apps/web/src/tests/rates-tabs.test.ts`, `apps/web/src/tests/rate-simulation-*.ts`, `apps/web/e2e/rate-simulation.interactions.spec.ts` and a page-path parameter in `apps/web/e2e/rate-versions-harness.ts` (default unchanged). All: `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. B3 navigation follow-up adds apps/web/src/features/cod-ledger/SessionScreen.tsx, apps/web/src/app/reconciliation/rates/documents/page.tsx, apps/web/src/features/effective-rate/EffectiveRatePanel.tsx, apps/web/src/features/effective-claim-policy/EffectiveClaimPolicyPanel.tsx and apps/web/e2e/rates-navigation.interactions.spec.ts. |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-rate-05-b3-navigation-continuity` |
| Pull Request | A1 #862, A2 #898 and B1 merged; B2 pending, proposed title `[FEAT-RATE-05] Slice B2: saved rate test examples list and authoring UI (/reconciliation/rates/versions/[id]/examples)` |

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

FEAT-RATE-02 A1 (unmerged, PR #794) provides the tables, `RateVersionsService.get` (tenant, carrier-account grant, one 404), the catch-all filter and the `%FF` path guard; this branch is stacked on its head `fcd1b38d5` and must merge after it. FEAT-RATE-03 (approval) and FEAT-RATE-04 (effective selection) are not needed: the simulator prices the version the caller names. Slice A2 needs FEAT-RATE-03 A1 (merged #849) for the approve transition it gates; FEAT-RATE-02 A1 and FEAT-RATE-05 A1 (#862) are on main.

## Ambiguity and clarification markers

No open `[NEEDS CLARIFICATION]` marker. Decisions taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Read-only simulation of any visible version.** `GET /api/v1/rates/versions/{id}/simulation` prices one example on one version, DRAFT included (UC-RATE-01 simulates before submit). It writes nothing (no row, no audit) and never decides a finding: the answer carries the version with its status, and only FEAT-AUD-01 on an approved effective version may call a charge wrong (BR-RATE-01). A GET with a query keeps the worked example in the URL, so the request itself is the reproducible record.
2. **D2 — The FEAT-RATE-02 golden interpretation, exactly.** `calculateRate` is pure and uses BigInt only: volumetric g = ⌈L×W×H×1000/divisor⌉ (null without a divisor or box size), chargeable = max(actual, volumetric), rounded = max(step, ⌈chargeable/step⌉×step), fee = first bracket with rounded ≤ `up_to_g`, else last fee + ⌈(rounded − last `up_to_g`)/`step_g`⌉ × step fee. VAT on top: VAT = round(fee×bps/10,000); VAT included: pre-tax = round(fee×10,000/(10,000+bps)), VAT = fee − pre-tax. `HALF_UP` rounds halves up, `UP` ceils, `DOWN` floors (all amounts are non-negative).
3. **D3 — Data-incomplete, never a guessed fee.** A zone without rules is `ZONE_NOT_PRICED`; a weight above the last bracket without an extra step is `ABOVE_LAST_BRACKET` (GX-04); a total above 2^53−1 is `AMOUNT_OUT_OF_RANGE`. Each answers 200 with `outcome: DATA_INCOMPLETE`, the weights and the bracket considered, and every amount null.
4. **D4 — Bounds.** Actual weight 0–1,000,000 g; each side 1–1,000 cm, all three or none. Every intermediate weight then stays below 10^12 g; money is computed in BigInt and checked against 2^53−1 before it becomes a JSON number.
5. **D5 — Strict query.** The query is read from the raw request target (also absolute-form), not Express's `req.query`, which turns repeated keys into arrays and `a[b]` into objects. Keys are the closed set `zone`, `actual_weight_g`, `length_cm`, `width_cm`, `height_cm`; the query is split by hand (on `&`, each pair on its first `=`), not with `URLSearchParams`, which strips a leading `?` from the first key, reads `+` as a space and percent-decodes numbers; keys are strictly percent-decoded (a malformed escape is an unknown key), numeric values must be literal ASCII digits (no `%33`, no `+`) and `zone` is strictly percent-decoded; an unknown key (including `?zone` from `??zone=`) is 400 on `query` (`UNKNOWN_FIELD`, never echoed), a repeated key 400 `DUPLICATE_KEY` on that key, a value that is not a plain decimal integer (`3e2`, `300.0`, `+300`, `0300`, blank) or out of bounds 400 `INVALID_VALUE`, a partial box 400 `DIMENSIONS_INCOMPLETE` on the first missing side. Values are never echoed.
6. **D6 — Same access and same 404 as the version read.** Permission `reconciliation:view_contract_rates`; the version is read through `RateVersionsService.get` (plain reads in one RepeatableRead transaction, session revalidated, carrier-account grant applied) before the query is validated, so a foreign, out-of-grant, unknown, malformed or `%FF` id is the same 404 and another shop learns nothing from a bad query. The `%FF` path guard now also covers the `/simulation` suffix.
7. **D7 — Transport.** Answers use the FEAT-RATE-02 filter and `res.end` with `Cache-Control: private, no-store` (no ETag, no 304). A body sent with the GET is drained by the existing route-scoped reader (413 above 32 KiB).

Slice A2 decisions (Claude, 2026-12-04, same authorization; the reviewer may challenge any of them):

8. **D8 — A test example is a named parcel with one expected answer.** Table `rate_test_examples` (tenant-owned, `merchant_id` on every row, composite FK to `rate_contract_versions(merchant_id, id)` with cascade): `name` (1–120 code points, NFC, not blank, no control character; unique per version), the A1 simulation input (`zone`, `actual_weight_g`, all three box sides or none, with the A1 bounds) and `expected_total_vnd` — a whole VND total (0…2^53−1) or `null`, meaning "this parcel must not be priced" (expected `DATA_INCOMPLETE`, for example GX-04). An example passes when the A1 `calculateRate` on the version's current terms gives `CALCULATED` with exactly that total, or `DATA_INCOMPLETE` when `null` was expected. CHECKs repeat the bounds in the database.
9. **D9 — Examples are added to a DRAFT only.** `POST /api/v1/rates/versions/{id}/examples` needs `reconciliation:author_rate_policy`. In one READ COMMITTED transaction: author grant re-read under lock, session revalidated, carrier-account grant, then the version row is locked `FOR SHARE` (submit and approve lock it `FOR UPDATE`, so an example can never slip in after submit or between the approve check and its write). A version that is not DRAFT is 409 `INVALID_STATE_TRANSITION`; a name already used on the version is 409 `DUPLICATE_EXAMPLE_NAME`; a 51st example is 409 `EXAMPLE_LIMIT_REACHED` (50 per version). The example set the reviewer sees is frozen with the terms at submit. Audit `rate_version.example_added` holds structured fields only (version, example id, zone, whether a total is expected): the name never enters the audit. The 201 answer is the stored example with its current result.
10. **D10 — Strict body.** The create body is read by the FEAT-RATE-02 strict reader (UTF-8 JSON, integer literals only, a repeated key 400 `DUPLICATE_KEY` on `body`). Keys are the closed set `name`, `zone`, `actual_weight_g`, `dimensions_cm` (object `{length, width, height}` or `null`/absent), `expected_total_vnd` (required, integer or `null`). Unknown keys are 400 `UNKNOWN_FIELD` on `body`; errors name the field, never a value.
11. **D11 — Listing re-runs every example.** `GET /api/v1/rates/versions/{id}/examples` (view grant, same access and same 404 as the version read) reads the version, its rules and its examples in one REPEATABLE READ transaction and returns each example with the calculation run now and `passed`, plus `{total, passed, failed}`. Oldest first. Nothing is written.
12. **D12 — The approval gate.** Inside the FEAT-RATE-03 approve transaction, after the state and maker-checker checks and before the update, every stored example is re-run on the locked version's terms. Any failure is 409 `RATE_EXAMPLES_FAILED` with one `fields` entry per failing example (`field: examples`, `code: EXPECTATION_MISMATCH`, `message`: the example id; never a name or an amount) and nothing is written; the version stays PENDING_REVIEW for the reviewer to reject. When all pass the version is APPROVED and the approval audit records `examples_checked`. A version without examples is approved as before (examples are optional in A2; making at least one mandatory would change FEAT-RATE-03 behaviour and is left to the Operator). Submit and reject are not gated.
13. **D13 — Transport.** Both routes use the FEAT-RATE-02 filter and `res.end` with `Cache-Control: private, no-store`; the `%FF` path guard also covers `/examples`.

Slice B1 decisions (Claude, 2026-12-04, same authorization; the reviewer may challenge any of them):

14. **D14 — B1 simulator tab and its form.** SCR-RATE-01 gets a fourth tab, "Mô phỏng cước", at `/reconciliation/rates/simulator`, over the A1 route only. No version list exists yet (FEAT-RATE-02 A2), so the form takes a version id (the FEAT-RATE-03 B1 UUID check), a zone (a select of the five `RateZone` values with Vietnamese labels), the actual weight in grams and an optional box in centimetres. The browser repeats the D4/D5 rules before any request (surrounding spaces are trimmed, as for the id): plain decimal digits without a sign, exponent, decimal point or leading zero, weight 0–1,000,000, each side 1–1,000, all three sides or none; an invalid form names the field and sends nothing. The checked example is written to the page URL (`?id=&zone=&actual_weight_g=` and the sides), and a URL holding a valid example runs it on open, so a link is the reproducible record (D1). The request carries only the checked values.
15. **D15 — B1 strict decode.** The 200 answer is decoded against the closed `RateSimulation` schema: `rate_version` by the FEAT-RATE-03 B1 decoder, `input` equal to the example sent (otherwise it answers another example and is not shown), `calculation` with its closed keys and the A1 consistency (`CALCULATED`: no reason and four integer amounts; `DATA_INCOMPLETE`: one of the three reasons and every amount null; `rounded_g` ≥ 1, weights non-negative safe integers, bracket and extra steps closed objects or null). Any other shape is an error, never partial data.
16. **D16 — B1 worked example and states.** The answer shows the version used (service, version, status badge, account, divisor, rounding step, VAT rate, VAT included or on top, VAT rounding) and every step: actual, volumetric (or why it is not used: no divisor or no box), chargeable, rounded with the step, the bracket (up to, fee), the extra steps (count × step, fee), fee, pre-tax, VAT and total in VND. `DATA_INCOMPLETE` shows the weights and a fixed sentence per reason, and no amount. A fixed note says a simulation never decides that a carrier charge is wrong (BR-RATE-01), and a version that is not APPROVED is labelled as such. States: not run yet, loading, invalid example (400, fixed text), not found (404, also another shop or an out-of-grant account), forbidden (dedicated panel), error with retry, signed out after a 401, replaced session, success. Server messages are never shown; each failure kind has fixed Vietnamese text and the correlation id.
17. **D17 — B1 one run at a time.** A new run aborts the previous request and its answer is dropped; the shown result always belongs to the example in the form's last run. The stubbed interaction spec acts again only after the previous answer has rendered (FEAT-RATE-03 D12).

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
| A1 — Single worked example (merged #862) | Pure calculator, simulation route, contract, AC-01…06. |
| A2 — Saved test examples (branch `feat/feat-rate-05-a2`) | Store named examples with expected results per version and re-run them on approval (FEAT-RATE-03 gate): D8–D13, AC-RATE-05-07…11. Deferred: editing or deleting an example, mandatory examples, carrying examples to the next version. |
| B1 — Simulator tab (branch `feat/feat-rate-05-b1`) | SCR-RATE-01 simulator tab over the A1 route: D14–D17, AC-RATE-05-12…14. Web only; no API, contract or migration change. Deferred to a later slice (B2): the saved test examples on the screen (add and list over the A2 routes), choosing a version from a list (after FEAT-RATE-02 A2), carrier account names. |

## In scope

A1: `GET /api/v1/rates/versions/{id}/simulation`, `calculateRate` for reuse by FEAT-AUD-01, OpenAPI and generated types, unit and HTTP + PostgreSQL tests. A2: `POST`/`GET /api/v1/rates/versions/{id}/examples`, table `rate_test_examples` and its migration, the approval gate in `approveRateVersion`, OpenAPI and generated types, unit and HTTP + PostgreSQL tests. B1: the SCR-RATE-01 simulator tab over the A1 route (D14–D17).

## Out of scope

Editing, deleting or copying test examples (later slice); add-on components (COD, insurance, return, remote area: FEAT-RATE-02 A2), zone resolution from addresses, effective-version selection, findings. B1 leaves out the saved test examples on the screen (Slice B2), the version list and carrier account names.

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

No UI in A1 or A2. B1 (`/reconciliation/rates/simulator`): not run yet (form, local checks naming the field), loading, invalid example (400), not found, forbidden (dedicated panel), error with retry, signed out after a 401, replaced session, and success with the version used and every calculation step, or the data-incomplete reason with no amount (D14–D16).

### Slice B3 — keep the rate navigation available on all seven tabs

- Entry: a user opens any SCR-RATE-01 tab directly or follows a link from another tab.
- Layout: keep the seven Vietnamese links beneath each page heading and description.
- Actions: a keyboard user can follow a link, and exactly one destination is marked current.
- Scope: reuse the shared navigation and its present destinations with existing session handling.
- Feedback: retain the existing content and session states beneath the navigation.

## API, event and data impact

A1: new read operation `simulateRateVersion` and schemas `RateSimulation*`, `RateCalculation`; no table. A2: operations `createRateTestExample` and `listRateTestExamples`, schemas `RateTestExample*`; additive table `rate_test_examples` (migration `*_feat_rate_05_test_examples`); `approveRateVersion` gains 409 `RATE_EXAMPLES_FAILED` when a stored example fails (behaviour unchanged for a version without examples). No outbox event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-05-01 | GX-01, GX-02, GX-03, GX-05, GX-06 on GOLD-1; a viewer simulates GX-03 twice. | Exact weights, bracket, extra steps and amounts; over HTTP 200 with the version as read, the parsed example and the same answer twice; nothing written; `private, no-store`, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RATE-05-02 | GX-04 and a zone without rules. | 200 `DATA_INCOMPLETE` with the reason and every amount null. | unit + integration |
| AC-RATE-05-03 | GX-07 and GX-08. | VAT 1,246 / 1,246 / 1,245; pre-tax 15,000, VAT 1,200, total 16,200. | unit |
| AC-RATE-05-04 | No divisor; a 10 m cube at divisor 1,000 with 1 g steps of 1,000,000,000 VND. | Actual weight decides; the total above 2^53−1 is `AMOUNT_OUT_OF_RANGE` with no amount. | unit |
| AC-RATE-05-05 | Missing zone or weight, bad zone, decimal/exponent/signed/leading-zero/blank/out-of-range values, unknown or repeated key, partial box. | 400 VALIDATION_ERROR naming the field (`query` for unknown keys) without echoing values or key names. | unit + integration |
| AC-RATE-05-06 | No session; no view grant; another shop; account-B-only grant on an account-A version; unknown, malformed and `%FF` ids; another shop with a bad query. | 401, 403, then the same 404 everywhere (before any query check). | unit (path guard) + integration, HTTP + PostgreSQL |
| AC-RATE-05-07 | An author adds GX-03 (expected 31,860) and GX-04 (expected `null`) to a DRAFT GOLD-1 version. | 201 each with the stored example and `passed: true`; READ COMMITTED with the version locked; audit `rate_version.example_added` without the name. | unit + integration |
| AC-RATE-05-08 | Unknown key, missing or blank or control-character name, partial box, non-integer or out-of-range value, missing `expected_total_vnd`; a repeated name; a non-DRAFT version; a 51st example. | 400 VALIDATION_ERROR naming the field without values; 409 `DUPLICATE_EXAMPLE_NAME`; 409 `INVALID_STATE_TRANSITION`; 409 `EXAMPLE_LIMIT_REACHED`; nothing written. | unit + integration |
| AC-RATE-05-09 | A viewer lists the examples of a version with one passing and one wrong expectation. | 200 with each example, its calculation and `passed`, and `{total: 2, passed: 1, failed: 1}`; nothing written. | unit + integration |
| AC-RATE-05-10 | A different reviewer approves a PENDING_REVIEW version whose examples all pass, and one where an example fails. | All pass: APPROVED with `examples_checked` in the audit. One fails: 409 `RATE_EXAMPLES_FAILED` naming that id only, status unchanged, no audit; reject is not gated. | unit + integration |
| AC-RATE-05-11 | Viewer without the author grant adds an example; no view grant lists; another shop, out-of-grant, unknown, malformed and `%FF` ids on both routes. | 403, 403, then the same 404 everywhere (before the body is validated). | unit (path guard) + integration |
| AC-RATE-05-12 | (Slice B1) A viewer fills the simulator form: a non-UUID id, a missing zone, weights `3e2`, `300.0`, `+300`, `0300`, blank, 1,000,001, a side 0 or 1,001, two of three sides; then a valid example; then opens its link. | Each invalid form names the field and sends nothing; the valid example sends one GET with only the checked values and is written to the URL; the link runs the same example on open. | unit (form check) + e2e interactions |
| AC-RATE-05-13 | (Slice B1) GX-03 answers `CALCULATED`; GX-04 answers `DATA_INCOMPLETE`; a 200 with an extra key, another example's input, a reason on `CALCULATED` or an amount on `DATA_INCOMPLETE`. | GX-03 shows the version used, rounded 3,500 g, bracket, 3 extra steps, fee 29,500, VAT 2,360, total 31,860 VND; GX-04 shows the reason and no amount; the malformed answers are an error, never partial data. | unit (decoder, step rows) + e2e interactions |
| AC-RATE-05-14 | (Slice B1) Answers 400, 404, 403, 401, 5xx, a network failure; another tab replaces the session; a second run while the first is in flight. | Invalid-example, not-found, forbidden, signed-out, error-with-retry and replaced states with a correlation id and no server text; the first answer is dropped and only the second shown. | unit (failure kinds) + e2e interactions |
| AC-RATE-05-15 | (Slice B2) A viewer or author opens `/reconciliation/rates/versions/[id]/examples`, reviews re-run examples and pass/fail summary, adds a CALCULATED or DATA_INCOMPLETE example, and meets 409 conflicts, 403, or 401. | Closed decoder enforces `version_id` identity and summary consistency; partial boxes rejected locally; 409 conflict codes map to fixed Vietnamese copy without raw text; 403/401 handled cleanly; 0 axe violations. | unit (`rate-test-examples.test.ts`); Playwright + axe (`rate-test-examples.interactions.spec.ts`) |
| AC-RATE-05-16 | (Slice B3) Open the documents, effective rates or effective claims tab, then navigate to another tab by keyboard. | Every SCR-RATE-01 tab exposes the same seven links and exactly one current item. The order and selected state remain readable on mobile. | Serial Chromium, UI audit, production capture at 1440 and 390 px |

## Task breakdown

- [x] `T01` Record D1–D7 and the matrix.
- [x] `T02` Write unit rows and observe RED per key behaviour.
- [x] `T03` Implement calculator, query reader, route and contract; unit rows GREEN.
- [x] `T04` [P] Write the HTTP + PostgreSQL suite (AC-01, 02, 05, 06).
- [ ] `T05` Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] `T06` A2: record D8–D13 and AC-RATE-05-07…11.
- [x] `T07` A2: table, migration, input reader, example service, routes, approval gate, contract; unit rows GREEN.
- [ ] `T08` A2: HTTP + PostgreSQL suite (AC-07…11) written and type-checked; run in the isolated gate.
- [x] `T09` B1: record D14–D17 and AC-RATE-05-12…14.
- [x] `T10` B1: implement the simulator tab; unit rows GREEN.
- [x] `T11` B1: run the interaction spec in CI.
- [x] `T12` B2: saved rate test examples UI (`/reconciliation/rates/versions/[id]/examples`) with unit tests (`rate-test-examples.test.ts`) and Playwright + axe (`rate-test-examples.interactions.spec.ts`).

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
- `apps/api/src/rate-versions/rate-version-body-parser.ts:17` — `%FF` guard covering `/simulation` and `/examples`.
- `apps/api/src/rate-versions/rate-test-example-input.ts` — A2 strict create body (D10).
- `apps/api/src/rate-versions/rate-test-example-check.ts` — pass rule, list re-run and approval gate (D8, D11, D12).
- `apps/api/src/rate-versions/rate-test-examples.service.ts` — add on DRAFT under `FOR SHARE`, list in REPEATABLE READ (D9, D11).
- `apps/api/src/rate-versions/rate-version-review.service.ts` — approve re-runs every example before the update (D12).
- `prisma/migrations/20261205130000_feat_rate_05_test_examples/migration.sql` — table, FK, CHECKs (D8).
- `apps/web/src/features/rate-simulation/simulation-form.ts` — B1 form check (D14), URL link and A1 query.
- `apps/web/src/features/rate-simulation/simulation-api.ts` — B1 strict decode against the example sent (D15) and the GET with fixed failure kinds (D16).
- `apps/web/src/features/rate-simulation/simulation-steps.ts` — B1 step rows, VAT terms and data-incomplete text (D16).
- `apps/web/src/features/rate-simulation/useRateSimulation.ts` — B1 one run at a time (D17); `RateSimulatorTab.tsx` form, `SimulationResult.tsx` states and worked example; page `apps/web/src/app/reconciliation/rates/simulator/page.tsx`.

## Verify & RED

Slice B3: RED on all three direct entries (zero navigation links). GREEN: 15 serial Chromium and 2 focused Bun tests. UI audit: zero issues. Production at 1440 and 390 px: eight captures, seven active destinations, verified keyboard navigation, document checksum, zero axe violations and zero horizontal overflow.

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
| AC-RATE-05-07, 08, 09, 11 | `rate-test-examples.unit.spec.ts` | `bun test ./src/rate-versions/rate-test-examples.unit.spec.ts` 5/5 GREEN. RED with the pass rule for a `null` expectation forced to true: AC-09 (priced parcel with no expected total) fails. |
| AC-RATE-05-10 | `rate-version-review.unit.spec.ts` gate row | GREEN 8/8. RED with the approve step's `examples` flag off: the failing example no longer blocks approval. |
| AC-RATE-05-12 (B1) | `apps/web/src/tests/rate-simulation-form.test.ts`, `rate-simulation-requests.test.ts` | `bun test` from `apps/web`: 3 of 3 and 2 of 2 GREEN. RED with the plain-integer rule loosened to any digits: `0300` was accepted for the weight. |
| AC-RATE-05-13 (B1) | `apps/web/src/tests/rate-simulation-decode.test.ts`, `rate-simulation-steps.test.ts` | GREEN 2 of 2 and 3 of 3. RED with the input-equality check removed: an answer for another example (3,300 g) decoded. |
| AC-RATE-05-14 (B1) | `apps/web/src/tests/rate-simulation-requests.test.ts` | GREEN: 400, 403, 404, 401, 503, a mismatched 200 and a network failure each give their fixed kind and correlation id, never the server text. |
| AC-RATE-05-12…14 (B1) | `apps/web/e2e/rate-simulation.interactions.spec.ts` | Stubbed Chromium interaction spec with axe over the FEAT-RATE-03 B1 harness; written and type-checked, not run locally (no Playwright by rule); picked up by name in CI. |
| AC-RATE-05-07…11 | `rate-test-examples.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); runs in the isolated gate via `apps/api/test-manifest/1475-rate-test-examples.txt`. |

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
- B1 opens a version by id only (no version list until FEAT-RATE-02 A2) and shows carrier accounts by id; saved test examples are not on the screen until Slice B2. Owner: this item and FEAT-RATE-02 A2.
- The B1 interaction spec was not executed locally (no Playwright by rule); CI runs it.
- Test examples cannot yet be edited, deleted or copied to the next version, and are optional at approval (D12); owner: this item, a later slice.
- The HTTP + PostgreSQL suite was not executed locally; the isolated gate runs it.

## Form error verification

The simulator already marked the rejected field with `aria-invalid` and linked it to the `role="alert"` message. A rejected submit now also moves keyboard focus to that field, and editing the field clears the mark. The invalid-weight interactions test now asserts the focus; typecheck, targeted lint and format passed locally.

## Design follow-up
The simulator and saved examples now use the shared rate-screen header, cards and mobile layouts.
Requests, permission checks and existing test IDs are unchanged; interaction coverage checks labels and technical disclosure.
