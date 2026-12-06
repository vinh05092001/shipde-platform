# FEAT-MIS-02 — Re-evaluate missing-statement states when time, data or policy change, without losing history

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MIS-02` |
| Feature ID | `FEAT-MIS-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 107, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 (#828, merged) builds on FEAT-MIS-01 A1 (#810, merged). A2 uses FEAT-SET-01 A3 (#899, merged: effective version resolver and loader) and the FEAT-MIS-01 A2 statement-line rule (#940, merged: D10 there). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04), `CODEX` (Slice A3a + Slice B handoff, 2026-12-06), `GEMINI` (Slice B completion + Slice A3b4, 2026-12-06) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A lost or rewritten entry hides when a waybill became overdue and why; an entry recorded for the wrong shop leaks one shop's settlement state to another. A1 uses an append-only table. A3a exposes a private read route. Slice B renders the timeline strictly bound to the selected waybill and active session. |
| Allowed paths | `apps/api/src/missing-statements/missing-statement-reevaluation*`, `apps/api/src/missing-statements/missing-statement-history*`, `apps/api/src/missing-statements/missing-statement-sweep*` (A2), `apps/api/src/app.module.ts` (A2, one module import), `prisma/schema.prisma`, `prisma/migrations/20261205080000_feat_mis_02_missing_statement_evaluations/`, `apps/api/test-manifest/1420-missing-statement-reevaluation.txt`, `apps/api/test-manifest/1421-missing-statement-sweep.txt` (A2), `apps/api/src/missing-statements/missing-statement-list.controller.ts`, `apps/api/src/missing-statements/missing-statement-list.service.ts`, `apps/api/src/missing-statements/missing-statement-list.service.unit.spec.ts`, `apps/api/src/missing-statements/missing-statement-list.integration.spec.ts`, `apps/api/src/missing-statements/missing-statement-body-drain.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/index.ts`, `packages/contracts/src/openapi.ts` (A3a), `apps/web/src/features/missing-statements/api.ts`, `apps/web/src/features/missing-statements/labels.ts`, `apps/web/src/features/missing-statements/MissingStatementsPanel.tsx`, `apps/web/src/features/missing-statements/MissingStatementsTable.tsx`, `apps/web/src/features/missing-statements/MissingStatementHistorySheet.tsx`, `apps/web/src/tests/missing-statement-history.test.ts`, `apps/web/e2e/missing-statement-history.interactions.spec.ts`, `apps/web/e2e/missing-statements-harness.ts`, `apps/web/e2e/openapi-response.ts` (Slice B); `prisma/migrations/20261207004000_feat_mis_02_delivery_exit/`, `apps/api/src/missing-statements/missing-statement-list.repository.ts`, `apps/api/src/missing-statements/missing-statement-list.unit.spec.ts` (A3b3), `apps/api/src/settlement-policies/settlement-policy-review.service.ts` and `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts` (A3b1); `apps/api/src/manual-matching/manual-match.service.ts` and `apps/api/src/manual-matching/manual-match.supertest.spec.ts` (A3b5), `apps/api/src/carrier-statements/statement-promotion.service.ts`, `apps/api/src/carrier-statements/statement-promotion.unit.spec.ts`, `apps/api/src/carrier-statements/carrier-statements.supertest.spec.ts` (A3b2), this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, review of the exact implementation head |
| Branch | `feat/feat-mis-02-a3b5-manual-match` |
| Implementation checkout | A1 (branch `feat/feat-mis-02-a1`, merged #828): `.worktrees/mis02` from `feat/feat-mis-01-a1` `6c742ba5`. A2: `.worktrees/mis02a2` from `origin/main` `0d0176e9`. A3a: `.worktrees/20261206-mis02a3a-delivery`. Slice B: `.worktrees/20261206-mis02b-delivery` (based on `e057dcc4a`). |
| Pull Request | A1 #828 (merged), A2 #1017 (merged), A3a #1129 (`b7473574b`, merged), Slice B #1146 (merged), A3b1 #1144 (merged), A3b2 #1151 (merged), A3b3 #1148 (merged), A3b5 #1153. |
; `apps/api/src/waybill-matching/statement-match.service.ts`, `apps/api/src/waybill-matching/statement-match.unit.spec.ts`, `apps/api/src/waybill-matching/statement-source-order.unit.spec.ts`, `apps/api/src/waybill-matching/statement-match.supertest.spec.ts` (A3b4), `apps/api/src/carrier-statements/statement-promotion.service.ts`, `apps/api/src/carrier-statements/statement-promotion.unit.spec.ts`, `apps/api/src/carrier-statements/carrier-statements.supertest.spec.ts` (A3b2), this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, review of the exact implementation head |
| Branch | `feat/feat-mis-02-a3b4-auto-match` |
| Implementation checkout | A1 (branch `feat/feat-mis-02-a1`, merged #828): `.worktrees/mis02` from `feat/feat-mis-01-a1` `6c742ba5`. A2: `.worktrees/mis02a2` from `origin/main` `0d0176e9`. A3a: `.worktrees/20261206-mis02a3a-delivery`. Slice B: `.worktrees/20261206-mis02b-delivery` (based on `e057dcc4a`). A3b4: `.worktrees/20261206-mis02a3b-auto-match` (from `origin/main` `1d29e43c4`). |
| Pull Request | A1 #828 (merged), A2 #1017 (merged), A3a #1129 (`b7473574b`, merged), Slice B #1146 (`93387f919`, merged), A3b1 #1144 (`1d29e43c4`, merged), A3b2 #1151 (merged), A3b3 #1148 (merged), A3b4 #1155, A3b5 #1153 (merged). |

## Business outcome

When the clock passes a milestone, a carrier statement line or delivery time arrives, the exclusion verdict changes, or a new settlement policy version takes effect, a shop's finance team sees the waybill's new missing-statement state, and can still see every earlier state, when it held, from which facts and policy version it was computed, and what caused each change. An overdue alert can therefore be explained and audited after it clears (E2E-08). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01 Audit results](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MIS-02 "Time/data/policy changes recompute without losing history". |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Missing statement classification table and BR-MIS-01; the six states come from FEAT-MIS-01 unchanged. |
| [End-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md) | PR-05 step 9: classify source-only orders into six missing states. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | E2E-08 Missing COD: progresses through A/B/C, overdue suspicion, no early false alert. |
| FEAT-MIS-01 Work Item D1–D7 | `classifyMissingStatement` and `predictMilestones`, reused as is. |

## Preconditions and dependencies

FEAT-MIS-01 A1 supplies the classifier. Settlement policy storage (FEAT-SET-01) and the account-level exclusion verdict (FEAT-SET-02) are not on main, so the caller passes the effective terms and the verdict, exactly as the classifier takes them.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions on 2026-12-03 under the Operator's standing authorization; each may be overridden in review.

1. **D1 — A1 is the re-evaluation engine and its history store, without a route.** No settlement policy exists on main to drive a scheduler, so A1 ships `decideReevaluation` (pure), `reevaluateMissingStatement` and `missingStatementHistory` (PostgreSQL). A2 adds the scheduled sweep and triggers on statement import and policy approval; the list and history routes with OpenAPI follow FEAT-MIS-01 A2.
2. **D2 — Append on change only.** A new entry is appended when the result (state, reason code, milestones, policy version) or any input fact (delivery time, statement line present, exclusion verdict) differs from the latest entry. A run that changes nothing appends nothing, so a daily sweep does not grow the table. This also holds after `STATEMENT_RECEIVED`: a delivery time, exclusion verdict or policy version that changes while the line stays present is a new entry (`DATA` or `POLICY`); the outcome alone never short-circuits the comparison (review round 1).
3. **D3 — Causes.** Each entry lists its causes: `INITIAL` for the first; `DATA` when the delivery time, statement line or exclusion verdict changed; `POLICY` when the policy version id changed; `TIME` when the new facts classify differently at the previous entry's instant than now. Several causes can apply at once. Approved policy versions are immutable (FEAT-SET-01), so a different result from identical facts is recorded as `POLICY`.
4. **D4 — Statement line arrival.** A tracked waybill whose statement line arrives gets a `STATEMENT_RECEIVED` entry: it leaves the missing population and its last missing state stays in history. It is a history outcome, not a seventh classification state. An untracked waybill that already has a line is not recorded. A line that disappears again (reversal) re-enters with a `DATA` entry.
5. **D5 — Out-of-order runs.** A run whose clock is older than the latest entry is `STALE` and appends nothing, so history stays in time order. Equal instants are allowed.
6. **D6 — Fail closed.** A missing delivery time or a broken policy gives `DATA_INCOMPLETE` with its reason code as a normal entry (FEAT-MIS-01 D7). An invalid clock, non-boolean flags, a malformed previous entry, ids that are not UUIDs, or a policy version id over 128 characters throw `TypeError` before anything is written.
7. **D7 — Append-only storage.** `missing_statement_evaluations` has one row per entry with a unique `(merchant_id, shipment_id, sequence)`, a composite foreign key to `shipments(merchant_id, id)` (new unique index on that pair) so a row cannot point at another shop's shipment, CHECKs for the closed outcome, reason and cause lists and the shape of each outcome, and a trigger that rejects every UPDATE. Delete is left to the shipment and merchant cascade.
8. **D8 — Concurrency and tenancy.** `reevaluateMissingStatement` runs in READ COMMITTED: it locks the shipment row of that merchant (`FOR NO KEY UPDATE`, scoped by `merchant_id` and `id`), then reads the latest entry, so it sees what a concurrent run committed while it waited; the unique sequence is the backstop. A shipment of another merchant is `NOT_FOUND` and nothing is written. The delivery time is read from the locked shipment, never from the caller.

9. **D9 — A2 is a scheduled sweep in the API process.** `MissingStatementSweepMaintenance` runs a pass every 5 minutes (timer `unref`, a pass still running skips the next tick, as FEAT-CLM-04 D12 and FEAT-CAR-07 do). Because the sweep recomputes every candidate from stored facts, a statement line that matching recorded, a newly approved policy version or a passed milestone reaches the history within one interval without a per-event hook; the import and approval triggers that only shorten that delay move to A3.
10. **D10 — Candidates.** A waybill is a candidate when its shipment is `DELIVERED` and either it has no statement line (FEAT-MIS-01 D10: no `MATCHED` waybill match result and no `LINKED` manual link in the same shop), or its latest history entry is a missing state (not `STATEMENT_RECEIVED`), so the line's arrival is recorded once and a received waybill is not re-read on every pass. Candidates are read in `(merchant_id, shipment_id)` order with a keyset cursor, at most 200 per batch and 10 batches per pass; the cursor wraps to the start when a batch comes back short, so every candidate is visited in turn however many shops exist.
11. **D11 — Facts per candidate.** The clock is read once per pass, before any fact. The approved settlement policy versions are loaded per shop for the batch's carrier accounts (FEAT-SET-01 A3 loader, inside that shop only) and the version in force on the Asia/Ho_Chi_Minh delivery date is resolved per waybill (FEAT-SET-01 D13). No version gives `NO_SETTLEMENT_POLICY`; two versions in force give `DATA_INCOMPLETE` `INVALID_SETTLEMENT_POLICY` with no version id, as the FEAT-MIS-01 list shows it. `valid_exclusion` is false until FEAT-SET-02 records an account-level verdict (FEAT-MIS-01 D12). The delivery time is read under the row lock by the A1 store (D8).
12. **D12 — One waybill never blocks the others.** Each candidate is re-evaluated in its own A1 transaction; a failure is counted and the pass continues. The pass logs counts and, on failure, only the error class (driver messages can echo arguments). A sweep can be narrowed to one shop and optionally one carrier account (`scope`), which the PostgreSQL spec uses and the A3 triggers will use.

13. **D13 — Shop-scoped, paginated waybill history.** Reuse the missing-statement list grants and scope. Check the current session, audit permission, shop, shipment scope and carrier account before reading entries. A missing or out-of-scope waybill returns the same 404. Return up to 50 immutable entries newest first, with an exclusive `before_sequence` cursor and private no-store caching.
14. **D14 — SCR-AUD-01 waybill timeline sheet (Slice B).** Attach a `"Xem lịch sử"` action per row on `MissingStatementsTable` (in column 1 for immediate 390px mobile reachability) opening the shared `Sheet` modal (`variant="command"`, scrollable keyboard-focusable region). Consume `GET /api/v1/missing-statements/{shipment_id}/history` via `@shipde/contracts` in the same session context as `MissingStatementsPage`: strictly reject any response whose `shipment_id` differs from the selected waybill or violates descending `sequence`/`next_before_sequence` monotonicity, abort and reset cursor/items on waybill or session changes, clear previously shown entries immediately on 401/403/404 status lines, preserve newer-tab sessions on stale-tab 401, keep loaded entries on retryable 503/network older-page errors, and never display raw server error text.

15. **D15 — A3b1 policy approval trigger.** After the policy approval and audit commit, start one bounded sweep for the approved merchant and carrier account. The scheduled sweep retries failures and handles candidates beyond the first 200.
16. **D-A3b4 — Automatic statement waybill match trigger.** `StatementMatchService` matches lines against `shipments` of a single `(merchant_id, carrier_account_id)` (no settlement period exists on staged imports or `waybill_match_results`) and writes `waybill_match_results` rows that `sweepMissingStatements` reads when `status = 'MATCHED'` (both `PRIMARY_EXACT` and `SECONDARY_EXACT`). After the RepeatableRead transaction commits outside the retry loop, if `result.created && result.data.counts.MATCHED > 0`, start one bounded `sweepMissingStatementsAfterCommit(this.db, { merchant_id: actor.merchantId, carrier_account_id: result.data.carrier_account_id })`. Stored replays (`created: false`), rollbacks/failed retries, and committed runs with zero persisted `MATCHED` rows do not sweep. Sweep failures follow the A3b1 error policy: caught and logged without sensitive data, preserving the API outcome.

16. **D16 — A3b2 statement promotion trigger.** A newly committed promotion starts one bounded A2 sweep for the merchant and carrier account from the scope-checked import. An idempotent replay or failed promotion starts no sweep.

## Author boundary and scope

In scope: re-evaluation decision, the history table and migration, the store functions, unit and PostgreSQL tests, the test manifest entry.

A2 in scope: the candidate query, the sweep pass with per-shop policy resolution, the maintenance timer and its module, unit and PostgreSQL tests, test manifest 1421.

A3a in scope: the guarded history read, generated OpenAPI contract, stable pagination and HTTP/PostgreSQL tests.

Slice B in scope: SCR-AUD-01 waybill evaluation timeline sheet on `/reconciliation/missing-statements`, strict history contract decoder, keyboard/mobile/axe accessibility, unit tests, Chromium interaction specs and production Next visual captures at `1440×900` and `390×844`.

**A3b5 manual match trigger.** After a new link or unlink and its audit commit, re-evaluate the affected shipment in its merchant and carrier account. Read both automatic and manual line facts from storage. A replay or failed write does not start a sweep. The scheduled sweep covers failed evaluations.

A3b1 in scope: scoped re-evaluation after policy approval commits.

A3b2 in scope: statement promotion-triggered scoped evaluation after transaction commit.

A3b3 in scope: `prisma/migrations/20261207004000_feat_mis_02_delivery_exit/`, `apps/api/src/missing-statements/missing-statement-list.{repository,unit.spec}.ts`, the existing history and sweep code and tests, and the history OpenAPI and timeline display.

Out of scope: exclusion verdicts (FEAT-SET-02) and retention.

A3b4 in scope: scoped re-evaluation via `sweepMissingStatementsAfterCommit` after committed automatic statement waybill matching persists at least one `MATCHED` row (`AC-MIS-02-21`).

Out of scope for A3b4: shipment delivery exits (#1148), manual matching (#1153), exclusion verdicts (FEAT-SET-02), and retention.

## Business rules and edge cases

- The clock alone moves a waybill through NOT_ELIGIBLE, ELIGIBLE_WAITING_BATCH, BATCH_CLOSED_WAITING_TRANSFER and OVERDUE_MISSING_COD_SUSPECTED, one `TIME` entry each.
- A new policy version with a longer lag can move an overdue waybill back to BATCH_CLOSED_WAITING_TRANSFER; the overdue entry stays.
- A changed exclusion verdict before B leaves the state unchanged but is still recorded (`DATA`).
- A corrected delivery time or exclusion verdict while the statement line stays present is recorded as a `STATEMENT_RECEIVED` entry with `DATA`; a new policy version there with `POLICY`.
- History rows carry no money amount, PII or free text: outcomes, reason codes, instants, booleans and the policy version id.

## API, event and data impact

No route, contract, event or job in A1. A2 adds an in-process maintenance timer (no route, contract or event); exports `readSweepCandidates`, `sweepMissingStatements` and `SWEEP_BATCH_LIMIT` from `missing-statement-sweep.ts` and `MissingStatementSweepMaintenance` from `missing-statement-sweep.maintenance.ts`. New table `missing_statement_evaluations` and unique index `shipments_merchant_id_id_key` (migration `20261205080000_feat_mis_02_missing_statement_evaluations`, additive). Exports `decideReevaluation`, `EVALUATION_OUTCOMES`, `REEVALUATION_CAUSES` and `EvaluationEntry` from `missing-statement-reevaluation.ts`; `reevaluateMissingStatement(db, request)` and `missingStatementHistory(db, merchantId, shipmentId)` from `missing-statement-history.ts`.

A3a adds `GET /api/v1/missing-statements/{shipment_id}/history` with optional `before_sequence`. Returns `shipment_id`, `items` and `next_before_sequence` under `data`. Reuses the existing tenant-pinned sequence index and makes no data changes.

A3b3 records `SHIPMENT_NOT_DELIVERED` with cause `DATA` after an event batch leaves a tracked shipment outside `DELIVERED`, or after the recorded status exits when there is no authoritative tracking event. It uses the same latest event order as tracking (occurrence, receipt and id) and the same scoped shipment lock as re-evaluation. It preserves the previous policy, statement and exclusion facts on the exit entry, without milestones or a missing-data reason. The current list and sweep resolve the same status. The sweep reconciles old exits, while a newly delivered shipment can re-enter normal evaluation with cause `DATA`. The six current classification states need no new value.

## WHERE (key files)

- `apps/api/src/missing-statements/missing-statement-reevaluation.ts:94` — append, stale and cause rules (D2–D5).
- `apps/api/src/missing-statements/missing-statement-history.ts:71` — lock, read latest, append (D8).
- `prisma/migrations/20261205080000_feat_mis_02_missing_statement_evaluations/migration.sql` — constraints and append-only trigger (D7).
- `apps/api/src/missing-statements/missing-statement-sweep.ts` — candidates, policy resolution and the pass (D10–D12).
- `apps/api/src/missing-statements/missing-statement-sweep.maintenance.ts` — the 5-minute timer and cursor (D9).
- `apps/web/src/features/missing-statements/api.ts` — strict `decodeHistory` and `fetchMissingStatementHistory` (D14).
- `apps/web/src/features/missing-statements/MissingStatementHistorySheet.tsx` — SCR-AUD-01 timeline modal with states, facts, milestones and cursor paging (D14).
- `apps/web/src/features/missing-statements/MissingStatementsPanel.tsx` & `MissingStatementsTable.tsx` — table trigger, selection lifecycle and reload wiring (D14).
- `apps/api/src/waybill-matching/statement-match.service.ts` — post-commit `sweepMissingStatementsAfterCommit` hook for committed automatic statement waybill matches with persisted `MATCHED` rows (D-A3b4).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MIS-02-01 | A1. Same facts, clock before A, at A, B and C, and repeated. | One entry per state change with cause TIME, sequence 1–4; repeats append nothing; milestones stored. | unit |
| AC-MIS-02-02 | A1. Overdue waybill, new policy version with a longer lag; a broken replacement policy. | New POLICY entry BATCH_CLOSED_WAITING_TRANSFER under the new version, old entry kept; broken policy gives DATA_INCOMPLETE. | unit |
| AC-MIS-02-03 | A1. Delivery time arrives, exclusion verdict changes, statement line arrives and leaves; time and data at once. | DATA entries incl. STATEMENT_RECEIVED; unchanged line run appends nothing; an exclusion before B recorded; TIME+DATA together. | unit |
| AC-MIS-02-04 | A1. Untracked waybill with a line; older clock; same clock; invalid clock or previous entry. | UNCHANGED, STALE, UNCHANGED; TypeError. | unit |
| AC-MIS-02-05 | A1. PostgreSQL: data, time and policy changes on one shipment; UPDATE attempt; invalid outcome insert. | Four rows in order with causes; delivery time read from the shipment; UPDATE and invalid insert rejected; earlier rows unchanged. | integration |
| AC-MIS-02-06 | A1. PostgreSQL: another shop's merchant id; a cross-shop row insert; a bad id; four concurrent runs. | NOT_FOUND and no row; empty history; FK rejects; TypeError; exactly one APPENDED, one row. | integration |
| AC-MIS-02-07 | A2. A pass over candidates with a version in force, none, two in force; the same pass repeated; a later pass after milestone A. | INITIAL entries with the version, NO_SETTLEMENT_POLICY, INVALID_SETTLEMENT_POLICY without version; the repeat appends nothing; the later pass appends TIME. Policies are loaded per shop for that shop's accounts only. | unit |
| AC-MIS-02-08 | A2. Candidate query and statement line. | Only DELIVERED waybills; no MATCHED result and no LINKED link, or a latest entry that is still a missing state; keyset after the cursor; shop and account scope bind. A tracked waybill whose line arrived gets STATEMENT_RECEIVED once. | unit |
| AC-MIS-02-09 | A2. One candidate fails; batches and the cursor; overlapping ticks. | The failure is counted and the others are appended; a full batch moves the cursor, a short one wraps it; a tick while a pass runs does nothing; a failed pass logs the error class only. | unit |
| AC-MIS-02-10 | A2. PostgreSQL: one shop with an unmatched, a matched and a tracked-then-matched waybill, another shop untouched. | Entries for the unmatched one, STATEMENT_RECEIVED for the tracked one, none for the matched one and none in the other shop; a second pass appends nothing. | integration |
| AC-MIS-02-11 | A3a. Read a permitted waybill with 53 entries, append one between requests, then read the older page and a permitted waybill with no entries. | Pages cover 53–4 then 3–1 exactly once. An empty history is 200 with no cursor. | HTTP and PostgreSQL |
| AC-MIS-02-12 | A3a. Read foreign or carrier-denied waybills, request an invalid cursor, and send an If-None-Match header. | Same 404 for invisible and missing rows; 400 for malformed cursor; authorized data is private, no-store and never 304. | Unit, HTTP and PostgreSQL |
| AC-MIS-02-13 | B. Open history for a waybill when the first 200 payload carries another `shipment_id`, then retry with the requested waybill; check facts, milestones, axe and Escape focus return. | Mismatched `shipment_id` is rejected as unknown error with correlation ID and zero rows rendered; retry renders newest-first entries with badges, causes, facts and milestones; 0 axe violations; Escape restores focus to trigger. | Unit + Chromium interaction + AxeBuilder |
| AC-MIS-02-14 | B. Page through >50 entries with a transient 503 on older page, retry same `before_sequence`, then switch to another waybill while an older-page read is in flight. | 503 preserves the 50 displayed entries and retries the same cursor to append all 52; switching waybills aborts the in-flight request, resets cursor to null and shows the empty state without late-reply pollution. | Unit + Chromium interaction |
| AC-MIS-02-15 | B. Receive 403 on an older page and 404 on a waybill read. | Prior displayed history is cleared on the status line; dedicated 403/404 copy with correlation ID is shown without echoing server text; 404 offers "Đóng và tải lại danh sách" recovery. | Unit + Chromium interaction |
| AC-MIS-02-16 | B. Receive 401 for the active stored session, 401 when another tab replaced `shipde_token`, and switch session while a history request is in flight. | Active-session 401 signs out and clears token; stale-tab 401 keeps the newer token and shows expired alert; session change closes sheet and aborts in-flight read. | Unit + Chromium interaction |
| AC-MIS-02-17 | B. Operate via keyboard (Enter, Tab/Shift+Tab focus loop, Escape) and inspect Desktop `1440×900` & Mobile `390×844` on compiled CSS and production `next build`. | Focus loops cleanly inside dialog, scrollable region is keyboard-accessible, 0px horizontal overflow, 0 axe violations, and real rendered captures verified at 1440 and 390. | Chromium interaction + AxeBuilder + prod Next visual captures |
| AC-MIS-02-18 | A3b1. Commit a policy approval for one merchant and carrier account. | Start one scoped sweep after commit. A rejected or failed approval does not start a sweep. | Unit and PostgreSQL |
| AC-MIS-02-19 | A3b2. Promote a staged carrier statement. | The sweep starts after commit for the resolved merchant and account. A replay starts no new sweep. | unit and native PostgreSQL/Nest |
| AC-MIS-02-20 | A3b3. A tracked waybill gets an older out-of-order return scan, then a canonical return scan, then a new delivery. Also cover the recorded status fallback and an untracked or foreign-shop waybill. | An older scan and repeats produce no extra exit. A canonical exit appends once, removes the waybill from the current list and retains its history. Re-delivery can appear in the list and timeline, where the exit stays visible without milestones. | Native PostgreSQL, unit, serial Chromium and desktop/mobile captures |
| AC-MIS-02-21 | A3b4. Commit an automatic statement waybill match (primary or secondary) with >= 1 persisted `MATCHED` row for one merchant and carrier account; also test stored replay, retry/rollback, zero `MATCHED` rows and sweep failure. | Start one scoped `sweepMissingStatementsAfterCommit` after commit for `(merchant_id, carrier_account_id)` so tracked waybills record `STATEMENT_RECEIVED` (`DATA`); no sweep on stored replay, rollback, lost race or zero `MATCHED` rows; sweep failure preserves API outcome and logs no sensitive data. | Unit and PostgreSQL |
| AC-MIS-02-22 | A3b5. Commit a manual link and then unlink its last active statement line. | The tracked waybill becomes STATEMENT_RECEIVED, then returns to the correct missing state. Same-account neighbours and replays do not change history. | Native PostgreSQL authenticated HTTP |

## UI states

SCR-AUD-01 (`/reconciliation/missing-statements`, Slice B) displays the append-only evaluation timeline for a selected waybill in a modal sheet: loading skeleton, newest-first evaluation list (semantic status badge, sequence, evaluated time in `Asia/Ho_Chi_Minh`, causes, reason code, milestones A/B/C, delivery time, statement-line flag, exclusion flag, policy version ID), cursor pagination (`Tải đánh giá cũ hơn`), empty history, retryable 503/network/off-contract error (preserving loaded rows on older-page failure), dedicated 403 forbidden state, 404 unavailable state with list-reload recovery, and 401 active sign-out vs stale-tab expired notice.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Re-evaluation engine and history (merged #828) | AC-01…06. About 370 production lines. |
| A2 — Scheduled sweep (merged #1017) | D9–D12: candidates, per-shop policy resolution, the 5-minute maintenance pass; AC-07…10. About 260 production lines. |
| A3a — History route (merged #1129, `b7473574b`) | Tenant-scoped waybill history with OpenAPI and HTTP/PostgreSQL tests (AC-11…12). |
| A3b1 — Policy approval | Start one scoped sweep after approval commits (AC-MIS-02-18). |
| A3b5 — Manual link and unlink | Start a one-shipment sweep after the committed line change (AC-MIS-02-22). |
| A3b2 — Statement promotion | Start scoped evaluation after promotion commits. |
| A3b3 — Delivery exit | AC-MIS-02-20. Canonical tracking exit, history reconciliation and timeline display. |
| A3b4 — Automatic statement waybill match (this branch, `feat/feat-mis-02-a3b4-auto-match`) | Start one scoped sweep after committed automatic statement waybill matching persists >= 1 `MATCHED` row (AC-MIS-02-21). |
| B — Timeline (this branch, `feat/feat-mis-02-b-timeline`) | SCR-AUD-01 state history sheet on `/reconciliation/missing-statements`, strict contract decoding, keyboard/mobile/axe and prod Next visual verification (AC-13…17). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the unit and PostgreSQL tests and observe RED.
- [x] T03 — Implement the decision, store and migration; reach GREEN.
- [x] T04 — Record D9–D12 and the A2 matrix.
- [x] T05 — Implement the A2 sweep and maintenance with unit tests; unit rows GREEN.
- [x] T06 — Ship A3a history route and OpenAPI contract (#1129).
- [x] T07 — Implement Slice B timeline UI, strict decoder, unit + serial Chromium/axe specs, ui-audit, prod Next build and 1440/390 visual inspection.

## Constitution check

- [x] Tenant scope: every read and write is keyed by merchant_id and shipment id; the composite foreign key makes a cross-shop row impossible.
- [x] RBAC: no route in A1 or A2 (the A2 sweep is a system job acting per shop); A3a adds session, permission and carrier-account grant checks with the route.
- [x] No PII, money amount or free text stored.
- [x] Append-only history enforced by the database, not only by code.
- [x] RED observed before GREEN.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/missing-statements/missing-statement-reevaluation.unit.spec.ts`. The PostgreSQL spec runs in the isolated gate with an injected `DATABASE_URL`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MIS-02-01…04 | `apps/api/src/missing-statements/missing-statement-reevaluation.unit.spec.ts` | RED with `missing-statement-reevaluation.ts` absent: module not found. |
| AC-MIS-02-04 | same file | RED by mutation: without the stale check an older clock appended. GREEN restored. |
| AC-MIS-02-01, 03 | same file | RED by mutation: without TIME detection AC-01 and AC-03 failed. GREEN restored. |
| AC-MIS-02-03 | same file | RED by mutation: comparing results only (not input facts) dropped the exclusion and line entries. GREEN restored. |
| AC-MIS-02-03 | same file | Round 1 (Codex P1): new test "a fact that changes while the statement line stays present is still recorded" RED at the head `8c8d13a4`: a corrected delivery time after `STATEMENT_RECEIVED` returned `UNCHANGED`. The existing AC-03 run had encoded the same bug (an exclusion change with the line present was dropped); its expectation now has the extra `STATEMENT_RECEIVED`/`DATA` entry plus an unchanged line run that appends nothing. GREEN after removing the early return. |
| AC-MIS-02-01…04 | same file | GREEN: 5 of 5 pass. |
| AC-MIS-02-05, 06 | `apps/api/src/missing-statements/missing-statement-history.integration.spec.ts` | Written and type-checked; not run locally (no shared database on this host). Runs in the isolated ai:check gate. |
| AC-MIS-02-07 | `apps/api/src/missing-statements/missing-statement-sweep.unit.spec.ts` | RED by mutation: mapping two versions in force to no policy recorded NO_SETTLEMENT_POLICY instead of INVALID_SETTLEMENT_POLICY. GREEN restored. |
| AC-MIS-02-09 | same file | RED by mutation: rethrowing a candidate failure stopped the batch. GREEN restored. |
| AC-MIS-02-07…09 | same file | GREEN: 5 of 5 pass (`bun test ./src/missing-statements/missing-statement-sweep.unit.spec.ts` from `apps/api`). |
| AC-MIS-02-10 | `apps/api/src/missing-statements/missing-statement-sweep.integration.spec.ts` | Written and type-checked; not run locally (no database on this host). Runs in CI. |
| AC-MIS-02-09 | `apps/api/src/missing-statements/missing-statement-sweep.unit.spec.ts` | Follow-up fix (branch `fix/feat-mis-02-sweep-keyset`): RED at the A2 merge head, the candidate order was `c.merchant_id, c.shipment_id` (text casts); GREEN after ordering on the uuid columns: 7 of 7 pass. |
| AC-MIS-02-11, 12 | `missing-statement-list.service.unit.spec.ts`, `missing-statement-list.integration.spec.ts` | Causal unit failure before the service existed. Native PostgreSQL and Nest HTTP cover paging, private responses and cross-shop denial. |
| AC-MIS-02-13…17 | `apps/web/src/tests/missing-statement-history.test.ts`, `apps/web/e2e/missing-statement-history.interactions.spec.ts` | RED observed on handoff: `oxlint` failed `react(set-state-in-effect)` on `MissingStatementHistorySheet.tsx`, `tsgo` failed `never[]` harness typing, `ui-audit` failed `arbitrary-utility max-h-[75dvh]`, `openapi-response.ts` reported `unhandled keyword uniqueItems`, and `AxeBuilder` on compiled CSS caught `scrollable-region-focusable` on `.shell-command-results`. GREEN after fixes: unit tests 8/8 pass (`missing-statement-history.test.ts` + `missing-statements-decode.test.ts`), serial Chromium Playwright + AxeBuilder 12/12 pass (`missing-statement-history.interactions.spec.ts` + `missing-statements.interactions.spec.ts`), `ui-audit` PASS (5 web files, 0 craft issues, 677 style-money findings / 0 violations), `next build` PASS (92 routes), and 5 real `next start` captures visually verified at `1440×900` and `390×844` (`C:/Users/agy02/shipde-ops/shots/20261206-mis02b`, 0px horizontal overflow, 0 axe violations, 0 console/page errors). |
| AC-MIS-02-18 | `settlement-policy-review.unit.spec.ts` | RED with no post-commit sweep. GREEN checks tenant and account scope, commit ordering, failed approval and rejection. Seven settlement policy and sweep cases passed on native PostgreSQL. |
| AC-MIS-02-19 | `statement-promotion.unit.spec.ts`, `carrier-statements.supertest.spec.ts` | RED with no promotion hook. Ten focused cases pass. Seven native PostgreSQL/Nest cases pass, including real staging, 201 promotion then scoped evaluation and a 200 replay with the same result. |
| AC-MIS-02-20 | `missing-statement-history.integration.spec.ts` and `missing-statement-history.interactions.spec.ts` | RED: PostgreSQL recorded no canonical or fallback exit, and Chromium rejected the new outcome. GREEN: 19 focused API tests, eight native PostgreSQL/Nest cases, eight focused web tests, 12 serial Chromium cases and UI audit. Production Next screenshots at 1440 and 390 were inspected with no axe findings, page errors or document overflow. |
| AC-MIS-02-21 | `statement-match.unit.spec.ts`, `statement-source-order.unit.spec.ts`, `statement-match.supertest.spec.ts` | Causal RED observed before hook: `statement-match.unit.spec.ts` (`AC-MIS-02-21`) and `statement-source-order.unit.spec.ts` (`AC-MAT-02-08`) failed with `actual: []` vs expected post-commit sweep `[SHOP, ACCOUNT, 200]`. GREEN after wiring `sweepMissingStatementsAfterCommit` outside the retry loop in `StatementMatchService.run`: 34/34 focused unit tests pass (primary + secondary matches, afterCommit ordering, stored replay, retry + lost race, rollback/403/409, zero `MATCHED` rows, sweep error preserving API outcome with zero sensitive log data). Six native PostgreSQL HTTP cases passed on the isolated coordinator checkout, including committed match and same-account scope behavior. |
| AC-MIS-02-22 | `manual-match.supertest.spec.ts` | RED: the HTTP link succeeded while history remained DATA_INCOMPLETE. GREEN: 7 PostgreSQL HTTP and 15 focused tests passed. The actual link and unlink append the expected history, preserving replay and neighbour isolation. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MIS-02 --file docs/product-spec/work-items/FEAT-MIS-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run format:check
bun run --cwd apps/web lint
bun run --cwd apps/web typecheck
bun run contract:check
bun scripts/ai/check-no-hardcode.mjs
bun C:/ShipDeWorker/npm/ui-audit.mjs . e057dcc4a
bun test ./apps/web/src/tests/missing-statement-history.test.ts ./apps/web/src/tests/missing-statements-decode.test.ts
bun run --cwd apps/web test:interactions e2e/missing-statement-history.interactions.spec.ts e2e/missing-statements.interactions.spec.ts --workers=1
bun run --cwd apps/web build
git -c safe.directory=* diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review rounds:

- Round 1 (Codex, `8c8d13a4`): CHANGES_REQUIRED. P1: `decideReevaluation` returned `UNCHANGED` whenever both the previous and the new outcome were `STATEMENT_RECEIVED`, before comparing delivery time, exclusion verdict and policy version (D2). Fixed: the early return is removed so every compared fact is checked; the same class (exclusion verdict, policy version after the line arrived) is covered by the new test. P2 (non-blocking, not changed): the new unique index on `shipments(merchant_id, id)` overlaps MAT-03's reverse-order index; kept because the composite FK needs a unique index on the pair and MAT-03's `(id, merchant_id)` index is on neither this base nor `origin/main`; whichever of the two merges second drops the duplicate.
- Round 2: pending.
- Post-merge follow-up (branch `fix/feat-mis-02-sweep-keyset`): the A2 candidate read bounded the keyset on uuid columns but ordered on their `::text` casts, so the unique `shipments(merchant_id, id)` index could not deliver rows in order and every batch scanned and sorted all later DELIVERED shipments of every shop (up to 10 times per pass). Fixed: the subquery also exposes `s.merchant_id` and `s.id` as uuid keys and the batch orders on them, so the index bounds the scan and stops at the 200-row limit. Same candidates, same per-shop and scope filters; the cursor is the text form of the same uuids and lives only in the API process memory, so nothing persisted changes and a restart still starts from the first candidate. No migration: `shipments_merchant_id_id_key` (FEAT-MIS-02 A1) serves the bound and the order.

## Residual limitations

A3b1 starts up to 200 evaluations after a policy approval. A3b2 starts the same bounded evaluation after promotion. The periodic sweep covers remaining candidates and catches matches committed later. A waybill that leaves `DELIVERED` keeps its last entry until A3b. Slice B browser interaction tests and production Next visual captures stub `GET /api/v1/missing-statements` and `GET /api/v1/missing-statements/{shipment_id}/history` (validated against `docs/product-spec/contracts/openapi.yaml`); backend tenant scope, RBAC and pagination are proven by A3a HTTP/PostgreSQL specs (#1129). History has no retention rule yet; rows go only with their shipment. The new unique index on `shipments(merchant_id, id)` is built without `CONCURRENTLY` (Prisma migrations run in a transaction), which briefly blocks shipment writes on a large table. The sweep walks the `(merchant_id, id)` index and filters DELIVERED and the D10 conditions row by row; when few shipments after the cursor are candidates a batch still reads many index rows before it fills (bounded by the table, not sorted); a partial index on DELIVERED is not added because most shipments end DELIVERED.


A3b1 and A3b4 each start one bounded sweep batch (up to 200 candidates) after commit for the affected merchant and carrier account. The periodic 5-minute sweep covers retries, any candidates beyond the first 200, and triggers still in concurrent A3b slices (#1148 / #1151). Slice B browser interaction tests and production Next visual captures stub `GET /api/v1/missing-statements` and `GET /api/v1/missing-statements/{shipment_id}/history` (validated against `docs/product-spec/contracts/openapi.yaml`); backend tenant scope, RBAC and pagination are proven by A3a HTTP/PostgreSQL specs (#1129). History has no retention rule yet; rows go only with their shipment. The new unique index on `shipments(merchant_id, id)` is built without `CONCURRENTLY` (Prisma migrations run in a transaction), which briefly blocks shipment writes on a large table. The sweep walks the `(merchant_id, id)` index and filters DELIVERED and the D10 conditions row by row; when few shipments after the cursor are candidates a batch still reads many index rows before it fills (bounded by the table, not sorted); a partial index on DELIVERED is not added because most shipments end DELIVERED.


Out of scope for A3b4: shipment delivery exits (#1148), manual matching (#1153), exclusion verdicts (FEAT-SET-02), and retention.
