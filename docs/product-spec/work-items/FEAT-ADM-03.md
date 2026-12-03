# FEAT-ADM-03 — Let a shop owner browse the shop's immutable audit log

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADM-03` |
| Feature ID | `FEAT-ADM-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 132, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 reads the existing `audit_logs` table and reuses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01/02` grants and scopes. Its first producer is the merged `FEAT-ORG-02` branch writer. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The log spans every resource of a shop. A tenant leak, a stored phone or address in free text, or a reader without audit authority would disclose operations across the shop. |
| Allowed paths | A1 and A2 API, tests and contracts listed under Author boundary and scope, this Work Item, its delivery register row and its traceability row. |
| Reviewer | Codex, fresh independent review of the exact implementation head |
| Branch | `feat/feat-adm-03-a2-masked-values-date-filters` |
| Implementation checkout | A1 `.worktrees/adm03-a1` on main `d5d495ed`; A2 `.worktrees/adm03a2` on main `7279d0f3`. |
| Pull Request | A1 #752 merged. A2 pending, proposed title `[FEAT-ADM-03] Slice A2: show masked before/after values and filter the audit log by date range`. |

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

## Author boundary and scope

- API in `apps/api/src/audit-log/**`, wiring in `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts`, the shared expiry helper in `apps/api/src/session/session.service.ts`, test registration in `apps/api/package.json`.
- Contracts in `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` and `packages/contracts/src/index.ts`. Traceability in `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 stays in `apps/api/src/audit-log/**`, the same contracts, and its own test manifest `apps/api/test-manifest/1660-audit-log-changes.txt`.

Out of scope: platform rows, operator access, exports, the screen. A1 left before/after values and date ranges out; A2 adds them.

## Business rules and edge cases

- Tenant comes only from the session. Every page re-authorizes.
- Stored rows are untrusted display input: only UUID references and server-defined action and type names leave the server.
- An empty shop or filter returns 200 with an empty list and a null cursor.
- A malformed cursor, a cursor from another filter or shop, or an impossible timestamp is 400; restart at the first page.

## API, event and data impact

`GET /api/v1/audit-logs?limit&cursor&entity_type&action&from&to` → `{ success, data: { items, next_cursor }, meta: { correlation_id } }`. A2 adds `before`, `after` (`AuditChangeSnapshot` or null) and `protected_changes` to each item. Statuses 200, 400, 401, 403, 500, 503. No event, no migration, no write.

## WHERE (key files)

- `apps/api/src/audit-log/audit-log.controller.ts:21` — guarded route, `res.end` response.
- `apps/api/src/audit-log/audit-log-actor.ts:26` — in-transaction session, user, grant and scope check.
- `apps/api/src/audit-log/audit-log.service.ts:35` — closed projection; `:70` keyset query.
- `apps/api/src/audit-log/audit-log-query.ts:48` — input and cursor validation.
- `apps/api/src/audit-log/audit-log-error.filter.ts:50` — canonical envelope.
- `apps/api/src/audit-log/audit-log-body.ts:13` — GET body drained before the global parser.
- `apps/api/src/audit-log/audit-log-changes.ts` — A2 per-type allowlist and masked before/after (D8).
- `apps/api/src/audit-log/audit-log-query.ts` `instantMicros` — A2 RFC 3339 bounds and range check (D9).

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

## UI states

Slice B (SCR-AUDIT-01): loading, empty, filtered-empty, forbidden, session lapse and load-more retry states.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Shop audit log read | Guarded keyset list with closed projection. About 380 production lines. AC-01 through AC-09. |
| A2 — Masked changes and date range | Per-type field allowlist for before/after (D8), `from`/`to` filters (D9). About 190 production lines. AC-10 through AC-15. |
| A3 — Operator access | Consent-bound, time-bound platform access that is itself audited. |
| B — SCR-AUDIT-01 | Screen with filters and paging, Playwright interactions. |

- [x] T01 — Record D1–D7 and the acceptance matrix.
- [x] T02 — Write the A1 tests; RED on the unit rows.
- [x] T03 — Implement the route, projection and contract; unit rows GREEN.
- [x] T04 — A2: D8–D9, AC-10…15, tests RED then GREEN.
- [ ] T05 — A3 and B.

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
