# FEAT-ADM-03 — Let a shop owner browse the shop's immutable audit log

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADM-03` |
| Feature ID | `FEAT-ADM-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 132, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 reads the existing `audit_logs` table and reuses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01/02` grants and scopes. Its first producer is the merged `FEAT-ORG-02` branch writer. A3 consumes the merged `FEAT-SEC-02` A1 consent grants (`support_access_grants`, #766) and the merged `FEAT-ADM-02` platform operator check. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice B, 2026-12-03; Slice A3, 2026-12-04; Slice B2, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The log spans every resource of a shop. A tenant leak, a stored phone or address in free text, or a reader without audit authority would disclose operations across the shop. |
| Allowed paths | A1, A2 and A3 API, tests and contracts, and the Slice B web paths, all listed under Author boundary and scope; this Work Item, its delivery register row and its traceability row. |
| Reviewer | Codex, fresh independent review of the exact implementation head |
| Branch | `feat/feat-adm-03-b2-support-audit-ui` |
| Implementation checkout | A1 `.worktrees/adm03-a1` on main `d5d495ed`; A2 `.worktrees/adm03a2` on main `7279d0f3`; B `.worktrees/adm03b` on main `3a5a3a11`, merged with main `f368ad00` (A2); A3 `.worktrees/adm03next` on main `6b335c6e`; B2 `.worktrees/20261206-mimi-delivery` on main `ced3d3cb2`. |
| Pull Request | A1 #752 merged. A2 #832 merged. B #840 merged. A3 merged. B2 pending, proposed title `[FEAT-ADM-03] Slice B2: support-consented operator shop audit log UI (/admin/shops/[id]/audit-logs)`. |

## Business outcome

An owner, or a finance reader with shop-wide reach, investigating "who did what, and when" across the shop opens one list of the shop's committed audit events, newest first, and narrows it by resource type and action. Each entry names the action, the resource, the acting user and the recorded time. The events are never edited by reading them. [Administration catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-ADM-03: immutable actor/action/resource/change history. FEAT-COM-07 owns per-record history on a business screen. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "View immutable audit log": Owner A, Ops manager S, Finance S, Ship Dễ operator time-bound. Permission `audit:view` exists in the seed (OWNER, ACCOUNTANT, FINANCE). |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | SCR-AUDIT-01 `/admin/audit` (Slice B). |
| [OpenAPI](../contracts/openapi.yaml) and [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, pagination, canonical errors, safe GET retry. |
| `prisma/schema.prisma` `AuditLog` | Nullable merchant (platform rows), free-text `reason`, JSON snapshots, IP and actor label. |

## Preconditions and dependencies

All inputs are on main `d5d495ed`: `audit_logs` with the `(merchant_id, created_at)` index, `SessionGuard`, `PermissionsGuard`, `RbacService.getActorPermissions` and the branch writer that records the actor UUID. No unmerged branch is needed. The `isSessionExpired` helper added to `session.service.ts` is byte-identical to the one in the open FEAT-ADR-02 A1 branch, so either merge order is clean.

## Decisions and clarification markers

Recorded by the writer (Claude) on 2026-12-02 under the Operator's standing authorization. The Operator may override.

1. **D1 — Shop surface first.** A1 lists only rows of the session merchant. Platform rows (null merchant) and the Ship Dễ operator's time-bound access need a consent grant that does not exist yet: a `PLATFORM_ADMIN` user is denied. Both are later slices.
2. **D2 — Audience.** `audit:view` plus shop-wide reach: the owner, or any other reader whose store scopes include `*`. The log covers every branch and warehouse, so a branch-scoped reader ("S" in the matrix) is denied rather than shown a partial log. Per-branch filtering is a later slice.
3. **D3 — Authorization in the read.** The guard checks `audit:view`; the service re-reads the session (status, absolute lifetime and inactivity via SessionService's own `isSessionExpired`), user, role and grants with ordinary reads in one RepeatableRead transaction with the page. No FOR UPDATE: locks on a read deadlock with role deletion and serialize shops on the system role rows. A session that lapses after the guard answers 401 `SESSION_INVALID` with `next_action: LOGIN`.
4. **D4 — Keyset paging.** `limit` 1–100 (default 25) and an opaque `cursor` bound to the shop and both filters, carrying the row's microsecond UTC time and ID. Order `created_at DESC, id DESC`, read `limit + 1`. Filters are exact `entity_type` and `action`, shaped to accept every value merged writers store: resource names may be slash paths (`auth/login`, at most 64 characters) and actions may be dotted (`carrier.connect.accepted`, at most 128). Unknown or repeated parameters, including a `merchant_id` hint, are 400. No migration: the existing `(merchant_id, created_at)` index serves the order.
5. **D5 — Closed projection.** Each item has `id`, `occurred_at`, `action`, `entity_type`, `entity_id` and `actor_user_id`. Some writers store free text as the entity ID (attachment IDs typed by the client, draft form keys) or `system` as the actor, so both are disclosed only as UUIDs, else null. `reason`, snapshots, IP and actor label are never selected. A masked before/after view is a later slice.
6. **D6 — Envelope and caching.** A catch-all filter answers every failure with the canonical envelope and `meta.correlation_id` via `res.end`, with `Cache-Control: private, no-store`; success uses `res.end` too, so no ETag and no 304. Non-canonical 5xx become 503; unknown errors are 500 and log only the class name, with the correlation ID logged only when it is a UUID (else `withheld:<uuid>`). A body sent with the GET is drained unread by a route-scoped reader registered before the global JSON parser, so it cannot reach that parser.
7. **D7 — Reading is not audited in A1.** The read writes nothing. Recording audit-log access as its own event is part of the operator-access slice (D1).
8. **D8 — A2 masked changes by per-type allowlist.** Each item adds `before`, `after` and `protected_changes`. Only fields on a closed allowlist keyed by the exact recorded `entity_type` are disclosed, and only when the value has the field's shape. Enumerated values come from the writers' own sources, not a hand list: `branch` status (the `FormattedBranch['status']` union the service writes) and `is_default`; `User` status (the shared `UserStatus` set, lower case as stored by bulk-audit and upper case as written by users.service, including `DISABLED`), role (the Prisma `RoleEnum` of the user row), store/warehouse/carrier-account scopes (UUIDs or `*`, lower-cased) and `custom_role_id` (UUID or null); `Role` permissions (codes from `PLATFORM_PERMISSIONS` only); `carrier_account` `permission_profile` (the contract's `CarrierPermissionProfile`). Each union is listed through a `Record<Union, true>`, so the compiler fails if a writer's type gains a value. Names, addresses, phones, emails, descriptions, reasons and every unlisted type stay withheld. `protected_changes` is true when any recorded field other than the `correlation_id` metadata key was withheld, including a non-object snapshot. A side with nothing disclosable is null. Rationale: an allowlist of state names, flags and the shop's own UUIDs cannot carry free text, so a writer that later adds a PII field to a snapshot leaks nothing. Lookups use `Map`, so `__proto__` or `constructor` keys in stored JSON match nothing.
9. **D9 — A2 date range.** `from` (inclusive) and `to` (exclusive) are RFC 3339 date-times with any four-digit year (0000-9999), `Z` or a numeric offset up to ±23:59 and at most six fraction digits (the column's precision). Calendar days are computed with `setUTCFullYear`, because `Date.UTC` maps years 0-99 into the 1900s. Every calendar part, second < 60 and the offset are range-checked, because `Date` normalizes Feb 30. `to` must be later than `from` (else 400 `INVALID_RANGE` on `to`); a bad value is 400 `INVALID_DATE_TIME`. The request text never reaches SQL: the parsed UTC instant is bound as whole epoch seconds (bigint) plus microseconds, `to_timestamp(seconds) + micros * interval '1 microsecond'`, which is exact for every accepted instant (PostgreSQL's text cast rejects offsets beyond 15 hours). Both are parameters of the same keyset query, served by the `(merchant_id, created_at)` index. The cursor binding now also carries `from` and `to` exactly as sent, so a continuation cannot be replayed under another range. A1 continuations (five elements) are 400 and restart at the first page; the screen (Slice B) has not shipped, so no client holds one.
10. **D10 — Slice B screen (2026-12-03, Claude).** Recorded under the Operator's standing authorization.
   1. *Route and menu.* SCR-AUDIT-01 lives at `/admin/audit` (information architecture). The shell lists "Nhật ký kiểm toán" under "Quản trị" for permissions resolved from `GET /me` + `/roles` that include `audit:view`; the page itself never reads permissions from the login payload, and the API decides access (D2), so a branch-scoped reader holding `audit:view` sees the menu and then the dedicated forbidden state.
   2. *A1 or A2 shape, closed.* The 200 is decoded against the closed `AuditLogListResponse`: exact keys, UUID `id`, strict RFC 3339 `occurred_at` (year 0000-9999 with a real proleptic Gregorian date computed without `Date.UTC`, hour 00-23, minute and second 00-59, `Z` or an offset of hour 00-23 and minute 00-59) that the business-time formatter can show, `action` and `entity_type` in the A1 shapes, UUID-or-null references and a safe `meta.correlation_id`. An item is either the A1 item or the A2 item exactly as A2's OpenAPI defines it: the A1 keys plus all three of `before`, `after` (each null or an `AuditChangeSnapshot`: at least one field, values string, boolean, null or an array of at most 100 strings) and boolean `protected_changes`. Every item of one answer has the same shape. Anything else (another key, only some A2 keys, a number or object value) is "no answer". When present, before/after are shown per field as given by the API (masked values unchanged, "—" for a side without the field), and `protected_changes: true` adds the note "Một số thay đổi được ẩn". A2 is merged (main `f368ad00`): the types derive from the contract's `AuditLogItem` and the A1 shape stays accepted. The row renderer never throws: a time the formatter cannot show makes the answer "no answer" (error state), and rendering falls back to the raw text. A2's `from`/`to` date filters have no UI in B.
   3. *Filters.* Exact `entity_type` and `action` text fields apply on submit only, trimmed and checked against the same shapes as A1, so a bad value is marked locally and never sent. The inputs have no `maxLength`, so an overlong value is kept and refused visibly instead of being truncated to a valid prefix and sent. Blank means "any". A 400 on a first page shows a filter alert with the correlation ID; server text is never shown.
   4. *Paging.* "Tải thêm" follows `next_cursor`; repeated event IDs are shown once. A 400 on a continuation restarts from the newest entries with a notice. A failed continuation keeps the rows and offers "Thử tải thêm lại". "Tải lại" re-reads the first page.
   5. *Locks.* A 401 or 403 locks the screen as soon as the status line arrives, before the body, and hides every row and the filters, provided the token that received it is still the stored one. The 401 "Đăng nhập lại" action calls `logout()` (again only for that token) before opening the login entry. Apply, clear, refresh and Enter do nothing while a page is pending. Every accepted submission (Lọc, Enter, Xóa bộ lọc, Tải lại, a refused-cursor restart) counts as a new load, even when the filter equals the applied one after trimming: it drops the shown page, its cursor and any alert in the same render (the view is bound to the filters and submission count it was read for), so the list shows loading, the controls are disabled, a fresh first page is requested and no old cursor is ever sent.
   6. *No module memory.* The screen is keyed on the stored session token; another sign-in remounts it empty. Nothing is kept across tokens or merchants. The stored-token helpers and the business-time formatter are reused from `features/branch-activity`.
11. **D11 — Slice A3 operator access (2026-12-04, Claude).** Recorded under the Operator's standing authorization; closes D1's deferral of the time-bound operator row and D7's "reading is not audited" for operators.
   1. *Route.* `GET /api/v1/admin/shops/{merchant_id}/audit-logs` (`listSupportAuditLogs`) takes the same `limit`, `cursor`, `entity_type`, `action`, `from` and `to` as `listAuditLogs` and answers the same `AuditLogListResponse` with the same closed projection, masked changes, keyset cursor (bound to the path shop) and envelope filter. A shop user's `GET /audit-logs` is unchanged and still refuses `PLATFORM_ADMIN` (D1).
   2. *Reader.* Only an active `PLATFORM_ADMIN` user without a shop, on a live session: FEAT-ADM-02's `authorizePlatformAdmin` (ordinary reads of the session and user) runs inside the transaction. Any shop user, the owner included, is 403 `FORBIDDEN` on this route; a lapsed session is 401 `SESSION_INVALID` with `LOGIN`. No new permission or role.
   3. *Consent.* The shop must hold a FEAT-SEC-02 grant that is not withdrawn and whose `expires_at` is after the server's clock; any of the four closed purposes allows reading the log, because each starts by diagnosing what happened in the shop. No grant, an expired or withdrawn grant, an unknown shop and a path ID that is not a UUID all get the same 403 `SUPPORT_ACCESS_REQUIRED`, so the answer does not reveal whether a shop exists. Query parameters are validated only after the operator and consent checks.
   4. *Withdrawal wins.* One READ COMMITTED transaction reads the active grant `FOR SHARE` before the page. A withdrawal (an UPDATE of that row) waits for a read in progress; a read that waited for a withdrawal re-checks `revoked_at IS NULL` on the committed row and is refused. So no page is served after the owner's withdrawal commits. The merchant row is not locked; the audit insert's foreign key takes only KEY SHARE, which does not conflict with FEAT-SEC-02's `FOR NO KEY UPDATE`, so the two cannot deadlock. The page itself is one statement (A1's `readPage`).
   5. *Every read is audited.* Each served page writes one row into the shop's own log in the same transaction, after the page is read so the page never lists its own access: action `support_access.audit_log_read`, entity `support_access_grant` with the grant ID, the operator as `user_id`, and `new_value` holding only the grant's purpose and expiry, the number of items served and the request correlation ID when it is a UUID (FEAT-SEC-02 D6's rule). Refused or invalid requests write nothing. The shop's own list shows these rows; their recorded values stay withheld (`protected_changes`) until `support_access_grant` joins the D8 allowlist.
   6. *Body.* The A1 GET-body drain also matches the operator path, so no new reader is registered.

## Author boundary and scope

- API in `apps/api/src/audit-log/**`, wiring in `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts`, the shared expiry helper in `apps/api/src/session/session.service.ts`, test registration in `apps/api/package.json`.
- Contracts in `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` and `packages/contracts/src/index.ts`. Traceability in `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 stays in `apps/api/src/audit-log/**`, the same contracts, and its own test manifest `apps/api/test-manifest/1660-audit-log-changes.txt`.

Out of scope: platform rows, operator access, exports, the screen. A1 left before/after values and date ranges out; A2 adds them.

A3 (Claude authors, an independent reviewer reviews the exact head) stays in `apps/api/src/audit-log/**` (new `support-audit-log.controller.ts` and `support-audit-log.service.ts`, the module, the body drain path and a comment in `audit-log-actor.ts`), the same contracts and its own test manifest `apps/api/test-manifest/1665-support-audit-log.txt`. No migration, no web change. Out of A3: platform rows (null merchant), an operator screen, notifying the shop of a read, and the D8 allowlist entry for `support_access_grant`.

Slice B (Claude authors, Codex reviews the exact head): `apps/web/src/app/admin/audit/page.tsx`, `apps/web/src/features/audit-log/**`, the menu entry in `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/audit-log.test.ts` with its `apps/web/package.json` test entry, `apps/web/e2e/audit-log*.ts` with the `apps/web/playwright.interactions.config.ts` match, and the docs above. No API, contract or schema change; before/after display of A2 answers (D10.2), no date filter UI.

Slice B2 (2026-12-06): `apps/web/src/app/admin/shops/[id]/audit-logs/page.tsx`, `apps/web/src/features/support-audit-log/**`, `apps/web/src/tests/support-audit-log.test.ts`, `apps/web/e2e/support-audit-log.interactions.spec.ts`, and the docs above. No API, contract or schema change; consumes Slice A3 `GET /api/v1/admin/shops/{merchant_id}/audit-logs` with `entity_type`, `action`, `from`/`to` RFC 3339 filters, keyset pagination, masked A2 change display, transparent `support_access.audit_log_read` notice, and distinct `403 SUPPORT_ACCESS_REQUIRED` vs `FORBIDDEN` handling.

## Business rules and edge cases

- Tenant comes only from the session. Every page re-authorizes.
- Stored rows are untrusted display input: only UUID references and server-defined action and type names leave the server.
- An empty shop or filter returns 200 with an empty list and a null cursor.
- A malformed cursor, a cursor from another filter or shop, or an impossible timestamp is 400; restart at the first page.

## API, event and data impact

`GET /api/v1/audit-logs?limit&cursor&entity_type&action&from&to` → `{ success, data: { items, next_cursor }, meta: { correlation_id } }`. A2 adds `before`, `after` (`AuditChangeSnapshot` or null) and `protected_changes` to each item. Statuses 200, 400, 401, 403, 500, 503. No event, no migration, no write.

A3 adds `GET /api/v1/admin/shops/{merchant_id}/audit-logs` (`listSupportAuditLogs`) with the same parameters and response, plus 403 `SUPPORT_ACCESS_REQUIRED`. It writes one `audit_logs` row per served page (D11.5). No event, no migration, no new schema.

## WHERE (key files)

- `apps/api/src/audit-log/audit-log.controller.ts:21` — guarded route, `res.end` response.
- `apps/api/src/audit-log/audit-log-actor.ts:26` — in-transaction session, user, grant and scope check.
- `apps/api/src/audit-log/audit-log.service.ts:35` — closed projection; `:70` keyset query.
- `apps/api/src/audit-log/audit-log-query.ts:48` — input and cursor validation.
- `apps/api/src/audit-log/audit-log-error.filter.ts:50` — canonical envelope.
- `apps/api/src/audit-log/audit-log-body.ts:13` — GET body drained before the global parser.
- `apps/api/src/audit-log/audit-log-changes.ts` — A2 per-type allowlist and masked before/after (D8).
- `apps/api/src/audit-log/audit-log-query.ts` `instantMicros` — A2 RFC 3339 bounds and range check (D9).
- `apps/api/src/audit-log/support-audit-log.service.ts` — A3 operator check, consent row `FOR SHARE`, page and audit row (D11).
- `apps/api/src/audit-log/support-audit-log.controller.ts` — A3 operator route.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADM-03-01 | A1. Owner deactivates a branch, then lists branch deactivations with If-None-Match. | 200 with the event, branch ID and owner ID, microsecond UTC time, GET correlation, no-store and no ETag. | integration, HTTP + PostgreSQL |
| AC-ADM-03-02 | A1. No token, then an invalid token. | 401 UNAUTHENTICATED, then SESSION_INVALID with LOGIN; no items. | integration, HTTP |
| AC-ADM-03-03 | A1. Ops without audit:view, a branch-scoped accountant and a platform admin holding audit:view read the log. | Each gets 403 FORBIDDEN and no items; a shop-wide accountant gets 200. | integration, HTTP + PostgreSQL |
| AC-ADM-03-04 | A1. Same entity ID exists in the shop, another shop and a platform row; a merchant hint is sent. | Only the shop's row is listed; the hint is 400. | integration, HTTP + PostgreSQL |
| AC-ADM-03-05 | A1. A row holds a phone in free text, a non-UUID entity ID and a system actor. | Item has the six fields only; non-UUID references are null; no marker appears. | unit, projection |
| AC-ADM-03-06 | A1. Bad limit, filters, unknown parameter, and cursors bound elsewhere or tampered. | 400 VALIDATION_ERROR naming the field; a valid cursor round-trips. | unit, input and cursor |
| AC-ADM-03-07 | A1. Session idle past the limit, revoked or missing; scoped, unentitled, foreign, inactive or platform user. | 401 SESSION_INVALID with LOGIN, or 403 FORBIDDEN; owner and shop-wide reader pass. | unit, in-transaction authorization |
| AC-ADM-03-08 | A1. Lapsed-session 401 without next_action, 401 UNAUTHENTICATED, malformed 502, unknown error with a phone as correlation. | LOGIN added; none added to UNAUTHENTICATED; 503; 500 logged with class name and a withheld ID only. | unit, error filter |
| AC-ADM-03-09 | A1. Three events share a timestamp; page with limit 1; reuse a cursor under another filter; send a malformed JSON body. | Each event once in ID order; foreign cursor 400; the body is ignored with 200. | integration, HTTP + PostgreSQL |
| AC-ADM-03-10 | A2. Branch, User and Role rows record allowlisted state beside names, phones and correlation metadata. | Only allowlisted fields appear, UUIDs lower-cased; free-text fields set `protected_changes`. | unit, change projection |
| AC-ADM-03-11 | A2. Allowlisted fields hold off-shape values; unlisted or differently cased types; `__proto__` keys; non-object snapshots. | Both sides null, `protected_changes` true, no stored text in the output. | unit, change projection |
| AC-ADM-03-12 | A2. `from`/`to` with offsets, Feb 30, Feb 29 of a non-leap year, hour 24, second 60, seven fraction digits, a date only, lower-case `z`, a repeated parameter, reversed bounds. | Equal instants across offsets; 400 `INVALID_DATE_TIME` on the field, or `INVALID_RANGE` on `to`. | unit, input |
| AC-ADM-03-13 | A2. A continuation is replayed without the range, with a moved bound, an equivalent bound in another offset, or from A1. | 400 `INVALID_CURSOR`; the same range round-trips. | unit, cursor |
| AC-ADM-03-14 | A2. Owner deactivates a branch with a phone; a stored branch row mixes a name and phone with `is_default`. | Status before/after shown, unprotected; the mixed row shows only `is_default` and is protected; no phone or name in the body. | integration, HTTP + PostgreSQL |
| AC-ADM-03-15 | A2. Rows just outside, inside and after one +07:00 day, plus another shop's row inside it; page with limit 1; replay a cursor under a wider range; reversed and impossible bounds. | Only the shop's two inside rows, newest first, once each; 400 on the cursor, `INVALID_RANGE` and `INVALID_DATE_TIME`. | integration, HTTP + PostgreSQL |
| AC-ADM-03-17 | A3. An operator reads a shop that holds an active grant, with a UUID and with a non-UUID correlation ID. | The shop's page through A1's read; one audit row in that shop naming the grant, purpose, expiry, operator and item count, written after the page; the correlation ID only when it is a UUID. | unit, operator read |
| AC-ADM-03-18 | A3. No grant, a path ID that is not a UUID, a shop owner on the operator route, a lapsed operator session, and a bad query under consent. | 403 `SUPPORT_ACCESS_REQUIRED`, 403 `FORBIDDEN`, 401 `SESSION_INVALID` or 400; no page is read and nothing is written. | unit, operator read |
| AC-ADM-03-19 | A3. The owner grants; the operator reads; a second shop without a grant; the owner withdraws; an expired grant; the shop lists its log. | 200 with only the granted shop's rows; 403 `SUPPORT_ACCESS_REQUIRED` for the other shop, after withdrawal and after expiry; the shop's log holds one `support_access.audit_log_read` row per served page. | integration, HTTP + PostgreSQL |
| AC-ADM-03-20 | A3. A malformed JSON body is sent with the operator GET. | The body is drained unread and the route answers as without it. | unit, body drain |
| AC-ADM-03-16 | B. A reader opens SCR-AUDIT-01, pages, filters, and meets empty, filtered-empty, failure, refused cursor or filter, 401 and 403 answers. | Rows newest first with UUID-only references; filters sent exactly on submit and bad shapes never sent; each state shown with recovery; 401/403 hide all rows at once; off-contract answers are errors. | browser interaction, stubbed transport; unit, decoder |
| AC-ADM-03-21 | B2. A platform operator opens `/admin/shops/[id]/audit-logs`, views masked changes, filters by `entity_type`/`action`/`from`/`to`, paginates via keyset cursor, and meets `403 SUPPORT_ACCESS_REQUIRED`, `403 FORBIDDEN`, or `401`. | Governance notice states `support_access.audit_log_read` audit logging; closed decoder rejects extra keys; invalid shop UUID or inverted range refused locally; `SUPPORT_ACCESS_REQUIRED` shows distinct FEAT-SEC-02 consent alert without raw text; 401 signs out; 0 axe violations. | unit (`support-audit-log.test.ts`); Playwright + axe (`support-audit-log.interactions.spec.ts`) |

## UI states

Slice B (SCR-AUDIT-01): loading, empty, filtered-empty, forbidden, session lapse and load-more retry states.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Shop audit log read | Guarded keyset list with closed projection. About 380 production lines. AC-01 through AC-09. |
| A2 — Masked changes and date range | Per-type field allowlist for before/after (D8), `from`/`to` filters (D9). About 190 production lines. AC-10 through AC-15. |
| A3 — Operator access | Consent-bound (FEAT-SEC-02), time-bound operator read of one shop's log, each served page audited in that shop (D11). About 150 production lines. AC-17 through AC-20. |
| B — SCR-AUDIT-01 | Screen with filters and paging, Playwright interactions. AC-16 (D10). |
| B2 — Operator shop audit log UI | Platform operator screen `/admin/shops/[id]/audit-logs` for Slice A3 consent-bound read, `entity_type`/`action`/`from`/`to` filters, keyset pagination, and distinct FEAT-SEC-02 consent notice. AC-21. |

- [x] T01 — Record D1–D7 and the acceptance matrix.
- [x] T02 — Write the A1 tests; RED on the unit rows.
- [x] T03 — Implement the route, projection and contract; unit rows GREEN.
- [x] T04 — A2: D8–D9, AC-10…15, tests RED then GREEN.
- [x] T05a — B screen (D10, AC-16) with stubbed-transport browser evidence (`apps/web/e2e/audit-log.interactions.spec.ts`) and decoder unit tests.
- [x] T05 — A3: D11, AC-17…20, unit tests RED then GREEN; the HTTP + PostgreSQL row runs in the isolated gate.
- [x] T06 — B2 screen (AC-21) at `/admin/shops/[id]/audit-logs` with unit tests (`support-audit-log.test.ts`) and Playwright + axe interactions (`support-audit-log.interactions.spec.ts`).

## Constitution check

- [x] Tenant from the session only, in the same query as the page; platform and foreign rows never match.
- [x] Stored free text, snapshots, IP and actor labels never leave the server or reach logs.
- [x] No money, no carrier call, no write.
- [x] RED then GREEN for the unit rows; integration rows run in the isolated gate.

## Verify & RED

A1 writer receipt, 2026-12-02. RED and GREEN both ran from `apps/api`:

```sh
npx tsx --tsconfig tsconfig.json --test src/audit-log/audit-log.unit.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADM-03-05 | `audit-log.unit.spec.ts` | RED with the raw entity ID projected: deep-equal failed. GREEN: pass. |
| AC-ADM-03-06 | `audit-log.unit.spec.ts` | RED with the cursor's shop/filter binding skipped: "expected a validation error". GREEN: pass. |
| AC-ADM-03-07 | `audit-log.unit.spec.ts` | RED with the session expiry check removed: idle session returned the shop. GREEN: pass. |
| AC-ADM-03-08 | `audit-log.unit.spec.ts` | RED with LOGIN not added: next_action undefined. GREEN: pass. |
| AC-ADM-03-01–04, 09 | `audit-log.supertest.spec.ts` | Written and type-checked with a temporary tsconfig, not run locally (no private database by rule). The controller runs it in the isolated gate. |

Review round 1 (Gemini, head `f02e40b9`), fixed 2026-12-02:

| Finding | Fix | RED → GREEN check |
|---|---|---|
| P1 filters rejected real writer values (`claim_policy.draft_created`, `carrier.connect.accepted`, `carrier.connect.denied`, entity `auth/login`) | `ACTION` allows dot-separated segments, `ENTITY_TYPE` slash-separated segments, each with the column length limit; OpenAPI pattern and `maxLength` mirror them; the old negative case `branch_updated` (a valid shape) was replaced by `carrier..connect` and `auth//login`. | Probe calling `parseAuditLogQuery` with every action and resource literal written by `apps/api` and `apps/worker` on main (129 values). RED: the dotted actions and `auth/login`, `auth/mfa/challenge/verify` returned 400. GREEN: all accepted; `a..b`, `.a`, `a.`, `auth//login`, `/auth`, `b;drop` and over-length values still 400. |
| P2 unquoted comma in the 400 example generated a stray key | Message quoted; contracts regenerated. | RED: `openapi.ts` had the key `"vui lòng tải lại trang đầu": null`. GREEN: gone, `contract:check` clean. |

A2 writer receipt, 2026-12-03. RED and GREEN ran from `apps/api` with `npx tsx --tsconfig tsconfig.json --test src/audit-log/audit-log-a2.unit.spec.ts src/audit-log/audit-log.unit.spec.ts` (8 pass).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADM-03-10, 11 | `audit-log-a2.unit.spec.ts` | RED with the allowlist bypassed (every recorded value disclosed): both tests failed. GREEN: pass. |
| AC-ADM-03-12 | `audit-log-a2.unit.spec.ts` | RED with the days-in-month check removed: Feb 30 accepted. The first GREEN run also caught offset arithmetic that scaled milliseconds as seconds; fixed. GREEN: pass. |
| AC-ADM-03-13 | `audit-log-a2.unit.spec.ts` | RED with `from`/`to` dropped from the cursor binding: a moved-range replay was accepted. GREEN: pass. |
| AC-ADM-03-14, 15 | `audit-log-a2.supertest.spec.ts` | Written and type-checked with a temporary tsconfig, not run locally (no private database by rule). The isolated gate and CI run it via manifest 1660. |

Review round 1 (Codex, head `c4ca6a68`): CHANGES_REQUIRED, three P1s, fixed 2026-12-03. RED ran against `c4ca6a68` with the new tests; GREEN from `apps/api` with `npx tsx --tsconfig tsconfig.json --test src/audit-log/audit-log-a2.unit.spec.ts src/audit-log/audit-log.unit.spec.ts` (11 pass).

| Finding | Fix | RED → GREEN check |
|---|---|---|
| P1 `User` status `DISABLED` (users.service deactivate writer) withheld | D8 enums derived from the writers' sources (`UserStatus` both casings, Prisma `RoleEnum`, branch DTO union, contract profile union); the old negative case `PLATFORM_ADMIN` (a real `RoleEnum` value) became `SUPERUSER`. | `AC-ADM-03-10 shows every User status the audit writers record`: RED `after: null, protected_changes: true` for `DISABLED`. GREEN: every writer value of every enumerated field shown. |
| P1 `from=…+16:00` passes the parser but PostgreSQL rejects the text cast | Bounds bound as epoch seconds + microseconds (D9); `AuditLogQuery.from/to` carry `{ text, micros }`, the cursor still binds the text. | `AC-ADM-03-12 binds date bounds as UTC epoch numbers`: RED the request text was a bound value. GREEN: values `[1796025600n, 0n, 1830297599n, 999999n]`, `to_timestamp(` in the SQL. Supertest AC-15 adds +16:00, 0999 and 0000 ranges against PostgreSQL (CI). |
| P1 year `0999` rejected | Year pattern `\d{4}`; low years computed with `setUTCFullYear`. | `AC-ADM-03-12 accepts any offset and four-digit year`: RED 400 `INVALID_DATE_TIME` for `0999-01-01T00:00:00Z`. GREEN: 0999, 0000+01:00, 0048-02-29 accepted, 0051-02-29 rejected, 0050 not shifted to 1950. |

Round 2: pending.

Slice B (AC-ADM-03-16), 2026-12-03, from `apps/web`:

```text
pnpm exec tsx src/tests/audit-log.test.ts
pnpm exec playwright test -c playwright.interactions.config.ts e2e/audit-log.interactions.spec.ts --workers=1
```

- RED: item decoding without the closed key check → an item with only `before` was accepted ("decodePage" assertion). RED (A2 compatibility): the A1-only decoder refused the A2 page (`decodePage(ok([a2, a2Empty]))` deepEqual failed with null). GREEN: A2 items decode; extra keys, partial A2 keys, `before: {}`, non-string array items, more than 100 items, non-boolean `protected_changes` and mixed A1/A2 pages stay refused. RED: the 401/403 lock moved after reading the body → "401 must lock without reading the body". GREEN: all assertions pass.
- Interactions (stubbed transport, real page bundle): 11 passed, 0 failed, 0 skipped after the A2 compatibility change — adds A2 rows showing masked before → after per field with the withheld-changes note (axe clean) and an off-contract A2 value as no answer. Before that change: 9 passed, 0 failed, 0 skipped — list, load more with de-duplication and reload; local filter validation, submit by click and Enter, filtered-empty and clear; pending lock; off-contract and 503 first page with retry; failed load more and refused cursor restart; API-refused filter; 403 on load more; 401 sign-in that clears the session; signed out with no request; axe clean.

Slice B review round 1 (Codex, head `74046689`): CHANGES_REQUIRED, one P0 and two P1s, fixed 2026-12-03 after merging main `f368ad00` (A2; AC renumbered to AC-ADM-03-16, decision to D10). RED ran against `74046689` sources with the new tests; GREEN on the fix head: `audit-log.test.ts` all assertions pass, interactions 14 passed, 0 failed, 0 skipped (`--workers=1`).

| Finding | Fix | RED → GREEN check |
|---|---|---|
| P0 `occurred_at` `…+00:60` passed the decoder and `Intl.DateTimeFormat.format` threw while rendering | Strict RFC 3339 (D10.2): offset hour 00-23 and minute 00-59, own leap-year rule for years 0000-9999 (`Date.UTC` maps 0-99 to the 1900s), second 00-59; the decoder also requires the business-time formatter to accept the time, and the row renderer falls back to the raw text instead of throwing. | Unit: RED `isDateTime('0000-02-29T00:00:00Z')` false; `+00:60`, `+24:00`, `-99:99`, `1900-02-29` cases added. Interaction "a time the screen cannot show is no answer, never a crash": RED, no error state shown. GREEN: both pass. |
| P1 applying a filter kept the previous page and cursor live while the new request was pending | The view records the filters and reload it was read for; any other load shows an empty, loading view from the same render, so Apply/Clear/Refresh/Enter are disabled and Load more is gone (D10.5). | Interaction "applying a filter drops the old page and cursor at once": RED `audit-loading` not visible, old row and Load more shown. GREEN: queries exactly `[{limit}, {limit, entity_type: Branch}]`. |
| P1 `maxLength` equal to the validator limit silently truncated an overlong filter to a valid prefix | `maxLength` removed from both filter inputs (the only filter inputs); an overlong value is refused on submit (D10.3). | Interaction "an overlong filter is refused visibly": RED value cut to 64 characters. GREEN: 65/129 characters kept, `aria-invalid`, no request. |
| Non-blocking: Control-table allowed paths listed only A1 | Allowed paths now name A1, A2 and the Slice B web paths. | Doc review. |

Slice B review round 2 (Codex, head `e41d947f`): CHANGES_REQUIRED, one P1, fixed 2026-12-03. RED ran on `e41d947f` sources with the new spec `apps/web/e2e/audit-log-resubmit.interactions.spec.ts`; GREEN on the fix head (`--workers=1`, 4 passed, 0 failed, 0 skipped; `audit-log.test.ts` all assertions pass).

| Finding | Fix | RED → GREEN check |
|---|---|---|
| P1 resubmitting the same filter (or the same after trimming) kept the old page, cursor and any first-page 400 alert, because the load key did not change | `useAuditLog` owns the applied filters and a submission counter in the load key; `apply` (Lọc, Enter, Xóa bộ lọc) and `refresh` always increment it, so every accepted submit renders empty and loading at once and requests a fresh first page (D10.5). | Interactions "resubmitting the same filter / the same filter after trimming after Tải thêm drops page 2 and its cursor" and "resubmitting a refused filter clears the alert and asks again": RED `audit-loading` not visible (3 failed; the Clear guard passed). GREEN: queries `[{limit}, Branch, Branch+c1, Branch, Branch+c1]` and `[{limit}, Branch, Branch]`. |

Slice B round 3: pending.

Slice A3 writer receipt, 2026-12-04, from `apps/api`: `bun test ./src/audit-log/support-audit-log.unit.spec.ts` (3 pass); the A1 and A2 unit specs still pass (14 pass in all).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADM-03-17 | `support-audit-log.unit.spec.ts` | RED with the client correlation ID stored unchecked: the non-UUID case wrote `0909123456`. GREEN: pass; steps `session, user, consent, page, audit` in that order. |
| AC-ADM-03-18 | `support-audit-log.unit.spec.ts` | RED with the consent check bypassed: "no grant" served a page. GREEN: pass. |
| AC-ADM-03-19 | `support-audit-log.supertest.spec.ts` | Written and type-checked with a temporary tsconfig, not run locally (no private database by rule). The isolated gate and CI run it via manifest 1665. |
| AC-ADM-03-20 | `support-audit-log.unit.spec.ts` | RED with the drain path limited to `/api/v1/audit-logs`: the operator path did not match. GREEN: pass. |

Non-blocking P2s left for a later slice: add `merchant_id` to the in-transaction session read and apply the custom-role scope rule to owners (defence in depth; the guard already binds the session to the merchant); cap or limit by method the pre-auth GET-body drain (no memory growth, bounded by the server request timeout).

## Verification commands

```sh
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-log/audit-log.unit.spec.ts src/audit-log/audit-log.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-log/audit-log-a2.unit.spec.ts src/audit-log/audit-log-a2.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-ADM-03 --file docs/product-spec/work-items/FEAT-ADM-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, the isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Filtering by `entity_type` alone scans the shop's `(merchant_id, created_at)` index; a dedicated index is deferred until real volumes are measured. A2 reads the two JSON snapshots of at most 101 rows per page to mask them. The allowlist covers the four resource types with structured state today; other types show only `protected_changes` until their fields are added to D8. Mixed-case entity types are listed as recorded (`User` and `users` are distinct filters).

## URL filter verification

The applied "Loại đối tượng" and "Hành động" filters on `/admin/audit` are kept in the page address (`entity_type`, `action`). Each applied change adds one history entry and keeps unrelated parameters, so reload, Back and Forward reopen the same filtered first page and refill the inputs. A malformed value in the address is ignored, and "Xóa bộ lọc" removes both parameters. `apps/web/e2e/audit-log-url.interactions.spec.ts` failed on the base (the address stayed unchanged and a filtered address opened unfiltered) and passed 2/2 in Chromium after the fix. The existing 18 audit-log Chromium cases, `audit-log.test.ts`, typecheck, targeted lint and format also passed.

## Shop audit readability follow-up (2026-12-10, AC-16 and AC-21)

- The owner and operator tables share a closed Vietnamese action map with muted codes for unrecognized actions. D5 supplies only an actor UUID or null. A UUID displays as “Người dùng” and its first eight characters, while null keeps the system/unknown label. The operator’s native date-time controls send inclusive `from` and exclusive `to` in RFC 3339 with the explicit Vietnam offset (`+07:00`). All changed paths fall within B and B2.
- Chromium reproduced two identical first-page GET dispatches during Strict Mode effect replay. The panel now dispatches only for the surviving effect. A refused cursor restarts once. For each admitted GET, FEAT-SEC-02’s guard records `support_access.request`; for each served page D11.5 separately records `support_access.audit_log_read`. Both audit records are intentional.
- Evidence on the web change: `bun run test` passed 252 files, `bunx tsgo --noEmit` passed, and the four audit-log Playwright specs passed 24/24 with stubbed transport, including exact read counts, UTC+07 bounds and axe. API and schema changes: none.

## Audit timeline follow-up (2026-12-10, AC-16 and AC-21)

- Group both logs by Vietnam calendar day. Each row shows the event, object and actor, with masked before/after values available on demand. D5 supplies no names. The actor and object use short references. AC-21 keeps `support_access.audit_log_read` as a secondary code beneath its Vietnamese explanation. Correlation IDs open under “Chi tiết kỹ thuật”.
- D10 keeps exact filters on submit and B2 keeps native date-time inputs. Applied filters show as chips. Additional allowed paths are `apps/web/src/features/cod-ledger/SessionScreen.tsx` and `apps/web/src/components/notifications/StatePanels.tsx` for the optional icon header and reference disclosure.
- The date-group assertion failed on the base. All four audit interaction specs then passed (24/24), including exact request counts, desktop and 390px gutters, stacked mobile rows and axe. Web typecheck, 257 unit-test files, Biome, oxlint and the style guard passed.
- Regression follow-up: the shop audit interaction test ties events on opposite sides of Vietnam midnight to their own date groups. Loading the next page must add the older event to the existing prior-day group without duplicating the overlap event.
