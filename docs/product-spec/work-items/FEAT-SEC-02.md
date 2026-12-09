# FEAT-SEC-02 — Let a shop grant and withdraw time-bound Ship Dễ support access

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEC-02` |
| Feature ID | `FEAT-SEC-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 134, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions (`FEAT-AUTH-06`), RBAC (`FEAT-RBAC-01`) and the shop audit log. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization); `CLAUDE` (Slices C1 and C2, 2026-12-09, wave-4 decision D8) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Support access is a deliberate hole in tenant isolation; consent that cannot be withdrawn, never ends or leaves no trace would let Ship Dễ staff read a shop's data without its knowledge. |
| Allowed paths | Slice C1 (2026-12-09): `apps/api/src/support-access/**`, `apps/api/src/audit-log/support-audit-log.controller.ts` (guard line only), `apps/api/test-manifest/680-support-access.txt`, `prisma/schema.prisma`, `prisma/migrations/20261209400001_feat_sec_02_support_grant_scope/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, and the web grant decoder with its tests (`apps/web/src/features/support-access/support-access-api.ts`, `apps/web/src/tests/support-access.test.ts`, `apps/web/e2e/support-access.interactions.spec.ts`), since the closed decoder must accept the new `scope` field. Slice C2 (2026-12-09): `apps/web/src/features/support-access/**`, `apps/web/src/tests/support-access.test.ts`, `apps/web/e2e/support-access.interactions.spec.ts`. Slice B: `apps/web/src/features/support-access/**`, `apps/web/src/app/settings/support-access/**`, `apps/web/src/tests/support-access.test.ts`, `apps/web/e2e/support-access.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1 (merged): `apps/api/src/support-access/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/680-support-access.txt`, `prisma/schema.prisma`, `prisma/migrations/20261206131000_feat_sec_02_support_access_grants/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. Slice B owner-only follow-up: `apps/web/e2e/cod-ledger-harness.ts` (`serve()` permissions option only). |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-sec-02-b-support-access-ui`; C1 `feat/feat-sec-02-support-hardening-0912`; C2 `feat/feat-sec-02-support-hardening-web-0912` |
| Implementation checkout | Slice B: `.worktrees/20261205-sec02b-delivery` from `origin/main` at `566469706`. A1: `.worktrees/sec02-a1` from main `2c1042bb`. |
| Pull Request | A1 #766 (merged). Slice B pending, proposed title `[FEAT-SEC-02] Slice B: shop support access grant and revocation UI`. |

## Business outcome

A shop owner can let Ship Dễ support into the shop for one stated purpose and a few hours, and take that consent back at any moment. Every grant and withdrawal is in the shop's audit log, and consent ends by itself when its window closes. Later slices let support staff act only inside an active grant. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SEC-02 Support access: tenant-approved, time-bound and audited. FEAT-SUP-01: consented support access. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Temporary Ship Dễ support access needs shop consent, a scoped purpose and an expiry. |
| [Notifications and reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-SEC-01 access/audit report includes support access. |
| [FEAT-AUTH-05](FEAT-AUTH-05.md), [FEAT-COM-09](FEAT-COM-09.md) | Both defer support-operator actions to an active, tenant-scoped, time-bound grant from FEAT-SEC-02. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors with `meta.correlation_id`. |

## Preconditions and dependencies

No support access storage or route exists on main. Support requests (FEAT-SUP-01) live in `apps/api/src/support`; this item adds its own module and table and does not touch theirs.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No clarification marker remains open for A1.

1. **D1 — A1 is consent only.** A1 records, withdraws and audits a shop's grant. Nothing on the Ship Dễ side reads shop data through a grant yet; the operator-side check ("is there an active grant for this shop and purpose?"), the list of grants and the screen are later slices. Without that check no support access exists at all, so A1 cannot widen access.
2. **D2 — One active grant per shop.** Granting while a grant is active is 409 CONFLICT; the owner withdraws first. `POST /support/access-grants/revoke-active` ends whichever grant is active now, so the route has no id in its path (nothing to probe or mis-decode); with none active it is 409. A retried grant after a lost response is a visible 409, never a second grant, so no Idempotency-Key is needed.
3. **D3 — Time-bound by construction.** The owner chooses 1 to 72 whole hours; the server sets `granted_at` and `expires_at` from its own clock, never from the client. Status is derived at read time (`REVOKED` if withdrawn, else `EXPIRED` once `expires_at` has passed, else `ACTIVE`), so no job is needed to end a grant. A database CHECK keeps purposes closed, `expires_at` within 72 hours after `granted_at`, revocation who-and-when together and never before the grant.
4. **D4 — Who may consent.** Granting and withdrawing need `iam:shop_config` (shop configuration; only OWNER among system roles). No new permission and no role change. Sessions without a shop (platform sessions) get 403 before the body is examined.
5. **D5 — Concurrency.** Each write runs in one READ COMMITTED transaction: lock the shop row (`FOR NO KEY UPDATE`), re-read the actor with `RbacService.lockAndAuthorizeActor` (user, session and role rows locked) and check `iam:shop_config`, then read the active grant. READ COMMITTED is relied on so that, after waiting for the shop lock, the read sees the grant or withdrawal the previous holder committed. The revoke update also filters by `merchant_id` and `revoked_at IS NULL`, and never sets `revoked_at` before `granted_at` when another instance's clock trails.
6. **D6 — Audit.** Each grant and withdrawal writes one `audit_logs` row in the same transaction (`support_access.granted` / `support_access.revoked`, entity `support_access_grant`) with purpose and timestamps only. The request correlation id enters the row only when it is a UUID, since a client-chosen id could carry a phone number; logs follow the same rule (`withheld:<uuid>` otherwise).
7. **D7 — Strict input and canonical errors.** A route-scoped body reader registered in `applyBodyParsers` before the global JSON parser handles both POST routes. Create takes exactly one flat JSON object with `purpose` and `duration_hours`; a repeated key, a nested value, a non-integer number literal (`24.0000000000000001`, which `JSON.parse` would round), a byte-order mark or another media type is 400, a body over 1 KB is 413, and revoke takes no body (400 otherwise). Unknown keys are reported as `body`/`UNKNOWN_FIELD`, never by name, and submitted values are never echoed. The module's catch-all filter passes only a well-formed canonical error (string code and message, boolean retryable, string `next_action` when present, `fields` rebuilt from strings), adds `next_action: LOGIN` to a 401 SESSION_INVALID that lacks it, maps other 4xx to HTTP_ERROR and 5xx to 503, and turns any other failure into a logged 500 (class name only). Every response is written with `res.end` and `Cache-Control: private, no-store`.
8. **D8 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` does it fall back to the runner URL, and it fails closed unless the URL is PostgreSQL with a host and database name. Fixtures are per-run shops and every query is scoped to them.

### Slice C decisions (2026-12-09, wave-4 decision D8)

Taken by Claude under the owner's delegation in `security-1208/admin-capabilities-spec.md` (safer option where unsure).

9. **D9 — Read-only by default.** A grant carries `scope`: `READ_ONLY` (default, also for every grant made before C1) or `READ_WRITE`, which the owner must send explicitly. An explicit `null` or any other value is 400 `scope`. A database CHECK keeps the value closed.
10. **D10 — One gate for support requests.** There is no separate support session: a Ship Dễ operator uses the platform-admin session on a route that names the shop (`:merchantId`). `SupportGrantGuard`, placed after `SessionGuard`, is the single gate for such routes. In one READ COMMITTED transaction it re-reads the operator (active, shopless `PLATFORM_ADMIN`), locks the shop's live grant `FOR SHARE` (403 `SUPPORT_ACCESS_REQUIRED` without one), and writes one `support_access.request` audit row in the shop's log with `support_grant_id`, `method`, `route_template` (the declared Nest path, never the URL), `scope`, `outcome` and the operator as actor. Only GET and HEAD are reads; any other method under a `READ_ONLY` grant commits a `DENIED_READ_ONLY` row and answers 403 `SUPPORT_READ_ONLY`. No body, query string, parameter value or non-UUID correlation id is stored. The existing support audit-log read (FEAT-ADM-03 A3) now runs behind this guard; its own `support_access.audit_log_read` row is unchanged.
11. **D11 — The owner sees the requests.** `GET /api/v1/support/access-grants/requests?page=` (`iam:shop_config`, shop from the session only) lists the shop's `support_access.request` rows, newest first, 20 per page, each rebuilt from closed values (a field that is not a known value reads as `null`). An index on `audit_logs (merchant_id, action, created_at)` serves it. The settings page shows the list (C2).

## Author boundary and scope

In scope: the table and migration, `POST /api/v1/support/access-grants` (grantSupportAccess) and `POST /api/v1/support/access-grants/revoke-active` (revokeSupportAccess), OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: listing grants, operator-side enforcement (support staff reading shop data only inside an active grant, by purpose), linking a grant to a support request, notifying the shop when a grant is used or ends, the settings screen, and the deferred FEAT-AUTH-05 / FEAT-COM-09 support cases.

## Business rules and edge cases

- The tenant comes only from the session; a body carrying `merchant_id` or any unknown key is 400 and writes nothing.
- An expired grant neither blocks a new grant nor can be withdrawn (it has already ended).
- Another shop's owner can neither withdraw nor see this shop's grant; its own grant lives only in its own shop.

## API, event and data impact

New table `support_access_grants` (additive migration, index `(merchant_id, granted_at)`, FK to `merchants` with cascade, CHECK constraints). New operations `grantSupportAccess`, `revokeSupportAccess` and schemas `SupportAccessPurpose`, `SupportAccessGrant`, `SupportAccessGrantInput`, `SupportAccessGrantResponse`; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/support-access/support-access.controller.ts:28` — routes, guards, permission and session tenant.
- `apps/api/src/support-access/support-access.service.ts:49` — locked, re-authorized write; one active grant; audit.
- `apps/api/src/support-access/support-access.input.ts:37` — strict flat JSON reader and body validation.
- `apps/api/src/support-access/support-access-body-parser.ts:65` — route-scoped body reader.
- `apps/api/src/support-access/support-access.filter.ts:39` — catch-all canonical error envelope.
- `prisma/migrations/20261206131000_feat_sec_02_support_access_grants/migration.sql:3` — table, index, CHECK constraints.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEC-02-01 | A1. The owner grants 24 hours, grants again, withdraws, withdraws again, grants again. | 201 ACTIVE expiring 24 h after grant; 409; 200 REVOKED for that grant; 409; 201. One audit row per grant and withdrawal. | integration, HTTP + PostgreSQL |
| AC-SEC-02-02 | A1. A repeated key, a non-integer literal, an unknown key, a nested value, an unknown purpose, 73 hours, over 1 KB, or a body on revoke. | 400 VALIDATION_ERROR naming only the field (413 when too large); nothing is written in any shop. | unit + integration |
| AC-SEC-02-03 | A1. No session; a shop user without `iam:shop_config`; a session without a shop. | 401, 403 and 403 canonical errors with `meta.correlation_id`, before the body is examined; the active grant is untouched. | unit + integration |
| AC-SEC-02-04 | A1. Another shop's owner withdraws and grants. | 409 (nothing active in its shop) and this shop's grant stays active; its own grant is stored in its own shop only. | integration, HTTP + PostgreSQL |
| AC-SEC-02-05 | A1. A grant's window has passed. | It reads as EXPIRED, cannot be withdrawn (409) and does not block a new grant. | unit + integration |
| AC-SEC-02-06 | A1. A non-HTTP error, a 5xx HttpException, a SESSION_INVALID without next_action. | 500 INTERNAL_ERROR without detail and one structured log with the class name and no non-UUID client correlation id; 503; LOGIN added. | unit, exception filter |
| AC-SEC-02-07 | Slice B. Shop owner opens `/settings/support-access`, chooses a valid purpose and integer duration (1–72 hours), grants access, sees the ACTIVE grant with server timestamps, and revokes it immediately (sending no request body per D7). | `POST /api/v1/support/access-grants` sends `{ purpose, duration_hours }` and displays the ACTIVE grant; `POST /api/v1/support/access-grants/revoke-active` sends an empty body and updates the session history row to REVOKED; passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-SEC-02-09 | C1. The owner grants without a scope, with `READ_WRITE`, and with `null` / an unknown scope. | `READ_ONLY`; `READ_WRITE`; 400 naming `scope`. | unit + integration |
| AC-SEC-02-10 | C1. Under a `READ_ONLY` grant the operator sends GET, then POST/PUT/PATCH/DELETE; under `READ_WRITE` a POST. | GET admitted; each write 403 `SUPPORT_READ_ONLY` with a committed `DENIED_READ_ONLY` row; the `READ_WRITE` POST is admitted. | unit + integration, HTTP + PostgreSQL |
| AC-SEC-02-11 | C1. Each admitted or refused support request. | One `support_access.request` row in the shop's log with grant id, method, route template, scope, outcome and operator id; no body, query or parameter value (a phone number in the URL or body never appears). | unit + integration |
| AC-SEC-02-12 | C1. No live grant, a non-UUID shop, a shop user or a lapsed session on a support route. | 403 `SUPPORT_ACCESS_REQUIRED`, 403 `SUPPORT_ACCESS_REQUIRED`, 403 `FORBIDDEN`, 401 `SESSION_INVALID`; no row written. | unit + integration |
| AC-SEC-02-13 | C1. The owner, another shop's owner, a shop user without `iam:shop_config` and an operator list the requests; a `merchant_id` hint and `page=0`. | Owner: own rows newest first, `private, no-store`; other owner: empty; 403; 403; 400; 400. | unit + integration |
| AC-SEC-02-14 | C2. The owner chooses read-only (default) or read-and-write when granting, and opens the support request list on `/settings/support-access`. | The grant sends `scope`, shows it on the grant row; the list shows time, method, route, outcome and grant, pages with "Xem thêm", and shows a safe banner on 403/401/503. | unit + Playwright Chromium + axe |
| AC-SEC-02-08 | Slice B. Conflict (`409` active grant already exists or none active on revoke), non-owner role (`403`), invalid duration input (`0`/`73`/decimal), and expired session (`401`). | Invalid duration disables submission with inline alert; `409` and `403` render Vietnamese warning banners with correlation ID without leaking raw server strings; `401` ends the session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |

## UI states

Shop settings support access screen (`/settings/support-access`, Slice B):
- **Grant form**: closed purpose selector (`SUPPORT_REQUEST`, `ONBOARDING`, `DATA_CORRECTION`, `CARRIER_CONNECTION`) with Vietnamese descriptions, whole-hour input (`1..72`) plus quick presets (`4`, `12`, `24`, `48`, `72` hours), client-side integer validation, and submit button with `aria-busy`.
- **Immediate revoke card**: single button triggering `POST /api/v1/support/access-grants/revoke-active` with strictly no request body (D7), able to withdraw any active grant even if created in an earlier session.
- **Session history table**: shows grants created or revoked during the current session (status badge, purpose, `granted_at`, `expires_at`, `revoked_at`); full historical listing awaits Slice A2 (`GET /support/access-grants`).
- **Feedback & session states**: success/warn/error banners with `CorrelationId` without echoing server error messages (`409` conflict, `403` non-owner, `503` unavailable), and `401` login recovery via `SessionScreen`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Consent (merged) | Table, grant and withdraw API with audit, contract, AC-01…06. |
| A2 — Visibility | `GET /support/access-grants` (paged history with derived status) for `iam:shop_view`. |
| A3 — Enforcement | Operator-side guard: Ship Dễ support actions on a shop require an active grant for the purpose; each use is audited in the shop's log; unlocks the deferred FEAT-AUTH-05 and FEAT-COM-09 support cases. |
| C1 — Hardening API | Grant scope (D9), `SupportGrantGuard` with per-request audit and `SUPPORT_READ_ONLY` (D10), owner request list (D11); AC-09…13. |
| C2 — Hardening screen | Scope choice on the grant form and the support request list on `/settings/support-access`; AC-14. |
| B — Screen | Shop settings support access consent & immediate revocation UI on `/settings/support-access` (AC-07…08). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T04 — Run the HTTP + PostgreSQL suite in the isolated gate (merged in A1).
- [x] T05 — Slice B: implement `/settings/support-access` UI (`support-access-api.ts`, `SupportAccessPanel.tsx`, `app/settings/support-access/page.tsx`), unit tests (`support-access.test.ts`), and Playwright Chromium + axe suite (`support-access.interactions.spec.ts`).

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured; no free text and no client correlation id that is not a UUID.
- [x] No money values or external calls.

## Verify & RED

Unit rows, from `apps/api`: `bun test ./src/support-access/support-access.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SEC-02-02 | `apps/api/src/support-access/support-access.unit.spec.ts` (create body test) | RED with the duplicate-key check removed and non-integer literals passed through as numbers: `expected a validation error`. GREEN: pass. |
| AC-SEC-02-06 | `apps/api/src/support-access/support-access.unit.spec.ts` (filter test) | RED with the client correlation id logged verbatim: the log line matched `0901234567`. GREEN: pass. |
| AC-SEC-02-01…05 | `apps/api/src/support-access/support-access.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/680-support-access.txt` for the isolated gate. |
| AC-SEC-02-07…08 | `apps/web/src/tests/support-access.test.ts`, `apps/web/e2e/support-access.interactions.spec.ts` | Unit tests verify 1..72 whole-hour duration parsing and closed-schema `SupportAccessGrant` decoding (ACTIVE/REVOKED pair invariants); Playwright Chromium + axe suite verifies grant submission, bodyless immediate revoke, axe 0 violations, safe `409`/`403` banners, and `401` session end. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SEC-02 --file docs/product-spec/work-items/FEAT-SEC-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
cd apps/api && bun test ./src/support-access/support-access.unit.spec.ts ./src/support-access/support-access.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No grant is consumed yet (A3), and grants cannot be listed yet (A2): a client sees a grant only in the grant and withdraw responses. The HTTP + PostgreSQL suite and the migration were not executed locally.

## Owner-only grant verification

Granting and withdrawing support access (`POST /support/access-grants` and revoke-active) need `iam:shop_config`, so other roles only got a 403 from "Cấp quyền hỗ trợ". The panel now reads the shell permissions. Without `iam:shop_config` the purpose, duration, presets, "Cấp quyền hỗ trợ" and "Thu hồi quyền đang hoạt động" are disabled, with one "Chỉ Chủ cửa hàng" line, and the submit handler refuses as well. A new Chromium case serves a non-owner role and asserts the disabled controls and that no request is sent. The existing owner cases now grant `iam:shop_config` through the harness `serve()` permissions option.

## Support access hardening (C1, 2026-12-09)

Wave-4 decision D8: grants are read-only unless the owner allows writes, each request made under a grant is audited with its grant id, and the owner can see those rows.

- Migration `prisma/migrations/20261209400001_feat_sec_02_support_grant_scope/` adds `support_access_grants.scope` (default `READ_ONLY`, CHECK closed) and the `audit_logs (merchant_id, action, created_at)` index. Additive; existing grants become `READ_ONLY`.
- `apps/api/src/support-access/support-grant.guard.ts` is the gate (D10); `apps/api/src/audit-log/support-audit-log.controller.ts` now uses it. `support-request-audit.ts` and `GET /support/access-grants/requests` serve the owner list (D11).
- Unit (local, bun 1.4.5): `support-grant.unit.spec.ts` 7/7, `support-access.unit.spec.ts` and `audit-log/support-audit-log.unit.spec.ts` unchanged and passing (15/15 across the three files). RED: with the scope check replaced by an always-admit, AC-SEC-02-10 failed (`actual: "ADMITTED"`), and the guard test got no refusal.
- Web compatibility: the closed grant decoder now requires `scope` (closed values), so the settings page keeps working against the C1 response; `bun src/tests/support-access.test.ts` passes and the Chromium fixtures carry `scope`.
- HTTP + PostgreSQL: `support-grant.supertest.spec.ts` (AC-09…13, with a probe write route behind the guard) is listed in `apps/api/test-manifest/680-support-access.txt`. It was type-checked, not run locally (no database by rule); CI runs it.

## Support access hardening screen (C2, 2026-12-09)

- `/settings/support-access` grant form has a "Phạm vi quyền" radio group: "Chỉ xem (mặc định)" is preselected and "Xem và thay đổi" must be chosen explicitly. The request always sends `scope`, and the session table shows each grant's scope.
- New `SupportRequestLog` ("Nhật ký truy cập của Ship Dễ hỗ trợ") loads `GET /support/access-grants/requests` for the owner. It shows time, method, route template, outcome ("Được phép" / "Bị chặn (chỉ xem)"), a short grant id and a short operator id, with "Xem thêm" paging and "Tải lại".
- Its states are loading, empty, error with "Thử lại", and invalid answer (closed decoder; nothing from the server is echoed). A 401 hands over to `SessionScreen`. Roles without `iam:shop_config` get a dedicated owner-only note and no request is sent.
- Local evidence (Chromium, `bun x playwright test -c playwright.interactions.config.ts e2e/support-access.interactions.spec.ts`): 8/8 passed, including the three AC-SEC-02-14 cases. Axe reported 0 violations on the list. The earlier B cases were kept, and their handlers now answer the log with an empty page. `e2e/support-audit-log.interactions.spec.ts` 3/3 passed. `bun src/tests/support-access.test.ts` passes, including the closed request-page decoder cases.
