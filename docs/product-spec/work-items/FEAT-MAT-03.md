# FEAT-MAT-03 — Link or unlink a carrier statement line to a shipment by hand, with reason and audit

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-03` |
| Feature ID | `FEAT-MAT-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 96, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`reconciliation:run_review_audit`, `RbacService.lockAndAuthorizeActor`), the carrier-account read rule (`FEAT-CAR-02`), the order scope rule (`FEAT-SRC-01`), staged statement lines (`FEAT-IMP-04`) and the foundation `shipments` table. Does not depend on the unmerged FEAT-MAT-01 branch. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong manual link attaches one parcel's carrier charge or COD to another; a link across shops or accounts leaks or corrupts settlement data; an unaudited change cannot be explained to the shop. |
| Allowed paths | Slice B: `apps/web/src/features/manual-match/**`, `apps/web/src/app/reconciliation/imports/[id]/match-queue/**`, `apps/web/src/tests/manual-match.test.ts`, `apps/web/e2e/manual-match.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/manual-matching/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1320-manual-line-match.txt`, `apps/api/test-manifest/1321-manual-match-queue.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204220000_feat_mat_03_manual_line_matches/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-mat-03-b-manual-match-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `06e16fc9a`. A2: `.worktrees/mat03a2`. |
| Pull Request | A1 #812 (merged), A2 merged. Slice B pending, proposed title `[FEAT-MAT-03] Slice B: manual match queue UI (/reconciliation/imports/[id]/match-queue)`. |

## Business outcome

When the automatic rules cannot tie a carrier statement line to a parcel (a mistyped waybill, a reissued code), finance staff link the line to the right shipment by hand and say why; a wrong link is undone with its own reason. Every change records who, when and why, so the shop can explain each charge later. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Glossary, Waybill](../docs/00-control/GLOSSARY.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MAT-03 Manual match queue: link/unlink with reason and audit. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-03: one waybill has exactly one processing status, so a line holds at most one active link. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner and Finance roles; `reconciliation:run_review_audit` (OWNER, ACCOUNTANT, FINANCE). |
| [Vertical slice plan, Slice 8](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Exact matching/manual queue. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical error envelope with `meta.correlation_id`. |
| [FEAT-IMP-04](FEAT-IMP-04.md) | Staged lines with status VALID/WARNING/ERROR in STAGED or BLOCKED imports. |

## Preconditions and dependencies

`carrier_statement_imports` and `carrier_statement_import_lines` (FEAT-IMP-04) and `shipments` exist on main. Automatic matching results are not stored yet (FEAT-MAT-01 A2), so A1 stores manual links in their own table and changes no existing row.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the two writes.** `POST /api/v1/carrier-statement-lines/{line_id}/matches` `{shipment_id, reason}` links; `POST /api/v1/carrier-statement-line-matches/{match_id}/unlink` `{reason}` unlinks. The queue read (lines without a match, with filters) is Slice A2; the screen is Slice B.
2. **D2 — Permission.** `reconciliation:run_review_audit` (no new permission). `SessionGuard` and `PermissionsGuard` run first; a session without its own shop gets 403 before the path or body is read; then the path id, then the body is validated.
3. **D3 — Scope.** The line must belong to the session shop and its import's carrier account must pass the carrier-account read rule (`accountScope`). The shipment must belong to the shop and the same carrier account, and pass the order write rule: the system Owner is unscoped; anyone else needs the shipment's branch and warehouse in their grants, and tenant-wide search does not grant a write. A missing, foreign or out-of-scope line or match is the same 404 `RESOURCE_NOT_FOUND`; a missing, foreign, other-account or out-of-scope shipment is the same 400 `shipment_id NOT_FOUND`. Unlink applies the same line and shipment checks.
4. **D4 — Matchable lines.** Only lines of a STAGED import that are not ERROR (VALID or WARNING) can be linked; otherwise 409 `LINE_NOT_MATCHABLE`. A BLOCKED import is never evidence.
5. **D5 — Reason.** Required on both writes: a string, NFC-normalized and trimmed, 3–500 code points, no control characters other than tab and line breaks, no lone surrogates. "Control character" is every `\p{Cc}` (C0, DEL and C1 U+0080–U+009F, the repo convention); tab, LF and CR are the only exceptions, so CRLF text is accepted and NEL (U+0085) is refused as a C1 control. Field errors name the field and a code, never the value. The reason is stored on the match row, never in the audit row or a log.
6. **D6 — One active link per line.** A partial unique index allows one LINKED row per line. Linking the shipment the line is already linked to returns the stored link with 200 (replay); another shipment is 409 `LINE_ALREADY_LINKED` until the line is unlinked. Unlinking keeps the row as UNLINKED history; unlinking it again returns the stored unlink with 200. Relinking creates a new row.
7. **D7 — Transaction.** Each attempt is one RepeatableRead transaction: `lockAndAuthorizeActor` (user, role, role permissions `FOR UPDATE`), then the line row `FOR UPDATE`, then the active match row `FOR UPDATE`, in that order for both writes. A concurrent change aborts with a serialization error and a concurrent insert with a unique violation; both retry with a fresh snapshot, up to three attempts, then 409 `CONFLICT` (retryable). Canonical errors are never retried.
8. **D8 — HTTP.** A route-scoped reader registered in `applyBodyParsers` before the global JSON parser accepts only `application/json` (optional `charset=utf-8`), valid UTF-8, no duplicate top-level key and at most 16 KiB (decimal `Content-Length`). It never answers itself: anything else is recorded on the request (body headers dropped, `req.body` cleared and an oversized body drained unread, so the global parser neither reads nor judges it) and the controller answers the canonical 400/413 after the guards, the shop check and the path id (D2). It also replaces an undecodable path id (`%FF`) with a fixed unknown value so the request gets the canonical 404 after the guards, not Express's 400. Errors go through the merged FEAT-IMP-04 catch-all filter; answers are written with `res.end` and `Cache-Control: private, no-store` (no ETag).
9. **D9 — Data and audit.** New table `carrier_statement_line_matches` (status LINKED/UNLINKED, link and unlink reason, actor and time). Composite foreign keys `(line_id, merchant_id)` and `(shipment_id, merchant_id)` keep a row inside one shop (two new composite unique keys back them); CHECKs close the status list and require unlink data exactly on UNLINKED rows. One `AuditLog` row per change in the same transaction, holding only ids and status; the correlation id is recorded only when it is a UUID.

### Slice A2 decisions (2026-12-04)

10. **D10 — A2 is the queue read.** `GET /api/v1/carrier-statements/imports/{import_id}/match-queue` lists the lines of one import that a person can match by hand (D4: VALID or WARNING lines of a STAGED import), in row order. `state=OPEN` (default) is the work list: lines whose automatic waybill result (`waybill_match_results`, FEAT-MAT-01/-02) is not MATCHED (NO_MATCH, AMBIGUOUS, or no result yet) and that hold no active manual link. `state=LINKED` lists the lines holding an active manual link, whatever their automatic result, so a wrong link can be found and undone. Page size 1–100 (default 50); `next_cursor` is the FEAT-IMP-04 A2 opaque cursor bound to the shop, the import and the state, keyed on the row number. Every parameter appears at most once; an unknown or repeated parameter, another state or a cursor of another listing is 400 naming only the field (the FEAT-IMP-04 A2 query reader is reused).
11. **D11 — Permission and snapshot.** `reconciliation:run_review_audit`, as the writes. Guards first, then the shop check, the path id and a refused body (D13), then one RepeatableRead snapshot with ordinary reads (no `FOR UPDATE`): the session, user and role are re-read with the shop bound in every query (`readStatementActorPermissions`), the permission is checked (403), then the query string, then the import under the carrier-account read rule (`accountScope`). Missing, malformed, foreign and out-of-account-scope imports are the same 404 `RESOURCE_NOT_FOUND`; a BLOCKED import is 409 `IMPORT_NOT_STAGED` (FEAT-MAT-01 vocabulary). No audit row: the read changes nothing.
12. **D12 — Item.** Line id, row number, line status, waybill, source order id, batch reference and reported date; the automatic result as `{status, reason}` or null when matching has not run; the active link as `{id, shipment_id, shipment_in_scope, link_reason, linked_by, linked_at}` or null. The linked shipment's id is shown only when it passes the merged order read rule for the caller (`orderScopes`, `orderOrigins`, `orderInScope`); otherwise `shipment_id` is null and `shipment_in_scope` false, so the queue never reveals a shipment the caller cannot open. No money field is returned.
13. **D13 — HTTP.** The read takes no body. A route-scoped guard registered in `applyBodyParsers` before the global JSON parser rewrites an undecodable import id (`%FF`) to a fixed unknown value and, for a GET or HEAD carrying a body (any transfer coding or a non-zero decimal Content-Length), drains it unread, drops the body headers and records the refusal; the controller answers 400 `VALIDATION_ERROR` (`body`/`NOT_ALLOWED`) only after the guards, the shop check and the path id, as D8 does for the writes. Answers are written with `res.end` and `Cache-Control: private, no-store` (no ETag); errors go through the FEAT-IMP-04 filter.

## Author boundary and scope

In scope: the two POST operations, table and migration, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

In scope for A2: the queue read (D10–D13), OpenAPI and generated types, unit and HTTP + PostgreSQL tests. No migration.

Out of scope: the screen (B), filters beyond the state (by batch, waybill text or automatic reason: later, with the screen), counts of open lines, automatic matching and processing status (FEAT-MAT-01, -02, -04), effects on COD or fee audit (FEAT-AUD-*), bulk linking.

## Business rules and edge cases

- The tenant comes only from the session; a body with `merchant_id` or any other unknown key is rejected.
- A shipment may be linked from several lines (a carrier's duplicate deduction is audit evidence, not a match error).
- Shipments cannot be deleted while a match row references them (`ON DELETE NO ACTION`); deleting the shop removes everything.

## API, event and data impact

New operations `linkStatementLine` and `unlinkStatementLineMatch`, schemas `CarrierStatementLineLinkInput`, `CarrierStatementLineUnlinkInput`, `CarrierStatementLineMatch`, `CarrierStatementLineMatchResponse`; generated types exported from `@shipde/contracts`. New table `carrier_statement_line_matches`; new unique indexes `shipments(id, merchant_id)` and `carrier_statement_import_lines(id, merchant_id)`. No event and no change to an existing operation. A2: new operation `listManualMatchQueue`, schemas `ManualMatchQueueItem`, `ManualMatchQueuePage`, `ManualMatchQueueResponse`; no table or migration.

## WHERE (key files)

- `apps/api/src/manual-matching/manual-match.controller.ts:54` — routes, guards, shop check, no-ETag answers (D1, D2, D8).
- `apps/api/src/manual-matching/manual-match-input.ts:74` — strict bodies and reason rule (D5).
- `apps/api/src/manual-matching/manual-match-rules.ts:19` — matchable line, one active link, write scope (D3, D4, D6).
- `apps/api/src/manual-matching/manual-match.service.ts:41` — link and unlink (D6, D9).
- `apps/api/src/manual-matching/manual-match.service.ts:113` — RepeatableRead attempt loop (D7).
- `apps/api/src/manual-matching/manual-match.service.ts:151` — line lock and account scope (D3).
- `apps/api/src/manual-matching/manual-match-http.ts:80` — body reader, recorded refusal and path rewrite (D8).
- `prisma/migrations/20261204220000_feat_mat_03_manual_line_matches/migration.sql:37` — one LINKED row per line (D6).
- `apps/api/src/manual-matching/manual-queue.service.ts:31` — OPEN and LINKED predicates (D10).
- `apps/api/src/manual-matching/manual-queue.service.ts:47` — snapshot read: actor, permission, query, import, page (D11).
- `apps/api/src/manual-matching/manual-queue.service.ts:132` — linked shipments under the order read rule (D12).
- `apps/api/src/manual-matching/manual-queue-view.ts:27` — closed item shape and shipment masking (D12).
- `apps/api/src/manual-matching/manual-queue-guard.ts:68` — path rewrite and recorded body refusal (D13).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-03-01 | A1. A warehouse-scoped accountant links a VALID line of a STAGED import to a shipment in scope, then repeats it. | 201 LINKED with reason, actor and time; one audit row with ids only; the repeat is 200 with the same link and no new row. | integration, HTTP + PostgreSQL |
| AC-MAT-03-02 | A1. The linked line is linked to another shipment, unlinked twice, then relinked. | 409 LINE_ALREADY_LINKED; unlink 200 UNLINKED with reason; the repeat returns the stored unlink; relink 201; history and audit trail kept. | unit + integration |
| AC-MAT-03-03 | A1. A line of a BLOCKED import or an ERROR line; a shipment of another account or unknown; a missing, short or invalid reason; malformed, duplicate-key or oversized JSON; a bad path id. | 409 LINE_NOT_MATCHABLE; the same 400 shipment_id NOT_FOUND; 400 naming fields only; 413; 404; nothing written. | unit + integration |
| AC-MAT-03-04 | A1. The scoped accountant links a shipment of an ungranted warehouse; another shop's owner links or unlinks this shop's line or match. | 400 shipment_id NOT_FOUND; 404 identical to an unknown id; nothing written in either shop. | unit + integration |
| AC-MAT-03-05 | A1. No session, a role without the permission (with a bad path and body), a revoked session. | 401 UNAUTHENTICATED; 403 FORBIDDEN before validation; 401 SESSION_INVALID with next_action LOGIN. | integration |
| AC-MAT-03-06 | A1. Two links of one line to different shipments at once; a write that keeps racing. | Exactly one LINKED row; the other request is 409; after three attempts a retryable 409 CONFLICT. | unit + integration |
| AC-MAT-03-07 | A2. A scoped accountant reads the OPEN queue of a STAGED import holding VALID, WARNING and ERROR lines, automatic MATCHED, NO_MATCH, AMBIGUOUS and missing results, and one linked line; then the LINKED queue; then pages with `limit=1`. | OPEN lists only the unmatched, unlinked VALID/WARNING lines in row order with their automatic result; LINKED lists the linked line with its link; the cursor walks every page once and ends with null. | unit + integration |
| AC-MAT-03-08 | A2. An unknown, repeated or bad `state`/`limit`/`cursor`, a cursor of the other state, a body on the GET; a BLOCKED import; a missing, malformed, foreign or out-of-account-scope import. | 400 naming the field only; 409 IMPORT_NOT_STAGED; the same 404 for every unknown import. | unit + integration |
| AC-MAT-03-09 | A2. No session; a role without the permission sending a body and a bad id; a reader whose order scope excludes the linked shipment. | 401; 403 before any validation; the link is listed with `shipment_id` null and `shipment_in_scope` false. | unit + integration |
| AC-MAT-03-10 | B. Accountant opens `/reconciliation/imports/[id]/match-queue`, links an OPEN line with reason, switches to LINKED, unlinks with reason, and handles `409 IMPORT_NOT_STAGED` and `401` safely. | OPEN and LINKED tabs switch cleanly, link/unlink enforce D5 reason rules and refresh the queue, masked out-of-scope shipments hide `shipment_id`, AxeBuilder 0 violations, safe 409/401 recovery without raw server text. | `apps/web/src/tests/manual-match.test.ts` + `apps/web/e2e/manual-match.interactions.spec.ts` |

## UI states

Slice B adds `/reconciliation/imports/[id]/match-queue` inside `SessionScreen` covering loading, OPEN and LINKED queue tabs, cursor pagination, link and unlink inline forms with D5 reason validation, masked out-of-scope shipment display, `409 IMPORT_NOT_STAGED` / `LINE_ALREADY_LINKED` / `LINE_NOT_MATCHABLE`, forbidden (`403`), not-found (`404`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Link and unlink (merged #812) | Table, two writes, contract, AC-01…06. |
| A2 — Queue read (merged) | OPEN and LINKED queues of one import with paging, the automatic result and the active link per line (D10–D13, AC-07…09). |
| B — Screen (this branch) | Manual match queue UI at `/reconciliation/imports/[id]/match-queue`; AC-MAT-03-10. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D10–D13 and the A2 matrix.
- [x] T06 — Implement the queue read, contract and tests; unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the routes, the grant re-read under lock in the write transaction; cross-tenant negative tests.
- [x] No audit row and no log line carries the reason or another submitted value; errors echo nothing.
- [x] No money field is written or returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/manual-matching/manual-match.unit.spec.ts src/manual-matching/manual-match-http.unit.spec.ts` (A1) and `bun test ./src/manual-matching/manual-queue.unit.spec.ts ./src/manual-matching/manual-queue-http.unit.spec.ts` (A2).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-03-04 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | RED with `tenantWide: false` removed from `shipmentWritable`: a tenant-wide reader could link a shipment of an ungranted warehouse. GREEN: pass. |
| AC-MAT-03-02 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | RED with the shipment comparison removed from `linkDecision`: a linked line accepted another shipment as a replay. GREEN: pass. |
| AC-MAT-03-03 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | Round 1 fix (D5). RED on the old `[\u0000-\u0008\u000b-\u001f\u007f]` rule: a CRLF reason got 400 `INVALID_CONTENT`, and C1 controls U+0080/0085/0090/009B/009F were accepted. GREEN with `(?![\t\n\r])\p{Cc}`: CR, CRLF and tab pass; C0, DEL and C1 are refused. |
| AC-MAT-03-02…06 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | GREEN: 6 of 6 pass. |
| AC-MAT-03-05 | `apps/api/src/manual-matching/manual-match-http.unit.spec.ts` | Round 2 fix (D2, D8). Real `applyBodyParsers` chain, real controller and filter, stand-in guards and service. RED on the old reader: a role without the permission, a shop-less session and no session sending `{`, a duplicate key or 20 KB got 400/413 `VALIDATION_ERROR` instead of 403/401, and `%FF` with `{` got 400 instead of 404. GREEN: 2 of 2 pass (401/403, then 404, then the canonical 400/413). |
| AC-MAT-03-01…06 | `apps/api/src/manual-matching/manual-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1320-manual-line-match.txt` for the isolated gate. |
| AC-MAT-03-09 | `apps/api/src/manual-matching/manual-queue.unit.spec.ts` | A2. RED with the visibility check removed from `queueItem` (`inScope = shipment_id !== null`): the LINKED page named a shipment outside the reader's warehouse scope (2 rows fail). GREEN: 7 of 7 pass. |
| AC-MAT-03-08, -09 | `apps/api/src/manual-matching/manual-queue-http.unit.spec.ts` | A2. Real `applyBodyParsers` chain and controller, stand-in guards and service. RED with `registerManualQueueGuard` unregistered: `%FF` got Express's 400 instead of 401/403/404 and a GET body was not refused (2 of 3 fail). GREEN: 3 of 3 pass. |
| AC-MAT-03-07…09 | `apps/api/src/manual-matching/manual-queue.supertest.spec.ts` | A2. Written and type-checked (`tsconfig.spec.json`), not run locally (no database by rule). Listed in `apps/api/test-manifest/1321-manual-match-queue.txt` for the isolated gate. |
| AC-MAT-03-10 | `apps/web/e2e/manual-match.interactions.spec.ts` | RED on `1bc34ce52`: 1 of 8 focused Chromium runs reported the canceled OPEN queue read as a network failure. GREEN: 15 of 15 Chromium checks. The keyboard test holds that read, verifies Chromium reports `net::ERR_ABORTED` on ArrowRight, and checks focus, tab selection, and the final OPEN queue. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MAT-03 --file docs/product-spec/work-items/FEAT-MAT-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/manual-matching/manual-match.unit.spec.ts src/manual-matching/manual-match-http.unit.spec.ts src/manual-matching/manual-match.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review record:

- Round 1 (claude-hunter, head `84537b9d`): CHANGES_REQUIRED. P1: the reason rule accepted C1 controls and refused CR/CRLF. Fixed: every `\p{Cc}` except tab, LF and CR is refused (D5). P2: `unlinked_at` used the app clock against the DB-default `linked_at`. Fixed: the unlink sets `unlinked_at = GREATEST(clock_timestamp(), linked_at)` in the same UPDATE, so the CHECK cannot fail on clock skew.
- Round 2 (Codex, head `ce132f3b`): CHANGES_REQUIRED. P1: the route-scoped reader answered malformed JSON with 400 before the guards, so a role without `reconciliation:run_review_audit` got 400 instead of 403 (D2, AC-MAT-03-05). Fixed: the reader records the 400/413 on the request, drops the body headers and clears `req.body`, and passes on; the controller answers it after the guards, the shop check and the path id (D8).
- Round 3: pending.
- Slice A2: independent Claude subagent review pending.

## Residual limitations

The HTTP + PostgreSQL suite and the migration were not executed locally. A1 links lines by id; A2 supplies the queue those ids come from. The A2 HTTP + PostgreSQL suite was not executed locally either. Catch-all error logs reuse the FEAT-IMP-04 filter, whose log message names the statement import.

### Follow-up receipt (2026-12-08)

- `2026-12-08` (PR #1303): Added WAI-ARIA roving `tabIndex` and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation to `ManualMatchQueuePanel.tsx` queue mode tabs with Chromium Playwright coverage.
- `2026-12-08` (`fix/feat-mat-03-bind-session-token`): Bound `fetchManualMatchQueue`, `linkStatementLine`, and `unlinkStatementLineMatch` to the active `SessionScreen` token instead of re-reading `localStorage` on each call, with Chromium Playwright cross-tab token regression coverage.
