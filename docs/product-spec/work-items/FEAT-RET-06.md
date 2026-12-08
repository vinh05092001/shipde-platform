# FEAT-RET-06 — Warehouse staff open a return issue case for missing, wrong or damaged goods

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RET-06` |
| Feature ID | `FEAT-RET-06` |
| Status | `IN_PROGRESS` |
| Delivery order | 80, S06, Returns |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reuses the foundation `return_records` and `discrepancies` tables, the merged `FEAT-COM-06` return attachments and return scope rule (`apps/api/src/attachments/return-scope.ts`), sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` scopes), `lockAndAuthorizeActor` and the audit correlation rule (#787). Does not need the unmerged FEAT-RET-01…05 branches: branched from `origin/main` `68f2e76d`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, Slice B and Slice B2, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. The case and its discrepancy back a carrier claim (FEAT-CLM). A case on another shop's or warehouse's return, a case that names the wrong waybill or evidence, a duplicate case or one that can be altered later weakens or corrupts a claim. No money moves (the discrepancy amount stays 0) and no carrier is called. |
| Allowed paths | `apps/api/src/return-issues/**`, `apps/api/src/attachments/upload.supertest-support.ts` (exposes the owner token), `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts` (registration only), `apps/api/test-manifest/1280-return-issue-case.txt`, `apps/api/test-manifest/1285-return-issue-read.txt` (A2), `apps/web/src/features/return-issues/**`, `apps/web/src/app/page.tsx` (one panel on the returns tab), `apps/web/src/tests/return-issue-*.test.ts`, `apps/web/e2e/return-issue*.ts` and `apps/web/e2e/openapi-response.ts` (reads `const` and `nullable`) (B), `apps/api/test-manifest/1286-return-issue-lookup.txt` (B2), `prisma/schema.prisma` (`ReturnIssueCase`, its back-relations and the `R1_RETURN_GOODS` discrepancy type), `prisma/migrations/20261204180000_feat_ret_06_return_issue_cases/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-ret-06-b2` |
| Implementation checkout | B2: `.worktrees/ret06b2`, from `origin/main` `4784e59e`. B: `.worktrees/ret06b`, from `origin/main` `3459fa0b`. A2: `.worktrees/ret06a2`, from `origin/main` `69a06880`. A1: `.worktrees/ret06`, from `68f2e76d`. |
| Pull Request | A1 merged (#859, #881). A2 merged (#895). B merged (#942). B2 pending: proposed title `[FEAT-RET-06] Slice B2: find a return by its waybill to view and open its issue cases`. |

## Business outcome

When a received return is missing an item, holds the wrong item or arrives damaged, the warehouse operator opens an issue case for it. Ship Dễ opens one discrepancy for the parcel's shipment and freezes, in the case, the waybill and the evidence already stored for the return, so reconciliation and the carrier claim start from the same facts. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RET-01 Return receiving](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-06 Return issue case: missing/wrong/damaged goods create discrepancy evidence. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-RET-01: scan → validate → checklist → direct evidence → issue case if necessary → confirm. |
| [End-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md) | Returns step 6: create issue case if missing/wrong/damaged. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | E2E-06 Return issue: returning → expected queue → scan → damage evidence → case → claim package. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Receive return/evidence (Owner A, Warehouse A). |
| [ADR](../docs/06-architecture/ADR.md) | ADR-007 immutable evidence. |
| [FEAT-COM-06](FEAT-COM-06.md) | Return attachments (private storage, server SHA-256) and the return scope rule reused unchanged. |

## Preconditions and dependencies

A return is a `return_records` row of the shop; its `tracking_code` is the waybill and `received_at` marks it received. Evidence is the shop's active `RETURN` attachments whose entity is the return id or its waybill (FEAT-COM-06 accepts both).

## Decisions and clarification markers

D1–D7 were taken by the author (Claude) on 2026-12-03 and D8–D20 on 2026-12-04, under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 is the open command.** `POST /api/v1/returns/{return_id}/issue-cases` (operation `openReturnIssueCase`), `return_id` being the return record UUID. Listing, closing and SCR-RET-01 are later slices.
2. **D2 — The client names the issue only.** The body is exactly `{ "issue_type": "MISSING_ITEM" | "WRONG_ITEM" | "DAMAGED" }`. Any other key (waybill, shipment, evidence, actor, time, amount, scope) is 400 `UNKNOWN_FIELD`; a missing type is `REQUIRED`; any other value is `INVALID_VALUE` and is never quoted back. No free text in A1, so nothing personal reaches the case or its audit.
3. **D3 — Discrepancy evidence.** A new case opens one `discrepancies` row of the new type `R1_RETURN_GOODS` (added to `DiscrepancyTypeEnum`; D1–D7 stay statement-only) with `amount` 0 and status `OPEN`, the shipment and waybill of the return, the return's warehouse (else the shipment's) and the shipment's branch, and `evidence_files` set to the evidence attachment ids. Evidence is filtered by COM-06's per-attachment scope rule (BR-COM06-05) inside the query: an attachment whose own warehouse or branch is outside the actor's grants (by id or code; `*` sees all) is neither snapshotted, returned nor counted. The case row snapshots the same ids, oldest first. The server reads the waybill, evidence, actor and time; none comes from the client. The return must be received (409 `RETURN_NOT_RECEIVED`), have a waybill (409 `WAYBILL_MISSING`) and at least one active evidence attachment the actor may see (409 `EVIDENCE_REQUIRED`): a case without evidence cannot back a claim.
4. **D4 — One case per return and issue type.** `return_issue_cases` has a unique (`return_record_id`, `issue_type`). A repeat of the same type returns the stored case with 200 and writes nothing; its evidence ids pass the same BR-COM06-05 per-attachment filter for the replaying actor (stored order kept, the stored row unchanged), so a replay never shows evidence a wider grant snapshotted. When none of the stored ids is in the replaying actor's scope the replay is still 200 with the stored case and an empty `evidence_attachment_ids` (decided in round 4, not 404 or 403): the actor already passed the permission, return and return-scope checks of D5, so the case itself is visible to them; hiding it would break the safe resend of UI states (a 5xx retry must get the stored case) and would invite a second open that the unique key refuses; only the evidence ids are restricted by BR-COM06-05. The contract therefore splits: 201 uses `ReturnIssueCaseResponse` (at least one evidence id, as a new case needs one in-scope attachment) and 200 uses `ReturnIssueCaseReplayResponse` (possibly empty list). A different type opens its own case and discrepancy (201). Opens on one return are serialized by a `FOR UPDATE` lock on the return row; the unique key is a backstop that answers 409 `ISSUE_CASE_CONFLICT` (retryable). Case rows are append-only: a BEFORE UPDATE trigger refuses any change; deletes follow the merchant, return or discrepancy only. CHECKs: `issue_type IN ('MISSING_ITEM','WRONG_ITEM','DAMAGED')`, non-blank waybill, at least one evidence id and no null id.
5. **D5 — Order and tenancy.** Guards first; a session without its own shop is 403 before the path or body is read. Then permission (`shipment:receive_return` or `iam:shop_config`, 403), then the return: a malformed, unknown or other-shop id is one 404 `RETURN_NOT_FOUND`; then scope (the COM-06 return scope rule, 403 `SCOPE_FORBIDDEN`); then the body (400, or 413 when oversized). A malformed or oversized body therefore never hides the 401, 403 or 404 that comes first. Every query filters by the session `merchant_id`. Both scope checks (before the transaction and at commit, D6) authorize the exact return row the path names: `resolveReturnScope(..., { exactId: true })` matches by ID only, never by tracking code, so an in-scope return whose waybill equals the path UUID cannot authorize it (round 5). The option has the same shape as the one FEAT-RET-04 adds; COM-06 uploads keep the ID-or-tracking-code lookup.
6. **D6 — Authorize again at commit.** The write runs in one READ COMMITTED transaction: `lockAndAuthorizeActor` locks the user, role and grants FOR UPDATE (so it sees grants committed while it waited), the permission and the scope are checked again, then the return row is locked. A grant or scope removed meanwhile is 403 and nothing is written. Lock order is user, role, grants, then return.
7. **D7 — Transport, filter and audit.** A route-scoped reader registered in `applyBodyParsers` reads the body strictly (JSON media type, UTF-8, no duplicate key, 4 KiB) and only records a body it cannot accept (`UnreadableIssueBody`; oversized input is drained, not kept); the service raises it as the canonical 400/413 at the body step of D5. It matches the pathname Express routes on (`req.path`, case-insensitive, optional trailing slash), not the raw request target, so an absolute-form target (`POST http://host/api/v1/returns/{id}/issue-cases`) cannot skip it and reach the global JSON parser (round 6); a percent-encoded literal segment (`%72eturns`) is not routed by Express either. The reader also rewrites an undecodable id (`%FF`) to a fixed unknown id, rebuilt in origin form, so it gets the canonical 404 after the guards. A catch-all filter returns the canonical envelope with `meta.correlation_id`, rebuilds `fields` from string field, code and message only, adds `next_action: LOGIN` to `SESSION_INVALID`, maps other HTTP errors by status (5xx to 503) and writes one structured line with the class name for any 5xx or non-HTTP error; a non-UUID correlation id is logged as `withheld:<uuid>`. Responses are written with `res.end` and `private, no-store` (no ETag). One `RETURN_ISSUE_OPENED` audit row per new case holds the case and discrepancy ids, the issue type, the evidence count and the correlation id only when it is a UUID; no waybill.

8. **D8 — A2 reads.** `GET /api/v1/returns/{return_id}/issue-cases` (`listReturnIssueCases`) lists the return's cases, oldest first (`opened_at`, then `id`); `GET /api/v1/returns/{return_id}/issue-cases/{case_id}` (`getReturnIssueCase`) shows one. No pagination: the unique key of D4 caps a return at three cases. The order of D5 applies without the body step: shop session 403, permission (`shipment:receive_return` or `iam:shop_config`) 403, return 404 `RETURN_NOT_FOUND`, exact-row scope (`exactId: true`) 403 `SCOPE_FORBIDDEN`. A malformed or unknown case id, or one of another return or shop, is one 404 `ISSUE_CASE_NOT_FOUND`. The checks run in the shared `authorizeReturn` step the open command also uses.
9. **D9 — What a read shows.** Each case carries its fields from A1 (without `evidence_attachment_ids`), its discrepancy (`id`, `type`, `status`, `amount` in integer VND, `resolved_at`) and `evidence`: the stored snapshot ids, in stored order, that pass BR-COM06-05 for the reading actor, each with `mime_type`, `file_size`, `checksum_sha256`, `status` and `uploaded_at` from the FEAT-COM-06 attachment. File name, storage key and bucket, uploader and metadata are never returned. Evidence outside the actor's scope is neither listed nor counted, so `evidence` may be empty; a snapshot id whose attachment row no longer exists is omitted. The discrepancy is read with the session `merchant_id`.
10. **D10 — Reads write nothing.** No audit row and no lock; the answer is `private, no-store`, written with `res.end` (no ETag), through the same exception filter as A1.
11. **D11 — Undecodable ids on reads.** The route reader of D7 also matches `GET` on both read paths (same `req.path` rule) and only rewrites an undecodable `return_id` or `case_id` segment (`%FF`) to the fixed unknown id in origin form, so the canonical 404 answers after the guards; it never reads a `GET` body.
12. **D12 — B: where and which return.** Slice B adds an issue step, `ReturnIssuePanel`, to the console's returns tab (SCR-RET-01), below the FEAT-COM-06 evidence panel. No returns list or lookup operation is on `main` yet (FEAT-RET-01…03), so the operator pastes the return record id (UUID) shown by the receipt flow; a value that is not a UUID is refused in the browser and never sent. The receipt checklist, camera capture and the free-text note of SCR-RET-01 stay with FEAT-RET-02/03.
13. **D13 — B: access.** The panel reuses the FEAT-COM-06 access check (`loadUploadAccess`: `GET /me` and `/roles`, `shipment:receive_return` or `iam:shop_config`), the same permissions A1 and A2 require. Without them it shows the dedicated forbidden state and sends nothing. The server stays the authority: an API 403 (`SCOPE_FORBIDDEN` or a removed grant) shows the forbidden state for that return.
14. **D14 — B: view.** Loading a return calls `listReturnIssueCases` and shows each case (issue type, waybill, opened time, discrepancy status and amount in VND, evidence count and each evidence's type, size, SHA-256, status and upload time). The answer is decoded strictly against `ReturnIssueCaseListResponse` (closed objects, at most three cases, every case of the requested return, enums, UUIDs, timestamps); anything else is the unavailable state. States: checking access, loading, empty (no case yet), forbidden (403), not found (404: unknown, other shop or malformed, one message), unavailable (5xx, network or off-contract, with the lookup code and a retry), success. Server text is never shown; only our copy and the correlation id.
15. **D15 — B: open.** The operator picks MISSING_ITEM, WRONG_ITEM or DAMAGED and opens the case; the body is exactly `{"issue_type": ...}`. 201 says a case was opened, 200 says the case already existed (no second discrepancy) and both reload the list. 409 explains the known code (`RETURN_NOT_RECEIVED`, `WAYBILL_MISSING`, `EVIDENCE_REQUIRED`, `ISSUE_CASE_CONFLICT` retryable); 400/413 settle as rejected. A 5xx, a network failure or an off-contract answer leaves the outcome unknown: the command (return id and type) is kept frozen and the resend button sends exactly it, which is safe because a repeat returns the stored case (D4). No Idempotency-Key: the return and issue type are the natural key.
16. **D16 — B: session.** A 401 on any call signs out (`logout`) and shows nothing from the answer. An answer that arrives after the stored session changed (another tab signed in or out) is dropped and shows only "session changed". The panel is keyed by the session token, so another session starts empty; nothing is written to browser storage.
17. **D17 — B: contract text fix and stub checks.** The A2 `ReturnIssueCaseEvidence.status` description was an unquoted flow-style string containing commas, so YAML cut it after `(ACTIVE` and added two empty keys (`ARCHIVED`, `DELETED)`); B quotes it (no shape change; one generated comment line changes). The browser suites check every stub against the contract with `e2e/openapi-response.ts`, which now reads `const` and the OpenAPI 3.0 `nullable` this contract uses.
18. **D18 — B2: lookup by waybill.** FEAT-RET-01…03 A1 are on `main` (expected queue, scan receipt, checklist), but none answers "which return record is this waybill". B2 adds `GET /api/v1/returns/issue-lookup?waybill=` (`lookupReturnForIssue`), read-only, in the issue case controller and filter. Order: shop session 403, permission (`shipment:receive_return` or `iam:shop_config`) 403, then the query, then the return, then scope. The query is exactly one `waybill` key (visible ASCII, 1–128, the RET-02 waybill rule) and is matched upper-case, the form shipments store; a missing, repeated, unknown or malformed key is 400 `VALIDATION_ERROR` naming the field only, never the value. The waybill is matched on the session shop's shipment (`merchant_id` + `tracking_code` is unique), and the return is that shipment's one return record (`shipment_id` is unique), so at most one return answers. No such shipment or no return record is one 404 `RETURN_NOT_FOUND`; a found return is authorized with the same exact-row scope check as D5 (`exactId: true` on the found id, 403 `SCOPE_FORBIDDEN`). Nothing is written, no audit; `private, no-store` through `res.end`.
19. **D19 — B2: what the lookup shows.** `data` is exactly `return_id`, `waybill` (the shipment's stored waybill) and `received_at` (nullable): enough to load the cases and to say up front that an unreceived return cannot open a case yet. No recipient, money, evidence or scope data.
20. **D20 — B2: the screen.** The returns-tab field takes a waybill or a return record id. A UUID still loads that return directly (D12); any other value that fits the waybill rule is looked up first, then the found return's cases load as in D14. A value that fits neither is refused in the browser and never sent. The lookup answer is decoded strictly (closed objects, UUID id, the same waybill upper-cased, timestamp or null); anything else is the unavailable state. Its 401, 403, 404 and network/5xx states follow D14 and D16 (session ends, forbidden, not found, unavailable with retry of the same lookup). A found return not yet received shows a notice that the receipt must be confirmed first.

## Author boundary and scope

In scope: `openReturnIssueCase`; the `return_issue_cases` table and the `R1_RETURN_GOODS` discrepancy type; OpenAPI and generated types; unit and HTTP + PostgreSQL tests.

A2 in scope: `listReturnIssueCases`, `getReturnIssueCase`, the `ReturnIssueCaseDetail` schemas, the `GET` id rewrite, unit and HTTP + PostgreSQL tests. No migration.

B in scope: the issue step on the returns tab (D12–D17): view a return's cases and open one, with strict decoders, unit tests and a stubbed browser interaction suite. No API shape or migration change; one contract description is quoted (D17).

B2 in scope: `lookupReturnForIssue` (D18, D19), its schemas and generated types, the waybill field on the issue step (D20), unit tests and HTTP + PostgreSQL tests for the gate. No migration.

Out of scope: closing or resolving cases (A1, A2, B); valuing the discrepancy; building the claim package (FEAT-CLM); a free-text note; the receipt flow, checklist and camera capture (FEAT-RET-01…03). A general returns search (partial waybill, list) is not part of B2.

## Business rules and edge cases

- The tenant comes only from the session; another shop's return is the same 404 as an unknown one.
- The evidence snapshot is taken when the case opens; evidence added later does not change it.
- A repeat of the same issue type never opens a second discrepancy.

## API, event and data impact

B2 adds `lookupReturnForIssue` (`GET /returns/issue-lookup`) with schemas `ReturnIssueLookup` and `ReturnIssueLookupResponse`; no migration. A2 adds `listReturnIssueCases` and `getReturnIssueCase` with schemas `ReturnIssueCaseDetail`, `ReturnIssueCaseDiscrepancy`, `ReturnIssueCaseEvidence`, `ReturnIssueCaseListResponse` and `ReturnIssueCaseDetailResponse`; no schema or migration change. A1: new operation `openReturnIssueCase` with schemas `OpenReturnIssueCaseRequest`, `ReturnIssueCase` and `ReturnIssueCaseResponse` (201, at least one evidence id), `ReturnIssueCaseReplay` and `ReturnIssueCaseReplayResponse` (200 replay, scoped evidence list that may be empty); generated types exported from `@shipde/contracts`. Migration `20261204180000_feat_ret_06_return_issue_cases` adds `R1_RETURN_GOODS` to `DiscrepancyTypeEnum` (added only, unused in the migration) and creates `return_issue_cases` (FKs to `merchants`, `return_records` and `discrepancies` with cascade, CHECKs, unique discrepancy and unique return + type, index on merchant and time, update trigger). No event or job.

## WHERE (key files)

- `apps/api/src/return-issues/return-issue.service.ts:56` — order of checks and the transaction.
- `apps/api/src/return-issues/return-issue.service.ts:91` — commit-time authorization, return lock, evidence snapshot, discrepancy, case and audit.
- `apps/api/src/return-issues/return-issue-input.ts:29` — closed body.
- `apps/api/src/return-issues/return-issue-body-parser.ts:31` — strict reader that records an unreadable body, and the undecodable id.
- `apps/api/src/return-issues/return-issue-evidence.ts:46` — BR-COM06-05 per-attachment scope filter for the evidence query.
- `prisma/migrations/20261204180000_feat_ret_06_return_issue_cases/migration.sql:6` — enum value, table, CHECKs, trigger.
- `apps/web/src/features/return-issues/issue-cases-api.ts` — B: strict list and open decoders, status-to-kind mapping, requests.
- `apps/web/src/features/return-issues/useReturnIssues.ts` — B: session check of every answer and the frozen open command.
- `apps/web/src/features/return-issues/ReturnIssuePanel.tsx` — B: access check and the screen states of D13–D15.
- `apps/api/src/return-issues/return-issue-lookup.ts` — B2: strict waybill query and the lookup (D18, D19).
- `apps/web/src/features/return-issues/return-lookup-api.ts` — B2: lookup request and strict decoder (D20).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-06-01 | A1. The owner opens a DAMAGED case on a received return with evidence. | 201; case with the waybill, the session user, server time and the evidence ids; one `R1_RETURN_GOODS` discrepancy with amount 0 on the shipment; one audit row without waybill. | unit + integration, HTTP + PostgreSQL |
| AC-RET-06-02 | A1. Body with waybill or amount; no type; another type; a non-object body. | 400 `UNKNOWN_FIELD`, `REQUIRED`, `INVALID_VALUE` (value not quoted), `INVALID_TYPE`; nothing written. | unit |
| AC-RET-06-03 | A1. No permission; malformed, unknown or other-shop return; ungranted scope; no session. | 403 before 404; one 404 `RETURN_NOT_FOUND`; 403 `SCOPE_FORBIDDEN`; 401; nothing written. | unit + integration |
| AC-RET-06-04 | A1. Same type again (also by an actor who sees none of its evidence); another type; an UPDATE of a case row. | 200 with the same case and no new row (evidence list scoped, possibly empty, valid against the 200 schema); a second case and discrepancy (201); the database refuses the update. | unit + integration |
| AC-RET-06-05 | A1. Return not received; no evidence; grant or scope removed before commit; evidence attached to a warehouse or branch outside the actor's scope. | 409 `RETURN_NOT_RECEIVED`, 409 `EVIDENCE_REQUIRED`, 403 at commit; nothing written; restricted evidence is not snapshotted, returned or counted (alone it is 409 `EVIDENCE_REQUIRED`). | unit + integration |
| AC-RET-06-06 | A1. Non-UUID correlation id. | Audit stores null and a fixed reason; the value appears nowhere. | unit |
| AC-RET-06-07 | A1. Duplicate key, malformed, empty or non-JSON body, oversized body, `%FF` id. | 400/413 canonical with the correlation id, only after the session, permission, return and scope checks (a `%FF` id with a malformed body is 404, no session is 401); the id becomes the fixed unknown id. | unit |
| AC-RET-06-08 | A1. Session invalid without next_action; fields with extra values; an unexpected error. | `LOGIN` added; fields rebuilt; 500 `INTERNAL_ERROR` and one log line with the class name only. | unit |
| AC-RET-06-09 | A2. The owner lists a return with two cases, then shows one. | 200; cases oldest first, each with its discrepancy (type `R1_RETURN_GOODS`, status, amount 0) and its evidence metadata in stored order; no file name, storage key or uploader; `private, no-store`; nothing written. | unit + integration |
| AC-RET-06-10 | A2. Show with a malformed id, an unknown id, another return's case id. | One 404 `ISSUE_CASE_NOT_FOUND`. | unit + integration |
| AC-RET-06-11 | A2. No permission; malformed, unknown or other-shop return; ungranted scope; no session. | 403 before 404; one 404 `RETURN_NOT_FOUND`; 403 `SCOPE_FORBIDDEN`; 401. | unit + integration |
| AC-RET-06-12 | A2. A case whose evidence includes an attachment in a warehouse outside the reader's grants. | That evidence is neither listed nor counted; a wildcard reader sees all of it; a reader who sees none gets an empty list. | unit |
| AC-RET-06-13 | A2. `GET` with `%FF` as return or case id. | The reader rewrites it to the fixed unknown id in origin form and does not read the body; the answer is the canonical 404. | unit |
| AC-RET-06-14 | B. The returns tab loads a return's cases: a published list; a list with an extra key, a case of another return, four cases, a bad enum or evidence item. | Cases shown in order with discrepancy and evidence metadata; every off-contract answer is the unavailable state, nothing from it shown. | unit (web) + browser (stubbed) |
| AC-RET-06-15 | B. List and open answer 401, 403, 404, 409 with each known and an unknown code, 400, 413, 5xx, a network failure. | Session, forbidden, not found, conflict with the known code only, rejected, unavailable; server text never reaches the error; the correlation id is kept. | unit (web) + browser (stubbed) |
| AC-RET-06-16 | B. Open DAMAGED: 201 new case, 200 stored case (also with no evidence id in scope), a return id that is not a UUID. | 201 is "opened", 200 is "already open"; the body sent is exactly `{"issue_type":"DAMAGED"}` with the session token; a non-UUID id is refused before any request. | unit (web) + browser (stubbed) |
| AC-RET-06-17 | B. An unknown open outcome; an answer after the stored session changed. | The command stays frozen and a resend sends the same return and type; the late answer is dropped as "session changed". | unit (web) + browser (stubbed) |
| AC-RET-06-18 | B2. The owner looks up a received return by its waybill, lower-case. | 200 with exactly the return id, the stored waybill and `received_at`; `private, no-store`; nothing written. | unit + integration |
| AC-RET-06-19 | B2. No permission; no, repeated, unknown or malformed `waybill`; another shop's waybill, an unknown one, a shipment without a return record; a return outside the actor's scope; no session. | 403 before 400 before 404; 400 names the field only; one 404 `RETURN_NOT_FOUND`; 403 `SCOPE_FORBIDDEN`; 401. | unit + integration |
| AC-RET-06-20 | B2. The returns tab gets a waybill: a published answer, then its cases; an off-contract answer (extra key, other waybill, bad id); 403, 404, 5xx; a value that is neither a UUID nor a waybill; an unreceived return. | The found return's cases load; off-contract is unavailable; each failure shows its state; an invalid value sends nothing; the not-received notice shows. | unit (web) |

## UI states

Slice B (D12–D16) implements the issue step on the returns tab: checking access, loading, empty, forbidden, not found, unavailable with retry, success list; for the open command opened, already open, 409 explained, rejected, unknown with resend of the same command, session ended. A1 rule kept: 201/200 show the case and its evidence count; 400 settles; 403/404 show the ownership banner; 409 explains what is missing (receipt, waybill, evidence); 5xx keeps the command for a resend, which is safe because a repeat returns the stored case.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Open (this branch) | Open command, case table and discrepancy type, commit-time authorization, contract, AC-01…08. About 600 hand-written production lines (module 521, migration and schema 76, wiring 6) plus 93 OpenAPI and generated contract lines. |
| A2 — Read (this branch) | List and show a return's cases with their discrepancy and evidence (D8–D11, AC-09…13). No migration. |
| B — Screen | Issue step on SCR-RET-01: view and open a return's cases from the returns tab, with unit and stubbed browser tests (D12–D17, AC-14…17). No API shape change. Merged (#942). |
| B2 — Lookup (this branch) | Find a return by its waybill and load its cases on the issue step (D18–D20, AC-18…20). New read operation, no migration. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests; implement the module, migration and contract; unit rows GREEN with causal RED.
- [ ] T03 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T04 — Record D8–D11 and the A2 matrix (AC-RET-06-09…13).
- [x] T05 — Write the A2 tests; implement the reads and contract; unit rows GREEN with causal RED.
- [ ] T06 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.
- [x] T07 — Record D12–D16 and the B matrix (AC-RET-06-14…17).
- [x] T08 — Write the B unit tests; implement the panel, client and decoders; unit rows GREEN.
- [x] T09 — Write the stubbed browser suites `e2e/return-issue*.interactions.spec.ts` (each step waits for the previous answer on screen).
- [ ] T10 — Run the B browser suites in CI (`test:a11y` runs every `e2e/*.spec.ts`; no local browser run).
- [x] T11 — Record D18–D20 and the B2 matrix (AC-RET-06-18…20).
- [x] T12 — Write the B2 tests; implement the lookup, contract and the waybill field; unit rows GREEN.
- [ ] T13 — Run the B2 HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant, waybill, evidence, actor or time.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row holds ids, type and count only; nothing sensitive is logged or returned.
- [x] No money moves: the discrepancy amount is 0; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/return-issues/return-issue.unit.spec.ts src/return-issues/return-issue-http.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RET-06-04 | `return-issue.unit.spec.ts` | RED with the existing-case lookup removed: a repeat opened a second discrepancy. GREEN: pass. |
| AC-RET-06-05 | `return-issue.unit.spec.ts` | RED with the commit-time permission and scope checks removed: the case opened after the grant was revoked. GREEN: pass. |
| AC-RET-06-03, 07 | `return-issue-http.unit.spec.ts` | Round 2 RED at `66d910fb`: the reader answered 400 for `{` on `/returns/%FF/issue-cases` before a stand-in 401 guard ran. GREEN: the reader records the problem and the guard answers 401. |
| AC-RET-06-03 | `return-issue.unit.spec.ts` | RED with the `UnreadableIssueBody` check removed from `parseIssueType`: the 413 marker surfaced as 400 `UNKNOWN_FIELD`. GREEN: 404 for `invalid`/unknown ids, 403 scope, then 400 `VALIDATION_ERROR` / 413 `PAYLOAD_TOO_LARGE`. |
| AC-RET-06-05 | `return-issue.unit.spec.ts` | Round 2 RED at `66d910fb`: an attachment with its own out-of-scope warehouse under a branch-scoped return was returned and counted. GREEN: filtered in the query; restricted evidence alone is 409 `EVIDENCE_REQUIRED`. |
| AC-RET-06-05 | `return-issue.unit.spec.ts` | Round 3 RED at `7cf94f9e`: a wildcard owner opened `DAMAGED` with an attachment in a restricted warehouse; a scoped operator's replay returned both ids. GREEN: the replay returns only the in-scope id; the stored snapshot is unchanged. |
| AC-RET-06-04 | `return-issue-http.unit.spec.ts`, `return-issue.unit.spec.ts` | Round 4 RED at `c0aff136`: the 200 response referenced `ReturnIssueCaseResponse`, whose evidence list has `minItems: 1`, while a replay by an actor with no in-scope evidence returns `[]`. GREEN: 200 references `ReturnIssueCaseReplayResponse` (no minimum), 201 keeps `minItems: 1`; the service replay with every stored id out of scope returns the stored case with `[]`. |
| AC-RET-06-03 | `return-issue.unit.spec.ts` | Round 5 RED at `b4b0c862`: return A (path UUID) in a restricted warehouse with an existing case; an in-scope return B whose tracking code equals A's UUID was picked by the scope lookup, and the open returned A's case instead of 403. GREEN: both scope checks use `exactId`, the open is 403 `SCOPE_FORBIDDEN` and nothing is written. |
| AC-RET-06-07 | `return-issue-http.unit.spec.ts` | Round 6 RED at `097c6060`: with the reader before `express.json()`, an absolute-form `POST http://api.example/api/v1/returns/{id}/issue-cases` with duplicate `issue_type` keys skipped the reader, and the global parser collapsed it to one value (no 400 marker). GREEN: the reader matches `req.path`; duplicate keys, `{` and oversized bodies record 400/413, `%FF` maps to `invalid`, mixed-case and trailing-slash variants are read, `%72eturns` is 404. |
| AC-RET-06-01…08 | both unit files | GREEN: 13 of 13 pass. |
| AC-RET-06-01, 03, 04, 05 | `return-issue.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1280-return-issue-case.txt` for the isolated gate. |
| AC-RET-06-12 | `return-issue-read.unit.spec.ts` | A2 RED with the BR-COM06-05 `AND: scope` removed from the evidence query: a reader granted only `warehouse` saw the `restricted` attachments. GREEN: they are neither listed nor counted; a wildcard reader sees all. |
| AC-RET-06-13 | `return-issue-read-http.unit.spec.ts` | A2 RED with the `GET` rewrite disabled: `%FF` reached the route undecoded. GREEN: return and case ids map to `invalid` in origin form, the query is kept, a `GET` body is left to the global parser. |
| AC-RET-06-09…13 | both A2 unit files, with the A1 unit files | GREEN: `bun test` 19 of 19 pass (6 A2, 13 A1 after the shared `authorizeReturn` refactor). |
| AC-RET-06-14 | `apps/web/src/tests/return-issue-decode.test.ts` | B RED with the `return_id` check removed from the list decoder: a case of another return was accepted. GREEN: refused whole. |
| AC-RET-06-15…17 | `apps/web/src/tests/return-issue-requests.test.ts` | B RED with `unavailable` removed from the unknown-outcome rule: a lost answer dropped the command. GREEN: the command stays for a resend. |
| AC-RET-06-14…17 | both B files | GREEN: `bun test` 8 of 8 pass (from `apps/web`). |
| AC-RET-06-14…17 | `e2e/return-issue.interactions.spec.ts`, `e2e/return-issue-errors.interactions.spec.ts` | Written; typecheck and lint pass; stubs checked against the contract with `contractErrors` (all published answers clean under `bun`). Browser run in CI only (no local Playwright by rule). |
| AC-RET-06-09, 10, 11 | `return-issue-read.supertest.spec.ts` | Written, not run locally (no database by rule). Listed in `apps/api/test-manifest/1285-return-issue-read.txt` for the isolated gate. |
| AC-RET-06-18 | `return-issue-lookup.unit.spec.ts` | B2 RED with the upper-casing removed from `lookupWaybill`: a lower-case waybill was 404. GREEN: the stored waybill's return is found. |
| AC-RET-06-19 | `return-issue-lookup.unit.spec.ts` | B2 RED with `authorizeReturnRow` removed from the lookup: a return outside the actor's warehouse grants was answered. GREEN: 403 `SCOPE_FORBIDDEN`; permission 403 before any query check; 400 names the field only. |
| AC-RET-06-20 | `apps/web/src/tests/return-issue-lookup.test.ts` | B2 RED with the waybill equality removed from `decodeLookup`: an answer for another waybill was accepted. GREEN: refused as unavailable. |
| AC-RET-06-18…20 | the B2 unit files, with the A1, A2 and B unit files | GREEN: `bun test` API 21 of 21 (2 B2), web 12 of 12 (4 B2). |
| AC-RET-06-18, 19 | `return-issue-lookup.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1286-return-issue-lookup.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-06 --file docs/product-spec/work-items/FEAT-RET-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/return-issues/return-issue.unit.spec.ts src/return-issues/return-issue-http.unit.spec.ts src/return-issues/return-issue.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `b59d8cd9` | PASS | No P0/P1. |
| 2 | `66d910fb` | CHANGES_REQUIRED (Codex) | P1 malformed body answered 400 before the guards and service (D5/D7 need 401 / 404 first): the reader now records `UnreadableIssueBody` and the service raises it at the body step. P1 evidence ignored per-attachment scope (BR-COM06-05): the evidence query filters by the actor's warehouse and branch grants. |
| 3 | `7cf94f9e` | CHANGES_REQUIRED (Codex) | P0 the idempotent replay returned the stored evidence ids before the per-attachment scope filter, leaking out-of-scope ids (BR-COM06-05, AC-RET-06-05): the replay now filters the stored ids through `evidenceScopeWhere` in the same transaction. No other early return in the module returns data. |
| 4 | `c0aff136` | CHANGES_REQUIRED (Codex) | P1 the 200 replay could return an empty scoped evidence list that the shared response schema (`minItems: 1`) forbids: the contract splits into `ReturnIssueCaseResponse` (201, at least one id) and `ReturnIssueCaseReplayResponse` (200, possibly empty); D4 records why an empty replay is 200 rather than 404/403; contracts regenerated. No other response in the module reuses the create schema. |
| 5 | `b4b0c862` | CHANGES_REQUIRED (Codex) | P0 the scope check passed the path UUID to `resolveReturnScope`, which matches `id OR tracking_code`, so an in-scope return whose waybill equals another return's UUID authorized that other return; the transaction then locked it by ID and could return its case (D5, D6). Fix: `resolveReturnScope` takes `{ exactId?: boolean }` (same shape as FEAT-RET-04) and both scope checks in the module pass `exactId: true`; COM-06 callers unchanged. |
| 6 | `097c6060` | CHANGES_REQUIRED (Codex) | P1 the body reader matched the raw `req.url`, so an absolute-form request target skipped it and the global JSON parser collapsed duplicate `issue_type` keys instead of the canonical 400 (D7, AC-RET-06-07). Fix: match `req.path` (the pathname Express routes on) and rebuild a rewritten `%FF` target in origin form, as FEAT-RET-04 does. No other reader in the module matches the raw target. |
| 7 | pending | pending | Fresh exact-head review. |
| A2-1 | pending | pending | Fresh exact-head review of Slice A2. |
| B-1 | pending | pending | Fresh exact-head review of Slice B. |
| B2-1 | pending | pending | Fresh exact-head review of Slice B2. |
| post-merge | this PR | pending | `ReturnIssueModule` imports the shared `PrismaModule` (one client and pool per app, FEAT-COM-07 #873) instead of providing its own `PrismaService`, which opened a second pool and adds to CI "too many clients". |

## Residual limitations

Cases cannot be closed or valued (A1, A2, B); A2 lists and shows them and B shows them on the returns tab. B2 finds a return by its exact waybill (no partial search or list); B's browser suites run only in CI and B2 adds no browser suite. The evidence snapshot is attachment ids; their bytes and hashes stay in FEAT-COM-06. The HTTP + PostgreSQL suite was not executed locally.

## One read per repeated return lookup (2026-12-09)

"Xem trường hợp" sent a second list GET when the same return was submitted twice before React re-rendered. The issue step now remembers the value whose read is in flight and ignores a repeat for that value until the read settles; a different value still starts a read. `apps/web/e2e/return-issue.interactions.spec.ts` clicks twice and presses Enter during one held read and asserts exactly one list request.
