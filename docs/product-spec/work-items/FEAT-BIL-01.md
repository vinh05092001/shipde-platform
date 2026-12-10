# FEAT-BIL-01 — Billable event: bill each waybill once at its first conclusive audit

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BIL-01` |
| Feature ID | `FEAT-BIL-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 128, S11, Reporting, billing and administration (EPIC-REPORT) |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged `carrier_statements`, `statement_rows`, `shipments` and `carrier_accounts` tables, sessions, RBAC (`FEAT-RBAC-01`, `lockAndAuthorizeActor`) and the FEAT-RBAC-02 scope rule (`apps/api/src/orders/order-scope.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B billable event recording UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A double event overbills the shop; a missed one underbills Ship Dễ; a leaked event exposes another shop's usage. |
| Allowed paths | `apps/api/src/billing/**`, one import and one module line in `apps/api/src/app.module.ts`, one import, one call and one comment line in `apps/api/src/body-parsers.ts`, the `BillableEvent` model and two back-relations in `prisma/schema.prisma`, `prisma/migrations/20261203140100_feat_bil_01_billable_events/**`, `apps/api/test-manifest/830-billable-events.txt`, `apps/web/src/features/billable-events/**`, `apps/web/src/app/reconciliation/billing/events/page.tsx`, `apps/web/src/tests/billable-events.test.ts`, `apps/web/e2e/billable-events.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bil-01-b-billable-events-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main `acd992120`. |
| Pull Request | A1 merged (`feat/feat-bil-01-a1`). B pending, proposed title `[FEAT-BIL-01] Slice B: concluded carrier statement billable events recording UI (/reconciliation/billing/events)`. |

## Business outcome

Ship Dễ charges per audited waybill (BUSINESS-MODEL-KPIS: "a waybill becomes billable once, at its first conclusive audit result"). A shop's finance user who has concluded a carrier statement audit records the billable events for it: one event per waybill per carrier account, never a second one for a rerun, revision or follow-up. The usage statement (FEAT-BIL-02) and REP-BIL-01 read this ledger. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [DEC-012](../docs/00-control/BASELINE-AND-DECISIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BIL-01: one event at first conclusive audit. |
| [Baseline DEC-012](../docs/00-control/BASELINE-AND-DECISIONS.md) | One waybill is billed once per carrier account at first conclusive audit; rerun, carry-forward and claim follow-up are not billed again. |
| [Business rules BR-BIL-01…03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Bill once using tenant + carrier account + waybill; no billing for not-eligible or data-incomplete; no rebill. |
| [State machines, processing status](../docs/02-business/STATE-MACHINES.md) | MATCHED vs SOURCE_ONLY / CARRIER_ONLY / AMBIGUOUS / DATA_INCOMPLETE per waybill snapshot. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | BillingEvent entity; waybill uniqueness is carrier_account_id + normalized waybill. |
| [Backend architecture](../docs/06-architecture/BACKEND-ARCHITECTURE.md) | Composite unique constraints enforce billing idempotency. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/billing` resource group, session-derived tenant, canonical errors. |

## Preconditions and dependencies

`carrier_statements` (status DRAFT / RECONCILED / CLOSED) and `statement_rows` (with `match_status` and `matched_shipment_id`) exist on main and are the only stored audit outcome per waybill today. The audit-run engine (FEAT-AUD-08), statement import (FEAT-IMP-04) and matching (FEAT-MAT-01) are other Work Items; A1 bills from whatever they have stored and later sources call the same recorder.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is one command on one source.** `POST /api/v1/billing/carrier-statements/{id}/billable-events` records the events of one concluded carrier statement. It is the only conclusive per-waybill audit outcome merged today. Usage listing and statements are FEAT-BIL-02; audit runs (FEAT-AUD-08) call the same recorder when they land.
2. **D2 — Permission.** `reconciliation:run_review_audit` (Owner, Accountant and Finance hold it; Warehouse and Ops/CS do not): billing follows the audit conclusion. No new permission or role change. Platform sessions without a shop are refused with 403 before any shop read or id check.
3. **D3 — Conclusive.** A statement is conclusive when its status is `RECONCILED` or `CLOSED`; `DRAFT` gives 409 CONFLICT and records nothing. A row is billable only when `match_status = MATCHED_EXACT` and its matched shipment belongs to the session shop and the statement's carrier account. Fuzzy, ambiguous and unmatched rows and rows matched elsewhere are not conclusive (BR-BIL-02) and are counted in `not_billable_rows`.
4. **D4 — One event per source occurrence.** The waybill is the matched shipment's stored tracking code (already normalized upper case without spaces). A statement lists several fee lines per waybill; the first exact line (lowest line number, then id) is the evidence. The unique key (shop, carrier account, waybill) is the billing idempotency record: inserts use `ON CONFLICT DO NOTHING`, so a repeat, a revised statement or a carry-forward never bills again (BR-BIL-03). Source ids (shipment, statement, row) are evidence references without foreign keys, so a revised or removed statement never rewrites the ledger.
5. **D5 — Concurrency, READ COMMITTED.** `lockAndAuthorizeActor` locks and re-reads the actor (user, role, permissions); the session is then re-checked with every SessionGuard rule (ACTIVE, not revoked, absolute expiry, 30-day inactivity, `INACTIVITY_DAYS`); the statement row is locked `FOR UPDATE`, so two runs on one statement serialize. Two statements naming one waybill race only on the unique key; under READ COMMITTED the second insert waits for the first and skips it once committed, without a serialization failure.
6. **D6 — Idempotent response.** The command needs no Idempotency-Key: its effect is keyed by the business key itself (D4). The response describes the statement's billing state (`billed_waybills` from this statement, `already_billed_waybills` billed from another statement, `not_billable_rows`) plus `recorded` (events added by this request), so a repeat returns the same state with `recorded: 0`. One audit row `BILLABLE_EVENTS_RECORDED` is written only when something was recorded; it holds counts and the correlation id only in UUID form, never a client value.
7. **D7 — Scope.** The FEAT-RBAC-02 write rule (`orderInScope` without tenant-wide widening, like `orderWritable`) applies to the statement's own branch and warehouse, resolved by `orderOrigin` exactly as for orders; the system Owner is unscoped. Out-of-scope, foreign, missing and malformed ids give the same 404 RESOURCE_NOT_FOUND. A statement with neither branch nor warehouse can be billed only by the system Owner.
8. **D8 — Errors and transport.** The catch-all `/orders` filter (`OrderErrorFilter`) is reused: canonical envelope with `meta.correlation_id`, 401 SESSION_INVALID always with `next_action: LOGIN`, 5xx mapped to 503, non-HTTP errors to 500 with one class-name log. Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, never 304). A route guard registered in `applyBodyParsers` before the global JSON parser replaces an undecodable id (`%FF`) with a fixed unknown id (canonical 404 after 401/403) and answers any body (any transfer coding or a non-zero decimal Content-Length; `00` is empty) with a canonical 400 without reading it.
9. **D9 — No amount in A1.** The event carries no price: the pricing plan and price version are part of the usage statement (FEAT-BIL-02, REP-BIL-01). Counts are integers; when money is added it is integer VND.

## Author boundary and scope

In scope: the record command, the `billable_events` table and migration, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: usage listing, statements, pricing and adjustments (FEAT-BIL-02); billing from audit runs (FEAT-AUD-08); any UI; any carrier call; changes to statements or rows.

## Business rules and edge cases

- The tenant comes only from the session; another shop's shipment matched on this shop's statement is never billed.
- A shipment on another carrier account of the same shop is not billed from this statement (the key includes the account).
- Validation and denial responses never echo the submitted id.

## API, event and data impact

New operation `recordBillableEvents` and schemas `BillableEventsRecordResult`, `BillableEventsRecordResponse`; generated types exported from `@shipde/contracts`. New table `billable_events` (additive migration): unique (merchant_id, carrier_account_id, waybill), a visible-ASCII CHECK on `waybill`, merchant FK `ON DELETE CASCADE`, composite (merchant_id, carrier_account_id) FK to `carrier_accounts` `ON DELETE NO ACTION` so billed usage outlives nothing but its shop. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/billing/billing.controller.ts:26` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/billing/billing.service.ts:76` — locks, session re-check, scope, conclusive check, insert and summary.
- `apps/api/src/billing/billable-plan.ts:16` — one candidate per waybill and the replay-stable summary (pure).
- `apps/api/src/billing/billing-request-guard.ts:38` — undecodable id and body refusal, registered in `applyBodyParsers`.
- `prisma/migrations/20261203140100_feat_bil_01_billable_events/migration.sql:3` — table, unique key and foreign keys.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BIL-01-01 | A1. A RECONCILED statement with two exact fee lines for one waybill, one exact line for another, a fuzzy, an unmatched, an exact row on another account's shipment and one on another shop's shipment. | 200; two events (first line as evidence, statement account); `not_billable_rows` 4; one audit row with counts. | unit + integration, HTTP + PostgreSQL |
| AC-BIL-01-02 | A1. The same command again. | 200 with the same state and `recorded` 0; no new event or audit row; a non-UUID correlation id never reaches the audit row. | unit + integration |
| AC-BIL-01-03 | A1. A CLOSED revision of the statement names an already billed waybill. | `already_billed_waybills` 1, `recorded` 0; still one event for that waybill (BR-BIL-03). | unit + integration |
| AC-BIL-01-04 | A1. A DRAFT statement. | 409 CONFLICT canonical; nothing recorded. | unit + integration |
| AC-BIL-01-05 | A1. Another shop's owner, this shop's owner on a foreign statement, an unknown id, `%FF`, a scoped accountant outside and inside the statement's warehouse, a platform role. | Same 404 without echo for foreign/unknown/malformed/out-of-scope; 403 for the platform role; the granted accountant records; the other shop bills only its own statement. | unit + integration |
| AC-BIL-01-06 | A1. No session, a role without the permission, a body, a revoked session. | 401 UNAUTHENTICATED (also for `%FF`), 403 FORBIDDEN, 400 VALIDATION_ERROR `body`/NOT_ALLOWED without reading it, 401 SESSION_INVALID with LOGIN; all `private, no-store`. | unit + integration |
| AC-BIL-01-07 | B. Finance triggers body-free billable-event recording on `/reconciliation/billing/events`, sees idempotent replay (`recorded: 0`), handles 409 DRAFT/404/403/401 safely, and passes axe WCAG 2.1 AA. | Strict decoder validates counts (`recorded <= billed_waybills`), UI omits Content-Type/body per D8, renders counts and safe error panels cleanly with zero axe violations. | unit (`billable-events.test.ts`) + Playwright Chromium & AxeBuilder (`billable-events.interactions.spec.ts`) |

## UI states

Slice B (`/reconciliation/billing/events`) implements UUID statement input, body-free `POST /billing/carrier-statements/{id}/billable-events`, new-record vs idempotent-replay (`recorded: 0`) count summary, 409 DRAFT conflict alert, 404 out-of-scope alert, `ForbiddenPanel` (403), `SessionScreen` (401), and retryable `ErrorPanel`. The usage statement screen (SCR-BILL-01 `/settings/billing`) is FEAT-BIL-02.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Record from concluded statements (this branch) | Command, table, contract, AC-01…06. About 360 production lines. |
| A2 — Record from audit runs | When FEAT-AUD-08 lands, its first OFFICIAL run per waybill calls the same recorder. |
| B — Billable event trigger screen (`/reconciliation/billing/events`, this branch) | Body-free recording form, idempotent count summary (`billed_waybills`, `already_billed_waybills`, `not_billable_rows`, `recorded`), and 409/404/403/401 states (`AC-BIL-01-07`). |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows.
- [x] T03 — Implement table, module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their locked statement, shipments and events by `merchant_id`); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked under row locks; cross-tenant negative test.
- [x] Audit rows hold counts and a server-form correlation id only.
- [x] No money in A1 (D9); counts are integers. No external calls.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/billing/billing.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BIL-01-01, 05 | `apps/api/src/billing/billing.unit.spec.ts` | RED with the line-number sort removed from `billable-plan.ts`: W1 was billed from line 2 (`r2`) instead of line 1 (`r1`). GREEN: pass. |
| AC-BIL-01-04 | `apps/api/src/billing/billing.unit.spec.ts` | RED with `DRAFT` added to the conclusive statuses: "Missing expected rejection". GREEN: pass. |
| AC-BIL-01-02, 03, 06 | `apps/api/src/billing/billing.unit.spec.ts` | GREEN: pass. |
| AC-BIL-01-01…06 | `apps/api/src/billing/billing.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/830-billable-events.txt` in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BIL-01 --file docs/product-spec/work-items/FEAT-BIL-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/billing/billing.unit.spec.ts src/billing/billing.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Billing reads the statement-level audit outcome until audit runs exist (A2). The event carries no price until FEAT-BIL-02. The HTTP + PostgreSQL suite was not executed locally. A carrier account with billed usage cannot be deleted on its own (none of the merged routes deletes one).

## Form error verification

An empty or invalid statement id on `/reconciliation/billing/events` now marks the field with `aria-invalid="true"`, links it to the `role="alert"` message through `aria-describedby`, moves keyboard focus to the field and sends no request. Editing the field clears the mark. The new Chromium interaction case covers the empty submit; typecheck, targeted lint, format and the billable-events unit tests ran locally.

- UI follow-up: the billing-event screen uses an icon page header, white sections, one primary action and responsive semantic count tiles.
- Vietnamese copy replaces raw states and internal references; the response no longer echoes the statement ID, and lookup references are behind technical details.
- Body-free recording, identifier validation, role checks, retry and replay semantics are unchanged.
