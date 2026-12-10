# FEAT-BNK-01 — Exact-reference match of bank receipts to carrier settlement batches

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BNK-01` |
| Feature ID | `FEAT-BNK-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 111, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on the PASSed, unmerged `FEAT-IMP-05` A1 (`feat/feat-imp-05-a1` at `2196ca50`, bank statement lines) merged with main `539302b1`, which carries the merged `FEAT-IMP-04` A1 carrier statement batches (#783). Does not use the unmerged `FEAT-BAT-01` settlement periods (no batch entity there). Uses merged sessions and RBAC (`FEAT-RBAC-01`) and the carrier account scope filter (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Plan + Slice A2, 2026-12-04); `MIMI` (Slice B exact-reference match run, link list & unlink UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A bank receipt linked to the wrong batch would later prove that a carrier paid money it did not pay (BR-BNK-04), and a link to another shop's or an out-of-scope account's batch leaks settlement data. |
| Allowed paths | `apps/api/src/bank-matches/**`, one import and one module line in `apps/api/src/app.module.ts`, the route guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1060-bank-exact-match.txt`, A2: `apps/api/test-manifest/1062-bank-reference-unlink.txt`, `prisma/schema.prisma` (one model, relation lines on Merchant, CarrierAccount, CarrierStatementImport and BankStatementImportLine, and a `(id, merchant_id)` unique on BankStatementImportLine; A2: the `BankReferenceUnlink` model and its relation lines), `prisma/migrations/20261203201000_feat_bnk_01_bank_reference_matches/`, A2: `prisma/migrations/20261206150000_feat_bnk_01_bank_reference_unlinks/`, `apps/web/src/features/bank-reference-matches/**`, `apps/web/src/features/cod-ledger/SessionScreen.tsx`, `apps/web/src/components/ui/FilterBar.tsx`, `apps/web/src/app/reconciliation/bank-reference-matches/page.tsx`, `apps/web/src/tests/bank-reference-matches.test.ts`, `apps/web/e2e/bank-reference-matches.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bnk-01-b-exact-matches-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main `1a0e145da` |
| Pull Request | A1: #796 (merged). A2: merged (`feat/feat-bnk-01-a2`). B: pending, proposed title `[FEAT-BNK-01] Slice B: exact-reference bank match run, link list and approver unlink UI (/reconciliation/bank-reference-matches)` |

## Business outcome

A shop's accountant runs the exact-reference match on a staged bank statement and sees, for every inbound transaction, whether it was linked to a carrier settlement batch: linked when its transfer reference equals one batch reference exactly, ambiguous when several batches share it, or not matched. Only exact references are linked automatically (BR-BNK-01); anything looser stays for review and for the suggestion feature. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BNK-01: exact batch reference may auto-match. FEAT-BNK-02 (suggestions) and FEAT-BNK-03 (many-to-many amounts) are separate. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BNK-01: exact batch reference may auto-match; amount/date/counterparty alone is suggestion-only. |
| [UC-BNK-01](../docs/02-business/USE-CASES.md) | Actor FINANCE: exact-reference match or review suggestion → allocate amounts → validate totals → confirm. |
| [AC-BNK-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Exact-reference and suggestion states are distinguishable (the allocation half is FEAT-BNK-03). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Allocate bank receipt": Owner and Finance (`reconciliation:allocate_bank_receipt`, also held by ACCOUNTANT). |
| [Data model](../docs/04-data/schema.dbml) | `settlement_batches.external_batch_ref`, `bank_transactions.transfer_reference`, `batch_bank_allocations` (amounts, later). |
| [FEAT-IMP-05](FEAT-IMP-05.md) / [FEAT-IMP-04](FEAT-IMP-04.md) | Staged bank lines keep the transfer reference exactly; staged carrier statement lines carry `batch_ref`. |

## Preconditions and dependencies

No `settlement_batches` or `bank_transactions` table exists: promotion is FEAT-IMP-04 A3 and FEAT-IMP-05 A3, and FEAT-BAT-01 A1 adds periods only. The batches that exist are the batches of STAGED carrier statement imports (FEAT-IMP-04, merged), and the bank transactions are the lines of STAGED bank statement imports (FEAT-IMP-05, PASSed, not merged). This slice therefore stacks on FEAT-IMP-05 and reads both staged sources; when promotion lands, the link moves to the promoted rows in a follow-up.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A command on one bank import.** `POST /api/v1/bank-statements/imports/{import_id}/exact-matches` runs the match for one STAGED import of the session shop and returns 200 with the outcome; it is not run implicitly at upload, so FEAT-IMP-05's upload stays unchanged and a later carrier statement can be matched by running again.
2. **D2 — Eligible lines.** Non-ERROR, non-duplicate CREDIT lines with a transfer reference. Duplicates are matched through their original line; outbound and reference-less lines are never linked. A BLOCKED import is 409 `IMPORT_NOT_STAGED` (not retryable); nothing is written.
3. **D3 — Exact means exact.** The transfer reference must equal the batch reference character for character: no trimming, case folding, substring or token search (FEAT-IMP-05 keeps the reference as written, FEAT-IMP-04 keeps the batch reference's case). Anything looser is FEAT-BNK-02. The link's `match_kind` is `EXACT_REFERENCE`, the only value the CHECK allows, so a later suggestion kind stays distinguishable (AC-BNK-01).
4. **D4 — Batch identity.** A batch is (carrier account, batch reference) over the shop's STAGED carrier statement imports; repeated revisions of one account are one batch, and the link records the latest such import for lineage.
5. **D5 — Uniqueness.** Exactly one batch in the whole shop must carry the reference. Two or more batches (different accounts) are `AMBIGUOUS` and left for review, never auto-linked. No batch is `NO_MATCH`.
6. **D6 — Scope.** Only batches of carrier accounts inside the caller's grants (the same `accountScope` as the carrier statement import) are linked. A single batch outside the scope is reported as `NO_MATCH`, without its account or reference; the ambiguity check still counts every batch of the shop, so a narrow scope can never turn an ambiguous reference into a link.
7. **D7 — Permission.** `reconciliation:allocate_bank_receipt`. A session without its own shop gets 403 before the import id is looked at; the grant is re-read with `RbacService.lockAndAuthorizeActor` inside the write transaction before the import id is validated. A malformed, unknown or foreign import id is the same 404 `RESOURCE_NOT_FOUND`.
8. **D8 — Data and concurrency.** `bank_reference_matches` (shop, bank line, transaction id, carrier account, carrier statement import, batch reference, kind, author, time), FKs `(bank_line_id, merchant_id)` → bank lines, `(merchant_id, carrier_account_id)` → carrier accounts and `(carrier_statement_import_id, merchant_id)` → carrier statement imports, so a link can never cross shops; unique per bank line and per (shop, transaction id). The run is one READ COMMITTED transaction that first locks the shop row (`FOR NO KEY UPDATE`), the same lock both statement uploads take, so runs and uploads of one shop are serialized and every statement after the lock sees what committed while it waited. A transaction already linked is `ALREADY_MATCHED`; a residual unique collision is 409 `CONFLICT` (retryable).
9. **D9 — A link, not an allocation; masked audit.** The link carries no amount: allocation amounts, totals and confirmation are FEAT-BNK-03, so no VND is read or written here. One `AuditLog` row per run (`bank_reference_match.exact_run`) with the kind and the counts only; no transaction id, reference, batch or amount; the correlation id only when it is a UUID.
10. **D10 — Transport.** The command takes no body: a route guard registered before every reader answers any body with the canonical 400 `NOT_ALLOWED` without reading it, and rewrites an undecodable import id (`%FF`) to a fixed unknown value so the guards answer 401/403 first and the service the canonical 404. Errors reuse FEAT-IMP-05's catch-all filter. Every response is written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304).
11. **D11 — Response.** Counts for every eligible line plus the outcome of the first 100 eligible lines in row order (`outcomes_truncated`). Only `MATCHED` outcomes show their batch; an `ALREADY_MATCHED` link may point to an account outside the current caller's scope, so it is not shown.

12. **D12 — Listing.** `GET /api/v1/bank-reference-matches` takes exactly one selector: `import_id` (a bank statement import of the session shop, any status), or `carrier_account_id` together with `batch_ref` (exact, 1–64 characters). No other query key and no repeated key; otherwise 400 `VALIDATION_ERROR` naming the field. Grant `reconciliation:allocate_bank_receipt`; a session without its own shop gets 403 before the query is read. An unknown, malformed or foreign import is one identical 404 (field `import_id`); an unknown, foreign or out-of-scope account is one identical 404 (field `carrier_account_id`). Items show only links whose carrier account lies inside the caller's grants (D6): import side in bank row order, batch side oldest first, at most 200 with `has_more`. No amount. One REPEATABLE READ snapshot for the import or account check and the list (as the FEAT-BNK-03 allocation list), no lock; `Cache-Control: private, no-store`.
13. **D13 — Unlink grant.** `POST /api/v1/bank-reference-matches/{id}/unlink` needs both `reconciliation:allocate_bank_receipt` and the Finance approver grant `reconciliation:approve_rate_policy` (as FEAT-BNK-03 D12): Owner and Finance may unlink, Accountant may not. The approver may be the person who ran the match.
14. **D14 — Unlink record.** One READ COMMITTED transaction takes the shop lock first (the run's lock, so unlinks and runs of one shop are serialized), re-reads the grants and the session, then copies the link, every field kept, to a new `bank_reference_unlinks` row keyed by the link id (with the unlinker, a listed `reason_code` and a required `note`) and deletes it from `bank_reference_matches`. Unlinking an already unlinked id with the same reason code and note returns the stored unlink with 200 and writes nothing; anything else is 409 `MATCH_UNLINKED`. A foreign, unknown, malformed or out-of-scope link is one identical 404 (field `match_id`). A lost race on the key (P2002) is 409 `CONFLICT`, retryable.
15. **D15 — The run respects an unlink.** A person's unlink is final for the automatic match: a transaction with an unlink record gets the new outcome `UNLINKED` (counted in `unlinked_count`) and is never linked again by the run. Precedence: ALREADY_MATCHED, then UNLINKED, then D3–D6. Linking it again by hand is allocation (FEAT-BNK-03) or a later slice.
16. **D16 — Unlink body and audit.** Closed keys `reason_code` (`WRONG_BATCH`, `WRONG_REFERENCE`, `DUPLICATE`, `OTHER`) and `note` (NFC, 1–500 code points, not blank, no control characters). The route reader sets the body aside unread (4 KB) and rewrites an undecodable id (`%FF`) to a fixed unknown value; after the guards and the shop check the controller reads it (canonical 400 / 413, no value echoed). One audit row `bank_reference_match.unlinked` with ids and the reason code only; no transaction id, reference, batch reference or note (D9).

## Author boundary

Claude authors the plan and Slices A1 and A2. Codex reviews independently. No change to the FEAT-IMP-04 or FEAT-IMP-05 modules, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Exact-reference link (merged #796) | Table, command, contract, AC-BNK-01-01…06. Module about 416 production lines (service 211, route guard 80, pure decision 71, controller 41, module 13), migration 50, OpenAPI about 135. |
| A2 — Read links and unlink (this branch) | List a bank import's or a batch's links (D12); a Finance approver unlinks with reason and audit, and the run never relinks it (D13–D16); AC-BNK-01-07…11. |
| A3 — Promoted sources | Move links to promoted `bank_transactions` and `settlement_batches` once FEAT-IMP-05 A3 and FEAT-IMP-04 A3 merge; emit `EVT-COM-09-10` for unmatched receipts. |
| B — SCR-BATCH-01 (`/reconciliation/bank-reference-matches`, this branch) | Run body-free exact-reference matching, browse in-scope links by import or by batch, and let Finance approvers unlink mistaken links with mandatory reason and note (`AC-BNK-01-12`). |

## In scope

The table and migration, `POST /api/v1/bank-statements/imports/{import_id}/exact-matches`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

## Out of scope

Suggestions (FEAT-BNK-02), allocation amounts and confirmation (FEAT-BNK-03), short/over detection, promotion, notifications and any screen. A2 adds reading and removing links; linking an unlinked transaction again by hand stays out (D15).

## Business rules and edge cases

- The tenant comes only from the session; a link is written only from the shop's own bank line to the shop's own batch.
- `GHN-BATCH-7` does not match `ghn-batch-7`, ` GHN-BATCH-7`, `CK GHN-BATCH-7` or `GHN-BATCH-70`.
- A reference carried by two accounts' batches stays AMBIGUOUS for every caller.
- Running twice creates no second link; a later carrier statement can turn NO_MATCH into MATCHED on the next run.

## Constitution check

- [x] Every query filters by the session `merchant_id`; composite FKs keep links inside one shop.
- [x] Session, RBAC and permission guards on the route, the grant re-read in the write transaction; cross-tenant negative test.
- [x] No money is read or written (allocation is FEAT-BNK-03).
- [x] Audit carries counts only; logs carry the class name only.
- [x] No fuzzy auto-match (BR-BNK-01, UC-AUD-01 rule).

## UI states

Slice B (`/reconciliation/bank-reference-matches`) implements body-free exact-reference match trigger with 6-count summary and outcome table, exclusive selector lookup (`import_id` vs `carrier_account_id` + `batch_ref`), inline Finance-approver unlink form (`reason_code` + NFC `note`), `IMPORT_NOT_STAGED` / `MATCH_UNLINKED` conflict notices, `ForbiddenPanel` (403), `SessionScreen` (401), and retryable `ErrorPanel`.

## API, event and data impact

New table `bank_reference_matches` and a unique `(id, merchant_id)` index on `bank_statement_import_lines` (additive migration). New operation `runBankExactMatch` and schemas `BankExactMatchBatch`, `BankExactMatchOutcome`, `BankExactMatchRun`, `BankExactMatchRunResponse`, exported from `@shipde/contracts`. No outbox event or job. A2: new table `bank_reference_unlinks` (additive), operations `listBankReferenceMatches` and `unlinkBankReferenceMatch`, schemas `BankReferenceMatchLink`, `BankReferenceMatchList`, `BankReferenceMatchListResponse`, `BankReferenceUnlinkRequest`, `BankReferenceUnlink`, `BankReferenceUnlinkResponse`; `BankExactMatchOutcome` gains `UNLINKED` and `BankExactMatchRun` the required `unlinked_count`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BNK-01-01 | A1. A staged inbound transaction's reference equals one in-scope batch reference. | 200 MATCHED with the account, carrier statement import and batch reference; one `EXACT_REFERENCE` link; one masked audit row; a re-run is ALREADY_MATCHED with no second link. | unit + integration, HTTP + PostgreSQL |
| AC-BNK-01-02 | A1. The reference differs by case, spaces, extra text or a suffix; the line is outbound or has no reference. | NO_MATCH, or not eligible; no link. | unit + integration |
| AC-BNK-01-03 | A1. Two accounts' batches carry the reference. | AMBIGUOUS for every caller; no link. | unit + integration |
| AC-BNK-01-04 | A1. The only batch is outside the caller's account scope. | NO_MATCH without its account or reference; no link. | unit + integration |
| AC-BNK-01-05 | A1. No session, a role without the grant, another shop's import, a malformed or unknown id, a BLOCKED import. | 401, 403, 404, 404, 404, 409 IMPORT_NOT_STAGED; canonical envelope; nothing written. | unit + integration |
| AC-BNK-01-06 | A1. A request body, `Content-Length: 00`, an undecodable id. | Body is 400 NOT_ALLOWED unread; `00` is no body; `%FF` reaches the canonical 404. | unit + integration |
| AC-BNK-01-07 | A2. List by import. | In-scope links in bank row order with `has_more`; a foreign, unknown or malformed import is one identical 404; a missing, mixed, repeated or unknown selector is 400 naming the field. | unit |
| AC-BNK-01-08 | A2. List by batch. | Links of exactly that account and reference, oldest first; an unknown, foreign or out-of-scope account is one identical 404. | unit |
| AC-BNK-01-09 | A2. A Finance approver unlinks with a reason. | 200; the link is copied to `bank_reference_unlinks` and deleted; one masked audit row (ids and reason code, no note, transaction id or reference); the same replay is 200 with no write, a different one 409 `MATCH_UNLINKED`. | unit |
| AC-BNK-01-10 | A2. The match is run again after an unlink. | The transaction is `UNLINKED`, counted in `unlinked_count`; no new link. | unit |
| AC-BNK-01-11 | A2. Unlink by an Accountant, a shopless session; a foreign, unknown or out-of-scope link; a bad reason code, a blank note, an unknown key, an oversized body, an undecodable id. | 403, 403 before the body is read; identical 404; 400 `VALIDATION_ERROR` naming the field, 413; `%FF` reaches the canonical 404; no value echoed. | unit |
| AC-BNK-01-12 | B. Finance runs body-free exact-reference matching on `/reconciliation/bank-reference-matches`, lists links by import or batch, unlinks a mistaken link with reason and note, handles 401/403/409 safely, and passes axe WCAG 2.1 AA. | Strict decoder validates count sums and D11 batch nullability; UI sends body-free run POST, lists links, unlinks cleanly, and passes axe with zero violations. | unit (`bank-reference-matches.test.ts`) + Playwright Chromium & AxeBuilder (`bank-reference-matches.interactions.spec.ts`) |

## Task breakdown

- [x] T01 — Record D1–D11 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D12–D16 and AC-BNK-01-07…11.
- [x] T06 — A2: implement listing, unlink and the UNLINKED outcome; unit rows GREEN.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BNK-01 --file docs/product-spec/work-items/FEAT-BNK-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bank-matches/bank-matches.unit.spec.ts src/bank-matches/bank-matches.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/bank-matches/bank-matches.controller.ts:23` — route, guards, permission and the shop-session check before the import id.
- `apps/api/src/bank-matches/bank-matches.service.ts:39` — shop lock, in-transaction grant, import checks, eligible lines, links and masked audit; `batches` at line 162 (exact SQL equality over STAGED carrier statements), `accountsInScope` at line 179.
- `apps/api/src/bank-matches/exact-reference-match.ts:36` — exact, unique and in-scope decision (pure).
- `apps/api/src/bank-matches/exact-match-route-guard.ts:53` — body refusal and `%FF` rewrite.
- `prisma/migrations/20261203201000_feat_bnk_01_bank_reference_matches/migration.sql:1` — table, composite FKs, uniques, CHECK.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/bank-matches/bank-matches.unit.spec.ts` — 7 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BNK-01-03 | `apps/api/src/bank-matches/bank-matches.unit.spec.ts` | RED with the ambiguity check disabled (`found.length > 99`): a reference on two accounts is linked (AC-BNK-01-03 fails). GREEN: pass. |
| AC-BNK-01-04 | same | RED with the scope check removed: a batch outside the caller's accounts is linked (AC-BNK-01-04 fails). GREEN: pass. |
| AC-BNK-01-03 (D8 isolation) | same | RED before the round-1 fix: the run transaction was opened without `isolationLevel` (options deep-equal failed). GREEN with `Prisma.TransactionIsolationLevel.ReadCommitted`: pass. |
| AC-BNK-01-01, 02, 05, 06 | same | GREEN: exact link and masked audit, near references, 404/409 after authorization, route guard. |
| AC-BNK-01-01…06 | `apps/api/src/bank-matches/bank-matches.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Round 1 (Codex, head `94452814`): CHANGES_REQUIRED. P1: the run transaction inherited the database default isolation, while D8 requires READ COMMITTED; under REPEATABLE READ a run waiting on the shop lock could miss a batch committed by a carrier upload and record `MATCHED` where D5 requires `AMBIGUOUS`. Fix: the module's only `$transaction` passes `isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted`; the unit spec asserts the transaction options.
- Round 2: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Links point at staged lines until both promotions exist (A3). A2 lists links (at most 200 per call, no cursor) and unlinks them; the unlink history is kept in its table and the audit log but not listed, and an unlinked transaction is never linked again by the run (D15). The link has no amount, so a receipt that differs from the batch's net transfer is not flagged until FEAT-BNK-03. A reference typed with extra text by the payer never auto-links; it waits for suggestions (FEAT-BNK-02). The run holds the shop lock while it reads at most one import's lines. The HTTP + PostgreSQL suite and the migration were not executed locally. The PR diff includes FEAT-IMP-05 until that branch merges.

## Shared Prisma client (2026-12-04)

`BankMatchesModule` imports the shared `PrismaModule` (FEAT-COM-07 CI note) instead of providing its own `PrismaService`, so the app keeps one Prisma client and connection pool. No behaviour change.

## Form error verification

A rejected exact-match run or link lookup now marks the field the message is about with `aria-invalid="true"` and `aria-describedby` pointing at the `role="alert"` message, and moves focus to it (import id, or carrier account then batch_ref in batch mode). Editing the field clears the mark; server-side rejections keep the message only. The base build showed the message but left focus on the button and the field unmarked. Chromium passed all 4 bank reference interaction tests including the new one, which also asserts no request is sent; typecheck, targeted lint, format and the unit tests passed.

## Bank reference workspace follow-up (2026-12-10)

- **Decision.** Select the statement by filename and revision or the carrier account by name, using the existing scoped reads. Direct code entry preserves access when the picker cannot list the record. The match still runs only on submit. Tiles count the whole run, while status tabs and search filter the returned rows (first 100 under D11). Transaction and batch references identify the rows. Support references are available under “Chi tiết kỹ thuật”.
- **AC-BNK-01-12.** Chromium checks the first-import action, body-free run, both lookup selectors, reasoned unlink, safe failure states, filter counts and keyboard search. It checks table rows at 1440px, stacked rows at 390px and axe. The counted filter and first-import cases failed before their controls were added.

- **Batch lookup recovery.** Keep “Dùng mã khác” available after a successful account-list read, because historical accounts without an environment can be absent from the picker. The batch lookup still uses its existing server-side scope check. The bank-specific picker shows carrier, alias and environment, with numbered labels for duplicates instead of internal ID fragments. The interaction spec covers both a listed account and a historical account missing from a successful options response. The new check failed on the base because the direct-entry control was missing, and all eight bank-reference Chromium interactions passed with the fix.
