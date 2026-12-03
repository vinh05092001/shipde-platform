# FEAT-MIS-02 — Re-evaluate missing-statement states when time, data or policy change, without losing history

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MIS-02` |
| Feature ID | `FEAT-MIS-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 107, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on FEAT-MIS-01 Slice A1 (branch `feat/feat-mis-01-a1`, PASSed, not yet merged): this branch is stacked on it and merges after it. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A lost or rewritten entry hides when a waybill became overdue and why; an entry recorded for the wrong shop leaks one shop's settlement state to another. One new append-only table, no route. |
| Allowed paths | `apps/api/src/missing-statements/missing-statement-reevaluation*`, `apps/api/src/missing-statements/missing-statement-history*`, `prisma/schema.prisma`, `prisma/migrations/20261205080000_feat_mis_02_missing_statement_evaluations/`, `apps/api/test-manifest/1420-missing-statement-reevaluation.txt`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mis-02-a1` |
| Implementation checkout | `.worktrees/mis02` from `feat/feat-mis-01-a1` `6c742ba5` (FEAT-MIS-01 A1 merged with main `68f2e76d`). |
| Pull Request | Pending. Proposed title `[FEAT-MIS-02] Slice A1: re-evaluate missing-statement states on time, data and policy changes into an append-only history`. |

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

## Author boundary and scope

In scope: re-evaluation decision, the history table and migration, the store functions, unit and PostgreSQL tests, the test manifest entry.

Out of scope: the scheduler and import/approval triggers (A2), list and history routes with OpenAPI (FEAT-MIS-01 A2 and this feature's A2), effective policy resolution (FEAT-SET-01), exclusion verdicts (FEAT-SET-02), retention, the SCR-AUD-01 timeline (Slice B).

## Business rules and edge cases

- The clock alone moves a waybill through NOT_ELIGIBLE, ELIGIBLE_WAITING_BATCH, BATCH_CLOSED_WAITING_TRANSFER and OVERDUE_MISSING_COD_SUSPECTED, one `TIME` entry each.
- A new policy version with a longer lag can move an overdue waybill back to BATCH_CLOSED_WAITING_TRANSFER; the overdue entry stays.
- A changed exclusion verdict before B leaves the state unchanged but is still recorded (`DATA`).
- A corrected delivery time or exclusion verdict while the statement line stays present is recorded as a `STATEMENT_RECEIVED` entry with `DATA`; a new policy version there with `POLICY`.
- History rows carry no money amount, PII or free text: outcomes, reason codes, instants, booleans and the policy version id.

## API, event and data impact

No route, contract, event or job in A1. New table `missing_statement_evaluations` and unique index `shipments_merchant_id_id_key` (migration `20261205080000_feat_mis_02_missing_statement_evaluations`, additive). Exports `decideReevaluation`, `EVALUATION_OUTCOMES`, `REEVALUATION_CAUSES` and `EvaluationEntry` from `missing-statement-reevaluation.ts`; `reevaluateMissingStatement(db, request)` and `missingStatementHistory(db, merchantId, shipmentId)` from `missing-statement-history.ts`.

## WHERE (key files)

- `apps/api/src/missing-statements/missing-statement-reevaluation.ts:94` — append, stale and cause rules (D2–D5).
- `apps/api/src/missing-statements/missing-statement-history.ts:71` — lock, read latest, append (D8).
- `prisma/migrations/20261205080000_feat_mis_02_missing_statement_evaluations/migration.sql` — constraints and append-only trigger (D7).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MIS-02-01 | A1. Same facts, clock before A, at A, B and C, and repeated. | One entry per state change with cause TIME, sequence 1–4; repeats append nothing; milestones stored. | unit |
| AC-MIS-02-02 | A1. Overdue waybill, new policy version with a longer lag; a broken replacement policy. | New POLICY entry BATCH_CLOSED_WAITING_TRANSFER under the new version, old entry kept; broken policy gives DATA_INCOMPLETE. | unit |
| AC-MIS-02-03 | A1. Delivery time arrives, exclusion verdict changes, statement line arrives and leaves; time and data at once. | DATA entries incl. STATEMENT_RECEIVED; unchanged line run appends nothing; an exclusion before B recorded; TIME+DATA together. | unit |
| AC-MIS-02-04 | A1. Untracked waybill with a line; older clock; same clock; invalid clock or previous entry. | UNCHANGED, STALE, UNCHANGED; TypeError. | unit |
| AC-MIS-02-05 | A1. PostgreSQL: data, time and policy changes on one shipment; UPDATE attempt; invalid outcome insert. | Four rows in order with causes; delivery time read from the shipment; UPDATE and invalid insert rejected; earlier rows unchanged. | integration |
| AC-MIS-02-06 | A1. PostgreSQL: another shop's merchant id; a cross-shop row insert; a bad id; four concurrent runs. | NOT_FOUND and no row; empty history; FK rejects; TypeError; exactly one APPENDED, one row. | integration |

## UI states

No UI in A1. SCR-AUD-01 (Slice B) shows the state timeline of a waybill.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Re-evaluation engine and history (this branch) | AC-01…06. About 370 production lines. |
| A2 — Triggers and routes | After FEAT-SET-01 A3 and FEAT-MIS-01 A2: scheduled sweep, re-evaluation on statement import and policy approval, tenant-scoped history route with OpenAPI and HTTP + PostgreSQL tests. |
| B — Timeline | SCR-AUD-01 state history of one waybill. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the unit and PostgreSQL tests and observe RED.
- [x] T03 — Implement the decision, store and migration; reach GREEN.

## Constitution check

- [x] Tenant scope: every read and write is keyed by merchant_id and shipment id; the composite foreign key makes a cross-shop row impossible.
- [x] RBAC: no route in A1; A2 adds session, permission and carrier-account grant checks.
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

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MIS-02 --file docs/product-spec/work-items/FEAT-MIS-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/missing-statements/missing-statement-reevaluation.unit.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review rounds:

- Round 1 (Codex, `8c8d13a4`): CHANGES_REQUIRED. P1: `decideReevaluation` returned `UNCHANGED` whenever both the previous and the new outcome were `STATEMENT_RECEIVED`, before comparing delivery time, exclusion verdict and policy version (D2). Fixed: the early return is removed so every compared fact is checked; the same class (exclusion verdict, policy version after the line arrived) is covered by the new test. P2 (non-blocking, not changed): the new unique index on `shipments(merchant_id, id)` overlaps MAT-03's reverse-order index; kept because the composite FK needs a unique index on the pair and MAT-03's `(id, merchant_id)` index is on neither this base nor `origin/main`; whichever of the two merges second drops the duplicate.
- Round 2: pending.

## Residual limitations

Nothing calls the store in production until A2 adds the sweep and triggers. The PostgreSQL spec was not run on this host. History has no retention rule yet; rows go only with their shipment. The new unique index on `shipments(merchant_id, id)` is built without `CONCURRENTLY` (Prisma migrations run in a transaction), which briefly blocks shipment writes on a large table. This branch must merge after FEAT-MIS-01 A1.
