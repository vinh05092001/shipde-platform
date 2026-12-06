# FEAT-AUD-04 — Finance sees where the carrier charged a heavier weight than the shop declared

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-04` |
| Feature ID | `FEAT-AUD-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 101, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged staged carrier statement imports and lines of `FEAT-IMP-04` (with `charged_weight_g`), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`, `orders/order-scope.ts`), the carrier account scope of `FEAT-CAR-01` and the foundation `shipments` table (`declared_weight_g`). It does not need `FEAT-AUD-01` (expected fee) or `FEAT-AUD-03` (fee discrepancy): the weight finding carries no money (D5). |
| Assigned author | `CLAUDE` (Plan + Slice A1, merged in #811; Slice B, 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked result exposes another shop's or warehouse's parcels and weights; a wrong outcome could make Finance dispute a weight the carrier charged correctly. The only writes are the stored results and one audit row; no carrier call. |
| Allowed paths | Slice B: `apps/web/src/features/weight-findings/**`, `apps/web/src/app/reconciliation/imports/[id]/weight-findings/page.tsx`, `apps/web/src/tests/weight-findings*.test.ts*`, `apps/web/e2e/weight-findings.interactions.spec.ts`, the `correlationOf` export in `apps/web/src/features/waybill-matching/api.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A1 (merged): `apps/api/src/carrier-statements/weight-check*.ts`, the module registration in `apps/api/src/carrier-statements/carrier-statements.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261204190000_feat_aud_04_weight_findings/**`, `apps/api/test-manifest/1290-weight-findings.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-aud-04-b` |
| Implementation checkout | Slice B: `.worktrees/aud04b` from main `61b5d187`. Slice A1: `.worktrees/aud04` from main `7f5cedcd`. |
| Pull Request | Slice A1: #811 (merged). Slice B: pending, proposed title `[FEAT-AUD-04] Slice B: Finance sees the lines a carrier charged heavier than declared on the weight findings screen`. |

## Business outcome

After a carrier statement is staged, Finance runs one weight check and sees, per line, whether the weight the carrier charged is above the weight the shop declared for that waybill, by how many grams, and which lines could not be checked. A heavier carrier weight is a suspected weight finding only: it carries no money and never becomes a verified claim here. Whether the fee is wrong at the carrier weight is the separate fee discrepancy check (FEAT-AUD-03), so one line can carry both findings and each stays explainable. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-04: suspected weight vs rate discrepancy kept separate. MAT-01: match on carrier account + normalized waybill. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-04 carrier weight greater than shop weight is suspected weight; the rate discrepancy uses carrier weight and still finds an incorrect charge. BR-AUD-02 missing data affects only checks requiring it. BR-AUD-03 zero-to-many findings per waybill. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Finding.type` WEIGHT; suspected evidence level only. |
| [Import screen rules](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | No invalid blocking row silently enters an audit snapshot. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit. |

## Preconditions and dependencies

`carrier_statement_imports` and `carrier_statement_import_lines` (FEAT-IMP-04) hold each line's normalized waybill and charged weight in whole grams (a missing weight is a WARNING line, still staged); a STAGED import has no ERROR line. Shipments carry the carrier account, upper-case tracking code and the declared weight in grams (default 0 when unknown). The audit run model (FEAT-AUD-08), processing statuses (FEAT-MAT-04) and fee findings (FEAT-AUD-03) are outside this slice.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-04 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Permission and scope.** `reconciliation:run_review_audit` (Owner, Accountant, Finance). The import is found only in the session shop and inside the actor's carrier account scope (the FEAT-IMP-04 rule); foreign, missing, malformed and out-of-scope ids give the same 404. Every matched shipment must pass the merged order read rule (`orderInScope`); if one does not, the whole request is 403 and nothing is stored or shown. The replay re-checks the stored shipments; one deleted since is readable tenant-wide only.
2. **D2 — Weights compared.** Carrier weight is the line's `charged_weight_g`; shop weight is the matched shipment's `declared_weight_g`. Both are whole grams; no unit conversion.
3. **D3 — Matching and outcomes.** A line matches the shop's shipment on the import's carrier account with the same normalized waybill (MAT-01, exact). Outcomes: `WITHIN_DECLARED` (carrier weight at or below declared), `WEIGHT_SUSPECTED` (above), `NO_SHIPMENT`, `UNVERIFIABLE` (carrier weight missing, or declared weight 0/unknown). Each line is checked on its own; the shipment status does not matter (a charged weight is comparable whatever happened to the parcel).
4. **D4 — Threshold.** Strictly greater than, no tolerance (BR-AUD-04 says "greater than"). Clarification marker: a per-carrier rounding step or tolerance, and volumetric weight from dimensions, need a policy source and are a later slice; until then one gram over is suspected. `excess_weight_g` is carrier minus declared; a database CHECK enforces the arithmetic and the outcome sign.
5. **D5 — Kept separate from the rate.** The weight result has no amount column and no fee; it never feeds or blocks the fee check. FEAT-AUD-03 prices the line at the carrier weight on its own and reports an incorrect charge independently (BR-AUD-04), so the two findings never double-count money.
6. **D6 — Input.** Only a STAGED import is checked; a BLOCKED one returns 409 `IMPORT_NOT_STAGED`.
7. **D7 — Immutability and concurrency.** One stored row per statement line (`weight_findings`, unique import and row, FK to the line). The first request runs the check (201); later requests return the stored rows (200) and never recompute. Each request is one RepeatableRead transaction (actor locks via `lockAndAuthorizeActor`, then reads and the insert); a concurrent first run loses on the unique key, and that conflict or a serialization failure is retried (up to three attempts, then 409 `CONFLICT`, retryable).
8. **D8 — Response and audit.** Counts per outcome and the first 100 `WEIGHT_SUSPECTED` findings in row order (`findings_truncated`). One audit row per run with counts only (no waybill, shipment or weight) and the correlation id only when it is a UUID.
9. **D9 — HTTP.** The request takes no body: a route guard registered before the global JSON parser answers any body with the canonical 400 unread, and rewrites an undecodable import id (`%FF`) to a fixed unknown id so it reaches the canonical 404. Responses use `res.end` with `Cache-Control: private, no-store` (no ETag); errors go through the FEAT-IMP-04 canonical filter. The route follows the FEAT-AUD-02 COD check shape so both checks behave the same.

Slice B decisions (author Claude, 2026-12-04):

10. **D10 — Route and run.** `/reconciliation/imports/{id}/weight-findings` (SCR-AUD-01, weight part). The screen never posts on load: one click on "Kiểm tra cân nặng" sends one body-free `POST …/weight-findings`; a second click while pending is ignored. Because A1 stores the result once (D7), a retry or a later visit resends the same POST and shows the stored result (200) without recomputing; the screen says which (201 "vừa kiểm tra" vs 200 "kết quả đã lưu").
11. **D11 — Strict decoding.** Only a closed `WeightCheckResponse` for exactly the import that was sent is shown: exact keys, UUIDs, safe non-negative integer counts that add up to `line_count` (≥ 1), at most 100 findings, all `WEIGHT_SUSPECTED`, in strictly ascending row order, each with `excess_weight_g = carrier_weight_g − declared_weight_g ≥ 1`, and `findings_truncated` true exactly when the suspected count exceeds the listed findings (the list must hold every suspected line when not truncated, and 100 when truncated). Anything else is outcome unknown, never a partial table.
12. **D12 — Failures.** The statuses and codes match the FEAT-MAT-01 waybill match (both follow the FEAT-IMP-04 canonical filter), so the screen reuses its `failureOf`/`MatchError` mapping and correlation id reader: 401 signs out only the session that was answered, 403 is the dedicated forbidden panel (nothing was stored, D1), 404 the same text for foreign, unknown and out-of-scope imports, 409 `IMPORT_NOT_STAGED` asks for a fixed re-import, 409 `CONFLICT` and every unknown outcome offer Thử lại. Server text is never shown; the lookup code is.
13. **D13 — No money, kept apart from fees.** The screen shows grams only (declared, carrier, excess) and counts per outcome; it shows no amount and says that the fee at carrier weight is a separate fee finding (D5). It labels every row a suspicion, never a verified claim.
14. **D14 — Display.** Count tiles for all four outcomes with a hint each (NO_SHIPMENT and UNVERIFIABLE are lines that could not be checked, not findings); a table of the listed findings (row, waybill, declared, carrier, excess); an empty state when no line is above the declared weight; a notice when only the first 100 are listed. Grams are shown with Vietnamese digit grouping and the unit `g`.

## Author boundary and scope

In scope (Slice B): the SCR-AUD-01 weight findings screen at `/reconciliation/imports/{id}/weight-findings` with its client, strict decoder and unit tests (D10–D14). In scope (Slice A1, merged): `POST /api/v1/carrier-statements/imports/{id}/weight-findings`; the `weight_findings` table and migration; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: the fee at carrier weight (FEAT-AUD-03), expected fees (FEAT-AUD-01), audit runs and reruns (FEAT-AUD-08), tolerance and volumetric policy (D4), case creation and a paged findings list. Slice B leaves out: the fee findings next to the weight findings (FEAT-AUD-03 is not on main; the generic per-waybill findings panel is FEAT-AUD-07 Slice B), a link from the statement card and navigation, and tolerance policy (A2, blocked on a policy source).

## Business rules and edge cases

- The tenant comes only from the session. Another shop's import is indistinguishable from a missing one.
- A waybill that matches a shipment on another carrier account of the shop is `NO_SHIPMENT` for this statement.
- A carrier weight lighter than declared is `WITHIN_DECLARED`, never a finding.

## API, event and data impact

New operation `checkCarrierStatementWeight` with schemas `WeightCheck`, `WeightCheckCounts`, `WeightFinding` and `WeightCheckResponse`; generated types exported from `@shipde/contracts`. New table `weight_findings` (migration `20261204190000_feat_aud_04_weight_findings`) with closed-vocabulary and arithmetic CHECKs. No event.

## WHERE (key files)

- `apps/api/src/carrier-statements/weight-check.controller.ts:22` — route, guards and no-ETag response.
- `apps/api/src/carrier-statements/weight-check.service.ts:52` — transaction and retries (D7).
- `apps/api/src/carrier-statements/weight-check.service.ts:71` — scope, matching, storage and audit.
- `apps/api/src/carrier-statements/weight-check-rules.ts:34` — outcome and excess weight (D2–D5).
- `apps/api/src/carrier-statements/weight-check-rules.ts:101` — counts and findings response (D8).
- `apps/api/src/carrier-statements/weight-check-guard.ts:45` — body-free route and path rewrite (D9).
- `apps/web/src/features/weight-findings/api.ts:86` — strict decoder (D11); `:113` body-free POST and failure mapping (D10, D12).
- `apps/web/src/features/weight-findings/WeightFindingsPanel.tsx:17` — run, retry and forbidden states (D10, D12).
- `apps/web/src/features/weight-findings/WeightCheckResult.tsx:19` — counts, findings table, empty and truncated notices, no money (D13, D14).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-04-01 | A1. Carrier weight above, equal to and below the declared weight. | WEIGHT_SUSPECTED with the excess grams, or WITHIN_DECLARED; no money on the result; counts per outcome; first 100 findings listed. | unit + integration |
| AC-AUD-04-02 | A1. No matching shipment; a line without a weight; a shipment without a declared weight. | NO_SHIPMENT or UNVERIFIABLE, no excess. | unit + integration |
| AC-AUD-04-03 | A1. An accountant checks a staged import. | 201, one stored result per line, matched on the import's carrier account; masked audit row; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-04-04 | A1. A second request; a BLOCKED import; another shop's, unknown and malformed ids. | 200 with the stored results unchanged; 409 IMPORT_NOT_STAGED; the same 404. | unit + integration |
| AC-AUD-04-05 | A1. A shipment outside the actor's warehouse grant; a role without the permission; no session; a body; `%FF`. | 403 with nothing stored (also on replay); 403; 401; 400 VALIDATION_ERROR; 404; all with meta.correlation_id. | unit + integration |
| AC-AUD-04-06 | B. Finance runs the check on the screen. | One body-free POST per click; 201 shows "vừa kiểm tra", 200 shows the stored result; counts for all four outcomes; findings table with declared, carrier and excess grams; no money. | web unit |
| AC-AUD-04-07 | B. An off-contract answer: another import id, counts not adding up, a finding whose excess is wrong, unsorted rows, a non-suspected finding, truncation that does not match the counts, an extra key. | Outcome unknown with Thử lại; nothing partial shown. | web unit |
| AC-AUD-04-08 | B. 401, 403, 404, 409 IMPORT_NOT_STAGED, 409 CONFLICT, 5xx, network error. | Sign-out only of the answered session; dedicated forbidden panel; fixed texts; Thử lại only where a resend helps; lookup code shown. | web unit |
| AC-AUD-04-09 | B. No suspected line; more than 100 suspected lines. | Empty state that says no line was charged above the declared weight; a notice that only the first 100 are listed. | web unit |

## UI states

Slice B (SCR-AUD-01, weight part): signed out (sign-in panel), ready (explanation and run button), pending (status line, button disabled), success fresh or stored (counts, table, empty and truncated notices), forbidden (dedicated panel), not found, not staged, busy and unknown (fixed text, lookup code, Thử lại where a resend helps).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Weight check (merged, #811) | Stored per-line weight results for a staged import, contract, AC-01…05. |
| A2 — Policy | Per-carrier tolerance and volumetric weight once a policy source exists (D4). Blocked: no policy source yet. |
| B — Screen (this branch) | Weight findings screen of SCR-AUD-01 (D10–D14), AC-06…09. Fee findings beside it once FEAT-AUD-03 lands. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D10–D14 and the Slice B matrix.
- [x] T06 — Build the weight findings screen with unit tests for AC-06…09; web unit rows GREEN; causal RED recorded.

## Constitution check

- [x] Every query filters by the session `merchant_id`; shipments also by the import's carrier account.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] The audit row holds counts and a UUID correlation id only.
- [x] No money on the weight result (D5). No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/weight-check.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-04-01 | `apps/api/src/carrier-statements/weight-check.unit.spec.ts` | RED with the threshold changed to greater-or-equal: an equal weight was WEIGHT_SUSPECTED (3 tests failed). GREEN: pass. |
| AC-AUD-04-05 | same | RED with the shipment scope check of the first run removed: a WH-B shipment was stored for a WH-A accountant. GREEN: 403, nothing stored. |
| AC-AUD-04-03 | same | RED with the carrier account filter removed from the shipment match: the match query assertion failed. GREEN: pass. |
| AC-AUD-04-01…05 | same | GREEN: 8 of 8 pass (outcomes, unverifiable lines, view and fail-closed rows, migration outcome CHECK pinned to `WEIGHT_OUTCOMES`, body/path guard, first run, replay and refusals, scope). |
| AC-AUD-04-07 | `apps/web/src/tests/weight-findings.test.tsx` | RED with the excess arithmetic check removed from the decoder: a finding whose excess was not carrier minus declared decoded (1 test failed). RED with the truncation flag check removed: a full list flagged truncated decoded (1 test failed). GREEN: pass. |
| AC-AUD-04-06…09 | same | GREEN: 7 of 7 pass with `bun test ./src/tests/weight-findings.test.tsx` from `apps/web` (decoder, POST without body, 201/200, failure kinds, counts and grams, no money, empty and truncated states, no post on load). |
| AC-AUD-04-03…05 | `apps/api/src/carrier-statements/weight-check.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1290-weight-findings.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-04 --file docs/product-spec/work-items/FEAT-AUD-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/weight-check.unit.spec.ts src/carrier-statements/weight-check.supertest.spec.ts
bun test ./apps/web/src/tests/weight-findings.test.tsx
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No tolerance, rounding step or volumetric weight yet (D4): a carrier that rounds up to its billing step shows as WEIGHT_SUSPECTED. Results are fixed at the first run; a rerun with newer data needs FEAT-AUD-08 runs. Only the first 100 findings are returned (D8). The scope and lookup helpers mirror the unmerged FEAT-AUD-02 COD check; whichever lands second can share them. The HTTP + PostgreSQL suite was not executed locally.
