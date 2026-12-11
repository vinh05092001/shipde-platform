# FEAT-BAT-01 — Settlement periods, batches and waybills with control totals

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BAT-01` |
| Feature ID | `FEAT-BAT-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 108, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`FEAT-RBAC-01`) and merged carrier accounts (`FEAT-CAR-02`). Does not use the unmerged settlement policy (`FEAT-SET-01`, #730) or COD ledger (`FEAT-COD-01`, #753) code. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, Slice A3 and Slice B, 2026-12-04; under the Operator's standing authorization); `GEMINI` (Slice B2 settlement-period sidebar link, 2026-12-06) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. Periods scope every later batch, audit run and period close; an overlapping or foreign period would double-count or leak another shop's settlement money. |
| Allowed paths | `apps/api/src/settlement-periods/**`, one import and one module line in `apps/api/src/app.module.ts`, the body reader registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/770-settlement-periods.txt`, `prisma/schema.prisma` (one model, a Merchant and a CarrierAccount relation line), `prisma/migrations/20261203130000_feat_bat_01_settlement_periods/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice A2 adds: `apps/api/src/settlement-batches/**` (count input, period totals, scoped list), `apps/api/test-manifest/1440-settlement-batch-totals.txt`, `prisma/schema.prisma` (one `SettlementBatch` column) and `prisma/migrations/20261205130000_feat_bat_01_batch_waybill_count/`. Slice A3 adds: `apps/api/src/settlement-batches/batch-waybills*.ts`, one controller and one provider line in `apps/api/src/settlement-batches/settlement-batches.module.ts`, `apps/api/test-manifest/1445-settlement-batch-waybills.txt`, the OpenAPI path and schemas and their generated types; no migration. Slice B adds: `apps/web/src/app/reconciliation/settlement-batches/page.tsx`, `apps/web/src/features/settlement-batches/**`, one entry in `apps/web/src/components/shell/navigation.ts` and `apps/web/src/tests/settlement-batches-*.ts(x)` (two test files and their shared fixtures) and `apps/web/e2e/settlement-batches.interactions.spec.ts`; no API, contract, schema or migration change. Slice B2 (per FEAT-BAT-03 D13) updates the `settlement-periods` href in `apps/web/src/components/shell/navigation.ts`, its unit regressions in `apps/web/src/tests/navigation-routes.test.ts` and `apps/web/src/tests/app-shell.test.tsx`, its AppShell browser QA in `apps/web/e2e/app-shell.spec.ts`, this Work Item; no route alias, API, contract, schema or migration change. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `fix/feat-bat-01-mobile-batch-row` |
| Implementation checkout | `.worktrees/bat01` from main `5ef8dff3` (A1, branch `feat/feat-bat-01-a1`, merged #792); `.worktrees/bat01a2` from main `0577cae1` (A2, merged #912); `.worktrees/bat01b` from main `f22d0f89` (A3, merged #958); `.worktrees/bat01b` again from main `4294e57e` (Slice B, branch `feat/feat-bat-01-b`); `.worktrees/20261206-bat01-period-navigation` from main `a57dc747c` (Slice B2, branch `feat/feat-bat-01-settlement-period-navigation`) |
| Pull Request | A1 #792 (merged), A2 #912 (merged), A3 #958 (merged). Slice B2 pending, proposed title `[FEAT-BAT-01] Fix settlement-periods finance sidebar navigation href` |

## Business outcome

A shop's finance team opens a settlement period for one carrier account: the dated scope that carrier batches, their member waybills and control totals, audit runs and the period close all attach to. Periods of one account never overlap, so a waybill or a transfer can belong to only one period and is never counted twice. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BAT-01: Period → batches → waybills with control totals. FEAT-BAT-02 (dual status) and FEAT-BAT-03 (close/reopen) are separate features. |
| [Glossary](../docs/00-control/GLOSSARY.md) | Settlement batch = carrier settlement/remittance grouping of many waybills; carry-forward continues into a later period. |
| [PR-05 Audit a settlement](../docs/02-business/END-TO-END-PROCESSES.md) | Step 1 "freeze a period scope"; step 10 reconcile carrier batches; step 12 close the period. |
| [UC-AUD-01](../docs/02-business/USE-CASES.md) | Actor FINANCE runs a settlement audit over a period. |
| [Business rules BR-BAT-01, BR-MIS-01](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Batch carrier-transfer and bank statuses are independent; thresholds are evaluated per account/batch. |
| [State machines, Settlement batch](../docs/02-business/STATE-MACHINES.md) | NOT_REPORTED/REPORTED and NO_DATA…RECEIVED_OVER (later slices). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner A, Ops manager V, Finance A. Reopening a closed period needs a finance approver (FEAT-BAT-03). |
| [Data model](../docs/04-data/schema.dbml) | `audit_periods` (tenant, carrier_account_id, period_start, period_end, status), `settlement_batches`. |
| [OpenAPI](../contracts/openapi.yaml) | Existing `createAuditPeriod` with `AuditPeriodInput {carrier_account_id, period_start, period_end}`; canonical path `/audit-periods`. |

## Preconditions and dependencies

`carrier_accounts` (FEAT-CAR-02) and the RBAC permission `reconciliation:run_review_audit` (held by OWNER, ACCOUNTANT and FINANCE) are on main. No period, batch or settlement-line table exists on main. Settlement policy (FEAT-SET-01) and the COD ledger (FEAT-COD-01) are in open PRs; this slice touches none of their files or tables.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — Settlement period = `audit_periods`.** The data model has one period entity (`audit_periods`), PR-05 freezes a period before importing and closes it at the end, and the contract already declares `POST /audit-periods` with exactly the period fields. A1 implements that operation and adds `GET /audit-periods`; the response schema is named `SettlementPeriod`. No second period table is introduced.
2. **D2 — A1 is periods only.** Batches with control totals (A2), batch membership of waybills (A3) and the batch screen SCR-BATCH-01 (B) follow. A1 has no money field, so nothing here can mis-add VND; A2 stores amounts as BIGINT VND and converts with a 0..MAX_SAFE_INTEGER check.
3. **D3 — Status.** A1 writes `OPEN` only; the CHECK constraint lists `IN ('OPEN')`. FEAT-BAT-03 adds CLOSED with its reopen approval.
4. **D4 — Dates.** `period_start` and `period_end` are inclusive calendar dates (Asia/Ho_Chi_Minh business days, stored as `DATE`), `period_end` ≥ `period_start`, at most 366 days. Impossible dates (2026-02-30) fail a round trip. The CHECK constraint mirrors the order and length.
5. **D5 — No overlap per carrier account; concurrency.** The create runs in READ COMMITTED: session, user, role, permission and resource grants are re-read with ordinary reads (`readActorPermissions`; no `FOR UPDATE` on the shared role or role-permission rows, which every accountant on the same system role would queue on), then only the carrier account row is locked `FOR NO KEY UPDATE` (scoped by shop, which also yields the 404 for a foreign or unknown account). A grant revoked after that read is honoured from the next request on. Creates for one account therefore run one at a time, and the overlap read, taken after the lock is granted, sees every period the previous holder committed (READ COMMITTED takes a fresh snapshot per statement). An overlap (any shared day) is 409 `PERIOD_OVERLAP`, not retryable. Different accounts never block each other. A database exclusion constraint would need the `btree_gist` extension, which no migration installs; it is deferred.
6. **D6 — Permission and resource scope.** Opening and listing periods use `reconciliation:run_review_audit` ("Run/review audit"). No new permission or role change. The RBAC matrix is binding: permission evaluation includes the actor's warehouse and carrier-account scope, so periods are not tenant-wide. The actor's live grants are applied with the FEAT-CAR-02 `accountScope` filter (owner without a custom role: every account; anyone else: accounts inside `carrier_account_scopes` and `warehouse_scopes`/`store_scopes`). The list returns only periods of granted accounts, whatever the `carrier_account_id` filter. A create for an ungranted account of the shop is the same 404 `NOT_FOUND` as a foreign or unknown one, so it neither leaks existence nor writes a period that would make the granted accountant's create a 409. A session without a shop gets 403 before the body or query is judged.
7. **D7 — Errors and transport.** A catch-all filter rebuilds canonical errors from string code/message, boolean retryable, string next_action and well-formed fields only; any other 4xx becomes HTTP_ERROR, anything else 503 SERVICE_UNAVAILABLE with one structured `console.error` (class name only; the correlation ID only when it is a UUID, else `withheld:<uuid>`). A 401 SESSION_INVALID always carries `next_action: LOGIN`. Every response (success and error) is written with `res.end` and `Cache-Control: private, no-store`, so Express adds no ETag and no 304 is reachable. A route-scoped body reader registered in `applyBodyParsers` takes every body on the path but answers nothing: a malformed, duplicate-key, non-UTF-8, compressed, non-JSON or over-4-KiB body is recorded on the request (body headers dropped, rest drained, FEAT-RET-05 custody pattern), so the session, permission and shop checks answer 401/403 first and the controller then raises the canonical 400/413; Content-Length is read as a decimal (`00` is empty), and a body sent with a GET is drained unparsed.
8. **D8 — Masked audit.** Each create writes one `AuditLog` row (`settlement_period.opened`) in the same transaction with the account, dates and status. The correlation ID is kept only when it is a UUID; no client free text is stored.
9. **D9 — No Idempotency-Key.** Opening a period has no external effect, and a retried identical create cannot write a second row: it overlaps the first and gets 409, after which the client lists.

Slice A2 decisions (Claude, 2026-12-04, same authorization):

10. **D10 — Extend, do not duplicate.** FEAT-BAT-02 A1 (#884) already shipped `settlement_batches` with the external reference (unique per account) and `carrier_reported_amount_vnd`, and its create/list routes. A2 adds only the carrier-reported waybill count and the period totals to those routes; no second batch table or route.
11. **D11 — Waybill count.** `carrier_reported_waybill_count` is the number of waybills the carrier statement says the batch covers: an optional integer 0..1,000,000 on `POST …/settlement-batches` (fraction, exponent, negative, string or larger is 400 naming the field). Absent means the carrier did not state one and is stored as NULL, never guessed as 0; batches registered before A2 stay NULL. A CHECK mirrors the range. A3 compares it with the member waybills.
12. **D12 — Period totals.** `GET …/settlement-batches` returns `totals` next to `data` and `meta`, computed over every batch of the period (not the page) in the same RepeatableRead snapshot as the rows: `batch_count`, `carrier_reported_amount_vnd` (sum), `carrier_reported_waybill_count` (sum of the stated counts), `batches_without_waybill_count`, `bank_received_amount_vnd` (sum of the bank observations) and `batches_without_bank_data`. An empty period has zero totals. A sum outside 0..2^53−1 fails closed as the FEAT-BAT-02 non-retryable 500 `INTERNAL_ERROR` (D7 there), never a rounded number.
13. **D13 — Read scope.** The batch list and its totals apply the actor's carrier-account and warehouse grants (D6, `grantedAccounts`): a period whose account is outside the grants is the same 404 as a foreign or unknown one, so a scoped accountant cannot read another account's money totals. (FEAT-BAT-02 A1 listed batches tenant-wide; A2 closes that for the read path.)
14. **D14 — No new audit or idempotency.** The count is written in the existing registration transaction and its `settlement_batch.registered` audit row (no count or amount in it, FEAT-BAT-02 D8). The totals read writes nothing.

Slice A3 decisions (Claude, 2026-12-04, same authorization):

15. **D15 — Member waybills are the settlement lines already on main.** FEAT-IMP-04 A3 writes one `settlement_lines` row per promoted carrier statement line (waybill, COD, fee total) under its batch. A3 adds a read over them; it adds no table, column or migration. A batch registered by hand (FEAT-BAT-02) has no lines.
16. **D16 — Amount control check at read time.** A line's net is `cod_vnd − fee_total_vnd` (the rule FEAT-IMP-04 uses to set the batch amount). The batch is flagged by comparing the sum of its line nets with `carrier_reported_amount_vnd`: `NO_LINES` when it has no line, `MATCHED` when equal, else `MISMATCH`, with the signed `difference_vnd = line net sum − carrier_reported_amount_vnd`. Nothing is stored, so the flag can never go stale against the lines.
17. **D17 — Totals cover the whole batch.** Line count and the COD, fee and net sums come from one aggregate over every line of the batch (no skip or take), in the same RepeatableRead snapshot as the page. Every amount that leaves the API is an exact JSON integer: COD, fee and their sums must lie in 0..2^53−1 and nets and the difference in ±(2^53−1), else the read fails closed as the non-retryable 500 `INTERNAL_ERROR` (the FEAT-BAT-02 `BatchAmountRangeError`).
18. **D18 — Permission and scope.** Reading lines is "Run/review audit" (`reconciliation:run_review_audit`), like reading periods and batches, with live grants re-read in the snapshot (`readActorPermissions`). The period is looked up with the D6 `grantedAccounts` filter (as D13 does for the batch list), and the batch must belong to that period and shop. A malformed id, another shop's period or batch, a batch of another period, or a period whose carrier account is outside the actor's grants are all the same 404 `NOT_FOUND`, and no line is read. A session without a shop gets 403 before the path, query or body is judged.
19. **D19 — Shape and order.** Each line returns `id`, `row_number` (its statement row, the lineage to the staged import), `waybill`, `cod_vnd`, `fee_total_vnd` and `net_vnd`, ordered by `row_number` then `id`. Paging is the batch list's (default 50, max 200, page ≤ 100000). Read-only: no audit row and no Idempotency-Key.
20. **D20 — Waybill count check.** The A2 `carrier_reported_waybill_count` (D11) is compared with the batch's line count, independently of the amount: `NOT_STATED` when the carrier stated no count (never guessed as 0), `MATCHED` when equal, else `MISMATCH`. The stated count is returned next to the flag.

Slice B decisions (Claude, 2026-12-04, same authorization):

21. **D21 — Read-only screen first.** SCR-BATCH-01 lives at `/reconciliation/settlement-batches` with a navigation entry in the "Đối soát" group shown to holders of `reconciliation:run_review_audit`, the permission every read it calls needs (D6, D13, D18). Slice B writes nothing: registering a batch and recording the carrier transfer or the bank match are FEAT-BAT-02 Slice B, which plugs its buttons into the actions slot each batch row already renders (`renderActions`), so that slice adds no layout of its own. Period open/close stays on the API (FEAT-BAT-03).
22. **D22 — Flow.** The screen lists the session shop's visible periods (`GET /audit-periods`, page size 200, newest first, each with its dates, carrier account and OPEN/CLOSED). Picking a period loads its batches with the A2 period totals (page size 50, paged); each batch row shows the reference, control amount, stated waybill count (or "not stated"), and the carrier transfer status and the bank status as two separate badges, never merged into one (BR-BAT-01). Opening a batch shows its member waybills (A3, page size 50, paged) with the whole-batch totals, the amount flag with its signed difference and the waybill count flag. Changing the period closes the open batch.
23. **D23 — Strict decode, no partial data.** Every answer must be the contract shape: closed objects, UUIDs, real calendar dates, safe integers in the contract ranges, known enums, and `meta` echoing the requested page and page size. Fields that the API derives together must agree: `REPORTED` exactly when `carrier_reported_on` is set, `NO_DATA` exactly when `bank_received_amount_vnd` is null, `OPEN` exactly when `closed_at` is null, a waybill line's net equals COD minus fee, and the waybill totals' difference, amount flag and count flag follow D16 and D20. Anything else is shown as "could not load" with the lookup code, never as data.
24. **D24 — States.** Each of the three reads has loading, empty (no period, a period without batches with its zero totals, a batch without lines with `NO_LINES`), error (5xx, network, off-contract: fixed text, lookup code, retry), forbidden (403, dedicated panel), not found (404: the period or batch is gone or now outside the actor's grants; back to the period list) and signed-out (401: the session is ended and the sign-in panel shown). Server error text is never shown; the lookup code is the body's `meta.correlation_id`, else the `x-correlation-id` header.
25. **D25 — Request ordering.** A new period, batch, page or retry aborts the previous request of that panel, and only the answer to the current query renders; the screen is mounted with `key={token}` so a new sign-in starts empty.
26. **D26 — Settlement-periods sidebar href (Slice B2, per FEAT-BAT-03 D13).** `apps/web/src/app/reconciliation/settlement-periods/page.tsx` serves `/reconciliation/settlement-periods` (200), whereas `navigation.ts` pointed `settlement-periods` at `/reconciliation/periods` (404). Update the single `settlement-periods` entry in `apps/web/src/components/shell/navigation.ts` to `/reconciliation/settlement-periods` with the same `reconciliation:run_review_audit` grant so sidebar, command palette and breadcrumbs all resolve the live route. No route alias is added because no external compatibility contract exists for `/reconciliation/periods` (`PromoteStatementDialog.tsx` already links to `/reconciliation/settlement-periods`).

## Author boundary and scope

In scope: the `audit_periods` table and migration, `POST /api/v1/audit-periods`, `GET /api/v1/audit-periods` (filter `carrier_account_id`, page/page_size), OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Slice A2 in scope: the waybill count column and migration, the optional count on batch registration, period totals and the grant scope on the batch list, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope (A1): settlement batches, control totals and waybill membership (A2, A3); (A2): member waybills and the count-versus-members check (A3), grant scope on the batch write routes (FEAT-BAT-02 follow-up), batch carrier/bank statuses (FEAT-BAT-02), period close/reopen (FEAT-BAT-03), bank allocation (FEAT-BNK-*), audit runs (FEAT-AUD-08), settlement policy (FEAT-SET-01), COD ledger (FEAT-COD-01) and any screen.

## Business rules and edge cases

- The tenant comes only from the session; a body carrying `merchant_id` or any unknown key is 400 and nothing is written.
- A carrier account of another shop, or one of this shop outside the actor's grants, is the same 404 as an unknown one.
- Adjacent periods (one ends 2026-11-15, the next starts 2026-11-16) are allowed; sharing any day is 409.
- Validation errors name the field and never echo submitted values.
- Listing is bounded (default 50, max 200, page ≤ 100000) and ordered by `period_start` descending, then id.

## API, event and data impact

New table `audit_periods` (additive migration; FK to `merchants` with cascade and a composite FK `(merchant_id, carrier_account_id)` → `carrier_accounts(merchant_id, id)`, so a period can never point at another shop's account; index `(merchant_id, carrier_account_id, period_start)`). `createAuditPeriod` gains its responses, `listAuditPeriods` is new, `AuditPeriodInput` becomes closed (`additionalProperties: false`), and `SettlementPeriod*` schemas are added and exported from `@shipde/contracts`. No outbox event or job.

## WHERE (key files)

- `apps/api/src/settlement-periods/settlement-periods.service.ts:31` — `grantedAccounts`: the actor's carrier-account/warehouse grants as a row filter (D6).
- `apps/api/src/settlement-periods/settlement-periods.service.ts:79` — create: plain grant re-read, granted-account check, account lock only, overlap check and masked audit; read-only list in a RepeatableRead snapshot filtered to granted accounts.
- `apps/api/src/settlement-periods/period-input.ts:39` — strict body and query validation.
- `apps/api/src/settlement-periods/period-body-parser.ts:123` — route-scoped body reader that records problems; `recordedPeriodBodyProblem` (:99) is raised by the controller after the guards.
- `apps/api/src/settlement-periods/period-error.filter.ts:62` — catch-all canonical envelope.
- `prisma/migrations/20261203130000_feat_bat_01_settlement_periods/migration.sql:1` — table, FKs and CHECK.
- `apps/api/src/settlement-batches/batch-totals.ts` — A2 `periodTotals`/`readPeriodTotals` (D12).
- `apps/api/src/settlement-batches/settlement-batches.service.ts` — A2 `list`: grant-scoped period lookup (D13), page and totals in one snapshot.
- `prisma/migrations/20261205130000_feat_bat_01_batch_waybill_count/migration.sql:1` — A2 count column and CHECK (D11).
- `apps/api/src/settlement-batches/batch-waybills.service.ts` — A3 read: grant-filtered period, batch bound to period and shop, whole-batch aggregate and the page in one RepeatableRead snapshot (D17, D18).
- `apps/api/src/settlement-batches/batch-waybills.ts` — A3 per-line net, the amount and count flags and the exact-range checks (D16, D17, D20).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BAT-01-01 | A1. An accountant opens a period for a shop carrier account, then the adjacent next period. | 201 with OPEN, the dates and account, `private, no-store` and no ETag; one audit row with the UUID correlation and no free text. | integration, HTTP + PostgreSQL |
| AC-BAT-01-02 | A1. A body has an unknown key, a bad id, an impossible or reversed date, a period over 366 days, a duplicate key or invalid UTF-8. | 400 VALIDATION_ERROR naming the field without echoing values; nothing written in any shop. | unit table + integration |
| AC-BAT-01-03 | A1. A period sharing any day with an existing period of the same account; the same dates for another account. | 409 PERIOD_OVERLAP and no row; the other account's period is 201. | integration, HTTP + PostgreSQL |
| AC-BAT-01-04 | A1. No session, a role without the grant, another shop's account or another shop's owner; any of these with a malformed or oversized body; an accountant scoped to one carrier account. | 401/403 canonical errors, never a 400/413 first; a foreign or ungranted account is the same 404 as an unknown one; the other shop lists nothing, even filtered by this shop's account; the scoped accountant lists only its account's periods. | unit + integration, HTTP + PostgreSQL |
| AC-BAT-01-05 | A1. Filtered and paged list; invalid page size or account filter. | Latest period first, filter and paging honoured, meta echoes page and page_size; invalid values 400. | unit + integration |
| AC-BAT-01-06 | A1. A handler fails with a non-HTTP error; a 401 SESSION_INVALID without next_action. | 503 SERVICE_UNAVAILABLE with meta.correlation_id and no driver detail, one structured log without the raw correlation; the 401 says LOGIN. | unit, exception filter |
| AC-BAT-01-07 | A2. Register a batch with a waybill count, one without, and bodies with a negative, fractional, string or over-1,000,000 count. | 201 with the count, or `null` when absent; invalid counts are 400 naming `carrier_reported_waybill_count` without echoing it, nothing written. | unit table + integration |
| AC-BAT-01-08 | A2. List a period with several batches on two pages, one without a count and one with a bank total; list an empty period. | Every page carries the same totals over all batches of the period (count, both sums, stated waybill sum, batches without count, batches without bank data); the empty period has zero totals. | unit + integration |
| AC-BAT-01-09 | A2. A period total outside the exact JSON integer range. | Non-retryable 500 INTERNAL_ERROR, never a rounded total. | unit |
| AC-BAT-01-10 | A2. An accountant scoped to another carrier account, and another shop's owner, list this period's batches. | The same 404 as an unknown period; no row or total leaks; the owner and an all-accounts accountant see the totals. | unit + integration, HTTP + PostgreSQL |
| AC-BAT-01-11 | A3. Finance opens a promoted batch's member waybills, paged. | 200 with the lines ordered by statement row, each with waybill, COD, fee and net (negative when the fee exceeds the COD); paging honoured and echoed in meta; invalid page or page size 400. | unit + integration, HTTP + PostgreSQL |
| AC-BAT-01-12 | A3. The batch's line nets equal its control amount; differ from it; the batch has no line. | Totals over every line on every page; `MATCHED` with difference 0, `MISMATCH` with the signed difference, `NO_LINES` with zero sums. | unit + integration |
| AC-BAT-01-13 | A3. Another shop's period or batch, a batch of another period, a malformed id, or a period whose account is outside the scoped accountant's grants; a role without the grant; no session. | The same 404 NOT_FOUND with no line read; 403 without "Run/review audit"; 401 without a session. | unit + integration |
| AC-BAT-01-14 | A3. A stored amount or sum outside the exact JSON integer range. | Non-retryable 500 INTERNAL_ERROR, no partial page. | unit |
| AC-BAT-01-15 | A3. A batch whose stated waybill count equals, differs from, or was never given against its line count. | `waybill_count_status` MATCHED, MISMATCH or NOT_STATED, independent of the amount flag. | unit + integration |
| AC-BAT-01-16 | B. Finance opens SCR-BATCH-01, picks a period with batches, then an empty period. | The period list shows dates, account and status; the batch table shows each batch's amount, stated count (or "not stated") and the carrier transfer and bank statuses as two separate badges, with the period totals; the empty period shows the empty state and zero totals. | web unit (render + decode) |
| AC-BAT-01-17 | B. Finance opens a batch whose lines match, one that differs, and one without lines; pages through lines. | Member waybills with COD, fee and net; the amount flag with the signed difference and the count flag (MATCHED, MISMATCH, NO_LINES, NOT_STATED); the requested page is sent and echoed. | web unit |
| AC-BAT-01-18 | B. A read answers 401, 403, 404, 400, 5xx, fails on the network, or returns an off-contract or self-contradicting body. | Signed-out, forbidden, not-found and error states with the lookup code and no server text; nothing of the bad answer is shown. | web unit |
| AC-BAT-01-19 | B. A user with and without `reconciliation:run_review_audit` opens the navigation. | The "Lô đối soát hãng" entry appears only with the permission. | web unit |
| AC-BAT-01-20 | B2. A finance user with `reconciliation:run_review_audit` opens "Đóng / mở kỳ đối soát" from the sidebar (1440px and 390px) or command palette; a user with only `reconciliation:view_audit` checks navigation and search. | The entry points to `/reconciliation/settlement-periods` (never `/reconciliation/periods`), loads HTTP 200 with heading "Đóng và mở lại kỳ đối soát", sets `aria-current="page"`, derives breadcrumbs `['Ship Dễ', 'Đối soát', 'Đóng / mở kỳ đối soát']`, passes axe with 0 violations and no horizontal overflow at 1440/390; hidden from users without `reconciliation:run_review_audit`. | web unit + Playwright + axe |

## UI states

No UI in A1, A2 or A3. Slice B: SCR-BATCH-01 (periods, batches with both status badges and period totals, member waybills with control flags) with loading, empty, error, forbidden, not-found and signed-out states (D24).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Periods (this branch) | Table, open/list API, contract, AC-01…06. |
| A2 — Batch waybill count and period totals (`feat/feat-bat-01-a2`) | The table, reference and amount shipped in FEAT-BAT-02 A1 (D10). A2: carrier-reported waybill count, per-period batch list with period totals, grant-scoped read; AC-07…10. |
| A3 — Batch waybills (`feat/feat-bat-01-b`) | `GET /audit-periods/{id}/settlement-batches/{batchId}/waybills`: member waybills per batch with per-line COD, fee and net over the FEAT-IMP-04 settlement lines; whole-batch line totals, an amount flag (`MATCHED`/`MISMATCH`/`NO_LINES`) and a waybill count flag (`MATCHED`/`MISMATCH`/`NOT_STATED`); D15–D20, AC-11…15. Deferred: a stored or alerted flag, adding or removing member lines by hand. |
| B — Batch screen (`feat/feat-bat-01-b`) | SCR-BATCH-01 at `/reconciliation/settlement-batches`: period list, batches with both statuses as separate badges and the period totals, member waybills with whole-batch totals and both control flags; read-only, with an actions slot per batch row for FEAT-BAT-02 Slice B; D21–D25, AC-16…19. Deferred: the record actions (FEAT-BAT-02 B), carrier account names instead of ids, bank links and the allocation editor (FEAT-BNK-*), period open/close on screen (FEAT-BAT-03), browser interaction specs. |
| B2 — Settlement-periods sidebar navigation (`feat/feat-bat-01-settlement-period-navigation`) | Update the `settlement-periods` navigation target href in `apps/web/src/components/shell/navigation.ts` from obsolete `/reconciliation/periods` (404) to `/reconciliation/settlement-periods` (200) per FEAT-BAT-03 D13, keeping `reconciliation:run_review_audit`; update unit regressions (`navigation-routes.test.ts`, `app-shell.test.tsx`) and AppShell production QA (`app-shell.spec.ts` at 1440/390 with axe); D26, AC-20. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on the unit rows by mutation.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D10–D14 and AC-07…10.
- [x] T06 — A2: implement count, totals and scoped read; unit rows GREEN.
- [ ] T07 — A2: HTTP + PostgreSQL suite green in CI.
- [x] T08 — A3: record D15–D20 and AC-11…15.
- [x] T09 — A3: implement the waybill read; unit rows GREEN.
- [ ] T10 — A3: HTTP + PostgreSQL suite green in CI.
- [x] T11 — B: record D21–D25 and AC-16…19.
- [x] T12 — B: implement the screen; web unit rows GREEN.
- [x] T13 — B2: fix `settlement-periods` sidebar href to `/reconciliation/settlement-periods`; unit regressions and serial Playwright + axe 1440/390 QA GREEN.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the carrier account FK includes the shop.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured; correlation only as a UUID; no free text.
- [x] No money values in A1; A2 keeps VND as integers.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-periods/settlement-periods.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BAT-01-02 | `apps/api/src/settlement-periods/settlement-periods.unit.spec.ts:26` | RED with the unknown-key check removed: `actual: undefined, expected: 'merchant_id'`. RED with the duplicate-key check removed: `{ body }` instead of `'duplicate_key'`. GREEN: pass. |
| AC-BAT-01-06 | `apps/api/src/settlement-periods/settlement-periods.unit.spec.ts:120` | RED with the raw correlation ID logged: `corr-unit-1` found in the log line. GREEN: pass. |
| AC-BAT-01-04 (round 1, P1 body order) | `apps/api/src/settlement-periods/settlement-periods.unit.spec.ts:118` | Written for CI (tsx). Same assertions RED/GREEN in the out-of-repo Bun harness below. |
| Round 1 fixes (P0 scope, P1 body order, P1 role lock) | Bun harness outside the repo (`bun test`, modules mocked) against the module at `0e6c3ab1` and at the fix | RED at `0e6c3ab1`, 4 of 4 fail: the reader answered the malformed body itself (`answered` true); create for an ungranted account returned a period instead of 404; the list `where` had no `carrier_account` scope; create ran `lockAndAuthorizeActor` (roles/role_permissions `FOR UPDATE`). GREEN at the fix: 4 pass, 17 expects. |
| AC-BAT-01-01…05 | `apps/api/src/settlement-periods/settlement-periods.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run in the isolated gate via `apps/api/test-manifest/770-settlement-periods.txt`. |
| AC-BAT-01-07, 09 (A2) | `apps/api/src/settlement-batches/settlement-batches.totals.unit.spec.ts` | `bun test`, GREEN: pass. |
| AC-BAT-01-08 (A2) | `apps/api/src/settlement-batches/settlement-batches.totals.unit.spec.ts` | RED with the missing-count term replaced by 0: the deep-equal fails on `batches_without_waybill_count`. GREEN: pass. |
| AC-BAT-01-10 (A2) | `apps/api/src/settlement-batches/settlement-batches.totals.unit.spec.ts` | RED with the `carrier_account: { is: scope }` filter removed from the period lookup: the scoped accountant got the list instead of 404. GREEN: pass. |
| AC-BAT-01-07, 08, 10 (A2) | `apps/api/src/settlement-batches/settlement-batches-totals.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run in CI via `apps/api/test-manifest/1440-settlement-batch-totals.txt`. |
| AC-BAT-01-11…15 (A3) | `apps/api/src/settlement-batches/batch-waybills.unit.spec.ts` (`bun test`) | 5 pass. RED by mutation: the grant filter dropped from the period read fails AC-11…15; `NO_LINES` folded into `MATCHED` fails AC-12; the batch not bound to its period fails AC-11…15; a per-line net checked unsigned fails AC-11 and AC-12; a stated count always `MATCHED` fails AC-15; a missing count compared as a number fails AC-12 and AC-15. |
| AC-BAT-01-16…18 (B) | `apps/web/src/tests/settlement-batches-api.test.ts` (`bun test`, from `apps/web`) | 4 pass. RED by mutation: the bank status no longer checked against its own columns fails AC-16; the page echo check dropped fails AC-17. |
| AC-BAT-01-16…19 (B) | `apps/web/src/tests/settlement-batches-screen.test.tsx` (`bun test`) | 4 pass. RED by mutation: the bank badge given the carrier transfer text fails AC-16. |
| AC-BAT-01-20 (B2) | `apps/web/src/tests/navigation-routes.test.ts`, `apps/web/src/tests/app-shell.test.tsx`, `apps/web/e2e/app-shell.spec.ts` | RED before fix: `navigation-routes.test.ts` failed 2/3 (`reconItems.includes('/reconciliation/settlement-periods')` false; `deriveBreadcrumbs('/reconciliation/settlement-periods', ...)` fell back to `['Ship Dễ', 'Trang hiện tại']`) and `app-shell.test.tsx` threw `reconciliation:run_review_audit grants settlement-periods navigation`. GREEN after single href edit in `navigation.ts`: `navigation-routes.test.ts` 3/3 pass, `app-shell.test.tsx` pass, production `next start` served `/reconciliation/settlement-periods` 200 and `/reconciliation/periods` 404, serial Playwright + axe `app-shell.spec.ts --workers=1` 11/11 pass (0 axe violations on sidebar/sheet/main, no overflow at 1440px and 390px, screenshots visually inspected). |
| AC-BAT-01-11…13, 15 (A3) | `apps/api/src/settlement-batches/batch-waybills.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run in CI via `apps/api/test-manifest/1445-settlement-batch-waybills.txt`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BAT-01 --file docs/product-spec/work-items/FEAT-BAT-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-periods/settlement-periods.unit.spec.ts src/settlement-periods/settlement-periods.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `0e6c3ab1` | CHANGES_REQUIRED | P0: create and list ignored the actor's carrier-account and warehouse grants (D6 said tenant-wide, against the binding RBAC matrix). Fixed: D6 rewritten; `grantedAccounts` applies FEAT-CAR-02 `accountScope`; the list is filtered to granted accounts and a create for an ungranted account is the canonical 404. P1: the body reader answered malformed bodies before the guards (401/403 lost to 400). Fixed: the reader only records the problem (custody pattern) and the controller raises it after the session and shop checks (D7). P1: create locked the shared role rows before the account, so creates for different accounts serialized. Fixed: plain grant re-read, only the account row is locked (D5). Unit and Supertest rows added; Bun harness RED/GREEN. |
| 2 | `55e0c727` | CHANGES_REQUIRED (Codex mq2) | P1: a POST with `Content-Length: 0` kept its length header, so the global JSON parser judged the charset (415) before the session guard (401). Fix: the reader drops the length header of a declared empty body, so the parser skips it (D7). Bun harness RED 4/5 → GREEN 5/5; unit case added. |
| 3 | pending | pending | — |

### Slice B mobile batch rows

For AC-BAT-01-16 and AC-BAT-01-17, the batch table groups the amount, declared count and both independent statuses beside the batch reference on narrow screens. Two columns of period totals bring the first batch and its existing actions closer to the top. The keyboard order, desktop columns, detail request and injected FEAT-BAT-02 recorder actions retain their behavior.

## Residual limitations

Slice B: read-only (record actions are FEAT-BAT-02 Slice B); the period picker shows the newest 200 periods and the carrier account by id prefix, not by name; the request-ordering hook (D25) has no browser interaction spec yet.

A3: both control flags are derived at read time, not stored or alerted on; member lines come only from statement promotion (no manual add or remove); the A3 HTTP + PostgreSQL suite was not executed locally.

Periods cannot be closed, edited or deleted yet (FEAT-BAT-03), and nothing attaches to them until A2. Non-overlap is enforced by the account row lock, not a database exclusion constraint (D5). The HTTP + PostgreSQL suite and the migration were not executed locally. A carrier account with periods cannot be hard-deleted (FK NO ACTION); carrier accounts are disabled, not deleted, on main.

### Follow-up — SCR-BATCH-01 visual alignment
- Move the batch and member-waybill views to the shared header, period filter, cards and responsive tables; leave the batch commands and reads unchanged.
- Present the two batch statuses independently, keep lookup references collapsed, and verify keyboard, 390 px layout, and no exposure of carrier account IDs.

## Open a period from the web console (2026-12-11)

Holders of `reconciliation:run_review_audit` can open a period using the scoped account options list.
Defaults use the Vietnam business month; this form caps the inclusive range at 365 dates.
Only a matching 201 refreshes the list as a confirmed create. The promotion dialog links to this
screen when there is no open period. The browser holds an Idempotency-Key for identical uncertain
retries, but create does not store replay receipts: the account lock and overlap check prevent
duplicate periods. A 409 remains an overlap, not proof that the previous request committed.
