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
| Allowed paths | A1 API, tests and contracts listed under Author boundary and scope, this Work Item, its delivery register row and its traceability row. |
| Reviewer | Codex, fresh independent review of the exact implementation head |
| Branch | `feat/feat-adm-03-a1` |
| Implementation checkout | `.worktrees/adm03-a1` on main `d5d495ed`. |
| Pull Request | Pending. Proposed title `[FEAT-ADM-03] List the shop's immutable audit log for authorized readers`. |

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

## Author boundary and scope

- API in `apps/api/src/audit-log/**`, wiring in `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts`, the shared expiry helper in `apps/api/src/session/session.service.ts`, test registration in `apps/api/package.json`.
- Contracts in `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` and `packages/contracts/src/index.ts`. Traceability in `docs/product-spec/docs/00-control/TRACEABILITY.md`.

Out of scope: platform rows, operator access, before/after values, exports, date-range filters, the screen.

## Business rules and edge cases

- Tenant comes only from the session. Every page re-authorizes.
- Stored rows are untrusted display input: only UUID references and server-defined action and type names leave the server.
- An empty shop or filter returns 200 with an empty list and a null cursor.
- A malformed cursor, a cursor from another filter or shop, or an impossible timestamp is 400; restart at the first page.

## API, event and data impact

`GET /api/v1/audit-logs?limit&cursor&entity_type&action` → `{ success, data: { items, next_cursor }, meta: { correlation_id } }`. Statuses 200, 400, 401, 403, 500, 503. No event, no migration, no write.

## WHERE (key files)

- `apps/api/src/audit-log/audit-log.controller.ts:21` — guarded route, `res.end` response.
- `apps/api/src/audit-log/audit-log-actor.ts:26` — in-transaction session, user, grant and scope check.
- `apps/api/src/audit-log/audit-log.service.ts:35` — closed projection; `:70` keyset query.
- `apps/api/src/audit-log/audit-log-query.ts:48` — input and cursor validation.
- `apps/api/src/audit-log/audit-log-error.filter.ts:50` — canonical envelope.
- `apps/api/src/audit-log/audit-log-body.ts:13` — GET body drained before the global parser.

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

## UI states

Slice B (SCR-AUDIT-01): loading, empty, filtered-empty, forbidden, session lapse and load-more retry states.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Shop audit log read | Guarded keyset list with closed projection. About 380 production lines. AC-01 through AC-09. |
| A2 — Masked changes and date range | Per-type field allowlist for before/after, `from`/`to` filters. |
| A3 — Operator access | Consent-bound, time-bound platform access that is itself audited. |
| B — SCR-AUDIT-01 | Screen with filters and paging, Playwright interactions. |

- [x] T01 — Record D1–D7 and the acceptance matrix.
- [x] T02 — Write the A1 tests; RED on the unit rows.
- [x] T03 — Implement the route, projection and contract; unit rows GREEN.
- [ ] T04 — A2, A3 and B.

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

Non-blocking P2s left for a later slice: add `merchant_id` to the in-transaction session read and apply the custom-role scope rule to owners (defence in depth; the guard already binds the session to the merchant); cap or limit by method the pre-auth GET-body drain (no memory growth, bounded by the server request timeout).

## Verification commands

```sh
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-log/audit-log.unit.spec.ts src/audit-log/audit-log.supertest.spec.ts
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

Filtering by `entity_type` alone scans the shop's `(merchant_id, created_at)` index; a dedicated index is deferred until A2 measures real volumes. Mixed-case entity types are listed as recorded (`User` and `users` are distinct filters).
