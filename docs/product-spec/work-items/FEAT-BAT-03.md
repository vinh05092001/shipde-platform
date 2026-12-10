# FEAT-BAT-03 — Period close and controlled reopen

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BAT-03` |
| Feature ID | `FEAT-BAT-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 110, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Built on `FEAT-BAT-01` Slice A1 (#792, merged). Slice A2 guards the merged writers of `FEAT-BAT-02`, `FEAT-IMP-04` A3 and `FEAT-BNK-03`. Uses merged sessions and RBAC (`FEAT-RBAC-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1 and Slice A2, 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A closed period is the frozen scope of a settlement; a close that can be undone without approval, or a reopen that leaks across shops, would let settled money be re-counted. |
| Allowed paths | `apps/api/src/settlement-periods/**`, `apps/api/test-manifest/1170-settlement-period-close.txt`, `prisma/schema.prisma` (the `AuditPeriod` model and one new model), `prisma/migrations/20261204070000_feat_bat_03_period_close/`, `packages/testkit/src/period-close-migration.test.ts` and its line in `packages/testkit/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2 adds: `apps/api/src/settlement-periods/closed-period-guard*.ts`, the guard call, line row lock and their unit fakes in `apps/api/src/bank-allocations/{bank-allocations,allocation-reversal}.service.ts` and `apps/api/src/bank-allocations/{bank-allocations,allocation-reversal}.unit.spec.ts`, `apps/api/src/settlement-batches/settlement-batches.service.ts`, its `settlement-batches.closed.unit.spec.ts`, `apps/api/src/carrier-statements/statement-promotion{.service,.unit.spec}.ts`, `apps/api/test-manifest/1175-settlement-period-guard.txt`, the two allocation 409 descriptions in `docs/product-spec/contracts/openapi.yaml` and their generated text in `packages/contracts/src/openapi.ts`; no migration. Slice B2 adds: `apps/web/e2e/settlement-periods.interactions.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bat-03-a2` |
| Implementation checkout | `.worktrees/bat03a2`, from `origin/main` `489e49c0` |
| Pull Request | A1 #885 (merged). A2 #993, title `[FEAT-BAT-03] Slice A2: a closed settlement period also freezes the bank allocations of its batches` |

## Business outcome

When a shop's finance team has finished a settlement period for a carrier account, they close it so its scope stops changing. If a late carrier statement or a bank correction arrives, a finance approver reopens the period with a reason, the team adjusts it, and closes it again. Every close and reopen is kept as history. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BAT-03: Immutable close; controlled reopen/adjustment. |
| [PR-05 Audit a settlement](../docs/02-business/END-TO-END-PROCESSES.md) | Step 12: review, close the period or carry cases forward. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner A, Finance A. Approval rule: "Reopen a closed settlement period — Finance approver plus reason". |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Idempotency is required for period close; same key and request returns the first result, same key and another request is IDEMPOTENCY_CONFLICT. |
| [System architecture](../docs/06-architecture/SYSTEM-ARCHITECTURE.md) | Period close uses optimistic/pessimistic controls as appropriate. |
| [Data model](../docs/04-data/schema.dbml) | `audit_periods.status`. |
| [FEAT-BAT-01](FEAT-BAT-01.md) | D3: A1 writes OPEN only; FEAT-BAT-03 adds CLOSED with its reopen approval. |

## Preconditions and dependencies

`audit_periods`, `POST/GET /audit-periods` and the period error filter and body reader come from FEAT-BAT-01 A1 (this branch's base). The permissions `reconciliation:run_review_audit` (OWNER, ACCOUNTANT, FINANCE) and `reconciliation:approve_rate_policy` (OWNER, FINANCE) are on main. No batch, audit run or allocation table refers to periods yet.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-04 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — Status.** A period is `OPEN` or `CLOSED`. `closed_at`/`closed_by` are set exactly while CLOSED (a CHECK constraint enforces it); a reopen returns the period to OPEN and clears them. The history lives in a new append-only `audit_period_transitions` table, not in extra statuses.
2. **D2 — Close.** `POST /audit-periods/{id}/close` with permission `reconciliation:run_review_audit`, the "Run/review audit" capability that also opens periods. Only an OPEN period closes; a CLOSED one is 409 `PERIOD_CLOSED`. The body is absent or `{}`.
3. **D3 — Reopen.** `POST /audit-periods/{id}/reopen` with permission `reconciliation:approve_rate_policy`: the shop's checker grant (FINANCE and OWNER; not ACCOUNTANT), the same one claim policy approval uses. The matrix asks for a finance approver plus a reason, not for a second person, so a single approver can reopen; no new permission is added to the RBAC seed. Only a CLOSED period reopens; an OPEN one is 409 `PERIOD_NOT_CLOSED`.
4. **D4 — Reason.** A reopen carries `reason_code` (`LATE_CARRIER_DATA`, `BANK_CORRECTION`, `AUDIT_CORRECTION`, `OTHER`) and a `note`: NFC, not blank, no control characters, at most 500 code points (not trimmed). The note is stored only in the transition row; the audit log gets the reason code.
5. **D5 — Idempotency and concurrency.** Both commands require `Idempotency-Key` (16–128 printable ASCII). The transition row is the idempotency record: `(merchant_id, idempotency_key)` is unique, `request_hash` is the sha256 of the normalized command (action, period, reason, note) and `result_snapshot` is the answer. The command runs in READ COMMITTED: `lockAndAuthorizeActor` re-reads the grant under row locks, then the period row is locked `FOR NO KEY UPDATE` scoped by shop, so commands on one period run one at a time and the key lookup and status read, taken after the lock, see what the previous holder committed. A key seen before with the same hash returns the stored answer (200), whatever the period's state now; with another hash it is 409 `IDEMPOTENCY_CONFLICT`. Two requests racing with one new key on different periods: the loser hits the unique index, rolls back, and its single retry answers from the winner's row.
6. **D6 — Masked audit.** Each close or reopen writes one `AuditLog` row (`settlement_period.closed` / `settlement_period.reopened`) in the same transaction with old and new status, the transition id and the reason code. The correlation ID is kept only when it is a UUID; no client free text is stored there.
7. **D7 — Transport.** Errors use the FEAT-BAT-01 filter (canonical envelope, `private, no-store`, no ETag). The FEAT-BAT-01 body reader also covers the command bodies (duplicate keys, bad UTF-8, oversized). A path guard registered with it turns an undecodable id (`%FF`) into a fixed non-UUID, so the request passes the session guards and gets the canonical 404, like a foreign or unknown id.
8. **D8 — Immutability boundary.** In A1 a closed period has no other write path: nothing attaches to periods yet. Later writers (FEAT-BAT-01 A2 batches, audit runs) must lock the period row `FOR SHARE` and refuse with 409 `PERIOD_CLOSED` when it is CLOSED; that row lock serializes them against close.

Slice A2 decisions (Claude, 2026-12-04, same authorization):

9. **D9 — Writers already guarded.** An audit of the writers on main: settlement batch register, carrier transfer report and bank match (FEAT-BAT-02) and statement promotion (FEAT-IMP-04 A3, the writer of batch membership lines) already lock the period row `FOR SHARE` and answer 409 `PERIOD_CLOSED` for a CLOSED period, as D8 asked. Audit runs (FEAT-AUD-08) carry no period, so there is nothing to guard yet; when they gain one they must call the A2 guard. A2 pins the batch writers' 409 with a unit test (the promotion already has one).
10. **D10 — Bank allocations freeze with the period.** A bank allocation (FEAT-BNK-03 A1) and its reversal (FEAT-BNK-03 A2) change the bank money of a carrier batch, which is the settled scope a close freezes; `BANK_CORRECTION` is a reopen reason for exactly this. When the batch (carrier account + batch reference) has a settlement batch whose period is CLOSED, both answer 409 `PERIOD_CLOSED` and write nothing. That settlement batch may come from statement promotion (FEAT-IMP-04) or from manual registration (FEAT-BAT-02) with no promotion: either way the reference belongs to that period, so both are guarded, as confirmed by the operator on 2026-12-04. A batch reference with no settlement batch belongs to no period and is not guarded.
11. **D11 — One guard, locked last, one reference lock shared with attachment.** `closed-period-guard.ts` reads the period of the settlement batch with that account and reference in one statement that locks the period row `FOR SHARE OF` it (shop-scoped). In READ COMMITTED a statement that waited for a close re-reads the locked row, so it sees the CLOSED status committed meanwhile; a close waits for the allocation's commit. An empty lookup locks no row, so a reference could otherwise be attached to a period (and the period closed) between the lookup and the writer's commit. Before the lookup the guard therefore takes the transaction-scoped advisory lock of (shop, carrier account, batch reference) (`lockBatchReference`, the FEAT-BNK-03 D5 batch lock key `bnk03:<shop>:<account>:<reference>`), and the two writers that attach a reference to a period take the same lock before they lock the period row: statement promotion for every reference of the import, sorted, and manual batch registration for its reference. A promotion either committed first (the guard then finds its batch and period) or waits for the money writer's commit (the write then precedes the attachment and any later close). Money writes take role rows, the bank line (allocation) or link (reversal), the reference advisory lock and then the period row. Promotion takes its shop row before the role rows, the sorted reference locks and then the period row. Manual registration takes role rows, the reference lock and then the period row. Close takes the role and period rows without a reference lock. Allocation locks the bank line with `FOR NO KEY UPDATE OF l`. That mode serializes allocations on one line and permits the `FOR KEY SHARE` that the reversal insert needs for its foreign key to that line.
12. **D12 — Order of answers.** Session, permission and account-scope 404 come first, unchanged. A replay writes nothing, so it still answers from the stored row: the same link with the same amount (200) and a completed reversal with the same reason (200) are answered before the guard; every new write passes the guard before the amount rules.

## Author boundary and scope

In scope: close and reopen endpoints, the `audit_period_transitions` table, `closed_at`/`closed_by` columns and CHECK constraints, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: a two-person (maker-checker) reopen request/approve flow, adjustment entries after reopen (they arrive with batches and allocations), carry-forward of open cases (FEAT-CAS-04), a transition history endpoint and any screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's period is the same 404 as an unknown or malformed id.
- Close → reopen → close again is allowed; each step is one transition row.
- A replayed key returns the first answer even after the period has moved on.
- Validation errors name the field and never echo submitted values.

## API, event and data impact

`audit_periods` gains `closed_at`, `closed_by`, a unique `(merchant_id, id)` and a status/close CHECK (`OPEN`, `CLOSED`). New table `audit_period_transitions` with a composite FK `(merchant_id, audit_period_id)` → `audit_periods(merchant_id, id)` (cascade), unique `(merchant_id, idempotency_key)` and a CHECK on action, reason code, note, key length and hash format. New operations `closeAuditPeriod` and `reopenAuditPeriod`; `SettlementPeriod` gains `closed_at`, `closed_by` and `CLOSED`; `AuditPeriodReopenInput` is new. No outbox event or job.

## WHERE (key files)

- `apps/api/src/settlement-periods/period-transitions.service.ts:59` — authorize, lock, idempotency, state rule, transition and audit.
- `apps/api/src/settlement-periods/period-transition-input.ts:85` — strict close/reopen commands and the request hash.
- `apps/api/src/settlement-periods/period-body-parser.ts:96` — undecodable id path guard.
- `prisma/migrations/20261204070000_feat_bat_03_period_close/migration.sql:1` — columns, table, FKs and CHECKs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BAT-03-01 | A1. An accountant closes an OPEN period, repeats the same key, then closes again with a new key. | 200 CLOSED with closed_at; the replay returns the same data; the new key is 409 PERIOD_CLOSED; one transition and one masked audit row. | unit + integration |
| AC-BAT-03-02 | A1. An accountant tries to reopen; an owner reopens with a reason; the key is reused with another reason; an OPEN period is reopened. | 403; 200 OPEN with closed fields null, the note only in the transition row; 409 IDEMPOTENCY_CONFLICT; 409 PERIOD_NOT_CLOSED. | unit + integration |
| AC-BAT-03-03 | A1. No session, a role without the grant, another shop's owner, an unknown id or `%FF`. | 401/403 canonical errors; foreign, unknown and malformed ids are the same 404; nothing changes. | unit + integration |
| AC-BAT-03-04 | A1. Missing or short key, an unknown body key, a bad reason code, a blank, control-character or over-500-code-point note, a duplicate JSON key. | 400 VALIDATION_ERROR naming the field without echoing values; nothing changes. | unit table + integration |
| AC-BAT-03-05 | A2. Finance allocates a bank line to a batch of a CLOSED period, whether promoted from a statement or registered by hand with no promotion; to a batch in an OPEN period; to a batch reference with no settlement batch; replays an existing link while the period is CLOSED. | 409 PERIOD_CLOSED with no allocation or audit row (both origins); 201; 201; 200 with the stored link. The reference lock, shared with promotion and registration, is taken after the line lock and before the period lock. | unit |
| AC-BAT-03-06 | A2. A Finance approver reverses a link whose batch is in a CLOSED period; in an OPEN period; repeats a completed reversal while CLOSED. | 409 PERIOD_CLOSED with the link kept and no reversal or audit row; 200 reversed; 200 stored reversal. | unit |
| AC-BAT-03-07 | A2. Register a batch, report its carrier transfer or record its bank match in a CLOSED period. | 409 PERIOD_CLOSED, nothing written (promotion: FEAT-IMP-04 unit test). | unit |

## UI states

No UI in A1. The close and reopen actions belong on SCR-BATCH-01 (FEAT-BAT-01 Slice B).

## Slice B — close and reopen dialog

Branch `feat/feat-bat-03-b` (`.worktrees/bat03b`, from `origin/main` `61b5d187`), proposed title `[FEAT-BAT-03] Slice B: finance closes a settlement period and reopens it with a reason from the period screen`. Web only, over the merged A1 routes; it does not depend on Slice A2 and changes no API, contract or migration. Allowed paths: `apps/web/src/app/reconciliation/settlement-periods/page.tsx`, `apps/web/src/features/settlement-periods/**`, `apps/web/src/tests/settlement-periods-*.test.ts(x)`, this section, the register row and the TRACEABILITY row.

Slice B decisions (Claude, 2026-12-04, same authorization):

13. **D13 — Own route.** The period list with the close and reopen actions is its own route, `/reconciliation/settlement-periods`, listing `GET /audit-periods` (50 per page, newest first). The SCR-BATCH-01 batch screen and the navigation entry belong to FEAT-BAT-01 Slice B, in flight on another branch; linking the two screens and the navigation entry wait until both are merged. A1's permissions decide on the server: every OPEN row offers Close and every CLOSED row offers Reopen, and a refusal is shown as such.
14. **D14 — One key per command.** The dialog mints one `Idempotency-Key` for the command it is about to send (close, or reopen with that reason and note) and keeps it in memory while the outcome is unknown (network failure, 5xx, an answer that does not decode), so “Thử lại” repeats the same command with the same key and A1 answers it at most once. Changing the reason or note, or any definite answer, drops the key. The key is not kept across a reload: the reloaded list shows the committed state, and a repeated close is then the truthful 409 `PERIOD_CLOSED`.
15. **D15 — Success only from the answer.** The row changes only from a strict decode of `SettlementPeriodResponse` for the same period id with the expected status (CLOSED with `closed_at`/`closed_by`, or OPEN with both null); anything else is an unknown outcome, not a success.
16. **D16 — Fixed failure text.** Failures are mapped by status and error code to fixed Vietnamese text (403 names the finance approver grant for a reopen; 404 gone; 409 `PERIOD_CLOSED` / `PERIOD_NOT_CLOSED` says someone else already changed it and re-reads the list; 400 invalid; other answers unavailable) with the lookup code; server text is never shown. A 401 ends the session from the status line: the AppShell remounts the page on the sign-in panel, so no lookup code is promised after a 401.
17. **D17 — Note checked before sending.** The reopen note follows D4 in the browser (NFC, not blank, no control characters, at most 500 code points) and the error names the field without echoing it; A1 stays the authority.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BAT-03-08 | B. The period screen loads, is empty, is refused (403), fails (503) or the session has ended (401). | Each is its own state: rows with status and close time, an empty notice, the forbidden panel, an error with the lookup code and retry, the sign-in panel; an off-contract list is not shown. | web unit |
| AC-BAT-03-09 | B. Finance closes an OPEN period; the network fails and they retry; the period was closed meanwhile. | 200 → the row is CLOSED with its close time; the retry sends the same key; 409 PERIOD_CLOSED says it was already closed and re-reads the list. | web unit |
| AC-BAT-03-10 | B. A finance approver reopens a CLOSED period with a reason and note; a blank, control-character or 501-code-point note; an accountant without the grant; the reason changes after a failed attempt. | 200 → OPEN; the note error names the field and nothing is sent; 403 names the finance approver grant; a changed command gets a new key. | web unit |
| AC-BAT-03-11 | B. The answer is 401, or a 200 for another period or with the wrong status. | 401 ends the session with no lookup code promised; an off-contract 200 is an unknown outcome and the key is kept. | web unit |

Slice B evidence, from `apps/web`: `bun test ./src/tests/settlement-periods-api.test.ts ./src/tests/settlement-periods-screen.test.tsx` (10 pass; also picked up by `scripts/run-unit-tests.mjs`). RED by mutation: without the expected-status check an off-contract 200 for a close passed as success (AC-BAT-03-11); with a new key minted on every send the identical retry changed key (AC-BAT-03-09/10); without the control-character rule the `a
b` note was accepted (AC-BAT-03-10). Full `oxlint`, `biome lint --diagnostic-level=error .` and `tsgo --noEmit` in `apps/web` pass. Not run in a browser (no local Node).

Deferred from Slice B: the link from SCR-BATCH-01 and the navigation entry (after FEAT-BAT-01 Slice B merges), the transition history (no history endpoint yet) and a two-person reopen (D3).

## Slice B3 — Responsive period actions

The period list keeps the account, status and closing time next to each date range below the desktop breakpoint. Close and reopen remain visible at 390 px. Confirmation dialogs fit the viewport and restore background scrolling on dismissal. The route and permission handling follow D13.

B3 adds `apps/web/e2e/settlement-periods-fixtures.ts` and `apps/web/e2e/settlement-periods.responsive.spec.ts` to the Slice B and B2 paths. Serial interaction coverage exercises close and reopen, an uncertain outcome and permission denial. Two production-build cases with a synthetic API verify both actions, reason submission, denial, viewport fit, scroll restoration and zero Axe violations at 1440 and 390 px. The list, close dialog, reopen dialog and forbidden state are captured at both widths.

**Design follow-up (AC-BAT-03-08…10).** The summary counts open and closed periods on the current page. Each mobile card pairs the date range with its account label, status badge, close time and named action. Account references and lookup codes expand under “Chi tiết kỹ thuật”. Within the existing B/B2/B3 paths, the screen unit tests and Chromium specs pass for close, reopen and the 403 disclosure, including zero Axe violations at 390 and 1440 px.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Close and reopen (this branch) | Endpoints, transition history, contract, AC-01…04. |
| A2 — Closed-period guard (`feat/feat-bat-03-a2`) | D9–D12, AC-05…07: bank allocation and reversal refuse a batch of a CLOSED period under the period row lock; the batch writers' existing guard pinned by a test. Deferred: bank reference match records (FEAT-BNK-02) and audit runs, which carry no period yet. |
| B — Screen | Close and reopen actions with the reason dialog on SCR-BATCH-01. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows by mutation.
- [x] T03 — Implement the service, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the transition FK includes the shop.
- [x] Session, RBAC and permission guards on every route, re-checked under locks; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured; correlation only as a UUID; the reopen note is not in the audit row.
- [x] No money values in A1.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-periods/period-transitions.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BAT-03-01 | `apps/api/src/settlement-periods/period-transitions.unit.spec.ts` | RED with the status rule removed: `expected a rejection` (a second close succeeded). GREEN: pass. |
| AC-BAT-03-02 | same file | RED with the hash comparison removed (a changed reopen replayed) and with reopen using the close permission (the accountant reopened). GREEN: pass. |
| AC-BAT-03-03 (grant scope) | same file | RED with the carrier-account scope check removed: a scoped accountant closed an ungranted account's period. GREEN: pass. |
| AC-BAT-03-04 | same file | RED with the note length counted in UTF-16 units: the 500-emoji note was rejected. GREEN: pass. |
| AC-BAT-03-02 (D4 persistence) | `packages/testkit/src/period-close-migration.test.ts` | Applies every migration in PGlite, then inserts transition rows. RED before the round-1 fix: `Missing expected rejection: reopen without a reason code` (`IN` over NULL is unknown and passes the CHECK). GREEN with `"reason_code" IS NOT NULL` in the REOPEN branch: pass. |
| AC-BAT-03-05, AC-BAT-03-06 | `apps/api/src/settlement-periods/closed-period-guard.unit.spec.ts` (from `apps/api`: `bun test ./src/settlement-periods/closed-period-guard.unit.spec.ts`) | RED with both guard calls commented out: the CLOSED allocation and the CLOSED reversal resolved instead of rejecting (2 fail). GREEN: 3 pass. |
| AC-BAT-03-05/06 D11 reference lock | `closed-period-guard.unit.spec.ts`, `statement-promotion.unit.spec.ts`, `settlement-batches.closed.unit.spec.ts`, `allocation-reversal.unit.spec.ts` (bun test) | RED with the guard, promotion and registration not taking the reference lock (`lockBatchReference` present but unused): 2 guard tests, the promotion D11 test, AC-BAT-03-07 and AC-BNK-03-09 lock order fail (5 fail, 55 pass). GREEN: 60 pass across the affected settlement-periods, settlement-batches, bank-allocations and statement-promotion unit specs. |
| D11 allocation line lock | `bank-allocations.unit.spec.ts`, AC-BNK-03-01 | RED: actual `FOR UPDATE OF l` conflicted with the expected foreign-key-compatible mode (1 failed, 6 passed). GREEN with `FOR NO KEY UPDATE OF l`: all focused unit specs pass. |
| AC-BAT-03-07 | `apps/api/src/settlement-batches/settlement-batches.closed.unit.spec.ts` | Pins the existing FEAT-BAT-02 guard (no code change): 409 PERIOD_CLOSED under the period `FOR SHARE` lock for register, carrier transfer and bank match. GREEN: pass. |
| AC-BAT-03-01…04 | `apps/api/src/settlement-periods/period-transitions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run in the isolated gate via `apps/api/test-manifest/1170-settlement-period-close.txt`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BAT-03 --file docs/product-spec/work-items/FEAT-BAT-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-periods/period-transitions.unit.spec.ts src/settlement-periods/period-transitions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review rounds:

- Round 1 (Codex, head `033965fe`): CHANGES_REQUIRED. P1: the REOPEN branch of `audit_period_transitions_values_check` used `reason_code IN (...)` only, which is unknown for a NULL reason code, so a reopen row without a reason passed. Fix: the branch also requires `"reason_code" IS NOT NULL`; the other CHECK branches were rechecked (every other comparison is on a NOT NULL column or already pairs with `IS NOT NULL`). New PGlite migration test `packages/testkit/src/period-close-migration.test.ts`, run by `@shipde/testkit` `test`.
- Round 2 (attest rm2/rm3, head `365d9eb9`): FAIL. P0: close and reopen locked the period by id and shop only and ignored the actor's carrier-account and warehouse grants, so an accountant (or finance approver) scoped to account A could close (or reopen) a period of account B, while create/list answer 404 for an ungranted account (FEAT-BAT-01 D6, RBAC matrix). Fix: inside the transaction, after `lockAndAuthorizeActor` and before the row lock and the idempotency lookup, the period must match the actor's live `grantedAccounts` scope (reused from `settlement-periods.service.ts`); otherwise it is the unknown-period 404, so a replay cannot bypass it and nothing changes. Unit test `AC-BAT-03-03 a period outside the actor carrier-account grants ...` (RED without the fix: `expected a rejection`; GREEN with it); supertest with a scoped accountant (close) and a scoped finance approver (reopen) answering the same 404 with the period unchanged. The supertest fixture users now carry all-store/warehouse/account grants, as in the FEAT-BAT-01 suite.
- Round 3 (Codex exact-head review, head `4c54de14`): CHANGES_REQUIRED. P1: a guard that found no settlement batch for a reference took no lock, so a promotion of that reference and a close could commit before the allocation or reversal, which then changed a CLOSED period. Fix (D11): `lockBatchReference` advisory lock on (shop, account, reference), taken by the guard before its lookup and by promotion and manual registration before the period row; unit tests pin the key and the order on both sides. P2: manually registered batches with no promotion were guarded but D10, AC-BAT-03-05 and the OpenAPI text spoke only of promoted references. The operator confirmed that the guard covers manual registration. D10, AC-05 and both 409 descriptions record that decision, and the guard test pins that the lookup does not filter on the batch origin. P3: the OPEN positive controls of AC-BAT-03-07 passed when writers threw; the fakes now return valid rows and each writer is awaited without a catch. CI: trailing whitespace on the residual-limitations line removed.
- Round 4: pending.

- Round 4 (Gemini, head `d72786b9`): CHANGES_REQUIRED. P1: reversal held the reference advisory lock and its foreign key waited on allocation's bank-line row lock while allocation waited on the reference lock. The row lock now permits the reversal's key-share lock, and the AC-BNK-03-01 unit test pins the row-lock clause.

## 2026-12-10: freeze the bank read model at close

Close pins the effective staged import per batch (including manually registered batches), in the same
transaction as the period transition. Closed COD and allocation reads use its immutable lines and
the already-guarded allocations; newer imports are adjustment notices, not settled amounts. A batch
with no staged revision at close has no settled bank detail. Reopen clears pins and restores the
latest staged view. Historical pins use the latest eligible revision dated at or before `closed_at`.

## Residual limitations

A2: bank reference match records (FEAT-BNK-02) are suggestions, not money, and are not guarded. Audit runs carry no period. The A2 guard is proven by unit tests with a fake transaction; the lock behaviour under concurrency is argued (D11), not exercised against PostgreSQL.
A reopen is a single finance approver's action, not a two-person request and approval (D3). Nothing attaches to periods yet, so the closed-period guard for batches and audit runs comes with them (D8). Transition rows are append-only by code, not by a database trigger. The HTTP + PostgreSQL suite was not executed locally; the migration runs in PGlite in the testkit migration test. The branch is stacked on FEAT-BAT-01 A1 and merges after it.
