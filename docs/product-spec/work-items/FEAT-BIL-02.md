# FEAT-BIL-02 — Usage statement: an explainable per-waybill ledger for a billing period

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BIL-02` |
| Feature ID | `FEAT-BIL-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 129, S11, Reporting, billing and administration (EPIC-REPORT) |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reads the `billable_events` ledger of `FEAT-BIL-01` (Slice A1 MERGED), the merged `statement_rows`, sessions, RBAC and the FEAT-RBAC-02 scope rule (`apps/api/src/orders/order-scope.ts`). Slice A2 builds on Slice A1 (MERGED, `91cabb0a`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2/A3, 2026-12-04); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong period boundary or a missed adjustment misstates what the shop is billed; a leaked line exposes another shop's or another warehouse's waybills. |
| Allowed paths | Slice B: `apps/web/src/features/billing-usage/**`, `apps/web/src/app/settings/billing/**`, `apps/web/src/tests/billing-usage.test.ts`, `apps/web/e2e/billing-usage.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2/A3 (merged): `apps/api/src/billing/usage-*.ts`, `apps/api/src/billing/billing.module.ts`, `apps/api/src/billing/billing.service.ts`, `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261204150000_feat_bil_02_billing_adjustments/**`, `prisma/migrations/20261205130000_feat_bil_02_adjustment_command/**`, `prisma/migrations/20261205170000_feat_bil_02_price_versions/**`, `apps/api/test-manifest/1250-usage-statement.txt`, `apps/api/test-manifest/1252-usage-price.txt`, `apps/api/test-manifest/1255-usage-adjustment.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-bil-02-b-billing-ui` |
| Implementation checkout | Slice B: `.worktrees/20261205-bil02b-delivery` from `origin/main` at `8fb94d7d8`. Slice A2: `.worktrees/bil02a2` from `origin/main` at `0577cae1`. Slice A1: `.worktrees/bil02` from `feat/feat-bil-01-a1` at `192fcc5a`. |
| Pull Request | Slice A1 #886, Slice A2 #917, Slice A3 #919 (all merged). Slice B pending, proposed title `[FEAT-BIL-02] Slice B: usage statement and billing adjustments UI (SCR-BILL-01)`. |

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

### Slice A2 decisions (Claude, 2026-12-04)

9. **D9 — Command and authority.** `POST /api/v1/billing/adjustments` with body `{ billable_event_id, kind, reason_code }` and an `Idempotency-Key` header writes one adjustment of one charge. It needs `reconciliation:run_review_audit` (RBAC "Run/review audit": Owner A, Finance A). In one READ COMMITTED transaction the actor rows are locked and re-read (`lockAndAuthorizeActor`), every SessionGuard rule is re-checked (`assertLiveSession`, FEAT-BIL-01), and the actor must be the system Owner or hold grants on every branch and every warehouse: the adjustment changes the whole shop's bill, and tenant-wide search never grants a write. Platform sessions and shops' scoped or unpermitted users get 403 before the body is read or validated.
10. **D10 — Reasons a shop may give.** `kind` is `WAIVER` or `REINSTATEMENT`. A shop may give `AUDIT_REVERSED`, `DUPLICATE_WAYBILL` or `CORRECTION`. `GOODWILL` is a Ship Dễ concession, not a shop's correction of its own audit, so the shop command refuses it (400 `reason_code`); a Ship Dễ operator command is deferred. No free text is stored.
11. **D11 — Net-units guard.** A charge's net units are 1 − its waivers + its reinstatements and stay 0 or 1: a WAIVER needs net 1, a REINSTATEMENT needs net 0, anything else is 409 `INVALID_STATE_TRANSITION` (BR-BIL-03: a waybill is never billed twice, and a waiver never makes a charge negative). The charge row is locked `FOR UPDATE` before the key and the net units are read, so two adjustments of one charge serialize and the second sees the first. `created_at` is `clock_timestamp()` read under that lock, so a later adjustment is never dated before an earlier one in the ledger.
12. **D12 — Idempotency.** Columns `idempotency_key` (16–128 printable ASCII without space) and `request_hash` (SHA-256 of the charge id, kind and reason) with a unique (merchant_id, idempotency_key) key. The same key with the same request returns the stored adjustment with 200 and writes nothing, even if the guard would now refuse it; the same key with another request is 409 `IDEMPOTENCY_CONFLICT`. A unique violation (two requests racing on one key for different charges) reruns the transaction once, which then replays or conflicts. The columns are nullable with a CHECK that both are set or both null, because the table predates the command; every A2 row carries both.
13. **D13 — Audit.** Each new adjustment writes one `BILLING_ADJUSTED` audit row on the `BillableEvent`: adjustment id, kind, reason, units and the net units before and after, and the correlation id only when it is a UUID. The key and request hash never enter the audit row or a response.
14. **D14 — Response.** 201 for a new adjustment, 200 for a replay: `data` is the adjustment (id, charge id, waybill, carrier account, kind, units, reason, `created_by`, `created_at`) with `charge_net_units` (0 after a WAIVER, 1 after a REINSTATEMENT), `meta.correlation_id`; `Cache-Control: private, no-store`. A charge that is not the session shop's, or not a UUID, is 404 `RESOURCE_NOT_FOUND`. The adjustment appears in the usage statement of the month of its `created_at` (D2, D4).
15. **D15 — Body.** A route reader registered in `applyBodyParsers` sets the body aside unread (the FEAT-IMP-05 helper also used by FEAT-BNK-03); the controller reads it after the guards and the shop check: strict JSON (`application/json`, UTF-8, no duplicated key), at most 1 KiB (413 `PAYLOAD_TOO_LARGE`), closed fields, errors naming the field and never the value.

## Author boundary and scope

In scope: the read, the `billing_adjustments` table and migration, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: writing adjustments (A2), prices and amounts (A3), the screen SCR-BILL-01 (Slice B), invoices and payment.

Slice A2 in scope: the adjustment command, its migration (two columns, one CHECK, one unique key), OpenAPI and generated types, unit and HTTP + PostgreSQL tests. Slice A2 out of scope: a Ship Dễ operator command and `GOODWILL` (D10), approval by a second person, prices (A3) and the screen (B).

## Business rules and edge cases

- The tenant comes only from the session; neither ledger branch can return another shop's row.
- A charge recorded at 16:59:59.999Z on 30 November belongs to November; one at 17:00Z to December.
- A December waiver of a November charge appears in December with the November `billed_at`.
- A2: a waived charge cannot be waived again and an unwaived charge cannot be reinstated, whatever the key; a waive, reinstate, waive sequence is allowed and nets 0.

## API, event and data impact

New operation `getUsageStatement` and schemas `UsageStatementLine`, `UsageStatement`, `UsageStatementResponse`; generated types exported from `@shipde/contracts`. New table `billing_adjustments` (additive): CHECK lists on kind and reason, merchant FK `ON DELETE CASCADE`, composite FK to `billable_events` `ON DELETE NO ACTION`; on `billable_events` a unique (merchant_id, id) key and a (merchant_id, recorded_at) index. No outbox event, job or change to an existing operation.

Slice A2: new operation `adjustBillableEvent` (`POST /billing/adjustments`) and schemas `BillingAdjustmentRequest`, `BillingAdjustment`, `BillingAdjustmentResponse`. Additive migration: nullable `idempotency_key` and `request_hash` on `billing_adjustments`, a CHECK that both or neither are set, a unique (merchant_id, idempotency_key) key. One `BILLING_ADJUSTED` audit action. No outbox event or job.

## WHERE (key files)

- `apps/api/src/billing/usage-statement.controller.ts:27` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/billing/usage-statement.service.ts:30` — snapshot authorization, counts and the ledger query.
- `apps/api/src/billing/usage-ledger.ts:54` — period bounds, paging and the explained line (pure).
- `apps/api/src/billing/usage-request-guard.ts:22` — body refusal, registered in `applyBodyParsers`.
- `prisma/migrations/20261204150000_feat_bil_02_billing_adjustments/migration.sql:3` — table, CHECKs and keys.
- A2: `apps/api/src/billing/usage-adjustment.controller.ts` (route, guards, body after authorization), `usage-adjustment.service.ts` (locks, guard, idempotency, audit), `usage-adjustment-input.ts` (closed body, key, request hash, net-units rule, pure), `usage-adjustment-body.ts` (route reader).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BIL-02-01 | A1. Charges at 16:59:59.999Z and 17:00Z on 30 Nov, on 15 Dec and at 17:00Z on 31 Dec; a 20 Dec waiver of the November charge. | December: the two December charges and the waiver in order, totals 2/1/0/net 1, each line explained with evidence and line number; the waiver carries the November `billed_at`. November holds only its own charge. | unit + integration, HTTP + PostgreSQL |
| AC-BIL-02-02 | A1. `page=2&page_size=2`; missing, impossible, repeated or out-of-range parameters. | The third line only, same totals and `total` 3; 400 VALIDATION_ERROR naming the field without echo. | unit + integration |
| AC-BIL-02-03 | A1. Another shop's owner, a warehouse-scoped accountant, a role without the permission (with a bad period), a platform role, the system Owner, a revoked session, no session. | Another shop sees only its own lines; 403 for scoped, unpermitted (before validation) and platform; Owner reads; 401 SESSION_INVALID with LOGIN; 401 UNAUTHENTICATED. | unit + integration |
| AC-BIL-02-04 | A1. A request with a body (length or chunked). | 400 VALIDATION_ERROR `body`/NOT_ALLOWED, unread, `private, no-store`; `00` is empty. | unit + integration |
| AC-BIL-02-05 | A2. Finance waives a billed charge (`AUDIT_REVERSED`), then reinstates it (`CORRECTION`). | 201 each, `charge_net_units` 0 then 1; both appear in the month's usage statement after the charge, in order; one `BILLING_ADJUSTED` audit row each with net before/after and no key. | unit + integration |
| AC-BIL-02-06 | A2. Net-units guard: waive an already waived charge with a new key; reinstate a charge never waived; two waivers of one charge at once. | 409 INVALID_STATE_TRANSITION, nothing written; of the concurrent pair exactly one 201 and one 409. | unit + integration |
| AC-BIL-02-07 | A2. Idempotency: the same key and body twice; the same key with another reason; a missing or malformed key. | 200 with the same adjustment id, one row and one audit row; 409 IDEMPOTENCY_CONFLICT; 400 VALIDATION_ERROR naming `Idempotency-Key`. | unit + integration |
| AC-BIL-02-08 | A2. A role without the permission (with an invalid body), a warehouse-scoped accountant, a platform role, another shop's charge, a revoked session, no session. | 403 before body validation; 403; 403; 404 RESOURCE_NOT_FOUND; 401 SESSION_INVALID with LOGIN; 401 UNAUTHENTICATED. | unit + integration |
| AC-BIL-02-09 | A2. Unknown field, non-UUID charge, unknown kind, `GOODWILL`, malformed or duplicated-key JSON, a body over 1 KiB. | 400 VALIDATION_ERROR naming each field without echoing the value; 413 PAYLOAD_TOO_LARGE. | unit + integration |
| AC-BIL-02-13 | Slice B. Owner or shop-wide finance user opens `/settings/billing`, switches periods (UTC+07:00), reviews priced KPI totals and per-waybill evidence lines, and sees explicit unpriced notice when `unpriced_lines > 0` (`amount_vnd === null`). | `GET /api/v1/billing/usage-statement` renders KPI cards (`charged_waybills`, `waived`, `reinstated`, `net_units`, integer VND `amount_vnd` or explicit unpriced state), evidence columns (`line_number` or removed indicator, `billed_at`), price version codes, and pagination; passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-BIL-02-14 | Slice B. User submits a `WAIVER` or `REINSTATEMENT` adjustment (`AUDIT_REVERSED`, `DUPLICATE_WAYBILL`, `CORRECTION`) with `Idempotency-Key`, handles `409 INVALID_STATE_TRANSITION` without leaking server text, and handles `403`/`401` guards. | `POST /api/v1/billing/adjustments` sends `Idempotency-Key` and refreshes the statement snapshot on 200/201; `409` displays a Vietnamese warning banner with correlation id; `403` renders `ForbiddenPanel`; `401` ends the session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |

## UI states

SCR-BILL-01 (`/settings/billing`, Slice B):
- **Period selector**: month picker (`YYYY-MM`, Asia/Ho_Chi_Minh UTC+07:00), previous/next month buttons, and manual reload.
- **Totals & unpriced banner**: 5 KPI cards (`charged_waybills`, `waived`, `reinstated`, `net_units`, `amount_vnd` formatted as integer VND via `formatVnd`) plus explicit unpriced-lines notice whenever `unpriced_lines > 0` (D18).
- **Explainable ledger table**: `occurred_at`, kind pill (`CHARGE`/`WAIVER`/`REINSTATEMENT`), `waybill`, reason label, evidence (`line_number` or removed notice + `billed_at`), units (`+1`/`-1`), price version code + integer VND amount, and per-line adjustment trigger with pagination.
- **Inline adjustment form**: kind (`WAIVER`/`REINSTATEMENT`), shop-allowed reasons (`AUDIT_REVERSED`, `DUPLICATE_WAYBILL`, `CORRECTION` only — never `GOODWILL`), per-draft `Idempotency-Key`, in-flight lock, safe `409`/`403`/`404`/`503` feedback banners with correlation IDs, and snapshot reload on success.
- **Access & session states**: `LoadingPanel`, `ForbiddenPanel` (403 shop-wide permission/scope refusal), `ErrorPanel` (with retry), and `401` session expiry via `SessionScreen`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Read the usage statement (merged) | Read, adjustments table, contract, AC-01…04. |
| A2 — Adjust a charge (merged) | Authorised, audited WAIVER/REINSTATEMENT command with an idempotency key and a net-units guard (D9–D15, AC-05…09). |
| A2b — Ship Dễ concession | A Ship Dễ operator command for `GOODWILL` waivers (D10). |
| A3 — Price version (merged) | Price versions and integer VND amounts per line and total (REP-BIL-01, AC-10…12). |
| B — Usage screen (this branch) | SCR-BILL-01 on `/settings/billing`: period statement viewer, integer VND & unpriced-lines display, and idempotent WAIVER/REINSTATEMENT adjustment UI (AC-13…14). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows.
- [x] T03 — Implement table, read and contract; unit rows GREEN.
- [x] T04 — Run the HTTP + PostgreSQL suite in the isolated gate (merged in A1).
- [x] T05 — A2: record D9–D15 and AC-05…09.
- [x] T06 — A2: write the unit tests, observe RED, implement command, migration and contract; unit rows GREEN.
- [x] T07 — A2: run the HTTP + PostgreSQL suite in the isolated gate (merged in A2).
- [x] T11 — Slice B: implement `/settings/billing` UI (`usage-statement-api.ts`, `UsageStatementPanel.tsx`, `app/settings/billing/page.tsx`), unit decoder tests (`billing-usage.test.ts`), and Playwright Chromium + axe suite (`billing-usage.interactions.spec.ts`).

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
| AC-BIL-02-06 | `apps/api/src/billing/usage-adjustment.unit.spec.ts` | A2 (`bun test ./src/billing/usage-adjustment.unit.spec.ts` from `apps/api`). RED with the WAIVER guard removed: a second waiver was written. GREEN: pass. |
| AC-BIL-02-08 | `apps/api/src/billing/usage-adjustment.unit.spec.ts` | A2. RED with the shop-wide check removed: the warehouse-scoped accountant adjusted ("Missing expected rejection"). GREEN: pass. |
| AC-BIL-02-05, 07, 09 | `apps/api/src/billing/usage-adjustment.unit.spec.ts` | A2. GREEN: pass (5/5 in the file). |
| AC-BIL-02-05…09 | `apps/api/src/billing/usage-adjustment.supertest.spec.ts` | A2. Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1255-usage-adjustment.txt` in the isolated gate. |
| AC-BIL-02-01…04 | `apps/api/src/billing/usage-statement.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1250-usage-statement.txt` in the isolated gate. |
| AC-BIL-02-13…14 | `apps/web/src/tests/billing-usage.test.ts`, `apps/web/e2e/billing-usage.interactions.spec.ts` | Unit tests verify UTC+07:00 period bounds, strict statement/line/adjustment decoding, unpriced-lines fail-closed invariant, and net-units invariant; Playwright Chromium + axe suite verifies priced statement + `WAIVER` submission with `Idempotency-Key` + refresh + 0 axe violations, unpriced-lines notice, `409 INVALID_STATE_TRANSITION` safe banner, `403 ForbiddenPanel`, and `401` session end. |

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

Slice A2 writes adjustments from shop finance users; `GOODWILL` and a Ship Dễ operator command wait for A2b. Amounts wait for a price version (A3). The branch must merge after FEAT-BIL-01. The HTTP + PostgreSQL suite was not executed locally.

## Platform-only adjustment verification (review-0912 P1-4)

Security review `review-0912-authz.md` P1-4 found that an Owner or Accountant could loop `POST /api/v1/billing/adjustments` with fresh Idempotency-Keys and waive the shop's own usage charges, which also lowered Ship Dễ revenue. The shop route is removed. `POST /api/v1/admin/shops/{merchant_id}/billing/adjustments` replaces it behind `AdminAuthGuard`. Inside the writing transaction the service locks the operator's session and user `FOR SHARE` and checks again that the user is an active `PLATFORM_ADMIN` without a shop. A required `note` of 10 to 500 characters becomes the `reason` of the `BILLING_ADJUSTED` audit row, which is written in the same transaction in the shop's log. `GOODWILL` is now accepted, since only Ship Dễ adjusts. The request hash (v2) binds the note. Shops still read every adjustment on the usage statement. The web statement drops the adjust form and its column and says that only Ship Dễ adjusts.

The service unit file passed 5/5. With the role check removed, AC-BIL-02-08 failed (RED) and passed again when it was restored. The supertest file covers shop roles getting 404 on the old route and 403 on the admin route, suspended and revoked admins, another shop's charge under the path shop, the note in the idempotency binding, and the audit row's actor and reason. It was type-checked but not run locally, because no PostgreSQL was available. The API and spec typechecks, the web typecheck, `bun run contract:check`, the web decode tests and `git diff --check` passed. The Playwright statement spec was rewritten so it asserts no adjust control and no POST, but it was not run locally.

### Review 6c4a fixes

- **MFA.** The writing transaction also requires the live session's `auth_assurance = MFA` with an `mfa_verified_at`, the same check as the ADM-05 shop lifecycle and the merged `AdminAuthGuard`. A password-only platform-admin session gets 403 `MFA_REQUIRED` and nothing is written.
- **No credentials in the audit note.** A note that the shared `redactSensitiveData` helper would change (a bearer token, `password:`, `api_key=`, a credential URI) is refused with 400 `VALIDATION_ERROR` on `note`. The value is never echoed or stored, so the operator rewrites the note.
- **Length in code points.** The 10–500 note bounds count Unicode code points, as the OpenAPI `minLength` and `maxLength` do.
