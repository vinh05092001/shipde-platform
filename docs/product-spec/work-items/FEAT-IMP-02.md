# FEAT-IMP-02 — Staging validation: blocking vs non-blocking issues, no silent loss

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-IMP-02` |
| Feature ID | `FEAT-IMP-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 90, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged carrier statement staging of `FEAT-IMP-04` A1 (tables `carrier_statement_imports` and `carrier_statement_import_lines`, its error filter and permission), sessions and RBAC (`FEAT-RBAC-01`) and the carrier account scope filter (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A staged statement is the input of COD and fee audits; a line that vanished or an error shown as a warning would let a wrong statement be promoted, and another shop's import is confidential. |
| Allowed paths | `apps/api/src/carrier-statements/statement-validation*.ts`, `apps/api/src/carrier-statements/statement-read-guard.ts`, two lines in `apps/api/src/carrier-statements/carrier-statements.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1150-statement-validation.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-imp-02-a1` |
| Implementation checkout | `.worktrees/imp02` from main `7f3f7a28` |
| Pull Request | pending, proposed title `[FEAT-IMP-02] Slice A1: read a carrier statement's validation report with blocking and non-blocking issues apart and every line accounted for` |

## Business outcome

Before a carrier statement is used, the shop's accountant sees in one answer whether it can go forward and why not: which problems block it (line errors, batches that do not add up) and which only warn (missing weight, repeated waybill), how many lines and issues each has and where they start, and proof that every line of the file is still there. A file whose lines do not add up to what was imported is never shown as usable. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Import lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md#import-lifecycle)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-IMP-02: blocking vs non-blocking errors; no silent loss. |
| [Data lifecycle and imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | VALIDATING → BLOCKED/STAGED; missing/invalid keys and control-total mismatch block promotion; optional field absence marks only dependent checks; every excluded row has a visible issue record. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-02 (missing data affects only dependent checks: a warning, not a block). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Import and audit run: only STAGED may move on to PROMOTED. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Import settlement/bank": Owner and Finance roles. |
| [FEAT-IMP-04](FEAT-IMP-04.md) | D6 issue codes and severities, D9 stored counts and lines, D2 account scope. |

## Preconditions and dependencies

FEAT-IMP-04 A1 already validates every line and stores it with its issues `{field, code, severity}`, the import's line counts and the batch control statuses. Nothing reads them back except the first 100 issue lines in the upload answer. This slice adds a read of the whole validation result for one import, computed from the stored lines, without changing the upload or the tables.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is a read on carrier statements.** `GET /api/v1/carrier-statements/imports/{id}/validation`. Source order and bank imports (FEAT-IMP-03/05) are not on main; they can reuse the same report shape later. No migration: everything comes from the FEAT-IMP-04 tables.
2. **D2 — Permission, scope, snapshot.** `reconciliation:import_settlement_bank`, the grant of the people who import. A session without its own shop gets 403 before the path id is read. One REPEATABLE READ transaction with ordinary reads (no locks on a read) re-checks session validity (status, expiry, inactivity, via the shared reader), the grant, the member's carrier account scope (the FEAT-IMP-04 filter) and then reads the header, the tally and the issue groups, so all counts come from the same snapshot. Malformed, unknown, foreign and out-of-scope ids are the same 404; a platform admin sees nothing.
3. **D3 — No silent loss.** One aggregate counts the stored lines by status, the lines carrying a blocking and a warning issue, and the highest row number. `lines.accounted` is true only when the stored lines equal the count recorded at import, their statuses add up and match the recorded error and warning counts, the ERROR lines are exactly the lines with a blocking issue, every WARNING line carries a warning and no blocking issue, and every batch reference on a stored line has exactly one batch record (its control result) with the same line count, and every batch record has its lines. Otherwise the report says `LINES_UNACCOUNTED` and the import is not promotable, even if STAGED. Blank records between data lines (skipped by the shared CSV reader, row numbers keep counting them) are reported as `blank_rows_skipped`.
4. **D4 — Blocking vs non-blocking.** Every stored issue is grouped by severity, field and code with its issue count, line count and first 5 row numbers; blocking groups come first. `blocking` and `non_blocking` give line and issue totals; `blocking.line_count` is the number of lines carrying a blocking issue, `non_blocking.line_count` the number carrying a warning. `blocking_reasons` lists `LINE_ERRORS`, `BATCH_MISMATCH`, `BATCH_UNVERIFIABLE` and `LINES_UNACCOUNTED` as they apply; `promotable` is true only for a STAGED import with none. Issue values are never echoed (FEAT-IMP-04 stores none).
5. **D5 — Request shape.** The read takes no body and no query: a GET with a body (any transfer coding or a Content-Length that is not a decimal zero) gets the canonical 400 without being read. An undecodable id (`%FF`) is rewritten to a fixed unknown id before Express decodes it, so it reaches 401/403 first and then the canonical 404, never Express's own 400. Both guards are registered in `applyBodyParsers` before the global JSON parser.
6. **D6 — Fail closed on stored data.** Every stored value the report reads (header, batch records, line rows, issues and every SQL aggregate result) is checked against the domain FEAT-IMP-04 writes, listed in the table below, in one unconditional pass (`validateStored`) that runs in full before any count is compared: no domain check sits behind an accounting result, so a broken value fails closed even when the header and the lines also disagree. A value outside it is not guessed: `StoredValidationError`, and the request ends as 500 INTERNAL_ERROR without detail and one structured log line (the FEAT-IMP-04 filter). Values that are all in their domain but disagree between the header and the stored lines (a lost line, a demoted error, a missing batch record) are D3 `LINES_UNACCOUNTED`, not 500. Issue severity, field and code are read with `jsonb_typeof(...) = 'string'`, since `->>` would turn 123 or true into text.
7. **D7 — Errors and caching.** The FEAT-IMP-04 catch-all filter answers every error with the canonical envelope and `meta.correlation_id`; 401 SESSION_INVALID carries `next_action: LOGIN`. Every answer is `Cache-Control: private, no-store` written with `res.end` (no ETag, no 304).

### D6 stored-value domain

"Count" means a non-negative safe integer (`Number.isSafeInteger`, so no string, boolean, fraction, null or value above 2^53 - 1). Every row below fails closed (500) when broken, alone or together with any D3 mismatch; every check lives in `statement-validation-stored.ts` and runs inside `validateStored` before the accounting in `statement-validation.ts`.

| Source | Value read | Domain enforced | Check |
|---|---|---|---|
| Import header | `id`, `carrier_account_id` | non-empty string, UUID | `storedHeader` |
| Import header | `revision` | count >= 1 | `storedHeader` |
| Import header | `status` | `STAGED` or `BLOCKED` | `storedHeader` |
| Import header | `line_count` | count >= 1 (FEAT-IMP-04 rejects an empty file) | `storedHeader` |
| Import header | `error_line_count`, `warning_line_count` | counts, sum <= `line_count` | `storedHeader` |
| Import header | status vs counts | STAGED exactly when `error_line_count` = 0 and every batch record is MATCHED (FEAT-IMP-04 D6) | `storedHeader` |
| Import header | `batches` | JSON array of batch records, `batch_ref` distinct, sum of record `line_count` <= header `line_count` | `storedHeader` |
| Batch record | `batch_ref` | non-empty string | `batchRecord` |
| Batch record | `line_count` | count >= 1 | `batchRecord` |
| Batch record | `cod_total_vnd`, `fee_total_vnd` | counts (VND), never null | `batchRecord` |
| Batch record | `declared_cod_total_vnd`, `declared_fee_total_vnd` | count or null (blank declared column); a missing key is rejected | `batchRecord` |
| Batch record | `control_status` | `MATCHED`, `MISMATCH`, `UNVERIFIABLE`; MATCHED only when both totals equal the declared ones | `batchRecord` |
| Line rows (tally SQL) | `status` | `VALID`, `WARNING`, `ERROR`; anything else (or NULL) is counted in `unknown_status`, which must be 0 | SQL `unknown_status` + `storedTally` |
| Line rows (tally SQL) | `issues` | SQL NULL (issue-free line) or a JSON array; anything else is counted in `malformed_issues`, which must be 0 | SQL `malformed_issues` + `storedTally` |
| Line rows (tally SQL) | `batch_ref` | a VALID or WARNING line has a non-empty reference (FEAT-IMP-04 makes a missing one a blocking ERROR); a NULL or empty one is counted in `missing_batch_ref`, which must be 0. ERROR lines may have none and are left out of the per-batch rows | SQL `missing_batch_ref` + `storedTally` |
| Line rows (tally SQL) | `row_number` | >= 1 (`min_row`, 1 when no line is stored); unique per import, so `max_row` >= `stored` | SQL `min_row`/`max_row` + `storedTally` |
| Tally aggregate | the row itself | present | `storedTally` |
| Tally aggregate | `stored`, `valid`, `warning`, `error`, `error_with_blocking`, `warning_with_warning_only`, `blocking_lines`, `warning_lines`, `max_row`, `min_row`, `unknown_status`, `malformed_issues`, `missing_batch_ref` | counts; `error_with_blocking` <= `error`, `warning_with_warning_only` <= `warning`, `blocking_lines` and `warning_lines` <= `stored` | `storedTally` |
| Line batch rows (SQL) | `batch_ref` | non-empty string, distinct | `storedLineBatches` |
| Line batch rows (SQL) | `line_count` | count >= 1 | `storedLineBatches` |
| Issue (group SQL) | element shape | a JSON object; a scalar or array element reads every key as NULL and fails below | SQL `jsonb_typeof` + `issueGroup` |
| Issue (group SQL) | `severity` | JSON string `BLOCKING` or `WARNING` | `issueGroup` |
| Issue (group SQL) | `field` | JSON string, one of the template columns FEAT-IMP-04 names: `row_structure`, `waybill`, `batch_ref`, `reported_on`, `cod_vnd`, the six `fee_*_vnd`, `batch_total_cod_vnd`, `batch_total_fee_vnd`, `charged_weight_g`, `source_order_id` | `issueGroup` |
| Issue (group SQL) | `code` | JSON string of its severity: BLOCKING `REQUIRED`, `INVALID_FORMAT`, `INVALID_DATE`, `INVALID_AMOUNT`, `INVALID_WEIGHT`, `EXTRA_COLUMNS`, `BATCH_TOTAL_INCONSISTENT`; WARNING `DATA_INCOMPLETE`, `DUPLICATE_WAYBILL` | `issueGroup` |
| Issue group aggregate | `issue_count`, `line_count` | counts, `line_count` >= 1, `issue_count` >= `line_count` | `issueGroup` |
| Issue group aggregate | `first_rows` | array of exactly min(`line_count`, 5) counts, each >= 1 and <= `max_row`, strictly ascending | `issueGroup` |
| Issue group aggregate | group key | `(severity, field, code)` distinct across groups | `validateStored` |

Header vs line consistency (stored lines = `line_count`, status counts = recorded counts, ERROR lines = lines with a blocking issue, WARNING lines carry a warning and no blocking issue, batch references = batch records with equal line counts) is D3: `LINES_UNACCOUNTED`, 200, not promotable. The report reads no stored date or amount beyond the batch totals above.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 upload, its tables, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Validation report (this branch) | One read endpoint, contract, AC-01…05: about 625 production lines (report 101, stored-value checks 244, service 156, controller 44, guard 73, wiring 6) plus OpenAPI 160. |
| A2 — Issue lines | Page the issues of one import by severity, field and code with their row numbers (no values). |
| B — SCR-IMPORT-01 validation panel | Blocking and non-blocking groups, line accounting and the promotable state on the statement card. |

## In scope

`GET /api/v1/carrier-statements/imports/{id}/validation`, its path and body guard, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

## Out of scope

Promotion and supersede (FEAT-IMP-04 A3), listing imports or lines, source order and bank imports, any change to how a file is validated or stored, the screen.

## Business rules and edge cases

- The tenant comes only from the session; the import must belong to the session shop and its account to the member's scope.
- A STAGED import with only warnings is promotable; any blocking reason makes it not promotable.
- Row numbers count blank records, so a gap is shown as skipped blank records, not as a lost line.
- Counts are complete even when an issue group lists only its first 5 rows.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; session validity, grant and scope re-read in the read snapshot; cross-tenant negative test.
- [x] No write, no lock on a read path.
- [x] No line can disappear silently: the stored lines are reconciled with the recorded counts.
- [x] No submitted or stored values are echoed in errors.

## UI states

No UI in A1. Slice B covers loading, STAGED promotable, STAGED with warnings, BLOCKED with reasons, unaccounted lines, not found, forbidden, session expired and retryable errors.

## API, event and data impact

New operation `getCarrierStatementValidation` and schemas `CarrierStatementValidation`, `CarrierStatementValidationResponse`, `CarrierStatementIssueGroup`, `CarrierStatementIssueTally`; generated types exported from `@shipde/contracts`. No table, migration, outbox event or job; no change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-IMP-02-01 | A1. A STAGED statement has only warnings and a blank record between lines. | 200: promotable, no blocking reason, non-blocking line and issue counts, warning group with its rows, every line accounted, one blank row skipped; Cache-Control private, no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-IMP-02-02 | A1. A BLOCKED statement has line errors and a repeated waybill, or a batch that does not add up. | Blocking and non-blocking counted apart; groups blocking first with complete counts and the first 5 rows; reasons LINE_ERRORS and BATCH_UNVERIFIABLE, or BATCH_MISMATCH; not promotable. | unit + integration |
| AC-IMP-02-03 | A1. A stored line is missing, or an ERROR line carries no blocking issue. | lines.accounted false, LINES_UNACCOUNTED, not promotable even when STAGED. | unit + integration |
| AC-IMP-02-04 | A1. Stored data has an unknown status, control status, severity or count. | Fails closed (500 INTERNAL_ERROR through the filter), never guessed. | unit |
| AC-IMP-02-05 | A1. No session, a role without the grant, another shop's owner, an unknown, malformed or undecodable id, a GET with a body. | 401, 403, the same canonical 404 for foreign, unknown and malformed ids (401 first without a session), 400 for a body; a decimal-zero length is no body (unit). | unit + integration, HTTP + PostgreSQL |

## Task breakdown

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement the report, service, route, guard and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-IMP-02 --file docs/product-spec/work-items/FEAT-IMP-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/statement-validation.unit.spec.ts src/carrier-statements/statement-validation-stored.unit.spec.ts src/carrier-statements/statement-validation.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-statements/statement-validation.controller.ts:23` — route, guards, permission and the shop-session check before the path id.
- `apps/api/src/carrier-statements/statement-validation.service.ts:30` — REPEATABLE READ snapshot: session, grant, scope, header, tally and issue groups.
- `apps/api/src/carrier-statements/statement-validation-stored.ts:232` — D6 `validateStored`: every stored-value check (`storedHeader`, `storedTally`, `storedLineBatches`, `issueGroup`, group keys) in one unconditional pass.
- `apps/api/src/carrier-statements/statement-validation.ts:45` — line accounting on checked values only, blocking reasons, issue groups (pure).
- `apps/api/src/carrier-statements/statement-read-guard.ts:47` — undecodable id rewrite and GET body refusal.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/statement-validation.unit.spec.ts src/carrier-statements/statement-validation-stored.unit.spec.ts` — 19 pass. `statement-validation-stored.ts` holds the D6 checks. The shared staging fixture is `statement-validation-fixture.test.ts` (excluded from the build).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-02-03 | `apps/api/src/carrier-statements/statement-validation.unit.spec.ts` | RED with the `LINES_UNACCOUNTED` reason removed: a STAGED import with a lost line reads as promotable. RED with the ERROR-line blocking check removed: a demoted error counts as accounted. GREEN: pass. |
| AC-IMP-02-01 | same | RED with `blank_rows_skipped` fixed at 0: the skipped blank record is hidden. GREEN: pass. |
| AC-IMP-02-02 | same | RED with the group sort removed: the warning group comes before the blocking one. GREEN: pass. |
| AC-IMP-02-05 | same | RED with the path rewrite removed: `%FF` stays undecodable. GREEN: pass. |
| AC-IMP-02-04 | same | GREEN: unknown status, control status, severity, negative count and empty row list each throw. |
| AC-IMP-02-03 (round 1 fix) | same | RED with the batch-record check removed: a line whose batch record is missing (`batches: []`) reads as promotable. GREEN: `LINES_UNACCOUNTED`, not promotable; a line count that differs or a record without lines is unaccounted too. |
| AC-IMP-02-03 (round 1 fix) | same | RED with the WARNING-line issue check removed: a WARNING line whose issues are `[]` reads as accounted and promotable. GREEN: `LINES_UNACCOUNTED`. |
| AC-IMP-02-02 (round 1 fix) | same | RED with `blocking.line_count` taken from the ERROR count: a WARNING line carrying a blocking issue gives 0. GREEN: 1, from the tally of lines carrying a blocking issue. |
| AC-IMP-02-04 (round 1 fix) | same | RED with the issue-group SQL back on bare `->>`: severity, field and code are not type-checked. GREEN: each is read through `jsonb_typeof(...) = 'string'`, and a NULL field throws. The supertest adds the stored-data cases (`batches: []`, emptied WARNING issues, `{field:123, code:true}` → 500) for the database run. |
| AC-IMP-02-04 (round 2 fix) | same | RED at `d238fc7c`: a batch record `{batch_ref, line_count, control_status: MATCHED}` without its four totals did not throw (the report was promotable). GREEN: it throws `StoredValidationError`, as does each total missing, a string, negative, fractional, boolean or unsafe total, a null computed total, `line_count: 0`, and MATCHED with totals that differ from the declared ones; a blank declared total stored as null with MISMATCH still reads. |
| AC-IMP-02-04 (round 2 fix) | same | RED with the `malformed_issues` check removed: a line whose stored `issues` is not a JSON array reads without error. GREEN: `StoredValidationError`. The supertest adds both stored-data cases (totals-less batch record, object `issues`) → 500 INTERNAL_ERROR for the database run. |
| AC-IMP-02-04 (round 3 fix) | `apps/api/src/carrier-statements/statement-validation-stored.unit.spec.ts` | RED at `503d54a6` (6 of 7 new tests fail): a tally with one `BOGUS` line (`unknown_status: 1`) did not throw (it read as `LINES_UNACCOUNTED`, 200); the tally SQL had no `unknown_status` or `min_row`; header `line_count: -1` did not throw (it was echoed as `lines.declared`). RED with only the `unknown_status` check and the header bounds removed from the fixed code: the BOGUS-line and header-count tests fail again. GREEN: `StoredValidationError` for each. |
| AC-IMP-02-04 (round 3 sweep) | same | RED at `503d54a6`, GREEN after: every D6 table row has a broken case that throws — header line, error and warning counts (-1, 0, 1.5, 2^53, null, string, sum above `line_count`), revision 0 or 1.5, empty or non-UUID ids, non-array `batches`, records holding more lines than the import, STAGED/BLOCKED contradicting the counts or a MISMATCH batch; a missing tally row, `min_row` 0, `max_row` below `stored`, sub-counts above their base; an empty batch reference or a zero line count per batch; an unknown issue field or code, a code of the other severity, `line_count` 0 or above `issue_count`, `first_rows` not an array, of the wrong length, out of order, repeated or above `max_row`. A positive test stores one line for each of the nine FEAT-IMP-04 issue codes and the report still reads (no false 500). |
| AC-IMP-02-04 (round 4 fix) | `apps/api/src/carrier-statements/statement-validation-stored.unit.spec.ts` | RED at `3fb2d6d9` (3 of 8 tests fail): an empty per-batch reference with a declared line not stored read as 200 `LINES_UNACCOUNTED` (the reference check sat behind the accounting `&&` chain); a VALID line with a NULL reference and `batches: []` read as promotable; the tally SQL had no `missing_batch_ref`. GREEN: `StoredValidationError` for each. Every D6 case in the file now runs alone and paired with each of two in-domain accounting mismatches (a declared line not stored, a stored reference without a record), and each mismatch alone still reads as 200 `LINES_UNACCOUNTED`. Causal RED on the fixed code: dropping the `missing_batch_ref` check fails the NULL-reference case; moving the per-batch row check back behind the accounting chain fails the empty-reference case paired with the lost line. |
| AC-IMP-02-01, 02, 03, 05 | `apps/api/src/carrier-statements/statement-validation.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. Round 3 adds both reported cases (a line status set to `BOGUS`, header `line_count: -1`) → 500 INTERNAL_ERROR. Round 4 adds both reported cases (a lost line with the other line's reference emptied, a VALID line with a NULL reference and `batches: []`) → 500 INTERNAL_ERROR. |

## Codex review record

- Round 1 (Codex, `a4fa85f0`): CHANGES_REQUIRED, four P1s, all fixed:
  1. A line whose batch record is missing (`batches: []`) still read as promotable. Fix: a fourth snapshot read counts stored lines per batch reference; each must match exactly one batch record with the same line count (and each record must have lines), else `LINES_UNACCOUNTED`. A malformed or duplicate batch record fails closed.
  2. A WARNING line with `issues: []` passed accounting. Fix: the tally counts WARNING lines carrying a warning and no blocking issue; it must equal the WARNING count.
  3. `->>` turned non-string issue fields into text, so `{field:123, code:true}` passed. Fix: severity, field and code are read through `jsonb_typeof(...) = 'string'`, so anything else is NULL and fails closed (500, D6).
  4. `blocking.line_count` used the ERROR count. Fix: it is the tally of lines carrying a blocking issue (D4).
- Round 2 (Codex, `d238fc7c`): CHANGES_REQUIRED, one P1, fixed:
  1. A batch record missing its four totals still read as MATCHED and promotable. Fix: every stored batch record is checked against the full FEAT-IMP-04 `BatchTotals` shape (all seven fields present and typed, `line_count` >= 1, MATCHED only when the totals equal the declared ones), else `StoredValidationError` → 500 (D6). Same class for lines: a stored `issues` value that is not a JSON array is counted by the tally (`malformed_issues`) and fails closed instead of reaching `jsonb_array_elements`; the issue-group read takes array values only.
- Round 3 (Codex, `503d54a6`): CHANGES_REQUIRED, two P1s, fixed with a full sweep of every stored value read (D6 table):
  1. A stored line status `BOGUS` fell out of the status counts and read as `LINES_UNACCOUNTED` (200). Fix: the tally SQL counts statuses outside VALID/WARNING/ERROR (or NULL) explicitly as `unknown_status`; any such line fails closed (500).
  2. A header `line_count: -1` was echoed as `lines.declared: -1` (200). Fix: `storedHeader` checks every header value (ids, revision >= 1, `line_count` >= 1, error and warning counts within it, batch records, and the STAGED/BLOCKED status FEAT-IMP-04 derives from them) before any comparison.
  Same class, swept: the tally (missing row, `min_row` >= 1, `max_row` >= stored, sub-counts within their base), the per-batch line rows (non-empty distinct reference, line count >= 1), and the issue groups (field and code from the FEAT-IMP-04 sets with the code matching its severity, `issue_count` >= `line_count` >= 1, `first_rows` exact length, ascending, distinct, within the stored rows; distinct group keys).
- Round 4 (Codex, `3fb2d6d9`): CHANGES_REQUIRED, two P1s, fixed structurally:
  1. `batchesAccounted` checked the stored per-batch references at the end of the accounting `&&` chain, so a lost line short-circuited it and an empty stored reference read as 200 `LINES_UNACCOUNTED`. Fix: every D6 check moved into one unconditional pass, `validateStored` (`statement-validation-stored.ts`), that runs in full before any accounting; accounting (`batchesAccounted` included) only compares values already checked and holds no domain check. The D6 table was re-read row by row: each row's check is inside `validateStored`. A unit helper pairs every D6 case with two accounting mismatches to prove no short-circuit.
  2. The per-batch read leaves NULL references out, so a VALID line with a NULL reference and `batches: []` was promotable. Fix: FEAT-IMP-04 makes a missing reference a blocking ERROR, so the tally SQL counts VALID or WARNING lines with a NULL or empty reference in `missing_batch_ref`, which must be 0 (new D6 row).
- Round 5: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Only carrier statements have a report; source order and bank imports come with their own slices. The issue groups list only the first 5 rows each; paging the issue lines is A2. The tally and grouping read every line of the import (at most 50 000) on each request. The HTTP + PostgreSQL suite was not executed locally.
