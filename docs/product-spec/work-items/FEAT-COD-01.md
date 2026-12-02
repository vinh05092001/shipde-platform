# FEAT-COD-01 — COD ledger: expected against carrier-reported COD per shipment

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-COD-01` |
| Feature ID | `FEAT-COD-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 114, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged `shipments`, `carrier_statements` and `statement_rows` tables, sessions, RBAC (`FEAT-RBAC-01`) and the FEAT-RBAC-02 order scope rule (`apps/api/src/orders/order-scope.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong ledger line hides missing cash or invents a shortfall; a leaked line exposes another shop's COD amounts. |
| Allowed paths | `apps/api/src/cod-ledger/**`, one import and one module line in `apps/api/src/app.module.ts`, one import and one call in `apps/api/src/body-parsers.ts`, the `isSessionExpired` helper in `apps/api/src/session/session.service.ts` (byte-identical to the FEAT-ADR-02 hunk), `apps/api/test-manifest/610-cod-ledger.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-cod-01-a1` |
| Implementation checkout | `.worktrees/cod01-a1` from main `ab248e6e`. |
| Pull Request | Pending. Proposed title `[FEAT-COD-01] Show expected against carrier-reported COD per delivered shipment`. |

## Business outcome

A shop's finance team sees, for every delivered shipment that carries COD, how much cash the carrier owes (expected), how much the carrier's statement says it collected, and whether the two agree. Shortfalls and doubtful double reports become visible per waybill before money is settled (DEC-009: a carrier report alone cannot prove receipt, so the bank leg follows in A2). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-COD-01: expected, carrier reported and bank received. |
| [Baseline DEC-009](../docs/00-control/BASELINE-AND-DECISIONS.md) | Ship Dễ provides a COD ledger and bank reconciliation; a carrier report alone cannot prove receipt. |
| [Reports REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md) | COD ledger: expected, carrier reported and actually received. |
| [Data lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Expected COD comes from the approved source order; carrier COD from the carrier statement. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. Scope includes branch and warehouse. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, page pagination, canonical errors. |

## Preconditions and dependencies

`shipments.cod_amount`, `carrier_statements` and `statement_rows` (with `match_status` and `matched_shipment_id`) exist on main. No module reads them as a ledger yet. Statement import (FEAT-IMP-04), matching (FEAT-MAT-01) and bank allocation (FEAT-BNK-01) are other Work Items; A1 reads whatever they have stored and writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the read-only expected and carrier legs.** `GET /api/v1/cod-ledger` lists ledger lines. The bank-received leg needs bank transactions and allocations that no merged module stores yet, so it is A2; the contract adds it additively. No write, event or job in A1.
2. **D2 — Permission.** `reconciliation:run_review_audit` (Owner, Accountant, Finance hold it; Warehouse and Ops/CS do not). No new permission or role change. Platform sessions without a shop are denied.
3. **D3 — Which shipments.** One line per shipment of the session shop with `current_status = DELIVERED` and `cod_amount > 0`: COD is owed once the parcel is delivered. Returned, lost or in-transit shipments owe no COD and are out of A1; COD reported for them is a discrepancy (FEAT-AUD-02).
4. **D4 — Carrier-reported amount.** The sum of `cod_collected` over statement rows with `match_status = MATCHED_EXACT` whose statement belongs to the session shop. Fuzzy, ambiguous and unmatched rows are not a carrier report (FEAT-MAT-01 exact match only). A matched row with zero COD counts as a report of zero.
5. **D5 — State.** `AWAITING_CARRIER_REPORT` (no exact row), `MULTIPLE_STATEMENTS` (rows from more than one statement: a revised or duplicate statement must be reviewed, never summed into a silent match), otherwise `MATCHED`, `SHORT` or `OVER` by exact integer comparison. Amounts from distinct statements stay separate: `statement_reports` lists each statement's own sum (ordered by statement id), and `carrier_reported_cod_vnd` and `difference_vnd` (reported minus expected) are set only when exactly one statement reports the line, so they are null for AWAITING_CARRIER_REPORT and MULTIPLE_STATEMENTS. Amounts are integer VND; a value outside the safe-integer range fails the request (500) instead of being rounded.
6. **D6 — Fresh authorization without locks.** The permission, user, role and session (status, absolute expiry and the 30-day inactivity limit through `isSessionExpired` from `session.service.ts`) are re-read with ordinary reads in the same RepeatableRead transaction as the ledger rows. A read takes no FOR UPDATE locks, which would deadlock with role deletion and serialize shops on the system role rows. An invalid session gives 401 SESSION_INVALID with `next_action: LOGIN`.
7. **D7 — Scope.** The FEAT-RBAC-02 order read rule applies to the shipment's own `branch_id` and `warehouse_id`: the system Owner and `search:tenant_wide` holders see all lines; others see a line only when every present dimension resolves to a granted row, and never a line with neither. Resolution matches order-scope exactly (a canonical UUID resolves to the row with that id first, then by code), expressed as a query filter so paging stays correct. Empty grants deny. A wildcard (`*`) grant covers its whole dimension, including a stored reference that no longer resolves, exactly as `allows()` in `order-scope.ts` decides it for orders.
8. **D8 — Errors and caching.** A catch-all filter passes a canonical error only with string `code`/`message` and boolean `retryable`, rebuilds `fields` from strings, maps other 4xx by status and any 5xx to 503 SERVICE_UNAVAILABLE, and any non-HTTP error to 500 INTERNAL_ERROR with one structured log line (class name only; a non-UUID correlation id is withheld). Every response is `Cache-Control: private, no-store`, written with `res.end` so no ETag and never a 304. A body sent on the GET is drained unread by a route-scoped reader registered in `applyBodyParsers`, so the global JSON parser cannot answer it with a non-canonical 400/413/415.
9. **D9 — Paging.** `page` 1–100000 (default 1) and `page_size` 1–200 (default 50); unknown query keys are rejected as `query` without echoing names or values. Order: newest delivery first, then shipment id.

## Author boundary and scope

In scope: `GET /api/v1/cod-ledger` with `carrier_code` (canonical code or the shared VTP / JT_EXPRESS aliases, normalized by `normalizeCarrierCode` from `@shipde/contracts`), `page`, `page_size`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: the bank-received leg, ledger totals and period filters (A2); exports; the SCR ledger view (B); discrepancy findings and cases (FEAT-AUD-02, FEAT-CAS-01); any write or carrier call.

## Business rules and edge cases

- The tenant comes only from the session; another shop's statement row that names this shop's shipment never counts.
- Two statements reporting the same shipment never produce MATCHED or OVER by summing; the line says MULTIPLE_STATEMENTS, with null single reported amount and difference and each statement's amount in `statement_reports`.
- Validation errors name the field and never echo submitted values.

## API, event and data impact

New operation `listCodLedger` and schemas `CodLedgerState`, `CodLedgerEntry`, `CodLedgerStatementReport`, `CodLedgerListResponse`; generated types exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation. `isSessionExpired` is extracted in `session.service.ts` without behaviour change (same hunk as FEAT-ADR-02, so either merge order is clean).

## WHERE (key files)

- `apps/api/src/cod-ledger/cod-ledger.controller.ts:24` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/cod-ledger/cod-ledger.service.ts:27` — snapshot read: re-authorization, scoped page, grouped exact statement amounts.
- `apps/api/src/cod-ledger/cod-scope.ts:25` — non-locking actor re-read and the scope filter.
- `apps/api/src/cod-ledger/cod-ledger-view.ts:31` — ledger state and line (pure).
- `apps/api/src/cod-ledger/cod-ledger-input.ts:34` — strict query.
- `apps/api/src/cod-ledger/cod-ledger.filter.ts:61` — catch-all canonical envelope.
- `apps/api/src/cod-ledger/cod-ledger-body-drain.ts:14` — GET body drain, registered in `applyBodyParsers`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-COD-01-01 | A1. Delivered COD shipments with an exact full report, a short report plus a fuzzy row, reports on two statements, and none. | MATCHED, SHORT with the difference (fuzzy ignored), MULTIPLE_STATEMENTS with count 2, null reported and difference and one amount per statement, AWAITING_CARRIER_REPORT with null reported and difference; integer VND. | unit + integration, HTTP + PostgreSQL |
| AC-COD-01-02 | A1. Another shop's owner lists; its statement also names this shop's shipment. | Each shop sees only its own lines; the foreign row never changes this shop's amounts. | integration, HTTP + PostgreSQL |
| AC-COD-01-03 | A1. No session, a role without `reconciliation:run_review_audit`, and a holder. | 401 / 403 canonical with meta.correlation_id and no data; the holder gets 200. | integration, HTTP |
| AC-COD-01-04 | A1. In-transit and zero-COD shipments exist; carrier filter, paging, bad and unknown query values. | Only delivered COD lines; filter (aliases VTP and JT_EXPRESS normalized) and paging honoured with meta page/page_size; 400 VALIDATION_ERROR naming the field without echo. | unit + integration |
| AC-COD-01-05 | A1. An accountant scoped to one warehouse. | Sees only lines in that warehouse (stored by code or id); lines with no branch or warehouse are hidden; empty grants deny. | unit + integration |
| AC-COD-01-06 | A1. A non-HTTP failure, a 5xx, a forged field value, a GET with a malformed body, a revoked session. | 500 INTERNAL_ERROR without detail and one class-name log; 503; no echoed value; body ignored (200); 401 SESSION_INVALID with LOGIN; all `private, no-store`, no ETag. | unit + integration |

## UI states

No UI in A1. The ledger screen (filters, state chips, per-line drill-down) is Slice B and consumes this operation.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Expected and carrier legs (this branch) | Read API, contract, AC-01…06. About 450 production lines. |
| A2 — Bank leg and totals | Bank-received amount from confirmed allocations (after FEAT-BNK-01), totals per state and period filters. |
| B — Screen | Ledger view with state filters and drill-down. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/cod-ledger/cod-ledger.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-COD-01-01 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with the MULTIPLE_STATEMENTS check removed: the two-statement case is reported as MATCHED. GREEN: pass. |
| AC-COD-01-05 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with UUID-code shadowing removed: the other row's id appears among granted references. GREEN: pass. |
| AC-COD-01-01 (D5, review round 1) | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with `cod-ledger-view.ts` at dcdd5212: expected 100 000 with two statements of 100 000 each gave `carrier_reported_cod_vnd` 200000 (expected null) and no `statement_reports`. GREEN: pass. |
| AC-COD-01-04 (aliases, review round 1) | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | RED with `cod-ledger-input.ts` at dcdd5212: `carrier_code=VTP` threw 400 VALIDATION_ERROR on `carrier_code`. GREEN: VTP gives VIETTEL_POST, JT_EXPRESS gives JT; `vtp`, `constructor`, `__proto__` stay 400. |
| AC-COD-01-04, 06 | `apps/api/src/cod-ledger/cod-ledger.unit.spec.ts` | GREEN: pass. |
| AC-COD-01-01…06 | `apps/api/src/cod-ledger/cod-ledger.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/610-cod-ledger.txt` in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-COD-01 --file docs/product-spec/work-items/FEAT-COD-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/cod-ledger/cod-ledger.unit.spec.ts src/cod-ledger/cod-ledger.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

The bank leg is not shown yet (A2), so MATCHED means "carrier report agrees", not "cash received" (DEC-009). The HTTP + PostgreSQL suite was not executed locally. A shipment whose stored branch or warehouse reference resolves to no shop row is visible only to tenant-wide readers and to readers holding the wildcard grant for that dimension, as for orders.
