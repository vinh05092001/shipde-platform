# FEAT-CAS-02 — A case keeps its suspected, verified, accepted and received money separately

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAS-02` |
| Feature ID | `FEAT-CAS-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 116, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-CAS-01` A1 (branch `feat/feat-cas-01-a1-open-read-case`, PASSed, not yet merged), which provides the `finding_cases` table, the open/read operations and the case scope rule. |
| Assigned author | `CLAUDE` (Slice A1 and Slice B, 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or rounded amount misstates money owed or recovered; a leaked or foreign write changes another shop's case. No carrier call and no money movement. |
| Allowed paths | Slice B: `apps/web/src/features/finding-cases/**`, the method type of `apps/web/src/features/claim-policies/session-request.ts`, `apps/web/src/tests/finding-case-money-*.test.ts`, `apps/web/e2e/finding-case-money.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/finding-cases/**`, `prisma/schema.prisma`, one new migration, `apps/api/test-manifest/1110-finding-case-money.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-cas-02-b` |
| Implementation checkout | A1: branch `feat/feat-cas-02-a1` (merged #957) in `.worktrees/cas02`, stacked on the FEAT-CAS-01 head `6ae1095d`. Slice B: `.worktrees/cas02b` from main `757982c4` (FEAT-CAS-01 Slice B merged). |
| Pull Request | A1 merged as #957. Slice B pending, proposed title `[FEAT-CAS-02] Slice B: finance staff record the verified and accepted money of a case on its panel`. |

## Business outcome

A finding starts as a suspected amount. Finance then checks it (verified), the carrier agrees to some of it (accepted) and some money actually arrives (received). These four numbers are often different, and mixing them overstates what the shop has recovered. Each case now shows all four side by side. Finance records the verified and accepted amounts; the received amount stays empty until bank or payment evidence proves it (BR-BNK-04). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CAS-02: suspected, verified, accepted and received kept separately. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-CAS-02: suspected, internally verified, carrier accepted and actually received values remain separate. BR-BNK-04: actually received/recovered amount requires bank/payment evidence. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `DiscrepancyCase.internally_verified_vnd` (not carrier accepted), `carrier_accepted_vnd` (may be unpaid), `received_vnd` (bank/payment evidence), all integer VND. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Discrepancy case: DISMISSED, CLOSED_RECOVERED and CLOSED_UNRECOVERED end the case. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit (see the case) and Verify/submit claim (record its money). |
| [Data model](../docs/04-data/schema.dbml) | `discrepancy_cases` money columns. |

## Preconditions and dependencies

Cases exist only after FEAT-CAS-01 opens them; this slice reuses its scope rule, in-snapshot actor re-read, error filter, no-ETag responses and route guard. Transitions between case states are FEAT-CAS-03 and are not added here.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-04 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Levels and names.** `finding_cases` gains `verified_vnd`, `accepted_vnd` and `received_vnd` beside the existing `suspected_vnd` (shorter than the dictionary names, matching `suspected_vnd`). Only `verified_vnd` and `accepted_vnd` are writable in A1 (D9); `suspected_vnd` stays the finding's amount. No level is derived from, capped by or copied into another: BR-CAS-02 keeps them separate, and a carrier can accept more than finance verified or pay before formally accepting.
2. **D2 — Null until recorded.** The new columns are nullable (the dbml says not null): `null` means the level was not established yet, while `0` is a real recorded outcome (for example nothing received). A DB CHECK bounds each level to 0..9007199254740991 when present.
3. **D3 — Operation, permission, scope.** `PATCH /api/v1/findings/{id}/case/money` takes any non-empty subset of `verified_vnd` and `accepted_vnd`. It needs `reconciliation:run_review_audit` (to see the case) and `claim:verify_submit` (RBAC "Verify/submit claim"), checked by the route guard and again live inside one RepeatableRead snapshot after `lockAndAuthorizeActor`'s actor row locks. Scope is the FEAT-CAS-01 open (write) rule: foreign, missing, out-of-scope and malformed ids are 404 `RESOURCE_NOT_FOUND`; a visible finding without a case is 404 `CASE_NOT_OPENED`.
4. **D4 — Strict body.** The finding case guard reads the body itself before the global parser: at most 1024 bytes (else 413 `PAYLOAD_TOO_LARGE`), exactly `application/json` with optional `charset=utf-8`, valid UTF-8, no repeated top-level key, otherwise 400 `INVALID_JSON`. The guard never answers a refused body itself: it records the reason on the request (an oversized body is drained, not buffered, and its `content-length` / `transfer-encoding` headers are dropped so the global parser never reads it) and the controller raises the same canonical 400/413 only after the session, permission and shop checks (round 2). Every number must be an integer literal (JSON.parse source text; `1.0` and `1e3` are refused instead of rounded). Each level must be a safe integer ≥ 0 (`INVALID_AMOUNT`); `received_vnd` is `EVIDENCE_REQUIRED` under its own field (D9); any other key, including `suspected_vnd`, is `NOT_ALLOWED` under the field `body` so the submitted key is never echoed; `{}` is `REQUIRED`. The body is validated after the route guards, so 401/403 come first.
5. **D5 — Closed cases.** A case in DISMISSED, CLOSED_RECOVERED or CLOSED_UNRECOVERED returns 409 `CASE_CLOSED` (not retryable) and nothing is written. Every other state accepts money, because FEAT-CAS-03 has not yet defined which transition records which level.
6. **D6 — Writes and concurrency.** Only levels whose value changes are written; a request that changes nothing returns 200 with the case and writes no row. The update relies on REPEATABLE READ: a concurrent update of the same case aborts the snapshot with a serialization error, which `inScopeSnapshot` retries on fresh data, so two requests naming different levels both apply and the audit row always holds the true previous value. Two requests naming the same level end with the last committed value; both are audited.
7. **D7 — Audit and privacy.** One `finding_case.money_recorded` audit row per changing request, holding the finding id and the changed levels as integers (old and new). No client text and no correlation id.
8. **D8 — Responses.** 200 with the same `FindingCaseResponse` as open/read, now carrying all four levels (`null` when not recorded). Written with `res.end` and `Cache-Control: private, no-store`, no ETag; errors use the canonical `/orders` filter. The `%FF` id rewrite of FEAT-CAS-01 also covers `/case/money`.

9. **D9 — Received needs evidence (round 3).** BR-BNK-04 and the binding reviewer rule ("Bank receipt is required before money is called received") require bank or payment evidence before an amount is called received. Business rules outrank this Work Item (AGENT-OPERATING-RULES.md, source-of-truth order 4 before 5), and no bank or payment evidence exists in this slice to verify, so A1 does not accept `received_vnd` at all: naming it is 400 `VALIDATION_ERROR` with field `received_vnd`, code `EVIDENCE_REQUIRED`, and nothing is written. The column stays in the response, `null`, until a later slice (FEAT-CAS-03 recovery / BNK allocations) records it from verified in-tenant evidence. This supersedes the round-1 choice to let finance type a received amount.

## Author boundary and scope

In scope: the three columns and migration; `updateFindingCaseMoney` for the verified and accepted levels; the four levels in the case view; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: state transitions and outcome rules (FEAT-CAS-03), recording `received_vnd` from recovery installments and bank-proven receipts (FEAT-CAS-03, BNK; refused here per D9), carry-forward (FEAT-CAS-04), claims and every screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's case is indistinguishable from a missing one.
- A level cannot be cleared back to `null` once recorded; a correction records the right amount.
- Recording one level never changes another.

## API, event and data impact

New operation `updateFindingCaseMoney` with request schema `FindingCaseMoneyUpdate`; `FindingCase` gains required nullable `verified_vnd`, `accepted_vnd` and `received_vnd` (additive in the response of `openFindingCase` and `getFindingCase`). Additive migration on `finding_cases`. No event.

## WHERE (key files)

- `apps/api/src/finding-cases/finding-cases.service.ts:77` — record money: locks, scope, closed check, changed levels, update and audit.
- `apps/api/src/finding-cases/case-money.ts:30` — strict body parsing and level validation.
- `apps/api/src/finding-cases/finding-case-guard.ts:91` — route-scoped body reader and the `/case/money` id rewrite.
- `apps/api/src/finding-cases/finding-cases.controller.ts:79` — route, guards and the no-ETag response.
- `apps/api/src/finding-cases/case-view.ts:82` — the four levels in the view.
- `prisma/migrations/20261204013000_feat_cas_02_case_money_levels/migration.sql:4` — columns and CHECK.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-02-01 | A1. Finance records a verified amount, then accepted. | 200; each named level is stored as given, the others and suspected_vnd unchanged; the read returns the same four levels; one audit row per change with old and new integers only; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-CAS-02-02 | A1. The same amount again; two requests on different levels at once. | 200 with nothing written or audited; both concurrent levels applied, two audit rows. | unit + integration |
| AC-CAS-02-03 | A1. Closed case, unopened finding, out-of-scope, foreign, unknown, `%FF`, no session, no permission, revoked session. | 409 CASE_CLOSED; 404 CASE_NOT_OPENED; 404 RESOURCE_NOT_FOUND; 401 UNAUTHENTICATED; 403 FORBIDDEN; 401 SESSION_INVALID with LOGIN; nothing written. | unit + integration |
| AC-CAS-02-04 | A1. Non-integer literal, negative, unsafe, string, suspected_vnd or unknown key, empty object, repeated key, malformed or non-JSON body, over 1024 bytes. | 400 VALIDATION_ERROR with INVALID_AMOUNT, NOT_ALLOWED, REQUIRED or INVALID_JSON; 413 PAYLOAD_TOO_LARGE; submitted text never echoed; nothing written. | unit + integration |
| AC-CAS-02-05 | A1 (round 3, D9, BR-BNK-04). A body naming `received_vnd`, alone or with another level. | 400 VALIDATION_ERROR, field `received_vnd`, code EVIDENCE_REQUIRED; nothing written or audited; `received_vnd` stays null. | unit + integration |

## UI states

No UI in A1. FEAT-CAS-01 Slice B shows the four levels read-only. Slice B adds the entry form for the two recordable levels inside the "Số tiền" section: idle, field error (nothing sent), saving (button busy, a second press sends nothing), saved, closed case (no form), and the answers of D13 below.

## Slice B — Record money on the case panel

Status: IN_PROGRESS on `feat/feat-cas-02-b` (author Claude, 2026-12-04). Consumes the merged `updateFindingCaseMoney` (A1) and the FEAT-CAS-01 Slice B panel unchanged in its states; no API, contract or migration change.

Scope: on `/reconciliation/findings/{id}` the "Số tiền" section (FEAT-CAS-01 D10, `CASE_SECTIONS`) keeps the four read-only levels and gains a form to record the verified (`verified_vnd`) and carrier-accepted (`accepted_vnd`) amounts. The received amount is never editable (D9, BR-BNK-04); the section says it comes only from bank or payment evidence.

Decisions (author, 2026-12-04, under the Operator's standing authorization; the reviewer may challenge any):

10. **D10 — Section actions.** A section body receives the decoded case and the panel's actions. The panel's `useFindingCase` gains `recordMoney`, which sends the PATCH through the same owner-bound `sessionRequest` (FEAT-CAS-01 D11, now also allowing `PATCH`) and settles it like a read: a 200 case replaces the panel's case, a 401 for the stored session signs out through the existing 401 handoff (`session-handoff.ts`, so the lookup code survives AppShell's remount), and an answer for a replaced session shows the replaced state. No other panel state changes.
11. **D11 — Input.** Each field takes whole VND, plain (`1250000`) or grouped with `.` or spaces (`1.250.000`), optionally ending in `đ`; anything else (a fraction, a sign, letters) is a field error, as is a value above 9007199254740991. A field left empty for a level never recorded is not sent; emptying a recorded level is a field error (A1: a level cannot be cleared, a correction records the right amount). Only levels whose value differs from the case are sent; if none differs, "Không có thay đổi" and nothing is sent. Amounts are sent as JSON integers, never strings or floats.
12. **D12 — Closed case.** In DISMISSED, CLOSED_RECOVERED and CLOSED_UNRECOVERED the form is not shown (A1 D5); the section says the money of a closed case cannot change.
13. **D13 — Answers.** 200: the section shows the stored levels and "Đã lưu" with the lookup code. 409 `CASE_CLOSED`: the case was closed meanwhile, nothing was written, reload. 403: this account lacks the permission to record money (`claim:verify_submit`), nothing was written; the read view stays. 404: the finding is outside the account's write scope or gone. 400 or 413: refused, nothing written. Any other 409, 5xx, a network failure or an off-contract answer: the outcome is unknown, and saving again is safe because the same amounts change nothing (A1 D6). Only `error.code` is read; server text is never shown.

Deferred: recording `received_vnd` (needs bank/payment evidence; FEAT-CAS-03 recovery / BNK allocations), a money history view (needs a case timeline read; FEAT-CAS-01 A3), and hiding the form for accounts without `claim:verify_submit` (the web session carries no permission list; the 403 answer says so instead).

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-02-06 | B. Finance enters a verified and an accepted amount and saves. | One PATCH with only the changed levels as JSON integers and the bearer token; 200 shows the stored levels and "Đã lưu" with the lookup code; a second press while saving sends nothing. | web unit + e2e (stubbed HTTP) |
| AC-CAS-02-07 | B. A fraction, letters, a negative or unsafe amount, an emptied recorded level, nothing changed; a closed case. | Field error or "Không có thay đổi"; nothing sent. A closed case shows no form. `received_vnd` is never an input. | web unit + e2e |
| AC-CAS-02-08 | B. 409 `CASE_CLOSED`, 403, 404, 400, 413, other 409, 5xx, network failure, off-contract 200. | Dedicated notice per answer with the lookup code, never server text; the read view stays; the unknown outcome allows saving again. | web unit + e2e |
| AC-CAS-02-09 | B. A 401 on save, and an answer for a session another tab replaced. | Signs out and shows sign-in with the lookup code; a replaced session's answer is not used and does not sign out. | web unit + e2e |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Money levels (this branch) | Columns, record operation, view, contract, AC-01…05. About 300 production lines incl. contract. |
| B — Screen (`feat/feat-cas-02-b`) | The entry form for the verified and accepted levels in the case panel (D10–D13, AC-06…09). The four read-only levels shipped with FEAT-CAS-01 Slice B. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement columns, operation and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] The audit row holds ids and integers only; nothing sensitive is logged or returned.
- [x] Money is integer VND; non-integer and unsafe values are refused, never rounded. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-money.unit.spec.ts src/finding-cases/finding-case-guard.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAS-02-04 | `apps/api/src/finding-cases/case-money.unit.spec.ts` | RED with the integer-literal check removed from the JSON.parse reviver: `{"verified_vnd":1.0}` and `1e3` were accepted. GREEN: 400 INVALID_AMOUNT. |
| AC-CAS-02-03 | `apps/api/src/finding-cases/case-money.unit.spec.ts` | RED with the closed-state check removed: a DISMISSED case accepted money. GREEN: 409 CASE_CLOSED, nothing written. |
| AC-CAS-02-03, D4 (round 2) | `apps/api/src/finding-cases/finding-case-guard.unit.spec.ts` | RED on the round-1 guard: a malformed, non-JSON, repeated-key or over-1024-byte money body was answered 400/413 by the guard itself (`[400, false]`), before the session and permission guards. GREEN: the guard passes the request on with the reason recorded and the stream consumed. |
| AC-CAS-02-03, D4 (round 2) | `apps/api/src/finding-cases/case-money.unit.spec.ts` | RED on the round-1 controller: a refused body reached `moneyLevelsInput` (400 `INVALID_TYPE`, never 413). GREEN: a shopless or foreign-shop session gets 403 first; a shop session gets the canonical 400 `INVALID_JSON` / 413 `PAYLOAD_TOO_LARGE`; the service is never called. |
| AC-CAS-02-03, D4 (round 2) | `apps/api/src/finding-cases/finding-case-guard.unit.spec.ts` (production `applyBodyParsers` chain on a real Express app) | RED on the first round-2 guard: it set `req._body`, which body-parser 2.4.0 ignores, and passed on a refused body while the stream was unfinished, so the global JSON parser still answered 415 (`charset=iso-8859-1`), 400 (malformed) or 413 (beyond its limit) before the guards. GREEN: a refused body clears `req.body` and drops `content-length` / `transfer-encoding` before passing on, so every case reaches the route with the reason recorded. |
| AC-CAS-02-05, D9 (round 3) | `apps/api/src/finding-cases/case-money.unit.spec.ts` | RED on the round-2 head: `{"received_vnd":5000}` was accepted as a level (no canonical error) and would be stored. GREEN: 400 VALIDATION_ERROR, field `received_vnd`, code EVIDENCE_REQUIRED; the service writes nothing even if handed a received level. |
| AC-CAS-02-01…05 | `apps/api/src/finding-cases/case-money.unit.spec.ts`, `apps/api/src/finding-cases/finding-case-guard.unit.spec.ts`, `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | GREEN: 21 of 21 pass (7 money rows incl. AC-05; the FEAT-CAS-01 unit rows still pass). |
| AC-CAS-01-01, AC-CAS-01-06 (round 4) | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | RED on the round-3 head: the open view carried `verified_vnd: NaN` (fixture without the CAS-02 columns) and `vnd(undefined)` returned NaN. GREEN expected: null levels; a missing column throws 500. Not run locally (bun cannot load the API module graph with the stale `@shipde/config` dist); CI is the gate. |
| AC-CAS-02-06/07 | `apps/web/src/tests/finding-case-money-input.test.ts` | Slice B. RED with every parsed level sent (no comparison with the stored value): unchanged levels were sent and "no change" still sent a PATCH. GREEN: only differing levels, `unchanged` sends nothing. |
| AC-CAS-02-08 | `apps/web/src/tests/finding-case-money-requests.test.ts` | Slice B. RED with the 413 mapping removed: a too-large refusal read as an unknown outcome. GREEN: 413 is `money-rejected`; every refusal has its own notice and lookup code. |
| AC-CAS-02-06…09 | `apps/web/src/tests/finding-case-money-{input,requests}.test.ts` | Slice B GREEN: 11 of 11 pass with `bun test` from `apps/web`; the FEAT-CAS-01 web rows (17) still pass. |
| AC-CAS-02-06…09 | `apps/web/e2e/finding-case-money.interactions.spec.ts` | Slice B. Written and type-checked (`tsc --noEmit` over apps/web); Playwright is not run locally (no Node by rule), CI runs it. |
| AC-CAS-02-01…05 | `apps/api/src/finding-cases/case-money.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1110-finding-case-money.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAS-02 --file docs/product-spec/work-items/FEAT-CAS-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/finding-cases/case-money.unit.spec.ts src/finding-cases/case-money.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `5bfb5b19` | PASS | No P0/P1. |
| 2 | `e5153e21` | CHANGES_REQUIRED | P1: the pre-routing money body reader answered 400/413 before the 401/403 guards (D4). Fixed: the guard records the reason and passes the request on; the controller raises the same envelope after the guards and shop check. Supertest adds 401/403 probes with malformed, non-JSON, repeated-key and oversized bodies. Same class (found on another branch): body-parser 2.4.0 ignores `req._body`, so a refused body passed on mid-stream still reached the global JSON parser; the guard now drops the body headers and clears `req.body`. |
| 3 | `c54413ba` | CHANGES_REQUIRED | P1: an authorized finance user could record `received_vnd` with no bank or payment evidence (BR-BNK-04, binding reviewer rule "Bank receipt is required before money is called received"). Fixed per D9: business rules outrank the Work Item, so A1 refuses `received_vnd` with 400 EVIDENCE_REQUIRED and keeps it null; OpenAPI `FindingCaseMoneyUpdate` drops the field, the operation description names the refusal; AC-CAS-02-05 added (unit RED→GREEN, supertest rows). |
| 4 | `5bfb5b19` (Codex, stale head) + `19e131b2` | FAIL | 3 P1 on the round-1 head. (a) Malformed/oversized PATCH body answered 400/413 before 401: already fixed in round 2 (D4; the guard records the reason, the controller raises it after the session, permission and shop checks); the round-3 review confirmed it at `c54413ba`. (b) `received_vnd` recorded without bank/payment evidence: already fixed in round 3 (D9, 400 EVIDENCE_REQUIRED). (c) Real: the FEAT-CAS-01 unit fixture omitted the three new columns, so `vnd(undefined)` returned NaN in the open view. Fixed: `vnd()` fails closed (non-retryable 500) on a non-bigint, the fixture returns the columns as null like Prisma, AC-CAS-01-01 asserts all three are null, and a new AC-CAS-01-06 row asserts a missing column throws 500. Merged origin/main (`FindingCasesModule` now imports the shared `PrismaModule`). |
| 5 | pending | pending | — |

## Residual limitations

Which state transition records which level is FEAT-CAS-03; until then money can be recorded in any open state. `received_vnd` is always `null` in A1 (D9); recording it from bank/payment evidence is a later slice. The branch is stacked on FEAT-CAS-01 and merges after it. The HTTP + PostgreSQL suite was not executed locally.
