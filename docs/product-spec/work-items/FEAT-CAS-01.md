# FEAT-CAS-01 — Every reconciliation finding gets one case that staff can open and follow

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAS-01` |
| Feature ID | `FEAT-CAS-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 115, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`) and the foundation `discrepancies` table (the findings). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked case exposes another shop's or another warehouse's money findings; a duplicated case splits evidence and double-counts a claim; a rounded amount misstates money. No carrier call, no money movement. |
| Allowed paths | Slice B: `apps/web/src/app/reconciliation/findings/[id]/page.tsx`, `apps/web/src/features/finding-cases/**`, `apps/web/src/tests/finding-case-*.test.ts`, `apps/web/e2e/finding-case.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/finding-cases/**`, one import line in `apps/api/src/app.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, one new migration, `apps/api/test-manifest/850-finding-cases.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-cas-01-b` |
| Implementation checkout | A1 on `feat/feat-cas-01-a1-open-read-case` (merged #793) from `.worktrees/cas01`, main `2aaac0b7`; `.worktrees/cas01b` from main `b37d62dc` (Slice B). |
| Pull Request | A1 merged as #793. Slice B pending, proposed title `[FEAT-CAS-01] Slice B: finance staff see and open the case of a reconciliation finding on its screen`. |

## Business outcome

When reconciliation finds a money problem on a waybill (overweight, wrong fee, COD mismatch, missing payment), finance staff open a case for that finding and come back to the same case later. Each finding has exactly one case, so evidence, assignment, notes and the timeline that later slices add all collect in one place. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CAS-01: finding case with evidence, assignment, notes and timeline. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-CAS-01 each finding has a separate case; BR-CAS-02 suspected, verified, accepted and received values stay separate (A1 stores the suspected value only). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Discrepancy case: `[*] --> SUSPECTED`; the full state list is the closed value set. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit. |
| [Data model](../docs/04-data/schema.dbml) | `discrepancy_cases` (one per finding, `status`, `suspected_vnd`, owner). |

## Preconditions and dependencies

Findings are the `discrepancies` rows of the foundation schema (D1…D7 types, plus `R1_RETURN_GOODS` added by FEAT-RET-06, which opens like any other finding and is part of the contract's closed `finding.type` set; integer VND `amount`, `branch_id`/`warehouse_id` origin). Their producer (the audit run) is outside this slice; A1 reads them as they are on main. The scope rule is the merged FEAT-SRC-01 order rule (`apps/api/src/orders/order-scope.ts`), reused, not changed.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is open + read.** `POST /api/v1/findings/{id}/case` opens the case and `GET /api/v1/findings/{id}/case` reads it. Addressing the case through its finding encodes BR-CAS-01 in the URL. Assignment, notes, evidence, the timeline and transitions are later slices.
2. **D2 — One case per finding, idempotent open.** A unique index on `finding_cases.discrepancy_id`. The first open returns 201; any later open returns 200 with the same case and writes nothing. A concurrent open that loses the unique race (P2002) is retried once in a fresh snapshot, which then returns the winner's case; a second loss is 409 `CONFLICT` (retryable). No Idempotency-Key is needed: the finding id is the key.
3. **D3 — State.** The case opens in `SUSPECTED`, the initial state of the discrepancy-case machine. A DB CHECK lists every state of that machine (explicit IN list); transitions are FEAT-CAS-03.
4. **D4 — Permission and session.** `reconciliation:run_review_audit` for both operations (no new permission). SessionGuard and PermissionsGuard on the routes; the service then re-reads, in one RepeatableRead snapshot (`inScopeSnapshot`), the session (ACTIVE, not revoked, absolute expiry and SessionService's own `isSessionExpired` inactivity rule), the user pinned to the session shop, and the live permissions. The open first takes `lockAndAuthorizeActor`'s actor row locks; the read takes none, so it never queues behind role administration. A session that ended in between is 401 `SESSION_INVALID` with `next_action: LOGIN`. A session without a shop is 403 before any read. Permission is decided before the id is looked at.
5. **D5 — Money.** `suspected_vnd` is the finding amount in integer VND, copied when the case opens. A value outside 0..9007199254740991 cannot be returned exactly in JSON: the open fails closed (non-retryable 500, one structured log line without values) before writing, and a DB CHECK holds the same range.
6. **D6 — Scope.** The merged order read rule on the finding's own branch and warehouse (`orderScopes`, `orderOrigin`, `orderInScope`). Opening is a write that also returns an existing case, so it needs both the read rule and the write rule, in which the read-only `search:tenant_wide` grant widens nothing: a finding that names neither origin opens only for an actor who can read it tenant-wide and is granted every branch and warehouse (the Owner included). Foreign, missing, out-of-scope and malformed ids are the same 404 `RESOURCE_NOT_FOUND`; a visible finding without a case is 404 `CASE_NOT_OPENED`. The case row carries a composite foreign key `(discrepancy_id, merchant_id)` to the finding, so a case can never belong to another shop than its finding.
7. **D7 — Audit and privacy.** One `finding_case.opened` audit row per created case holding only the finding id and the state; no correlation id, no client text. Responses return ids, codes, the state and the amount only.
8. **D8 — Errors, caching and bodies.** Errors use the merged catch-all `/orders` filter (`OrderErrorFilter`). Every response is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. Neither operation takes a body: a guard registered in `applyBodyParsers` before the global JSON parser answers any body (decimal Content-Length other than zero, or any transfer coding) with 400 `VALIDATION_ERROR` without reading it, and rewrites an undecodable finding id (`%FF`) to a fixed unknown id so it gets the canonical 404 after the session guards instead of Express's 400.

## Author boundary and scope

In scope: the `finding_cases` table and migration; `openFindingCase` and `getFindingCase`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: assignment (owner), notes, evidence, the case timeline, case lists, transitions and the other money levels (FEAT-CAS-02/03), carry-forward (FEAT-CAS-04), claims, finding production, and every screen.

## Business rules and edge cases

- The tenant comes only from the session. A finding of another shop is indistinguishable from a missing one.
- A finding naming neither branch nor warehouse is readable tenant-wide only and openable only by a tenant-wide reader granted every branch and warehouse; repeating an open never returns a case the caller cannot read.
- Deleting the finding row cascades to its case (the case has no life without its finding).

## API, event and data impact

New operations `openFindingCase` and `getFindingCase` with schemas `FindingCase` and `FindingCaseResponse`, exported from `@shipde/contracts`. New table `finding_cases` (additive migration) and a unique index on `discrepancies (id, merchant_id)` as the composite foreign-key target. No event and no change to another operation.

## WHERE (key files)

- `apps/api/src/finding-cases/finding-cases.controller.ts:55` — routes, guards, shop-session check and no-ETag response.
- `apps/api/src/finding-cases/finding-cases.service.ts:36` — idempotent open with one retry after a lost unique race.
- `apps/api/src/finding-cases/finding-cases.service.ts:63` — open in one snapshot: locks, scope, existing case, insert and audit row.
- `apps/api/src/finding-cases/finding-cases.service.ts:105` — finding lookup and the read/write scope rule.
- `apps/api/src/finding-cases/case-actor.ts:31` — in-snapshot session, user and permission re-read; row locks for the open.
- `apps/api/src/finding-cases/case-view.ts:53` — the response view and the safe-integer money conversion.
- `apps/api/src/finding-cases/finding-case-guard.ts:74` — body refusal and undecodable-id rewrite before routing.
- `prisma/migrations/20261203140000_feat_cas_01_finding_cases/migration.sql:6` — table, unique and composite keys, CHECKs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-01-01 | A1. A finance user opens a finding in scope. | 201; SUSPECTED case with suspected_vnd equal to the finding amount and the finding summary; one audit row holding only the finding id and state; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-CAS-01-02 | A1. The finding is opened again, or twice at once. | The same case with 200; two concurrent opens give one 201 and one 200 with the same case id; one case row only; a lost race retried once, a second loss 409 CONFLICT retryable. | unit + integration |
| AC-CAS-01-03 | A1. The case is read; a finding without a case is read. | 200 with the same case; 404 CASE_NOT_OPENED. | unit + integration |
| AC-CAS-01-04 | A1. Other warehouse, other shop, unknown, malformed ids; a tenant-wide reader. | All 404 RESOURCE_NOT_FOUND on both operations; search:tenant_wide reads but cannot open an out-of-scope finding; an actor granted every warehouse without search:tenant_wide neither reads nor re-opens a finding naming neither origin. | unit + integration |
| AC-CAS-01-05 | A1. No session, no permission, a body, a revoked or inactive session, `%FF`. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with LOGIN, canonical 404; all with meta.correlation_id. | unit + integration |
| AC-CAS-01-06 | A1. The finding amount is outside the safe integer range. | Non-retryable 500 and no case or audit row is written. | unit + integration |

## UI states

No UI in A1. Slice B ships the case panel on the finding: loading, empty (the finding has no case yet, `CASE_NOT_OPENED`, which offers the open action), success (the case), forbidden (403), not found (404 `RESOURCE_NOT_FOUND`), signed out (401), session replaced in another tab, and error (5xx, network or an answer outside the contract) with retry.

## Slice B — Case panel on the finding

Status: IN_PROGRESS on `feat/feat-cas-01-b` (author Claude, 2026-12-04). Consumes the merged `getFindingCase` and `openFindingCase` (A1) unchanged; no API, contract or migration change.

Scope: the screen `/reconciliation/findings/{id}` (SCR-CASE-01 for a finding) shows the case panel of that finding. It reads the case once on mount; a finding without a case shows the empty state with "Mở hồ sơ", which sends the idempotent open and then shows the case. The panel shows the case state, the finding (type, status, waybill), the suspected amount and the three later money levels read-only exactly as the API returns them, the opener and the opening time in Vietnam time.

Decisions (author, 2026-12-04, under the Operator's standing authorization; the reviewer may challenge any):

9. **D9 — Route.** SCR-CASE-01's published path `/claims/cases/:id` is addressed by a claim id (FEAT-CLM-03). A finding case is addressed by its finding (D1), so the panel lives at `/reconciliation/findings/{id}`, beside SCR-AUD-01 whose findings link to it in a later slice. The id is URL-encoded into the API path; any id the API refuses is its canonical 404.
10. **D10 — Sections.** The panel renders an ordered list of sections, each a title and a body over the decoded case. Slice B ships "Phát hiện" (finding) and "Số tiền" (the four levels, read-only); FEAT-CAS-02/03/04 Slice B add their sections (record money, move the state, carry forward) as entries of that list without changing the panel's states.
11. **D11 — Requests.** Both operations go through the merged owner-bound `sessionRequest` (`features/claim-policies/session-request.ts`): nothing is sent unless the stored token and shop are the screen's, an answer for a session another tab replaced is never used and its 401 never signs out. The open is a POST without body or `Content-Type` (the API refuses any body). A 401 for the stored session signs out and shows sign-in with the lookup code.
12. **D12 — Decoding.** Only a 200/201 whose body is exactly `FindingCaseResponse` for the requested finding counts as a case: closed objects, a known state and finding type and status, integer VND in 0..9007199254740991 (null allowed for the three later levels), UUID ids and a valid timestamp. Anything else is the error state. Only `error.code` is read from an error body, never `error.message`; a 404 is "not opened" only for `CASE_NOT_OPENED`.
13. **D13 — Open outcomes.** 201 shows "Đã mở hồ sơ"; 200 shows that the finding already had this case (D2). A press while an open is in flight sends nothing. 409 `CONFLICT`, 5xx, a network failure or an off-contract answer leave the outcome unknown: "Thử lại" resends the same POST, which is safe because a repeat returns the stored case (D2). 403 locks the panel as forbidden; a 404 on open (the finding is readable but outside the caller's write scope, D6, or gone) says the case cannot be opened by this account and keeps the read view.
14. **D14 — Money display.** Integer VND with `.` thousands grouping and the `đ` suffix, computed from the integer (no float, no locale data); null is "Chưa ghi nhận", never 0.

Deferred to Slice B2: the case list. No list operation exists on main (A1 is open and read only); B2 adds `GET /findings/cases` (scoped, paginated) and its screen.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAS-01-07 | B. A finance user opens the screen of a finding with a case. | A loading state, then one GET with the bearer token; the state, finding type, status and waybill, the suspected amount in VND and "Chưa ghi nhận" for each null level, opener and Vietnam time. | web unit + e2e (stubbed HTTP) |
| AC-CAS-01-08 | B. The finding has no case. | Empty state with "Mở hồ sơ"; one POST without body; 201 shows "Đã mở hồ sơ" and the case; 200 says the case already existed; a second press while pending sends nothing. | web unit + e2e |
| AC-CAS-01-09 | B. 403, 404 `RESOURCE_NOT_FOUND`, and 404 on the open. | Dedicated forbidden state; not-found state; the open's 404 says this account cannot open the case and shows no case. Lookup code shown, server text never. | web unit + e2e |
| AC-CAS-01-10 | B. A 401, and an answer for a session another tab replaced. | Signs out and shows sign-in with the lookup code; a replaced session's answer is not shown and does not sign out. | web unit + e2e |
| AC-CAS-01-11 | B. 5xx, network failure or an off-contract body on read; 409, 5xx or network failure on open. | Read: error state with "Thử lại" that reads again. Open: unknown outcome with "Thử lại" that resends the same POST; the retried open settles. | web unit + e2e |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Open and read (this branch) | Table, idempotent open, read, contract, AC-01…06. About 450 production lines incl. contract. |
| A2 — Assignment and notes | Owner assignment within scope and append-only notes, each with audit. |
| A3 — Evidence and timeline | Attachment links and a case timeline from the audit rows. |
| B — Screens (`feat/feat-cas-01-b`) | Case panel on the finding: every state, read and open, extensible sections (D9–D14, AC-07…11). |
| B2 — Case list | List operation and screen of the shop's finding cases (needs a new scoped list API). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on both routes; cross-tenant negative test per operation.
- [x] The audit row holds ids and the state only; nothing sensitive is logged or returned.
- [x] Money is integer VND; out-of-range values fail closed. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/finding-cases/finding-cases.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAS-01-04 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | RED with the open using the read scope (`tenantWide` kept): a tenant-wide reader opened an out-of-scope finding. GREEN: 404. |
| AC-CAS-01-06 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | RED with the pre-write amount check removed: the case row was written before the view failed. GREEN: nothing written. |
| AC-CAS-01-02 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | RED with no retry after P2002: the first lost race was a 409. GREEN: the winner's case with 200. |
| AC-CAS-01-01 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | RED with the open taking no actor row locks. GREEN: one `lockAndAuthorizeActor` call. |
| AC-CAS-01-04 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts` | Round 1 fix. RED at `cd8fb7a8`: an ACCOUNTANT granted every branch and warehouse, without `search:tenant_wide`, re-opened a finding naming neither origin and got its existing case although the read was 404. GREEN: 404 on both operations, nothing written; a tenant-wide reader of every scope still opens and re-opens it. |
| AC-CAS-01-01…06 | `apps/api/src/finding-cases/finding-cases.unit.spec.ts`, `apps/api/src/finding-cases/finding-case-guard.unit.spec.ts` | GREEN: 12 of 12 pass (the body and path guard rows moved to their own file to keep each file under 300 lines). |
| AC-CAS-01-01…06 | `apps/api/src/finding-cases/finding-cases.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Round 1: the concurrent-open row now requires exactly one 201 and one 200 with the same case id (it accepted a 409 before), and a wildcard ACCOUNTANT without `search:tenant_wide` gets 404 on both operations for an opened finding naming neither origin. Listed in `apps/api/test-manifest/850-finding-cases.txt` for the isolated gate. |
| AC-CAS-01-08/09 | `apps/web/src/tests/finding-case-decode.test.ts` | Slice B. RED with every 404 read as "not opened": an unknown or out-of-scope finding offered the open. GREEN: only `CASE_NOT_OPENED` is the empty state. |
| AC-CAS-01-09 | `apps/web/src/tests/finding-case-state.test.ts` | Slice B. RED with the open offered after a 404 open answer. GREEN: no open action, the read view stays. |
| AC-CAS-01-07…11 | `apps/web/src/tests/finding-case-{decode,requests,state}.test.ts` | Slice B GREEN: 17 of 17 pass with `bun test` from `apps/web`. |
| AC-CAS-01-07…11 | `apps/web/e2e/finding-case.interactions.spec.ts` | Slice B. Written and type-checked; Playwright is not run locally (no Node by rule), CI runs it. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAS-01 --file docs/product-spec/work-items/FEAT-CAS-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/finding-cases/finding-cases.unit.spec.ts src/finding-cases/finding-case-guard.unit.spec.ts src/finding-cases/finding-cases.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `cd8fb7a8` | CHANGES_REQUIRED | P1: a repeated open returned an existing case to a wildcard actor without `search:tenant_wide` whose read was 404 → the open now applies the read rule as well as the write rule (D6). P1: the concurrent-open integration row accepted 409 → it now requires one 201 and one 200 with the same case id. |
| 2 | `62608b8b` | CHANGES_REQUIRED | P1: after merging main, FEAT-RET-06's `R1_RETURN_GOODS` discrepancy type was missing from the `FindingCase.finding.type` contract enum, so opening or reading a case of such a finding returned a body outside the contract → the enum (OpenAPI and generated types) now includes `R1_RETURN_GOODS`; such a finding has a case like every other finding (BR-CAS-01). No code path changed: the view passes the stored type through. |
| B1 | `d6255825` | CHANGES_REQUIRED | P1 (AC-CAS-01-10, D11): on a 401 the screen kept the lookup code in its own state, but logout makes AppShell drop its chrome for non-root paths, which remounts the page, so sign-in showed no code → the code now crosses the remount in a tab-memory handoff (`session-handoff.ts`) keyed by finding id and a one-way fingerprint of the ended token (never the token), taken once by the signed-out mount, discarded by a mount under another session and after 5 s; unit `finding-case-handoff.test.ts`, and an e2e row that mounts the screen inside the real AppShell. P2 noted, not changed: the fallback lookup code is not sent as `x-correlation-id` because the API's CORS `allowedHeaders` does not admit that header. |
| 3 | pending | pending | — |

## Residual limitations

Cases can be opened only once findings exist; the audit run that produces them is another feature. A finding with a negative or out-of-range amount cannot be opened until its data is corrected (D5). The HTTP + PostgreSQL suite was not executed locally.

## Follow-up: finding case presentation (2026-12-10)
- Use the shared icon header, status pills, white section cards, empty states and separate semantic money tiles.
- Keep lookup codes and the recorded opener available behind technical disclosures; requests, grants and case actions are unchanged.
