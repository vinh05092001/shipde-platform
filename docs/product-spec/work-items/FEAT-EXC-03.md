# FEAT-EXC-03 — Operators take ownership of a delivery exception

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-03` |
| Feature ID | `FEAT-EXC-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 72, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order scope rule (`FEAT-SRC-01`) and the foundation `exception_cases`, `shipments` and `audit_logs` tables. D3 uses the [workbox list and decoder](FEAT-EXC-02.md) already present in the #820 integration base. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong scope lets a user take or hand over another warehouse's or shop's case; a lost update silently replaces an owner. Database write only: no carrier call, no money. |
| Allowed paths | Slice B: `apps/web/src/features/exception-assignment/**`, `apps/web/src/app/exceptions/[id]/assignment/**`, `apps/web/src/tests/exception-assignment.test.ts`, `apps/web/e2e/exception-assignment.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1 (merged #820): `apps/api/src/exception-tasks/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/930-exception-task-workflow.txt`, `apps/api/src/exceptions/**`, `apps/web/src/features/exceptions/exceptions-api.ts`, `apps/web/src/tests/exception-workbox-decode.test.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-exc-03-b-assignment-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `8a26cee3c`. A1: `.worktrees/exc03-delivery`. |
| Pull Request | A1 #820 (merged). Slice B pending, proposed title `[FEAT-EXC-03] Slice B: delivery exception assignment and version-conflict recovery UI (SCR-EXC-01)`. |

## Business outcome

An operations lead hands an open delivery exception to a colleague who can work it, or an agent takes it for themselves, so every urgent case has exactly one named owner. Two people editing the same case cannot silently overwrite each other, and every hand-over is recorded. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-EXC-01 Exception workbox](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-EXC-03: assign, acknowledge, snooze, note, resolve and reopen. |
| [Use case UC-EXC-01](../docs/02-business/USE-CASES.md) | Detect, prioritize, assign, contact, act, monitor, resolve. |
| [State machine, operational exception](../docs/02-business/STATE-MACHINES.md) | OPEN, ACKNOWLEDGED, IN_PROGRESS, SNOOZED, RESOLVED, REOPENED. |
| [SCR-EXC-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Owner column; detail drawer with checklist, notes and command outcome. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions: Owner, Ops manager, Order operator, CS full; Warehouse scoped; Finance view only. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/exceptions` resource: workbox, assignment and recovery actions; session-derived tenant, canonical errors. |

## Preconditions and dependencies

`exception_cases` (with `assigned_to`, `status`, `version`) exists on main from the foundation schema. This slice adds no table, column or migration. The scope rule is the merged order rule in `apps/api/src/orders/order-scope.ts`, reused unchanged.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is assignment only.** `POST /api/v1/exceptions/{id}/assignment`. Snooze, notes, resolve and reopen need new states or columns and are A2 (one migration). Acknowledge is assignment to oneself, so it needs no separate route.
2. **D2 — State names (recorded contradiction).** The state machine names product states (ACKNOWLEDGED, IN_PROGRESS, …); the foundation enum stores OPEN, ASSIGNED, CONTACTING, … . A1 does not migrate: an OPEN case becomes ASSIGNED, read as the product's ACKNOWLEDGED (it has an owner). Any other working state is kept on reassignment. RESCUED, RETURNED and UNRESOLVED are finished (as in FEAT-EXC-02 D3) and answer 409 CASE_CLOSED. A2 reconciles the enum with the state machine.
3. **D3 — Concurrency and retries.** The body names `assignee_user_id` and the `version` the caller last saw. A different version is 409 VERSION_CONFLICT with `current_version`, nothing changes. A command naming the owner a non-OPEN case already has returns the case unchanged (no version bump, no audit), so a retried command is safe without an idempotency key. The write runs in a RepeatableRead snapshot (`inScopeSnapshot`); a concurrent writer aborts it, the whole decision is retried up to three times and then sees the new version.
4. **D4 — Assignee.** An active user of the same shop, not a platform operator, holding `shipment:track_exceptions`, who can read the case under the same scope rule. Anyone else (another shop's user included) is 400 `ASSIGNEE_NOT_ELIGIBLE` on `assignee_user_id`, with one message for every reason.
5. **D5 — Caller, permission and scope.** `shipment:track_exceptions` on the route (`SessionGuard`, `PermissionsGuard`); a session without its own shop or a platform operator gets 403 before any shop read. In the transaction `lockAndAuthorizeActor` locks the actor, re-checks the session (401 `SESSION_INVALID` with `next_action: LOGIN`) and re-reads permissions. A case the caller cannot read (order read rule on the case's branch and warehouse, Owner or `search:tenant_wide` tenant-wide) is 404 like a foreign, missing or malformed id. Changing it needs branch and warehouse grants: tenant-wide search never grants a write, and a case naming no place needs every branch and warehouse (the system Owner), else 403 `SCOPE_FORBIDDEN`. The case query also requires its shipment to belong to the same shop.
6. **D6 — Audit.** One `EXCEPTION_CASE_ASSIGN` row per change with the old and new status, owner id and version only: no free text and no client correlation id.
7. **D7 — Transport.** A route-scoped reader, registered before the global JSON parser, accepts only uncompressed `application/json` up to 4 KiB and rejects malformed JSON, repeated keys and non-integer number literals (`1.0`, `1e0`) with 400 naming `body`, oversized bodies with 413; Content-Length is read as a decimal. Any content coding other than `identity` is refused with 400 `NOT_JSON` before the empty-body check, so an empty compressed body (`Content-Length: 0`, `Content-Encoding: br`) never reaches the global parser, which would try to inflate it and answer outside the envelope. The reader is selected by Express's pathname (`req.path`), not `req.url`, so an absolute-form request target (`POST http://host/api/v1/exceptions/{id}/assignment`), whose `req.url` keeps the origin after the mount is trimmed, is still read strictly. An undecodable path id (`%FF`) is rewritten to a fixed non-UUID so it reaches the canonical 404 after the guards. A catch-all filter rebuilds canonical errors from string/boolean members only and maps anything else to 503 with one structured log line naming the error class (a non-UUID client correlation id is withheld). Every response is written with `res.end` and `private, no-store`, so no ETag or 304 exists.

## Author boundary and scope

In scope: the assignment command, the current case version on the workbox read path, their OpenAPI contract and generated types, and focused decoder and HTTP + PostgreSQL tests.

Out of scope: snooze, notes, resolve, reopen, unassign, notifications to the assignee, the SCR-EXC-01 drawer, and any carrier action (FEAT-EXC-04).

## Business rules and edge cases

- The tenant comes only from the session; an unknown body key such as `merchant_id` is 400 `UNKNOWN_FIELD`.
- Validation errors name the field and never echo submitted values.
- Version is an integer 1..2^31-1 (the column type).

## API, event and data impact

New operation `assignExceptionCase` and schemas `ExceptionAssignmentInput`, `ExceptionAssignment`, `ExceptionAssignmentResponse`, `ExceptionAssignmentConflictError`; types `ExceptionAssignment` and `ExceptionAssignmentInput` exported from `@shipde/contracts`. Writes `exception_cases.status`, `assigned_to`, `version` and one `audit_logs` row. No table, migration or event.

For D3, `GET /api/v1/exceptions` selects `exception_cases.version` alongside `assigned_to` in the existing scoped, paginated query. The response carries `meta.case_versions` keyed by case ID. The existing workbox accepts extra metadata and requires an exact set of fields on each wire row. The web decoder attaches the matching `version` to each item for the assignment body `{ assignee_user_id, version }`. A response from an older API can still be displayed. Its items have no observed version to submit.

## WHERE (key files)

- `apps/api/src/exception-tasks/exception-tasks.controller.ts:47` — route, guards, shop session check, no-ETag response.
- `apps/api/src/exception-tasks/exception-tasks.service.ts:66` — one snapshot: locked actor, case, scope, decision, update, audit.
- `apps/api/src/exception-tasks/exception-tasks.service.ts:144` — assignee eligibility (D4).
- `apps/api/src/exception-tasks/exception-task-rules.ts:30` — transition decision; `:43` write scope rule.
- `apps/api/src/exception-tasks/exception-task-input.ts:26` — strict command validation.
- `apps/api/src/exception-tasks/exception-task-body.ts:38` — strict body parse; `:77` path guard; `:126` registration (the reader matches `req.path`, `:135`; content coding refused before the empty-body check, `:143`).
- `apps/api/src/exception-tasks/exception-task.filter.ts:65` — catch-all canonical envelope.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-03-01 | A1. The owner assigns an OPEN case to a scoped agent. | 200; status ASSIGNED, assigned_to the agent, version +1; one audit row with ids, states and versions only; no-store, no ETag, meta.correlation_id. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-03-02 | A1. An agent acknowledges (assigns to self), then sends the same command again. | First 200 changes the case; the retry returns it unchanged with no second audit row. | unit + integration |
| AC-EXC-03-03 | A1. Stale version, finished case, assignee out of scope, without permission or from another shop. | 409 VERSION_CONFLICT with current_version; 409 CASE_CLOSED; 400 ASSIGNEE_NOT_ELIGIBLE; nothing changes. | unit + integration |
| AC-EXC-03-04 | A1. Another shop's owner, a user who cannot read the case, a case naming no place for a scoped user, malformed ids. | 404 RESOURCE_NOT_FOUND, case unchanged; tenant-wide reading never grants the write. | unit + integration |
| AC-EXC-03-05 | A1. No session, no permission, repeated keys, `1.0`, malformed or oversized JSON, unknown key, revoked session. | 401, 403, 400 naming body or field without echo, 413, 401 SESSION_INVALID; all canonical with meta.correlation_id. | unit + integration |
| AC-EXC-03-01, AC-EXC-03-03 | Read the scoped workbox after assignment, reassign using the observed case version, then submit a stale handover. | Only listed cases have versions. Reassignment advances the version with the owner. The stale handover gets 409 VERSION_CONFLICT. | Assignment HTTP + PostgreSQL regression and web decoder tests |
| AC-EXC-03-06 | Slice B. Operator opens `/exceptions/[id]/assignment`, submits an assignment with observed `version`, encounters `409 VERSION_CONFLICT` with `current_version`, applies the latest version, and succeeds. | Displays `409 VERSION_CONFLICT` warning with `current_version` and one-click sync button (no raw server text leaked), updates status/assignee/version on 200, and passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-EXC-03-07 | Slice B. `403 SCOPE_FORBIDDEN`, `409 CASE_CLOSED`, `400 ASSIGNEE_NOT_ELIGIBLE`, `404 RESOURCE_NOT_FOUND`, and `401` session expiry. | Displays fixed Vietnamese warning banners with `CorrelationId` without leaking server messages; `401` ends session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |

## UI states

SCR-EXC-01 (`/exceptions/[id]/assignment`, Slice B):
- **Assignment form**: assignee UUID input, observed integer case version input (`1..2147483647`), submit button with `aria-busy`, and navigation links to `/exceptions` and `/exceptions/[id]/redelivery`.
- **Conflict recovery (`409 VERSION_CONFLICT`)**: warning banner displaying `current_version` with one-click button to sync the version input and retry safely.
- **Success summary**: updated status label, `assigned_to`, incremented `version`, and `updated_at` timestamp.
- **Error & session states**: `409 CASE_CLOSED`, `400 ASSIGNEE_NOT_ELIGIBLE`, `403 SCOPE_FORBIDDEN`/`FORBIDDEN`, `404`, `503` without raw server text, and `401` login recovery via `SessionScreen`.

### QA follow-up (2026-12-10)

- Both SCR-EXC-01 action pages load the visible case before offering assignment or redelivery (FEAT-EXC-04). The API exposes only the paginated workbox, so the lookup checks active and finished cases and uses the observed version when available.
- AC-EXC-03-07 evidence. Both Chromium action specs reproduced the missing 404 panel before the fix. They now cover a visible case, 404 or absence from the scoped list, forbidden access and retry after a failed read.
- Additional allowed paths for this follow-up are `apps/web/src/features/exceptions/ExceptionActionGate.tsx`, `apps/web/src/features/exception-redelivery/ExceptionRedeliveryScreen.tsx` and `apps/web/e2e/exception-redelivery.interactions.spec.ts`.
- AC-EXC-03-06…07 follow-up (2026-12-10). Both forms now read `GET /api/v1/exceptions/{id}` once per open or retry, validate the workbox row and seed the observed `meta.version`. The decoder unit suite and both action specs cover this read. Additional allowed path for the shared detail fixture is `apps/web/e2e/exception-workbox-fixtures.ts`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Assign and acknowledge (merged #820) | Assignment command, contract, AC-01…05. |
| A2 — Snooze, note, resolve, reopen | Enum aligned with the state machine (one migration), note table, transitions and audit. |
| B — Assignment screen (this branch) | SCR-EXC-01 `/exceptions/[id]/assignment`: owner assignment/handover form, optimistic version sync on `409 VERSION_CONFLICT`, and safe scope/closed-case banners (AC-06…07). |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [x] T04 — Isolated gate ran the HTTP + PostgreSQL suite and A1 merged (#820).
- [x] T05 — Slice B: implement `/exceptions/[id]/assignment` UI (`exception-assignment-api.ts`, `ExceptionAssignmentPanel.tsx`, `ExceptionAssignmentScreen.tsx`, `app/exceptions/[id]/assignment/page.tsx`), unit tests (`exception-assignment.test.ts`), and Playwright Chromium + axe suite (`exception-assignment.interactions.spec.ts`).

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row with ids, states and versions only; nothing sensitive is logged.
- [x] No money and no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/exception-tasks/exception-tasks.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-EXC-03-03 | `apps/api/src/exception-tasks/exception-tasks.unit.spec.ts` | RED with the assignee scope check removed: a W1-only agent was given a W2 case (actual 0, expected 400 ASSIGNEE_NOT_ELIGIBLE). GREEN: pass. |
| AC-EXC-03-04 | `apps/api/src/exception-tasks/exception-tasks.unit.spec.ts` | RED with tenant-wide reading allowed to write: `caseWritable` returned true for an ungranted warehouse. GREEN: pass. |
| AC-EXC-03-05 | `apps/api/src/exception-tasks/exception-tasks.unit.spec.ts` | Review round 1: RED on the pre-fix reader, which matched `req.url`: an absolute-form target with `{"version":1.0}` went to the global parser (actual `{ status: 200, next: true }`, expected 400). GREEN after matching `req.path`: pass. |
| AC-EXC-03-05 | `apps/api/src/exception-tasks/exception-tasks.unit.spec.ts` | Review round 2: RED on the pre-fix reader with an empty body (`Content-Length: 0`) and `Content-Encoding: br`: the reader called `next()` (status unset, expected 400 naming `body` with meta.correlation_id). GREEN after refusing the content coding first: 400 `VALIDATION_ERROR`, field `body:NOT_JSON`, meta.correlation_id, for br, gzip and deflate; an empty identity body still passes to the route. Observed with `bun test` on a harness driving the registered reader (the Nest-decorated spec does not load under Bun; the committed node:test case runs on CI). |
| AC-EXC-03-01…05 | `apps/api/src/exception-tasks/exception-tasks.unit.spec.ts` | GREEN: 6 of 6 pass before round 2; the round 2 case (7th) runs on CI. |
| AC-EXC-03-01…05 | `apps/api/src/exception-tasks/exception-tasks.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/930-exception-task-workflow.txt` for the isolated gate. |
| AC-EXC-03-06…07 | `apps/web/src/tests/exception-assignment.test.ts`, `apps/web/e2e/exception-assignment.interactions.spec.ts` | Unit tests verify `1..2147483647` integer version parsing and closed-schema `ExceptionAssignment` decoding; Playwright Chromium + axe suite verifies `409 VERSION_CONFLICT` recovery using `current_version` + assignment success + axe 0 violations, `403 SCOPE_FORBIDDEN` safe banner, and `401` session end. |

On the PR #820 remerge with main at `338cafcd2`, Bun 1.4.5 passed all eight assignment unit tests and the HTTP acceptance suite against a dedicated PostgreSQL 16 instance with all repository migrations applied. From `apps/api`, the focused commands were `bun test ./src/exception-tasks/exception-tasks.unit.spec.ts` and `bun test ./src/exception-tasks/exception-tasks.supertest.spec.ts`.

For the #820 D3 extension, the two new cases in `apps/web/src/tests/exception-workbox-decode.test.ts` failed against `e0ee28e75`: the decoder discarded valid versions and accepted malformed maps. After the change, all 128 exception web tests passed, including legacy responses and versions at both assignment bounds. The assignment HTTP suite on a migrated disposable PostgreSQL 16 database read version 2 with the first owner, reassigned using that value, rejected a stale handover and read version 3 with the second owner. A foreign case and a case in an ungranted warehouse appeared in neither the page nor its version map.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-EXC-03 --file docs/product-spec/work-items/FEAT-EXC-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/exception-tasks/exception-tasks.unit.spec.ts src/exception-tasks/exception-tasks.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (CHANGES_REQUIRED on `c6144fc4`): P1, an absolute-form request target skipped the strict assignment reader, because Express keeps the scheme and host in `req.url` after trimming the mount, so the global parser turned `"version":1.0` into 1 and the assignment committed. Fix: the reader matches the Express pathname `req.path` (D7); unit RED→GREEN recorded under Verify & RED. Confirmed against Express 5.2.1: for that target `req.url` is `http://host/{id}/assignment`, `req.path` is `/{id}/assignment`. The `%FF` path guard already accepted an absolute-form origin.
- Review round 2 (CHANGES_REQUIRED on `789788d2`): P1, an empty assignment POST with `Content-Type: application/json`, `Content-Length: 0` and `Content-Encoding: br` was passed on by the reader before the encoding check, so the global JSON parser tried to inflate it and answered without the D7 envelope. Fix: the reader refuses any content coding other than `identity` before the empty-body check (400 `NOT_JSON` naming `body`, meta.correlation_id); RED→GREEN under Verify & RED. The reader is the only body reader in `exception-tasks/`.
- Review round 3 (Codex agy13 on `20978922`): CHANGES_REQUIRED, one P1: a declared oversize body with a content coding (gzip, Content-Length 4097) answered 400 `NOT_JSON` instead of the D7 413, because the coding check ran before the size check. Fix: the declared-size check now runs first, then the coding check, then the empty-body shortcut. New unit case (oversize gzip/br is 413); not run locally (no local Node; the spec does not load under Bun), first run in CI.
- Review round 4: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No case exists in production until FEAT-EXC-01 creates them. The stored state names differ from the state machine until A2 (D2). The assignee is not notified.

### Theo dõi thiết kế
- Đồng bộ màn hình phân công sự cố với giao diện Ship Dễ; giữ nguyên phân quyền, API và kiểm soát phiên bản.
- Kiểm tra lại trạng thái lỗi, khôi phục phiên và bố cục 390 px bằng bộ kiểm thử tương tác phân công.
