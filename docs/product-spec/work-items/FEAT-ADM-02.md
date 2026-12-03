# FEAT-ADM-02 — Ship Dễ operators can see stuck and dead-letter background jobs

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADM-02` |
| Feature ID | `FEAT-ADM-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 131, S11, EPIC-REPORT (Reporting, billing and administration) |
| Dependencies | `TASK-FOUND-04` (MERGED). Uses the merged outbox (`outbox_events`, TASK-FOUND-04), sessions (`FEAT-AUTH-06`) and the PLATFORM_ADMIN role (`FEAT-AUTH-02`). Depends on no open branch. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice B, 2026-12-03; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `MEDIUM` — cross-tenant platform data; read-only, no payload, money or carrier side effect |
| Allowed paths | Listed under Author boundary. |
| Reviewer | Codex — fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-adm-02-b` |
| Pull Request | A1 merged (#738). Slice B not yet opened; proposed title `[FEAT-ADM-02] Slice B: platform operators read the outbox queue and its dead letters at /admin/jobs`. |

Authored in `.worktrees/adm02-a1` on base `d5d495ed` (origin/main).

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
4. **D4 — Disclosure.** A closed item: id, event_type, status, attempts, `has_error`, correlation_id, created_at, scheduled_at. Payload and `last_error` are never returned (they can hold recipient or provider text). `event_type` is returned only when it is a plain name, else null. A stored correlation ID is returned only in UUID form, else null, because a client may have sent a phone number as its correlation ID.
5. **D5 — Validation.** Query values are type-checked before any pattern, validated only after authorization, and errors name fields only. `page` 1..100000 (documented inline), `page_size` 1..200 default 50 (shared `PageSize`).
6. **D6 — Placement and transport.** New `admin-jobs` module, route `GET /api/v1/admin/jobs/outbox-events`, its own catch-all filter. Success and error bodies are written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304. Failures log only the error class, with the correlation ID only in UUID form (`withheld:<uuid>` otherwise).

## Author boundary

Claude authors A1: a bounded read on merged code with no side effect; Codex reviews. A1 paths:

- `apps/api/src/admin-jobs/**`, one module registration in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, the exported `inactivityThreshold` helper in `apps/api/src/session/session.service.ts`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-ADM-02 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 adds a guarded requeue command in `apps/api/src/admin-jobs/**` and an audit row. B adds `apps/web/src/app/admin/jobs/page.tsx`, `apps/web/src/features/admin-jobs/**`, `apps/web/e2e/admin-jobs*.ts`, the test match in `apps/web/playwright.interactions.config.ts`, and this Work Item, its register row and traceability row.

## Slice sizing rule

A1 is about 330 hand-written production lines (module about 230, OpenAPI about 110, wiring and helper about 10); generated contracts are outside the estimate. Every file stays under 300 lines.

## In scope

A1: the guarded read with per-status counts, one status page, closed projection, field-only validation, canonical errors with `meta.correlation_id`, OpenAPI and generated types, unit tests and Supertests.

## Out of scope

Requeue, discard or edit of an event (A2); audit of operator commands (A2); worker or dispatcher changes; BullMQ queues; notification delivery recovery (FEAT-COM-09); UI (B); alerts and metrics export.

## Business rules and edge cases

- Every request re-reads the session and role in the read snapshot; a session revoked, expired or idle past the limit gets 401 `SESSION_INVALID` with `next_action: LOGIN`.
- Shop users and suspended operators get 403 without data, before query validation.
- Payload, error text, non-UUID correlation and odd event types never leave the server, in bodies or logs.
- An empty status returns an empty page with zero total. A page past the end returns an empty page.
- Repeated GETs are safe and change no event.

## Constitution check

- [x] **Tenant scope**: no tenant data is returned; the outbox is platform-owned and the view excludes payloads. Shop sessions are denied.
- [x] **RBAC & permissions**: `SessionGuard` plus a live PLATFORM_ADMIN re-read in the transaction (D1).
- [x] **Audit & sensitive data**: no PII in responses or logs; a read is not a sensitive action, so no audit row (A2 audits commands).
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
- **B4 Strict decode.** Items and `meta` are closed; `meta.status`, `page` and `page_size` must echo the request, `total` must equal the count for the status, every item status must match, the page holds exactly `min(50, max(0, total − (page − 1) × 50))` rows (D2: one snapshot), `event_type` is null or a plain name matching the API's own pattern (D4), date-times are RFC 3339 on a real calendar day with seconds below 60 and any four-digit year (0000–9999), `correlation_id` is a UUID or null. Anything else is the 503-style error, never partial data.
- **B5 Display.** Counts per status as toggle buttons (`aria-pressed`), FAILED first and default. Times in Asia/Ho_Chi_Minh. A null `event_type` or `correlation_id` shows a plain "not shown"/"no valid ID" text. `has_error` shows "Có lỗi (ẩn nội dung)"; error text never reaches the browser. Paging by `total`; a page past the end offers "Về trang đầu". A 400 offers "Về danh sách mặc định".
- **B6 AC-08 evidence (round 1, 2026-12-03).** AC-08 requires a browser journey against the live API. This slice proves the screen in Chromium with stubbed HTTP answers (the route path, query and bearer header are asserted by the stub) and the live route by the A1 HTTP + PostgreSQL Supertests (AC-01 to AC-03). The browser + live API journey is not part of this slice: GitHub CI does not run the `e2e/live` suite (no workflow invokes `test:live`) and it needs its own PostgreSQL, Redis and built apps, so it is tracked as `T05` and AC-08 stays open until it runs.

## API, event and data impact

- `GET /api/v1/admin/jobs/outbox-events?status&page&page_size` → `data[]` of `OutboxEventSummary`, `meta { correlation_id, status, page, page_size, total, counts { PENDING, PROCESSING, FAILED } }`. 400, 401, 403, 503. Additive.
- No schema change, migration, event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADM-02-01 | A1. Operator lists FAILED with two dead letters (one with a phone-number correlation) and a PENDING event, then lists PENDING | 200 oldest first, counts and total, closed fields only, correlation null for the phone one, no payload or error text, no ETag; PENDING list shows the pending event; rows unchanged | integration, HTTP + PostgreSQL |
| AC-ADM-02-02 | A1. No token, and an operator session idle past the limit | 401 UNAUTHENTICATED without next_action; 401 SESSION_INVALID with LOGIN and matching correlation; no data | integration, HTTP + PostgreSQL |
| AC-ADM-02-03 | A1. A shop owner and a suspended operator send an invalid status | 403 FORBIDDEN without data, before validation | integration, HTTP + PostgreSQL |
| AC-ADM-02-04 | A1. Invalid status, page or page size, arrays and bounds | 400 VALIDATION_ERROR naming only the fields; defaults FAILED/1/50; a corrected request succeeds | unit and integration |
| AC-ADM-02-05 | A1. Project a row with error text, an odd event type and a non-UUID correlation | Closed DTO; marker text and phone number absent; UUID correlation lower-cased | unit |
| AC-ADM-02-06 | A1. Map guard and service errors | Typed fields pass through; SESSION_INVALID always has LOGIN; non-canonical bodies are rejected; logs keep only UUID correlation | unit |
| AC-ADM-02-07 | A2. Operator requeues a FAILED event with the attempt count it saw, then repeats it | One PENDING transition with an audit row; the stale repeat gets 409 | integration, HTTP + PostgreSQL |
| AC-ADM-02-08 | B. Operator opens Job/queue with dead letters, then loses access | Accessible counts and list from the live API; forbidden and expired states clear data | e2e, browser + live API |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-04 to AC-06) and Supertests (AC-01 to AC-04).
- [x] `T02` Implement module, service, filter and contract to pass `T01`.
- [ ] `T03` A2: failing test for AC-07, then the requeue command and audit.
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
- `apps/web/src/features/admin-jobs/outbox-api.ts` — B2 status-first fetch, B4 strict decode.
- `apps/web/src/features/admin-jobs/useOutboxEvents.ts` — B2 lock and B3 stored-token guard.
- `apps/web/src/features/admin-jobs/OutboxQueue.tsx`, `OutboxRow.tsx` — B5 states and table.
- `apps/web/src/app/admin/jobs/page.tsx` — B3 logout only for the current token.

## Verify & RED

Unit: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.unit.spec.ts`.

- RED (2026-12-02, projection returning the stored correlation unchanged and `page_size` bound 1000): pass 1, fail 2. AC-05 `actual correlation_id 'A1B2…' expected 'a1b2…'`; AC-04 `Missing expected exception`.
- GREEN: pass 3, fail 0, skipped 0.

Supertest: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/admin-jobs/admin-jobs.supertest.spec.ts` with an injected `DATABASE_URL`. Not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: 404 for every request. The spec type-checks under a temporary tsconfig that includes it.

Slice B, from `apps/web`: `pnpm test:interactions --workers=1` runs `admin-jobs.interactions.spec.ts` and `admin-jobs-access.interactions.spec.ts` (9 tests) with the other stubbed suites. RED (2026-12-03): with the stale-session guards removed from the hook and the page, and the total-versus-count check removed from the decoder, 2 of 9 fail (the newer-login test and the off-contract test); GREEN 9/9, full suite 92 passed, 0 failed, 0 skipped.

Round 1 fixes, from `apps/web`: `tsx src/tests/admin-jobs-outbox-decode.test.ts` (B4 decode, also in `pnpm test`).

| Fix | RED (fix reverted alone) | GREEN |
|---|---|---|
| `event_type` limited to the API's plain-name pattern | `AssertionError: recipient: Jane Doe` | all assertions pass |
| Row count must match `total` and `page` | `AssertionError: count 1 with an empty first page` | all assertions pass |
| Year set with `setUTCFullYear` | `AssertionError: 0099-12-02T03:05:00Z` | all assertions pass |

The hook lock/epoch (B2) and the full-load sign-in (B3) depend on React effect timing and on `AuthProvider` state across a Next client navigation, which the stubbed harness (no Next router, abort before any stubbed status) cannot order; they are covered by web typecheck and review.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `9503b255` | CHANGES_REQUIRED (6 P1) | Late 200 after a denial (lock + epoch, B2); stale-tab sign-in reopened the old account (full page load, B3); `event_type` plain name, row count versus total, years below 100 (B4, unit RED/GREEN); AC-08 live coverage claim corrected (B6, `T05`). |
| 2 | pending | pending | pending |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Inspection only: requeue and dead-letter recovery are A2 (AC-07). Owner: this Work Item.
- A 403 whose request is superseded after its status arrived is applied by the hook (B2), but `page.route` cannot deliver a status before an abort, so no stubbed test drives that order. Owner: this Work Item.
- AC-08 is proven against stubbed HTTP answers in Chromium plus the A1 live-route Supertests; the browser + live API journey (`T05`) is not written or run, because no CI stage runs `test:live`. AC-08 stays open until it does. Owner: this Work Item.
- `last_error` text is withheld entirely; a sanitized error class needs the dispatcher to store one. Owner: A2.
- Offset paging over a large FAILED backlog costs more on deep pages; the bound is 100000 pages. Owner: A2 if dead letters grow.
- Supertests were written but not executed by the author; the isolated gate result is pending.
