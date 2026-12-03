# FEAT-MAT-03 — Link or unlink a carrier statement line to a shipment by hand, with reason and audit

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-03` |
| Feature ID | `FEAT-MAT-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 96, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions and RBAC (`reconciliation:run_review_audit`, `RbacService.lockAndAuthorizeActor`), the carrier-account read rule (`FEAT-CAR-02`), the order scope rule (`FEAT-SRC-01`), staged statement lines (`FEAT-IMP-04`) and the foundation `shipments` table. Does not depend on the unmerged FEAT-MAT-01 branch. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong manual link attaches one parcel's carrier charge or COD to another; a link across shops or accounts leaks or corrupts settlement data; an unaudited change cannot be explained to the shop. |
| Allowed paths | `apps/api/src/manual-matching/**`, one import line in `apps/api/src/app.module.ts`, the body reader registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1320-manual-line-match.txt`, `prisma/schema.prisma` (one model, two composite unique keys and their back-relations), `prisma/migrations/20261204220000_feat_mat_03_manual_line_matches/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mat-03-a1` |
| Implementation checkout | `.worktrees/mat03` from main `68f2e76d` |
| Pull Request | Pending. Proposed title `[FEAT-MAT-03] Slice A1: link or unlink a carrier statement line to a shipment with reason and audit`. |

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

## Author boundary and scope

In scope: the two POST operations, table and migration, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: the queue read and filters (A2), the screen (B), automatic matching and processing status (FEAT-MAT-01, -02, -04), effects on COD or fee audit (FEAT-AUD-*), bulk linking.

## Business rules and edge cases

- The tenant comes only from the session; a body with `merchant_id` or any other unknown key is rejected.
- A shipment may be linked from several lines (a carrier's duplicate deduction is audit evidence, not a match error).
- Shipments cannot be deleted while a match row references them (`ON DELETE NO ACTION`); deleting the shop removes everything.

## API, event and data impact

New operations `linkStatementLine` and `unlinkStatementLineMatch`, schemas `CarrierStatementLineLinkInput`, `CarrierStatementLineUnlinkInput`, `CarrierStatementLineMatch`, `CarrierStatementLineMatchResponse`; generated types exported from `@shipde/contracts`. New table `carrier_statement_line_matches`; new unique indexes `shipments(id, merchant_id)` and `carrier_statement_import_lines(id, merchant_id)`. No event and no change to an existing operation.

## WHERE (key files)

- `apps/api/src/manual-matching/manual-match.controller.ts:54` — routes, guards, shop check, no-ETag answers (D1, D2, D8).
- `apps/api/src/manual-matching/manual-match-input.ts:74` — strict bodies and reason rule (D5).
- `apps/api/src/manual-matching/manual-match-rules.ts:19` — matchable line, one active link, write scope (D3, D4, D6).
- `apps/api/src/manual-matching/manual-match.service.ts:41` — link and unlink (D6, D9).
- `apps/api/src/manual-matching/manual-match.service.ts:113` — RepeatableRead attempt loop (D7).
- `apps/api/src/manual-matching/manual-match.service.ts:151` — line lock and account scope (D3).
- `apps/api/src/manual-matching/manual-match-http.ts:80` — body reader, recorded refusal and path rewrite (D8).
- `prisma/migrations/20261204220000_feat_mat_03_manual_line_matches/migration.sql:37` — one LINKED row per line (D6).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-03-01 | A1. A warehouse-scoped accountant links a VALID line of a STAGED import to a shipment in scope, then repeats it. | 201 LINKED with reason, actor and time; one audit row with ids only; the repeat is 200 with the same link and no new row. | integration, HTTP + PostgreSQL |
| AC-MAT-03-02 | A1. The linked line is linked to another shipment, unlinked twice, then relinked. | 409 LINE_ALREADY_LINKED; unlink 200 UNLINKED with reason; the repeat returns the stored unlink; relink 201; history and audit trail kept. | unit + integration |
| AC-MAT-03-03 | A1. A line of a BLOCKED import or an ERROR line; a shipment of another account or unknown; a missing, short or invalid reason; malformed, duplicate-key or oversized JSON; a bad path id. | 409 LINE_NOT_MATCHABLE; the same 400 shipment_id NOT_FOUND; 400 naming fields only; 413; 404; nothing written. | unit + integration |
| AC-MAT-03-04 | A1. The scoped accountant links a shipment of an ungranted warehouse; another shop's owner links or unlinks this shop's line or match. | 400 shipment_id NOT_FOUND; 404 identical to an unknown id; nothing written in either shop. | unit + integration |
| AC-MAT-03-05 | A1. No session, a role without the permission (with a bad path and body), a revoked session. | 401 UNAUTHENTICATED; 403 FORBIDDEN before validation; 401 SESSION_INVALID with next_action LOGIN. | integration |
| AC-MAT-03-06 | A1. Two links of one line to different shipments at once; a write that keeps racing. | Exactly one LINKED row; the other request is 409; after three attempts a retryable 409 CONFLICT. | unit + integration |

## UI states

No UI in A1. Slice B adds the manual queue screen (empty, loading, linked, unlinked, conflict, forbidden, session expired).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Link and unlink (this branch) | Table, two writes, contract, AC-01…06. About 600 production lines including the migration and OpenAPI. |
| A2 — Queue read | Lines of an import without an active link, filters and paging, the active link per line. |
| B — Screen | Manual match queue on the reconciliation screens. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the routes, the grant re-read under lock in the write transaction; cross-tenant negative tests.
- [x] No audit row and no log line carries the reason or another submitted value; errors echo nothing.
- [x] No money field is written or returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/manual-matching/manual-match.unit.spec.ts src/manual-matching/manual-match-http.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-03-04 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | RED with `tenantWide: false` removed from `shipmentWritable`: a tenant-wide reader could link a shipment of an ungranted warehouse. GREEN: pass. |
| AC-MAT-03-02 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | RED with the shipment comparison removed from `linkDecision`: a linked line accepted another shipment as a replay. GREEN: pass. |
| AC-MAT-03-03 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | Round 1 fix (D5). RED on the old `[\u0000-\u0008\u000b-\u001f\u007f]` rule: a CRLF reason got 400 `INVALID_CONTENT`, and C1 controls U+0080/0085/0090/009B/009F were accepted. GREEN with `(?![\t\n\r])\p{Cc}`: CR, CRLF and tab pass; C0, DEL and C1 are refused. |
| AC-MAT-03-02…06 | `apps/api/src/manual-matching/manual-match.unit.spec.ts` | GREEN: 6 of 6 pass. |
| AC-MAT-03-05 | `apps/api/src/manual-matching/manual-match-http.unit.spec.ts` | Round 2 fix (D2, D8). Real `applyBodyParsers` chain, real controller and filter, stand-in guards and service. RED on the old reader: a role without the permission, a shop-less session and no session sending `{`, a duplicate key or 20 KB got 400/413 `VALIDATION_ERROR` instead of 403/401, and `%FF` with `{` got 400 instead of 404. GREEN: 2 of 2 pass (401/403, then 404, then the canonical 400/413). |
| AC-MAT-03-01…06 | `apps/api/src/manual-matching/manual-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1320-manual-line-match.txt` for the isolated gate. |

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

## Residual limitations

The HTTP + PostgreSQL suite and the migration were not executed locally. The queue read is A2, so A1 links lines by id from the import's lines (FEAT-IMP-04 A2 read) or tooling. Catch-all error logs reuse the FEAT-IMP-04 filter, whose log message names the statement import.
