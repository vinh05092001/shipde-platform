# FEAT-AUD-05 — Keep a deduction ledger and flag deductions a carrier repeats

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-05` |
| Feature ID | `FEAT-AUD-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 102, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reads the staged carrier statement imports and lines of `FEAT-IMP-04` A1 (merged, #783) without changing them. Uses merged sessions and RBAC (`FEAT-RBAC-01`), the carrier account scope filter (`FEAT-CAR-02`) and the non-locking actor reader of `FEAT-ADR-02`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A repeated deduction is money the shop can claim back; a missed repeat loses it, a false one sends a wrong claim, and another shop's statement is confidential. |
| Allowed paths | Slice B: `apps/web/src/features/duplicate-deductions/**`, `apps/web/src/app/reconciliation/imports/[id]/duplicate-deductions/**`, `apps/web/src/tests/duplicate-deductions.test.ts`, `apps/web/e2e/duplicate-deductions.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/carrier-statements/duplicate-deduction*.ts`, `apps/api/src/carrier-statements/carrier-statements.{controller,module}.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1090-duplicate-deductions.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-aud-05-b-duplicate-deductions-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `df4f481e1`. A1: `.worktrees/aud05`. |
| Pull Request | A1 merged (`a4cc2c94c`, #803). Slice B merged (`dc4e465ca`, #1089); Slice B acceptance closure hardening on `e8cc20ada`. |

## Business outcome

An accountant opens a staged carrier statement and sees every fee the carrier deducted more than once for the same waybill: which component, how many times, the amount charged in total and the amount suspected to be repeated, and the exact statement lines behind it (row, batch, report date, amount, raw hash). The statement lines stay untouched as the ledger; a finding is a suspicion to review, never an automatic claim. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Test data](../docs/08-testing/TEST-DATA-MOCKS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-05: preserve line ledger and detect abnormal repetition. FEAT-AUD-07: zero-to-many findings per waybill, each explainable. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-01: each fee component is compared on its own. |
| [Test data](../docs/08-testing/TEST-DATA-MOCKS.md) | "Duplicate deduction" is a statement scenario the audit must detect. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner, Accountant and Finance. |
| [FEAT-IMP-04](FEAT-IMP-04.md) | D6: a waybill repeated in one batch is only a warning on import, because a duplicate deduction is audit evidence. D9: lines keep raw payload, raw hash, row number and six fee components in BIGINT. |
| [Implementation inventory](../evidence/CURRENT-IMPLEMENTATION-INVENTORY.md) | The legacy prototype check D4: same tracking code and fee type at least twice; the first is valid, later ones are duplicates. |

## Preconditions and dependencies

FEAT-IMP-04 A1 stores each statement line with its row number, raw payload and hash, normalized waybill and six fee components; nothing reads those lines yet. Audit runs (FEAT-AUD-08) and the finding store do not exist. This slice therefore computes the findings on read from the stored lines, with a rule version in every answer, and stores nothing new.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 reads, it does not store findings.** `GET /api/v1/carrier-statements/imports/{import_id}/duplicate-deductions` computes the findings of one import from its stored lines. The lines are the ledger and are never changed. Persisted, immutable findings belong to audit runs (FEAT-AUD-08); no migration.
2. **D2 — Permission and scope.** `reconciliation:run_review_audit`. A session without its own shop is 403 before the path id is read. Inside one RepeatableRead snapshot the session (ACTIVE, expiry and inactivity), the user and the grant are re-read without row locks (`readActorPermissions`), then the import by id and session shop, then its carrier account with the CAR-02 `accountScope` filter. An id that is not a UUID, an unknown id, another shop's import and an import of an account outside the caller's scope are the same `404 RESOURCE_NOT_FOUND`. A platform admin is 403.
3. **D3 — Repetition rule v1.** Within one import, a fee component charged (amount above 0) to the same waybill on more than one usable line is an abnormal repetition. The first line in row order is the expected charge; every later line is a suspected repeat and `suspected_repeat_vnd` is their sum. Repetitions across batches of the same statement count. Kind: `IDENTICAL_LINE` when every line's raw hash is equal (the whole line repeated), `SAME_AMOUNT` when the amounts are equal, otherwise `DIFFERENT_AMOUNT`. `rule_version: 1` is in every answer. Repetition across different imports is out of scope: a later revision may correct an earlier file, so comparing them needs supersede (FEAT-IMP-04 A3).
4. **D4 — Usable lines.** ERROR lines (unreliable amounts) are left out and counted in `excluded_line_count`; WARNING lines (for example `DUPLICATE_WAYBILL`) are used. BLOCKED imports are reviewed too, with `import_status` shown, because their lines are the carrier's evidence.
5. **D5 — Money.** Amounts are read as BIGINT and summed as BigInt; each one leaves as a JavaScript number only between 0 and `Number.MAX_SAFE_INTEGER`, otherwise the answer fails closed with a non-retryable 500 `INTERNAL_ERROR`.
6. **D6 — Bounds.** An import holds at most 50 000 lines (shared CSV reader limit), so the line read is bounded by the import. The answer lists the first 200 findings (by first row, then fee component order) and the first 20 lines of each; `finding_count`, `occurrence_count` and every total cover all of them, with `findings_truncated` and `entries_truncated`.
7. **D7 — Request.** No body and no query parameter. A guard registered in `applyBodyParsers` before the routes rewrites an undecodable id (`%FF`) to a fixed unknown value, so it gets the canonical 404 after the session checks instead of Express's 400, and answers a GET with a body (any transfer coding or a Content-Length that is not a decimal zero) with the canonical 400 without reading it.
8. **D8 — Errors and caching.** The FEAT-IMP-04 catch-all filter is reused unchanged (canonical envelope, `meta.correlation_id`, 401 SESSION_INVALID with `next_action: LOGIN`, class-name-only logs). The answer is written with `res.end` and `Cache-Control: private, no-store` (no ETag). A read writes no audit row.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 tables, import route or filter, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Read the repeated deductions of one import (this branch) | Pure rule, read service, path and body guard, route, contract, AC-01…03. About 330 production lines plus OpenAPI 151 and generated types. |
| A2 — Persist findings in audit runs | Store each finding with its line references and rule version in an immutable audit run (with FEAT-AUD-08); review status per finding. |
| B — SCR-AUD-01 findings view (this branch) | Repeated deductions per statement at `/reconciliation/imports/[id]/duplicate-deductions` with line ledger, filters and truncation notices; AC-AUD-05-04. |

## In scope

The read endpoint, the repetition rule, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

## Out of scope

Persisted findings, review or dispute status, repetition across imports or revisions, claims, the screen, and any change to FEAT-IMP-04 import behaviour.

## Business rules and edge cases

- The tenant comes only from the session; the path id is looked up together with the session shop.
- A zero amount is not a charge and never makes a repetition.
- The same waybill in two batches of one statement is still a repetition.
- Waybills are compared as IMP-04 normalized them (upper case); the raw line stays in the raw hash.
- A statement without repetition answers `finding_count: 0` and an empty list.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; session and grant re-read in the read snapshot; cross-tenant and out-of-scope negative tests.
- [x] Money is integer VND; out-of-range amounts fail closed.
- [x] The statement lines are not modified; each finding names its lines (lineage).
- [x] No audit or log content from the client; class-name-only error logs through the reused filter.

## UI states

Slice B adds `/reconciliation/imports/[id]/duplicate-deductions` inside `SessionScreen` covering loading, zero-repetition empty state, findings with component/kind filters and line ledger, truncation notices (`findings_truncated` and `entries_truncated`), forbidden (`403`), not-found/error (`404`/`400`/`503`), and signed-out (`401`) recovery states.

## API, event and data impact

New operation `getCarrierStatementDuplicateDeductions` and schemas `CarrierStatementDeductionEntry`, `CarrierStatementDeductionFinding`, `CarrierStatementDuplicateDeductions(Response)`; generated types exported from `@shipde/contracts`. No table, migration, outbox event, job or change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-05-01 | A1. An accountant reviews a statement where a waybill's fee components are charged on several lines. | 200 with one finding per repeated waybill and component: kind, occurrence count, charged total and suspected repeat in integer VND, and the lines (id, row, batch, report date, amount, raw hash, FIRST/REPEAT). Zero amounts never count; repetition across batches counts; no repetition gives no finding; the stored lines are unchanged. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-05-02 | A1. A statement has more than 200 findings or a repetition with more than 20 lines. | The first 200 findings and 20 lines each are listed with truncation flags; counts and totals cover everything. | unit |
| AC-AUD-05-03 | A1. No session, a role without the grant, another shop's owner, a reviewer outside the account scope, an unknown, malformed or undecodable id, a GET body, or an amount beyond the safe range. | 401, 403, the same 404 for foreign, out-of-scope, unknown and malformed ids, canonical 400 for a body, non-retryable 500 for an unsafe amount; all with meta.correlation_id. | unit + integration |
| AC-AUD-05-04 | B. Accountant opens `/reconciliation/imports/[id]/duplicate-deductions` with IDENTICAL_LINE and DIFFERENT_AMOUNT findings, filters by fee component, and handles 403/401 responses. | Renders integer VND totals, FIRST vs REPEAT line ledger with SHA-256 hashes, filters cleanly, passes AxeBuilder with 0 violations, renders safe 403 panel without raw server text, and ends session cleanly on 401. | `apps/web/src/tests/duplicate-deductions.test.ts` + `apps/web/e2e/duplicate-deductions.interactions.spec.ts` |

## Task breakdown

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement rule, service, guard, route and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-05 --file docs/product-spec/work-items/FEAT-AUD-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-statements/duplicate-deductions.unit.spec.ts src/carrier-statements/duplicate-deductions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-statements/duplicate-deductions.ts:88` — repetition rule v1, kinds, bounds and safe VND (pure).
- `apps/api/src/carrier-statements/duplicate-deductions.service.ts:36` — read snapshot: session and grant, import by shop, account scope, usable lines.
- `apps/api/src/carrier-statements/duplicate-deduction-guard.ts:45` — undecodable id rewrite and GET body refusal.
- `apps/api/src/carrier-statements/carrier-statements.controller.ts:67` — route, permission and the shop-session check before the id.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-statements/duplicate-deductions.unit.spec.ts` — 6 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-05-01 | `apps/api/src/carrier-statements/duplicate-deductions.unit.spec.ts` | RED with the zero-amount skip removed: zero charges became repetitions (3 tests fail). RED with the `IDENTICAL_LINE` kind removed: a fully repeated line was reported `SAME_AMOUNT` (1 test fails). GREEN: pass. |
| AC-AUD-05-02 | same | GREEN: 200 findings and 20 lines listed, counts and totals over all. |
| AC-AUD-05-03 | same | GREEN: unsafe amounts fail closed non-retryable; `%FF` rewritten; GET body answered 400; `Content-Length: 00` is no body. |
| AC-AUD-05-01, 03 | `apps/api/src/carrier-statements/duplicate-deductions.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-AUD-05-04 | `apps/web/src/tests/duplicate-deductions.test.ts`, `apps/web/e2e/duplicate-deductions.interactions.spec.ts` | RED observed on `e8cc20ada`: production Chromium + Axe at `390×844` failed `scrollable-region-focusable` (`impact: serious`, 2 scrollable ledger containers without `tabIndex={0}`); `decodeDuplicateDeductions`/`fetchDuplicateDeductions` accepted synthetic cross-import and count/sum/hash contradictions; invalid-UUID error Retry trapped user in infinite loading. GREEN after narrow Slice B closure fix: unit tests 3/3 pass (`tsx --test`), official UI audit (`node C:/ShipDeWorker/npm/ui-audit.mjs . HEAD`) PASS (2 changed web/ui files, 0 craft issues, 677 style-money findings / 0 violations), production Next (`next build --webpack --experimental-build-mode compile` + `generate-env` + `next start`) visually verified in headless Chrome across 9 scenarios at `1440×900` and `390×844` (normal, empty, 403, 503, 401, loading, synthetic fail-closed, filter-reset) with `overflowX=0`, `unlabeledButtons=0`, `0` Axe violations, `0` console/page errors. |

## Codex review record

- Round 1: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Findings are computed on each read and not stored, so they have no review status yet (A2). Repetitions across imports or revisions are not detected until statements can be superseded. A legitimate second charge of the same component (for example two different surcharges reported on separate lines) is shown as a suspicion; the reviewer decides. The HTTP + PostgreSQL suite was not executed locally.
