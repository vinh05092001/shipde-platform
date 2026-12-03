# FEAT-EXC-02 — Operators work the most urgent delivery exceptions first

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-02` |
| Feature ID | `FEAT-EXC-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 71, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`) and the foundation `exception_cases` and `shipments` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice B, 2026-12-03; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked case exposes another shop's or another warehouse's shipments and COD; a wrong order makes operators miss a carrier deadline. Read-only: no write, no carrier call. |
| Allowed paths | `apps/api/src/exceptions/**`, one import line in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, the `INACTIVITY_DAYS` export in `apps/api/src/session/session.service.ts`, `apps/api/test-manifest/650-exception-workbox.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/app/exceptions/page.tsx`, `apps/web/src/features/exceptions/**`, one target in `apps/web/src/components/shell/navigation.ts`, `apps/web/e2e/exception-workbox*.ts` and the test match in `apps/web/playwright.interactions.config.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-exc-02-b` |
| Implementation checkout | A1 on `feat/feat-exc-02-a1` in `.worktrees/exc02-a1` from main `2c72d9d7`; Slice B `.worktrees/exc02b` from main `7279d0f3`. |
| Pull Request | A1 #763 (merged). Slice B pending, proposed title `[FEAT-EXC-02] Slice B: operators work open delivery exceptions from the /exceptions workbox`. |

## Business outcome

Operations staff open one workbox and see their shop's open delivery exceptions with the most urgent first: cases past or near their deadline at the top and, among equally urgent cases, the one holding more cash on delivery. Each row says how much COD is at stake, whether the case is overdue, due soon or on track, and who owns it. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-EXC-01 Exception workbox](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-EXC-02: prioritized workbox by COD value, age, attempts and SLA. |
| [Business rules, BR-EXC-01](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Exception priority considers COD, age, attempts, SLA and return risk. |
| [SCR-EXC-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Filters type, carrier, warehouse, age, COD, attempts, owner, due state; columns priority, waybill, status, age, COD, attempts, owner, recommended action. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/exceptions` resource: workbox, assignment and recovery actions; session-derived tenant, page pagination, canonical errors. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | Shipment raises OperationalException (`exception_cases`). |

## Preconditions and dependencies

`exception_cases` and `shipments` exist on main from the foundation schema; nothing writes cases yet (FEAT-EXC-01 detection is BACKLOG). This slice adds no table and no migration. The scope rule is the merged FEAT-SRC-01 order read rule (`apps/api/src/orders/order-scope.ts`), reused, not changed.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the read-only list.** `GET /api/v1/exceptions` only. Assignment, notes, snooze and resolve are FEAT-EXC-03; detection and `priority_score` computation are FEAT-EXC-01.
2. **D2 — Order.** Earliest `deadline_at` first (overdue cases come first because their deadline is earliest), then higher shipment `cod_amount`, then older case (`created_at`), then `id` for a stable page boundary. Delivery attempts and return risk are not stored yet (they need FEAT-TRK-03 mappings and FEAT-EXC-01), so they do not take part in A1. `priority_score` is returned as stored but not used for ordering, because no producer sets it yet.
3. **D3 — Default state filter.** Without `status`, finished cases (`RESCUED`, `RETURNED`, `UNRESOLVED`) are left out; `RETURNING` is still worked and stays. An explicit `status` returns exactly that state, finished ones included.
4. **D4 — Scope.** The merged order read rule, applied to the branch and warehouse stored on the case: the system Owner and holders of `search:tenant_wide` see every case of the shop; anyone else needs every dimension the case names to be granted, and a case naming neither is visible tenant-wide only. Stored references are row ids or codes and resolve as in FEAT-SRC-01 (a lowercase UUID names the row with that id first, anything else the row's code), so a granted row's code is not honoured when it equals the id of another, ungranted row. Empty scope denies. The query also requires the joined shipment to belong to the same shop.
5. **D5 — Permission and session.** `shipment:track_exceptions` (no new permission, no role change). The route has `SessionGuard` and `PermissionsGuard`; the service then re-reads, with ordinary reads in one RepeatableRead snapshot, the session (ACTIVE, not revoked, absolute expiry and the shared `INACTIVITY_DAYS` limit), the user, role, permissions and grants. No `FOR UPDATE`: a read must not queue behind role administration. A session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
6. **D6 — Due state.** Computed at the database clock read in the same snapshot (`meta.evaluated_at`): `OVERDUE` once the deadline has passed, `DUE_SOON` within 4 hours, else `ON_TRACK`. COD is integer VND.
7. **D7 — Errors and caching.** A catch-all module filter rebuilds canonical errors (string code and message, boolean retryable, well-formed next_action, `fields` from string members only), maps other HTTP errors by status (5xx to 503) and anything else to 500 with one structured log line naming only the error class (a non-UUID client correlation id is withheld). Every response, success or error, is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body is answered 400 `VALIDATION_ERROR` by a route-scoped guard registered in `applyBodyParsers` before the global JSON parser, without reading it.
8. **D8 — Slice B is the list part of SCR-EXC-01.** A new `/exceptions` route (nav target "Ngoại lệ giao hàng", `shipment:track_exceptions`) reads `listExceptionWorkbox` with the two filters A1 serves (type, status) and page paging (50 per page). Columns: urgency (due badge with label plus deadline), waybill and carrier, type, case and shipment status, age at `meta.evaluated_at` (the floor of the exact difference in whole minutes, fractional seconds compared digit by digit with no rounding, and 0 when not positive; review round 6), COD in integer VND and owner. Attempts, recommended action, the remaining filters and the detail drawer wait for A2, FEAT-TRK-03 and FEAT-EXC-03; the legacy `/?view=exceptions` prototype tab is left untouched.
9. **D9 — Access and 403.** Access is resolved the way the app shell does (GET `/me` and `/roles`, `resolveRolePermissions`), never from the login payload; without the permission the forbidden state shows and the list is never requested. A list 403 locks the screen from its status line on, before the body, also when it answered a superseded request, and nothing more is requested. A superseded list or access-check (`/me`, `/roles`) request is never cancelled before its status line: it is only marked stale, so its 403 still locks and its 401 still signs out exactly like a current request; any other answer to it is dropped and its body read cancelled after the headers (review round 3).
10. **D10 — 401.** The status line decides, before the body is read: a list 401 ends the session at header arrival, also for a superseded request, and from then on that request is no longer aborted so its body can still supply `meta.correlation_id` (shown when it arrives; the `x-correlation-id` header, if any, until then). The screen signs out only when the token that got the 401 is still the stored one; a stale tab (another tab stored a newer session) keeps that session and offers a reload. The sign-in-again state and correlation id live in module memory (`session-end.ts`), bound to the exact token that got the 401 and discarded when the page sees any other token, because signing out makes AppShell remount the page (review round 1). Every write to that record is token-checked: the store remembers the last token the page signed in with (kept while signed out), and a report (status line or body) for any other token is a no-op, never signing out and never replacing a record bound to another token, so an older session's late 401 body cannot erase a newer session's correlation id (review round 2). Per token the first 401 owns the record: a later report changes only its lookup code, only when it comes from the same request, and only to fill a missing id or to replace a client-generated fallback with a server-sent id; a server id is never replaced and another request's id is never taken (`replacesLookup`; the 403 lock follows the same rule). AuthProvider reports every auth change to the store whichever page is mounted, so a sign-in on another page discards an older session's record, and signed out the page shows only a record made during the latest sign-in (review round 4). Every HTTP request has its own request id: the access check is two requests (`/me`, `/roles`), each with its own id and client fallback code, so a later `/roles` 401 or 403 can neither replace nor fill the lookup code of `/me`'s earlier answer (review round 5). Every error, unavailable and 401/403 state keeps the lookup code of the request that produced it, with one precedence everywhere: body `meta.correlation_id`, then the `x-correlation-id` header, then that request's own client fallback; this includes a failed access check (`/me` or `/roles` non-2xx other than 401/403, an off-contract 200 or a network error), whose error panel shows the failed request's code with retry, and the body of an access-check 401 or 403, which fills its own request's status-line report under `replacesLookup`. A missing permission on two good answers is not an error and shows the forbidden state with no code (review round 6). The two access-check requests never wait for each other: each 401 or 403 body is applied to its own request's report (session-end record or lock) as soon as that request's body is read, and the first request to fail decides the access answer with its own code, so a stalled `/roles` cannot hold back `/me`'s denial code or failure (review round 7); only `allowed` and a missing permission need both answers. Scope boundary (review round 8, coordinator decision): before any page mounts, the shared `AppShell` on main loads its own navigation (`/me`, `/roles`) and shows its skeleton until both settle; that wait is the app shell's behaviour for every route, is not changed by this slice and is tracked as a platform follow-up (the shell should settle on the first failing navigation request). This slice's guarantees start once the workbox is mounted. Nothing else outlives the session: the list is mounted with `key={token}`.
11. **D11 — Contract decoding.** The decoder accepts exactly what OpenAPI publishes (review round 4): `ExceptionWorkItem` is closed, so exactly its keys; UUID formats, enums, `cod_amount` integer from 0 (also a safe integer: a larger JSON integer cannot be read back exactly and money is never shown rounded), `priority_score` any integer, `tracking_code` any string, `warehouse_id` and `branch_id` any string or null (the empty string included), RFC 3339 date-times on a real calendar day with seconds below 60 (a leap second cannot be formatted by the browser; the API never emits one). One strict parser (`timestamp.ts`, pure integer arithmetic, no `Date.UTC`) judges every date-time: year 0000-9999, real Gregorian calendar day, hour 00-23, minute and second 00-59, offset hours 00-23 and minutes 00-59, `T`/`Z` in either case; the parser returns an exact instant (whole epoch seconds plus the fraction's digits as written, never truncated to milliseconds or turned into a float), and the same instant feeds the deadline (shown in Vietnam time, UTC+07:00, with the real four-digit year) and the case age (review round 6), and both render "—" instead of throwing for a value it rejects (review round 5). The envelope and `meta` are open, so extra keys are allowed; `meta.correlation_id` is any string, and lookup codes in error bodies and the `x-correlation-id` header are any non-blank string. The answer must also belong to the request: the requested page and page size, and items matching the requested filters (no finished case without `status`). An empty tracking code shows as "—". Anything else is an error with retry, never partial data; server text is never shown.

## Author boundary and scope

In scope: `GET /api/v1/exceptions` with `type`, `status`, `page`, `page_size`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: carrier, warehouse, age, COD, attempts, owner and due-state filters; recommended action; the detail drawer; any write; the SCR-EXC-01 screen (Slice B, D8).

## Business rules and edge cases

- The tenant comes only from the session; an unknown query key such as `merchant_id` is rejected with 400 naming `query`.
- Validation errors name the field and never echo submitted values. Repeated parameters are rejected.
- The list is bounded (default 50, max 200, page at most 100000).
- COD leaves as an exact integer VND number. A stored amount below 0 or above the safe-integer range fails the request closed with 500 INTERNAL_ERROR (not retryable, logged once by class name) instead of being rounded or sent negative.

## API, event and data impact

New operation `listExceptionWorkbox` and schemas `ExceptionType`, `ExceptionCaseStatus`, `ExceptionWorkItem`, `ExceptionWorkboxResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to an existing operation. `INACTIVITY_DAYS` becomes an export of the session service (same value).

## WHERE (key files)

- `apps/api/src/exceptions/exceptions.controller.ts:25` — route, guards, permission and no-ETag response.
- `apps/api/src/exceptions/exceptions.service.ts:63` — one snapshot: live actor, scope, clock, ordered page.
- `apps/api/src/exceptions/exceptions-scope.ts:17` — granted references and the case scope filter; due state.
- `apps/api/src/exceptions/exceptions-actor.ts:49` — non-locking in-snapshot session and permission re-read.
- `apps/api/src/exceptions/exceptions-input.ts:44` — strict query validation.
- `apps/api/src/exceptions/exceptions.filter.ts:66` — catch-all canonical envelope.
- `apps/api/src/exceptions/exceptions-body-guard.ts:20` — GET-with-body guard.
- `apps/web/src/features/exceptions/exceptions-api.ts:1` — Slice B strict decode, status-first errors.
- `apps/web/src/features/exceptions/access-check.ts:1` — Slice B `/me` + `/roles` access with each request's lookup code (review round 6), each request settled on its own (review round 7).
- `apps/web/src/features/exceptions/useExceptionWorkbox.ts:1` — Slice B access, query, 403 lock and stale-answer drop.
- `apps/web/src/features/exceptions/ExceptionWorkbox.tsx:1` — Slice B filters, table and states.
- `apps/web/src/app/exceptions/page.tsx:1` — Slice B route and 401 handling.
- `apps/web/src/features/exceptions/session-end.ts:1` — Slice B 401 record: token-checked, first 401 owns the lookup code.
- `apps/web/src/context/AuthContext.tsx:270` — every auth change reaches the 401 record (review round 4).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-02-01 | A1. The owner lists a shop with overdue, due-soon, later and finished cases. | 200; open cases only, earliest deadline first, higher COD first on equal deadlines; due_state, COD and carrier per row; no-store, no ETag, meta with correlation, page and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-02-02 | A1. A user granted one warehouse lists the same shop. | Only cases whose warehouse (stored by id or by the granted row's code) is granted; cases of other warehouses and cases naming no place are hidden. | unit + integration |
| AC-EXC-02-03 | A1. Another shop's owner lists. | Only that shop's cases; neither shop sees the other's. | integration, HTTP + PostgreSQL |
| AC-EXC-02-04 | A1. Type and status filters, paging and invalid values. | Filters and pages applied; an invalid or unknown parameter gives 400 naming the field without echoing it. | unit + integration |
| AC-EXC-02-05 | A1. No session, a role without the permission, a body on the GET, a revoked session, an unexpected error. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN, 500 without detail; all with meta.correlation_id and no-store. | unit + integration |
| AC-EXC-02-06 | B. An operator with `shipment:track_exceptions` opens `/exceptions`, filters by type or status and pages. | Rows in API order with due badge and label, waybill, carrier, type, case and shipment status, age, integer VND COD and owner; filters and paging send `type`, `status`, `page`, `page_size`; empty state names the next step; 400 offers clearing the filters. | Playwright interactions (stubbed routes) |
| AC-EXC-02-07 | B. A role without the permission, or a list 403. | Dedicated forbidden state; without the permission no list request is sent; a 403 locks the screen and nothing more is requested. | Playwright interactions (stubbed routes) |
| AC-EXC-02-08 | B. A 401, a stale-tab 401, an off-contract 200 or an unreadable `/me`. | 401 signs out only the session it answered and shows the correlation id; a stale tab keeps the newer session and offers a reload; an off-contract answer or failed access check is an error with retry, never partial data or server text. | Playwright interactions (stubbed routes) |

## UI states

No UI in A1. Slice B adds SCR-EXC-01's list at `/exceptions`: loading (skeleton), empty (with reload, clear-filters or previous-page action), data, validation (400: clear filters), error with correlation id and retry, forbidden (no permission or 403) and signed out (401) or stale-tab reload (D8–D11).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Workbox list (this branch) | Read-only list, contract, AC-01…05. About 525 production lines. |
| A2 — Full filters | Carrier, warehouse, age, COD range, owner and due-state filters; attempts once FEAT-TRK-03 maps failed-attempt events. |
| B — Screen (`feat/feat-exc-02-b`) | SCR-EXC-01 workbox list at `/exceptions`, AC-06…08. About 750 production lines (one screen: decode, access, states). |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on a unit row.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Slice B: record D8–D11 and AC-06…08; write the interaction spec and observe RED.
- [x] T06 — Slice B: implement the `/exceptions` screen; interactions GREEN.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] No audit row: a read-only list of the caller's own work; nothing sensitive is logged.
- [x] Money is integer VND; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/exceptions/exceptions.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-EXC-02-02 | `apps/api/src/exceptions/exceptions.unit.spec.ts` | RED with the shadowed-code filter removed: the ungranted row's id appeared among the granted references. GREEN: pass. |
| AC-EXC-02-01 (COD range, review round 1) | `apps/api/src/exceptions/exceptions.unit.spec.ts` | RED with `codVnd` as the unguarded `Number(amount)`: missing expected `CodAmountRangeError` for 9007199254740993n (6 of 7 pass). GREEN with the 0..MAX_SAFE_INTEGER guard: pass; the mapping gives 500 INTERNAL_ERROR, retryable false, one log line naming the class, while other failures stay 503 retryable. |
| AC-EXC-02-01, 04, 05 | `apps/api/src/exceptions/exceptions.unit.spec.ts` | GREEN: 7 of 7 pass. |
| AC-EXC-02-01…05 | `apps/api/src/exceptions/exceptions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/650-exception-workbox.txt` for the isolated gate. |
| AC-EXC-02-06…08 | `apps/web/e2e/exception-workbox.interactions.spec.ts` | RED with three mutations (permission check always allowed, finished-case check removed, stale-token check removed): 3 of 13 fail (forbidden before list, finished case in default list, stale-tab 401). GREEN: 13 of 13 pass with `--workers=1`. |
| AC-EXC-02-06, 08 (review round 1) | `apps/web/e2e/exception-workbox.interactions.spec.ts` | New test mounts the page inside the real AppShell; a 401 status line arrives with its body held back. RED on 223a2681: the sign-in panel never appears before the body (401 handled only after the body), and the unfiltered empty state has no "Tải lại hộp việc" action (2 of 2 fail). GREEN: sign-out and token cleared before the body, `corr-401` shown after AppShell's remount, one list request; empty state reloads; 14 of 14 pass with `--workers=1`. |
| AC-EXC-02-07, 08 (review round 3) | `apps/web/e2e/exception-workbox-supersede.interactions.spec.ts` | The unfiltered list request is held before its headers, the type filter changes and the replacement returns 200 with a row, then the held request answers 403 (one test) or 401 (the other). RED on 7f1e0985: 2 of 2 fail (the superseded fetch was aborted before its headers, so no lock and no sign-out; the aborted request also shows as failed). GREEN: screen locked with `corr-403`, or signed out with `corr-401` and the token cleared; 2 of 2 pass with `--workers=1`. |
| AC-EXC-02-08 (review round 2) | `apps/web/src/tests/exception-session-end.test.ts`, `apps/web/e2e/exception-workbox.interactions.spec.ts` | Store unit test with the exact interleaving (A's 401 status line signs A out, B signs in and gets a 401 with `corr-b`, A's body arrives last). RED on f7d60a8d: 2 of 5 fail (A's body replaced B's record with a stale A record; A's late status line replaced the record after B signed in). GREEN: 5 of 5 pass. New interaction test signs in again in the same tab through the real `login()`, holds both 401 bodies and releases A's last; B's `corr-session-b` stays. 15 of 15 pass with `--workers=1`. |
| AC-EXC-02-08, D11 (review round 4) | `apps/web/src/tests/exception-session-end.test.ts`, `apps/web/src/tests/exception-workbox-decode.test.ts` | Store test with the exact sequence (replacement request's 401 then body `corr-current`, then the superseded request's 401 with no header and a client fallback). RED on 202e07e9 sources: the fallback UUID replaced `corr-current`. Sign-in elsewhere test (A's 401, B signs in and out on other pages, back to `/exceptions`): RED with the latest-sign-in check removed (1 of 11 fail). Decoder test with contract-edge values (`warehouse_id: ''`, `branch_id: ''`, `tracking_code: ''`, extra envelope keys, any `correlation_id`, `priority_score` 2^60 and negative): RED on 202e07e9 sources 3 of 4 fail. GREEN: 11 of 11 and 4 of 4; both exception interaction specs 17 of 17 with `--workers=1`. |
| AC-EXC-02-08, D10, D11 (review round 5) | `apps/web/src/tests/exception-access-requests.test.ts`, `apps/web/src/tests/exception-timestamp.test.ts` | Access-check test with stubbed fetch (`/me` 401 or 403 first with no header, `/roles` later with `corr-roles`): RED with one shared id restored in `loadAccess` (3 of 3 fail), GREEN 3 of 3 (record keeps `/me`'s fallback; `/roles` cannot fill `/me`'s 403 lock). Table-driven parser test (years 0000, 0099, 0100, 1900, 2000 leap days, offsets, case, out-of-range fields) plus decoder, deadline renderer and case age: RED on 8105b12b sources 4 of 5 fail (`0099` rejected, deadline shown `10:10 02/01/99`), GREEN 5 of 5; decode 4 of 4 and store 11 of 11 still pass; both exception interaction specs 17 of 17 with `--workers=1`. |
| AC-EXC-02-06, D8, D10, D11 (review round 6) | `apps/web/src/tests/exception-timestamp.test.ts`, `apps/web/src/tests/exception-access-requests.test.ts`, `apps/web/e2e/exception-workbox.interactions.spec.ts` | Age table (`00:00:00.0009Z` → `00:01:00.0001Z` is 59.9992 s, 60.0008 s, exactly 60 s, 20+ fraction digits, trailing zeros, borrow across the second and the minute, offsets, zero and negative age, hour and day boundaries): RED on e8613bcd sources 1 of 7 fail (`1 phút` for 59.9992 s), GREEN 7 of 7. Access-check lookup code (`/me` 500 with `x-correlation-id: corr-me` and `/roles` 200; body code over header; blank body code and network error give that request's own fallback; off-contract 200 and 204; a 403 or 401 body filling its own request's code): RED on e8613bcd sources 6 of 9 fail, GREEN 9 of 9; store 11 of 11 and decode 4 of 4 still pass. The `/me` 503 interaction now also asserts `corr-503` on the access error panel; both exception interaction specs 17 of 17 with `--workers=1`. |
| AC-EXC-02-08, D10 (review round 7) | `apps/web/src/tests/exception-access-requests.test.ts`, `apps/web/e2e/exception-workbox-supersede.interactions.spec.ts` | `/roles` stubbed as a never-resolving promise: `/me` 401 (no header, body `corr-me`) reaches the session-end record as a server code; `/me` 403 body `corr-me` fills the lock and the check answers `forbidden` without `/roles`; `/me` 503 `corr-503` decides `unavailable` without `/roles`. RED on 97ac0359 `access-check.ts` 3 of 12 fail, GREEN 12 of 12 (the two round-5 tests now wait for `/roles`' later status line, since `/me` decides at once). Interaction: `/roles` route never fulfilled, `/me` 401 shows `corr-401` on the sign-in panel and `/me` 403 shows `corr-403` on the forbidden panel; both exception interaction specs 19 of 19 with `--workers=1`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-EXC-02 --file docs/product-spec/work-items/FEAT-EXC-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/exceptions/exceptions.unit.spec.ts src/exceptions/exceptions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- Slice B review round 1 (Codex, 223a2681): CHANGES_REQUIRED. P1 401 handled only after the body: fixed, decided at the status line and never aborted afterwards (D10). P1 correlation id lost on AppShell remount: fixed, module-memory record bound to the 401's token. P1 unfiltered empty state had no next step: fixed, "Tải lại hộp việc" action and guidance.
- Slice B review round 2 (Codex, f7d60a8d): CHANGES_REQUIRED. P1 an older session's late 401 body replaced the newer session's record and erased its correlation id: fixed, every store write is token-checked against the page's last signed-in token and a record bound to another token is never replaced (D10); the other write paths (late status line, access-check 401, rejected-body report) go through the same check, and the hook's local state is per-mount (`key={token}`) with stale list answers already dropped by query identity.
- Slice B review round 3 (Codex, 7f1e0985): CHANGES_REQUIRED. P1 a filter change aborted the superseded list fetch before its headers, so its 403 or 401 never took effect (D9, D10): fixed, superseding never cancels before the status line; the request is marked stale, its 401 and 403 apply exactly like a current request's (401 through the token-checked store), and any other status is dropped with the body read cancelled after the headers. The access check (`/me`, `/roles`) follows the same rule and reports each status line as it arrives.
- Slice B review round 4 (Codex, 202e07e9): CHANGES_REQUIRED. P1 a superseded request's later 401 replaced the server's correlation id with a client UUID: fixed, the first 401 per token owns the record and only the same request may fill a missing id or upgrade a client fallback to a server id (D10); the 403 lock uses the same rule; the store is also told of every auth change by AuthProvider, so a sign-in on another page discards an older record (coordinator item from the COD ledger review). P1 the decoder rejected `warehouse_id: ''`: fixed, every field re-derived from OpenAPI (D11); also relaxed `branch_id`, `tracking_code` (empty allowed), `priority_score` (any integer), open envelope and `meta` (extra keys), `meta.correlation_id` and error/header lookup codes (any string, blank treated as missing).
- Slice B review round 5 (Codex, 8105b12b): CHANGES_REQUIRED. P1 `/me` and `/roles` shared one request id, so a later `/roles` 401 or 403 could replace or fill `/me`'s lookup code: fixed, `loadAccess` gives each HTTP request its own request id and fallback (D10); every other request id site (one list request per id) re-checked. P1 the decoder rejected `0099-01-02T03:04:05Z` because `Date.UTC` maps years 0000-0099 to 19xx: fixed, one strict RFC 3339 parser and a never-throwing renderer for every date-time in the feature (`timestamp.ts`, D11); the deadline renderer no longer uses Intl (which showed `02/01/99`) and the case age no longer uses `Date.parse`.
- Slice B review round 6 (Codex, e8613bcd): CHANGES_REQUIRED. P1 the case age truncated fractional seconds to milliseconds before subtracting, so 59.9992 s showed `1 phút`: fixed, `parseTimestamp` returns an exact instant (integer epoch seconds plus the fraction digits as written) and the age is the floor of the exact difference in whole minutes, the fractions deciding only a one-second borrow (D8, D11). P1 a failed access check dropped the server's lookup code (`/me` 500 with `x-correlation-id` showed retry with no code): fixed, `loadAccess` (now `access-check.ts`) returns the deciding request's code with the list's precedence (body, header, that request's fallback) and the access error panel shows it (D10). Same class audited across the workbox: an access-check 401 or 403 body now fills its own request's report (it was never read), the forbidden state shows the 403's code; list errors, validation, decode failures and network errors already carried a code.
- Slice B review round 7 (Codex, 97ac0359): CHANGES_REQUIRED. P1 `loadAccess` waited for both `/me` and `/roles` before forwarding a 401/403 body's lookup code, so a `/me` 401 (body `corr-me`, no header) with a stalled `/roles` left the sign-in panel on the client fallback and a `/me` 403 left the forbidden panel without a code: fixed, each request forwards its own denial through `onDenial` as soon as its body is read (same `replacesLookup` ownership and token checks in the hook), D10. Same class audited in `access-check.ts` and `useExceptionWorkbox.ts`: the access answer itself also waited for the sibling (a `/me` 503 or off-contract answer with a stalled `/roles` stayed loading) → the first request to fail now decides with its own code; the list path is a single request and has no sibling coupling.
- Slice B review round 8 (Codex, 6159d304): CHANGES_REQUIRED. P1 a stalled `/roles` keeps the shared `AppShell` skeleton on a direct load, so the workbox never mounts: coordinator decision, out of this slice's scope. `AppShell.tsx` is unchanged from main and gates every route the same way; changing the shell's navigation load is a platform change tracked as a follow-up, not part of FEAT-EXC-02 B (D10 scope boundary). No code change.
- Slice B review round 9: pending.

## Residual limitations

The workbox stays empty in production until FEAT-EXC-01 creates cases. Attempts and return risk do not yet affect the order (D2). The HTTP + PostgreSQL suite was not executed locally. Slice B is proven against stubbed routes only; the 401 status-line path is driven by an in-page fetch stub that holds the body back, and the superseded-request 403/401 path is driven by holding the stubbed route before its headers. A stale access check (`/me`, `/roles`) follows the same code path as the list; only its per-request ids have a unit test (stubbed fetch), not an interaction test.
