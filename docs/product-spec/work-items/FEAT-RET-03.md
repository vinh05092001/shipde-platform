# FEAT-RET-03 — Warehouse staff record the condition of a returned parcel once, against its scan receipt

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RET-03` |
| Feature ID | `FEAT-RET-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 77, S06, Returns |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-RET-02` Slice A1 (scan receipt, merged with Slice A1 of this Work Item in #850). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order scope rule (`apps/api/src/orders/order-scope.ts`), `lockAndAuthorizeActor` and the foundation `return_records`, `shipments` and `order_items` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. The checklist is the first evidence of a damaged, wrong or short return and later feeds the issue case and claim (FEAT-RET-06, FEAT-CLM). A second or altered checklist, or one written for another shop's or warehouse's parcel, corrupts that evidence. No money moves and no carrier is called. |
| Allowed paths | B: `apps/web/src/app/returns/scans/[id]/condition/page.tsx`, `apps/web/src/features/return-condition/return-condition-api.ts`, `apps/web/src/features/return-condition/ReturnConditionPanel.tsx`, `apps/web/src/features/return-condition/ReturnConditionScreen.tsx`, `apps/web/src/tests/return-condition.test.ts`, `apps/web/e2e/return-condition.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/return-scans/**`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1040-return-condition-checklist.txt`, `apps/api/test-manifest/1041-return-condition-corrections.txt`, `prisma/schema.prisma`, `prisma/migrations/20261203181500_feat_ret_03_return_condition_checklist/**`, `prisma/migrations/20261206290000_feat_ret_03_a2_condition_corrections/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-ret-03-b-condition-ui` |
| Implementation checkout | B: `.worktrees/20261205-ret03b-delivery` from `origin/main` `c28cbac55`. |
| Pull Request | A1 merged (#850). A2 merged on main. B pending: proposed title `[FEAT-RET-03] Slice B: return condition checklist and second-person correction UI (SCR-RET-01)`. |

## Business outcome

After scanning a returned parcel (FEAT-RET-02), the warehouse operator answers five questions: is the outer package intact, is the seal intact, are the goods the goods shipped, how many units came back and are the goods damaged. The shop gets one checklist for that receipt, stamped with server time and operator, with the expected unit count from the order and a clear verdict (`OK` or `ISSUE` with the list of issues). A resend from the offline queue replays the same checklist; a second, different checklist is refused. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RET-01 Return receiving](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-03 Condition checklist: package/seal/item/quantity/damage. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-RET-01: scan → validate → checklist → direct evidence → issue case → confirm. |
| [Processes](../docs/02-business/END-TO-END-PROCESSES.md) | PR-04 step 4: operator completes condition checklist. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Return receipt `SCANNED → INSPECTING → RECEIVED_OK / RECEIVED_WITH_ISSUE`; the checklist is the inspection record, the final confirm follows evidence (FEAT-RET-04) and is out of A1. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Receive return/evidence (Owner A, Warehouse A). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-IDEM-01 idempotency key lineage. |
| [Screens](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | SCR-RET-01: shipment/item expectation, condition checklist. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | E2E-06: returning → scan → damage evidence → case → claim package. |
| [Test data](../docs/08-testing/TEST-DATA-MOCKS.md) | Return: valid, duplicate, wrong tenant/warehouse and damaged. |

## Preconditions and dependencies

A receipt is a `return_records` row of the shop with `received_at` set, created by `scanReturn` (FEAT-RET-02) or a legacy receipt. Scope, the RepeatableRead wrapper, the permission and the canonical body reader and error filter are reused from FEAT-RET-02 unchanged except for the additions in D8.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is the checklist command.** `POST /api/v1/returns/scans/{receipt_id}/condition` (operation `recordReturnCondition`), the receipt id being the `id` returned by `scanReturn`. Evidence capture (FEAT-RET-04), the issue case (FEAT-RET-06), the final receipt confirm and SCR-RET-01 are later work.
2. **D2 — Input.** The body is exactly `package` (`INTACT`, `DAMAGED`), `seal` (`INTACT`, `BROKEN`, `NONE`), `item` (`MATCHES`, `WRONG_ITEM`, `EMPTY`), `received_quantity` (integer 0…99999) and `damage` (`NONE`, `MINOR`, `MAJOR`). Unknown keys, wrong types and values outside the lists are 400 `VALIDATION_ERROR` naming the fields, echoing no value. A number literal with a fraction or exponent (`3.0`, `3e0`, which `JSON.parse` turns into 3) is refused on the raw text as 400 `NOT_INTEGER` naming the top-level key that holds it (`received_quantity`; `body` only when no key holds it), after the guards (D5): the shared reader only notes the field and passes the parsed body on, and this route raises it. FEAT-RET-02 ignores the note, so its guard order (401/403 first, FEAT-RET-02 D4) and its `waybill` `INVALID` for `{"waybill":1.5}` (FEAT-RET-02 D2) stay exactly as at its base. No free-text note in A1: notes belong to the issue case.
3. **D3 — Verdict.** `EMPTY` and a count of 0 must agree (400 `INCONSISTENT` otherwise; also a DB CHECK). The expected count is the sum of the order's item quantities when the order shipped as exactly one parcel; a split order or an order without items gives `null` and result `UNVERIFIED`. Issues: `PACKAGE_DAMAGED`, `SEAL_BROKEN`, `WRONG_ITEM`, `EMPTY_PARCEL`, `QUANTITY_SHORT`, `QUANTITY_OVER`, `GOODS_DAMAGED` (any damage). A parcel without a seal (`NONE`) and an unknown expectation are recorded facts, not issues, because many shops do not seal parcels and the server cannot invent an expectation. Outcome is `ISSUE` when any issue exists, otherwise `OK`; it is stored, and the issue list is re-derived from the stored answers.
4. **D4 — One checklist, offline replay.** A receipt has at most one checklist (unique `return_record_id`), immutable in A1; corrections are a later slice. `Idempotency-Key` (16…128 characters, required) is stored with a SHA-256 of the receipt id and normalised answers, unique per shop. The path receipt id is lower-cased before the lookup, the hash and the comparison, because PostgreSQL reads a UUID in any letter case: every spelling of one receipt is the same receipt. The same key and answers replay the checklist (201); the key with other answers or another receipt is 409 `IDEMPOTENCY_CONFLICT`; any other checklist for a checked receipt is 409 `CONDITION_ALREADY_RECORDED` with `check_id`.
5. **D5 — Permission, ownership and scope.** `shipment:receive_return`, no new permission. Guards run first; a session without its own shop or a platform admin is 403 before the path, key or body is used. Inside the transaction `lockAndAuthorizeActor` re-reads session, user, role and permissions (401 `SESSION_INVALID` with `LOGIN`). The receipt is looked up by id inside the session shop and must be scanned (`received_at` set); a foreign, unknown, unscanned or malformed id, or a parcel the caller cannot read, is one 404 `RESOURCE_NOT_FOUND`. Checking is a write with the same rule as receiving (FEAT-RET-02 D5): tenant-wide search alone is 403 `SCOPE_FORBIDDEN`.
6. **D6 — Concurrency.** One RepeatableRead snapshot (`inScopeSnapshot`) decides actor, receipt, scope, key, prior checklist, expected count, write and audit. Two concurrent checklists of one receipt or with one key race on the unique indexes; the loser's P2002 is retried once in a new snapshot, which replays the key or answers 409 `CONDITION_ALREADY_RECORDED`.
7. **D7 — Audit.** One `RETURN_CONDITION_RECORD` row per checklist with the return record id, the closed outcome and, only when it is a UUID, the correlation id. No waybill or free text.
8. **D8 — Transport, reusing FEAT-RET-02.** The route lives under `/api/v1/returns/scans/`, so the RET-02 route-scoped body reader (4 KiB, 413/400/415 canonical) reads its body; that reader additionally notes the top-level field holding a non-integer number literal on the request and still passes the body on; it never answers for it, so guards run first and RET-02 behaves as at its base (D2). A path guard rewrites an undecodable receipt segment (`%FF`) to a fixed unknown id, so it gets the canonical 404 after the guards instead of Express's 400. The RET-02 catch-all filter is reused and also passes a UUID `check_id`. Responses are written with `res.end` and `private, no-store`.

### Slice A2 decisions (2026-12-04, Claude, under the Operator's standing authorization)

9. **D9 — Read.** `GET /api/v1/returns/scans/{receipt_id}/condition` (operation `getReturnCondition`) returns the checklist as A1 shows it, its `revision` and its corrections, oldest first. Same permission, session-shop and 404 rules as D5, except that reading needs only read access: tenant-wide search may read what it may see. A scanned receipt without a checklist is 404 `CONDITION_NOT_RECORDED` with next action `RECORD_CHECKLIST`. Responses are `private, no-store`, no ETag.
10. **D10 — Correction is a second person's act.** `POST /api/v1/returns/scans/{receipt_id}/condition/corrections` (operation `correctReturnCondition`) replaces the five answers. The RBAC matrix has no supervisor permission for returns and the approval rules ask for a reviewer different from the author, so the corrector must hold `shipment:receive_return` with write access (D5) and must not be the user who last wrote the checklist (the checker, or the last corrector): that user gets 403 `SECOND_PERSON_REQUIRED`. A single-user shop cannot correct; this is recorded, not worked around.
11. **D11 — Input and history.** The body is the five A1 answers (same D2 rules and messages), `reason` (`MISCOUNTED`, `MISREAD`, `FOUND_LATER`; no free text) and `revision`, the revision being corrected (integer ≥ 1). The expected count stays the one stored at checking; the outcome is re-derived from the new answers (D3). Answers equal to the current ones are 400 `NO_CHANGE` naming `body`. Each correction stores the replaced answers and outcome, the reason, the new revision, server time and corrector in an append-only `return_condition_corrections` row; the checklist row carries the current answers, `revision`, `corrected_at` and `corrected_by`. `checked_at`/`checked_by` stay the original checker's.
12. **D12 — Idempotency and concurrency.** `Idempotency-Key` (16…128, required) is stored on the correction with a SHA-256 of the lower-cased receipt id, revision, reason and answers, unique per shop. The same key and body replay with 200 and the current checklist; the key with another body or receipt is 409 `IDEMPOTENCY_CONFLICT`. A `revision` that is not the current one is 409 `CONDITION_REVISION_STALE` with `check_id` and next action `RELOAD_CHECKLIST`. One RepeatableRead snapshot decides everything; two corrections of one revision race on the unique `(check_id, revision)` index or on the row update: the loser is retried once in a new snapshot, which answers stale or replays its key.
13. **D13 — Audit.** One `RETURN_CONDITION_CORRECT` row per correction with the return record id, the new revision, the reason, the previous and new closed outcomes and, only when a UUID, the correlation id.

## Author boundary and scope

In scope: `recordReturnCondition`; the `return_condition_checks` table with CHECKs and unique indexes; OpenAPI and generated types; unit and HTTP + PostgreSQL tests.

Out of scope in A1: checklist corrections or reads (A2). Out of scope in A2: a configurable supervisor permission, notifications, free-text notes; and in both: the receipt's final state (`RECEIVED_OK`/`RECEIVED_WITH_ISSUE`), evidence media (FEAT-RET-04), issue cases (FEAT-RET-06), per-item checklists, events, reports and SCR-RET-01.

## Business rules and edge cases

- The tenant comes only from the session; another shop's receipt is the same 404 as an unknown one.
- A receipt has at most one checklist, whatever the number of devices or keys.
- An unscanned return record (expected only) cannot be checked.
- An empty parcel counts 0, and 0 means empty.

## API, event and data impact

New operation `recordReturnCondition` with schemas `ReturnConditionInput`, `ReturnConditionChecklist`, `ReturnConditionChecklistEnvelope` and `ReturnConditionConflictError`; generated types exported from `@shipde/contracts`. Migration `20261203181500_feat_ret_03_return_condition_checklist` creates `return_condition_checks` (FKs to `merchants` and `return_records` with cascade, explicit IN-list CHECKs, the empty/zero CHECK, key and hash CHECKs, unique `return_record_id` and unique `(merchant_id, idempotency_key)`). No event, job or change to another operation's contract.

## WHERE (key files)

- `apps/api/src/return-scans/return-conditions.service.ts:60` — key, retry once on a unique violation.
- `apps/api/src/return-scans/return-conditions.service.ts:79` — one snapshot: authorise, receipt, scope, key, prior, expectation, write, audit.
- `apps/api/src/return-scans/return-condition-input.ts:54` — strict answers and the empty/zero rule.
- `apps/api/src/return-scans/return-condition-input.ts:120` — issues and outcome.
- `apps/api/src/return-scans/return-scan-body-parser.ts:54` — non-integer number literals refused.
- `apps/api/src/return-scans/return-condition-path-guard.ts:26` — undecodable receipt id.
- `prisma/migrations/20261203181500_feat_ret_03_return_condition_checklist/migration.sql:1` — table, CHECKs, unique keys.
- `apps/api/src/return-scans/return-condition-corrections.service.ts` — A2 read (D9) and correction snapshot: key, stale revision, second person, no change, history, update, audit (D10–D13).
- `apps/api/src/return-scans/return-condition-correction-input.ts` — A2 body, key hash and history view.
- `apps/api/src/return-scans/return-condition-receipt.ts` — the scanned-receipt lookup shared by A1 and A2 (D5, D9).
- `prisma/migrations/20261206290000_feat_ret_03_a2_condition_corrections/migration.sql:1` — revision columns, append-only corrections table.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-03-01 | A1. The owner records a clean checklist against a scanned receipt whose order shipped 3 units in one parcel. | 201; one checklist with server `checked_at` and the user as `checked_by`; expected 3, `MATCH`, outcome `OK`, no issues; one audit row with ids and outcome only; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RET-03-02 | A1. Damaged package, broken seal, wrong item, short, over, empty, goods damage; no seal; split order or no items. | Each unclean answer is its issue and outcome `ISSUE`; `NONE` seal stays `OK`; unknown expectation is `UNVERIFIED`, not an issue. | unit |
| AC-RET-03-03 | A1. The same checklist resent; another key for the same receipt; the key reused with other answers; two devices racing. | Replay returns the same checklist; 409 CONDITION_ALREADY_RECORDED with check_id; 409 IDEMPOTENCY_CONFLICT; exactly one 201 and one 409, one checklist. | unit + integration |
| AC-RET-03-04 | A1. Another shop's receipt, an ungranted warehouse, an unknown, unscanned, malformed or undecodable id, tenant-wide search only, a role without the permission. | One 404 RESOURCE_NOT_FOUND for the first group; 403 SCOPE_FORBIDDEN; 403 FORBIDDEN. Nothing written on refusal. | unit + integration |
| AC-RET-03-05 | A1. Unknown field, value outside a list, string or out-of-range count, EMPTY with a count, `3.0`/`3e0`, short key, body over 4 KiB; no session; a revoked session. | 400 VALIDATION_ERROR naming fields only (INCONSISTENT for the empty rule); 413; 401; 401 SESSION_INVALID with LOGIN; all canonical, no value echoed. | unit + integration |
| AC-RET-03-06 | A2. The owner reads a checked receipt; a scanned receipt without a checklist; another shop's, unknown or malformed id; a role without the permission; tenant-wide search only. | 200 with the checklist, `revision` 1 and no corrections; 404 CONDITION_NOT_RECORDED; one 404 RESOURCE_NOT_FOUND; 403 FORBIDDEN; tenant-wide search reads (200). no-store. | unit + integration |
| AC-RET-03-07 | A2. A second user corrects a short count to the expected count with reason `MISCOUNTED`. | 200; answers, outcome `OK` and `revision` 2 are current; one correction holds the replaced answers, `ISSUE`, the reason, server time and corrector; one RETURN_CONDITION_CORRECT audit row with ids and closed values only. | unit + integration |
| AC-RET-03-08 | A2. The checker corrects their own checklist; a stale `revision`; answers equal to the current ones; ungranted warehouse or tenant-wide search only. | 403 SECOND_PERSON_REQUIRED; 409 CONDITION_REVISION_STALE with check_id; 400 NO_CHANGE; 403 SCOPE_FORBIDDEN. Nothing written on refusal. | unit + integration |
| AC-RET-03-09 | A2. The same correction resent; its key reused with another body; unknown field, bad reason or revision, `2.0` revision, EMPTY with a count. | 200 replay with the current checklist and no second correction; 409 IDEMPOTENCY_CONFLICT; 400 VALIDATION_ERROR naming fields only. | unit + integration |
| AC-RET-03-10 | B. Strict closed-schema decoders for checklist and versioned condition records (EMPTY/0 invariant, OK/issues invariant, revision/corrections length) and quantity parser. | Valid v1 and v2 records decode cleanly; inconsistent shapes return null. | unit |
| AC-RET-03-11 | B. Real Chromium checklist screen opens 5-question form on `CONDITION_NOT_RECORDED`, submits with `Idempotency-Key`, shows verdict/issues, surfaces `SECOND_PERSON_REQUIRED` on self-correction, handles 404/403/401. | 0 axe violations; initial checklist submits cleanly and renders OK verdict; 403 second-person notice hides raw server text; 404/403/401 recover cleanly. | interaction, Chromium |

## UI states

Slice B ships `/returns/scans/[id]/condition` (SCR-RET-01 condition checklist) inside `SessionScreen`: loading, initial 5-question inspection form (with EMPTY <-> 0 guard and `Idempotency-Key`), recorded checklist view with OK/ISSUE badge and issue chips, second-person correction panel with reason selector and history table, `403 SECOND_PERSON_REQUIRED` and `409 CONDITION_REVISION_STALE` recovery notices, 404 not-found, 403 `ForbiddenPanel`, and 401 `signed-out`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Checklist (merged, #850) | Checklist command, verdict, one per receipt, scope, contract, AC-01…05. |
| A2 — Read and correct (merged) | `getReturnCondition` and `correctReturnCondition` with a second-person rule, stale-revision refusal, key replay and append-only history; contract, migration, AC-06…09. |
| B — Screen (this branch) | `/returns/scans/[id]/condition` checklist and correction UI on SCR-RET-01 with strict decoders, unit tests and Chromium specs. AC-10…11. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests; implement the module, migration and contract; unit rows GREEN with causal RED.
- [ ] T03 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T04 — Record D9–D13 and the A2 matrix (AC-RET-03-06…09).
- [x] T05 — Write the A2 tests; implement read, correction, migration and contract; unit rows GREEN with causal RED.
- [ ] T06 — Run the A2 HTTP + PostgreSQL suite (`1041-return-condition-corrections.txt`) in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row holds ids and a closed outcome only; nothing sensitive is logged or returned.
- [x] No money field; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/return-scans/return-conditions.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RET-03-02 | `return-conditions.unit.spec.ts` | RED with the goods-damage issue removed: a `MINOR` damage checklist lost `GOODS_DAMAGED`. GREEN: pass. |
| AC-RET-03-03 | `return-conditions.unit.spec.ts` | RED with the key replay removed: the resent checklist got 409 instead of its checklist. GREEN: pass. |
| AC-RET-03-04 | `return-conditions.unit.spec.ts` | RED with the `received_at` filter removed: an unscanned record was checked. GREEN: pass. |
| AC-RET-03-05 | `return-conditions.unit.spec.ts` | RED with the non-integer literal check removed: `{"q":3.0}` was accepted. GREEN: pass. |
| AC-RET-03-03 (round 1 fix) | `return-conditions.unit.spec.ts` | RED with the receipt id hashed as sent: the upper-case spelling of a recorded receipt with the same key and answers got 409 `IDEMPOTENCY_CONFLICT`. GREEN: replays the checklist. |
| AC-RET-03-05 (round 1 fix) | `return-conditions.unit.spec.ts`, `return-scan-http.unit.spec.ts` | RED with the reader's field naming removed: `received_quantity: 3.0` and RET-02 `{"waybill":1.5}` were reported as `body`. GREEN: they name `received_quantity` and `waybill`. |
| AC-RET-03-05 (round 2 fix) | `return-scan-http.unit.spec.ts`, `return-conditions.unit.spec.ts` | RED with the round-1 reader: RET-02 `{"waybill":1.5}` was answered 400 `waybill` `NOT_INTEGER` by the reader (before any guard) instead of continuing; the checklist controller never reached its shop check. GREEN: the reader passes the body on; a shop-less session gets 403 before the fraction; an authorized checklist gets 400 `received_quantity` `NOT_INTEGER`; an authorized RET-02 scan gets 400 `waybill` `INVALID`. Supertests add no-session 401 for both fraction bodies. |
| AC-RET-03-05 (round 3 fix) | `return-scan-http.unit.spec.ts` | RED with the truthiness check on the noted field: a checklist with an extra top-level `"":1.5` lost the note (`nonIntegerFieldOf` gave `null`) and got `UNKNOWN_FIELD` for `""`. GREEN: the note is kept on presence (`!== undefined`) and the authorized checklist gets 400 `""` `NOT_INTEGER`. |
| AC-RET-03-01…05 | `return-conditions.unit.spec.ts` with the RET-02 unit files | GREEN: 13 of 13 pass (5 RET-03, 8 RET-02 incl. the RET-03 D2 wiring case). |
| AC-RET-03-08 (A2) | `return-condition-corrections.unit.spec.ts` | RED with the last-writer check removed: the checker corrected their own checklist (no 403 SECOND_PERSON_REQUIRED). GREEN: pass. |
| AC-RET-03-09 (A2) | `return-condition-corrections.unit.spec.ts` | RED with the key replay removed: the resent correction got 403 SECOND_PERSON_REQUIRED instead of the current checklist. GREEN: pass. |
| AC-RET-03-06…09 (A2) | `return-condition-corrections.unit.spec.ts` with the return-scans unit files | GREEN: `bun test ./src/return-scans/*.unit.spec.ts` 18 of 18 pass (5 A2). |
| AC-RET-03-06…09 (A2) | `return-condition-corrections.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1041-return-condition-corrections.txt`. |
| AC-RET-03-01…05 | `return-conditions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1040-return-condition-checklist.txt` for the isolated gate. |
| AC-RET-03-10 | `apps/web/src/tests/return-condition.test.ts` | B GREEN (2026-12-05): `bun src/tests/return-condition.test.ts` passed all checklist, record and quantity parser checks. |
| AC-RET-03-11 | `apps/web/e2e/return-condition.interactions.spec.ts` | B GREEN (2026-12-05): 5/5 serial Chromium tests passed (initial form + `Idempotency-Key` submit + 0 axe violations, 403 `SECOND_PERSON_REQUIRED` notice, 404 not-found, 403 forbidden, 401 signed-out). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-03 --file docs/product-spec/work-items/FEAT-RET-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/return-scans/return-conditions.unit.spec.ts src/return-scans/return-conditions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Codex): CHANGES_REQUIRED. P1 an upper-case receipt id replay was a 409 conflict; fixed by hashing and comparing the lower-cased id (D4). P1 a fraction or exponent literal named `body`, not the field, on both routes; fixed by the reader naming the top-level key (D2, FEAT-RET-02 D2 restored).
- Review round 2 (Codex): CHANGES_REQUIRED. P1 the shared reader refused `{"waybill":1.5}` with 400 before the session guard (FEAT-RET-02 D4) and changed RET-02's `waybill` code from `INVALID` to `NOT_INTEGER` (FEAT-RET-02 D2); fixed by the reader only noting the non-integer field and passing the body on, RET-03 raising `NOT_INTEGER` in its validator after the guards, and RET-02 ignoring the note (its reader responses are back to the RET-02 base) (D2, D8).
- Review round 3 (Codex): CHANGES_REQUIRED. P1 the reader stored the non-integer note with a truthiness check, so a fraction under the empty top-level key `""` was dropped and answered `UNKNOWN_FIELD` instead of `NOT_INTEGER` naming `""`; fixed by storing the note on presence (`!== undefined`). The reader, the note lookup, the controller and `conditionInput` were checked for other truthiness tests on field names; none remained (D2).
- Review round 4: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

The checklist cannot be read back or corrected in A1; A2 adds both. A single-user shop cannot correct a checklist (D10). The expected count is unknown for split orders. The receipt's final state is not moved. The HTTP + PostgreSQL suite was not executed locally. The branch is stacked on the unmerged FEAT-RET-02 A1 and must merge after it.
