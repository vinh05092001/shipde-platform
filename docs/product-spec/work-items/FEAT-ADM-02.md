# FEAT-ADM-02 — Ship Dễ operators can see stuck and dead-letter background jobs

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADM-02` |
| Feature ID | `FEAT-ADM-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 131, S11, EPIC-REPORT (Reporting, billing and administration) |
| Dependencies | `TASK-FOUND-04` (MERGED). Uses the merged outbox (`outbox_events`, TASK-FOUND-04), sessions (`FEAT-AUTH-06`) and the PLATFORM_ADMIN role (`FEAT-AUTH-02`). Depends on no open branch. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice A2, 2026-12-03; Slice B, 2026-12-03; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `MEDIUM` — cross-tenant platform data; A1 read-only; A2 changes one outbox row per audited operator command, no payload, money or carrier side effect |
| Allowed paths | Listed under Author boundary. |
| Reviewer | Codex — fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-adm-02-b` |
| Pull Request | A1 merged (#738); A2 merged from `feat/feat-adm-02-a2-requeue-discard` (#841). Slice B not yet opened; proposed title `[FEAT-ADM-02] Slice B: platform operators read the outbox queue and its dead letters at /admin/jobs`. |

Authored in `.worktrees/adm02-a1` on base `d5d495ed` (origin/main). A2 authored in `.worktrees/adm02a2` on base `7279d0f3` (origin/main); A1 merged from `feat/feat-adm-02-a1` in #738.

## Business outcome

A Ship Dễ platform operator handling an incident can see how much background work is waiting, in flight or exhausted (dead letter), and which events failed, oldest first, with their attempt count and originating correlation ID. They can tell a growing backlog from a handful of poisoned events and hand the correlation ID to engineering, without reading any shop's business data. Safe retry and dead-letter recovery build on this view in A2. [Catalog §11 FEAT-ADM-02](../docs/01-product/MASTER-FEATURE-CATALOG.md#11-reporting-billing-and-administration) · [Primary navigation: Quản trị Ship Dễ → Job/queue](../docs/03-ux/INFORMATION-ARCHITECTURE.md#primary-navigation)

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog §11](../docs/01-product/MASTER-FEATURE-CATALOG.md#11-reporting-billing-and-administration) | FEAT-ADM-02: inspect, retry safely and dead-letter recovery. |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md#primary-navigation) | "Quản trị Ship Dễ → Job/queue" is a platform area, separate from shop configuration. |
| [Actors](../docs/01-product/ACTORS-PERSONAS.md) | SYSTEM_ADMIN: platform configuration and incident response; no default business-data browsing. |
| [Observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#observability) | Metrics: queue depth, retries, dead-letter count. Alerts: queue backlog/dead-letter. Logs: no unmasked PII. |
| [Retry policy](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#retry-policy) | Safe retry and bounded attempts; recovery commands are A2. |
| [FEAT-COM-09 D5](FEAT-COM-09.md) | Notification email recovery has its own screen `SCR-COM-09-JOBS`; FEAT-ADM-02 owns the other job/queue operations. |
| [Admin shops (FEAT-AUTH-02)](FEAT-AUTH-02.md) | Precedent: platform operations are authorized by the PLATFORM_ADMIN role, not by a tenant permission. |

## Preconditions and dependencies

`outbox_events` (status PENDING / PROCESSING / PUBLISHED / FAILED, attempts, last_error, correlation_id, index `(status, scheduled_at)`) and `OutboxService.recordFailure`, which moves an event to FAILED once attempts are exhausted, are on main. Sessions with the inactivity rule and the PLATFORM_ADMIN user role are on main. No other open branch is required.

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The sources leave the following open; Claude decided them under the Operator's standing authorization (2026-12-02). The Operator may override; the dependent rows then change before A2.

1. **D1 — Audience.** An active PLATFORM_ADMIN user without a shop (`merchant_id` null). `SessionGuard` proves the session; the service then re-reads the session (ACTIVE, not revoked, before expiry and the `inactivityThreshold` exported by `SessionService`) and the user role and status with ordinary reads inside the read transaction. No `PermissionsGuard`: the tenant permission catalog has no platform capability and the outbox has no tenant, as in FEAT-AUTH-02. Shop users, including owners, get 403. Rationale: the queue is platform data; the RBAC matrix's Ship Dễ operator column covers shop data under consent, which this view does not show. Read-only, so no FOR UPDATE locks.
2. **D2 — Consistency.** Counts and the page are read in one RepeatableRead transaction after authorization, so `meta.total` equals the count for the requested status.
3. **D3 — Statuses.** PENDING, PROCESSING and FAILED are inspectable; FAILED is the dead letter (attempts exhausted). PUBLISHED is history, not queue work, and is rejected. Default FAILED. Oldest `scheduled_at` first, then id.
4. **D4 — Disclosure.** A closed item: id, event_type, status, attempts, version (A2, D8), `has_error`, correlation_id, created_at, scheduled_at. Payload and `last_error` are never returned (they can hold recipient or provider text). `event_type` is returned only when it is a plain name, else null. A stored correlation ID is returned only in UUID form, else null, because a client may have sent a phone number as its correlation ID.
5. **D5 — Validation.** Query values are type-checked before any pattern, validated only after authorization, and errors name fields only. `page` 1..100000 (documented inline), `page_size` 1..200 default 50 (shared `PageSize`).
6. **D6 — Placement and transport.** New `admin-jobs` module, route `GET /api/v1/admin/jobs/outbox-events`, its own catch-all filter. Success and error bodies are written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304. Failures log only the error class, with the correlation ID only in UUID form (`withheld:<uuid>` otherwise).
7. **D7 — Commands (A2).** `POST /admin/jobs/outbox-events/{id}/requeue` and `/discard` take exactly `{"expected_version": n}`, the event version the operator saw in the list (D8). The event is read and one conditional update then applies only while the row is still FAILED at that exact version, so a repeat, a moved event or any later state of the event changes nothing and gets 409 `STALE_OUTBOX_EVENT`. The body is matched on its raw text (no fraction, exponent, duplicate or extra key; at most 15 digits) after authorization; an id that is not a UUID or not an event gets 404.
8. **D8 — Requeue and discard semantics (rewritten in round 2).** An attempt count cannot serve as the precondition: the dispatchers increment `attempts` while the smoke worker overwrites it with the new BullMQ job's `attemptsMade`, so the count can fall and repeat across rounds. Instead `outbox_events.version BIGINT NOT NULL DEFAULT 0` (additive) is maintained by a `BEFORE UPDATE` trigger that sets `NEW.version = OLD.version + 1` on every update, whoever makes it (dispatcher, worker, recovery or command) and whatever the update sets, so no worker or dispatcher code changes and no code writes it (no other trigger exists on `outbox_events`). The A1 list item and the command responses expose `version`; every later state of an event has a strictly larger version, so an old command can never match it (409 `STALE_OUTBOX_EVENT`, no audit row). `attempts` stays exactly as stored: the attempts of the current dispatch round, not a cumulative count. Requeue sets PENDING, due now, keeps `last_error` and starts a new round at `attempts` 0 (the dispatchers' limit of 3 is per round), so it buys one more round. Requeue is limited to event types whose worker may run again safely, today only the queue smoke event; notification events get 409 `OUTBOX_EVENT_NOT_REQUEUEABLE` because their BullMQ job id repeats per attempt and a resend could duplicate an email (recovery is FEAT-COM-09). Discard sets a new `DISCARDED` status (additive enum migration) that no dispatcher reads, for any dead letter. The audit row records status, attempts and version before and after.
9. **D9 — Transport (A2).** A route-scoped reader in `applyBodyParsers` reads at most 1 KB (canonical 413 above), keeps the text for the service and rewrites an undecodable id (`%FF`) to a fixed unknown one, so the guards run first and the answer is the canonical 404.
10. **D10 — Concurrency.** READ COMMITTED transaction: the operator's user row is locked `FOR SHARE` first, so a concurrent suspension either waits for the command or is seen by it; then the A1 session and role re-read; then the conditional update, which PostgreSQL re-checks on the locked row.
11. **D11 — Audit.** One `audit_logs` row per applied command, platform-level (`merchant_id` null): action `OUTBOX_EVENT_REQUEUED` or `OUTBOX_EVENT_DISCARDED`, entity `OutboxEvent`, old and new status, attempts and version only (version per D8), reason `correlation_id:<uuid>` only when the request correlation is a UUID. Rejected commands write none.

## Author boundary

Claude authors A1: a bounded read on merged code with no side effect; Codex reviews. A1 paths:

- `apps/api/src/admin-jobs/**`, one module registration in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, the exported `inactivityThreshold` helper in `apps/api/src/session/session.service.ts`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-ADM-02 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 paths: `apps/api/src/admin-jobs/**`, one registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1670-admin-jobs-commands.txt`, the `DISCARDED` value and the `version` column and its trigger (D8) in `prisma/schema.prisma` with their migrations, the `OutboxStatus` constant in `packages/contracts/src/index.ts`, plus the A1 contract and docs paths. B adds `apps/web/src/app/admin/jobs/page.tsx`, `apps/web/src/features/admin-jobs/**`, `apps/web/src/tests/admin-jobs-outbox-command.test.ts`, `apps/web/e2e/admin-jobs*.ts`, the test match in `apps/web/playwright.interactions.config.ts`, and this Work Item, its register row and traceability row.

## Slice sizing rule

A1 is about 330 hand-written production lines (module about 230, OpenAPI about 110, wiring and helper about 10); generated contracts are outside the estimate. A2 is about 420 (commands about 300, OpenAPI about 110, schema and wiring about 10). Every file stays under 300 lines.

## In scope

A1: the guarded read with per-status counts, one status page, closed projection, field-only validation, canonical errors with `meta.correlation_id`, OpenAPI and generated types, unit tests and Supertests.

A2: requeue and discard of one dead letter with the attempt-count precondition, audit row, strict body, canonical 400/404/409/413, migration, OpenAPI, unit tests and Supertests.

## Out of scope

Editing an event or its payload; bulk requeue; requeue of notification events (FEAT-COM-09); worker or dispatcher changes; BullMQ queues; notification delivery recovery (FEAT-COM-09); UI (B); alerts and metrics export.

## Business rules and edge cases

- Every request re-reads the session and role in the read snapshot; a session revoked, expired or idle past the limit gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
- Shop users and suspended operators get 403 without data, before query validation.
- Payload, error text, non-UUID correlation and odd event types never leave the server, in bodies or logs.
- An empty status returns an empty page with zero total. A page past the end returns an empty page.
- Repeated GETs are safe and change no event.
- A2: a command applies only to a FAILED event at the version the operator saw; anything else is 409 and writes nothing. Every later change to the event raises its version, so the original command replayed after the event fails again gets 409, even when the attempt count matches.

## Constitution check

- [x] **Tenant scope**: no tenant data is returned; the outbox is platform-owned and the view excludes payloads. Shop sessions are denied.
- [x] **RBAC & permissions**: `SessionGuard` plus a live PLATFORM_ADMIN re-read in the transaction (D1).
- [x] **Audit & sensitive data**: no PII in responses or logs; a read is not a sensitive action, so no audit row. A2 writes one platform audit row per applied command with states, counts and a UUID-only correlation (D11).
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: no carrier operation.
- [x] **Tests at the lowest useful level**: projection, validation and error mapping by unit tests; HTTP + PostgreSQL for authorization and ordering.

## UI states

Slice B at `/admin/jobs`: loading, empty queue, counts per status, dead-letter list with local times, forbidden for non-operators, session-expired sign-in, 503 retry with correlation ID.

## Slice B — Job/queue screen (2026-12-03)

Base `ac11a2e6` (origin/main, A1 merged in #738). Read only: no button changes an event.

- **B1 Access.** The screen does not guess access from the login profile: a PLATFORM_ADMIN has no shop permission for the shell to resolve, so the API (D1) decides and the screen shows its answer. 403 shows the forbidden panel with the correlation ID and a "Kiểm tra lại quyền" re-read. No navigation entry is added: `getNavigation` hides every target from a session without shop permissions, so the existing "Job/queue" link stays as it is and the page links to the notification recovery screen.
- **B2 Status first.** 401 and 403 are decided on the status line, without reading the body (the exposed `x-correlation-id` header gives the ID). They apply even when the request was superseded or aborted after its status arrived, clear the list and the counts at once, and lock until a re-read. The lock is set synchronously with the denial and every denial or "Kiểm tra lại quyền" starts a new epoch: a 200 still in flight from before (even for a newer query) is dropped, so no count or row reappears until the recheck's own read answers.
- **B3 Session.** A 401 logs out only when the stored token is still the one that asked; a stale tab's 401 never wipes a newer login. The list is keyed to the stored token (re-read on `storage` events), so a sign-in elsewhere drops the previous answers. Nothing about the 401 is kept in memory, so an AppShell remount loses nothing. The sign-in link calls `logout()` (when no newer token is stored) before navigating. When another tab has stored a newer token, the link makes a full page load of `/` instead of a client-side navigation, because `AuthProvider` reads storage only on mount and would otherwise reopen the old account.
- **B4 Strict decode.** Items and `meta` are closed; `meta.status`, `page` and `page_size` must echo the request, `total` must equal the count for the status, every item status must match, the page holds exactly `min(50, max(0, total − (page − 1) × 50))` rows (D2: one snapshot), `event_type` is null or a plain name matching the API's own pattern (D4), date-times are RFC 3339 on a real calendar day with seconds below 60 and any four-digit year (0000–9999), `correlation_id` is a UUID or null, `version` (added by A2) is a safe integer ≥ 0. Anything else is the 503-style error, never partial data.
- **B5 Display.** Counts per status as toggle buttons (`aria-pressed`), FAILED first and default. Times in Asia/Ho_Chi_Minh. A null `event_type` or `correlation_id` shows a plain "not shown"/"no valid ID" text. `has_error` shows "Có lỗi (ẩn nội dung)"; error text never reaches the browser. Paging by `total`; a page past the end offers "Về trang đầu". A 400 offers "Về danh sách mặc định".
- **B6 AC-08 evidence (round 1, 2026-12-03).** AC-08 requires a browser journey against the live API. This slice proves the screen in Chromium with stubbed HTTP answers (the route path, query and bearer header are asserted by the stub) and the live route by the A1 HTTP + PostgreSQL Supertests (AC-01 to AC-03). The browser + live API journey is not part of this slice: GitHub CI does not run the `e2e/live` suite (no workflow invokes `test:live`) and it needs its own PostgreSQL, Redis and built apps, so it is tracked as `T05` and AC-08 stays open until it runs.
- **B7 Command denial lock (2026-12-06, base `a57dc747c`).** `POST /api/v1/admin/jobs/outbox-events/{id}/requeue` and `/discard` call the same D1 `authorizePlatformAdmin` check as `GET /api/v1/admin/jobs/outbox-events` (no distinct command-only privilege). `runOutboxCommand` therefore authenticates strictly with the caller's session `token` (never substituting a newer tab's `storedToken()`) and decides `401` and `403` on the status line without reading the response body (cancelling the body stream and keeping `x-correlation-id`). `OutboxQueue` routes command `401` and `403` into `useOutboxEvents.deny` synchronously (locking and bumping the epoch, clearing loaded FAILED rows, status counts, banners, and destructive row controls regardless of stale/aborted state). Late `200` list or command responses from an earlier epoch are dropped until `Kiểm tra lại quyền` (`recheck`), and B3 scoped `401` logs out only when `storedToken() === token` so a newer login in another tab is never cleared.

## API, event and data impact

- `GET /api/v1/admin/jobs/outbox-events?status&page&page_size` → `data[]` of `OutboxEventSummary`, `meta { correlation_id, status, page, page_size, total, counts { PENDING, PROCESSING, FAILED } }`. 400, 401, 403, 503. Additive.
- A2: `POST /api/v1/admin/jobs/outbox-events/{id}/requeue` and `/discard` with `OutboxEventCommandRequest` `{ expected_version }` → `OutboxEventCommandResponse` `data { id, status PENDING|DISCARDED, attempts, version, scheduled_at }`, `meta { correlation_id }`. 400, 401, 403, 404, 409, 413, 503. `OutboxEventSummary` gains the required `version` (A2). Additive.
- A2 migration `20261205090000_feat_adm_02_outbox_discarded`: `OutboxStatusEnum` gains `DISCARDED`. No event or job; dispatchers read only PENDING and PROCESSING.
- A2 migration `20261205090100_feat_adm_02_outbox_version`: `outbox_events.version BIGINT NOT NULL DEFAULT 0` and the `BEFORE UPDATE` trigger `trg_outbox_events_bump_version` (D8). Workers and dispatchers neither read nor write it; the A1 list and the commands report it.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADM-02-01 | A1. Operator lists FAILED with two dead letters (one with a phone-number correlation) and a PENDING event, then lists PENDING | 200 oldest first, counts and total, closed fields only, correlation null for the phone one, no payload or error text, no ETag; PENDING list shows the pending event; rows unchanged | integration, HTTP + PostgreSQL |
| AC-ADM-02-02 | A1. No token, and an operator session idle past the limit | 401 UNAUTHENTICATED without next_action; 401 SESSION_INVALID with LOGIN and matching correlation; no data | integration, HTTP + PostgreSQL |
| AC-ADM-02-03 | A1. A shop owner and a suspended operator send an invalid status | 403 FORBIDDEN without data, before validation | integration, HTTP + PostgreSQL |
| AC-ADM-02-04 | A1. Invalid status, page or page size, arrays and bounds | 400 VALIDATION_ERROR naming only the fields; defaults FAILED/1/50; a corrected request succeeds | unit and integration |
| AC-ADM-02-05 | A1. Project a row with error text, an odd event type and a non-UUID correlation | Closed DTO; marker text and phone number absent; UUID correlation lower-cased | unit |
| AC-ADM-02-06 | A1. Map guard and service errors | Typed fields pass through; SESSION_INVALID always has LOGIN; non-canonical bodies are rejected; logs keep only UUID correlation | unit |
| AC-ADM-02-07 | A2. Operator requeues a FAILED event at the version it saw, then repeats it; the event fails again (three worker failures, or mixed enqueue and worker failures) and the old command is replayed | One PENDING transition with an audit row; the stale repeat and every replay get 409 with no further audit row | integration, HTTP + PostgreSQL |
| AC-ADM-02-09 | A2. Operator discards a notification dead letter after a refused requeue and a stale count; unknown, non-UUID and undecodable ids | Requeue 409 not requeueable, stale 409, then DISCARDED with one audit row without phone correlation; ids 404 | unit and integration |
| AC-ADM-02-10 | A2. No token, a shop owner, then an operator with malformed, fractional, duplicate, extra-key, text or oversized bodies | 401; 403 before validation; 400 naming only expected_version; 413; event unchanged, no audit | unit and integration |
| AC-ADM-02-08 | B. Operator opens Job/queue with dead letters, then loses access | Accessible counts and list from the live API; forbidden and expired states clear data | e2e, browser + live API |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-04 to AC-06) and Supertests (AC-01 to AC-04).
- [x] `T02` Implement module, service, filter and contract to pass `T01`.
- [x] `T03` A2: failing test for AC-07, AC-09 and AC-10, then the requeue and discard commands and audit.
- [x] `T04` B: failing journey for AC-08, then the Job/queue screen (stubbed browser answers plus web unit decode tests; not the live-API journey, see B6).
- [ ] `T05` AC-08 live journey: a `*.live.ts` spec on `e2e/live/live-stack.ts` (operator with seeded dead letters, then a suspended operator) once a CI stage runs `test:live`.

## Author checklist

- [ ] Run pnpm ai:check and paste its summary in the PR (controller runs it in the isolated gate).

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-ADM-02 --file docs/product-spec/work-items/FEAT-ADM-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/outbox-command.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/outbox-command.supertest.spec.ts
pnpm --filter @shipde/web exec tsx src/tests/admin-jobs-outbox-decode.test.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/admin-jobs/admin-jobs.service.ts:82` — D1 session and role re-read; counts at `:47`, ordered page at `:70`.
- `apps/api/src/admin-jobs/outbox-view.ts:74` — D4 closed projection; D5 validation at `:42`.
- `apps/api/src/admin-jobs/admin-jobs-exception.filter.ts:56` — catch-all filter; pass-through at `:28`, log correlation at `:23`.
- `apps/api/src/admin-jobs/admin-jobs.controller.ts:19` — guarded GET.
- `apps/api/src/session/session.service.ts:21` — shared inactivity threshold.
- `docs/product-spec/contracts/openapi.yaml:3339` — listAdminOutboxEvents; schemas at `:5972`.
- `prisma/schema.prisma:1263` — existing OutboxEvent model.
- A2: `apps/api/src/admin-jobs/outbox-command.service.ts:60` — D10 lock and re-read; D8 version read at `:66`; D7 conditional update at `:77`; D11 audit at `:94`.
- A2: `apps/api/src/admin-jobs/outbox-command.ts:12` — D8 requeueable types; D7 body grammar at `:15`.
- A2: `apps/api/src/admin-jobs/outbox-command-body.ts:81` — D9 reader and id rewrite.
- A2: `prisma/migrations/20261205090000_feat_adm_02_outbox_discarded/migration.sql` — D8 status.
- A2: `prisma/migrations/20261205090100_feat_adm_02_outbox_version/migration.sql` — D8 version column and trigger; projection at `apps/api/src/admin-jobs/outbox-view.ts:92`, safe-integer guard at `:74`.
- `apps/web/src/features/admin-jobs/outbox-api.ts` — B2 status-first fetch, B4 strict decode.
- `apps/web/src/features/admin-jobs/outbox-command-api.ts` — B2 status-first 401/403 command fetch (header correlation, no body read), B3 explicit `token` binding, strict response decode.
- `apps/web/src/features/admin-jobs/useOutboxEvents.ts` — shared B2 denial/epoch lock (`deny`, `isLocked`, `currentEpoch`, `isEpochOpen`) and B3 scoped `sessionInvalid` guard for list + commands.
- `apps/web/src/features/admin-jobs/OutboxQueue.tsx`, `OutboxRow.tsx` — B5 states, table, dead-letter commands routed into shared denial lock on 401/403, and stale-epoch result suppression.
- `apps/web/src/app/admin/jobs/page.tsx` — B3 logout only for the current token.

## Verify & RED

Unit: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.unit.spec.ts`.

- RED (2026-12-02, projection returning the stored correlation unchanged and `page_size` bound 1000): pass 1, fail 2. AC-05 `actual correlation_id 'A1B2…' expected 'a1b2…'`; AC-04 `Missing expected exception`.
- GREEN: pass 3, fail 0, skipped 0.

A2 unit: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/outbox-command.unit.spec.ts`.

- RED (2026-12-03, conditional update without the attempt-count and requeueable-type conditions): pass 2, fail 2 (AC-07 stale repeat applied again; AC-09 notification requeue applied).
- GREEN: pass 4, fail 0, skipped 0.
- RED (2026-12-03, round 1 fix, the reviewed `a525e73a` service with the new test): pass 3, fail 2. AC-07 D8 replay: requeue at `{"expected_attempts":3}`, three worker failures writing `attemptsMade` 1..3, replay `actual 'ok' expected '409 STALE_OUTBOX_EVENT'`; AC-07 carry `actual [0, 3] expected [3, 0]`.
- GREEN: pass 5, fail 0, skipped 0; A1 unit pass 3, fail 0. Superseded by round 2.
- RED (2026-12-03, round 2, tests first against the round 1 service): pass 3, fail 6 (`expectedVersion` missing, every command 400 on `{"expected_version":n}`, list item without `version`). Causal RED (round 2 service with `version` removed from the read check and the conditional update): pass 3, fail 3. AC-07 D8 r1 (requeue, claim, three worker failures back to FAILED/3, replay) `actual 'ok' expected '409 STALE_OUTBOX_EVENT'`; AC-07 D8 r2 (two failed enqueues, worker failure overwriting attempts with 1, then FAILED/3) same; AC-09 stale discard same.
- GREEN: command unit pass 6, A1 unit pass 3; fail 0, skipped 0.

A2 Supertest `src/admin-jobs/outbox-command.supertest.spec.ts` (manifest `1670-admin-jobs-commands.txt`): written and type-checked under a temporary tsconfig, not run by the author; it proves the trigger on PostgreSQL (version 0 → 1 on requeue, 5 after claim and three worker writes, an explicit `version: 0n` update overridden) and the exact r1 and r2 replays (409, one audit row). Expected RED on the base is 404 for every command.

Supertest: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.supertest.spec.ts` with an injected `DATABASE_URL`. Not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: 404 for every request. The spec type-checks under a temporary tsconfig that includes it.

Slice B, from `apps/web`: `pnpm test:interactions --workers=1` runs `admin-jobs.interactions.spec.ts` and `admin-jobs-access.interactions.spec.ts` (9 tests) with the other stubbed suites. RED (2026-12-03): with the stale-session guards removed from the hook and the page, and the total-versus-count check removed from the decoder, 2 of 9 fail (the newer-login test and the off-contract test); GREEN 9/9, full suite 92 passed, 0 failed, 0 skipped.

Round 1 fixes, from `apps/web`: `tsx src/tests/admin-jobs-outbox-decode.test.ts` (B4 decode, also in `pnpm test`).

| Fix | RED (fix reverted alone) | GREEN |
|---|---|---|
| `event_type` limited to the API's plain-name pattern | `AssertionError: recipient: Jane Doe` | all assertions pass |
| Row count must match `total` and `page` | `AssertionError: count 1 with an empty first page` | all assertions pass |
| Year set with `setUTCFullYear` | `AssertionError: 0099-12-02T03:05:00Z` | all assertions pass |

The hook lock/epoch (B2) and the full-load sign-in (B3) depend on React effect timing and on `AuthProvider` state across a Next client navigation, which the stubbed harness (no Next router, abort before any stubbed status) cannot order; they are covered by web typecheck and review.

Command denial lock (2026-12-06, base `a57dc747c`, branch `feat/feat-adm-02-command-denial-lock`):

- Causal RED — unit (`bun test ./apps/web/src/tests/admin-jobs-outbox-command.test.ts` on unmodified `a57dc747c`): 3 pass, 2 fail (`runOutboxCommand` called `res.json()` before status-line 403/401 check: `actual 'should-not-be-read' expected 'corr-hdr-403'`; `runOutboxCommand` sent `Authorization: Bearer newer-tab-token` instead of explicit `Bearer operator-token`).
- Causal RED — real compiled Next.js (`next build` + `next start` `/admin/jobs` on unmodified `a57dc747c`, serial headless Chromium with fake operator & stubbed HTTP replies): 1 pass, 3 fail:
  - 403 requeue denial: FAIL (`waiting for getByTestId('state-forbidden') to be visible` — loaded FAILED queue and destructive row controls remained active).
  - Late 200 command after list 403: FAIL (`late 200 command must not trigger reload while locked: 3 !== 2`).
  - B3 401 command after newer token stored: FAIL (`stale queue must be cleared: 1 !== 0`).
- GREEN after fix:
  - Unit tests: `admin-jobs-outbox-command.test.ts` 5/5 pass, `admin-jobs-outbox-decode.test.ts` all assertions pass.
  - Real compiled Next.js (`next build` 101 routes + `next start` `/admin/jobs`, serial headless Chromium + `@axe-core/playwright`): 5/5 pass (403 requeue + late 200 list dropped + recheck + 403 discard + recheck; late 200 command after list 403 dropped + no stale banner after recheck; scoped 401 same-session sign-out; B3 401 superseded-session clears stale queue without wiping `newer-token`; 1440×900 and 390×844 visual captures for loaded, 403 forbidden, and rechecked states — 0px horizontal overflow, 0 unlabeled buttons, 0 axe violations, 0 console/page errors).
  - Gates: `apps/web typecheck` (`tsgo --noEmit` PASS), `apps/web lint` (`oxlint` 0 errors / 0 warnings in touched files + `biome lint` 0 errors), `format:check` (5/5 PASS), `check-no-hardcode.mjs` (PASS), `bun C:/ShipDeWorker/npm/ui-audit.mjs . origin/main` (3 changed web/ui files, 0 UI craft issues, style-money 677 findings / 0 violations), `contract:check` (285 endpoints, 0 drift), `test:baseline` (10/10 PASS), `test:specs` (0 failing), `validate-work-item.js --strict` (`ok: true`), `git diff --check` (clean).
  - Sandbox restrictions recorded: `esbuild`-based `admin-jobs-harness.ts` (`playwright.interactions.config.ts`) cannot walk up past the worktree because `Cannot read directory "../../../../..": Access is denied` (`C:\Users\gumac`) in this isolated writer sandbox (not retried; new specs added in `apps/web/e2e/admin-jobs-commands.interactions.spec.ts` and proven live against compiled `next start` instead); native `gitleaks` CLI and `python` are not installed in PATH in this sandbox; screenshots saved to the conversation scratch directory because parent ops paths are outside the writable sandbox.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| A2 r1 | `a525e73a` | CHANGES_REQUIRED | P1: a requeue kept `attempts`, but the worker overwrites it with the new job's `attemptsMade`, so after three failures the event was FAILED/3 again and the replayed `{"expected_attempts":3}` applied a second time. Fixed: `prior_attempts` column carries the count, the operator count is `prior_attempts + attempts`, and the compare-and-set matches the exact stored pair (D7, D8); unit and Supertest repro. |
| A2 r2 | `54232284` | CHANGES_REQUIRED | P1: the `prior_attempts + attempts` count could fall and undercount, because the dispatchers increment `attempts` and the worker overwrites it (requeue at 3, two enqueue failures report 5, a worker failure then reports 4). Fixed by D8 rewrite: drop `prior_attempts`; `version` bumped by a `BEFORE UPDATE` trigger on every update; the command body is `{"expected_version": n}` and the compare-and-set is FAILED at that version; `attempts` is the stored per-round count; unit and Supertest repro of r1 and r2. |
| A2 r3 | merged (#841) | — | — |
| B r1 | `9503b255` | CHANGES_REQUIRED (6 P1) | Late 200 after a denial (lock + epoch, B2); stale-tab sign-in reopened the old account (full page load, B3); `event_type` plain name, row count versus total, years below 100 (B4, unit RED/GREEN); AC-08 live coverage claim corrected (B6, `T05`). |
| B r2 | pending | pending | pending |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- A 403 whose request is superseded after its status arrived is applied by the hook (B2), but `page.route` cannot deliver a status before an abort, so no stubbed test drives that order. Owner: this Work Item.
- AC-08 is proven against stubbed HTTP answers in Chromium plus the A1 live-route Supertests; the browser + live API journey (`T05`) is not written or run, because no CI stage runs `test:live`. AC-08 stays open until it does. Owner: this Work Item.
- Only the queue smoke event is requeueable; notification events need FEAT-COM-09 recovery. A new type joins `REQUEUEABLE_EVENT_TYPES` once its worker is proven idempotent. Owner: the feature adding the event type.
- No bulk requeue or discard. Owner: A3 if dead letters grow.
- `last_error` text is withheld entirely; a sanitized error class needs the dispatcher to store one. Owner: A2.
- Offset paging over a large FAILED backlog costs more on deep pages; the bound is 100000 pages. Owner: A2 if dead letters grow.
- Supertests (A1 and A2) were written but not executed by the author; the isolated gate result is pending.
