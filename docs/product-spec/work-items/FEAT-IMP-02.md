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
3. **D3 — No silent loss.** One aggregate counts the stored lines by status, the lines carrying a blocking and a warning issue, and the highest row number. `lines.accounted` is true only when the stored lines equal the count recorded at import, their statuses add up and match the recorded error and warning counts, and every batch reference on a stored line has exactly one batch record (its control result) with the same line count, and every batch record has its lines. Otherwise the report says `LINES_UNACCOUNTED` and the import is not promotable, even if STAGED. Blank records between data lines (skipped by the shared CSV reader, row numbers keep counting them) are reported as `blank_rows_skipped`. (Round 7: a line whose own status is not the one its issues derive is D6, 500, not D3.) (Round 8: D3 covers lines lost from a writer output and nothing else. A header and stored lines that no loss of lines explains are D6, 500: more lines stored than declared, a stored reference without its batch record, a declared line no lost status can account for, a stored sum above its batch total. `lostLines` in `statement-validation-lines.ts`.)
4. **D4 — Blocking vs non-blocking.** Every stored issue is grouped by severity, field and code with its issue count, line count and first 5 row numbers; blocking groups come first. `blocking` and `non_blocking` give line and issue totals; `blocking.line_count` is the number of lines carrying a blocking issue, `non_blocking.line_count` the number carrying a warning. `blocking_reasons` lists `LINE_ERRORS`, `BATCH_MISMATCH`, `BATCH_UNVERIFIABLE` and `LINES_UNACCOUNTED` as they apply; `promotable` is true only for a STAGED import with none. Issue values are never echoed (FEAT-IMP-04 stores none).
5. **D5 — Request shape.** The read takes no body and no query: a GET with a body (any transfer coding or a Content-Length that is not a decimal zero) gets the canonical 400 without being read. An undecodable id (`%FF`) is rewritten to a fixed unknown id before Express decodes it, so it reaches 401/403 first and then the canonical 404, never Express's own 400. Both guards are registered in `applyBodyParsers` before the global JSON parser.
6. **D6 — Fail closed on stored data.** Every stored value the report reads (header, batch records, line rows, issues and every SQL aggregate result) is checked against the domain FEAT-IMP-04 writes, listed in the table below, in one unconditional pass (`validateStored`) that runs in full before any count is compared: no domain check sits behind an accounting result, so a broken value fails closed even when the header and the lines also disagree. A value outside it is not guessed: `StoredValidationError`, and the request ends as 500 INTERNAL_ERROR without detail and one structured log line (the FEAT-IMP-04 filter). Values that are all in their domain but disagree between the header and the stored lines (a lost line, a demoted error, a missing batch record) are D3 `LINES_UNACCOUNTED`, not 500. Issue severity, field and code are read with `jsonb_typeof(...) = 'string'`, since `->>` would turn 123 or true into text. **Derived values (round 7).** Every value FEAT-IMP-04 derives rather than reads (each line's status, each batch's control result and totals, each line's fee total, the import status) is re-derived with the writer's own rules and must be equal, else 500. `statement-lines.ts` computes these inline and exports none of them, and it is outside this Work Item's paths, so `statement-validation-derive.ts` replicates each rule exactly with its source lines (`writerLineStatus` :213-216, `writerControlStatus` :178/:202/:209-211, `declaredTotalMissing` :94-106/:117/:176-191, `writerImportStatus` :217-220), and a property test runs the real writer on 400 generated files and checks both that the replicas give exactly what the writer stored and that the reader accepts every writer output (no false 500) and reads every single lost line as D3. Derivations that need all of a batch's lines (its totals, and UNVERIFIABLE needing a blocking line) apply when the stored line count of the batch equals its record; otherwise the batch is already D3 `LINES_UNACCOUNTED` (not promotable), and the rules that a lost line cannot change still apply: a null declared total is never MATCHED or MISMATCH, and a batch holding a stored blocking line is UNVERIFIABLE.
   **Replay through the writer (round 8).** Rounds 1 to 7 each found one more stored state the reader accepted and the writer can never produce. Checking each coupling by hand left the next one open, so the reader now replays the import through the writer. A sixth snapshot read returns every stored line with every column the writer derives (amounts as exact decimal text, the date as `YYYY-MM-DD`, a date the writer cannot store as `!`; not the raw payload, which is the writer's input). `replayInput` (`statement-validation-replay.ts`) builds the canonical template v1 input of those lines: each cell carries the stored value, or for a NULL the cell that makes the writer emit the stored issue (blank for `REQUIRED` and `DATA_INCOMPLETE`, an invalid cell for `INVALID_*`, 129 characters for an invalid source order id). A declared total cell carries the batch record's total, or another value where the line has `BATCH_TOTAL_INCONSISTENT`. An extra cell carries `EXTRA_COLUMNS`. Rows keep the stored row order. `validateStatement`, the FEAT-IMP-04 writer itself (imported, not replicated), reads that input. Every stored line must then equal the writer's line in every column, issues in order with exactly their three keys. When every declared line is stored, the header status, error and warning counts and every batch record (order and all seven fields) must equal the writer's too. So the reader accepts an import exactly when the writer produces that import from some input, and every coupling in the table below holds in both directions with nothing replicated. When lines are lost (D3), batches with all their lines stored are still compared as records. A batch with lost lines gets an anchor line that declares its recorded totals, plus an anchor before a stored `DUPLICATE_WAYBILL` whose first occurrence was lost, so its stored lines replay against the batch's real first line. `lostLines` checks that the loss explains the header. Every SQL aggregate (tally, line shapes, per-batch rows, issue groups) must equal the one computed from the stored lines (`pinAggregates`). A property test changes one stored field of real writer outputs: 300 generated files x 25 changes, and 1 500 x 25 in a local sweep. The reader accepts a changed state exactly when the real writer's output for the replayed input equals that state field for field, and returns 500 otherwise; no single-field change is read as D3. Losing any subset of lines stays D3.
7. **D7 — Errors and caching.** The FEAT-IMP-04 catch-all filter answers every error with the canonical envelope and `meta.correlation_id`; 401 SESSION_INVALID carries `next_action: LOGIN`. Every answer is `Cache-Control: private, no-store` written with `res.end` (no ETag, no 304).

### D6 value-issue couplings (round 8)

Every coupling `statement-lines.ts` creates between a stored value and a stored issue, as the writer emits it. Each holds in both directions; the reader enforces all of them in one construction, the replay (`replayStored`), not one check each. `statement-validation-replay.unit.spec.ts` breaks each in both directions, and the mutation property covers every column.

| # | Stored value | Stored issue (field, code) | Writer rule (`statement-lines.ts`) |
|---|---|---|---|
| C1 | `waybill` NULL | exactly one of (`waybill`, `REQUIRED`) (blank cell) or (`waybill`, `INVALID_FORMAT`) (not `CODE`); a non-NULL waybill is the upper-cased cell and carries neither | `:94-99`, `:108` |
| C2 | `batch_ref` NULL | exactly one of (`batch_ref`, `REQUIRED`) or (`batch_ref`, `INVALID_FORMAT`); a NULL reference has no `BATCH_TOTAL_INCONSISTENT` or `DUPLICATE_WAYBILL` and no batch record | `:94-99`, `:109`, `:167` |
| C3 | `reported_on` NULL | exactly one of (`reported_on`, `REQUIRED`) or (`reported_on`, `INVALID_DATE`) (not `YYYY-MM-DD` or not a real date) | `:110-112` |
| C4 | `cod_vnd` and each of the six `fee_*_vnd` NULL | exactly one of (column, `REQUIRED`) or (column, `INVALID_AMOUNT`) (not 1 to 10 digits); a non-NULL amount carries neither | `:100-106`, `:113-114` |
| C5 | `fee_total_vnd` | the sum of the six fees; NULL exactly when one fee is NULL | `:115-116` |
| C6 | `charged_weight_g` NULL | exactly one of (`charged_weight_g`, `DATA_INCOMPLETE`, WARNING) (blank cell) or (`charged_weight_g`, `INVALID_WEIGHT`) (not 1 to 7 digits); never `REQUIRED` | `:118-122` |
| C7 | `source_order_id` | (`source_order_id`, `INVALID_FORMAT`) only with a NULL id (over 128 characters or a control character); a non-NULL id is the trimmed cell without an issue; NULL without an issue is a blank cell | `:123-125`, `:132` |
| C8 | extra cells beyond the header (raw payload, not read) | (`row_structure`, `EXTRA_COLUMNS`), first issue of the line | `:89-91`, `:107` |
| C9 | batch record `declared_cod_total_vnd` / `declared_fee_total_vnd` NULL | the batch's first line carries (`batch_total_cod_vnd` / `batch_total_fee_vnd`, `REQUIRED` or `INVALID_AMOUNT`); a non-NULL declared total is the first line's cell and that line carries neither (**round 7 finding**) | `:117`, `:168-180` |
| C10 | a later line's declared total cell (not stored) | (declared column, `BATCH_TOTAL_INCONSISTENT`) exactly when the cell, NULL if blank or invalid, differs from the record's; never on the batch's first line; with a NULL record total every later line carries either its own `REQUIRED`/`INVALID_AMOUNT` or `BATCH_TOTAL_INCONSISTENT` | `:181-191` |
| C11 | `waybill` repeated in a batch | (`waybill`, `DUPLICATE_WAYBILL`, WARNING) exactly on each later line whose non-NULL waybill an earlier line of the same batch has | `:196-201` |
| C12 | line `status` and `issues` | ERROR exactly with a blocking issue, else WARNING exactly with an issue, else VALID with `issues` NULL (never `[]`); issues in the writer's order (`row_structure`, the columns in reading order, the declared totals, weight, source order id, `BATCH_TOTAL_INCONSISTENT`, `DUPLICATE_WAYBILL`), each exactly `{field, code, severity}` | `:93-125`, `:186-202`, `:213-216`; `carrier-statements.service.ts` `lineRow` |
| C13 | batch record `line_count`, `cod_total_vnd`, `fee_total_vnd`, `control_status` | its lines' count and sums (NULL as 0); UNVERIFIABLE exactly when a line of the batch carries a blocking issue, else MATCHED exactly when both sums equal the declared totals, else MISMATCH; records in first-appearance order, seven fields | `:169-211` |
| C14 | header `status`, `line_count`, `error_line_count`, `warning_line_count` | STAGED exactly with no ERROR line and every batch MATCHED; the counts of the stored lines and statuses | `:217-220`; `carrier-statements.service.ts:141-143` |
| C15 | `row_number` | strictly ascending in reading order from 1; gaps are skipped blank records | `imports.parser.ts:34-48`, `:139` |

### D6 stored-value domain

"Count" means a non-negative safe integer (`Number.isSafeInteger`, so no string, boolean, fraction, null or value above 2^53 - 1). Every domain is the exact one the FEAT-IMP-04 writer can produce, taken from its source (round 5: not merely "non-empty"); the writer does not export these rules, so `statement-validation-stored.ts` copies each with its source line and the boundary tests pin them. Every row below fails closed (500) when broken, alone or together with any D3 mismatch; every check lives in `statement-validation-stored.ts` and runs inside `validateStored` before the accounting in `statement-validation.ts`.

| Source | Value read | Domain enforced | Writer rule source | Check |
|---|---|---|---|---|
| Import header | `id`, `carrier_account_id` | UUID | `statement-input.ts:10` `UUID` (imported); `@db.Uuid` columns | `storedHeader` |
| Import header | `revision` | count, 1 to 2^31 - 1 | next revision from 1 (FEAT-IMP-04 D10); INT4 column (`schema.prisma:765`) | `storedHeader` |
| Import header | `status` | `STAGED` or `BLOCKED` | `statement-lines.ts:220` | `storedHeader` |
| Import header | `line_count` | count, 1 to 49 999 | `statement-lines.ts:162` (no data line is `EMPTY_FILE`); `imports.parser.ts:3` `MAX_CSV_ROWS` 50 000 records including the header | `storedHeader` |
| Import header | `error_line_count`, `warning_line_count` | counts, sum <= `line_count` | `statement-lines.ts:213-216` (one status per line) | `storedHeader` |
| Import header | status vs counts | exactly `writerImportStatus(error_line_count, batch control results)`: STAGED exactly when `error_line_count` = 0 and every batch record is MATCHED | `statement-lines.ts:217-220` (FEAT-IMP-04 D6), replicated in `statement-validation-derive.ts` | `storedHeader` |
| Import header | `batches` | JSON array of batch records, `batch_ref` distinct, sum of record `line_count` <= header `line_count` | `statement-lines.ts:163-180` (one record per reference, one per line counted) | `storedHeader` |
| Batch record | `batch_ref` | `^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$`: 1 to 64 ASCII characters, letter or digit first | `statement-lines.ts:33` `CODE`, read at `:109` (a cell outside it is stored NULL with `INVALID_FORMAT`) | `batchRecord` |
| Batch record | `line_count` | count, 1 to 49 999 | `statement-lines.ts:193`; `imports.parser.ts:3` | `batchRecord` |
| Batch record | `cod_total_vnd` | count, <= `line_count` x 9 999 999 999 | `statement-lines.ts:29` `MONEY` (1 to 10 digits), summed at `:194` | `batchRecord` |
| Batch record | `fee_total_vnd` | count, <= `line_count` x 6 x 9 999 999 999 | `statement-lines.ts:29`, six `FEE_COLUMNS` (`:8`, imported) per line total, summed at `:195` | `batchRecord` |
| Batch record | `declared_cod_total_vnd`, `declared_fee_total_vnd` | safe-integer count or null (blank or invalid declared cell); a missing key is rejected | `statement-lines.ts:31` `TOTAL` (1 to 16 digits) read by `money` at `:100-106`, `:117` (safe integer, else null with `INVALID_AMOUNT`) | `batchRecord` |
| Batch record | `control_status` | `MATCHED`, `MISMATCH`, `UNVERIFIABLE`; a MATCHED or MISMATCH record is exactly `writerControlStatus` of its own totals with a blocking line assumed when a declared total is null, so a null declared total is only ever UNVERIFIABLE (round 6 finding) | `statement-lines.ts:94-106`, `:117`, `:176-191` (a null declared total always comes with a blocking REQUIRED, INVALID_AMOUNT or BATCH_TOTAL_INCONSISTENT line), `:178`, `:202`, `:209-211` | `batchRecord` |
| Batch record vs its stored lines (derived) | `control_status`, `cod_total_vnd`, `fee_total_vnd` | a batch with a stored blocking line is UNVERIFIABLE (always); when all its lines are stored (per-batch `line_count` = record `line_count`), its totals equal the sums of its lines' `cod_vnd` and `fee_total_vnd` (NULL as 0) and its status is exactly `writerControlStatus(lines carry a blocking issue, totals, declared)` | `statement-lines.ts:193-195`, `:202`, `:209-211` | `derivedBatches` (`statement-validation-derive.ts`) |
| Line rows (tally SQL) | `status` | `VALID`, `WARNING`, `ERROR`; anything else (or NULL) is counted in `unknown_status`, which must be 0 | `statement-lines.ts:215`; DB CHECK `carrier_statement_import_lines_status_check` | SQL `unknown_status` + `storedTally` |
| Line rows (tally SQL) | `issues` | SQL NULL (issue-free line) or a non-empty JSON array (the writer stores an issue-free line as NULL, `carrier-statements.service.ts` `lineRow`; round 7: `[]` is malformed too); anything else is counted in `malformed_issues`, which must be 0 | `statement-lines.ts:56` (`issues: LineIssue[]`) | SQL `malformed_issues` + `storedTally` |
| Line rows (shape SQL, derived) | `status` vs own issues | grouped by (status, carries a BLOCKING issue, carries any issue): every group's status is exactly `writerLineStatus` (ERROR when blocking, else WARNING when any issue, else VALID), blocking implies an issue, groups distinct, each count 1 to 49 999, and the groups add up to the tally's `stored`, `valid`, `warning`, `error` and `blocking_lines` | `statement-lines.ts:213-216` | SQL `lineShapes` + `storedShapes` (`statement-validation-derive.ts`) |
| Line rows (tally SQL) | `cod_vnd`, six `fee_*_vnd`, `fee_total_vnd` | each amount 0 to 9 999 999 999 (`amount_out_of_domain` = 0); `fee_total_vnd` exactly the sum of the six fees, NULL when one is NULL (`fee_total_not_derived` = 0); an amount NULL exactly when its column carries `REQUIRED` or `INVALID_AMOUNT` (`amount_null_unflagged` = 0) | `statement-lines.ts:29`, `:100-106`, `:114-116` | SQL + `storedTally` |
| Line rows (tally SQL) | `batch_ref` presence | a VALID or WARNING line has a reference; a NULL or empty one is counted in `missing_batch_ref`, which must be 0. ERROR lines may have none and are left out of the per-batch rows | `statement-lines.ts:97` (missing is a blocking `REQUIRED`) | SQL `missing_batch_ref` + `storedTally` |
| Line rows (tally SQL) | `row_number` | 1 to 2^31 - 1 (`min_row`, 1 when no line is stored; `max_row`); unique per import, so `max_row` >= `stored` | `imports.parser.ts:140` (one-based ordinals); INT4 column, unique `(import_id, row_number)` | SQL `min_row`/`max_row` + `storedTally` |
| Tally aggregate | the row itself | present | one aggregate row | `storedTally` |
| Tally aggregate | `stored` | count, <= 49 999 | `imports.parser.ts:3` | `storedTally` |
| Tally aggregate | `valid`, `warning`, `error`, `blocking_lines`, `warning_lines`, `unknown_status`, `malformed_issues`, `missing_batch_ref`, `amount_out_of_domain`, `fee_total_not_derived`, `amount_null_unflagged` | counts; `blocking_lines` and `warning_lines` <= `stored` (round 7: `error_with_blocking` and `warning_with_warning_only` are replaced by the line shapes) | SQL `COUNT(*) FILTER` over the stored lines | `storedTally` |
| Line batch rows (SQL) | `batch_ref` | the batch reference format above, distinct | `statement-lines.ts:33` `CODE` | `storedLineBatches` |
| Line batch rows (SQL) | `line_count` | count, 1 to 49 999 | `imports.parser.ts:3` | `storedLineBatches` |
| Line batch rows (SQL) | `blocking_lines`, `cod_total_vnd`, `fee_total_vnd` | counts; blocking lines <= the batch's lines; sums <= its lines x 9 999 999 999 (six per fee sum), exact below 2^53 (`SUM(...)::float8`) | `statement-lines.ts:29`, `:194-195` | `storedLineBatches` |
| Issue (group SQL) | element shape | a JSON object; a scalar or array element reads every key as NULL and fails below | `statement-lines.ts:37-41` (`LineIssue`) | SQL `jsonb_typeof` + `issueGroup` |
| Issue (group SQL) | `code` and `severity` | JSON strings; the code one the writer emits and the severity that code always has: BLOCKING `REQUIRED`, `INVALID_FORMAT`, `INVALID_DATE`, `INVALID_AMOUNT`, `INVALID_WEIGHT`, `EXTRA_COLUMNS`, `BATCH_TOTAL_INCONSISTENT`; WARNING `DATA_INCOMPLETE`, `DUPLICATE_WAYBILL` | `statement-lines.ts:93-125`, `:186-190`, `:199` | `issueGroup` |
| Issue (group SQL) | `field` | JSON string, a column the writer pairs with that code: `REQUIRED` on `waybill`, `batch_ref`, `reported_on`, `cod_vnd`, the six `fee_*_vnd`, `batch_total_cod_vnd`, `batch_total_fee_vnd`; `INVALID_FORMAT` on `waybill`, `batch_ref`, `source_order_id`; `INVALID_DATE` on `reported_on`; `INVALID_AMOUNT` on the nine amount columns; `INVALID_WEIGHT` and `DATA_INCOMPLETE` on `charged_weight_g` (never `REQUIRED`: the weight is read only when present); `EXTRA_COLUMNS` on `row_structure`; `BATCH_TOTAL_INCONSISTENT` on the two declared columns; `DUPLICATE_WAYBILL` on `waybill` | `statement-lines.ts:95-125` (`read`, `money`, weight, source order, extra cells), `:186-190`, `:199` | `issueGroup` |
| Issue group aggregate | `issue_count`, `line_count` | counts, `line_count` >= 1, `issue_count` = `line_count` (one issue per line and code), `line_count` <= the tally's `blocking_lines` or `warning_lines` for its severity | `statement-lines.ts:82-141` (each column read once per line), `:186-190` (one per declared column), `:199` | `issueGroup` |
| Issue group aggregate | `first_rows` | array of exactly min(`line_count`, 5) counts, each >= 1 and <= `max_row`, strictly ascending | SQL `array_agg(DISTINCT row_number ORDER BY row_number)[1:5]` | `issueGroup` |
| Issue group aggregate | group key | `(severity, field, code)` distinct across groups | SQL `GROUP BY 1, 2, 3` | `validateStored` |

Round 8: the report also reads every other stored line column the writer derives (waybill, source order id, date, amounts, weight) for the replay; it does not read the raw payload or its hash, which are the writer's input, not derived values.

| Source | Value read | Domain enforced | Writer rule source | Check |
|---|---|---|---|---|
| Stored lines (line SQL, round 8) | every derived column, `issues` | equal to the writer's line for the replayed input (C1-C12, C15); `issues` NULL or a non-empty array of exact `{field, code, severity}` objects; row numbers 1 to 2^31 - 1, strictly ascending | `statement-lines.ts:82-216` (the writer, imported) | `replayedLines`, `replayStored` |
| Header and batch records vs stored lines (round 8) | all | with every line stored: equal to the writer's (C13, C14); with lines lost: complete batches equal, the rest explained by loss | `statement-lines.ts:163-220` | `replayStored`, `lostLines` |
| SQL aggregates vs stored lines (round 8) | tally, line shapes, per-batch rows, issue groups | equal to the aggregate computed from the stored lines of the same snapshot | the same SQL over the same rows | `pinAggregates` |

Header vs line consistency (stored lines = `line_count`, status counts = recorded counts, batch references = batch records with equal line counts) is D3: `LINES_UNACCOUNTED`, 200, not promotable, only when lines lost from a writer output explain it (round 8); otherwise 500. A value derived inside one stored record (a line's status from its issues, a fee total from its fees, a batch result from its own totals) or from a batch's complete stored lines is D6 (500).

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 upload, its tables, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Validation report (this branch) | One read endpoint, contract, AC-01…05: about 625 production lines (round 7: about 790, with the derivation module 137, checks 39 and the shape and sum queries; round 8: about 1 210, with the replay 280, lost lines and aggregate pins 136 and the line read) (report 101, stored-value checks 244, service 156, controller 44, guard 73, wiring 6) plus OpenAPI 160. |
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
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/statement-validation.unit.spec.ts src/carrier-statements/statement-validation-stored.unit.spec.ts src/carrier-statements/statement-validation-domain.unit.spec.ts src/carrier-statements/statement-validation-derive.unit.spec.ts src/carrier-statements/statement-validation-replay.unit.spec.ts src/carrier-statements/statement-validation.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-statements/statement-validation.controller.ts:23` — route, guards, permission and the shop-session check before the path id.
- `apps/api/src/carrier-statements/statement-validation.service.ts:30` — REPEATABLE READ snapshot: session, grant, scope, header, tally and issue groups.
- `apps/api/src/carrier-statements/statement-validation-derive.ts` — round 7: the writer's derivation rules (replicated with source lines), `storedShapes` and `derivedBatches`.
- `apps/api/src/carrier-statements/statement-validation-replay.ts` — round 8: `replayInput` (canonical input of the stored lines) and `replayStored` (the writer re-run, every line and record compared).
- `apps/api/src/carrier-statements/statement-validation-lines.ts` — round 8: `pinAggregates` (SQL aggregates equal the stored lines) and `lostLines` (D3 only when loss explains it).
- `apps/api/src/carrier-statements/statement-validation-stored.ts` `validateStored` — D6: every stored-value check (`storedHeader`, `storedTally`, `storedLineBatches`, `issueGroup`, group keys) in one unconditional pass.
- `apps/api/src/carrier-statements/statement-validation.ts:45` — line accounting on checked values only, blocking reasons, issue groups (pure).
- `apps/api/src/carrier-statements/statement-read-guard.ts:47` — undecodable id rewrite and GET body refusal.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/statement-validation.unit.spec.ts src/carrier-statements/statement-validation-stored.unit.spec.ts src/carrier-statements/statement-validation-domain.unit.spec.ts src/carrier-statements/statement-validation-derive.unit.spec.ts src/carrier-statements/statement-validation-replay.unit.spec.ts` — 36 pass (round 8). `statement-validation-domain.unit.spec.ts` holds the writer-domain cases (round 5). `statement-validation-stored.ts` holds the D6 checks. The shared staging fixture is `statement-validation-fixture.test.ts` (excluded from the build).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-IMP-02-03 | `apps/api/src/carrier-statements/statement-validation.unit.spec.ts` | RED with the `LINES_UNACCOUNTED` reason removed: a STAGED import with a lost line reads as promotable. RED with the ERROR-line blocking check removed: a demoted error counts as accounted. GREEN: pass. |
| AC-IMP-02-01 | same | RED with `blank_rows_skipped` fixed at 0: the skipped blank record is hidden. GREEN: pass. |
| AC-IMP-02-02 | same | RED with the group sort removed: the warning group comes before the blocking one. GREEN: pass. |
| AC-IMP-02-05 | same | RED with the path rewrite removed: `%FF` stays undecodable. GREEN: pass. |
| AC-IMP-02-04 | same | GREEN: unknown status, control status, severity, negative count and empty row list each throw. |
| AC-IMP-02-03 (round 1 fix) | same | RED with the batch-record check removed: a line whose batch record is missing (`batches: []`) reads as promotable. GREEN: `LINES_UNACCOUNTED`, not promotable; a line count that differs or a record without lines is unaccounted too. |
| AC-IMP-02-03 (round 1 fix) | same | RED with the WARNING-line issue check removed: a WARNING line whose issues are `[]` reads as accounted and promotable. GREEN: `LINES_UNACCOUNTED`. | Round 7: that line (stored `[]`) is now D6 500 (see round 7 row).
| AC-IMP-02-02 (round 1 fix) | same | RED with `blocking.line_count` taken from the ERROR count: a WARNING line carrying a blocking issue gives 0. GREEN: 1, from the tally of lines carrying a blocking issue. |
| AC-IMP-02-04 (round 1 fix) | same | RED with the issue-group SQL back on bare `->>`: severity, field and code are not type-checked. GREEN: each is read through `jsonb_typeof(...) = 'string'`, and a NULL field throws. The supertest adds the stored-data cases (`batches: []`, emptied WARNING issues, `{field:123, code:true}` → 500) for the database run. |
| AC-IMP-02-04 (round 2 fix) | same | RED at `d238fc7c`: a batch record `{batch_ref, line_count, control_status: MATCHED}` without its four totals did not throw (the report was promotable). GREEN: it throws `StoredValidationError`, as does each total missing, a string, negative, fractional, boolean or unsafe total, a null computed total, `line_count: 0`, and MATCHED with totals that differ from the declared ones; a blank declared total stored as null with MISMATCH still reads. |
| AC-IMP-02-04 (round 2 fix) | same | RED with the `malformed_issues` check removed: a line whose stored `issues` is not a JSON array reads without error. GREEN: `StoredValidationError`. The supertest adds both stored-data cases (totals-less batch record, object `issues`) → 500 INTERNAL_ERROR for the database run. |
| AC-IMP-02-04 (round 3 fix) | `apps/api/src/carrier-statements/statement-validation-stored.unit.spec.ts` | RED at `503d54a6` (6 of 7 new tests fail): a tally with one `BOGUS` line (`unknown_status: 1`) did not throw (it read as `LINES_UNACCOUNTED`, 200); the tally SQL had no `unknown_status` or `min_row`; header `line_count: -1` did not throw (it was echoed as `lines.declared`). RED with only the `unknown_status` check and the header bounds removed from the fixed code: the BOGUS-line and header-count tests fail again. GREEN: `StoredValidationError` for each. |
| AC-IMP-02-04 (round 3 sweep) | same | RED at `503d54a6`, GREEN after: every D6 table row has a broken case that throws — header line, error and warning counts (-1, 0, 1.5, 2^53, null, string, sum above `line_count`), revision 0 or 1.5, empty or non-UUID ids, non-array `batches`, records holding more lines than the import, STAGED/BLOCKED contradicting the counts or a MISMATCH batch; a missing tally row, `min_row` 0, `max_row` below `stored`, sub-counts above their base; an empty batch reference or a zero line count per batch; an unknown issue field or code, a code of the other severity, `line_count` 0 or above `issue_count`, `first_rows` not an array, of the wrong length, out of order, repeated or above `max_row`. A positive test stores one line for each of the nine FEAT-IMP-04 issue codes and the report still reads (no false 500). |
| AC-IMP-02-04 (round 4 fix) | `apps/api/src/carrier-statements/statement-validation-stored.unit.spec.ts` | RED at `3fb2d6d9` (3 of 8 tests fail): an empty per-batch reference with a declared line not stored read as 200 `LINES_UNACCOUNTED` (the reference check sat behind the accounting `&&` chain); a VALID line with a NULL reference and `batches: []` read as promotable; the tally SQL had no `missing_batch_ref`. GREEN: `StoredValidationError` for each. Every D6 case in the file now runs alone and paired with each of two in-domain accounting mismatches (a declared line not stored, a stored reference without a record), and each mismatch alone still reads as 200 `LINES_UNACCOUNTED`. Causal RED on the fixed code: dropping the `missing_batch_ref` check fails the NULL-reference case; moving the per-batch row check back behind the accounting chain fails the empty-reference case paired with the lost line. |
| AC-IMP-02-04 (round 5 fix) | `apps/api/src/carrier-statements/statement-validation-domain.unit.spec.ts` | RED at `402cb544` (5 of 8 tests fail, every violation case listed by `failsClosed`, which now tries every case before asserting): `bad ref` on the batch record and the line, on either alone, a 65-character reference, a leading `-`, a control character and a non-ASCII letter; header `line_count` 50 000, stored lines 50 000, a per-batch `line_count` 50 000, `revision` and `max_row` 2^31; a COD total above `line_count` x 9 999 999 999 and a fee total above six times that; MISMATCH with totals equal to the declared ones; an amount code on `reported_on` or `row_structure`, `INVALID_WEIGHT` on an amount column, `REQUIRED` on the weight, `DATA_INCOMPLETE` on the waybill, two issues on one line, more lines in a group than carry an issue of its severity. Each read as 200 (alone and with both accounting mismatches). GREEN: `StoredValidationError` for each. Positive (no false 500), all GREEN before and after: a 64-character reference with every allowed punctuation and a 1-character one, line amounts and fees at 9 999 999 999 summed into matched totals, weight 9 999 999, `revision` 2^31 - 1 (STAGED, promotable); a declared total of 2^53 - 1 (MISMATCH, read); a 49 999-line file read as promotable while 50 000 lines are refused by the writer; one line for every (field, code) pair the writer emits (31 pairs, all present, none other). Causal RED on the fixed code: dropping the reference format, the count bounds, the pair table with `issue_count` = `line_count`, or the MISMATCH rule each fails its test again. |
| AC-IMP-02-04 (round 5 supertest) | `apps/api/src/carrier-statements/statement-validation.supertest.spec.ts` | The round 3 and 4 database cases (line status `BOGUS`, header `line_count: -1`, an empty reference, a NULL reference on a VALID line) are refused by the FEAT-IMP-04 CHECK constraints, so the update itself would fail: they stay unit cases. Replaced by values the database accepts and the writer never writes: header `line_count` 50 000, `bad ref` on the line and the batch record of a STAGED import (the round 5 repro), and `bad ref` with a lost line, each 500 INTERNAL_ERROR. Type-checked with a temporary tsconfig; run in CI. |
| AC-IMP-02-04 (round 7 fix, round 6 finding) | `apps/api/src/carrier-statements/statement-validation-derive.unit.spec.ts` | RED at `c1153762` (reader of that head, new spec and fixture; 3 of 5 tests fail, every case listed by `failsClosed`): the exact repro (BLOCKED, one WARNING line, `declared_cod_total_vnd: null` with MISMATCH) and the fee and UNVERIFIABLE-without-blocking variants read as 200; MATCHED stored as UNVERIFIABLE, totals moved with the declared ones, a fee total other than the line sum; a VALID line restated WARNING, blocking without an issue, shapes not adding up, a line amount out of domain, a fee total other than its fee sum, an amount NULL without its issue, more blocking lines than lines in a batch — each alone and with both accounting mismatches. GREEN: `StoredValidationError` for each, plus WARNING→VALID, WARNING→ERROR, ERROR→WARNING, ERROR→VALID, MISMATCH→UNVERIFIABLE/MATCHED, UNVERIFIABLE→MISMATCH/MATCHED, a MATCHED batch holding a blocking line with another line lost, and each import status flip. Property (GREEN): 400 generated files (1-3 batches, 1-6 lines each, matched or not, every line issue kind, blank rows, CRLF or LF) through the real `validateStatement`: the replicas equal the writer's stored line status, batch result and import status every time, a null declared total always has a blocking line, the reader accepts every output with every line accounted, and dropping any one line reads as 200 `LINES_UNACCOUNTED` (never a false 500); every status is seen more than 10 times. Causal RED on the fixed code: dropping the null-declared rule fails the repro test; dropping `derivedBatches` fails the control-result test; dropping `storedShapes` fails the line-status test. `statement-validation.unit.spec.ts:226` no longer accepts the null-declared MISMATCH record (it throws; the writer's real blank-declared output reads as UNVERIFIABLE). |
| AC-IMP-02-04 (round 7 supertest) | `apps/api/src/carrier-statements/statement-validation.supertest.spec.ts` | Written, type-checked with a temporary tsconfig, run in CI: the round 6 repro in the database, a MATCHED batch whose line COD was changed, and an ERROR (extra cell) line restated WARNING with the header counts moved, each 500 INTERNAL_ERROR; the emptied (`[]`) WARNING line now 500 instead of `LINES_UNACCOUNTED`. |
| AC-IMP-02-04 (round 8 fix, round 7 finding) | `apps/api/src/carrier-statements/statement-validation-replay.unit.spec.ts` | RED at `94564d06` (the exact repro: one BLOCKED line whose only issue is `REQUIRED` on `waybill`, UNVERIFIABLE, `declared_cod_total_vnd` set to null, and the fee variant, both read as 200). GREEN after the replay: `StoredValidationError`, plus every coupling C1-C15 broken in both directions (a NULL value without its issue, an issue with the value kept, a lower-case waybill, an untrimmed source order id, `EXTRA_COLUMNS` or `BATCH_TOTAL_INCONSISTENT` or `DUPLICATE_WAYBILL` on a first line, a duplicate's issue removed or its waybill changed, an issue repeated or with an extra key). Causal RED on the fixed code: with `replayStored` disabled, 4 of 4 tests fail (the repro, 5 coupling cases, the lost-line rules and the property at seed 1 `line.reported_on`). With `lostLines` disabled, the lost-line test and the property fail (a header `line_count` + 1 read as D3). |
| AC-IMP-02-04 (round 8 property) | same | 300 real writer outputs x 25 single-field changes (header status and counts, every batch record field, every stored line column, issues added, removed, reordered, re-severitied, `[]`, NULL). Each changed state is accepted exactly when the real writer, run on the input `replayInput` builds from it, reproduces it field for field (no false 200, no false 500), and no change reads as D3. A local sweep of 1 500 files (37 500 changes, `IMP02_SEEDS=1500`) also passes. Losing any random subset of lines stays 200 `LINES_UNACCOUNTED`. Every change kind is seen failing, and over 100 changes are writer outputs (row gaps, a new date, weight or order id). |
| AC-IMP-02-03 (round 8) | `apps/api/src/carrier-statements/statement-validation.unit.spec.ts`, `statement-validation-replay.unit.spec.ts` | A stored reference without its batch record, a per-batch count other than the stored lines and a record without lines are now 500 (no loss of lines explains them), not `LINES_UNACCOUNTED`. Losing row 1, 2 or 3 of a three-line file is D3. More lines stored than declared, a declared line no lost status explains and a stored sum above its batch total are 500. |
| AC-IMP-02-04 (round 8 supertest) | `apps/api/src/carrier-statements/statement-validation.supertest.spec.ts` | Written, type-checked with a temporary tsconfig, run in CI: the round 7 repro in the database (a blank waybill, the stored record's declared COD total set to null) → 500, and `batches: []` with a stored line now 500. The line read's SQL (`to_char`, `isfinite`, `::text`) runs only there. |
| AC-IMP-02-01, 02, 03, 05 | `apps/api/src/carrier-statements/statement-validation.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. Round 3 adds both reported cases (a line status set to `BOGUS`, header `line_count: -1`) → 500 INTERNAL_ERROR. Round 5 replaces the round 3 and 4 cases the database CHECK constraints refuse (see the round 5 supertest row). |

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
- Round 5 (Codex, `402cb544`): CHANGES_REQUIRED, one P1, fixed by holding every stored value to the writer's exact domain:
  1. Stored batch references (batch record and per-batch line rows) were only checked to be non-empty strings, so `bad ref` on both read as promotable. Fix: they must match the writer's format (`statement-lines.ts:33`, 1 to 64 ASCII characters, letter or digit first), else 500 (D6).
  Same class, swept: every string and number in the D6 table now carries its domain from the writer's source (new "Writer rule source" column): line counts at most 49 999 (`imports.parser.ts:3`), `revision` and row numbers within INT4, batch totals within `line_count` line amounts (six per fee total), MISMATCH only when the totals differ, issue (code, field) pairs exactly as the writer emits them with one issue per line, and group line counts within the lines of that severity. The round 3 and 4 supertest cases the database CHECK constraints refuse were replaced by database-allowed ones.
- Round 6 (Codex, `c1153762`): CHANGES_REQUIRED, one P1, fixed by closing the class (seventh round of "the reader accepts a state the writer can never produce"):
  1. A batch record with `declared_cod_total_vnd: null` and `control_status: MISMATCH` read as 200 `BATCH_MISMATCH`, but the writer records a missing declared total as a blocking REQUIRED issue and makes that batch UNVERIFIABLE before comparing totals; the unit test at `statement-validation.unit.spec.ts:226` accepted it. Fix: every derived stored value is re-derived with the writer's own rules and must be equal, else 500 (D6 "Derived values"): `statement-validation-derive.ts` replicates `statement-lines.ts` (not exported, outside this Work Item's paths) with source lines; batch records are checked by `writerControlStatus` (null declared total ⇒ UNVERIFIABLE), and against their complete stored lines (blocking line ⇒ UNVERIFIABLE, totals = line sums, status = derived); each line's status against its own issues through a new shape query (`writerLineStatus`); the import status through `writerImportStatus`; line amounts, fee totals and amount NULLs through three new tally counts; a stored `[]` issues value is malformed. The wrong unit test now expects 500. New D6 rows for each.
- Round 7 (Codex, `94564d06`): CHANGES_REQUIRED, one P1, fixed by replaying the import through the writer (eighth round of "the reader accepts a state the writer can never produce"):
  1. A null `declared_cod_total_vnd` on a batch that is UNVERIFIABLE for another reason (`REQUIRED` on `waybill`) read as 200, but the writer stores a null declared total only with `REQUIRED` or `INVALID_AMOUNT` on `batch_total_cod_vnd` on the batch's first line. Fix: every value-issue coupling the writer creates is listed (D6 coupling table C1-C15). All of them are enforced both ways by replaying the stored lines through `validateStatement` itself and requiring equality, line by line, record by record and header (D6 "Replay through the writer"). The SQL aggregates are pinned to the stored lines. D3 is narrowed to states that lost lines explain: a missing batch record or more stored lines than declared are 500. The mutation property shows that a changed state is accepted exactly when the writer produces it.
- Round 8: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Only carrier statements have a report; source order and bank imports come with their own slices. The issue groups list only the first 5 rows each; paging the issue lines is A2. The tally and grouping read every line of the import (at most 50 000) on each request; round 8 also reads every line's derived columns and re-runs the writer on them (linear in the lines, like the import itself). The HTTP + PostgreSQL suite was not executed locally.
