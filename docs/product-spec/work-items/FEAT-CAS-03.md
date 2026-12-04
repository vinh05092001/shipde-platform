# FEAT-CAS-03 — Finance staff record the carrier's decision on a finding case and move it to its outcome

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAS-03` |
| Feature ID | `FEAT-CAS-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 117, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-CAS-01` A1 (the `finding_cases` table, open and read, merged #793) and, for Slice B, on the `FEAT-CAS-01` Slice B case panel (merged #1001). Uses merged sessions, RBAC and the order scope rule (`FEAT-SRC-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or concurrent decision misstates whether a carrier owes the shop money; a leaked transition changes another shop's or warehouse's case. No carrier call, no money movement. |
| Allowed paths | Slice B: `apps/web/src/features/finding-cases/**` (the decision section, its request and the in-tab outcome hand-off in new files; one entry and its import in `case-sections.tsx`; one subscription in `useFindingCase.ts`; `codeOf` exported from `finding-case-api.ts`), `apps/web/src/tests/finding-case-decision*.test.ts`, `apps/web/e2e/finding-case-decision.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/finding-cases/**`, the parser registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1330-finding-case-outcomes.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. No migration. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-cas-03-b` (A1 was `feat/feat-cas-03-a1`) |
| Implementation checkout | A1 in `.worktrees/cas03` (merged #959); Slice B in `.worktrees/cas03b` from main `757982c4`. |
| Pull Request | A1 merged as #959. Slice B pending, proposed title `[FEAT-CAS-03] Slice B: finance staff record the carrier's decision on the case panel of a finding`. |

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

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Decided transitions (this branch) | Transition operation, body reader, contract, AC-01…07. About 300 production lines incl. contract. |
| A2 — Recovery installments | Recovery receipts (amount, date, bank proof) on an ACCEPTED_UNPAID case, moving it to PARTIALLY_RECOVERED, RECOVERED_FULL and CLOSED_RECOVERED from the recorded totals. |
| B — Decisions on the panel (`feat/feat-cas-03-b`) | "Quyết định" section of the case panel: D9–D13, AC-08…12. |
| B2 — Installment entry | Recovery installment entry on the case panel, after A2. |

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

## Residual limitations

The branch depends on FEAT-CAS-01 A1 and must merge after it. A case can reach ACCEPTED_UNPAID but not a recovered state until A2 records installments. Decisions carry no amount or reason yet. The HTTP + PostgreSQL suite was not executed locally.
