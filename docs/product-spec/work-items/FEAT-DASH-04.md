# FEAT-DASH-04 — Batch/COD dashboard: carrier report against bank evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-04` |
| Feature ID | `FEAT-DASH-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 126, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Slice A2 builds on the merged FEAT-COD-01 A2 bank leg (#946: `apps/api/src/cod-ledger/cod-bank-leg.ts`, FEAT-COD-01 D15–D17) over the merged FEAT-BNK-03 settlement batches and bank allocations. Builds on the merged FEAT-COD-01 A1 ledger (`apps/api/src/cod-ledger/**`: ledger state rule, non-locking actor re-read, shipment scope, canonical filter, GET body drain) and the merged `shipments`, `carrier_statements` and `statement_rows` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04; under the Operator's standing authorization) Slice B: Claude implementation and Codex integration. `CODEX` (Phase 2 negative COD difference contrast, 2026-12-07, under the Operator's standing authorization). |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong total hides missing cash or invents a shortfall; a total over another shop's or another branch's shipments leaks COD amounts; a carrier report shown as received money breaks DEC-009. |
| Allowed paths | `apps/api/src/cod-dashboard/**`, the path pattern in `apps/api/src/cod-ledger/cod-ledger-body-drain.ts`, one import and one module line in `apps/api/src/app.module.ts`, `apps/api/test-manifest/1380-cod-dashboard.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2 adds `apps/api/src/cod-ledger/cod-bank-grants.ts` (the FEAT-COD-01 carrier account grant check moved out of `cod-ledger.service.ts` so both modules share it, behaviour unchanged) and `apps/api/test-manifest/1381-cod-dashboard-a2.txt`; no migration. Slice B adds `apps/web/src/features/cod-dashboard/**`, `apps/web/src/app/reconciliation/cod-dashboard/page.tsx`, one navigation entry in `apps/web/src/components/shell/navigation.ts`, `apps/web/e2e/cod-dashboard*.ts`, `apps/web/src/tests/cod-dashboard-decode.test.ts`, in `apps/web/src/features/cod-ledger/**` the shared GET helper, request hook and page frame extracted from the ledger (behavior unchanged) plus the carrier read from the drill-down link, the ledger page `apps/web/src/app/reconciliation/cod-ledger/page.tsx` (now the shared frame), and in `apps/web/e2e/cod-ledger-harness.ts` an optional bundled entry, endpoint and mount path (the ledger specs keep their defaults). |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/feat-dash-04-cod-negative-contrast` |
| Implementation checkout | A1: `.worktrees/dash04` from main `138796bc`. B: `.worktrees/dash04b` from main `3459fa0b`. |
| Pull Request | A1: #814 (merged). A2: #984 (merged). Slice B: pending. |

## Business outcome

A shop's finance team opens one dashboard and sees, for a delivery window, how much COD carriers owe, how much carrier statements report, where reports are short, over, duplicated or missing, per carrier and per statement batch, and, as a separate leg, whether bank evidence proves the cash arrived. Until bank evidence exists the dashboard says so instead of treating a carrier report as money received. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-BAT-01 and REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-04: Batch/COD dashboard, carrier report vs bank evidence. |
| [Baseline DEC-009](../docs/00-control/BASELINE-AND-DECISIONS.md) | A carrier report alone cannot prove receipt. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BAT-01 carrier transfer and bank status are independent; BR-BNK-04 received money needs bank evidence. |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-BAT-01 carrier and bank status separately; REP-COD-01 expected, carrier reported, received. |
| [FEAT-COD-01](FEAT-COD-01.md) | Ledger state rule (D3–D5), permission (D2), fresh authorization (D6), scope (D7), errors (D8). |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors. |

## Preconditions and dependencies

FEAT-COD-01 A1 is merged and computes one ledger state per delivered COD shipment. No bank transaction or allocation table exists on main (FEAT-IMP-05, FEAT-BNK-01 are other Work Items), so A1 can state the bank leg only as "no evidence". A1 writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — One read-only aggregate.** `GET /api/v1/cod-ledger/dashboard` (`getCodDashboard`) returns totals, a count per ledger state, a block per carrier and a list of statement batches for one window. It lives beside the ledger so the ledger's filter, permission and GET body drain apply unchanged (the drain pattern gains the `/dashboard` suffix). No write, event, job or migration.
2. **D2 — Bank leg.** The bank leg is a separate block: `bank.status` and each batch's `bank_status` are `NO_EVIDENCE` and every bank amount is null, because no bank evidence is stored on main. Nothing is summed into a "received" figure from carrier data (DEC-009, BR-BNK-04). A2 fills the leg from confirmed allocations after FEAT-BNK-01; new enum values are added then.
3. **D3 — Which shipments and how they count.** Exactly the FEAT-COD-01 ledger lines (DELIVERED, `cod_amount > 0`, session shop, caller's scope) whose `delivered_at` falls in the window, each with the FEAT-COD-01 state (`ledgerState`, exact matches only, statements of this shop only). `carrier_reported_cod_vnd` and `difference_vnd` cover only shipments one statement reports (MATCHED, SHORT, OVER); a MULTIPLE_STATEMENTS shipment is never summed into totals. `awaiting_report_count` counts AWAITING_CARRIER_REPORT.
4. **D4 — Window.** `from` and `to` are inclusive Vietnam (UTC+7) calendar dates, strict `YYYY-MM-DD` with a round-trip check that accepts every real calendar date, years 0000–9999 included (built with `setUTCFullYear`, because `Date.UTC` maps years 0–99 to 1900–1999). Response dates are formatted from their UTC parts as `YYYY-MM-DD`, never by slicing `toISOString` (which expands years outside 0000–9999 to `±YYYYYY`); a date outside 0000–9999 fails closed. `to` defaults to today, `from` to the 30 days ending on `to`, clamped so it never reaches before 0000-01-01; the instant bounds handed to the database are clamped to 0000-01-01T00:00:00.000Z–9999-12-31T23:59:59.999Z, the range Prisma's DateTime filter accepts (four-digit years) and the only range a row can carry, so 0000-01-01 in Vietnam starts at 0000-01-01T00:00Z instead of −000001-12-31T17:00Z; at most 92 days; `from` after `to` or after today is refused. `carrier_code` accepts the canonical code or the shared aliases (VTP, JT_EXPRESS), then checks membership. Unknown keys are rejected as `query`. Errors name fields only, never values.
5. **D5 — Batches.** A batch is a carrier statement of the session shop with at least one exact-matched row for a dashboard shipment. Its `carrier_reported_cod_vnd` and `shipment_count` cover those shipments only, never the statement header total, which may include shipments outside the caller's scope or window. `statement_status` is the statement's stored status. The list holds the 100 most recent (newest `period_end`, then id); `batch_count` gives the full number.
6. **D6 — Fresh authorization without locks.** As FEAT-COD-01 D6, reusing `readActor`: session (status, expiry, inactivity limit), user, role and permissions are re-read with ordinary reads in the same RepeatableRead transaction as the figures. `reconciliation:run_review_audit` is required; platform sessions without a shop get 403 before any input is validated. 401 SESSION_INVALID carries `next_action: LOGIN`.
7. **D7 — Bounded reads.** Shipments are read in id-ordered chunks of 5 000 inside the snapshot, each chunk's statement amounts grouped in the database; the transaction timeout is 20 s. Money is integer VND; a sum outside the safe-integer range fails the request (500) instead of being rounded.
8. **D8 — Errors and caching.** The FEAT-COD-01 catch-all filter applies (canonical pass-through, 503 for 5xx, 500 with one class-name log). Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, never 304).

### Slice A2 decisions (Claude, 2026-12-04, Operator's standing authorization)

9. **D9 — One bank leg per shipment, from FEAT-COD-01.** Every dashboard shipment gets the FEAT-COD-01 A2 bank leg (FEAT-COD-01 D15–D17, `bankLeg` and `batchHits` reused, not copied): its FEAT-BNK-03 settlement batch on its own carrier account, judged by live confirmed allocations against the batch net. A shipment has a bank-received amount only when its status is `RECEIVED` (the batch's whole net is evidenced); it is then the COD the batch's lines report for it. Nothing is prorated from a partly paid batch and nothing comes from a carrier report (DEC-009, BR-BNK-04). The bank leg is independent of the carrier ledger state (BR-BAT-01), so a MULTIPLE_STATEMENTS or AWAITING_CARRIER_REPORT shipment can still be RECEIVED. Legs are computed per 5 000-shipment chunk inside the same RepeatableRead snapshot (D7).
10. **D10 — Carrier account grants.** As FEAT-COD-01 D16: a shipment whose carrier account lies outside the caller's carrier account grants is `RESTRICTED`, contributes no bank figure and is never counted as received. The grant check moves unchanged from `cod-ledger.service.ts` into `cod-ledger/cod-bank-grants.ts` so the ledger and the dashboard share one rule.
11. **D11 — Evidence status of a set of shipments.** `CodBankStatus` gains two values: for a set of shipments (the whole window, or one statement batch's dashboard shipments) it is `NO_EVIDENCE` when none is RECEIVED, `PARTLY_EVIDENCED` when some but not all are, and `EVIDENCED` when every one is. A shipment that is NO_TRANSFER_DUE, RESTRICTED, NOT_IN_BATCH, MULTIPLE_BATCHES, AWAITING_BANK or PARTIALLY_RECEIVED is not evidenced. The amount next to the status (`bank.received_cod_vnd`, each batch's `bank_received_vnd`) is the sum of the RECEIVED shipments' amounts and stays null under NO_EVIDENCE, as in A1, so zero is never shown as received money.
12. **D12 — Additive contract.** The `bank` block gains `received_count` and `statuses` (one `CodDashboardBankStatusCount` per `CodLedgerBankStatus`, in enum order, zero counts included, each with `shipment_count` and `expected_cod_vnd`); each batch gains `bank_received_count`. A shipment reported on two statements (MULTIPLE_STATEMENTS) appears in both batch rows, exactly as its carrier figures do, but is counted once in the `bank` block. Per-carrier bank figures are not added (later slice if the screen needs them).

Slice B decisions (Claude, 2026-12-04, standing authorization; the reviewer may challenge any of them):

13. **D13 — Screen route and entry.** The information architecture's `SCR-BATCH-01` route `/reconciliation/batches/:id` is the single-batch screen with allocation editing (FEAT-BAT-02, FEAT-BNK-01), so the dashboard is served at `/reconciliation/cod-dashboard` beside the COD ledger, with one navigation entry in the Reconciliation group gated on `reconciliation:run_review_audit`, the permission `getCodDashboard` requires. The API still decides access (403 is the forbidden state). The screen changes no data.
14. **D14 — Window and filter.** The first load sends no `from`/`to`, so the server's default window (D4) applies and its answered dates fill the date inputs. The user edits from, to and carrier and applies them together; the request carries exactly those values. A 400 shows a validation state with "reset to the default window" (fixed text, never server text). The decoded answer must echo the requested window and the normalized carrier, else it is off-contract.
15. **D15 — Carrier leg and bank leg apart.** Totals show expected, carrier-reported (only one-statement shipments, as D3), signed difference and the awaiting count; the separate bank block and each batch row show only the amount and count with bank evidence, with an explicit no-evidence label when the amount is null (DEC-009, BR-BNK-04). Batch rows show the statement's period, stored status, shipment count and reported amount; when `batch_count` exceeds the rows, the table says "100 most recent of N".
16. **D16 — Drill-down into the COD ledger.** Each carrier row and each batch row links to `/reconciliation/cod-ledger?carrier_code=<code>`; the ledger reads a canonical carrier from that parameter as its initial server filter (anything else is ignored and the ledger opens unfiltered). The parameter is read with Next's `useSearchParams` (the root layout already holds the Suspense boundary), never `window.location`, which still shows the previous address while a client-side navigation renders the new page; a later link to the ledger with another carrier replaces the filter. `listCodLedger` has no window, state or statement parameter, so the link says it opens the carrier's whole ledger; state counts link nowhere. Window, state and statement drill-down need ledger API parameters and stay deferred.
17. **D17 — Strict decoding and errors.** A 200 is used only with a non-empty `meta.correlation_id` and a closed `CodDashboard` whose figures agree: all five states in enum order, state counts and expected sums equal the totals, carriers (known codes, ascending, each with a shipment) sum to the totals, `awaiting_report_count` equals the AWAITING state count, bank status and amount agree with the evidenced counts, and status counts agree with the window totals, at most 100 batches with `batch_count` at least their number, each batch with a UUID, known carrier, real dates and at least one shipment; any safe-integer VND. Errors reuse the FEAT-COD-01 Slice B handling (D13, D14 there): the kind comes from the status line, the header id shows at once and the body's id replaces it, a 401 signs out only for the current stored token through the shared session-end store, and only 200 is an answer. To share it without a copy, the ledger's GET-and-status code and its request hook are extracted into helpers the ledger and the dashboard both call, with the ledger's behavior unchanged.

## Author boundary and scope

In scope: the aggregate endpoint, its OpenAPI operation and schemas, generated contract types, unit and HTTP + PostgreSQL tests.

Slice A2 scope: the bank leg of the totals and of each batch (D9–D12), additive contract fields, unit and HTTP + PostgreSQL tests. No migration, write, event or job.

Slice B adds the COD dashboard screen on the merged A2 operation and carrier drill-down into the COD ledger. The ledger currently accepts a carrier filter. Additional drill-down dimensions, exports and writes are separate deliverables.

## Business rules and edge cases

- The tenant comes only from the session; another shop's statement naming this shop's shipment never counts.
- A scoped reader's batch amounts include only shipments inside its scope.
- No figure labelled received is ever derived from a carrier report.

## API, event and data impact

New operation `getCodDashboard` and schemas `CodBankStatus`, `CodDashboardAmounts`, `CodDashboardCarrier`, `CodDashboardStateCount`, `CodDashboardBatch`, `CodDashboard`, `CodDashboardResponse`, exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation's contract. A2: `CodBankStatus` gains `PARTLY_EVIDENCED` and `EVIDENCED`; the `bank` block gains `received_count` and `statuses` (new schema `CodDashboardBankStatusCount`); `CodDashboardBatch` gains `bank_received_count`. No migration.

## WHERE (key files)

- `apps/api/src/cod-dashboard/cod-dashboard.controller.ts:25` — route, guards, permission, shop check, no-store response.
- `apps/api/src/cod-dashboard/cod-dashboard.service.ts:29` — snapshot read, chunked shipments, grouped statement amounts, statements.
- `apps/api/src/cod-dashboard/cod-dashboard-view.ts:56` — pure aggregate (totals, states, carriers, batches, bank leg).
- `apps/api/src/cod-dashboard/cod-dashboard-input.ts:67` — strict window and carrier filter.
- `apps/api/src/cod-ledger/cod-ledger-body-drain.ts:7` — drain pattern covers the dashboard.
- `apps/api/src/cod-dashboard/cod-dashboard-bank.ts:30` — A2: evidence status of a set of shipments (D11) and the window's bank block (D12).
- `apps/api/src/cod-dashboard/cod-dashboard.service.ts:55` — A2: per-chunk FEAT-COD-01 bank legs inside the snapshot, granted accounts only (D9, D10).
- `apps/api/src/cod-ledger/cod-bank-grants.ts:12` — A2: the carrier account grant check shared by the ledger and the dashboard (D10).
- `apps/web/src/features/cod-dashboard/cod-dashboard-api.ts` — strict decoder and request (Slice B, D10, D13).
- `apps/web/src/features/cod-dashboard/CodDashboardView.tsx`, `CodDashboardFigures.tsx` — window form, states, carrier and bank legs, batches, drill-down links (D10–D12).
- `apps/web/src/app/reconciliation/cod-dashboard/page.tsx` — the route (D9).
- `apps/web/src/features/cod-ledger/{SessionScreen.tsx,useSessionRequest.ts}`, `cod-ledger-api.ts` (`getSessionJson`, `carrierFromSearch`) — ledger code shared with the dashboard; the ledger reads its initial carrier from the link (D12, D13).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-04-01 | A1. Matched, short (plus a fuzzy row), twice-reported, awaiting, in-transit, zero-COD and out-of-window shipments. | Totals, state counts and carriers follow the ledger rule; MULTIPLE_STATEMENTS not summed; bank NO_EVIDENCE with null amount; integer VND. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-04-02 | A1. Statement batches, more than 100 of them, and another shop. | Each batch sums only its dashboard shipments, newest first, capped at 100 with the full count; another shop sees only its own figures and its statement never moves this shop's. | unit + integration |
| AC-DASH-04-03 | A1. Window and filter input; no session, no grant, a holder. | Vietnam dates, defaults, 92-day cap, strict dates, aliases; 400 naming the field without echo; 401/403 canonical; holder 200. | unit + integration |
| AC-DASH-04-04 | A1. More shipments than one chunk. | Read in id chunks inside the snapshot; none lost or repeated. | unit |
| AC-DASH-04-05 | A1. A reader scoped to one warehouse; a GET with a malformed body. | Only that warehouse's shipments and their batch amounts; body drained, 200. | unit + integration |
| AC-DASH-04-06 | A1. A revoked session. | 401 SESSION_INVALID with LOGIN; `private, no-store`, no ETag. | integration |
| AC-DASH-04-07 | A2. Window shipments in a fully allocated batch, a partly allocated batch, an unallocated batch, no batch, and a twice-reported (MULTIPLE_STATEMENTS) shipment whose batch is paid. | `bank` counts every FEAT-COD-01 bank status once; received sums only RECEIVED amounts (never prorated, never a carrier report); status PARTLY_EVIDENCED; all RECEIVED gives EVIDENCED; none gives NO_EVIDENCE with null amount. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-04-08 | A2. Statement batches whose shipments are all, some or none RECEIVED. | Each batch's `bank_status`, `bank_received_count` and `bank_received_vnd` cover only its own dashboard shipments. | unit + integration |
| AC-DASH-04-09 | A2. A caller whose carrier account grants exclude an account; another shop allocates to a batch with the same reference; more than one chunk. | Those shipments are RESTRICTED and never received; the foreign allocation changes nothing; legs are computed per chunk in the same snapshot. | unit + integration |
| AC-DASH-04-10 | B. A finance user opens the dashboard with matched, short, awaiting and twice-reported shipments over two carriers and two batches. | Server default window shown in the date inputs; totals, state counts, carrier and batch tables in VND with signed difference; a separate bank block and bank column showing only bank-evidenced amounts, with missing evidence clearly labelled; "100 most recent of N" when capped. | unit (decoder) + e2e, browser with stubbed API |
| AC-DASH-04-11 | B. The user applies a window and a carrier, then follows a carrier row's and a batch row's ledger link. | The request carries exactly from, to and carrier; the ledger opens with that carrier as its server filter; an unknown carrier parameter is ignored. | unit + e2e, browser with stubbed API |
| AC-DASH-04-12 | B. The API answers 400, 401, 403, 503, an answer whose figures disagree, or an answer for another window. | Validation with reset, sign-in with the 401 id, dedicated forbidden, retryable error with no partial figures; server text never shown. | unit (decoder) + e2e, browser with stubbed API |

## UI states

No UI in A1. Slice B (`/reconciliation/cod-dashboard`) covers loading, empty window (no delivered COD shipment), data (totals, separate bank block, states, carriers, batches with a bank column and the capped note), validation with reset, forbidden, session expired, stale-tab session and retryable error with correlation id.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Carrier leg aggregate (merged, #814) | Read API, contract, AC-01…06. About 330 production lines plus the contract. |
| A2 — Bank leg (merged, #984) | Bank-evidenced amounts and statuses per batch and in totals from the FEAT-COD-01 A2 bank leg (D9–D12). AC-07…09. |
| B — Screen | Dashboard view over A2 bank evidence with drill-down to the COD ledger, AC-10…12. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D9–D12 and AC-07…09; unit rows GREEN; HTTP + PostgreSQL rows written for the isolated gate.
- [x] T06 — Integrate the Slice B UI and strict decoder with the merged A2 contract.
- [ ] T07 — Hosted application gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no figure claims money received without bank evidence; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/cod-dashboard/cod-dashboard.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-04-01 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | RED with MULTIPLE_STATEMENTS shipments summed into the reported total: reported 710 000 and difference +10 000 instead of 510 000 and −90 000. GREEN: pass. |
| AC-DASH-04-05 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | RED with the drain pattern from main: the dashboard path passed through undrained (0 drained, 3 passed). GREEN: pass. |
| AC-DASH-04-02…04 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | GREEN: pass. |
| AC-DASH-04-03 (round 1 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (years 0000–0099 round-trip) | RED with `Date.UTC`: `from=0099-06-01&to=0099-06-02` gave 400 INVALID_DATE on both fields. GREEN with `setUTCFullYear`: 6/6 pass. |
| AC-DASH-04-03 (round 2 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (default window clamped at 0000-01-01) | RED with the unclamped default and `toISOString().slice(0, 10)`: `to=0000-01-01` without `from` gave `from: "-000001-12"`. GREEN with the clamp and `isoDay`: 7/7 pass. |
| AC-DASH-04-03 (round 3 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (Prisma `delivered_at` filter for `to=0000-01-01` and `to=9999-12-31`) | RED with the unclamped instants: the `findMany` where-filter carried `gte: -000001-12-31T17:00:00.000Z`, which Prisma rejects. GREEN with the clamp to 0000-01-01T00:00Z–9999-12-31T23:59:59.999Z: 8/8 pass. |
| AC-DASH-04-07…09 | `apps/api/src/cod-dashboard/cod-dashboard-a2.unit.spec.ts` (`bun test` from `apps/api`) | GREEN: 3 pass; the A1 unit file (with bank legs on its fixtures) 8 pass and the FEAT-COD-01 unit files unchanged and passing after the grant check moved to `cod-bank-grants.ts`. |
| AC-DASH-04-07…09 | `apps/api/src/cod-dashboard/cod-dashboard-bank.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1381-cod-dashboard-a2.txt` in the isolated gate. |
| AC-DASH-04-01…06 | `apps/api/src/cod-dashboard/cod-dashboard.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1380-cod-dashboard.txt` in the isolated gate. |
| AC-DASH-04-10…12 (Slice B) | `apps/web/src/tests/cod-dashboard-decode.test.ts` (`bun test`, from `apps/web`) | RED with the D13 consistency check removed from `decodeDashboard`: the AC-09 "figures that disagree" test fails (carriers off the totals decode). RED with the carrier echo check removed: the AC-09 window/carrier test and the AC-08 request test fail. GREEN: 6 pass; the FEAT-COD-01 unit file still 9 pass; all 48 web unit files pass. |
| AC-DASH-04-10…12 (Slice B) | `apps/web/e2e/cod-dashboard.interactions.spec.ts` | Written, type-checked and linted; not run locally (no Playwright by local rule). Runs in the interaction suite in CI. Each step waits for the previous answer on screen before acting or reading the recorded query. |
| AC-DASH-04-08 (Slice B, author self-review) | `apps/web/src/features/cod-ledger/useCodLedger.ts` | Found before review: the first writer read the drill-down carrier from `window.location.search` in a state initializer, which during a Next client-side `Link` navigation still holds the dashboard's address, so the filter would be lost. Replaced by `useSearchParams` plus a follow-the-link state update. Not reproducible in the stubbed harness (it mounts at the link's address), so the evidence is the code path; web typecheck, lint and 48 unit files pass. |

### Phase 2 COD negative difference contrast receipt (2026-12-07)

AC-DASH-04-10 and AC-DASH-04-11 on `/reconciliation/cod-dashboard`. The compiled RED candidate `c19eebcebe79b3954337bba6d1713212dd66b957` uses the same dashboard code, shared Money component and global tokens as baseline `c6faca6cc5a8dc9840c0b9547ab8c654dddbd1ff`. Axe reported `color-contrast` for a carrier's negative difference at 1440 × 900 and 390 × 844.

Both compiled GREEN cases passed. The negative total and carrier difference compute to the existing semantic risk text color `rgb(185, 28, 28)`. A second window with a positive difference uses the neutral confirmed text color for the total and carrier row, and the zero difference remains neutral in both windows. Signed integer VND, partial bank evidence and Enter on the carrier link were exercised. Both widths produced zero Axe violations, unexpected browser errors or document overflow.

The registered interaction suite passed 9/9 and the decoder unit suite passed 7/7. Production build, native web typecheck, scoped Oxlint and Biome, and UI audit passed. The ops archive `shots/20261207-phase2-cod-dashboard-contrast-green` contains the exact one-worker synthetic loopback fixture and four visually inspected screenshots.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-04 --file docs/product-spec/work-items/FEAT-DASH-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/cod-dashboard/cod-dashboard.unit.spec.ts src/cod-dashboard/cod-dashboard.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (Codex, merge head `3371062f`): CHANGES_REQUIRED. P1: valid dates in years 0000–0099 were rejected as INVALID_DATE because `Date.UTC` maps years 0–99 to 1900–1999. Fixed in `cod-dashboard-input.ts` with `setUTCFullYear`; no other `Date.UTC` or two-digit-year construction in the module (`toISOString` pads years 0000–9999).
- Round 2 (Codex, head `cfa8bb20`): CHANGES_REQUIRED. P1: `to=0000-01-01` without `from` crossed into year −1 and slicing `toISOString` returned `from: "-000001-12"`, off D4 and OpenAPI `format: date`. Fixed in `cod-dashboard-input.ts`: the default `from` is clamped at 0000-01-01 and every response date (window and statement periods in `cod-dashboard-view.ts`) goes through `isoDay`, which formats from UTC parts and fails closed outside 0000–9999.
- Round 3 (Codex, head `69e07c06`): CHANGES_REQUIRED. P1: `to=0000-01-01` produced `start = -000001-12-31T17:00:00.000Z`, which the service passed to Prisma's `DateTime` filter; Prisma requires a four-digit year, so the request failed. Fixed in `cod-dashboard-input.ts`: `start` and `end` are clamped to 0000-01-01T00:00:00.000Z–9999-12-31T23:59:59.999Z (no row can lie outside it). They are the only Dates the module passes to Prisma (statements are read by id). The new unit test asserts the real `findMany` where-filter.
- Round 4: pending.

## Residual limitations

Since A2 the bank leg shows what confirmed allocations prove; a shipment in a partly paid batch shows no received amount until the batch is fully evidenced, and per-carrier bank figures are not given. Batch rows carry the statement's stored processing status, not a carrier transfer status (FEAT-BAT-02). The HTTP + PostgreSQL suite was not executed locally.

## Carrier filter and URL verification

The 08/12 UI cross-check found that choosing a carrier on `/reconciliation/cod-dashboard` sent no request until "Xem số liệu" was pressed, and that the window and carrier were lost on reload, Back and Forward. Choosing a carrier now applies at once through the existing `carrier_code` parameter of `GET /api/v1/cod-ledger/dashboard` (server-side filter) over the last applied window; dates typed but not submitted stay in the inputs as a draft until "Xem số liệu". Review round 1 (Codex, `651e59cdf`, two P1s): the carrier choice applied the draft dates, and a filter answered only after "Thử lại" was never written to the URL because the pending entry was keyed by the failed query object; it is now keyed by the filters' URL form. An answered query is written to the URL as `from`, `to` and `carrier_code`, unrelated parameters are kept, invalid dates and unknown carriers open as empty, Back/Forward restore the query, and "Xóa bộ lọc" appears while any filter is set. `apps/web/e2e/cod-dashboard.interactions.spec.ts` covers the carrier choice, the kept draft dates, a retried filter surviving a reload, Back/Forward, clearing and opening a filtered URL with invalid and unrelated parameters (CI Chromium); `apps/web/src/tests/cod-dashboard-decode.test.ts` covers the URL reader and writer (8 pass). Web typecheck and targeted lint/format passed locally.

## Dashboard visual follow-up (2026-12-10)

- **Decision (D14–D17).** Show the four carrier totals for every answered window and keep the bank step evidence-only. Aggregate tiles stay read-only. Batch status filters count the returned statements, including when the recent list is capped. Known states use Vietnamese labels. An unknown status can show a short code in muted mono below its label. Error and session reference IDs remain accessible under “Chi tiết kỹ thuật”.
- **Allowed paths.** Slice B plus the opt-in draft control and submit support in `apps/web/src/components/ui/FilterBar.tsx` and reference disclosure in `apps/web/src/components/notifications/StatePanels.tsx`. The dashboard opts into these through its existing view and session frame.
- **AC-DASH-04-10…12.** RED on the baseline: the empty window had no totals and a batch displayed `RECONCILED`. GREEN: 18 Chromium interactions, including applied chips, draft dates, bank evidence, error recovery and ledger links. At 1440 and 390 px the styled dashboard fits without horizontal overflow and passes axe. Desktop fixture cells use at most two text lines and mobile rows stack.
