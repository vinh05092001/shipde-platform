# FEAT-AUD-06 — Finance sees which charged deliveries look late, as suspicions only

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-06` |
| Feature ID | `FEAT-AUD-06` |
| Status | `IN_PROGRESS` |
| Delivery order | 103, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged staged carrier statement imports and lines of `FEAT-IMP-04`, the shipment tracking events of `FEAT-TRK-02` (`shipment_events`, normalized status and carrier `occurred_at`), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`, `orders/order-scope.ts`) and the carrier account scope of `FEAT-CAR-01`. It does not need the fee checks (`FEAT-AUD-01`, `FEAT-AUD-03`): the candidate carries no money (D3). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-05; Slice B, 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked result exposes another shop's or warehouse's parcels and delivery times; a wrong outcome could make Finance ask a carrier to waive a fee it may keep. The only writes are the stored results and one audit row; no carrier call. |
| Allowed paths | `apps/api/src/carrier-statements/late-delivery*.ts`, the module registration in `apps/api/src/carrier-statements/carrier-statements.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261205030000_feat_aud_06_late_delivery_findings/**`, `apps/api/test-manifest/1370-late-delivery-findings.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/app/reconciliation/imports/[id]/late-delivery/page.tsx`, `apps/web/src/features/late-delivery/**`, `apps/web/src/tests/late-delivery*.test.ts(x)`, `apps/web/e2e/late-delivery.interactions.spec.ts` and one `export` keyword on `correlationOf` in `apps/web/src/features/waybill-matching/api.ts` (reused, not copied). |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-aud-06-b` |
| Implementation checkout | A1: `.worktrees/aud06` from main `138796bc`. B: `.worktrees/aud06b` from main `61b5d187`. |
| Pull Request | A1: #815 (merged). B: pending, proposed title `[FEAT-AUD-06] Slice B: Finance checks a staged statement for late deliveries on screen and sees each candidate as a suspicion only`. |

## Business outcome

After a carrier statement is staged, Finance gives a reference transit time and sees, per line, whether the matched parcel's tracked delivery took longer than that, by how many minutes, how many delivery runs it took, and which lines could not be checked. A late delivery is a candidate only: it stays SUSPECTED because no approved delivery policy or delay-cause evidence exists yet, it carries no money, and it never becomes a verified waiver claim here. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-06: late-delivery candidate, suspicion only unless verified policy/cause evidence. MAT-01: match on carrier account + normalized waybill. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-05 a late-delivery fee waiver is only suspected until policy and causal exclusions are verified. BR-AUD-02 missing data affects only checks requiring it. BR-AUD-03 zero-to-many findings per waybill. BR-CAS-02 suspected and verified values stay separate. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Finding` with a separate evidence level; tracking events keep carrier `occurred_at`. |
| [Import screen rules](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | No invalid blocking row silently enters an audit snapshot. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit. |

## Preconditions and dependencies

`carrier_statement_imports` and `carrier_statement_import_lines` (FEAT-IMP-04) hold each line's normalized waybill; a STAGED import has no ERROR line. Shipments carry the carrier account, upper-case tracking code and current status; `shipment_events` hold normalized milestones with the carrier's `occurred_at` (FEAT-TRK-02). No promised delivery date, carrier delivery SLA or delay-cause record exists on main. The audit run model (FEAT-AUD-08) and processing statuses (FEAT-MAT-04) are outside this slice.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-05 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Permission and scope.** `reconciliation:run_review_audit` (Owner, Accountant, Finance). The import is found only in the session shop and inside the actor's carrier account scope (the FEAT-IMP-04 rule); foreign, missing, malformed and out-of-scope ids give the same 404. Every matched shipment must pass the merged order read rule (`orderInScope`) before any tracking event is read; if one does not, the whole request is 403 and nothing is stored or shown. The replay re-checks the stored shipments; one deleted since is readable tenant-wide only.
2. **D2 — Reference transit time.** No delivery policy source exists, so the caller gives `reference_hours` (query, required, exactly once, decimal 1..720 without leading zeros; any other query parameter is 400). The raw query (after the first `?`, before `#`) is split by hand on `&` and the first `=` with strict percent-decoding: a second `?` stays part of the key (`??reference_hours=24` is the unknown key `?reference_hours`), `+` is literal, empty pairs, malformed escapes and repeated keys are 400, and the value must be literal ASCII digits. It is a reference, not a verified policy, and is stored with every result. Clarification marker: an approved per-carrier, per-route delivery policy replaces it in a later slice.
3. **D3 — Suspicion only (BR-AUD-05).** Every result and finding has `evidence_level: SUSPECTED`; the check lists `unverified_evidence: [DELIVERY_POLICY, DELAY_CAUSE]`. Nothing here can reach a verified level, and no amount (waiver or fee) is computed: BR-CAS-02 keeps suspected and verified values separate, and a waiver amount needs the policy.
4. **D4 — Matching and outcomes.** A line matches the shop's shipment on the import's carrier account with the same normalized waybill (MAT-01, exact). Outcomes: `ON_TIME`, `LATE_SUSPECTED`, `NOT_DELIVERED` (current status is not DELIVERED; no delivery to judge), `NO_SHIPMENT`, `UNVERIFIABLE` (delivered, but no IN_TRANSIT or DELIVERED event, or delivered before picked up).
5. **D5 — Transit time from tracking.** Picked up = the earliest IN_TRANSIT event; delivered = the earliest DELIVERED event (carrier `occurred_at`, not receive time). Transit is whole minutes between them; over = transit minus reference × 60; strictly greater than zero is `LATE_SUSPECTED` (exactly the reference is on time). `delivery_attempts` is the OUT_FOR_DELIVERY event count, shown as a possible cause, never used to exclude or verify. Events are read only for this shop's delivered, in-scope shipments. A database CHECK enforces the arithmetic and the outcome sign.
6. **D6 — Input.** Only a STAGED import is checked; a BLOCKED one returns 409 `IMPORT_NOT_STAGED`.
7. **D7 — Immutability and concurrency.** One stored row per statement line and reference (`late_delivery_findings`, unique import, reference and row, FK to the line). The first request for a reference runs the check (201); later requests with that reference return the stored rows (200) and never recompute; another reference is its own result set. Each request is one RepeatableRead transaction (actor locks via `lockAndAuthorizeActor`, then reads and the insert); a concurrent first run loses on the unique key, and that conflict or a serialization failure is retried (up to three attempts, then 409 `CONFLICT`, retryable).
8. **D8 — Response and audit.** Counts per outcome and the first 100 `LATE_SUSPECTED` findings in row order (`findings_truncated`). One audit row per run with the reference and counts only (no waybill, shipment or time) and the correlation id only when it is a UUID.
9. **D9 — Kept apart from other findings.** The late-delivery result never feeds or blocks the COD, fee or weight checks; one line can carry several findings (BR-AUD-03).
10. **D10 — HTTP.** The request takes no body: a route guard registered before the global JSON parser answers any body with the canonical 400 unread, and rewrites an undecodable import id (`%FF`) to a fixed unknown id so it reaches the canonical 404. A session without its own shop is 403 before the id or query is read. Responses use `res.end` with `Cache-Control: private, no-store` (no ETag); errors go through the FEAT-IMP-04 canonical filter. The route follows the FEAT-AUD-02/04 check shape.

### Slice B decisions (Claude, 2026-12-04, under the Operator's standing authorization)

11. **D11 — Route and entry.** The screen is `/reconciliation/imports/{id}/late-delivery`, next to the merged waybill-match page of the same statement (SCR-AUD-01 for one staged import). It renders only inside the signed-in session and is remounted per session token, so one session's result never shows in another; a 401 signs out only when it answered the token still stored (the FEAT-MAT-01 B rule).
12. **D12 — Reference input.** Finance types the reference transit time; there is no default, because no approved delivery policy exists (D2). The field accepts only 1–720 whole hours written as ASCII digits without a leading zero, checked before any request; anything else shows a field error and sends nothing. The request sends exactly `?reference_hours=N` and no body.
13. **D13 — Strict decoding.** The answer is accepted only when it is the closed `LateDeliveryCheckResponse` for exactly the import and reference sent: counts per outcome sum to `line_count`, `evidence_level` is SUSPECTED, `unverified_evidence` is exactly DELIVERY_POLICY and DELAY_CAUSE, the findings are the first `min(100, LATE_SUSPECTED)` in strictly rising row order with `findings_truncated` consistent, and each finding's arithmetic holds (`delivered_at` not before `picked_up_at`, `transit_minutes` equals the whole minutes between them, `over_minutes` = transit − reference × 60 ≥ 1). Anything else is treated as no answer.
14. **D14 — Suspicion on screen.** Every result shows, before the numbers, that the candidates are suspicions only: no approved delivery policy and no verified delay cause, no money computed and nothing claimed from the carrier. Delivery runs are shown as a possible cause, not a judgement. A 201 says the check just ran; a 200 says the stored result for that reference is shown and nothing was recomputed. If the findings were cut at 100 the screen says how many are not listed.
15. **D15 — Failures.** 401 expired, 403 forbidden (role or a parcel outside the actor's scope; nothing was stored), 404 not found, 409 `IMPORT_NOT_STAGED` not staged, 409 `CONFLICT` busy, and every other answer (no answer, 5xx, 400, off-contract) unknown. Busy and unknown offer a retry, which resends the same reference: the server stores one result per reference (D7), so a retry never checks twice. Server text is never shown; only the correlation id when it is a safe id. One click is one request; the button is disabled while it is pending.

## Author boundary and scope

In scope: `POST /api/v1/carrier-statements/imports/{id}/late-delivery-findings?reference_hours=N`; the `late_delivery_findings` table and migration; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: an approved delivery policy and causal exclusions (D2, D3), any waiver amount, audit runs and reruns (FEAT-AUD-08), case creation and a paged findings list.

Slice B in scope: the late-delivery screen of one staged import (D11–D15), its strict client and the web unit tests. Slice B adds no API, table or contract change. Deferred after B: A2 (approved delivery policy and causal exclusions, waiting on an approved policy source); a findings list beyond the first 100; links from the statement list to this screen; the combined per-waybill panel (FEAT-AUD-07 B).

## Business rules and edge cases

- The tenant comes only from the session. Another shop's import is indistinguishable from a missing one.
- A waybill that matches a shipment on another carrier account of the shop is `NO_SHIPMENT` for this statement.
- A returned, lost or still moving parcel is `NOT_DELIVERED`, never late.
- Repeated delivery runs are reported, not judged: the cause stays unverified.

## API, event and data impact

New operation `checkCarrierStatementLateDelivery` with schemas `LateDeliveryCheck`, `LateDeliveryCheckCounts`, `LateDeliveryFinding` and `LateDeliveryCheckResponse`; generated types exported from `@shipde/contracts`. New table `late_delivery_findings` (migration `20261205030000_feat_aud_06_late_delivery_findings`) with closed-vocabulary, range and arithmetic CHECKs. No event.

## WHERE (key files)

- `apps/api/src/carrier-statements/late-delivery.controller.ts:23` — route, guards, query and no-ETag response.
- `apps/api/src/carrier-statements/late-delivery.service.ts:55` — transaction and retries (D7).
- `apps/api/src/carrier-statements/late-delivery.service.ts:73` — scope, matching, storage and audit.
- `apps/api/src/carrier-statements/late-delivery.service.ts:219` — tracking milestones per shipment (D5).
- `apps/api/src/carrier-statements/late-delivery-rules.ts:49` — reference hours (D2).
- `apps/api/src/carrier-statements/late-delivery-rules.ts:77` — outcome and minutes over (D3–D5).
- `apps/api/src/carrier-statements/late-delivery-rules.ts:161` — counts, evidence level and findings response (D8).
- `apps/api/src/carrier-statements/late-delivery-guard.ts:45` — body-free route and path rewrite (D10).
- `apps/web/src/features/late-delivery/api.ts` — reference parsing (D12), strict decoding (D13), request and failure kinds (D15).
- `apps/web/src/features/late-delivery/LateDeliveryPanel.tsx` — reference form, one request per click, retry of the same reference (D12, D15).
- `apps/web/src/features/late-delivery/LateCheckResult.tsx` — suspicion notice, counts, candidate table, truncation (D14).
- `apps/web/src/features/late-delivery/LateDeliveryPage.tsx` — route, session remount and 401 rule (D11).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-06-01 | A1. Tracked transit above, equal to and below the reference. | LATE_SUSPECTED with the minutes over, or ON_TIME; evidence level SUSPECTED with policy and cause listed as unverified; no money; counts per outcome; first 100 findings listed. | unit + integration |
| AC-AUD-06-02 | A1. No matching shipment; a parcel not delivered; missing or reversed tracking milestones. | NO_SHIPMENT, NOT_DELIVERED or UNVERIFIABLE, never compared. | unit + integration |
| AC-AUD-06-03 | A1. An accountant checks a staged import with a reference. | 201, one stored result per line for that reference, matched on the import's carrier account, events read for this shop only; masked audit row; no-store, no ETag; another reference stores its own results. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-06-04 | A1. A second request with the same reference; a BLOCKED import; another shop's, unknown and malformed ids. | 200 with the stored results unchanged; 409 IMPORT_NOT_STAGED; the same 404. | unit + integration |
| AC-AUD-06-05 | A1. A shipment outside the actor's warehouse grant; a role without the permission; no session; a missing, out-of-range or extra query parameter; a body; `%FF`. | 403 with nothing stored and no tracking read (also on replay); 403; 401; 400 VALIDATION_ERROR; 400; 404; all with meta.correlation_id. | unit + integration |
| AC-AUD-06-06 | B. Finance types a reference and checks a staged statement; the answer is 201 or 200. | The request sends only `reference_hours=N`, no body; the screen shows suspicion-only wording, counts per outcome, the listed candidates with picked up, delivered, transit, over and delivery runs, and whether it just ran or is the stored result; a truncated list says how many are not shown. An empty, zero, leading-zero, decimal or above-720 reference sends nothing. | web unit |
| AC-AUD-06-07 | B. An answer that is not the closed contract for the sent import and reference (other import, other reference, counts not summing, a verified level, missing unverified evidence, findings out of order or with broken arithmetic, extra keys). | Never decoded; shown as no answer with a retry. | web unit |
| AC-AUD-06-08 | B. 401, 403, 404, 409 IMPORT_NOT_STAGED, 409 CONFLICT, 400, 500, no answer. | expired, forbidden, not found, not staged, busy (retry), unknown (retry); fixed text only, never server text; correlation id when safe. | web unit |

## UI states

No UI in A1. Slice B (`/reconciliation/imports/{id}/late-delivery`): signed out (sign-in panel), ready (reference field and check button), invalid reference (field error, nothing sent), pending (button disabled, status line), result (suspicion banner, counts, candidate table or the no-candidate message, truncation note), forbidden (forbidden panel with correlation id), not found, not staged, busy and unknown (alert with fixed text; retry for busy and unknown).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Late-delivery candidates (this branch) | Stored per-line results for a staged import and reference, contract, AC-01…05. |
| A2 — Policy and causes | An approved delivery policy and causal exclusions; only then a verified level (D2, D3). |
| B — Screen (this branch, `feat/feat-aud-06-b`) | Late-delivery check of one staged import on screen with a typed reference, AC-06…08 (D11–D15). |

- [x] T01 — Record D1–D10 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D11–D15 and the Slice B matrix.
- [x] T06 — Implement the Slice B screen and client with web unit tests.

## Constitution check

- [x] Every query filters by the session `merchant_id`; shipments also by the import's carrier account; tracking events through their shop-scoped shipment.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] The audit row holds the reference, counts and a UUID correlation id only.
- [x] No money and no verified level on the result (D3). No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/late-delivery-rules.unit.spec.ts src/carrier-statements/late-delivery.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-06-01 | `apps/api/src/carrier-statements/late-delivery-rules.unit.spec.ts` | RED with the threshold changed to greater-or-equal: a transit of exactly the reference was LATE_SUSPECTED (1 test failed). GREEN: pass. |
| AC-AUD-06-03 | `apps/api/src/carrier-statements/late-delivery.unit.spec.ts` | RED with the shop filter removed from the tracking event query: the event query assertion failed. GREEN: pass. |
| AC-AUD-06-05 | same | RED with the shipment scope check of the first run removed: a WH-B shipment was read and stored for a WH-A accountant. GREEN: 403, nothing stored, no events read. |
| AC-AUD-06-05 | `apps/api/src/carrier-statements/late-delivery-rules.unit.spec.ts` | Review round 2 P1. RED with the URLSearchParams parser: `??reference_hours=24` was accepted as 24 (expected `UNKNOWN_PARAMETER`). GREEN with the hand-split parser: 400 for a second `?`, empty pairs, `+`, malformed escapes and repeats; non-ASCII digits are out of range. |
| AC-AUD-06-01…05 | both unit specs | GREEN: 10 of 10 pass (outcomes, unverifiable lines, view and fail-closed rows, migration outcome CHECK pinned to `LATE_OUTCOMES`, reference hours, body/path guard, first run, replay and refusals, scope). |
| AC-AUD-06-03…05 | `apps/api/src/carrier-statements/late-delivery.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1370-late-delivery-findings.txt` for the isolated gate. |
| AC-AUD-06-06…08 | `apps/web/src/tests/late-delivery-decode.test.ts`, `apps/web/src/tests/late-delivery-screen.test.tsx` | Slice B. RED with the decoder's `over_minutes = transit − reference × 60` check removed: an answer with broken arithmetic decoded (AC-AUD-06-07 failed). GREEN: 10 of 10 pass (`bun test` from `apps/web`). |

Slice B follow-up on AC-AUD-06-06. Production Chrome at 390 previously reported an Axe keyboard-scroll violation. The named findings region now receives Tab focus and scrolls with ArrowRight. Production captures at 1440 and 390 passed Axe with no page-level overflow; both interaction tests and five screen tests passed.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-06 --file docs/product-spec/work-items/FEAT-AUD-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/late-delivery-rules.unit.spec.ts src/carrier-statements/late-delivery.unit.spec.ts src/carrier-statements/late-delivery.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Claude, `7a639121`): PASS.
- Review round 2 (Codex, `8b3d5d94`): CHANGES_REQUIRED. P1: `referenceHours` passed the query to URLSearchParams, which strips a second leading `?`, so `??reference_hours=24` was accepted and could store results. Fixed: the raw query is split by hand on `&` and the first `=` with strict percent-decoding; an unknown key, empty pair, malformed escape or repeated key is 400 `VALIDATION_ERROR`, and the value must be literal ASCII digits (D2). No other query parsing exists in the module.
- Review round 3: pending.
- [ ] Record READY-to-merge time, repairs, gate time and cleanup in the PR receipt.

## Residual limitations

The reference is caller-given, not a carrier policy (D2): a carrier with a longer promised time for a route shows as LATE_SUSPECTED. Weekends, holidays and failed-attempt causes are not excluded; the delivery run count is only a hint. Results are fixed at the first run per reference; a rerun with newer tracking needs FEAT-AUD-08 runs. Only the first 100 findings are returned (D8). The scope and lookup helpers mirror the unmerged FEAT-AUD-02/04 checks; whichever lands later can share them. The HTTP + PostgreSQL suite was not executed locally.
