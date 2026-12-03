# FEAT-DASH-04 — Batch/COD dashboard: carrier report against bank evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-04` |
| Feature ID | `FEAT-DASH-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 126, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged FEAT-COD-01 A1 ledger (`apps/api/src/cod-ledger/**`: ledger state rule, non-locking actor re-read, shipment scope, canonical filter, GET body drain) and the merged `shipments`, `carrier_statements` and `statement_rows` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong total hides missing cash or invents a shortfall; a total over another shop's or another branch's shipments leaks COD amounts; a carrier report shown as received money breaks DEC-009. |
| Allowed paths | `apps/api/src/cod-dashboard/**`, the path pattern in `apps/api/src/cod-ledger/cod-ledger-body-drain.ts`, one import and one module line in `apps/api/src/app.module.ts`, `apps/api/test-manifest/1380-cod-dashboard.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-04-a1` |
| Implementation checkout | `.worktrees/dash04` from main `138796bc`. |
| Pull Request | Pending. Proposed title `[FEAT-DASH-04] Slice A1: Batch/COD dashboard of expected against carrier-reported COD with the bank leg kept separate`. |

## Business outcome

A shop's finance team opens one dashboard and sees, for a delivery window, how much COD carriers owe, how much carrier statements report, where reports are short, over, duplicated or missing, per carrier and per statement batch, and, as a separate leg, whether bank evidence proves the cash arrived. Until bank evidence exists the dashboard says so instead of treating a carrier report as money received. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-BAT-01 and REP-COD-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-04: Batch/COD dashboard, carrier report vs bank evidence. |
| [Baseline DEC-009](../docs/00-control/BASELINE-AND-DECISIONS.md) | A carrier report alone cannot prove receipt. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BAT-01 carrier transfer and bank status are independent; BR-BNK-04 received money needs bank evidence. |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-BAT-01 carrier and bank status separately; REP-COD-01 expected, carrier reported, received. |
| [FEAT-COD-01](FEAT-COD-01.md) | Ledger state rule (D3–D5), permission (D2), fresh authorization (D6), scope (D7), errors (D8). |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors. |

## Preconditions and dependencies

FEAT-COD-01 A1 is merged and computes one ledger state per delivered COD shipment. No bank transaction or allocation table exists on main (FEAT-IMP-05, FEAT-BNK-01 are other Work Items), so A1 can state the bank leg only as "no evidence". A1 writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — One read-only aggregate.** `GET /api/v1/cod-ledger/dashboard` (`getCodDashboard`) returns totals, a count per ledger state, a block per carrier and a list of statement batches for one window. It lives beside the ledger so the ledger's filter, permission and GET body drain apply unchanged (the drain pattern gains the `/dashboard` suffix). No write, event, job or migration.
2. **D2 — Bank leg.** The bank leg is a separate block: `bank.status` and each batch's `bank_status` are `NO_EVIDENCE` and every bank amount is null, because no bank evidence is stored on main. Nothing is summed into a "received" figure from carrier data (DEC-009, BR-BNK-04). A2 fills the leg from confirmed allocations after FEAT-BNK-01; new enum values are added then.
3. **D3 — Which shipments and how they count.** Exactly the FEAT-COD-01 ledger lines (DELIVERED, `cod_amount > 0`, session shop, caller's scope) whose `delivered_at` falls in the window, each with the FEAT-COD-01 state (`ledgerState`, exact matches only, statements of this shop only). `carrier_reported_cod_vnd` and `difference_vnd` cover only shipments one statement reports (MATCHED, SHORT, OVER); a MULTIPLE_STATEMENTS shipment is never summed into totals. `awaiting_report_count` counts AWAITING_CARRIER_REPORT.
4. **D4 — Window.** `from` and `to` are inclusive Vietnam (UTC+7) calendar dates, strict `YYYY-MM-DD` with a round-trip check that accepts every real calendar date, years 0000–9999 included (built with `setUTCFullYear`, because `Date.UTC` maps years 0–99 to 1900–1999). Response dates are formatted from their UTC parts as `YYYY-MM-DD`, never by slicing `toISOString` (which expands years outside 0000–9999 to `±YYYYYY`); a date outside 0000–9999 fails closed. `to` defaults to today, `from` to the 30 days ending on `to`, clamped so it never reaches before 0000-01-01; the instant bounds handed to the database are clamped to 0000-01-01T00:00:00.000Z–9999-12-31T23:59:59.999Z, the range Prisma's DateTime filter accepts (four-digit years) and the only range a row can carry, so 0000-01-01 in Vietnam starts at 0000-01-01T00:00Z instead of −000001-12-31T17:00Z; at most 92 days; `from` after `to` or after today is refused. `carrier_code` accepts the canonical code or the shared aliases (VTP, JT_EXPRESS), then checks membership. Unknown keys are rejected as `query`. Errors name fields only, never values.
5. **D5 — Batches.** A batch is a carrier statement of the session shop with at least one exact-matched row for a dashboard shipment. Its `carrier_reported_cod_vnd` and `shipment_count` cover those shipments only, never the statement header total, which may include shipments outside the caller's scope or window. `statement_status` is the statement's stored status. The list holds the 100 most recent (newest `period_end`, then id); `batch_count` gives the full number.
6. **D6 — Fresh authorization without locks.** As FEAT-COD-01 D6, reusing `readActor`: session (status, expiry, inactivity limit), user, role and permissions are re-read with ordinary reads in the same RepeatableRead transaction as the figures. `reconciliation:run_review_audit` is required; platform sessions without a shop get 403 before any input is validated. 401 SESSION_INVALID carries `next_action: LOGIN`.
7. **D7 — Bounded reads.** Shipments are read in id-ordered chunks of 5 000 inside the snapshot, each chunk's statement amounts grouped in the database; the transaction timeout is 20 s. Money is integer VND; a sum outside the safe-integer range fails the request (500) instead of being rounded.
8. **D8 — Errors and caching.** The FEAT-COD-01 catch-all filter applies (canonical pass-through, 503 for 5xx, 500 with one class-name log). Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, never 304).

## Author boundary and scope

In scope: the aggregate endpoint, its OpenAPI operation and schemas, generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: the bank leg's amounts and statuses beyond NO_EVIDENCE (A2, after FEAT-BNK-01), carrier transfer status per batch (FEAT-BAT-02), exports, the dashboard screen (Slice B), any write.

## Business rules and edge cases

- The tenant comes only from the session; another shop's statement naming this shop's shipment never counts.
- A scoped reader's batch amounts include only shipments inside its scope.
- No figure labelled received is ever derived from a carrier report.

## API, event and data impact

New operation `getCodDashboard` and schemas `CodBankStatus`, `CodDashboardAmounts`, `CodDashboardCarrier`, `CodDashboardStateCount`, `CodDashboardBatch`, `CodDashboard`, `CodDashboardResponse`, exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation's contract.

## WHERE (key files)

- `apps/api/src/cod-dashboard/cod-dashboard.controller.ts:25` — route, guards, permission, shop check, no-store response.
- `apps/api/src/cod-dashboard/cod-dashboard.service.ts:29` — snapshot read, chunked shipments, grouped statement amounts, statements.
- `apps/api/src/cod-dashboard/cod-dashboard-view.ts:56` — pure aggregate (totals, states, carriers, batches, bank leg).
- `apps/api/src/cod-dashboard/cod-dashboard-input.ts:67` — strict window and carrier filter.
- `apps/api/src/cod-ledger/cod-ledger-body-drain.ts:7` — drain pattern covers the dashboard.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-04-01 | A1. Matched, short (plus a fuzzy row), twice-reported, awaiting, in-transit, zero-COD and out-of-window shipments. | Totals, state counts and carriers follow the ledger rule; MULTIPLE_STATEMENTS not summed; bank NO_EVIDENCE with null amount; integer VND. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-04-02 | A1. Statement batches, more than 100 of them, and another shop. | Each batch sums only its dashboard shipments, newest first, capped at 100 with the full count; another shop sees only its own figures and its statement never moves this shop's. | unit + integration |
| AC-DASH-04-03 | A1. Window and filter input; no session, no grant, a holder. | Vietnam dates, defaults, 92-day cap, strict dates, aliases; 400 naming the field without echo; 401/403 canonical; holder 200. | unit + integration |
| AC-DASH-04-04 | A1. More shipments than one chunk. | Read in id chunks inside the snapshot; none lost or repeated. | unit |
| AC-DASH-04-05 | A1. A reader scoped to one warehouse; a GET with a malformed body. | Only that warehouse's shipments and their batch amounts; body drained, 200. | unit + integration |
| AC-DASH-04-06 | A1. A revoked session. | 401 SESSION_INVALID with LOGIN; `private, no-store`, no ETag. | integration |

## UI states

No UI in A1. The dashboard screen (window picker, carrier and batch tables, separate bank column) is Slice B.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Carrier leg aggregate (this branch) | Read API, contract, AC-01…06. About 330 production lines plus the contract. |
| A2 — Bank leg | Bank-evidenced amounts and statuses per batch and in totals, after FEAT-BNK-01. |
| B — Screen | Dashboard view with drill-down to the COD ledger. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no figure claims money received without bank evidence; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/cod-dashboard/cod-dashboard.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-04-01 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | RED with MULTIPLE_STATEMENTS shipments summed into the reported total: reported 710 000 and difference +10 000 instead of 510 000 and −90 000. GREEN: pass. |
| AC-DASH-04-05 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | RED with the drain pattern from main: the dashboard path passed through undrained (0 drained, 3 passed). GREEN: pass. |
| AC-DASH-04-02…04 | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` | GREEN: pass. |
| AC-DASH-04-03 (round 1 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (years 0000–0099 round-trip) | RED with `Date.UTC`: `from=0099-06-01&to=0099-06-02` gave 400 INVALID_DATE on both fields. GREEN with `setUTCFullYear`: 6/6 pass. |
| AC-DASH-04-03 (round 2 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (default window clamped at 0000-01-01) | RED with the unclamped default and `toISOString().slice(0, 10)`: `to=0000-01-01` without `from` gave `from: "-000001-12"`. GREEN with the clamp and `isoDay`: 7/7 pass. |
| AC-DASH-04-03 (round 3 fix) | `apps/api/src/cod-dashboard/cod-dashboard.unit.spec.ts` (Prisma `delivered_at` filter for `to=0000-01-01` and `to=9999-12-31`) | RED with the unclamped instants: the `findMany` where-filter carried `gte: -000001-12-31T17:00:00.000Z`, which Prisma rejects. GREEN with the clamp to 0000-01-01T00:00Z–9999-12-31T23:59:59.999Z: 8/8 pass. |
| AC-DASH-04-01…06 | `apps/api/src/cod-dashboard/cod-dashboard.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1380-cod-dashboard.txt` in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-04 --file docs/product-spec/work-items/FEAT-DASH-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/cod-dashboard/cod-dashboard.unit.spec.ts src/cod-dashboard/cod-dashboard.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (Codex, merge head `3371062f`): CHANGES_REQUIRED. P1: valid dates in years 0000–0099 were rejected as INVALID_DATE because `Date.UTC` maps years 0–99 to 1900–1999. Fixed in `cod-dashboard-input.ts` with `setUTCFullYear`; no other `Date.UTC` or two-digit-year construction in the module (`toISOString` pads years 0000–9999).
- Round 2 (Codex, head `cfa8bb20`): CHANGES_REQUIRED. P1: `to=0000-01-01` without `from` crossed into year −1 and slicing `toISOString` returned `from: "-000001-12"`, off D4 and OpenAPI `format: date`. Fixed in `cod-dashboard-input.ts`: the default `from` is clamped at 0000-01-01 and every response date (window and statement periods in `cod-dashboard-view.ts`) goes through `isoDay`, which formats from UTC parts and fails closed outside 0000–9999.
- Round 3 (Codex, head `69e07c06`): CHANGES_REQUIRED. P1: `to=0000-01-01` produced `start = -000001-12-31T17:00:00.000Z`, which the service passed to Prisma's `DateTime` filter; Prisma requires a four-digit year, so the request failed. Fixed in `cod-dashboard-input.ts`: `start` and `end` are clamped to 0000-01-01T00:00:00.000Z–9999-12-31T23:59:59.999Z (no row can lie outside it). They are the only Dates the module passes to Prisma (statements are read by id). The new unit test asserts the real `findMany` where-filter.
- Round 4: pending.

## Residual limitations

The bank leg is always NO_EVIDENCE until bank allocations exist (A2), so the dashboard shows what carriers report and what is missing, never what was received. Batch rows carry the statement's stored processing status, not a carrier transfer status (FEAT-BAT-02). The HTTP + PostgreSQL suite was not executed locally.
