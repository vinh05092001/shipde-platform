# FEAT-BNK-03 — Many-to-many allocation of bank receipts to carrier settlement batches

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BNK-03` |
| Feature ID | `FEAT-BNK-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 113, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on the PASSed, unmerged `FEAT-IMP-05` A1 (`feat/feat-imp-05-a1` at `53ced3d8`, bank statement lines, merged with main `7f5cedcd`), which carries the merged `FEAT-IMP-04` A1 carrier statement batches. Independent of the unmerged `FEAT-BNK-01` exact-reference links and `FEAT-BNK-02` suggestions. Uses merged sessions and RBAC (`FEAT-RBAC-01`) and the carrier account scope filter (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. An allocation counts money as received for a carrier batch: allocating more than a bank transaction holds, or more than a batch is owed, would prove receipts that never happened (BR-BNK-03, BR-BNK-04), and a link to another shop's or an out-of-scope account's batch leaks settlement data. |
| Allowed paths | Slice B: `apps/web/src/features/bank-allocations/**`, `apps/web/src/app/reconciliation/bank-allocations/**`, `apps/web/src/tests/bank-allocations.test.ts`, `apps/web/e2e/bank-allocations.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/bank-allocations/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/bank-statements/bank-statement-body-parser.ts`, `apps/api/test-manifest/1460-bank-allocation.txt`, `apps/api/test-manifest/1461-bank-allocation-a2.txt`, `prisma/schema.prisma`, `prisma/migrations/20261205120000_feat_bnk_03_bank_allocations/`, `prisma/migrations/20261205130000_feat_bnk_03_allocation_reversals/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-bnk-03-b-allocations-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `5aafd59d6`. A2: `.worktrees/bnk03a2`. |
| Pull Request | A1 #874 (merged), A2 merged. Slice B pending, proposed title `[FEAT-BNK-03] Slice B: many-to-many bank allocation UI (/reconciliation/bank-allocations)`. |

## Business outcome

A shop's accountant confirms which carrier settlement batches an inbound bank transfer pays and how much of it goes to each: one transfer can pay several batches, and one batch can be paid by several transfers. Each link records its own amount in whole VND. The shop can never allocate more than the transfer brought in, nor more than the carrier owes on the batch, even when two people allocate at the same moment. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BNK-03: amount on each link; allocation constraints. FEAT-BNK-01 (exact reference) and FEAT-BNK-02 (suggestion) are separate. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BNK-02: many-to-many links require an allocated amount. BR-BNK-03: the sum allocated from a transaction cannot exceed its amount. BR-BNK-04: received amounts need bank evidence. |
| [UC-BNK-01](../docs/02-business/USE-CASES.md) | Actor FINANCE: allocate amounts → validate totals → confirm; total allocation cannot exceed the transaction amount. |
| [AC-BNK-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | One transaction allocated across several batches beyond its amount is rejected. |
| [SCR-BATCH-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | The allocation editor supports many-to-many and validates transaction limits. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Allocate bank receipt": Owner and Finance (`reconciliation:allocate_bank_receipt`, also held by ACCOUNTANT). Correction after confirmation needs a Finance approver (A2). |
| [Data model](../docs/04-data/schema.dbml) | `batch_bank_allocations`: tenant, batch, bank transaction, allocated amount, confirmer. |
| [FEAT-IMP-05](FEAT-IMP-05.md) / [FEAT-IMP-04](FEAT-IMP-04.md) | Staged bank lines keep amount and direction; staged carrier statement lines carry batch reference, COD and fees. |

## Preconditions and dependencies

No `settlement_batches` or `bank_transactions` table exists yet: a batch is a carrier account and batch reference of the shop's STAGED carrier statement imports (FEAT-IMP-04, merged) and a transaction is a line of a STAGED bank statement import (FEAT-IMP-05, PASSed, not merged). This slice stacks on FEAT-IMP-05 and links those staged rows; when promotion lands (A3) the links move to the promoted rows. The planned `POST /batches/{id}/bank-allocations` stub in the contract needs a batch id that does not exist yet and is left unchanged for A3.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 confirms one link at a time.** `POST /api/v1/bank-allocations` records one confirmed allocation: bank line, carrier account, batch reference, amount. Many-to-many is the sum of links; there is at most one link per (bank line, batch). Links are append-only in A1; changing or removing one is a correction that needs a Finance approver (RBAC matrix) and is A2.
2. **D2 — Eligible lines.** A non-ERROR, non-duplicate CREDIT line of a STAGED bank import of the session shop. A line of a BLOCKED import is 409 `IMPORT_NOT_STAGED`; a DEBIT, ERROR or duplicate line is 409 `LINE_NOT_ELIGIBLE`. A foreign or unknown line is 404 (field `bank_line_id`).
3. **D3 — Strict body.** Closed keys; UUID ids; `batch_ref` in the carrier statement's format and compared exactly; `amount_vnd` a whole number of VND from 1 to 2^53−1 written as a plain integer literal. A route-scoped reader sets the body aside unread (FEAT-IMP-05's deferred reader); after the guards and the shop check (D7) the controller reads at most 4 KB and refuses bad JSON, a wrong media type and duplicated keys with the canonical 400, a larger body with 413, and turns `1.0`, `1e3` and unsafe literals into an invalid amount, because `JSON.parse` would otherwise round them silently.
4. **D4 — Batch identity and scope.** The batch is the account's latest STAGED carrier statement revision that carries the reference; its net transfer is the COD minus the fees of that revision's non-ERROR lines (the same rule as FEAT-BNK-02). The account must be inside the caller's grants (`accountScope`, as the carrier statement import); an out-of-scope, foreign or unknown account and an unknown reference are the same 404 with an identical body (one `fields` entry, `carrier_account_id`), and for an inaccessible account the batch is not read.
5. **D5 — Allocation constraints and concurrency.** The amount must fit the line's remaining amount (BR-BNK-03) and the batch's remaining net (no over-allocation of either side); a batch whose net is zero or less takes nothing. READ COMMITTED: the line row is locked `FOR UPDATE`, then the account scope is checked, then a transaction advisory lock on (shop, account, reference) is taken, then the latest batch revision (its net) and both sums are read, so every statement after the waits sees revisions and allocations committed meanwhile. Every request takes exactly one line lock and then one batch lock, so no lock cycle forms. Sums are compared by subtraction, never by adding.
6. **D6 — Replay.** The same link with the same amount returns the stored allocation with 200 and current totals, writing nothing; another amount is 409 `ALLOCATION_EXISTS`. A unique key on (shop, line, account, reference) backs this; a lost race (P2002) is 409 `CONFLICT`, retryable.
7. **D7 — Permission and audit.** `reconciliation:allocate_bank_receipt`. A session without its own shop is 403 before the body is read. Write route: `lockAndAuthorizeActor` in the transaction, then the session is re-read with every SessionGuard rule (inactivity included) and answers 401 `SESSION_INVALID` with `next_action: LOGIN`. One audit row per new link with ids and amounts only (no transaction id or reference); the correlation id is kept only when it is a UUID.
8. **D8 — Money.** BIGINT values are converted only inside 0…2^53−1 (a batch net may be negative down to −(2^53−1)); anything else fails closed with 500 `INTERNAL_ERROR`, not retryable. SQL is tagged `$queryRaw` with bound values.
9. **D9 — Transport.** Errors reuse FEAT-IMP-05's catch-all filter (canonical envelope, class-name-only logs, 5xx without detail). Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304).
10. **D10 — Batch revisions.** The link stores the carrier statement import whose net was checked. A later carrier revision that lowers the batch net can leave a batch over-allocated; the response then shows a negative `batch_remaining_vnd`, and A2 flags such a batch (D11).

### Slice A2 decisions (Claude, 2026-12-04, Operator's standing authorization)

11. **D11 — Listing.** `GET /api/v1/bank-allocations` takes exactly one selector: `bank_line_id`, or `carrier_account_id` with `batch_ref` (no other query key; otherwise 400 `VALIDATION_ERROR`). Grant `reconciliation:allocate_bank_receipt`, the shop from the session only (shopless 403). Line side: the shop's line (404 field `bank_line_id` otherwise); a DEBIT, ERROR or duplicate line is 409 `LINE_NOT_ELIGIBLE` (D2; an import that is no longer STAGED can still be listed); totals count every live link of the line, items show only links to accounts inside the caller's grants. Batch side: the account scope and the latest STAGED revision of D4, with the same identical 404; totals are the batch net, allocated and remaining, and `over_allocated: true` when a later revision lowered the net below what is allocated (D10 flag). Items are oldest first, at most 200, with `has_more`. No lock: a READ COMMITTED read at that moment. `Cache-Control: private, no-store`.
12. **D12 — Reversal grant.** `POST /api/v1/bank-allocations/{id}/reverse` removes a confirmed link. The RBAC matrix asks a Finance approver plus audit for a correction after confirmation, so the route needs both `reconciliation:allocate_bank_receipt` and the Finance approver grant `reconciliation:approve_rate_policy` (the grant FEAT-BAT-03 uses for "Finance approver plus reason"): Owner and Finance may reverse, Accountant may not. The matrix does not ask for a different person, so the approver may be the allocator.
13. **D13 — Reversal record.** In one transaction the link is copied, every field kept, to a new `bank_allocation_reversals` row (keyed by the link id, with the reverser, a listed `reason_code` and a required `note`) and deleted from `bank_allocations`. Its amount is freed on both sides and the same (line, batch) pair can be allocated again as a new link; A1's sums read only live links and need no change. The reversal does not check the line's or batch's state: removing a link can only free amounts.
14. **D14 — Reversal concurrency and replay.** The link row is locked `FOR UPDATE`; a request that waited for a reversal committed meanwhile finds the link gone and the reversal stored. Reversing an already reversed id with the same `reason_code` and `note` returns the stored reversal with 200 and writes nothing; anything else is 409 `ALLOCATION_REVERSED`. A foreign, unknown or out-of-scope link (account outside the caller's grants, D4) is one identical 404 (field `allocation_id`). A lost race on the reversal key (P2002) is 409 `CONFLICT`, retryable. Locked authorization and the session re-read as D7.
15. **D15 — Reversal body and audit.** Closed keys `reason_code` (`WRONG_BATCH`, `WRONG_AMOUNT`, `WRONG_LINE`, `DUPLICATE`, `OTHER`) and `note` (NFC, 1–500 code points, not blank, no control characters). The route reader sets the body aside unread like A1 (4 KB); after the guards and the shop check the controller reads it (canonical 400 / 413, no value echoed). One audit row `bank_allocation.reversed` with ids, the amount and the reason code; the free-text note stays only in the reversal row.
16. **D16 — Correction deferred.** Changing a link's amount in place is not in A2: a Finance approver reverses the link and an allocator confirms the right amount as a new link. An atomic amount correction is Slice A4.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 or FEAT-IMP-05 modules, `.github/`, gate configs or the lockfile, except the two additive FEAT-IMP-05 body reader exports listed in Allowed paths (round 3, so the allocation route reuses IMP-05's deferred reader instead of a copy).

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Confirm a link (this branch) | Allocation API, table, contract, AC-BNK-03-01…06. Module 525 production lines (service 255, body reader 57, input 75, rules 57, controller 67, module 14) plus 13 in the shared FEAT-IMP-05 reader, migration 46, OpenAPI 151. Above the 400-line target as one cohesive write endpoint whose locks, constraints and strict body cannot ship separately. |
| A2 — List and reverse (this branch) | List a line's or a batch's allocations with remaining amounts and the over-allocated flag (D11); a Finance approver reverses a link with reason and audit (D12–D15); AC-BNK-03-07…11. |
| A3 — Promoted sources | Link promoted `bank_transactions` and `settlement_batches` once FEAT-IMP-05 A3 and FEAT-IMP-04 A3 merge, through the planned batch route. |
| A4 — Correct an amount | Atomic in-place amount correction by a Finance approver (D16). |
| B — SCR-BATCH-01 (this branch) | Many-to-many bank allocation editor and reversal UI at `/reconciliation/bank-allocations`; AC-BNK-03-12. |

## In scope

A1: `POST /api/v1/bank-allocations`, its body reader, the `bank_allocations` table, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests. A2: `GET /api/v1/bank-allocations`, `POST /api/v1/bank-allocations/{id}/reverse` with its body reader, the `bank_allocation_reversals` table, OpenAPI and contract types, unit tests.

## Out of scope

In A2: in-place amount correction (A4) and listing reversal history (the reversal rows and audit keep it). Always: batch bank status (FEAT-BAT-02), confirming suggestions (FEAT-BNK-02 A2), promotion, notifications and any screen.

## Business rules and edge cases

- The tenant comes only from the session; lines and in-scope batches are read only for the session shop.
- A 1 000 000 VND line split 600 000 + 400 000 over two batches is accepted; one more VND on either link is `LINE_OVER_ALLOCATED`.
- A 121 400 VND batch paid 80 000 + 41 400 by two lines is accepted; 41 401 for the second is `BATCH_OVER_ALLOCATED`.
- Two simultaneous allocations from one 100 000 VND line, 60 000 each to two batches: exactly one succeeds.
- `"amount_vnd": 1000.0` is an invalid amount, not 1 000.

## Constitution check

- [x] Every query filters by the session `merchant_id`; batches are read only for in-scope accounts.
- [x] Session, RBAC and permission guards on the route; locked authorization and session re-read in the transaction; cross-tenant negative test.
- [x] Money is integer VND, compared exactly, converted with a fail-closed range check.
- [x] Neither side can be over-allocated, under row and advisory locks.
- [x] Audit rows carry ids and amounts only; logs carry the class name only (shared filter).

## UI states

Slice B adds `/reconciliation/bank-allocations` (SCR-BATCH-01) inside `SessionScreen` covering allocation creation, line-side and batch-side listing with remaining totals and `over_allocated` alerts, Finance-approver reversal with reason code and required note, `409 LINE_OVER_ALLOCATED` / `BATCH_OVER_ALLOCATED` / `LINE_NOT_ELIGIBLE` / `IMPORT_NOT_STAGED`, forbidden (`403`), and signed-out (`401`) recovery states.

## API, event and data impact

New operation `allocateBankLine` and schemas `BankLineAllocationInput`, `BankAllocation`, `BankAllocationResponse`, exported from `@shipde/contracts`. New table `bank_allocations` (additive migration, CHECK on positive amount and reference format) and a tenant-pair unique key on `bank_statement_import_lines` (`IF NOT EXISTS`, shared with FEAT-BNK-01). No outbox event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BNK-03-01 | A1. An eligible line is allocated to an in-scope batch within both limits. | 201 with the link, its amount and both sides' allocated and remaining totals; one audit row without references. | unit + integration, HTTP + PostgreSQL |
| AC-BNK-03-02 | A1. Links from one line would exceed its amount, sequentially or concurrently. | 409 `LINE_OVER_ALLOCATED`; nothing written; concurrent requests cannot both pass. | unit + integration |
| AC-BNK-03-03 | A1. Links to one batch would exceed its net transfer; a batch nets zero or less. | 409 `BATCH_OVER_ALLOCATED`; nothing written. | unit + integration |
| AC-BNK-03-04 | A1. The same link is sent again with the same or another amount. | 200 with the stored link and no write; 409 `ALLOCATION_EXISTS`. | unit + integration |
| AC-BNK-03-05 | A1. No session, a role without the grant, another shop's line, an out-of-scope account, an unknown reference or line, a DEBIT line, a BLOCKED import, an inactive session, an out-of-range stored amount. | 401, 403, 404, 404, 404, 409 LINE_NOT_ELIGIBLE, 409 IMPORT_NOT_STAGED, 401 SESSION_INVALID with LOGIN, 500; canonical envelope. | unit + integration |
| AC-BNK-03-06 | A1. A non-integer literal, a duplicated key, an unknown field, an oversized body. | 400 invalid amount, 400 INVALID_JSON, 400 UNKNOWN_FIELD, 413; no value echoed. | unit + integration |
| AC-BNK-03-07 | A2. List a line's links; list a batch's links, including a batch a later revision over-allocated. | 200 with in-scope links, oldest first, the side's allocated and remaining totals; `over_allocated: true` when remaining is below zero. | unit |
| AC-BNK-03-08 | A2. List with no selector, both selectors or an unknown key; another shop's line; an out-of-scope account or unknown reference; a DEBIT line; a role without the grant. | 400 VALIDATION_ERROR, 404 (identical body on the batch side), 409 LINE_NOT_ELIGIBLE, 403. | unit |
| AC-BNK-03-09 | A2. A Finance approver reverses a link with a reason. | 200 with the reversal; the link is copied to the reversal record and deleted, freeing its amount; one audit row with ids, amount and reason code but no note. | unit |
| AC-BNK-03-10 | A2. The same reversal is sent again, or with another reason; two reversals race. | 200 with the stored reversal and no write; 409 ALLOCATION_REVERSED; the link row lock serializes them and a lost key race is 409 CONFLICT. | unit |
| AC-BNK-03-11 | A2. Reversal by an Accountant (no approver grant), a shopless session, an inactive session; a foreign, unknown or out-of-scope link; a bad reason code, a blank note, an unknown key, an oversized body. | 403, 403 before the body is read, 401 SESSION_INVALID; identical 404; 400 VALIDATION_ERROR naming the field, 413; no value echoed. | unit |
| AC-BNK-03-12 | B. Finance creates an allocation, queries line allocations, reverses the link with reason code and note, and handles `409 LINE_OVER_ALLOCATED` and `401` safely. | Renders BR-BNK-02/03 notice, integer VND remaining totals, over-allocated warning when `over_allocated: true`, AxeBuilder 0 violations, safe `LINE_OVER_ALLOCATED` warning and clean 401 session end without raw server text. | `apps/web/src/tests/bank-allocations.test.ts` + `apps/web/e2e/bank-allocations.interactions.spec.ts` |

## Task breakdown

- [x] T01 — Record D1–D10 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D11–D16 and AC-BNK-03-07…11.
- [x] T06 — A2: list and reverse routes, reversal table, contract, unit rows GREEN.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BNK-03 --file docs/product-spec/work-items/FEAT-BNK-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bank-allocations/bank-allocations.unit.spec.ts src/bank-allocations/bank-allocations.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/bank-allocations/bank-allocations.controller.ts:30` — route, guards, permission and the shop-session check before the body.
- `apps/api/src/bank-allocations/bank-allocations.service.ts:48` — transaction: locked authorization, session re-read, line lock (line 67), eligibility, account scope (line 181), advisory batch lock (line 80), latest batch revision after the lock (line 206), replay, constraints, insert and audit; sums at line 225.
- `apps/api/src/bank-allocations/allocation-rules.ts:26` — both-side constraint (pure); `safeVnd` below it.
- `apps/api/src/bank-allocations/allocation-input.ts:41` — strict input.
- `apps/api/src/bank-allocations/allocation-body-parser.ts:31` — exact integer literals; route reader (sets the body aside) at line 44, deferred read at line 55.
- `apps/api/src/bank-allocations/bank-allocations.controller.ts:54` — shop check (D7), then the body is read (canonical 400/413).
- `prisma/migrations/20261205120000_feat_bnk_03_bank_allocations/migration.sql` — table, keys and CHECK.
- A2 `apps/api/src/bank-allocations/allocation-scope.ts` — session re-read, account grants and the identical 404s, moved out of the A1 service and shared by every route.
- A2 `apps/api/src/bank-allocations/allocation-list.service.ts` — one REPEATABLE READ snapshot per answer; line side (totals of every link, items in scope) and batch side (D4 scope, latest revision, `over_allocated`).
- A2 `apps/api/src/bank-allocations/allocation-list-input.ts` — exactly one selector, closed keys.
- A2 `apps/api/src/bank-allocations/allocation-reversal.service.ts` — locked authorization with both grants, session re-read, link row lock, replay, scope, copy then delete, audit.
- A2 `apps/api/src/bank-allocations/allocation-reversal-input.ts` — reason code list and note rules.
- A2 `apps/api/src/bank-allocations/bank-allocations.controller.ts` — `GET` list and `POST :id/reverse`, shop check before the query or body is read.
- A2 `prisma/migrations/20261205130000_feat_bnk_03_allocation_reversals/migration.sql` — reversal table, keys and CHECK.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/bank-allocations/bank-allocations.unit.spec.ts` — 6 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BNK-03-02 | `apps/api/src/bank-allocations/bank-allocations.unit.spec.ts` | RED with the line limit removed from `refuseAllocation`: a 400 001 VND link on 400 000 left passes (AC-BNK-03-02 fails, 5 pass). GREEN: pass. |
| AC-BNK-03-05 | same | RED with the grant filter dropped from the account read: the out-of-scope account is read unfiltered (AC-BNK-03-05 fails, 5 pass). GREEN: pass. |
| AC-BNK-03-06 | same | RED with non-integer literals passed through: `400000.0` and `4e5` are accepted (AC-BNK-03-06 fails, 5 pass). GREEN: pass. |
| AC-BNK-03-01, 03, 04 | same | GREEN: link and totals, lock order, batch limit, replay and conflict. |
| AC-BNK-03-01 (round 1 fix) | same | RED with the round-1 service: the batch revision is read before the advisory lock (lock-order assertion fails, 4 pass). GREEN: the revision and net are read after the lock. |
| AC-BNK-03-05 (round 1 fix) | same | RED with the round-1 service: an unknown reference answers field `batch_ref`, an inaccessible account `carrier_account_id` (bodies differ, 4 pass). GREEN: identical 404 body for an unknown reference, an out-of-scope account and a PLATFORM_ADMIN actor. |
| AC-BNK-03-05 (round 3 fix) | `apps/api/src/bank-allocations/bank-allocations.unit.spec.ts` | RED with the round-2 eager reader (from its code; not executed locally): it answers `{not json` with 400 and a 5 KB body with 413 before the controller, so the shopless case never reaches the 403 and the stream is consumed. GREEN (written; not run locally — no Node by machine rule, CI is the gate): the reader only sets the request aside (`next()` called, stream unread, length headers removed); a shopless session gets 403 for both malformed and oversized bodies with the stream still unread; with a shop, malformed is 400 `INVALID_JSON` and oversized 413 `TOO_LONG`; the deferred read keeps exact integers. The deferred reader itself was probed under bun: malformed `INVALID_JSON`, 5 KB `TOO_LONG`, duplicated key `INVALID_JSON`, `{"amount_vnd":1000}` parsed, other routes untouched. |
| AC-BNK-03-05/06 (round 3 fix) | `apps/api/src/bank-allocations/bank-allocations.supertest.spec.ts` | Malformed and oversized bodies: no token 401, a session without the grant 403, the owner 400 `INVALID_JSON` / 413 `TOO_LONG`. Not run locally; CI runs it. |
| AC-BNK-03-01…06 | `apps/api/src/bank-allocations/bank-allocations.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-BNK-03-07 | `apps/api/src/bank-allocations/allocation-list.unit.spec.ts` | `bun test` from `apps/api`: pass. RED with `over_allocated` forced to `false`: the lowered-net batch assertion fails (1 pass, 1 fail). |
| AC-BNK-03-08 | same | GREEN: selector rules, tenant-bound line query, identical batch 404 without reading an out-of-scope batch, LINE_NOT_ELIGIBLE, shopless 403, route grant. |
| AC-BNK-03-09, 10 | `apps/api/src/bank-allocations/allocation-reversal.unit.spec.ts` | GREEN: authorize, lock, copy, delete in that order; audit without note or reference; replay without write; ALLOCATION_REVERSED; P2002 to retryable CONFLICT. |
| AC-BNK-03-11 | same | RED with the scope check removed from the live-link path: the out-of-scope link is reversed (2 pass, 1 fail). GREEN: both grants, inactive session, identical 404, strict body, 403/404 before the body is read, 400/413 after. |
| AC-BNK-03-01…06 after A2 | `apps/api/src/bank-allocations/bank-allocations.unit.spec.ts` | Still 7 pass after the session and scope checks moved to `allocation-scope.ts`. |

## Codex review record

- Round 1 (Codex, `1c9ce2a0`): CHANGES_REQUIRED. P1 stale batch net: the latest revision was read before the batch advisory lock, so a waiting request could check against a net that a revision committed meanwhile had lowered — fixed: the revision and net are read after the lock (READ COMMITTED, fresh snapshot per statement), together with both sums (D5). P1 distinguishable 404: an unknown reference answered `fields[0].field: batch_ref`, an inaccessible account `carrier_account_id` — fixed: every batch not-found path throws one identical body (D4); unit and integration tests compare the bodies.
- Round 2 (`ac92a86f`): PASS.
- Round 3 (after the merge of main `22aa2bd2`): FAIL. P1 the allocation route read the body before authorization, so a shopless session with malformed JSON got 400 (oversized 413) instead of 403, against D7; main's FEAT-IMP-05 defers its read but BNK-03 still registered an eager reader — fixed: the route reader only sets the body aside with FEAT-IMP-05's `setBankBodyAside`, and the controller reads it with `readBankStatementBody(req, parseAllocationBody)` after the guards and the shop check, mapping `BankBodyError` to the canonical 400/413 (D3, D7). Unit and integration tests prove 403/401 win over malformed and oversized bodies.
- Round 4: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Links point at staged lines and batches until both promotions exist (A3). A2 lists and reverses links; an in-place amount correction is A4 (D16), and reversal history is kept in its table and the audit log but not listed. A later carrier revision can lower a batch's net below what is already allocated; that is shown, not prevented (D10). Links do not yet change a batch's bank status (FEAT-BAT-02) or a case's received amount. The HTTP + PostgreSQL suite was not executed locally. The PR diff includes FEAT-IMP-05 until that branch merges.

## Form error verification

A rejected allocation or lookup submit now marks the field the message is about with `aria-invalid="true"` and `aria-describedby` pointing at the `role="alert"` message, and moves focus to it, checking fields in the same order as the validator (bank line, carrier account, batch_ref, amount). Editing the field clears the mark. The base build showed the message but left focus on the button and the field unmarked. Chromium passed all 4 bank allocation interaction tests including the new one, which also asserts no request is sent; typecheck, targeted lint, format and the bank allocation unit tests passed.

## Allocation screen follow-up (2026-12-10)

- AC-BNK-03-12 keeps the many-to-many rule and both spending limits visible in Vietnamese. Finance enters the source line and destination account codes required by D3/D11, sees the batch reference on each result and can expand “Chi tiết kỹ thuật” for a support reference. The two selectors, integer VND amounts and reversal payload are unchanged.
- Desktop shows the source and destination side by side and lists confirmed allocations in a table. At 390 px the rows stack. Balances are totals for the selected line or batch, including allocations outside the visible list where D11 requires it.
- Additional allowed path for this follow-up is `apps/web/src/features/cod-ledger/SessionScreen.tsx` for an optional page icon and support-reference renderer. The route uses the shared title and session recovery flow.
- Verification: the new unit assertion failed on the old over-allocation warning and passes with Vietnamese copy. Web typecheck, all 257 web unit test files, six Chromium interactions, axe at 1440 and 390 px, Biome, oxlint and the style/VND guard passed.

### 2026-12-10 — Allocation command receipts
Require one Idempotency-Key per create action. Persist its shop-scoped request hash and successful result atomically, independently of the live link; reversal does not discard the receipt.
Same-command retries return the original snapshot, not current balances. A changed input with a used key conflicts. Historical commands have no keys to backfill; release the API migration and updated clients together.

### 2026-12-11 — UAT pickers and read-contract limit

Use the existing scoped read APIs for the bank file, carrier account, and settlement period/batch pickers. The bank line list exposes row number, transaction reference, date and amount, but not the staged line UUID required by allocation. There is no read-only all-transaction UUID lookup on this contract. Join eligible rows to existing reference links within the same import, row and transaction; verify remaining balance via the allocation read. Hide a fully allocated row from the create picker but allow it for lookup. Do not guess identities or run the mutating exact-match command for discovery. A collapsed technical fallback preserves access for unmatched rows and for roles denied a prerequisite list. A unique exact link preselects account and batch; it does not allocate. Default the editable amount to the smaller positive remaining balance using the allocation endpoint's staged batch net, not the carrier's reported total. The existing command, permission, idempotency and server-side balance checks are unchanged.
