# FEAT-BAT-02 — Dual batch status: carrier transfer and bank match are independent

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BAT-02` |
| Feature ID | `FEAT-BAT-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 109, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Built on `FEAT-BAT-01` Slice A1 (settlement periods `audit_periods`, merged with Slice A1 in #884). Slice A1b reuses its `grantedAccounts` scope filter. Uses merged sessions and RBAC (`FEAT-RBAC-01`) and carrier accounts (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A1b, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. If one status could set or overwrite the other, a batch the carrier calls transferred would look paid while the bank has nothing, hiding missing COD money; a foreign batch write would leak or corrupt another shop's settlement. |
| Allowed paths | `apps/api/src/settlement-batches/**`, `apps/api/src/settlement-periods/{period-body-parser,period-error.filter,settlement-periods.controller}.ts` (number-literal and path checks, deferred body problems, fail-closed 500), one import and one module line in `apps/api/src/app.module.ts`, `apps/api/test-manifest/1430-settlement-batch-status.txt`, `prisma/schema.prisma` (one model, one relation and one unique on `AuditPeriod`), `prisma/migrations/20261205090200_feat_bat_02_settlement_batches/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A1b: `apps/api/src/settlement-batches/**` only (service, specs) and the existing manifest `1430-settlement-batch-status.txt`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bat-02-a1b` (Slice A1b; Slice A1 merged from `feat/feat-bat-02-a1`, #884) |
| Implementation checkout | `.worktrees/bat02a1b` from `origin/main` `45e9bff9` (Slice A1: `.worktrees/bat02`) |
| Pull Request | Slice A1: #884 (merged). Slice A1b: pending, proposed title `[FEAT-BAT-02] Slice A1b: batch writes stay inside the accountant's carrier-account and warehouse grants` |

## Business outcome

A shop's finance team sees, for each carrier settlement batch, whether the carrier says it transferred the money and, separately, whether the bank shows the money arrived in full, short or over. Neither answer is inferred from the other, so a carrier's "transferred" never hides money the bank never received. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BAT-02: carrier reported transfer and bank match are independent. |
| [Business rules BR-BAT-01](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Carrier transfer status and bank reconciliation status are independent. |
| [State machines, Settlement batch](../docs/02-business/STATE-MACHINES.md) | Carrier transfer NOT_REPORTED/REPORTED; bank NO_DATA/UNMATCHED/MATCHED_FULL/RECEIVED_SHORT/RECEIVED_OVER. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `SettlementBatch.carrier_transfer_status`, `SettlementBatch.bank_status`. |
| [Data model](../docs/04-data/schema.dbml) | `settlement_batches` (tenant, carrier_account_id, external_batch_ref, both statuses, carrier_reported_amount_vnd). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Import settlement/bank; Allocate bank receipt; Run/review audit. |
| [FEAT-BAT-01](FEAT-BAT-01.md) | Periods (`audit_periods`) that batches belong to; plans batches with control totals in its A2. |

## Preconditions and dependencies

`audit_periods` exists only on `feat/feat-bat-01-a1`; this branch is stacked on it and must merge after it. The permissions `reconciliation:import_settlement_bank`, `reconciliation:allocate_bank_receipt` and `reconciliation:run_review_audit` are on main (OWNER, ACCOUNTANT, FINANCE). Bank transactions and allocations (FEAT-BNK-*) are not on main.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — Stacked on FEAT-BAT-01 A1.** Main has no batch or period table (carrier statement imports keep batch references only inside staged JSON). The batch belongs to a period, so this branch builds on `audit_periods`; it adds one composite unique `(merchant_id, id, carrier_account_id)` there so the batch FK pins both the shop and the period's account.
2. **D2 — The batch table is introduced here, minimal.** `settlement_batches` follows schema.dbml: external batch reference, carrier-reported control amount (BIGINT VND) and the two statuses. Registering a batch sets NOT_REPORTED and NO_DATA. FEAT-BAT-01 A2/A3 extend this table (waybill count, member waybills, period totals) instead of creating another.
3. **D3 — Independence.** Each dimension has its own endpoint and its own columns, and each write updates only its own columns under a row lock. The bank status is a pure function of the bank total and the control amount (`bankStatusFor`), never of the carrier status; the carrier status follows only the report day. A database CHECK ties each status to its own columns (NULL-safe), so no write can store a contradictory pair.
4. **D4 — Batch reference.** Same shape as the carrier statement import (`^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$`), unique per shop and carrier account across all its periods (409 `BATCH_EXISTS`).
5. **D5 — Permissions.** Registering a batch and recording the carrier transfer: `reconciliation:import_settlement_bank`. Recording the bank match: `reconciliation:allocate_bank_receipt`. Listing: `reconciliation:run_review_audit`. A session without a shop is 403 before any path or body check. The body reader therefore only records a malformed, rounded, duplicate-key, non-JSON or oversized body; the guards and the handler's shop check answer first, then `periodBody` turns the recorded problem into the canonical 400/413. The FEAT-BAT-01 period routes take their body the same way, since FEAT-BAT-01 D6 states the same order.
6. **D6 — Concurrency.** Writes run in READ COMMITTED: `lockAndAuthorizeActor` re-reads the grant under row locks, the shop's period row is locked FOR SHARE (a later period close in FEAT-BAT-03 must lock it for update and so waits; a non-OPEN period is 409 `PERIOD_CLOSED`), and the batch row FOR UPDATE, so the two dimensions never race. On a transfer or bank write the batch must belong to the period (canonical 404) before a closed period is 409, so a wrong-period id is never reported as a closed period. The list is a RepeatableRead snapshot with ordinary reads.
7. **D7 — Transport and errors.** Routes live under `/audit-periods/{id}/settlement-batches`, so the FEAT-BAT-01 body reader guards every body. It now also rejects number literals with a fraction or exponent that JSON.parse would round (`1e3`, `5.0`) and rewrites an undecodable path segment (`%FF`) so the guards run and the answer is the canonical 404. A stored amount outside 0..2^53−1 fails closed as a non-retryable 500 (`INTERNAL_ERROR`); any other failure stays 503.
8. **D8 — Masked audit.** Each state change writes one `AuditLog` row (`settlement_batch.registered`, `.carrier_transfer_reported`, `.bank_match_recorded`) with period id and both statuses; no batch reference or amount; the correlation ID only when it is a UUID.
9. **D9 — Repeats.** The same report day again returns the batch unchanged with no audit row; another day is 409 `ALREADY_REPORTED`. The same bank total again is a no-op; a new total replaces the observation (bank data can arrive in parts). `received_amount_vnd` 0 means the bank data was reviewed and nothing matched (UNMATCHED). Once FEAT-BNK-03 allocations exist, the bank total is their sum through the same function.
10. **D10 — Resource scope on writes (Slice A1b).** The RBAC matrix evaluates every reconciliation permission inside the actor's warehouse and carrier-account scope (FEAT-BAT-01 D6). Slice A1 checked only the shop and the permission on the three write routes, so an accountant granted one carrier account could register a batch, report a transfer or record a bank match in a period of another account of the same shop. Every write now reads the actor's live grants in the same transaction, right after `lockAndAuthorizeActor`, through the shared FEAT-BAT-01 `grantedAccounts` filter (FEAT-CAR-02 `accountScope`), and checks that the period's carrier account is inside them before the period row is locked FOR SHARE, the same order as the FEAT-BAT-03 transitions. A period outside the grants is the same 404 `NOT_FOUND` as an unknown or foreign one, checked before batch membership and the period status, so nothing is written, no audit row is added and neither the period's existence nor its status leaks. The owner without a custom role keeps every account. The list's read scope is FEAT-BAT-01 Slice A2 (D13), not this slice.

## Author boundary and scope

In scope: the `settlement_batches` table and migration; `POST/GET /api/v1/audit-periods/{id}/settlement-batches`, `POST …/{batchId}/carrier-transfer`, `POST …/{batchId}/bank-match`; OpenAPI and generated types; unit and HTTP + PostgreSQL tests.

Out of scope: waybill membership and period totals (FEAT-BAT-01 A2/A3), bank transactions and allocations (FEAT-BNK-*), promotion from carrier statement imports (FEAT-IMP-04 A3), period close (FEAT-BAT-03) and the screen (Slice B).

## Business rules and edge cases

- Money arrives before the carrier report: bank MATCHED_FULL while carrier NOT_REPORTED is valid.
- The carrier reports while the bank has nothing: REPORTED with NO_DATA.
- A control amount of 0 with nothing received is UNMATCHED; anything received against 0 is RECEIVED_OVER.
- A body carrying the other dimension's field (`carrier_transfer_status` on a bank write) is 400 and nothing changes.
- A batch id from another period, another shop or a malformed id is the same 404.

## API, event and data impact

New table `settlement_batches` (additive; composite FK `(merchant_id, period_id, carrier_account_id)` → `audit_periods(merchant_id, id, carrier_account_id)` with cascade; unique `(merchant_id, carrier_account_id, external_batch_ref)`; index `(merchant_id, period_id, created_at)`; CHECK on statuses, amounts and their pairing). New unique index on `audit_periods`. Four operations and `SettlementBatch*` schemas exported from `@shipde/contracts`. No outbox event or job.

## WHERE (key files)

- `apps/api/src/settlement-batches/batch-input.ts:87` — `bankStatusFor`, strict bodies, `toVnd`.
- `apps/api/src/settlement-batches/settlement-batches.service.ts:67` — period FOR SHARE, batch FOR UPDATE, per-dimension updates, masked audit.
- `apps/api/src/settlement-batches/settlement-batches.service.ts` `lockPeriod` — A1b: live grant scope (`grantedAccounts`) before the period lock on every write (D10).
- `apps/api/src/settlement-periods/period-body-parser.ts` — rounded number literals, `%FF` path rewrite, deferred body problems (`periodBody`).
- `prisma/migrations/20261205090200_feat_bat_02_settlement_batches/migration.sql:1` — table, FK and CHECK.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BAT-02-01 | A1. Bank match before the carrier report, then the report; on another batch the report first, then short, over and zero bank totals. | Each write changes only its own status: NOT_REPORTED/MATCHED_FULL → REPORTED/MATCHED_FULL; REPORTED/NO_DATA → RECEIVED_SHORT, RECEIVED_OVER, UNMATCHED. The list shows both statuses, newest first, paged. | unit + integration |
| AC-BAT-02-02 | A1. Registering a reference that already exists for the account in another period. | 409 BATCH_EXISTS, nothing written; audit rows hold statuses and a UUID correlation, never the reference. | integration, HTTP + PostgreSQL |
| AC-BAT-02-03 | A1. The same transfer report day again; a different day. | 200 unchanged with no new audit row; 409 ALREADY_REPORTED. | integration, HTTP + PostgreSQL |
| AC-BAT-02-04 | A1. Unknown or other-dimension keys, bad reference, fraction or exponent amounts, impossible dates, `%FF` or wrong-period ids. | 400 naming the field without echoing values, or the canonical 404; nothing changes. | unit table + integration |
| AC-BAT-02-05 | A1. No session, a role without the grant, another shop's owner on every route. | 401/403; the other shop gets 404 everywhere and nothing is written in either shop. | integration, HTTP + PostgreSQL |
| AC-BAT-02-06 | A1. A stored amount outside the exact JSON integer range. | Non-retryable 500 INTERNAL_ERROR, one structured log without the raw correlation; other failures stay 503. | unit, exception filter |
| AC-BAT-02-07 | A1b. An accountant whose carrier-account or warehouse grants exclude the period's account registers a batch, reports a transfer or records a bank match there (open or closed period). | The same 404 `NOT_FOUND` as an unknown period on all three routes; no batch, no status change, no audit row; an actor granted the account (or the owner) still writes. | unit (service, per route) + integration, HTTP + PostgreSQL |

## UI states

No UI in A1. SCR-BATCH-01 shows both statuses side by side in Slice B.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Dual status (merged, #884) | Table, register/report/bank-match/list API, contract, AC-01…06. |
| A1b — Write scope (this branch) | The three write routes apply the actor's live carrier-account and warehouse grants (D10), AC-07. No contract, schema or migration change. |
| B — Batch screen | Both statuses as separate badges on SCR-BATCH-01 with the record actions. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows by mutation.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A1b: record D10 and AC-BAT-02-07.
- [x] T06 — A1b: unit rows per write route (RED by reverting the scope check), Supertest row, then the scope check.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the FK pins shop, period and account together.
- [x] Session, RBAC and permission guards on every route, re-checked in the transaction; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured; correlation only as a UUID; no free text or reference.
- [x] VND is BIGINT, exact JSON integers only, fail closed outside 0..2^53−1.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-batches/settlement-batches.unit.spec.ts src/settlement-batches/settlement-batches.order.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BAT-02-01 | `apps/api/src/settlement-batches/settlement-batches.unit.spec.ts:33` | RED with the zero-total rule removed: `actual: 'RECEIVED_SHORT', expected: 'UNMATCHED'`. GREEN: pass. |
| AC-BAT-02-04 | `apps/api/src/settlement-batches/settlement-batches.unit.spec.ts:86` | RED with the number-literal check removed: `actual: { body: { received_amount_vnd: 1000 } }, expected: 'non_integer_number'`. GREEN: pass. |
| AC-BAT-02-06 | `apps/api/src/settlement-batches/settlement-batches.unit.spec.ts:137` | RED with the fail-closed branch removed: `actual: 503, expected: 500`. GREEN: pass. |
| AC-BAT-02-05 (round 1) | `apps/api/src/settlement-batches/settlement-batches.order.unit.spec.ts:57` | RED before the fix: the reader answered `{"received_amount_vnd":1e3}` itself, `actual: 400, expected: null` (no answer before the handler). GREEN: the reader defers, a shopless session gets 403 on create, carrier-transfer, bank-match and the period create, and a shop session gets 400. |
| AC-BAT-02-04 (round 1) | `apps/api/src/settlement-batches/settlement-batches.order.unit.spec.ts:125` | RED before the fix: a wrong-period batch in a CLOSED period, `actual: { status: 409, code: 'PERIOD_CLOSED' }, expected: { status: 404, code: 'NOT_FOUND' }`. GREEN: 404 on both write routes in CLOSED and OPEN periods, nothing written. Each RED was re-checked by restoring only that fix's production file. |
| AC-BAT-02-07 (A1b) | `apps/api/src/settlement-batches/settlement-batches.grants.unit.spec.ts` | RED before the scope check (`bun test` from `apps/api`): 3 of 3 fail, `another carrier account OPEN`, `actual: 'ok', expected: '404 NOT_FOUND'` on create, carrier-transfer and bank-match. GREEN with the check: 3 pass, each route 404 with no write or audit row for an other-account, other-warehouse and grantless accountant, in OPEN and CLOSED periods; the granted and all-account controls still write. |
| AC-BAT-02-01…05, 07 | `apps/api/src/settlement-batches/settlement-batches.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run in the isolated gate via `apps/api/test-manifest/1430-settlement-batch-status.txt`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BAT-02 --file docs/product-spec/work-items/FEAT-BAT-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-batches/settlement-batches.unit.spec.ts src/settlement-batches/settlement-batches.order.unit.spec.ts src/settlement-batches/settlement-batches.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (Codex, `25affc2c`): CHANGES_REQUIRED. P1: the body reader answered 400 before the D5 403 for a shopless session; fixed by deferring body problems to `periodBody`, read by every handler after its 403 check (period routes too, FEAT-BAT-01 D6). P1: a wrong-period batch in a closed period was 409 PERIOD_CLOSED instead of 404; fixed by checking batch membership before the period status on both write routes.
- Round 2: pending.

## Residual limitations

Slice A1b leaves the batch list's read scope to FEAT-BAT-01 Slice A2 (D13, `feat/feat-bat-01-a2`); until it merges, a scoped accountant can still list batches of an ungranted account's period. FEAT-BAT-01 A1 is merged. No CLOSED period exists yet (FEAT-BAT-03), so the 409 PERIOD_CLOSED branch is not exercised. The bank total is entered per batch until bank allocations (FEAT-BNK-03) supply it. Batches cannot be edited or deleted. The HTTP + PostgreSQL suite and the migration were not executed locally.
