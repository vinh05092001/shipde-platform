# FEAT-CAS-03 — Finance staff record the carrier's decision on a finding case and move it to its outcome

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAS-03` |
| Feature ID | `FEAT-CAS-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 117, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-CAS-01` A1 (the `finding_cases` table, open and read, merged #793) and, for Slice B, on the `FEAT-CAS-01` Slice B case panel (merged #1001). Slice A2 builds on the `FEAT-CAS-02` A1 money levels (merged #957) and the `FEAT-BNK-03` bank lines and allocations (merged). Uses merged sessions, RBAC and the order scope rule (`FEAT-SRC-01`). |
| Assigned author | `MIMI` (Slice B2 UI, 2026-12-06; Slices A1, B, A2 by `CLAUDE`) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or concurrent decision misstates whether a carrier owes the shop money; a leaked transition changes another shop's or warehouse's case. No carrier call, no money movement. |
| Allowed paths | Slice B2: `apps/web/src/features/finding-case-recoveries/**`, `apps/web/src/app/reconciliation/findings/[id]/recoveries/page.tsx`, `apps/web/src/tests/finding-case-recoveries.test.ts`, `apps/web/e2e/finding-case-recoveries.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2: `apps/api/src/finding-cases/**`, the line total in `apps/api/src/bank-allocations/bank-allocations.service.ts`, `prisma/schema.prisma` (the new model and its two back relations), `prisma/migrations/20261206310000_feat_cas_03_a2_case_recoveries/**`, `apps/api/test-manifest/1335-finding-case-recoveries.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/features/finding-cases/**` (the decision section, its request and the in-tab outcome hand-off in new files; one entry and its import in `case-sections.tsx`; one subscription in `useFindingCase.ts`; `codeOf` exported from `finding-case-api.ts`), `apps/web/src/tests/finding-case-decision*.test.ts`, `apps/web/e2e/finding-case-decision.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/finding-cases/**`, the parser registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1330-finding-case-outcomes.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. No migration. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/feat-cas-03-b2-response-identity` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from origin/main. |
| Pull Request | A1 #959, Slice B #1014, A2, and B2 #1125 merged. B2 response identity follow-up pending. |

## Business outcome

After a finding case is verified and submitted, the carrier answers: it accepts the full amount, accepts part, or rejects. Finance staff record that answer on the case, send a supplement when the answer is partial or a rejection, mark an accepted case as accepted but still unpaid, or close a rejected case as unrecovered. Every decision is checked against the case machine, so the case can never claim an outcome the carrier did not give. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CAS-03: full/partial accept, reject, supplement, unpaid and recovery installments. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Discrepancy case: every edge; A1 accepts all edges a person decides. |
| [End-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md) | Step 7: track full/partial acceptance, rejection, supplement and unpaid state. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-CAS-01 one case per finding (the case is addressed through its finding). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit and Verify/submit claim. |

## Preconditions and dependencies

The case exists (FEAT-CAS-01 open). The `finding_cases.status` column and its CHECK already list every state of the machine, so A1 needs no migration.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — One transition operation.** `POST /api/v1/findings/{id}/case/transitions` with `{ "from", "to" }` returns the case (200). One operation over the machine keeps every rule (edge list, stale check, audit) in one place; a screen offers only the edges leaving the current state.
2. **D2 — The decided edges.** Accepted: SUSPECTED to NEEDS_DATA, INTERNALLY_VERIFIED or DISMISSED; NEEDS_DATA to SUSPECTED; INTERNALLY_VERIFIED to READY_TO_SUBMIT; READY_TO_SUBMIT to SUBMITTED; SUBMITTED to CARRIER_ACCEPTED_FULL, CARRIER_ACCEPTED_PARTIAL or CARRIER_REJECTED; CARRIER_ACCEPTED_FULL to ACCEPTED_UNPAID; CARRIER_ACCEPTED_PARTIAL to SUPPLEMENTING or ACCEPTED_UNPAID; CARRIER_REJECTED to SUPPLEMENTING or CLOSED_UNRECOVERED; SUPPLEMENTING to SUBMITTED. The pre-submission edges are included because no other slice moves a case and the outcomes are unreachable without them. The recovery edges (into PARTIALLY_RECOVERED, RECOVERED_FULL, CLOSED_RECOVERED) are refused with 409 `TRANSITION_NOT_ALLOWED`: they must follow recorded recovery installments (A2), never a bare click. Any other pair, including a self-loop, is the same 409.
3. **D3 — Body.** Exactly `from` and `to`, each a state name of the closed set; a missing, unknown or extra field is 400 `VALIDATION_ERROR` with field codes only (submitted values are never echoed). No amount and no free-text reason in A1: the accepted amount of a partial acceptance is the FEAT-CAS-02 accepted level, and free text would need masking in the audit row.
4. **D4 — Permission and session.** Both `reconciliation:run_review_audit` and `claim:verify_submit` (ACCOUNTANT, FINANCE and the Owner hold both; no new permission). The open's in-snapshot authorization is reused: actor row locks, then session (ACTIVE, not revoked, expiry and inactivity), user and live permissions re-read in one RepeatableRead snapshot; a session that ended is 401 `SESSION_INVALID` with `LOGIN`; a session without a shop is 403 before any read. Scope is the open's write rule (FEAT-CAS-01 D6): out-of-scope, foreign, missing and malformed ids are 404 `RESOURCE_NOT_FOUND`; a finding without a case is 404 `CASE_NOT_OPENED`.
5. **D5 — Stale view and repeats.** `from` is the state the caller saw. A case already in `to` returns 200 and writes nothing (a retried or doubled click is harmless). A case in any other state than `from` is 409 `CASE_STATE_CHANGED`, non-retryable: the caller reads the case again and decides on the current state.
6. **D6 — Concurrency.** The update is conditional (`WHERE status = from`) inside the RepeatableRead snapshot. A second concurrent decision on the same case aborts with a serialization failure, `inScopeSnapshot` retries it on fresh data, and it then sees the new state: exactly one decision applies and the other is 409.
7. **D7 — Body reading and errors.** A route-scoped reader registered in `applyBodyParsers` before the global JSON parser reads at most 1 KiB of uncompressed `application/json`, refusing larger bodies (413), other media or encodings (415), malformed JSON, repeated keys and rounded number literals (400) in the canonical envelope with `meta.correlation_id`, `Cache-Control: private, no-store`, never echoing the body. An undecodable id (`%FF`) becomes a fixed unknown id, so the guards run first and the answer is the canonical 404. Responses are written with `res.end` (no ETag); errors use the merged `/orders` filter.
8. **D8 — Audit.** One `finding_case.transitioned` row per applied decision with `old_value`/`new_value` holding only the finding id and the state; no correlation id, no client text.

## Author boundary and scope

In scope: the transition operation, its body reader, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: recovery installments and the recovery edges (A2), amounts on any decision (FEAT-CAS-02 money levels), reasons and notes, carrier claim submission (FEAT-CLM-03/04), carry-forward (FEAT-CAS-04) and every screen.

## Business rules and edge cases

- A closed case (DISMISSED, CLOSED_UNRECOVERED) has no leaving edge: every decision on it is 409.
- A partial acceptance may lead to a supplement and a new submission, or be taken as final (ACCEPTED_UNPAID).
- The tenant comes only from the session; another shop's finding is indistinguishable from a missing one.

## API, event and data impact

New operation `transitionFindingCase` with request schema `FindingCaseTransitionRequest` (exported from `@shipde/contracts`) and the existing `FindingCaseResponse`. No schema change, no migration, no event.

## WHERE (key files)

- `apps/api/src/finding-cases/case-transitions.ts:33` — the decided edges and the body validation.
- `apps/api/src/finding-cases/finding-cases.service.ts:72` — the transition in one snapshot: authorization, scope, stale check, conditional update and audit row.
- `apps/api/src/finding-cases/case-transition-body.ts:86` — the route-scoped body reader and `%FF` rewrite.
- `apps/api/src/finding-cases/finding-cases.controller.ts:80` — route, guards, permissions and no-ETag response.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-03-01 | A1. A submitted case gets the carrier's full, partial or rejecting answer; a case is walked from SUSPECTED to ACCEPTED_UNPAID through a supplement. | 200 with the new state each step; one ids-only audit row per step; no-store, no ETag. | unit + integration |
| AC-CAS-03-02 | A1. Supplement, unpaid, unrecovered close and the pre-submission edges are accepted; the recovery edges are not. | The edge list of D2. | unit |
| AC-CAS-03-03 | A1. A stale `from`, an edge outside D2, two concurrent decisions. | 409 CASE_STATE_CHANGED (non-retryable), 409 TRANSITION_NOT_ALLOWED; one of two concurrent decisions applies, the other is 409; nothing written by a refusal. | unit + integration |
| AC-CAS-03-04 | A1. The same decision is sent again. | 200 with the case; no second update or audit row. | unit + integration |
| AC-CAS-03-05 | A1. No session, no permission, other warehouse, other shop, unknown, `%FF`, unopened, revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 404 RESOURCE_NOT_FOUND, 404 CASE_NOT_OPENED, 401 SESSION_INVALID with LOGIN; nothing written. | unit + integration |
| AC-CAS-03-06 | A1. Missing, extra or unknown fields and unknown states. | 400 VALIDATION_ERROR with field codes; submitted values never echoed. | unit + integration |
| AC-CAS-03-07 | A1. Repeated keys, malformed JSON, another media type, an oversized body. | 400, 400, 415, 413 in the canonical envelope with meta.correlation_id and no-store; body never echoed. | unit + integration |

## UI states

No UI in A1. Slice B adds a "Quyết định" section to the case panel: the actions leaving the current state, a confirm step, pending, success (the panel shows the new state), stale view (re-read), forbidden, not found, rejected, signed out (401), session replaced and unknown outcome with retry.

## Slice B — Decisions on the case panel

Status: IN_PROGRESS on `feat/feat-cas-03-b` (author Claude, 2026-12-04). Consumes the merged `transitionFindingCase` (A1) and the FEAT-CAS-01 Slice B panel unchanged in behaviour; no API, contract or migration change.

Scope: on `/reconciliation/findings/{id}` the case panel gets a "Quyết định" section, added as one entry of `CASE_SECTIONS` (FEAT-CAS-01 D10). It offers exactly the A1 D2 edges leaving the case's current state; a press asks for confirmation, then one `POST /findings/{id}/case/transitions` with `{ from, to }` records the decision, and the whole panel (state badge, money, every section) shows the returned case.

Decisions (author, 2026-12-04, under the Operator's standing authorization; the reviewer may challenge any):

9. **D9 — Offered actions.** The section lists one action per D2 edge leaving the current state, labelled by the decided state. The list is a copy of D2 for display only; the API still decides every edge (a refused one is D12). A closed case (DISMISSED, CLOSED_UNRECOVERED, CLOSED_RECOVERED) says it is closed; ACCEPTED_UNPAID, PARTIALLY_RECOVERED and RECOVERED_FULL say the next step follows recorded recovery installments (A2), with no action.
10. **D10 — Confirm and send.** A press shows the decision (current state to decided state) with "Xác nhận" and "Huỷ"; nothing is sent before "Xác nhận". The request goes through the owner-bound `sessionRequest` with `Content-Type: application/json` and exactly `{ from, to }`, `from` being the state shown. A press while a decision of this finding is in flight sends nothing (tab-wide guard, as the open's).
11. **D11 — Applying the answer.** Only a 200 whose body decodes as the case of this finding (FEAT-CAS-01 D12) in the decided state counts; it replaces the panel's case, so the badge and every section show it, and the section says "Đã ghi quyết định". The section reads only `findingCase` from its props and takes the token from the session context; it hands a case, 401 or replaced outcome to the panel through an in-tab hand-off keyed by finding id (`case-updates.ts`), which the panel's hook subscribes to while mounted and applies like a read. The panel, its states and the section props are unchanged, so parallel section slices (FEAT-CAS-02 Slice B) do not collide with it.
12. **D12 — Stale view and refused edge.** 409 `CASE_STATE_CHANGED` and 409 `TRANSITION_NOT_ALLOWED` write nothing: the section says so and reads the case once (GET), so the panel shows the current state and its actions.
13. **D13 — Other outcomes.** 403 says the account lacks the decision permission (`claim:verify_submit`) and keeps the case view; 404 and 400 say nothing was written; a 401 for the stored session signs out with its lookup code through the panel's session path (FEAT-CAS-01 D11, the AppShell remount handoff); an answer for a session another tab replaced shows the panel's replaced state. A 5xx, network failure or off-contract answer leaves the outcome unknown: "Thử lại" resends the same `{ from, to }`, which is safe because a case already in `to` answers 200 and a moved case 409 (A1 D5). Server text is never shown, only the lookup code.

Deferred to Slice B2: recovery installment entry (needs the A2 operations, not on main).

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-03-08 | B. The case is in each state. | Exactly the D2 edges leaving it are offered; closed and recovery-pending states offer none and say why. | web unit + e2e |
| AC-CAS-03-09 | B. A decision is pressed, confirmed and answered 200. | Nothing sent before confirm; one POST with JSON `{ from, to }` and the bearer token; a second press while pending sends nothing; the panel shows the new state and its actions, and "Đã ghi quyết định". | web unit + e2e |
| AC-CAS-03-10 | B. 409 CASE_STATE_CHANGED or TRANSITION_NOT_ALLOWED. | A stale-view notice with the lookup code, one GET re-read, the panel shows the current state. | web unit + e2e |
| AC-CAS-03-11 | B. 403, 404, 400, 401, a replaced session. | Inline forbidden, not-found and rejected notices with the case kept; 401 signs out with the lookup code; replaced shows the panel's replaced state. Server text never shown. | web unit |
| AC-CAS-03-12 | B. 5xx, network failure, an off-contract body or a case in another state. | Unknown outcome with "Thử lại" that resends the same body. | web unit + e2e |

## Slice A2 — Recovery installments

Status: IN_PROGRESS on `feat/feat-cas-03-a2` (author Claude, 2026-12-04). An accepted-but-unpaid case is paid back in one or more installments. Each installment is proven by an inbound bank line (BR-BNK-04), and the recorded totals, never a bare click, move the case to PARTIALLY_RECOVERED, RECOVERED_FULL and, once full, allow CLOSED_RECOVERED.

Decisions (author, 2026-12-04, under the Operator's standing authorization; the reviewer may challenge any):

14. **D14 — Operations.** `POST /api/v1/findings/{id}/case/recoveries` with `{ "bank_line_id", "amount_vnd" }` records one installment and answers 201 with the case and every installment (`FindingCaseRecoveriesResponse`); a replay answers 200. `GET` on the same path returns the same body. No-store, no ETag, errors through the merged `/orders` filter.
15. **D15 — Bank evidence.** The installment names a bank statement line of the session shop (FEAT-BNK-03 `bank_statement_import_lines`) of a STAGED import, CREDIT, not ERROR, not a duplicate, with an amount and a posted time; otherwise 409 `LINE_NOT_ELIGIBLE`. A foreign or missing line is 404 `RESOURCE_NOT_FOUND` with field `bank_line_id`. The installment's `received_at` is the line's posted time, not client input. One bank line holds a single budget: its FEAT-BNK-03 allocations plus every case installment on it never exceed its amount (409 `LINE_AMOUNT_EXCEEDED`), and the FEAT-BNK-03 allocation write counts case installments in its line total.
16. **D16 — Totals decide the state.** Allowed only on ACCEPTED_UNPAID or PARTIALLY_RECOVERED (else 409 `CASE_NOT_RECOVERABLE`) with `accepted_vnd` above zero (else 409 `ACCEPTED_AMOUNT_MISSING`). The new total is every installment plus this one: above `accepted_vnd` is 409 `RECOVERY_EXCEEDS_ACCEPTED`; below it the case becomes PARTIALLY_RECOVERED; equal, RECOVERED_FULL. `received_vnd` is set to the total: installments are its only writer (FEAT-CAS-02 D9 kept it unwritable for lack of evidence). Once `received_vnd` is set, `accepted_vnd` can no longer change (FEAT-CAS-02 money update: 409 `RECOVERY_STARTED`), so a recorded state never disagrees with its totals.
17. **D17 — Closing.** The transition operation (D2) accepts RECOVERED_FULL to CLOSED_RECOVERED only when `received_vnd` equals `accepted_vnd`; otherwise 409 `TRANSITION_NOT_ALLOWED`. The edges into PARTIALLY_RECOVERED and RECOVERED_FULL stay refused there: only an installment takes them.
18. **D18 — Permission and scope.** Recording needs `reconciliation:run_review_audit`, `claim:verify_submit` and `reconciliation:allocate_bank_receipt` (RBAC "Allocate bank receipt": Owner and Finance), re-read live after the actor row locks, with the open's write rule (D4). Reading needs `reconciliation:run_review_audit` and the read rule. Foreign, out-of-scope, missing and malformed finding ids are 404; a finding without a case 404 `CASE_NOT_OPENED`.
19. **D19 — Idempotency and concurrency.** One installment per case and bank line (unique). The same line and amount again answers 200 and writes nothing; another amount is 409 `RECOVERY_EXISTS`. The write runs in Read Committed: actor locks, then the bank line row lock (the FEAT-BNK-03 allocation write takes the same lock), then the case row lock, and every total is read after them, so concurrent installments and allocations never overspend a line or a case.
20. **D20 — Body.** Exactly `bank_line_id` (a UUID) and `amount_vnd` (an integer literal of VND, 1..MAX_SAFE_INTEGER); missing, unknown or invalid fields are 400 `VALIDATION_ERROR` with field codes, never echoing values. The FEAT-CAS-02 strict reader (1 KiB, UTF-8 JSON, no repeated keys, integer literals) reads it, and a malformed or oversized body is raised after the guards (400/413). The GET takes no body (400).
21. **D21 — Audit.** One `finding_case.recovery_recorded` row per installment: finding, line and installment ids, amount, total and the old and new state. No transaction id, reference or counterparty.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-03-13 | A2. Two installments are recorded on an ACCEPTED_UNPAID case. | 201; the first moves it to PARTIALLY_RECOVERED, the one reaching `accepted_vnd` to RECOVERED_FULL; `received_vnd` is the total; one audit row each. | unit + integration |
| AC-CAS-03-14 | A2. The same installment is sent again, or the same line with another amount. | 200 with nothing written; 409 RECOVERY_EXISTS. | unit + integration |
| AC-CAS-03-15 | A2. Wrong state, no accepted amount, a total above accepted, an ineligible, foreign or overspent line, and a FEAT-BNK-03 allocation on a line spent by installments. | 409 CASE_NOT_RECOVERABLE, ACCEPTED_AMOUNT_MISSING, RECOVERY_EXCEEDS_ACCEPTED, LINE_NOT_ELIGIBLE, 404, LINE_AMOUNT_EXCEEDED; the allocation counts installments; nothing written. | unit + integration |
| AC-CAS-03-16 | A2. Missing allocate permission, out-of-scope finding, unopened case. | 403, 404 RESOURCE_NOT_FOUND, 404 CASE_NOT_OPENED; nothing written. | unit + integration |
| AC-CAS-03-17 | A2. Missing, unknown or invalid fields; a GET with a body. | 400 VALIDATION_ERROR with field codes, values never echoed. | unit |
| AC-CAS-03-18 | A2. Closing and the frozen accepted amount. | RECOVERED_FULL to CLOSED_RECOVERED is 200 when totals match and 409 otherwise; an accepted amount change after an installment is 409 RECOVERY_STARTED. | unit |
| AC-CAS-03-19 | A2. The installments are read. | 200 with the case and its installments, oldest first. | unit + integration |
| AC-CAS-03-20 | B2. Finance opens `/reconciliation/findings/[id]/recoveries`, reviews the four separate money levels and installment history, and records a bank-proven installment moving the case to `PARTIALLY_RECOVERED` or `RECOVERED_FULL`; forbidden and unauthenticated calls are handled safely. | Strict closed-schema decoding enforcing `received_vnd` sum integrity, UUID + positive integer VND validation, AxeBuilder 0 violations; 403/401 never echo raw server text. | unit + Chromium interaction + AxeBuilder |

Deferred: installment entry on the case panel (Slice B2), a correction or reversal of a recorded installment, and the FEAT-BNK-03 line list display of installments (its write already counts them).

B2 follow-up (AC-CAS-03-20): Verify the finding on every read and bind write acknowledgements to the open case, requested bank line and exact installment amount. When a write outcome is uncertain, re-read that scoped case before enabling another submission. Keep the form locked if verification fails and surface a read-only retry. The mobile recovery history is keyboard-scrollable.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Decided transitions (this branch) | Transition operation, body reader, contract, AC-01…07. About 300 production lines incl. contract. |
| A2 — Recovery installments (`feat/feat-cas-03-a2`) | D14–D21, AC-13…19. Recovery receipts (amount, date, bank proof) on an ACCEPTED_UNPAID case, moving it to PARTIALLY_RECOVERED, RECOVERED_FULL and CLOSED_RECOVERED from the recorded totals. |
| B — Decisions on the panel (`feat/feat-cas-03-b`) | "Quyết định" section of the case panel: D9–D13, AC-08…12. |
| B2 — Installment entry (this branch) | `/reconciliation/findings/[id]/recoveries` displaying 4 separate money levels, remaining balance, bank-proven recovery installment entry and history, unit + Chromium/AxeBuilder specs (AC-CAS-03-20). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the operation, reader and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] The audit row holds ids and states only; nothing sensitive is logged or returned.
- [x] No money is written or moved; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-transitions.unit.spec.ts src/finding-cases/case-transition-body.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAS-03-03 | `apps/api/src/finding-cases/case-transitions.unit.spec.ts` | RED with the `row.status === from` check removed: a stale decision issued an update. GREEN: 409 CASE_STATE_CHANGED, nothing written. |
| AC-CAS-03-05 | `apps/api/src/finding-cases/case-transitions.unit.spec.ts` | RED with the `claim:verify_submit` check removed: an audit-only actor moved the case. GREEN: 403, nothing written. |
| AC-CAS-03-01…07 | `apps/api/src/finding-cases/case-transitions.unit.spec.ts`, `apps/api/src/finding-cases/case-transition-body.unit.spec.ts` | GREEN: 8 of 8 pass; the FEAT-CAS-01 unit rows (12) still pass. |
| AC-CAS-03-01, 03…07 | `apps/api/src/finding-cases/case-transitions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1330-finding-case-outcomes.txt` for the isolated gate. |
| AC-CAS-03-12 | `apps/web/src/tests/finding-case-decision.test.ts` | Slice B. RED with the decided-state check removed from `decisionOutcomeOf`: a 200 carrying a case still in SUBMITTED counted as a recorded decision. GREEN: it is an unknown outcome with "Thử lại". |
| AC-CAS-03-08…12 | `apps/web/src/tests/finding-case-decision.test.ts` | Slice B GREEN: 6 of 6 pass with `bun test` from `apps/web`; the FEAT-CAS-01 Slice B web rows (22) still pass. |
| AC-CAS-03-08…10, 12 | `apps/web/e2e/finding-case-decision.interactions.spec.ts` | Slice B. Written and type-checked; Playwright is not run locally (no Node by rule), CI runs it. |
| AC-CAS-03-15 | `apps/api/src/finding-cases/case-recoveries.unit.spec.ts` | Slice A2. RED with the line budget check removed from `nextRecovery`: an installment overspent a bank line already allocated. RED with the installment sum removed from the FEAT-BNK-03 line total: an allocation ignored installments. GREEN: 409 LINE_AMOUNT_EXCEEDED, and the line total counts installments. |
| AC-CAS-03-18 | `apps/api/src/finding-cases/case-recovery-close.unit.spec.ts` | Slice A2. RED with the totals check removed from the close edge: a RECOVERED_FULL case with nothing received closed. GREEN: 409 TRANSITION_NOT_ALLOWED. |
| AC-CAS-03-13…19 | `apps/api/src/finding-cases/case-recoveries.unit.spec.ts`, `case-recovery-close.unit.spec.ts`, `case-recovery-body.unit.spec.ts` | Slice A2 GREEN: 10 of 10 pass with `bun test` from `apps/api` (manifest `apps/api/test-manifest/1335-finding-case-recoveries.txt`); the FEAT-CAS-01/02/03/04 and FEAT-BNK-03 unit rows still pass. |
| AC-CAS-03-13…16, 18, 19 | `apps/api/src/finding-cases/case-recoveries.supertest.spec.ts` | Slice A2 HTTP + PostgreSQL: two installments move a case ACCEPTED_UNPAID → PARTIALLY_RECOVERED → RECOVERED_FULL with audit rows; 200 replay and 409 RECOVERY_EXISTS; 409 LINE_AMOUNT_EXCEEDED on a line partly allocated and 409 LINE_OVER_ALLOCATED for an allocation on a line spent by installments; 404 for another shop's line, 403 without `reconciliation:allocate_bank_receipt`; GET oldest received first; 409 RECOVERY_STARTED on the money update; RECOVERED_FULL → CLOSED_RECOVERED. Written and type-checked, not run locally (no database by rule); listed in manifest 1335, CI runs it. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAS-03 --file docs/product-spec/work-items/FEAT-CAS-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-transitions.unit.spec.ts src/finding-cases/case-transition-body.unit.spec.ts src/finding-cases/case-transitions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | pending | pending | — |
| A2 R1 | fb65f8af | FAIL (Claude subagent) | P1: no HTTP + PostgreSQL test for the recovery installments. Fixed: `case-recoveries.supertest.spec.ts` added to manifest 1335 (AC-13…16, 18, 19). |

## Residual limitations

The branch depends on FEAT-CAS-01 A1 and must merge after it. A case can reach ACCEPTED_UNPAID but not a recovered state until A2 records installments. Decisions carry no amount or reason yet. The HTTP + PostgreSQL suite was not executed locally.

### Theo dõi thiết kế màn hình thu hồi
- Dùng thẻ tiền, trạng thái và thông báo chung; lịch sử chuyển sang danh sách thẻ trên điện thoại.
- Che mã kỹ thuật mặc định; giữ nguyên quyền, yêu cầu ghi nhận và việc đối chiếu lại sau lỗi.
