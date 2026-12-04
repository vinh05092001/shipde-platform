# FEAT-BIL-02 — Usage statement: an explainable per-waybill ledger for a billing period

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BIL-02` |
| Feature ID | `FEAT-BIL-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 129, S11, Reporting, billing and administration (EPIC-REPORT) |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reads the `billable_events` ledger of `FEAT-BIL-01` (Slice A1 PASSed, branch `feat/feat-bil-01-a1`; this branch is based on it), the merged `statement_rows`, sessions, RBAC and the FEAT-RBAC-02 scope rule (`apps/api/src/orders/order-scope.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong period boundary or a missed adjustment misstates what the shop is billed; a leaked line exposes another shop's or another warehouse's waybills. |
| Allowed paths | `apps/api/src/billing/usage-*.ts`, two lines in `apps/api/src/billing/billing.module.ts`, one import, one call and one comment line in `apps/api/src/body-parsers.ts`, the `BillingAdjustment` model plus one unique key, one index and three back-relations in `prisma/schema.prisma`, `prisma/migrations/20261204150000_feat_bil_02_billing_adjustments/**`, `apps/api/test-manifest/1250-usage-statement.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bil-02-a1` |
| Implementation checkout | `.worktrees/bil02` from `feat/feat-bil-01-a1` at `192fcc5a` (FEAT-BIL-01 A1 merged with main `a068d407`). |
| Pull Request | Pending. Proposed title `[FEAT-BIL-02] Slice A1: read a month's usage statement with every charge and adjustment explained`. |

## Business outcome

Ship Dễ bills per audited waybill (BUSINESS-MODEL-KPIS). A shop's owner or finance user opens the usage statement of a month and sees, for every unit on it, why it exists: the waybill's first conclusive audit (statement, row, line number, shipment, time) or an adjustment that waives or reinstates an earlier charge, with its reason. Totals and lines come from one snapshot, so they always agree. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [REP-BIL-01](../docs/02-business/NOTIFICATIONS-REPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BIL-02: explainable per-waybill ledger and adjustments. |
| [Reports REP-BIL-01](../docs/02-business/NOTIFICATIONS-REPORTS.md) | Ship Dễ usage: first billable event, price version and adjustments. |
| [Baseline DEC-012](../docs/00-control/BASELINE-AND-DECISIONS.md) | One waybill is billed once per carrier account at first conclusive audit. |
| [Business rules BR-BIL-01…03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Bill once; never for not-eligible data; never rebill. |
| [Business model](../docs/01-product/BUSINESS-MODEL-KPIS.md) | Billing is based on reconciled waybills; no percentage-of-recovery fee. |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | SCR-BILL-01 `/settings/billing` (Slice B). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Finance A. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/billing` resource group, session-derived tenant, canonical errors, paged lists. |

## Preconditions and dependencies

`billable_events` (FEAT-BIL-01 A1) is the only charge source. FEAT-BIL-01 is PASSed but not yet merged, so this branch is based on it and must merge after it. No price catalog exists in the spec or the schema.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — One read, shop-wide readers only.** `GET /api/v1/billing/usage-statement` needs `reconciliation:run_review_audit` (the FEAT-BIL-01 permission) and a shop-wide reader: the system Owner, `search:tenant_wide`, or grants on every branch and every warehouse. The statement is the whole shop's bill, so a scoped user gets 403 rather than a partial bill. The session, user, role, permissions and grants are ordinary reads in one RepeatableRead snapshot (`inScopeSnapshot`, no FOR UPDATE), and the query is validated only after authorization. Platform sessions without a shop get 403 first.
2. **D2 — Period.** `period=YYYY-MM` (year 2000 or later) is a calendar month in Vietnam time, UTC+07:00 without daylight saving: from 00:00 on the 1st to 00:00 on the 1st of the next month, end exclusive. A charge belongs to the period of its `recorded_at`, an adjustment to the period of its `created_at`.
3. **D3 — Paging.** `page` 1…100000 and `page_size` 1…200 (default 50), digits only; repeated keys and other forms give 400 VALIDATION_ERROR naming the field, never echoing the value. `meta` carries `correlation_id`, `page`, `page_size` and `total` (lines across pages).
4. **D4 — Explained lines.** One ledger, ordered by `occurred_at` then `id`: each charge (`CHARGE`, +1, reason `FIRST_CONCLUSIVE_AUDIT`) and each adjustment (`WAIVER` −1 or `REINSTATEMENT` +1, with its reason). Every line names the charge (`billable_event_id`), waybill and carrier account and repeats the charge's evidence: statement, row, the row's line number (null once the row no longer exists, because the ledger is never rewritten), shipment and `billed_at`. The ledger is one tagged `$queryRaw` UNION filtered by the session shop in both branches; an adjustment joins its charge on (shop, id).
5. **D5 — Adjustments table now, command in A2.** `billing_adjustments` is added and read here. Kind and reason are CHECK lists (`WAIVER`, `REINSTATEMENT`; `AUDIT_REVERSED`, `DUPLICATE_WAYBILL`, `GOODWILL`, `CORRECTION`) mirrored in `usage-ledger.ts`; no free text is stored. A composite FK (merchant_id, billable_event_id) to a new unique key on `billable_events` keeps every adjustment in its charge's shop, `ON DELETE NO ACTION`. The authorised, audited command that writes adjustments is Slice A2.
6. **D6 — Units, not money, in A1.** No price catalog or price version exists. Totals are billable units: `charged_waybills`, `waived`, `reinstated` and `net_units` (negative when a month waives older charges). Price versions and integer VND amounts are Slice A3.
7. **D7 — Fail closed.** A ledger row with an unknown kind or reason (unreachable under the CHECKs) is an internal error (500), never shown as a guess.
8. **D8 — Errors and transport.** The FEAT-BIL-01 controller pattern and catch-all `OrderErrorFilter` are reused: canonical envelope, 401 SESSION_INVALID with `next_action: LOGIN`, 5xx mapped to 503. Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, never 304). A guard registered in `applyBodyParsers` before the global JSON parser answers any body with the canonical 400 without reading it.

## Author boundary and scope

In scope: the read, the `billing_adjustments` table and migration, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: writing adjustments (A2), prices and amounts (A3), the screen SCR-BILL-01 (Slice B), invoices and payment.

## Business rules and edge cases

- The tenant comes only from the session; neither ledger branch can return another shop's row.
- A charge recorded at 16:59:59.999Z on 30 November belongs to November; one at 17:00Z to December.
- A December waiver of a November charge appears in December with the November `billed_at`.

## API, event and data impact

New operation `getUsageStatement` and schemas `UsageStatementLine`, `UsageStatement`, `UsageStatementResponse`; generated types exported from `@shipde/contracts`. New table `billing_adjustments` (additive): CHECK lists on kind and reason, merchant FK `ON DELETE CASCADE`, composite FK to `billable_events` `ON DELETE NO ACTION`; on `billable_events` a unique (merchant_id, id) key and a (merchant_id, recorded_at) index. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/billing/usage-statement.controller.ts:27` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/billing/usage-statement.service.ts:30` — snapshot authorization, counts and the ledger query.
- `apps/api/src/billing/usage-ledger.ts:54` — period bounds, paging and the explained line (pure).
- `apps/api/src/billing/usage-request-guard.ts:22` — body refusal, registered in `applyBodyParsers`.
- `prisma/migrations/20261204150000_feat_bil_02_billing_adjustments/migration.sql:3` — table, CHECKs and keys.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BIL-02-01 | A1. Charges at 16:59:59.999Z and 17:00Z on 30 Nov, on 15 Dec and at 17:00Z on 31 Dec; a 20 Dec waiver of the November charge. | December: the two December charges and the waiver in order, totals 2/1/0/net 1, each line explained with evidence and line number; the waiver carries the November `billed_at`. November holds only its own charge. | unit + integration, HTTP + PostgreSQL |
| AC-BIL-02-02 | A1. `page=2&page_size=2`; missing, impossible, repeated or out-of-range parameters. | The third line only, same totals and `total` 3; 400 VALIDATION_ERROR naming the field without echo. | unit + integration |
| AC-BIL-02-03 | A1. Another shop's owner, a warehouse-scoped accountant, a role without the permission (with a bad period), a platform role, the system Owner, a revoked session, no session. | Another shop sees only its own lines; 403 for scoped, unpermitted (before validation) and platform; Owner reads; 401 SESSION_INVALID with LOGIN; 401 UNAUTHENTICATED. | unit + integration |
| AC-BIL-02-04 | A1. A request with a body (length or chunked). | 400 VALIDATION_ERROR `body`/NOT_ALLOWED, unread, `private, no-store`; `00` is empty. | unit + integration |

## UI states

No UI in A1. SCR-BILL-01 (`/settings/billing`) is Slice B.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Read the usage statement (this branch) | Read, adjustments table, contract, AC-01…04. About 330 production lines. |
| A2 — Adjust a charge | Authorised, audited WAIVER/REINSTATEMENT command with an idempotency key and a net-units guard. |
| A3 — Price version | Price versions and integer VND amounts per line and total (REP-BIL-01). |
| B — Usage screen | SCR-BILL-01 on `/settings/billing`. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows.
- [x] T03 — Implement table, read and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` (events, adjustments, the adjustment-to-charge join, evidence rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-read in the snapshot; cross-tenant negative test.
- [x] No audit row (read-only); no client value stored or echoed.
- [x] No money in A1 (D6); counts are integers from `count()`, no BigInt conversion. No external calls.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/billing/usage-statement.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BIL-02-01 | `apps/api/src/billing/usage-statement.unit.spec.ts` | RED with the UTC+07:00 offset removed: `period_start` was `2026-12-01T00:00:00.000Z`. GREEN: pass. |
| AC-BIL-02-03 | `apps/api/src/billing/usage-statement.unit.spec.ts` | RED with the shop-wide check removed: the warehouse-scoped accountant read the statement ("Missing expected rejection"). GREEN: pass. |
| AC-BIL-02-02, 04 | `apps/api/src/billing/usage-statement.unit.spec.ts` | GREEN: pass. |
| AC-BIL-02-01…04 | `apps/api/src/billing/usage-statement.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1250-usage-statement.txt` in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BIL-02 --file docs/product-spec/work-items/FEAT-BIL-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/billing/usage-statement.unit.spec.ts src/billing/usage-statement.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Slice A3 — Price versions and integer VND amounts

| Field | Value |
|---|---|
| Status | `IN_PROGRESS` (Slice A3) |
| Assigned author | `CLAUDE` (Slice A3, 2026-12-04, under the Operator's standing authorization) |
| Branch | `feat/feat-bil-02-a3` |
| Implementation checkout | `.worktrees/bil02a3` from `origin/main` at `6220999c`. Independent of Slice A2 (`feat/feat-bil-02-a2`, open): A3 only reads `billing_adjustments`, which A1 created. |
| Allowed paths | `apps/api/src/billing/usage-*.ts`, the `BillingPriceVersion` model and one back-relation on `Merchant` in `prisma/schema.prisma`, `prisma/migrations/20261205170000_feat_bil_02_price_versions/**`, `apps/api/test-manifest/1252-usage-price.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Pull Request | Pending. Proposed title `[FEAT-BIL-02] Slice A3: the usage statement prices every line and the month in integer VND from the shop's price version`. |

Outcome: the owner or finance user reading a month's usage statement (A1) sees, on every line, the price version that applies to it and the line's amount in integer VND, and the month's total amount, or an explicit statement that some lines have no price yet (REP-BIL-01: "first billable event, price version and adjustments").

### Slice A3 decisions (Claude, 2026-12-04)

16. **D16 — Price versions belong to a shop.** New table `billing_price_versions`: `id`, `merchant_id`, `code` (`A-Z`, `0-9`, `.`, `_`, `-`, at most 32), `unit_price_vnd` (integer VND per billable unit, 0…10 000 000), `effective_from` and `created_at`; unique (shop, `code`) and (shop, `effective_from`); merchant FK `ON DELETE CASCADE`. Final pricing is still open (OI-007) and pilot shops may be priced differently, so no platform list price is invented. A published version is never changed: a `BEFORE UPDATE` trigger refuses any update; a new price is a new version.
17. **D17 — Which version prices a line.** A line is priced by its shop's version in effect at its charge's `billed_at`: the latest `effective_from` at or before it. An adjustment is priced by its charge's version, so a waiver returns exactly what was charged even after a price change. `amount_vnd` = `units` × `unit_price_vnd`.
18. **D18 — Unpriced is explicit.** A line whose charge predates every version of its shop has `price_version` and `amount_vnd` null. Totals add `amount_vnd`, the sum over every line of the period (all pages, the same snapshot), and `unpriced_lines`; `amount_vnd` is null when any line of the period is unpriced, so a partial sum is never shown as the bill and no default price is used.
19. **D19 — Integer money.** Amounts are integer VND: the database sums in `bigint`; the result becomes a JSON number only when it is a safe integer, otherwise the read fails closed (500). No floating point.
20. **D20 — Tenancy and access unchanged.** The version lookup is filtered by the session shop in the ledger query and in the totals query; another shop's versions never price this shop's lines. No new route or permission: the D1 snapshot authorization and the D8 transport apply.
21. **D21 — Writing versions is later.** No route writes price versions in A3; a Ship Dễ operator command is Slice A3b. Because a version dated in the past would reprice earlier statements, that command must refuse an `effective_from` before the time it is published.

### Slice A3 scope

In scope: the price-version table and migration, line and total amounts in the usage statement read, the OpenAPI schemas and generated types, unit tests and the HTTP + PostgreSQL rows added to the A1 suite. Out of scope: writing price versions (A3b), discounts, taxes, invoices and payment, the screen (B).

### Slice A3 acceptance

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BIL-02-10 | A3. The shop has version `LIST-2026-11` (1 000 VND from 1 Nov) and `LIST-2026-12` (1 500 VND from 17:00Z on 30 Nov, the instant of the first December charge); December holds two charges and the waiver of the November charge. | Both charges priced by `LIST-2026-12` (+1 500 each, the boundary inclusive), the waiver by its charge's `LIST-2026-11` (−1 000); totals `amount_vnd` 2 000, `unpriced_lines` 0; November 1 000. | unit + integration |
| AC-BIL-02-11 | A3. Another shop whose only version starts after its charge; the same shop without versions (A1 rows). | Its lines have `price_version` and `amount_vnd` null, totals `amount_vnd` null with `unpriced_lines` 2; its version never prices the first shop's lines. | unit + integration |
| AC-BIL-02-12 | A3. A period sum beyond the safe integer range or not an integer; a version row with a missing column or a negative price. | 500 fail closed, never a rounded or guessed amount (a negative period sum from waived older charges is valid). | unit |

### Slice A3 tasks

- [x] T08 — A3: record D16–D21 and AC-10…12.
- [x] T09 — A3: write the unit tests, observe RED, implement table, read and contract; unit rows GREEN.
- [ ] T10 — A3: run the HTTP + PostgreSQL rows in the isolated gate.

### Slice A3 verify and RED

Unit rows, from `apps/api`: `bun test ./src/billing/usage-price.unit.spec.ts ./src/billing/usage-statement.unit.spec.ts` (manifest `apps/api/test-manifest/1252-usage-price.txt`).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BIL-02-11 | `apps/api/src/billing/usage-price.unit.spec.ts` | RED with the unpriced rule removed: a period with 2 unpriced lines showed `amount_vnd` 1500. RED with the shop filter removed from the version lookup: the lookup no longer carried the session shop. GREEN: pass. |
| AC-BIL-02-10, 12 | `apps/api/src/billing/usage-price.unit.spec.ts` | GREEN: pass (4/4 in the file; 9/9 with the A1 unit file, whose totals now carry the amount fields). |
| AC-BIL-02-10, 11 | `apps/api/src/billing/usage-statement.supertest.spec.ts` (last test, plus the A1 totals rows) | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1250-usage-statement.txt` in the isolated gate. |

### Slice A3 residual limitations

No price version can be published yet (A3b), so every shop's lines stay unpriced (`amount_vnd` null, counted in `unpriced_lines`) until a Ship Dễ operator publishes one. Discounts, taxes and invoices are out of scope. The HTTP + PostgreSQL rows were not executed locally.

## Residual limitations

Adjustments can be read but not yet written (A2); amounts wait for a price version (A3). The branch must merge after FEAT-BIL-01. The HTTP + PostgreSQL suite was not executed locally.
