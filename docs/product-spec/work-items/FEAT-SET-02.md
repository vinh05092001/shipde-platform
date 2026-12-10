# FEAT-SET-02 — Minimum remittance threshold and carry-forward per carrier account

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SET-02` |
| Feature ID | `FEAT-SET-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 87, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and carrier accounts with their grant filter (`FEAT-CAR-02`). Does not import FEAT-SET-01 (open, separate table and module). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A threshold tested per waybill instead of per account flags held COD as missing (false alerts) or hides a real missing transfer; a leaked threshold exposes negotiated contract terms of another shop. |
| Allowed paths | Slice B: `apps/web/src/features/settlement-thresholds/**`, `apps/web/src/app/reconciliation/settlement-thresholds/**`, `apps/web/src/tests/settlement-thresholds.test.ts`, `apps/web/e2e/settlement-thresholds.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/settlement-thresholds/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/880-settlement-thresholds.txt`, `apps/api/test-manifest/881-settlement-threshold-approval.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204203000_feat_set_02_settlement_thresholds/`, `prisma/migrations/20261205130000_feat_set_02_threshold_approval/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-set-02-b-thresholds-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `df4f481e1`. A2: `.worktrees/set02a2`. |
| Pull Request | A1 #800 (merged), A2 #907 (merged). Slice B pending, proposed title `[FEAT-SET-02] Slice B: settlement remittance threshold policy UI (/reconciliation/settlement-thresholds)`. |

## Business outcome

A shop's finance team records, for each connected carrier account, the minimum amount below which the carrier holds COD instead of transferring it. Ship Dễ then tests that threshold once per account and batch, on the batch total plus the amount carried from the previous batch, so a small batch that is legitimately held is not reported as missing COD, and the held amount is carried into the next batch instead of being lost. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RATE-01 Rate and policy](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SET-02: threshold/carry-forward, account-level, not per-waybill. |
| [Business rules, missing statement classification](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-MIS-01: the minimum remittance threshold is evaluated at account/batch aggregate plus opening carry-forward, never each waybill independently. An account-level threshold/carry rule that proves exclusion classifies as VALID_EXCLUSION. |
| [Glossary](../docs/00-control/GLOSSARY.md) | Settlement policy = eligibility, batch, threshold and COD transfer rules; carry-forward = balance continuing into a later period. |
| [Vertical slice plan, slice 8](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Six missing states and account-level threshold/carry. |
| [Acceptance and E2E](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Source-only delivered order: account threshold checked before overdue suspicion; no early false alert. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Author rate/policy; approval by a different reviewer (DEC-013) is a later slice. |

## Preconditions and dependencies

No threshold or carry-forward storage or logic exists on main. FEAT-SET-01 (open PR) explicitly leaves threshold and opening carry to this item (its D4). This item follows the same reviewed patterns (grant filter, snapshot authorization, route-scoped reader, catch-all filter) in its own module and table and imports none of its unmerged code.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is draft authoring plus the pure rule.** A1 creates and lists DRAFT threshold versions and ships the account-level evaluation as a pure function. Approval, effective-version selection, persisted carry balances and the VALID_EXCLUSION classification are later slices. A draft is never used by a classifier.
2. **D2 — Per carrier account, version under an account lock.** Versions are numbered per shop and carrier account from 1. The account is first read inside the session `merchant_id` and the caller's grants with a plain read, then locked `FOR NO KEY UPDATE` to serialise numbering. The create runs in RepeatableRead; a version collision is retried once in a fresh snapshot, then 409 CONFLICT (retryable). A composite foreign key `(merchant_id, carrier_account_id)` keeps the row inside the account's tenant at database level.
3. **D3 — Threshold shape.** `minimum_remittance_vnd` is whole VND, 0 to 1 000 000 000 000 (exact as a JavaScript number), stored as BIGINT with a CHECK on the same range; reading a stored value outside it fails closed with a non-retryable 500 instead of rounding. The JSON body must write it as a plain integer literal: the reader turns any literal with a fraction or exponent into an invalid value, so `500000.0` or `5e5` is 400 and never silently rounded. `source_reference` (contract clause) is required, at most 512 code points, no control characters (U+0000–U+001F, U+007F–U+009F), trimmed after those checks; the OpenAPI pattern excludes the same characters everywhere, including the one non-whitespace character it requires. `effective_from` is a real calendar date. 0 means no threshold.
4. **D4 — Account-level rule (BR-MIS-01).** `evaluateAccountRemittance` sums the expected COD of every waybill of one account in one batch, adds the opening carry, and compares that due amount with the threshold once: at or above it the whole due amount is remitted and the carry closes at 0; below it nothing is remitted and the whole due amount becomes the closing carry. No waybill is compared with the threshold on its own. Non-integer, negative, missing (an empty list slot) or inexact amounts and a total beyond the exact integer range throw instead of rounding or skipping.
5. **D5 — Permissions and carrier-account scope.** Listing uses `reconciliation:view_contract_rates`; creating uses `reconciliation:author_rate_policy`, the same grants as the other rate and settlement policies; no new permission. A session without a shop is 403 before any input is judged: the body reader only records a body problem and the controller throws it after the guards and the shop check. Visibility and writes are limited to carrier accounts inside the caller's grants through the merged FEAT-CAR-02 `accountScope`. The create locks actor, role and role permissions with `lockAndAuthorizeActor`; the list uses ordinary reads in one RepeatableRead snapshot (no row locks on shared role rows). Both re-check the session inside the transaction with SessionService's exported `isSessionExpired` (ACTIVE, not revoked, absolute lifetime and inactivity limit); a session that ended after the guard is 401 SESSION_INVALID with `next_action: LOGIN`. A serialization failure or deadlock is a retryable 503, whether Prisma reports it as P2034 or, from the raw account lock, as P2010 with SQLSTATE 40001/40P01 in `meta.code`.
6. **D6 — Foreign account.** An unknown, foreign or out-of-grant carrier account on create gives the same 400 `VALIDATION_ERROR` on `carrier_account_id` (code `NOT_FOUND`), so ids of other shops cannot be probed. The list filter on such an id returns an empty page. There is no read-by-id route in A1, so no path id needs decoding.
7. **D7 — Masked audit.** Each create writes one `AuditLog` row in the same transaction with account, version, status, amount and effective date through `redactSensitiveData`. The free-text source is excluded; the correlation id is kept only when it is a UUID (a client-chosen id could carry personal data).
8. **D8 — Errors and body.** A catch-all filter passes a canonical error through only when it has string `code` and `message`, boolean `retryable`, an absent or string `next_action` and well-formed `fields` (rebuilt from `field`, `code`, `message`); other HTTP errors are rebuilt by status (5xx becomes 503) and anything else is 500 INTERNAL_ERROR with one structured `console.error` line holding only the class name. A route-scoped reader registered in `applyBodyParsers` records malformed JSON, invalid UTF-8 or a repeated key (400), a body over 8 KiB (413), another media type, charset or encoding (415) and a body on the list route (400); it never answers by itself, so 401 and 403 always come first (D5). A repeated contract field is named in `fields[0].field` with code `DUPLICATE_KEY`; any other repeated key is `body`. Content-Length is read as a decimal. Every response, success or error, is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists.
9. **D9 — No Idempotency-Key.** Creating a draft has no external effect; a retried POST creates another visible draft version.
10. **D10 — A2 approval (DEC-013).** `POST /api/v1/policies/settlement-thresholds/{id}/approve` moves a DRAFT straight to APPROVED; there is no submit step, and reject or withdraw stays deferred (a draft that is never approved is simply never used). It needs `reconciliation:approve_rate_policy`, the approve grant of the other rate and settlement policies. The approver must differ from the author (`created_by`): the author is 403 `SELF_REVIEW_FORBIDDEN` even when holding the approve grant. Only a DRAFT can be approved; anything else is 409 `INVALID_STATE_TRANSITION`. An APPROVED version is immutable and records `approved_by` and `approved_at`. A database CHECK ties the status to those two columns.
11. **D11 — One effective version per account and date.** A threshold has a start date and no end date. On date `d` the effective version of an account is the APPROVED version with the greatest `effective_from` on or before `d`; a later approved version supersedes it from its own start date. Two APPROVED versions of one account cannot share a start date: approving one is 409 `EFFECTIVE_DATE_TAKEN`, checked on the locked rows and backed by a partial unique index on `(merchant_id, carrier_account_id, effective_from) WHERE status = 'APPROVED'` (a P2002 from it is the same 409). So exactly zero or one version is effective per account and date. A start date in the past is allowed (contracts are often recorded late); A3 freezes which version a batch used, so a late approval does not silently rewrite a classified batch. A draft is never effective.
12. **D12 — Approval concurrency.** The approval runs in READ COMMITTED: actor, role and permissions locked by `authorizeThresholdWriter`, the version read inside the caller's tenant and grants (404 otherwise, before any lock), the carrier account locked `FOR NO KEY UPDATE` (the same lock as the create, D2), the grant re-read after the lock, the version locked `FOR UPDATE`, then the state, self-review and start-date checks and a status-guarded update. Every statement after the lock sees approvals committed while it waited. A deadlock or serialization failure is retried up to three attempts, then 503 retryable.
13. **D13 — Approve and effective routes.** The approve route takes no body: any body is recorded by the route-scoped reader and thrown as 400 after the guards (D5). An unknown, foreign, out-of-grant or non-UUID id is the same 404 `NOT_FOUND`. Express decodes the path id before Nest runs, so a path guard registered in `applyBodyParsers` replaces an undecodable id segment (`%FF`) with a fixed unknown value; the request still meets the guards first (401/403) and then gets the same 404. `GET /api/v1/policies/settlement-thresholds/effective?carrier_account_id=&on=` (both required; `on` a calendar date; view grant) returns the effective version or `data: null`; an account outside the caller's tenant or grants gives `null`, like an account with no approved threshold, so ids cannot be probed.
14. **D14 — Approval audit.** Each approval writes one `AuditLog` row `settlement_threshold.approved` in the same transaction with version id, account, version, from and to status, start date and the correlation id only when it is a UUID; the source text stays out (D7).

## Author boundary and scope

In scope (A1): the table and migration, `POST /api/v1/policies/settlement-thresholds`, `GET /api/v1/policies/settlement-thresholds` (filter `carrier_account_id`, page/page_size), the pure `evaluateAccountRemittance` rule, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

In scope (A2): the approval columns, state CHECK and partial unique index migration, `POST /api/v1/policies/settlement-thresholds/{id}/approve`, `GET /api/v1/policies/settlement-thresholds/effective`, the effective-version selector the A3 classifier will call, the path guard, OpenAPI and generated types, unit and HTTP + PostgreSQL tests (AC-SET-02-08…12).

Out of scope: editing or deleting a draft, rejecting or withdrawing a draft, persisted per-batch carry balances, the VALID_EXCLUSION classification in the missing-statement check, the SCR-RATE-01 threshold tab and any carrier call.

## Business rules and edge cases

- The tenant comes only from the session. A body with `merchant_id` or any other unknown key, including an empty key, is 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- A threshold of 0 remits every batch; an empty batch with no carry and a positive threshold carries 0.
- A batch whose waybills are each below the threshold but whose total reaches it is remitted in full.
- Listing is bounded (page 1–100000, page_size default 50, max 200, declared inline and echoed in `meta`) and ordered by carrier account, newest version first.

## API, event and data impact

New table `settlement_threshold_versions` (additive migration; unique `(merchant_id, carrier_account_id, version)`; composite FK to `carrier_accounts(merchant_id, id)` with cascade; CHECK: status in the explicit list `('DRAFT')`, version ≥ 1, amount 0–1 000 000 000 000, non-blank source). New operations `createSettlementThreshold` and `listSettlementThresholds` and schemas `SettlementThreshold*`; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/settlement-thresholds/account-remittance.ts:40` — account-level threshold and carry-forward rule (D4).
- `apps/api/src/settlement-thresholds/settlement-thresholds.service.ts:103` — snapshot authorization, versioned create under the account lock with masked audit, grant-scoped list.
- `apps/api/src/settlement-thresholds/settlement-threshold-scope.ts:79` — locking writer and non-locking reader, in-transaction session check (D5).
- `apps/api/src/settlement-thresholds/settlement-threshold-input.ts:42` — strict body and query validation (D3).
- `apps/api/src/settlement-thresholds/settlement-threshold-body-parser.ts:106` — strict JSON (repeated keys, integer literals) and the deferring route-scoped reader (D5, D8).
- `apps/api/src/settlement-thresholds/settlement-thresholds.filter.ts:87` — catch-all canonical envelope.
- `prisma/migrations/20261204203000_feat_set_02_settlement_thresholds/migration.sql:1` — table, unique index, composite FK and CHECK.
- A2: `apps/api/src/settlement-thresholds/settlement-threshold-approval.service.ts:89` — approval under the account lock in READ COMMITTED with masked audit (D10, D12, D14); `:161` effective-version selector for A3 (D11).
- A2: `apps/api/src/settlement-thresholds/settlement-threshold-path-guard.ts:28` — undecodable approve id to the canonical 404 (D13).
- A2: `prisma/migrations/20261205130000_feat_set_02_threshold_approval/migration.sql:1` — approval columns, status CHECK and the partial unique index per account and start date (D10, D11).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SET-02-01 | A1. An author records two thresholds for the same carrier account. | 201 DRAFT versions 1 then 2 with the exact VND amount; one masked audit row per create without source text. | integration, HTTP + PostgreSQL |
| AC-SET-02-02 | A1. A body has an unknown key, a negative, fractional, exponent or oversized amount, a repeated key, a blank source, an impossible date or another shop's account. | 400 VALIDATION_ERROR naming the field without echoing values; foreign and unknown accounts look the same; nothing is written. | unit table + integration |
| AC-SET-02-03 | A1. Requests without a session, a create without the author grant and a list without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data; a reader with the view grant gets 200. | integration, HTTP |
| AC-SET-02-04 | A1. Another shop's owner lists, creates on its own account and writes to this shop's account. | Its list holds no rows of this shop; its versions start at 1 and stay invisible here; this shop's account is 400. | integration, HTTP + PostgreSQL |
| AC-SET-02-05 | A1. Filtered and paged list, a reader granted one account, invalid paging, filter or a body on the list. | Rows filtered by account and grants, newest version first; paging honoured; invalid input is 400. | integration, HTTP + PostgreSQL |
| AC-SET-02-06 | A1. Batches whose waybills are each below the threshold, a batch below it with opening carry, and carry that lifts a small batch over it. | Threshold tested once on batch total plus carry: remit all and close carry at 0, or carry everything forward; bad amounts throw. | unit |
| AC-SET-02-07 | A1. A handler fails with a non-HTTP error, or a stored amount is outside its range. | Canonical 500 with meta.correlation_id and no detail; a corrupt amount is non-retryable, never rounded. | unit, exception filter |
| AC-SET-02-08 | A2. A different user with the approve grant approves a DRAFT, then approves it again. | 200 APPROVED with approved_by and approved_at; one masked audit row without source text; the second call is 409 INVALID_STATE_TRANSITION. | unit + integration, HTTP + PostgreSQL |
| AC-SET-02-09 | A2. The author approves its own draft while holding the approve grant; a user without the approve grant approves. | 403 SELF_REVIEW_FORBIDDEN, then 403 FORBIDDEN; the version stays DRAFT and no audit row is written. | unit + integration, HTTP |
| AC-SET-02-10 | A2. A second version of the same account with the start date of an approved one is approved; one with a later date is approved. | 409 EFFECTIVE_DATE_TAKEN and the version stays DRAFT; the later one is 200. | unit + integration, HTTP + PostgreSQL |
| AC-SET-02-11 | A2. The effective threshold is read before the first approved start date, on and after each start date, with only drafts, for another shop's account and with an invalid query. | null, then the approved version with the greatest start date on or before the date; drafts never; foreign account null; invalid query 400. | unit + integration, HTTP + PostgreSQL |
| AC-SET-02-12 | A2. Approve with an unknown, foreign, non-UUID or undecodable id, without a session, and with a body. | 401 without a session; then the same 404 NOT_FOUND for every bad id; a body is 400; nothing is written. | unit + integration, HTTP |
| AC-SET-02-13 | B. Finance lists threshold versions, authors a DRAFT, approves a DRAFT via body-free POST, queries effective threshold by account and date, and handles `403 SELF_REVIEW_FORBIDDEN` and `401` safely. | Renders BR-MIS-01 account-level notice, integer VND amounts, DRAFT-to-APPROVED transition, effective version lookup, 0 AxeBuilder violations, safe DEC-013 self-review warning without raw server text, and clean 401 session end. | `apps/web/src/tests/settlement-thresholds.test.ts` + `apps/web/e2e/settlement-thresholds.interactions.spec.ts` |

## UI states

Slice B adds `/reconciliation/settlement-thresholds` (SCR-RATE-01) inside `SessionScreen` with loading, version list + carrier-account filter, DRAFT creation form with integer VND and calendar-date validation, body-free approval action with `SELF_REVIEW_FORBIDDEN` / `EFFECTIVE_DATE_TAKEN` feedback, effective-on-date lookup, forbidden (`403`), error (`400`/`404`/`503`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft thresholds and rule (merged #800) | Table, create/list API, contract, pure account-level rule, AC-01…07. |
| A2 — Approval and effective version (merged #907) | Approve by a different user (DEC-013), one effective version per account and date, AC-08…12. |
| A3 — Carry balances and exclusion | Persist closing carry per account and batch; the missing-statement check classifies held COD as VALID_EXCLUSION using the effective threshold. |
| B — Screen (this branch) | SCR-RATE-01 threshold management UI at `/reconciliation/settlement-thresholds`; AC-SET-02-13. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D10–D14 and the A2 matrix (AC-SET-02-08…12).
- [x] T06 — Implement approval, effective selection, migration and contract; A2 unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite (manifest 881) in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` and the caller's carrier-account grants; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on both routes; cross-tenant negative tests per endpoint.
- [x] Audit metadata is structured and masked; free text and non-UUID correlation ids are excluded.
- [x] Money is integer VND end to end; BIGINT reads are range-checked and fail closed.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-thresholds/settlement-thresholds.unit.spec.ts src/settlement-thresholds/settlement-threshold-request.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SET-02-06 | `apps/api/src/settlement-thresholds/settlement-thresholds.unit.spec.ts:100` | RED with the rule changed to compare each waybill with the threshold: `outcome: 'CARRY_FORWARD'` where `'REMIT'` was expected. GREEN: pass. |
| AC-SET-02-02 | `apps/api/src/settlement-thresholds/settlement-thresholds.unit.spec.ts:83` | RED with the repeated-key check removed: `Missing expected exception`; RED with the integer-literal reviver disabled: `500000.0` parsed as 500000. GREEN: pass. |
| AC-SET-02-02 (round 1) | `apps/api/src/settlement-thresholds/settlement-threshold-request.unit.spec.ts:65` | RED at `65c67c4d`: the reader answered a shopless session's malformed body itself (`the reader leaves the answer to the guards`, actual `true`). RED with the field naming disabled: `{ status: 400, field: 'body' }` where `minimum_remittance_vnd` was expected. GREEN: pass. |
| AC-SET-02-02 (round 1) | `apps/api/src/settlement-thresholds/settlement-threshold-request.unit.spec.ts:119` | RED at `65c67c4d`: the contract pattern accepted `"A\u0001B"` that the runtime rejects. GREEN: pass. |
| AC-SET-02-06 (round 1) | `apps/api/src/settlement-thresholds/settlement-thresholds.unit.spec.ts:100` | RED at `65c67c4d`: `new Array(1)` with carry 500 and threshold 500 gave `REMIT` (`Missing expected exception (RangeError)`). GREEN: pass. |
| AC-SET-02-07 (round 1) | `apps/api/src/settlement-thresholds/settlement-threshold-request.unit.spec.ts:99` | RED at `65c67c4d`: a P2010 with `meta.code` `40001` escaped as the raw Prisma error (500). GREEN: retryable 503. |
| AC-SET-02-01…05 | `apps/api/src/settlement-thresholds/settlement-thresholds.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/880-settlement-thresholds.txt` for the isolated gate. |
| AC-SET-02-09 (A2) | `apps/api/src/settlement-thresholds/settlement-threshold-approval.unit.spec.ts:171` | RED with the author check disabled in `assertApprovable`: the self-approval resolved instead of 403 SELF_REVIEW_FORBIDDEN. GREEN: pass. |
| AC-SET-02-10 (A2) | `apps/api/src/settlement-thresholds/settlement-threshold-approval.unit.spec.ts:181` | RED with the start-date check removed: the second approval for the same date was written. GREEN: pass. |
| AC-SET-02-12 (A2) | `apps/api/src/settlement-thresholds/settlement-threshold-approve-request.unit.spec.ts:63` | RED with the path guard returning the URL unchanged: `%FF` stayed in the path. GREEN: pass. |
| AC-SET-02-08, -11 (A2) | `settlement-threshold-approval.unit.spec.ts:135`, `:199`; `settlement-threshold-approve-request.unit.spec.ts:82`, `:104` | GREEN (bun test): lock order, READ COMMITTED, masked audit, selector query shape, body and order rules. |
| AC-SET-02-08…12 (A2) | `apps/api/src/settlement-thresholds/settlement-threshold-approval.supertest.spec.ts` | PR #907 remerge on `8fc5e12f`. Prisma deployed all 129 migrations to an isolated native PostgreSQL 16.9 database. From `apps/api`, `bun test ./src/settlement-thresholds/settlement-threshold-approval.supertest.spec.ts` passed all 5 HTTP tests. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SET-02 --file docs/product-spec/work-items/FEAT-SET-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-thresholds/settlement-thresholds.unit.spec.ts src/settlement-thresholds/settlement-threshold-request.unit.spec.ts src/settlement-thresholds/settlement-thresholds.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (Codex, `65c67c4d`): CHANGES_REQUIRED, five P1 findings, all fixed: (1) a P2010 raw-query error carrying SQLSTATE 40001 from the account lock reached the 500 filter; `isTransactionConflict` now maps P2034 and P2010 with 40001/40P01 to the retryable 503 (D5). (2) The body reader answered a malformed body with 400 before the guards, so a shopless session saw 400 instead of 403; the reader now only records the problem and the controller throws it after the shop check, for every body problem (400/413/415) on both routes (D5, D8). (3) `reduce` skipped an empty slot in `waybill_cod_vnd` and remitted; an index loop now throws on it (D4). (4) A repeated key reported `fields[0].field` = `body`; a repeated top-level contract field is now named with code `DUPLICATE_KEY` (D8). (5) The OpenAPI `source_reference` pattern's middle `\S` accepted a control character; it is now `[^\s\x00-\x1F\x7F-\x9F]`, and a unit row checks contract and runtime agree (D3).
- Round 2: pending.

## Residual limitations

A3 uses an approved threshold at cutoff finalization. Rejecting or withdrawing a threshold draft remains a later slice. The A1 HTTP suite remains outside the A2 remerge verification. Threshold values are shop-entered and sourced; Ship Dễ does not verify them against the carrier. The rule assumes the carrier holds the whole batch below the threshold; partial remittance rules, if a carrier has them, need their own version shape.

## A3 feasibility at 2026-12-06

The operator confirmed the authoritative cutoff membership and opening balance rules on 2026-12-06. The table records the data sources and implementation gaps at the design checkpoint.

| Input or consumer | Evidence at this checkout |
|---|---|
| Cutoff B | FEAT-SET-01 D13 resolves approved settlement terms on each shipment's local delivery day. `predictEffectiveMilestones` predicts B, the first scheduled close strictly after eligibility. Several shipments can share B. FEAT-BAT-01 D15 defines a reported batch's members as promoted statement lines. A manual batch can have no lines, and a revised import replaces the lines. `SettlementBatch` has an external reference unique within shop/account and no scheduled cutoff key. A source-only delivery can have B before any carrier batch exists. |
| Expected COD | For a delivered shipment, the COD ledger reads `Shipment.cod_amount` (BIGINT) in `apps/api/src/cod-ledger/cod-ledger-view.ts`. D4 calls for every member's expected COD. `evaluateAccountRemittance` accepts exact nonnegative safe integers and checks both the batch sum and carry addition. Carrier-reported COD, net transfers and bank receipts measure different amounts. |
| Opening balance | The [data dictionary](../docs/04-data/DATA-DICTIONARY.md#audit-and-settlement) requires a confirmed `SettlementPolicyVersion.opening_carry_vnd`. FEAT-SET-01 D4 delegates the field to FEAT-SET-02. Neither policy model stores it. There is also no finalized cutoff record linking one account's predecessor and closing carry. Carrier transfer status, bank status and a closed audit period supply no such balance. |
| Effective threshold | `SettlementThresholdApprovalService.effectiveIn` accepts a transaction, merchant/account scope and a calendar date. It selects the latest APPROVED start on or before that date. D11 requires freezing the version used even if another version is later approved with a backdated start. |
| Classification | `missing-statement-list.ts` and `missing-statement-sweep.ts` both supply `valid_exclusion: false`. The list excludes matched/linked shipments and limits rows by viewer grants and page. The sweep selects candidates in pages and writes individual shipment histories. Both need the same finalized account/cutoff verdict and evidence that the shipment belonged to it. The pure classifier already applies proven exclusion from B and removes shipments with statement evidence. |

For example, at a 500,000 VND threshold, a visible 200,000 VND shipment with confirmed zero opening carry is held if it is the sole member. A second 300,000 VND member makes the whole batch due, even if a list filter hides it. Keeping the sole member and changing the confirmed opening carry to 300,000 VND also makes the whole batch due. The same visible row therefore supports opposite classifications.

### A3 business decisions confirmed on 2026-12-06

1. **Expected cohort.** Use the internal shipment ledger and successful delivery or COD eligibility events with the effective FEAT-SET-01 settlement policy to derive B. Include every eligible shipment for the merchant, carrier account and B, including shipments already matched to a statement. Evaluate BR-MIS-01 once for the entire account and cutoff using the sum of expected shipment COD plus opening carry.
2. **First cutoff.** An actor with `reconciliation:author_rate_policy` records the initial opening carry for that merchant, carrier account and first B. `PRIOR_CARRIER_CLOSE` requires a carrier closing statement or reconciliation reference and an explicit whole nonnegative VND amount. A request without a source kind follows the same rule. `CARRIER_NEW_ACCOUNT_CONFIRMATION` accepts omitted or explicit 0 VND when the maker references provider-issued account-opening or initial reconciliation evidence that explicitly establishes no prior balance for that provider account and first B. A different actor with `reconciliation:approve_rate_policy` checks the saved evidence and approves it under DEC-013. Until approval, the cutoff remains `DATA_INCOMPLETE`.
3. **Subsequent cutoffs.** Opening carry comes from the locked, immutable closing carry of the immediately preceding cutoff for that merchant and account. Missing predecessor evidence must not cause an implicit reset to 0 VND.

### A3 transaction acceptance

The database acceptance test must isolate two shops and two accounts sharing a cutoff, replay the same frozen membership, threshold version and balance after a backdated approval, and race finalization against a new member on a second connection. Inject a failure after the first write and overflow both the member sum and the addition of opening carry. Verify that each failed transaction leaves no partial verdict, member or balance, and exercise the list and history against the same committed decision.

At the inspected base, running `bun test ./src/settlement-thresholds/settlement-thresholds.unit.spec.ts ./src/settlement-thresholds/settlement-threshold-approval.unit.spec.ts ./src/missing-statements/missing-statement.unit.spec.ts` from `apps/api` passed all 16 existing tests. Calling the pure evaluator with the three examples above produced the stated verdicts. Both a member sum of `MAX_SAFE_INTEGER + 1` and that same total reached by adding opening carry raised `RangeError`.

### A3 implementation scope and policy assumptions

The operator assigned Codex sole writer at L4 on `feat/feat-set-02-a3-carry-classifier`, base `ffeb60aba9dece34210a075d484bed31430b5cd8`. The A3 paths cover settlement threshold and missing statement API code/tests, the corresponding API test manifest, Prisma schema and A3 migration, OpenAPI and its generated types, the existing missing statement consumer for the additional reason code, and this Work Item. The earlier control table describes the Slice B handoff.

- The existing FEAT-MIS-02 scheduled sweep advances cutoff decisions before writing history. It uses the scoped account lock shared with the threshold and settlement policy approvals. Database triggers bring shipment ledger and canonical event writes into this lock. FEAT-TRK-02 polling appends canonical events without updating `Shipment.delivered_at`, so the recorded delivery time takes precedence and the current successful event supplies it when missing.
- The source-backed opening record anchors the chain once per account. The threshold version is effective on B's Asia/Ho_Chi_Minh calendar date. An empty cutoff uses the approved schedule effective on that local calendar date. During a schedule change, a proved delivery-day B can also establish FIRST at draft, approval and finalization. The finalizer locks the earlier proven cutoff first and carries forward from the preceding locked balance. Missing or ambiguous policy coverage that could affect the cohort leaves the account incomplete.
- Cohort status uses canonical events through the shipment's B, ordered by occurrence, receipt and event ID descending. The locked member records its delivery timestamp and the canonical status event ID when present. Rows older than the maximum delivery-to-B interval before FIRST cannot affect the opening balance. An old delivery without historical policy is also irrelevant when its latest canonical event before FIRST proves it had already returned or been cancelled. An undated status change without enough evidence to establish delivery at B leaves the account incomplete.
- At B, the finalizer can establish the source ledger committed when it holds the account lock. There is no producer watermark or approved correction workflow. Late delivery evidence is retained, an uncovered member remains incomplete, and an uncovered earlier member blocks carry from advancing. Existing decisions, membership and balances remain frozen. A later decision can remit forward the held amount. The earlier shipment stays excluded until the established statement-matching flow records receipt.
- The list and scheduled history consume only frozen membership for each shipment they can see. Before B the predicted timing states still apply. From B, an absent locked verdict yields `DATA_INCOMPLETE` / `NO_LOCKED_REMITTANCE`. Missing delivery or policy evidence keeps its existing specific reason.
- The stored source kind preserves explicit-amount behavior for existing rows. The database requires a persisted amount for either kind and enforces a zero amount for a new-account confirmation. Carrier connection stores a local account and validates the provider identity and connectivity. Creation timestamps, sandbox status, external account references and absence of imported statements supply no opening-balance evidence. The checker reviews the maker's source reference.
- The author hands off the ID returned by `POST /api/v1/policies/settlement-thresholds/opening-carry`. After a lost response, an account-scoped maker or checker can recover the current ID through `GET /api/v1/policies/settlement-thresholds/opening-carry?carrier_account_id=…`. To correct an unapproved draft, an authorized author submits the full evidence with the current `supersedes_draft_id`. The replacement gets a fresh ID in the same transaction that retires the old one. The distinct checker reads the saved amount, source kind and `source_reference` with `GET /api/v1/policies/settlement-thresholds/opening-carry/{id}` before approving. The reference is returned by this private, non-cacheable detail endpoint and stays out of discovery, write responses, audit entries, errors and logs. The old ID can no longer be approved and approved opening carry remains immutable.

### A3 local verification

| Acceptance evidence | Local result |
|---|---|
| Full expected cohort with a matched tracking-event delivery and a shipment outside the viewer's scope. Separate accounts and tenants at B. Frozen replay after a backdated threshold approval. Same committed decision in the list and history. | `settlement-cutoffs.integration.spec.ts` passed. Adding a matched-row exclusion to the cohort query turned 500,000 VND into 400,000 VND and failed the test. Restoring the query passed. |
| Approved opening balance and locked predecessor, including an empty cutoff. Missing approved opening evidence, two overflow paths, rollback after the first member write, and visibility during the transaction. | `settlement-cutoffs.integration.spec.ts` passed on native PostgreSQL 16.9. |
| Race against canonical delivery ingestion and handling of a late member. | The PostgreSQL test observed the finalizer blocked by a second connection, then verified the committed event was included. A later event remained persisted and could not change locked membership or silently advance carry. |
| Opening carry authoring and review over HTTP. | `settlement-threshold-approval.supertest.spec.ts` reproduced 201 on an omitted amount for an account with previous COD activity. The repaired API returns 400 on omission for both historical and no-activity fixtures, accepts explicit zero, and lets an approve-only checker read the amount and source before approval. Wrong users, tenants and account grants yielded no extra carry or audit writes. Validation and a forced read failure suppressed the source from error bodies and logs. |

- Causal RED/GREEN in `missing-statement.unit.spec.ts`: a closed cutoff without a decision formerly returned `OVERDUE_MISSING_COD_SUSPECTED`. It now returns `DATA_INCOMPLETE`.
- Bun results included 42 API unit tests, 24 PostgreSQL and HTTP tests, and 8 web consumer tests. API and web typechecks, focused Oxlint, documentation and Work Item validation, direct formatting, changed-file Gitleaks, and `git diff --check` were run locally.
- Native `psql -X -v ON_ERROR_STOP=1` applied all 142 migrations to a fresh isolated database. Prisma client generation passed with the local binaries. `bun node_modules/prisma/build/index.js migrate deploy --schema=prisma/schema.prisma` failed with sandbox `EPERM` spawning the schema engine. `bun run contract:check` failed with sandbox `EPERM` spawning Bun. Running the same OpenAPI generator and Biome separately produced the checked-in TypeScript byte for byte.
- `bun run format:check` and `bun run security:secrets` could not resolve the Git base inside their wrappers. Direct Git resolved the base, and direct Biome and Gitleaks checked the changed files. `node scripts/ai/check-no-hardcode.mjs <changed TypeScript files>` failed with `spawnSync git EPERM` on `git merge-base origin/main HEAD`. `bun run ai:check` stopped at the formatting wrapper. Full CI, browser checks, and independent exact-head L4 review remain open.
- The opening-carry follow-up passed 42 focused API unit tests, 24 HTTP and PostgreSQL tests, and 8 web consumer tests. A fresh database on the dedicated loopback PostgreSQL instance applied all 142 migrations and confirmed that `opening_carry_vnd` has no database default. This run covered both overflow paths, rollback and the second-connection race. OpenAPI 3.1 validation and regeneration passed for 288 paths. JSON Schema fixtures verified the explicit amount and the distinct read/write response shapes. Every path present at the base matched the current contract. API production and spec typechecks, web typecheck, strict Work Item and docs validation, Gitleaks and `git diff --check` passed. `git add` was denied when creating the linked worktree index lock outside the sandbox write root, leaving the changes unstaged for the root desktop to commit with the installed hooks.

### A3 review repair verification

At `e80a4b0b4f1072da15857fdf12f7e938f21b25ef`, the native PostgreSQL tests reproduced four failures. The adjacent schedule and irrelevant historical delivery prevented a cutoff lock. The late-return case counted 200,000 VND of a 500,000 VND cohort. The opening-carry API rejected the corrected evidence. With the repair, all 27 focused PostgreSQL and HTTP tests passed after applying the additive delivery-evidence migration on the dedicated PostgreSQL 16.9 instance. Coverage includes both closes when delivery-day and calendar schedules differ, event ordering at B, restatement of the source event after lock, historical deliveries just inside and outside the 517-day bound, stale draft approval, and immutable approved records.

The focused Bun runs also passed 61 API unit tests and 10 web consumer tests. OpenAPI 3.1 regenerated across 288 paths. Schema and compatibility checks verified that `supersedes_draft_id` is optional and that opening VND remains an explicit integer. The new columns are nullable for existing locked members and the migration leaves their evidence intact.

### A3 follow-up at d434a616

The opening-evidence and draft-discovery regression reproduced on native PostgreSQL before the repair. The two cutoff regressions reproduced independently. The repaired tests cover a 10:00Z FIRST proved by delivery-day terms when the calendar close is 12:00Z, and missing historical policy with a canonical return just before or exactly at FIRST. The HTTP tests cover both source kinds, legacy explicit VND, source validation, the database CHECK, scoped discovery by makers and checkers, replay after replacement, and masked evidence.

The late-evidence P1 remains open. A late 300,000 VND delivery changed a 200,000 VND held cohort into a 500,000 VND remitting cohort, yet the live list still returned `VALID_EXCLUSION` for that cutoff and its locked successor. Changing a locked member's canonical delivery to a return also left stale classifications visible and allowed another cutoff to carry the old balance forward. The account lock serializes commits. Poll results supply canonical scans and receipt times, and the five-minute sweep advances known evidence. These sources provide no cutoff-completeness watermark. A continuation needs durable evidence of the affected cutoff, read and carry suppression through successors, and a defined way to handle later evidence and recovery while preserving locked amounts. A3 remains on hold for that P1.

### A3 cutoff and successor invalidation

When late eligible delivery evidence enters a locked cutoff, or a restatement changes the membership of a locked cutoff, the reader returns `DATA_INCOMPLETE` for the affected cutoff and its successors. The next finalization persists the earliest affected cutoff under the account lock and suspends further carry progression. The record identifies the merchant and carrier account. Locked amounts and evidence remain immutable. Resolving a held cutoff requires the separately governed recovery workflow.

An isolated PostgreSQL 16.9 run applied 144 migrations and passed all 74 tests across 15 settlement-threshold and missing-statement files. The regressions cover a late qualifying delivery and a restatement of a locked member, including the affected cutoff, its successor and preservation of stored amounts.

### UI wave and CORS header fix (2026-12-08)

The settlement-thresholds screen failed for every role because the web client sent `X-Request-Id`, which the API CORS allowlist rejects. It now sends the allowed `X-Correlation-Id`, which the correlation middleware already reads. The same change covers 13 other feature clients. A unit test (`apps/web/src/tests/cors-request-headers.test.ts`) parses the allowlist and fails on any disallowed header. The interaction spec asserts the headers that are sent. The screen copy is shorter, and the account-level BR-MIS-01 notice (AC-SET-02-13) stays as a one-line note. Pull request #1322.

## Filter URL verification

The 08/12 UI cross-check found that the version filter and the effective lookup on `/reconciliation/settlement-thresholds` were lost on reload, Back and Forward. Both are API queries, not client-side filters: the version filter is sent as `carrier_account_id` on `GET /api/v1/policies/settlement-thresholds`, the lookup as `carrier_account_id` and `on` on `/effective`. Both still apply only on submit. An answered filter is written to the URL as `carrier_account_id` (keyed by value, so an answer after "Thử lại" also commits); an answered lookup as `effective_account_id` and `effective_on`. Other parameters are kept, values that are not a UUID or a calendar day open as empty, Back/Forward restore both, a URL with a full lookup runs it once on open, and "Xóa bộ lọc" shows beside the version filter while one is set. `apps/web/e2e/settlement-thresholds.interactions.spec.ts` covers these cases in CI Chromium (its mount now takes an address). Web typecheck, `settlement-thresholds.test.ts` (2 pass) and targeted lint/format passed locally.

### Follow-up — Visual alignment of the remittance threshold screen
- Use shared page, form, filter, status and feedback components without altering submit, permissions or URL restoration.
- Verify named carrier choices, localized approval, technical-detail disclosure and the 390 px stacked list.
